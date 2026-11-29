import type { Assignment, CurriculumPlan, DeptGroup, HomeroomAssignment, RNTeacher } from '../types';

export interface FullBackupState {
  curriculumPlan: CurriculumPlan;
  teachers: RNTeacher[];
  deptGroups: DeptGroup[];
  assignments: Assignment[];
  homeroomAssignments: HomeroomAssignment[];
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');
const hours = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function invalid(section: string): never {
  throw new Error(`Неверный формат файла: раздел «${section}» повреждён.`);
}

/** Parse and validate the complete РН backup before replacing local state. */
export function parseFullBackup(text: string): FullBackupState {
  let value: unknown;
  try { value = JSON.parse(text); } catch { invalid('JSON'); }
  if (!record(value) || value.version !== 1) invalid('Версия');

  const plan = value.curriculumPlan;
  if (!record(plan) || !strings(plan.classNames) || !Array.isArray(plan.grades)) invalid('Учебный план');
  for (const grade of plan.grades) {
    if (!record(grade) || !Number.isInteger(grade.grade) || !Array.isArray(grade.subjects)) invalid('Учебный план');
    for (const subject of grade.subjects) {
      if (!record(subject) || !string(subject.name) || typeof subject.shortName !== 'string' ||
          !record(subject.hoursPerClass) || !Object.values(subject.hoursPerClass).every(hours) ||
          typeof subject.groupSplit !== 'boolean' ||
          (subject.part !== undefined && subject.part !== 'mandatory' && subject.part !== 'optional')) invalid('Учебный план');
    }
    if (grade.expectedTotals !== undefined && (!record(grade.expectedTotals) ||
        !Object.values(grade.expectedTotals).every(hours))) invalid('Учебный план');
  }
  if (plan.groupCounts !== undefined && (!record(plan.groupCounts) ||
      !Object.values(plan.groupCounts).every(count => count === 1 || count === 2))) invalid('Учебный план');
  if (plan.groupNameOverrides !== undefined && (!record(plan.groupNameOverrides) ||
      !Object.values(plan.groupNameOverrides).every(overrides => record(overrides) &&
        Object.values(overrides).every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(string))))) invalid('Учебный план');

  const teachers = value.teachers ?? [];
  if (!Array.isArray(teachers) || !teachers.every(item => record(item) &&
      string(item.id) && string(item.name) && typeof item.initials === 'string' && strings(item.subjects))) invalid('Учителя');
  const legacyDepartments = value.departments;
  if (value.deptGroups === undefined && legacyDepartments !== undefined &&
      (!Array.isArray(legacyDepartments) || !legacyDepartments.every(item => record(item) &&
        string(item.id) && string(item.name) && strings(item.teacherIds) && strings(item.subjectFilter)))) invalid('Кафедры');
  const groups = value.deptGroups ?? (Array.isArray(legacyDepartments) ? legacyDepartments.map(department => ({
    id: department.id,
    name: department.name,
    tables: [{ id: `${department.id}-t1`, name: department.name,
      teacherIds: department.teacherIds, subjectFilter: department.subjectFilter }],
  })) : []);
  if (!Array.isArray(groups) || !groups.every(group => record(group) && string(group.id) &&
      string(group.name) && Array.isArray(group.tables) && group.tables.every((table: unknown) =>
        record(table) && string(table.id) && string(table.name) && strings(table.teacherIds) && strings(table.subjectFilter)))) invalid('Кафедры');
  const assignments = value.assignments ?? [];
  if (!Array.isArray(assignments) || !assignments.every(item => record(item) &&
      string(item.teacherId) && string(item.className) && string(item.subject) && hours(item.hoursPerWeek) &&
      (item.bothGroups === undefined || typeof item.bothGroups === 'boolean'))) invalid('Назначения');
  const homeroom = value.homeroomAssignments ?? [];
  if (!Array.isArray(homeroom) || !homeroom.every(item => record(item) &&
      string(item.teacherId) && string(item.className))) invalid('Классные руководители');

  return {
    curriculumPlan: {
      ...(plan as unknown as CurriculumPlan),
      grades: (plan.grades as CurriculumPlan['grades']).map(grade => ({
        ...grade,
        subjects: grade.subjects.map(subject => ({ ...subject, part: subject.part ?? 'mandatory' })),
      })),
    },
    teachers: teachers as RNTeacher[],
    deptGroups: groups as DeptGroup[],
    assignments: assignments as Assignment[],
    homeroomAssignments: homeroom as HomeroomAssignment[],
  };
}
