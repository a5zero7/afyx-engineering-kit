import { setTimeout as delay } from 'node:timers/promises';
import { onElement } from './actionability.mjs';

const assertions = new Set(['assertVisible', 'assertHidden', 'assertText', 'assertValue', 'assertAttribute',
  'assertUrl', 'assertCount', 'assertNoConsoleErrors', 'assertNoFailedRpc']);
const controls = new Set(['click', 'control', 'navigate', 'history']);
const assertionsWithoutLocator = new Set(['assertUrl', 'assertNoConsoleErrors', 'assertNoFailedRpc']);
// `content` is refused because <meta name="csrf-token" content="..."> carries tokens.
const sensitiveAttribute = /authorization|cookie|password|passwd|secret|token|api.?key|credential|session|csrf|xsrf|nonce|signature|otp|^content$/i;

function validate(step) {
  if (!step || !(assertions.has(step.action) || controls.has(step.action))) throw Error('BROWSER_INVALID_SCENARIO_STEP');
  if (assertions.has(step.action)) {
    if (!assertionsWithoutLocator.has(step.action) && !step.locator) throw Error('BROWSER_INVALID_LOCATOR');
    if (step.action === 'assertCount' && (!Number.isSafeInteger(step.expected) || step.expected < 0 || step.expected > 250)) throw Error('BROWSER_INVALID_ASSERTION_VALUE');
    if (['assertText', 'assertValue', 'assertAttribute', 'assertUrl'].includes(step.action)
      && (typeof step.expected !== 'string' || step.expected.length > 4096)) throw Error('BROWSER_INVALID_ASSERTION_VALUE');
    if (step.action === 'assertAttribute' && (typeof step.attribute !== 'string'
      || !/^[a-z][a-z0-9:-]{0,79}$/i.test(step.attribute) || sensitiveAttribute.test(step.attribute))) throw Error('BROWSER_INVALID_ASSERTION_ATTRIBUTE');
  }
}

function expectedFor(step) {
  if (step.action === 'assertVisible') return true;
  if (step.action === 'assertHidden') return false;
  if (step.action.startsWith('assertNo')) return 0;
  return step.expected;
}

function valueForAssertion(attribute, mode) {
  if (mode === 'text') return this.matches('input,textarea,[contenteditable]') ? null : (this.innerText ?? '').slice(0, 4096);
  if (mode === 'attribute') {
    if (attribute === 'value' && this.matches('input,textarea,[contenteditable]')) return null;
    return this.getAttribute(attribute)?.slice(0, 4096) ?? null;
  }
  if (this.matches('input:is([type=password],[type=hidden],[type=file])')) return null;
  return (this.isContentEditable ? this.textContent : this.value)?.slice(0, 4096) ?? null;
}

async function observe(session, step) {
  if (step.action === 'assertUrl') return (await session._eval('location.origin + location.pathname'));
  if (step.action === 'assertNoConsoleErrors') return session.getConsoleMessages().filter(entry => entry.type === 'error').length;
  if (step.action === 'assertNoFailedRpc') return session.networkRequests.filter(entry =>
    (entry.rpcError || entry.failed || entry.status >= 400) && /\/(?:web\/dataset\/call_kw|jsonrpc|rpc)(?:\/|$)/u.test(entry.url)).length;
  const scope = { frameScope: step.frameScope };
  if (step.action === 'assertCount') {
    const { targets } = await session.locators.resolve(step.locator, { ...scope, all: true });
    return targets.length;
  }
  let selection;
  try { selection = await session.locators.resolve(step.locator, scope); }
  catch (error) {
    if (error.message !== 'ELEMENT_NOT_FOUND') throw error;
    return step.action === 'assertHidden' || step.action === 'assertVisible' ? false : null;
  }
  const { frame, target } = selection;
  if (step.action === 'assertVisible' || step.action === 'assertHidden') return (await session.locators.describe(frame, target)).visible;
  const mode = { assertText: 'text', assertValue: 'value', assertAttribute: 'attribute' }[step.action];
  return onElement(frame, target, valueForAssertion, [{ value: step.attribute ?? null }, { value: mode }]);
}

export async function assertBrowser(session, step, redact) {
  validate(step);
  if (!assertions.has(step.action)) throw Error('BROWSER_INVALID_ASSERTION_ACTION');
  const timeout = step.timeoutMs ?? 1000;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 5000) throw Error('BROWSER_INVALID_LIMIT');
  const expected = expectedFor(step);
  const end = performance.now() + timeout;
  let actual;
  do {
    try { actual = await observe(session, step); }
    catch (error) {
      if (step.locator?.snapshotRef || (error.message !== 'ELEMENT_DETACHED'
        && !(error.cdpCode === -32000 && error.cdpMessage === 'No node with given id found'))) throw error;
      actual = null;
    }
    if (Object.is(actual, expected)) return { status: 'PASS' };
    if (performance.now() < end) await delay(40);
  } while (performance.now() < end);
  const safe = value => typeof value === 'string' ? redact(value).slice(0, 512) : value;
  const diff = step.action === 'assertValue'
    ? { expected: '[REDACTED_INPUT]', actual: actual === null ? null : '[REDACTED_INPUT]' }
    : { expected: safe(expected), actual: safe(actual) };
  return { status: 'FAIL', diff };
}

export async function runScenario(session, scenario, mutate, redact) {
  const { steps, stopOnFailure = true } = scenario;
  if (!Array.isArray(steps) || !steps.length || steps.length > 32 || typeof stopOnFailure !== 'boolean') throw Error('BROWSER_INVALID_SCENARIO');
  for (const step of steps) validate(step);
  const results = [];
  let stop = false;
  for (const [index, step] of steps.entries()) {
    let outcome;
    if (stop) outcome = { status: 'NOT_TESTED' };
    else {
      try {
        outcome = assertions.has(step.action) ? await assertBrowser(session, step, redact) : await mutate(step);
      } catch (error) {
        const code = /^[A-Z][A-Z_0-9]{2,79}(?::|$)/.exec(error.message)?.[0].replace(/:$/, '') ?? 'BROWSER_SCENARIO_STEP_FAILED';
        outcome = { status: 'FAIL', code };
      }
      if (outcome.status === 'FAIL' && (stopOnFailure || outcome.code === 'UNCERTAIN_MUTATION_OUTCOME')) stop = true;
    }
    results.push({ step: index + 1, action: step.action, ...outcome });
  }
  const status = results.some(result => result.status === 'FAIL') ? 'FAIL' : 'PASS';
  const json = { status, steps: results };
  const format = value => JSON.stringify(value).replaceAll('|', '&#124;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const markdown = ['| Step | Action | Status | Expected | Actual |', '|---|---|---|---|---|',
    ...results.map(result => '| ' + [result.step, result.action, result.status,
      result.diff ? format(result.diff.expected) : '', result.diff ? format(result.diff.actual) : ''].join(' | ') + ' |')].join('\n');
  return { ...json, json, markdown };
}
