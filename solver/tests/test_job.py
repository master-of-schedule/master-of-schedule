import copy
import unittest

from draft_solver.job import JobInputError, compile_job
from draft_solver.preflight import inspect_export
from test_preflight import export_fixture, rules_fixture


class JobTests(unittest.TestCase):
    def test_expands_selected_requirement_not_occupied_cells(self):
        job = compile_job(export_fixture(), rules_fixture(), "list-1", "version-1")
        self.assertEqual(len(job["occurrences"]), 2)
        self.assertEqual([o["oldSlot"] for o in job["occurrences"]], [0, None])
        self.assertEqual([o["fixed"] for o in job["occurrences"]], [True, False])
        self.assertEqual([o["requirementId"] for o in job["occurrences"]], ["req-1", "req-1"])

    def test_unlinked_source_lesson_requires_explicit_supplement(self):
        export = export_fixture()
        export["scheduleVersions"][0]["schedule"]["5A"]["Пн"]["2"] = {
            "lessons": [{"id": "extra-1", "requirementId": "extra-req",
                         "subject": "Meeting", "teacher": "Teacher A", "room": "-101-"}]}
        with self.assertRaisesRegex(JobInputError, "unmatched lessons"):
            compile_job(export, rules_fixture(), "list-1", "version-1")
        rules = rules_fixture()
        rules["gradeSubjectRules"]["5"]["Meeting"] = {}
        rules["supplementalRequirements"] = [{"id": "extra-req", "type": "class",
            "classOrGroup": "5A", "subject": "Meeting", "teacher": "Teacher A",
            "countPerWeek": 1, "allowedDays": ["Пн"]}]
        job = compile_job(export, rules, "list-1", "version-1")
        extra = next(o for o in job["occurrences"] if o["requirementId"] == "extra-req")
        self.assertEqual(extra["allowedDays"], ["Пн"])
        self.assertTrue(extra["fixed"])

    def test_exact_stale_id_reconciles_only_when_requested(self):
        export = export_fixture()
        lesson = export["scheduleVersions"][0]["schedule"]["5A"]["Пн"]["1"]["lessons"][0]
        lesson["requirementId"] = "obsolete-id"
        inspection = inspect_export(export, rules_fixture(), "list-1", "version-1")
        self.assertEqual(inspection["stats"]["exactlyReconcilableLessons"], 1)
        with self.assertRaisesRegex(JobInputError, "unmatched lessons"):
            compile_job(export, rules_fixture(), "list-1", "version-1")
        job = compile_job(export, rules_fixture(), "list-1", "version-1",
                          reconcile_stale_ids=True)
        self.assertEqual(job["reconciliations"][0]["requirementId"], "req-1")
        self.assertEqual(job["occurrences"][0]["oldSlot"], 0)

    def test_existing_id_for_another_class_is_not_trusted(self):
        export = export_fixture()
        export["classes"].append({"id": "class-2", "name": "5B", "studentCount": 20})
        export["lessonRequirements"].append({"id": "req-2", "lessonListId": "list-1",
            "type": "class", "classOrGroup": "5B", "subject": "Mathematics",
            "teacher": "Teacher A", "countPerWeek": 1})
        lesson = export["scheduleVersions"][0]["schedule"]["5A"]["Пн"]["1"]["lessons"][0]
        lesson["requirementId"] = "req-2"
        inspection = inspect_export(export, rules_fixture(), "list-1", "version-1")
        self.assertEqual(inspection["stats"]["wronglyLinkedPlacedLessons"], 1)
        self.assertEqual(inspection["stats"]["exactlyReconcilableLessons"], 1)
        with self.assertRaisesRegex(JobInputError, "disagrees"):
            compile_job(export, rules_fixture(), "list-1", "version-1")
        job = compile_job(export, rules_fixture(), "list-1", "version-1",
                          reconcile_stale_ids=True)
        self.assertEqual(job["reconciliations"][0]["oldRequirementId"], "req-2")
        self.assertEqual(job["reconciliations"][0]["requirementId"], "req-1")
        self.assertEqual(job["occurrences"][0]["oldSlot"], 0)

    def test_ambiguous_stale_id_is_not_guessed(self):
        export = export_fixture()
        lesson = export["scheduleVersions"][0]["schedule"]["5A"]["Пн"]["1"]["lessons"][0]
        lesson["requirementId"] = "obsolete-id"
        duplicate = copy.deepcopy(export["lessonRequirements"][0])
        duplicate["id"] = "req-2"
        export["lessonRequirements"].append(duplicate)
        with self.assertRaisesRegex(JobInputError, "unmatched lessons"):
            compile_job(export, rules_fixture(), "list-1", "version-1",
                        reconcile_stale_ids=True)

    def test_rearrange_keeps_old_location_as_hint(self):
        job = compile_job(export_fixture(), rules_fixture(), "list-1", "version-1",
                          mode="rearrange")
        self.assertEqual(job["occurrences"][0]["oldSlot"], 0)
        self.assertFalse(job["occurrences"][0]["fixed"])

    def test_partner_placements_always_fixed_and_must_be_complete(self):
        export = export_fixture()
        export["classes"][0]["isPartner"] = True
        with self.assertRaisesRegex(JobInputError, "Partner-class"):
            compile_job(export, rules_fixture(), "list-1", "version-1")
        export["lessonRequirements"][0]["countPerWeek"] = 1
        job = compile_job(export, rules_fixture(), "list-1", "version-1", mode="rearrange")
        self.assertTrue(job["occurrences"][0]["fixed"])

    def test_wrong_requirement_details_are_rejected(self):
        export = export_fixture()
        export["scheduleVersions"][0]["schedule"]["5A"]["Пн"]["1"]["lessons"][0]["teacher"] = "Other"
        with self.assertRaisesRegex(JobInputError, "disagrees"):
            compile_job(export, rules_fixture(), "list-1", "version-1")

    def test_surplus_source_placements_are_rejected(self):
        export = export_fixture()
        export["scheduleVersions"][0]["schedule"]["5A"]["Пн"]["2"] = {
            "lessons": [{"id": "lesson-2", "requirementId": "req-1",
                         "subject": "Mathematics", "teacher": "Teacher A", "room": "-101-"}]}
        export["scheduleVersions"][0]["schedule"]["5A"]["Пн"]["3"] = {
            "lessons": [{"id": "lesson-3", "requirementId": "req-1",
                         "subject": "Mathematics", "teacher": "Teacher A", "room": "-101-"}]}
        with self.assertRaisesRegex(JobInputError, "surplus"):
            compile_job(export, rules_fixture(), "list-1", "version-1")

    def test_no_source_still_compiles_full_list(self):
        export = export_fixture()
        job = compile_job(export, rules_fixture(), "list-1")
        self.assertEqual(len(job["occurrences"]), 2)
        self.assertTrue(all(o["oldSlot"] is None for o in job["occurrences"]))


if __name__ == "__main__":
    unittest.main()
