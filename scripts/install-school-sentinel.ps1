# Installs read-only twice-daily school-hours readiness checks.
# No deploys, SQL, payments, customer messages or secret values.
# Reports go to C:\Users\respo\Vertex-Backups\readiness\latest.md

param(
    [string]$TaskName = "Vertex-School-Readiness",
    [switch]$Remove
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$checkScript = Join-Path $PSScriptRoot "school-readiness-check.js"

if ($Remove) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Output "Removed scheduled task: $TaskName"
    exit 0
}

if (-not (Test-Path $checkScript)) { throw "Sentinel script not found: $checkScript" }
$node = (Get-Command node.exe).Source
$arguments = "`"$checkScript`""

$action = New-ScheduledTaskAction -Execute $node -Argument $arguments -WorkingDirectory $repoRoot
$triggers = @(
    (New-ScheduledTaskTrigger -Daily -At "07:15"),
    (New-ScheduledTaskTrigger -Daily -At "15:30")
)
$settings = New-ScheduledTaskSettingsSet `
    -StartWhenAvailable `
    -DontStopOnIdleEnd `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 20) `
    -RestartCount 1 `
    -RestartInterval (New-TimeSpan -Minutes 10)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $triggers `
    -Settings $settings `
    -Principal $principal `
    -Description "Read-only Vertex school-hours readiness sentinel; writes reports under Vertex-Backups\readiness." `
    -Force | Out-Null

Write-Output "Installed '$TaskName' at 07:15 and 15:30 daily."
Write-Output "Report: C:\Users\respo\Vertex-Backups\readiness\latest.md"
Write-Output "Remove with: powershell -File `"$PSCommandPath`" -Remove"
