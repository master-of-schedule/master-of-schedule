from pathlib import Path

from PyInstaller.utils.hooks import collect_all

root = Path(SPECPATH)
data, binaries, hidden = collect_all("ortools")
desktop = Analysis([str(root / "desktop_launcher.py")],
                   datas=data, binaries=binaries, hiddenimports=hidden)
cli = Analysis([str(root / "launcher.py")],
               datas=data, binaries=binaries, hiddenimports=hidden)

windowed = EXE(PYZ(desktop.pure), desktop.scripts, [], exclude_binaries=True,
               name="RSHR-Draft", console=False)
console = EXE(PYZ(cli.pure), cli.scripts, [], exclude_binaries=True,
              name="RSHR-Draft-CLI", console=True)
COLLECT(windowed, console, desktop.binaries, desktop.datas, cli.binaries, cli.datas,
        name="RSHR-Draft")
