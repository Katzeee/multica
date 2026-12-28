<#
.SYNOPSIS
Runs the fork regression suite for Katzeee/multica without touching live agent quotas.

.PARAMETER WithDB
Run database tests on a migrated, disposable test DATABASE_URL or a fresh Docker PostgreSQL instance.

.PARAMETER WithDesktop
Run the fork UI and desktop tests and typechecks via pnpm.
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
    $content = Get-Content -LiteralPath $Path -Raw -Encoding UTF8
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
    $content = Get-Content -LiteralPath $Path -Raw -Encoding UTF8
    if ($content -match $Pattern) {
        throw "$Message ($Path)"
    }
}

# A filtered go test can exit successfully with zero tests, even when
# TestMain skipped the entire package. Require every named case to pass.
function Invoke-ForkGoTests {
    param(
        [Parameter(Mandatory)][string]$Package,
        [Parameter(Mandatory)][string[]]$Tests,
        [string]$Subtests = '',
        [int]$ExpectedSubtests = 0
    )
    $filter = '^(' + ($Tests -join '|') + ')$' + $Subtests
    Push-Location $serverDir
    try {
        $lines = @(& go test -count=1 -v $Package -run $filter)
        if ($LASTEXITCODE -ne 0) {
            $lines | Write-Host
            throw "Go tests failed in $Package"
        }
        foreach ($test in $Tests) {
            if (-not ($lines -cmatch "^--- PASS: $test ")) {
                throw "Missing or skipped test in $Package - $test"
            }
        }
        if ($ExpectedSubtests -and @($lines -match '^\s+--- PASS: ').Count -ne $ExpectedSubtests) {
            throw "Expected $ExpectedSubtests passing subtests in $Package for $filter"
        }
        $lines -match '^\s*--- PASS: ' | Write-Host
    } finally {
        Pop-Location
    }
}

function Invoke-ForkVitest {
    param(
        [Parameter(Mandatory)][string]$Package,
        [Parameter(Mandatory)][hashtable]$Suites
    )
    $report = [IO.Path]::GetTempFileName()
    try {
        $patterns = @($Suites.Values | ForEach-Object { $_ })
        $cli = @('--filter', $Package, 'exec', 'vitest', 'run') + @($Suites.Keys) +
            @('-t', ($patterns -join '|'), '--reporter=default', '--reporter=json', '--outputFile.json', $report)
        Invoke-Checked -FilePath 'pnpm' -Arguments $cli
        $result = Get-Content -LiteralPath $report -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($file in $Suites.Keys) {
            $suite = @($result.testResults | Where-Object { $_.name.Replace('\', '/').EndsWith("/$file") })
            if ($suite.Count -ne 1) { throw "Missing or ambiguous test file in $Package - $file" }
            $passed = @($suite[0].assertionResults | Where-Object status -eq 'passed' | ForEach-Object fullName)
            foreach ($pattern in $Suites[$file]) {
                if (-not ($passed -match $pattern)) { throw "No passing test for $pattern in $file" }
            }
        }
    } finally {
        Remove-Item -LiteralPath $report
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

    Assert-Matches $releaseYml 'registry_owner:\s*\$\{\{\s*steps\.release_meta\.outputs\.registry_owner' 'verify job must expose the normalized owner'
    $smokeYml = Join-Path $repoRoot '.github\workflows\desktop-smoke.yml'
    Assert-Matches $smokeYml 'windows_x64_candidate:' 'desktop-smoke.yml missing windows_x64_candidate mode'

    Assert-Matches $smokeYml 'inputs\.windows_x64_candidate\s*&&\s*''--x64''.*--publish never' 'candidate build must be x64 and unpublished'
    Assert-Matches $smokeYml 'Get-FileHash .* -Algorithm SHA256' 'candidate digest missing'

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
        'vet', './pkg/agent', './pkg/protocol', './internal/daemon',
        './internal/handler', './internal/service', './pkg/db/generated',
        './cmd/migrate', './cmd/multica', './cmd/server'
    )
}

Invoke-Step 'Antigravity arguments and Windows stdin transport (offline mocks)' {
    Invoke-ForkGoTests './pkg/agent' @(
        'TestBuildAntigravityArgsBasic',
        'TestBuildAntigravityArgsModel',
        'TestBuildAntigravityArgsNoCapUsesLargePrintTimeout',
        'TestBuildAntigravityArgsResume',
        'TestBuildAntigravityArgsFiltersBlockedCustomArgs',
        'TestBuildAntigravityArgsAddsMcpDir'
    )
    if ($env:OS -eq 'Windows_NT') {
        Invoke-ForkGoTests './pkg/agent' 'TestAntigravityStdinTransport' -ExpectedSubtests 3
    } else {
        Write-Warning 'The Antigravity stdin transport requires Windows.'
    }
}

Invoke-Step 'Local shell action execution' {
    Invoke-ForkGoTests './internal/daemon' @(
        'TestShellActionService_StreamsOutputAndSucceeds',
        'TestShellActionService_FallbackWorkDir',
        'TestShellActionService_CancelsRunningCommand'
    )
}

if ($WithDB) {
    Invoke-Step 'Session delivery, project shell actions, private projects and migration safety' {
        $prevDbUrl = $env:DATABASE_URL
        $containerId = $null
        try {
            if (-not $prevDbUrl) {
                $password = [guid]::NewGuid().ToString('N')
                $containerId = & docker run -d --rm --tmpfs /var/lib/postgresql/data -e POSTGRES_USER=multica -e "POSTGRES_PASSWORD=$password" -e POSTGRES_DB=multica_test -p 127.0.0.1::5432 postgres:17-alpine
                if ($LASTEXITCODE -ne 0 -or -not $containerId) {
                    throw 'Failed to start ephemeral Postgres container'
                }
                $portLine = & docker port $containerId 5432/tcp
                if ($LASTEXITCODE -ne 0 -or $portLine -notmatch '^127\.0\.0\.1:(\d+)$') {
                    throw 'Failed to find the local Postgres port'
                }
                $hostPort = $Matches[1]
                for ($i = 0; $i -lt 30; $i++) {
                    & docker exec $containerId pg_isready -h 127.0.0.1 -U multica -d multica_test *> $null
                    if ($LASTEXITCODE -eq 0) { break }
                    Start-Sleep -Seconds 1
                }
                if ($LASTEXITCODE -ne 0) {
                    throw 'Ephemeral Postgres did not become ready in time'
                }
                $env:DATABASE_URL = "postgres://multica:$password@127.0.0.1:$hostPort/multica_test?sslmode=disable"
                # Only migrate a database this script created.
                Invoke-Checked -FilePath 'go' -WorkingDirectory $serverDir -Arguments @('run', './cmd/migrate', 'up') | Out-Null
            }

            Invoke-ForkGoTests './internal/migrations' @(
                'TestMigrationNumericPrefixesAreUnique',
                'TestMigrationFilesHaveMatchingDirections',
                'TestMigrationsNoForeignKeysOrCascades',
                'TestMigrationsIndexesUseConcurrently',
                'TestConcurrentIndexMigrationsAreSingleStatement'
            )
            Invoke-ForkGoTests './cmd/migrate' @(
                'TestConcurrentIndexCleanupsMatchTheirMigrations',
                'TestEveryConcurrentUpBuildHasCleanup',
                'TestProjectShellActionRenumberPreservesHistory'
            )
            Invoke-ForkGoTests './internal/handler' @(
                'TestApplyForceFreshCommentAgentTriggers',
                'TestCommentForceFreshSession_PreviewCreateAndClaimPreservesWorkdir',
                'TestCommentForceFreshSession_DelayedDelivery',
                'TestValidateShellActionRequest',
                'TestEffectiveShellActionRunStatus',
                'TestResolveIssueWorkDirOnDaemon',
                'TestProjectShellActionRunRoundTrip',
                'TestWorkspaceDeletionManifestCoversPublicSchema'
            )
            Invoke-ForkGoTests './cmd/server' @(
                'TestRegisterListeners_PrivateProjectEventsReachOnlyItsAudience',
                'TestEveryRouteByProjectObjectIDHidesPrivateProjects'
            ) -Subtests '/^[A-Z]+_$/^api$/^projects$/^\{id\}$/^shell-action' -ExpectedSubtests 8
        } finally {
            $env:DATABASE_URL = $prevDbUrl
            if ($containerId) {
                Invoke-Checked -FilePath 'docker' -Arguments @('stop', '--time', '5', $containerId) | Out-Null
            }
        }
    }
}

if ($WithDesktop) {
    Invoke-Step 'Fork UI, desktop IPC and typechecks' {
        Invoke-ForkVitest '@multica/core' @{
            'agents/fresh-session-policy.test.ts' = 'fresh-session-policy'
            'api/client.test.ts' = @('forwards force_fresh_agent_ids', 'handles malformed shell action')
            'issues/mutations.test.tsx' = 'preserves fresh recipients and the idempotency key'
            'issues/run-steering.test.ts' = 'start_fresh'
            'issues/workdir.test.ts' = @('findLocalDirectoryPath', 'resolveLocalIssueDirectoryTarget')
        }
        Invoke-ForkVitest '@multica/views' @{
            'agents/components/inspector/fresh-session-idle-field.test.tsx' = 'FreshSessionIdleField'
            'issues/components/comment-composers.test.tsx' = 'activates lazy reply and comment shells'
            'issues/components/comment-trigger-chips.test.tsx' = 'offers Start new session'
            'issues/components/issue-detail.test.tsx' = @('pins the reply and yields the bottom composer for a long comment thread', 'pins the reply and yields the bottom composer for a long run thread')
            'issues/components/quick-actions-section.test.tsx' = @('runs a project shell action', 'opens the running shell log')
            'issues/hooks/use-issue-timeline.test.tsx' = 'recovers failed comments via retry'
            'issues/components/use-sticky-thread-reply.test.ts' = 'computeStickyThreadReply'
            'projects/components/project-resources-local-directory.test.tsx' = 'offers Open in Explorer'
            'projects/components/project-shell-actions.test.tsx' = 'ProjectShellActionsSection'
            'projects/components/use-open-local-directory.test.tsx' = 'Open local directory helpers'
        }
        Invoke-ForkVitest '@multica/desktop' @{
            'src/main/local-directory.test.ts' = 'local directory open IPC'
        }
        foreach ($package in @('@multica/core', '@multica/views', '@multica/desktop')) {
            Invoke-Checked -FilePath 'pnpm' -Arguments @('--filter', $package, 'typecheck')
        }
    }
}

$totalSw.Stop()
Write-Host ("`nAll fork verification checks passed in {0:n1}s." -f $totalSw.Elapsed.TotalSeconds) -ForegroundColor Green
