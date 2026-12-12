"""Native CP-SAT timetable search; input is a compiled, immutable draft job."""

from __future__ import annotations

import re
import time
from collections import defaultdict
from typing import Any

from ortools.sat.python import cp_model

from .preflight import DAYS
from .quality import polish_teacher_gaps
from .validate import validate_candidate


def _grade(name: str) -> str | None:
    match = re.match(r"^\d+", name)
    return match.group() if match else None


def _room_candidates(job: dict[str, Any], occurrence: dict[str, Any]) -> list[str]:
    school_class = next((item for item in job["classes"]
                         if item["name"] == occurrence["className"]), {})
    people = school_class.get("studentCount")
    required_rooms = (job["rules"].get("subjectRoomRules", {})
                      .get(occurrence["subject"], {}).get("allowedRooms"))
    if occurrence["groupName"] and isinstance(people, int):
        people = (people + 1) // 2
    result = []
    for room in job["rooms"]:
        code = room["shortName"]
        rule = job["rules"]["roomRules"][code]
        if required_rooms and not school_class.get("isPartner") and code not in required_rooms:
            continue
        if rule.get("manualOnly") and not (occurrence["fixed"] and occurrence["oldRoom"] == code):
            continue
        if rule["allowedSubjects"] and occurrence["subject"] not in rule["allowedSubjects"]:
            continue
        if isinstance(people, int) and isinstance(rule["capacity"], int) and people > rule["capacity"]:
            continue
        result.append(code)
    return result


def _time_model(job: dict[str, Any]):
    model = cp_model.CpModel()
    occurrences = job["occurrences"]
    rules = job["rules"]
    teachers = {item["name"]: item for item in job["teachers"]}
    groups = {item["name"]: item for item in job["groups"]}
    own_classes = {item["name"] for item in job["classes"] if not item.get("isPartner")}
    at = {}
    by_class_slot = defaultdict(list)
    by_teacher_slot = defaultdict(list)
    by_class_subject_slot = defaultdict(list)
    by_teacher_class = defaultdict(list)
    by_class_subject = defaultdict(list)
    by_group_slot = defaultdict(list)
    by_common_slot = defaultdict(list)
    by_teacher_subject_grade = defaultdict(list)
    on_day = {}
    movements = []
    soft_time_penalties = []

    for i, lesson in enumerate(occurrences):
        grade = _grade(lesson["className"])
        subject_rule = rules["gradeSubjectRules"].get(grade, {}).get(lesson["subject"], {})
        allowed_days = set(lesson["allowedDays"])
        if subject_rule.get("allowedDays"):
            allowed_days.intersection_update(subject_rule["allowedDays"])
        teachers_here = {name for name in (lesson["teacher"], lesson["teacher2"]) if name}
        domain = []
        for slot in ([lesson["oldSlot"]] if lesson["fixed"] else range(40)):
            day, period = divmod(slot, 8)
            if DAYS[day] not in allowed_days:
                continue
            if subject_rule.get("latestPeriod") is not None and period + 1 > subject_rule["latestPeriod"]:
                continue
            if any(period + 1 in teachers[name].get("bans", {}).get(DAYS[day], [])
                   for name in teachers_here):
                continue
            var = model.NewBoolVar(f"o{i}_s{slot}")
            at[i, slot] = var
            domain.append(var)
            by_class_slot[lesson["className"], slot].append((i, var))
            if lesson["groupName"]:
                by_group_slot[lesson["className"], lesson["groupName"], slot].append(var)
            else:
                by_common_slot[lesson["className"], slot].append(var)
            by_class_subject_slot[lesson["className"], lesson["subject"], slot].append(var)
            if (subject_rule.get("preferredDays")
                    and DAYS[day] not in subject_rule["preferredDays"]):
                soft_time_penalties.append(var)
            if (subject_rule.get("preferredPeriods")
                    and period + 1 not in subject_rule["preferredPeriods"]):
                soft_time_penalties.append(var)
            for name in teachers_here:
                by_teacher_slot[name, slot].append(var)
        if not domain:
            return None, None, f"Occurrence {lesson['id']} has no allowed time slot."
        model.AddExactlyOne(domain)
        if lesson["oldSlot"] is not None and not lesson["fixed"]:
            old = at.get((i, lesson["oldSlot"]))
            if old is not None:
                model.AddHint(old, 1)
                movements.append(1 - old)
        for day in range(5):
            on_day[i, day] = sum(at[i, slot] for slot in range(day * 8, day * 8 + 8)
                                 if (i, slot) in at)
        by_class_subject[lesson["className"], lesson["subject"]].append(i)
        for teacher in teachers_here:
            by_teacher_class[teacher, lesson["className"]].append(i)
            if grade:
                by_teacher_subject_grade[teacher, lesson["subject"], grade].append(i)

    occupied = {}
    for (class_name, slot), entries in by_class_slot.items():
        for position, (i, vi) in enumerate(entries):
            for j, vj in entries[position + 1:]:
                left = occurrences[i]["groupName"]
                right = occurrences[j]["groupName"]
                if not (left and right and left != right
                        and groups[left].get("parallelGroup") == right
                        and groups[right].get("parallelGroup") == left):
                    model.AddAtMostOne(vi, vj)
        presence = model.NewBoolVar(f"c_{class_name}_{slot}")
        model.AddMaxEquality(presence, [var for _, var in entries])
        occupied[class_name, slot] = presence
    for vars_here in by_teacher_slot.values():
        if len(vars_here) > 1:
            model.AddAtMostOne(vars_here)

    def presence(variables, label):
        present = [value for value in variables if not (isinstance(value, int) and value == 0)]
        if not present:
            return 0
        if len(present) == 1:
            return present[0]
        result = model.NewBoolVar(label)
        model.AddMaxEquality(result, present)
        return result

    # Match the editor's rule: a single group lesson cannot strand its paired
    # group between earlier and later whole-class or own-group lessons.
    group_here = {}
    common_here = {}
    support = {}
    for (class_name, slot), variables in by_common_slot.items():
        common_here[class_name, slot] = presence(variables, f"common_{class_name}_{slot}")
    for group_name, group in groups.items():
        class_name = group["className"]
        if class_name not in own_classes:
            continue
        for slot in range(40):
            group_here[group_name, slot] = presence(
                by_group_slot.get((class_name, group_name, slot), []),
                f"group_{group_name}_{slot}")
            support[group_name, slot] = presence(
                [common_here.get((class_name, slot), 0), group_here[group_name, slot]],
                f"support_{group_name}_{slot}")
    prefix = {}
    suffix = {}
    for group_name, group in groups.items():
        if group["className"] not in own_classes:
            continue
        for day in range(5):
            previous = 0
            for period in range(8):
                slot = day * 8 + period
                previous = presence([previous, support[group_name, slot]],
                                    f"prefix_{group_name}_{slot}")
                prefix[group_name, slot] = previous
            following = 0
            for period in range(7, -1, -1):
                slot = day * 8 + period
                following = presence([following, support[group_name, slot]],
                                     f"suffix_{group_name}_{slot}")
                suffix[group_name, slot] = following
    for group_name, group in groups.items():
        partner = group.get("parallelGroup")
        if (group["className"] not in own_classes or not partner
                or groups.get(partner, {}).get("parallelGroup") != group_name):
            continue
        for day in range(5):
            for period in range(8):
                slot = day * 8 + period
                current = group_here[group_name, slot]
                if isinstance(current, int) and current == 0:
                    continue
                before = prefix.get((partner, slot - 1), 0) if period else 0
                after = suffix.get((partner, slot + 1), 0) if period < 7 else 0
                model.Add(current + before + after <= 2 + group_here[partner, slot])

    late_starts = []
    for class_name in own_classes:
        for day in range(5):
            rises = []
            previous = 0
            for period in range(8):
                slot = day * 8 + period
                current = occupied.get((class_name, slot), 0)
                rise = model.NewBoolVar(f"rise_{class_name}_{slot}")
                model.Add(rise >= current - previous)
                rises.append(rise)
                previous = current
            model.Add(sum(rises) <= 1)
            if any((class_name, day * 8 + p) in occupied for p in range(1, 8)):
                late = model.NewBoolVar(f"late_{class_name}_{day}")
                first = occupied.get((class_name, day * 8), 0)
                later = [occupied.get((class_name, day * 8 + p), 0) for p in range(1, 8)]
                for present in later:
                    model.Add(late >= present - first)
                model.Add(late <= sum(later))
                model.Add(late + first <= 1)
                late_starts.append(late)

    exceptions = {(item["teacher"], item["className"]): item["limit"]
                  for item in rules["exceptions"] if item["kind"] == "teacherClassDayMax"}
    for (teacher, class_name), ids in by_teacher_class.items():
        limit = exceptions.get((teacher, class_name),
                               rules["teacherRules"].get(teacher, {}).get("maxLessonsPerClassPerDay"))
        if limit is not None:
            for day in range(5):
                model.Add(sum(on_day[i, day] for i in ids) <= limit)

    for rule in rules.get("teacherSubjectGradeDayExclusive", []):
        for teacher in teachers:
            grade_ids = [(grade, by_teacher_subject_grade.get((teacher, rule["subject"], grade), []))
                         for grade in rule["grades"]]
            if sum(bool(ids) for _, ids in grade_ids) < 2:
                continue
            for day in range(5):
                active = []
                for grade, ids in grade_ids:
                    if not ids:
                        continue
                    present = model.NewBoolVar(f"teacher_grade_{teacher}_{grade}_{day}")
                    each = [on_day[i, day] for i in ids]
                    for value in each:
                        model.Add(present >= value)
                    model.Add(present <= sum(each))
                    active.append(present)
                model.AddAtMostOne(active)

    for (class_name, subject), ids in by_class_subject.items():
        rule = rules["gradeSubjectRules"].get(_grade(class_name), {}).get(subject, {})
        subject_at = {}
        for slot in range(40):
            candidates = by_class_subject_slot.get((class_name, subject, slot), [])
            if candidates:
                presence = model.NewBoolVar(f"subject_{class_name}_{subject}_{slot}")
                model.AddMaxEquality(presence, candidates)
                subject_at[slot] = presence
        if rule.get("maxPerDay") is not None:
            for day in range(5):
                model.Add(sum(subject_at.get(slot, 0) for slot in range(day * 8, day * 8 + 8))
                          <= rule["maxPerDay"])
        if rule.get("minConsecutivePairs"):
            pairs = []
            for day in range(5):
                for period in range(7):
                    slot = day * 8 + period
                    if slot not in subject_at or slot + 1 not in subject_at:
                        continue
                    pair = model.NewBoolVar(f"pair_{class_name}_{subject}_{slot}")
                    model.Add(pair <= subject_at[slot])
                    model.Add(pair <= subject_at[slot + 1])
                    model.Add(pair >= subject_at[slot] + subject_at[slot + 1] - 1)
                    pairs.append(pair)
            model.Add(sum(pairs) >= rule["minConsecutivePairs"])

    model.Minimize(100 * sum(movements) + 10 * sum(late_starts)
                   + sum(soft_time_penalties))
    return model, at, None


def _assign_rooms(job: dict[str, Any], chosen: dict[int, int], seconds: float):
    occurrences = job["occurrences"]
    by_slot = defaultdict(list)
    for i, slot in chosen.items():
        by_slot[slot].append(i)
    rooms = {}
    for slot, ids in by_slot.items():
        model = cp_model.CpModel()
        at = {}
        by_room = defaultdict(list)
        assigned_teacher_rooms = []
        retained_rooms = []
        subject_preferences = []
        teacher_rooms = {teacher["name"]: teacher.get("defaultRoom")
                         for teacher in job["teachers"]}
        for i in ids:
            lesson = occurrences[i]
            candidates = _room_candidates(job, lesson)
            if lesson["fixed"] and lesson["oldRoom"]:
                candidates = [room for room in candidates if room == lesson["oldRoom"]]
            if not candidates:
                return None, slot, True
            variables = []
            for room in candidates:
                var = model.NewBoolVar(f"r{i}_{room}")
                at[i, room] = var
                by_room[room].append((i, var))
                variables.append(var)
                if room == (teacher_rooms.get(lesson["teacher"])
                            or teacher_rooms.get(lesson.get("teacher2"))):
                    assigned_teacher_rooms.append(var)
                if room == lesson["oldRoom"]:
                    retained_rooms.append(var)
                if lesson["subject"] in job["rules"]["roomRules"][room]["preferredSubjects"]:
                    subject_preferences.append(var)
            model.AddExactlyOne(variables)
        for room, entries in by_room.items():
            rule = job["rules"]["roomRules"][room]
            by_class = defaultdict(list)
            for i, var in entries:
                by_class[occurrences[i]["className"]].append(var)
            class_uses = []
            for class_name, variables in by_class.items():
                used = model.NewBoolVar(f"room_{room}_{slot}_{class_name}")
                model.AddMaxEquality(used, variables)
                class_uses.append(used)
            model.Add(sum(class_uses) <= rule["multiClass"])
            if rule["capacity"] is not None:
                class_sizes = {item["name"]: item.get("studentCount") for item in job["classes"]}
                loads = []
                for i, var in entries:
                    size = class_sizes.get(occurrences[i]["className"])
                    if size is not None:
                        loads.append(((size + 1) // 2 if occurrences[i]["groupName"] else size) * var)
                model.Add(sum(loads) <= rule["capacity"])
        # A teacher's own room wins when feasible; hard room rules still govern.
        priority = len(ids) + 1
        model.Maximize(priority * priority * sum(assigned_teacher_rooms)
                       + priority * sum(retained_rooms)
                       + sum(subject_preferences))
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = max(0.1, seconds)
        solver.parameters.num_search_workers = 4
        status = solver.Solve(model)
        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return None, slot, status == cp_model.INFEASIBLE
        rooms.update({i: room for (i, room), var in at.items() if solver.Value(var)})
    return rooms, None, True


def solve_job(job: dict[str, Any], *, max_seconds: float = 3600,
              workers: int = 4, max_room_retries: int = 100) -> dict[str, Any]:
    """Find a complete, room-assigned timetable or return a truthful non-result."""
    start = time.monotonic()
    model, at, error = _time_model(job)
    if error:
        return {"status": "infeasible", "reason": error, "placements": []}
    attempts = 0
    while attempts < max_room_retries and time.monotonic() - start < max_seconds:
        attempts += 1
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = max(0.1, max_seconds - (time.monotonic() - start))
        solver.parameters.num_search_workers = workers
        status = solver.Solve(model)
        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return {"status": "infeasible" if status == cp_model.INFEASIBLE else "unknown",
                    "reason": solver.StatusName(status), "placements": [], "attempts": attempts}
        chosen = {i: slot for (i, slot), var in at.items() if solver.Value(var)}
        rooms, bad_slot, proven = _assign_rooms(job, chosen, max_seconds - (time.monotonic() - start))
        if rooms is not None:
            placements = [{"occurrenceId": job["occurrences"][i]["id"],
                           "slot": chosen[i], "room": rooms[i]}
                          for i in range(len(job["occurrences"]))]
            violations = validate_candidate(job, placements)
            if violations:
                return {"status": "unknown", "reason": "Independent validation rejected candidate.",
                        "violations": violations, "placements": [], "attempts": attempts}
            placements, quality = polish_teacher_gaps(
                job, placements, max_seconds=min(60, max_seconds), max_extra_moves=10)
            return {"status": "complete", "placements": placements, "quality": quality,
                    "attempts": attempts, "elapsedSeconds": round(time.monotonic() - start, 2)}
        if not proven:
            return {"status": "unknown", "reason": "Room search reached its time limit.",
                    "placements": [], "attempts": attempts}
        blocked = [at[i, bad_slot] for i in chosen if chosen[i] == bad_slot]
        model.Add(sum(blocked) <= len(blocked) - 1)
    return {"status": "unknown", "reason": "Time or room-retry limit reached.",
            "placements": [], "attempts": attempts}
