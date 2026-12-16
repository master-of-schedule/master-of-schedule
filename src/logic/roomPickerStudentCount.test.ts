import { describe, expect, it } from 'vitest';
import { classRoomStudentCount, roomPickerStudentCount } from './roomPickerStudentCount';

describe('roomPickerStudentCount', () => {
  it('uses the same group capacity rule for a requirement and a moved lesson', () => {
    expect(roomPickerStudentCount(26, { type: 'group' })).toBe(13);
    expect(roomPickerStudentCount(26, { group: '8A (1)' })).toBe(13);
  });

  it('passes the full count for a whole-class lesson', () => {
    expect(roomPickerStudentCount(26, { type: 'class' })).toBe(26);
    expect(roomPickerStudentCount(26, {})).toBe(26);
  });

  it('counts each distinct group once and never exceeds the class size', () => {
    expect(classRoomStudentCount(29, [{ group: 'A' }])).toBe(15);
    expect(classRoomStudentCount(29, [{ group: 'A' }, { group: 'A' }])).toBe(15);
    expect(classRoomStudentCount(29, [{ group: 'A' }, { group: 'B' }])).toBe(29);
    expect(classRoomStudentCount(29, [{ group: 'A' }, {}])).toBe(29);
  });
});
