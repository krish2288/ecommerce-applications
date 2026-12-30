import sys

def parse_offsets(path, allow_uncommitted=False):
    rows = {}
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            parts = line.split()
            if len(parts) < 6 or parts[0] == "GROUP":
                continue
            grp, topic, part, cur, end, lag = parts[:6]
            if not (part.isdigit() and end.isdigit()):
                return None, f"non-numeric partition/log-end row: {grp} {topic} p={part} cur={cur} end={end} lag={lag}"
            if cur.isdigit() and lag.isdigit():
                rows[(grp, topic, int(part))] = (int(cur), int(end), int(lag))
            elif allow_uncommitted and cur == "-" and lag in ("-", "0"):
                rows[(grp, topic, int(part))] = (None, int(end), None)
            else:
                return None, f"non-numeric offset row: {grp} {topic} p={part} cur={cur} end={end} lag={lag}"
    return rows, None

before, err_b = parse_offsets(sys.argv[1], allow_uncommitted=True)
after, err_a = parse_offsets(sys.argv[2], allow_uncommitted=False)
if err_b:
    sys.exit(f"FAIL before-offsets parse: {err_b}")
if err_a:
    sys.exit(f"FAIL after-offsets parse: {err_a}")

expected_pairs = {
    ("inventory-service-group", "order-events"),
    ("payment-service-group", "order-events"),
    ("notification-service-group", "order-events"),
    ("order-service-group", "inventory-events"),
    ("notification-service-group", "inventory-events"),
    ("order-service-group", "payment-events"),
    ("notification-service-group", "payment-events"),
}
if not before:
    sys.exit("FAIL: empty Kafka baseline offsets")
if not after:
    sys.exit("FAIL: no Kafka consumer group offsets found after workload")

before_pairs = {(g, t) for (g, t, _) in before}
missing_before = sorted(expected_pairs - before_pairs)
if missing_before:
    sys.exit(f"FAIL: missing expected baseline consumer-group/topic offsets: {missing_before}")

present_pairs = {(g, t) for (g, t, _) in after}
missing_after = sorted(expected_pairs - present_pairs)
if missing_after:
    sys.exit(f"FAIL: missing expected post-workload consumer-group/topic offsets: {missing_after}")

for (g, t, p), (cur, end, lag) in sorted(after.items()):
    if end <= 0:
        sys.exit(f"FAIL: empty topic offset for {g}/{t}[{p}] end={end}")
    if lag != 0 or cur != end:
        sys.exit(f"FAIL: non-zero lag for {g}/{t}[{p}] cur={cur} end={end} lag={lag}")

for pair in sorted(expected_pairs):
    b_rows = [v for (g, t, _), v in before.items() if (g, t) == pair]
    a_rows = [v for (g, t, _), v in after.items() if (g, t) == pair]
    b_end = sum(v[1] for v in b_rows)
    a_end = sum(v[1] for v in a_rows)
    a_cur = sum(v[0] for v in a_rows)
    if a_end <= b_end:
        sys.exit(f"FAIL: log-end offsets did not advance for {pair}: before_end={b_end} after_end={a_end}")
    if all(v[0] is not None for v in b_rows):
        b_cur = sum(v[0] for v in b_rows)
        if a_cur <= b_cur:
            sys.exit(f"FAIL: committed offsets did not advance for {pair}: before_cur={b_cur} after_cur={a_cur}")
        cur_summary = f"{b_cur}->{a_cur}"
    else:
        if a_cur <= 0:
            sys.exit(f"FAIL: uncommitted baseline did not advance to positive offset for {pair}: after_cur={a_cur}")
        cur_summary = f"uncommitted->{a_cur}"
    print(f"PASS kafka {pair[0]}/{pair[1]}: cur {cur_summary}, end {b_end}->{a_end}, lag=0")
