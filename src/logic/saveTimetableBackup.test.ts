import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToastContextValue } from '@/components/common/toastContext';
import { saveJsonFile } from '@/db/import-export';
import { useScheduleStore } from '@/stores/scheduleStore';
import { saveTimetableBackup } from './saveTimetableBackup';

vi.mock('@/db/import-export', () => ({ saveJsonFile: vi.fn(), exportToJson: vi.fn() }));

describe('saveTimetableBackup', () => {
  const showToast = vi.fn<ToastContextValue['showToast']>();

  beforeEach(() => {
    useScheduleStore.setState({ revision: 10, jsonIsDirty: true });
    showToast.mockClear();
    vi.mocked(saveJsonFile).mockReset();
  });

  it('keeps the warning until the user confirms the download', async () => {
    vi.mocked(saveJsonFile).mockResolvedValue('download-started');

    await saveTimetableBackup(showToast);

    expect(useScheduleStore.getState().jsonIsDirty).toBe(true);
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('.json'), 'info', 0, expect.objectContaining({
      label: 'Скачивание завершено', dismissOnClick: true,
    }));
    await showToast.mock.calls[0][3]?.onClick();
    expect(useScheduleStore.getState().jsonIsDirty).toBe(false);
    expect(showToast).toHaveBeenLastCalledWith('Файл сохранён', 'success');
  });

  it('does not clear newer changes when an older download is confirmed', async () => {
    vi.mocked(saveJsonFile).mockResolvedValue('download-started');
    await saveTimetableBackup(showToast);

    useScheduleStore.getState().markBackupDirty();
    await showToast.mock.calls[0][3]?.onClick();

    expect(useScheduleStore.getState().jsonIsDirty).toBe(true);
    expect(showToast).toHaveBeenLastCalledWith(expect.stringContaining('Есть новые правки'), 'info');
  });

  it('clears the warning after a confirmed write and shows no confirmation action', async () => {
    vi.mocked(saveJsonFile).mockResolvedValue('saved');
    await saveTimetableBackup(showToast);

    expect(useScheduleStore.getState().jsonIsDirty).toBe(false);
    expect(showToast).toHaveBeenCalledExactlyOnceWith('Файл сохранён', 'success');
  });

  it('keeps the warning after cancellation and shows no notification', async () => {
    vi.mocked(saveJsonFile).mockResolvedValue('cancelled');
    await saveTimetableBackup(showToast);

    expect(useScheduleStore.getState().jsonIsDirty).toBe(true);
    expect(showToast).not.toHaveBeenCalled();
  });
});
