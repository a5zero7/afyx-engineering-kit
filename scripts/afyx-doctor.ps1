[CmdletBinding()]
param(
    [string]$SkillsRoot,
    [string]$ProjectPath = (Get-Location).Path
)

# Afyx Engineering Doctor (Windows PowerShell / PowerShell 7). Read-only:
# reports component health from the shared contract (scripts/components.json),
# the environment, and the current project. It never installs, repairs, or
# writes anything, and it never opens the Afyx Graph database.

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSScriptRoot 'lib\AfyxComponents.psm1') -Force
$context = New-AfyxComponentContext -SkillsRoot $SkillsRoot
$script:Failures = 0
$script:Warnings = 0

function Write-Line([string]$State, [string]$Name, [string]$Detail = '') {
    if ($State -eq 'FAIL') { $script:Failures++ }
    if ($State -eq 'WARN') { $script:Warnings++ }
    $suffix = if ($Detail) { " - $Detail" } else { '' }
    Write-Host "[$State] $Name$suffix"
}

function Get-ToolVersion([string]$Command, [string[]]$Arguments) {
    $found = Get-Command $Command -ErrorAction SilentlyContinue
    if (-not $found) { return $null }
    try { return ((& $found.Source @Arguments 2>$null) -join ' ').Trim() } catch { return '' }
}

# ---- Freshness: cheap local evidence only (never opens the database) --------------------
# .afyx-graph/freshness.json is written by Afyx Graph after each index/sync:
#   { "schema_version": 1, "indexed_at": ISO-8601, "git_head": "<sha>"|null, "tracked_clean": true|false|null,
#     "embedded_git_heads": { "<embedded-root>/": "<sha>"|"" } | null,
#     "embedded_git_policy": { "<embedded-root>/": "<sha256 info/exclude|->:<sha256 config|->" } | null,
#     "gitlinks": <count>|null }
function Get-GitPolicyFingerprint([string]$RepoDir) {
    # "<sha256 info/exclude>:<sha256 config>", "-" for an absent file: the engine's gitPolicyFingerprint.
    try {
        $dotGit = Join-Path $RepoDir '.git'
        $gitDir = $dotGit
        if (Test-Path -LiteralPath $dotGit -PathType Leaf) {
            $match = [regex]::Match((Get-Content -Raw -LiteralPath $dotGit), '(?m)^gitdir:[ \t]*(.+?)[ \t]*\r?$')
            if (-not $match.Success) { return $null }
            $gitDir = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($RepoDir, $match.Groups[1].Value))
        }
        $common = $gitDir
        $commonFile = Join-Path $gitDir 'commondir'
        if (Test-Path -LiteralPath $commonFile -PathType Leaf) {
            $common = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($gitDir, (Get-Content -Raw -LiteralPath $commonFile).Trim()))
        }
        $digest = {
            param([string]$File)
            if (Test-Path -LiteralPath $File -PathType Leaf) { (Get-FileHash -Algorithm SHA256 -LiteralPath $File).Hash.ToLowerInvariant() } else { '-' }
        }
        return '{0}:{1}' -f (& $digest (Join-Path (Join-Path $common 'info') 'exclude')), (& $digest (Join-Path $common 'config'))
    } catch { return $null }
}
# The same rules as src/freshness.ts in the engine.
function Get-GraphFreshness([string]$Root) {
    $stateName = if ($env:AFYX_GRAPH_DIR) { $env:AFYX_GRAPH_DIR } else { '.afyx-graph' }
    $baseDirectory = Join-Path $Root $stateName
    $genDirectory = Join-Path $Root "$stateName-g2"
    if (Test-Path -LiteralPath $genDirectory) {
        if ((Get-Item -LiteralPath $genDirectory -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            return @{ State = 'INVALID'; Detail = 'g2 state directory is a reparse point' }
        }
    }
    $genDb = Join-Path $genDirectory 'afyx-graph.db'
    $legacyDb = Join-Path $baseDirectory 'afyx-graph.db'
    $stateDirectory = if ((Test-Path -LiteralPath $genDb -PathType Leaf) -or -not (Test-Path -LiteralPath $legacyDb -PathType Leaf)) { $genDirectory } else { $baseDirectory }
    if (Test-Path -LiteralPath $stateDirectory) {
        if ((Get-Item -LiteralPath $stateDirectory -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            return @{ State = 'INVALID'; Detail = 'state directory is a reparse point' }
        }
    }
    $database = Join-Path $stateDirectory 'afyx-graph.db'
    if (-not (Test-Path -LiteralPath $database -PathType Leaf)) { return @{ State = 'MISSING'; Detail = 'no index in this project; run "afyx-graph init"' } }
    try {
        $stream = [System.IO.File]::OpenRead($database)
        try { $header = New-Object byte[] 16; $read = $stream.Read($header, 0, 16) } finally { $stream.Dispose() }
    } catch { return @{ State = 'INVALID'; Detail = 'database is not readable' } }
    $magic = [System.Text.Encoding]::ASCII.GetString($header, 0, [Math]::Min($read, 15))
    if ($read -lt 16 -or $magic -ne 'SQLite format 3') { return @{ State = 'INVALID'; Detail = 'database is not a SQLite file' } }
    $metaFile = Join-Path $stateDirectory 'freshness.json'
    if (-not (Test-Path -LiteralPath $metaFile -PathType Leaf)) { return @{ State = 'UNKNOWN'; Detail = 'index metadata not recorded yet; run "afyx-graph sync" with a current release' } }
    try { $meta = Get-Content -Raw -LiteralPath $metaFile -Encoding utf8 | ConvertFrom-Json } catch { return @{ State = 'INVALID'; Detail = 'freshness.json is not valid JSON' } }
    $writerGen = $meta.PSObject.Properties['writer_generation']
    if (-not $writerGen) { return @{ State = 'UNKNOWN'; Detail = 'index metadata predates writer generations; run "afyx-graph sync" with a current release' } }
    if (-not ($writerGen.Value -is [string])) { return @{ State = 'INVALID'; Detail = 'freshness.json has an invalid writer_generation' } }
    if ($writerGen.Value -ne 'g2') {
        return @{ State = 'UNKNOWN'; Detail = 'index metadata belongs to an incompatible generation; run "afyx-graph sync" with a current release' }
    }
    if (-not (Get-Command git -ErrorAction SilentlyContinue) -or -not (Test-Path -LiteralPath (Join-Path $Root '.git'))) {
        return @{ State = 'UNKNOWN'; Detail = 'not a git working tree; freshness cannot be proven cheaply' }
    }
    $head = ((& git -C $Root rev-parse HEAD 2>$null) -join '').Trim()
    $dirty = @(& git -C $Root status --porcelain --untracked-files=no 2>$null).Count -gt 0
    $global:LASTEXITCODE = 0
    $recorded = $meta.PSObject.Properties['git_head']
    if (-not $recorded -or -not $recorded.Value) { return @{ State = 'UNKNOWN'; Detail = 'index metadata has no git head' } }
    if ($head -ne [string]$recorded.Value) { return @{ State = 'STALE'; Detail = 'git HEAD changed since the last index' } }
    if ($dirty) { return @{ State = 'STALE'; Detail = 'tracked files changed since the last index' } }
    $clean = $meta.PSObject.Properties['tracked_clean']
    if (-not $clean -or $clean.Value -ne $true) { return @{ State = 'STALE'; Detail = 'the index was built while tracked files had uncommitted changes' } }
    # Tracked submodule gitlinks (AFYX-427): the index does not prove their contents.
    $gitlinks = $meta.PSObject.Properties['gitlinks']
    if (-not $gitlinks -or -not ($gitlinks.Value -is [int] -or $gitlinks.Value -is [long])) { return @{ State = 'UNKNOWN'; Detail = 'submodule gitlink state not recorded; run "afyx-graph sync" with a current release' } }
    if ($gitlinks.Value -gt 0) { return @{ State = 'UNKNOWN'; Detail = 'the repository tracks submodule gitlinks; their contents are not proven fresh' } }
    # Embedded repositories inside the project (AFYX-427): each recorded one must still be at its indexed commit with a clean tracked tree and the same info/exclude and config.
    $embedded = $meta.PSObject.Properties['embedded_git_heads']
    if (-not $embedded -or $null -eq $embedded.Value) { return @{ State = 'UNKNOWN'; Detail = 'embedded repository state not recorded; run "afyx-graph sync" with a current release' } }
    if ($embedded.Value -isnot [System.Management.Automation.PSCustomObject]) { return @{ State = 'INVALID'; Detail = 'freshness.json has malformed embedded repository state' } }
    $policy = $meta.PSObject.Properties['embedded_git_policy']
    if (@($embedded.Value.PSObject.Properties).Count -gt 0 -and (-not $policy -or $policy.Value -isnot [System.Management.Automation.PSCustomObject])) {
        return @{ State = 'UNKNOWN'; Detail = 'embedded repository ignore policy not recorded; run "afyx-graph sync" with a current release' }
    }
    foreach ($repo in $embedded.Value.PSObject.Properties) {
        $prefix = [string]$repo.Name
        if ($repo.Value -isnot [string] -or -not $prefix.EndsWith('/') -or [System.IO.Path]::IsPathRooted($prefix) -or (($prefix -split '/') -contains '..')) {
            return @{ State = 'INVALID'; Detail = 'freshness.json has malformed embedded repository state' }
        }
        $repoDir = Join-Path $Root $prefix
        if (-not (Test-Path -LiteralPath (Join-Path $repoDir '.git'))) { return @{ State = 'STALE'; Detail = "embedded repository $prefix was removed or moved since the last index" } }
        $repoHead = ((& git -C $repoDir rev-parse HEAD 2>$null) -join '').Trim()
        if ($LASTEXITCODE -ne 0) { $repoHead = '' }
        $repoStatus = @(& git -C $repoDir status --porcelain --untracked-files=no 2>$null)
        $statusFailed = $LASTEXITCODE -ne 0
        $global:LASTEXITCODE = 0
        if ($repoHead -ne [string]$repo.Value) { return @{ State = 'STALE'; Detail = "git HEAD of embedded repository $prefix changed since the last index" } }
        if ($statusFailed) { return @{ State = 'UNKNOWN'; Detail = "git could not report the working tree state of $prefix" } }
        if ($repoStatus.Count -gt 0) { return @{ State = 'STALE'; Detail = "tracked files in embedded repository $prefix changed since the last index" } }
        $want = $policy.Value.PSObject.Properties[$prefix]
        if (-not $want -or [string]$want.Value -ne (Get-GitPolicyFingerprint $repoDir)) {
            return @{ State = 'UNKNOWN'; Detail = "info/exclude or config of embedded repository $prefix changed since the last index" }
        }
    }
    return @{ State = 'FRESH'; Detail = 'matches git HEAD with a clean tracked tree' }
}

Write-Host 'Afyx Engineering Doctor'
$states = @{}
foreach ($state in (Get-AfyxComponentStates -Context $context)) { $states[$state.Id] = $state }

Write-Host ''
Write-Host 'CORE'
foreach ($id in @('afyx-efficient-coding')) {
    $component = if ($states.ContainsKey($id)) { $states[$id] } else { $states[$id -replace '^afyx-', ''] }
    if ($component.State -eq 'HEALTHY') { Write-Line 'OK' $component.Name $component.Version }
    else { Write-Line 'FAIL' $component.Name "$($component.State): $($component.Detail)" }
}

Write-Host ''
Write-Host 'OPTIONAL'
$expert = $states['afyx-engineering-expert']
switch ($expert.State) {
    'HEALTHY' { Write-Line 'OK' $expert.Name $expert.Version }
    'NOT INSTALLED' { Write-Line 'INFO' $expert.Name 'not installed (optional)' }
    default { Write-Line 'WARN' $expert.Name "$($expert.State): $($expert.Detail)" }
}
$uiArchitect = $states['afyx-ui-architect']
switch ($uiArchitect.State) {
    'HEALTHY' { Write-Line 'OK' $uiArchitect.Name $uiArchitect.Version }
    'NOT INSTALLED' { Write-Line 'INFO' $uiArchitect.Name 'not installed (optional)' }
    default { Write-Line 'WARN' $uiArchitect.Name "$($uiArchitect.State): $($uiArchitect.Detail)" }
}
$graph = $states['afyx-graph']
switch ($graph.State) {
    'HEALTHY' { Write-Line 'OK' $graph.Name $graph.Version; Write-Host "     State: $($graph.State)" }
    'NOT INSTALLED' { Write-Line 'INFO' $graph.Name 'not installed (optional)' }
    default { Write-Line 'WARN' $graph.Name "$($graph.State): $($graph.Detail)" }
}
foreach ($id in @('afyx-odoo-engineering', 'afyx-context', 'afyx-forge')) {
    if (-not $states.ContainsKey($id)) { continue }
    $runtime = $states[$id]
    switch ($runtime.State) {
        'HEALTHY' { Write-Line 'OK' $runtime.Name $runtime.Version }
        'NOT INSTALLED' { Write-Line 'INFO' $runtime.Name 'not installed (optional)' }
        default { Write-Line 'WARN' $runtime.Name "$($runtime.State): $($runtime.Detail)" }
    }
}
$userHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
$codexRoot = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $userHome '.codex' }
if ($env:AFYX_CONTEXT_STATE_DIR) {
    $runtime = $states['afyx-context']
    $aceCli = if ($runtime -and $runtime.Path) { Join-Path $runtime.Path 'current\dist\cli.js' } else { '' }
    if ((Get-Command node -ErrorAction SilentlyContinue) -and $aceCli -and (Test-Path -LiteralPath $aceCli -PathType Leaf)) {
        try {
            $gcStatus = (& node $aceCli retention-status --state $env:AFYX_CONTEXT_STATE_DIR 2>$null) -join ''
            if ($LASTEXITCODE -ne 0) { throw 'Retention status is unavailable' }
            $gc = $gcStatus | ConvertFrom-Json -ErrorAction Stop
            $level = if ($gc.status -in @('FAIL', 'RUNNING')) { 'WARN' } else { 'INFO' }
            Write-Line $level 'ACE garbage collection' $gcStatus
        } catch { Write-Line 'WARN' 'ACE garbage collection' 'retention status is unavailable for the configured state directory' }
    } else { Write-Line 'WARN' 'ACE garbage collection' 'retention status is unavailable for the configured state directory' }
}
$mcpLock = Join-Path $codexRoot '.afyx-codex-mcp.lock'
if ((Test-Path -LiteralPath $mcpLock -PathType Leaf) -or
    (Test-Path -LiteralPath (Join-Path $mcpLock '.ace-lock'))) {
    Write-Line 'WARN' 'Codex MCP transaction lock' 'Owner requires verification. Run verify under the same provider scope.'
}
if (Test-Path -LiteralPath $context.SkillsRoot -PathType Container) {
    $remnant = Get-ChildItem -LiteralPath $context.SkillsRoot -Force -Name |
        Where-Object { $_ -match '^\.[a-z0-9-]+\.afyx-(?:retired-rollback|stage)$' } |
        Select-Object -First 1
    if ($remnant) {
        Write-Line 'WARN' 'Skill transaction remnant' 'Review the verified target and rollback manifests before recovery.'
    }
}
$usage = if ($states.ContainsKey('afyx-usage-intelligence')) { $states['afyx-usage-intelligence'] } else { $states['codex-usage-tracking'] }
switch ($usage.State) {
    'HEALTHY' { Write-Line 'OK' $usage.Name }
    'NOT INSTALLED' { Write-Line 'INFO' $usage.Name $(if ($usage.Detail -eq 'not installed') { 'not installed (optional)' } else { $usage.Detail }) }
    default { Write-Line 'WARN' $usage.Name "$($usage.State): $($usage.Detail)" }
}
Write-Host ''
Write-Host 'ENVIRONMENT'
$codexVersion = Get-ToolVersion 'codex' @('--version')
$extension = [bool](Get-ChildItem -Path (Join-Path $(if ($env:USERPROFILE) { $env:USERPROFILE } else { $env:HOME }) '.vscode\extensions\openai.chatgpt-*') -Directory -ErrorAction SilentlyContinue | Select-Object -First 1)
if ($codexVersion) { Write-Line 'OK' 'Codex CLI' $codexVersion } else { Write-Line 'INFO' 'Codex CLI' 'not found' }
if ($extension) { Write-Line 'OK' 'VS Code extension' 'detected' } else { Write-Line 'INFO' 'VS Code extension' 'not detected' }
$antigravityVersion = Get-ToolVersion 'agy' @('--version')
if (-not $antigravityVersion) { $antigravityVersion = Get-ToolVersion 'antigravity' @('--version') }
$antigravityExtension = [bool](Get-ChildItem -Path (Join-Path $(if ($env:USERPROFILE) { $env:USERPROFILE } else { $env:HOME }) '.vscode\extensions\google.google-antigravity-*') -Directory -ErrorAction SilentlyContinue | Select-Object -First 1)
$claudeVersion = Get-ToolVersion 'claude' @('--version')
$claudeHostInfo = $null
$nodeForClaude = Get-Command node -ErrorAction SilentlyContinue
if ($nodeForClaude -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'afyx-lifecycle-probe.mjs') -PathType Leaf)) {
    try {
        $claudeRaw = (& $nodeForClaude.Source (Join-Path $PSScriptRoot 'afyx-lifecycle-probe.mjs') '--json' 2>$null) -join ''
        if ($LASTEXITCODE -eq 0 -and $claudeRaw) { $claudeHostInfo = ($claudeRaw | ConvertFrom-Json -ErrorAction Stop).claudeHost }
    } catch { $claudeHostInfo = $null }
}
$claudeExtension = if ($claudeHostInfo) { [bool]$claudeHostInfo.extensionPresent } else { [bool](Get-ChildItem -Path (Join-Path $(if ($env:USERPROFILE) { $env:USERPROFILE } else { $env:HOME }) '.vscode\extensions\anthropic.claude-code-*') -Directory -ErrorAction SilentlyContinue | Select-Object -First 1) }
$claudeState = if ($claudeHostInfo) { [string]$claudeHostInfo.state } elseif ($claudeVersion -and $claudeExtension) { 'CLAUDE_CLI_AND_EXTENSION_PRESENT' } elseif ($claudeVersion) { 'CLAUDE_CLI_PRESENT' } elseif ($claudeExtension) { 'CLAUDE_VSCODE_EXTENSION_PRESENT' } else { 'CLAUDE_HOST_NOT_FOUND' }
if ($antigravityVersion -or $antigravityExtension) { Write-Line 'OK' 'Antigravity host' $(if ($antigravityVersion) { $antigravityVersion } else { 'VS Code extension detected' }) } else { Write-Line 'INFO' 'Antigravity host' 'not found (optional)' }
switch ($claudeState) {
    'CLAUDE_CLI_AND_EXTENSION_PRESENT' { Write-Line 'OK' 'Claude Code host' "$claudeVersion + VS Code extension detected (runtime/auth unverified)" }
    'CLAUDE_CLI_PRESENT' { Write-Line 'OK' 'Claude Code host' "$claudeVersion (runtime/auth unverified)" }
    'CLAUDE_DESKTOP_CODE_CONFIG_PRESENT' {
        if ($claudeHostInfo -and $claudeHostInfo.hostEvidence -eq 'desktop-app') { Write-Line 'INFO' 'Claude Code host' 'Claude Desktop detected (Code tab shares ~/.claude); runtime/auth unverified' }
        else { Write-Line 'WARN' 'Claude Code host' 'Only ~/.claude/settings.json found (weak evidence); install a Claude Code CLI or extension for verified MCP registration' }
    }
    'CLAUDE_VSCODE_EXTENSION_PRESENT' { Write-Line 'INFO' 'Claude Code host' 'VS Code extension detected (CLI absent; configuration supported, runtime/auth unverified)' }
    'CLAUDE_HOST_DETECTION_UNVERIFIED' { Write-Line 'WARN' 'Claude Code host' 'unverified or obsolete extension directory detected; not treated as installed' }
    default { Write-Line 'INFO' 'Claude Code host' 'not found (optional)' }
}
if (-not $codexVersion -and -not $extension -and -not $antigravityVersion -and -not $antigravityExtension -and -not $claudeVersion -and -not $claudeExtension) {
    Write-Line 'INFO' 'Provider host' 'none detected; component-only installation remains supported'
}
$gitVersion = Get-ToolVersion 'git' @('--version')
if ($gitVersion) { Write-Line 'OK' 'Git' $gitVersion } else { Write-Line 'WARN' 'Git' 'not found; required for source and freshness checks' }
$pythonVersion = Get-ToolVersion 'python' @('--version')
if (-not $pythonVersion) { $pythonVersion = Get-ToolVersion 'python3' @('--version') }
if ($pythonVersion) { Write-Line 'OK' 'Python' "$pythonVersion (optional: validators and evals)" } else { Write-Line 'INFO' 'Python' 'not found (optional: validators and evals)' }
Write-Line 'OK' 'PowerShell' "$($PSVersionTable.PSVersion) ($($context.Platform))"

Write-Host ''
Write-Host 'PROJECT'
$projectJson = & (Join-Path $PSScriptRoot 'afyx-project.ps1') -Path $ProjectPath -Format json
$project = ($projectJson -join "`n") | ConvertFrom-Json
Write-Host "     Root: $($project.project_root) ($($project.root_evidence))"
if ($project.odoo.detected) {
    Write-Line 'OK' 'Odoo detected'
    switch ($project.odoo.version_status) {
        'proven' { Write-Line 'OK' "Version: $($project.odoo.major_version)" 'proven by source evidence' }
        'inferred' { Write-Line 'OK' "Version: $($project.odoo.major_version)" 'inferred from repository evidence; confirm before version-specific work' }
        'conflict' { Write-Line 'WARN' 'Version' 'conflicting evidence; do not guess (see afyx-project.ps1 -Format text)' }
        'unsupported' { Write-Line 'WARN' 'Version' 'outside the supported Odoo 10-20 range' }
        default { Write-Line 'WARN' 'Version' 'no version evidence found' }
    }
    foreach ($conflict in @($project.odoo.conflicts)) { Write-Line 'WARN' 'Version evidence disagrees' "$($conflict.source) says $($conflict.major)" }
    if (@($project.odoo.addon_roots).Count -gt 0) { Write-Host "     Addon roots: $(@($project.odoo.addon_roots) -join ', ')" }
} else {
    Write-Line 'INFO' "Project type: $($project.project_type)" 'no Odoo project detected'
}
$freshness = Get-GraphFreshness $project.project_root
switch ($freshness.State) {
    'FRESH' { Write-Line 'OK' 'Afyx Graph index: FRESH' $freshness.Detail }
    'MISSING' { Write-Line 'INFO' 'Afyx Graph index: MISSING' $freshness.Detail }
    'STALE' { Write-Line 'WARN' 'Afyx Graph index: STALE' $freshness.Detail }
    'INVALID' { Write-Line 'WARN' 'Afyx Graph index: INVALID' $freshness.Detail }
    default { Write-Line 'INFO' "Afyx Graph index: $($freshness.State)" $freshness.Detail }
}

$historicalWorkspaceMcp = Join-Path $project.project_root '.agents\mcp_config.json'
if (Test-Path -LiteralPath $historicalWorkspaceMcp -PathType Leaf) {
    try {
        $historicalDoc = Get-Content -Raw -LiteralPath $historicalWorkspaceMcp | ConvertFrom-Json
        if ($historicalDoc -and $historicalDoc.PSObject.Properties['mcpServers'] -and $historicalDoc.mcpServers) {
            $afyxKeys = @('afyx_graph', 'afyx_workflow' | Where-Object { $historicalDoc.mcpServers.PSObject.Properties[$_] })
            if ($afyxKeys.Count -gt 0) {
                Write-Line 'WARN' 'Antigravity workspace MCP' "historical .agents/mcp_config.json contains $($afyxKeys -join ', '); Antigravity only loads global ~/.gemini/config/mcp_config.json. Migrate or uninstall owned workspace entries explicitly."
            }
        }
    } catch {
        Write-Line 'WARN' 'Antigravity workspace MCP' 'historical .agents/mcp_config.json could not be parsed (read-only)'
    }
}

Write-Host ''
if ($script:Failures -gt 0) { Write-Host 'NOT READY'; Write-Host 'Next: resolve the [FAIL] items. To install the missing components, preview first: afyx-engineering-kit install --preset recommended --dry-run'; exit 1 }
if ($script:Warnings -gt 0) { Write-Host 'READY (with warnings)'; exit 0 }
Write-Host 'READY'
exit 0
