import { describe, expect, it } from 'vitest';
import type { LessonRequirement, Schedule } from '@/types';
import { copyRequirementsForList, findLessonListChanges, remapScheduleForLessonList, requirementsForList } from './lessonLists';

const requirement = (overrides: Partial<LessonRequirement> = {}): LessonRequirement => ({
  id: 'old', lessonListId: 'fall', type: 'group', classOrGroup: '5а(1)', className: '5а',
  parallelGroup: '5а(2)', subject: 'Труд', teacher: 'Учитель А', teacher2: 'Учитель Б',
  countPerWeek: 2, compensationType: 'union', ...overrides,
});

const schedule = (): Schedule => ({
  '5а': { Пн: { 1: { lessons: [{ id: 'placed', requirementId: 'old', subject: 'Труд', teacher: 'Учитель А', room: '101', group: '5а(1)' }] } } },
});

describe('named lesson lists', () => {
  it('filters only the linked list and treats pre-migration requirements as autumn', () => {
    expect(requirementsForList([requirement(), requirement({ id: 'other', lessonListId: 'spring' })], 'fall').map(r => r.id)).toEqual(['old']);
    expect(requirementsForList([requirement({ lessonListId: undefined })], 'lesson-list-autumn')).toHaveLength(1);
  });

  it('copies all requirement fields with independent IDs and stable origin', () => {
    const source = requirement();
    const [copy] = copyRequirementsForList([source], 'spring', () => 'new');
    expect(copy).toEqual({ ...source, id: 'new', lessonListId: 'spring', originRequirementId: 'old' });
    copy.subject = 'Новый предмет';
    expect(source.subject).toBe('Труд');
  });

  it('remaps matching copied placements without mutating the source schedule', () => {
    const original = schedule();
    const target = copyRequirementsForList([requirement()], 'spring', () => 'new');
    const copied = remapScheduleForLessonList(original, [requirement()], target);
    expect(copied['5а'].Пн?.[1]?.lessons[0].requirementId).toBe('new');
    expect(original['5а'].Пн?.[1]?.lessons[0].requirementId).toBe('old');
  });

  it('leaves changed or ambiguous requirements for reconciliation', () => {
    const original = schedule();
    const source = [requirement()];
    const changed = copyRequirementsForList(source, 'spring', () => 'new');
    changed[0].teacher2 = 'Другой учитель';
    expect(remapScheduleForLessonList(original, source, changed)['5а'].Пн?.[1]?.lessons[0].requirementId).toBe('old');
    const duplicates = copyRequirementsForList([source[0], source[0]], 'spring', (() => { let n = 0; return () => `new-${++n}`; })());
    expect(remapScheduleForLessonList(original, source, duplicates)['5а'].Пн?.[1]?.lessons[0].requirementId).toBe('old');
  });

  it('identifies added, removed and changed requirements after switching lists', () => {
    const before = [requirement(), requirement({ id: 'removed', subject: 'Физика' })];
    const after = [
      ...copyRequirementsForList([before[0]], 'spring', () => 'copy').map(req => ({ ...req, countPerWeek: 3 })),
      requirement({ id: 'added', lessonListId: 'spring', subject: 'Химия' }),
    ];
    const changes = findLessonListChanges(before, after);
    expect(changes.changed).toHaveLength(1);
    expect(changes.changed[0].after.countPerWeek).toBe(3);
    expect(changes.removed.map(req => req.id)).toEqual(['removed']);
    expect(changes.added.map(req => req.id)).toEqual(['added']);
  });
});
