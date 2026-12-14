import copy
import unittest
from concurrent.futures import wait
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch

from draft_solver.job import compile_job
from draft_solver.solver import _assign_rooms, _solve_cp, solve_job
from draft_solver.validate import validate_candidate
from test_preflight import export_fixture, rules_fixture


def solve(export, rules, *, version_id=None, mode="preserve"):
    job = compile_job(export, rules, "list-1", version_id, mode=mode)
    return job, solve_job(job, max_seconds=5, workers=2)


class SolverTests(unittest.TestCase):
    def test_cooperative_cancel_stops_running_native_search(self):
        started = Event()
        stopped = Event()

        def solve(model):
            started.set()
            self.assertTrue(stopped.wait(2))

        solver = SimpleNamespace(Solve=solve, StopSearch=stopped.set,
                                 parameters=SimpleNamespace(catch_sigint_signal=True))
        with self.assertRaises(KeyboardInterrupt):
            _solve_cp(solver, None, cancelled=started.is_set)
        self.assertTrue(stopped.is_set())

    def test_ctrl_c_stops_native_search_and_propagates_cancellation(self):
        started = Event()
        stopped = Event()

        def native_search(model):
            started.set()
            self.assertTrue(stopped.wait(1), "Native search did not receive StopSearch")

        def interrupted_wait(*args, **kwargs):
            if not stopped.is_set():
                self.assertTrue(started.wait(1))
                raise KeyboardInterrupt
            return wait(*args, **kwargs)

        solver = SimpleNamespace(Solve=native_search, StopSearch=stopped.set,
                                 parameters=SimpleNamespace(catch_sigint_signal=True))
        with patch("draft_solver.solver.wait", side_effect=interrupted_wait):
            with self.assertRaises(KeyboardInterrupt):
                _solve_cp(solver, None)

        self.assertFalse(solver.parameters.catch_sigint_signal)
        self.assertTrue(stopped.is_set())

    def test_room_timeout_retries_the_same_time_grid_without_adding_a_conflict(self):
        job = compile_job(export_fixture(), rules_fixture(), "list-1", None)
        grids = []
        events = []

        def assign(job, chosen, budget, **kwargs):
            grids.append(chosen)
            if len(grids) == 1:
                return None, next(iter(chosen.values())), False
            return _assign_rooms(job, chosen, budget, **kwargs)

        with patch("draft_solver.solver._assign_rooms", side_effect=assign):
            result = solve_job(job, max_seconds=5, progress=events.append)

        self.assertEqual(grids[0], grids[1])
        self.assertEqual([event["status"] for event in events
                          if event["event"] == "roomSearchFinished"][:2], ["timeout", "assigned"])
        self.assertEqual(result["status"], "complete")
        self.assertEqual(validate_candidate(job, result["placements"]), [])

    def test_proven_room_conflict_changes_the_next_time_grid(self):
        export = export_fixture()
        export["lessonRequirements"][0]["countPerWeek"] = 1
        job = compile_job(export, rules_fixture(), "list-1", None)
        grids = []

        def assign(job, chosen, budget, **kwargs):
            grids.append(chosen)
            if len(grids) == 1:
                return None, chosen[0], True
            return _assign_rooms(job, chosen, budget, **kwargs)

        with patch("draft_solver.solver._assign_rooms", side_effect=assign):
            result = solve_job(job, max_seconds=5)

        self.assertNotEqual(grids[0][0], grids[1][0])
        self.assertTrue(all(grid[0] != grids[0][0] for grid in grids[1:]))
        self.assertEqual(result["roomRetries"], 1)
        self.assertEqual(result["status"], "complete")

    def test_deadline_reserves_time_for_rooms_and_preserves_a_validated_result(self):
        job = compile_job(export_fixture(), rules_fixture(), "list-1", None)
        events = []
        saved = []
        clock = SimpleNamespace(now=0.0, monotonic=lambda: clock.now)

        def progress(event):
            events.append(event)
            if event["event"] == "timeSearchFinished":
                clock.now = 80.0 if event["phase"] == "feasibility" else 100.0

        with patch("draft_solver.solver.time", clock):
            result = solve_job(job, max_seconds=100, progress=progress, checkpoint=saved.append)

        time_search = [event for event in events if event["event"] == "timeSearchStarted"]
        room_search = [event for event in events if event["event"] == "roomSearchStarted"]
        self.assertEqual(time_search[0]["budgetSeconds"], 80.0)
        self.assertEqual([event["budgetSeconds"] for event in room_search], [20.0])
        self.assertEqual(len(saved), 1)
        self.assertEqual(result["placements"], saved[0]["placements"])
        self.assertEqual(result["firstValidSeconds"], 80.0)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["stopReason"], "Time limit reached.")

    def test_cancellation_before_room_assignment_returns_no_placements(self):
        job = compile_job(export_fixture(), rules_fixture(), "list-1", None)
        saved = []
        with patch("draft_solver.solver._assign_rooms", side_effect=KeyboardInterrupt):
            result = solve_job(job, max_seconds=5, checkpoint=saved.append)

        self.assertEqual(result["status"], "cancelled")
        self.assertEqual(result["placements"], [])
        self.assertEqual(saved, [])

    def test_blank_list_places_all_occurrences_without_class_gaps(self):
        export = export_fixture()
        export["lessonRequirements"][0]["countPerWeek"] = 3
        job, result = solve(export, rules_fixture())
        self.assertEqual(result["status"], "complete")
        self.assertEqual(len(result["placements"]), 3)
        self.assertTrue(all(p["room"] == "-101-" for p in result["placements"]))
        slots = {p["slot"] for p in result["placements"]}
        for day in range(5):
            periods = sorted(slot % 8 for slot in slots if slot // 8 == day)
            if periods:
                self.assertEqual(periods, list(range(periods[0], periods[-1] + 1)))

    def test_protected_placement_remains_in_its_room(self):
        job, result = solve(export_fixture(), rules_fixture(), version_id="version-1")
        self.assertEqual(result["status"], "complete")
        anchored = next(p for p in result["placements"] if p["occurrenceId"] == "req-1#1")
        self.assertEqual((anchored["slot"], anchored["room"]), (0, "-101-"))

    def test_existing_room_outranks_another_room_preferred_for_subject(self):
        export = export_fixture()
        export["lessonRequirements"][0]["countPerWeek"] = 1
        export["rooms"].append({"id": "room-2", "shortName": "-102-",
                                "capacity": 30, "multiClass": 1})
        rules = rules_fixture()
        rules["roomRules"]["-102-"] = {"capacity": 30, "multiClass": 1,
            "allowedSubjects": ["Mathematics"], "preferredSubjects": ["Mathematics"]}

        job, result = solve(export, rules, version_id="version-1", mode="rearrange")

        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["placements"][0]["room"], "-101-")

    def test_teacher_room_outranks_old_room_when_both_are_available(self):
        export = export_fixture()
        export["lessonRequirements"][0]["countPerWeek"] = 1
        export["teachers"][0]["defaultRoom"] = "-102-"
        export["rooms"].append({"id": "room-2", "shortName": "-102-",
                                "capacity": 30, "multiClass": 1})
        rules = rules_fixture()
        rules["roomRules"]["-102-"] = {"capacity": 30, "multiClass": 1,
            "allowedSubjects": ["Mathematics"], "preferredSubjects": []}

        _, result = solve(export, rules, version_id="version-1", mode="rearrange")

        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["placements"][0]["room"], "-102-")

    def test_teacher_room_does_not_override_room_subject_rule(self):
        export = export_fixture()
        export["lessonRequirements"][0]["countPerWeek"] = 1
        export["teachers"][0]["defaultRoom"] = "-102-"
        export["rooms"].append({"id": "room-2", "shortName": "-102-",
                                "capacity": 30, "multiClass": 1})
        rules = rules_fixture()
        rules["roomRules"]["-102-"] = {"capacity": 30, "multiClass": 1,
            "allowedSubjects": ["Literature"], "preferredSubjects": []}

        _, result = solve(export, rules, version_id="version-1", mode="rearrange")

        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["placements"][0]["room"], "-101-")

    def test_teacher_ban_blocks_monday_placement(self):
        export = export_fixture()
        export["teachers"][0]["bans"] = {"Пн": list(range(1, 9))}
        job, result = solve(export, rules_fixture())
        self.assertEqual(result["status"], "complete")
        self.assertTrue(all(p["slot"] // 8 != 0 for p in result["placements"]))

    def test_rule_snapshot_bans_override_older_export_bans(self):
        export = export_fixture()
        rules = rules_fixture()
        rules["teacherRules"]["Teacher A"]["bans"] = {"Пн": list(range(1, 9))}
        job, result = solve(export, rules)
        self.assertEqual(result["status"], "complete")
        self.assertTrue(all(p["slot"] // 8 != 0 for p in result["placements"]))

    def test_manual_only_room_retains_fixed_lesson_but_gets_no_new_lesson(self):
        export = export_fixture()
        rules = rules_fixture()
        rules["roomRules"]["-101-"]["manualOnly"] = True
        job, result = solve(export, rules)
        self.assertEqual(result["status"], "infeasible")
        export["lessonRequirements"][0]["countPerWeek"] = 1
        job, result = solve(export, rules, version_id="version-1")
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["placements"][0]["room"], "-101-")

    def test_grade_rule_allowed_day_is_hard(self):
        export = export_fixture()
        rules = rules_fixture()
        rules["gradeSubjectRules"]["5"]["Mathematics"]["allowedDays"] = ["Пн"]
        rules["teacherRules"]["Teacher A"]["maxLessonsPerClassPerDay"] = 2
        job, result = solve(export, rules)
        self.assertEqual(result["status"], "complete")
        self.assertTrue(all(p["slot"] // 8 == 0 for p in result["placements"]))

    def test_preferred_day_and_period_guide_an_unconstrained_lesson(self):
        export = export_fixture()
        export["lessonRequirements"][0]["countPerWeek"] = 1
        rules = rules_fixture()
        rules["gradeSubjectRules"]["5"]["Mathematics"].update(
            preferredDays=["Вт"], preferredPeriods=[1])
        job, result = solve(export, rules)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["placements"][0]["slot"], 8)

    def test_reciprocal_parallel_groups_can_share_class_slot(self):
        export = export_fixture()
        export["groups"] = [
            {"id": "g1", "name": "5A-A", "className": "5A", "parallelGroup": "5A-B"},
            {"id": "g2", "name": "5A-B", "className": "5A", "parallelGroup": "5A-A"},
        ]
        export["teachers"].append({"id": "t2", "name": "Teacher B", "bans": {}})
        for teacher in export["teachers"]:
            teacher["bans"] = {day: list(range(1, 9)) for day in ("Вт", "Ср", "Чт", "Пт")}
        export["rooms"].append({"id": "r2", "shortName": "-102-"})
        export["lessonRequirements"] = [
            {"id": "a", "lessonListId": "list-1", "type": "group", "classOrGroup": "5A-A",
             "subject": "Mathematics", "teacher": "Teacher A", "countPerWeek": 1},
            {"id": "b", "lessonListId": "list-1", "type": "group", "classOrGroup": "5A-B",
             "subject": "Mathematics", "teacher": "Teacher B", "countPerWeek": 1},
        ]
        rules = rules_fixture()
        rules["teacherRules"]["Teacher B"] = {"maxLessonsPerClassPerDay": 1}
        rules["gradeSubjectRules"]["5"]["Mathematics"]["latestPeriod"] = 1
        rules["roomRules"]["-101-"]["capacity"] = 15
        rules["roomRules"]["-102-"] = copy.deepcopy(rules["roomRules"]["-101-"])
        rules["supplementalRequirements"] = []
        job, result = solve(export, rules)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(len(result["placements"]), 2)
        self.assertEqual(result["placements"][0]["slot"], result["placements"][1]["slot"])
        self.assertNotEqual(result["placements"][0]["room"], result["placements"][1]["room"])

    def test_insufficient_allowed_rooms_is_infeasible(self):
        export = export_fixture()
        export["lessonRequirements"][0]["countPerWeek"] = 1
        rules = rules_fixture()
        rules["roomRules"]["-101-"]["allowedSubjects"] = ["History"]
        job, result = solve(export, rules)
        self.assertEqual(result["status"], "infeasible")
        self.assertFalse(result["placements"])

    def test_required_pair_can_override_teacher_daily_limit_explicitly(self):
        export = export_fixture()
        rules = rules_fixture()
        rules["gradeSubjectRules"]["5"]["Mathematics"]["minConsecutivePairs"] = 1
        rules["gradeSubjectRules"]["5"]["Mathematics"]["maxPerDay"] = 2
        rules["supplementalRequirements"] = []
        job, result = solve(export, rules)
        self.assertEqual(result["status"], "infeasible")
        rules["exceptions"] = [{"kind": "teacherClassDayMax", "teacher": "Teacher A",
                                "className": "5A", "limit": 2,
                                "reason": "A required double period"}]
        job, result = solve(export, rules)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(abs(result["placements"][0]["slot"] - result["placements"][1]["slot"]), 1)

    def test_independent_validator_rejects_class_gap_and_room_conflict(self):
        export = export_fixture()
        rules = rules_fixture()
        job, result = solve(export, rules)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(validate_candidate(job, result["placements"]), [])
        broken = copy.deepcopy(result["placements"])
        broken[0]["slot"] = 0
        broken[1]["slot"] = 2
        violations = validate_candidate(job, broken)
        self.assertTrue(any("Class gap" in error for error in violations))
        broken[1]["slot"] = 0
        violations = validate_candidate(job, broken)
        self.assertTrue(any("Room simultaneous-class" in error for error in violations)
                        or any("Nonparallel" in error for error in violations))

    def test_room_feedback_retries_time_assignment(self):
        export = export_fixture()
        export["classes"].append({"id": "c2", "name": "5B", "studentCount": 20})
        export["teachers"].append({"id": "t2", "name": "Teacher B", "bans": {}})
        export["lessonRequirements"][0]["countPerWeek"] = 1
        export["lessonRequirements"].append({"id": "req-2", "lessonListId": "list-1",
            "type": "class", "classOrGroup": "5B", "subject": "Mathematics",
            "teacher": "Teacher B", "countPerWeek": 1})
        rules = rules_fixture()
        rules["teacherRules"]["Teacher B"] = {"maxLessonsPerClassPerDay": 1}
        job, result = solve(export, rules)
        self.assertEqual(result["status"], "complete")
        self.assertNotEqual(result["placements"][0]["slot"], result["placements"][1]["slot"])
        self.assertEqual(validate_candidate(job, result["placements"]), [])


if __name__ == "__main__":
    unittest.main()
