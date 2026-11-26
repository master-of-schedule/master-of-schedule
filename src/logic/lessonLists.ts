import type { LessonList, LessonRequirement, Version, Schedule } from '@/types';

export const AUTUMN_LESSON_LIST_ID = 'lesson-list-autumn';
export const AUTUMN_LESSON_LIST: LessonList = { id: AUTUMN_LESSON_LIST_ID, name: 'Осень' };

export function requirementsForList(requirements: LessonRequirement[], listId?: string | null): LessonRequirement[] {
  return requirements.filter(req => (req.lessonListId ?? AUTUMN_LESSON_LIST_ID) === (listId ?? AUTUMN_LESSON_LIST_ID));
}

export function copyRequirementsForList(
  source: LessonRequirement[],
  listId: string,
  nextId: () => string,
): LessonRequirement[] {
  return source.map(req => ({
    ...req,
    id: nextId(),
    lessonListId: listId,
    originRequirementId: req.originRequirementId ?? req.id,
  }));
}

function identity(req: LessonRequirement): string {
  return [req.type, req.classOrGroup, req.className ?? '', req.subject, req.teacher, req.teacher2 ?? '', req.parallelGroup ?? '', req.compensationType ?? ''].join('\u001f');
}

export interface LessonListChanges {
  added: LessonRequirement[];
  removed: LessonRequirement[];
  changed: Array<{ before: LessonRequirement; after: LessonRequirement }>;
}

export function findLessonListChanges(before: LessonRequirement[], after: LessonRequirement[]): LessonListChanges {
  const oldByOrigin = new Map<string, LessonRequirement[]>();
  const newByOrigin = new Map<string, LessonRequirement[]>();
  for (const req of before) {
    const key = req.originRequirementId ?? req.id;
    oldByOrigin.set(key, [...(oldByOrigin.get(key) ?? []), req]);
  }
  for (const req of after) {
    const key = req.originRequirementId ?? req.id;
    newByOrigin.set(key, [...(newByOrigin.get(key) ?? []), req]);
  }
  const changes: LessonListChanges = { added: [], removed: [], changed: [] };
  for (const key of new Set([...oldByOrigin.keys(), ...newByOrigin.keys()])) {
    const old = oldByOrigin.get(key) ?? [];
    const current = newByOrigin.get(key) ?? [];
    if (old.length === 1 && current.length === 1) {
      if (identity(old[0]) !== identity(current[0]) || old[0].countPerWeek !== current[0].countPerWeek) {
        changes.changed.push({ before: old[0], after: current[0] });
      }
    } else {
      changes.removed.push(...old);
      changes.added.push(...current);
    }
  }
  return changes;
}

/** Remap copied template placements only when lineage and full identity agree. */
export function remapScheduleForLessonList(schedule: Schedule, source: LessonRequirement[], target: LessonRequirement[]): Schedule {
  const sourceById = new Map(source.map(req => [req.id, req]));
  const targetByOrigin = new Map<string, LessonRequirement[]>();
  for (const req of target) {
    const key = req.originRequirementId ?? req.id;
    targetByOrigin.set(key, [...(targetByOrigin.get(key) ?? []), req]);
  }
  const result = structuredClone(schedule);
  for (const classSchedule of Object.values(result)) {
    for (const daySchedule of Object.values(classSchedule)) {
      if (!daySchedule) continue;
      for (const slot of Object.values(daySchedule)) {
        if (!slot) continue;
        for (const lesson of slot.lessons) {
          const original = sourceById.get(lesson.requirementId);
          if (!original) continue;
          const candidates = (targetByOrigin.get(original.originRequirementId ?? original.id) ?? [])
            .filter(candidate => identity(candidate) === identity(original));
          if (candidates.length === 1) lesson.requirementId = candidates[0].id;
        }
      }
    }
  }
  return result;
}

/** Upgrade a single-list export without changing existing lesson or version IDs. */
export function migrateSingleLessonList(requirements: LessonRequirement[], versions: Version[]) {
  return {
    lessonLists: [{ ...AUTUMN_LESSON_LIST }],
    lessonRequirements: requirements.map(req => ({ ...req, lessonListId: AUTUMN_LESSON_LIST_ID })),
    scheduleVersions: versions.map(version => ({ ...version, lessonListId: AUTUMN_LESSON_LIST_ID,
      lessonListSnapshot: requirements.map(req => ({ ...req, lessonListId: AUTUMN_LESSON_LIST_ID })) })),
  };
}
