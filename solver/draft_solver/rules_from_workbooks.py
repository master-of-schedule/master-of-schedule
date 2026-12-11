"""Convert the supplied rule-table layouts into an explicit solver snapshot."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from openpyxl import load_workbook

from .preflight import ALL_DAYS, DAYS, RULE_FORMAT, RULE_VERSION, validate_rules


class WorkbookInputError(ValueError):
    """The rule workbooks cannot be interpreted without guessing."""


def _blank(value: Any) -> bool:
    return value is None or str(value).strip().lower() in ("", "—", "–", "-", "нет")


def _integer(value: Any, label: str, *, allow_zero: bool = False) -> int | None:
    if _blank(value):
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or int(value) != value:
        raise WorkbookInputError(f"{label} must be a whole number or blank.")
    number = int(value)
    if number < (0 if allow_zero else 1):
        raise WorkbookInputError(f"{label} is below its allowed minimum.")
    return number


def _items(value: Any) -> list[str]:
    if _blank(value):
        return []
    if not isinstance(value, str):
        raise WorkbookInputError("A subject list must contain text.")
    return [part.strip() for part in value.split(",") if part.strip()]


def _days(value: Any) -> list[str]:
    result = _items(value)
    if any(day not in DAYS for day in result):
        raise WorkbookInputError("A preferred day is not in the five-day timetable.")
    return result


def parse_bans(value: Any) -> dict[str, list[int]]:
    """Parse the teacher workbook's semicolon-separated day/range format."""
    if _blank(value):
        return {}
    if not isinstance(value, str):
        raise WorkbookInputError("Teacher bans must be text.")
    result: dict[str, list[int]] = {}
    for section in value.split(";"):
        match = re.fullmatch(r"\s*([^:]+)\s*:\s*(.*?)\s*", section)
        if not match or match[1].strip() not in ALL_DAYS:
            raise WorkbookInputError(f"Invalid teacher-ban section: {section!r}.")
        day = match[1].strip()
        if day in result:
            raise WorkbookInputError(f"Duplicate teacher-ban day {day}.")
        periods = set()
        for token in match[2].split(","):
            range_match = re.fullmatch(r"\s*([1-8])(?:\s*[-–]\s*([1-8]))?\s*", token)
            if not range_match:
                raise WorkbookInputError(f"Invalid teacher-ban period: {token!r}.")
            first = int(range_match[1])
            last = int(range_match[2] or range_match[1])
            if first > last:
                raise WorkbookInputError("Teacher-ban range runs backwards.")
            periods.update(range(first, last + 1))
        result[day] = sorted(periods)
    return result


def _rows(path: Path, *, sheet: str | None = None) -> list[tuple[Any, ...]]:
    workbook = load_workbook(path, read_only=True, data_only=True)
    try:
        worksheet = workbook[sheet] if sheet else workbook.active
        return list(worksheet.values)
    finally:
        workbook.close()


def _teacher_rules(path: Path, export: dict[str, Any]):
    rows = _rows(path)
    if len(rows) < 2 or str(rows[1][0]).strip() != "Имя" or "одном классе" not in str(rows[1][5]):
        raise WorkbookInputError("Teacher workbook has an unknown header layout.")
    exported = {item["name"]: item for item in export["teachers"]}
    result = {}
    changed_bans = []
    added_ban_periods = 0
    removed_ban_periods = 0
    free_text_rooms = []
    room_codes = {item["shortName"] for item in export["rooms"]}
    for number, row in enumerate(rows[2:], start=3):
        if not row or _blank(row[0]):
            if any(not _blank(value) for value in row[1:]):
                raise WorkbookInputError(f"Teacher row {number} has values but no name.")
            continue
        name = str(row[0]).strip()
        if name in result:
            raise WorkbookInputError(f"Duplicate teacher row: {name}.")
        if name not in exported:
            raise WorkbookInputError(f"Teacher workbook contains an unknown teacher: {name}.")
        bans = parse_bans(row[3])
        current = {day: sorted(set(periods)) for day, periods in exported[name].get("bans", {}).items()
                   if periods}
        if bans != current:
            changed_bans.append(name)
            added_ban_periods += sum(len(set(periods) - set(current.get(day, [])))
                                     for day, periods in bans.items())
            removed_ban_periods += sum(len(set(periods) - set(bans.get(day, [])))
                                       for day, periods in current.items())
        room_text = str(row[2]).strip() if not _blank(row[2]) else None
        if room_text and room_text not in room_codes:
            free_text_rooms.append({"teacher": name, "text": room_text})
        result[name] = {
            "bans": bans,
            "maxLessonsPerDay": _integer(row[4], f"Teacher row {number}, daily max"),
            "maxLessonsPerClassPerDay": _integer(row[5], f"Teacher row {number}, class-day max"),
            "maxConsecutiveGaps": _integer(row[6], f"Teacher row {number}, consecutive gaps",
                                           allow_zero=True),
            "maxGapsPerDay": _integer(row[7], f"Teacher row {number}, daily gaps",
                                      allow_zero=True),
            "preferredRoomText": room_text,
        }
    missing = set(exported) - set(result)
    if missing:
        raise WorkbookInputError(f"Teacher workbook omits {len(missing)} exported teachers.")
    return result, changed_bans, added_ban_periods, removed_ban_periods, free_text_rooms


def _room_rules(path: Path, export: dict[str, Any]):
    rows = _rows(path)
    if not rows or tuple(str(x).strip() for x in rows[0][:2]) != ("Название", "Код"):
        raise WorkbookInputError("Room workbook has an unknown header layout.")
    exported = {item["shortName"] for item in export["rooms"]}
    result = {}
    manual = []
    for number, row in enumerate(rows[1:], start=2):
        if not row or _blank(row[1]):
            if any(not _blank(value) for value in row):
                raise WorkbookInputError(f"Room row {number} has values but no code.")
            continue
        code = str(row[1]).strip()
        if code in result or code not in exported:
            raise WorkbookInputError(f"Duplicate or unknown room code: {code}.")
        manual_only = isinstance(row[4], str) and row[4].strip().lower() == "нет"
        if manual_only:
            manual.append(code)
        result[code] = {
            "capacity": _integer(row[2], f"Room row {number}, capacity"),
            "multiClass": _integer(row[3], f"Room row {number}, simultaneous classes") or 1,
            "allowedSubjects": [] if manual_only else _items(row[4]),
            "preferredSubjects": _items(row[5]),
            "manualOnly": manual_only,
        }
    missing = exported - set(result)
    if missing:
        raise WorkbookInputError(f"Room workbook omits {len(missing)} exported rooms.")
    return result, manual


def _grade_rules(path: Path):
    workbook = load_workbook(path, read_only=True, data_only=True)
    result: dict[str, dict[str, dict[str, Any]]] = {}
    try:
        for sheet in workbook:
            match = re.fullmatch(r"(\d+)(?:-(\d+))?", sheet.title.strip())
            if not match:
                raise WorkbookInputError(f"Unknown parallel-table sheet: {sheet.title}.")
            first, last = int(match[1]), int(match[2] or match[1])
            if first > last:
                raise WorkbookInputError(f"Invalid grade range: {sheet.title}.")
            rows = list(sheet.values)
            if len(rows) <= 2:
                continue
            header = rows[1]
            if not header or str(header[0]).strip() != "Предмет":
                raise WorkbookInputError(f"Unknown header in grade sheet {sheet.title}.")
            has_days = str(header[1]).strip() == "День"
            offset = 1 if has_days else 0
            for number, row in enumerate(rows[2:], start=3):
                if not row or _blank(row[0]):
                    if any(not _blank(value) for value in row[1:]):
                        raise WorkbookInputError(f"Grade sheet {sheet.title}, row {number} has no subject.")
                    continue
                subject = str(row[0]).strip()
                rule = {
                    "preferredDays": _days(row[1]) if has_days else [],
                    "latestPeriod": _integer(row[1 + offset], f"{sheet.title} row {number}, latest"),
                    "maxPerDay": _integer(row[2 + offset], f"{sheet.title} row {number}, daily max"),
                    "minPerDay": _integer(row[3 + offset], f"{sheet.title} row {number}, daily min"),
                    "minConsecutivePairs": _integer(row[4 + offset], f"{sheet.title} row {number}, pairs",
                                                    allow_zero=True),
                }
                for grade in range(first, last + 1):
                    key = str(grade)
                    values = result.setdefault(key, {})
                    if subject in values:
                        raise WorkbookInputError(f"Duplicate grade-subject rule: {key}/{subject}.")
                    values[subject] = rule.copy()
    finally:
        workbook.close()
    return result


def prepare_rules(export: dict[str, Any], teacher_path: Path, room_path: Path,
                  grade_path: Path, *, policy: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return rules and a private review summary; never change the export."""
    (teacher_rules, changed_bans, added_bans, removed_bans,
     free_text_rooms) = _teacher_rules(teacher_path, export)
    room_rules, manual = _room_rules(room_path, export)
    grade_rules = _grade_rules(grade_path)
    groups = {item["name"]: item for item in export["groups"]}
    inferred_empty = set()
    for requirement in export["lessonRequirements"]:
        class_name = (requirement["classOrGroup"] if requirement["type"] == "class"
                      else groups.get(requirement["classOrGroup"], {}).get("className"))
        match = re.match(r"^\d+", class_name or "")
        if not match:
            continue
        grade, subject = match.group(), requirement["subject"]
        if subject not in grade_rules.setdefault(grade, {}):
            grade_rules[grade][subject] = {}
            inferred_empty.add((grade, subject))

    policy = policy or {}
    if not isinstance(policy, dict):
        raise WorkbookInputError("Policy must be a JSON object.")
    if set(policy) - {"subjectTimeRules", "exceptions", "supplementalRequirements",
                      "teacherSubjectGradeDayExclusive", "subjectRoomRules"}:
        raise WorkbookInputError("Policy contains unknown fields.")
    for item in policy.get("subjectTimeRules", []):
        subject = item.get("subject")
        allowed = item.get("allowedDays")
        preferred = item.get("preferredPeriods", [])
        if (not isinstance(subject, str) or not subject.strip()
                or not isinstance(allowed, list) or not allowed
                or any(day not in DAYS for day in allowed)
                or not isinstance(preferred, list)
                or any(not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= 8
                       for n in preferred)):
            raise WorkbookInputError("Policy has an invalid subject-time rule.")
        matched = False
        for subjects in grade_rules.values():
            if subject in subjects:
                subjects[subject]["allowedDays"] = allowed
                subjects[subject]["preferredPeriods"] = preferred
                matched = True
        if not matched:
            raise WorkbookInputError(f"Policy subject is absent from lesson lists: {subject}.")
    rules = {"format": RULE_FORMAT, "version": RULE_VERSION,
             "teacherRules": teacher_rules, "roomRules": room_rules,
             "gradeSubjectRules": grade_rules,
             "exceptions": policy.get("exceptions", []),
             "teacherSubjectGradeDayExclusive": policy.get("teacherSubjectGradeDayExclusive", []),
             "subjectRoomRules": policy.get("subjectRoomRules", {}),
             "supplementalRequirements": policy.get("supplementalRequirements", [])}
    errors = validate_rules(rules)
    if errors:
        raise WorkbookInputError("Generated rules failed validation: " + "; ".join(errors))
    return {"rules": rules, "review": {
        "teacherBanChanges": changed_bans,
        "addedTeacherBanPeriods": added_bans,
        "removedTeacherBanPeriods": removed_bans,
        "manualOnlyRooms": manual,
        "unresolvedTeacherRoomPreferences": free_text_rooms,
        "gradeSubjectsWithoutTableRules": len(inferred_empty),
        "gradeSubjectsStillEmpty": sum(not grade_rules[grade][subject]
                                       for grade, subject in inferred_empty),
        "gradeSubjectPairs": sum(len(subjects) for subjects in grade_rules.values()),
        "teacherCount": len(teacher_rules), "roomCount": len(room_rules),
    }}
