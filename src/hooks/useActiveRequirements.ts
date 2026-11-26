import { useMemo } from 'react';
import { useDataStore, useScheduleStore } from '@/stores';
import { requirementsForList } from '@/logic/lessonLists';

export function useActiveRequirements() {
  const requirements = useDataStore(state => state.lessonRequirements);
  const lessonListId = useScheduleStore(state => state.lessonListId);
  return useMemo(() => requirementsForList(requirements, lessonListId), [requirements, lessonListId]);
}
