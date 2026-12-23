# Build the offline Windows Sandbox guest in the source checkout.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Push-Location $repo
try {
    $out = Join-Path $repo 'build\computer-sandbox'
    New-Item -ItemType Directory -Path $out -Force | Out-Null
    & uv run --locked --extra packaging python -m PyInstaller --onedir --clean --noconfirm --name DesktopJob --collect-all pywinauto --collect-all comtypes --hidden-import win32timezone --distpath "$out\dist" --workpath "$out\work" --specpath $out scripts/dev/computer_use_job.py
    if ($LASTEXITCODE -ne 0) { throw 'DesktopJob build failed' }
    if (-not (Test-Path "$out\dist\DesktopJob\DesktopJob.exe")) { throw 'Guest executable missing' }
    Write-Host "Built $out\dist\DesktopJob\DesktopJob.exe"
    Write-Host 'Test with: uv run --locked python scripts/dev/computer_use_job.py demo'
} finally {
    Pop-Location
}
