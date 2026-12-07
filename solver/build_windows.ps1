$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

py -3.11 -m venv .venv
$python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
$pyinstaller = Join-Path $PSScriptRoot '.venv\Scripts\pyinstaller.exe'

& $python -m pip install --upgrade pip
& $python -m pip install '.[package]'
& $python -m unittest discover -s tests -v
if ($LASTEXITCODE -ne 0) { throw 'Native solver tests failed.' }

& $pyinstaller --onedir --clean --noconfirm --name RSHR-Draft `
  --collect-all ortools `
  --distpath (Join-Path $PSScriptRoot 'build\windows-dist') `
  --workpath (Join-Path $PSScriptRoot 'build\pyinstaller') `
  --specpath (Join-Path $PSScriptRoot 'build\pyinstaller') `
  (Join-Path $PSScriptRoot 'launcher.py')
if ($LASTEXITCODE -ne 0) { throw 'PyInstaller failed.' }

$exe = Join-Path $PSScriptRoot 'build\windows-dist\RSHR-Draft\RSHR-Draft.exe'
& $python (Join-Path $PSScriptRoot 'tests\smoke_executable.py') $exe
if ($LASTEXITCODE -ne 0) { throw 'Executable smoke test failed.' }
Write-Host "Built and smoke-tested $exe"
