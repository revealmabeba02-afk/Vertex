<#
.SYNOPSIS
  Run the Vertex backend against STAGING Supabase locally, optionally exposed
  through a free Cloudflare quick tunnel. No Render, no card, no production
  credentials.

.DESCRIPTION
  Reads server/.env.staging.local (gitignored; create it yourself, never
  commit it, never paste its values in chat) into the process environment -
  real process env wins over server/.env in server.js, so production config
  in .env cannot leak into this run. Unknown/missing keys are reported by
  name only.

  Usage:
    powershell -File scripts/run-staging-local.ps1            # backend only (port 8778)
    powershell -File scripts/run-staging-local.ps1 -Tunnel    # backend + trycloudflare URL

  Required keys in .env.staging.local (staging values ONLY):
    SUPABASE_URL=https://wdiiuuopujutpexbwvjm.supabase.co
    SUPABASE_ANON_KEY=<staging anon key from Supabase dashboard>
    ADMIN_EMAIL=revealmabeba02@gmail.com
    CREDIT_FULFILL_SECRET=<the staging secret generated for vertex-test>
    ADMIN_PIN=<any long random string>
    ADMIN_ENTRY_KEY=<any long random string>
    COMMAND_PROXY_SECRET=<any long random string>
    FXSYNAPSE_API_KEY=<your key, only if you accept test scans spending quota>
    GROQ_API_KEY=<your key, only if you accept test scans spending quota>
#>
param([switch]$Tunnel)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$stagingEnv = Join-Path $root "server\.env.staging.local"

if (-not (Test-Path $stagingEnv)) {
  Write-Host "Missing $stagingEnv - create it with STAGING values only (see header of this script). Production .env is NOT used as a fallback."
  exit 1
}

# Load staging env into THIS process only; values are never printed.
$loaded = @()
foreach ($line in Get-Content $stagingEnv) {
  if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$' -and -not $line.Trim().StartsWith("#")) {
    $k = $Matches[1]; $v = $Matches[2].Trim().Trim('"').Trim("'")
    [Environment]::SetEnvironmentVariable($k, $v, "Process")
    $loaded += $k
  }
}
Write-Host "Loaded staging keys (names only): $($loaded -join ', ')"

# Isolation fix: dotenv in server.js fills MISSING vars from the production
# .env file. Force these three to the staging file's values so production
# credentials can never leak into a staging run by fallback. NOTE: setting a
# Windows env var to "" DELETES it (which would re-enable the fallback), so
# absent/empty staging values are forced to a single space instead - dotenv
# sees the variable as present, and the server trims it to "" and fails
# closed (FXSynapse FATAL) rather than borrowing production credentials.
foreach ($k in @("FXSYNAPSE_API_KEY", "GROQ_API_KEY", "SUPPORT_FULFILL_SECRET", "TWELVEDATA_API_KEY")) {
  $v = [Environment]::GetEnvironmentVariable($k, "Process")
  if ($null -eq $v -or $v.Trim() -eq "") { [Environment]::SetEnvironmentVariable($k, " ", "Process") }
}

# Safety rails: refuse anything that looks like production config.
$url = [Environment]::GetEnvironmentVariable("SUPABASE_URL", "Process")
if ($url -notmatch 'wdiiuuopujutpexbwvjm') {
  Write-Host "REFUSING TO START: SUPABASE_URL is not the staging project."
  exit 1
}
$env:PORT = "8778"
$env:NODE_ENV = "development"
$env:COMMAND_PORT = "3002"

$serverDir = Join-Path $root "server"
$backend = Start-Process -FilePath "node" -ArgumentList "server.js" -WorkingDirectory $serverDir -NoNewWindow -PassThru
Write-Host "Staging backend starting (pid $($backend.Id)) on http://127.0.0.1:8778"

if ($Tunnel) {
  $cf = Get-Command cloudflared -ErrorAction SilentlyContinue
  if ($null -eq $cf) {
    Write-Host "cloudflared not found - backend only."
  }
  if ($null -ne $cf) {
    Write-Host "Starting quick tunnel (free, no account): watch for trycloudflare.com URL"
    cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8778
  }
}
if (-not $Tunnel) {
  Write-Host "Backend running. Press Ctrl+C to stop."
  $backend.WaitForExit()
}
