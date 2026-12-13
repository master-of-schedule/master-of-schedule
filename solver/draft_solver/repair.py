"""Screened neighborhoods for improving an already checkpointed timetable."""

from __future__ import annotations

import time
from collections import defaultdict
from dataclasses import dataclass
from typing import Any

from ortools.sat.python import cp_model

from .validate import source_conflict_days


@dataclass(frozen=True)
class RepairOptions:
    max_seconds: float
    min_moves: int


def screened_repair(job: dict[str, Any], objective, at, *, deadline: float, workers: int,
                    search, assign, consider, report) -> None:
    """Keep source times in unaffected class-days and widen when needed."""
    suspect_days = source_conflict_days(job)
    original = defaultdict(list)
    for i, lesson in enumerate(job["occurrences"]):
        if not lesson["fixed"] and (slot := lesson["oldSlot"]) is not None:
            original[lesson["className"], slot // 8].append((i, slot))

    diagnostic = objective.Clone()
    diagnostic.ClearObjective()
    diagnostic.ClearHints()
    active = {}
    for day, entries in sorted(original.items()):
        if day not in suspect_days and all(entry in at for entry in entries):
            pin = diagnostic.NewBoolVar(f"retain_source_day_{len(active)}")
            diagnostic.AddBoolAnd([at[entry] for entry in entries]).OnlyEnforceIf(pin)
            active[pin.Index()] = (day, pin)

    def report_scope(event, **details):
        report(event, pinnedDays=len(active), **details)

    report_scope("repairScope", sourceDays=len(original), conflictDays=len(suspect_days))

    def release(indices, count):
        # Prefer releasing a day in a class that is already being repaired.
        open_classes = {name for name, _ in original.keys() - {day for day, _ in active.values()}}

        def rank(index):
            day, _ = active[index]
            return (day[0] not in open_classes, len(original[day]), day)

        for index in sorted(indices, key=rank)[:count]:
            del active[index]
        report_scope("repairScopeExpanded")

    def time_budget(limit):
        remaining = max(0.0, deadline - time.monotonic())
        return min(limit, remaining - min(20.0, remaining / 4))

    def optimize(limit, hint=None):
        scoped = objective.Clone()
        for day, _ in active.values():
            scoped.AddBoolAnd([at[entry] for entry in original[day]])
        if hint is not None:
            scoped.ClearHints()
            for entry in hint.items():
                scoped.AddHint(at[entry], 1)
        budget = time_budget(limit)
        if budget <= 0.1:
            return None
        solver, status = search(scoped, budget, workers, "repairOptimization")
        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return {i: slot for (i, slot), var in at.items() if solver.Value(var)}
        return None

    def check_rooms(chosen, phase):
        rows, bad_slot, proven = assign(chosen, phase, deadline)
        if rows is not None:
            return not consider(rows, phase)
        if proven:
            blocked = [at[i, slot] for i, slot in chosen.items() if slot == bad_slot]
            for model in (diagnostic, objective):
                model.Add(sum(blocked) <= len(blocked) - 1)
            return None
        # A timeout establishes no conflict that could be added to the model.
        release(active, 5)
        return None

    while active and (budget := time_budget(25.0)) > 0.1:
        diagnostic.ClearAssumptions()
        diagnostic.AddAssumptions([pin for _, pin in active.values()])
        solver, status = search(diagnostic, budget, 1, "repairDiagnosis")
        if status == cp_model.INFEASIBLE:
            core = [index for index in solver.SufficientAssumptionsForInfeasibility() if index in active]
            if not core:
                break
            release(core, 1)
            continue
        if status == cp_model.MODEL_INVALID:
            break
        if status == cp_model.UNKNOWN:
            chosen = optimize(75.0)
        else:
            chosen = {i: slot for (i, slot), var in at.items() if solver.Value(var)}
        if chosen is None:
            release(active, 5)
            continue
        accepted = check_rooms(chosen, "repair")
        if accepted is None:
            continue
        if accepted:
            improved = optimize(150.0, hint=chosen)
            if improved is not None:
                check_rooms(improved, "repairOptimization")
        return
