import type { Version } from '@/types';
import { AUTUMN_LESSON_LIST_ID } from './lessonLists';

/** Pick a comparable template for a weekly schedule, including archived data. */
export function selectWeeklyBaseTemplate(weekly: Version, candidates: Version[]): Version | undefined {
  if (weekly.type !== 'weekly') return undefined;
  const listId = weekly.lessonListId ?? AUTUMN_LESSON_LIST_ID;
  const eligible = candidates.filter(candidate =>
    candidate.type === 'template' &&
    (candidate.lessonListId ?? AUTUMN_LESSON_LIST_ID) === listId
  );

  return eligible.find(candidate => candidate.isActiveTemplate)
    ?? eligible.find(candidate => candidate.id === weekly.baseTemplateId);
}
