// Copyright (c) 2026 Afyx
// Unified read-only lifecycle probe consolidating provider inventory, Host Bridge
// integrity, 4-component runtime drift, global CLAUDE.md routing, and MCP verify.
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGlobalRouting } from './afyx-global-routing.mjs';
import { verifyHostBridge } from './afyx-host-bridge-lifecycle.mjs';
import { runProviderLifecycle } from './afyx-provider-integration.mjs';
import { detectClaudeHost } from './afyx-provider-inventory.mjs';
import { observeRuntimeDrift } from './afyx-runtime-drift.mjs';

function parseArgs(argv) {
  const opts = { providers: [], claudeExtension: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        const err = new Error(`Missing value for ${flag}`);
        err.exitCode = 2;
        throw err;
      }
      return argv[++i];
    };
    if (flag === '--json') opts.json = true;
    else if (flag === '--claude-home') opts.claudeHome = next();
    else if (flag === '--host-bridge-root') opts.hostBridgeRoot = next();
    else if (flag === '--graph-root') opts.graphRoot = next();
    else if (flag === '--context-root') opts.contextRoot = next();
    else if (flag === '--forge-root') opts.forgeRoot = next();
    else if (flag === '--install-root') opts.installRoot = next();
    else if (flag === '--providers') opts.providers = next().split(',').map(s => s.trim()).filter(Boolean);
    else if (flag === '--scope') opts.scope = next();
    else if (flag === '--workspace-root') opts.workspaceRoot = next();
    else if (flag === '--gemini-home') opts.geminiHome = next();
    else if (flag === '--codex-home') opts.codexHome = next();
    else if (flag === '--node') opts.node = next();
    else if (flag === '--codex') opts.codex = next();
    else if (flag === '--claude') opts.claude = next();
    else if (flag === '--claude-extension') opts.claudeExtension = true;
    else if (flag === '--claude-config-dir') opts.claudeConfigDir = next();
    else {
      const err = new Error(`Unknown flag: ${flag}`);
      err.exitCode = 2;
      throw err;
    }
  }
  const baseInstallRoot = opts.installRoot || process.env.AFYX_INSTALL_ROOT || join(homedir(), '.afyx');
  if (!opts.installRoot && existsSync(baseInstallRoot)) opts.installRoot = baseInstallRoot;
  for (const [key, dirName] of [
    ['graphRoot', 'afyx-graph'],
    ['contextRoot', 'afyx-context'],
    ['forgeRoot', 'afyx-forge'],
    ['hostBridgeRoot', 'host-bridge'],
  ]) {
    if (!opts[key]) {
      const candidate = join(baseInstallRoot, dirName);
      if (existsSync(candidate)) opts[key] = candidate;
    }
  }
  return opts;
}

export async function runUnifiedLifecycleProbe(opts = {}) {
  const claudeHost = detectClaudeHost();
  const hostBridge = opts.hostBridgeRoot ? verifyHostBridge(opts.hostBridgeRoot) : null;
  const runtimeDrift = {};
  const roots = [
    ['afyx-graph', opts.graphRoot],
    ['afyx-context', opts.contextRoot],
    ['afyx-forge', opts.forgeRoot],
    ['afyx-host-bridge', opts.hostBridgeRoot],
  ];
  const gitCache = new Map();
  for (const [id, target] of roots) {
    if (target) runtimeDrift[id] = observeRuntimeDrift(id, target, '', undefined, gitCache);
  }
  const claudeRouting = opts.claudeHome
    ? runGlobalRouting({ operation: 'verify', providers: ['claude'], roots: { claudeHome: opts.claudeHome } })
    : null;
  let workflowVerify = null;
  if (opts.providers?.length && hostBridge?.status === 'READY' && opts.node) {
    workflowVerify = await runProviderLifecycle({
      providers: opts.providers,
      scope: opts.scope ?? 'global',
      workspaceRoot: opts.workspaceRoot,
      geminiHome: opts.geminiHome,
      codexHome: opts.codexHome,
      node: opts.node,
      entry: hostBridge.entry,
      server: 'afyx_workflow',
      mode: 'workflow',
      tool: 'afyx_workflow',
      installRoot: opts.installRoot,
      authorize: 'afyx-graph,afyx-context',
      codex: opts.codex,
      claude: opts.claude,
      claudeExtension: opts.claudeExtension || Boolean(claudeHost.extensionPresent || claudeHost.desktopCodeConfigured),
      claudeConfigDir: opts.claudeConfigDir,
      verify: true,
    });
  }
  return { claudeHost, hostBridge, runtimeDrift, claudeRouting, workflowVerify };
}

function isMainModule() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

if (isMainModule()) {
  Promise.resolve()
    .then(() => runUnifiedLifecycleProbe(parseArgs(process.argv.slice(2))))
    .then(result => { console.log(JSON.stringify(result)); })
    .catch(error => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = error?.exitCode ?? 1;
    });
}
