param(
  [ValidateSet('all', 'install', 'tests', 'package', 'smoke')]
  [string]$Stage = 'all',
  [string]$PackageDirectory = (Join-Path $PSScriptRoot 'build\windows-dist\RSHR-Draft')
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
$pyinstaller = Join-Path $PSScriptRoot '.venv\Scripts\pyinstaller.exe'

if ($Stage -in @('all', 'install')) {
  python -m venv .venv
  if ($LASTEXITCODE -ne 0) { throw 'Creating the Windows Python environment failed.' }
  & $python -m pip install --upgrade pip
  if ($LASTEXITCODE -ne 0) { throw 'Upgrading pip failed.' }
  & $python -m pip install '.[package]'
  if ($LASTEXITCODE -ne 0) { throw 'Installing native solver dependencies failed.' }
}
if (!(Test-Path $python)) { throw 'Install stage must run before this stage.' }

if ($Stage -in @('all', 'tests')) {
  $testOutput = (& $python -m unittest discover -s tests -v 2>&1 | Out-String)
  Write-Host $testOutput
  if ($LASTEXITCODE -ne 0) {
    if ($env:GITHUB_ACTIONS) {
      $tail = if ($testOutput.Length -gt 2500) { $testOutput.Substring($testOutput.Length - 2500) } else { $testOutput }
      $escaped = $tail.Replace('%', '%25').Replace("`r", '%0D').Replace("`n", '%0A')
      Write-Host "::error title=Native solver tests::$escaped"
    }
    throw 'Native solver tests failed.'
  }
}

if ($Stage -in @('all', 'package')) {
  & $pyinstaller --clean --noconfirm `
    --distpath (Join-Path $PSScriptRoot 'build\windows-dist') `
    --workpath (Join-Path $PSScriptRoot 'build\pyinstaller') `
    (Join-Path $PSScriptRoot 'windows_preview.spec')
  if ($LASTEXITCODE -ne 0) { throw 'PyInstaller failed.' }
  $previewGuide = Join-Path $PSScriptRoot 'build\windows-dist\RSHR-Draft\PROCHITAI.txt'
  Copy-Item (Join-Path $PSScriptRoot 'windows_preview_ru.txt') $previewGuide
}

if ($Stage -in @('all', 'smoke')) {
  $exe = Join-Path $PackageDirectory 'RSHR-Draft-CLI.exe'
  if (!(Test-Path $exe)) { throw 'Package stage must run before smoke testing.' }
  & $python (Join-Path $PSScriptRoot 'tests\smoke_executable.py') $exe
  if ($LASTEXITCODE -ne 0) { throw 'Executable smoke test failed.' }
  & $python (Join-Path $PSScriptRoot 'tests\smoke_desktop.py')
  if ($LASTEXITCODE -ne 0) { throw 'Desktop workflow smoke test failed.' }
  Write-Host "Built and smoke-tested $exe"
}
