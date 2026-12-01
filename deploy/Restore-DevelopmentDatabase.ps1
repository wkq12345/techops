[CmdletBinding()]
param([Parameter(Mandatory)][string]$Archive)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$archivePath = (Resolve-Path -LiteralPath $Archive).Path
$targets = @('--context', 'desktop-linux', 'compose', '--project-directory', $root,
    '--env-file', (Join-Path $root '.env.dev'), '-f', (Join-Path $root 'compose.dev.yml'))
$temporaryDump = "/tmp/techops-restore-$([guid]::NewGuid().ToString('N')).dump"

function Invoke-DevDocker {
    & docker @targets @args
    if ($LASTEXITCODE -ne 0) { throw "Development database command failed during $($args[0])." }
}

$identity = Invoke-DevDocker exec -T postgres psql -XAt -U techops_dev -d techops_dev -v ON_ERROR_STOP=1 -c "SELECT current_database(), current_user, (SELECT count(*) FROM pg_tables WHERE schemaname='public')"
if ($identity -ne 'techops_dev|techops_dev|0') {
    throw 'Restore requires an empty techops_dev database. The current database was left intact.'
}
Invoke-DevDocker cp $archivePath "postgres:$temporaryDump"
try {
    Invoke-DevDocker exec -T postgres pg_restore --exit-on-error --single-transaction --no-owner --no-privileges -U techops_dev -d techops_dev $temporaryDump
} finally {
    Invoke-DevDocker exec -T postgres rm -f -- $temporaryDump
}
