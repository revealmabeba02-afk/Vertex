# Vertex Backup Script
# Creates timestamped, versioned backups of the Vertex-Reconcile working directory.
# Usage: .\vertex-backup.ps1 [-Label "pre-deploy"] [-Verify]

param(
    [string]$Label = "auto",
    [switch]$Verify
)

$ErrorActionPreference = "Stop"
$timestamp = Get-Date -Format "yyyy-MM-dd_HH-mm-ss"
$backupRoot = "C:\Users\respo\Vertex-Backups"
$sourceDir = "C:\Users\respo\Documents\Vertex-Reconcile"
$backupName = "Vertex-Reconcile_${timestamp}_${Label}"
$backupPath = Join-Path $backupRoot $backupName

# Create backup root if needed
if (-not (Test-Path $backupRoot)) {
    New-Item -ItemType Directory -Force -Path $backupRoot | Out-Null
}

# Create backup directory
New-Item -ItemType Directory -Force -Path $backupPath | Out-Null

# Copy all files except node_modules, .git, and temp files
$excludeDirs = @("node_modules", ".git", ".agent-events.local.json")
$excludeFiles = @("*.log", "*.tmp")

Get-ChildItem -Path $sourceDir -Recurse -File | Where-Object {
    $relativePath = $_.FullName.Substring($sourceDir.Length + 1)
    $skip = $false
    foreach ($dir in $excludeDirs) {
        if ($relativePath -like "$dir\*" -or $relativePath -eq $dir) { $skip = $true; break }
    }
    if (-not $skip) {
        foreach ($pattern in $excludeFiles) {
            if ($_.Name -like $pattern) { $skip = $true; break }
        }
    }
    -not $skip
} | ForEach-Object {
    $relativePath = $_.FullName.Substring($sourceDir.Length + 1)
    $destPath = Join-Path $backupPath $relativePath
    $destDir = Split-Path $destPath -Parent
    if (-not (Test-Path $destDir)) {
        New-Item -ItemType Directory -Force -Path $destDir | Out-Null
    }
    Copy-Item $_.FullName $destPath -Force
}

# Generate manifest
$manifest = @{
    timestamp = $timestamp
    label = $Label
    source = $sourceDir
    path = $backupPath
    files = (Get-ChildItem -Path $backupPath -Recurse -File).Count
    sizeBytes = (Get-ChildItem -Path $backupPath -Recurse -File | Measure-Object -Property Length -Sum).Sum
    gitCommit = (git -C $sourceDir rev-parse HEAD 2>$null)
    gitBranch = (git -C $sourceDir branch --show-current 2>$null)
}

$manifestPath = Join-Path $backupPath "backup-manifest.json"
$manifest | ConvertTo-Json -Depth 3 | Set-Content $manifestPath -Encoding UTF8

# Generate checksums
$checksums = @{}
Get-ChildItem -Path $backupPath -Recurse -File | ForEach-Object {
    $relativePath = $_.FullName.Substring($backupPath.Length + 1)
    $hash = (Get-FileHash $_.FullName -Algorithm SHA256).Hash
    $checksums[$relativePath] = $hash
}
$checksumPath = Join-Path $backupPath "backup-checksums.json"
$checksums | ConvertTo-Json -Depth 3 | Set-Content $checksumPath -Encoding UTF8

# Verify if requested
if ($Verify) {
    $verifyResult = & (Join-Path $PSScriptRoot "vertex-verify.ps1") -BackupPath $backupPath
    if (-not $verifyResult) {
        Write-Error "Backup verification failed!"
        exit 1
    }
}

# Update backup history
$historyPath = Join-Path $backupRoot "backup-history.json"
$history = @()
if (Test-Path $historyPath) {
    $history = Get-Content $historyPath | ConvertFrom-Json
    if ($history -isnot [array]) { $history = @($history) }
}
$history += @{
    timestamp = $timestamp
    label = $Label
    path = $backupPath
    files = $manifest.files
    sizeBytes = $manifest.sizeBytes
    gitCommit = $manifest.gitCommit
    verified = $Verify.IsPresent
}
$history | ConvertTo-Json -Depth 3 | Set-Content $historyPath -Encoding UTF8

Write-Output "BACKUP COMPLETE: $backupPath"
Write-Output "Files: $($manifest.files), Size: $([math]::Round($manifest.sizeBytes / 1MB, 2)) MB"
Write-Output "Git commit: $($manifest.gitCommit)"