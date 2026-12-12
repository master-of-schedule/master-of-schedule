import { describe, expect, it } from 'vitest';
import { roomPickerStudentCount } from './roomPickerStudentCount';

describe('roomPickerStudentCount', () => {
  it('uses the same group capacity rule for a requirement and a moved lesson', () => {
    expect(roomPickerStudentCount(26, { type: 'group' })).toBeUndefined();
    expect(roomPickerStudentCount(26, { group: '8A (1)' })).toBeUndefined();
  });

  it('passes the full count for a whole-class lesson', () => {
    expect(roomPickerStudentCount(26, { type: 'class' })).toBe(26);
    expect(roomPickerStudentCount(26, {})).toBe(26);
  });
});
