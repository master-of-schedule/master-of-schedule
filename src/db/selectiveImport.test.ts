import { describe, expect, it } from 'vitest';
import type { ExportData } from './import-export';
import { planSelectiveTransfer } from './selectiveImport';

const source = (): ExportData => ({
  version: '3.11', exportedAt: '2026-11-26T12:00:00Z',
  teachers: [{ id: 't1', name: 'Учитель А', subjects: ['Математика'], bans: {} }],
  rooms: [{ id: 'room1', fullName: 'Кабинет 1', shortName: '1' }],
  classes: [{ id: 'class1', name: '5а' }], groups: [],
  lessonLists: [{ id: 'list1', name: 'Осень' }],
  lessonRequirements: [{ id: 'req1', lessonListId: 'list1', type: 'class', classOrGroup: '5а', subject: 'Математика', teacher: 'Учитель А', countPerWeek: 1 }],
  scheduleVersions: [{ id: 'v1', lessonListId: 'list1', type: 'template', name: 'Шаблон', createdAt: new Date(), substitutions: [], schedule: {
    '5а': { Пн: { 1: { lessons: [{ id: 'placed', requirementId: 'req1', subject: 'Математика', teacher: 'Учитель А', room: '1' }] } } },
  } }],
});

describe('selective transfer', () => {
  it('imports copies without replacing existing IDs or names', () => {
    const current = { teachers: source().teachers, rooms: [], classes: [], groups: [], lessonLists: [{ id: 'local', name: 'Осень' }] };
    let n = 0;
    const plan = planSelectiveTransfer(source(), current, ['list1'], ['v1'], prefix => `${prefix}-${++n}`);
    expect(plan.lessonLists).toEqual([{ id: 'lesson-list-1', name: 'Осень (перенос 1)' }]);
    expect(plan.lessonRequirements[0].id).not.toBe('req1');
    expect(plan.versions[0].id).not.toBe('v1');
    expect(plan.versions[0].lessonListId).toBe(plan.lessonLists[0].id);
    expect(plan.versions[0].schedule['5а'].Пн?.[1]?.lessons[0].requirementId).toBe(plan.lessonRequirements[0].id);
    expect(plan.teachers).toHaveLength(0);
    expect(plan.rooms).toHaveLength(1);
  });

  it('imports the selected list without unselected versions and reports conflicting reference data', () => {
    const current = { teachers: [{ ...source().teachers[0], subjects: ['Физика'] }], rooms: [], classes: [], groups: [], lessonLists: [] };
    const plan = planSelectiveTransfer(source(), current, ['list1'], [], prefix => `${prefix}-new`);
    expect(plan.versions).toHaveLength(0);
    expect(plan.lessonRequirements).toHaveLength(1);
    expect(plan.conflicts).toContain('Учитель: Учитель А');
  });
});
