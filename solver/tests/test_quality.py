import unittest

from draft_solver.preflight import DAYS
from draft_solver.quality import polish_teacher_gaps
from draft_solver.validate import validate_candidate


def quality_fixture():
    def occurrence(oid, class_name, teacher, old_slot):
        return {"id": oid, "requirementId": oid, "className": class_name,
                "groupName": None, "subject": "Mathematics", "teacher": teacher,
                "teacher2": None, "allowedDays": list(DAYS), "oldSlot": old_slot,
                "oldRoom": "-101-", "fixed": False}

    job = {"mode": "rearrange", "occurrences": [
        occurrence("a", "5A", "Teacher A", 1),
        occurrence("b", "5A", "Teacher B", 0),
        occurrence("c", "5B", "Teacher A", 2),
    ], "teachers": [{"name": "Teacher A", "bans": {}},
                    {"name": "Teacher B", "bans": {}}],
           "classes": [{"name": "5A", "studentCount": 20},
                       {"name": "5B", "studentCount": 20}],
           "groups": [], "rules": {"roomRules": {"-101-": {
               "capacity": 30, "multiClass": 1, "allowedSubjects": [],
               "preferredSubjects": [], "manualOnly": False}},
               "teacherRules": {}, "gradeSubjectRules": {}, "exceptions": []}}
    candidate = [{"occurrenceId": "a", "slot": 0, "room": "-101-"},
                 {"occurrenceId": "b", "slot": 1, "room": "-101-"},
                 {"occurrenceId": "c", "slot": 2, "room": "-101-"}]
    return job, candidate


class TeacherGapQualityTests(unittest.TestCase):
    def test_swaps_two_lessons_to_recover_source_teacher_gaps(self):
        job, candidate = quality_fixture()
        self.assertEqual(validate_candidate(job, candidate), [])

        polished, metrics = polish_teacher_gaps(job, candidate, max_seconds=2)

        self.assertEqual(metrics["teacherGapsSource"], 0)
        self.assertEqual((metrics["teacherGapsBefore"], metrics["teacherGapsAfter"]), (1, 0))
        self.assertEqual((metrics["movesBefore"], metrics["movesAfter"]), (2, 0))
        self.assertEqual(metrics["swaps"], 1)
        self.assertEqual(validate_candidate(job, polished), [])
        self.assertEqual(candidate[0]["slot"], 0)  # Caller retains its original result.

    def test_incomplete_source_does_not_claim_a_comparable_gap_count(self):
        job, candidate = quality_fixture()
        job["occurrences"][0]["oldSlot"] = None

        polished, metrics = polish_teacher_gaps(job, candidate, max_seconds=2)

        self.assertIsNone(metrics["teacherGapsSource"])
        self.assertEqual(metrics["swaps"], 0)
        self.assertEqual(polished, candidate)

    def test_rejects_an_invalid_starting_timetable(self):
        job, candidate = quality_fixture()
        candidate[0]["slot"] = candidate[2]["slot"]

        with self.assertRaises(ValueError):
            polish_teacher_gaps(job, candidate)


if __name__ == "__main__":
    unittest.main()
