/**
 * Afyx Forge Core — Doctor & Environment Diagnostic
 * Inspects host surfaces, runtime components, and governance boundaries.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function checkCommand(cmd) {
  try {
    const isWin = process.platform === 'win32';
    const locator = isWin ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'where.exe') : 'which';
    execFileSync(locator, [cmd], { stdio: 'pipe', timeout: 3000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function checkPathExists(targetPath) {
  try {
    return fs.existsSync(targetPath);
  } catch {
    return false;
  }
}

/**
 * Runs a comprehensive health diagnostic of the Forge Core runtime and its integration environment.
 * @returns {object} Diagnostic report
 */
export function runDoctor() {
  const homeDir = os.homedir();
  const nodeVersion = process.version;
  const platform = `${process.platform} (${os.arch()})`;

  // 1. Host Agent Surfaces
  const hasCodex = checkCommand('codex');
  const hasAgy = checkCommand('agy') || checkCommand('antigravity');
  const hasClaude = checkCommand('claude');

  // 2. Afyx Runtime Components
  const hasGraphCli = checkCommand('afyx-graph');
  const hasContextCli = checkCommand('afyx-context');

  const graphRuntimeDir = process.env.AFYX_GRAPH_RUNTIME_ROOT || path.join(homeDir, '.afyx', 'graph');
  const contextRuntimeDir = process.env.AFYX_CONTEXT_RUNTIME_ROOT || path.join(homeDir, '.afyx', 'context');
  const forgeRuntimeDir = process.env.AFYX_FORGE_RUNTIME_ROOT || path.join(homeDir, '.afyx', 'forge');

  const isGraphInstalled = hasGraphCli || checkPathExists(path.join(graphRuntimeDir, 'metadata.json'));
  const isContextInstalled = hasContextCli || checkPathExists(path.join(contextRuntimeDir, 'metadata.json'));
  const isForgeInstalled = checkPathExists(path.join(forgeRuntimeDir, 'metadata.json'));

  // 3. Skills Presence: the global folders the installers fill for Codex, Antigravity, and Claude Code
  const skillsDirs = [
    path.join(homeDir, '.agents', 'skills'),
    path.join(homeDir, '.gemini', 'config', 'skills'),
    path.join(process.env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude'), 'skills'),
  ];
  const hasSkill = (...names) =>
    skillsDirs.some((dir) => names.some((name) => checkPathExists(path.join(dir, name))));

  // Kits up to 0.1.0-alpha.8 installed the first two without the afyx- prefix.
  const hasEfficientCoding = hasSkill('afyx-efficient-coding', 'efficient-coding');
  const hasOdooEngineering = hasSkill('afyx-odoo-engineering', 'odoo-engineering');
  const hasEngineeringExpert = hasSkill('afyx-engineering-expert');

  // 4. Governance & Evaluation Gate
  const evaluationGate = {
    gate: 'A8_FORMAL_CAMPAIGN',
    status: 'EVALUATION_GATED (0/36 NOT_RUN)',
    localDecision: 'GO_OWNER_APPROVED_LOCAL_SCOPE',
    formalCampaign: 'WAIVED_BY_OWNER_NOT_RUN',
    autonomousExecutionAllowed: false,
    uncontrolledModelCost: false,
    runtimeMode: 'ASSISTIVE_GUIDANCE_ONLY',
  };

  return {
    forgeCoreVersion: '1.0.0',
    runtime: {
      nodeVersion,
      platform,
    },
    agentSurfaces: {
      codex: hasCodex ? 'DETECTED' : 'UNAVAILABLE',
      antigravity: hasAgy ? 'DETECTED' : 'UNAVAILABLE',
      claude: hasClaude ? 'DETECTED' : 'UNAVAILABLE',
    },
    afyxComponents: {
      afyxGraph: isGraphInstalled ? 'HEALTHY' : 'NOT_INSTALLED',
      afyxContext: isContextInstalled ? 'HEALTHY (DEFAULT OFF)' : 'NOT_INSTALLED',
      afyxForgeCore: isForgeInstalled ? 'INSTALLED' : 'DEVELOPMENT_SOURCE',
    },
    skills: {
      efficientCoding: hasEfficientCoding ? 'INSTALLED' : 'NOT_FOUND',
      odooEngineering: hasOdooEngineering ? 'INSTALLED' : 'NOT_FOUND',
      engineeringExpert: hasEngineeringExpert ? 'INSTALLED' : 'NOT_FOUND',
    },
    governance: evaluationGate,
  };
}

