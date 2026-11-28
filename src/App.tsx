/**
 * Root application component
 * Handles tab routing between start, editor, export, and settings views
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useUIStore, useDataStore, useScheduleStore } from '@/stores';
import { createVersion, updateVersionSchedule, updateVersionMetadata } from '@/db';
import { AppHeader } from '@/components/common/AppHeader';
import { StartPage } from '@/components/start/StartPage';
import { EditorPage } from '@/components/editor/EditorPage';
import { ExportPage } from '@/components/export/ExportPage';
import { DataPage } from '@/components/data/DataPage';
import { SettingsPage } from '@/components/settings/SettingsPage';
import { HelpPage } from '@/components/help/HelpPage';
import { Modal } from '@/components/common/Modal';
import { Button } from '@/components/common/Button';
import { useToast } from '@/components/common/toastContext';
import { checkForUpdate } from '@/logic/updateCheck';
import { openExternalUrl } from '@/logic/openExternalUrl';
import { hasBackupRelevantDataChange } from '@/logic/backupTracking';
import './styles/global.css';

export function App() {
  const activeTab = useUIStore((state) => state.activeTab);
  const loadData = useDataStore((state) => state.loadData);
  const isDirty = useScheduleStore((state) => state.isDirty);
  const { showToast } = useToast();

  const isDirtyRef = useRef(isDirty);
  useEffect(() => { isDirtyRef.current = isDirty; }, [isDirty]);

  // State for the Tauri "unsaved changes on close" dialog
  const [showCloseDialog, setShowCloseDialog] = useState(false);
  const [isSavingClose, setIsSavingClose] = useState(false);

  // Load initial data from IndexedDB
  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => useDataStore.subscribe((current, previous) => {
    if (hasBackupRelevantDataChange(previous, current)) useScheduleStore.getState().markBackupDirty();
  }), []);

  const checkRshrUpdate = useCallback(async (force = false) => {
    const result = await checkForUpdate({
      appId: 'rshr',
      currentVersion: import.meta.env.VITE_APP_VERSION,
      tagPrefix: 'v',
      storage: window.localStorage,
      fetcher: window.fetch.bind(window),
      force,
    });

    if (result.status === 'available' || (force && result.status === 'current' && result.version)) {
      showToast(
        `Доступна новая версия РШР ${result.version}`,
        'info',
        0,
        result.url ? {
          label: 'Открыть выпуск',
          onClick: () => openExternalUrl(result.url!),
        } : undefined
      );
      return;
    }

    if (force) {
      showToast(
        result.status === 'unavailable'
          ? 'Не удалось проверить обновления. Проверьте подключение к интернету.'
          : 'Установлена актуальная версия РШР',
        result.status === 'unavailable' ? 'warning' : 'success'
      );
    }
  }, [showToast]);

  useEffect(() => {
    void checkRshrUpdate();
  }, [checkRshrUpdate]);

  // Browser: warn before closing tab/window with unsaved changes
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = 'У вас есть несохранённые изменения. Вы уверены, что хотите покинуть страницу?';
        return e.returnValue;
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  // Tauri exe: the Rust backend intercepts CloseRequested and ExitRequested,
  // calls prevent_close()/prevent_exit(), then calls window.eval() to invoke
  // window.__tauriCloseRequested() directly — bypasses event routing issues.
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return;

    window.__tauriCloseRequested = () => {
      if (!isDirtyRef.current) {
        import('@tauri-apps/api/core').then(({ invoke }) => invoke('confirm_and_exit'));
      } else {
        setShowCloseDialog(true);
      }
    };

    return () => {
      delete window.__tauriCloseRequested;
    };
  }, []); // register once; uses ref for isDirty

  // Close without saving
  const handleCloseWithoutSaving = async () => {
    setShowCloseDialog(false);
    const { invoke } = await import('@tauri-apps/api/core');
    invoke('confirm_and_exit');
  };

  // Save, then close
  const handleSaveAndClose = async () => {
    setIsSavingClose(true);
    try {
      const s = useScheduleStore.getState();
      const revision = s.revision;
      const name = s.versionName || `Расписание ${new Date().toLocaleDateString('ru-RU')}`;
      if (s.versionId) {
        await updateVersionSchedule(
          s.versionId, s.schedule, undefined, s.temporaryLessons, s.lessonStatuses,
          s.acknowledgedConflictKeys, s.removedLessons, s.sickLeaves
        );
        await updateVersionMetadata(s.versionId, { name });
        s.markSaved(s.versionId, name, revision);
      } else {
        const version = await createVersion({
          name,
          type: s.versionType,
          lessonListId: s.lessonListId,
          schedule: s.schedule,
          temporaryLessons: s.temporaryLessons,
          lessonStatuses: s.lessonStatuses,
          removedLessons: s.removedLessons,
          sickLeaves: s.sickLeaves,
          acknowledgedConflictKeys: s.acknowledgedConflictKeys,
          mondayDate: s.mondayDate ?? undefined,
          daysPerWeek: s.versionDaysPerWeek ?? undefined,
        });
        s.markSaved(version.id, name, revision);
      }
    } catch (err) {
      console.error('Save error on close:', err);
      setIsSavingClose(false);
      return; // Don't close if save failed
    }
    setShowCloseDialog(false);
    const { invoke } = await import('@tauri-apps/api/core');
    invoke('confirm_and_exit');
  };

  // Render active tab
  const renderTab = () => {
    switch (activeTab) {
      case 'start':
        return <StartPage />;
      case 'editor':
        return <EditorPage />;
      case 'export':
        return <ExportPage />;
      case 'data':
        return <DataPage />;
      case 'settings':
        return <SettingsPage />;
      case 'help':
        return <HelpPage />;
      default:
        return <StartPage />;
    }
  };

  return (
    <div className="app">
      <AppHeader onCheckForUpdate={() => checkRshrUpdate(true)} />
      <main className="app-content">{renderTab()}</main>

      {/* Tauri: unsaved changes on window close */}
      <Modal
        isOpen={showCloseDialog}
        onClose={() => setShowCloseDialog(false)}
        title="Несохранённые изменения"
        size="small"
        footer={
          <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
            <Button variant="secondary" onClick={() => setShowCloseDialog(false)} disabled={isSavingClose}>
              Отмена
            </Button>
            <Button variant="danger" onClick={handleCloseWithoutSaving} disabled={isSavingClose}>
              Закрыть без сохранения
            </Button>
            <Button variant="primary" onClick={handleSaveAndClose} disabled={isSavingClose}>
              {isSavingClose ? 'Сохранение…' : 'Сохранить'}
            </Button>
          </div>
        }
      >
        <p>Есть несохранённые изменения. Что сделать перед закрытием?</p>
      </Modal>
    </div>
  );
}
