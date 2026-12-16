[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }),
    [string]$VSCodeUserTasksPath = (Join-Path $env:APPDATA 'Code\User\tasks.json'),
    [string]$HooksPath,
    [switch]$SkipVSCodeTask,
    [switch]$Uninstall
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -lt 7) {
    throw 'Codex Usage Tracker requires PowerShell 7+. Core Afyx installation compatibility is separate.'
}

$sourceRoot = Join-Path (Split-Path -Parent $PSScriptRoot) 'tools\afyx-usage-intelligence'
if (-not (Test-Path -LiteralPath $sourceRoot)) {
    $sourceRoot = Join-Path (Split-Path -Parent $PSScriptRoot) 'tools\codex-usage'
}
function Resolve-AfyxCanonicalPath {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path)) { return '' }
    $full = [IO.Path]::GetFullPath($Path)
    if ([IO.Path]::DirectorySeparatorChar -ne '\') { return $full }
    if (-not ('AfyxNativePathHelper' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class AfyxNativePathHelper {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetLongPathNameW(string lpszShortPath, StringBuilder lpszLongPath, uint cchBuffer);
    public static string ToLongPath(string path) {
        if (string.IsNullOrEmpty(path)) return path;
        var sb = new StringBuilder(32768);
        uint len = GetLongPathNameW(path, sb, (uint)sb.Capacity);
        if (len > 0 && len < sb.Capacity) return sb.ToString();
        return path;
    }
}
'@ -ErrorAction SilentlyContinue | Out-Null
    }
    $probe = $full
    $suffix = [System.Collections.Generic.List[string]]::new()
    while ($probe -and -not (Test-Path -LiteralPath $probe)) {
        $parent = Split-Path -Parent $probe
        if (-not $parent -or $parent -eq $probe) { break }
        $suffix.Insert(0, (Split-Path -Leaf $probe))
        $probe = $parent
    }
    $resolvedBase = if ($probe -and (Test-Path -LiteralPath $probe) -and ('AfyxNativePathHelper' -as [type])) {
        [AfyxNativePathHelper]::ToLongPath($probe)
    } else {
        $probe
    }
    foreach ($part in $suffix) { $resolvedBase = Join-Path $resolvedBase $part }
    return [IO.Path]::GetFullPath($resolvedBase)
}
function Test-StopHookCommandMatchesPath {
    param([string]$Command, [string]$ExpectedPath)
    if ([string]::IsNullOrWhiteSpace($Command) -or [string]::IsNullOrWhiteSpace($ExpectedPath)) { return $false }
    $expectedCanonical = Resolve-AfyxCanonicalPath -Path $ExpectedPath
    if ($Command -match '(?i)-File\s+"([^"]+)"' -or $Command -match '(?i)-File\s+([^\s"]+)') {
        $actualPath = $Matches[1].Replace('\"', '"')
        $actualCanonical = Resolve-AfyxCanonicalPath -Path $actualPath
        if ([string]::Equals($actualCanonical, $expectedCanonical, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    return $Command -match [regex]::Escape($expectedCanonical)
}
$CodexHome = Resolve-AfyxCanonicalPath -Path $CodexHome
$toolsRoot = Join-Path $CodexHome 'tools'
if (-not $HooksPath) { $HooksPath = Join-Path $CodexHome 'hooks.json' }
else { $HooksPath = Resolve-AfyxCanonicalPath -Path $HooksPath }
$usageContract = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'components.json') | ConvertFrom-Json).components | Where-Object { $_.id -eq 'afyx-usage-intelligence' }
$runtimeFiles = @($usageContract.required_files -split ';')
if (-not ($runtimeFiles -contains 'metadata.json') -and (Test-Path -LiteralPath (Join-Path $sourceRoot 'metadata.json') -PathType Leaf)) {
    $runtimeFiles += 'metadata.json'
}
$taskLabel = 'Codex: Watch Token Usage'
$hookMarker = 'Afyx Codex Usage Tracking'

function Read-JsonDocument {
    param([string]$Path, [string]$Kind)

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    try { return Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json -Depth 50 -ErrorAction Stop }
    catch { throw "Existing $Kind is not strict JSON; refusing to overwrite it: $Path" }
}

function Write-JsonDocument {
    param([string]$Path, [object]$Document, [string]$Action)

    $json = $Document | ConvertTo-Json -Depth 50
    if ((Test-Path -LiteralPath $Path -PathType Leaf) -and (Get-Content -Raw -LiteralPath $Path) -eq $json) { return $false }
    if (-not $PSCmdlet.ShouldProcess($Path, $Action)) { return $false }
    $parent = Split-Path -Parent $Path
    if ($parent) { [IO.Directory]::CreateDirectory($parent) | Out-Null }
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
        Copy-Item -LiteralPath $Path -Destination "$Path.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss-fff')"
    }
    $temporary = "$Path.tmp-$PID"
    [IO.File]::WriteAllText($temporary, $json, [Text.UTF8Encoding]::new($false))
    Move-Item -Force -LiteralPath $temporary -Destination $Path
    return $true
}

function Test-AfyxHookHandler {
    param([object]$Handler)

    if ($null -eq $Handler) { return $false }
    if ($Handler.PSObject.Properties['statusMessage'] -and [string]$Handler.statusMessage -eq $hookMarker) { return $true }
    foreach ($property in @('command', 'commandWindows')) {
        if ($Handler.PSObject.Properties[$property] -and [string]$Handler.$property -match '(?i)codex-usage-stop\.ps1') { return $true }
    }
    return $false
}

function Update-HooksDocument {
    param([switch]$Remove)

    $document = Read-JsonDocument -Path $HooksPath -Kind 'Codex hooks file'
    if ($Remove -and $null -eq $document) { return }
    if ($null -eq $document) { $document = [pscustomobject]@{ hooks = [pscustomobject]@{} } }
    if (-not $document.PSObject.Properties['hooks']) { $document | Add-Member -NotePropertyName hooks -NotePropertyValue ([pscustomobject]@{}) }
    if ($null -eq $document.hooks) { $document.hooks = [pscustomobject]@{} }

    $stopGroups = if ($document.hooks.PSObject.Properties['Stop']) { @($document.hooks.Stop) } else { @() }
    $keptGroups = [System.Collections.Generic.List[object]]::new()
    foreach ($group in $stopGroups) {
        $handlers = if ($group.PSObject.Properties['hooks']) { @($group.hooks) } else { @() }
        $ownedCount = @($handlers | Where-Object { Test-AfyxHookHandler $_ }).Count
        if ($ownedCount -eq 0) { $keptGroups.Add($group); continue }
        $remaining = @($handlers | Where-Object { -not (Test-AfyxHookHandler $_) })
        if ($remaining.Count -gt 0) {
            $group.hooks = $remaining
            $keptGroups.Add($group)
        }
    }

    if (-not $Remove) {
        $stopScript = Join-Path $toolsRoot 'codex-usage-stop.ps1'
        $quotedPath = '"' + $stopScript.Replace('"', '\"') + '"'
        $command = "pwsh -NoProfile -ExecutionPolicy Bypass -File $quotedPath"
        $handler = [pscustomobject]@{
            type = 'command'
            command = $command
            commandWindows = $command
            timeout = 3
            statusMessage = $hookMarker
        }
        $keptGroups.Add([pscustomobject]@{ hooks = @($handler) })
    }

    if ($document.hooks.PSObject.Properties['Stop']) {
        $document.hooks.Stop = $keptGroups.ToArray()
    } elseif ($keptGroups.Count -gt 0) {
        $document.hooks | Add-Member -NotePropertyName Stop -NotePropertyValue $keptGroups.ToArray()
    }
    if ($Remove -and $keptGroups.Count -eq 0 -and $document.hooks.PSObject.Properties['Stop']) {
        $document.hooks.PSObject.Properties.Remove('Stop')
    }
    [void](Write-JsonDocument -Path $HooksPath -Document $document -Action $(if ($Remove) { 'Remove Afyx usage Stop hook' } else { 'Configure Afyx usage Stop hook' }))
}

function Update-VSCodeTaskDocument {
    param([switch]$Remove)

    $document = Read-JsonDocument -Path $VSCodeUserTasksPath -Kind 'VS Code tasks file'
    if ($Remove) {
        if ($null -eq $document -or -not $document.PSObject.Properties['tasks']) { return }
        $document.tasks = @($document.tasks | Where-Object { [string]$_.label -ne $taskLabel })
    } else {
        $template = Get-Content -Raw -LiteralPath (Join-Path $sourceRoot 'vscode-user-task.json') | ConvertFrom-Json -Depth 20
        $newTask = $template.tasks[0]
    $installedHome = [IO.Path]::GetFullPath($CodexHome)
    $newTask.command = Join-Path $PSHOME $(if ($IsWindows) { 'pwsh.exe' } else { 'pwsh' })
    $newTask.options.cwd = $installedHome
    $newTask.args[-1] = Join-Path $installedHome 'tools/codex-usage-watch.ps1'
    $newTask.args = @($newTask.args) + @('-CodexHome', $installedHome)
        if ($null -eq $document) { $document = $template }
        else {
            if (-not $document.PSObject.Properties['tasks']) { $document | Add-Member -NotePropertyName tasks -NotePropertyValue @() }
            $document.tasks = @($document.tasks | Where-Object { [string]$_.label -ne $taskLabel }) + $newTask
        }
    }
    [void](Write-JsonDocument -Path $VSCodeUserTasksPath -Document $document -Action $(if ($Remove) { 'Remove Afyx VS Code usage task' } else { 'Install global VS Code usage task' }))
}

if ($Uninstall) {
    $trackerPresent = @($runtimeFiles | Where-Object { Test-Path -LiteralPath (Join-Path $toolsRoot $_) -PathType Leaf }).Count -gt 0
    Update-HooksDocument -Remove
    if (-not $SkipVSCodeTask) { Update-VSCodeTaskDocument -Remove }
    foreach ($file in $runtimeFiles) {
        $target = Join-Path $toolsRoot $file
        if ((Test-Path -LiteralPath $target -PathType Leaf) -and $PSCmdlet.ShouldProcess($target, 'Remove Afyx usage tracker runtime file')) {
            Remove-Item -LiteralPath $target -Force
        }
    }
    $trackerOutcome = if (-not $trackerPresent) { 'not installed' } elseif ($WhatIfPreference) { 'would be removed' } else { 'removed' }
    Write-Host "Codex Usage Tracking: $trackerOutcome (unrelated hooks and tasks preserved)"
    return
}

# Validate user-owned JSON before copying runtime files so malformed configuration
# cannot leave a partially updated installation.
$existingHooks = Read-JsonDocument -Path $HooksPath -Kind 'Codex hooks file'
$runtimeOwned = $false
if ($existingHooks -and $existingHooks.PSObject.Properties['hooks'] -and $existingHooks.hooks -and $existingHooks.hooks.PSObject.Properties['Stop']) {
    $expectedStopScript = Resolve-AfyxCanonicalPath -Path (Join-Path $toolsRoot 'codex-usage-stop.ps1')
    $runtimeOwned = @($existingHooks.hooks.Stop | ForEach-Object { $_.hooks } | Where-Object {
        (Test-AfyxHookHandler $_) -and @($_.PSObject.Properties | Where-Object {
            $_.Name -in @('command', 'commandWindows') -and (Test-StopHookCommandMatchesPath -Command ([string]$_.Value) -ExpectedPath $expectedStopScript)
        }).Count
    }).Count -gt 0
}
if (-not $SkipVSCodeTask) { [void](Read-JsonDocument -Path $VSCodeUserTasksPath -Kind 'VS Code tasks file') }

if ($PSCmdlet.ShouldProcess($toolsRoot, 'Install Codex usage tracker runtime')) {
    foreach ($path in @($CodexHome, $toolsRoot) + @($runtimeFiles | ForEach-Object { Join-Path $toolsRoot $_ })) {
        $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Unsafe usage tracker path: $path" }
    }
    foreach ($file in $runtimeFiles) {
        $source = Join-Path $sourceRoot $file
        $target = Join-Path $toolsRoot $file
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Missing packaged tracker file: $file" }
        if (Test-Path -LiteralPath $target) {
            if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { throw "Invalid tracker target: $file" }
            if (-not $runtimeOwned -and (Get-FileHash -LiteralPath $target).Hash -ne (Get-FileHash -LiteralPath $source).Hash) {
                throw "Existing tracker file has no matching AFYX Stop hook ownership: $file"
            }
        }
    }
    [IO.Directory]::CreateDirectory($toolsRoot) | Out-Null
    foreach ($file in $runtimeFiles) {
        $source = Join-Path $sourceRoot $file
        $target = Join-Path $toolsRoot $file
        $sourceHash = (Get-FileHash -LiteralPath $source).Hash
        if (Test-Path -LiteralPath $target) {
            if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { throw "Invalid tracker target: $file" }
            $targetHash = (Get-FileHash -LiteralPath $target).Hash
            if ($sourceHash -eq $targetHash) { continue }
            if (-not $runtimeOwned) { throw "Existing tracker file has no matching AFYX Stop hook ownership: $file" }
            $backup = "$target.afyx-backup-$([guid]::NewGuid().ToString('N'))"
            Copy-Item -LiteralPath $target -Destination $backup
            if ((Get-FileHash -LiteralPath $backup).Hash -ne $targetHash) { throw "Tracker backup verification failed: $file" }
        }
        $staged = "$target.afyx-stage-$([guid]::NewGuid().ToString('N'))"
        try {
            Copy-Item -LiteralPath $source -Destination $staged
            if ((Get-FileHash -LiteralPath $staged).Hash -ne $sourceHash) { throw "Tracker staging verification failed: $file" }
            Move-Item -LiteralPath $staged -Destination $target -Force
        } finally {
            if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Force }
        }
    }
}

Update-HooksDocument
if (-not $SkipVSCodeTask) { Update-VSCodeTaskDocument }

if (-not $WhatIfPreference) {
    $missingRuntime = @($runtimeFiles | Where-Object { -not (Test-Path -LiteralPath (Join-Path $toolsRoot $_) -PathType Leaf) })
    if ($missingRuntime.Count -gt 0) { throw "Usage Tracker installation incomplete: $($missingRuntime -join ', ')" }
    $verifiedHooks = Read-JsonDocument -Path $HooksPath -Kind 'Codex hooks file'
    $verifiedHandlers = @($verifiedHooks.hooks.Stop | ForEach-Object { $_.hooks } | Where-Object { Test-AfyxHookHandler $_ })
    if ($verifiedHandlers.Count -ne 1) { throw "Expected exactly one Afyx Stop hook after installation; found $($verifiedHandlers.Count)." }
    $expectedStopPath = Resolve-AfyxCanonicalPath -Path (Join-Path $toolsRoot 'codex-usage-stop.ps1')
    $verifiedCommand = if ($verifiedHandlers[0].PSObject.Properties['commandWindows']) { [string]$verifiedHandlers[0].commandWindows } else { [string]$verifiedHandlers[0].command }
    if (-not (Test-StopHookCommandMatchesPath -Command $verifiedCommand -ExpectedPath $expectedStopPath)) { throw 'Installed Stop hook command does not point to the expected runtime script.' }
}

Write-Host 'Codex Usage Tracking: installed'
Write-Host 'Automatic UI usage message: configured'
Write-Host 'Terminal watcher fallback: installed'
Write-Host 'Usage doctor: installed'
if (-not $SkipVSCodeTask) { Write-Host 'VS Code User Task: installed' }
Write-Host 'Hook trust: review required via /hooks'
Write-Host 'Start a fresh Codex CLI session or reload VS Code after hook installation or changes.'
