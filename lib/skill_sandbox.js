// lib/skill_sandbox.js
// Open skill authoring for the Darwin bodies, in two shapes:
//   procedures: parameterized multi-step INTENT scripts stored in data/<name>/procedures.json
//   behaviors:  small JS micro-skills run in a node:vm sandbox with a safe botApi
// The procedures half is pure bookkeeping plus one library per agent file. The sandbox half
// takes the capability table (botApi) from the agent at run time and never from disk.

'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

// ---------- procedures: parameterized intent scripts ----------
// A step is one object: { act, ...args } — its other fields are the args — or the plain intent
// shape { name, args: { ... } }. What the queue can read; anything else is named, not armed.
function normalizeSteps(steps, maxSteps) {
  const cap = Math.max(1, maxSteps || 40);
  const arr = Array.isArray(steps) ? steps.slice(0, cap) : [];
  const out = [];
  const dropped = Array.isArray(steps) ? Math.max(0, steps.length - arr.length) : 0;
  let badSteps = 0;
  for (const s of arr) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) { badSteps++; continue; }
    if (s.act !== undefined) {
      const step = { ...s };
      delete step.act;
      out.push({ act: String(s.act), step });
    } else if (s.name !== undefined && s.args && typeof s.args === 'object' && !Array.isArray(s.args)) {
      out.push({ act: String(s.name), step: s.args });
    } else badSteps++;
  }
  return { steps: out, dropped, badSteps };
}
// fill a step's {param} placeholders from the params given at run time; string and number values only
function fillParams(step, params) {
  if (!step || typeof step !== 'object') return step;
  const p = (params && typeof params === 'object') ? params : {};
  const out = {};
  for (const [k, v] of Object.entries(step)) {
    if (typeof v === 'string') {
      out[k] = v.replace(/\{([A-Za-z0-9_]+)\}/g, (whole, key) => {
        const val = p[key];
        return (typeof val === 'string' || typeof val === 'number') ? String(val) : whole;
      });
    } else out[k] = v;
  }
  return out;
}

// ---------- one agent's procedure library ----------
// opts: { dataDir, logEvent }
function makeProcedureLibrary(opts) {
  const o = opts || {};
  const dataDir = o.dataDir;
  if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'procedures.json');
  const logEvent = typeof o.logEvent === 'function' ? o.logEvent : (() => {});

  function load() {
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8'));
      return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
    } catch (e) { return {}; }
  }
  function saveAll(store) {
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 1));
    fs.renameSync(tmp, file);
  }
  function list() {
    return Object.entries(load()).map(([name, p]) => `${name} (${(p.steps || []).length} steps${p.description ? ': ' + p.description : ''})`).join('; ');
  }
  function saveProcedure(name, description, params, steps) {
    const nm = String(name || '').trim().slice(0, 64);
    if (!nm) return { ok: false, said: 'a procedure wants a name' };
    const norm = normalizeSteps(steps);
    if (!norm.steps.length) return { ok: false, said: 'a procedure wants at least one step, each { "act": "...", ... }' };
    if (norm.badSteps) logEvent('procedure_steps_dropped', { name: nm, bad_steps: norm.badSteps, over_cap: norm.dropped });
    const paramNames = (Array.isArray(params) ? params
      : (params && typeof params === 'object') ? Object.keys(params)
      : []).map(String).slice(0, 16);
    const store = load();
    const overwriting = Object.prototype.hasOwnProperty.call(store, nm);
    store[nm] = { description: String(description || '').slice(0, 300), params: paramNames, steps: norm.steps, saved_ts: Date.now() };
    saveAll(store);
    logEvent('procedure_saved', { name: nm, description: store[nm].description, params: paramNames, steps: norm.steps.length, overwriting });
    return { ok: true, said: `procedure "${nm}" saved${overwriting ? ' over the older one' : ''}: ${norm.steps.length} step${norm.steps.length === 1 ? '' : 's'}${paramNames.length ? `, parameters: ${paramNames.join(', ')}` : ''}` };
  }
  // the queue items a run makes: parameters filled in, tagged origin 'procedure' so a newer
  // think does not set them aside (a scroll step is not replaced either)
  function runItems(name, params, runInfo) {
    const store = load();
    const p = store[String(name || '')];
    if (!p) return { ok: false, said: `you have no procedure called "${name}"` };
    const given = (params && typeof params === 'object') ? params : {};
    const unknownParams = Object.keys(given).filter(k => !(p.params || []).includes(k));
    if (unknownParams.length) logEvent('procedure_unknown_params', { name: String(name), unknown: unknownParams });
    const info = runInfo || {};
    const items = p.steps.map((s, i) => ({
      name: s.act, args: fillParams(s.step, given),
      origin: info.origin || 'procedure', scroll: `${String(name)}:${i + 1}`,
      think_id: info.think_id === undefined ? null : info.think_id,
      decided_ts: info.decided_ts || null, ts: Date.now(),
      life: info.life, procedure: String(name), procedure_step: i + 1,
    }));
    logEvent('procedure_run', { name: String(name), steps: items.length, params: given });
    return { ok: true, items, count: items.length };
  }
  return { file, load, list, saveProcedure, runItems, normalizeSteps };
}

// ---------- the JS behavior sandbox ----------
const BEHAVIOR_GATE_DEFAULT = '1'; // open by default; DARWIN_ALLOW_CODE=0 closes it
const CODE_BLOCKLIST = ['require', 'process', 'fs', 'child_process', 'globalThis', 'eval', 'Function', 'import'];
const CODE_BLOCK_RE = new RegExp(
  '\\b(?:' + CODE_BLOCKLIST.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\b'
);
const BEHAVIOR_CODE_MAX = 20000;     // characters of source the body will hold
const BEHAVIOR_TIMEOUT_MAX = 30000;  // the longest the sandbox may run
const BEHAVIOR_SAVED_MAX = 128;      // saved behaviors kept; the oldest saved first fall away

// the code may be a plain script, use `await` on botApi, or finish with `return`
function wrapCode(code) { return '(async function() {\n' + code + '\n})()'; }

// why this code may not run, or null when it may; a static check, the vm walls are the limit.
// The check compiles the WRAPPED code, so a top-level `return` is fine, as it is in the sandbox.
function rejectCode(code) {
  if (!code || typeof code !== 'string' || !code.trim()) return 'empty code';
  if (Buffer.byteLength(code, 'utf8') > BEHAVIOR_CODE_MAX) return `the source is longer than ${BEHAVIOR_CODE_MAX} characters`;
  const m = code.match(CODE_BLOCK_RE);
  if (m) return `"${m[0]}" is not allowed in a behavior`;
  try { new vm.Script(wrapCode(code), { filename: 'behavior.js' }); } // a syntax error is said here, not thrown inside
  catch (e) { return 'it would not even parse: ' + String(e && e.message || e).slice(0, 120); }
  return null;
}

// every timer a sandbox sets is cut with the sandbox: no micro-skill outlives its own run
const pendingTimers = new Map();
function sandboxSetTimeout(fn, ms) {
  const real = setTimeout(() => {
    pendingTimers.delete(real);
    try { if (typeof fn === 'function') fn(); } catch (e) {}
  }, Math.max(0, parseInt(ms || 0, 10) || 0));
  pendingTimers.set(real, real);
  return real;
}
function clearSandboxTimers() {
  for (const t of pendingTimers.keys()) { try { clearTimeout(t); } catch (e) {} }
  pendingTimers.clear();
}

// run the code in a fresh context. makeBotApi({ isCancelled }): the agent's capability-limited botApi.
// env: process.env-like, for the DARWIN_ALLOW_CODE gate. Async-capable with hard CPU + async deadline.
async function runBehaviorSandbox({ code, name, timeoutMs, makeBotApi, logEvent, env, Vec3 }) {
  const log = typeof logEvent === 'function' ? logEvent : (() => {});
  const e = env || process.env;
  const gate = e.DARWIN_ALLOW_CODE === undefined ? BEHAVIOR_GATE_DEFAULT : String(e.DARWIN_ALLOW_CODE);
  if (gate === '0') {
    log('behavior_rejected', { name: name || null, why: 'gated off (DARWIN_ALLOW_CODE=0)' });
    return { ok: false, sandboxed: false, said: 'your body runs no code of yours: code skills are switched off in this world' };
  }
  const why = rejectCode(code);
  if (why) {
    log('behavior_rejected', { name: name || null, why, code: String(code || '') });
    return { ok: false, sandboxed: false, said: `your body refused that code: ${why}` };
  }
  const timeout = Math.min(BEHAVIOR_TIMEOUT_MAX, Math.max(100, parseInt(timeoutMs || 5000, 10) || 5000));
  let cutOff = false;
  let botApi = {};
  try { botApi = (typeof makeBotApi === 'function' ? makeBotApi({ isCancelled: () => cutOff }) : {}) || {}; }
  catch (err) { log('behavior_rejected', { name: name || null, why: 'botApi failed', err: String(err && err.message || err) }); }
  const sandbox = { botApi, console, Math, JSON, Vec3: Vec3 || null, setTimeout: sandboxSetTimeout, Date, Number, String, Boolean, Array, Object };
  const t0 = Date.now();
  let result;
  let deadlineTimer = null;
  try {
    const raw = vm.runInNewContext(wrapCode(code), sandbox, {
      timeout,
      contextCodeGeneration: { strings: false, wasm: false },
      filename: 'behavior.js',
    });
    if (raw && typeof raw.then === 'function') {
      const deadline = new Promise((_, reject) => {
        deadlineTimer = setTimeout(() => {
          const err = new Error(`timed out after ${timeout} ms`);
          err.code = 'ERR_SCRIPT_EXECUTION_TIMEOUT';
          reject(err);
        }, timeout);
      });
      result = await Promise.race([raw, deadline]);
    } else {
      result = raw;
    }
  } catch (e2) {
    cutOff = true;
    clearSandboxTimers(); // whatever fell, no timer the code set may outlive the run
    if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
    const isTimeout = e2 && (e2.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' || /timed out/i.test(String(e2.message || e2.name || '')));
    if (isTimeout) {
      log('behavior_timeout', { name: name || null, timeout_ms: timeout, code: String(code) });
      return { ok: false, sandboxed: true, said: `your code ran past its ${timeout} ms and your body cut it off`, timedOut: true };
    }
    const isEscape = e2 && typeof e2.message === 'string' && e2.message.includes('not available in this context');
    if (isEscape) log('sandbox_escape_attempt', { name: name || null, err: String(e2 && e2.message || e2), code: String(code) });
    else log('behavior_error', { name: name || null, err: String(e2 && e2.stack || e2), code: String(code) });
    return { ok: false, sandboxed: true, said: `your code failed: ${String(e2 && e2.message || e2).slice(0, 160)}`, threw: true };
  }
  cutOff = true;
  if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
  const durMs = Date.now() - t0;
  clearSandboxTimers(); // the code came back; any timer it left ticking is cut with it: no micro-skill outlives its own run
  const plain = toPlainResult(result); // only plain data may come back: sayable and storable
  if (!plain.ok) {
    log('behavior_result_unsayable', { name: name || null, kind: plain.kind, dur_ms: durMs, code: String(code) });
    return { ok: false, sandboxed: true,
      said: `your code worked, but what it came back with (${plain.kind}) has no shape your body can speak or keep` };
  }
  log('behavior_ok', { name: name || null, dur_ms: durMs, code: String(code), result: describeResult(plain.value).slice(0, 200) });
  const shown = describeResult(plain.value);
  return { ok: true, sandboxed: true, result: plain.value, durMs,
    said: `your code ran in the sandbox for ${durMs} ms` + (shown ? ` and came back with ${shown}` : ' and came back with nothing') };
}

// what may come back from a behavior: plain data only, small
function toPlainResult(v, depth) {
  const d = depth === undefined ? 0 : depth;
  if (v === null || v === undefined) return { ok: true, value: null };
  if (typeof v === 'number') return Number.isFinite(v) ? { ok: true, value: v } : { ok: false, kind: 'a non-finite number' };
  if (typeof v === 'boolean') return { ok: true, value: v };
  if (typeof v === 'string') return { ok: true, value: v.length > 4000 ? v.slice(0, 4000) : v };
  if (Array.isArray(v)) {
    if (d >= 4) return { ok: false, kind: 'an array nested too deep' };
    if (v.length > 100) return { ok: false, kind: `an array of ${v.length} things` };
    const out = [];
    for (const x of v) {
      const p = toPlainResult(x, d + 1);
      if (!p.ok) return p;
      out.push(p.value);
    }
    return { ok: true, value: out };
  }
  if (typeof v === 'object') {
    if (d >= 4) return { ok: false, kind: 'an object nested too deep' };
    const keys = Object.keys(v);
    if (keys.length > 100) return { ok: false, kind: `an object of ${keys.length} fields` };
    const out = {};
    for (const k of keys) {
      const p = toPlainResult(v[k], d + 1);
      if (!p.ok) return p;
      out[k] = p.value;
    }
    return { ok: true, value: out };
  }
  return { ok: false, kind: 'a ' + typeof v };
}
function describeResult(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return `"${v.slice(0, 120)}"`;
  const s = JSON.stringify(v);
  if (s === undefined) return '';
  return s.length > 160 ? s.slice(0, 160) + '...' : s;
}

// ---------- one agent's saved behaviors ----------
// opts: { dataDir, logEvent, makeBotApi, env, Vec3 }
function makeBehaviorLibrary(opts) {
  const o = opts || {};
  const dataDir = o.dataDir;
  if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'behaviors.json');
  const logEvent = typeof o.logEvent === 'function' ? o.logEvent : (() => {});
  const env = o.env || process.env;

  function load() {
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8'));
      return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
    } catch (e) { return {}; }
  }
  function saveAll(store, order) {
    // the oldest saved first fall away when the keep cap is over
    const names = Array.isArray(order) ? order : Object.keys(store);
    while (names.length > BEHAVIOR_SAVED_MAX) {
      const drop = names.shift();
      delete store[drop];
    }
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 1));
    fs.renameSync(tmp, file);
  }
  function list() {
    return Object.entries(load()).map(([name, b]) => `${name}${b.description ? ' (' + b.description + ')' : ''}`).join('; ');
  }
  function gateOff() { const g = env.DARWIN_ALLOW_CODE === undefined ? BEHAVIOR_GATE_DEFAULT : String(env.DARWIN_ALLOW_CODE); return g === '0'; }
  function saveBehavior(name, description, code) {
    const nm = String(name || '').trim().slice(0, 64);
    if (!nm) return { ok: false, said: 'a behavior wants a name' };
    if (gateOff()) return { ok: false, said: 'your body runs no code of yours: code skills are switched off in this world' };
    const why = rejectCode(code);
    if (why) { logEvent('behavior_rejected', { name: nm, why, stage: 'save', code: String(code || '') }); return { ok: false, said: `your body refused that code: ${why}` }; }
    const store = load();
    const overwriting = Object.prototype.hasOwnProperty.call(store, nm);
    const order = Object.keys(store); // saved order: the oldest first
    store[nm] = { description: String(description || '').slice(0, 300), code: String(code), saved_ts: Date.now() };
    if (!overwriting) order.push(nm); else { const i = order.indexOf(nm); if (i >= 0) order.splice(i, 1); order.push(nm); }
    saveAll(store, order);
    logEvent('behavior_saved', { name: nm, description: store[nm].description, overwriting, code: String(code) });
    return { ok: true, said: `behavior "${nm}" saved${overwriting ? ' over the older one' : ''}: ${String(code).length} characters of code, run it any time with run_behavior name "${nm}"` };
  }
  async function runBehavior(name, timeoutMs) {
    const store = load();
    const b = store[String(name || '')];
    if (!b) return { ok: false, said: `you have no behavior called "${name}"` };
    return await runBehaviorSandbox({ code: b.code, name, timeoutMs, makeBotApi: o.makeBotApi, logEvent, env, Vec3: o.Vec3 });
  }
  return { file, load, list, saveBehavior, runBehavior };
}

module.exports = {
  // pure
  normalizeSteps, fillParams, rejectCode, toPlainResult, describeResult, wrapCode,
  CODE_BLOCKLIST, BEHAVIOR_CODE_MAX, BEHAVIOR_TIMEOUT_MAX, BEHAVIOR_SAVED_MAX,
  // bound
  makeProcedureLibrary, makeBehaviorLibrary, runBehaviorSandbox, clearSandboxTimers,
};
