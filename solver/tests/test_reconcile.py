import unittest

from draft_solver.reconcile import exact_requirement_match


class ReconcileTests(unittest.TestCase):
    def setUp(self):
        self.groups = [{"name": "5A-A", "className": "5A", "index": "(A)",
                        "parallelGroup": "5A-B"},
                       {"name": "5A-B", "className": "5A", "index": "(B)",
                        "parallelGroup": "5A-A"}]
        self.requirement = {"id": "req-a", "type": "group", "classOrGroup": "5A-A",
                            "subject": "Science", "teacher": "Teacher A"}
        self.lesson = {"requirementId": "old-id", "group": "5A-A",
                       "subject": "Science", "teacher": "Teacher A"}

    def test_group_full_name_and_index_both_match_via_table(self):
        self.assertEqual(exact_requirement_match("5A", self.lesson,
                           [self.requirement], self.groups), "req-a")
        self.lesson["group"] = "(A)"
        self.assertEqual(exact_requirement_match("5A", self.lesson,
                           [self.requirement], self.groups), "req-a")

    def test_wrong_group_or_teacher_does_not_match(self):
        self.lesson["group"] = "5A-B"
        self.assertIsNone(exact_requirement_match("5A", self.lesson,
                          [self.requirement], self.groups))
        self.lesson["group"] = "5A-A"
        self.lesson["teacher"] = "Teacher B"
        self.assertIsNone(exact_requirement_match("5A", self.lesson,
                          [self.requirement], self.groups))

    def test_duplicate_requirement_key_is_ambiguous(self):
        duplicate = dict(self.requirement, id="req-b")
        self.assertIsNone(exact_requirement_match("5A", self.lesson,
                          [self.requirement, duplicate], self.groups))


if __name__ == "__main__":
    unittest.main()
