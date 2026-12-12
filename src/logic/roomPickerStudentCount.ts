/** Use the same half-class estimate as the draft solver for a group. */
export function roomPickerStudentCount(
  classStudentCount: number | undefined,
  lesson: { type?: string; group?: string } | null | undefined,
): number | undefined {
  return lesson?.type === 'group' || lesson?.group
    ? classStudentCount == null ? undefined : Math.ceil(classStudentCount / 2)
    : classStudentCount;
}

/** Count the students represented by one class's lessons in a room and slot. */
export function classRoomStudentCount(
  classStudentCount: number | undefined,
  lessons: readonly { group?: string }[],
): number {
  if (classStudentCount == null || lessons.length === 0) return 0;
  if (lessons.some(lesson => !lesson.group)) return classStudentCount;
  const distinctGroups = new Set(lessons.map(lesson => lesson.group));
  return Math.min(classStudentCount, distinctGroups.size * Math.ceil(classStudentCount / 2));
}
