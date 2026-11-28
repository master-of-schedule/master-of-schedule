/**
 * Tests for useSaveAsModal hook
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSaveAsModal } from './useSaveAsModal';

vi.mock('@/db', () => ({
  duplicateVersion: vi.fn(),
}));

import { duplicateVersion } from '@/db';

const createMouseEvent = () => ({ stopPropagation: vi.fn() } as unknown as React.MouseEvent);

describe('useSaveAsModal', () => {
  const loadVersions = vi.fn().mockResolvedValue(undefined);
  const params = { settingsDaysPerWeek: 5, loadVersions };

  beforeEach(() => {
    vi.clearAllMocks();
    (duplicateVersion as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  });

  it('handleOpenSaveAs sets initial modal state', () => {
    const { result } = renderHook(() => useSaveAsModal(params));

    act(() => {
      result.current.handleOpenSaveAs('v-1', 'Шаблон 1', 'template', createMouseEvent());
    });

    expect(result.current.saveAsModalOpen).toBe(true);
    expect(result.current.saveAsName).toBe('Шаблон 1');
    expect(result.current.saveAsType).toBe('template');
    expect(result.current.saveAsDays).toBe(5);
  });

  it('handleSaveAs calls duplicateVersion and closes modal', async () => {
    const { result } = renderHook(() => useSaveAsModal(params));

    act(() => {
      result.current.handleOpenSaveAs('v-1', 'Техническое', 'technical', createMouseEvent());
    });

    await act(async () => {
      await result.current.handleSaveAs();
    });

    expect(duplicateVersion).toHaveBeenCalledWith('v-1', 'Техническое', 'technical', undefined, undefined, undefined, 'lesson-list-autumn');
    expect(result.current.saveAsModalOpen).toBe(false);
    expect(loadVersions).toHaveBeenCalledOnce();
  });

  it('passes the chosen lesson list when copying into a template', async () => {
    const { result } = renderHook(() => useSaveAsModal(params));
    act(() => {
      result.current.handleOpenSaveAs('v-1', 'Техническое', 'technical', createMouseEvent(), 'fall');
      result.current.setSaveAsType('template');
      result.current.setSaveAsLessonListId('spring');
    });
    await act(async () => { await result.current.handleSaveAs(); });
    expect(duplicateVersion).toHaveBeenCalledWith('v-1', 'Техническое', 'template', undefined, undefined, undefined, 'spring');
  });

  it('passes the chosen lesson list when copying into a technical schedule', async () => {
    const { result } = renderHook(() => useSaveAsModal(params));
    act(() => {
      result.current.handleOpenSaveAs('v-1', 'Осеннее техническое', 'technical', createMouseEvent(), 'fall');
      result.current.setSaveAsLessonListId('spring');
    });

    await act(async () => { await result.current.handleSaveAs(); });

    expect(duplicateVersion).toHaveBeenCalledWith('v-1', 'Осеннее техническое', 'technical',
      undefined, undefined, undefined, 'spring');
  });

  it('keeps weekly copies linked to their source list', async () => {
    const { result } = renderHook(() => useSaveAsModal(params));
    act(() => {
      result.current.handleOpenSaveAs('v-1', 'Осеннее техническое', 'technical', createMouseEvent(), 'fall');
      result.current.setSaveAsType('weekly');
      result.current.setSaveAsLessonListId('spring');
      result.current.setSaveAsMondayDate('2026-11-30');
    });

    await act(async () => { await result.current.handleSaveAs(); });

    expect(duplicateVersion).toHaveBeenCalledWith('v-1', 'Осеннее техническое', 'weekly',
      new Date('2026-11-30'), undefined, 5, undefined);
  });

  it('handleSaveAs does not call duplicateVersion when name is empty for non-weekly', async () => {
    const { result } = renderHook(() => useSaveAsModal(params));

    act(() => {
      result.current.handleOpenSaveAs('v-1', '', 'technical', createMouseEvent());
    });

    await act(async () => {
      await result.current.handleSaveAs();
    });

    expect(duplicateVersion).not.toHaveBeenCalled();
  });

  it('closeSaveAsModal resets state', () => {
    const { result } = renderHook(() => useSaveAsModal(params));

    act(() => {
      result.current.handleOpenSaveAs('v-1', 'Test', 'template', createMouseEvent());
    });
    expect(result.current.saveAsModalOpen).toBe(true);

    act(() => result.current.closeSaveAsModal());
    expect(result.current.saveAsModalOpen).toBe(false);
  });
});
