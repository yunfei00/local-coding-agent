# Independent S0-B fixture probe. Requires Node x64, Git, Python >=3.11;
# no npm dependencies, external model, company files or existing user config.
[CmdletBinding()]
param(
    [string]$OpenCodeBinary,
    [string]$Python
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows S0-B native acceptance cannot run on this platform.' }
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
if (-not $Python) {
    if (Get-Command py.exe -ErrorAction SilentlyContinue) {
        $Python = (& py.exe -3 -c "import sys; print(sys.executable)").Trim()
    } elseif (Get-Command python.exe -ErrorAction SilentlyContinue) {
        $Python = (Get-Command python.exe).Source
    } else { throw 'Python 3.11+ x64 required' }
}
if (-not $OpenCodeBinary) {
    $OpenCodeBinary = Join-Path $root 'build/opencode-runtime/opencode.exe'
    if (-not (Test-Path -LiteralPath $OpenCodeBinary -PathType Leaf)) {
        throw 'Provide the SHA-pinned OpenCode executable from the previous isolated validation, or run scripts/dev/prepare-opencode.ps1 first.'
    }
}
$OpenCodeBinary = (Resolve-Path -LiteralPath $OpenCodeBinary).Path
$Python = (Resolve-Path -LiteralPath $Python).Path
if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { throw 'Node.js 22.12+ x64 required' }
$prior = $env:LCA_P0_PYTHON
try {
    $env:LCA_P0_PYTHON = $Python
    & node.exe (Join-Path $PSScriptRoot 'probe.cjs') $OpenCodeBinary
    $code = $LASTEXITCODE
} finally {
    $env:LCA_P0_PYTHON = $prior
}
exit $code
