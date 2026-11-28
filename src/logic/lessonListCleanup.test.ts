import { describe, expect, it } from 'vitest';
import type { Day, LessonNumber, LessonRequirement, Schedule, ScheduledLesson } from '@/types';
import {
  findLessonListCleanupPlan,
  getLessonListCleanupSignature,
  shouldShowLessonListCleanupPrompt,
} from './lessonListCleanup';

const makeRequirement = (overrides: Partial<LessonRequirement> = {}): LessonRequirement => ({
  id: 'req-1',
  type: 'class',
  classOrGroup: '10а',
  subject: 'Математика',
  teacher: 'Иванова Т.С.',
  countPerWeek: 2,
  ...overrides,
});

const makeLesson = (overrides: Partial<ScheduledLesson> = {}): ScheduledLesson => ({
  id: 'lesson-1',
  requirementId: 'req-1',
  subject: 'Математика',
  teacher: 'Иванова Т.С.',
  room: '-101-',
  ...overrides,
});

function makeSchedule(lessons: ScheduledLesson[]): Schedule {
  return {
    '10а': {
      Пн: {
        1: { lessons: [lessons[0]].filter(Boolean) },
        2: { lessons: [lessons[1]].filter(Boolean) },
      },
      Вт: {
        1: { lessons: [lessons[2]].filter(Boolean) },
      },
    },
  };
}

describe('findLessonListCleanupPlan', () => {
  it('removes lessons that no longer exist in the lesson list', () => {
    const schedule = makeSchedule([makeLesson({ subject: 'Старый предмет' })]);

    const plan = findLessonListCleanupPlan(schedule, [makeRequirement()], []);

    expect(plan.removals).toHaveLength(1);
    expect(plan.removals[0]).toMatchObject({
      className: '10а',
      day: 'Пн',
      lessonNum: 1,
      lessonIndex: 0,
      reason: 'missing',
    });
    expect(plan.missingCount).toBe(1);
  });

  it('removes extra scheduled lessons after countPerWeek decreases', () => {
    const schedule = makeSchedule([
      makeLesson({ id: 'lesson-1' }),
      makeLesson({ id: 'lesson-2' }),
      makeLesson({ id: 'lesson-3' }),
    ]);

    const plan = findLessonListCleanupPlan(schedule, [makeRequirement({ countPerWeek: 2 })], []);

    expect(plan.removals).toHaveLength(1);
    expect(plan.removals[0]).toMatchObject({
      day: 'Вт',
      lessonNum: 1,
      reason: 'excess',
    });
    expect(plan.excessCount).toBe(1);
  });

  it('keeps temporary lessons even when they are absent from the main lesson list', () => {
    const temp = makeRequirement({
      id: 'temp-1',
      subject: 'Проект',
      teacher: 'Петров П.П.',
      countPerWeek: 1,
      compensationType: 'budget',
    });
    const schedule = makeSchedule([
      makeLesson({
        id: 'temp-lesson',
        requirementId: 'temp-1',
        subject: 'Проект',
        teacher: 'Петров П.П.',
      }),
    ]);

    const plan = findLessonListCleanupPlan(schedule, [makeRequirement()], [temp]);

    expect(plan.removals).toHaveLength(0);
  });

  it('does not flag an extra lesson added via "+" even when it is tagged with the real requirement id', () => {
    // Regression: the "+" flow can end up tagging the extra lesson with the
    // matching real requirement's id instead of the temporary lesson's id
    // (the panel shows one merged row for both). The cleanup check must not
    // depend on that id being correct — it should allow up to
    // requirement.countPerWeek + temp.countPerWeek occurrences of the same
    // subject/teacher/class, regardless of which id each one carries.
    const requirement = makeRequirement({ countPerWeek: 3 });
    const temp = makeRequirement({ id: 'temp-1', countPerWeek: 1 });
    const schedule: Schedule = {
      '10а': {
        Пн: {
          1: { lessons: [makeLesson({ id: 'lesson-1' })] },
          2: { lessons: [makeLesson({ id: 'lesson-2' })] },
        },
        Вт: {
          1: { lessons: [makeLesson({ id: 'lesson-3' })] },
          2: { lessons: [makeLesson({ id: 'lesson-4' })] },
        },
      },
    };

    const plan = findLessonListCleanupPlan(schedule, [requirement], [temp]);

    expect(plan.removals).toHaveLength(0);
  });

  it('still flags an excess lesson beyond the combined real + temporary allowance', () => {
    const requirement = makeRequirement({ countPerWeek: 3 });
    const temp = makeRequirement({ id: 'temp-1', countPerWeek: 1 });
    const schedule: Schedule = {
      '10а': {
        Пн: {
          1: { lessons: [makeLesson({ id: 'lesson-1' })] },
          2: { lessons: [makeLesson({ id: 'lesson-2' })] },
        },
        Вт: {
          1: { lessons: [makeLesson({ id: 'lesson-3' })] },
          2: { lessons: [makeLesson({ id: 'lesson-4' })] },
        },
        Ср: {
          1: { lessons: [makeLesson({ id: 'lesson-5' })] },
        },
      },
    };

    const plan = findLessonListCleanupPlan(schedule, [requirement], [temp]);

    expect(plan.removals).toHaveLength(1);
    expect(plan.removals[0]).toMatchObject({ lessonNum: 1, day: 'Ср', reason: 'excess' });
  });

  it('matches lessons by second teacher as part of the lesson identity', () => {
    const schedule = makeSchedule([
      makeLesson({
        teacher2: 'Сидорова С.С.',
      }),
    ]);

    const plan = findLessonListCleanupPlan(
      schedule,
      [makeRequirement({ teacher2: 'Петрова П.П.' })],
      []
    );

    expect(plan.removals).toHaveLength(1);
    expect(plan.removals[0].reason).toBe('missing');
  });

  it('matches a group lesson to its parent class and group', () => {
    const schedule = makeSchedule([makeLesson({ group: '10а (д)', requirementId: 'group-req' })]);
    const group = makeRequirement({
      id: 'group-req', type: 'group', classOrGroup: '10а (д)', className: '10а',
    });

    expect(findLessonListCleanupPlan(schedule, [group], []).removals).toHaveLength(0);
  });

  it('keeps a substitution that fulfills the original teacher requirement', () => {
    const schedule = makeSchedule([makeLesson({
      id: 'substitute-lesson',
      requirementId: 'substitute-teacher',
      teacher: 'Учитель Замена',
      originalTeacher: 'Иванова Т.С.',
      isSubstitution: true,
    })]);

    expect(findLessonListCleanupPlan(schedule, [makeRequirement()], []).removals).toHaveLength(0);
    expect(findLessonListCleanupPlan(schedule, [], []).removals).toMatchObject([
      { lesson: { id: 'substitute-lesson' }, reason: 'missing' },
    ]);
  });

  it('counts a substitute against the original lesson limit', () => {
    const schedule = makeSchedule([
      makeLesson({ id: 'original-1' }),
      makeLesson({ id: 'original-2' }),
      makeLesson({ id: 'substitute', teacher: 'Учитель Замена', originalTeacher: 'Иванова Т.С.', isSubstitution: true }),
    ]);
    const plan = findLessonListCleanupPlan(schedule, [makeRequirement({ countPerWeek: 2 })], []);

    expect(plan.removals).toMatchObject([{ lesson: { id: 'substitute' }, reason: 'excess' }]);
  });

  it('allows a separate temporary substitute lesson when the original requirement is absent', () => {
    const schedule = makeSchedule([makeLesson({
      teacher: 'Учитель Замена', originalTeacher: 'Иванова Т.С.', isSubstitution: true,
    })]);
    const temporary = makeRequirement({ id: 'temporary', teacher: 'Учитель Замена' });

    expect(findLessonListCleanupPlan(schedule, [], [temporary]).removals).toHaveLength(0);
  });

  it('shows only actionable mismatches across 700 requirements and 50 classes', () => {
    const requirements: LessonRequirement[] = [];
    const schedule: Schedule = {};
    for (let index = 0; index < 700; index++) {
      const className = `Класс ${Math.floor(index / 14) + 1}`;
      const day: Day = index % 14 < 7 ? 'Пн' : 'Вт';
      const lessonNum = (index % 7 + 1) as LessonNumber;
      const req = makeRequirement({
        id: `req-${index}`, classOrGroup: className,
        subject: `Предмет ${index}`, teacher: `Учитель ${index}`, countPerWeek: 1,
      });
      requirements.push(req);
      schedule[className] ??= {};
      schedule[className][day] ??= {};
      schedule[className][day]![lessonNum] = {
        lessons: [makeLesson({
          id: `lesson-${index}`, requirementId: req.id,
          subject: req.subject, teacher: req.teacher,
        })],
      };
    }
    schedule['Класс 1'].Пн![8] = {
      lessons: [makeLesson({
        id: 'extra', requirementId: requirements[0].id,
        subject: requirements[0].subject, teacher: requirements[0].teacher,
      })],
    };

    const plan = findLessonListCleanupPlan(schedule, requirements.filter(req => req.id !== 'req-20'), []);

    expect(plan.removals.map(item => item.lesson.id)).toEqual(['extra', 'lesson-20']);
    expect(plan.missingCount).toBe(1);
    expect(plan.excessCount).toBe(1);
  });

  it('builds a stable signature for prompt dismissal', () => {
    const schedule = makeSchedule([makeLesson()]);
    const plan = findLessonListCleanupPlan(schedule, [], []);

    expect(getLessonListCleanupSignature(plan)).toBe('10а|Пн|1|0|lesson-1|missing');
  });

  it('dismisses the remaining candidates after a selective deletion', () => {
    const schedule = makeSchedule([
      makeLesson({ id: 'lesson-1', subject: 'Старый предмет' }),
      makeLesson({ id: 'lesson-2', subject: 'Другой старый предмет' }),
    ]);
    const initial = findLessonListCleanupPlan(schedule, [makeRequirement()], []);
    expect(initial.removals).toHaveLength(2);

    const afterDeletion = makeSchedule([makeLesson({ id: 'lesson-2', subject: 'Другой старый предмет' })]);
    const remaining = findLessonListCleanupPlan(afterDeletion, [makeRequirement()], []);
    const dismissedSignature = getLessonListCleanupSignature(remaining);

    expect(remaining.removals).toHaveLength(1);
    expect(shouldShowLessonListCleanupPrompt(remaining, false, dismissedSignature, dismissedSignature)).toBe(false);
  });

});

describe('shouldShowLessonListCleanupPrompt', () => {
  const plan = {
    removals: [{
      className: '10а',
      day: 'Пн' as const,
      lessonNum: 1 as const,
      lessonIndex: 0,
      lesson: makeLesson(),
      reason: 'missing' as const,
    }],
    missingCount: 1,
    excessCount: 0,
  };

  it('shows reconciliation for enabled versions', () => {
    expect(shouldShowLessonListCleanupPrompt(plan, false, 'changed', null)).toBe(true);
  });

  it('does not open a deletion dialog when the list changed but no placed lessons need removal', () => {
    expect(shouldShowLessonListCleanupPrompt(
      { removals: [], missingCount: 0, excessCount: 0 }, false, '', null,
    )).toBe(false);
  });

  it('retains the original display rules for a future re-enable', () => {
    expect(shouldShowLessonListCleanupPrompt(plan, false, 'changed', null, true)).toBe(true);
    expect(shouldShowLessonListCleanupPrompt(plan, true, 'changed', null, true)).toBe(false);
    expect(shouldShowLessonListCleanupPrompt(plan, false, 'changed', 'changed', true)).toBe(false);
  });
});
