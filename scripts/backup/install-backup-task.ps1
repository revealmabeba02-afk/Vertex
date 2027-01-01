# Installs a daily Windows scheduled task that runs Vertex's local file backup.
# This backs up the working tree (including local .env files) to
# C:\Users\respo\Vertex-Backups under the same Windows user profile.
# It does NOT back up Supabase production data; use vertex-db-export.ps1 with
# owner approval for database exports.

param(
    [string]$TaskName = "Vertex-Daily-File-Backup",
    [string]$RunAt = "18:30",
    [switch]$Remove
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$backupScript = Join-Path $PSScriptRoot "vertex-backup.ps1"

if ($Remove) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Output "Removed scheduled task: $TaskName"
    exit 0
}

if (-not (Test-Path $backupScript)) {
    throw "Backup script not found: $backupScript"
}

# Validate HH:mm (24h) before registering.
if ($RunAt -notmatch '^\d{2}:\d{2}$') {
    throw "RunAt must be HH:mm in 24-hour format, e.g. 18:30. Got: $RunAt"
}
$hour = [int]$RunAt.Split(':')[0]
$minute = [int]$RunAt.Split(':')[1]
if ($hour -gt 23 -or $minute -gt 59) { throw "Invalid time: $RunAt" }

$powershell = (Get-Command powershell.exe).Source
$arguments = @(
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-File", "`"$backupScript`"",
    "-Label", "scheduled-daily",
    "-Verify"
) -join " "

$action = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory $repoRoot
$trigger = New-ScheduledTaskTrigger -Daily -At $RunAt
$settings = New-ScheduledTaskSettingsSet `
    -StartWhenAvailable `
    -DontStopOnIdleEnd `
    -ExecutionTimeLimit (New-TimeSpan -Hours 1) `
    -RestartCount 2 `
    -RestartInterval (New-TimeSpan -Minutes 15)

# Run only when the owner is logged in; no stored Windows password is needed.
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Principal $principal `
    -Description "Daily Vertex-Reconcile file backup with checksum verification." `
    -Force | Out-Null

Write-Output "Installed scheduled task '$TaskName' at $RunAt daily."
Write-Output "Script: $backupScript"
Write-Output "Backups: C:\Users\respo\Vertex-Backups"
Write-Output "Remove with: powershell -File `"$PSCommandPath`" -Remove"
