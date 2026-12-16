import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const NATIVE_EXECUTION_CONTRACT = 'AfyxNativeExecution/v1';
export const COMPOSITE_EXECUTION_CONTRACT = 'AfyxCompositeExecution/v1';
const WATCH_MODE_ARG_RE = /^(?:--watch(?:All)?|--watch-path(?:=.*)?|-w)$/i;
/** Upper bound for owned process-tree termination after a forced stop. */
export const TREE_TERMINATION_BOUND_MS = 3000;
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const IS_WINDOWS = process.platform === 'win32';
// Windows has no per-command process group available to Node. The owned tree is the spawned
// child plus processes linked to it by parent PID whose creation time is not earlier than their
// parent's; each identity is re-checked by creation time before termination so a reused PID is
// never terminated. Descendants re-parented outside this ancestry cannot be observed.
// Module autoloading is off and no module is imported: only language features and .NET types are
// used. Autoload would scan every installed module, importing even the built-in ones costs over
// half a second on a slow host, and nothing on PSModulePath can shadow a cmdlet used here.
const WINDOWS_TREE_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$PSModuleAutoLoadingPreference = 'None'
$rootPid = __ROOT__; $notBefore = [long]__NOT_BEFORE__; $rootExited = __ROOT_EXITED__; $terminate = __TERMINATE__
$all = @{}
foreach ($p in ([wmisearcher]'SELECT ProcessId, ParentProcessId, CreationDate FROM Win32_Process').Get()) {
  if ($null -ne $p['CreationDate']) {
    # The converter returns local time with an unspecified kind; state the conversion to UTC.
    $born = [System.Management.ManagementDateTimeConverter]::ToDateTime($p['CreationDate']).ToUniversalTime()
    $all[[int]$p['ProcessId']] = @([int]$p['ParentProcessId'], $born.ToFileTimeUtc())
  }
}
$out = [ordered]@{ linkable = $false; rootObserved = $false; observed = 0; terminated = 0; remaining = 0 }
$tree = [System.Collections.Generic.List[object]]::new()
$queue = [System.Collections.Generic.Queue[object]]::new()
$root = $all[$rootPid]
# While the host holds the live child's handle its PID cannot be reused, so a live root is ours.
if (-not $rootExited -and $null -ne $root -and $root[1] -ge $notBefore) {
  $out.linkable = $true; $out.rootObserved = $true; $tree.Add(@($rootPid, $root[1])); $queue.Enqueue(@($rootPid, $root[1]))
} elseif ($rootExited -and $null -eq $root) {
  # The root exited and no process holds its PID: orphans still name it as their parent.
  $out.linkable = $true; $queue.Enqueue(@($rootPid, $notBefore))
}
$seen = @{}
while ($queue.Count -gt 0) {
  $parent = $queue.Dequeue()
  foreach ($id in @($all.Keys)) {
    $v = $all[$id]
    if ($v[0] -eq $parent[0] -and $id -ne $parent[0] -and -not $seen.ContainsKey($id) -and $v[1] -ge $parent[1] -and $v[1] -ge $notBefore) {
      $seen[$id] = $true; $tree.Add(@($id, $v[1])); $queue.Enqueue(@($id, $v[1]))
    }
  }
}
function Write-Result {
  $pairs = foreach ($k in $out.Keys) { '"' + $k + '":' + ([string]$out[$k]).ToLowerInvariant() }
  [Console]::Out.WriteLine('{' + ($pairs -join ',') + '}')
}
function Test-Owned([int]$id, [long]$created) {
  try { $q = [System.Diagnostics.Process]::GetProcessById($id); return [Math]::Abs($q.StartTime.ToFileTimeUtc() - $created) -lt 10 } catch { return $false }
}
$out.observed = $tree.Count
if (-not $terminate) {
  $alive = 0; foreach ($t in $tree) { if (Test-Owned $t[0] $t[1]) { $alive++ } }
  $out.remaining = $alive; Write-Result; exit 0
}
for ($i = $tree.Count - 1; $i -ge 0; $i--) {
  $id = [int]$tree[$i][0]; $created = [long]$tree[$i][1]
  try { $q = [System.Diagnostics.Process]::GetProcessById($id)
    if ([Math]::Abs($q.StartTime.ToFileTimeUtc() - $created) -lt 10) { $q.Kill(); $out.terminated++ } } catch { }
}
$deadline = [DateTime]::UtcNow.AddMilliseconds(1000)
do {
  $alive = 0; foreach ($t in $tree) { if (Test-Owned $t[0] $t[1]) { $alive++ } }
  if ($alive -eq 0) { break }; [System.Threading.Thread]::Sleep(25)
} while ([DateTime]::UtcNow -lt $deadline)
$out.remaining = $alive
Write-Result`;

/** Exported for ownership regression tests; production callers use execute(). */
export async function terminateWindowsTree(rootPid, rootExited, spawnedAtMs, hostEnvironment = process.env, terminate = true) {
  const unknown = { linkable: null, rootObserved: null, observed: null, terminated: null, remaining: null };
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0) return unknown;
  const systemRoot = hostEnvironment.SystemRoot || hostEnvironment.SYSTEMROOT || hostEnvironment.windir || hostEnvironment.WINDIR;
  if (typeof systemRoot !== 'string' || !isAbsolute(systemRoot)) return unknown;
  // One second of tolerance only widens the creation-time window; ancestry is still required.
  const notBefore = (BigInt(spawnedAtMs - 1000) + 11_644_473_600_000n) * 10_000n;
  const script = WINDOWS_TREE_SCRIPT.replace('__ROOT__', String(rootPid)).replace('__NOT_BEFORE__', notBefore.toString())
    .replace('__ROOT_EXITED__', rootExited ? '$true' : '$false').replace('__TERMINATE__', terminate ? '$true' : '$false');
  const system32 = join(systemRoot, 'System32');
  return await new Promise((settle) => {
    let helper;
    try {
      helper = spawn(join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
          env: { SystemRoot: systemRoot, WINDIR: systemRoot, PATH: system32, TEMP: hostEnvironment.TEMP ?? '', TMP: hostEnvironment.TMP ?? '' } });
    } catch { settle(unknown); return; }
    let text = '';
    const bound = setTimeout(() => { try { helper.kill(); } catch { /* bounded */ } settle(unknown); }, TREE_TERMINATION_BOUND_MS);
    helper.stdout.on('data', (chunk) => { if (text.length < 4096) text += chunk.toString('utf8'); });
    helper.once('error', () => { clearTimeout(bound); settle(unknown); });
    helper.once('close', () => {
      clearTimeout(bound);
      try {
        const parsed = JSON.parse(text.trim().split(/\r?\n/).pop());
        const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
        settle({ linkable: parsed.linkable === true, rootObserved: parsed.rootObserved === true, observed: count(parsed.observed),
          terminated: count(parsed.terminated), remaining: count(parsed.remaining) });
      } catch { settle(unknown); }
    });
  });
}
// Unsettled executions per canonical project root, for the lifetime of this host process only.
// Executors are recreated per workflow, so the record lives at module scope; it is never persisted.
export const ACKNOWLEDGE_UNSETTLED_PRIOR_EXECUTION = 'ACKNOWLEDGE_UNSETTLED_PRIOR_EXECUTION';
const unsettledExecutions = new Map();
function recordUnsettled(root, token) {
  if (!unsettledExecutions.has(root)) unsettledExecutions.set(root, new Set());
  unsettledExecutions.get(root).add(token);
}
/** Number of unsettled executions recorded for a project root in this host process. */
export function unsettledExecutionCount(projectRoot) {
  try { return unsettledExecutions.get(realpathSync(projectRoot))?.size ?? 0; } catch { return 0; }
}
const NAME = /^[a-z][a-z0-9-]{0,63}$/;
const ENV_KEYS = ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP'];
const SECRET_KEY = /token|secret|password|credential|authorization|api.?key/i;
const sha = (value) => createHash('sha256').update(value).digest('hex');
const plain = (value) => value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
function inside(root, target) {
  const rel = relative(root, target);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}
function bounded(value, fallback, ceiling) {
  const selected = value ?? fallback;
  if (!Number.isSafeInteger(selected) || selected < 1 || selected > ceiling) throw new Error('INVALID_LIMIT');
  return selected;
}
function compile(spec) {
  if (!plain(spec) || !NAME.test(spec.id) || !isAbsolute(spec.executable)
    || !['read', 'mutation'].includes(spec.effect) || !Array.isArray(spec.argv) || spec.argv.length > 64
    || (spec.privileged !== undefined && typeof spec.privileged !== 'boolean')) throw new Error('INVALID_CATALOG');
  const allowed = ['id', 'executable', 'effect', 'argv', 'parameters', 'privileged', 'timeoutMs', 'maxOutputBytes', 'environmentKeys'];
  if (Object.keys(spec).some((key) => !allowed.includes(key))) throw new Error('INVALID_CATALOG');
  const executable = realpathSync(spec.executable);
  if (!statSync(executable).isFile() || /\.(?:cmd|bat|ps1|sh)$/i.test(executable)) throw new Error('NATIVE_EXECUTABLE_REQUIRED');
  const parameters = spec.parameters ?? {};
  if (!plain(parameters) || Object.keys(parameters).length > 32) throw new Error('INVALID_PARAMETERS');
  const validated = {};
  for (const [name, rule] of Object.entries(parameters)) {
    if (!NAME.test(name) || !plain(rule) || !['string', 'integer', 'enum'].includes(rule.type)
      || Object.keys(rule).some((key) => !['type', 'required', 'values', 'min', 'max', 'maxLength', 'flag'].includes(key))
      || (rule.flag !== undefined && !/^--[a-z][a-z0-9-]{0,63}$/.test(rule.flag))
      || (rule.required !== undefined && typeof rule.required !== 'boolean')) throw new Error('INVALID_PARAMETERS');
    if (rule.type === 'enum' && (!Array.isArray(rule.values) || !rule.values.length || rule.values.length > 64
      || rule.values.some((value) => typeof value !== 'string' || value.length > 256 || /[\0\r\n]/.test(value)))) throw new Error('INVALID_ENUM');
    if (rule.type === 'integer' && ((rule.min !== undefined && !Number.isSafeInteger(rule.min))
      || (rule.max !== undefined && !Number.isSafeInteger(rule.max)) || (rule.min ?? 0) > (rule.max ?? Number.MAX_SAFE_INTEGER))) throw new Error('INVALID_RANGE');
    validated[name] = Object.freeze({ ...rule, maxLength: bounded(rule.maxLength, 256, 4096), values: rule.values ? Object.freeze([...rule.values]) : undefined });
  }
  const argv = spec.argv.map((part) => {
    if (typeof part === 'string' && part.length <= 4096 && !/[\0\r\n]/.test(part)) return part;
    if (!plain(part) || Object.keys(part).length !== 1 || !Object.hasOwn(validated, part.parameter)) throw new Error('INVALID_ARGV');
    return Object.freeze({ parameter: part.parameter });
  });
  // Interpreter command strings are deliberately outside this adapter contract.
  const interpreter = /^(?:node|python(?:\d+(?:\.\d+)*)?|ruby|perl|sh|bash|zsh|cmd|pwsh|powershell)(?:\.exe)?$/i.test(basename(executable));
  if (interpreter && argv.some((arg) => typeof arg === 'string'
    && /^(?:--(?:eval|print|require|import|loader|experimental-loader)(?:=|$)|-[eprc](?:$|[^a-z])|\/c(?:$|[ :=])|-(?:command|encodedcommand)(?:$|[ :=]))/i.test(arg))) throw new Error('INTERPRETER_COMMAND_DENIED');
  if (interpreter) {
    const inspection = argv.length === 1 && ['--version', '-v', '--help'].includes(argv[0]);
    // A model may supply arguments to a host-pinned script, never its entrypoint or interpreter flags.
    const pinnedScript = typeof argv[0] === 'string' && isAbsolute(argv[0]) && statSync(argv[0]).isFile();
    if (!inspection && !pinnedScript) throw new Error('INTERPRETER_ENTRYPOINT_REQUIRED');
  }
  const environmentKeys = spec.environmentKeys ?? ENV_KEYS;
  if (!Array.isArray(environmentKeys) || environmentKeys.length > 32
    || environmentKeys.some((key) => typeof key !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || SECRET_KEY.test(key) || /^NODE_OPTIONS$/i.test(key))) throw new Error('UNSAFE_ENVIRONMENT');
  return Object.freeze({ id: spec.id, executable, effect: spec.effect, privileged: spec.privileged === true,
    argv: Object.freeze(argv), parameters: Object.freeze(validated), environmentKeys: Object.freeze([...environmentKeys]),
    timeoutMs: bounded(spec.timeoutMs, 5000, 60_000), maxOutputBytes: bounded(spec.maxOutputBytes, 65_536, 1_048_576) });
}

/** Trusted host configuration compiles adapters; task JSON can only select validated parameters. */
export function createNativeExecution({ projectRoot, catalog, authorize, environment = process.env } = {}) {
  if (typeof projectRoot !== 'string' || !isAbsolute(projectRoot) || lstatSync(projectRoot).isSymbolicLink()
    || !statSync(projectRoot).isDirectory()) throw new Error('TRUSTED_PROJECT_ROOT_REQUIRED');
  const root = realpathSync(projectRoot);
  const specs = catalog ?? [{ id: 'node-version', executable: process.execPath, argv: ['--version'], effect: 'read' }];
  if (!Array.isArray(specs) || specs.length > 64) throw new Error('INVALID_CATALOG');
  const entries = new Map();
  for (const spec of specs) {
    const entry = compile(spec);
    if (entries.has(entry.id)) throw new Error('DUPLICATE_CAPABILITY');
    entries.set(entry.id, entry);
  }
  const hostEnvironment = Object.freeze({ ...environment });
  const discover = () => [...entries.values()].map(({ id, effect, privileged, parameters }) => ({ id, effect, privileged, parameters: Object.keys(parameters) }));
  async function execute(request, { signal } = {}) {
    const started = performance.now();
    const receipt = { contract: NATIVE_EXECUTION_CONTRACT, capabilityId: request?.capabilityId ?? null, status: 'DENIED',
      exitCode: null, stdoutBytes: 0, stderrBytes: 0, durationMs: 0 };
    const finish = (status, reason, stdout = '', stderr = '') => Object.freeze({ status, reason, output: { stdout, stderr },
      receipt: Object.freeze({ ...receipt, status, durationMs: performance.now() - started }) });
    if (!plain(request) || Object.keys(request).some((key) => !['capabilityId', 'arguments', 'cwd'].includes(key))) return finish('DENIED', 'INVALID_REQUEST');
    const entry = entries.get(request.capabilityId);
    if (!entry) return finish('DENIED', 'CAPABILITY_UNAVAILABLE');
    const input = request.arguments ?? {};
    if (!plain(input) || Object.keys(input).some((name) => !Object.hasOwn(entry.parameters, name))) return finish('DENIED', 'INVALID_ARGUMENTS');
    const values = {};
    for (const [name, rule] of Object.entries(entry.parameters)) {
      const value = input[name];
      if (value === undefined && rule.required !== false) return finish('DENIED', 'MISSING_ARGUMENT');
      if (value === undefined) continue;
      const valid = rule.type === 'integer' ? Number.isSafeInteger(value) && value >= (rule.min ?? 0) && value <= (rule.max ?? Number.MAX_SAFE_INTEGER)
        : typeof value === 'string' && value.length <= rule.maxLength && !/[\0\r\n]/.test(value) && (rule.type !== 'enum' || rule.values.includes(value));
      if (!valid) return finish('DENIED', 'INVALID_ARGUMENTS');
      if (typeof value === 'string' && /^[-/]/.test(value) && rule.type !== 'enum') return finish('DENIED', 'DYNAMIC_OPTION_DENIED');
      values[name] = String(value);
    }
    let cwd;
    try {
      if (request.cwd !== undefined && typeof request.cwd !== 'string') return finish('DENIED', 'INVALID_CWD');
      cwd = realpathSync(resolve(root, request.cwd ?? '.'));
      if (!inside(root, cwd) || !statSync(cwd).isDirectory()) return finish('DENIED', 'CWD_OUTSIDE_ROOT');
    } catch { return finish('DENIED', 'INVALID_CWD'); }
    const argv = entry.argv.flatMap((part) => typeof part === 'string' ? [part] : values[part.parameter] === undefined ? []
      : [...(entry.parameters[part.parameter].flag ? [entry.parameters[part.parameter].flag] : []), values[part.parameter]]);
    receipt.argvDigest = sha(JSON.stringify(argv));
    receipt.executable = entry.executable;
    const prior = unsettledExecutions.get(root)?.size ?? 0;
    const approval = Object.freeze({ capabilityId: entry.id, effect: entry.effect, privileged: entry.privileged, cwd, argvDigest: receipt.argvDigest,
      unsettledPriorExecutions: prior });
    if (entry.effect === 'mutation' || entry.privileged) {
      let decision;
      try { decision = typeof authorize === 'function' ? authorize(approval) : undefined; }
      catch { return finish('DENIED', 'HOST_APPROVAL_REQUIRED'); }
      // A blanket approval cannot release an unsettled prior execution: the trusted host must
      // acknowledge it explicitly. Read-only capabilities are not gated.
      if (prior > 0) {
        if (decision !== ACKNOWLEDGE_UNSETTLED_PRIOR_EXECUTION) return finish('DENIED', 'UNSETTLED_PRIOR_EXECUTION');
        unsettledExecutions.delete(root);
        receipt.acknowledgedUnsettledExecutions = prior;
      } else if (decision !== true && decision !== ACKNOWLEDGE_UNSETTLED_PRIOR_EXECUTION) return finish('DENIED', 'HOST_APPROVAL_REQUIRED');
    }
    if (signal?.aborted) return finish('CANCELLED', 'HOST_CANCELLED');
    const env = {};
    for (const key of entry.environmentKeys) {
      const actual = Object.keys(hostEnvironment).find((candidate) => candidate.toLowerCase() === key.toLowerCase());
      if (actual && typeof hostEnvironment[actual] === 'string') env[actual] = hostEnvironment[actual];
    }
    const secrets = Object.entries(hostEnvironment).filter(([key, value]) => SECRET_KEY.test(key) && typeof value === 'string' && value.length >= 4).map(([, value]) => value);
    const redact = (value) => secrets.reduce((text, secret) => text.split(secret).join('[REDACTED]'), value);
    return await new Promise((resolveResult) => {
      let child;
      const unsettledToken = Symbol(entry.id);
      const spawnedAtMs = Date.now();
      // POSIX: a dedicated process group makes the command's descendants addressable as one unit.
      try { child = spawn(entry.executable, argv, { cwd, env, shell: false, windowsHide: true, detached: !IS_WINDOWS, stdio: ['ignore', 'pipe', 'pipe'] }); }
      catch { resolveResult(finish('FAILED', 'SPAWN_FAILED')); return; }
      const stdout = []; const stderr = []; let kept = 0; let forced = null; let settled = false; let exited = false; let exitCode = null;
      const groupAlive = () => {
        if (IS_WINDOWS || !Number.isSafeInteger(child.pid)) return false;
        try { process.kill(-child.pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
      };
      const signalGroup = (name) => {
        if (!Number.isSafeInteger(child.pid)) return;
        try { process.kill(-child.pid, name); } catch { try { child.kill(name); } catch { /* already exited */ } }
      };
      // Termination is requested for the observable owned tree; it never proves that no descendant
      // escaped it (double fork, setsid, or out-of-tree launch), so forced stops stay UNSETTLED.
      const terminate = async () => {
        if (IS_WINDOWS) {
          const tree = await terminateWindowsTree(child.pid, exited, spawnedAtMs, hostEnvironment);
          try { child.kill('SIGKILL'); } catch { /* already exited */ }
          // Descendants holding inherited pipes cannot extend the owned command deadline.
          child.stdout.destroy(); child.stderr.destroy();
          return { scope: 'PROCESS_ANCESTRY', ...tree };
        }
        signalGroup('SIGTERM');
        await delay(100);
        signalGroup('SIGKILL');
        child.stdout.destroy(); child.stderr.destroy();
        const deadline = performance.now() + 500;
        while (groupAlive() && performance.now() < deadline) await delay(20);
        const remaining = groupAlive();
        return { scope: 'PROCESS_GROUP', rootObserved: null, observed: null, terminated: null, remaining: remaining ? null : 0 };
      };
      // Observe-only after a normal exit: Windows breakaway descendants hold no pipe and no group.
      const observe = async () => {
        if (!IS_WINDOWS) {
          const remaining = groupAlive();
          return { scope: 'PROCESS_GROUP', linkable: true, rootObserved: null, observed: null, terminated: null, remaining: remaining ? null : 0 };
        }
        return { scope: 'PROCESS_ANCESTRY', ...await terminateWindowsTree(child.pid, true, spawnedAtMs, hostEnvironment, false) };
      };
      const abort = () => stop('CANCELLED');
      const timer = setTimeout(() => stop('TIMEOUT'), entry.timeoutMs);
      let closing = false;
      function stop(status) {
        if (forced || settled || closing) return;
        forced = status;
        recordUnsettled(root, unsettledToken);
        clearTimeout(timer);
        terminate().catch(() => ({ scope: IS_WINDOWS ? 'PROCESS_ANCESTRY' : 'PROCESS_GROUP', rootObserved: null, observed: null, terminated: null, remaining: null }))
          .then((tree) => done(exitCode, false, tree));
      }
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      const collect = (chunks, key) => (chunk) => {
        receipt[key] += chunk.length;
        const remaining = entry.maxOutputBytes - kept;
        if (remaining > 0) { const part = chunk.subarray(0, remaining); chunks.push(part); kept += part.length; }
        if (receipt.stdoutBytes + receipt.stderrBytes > entry.maxOutputBytes) stop('OUTPUT_LIMIT');
      };
      child.stdout.on('data', collect(stdout, 'stdoutBytes'));
      child.stderr.on('data', collect(stderr, 'stderrBytes'));
      function done(code, spawnError = false, tree = null) {
        if (settled) return;
        settled = true; clearTimeout(timer);
        signal?.removeEventListener('abort', abort); receipt.exitCode = code;
        receipt.truncated = forced === 'OUTPUT_LIMIT'; receipt.terminationGraceMs = forced ? 150 : 0;
        if (forced) {
          child.stdout.destroy(); child.stderr.destroy();
          receipt.settlement = 'UNSETTLED';
          receipt.settlementReason = tree?.remaining === 0 ? 'UNOBSERVABLE_DESCENDANTS_NOT_EXCLUDED' : 'OBSERVED_TREE_NOT_TERMINATED';
          receipt.processTree = Object.freeze({ ...tree });
        } else if (spawnError) {
          receipt.settlement = 'COMPLETED'; receipt.settlementReason = null;
          receipt.processTree = Object.freeze({ scope: 'NOT_STARTED', linkable: null, rootObserved: null, observed: 0, terminated: 0, remaining: 0 });
        } else {
          // Inherited stdio is closed; the observable owned tree was then checked for survivors.
          const verified = tree?.linkable === true && tree.remaining === 0;
          receipt.settlement = verified ? 'COMPLETED' : 'UNSETTLED';
          receipt.settlementReason = verified ? null
            : Number.isSafeInteger(tree?.remaining) && tree.remaining > 0 ? 'OWNED_DESCENDANTS_REMAIN' : 'DESCENDANT_OBSERVATION_UNAVAILABLE';
          receipt.processTree = Object.freeze({ ...tree });
          if (!verified) recordUnsettled(root, unsettledToken);
        }
        resolveResult(finish(forced ?? (code === 0 && !spawnError ? 'SUCCESS' : 'FAILED'), forced ?? (spawnError ? 'SPAWN_FAILED' : code === 0 ? 'COMPLETED' : 'NONZERO_EXIT'),
          forced ? '' : redact(Buffer.concat(stdout).toString('utf8')), forced ? '' : redact(Buffer.concat(stderr).toString('utf8'))));
      }
      child.once('exit', (code) => { exited = true; exitCode = code; });
      child.once('error', () => { if (!forced && !closing) { closing = true; done(null, true); } });
      child.once('close', (code) => {
        if (forced || closing) return;
        closing = true; clearTimeout(timer);
        observe().catch(() => null).then((tree) => done(code, false, tree));
      });
    });
  }
  return Object.freeze({ contract: NATIVE_EXECUTION_CONTRACT, discover, execute, executeComposite });

  function isWatchModeInvocation(entry, args) {
    if (entry && Array.isArray(entry.argv)) {
      for (const part of entry.argv) {
        if (typeof part === 'string' && WATCH_MODE_ARG_RE.test(part.trim())) return true;
      }
    }
    if (args && typeof args === 'object') {
      for (const val of Object.values(args)) {
        if (typeof val === 'string' && WATCH_MODE_ARG_RE.test(val.trim())) return true;
      }
    }
    return false;
  }

  function validateCompositePlan(steps) {
    if (!Array.isArray(steps) || steps.length === 0 || steps.length > 16) {
      return { valid: false, reason: 'INVALID_COMPOSITE_PLAN' };
    }
    const byId = new Map();
    for (const step of steps) {
      if (!plain(step) || typeof step.id !== 'string' || !step.id.trim()) {
        return { valid: false, reason: 'INVALID_STEP_ID' };
      }
      if (byId.has(step.id)) return { valid: false, reason: 'DUPLICATE_STEP_ID', stepId: step.id };
      if (typeof step.capabilityId !== 'string' || !step.capabilityId.trim()) {
        return { valid: false, reason: 'INVALID_CAPABILITY_ID', stepId: step.id };
      }
      if (step.dependsOn !== undefined && (!Array.isArray(step.dependsOn) || step.dependsOn.some((d) => typeof d !== 'string'))) {
        return { valid: false, reason: 'INVALID_DEPENDENCY_REF', stepId: step.id };
      }
      const entry = entries.get(step.capabilityId);
      if (isWatchModeInvocation(entry, step.arguments)) {
        return { valid: false, reason: 'WATCH_MODE_DENIED', stepId: step.id };
      }
      byId.set(step.id, step);
    }
    for (const step of steps) {
      for (const dep of step.dependsOn ?? []) {
        if (!byId.has(dep) || dep === step.id) {
          return { valid: false, reason: 'INVALID_DEPENDENCY_REF', stepId: step.id, dependency: dep };
        }
      }
    }
    // 3-color DFS cycle check
    const color = new Map();
    const visit = (id) => {
      const state = color.get(id) ?? 0;
      if (state === 1) return true;
      if (state === 2) return false;
      color.set(id, 1);
      for (const dep of byId.get(id).dependsOn ?? []) {
        if (visit(dep)) return true;
      }
      color.set(id, 2);
      return false;
    };
    for (const step of steps) {
      if (visit(step.id)) return { valid: false, reason: 'CYCLIC_DEPENDENCY_PLAN', stepId: step.id };
    }
    return { valid: true, byId };
  }

  async function executeComposite(steps, { concurrency = 2, failFast = false, signal } = {}) {
    const started = performance.now();
    const plan = validateCompositePlan(steps);
    if (!plan.valid) {
      return Object.freeze({
        contract: COMPOSITE_EXECUTION_CONTRACT,
        status: 'DENIED',
        reason: plan.reason,
        stepId: plan.stepId ?? null,
        results: Object.freeze([]),
        summary: Object.freeze({ total: Array.isArray(steps) ? steps.length : 0, executed: 0, failed: 0, denied: 0, skipped: 0, cancelled: 0, maxConcurrentObserved: 0 }),
        durationMs: Number((performance.now() - started).toFixed(2)),
      });
    }

    const maxConcurrency = Number.isSafeInteger(concurrency) ? Math.min(Math.max(1, concurrency), 3) : 2;
    const compositeAbort = new AbortController();
    const onOuterAbort = () => compositeAbort.abort();
    if (signal?.aborted) compositeAbort.abort();
    else signal?.addEventListener('abort', onOuterAbort, { once: true });

    const outcomes = new Map();
    const pending = new Set(steps.map((s) => s.id));
    const running = new Map();
    let maxConcurrentObserved = 0;
    let failFastTriggered = false;

    const conflictsWithRunning = (step) => {
      const entry = entries.get(step.capabilityId);
      const isMutating = entry ? (entry.effect === 'mutation' || entry.privileged) : false;
      const scope = typeof step.mutableScope === 'string' ? step.mutableScope : null;
      for (const active of running.values()) {
        if (isMutating && active.isMutating) return true;
        if (scope && active.scope === scope) return true;
      }
      return false;
    };

    const recordSkipped = (step, reason) => {
      pending.delete(step.id);
      outcomes.set(step.id, Object.freeze({
        id: step.id,
        capabilityId: step.capabilityId,
        status: 'SKIPPED',
        reason,
        output: { stdout: '', stderr: '' },
        receipt: Object.freeze({ contract: NATIVE_EXECUTION_CONTRACT, capabilityId: step.capabilityId, status: 'SKIPPED', exitCode: null, durationMs: 0 }),
      }));
    };

    try {
      while (pending.size > 0 || running.size > 0) {
        if (compositeAbort.signal.aborted && !failFastTriggered) {
          for (const id of [...pending]) recordSkipped(plan.byId.get(id), 'HOST_CANCELLED');
          break;
        }
        if (failFastTriggered) {
          for (const id of [...pending]) recordSkipped(plan.byId.get(id), 'SKIPPED_BY_FAIL_FAST');
        }

        // Mark steps whose dependencies failed/skipped/denied
        let markedSkipped = false;
        for (const id of [...pending]) {
          const step = plan.byId.get(id);
          const deps = step.dependsOn ?? [];
          const badDep = deps.find((d) => outcomes.has(d) && outcomes.get(d).status !== 'SUCCESS');
          if (badDep) {
            recordSkipped(step, 'DEPENDENCY_FAILED');
            markedSkipped = true;
          }
        }
        if (markedSkipped) continue;

        // Launch eligible steps up to maxConcurrency
        let launched = false;
        for (const id of [...pending]) {
          if (running.size >= maxConcurrency) break;
          if (failFastTriggered || compositeAbort.signal.aborted) break;
          const step = plan.byId.get(id);
          const deps = step.dependsOn ?? [];
          if (!deps.every((d) => outcomes.get(d)?.status === 'SUCCESS')) continue;
          if (conflictsWithRunning(step)) continue;

          pending.delete(id);
          const entry = entries.get(step.capabilityId);
          const isMutating = entry ? (entry.effect === 'mutation' || entry.privileged) : false;
          const scope = typeof step.mutableScope === 'string' ? step.mutableScope : null;
          const req = {
            capabilityId: step.capabilityId,
            ...(step.arguments !== undefined ? { arguments: step.arguments } : {}),
            ...(step.cwd !== undefined ? { cwd: step.cwd } : {}),
          };
          const promise = execute(req, { signal: compositeAbort.signal }).then((res) => {
            running.delete(id);
            outcomes.set(id, Object.freeze({ id, capabilityId: step.capabilityId, ...res }));
            if (failFast && res.status !== 'SUCCESS') {
              failFastTriggered = true;
              compositeAbort.abort();
            }
          });
          running.set(id, { promise, isMutating, scope });
          maxConcurrentObserved = Math.max(maxConcurrentObserved, running.size);
          launched = true;
        }

        if (running.size > 0) {
          await Promise.race([...running.values()].map((r) => r.promise));
        } else if (!launched && pending.size > 0) {
          for (const id of [...pending]) recordSkipped(plan.byId.get(id), 'UNSCHEDULABLE_PLAN');
        }
      }
    } finally {
      signal?.removeEventListener('abort', onOuterAbort);
    }

    const orderedResults = steps.map((s) => outcomes.get(s.id));
    const summary = {
      total: orderedResults.length,
      executed: orderedResults.filter((r) => r.status === 'SUCCESS').length,
      failed: orderedResults.filter((r) => r.status === 'FAILED' || r.status === 'TIMEOUT' || r.status === 'OUTPUT_LIMIT').length,
      denied: orderedResults.filter((r) => r.status === 'DENIED').length,
      skipped: orderedResults.filter((r) => r.status === 'SKIPPED').length,
      cancelled: orderedResults.filter((r) => r.status === 'CANCELLED').length,
      maxConcurrentObserved,
    };

    const status = summary.executed === summary.total
      ? 'PASSED'
      : summary.denied > 0 && summary.executed === 0
        ? 'DENIED'
        : summary.executed > 0
          ? 'PARTIAL'
          : 'FAILED';

    return Object.freeze({
      contract: COMPOSITE_EXECUTION_CONTRACT,
      status,
      results: Object.freeze(orderedResults),
      summary: Object.freeze(summary),
      durationMs: Number((performance.now() - started).toFixed(2)),
    });
  }
}
