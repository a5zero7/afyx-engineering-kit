import { setTimeout as delay } from 'node:timers/promises';

export async function onElement(frame, target, fn, args = [], awaitPromise = false) {
  const { object } = await frame.send('DOM.resolveNode', { ...target, executionContextId: frame.executionContextId });
  try {
    const response = await frame.send('Runtime.callFunctionOn', {
      objectId: object.objectId, functionDeclaration: fn.toString(),
      arguments: args, returnByValue: true, awaitPromise,
    });
    if (response.exceptionDetails) throw Error('BROWSER_CONTROL_FAILED');
    return response.result?.value;
  } finally { await frame.send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => {}); }
}

function preconditions(editable) {
  if (!this.isConnected) return 'ELEMENT_DETACHED';
  if (!this.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return 'ELEMENT_NOT_VISIBLE';
  if (this.matches(':disabled') || this.closest('[aria-disabled="true"],[inert]')) return 'ELEMENT_DISABLED';
  if (editable && (this.readOnly || this.getAttribute('aria-readonly') === 'true')) return 'ELEMENT_NOT_EDITABLE';
  return 'READY';
}

function animationBoxes() {
  const box = () => {
    if (!this.isConnected) return null;
    const { x, y, width, height } = this.getBoundingClientRect();
    return [x, y, width, height];
  };
  return new Promise(done => {
    const timer = setTimeout(() => done('ELEMENT_NOT_STABLE'), 200);
    requestAnimationFrame(() => {
      const first = box();
      requestAnimationFrame(() => {
        clearTimeout(timer);
        const second = box();
        if (!first || !second) done('ELEMENT_DETACHED');
        else if (!second[2] || !second[3]) done('ELEMENT_NOT_VISIBLE');
        else done(first.every((value, i) => Math.abs(second[i] - value) <= 0.5) ? 'READY' : 'ELEMENT_NOT_STABLE');
      });
    });
  });
}

async function hitTarget(frame, target, x, y) {
  const hit = await frame.send('DOM.getNodeForLocation', { x, y });
  if (hit.frameId !== frame.frameId) return false;
  const { object } = await frame.send('DOM.resolveNode', { backendNodeId: hit.backendNodeId, executionContextId: frame.executionContextId });
  try {
    return await onElement(frame, target, function (node) { return this.isConnected && node instanceof Node && this.contains(node); },
      [object.objectId ? { objectId: object.objectId } : { value: null }]);
  } finally { await frame.send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => {}); }
}

export async function actionable(locators, locator, { frameScope, timeoutMs = 1500, editable = false } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000) throw Error('BROWSER_INVALID_LIMIT');
  const stop = performance.now() + timeoutMs;
  let selection;
  let status = 'ELEMENT_NOT_FOUND';
  do {
    if (!selection) {
      try { selection = await locators.resolve(locator, { frameScope }); }
      catch (error) { if (error.message !== 'ELEMENT_NOT_FOUND') throw error; }
    }
    if (selection) {
      const { frame, target } = selection;
      try {
        status = await onElement(frame, target, preconditions, [{ value: editable }]);
        if (status === 'READY') {
          await frame.send('DOM.scrollIntoViewIfNeeded', target);
          status = await onElement(frame, target, animationBoxes, [], true);
        }
        if (status === 'READY') {
          const { quads } = await frame.send('DOM.getContentQuads', target);
          if (!quads.length) status = 'ELEMENT_NOT_VISIBLE';
          else {
            const quad = quads[0];
            const x = Math.floor((quad[0] + quad[2] + quad[4] + quad[6]) / 4);
            const y = Math.floor((quad[1] + quad[3] + quad[5] + quad[7]) / 4);
            if (await hitTarget(frame, target, x, y)) {
              const final = await onElement(frame, target, preconditions, [{ value: editable }]);
              if (final === 'READY') return { ...selection, x, y };
              status = final;
            } else status = 'ELEMENT_OBSCURED_BY_OVERLAY';
          }
        }
      } catch (error) {
        if (error.cdpCode !== -32000) throw error;
        throw Error('ELEMENT_DETACHED', { cause: error });
      }
      if (status === 'ELEMENT_DETACHED') throw Error(status);
    }
    if (performance.now() < stop) await delay(Math.min(40, Math.max(1, stop - performance.now())));
  } while (performance.now() < stop);
  throw Error(status);
}

export async function dispatchOnce(operation) {
  try { return await operation(); }
  catch (cause) { throw Error('UNCERTAIN_MUTATION_OUTCOME', { cause }); }
}
