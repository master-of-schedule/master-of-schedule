import unittest

from draft_solver.preflight import validate_rules
from draft_solver.job import JobInputError, compile_job
from draft_solver.solver import _room_candidates, solve_job
from draft_solver.validate import validate_candidate
from test_group_gaps import job_fixture, lesson, placed
from test_preflight import export_fixture, rules_fixture


def physical_education_job():
    job = job_fixture([lesson("pe", "5A", 0, "Teacher A", subject="Physical Education")])
    job["rooms"].append({"shortName": "Gym"})
    job["rules"]["roomRules"]["Gym"] = {
        "capacity": 30, "multiClass": 1,
        "allowedSubjects": ["Physical Education"], "preferredSubjects": []}
    job["rules"]["subjectRoomRules"] = {
        "Physical Education": {"allowedRooms": ["Gym"]}}
    return job


class SubjectRoomRuleTests(unittest.TestCase):
    def test_solver_and_validator_reject_ordinary_room_for_own_class(self):
        job = physical_education_job()
        job["occurrences"][0]["fixed"] = False
        self.assertEqual(_room_candidates(job, job["occurrences"][0]), ["Gym"])
        self.assertTrue(any("required-room" in error
                            for error in validate_candidate(job, placed(job))))
        result = solve_job(job, max_seconds=2)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["placements"][0]["room"], "Gym")
        self.assertEqual(validate_candidate(job, result["placements"]), [])

    def test_existing_partner_lesson_keeps_its_room(self):
        job = physical_education_job()
        job["classes"][0]["isPartner"] = True
        self.assertEqual(validate_candidate(job, placed(job)), [])
        result = solve_job(job, max_seconds=2)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["placements"][0]["room"], "-101-")

    def test_unknown_or_empty_required_room_is_rejected(self):
        job = physical_education_job()
        job["rules"].update(format="rshr-draft-rules", version=1,
                            supplementalRequirements=[])
        self.assertEqual(validate_rules(job["rules"]), [])
        job["rules"]["subjectRoomRules"]["Physical Education"]["allowedRooms"] = []
        self.assertTrue(any("subject room" in error for error in validate_rules(job["rules"])))
        job["rules"]["subjectRoomRules"]["Physical Education"]["allowedRooms"] = ["Unknown"]
        self.assertTrue(any("subject room" in error for error in validate_rules(job["rules"])))
        job["rules"]["subjectRoomRules"]["Physical Education"]["allowedRooms"] = ["Gym"]
        job["rules"]["roomRules"]["Gym"]["allowedSubjects"] = ["Mathematics"]
        self.assertTrue(any("conflicts" in error for error in validate_rules(job["rules"])))

    def test_preserve_mode_reports_incompatible_source_room(self):
        export = export_fixture()
        export["rooms"].append({"id": "gym", "shortName": "Gym",
                                "capacity": 30, "multiClass": 1})
        rules = rules_fixture()
        rules["roomRules"]["Gym"] = {
            "capacity": 30, "multiClass": 1,
            "allowedSubjects": ["Mathematics"], "preferredSubjects": []}
        rules["subjectRoomRules"] = {"Mathematics": {"allowedRooms": ["Gym"]}}
        with self.assertRaisesRegex(JobInputError, "use rearrange mode"):
            compile_job(export, rules, "list-1", "version-1", mode="preserve")
        self.assertEqual(compile_job(export, rules, "list-1", "version-1",
                                     mode="rearrange")["mode"], "rearrange")


if __name__ == "__main__":
    unittest.main()
