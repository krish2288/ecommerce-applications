import json, os, subprocess, sys, time, uuid

host = os.environ["KAFKA_HOST"]
ca = os.environ["KAFKA_CA"]
token = os.environ["KAFKA_TOKEN"]
run_id = os.environ["KAFKA_RUN_ID"]

def api(method, path, body=None, auth=True, headers=None):
    cfg = [
        'silent', 'show-error', 'compressed',
        f'cacert = "{ca}"',
        f'resolve = "{host}:18443:127.0.0.1"',
        'connect-timeout = 5',
        'max-time = 15',
        f'request = "{method}"',
        'write-out = "\\n%{http_code}"',
        f'url = "https://{host}:18443{path}"',
    ]
    if auth:
        cfg.append(f'header = "Authorization: Bearer {token}"')
    if headers:
        for k, v in headers.items():
            cfg.append(f'header = "{k}: {v}"')
    cmd = ["curl", "-K", "-"]
    if body is not None:
        cfg.append('header = "Content-Type: application/json"')
        cmd.extend(["--data-binary", json.dumps(body)])
    proc = subprocess.run(cmd, input="\n".join(cfg) + "\n", text=True, capture_output=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"{method} {path} curl rc={proc.returncode}")
    raw, _, status_str = proc.stdout.rpartition("\n")
    status = int(status_str.strip()) if status_str.strip().isdigit() else 0
    data = json.loads(raw) if raw.strip().startswith("{") else {}
    return status, data

code, inv0 = api("GET", "/api/inventory/1", auth=False)
if code != 200 or "data" not in inv0:
    sys.exit(f"FAIL kafka lifecycle: initial inventory GET {code}")
avail0 = inv0["data"]["availableQuantity"]
resv0 = inv0["data"]["reservedQuantity"]

code, cart_res = api("POST", "/api/cart/items", {"productId": 1, "quantity": 1})
if code not in (200, 201):
    sys.exit(f"FAIL kafka lifecycle: add to cart HTTP {code}")

ord_key = f"val-ord-{run_id}-{uuid.uuid4().hex[:12]}"
code, ord_res = api("POST", "/api/orders",
                    {"shippingAddress": "221B Validation Lane, Mumbai 400001"},
                    headers={"Idempotency-Key": ord_key})
if code not in (200, 201) or "data" not in ord_res:
    sys.exit(f"FAIL kafka lifecycle: create order HTTP {code}")
order_id = ord_res["data"]["id"]
final_amt = ord_res["data"]["finalAmount"]
currency = ord_res["data"]["currency"]

reserved = False
for _ in range(30):
    code, o = api("GET", f"/api/orders/{order_id}")
    if code == 200 and o.get("data", {}).get("inventoryStatus") == "RESERVED":
        reserved = True
        break
    time.sleep(1)
if not reserved:
    sys.exit(f"FAIL kafka lifecycle: order {order_id} did not reach inventoryStatus=RESERVED")

code, inv1 = api("GET", "/api/inventory/1", auth=False)
if code != 200 or inv1["data"]["availableQuantity"] != avail0 - 1 or inv1["data"]["reservedQuantity"] != resv0 + 1:
    sys.exit(f"FAIL kafka lifecycle: reservation stock mismatch before=({avail0},{resv0}) after=({inv1.get('data',{}).get('availableQuantity')},{inv1.get('data',{}).get('reservedQuantity')})")

pay_key = f"val-pay-{run_id}-{uuid.uuid4().hex[:12]}"
code, pay_res = api("POST", "/api/payments",
                    {"orderId": order_id, "amount": final_amt, "currency": currency, "paymentMethod": "CARD"},
                    headers={"Idempotency-Key": pay_key})
if code not in (200, 201) or pay_res.get("data", {}).get("status") != "COMPLETED":
    sys.exit(f"FAIL kafka lifecycle: payment HTTP {code} status={pay_res.get('data',{}).get('status')}")

confirmed = False
for _ in range(30):
    code, o = api("GET", f"/api/orders/{order_id}")
    d = o.get("data", {}) if code == 200 else {}
    if d.get("orderStatus") == "CONFIRMED" and d.get("paymentStatus") == "COMPLETED" and d.get("inventoryStatus") == "CONFIRMED":
        confirmed = True
        break
    time.sleep(1)
if not confirmed:
    sys.exit(f"FAIL kafka lifecycle: order {order_id} did not reach CONFIRMED/COMPLETED/CONFIRMED")

deducted = False
for _ in range(20):
    code, inv2 = api("GET", "/api/inventory/1", auth=False)
    d = inv2.get("data", {}) if code == 200 else {}
    if d.get("availableQuantity") == avail0 - 1 and d.get("reservedQuantity") == resv0:
        deducted = True
        break
    time.sleep(1)
if not deducted:
    sys.exit(f"FAIL kafka lifecycle: stock deduction did not converge for product 1")

notif_ok = False
for _ in range(20):
    code, nres = api("GET", "/api/notifications?page=0&size=20")
    items = nres.get("data", {}).get("content", []) if code == 200 else []
    if any(item.get("orderId") == order_id for item in items):
        notif_ok = True
        break
    time.sleep(1)
if not notif_ok:
    sys.exit(f"FAIL kafka lifecycle: no customer notification persisted for order {order_id}")

print(f"PASS kafka lifecycle: orderId={order_id} reserved->paid->confirmed->deducted->notified (avail {avail0}->{avail0-1}, resv {resv0}->{resv0+1}->{resv0})")
