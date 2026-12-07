"""Command-line entry point for the native draft companion."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .job import JobInputError, compile_job
from .preflight import inspect_export


def _load_json(path: Path) -> object:
    with path.open("r", encoding="utf-8") as source:
        return json.load(source)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="rshr-draft-solver")
    commands = parser.add_subparsers(dest="command", required=True)
    inspect = commands.add_parser("inspect", help="Check a draft job without changing its files")
    solve = commands.add_parser("solve", help="Build a complete draft in a separate result file")
    for command in (inspect, solve):
        command.add_argument("--export", type=Path, required=True)
        command.add_argument("--rules", type=Path, required=True)
        command.add_argument("--lesson-list-id", required=True)
        command.add_argument("--version-id")
        command.add_argument("--output", type=Path, required=command is solve)
    solve.add_argument("--mode", choices=("preserve", "rearrange"), default="preserve")
    solve.add_argument("--reconcile-stale-ids", action="store_true")
    solve.add_argument("--max-seconds", type=float, default=3600)
    solve.add_argument("--workers", type=int, default=4)
    args = parser.parse_args(argv)
    if args.command == "solve" and (args.max_seconds <= 0 or args.workers <= 0):
        parser.error("--max-seconds and --workers must be positive")
    try:
        export = _load_json(args.export)
        rules = _load_json(args.rules)
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        print(json.dumps({"status": "blocked", "errors": [str(error)]}, ensure_ascii=False),
              file=sys.stderr)
        return 2
    if args.command == "inspect":
        result = inspect_export(export, rules, args.lesson_list_id, args.version_id)
    else:
        from .solver import solve_job

        try:
            job = compile_job(export, rules, args.lesson_list_id, args.version_id,
                              mode=args.mode, reconcile_stale_ids=args.reconcile_stale_ids)
        except JobInputError as error:
            result = {"format": "rshr-draft-result", "version": 1,
                      "status": "blocked", "errors": [str(error)], "placements": []}
        else:
            try:
                candidate = solve_job(job, max_seconds=args.max_seconds, workers=args.workers)
            except KeyboardInterrupt:
                candidate = {"status": "cancelled", "placements": [],
                             "reason": "User cancelled the calculation."}
            result = {"format": "rshr-draft-result", "version": 1,
                      "sourceFingerprint": job["sourceFingerprint"],
                      "lessonListId": job["lessonListId"],
                      "sourceVersionId": job["sourceVersionId"],
                      "mode": job["mode"], **candidate}
            result["reconciliations"] = job["reconciliations"]
    serialized = json.dumps(result, ensure_ascii=False, indent=2)
    try:
        if args.output:
            with args.output.open("x", encoding="utf-8") as destination:
                destination.write(serialized + "\n")
        else:
            print(serialized)
    except OSError as error:
        print(json.dumps({"status": "blocked", "errors": [str(error)]}, ensure_ascii=False),
              file=sys.stderr)
        return 2
    return 0 if result["status"] in ("ready", "complete") else 2


if __name__ == "__main__":
    raise SystemExit(main())
