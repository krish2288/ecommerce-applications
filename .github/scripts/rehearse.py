"""One-use runner fixture. All state lives in the runner temp directory."""
import json, os, secrets, subprocess as sp, sys, textwrap, time
from pathlib import Path
from urllib.request import Request, urlopen

root = Path(os.environ["RUNNER_TEMP"])
assert root / "infrastructure/docker" == Path.cwd()
assert os.environ["GITHUB_ACTIONS"] == "true"
rid = os.environ["GITHUB_RUN_ID"]
old, new = "prev-" + rid, "val-" + rid
url = "http://127.0.0.1:18080"
accounts = root / "accounts.json"
marker = root / "injected"
compose = ["docker", "compose", "-f", "docker-compose.prod.yml", "-f",
           "docker-compose.loopback.yml", "--env-file", ".env.prod"]


def output(*args):
    return sp.check_output(args, text=True).strip()


def check_stack(tag, version):
    assert [s for s in Path(".env.prod").read_text().splitlines()
            if s.startswith("IMAGE_TAG=")] == ["IMAGE_TAG=" + tag]
    ids = output(*compose, "ps", "-q").split()
    assert len(ids) == 10
    containers = json.loads(output("docker", "inspect", *ids))
    ports = []
    images = {}
    for c in containers:
        svc = c["Config"]["Labels"]["com.docker.compose.service"]
        state = c["State"]
        assert state["Running"] and not state["OOMKilled"] and state["Health"]["Status"] == "healthy", svc
        img = "local/brevik-" + svc + ":" + tag
        assert c["Config"]["Image"] == img and c["Image"] == output("docker", "image", "inspect", "-f", "{{.Id}}", img), svc
        images[svc] = c["Image"]
        for bindings in c["NetworkSettings"]["Ports"].values():
            for b in bindings or []:
                ports.append((svc, b["HostIp"], b["HostPort"]))
    assert ports == [("frontend", "127.0.0.1", "18080")]
    sql = "SELECT MAX(CAST(version AS UNSIGNED)), SUM(success=0) FROM ecommerce_user.flyway_schema_history"
    result = output(*compose, "exec", "-T", "mysql", "sh", "-c",
                    'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -u root -N -e "$1"', "query", sql)
    assert result.split() == [str(version), "0"], result
    print(f"PASS {tag} 10 matching healthy images, loopback only, user schema V{version}, zero failed user migrations")
    return images


def api(path, body=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    request = Request(url + "/api/" + path, json.dumps(body).encode() if body else None, headers)
    with urlopen(request, timeout=10) as response:
        return json.load(response).get("data")


def verify(stage):
    images = check_stack(new if stage == "candidate" else old, 2 if stage == "previous" else 3)
    data = json.loads(accounts.read_text()) if accounts.exists() else {"users": [], "images": images}
    if stage == "candidate":
        for svc in ("frontend", "user-service", "gateway-service"):
            assert images[svc] != data["images"][svc], svc
    elif stage == "recovered":
        assert images == data["images"] and len(data["users"]) == 2
    if stage != "recovered":
        credentials = {"email": stage + rid + "@example.com", "password": "Val!7" + secrets.token_hex(10)}
        api("auth/register", {**credentials, "firstName": "Sample", "lastName": "User"})
        data["users"].append({"login": credentials, "product": len(data["users"]) + 1})
    for user in data["users"]:
        token = api("auth/login", user["login"])["token"]
        profile = api("users/me", token=token)
        assert profile["email"] == user["login"]["email"]
        if "id" not in user:
            user["id"] = profile["id"]
            api("cart/items", {"productId": user["product"], "quantity": 2}, token)
        assert profile["id"] == user["id"]
        cart = api("cart", token=token)
        assert cart["customerId"] == user["id"]
        assert [(i["productId"], i["quantity"]) for i in cart["items"]] == [(user["product"], 2)]
    accounts.write_text(json.dumps(data))
    print(f"PASS {stage} accounts and cart contents verified with fresh logins = {len(data['users'])}")


def rollout():
    workflow = (Path(os.environ["GITHUB_WORKSPACE"]) / ".github/workflows/cd.yml").read_text()
    code = textwrap.dedent(workflow.split('> "${RUNNER_TEMP}/ssm-params.json"\n', 1)[1].split('\n          PY\n', 1)[0])
    assert "aws " not in code
    params = json.loads(sp.check_output([sys.executable, "-c", code], env={"SMOKE_URL": url, "TARGET_TAG": new}))
    script = "\n".join(params["commands"])
    assert params["executionTimeout"] == ["1020"] and "aws " not in script
    assert script.count(" pull;") == 1 and script.count("-f docker-compose.prod.yml") == 1
    for tag in (old, new):
        for svc in output(*compose, "config", "--services").splitlines():
            output("docker", "image", "inspect", "-f", "{{.Id}}", f"local/brevik-{svc}:{tag}")
    script = script.replace("/opt/brevik", str(root)).replace("/run/lock", str(root / "lock"))
    script = script.replace("-f docker-compose.prod.yml", "-f docker-compose.prod.yml -f docker-compose.loopback.yml")
    script = script.replace(" pull;", " pull --policy missing;")
    # Only the disposable host copy injects a failure after passing every candidate check.
    with Path("../ops/smoke-check.sh").open("a") as smoke:
        smoke.write("""
if grep -Fxq "IMAGE_TAG=val-$GITHUB_RUN_ID" .env.prod; then
    python3 -u "$GITHUB_WORKSPACE/.github/scripts/rehearse.py" candidate
    echo 'INJECT controlled failure after candidate smoke and data checks'
    date +%s.%N > "$RUNNER_TEMP/injected"
    exit 1
fi
""")
    start = time.time()
    result = sp.run(["/bin/sh", "-eu"], input=script, text=True, stderr=sp.PIPE, timeout=1020)
    end = time.time()
    for line in result.stderr.splitlines():
        if line.startswith(("Deployment failed.", "Rollback ", "FAIL ", "Error ")):
            print(line)
    assert marker.exists() and result.returncode == 1, result.returncode
    assert f"Rollback verified for {old}. Deployment remains failed." in result.stderr
    failure = float(marker.read_text())
    print(f"PASS controlled failure, exit 1, upgrade through injection {failure-start:.1f}s, recovery through smoke {end-failure:.1f}s")
    verify("recovered")
    print(f"PASS previous image IDs and both carts restored, elapsed through data checks {time.time()-failure:.1f}s")


os.umask(0o077)
stage = sys.argv[1]
if stage == "rollout":
    rollout()
else:
    verify(stage)
