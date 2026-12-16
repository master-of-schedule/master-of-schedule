"""Validate a draft job before any timetable search starts."""

from __future__ import annotations

import hashlib
import json
import re
from collections import Counter, defaultdict
from typing import Any

from .reconcile import exact_requirement_match, requirement_matches_lesson

EXPORT_SCHEMA_VERSION = "3.11"
RULE_FORMAT = "rshr-draft-rules"
RULE_VERSION = 1
DAYS = ("Пн", "Вт", "Ср", "Чт", "Пт")
ALL_DAYS = DAYS + ("Сб", "Вс")


def _record(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _records(value: Any) -> list[dict[str, Any]]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _named_records(value: list[Any], field: str, errors: list[str]) -> list[dict[str, Any]]:
    records = _records(value)
    if len(records) != len(value):
        errors.append(f"Export field {field} contains non-object entries.")
    return records


def _positive_int(value: Any, *, allow_zero: bool = False) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= (0 if allow_zero else 1)


def _optional_positive_int(value: Any, *, maximum: int | None = None,
                           allow_zero: bool = False) -> bool:
    return value is None or (_positive_int(value, allow_zero=allow_zero)
                             and (maximum is None or value <= maximum))


def _string_list(value: Any) -> bool:
    return isinstance(value, list) and all(isinstance(item, str) and item.strip() for item in value)


def validate_rules(rules: Any) -> list[str]:
    """Return all structural rule-snapshot errors without guessing missing values."""
    errors: list[str] = []
    if not isinstance(rules, dict):
        return ["Rule snapshot must be a JSON object."]
    if rules.get("format") != RULE_FORMAT or rules.get("version") != RULE_VERSION:
        errors.append(f"Rule snapshot must use {RULE_FORMAT} version {RULE_VERSION}.")
    for field in ("teacherRules", "roomRules", "gradeSubjectRules"):
        if not isinstance(rules.get(field), dict):
            errors.append(f"Rule snapshot field {field} must be an object.")
    for field in ("exceptions", "supplementalRequirements"):
        if not isinstance(rules.get(field), list):
            errors.append(f"Rule snapshot field {field} must be an array.")
    if errors:
        return errors

    for teacher, raw in rules["teacherRules"].items():
        value = _record(raw)
        if not isinstance(teacher, str) or not teacher.strip() or not isinstance(raw, dict):
            errors.append("Every teacher rule needs a nonempty teacher name and an object value.")
            continue
        if not _optional_positive_int(value.get("maxLessonsPerClassPerDay")):
            errors.append(f"Invalid class-day limit for teacher {teacher}.")
        if not _optional_positive_int(value.get("maxLessonsPerDay"), maximum=8):
            errors.append(f"Invalid advisory daily limit for teacher {teacher}.")
        for field in ("maxConsecutiveGaps", "maxGapsPerDay"):
            if not _optional_positive_int(value.get(field), maximum=8, allow_zero=True):
                errors.append(f"Invalid advisory {field} for teacher {teacher}.")
        if "bans" in value and (not isinstance(value["bans"], dict) or any(
                day not in ALL_DAYS or not isinstance(periods, list)
                or any(not _positive_int(period) or period > 8 for period in periods)
                for day, periods in value["bans"].items())):
            errors.append(f"Invalid time bans in rule snapshot for teacher {teacher}.")
    for code, raw in rules["roomRules"].items():
        value = _record(raw)
        if not isinstance(code, str) or not code.strip() or not isinstance(raw, dict):
            errors.append("Every room rule needs a nonempty room code and an object value.")
            continue
        if "capacity" not in value or not _optional_positive_int(value.get("capacity")):
            errors.append(f"Invalid capacity for room {code}.")
        if not _positive_int(value.get("multiClass")):
            errors.append(f"Invalid simultaneous-class limit for room {code}.")
        for field in ("allowedSubjects", "preferredSubjects"):
            if not _string_list(value.get(field)):
                errors.append(f"Invalid {field} list for room {code}.")
        if "manualOnly" in value and not isinstance(value["manualOnly"], bool):
            errors.append(f"Invalid manualOnly flag for room {code}.")
    subject_room_rules = rules.get("subjectRoomRules", {})
    if not isinstance(subject_room_rules, dict):
        errors.append("subjectRoomRules must be an object.")
    else:
        for subject, raw in subject_room_rules.items():
            allowed = _record(raw).get("allowedRooms")
            if (not isinstance(subject, str) or not subject.strip()
                    or not isinstance(raw, dict)
                    or not _string_list(allowed) or not allowed
                    or len(set(allowed)) != len(allowed)
                    or any(code not in rules["roomRules"] for code in allowed)):
                errors.append(f"Invalid subject room rule for {subject!r}.")
            elif any((subjects := _record(rules["roomRules"][code]).get("allowedSubjects"))
                     and isinstance(subjects, list) and subject not in subjects
                     for code in allowed):
                errors.append(f"Subject room rule for {subject!r} conflicts with a room subject list.")
    for grade, subjects in rules["gradeSubjectRules"].items():
        if not isinstance(grade, str) or not re.fullmatch(r"\d+", grade) or not isinstance(subjects, dict):
            errors.append("Grade-subject rules must use numeric grade keys and object values.")
            continue
        for subject, raw in subjects.items():
            value = _record(raw)
            if not isinstance(subject, str) or not subject.strip() or not isinstance(raw, dict):
                errors.append(f"Invalid subject rule in grade {grade}.")
                continue
            if not _optional_positive_int(value.get("latestPeriod"), maximum=8):
                errors.append(f"Invalid latest period for grade {grade}, subject {subject}.")
            if not _optional_positive_int(value.get("maxPerDay"), maximum=8):
                errors.append(f"Invalid daily maximum for grade {grade}, subject {subject}.")
            if not _optional_positive_int(value.get("minConsecutivePairs"), allow_zero=True):
                errors.append(f"Invalid pair minimum for grade {grade}, subject {subject}.")
            if not _optional_positive_int(value.get("minPerDay"), maximum=8):
                errors.append(f"Invalid advisory daily minimum for grade {grade}, subject {subject}.")
            for field in ("preferredDays", "allowedDays"):
                if field in value and (not _string_list(value[field])
                                       or (field == "allowedDays" and not value[field])
                                       or any(day not in DAYS for day in value[field])):
                    errors.append(f"Invalid {field} for grade {grade}, subject {subject}.")
            if "preferredPeriods" in value and (not isinstance(value["preferredPeriods"], list)
                                                or any(not _positive_int(n) or n > 8
                                                       for n in value["preferredPeriods"])):
                errors.append(f"Invalid preferred periods for grade {grade}, subject {subject}.")
    for index, raw in enumerate(rules["exceptions"]):
        item = _record(raw)
        if (item.get("kind") != "teacherClassDayMax"
                or not all(isinstance(item.get(key), str) and item[key].strip()
                           for key in ("teacher", "className", "reason"))
                or not _positive_int(item.get("limit"))):
            errors.append(f"Invalid explicit exception at index {index}.")
    exclusive = rules.get("teacherSubjectGradeDayExclusive", [])
    if not isinstance(exclusive, list):
        errors.append("teacherSubjectGradeDayExclusive must be an array.")
    else:
        for index, raw in enumerate(exclusive):
            item = _record(raw)
            grades = item.get("grades")
            if (not isinstance(item.get("subject"), str) or not item["subject"].strip()
                    or not _string_list(grades) or len(grades) < 2
                    or len(set(grades)) != len(grades)
                    or any(not re.fullmatch(r"\d+", grade) for grade in grades)):
                errors.append(f"Invalid teacher subject-grade day rule at index {index}.")
    for index, raw in enumerate(rules["supplementalRequirements"]):
        item = _record(raw)
        if (not all(isinstance(item.get(key), str) and item[key].strip()
                    for key in ("id", "type", "classOrGroup", "subject"))
                or item.get("type") not in ("class", "group")
                or not isinstance(item.get("teacher"), str)
                or not item["teacher"].strip()
                or not _positive_int(item.get("countPerWeek"))):
            errors.append(f"Invalid supplemental requirement at index {index}.")
        allowed_days = item.get("allowedDays")
        if allowed_days is not None and (not _string_list(allowed_days)
                                         or any(day not in DAYS for day in allowed_days)):
            errors.append(f"Invalid allowedDays at supplemental requirement {index}.")
    return errors


def _fingerprint(value: dict[str, Any]) -> str:
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True,
                         separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def inspect_export(export: Any, rules: Any, lesson_list_id: str,
                   version_id: str | None = None) -> dict[str, Any]:
    """Inspect an RSHR export and explicit rules; never mutate either input."""
    errors = validate_rules(rules)
    warnings: list[str] = []
    if not isinstance(export, dict):
        return {"status": "blocked", "errors": ["Export must be a JSON object.", *errors],
                "warnings": [], "stats": {}, "sourceFingerprint": None}
    if export.get("version") != EXPORT_SCHEMA_VERSION:
        errors.append(f"Export schema must be {EXPORT_SCHEMA_VERSION}; migrate it in RSHR first.")
    for field in ("teachers", "rooms", "classes", "groups", "lessonRequirements",
                  "lessonLists", "scheduleVersions"):
        if not isinstance(export.get(field), list):
            errors.append(f"Export field {field} must be an array.")
    if errors:
        return {"status": "blocked", "errors": errors, "warnings": warnings,
                "stats": {}, "sourceFingerprint": None}

    if not isinstance(lesson_list_id, str) or not lesson_list_id.strip():
        errors.append("Selected lesson-list ID must be a nonempty string.")
    if version_id is not None and (not isinstance(version_id, str) or not version_id.strip()):
        errors.append("Selected source-version ID must be a nonempty string.")
    records = {field: _named_records(export[field], field, errors) for field in
               ("teachers", "rooms", "classes", "groups", "lessonRequirements",
                "lessonLists", "scheduleVersions")}

    lists = [item for item in records["lessonLists"]
             if item.get("id") == lesson_list_id]
    if len(lists) != 1:
        errors.append("Selected lesson-list ID must identify exactly one list.")
    versions = [item for item in records["scheduleVersions"]
                if item.get("id") == version_id] if version_id else []
    if version_id and len(versions) != 1:
        errors.append("Selected source-version ID must identify exactly one version.")
    version = versions[0] if versions else None
    if version and version.get("lessonListId") != lesson_list_id:
        errors.append("Selected version is linked to a different lesson list.")
    if version and version.get("type") not in ("template", "technical"):
        errors.append("Draft generation accepts template or technical source versions only.")

    requirements = [item for item in records["lessonRequirements"]
                    if item.get("lessonListId") == lesson_list_id]
    supplemental = _records(rules["supplementalRequirements"])
    requirement_ids = [item.get("id") for item in requirements + supplemental
                       if isinstance(item.get("id"), str)]
    requirement_by_id = {item["id"]: item for item in requirements + supplemental
                         if isinstance(item.get("id"), str)}
    if len(set(requirement_ids)) != len(requirement_ids):
        errors.append("Selected and supplemental requirements contain duplicate IDs.")
    classes = {item.get("name") for item in records["classes"]
               if isinstance(item.get("name"), str)}
    partner_classes = {item.get("name") for item in records["classes"]
                       if item.get("isPartner") and isinstance(item.get("name"), str)}
    groups = {item.get("name"): item for item in records["groups"]
              if isinstance(item.get("name"), str)}
    teacher_names = {item.get("name") for item in records["teachers"]
                     if isinstance(item.get("name"), str)}
    teachers_by_name = {item["name"]: item for item in records["teachers"]
                        if isinstance(item.get("name"), str)}
    for field, names in (("classes", classes), ("groups", set(groups)),
                         ("teachers", teacher_names)):
        if len(names) != len(records[field]):
            errors.append(f"Export field {field} has duplicate or invalid names.")
    room_names = [item.get("shortName") for item in records["rooms"]]
    if len(set(name for name in room_names if isinstance(name, str))) != len(room_names):
        errors.append("Export rooms have duplicate or invalid short names.")
    for subject, rule in rules.get("subjectRoomRules", {}).items():
        if set(rule["allowedRooms"]) - set(room_names):
            errors.append(f"Subject room rule for {subject} refers to a room absent from the export.")
    if teacher_names - set(rules["teacherRules"]):
        errors.append("Rule snapshot omits one or more exported teachers.")
    changed_bans = []
    for item in records["teachers"]:
        name = item.get("name")
        snapshot_bans = _record(rules["teacherRules"].get(name)).get("bans")
        if snapshot_bans is not None:
            normalized_export = {day: sorted(set(periods)) for day, periods in
                                 _record(item.get("bans")).items() if isinstance(periods, list) and periods}
            normalized_snapshot = {day: sorted(set(periods)) for day, periods in
                                   snapshot_bans.items() if isinstance(periods, list) and periods}
            if normalized_export != normalized_snapshot:
                changed_bans.append(name)
    if changed_bans:
        warnings.append(f"Rule snapshot changes time bans for {len(changed_bans)} teachers.")
    for item in records["classes"]:
        if not _optional_positive_int(item.get("studentCount")):
            errors.append("A class has an invalid student count.")
    for item in records["teachers"]:
        bans = item.get("bans")
        if not isinstance(bans, dict) or any(
                day not in ALL_DAYS or not isinstance(periods, list)
                or any(not _positive_int(period) or period > 8 for period in periods)
                for day, periods in bans.items()):
            errors.append("A teacher has invalid time bans.")
    for item in rules["exceptions"]:
        if (isinstance(item, dict) and item.get("kind") == "teacherClassDayMax"
                and (item.get("teacher") not in teacher_names or item.get("className") not in classes)):
            errors.append("A rule exception refers to an unknown teacher or class.")
    rule_grades = _record(rules["gradeSubjectRules"])
    unruled: set[tuple[str, str]] = set()
    required = 0
    group_issues = 0
    active_classes: set[str] = set()
    for item in requirements + supplemental:
        rid = item.get("id")
        count = item.get("countPerWeek")
        if not isinstance(rid, str) or not rid.strip() or not _positive_int(count, allow_zero=True):
            errors.append(f"Requirement {rid!r} has an invalid ID or weekly count.")
            continue
        required += count
        name = item.get("classOrGroup")
        if not isinstance(name, str) or not name.strip():
            errors.append(f"Requirement {rid} has no class or group name.")
            continue
        allowed_days = item.get("allowedDays")
        if allowed_days is not None and (not _string_list(allowed_days)
                                         or not allowed_days
                                         or any(day not in DAYS for day in allowed_days)):
            errors.append(f"Requirement {rid} has invalid allowed days.")
        if item.get("type") == "class":
            if name not in classes:
                errors.append(f"Requirement {rid} refers to an unknown class.")
            class_name = name
        elif item.get("type") == "group":
            group = groups.get(name)
            partner_name = group.get("parallelGroup") if group else None
            partner = groups.get(partner_name) if isinstance(partner_name, str) else None
            if (not group or not partner or partner.get("parallelGroup") != name
                    or group.get("className") != partner.get("className")
                    or group.get("className") not in classes):
                group_issues += 1
                errors.append(f"Requirement {rid} lacks a reciprocal Groups-table pair.")
            class_name = group.get("className") if group else None
        else:
            errors.append(f"Requirement {rid} has an unknown lesson type.")
            class_name = None
        if isinstance(class_name, str) and count > 0:
            active_classes.add(class_name)
        if not isinstance(item.get("subject"), str) or not item["subject"].strip():
            errors.append(f"Requirement {rid} has no subject.")
        teacher = item.get("teacher")
        if not isinstance(teacher, str) or not teacher.strip() or teacher not in teacher_names:
            errors.append(f"Requirement {rid} names a teacher absent from the Teachers table.")
        teacher2 = item.get("teacher2")
        if teacher2 and (not isinstance(teacher2, str) or teacher2 not in teacher_names):
            errors.append(f"Requirement {rid} names a second teacher absent from the Teachers table.")
        grade_match = re.match(r"^\d+", class_name) if isinstance(class_name, str) else None
        if (grade_match and isinstance(item.get("subject"), str)
                and item["subject"] not in _record(rule_grades.get(grade_match.group()))):
            unruled.add((grade_match.group(), str(item.get("subject"))))

    missing_room_rules = [item.get("shortName") for item in records["rooms"]
                          if not isinstance(item.get("shortName"), str)
                          or item["shortName"] not in rules["roomRules"]]
    if missing_room_rules:
        errors.append(f"Rule snapshot omits {len(missing_room_rules)} exported rooms.")
    if unruled:
        errors.append(f"Rule snapshot has no explicit entry for {len(unruled)} grade-subject pairs.")
    capacity_limited_rooms = any(_record(rule).get("capacity") is not None
                                 for rule in rules["roomRules"].values())
    missing_own_class_counts = sorted(item["name"] for item in records["classes"]
                                      if item.get("name") in active_classes
                                      and not item.get("isPartner")
                                      and item.get("studentCount") is None)
    if capacity_limited_rooms and missing_own_class_counts:
        errors.append(f"{len(missing_own_class_counts)} active own classes lack student counts; "
                      "room capacities cannot be enforced.")

    placed = Counter()
    unlinked = 0
    reconcilable = 0
    wrongly_linked = 0
    duplicate_lesson_ids = set()
    seen_lesson_ids = set()
    fixed_partner_time_conflicts = 0
    if version:
        schedule = _record(version.get("schedule"))
        if not isinstance(version.get("schedule"), dict):
            errors.append("Source version has no valid schedule grid.")
        for class_name, day_map in schedule.items():
            if class_name not in classes or not isinstance(day_map, dict):
                errors.append("Source schedule has an unknown class or malformed day map.")
                continue
            for day, period_map in day_map.items():
                if day not in DAYS or not isinstance(period_map, dict):
                    errors.append("Source schedule has an unknown day or malformed period map.")
                    continue
                for period, cell in period_map.items():
                    if str(period) not in tuple(str(n) for n in range(1, 9)) or not isinstance(cell, dict):
                        errors.append("Source schedule has an invalid period or cell.")
                        continue
                    if not isinstance(cell.get("lessons"), list):
                        errors.append("Source schedule cell has no lesson array.")
                        continue
                    for lesson in _records(_record(cell).get("lessons")):
                        lesson_id = lesson.get("id")
                        if not isinstance(lesson_id, str) or not lesson_id.strip():
                            errors.append("Source version contains a lesson without a valid ID.")
                            continue
                        if lesson_id in seen_lesson_ids:
                            duplicate_lesson_ids.add(lesson_id)
                        seen_lesson_ids.add(lesson_id)
                        if class_name in partner_classes:
                            period_number = int(period)
                            grade = re.match(r"^\d+", class_name)
                            subject_rule = _record(_record(rule_grades.get(
                                grade.group() if grade else None)).get(lesson.get("subject")))
                            if (subject_rule.get("allowedDays")
                                    and day not in subject_rule["allowedDays"]):
                                fixed_partner_time_conflicts += 1
                                errors.append(f"Fixed partner lesson {lesson_id} in {class_name}, "
                                              f"{day} period {period_number} violates a subject day limit.")
                            if (subject_rule.get("latestPeriod") is not None
                                    and period_number > subject_rule["latestPeriod"]):
                                fixed_partner_time_conflicts += 1
                                errors.append(f"Fixed partner lesson {lesson_id} in {class_name}, "
                                              f"{day} period {period_number} violates a subject period limit.")
                            for teacher_name in {name for name in
                                                 (lesson.get("teacher"), lesson.get("teacher2"))
                                                 if isinstance(name, str) and name}:
                                teacher_rule = _record(rules["teacherRules"].get(teacher_name))
                                teacher = teachers_by_name.get(teacher_name, {})
                                bans = _record(teacher_rule.get("bans", teacher.get("bans")))
                                if period_number in bans.get(day, []):
                                    fixed_partner_time_conflicts += 1
                                    errors.append(f"Fixed partner lesson {lesson_id} in {class_name}, "
                                                  f"{day} period {period_number} violates "
                                                  f"teacher {teacher_name}'s time ban.")
                        rid = lesson.get("requirementId")
                        if (isinstance(rid, str) and rid in requirement_by_id
                                and requirement_matches_lesson(class_name, lesson,
                                    requirement_by_id[rid], records["groups"])):
                            placed[rid] += 1
                        else:
                            unlinked += 1
                            if isinstance(rid, str) and rid in requirement_by_id:
                                wrongly_linked += 1
                            if exact_requirement_match(class_name, lesson,
                                                       requirements + supplemental,
                                                       records["groups"]):
                                reconcilable += 1
                    if len(_records(cell["lessons"])) != len(cell["lessons"]):
                        errors.append("Source schedule contains a non-object lesson.")
    if duplicate_lesson_ids:
        errors.append(f"Source version contains {len(duplicate_lesson_ids)} duplicate lesson IDs.")
    missing = sum(max(0, item["countPerWeek"] - placed[item["id"]])
                  for item in requirements + supplemental if _positive_int(item.get("countPerWeek"), allow_zero=True)
                  and isinstance(item.get("id"), str))
    surplus = sum(max(0, placed[item["id"]] - item["countPerWeek"])
                  for item in requirements + supplemental if _positive_int(item.get("countPerWeek"), allow_zero=True)
                  and isinstance(item.get("id"), str))
    if surplus:
        warnings.append(f"Source version has {surplus} placements beyond weekly requirements.")
    if unlinked > wrongly_linked:
        warnings.append(f"Source version has {unlinked - wrongly_linked} lessons outside the selected list.")
    if wrongly_linked:
        warnings.append(f"{wrongly_linked} source lessons point to a selected-list requirement with different lesson details.")
    if reconcilable:
        warnings.append(f"{reconcilable} old links have one exact selected-list match; review before reconciling.")

    source = {
        "lessonList": lists[0] if lists else None,
        "requirements": sorted(requirements, key=lambda item: str(item.get("id"))),
        "teachers": sorted(records["teachers"], key=lambda item: str(item.get("id"))),
        "rooms": sorted(records["rooms"], key=lambda item: str(item.get("id"))),
        "classes": sorted(records["classes"], key=lambda item: str(item.get("id"))),
        "groups": sorted(records["groups"], key=lambda item: str(item.get("id"))),
        "sourceVersion": version,
        "rules": rules,
    }
    return {
        "status": "blocked" if errors else "ready",
        "errors": errors,
        "warnings": warnings,
        "stats": {
            "requirements": len(requirements),
            "requiredOccurrences": required,
            "placedLinkedOccurrences": sum(placed.values()),
            "missingOccurrences": missing,
            "surplusOccurrences": surplus,
            "unlinkedPlacedLessons": unlinked,
            "wronglyLinkedPlacedLessons": wrongly_linked,
            "fixedPartnerTimeConflicts": fixed_partner_time_conflicts,
            "exactlyReconcilableLessons": reconcilable,
            "unmatchedUnlinkedLessons": unlinked - reconcilable,
            "groupLinkIssues": group_issues,
            "missingRoomRules": len(missing_room_rules),
            "activeOwnClassesWithoutStudentCount": len(missing_own_class_counts),
            "unruledGradeSubjects": len(unruled),
            "teachersWithChangedBans": len(changed_bans),
        },
        "sourceFingerprint": _fingerprint(source) if not errors else None,
    }
