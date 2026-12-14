import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from draft_solver.cli import main
from draft_solver.result_io import checkpoint_writer
from draft_solver.job import compile_job
from draft_solver.preview import PreviewInputError, build_preview_export
from draft_solver.solver import solve_job
from draft_solver.validate import validate_candidate
from test_preflight import export_fixture, rules_fixture


def solved_fixture():
    export = export_fixture()
    rules = rules_fixture()
    job = compile_job(export, rules, "list-1", "version-1", mode="preserve")
    solved = solve_job(job, max_seconds=5, workers=2)
    assert solved["status"] == "complete"
    result = {"format": "rshr-draft-result", "version": 1,
              "sourceFingerprint": job["sourceFingerprint"],
              "lessonListId": job["lessonListId"],
              "sourceVersionId": job["sourceVersionId"],
              "mode": job["mode"], "reconciliations": job["reconciliations"], **solved}
    return export, rules, result


class PreviewExportTests(unittest.TestCase):
    def test_solve_checkpoint_is_valid_and_survives_cancellation(self):
        export, rules = export_fixture(), rules_fixture()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "source.json"
            rule_path = root / "rules.json"
            output = root / "result.json"
            check_dir = root / "checkpoint"
            source.write_text(json.dumps(export), encoding="utf-8")
            rule_path.write_text(json.dumps(rules), encoding="utf-8")
            original_bytes = source.read_bytes()
            args = ["solve", "--export", str(source), "--rules", str(rule_path),
                    "--lesson-list-id", "list-1", "--version-id", "version-1",
                    "--output", str(output), "--checkpoint-dir", str(check_dir), "--max-seconds", "5"]

            def cancel_after_checkpoint(*args, **kwargs):
                self.assertTrue((check_dir / "best.json").is_file())
                raise KeyboardInterrupt

            with patch("draft_solver.solver.polish_teacher_gaps", side_effect=cancel_after_checkpoint):
                self.assertEqual(main(args), 0)
            saved = json.loads((check_dir / "best.json").read_text(encoding="utf-8"))
            final = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(saved["placements"], final["placements"])
            self.assertEqual(final["stopReason"], "User cancelled the calculation.")
            self.assertEqual(len(build_preview_export(export, rules, saved, "Saved")["scheduleVersions"]), 2)
            self.assertEqual(source.read_bytes(), original_bytes)

    def test_failed_checkpoint_replacement_keeps_previous_file(self):
        with tempfile.TemporaryDirectory() as directory:
            check_dir = Path(directory) / "checkpoint"
            save = checkpoint_writer(check_dir, {"format": "test"})
            save({"revision": 1})
            saved = check_dir / "best.json"
            original = saved.read_bytes()

            with patch.object(Path, "replace", side_effect=OSError("interrupted")), self.assertRaises(OSError):
                save({"revision": 2})

            self.assertEqual(saved.read_bytes(), original)
            self.assertFalse((check_dir / "best.tmp").exists())
            save({"revision": 3})
            self.assertEqual(json.loads(saved.read_text())["revision"], 3)
            with self.assertRaises(FileExistsError):
                checkpoint_writer(check_dir, {})

    def test_creates_separate_technical_version_without_mutating_source(self):
        export, rules, result = solved_fixture()
        original = copy.deepcopy(export)

        preview = build_preview_export(export, rules, result, "Draft test")

        self.assertEqual(export, original)
        self.assertEqual(preview["scheduleVersions"][:-1], export["scheduleVersions"])
        version = preview["scheduleVersions"][-1]
        self.assertEqual((version["name"], version["type"], version["lessonListId"]),
                         ("Draft test", "technical", "list-1"))
        self.assertEqual(version["baseTemplateId"], "version-1")
        lessons = [lesson for days in version["schedule"].values()
                   for periods in days.values() for cell in periods.values()
                   for lesson in cell["lessons"]]
        self.assertEqual(len(lessons), 2)
        self.assertEqual({lesson["requirementId"] for lesson in lessons}, {"req-1"})
        self.assertEqual(len({lesson["id"] for lesson in lessons}), 2)

    def test_changed_rules_and_invalid_placements_are_rejected(self):
        export, rules, result = solved_fixture()
        changed_rules = copy.deepcopy(rules)
        changed_rules["teacherRules"]["Teacher A"]["maxLessonsPerClassPerDay"] = 2
        with self.assertRaisesRegex(PreviewInputError, "differs"):
            build_preview_export(export, changed_rules, result, "Draft")

        invalid_result = copy.deepcopy(result)
        invalid_result["placements"][0]["slot"] = invalid_result["placements"][1]["slot"]
        with self.assertRaisesRegex(PreviewInputError, "independent validation"):
            build_preview_export(export, rules, invalid_result, "Draft")

    def test_group_window_is_rejected_before_preview_export(self):
        export = export_fixture()
        export["teachers"].append({"id": "teacher-2", "name": "Teacher B",
                                   "bans": {}, "subjects": []})
        export["groups"] = [
            {"id": "group-a", "name": "5A-A", "className": "5A", "parallelGroup": "5A-B"},
            {"id": "group-b", "name": "5A-B", "className": "5A", "parallelGroup": "5A-A"},
        ]
        export["lessonRequirements"].append({
            "id": "req-group", "lessonListId": "list-1", "type": "group",
            "classOrGroup": "5A-A", "subject": "Mathematics",
            "teacher": "Teacher B", "countPerWeek": 1})
        rules = rules_fixture()
        rules["teacherRules"]["Teacher A"]["maxLessonsPerClassPerDay"] = 2
        rules["teacherRules"]["Teacher B"] = {}
        rules["gradeSubjectRules"]["5"]["Mathematics"]["maxPerDay"] = 3
        job = compile_job(export, rules, "list-1", "version-1", mode="rearrange")
        placements = []
        class_slot = 0
        for lesson in job["occurrences"]:
            if lesson["groupName"]:
                slot = 1
            else:
                slot = class_slot
                class_slot = 2
            placements.append({"occurrenceId": lesson["id"], "slot": slot, "room": "-101-"})
        result = {"format": "rshr-draft-result", "version": 1,
                  "sourceFingerprint": job["sourceFingerprint"],
                  "lessonListId": job["lessonListId"],
                  "sourceVersionId": job["sourceVersionId"],
                  "mode": job["mode"], "reconciliations": job["reconciliations"],
                  "status": "complete", "placements": placements}
        self.assertTrue(any("Group gap" in error for error in validate_candidate(job, placements)))
        with self.assertRaisesRegex(PreviewInputError, "independent validation"):
            build_preview_export(export, rules, result, "Draft")

    def test_required_subject_room_is_checked_before_preview_export(self):
        export, rules, result = solved_fixture()
        export["rooms"].append({"id": "gym", "shortName": "Gym",
                                "capacity": 30, "multiClass": 1})
        rules["roomRules"]["Gym"] = {
            "capacity": 30, "multiClass": 1,
            "allowedSubjects": ["Mathematics"], "preferredSubjects": []}
        rules["subjectRoomRules"] = {"Mathematics": {"allowedRooms": ["Gym"]}}
        job = compile_job(export, rules, "list-1", "version-1", mode="rearrange")
        result["sourceFingerprint"] = job["sourceFingerprint"]
        result["mode"] = "rearrange"
        self.assertTrue(any("required-room" in error
                            for error in validate_candidate(job, result["placements"])))
        with self.assertRaisesRegex(PreviewInputError, "independent validation"):
            build_preview_export(export, rules, result, "Draft")

    def test_supplemental_lessons_do_not_become_unlinked_in_preview(self):
        export, rules, result = solved_fixture()
        extra_rules = copy.deepcopy(rules)
        extra_rules["supplementalRequirements"].append({
            "id": "extra-1", "type": "class", "classOrGroup": "5A",
            "subject": "Mathematics", "teacher": "Teacher A", "countPerWeek": 1})
        with self.assertRaises(PreviewInputError):
            build_preview_export(export, extra_rules, result, "Draft")

    def test_cli_writes_new_file_only_and_does_not_overwrite(self):
        export, rules, result = solved_fixture()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "source.json"
            rule_path = root / "rules.json"
            result_path = root / "result.json"
            output = root / "preview.json"
            source.write_text(json.dumps(export), encoding="utf-8")
            rule_path.write_text(json.dumps(rules), encoding="utf-8")
            result_path.write_text(json.dumps(result), encoding="utf-8")
            original_bytes = source.read_bytes()
            args = ["preview-export", "--export", str(source), "--rules", str(rule_path),
                    "--result", str(result_path), "--name", "Draft test", "--output", str(output)]

            self.assertEqual(main(args), 0)
            self.assertEqual(source.read_bytes(), original_bytes)
            self.assertEqual(len(json.loads(output.read_text(encoding="utf-8"))["scheduleVersions"]), 2)
            self.assertEqual(main(args), 2)


if __name__ == "__main__":
    unittest.main()
