param(
    [Parameter(Mandatory)][string]$Setup,
    [Parameter(Mandatory)][string]$Portable,
    [Parameter(Mandatory)][string]$Version
)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Default-profile acceptance requires a disposable GitHub-hosted runner.'
}
$Root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$Setup = (Resolve-Path -LiteralPath $Setup).Path
$Portable = (Resolve-Path -LiteralPath $Portable).Path
$Install = Join-Path $Root 'build\正常安装 测试'
$ProfileNames = @('local-coding-agent-desktop', 'Local Coding Agent', 'LocalCodingAgent')
$AppDataRoots = @($env:APPDATA, [Environment]::GetFolderPath('ApplicationData')) | Where-Object { $_ } | Select-Object -Unique
$Profiles = foreach ($directory in $AppDataRoots) {
    $ProfileNames | ForEach-Object { Join-Path $directory $_ }
}
$LogPaths = $Profiles | ForEach-Object { Join-Path $_ 'logs\desktop.log' }
$DatabasePaths = $Profiles | ForEach-Object { Join-Path $_ 'local-coding-agent.sqlite3' }
$RegistryPaths = @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*')
$Existing = Get-ItemProperty $RegistryPaths -ErrorAction SilentlyContinue | Where-Object DisplayName -Match '^Local Coding Agent'
if ($Existing -or (Test-Path -LiteralPath $Install) -or @($DatabasePaths | Where-Object { Test-Path -LiteralPath $_ }).Count) {
    throw 'The disposable test runner already has an install or product profile.'
}

$AppProcesses = @('LocalCodingAgent', 'lca-agent', 'opencode', (Get-Item $Portable).BaseName)
function Get-AppProcesses {
    Get-Process -Name $AppProcesses -ErrorAction SilentlyContinue
}

function Test-Desktop([string]$Name, [string]$Executable) {
    if (Get-AppProcesses) { throw 'A previous app process is still running.' }
    $offsets = @{}
    foreach ($log in $LogPaths) {
        $offsets[$log] = if (Test-Path -LiteralPath $log) { (Get-Content -LiteralPath $log -Raw).Length } else { 0 }
    }
    $process = Start-Process -FilePath $Executable -WorkingDirectory (Split-Path -Parent $Executable) -PassThru
    try {
        $deadline = (Get-Date).AddSeconds(65)
        $ready = $false
        $window = $null
        while ((Get-Date) -lt $deadline) {
            if ($process.HasExited -and -not (Get-AppProcesses)) {
                Write-Host "$Name launcher exited with code $($process.ExitCode)"
                break
            }
            foreach ($log in $LogPaths) {
                if (-not (Test-Path -LiteralPath $log)) { continue }
                $complete = [string](Get-Content -LiteralPath $log -Raw)
                $current = $complete.Substring([Math]::Min($complete.Length, $offsets[$log]))
                if ($current -match 'Data service failure: ([A-Z_]+)') {
                    throw "$Name data service startup failed: $($Matches[1])"
                }
                $renderer = Join-Path (Split-Path -Parent $log) 'renderer.log'
                if ($current -match ('Application ready version=' + [regex]::Escape($Version) + ' packaged=true') -and
                    $current -match 'Agent WebSocket connected' -and
                    (Test-Path -LiteralPath $renderer) -and (Get-Content -LiteralPath $renderer -Raw) -match 'Renderer React root mounted') {
                    $ready = $true
                }
            }
            $window = Get-Process -Name LocalCodingAgent -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -NE 0 | Select-Object -First 1
            if ($ready -and $window) { break }
            Start-Sleep -Milliseconds 500
        }
        if (-not $ready -or -not $window) {
            foreach ($log in $LogPaths) {
                if (Test-Path -LiteralPath $log) {
                    Get-Content -LiteralPath $log -Tail 15 | ForEach-Object { Write-Host $_ }
                }
                $agentLog = Join-Path (Split-Path -Parent $log) 'agent.log'
                if (Test-Path -LiteralPath $agentLog) {
                    Get-Content -LiteralPath $agentLog -Tail 15 |
                        Where-Object { $_ -match '\[startup\]|\[startup exception type\]|Traceback \(startup' } | ForEach-Object { Write-Host $_ }
                }
            }
            Get-AppProcesses | ForEach-Object { Write-Host "Process $($_.ProcessName) $($_.Id), HWND=$($_.MainWindowHandle)" }
            throw "$Name failed normal startup: backendAndRenderer=$ready, visibleWindow=$([bool]$window), launchedProcessExited=$($process.HasExited)"
        }
        if (-not @($DatabasePaths | Where-Object { Test-Path -LiteralPath $_ }).Count) { throw "$Name did not create or reuse its default database." }
        if (-not $window.CloseMainWindow()) { throw "$Name did not accept a normal window close." }
        $deadline = (Get-Date).AddSeconds(20)
        while ((Get-AppProcesses) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }
        if (Get-AppProcesses) { throw "$Name left product processes running." }
        [ordered]@{ scenario = $Name; ready = $true; visible_window = $true; clean_exit = $true }
    } finally {
        # The clean hosted runner had no matching processes when this launch began.
        Get-AppProcesses | Stop-Process -ErrorAction SilentlyContinue
    }
}

$Saved = @{}
$Keys = @('Path', 'PYTHONUTF8', 'PYTHONIOENCODING', 'PYTHONPATH', 'PYTHONHOME', 'VIRTUAL_ENV', 'ELECTRON_RUN_AS_NODE')
$Keys += @(Get-ChildItem Env:LCA_* | Select-Object -ExpandProperty Name)
foreach ($key in $Keys) { $Saved[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
$results = @()
try {
    # An empty ELECTRON_RUN_AS_NODE still puts Electron into Node mode.
    # .NET 9+ can preserve an empty string when PowerShell binds $null.
    foreach ($key in $Saved.Keys) { Remove-Item -LiteralPath "Env:$key" -ErrorAction SilentlyContinue }
    if (Test-Path Env:ELECTRON_RUN_AS_NODE) { throw 'Electron launcher environment was not cleared.' }
    $env:Path = "$env:SystemRoot\System32;$env:SystemRoot"
    foreach ($command in @('python.exe', 'node.exe', 'git.exe', 'uv.exe')) {
        if (Get-Command $command -ErrorAction SilentlyContinue) { throw "Unexpected SDK on isolated PATH: $command" }
    }
    $installProcess = Start-Process -FilePath $Setup -ArgumentList @('/S', "/D=$Install") -Wait -PassThru -WindowStyle Hidden
    if ($installProcess.ExitCode -ne 0) { throw 'Setup installation failed.' }
    foreach ($round in 1..3) { $results += Test-Desktop "Setup $round" (Join-Path $Install 'LocalCodingAgent.exe') }
    foreach ($round in 1..3) { $results += Test-Desktop "Portable $round" $Portable }
    $results | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Root 'build\packaged-default-startup-smoke.json') -Encoding utf8
} finally {
    try {
        if (Test-Path -LiteralPath $Install) {
            $uninstaller = Get-ChildItem -LiteralPath $Install -Filter 'Uninstall*.exe' | Select-Object -First 1
            if ($uninstaller) {
                $removed = Start-Process -FilePath $uninstaller.FullName -ArgumentList '/S' -Wait -PassThru -WindowStyle Hidden
                if ($removed.ExitCode -ne 0) { throw 'Default-profile Setup uninstall failed.' }
            }
        }
    } finally {
        foreach ($key in $Saved.Keys) {
            if ($null -eq $Saved[$key]) { Remove-Item -LiteralPath "Env:$key" -ErrorAction SilentlyContinue }
            else { [Environment]::SetEnvironmentVariable($key, $Saved[$key], 'Process') }
        }
    }
}
