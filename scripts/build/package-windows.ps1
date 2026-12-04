param([switch]$ReuseDependencies)

$ErrorActionPreference = "Stop"

if ($env:OS -ne "Windows_NT") {
    throw "Windows package must be built on Windows."
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
Set-Location $RepoRoot

function Invoke-Checked {
    param([string]$Executable, [Parameter(ValueFromRemainingArguments=$true)][string[]]$Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable failed with exit code $LASTEXITCODE" }
}

function Remove-BuildArtifact {
    param([string]$Target)
    $Resolved = if ([System.IO.Path]::IsPathRooted($Target)) { [System.IO.Path]::GetFullPath($Target) } else { [System.IO.Path]::GetFullPath((Join-Path $RepoRoot $Target)) }
    $Allowed = @((Join-Path $RepoRoot "build"), (Join-Path $RepoRoot "desktop\release"))
    if (-not ($Allowed | Where-Object { $Resolved -eq $_ -or $Resolved.StartsWith($_ + [System.IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) })) {
        throw "Refusing cleanup outside build output directories: $Resolved"
    }
    if (Test-Path -LiteralPath $Resolved) { Remove-Item -LiteralPath $Resolved -Recurse -Force }
}

$DesktopPackage = Get-Content ".\desktop\package.json" -Raw | ConvertFrom-Json
$RootPackage = Get-Content ".\package.json" -Raw | ConvertFrom-Json
$Version = [string]$DesktopPackage.version
if (-not $Version) {
    throw "desktop/package.json does not contain a version."
}
if ([string]$RootPackage.version -ne $Version) {
    throw "Root version $($RootPackage.version) does not match Desktop version $Version."
}

$PyProject = Get-Content ".\pyproject.toml" -Raw
$PyVersionMatch = [regex]::Match($PyProject, '(?ms)^\[project\].*?^version\s*=\s*"([^"]+)"')
if (-not $PyVersionMatch.Success -or $PyVersionMatch.Groups[1].Value -ne $Version) {
    throw "pyproject.toml version does not match Desktop version $Version."
}

$VersionPy = Get-Content ".\agent\core\version.py" -Raw
$AgentVersionMatch = [regex]::Match($VersionPy, 'APP_VERSION\s*=\s*"([^"]+)"')
if (-not $AgentVersionMatch.Success -or $AgentVersionMatch.Groups[1].Value -ne $Version) {
    throw "Agent APP_VERSION does not match Desktop version $Version."
}

Write-Host "===== Local Coding Agent v$Version Windows Package ====="
Write-Host "Repo: $RepoRoot"

if (-not (Get-Command uv -ErrorAction SilentlyContinue)) { throw "uv was not found in PATH." }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "node was not found in PATH." }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw "npm was not found in PATH." }

if (-not (Test-Path ".venv\Scripts\python.exe")) {
    Invoke-Checked uv venv --python 3.12 .venv
}

function Invoke-DesktopSmoke {
    param(
        [Parameter(Mandatory = $true)][string]$Executable,
        [Parameter(Mandatory = $true)][string]$Name,
        [switch]$NoSDK,
        [switch]$ReuseData,
        [switch]$Scheduler
    )

    if (-not (Test-Path $Executable)) {
        throw "Smoke executable does not exist: $Executable"
    }

    $SmokeFile = Join-Path $RepoRoot ("build\packaged-" + $Name + "-smoke.json")
    $SmokeData = Join-Path $RepoRoot ("build\packaged-" + $Name + "-data")
    Remove-Item $SmokeFile -Force -ErrorAction SilentlyContinue
    if (-not $ReuseData) { Remove-BuildArtifact $SmokeData }
    New-Item -ItemType Directory -Path $SmokeData -Force | Out-Null

    $BeforeAgentIds = @(Get-Process "lca-agent" -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })

    $OldSmoke = $env:LCA_PACKAGED_SMOKE_FILE
    $OldData = $env:LCA_DATA_DIR
    $OldOllama = $env:LCA_OLLAMA_URL
    $OldDesktopData = $env:LCA_DESKTOP_DATA_DIR
    $OldHeadless = $env:LCA_HEADLESS_SMOKE
    $OldScheduler = $env:LCA_PACKAGED_SCHEDULER_ACCEPTANCE
    $OldRestart = $env:LCA_PACKAGED_SCHEDULER_RESTART
    $env:LCA_PACKAGED_SMOKE_FILE = $SmokeFile
    $env:LCA_DATA_DIR = $SmokeData
    $env:LCA_OLLAMA_URL = "http://127.0.0.1:1"
    $env:LCA_DESKTOP_DATA_DIR = Join-Path $SmokeData "desktop"
    $env:LCA_HEADLESS_SMOKE = "1"
    if ($Scheduler) { $env:LCA_PACKAGED_SCHEDULER_ACCEPTANCE='1'; $env:LCA_PACKAGED_SCHEDULER_RESTART=if ($ReuseData) {'1'} else {'0'} }
    $OldPath = $env:PATH
    $OldNoSdk = $env:LCA_NO_SDK_ACCEPTANCE
    $SavedRuntimeEnvironment = @{}
    foreach ($Key in @('PYTHONPATH','PYTHONHOME','VIRTUAL_ENV','NODE_PATH','UV_PROJECT_ENVIRONMENT','ELECTRON_RUN_AS_NODE')) {
        $SavedRuntimeEnvironment[$Key] = [Environment]::GetEnvironmentVariable($Key,'Process')
        if ($NoSDK -or $Key -eq 'ELECTRON_RUN_AS_NODE') { Remove-Item -LiteralPath "Env:$Key" -ErrorAction SilentlyContinue }
    }
    if ($NoSDK) {
        $EmptyBin = Join-Path $SmokeData 'empty-path'
        New-Item -ItemType Directory -Path $EmptyBin -Force | Out-Null
        $env:PATH = $EmptyBin
        $env:LCA_NO_SDK_ACCEPTANCE = '1'
    }

    $DesktopProcess = $null
    $Smoke = $null
    $StartedAt = Get-Date
    try {
        $DesktopProcess = Start-Process -FilePath $Executable -PassThru -WindowStyle Hidden
        $Deadline = (Get-Date).AddSeconds(45)

        while ((Get-Date) -lt $Deadline -and -not (Test-Path $SmokeFile)) {
            $DesktopProcess.Refresh()
            if ($DesktopProcess.HasExited) { break }
            Start-Sleep -Milliseconds 250
        }

        if (-not (Test-Path $SmokeFile)) {
            $DesktopProcess.Refresh()
            $ExitCode = if ($DesktopProcess.HasExited) { $DesktopProcess.ExitCode } else { $null }
            @{ok=$false;phase='before_renderer_backend_ready';pid=$DesktopProcess.Id;exit_code=$ExitCode;elapsed_seconds=((Get-Date)-$StartedAt).TotalSeconds;executable=$Executable} | ConvertTo-Json | Set-Content $SmokeFile
            throw "$Name did not connect Renderer to its bundled Agent; pid=$($DesktopProcess.Id), exit=$ExitCode; evidence=$SmokeFile"
        }

        $Smoke = Get-Content $SmokeFile -Raw | ConvertFrom-Json
        if (-not $Smoke.ok -or -not $Smoke.packaged -or -not $Smoke.renderer_ready -or [string]$Smoke.version -ne $Version -or -not [string]$Smoke.protocol) {
            throw "$Name smoke result was invalid: $(Get-Content $SmokeFile -Raw)"
        }

        if ($NoSDK -and (-not $Smoke.no_sdk -or -not $Smoke.no_git_project_created -or -not $Smoke.environment.bundled_backend)) { throw 'No SDK / No Git isolation did not pass.' }
        if ($Scheduler) {
            $Expected = if ($ReuseData) {'history_preserved'} else {'displayed_without_model'}
            if ($Smoke.scheduled_reminder -ne $Expected) { throw "$Name scheduler case did not pass: $Expected" }
        }
        if (-not $DesktopProcess.HasExited) {
            Wait-Process -Id $DesktopProcess.Id -Timeout 10 -ErrorAction SilentlyContinue
            $DesktopProcess.Refresh()
        }
        if (-not $DesktopProcess.HasExited) {
            Stop-Process -Id $DesktopProcess.Id -Force
            throw "$Name did not exit after smoke test."
        }
    }
    finally {
        if ($DesktopProcess) {
            $DesktopProcess.Refresh()
            if (-not $DesktopProcess.HasExited) {
                # Exact process handle from this test; never kill by application name.
                & (Join-Path $env:WINDIR 'System32\taskkill.exe') /PID $DesktopProcess.Id /T /F | Out-Null
            }
        }
        $env:PATH = $OldPath
        $env:LCA_PACKAGED_SCHEDULER_ACCEPTANCE=$OldScheduler
        $env:LCA_PACKAGED_SCHEDULER_RESTART=$OldRestart
        if ($null -eq $OldNoSdk) { Remove-Item Env:LCA_NO_SDK_ACCEPTANCE -ErrorAction SilentlyContinue } else { $env:LCA_NO_SDK_ACCEPTANCE=$OldNoSdk }
        foreach ($Key in $SavedRuntimeEnvironment.Keys) {
            if ($null -eq $SavedRuntimeEnvironment[$Key]) { Remove-Item -LiteralPath "Env:$Key" -ErrorAction SilentlyContinue }
            else { [Environment]::SetEnvironmentVariable($Key,$SavedRuntimeEnvironment[$Key],'Process') }
        }
        if ($null -eq $OldSmoke) { Remove-Item Env:LCA_PACKAGED_SMOKE_FILE -ErrorAction SilentlyContinue } else { $env:LCA_PACKAGED_SMOKE_FILE = $OldSmoke }
        if ($null -eq $OldData) { Remove-Item Env:LCA_DATA_DIR -ErrorAction SilentlyContinue } else { $env:LCA_DATA_DIR = $OldData }
        if ($null -eq $OldOllama) { Remove-Item Env:LCA_OLLAMA_URL -ErrorAction SilentlyContinue } else { $env:LCA_OLLAMA_URL = $OldOllama }
        if ($null -eq $OldDesktopData) { Remove-Item Env:LCA_DESKTOP_DATA_DIR -ErrorAction SilentlyContinue } else { $env:LCA_DESKTOP_DATA_DIR = $OldDesktopData }
        if ($null -eq $OldHeadless) { Remove-Item Env:LCA_HEADLESS_SMOKE -ErrorAction SilentlyContinue } else { $env:LCA_HEADLESS_SMOKE = $OldHeadless }
    }

    Start-Sleep -Milliseconds 750
    $RemainingAgentIds = @(Get-CimInstance Win32_Process -Filter "Name='lca-agent.exe'" | Where-Object {
        $BeforeAgentIds -notcontains $_.ProcessId -and $Smoke -and $_.ExecutablePath -eq $Smoke.agent_executable -and
        ($_.ParentProcessId -eq $DesktopProcess.Id -or $Name.StartsWith('portable'))
    } | ForEach-Object { $_.ProcessId })
    if ($RemainingAgentIds.Count -gt 0) {
        Stop-Process -Id $RemainingAgentIds -Force -ErrorAction SilentlyContinue
        throw "$Name left Agent process(es) running: $($RemainingAgentIds -join ', ')"
    }

    Write-Host "$Name smoke: passed"
}

Write-Host "[1/11] Install Agent packaging dependencies..."
if ($ReuseDependencies) {
    Invoke-Checked uv lock --check
}
Invoke-Checked uv sync --locked --extra packaging

Write-Host "[2/11] Run Agent compile + tests..."
Invoke-Checked uv run --no-sync python -m compileall agent
Invoke-Checked uv run --no-sync python -m unittest discover -s tests -v

Write-Host "[3/11] Build packaged Python Agent..."
Remove-BuildArtifact "build\agent-dist"
Remove-BuildArtifact "build\pyinstaller"
New-Item -ItemType Directory -Path "build\pyinstaller" -Force | Out-Null
$WorkflowTemplates = Join-Path $RepoRoot 'agent\core\workflow_templates.json'
$VerificationGuard = Join-Path $RepoRoot 'agent\tools\verification_guard.py'
Invoke-Checked uv run --no-sync pyinstaller --noconfirm --clean --paths $RepoRoot --hidden-import win32timezone --collect-data tzdata --add-data "$WorkflowTemplates;agent/core" --add-data "$VerificationGuard;agent/tools" --name lca-agent --distpath build\agent-dist --workpath build\pyinstaller\work --specpath build\pyinstaller agent\launcher.py

$AgentExe = Join-Path $RepoRoot "build\agent-dist\lca-agent\lca-agent.exe"
if (-not (Test-Path $AgentExe)) { throw "Packaged Agent executable was not created: $AgentExe" }

Write-Host "[4/11] Smoke test packaged Agent..."
Invoke-Checked uv run --no-sync python scripts\validation\packaged_agent_smoke.py $AgentExe
Invoke-Checked uv run --no-sync python scripts\validation\packaged_gui_smoke.py $AgentExe --output build\packaged-gui-smoke.json

Write-Host "[5/11] Install Desktop dependencies..."
if ($ReuseDependencies) {
    Invoke-Checked npm.cmd --prefix desktop ls --depth=0
} else {
    Invoke-Checked npm.cmd --prefix desktop ci --no-audit --no-fund
}

Write-Host "[6/11] Run Desktop checks..."
Invoke-Checked npm.cmd --prefix desktop run typecheck
Invoke-Checked npm.cmd --prefix desktop run test

Write-Host "[7/11] Build NSIS installer + portable executable..."
Remove-BuildArtifact "desktop\release"
Invoke-Checked npm.cmd --prefix desktop run package:win

$RendererIndex = Join-Path $RepoRoot "desktop\dist\index.html"
if (-not (Test-Path $RendererIndex)) { throw "Renderer index was not created: $RendererIndex" }
$RendererHtml = Get-Content $RendererIndex -Raw
if ($RendererHtml -match '(src|href)="/assets/') { throw "Renderer build contains absolute /assets paths and will black-screen under file://." }
if ($RendererHtml -notmatch '(src|href)="\./assets/') { throw "Renderer build does not contain expected relative ./assets paths." }

$Installer = Join-Path $RepoRoot ("desktop\release\Local-Coding-Agent-" + $Version + "-x64-Setup.exe")
$Portable = Join-Path $RepoRoot ("desktop\release\Local-Coding-Agent-" + $Version + "-x64-Portable.exe")
$DesktopExe = Join-Path $RepoRoot "desktop\release\win-unpacked\LocalCodingAgent.exe"
$BundledAgent = Join-Path $RepoRoot "desktop\release\win-unpacked\resources\agent\lca-agent.exe"

foreach ($Required in @($Installer, $Portable, $DesktopExe, $BundledAgent)) {
    if (-not (Test-Path $Required)) { throw "Expected package artifact was not created: $Required" }
}
$ChecksumFile = Join-Path $RepoRoot "desktop\release\SHA256SUMS.txt"
@($Installer, $Portable) | ForEach-Object {
    $Hash = Get-FileHash $_ -Algorithm SHA256
    "$($Hash.Hash.ToLowerInvariant())  $([System.IO.Path]::GetFileName($_))"
} | Set-Content -Path $ChecksumFile -Encoding ascii
$RegressionFailures = [System.Collections.Generic.List[string]]::new()

Write-Host "[8/11] Smoke test unpacked Desktop + bundled Agent..."
Invoke-DesktopSmoke -Executable $DesktopExe -Name "unpacked"
$OldSmokeExecutable = $env:LCA_SMOKE_EXECUTABLE
try {
    $env:LCA_SMOKE_EXECUTABLE = $DesktopExe
    Invoke-Checked node scripts/validation/desktop-smoke.cjs --product-ui
} catch {
    $RegressionFailures.Add("Unpacked desktop regression: $($_.Exception.Message)")
} finally {
    if ($null -eq $OldSmokeExecutable) { Remove-Item Env:LCA_SMOKE_EXECUTABLE -ErrorAction SilentlyContinue } else { $env:LCA_SMOKE_EXECUTABLE = $OldSmokeExecutable }
}

Write-Host "[9/11] Smoke test Portable executable..."
Invoke-DesktopSmoke -Executable $Portable -Name "portable"
if ($Version -eq '2.5.0') {
    Invoke-Checked node scripts/validation/opencode/vision-input.cjs --mock --compatibility --cpu "--exe=$Portable"
    Invoke-Checked node scripts/validation/v250-website.cjs --workflow "--exe=$Portable"
}
if ($Version -in @('2.3.0','2.4.0')) {
    Invoke-Checked node scripts/validation/opencode/vision-input.cjs --mock "--exe=$Portable"
}
if ($Version -eq '2.4.0') {
    Invoke-Checked node scripts/validation/opencode/vision-input.cjs --mock --processing "--exe=$Portable"
    Invoke-Checked node scripts/validation/opencode/vision-input.cjs --mock --policy "--exe=$Portable"
    Invoke-Checked node scripts/validation/opencode/vision-input.cjs --mock --large "--exe=$Portable"
    Invoke-Checked node scripts/validation/scheduler-desktop.cjs --v240 "--exe=$Portable"
    Invoke-Checked node scripts/validation/network-proxy.cjs "--exe=$Portable"
}
if ($Version -eq '2.2.0') {
    Invoke-DesktopSmoke -Executable $Portable -Name "portable-scheduler" -Scheduler
    Copy-Item (Join-Path $RepoRoot 'build/packaged-portable-scheduler-smoke.json') (Join-Path $RepoRoot 'build/packaged-portable-scheduler-first-smoke.json')
    Invoke-DesktopSmoke -Executable $Portable -Name "portable-scheduler" -Scheduler -ReuseData
}
$PortableChat = Join-Path $RepoRoot ('build\packaged-portable-chat-'+[guid]::NewGuid().ToString('N'))
try { Invoke-Checked node scripts/validation/packaged_chat_smoke.cjs $Portable $PortableChat --no-sdk }
catch { $RegressionFailures.Add("Portable OpenCode chat regression: $($_.Exception.Message)") }
if (Test-Path (Join-Path $PortableChat 'report.json')) {
    Copy-Item (Join-Path $PortableChat 'report.json') (Join-Path $RepoRoot 'build\packaged-portable-chat-smoke.json')
}

Write-Host "[10/11] Silent-install Setup and smoke test installed executable..."
$ExistingInstall = @("HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*", "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*") | ForEach-Object { Get-ItemProperty -Path $_ -ErrorAction SilentlyContinue } | Where-Object { $_.DisplayName -match '^Local\s*Coding\s*Agent(?:\s|$)' }
if ($ExistingInstall) { throw "Setup smoke requires a clean Windows profile; an existing Local Coding Agent installation was preserved. Use the clean Windows CI runner for Setup acceptance." }
$InstallDir = Join-Path $RepoRoot ("build\安装验收 含空格 " + [guid]::NewGuid().ToString("N"))
$InstallProcess = Start-Process -FilePath $Installer -ArgumentList @("/S", "/D=$InstallDir") -PassThru -Wait -WindowStyle Hidden
if ($InstallProcess.ExitCode -ne 0) { throw "Setup installer exited with code $($InstallProcess.ExitCode)." }

$InstalledExe = Join-Path $InstallDir "LocalCodingAgent.exe"
if (-not (Test-Path $InstalledExe)) { throw "Setup did not create expected executable: $InstalledExe" }
Invoke-DesktopSmoke -Executable $InstalledExe -Name "setup"
if ($Version -eq '2.5.0') {
    Invoke-Checked node scripts/validation/opencode/vision-input.cjs --mock --compatibility --cpu "--exe=$InstalledExe"
    Invoke-Checked node scripts/validation/v250-website.cjs --workflow "--exe=$InstalledExe"
}
if ($Version -in @('2.3.0','2.4.0')) {
    Invoke-Checked node scripts/validation/opencode/vision-input.cjs --mock "--exe=$InstalledExe"
}
if ($Version -eq '2.4.0') {
    Invoke-Checked node scripts/validation/opencode/vision-input.cjs --mock --processing "--exe=$InstalledExe"
    Invoke-Checked node scripts/validation/opencode/vision-input.cjs --mock --policy "--exe=$InstalledExe"
    Invoke-Checked node scripts/validation/scheduler-desktop.cjs --v240 "--exe=$InstalledExe"
    Invoke-Checked node scripts/validation/network-proxy.cjs "--exe=$InstalledExe"
}
if ($Version -eq '2.2.0') {
    Invoke-DesktopSmoke -Executable $InstalledExe -Name "setup-scheduler" -Scheduler
    Copy-Item (Join-Path $RepoRoot 'build/packaged-setup-scheduler-smoke.json') (Join-Path $RepoRoot 'build/packaged-setup-scheduler-first-smoke.json')
    Invoke-DesktopSmoke -Executable $InstalledExe -Name "setup-scheduler" -Scheduler -ReuseData
    if ($env:GITHUB_ACTIONS -eq 'true') {
        Invoke-Checked node scripts/validation/scheduler-desktop.cjs "--exe=$InstalledExe" --login
    }
}
$PermissionEvidence = Join-Path $RepoRoot ('validation-reports\v10-installed-permissions-'+[guid]::NewGuid().ToString('N'))
Write-Host "Verify installed permission approval and restart..."
try { Invoke-Checked node scripts/validation/v10-permission-desktop.cjs $InstalledExe $PermissionEvidence }
catch { $RegressionFailures.Add("Installed permission regression: $($_.Exception.Message)") }
if (Test-Path (Join-Path $PermissionEvidence 'report.json')) {
    Copy-Item (Join-Path $PermissionEvidence 'report.json') (Join-Path $RepoRoot 'build\packaged-permission-smoke.json')
}
$UpdateEvidence = Join-Path $RepoRoot ('validation-reports\v10-plan-a-installed-'+[guid]::NewGuid().ToString('N'))
Write-Host "Verify installed application updater..."
try { Invoke-Checked node scripts/validation/v10-plan-a-desktop.cjs $InstalledExe $UpdateEvidence }
catch { $RegressionFailures.Add("Installed application updater regression: $($_.Exception.Message)") }
if (Test-Path (Join-Path $UpdateEvidence 'report.json')) {
    Copy-Item (Join-Path $UpdateEvidence 'report.json') (Join-Path $RepoRoot 'build\packaged-updater-smoke.json')
}
$SetupChat = Join-Path $RepoRoot ('build\packaged-setup-chat-'+[guid]::NewGuid().ToString('N'))
try { Invoke-Checked node scripts/validation/packaged_chat_smoke.cjs $InstalledExe $SetupChat --no-sdk }
catch { $RegressionFailures.Add("Setup OpenCode chat regression: $($_.Exception.Message)") }
if (Test-Path (Join-Path $SetupChat 'report.json')) {
    Copy-Item (Join-Path $SetupChat 'report.json') (Join-Path $RepoRoot 'build\packaged-setup-chat-smoke.json')
}
Invoke-DesktopSmoke -Executable $InstalledExe -Name "setup-no-sdk" -NoSDK
Copy-Item (Join-Path $RepoRoot 'build\packaged-setup-no-sdk-smoke.json') (Join-Path $RepoRoot 'build\packaged-setup-no-sdk-first-smoke.json')
Invoke-DesktopSmoke -Executable $InstalledExe -Name "setup-no-sdk" -NoSDK -ReuseData
$RetainedData = Join-Path $RepoRoot 'build\packaged-setup-no-sdk-data\local-coding-agent.sqlite3'
if (-not (Test-Path $RetainedData)) { throw 'Restart did not retain application data.' }

$Uninstaller = Get-ChildItem $InstallDir -Filter "Uninstall*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
$DefaultDataCanaries = @()
if ($env:GITHUB_ACTIONS -eq 'true') {
    # Hosted runner only: never expose a real user's existing data to an uninstall test.
    foreach ($AppName in @('Local Coding Agent','local-coding-agent-desktop')) {
        $CanaryDirectory = Join-Path $env:APPDATA $AppName
        New-Item -ItemType Directory -Path $CanaryDirectory -Force | Out-Null
        $Canary = Join-Path $CanaryDirectory ('v10-uninstall-canary-'+[guid]::NewGuid().ToString('N')+'.txt')
        'owned CI data must survive uninstall' | Set-Content -LiteralPath $Canary
        $DefaultDataCanaries += $Canary
    }
}
if ($Uninstaller) {
    $UninstallProcess = Start-Process -FilePath $Uninstaller.FullName -ArgumentList "/S" -PassThru -Wait -WindowStyle Hidden
    if ($UninstallProcess.ExitCode -ne 0) { throw "Silent uninstall exited with code $($UninstallProcess.ExitCode)." }
}
if (-not (Test-Path $RetainedData)) { throw 'Uninstall removed isolated application data.' }
foreach ($Canary in $DefaultDataCanaries) {
    if (-not (Test-Path -LiteralPath $Canary)) { throw 'Uninstall removed default-profile personal data on isolated CI runner.' }
    Remove-Item -LiteralPath $Canary
}
@{isolated_data_retained=$true;default_profile_data_checked=($DefaultDataCanaries.Count -gt 0);default_profile_canaries_retained=$DefaultDataCanaries.Count} | ConvertTo-Json | Set-Content (Join-Path $RepoRoot 'build\packaged-uninstall-smoke.json')
Remove-BuildArtifact $InstallDir

Write-Host "[11/11] Write and verify SHA256 checksums..."
$ChecksumLines = @(Get-Content $ChecksumFile | Where-Object { $_.Trim() })
if ($ChecksumLines.Count -ne 2) { throw "SHA256SUMS.txt must contain exactly Setup and Portable." }
foreach ($Line in $ChecksumLines) {
    if ($Line -notmatch '^([0-9a-f]{64})  (.+)$') { throw "Invalid checksum line: $Line" }
    $Expected = $Matches[1]
    $FileName = $Matches[2]
    $Target = Join-Path (Split-Path $ChecksumFile -Parent) $FileName
    if (-not (Test-Path $Target)) { throw "Checksum target missing: $Target" }
    $Actual = (Get-FileHash $Target -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Actual -ne $Expected) { throw "Checksum verification failed for $FileName." }
}
Write-Host "SHA256 verification: passed"

Write-Host ""
Write-Host "Installer: $Installer"
Write-Host "Portable:  $Portable"
Write-Host "Agent:     $BundledAgent"
Write-Host "Checksums: $ChecksumFile"
if ($RegressionFailures.Count) { throw ($RegressionFailures -join [Environment]::NewLine) }
Write-Host "===== WINDOWS PACKAGE BUILD PASSED ====="
