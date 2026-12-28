[CmdletBinding(SupportsShouldProcess, DefaultParameterSetName = 'Install')]
param(
    [Parameter(ParameterSetName = 'Install')][switch]$Replace,
    [Parameter(ParameterSetName = 'Install')][switch]$Update,
    [Parameter(ParameterSetName = 'Validate')][switch]$ValidateOnly,
    [Parameter(ParameterSetName = 'Uninstall')][switch]$Uninstall,
    [string]$ArchivePath,
    [string]$RuntimeRoot = (Join-Path $env:USERPROFILE '.afyx\graph'),
    [switch]$SkipPathUpdate,
    [switch]$Offline,
    [switch]$NoBuildFallback,
    [switch]$AllowDirtySource,
    [switch]$ConfigureMcp,
    [switch]$SkipMcp
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$kitRoot = Split-Path -Parent $PSScriptRoot
$metadataPath = Join-Path $kitRoot 'afyx-graph\afyx-graph.json'
$metadata = Get-Content -Raw -LiteralPath $metadataPath -Encoding utf8 | ConvertFrom-Json
$distributionProductPath = Join-Path $kitRoot 'afyx-graph\engine\scripts\distribution-product.json'
$releaseChannel = if (Test-Path -LiteralPath $distributionProductPath -PathType Leaf) {
    (Get-Content -Raw -LiteralPath $distributionProductPath -Encoding utf8 | ConvertFrom-Json).releaseChannel
} elseif ($metadata.PSObject.Properties['release_channel']) {
    [string]$metadata.release_channel
} else {
    'technical-alpha'
}
. (Join-Path $PSScriptRoot 'lib\AfyxPlatform.ps1')
$target = Get-AfyxGraphTarget
if ($target -ne 'win32-x64') { throw "Afyx Graph prebuilt runtime is unavailable for $target. Minimal and Recommended Kit presets remain available; consumer source compilation is disabled." }
$architecture = switch ($target) {
    'win32-x64' { 'x64' }
    'win32-arm64' { 'arm64' }
    default { throw "Unsupported Windows architecture: $target" }
}
if ($target -ne 'win32-x64') { throw "Afyx Graph prebuilt runtime is unavailable for $target. Minimal and Recommended Kit presets remain available; consumer source compilation is disabled." }
$assetName = "afyx-graph-$target.zip"
$RuntimeRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($RuntimeRoot)
if ($RuntimeRoot -eq [IO.Path]::GetPathRoot($RuntimeRoot)) { throw 'Invalid Graph runtime root' }
$RuntimeRoot = $RuntimeRoot.TrimEnd('\','/')
$current = Join-Path $RuntimeRoot 'current'
$rootMetadata = Join-Path $RuntimeRoot 'metadata.json'
$launcher = Join-Path $current 'bin\afyx-graph.cmd'
$publicBin = Join-Path $RuntimeRoot 'bin'
$publicLauncher = Join-Path $publicBin 'afyx-graph.cmd'
$recoveryRoot = "$RuntimeRoot.afyx-old"
$engineRoot = Join-Path $kitRoot 'afyx-graph\engine'
$contractPath = Join-Path $engineRoot 'scripts\distribution-contract.mjs'
$artifactIdentityTool = Join-Path $kitRoot 'scripts\afyx-graph-artifact.mjs'
$releaseRoot = if ($env:AFYX_GRAPH_RELEASE_ROOT) { $env:AFYX_GRAPH_RELEASE_ROOT } else { Join-Path $engineRoot 'release' }
$diagnosticLog = Join-Path ([System.IO.Path]::GetTempPath()) "afyx-graph-installer-$([guid]::NewGuid().ToString('N')).log"

function Invoke-LoggedNative {
    param([string]$FilePath, [string[]]$Arguments, [string]$FailureMessage)
    $previousPreference = $ErrorActionPreference
    $global:LASTEXITCODE = 0
    try {
        # Windows PowerShell 5.1 treats redirected native stderr as an error record.
        # Let the process finish, then judge the exit code while retaining its diagnostics.
        $ErrorActionPreference = 'Continue'
        & $FilePath @Arguments *>> $diagnosticLog
        $exitCode = $LASTEXITCODE
    } catch {
        throw "$FailureMessage $($_.Exception.Message) Log: $diagnosticLog"
    } finally {
        $ErrorActionPreference = $previousPreference
    }
    if ($exitCode -ne 0) { throw "$FailureMessage Exit code: $exitCode. Log: $diagnosticLog" }
}

function Get-CommandVersion([string]$Name, [string[]]$Arguments = @('--version')) {
    $command = Get-Command $Name -ErrorAction SilentlyContinue
    if (-not $command) { return $null }
    try {
        $output = (& $command.Source @Arguments 2>$null) -join ' '
        if ($LASTEXITCODE -ne 0) { return $null }
        return $output.Trim()
    } catch { return $null }
}

function Get-NodeVersion {
    $raw = Get-CommandVersion 'node' @('--version')
    if (-not $raw) { return $null }
    $match = [regex]::Match($raw, '(\d+)\.(\d+)\.(\d+)')
    if (-not $match.Success) { return $null }
    return [version]::new([int]$match.Groups[1].Value, [int]$match.Groups[2].Value, [int]$match.Groups[3].Value)
}

function Assert-HostRuntime {
    $nodeVersion = Get-NodeVersion
    if (-not $nodeVersion) {
        throw "REQUIRED: Node.js was not found on PATH. Afyx Graph requires $AfyxGraphNodeRequirement. Install it from https://nodejs.org/ and retry."
    }
    if (-not (Test-AfyxGraphNodeVersion $nodeVersion)) {
        throw "REQUIRED: Node.js $nodeVersion is incompatible. Afyx Graph requires $AfyxGraphNodeRequirement."
    }
    return $nodeVersion
}

function Get-SourceRevision {
  if (-not (Test-Path -LiteralPath (Join-Path $kitRoot '.git'))) { return $null }
    $git = Get-Command git -ErrorAction SilentlyContinue
    if (-not $git) { return $null }
    & $git.Source -C $kitRoot rev-parse --is-inside-work-tree *> $null
    if ($LASTEXITCODE -ne 0) { return $null }
    $commit = (& $git.Source -C $kitRoot rev-parse HEAD 2>$null).Trim()
    $branch = ((& $git.Source -C $kitRoot branch --show-current 2>$null) -join '').Trim()
    $dirty = [bool]((& $git.Source -C $kitRoot status --porcelain 2>$null) -join '')
    $graphDirty = [bool]((& $git.Source -C $kitRoot status --porcelain -- afyx-graph 2>$null) -join '')
    return [pscustomobject]@{ Commit = $commit; Branch = $branch; Dirty = $dirty; GraphDirty = $graphDirty }
}

function Get-RequestedRevision {
    $source = Get-SourceRevision
    if ($source) { return $source.Commit }
    $marker = Join-Path $kitRoot '.afyx-source-revision'
    if (Test-Path -LiteralPath $marker -PathType Leaf) {
        $revision = (Get-Content -Raw -LiteralPath $marker -Encoding utf8).Trim()
        if ($revision -match '^[0-9a-f]{40}$') { return $revision }
    }
    return $null
}

function Build-LocalArchive {
    if ($NoBuildFallback) { throw 'COMPONENT_REQUIRED: no matching verified release artifact is available and local build fallback was disabled.' }
    $nodeVersion = Assert-HostRuntime
    $npm = Get-Command npm -ErrorAction SilentlyContinue
    if (-not $npm) {
        throw 'BUILD_ONLY: npm was not found on PATH. It is required only because no verified release artifact was available.'
    }
    $source = Get-SourceRevision
    if (-not $source) {
        throw 'BUILD_ONLY: local fallback requires a validated Git checkout. Install Git or provide -ArchivePath with SHA256SUMS.'
    }

    $stagingRoot = $null
    $buildEngineRoot = $engineRoot
    $buildProvenance = 'LOCAL_CLEAN_BUILD'
    try {

    if ($source.Dirty -or $source.GraphDirty) {
        if ($AllowDirtySource) {
            Write-Warning "Building Afyx Graph with -AllowDirtySource; artifact provenance will be marked LOCAL_SOURCE_DIRTY."
            $buildProvenance = 'LOCAL_SOURCE_DIRTY'
        } else {
            $stagingAttemptSuccess = $false
            if ($source.Commit -and $source.Commit -match '^[0-9a-f]{7,64}$') {
                $stagingRoot = Join-Path ([System.IO.Path]::GetTempPath()) "afyx-graph-clean-staging-$([guid]::NewGuid().ToString('N'))"
                try {
                    New-Item -ItemType Directory -Path $stagingRoot -Force | Out-Null
                    $tar = Get-Command tar -ErrorAction SilentlyContinue
                    $git = Get-Command git -ErrorAction SilentlyContinue
                    if ($tar -and $git) {
                        $archiveTar = Join-Path $stagingRoot 'source.tar'
                        & $git.Source -C $kitRoot archive -o $archiveTar $source.Commit afyx-graph
                        if ($LASTEXITCODE -ne 0) { throw 'Git archive failed.' }
                        & $tar.Source -xf $archiveTar -C $stagingRoot
                        if ($LASTEXITCODE -ne 0) { throw 'Clean source extraction failed.' }
                        Remove-Item -LiteralPath $archiveTar -Force
                        $stagedEngine = Join-Path $stagingRoot 'afyx-graph\engine'
                        if (Test-Path -LiteralPath (Join-Path $stagedEngine 'package.json') -PathType Leaf) {
                            $buildEngineRoot = $stagedEngine
                            $stagingAttemptSuccess = $true
                            Write-Host "Local checkout has uncommitted changes outside clean revision $($source.Commit). Extracted verified clean commit tree for isolated build."
                        }
                    }
                } catch {
                    $stagingAttemptSuccess = $false
                }
            }
            if (-not $stagingAttemptSuccess) {
                if ($stagingRoot -and (Test-Path -LiteralPath $stagingRoot)) { Remove-Item -Recurse -Force $stagingRoot -ErrorAction SilentlyContinue }
                throw 'BUILD_ONLY: local source has uncommitted changes. Refusing to build an unverifiable Technical Alpha artifact; commit the changes, stash them, or explicitly use -AllowDirtySource for development builds.'
            }
        }
    }

    if (-not (Test-Path -LiteralPath (Join-Path $buildEngineRoot 'package-lock.json') -PathType Leaf)) {
        throw 'BUILD_ONLY: afyx-graph/engine/package-lock.json is missing; local source is incomplete.'
    }
    $buildMetadataPath = if ($stagingRoot) { Join-Path $stagingRoot 'afyx-graph\afyx-graph.json' } else { $metadataPath }
    $buildContractPath = Join-Path $buildEngineRoot 'scripts\distribution-contract.mjs'

    Write-Host "Verified release unavailable; building Afyx Graph locally from $($source.Commit) on $($source.Branch)."
    Push-Location $buildEngineRoot
    try {
        Invoke-LoggedNative -FilePath $npm.Source -Arguments @('ci') -FailureMessage 'BUILD_ONLY: npm ci failed; the existing installation was not changed.'
        Invoke-LoggedNative -FilePath $npm.Source -Arguments @('run', 'build:clean') -FailureMessage 'BUILD_ONLY: Afyx Graph clean build failed; the existing installation was not changed.'
    } finally {
        Pop-Location
    }

    $buildRoot = Join-Path ([System.IO.Path]::GetTempPath()) "afyx-graph-build-$([guid]::NewGuid().ToString('N'))"
    $bundleName = "afyx-graph-$target"
    $bundleRoot = Join-Path $buildRoot $bundleName
    try {
        New-Item -ItemType Directory -Force -Path (Join-Path $bundleRoot 'lib'), (Join-Path $bundleRoot 'bin') | Out-Null
        Copy-Item -LiteralPath (Join-Path $buildEngineRoot 'dist') -Destination (Join-Path $bundleRoot 'lib\dist') -Recurse
        Copy-Item -LiteralPath (Join-Path $buildEngineRoot 'package.json') -Destination (Join-Path $bundleRoot 'lib\package.json')
        Copy-Item -LiteralPath $buildMetadataPath -Destination (Join-Path $bundleRoot 'metadata.json')
        $bundleMetadataPath = Join-Path $bundleRoot 'metadata.json'
        $bundleMetadata = Get-Content -Raw -LiteralPath $bundleMetadataPath -Encoding utf8 | ConvertFrom-Json
        $bundleMetadata | Add-Member -NotePropertyName release_channel -NotePropertyValue $releaseChannel
        $bundleMetadata | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $bundleMetadataPath -Encoding utf8
        $extractionVersion = [regex]::Match(
            (Get-Content -Raw -LiteralPath (Join-Path $buildEngineRoot 'src\extraction\extraction-version.ts')),
            'EXTRACTION_VERSION\s*=\s*(\d+)'
        ).Groups[1].Value
        Invoke-LoggedNative -FilePath ((Get-Command node).Source) -Arguments @($artifactIdentityTool, 'stamp', '--metadata', $bundleMetadataPath, '--target', $target, '--revision', $source.Commit, '--extraction-version', $extractionVersion) -FailureMessage 'BUILD_ONLY: failed to stamp the local artifact identity.'
        $legalFiles = & (Get-Command node).Source $buildContractPath legal-files
        if ($LASTEXITCODE -ne 0 -or -not $legalFiles) { throw 'BUILD_ONLY: cannot read the distribution legal-file contract.' }
        foreach ($entry in $legalFiles) {
            $sourceFile, $bundleFile = $entry -split '\|', 2
            Copy-Item -LiteralPath (Join-Path $buildEngineRoot $sourceFile) -Destination (Join-Path $bundleRoot $bundleFile) -ErrorAction Stop
        }
        @'
@echo off
where node >nul 2>&1
if errorlevel 1 (
  echo [Afyx Graph] Node.js was not found on PATH. Install Node.js 22.13.0 or newer: https://nodejs.org/ 1>&2
  exit /b 1
)
node "%~dp0..\lib\dist\bin\afyx-graph.js" %*
'@ | Set-Content -LiteralPath (Join-Path $bundleRoot 'bin\afyx-graph.cmd') -Encoding ascii

        Invoke-LoggedNative -FilePath ((Get-Command node).Source) -Arguments @($buildContractPath, 'verify-bundle', '--root', $bundleRoot, '--target', $target) -FailureMessage 'BUILD_ONLY: locally staged bundle failed the distribution contract.'
        # A local build is not described by RELEASE-MANIFEST.json: when the release root is
        # manifest-bound, keep the build in the transaction (removed in the install finally)
        # so a fallback never leaves a manifest/archive mismatch in the cache or npm payload.
        $localBuildOutput = if (Test-Path -LiteralPath (Join-Path $releaseRoot 'RELEASE-MANIFEST.json') -PathType Leaf) {
            Join-Path $transaction 'local-build'
        } else { $releaseRoot }
        New-Item -ItemType Directory -Force -Path $localBuildOutput | Out-Null
        $archive = Join-Path $localBuildOutput $assetName
        if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive -Force }
        Compress-Archive -LiteralPath $bundleRoot -DestinationPath $archive -CompressionLevel Optimal
        $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
        "$hash  $assetName" | Set-Content -LiteralPath (Join-Path $localBuildOutput 'SHA256SUMS') -Encoding ascii
        Write-Host "Local artifact verified: $assetName (Node.js $nodeVersion, commit $($source.Commit)); build log: $diagnosticLog."
        return [pscustomobject]@{ Path = $archive; Source = 'local-build'; Commit = $source.Commit; BuildProvenance = $buildProvenance }
    } finally {
        if (Test-Path -LiteralPath $buildRoot) { Remove-Item -LiteralPath $buildRoot -Recurse -Force }
    }
    } finally {
        if ($stagingRoot -and (Test-Path -LiteralPath $stagingRoot)) { Remove-Item -LiteralPath $stagingRoot -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

function Update-UserPath([switch]$Remove) {
    if ($SkipPathUpdate) { return }
    $tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    if ([System.IO.Path]::GetFullPath($publicBin).StartsWith($tempRoot, [System.StringComparison]::OrdinalIgnoreCase)) { return }
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $entries = @($userPath -split ';' | Where-Object { $_ })
    $present = $entries | Where-Object { $_.TrimEnd('\') -ieq $publicBin.TrimEnd('\') }
    if ($Remove) {
        if ($present -and $PSCmdlet.ShouldProcess('User PATH', "Remove $publicBin")) {
            $updated = ($entries | Where-Object { $_.TrimEnd('\') -ine $publicBin.TrimEnd('\') }) -join ';'
            [Environment]::SetEnvironmentVariable('Path', $updated, 'User')
        }
    } elseif (-not $present -and $PSCmdlet.ShouldProcess('User PATH', "Add $publicBin")) {
        $updated = (@($entries) + $publicBin) -join ';'
        [Environment]::SetEnvironmentVariable('Path', $updated, 'User')
    }
}

function Get-State {
    if (-not (Test-Path -LiteralPath $RuntimeRoot)) { return 'NOT INSTALLED' }
    if (-not (Test-Path -LiteralPath $rootMetadata -PathType Leaf) -or
        -not (Test-Path -LiteralPath $launcher -PathType Leaf)) { return 'INCOMPLETE' }
    try {
        $installed = Get-Content -Raw -LiteralPath $rootMetadata -Encoding utf8 | ConvertFrom-Json
        if ($installed.product_name -ne 'Afyx Graph' -or -not $installed.product_version) { return 'INVALID' }
    } catch { return 'INVALID' }
    return 'HEALTHY'
}

function Test-AfyxOwnershipAt([string]$Path) {
    $metadataAtPath = Join-Path $Path 'metadata.json'
    if (-not (Test-Path -LiteralPath $metadataAtPath -PathType Leaf)) { return $false }
    try {
        return (Get-Content -Raw -LiteralPath $metadataAtPath -Encoding utf8 | ConvertFrom-Json).product_name -eq 'Afyx Graph'
    } catch { return $false }
}

function Test-AfyxOwnership { return Test-AfyxOwnershipAt -Path $RuntimeRoot }

function Resolve-Archive {
    if ($ArchivePath) {
        $resolved = Resolve-Path -LiteralPath $ArchivePath -ErrorAction Stop
        return [pscustomobject]@{ Path = $resolved.Path; Source = 'explicit-archive'; Commit = $null; RevisionStatus = 'UNKNOWN'; BuildProvenance = 'EXPLICIT_ARCHIVE' }
    }
    $source = Get-SourceRevision
    if ($source -and $source.GraphDirty) { return (Build-LocalArchive) }
    $requestedRevision = Get-RequestedRevision
    $local = Join-Path $releaseRoot $assetName
    if (Test-Path -LiteralPath $local -PathType Leaf) {
        $identity = $null
        try {
            Test-ArchiveChecksum -Path $local
            Test-ArchiveBundle -Path $local
            $identity = Get-ArchiveIdentity -Path $local -RequestedRevision $requestedRevision
        } catch {
            Write-Warning "Ignoring invalid local release cache ($($_.Exception.Message)); rebuilding from validated source."
            return Build-LocalArchive
        }
        if ($requestedRevision -and $identity.revisionStatus -ne 'MATCH') {
            if ($env:AFYX_GRAPH_ACCEPT_LOCAL_CACHE -eq '1') {
                return [pscustomobject]@{ Path = $local; Source = 'local-release-cache'; Commit = $identity.sourceRevision; RevisionStatus = $identity.revisionStatus; BuildProvenance = 'RELEASE_CACHE' }
            }
            Write-Warning "Ignoring valid but stale local release cache (requested $requestedRevision; artifact $($identity.sourceRevision)); rebuilding from validated source."
            return Build-LocalArchive
        }
        return [pscustomobject]@{ Path = $local; Source = 'local-release-cache'; Commit = $identity.sourceRevision; RevisionStatus = $identity.revisionStatus; BuildProvenance = 'RELEASE_CACHE' }
    }
    if (-not $Offline) {
        # Inside the transaction, so the install's finally block removes it on every outcome.
        $downloadRoot = Join-Path $transaction 'download'
        $candidateTags = @()
        if ($requestedRevision) {
            $shortSha = if ($requestedRevision.Length -ge 12) { $requestedRevision.Substring(0, 12) } else { $requestedRevision }
            $candidateTags += "afyx-dev-$requestedRevision"
            $candidateTags += "dev-$requestedRevision"
            $candidateTags += "afyx-dev-$shortSha"
            $candidateTags += "dev-$shortSha"
        }
        $candidateTags += "afyx-graph-v$($metadata.product_version)"
        $candidateTags += "v$($metadata.product_version)"
        $candidateTags += "afyx-dev-snapshot"

        $repoBase = 'https://github.com/a5zero7/afyx-engineering-kit'
        $downloadedArchive = $null
        $lastDownloadErr = $null

        foreach ($tag in $candidateTags) {
            try {
                if (Test-Path -LiteralPath $downloadRoot) { Remove-Item -LiteralPath $downloadRoot -Recurse -Force }
                New-Item -ItemType Directory -Path $downloadRoot | Out-Null
                $download = Join-Path $downloadRoot $assetName
                $sumsFile = Join-Path $downloadRoot 'SHA256SUMS'
                $manifestFile = Join-Path $downloadRoot 'RELEASE-MANIFEST.json'

                Invoke-WebRequest -UseBasicParsing -Uri "$repoBase/releases/download/$tag/RELEASE-MANIFEST.json" -OutFile $manifestFile -ErrorAction Stop
                $manifestData = Get-Content -Raw -LiteralPath $manifestFile -Encoding utf8 | ConvertFrom-Json
                if ($requestedRevision -and $manifestData.source_revision -ne $requestedRevision) {
                    continue
                }

                Invoke-WebRequest -UseBasicParsing -Uri "$repoBase/releases/download/$tag/SHA256SUMS" -OutFile $sumsFile -ErrorAction Stop
                Invoke-WebRequest -UseBasicParsing -Uri "$repoBase/releases/download/$tag/$assetName" -OutFile $download -ErrorAction Stop

                Test-ArchiveChecksum -Path $download
                Test-ArchiveBundle -Path $download
                $identity = Get-ArchiveIdentity -Path $download -RequestedRevision $requestedRevision
                if ($requestedRevision -and $identity.revisionStatus -ne 'MATCH') {
                    continue
                }
                $downloadedArchive = [pscustomobject]@{
                    Path = $download
                    Source = 'github-release'
                    Commit = $identity.sourceRevision
                    RevisionStatus = $identity.revisionStatus
                    BuildProvenance = 'GITHUB_RELEASE'
                }
                break
            } catch {
                $lastDownloadErr = $_
            }
        }

        if ($downloadedArchive) {
            return $downloadedArchive
        }

        $diag = if ($lastDownloadErr) { $lastDownloadErr.Exception.Message } else { 'No matching release tag found' }
        Write-Warning "Verified GitHub release unavailable ($diag); trying bounded local build fallback."
    } else { Write-Host 'Offline mode: skipping GitHub release lookup.' }
    return Build-LocalArchive
}

Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction SilentlyContinue

function Expand-AfyxArchive([string]$LiteralPath, [string]$DestinationPath) {
    $manifest = Join-Path (Split-Path -Parent $LiteralPath) 'RELEASE-MANIFEST.json'
    if (Test-Path -LiteralPath $manifest -PathType Leaf) {
        & (Get-Command node).Source $artifactIdentityTool verify-release-archive --manifest $manifest --archive $LiteralPath --target $target
        if ($LASTEXITCODE -ne 0) { throw 'Release manifest archive verification failed.' }
    }
    [System.IO.Directory]::CreateDirectory($DestinationPath) | Out-Null
    $directory = Get-Item -LiteralPath $DestinationPath -Force
    if (($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        @(Get-ChildItem -LiteralPath $DestinationPath -Force).Count) {
        throw 'Archive staging requires an empty, non-linked directory.'
    }
    $archive = [System.IO.Compression.ZipFile]::OpenRead($LiteralPath)
    try {
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($entry in $archive.Entries) {
            $name = $entry.FullName.Replace('\', '/').TrimEnd('/')
            if (-not $name -or [IO.Path]::IsPathRooted($name) -or $name.Contains(':') -or
                @($name.Split('/') | Where-Object { $_ -in @('', '.', '..') -or $_ -match '[. ]$' }).Count -or
                (($entry.ExternalAttributes -shr 16) -band 0xf000) -in @(0xa000, 0x6000, 0x2000, 0x1000, 0xc000) -or
                -not $seen.Add($name)) {
                throw 'Archive contains an unsafe or duplicate entry.'
            }
        }
    } finally {
        $archive.Dispose()
    }
    [System.IO.Compression.ZipFile]::ExtractToDirectory($LiteralPath, $DestinationPath)
}

function Get-ArchiveIdentity([string]$Path, [string]$RequestedRevision) {
    $probe = Join-Path ([System.IO.Path]::GetTempPath()) "afyx-graph-identity-$([guid]::NewGuid().ToString('N'))"
    try {
        Expand-AfyxArchive -LiteralPath $Path -DestinationPath $probe
        $bundleMetadata = Join-Path $probe "afyx-graph-$target\metadata.json"
        $arguments = @($artifactIdentityTool, 'inspect', '--metadata', $bundleMetadata)
        if ($RequestedRevision) { $arguments += @('--requested-revision', $RequestedRevision) }
        $json = (& (Get-Command node).Source @arguments 2>$null) -join ''
        if ($LASTEXITCODE -ne 0) { throw 'Artifact identity could not be inspected.' }
        return $json | ConvertFrom-Json
    } finally {
        if (Test-Path -LiteralPath $probe) { Remove-Item -LiteralPath $probe -Recurse -Force }
    }
}

function Test-ArchiveChecksum([string]$Path) {
    $sumsPath = Join-Path (Split-Path -Parent $Path) 'SHA256SUMS'
    if (-not (Test-Path -LiteralPath $sumsPath -PathType Leaf)) { throw "SHA256SUMS is required beside $Path." }
    $line = Get-Content -LiteralPath $sumsPath | Where-Object { $_ -match "(?i)^([0-9a-f]{64})\s+\*?$([regex]::Escape((Split-Path -Leaf $Path)))$" } | Select-Object -First 1
    if (-not $line) { throw "SHA256SUMS has no entry for $(Split-Path -Leaf $Path)." }
    $expected = ([regex]::Match($line, '^[0-9a-fA-F]{64}')).Value.ToLowerInvariant()
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw "Checksum mismatch for $(Split-Path -Leaf $Path)." }
}

function Test-ArchiveBundle([string]$Path) {
    $probe = Join-Path ([System.IO.Path]::GetTempPath()) "afyx-graph-probe-$([guid]::NewGuid().ToString('N'))"
    try {
        Expand-AfyxArchive -LiteralPath $Path -DestinationPath $probe
        Test-StagedBundle -Path (Join-Path $probe "afyx-graph-$target")
    } finally {
        if (Test-Path -LiteralPath $probe) { Remove-Item -LiteralPath $probe -Recurse -Force }
    }
}

function Test-StagedBundle([string]$Path) {
    $required = @('bin\afyx-graph.cmd', 'metadata.json', 'LICENSE')
    foreach ($relative in $required) {
        if (-not (Test-Path -LiteralPath (Join-Path $Path $relative) -PathType Leaf)) {
            throw "Afyx Graph staged bundle is incomplete: $relative is missing."
        }
    }
    $stagedMetadata = Get-Content -Raw -LiteralPath (Join-Path $Path 'metadata.json') -Encoding utf8 | ConvertFrom-Json
    if ($stagedMetadata.product_name -ne 'Afyx Graph' -or $stagedMetadata.release_channel -ne $releaseChannel) {
        throw 'Afyx Graph staged bundle identity or release channel is invalid.'
    }
    if ($stagedMetadata.product_version -ne $metadata.product_version) {
        throw "Afyx Graph version mismatch: expected $($metadata.product_version), got $($stagedMetadata.product_version)."
    }
    if ($target -notin @($stagedMetadata.supported_platforms)) { throw "Afyx Graph bundle does not support $target." }
    Invoke-LoggedNative -FilePath ((Get-Command node).Source) -Arguments @($contractPath, 'verify-bundle', '--root', $Path, '--target', $target) -FailureMessage 'Afyx Graph staged bundle failed the distribution contract.'
}

function Test-StagedRuntimeIdentity([string]$Path) {
    $metadataPath = Join-Path $Path 'metadata.json'
    $identity = (& (Get-Command node).Source $artifactIdentityTool inspect --metadata $metadataPath 2>$null) -join '' | ConvertFrom-Json
    if ($identity.extractionVersion -eq $null) { return }
    $compiled = Join-Path $Path 'lib\dist\extraction\extraction-version.js'
    $actual = (& (Get-Command node).Source $artifactIdentityTool read-extraction-version --compiled $compiled 2>$null) -join ''
    if ($LASTEXITCODE -ne 0 -or [int]$actual -ne [int]$identity.extractionVersion) {
        throw "Installed artifact extraction identity mismatch: metadata $($identity.extractionVersion), compiled runtime $actual."
    }
}

$writerLock = "$RuntimeRoot.afyx-updating"
$locked = $false
try {
if (!$ValidateOnly -and !$WhatIfPreference) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $RuntimeRoot) | Out-Null
    New-Item -ItemType Directory -Path $writerLock -ErrorAction Stop | Out-Null
    $locked = $true
}
if (Test-Path -LiteralPath $recoveryRoot) {
    if (Test-Path -LiteralPath $RuntimeRoot) {
        throw "Interrupted Graph transaction is ambiguous: both $RuntimeRoot and $recoveryRoot exist. Refusing to modify either path."
    }
    if ($ValidateOnly -or $Uninstall -or $WhatIfPreference) {
        throw "Interrupted Graph transaction found at $recoveryRoot. Retry the original install/update operation to restore it before validation or removal."
    }
    if (-not (Test-AfyxOwnershipAt -Path $recoveryRoot)) {
        throw "Refusing to restore $recoveryRoot because Afyx Graph ownership cannot be verified."
    }
    Move-Item -LiteralPath $recoveryRoot -Destination $RuntimeRoot
    Write-Host "Recovered interrupted Afyx Graph transaction at $RuntimeRoot."
}

$state = Get-State
if ($ValidateOnly) {
    $installedMetadata = if (Test-Path -LiteralPath $rootMetadata) { Get-Content -Raw $rootMetadata | ConvertFrom-Json } else { $null }
    $currentCheckoutRevision = Get-RequestedRevision
    $revisionStatus = if (-not $installedMetadata -or -not $installedMetadata.source_revision -or -not $currentCheckoutRevision) {
        'UNKNOWN'
    } elseif ([string]$installedMetadata.source_revision -eq $currentCheckoutRevision) {
        'MATCH'
    } else {
        'REVISION_MISMATCH'
    }
    [pscustomobject]@{
        Product = 'Afyx Graph'
        State = $state
        RuntimeRoot = $RuntimeRoot
        Version = if ($installedMetadata) { $installedMetadata.product_version } else { $null }
        SourceRevision = if ($installedMetadata -and $installedMetadata.source_revision) { $installedMetadata.source_revision } else { 'UNKNOWN' }
        ExtractionVersion = if ($installedMetadata) { $installedMetadata.extraction_version } else { $null }
        Provenance = if ($installedMetadata -and $installedMetadata.artifact_provenance) { $installedMetadata.artifact_provenance } else { 'UNKNOWN' }
        ReleaseManifestStatus = if ($installedMetadata -and $installedMetadata.release_manifest_status) { $installedMetadata.release_manifest_status } else { 'MISSING' }
        PublisherAuthenticity = if ($installedMetadata -and $installedMetadata.publisher_authenticity) { $installedMetadata.publisher_authenticity } else { 'UNVERIFIED' }
        BuildProvenance = if ($installedMetadata -and $installedMetadata.build_provenance) { $installedMetadata.build_provenance } else { 'UNVERIFIED' }
        CurrentCheckoutRevision = if ($currentCheckoutRevision) { $currentCheckoutRevision } else { 'UNKNOWN' }
        RevisionStatus = $revisionStatus
        UpdateAvailable = $revisionStatus -eq 'REVISION_MISMATCH'
    } | Format-List
    if ($revisionStatus -eq 'REVISION_MISMATCH') { Write-Host 'UPDATE AVAILABLE - REVISION MISMATCH' }
    if ($state -in @('INCOMPLETE', 'INVALID')) { exit 1 }
    exit 0
}

if ($Uninstall) {
    if ($state -eq 'NOT INSTALLED') { Write-Host 'Afyx Graph: not installed'; exit 0 }
    if (-not (Test-AfyxOwnership)) { throw "Refusing to remove $RuntimeRoot because Afyx Graph ownership cannot be verified." }
    if ($PSCmdlet.ShouldProcess($RuntimeRoot, 'Remove Afyx-owned Graph runtime')) {
        Remove-Item -LiteralPath $RuntimeRoot -Recurse -Force
        Update-UserPath -Remove
    }
    Write-Host 'Afyx Graph: removed; project .afyx-graph indexes were not changed.'
    exit 0
}

if ($state -ne 'NOT INSTALLED' -and -not ($Replace -or $Update)) {
    throw "Afyx Graph already exists at $RuntimeRoot. Use -Replace after inspecting the installation."
}
if ($state -ne 'NOT INSTALLED' -and -not (Test-AfyxOwnership)) {
    throw "Refusing to replace $RuntimeRoot because Afyx Graph ownership cannot be verified."
}
if ($WhatIfPreference) {
    $nodeVersion = Get-NodeVersion
    Write-Host "WhatIf: would resolve, verify, stage, and install $assetName to $RuntimeRoot"
    Write-Host "Release channel: $releaseChannel; Node.js: $(if ($nodeVersion) { $nodeVersion } else { 'missing/incompatible' })"
    exit 0
}

$parent = Split-Path -Parent $RuntimeRoot
New-Item -ItemType Directory -Force -Path $parent | Out-Null
$transaction = Join-Path $parent ".graph-stage-$([guid]::NewGuid().ToString('N'))"
$extract = Join-Path $transaction 'extract'
$prepared = Join-Path $transaction 'prepared'
$swapped = $false
try {
    $nodeVersion = Assert-HostRuntime
    $archiveResults = @(Resolve-Archive)
    if ($archiveResults.Count -ne 1) { throw "Archive resolution returned $($archiveResults.Count) values instead of one artifact record. Log: $diagnosticLog" }
    $resolvedArchive = $archiveResults[0]
    if ($resolvedArchive -isnot [pscustomobject]) { throw 'Archive resolution did not return a structured artifact record.' }
    foreach ($property in @('Path', 'Source', 'Commit', 'BuildProvenance')) {
        if (-not $resolvedArchive.PSObject.Properties[$property]) { throw "Archive resolution omitted $property." }
    }
    if ([string]::IsNullOrWhiteSpace([string]$resolvedArchive.Path) -or -not (Test-Path -LiteralPath $resolvedArchive.Path -PathType Leaf)) {
        throw 'Archive resolution returned a missing or invalid artifact path.'
    }
    if ($resolvedArchive.Source -notin @('explicit-archive', 'local-release-cache', 'github-release', 'local-build')) {
        throw "Archive resolution returned an unsupported source: $($resolvedArchive.Source)."
    }
    if ($resolvedArchive.Source -ne 'local-build' -and -not $resolvedArchive.PSObject.Properties['RevisionStatus']) {
        throw 'Archive resolution omitted revision status.'
    }
    $archive = $resolvedArchive.Path
    Test-ArchiveChecksum -Path $archive
    New-Item -ItemType Directory -Force -Path $extract, $prepared | Out-Null
    Expand-AfyxArchive -LiteralPath $archive -DestinationPath $extract
    $bundle = Get-ChildItem -LiteralPath $extract -Directory | Where-Object Name -eq "afyx-graph-$target" | Select-Object -First 1
    if (-not $bundle) { throw "Archive does not contain afyx-graph-$target." }
    Test-StagedBundle -Path $bundle.FullName
    $requestedRevision = Get-RequestedRevision
    $releaseManifest = Join-Path (Split-Path -Parent $archive) 'RELEASE-MANIFEST.json'
    $manifestStatus = 'MISSING'
    $publisherAuthenticity = 'UNVERIFIED'
    $buildProvenance = 'UNVERIFIED'
    if (Test-Path -LiteralPath $releaseManifest -PathType Leaf) {
        & (Get-Command node).Source $artifactIdentityTool verify-release-manifest --manifest $releaseManifest --archive $archive --metadata (Join-Path $bundle.FullName 'metadata.json') *> $null
        if ($LASTEXITCODE -ne 0) { throw 'Release manifest verification failed.' }
        $manifestStatus = 'VERIFIED'
        $buildProvenance = 'COMMIT_BOUND_MANIFEST'
    } elseif ($resolvedArchive.Source -eq 'github-release') {
        throw 'GitHub release is missing RELEASE-MANIFEST.json.'
    }
    $attestationMode = $env:AFYX_GRAPH_ATTESTATION_MODE
    $remoteCache = $resolvedArchive.Source -eq 'local-release-cache' -and
            (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $archive) '.afyx-remote-release-cache.json'))
    if ($resolvedArchive.Source -eq 'github-release' -or $remoteCache) { $attestationMode = 'required' }
    if ($attestationMode) {
        $attestationArgs = @('verify-attestation', '--archive', $archive, '--metadata', (Join-Path $bundle.FullName 'metadata.json'),
            '--mode', $attestationMode, '--offline', ([string][bool]$Offline).ToLowerInvariant())
        if ($manifestStatus -eq 'VERIFIED') { $attestationArgs += @('--manifest', $releaseManifest) }
        $attestationStatus = & (Get-Command node).Source $artifactIdentityTool @attestationArgs
        if ($LASTEXITCODE -ne 0) { throw 'GitHub publisher/build attestation verification failed.' }
        Write-Host "Attestation: $attestationStatus"
        if ($attestationStatus -eq 'VERIFIED') {
            $publisherAuthenticity = 'GITHUB_ATTESTED'
            $buildProvenance = 'GITHUB_ATTESTED'
        }
    }
    if ($resolvedArchive.Source -eq 'local-build' -and $resolvedArchive.PSObject.Properties['BuildProvenance'] -and $resolvedArchive.BuildProvenance) { $buildProvenance = $resolvedArchive.BuildProvenance }
    Test-StagedRuntimeIdentity -Path $bundle.FullName
    & (Get-Command node).Source $artifactIdentityTool record-install --metadata (Join-Path $bundle.FullName 'metadata.json') --archive $archive --provenance $resolvedArchive.Source --requested-revision $(if ($requestedRevision) { $requestedRevision } else { 'UNKNOWN' }) --release-manifest-status $manifestStatus --publisher-authenticity $publisherAuthenticity --build-provenance $buildProvenance *> $null
    if ($LASTEXITCODE -ne 0) { throw 'Failed to record installed artifact provenance.' }
    $recordIdentity = @((Join-Path $kitRoot 'scripts\afyx-runtime-drift.mjs'), 'record', 'afyx-graph', $bundle.FullName)
    if ($resolvedArchive.Source -eq 'local-build') { $recordIdentity += '--local' }
    & (Get-Command node).Source @recordIdentity
    if ($LASTEXITCODE -ne 0) { throw 'Failed to record Graph runtime digest.' }
    Move-Item -LiteralPath $bundle.FullName -Destination (Join-Path $prepared 'current')
    Copy-Item -LiteralPath (Join-Path $prepared 'current\metadata.json') -Destination (Join-Path $prepared 'metadata.json')
    $stagedPublicBin = Join-Path $prepared 'bin'
    New-Item -ItemType Directory -Force -Path $stagedPublicBin | Out-Null
    @"
@echo off
@call "%~dp0..\current\bin\afyx-graph.cmd" %*
"@ | Set-Content -LiteralPath (Join-Path $stagedPublicBin 'afyx-graph.cmd') -Encoding ascii
    if (Test-Path -LiteralPath $RuntimeRoot) { Move-Item -LiteralPath $RuntimeRoot -Destination $recoveryRoot }
    if (Test-Path -LiteralPath $recoveryRoot) {
        $refusal = & (Get-Command node).Source (Join-Path $kitRoot 'scripts/afyx-graph-quiescence.mjs') $RuntimeRoot 2>&1
        if ($LASTEXITCODE -ne 0) { throw "$refusal" }
    }
    try {
        Move-Item -LiteralPath $prepared -Destination $RuntimeRoot
        $swapped = $true
        if ((Get-State) -ne 'HEALTHY') { throw 'Installed Afyx Graph failed post-swap validation.' }
        $versionOutput = (& $publicLauncher --version 2>&1) -join ' '
        if ($LASTEXITCODE -ne 0 -or $versionOutput -notmatch [regex]::Escape([string]$metadata.product_version)) {
            throw "Installed Afyx Graph CLI verification failed: $versionOutput"
        }
        & $publicLauncher help *> $null
        if ($LASTEXITCODE -ne 0) { throw 'Installed Afyx Graph help command failed.' }
    } catch {
        if (Test-Path -LiteralPath $RuntimeRoot) { Remove-Item -LiteralPath $RuntimeRoot -Recurse -Force }
        if (Test-Path -LiteralPath $recoveryRoot) { Move-Item -LiteralPath $recoveryRoot -Destination $RuntimeRoot }
        throw
    }
    if (Test-Path -LiteralPath $recoveryRoot) { Remove-Item -LiteralPath $recoveryRoot -Recurse -Force }
} finally {
    if (Test-Path -LiteralPath $transaction) { Remove-Item -LiteralPath $transaction -Recurse -Force }
    if (-not $swapped -and (Test-Path -LiteralPath $recoveryRoot) -and -not (Test-Path -LiteralPath $RuntimeRoot)) {
        Move-Item -LiteralPath $recoveryRoot -Destination $RuntimeRoot
    }
}

Update-UserPath

$mcpState = 'MCP_NOT_CONFIGURED'
if ($SkipMcp) {
    Write-Host 'Afyx Graph MCP: skipped explicitly.'
} else {
    $codexCommand = Get-Command codex.exe -ErrorAction SilentlyContinue
    if (-not $codexCommand) { $codexCommand = Get-Command codex.cmd -ErrorAction SilentlyContinue }
    $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
    $installedEntry = Join-Path $RuntimeRoot 'current\lib\dist\bin\afyx-graph.js'
    $arguments = @(
        (Join-Path $kitRoot 'scripts\afyx-mcp-integration.mjs'),
        '--node', (Get-Command node).Source,
        '--entry', $installedEntry,
        '--codex-home', $codexHome
    )
    if ($codexCommand) { $arguments += @('--codex', $codexCommand.Source) }
    if ($ConfigureMcp) { $arguments += '--apply' }
    $mcpJson = (& (Get-Command node).Source @arguments 2>$null) -join ''
    try {
        $mcpResult = $mcpJson | ConvertFrom-Json
        $mcpState = $mcpResult.mcp
        Write-Host "Afyx Graph MCP: $($mcpResult.mcp) - $($mcpResult.detail)"
    } catch {
        $mcpState = 'MCP_BLOCKED'
        Write-Warning 'Afyx Graph MCP integration could not be evaluated; the healthy Graph runtime was preserved.'
    }
    if (-not $ConfigureMcp -and $mcpState -eq 'MCP_NOT_CONFIGURED') {
        Write-Host 'Registration available: rerun the selected Graph lifecycle with -ConfigureMcp (or use the main installer selection).'
    }
}

Write-Host "Afyx Graph $($metadata.product_version) [$releaseChannel]: installed at $RuntimeRoot"
Write-Host "Artifact source: $($resolvedArchive.Source); source revision: $(if ($resolvedArchive.Commit) { $resolvedArchive.Commit } else { 'release/explicit archive' })"
Write-Host "CLI: $publicLauncher"
if ($SkipMcp) { Write-Host 'MCP configuration was not changed.' }
} finally {
    if ($locked) { [IO.Directory]::Delete($writerLock) }
}
