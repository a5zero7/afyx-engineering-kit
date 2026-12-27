import assert from 'node:assert/strict';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawnSync, spawn } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  AFYX_HOST_BRIDGE_CONTRACT,
  invokeHostWorkflow,
  serveHostMcpBridge,
} from '../afyx-host-bridge.mjs';
import { createInstalledHostAdapters } from '../afyx-host-adapters.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOST_BRIDGE = resolve(HERE, '..', 'afyx-host-bridge.mjs');
const COMPONENTS = JSON.parse(readFileSync(resolve(HERE, '..', 'components.json'), 'utf8')).components;

test('Workflow preserves Forge task text and rejects invalid or ambiguous payloads', async () => {
  const fx = fixture();
  try {
    const forge = installRegistrySkeleton(fx, 'afyx-forge');
    write(join(forge, 'metadata.json'), JSON.stringify({ product_name: 'Afyx Forge', source_revision: 'forge-rev-1' }));
    const source = pathToFileURL(resolve(HERE, '..', '..', 'afyx-forge', 'src', 'index.js')).href;
    const cli = pathToFileURL(resolve(HERE, '..', '..', 'afyx-forge', 'bin', 'afyx-forge.js')).href;
    write(join(forge, 'current', 'bin', 'afyx-forge.js'), 'import ' + JSON.stringify(cli) + ';');
    const taskText = 'Baca-saja: periksa pemanggil validate_amount. Panduan saja.';
    const options = {
      provider: 'codex', installRoot: fx.installRoot, projectRoot: fx.projectRoot,
      authorizations: { 'afyx-forge': true },
      environment: { ...process.env, AFYX_FORGE_OPT_IN: '1' },
    };
    const invoke = async (payload, intent) => {
      const result = await invokeHostWorkflow({
        ...options,
        task: { taskType: 'forge-advice', forgeAdvice: true, manualSelection: ['afyx-forge'], payload, intent },
      });
      return result.results.find(row => row.componentId === 'afyx-forge');
    };
    const result = await invoke({ taskText }, 'Implement an unrelated change');
    const { createForgePlan } = await import(source);
    const standalone = createForgePlan({ taskText, environment: { hasGraph: false, hasContext: false } });
    assert.equal(result.executionStatus, 'EXECUTED');
    assert.equal(result.output.requirements.objective, taskText);
    for (const key of ['executionPlan', 'guidance', 'executionBudget', 'boundedExecution']) {
      assert.deepEqual(result.output[key], standalone[key]);
    }
    for (const [payload, expected] of [
      [{ task: taskText }, 'FORGE_TASK_TEXT_REQUIRED'],
      [undefined, 'FORGE_TASK_TEXT_REQUIRED'],
      [{ taskText: null }, 'FORGE_TASK_TEXT_INVALID'],
      [{ taskText: 42 }, 'FORGE_TASK_TEXT_INVALID'],
      [{ taskText: '  ' }, 'FORGE_TASK_TEXT_INVALID'],
      [{ taskText, task: 'Edit files' }, 'FORGE_TASK_TEXT_CONFLICT'],
    ]) {
      const rejected = await invoke(payload);
      assert.equal(rejected.executionStatus, 'FAILED');
      assert.equal(rejected.reason, expected);
    }
    const legacy = await invoke(undefined, 'Fix calculation in src/math.js');
    assert.equal(legacy.output.executionPlan.steps[1].id, 'implementation');
  } finally {
    fx.cleanup();
  }
});

test('Graph symbol contract rejects objects and blank values before runtime discovery', async () => {
  for (const symbol of [{ name: 'createProject' }, '', '   ', 42]) {
    await assert.rejects(invokeHostWorkflow({ task: { taskType: 'callers', payload: { symbol } },
      projectRoot: tmpdir(), installRoot: null }), /INVALID_GRAPH_SYMBOL/);
  }
});

test('MCP menolak input cacat sebelum orkestrasi', async () => {
  const input = new PassThrough(), output = new PassThrough(), calls = [];
  let raw = '';
  output.on('data', chunk => { raw += chunk; });
  serveHostMcpBridge({ input, output, exitOnShutdown: false, projectRoot: tmpdir(),
    invokeWorkflow: async ({ task }) => { calls.push(task); return {}; } });
  const invalid = [{}, { taskType: 'impact' }, ...[null, [], 1, 'json', false,
    { taskType: 3 }, { taskType: 'impact', payload: [] },
    { taskType: 'callers', payload: { symbol: {} } },
    ...['', 2, 'a'.repeat(65537)].map(taskText => ({ payload: { taskText } })),
  ].map(task => ({ task }))];
  const valid = [{ intent: 'inspect', extension: true }, ...['work-ledger','impact','context','forge-advice']
    .map(taskType => ({ taskType, payload: { symbol: 'x', taskText: 'review', action: 'status' } }))];
  [...invalid, ...valid.map(task => ({ task }))].forEach((args, id) => input.write(JSON.stringify({
    jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'afyx_workflow', arguments: args },
  }) + '\n'));
  input.end();
  await new Promise(resolve => setImmediate(resolve));
  const replies = raw.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(replies.length, invalid.length + valid.length);
  invalid.forEach((_, id) => assert.equal(replies.find(row => row.id === id).error?.code, -32602));
  assert.deepEqual(calls, valid);
});

function write(path, value = '') {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value, 'utf8');
}

function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'afyx-host-bridge-test-'));
  const installRoot = join(root, 'install');
  const projectRoot = join(root, 'project');
  mkdirSync(installRoot, { recursive: true });
  mkdirSync(projectRoot, { recursive: true });
  return {
    root,
    installRoot,
    projectRoot,
    cleanup() {
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    },
  };
}

function installRegistrySkeleton(fx, id) {
  const component = COMPONENTS.find((item) => item.id === id);
  assert.ok(component, `Missing registry component ${id}`);
  const root = component.type === 'skill'
    ? join(fx.installRoot, 'skills', component.install_path)
    : (component.type === 'runtime'
      ? join(fx.installRoot, component.id.replace(/^afyx-/, ''))
      : join(fx.root, 'codex-tools'));
  const platformRequired = process.platform === 'win32'
    ? component.required_files_windows
    : component.required_files_unix;
  const required = [component.required_files, platformRequired]
    .filter((value) => typeof value === 'string')
    .flatMap((value) => value.split(';'))
    .filter(Boolean);
  if (id === 'afyx-graph') required.push('current/lib/dist/bin/afyx-graph.js');
  for (const relativePath of new Set(required)) {
    const path = join(root, ...relativePath.split('/'));
    const content = relativePath.endsWith('.json') ? '{}' : '';
    write(path, content);
  }
  return root;
}

function installSkill(fx, id) {
  installRegistrySkeleton(fx, id);
  write(join(fx.installRoot, 'skills', id, 'SKILL.md'), `# ${id}\n`);
}

function installGraph(fx, outputBytes = 256) {
  installRegistrySkeleton(fx, 'afyx-graph');
  write(join(fx.installRoot, 'graph', 'metadata.json'), JSON.stringify({
    product_name: 'Afyx Graph',
    source_revision: 'graph-rev-1',
  }));
  write(
    join(fx.installRoot, 'graph', 'current', 'lib', 'dist', 'bin', 'afyx-graph.js'),
    `if (process.argv[2] === 'status') console.log(JSON.stringify({initialized:true,projectPath:${JSON.stringify(fx.projectRoot)},indexPath:${JSON.stringify(join(fx.projectRoot, '.afyx-graph'))},index:{state:'complete',pendingRefs:0,reindexRecommended:false},health:{pendingChanges:{state:'CURRENT'},compatibility:{reindexRecommended:false},gitFreshness:{state:'CURRENT'}}})); else process.stdout.write('G'.repeat(${outputBytes}));\n`,
  );
  write(join(fx.projectRoot, '.afyx-graph', 'afyx-graph.db'), 'disposable-db');
  write(join(fx.projectRoot, '.afyx-graph', 'freshness.json'), JSON.stringify({
    schema_version: 1,
    indexed_at: '2026-11-06T00:00:00.000Z',
    git_head: null,
    tracked_clean: null,
  }));
}

function installContext(fx) {
  installRegistrySkeleton(fx, 'afyx-context');
  write(join(fx.installRoot, 'context', 'metadata.json'), JSON.stringify({
    product_name: 'Afyx Context Engine',
    source_revision: 'context-rev-1',
  }));
  write(join(fx.installRoot, 'context', 'current', 'identity.json'), '{}');
  write(
    join(fx.installRoot, 'context', 'current', 'dist', 'cli.js'),
    `import(${JSON.stringify(pathToFileURL(resolve(HERE, '..', '..', 'afyx-context', 'src', 'cli.js')).href)});\n`,
  );
}

test('generic file inventory uses Graph files while Odoo impact keeps declaration inventory', async () => {
  const fx = fixture();
  try {
    installGraph(fx);
    write(
      join(fx.installRoot, 'graph', 'current', 'lib', 'dist', 'bin', 'afyx-graph.js'),
      'process.stdout.write(process.argv.slice(2).join("|"));\n',
    );
    const graph = createInstalledHostAdapters({
      installRoot: fx.installRoot,
      projectRoot: fx.projectRoot,
    })['afyx-graph'];
    const generic = await graph({ taskType: 'impact-analysis', intent: 'inventory source files' });
    assert.equal(generic.status, 'SUCCESS');
    assert.match(generic.output, /^files\|--format\|tree\|--max-depth\|2\|--path\|/);
    assert.equal(generic.evidence[0].command, 'files');
    assert.doesNotMatch(generic.output, /sale\.order/);

    const odoo = await graph({ taskType: 'odoo-impact-analysis', intent: 'inventory Odoo inheritance' });
    assert.equal(odoo.status, 'SUCCESS');
    assert.match(odoo.output, /^inventory\|_inherit\|sale\.order\|--path\|/);
    assert.equal(odoo.evidence[0].command, 'inventory');

    const callers = await graph({ payload: { operation: 'callers', symbol: 'action_post' } });
    assert.equal(callers.status, 'SUCCESS');
    assert.match(callers.output, /^callers\|action_post\|--path\|.*\|--json$/);
    assert.equal(callers.evidence[0].command, 'callers');

    const impact = await graph({ payload: { operation: 'impact', symbol: 'SaleOrder' } });
    assert.equal(impact.status, 'SUCCESS');
    assert.match(impact.output, /^impact\|SaleOrder\|--path\|.*\|--json$/);
    assert.equal(impact.evidence[0].command, 'impact');

    const unsupported = await graph({ payload: { operation: 'unsupported-op' } });
    assert.equal(unsupported.status, 'FAILED');
    assert.match(unsupported.reason, /^UNSUPPORTED_OPERATION:/);

    const ambiguous = await graph({ operation: 'files', payload: { operation: 'callers' } });
    assert.equal(ambiguous.status, 'FAILED');
    assert.match(ambiguous.reason, /^AMBIGUOUS_OPERATION:/);
  } finally {
    fx.cleanup();
  }
});

test('host bridge API: direct-source negative case executes 0 tool calls with DIRECT_SOURCE status', async () => {
  const fx = fixture();
  try {
    write(join(fx.projectRoot, 'src', 'index.ts'), 'export const greeting = "hi";');
    const result = await invokeHostWorkflow({
      task: {
        taskType: 'string-replacement',
        exactKnownSource: true,
        path: 'src/index.ts',
        prompt: 'fix typo in greeting',
      },
      projectRoot: fx.projectRoot,
      installRoot: fx.installRoot,
      provider: 'antigravity',
    });

    assert.equal(result.bridgeContract, AFYX_HOST_BRIDGE_CONTRACT);
    assert.equal(result.host.provider, 'antigravity');
    assert.equal(result.executionStatus, 'DIRECT_SOURCE');
    assert.equal(result.metrics.toolCalls, 0);
    assert.deepEqual(result.results, []);
  } finally {
    fx.cleanup();
  }
});

test('host bridge API: relational Graph/Context case discovers and executes components delivering result', async () => {
  const fx = fixture();
  try {
    installGraph(fx, 25_000); // Trigger Context follow-up
    installContext(fx);
    write(join(fx.projectRoot, 'src', 'order.ts'), 'export class OrderService {}');

    const result = await invokeHostWorkflow({
      task: {
        taskType: 'impact-analysis',
        needsRelationalEvidence: true,
        intent: 'explore OrderService relations',
      },
      projectRoot: fx.projectRoot,
      installRoot: fx.installRoot,
      provider: 'antigravity',
      authorizations: { 'afyx-graph': true, 'afyx-context': true },
    });

    assert.equal(result.bridgeContract, AFYX_HOST_BRIDGE_CONTRACT);
    assert.equal(result.host.provider, 'antigravity');
    const graphResult = result.results.find((item) => item.componentId === 'afyx-graph');
    assert.ok(graphResult, 'afyx-graph result must exist');
    assert.equal(graphResult.executionStatus, 'EXECUTED');
    assert.ok(result.metrics.toolCalls >= 1, 'At least 1 tool call executed');
  } finally {
    fx.cleanup();
  }
});

test('host bridge CLI: executes direct-source negative case and relational workflow via --task JSON', () => {
  const fx = fixture();
  try {
    write(join(fx.projectRoot, 'src', 'math.ts'), 'export function add(a, b) { return a + b; }');
    installGraph(fx, 500);
    installContext(fx);

    // 1. Direct source negative case via CLI
    const dsRun = spawnSync(
      process.execPath,
      [
        HOST_BRIDGE,
        '--task',
        JSON.stringify({
          taskType: 'string-replacement',
          exactKnownSource: true,
          path: 'src/math.ts',
        }),
        '--project-root',
        fx.projectRoot,
        '--install-root',
        fx.installRoot,
        '--provider',
        'antigravity',
      ],
      { encoding: 'utf8', timeout: 5_000 },
    );
    assert.equal(dsRun.status, 0, `Direct source run failed: ${dsRun.stderr}`);
    const dsResult = JSON.parse(dsRun.stdout);
    assert.equal(dsResult.bridgeContract, AFYX_HOST_BRIDGE_CONTRACT);
    assert.equal(dsResult.executionStatus, 'DIRECT_SOURCE');
    assert.equal(dsResult.metrics.toolCalls, 0);

    // 2. Relational case via CLI
    const relRun = spawnSync(
      process.execPath,
      [
        HOST_BRIDGE,
        '--task',
        JSON.stringify({
          taskType: 'impact-analysis',
          needsRelationalEvidence: true,
          intent: 'explore MathService',
        }),
        '--project-root',
        fx.projectRoot,
        '--install-root',
        fx.installRoot,
        '--provider',
        'antigravity',
        '--authorize',
        'afyx-graph,afyx-context',
      ],
      { encoding: 'utf8', timeout: 5_000 },
    );
    assert.equal(relRun.status, 0, `Relational run failed: ${relRun.stderr}`);
    const relResult = JSON.parse(relRun.stdout);
    assert.equal(relResult.bridgeContract, AFYX_HOST_BRIDGE_CONTRACT);
    const graphResult = relResult.results.find((item) => item.componentId === 'afyx-graph');
    assert.ok(graphResult, 'afyx-graph result must exist');
    assert.equal(graphResult.executionStatus, 'EXECUTED');
  } finally {
    fx.cleanup();
  }
});

test('host bridge CLI: accepts the byte order mark of Windows PowerShell 5.1 in a task file and on stdin', () => {
  const fx = fixture();
  try {
    const text = `\ufeff${JSON.stringify({ taskType: 'string-replacement', exactKnownSource: true, path: 'src/math.ts' })}`;
    const file = join(fx.projectRoot, 'task.json');
    write(file, text);
    for (const source of [file, '-']) {
      const run = spawnSync(process.execPath, [HOST_BRIDGE, '--task-file', source,
        '--project-root', fx.projectRoot, '--install-root', fx.installRoot, '--provider', 'antigravity'],
      { encoding: 'utf8', timeout: 5_000, input: text });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(JSON.parse(run.stdout).executionStatus, 'DIRECT_SOURCE');
    }
  } finally {
    fx.cleanup();
  }
});

test('host bridge MCP: stdio MCP server supports initialize, tools/list, and tools/call', async () => {
  const fx = fixture();
  const child = spawn(
    process.execPath,
    [HOST_BRIDGE, 'serve', '--mcp', '--install-root', fx.installRoot, '--project-root', fx.projectRoot],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );

  try {
    installGraph(fx, 500);
    installContext(fx);

    let output = '';
    child.stdout.on('data', (data) => {
      output += data.toString('utf8');
    });

    const sendRpc = (obj) => {
      child.stdin.write(JSON.stringify(obj) + '\n');
    };

    const waitForMessage = async (timeoutMs = 5000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const newlineIdx = output.indexOf('\n');
        if (newlineIdx >= 0) {
          const line = output.slice(0, newlineIdx).trim();
          output = output.slice(newlineIdx + 1);
          if (line) return JSON.parse(line);
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`Timeout waiting for MCP message. Output so far: ${output}`);
    };

    // 1. Initialize
    sendRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {} },
    });
    const initRes = await waitForMessage();
    assert.equal(initRes.id, 1);
    assert.equal(initRes.result?.serverInfo?.name, 'afyx-universal-host-bridge');
    // Codex shows only the first line, up to 250 characters, before a tool lookup.
    assert.match(initRes.result?.instructions ?? '', /^Afyx workflow: [^\n]{1,235}$/);

    // 2. Initialized notification
    sendRpc({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });

    // 3. Tools list
    sendRpc({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    });
    const listRes = await waitForMessage();
    assert.equal(listRes.id, 2);
    const tools = listRes.result?.tools;
    assert.ok(Array.isArray(tools));
    const workflowTool = tools.find((t) => t.name === 'afyx_workflow');
    assert.ok(workflowTool, 'afyx_workflow tool must be present');
    assert.deepEqual(Object.keys(workflowTool.inputSchema.properties), ['task', 'detail']);
    assert.deepEqual(workflowTool.inputSchema.properties.detail.enum, ['compact', 'full']);
    assert.deepEqual(workflowTool.inputSchema.required, ['task']);
    // Hosts load this text in every session: it must say when to call the tool and when not to, and stay small.
    assert.match(workflowTool.description, /who calls a symbol/);
    assert.match(workflowTool.description, /use your own tools/);
    assert.ok(Buffer.byteLength(JSON.stringify(tools.filter(({ name }) => ['afyx_workflow', 'afyx_capabilities'].includes(name)))) <= 1650);
    assert.equal(workflowTool.inputSchema.properties.task.allOf[0].then.properties.payload.properties.symbol.type, 'string');

    // 4. Tools call direct source
    sendRpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'afyx_workflow',
        arguments: {
          budgetLimits: { maxExecutionMs: 999_999 },
          hostTimeoutMs: 999_999,
          task: {
            taskType: 'string-replacement',
            exactKnownSource: true,
          },
          provider: 'antigravity',
        },
      },
    });
    const callRes = await waitForMessage();
    assert.equal(callRes.id, 3);
    const textContent = callRes.result?.content?.[0]?.text;
    assert.ok(textContent, 'Must contain text response');
    const workflowPayload = JSON.parse(textContent);
    assert.deepEqual(callRes.result.structuredContent, workflowPayload, 'typed result preserves the original text envelope');
    // AEO-04: the text carries the identical JSON value without indentation bytes.
    assert.equal(textContent, JSON.stringify(callRes.result.structuredContent));
    assert.equal(workflowPayload.bridgeContract, AFYX_HOST_BRIDGE_CONTRACT);
    assert.equal(workflowPayload.executionStatus, 'DIRECT_SOURCE');
    assert.equal(workflowPayload.metrics.toolCalls, 0);
    assert.equal(workflowPayload.budgets.maxExecutionMs, 5_000, 'model MCP arguments cannot grant a larger deadline');
  } finally {
    child.stdin.end();
    child.kill();
    fx.cleanup();
  }
});

test('host bridge MCP: trusted launch authorization cannot be supplied or overridden by tool input', async () => {
  const fx = fixture();
  installGraph(fx, 500);

  const invoke = (extraArgs, suppliedArguments) => new Promise((accept, reject) => {
    const child = spawn(process.execPath, [
      HOST_BRIDGE,
      'serve',
      '--mcp',
      '--install-root', fx.installRoot,
      '--project-root', fx.projectRoot,
      '--provider', 'antigravity',
      ...extraArgs,
    ], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Timeout waiting for MCP response: ${stdout} ${stderr}`));
    }, 5_000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      const newline = stdout.indexOf('\n');
      if (newline < 0) return;
      clearTimeout(timer);
      child.stdin.end();
      child.kill();
      try {
        accept(JSON.parse(stdout.slice(0, newline)));
      } catch (error) {
        reject(error);
      }
    });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.stdin.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'afyx_workflow', arguments: suppliedArguments },
    })}\n`);
  });

  const task = {
    id: 'trusted-auth-1',
    taskType: 'impact-analysis',
    needsRelationalEvidence: true,
    intent: 'impact analysis OrderService',
  };
  try {
    const denied = await invoke([], {
      task,
      projectRoot: 'D:/model-controlled-project',
      installRoot: 'D:/model-controlled-install',
      provider: 'codex',
      authorizations: { 'afyx-graph': true },
    });
    const deniedPayload = JSON.parse(denied.result.content[0].text);
    assert.equal(deniedPayload.host.provider, 'antigravity');
    assert.equal(deniedPayload.host.projectRoot, resolve(fx.projectRoot));
    assert.equal(deniedPayload.results.some((item) => item.componentId === 'afyx-graph'), false);
    assert.equal(deniedPayload.degradations.some((item) =>
      item.componentId === 'afyx-graph' && item.reason === 'UNAUTHORIZED_OR_UNVERIFIED'), true);

    const allowed = await invoke(['--authorize', 'afyx-graph'], { task });
    const allowedPayload = JSON.parse(allowed.result.content[0].text);
    assert.equal(allowedPayload.results.some((item) =>
      item.componentId === 'afyx-graph' && item.executionStatus === 'EXECUTED'), true);
  } finally {
    fx.cleanup();
  }
});

test('the tool list offers Forge only to a host that authorized it', async () => {
  const list = async (authorizations) => {
    const input = new PassThrough(), output = new PassThrough();
    serveHostMcpBridge({ input, output, exitOnShutdown: false, authorizations });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })}\n`);
    const [line] = await once(output, 'data');
    input.end();
    return JSON.parse(String(line)).result.tools.find(({ name }) => name === 'afyx_workflow');
  };
  const standard = await list({ 'afyx-graph': true, 'afyx-context': true });
  assert.doesNotMatch(JSON.stringify(standard), /Forge/);
  assert.match(standard.description, /who calls a symbol.*\(Context\)/);
  const forge = await list({ 'afyx-graph': true, 'afyx-context': true, 'afyx-forge': true });
  assert.match(forge.description, /plans complex work \(Forge\)/);
  assert.match(forge.inputSchema.properties.task.properties.payload.description, /forge-advice.*taskText/);
  // Only the text depends on authorization; the accepted input does not.
  const shape = ({ inputSchema }) => { const copy = structuredClone(inputSchema); delete copy.properties.task.properties.payload.description; return copy; };
  assert.deepEqual(shape(standard), shape(forge));
});
