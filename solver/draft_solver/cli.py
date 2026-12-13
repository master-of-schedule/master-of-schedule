"""Command-line entry point for the native draft companion."""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
from pathlib import Path

from .job import JobInputError, compile_job
from .preflight import inspect_export


def _load_json(path: Path) -> object:
    with path.open("r", encoding="utf-8") as source:
        return json.load(source)


def _checkpoint_writer(directory: Path, metadata: dict):
    directory.mkdir()
    temporary = directory / "best.tmp"
    destination = directory / "best.json"

    def save(candidate):
        try:
            with temporary.open("x", encoding="utf-8") as output:
                json.dump({**metadata, **candidate}, output, ensure_ascii=False, indent=2)
                output.write("\n")
                output.flush()
                os.fsync(output.fileno())
            temporary.replace(destination)
        finally:
            temporary.unlink(missing_ok=True)

    return save


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="rshr-draft-solver")
    commands = parser.add_subparsers(dest="command", required=True)
    inspect = commands.add_parser("inspect", help="Check a draft job without changing its files")
    solve = commands.add_parser("solve", help="Build a complete draft in a separate result file")
    preview = commands.add_parser("preview-export", help="Append a validated draft to a new RSHR export for isolated review")
    prepare = commands.add_parser("prepare-rules", help="Convert rule workbooks to a reviewed snapshot")
    review = commands.add_parser("review-input", help="Explain source/list differences for review")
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
    solve.add_argument("--repair-seconds", type=float, help="Time cap for an optional screened repair pass")
    solve.add_argument("--repair-min-moves", type=int, help="Moves in the first valid draft needed to try repair")
    solve.add_argument("--checkpoint-dir", type=Path,
                       help="New directory for the best validated result (best.json)")
    preview.add_argument("--export", type=Path, required=True)
    preview.add_argument("--rules", type=Path, required=True)
    preview.add_argument("--result", type=Path, required=True)
    preview.add_argument("--name", required=True)
    preview.add_argument("--output", type=Path, required=True)
    prepare.add_argument("--export", type=Path, required=True)
    prepare.add_argument("--teachers", type=Path, required=True)
    prepare.add_argument("--rooms", type=Path, required=True)
    prepare.add_argument("--parallels", type=Path, required=True)
    prepare.add_argument("--policy", type=Path)
    prepare.add_argument("--output", type=Path, required=True)
    prepare.add_argument("--review", type=Path, required=True)
    review.add_argument("--export", type=Path, required=True)
    review.add_argument("--lesson-list-id", required=True)
    review.add_argument("--version-id", required=True)
    review.add_argument("--rule-review", type=Path, required=True)
    review.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    if args.command == "solve" and (not math.isfinite(args.max_seconds)
                                    or args.max_seconds <= 0 or args.workers <= 0):
        parser.error("--max-seconds and --workers must be positive")
    if args.command == "solve" and (args.repair_seconds is not None or args.repair_min_moves is not None):
        if (args.repair_seconds is None or not math.isfinite(args.repair_seconds) or args.repair_seconds <= 0
                or args.repair_min_moves is None or args.repair_min_moves < 0):
            parser.error("Provide positive --repair-seconds and non-negative --repair-min-moves together.")
        if args.mode != "rearrange" or args.version_id is None:
            parser.error("Screened repair requires --mode rearrange and an existing --version-id.")
    try:
        export = _load_json(args.export)
        rules = _load_json(args.rules) if args.command in ("inspect", "solve", "preview-export") else None
        draft_result = _load_json(args.result) if args.command == "preview-export" else None
        policy = _load_json(args.policy) if args.command == "prepare-rules" and args.policy else None
        rule_review = _load_json(args.rule_review) if args.command == "review-input" else None
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        print(json.dumps({"status": "blocked", "errors": [str(error)]}, ensure_ascii=False),
              file=sys.stderr)
        return 2
    if args.command == "prepare-rules":
        from .rules_from_workbooks import WorkbookInputError, prepare_rules

        if args.output == args.review or args.output.exists() or args.review.exists():
            print("Rule output and review must be two new, different files.", file=sys.stderr)
            return 2
        try:
            prepared = prepare_rules(export, args.teachers, args.rooms, args.parallels,
                                     policy=policy)
            with args.output.open("x", encoding="utf-8") as destination:
                json.dump(prepared["rules"], destination, ensure_ascii=False, indent=2)
                destination.write("\n")
            with args.review.open("x", encoding="utf-8") as destination:
                json.dump(prepared["review"], destination, ensure_ascii=False, indent=2)
                destination.write("\n")
        except (WorkbookInputError, OSError, ValueError, KeyError) as error:
            print(json.dumps({"status": "blocked", "errors": [str(error)]}, ensure_ascii=False),
                  file=sys.stderr)
            return 2
        print(json.dumps({"status": "prepared", "review": prepared["review"]},
                         ensure_ascii=False))
        return 0
    if args.command == "review-input":
        from .review_input import render_review_markdown, review_source

        try:
            summary = review_source(export, args.lesson_list_id, args.version_id)
            with args.output.open("x", encoding="utf-8") as destination:
                destination.write(render_review_markdown(summary, rule_review))
        except (OSError, ValueError, KeyError, TypeError) as error:
            print(json.dumps({"status": "blocked", "errors": [str(error)]}, ensure_ascii=False),
                  file=sys.stderr)
            return 2
        print(json.dumps({"status": "reviewed", "missing": summary["missingCount"],
                          "surplus": summary["surplusCount"],
                          "groupIssues": len(summary["groupIssues"])}, ensure_ascii=False))
        return 0
    if args.command == "preview-export":
        from .preview import PreviewInputError, build_preview_export

        try:
            preview_data = build_preview_export(export, rules, draft_result, args.name)
            with args.output.open("x", encoding="utf-8") as destination:
                json.dump(preview_data, destination, ensure_ascii=False, indent=2)
                destination.write("\n")
        except (PreviewInputError, OSError, TypeError, KeyError) as error:
            print(json.dumps({"status": "blocked", "errors": [str(error)]}, ensure_ascii=False),
                  file=sys.stderr)
            return 2
        print(json.dumps({"status": "created", "newVersionId": preview_data["scheduleVersions"][-1]["id"],
                          "placements": len(draft_result["placements"])}, ensure_ascii=False))
        return 0
    if args.command == "inspect":
        result = inspect_export(export, rules, args.lesson_list_id, args.version_id)
    else:
        from .repair import RepairOptions
        from .solver import solve_job

        try:
            job = compile_job(export, rules, args.lesson_list_id, args.version_id,
                              mode=args.mode, reconcile_stale_ids=args.reconcile_stale_ids)
        except JobInputError as error:
            result = {"format": "rshr-draft-result", "version": 1,
                      "status": "blocked", "errors": [str(error)], "placements": []}
        else:
            metadata = {"format": "rshr-draft-result", "version": 1,
                        "sourceFingerprint": job["sourceFingerprint"],
                        "lessonListId": job["lessonListId"],
                        "sourceVersionId": job["sourceVersionId"],
                        "mode": job["mode"], "reconciliations": job["reconciliations"]}

            def progress(event):
                print(json.dumps(event, ensure_ascii=False), file=sys.stderr, flush=True)

            try:
                if args.output.exists() or args.output.is_symlink():
                    raise FileExistsError(f"Result file already exists: {args.output}")
                repair = (RepairOptions(args.repair_seconds, args.repair_min_moves)
                          if args.repair_seconds is not None else None)
                checkpoint_dir = args.checkpoint_dir
                if repair is not None and checkpoint_dir is None:
                    checkpoint_dir = args.output.with_name(args.output.name + ".checkpoint")
                if checkpoint_dir and args.output.resolve() in (
                        checkpoint_dir.resolve() / "best.json",
                        checkpoint_dir.resolve() / "best.tmp"):
                    raise ValueError("Final output must be separate from the checkpoint files.")
                checkpoint = _checkpoint_writer(checkpoint_dir, metadata) if checkpoint_dir else None
                candidate = solve_job(job, max_seconds=args.max_seconds, workers=args.workers,
                                      repair=repair, progress=progress, checkpoint=checkpoint)
            except (OSError, ValueError) as error:
                print(json.dumps({"status": "blocked", "errors": [str(error)]}, ensure_ascii=False),
                      file=sys.stderr)
                return 2
            result = {**metadata, **candidate}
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
