import type { Group } from '@/types';

/** Use the Groups table's exact spelling when an existing suffix is selected. */
export function resolveGroupRequirementName(
  className: string,
  suffix: string,
  groups: Group[],
): string | null {
  const index = suffix.trim();
  const matches = groups.filter(group => group.className === className && group.index === index);
  if (matches.length > 1) return null;
  return matches[0]?.name ?? `${className}${suffix}`.trim();
}
