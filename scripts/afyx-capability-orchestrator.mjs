/**
 * Native selective capability orchestration for all Afyx-owned components.
 *
 * The orchestrator is deliberately host-neutral. Hosts provide observed component
 * state and small in-process adapters; this module discovers, selects, and invokes
 * only the capabilities justified by the task. No component is mandatory.
 *
 * Conforms to AfyxUniversalInterop/v1:
 * - Standalone by design: every component functions with all optional peers absent
 * - Universal bidirectional interoperability: any installed, healthy, compatible,
 *   and authorized component can participate in task-aware capability exchange
 * - Default-enabled discovery: installed components are available for interoperability
 *   by default without requiring manual pair configuration, while honoring explicit OFF
 * - Dynamic extensibility: synthetic and future components are discovered and routed
 *   without source-level hard-coded allowlist changes
 * - Single domain authority: exactly one authoritative owner per domain
 * - Strict gating: Forge Core remains assistive; autonomous execution is blocked until A8
 * - Budget enforcement: bounded execution time, hops, tool calls, and context bytes
 */

import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

function importContextModule(fileName) {
  const installedUrl = new URL(`./afyx-context/src/${fileName}`, import.meta.url);
  if (existsSync(fileURLToPath(installedUrl))) return import(installedUrl.href);
  return import(`../afyx-context/src/${fileName}`);
}

const NON_BATCHABLE_CAPABILITIES = new Set([
  'afyx-work-ledger',
  'afyx-engineering-memory',
  'afyx-native-execution',
  'afyx-usage-intelligence',
  'codex-usage-tracking',
]);

import {
  PRODUCT_INVENTORY,
} from './afyx-modular-integration.mjs';
import {
  ACCEPTED_PROVIDERS,
  DOMAIN_AUTHORITY_MATRIX,
  PROVIDER_CAPABILITY_SUPPORT,
  resolveModularRuntimeActivation,
} from './afyx-modular-runtime.mjs';
import {
  createEvidenceEnvelope,
  createSharedEvidencePipeline,
  AFYX_EVIDENCE_ENVELOPE_CONTRACT,
} from './afyx-evidence-envelope.mjs';
import {
  UNIVERSAL_CAPABILITIES,
} from './afyx-tool-family-routing.mjs';

export {
  createEvidenceEnvelope,
  createSharedEvidencePipeline,
  AFYX_EVIDENCE_ENVELOPE_CONTRACT,
  UNIVERSAL_CAPABILITIES,
};

export const UNIVERSAL_CAPABILITY_HOSTS = Object.freeze({
  'afyx-work-ledger': 'afyx-context',
  'afyx-migration-planner': 'afyx-forge',
  'afyx-impact-simulator': 'afyx-context',
  'afyx-db-inspector': 'afyx-context',
  'afyx-api-contract-validator': 'afyx-forge',
  'afyx-env-preflight': 'afyx-context',
  'afyx-cli-compactor': 'afyx-context',
  'afyx-massive-context': 'afyx-context',
  'afyx-engineering-memory': 'afyx-context',
});

export const AFYX_UNIVERSAL_INTEROP_CONTRACT = 'AfyxUniversalInterop/v1';
export const AFYX_CAPABILITY_REQUEST_CONTRACT = 'AfyxCapabilityRequest/v1';
export const AFYX_CAPABILITY_RESULT_CONTRACT = 'AfyxCapabilityResult/v1';

/** The six primary engineering components with canonical afyx-* identities and backward-compatibility aliases. */
export const PRIMARY_COMPONENT_IDS = Object.freeze([
  'afyx-efficient-coding',
  'afyx-odoo-engineering',
  'afyx-engineering-expert',
  'afyx-graph',
  'afyx-context',
  'afyx-forge',
  'efficient-coding',
  'odoo-engineering',
]);

/** The canonical registered components in the Engineering Kit with backward-compatibility aliases. */
export const SEVEN_REGISTERED_COMPONENT_IDS = Object.freeze([
  'afyx-efficient-coding',
  'afyx-odoo-engineering',
  'afyx-engineering-expert',
  'afyx-graph',
  'afyx-context',
  'afyx-forge',
  'afyx-usage-intelligence',
  'efficient-coding',
  'odoo-engineering',
  'codex-usage-tracking',
]);

export const DEFAULT_BUDGET_LIMITS = Object.freeze({
  maxToolCalls: 4,
  maxContextBytes: 65_536,
  maxExecutionMs: 5_000,
  maxCapabilities: 3, // 1 primary domain + 2 supporting modules
  maxHops: 2,
});

const AUTONOMOUS_FORGE_INTENTS = new Set([
  'autonomous-forge',
  'forge-campaign',
  'formal-forge-evaluation',
  'production-forge-execution',
]);
const FOLLOW_UP_JUSTIFICATION = Symbol('host-adapter-justification');

/** In-memory dynamic component registry for universal extensibility. */
const DYNAMIC_COMPONENT_REGISTRY = new Map(Object.entries(PRODUCT_INVENTORY));

/** Register a dynamic or synthetic future Afyx-owned component. */
export function registerAfyxComponent(componentDef) {
  if (!componentDef || typeof componentDef.id !== 'string') {
    throw new Error('Component definition must include a valid id string');
  }
  const definition = Object.freeze({
    id: componentDef.id,
    canonicalName: componentDef.canonicalName ?? componentDef.id,
    type: componentDef.type ?? 'runtime',
    primaryCapability: componentDef.primaryCapability ?? `${componentDef.id}-capability`,
    domainAuthority: componentDef.domainAuthority ?? `${componentDef.id} authoritative domain`,
    ownershipClass: componentDef.ownershipClass ?? 'AFYX',
    maturity: componentDef.maturity ?? 'SOURCE_READY',
    productionReady: false,
    activationMode: componentDef.activationMode ?? 'ON_DEMAND',
    cooperatingComponents: Object.freeze(componentDef.cooperatingComponents ?? []),
    providers: componentDef.providers ?? null,
  });
  DYNAMIC_COMPONENT_REGISTRY.set(componentDef.id, definition);
  return definition;
}

/** Unregister a dynamically added component (primary 7 cannot be removed). */
export function unregisterAfyxComponent(componentId) {
  if (!SEVEN_REGISTERED_COMPONENT_IDS.includes(componentId)) {
    DYNAMIC_COMPONENT_REGISTRY.delete(componentId);
  }
}

/** Retrieve definition of any registered component. */
export function getRegisteredComponent(componentId) {
  return DYNAMIC_COMPONENT_REGISTRY.get(componentId);
}

/** Retrieve all registered component identifiers. */
export function getRegisteredComponentIds() {
  return [...DYNAMIC_COMPONENT_REGISTRY.keys()];
}

function boundedInteger(value, fallback, minimum = 0) {
  return Number.isSafeInteger(value) && value >= minimum ? value : fallback;
}

function normalizeBudgets(requested = {}) {
  return Object.freeze({
    maxToolCalls: boundedInteger(requested.maxToolCalls, DEFAULT_BUDGET_LIMITS.maxToolCalls),
    maxContextBytes: boundedInteger(requested.maxContextBytes, DEFAULT_BUDGET_LIMITS.maxContextBytes),
    maxExecutionMs: boundedInteger(requested.maxExecutionMs, DEFAULT_BUDGET_LIMITS.maxExecutionMs, 1),
    maxCapabilities: boundedInteger(requested.maxCapabilities, DEFAULT_BUDGET_LIMITS.maxCapabilities),
    maxHops: boundedInteger(requested.maxHops, DEFAULT_BUDGET_LIMITS.maxHops),
  });
}

const ALIAS_MAP = Object.freeze({
  'efficient-coding': 'afyx-efficient-coding',
  'odoo-engineering': 'afyx-odoo-engineering',
  'codex-usage-tracking': 'afyx-usage-intelligence',
  'afyx-efficient-coding': 'efficient-coding',
  'afyx-odoo-engineering': 'odoo-engineering',
  'afyx-usage-intelligence': 'codex-usage-tracking',
});

function isSameComponent(id1, id2) {
  if (id1 === id2) return true;
  if (!id1 || !id2) return false;
  return ALIAS_MAP[id1] === id2 || ALIAS_MAP[id2] === id1;
}

function pickCandidate(canonicalId, aliasId, discovery, modularRuntimePlan) {
  const canonicalAvail = discovery?.capabilities?.[canonicalId]?.available === true;
  const aliasAvail = discovery?.capabilities?.[aliasId]?.available === true;
  if (canonicalAvail && !aliasAvail) return canonicalId;
  if (aliasAvail && !canonicalAvail) return aliasId;
  const canonicalInstalled = discovery?.capabilities?.[canonicalId]?.installed === true;
  const aliasInstalled = discovery?.capabilities?.[aliasId]?.installed === true;
  if (aliasInstalled && !canonicalInstalled) return aliasId;
  if (canonicalInstalled && !aliasInstalled) return canonicalId;
  if (modularRuntimePlan?.plannedComponents?.includes(aliasId)) return aliasId;
  if (modularRuntimePlan?.plannedComponents?.includes(canonicalId)) return canonicalId;
  if (aliasInstalled) return aliasId;
  return canonicalId;
}

function providerAllows(componentId, capability, provider, providerPermissions, metadata) {
  if (providerPermissions?.[componentId] === false || providerPermissions?.[capability] === false) {
    return false;
  }
  if (provider === null) return componentId !== 'afyx-credential-broker';
  const providerMeta = PROVIDER_CAPABILITY_SUPPORT[provider];
  if (!providerMeta) return false;
  const declaredProviders = metadata?.providers;
  if (declaredProviders && !declaredProviders.includes(provider)) return false;
  if (componentId === 'codex-usage-tracking' && provider !== 'codex') return false;
  if (componentId === 'afyx-forge') {
    return providerPermissions?.[componentId] === true;
  }
  if (providerMeta.supportedCapabilities.includes(capability) ||
      (capability === 'universal-usage-telemetry' && providerMeta.supportedCapabilities.includes('codex-usage-telemetry'))) {
    return true;
  }
  // Dynamic synthetic component allowed on known provider if not explicitly forbidden
  if (!SEVEN_REGISTERED_COMPONENT_IDS.includes(componentId) && providerPermissions?.[componentId] !== false) {
    return true;
  }
  return false;
}

/**
 * Normalize caller-observed component state into a deterministic availability set.
 *
 * Implements default-enabled interoperability: installed components are enabled
 * by default for interop discovery unless explicitly disabled by user/environment.
 * Health, compatibility, positive source identity, and authorization remain mandatory.
 */
export function discoverAfyxCapabilities({
  componentStates = {},
  provider = null,
  providerPermissions = {},
  environment = process.env,
  customComponents = [],
} = {}) {
  const normalizedProvider = typeof provider === 'string' ? provider.toLowerCase() : null;
  const providerKnown = normalizedProvider === null || ACCEPTED_PROVIDERS.includes(normalizedProvider);
  const contextEnvironmentOff = String(environment?.AFYX_CONTEXT_OPT_IN ?? '').trim() === '0';
  const forgeEnvironmentOff = String(environment?.AFYX_FORGE_OPT_IN ?? '').trim() === '0';
  const graphEnvironmentOff = String(environment?.AFYX_GRAPH_OPT_IN ?? '').trim() === '0';
  const capabilities = {};

  const localRegistry = new Map(DYNAMIC_COMPONENT_REGISTRY);
  for (const item of Array.isArray(customComponents) ? customComponents : []) {
    if (item?.id && typeof item.id === 'string') localRegistry.set(item.id, Object.freeze({ ...item }));
  }

  // Universal discovery over all registered and caller-declared components
  const allComponentIds = new Set([
    ...localRegistry.keys(),
    ...Object.keys(componentStates),
  ]);

  for (const componentId of allComponentIds) {
    const observed = componentStates[componentId] ?? {};
    const metadata = localRegistry.get(componentId) ?? {
      id: componentId,
      canonicalName: observed.canonicalName ?? componentId,
      type: observed.type ?? 'runtime',
      primaryCapability: observed.capability ?? `${componentId}-capability`,
      domainAuthority: observed.domainAuthority ?? `${componentId} authoritative domain`,
      ownershipClass: observed.ownershipClass ?? 'AFYX',
    };
    const capability = metadata.primaryCapability;
    const explicitOff = observed.enabled === false ||
      (componentId === 'afyx-context' && contextEnvironmentOff) ||
      (componentId === 'afyx-forge' && forgeEnvironmentOff) ||
      (componentId === 'afyx-graph' && graphEnvironmentOff);
    const providerAuthorized = providerKnown && providerAllows(
      componentId,
      capability,
      normalizedProvider,
      providerPermissions,
      metadata,
    );
    const installed = observed.installed === true;
    // Default-enabled for interoperability if installed, unless explicitly disabled
    const enabled = installed && !explicitOff;
    const healthy = observed.healthy === true;
    const compatible = observed.compatible === true;
    const authorized = observed.authorized === true && providerAuthorized;
    const sourceIdentity = typeof observed.sourceIdentity === 'string' && observed.sourceIdentity.length > 0
      ? observed.sourceIdentity
      : null;
    const graphIndexUsable = componentId !== 'afyx-graph' ||
      (observed.indexReady === true && observed.indexFresh === true);
    const available = installed && enabled && healthy && compatible && authorized &&
      sourceIdentity !== null && graphIndexUsable;

    let reason = 'AVAILABLE';
    if (!providerKnown) reason = 'UNKNOWN_PROVIDER';
    else if (!installed) reason = 'NOT_INSTALLED';
    else if (explicitOff) reason = 'EXPLICITLY_DISABLED';
    else if (!enabled) reason = 'ENABLED_STATE_UNVERIFIED';
    else if (!healthy) reason = 'UNHEALTHY_OR_UNVERIFIED';
    else if (!compatible) reason = 'INCOMPATIBLE_OR_UNVERIFIED';
    else if (!authorized) reason = 'UNAUTHORIZED_OR_UNVERIFIED';
    else if (sourceIdentity === null) reason = 'SOURCE_IDENTITY_UNVERIFIED';
    else if (!graphIndexUsable) reason = 'GRAPH_INDEX_NOT_READY_OR_FRESH';

    capabilities[componentId] = Object.freeze({
      componentId,
      capability,
      installed,
      enabled,
      healthy,
      compatible,
      authorized,
      available,
      reason,
      sourceIdentity,
      observationSource: observed.observationSource ?? 'CALLER_DECLARED',
    });
  }

  return Object.freeze({
    contract: AFYX_UNIVERSAL_INTEROP_CONTRACT,
    provider: normalizedProvider,
    providerKnown,
    capabilities: Object.freeze(capabilities),
  });
}

export function resolveAssuranceLevel(task = {}, classification = {}) {
  const requested = typeof task?.assuranceLevel === 'string' ? task.assuranceLevel.toUpperCase() : null;
  if (requested && ['L0', 'L1', 'L2', 'L3', 'L4'].includes(requested)) {
    if (requested === 'L0' && classification.riskLevel === 'HIGH') return 'L3';
    return requested;
  }
  if (classification.directSource) return 'L0';
  if (task?.comprehensiveAudit === true) return 'L4';
  if (task?.verifyFindings === true || (classification.riskLevel === 'HIGH' && classification.securityAudit)) return 'L3';
  if (classification.securityAudit || classification.relational || classification.odoo || classification.architecture || classification.uiWiring || classification.riskLevel === 'MEDIUM') {
    return 'L2';
  }
  return 'L1';
}

/**
 * UI assurance runs only for a UI task that names its files. `uiAssurance: false`, `payload.enabled: false`
 * and AFYX_UI_ASSURANCE=0 turn it off before anything is loaded.
 */
function uiAssuranceScope(task) {
  const payload = task.payload !== null && typeof task.payload === 'object' ? task.payload : {};
  if (task.uiAssurance === false || payload.enabled === false || /^(?:0|off|false)$/i.test(process.env.AFYX_UI_ASSURANCE ?? '')) return false;
  const listed = payload.paths ?? payload.files;
  const paths = Array.isArray(listed) ? listed.map((entry) => entry?.path ?? entry) : [task.filePath];
  return paths.some((path) => typeof path === 'string' && /\.(?:html?|[jt]sx?|[cm]js|mts|s?css|xml|vue|svelte|astro|less|sass)$/i.test(path));
}

/** Cheap deterministic task classification. */
export function classifyTaskIntent(task = {}, hostMetadata = {}) {
  // Host observations are routing hints, never authorization grants. Task JSON
  // cannot supply the in-process hostMetadata or a schema loader.
  const domain = String(task.domain ?? hostMetadata.domain ?? '').toLowerCase();
  const knownDomains = new Set(['odoo', 'github', 'documentation', 'local-cli', 'engineering', 'security', 'ui']);
  const unknownDomain = Boolean(domain && !knownDomains.has(domain));
  const hostFile = hostMetadata.file;
  const framework = task.project?.framework ?? task.framework ?? hostMetadata.project?.framework ?? hostFile?.framework;
  const intentText = `${task.intent ?? ''} ${task.operation ?? ''}`.toLowerCase();
  const requestedType = String(task.taskType ?? 'generic').toLowerCase();
  // A caller that asks for Context by its own name means the same request.
  const taskType = ['context', 'context-optimization'].includes(requestedType) ? 'large-context' : requestedType;
  const textualDomains = [/\bodoo\b/, /\bgithub\b/, /\bdocumentation\b/].filter((pattern) => pattern.test(intentText));
  const specifiedType = taskType !== 'generic' && taskType !== 'unknown';
  const ambiguousDomain = !domain && !specifiedType && (textualDomains.length > 1 ||
    (Array.isArray(hostMetadata.domains) && new Set(hostMetadata.domains).size > 1));
  const fastPathPatterns = [
    /\b(?:simple\s+edit|straightforward\s+edit|single\s+file\s+edit)\b/i,
    /\b(?:edit\s+sederhana|ubah\s+file\s+diketahui|perbaikan\s+kecil|format\s+kode)\b/i,
    /\b(?:simple\s+formatting|code\s+format|reformat|prettier|lint\s+fix)\b/i,
    /\b(?:config\s+lookup|configuration\s+lookup|read\s+config|inspect\s+setting)\b/i,
    /\b(?:trivial\s+code\s+explanation|explain\s+this\s+function|what\s+does\s+this\s+do)\b/i,
    /\b(?:small\s+deterministic\s+refactor|local\s+refactor|rename\s+local\s+var)\b/i,
  ];
  const isFastPath = fastPathPatterns.some((pattern) => pattern.test(intentText)) ||
    ['simple-edit', 'localized-edit', 'formatting', 'config-lookup', 'explanation', 'trivial-refactor'].includes(taskType);
  const directSourceCandidate = task.exactKnownSource === true || task.knownFile === true || task.localizedDeterministic === true || isFastPath ||
    ['known-file', 'string-replacement', 'exact-source'].includes(taskType) ||
    /\b(exact source|known file|string replacement)\b/.test(intentText);
  const specializedType = ['github-operation', 'documentation-search', 'documentation-research', 'multi-agent-workflow', 'workflow-execution', 'cli-automation', 'composite-checks'].includes(taskType);
  const odoo = (!domain || domain === 'odoo') && !ambiguousDomain && (domain === 'odoo' || !specializedType && (framework === 'odoo' ||
    task.project?.isOdoo === true || task.explicitOdooEvidence === true || taskType.startsWith('odoo-') || /\bodoo\b/.test(intentText)));
  const graphRelationshipTask = ['callers', 'caller-analysis', 'impact', 'symbol-impact'].includes(taskType);
  const relational = graphRelationshipTask || task.needsRelationalEvidence === true ||
    ['impact-analysis', 'cross-asset', 'relationship-analysis', 'cross-module-refactor'].includes(taskType) ||
    /\b(dependency|relationship|blast radius|call graph|impact analysis|cross-module|refaktor|lintas modul|ketergantungan|dampak perubahan|pemanggil)\b/.test(intentText);
  const dbInspection = taskType === 'db-inspection' || task.needsDbInspection === true ||
    task.capability === 'afyx-db-inspector' || /\b(sqlite|database inspection|inspect database|schema inspection|inspeksi database|skema database)\b/i.test(intentText);
  const cliCompaction = taskType === 'cli-compaction' || task.needsCliCompaction === true ||
    task.capability === 'afyx-cli-compactor' || /\b(compact cli|cli compaction|compress output|terminal compaction)\b/i.test(intentText);
  const massiveContext = ['massive-context', 'composite-search', 'source-outline', 'workspace-snapshot'].includes(taskType) || task.needsMassiveContext === true ||
    task.capability === 'afyx-massive-context' || /\b(massive context|large file navigation|slice extraction)\b/i.test(intentText);
  const contractValidation = taskType === 'contract-validation' || task.needsContractValidation === true ||
    task.capability === 'afyx-api-contract-validator' || /\b(api contract|contract validation|openapi validation|graphql schema)\b/i.test(intentText);
  const migrationPlanning = taskType === 'migration-planning' || task.needsMigrationPlanning === true ||
    task.capability === 'afyx-migration-planner' || /\b(migration plan|migration planning|rollback plan)\b/i.test(intentText);
  const workLedger = taskType === 'work-ledger' || task.needsWorkLedger === true ||
    task.capability === 'afyx-work-ledger' || /\b(work ledger|task ledger|execution receipt)\b/i.test(intentText);
  const impactSimulation = taskType === 'impact-simulation' || task.needsImpactSimulation === true ||
    task.capability === 'afyx-impact-simulator' || /\b(impact simulation|simulate impact|blast radius simulation)\b/i.test(intentText);
  const envPreflight = taskType === 'env-preflight' || task.needsEnvPreflight === true ||
    task.capability === 'afyx-env-preflight' || /\b(env preflight|environment preflight|prerequisite check)\b/i.test(intentText);
  const engineeringMemory = taskType === 'engineering-memory' || task.needsEngineeringMemory === true ||
    task.capability === 'afyx-engineering-memory' || /\b(engineering memory|project memory|recall decision|memori proyek)\b/i.test(intentText);

  const hasUniversalContext = dbInspection || cliCompaction || massiveContext || workLedger || impactSimulation || envPreflight || engineeringMemory;
  const hasUniversalForge = contractValidation || migrationPlanning;

  const peerImpact = graphRelationshipTask && Array.isArray(task.payload?.peerProjectPaths);
  const contextOptimization = peerImpact || task.needsContextOptimization === true ||
    taskType === 'large-context' || hasUniversalContext;
  const architecture = ['architecture', 'multi-disciplinary', 'system-design', 'general-engineering', 'skill-discovery', 'skill-refinement', 'skill-composition'].includes(taskType);
  const forgeAdvice = (task.forgeAdvice === true || ['forge-advice', 'workflow-execution', 'multi-agent-workflow'].includes(taskType) || hasUniversalForge);
  const forgeAutonomous = task.autonomousExecution === true || AUTONOMOUS_FORGE_INTENTS.has(taskType);
  const telemetry = task.needsTelemetry === true || task.telemetry === true || task.trackUsage === true ||
    taskType === 'usage-telemetry' || taskType === 'telemetry' ||
    /\b(telemetry|usage tracking|usage report)\b/.test(intentText);
  const documentation = ['documentation-search', 'documentation-research'].includes(taskType) || domain === 'documentation';
  const usageAnalytics = taskType === 'usage-analytics';
  const github = !['cli-automation', 'composite-checks'].includes(taskType) && (taskType === 'github-operation' || domain === 'github');
  const nativeExecution = ['cli-automation', 'composite-checks'].includes(taskType) || domain === 'local-cli';
  const securityAudit = taskType === 'security-audit' || task.needsSecurityAudit === true ||
    /\b(security\s+audit|vulnerability\s+scan|audit\s+keamanan|celah\s+keamanan)\b/i.test(intentText);
  const highRiskIntent = securityAudit || migrationPlanning || dbInspection ||
    String(task.risk ?? '').toLowerCase() === 'high' ||
    /\b(authentication|authorization|credential|secret|encryption|sql\s+injection|otorisasi|kredensial|enkripsi)\b/i.test(intentText);
  const riskLevel = highRiskIntent ? 'HIGH' : (relational || architecture || contractValidation || forgeAdvice ? 'MEDIUM' : 'LOW');
  const manualSelection = Array.isArray(task.manualSelection) ? task.manualSelection.filter((id) => typeof id === 'string').slice(0, 4) : [];
  const frontendFile = /\.(?:css|scss|html|jsx|tsx|vue|svelte)$/i.test(
    String(task.filePath ?? hostFile?.path ?? '')
  );
  const ui = domain === 'ui' || taskType === 'ui-review' ||
    (!domain && !specifiedType && frontendFile && /\b(?:accessibility|responsive|frontend|design system|ui|ux|layout|antarmuka|tampilan|aksesibilitas|responsif|tata letak)\b/.test(intentText));
  const uiAssurance = ui && !securityAudit && uiAssuranceScope(task);
  const customCapability = task.needsCustomCapability ?? task.customCapability ?? null;
  const customComponentId = task.customComponentId ?? null;
  const explicitSharedNeed = task.needsRelationalEvidence === true || task.needsContextOptimization === true || hasUniversalContext;
  const explicitCapabilityType = ui || graphRelationshipTask || taskType.startsWith('odoo-') || specializedType || securityAudit || architecture ||
    ['large-context', 'usage-telemetry', 'usage-analytics', 'impact-analysis', 'cross-asset', 'relationship-analysis', 'db-inspection', 'cli-compaction', 'massive-context', 'composite-search', 'source-outline', 'workspace-snapshot', 'composite-checks', 'contract-validation', 'migration-planning', 'work-ledger', 'impact-simulation', 'env-preflight'].includes(taskType);
  const explicitTelemetry = task.needsTelemetry === true || task.telemetry === true || task.trackUsage === true;
  // Risk and required evidence override triviality when necessary.
  const directSource = directSourceCandidate && riskLevel !== 'HIGH' && !relational && !securityAudit && !ui && !explicitSharedNeed && !explicitCapabilityType && !manualSelection.length &&
    !forgeAdvice && !forgeAutonomous && !explicitTelemetry && !customCapability && !customComponentId && !hasUniversalContext && !hasUniversalForge;
  const executionDepth = directSource ? 'DIRECT' : ((riskLevel === 'HIGH' || architecture || (relational && contextOptimization) || forgeAdvice) ? 'DEEP' : 'FOCUSED');
  const assuranceLevel = resolveAssuranceLevel(task, {
    directSource,
    riskLevel,
    securityAudit,
    relational,
    odoo,
    architecture,
    uiWiring: uiAssurance && Boolean(task.payload?.baseline ?? task.payload?.baselineRef),
  });

  return Object.freeze({
    directSource,
    executionDepth,
    assuranceLevel,
    riskLevel,
    dbInspection,
    odoo,
    relational,
    peerImpact,
    contextOptimization,
    architecture,
    forgeAdvice,
    forgeAutonomous,
    telemetry,
    customCapability,
    customComponentId, documentation, usageAnalytics, github, nativeExecution, securityAudit, manualSelection,
    unknownDomain, ambiguousDomain, ui, ...(uiAssurance ? { uiAssurance } : {}),
  });
}

function dedupeKey(request) {
  return [
    request.taskId,
    request.sourceRevision ?? '',
    request.capability,
    request.evidenceScope ?? '',
  ].join('|');
}

function makeRequest({ task, componentId, discovery, budgets, reason, hopCount = 0 }) {
  const discovered = discovery.capabilities[componentId];
  const targetCap = (task.capability && UNIVERSAL_CAPABILITIES.includes(task.capability) && UNIVERSAL_CAPABILITY_HOSTS[task.capability] === componentId)
    ? task.capability
    : (discovered?.capability ?? `${componentId}-capability`);
  return Object.freeze({
    contract: AFYX_CAPABILITY_REQUEST_CONTRACT,
    taskId: task.id ?? 'anonymous-task',
    taskType: task.taskType ?? null,
    intent: task.intent ?? task.taskType ?? 'generic',
    capability: targetCap,
    targetComponentId: componentId,
    callerComponentId: 'afyx-native-orchestrator',
    candidateProviders: Object.freeze(discovery.provider ? [discovery.provider] : []),
    workspaceIdentity: task.workspaceIdentity ?? null,
    sourceRevision: task.sourceRevision ?? null,
    evidenceScope: task.evidenceScope ?? task.workspaceIdentity ?? 'task',
    permissions: Object.freeze({ authorized: discovered?.authorized ?? false }),
    budgetLimits: budgets,
    hopCount,
    invocationReason: reason,
    sourceIdentity: discovered?.sourceIdentity ?? null,
    // Structured task data is not host configuration or an authorization grant.
    payload: task.payload !== null && typeof task.payload === 'object' ? task.payload
      : typeof task.payload === 'string' ? task.payload : (typeof task.text === 'string' ? task.text : (typeof task.input === 'string' ? task.input : null)),
    classification: typeof task.classification === 'string' ? task.classification : null,
  });
}

function selectionCandidates(task, classification, modularRuntimePlan, discovery) {
  if (classification.directSource) return [];
  const exclusiveDomain = classification.odoo || classification.forgeAdvice || classification.documentation || classification.usageAnalytics || classification.github || classification.nativeExecution || classification.securityAudit || classification.unknownDomain || classification.ambiguousDomain;
  const selectedByPlanner = new Set(exclusiveDomain ? [] : modularRuntimePlan.plannedComponents);
  if (classification.documentation || classification.usageAnalytics) selectedByPlanner.add('afyx-context');
  if (classification.github) selectedByPlanner.add('afyx-native-github');
  if (classification.nativeExecution) selectedByPlanner.add('afyx-native-execution');
  if (classification.securityAudit) selectedByPlanner.add('afyx-security-auditor');
  for (const id of classification.manualSelection) selectedByPlanner.add(id);

  // 1. Primary Domain Selection (Max 1 Primary Domain)
  if (classification.odoo) {
    selectedByPlanner.add(pickCandidate('afyx-odoo-engineering', 'odoo-engineering', discovery, modularRuntimePlan));
  } else if (classification.architecture) {
    selectedByPlanner.add('afyx-engineering-expert');
  } else if (!exclusiveDomain) {
    const codingCandidate = pickCandidate('afyx-efficient-coding', 'efficient-coding', discovery, modularRuntimePlan);
    const codingInstalled = discovery?.capabilities?.[codingCandidate]?.installed === true;
    const isCodingTask = task.taskType === 'implementation' ||
      modularRuntimePlan.plannedComponents.includes(codingCandidate) ||
      modularRuntimePlan.plannedComponents.includes('efficient-coding') ||
      modularRuntimePlan.plannedComponents.includes('afyx-efficient-coding');
    if (isCodingTask && codingInstalled) {
      selectedByPlanner.add(codingCandidate);
    }
  }

  // 2. Supporting Modules (Max 2 Supporting Modules, ranked by availability & relevance)
  const supportingScored = [];
  if (classification.relational && (!exclusiveDomain || classification.peerImpact || task.needsRelationalEvidence === true)) {
    const avail = discovery?.capabilities?.['afyx-graph']?.available ? 100 : 0;
    supportingScored.push({ id: 'afyx-graph', score: avail + (classification.peerImpact ? 30 : 20) });
  }
  if (classification.forgeAdvice && !classification.forgeAutonomous) {
    const avail = discovery?.capabilities?.['afyx-forge']?.available ? 100 : 0;
    supportingScored.push({ id: 'afyx-forge', score: avail + (classification.riskLevel === 'HIGH' ? 25 : 10) });
  }
  if (classification.contextOptimization) {
    const avail = discovery?.capabilities?.['afyx-context']?.available ? 100 : 0;
    supportingScored.push({ id: 'afyx-context', score: avail + (task.capability ? 28 : 15) });
  }
  supportingScored.sort((a, b) => b.score - a.score);

  // Bounded supporting budget: at most 2 supporting modules per turn. In a cross-repository
  // impact request Context is never scheduled up front: it only follows an executed Graph
  // result. It stays selected, so its absence is still reported, but takes no planning slot.
  const deferred = classification.peerImpact ? supportingScored.filter((item) => item.id === 'afyx-context') : [];
  const ranked = supportingScored.filter((item) => !deferred.includes(item));
  for (const supp of [...ranked.slice(0, 2), ...deferred]) {
    selectedByPlanner.add(supp.id);
  }

  // 3. Passive Telemetry (Infrastructure, not counted against active reasoning budget)
  if (classification.telemetry) {
    selectedByPlanner.add(pickCandidate('afyx-usage-intelligence', 'codex-usage-tracking', discovery, modularRuntimePlan));
  }
  if (classification.ui) selectedByPlanner.add('afyx-ui-architect');
  if (classification.uiAssurance) selectedByPlanner.add('afyx-security-auditor');
  if (classification.customComponentId) {
    selectedByPlanner.add(classification.customComponentId);
  }
  if (classification.customCapability && discovery?.capabilities) {
    for (const [id, comp] of Object.entries(discovery.capabilities)) {
      if (comp.capability === classification.customCapability) {
        selectedByPlanner.add(id);
      }
    }
  }

  const preferredOrder = [
    ...(classification.documentation || classification.usageAnalytics ? ['afyx-context'] : []),
    ...(classification.github ? ['afyx-native-github'] : []),
    ...(classification.nativeExecution ? ['afyx-native-execution'] : []),
    ...(classification.securityAudit || classification.uiAssurance ? ['afyx-security-auditor'] : []),
    ...(classification.peerImpact ? ['afyx-graph'] : []),
    ...(classification.ui ? ['afyx-ui-architect'] : []),
    ...classification.manualSelection,
    ...(classification.odoo ? ['afyx-odoo-engineering', 'odoo-engineering'] : []),
    ...(classification.architecture ? ['afyx-engineering-expert'] : []),
    ...(classification.relational ? ['afyx-graph'] : []),
    'afyx-efficient-coding',
    'efficient-coding',
    ...(classification.contextOptimization ? ['afyx-context'] : []),
    ...(classification.forgeAdvice ? ['afyx-forge'] : []),
    ...(classification.telemetry ? ['afyx-usage-intelligence', 'codex-usage-tracking'] : []),
    ...(classification.customComponentId ? [classification.customComponentId] : []),
    ...(classification.customCapability ? Object.entries(discovery.capabilities)
      .filter(([, component]) => component.capability === classification.customCapability)
      .map(([id]) => id) : []),
    ...modularRuntimePlan.plannedComponents,
  ];
  const reasons = {
    'afyx-odoo-engineering': 'AFYX Odoo domain authority',
    'odoo-engineering': 'Odoo domain authority',
    'afyx-engineering-expert': 'Cross-disciplinary authority',
    'afyx-graph': 'Relational evidence is beneficial',
    ...(classification.uiAssurance ? { 'afyx-security-auditor': 'UI assurance for the files named by the task' } : {}),
    'afyx-efficient-coding': 'Focused implementation authority',
    'efficient-coding': 'Focused implementation authority',
    'afyx-context': 'Bounded context optimization requested',
    'afyx-forge': 'Assistive advice requested; autonomous execution remains blocked',
    'afyx-usage-intelligence': 'Passive usage telemetry observation',
    'codex-usage-tracking': 'Passive usage telemetry observation',
  };
  return [...new Set(preferredOrder)]
    .filter((componentId) => selectedByPlanner.has(componentId))
    .map((componentId) => [componentId, reasons[componentId] ?? `Selected for ${componentId} capability`]);
}

/** Resolve an executable, deterministic route without invoking a component. */
function resolveAfyxCapabilityRouteInternal(options = {}, classification) {
  const task = options.task ?? {};
  const budgets = normalizeBudgets(options.budgetLimits);
  const discovery = discoverAfyxCapabilities(options);
  const modularRuntimePlan = resolveModularRuntimeActivation({
    task,
    provider: options.provider ?? null,
    installedComponents: options.componentStates ?? {},
    userPreferences: {
      ...(options.userPreferences ?? {}),
      forceDirectSource: classification.directSource || options.userPreferences?.forceDirectSource === true,
      disableContext: discovery.capabilities['afyx-context']?.enabled === false,
    },
    hostAuthorizations: options.hostAuthorizations ?? {},
  });
  const diagnostics = [];
  const degradations = [];
  const requests = [];
  const seenCapabilities = new Set();
  const owners = {};

  if (classification.unknownDomain || classification.ambiguousDomain) {
    diagnostics.push({ code: classification.unknownDomain ? 'UNKNOWN_DOMAIN' : 'AMBIGUOUS_DOMAIN', severity: 'INFO' });
  }

  if (!discovery.providerKnown) {
    diagnostics.push({ code: 'UNKNOWN_PROVIDER', severity: 'ERROR' });
  }
  if (classification.forgeAutonomous) {
    diagnostics.push({ code: 'FORGE_A8_REQUIRED', severity: 'ERROR' });
  }
  const inheritedBlockingDiagnostics = modularRuntimePlan.diagnostics.filter((item) =>
    item.severity === 'ERROR' && !(
      item.code === 'FORGE_GATED_PENDING_A8' &&
      classification.forgeAdvice &&
      !classification.forgeAutonomous
    ));
  for (const item of inheritedBlockingDiagnostics) {
    if (!diagnostics.some((diagnostic) => diagnostic.code === item.code)) {
      diagnostics.push({ code: item.code, severity: item.severity });
    }
  }

  for (const [componentId, reason] of selectionCandidates(task, classification, modularRuntimePlan, discovery)) {
    if (seenCapabilities.has(componentId)) continue;
    seenCapabilities.add(componentId);
    const discovered = discovery.capabilities[componentId];
    if (!discovered) continue;

    const authority = DOMAIN_AUTHORITY_MATRIX[discovered.capability] ?? {
      primaryOwner: componentId,
      description: `${componentId} authoritative domain`,
    };
    const isOwnerMatch = authority?.primaryOwner === componentId || isSameComponent(authority?.primaryOwner, componentId);
    if (!isOwnerMatch) {
      diagnostics.push({ code: 'AUTHORITY_MISMATCH', componentId, severity: 'ERROR' });
      continue;
    }
    const currentOwner = owners[discovered.capability];
    if (currentOwner && currentOwner !== componentId && !isSameComponent(currentOwner, componentId)) {
      diagnostics.push({ code: 'AUTHORITY_CONFLICT', capability: discovered.capability, severity: 'ERROR' });
      continue;
    }
    owners[discovered.capability] = componentId;
    if (!discovered.available && componentId === 'afyx-security-auditor' && classification.uiAssurance && !(task.payload?.paths ?? task.payload?.files)) {
      // Inferred from one file path, so its absence is reported without degrading the route.
      diagnostics.push({ code: 'UI_ASSURANCE_UNAVAILABLE', componentId, reason: discovered.reason, severity: 'INFO' });
      continue;
    }
    if (!discovered.available) {
      degradations.push({
        componentId,
        capability: discovered.capability,
        reason: discovered.reason,
        fallback: 'DIRECT_SOURCE',
      });
      continue;
    }
    if (requests.length >= budgets.maxCapabilities) {
      degradations.push({
        componentId,
        capability: discovered.capability,
        reason: 'CAPABILITY_BUDGET_EXHAUSTED',
        fallback: 'DIRECT_SOURCE',
      });
      continue;
    }
    // Graph->Context Dependency-Aware Scheduling:
    // When a task requests both relational Graph evidence and Context optimization,
    // Context is a downstream dependent capability of Graph evidence.
    // Do not schedule Context in initial requests; it will be scheduled dynamically
    // only when the actual Graph result is eligible (>20KB) and available.
    if (componentId === 'afyx-context' && classification.relational && classification.contextOptimization &&
        !['afyx-work-ledger', 'afyx-engineering-memory', 'afyx-impact-simulator', 'afyx-env-preflight', 'afyx-db-inspector'].includes(task.capability)) {
      continue;
    }
    const request = makeRequest({ task, componentId, discovery, budgets, reason });
    requests.push(componentId === 'afyx-security-auditor' && classification.uiAssurance
      ? Object.freeze({ ...request, uiAssurance: true, payload: request.payload !== null && typeof request.payload === 'object' && (request.payload.paths ?? request.payload.files)
        ? request.payload : Object.freeze({ ...(typeof request.payload === 'object' ? request.payload : {}), paths: [task.filePath] }) })
      : request);
  }

  if (classification.forgeAdvice && !classification.forgeAutonomous && !seenCapabilities.has('afyx-forge')) {
    // Advice was asked for but lost its supporting slot: say so instead of omitting it silently.
    diagnostics.push({ code: 'SUPPORTING_LIMIT_REACHED', componentId: 'afyx-forge', severity: 'INFO' });
  }

  const blocked = !discovery.providerKnown || classification.forgeAutonomous || inheritedBlockingDiagnostics.length > 0 ||
    diagnostics.some((item) => ['AUTHORITY_CONFLICT', 'AUTHORITY_MISMATCH'].includes(item.code));
  return Object.freeze({
    contract: AFYX_UNIVERSAL_INTEROP_CONTRACT,
    taskId: task.id ?? 'anonymous-task',
    status: blocked ? 'BLOCKED' : (degradations.length ? 'DEGRADED' : 'READY'),
    executionStatus: 'NOT_RUN',
    directSourceFastPath: classification.directSource,
    assuranceLevel: classification.assuranceLevel,
    classification,
    discovery,
    domainAuthorities: Object.freeze(owners),
    requests: Object.freeze(requests),
    degradations: Object.freeze(degradations),
    diagnostics: Object.freeze(diagnostics),
    planningEvidence: Object.freeze({
      contract: modularRuntimePlan.contract,
      status: modularRuntimePlan.status,
      executionStatus: modularRuntimePlan.executionStatus,
    }),
    budgets,
  });
}

function normalizedAdapterResult(request, raw, durationMs, validTargetIds) {
  const succeeded = raw?.status === 'SUCCESS' || raw?.status === 'EXECUTED';
  const output = raw?.output ?? null;
  let measuredOutputBytes = 0;
  try {
    measuredOutputBytes = output === null
      ? 0
      : Buffer.byteLength(typeof output === 'string' ? output : JSON.stringify(output));
  } catch {
    measuredOutputBytes = Number.MAX_SAFE_INTEGER;
  }
  const followUpRequests = Array.isArray(raw?.followUpRequests)
    ? raw.followUpRequests
      .filter((item) => item && (validTargetIds ? validTargetIds.has(item.targetComponentId) : true))
      .map((item) => Object.freeze({
        targetComponentId: item.targetComponentId,
        [FOLLOW_UP_JUSTIFICATION]: typeof item.invocationReason === 'string' && item.invocationReason.trim().length > 0,
        invocationReason: typeof item.invocationReason === 'string'
          ? item.invocationReason
          : `Requested by ${request.targetComponentId}`,
      }))
    : [];
  return Object.freeze({
    contract: AFYX_CAPABILITY_RESULT_CONTRACT,
    taskId: request.taskId,
    capability: request.capability,
    componentId: request.targetComponentId,
    status: succeeded ? 'EXECUTED' : (raw?.status ?? 'FAILED'),
    executionStatus: succeeded ? 'EXECUTED' : 'FAILED',
    reason: succeeded ? undefined : (raw?.reason ?? 'ADAPTER_EXECUTION_FAILED'),
    output,
    evidence: Object.freeze(Array.isArray(raw?.evidence) ? raw.evidence : []),
    provenance: Object.freeze({
      workspaceIdentity: request.workspaceIdentity,
      sourceRevision: request.sourceRevision,
      componentSourceIdentity: request.sourceIdentity,
      observationSource: 'ADAPTER_EXECUTION',
    }),
    durationMs,
    contextBytes: Math.max(boundedInteger(raw?.contextBytes, 0), measuredOutputBytes),
    followUpRequests: Object.freeze(followUpRequests),
    // A settled adapter promise does not prove that the work it started has stopped.
    ...(raw?.unsettledExecution === true ? {
      unsettledExecution: true,
      cancellationTruth: 'TERMINATION_NOT_ESTABLISHED',
      settlementReason: typeof raw.settlementReason === 'string' ? raw.settlementReason : null,
    } : {}),
  });
}

/**
 * A Context result that reduced nothing repeats Graph evidence that is already
 * inline, byte for byte, in the same envelope. Name that result instead of
 * copying it: renderedContext === renderedContextRef.prefix + its output.
 * Anything not provably identical, including a trimmed Graph result, is kept.
 */
function referenceUnreducedContext(result, delivered) {
  const out = result.output;
  if (result.componentId !== 'afyx-context' || result.status !== 'EXECUTED' || !out || typeof out !== 'object' ||
      out.mode !== 'passthrough' || out.metrics?.savedChars !== 0 || typeof out.renderedContext !== 'string') return result;
  const digest = result.evidence?.find((item) => item?.kind === 'graph-result-digest')?.value;
  if (typeof digest !== 'string') return result;
  const source = delivered.findLast((item) => item.componentId === 'afyx-graph' && item.status === 'EXECUTED' &&
    typeof item.output === 'string' && createHash('sha256').update(item.output).digest('hex') === digest);
  if (!source || !out.renderedContext.endsWith(source.output)) return result;
  const prefix = out.renderedContext.slice(0, out.renderedContext.length - source.output.length);
  if (prefix !== '' && !/^[^\n]{1,512}\n$/.test(prefix)) return result;
  const { renderedContext, ...rest } = out;
  return Object.freeze({
    ...result,
    output: Object.freeze({ ...rest, renderedContextRef: Object.freeze({ componentId: source.componentId,
      capability: source.capability, sha256: digest, prefix }) }),
    contextBytes: Buffer.byteLength(prefix, 'utf8'),
  });
}

/**
 * Graph+Context supersede (TP03 C2): when Context returns a readable ACO projection of
 * the exact delivered Graph string (matching digest, stored reference, recovery identity),
 * the projection becomes the one authoritative representation. The Graph entry keeps its
 * status and provenance but its inline payload is replaced by a recovery pointer.
 * Without a projection, an unmatched digest or missing recovery, nothing changes.
 */
function supersedeGraphPayload(contextResult, delivered) {
  const out = contextResult.output;
  if (contextResult.componentId !== 'afyx-context' || contextResult.status !== 'EXECUTED' || !out || typeof out !== 'object' ||
      out.mode !== 'optimized' || typeof out.renderedContext !== 'string' || !out.recovery || !Array.isArray(out.items)) return null;
  const digest = contextResult.evidence?.find((item) => item?.kind === 'graph-result-digest')?.value;
  if (typeof digest !== 'string') return null;
  const projected = out.items.find((item) => item?.digest === digest && item.disposition === 'reference' &&
    typeof item.reference === 'string' && item.projection && out.renderedContext.includes(item.reference));
  if (!projected) return null;
  const index = delivered.findLastIndex((item) => item.componentId === 'afyx-graph' && item.status === 'EXECUTED' &&
    typeof item.output === 'string' && createHash('sha256').update(item.output).digest('hex') === digest);
  if (index < 0) return null;
  const source = delivered[index];
  const pointer = Object.freeze({
    supersededBy: Object.freeze({ componentId: contextResult.componentId, capability: contextResult.capability }),
    sha256: digest,
    bytes: Buffer.byteLength(source.output, 'utf8'),
    reference: projected.reference,
  });
  const replacement = Object.freeze({ ...source, output: pointer, contextBytes: Buffer.byteLength(JSON.stringify(pointer), 'utf8') });
  return { index, source, replacement };
}

function nonExecutedResult(request, status, reason) {
  return Object.freeze({
    contract: AFYX_CAPABILITY_RESULT_CONTRACT,
    taskId: request.taskId,
    capability: request.capability,
    componentId: request.targetComponentId,
    status,
    executionStatus: 'NOT_RUN',
    reason,
    output: null,
    evidence: Object.freeze([]),
    provenance: Object.freeze({
      workspaceIdentity: request.workspaceIdentity,
      sourceRevision: request.sourceRevision,
      componentSourceIdentity: request.sourceIdentity,
      observationSource: 'ORCHESTRATOR_DECISION',
    }),
    durationMs: 0,
    contextBytes: 0,
    followUpRequests: Object.freeze([]),
  });
}

const navigatorCache = new Map();
function compactEvidenceRef(capability, out) {
  return [{
    kind: 'capability-output-ref',
    capability,
    contract: out?.contract ?? null,
    status: out?.status ?? out?.verificationState ?? null,
  }];
}

function getBuiltinLazyAdapter(componentId, capability) {
  if (componentId === 'afyx-context') {
    return async (req) => {
      const workspace = req.workspaceIdentity || process.cwd();
      const cap = req.capability || capability;
      if (cap === 'afyx-db-inspector' || req.taskType === 'db-inspection') {
        const { DbInspector } = await importContextModule('db-inspector.js');
        const inspector = new DbInspector(workspace);
        const relPath = req.payload?.path || req.payload?.file || (typeof req.payload === 'string' ? req.payload : 'data.sqlite');
        const out = inspector.inspectDataset(relPath, req.payload?.options || {});
        const isSuccess = out && (out.status === 'SCHEMA_INSPECTED' || out.status === 'INSPECTED' || out.status === 'HEADER_ONLY_FALLBACK');
        return { status: isSuccess ? 'SUCCESS' : 'FAILED', output: out, evidence: compactEvidenceRef(cap, out) };
      }
      if (cap === 'afyx-cli-compactor' || req.taskType === 'cli-compaction') {
        const { CliCompactor } = await importContextModule('cli-compactor.js');
        const compactor = new CliCompactor();
        const raw = typeof req.payload === 'string' ? req.payload : (req.payload?.raw || req.payload?.output || '');
        const out = compactor.compact(raw, typeof req.payload === 'object' ? req.payload : {});
        return { status: 'SUCCESS', output: out, evidence: compactEvidenceRef(cap, out) };
      }
      if (cap === 'afyx-massive-context' || ['massive-context', 'composite-search', 'source-outline', 'workspace-snapshot'].includes(req.taskType)) {
        let canonicalWorkspace = resolve(workspace);
        try { if (existsSync(canonicalWorkspace)) canonicalWorkspace = realpathSync.native(canonicalWorkspace); } catch { /* fallback to resolved */ }
        const opts = typeof req.payload === 'object' && req.payload ? { ...req.payload } : {};
        if (Number.isSafeInteger(req.budgetLimits?.maxContextBytes)) {
          opts.maxContextBytes = Math.min(opts.maxContextBytes || req.budgetLimits.maxContextBytes, req.budgetLimits.maxContextBytes);
        }
        if (req.taskType === 'workspace-snapshot') {
          const { captureWorkspaceSnapshot } = await importContextModule('workspace-snapshot.js');
          const out = captureWorkspaceSnapshot(canonicalWorkspace, opts);
          return { status: 'SUCCESS', output: out, evidence: compactEvidenceRef(cap, out) };
        }
        if (req.taskType === 'composite-search' || Array.isArray(opts.queries)) {
          const { compositeSearchSources } = await importContextModule('source-intelligence.js');
          const out = compositeSearchSources(canonicalWorkspace, opts.queries, opts);
          return { status: 'SUCCESS', output: out, evidence: compactEvidenceRef(cap, out) };
        }
        if (req.taskType === 'source-outline' || Array.isArray(opts.paths)) {
          const { outlineSources } = await importContextModule('source-intelligence.js');
          const out = outlineSources(canonicalWorkspace, opts.paths, opts);
          return { status: 'SUCCESS', output: out, evidence: compactEvidenceRef(cap, out) };
        }
        const { MassiveContextNavigator } = await importContextModule('massive-context.js');
        let nav = navigatorCache.get(canonicalWorkspace);
        if (!nav) {
          if (navigatorCache.size >= 8) navigatorCache.delete(navigatorCache.keys().next().value);
          nav = new MassiveContextNavigator(canonicalWorkspace);
          navigatorCache.set(canonicalWorkspace, nav);
        }
        if (Array.isArray(opts.ranges) || Array.isArray(opts.files)) {
          const rangeReqs = Array.isArray(opts.files)
            ? opts.files
            : opts.ranges.map((item) => (typeof item === 'string' ? { path: item } : item));
          const out = nav.retrieveLineRanges(rangeReqs, opts);
          return { status: 'SUCCESS', output: out, evidence: compactEvidenceRef(cap, out) };
        }
        const query = req.payload?.query || (typeof req.payload === 'string' ? req.payload : 'context');
        nav.indexWorkspace({ includeDirs: opts.includeDirs });
        const out = nav.retrieveContext(query, opts);
        return { status: 'SUCCESS', output: out, evidence: compactEvidenceRef(cap, out) };
      }
      if (cap === 'afyx-work-ledger' || req.taskType === 'work-ledger') {
        const payload = req.payload;
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          throw new TypeError('LEDGER_PAYLOAD_INVALID: Work Ledger requires an object payload.');
        }
        const { action, ledgerId, taskObjective, failureCheck } = payload;
        if (Object.hasOwn(payload, 'action') && action !== 'record' && action !== 'resume') {
          throw new TypeError('LEDGER_ACTION_UNSUPPORTED: Work Ledger action must be record or resume.');
        }
        const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
        if (!nonempty(ledgerId)) throw new TypeError('LEDGER_ID_REQUIRED: Work Ledger requires a non-empty ledgerId.');

        const hasCheck = Object.hasOwn(payload, 'failureCheck');
        const keys = Object.keys(payload);
        if ((hasCheck && (action !== undefined || keys.some((key) => !['ledgerId', 'taskObjective', 'failureCheck'].includes(key)))) ||
            (action === 'resume' && keys.some((key) => !['action', 'ledgerId'].includes(key)))) {
          throw new TypeError('LEDGER_ACTION_CONFLICT: Resume and failureCheck cannot be combined with a write.');
        }
        if (hasCheck && (!failureCheck || typeof failureCheck !== 'object' || Array.isArray(failureCheck) ||
            (Object.hasOwn(payload, 'taskObjective') && !nonempty(taskObjective)) ||
            !nonempty(failureCheck.operation) || !nonempty(failureCheck.normalizedError) ||
            ['sourceDigest', 'envIdentity'].some((key) => Object.hasOwn(failureCheck, key) && typeof failureCheck[key] !== 'string') ||
            (Object.hasOwn(failureCheck, 'retryable') && typeof failureCheck.retryable !== 'boolean'))) {
          throw new TypeError('LEDGER_FAILURE_CHECK_INVALID: Supply an operation, normalizedError and correctly typed fingerprint fields.');
        }
        if (!hasCheck && action !== 'resume') {
          const invalidArray = (key, validItem) => Object.hasOwn(payload, key) &&
            (!Array.isArray(payload[key]) || Array.from(payload[key]).some((item) => !validItem(item)));
          const isObject = (item) => Boolean(item) && typeof item === 'object' && !Array.isArray(item);
          const isString = (item) => typeof item === 'string';
          if (!nonempty(taskObjective) ||
              ['affectedFiles', 'completedRequirements', 'outstandingRequirements'].some((key) => invalidArray(key, isString)) ||
              ['decisions', 'evidence'].some((key) => invalidArray(key, (item) => isString(item) || isObject(item))) ||
              (Object.hasOwn(payload, 'failure') && !isObject(payload.failure)) ||
              (Object.hasOwn(payload, 'verificationState') && !['PENDING', 'VERIFIED', 'FAILED'].includes(payload.verificationState))) {
            throw new TypeError('LEDGER_RECORD_INVALID: Supply a taskObjective and correctly typed record fields.');
          }
        }

        const { WorkLedger } = await importContextModule('work-ledger.js');
        const ledger = new WorkLedger(workspace);
        if (hasCheck) {
          const retryCheck = ledger.shouldRetryFailure(ledgerId, failureCheck);
          if (!retryCheck.allow) {
            return { status: 'FAILED', reason: 'ANTI_LOOP_IDENTICAL_FAILURE', output: retryCheck, evidence: compactEvidenceRef(cap, retryCheck) };
          }
          return { status: 'SUCCESS', output: retryCheck, evidence: compactEvidenceRef(cap, retryCheck) };
        }
        if (action === 'resume') {
          const out = ledger.resumeWithApplicability(ledgerId);
          return { status: 'SUCCESS', output: out, evidence: compactEvidenceRef(cap, out) };
        }
        const record = ledger.recordEntry(payload);
        const receipt = ledger.createReceipt(record.ledgerId);
        const out = { ...record, receipt };
        return { status: 'SUCCESS', output: out, evidence: compactEvidenceRef(cap, out) };
      }
      if (cap === 'afyx-impact-simulator' || req.taskType === 'impact-simulation') {
        const { ImpactSimulator } = await importContextModule('impact-simulator.js');
        const sim = new ImpactSimulator(workspace);
        const targetPath = req.payload?.targetPath || req.payload?.file || (typeof req.payload === 'string' ? req.payload : 'index.js');
        const out = sim.simulate(targetPath, typeof req.payload === 'object' ? req.payload : {});
        return { status: 'SUCCESS', output: out, evidence: [out] };
      }
      if (cap === 'afyx-env-preflight' || req.taskType === 'env-preflight') {
        const { EnvPreflight } = await importContextModule('env-preflight.js');
        const preflight = new EnvPreflight(workspace);
        const out = await preflight.runPreflight(typeof req.payload === 'object' ? req.payload : {});
        return { status: 'SUCCESS', output: out, evidence: [out] };
      }
      if (cap === 'afyx-engineering-memory' || req.taskType === 'engineering-memory') {
        const { AfyxEngineeringMemory } = await importContextModule('memory.js');
        const memory = new AfyxEngineeringMemory({ projectRoot: workspace });
        const payload = typeof req.payload === 'object' && req.payload ? req.payload : {};
        const trustedHostAuth = req.hostTrust?.trustedVerifier === true ? { trustedVerifier: true } : { untrustedCaller: true };
        if (payload.action === 'record') {
          const item = memory.record(payload, trustedHostAuth);
          return { status: 'SUCCESS', output: { action: 'record', item }, evidence: [item] };
        }
        if (payload.action === 'recordLearning') {
          const item = memory.recordLearning(payload, trustedHostAuth);
          return { status: 'SUCCESS', output: { action: 'recordLearning', item }, evidence: [item] };
        }
        if (payload.action === 'promoteLearning') {
          const item = memory.promoteLearning(payload.key, { ...(payload.proof || {}), projectRoot: payload.proof?.projectRoot ?? workspace }, trustedHostAuth);
          return { status: 'SUCCESS', output: { action: 'promoteLearning', item }, evidence: [item] };
        }
        const items = memory.retrieve({
          query: payload.query || (typeof req.payload === 'string' ? req.payload : req.intent || ''),
          category: payload.category ?? null,
          symbols: payload.symbols ?? [],
          limit: payload.limit ?? 5,
          verifyFreshness: payload.verifyFreshness !== false,
          verifiedOnly: payload.action === 'retrieveVerified' || payload.verifiedOnly === true,
          excludeConflicts: payload.excludeConflicts === true,
          sourceRevision: payload.sourceRevision ?? null,
        });
        return { status: 'SUCCESS', output: { action: payload.action === 'retrieveVerified' ? 'retrieveVerified' : 'retrieve', items, formatted: memory.formatForContext(items) }, evidence: items };
      }
      return null;
    };
  }
  if (componentId === 'codex-usage-tracking' && provider !== 'codex') return false;
  if (componentId === 'afyx-forge') {
    return async (req) => {
      const workspace = req.workspaceIdentity || process.cwd();
      const cap = req.capability || capability;
      if (cap === 'afyx-migration-planner' || req.taskType === 'migration-planning') {
        const { MigrationPlanner } = await import('../afyx-forge/src/migration-planner.js');
        const planner = new MigrationPlanner(workspace);
        const out = planner.createMigrationPlan(typeof req.payload === 'object' ? req.payload : { migrationType: 'data-transform', sourcePath: 'src', targetPath: 'dest' });
        return { status: 'SUCCESS', output: out, evidence: [out] };
      }
      if (cap === 'afyx-api-contract-validator' || req.taskType === 'contract-validation') {
        const { ContractValidator } = await import('../afyx-forge/src/contract-validator.js');
        const validator = new ContractValidator(workspace);
        const relPath = req.payload?.path || req.payload?.file || (typeof req.payload === 'string' ? req.payload : 'schema.json');
        const out = validator.validate(relPath, typeof req.payload === 'object' ? req.payload : {});
        return { status: 'SUCCESS', output: out, evidence: [out] };
      }
      if (cap === 'forge-advice' || req.taskType === 'forge-advice') {
        const { evaluatePhaseCompactionPolicy, recommendFailurePolicy } = await import('../afyx-forge/src/policy.js');
        const p = typeof req.payload === 'object' && req.payload ? req.payload : {};
        const compactionAdvice = evaluatePhaseCompactionPolicy({
          phase: p.phase ?? 'implement',
          contextBytes: p.contextBytes ?? 0,
          maxContextBytes: p.maxContextBytes ?? req.budgetLimits?.maxContextBytes ?? 65536,
          hasCriticalDiagnostics: p.hasCriticalDiagnostics === true,
          recoverable: p.recoverable !== false,
        });
        const failureAdvice = p.failureState ? recommendFailurePolicy(p.failureState) : null;
        const out = { advisoryOnly: true, compactionAdvice, ...(failureAdvice ? { failureAdvice } : {}) };
        return { status: 'SUCCESS', output: out, evidence: compactEvidenceRef(cap, out) };
      }
      return null;
    };
  }
  if (componentId === 'afyx-usage-intelligence' || componentId === 'codex-usage-tracking') {
    return async (req) => {
      const cap = req.capability || capability;
      const { createUsageAnalytics } = await importContextModule('usage.js');
      const p = typeof req.payload === 'object' && req.payload ? req.payload : {};
      const analytics = createUsageAnalytics();
      if (p.taskOutcome) analytics.recordTaskOutcome(p.taskOutcome);
      const outcomeList = Array.isArray(p.taskOutcomes) ? p.taskOutcomes : (Array.isArray(p.tasks) ? p.tasks : []);
      for (const item of outcomeList) analytics.recordTaskOutcome(item);
      const summary = analytics.summarizeTasks();
      const out = {
        componentId,
        provider: req.candidateProviders?.[0] || 'unknown',
        mode: 'PASSIVE_OBSERVABILITY_ONLY',
        taskSummary: summary,
      };
      return { status: 'SUCCESS', output: out, evidence: compactEvidenceRef(cap, out) };
    };
  }
  if (componentId === 'afyx-security-auditor') {
    return async (req) => {
      const workspace = req.workspaceIdentity || process.cwd();
      const cap = req.capability || capability;
      const p = typeof req.payload === 'object' && req.payload ? req.payload : {};
      if (req.uiAssurance === true) {
        const { executeUiAssuranceRequest } = await import('./afyx-ui-assurance.mjs');
        return executeUiAssuranceRequest(req, workspace);
      }
      const { runSemanticAssurance } = await import('./afyx-security-auditor.mjs');
      const out = runSemanticAssurance(Array.isArray(p.files) ? p.files : [], {
        enabled: p.enabled !== false,
        graphFresh: p.graphFresh === true,
        graphEvidence: p.graphEvidence || null,
        odooVersion: p.odooVersion || null,
        workspaceRoot: workspace,
        sourceIdentity: req.sourceIdentity || null,
      });
      return { status: 'SUCCESS', output: out, evidence: compactEvidenceRef(cap, out) };
    };
  }
  return null;
}

function failedExecutionResult(request, reason, durationMs) {
  return Object.freeze({
    ...nonExecutedResult(request, 'FAILED', reason),
    executionStatus: 'FAILED',
    durationMs,
  });
}

export function resolveAfyxCapabilityRoute(options = {}) {
  const task = options.task ?? {};
  return resolveAfyxCapabilityRouteInternal(options, classifyTaskIntent(task, options.hostMetadata));
}

/**
 * Execute a route through caller-provided, in-process component adapters.
 *
 * Implements universal bidirectional interoperability: any available component
 * can request an authorized follow-up capability from any other available component,
 * bounded by budgets, deduplication, cycle prevention, and Forge A8 restrictions.
 */
export async function executeAfyxCapabilityRoute(options = {}) {
  const task = options.task ?? {};
  return executeAfyxCapabilityRouteInternal(options, classifyTaskIntent(task, options.hostMetadata));
}

async function executeAfyxCapabilityRouteInternal(options = {}, initialClassification) {
  const executionStarted = performance.now();
  const startedAt = executionStarted - (Number.isFinite(options.preparationElapsedMs) ? Math.max(0, options.preparationElapsedMs) : 0);

  const task = options.task ?? {};
  const exclusive = initialClassification.odoo || initialClassification.forgeAdvice || initialClassification.documentation || initialClassification.usageAnalytics ||
    initialClassification.github || initialClassification.nativeExecution || initialClassification.securityAudit || initialClassification.unknownDomain || initialClassification.ambiguousDomain;
  const hasRelationalDemand = initialClassification.relational && (!exclusive || task.needsRelationalEvidence === true);

  // First-use Graph JIT Initialization:
  // When a task has explicit relational demand, Graph is installed and authorized,
  // but the workspace index is not ready, perform JIT initialization before route planning.
  const graphState = options.componentStates?.['afyx-graph'];
  if (hasRelationalDemand && graphState?.installed && graphState?.enabled !== false && graphState?.authorized &&
      !graphState?.indexReady && options.budgetLimits?.maxToolCalls !== 0 && options.budgetLimits?.maxCapabilities !== 0 &&
      typeof options.prepareCapabilityState === 'function') {
    try {
      const remainingMs = Math.max(1, Math.floor((options.budgetLimits?.maxExecutionMs || DEFAULT_BUDGET_LIMITS.maxExecutionMs) - (performance.now() - startedAt)));
      const preparedGraph = await options.prepareCapabilityState('afyx-graph', {
        jitInitialize: true,
        relationalDemand: true,
        useInitialStatus: true,
        maxExecutionMs: remainingMs,
      });
      if (preparedGraph && typeof preparedGraph === 'object') {
        options = {
          ...options,
          componentStates: {
            ...options.componentStates,
            'afyx-graph': preparedGraph,
          },
        };
      }
    } catch {
      // Preflight pre-init failure degrades safely to direct source
    }
  }

  const route = resolveAfyxCapabilityRouteInternal(options, initialClassification);
  const planningMs = performance.now() - executionStarted;
  let activeDiscovery = route.discovery;
  const activeOwners = { ...route.domainAuthorities };
  const adapters = options.adapters ?? {};
  const queue = [...route.requests];
  const results = [];
  const runtimeDiagnostics = [];
  const runtimeDegradations = [];
  const seen = new Set();
  const scheduledComponents = new Set(route.requests.map((request) => request.targetComponentId));
  const validTargetIds = new Set(Object.keys(route.discovery.capabilities));
  const preparedCapabilities = new Set();
  let contextBytes = 0;
  let envelopeBytes = 0;
  let duplicateInvocationsAvoided = 0;
  let graphPayloadsSuperseded = 0;
  let toolCalls = 0;
  let batchDispatches = 0;
  let contextBudgetExceeded = false;
  const invokedTools = [], loadedTools = [], details = new Map();
  const justified = new Set(route.requests.map((request) => request.targetComponentId));
  let schemaBytes = 0, schemaLatencyMs = 0, activeSchemaStarted = null, schemaLoadCalls = 0, blockedOutOfScopeRequests = 0;
  const routingMetrics = () => ({
    registeredTools: Object.keys(route.discovery.capabilities),
    discoveredTools: Object.values(route.discovery.capabilities).filter((item) => item.installed && item.enabled).map((item) => item.componentId),
    selectedTools: route.requests.map((request) => request.targetComponentId),
    invokedTools: [...invokedTools], loadedTools: [...loadedTools], schemaBytes, planningMs, schemaLoadCalls,
    schemaLatencyMs: schemaLatencyMs + (activeSchemaStarted === null ? 0 : performance.now() - activeSchemaStarted),
    unnecessaryInvocationCount: invokedTools.filter((id) => !justified.has(id)).length,
    blockedOutOfScopeRequests,
    detailLoading: typeof options.loadCapabilityDetails === 'function' ? 'HOST_DEFERRED_DETAILS' : 'HOST_NOT_SUPPORTED',
    registrationTokenSavings: 'NOT_CLAIMED',
  });

  if (route.status === 'BLOCKED' || route.directSourceFastPath) {
    return Object.freeze({
      ...route,
      executionStatus: route.status === 'BLOCKED' ? 'BLOCKED' : 'DIRECT_SOURCE',
      results: Object.freeze([]),
      metrics: Object.freeze({
        ...routingMetrics(),
        selectedCapabilities: route.requests.length,
        executedCapabilities: 0,
        toolCalls: 0,
        contextBytes: 0,
        duplicateInvocationsAvoided: 0,
        elapsedMs: performance.now() - startedAt,
      }),
    });
  }

  let hasUnsettledExecution = false;

  const invokeSingleRequest = async (request, adapter, allocatedContextBytes = null) => {
    const invocationStartedAt = performance.now();
    let result;
    let timeout;
    let adapterStarted = false;
    let invokeSettled = false;
    const controller = new AbortController();
    try {
      const remainingMs = Math.max(1, route.budgets.maxExecutionMs - (performance.now() - startedAt));
      const timeoutPromise = new Promise((_, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          reject(new Error('EXECUTION_TIME_BUDGET_EXHAUSTED'));
        }, remainingMs);
      });
      const invoke = async () => {
        let capabilityDetails;
        if (typeof options.loadCapabilityDetails === 'function') {
          activeSchemaStarted = performance.now();
          schemaLoadCalls += 1;
          try { capabilityDetails = await options.loadCapabilityDetails(request, { signal: controller.signal }); }
          finally { schemaLatencyMs += performance.now() - activeSchemaStarted; activeSchemaStarted = null; }
          if (controller.signal.aborted) throw new Error('EXECUTION_TIME_BUDGET_EXHAUSTED');
          const encoded = JSON.stringify(capabilityDetails);
          if (!encoded) throw new Error('CAPABILITY_DETAILS_UNAVAILABLE');
          const bytes = Buffer.byteLength(encoded);
          if (schemaBytes + contextBytes + bytes > route.budgets.maxContextBytes) throw new Error('SCHEMA_CONTEXT_BUDGET_EXHAUSTED');
          schemaBytes += bytes;
          details.set(request.targetComponentId, JSON.parse(encoded));
          loadedTools.push(request.targetComponentId);
          capabilityDetails = details.get(request.targetComponentId);
        }
        if (controller.signal.aborted) throw new Error('EXECUTION_TIME_BUDGET_EXHAUSTED');
        if (toolCalls >= route.budgets.maxToolCalls) throw new Error('TOOL_CALL_BUDGET_EXHAUSTED');
        toolCalls += 1;
        adapterStarted = true;
        invokedTools.push(request.targetComponentId);
        const remainingMsInner = Math.max(1, Math.floor(route.budgets.maxExecutionMs - (performance.now() - startedAt)));
        const availableBytes = Math.max(0, route.budgets.maxContextBytes - contextBytes - schemaBytes);
        const remBytes = allocatedContextBytes !== null ? Math.min(availableBytes, allocatedContextBytes) : availableBytes;
        const trustedHost = options.trustedCapabilities?.[request.targetComponentId]?.trustedVerifier === true ||
          options.hostMetadata?.trustedVerifier === true;
        return adapter(
          {
            ...request,
            hostTrust: trustedHost ? { trustedVerifier: true } : undefined,
            budgetLimits: { ...request.budgetLimits, maxExecutionMs: remainingMsInner, maxContextBytes: remBytes },
          },
          { signal: controller.signal, capabilityDetails },
        );
      };
      const invokePromise = invoke().finally(() => { invokeSettled = true; });
      invokePromise.catch(() => {});
      result = normalizedAdapterResult(
        request,
        await Promise.race([invokePromise, timeoutPromise]),
        performance.now() - invocationStartedAt,
        validTargetIds,
      );
      if (result.unsettledExecution === true) {
        hasUnsettledExecution = true;
        runtimeDiagnostics.push({
          code: 'EXECUTION_UNSETTLED_AFTER_TERMINATION',
          componentId: request.targetComponentId,
          capability: request.capability,
        });
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const base = adapterStarted ? failedExecutionResult(request, reason, performance.now() - invocationStartedAt)
        : { ...nonExecutedResult(request, 'FAILED', reason), durationMs: performance.now() - invocationStartedAt };
      const unsettledExecution = controller.signal.aborted && !invokeSettled;
      const cancellationTruth = controller.signal.aborted
        ? (invokeSettled ? 'ABORTED_AND_SETTLED' : 'TIMEOUT_SIGNAL_SENT_UNSETTLED')
        : 'NONE';
      if (unsettledExecution) {
        runtimeDiagnostics.push({
          code: 'EXECUTION_UNSETTLED_AFTER_TIMEOUT',
          componentId: request.targetComponentId,
          capability: request.capability,
        });
      }
      result = Object.freeze(controller.signal.aborted ? { ...base, cancellationTruth, unsettledExecution } : base);
      if (unsettledExecution) hasUnsettledExecution = true;
    } finally {
      clearTimeout(timeout);
    }
    return result;
  };

  const resolveExecutableAdapter = (request) => {
    const discovered = activeDiscovery.capabilities[request.targetComponentId];
    const isUniversalSubcap = UNIVERSAL_CAPABILITIES.includes(request.capability) &&
      UNIVERSAL_CAPABILITY_HOSTS[request.capability] === request.targetComponentId;
    if (!discovered?.available || (!isUniversalSubcap && discovered.capability !== request.capability)) {
      return { blockedReason: 'CAPABILITY_NOT_AVAILABLE', adapter: null };
    }
    let adapter = isUniversalSubcap
      ? (adapters[request.capability] ?? getBuiltinLazyAdapter(request.targetComponentId, request.capability))
      : (adapters[request.targetComponentId] ??
        (ALIAS_MAP[request.targetComponentId] ? adapters[ALIAS_MAP[request.targetComponentId]] : undefined) ??
        adapters[request.capability]);
    if (typeof adapter !== 'function') {
      adapter = getBuiltinLazyAdapter(request.targetComponentId, request.capability);
    }
    if (typeof adapter !== 'function') {
      return { degradedReason: 'ADAPTER_NOT_PROVIDED', adapter: null };
    }
    return { adapter };
  };

  while (queue.length > 0) {
    // Bounded concurrent dispatch for independent hop-0 capabilities (AIEO-01A)
    const remainingBudgetNow = Math.max(0, route.budgets.maxContextBytes - contextBytes - schemaBytes);
    const remainingToolBudget = route.budgets.maxToolCalls - toolCalls;
    const batchEligible = options.batchExecution !== false &&
      queue.length >= 2 &&
      !route.classification.peerImpact &&
      typeof options.loadCapabilityDetails !== 'function' &&
      remainingToolBudget >= 2 &&
      remainingBudgetNow >= 2048 &&
      performance.now() - startedAt < route.budgets.maxExecutionMs;

    const preparedBatch = [];
    if (batchEligible) {
      const batchTargets = new Set();
      let hasGraphInBatch = false;
      const maxBatchSize = Math.min(3, remainingToolBudget, queue.length);
      for (let i = 0; i < queue.length && preparedBatch.length < maxBatchSize; i++) {
        const cand = queue[i];
        const key = dedupeKey(cand);
        if (cand.hopCount !== 0 || cand.hopCount > route.budgets.maxHops || seen.has(key) || cand.dependsOn) break;
        if (cand.effect === 'mutation' || NON_BATCHABLE_CAPABILITIES.has(cand.capability) || NON_BATCHABLE_CAPABILITIES.has(cand.targetComponentId)) break;
        if (batchTargets.has(cand.targetComponentId)) break;
        if (hasGraphInBatch && cand.targetComponentId === 'afyx-context') break;
        const resolved = resolveExecutableAdapter(cand);
        if (!resolved.adapter) break;
        if (cand.targetComponentId === 'afyx-graph') hasGraphInBatch = true;
        batchTargets.add(cand.targetComponentId);
        seen.add(key);
        preparedBatch.push({ request: cand, adapter: resolved.adapter });
      }
      if (preparedBatch.length >= 2) {
        queue.splice(0, preparedBatch.length);
        batchDispatches += 1;
      } else {
        // Restore seen key if fewer than 2 items qualified for concurrent batch
        for (const item of preparedBatch) seen.delete(dedupeKey(item.request));
        preparedBatch.length = 0;
      }
    }

    let executedBatch = null;
    if (preparedBatch.length >= 2) {
      const perItemContextBudget = Math.max(256, Math.floor(remainingBudgetNow / preparedBatch.length));
      executedBatch = await Promise.all(
        preparedBatch.map(async ({ request, adapter }) => ({
          request,
          result: await invokeSingleRequest(request, adapter, perItemContextBudget),
        })),
      );
    } else {
      let request = queue.shift();
      if (route.classification.peerImpact && request.targetComponentId === 'afyx-forge') {
        const sourceResult = results.findLast(item => item.status === 'EXECUTED' &&
          item.output?.producer && (
            (item.componentId === 'afyx-context' && item.output.contract === 'AfyxContractEvidenceDigest/v1') ||
            (item.componentId === 'afyx-graph' && item.output.contract === 'AfyxCrossRepoContractImpact/v1')));
        request = Object.freeze({ ...request, sourceResult: sourceResult ?? null });
      }
      const key = dedupeKey(request);
      if (seen.has(key)) {
        duplicateInvocationsAvoided += 1;
        results.push(nonExecutedResult(request, 'SUPPRESSED', 'DUPLICATE_REQUEST'));
        continue;
      }
      seen.add(key);

      if (hasUnsettledExecution && (request.effect === 'mutation' || request.dependsOn || route.classification.peerImpact)) {
        results.push(nonExecutedResult(request, 'BLOCKED', 'UNSETTLED_PRIOR_EXECUTION'));
        continue;
      }
      if (request.hopCount > route.budgets.maxHops) {
        results.push(nonExecutedResult(request, 'BLOCKED', 'HOP_BUDGET_EXHAUSTED'));
        continue;
      }
      if (toolCalls >= route.budgets.maxToolCalls) {
        results.push(nonExecutedResult(request, 'BLOCKED', 'TOOL_CALL_BUDGET_EXHAUSTED'));
        continue;
      }
      if (performance.now() - startedAt >= route.budgets.maxExecutionMs) {
        results.push(nonExecutedResult(request, 'BLOCKED', 'EXECUTION_TIME_BUDGET_EXHAUSTED'));
        continue;
      }
      const remainingContextBytes = Math.max(0, route.budgets.maxContextBytes - contextBytes - schemaBytes);
      if (remainingContextBytes <= 0) {
        results.push(nonExecutedResult(request, 'BLOCKED', 'CONTEXT_BUDGET_EXHAUSTED'));
        contextBudgetExceeded = true;
        break;
      }
      const resolved = resolveExecutableAdapter(request);
      if (resolved.blockedReason) {
        results.push(nonExecutedResult(request, 'BLOCKED', resolved.blockedReason));
        continue;
      }
      if (resolved.degradedReason) {
        results.push(nonExecutedResult(request, 'DEGRADED', resolved.degradedReason));
        continue;
      }
      executedBatch = [{ request, result: await invokeSingleRequest(request, resolved.adapter) }];
    }

    let stopDueToBudget = false;
    for (const { request, result } of executedBatch) {
    let finalResult = referenceUnreducedContext(result, results);
    const remainingEnvelopeBudget = Math.max(0, route.budgets.maxContextBytes - envelopeBytes - schemaBytes);
    let resultEnvelopeBytes = Buffer.byteLength(JSON.stringify(finalResult), 'utf8');
    if (resultEnvelopeBytes > remainingEnvelopeBudget) {
      const hadOutput = finalResult.output !== null && finalResult.output !== undefined;
      let fitted = false;
      if (finalResult.status === 'EXECUTED' && hadOutput) {
        const rawOut = typeof finalResult.output === 'string' ? finalResult.output : JSON.stringify(finalResult.output);
        const chars = Array.from(rawOut);
        const buildTruncated = (preview) => Object.freeze({
          ...finalResult,
          output: Object.freeze({ truncated: true, reason: 'CONTEXT_BUDGET_EXHAUSTED', preview }),
        });
        const emptyTruncated = buildTruncated('');
        if (Buffer.byteLength(JSON.stringify(emptyTruncated), 'utf8') <= remainingEnvelopeBudget) {
          let lo = 0;
          let hi = chars.length;
          let best = emptyTruncated;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const candidate = buildTruncated(chars.slice(0, mid).join(''));
            if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= remainingEnvelopeBudget) {
              best = candidate;
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }
          finalResult = best;
          fitted = true;
        }
      }
      if (!fitted) {
        const nullOut = Object.freeze({
          ...finalResult,
          output: null,
          reason: finalResult.reason || 'CONTEXT_BUDGET_EXHAUSTED',
        });
        if (Buffer.byteLength(JSON.stringify(nullOut), 'utf8') <= remainingEnvelopeBudget) {
          finalResult = nullOut;
          fitted = true;
        } else {
          const compactNull = Object.freeze({
            contract: finalResult.contract,
            taskId: finalResult.taskId,
            capability: finalResult.capability,
            componentId: finalResult.componentId,
            status: finalResult.status === 'EXECUTED' ? 'BLOCKED' : finalResult.status,
            executionStatus: finalResult.executionStatus === 'EXECUTED' ? 'FAILED' : finalResult.executionStatus,
            reason: finalResult.reason || 'CONTEXT_BUDGET_EXHAUSTED',
            output: null,
            evidence: Object.freeze([]),
            provenance: Object.freeze({
              observationSource: finalResult.provenance?.observationSource || 'ORCHESTRATOR_DECISION',
              budgetTrimmed: true,
            }),
            durationMs: finalResult.durationMs,
            contextBytes: 0,
            followUpRequests: Object.freeze([]),
          });
          if (Buffer.byteLength(JSON.stringify(compactNull), 'utf8') <= remainingEnvelopeBudget) {
            finalResult = compactNull;
            fitted = true;
          } else if (hadOutput) {
            finalResult = compactNull;
          }
        }
      }
      resultEnvelopeBytes = Buffer.byteLength(JSON.stringify(finalResult), 'utf8');
      contextBudgetExceeded = true;
      if (!fitted && resultEnvelopeBytes > remainingEnvelopeBudget) {
        runtimeDiagnostics.push(Object.freeze({
          code: 'RESULT_ENVELOPE_EXCEEDS_MINIMUM_BUDGET',
          componentId: finalResult.componentId,
          capability: finalResult.capability,
          resultEnvelopeBytes,
          remainingEnvelopeBudget,
        }));
      }
    }
    const canAppendWithinEnvelope = resultEnvelopeBytes <= remainingEnvelopeBudget || (finalResult.output === null && results.length === 0 && !runtimeDiagnostics.some((d) => d.code === 'RESULT_ENVELOPE_EXCEEDS_MINIMUM_BUDGET' && result.output !== null));
    if (canAppendWithinEnvelope) {
      envelopeBytes += resultEnvelopeBytes;
      results.push(finalResult);
      contextBytes += finalResult.contextBytes;
      const superseded = supersedeGraphPayload(finalResult, results);
      if (superseded) {
        envelopeBytes += Buffer.byteLength(JSON.stringify(superseded.replacement), 'utf8') - Buffer.byteLength(JSON.stringify(superseded.source), 'utf8');
        contextBytes += superseded.replacement.contextBytes - (superseded.source.contextBytes ?? 0);
        results[superseded.index] = superseded.replacement;
        graphPayloadsSuperseded += 1;
      }
    } else {
      runtimeDegradations.push(Object.freeze({
        componentId: finalResult.componentId,
        capability: finalResult.capability,
        reason: 'CONTEXT_BUDGET_EXHAUSTED',
        fallback: 'RESULT_OMITTED_OVER_BUDGET',
      }));
    }
    if (contextBytes + schemaBytes > route.budgets.maxContextBytes || envelopeBytes + schemaBytes >= route.budgets.maxContextBytes && contextBudgetExceeded) {
      contextBudgetExceeded = true;
      stopDueToBudget = true;
      break;
    }

    // Process bidirectional follow-up capability requests and dynamic Graph->Context handoff
    const isGraphResult = request.targetComponentId === 'afyx-graph';
    const contextOptimizationRequested = route.classification.contextOptimization === true;
    const canPackContract = isGraphResult && result.status === 'EXECUTED' && route.classification.peerImpact &&
      result.output?.contract === 'AfyxCrossRepoContractImpact/v1' &&
      Array.isArray(result.output.links) &&
      result.contextBytes > 8000 && result.output.links.some(link => link.provenance === 'cross-repo-contract') &&
      activeDiscovery.capabilities['afyx-context']?.available === true;
    const isEligibleGraphPayload = canPackContract || result.status === 'EXECUTED' && typeof result.output === 'string' &&
      (result.contextBytes > 20_000 || Buffer.byteLength(result.output, 'utf8') > 20_000);
    const alreadyHasContextFollowUp = result.followUpRequests.some((f) => f?.targetComponentId === 'afyx-context');

    const effectiveFollowUps = [...result.followUpRequests];
    if (isGraphResult && contextOptimizationRequested && isEligibleGraphPayload && !alreadyHasContextFollowUp) {
      effectiveFollowUps.push({
        targetComponentId: 'afyx-context',
        invocationReason: 'Compress large graph evidence payload',
        [FOLLOW_UP_JUSTIFICATION]: true,
      });
    }

    for (const followUp of effectiveFollowUps) {
      const target = followUp?.targetComponentId;
      let followUpCapability = activeDiscovery.capabilities[target];
      const forgeAllowed = target !== 'afyx-forge' ||
        ((route.classification.forgeAdvice || route.classification.manualSelection.includes(target)) && !route.classification.forgeAutonomous);
      const notDirectSelfCycle = target !== request.targetComponentId && !isSameComponent(target, request.targetComponentId);
      const authorityOwner = DOMAIN_AUTHORITY_MATRIX[followUpCapability?.capability]?.primaryOwner || activeOwners[followUpCapability?.capability];
      const ownsDomain = !authorityOwner || authorityOwner === target || isSameComponent(authorityOwner, target);
      const narrowDomain = route.classification.odoo || route.classification.github || route.classification.documentation || route.classification.nativeExecution ||
        route.classification.relational || route.classification.contextOptimization || route.classification.forgeAdvice;
      const shared = ['afyx-graph', 'afyx-context'].includes(target) && result.status === 'EXECUTED' &&
        followUp[FOLLOW_UP_JUSTIFICATION] === true &&
        (route.classification.odoo || route.classification.relational || route.classification.forgeAdvice || (target === 'afyx-context' && route.classification.contextOptimization) ||
          (target === 'afyx-graph' && options.task?.needsRelationalEvidence === true));
      const inScope = !narrowDomain || justified.has(target) || route.classification.manualSelection.includes(target) || shared;
      if (!inScope) blockedOutOfScopeRequests += 1;
      if (inScope && ownsDomain && forgeAllowed && notDirectSelfCycle && target === 'afyx-graph' &&
          followUpCapability?.reason === 'GRAPH_INDEX_NOT_READY_OR_FRESH' && typeof options.prepareCapabilityState === 'function' &&
          !preparedCapabilities.has(target) && toolCalls < route.budgets.maxToolCalls && request.hopCount < route.budgets.maxHops &&
          (scheduledComponents.has(target) || scheduledComponents.size < route.budgets.maxCapabilities) &&
          performance.now() - startedAt < route.budgets.maxExecutionMs) {
        preparedCapabilities.add(target);
        try {
          const state = await options.prepareCapabilityState(target, {
            jitInitialize: true,
            relationalDemand: true,
            maxExecutionMs: Math.max(1, Math.floor(route.budgets.maxExecutionMs - (performance.now() - startedAt))),
          });
          const observed = discoverAfyxCapabilities({ ...options, componentStates: { ...options.componentStates, [target]: state } });
          if (observed.capabilities[target]?.sourceIdentity === followUpCapability.sourceIdentity) {
            activeDiscovery = observed;
            followUpCapability = observed.capabilities[target];
          }
        } catch { /* A failed preflight remains unavailable, never assumed fresh. */ }
      }
      const isAvailable = followUpCapability?.available === true;

      if (!isAvailable || !forgeAllowed || !notDirectSelfCycle || !inScope || !ownsDomain) {
        if (followUpCapability) {
          results.push(nonExecutedResult(
            makeRequest({
              task: options.task ?? {},
              componentId: target,
              discovery: activeDiscovery,
              budgets: route.budgets,
              reason: followUp.invocationReason ?? `Requested by ${request.targetComponentId}`,
              hopCount: request.hopCount + 1,
            }),
            'BLOCKED',
            !ownsDomain ? 'FOLLOW_UP_AUTHORITY_CONFLICT' : !inScope ? 'FOLLOW_UP_OUT_OF_SCOPE' : !forgeAllowed ? 'FORGE_A8_REQUIRED' : (!notDirectSelfCycle ? 'DIRECT_SELF_CYCLE' : 'FOLLOW_UP_NOT_AUTHORIZED'),
          ));
        }
        continue;
      }
      if (!scheduledComponents.has(target) && scheduledComponents.size >= route.budgets.maxCapabilities) {
        results.push(nonExecutedResult(
          makeRequest({
            task: options.task ?? {},
            componentId: target,
            discovery: activeDiscovery,
            budgets: route.budgets,
            reason: followUp.invocationReason ?? `Requested by ${request.targetComponentId}`,
            hopCount: request.hopCount + 1,
          }),
          'BLOCKED',
          'CAPABILITY_BUDGET_EXHAUSTED',
        ));
        continue;
      }
      scheduledComponents.add(target);
      activeOwners[followUpCapability.capability] = target;
      justified.add(target);
      const nextRequest = Object.freeze({
        ...makeRequest({
          task: options.task ?? {},
          componentId: target,
          discovery: activeDiscovery,
          budgets: route.budgets,
          reason: followUp.invocationReason ?? `Requested by ${request.targetComponentId}`,
          hopCount: request.hopCount + 1,
        }),
        callerComponentId: request.targetComponentId,
        // Only actual executed evidence is passed to bounded downstream adapters.
        sourceResult: result.status === 'EXECUTED' ? result : null,
      });
      const forgeIndex = route.classification.peerImpact && target === 'afyx-context'
        ? queue.findIndex(item => item.targetComponentId === 'afyx-forge') : -1;
      if (forgeIndex < 0) queue.push(nextRequest);
      else queue.splice(forgeIndex, 0, nextRequest);
    }
    }
    if (stopDueToBudget) break;
  }

  const executedCapabilities = results.filter((result) => result.executionStatus === 'EXECUTED').length;
  const failed = results.some((result) => result.status === 'FAILED');
  const degraded = contextBudgetExceeded || route.status === 'DEGRADED' || results.some((result) => ['DEGRADED', 'BLOCKED'].includes(result.status));
  return Object.freeze({
    ...route,
    diagnostics: Object.freeze([...route.diagnostics, ...runtimeDiagnostics]),
    degradations: Object.freeze([...route.degradations, ...runtimeDegradations]),
    discovery: activeDiscovery,
    domainAuthorities: Object.freeze(activeOwners),
    status: failed ? 'FAILED' : (degraded ? 'DEGRADED' : 'READY'),
    executionStatus: executedCapabilities > 0 ? 'EXECUTED' : 'NOT_RUN',
    results: Object.freeze(results),
    metrics: Object.freeze({
      ...routingMetrics(),
      selectedCapabilities: route.requests.length,
      executedCapabilities,
      toolCalls,
      batchDispatches,
      contextBytes,
      envelopeBytes,
      contextBudgetExceeded,
      duplicateInvocationsAvoided,
      ...(graphPayloadsSuperseded ? { graphPayloadsSuperseded } : {}),
      elapsedMs: performance.now() - startedAt,
    }),
  });
}
