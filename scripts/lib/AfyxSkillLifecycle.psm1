Set-StrictMode -Version Latest

$script:MarkerName = '.afyx-install.json'
$script:InstallerCorePath = Join-Path (Split-Path -Parent $PSScriptRoot) 'afyx-installer-core.mjs'

function Invoke-AfyxCoreRetentionPlan {
    param(
        [Parameter(Mandatory)][string]$ComponentRoot,
        [Parameter(Mandatory)][string]$Component,
        [int]$Limit = 20,
        [Nullable[int]]$Keep = $null,
        [switch]$ProtectNew
    )
    if ($env:AFYX_FORCE_SHELL_FALLBACK -eq '1') { return $null }
    $nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $nodeCmd -or -not (Test-Path -LiteralPath $script:InstallerCorePath -PathType Leaf)) { return $null }
    $argsList = @($script:InstallerCorePath, 'plan-backup-retention', '--root', $ComponentRoot, '--component', $Component)
    if ($null -ne $Keep) { $argsList += @('--keep', [string]$Keep) }
    else { $argsList += @('--limit', [string]$Limit) }
    if ($ProtectNew) { $argsList += '--protect-new' }
    $raw = & $nodeCmd.Source @argsList 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $raw) { return $null }
    return ($raw -join "`n") | ConvertFrom-Json -ErrorAction Stop
}

# Filesystem identity of a path that may not exist yet: each existing segment is
# re-read from its parent directory (Windows matches 8.3 short names and returns the
# long name) and reparse points (junctions, symlinks) are followed; the remaining
# literal segments are appended. Case-folded on Windows. $null means no identity.
function Get-AfyxPathIdentity([string]$Path) {
    try { $pending = [IO.Path]::GetFullPath($Path) } catch { return $null }
    $windows = $env:OS -eq 'Windows_NT'
    for ($hop = 0; $hop -lt 32; $hop++) {
        $current = [IO.Path]::GetPathRoot($pending)
        if (-not $current) { return $null }
        $segments = @($pending.Substring($current.Length) -split '[\\/]' | Where-Object { $_ })
        $redirect = $null
        for ($index = 0; $index -lt $segments.Count; $index++) {
            $segment = $segments[$index]
            $found = @()
            if ([IO.Directory]::Exists($current) -and $segment -notmatch '[*?]') {
                try { $found = @(([IO.DirectoryInfo]::new($current)).GetFileSystemInfos($segment)) } catch { return $null }
            }
            if ($found.Count -gt 1) { $found = @($found | Where-Object { $_.Name -eq $segment }) }
            if ($found.Count -ne 1) {
                # Not present: the rest of the path is literal.
                $current = [IO.Path]::Combine([string[]](@($current) + $segments[$index..($segments.Count - 1)]))
                break
            }
            $item = $found[0]
            $next = [IO.Path]::Combine($current, $item.Name)
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                $target = @((Get-Item -LiteralPath $next -Force -ErrorAction SilentlyContinue).Target) | Select-Object -First 1
                if (-not $target) { return $null }
                $resolvedTarget = [IO.Path]::GetFullPath([IO.Path]::Combine($current, [string]$target))
                $tail = if ($index + 1 -lt $segments.Count) { $segments[($index + 1)..($segments.Count - 1)] } else { @() }
                $redirect = [IO.Path]::Combine([string[]](@($resolvedTarget) + $tail))
                break
            }
            $current = $next
        }
        if ($null -eq $redirect) { return $(if ($windows) { $current.ToLowerInvariant() } else { $current }) }
        $pending = $redirect
    }
    return $null
}

function Get-AfyxBackupRoot {
    if ($env:AFYX_BACKUP_ROOT) { return [IO.Path]::GetFullPath($env:AFYX_BACKUP_ROOT) }
    $homePath = if ($env:USERPROFILE) { $env:USERPROFILE } else { $env:HOME }
    $root = [IO.Path]::GetFullPath((Join-Path (Join-Path $homePath '.afyx') 'backups'))
    # Same contract as afyx-provider-backup.mjs: inside a test runner the default store
    # must resolve under a temporary HOME; anything else fails explicitly (no redirect).
    $underTest = $env:NODE_TEST_CONTEXT -or $env:PYTEST_CURRENT_TEST -or $env:VITEST -or $env:AFYX_TEST_RUNNER
    if ($underTest -and $env:AFYX_ALLOW_PRODUCTION_BACKUP_IN_TEST -ne '1') {
        # Compare filesystem identity, not spelling (8.3 short names, junctions); an
        # unresolvable root fails closed and a drive/filesystem root is never a temp boundary.
        $sep = [string][IO.Path]::DirectorySeparatorChar
        $rootIdentity = Get-AfyxPathIdentity $root
        $insideTemp = $false
        if ($rootIdentity) {
            foreach ($candidate in @([IO.Path]::GetTempPath(), $env:TEMP, $env:TMP, $env:TMPDIR)) {
                if (-not $candidate) { continue }
                $tempIdentity = Get-AfyxPathIdentity $candidate
                if (-not $tempIdentity -or [IO.Path]::GetPathRoot($tempIdentity) -eq $tempIdentity) { continue }
                if ($rootIdentity.StartsWith($tempIdentity.TrimEnd([char[]]@('\', '/')) + $sep, [StringComparison]::Ordinal)) { $insideTemp = $true; break }
            }
        }
        if (-not $insideTemp) {
            throw "BACKUP_TEST_ISOLATION_REQUIRED: refusing to resolve production backup store ($root) inside a test runner; set AFYX_BACKUP_ROOT or a temporary HOME/USERPROFILE."
        }
    }
    return $root
}

function Assert-AfyxSkillTarget {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$SkillsRoot, [Parameter(Mandatory)][string]$Target)
    $rootFull = [IO.Path]::GetFullPath($SkillsRoot).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    $targetFull = [IO.Path]::GetFullPath($Target)
    $parentFull = [IO.Path]::GetFullPath((Split-Path -Parent $targetFull)).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    $comparison = if ($env:OS -eq 'Windows_NT') { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
    if (-not [string]::Equals($rootFull, $parentFull, $comparison) -or [string]::Equals($rootFull, $targetFull, $comparison)) {
        throw "Skill target escapes configured root: $Target"
    }
    foreach ($path in @($rootFull, $targetFull)) {
        if (Test-Path -LiteralPath $path) {
            $item = Get-Item -LiteralPath $path -Force
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Refusing reparse-point skill path: $path" }
        }
    }
}

function Restore-AfyxInterruptedSkillTransaction {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Target)
    $old = Join-Path (Split-Path -Parent $Target) ".$((Split-Path -Leaf $Target)).afyx-old"
    if ((Test-Path -LiteralPath $old) -and -not (Test-Path -LiteralPath $Target)) {
        Move-Item -LiteralPath $old -Destination $Target -ErrorAction Stop
        Write-Warning "Recovered interrupted skill transaction: $Target"
    } elseif ((Test-Path -LiteralPath $old) -and (Test-Path -LiteralPath $Target)) {
        throw "Ambiguous interrupted skill transaction; preserve both $Target and $old for manual recovery."
    }
}

function Get-AfyxSkillDigest {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Directory, [switch]$LegacyNls)
    $root = [IO.Path]::GetFullPath($Directory).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    $lines = @()
    $files = @(Get-ChildItem -LiteralPath $root -File -Recurse -Force | Where-Object {
        $_.Name -ne $script:MarkerName -and $_.FullName -notmatch '[\\/]\.git[\\/]'
    })
    [string[]]$paths = @($files | ForEach-Object { $_.FullName })
    # Culture sorting differs between .NET Framework/NLS and .NET/ICU. New
    # ownership digests use one stable order on both PowerShell generations.
    $comparer = [StringComparer]::OrdinalIgnoreCase
    if ($LegacyNls) {
        if ($env:OS -ne 'Windows_NT') { throw 'Legacy NLS skill digests require Windows.' }
        if (-not ('Afyx.LegacySkillPathComparer' -as [type])) {
            Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
namespace Afyx {
    public sealed class LegacySkillPathComparer : IComparer<string>, System.Collections.IComparer {
        private readonly string locale;
        public LegacySkillPathComparer(string locale) { this.locale = locale; }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern int CompareStringEx(string locale, uint flags, string left, int leftLength,
            string right, int rightLength, IntPtr version, IntPtr reserved, IntPtr parameter);
        public int Compare(string left, string right) {
            int result = CompareStringEx(locale, 1, left, -1, right, -1, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            if (result == 0) throw new Win32Exception(Marshal.GetLastWin32Error());
            return result - 2;
        }
        int System.Collections.IComparer.Compare(object left, object right) { return Compare((string)left, (string)right); }
    }
}
'@
        }
        $comparer = New-Object Afyx.LegacySkillPathComparer ([Globalization.CultureInfo]::CurrentCulture.Name)
    }
    [Array]::Sort($paths, $comparer)
    foreach ($file in $paths) {
        $relative = $file.Substring($root.Length).TrimStart('\', '/').Replace('\', '/')
        $lines += "$(Get-FileHash -Algorithm SHA256 -LiteralPath $file | Select-Object -ExpandProperty Hash)  ./$relative"
    }
    $bytes = [Text.Encoding]::UTF8.GetBytes(($lines -join "`n") + "`n")
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

function Write-AfyxSkillMarker {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Target,
        [Parameter(Mandatory)][string]$Component,
        [Parameter(Mandatory)][ValidateSet('afyx', 'upstream')][string]$Owner,
        [string]$Version = '', [string]$SourceRepository = '', [string]$SourceRevision = ''
    )
    $record = [ordered]@{
        schema = 1
        product = 'Afyx Codex Engineering Kit'
        component = $Component
        owner = $Owner
        version = $Version
        content_sha256 = if ($Owner -eq 'afyx') { Get-AfyxSkillDigest -Directory $Target } else { '' }
        source_repository = $SourceRepository
        source_revision = $SourceRevision
    }
    $marker = Join-Path $Target $script:MarkerName
    [IO.File]::WriteAllText($marker, (($record | ConvertTo-Json -Depth 3) + "`n"), (New-Object Text.UTF8Encoding($false)))
    if ($Owner -eq 'upstream' -and (Test-Path -LiteralPath (Join-Path $Target '.git'))) {
        $info = Join-Path $Target '.git\info'
        New-Item -ItemType Directory -Force -Path $info | Out-Null
        $exclude = Join-Path $info 'exclude'
        $entry = "/$script:MarkerName"
        $existing = if (Test-Path -LiteralPath $exclude) { @(Get-Content -LiteralPath $exclude) } else { @() }
        if ($entry -notin $existing) { Add-Content -LiteralPath $exclude -Value $entry -Encoding ascii }
    }
}

function Get-AfyxSkillOwnership {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Target, [Parameter(Mandatory)][string]$Component, [Parameter(Mandatory)][string]$ExpectedOwner)
    if (-not (Test-Path -LiteralPath $Target)) { return 'NOT_INSTALLED' }
    try {
        $targetItem = Get-Item -LiteralPath $Target -Force
        if (-not $targetItem.PSIsContainer -or ($targetItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return 'UNSAFE' }
        $markerPath = Join-Path $Target $script:MarkerName
        if (-not (Test-Path -LiteralPath $markerPath -PathType Leaf)) { return 'FOREIGN_UNPROVEN' }
        $marker = Get-Content -Raw -LiteralPath $markerPath -Encoding utf8 | ConvertFrom-Json -ErrorAction Stop
        $validComponent = ($marker.component -eq $Component -or $marker.component -eq ($Component -replace '^afyx-', '') -or "afyx-$($marker.component)" -eq $Component)
        if ($marker.schema -ne 1 -or $marker.product -ne 'Afyx Codex Engineering Kit' -or -not $validComponent -or $marker.owner -ne $ExpectedOwner) { return 'FOREIGN_UNPROVEN' }
        if ($ExpectedOwner -eq 'afyx') {
            if ([string]$marker.content_sha256 -notmatch '^[0-9a-f]{64}$') { return 'FOREIGN_UNPROVEN' }
            if ((Get-AfyxSkillDigest -Directory $Target) -eq $marker.content_sha256) { return 'AFYX_OWNED_UNMODIFIED' }
            # Legacy Windows PowerShell markers remain valid only when the
            # complete current file set exactly reproduces their NLS digest.
            if ($env:OS -eq 'Windows_NT' -and (Get-AfyxSkillDigest -Directory $Target -LegacyNls) -eq $marker.content_sha256) { return 'AFYX_OWNED_UNMODIFIED' }
            return 'AFYX_OWNED_MODIFIED'
        }
        if (-not (Test-Path -LiteralPath (Join-Path $Target '.git'))) { return 'FOREIGN_UNPROVEN' }
        $head = (& git -C $Target rev-parse HEAD 2>$null) -join ''
        $remote = (& git -C $Target remote get-url origin 2>$null) -join ''
        $dirty = (& git -C $Target status --porcelain 2>$null) -join ''
        if ($LASTEXITCODE -eq 0 -and $head -eq $marker.source_revision -and $remote -eq $marker.source_repository -and -not $dirty) { return 'EXTERNAL_UPSTREAM' }
        return 'FOREIGN_UNPROVEN'
    } catch { return 'FOREIGN_UNPROVEN' }
}

function Get-AfyxLegacySkillProvenance {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Target,
        [Parameter(Mandatory)][string]$Component,
        [Parameter(Mandatory)][ValidateSet('afyx', 'upstream')][string]$Owner,
        [string]$LegacyVersion = '', [string]$LegacyContentSha256 = '',
        [string]$SourceRepository = '', [string]$SourceRevision = ''
    )
    if (-not (Test-Path -LiteralPath $Target -PathType Container)) { return 'UNKNOWN' }
    if (Test-Path -LiteralPath (Join-Path $Target $script:MarkerName)) { return 'UNKNOWN' }
    try {
        $item = Get-Item -LiteralPath $Target -Force
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return 'UNKNOWN' }
        if ($Owner -eq 'afyx') {
            if ($LegacyContentSha256 -notmatch '^[0-9a-f]{64}$') { return 'UNKNOWN' }
            if ((Get-AfyxSkillDigest -Directory $Target) -eq $LegacyContentSha256 -or
                ($env:OS -eq 'Windows_NT' -and (Get-AfyxSkillDigest -Directory $Target -LegacyNls) -eq $LegacyContentSha256)) { return 'MATCH' }
            $manifest = Join-Path $Target 'SKILL.md'
            if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) { return 'UNKNOWN' }
            $content = Get-Content -Raw -LiteralPath $manifest -Encoding utf8
            $nameMatch = [regex]::Match($content, '(?m)^name:\s*["'']?([^"''\r\n]+?)["'']?\s*$')
            $versionMatch = [regex]::Match($content, '(?m)^\s*version:\s*["'']?([^"''\s]+)["'']?\s*$')
            if (-not $nameMatch.Success) { return 'UNKNOWN' }
            $expectedNames = @($Component, ($Component -replace '^afyx-', ''), "afyx-$Component")
            if ($nameMatch.Groups[1].Value.Trim() -notin $expectedNames) { return 'FOREIGN' }
            if ($versionMatch.Success -and $versionMatch.Groups[1].Value -eq $LegacyVersion) { return 'MODIFIED' }
            return 'UNKNOWN'
        }
        if (-not (Test-Path -LiteralPath (Join-Path $Target '.git'))) { return 'UNKNOWN' }
        $remote = ((& git -C $Target remote get-url origin 2>$null) -join '').Trim()
        if ($LASTEXITCODE -ne 0) { return 'UNKNOWN' }
        if ($remote -ne $SourceRepository) { return 'FOREIGN' }
        $dirty = ((& git -C $Target status --porcelain 2>$null) -join '').Trim()
        if ($LASTEXITCODE -ne 0) { return 'UNKNOWN' }
        if ($dirty) { return 'MODIFIED' }
        $head = ((& git -C $Target rev-parse HEAD 2>$null) -join '').Trim()
        if ($LASTEXITCODE -ne 0 -or $head -ne $SourceRevision) { return 'UNKNOWN' }
        return 'MATCH'
    } catch { return 'UNKNOWN' }
}

function Adopt-AfyxLegacySkill {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$SkillsRoot,
        [Parameter(Mandatory)][string]$Target,
        [Parameter(Mandatory)][string]$Component,
        [Parameter(Mandatory)][ValidateSet('afyx', 'upstream')][string]$Owner,
        [string]$Version = '', [string]$LegacyVersion = '', [string]$LegacyContentSha256 = '',
        [string]$SourceRepository = '', [string]$SourceRevision = ''
    )
    Assert-AfyxSkillTarget -SkillsRoot $SkillsRoot -Target $Target
    Restore-AfyxInterruptedSkillTransaction -Target $Target
    $current = Get-AfyxSkillOwnership -Target $Target -Component $Component -ExpectedOwner $Owner
    if ($current -in @('AFYX_OWNED_UNMODIFIED', 'EXTERNAL_UPSTREAM')) { return 'ALREADY_ADOPTED' }
    if (Test-Path -LiteralPath (Join-Path $Target $script:MarkerName)) {
        throw "Refusing to adopt $Component because ownership metadata already exists but is not valid."
    }
    $provenance = Get-AfyxLegacySkillProvenance -Target $Target -Component $Component -Owner $Owner `
        -LegacyVersion $LegacyVersion -LegacyContentSha256 $LegacyContentSha256 `
        -SourceRepository $SourceRepository -SourceRevision $SourceRevision
    if ($provenance -ne 'MATCH') { throw "Refusing to adopt $Component because legacy provenance is $provenance." }
    $backup = Backup-AfyxSkill -Component $Component -Target $Target -Protect
    if ((Get-AfyxSkillDigest -Directory $backup) -ne (Get-AfyxSkillDigest -Directory $Target)) {
        throw "$Component adoption backup verification failed."
    }
    if ($Owner -eq 'upstream' -and (Get-AfyxLegacySkillProvenance -Target $backup -Component $Component -Owner $Owner `
        -LegacyVersion $LegacyVersion -LegacyContentSha256 $LegacyContentSha256 `
        -SourceRepository $SourceRepository -SourceRevision $SourceRevision) -ne 'MATCH') {
        throw "$Component adoption backup provenance verification failed."
    }
    $exclude = Join-Path $Target '.git\info\exclude'
    $excludeEntry = "/$script:MarkerName"
    $excludeAlreadyPresent = (Test-Path -LiteralPath $exclude) -and ($excludeEntry -in @(Get-Content -LiteralPath $exclude))
    try {
        Write-AfyxSkillMarker -Target $Target -Component $Component -Owner $Owner -Version $Version `
            -SourceRepository $SourceRepository -SourceRevision $SourceRevision
        $expected = if ($Owner -eq 'afyx') { 'AFYX_OWNED_UNMODIFIED' } else { 'EXTERNAL_UPSTREAM' }
        if ((Get-AfyxSkillOwnership -Target $Target -Component $Component -ExpectedOwner $Owner) -ne $expected) {
            throw "$Component post-adoption ownership verification failed."
        }
    } catch {
        Remove-Item -LiteralPath (Join-Path $Target $script:MarkerName) -Force -ErrorAction SilentlyContinue
        if ($Owner -eq 'upstream' -and -not $excludeAlreadyPresent -and (Test-Path -LiteralPath $exclude)) {
            $remaining = @(Get-Content -LiteralPath $exclude | Where-Object { $_ -ne $excludeEntry })
            [IO.File]::WriteAllLines($exclude, $remaining, (New-Object Text.UTF8Encoding($false)))
        }
        throw
    }
    Remove-Item -LiteralPath "$backup.afyx-active" -Force -ErrorAction Stop
    return "ADOPTED backup=$backup"
}

function Assert-AfyxBackupPath {
    param([Parameter(Mandatory)][string]$Path)
    $current = [IO.Path]::GetFullPath($Path)
    while ($current) {
        $item = Get-Item -LiteralPath $current -Force -ErrorAction SilentlyContinue
        if ($null -ne $item) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Refusing reparse-point backup path: $current"
            }
        }
        $parent = Split-Path -Parent $current
        if ($parent -eq $current) { break }
        $current = $parent
    }
}

# Unlike the skill ownership digest, recovery verification includes ownership
# markers, .git, hidden files and empty directories. Links are never followed.
function Get-AfyxBackupDigest {
    param([Parameter(Mandatory)][string]$Directory)
    Assert-AfyxBackupPath -Path $Directory
    $root = [IO.Path]::GetFullPath($Directory).TrimEnd('\', '/')
    if (-not (Test-Path -LiteralPath $root -PathType Container)) { throw "Backup source directory missing: $root" }
    $pending = New-Object 'System.Collections.Generic.Stack[string]'
    $pending.Push($root)
    $lines = New-Object 'System.Collections.Generic.List[string]'
    while ($pending.Count) {
        foreach ($item in @(Get-ChildItem -LiteralPath $pending.Pop() -Force -ErrorAction Stop)) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Refusing reparse-point backup content: $($item.FullName)" }
            $relative = $item.FullName.Substring($root.Length).TrimStart('\', '/').Replace('\', '/')
            if ($relative -match '[\r\n]') { throw 'Backup paths containing newlines are unsupported.' }
            if ($item.PSIsContainer) {
                $lines.Add("D  $relative")
                $pending.Push($item.FullName)
            } else {
                $digest = (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
                $lines.Add("F $digest  $relative")
            }
        }
    }
    $lines.Sort([StringComparer]::Ordinal)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($lines -join "`n") + "`n")))).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

function Backup-AfyxSkill {
    [CmdletBinding()]
    param([Parameter(Mandatory)][ValidatePattern('^[a-z0-9][a-z0-9-]*$')][string]$Component, [Parameter(Mandatory)][string]$Target, [switch]$Protect)
    $componentRoot = Join-Path (Get-AfyxBackupRoot) $Component
    Assert-AfyxBackupPath -Path $componentRoot
    New-Item -ItemType Directory -Force -Path $componentRoot -ErrorAction Stop | Out-Null
    Assert-AfyxBackupPath -Path $componentRoot
    $limit = if ($env:AFYX_BACKUP_LIMIT -match '^\d+$') { [int]$env:AFYX_BACKUP_LIMIT } else { 20 }
    if ($limit -le 0) { $limit = 20 }
    $lockPath = Join-Path $componentRoot '.afyx-backup.lock'
    try { $lock = [IO.File]::Open($lockPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None) }
    catch { throw "Backup already active or stale lock requires inspection: $lockPath" }
    try {
        $before = Get-AfyxBackupDigest -Directory $Target
        $destination = Join-Path $componentRoot "$(Get-Date -Format 'yyyyMMdd-HHmmss')-$([guid]::NewGuid().ToString('N'))"
        Copy-Item -LiteralPath $Target -Destination $destination -Recurse -Force -ErrorAction Stop
        $copied = Get-AfyxBackupDigest -Directory $destination
        if ($copied -ne $before -or (Get-AfyxBackupDigest -Directory $Target) -ne $before) {
            throw "Backup verification failed; history and incomplete copy preserved: $destination"
        }
        $receipt = "$destination.afyx-backup"
        [IO.File]::WriteAllText($receipt, "AfyxSkillBackup/v1`n$Component`n$(Split-Path -Leaf $destination)`n$copied`n", (New-Object Text.UTF8Encoding($false)))
        if ($Protect) { [IO.File]::WriteAllText("$destination.afyx-active", 'active rollback', (New-Object Text.UTF8Encoding($false))) }
        # Only completed, still-verifiable AFYX receipts count toward retention.
        # Legacy, modified, active and foreign entries are preserved separately.
        $eligible = @(foreach ($entry in @(Get-ChildItem -LiteralPath $componentRoot -Directory -Force)) {
            $candidate = $entry.FullName
            if ($entry.Name -notmatch '^\d{8}-\d{6}-[\w-]+$' -or ($null -ne (Get-Item -LiteralPath "$candidate.afyx-active" -Force -ErrorAction SilentlyContinue))) { continue }
            try {
                Assert-AfyxBackupPath -Path "$candidate.afyx-backup"
                $record = [IO.File]::ReadAllLines("$candidate.afyx-backup")
                if ($record.Count -eq 4 -and $record[0] -eq 'AfyxSkillBackup/v1' -and $record[1] -eq $Component -and
                    $record[2] -eq $entry.Name -and $record[3] -match '^[0-9a-f]{64}$' -and
                    (Get-AfyxBackupDigest -Directory $candidate) -eq $record[3]) { $entry }
            } catch { Write-Verbose "Preserving unverified backup: $candidate" }
        }) | Sort-Object Name
        # Reserve a slot for this verified transaction backup; after successful
        # unpinning it must not leave ordinary completed history over the limit.
        $toPrune = @($eligible).Count + [int][bool]$Protect - $limit
        foreach ($entry in @($eligible)) {
            if ($toPrune -le 0) { break }
            if ($entry.FullName -eq $destination) { continue }
            # Full path remains an immediate child of the validated component root.
            Assert-AfyxBackupPath -Path $entry.FullName
            Remove-Item -LiteralPath $entry.FullName -Recurse -Force -ErrorAction Stop
            Remove-Item -LiteralPath "$($entry.FullName).afyx-backup" -Force -ErrorAction Stop
            $toPrune--
        }
        return $destination
    } finally {
        $lock.Dispose()
        Remove-Item -LiteralPath $lockPath -Force -ErrorAction Stop
    }
}

function Assert-AfyxBackupPurgeRoot {
    $root = Get-AfyxBackupRoot
    Assert-AfyxBackupPath -Path $root
    $volumeRoot = [IO.Path]::GetPathRoot($root)
    if ($root.TrimEnd('\', '/') -eq $volumeRoot.TrimEnd('\', '/') -or
        ((Test-Path -LiteralPath $root) -and -not (Test-Path -LiteralPath $root -PathType Container))) {
        throw 'Refusing unsafe backup purge root.'
    }
}

function Remove-AfyxRetainedBackups {
    [CmdletBinding(SupportsShouldProcess)]
    param(
        [Parameter(Mandatory)][ValidatePattern('^[a-z0-9][a-z0-9-]*$')][string]$Component,
        [ValidateSet(0, 5)][int]$Keep = 0
    )
    $root = Join-Path (Get-AfyxBackupRoot) $Component
    Assert-AfyxBackupPath -Path $root
    if (-not (Test-Path -LiteralPath $root -PathType Container)) { return }
    $lockPath = Join-Path $root '.afyx-backup.lock'
    $lock = $null
    if (-not $WhatIfPreference) {
        $lock = [IO.File]::Open($lockPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    } else {
        Assert-AfyxBackupPath -Path $lockPath
        if (Test-Path -LiteralPath $lockPath) { throw 'Backup lock is active; purge preview refused.' }
    }
    try {
        $plan = Invoke-AfyxCoreRetentionPlan -ComponentRoot $root -Component $Component -Keep $Keep
        if ($null -ne $plan) {
            $removeItems = @($plan.toRemove | ForEach-Object { Get-Item -LiteralPath $_.path -Force })
        } else {
            $verified = @(foreach ($entry in Get-ChildItem -LiteralPath $root -Directory -Force) {
                $candidate = $entry.FullName
                if ($entry.Name -notmatch '^\d{8}-\d{6}-[a-zA-Z0-9_-]+$' -or
                    (Get-Item -LiteralPath "$candidate.afyx-active" -Force -ErrorAction SilentlyContinue)) { continue }
                try {
                    Assert-AfyxBackupPath -Path "$candidate.afyx-backup"
                    $record = [IO.File]::ReadAllLines("$candidate.afyx-backup")
                    if ($record.Count -eq 4 -and $record[0] -eq 'AfyxSkillBackup/v1' -and
                        $record[1] -ceq $Component -and $record[2] -ceq $entry.Name -and
                        $record[3] -cmatch '^[0-9a-f]{64}$' -and (Get-AfyxBackupDigest -Directory $candidate) -ceq $record[3]) { $entry }
                } catch { Write-Verbose "Preserving unverified backup: $candidate" }
            })
            $verified = @($verified | Sort-Object Name -Descending)
            $removeItems = @($verified | Select-Object -Skip $Keep)
        }
        foreach ($entry in $removeItems) {
            $candidate = $entry.FullName
            if ($PSCmdlet.ShouldProcess($candidate, 'Purge verified AFYX skill backup')) {
                Assert-AfyxBackupPath -Path $candidate
                if (Get-Item -LiteralPath "$candidate.afyx-active" -Force -ErrorAction SilentlyContinue) {
                    throw 'Backup is active; purge refused.'
                }
                Assert-AfyxBackupPath -Path "$candidate.afyx-backup"
                $current = [IO.File]::ReadAllLines("$candidate.afyx-backup")
                if ($current.Count -ne 4 -or $current[0] -cne 'AfyxSkillBackup/v1' -or
                    $current[1] -cne $Component -or $current[2] -cne $entry.Name -or
                    (Get-AfyxBackupDigest -Directory $candidate) -cne $current[3]) {
                    throw 'Backup evidence changed; purge refused.'
                }
                Remove-Item -LiteralPath $candidate -Recurse -Force -Confirm:$false -ErrorAction Stop
                Remove-Item -LiteralPath "$candidate.afyx-backup" -Force -Confirm:$false -ErrorAction Stop
            }
        }
    } finally {
        if ($lock) {
            $lock.Dispose()
            Remove-Item -LiteralPath $lockPath -Force -Confirm:$false -ErrorAction Stop
        }
    }
}

function Install-AfyxSkillTransaction {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$SkillsRoot, [Parameter(Mandatory)][string]$Component,
        [Parameter(Mandatory)][string]$Name, [Parameter(Mandatory)][string]$Stage,
        [Parameter(Mandatory)][string]$Target, [Parameter(Mandatory)][ValidateSet('afyx', 'upstream')][string]$Owner,
        [string]$Version = '', [string]$SourceRepository = '', [string]$SourceRevision = '', [switch]$AuthorizeUnproven
    )
    Assert-AfyxSkillTarget -SkillsRoot $SkillsRoot -Target $Target
    Restore-AfyxInterruptedSkillTransaction -Target $Target
    if ((Get-Item -LiteralPath $Stage -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "$Name staging directory is a reparse point." }
    Write-AfyxSkillMarker -Target $Stage -Component $Component -Owner $Owner -Version $Version -SourceRepository $SourceRepository -SourceRevision $SourceRevision
    $state = Get-AfyxSkillOwnership -Target $Target -Component $Component -ExpectedOwner $Owner
    if ($state -eq 'AFYX_OWNED_MODIFIED' -and -not $AuthorizeUnproven) {
        throw "Refusing to replace $Target ($state) without explicit repair authorization."
    }
    if ($state -notin @('NOT_INSTALLED', 'AFYX_OWNED_UNMODIFIED', 'AFYX_OWNED_MODIFIED', 'EXTERNAL_UPSTREAM')) {
        throw "Refusing to take ownership of $Target ($state)."
    }
    if ($state -eq 'UNSAFE') { throw "Refusing unsafe skill target $Target." }
    $old = Join-Path (Split-Path -Parent $Target) ".$((Split-Path -Leaf $Target)).afyx-old"
    $discard = "$old-$([guid]::NewGuid().ToString('N'))"
    $backup = ''
    $hadExisting = Test-Path -LiteralPath $Target
    $movedToOld = $false
    $movedStageToTarget = $false
    if ($hadExisting) {
        $backup = Backup-AfyxSkill -Component $Component -Target $Target -Protect
        Move-Item -LiteralPath $Target -Destination $old -ErrorAction Stop
        $movedToOld = $true
    }
    try {
        Move-Item -LiteralPath $Stage -Destination $Target -ErrorAction Stop
        $movedStageToTarget = $true
        $installed = Get-AfyxSkillOwnership -Target $Target -Component $Component -ExpectedOwner $Owner
        if ($installed -notin @('AFYX_OWNED_UNMODIFIED', 'EXTERNAL_UPSTREAM')) { throw "$Name post-install ownership verification failed." }
        # Set the old version aside whole, so a locked file cannot turn it into a half-deleted rollback source.
        if ($movedToOld) { Move-Item -LiteralPath $old -Destination $discard -ErrorAction Stop; $movedToOld = $false }
        if ($backup) { Remove-Item -LiteralPath "$backup.afyx-active" -Force -ErrorAction SilentlyContinue; Write-Verbose "Backup: $backup" }
    } catch {
        $rollbackOk = $true
        if ($movedStageToTarget -and (Test-Path -LiteralPath $Target)) {
            Remove-Item -LiteralPath $Target -Recurse -Force -ErrorAction SilentlyContinue
        }
        if ($movedToOld -and (Test-Path -LiteralPath $old) -and -not (Test-Path -LiteralPath $Target)) {
            Move-Item -LiteralPath $old -Destination $Target -ErrorAction SilentlyContinue
            $restored = Get-AfyxSkillOwnership -Target $Target -Component $Component -ExpectedOwner $Owner
            if ($restored -in @('AFYX_OWNED_UNMODIFIED', 'AFYX_OWNED_MODIFIED', 'EXTERNAL_UPSTREAM')) {
                if ($backup) { Remove-Item -LiteralPath "$backup.afyx-active" -Force -ErrorAction SilentlyContinue }
            } else {
                $rollbackOk = $false
            }
        } elseif ($movedToOld) {
            $rollbackOk = $false
        }
        if (-not $rollbackOk) {
            throw "$Name installation failed and rollback verification was incomplete; protected backup preserved at $backup."
        }
        throw
    }
    if (Test-Path -LiteralPath $discard) {
        Remove-Item -LiteralPath $discard -Recurse -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $discard) { Write-Warning "$Name is installed. The previous version is still in use and can be deleted later: $discard" }
    }
}

function Remove-AfyxSkillSafely {
    [CmdletBinding(SupportsShouldProcess)]
    param([Parameter(Mandatory)][string]$SkillsRoot, [Parameter(Mandatory)][string]$Component, [Parameter(Mandatory)][string]$Target, [Parameter(Mandatory)][string]$ExpectedOwner)
    Assert-AfyxSkillTarget -SkillsRoot $SkillsRoot -Target $Target
    Restore-AfyxInterruptedSkillTransaction -Target $Target
    $state = Get-AfyxSkillOwnership -Target $Target -Component $Component -ExpectedOwner $ExpectedOwner
    if ($state -eq 'NOT_INSTALLED') { return }
    if ($state -notin @('AFYX_OWNED_UNMODIFIED', 'EXTERNAL_UPSTREAM')) { throw "Refusing to remove $Target because installed ownership is $state." }
    if ($PSCmdlet.ShouldProcess($Target, 'Back up and remove installed skill')) {
        $backup = Backup-AfyxSkill -Component $Component -Target $Target -Protect
        # Set the folder aside whole, so a locked file cannot leave a half-deleted skill that nothing accepts any more.
        $discard = Join-Path (Split-Path -Parent $Target) (".afyx-$Component.discard." + [guid]::NewGuid().ToString('N'))
        Move-Item -LiteralPath $Target -Destination $discard -ErrorAction Stop
        Remove-Item -LiteralPath $discard -Recurse -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $discard) { Write-Warning "$Component is removed. A file in it is still in use; delete the rest later: $discard" }
        Remove-Item -LiteralPath "$backup.afyx-active" -Force -ErrorAction Stop
        Write-Host "Removed: $Target (backup: $backup)"
    }
}

function Migrate-AfyxLegacySkills {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string[]]$TargetRoots,
        [string]$BundledEfficientCoding,
        [string]$BundledOdooEngineering,
        [hashtable]$ExcludeComponents = @{}
    )
    $legacyPairs = @(
        @{ Legacy = 'efficient-coding'; Canonical = 'afyx-efficient-coding'; Name = 'Afyx Efficient Coding'; Source = $BundledEfficientCoding },
        @{ Legacy = 'odoo-engineering'; Canonical = 'afyx-odoo-engineering'; Name = 'Afyx Odoo Engineering'; Source = $BundledOdooEngineering }
    )
    foreach ($root in ($TargetRoots | Where-Object { $_ } | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $root -PathType Container)) { continue }
        foreach ($pair in $legacyPairs) {
            if ($ExcludeComponents.ContainsKey($pair.Legacy) -or $ExcludeComponents.ContainsKey($pair.Canonical)) { continue }
            $legacyPath = Join-Path $root $pair.Legacy
            $canonicalPath = Join-Path $root $pair.Canonical
            if (-not (Test-Path -LiteralPath $legacyPath -PathType Container)) { continue }

            $legacyOwnership = Get-AfyxSkillOwnership -Target $legacyPath -Component $pair.Legacy -ExpectedOwner 'afyx'
            if ($legacyOwnership -ne 'AFYX_OWNED_UNMODIFIED') {
                $contract = Get-AfyxComponentContract | Where-Object { $_.id -eq $pair.Canonical }
                $proof = Get-AfyxLegacySkillProvenance -Target $legacyPath -Component $pair.Legacy -Owner 'afyx' -LegacyVersion $contract.legacy_version -LegacyContentSha256 $contract.legacy_content_digest
                if ($proof -ne 'MATCH') {
                    Write-Host "[LEGACY-DETECTED] $($pair.Legacy) preserved; ownership not verified."
                    continue
                }
            }
            $backup = Backup-AfyxSkill -Component $pair.Canonical -Target $legacyPath -Protect
            if ($pair.Source -and (Test-Path -LiteralPath $pair.Source)) {
                $installedState = Get-AfyxSkillOwnership -Target $canonicalPath -Component $pair.Canonical -ExpectedOwner 'afyx'
                if ($installedState -ne 'AFYX_OWNED_UNMODIFIED') {
                    $stage = Join-Path $root ".$($pair.Canonical).afyx-stage-$([guid]::NewGuid().ToString('N'))"
                    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
                    Copy-Item -LiteralPath $pair.Source -Destination $stage -Recurse -Force -ErrorAction Stop
                    try {
                        Install-AfyxSkillTransaction -SkillsRoot $root -Component $pair.Canonical -Name $pair.Name `
                            -Stage $stage -Target $canonicalPath -Owner 'afyx'
                    } finally {
                        if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
                    }
                }
            }

            $canonicalState = Get-AfyxSkillOwnership -Target $canonicalPath -Component $pair.Canonical -ExpectedOwner 'afyx'
            if ($canonicalState -eq 'AFYX_OWNED_UNMODIFIED') {
                Remove-Item -LiteralPath $legacyPath -Recurse -Force -ErrorAction Stop
                if (Test-Path -LiteralPath "$backup.afyx-active") {
                    Remove-Item -LiteralPath "$backup.afyx-active" -Force -ErrorAction SilentlyContinue
                }
                Write-Host "[MIGRATED] $($pair.Legacy) -> $($pair.Canonical) at $root (backup: $backup)"
            } else {
                Write-Warning "Legacy migration kept $legacyPath because canonical verification was $canonicalState."
            }
        }
    }
}

# Which folders receive the skills of the selected hosts; install, verify and uninstall all ask here.
# Codex and Antigravity both read ~/.agents/skills, and Codex loads nothing for $name when two skills share that name,
# so both use that one copy. shared-skills-hosts records which hosts need it: it is removed with the last of them.
function Get-AfyxSkillRoots {
    param(
        [string[]]$Provider = @(), [string]$ProviderScope = 'global', [string]$SkillsRoot,
        [Parameter(Mandatory)][string]$CodexHome, [Parameter(Mandatory)][string]$WorkspaceRoot, [Parameter(Mandatory)][string]$GeminiHome,
        [Parameter(Mandatory)][string]$ClaudeHome, [Parameter(Mandatory)][string]$AfyxInstallRoot, [switch]$Uninstall
    )
    $WorkspaceRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($WorkspaceRoot)
    $shared = Join-Path $env:USERPROFILE '.agents\skills'
    $workspaceSkills = Join-Path $WorkspaceRoot '.agents\skills'
    $codexHomeSkills = Join-Path $CodexHome 'skills'
    $main = if ($SkillsRoot) { $SkillsRoot } else { $shared }
    $sharedId = Get-AfyxPathIdentity $shared
    $mainShared = (Get-AfyxPathIdentity $main) -eq $sharedId
    $codex = 'codex' -in $Provider
    $workspaceAntigravity = 'antigravity' -in $Provider -and $ProviderScope -eq 'workspace'
    $installed = [bool](Get-ChildItem -Path (Join-Path $shared 'afyx-*\.afyx-install.json') -Force -ErrorAction SilentlyContinue | Select-Object -First 1)
    $hostsPath = Join-Path $AfyxInstallRoot 'shared-skills-hosts'
    # An installation from before this record belongs to Codex. A record without skills is a leftover.
    $recorded = Test-Path -LiteralPath $hostsPath -PathType Leaf
    $hosts = @(if (-not $installed) { } elseif ($recorded) { Get-Content -LiteralPath $hostsPath | ForEach-Object { $_.Trim() } | Where-Object { $_ -in @('codex', 'antigravity') } } else { 'codex' })
    $usesShared = $workspaceAntigravity -and $mainShared -and ($codex -or $installed -or (Get-AfyxPathIdentity $workspaceSkills) -eq $sharedId)
    $roots = @(); $duplicates = @(); $kept = $null
    if ($Uninstall) {
        $leaving = @($hosts | Where-Object { $_ -in $Provider })
        $hosts = @($hosts | Where-Object { $_ -notin $Provider })
        if ($codex -or $leaving.Count) {
            $roots += $main
        }
        if ($codex) { $roots += $codexHomeSkills }
        if ($workspaceAntigravity) { $roots += $workspaceSkills }
        # Whatever the folder is called here (home as the project, Codex home beside it), the shared copy stays while another host needs it.
        if (-not $SkillsRoot -and $hosts.Count) {
            $own = @($roots | Where-Object { (Get-AfyxPathIdentity $_) -ne $sharedId })
            if ($own.Count -ne $roots.Count) { $kept = $shared; $roots = $own }
        }
    } else {
        if ($codex) {
            $roots += $main
            # Beside AFYX skills in the shared folder, a copy here would be the second one Codex finds.
            if (-not $mainShared -and -not $workspaceAntigravity -and -not $installed) { $roots += $codexHomeSkills }
        }
        if ($workspaceAntigravity) { $roots += $(if ($usesShared) { $shared } else { $workspaceSkills }) }
        if ($mainShared -and $codex) { $duplicates += $codexHomeSkills }
        if ($mainShared -and ($codex -or $usesShared)) { $duplicates += $workspaceSkills }
        # The same folder under another name is not a second copy.
        $duplicates = @($duplicates | Where-Object { $id = Get-AfyxPathIdentity $_; $id -and $id -ne $sharedId })
        if ($mainShared -and $codex -and 'codex' -notin $hosts) { $hosts += 'codex' }
        if ($usesShared -and 'antigravity' -notin $hosts) { $hosts += 'antigravity' }
    }
    if ('antigravity' -in $Provider -and $ProviderScope -ne 'workspace') {
        $roots += @('config\skills', 'antigravity-cli\skills', 'antigravity\skills' | ForEach-Object { Join-Path $GeminiHome $_ })
    }
    if ('claude' -in $Provider) {
        $roots += $(if ($ProviderScope -eq 'workspace') { Join-Path $WorkspaceRoot '.claude\skills' } else { Join-Path $ClaudeHome 'skills' })
    }
    # Without a host folder of its own (Claude Desktop) the shared copy is never its to remove.
    if ($Uninstall -and -not $SkillsRoot -and -not $roots.Count -and $hosts.Count) { $kept = $shared }
    $seen = @{}
    $roots = @($roots | Where-Object { $id = Get-AfyxPathIdentity $_; if (-not $id) { $id = $_ }; -not $seen.ContainsKey($id) -and ($seen[$id] = $true) })
    [pscustomobject]@{ Roots = $roots; Duplicates = $duplicates; WorkspaceSkills = $workspaceSkills; Kept = $kept; Hosts = $hosts; HostsPath = $hostsPath; Record = $recorded -or (-not $Uninstall -and $mainShared -and ($codex -or $usesShared)) }
}

function Set-AfyxSharedSkillHosts([string]$Path, [string[]]$Hosts) {
    if (-not $Hosts.Count) { Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue; return }
    New-Item -ItemType Directory -Path (Split-Path -Parent $Path) -Force | Out-Null
    [IO.File]::WriteAllText($Path, (@($Hosts | Select-Object -Unique) -join "`n") + "`n")
}

Export-ModuleMember -Function Get-AfyxSkillRoots, Set-AfyxSharedSkillHosts, Assert-AfyxSkillTarget, Restore-AfyxInterruptedSkillTransaction, Get-AfyxSkillDigest, Write-AfyxSkillMarker, Get-AfyxSkillOwnership, Get-AfyxLegacySkillProvenance, Adopt-AfyxLegacySkill, Backup-AfyxSkill, Assert-AfyxBackupPurgeRoot, Remove-AfyxRetainedBackups, Install-AfyxSkillTransaction, Remove-AfyxSkillSafely, Migrate-AfyxLegacySkills
