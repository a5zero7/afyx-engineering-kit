#!/usr/bin/env node

/**
 * afyx-engineering-kit
 * Universal CLI entrypoint for AFYX Engineering Kit.
 */

import {
  getPackageVersion,
  getHelpText,
  parseCliArgs,
  buildSubprocessCall,
  executeSubprocess,
} from '../scripts/afyx-npm-installer.mjs';
import { tmpdir } from 'node:os';
import { cleanTempArtifacts } from '../afyx-context/src/temp-artifacts.js';
import { readInvocationTraces, summarizeInvocationTraces } from '../afyx-context/src/invocation-trace.js';
import { runMidnightCircuit, terminalMode, recordInstallerDiagnostic } from '../scripts/afyx-midnight-circuit.mjs';

function verifyNodeRuntime() {
  const version = process.versions.node;
  const [major, minor] = version.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 5)) {
    console.error(`Error: AFYX Engineering Kit requires Node.js >= 22.5.0 (current: v${version}).`);
    process.exit(1);
  }
}

async function main() {
  verifyNodeRuntime();
  const parsed = parseCliArgs(process.argv.slice(2));

  if (parsed.showVersion) {
    console.log(`afyx-engineering-kit v${getPackageVersion()}`);
    process.exit(0);
  }

  if (parsed.showHelp) {
    console.log(getHelpText());
    process.exit(0);
  }

  if (parsed.errors.length > 0) {
    for (const err of parsed.errors) {
      console.error(`Error: ${err}`);
    }
    console.error('\nRun "afyx-engineering-kit --help" for usage information.');
    process.exit(parsed.errorExitCode ?? 1);
  }

  if (parsed.command === 'clean') {
    const report = cleanTempArtifacts({ root: tmpdir(), dryRun: parsed.options.dryRun, maxAgeHours:
      parsed.options.maxAgeHours === undefined ? undefined : Number(parsed.options.maxAgeHours) });
    console.log(parsed.options.json ? JSON.stringify(report) :
      `AFYX clean${report.dryRun ? ' (dry-run)' : ''}: ${report.discovered} discovered, ${report.eligible} eligible, ${report.removed} removed, ${report.skipped} skipped, ${report.failed} failed${Object.keys(report.reasons).length ? ` (${Object.entries(report.reasons).map(([reason, count]) => `${reason}=${count}`).join(', ')})` : ''}`);
    process.exitCode = report.failed ? 1 : 0;
    return;
  }

  if (parsed.command === 'trace') {
    const traceOpts = {
      traceFile: parsed.options.traceFile,
      component: parsed.options.traceComponent,
      limit: parsed.options.limit ? Number(parsed.options.limit) : undefined,
    };
    const isSummary = parsed.options.traceSubcommand === 'summary';
    const report = isSummary ? summarizeInvocationTraces(traceOpts) : readInvocationTraces(traceOpts);
    if (parsed.options.json) {
      console.log(JSON.stringify(report));
    } else if (isSummary) {
      console.log(`AFYX trace summary (${report.status}): ${report.count} invocations, ${['p50', 'p95'].map(key => `${key}=${report.durationMs[key] == null ? 'unavailable' : `${report.durationMs[key]}ms`}`).join(', ')}, cache(hit=${report.cache.hit}, miss=${report.cache.miss})`);
    } else {
      console.log(`AFYX trace (${report.status}): ${report.count} record(s)`);
      if (report.status === 'NOT_AVAILABLE') console.log('Nothing recorded. Tracing is off until the host sets AFYX_TRACE_ENABLED=1.');
      for (const item of report.records ?? []) {
        console.log(`${item.timestamp}  ${item.component}  ${item.operation}  ${item.status}  ${item.durationMs == null ? 'duration unavailable' : `${Math.round(item.durationMs)} ms`}`);
      }
    }
    process.exitCode = report.status === 'ERROR' ? 1 : 0;
    return;
  }

  let finish, onOutput, startProgress;
  if (parsed.command === 'install') {
    const mode = terminalMode({ requested: parsed.options.ui || 'auto' });
    const hasSelections = parsed.options.preset || parsed.options.provider || parsed.options.providerScope ||
      parsed.options.skipProviderConfiguration || parsed.options.componentActions.length || parsed.options.customComponents.length;
    if (parsed.options.ui === 'tui' && (hasSelections || parsed.options.nonInteractive || parsed.options.dryRun || parsed.options.validateOnly)) {
      throw new Error('--ui tui runs the interactive installer; remove scripted selection/preview flags or use --ui plain.');
    }
    if ((mode === 'tui' || (process.stdin.isTTY && process.stdout.isTTY && !process.env.CI)) && !hasSelections &&
        !parsed.options.nonInteractive && !parsed.options.dryRun && !parsed.options.validateOnly) {
      const selection = await runMidnightCircuit({ options: parsed.options, plain: mode === 'plain' });
      if (!selection) { console.log('Installation cancelled without changes.'); return; }
      finish = selection.finish;
      onOutput = selection.onOutput;
      startProgress = selection.startProgress;
      Object.assign(parsed.options, selection);
      delete parsed.options.finish;
      delete parsed.options.onOutput;
      delete parsed.options.startProgress;
    }
  }
  const callInfo = buildSubprocessCall(parsed.command, parsed.options);
  if (finish) callInfo.env = { ...callInfo.env, AFYX_INSTALL_UI_OWNER: 'node', AFYX_INSTALL_PROGRESS: '1', NO_COLOR: '1', AFYX_PLAIN_OUTPUT: '1' };
  if (parsed.options.ui === 'plain') callInfo.env = { ...callInfo.env, NO_COLOR: '1' };

  try {
    if (startProgress) startProgress();
    const exitCode = await executeSubprocess(callInfo, { onOutput });
    const finalCode = finish ? await finish(exitCode) : exitCode;
    process.exit(finalCode);
  } catch (err) {
    if (finish) await finish(1);
    console.error(`Failed to launch installer lifecycle subprocess (${callInfo.executable}):`, err.message);
    process.exit(1);
  }
}

main().catch((err) => {
  const diagnostic = recordInstallerDiagnostic(err);
  console.error(`Installer error: ${String(err.message || err).split('\n')[0]}\nDiagnostic log: ${diagnostic}`);
  if (process.stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb') process.stdout.write('\x1b[0m\x1b[?25h');
  process.exit(1);
});
