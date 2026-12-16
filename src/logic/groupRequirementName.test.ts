import { describe, expect, it } from 'vitest';
import type { Group } from '@/types';
import { resolveGroupRequirementName } from './groupRequirementName';

const groups: Group[] = [
  { id: 'group-1', className: '6-е', name: '6-е (м)', index: '(м)' },
  { id: 'group-2', className: '6-е', name: '6-е (д)', index: '(д)' },
];

describe('resolveGroupRequirementName', () => {
  it('uses the exact existing name instead of joining class and suffix', () => {
    expect(resolveGroupRequirementName('6-е', '(м)', groups)).toBe('6-е (м)');
  });

  it('keeps an explicitly typed space for a new group', () => {
    expect(resolveGroupRequirementName('6-е', ' (н)', groups)).toBe('6-е (н)');
  });

  it('does not guess between two group records with the same class and suffix', () => {
    const conflicting = [...groups, { id: 'group-3', className: '6-е', name: '6-е(м)', index: '(м)' }];
    expect(resolveGroupRequirementName('6-е', '(м)', conflicting)).toBeNull();
  });
});
