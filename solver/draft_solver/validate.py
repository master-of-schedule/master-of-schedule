"""Independent checks of a native candidate before it can leave the companion."""

from __future__ import annotations

import re
from collections import defaultdict
from typing import Any

from .group_gaps import find_group_gaps
from .preflight import DAYS


def validate_candidate(job: dict[str, Any], placements: list[dict[str, Any]]) -> list[str]:
    return _validate(job, placements)


def source_conflict_days(job: dict[str, Any]) -> set[tuple[str, int]]:
    """Find source class-days worth opening, even when a source room is missing."""
    days: set[tuple[str, int]] = set()
    source = [{"occurrenceId": lesson["id"], "slot": lesson["oldSlot"]}
              for lesson in job["occurrences"] if lesson["oldSlot"] is not None]
    _validate(job, source, time_conflicts=days)
    return days


def _validate(job: dict[str, Any], placements: list[dict[str, Any]], *,
              time_conflicts: set[tuple[str, int]] | None = None) -> list[str]:
    check_rooms = time_conflicts is None
    errors = []

    def time_issue(message, *days):
        errors.append(message)
        if time_conflicts is not None:
            time_conflicts.update(days)

    requirements = {item["id"]: item for item in job["occurrences"]}
    teachers = {item["name"]: item for item in job["teachers"]}
    classes = {item["name"]: item for item in job["classes"]}
    groups = {item["name"]: item for item in job["groups"]}
    rooms = job["rules"]["roomRules"]
    placed = {}
    if len(placements) != len(requirements):
        errors.append("Candidate does not contain exactly one placement per occurrence.")
    for row in placements:
        oid = row.get("occurrenceId")
        if oid not in requirements:
            errors.append(f"Unknown occurrence {oid!r}.")
            continue
        if oid in placed:
            errors.append(f"Duplicate placement for {oid}.")
            continue
        slot = row.get("slot")
        room = row.get("room")
        if not isinstance(slot, int) or isinstance(slot, bool) or not 0 <= slot < 40:
            errors.append(f"Invalid slot for {oid}.")
            continue
        if check_rooms and room not in rooms:
            errors.append(f"Unknown room for {oid}.")
            continue
        placed[oid] = row
    if set(placed) != set(requirements):
        errors.append("Candidate is missing one or more occurrences.")

    class_slot = defaultdict(list)
    class_day = defaultdict(set)
    teacher_slot = defaultdict(list)
    room_slot = defaultdict(list)
    teacher_class_day = defaultdict(int)
    class_subject_day = defaultdict(set)
    class_subject_slots = defaultdict(set)
    for oid, row in placed.items():
        lesson = requirements[oid]
        slot = row["slot"]
        room = row.get("room")
        day, period0 = divmod(slot, 8)
        period = period0 + 1
        class_name = lesson["className"]
        subject = lesson["subject"]
        class_slot[class_name, slot].append(lesson)
        class_day[class_name, day].add(period0)
        for teacher in {name for name in (lesson["teacher"], lesson["teacher2"]) if name}:
            teacher_slot[teacher, slot].append(oid)
            teacher_class_day[teacher, class_name, day] += 1
            if period in teachers[teacher].get("bans", {}).get(DAYS[day], []):
                time_issue(f"Teacher ban violated by {oid}.", (class_name, day))
        class_subject_day[class_name, subject, day].add(slot)
        class_subject_slots[class_name, subject].add(slot)
        if DAYS[day] not in lesson["allowedDays"]:
            time_issue(f"Allowed-day rule violated by {oid}.", (class_name, day))
        grade_match = re.match(r"^\d+", class_name)
        grade = grade_match.group() if grade_match else None
        rule = job["rules"]["gradeSubjectRules"].get(grade, {}).get(subject, {})
        if rule.get("allowedDays") and DAYS[day] not in rule["allowedDays"]:
            time_issue(f"Subject allowed-day rule violated by {oid}.", (class_name, day))
        if rule.get("latestPeriod") is not None and period > rule["latestPeriod"]:
            time_issue(f"Latest-period rule violated by {oid}.", (class_name, day))
        if lesson["fixed"] and (slot != lesson["oldSlot"]
                                 or (check_rooms and lesson["oldRoom"] and room != lesson["oldRoom"])):
            errors.append(f"Protected lesson moved: {oid}.")
        if not check_rooms:
            continue
        room_slot[room, slot].append(lesson)
        room_rule = rooms[room]
        required_rooms = (job["rules"].get("subjectRoomRules", {})
                          .get(subject, {}).get("allowedRooms"))
        if required_rooms and not classes[class_name].get("isPartner") and room not in required_rooms:
            errors.append(f"Subject required-room rule violated by {oid}.")
        if room_rule.get("manualOnly") and not (lesson["fixed"] and lesson["oldRoom"] == room):
            errors.append(f"Manual-only room used for a new lesson: {oid}.")
        if room_rule["allowedSubjects"] and subject not in room_rule["allowedSubjects"]:
            errors.append(f"Room subject rule violated by {oid}.")
        size = classes[class_name].get("studentCount")
        if isinstance(size, int):
            size = (size + 1) // 2 if lesson["groupName"] else size
            if room_rule["capacity"] is not None and size > room_rule["capacity"]:
                errors.append(f"Room capacity violated by {oid}.")

    for (class_name, slot), lessons in class_slot.items():
        if len(lessons) > 2:
            time_issue(f"Too many lessons in class slot {class_name}/{slot}.", (class_name, slot // 8))
        elif len(lessons) == 2:
            a, b = (lesson["groupName"] for lesson in lessons)
            if not (a and b and a != b and groups[a].get("parallelGroup") == b
                    and groups[b].get("parallelGroup") == a):
                time_issue(f"Nonparallel lessons overlap in {class_name}/{slot}.", (class_name, slot // 8))
    for (teacher, slot), lessons in teacher_slot.items():
        if len(lessons) > 1:
            time_issue(f"Teacher overlap at {teacher}/{slot}.",
                       *((requirements[oid]["className"], slot // 8) for oid in lessons))
    for (room, slot), lessons in room_slot.items():
        rule = rooms[room]
        if len({lesson["className"] for lesson in lessons}) > rule["multiClass"]:
            errors.append(f"Room simultaneous-class limit violated at {room}/{slot}.")
        if rule["capacity"] is not None:
            load = 0
            for lesson in lessons:
                size = classes[lesson["className"]].get("studentCount")
                if isinstance(size, int):
                    load += (size + 1) // 2 if lesson["groupName"] else size
            if load > rule["capacity"]:
                errors.append(f"Room combined capacity violated at {room}/{slot}.")
    for (class_name, day), periods in class_day.items():
        if not classes[class_name].get("isPartner") and max(periods) - min(periods) + 1 != len(periods):
            time_issue(f"Class gap at {class_name}/{DAYS[day]}.", (class_name, day))
    for class_name, group_name, slot in find_group_gaps(job, list(placed.values())):
        time_issue(f"Group gap at {class_name}/{group_name}/{DAYS[slot // 8]}/{slot % 8 + 1}.",
                   (class_name, slot // 8))
    for rule in job["rules"].get("teacherSubjectGradeDayExclusive", []):
        grades = set(rule["grades"])
        by_teacher_day = defaultdict(dict)
        for oid, row in placed.items():
            lesson = requirements[oid]
            match = re.match(r"^\d+", lesson["className"])
            grade = match.group() if match else None
            if lesson["subject"] != rule["subject"] or grade not in grades:
                continue
            for teacher in {name for name in (lesson["teacher"], lesson["teacher2"]) if name}:
                by_teacher_day[teacher, row["slot"] // 8][lesson["className"]] = grade
        for (teacher, day), active_classes in by_teacher_day.items():
            if len(set(active_classes.values())) > 1:
                time_issue(f"Teacher subject-grade day mix at {teacher}/{rule['subject']}/{DAYS[day]}.",
                           *((name, day) for name in active_classes))
    exceptions = {(item["teacher"], item["className"]): item["limit"]
                  for item in job["rules"]["exceptions"] if item["kind"] == "teacherClassDayMax"}
    for (teacher, class_name, day), count in teacher_class_day.items():
        limit = exceptions.get((teacher, class_name), job["rules"]["teacherRules"].get(
            teacher, {}).get("maxLessonsPerClassPerDay"))
        if limit is not None and count > limit:
            time_issue(f"Teacher class-day limit violated at {teacher}/{class_name}/{DAYS[day]}.",
                       (class_name, day))
    for class_name, subject, day in class_subject_day:
        match = re.match(r"^\d+", class_name)
        grade = match.group() if match else None
        rule = job["rules"]["gradeSubjectRules"].get(grade, {}).get(subject, {})
        limit = rule.get("maxPerDay")
        if limit is not None and len(class_subject_day[class_name, subject, day]) > limit:
            time_issue(f"Subject daily limit violated at {class_name}/{subject}/{DAYS[day]}.", (class_name, day))
    for (class_name, subject), slots in class_subject_slots.items():
        match = re.match(r"^\d+", class_name)
        grade = match.group() if match else None
        minimum = job["rules"]["gradeSubjectRules"].get(grade, {}).get(subject, {}).get(
            "minConsecutivePairs") or 0
        pairs = sum(slot + 1 in slots for slot in slots if slot % 8 < 7)
        if pairs < minimum:
            time_issue(f"Required consecutive pairs missing for {class_name}/{subject}.",
                       *((class_name, day) for day in sorted({slot // 8 for slot in slots})))
    return errors
