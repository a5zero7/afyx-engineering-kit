/** AFYX usage evidence normalization. No log discovery, background tracker or invented prices. */
import { WorkLedger } from './work-ledger.js';
export const USAGE_CONTRACT = 'afyx-usage/v1';
const COUNTERS = ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'costUsd'];
function fail(code) { const error = new Error(code); error.code = code; throw error; }
function identity(value) { return typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[\x00-\x1f]/.test(value); }

export function normalizeUsageEvent(event = {}) {
  if (!['provider', 'sessionId', 'eventId', 'source'].every((field) => identity(event[field])) || !['delta', 'cumulative'].includes(event.mode)
    || !Number.isSafeInteger(event.timestamp) || event.timestamp < 0
    || (event.model != null && !identity(event.model))
    || (event.projectRoot != null && !identity(event.projectRoot))
    || (event.taskId != null && !identity(event.taskId))) fail('USAGE_INVALID_EVENT');
  const normalized = { contract: USAGE_CONTRACT, provider: event.provider, sessionId: event.sessionId, eventId: event.eventId, source: event.source,
    timestamp: event.timestamp, mode: event.mode, model: typeof event.model === 'string' ? event.model : null,
    projectRoot: typeof event.projectRoot === 'string' ? event.projectRoot : null,
    taskId: typeof event.taskId === 'string' ? event.taskId : null,
    provenance: typeof event.provenance === 'string' ? event.provenance : null };
  for (const field of COUNTERS) {
    const value = event[field] ?? null;
    if (value !== null && (!Number.isFinite(value) || value < 0 || (field !== 'costUsd' && !Number.isSafeInteger(value)))) fail('USAGE_INVALID_COUNT');
    normalized[field] = value;
  }
  if (normalized.inputTokens !== null && normalized.cachedInputTokens !== null && normalized.cachedInputTokens > normalized.inputTokens) fail('USAGE_INVALID_COUNT');
  if (COUNTERS.every((field) => normalized[field] === null)) fail('USAGE_MISSING_DATA');
  normalized.costKind = normalized.costUsd === null ? 'unknown' : 'reported';
  return Object.freeze(normalized);
}

export function createUsageAnalytics({ enabled = true, maxEvents = 10_000, persistenceMode = 'BATCH_MEMORY_ONLY' } = {}) {
  if (!Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > 100_000) fail('USAGE_INVALID_LIMIT');
  const records = new Map();
  const modes = new Map();
  const taskOutcomes = new Map();
  let duplicates = 0, dropped = 0;
  function record(event) {
    if (!enabled) return { status: 'DISABLED' };
    const normalized = normalizeUsageEvent(event);
    const key = JSON.stringify([normalized.projectRoot || '', normalized.provider, normalized.sessionId, normalized.eventId]);
    if (records.has(key)) {
      if (JSON.stringify(records.get(key)) !== JSON.stringify(normalized)) fail('USAGE_EVENT_CONFLICT');
      duplicates++; return { status: 'DUPLICATE', event: normalized };
    }
    const streamKey = JSON.stringify([normalized.projectRoot || '', normalized.provider, normalized.sessionId]);
    const stream = modes.get(streamKey);
    if (stream && stream.mode !== normalized.mode) fail('USAGE_MODE_CONFLICT');
    modes.set(streamKey, { mode: normalized.mode, count: (stream?.count || 0) + 1 });
    records.set(key, normalized);
    while (records.size > maxEvents) {
      const oldestKey = records.keys().next().value, oldest = records.get(oldestKey);
      const oldestStreamKey = JSON.stringify([oldest.projectRoot || '', oldest.provider, oldest.sessionId]);
      const oldestStream = modes.get(oldestStreamKey);
      if (--oldestStream.count === 0) modes.delete(oldestStreamKey);
      records.delete(oldestKey); dropped++;
    }
    return { status: 'RECORDED', event: normalized };
  }
  function summarize({ provider, sessionId, projectRoot } = {}) {
    if (!enabled) return { contract: USAGE_CONTRACT, status: 'DISABLED', persistenceMode, events: 0, totals: Object.fromEntries([...COUNTERS, 'totalTokens'].map((field) => [field, null])) };
    const selected = [...records.values()].filter((event) =>
      (provider === undefined || event.provider === provider)
      && (sessionId === undefined || event.sessionId === sessionId)
      && (projectRoot === undefined || event.projectRoot === projectRoot))
      .sort((a, b) => a.timestamp - b.timestamp || a.eventId.localeCompare(b.eventId));
    const streams = new Map(), anomalies = [];
    for (const event of selected) {
      const key = JSON.stringify([event.projectRoot || '', event.provider, event.sessionId]);
      if (!streams.has(key)) streams.set(key, []);
      streams.get(key).push(event);
    }
    const totals = Object.fromEntries(COUNTERS.map((field) => [field, selected.length ? 0 : null]));
    for (const events of streams.values()) {
      for (const field of COUNTERS) {
        let value = events[0].mode === 'cumulative' ? null : 0;
        let lastSeen = null;
        let known = true;
        for (const event of events) {
          const next = event[field];
          if (event.mode === 'delta') {
            if (next === null) known = false;
            else value += next;
          } else if (next !== null) {
            if (lastSeen !== null && next < lastSeen) { known = false; anomalies.push({ provider: event.provider, sessionId: event.sessionId, eventId: event.eventId, field, code: 'COUNTER_DECREASE' }); }
            lastSeen = next;
            value = next;
          } else value = null;
          if (value !== null && (field === 'costUsd' ? !Number.isFinite(value) : !Number.isSafeInteger(value))) fail('USAGE_TOTAL_OVERFLOW');
        }
        if (!known || value === null) totals[field] = null;
        else if (totals[field] !== null) totals[field] += value;
      }
    }
    totals.totalTokens = totals.inputTokens !== null && totals.outputTokens !== null ? totals.inputTokens + totals.outputTokens : null;
    for (const field of COUNTERS) if (totals[field] !== null && (field === 'costUsd' ? !Number.isFinite(totals[field]) : !Number.isSafeInteger(totals[field]))) fail('USAGE_TOTAL_OVERFLOW');
    if (totals.totalTokens !== null && !Number.isSafeInteger(totals.totalTokens)) fail('USAGE_TOTAL_OVERFLOW');
    return { contract: USAGE_CONTRACT, status: anomalies.length ? 'DEGRADED' : 'OK', persistenceMode, events: selected.length, sessions: streams.size,
      providers: [...new Set(selected.map((event) => event.provider))], models: [...new Set(selected.map((event) => event.model).filter(Boolean))],
      totals, costKind: totals.costUsd === null ? 'unknown' : 'reported', duplicates, droppedEvents: dropped, anomalies,
      sources: [...new Set(selected.map((event) => event.source))] };
  }
  function recordTaskOutcome(task = {}, hostOptions = {}) {
    if (!enabled) return { status: 'DISABLED' };
    if (!identity(task.taskId) || !['COMPLETED', 'FAILED', 'BLOCKED'].includes(task.status)) fail('USAGE_INVALID_TASK');
    if (task.projectRoot != null && !identity(task.projectRoot)) fail('USAGE_INVALID_TASK');
    const attemptCount = task.attemptCount ?? 1;
    const retryCount = task.retryCount ?? Math.max(0, attemptCount - 1);
    const reworkCount = task.reworkCount ?? 0;
    const toolCalls = task.toolCalls ?? null;
    const outputBytes = task.outputBytes ?? null;
    const wallClockMs = task.wallClockMs ?? null;
    for (const n of [attemptCount, retryCount, reworkCount]) {
      if (!Number.isSafeInteger(n) || n < 0) fail('USAGE_INVALID_COUNT');
    }
    for (const n of [toolCalls, outputBytes]) {
      if (n !== null && (!Number.isSafeInteger(n) || n < 0)) fail('USAGE_INVALID_COUNT');
    }
    if (attemptCount < 1 || (wallClockMs !== null && (!Number.isFinite(wallClockMs) || wallClockMs < 0))) fail('USAGE_INVALID_COUNT');
    const inputTokens = task.inputTokens ?? null;
    const outputTokens = task.outputTokens ?? null;
    const cachedInputTokens = task.cachedInputTokens ?? null;
    const costUsd = task.costUsd ?? null;
    for (const tok of [inputTokens, outputTokens, cachedInputTokens]) {
      if (tok !== null && (!Number.isSafeInteger(tok) || tok < 0)) fail('USAGE_INVALID_COUNT');
    }
    if (costUsd !== null && (!Number.isFinite(costUsd) || costUsd < 0)) fail('USAGE_INVALID_COUNT');
    const totalTokens = inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null;

    const hasTrustedVerifier = Boolean(hostOptions && hostOptions.trustedVerifier === true && hostOptions.untrustedCaller !== true);
    const ledgerVerified = Boolean(
      hasTrustedVerifier && task.receipt && task.ledgerRecord
      && WorkLedger.inspectReceipt(task.receipt, task.ledgerRecord, { expectedWorkspaceRoot: task.projectRoot || undefined }).verifiedAcceptance === true
      && (!task.ledgerId || task.ledgerRecord.ledgerId === task.ledgerId),
    );
    const verificationLevel = ledgerVerified
      ? 'VERIFIED'
      : ((task.observed === true || task.provenance === 'observed') ? 'OBSERVED' : 'REPORTED');
    const tokenProvenance = totalTokens === null
      ? 'NOT_MEASURED'
      : (task.observedTokens === true || task.tokenProvenance === 'observed' || verificationLevel === 'VERIFIED' ? 'OBSERVED' : 'REPORTED');

    const entry = Object.freeze({
      taskId: task.taskId,
      projectRoot: typeof task.projectRoot === 'string' ? task.projectRoot : null,
      status: task.status,
      verificationLevel,
      verifiedSuccess: task.status === 'COMPLETED' && verificationLevel === 'VERIFIED',
      attemptCount,
      retryCount,
      reworkCount,
      firstAttemptSuccess: task.status === 'COMPLETED' && attemptCount === 1 && retryCount === 0,
      verifiedFirstAttemptSuccess: task.status === 'COMPLETED' && verificationLevel === 'VERIFIED' && attemptCount === 1 && retryCount === 0,
      wallClockMs,
      toolCalls,
      outputBytes,
      inputTokens,
      outputTokens,
      cachedInputTokens,
      totalTokens,
      costUsd,
      tokenProvenance,
      attributionCoverage: totalTokens !== null ? 'MEASURED' : 'NOT_MEASURED',
    });
    const taskKey = JSON.stringify([entry.projectRoot || '', entry.taskId]);
    if (taskOutcomes.has(taskKey)) {
      const existing = taskOutcomes.get(taskKey);
      if (JSON.stringify(existing) === JSON.stringify(entry)) return { status: 'DUPLICATE', task: existing };
      if (!hostOptions?.allowUpdate) fail('USAGE_TASK_CONFLICT');
    }
    if (taskOutcomes.size >= maxEvents && !taskOutcomes.has(taskKey)) {
      taskOutcomes.delete(taskOutcomes.keys().next().value);
    }
    taskOutcomes.set(taskKey, entry);
    return { status: 'RECORDED', task: entry };
  }
  function summarizeTasks({ projectRoot } = {}) {
    if (!enabled) return { contract: USAGE_CONTRACT, status: 'DISABLED', persistenceMode, tasksTotal: 0 };
    const list = [...taskOutcomes.values()].filter((t) => projectRoot === undefined || t.projectRoot === projectRoot);
    const n = list.length;
    if (n === 0) {
      return {
        contract: USAGE_CONTRACT, status: 'NOT_MEASURED', persistenceMode, tasksTotal: 0,
        completedTasks: 0, verifiedCompletedTasks: 0, failedTasks: 0, blockedTasks: 0,
        completionRate: null, verifiedCompletionRate: null, firstAttemptSuccessRate: null, verifiedFirstAttemptSuccessRate: null,
        totalRetries: 0, totalRework: 0, avgRetriesPerTask: null, avgReworkPerTask: null,
        avgWallClockMs: null, avgToolCallsPerTask: null, totalOutputBytes: null,
        bytesPerCompletedTask: null, tokensPerCompletedTask: null, costPerCompletedTaskUsd: null,
        metricCoverage: {
          wallClockMs: { measured: 0, total: 0 },
          toolCalls: { measured: 0, total: 0 },
          outputBytes: { measured: 0, total: 0 },
          tokens: { measured: 0, total: 0 },
          costUsd: { measured: 0, total: 0 },
        },
        measurementHonesty: 'NOT_MEASURED',
      };
    }
    const completed = list.filter((t) => t.status === 'COMPLETED');
    const verifiedCompleted = completed.filter((t) => t.verifiedSuccess);
    const failed = list.filter((t) => t.status === 'FAILED');
    const blocked = list.filter((t) => t.status === 'BLOCKED');
    const firstAttemptHits = list.filter((t) => t.firstAttemptSuccess).length;
    const verifiedFirstAttemptHits = list.filter((t) => t.verifiedFirstAttemptSuccess).length;
    const totalRetries = list.reduce((a, b) => a + b.retryCount, 0);
    const totalRework = list.reduce((a, b) => a + b.reworkCount, 0);

    const measuredWall = list.filter((t) => t.wallClockMs !== null);
    const measuredTools = list.filter((t) => t.toolCalls !== null);
    const measuredBytes = list.filter((t) => t.outputBytes !== null);
    const measuredTokens = list.filter((t) => t.totalTokens !== null);
    const measuredCost = list.filter((t) => t.costUsd !== null);

    const totalWall = measuredWall.length ? measuredWall.reduce((a, b) => a + b.wallClockMs, 0) : null;
    const totalTools = measuredTools.length ? measuredTools.reduce((a, b) => a + b.toolCalls, 0) : null;
    const totalBytes = measuredBytes.length ? measuredBytes.reduce((a, b) => a + b.outputBytes, 0) : null;

    const allCompletedBytesKnown = completed.length > 0 && completed.every((t) => t.outputBytes !== null);
    const completedBytes = allCompletedBytesKnown ? completed.reduce((a, b) => a + b.outputBytes, 0) : null;
    const allTokensKnown = completed.length > 0 && completed.every((t) => t.totalTokens !== null);
    const allTokensObserved = allTokensKnown && completed.every((t) => t.tokenProvenance === 'OBSERVED');
    const allCostsKnown = completed.length > 0 && completed.every((t) => t.costUsd !== null);
    const completedTokens = allTokensKnown ? completed.reduce((a, b) => a + b.totalTokens, 0) : null;
    const completedCost = allCostsKnown ? completed.reduce((a, b) => a + b.costUsd, 0) : null;
    return {
      contract: USAGE_CONTRACT,
      status: 'OK',
      persistenceMode,
      tasksTotal: n,
      completedTasks: completed.length,
      verifiedCompletedTasks: verifiedCompleted.length,
      failedTasks: failed.length,
      blockedTasks: blocked.length,
      completionRate: +(completed.length / n).toFixed(4),
      verifiedCompletionRate: +(verifiedCompleted.length / n).toFixed(4),
      firstAttemptSuccessRate: +(firstAttemptHits / n).toFixed(4),
      verifiedFirstAttemptSuccessRate: +(verifiedFirstAttemptHits / n).toFixed(4),
      totalRetries,
      totalRework,
      avgRetriesPerTask: +(totalRetries / n).toFixed(4),
      avgReworkPerTask: +(totalRework / n).toFixed(4),
      avgWallClockMs: totalWall !== null ? +(totalWall / measuredWall.length).toFixed(2) : null,
      avgToolCallsPerTask: totalTools !== null ? +(totalTools / measuredTools.length).toFixed(2) : null,
      totalOutputBytes: totalBytes,
      bytesPerCompletedTask: completedBytes !== null ? Math.round(completedBytes / completed.length) : null,
      tokensPerCompletedTask: completedTokens !== null ? Math.round(completedTokens / completed.length) : null,
      costPerCompletedTaskUsd: completedCost !== null ? +(completedCost / completed.length).toFixed(6) : null,
      metricCoverage: {
        wallClockMs: { measured: measuredWall.length, total: n },
        toolCalls: { measured: measuredTools.length, total: n },
        outputBytes: { measured: measuredBytes.length, total: n },
        tokens: { measured: measuredTokens.length, total: n },
        costUsd: { measured: measuredCost.length, total: n },
      },
      measurementHonesty: allTokensObserved ? 'OBSERVED_TOKENS' : (allTokensKnown ? 'REPORTED_TOKENS' : 'PARTIAL_OR_NOT_MEASURED'),
    };
  }
  return Object.freeze({ record, summarize, recordTaskOutcome, summarizeTasks, clear: () => { records.clear(); modes.clear(); taskOutcomes.clear(); duplicates = 0; dropped = 0; } });
}
