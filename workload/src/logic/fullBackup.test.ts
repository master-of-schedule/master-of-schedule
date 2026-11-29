import { describe, expect, it } from 'vitest';
import { parseFullBackup } from './fullBackup';

const valid = () => ({
  version: 1,
  curriculumPlan: { classNames: ['5а'], grades: [{ grade: 5, subjects: [
    { name: 'Математика', shortName: 'Мат', hoursPerClass: { '5а': 5 }, groupSplit: false },
  ] }] },
  teachers: [{ id: 't1', name: 'Учитель А', initials: 'УА', subjects: ['Математика'] }],
  deptGroups: [{ id: 'd1', name: 'Кафедра', tables: [{ id: 'dt1', name: 'Таблица', teacherIds: ['t1'], subjectFilter: [] }] }],
  assignments: [{ teacherId: 't1', className: '5а', subject: 'Математика', hoursPerWeek: 5 }],
  homeroomAssignments: [{ className: '5а', teacherId: 't1' }],
});

describe('parseFullBackup', () => {
  it('accepts a valid backup and fills the legacy subject part', () => {
    const parsed = parseFullBackup(JSON.stringify(valid()));
    expect(parsed.curriculumPlan.grades[0].subjects[0].part).toBe('mandatory');
    expect(parsed.assignments).toHaveLength(1);
  });

  it('keeps old department assignments when loading an earlier backup', () => {
    const legacy = { ...valid(), deptGroups: undefined,
      departments: [{ id: 'd1', name: 'Кафедра', teacherIds: ['t1'], subjectFilter: ['Математика'] }] };
    expect(parseFullBackup(JSON.stringify(legacy)).deptGroups[0].tables[0].teacherIds).toEqual(['t1']);
  });

  it.each([
    ['missing subject rows', () => { const data = valid(); (data.curriculumPlan.grades[0] as unknown as Record<string, unknown>).subjects = null; return data; }, 'Учебный план'],
    ['invalid hours', () => { const data = valid(); data.curriculumPlan.grades[0].subjects[0].hoursPerClass['5а'] = -1; return data; }, 'Учебный план'],
    ['invalid teachers', () => ({ ...valid(), teachers: { id: 't1' } }), 'Учителя'],
    ['invalid table', () => ({ ...valid(), deptGroups: [{ id: 'd1', name: 'Кафедра', tables: [null] }] }), 'Кафедры'],
    ['invalid assignment', () => ({ ...valid(), assignments: [{ teacherId: 't1', hoursPerWeek: 'five' }] }), 'Назначения'],
  ])('rejects %s before local data can be replaced', (_scenario, makeData, section) => {
    expect(() => parseFullBackup(JSON.stringify(makeData()))).toThrow(section);
  });
});
