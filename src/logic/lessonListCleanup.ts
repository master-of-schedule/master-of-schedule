import type { Day, LessonNumber, LessonRef, LessonRequirement, Schedule, ScheduledLesson } from '@/types';
import { forEachSlot } from './traversal';
import { getRequirementIdentityKey, getScheduledLessonIdentityKey } from './lessonIdentity';

export interface LessonListCleanupRemoval extends LessonRef {
  lesson: ScheduledLesson;
  reason: 'missing' | 'excess';
}

export interface LessonListCleanupPlan {
  removals: LessonListCleanupRemoval[];
  missingCount: number;
  excessCount: number;
}

/** Reconcile placed lessons against the linked list in template and technical versions. */
export const LESSON_LIST_RECONCILIATION_ENABLED = true;

export function shouldShowLessonListCleanupPrompt(
  plan: LessonListCleanupPlan,
  isReadOnlyYear: boolean,
  signature: string,
  dismissedSignature: string | null,
  enabled = LESSON_LIST_RECONCILIATION_ENABLED
): boolean {
  return enabled
    && !isReadOnlyYear
    && plan.removals.length > 0
    && signature !== dismissedSignature;
}

function allowedLessonCount(countPerWeek: number): number {
  return Math.max(0, Math.ceil(countPerWeek));
}

export function findLessonListCleanupPlan(
  schedule: Schedule,
  requirements: LessonRequirement[],
  temporaryLessons: LessonRequirement[]
): LessonListCleanupPlan {
  const allowedCounts = new Map<string, number>();

  for (const requirement of [...requirements, ...temporaryLessons]) {
    const key = getRequirementIdentityKey(requirement);
    allowedCounts.set(key, (allowedCounts.get(key) ?? 0) + allowedLessonCount(requirement.countPerWeek));
  }

  const seenCounts = new Map<string, number>();
  const removals: LessonListCleanupRemoval[] = [];

  forEachSlot(schedule, (className, day, lessonNum, lessons) => {
    lessons.forEach((lesson, lessonIndex) => {
      const originalKey = lesson.isSubstitution && lesson.originalTeacher?.trim()
        ? getScheduledLessonIdentityKey(className, { ...lesson, teacher: lesson.originalTeacher })
        : null;
      // A substitute fills the original teacher's planned lesson. If that
      // requirement was removed, a separate temporary requirement may still
      // legitimately account for the substitute's own lesson.
      const key = originalKey && allowedCounts.has(originalKey)
        ? originalKey
        : getScheduledLessonIdentityKey(className, lesson);
      const allowed = allowedCounts.get(key) ?? 0;

      if (allowed === 0) {
        removals.push({
          className,
          day: day as Day,
          lessonNum: lessonNum as LessonNumber,
          lessonIndex,
          lesson,
          reason: 'missing',
        });
        return;
      }

      const seen = (seenCounts.get(key) ?? 0) + 1;
      seenCounts.set(key, seen);

      if (seen > allowed) {
        removals.push({
          className,
          day: day as Day,
          lessonNum: lessonNum as LessonNumber,
          lessonIndex,
          lesson,
          reason: 'excess',
        });
      }
    });
  });

  return {
    removals,
    missingCount: removals.filter(removal => removal.reason === 'missing').length,
    excessCount: removals.filter(removal => removal.reason === 'excess').length,
  };
}

export function getLessonListCleanupSignature(plan: LessonListCleanupPlan): string {
  return plan.removals
    .map(removal => [
      removal.className,
      removal.day,
      removal.lessonNum,
      removal.lessonIndex,
      removal.lesson.id,
      removal.reason,
    ].join('|'))
    .join('||');
}
