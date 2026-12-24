# Run with Windows PowerShell 5.1 or PowerShell 7. No global execution-policy change.
[CmdletBinding()]
param(
    [switch]$NodeOffline,
    [string]$NpmCachePath,
    [string]$ElectronZip,
    [string]$NodeDependencyBundle,
    [switch]$DependencyProxy
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') {
    Write-Error 'Windows native P0 validation cannot run on this platform.'
    exit 2
}
$runner = Join-Path $PSScriptRoot 'windows_p0_validation.py'
$runnerArgs = @()
if ($NodeOffline) { $runnerArgs += '--node-offline' }
if ($NpmCachePath) { $runnerArgs += @('--npm-cache', $NpmCachePath) }
if ($ElectronZip) { $runnerArgs += @('--electron-zip', $ElectronZip) }
if ($NodeDependencyBundle) { $runnerArgs += @('--node-dependency-bundle', $NodeDependencyBundle) }
if ($DependencyProxy) { $runnerArgs += '--dependency-proxy' }
if (Get-Command py.exe -ErrorAction SilentlyContinue) {
    & py.exe -3 $runner @runnerArgs
} elseif (Get-Command python.exe -ErrorAction SilentlyContinue) {
    & python.exe $runner @runnerArgs
} else {
    Write-Error 'Install Python 3.12 x64 (or Python >=3.11) first, then rerun.'
    exit 2
}
exit $LASTEXITCODE
