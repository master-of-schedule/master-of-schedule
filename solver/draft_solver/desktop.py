"""Russian-language desktop workflow for the standalone solver."""

import os
import platform
import queue
import re
import sys
import threading
import time
import tkinter as tk
import traceback
from datetime import datetime, timezone
from importlib.metadata import PackageNotFoundError, version
from importlib.util import find_spec
from pathlib import Path
from tkinter import filedialog, messagebox, ttk
from tkinter.scrolledtext import ScrolledText

from .desktop_job import load_object, prepare_draft, run_draft, save_draft


TITLE = "РШР — составитель расписания"
MODES = (
    ("Дозаполнить — сохранить расставленные уроки", "preserve"),
    ("Составить с пустой сетки — оставить партнёрские уроки", "blank"),
    ("Пересчитать — разрешить перемещение уроков", "rearrange"),
)
PHASES = {
    "modelReady": "Условия расчёта подготовлены",
    "timeSearchStarted": "Подбираем время уроков",
    "roomSearchStarted": "Подбираем кабинеты",
    "bestValidated": "Черновик готов. Поиск улучшений продолжается",
    "polishStarted": "Уменьшаем окна учителей",
}
WINDOWS_RUNTIME_DLLS = ("msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll")
# Native libraries in the pinned OR-Tools Windows wheel.
ORTOOLS_DLLS = ("zlib1.dll", "bz2.dll", "abseil_dll.dll", "libutf8_validity.dll", "re2.dll",
                "libprotobuf.dll", "highs.dll", "libscip.dll", "ortools.dll")


def _probe_dll(path):
    import ctypes
    from _ctypes import FreeLibrary

    try:
        library = ctypes.WinDLL(str(path))
    except OSError as error:
        # The path is reported relative to the bundle below. Windows' error
        # text may contain the absolute path and user name.
        return f"load failed (WinError {getattr(error, 'winerror', error.errno)})"
    FreeLibrary(library._handle)
    return "loaded"


def _windows_dll_report(bundle, ortools, system32):
    libraries = ortools / ".libs"
    locations = [("ortools/.libs", libraries), ("application", bundle)]
    lines = [f"{label}: {'present' if folder.is_dir() else 'missing'}" for label, folder in locations]
    names = (*ORTOOLS_DLLS, *WINDOWS_RUNTIME_DLLS, f"python{sys.version_info.major}{sys.version_info.minor}.dll")
    for name in names:
        candidates = locations if name in ORTOOLS_DLLS else [*locations, ("System32", system32)]
        found = [f"{label}: {_probe_dll(folder / name)}" for label, folder in candidates
                 if (folder / name).is_file()]
        lines.append(f"{name} — {', '.join(found) if found else 'missing from checked locations'}")

    helpers = sorted((ortools / "sat" / "python").glob("cp_model_helper*.pyd"))
    if not helpers:
        lines.append("cp_model_helper — missing from ortools/sat/python")
    for helper in helpers:
        baseline = _probe_dll(helper)
        lines.append(f"{helper.name} — {baseline}")
        if baseline != "loaded" and libraries.is_dir():
            with os.add_dll_directory(libraries):
                lines.append(f"{helper.name} with ortools/.libs on the DLL search path — {_probe_dll(helper)}")
    return lines


def _failure_trace(stage, error):
    lines = [f"Failed step: {stage}", "Traceback (most recent call last):"]
    for frame in traceback.extract_tb(error.__traceback__):
        lines.append(f"  {Path(frame.filename).name}:{frame.lineno} in {frame.name}")
    if isinstance(error, ImportError) or getattr(error, "winerror", None) in (126, 127, 193, 1114):
        lines.append(f"{type(error).__name__}: {error}")
    else:
        lines.append(type(error).__name__)
    return lines


def _diagnostic_report(failure_trace):
    try:
        ortools_version = version("ortools")
    except PackageNotFoundError:
        ortools_version = "unknown"
    bundle = getattr(sys, "_MEIPASS", None)
    lines = ["RSHR Draft — diagnostics", datetime.now(timezone.utc).isoformat(timespec="seconds"),
             f"OS: {platform.platform()} ({platform.machine()})", f"Python: {platform.python_version()}",
             f"OR-Tools: {ortools_version}", f"Packaged: {'yes' if bundle else 'no'}"]
    if failure_trace:
        lines.extend(("", *failure_trace))
    if os.name == "nt":
        spec = find_spec("ortools")
        ortools = Path(spec.origin).parent if spec and spec.origin else Path(bundle or sys.prefix) / "ortools"
        application = Path(bundle) if bundle else Path(sys.executable).parent
        system32 = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
        lines.extend(("", "DLL inventory and load checks"))
        lines.extend(_windows_dll_report(application, ortools, system32))
    return "\n".join(lines) + "\n"


def _describe_issue(issue):
    examples = (
        (r"Export schema must be .*", "Откройте расписание в актуальной версии РШР и сохраните его заново."),
        (r"Rule snapshot must use .*", "Выберите подготовленный для составителя файл правил."),
        (r"(\d+) active own classes lack student counts.*", "Не указана численность классов: {}."),
        (r"Rule snapshot omits (\d+) exported rooms.*", "В правилах отсутствуют кабинеты из выгрузки: {}."),
        (r"Rule snapshot has no explicit entry for (\d+) grade-subject pairs.*",
         "В правилах не хватает сочетаний предмета и параллели: {}."),
        (r"Rule snapshot omits one or more exported teachers.*", "В правилах есть не все учителя из выгрузки."),
        (r"Rule snapshot changes time bans for (\d+) teachers.*", "Время недоступности отличается у {} учителей. При расчёте используются ограничения из файла правил."),
        (r"Source has (\d+) unmatched lessons.*", "Есть занятия без подходящей записи в выбранном списке: {}."),
        (r"(\d+) old links have one exact selected-list match.*",
         "Можно восстановить однозначные связи со списком занятий: {}."),
        (r"Source version has (\d+) lessons outside the selected list.*",
         "В сетке есть занятия со ссылками за пределами выбранного списка: {}."),
        (r"(\d+) source lessons point .* different lesson details.*",
         "Требуется проверить связь со списком у {} занятий."),
        (r"Placed lesson .* disagrees with its requirement.*", "Занятие в сетке не совпадает с записью в списке. Проверьте связи со списком занятий."),
        (r"Partner-class requirement .* has missing fixed lessons.*", "В выбранной версии отсутствуют обязательные занятия партнёрских классов."),
        (r"Requirement .* lacks a reciprocal Groups-table pair.*", "Проверьте взаимную связь параллельных групп в РШР."),
    )
    for pattern, description in examples:
        match = re.fullmatch(pattern, issue)
        if match:
            return description.format(*match.groups())
    return issue


class DraftWindow:
    def __init__(self, root: tk.Tk):
        self.root = root
        root.title(TITLE)
        root.minsize(720, 660)
        root.protocol("WM_DELETE_WINDOW", self._close)
        self.export_path = self.rules_path = None
        self.lists = []
        self.versions = []
        self.prepared = None
        self.run_path = None
        self.has_draft = False
        self.busy = None
        self.started_at = None
        self.failure_trace = []
        self.events = queue.Queue()
        self.cancel = threading.Event()

        self.export_name = tk.StringVar(value="Выберите выгрузку расписания")
        self.rules_name = tk.StringVar(value="Выберите подготовленный снимок правил")
        self.limit = tk.StringVar(value="60")
        self.reconcile = tk.BooleanVar(value=False)
        self.status = tk.StringVar(value="Выберите два файла, затем проверьте данные.")
        self.metrics = tk.StringVar()
        self.elapsed = tk.StringVar()

        panel = ttk.Frame(root, padding=(22, 16))
        panel.pack(fill="both", expand=True)
        panel.columnconfigure(1, weight=1)
        panel.rowconfigure(10, weight=1)
        ttk.Label(panel, text=TITLE, font=("TkDefaultFont", 17, "bold")).grid(
            row=0, column=0, columnspan=3, sticky="w", pady=(0, 14))
        self.export_button = self._file_row(panel, 1, "Расписание РШР", self.export_name, self._open_export)
        self.rules_button = self._file_row(panel, 2, "Правила", self.rules_name, self._open_rules)
        self.list_box = self._selection(panel, 3, "Список занятий")
        self.version_box = self._selection(panel, 4, "Исходная версия")
        self.mode_box = self._selection(panel, 5, "Режим")
        self.mode_box.configure(values=[label for label, _ in MODES])
        self.mode_box.current(0)
        self.list_box.bind("<<ComboboxSelected>>", self._select_list)
        self.version_box.bind("<<ComboboxSelected>>", self._invalidate)
        self.mode_box.bind("<<ComboboxSelected>>", self._invalidate)
        self.links_button = ttk.Checkbutton(panel, text="Восстановить однозначные связи со списком занятий",
                                            variable=self.reconcile, command=self._invalidate)
        self.links_button.grid(row=6, column=1, columnspan=2, sticky="w", pady=4)
        ttk.Label(panel, text="Время расчёта, мин").grid(row=7, column=0, sticky="w", padx=(0, 14), pady=4)
        self.limit_box = ttk.Entry(panel, textvariable=self.limit, width=8)
        self.limit_box.grid(row=7, column=1, sticky="w", pady=4)
        ttk.Separator(panel).grid(row=8, column=0, columnspan=3, sticky="ew", pady=(15, 11))
        ttk.Label(panel, text="Проверка данных", font=("TkDefaultFont", 10, "bold")).grid(
            row=9, column=0, columnspan=2, sticky="w", pady=(0, 5))
        self.diagnostic_button = ttk.Button(panel, text="Сохранить диагностику…", command=self._save_diagnostic)
        self.diagnostic_button.grid(row=9, column=2, sticky="e", pady=(0, 5))
        self.details = ScrolledText(panel, height=6, width=58, wrap="word", font="TkDefaultFont",
                                    background="white", relief="solid", borderwidth=1,
                                    padx=8, pady=6, state="disabled")
        self.details.grid(row=10, column=0, columnspan=3, sticky="nsew")
        ttk.Label(panel, textvariable=self.status, wraplength=660).grid(
            row=11, column=0, columnspan=2, sticky="w", pady=(12, 4))
        ttk.Label(panel, textvariable=self.elapsed).grid(row=11, column=2, sticky="e", pady=(12, 4))
        ttk.Label(panel, textvariable=self.metrics).grid(row=12, column=0, columnspan=3, sticky="w")
        actions = ttk.Frame(panel)
        actions.grid(row=13, column=0, columnspan=3, sticky="ew", pady=(13, 0))
        self.check_button = ttk.Button(actions, text="Проверить", command=self._check)
        self.solve_button = ttk.Button(actions, text="Составить расписание", command=self._solve)
        self.stop_button = ttk.Button(actions, text="Остановить", command=self._stop)
        self.save_button = ttk.Button(actions, text="Сохранить для РШР…", command=self._save)
        for button in (self.check_button, self.solve_button, self.stop_button):
            button.pack(side="left", padx=(0, 7))
        self.save_button.pack(side="right")
        self._controls()
        root.after(100, self._poll)

    def _file_row(self, panel, row, label, name, command):
        ttk.Label(panel, text=label).grid(row=row, column=0, sticky="w", padx=(0, 14), pady=4)
        ttk.Entry(panel, textvariable=name, state="readonly").grid(row=row, column=1, sticky="ew", pady=4)
        button = ttk.Button(panel, text="Выбрать…", command=command)
        button.grid(row=row, column=2, padx=(8, 0), pady=4, sticky="e")
        return button

    def _selection(self, panel, row, label):
        ttk.Label(panel, text=label).grid(row=row, column=0, sticky="w", padx=(0, 14), pady=4)
        box = ttk.Combobox(panel, state="readonly")
        box.grid(row=row, column=1, columnspan=2, sticky="ew", pady=4)
        return box

    def _set_details(self, text=""):
        self.details.configure(state="normal")
        self.details.delete("1.0", "end")
        self.details.insert("1.0", text)
        self.details.configure(state="disabled")

    def _invalidate(self, *_):
        self.prepared = self.run_path = self.started_at = None
        self.has_draft = False
        self.metrics.set("")
        self.elapsed.set("")
        self._set_details()
        self.status.set("Проверьте выбранные данные.")
        self._controls()

    def _open_export(self):
        filename = filedialog.askopenfilename(parent=self.root, title="Выгрузка РШР",
                                              filetypes=[("Файл JSON", "*.json")])
        if not filename:
            return
        try:
            data = load_object(Path(filename))
            lists = data["lessonLists"]
            versions = data["scheduleVersions"]
            if not isinstance(lists, list) or not isinstance(versions, list):
                raise ValueError
            list_choices = [(row["id"], row["name"]) for row in lists]
            version_choices = [(row["id"], row["name"], row["lessonListId"], row["type"]) for row in versions
                               if row.get("type") in ("template", "technical")]
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            messagebox.showerror("Расписание РШР", "Не удалось прочитать выгрузку. Откройте расписание в актуальной версии РШР и сохраните его заново.", parent=self.root)
            return
        self.export_path = Path(filename)
        self.lists = list_choices
        self.versions = version_choices
        self.export_name.set(self.export_path.name)
        self.list_box.configure(values=[f"{i}. {label}" for i, (_, label) in enumerate(self.lists, 1)])
        self.list_box.set("")
        if self.lists:
            self.list_box.current(0)
        self._select_list()

    def _open_rules(self):
        filename = filedialog.askopenfilename(parent=self.root, title="Подготовленный файл правил",
                                              filetypes=[("Файл JSON", "*.json")])
        if filename:
            self.rules_path = Path(filename)
            self.rules_name.set(self.rules_path.name)
            self._invalidate()

    def _select_list(self, *_):
        index = self.list_box.current()
        self.selected_versions = [row for row in self.versions
                                  if index >= 0 and row[2] == self.lists[index][0]]
        labels = {"template": "Шаблон", "technical": "Техническое"}
        self.version_box.configure(values=[f"{i}. {name} ({labels[kind]})"
                                         for i, (_, name, _, kind) in enumerate(self.selected_versions, 1)])
        self.version_box.set("")
        if self.selected_versions:
            self.version_box.current(0)
        self._invalidate()
        if not self.selected_versions:
            self.status.set("В выбранном списке занятий нужен шаблон или техническое расписание.")

    def _controls(self):
        unlocked = self.busy is None
        self.diagnostic_button.configure(state="normal" if unlocked else "disabled")
        for widget in (self.export_button, self.rules_button, self.links_button, self.limit_box):
            widget.configure(state="normal" if unlocked else "disabled")
        for widget in (self.list_box, self.version_box, self.mode_box):
            widget.configure(state="readonly" if unlocked else "disabled")
        can_check = unlocked and self.export_path and self.rules_path and self.version_box.current() >= 0
        self.check_button.configure(state="normal" if can_check else "disabled")
        self.solve_button.configure(state="normal" if unlocked and self.prepared else "disabled")
        self.stop_button.configure(state="normal" if self.busy == "solve" and not self.cancel.is_set() else "disabled")
        self.save_button.configure(state="normal" if self.has_draft else "disabled")

    def _launch(self, stage, work):
        self.busy = stage
        self._controls()

        def worker():
            try:
                self.events.put((stage, work()))
            except Exception as error:
                self.events.put(("error", (str(error), _failure_trace(stage, error))))

        threading.Thread(target=worker, daemon=False).start()

    def _check(self):
        self._invalidate()
        export_path, rules_path = self.export_path, self.rules_path
        list_id = self.lists[self.list_box.current()][0]
        version_id = self.selected_versions[self.version_box.current()][0]
        mode = MODES[self.mode_box.current()][1]
        reconcile = self.reconcile.get()
        self.status.set("Проверяем расписание и правила…")
        self._launch("check", lambda: prepare_draft(load_object(export_path), load_object(rules_path),
                                                  list_id, version_id, mode, reconcile))

    def _solve(self):
        try:
            seconds = int(self.limit.get()) * 60
            if seconds <= 0:
                raise ValueError
        except ValueError:
            messagebox.showerror("Время расчёта", "Введите целое положительное число минут.", parent=self.root)
            return
        folder = filedialog.askdirectory(parent=self.root, title="Куда записывать проверенный черновик")
        if not folder:
            return
        self.run_path = None
        self.has_draft = False
        self.metrics.set("")
        self.cancel.clear()
        self.started_at = time.monotonic()
        self.status.set("Подготавливаем расчёт…")
        prepared = self.prepared
        self._launch("solve", lambda: run_draft(prepared, Path(folder), seconds,
                                               lambda event: self.events.put(("progress", event)),
                                               self.cancel.is_set))

    def _stop(self):
        self.cancel.set()
        self.status.set("Останавливаем расчёт…")
        self._controls()

    def _save_diagnostic(self):
        path = filedialog.asksaveasfilename(parent=self.root, title="Сохранить диагностику",
                                           initialfile="rshr-diagnostics.txt", defaultextension=".txt",
                                           filetypes=[("Текстовый файл", "*.txt")])
        if not path:
            return
        try:
            Path(path).write_text(_diagnostic_report(self.failure_trace), encoding="utf-8-sig")
        except OSError as error:
            messagebox.showerror("Диагностика", f"Не удалось сохранить отчёт.\n\n{error}", parent=self.root)
        else:
            messagebox.showinfo("Диагностика", "Отчёт сохранён. Его можно отправить для разбора ошибки.",
                                parent=self.root)

    def _save(self):
        path = filedialog.asksaveasfilename(parent=self.root, title="Сохранить черновик для РШР",
                                            defaultextension=".json", initialdir=self.run_path,
                                            initialfile="Черновик для РШР.json",
                                            filetypes=[("Файл JSON", "*.json")], confirmoverwrite=False)
        if path:
            try:
                save_draft(self.prepared, self.run_path / "checkpoint" / "best.json", Path(path))
            except FileExistsError:
                messagebox.showerror("Сохранение", "Файл уже существует. Выберите новое имя.", parent=self.root)
            except (OSError, ValueError) as error:
                messagebox.showerror("Сохранение", f"Не удалось сохранить черновик.\n\n{error}", parent=self.root)
            else:
                messagebox.showinfo("Черновик сохранён",
                                    "Откройте этот JSON в отдельном сеансе РШР и выберите новый пробный черновик.",
                                    parent=self.root)

    def _progress(self, event):
        name = event["event"]
        if name == "runFolder":
            self.run_path = event["path"]
        if name in PHASES and not self.cancel.is_set():
            self.status.set(PHASES[name])
        if name == "bestValidated":
            self.has_draft = True
            quality = event["quality"]
            self.metrics.set(f"Занятий: {event['placementCount']}   •   Перестановок: {quality['timeMoves']}"
                             f"   •   Окон учителей: {quality['teacherGaps']}")
            self._controls()

    def _poll(self):
        if self.started_at is not None:
            minutes, seconds = divmod(int(time.monotonic() - self.started_at), 60)
            self.elapsed.set(f"{minutes:02}:{seconds:02}")
        while not self.events.empty():
            kind, value = self.events.get_nowait()
            if kind == "progress":
                self._progress(value)
                continue
            self.busy = self.started_at = None
            if kind == "check":
                self.prepared, report = value
                details = []
                if self.prepared is not None:
                    occurrences = self.prepared.job["occurrences"]
                    details.append(f"Занятий: {len(occurrences)}. Закреплено: {sum(item['fixed'] for item in occurrences)}.")
                details.extend(_describe_issue(issue) for issue in (*report.get("errors", []), *report.get("warnings", [])))
                self._set_details("\n".join(dict.fromkeys(details)))
                self.status.set("Можно начинать расчёт." if self.prepared else "Исправьте замечания и повторите проверку.")
            elif kind == "solve":
                if value["status"] == "complete":
                    self.status.set("Поиск остановлен. Проверенный черновик доступен." if self.cancel.is_set()
                                    else "Проверенный черновик готов к сохранению.")
                elif value["status"] == "infeasible":
                    self.status.set("С этими условиями и закреплёнными уроками расписание составить невозможно.")
                elif value["status"] == "cancelled":
                    self.status.set("Поиск остановлен до получения полного черновика.")
                else:
                    self.status.set("Поиск завершился, полный черновик пока не найден.")
            else:
                message, self.failure_trace = value
                self.status.set("Не удалось завершить действие.")
                self._set_details(f"{message}\n\nДля разбора ошибки нажмите «Сохранить диагностику…».")
            self._controls()
        self.root.after(100, self._poll)

    def _close(self):
        if self.busy == "solve":
            if messagebox.askyesno("Идёт расчёт", "Остановить поиск? Окно останется открытым для сохранения черновика.",
                                   parent=self.root):
                self._stop()
        elif self.busy is None:
            self.root.destroy()


def main(smoke_marker: Path | None = None):
    root = tk.Tk()
    DraftWindow(root)
    if smoke_marker is not None:
        def verify_window():
            try:
                if root.winfo_viewable():
                    smoke_marker.write_text("ready\n" + _diagnostic_report([]), encoding="utf-8")
            finally:
                root.destroy()

        root.after(100, verify_window)
    root.mainloop()
