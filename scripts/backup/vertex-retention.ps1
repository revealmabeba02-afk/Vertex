# Vertex Backup Retention Script
# Keeps 7 daily, 4 weekly, 3 monthly recovery points.
# Never deletes the last verified backup.
# Usage: .\vertex-retention.ps1 [-DryRun]

param(
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$backupRoot = "C:\Users\respo\Vertex-Backups"
$historyPath = Join-Path $backupRoot "backup-history.json"

if (-not (Test-Path $backupRoot)) { Write-Output "No backup root"; exit 0 }

# Load history to find last verified backup
$lastVerified = $null
if (Test-Path $historyPath) {
    $history = Get-Content $historyPath | ConvertFrom-Json
    if ($history -isnot [array]) { $history = @($history) }
    $lastVerified = $history | Where-Object { $_.verified -eq $true } | Sort-Object timestamp -Descending | Select-Object -First 1
}

# Get all backup directories
$backups = Get-ChildItem -Path $backupRoot -Directory | Where-Object { $_.Name -like "Vertex-Reconcile_*" } | Sort-Object LastWriteTime -Descending

$now = Get-Date
$keep = @()

# Daily: keep all from last 7 days
$daily = $backups | Where-Object { ($now - $_.LastWriteTime).Days -lt 7 }
$keep += $daily

# Weekly: for 8-30 days, keep newest per week (max 4)
$weeklyCandidates = $backups | Where-Object { ($now - $_.LastWriteTime).Days -ge 7 -and ($now - $_.LastWriteTime).Days -lt 30 }
$weeklyGroups = $weeklyCandidates | Group-Object { [math]::Floor(($now - $_.LastWriteTime).Days / 7) }
foreach ($g in $weeklyGroups | Select-Object -First 4) {
    $keep += ($g.Group | Sort-Object LastWriteTime -Descending | Select-Object -First 1)
}

# Monthly: for >30 days, keep newest per month (max 3)
$monthlyCandidates = $backups | Where-Object { ($now - $_.LastWriteTime).Days -ge 30 }
$monthlyGroups = $monthlyCandidates | Group-Object { $_.LastWriteTime.ToString("yyyy-MM") }
foreach ($g in $monthlyGroups | Select-Object -First 3) {
    $keep += ($g.Group | Sort-Object LastWriteTime -Descending | Select-Object -First 1)
}

# Always keep last verified backup
if ($lastVerified) {
    $lvPath = $lastVerified.path
    $lvDir = Get-ChildItem -Path $backupRoot -Directory | Where-Object { $_.FullName -eq $lvPath }
    if ($lvDir -and -not ($keep | Where-Object { $_.FullName -eq $lvDir.FullName })) {
        $keep += $lvDir
    }
}

$keepPaths = $keep | Select-Object -ExpandProperty FullName -Unique
$delete = $backups | Where-Object { -not ($keepPaths -contains $_.FullName) }

Write-Output "Keeping $($keepPaths.Count) backups, deleting $($delete.Count)"
foreach ($d in $delete) {
    if ($DryRun) {
        Write-Output "DRYRUN would delete: $($d.FullName)"
    } else {
        Remove-Item $d.FullName -Recurse -Force
        Write-Output "Deleted: $($d.FullName)"
    }
}

Write-Output "Retention complete. Kept: $($keepPaths.Count)"