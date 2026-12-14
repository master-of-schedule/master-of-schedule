import copy
import tempfile
import threading
import unittest
from pathlib import Path

from draft_solver.desktop_job import load_object, prepare_draft, run_draft, save_draft
from smoke_executable import _fixture


class DesktopJobTests(unittest.TestCase):
    def test_blank_run_preserves_partner_and_keeps_original_grid_in_saved_export(self):
        source, rules = _fixture()
        source["scheduleVersions"][0]["schedule"]["5A"] = {"Пн": {"1": {"lessons": [
            {"id": "existing", "requirementId": "req-1", "subject": "Mathematics",
             "teacher": "Teacher A", "room": "-101-"}
        ]}}}
        original = copy.deepcopy(source)
        prepared, report = prepare_draft(source, rules, "list-1", "version-1", "blank", False)
        self.assertEqual(report["status"], "ready")
        self.assertEqual(sum(row["fixed"] for row in prepared.job["occurrences"]), 1)
        self.assertNotIn("5A", prepared.source["scheduleVersions"][0]["schedule"])

        with tempfile.TemporaryDirectory() as working:
            root = Path(working)
            program_events = []
            result = run_draft(prepared, root, 5, program_events.append, lambda: False)
            self.assertEqual(result["status"], "complete")
            run = program_events[0]["path"]
            output = root / "draft.json"
            save_draft(prepared, run / "checkpoint" / "best.json", output)
            saved = load_object(output)
            self.assertEqual(saved["scheduleVersions"][:-1], original["scheduleVersions"])
            self.assertEqual(saved["scheduleVersions"][-1]["baseTemplateId"], "version-1")
            self.assertIn("5A", saved["scheduleVersions"][-1]["schedule"])
            with self.assertRaises(FileExistsError):
                save_draft(prepared, run / "checkpoint" / "best.json", output)
        self.assertEqual(source, original)

    def test_cancel_after_first_checkpoint_preserves_verified_draft(self):
        source, rules = _fixture()
        prepared, _ = prepare_draft(source, rules, "list-1", "version-1", "preserve", False)
        cancel = threading.Event()
        folders = []

        def on_progress(event):
            if event["event"] == "runFolder":
                folders.append(event["path"])
            if event["event"] == "bestValidated":
                self.assertTrue((folders[0] / "checkpoint" / "best.json").exists())
                cancel.set()

        with tempfile.TemporaryDirectory() as working:
            result = run_draft(prepared, Path(working), 5, on_progress, cancel.is_set)
            self.assertEqual(result["status"], "complete")
            self.assertEqual(result["stopReason"], "User cancelled the calculation.")
            saved = load_object(folders[0] / "checkpoint" / "best.json")
            self.assertEqual(saved["placements"], result["placements"])

    def test_missing_partner_placement_blocks_desktop_preflight(self):
        source, rules = _fixture()
        source["scheduleVersions"][0]["schedule"] = {}
        prepared, report = prepare_draft(source, rules, "list-1", "version-1", "blank", False)
        self.assertIsNone(prepared)
        self.assertEqual(report["status"], "blocked")
        self.assertIn("missing fixed lessons", report["errors"][0])
