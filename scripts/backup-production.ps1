<#
Backs up the production database from Windows. Works in Windows PowerShell 5.1 and later.

  powershell -ExecutionPolicy Bypass -File scripts\backup-production.ps1 -Migrate -Schedule

  (no switch)  make one backup
  -Migrate     then apply new migrations, only if the backup succeeded
  -Schedule    then repeat the backup every day at 21:00 (or at the next sign-in, if the PC was off)
  -NewUrl      ask for the database URL again, e.g. after a password change

The URL is asked for once and stored encrypted for this Windows user. Backups hold personal data:
they stay in %LOCALAPPDATA%\IPOLENS, outside this public repository. Copy them to another
encrypted place now and then, because they are lost together with this PC.
#>
param([switch]$Migrate, [switch]$Schedule, [switch]$NewUrl)

$ErrorActionPreference = 'Stop'
$KeepBackups = 30
$base = if ($env:IPOLENS_BACKUP_HOME) { $env:IPOLENS_BACKUP_HOME } else { Join-Path $env:LOCALAPPDATA 'IPOLENS' }
$backups = Join-Path $base 'backups'
$urlFile = Join-Path $base 'database-url.xml'
$log = Join-Path $base 'backup.log'
New-Item -ItemType Directory -Force -Path $backups | Out-Null

function Write-Log([string]$text) {
  Write-Host $text
  Add-Content -Path $log -Value ('{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $text)
}

function Find-PostgresTool([string]$name) {
  $found = @(Get-Command $name -CommandType Application -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
  if ($env:ProgramFiles) {
    $found += @(Get-ChildItem (Join-Path $env:ProgramFiles 'PostgreSQL\*\bin') -Filter "$name.exe" -Recurse -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
  }
  # The production server is version 17: older tools refuse to dump it.
  foreach ($path in $found) {
    if ((& $path --version) -match '(\d+)\.\d+' -and [int]$Matches[1] -ge 17) { return $path }
  }
  throw "$name 17 or newer was not found. Install the PostgreSQL 17 'Command Line Tools' from https://www.postgresql.org/download/windows/ and run this again."
}

function Get-DatabaseUrl {
  if ($NewUrl -or -not (Test-Path $urlFile)) {
    Write-Host 'Supabase > IPOLENS > Connect > Session pooler: copy the URI and put your database password in it.'
    $secure = Read-Host 'Paste it here (it stays hidden)' -AsSecureString
    $credential = New-Object System.Management.Automation.PSCredential('database', $secure)
    $url = $credential.GetNetworkCredential().Password.Trim()
    if ($url -notmatch '^postgres(ql)?://') { throw 'That is not a Postgres URL (postgresql://...).' }
    if ($url -match '\[YOUR-PASSWORD\]') { throw 'Replace [YOUR-PASSWORD] in the URL with your database password.' }
    if ($url -match ':6543/') { throw 'That is the transaction pooler (port 6543). Use the session pooler, port 5432.' }
    $credential | Export-Clixml -Path $urlFile
    return $url
  }
  return (Import-Clixml -Path $urlFile).GetNetworkCredential().Password.Trim()
}

function New-Backup([string]$url) {
  $pgDump = Find-PostgresTool 'pg_dump'
  $pgRestore = Find-PostgresTool 'pg_restore'
  $file = Join-Path $backups ('ipolens-{0}.dump' -f (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ'))
  $partial = "$file.partial"
  try {
    & $pgDump $url --format=custom --no-owner --no-privileges --schema=public --schema=drizzle "--file=$partial"
    if ($LASTEXITCODE -ne 0) { throw "pg_dump failed (exit code $LASTEXITCODE)." }
    $tables = @(& $pgRestore --list $partial | Where-Object { $_ -match ' TABLE DATA ' }).Count
    if ($LASTEXITCODE -ne 0 -or $tables -lt 20) { throw "The backup is not readable or incomplete ($tables tables)." }
    Move-Item $partial $file
  } finally {
    if (Test-Path $partial) { Remove-Item $partial }
  }
  Write-Log ('Backup OK: {0} ({1:N1} MB, {2} tables)' -f $file, ((Get-Item $file).Length / 1MB), $tables)
  Get-ChildItem $backups -Filter 'ipolens-*.dump' | Sort-Object Name -Descending | Select-Object -Skip $KeepBackups | Remove-Item
}

try {
  $url = Get-DatabaseUrl
  try {
    New-Backup $url
  } catch {
    # A mistyped URL would otherwise be reused silently.
    if ($Migrate -or $Schedule) { Write-Host 'If the URL or password was wrong, run this again with -NewUrl.' }
    throw
  }

  if ($Migrate) {
    $npm = (Get-Command 'npm.cmd', 'npm' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if (-not $npm) { throw 'npm was not found. Install Node.js 22.' }
    $previous = $env:DATABASE_URL
    Push-Location (Split-Path $PSScriptRoot -Parent)
    try {
      if (-not (Test-Path 'drizzle.config.ts')) { throw 'Run the script from the project (scripts\backup-production.ps1).' }
      $env:DATABASE_URL = $url
      & $npm run db:migrate
      if ($LASTEXITCODE -ne 0) { throw "The migration failed (exit code $LASTEXITCODE). Nothing was changed: it runs in one transaction." }
      Write-Log 'Migration OK.'
    } finally {
      $env:DATABASE_URL = $previous
      Pop-Location
    }
  }

  if ($Schedule) {
    # A copy, so the task keeps working whichever branch is checked out.
    $copy = Join-Path $base 'backup-production.ps1'
    Copy-Item $PSCommandPath $copy -Force
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$copy`""
    $trigger = New-ScheduledTaskTrigger -Daily -At '21:00'
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RunOnlyIfNetworkAvailable
    Register-ScheduledTask -TaskName 'IPOLENS database backup' -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
    Write-Log 'Scheduled: every day at 21:00.'
  }
} catch {
  Write-Log "FAILED: $($_.Exception.Message)"
  exit 1
}
