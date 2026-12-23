[CmdletBinding()]
param(
    [switch]$PreviewOnly,
    [ValidateRange(0,100)][int]$KeepLatest = 3,
    [switch]$IncludeRelease
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
if (-not $PreviewOnly) {
    # Conservative: never kill processes and do not delete during active development.
    $running = @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -match '^(electron|opencode|lca-agent|LocalCodingAgent|Local Coding Agent).*\.exe$' -or
        ($_.Name -match '^(python[w]?|node|uv|pyinstaller)\.exe$' -and $_.CommandLine -and
         ($_.CommandLine.IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
          $_.CommandLine -match 'agent\.server\.main|scripts[\\/.]validation|--data-service|electron-builder'))
    })
    if ($running.Count -gt 0) {
        $running | Select-Object ProcessId, Name | Format-Table -AutoSize
        throw 'Close the listed development/agent processes first, or use -PreviewOnly. No files deleted.'
    }
}
$script = Join-Path $PSScriptRoot 'cleanup_artifacts.py'
$arguments = @($script, '--keep-latest', "$KeepLatest")
if ($PreviewOnly) { $arguments += '--preview-only' }
if ($IncludeRelease) { $arguments += '--include-release' }
$python = Join-Path $root '.venv/Scripts/python.exe'
if (Test-Path -LiteralPath $python -PathType Leaf) {
    & $python -X utf8 @arguments
} else {
    $python = Get-Command python.exe -ErrorAction Stop
    & $python.Source -X utf8 @arguments
}
if ($LASTEXITCODE -ne 0) { throw "Cleanup exited with code $LASTEXITCODE." }
