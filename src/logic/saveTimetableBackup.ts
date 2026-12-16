import type { ToastContextValue } from '@/components/common/toastContext';
import { exportToJson, saveJsonFile } from '@/db/import-export';
import { useScheduleStore } from '@/stores/scheduleStore';
import { formatTimetableJsonFilename } from '@/utils/dateFormat';
import { captureEditorBackup } from './editorBackup';

export async function saveTimetableBackup(showToast: ToastContextValue['showToast']): Promise<void> {
  const snapshot = useScheduleStore.getState();
  const filename = formatTimetableJsonFilename(new Date());
  const result = await saveJsonFile(() => exportToJson(captureEditorBackup(snapshot)), filename);
  if (result === 'cancelled') return;

  const acknowledgeSavedFile = () => {
    const current = useScheduleStore.getState();
    if (current.revision !== snapshot.revision) {
      showToast('Предыдущие изменения сохранены. Есть новые правки.', 'info');
      return;
    }
    current.markJsonSaved(snapshot.revision);
    showToast('Файл сохранён', 'success');
  };

  if (result === 'saved') {
    acknowledgeSavedFile();
    return;
  }
  showToast(`Подтвердите скачивание, когда браузер сохранит файл «${filename}».`, 'info', 0, {
    label: 'Скачивание завершено',
    onClick: acknowledgeSavedFile,
    dismissOnClick: true,
  });
}
