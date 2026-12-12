/** Keep room capacity filtering consistent when placing or moving a group lesson. */
export function roomPickerStudentCount(
  classStudentCount: number | undefined,
  lesson: { type?: string; group?: string } | null | undefined,
): number | undefined {
  return lesson?.type === 'group' || lesson?.group ? undefined : classStudentCount;
}
