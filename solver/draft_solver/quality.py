"""Bounded, independently checked improvement of a complete draft."""

from __future__ import annotations

import time
from collections import defaultdict
from typing import Any

from .validate import validate_candidate


def _teachers(lesson: dict[str, Any]) -> set[str]:
    return {name for name in (lesson["teacher"], lesson["teacher2"]) if name}


def _gaps(slots: set[int]) -> int:
    by_day: dict[int, set[int]] = defaultdict(set)
    for slot in slots:
        by_day[slot // 8].add(slot % 8)
    return sum(max(periods) - min(periods) + 1 - len(periods)
               for periods in by_day.values())


def _teacher_slots(occurrences: dict[str, dict[str, Any]],
                   placements: list[dict[str, Any]]) -> dict[str, set[int]]:
    result: dict[str, set[int]] = defaultdict(set)
    for placement in placements:
        for teacher in _teachers(occurrences[placement["occurrenceId"]]):
            result[teacher].add(placement["slot"])
    return result


def teacher_gap_count(occurrences: dict[str, dict[str, Any]],
                      placements: list[dict[str, Any]]) -> int:
    return sum(_gaps(slots) for slots in _teacher_slots(occurrences, placements).values())


def _moves(occurrences: dict[str, dict[str, Any]],
           placements: list[dict[str, Any]]) -> int:
    return sum(occurrences[row["occurrenceId"]]["oldSlot"] is not None
               and row["slot"] != occurrences[row["occurrenceId"]]["oldSlot"]
               for row in placements)


def polish_teacher_gaps(job: dict[str, Any], placements: list[dict[str, Any]], *,
                        max_seconds: float = 60, max_extra_moves: int = 10, cancelled=None
                        ) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Recover source teacher-gap quality with validated same-class swaps.

    The source comparison is meaningful only when every required occurrence was
    already placed. A bounded extra-move budget prevents gap reduction from
    reshuffling the timetable freely. Rooms stay attached to their lessons.
    """
    if max_seconds < 0 or max_extra_moves < 0:
        raise ValueError("Quality budgets cannot be negative.")
    if validate_candidate(job, placements):
        raise ValueError("Quality pass requires a valid complete candidate.")
    start = time.monotonic()
    occurrences = {item["id"]: item for item in job["occurrences"]}
    current = [dict(row) for row in placements]
    teacher_slots = _teacher_slots(occurrences, current)
    initial_gaps = sum(_gaps(slots) for slots in teacher_slots.values())
    initial_moves = _moves(occurrences, current)
    current_moves = initial_moves
    source_gaps = None
    if all(item["oldSlot"] is not None for item in occurrences.values()):
        source = [{"occurrenceId": item["id"], "slot": item["oldSlot"]}
                  for item in occurrences.values()]
        source_gaps = sum(_gaps(slots) for slots in _teacher_slots(occurrences, source).values())

    swaps = 0
    checked = 0
    if job["mode"] == "rearrange" and source_gaps is not None and initial_gaps > source_gaps:
        by_class: dict[str, list[int]] = defaultdict(list)
        for index, row in enumerate(current):
            lesson = occurrences[row["occurrenceId"]]
            if not lesson["fixed"]:
                by_class[lesson["className"]].append(index)
        while time.monotonic() - start < max_seconds:
            best = None
            for indices in by_class.values():
                if time.monotonic() - start >= max_seconds:
                    break
                for offset, ai in enumerate(indices):
                    a = current[ai]
                    lesson_a = occurrences[a["occurrenceId"]]
                    names_a = _teachers(lesson_a)
                    for bi in indices[offset + 1:]:
                        if cancelled is not None and cancelled():
                            raise KeyboardInterrupt
                        if time.monotonic() - start >= max_seconds:
                            break
                        b = current[bi]
                        if a["slot"] == b["slot"]:
                            continue
                        lesson_b = occurrences[b["occurrenceId"]]
                        names_b = _teachers(lesson_b)
                        affected = names_a | names_b
                        before = sum(_gaps(teacher_slots[t]) for t in affected)
                        proposed = {}
                        for teacher in affected:
                            slots = teacher_slots[teacher].copy()
                            if teacher in names_a:
                                slots.remove(a["slot"])
                            if teacher in names_b:
                                slots.remove(b["slot"])
                            if teacher in names_a:
                                slots.add(b["slot"])
                            if teacher in names_b:
                                slots.add(a["slot"])
                            proposed[teacher] = slots
                        gap_delta = sum(_gaps(slots) for slots in proposed.values()) - before
                        if gap_delta >= 0:
                            continue
                        move_delta = (int(lesson_a["oldSlot"] is not None and b["slot"] != lesson_a["oldSlot"])
                                      + int(lesson_b["oldSlot"] is not None and a["slot"] != lesson_b["oldSlot"])
                                      - int(lesson_a["oldSlot"] is not None and a["slot"] != lesson_a["oldSlot"])
                                      - int(lesson_b["oldSlot"] is not None and b["slot"] != lesson_b["oldSlot"]))
                        if current_moves + move_delta > initial_moves + max_extra_moves:
                            continue
                        rank = (gap_delta, move_delta)
                        if best is not None and rank >= best[0]:
                            continue
                        a["slot"], b["slot"] = b["slot"], a["slot"]
                        checked += 1
                        valid = not validate_candidate(job, current)
                        a["slot"], b["slot"] = b["slot"], a["slot"]
                        if valid:
                            best = (rank, ai, bi, proposed)
            if best is None:
                break
            (gap_delta, move_delta), ai, bi, proposed = best
            current[ai]["slot"], current[bi]["slot"] = current[bi]["slot"], current[ai]["slot"]
            teacher_slots.update(proposed)
            current_moves += move_delta
            swaps += 1
            if sum(_gaps(slots) for slots in teacher_slots.values()) <= source_gaps:
                break

    if validate_candidate(job, current):
        raise AssertionError("Quality pass produced an invalid candidate.")
    metrics = {"teacherGapsBefore": initial_gaps,
               "teacherGapsAfter": sum(_gaps(slots) for slots in teacher_slots.values()),
               "teacherGapsSource": source_gaps,
               "movesBefore": initial_moves, "movesAfter": current_moves,
               "swaps": swaps, "validatedCandidates": checked,
               "elapsedSeconds": round(time.monotonic() - start, 2)}
    return current, metrics
