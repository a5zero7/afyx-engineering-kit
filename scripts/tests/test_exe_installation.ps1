# Focused Clean-Windows Installation Smoke Test for TASK U-A03
# Tests discovery, 8-component installation, verification, idempotence, safe uninstall, and foreign config preservation via AfyxSetup.exe

[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$scriptRoot = $PSScriptRoot
$repoRoot = (Resolve-Path (Join-Path $scriptRoot '..\..')).Path
$exePath = Join-Path $repoRoot 'dist\AfyxSetup.exe'

Write-Host "==================================================================" -ForegroundColor Cyan
Write-Host " TASK U-A03: Clean-Windows Smoke Test via Final AfyxSetup.exe" -ForegroundColor Cyan
Write-Host " Executable: $exePath" -ForegroundColor Cyan
Write-Host " Size: $((Get-Item -LiteralPath $exePath).Length) bytes" -ForegroundColor Cyan
Write-Host " SHA-256: $((Get-FileHash -LiteralPath $exePath -Algorithm SHA256).Hash)" -ForegroundColor Cyan
Write-Host "==================================================================" -ForegroundColor Cyan

$tempRoot = [System.IO.Path]::GetTempPath()
$disposable = Join-Path $tempRoot ("test-smoke-u03-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$skills = Join-Path $disposable 'skills'
$context = Join-Path $disposable 'context'
$forge = Join-Path $disposable 'forge'
$codex = Join-Path $disposable 'codex'
$graph = Join-Path $disposable 'graph'
$gemini = Join-Path $disposable 'gemini'
$claude = Join-Path $disposable 'claude'
$fakeBin = Join-Path $disposable 'fake-bin'
$backupRoot = Join-Path $disposable '.afyx\backups'

$profileVariables = @{ HOME = $disposable; USERPROFILE = $disposable; APPDATA = (Join-Path $disposable 'AppData\Roaming'); LOCALAPPDATA = (Join-Path $disposable 'AppData\Local'); AFYX_INSTALL_ROOT = (Join-Path $disposable '.afyx'); AFYX_HOST_BRIDGE_RUNTIME_ROOT = (Join-Path $disposable 'host-bridge') }
$savedProfile = @{}
foreach ($name in $profileVariables.Keys) {
    $savedProfile[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
    [Environment]::SetEnvironmentVariable($name, $profileVariables[$name], 'Process')
}
$originalPath = $env:PATH
$originalBackupRoot = $env:AFYX_BACKUP_ROOT
$hadBackupRoot = Test-Path Env:AFYX_BACKUP_ROOT
$env:AFYX_BACKUP_ROOT = $backupRoot
try {
    # 0. Setup disposable test root & foreign config
    New-Item -ItemType Directory -Path $codex -Force | Out-Null
    New-Item -ItemType Directory -Path $gemini -Force | Out-Null
    New-Item -ItemType Directory -Path $claude -Force | Out-Null
    New-Item -ItemType Directory -Path $fakeBin -Force | Out-Null

    # Provide hermetic Codex CLI mock for isolated test runs
    $fakeCodexJs = Join-Path $fakeBin 'fake-codex.js'
    $fakeCodexJsContent = @'
const fs = require('fs');
const path = require('path');
const home = process.env.CODEX_HOME || process.cwd();
const [scope, action, name] = process.argv.slice(2);
if (scope === '--version') { console.log('codex-cli 0.1.0-mock'); process.exit(0); }
if (scope !== 'mcp' || action !== 'get' || !['afyx_graph', 'afyx_workflow'].includes(name)) process.exit(64);
const config = path.join(home, 'config.toml');
const content = fs.existsSync(config) ? fs.readFileSync(config, 'utf8') : '';
const section = content.split('[mcp_servers.' + name + ']')[1]?.split(/\r?\n\s*\[/)[0];
const command = section?.match(/^command = (.+)$/m);
const args = section?.match(/^args = (.+)$/m);
if (!command || !args) { console.error('MCP server ' + name + ' not found'); process.exit(1); }
console.log(JSON.stringify({ transport: { type: 'stdio', command: JSON.parse(command[1]), args: JSON.parse(args[1]) } }));
'@
    Set-Content -LiteralPath $fakeCodexJs -Value $fakeCodexJsContent -Encoding utf8
    $fakeCodexCmdContent = "@echo off`r`nnode `"%~dp0fake-codex.js`" %*`r`n"
    Set-Content -LiteralPath (Join-Path $fakeBin 'codex.cmd') -Value $fakeCodexCmdContent -Encoding utf8
    $env:PATH = "$fakeBin;$env:PATH"

    $tomlContent = @"
model = "gpt-5-preview"

[user_custom]
keep_this_setting = true
my_custom_env = "production"
"@
    Set-Content -LiteralPath (Join-Path $codex 'config.toml') -Value $tomlContent -Encoding utf8

    $env:AFYX_GRAPH_RUNTIME_ROOT = $graph
    $env:CODEX_HOME = $codex

    # Packaging regression: all present, supported provider companions must
    # survive the EXE's embedded-archive staging. This check automatically
    # begins covering Afyx Context when PR #139 source is integrated, without
    # assuming a companion was already shipped on the older dev baseline.
    $extractedPayload = Join-Path $disposable 'embedded-payload-check'
    & $exePath --extract $extractedPayload
    if ($LASTEXITCODE -ne 0) { throw "Embedded payload extraction failed with exit code $LASTEXITCODE" }
    $sourceLicense = Join-Path $repoRoot 'LICENSE'
    $payloadLicense = Join-Path $extractedPayload 'LICENSE'
    if (-not (Test-Path -LiteralPath $payloadLicense -PathType Leaf) -or
        (Get-FileHash -LiteralPath $payloadLicense -Algorithm SHA256).Hash -ne
        (Get-FileHash -LiteralPath $sourceLicense -Algorithm SHA256).Hash) {
        throw "Embedded kit LICENSE is missing or differs from the repository LICENSE."
    }
    # Every root script reads its version from package.json at startup.
    $payloadPackage = Join-Path $extractedPayload 'package.json'
    if (-not (Test-Path -LiteralPath $payloadPackage -PathType Leaf) -or
        (Get-FileHash -LiteralPath $payloadPackage -Algorithm SHA256).Hash -ne
        (Get-FileHash -LiteralPath (Join-Path $repoRoot 'package.json') -Algorithm SHA256).Hash) {
        throw "Embedded kit package.json is missing or differs from the repository package.json."
    }
    foreach ($skill in @('efficient-coding', 'odoo-engineering', 'afyx-engineering-expert', 'afyx-ui-architect', 'afyx-forge', 'afyx-context')) {
        $sourceSkill = Join-Path $repoRoot "skills\\$skill\\SKILL.md"
        if (-not (Test-Path -LiteralPath $sourceSkill -PathType Leaf)) { continue }
        $shippedSkill = Join-Path $extractedPayload "skills\\$skill\\SKILL.md"
        if (-not (Test-Path -LiteralPath $shippedSkill -PathType Leaf)) {
            throw "Installer payload omitted the available provider skill: $skill"
        }
        $sourceDigest = (Get-FileHash -LiteralPath $sourceSkill -Algorithm SHA256).Hash
        $shippedDigest = (Get-FileHash -LiteralPath $shippedSkill -Algorithm SHA256).Hash
        if ($sourceDigest -ne $shippedDigest) {
            throw "Installer payload skill differs from the candidate source: $skill"
        }
    }
    $sourceBridge = Join-Path $repoRoot 'afyx-context\\src\\graph-mcp-bridge.js'
    if (Test-Path -LiteralPath $sourceBridge -PathType Leaf) {
        $shippedBridge = Join-Path $extractedPayload 'afyx-context\\src\\graph-mcp-bridge.js'
        if (-not (Test-Path -LiteralPath $shippedBridge -PathType Leaf)) {
            throw 'Installer payload omitted the available native Graph-ACE MCP worker.'
        }
        if ((Get-FileHash -LiteralPath $sourceBridge -Algorithm SHA256).Hash -ne
            (Get-FileHash -LiteralPath $shippedBridge -Algorithm SHA256).Hash) {
            throw 'Installer payload Graph-ACE MCP worker hash differs from candidate source.'
        }
    }

    $buildManifestPath = Join-Path (Split-Path -Parent $exePath) 'build-manifest.json'
    $buildManifest = Get-Content -Raw -LiteralPath $buildManifestPath | ConvertFrom-Json
    if (-not ($buildManifest.components | Where-Object { $_.id -eq 'afyx-ui-architect' })) {
        throw 'Build manifest omitted the selectable Afyx UI Architect skill.'
    }

    # Phase 1: Component Discovery / Pre-flight
    Write-Host "`n[1/5] Testing Component Discovery via AfyxSetup.exe -ValidateOnly..." -ForegroundColor Yellow
    & $exePath -ValidateOnly -SkillsRoot $skills -ContextRuntimeRoot $context -ForgeRuntimeRoot $forge -GeminiHome $gemini -ClaudeHome $claude -Provider codex
    if ($LASTEXITCODE -ne 0) { throw "Discovery failed with exit code $LASTEXITCODE" }
    Write-Host "-> Component discovery PASSED." -ForegroundColor Green

    # Phase 2: Complete Eight-Component Installation
    Write-Host "`n[2/5] Testing 8-Component Clean Installation..." -ForegroundColor Yellow
    $allEight = "efficient-coding,odoo-engineering,afyx-engineering-expert,afyx-ui-architect,afyx-graph,afyx-context,afyx-forge,codex-usage-tracking"
    & $exePath -Preset custom -CustomComponent $allEight -SkillsRoot $skills -ContextRuntimeRoot $context -ForgeRuntimeRoot $forge -GeminiHome $gemini -ClaudeHome $claude -Offline -Provider codex -SkipGraphPathUpdate
    if ($LASTEXITCODE -ne 0) { throw "Installation failed with exit code $LASTEXITCODE" }

    # Verify physical file existence
    $forgeCmd = Join-Path $forge 'bin\afyx-forge.cmd'
    $contextCmd = Join-Path $context 'current\bin\afyx-context.cmd'
    $graphCmd = Join-Path $graph 'bin\afyx-graph.cmd'
    $usageMod = Join-Path $codex 'tools\CodexUsage.psm1'
    $skill1 = Join-Path $skills 'afyx-efficient-coding\SKILL.md'
    $skill2 = Join-Path $skills 'afyx-odoo-engineering\SKILL.md'
    $skill3 = Join-Path $skills 'afyx-engineering-expert\SKILL.md'
    $skill4 = Join-Path $skills 'afyx-ui-architect\SKILL.md'

    foreach ($f in @($forgeCmd, $contextCmd, $graphCmd, $usageMod, $skill1, $skill2, $skill3, $skill4)) {
        if (-not (Test-Path -LiteralPath $f)) { throw "Expected installed artifact missing: $f" }
    }
    Write-Host "-> All 8 components verified physically present on disk." -ForegroundColor Green

    # Verify standalone CLI behaviors & boundaries
    $forgeVer = (& $forgeCmd --version 2>&1) -join ' '
    $forgeDoc = (& $forgeCmd doctor 2>&1) -join ' '
    if ($forgeDoc -notmatch 'EVALUATION_GATED') { throw "A8 gate violated in doctor: $forgeDoc" }
    $contextVer = (& $contextCmd --version 2>&1) -join ' '
    $graphVer = (& $graphCmd --version 2>&1) -join ' '
    Write-Host "-> CLIs verified: Forge ($forgeVer), Context ($contextVer), Graph ($graphVer)." -ForegroundColor Green

    # Phase 3: Post-Installation Verification
    Write-Host "`n[3/5] Testing Verification via AfyxSetup.exe --verify..." -ForegroundColor Yellow
    & $exePath --verify -Preset custom -CustomComponent $allEight -SkillsRoot $skills -ContextRuntimeRoot $context -ForgeRuntimeRoot $forge -GeminiHome $gemini -ClaudeHome $claude -Provider codex
    if ($LASTEXITCODE -ne 0) { throw "Verification failed with exit code $LASTEXITCODE" }
    Write-Host "-> Verification PASSED: Core readiness ready." -ForegroundColor Green

    # Phase 4: Idempotence Re-run
    Write-Host "`n[4/5] Testing Idempotence Re-run..." -ForegroundColor Yellow
    & $exePath -Preset custom -CustomComponent $allEight -SkillsRoot $skills -ContextRuntimeRoot $context -ForgeRuntimeRoot $forge -GeminiHome $gemini -ClaudeHome $claude -Offline -Provider codex -SkipGraphPathUpdate
    if ($LASTEXITCODE -ne 0) { throw "Idempotence re-run failed with exit code $LASTEXITCODE" }
    Write-Host "-> Idempotence PASSED: Healthy components preserved." -ForegroundColor Green

    # Phase 5: Safe Uninstallation & Foreign Config Preservation
    Write-Host "`n[5/5] Testing Safe Uninstall & Foreign Configuration Preservation..." -ForegroundColor Yellow
    & $exePath --uninstall -SkillsRoot $skills -ContextRuntimeRoot $context -ForgeRuntimeRoot $forge -GeminiHome $gemini -ClaudeHome $claude -Provider codex -RemoveAfyxGraph -RemoveAfyxContext -RemoveAfyxForge -RemoveUsageTracker -RemoveProviderConfiguration
    if ($LASTEXITCODE -ne 0) { throw "Uninstall failed with exit code $LASTEXITCODE" }

    # Confirm uninstalled
    if (Test-Path -LiteralPath $forgeCmd) { throw "Forge was not uninstalled!" }
    if (Test-Path -LiteralPath $contextCmd) { throw "Context was not uninstalled!" }
    if (Test-Path -LiteralPath $graphCmd) { throw "Graph was not uninstalled!" }
    if (Test-Path -LiteralPath $usageMod) { throw "Usage tracker was not uninstalled!" }
    if (Test-Path -LiteralPath (Split-Path -Parent $skill4)) { throw "UI Architect was not uninstalled!" }

    # Confirm foreign configuration intact
    $codexConfig = Get-Content -Raw -LiteralPath (Join-Path $codex 'config.toml')
    if ($codexConfig -notmatch 'keep_this_setting = true') {
        throw "Foreign configuration was overwritten or removed!"
    }
    Write-Host "-> Safe uninstall PASSED: Runtimes cleanly removed, foreign config preserved." -ForegroundColor Green

    Write-Host "`n==================================================================" -ForegroundColor Green
    Write-Host " ALL 5 SMOKE TEST PHASES PASSED VIA AfyxSetup.exe!" -ForegroundColor Green
    Write-Host "==================================================================" -ForegroundColor Green
    return $true
}
finally {
    if ($originalPath) {
        $env:PATH = $originalPath
    }
    if (Test-Path -LiteralPath $disposable) {
        Remove-Item -LiteralPath $disposable -Recurse -Force -ErrorAction SilentlyContinue
    }
    Remove-Item Env:AFYX_GRAPH_RUNTIME_ROOT -ErrorAction SilentlyContinue
    Remove-Item Env:CODEX_HOME -ErrorAction SilentlyContinue
    foreach ($name in $savedProfile.Keys) { [Environment]::SetEnvironmentVariable($name, $savedProfile[$name], 'Process') }
    if ($hadBackupRoot) { $env:AFYX_BACKUP_ROOT = $originalBackupRoot }
    else { Remove-Item Env:AFYX_BACKUP_ROOT -ErrorAction SilentlyContinue }
}
