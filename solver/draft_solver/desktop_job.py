"""Prepare, run and save a desktop companion job independently of the UI."""

import json
import tempfile
from dataclasses import dataclass
from pathlib import Path

from .job import JobInputError, compile_job
from .preflight import inspect_export
from .preview import build_preview_export
from .result_io import checkpoint_writer, result_metadata


@dataclass(frozen=True)
class PreparedDraft:
    original: dict
    source: dict
    rules: dict
    job: dict


def load_object(path: Path) -> dict:
    with path.open(encoding="utf-8-sig") as file:
        contents = json.load(file)
    if not isinstance(contents, dict):
        raise ValueError("В файле должен быть объект JSON.")
    return contents


def _write_new(path: Path, contents: dict):
    with path.open("x", encoding="utf-8") as file:
        try:
            json.dump(contents, file, ensure_ascii=False, indent=2)
            file.write("\n")
        except Exception:
            file.close()
            path.unlink(missing_ok=True)
            raise


def prepare_draft(export: dict, rules: dict, list_id: str, version_id: str, mode: str,
                  reconcile: bool) -> tuple[PreparedDraft | None, dict]:
    source = export
    if mode == "blank":
        partners = {row["name"] for row in export.get("classes", [])
                    if isinstance(row, dict) and isinstance(row.get("name"), str) and row.get("isPartner")}
        versions = []
        for version in export["scheduleVersions"]:
            if version.get("id") == version_id and isinstance(version.get("schedule"), dict):
                versions.append({**version, "schedule": {
                    name: days for name, days in version["schedule"].items() if name in partners}})
            else:
                versions.append(version)
        source = {**export, "scheduleVersions": versions}
        mode = "preserve"

    report = inspect_export(source, rules, list_id, version_id)
    if report["status"] != "ready":
        return None, report
    if rules.get("supplementalRequirements"):
        return None, {**report, "status": "blocked", "errors": [
            "В правилах есть дополнительные занятия. Добавьте их в список занятий РШР, чтобы сохранить черновик."]}
    try:
        job = compile_job(source, rules, list_id, version_id, mode=mode, reconcile_stale_ids=reconcile)
    except JobInputError as error:
        return None, {**report, "status": "blocked", "errors": [str(error)]}
    return PreparedDraft(export, source, rules, job), report


def run_draft(prepared: PreparedDraft, parent: Path, seconds: int, progress, cancelled) -> dict:
    from .solver import solve_job

    folder = Path(tempfile.mkdtemp(prefix="rshr-draft-", dir=parent))
    _write_new(folder / "source.json", prepared.source)
    _write_new(folder / "rules.json", prepared.rules)
    metadata = result_metadata(prepared.job)
    save = checkpoint_writer(folder / "checkpoint", metadata)
    progress({"event": "runFolder", "path": folder})
    return solve_job(prepared.job, max_seconds=seconds, progress=progress,
                     checkpoint=save, cancelled=cancelled)


def save_draft(prepared: PreparedDraft, checkpoint: Path, output: Path):
    result = load_object(checkpoint)
    original_versions = prepared.original["scheduleVersions"]
    names = {version["name"] for version in original_versions}
    name = "Пробный черновик"
    number = 2
    while name in names:
        name = f"Пробный черновик {number}"
        number += 1
    preview = build_preview_export(prepared.source, prepared.rules, result, name)
    # A blank run uses an isolated copy of the selected grid for the solve;
    # the exported file keeps the original version as well as the new draft.
    preview["scheduleVersions"] = [*original_versions, preview["scheduleVersions"][-1]]
    _write_new(output, preview)
