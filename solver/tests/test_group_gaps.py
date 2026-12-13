import unittest

from draft_solver.group_gaps import find_group_gaps
from draft_solver.solver import solve_job
from draft_solver.validate import validate_candidate


def lesson(oid, class_name, slot, teacher, group=None, subject="Mathematics"):
    return {"id": oid, "requirementId": oid, "className": class_name,
            "groupName": group, "subject": subject, "teacher": teacher,
            "teacher2": None, "allowedDays": ["Пн", "Вт", "Ср", "Чт", "Пт"],
            "oldSlot": slot, "oldRoom": "-101-", "fixed": True}


def job_fixture(occurrences, groups=None, exclusive=None):
    class_names = {item["className"] for item in occurrences}
    teacher_names = {name for item in occurrences
                     for name in (item["teacher"], item["teacher2"]) if name}
    return {"mode": "preserve", "occurrences": occurrences,
            "classes": [{"name": name, "studentCount": 20} for name in class_names],
            "teachers": [{"name": name, "bans": {}} for name in teacher_names],
            "groups": groups or [], "rooms": [{"shortName": "-101-"}],
            "rules": {"roomRules": {"-101-": {"capacity": 30, "multiClass": 1,
                                             "allowedSubjects": [], "preferredSubjects": []}},
                      "teacherRules": {}, "gradeSubjectRules": {}, "exceptions": [],
                      "teacherSubjectGradeDayExclusive": exclusive or []}}


def placed(job):
    return [{"occurrenceId": item["id"], "slot": item["oldSlot"], "room": "-101-"}
            for item in job["occurrences"]]


class GroupGapTests(unittest.TestCase):
    def setUp(self):
        self.groups = [{"name": "5A-A", "className": "5A", "parallelGroup": "5A-B"},
                       {"name": "5A-B", "className": "5A", "parallelGroup": "5A-A"}]

    def test_single_group_between_whole_class_lessons_is_rejected(self):
        job = job_fixture([lesson("whole-1", "5A", 0, "Teacher A"),
                           lesson("group-a", "5A", 1, "Teacher B", "5A-A"),
                           lesson("whole-2", "5A", 2, "Teacher C")], self.groups)
        gaps = find_group_gaps(job, placed(job))
        self.assertEqual(gaps, [("5A", "5A-B", 1)])
        self.assertTrue(any("Group gap" in error for error in validate_candidate(job, placed(job))))
        self.assertEqual(solve_job(job, max_seconds=2)["status"], "infeasible")

    def test_parallel_pair_in_same_slot_has_no_group_gap(self):
        job = job_fixture([lesson("whole-1", "5A", 0, "Teacher A"),
                           lesson("group-a", "5A", 1, "Teacher B", "5A-A"),
                           lesson("group-b", "5A", 1, "Teacher C", "5A-B"),
                           lesson("whole-2", "5A", 2, "Teacher D")], self.groups)
        self.assertEqual(find_group_gaps(job, placed(job)), [])
        self.assertEqual(validate_candidate(job, placed(job)), [])
        self.assertEqual(solve_job(job, max_seconds=2)["status"], "complete")

    def test_single_eligible_room_enforces_seats_and_distinct_class_limits(self):
        job = job_fixture([lesson("five", "5A", 0, "Teacher A"),
                           lesson("six", "6A", 0, "Teacher B")])
        room = job["rules"]["roomRules"]["-101-"]
        room.update(capacity=40, multiClass=2)
        self.assertEqual(solve_job(job, max_seconds=2)["status"], "complete")
        room["capacity"] = 39
        self.assertEqual(solve_job(job, max_seconds=2)["status"], "infeasible")
        room.update(capacity=40, multiClass=1)
        self.assertEqual(solve_job(job, max_seconds=2)["status"], "infeasible")

    def test_solver_moves_single_group_out_of_window(self):
        job = job_fixture([lesson("whole-1", "5A", 0, "Teacher A"),
                           lesson("group-a", "5A", 1, "Teacher B", "5A-A"),
                           lesson("whole-2", "5A", 2, "Teacher C")], self.groups)
        for item in job["occurrences"]:
            item["fixed"] = False
        result = solve_job(job, max_seconds=5)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(find_group_gaps(job, result["placements"]), [])
        self.assertEqual(validate_candidate(job, result["placements"]), [])

    def test_consecutive_different_groups_leave_two_windows(self):
        job = job_fixture([lesson("whole-1", "5A", 0, "Teacher A"),
                           lesson("group-a", "5A", 1, "Teacher B", "5A-A"),
                           lesson("group-b", "5A", 2, "Teacher C", "5A-B"),
                           lesson("whole-2", "5A", 3, "Teacher D")], self.groups)
        self.assertEqual(set(find_group_gaps(job, placed(job))),
                         {("5A", "5A-B", 1), ("5A", "5A-A", 2)})
        self.assertEqual(solve_job(job, max_seconds=2)["status"], "infeasible")

    def test_fixed_partner_class_is_exempt_from_gap_rule(self):
        job = job_fixture([lesson("whole-1", "5A", 0, "Teacher A"),
                           lesson("group-a", "5A", 1, "Teacher B", "5A-A"),
                           lesson("whole-2", "5A", 2, "Teacher C")], self.groups)
        job["classes"][0]["isPartner"] = True
        self.assertEqual(find_group_gaps(job, placed(job)), [])
        self.assertEqual(validate_candidate(job, placed(job)), [])
        self.assertEqual(solve_job(job, max_seconds=2)["status"], "complete")

    def test_mixed_grade_labour_day_is_rejected_but_one_grade_is_allowed(self):
        rule = [{"subject": "Work", "grades": ["5", "6"]}]
        job = job_fixture([lesson("five", "5A", 0, "Teacher A", subject="Work"),
                           lesson("six", "6A", 1, "Teacher A", subject="Work")], exclusive=rule)
        self.assertTrue(any("subject-grade day mix" in error
                            for error in validate_candidate(job, placed(job))))
        self.assertEqual(solve_job(job, max_seconds=2)["status"], "infeasible")
        job["occurrences"][1]["className"] = "5B"
        next(cls for cls in job["classes"] if cls["name"] == "6A")["name"] = "5B"
        self.assertEqual(validate_candidate(job, placed(job)), [])
        self.assertEqual(solve_job(job, max_seconds=2)["status"], "complete")

    def test_grade_day_rule_also_applies_to_second_teacher(self):
        rule = [{"subject": "Work", "grades": ["5", "6"]}]
        job = job_fixture([lesson("five", "5A", 0, "Teacher A", subject="Work"),
                           lesson("six", "6A", 1, "Teacher B", subject="Work")], exclusive=rule)
        for item in job["occurrences"]:
            item["teacher2"] = "Teacher C"
        job["teachers"].append({"name": "Teacher C", "bans": {}})
        self.assertTrue(any("subject-grade day mix" in error
                            for error in validate_candidate(job, placed(job))))
        self.assertEqual(solve_job(job, max_seconds=2)["status"], "infeasible")


if __name__ == "__main__":
    unittest.main()
