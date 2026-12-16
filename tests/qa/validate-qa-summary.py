#!/usr/bin/env python3
"""Fail-closed machine-readable validator for BREVIK live QA ci-qa-summary.json."""

from __future__ import annotations

import json
import os
import sys

EXPECTED_SUITES = ("smoke", "e2e", "recovery", "security")
EXPECTED_PER_SUITE = 6
EXPECTED_TOTAL = len(EXPECTED_SUITES) * EXPECTED_PER_SUITE
SUITE_COUNT_KEYS = ("passed", "failed", "skipped", "notExecuted", "flaky", "infraFailed", "total")
ROOT_COUNT_KEYS = (
    "totalPassed",
    "totalFailed",
    "totalSkipped",
    "totalNotExecuted",
    "totalFlaky",
    "totalInfraFailed",
    "totalExpected",
)


def _no_duplicate_keys_hook(pairs: list[tuple[str, object]]) -> dict[str, object]:
    obj: dict[str, object] = {}
    for key, val in pairs:
        if key in obj:
            raise ValueError(f"Duplicate JSON key '{key}'")
        obj[key] = val
    return obj


def _require_non_neg_int(obj: dict[str, object], key: str, context: str) -> int:
    if key not in obj:
        raise ValueError(f"Missing required field '{key}' in {context}")
    val = obj[key]
    if isinstance(val, bool) or not isinstance(val, int) or val < 0:
        raise ValueError(f"Invalid integer field '{key}' in {context}: {val!r}")
    return val


def validate_summary_data(summary: object, *, check_report_files: bool = True) -> None:
    if not isinstance(summary, dict):
        raise ValueError("Summary root must be a JSON object")

    for req in ("timestamp", "suites", "overallStatus", *ROOT_COUNT_KEYS):
        if req not in summary or summary[req] is None:
            raise ValueError(f"Missing or null root field '{req}'")

    if not isinstance(summary["timestamp"], str) or not summary["timestamp"].strip():
        raise ValueError("Invalid root 'timestamp'")
    if summary["overallStatus"] != "PASS":
        raise ValueError(f"Overall QA status is not PASS: {summary['overallStatus']!r}")

    suites = summary["suites"]
    if not isinstance(suites, dict):
        raise ValueError("Root 'suites' must be an object")
    if set(suites.keys()) != set(EXPECTED_SUITES):
        missing = [s for s in EXPECTED_SUITES if s not in suites]
        extra = [s for s in suites if s not in EXPECTED_SUITES]
        raise ValueError(f"Suite set mismatch (missing={missing}, unexpected={extra})")

    sums = {k: 0 for k in SUITE_COUNT_KEYS}
    for name in EXPECTED_SUITES:
        entry = suites[name]
        ctx = f"suite '{name}'"
        if not isinstance(entry, dict):
            raise ValueError(f"Entry for {ctx} must be an object")
        if entry.get("status") != "PASS":
            raise ValueError(f"{ctx} did not PASS: {entry.get('status')!r}")

        counts = {k: _require_non_neg_int(entry, k, ctx) for k in SUITE_COUNT_KEYS}
        if counts["passed"] != EXPECTED_PER_SUITE or counts["total"] != EXPECTED_PER_SUITE:
            raise ValueError(f"{ctx} expected {EXPECTED_PER_SUITE}/{EXPECTED_PER_SUITE} passed, got {counts}")
        if any(counts[k] != 0 for k in ("failed", "skipped", "notExecuted", "flaky", "infraFailed")):
            raise ValueError(f"{ctx} has non-zero failure/skip/flaky/infra counts: {counts}")

        report_path = entry.get("report")
        if not isinstance(report_path, str) or not report_path.strip():
            raise ValueError(f"{ctx} missing valid 'report' path")
        if check_report_files and not os.path.isfile(report_path):
            raise ValueError(f"Missing machine-readable report file for {ctx}: {report_path}")

        for k in SUITE_COUNT_KEYS:
            sums[k] += counts[k]

    totals = {k: _require_non_neg_int(summary, k, "root") for k in ROOT_COUNT_KEYS}
    if totals["totalExpected"] != EXPECTED_TOTAL:
        raise ValueError(f"Expected totalExpected={EXPECTED_TOTAL}, got {totals['totalExpected']}")
    if totals["totalPassed"] != EXPECTED_TOTAL or totals["totalPassed"] != sums["passed"]:
        raise ValueError(f"Passed total mismatch: root={totals['totalPassed']}, suite_sum={sums['passed']}")

    for root_k, suite_k in (
        ("totalFailed", "failed"),
        ("totalSkipped", "skipped"),
        ("totalNotExecuted", "notExecuted"),
        ("totalFlaky", "flaky"),
        ("totalInfraFailed", "infraFailed"),
    ):
        if totals[root_k] != 0 or totals[root_k] != sums[suite_k]:
            raise ValueError(f"{root_k} mismatch or non-zero: root={totals[root_k]}, suite_sum={sums[suite_k]}")


def validate_summary_file(summary_path: str, *, check_report_files: bool = True) -> None:
    if not os.path.isfile(summary_path):
        raise ValueError(f"Missing QA summary file: {summary_path}")
    with open(summary_path, encoding="utf-8") as fh:
        summary = json.load(fh, object_pairs_hook=_no_duplicate_keys_hook)
    validate_summary_data(summary, check_report_files=check_report_files)


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("Usage: validate-qa-summary.py <path-to-ci-qa-summary.json>", file=sys.stderr)
        return 2
    try:
        validate_summary_file(argv[1], check_report_files=True)
    except Exception as exc:
        print(f"QA_SUMMARY_VALIDATION_FAILED: {exc}", file=sys.stderr)
        return 1
    print("Verified 24/24 live QA checks (6 smoke + 6 e2e + 6 recovery + 6 security).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
