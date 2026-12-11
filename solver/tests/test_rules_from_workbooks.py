import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook

from draft_solver.preflight import inspect_export
from draft_solver.cli import main
from draft_solver.rules_from_workbooks import WorkbookInputError, parse_bans, prepare_rules
from test_preflight import export_fixture


def write_books(root: Path):
    teachers = Workbook()
    sheet = teachers.active
    sheet.append([None, None, None, "Обязательно", None, "Обязательно"])
    sheet.append(["Имя", "Предметы", "Кабинет", "Запреты", "Уроков в день (max)",
                  "Уроков в одном классе в день (мах)", "Окон подряд (max)",
                  "Окон в день (max)"])
    sheet.append(["Teacher A", "Mathematics", "-101-", "Пн: 2-3; Ср: 1", 6, 2, 0, 0])
    teacher_path = root / "Учителя.xlsx"
    teachers.save(teacher_path)

    rooms = Workbook()
    sheet = rooms.active
    sheet.append(["Название", "Код", "Вместимость", "Мультикласс",
                  "Предмет (обязательно)", "Предмет (предпочтительно)"])
    sheet.append(["Example room", "-101-", 25, 1, None, "Mathematics"])
    room_path = root / "Кабинеты.xlsx"
    rooms.save(room_path)

    grades = Workbook()
    sheet = grades.active
    sheet.title = "5-6"
    sheet.append([None, None, "Обязательно", "Обязательно", None, "Обязательно"])
    sheet.append(["Предмет", "День", "Не позже (№ урока)",
                  "Количество в день (max)", "Количество в день (min)",
                  "Пар в неделю (min)"])
    sheet.append(["Mathematics", "Вт, Ср", 6, 2, 1, 0])
    grade_path = root / "Параллели.xlsx"
    grades.save(grade_path)
    return teacher_path, room_path, grade_path


class WorkbookRulesTests(unittest.TestCase):
    def test_strict_teacher_ban_parser(self):
        self.assertEqual(parse_bans("Пн: 1, 3-4; Сб: 2"),
                         {"Пн": [1, 3, 4], "Сб": [2]})
        with self.assertRaises(WorkbookInputError):
            parse_bans("Пн: 8-3")
        with self.assertRaises(WorkbookInputError):
            parse_bans("Пн: 9")

    def test_prepares_all_three_tables_and_reports_export_ban_difference(self):
        with tempfile.TemporaryDirectory() as temporary:
            paths = write_books(Path(temporary))
            export = export_fixture()
            prepared = prepare_rules(export, *paths)
            rules = prepared["rules"]
            self.assertEqual(rules["teacherRules"]["Teacher A"]["bans"]["Пн"], [2, 3])
            self.assertEqual(rules["teacherRules"]["Teacher A"]["maxGapsPerDay"], 0)
            self.assertEqual(rules["roomRules"]["-101-"]["capacity"], 25)
            self.assertEqual(rules["gradeSubjectRules"]["6"]["Mathematics"]["preferredDays"],
                             ["Вт", "Ср"])
            self.assertEqual(prepared["review"]["addedTeacherBanPeriods"], 3)
            self.assertEqual(prepared["review"]["removedTeacherBanPeriods"], 0)
            self.assertEqual(prepared["review"]["gradeSubjectsStillEmpty"], 0)
            self.assertEqual(prepared["review"]["unresolvedTeacherRoomPreferences"], [])
            inspection = inspect_export(export, rules, "list-1")
            self.assertEqual(inspection["status"], "ready")
            self.assertEqual(inspection["stats"]["teachersWithChangedBans"], 1)

    def test_explicit_no_subject_room_is_manual_only(self):
        with tempfile.TemporaryDirectory() as temporary:
            paths = write_books(Path(temporary))
            from openpyxl import load_workbook
            book = load_workbook(paths[1])
            book.active["E2"] = "нет"
            book.save(paths[1])
            prepared = prepare_rules(export_fixture(), *paths)
            self.assertTrue(prepared["rules"]["roomRules"]["-101-"]["manualOnly"])
            self.assertEqual(prepared["review"]["manualOnlyRooms"], ["-101-"])

    def test_policy_applies_known_subject_day_without_name_heuristics(self):
        with tempfile.TemporaryDirectory() as temporary:
            paths = write_books(Path(temporary))
            policy = {"subjectTimeRules": [{"subject": "Mathematics",
                       "allowedDays": ["Пн"], "preferredPeriods": [1]}],
                      "teacherSubjectGradeDayExclusive": [
                          {"subject": "Mathematics", "grades": ["5", "6"]}],
                      "subjectRoomRules": {
                          "Mathematics": {"allowedRooms": ["-101-"]}}}
            prepared = prepare_rules(export_fixture(), *paths, policy=policy)
            rule = prepared["rules"]["gradeSubjectRules"]["5"]["Mathematics"]
            self.assertEqual(rule["allowedDays"], ["Пн"])
            self.assertEqual(rule["preferredPeriods"], [1])
            self.assertEqual(prepared["rules"]["teacherSubjectGradeDayExclusive"],
                             [{"subject": "Mathematics", "grades": ["5", "6"]}])
            self.assertEqual(prepared["rules"]["subjectRoomRules"],
                             {"Mathematics": {"allowedRooms": ["-101-"]}})
            with self.assertRaises(WorkbookInputError):
                prepare_rules(export_fixture(), *paths, policy={"subjectTimeRules": [
                    {"subject": "Unknown", "allowedDays": ["Пн"]}]})

    def test_missing_teacher_is_not_silently_ignored(self):
        with tempfile.TemporaryDirectory() as temporary:
            paths = write_books(Path(temporary))
            export = export_fixture()
            export["teachers"].append({"id": "t2", "name": "Teacher B", "bans": {}})
            with self.assertRaisesRegex(WorkbookInputError, "omits"):
                prepare_rules(export, *paths)

    def test_free_text_teacher_room_preference_is_reported_not_guessed(self):
        with tempfile.TemporaryDirectory() as temporary:
            paths = write_books(Path(temporary))
            from openpyxl import load_workbook
            book = load_workbook(paths[0])
            book.active["C3"] = "101, 102 (Science)"
            book.save(paths[0])
            prepared = prepare_rules(export_fixture(), *paths)
            self.assertEqual(len(prepared["review"]["unresolvedTeacherRoomPreferences"]), 1)
            self.assertEqual(prepared["rules"]["teacherRules"]["Teacher A"][
                "preferredRoomText"], "101, 102 (Science)")

    def test_cli_writes_new_rule_and_review_files(self):
        import json

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            teachers, rooms, grades = write_books(root)
            source = root / "расписание.json"
            source.write_text(json.dumps(export_fixture(), ensure_ascii=False), encoding="utf-8")
            before = source.read_bytes()
            rule_output = root / "правила.json"
            review_output = root / "проверка.json"
            args = ["prepare-rules", "--export", str(source), "--teachers", str(teachers),
                    "--rooms", str(rooms), "--parallels", str(grades),
                    "--output", str(rule_output), "--review", str(review_output)]
            self.assertEqual(main(args), 0)
            self.assertEqual(source.read_bytes(), before)
            self.assertEqual(json.loads(rule_output.read_text(encoding="utf-8"))["format"],
                             "rshr-draft-rules")
            self.assertEqual(json.loads(review_output.read_text(encoding="utf-8"))[
                             "teacherCount"], 1)
            self.assertEqual(main(args), 2)


if __name__ == "__main__":
    unittest.main()
