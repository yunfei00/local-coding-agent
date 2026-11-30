[CmdletBinding(SupportsShouldProcess=$true, ConfirmImpact='High')]
param(
    [Parameter(Mandatory=$true)][string]$DataDir,
    [switch]$ConfirmOffline
)
$ErrorActionPreference = 'Stop'
if (-not $ConfirmOffline) {
    throw '请先重启 Windows，并在启动任何 Agent 前执行恢复。确认所有相关进程已停止后，显式传入 -ConfirmOffline。'
}
$root = Get-Item -LiteralPath $DataDir
if (-not $root.PSIsContainer) { throw '数据目录无效。' }
$lock = Join-Path $root.FullName 'engine-execution.lock'
if (-not (Test-Path -LiteralPath $lock)) { Write-Host '没有残留执行锁。'; return }
$item = Get-Item -LiteralPath $lock -Force
if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw '锁路径不是普通目录，拒绝恢复。'
}
$owner = Join-Path $lock 'owner'
if (Test-Path -LiteralPath $owner -PathType Leaf) {
    $record = Get-Content -LiteralPath $owner -Raw
    if ($record -match '^([1-9][0-9]{0,9}):[a-f0-9]{32}$') {
        $ownerId = [long]$Matches[1]
        if ($ownerId -le [int]::MaxValue -and (Get-Process -Id ([int]$ownerId) -ErrorAction SilentlyContinue)) {
            throw '锁所属 PID 仍存在（可能已复用），拒绝恢复。'
        }
    }
}
if (Get-Process -Name electron,opencode,LocalCodingAgent,lca-agent -ErrorAction SilentlyContinue) {
    throw '检测到可能相关的运行进程，拒绝恢复。'
}
$backup = 'engine-execution.lock.recovered-' + [Guid]::NewGuid().ToString('N')
if ($PSCmdlet.ShouldProcess($lock, "Rename to $backup")) {
    Rename-Item -LiteralPath $lock -NewName $backup -ErrorAction Stop
    Write-Host "已保留旧锁：$(Join-Path $root.FullName $backup)"
}
