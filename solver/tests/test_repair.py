import io
import json
import tempfile
import time
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from ortools.sat.python import cp_model

from draft_solver.cli import main
from draft_solver.job import compile_job
from draft_solver.repair import RepairOptions, screened_repair
from draft_solver.solver import _assign_rooms, _eligible_rooms, _solve_cp, _time_model, solve_job
from draft_solver.validate import source_conflict_days, validate_candidate
from test_group_gaps import job_fixture, lesson
from test_preflight import export_fixture, rules_fixture


class RepairScopeTests(unittest.TestCase):
    def test_source_room_omission_does_not_create_a_group_window(self):
        groups = [{"name": "5A-A", "className": "5A", "parallelGroup": "5A-B"},
                  {"name": "5A-B", "className": "5A", "parallelGroup": "5A-A"}]
        job = job_fixture([lesson("before", "5A", 0, "A"),
                           lesson("split-a", "5A", 1, "B", "5A-A"),
                           lesson("split-b", "5A", 1, "C", "5A-B"),
                           lesson("after", "5A", 2, "D")], groups)
        job["occurrences"][2]["oldRoom"] = None
        self.assertEqual(source_conflict_days(job), set())
        job["occurrences"][2]["oldSlot"] = None
        self.assertEqual(source_conflict_days(job), {("5A", 0)})

    def test_repair_keeps_unaffected_original_time_and_protected_room(self):
        job = job_fixture([lesson("first", "5A", 0, "A"),
                           lesson("second", "5A", 1, "A"),
                           lesson("unaffected", "6A", 12, "B"),
                           lesson("protected", "7A", 20, "C")])
        job["mode"] = "rearrange"
        for item in job["occurrences"][:-1]:
            item["fixed"] = False
        job["rules"]["teacherRules"]["A"] = {"maxLessonsPerClassPerDay": 1}
        self.assertEqual(source_conflict_days(job), {("5A", 0)})
        choices = _eligible_rooms(job)
        model, at, error = _time_model(job, choices)
        self.assertIsNone(error)
        validated = []

        def search(model, budget, workers, phase):
            solver = cp_model.CpSolver()
            solver.parameters.max_time_in_seconds = budget
            solver.parameters.num_search_workers = workers
            return solver, _solve_cp(solver, model)

        def assign(chosen, phase, until):
            rooms, bad_slot, proven = _assign_rooms(job, chosen, until - time.monotonic())
            if rooms is None:
                return None, bad_slot, proven
            return [{"occurrenceId": job["occurrences"][i]["id"], "slot": slot, "room": rooms[i]}
                    for i, slot in chosen.items()], None, False

        def consider(rows, phase):
            violations = validate_candidate(job, rows)
            self.assertEqual(violations, [])
            validated.append({row["occurrenceId"]: row for row in rows})
            return violations

        screened_repair(job, model, at, deadline=time.monotonic() + 5, workers=2,
                        search=search, assign=assign, consider=consider, report=lambda *a, **k: None)
        self.assertTrue(validated)
        for rows in validated:
            self.assertEqual(rows["unaffected"]["slot"], 12)
            self.assertEqual((rows["protected"]["slot"], rows["protected"]["room"]), (20, "-101-"))
            self.assertNotEqual(rows["first"]["slot"] // 8, rows["second"]["slot"] // 8)

    def test_timeout_widens_scope_without_adding_room_conflicts(self):
        job = job_fixture([lesson("original", "5A", 0, "A")])
        job["occurrences"][0]["fixed"] = False
        model, at, _ = _time_model(job, _eligible_rooms(job))
        constraints = len(model.Proto().constraints)
        events = []
        screened_repair(job, model, at, deadline=time.monotonic() + 5, workers=2,
                        search=lambda *_: (None, cp_model.UNKNOWN), assign=None, consider=None,
                        report=lambda event, **data: events.append((event, data)))
        self.assertEqual(events[-1], ("repairScopeExpanded", {"pinnedDays": 0}))
        self.assertEqual(len(model.Proto().constraints), constraints)


class RepairIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.job = compile_job(export_fixture(), rules_fixture(), "list-1", "version-1",
                               mode="rearrange")

    def test_first_checkpoint_precedes_repair_and_invalid_candidate_is_rejected(self):
        checkpoints = []
        events = []

        def repair(job, model, at, *, consider, **kwargs):
            self.assertEqual(len(checkpoints), 1)
            original = checkpoints[0]["placements"]
            rejected = [{**original[0], "slot": 99}, *original[1:]]
            self.assertTrue(consider(rejected, "repair"))

        with patch("draft_solver.solver.screened_repair", side_effect=repair):
            result = solve_job(self.job, max_seconds=5, workers=2, repair=RepairOptions(2, 0),
                               checkpoint=checkpoints.append, progress=events.append)
        self.assertEqual(result["status"], "complete")
        self.assertTrue(any(event["event"] == "repairFinished" and not event["improved"]
                            for event in events))
        self.assertTrue(any(event["event"] == "timeSearchStarted" and event["phase"] == "optimization"
                            for event in events))
        self.assertTrue(all(not validate_candidate(self.job, item["placements"]) for item in checkpoints))

    def test_repair_skips_when_first_draft_is_within_move_threshold(self):
        events = []
        with patch("draft_solver.solver.screened_repair") as repair:
            result = solve_job(self.job, max_seconds=5, repair=RepairOptions(2, 3), progress=events.append)
        repair.assert_not_called()
        self.assertEqual(result["status"], "complete")
        self.assertTrue(any(event["event"] == "repairSkipped" for event in events))

    def test_valid_repair_improvement_updates_the_same_checkpoint(self):
        variables = {}
        checkpoints = []
        events = []
        forced_first = False

        def capture_model(job, room_choices):
            model, at, error = _time_model(job, room_choices)
            variables.update(at)
            return model, at, error

        def start_with_late_draft(solver, model, **kwargs):
            nonlocal forced_first
            if not forced_first:
                # Set a known first result without constraining the global objective model.
                forced_first = True
                model.Add(variables[0, 5] == 1)
                model.Add(variables[1, 13] == 1)
            return _solve_cp(solver, model, **kwargs)

        def improve(job, model, at, *, consider, **kwargs):
            initial = checkpoints[0]
            rows = [{**row, "slot": slot} for row, slot in zip(initial["placements"], (0, 8))]
            self.assertEqual(consider(rows, "repair"), [])
            self.assertEqual(len(checkpoints), 2)
            self.assertEqual(checkpoints[1]["firstValidSeconds"], initial["firstValidSeconds"])

        with (patch("draft_solver.solver._time_model", side_effect=capture_model),
              patch("draft_solver.solver._solve_cp", side_effect=start_with_late_draft),
              patch("draft_solver.solver.screened_repair", side_effect=improve)):
            result = solve_job(self.job, max_seconds=5, workers=2, repair=RepairOptions(2, 1),
                               checkpoint=checkpoints.append, progress=events.append)
        self.assertEqual(result["placements"], checkpoints[1]["placements"])
        self.assertTrue(any(event["event"] == "repairFinished" and event["improved"] for event in events))

    def test_timeout_during_repair_keeps_checkpoint_and_caps_deadline(self):
        clock = SimpleNamespace(now=0.0, monotonic=lambda: clock.now)
        checkpoints = []

        def save(candidate):
            checkpoints.append(candidate)
            clock.now = 99

        def repair(*args, deadline, **kwargs):
            self.assertEqual(deadline, 100)
            clock.now = deadline

        with patch("draft_solver.solver.time", clock), patch("draft_solver.solver.screened_repair", side_effect=repair):
            result = solve_job(self.job, max_seconds=100, repair=RepairOptions(30, 0), checkpoint=save)
        self.assertEqual(result["placements"], checkpoints[0]["placements"])
        self.assertEqual(result["stopReason"], "Time limit reached.")

    def test_cancellation_during_repair_keeps_checkpoint(self):
        checkpoints = []
        with patch("draft_solver.solver.screened_repair", side_effect=KeyboardInterrupt):
            result = solve_job(self.job, max_seconds=5, repair=RepairOptions(2, 0),
                               checkpoint=checkpoints.append)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["placements"], checkpoints[0]["placements"])
        self.assertEqual(result["stopReason"], "User cancelled the calculation.")

    def test_cli_repair_creates_a_checkpoint_when_no_directory_is_given(self):
        with tempfile.TemporaryDirectory() as working:
            root = Path(working)
            source, rules, result = (root / name for name in ("source.json", "rules.json", "result.json"))
            source.write_text(json.dumps(export_fixture()), encoding="utf-8")
            rules.write_text(json.dumps(rules_fixture()), encoding="utf-8")
            checkpoint = root / "result.json.checkpoint" / "best.json"

            def cancel_after_checkpoint(*args, **kwargs):
                self.assertTrue(checkpoint.exists())
                raise KeyboardInterrupt

            args = ["solve", "--export", str(source), "--rules", str(rules), "--output", str(result),
                    "--lesson-list-id", "list-1", "--version-id", "version-1", "--mode", "rearrange",
                    "--repair-seconds", "2", "--repair-min-moves", "0", "--max-seconds", "5"]
            with patch("draft_solver.solver.screened_repair", side_effect=cancel_after_checkpoint):
                with redirect_stderr(io.StringIO()):
                    self.assertEqual(main(args), 0)
            final = json.loads(result.read_bytes())
            self.assertEqual(final["placements"], json.loads(checkpoint.read_bytes())["placements"])
            self.assertEqual(final["stopReason"], "User cancelled the calculation.")
