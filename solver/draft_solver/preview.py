"""Create an isolated RSHR export for reviewing a validated native draft."""

from __future__ import annotations

import copy
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from .job import JobInputError, compile_job
from .preflight import DAYS
from .validate import validate_candidate


class PreviewInputError(ValueError):
    """The result cannot safely be attached to the supplied export."""


def build_preview_export(export: dict[str, Any], rules: dict[str, Any],
                         result: dict[str, Any], name: str) -> dict[str, Any]:
    """Append one technical version without changing the source object or file."""
    if not name.strip():
        raise PreviewInputError("A preview version name is required.")
    if result.get("format") != "rshr-draft-result" or result.get("version") != 1:
        raise PreviewInputError("Unsupported draft result format.")
    if result.get("status") != "complete":
        raise PreviewInputError("Only a complete draft can become a preview version.")
    if result.get("mode") not in ("preserve", "rearrange"):
        raise PreviewInputError("Unknown draft mode.")
    if any(version.get("name") == name.strip() for version in export.get("scheduleVersions", [])):
        raise PreviewInputError("A timetable version with this name already exists.")
    try:
        job = compile_job(export, rules, result.get("lessonListId"),
                          result.get("sourceVersionId"), mode=result["mode"],
                          reconcile_stale_ids=bool(result.get("reconciliations")))
    except (JobInputError, KeyError, TypeError) as error:
        raise PreviewInputError(f"Source export or rules cannot be compiled: {error}") from error
    if result.get("sourceFingerprint") != job["sourceFingerprint"]:
        raise PreviewInputError("Source export or rule snapshot differs from the solved input.")
    if result.get("reconciliations", []) != job["reconciliations"]:
        raise PreviewInputError("Requirement reconciliation differs from the solved input.")
    if job["rules"]["supplementalRequirements"]:
        raise PreviewInputError("Preview export cannot yet attach supplemental requirements to the lesson list.")
    placements = result.get("placements")
    if not isinstance(placements, list):
        raise PreviewInputError("Draft result has no placement list.")
    violations = validate_candidate(job, placements)
    if violations:
        raise PreviewInputError("Draft result failed independent validation: " + violations[0])

    source_version = next((version for version in export["scheduleVersions"]
                           if version["id"] == result.get("sourceVersionId")), None)
    version_id = "draft-preview-" + uuid4().hex
    schedule: dict[str, dict[str, dict[str, dict[str, Any]]]] = {}
    occurrences = {item["id"]: item for item in job["occurrences"]}
    for row in placements:
        lesson = occurrences[row["occurrenceId"]]
        day_index, period_index = divmod(row["slot"], 8)
        cell = schedule.setdefault(lesson["className"], {}).setdefault(
            DAYS[day_index], {}).setdefault(str(period_index + 1), {"lessons": []})
        placed = {"id": "draft-lesson-" + uuid4().hex,
                  "requirementId": lesson["requirementId"],
                  "subject": lesson["subject"], "teacher": lesson["teacher"],
                  "room": row["room"]}
        if lesson["teacher2"]:
            placed["teacher2"] = lesson["teacher2"]
        if lesson["groupName"]:
            placed["group"] = lesson["groupName"]
        cell["lessons"].append(placed)
    for days in schedule.values():
        for periods in days.values():
            for cell in periods.values():
                cell["lessons"].sort(key=lambda lesson: lesson["requirementId"])

    version = {"id": version_id, "name": name.strip(), "type": "technical",
               "createdAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
               "schedule": schedule, "substitutions": [], "temporaryLessons": [],
               "removedLessons": [], "sickLeaves": [], "acknowledgedConflictKeys": [],
               "isActiveTemplate": False, "daysPerWeek": source_version.get(
                   "daysPerWeek", 5) if source_version else 5,
               "lessonListId": job["lessonListId"],
               "comment": "Пробный автоматический черновик. Проверьте расписание перед использованием."}
    if source_version:
        base_template = (source_version["id"] if source_version["type"] == "template"
                         else source_version.get("baseTemplateId"))
        if base_template:
            version["baseTemplateId"] = base_template

    preview = copy.deepcopy(export)
    preview["exportedAt"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    preview["scheduleVersions"].append(version)
    return preview
