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

  it('preserves links between copied lists, lessons, and a weekly base template', () => {
    const imported = source();
    imported.lessonLists.push({ id: 'list2', name: 'Весна' });
    imported.lessonRequirements.push({
      ...imported.lessonRequirements[0], id: 'req2', lessonListId: 'list2', originRequirementId: 'req1',
    });
    imported.scheduleVersions.push({
      ...imported.scheduleVersions[0], id: 'v2', lessonListId: 'list2', name: 'Весенний шаблон',
      schedule: { '5а': { Пн: { 1: { lessons: [{
        id: 'placed-spring', requirementId: 'req2', subject: 'Математика', teacher: 'Учитель А', room: '1',
      }] } } } },
    });
    imported.scheduleVersions.push({
      ...imported.scheduleVersions[1], id: 'week', type: 'weekly', name: 'Неделя', baseTemplateId: 'v2',
    });
    let next = 0;
    const plan = planSelectiveTransfer(imported, {
      teachers: [], rooms: [], classes: [], groups: [], lessonLists: [],
    }, ['list1', 'list2'], ['v1', 'v2', 'week'], prefix => `${prefix}-${++next}`);

    const autumn = plan.lessonRequirements.find(req => req.lessonListId === plan.lessonLists[0].id)!;
    const spring = plan.lessonRequirements.find(req => req.lessonListId === plan.lessonLists[1].id)!;
    const springTemplate = plan.versions.find(version => version.name === 'Весенний шаблон')!;
    const weekly = plan.versions.find(version => version.name === 'Неделя')!;

    expect(spring.originRequirementId).toBe(autumn.id);
    expect(springTemplate.schedule['5а'].Пн?.[1]?.lessons[0].requirementId).toBe(spring.id);
    expect(weekly.baseTemplateId).toBe(springTemplate.id);
    expect(weekly.lessonListId).toBe(springTemplate.lessonListId);
    expect(plan.warnings).toEqual([]);
  });

  it('warns before transferring a weekly version without its source template', () => {
    const imported = source();
    imported.scheduleVersions.push({
      ...imported.scheduleVersions[0], id: 'week', type: 'weekly',
      name: 'Неделя', baseTemplateId: 'v1',
    });

    const plan = planSelectiveTransfer(imported, {
      teachers: [], rooms: [], classes: [], groups: [], lessonLists: [],
    }, ['list1'], ['week']);

    expect(plan.versions).toHaveLength(1);
    expect(plan.versions[0].baseTemplateId).toBeUndefined();
    expect(plan.warnings).toContain('Неделя: исходный шаблон не будет перенесён; сравнение изменений с шаблоном будет недоступно.');
  });
});
