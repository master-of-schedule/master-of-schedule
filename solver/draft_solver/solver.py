"""Native CP-SAT timetable search; input is a compiled, immutable draft job."""

from __future__ import annotations

import re
import time
from collections import defaultdict
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, wait
from typing import Any

from ortools.sat.python import cp_model

from .preflight import DAYS
from .quality import polish_teacher_gaps, teacher_gap_count
from .repair import RepairOptions, screened_repair
from .validate import validate_candidate


def _solve_cp(solver: cp_model.CpSolver, model: cp_model.CpModel, *, cancelled=None):
    # CP-SAT's native SIGINT handler can return UNKNOWN and swallow Ctrl+C.
    # Keep Python's main thread available to stop the active native search.
    solver.parameters.catch_sigint_signal = False
    with ThreadPoolExecutor(max_workers=1) as executor:
        search = executor.submit(solver.Solve, model)
        try:
            while not wait((search,), timeout=0.1).done:
                if cancelled is not None and cancelled():
                    raise KeyboardInterrupt
        except KeyboardInterrupt:
            search.cancel()
            while not search.done():
                solver.StopSearch()
                wait((search,), timeout=0.05)
            raise
        return search.result()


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


def _time_model(job: dict[str, Any], room_choices: dict[int, list[str]] | None = None):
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

    if room_choices is not None:
        _limit_single_room_loads(model, job, at, room_choices)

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


def _eligible_rooms(job: dict[str, Any]) -> dict[int, list[str]]:
    choices = {}
    for i, lesson in enumerate(job["occurrences"]):
        rooms = _room_candidates(job, lesson)
        if lesson["fixed"] and lesson["oldRoom"]:
            rooms = [room for room in rooms if room == lesson["oldRoom"]]
        choices[i] = rooms
    return choices


def _room_load(lesson: dict[str, Any], sizes: dict[str, int | None]) -> int:
    size = sizes.get(lesson["className"]) or 0
    return (size + 1) // 2 if lesson["groupName"] else size


def _limit_single_room_loads(model, job, at, room_choices):
    """Project unavoidable room use into the time model."""
    sizes = {item["name"]: item.get("studentCount") for item in job["classes"]}
    forced = defaultdict(list)
    for (i, slot), var in at.items():
        if len(room_choices[i]) == 1:
            forced[room_choices[i][0], slot].append((job["occurrences"][i], var))
    for (room, slot), entries in forced.items():
        rule = job["rules"]["roomRules"][room]
        capacity = rule["capacity"]
        if capacity is not None:
            loads = [(_room_load(lesson, sizes), var) for lesson, var in entries]
            if sum(load for load, _ in loads) > capacity:
                model.Add(sum(load * var for load, var in loads) <= capacity)
        classes = defaultdict(list)
        for lesson, var in entries:
            classes[lesson["className"]].append(var)
        if len(classes) > rule["multiClass"]:
            uses = []
            for variables in classes.values():
                if len(variables) == 1:
                    uses.append(variables[0])
                else:
                    used = model.NewBoolVar(f"forced_room_{room}_{slot}_{len(uses)}")
                    model.AddMaxEquality(used, variables)
                    uses.append(used)
            model.Add(sum(uses) <= rule["multiClass"])


def _assign_rooms(job: dict[str, Any], chosen: dict[int, int], seconds: float, *,
                  room_choices: dict[int, list[str]] | None = None, workers: int = 4,
                  cancelled=None):
    deadline = time.monotonic() + seconds
    occurrences = job["occurrences"]
    if room_choices is None:
        room_choices = _eligible_rooms(job)
    teacher_rooms = {teacher["name"]: teacher.get("defaultRoom")
                     for teacher in job["teachers"]}
    class_sizes = {item["name"]: item.get("studentCount") for item in job["classes"]}
    by_slot = defaultdict(list)
    for i, slot in chosen.items():
        by_slot[slot].append(i)
    rooms = {}
    # Check the slots with the fewest options first, so room feedback arrives sooner.
    weakest_first = sorted(by_slot, key=lambda slot: (
        sum(len(room_choices[i]) for i in by_slot[slot]) / len(by_slot[slot]), slot))
    for index, slot in enumerate(weakest_first):
        if cancelled is not None and cancelled():
            raise KeyboardInterrupt
        if time.monotonic() >= deadline:
            return None, slot, False
        ids = by_slot[slot]
        model = cp_model.CpModel()
        at = {}
        by_room = defaultdict(list)
        assigned_teacher_rooms = []
        retained_rooms = []
        subject_preferences = []
        for i in ids:
            lesson = occurrences[i]
            candidates = room_choices[i]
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
                loads = [_room_load(occurrences[i], class_sizes) * var for i, var in entries]
                model.Add(sum(loads) <= rule["capacity"])
        # A teacher's own room wins when feasible; hard room rules still govern.
        priority = len(ids) + 1
        model.Maximize(priority * priority * sum(assigned_teacher_rooms)
                       + priority * sum(retained_rooms)
                       + sum(subject_preferences))
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None, slot, False
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = remaining / (len(weakest_first) - index)
        solver.parameters.num_search_workers = workers
        status = _solve_cp(solver, model, cancelled=cancelled)
        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return None, slot, status == cp_model.INFEASIBLE
        rooms.update({i: room for (i, room), var in at.items() if solver.Value(var)})
    return rooms, None, True


def _candidate_quality(job: dict[str, Any], placements: list[dict[str, Any]]) -> dict[str, int]:
    occurrences = {lesson["id"]: lesson for lesson in job["occurrences"]}
    teacher_rooms = {teacher["name"]: teacher.get("defaultRoom") for teacher in job["teachers"]}
    own_classes = {item["name"] for item in job["classes"] if not item.get("isPartner")}
    starts = {}
    moves = room_changes = home_rooms = preference_misses = 0
    for row in placements:
        lesson = occurrences[row["occurrenceId"]]
        day, period = divmod(row["slot"], 8)
        name = lesson["className"]
        rule = job["rules"]["gradeSubjectRules"].get(_grade(name), {}).get(lesson["subject"], {})
        if name in own_classes:
            starts[name, day] = min(starts.get((name, day), period), period)
        moves += lesson["oldSlot"] is not None and row["slot"] != lesson["oldSlot"]
        room_changes += bool(lesson["oldRoom"]) and row["room"] != lesson["oldRoom"]
        home_rooms += row["room"] == (teacher_rooms.get(lesson["teacher"])
                                      or teacher_rooms.get(lesson["teacher2"]))
        if rule.get("preferredDays"):
            preference_misses += DAYS[day] not in rule["preferredDays"]
        if rule.get("preferredPeriods"):
            preference_misses += period + 1 not in rule["preferredPeriods"]
    return {"timeMoves": moves, "roomChanges": room_changes, "assignedTeacherRooms": home_rooms,
            "teacherGaps": teacher_gap_count(occurrences, placements),
            "lateStarts": sum(period > 0 for period in starts.values()),
            "timePreferenceMisses": preference_misses}


def _quality_rank(quality: dict[str, int]) -> tuple[int, ...]:
    # Keep the existing time-objective weights and charge a teacher gap as one move.
    return (100 * (quality["timeMoves"] + quality["teacherGaps"])
            + 10 * quality["lateStarts"] + quality["timePreferenceMisses"],
            quality["teacherGaps"], -quality["assignedTeacherRooms"], quality["roomChanges"])


def solve_job(job: dict[str, Any], *, max_seconds: float = 3600,
              workers: int = 4, max_room_retries: int = 100,
              repair: RepairOptions | None = None,
              progress: Callable[[dict[str, Any]], None] | None = None,
              checkpoint: Callable[[dict[str, Any]], None] | None = None,
              cancelled: Callable[[], bool] | None = None) -> dict[str, Any]:
    """Find a complete timetable and preserve it while searching for improvements."""
    start = time.monotonic()
    deadline = start + max_seconds
    attempts = room_retries = 0
    first_valid = None
    best = None

    def report(event, **details):
        if progress is not None:
            progress({"event": event, "elapsedSeconds": round(time.monotonic() - start, 3),
                      "attempt": attempts, **details})

    def finish(status, reason, **details):
        result = best or {"status": status, "placements": []}
        report("finished", status=result["status"], reason=reason)
        return {**result, **details, "attempts": attempts, "roomRetries": room_retries,
                "elapsedSeconds": round(time.monotonic() - start, 3),
                "stopReason": reason, **({"reason": reason} if best is None else {})}

    def consider(placements, source, quality=None):
        nonlocal best, first_valid
        violations = validate_candidate(job, placements)
        if violations:
            report("candidateRejected", phase=source, violationCount=len(violations))
            return violations
        measures = _candidate_quality(job, placements)
        if best is None or _quality_rank(measures) < _quality_rank(best["quality"]):
            elapsed = round(time.monotonic() - start, 3)
            if first_valid is None:
                first_valid = elapsed
            best = {"status": "complete", "placements": placements, "quality": {**(quality or {}), **measures},
                    "firstValidSeconds": first_valid, "bestValidSeconds": elapsed}
            if checkpoint is not None:
                checkpoint({**best, "attempts": attempts, "roomRetries": room_retries,
                            "elapsedSeconds": elapsed})
            report("bestValidated", phase=source, firstValidSeconds=first_valid,
                   placementCount=len(placements), quality=measures)
        return []

    def search(model, budget, worker_count, phase):
        nonlocal attempts
        attempts += 1
        report("timeSearchStarted", phase=phase, budgetSeconds=round(budget, 3))
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = budget
        solver.parameters.num_search_workers = worker_count
        solver.parameters.random_seed = attempts
        if cancelled is not None and cancelled():
            raise KeyboardInterrupt
        status = _solve_cp(solver, model, cancelled=cancelled)
        report("timeSearchFinished", phase=phase, status=solver.StatusName(status),
               wallSeconds=round(solver.WallTime(), 3))
        return solver, status

    def assign(chosen, phase, until):
        bad_slot = None
        for room_slice in (30.0, 90.0):
            room_budget = min(room_slice, until - time.monotonic())
            if room_budget <= 0:
                break
            report("roomSearchStarted", phase=phase, budgetSeconds=round(room_budget, 3))
            rooms, bad_slot, proven = _assign_rooms(
                job, chosen, room_budget, room_choices=room_choices, workers=workers,
                cancelled=cancelled)
            room_status = "assigned" if rooms is not None else "infeasible" if proven else "timeout"
            report("roomSearchFinished", phase=phase, status=room_status, slot=bad_slot)
            if rooms is not None:
                placements = [{"occurrenceId": lesson["id"], "slot": chosen[i], "room": rooms[i]}
                              for i, lesson in enumerate(job["occurrences"])]
                return placements, None, False
            if proven:
                return None, bad_slot, True
        return None, bad_slot, False

    try:
        report("started", maxSeconds=max_seconds, workers=workers)
        if cancelled is not None and cancelled():
            raise KeyboardInterrupt
        room_choices = _eligible_rooms(job)
        if any(not rooms for rooms in room_choices.values()):
            return finish("infeasible", "At least one lesson has no eligible room.")
        optimized_model, at, error = _time_model(job, room_choices)
        if error:
            return finish("infeasible", error)
        feasibility_model = optimized_model.Clone()
        feasibility_model.ClearObjective()
        report("modelReady", occurrences=len(room_choices))
        time_slice = 120.0
        while time.monotonic() < deadline:
            phase = "feasibility" if best is None else "optimization"
            model = feasibility_model if best is None else optimized_model
            if best is not None:
                model.ClearHints()
                slots = {row["occurrenceId"]: row["slot"] for row in best["placements"]}
                for (i, slot), var in at.items():
                    model.AddHint(var, int(slot == slots[job["occurrences"][i]["id"]]))
            # Keep part of the remaining budget available to test rooms.
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            time_budget = min(time_slice, remaining - min(20.0, remaining / 4))
            solver, status = search(model, time_budget, workers, phase)
            if status == cp_model.INFEASIBLE:
                return finish("infeasible", "Time model proved infeasible.")
            if status == cp_model.MODEL_INVALID:
                return finish("unknown", "Time model is invalid.")
            if status == cp_model.UNKNOWN:
                time_slice = min(600.0, 2 * time_slice)
                continue
            if phase == "optimization":
                time_slice = min(600.0, 2 * time_slice)

            chosen = {i: slot for (i, slot), var in at.items() if solver.Value(var)}
            placements, bad_slot, proven = assign(chosen, phase, deadline)
            if placements is None:
                if time.monotonic() >= deadline:
                    return finish("unknown", "Time limit reached.")
                room_retries += 1
                if proven:
                    blocked = [at[i, bad_slot] for i in chosen if chosen[i] == bad_slot]
                    optimized_model.Add(sum(blocked) <= len(blocked) - 1)
                    if phase == "feasibility":
                        feasibility_model.Add(sum(blocked) <= len(blocked) - 1)
                if room_retries >= max_room_retries:
                    return finish("unknown", "Room-retry limit reached.")
                continue

            violations = consider(placements, phase)
            if violations:
                return finish("unknown", "Independent validation rejected candidate.", violations=violations)
            if cancelled is not None and cancelled():
                raise KeyboardInterrupt
            if repair is not None and phase == "feasibility" and job["mode"] == "rearrange":
                moves = best["quality"]["timeMoves"]
                repair_start = time.monotonic()
                repair_deadline = min(deadline, repair_start + repair.max_seconds)
                if moves >= repair.min_moves and repair_deadline > repair_start:
                    initial = best
                    report("repairStarted", timeMoves=moves,
                           budgetSeconds=round(repair_deadline - repair_start, 3))
                    screened_repair(job, optimized_model, at, deadline=repair_deadline, workers=workers,
                                    search=search, assign=assign, consider=consider, report=report)
                    report("repairFinished", improved=best is not initial,
                           wallSeconds=round(time.monotonic() - repair_start, 3))
                    placements = best["placements"]
                else:
                    report("repairSkipped", timeMoves=moves)
            polish_budget = min(60.0, deadline - time.monotonic())
            if polish_budget > 0:
                report("polishStarted", budgetSeconds=round(polish_budget, 3))
                polished, quality = polish_teacher_gaps(job, placements, max_seconds=polish_budget,
                                                        cancelled=cancelled)
                if quality["swaps"]:
                    consider(polished, "polish", quality)
                report("polishFinished", swaps=quality["swaps"])
            if phase == "optimization" and status == cp_model.OPTIMAL:
                return finish("complete", "Time objective search completed.")
            if phase == "feasibility":
                time_slice = 180.0
        return finish("unknown", "Time limit reached.")
    except KeyboardInterrupt:
        return finish("cancelled", "User cancelled the calculation.")
