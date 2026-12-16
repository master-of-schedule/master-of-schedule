import copy
import json
import tempfile
import unittest
from pathlib import Path

from draft_solver.cli import main
from draft_solver.review_input import render_review_markdown, review_source
from test_preflight import export_fixture


class InputReviewTests(unittest.TestCase):
    def test_exact_reconciliation_and_count_differences(self):
        export = export_fixture()
        original = copy.deepcopy(export)
        schedule = export["scheduleVersions"][0]["schedule"]["5A"]["Пн"]
        schedule["1"]["lessons"][0]["requirementId"] = "obsolete"
        report = review_source(export, "list-1", "version-1")
        self.assertEqual(report["reconciledCount"], 1)
        self.assertEqual(report["missingCount"], 1)
        self.assertEqual(report["surplusCount"], 0)
        self.assertEqual(report["unmatchedCount"], 0)
        self.assertEqual(report["groupIssues"], [])
        self.assertEqual(original["scheduleVersions"][0]["schedule"]["5A"]["Пн"]["1"]
                         ["lessons"][0]["requirementId"], "req-1")

    def test_reports_group_missing_from_table(self):
        export = export_fixture()
        export["lessonRequirements"][0].update(type="group", classOrGroup="5A-A",
                                                parallelGroup="5A-B")
        report = review_source(export, "list-1", "version-1")
        self.assertEqual(len(report["groupIssues"]), 1)
        self.assertFalse(report["groupIssues"][0]["groupRecordPresent"])

    def test_same_subject_teacher_does_not_imply_cross_class_transfer(self):
        export = export_fixture()
        export["classes"].append({"id": "class-2", "name": "5B"})
        export["lessonRequirements"].append({"id": "req-2", "lessonListId": "list-1",
            "type": "class", "classOrGroup": "5B", "subject": "Mathematics",
            "teacher": "Teacher A", "countPerWeek": 1})
        schedule = export["scheduleVersions"][0]["schedule"]["5A"]["Пн"]
        for period in (2, 3):
            schedule[str(period)] = {"lessons": [{"id": f"lesson-{period}",
                "requirementId": "req-1", "subject": "Mathematics",
                "teacher": "Teacher A", "room": "-101-"}]}
        report = review_source(export, "list-1", "version-1")
        self.assertEqual(report["surplusCount"], 1)
        self.assertEqual(report["missingCount"], 1)
        self.assertNotIn("possibleTransfers", report)
        rendered = render_review_markdown(report, {"teacherBanChanges": [],
            "addedTeacherBanPeriods": 0, "removedTeacherBanPeriods": 0,
            "gradeSubjectsWithoutTableRules": 0, "gradeSubjectsStillEmpty": 0,
            "manualOnlyRooms": []})
        self.assertIn("Проверяемая сетка:", rendered)
        self.assertIn("Список занятий задаёт точное количество", rendered)
        self.assertNotIn("из 5A в 5B", rendered)

    def test_existing_but_cross_class_requirement_ids_are_reconciled_by_details(self):
        export = export_fixture()
        export["lessonRequirements"][0]["countPerWeek"] = 1
        export["classes"].append({"id": "class-2", "name": "5B"})
        export["lessonRequirements"].append({"id": "req-2", "lessonListId": "list-1",
            "type": "class", "classOrGroup": "5B", "subject": "Mathematics",
            "teacher": "Teacher A", "countPerWeek": 1})
        schedule = export["scheduleVersions"][0]["schedule"]
        schedule["5A"]["Пн"]["1"]["lessons"][0]["requirementId"] = "req-2"
        schedule["5B"] = {"Вт": {"1": {"lessons": [{"id": "lesson-2",
            "requirementId": "req-1", "subject": "Mathematics",
            "teacher": "Teacher A", "room": "-101-"}]}}}
        report = review_source(export, "list-1", "version-1")
        self.assertEqual(report["reconciledCount"], 2)
        self.assertEqual(report["invalidSelectedIdCount"], 2)
        self.assertEqual((report["missingCount"], report["surplusCount"],
                          report["unmatchedCount"]), (0, 0, 0))
        self.assertEqual({entry["requirementId"] for entry in report["reconciliations"]},
                         {"req-1", "req-2"})

    def test_reports_near_group_name_without_linking_it(self):
        export = export_fixture()
        export["groups"] = [{"id": "group-a", "name": "5A (A)",
                             "className": "5A", "parallelGroup": "5A (B)"},
                            {"id": "group-b", "name": "5A (B)",
                             "className": "5A", "parallelGroup": "5A (A)"}]
        export["lessonRequirements"][0].update(type="group", classOrGroup="5A(A)",
                                                parallelGroup="5A (B)")
        report = review_source(export, "list-1", "version-1")
        self.assertEqual(report["groupIssues"][0]["similarGroupNames"], ["5A (A)"])
        self.assertEqual(report["missingCount"], 2)

    def test_markdown_names_decisions_without_modifying_input(self):
        review = review_source(export_fixture(), "list-1", "version-1")
        rules = {"teacherBanChanges": [], "addedTeacherBanPeriods": 0,
                 "removedTeacherBanPeriods": 0, "gradeSubjectsWithoutTableRules": 0,
                 "gradeSubjectsStillEmpty": 0,
                 "manualOnlyRooms": []}
        text = render_review_markdown(review, rules)
        self.assertIn("Занятия без подтверждённой постановки", text)
        self.assertIn("Список занятий задаёт точное количество", text)
        self.assertNotIn("Исправить точные названия групп", text)

    def test_cli_writes_review_to_new_file(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.json"
            rule_review = root / "rules.json"
            output = root / "review.md"
            source.write_text(json.dumps(export_fixture()), encoding="utf-8")
            rule_review.write_text(json.dumps({"teacherBanChanges": [],
                "addedTeacherBanPeriods": 0, "removedTeacherBanPeriods": 0,
                "gradeSubjectsWithoutTableRules": 0, "gradeSubjectsStillEmpty": 0,
                "manualOnlyRooms": []}),
                encoding="utf-8")
            args = ["review-input", "--export", str(source), "--lesson-list-id", "list-1",
                    "--version-id", "version-1", "--rule-review", str(rule_review),
                    "--output", str(output)]
            self.assertEqual(main(args), 0)
            self.assertIn("разница 1", output.read_text(encoding="utf-8"))
            self.assertEqual(main(args), 2)


if __name__ == "__main__":
    unittest.main()
