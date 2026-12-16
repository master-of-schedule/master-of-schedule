import { afterEach, describe, expect, it, vi } from 'vitest';

const tauri = vi.hoisted(() => ({
  save: vi.fn(),
  writeTextFile: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({ save: tauri.save }));
vi.mock('@tauri-apps/plugin-fs', () => ({ writeTextFile: tauri.writeTextFile }));

import { saveJsonFile, saveJsonStringToFolder } from './import-export';

const tauriWindow = window as Window & { __TAURI_INTERNALS__?: object };

describe('saveJsonFile', () => {
  afterEach(() => {
    delete tauriWindow.__TAURI_INTERNALS__;
    delete (window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker;
    vi.restoreAllMocks();
    tauri.save.mockReset();
    tauri.writeTextFile.mockReset();
  });

  it('reports a cancelled Tauri save instead of a false success', async () => {
    tauriWindow.__TAURI_INTERNALS__ = {};
    tauri.save.mockResolvedValue(null);

    await expect(saveJsonFile('{}', 'schedule.json')).resolves.toBe('cancelled');
    expect(tauri.writeTextFile).not.toHaveBeenCalled();
  });

  it('reports success only after Tauri writes the selected file', async () => {
    tauriWindow.__TAURI_INTERNALS__ = {};
    tauri.save.mockResolvedValue('/tmp/schedule.json');
    tauri.writeTextFile.mockResolvedValue(undefined);

    await expect(saveJsonFile('{"ok":true}', 'schedule.json')).resolves.toBe('saved');
    expect(tauri.writeTextFile).toHaveBeenCalledWith('/tmp/schedule.json', '{"ok":true}');
  });

  it('propagates a Tauri write failure after a file is selected', async () => {
    tauriWindow.__TAURI_INTERNALS__ = {};
    const failure = new Error('Access denied');
    tauri.save.mockResolvedValue('/tmp/schedule.json');
    tauri.writeTextFile.mockRejectedValue(failure);

    await expect(saveJsonFile('{}', 'schedule.json')).rejects.toBe(failure);
  });

  it('reports only that the browser download was started', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    await expect(saveJsonFile('{}', 'schedule.json')).resolves.toBe('download-started');
    expect(click).toHaveBeenCalledOnce();
  });

  it('opens the browser picker before generating data and reports success after close', async () => {
    const calls: string[] = [];
    const writable = {
      write: vi.fn(async () => { calls.push('write'); }),
      close: vi.fn(async () => { calls.push('close'); }),
      abort: vi.fn(),
    };
    const picker = vi.fn(async () => {
      calls.push('picker');
      return { createWritable: vi.fn(async () => writable) };
    });
    Object.defineProperty(window, 'showSaveFilePicker', { value: picker, configurable: true });

    await expect(saveJsonFile(async () => {
      calls.push('export');
      return '{"saved":true}';
    }, 'schedule.json')).resolves.toBe('saved');

    expect(calls).toEqual(['picker', 'export', 'write', 'close']);
    expect(writable.write).toHaveBeenCalledWith('{"saved":true}');
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: 'schedule.json' }));
  });

  it('does not generate data when the browser picker is cancelled', async () => {
    const picker = vi.fn(async () => { throw new DOMException('Cancelled', 'AbortError'); });
    Object.defineProperty(window, 'showSaveFilePicker', { value: picker, configurable: true });
    const generate = vi.fn(async () => '{}');

    await expect(saveJsonFile(generate, 'schedule.json')).resolves.toBe('cancelled');
    expect(generate).not.toHaveBeenCalled();
  });

  it('does not report success when the browser file write fails', async () => {
    const failure = new Error('Disk full');
    const writable = {
      write: vi.fn(async () => { throw failure; }),
      close: vi.fn(),
      abort: vi.fn(async () => undefined),
    };
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: vi.fn(async () => ({ createWritable: vi.fn(async () => writable) })),
      configurable: true,
    });

    await expect(saveJsonFile('{}', 'schedule.json')).rejects.toThrow('Disk full');
    expect(writable.close).not.toHaveBeenCalled();
    expect(writable.abort).toHaveBeenCalledOnce();
  });

  it('aborts a configured-folder JSON stream if committing the file fails', async () => {
    const failure = new Error('Access revoked');
    const stream = {
      write: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockRejectedValue(failure),
      abort: vi.fn().mockRejectedValue(new Error('Stream already errored')),
    };
    const folder = {
      getFileHandle: vi.fn().mockResolvedValue({ createWritable: vi.fn().mockResolvedValue(stream) }),
    } as unknown as FileSystemDirectoryHandle;

    await expect(saveJsonStringToFolder('{}', 'schedule.json', folder)).rejects.toBe(failure);
    expect(stream.abort).toHaveBeenCalledOnce();
  });
});
