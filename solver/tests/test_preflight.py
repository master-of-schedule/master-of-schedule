import copy
import json
import tempfile
import unittest
from pathlib import Path

from draft_solver.cli import main
from draft_solver.preflight import inspect_export, validate_rules


def export_fixture():
    return {
        "version": "3.11",
        "exportedAt": "2026-01-01T00:00:00Z",
        "teachers": [{"id": "teacher-1", "name": "Teacher A", "bans": {}, "subjects": []}],
        "rooms": [{"id": "room-1", "shortName": "-101-", "capacity": 30, "multiClass": 1}],
        "classes": [{"id": "class-1", "name": "5A", "studentCount": 20}],
        "groups": [],
        "lessonLists": [{"id": "list-1", "name": "Spring"}],
        "lessonRequirements": [{"id": "req-1", "lessonListId": "list-1",
                                "type": "class", "classOrGroup": "5A",
                                "subject": "Mathematics", "teacher": "Teacher A",
                                "countPerWeek": 2}],
        "scheduleVersions": [{"id": "version-1", "lessonListId": "list-1",
                              "name": "Template", "type": "template",
                              "schedule": {"5A": {"Пн": {"1": {"lessons": [
                                  {"id": "lesson-1", "requirementId": "req-1",
                                   "subject": "Mathematics", "teacher": "Teacher A",
                                   "room": "-101-"}]}}}}}],
    }


def rules_fixture():
    return {
        "format": "rshr-draft-rules",
        "version": 1,
        "teacherRules": {"Teacher A": {"maxLessonsPerClassPerDay": 1}},
        "roomRules": {"-101-": {"capacity": 30, "multiClass": 1,
                               "allowedSubjects": ["Mathematics"],
                               "preferredSubjects": []}},
        "gradeSubjectRules": {"5": {"Mathematics": {"latestPeriod": 6,
                                                   "maxPerDay": 2,
                                                   "minConsecutivePairs": 0}}},
        "exceptions": [],
        "supplementalRequirements": [],
    }


class PreflightTests(unittest.TestCase):
    def test_counts_requirements_instead_of_assuming_grid_is_complete(self):
        export = export_fixture()
        export["scheduleVersions"][0]["schedule"]["5A"]["Пн"]["2"] = {
            "lessons": [{"id": "extra-1", "requirementId": "temporary-1"}]}
        result = inspect_export(export, rules_fixture(), "list-1", "version-1")
        self.assertEqual(result["status"], "ready")
        self.assertEqual(result["stats"]["requiredOccurrences"], 2)
        self.assertEqual(result["stats"]["placedLinkedOccurrences"], 1)
        self.assertEqual(result["stats"]["missingOccurrences"], 1)
        self.assertEqual(result["stats"]["unlinkedPlacedLessons"], 1)
        self.assertTrue(any("outside the selected list" in warning
                            for warning in result["warnings"]))

    def test_unrelated_export_timestamp_does_not_change_fingerprint(self):
        export = export_fixture()
        first = inspect_export(export, rules_fixture(), "list-1", "version-1")
        changed = copy.deepcopy(export)
        changed["exportedAt"] = "2026-02-01T00:00:00Z"
        changed["scheduleVersions"].append({"id": "unrelated", "lessonListId": "other"})
        second = inspect_export(changed, rules_fixture(), "list-1", "version-1")
        self.assertEqual(first["sourceFingerprint"], second["sourceFingerprint"])

    def test_missing_reciprocal_group_link_blocks_solve(self):
        export = export_fixture()
        export["groups"] = [{"id": "group-1", "name": "5A (A)",
                             "className": "5A", "parallelGroup": "5A (B)"}]
        export["lessonRequirements"][0].update(type="group", classOrGroup="5A (A)")
        result = inspect_export(export, rules_fixture(), "list-1")
        self.assertEqual(result["status"], "blocked")
        self.assertEqual(result["stats"]["groupLinkIssues"], 1)

    def test_subject_room_rule_cannot_reference_room_outside_export(self):
        export = export_fixture()
        rules = rules_fixture()
        rules["roomRules"]["Gym"] = {
            "capacity": 30, "multiClass": 1,
            "allowedSubjects": ["Mathematics"], "preferredSubjects": []}
        rules["subjectRoomRules"] = {"Mathematics": {"allowedRooms": ["Gym"]}}
        result = inspect_export(export, rules, "list-1")
        self.assertEqual(result["status"], "blocked")
        self.assertTrue(any("absent from the export" in error for error in result["errors"]))

    def test_fixed_partner_lesson_in_teacher_ban_blocks_before_search(self):
        export = export_fixture()
        export["classes"][0]["isPartner"] = True
        export["lessonRequirements"][0]["countPerWeek"] = 1
        rules = rules_fixture()
        rules["teacherRules"]["Teacher A"]["bans"] = {"Пн": [1]}
        result = inspect_export(export, rules, "list-1", "version-1")
        self.assertEqual(result["status"], "blocked")
        self.assertEqual(result["stats"]["fixedPartnerTimeConflicts"], 1)
        self.assertTrue(any("teacher Teacher A's time ban" in error
                            for error in result["errors"]))

    def test_fixed_partner_lesson_respects_subject_day_and_period_limits(self):
        export = export_fixture()
        export["classes"][0]["isPartner"] = True
        export["lessonRequirements"][0]["countPerWeek"] = 1
        rules = rules_fixture()
        subject_rule = rules["gradeSubjectRules"]["5"]["Mathematics"]
        subject_rule["allowedDays"] = ["Вт"]
        day_result = inspect_export(export, rules, "list-1", "version-1")
        self.assertEqual(day_result["stats"]["fixedPartnerTimeConflicts"], 1)
        self.assertTrue(any("subject day limit" in error for error in day_result["errors"]))

        subject_rule["allowedDays"] = ["Пн"]
        export["scheduleVersions"][0]["schedule"]["5A"]["Пн"]["7"] = (
            export["scheduleVersions"][0]["schedule"]["5A"]["Пн"].pop("1"))
        period_result = inspect_export(export, rules, "list-1", "version-1")
        self.assertEqual(period_result["stats"]["fixedPartnerTimeConflicts"], 1)
        self.assertTrue(any("subject period limit" in error for error in period_result["errors"]))

    def test_missing_room_rule_blocks_instead_of_weakening_constraints(self):
        rules = rules_fixture()
        rules["roomRules"] = {}
        result = inspect_export(export_fixture(), rules, "list-1")
        self.assertEqual(result["status"], "blocked")
        self.assertEqual(result["stats"]["missingRoomRules"], 1)

    def test_active_own_class_needs_count_when_room_capacity_is_limited(self):
        export = export_fixture()
        export["classes"][0].pop("studentCount")
        result = inspect_export(export, rules_fixture(), "list-1", "version-1")
        self.assertEqual(result["status"], "blocked")
        self.assertEqual(result["stats"]["activeOwnClassesWithoutStudentCount"], 1)
        self.assertTrue(any("room capacities cannot be enforced" in error
                            for error in result["errors"]))

        export["classes"][0]["isPartner"] = True
        partner_result = inspect_export(export, rules_fixture(), "list-1", "version-1")
        self.assertEqual(partner_result["stats"]["activeOwnClassesWithoutStudentCount"], 0)
        self.assertEqual(partner_result["status"], "ready")

    def test_invalid_rule_limits_and_unversioned_rules_block(self):
        rules = rules_fixture()
        rules["version"] = 2
        self.assertTrue(validate_rules(rules))
        rules["version"] = 1
        rules["teacherRules"]["Teacher A"]["maxLessonsPerClassPerDay"] = True
        self.assertTrue(any("class-day" in error for error in validate_rules(rules)))
        rules = rules_fixture()
        rules["teacherSubjectGradeDayExclusive"] = [{"subject": "Work", "grades": ["5", "5"]}]
        self.assertTrue(any("subject-grade" in error for error in validate_rules(rules)))

    def test_duplicate_placed_lesson_id_blocks(self):
        export = export_fixture()
        export["scheduleVersions"][0]["schedule"]["5A"]["Пн"]["2"] = {
            "lessons": [{"id": "lesson-1", "requirementId": "req-1"}]}
        result = inspect_export(export, rules_fixture(), "list-1", "version-1")
        self.assertEqual(result["status"], "blocked")
        self.assertTrue(any("duplicate lesson IDs" in error for error in result["errors"]))

    def test_weekly_source_is_rejected(self):
        export = export_fixture()
        export["scheduleVersions"][0]["type"] = "weekly"
        result = inspect_export(export, rules_fixture(), "list-1", "version-1")
        self.assertEqual(result["status"], "blocked")

    def test_weekend_teacher_bans_do_not_block_five_day_grid(self):
        export = export_fixture()
        export["teachers"][0]["bans"] = {"Сб": [1]}
        result = inspect_export(export, rules_fixture(), "list-1")
        self.assertEqual(result["status"], "ready")

    def test_cli_writes_inspection_without_changing_inputs(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            export_path = root / "расписание.json"
            rules_path = root / "правила.json"
            output_path = root / "inspection.json"
            export_path.write_text(json.dumps(export_fixture(), ensure_ascii=False), encoding="utf-8")
            rules_path.write_text(json.dumps(rules_fixture(), ensure_ascii=False), encoding="utf-8")
            before = export_path.read_bytes()
            code = main(["inspect", "--export", str(export_path), "--rules", str(rules_path),
                         "--lesson-list-id", "list-1", "--version-id", "version-1",
                         "--output", str(output_path)])
            self.assertEqual(code, 0)
            self.assertEqual(export_path.read_bytes(), before)
            self.assertEqual(json.loads(output_path.read_text(encoding="utf-8"))["status"], "ready")

    def test_cli_solve_writes_separate_result_and_refuses_overwrite(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            export_path = root / "расписание.json"
            rules_path = root / "правила.json"
            output_path = root / "черновик.json"
            export_path.write_text(json.dumps(export_fixture(), ensure_ascii=False), encoding="utf-8")
            rules_path.write_text(json.dumps(rules_fixture(), ensure_ascii=False), encoding="utf-8")
            before = export_path.read_bytes()
            arguments = ["solve", "--export", str(export_path), "--rules", str(rules_path),
                         "--lesson-list-id", "list-1", "--max-seconds", "5",
                         "--output", str(output_path)]
            self.assertEqual(main(arguments), 0)
            self.assertEqual(export_path.read_bytes(), before)
            result = json.loads(output_path.read_text(encoding="utf-8"))
            self.assertEqual(result["status"], "complete")
            self.assertEqual(len(result["placements"]), 2)
            self.assertEqual(main(arguments), 2)


if __name__ == "__main__":
    unittest.main()
