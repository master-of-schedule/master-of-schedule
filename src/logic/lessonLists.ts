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

/** Match a copied requirement only when its lineage and full lesson identity agree. */
export function matchingRequirementInList(
  original: LessonRequirement,
  target: LessonRequirement[],
): LessonRequirement | undefined {
  const lineage = original.originRequirementId ?? original.id;
  const matches = target.filter(candidate =>
    (candidate.originRequirementId ?? candidate.id) === lineage && identity(candidate) === identity(original)
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/** Remap copied template placements only when lineage and full identity agree. */
export function remapScheduleForLessonList(schedule: Schedule, source: LessonRequirement[], target: LessonRequirement[]): Schedule {
  const sourceById = new Map(source.map(req => [req.id, req]));
  const result = structuredClone(schedule);
  for (const classSchedule of Object.values(result)) {
    for (const daySchedule of Object.values(classSchedule)) {
      if (!daySchedule) continue;
      for (const slot of Object.values(daySchedule)) {
        if (!slot) continue;
        for (const lesson of slot.lessons) {
          const original = sourceById.get(lesson.requirementId);
          if (!original) continue;
          const match = matchingRequirementInList(original, target);
          if (match) lesson.requirementId = match.id;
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
    scheduleVersions: versions.map(version => ({ ...version, lessonListId: AUTUMN_LESSON_LIST_ID })),
  };
}
