param([switch]$AllowExternalTransfer, [string]$OutputPath)
$ErrorActionPreference = 'Stop'
if (-not $AllowExternalTransfer) { throw 'Pass -AllowExternalTransfer to authorize synthetic metadata transfer to the configured AI gateway.' }
$verifier = Join-Path $PSScriptRoot 'verify-ai.mjs'
$arguments = @($verifier, '--allow-external-transfer')
if ($OutputPath) { $arguments += @('--output', $OutputPath) }
& node @arguments
if ($LASTEXITCODE -ne 0) { throw 'AI qualification failed. Review the recorded provenance, fallback and visual differences.' }
