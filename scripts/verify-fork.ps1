<#
.SYNOPSIS
Runs the fork regression suite for Katzeee/multica without touching live agent quotas.

.PARAMETER WithDB
Also verify PostgreSQL migrations and handler claim queries (requires DATABASE_URL or Docker).

.PARAMETER WithDesktop
Also run @multica/desktop tests and typecheck via pnpm.
#>
[CmdletBinding()]
param(
    [switch]$WithDB,
    [switch]$WithDesktop
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$serverDir = Join-Path $repoRoot 'server'

function Invoke-Step {
    param(
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][scriptblock]$Action
    )
    Write-Host "`n==> $Name" -ForegroundColor Cyan
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    & $Action
    $sw.Stop()
    Write-Host ("[OK] {0} ({1:n1}s)" -f $Name, $sw.Elapsed.TotalSeconds) -ForegroundColor Green
}

function Invoke-Checked {
    param(
        [Parameter(Mandatory)][string]$FilePath,
        [Parameter(Mandatory)][string[]]$Arguments,
        [string]$WorkingDirectory = $repoRoot
    )
    Push-Location $WorkingDirectory
    try {
        & $FilePath @Arguments
        if ($LASTEXITCODE -ne 0) {
            throw "Command failed ($LASTEXITCODE): $FilePath $($Arguments -join ' ')"
        }
    } finally {
        Pop-Location
    }
}

function Assert-Matches {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Pattern,
        [Parameter(Mandatory)][string]$Message
    )
    $content = Get-Content -LiteralPath $Path -Raw
    if ($content -notmatch $Pattern) {
        throw "$Message ($Path)"
    }
}

function Assert-NotMatches {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Pattern,
        [Parameter(Mandatory)][string]$Message
    )
    $content = Get-Content -LiteralPath $Path -Raw
    if ($content -match $Pattern) {
        throw "$Message ($Path)"
    }
}

$totalSw = [System.Diagnostics.Stopwatch]::StartNew()

Invoke-Step 'Static fork invariants' {
    $releaseYml = Join-Path $repoRoot '.github\workflows\release.yml'
    Assert-Matches $releaseYml 'registry_owner=\$\{GITHUB_REPOSITORY_OWNER,,\}' 'release.yml must lowercase GITHUB_REPOSITORY_OWNER'
    foreach ($img in @('multica-backend', 'multica-web', 'multica-collab')) {
        Assert-Matches $releaseYml "ghcr\.io/\$\{\{\s*needs\.verify\.outputs\.registry_owner\s*\}\}/$img" "release.yml missing normalized registry_owner for $img"
        Assert-NotMatches $releaseYml "ghcr\.io/\$\{\{\s*github\.repository_owner\s*\}\}/$img" "release.yml still uses raw github.repository_owner for $img"
    }

    $smokeYml = Join-Path $repoRoot '.github\workflows\desktop-smoke.yml'
    Assert-Matches $smokeYml 'windows_x64_candidate:' 'desktop-smoke.yml missing windows_x64_candidate mode'

    $agentSql = Join-Path $serverDir 'pkg\db\queries\agent.sql'
    $agentSqlGo = Join-Path $serverDir 'pkg\db\generated\agent.sql.go'
    foreach ($p in @($agentSql, $agentSqlGo)) {
        Assert-Matches $p 'durable_work_dir,\s*t\.branch_name' 'GetLastTaskSession missing durable_work_dir/branch_name columns'
    }

    $composeYml = Join-Path $repoRoot 'docker-compose.selfhost.yml'
    foreach ($varName in @('MULTICA_BACKEND_IMAGE', 'MULTICA_WEB_IMAGE', 'MULTICA_COLLAB_IMAGE', 'MULTICA_IMAGE_TAG')) {
        Assert-Matches $composeYml $varName "docker-compose.selfhost.yml missing $varName"
    }
}

if (-not (Get-Command go -ErrorAction SilentlyContinue)) {
    throw 'go is not in PATH'
}

Invoke-Step 'Go vet on fork-touched packages and entrypoints' {
    Invoke-Checked -FilePath 'go' -WorkingDirectory $serverDir -Arguments @(
        'vet',
        './pkg/agent',
        './internal/daemon',
        './internal/daemon/execenv',
        './internal/handler',
        './pkg/db/generated',
        './cmd/multica',
        './cmd/server'
    )
}

Invoke-Step 'Antigravity Windows stdin transport (offline mocks)' {
    Invoke-Checked -FilePath 'go' -WorkingDirectory $serverDir -Arguments @(
        'test', '-v', '-count=1',
        './pkg/agent',
        '-run', '^(TestAntigravityStdinTransport|TestBuildAntigravityArgs)'
    )
}

Invoke-Step 'Local worktree reuse and isolation (execenv)' {
    Invoke-Checked -FilePath 'go' -WorkingDirectory $serverDir -Arguments @(
        'test', '-v', '-count=1',
        './internal/daemon/execenv',
        '-run', '^(TestPrepareLocalWorktreeReuseEnvRoot|TestIsolatedPrepare)'
    )
}

Invoke-Step 'Codex read-only resume and stable worktree path reuse (daemon)' {
    Invoke-Checked -FilePath 'go' -WorkingDirectory $serverDir -Arguments @(
        'test', '-v', '-count=1',
        './internal/daemon',
        '-run', '^(TestCodexResumeAfterReadOnlyLocalWorktreeTurn|TestLocalWorktreeStablePathResumesCodexAfterReadOnlyTurn|TestRunTask_LocalWorktree|TestResolveWorktreePriorEnvRoot|TestShouldReusePriorLocalWorktreeRootValidation|TestLockReusablePriorLocalWorktreeRoot)'
    )
}

if ($WithDB) {
    Invoke-Step 'PostgreSQL migrations and prior_read_only_worktree_dir claim test' {
        $prevDbUrl = $env:DATABASE_URL
        $containerId = $null
        try {
            if (-not $env:DATABASE_URL) {
                if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
                    throw '-WithDB requires DATABASE_URL or docker in PATH'
                }
                $containerName = "multica-verify-pg-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
                $containerId = (& docker run -d --rm --name $containerName -e POSTGRES_USER=multica -e POSTGRES_PASSWORD=multica -e POSTGRES_DB=multica_test -p 127.0.0.1::5432 postgres:17-alpine).Trim()
                if ($LASTEXITCODE -ne 0 -or -not $containerId) {
                    throw 'Failed to start ephemeral Postgres container'
                }
                $portLine = (& docker port $containerId 5432/tcp | Select-Object -First 1).Trim()
                $hostPort = ($portLine -split ':')[-1]
                for ($i = 0; $i -lt 30; $i++) {
                    & docker exec $containerId pg_isready -U multica -d multica_test *> $null
                    if ($LASTEXITCODE -eq 0) { break }
                    Start-Sleep -Seconds 1
                }
                if ($LASTEXITCODE -ne 0) {
                    throw 'Ephemeral Postgres did not become ready in time'
                }
                $env:DATABASE_URL = "postgres://multica:multica@127.0.0.1:$hostPort/multica_test?sslmode=disable"
            }

            Invoke-Checked -FilePath 'go' -WorkingDirectory $serverDir -Arguments @(
                'test', '-v', '-count=1',
                './internal/handler',
                '-run', '^TestClaimTask_IssuePriorSessionRuntimeGuard$'
            )
        } finally {
            $env:DATABASE_URL = $prevDbUrl
            if ($containerId) {
                & docker rm -f $containerId *> $null
            }
        }
    }
}

if ($WithDesktop) {
    if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
        throw '-WithDesktop requires pnpm in PATH'
    }
    Invoke-Step 'Desktop package tests and typecheck' {
        Invoke-Checked -FilePath 'pnpm' -WorkingDirectory $repoRoot -Arguments @('--filter', '@multica/desktop', 'test')
        Invoke-Checked -FilePath 'pnpm' -WorkingDirectory $repoRoot -Arguments @('--filter', '@multica/desktop', 'typecheck')
    }
}

$totalSw.Stop()
Write-Host ("`nAll fork verification checks passed in {0:n1}s." -f $totalSw.Elapsed.TotalSeconds) -ForegroundColor Green
