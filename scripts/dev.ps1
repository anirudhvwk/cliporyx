# Development launcher. The owner-facing single-process launcher is Start-Cliporyx.cmd.
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location -LiteralPath $root
$api = $null
try {
  & npm.cmd run build --workspace=@open-stream-clipper/contracts
  if ($LASTEXITCODE -ne 0) { throw "Contract build failed." }
  $port = if ($env:OSC_API_PORT) { [int]$env:OSC_API_PORT } else { 4010 }
  $healthUrl = "http://127.0.0.1:$port/api/v1/health"
  $health = try { Invoke-RestMethod $healthUrl -TimeoutSec 20 } catch { $null }
  if (!$health) {
    $logFolder = Join-Path $env:LOCALAPPDATA 'OpenStreamClipper/logs'
    New-Item -Type Directory -Force $logFolder | Out-Null
    $api = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList 'node_modules/tsx/dist/cli.mjs apps/api/src/server.ts' -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput "$logFolder/dev-api.log" -RedirectStandardError "$logFolder/dev-api-error.log"
    for ($i=0; $i -lt 40 -and !$health; $i++) {
      if ($api.HasExited) { throw "API exited. See $logFolder/dev-api-error.log" }
      Start-Sleep -Milliseconds 250
      $health = try { Invoke-RestMethod $healthUrl -TimeoutSec 20 } catch { $null }
    }
  }
  if ($health.service -ne 'open-stream-clipper-api') { throw "Cliporyx API unavailable at $healthUrl." }
  if (!$health.engineCapabilities) { Write-Warning 'Python engine unavailable. Check engine/python/.venv and FFmpeg.' }
  & npm.cmd run dev --workspace=@open-stream-clipper/studio
} finally {
  if ($api -and !$api.HasExited) { Stop-Process -Id $api.Id }
  Pop-Location
}
