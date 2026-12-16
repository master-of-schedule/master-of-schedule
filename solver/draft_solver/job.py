"""Compile a checked lesson list into exact lesson occurrences for the solver."""

from __future__ import annotations

from collections import defaultdict
from typing import Any

from .preflight import DAYS, inspect_export
from .reconcile import exact_requirement_match, requirement_matches_lesson


class JobInputError(ValueError):
    """The selected inputs cannot safely become a solver job."""


def _placed_lessons(version: dict[str, Any] | None):
    if not version:
        return
    for class_name, days in version["schedule"].items():
        for day, periods in days.items():
            for period, cell in periods.items():
                for lesson in cell["lessons"]:
                    yield class_name, DAYS.index(day) * 8 + int(period) - 1, lesson


def compile_job(export: dict[str, Any], rules: dict[str, Any], lesson_list_id: str,
                version_id: str | None = None, *, mode: str = "preserve",
                reconcile_stale_ids: bool = False) -> dict[str, Any]:
    """Use requirements as authority; old cells only give placements or protected anchors.

    ``preserve`` locks all source lessons. ``rearrange`` keeps their positions as
    quality hints but locks partner classes. Neither mode discards source lessons.
    """
    if mode not in ("preserve", "rearrange"):
        raise JobInputError("Mode must be preserve or rearrange.")
    inspection = inspect_export(export, rules, lesson_list_id, version_id)
    if inspection["status"] != "ready":
        raise JobInputError("Preflight blocked: " + "; ".join(inspection["errors"]))
    version = next((item for item in export["scheduleVersions"]
                    if item["id"] == version_id), None) if version_id else None
    requirements = [item for item in export["lessonRequirements"]
                    if item.get("lessonListId") == lesson_list_id]
    requirements += rules["supplementalRequirements"]
    requirement_by_id = {item["id"]: item for item in requirements}
    groups = {item["name"]: item for item in export["groups"]}
    partners = {item["name"] for item in export["classes"] if item.get("isPartner")}
    existing: dict[str, list[tuple[int, dict[str, Any]]]] = defaultdict(list)
    reconciliations = []
    unlinked = 0
    for class_name, slot, lesson in _placed_lessons(version):
        requirement = requirement_by_id.get(lesson["requirementId"])
        if requirement is not None and not requirement_matches_lesson(
                class_name, lesson, requirement, export["groups"]):
            if not reconcile_stale_ids:
                raise JobInputError(f"Placed lesson {lesson['id']} disagrees with its requirement.")
            requirement = None
        if requirement is None and reconcile_stale_ids:
            matched_id = exact_requirement_match(class_name, lesson, requirements,
                                                 export["groups"])
            if matched_id:
                requirement = requirement_by_id[matched_id]
                reconciliations.append({"sourceLessonId": lesson["id"],
                                        "oldRequirementId": lesson["requirementId"],
                                        "requirementId": matched_id})
        if requirement is None:
            unlinked += 1
            continue
        expected_class = (requirement["classOrGroup"] if requirement["type"] == "class"
                          else groups[requirement["classOrGroup"]]["className"])
        if (class_name != expected_class or lesson.get("subject") != requirement["subject"]
                or lesson.get("teacher") != requirement["teacher"]
                or lesson.get("teacher2") != requirement.get("teacher2")):
            raise JobInputError(f"Placed lesson {lesson['id']} disagrees with its requirement.")
        existing[requirement["id"]].append((slot, lesson))
    if unlinked:
        raise JobInputError(f"Source has {unlinked} unmatched lessons; add explicit supplemental requirements or resolve them deliberately.")

    occurrences = []
    for requirement in sorted(requirements, key=lambda item: item["id"]):
        rid = requirement["id"]
        class_name = (requirement["classOrGroup"] if requirement["type"] == "class"
                      else groups[requirement["classOrGroup"]]["className"])
        placed = sorted(existing[rid], key=lambda entry: (entry[0], entry[1]["id"]))
        if len(placed) > requirement["countPerWeek"]:
            raise JobInputError(f"Requirement {rid} has surplus source placements.")
        if class_name in partners and len(placed) != requirement["countPerWeek"]:
            raise JobInputError(f"Partner-class requirement {rid} has missing fixed lessons.")
        for index in range(requirement["countPerWeek"]):
            old_slot, old_lesson = placed[index] if index < len(placed) else (None, None)
            occurrence = {
                "id": f"{rid}#{index + 1}",
                "requirementId": rid,
                "className": class_name,
                "groupName": requirement["classOrGroup"] if requirement["type"] == "group" else None,
                "subject": requirement["subject"],
                "teacher": requirement["teacher"],
                "teacher2": requirement.get("teacher2"),
                "allowedDays": requirement.get("allowedDays", list(DAYS)),
                "oldSlot": old_slot,
                "oldRoom": old_lesson.get("room") if old_lesson else None,
                "sourceLessonId": old_lesson["id"] if old_lesson else None,
                "fixed": old_slot is not None and (mode == "preserve" or class_name in partners),
            }
            allowed_rooms = (rules.get("subjectRoomRules", {})
                             .get(requirement["subject"], {}).get("allowedRooms"))
            if (occurrence["fixed"] and class_name not in partners and allowed_rooms
                    and occurrence["oldRoom"] and occurrence["oldRoom"] not in allowed_rooms):
                raise JobInputError(
                    f"Protected lesson {occurrence['id']} uses a room forbidden by its subject rule; use rearrange mode.")
            occurrences.append(occurrence)
    return {
        "format": "rshr-draft-job",
        "version": 1,
        "sourceFingerprint": inspection["sourceFingerprint"],
        "lessonListId": lesson_list_id,
        "sourceVersionId": version_id,
        "mode": mode,
        "occurrences": occurrences,
        "reconciliations": reconciliations,
        "teachers": [{**teacher, "bans": rules["teacherRules"].get(teacher["name"], {}).get(
            "bans", teacher.get("bans", {}))} for teacher in export["teachers"]],
        "rooms": export["rooms"],
        "classes": export["classes"],
        "groups": export["groups"],
        "rules": rules,
    }
