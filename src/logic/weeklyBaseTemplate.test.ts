import { describe, expect, it } from 'vitest';
import type { Version } from '@/types';
import { selectWeeklyBaseTemplate } from './weeklyBaseTemplate';

const version = (id: string, type: Version['type'], lessonListId: string, extras: Partial<Version> = {}): Version => ({
  id, type, lessonListId, name: id, createdAt: new Date('2026-01-01'),
  schedule: {}, substitutions: [], ...extras,
});

describe('selectWeeklyBaseTemplate', () => {
  it('prefers the active template belonging to the weekly schedule list', () => {
    const weekly = version('week', 'weekly', 'spring', { baseTemplateId: 'old-spring' });
    const selected = selectWeeklyBaseTemplate(weekly, [
      version('autumn', 'template', 'autumn', { isActiveTemplate: true }),
      version('old-spring', 'template', 'spring'),
      version('new-spring', 'template', 'spring', { isActiveTemplate: true }),
    ]);

    expect(selected?.id).toBe('new-spring');
  });

  it('uses the saved template when another list has the active template', () => {
    const weekly = version('week', 'weekly', 'spring', { baseTemplateId: 'saved-spring' });
    const selected = selectWeeklyBaseTemplate(weekly, [
      version('active-autumn', 'template', 'autumn', { isActiveTemplate: true }),
      version('saved-spring', 'template', 'spring'),
    ]);

    expect(selected?.id).toBe('saved-spring');
  });

  it('does not compare a weekly schedule with a template from another list', () => {
    const weekly = version('week', 'weekly', 'spring', { baseTemplateId: 'autumn' });
    expect(selectWeeklyBaseTemplate(weekly, [
      version('autumn', 'template', 'autumn', { isActiveTemplate: true }),
    ])).toBeUndefined();
  });
});
