param(
  [string]$BaseUrl = $env:LCA_OLLAMA_BASE_URL,
  [string]$Model = $env:LCA_OLLAMA_MODEL,
  [int]$TimeoutSeconds = 600,
  [switch]$SkipModel
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
if (-not $BaseUrl) { $BaseUrl = "http://127.0.0.1:11434" }
if (-not $Model) { $Model = "gemma4:31b" }
$args = @((Join-Path $repo "scripts\validation\opencode\p3-real-model.cjs"), "--base-url", $BaseUrl, "--model", $Model, "--timeout", "$TimeoutSeconds")
if ($SkipModel) { $args += "--skip-model" }
node @args
exit $LASTEXITCODE
