// Offline test for the 2026-11-23 fixes (rounds 1 and 2) of darwin-agent.js.
// Connects to nothing. Part 1 checks the pure helpers. Part 2 builds the whole body on a stub: mineflayer.createBot is
// replaced by a fake bot (an EventEmitter, no socket) and global fetch by a fake model whose every call waits for the
// test to answer it, so think, wake, pump and the standing-order tick run for real without a server or a model.
// A child process also checks that a plain require (the probe use) still returns before any bot is made.
// Run: node test_offline_20261123.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const EventEmitter = require('events');
const { Vec3 } = require('vec3');

// the module reads these at load; a throwaway data root keeps the real data/ untouched
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'darwin-offline-'));
process.env.LLM_KEY = 'offline-test-not-a-key';
process.env.BOT_NAME = 'OfflineTest';
process.env.DARWIN_DATA = tmpRoot;
process.env.RCON_PASS = ''; // graves are not carved: rconExec answers "no rcon password" without opening a socket
process.env.IDLE_WAKE_MS = '600000'; // the idle wake is driven by hand below
process.env.DARWIN_OFFLINE_BODY = '1';
process.env.DARWIN_SPEECH_PART_GAP_MS = '20'; // round 3: parts of a long whisper go out quickly in the test
process.env.DARWIN_WORLD_CONFIRM_MS = '60';
process.env.DARWIN_ACTION_DEADLINE_MS = '6000'; // round 3: the deadline test waits it out (every other stub act ends well before) // round 3: the wait for the server's answer after a dig, a placement or a craft
process.env.DARWIN_CHAT_MIN_GAP_MS = '20'; // package 1: the pacer gap is small so the tests stay fast
process.env.DARWIN_WINDOW_TIMEOUT_MS = '100'; // package 1: a stuck container window gives up quickly in the tests

// ---------- the stub body ----------
const sent = []; // what the body said or whispered
const stones = new Map(); // "x,y,z" -> true: stone the stub world holds
const placed = new Map(); // round 3: "x,y,z" -> block name placed in the stub world
const inv = []; // round 3: the stub inventory, items { name, count, type }
const containers = new Map(); // "x,y,z" -> 'chest' | 'furnace': containers the stub world holds
const containerIds = { chest: 3, furnace: 4 };
let digs = 0;
// round 3: how the stub world answers. dig: 'break' (the block goes), 'refused' (the server puts it back: it stays),
// 'drop' (it goes and its drop lands in the inventory, with a dirt picked up on the way). place: 'ok', 'throw_but_placed'
// (the block stands but placeBlock throws), 'refused' (throws, nothing stands). craft: 'yield' (each run adds the
// recipe's result), 'nothing' (resolves, nothing comes)
const world = { dig: 'break', place: 'ok', craft: 'yield', sneakEcho: true }; // sneakEcho: the server echoes entity_action sneaking in the body's flags
const writes = []; // round 3: packets the body wrote to the stub client
let dismounts = 0;
function makeStubBot() {
  const b = new EventEmitter();
  b._client = new EventEmitter();
  b.version = '1.21.4';
  b._client.write = (name, params) => {
    writes.push({ name, params });
    if (name === 'entity_action' && world.sneakEcho && (params.actionId === 0 || params.actionId === 1)) {
      setTimeout(() => { b.entity.crouching = params.actionId === 0; b.emit(params.actionId === 0 ? 'entityCrouch' : 'entityUncrouch', b.entity); }, 10);
    }
  };
  b.vehicle = null;
  b.dismount = () => { dismounts++; b.vehicle = null; };
  b.loadPlugin = () => {};
  b.entity = { id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0 };
  b.entities = {}; b.players = { OfflineTest: {} };
  b.health = 20; b.food = 20; b.oxygenLevel = 20;
  b.time = { timeOfDay: 1000, day: 0, time: 1000 };
  b.inventory = new EventEmitter();
  b.inventory.items = () => inv;
  b.inventory.count = (id) => inv.filter(i => i.type === id).reduce((a, i) => a + i.count, 0);
  b.heldItem = null;
  b.registry = {
    blocksByName: { stone: { id: 1, name: 'stone', drops: [35] }, crafting_table: { id: 2, name: 'crafting_table', drops: [] }, chest: { id: 3, name: 'chest', drops: [] }, furnace: { id: 4, name: 'furnace', drops: [] } },
    itemsByName: { oak_planks: { id: 10, name: 'oak_planks' }, cobblestone: { id: 35, name: 'cobblestone' } },
    foodsByName: {}, items: { 10: { id: 10, name: 'oak_planks' }, 35: { id: 35, name: 'cobblestone' }, 27: { id: 27, name: 'dirt' } },
  };
  const addInv = (name, type, n) => { const it = inv.find(i => i.name === name); if (it) it.count += n; else inv.push({ name, type, count: n }); b.inventory.emit('updateSlot'); };
  b._addInv = addInv;
  // round 3: an empty place is air (type 0), as in a loaded chunk; stone is type 1
  b.blockAt = (v) => {
    if (!v) return null;
    const k = `${v.x},${v.y},${v.z}`;
    if (stones.has(k)) return { name: 'stone', type: 1, boundingBox: 'block', position: v };
    if (containers.has(k)) return { name: containers.get(k), type: containerIds[containers.get(k)], boundingBox: 'block', position: v };
    if (placed.has(k)) return { name: placed.get(k), type: 50, boundingBox: 'block', position: v };
    return { name: 'air', type: 0, boundingBox: 'empty', position: v };
  };
  b.findBlocks = (o) => {
    const m = o && o.matching;
    const ids = Array.isArray(m) ? m : [m];
    const out = [];
    if (ids.includes(1)) for (const k of stones.keys()) { const [x, y, z] = k.split(',').map(Number); out.push(new Vec3(x, y, z)); }
    if (ids.includes(3) || ids.includes(4)) {
      for (const [k, nm] of containers) {
        if (!ids.includes(containerIds[nm])) continue;
        const [x, y, z] = k.split(',').map(Number);
        out.push(new Vec3(x, y, z));
      }
    }
    return out;
  };
  b.dig = async (blk) => {
    await new Promise(r => setTimeout(r, 200));
    digs++;
    if (world.dig === 'refused') return; // the library resolved; the server put the block back
    stones.delete(`${blk.position.x},${blk.position.y},${blk.position.z}`);
    if (world.dig === 'drop') { addInv('dirt', 27, 1); addInv('cobblestone', 35, 1); }
  };
  b.equip = async () => {};
  b.placeBlock = async (ref, face) => {
    const t = ref.position.plus(face);
    if (world.place === 'refused') throw new Error('Server refused to place cobblestone: the block is still air');
    placed.set(`${t.x},${t.y},${t.z}`, 'cobblestone');
    if (world.place === 'throw_but_placed') throw new Error('Server did not answer the placement: timeout');
  };
  b.recipesFor = () => [{ result: { id: 10, count: 4 }, delta: [], requiresTable: false }];
  b.recipesAll = () => [];
  b.craft = async (r, count) => { if (world.craft === 'yield') addInv('oak_planks', 10, r.result.count * count); };
  // round 3: the stub pathfinder keeps a goal and counts stop() and setGoal calls; goto walks the body to the goal
  // (mode 'move'), leaves it where it stands and resolves (mode 'in_place', as the real goto does on an empty path), or
  // rejects as the real one does when the path ran out (mode 'stopped')
  b.pathfinder = {
    goal: null, moving: false, stops: 0, setGoals: [], mode: 'move',
    stop() { this.stops++; },
    isMoving() { return this.moving; },
    setGoal(g) { this.setGoals.push(g); this.goal = g; },
    setMovements() {},
    async goto(g) {
      if (this.mode === 'stopped') { const e = new Error('Path was stopped before it could be completed! Thus, the desired goal was not reached.'); e.name = 'PathStopped'; throw e; }
      if (this.mode === 'move') b.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5);
    },
  };
  b.clearControlStates = () => {}; b.setControlState = () => {};
  b.look = async () => {}; b.lookAt = async () => {};
  b.waitForChunksToLoad = async () => {};
  b.chat = (t) => sent.push({ kind: 'say', text: t });
  b.whisper = (to, t) => sent.push({ kind: 'whisper', to, text: t });
  return b;
}
const stub = makeStubBot();
let botOpts = null; require('mineflayer').createBot = (o) => { botOpts = o; return stub; };

// ---------- the stub model: each call waits until the test answers it ----------
const calls = [];
// round 3: onCall runs for every model call (a test can make things happen while the mind thinks); autoFail answers
// every call with an HTTP 500 at once
// honorAbort: the call rejects when its AbortController fires (as fetch does); false: the answer still arrives, as when
// it was already on its way at the moment of the abort
const stubModel = { onCall: null, autoFail: false, honorAbort: true };
function sseResponse(toolCalls, content) {
  const delta = {};
  if (content) delta.content = content;
  if (toolCalls && toolCalls.length) delta.tool_calls = toolCalls.map((t, i) => ({ index: i, id: 'call_' + i, function: { name: t.name, arguments: t.raw !== undefined ? t.raw : JSON.stringify(t.args) } }));
  const chunks = ['data: ' + JSON.stringify({ choices: [{ delta, finish_reason: toolCalls && toolCalls.length ? 'tool_calls' : 'stop' }] }) + '\n\n', 'data: [DONE]\n\n'];
  const enc = new TextEncoder();
  let i = 0;
  return { ok: true, body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: enc.encode(chunks[i++]) } : { done: true }) }) } };
}
global.fetch = (url, opts) => new Promise((resolve, reject) => {
  const body = JSON.parse(opts.body);
  if (opts.signal && stubModel.honorAbort) opts.signal.addEventListener('abort', () => reject(opts.signal.reason));
  const user = (body.messages || []).filter(m => m.role === 'user').map(m => m.content).join('\n');
  const call = {
    body, user,
    answer: (toolCalls, content) => resolve(sseResponse(toolCalls, content)),
    fail: () => resolve({ ok: false, status: 500, text: async () => '{"error":{"message":"offline test: model unavailable"}}' }),
  };
  calls.push(call);
  if (stubModel.onCall) stubModel.onCall(call);
  if (stubModel.autoFail) call.fail();
});

// the agent prints every event; keep the test output readable
const realLog = console.log;
console.log = (...a) => { if (typeof a[0] === 'string' && a[0].startsWith('[OfflineTest]')) return; realLog(...a); };
const A = require('./darwin-agent.js');
const eventsFile = path.join(tmpRoot, 'OfflineTest', 'events.jsonl');
const events = (type) => { try { return fs.readFileSync(eventsFile, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => !type || e.type === type); } catch (e) { return []; } };

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok   ' + name); }
  catch (e) { console.log('FAIL ' + name + '\n     ' + (e && e.message)); process.exitCode = 1; }
}

// ---------- item 3: superseding and naming the queue ----------
test('supersedeQueue drops earlier mind acts, keeps scroll steps and reflex acts', () => {
  const q = [
    { name: 'go_to', origin: 'mind', think_id: 4 },
    { name: 'mine', scroll: '2', origin: 'scroll' },
    { name: 'say', origin: 'mind', think_id: 4 },
    { name: 'run_away_from', reflex: true, origin: 'reflex' },
    { name: 'say' }, // an item without origin (old shape) counts as the mind's
  ];
  const { kept, dropped } = A.supersedeQueue(q);
  assert.deepStrictEqual(kept.map(a => a.name), ['mine', 'run_away_from']);
  assert.deepStrictEqual(dropped.map(a => a.name), ['go_to', 'say', 'say']);
});
test('describeQueue names acts in order with tags, and counts the rest', () => {
  const q = [{ name: 'go_to' }, { name: 'mine', scroll: '3' }, { name: 'say', reflex: true }, { name: 'eat' }];
  assert.strictEqual(A.describeQueue(q, 12), 'go_to, mine (scroll step 3), say (standing order), eat');
  assert.strictEqual(A.describeQueue(q, 2), 'go_to, mine (scroll step 3), and 2 more');
});

// ---------- round 2, V5: record-keeping acts are never superseded; the mind is told what was set aside ----------
test('V5 supersedeQueue with the keep set keeps write, rewrite, testament, standing_order, deliberate', () => {
  const keep = A.CFG.supersedeKeep;
  assert.deepStrictEqual([...keep], ['write', 'rewrite', 'testament', 'standing_order', 'deliberate']);
  const q = [
    { name: 'write', origin: 'mind' }, { name: 'go_to', origin: 'mind' }, { name: 'rewrite', origin: 'mind' },
    { name: 'testament', origin: 'mind' }, { name: 'standing_order', origin: 'mind' }, { name: 'reproduce', origin: 'mind' },
    { name: 'deliberate', origin: 'mind' }, { name: 'say', origin: 'mind' }, { name: 'mine', scroll: '1', origin: 'scroll' },
  ];
  const { kept, dropped } = A.supersedeQueue(q, keep);
  assert.deepStrictEqual(kept.map(a => a.name), ['write', 'rewrite', 'testament', 'standing_order', 'deliberate', 'mine']);
  assert.deepStrictEqual(dropped.map(a => a.name), ['go_to', 'reproduce', 'say']);
  assert.strictEqual(A.setAsideLine(dropped, 12), 'you gave new actions, so your body set aside 3 earlier ones it had not begun: go_to, reproduce, say');
  assert.strictEqual(A.setAsideLine([{ name: 'say' }], 12), 'you gave new actions, so your body set aside 1 earlier one it had not begun: say');
});
test('V5 queueLine shows the replace sentence only when something queued can be replaced', () => {
  const keep = A.CFG.supersedeKeep;
  const sentence = ' New actions you give now replace those you asked for earlier that have not begun, except write, rewrite, testament, standing_order and deliberate, which still run.';
  assert.strictEqual(A.queueLine([{ name: 'go_to' }, { name: 'write' }], 12, keep),
    'Your body still has 2 queued action(s) after this moment: go_to, write; their results will reach you later.' + sentence);
  assert.strictEqual(A.queueLine([{ name: 'write' }, { name: 'mine', scroll: '2' }, { name: 'say', reflex: true }], 12, keep),
    'Your body still has 3 queued action(s) after this moment: write, mine (scroll step 2), say (standing order); their results will reach you later.');
  assert.strictEqual(A.queueLine([], 12, keep), '');
});

// ---------- items 2 and 4: heard lines ----------
test('ageStr picks seconds, minutes, hours', () => {
  assert.strictEqual(A.ageStr(14000), '14s ago');
  assert.strictEqual(A.ageStr(59000), '59s ago');
  assert.strictEqual(A.ageStr(180000), '3m ago');
  assert.strictEqual(A.ageStr(2 * 3600 * 1000), '2h ago');
});
test('heardLine renders peers and the body itself, with age', () => {
  const now = 100000;
  assert.strictEqual(A.heardLine({ from: 'Osk', kind: 'say', text: 'hi', ts: now - 5000 }, now), '<Osk> said (5s ago): hi');
  assert.strictEqual(A.heardLine({ from: 'Osk', kind: 'whisper', text: 'psst', ts: now - 1000 }, now), '<Osk> whispered (1s ago): psst');
  assert.strictEqual(A.heardLine({ from: 'Osk', kind: 'teaching', text: 'dig', ts: now }, now), '<Osk> taught you (0s ago): dig');
  assert.strictEqual(A.heardLine({ from: 'Ren', self: true, kind: 'say', text: 'hello', ts: now - 2000 }, now), '<you> said (2s ago): hello');
  assert.strictEqual(A.heardLine({ from: 'Ren', self: true, kind: 'whisper', to: 'Osk', text: 'x', ts: now }, now), '<you> whispered to Osk (0s ago): x');
  assert.strictEqual(A.heardLine({ from: 'Ren', self: true, kind: 'teaching', to: 'Osk', text: 'y', ts: now }, now), '<you> taught Osk (0s ago): y');
});
test('renderHeard splits earlier from new, most recent last', () => {
  const now = 1000000;
  const heard = [
    { from: 'A', kind: 'say', text: 'too old for the window', ts: now - 900000, shown: true },
    { from: 'Osk', kind: 'say', text: 'one', ts: now - 120000, shown: true },
    { from: 'Vel', kind: 'say', text: 'two', ts: now - 30000, shown: true },
    { from: 'Osk', kind: 'say', text: 'three', ts: now - 5000, shown: false },
    { from: 'Ren', self: true, kind: 'say', text: 'four', ts: now - 1000, shown: false },
  ];
  const r = A.renderHeard(heard, now, 4);
  assert.strictEqual(r.text, [
    'Heard nearby, most recent last:',
    'Earlier, already heard:',
    '<Osk> said (2m ago): one',
    '<Vel> said (30s ago): two',
    'New since you last paid attention:',
    '<Osk> said (5s ago): three',
    '<you> said (1s ago): four',
  ].join('\n'));
  assert.strictEqual(r.window.length, 4);
  console.log('     sample render:\n' + r.text.split('\n').map(l => '       ' + l).join('\n'));
});
test('renderHeard with nothing new shows only the earlier group; with nothing heard, nothing', () => {
  const now = 50000;
  const r = A.renderHeard([{ from: 'Osk', kind: 'say', text: 'hi', ts: now - 3000, shown: true }], now, 6);
  assert.strictEqual(r.text, 'Heard nearby, most recent last:\nEarlier, already heard:\n<Osk> said (3s ago): hi');
  assert.strictEqual(A.renderHeard([], now, 6).text, '');
});
test('othersHeard leaves out the body\'s own lines (reflexes never hear them)', () => {
  const h = [{ from: 'Osk', text: 'a' }, { from: 'Ren', self: true, text: 'b' }, { from: 'Vel', text: 'c' }];
  assert.deepStrictEqual(A.othersHeard(h).map(x => x.text), ['a', 'c']);
});

// ---------- item 4: wake reasons ----------
test('chatWakeReason uses only unshown, unreasoned lines of others, newest kept', () => {
  const heard = [
    { from: 'Osk', kind: 'say', text: 'shown already', shown: true },
    { from: 'Ira', kind: 'say', text: 'in an observation the mind has not answered yet', showing: true },
    { from: 'Vel', kind: 'say', text: 'woken for already', reasoned: true },
    { from: 'Ren', kind: 'say', text: 'my own', self: true },
    { from: 'Kai', kind: 'whisper', text: 'a whisper wakes on its own' },
    { from: 'Nix', kind: 'say', text: 'new one' },
    { from: 'Tor', kind: 'say', text: 'new two' },
  ];
  const r = A.chatWakeReason(heard, 3, 300);
  assert.strictEqual(r.reason, 'you heard voices: <Nix> new one | <Tor> new two');
  assert.deepStrictEqual(r.used.map(h => h.from), ['Nix', 'Tor']);
  assert.strictEqual(A.chatWakeReason([{ from: 'Osk', kind: 'say', text: 'x', shown: true }], 3, 300), null);
});
test('chatWakeReason never cuts a message: drops older whole lines, keeps the newest whole', () => {
  const long = 'L'.repeat(250);
  const heard = [
    { from: 'Osk', kind: 'say', text: 'older line that will not fit' },
    { from: 'Vel', kind: 'say', text: long },
  ];
  const r = A.chatWakeReason(heard, 3, 100);
  assert.strictEqual(r.reason, 'you heard voices: <Vel> ' + long); // longer than 100, but whole
  assert.deepStrictEqual(r.used.map(h => h.from), ['Vel']);
});
test('fitReasons and joinReasons keep whole reasons, newest last, and mark what fell away (round 2: by count)', () => {
  const parts = ['first reason here', 'second reason', 'third'];
  const all = A.fitReasons(parts, 3);
  assert.deepStrictEqual(all, { kept: parts, dropped: 0 });
  assert.strictEqual(A.joinReasons(all.kept, all.dropped), 'first reason here; second reason; third');
  const tight = A.fitReasons(parts, 2);
  assert.deepStrictEqual(tight, { kept: ['second reason', 'third'], dropped: 1 });
  assert.strictEqual(A.joinReasons(tight.kept, tight.dropped), '(and earlier reasons) second reason; third');
  const one = A.fitReasons(['x'.repeat(400)], 1);
  assert.strictEqual(one.kept[0].length, 400); // the newest reason is never cut
  assert.deepStrictEqual(A.fitReasons(['a', 'b'], 0), { kept: ['b'], dropped: 1 }); // at least the newest, always
});

// ---------- round 2, V6: nothing the mind is given depends on how long a name is ----------
test('V6 chatWakeReason fits the same lines for Osk and for Agent_01 (names are not budgeted)', () => {
  const texts = ['a'.repeat(90), 'b'.repeat(90), 'c'.repeat(90)];
  const mk = (name) => texts.map(t => ({ from: name, kind: 'say', text: t }));
  const budget = 18 + 90 + 3 + 90 + 3 + 90; // head plus the three texts and two separators: exactly fits
  for (const max of [budget, budget - 1, 100]) {
    const short = A.chatWakeReason(mk('Osk'), 3, max);
    const long = A.chatWakeReason(mk('Agent_01'), 3, max);
    assert.strictEqual(short.used.length, long.used.length, 'max ' + max);
  }
  assert.strictEqual(A.chatWakeReason(mk('Agent_01'), 3, budget).used.length, 3);
  assert.strictEqual(A.chatWakeReason(mk('Agent_01'), 3, budget - 1).used.length, 2);
});
test('V6 fitReasons keeps the same number of reasons whatever names they carry', () => {
  const r = (n) => [`you heard that ${n} was slain by Zombie`, `a voice reached only you: ${n} whispered: "hi"`, `you were hurt by ${n}; your health is now 9 of 20`, `standing order 1 fired: "${n} comes near"`];
  assert.strictEqual(A.fitReasons(r('Osk'), 3).kept.length, A.fitReasons(r('Agent_01_long_nm'), 3).kept.length);
});
test('V6 heard_from matches the whole name, case ignored, never a part of a name', () => {
  const h = (from, text) => ({ from, text: text || 'hello there' });
  assert.strictEqual(A.heardFromMatch(h('Agent_1'), 'Agent_1'), true);
  assert.strictEqual(A.heardFromMatch(h('Agent_10'), 'Agent_1'), false);
  assert.strictEqual(A.heardFromMatch(h('agent_1'), ' AGENT_1 '), true);
  assert.strictEqual(A.heardFromMatch(h('Oskar'), 'Osk'), false);
  assert.strictEqual(A.heardFromMatch(h('Osk', 'come HERE now'), 'osk', 'here'), true);
  assert.strictEqual(A.heardFromMatch(h('Osk', 'go away'), 'osk', 'here'), false);
  assert.strictEqual(A.heardFromMatch(h('Vel'), 'anyone'), true);
  assert.strictEqual(A.heardFromMatch(h('Vel'), undefined), true); // no name: anyone, as before
});
test('W4 splitSpeech cuts at the last space that fits, never above the cap; text within the cap is one part as given', () => {
  const words = Array.from({ length: 120 }, (_, i) => 'word' + i).join(' ');
  for (const max of [A.WHISPER_TEXT_MAX, A.TEACH_TEXT_MAX]) {
    const parts = A.splitSpeech(words, max);
    assert.ok(parts.length > 1 && parts.every(p => p.length <= max && p.length > 0), 'max ' + max);
    assert.strictEqual(parts.join(' '), words, 'no word lost or cut');
  }
  assert.deepStrictEqual(A.splitSpeech('  short, kept as given ', 233), ['  short, kept as given ']);
  const oneLong = 'x'.repeat(500);
  assert.deepStrictEqual(A.splitSpeech(oneLong, 233).map(p => p.length), [233, 233, 34]); // one word over the cap: cut at the cap
});
test('V6 whisper and teach caps leave room for the longest name, so the split never depends on the hearer', () => {
  assert.strictEqual(A.WHISPER_TEXT_MAX, 233);
  assert.strictEqual(A.TEACH_TEXT_MAX, 222);
  const longest = 'x'.repeat(16);
  assert.ok(('/tell ' + longest + ' ').length + A.WHISPER_TEXT_MAX <= 256);
  assert.ok(('/tell ' + longest + ' [teaching] ').length + A.TEACH_TEXT_MAX <= 256);
});

// ---------- item 5: death notices ----------
test('parseDeathNotice reads broadcasts, never chat lines', () => {
  const tab = ['Osk', 'Agent_04', 'Vel'];
  assert.deepStrictEqual(A.parseDeathNotice('Osk was slain by Zombie', tab), { who: 'Osk', text: 'Osk was slain by Zombie' });
  assert.deepStrictEqual(A.parseDeathNotice('Agent_04 drowned', tab), { who: 'Agent_04', text: 'Agent_04 drowned' });
  assert.strictEqual(A.parseDeathNotice('<Osk> died laughing at that', tab), null);
  assert.strictEqual(A.parseDeathNotice('<Osk> drowned in work', tab), null);
  assert.strictEqual(A.parseDeathNotice('You died!', tab), null);
  assert.strictEqual(A.parseDeathNotice('Osk joined the game', tab), null);
  assert.strictEqual(A.parseDeathNotice('', tab), null);
});
// ---------- round 2, V7: the vanilla 1.21 death message set; the first word must be a player on the tab list ----------
test('V7 parseDeathNotice takes the 1.21 death messages, with while and whilst endings', () => {
  const tab = new Set(['Osk', 'Agent_01']);
  const lines = [
    'Osk was slain by Zombie', 'Osk was slain by Agent_01 using [Iron Sword]', 'Osk was shot by Skeleton', 'Osk was fireballed by Blaze',
    'Osk was pummeled by Agent_01', 'Osk was stung to death', 'Osk was stung to death by Bee', 'Osk was obliterated by a sonically-charged shriek',
    'Osk was obliterated by a sonically-charged shriek whilst trying to escape Warden', 'Osk was impaled by Drowned', 'Osk was impaled on a stalagmite',
    'Osk was skewered by a falling stalactite', 'Osk was squashed by a falling anvil', 'Osk was squashed by a falling block', 'Osk was squished too much',
    'Osk was pricked to death', 'Osk walked into a cactus while trying to escape Zombie', 'Osk was poked to death by a sweet berry bush',
    'Osk drowned', 'Osk drowned whilst trying to escape Drowned', 'Osk experienced kinetic energy', 'Osk blew up', 'Osk was blown up by Creeper',
    'Osk was killed by [Intentional Game Design]', 'Osk hit the ground too hard', 'Osk hit the ground too hard whilst trying to escape Spider',
    'Osk fell from a high place', 'Osk fell off a ladder', 'Osk fell off some vines', 'Osk fell off scaffolding', 'Osk fell while climbing',
    'Osk fell out of the world', 'Osk fell too far and was finished by Zombie', 'Osk was doomed to fall', 'Osk was doomed to fall by Agent_01',
    "Osk didn't want to live in the same world as Agent_01", 'Osk left the confines of this world', 'Osk went up in flames',
    'Osk walked into fire while fighting Zombie', 'Osk burned to death', 'Osk was burned to a crisp while fighting Blaze', 'Osk was burnt to a crisp whilst fighting Blaze',
    'Osk tried to swim in lava', 'Osk tried to swim in lava to escape Zombie', 'Osk discovered the floor was lava', 'Osk walked into the danger zone due to Magma Cube',
    'Osk was struck by lightning', 'Osk was struck by lightning whilst fighting Zombie', 'Osk was killed by magic', 'Osk was killed by Witch using magic',
    'Osk was killed by even more magic', 'Osk was killed while trying to hurt Guardian', 'Osk was killed whilst trying to hurt Guardian', 'Osk was killed',
    'Osk froze to death', 'Osk was frozen to death by Stray', 'Osk starved to death', 'Osk starved to death whilst fighting Zombie',
    'Osk suffocated in a wall', 'Osk suffocated in a wall whilst fighting Zombie', 'Osk withered away', 'Osk withered away whilst fighting Wither',
    'Osk was roasted in dragon\'s breath', 'Osk was smashed by Agent_01', 'Osk went off with a bang', 'Osk died', 'Osk died because of Zombie',
    'Agent_01 was slain by Osk',
  ];
  for (const l of lines) assert.ok(A.parseDeathNotice(l, tab), 'not read as a death: ' + l);
  console.log(`     ${lines.length} vanilla death lines read as deaths`);
});
test('V7 parseDeathNotice refuses chat lines, unknown first words and ordinary system lines', () => {
  const tab = new Set(['Osk', 'Agent_01']);
  for (const l of ['<Osk> I fell off a ladder', '<Agent_01> drowned in work', 'Stranger was slain by Zombie', 'Server fell silent',
    'Osk joined the game', 'Osk left the game', 'Osk has made the advancement [Stone Age]', 'Osk whispers to you: died', 'Oskar drowned', 'Osk fellow travellers']) {
    assert.strictEqual(A.parseDeathNotice(l, tab), null, 'read as a death: ' + l);
  }
  assert.strictEqual(A.parseDeathNotice('Osk drowned'), null); // no tab list: no death
});
test('renderNews shows unseen news once, as News lines', () => {
  const now = 100000;
  const news = [
    { text: 'Osk was slain by Zombie', ts: now - 12000, shown: true },
    { text: 'Vel drowned', ts: now - 4000, shown: false },
  ];
  const r = A.renderNews(news, now, 6);
  assert.strictEqual(r.text, 'News: Vel drowned (4s ago)');
  assert.strictEqual(r.window.length, 1);
});

// ---------- item 6: speech dedup ----------
test('speechDedup refuses the same words within the window, allows them after it', () => {
  const h = new Map();
  const k = A.speechKey('say', null, '  Daybreak. Time to dig.  ');
  assert.strictEqual(k, 'say::Daybreak. Time to dig.');
  assert.strictEqual(A.speechDedup(h, k, 1000, 30000).dup, false);
  h.set(k, 1000);
  assert.deepStrictEqual(A.speechDedup(h, k, 20000, 30000), { dup: true, agoMs: 19000 });
  assert.strictEqual(A.speechDedup(h, k, 31000, 30000).dup, false);
  assert.strictEqual(A.speechDedup(h, A.speechKey('whisper', 'Osk', 'Daybreak. Time to dig.'), 2000, 30000).dup, false);
  A.pruneEmitHistory(h, 31000, 30000);
  assert.strictEqual(h.size, 0);
});

// ---------- item 10: own death line ----------
test('isOwnDeathLine matches the exact leading name only', () => {
  assert.strictEqual(A.isOwnDeathLine('Agent_1 was slain by Zombie', 'Agent_1'), true);
  assert.strictEqual(A.isOwnDeathLine('Agent_10 was slain by Zombie', 'Agent_1'), false);
  assert.strictEqual(A.isOwnDeathLine('Osk was slain by Agent_1', 'Agent_1'), false);
  assert.strictEqual(A.isOwnDeathLine('<Agent_1> I almost died', 'Agent_1'), false);
  assert.strictEqual(A.isOwnDeathLine('Agent_1 joined the game', 'Agent_1'), false);
  assert.strictEqual(A.isOwnDeathLine('Ren drowned', 'Ren'), true);
  assert.strictEqual(A.isOwnDeathLine('Ren tried to swim in lava', 'Ren'), true); // round 2: the full death message set
  assert.strictEqual(A.isOwnDeathLine('Ren experienced kinetic energy', 'Ren'), true);
});
// ---------- round 3, W11: deaths by translate key ----------
const ChatMessage = require('prismarine-chat')('1.21.4'); // the class mineflayer hands to the 'message' event
test('W11 classifyDeathMessage reads the death key and its first argument; the English patterns only without a key', () => {
  const tab = ['Osk'];
  const slain = new ChatMessage({ translate: 'death.attack.mob', with: [{ text: 'Osk' }, { translate: 'entity.minecraft.zombie' }] });
  assert.deepStrictEqual(A.classifyDeathMessage(slain, tab), { who: 'Osk', text: 'Osk was slain by Zombie', key: 'death.attack.mob', via: 'translate' });
  // not on the tab list (yet): the key still says it is a death; the English path would refuse it
  const fell = new ChatMessage({ translate: 'death.fell.accident.generic', with: [{ text: 'Agent_01' }] });
  assert.deepStrictEqual(A.classifyDeathMessage(fell, tab), { who: 'Agent_01', text: 'Agent_01 fell from a high place', key: 'death.fell.accident.generic', via: 'translate' });
  assert.strictEqual(A.parseDeathNotice('Agent_01 fell from a high place', tab), null);
  // wrapped once in an empty text component
  const wrapped = new ChatMessage({ text: '', extra: [{ translate: 'death.attack.drown', with: [{ text: 'Osk' }] }] });
  assert.strictEqual(A.classifyDeathMessage(wrapped, tab).via, 'translate');
  // speech is never a death, whatever it says: it has its own key
  const chat = new ChatMessage({ translate: 'chat.type.text', with: [{ text: 'Osk' }, { text: 'drowned in work' }] });
  assert.strictEqual(chat.toString(), '<Osk> drowned in work');
  assert.strictEqual(A.classifyDeathMessage(chat, tab), null);
  assert.strictEqual(A.classifyDeathMessage(new ChatMessage({ translate: 'multiplayer.player.joined', with: [{ text: 'Osk' }] }), tab), null);
  // no key at all: the English patterns, with the tab list rule
  assert.deepStrictEqual(A.classifyDeathMessage(new ChatMessage({ text: 'Osk drowned' }), tab), { who: 'Osk', text: 'Osk drowned', key: null, via: 'pattern' });
  assert.strictEqual(A.classifyDeathMessage('Osk was slain by Zombie', tab).via, 'pattern');
  assert.strictEqual(A.classifyDeathMessage('Stranger was slain by Zombie', tab), null);
  // own death by key: exactly the own name
  assert.strictEqual(A.isOwnDeathLine(new ChatMessage({ translate: 'death.attack.mob', with: [{ text: 'Agent_1' }, { text: 'Zombie' }] }), 'Agent_1'), true);
  assert.strictEqual(A.isOwnDeathLine(new ChatMessage({ translate: 'death.attack.mob', with: [{ text: 'Agent_10' }, { text: 'Zombie' }] }), 'Agent_1'), false);
  assert.strictEqual(A.isOwnDeathLine(new ChatMessage({ translate: 'death.attack.player', with: [{ text: 'Osk' }, { text: 'Agent_1' }] }), 'Agent_1'), false);
});
// ---------- round 2, V7: an order error is logged once per order and message ----------
test('V7 firstSighting: once per owner and key', () => {
  const seen = new WeakMap();
  const o1 = {}, o2 = {};
  assert.strictEqual(A.firstSighting(seen, o1, 'eval: boom'), true);
  assert.strictEqual(A.firstSighting(seen, o1, 'eval: boom'), false);
  assert.strictEqual(A.firstSighting(seen, o1, 'eval: other'), true);
  assert.strictEqual(A.firstSighting(seen, o2, 'eval: boom'), true);
});
// ---------- round 2, V2: the plan for reasons held during a think ----------
test('V2 heldReasonsPlan', () => {
  const base = { pending: 1, thinking: false, deathWindow: false, respawnPending: false, bodyBusy: false, emptyStreak: 1 };
  assert.strictEqual(A.heldReasonsPlan({ ...base, pending: 0 }), 'none');
  assert.strictEqual(A.heldReasonsPlan({ ...base, thinking: true }), 'none');
  assert.strictEqual(A.heldReasonsPlan(base), 'now');
  assert.strictEqual(A.heldReasonsPlan({ ...base, emptyStreak: 2 }), 'wait_idle');
  assert.strictEqual(A.heldReasonsPlan({ ...base, bodyBusy: true }), 'now'); // round 3, W3: a busy body does not make them wait
  assert.strictEqual(A.heldReasonsPlan({ ...base, bodyBusy: true, emptyStreak: 2 }), 'wait_idle');
  assert.strictEqual(A.heldReasonsPlan({ ...base, deathWindow: true, respawnPending: true }), 'wait_respawn');
  assert.strictEqual(A.heldReasonsPlan({ ...base, respawnPending: true, bodyBusy: true, emptyStreak: 5 }), 'now');
});
// ---------- round 2, V4: tool calls checked against the schema ----------
test('W6 orderHoldWhy: hold while the own act runs; the least interval only for speech orders', () => {
  assert.strictEqual(A.orderHoldWhy(true, false, 99999, 3000), 'own act still queued or running');
  assert.strictEqual(A.orderHoldWhy(true, true, 99999, 3000), 'own act still queued or running');
  assert.strictEqual(A.orderHoldWhy(false, false, 10, 3000), null); // a moving order whose act ended fires at once
  assert.strictEqual(A.orderHoldWhy(false, true, 10, 3000), 'least interval for a speech order');
  assert.strictEqual(A.orderHoldWhy(false, true, 3000, 3000), null);
});
test('V4 toolCallProblems names unknown tools, unknown and missing arguments', () => {
  assert.strictEqual(A.toolCallProblems('say', { text: 'hi' }), null);
  assert.deepStrictEqual(A.toolCallProblems('say', { text: 'hi', loud: true }), { unknown_args: ['loud'], missing_args: [] });
  assert.deepStrictEqual(A.toolCallProblems('whisper', { text: 'hi' }), { unknown_args: [], missing_args: ['to'] });
  assert.deepStrictEqual(A.toolCallProblems('fly_to_moon', {}), { unknown_tool: true });
});
test('the probe use (plain require) still returns before any bot is made', () => {
  const r = spawnSync(process.execPath, ['-e', "const m = require('./darwin-agent.js'); console.log(JSON.stringify({ tools: m.TOOLS.length, state: 'state' in m }))"], {
    cwd: __dirname, env: { ...process.env, DARWIN_OFFLINE_BODY: '' }, encoding: 'utf8', timeout: 20000,
  });
  const out = JSON.parse(String(r.stdout).trim().split('\n').pop());
  // 2026-12-05: explore + mutual-choice bonds + procedures + sandboxed behaviors -> 40 tools
  assert.deepStrictEqual(out, { tools: 40, state: false });
});

// ---------- item 7: founding ring ----------
test('ringIndex: slots give 12 distinct places; the fallback equals the old name hash', () => {
  const names = ['Ren', 'Osk', 'Vel', 'Nix', 'Tor', 'Wen', 'Kai', 'Iri', 'Dhu', 'Pel', 'Ser', 'Ash'];
  const bySlot = names.map((n, i) => A.ringIndex(String(i), n, 12));
  assert.ok(bySlot.every(r => r.source === 'slot'));
  assert.strictEqual(new Set(bySlot.map(r => r.index)).size, 12);
  const oldHash = (name) => { let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) & 0x7fffffff; return h % 12; };
  for (const n of names) assert.deepStrictEqual(A.ringIndex('', n, 12), { index: oldHash(n), source: 'name_hash' });
  const byHash = names.map(n => A.ringIndex('', n, 12).index);
  const labels = names.map((n, i) => 'Agent_' + String(i + 1).padStart(2, '0'));
  const byHashLabels = labels.map(n => A.ringIndex('', n, 12).index);
  console.log(`     distinct places by old name hash: names ${new Set(byHash).size} of 12, Agent_01..12 ${new Set(byHashLabels).size} of 12; by slot: 12 of 12`);
  assert.deepStrictEqual(A.ringIndex('13', 'Ren', 12), { index: 1, source: 'slot' });
  assert.strictEqual(A.ringIndex('x', 'Ren', 12).source, 'name_hash');
});

// ---------- part 2: the body on the stub (think, wake, pump and the order tick run for real) ----------
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await sleep(20); }
}
async function nextCall(n, ms) { await waitFor(() => calls.length >= n, ms || 3000, 'model call ' + n); return calls[n - 1]; }
async function atest(name, fn) {
  try { await fn(); passed++; console.log('ok   ' + name); }
  catch (e) { console.log('FAIL ' + name + '\n     ' + (e && e.message)); process.exitCode = 1; }
}
const S = A.state;
const settle = async () => { await waitFor(() => !S.thinking && !S.executing && S.queue.length === 0, 8000, 'the body to settle'); };

(async () => {
  await atest('V2 a reason that came during an empty think is consumed; after two empty thinks the idle wake carries it', async () => {
    const c1 = A.wake('first reason') || await nextCall(1);
    A.wake('second reason, arrived during the think');
    assert.strictEqual(S.pendingReasons.length, 1);
    c1.answer([], 'I wait.');
    const c2 = await nextCall(2);
    assert.ok(c2.user.includes('You wake because: second reason, arrived during the think.'), c2.user.slice(0, 120));
    A.wake('third reason');
    c2.answer([], 'still waiting');
    await sleep(300);
    assert.strictEqual(calls.length, 2, 'no third think right after two empty ones');
    assert.strictEqual(S.emptyStreak, 2);
    assert.deepStrictEqual(S.pendingReasons, ['third reason']);
    assert.ok(events('reasons_held').some(e => e.plan === 'wait_idle'));
    S.lastThinkEnd = Date.now() - A.CFG.idleWakeMs - 1;
    A.idleWakeTick();
    const c3 = await nextCall(3);
    assert.ok(c3.user.includes('You wake because: third reason.'), c3.user.slice(0, 120));
    assert.ok(!c3.user.includes('nothing has changed'));
    c3.answer([], '');
    await settle();
    S.emptyStreak = 0;
  });

  await atest('V7 heard lines count as already heard only after the mind answered', async () => {
    S.heard.push({ id: 900, from: 'Osk', kind: 'say', text: 'are you there', ts: Date.now(), shown: false, reasoned: true });
    A.wake('check the heard lines');
    const c = await nextCall(4);
    assert.ok(c.user.includes('New since you last paid attention:\n<Osk> said'));
    assert.strictEqual(S.heard[S.heard.length - 1].showing, true);
    c.fail();
    await waitFor(() => !S.thinking, 3000, 'the failed think');
    assert.strictEqual(S.heard[S.heard.length - 1].shown, false, 'new again after a model error');
    assert.ok(events('shown_reverted').some(e => e.heard_ids.includes(900)));
    A.wake('again');
    const c2 = await nextCall(5);
    assert.ok(c2.user.includes('New since you last paid attention:\n<Osk> said'), 'shown as new once more');
    c2.answer([], '');
    await settle();
    assert.strictEqual(S.heard[S.heard.length - 1].shown, true);
    S.emptyStreak = 0;
  });

  await atest('V1 a death during a think discards its acts; nothing wakes the mind before the respawn wake', async () => {
    stubModel.honorAbort = false; // round 3: the answer arrives although the call was cut off (it was already on its way)
    A.wake('before the fall');
    const c = await nextCall(6);
    stub.health = 0; stub.emit('death');
    c.answer([{ name: 'say', args: { text: 'words for the fallen body' } }, { name: 'go_to', args: { x: 1, y: 64, z: 1 } }]);
    await waitFor(() => !S.thinking, 3000, 'the discarded think');
    await sleep(100);
    assert.strictEqual(S.queue.length, 0);
    assert.ok(!sent.some(x => x.text === 'words for the fallen body'));
    const d = events('think_discarded_after_death').pop();
    assert.ok(d && d.tool_calls.length === 2 && d.tool_calls[0].args.text === 'words for the fallen body' && d.tool_calls[1].args.x === 1);
    A.wake('a voice while the body lies dead');
    // a health_below order would fire at health 0 and its act would run on the respawned body: no order fires now
    S.orders.push({ when_text: 'my health is low', then_text: 'say help', when: { condition: 'health_below', value: 5 }, then: { name: 'say', args: { text: 'help me' } }, armed: true });
    A.orderTick(); A.orderTick();
    await sleep(100);
    assert.ok(!sent.some(x => x.text === 'help me') && S.queue.length === 0, 'no standing order fires between the death and the respawn wake');
    S.orders.length = 0;
    assert.strictEqual(calls.length, 6, 'no thought between the death and the respawn wake');
    stub.health = 20; stub.emit('respawn');
    const c2 = await nextCall(7, 5000);
    assert.ok(c2.user.includes('You wake because: a voice while the body lies dead; you died. you stand again'), c2.user.slice(0, 160));
    c2.answer([], '');
    await settle();
    stubModel.honorAbort = true;
  });

  await atest('V1 and V2 a respawn during a think: the old answer is thrown away and the respawn wake follows at once', async () => {
    stubModel.honorAbort = false;
    A.wake('before the second fall');
    const c = await nextCall(8);
    stub.health = 0; stub.emit('death');
    stub.health = 20; stub.emit('respawn');
    await waitFor(() => S.respawnWoke, 4000, 'the respawn wake');
    assert.strictEqual(calls.length, 8);
    assert.ok(S.pendingReasons.some(r => r.startsWith('you died.')));
    // more reasons than the cap arrive after the respawn wake, while the old thought still runs: the respawn wake stays
    for (let k = 1; k <= A.CFG.reasonMaxParts + 1; k++) A.wake('later reason ' + k);
    assert.ok(S.pendingReasons.some(r => r.startsWith('you died.')), 'the respawn wake is never the reason that falls away');
    c.answer([{ name: 'say', args: { text: 'too late to say' } }]);
    const c2 = await nextCall(9);
    assert.ok(c2.user.includes('You wake because: (and earlier reasons) you died. you stand again'), c2.user.slice(0, 160));
    assert.ok(c2.user.includes('later reason ' + (A.CFG.reasonMaxParts + 1)));
    assert.ok(!sent.some(x => x.text === 'too late to say'));
    c2.answer([], '');
    await settle();
    stubModel.honorAbort = true;
  });

  await atest('V3 a speech order does not abort a running mine; a moving order does; one order fires at most once per interval', async () => {
    for (const k of ['1,64,0', '2,64,0', '3,64,0']) stones.set(k, true);
    digs = 0;
    const now = Date.now();
    S.queue.push({ name: 'mine', args: { target: 'stone', count: 3 }, origin: 'mind', think_id: 77, decided_ts: now, ts: now, life: S.deathCount });
    A.pump();
    await waitFor(() => digs >= 1, 3000, 'the first dig');
    const tokenBefore = S.runToken;
    const order = { when_text: 'it is day', then_text: 'say good day', when: { condition: 'is_day' }, then: { name: 'say', args: { text: 'good day to all' } }, armed: true };
    S.orders.push(order);
    A.orderTick();
    await waitFor(() => sent.some(x => x.text === 'good day to all'), 3000, 'the order to speak');
    assert.strictEqual(S.runToken, tokenBefore, 'the run token did not change');
    const cw = await nextCall(10, 8000); // the "last thing" wake after the mine
    const mineAct = events('act').filter(e => e.name === 'mine').pop();
    assert.ok(mineAct && mineAct.said.startsWith('you dug 3 of the 3 stone') && mineAct.pulled_away === false && mineAct.think_id === 77, JSON.stringify(mineAct));
    const sayAct = events('act').filter(e => e.name === 'say' && e.origin === 'reflex').pop();
    assert.ok(sayAct && sayAct.path === 'reflex_speech' && sayAct.order === S.orders.length);
    assert.ok(events('emit').some(e => e.text === 'good day to all' && e.origin === 'reflex'));
    cw.answer([], '');
    await settle();
    // the condition flickers: false (re-arms), true again within the least interval (held, not fired)
    const fires = () => S.results.filter(r => r.said.startsWith(`[standing order ${S.orders.length}] `)).length + events('result').filter(e => e.said.startsWith(`[standing order ${S.orders.length}] `)).length;
    const before = fires();
    stub.time.timeOfDay = 14000; A.orderTick();
    stub.time.timeOfDay = 1000; A.orderTick(); A.orderTick();
    assert.strictEqual(fires(), before, 'no second fire within the least interval');
    assert.ok(events('order_fire_held').length >= 1);
    S.orders.length = 0;
    // an order that moves the body still interrupts
    const t2 = S.runToken;
    S.orders.push({ when_text: 'it is day', then_text: 'look north', when: { condition: 'is_day' }, then: { name: 'look', args: { direction: 'north' } }, armed: true });
    A.orderTick();
    assert.strictEqual(S.runToken, t2 + 1, 'a moving order aborts the running act');
    const cw2 = await nextCall(11, 3000);
    cw2.answer([], '');
    S.orders.length = 0;
    await settle();
  });

  await atest('V7 go_toward answers with a sentence', async () => {
    stub.entities[5] = { id: 5, username: 'Osk', type: 'player', name: 'player', position: new Vec3(4, 64, 4) };
    const r = await A.INTENTS.go_toward({ kind: 'Osk' });
    assert.strictEqual(r.said, 'you went to Osk; you stand at 4, 64, 4'); // round 3: the stub goto now walks the body there
    delete stub.entities[5];
  });

  await atest('V4 every event and turns record carries the run id; acts and drops carry decision times', async () => {
    const all = events();
    assert.ok(all.length > 0 && all.every(e => e.run_id === A.RUN_ID));
    const turns = fs.readFileSync(path.join(tmpRoot, 'OfflineTest', 'turns.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.ok(turns.every(t => t.run_id === A.RUN_ID));
    assert.ok(turns.some(t => t.discarded_after_death === true));
    const ch = events('code_hash')[0];
    assert.ok(/^[0-9a-f]{64}$/.test(ch.mineflayer_entities_js_sha256) && /^[0-9a-f]{64}$/.test(ch.node_modules_package_lock_sha256));
    const act = events('act').find(e => e.name === 'mine');
    for (const k of ['origin', 'think_id', 'decided_ts', 'queued_ts', 'start_ts', 'dur_ms', 'timed_out', 'pulled_away', 'said']) assert.ok(k in act, k);
  });

  // ---------- round 3 ----------
  // call numbers from here on are counted from the calls made so far, so a new test never renumbers the ones above
  const callAfter = async (base, k, ms) => nextCall(base + (k || 1), ms);

  await atest('W1 results shown to a thought that was not answered are given back, in order, for the next observation', async () => {
    S.results.length = 0;
    S.results.push({ said: 'W1 first thing the body felt', ts: Date.now() }, { said: 'W1 second thing', ts: Date.now() });
    const base = calls.length;
    A.wake('W1 a wake whose thought fails');
    const c = await callAfter(base, 1);
    assert.ok(c.user.includes('- W1 first thing the body felt\n- W1 second thing'));
    assert.strictEqual(S.results.length, 0, 'the observation took them');
    S.results.push({ said: 'W1 came in while the mind thought', ts: Date.now() });
    c.fail();
    await waitFor(() => !S.thinking, 3000, 'the failed think');
    assert.deepStrictEqual(S.results.map(r => r.said), ['W1 first thing the body felt', 'W1 second thing', 'W1 came in while the mind thought']);
    assert.ok(events('results_restored').some(e => e.count === 2));
    A.wake('W1 again');
    const c2 = await callAfter(base, 2);
    assert.ok(c2.user.includes('- W1 first thing the body felt\n- W1 second thing\n- W1 came in while the mind thought'), c2.user.slice(-300));
    c2.answer([], '');
    await settle();
    assert.strictEqual(S.results.length, 0, 'an answered thought keeps what it took');
    S.emptyStreak = 0;
  });

  await atest('W2 a second death while the world loads after a respawn: no thought on the dead body, the second respawn wakes', async () => {
    await settle();
    const base = calls.length;
    stub.health = 0; stub.emit('death');
    stub.health = 20; stub.emit('respawn'); // its handler now waits 800 ms and the chunks
    await sleep(300);
    stub.health = 0; stub.emit('death'); // the second death falls inside that wait
    await sleep(900); // the first handler has finished waiting
    assert.strictEqual(calls.length, base, 'no thought started for the first respawn after the second death');
    assert.strictEqual(S.respawnWoke, false);
    assert.ok(events('respawn_wake_skipped').some(e => e.via === 'respawn_event' && e.why === 'died again before this wake'));
    A.respawnFallbackTick(); // the fallback never wakes a dead body
    await sleep(50);
    assert.strictEqual(calls.length, base);
    stub.health = 20; stub.emit('respawn');
    const c = await callAfter(base, 1, 4000);
    assert.ok(c.user.includes('you died. you stand again'), c.user.slice(0, 160));
    assert.strictEqual(events('respawn').pop().via, 'respawn_event');
    c.answer([], '');
    await settle();
  });

  await atest('W2 the 4 s fallback waits for a respawn handler that is loading the world, and wakes when no respawn came', async () => {
    const base = calls.length;
    stub.health = 0; stub.emit('death');
    stub.health = 20; stub.emit('respawn');
    A.respawnFallbackTick(); // a handler is still waiting: the fallback leaves the wake to it
    await sleep(200);
    assert.strictEqual(calls.length, base);
    const c = await callAfter(base, 1, 4000);
    assert.strictEqual(events('respawn').pop().via, 'respawn_event');
    c.answer([], '');
    await settle();
    stub.health = 0; stub.emit('death');
    stub.health = 20; // the server sent health but no respawn packet
    A.respawnFallbackTick();
    const c2 = await callAfter(base, 2, 3000);
    assert.ok(c2.user.includes('you died. you stand again'));
    assert.strictEqual(events('respawn').pop().via, 'fallback');
    c2.answer([], '');
    await settle();
  });

  await atest('W3 a reason held during a think is delivered right after it, even while the body is busy', async () => {
    await settle();
    S.emptyStreak = 0;
    for (const k of ['1,64,0', '2,64,0', '3,64,0']) stones.set(k, true);
    const now = Date.now();
    S.queue.push({ name: 'mine', args: { target: 'stone', count: 3 }, origin: 'mind', think_id: 78, decided_ts: now, ts: now, life: S.deathCount });
    A.pump();
    const base = calls.length;
    A.wake('W3 a look around while the body digs');
    const c = await callAfter(base, 1);
    A.wake('a voice reached only you: Osk whispered: "W3 come here"');
    assert.strictEqual(S.pendingReasons.length, 1);
    c.answer([], 'let the body dig');
    const c2 = await callAfter(base, 2, 1000);
    assert.ok(S.executing, 'the mine is still running: the held whisper did not wait for it');
    assert.ok(c2.user.includes('You wake because: a voice reached only you: Osk whispered: "W3 come here".'), c2.user.slice(0, 160));
    c2.answer([], '');
    const c3 = await callAfter(base, 3, 8000); // the "last thing" wake after the mine
    assert.ok(c3.user.includes('your body has finished the last thing you asked of it'));
    c3.answer([], '');
    await settle();
    S.emptyStreak = 0;
  });

  await atest('W3 a model that always errors, with a reason arriving during every think, makes at most two thinks', async () => {
    await settle();
    S.emptyStreak = 0;
    const base = calls.length;
    let k = 0;
    stubModel.onCall = () => { A.wake('W3 a reason during a failing think ' + (++k)); };
    stubModel.autoFail = true;
    A.wake('W3 start of the failing run');
    await sleep(600);
    stubModel.onCall = null; stubModel.autoFail = false;
    assert.strictEqual(calls.length - base, 2, 'two thinks, then the held reasons wait for the idle wake');
    assert.ok(events('reasons_held').some(e => e.plan === 'wait_idle' && e.empty_streak === 2));
    S.pendingReasons.length = 0; S.pendingDropped = 0; S.emptyStreak = 0;
  });

  await atest('W4 a long whisper and a long teaching go out in parts, each teaching part marked, one emit per part', async () => {
    stub.entities[6] = { id: 6, username: 'Osk', type: 'player', name: 'player', position: new Vec3(2, 64, 0) };
    const text = Array.from({ length: 90 }, (_, i) => 'w' + i).join(' ') + ' ' + 'tail'.repeat(40); // about 600 characters
    const ctx = { name: 'whisper', origin: 'mind', think_id: 501, decided_ts: Date.now(), ts: Date.now(), life: S.deathCount };
    const before = sent.length;
    const r = await A.INTENTS.whisper({ to: 'Osk', text }, ctx);
    const out = sent.slice(before);
    assert.ok(out.length >= 3 && out.every(x => x.kind === 'whisper' && x.to === 'Osk' && x.text.length <= A.WHISPER_TEXT_MAX), JSON.stringify(out.map(x => x.text.length)));
    assert.ok(r.ok === true && r.said.endsWith(`(in ${out.length} parts)`), r.said);
    const em = events('emit').filter(e => e.think_id === 501);
    assert.deepStrictEqual(em.map(e => [e.part, e.parts]), out.map((x, i) => [i + 1, out.length]));
    assert.strictEqual(em.map(e => e.text).join(''), out.map(x => x.text).join(''));
    const tctx = { ...ctx, name: 'teach', think_id: 502 };
    const b2 = sent.length;
    const r2 = await A.INTENTS.teach({ to: 'Osk', text }, tctx);
    const out2 = sent.slice(b2);
    assert.ok(out2.length >= 3 && out2.every(x => x.text.startsWith('[teaching] ') && x.text.length <= A.WHISPER_TEXT_MAX), JSON.stringify(out2.map(x => x.text.slice(0, 12))));
    assert.ok(r2.ok === true && r2.said.startsWith('you taught Osk: "'));
    assert.strictEqual(events('emit').filter(e => e.think_id === 502).length, out2.length);
    assert.ok(!events('emit_refused').some(e => e.think_id === 501 || e.think_id === 502));
    const self = S.heard.filter(h => h.self && h.text === text);
    assert.strictEqual(self.length, 2, 'the body hears each line once, whole');
    const bSay = sent.length;
    const sayText = 's'.repeat(300);
    const sayR = await A.INTENTS.say({ text: sayText }, { ...ctx, name: 'say', think_id: 503 });
    const sayOut = sent.slice(bSay);
    assert.ok(sayR.ok === true && sayOut.length === 2 && sayOut.every(x => x.kind === 'say' && x.text.length <= A.SAY_TEXT_MAX), JSON.stringify(sayR));
    assert.ok(sayR.said.endsWith('(in 2 parts)'), sayR.said);
    assert.strictEqual(events('emit').filter(e => e.think_id === 503).length, 2);
    delete stub.entities[6];
  });

  await atest('W5 a death cuts off the model call in flight: no retry, the thought ends at once and is logged', async () => {
    await settle();
    const base = calls.length;
    A.wake('W5 before the fall');
    await callAfter(base, 1);
    stub.health = 0; stub.emit('death');
    await waitFor(() => !S.thinking, 1000, 'the cut-off thought to end');
    await sleep(100);
    assert.strictEqual(calls.length, base + 1, 'the cut-off call is not tried again');
    assert.ok(!events('llm_retry').length, 'no llm_retry');
    assert.ok(events('think_aborted_on_death').length >= 1 && events('llm_aborted').length >= 1);
    const d = events('think_discarded_after_death').pop();
    assert.ok(d && d.aborted_by_death === true && d.tool_calls.length === 0, JSON.stringify(d));
    const turns = fs.readFileSync(path.join(tmpRoot, 'OfflineTest', 'turns.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.ok(turns.some(t => t.phase === 'response' && t.aborted_by_death === true && t.discarded_after_death === true));
    assert.strictEqual(S.thinkAbort, null);
    stub.health = 20; stub.emit('respawn');
    const c2 = await callAfter(base, 2, 4000);
    assert.ok(c2.user.includes('you died. you stand again'));
    c2.answer([], '');
    await settle();
  });

  await atest('W6 a moving order fires again at once when its act has ended, and is held while its act still runs', async () => {
    await settle();
    stubModel.onCall = (c) => setTimeout(() => c.answer([], ''), 0); // the "last thing" wakes of this test are answered at once
    const flicker = () => { stub.time.timeOfDay = 14000; A.orderTick(); stub.time.timeOfDay = 1000; };
    const firesAll = (n) => events('result').filter(e => e.said.startsWith(`[standing order ${n}] `)).length;
    const base0 = {}; for (let k = 1; k <= 3; k++) base0[k] = firesAll(k); // earlier tests used the same order numbers
    const firesOf = (n) => firesAll(n) - base0[n];
    S.orders.push({ when_text: 'it is day', then_text: 'look north', when: { condition: 'is_day' }, then: { name: 'look', args: { direction: 'north' } }, armed: true });
    const n = S.orders.length;
    A.orderTick();
    await waitFor(() => !S.executing, 2000, 'the look to end');
    flicker(); A.orderTick(); // well within 3000 ms of the first fire
    assert.strictEqual(firesOf(n), 2, 'the order fired again: its act had ended');
    await settle();
    S.orders.length = 0;
    // a run order: its dash lasts about 2.5 s on the stub (the body does not move), so it is still running when the condition comes back
    S.orders.push({ when_text: 'it is day', then_text: 'run north', when: { condition: 'is_day' }, then: { name: 'run', args: { direction: 'north', distance: 5 } }, armed: true });
    const m = S.orders.length;
    for (let k = 1; k <= 3; k++) base0[k] = firesAll(k); // the look order had the same number
    A.orderTick();
    await sleep(100);
    assert.ok(S.executing && S.currentAction && S.currentAction.order === m);
    const tok = S.runToken;
    flicker(); A.orderTick();
    assert.strictEqual(firesOf(m), 1, 'held: firing again would abort its own dash');
    assert.strictEqual(S.runToken, tok, 'the running dash was not aborted');
    assert.ok(events('order_fire_held').some(e => e.order === m && e.why === 'own act still queued or running'));
    await waitFor(() => !S.executing, 6000, 'the dash to end');
    A.orderTick();
    assert.strictEqual(firesOf(m), 2, 'fires once its act has ended, the condition still holding');
    await waitFor(() => !S.executing, 6000, 'the second dash to end');
    S.orders.length = 0;
    stubModel.onCall = null;
    await settle();
  });

  await atest('W7 the pump survives an intent that returns nothing, and runs the next act', async () => {
    await settle();
    const realLook = A.INTENTS.look;
    A.INTENTS.look = async () => undefined;
    stubModel.onCall = (c) => setTimeout(() => c.answer([], ''), 0);
    const now = Date.now();
    S.queue.push({ name: 'look', args: { direction: 'east' }, origin: 'mind', think_id: 601, decided_ts: now, ts: now, life: S.deathCount });
    S.queue.push({ name: 'say', args: { text: 'W7 after the silent act' }, origin: 'mind', think_id: 601, decided_ts: now, ts: now, life: S.deathCount });
    A.pump();
    await waitFor(() => sent.some(x => x.text === 'W7 after the silent act'), 3000, 'the next act');
    A.INTENTS.look = realLook;
    assert.ok(events('result').some(e => e.said === 'your body did "look" but could not tell what came of it'));
    assert.ok(events('intent_error').some(e => e.name === 'look' && e.stage === 'no_result'));
    await settle();
    stubModel.onCall = null;
  });

  await atest('W7 tool-call words that would not shape are shown whole, not cut at 120 characters', async () => {
    await settle();
    const base = calls.length;
    A.wake('W7 a broken call');
    const c = await callAfter(base, 1);
    const raw = '{"to":"Agent_01_long_name","text":"' + 'y'.repeat(200) + '" BROKEN';
    c.answer([{ name: 'whisper', raw }]);
    await waitFor(() => !S.thinking, 3000, 'the think');
    assert.ok(S.results.some(r => r.said === 'you meant to whisper but your words for it would not shape: ' + raw), S.results.map(r => r.said).join(' | ').slice(0, 300));
    S.results.length = 0;
    await settle();
    S.emptyStreak = 0;
  });

  await atest('W7 a reflex whisper judges whether the hearer is near when it is sent, after the speech gap', async () => {
    delete stub.entities[7];
    S.lastReflexSpeechTs = Date.now(); // a reflex line just went out: this one waits out the gap
    const ctx = { name: 'whisper', origin: 'reflex', reflex: true, order: 9, think_id: null, decided_ts: Date.now(), ts: Date.now(), life: S.deathCount };
    const pr = A.INTENTS.whisper({ to: 'Iri', text: 'W7 you came near in time' }, ctx);
    await sleep(200);
    stub.entities[7] = { id: 7, username: 'Iri', type: 'player', name: 'player', position: new Vec3(3, 64, 0) }; // Iri walks up during the gap
    const r = await pr;
    assert.ok(r.ok === true && sent.some(x => x.to === 'Iri' && x.text === 'W7 you came near in time'), r.said);
    delete stub.entities[7];
  });

  await atest('W7 code_hash also hashes the hand-edited pathfinder files', async () => {
    const ch = events('code_hash')[0];
    assert.ok(/^[0-9a-f]{64}$/.test(ch.pathfinder_index_js_sha256) && /^[0-9a-f]{64}$/.test(ch.pathfinder_goto_js_sha256), JSON.stringify(ch));
  });

  await atest('W8 abortCurrent leaves an idle pathfinder alone and cancels a walking one with setGoal(null), never stop()', async () => {
    const pf = stub.pathfinder;
    pf.goal = null; pf.moving = false;
    const s0 = pf.stops, g0 = pf.setGoals.length;
    A.abortCurrent();
    assert.strictEqual(pf.stops, s0, 'stop() would stay armed and kill the next goto');
    assert.strictEqual(pf.setGoals.length, g0, 'nothing to cancel while idle');
    pf.goal = { x: 9, y: 64, z: 9 };
    A.abortCurrent();
    assert.strictEqual(pf.stops, s0);
    assert.deepStrictEqual(pf.setGoals.slice(g0), [null]);
    pf.goal = null; pf.moving = true;
    A.abortCurrent();
    assert.deepStrictEqual(pf.setGoals.slice(g0), [null, null]);
    pf.moving = false; pf.goal = null;
  });

  await atest('W8 go_to reports from where the body stands: no way there, or stopped part way, with the distance left', async () => {
    const pf = stub.pathfinder;
    stub.entity.position = new Vec3(0.5, 64, 0.5);
    pf.mode = 'in_place'; // the real goto resolves like this when the planner returns an empty path
    const r1 = await A.INTENTS.go_to({ x: 10, y: 64, z: 0 });
    assert.strictEqual(r1.said, 'you set out for 10, 64, 0 but did not arrive; you stand at 0, 64, 0 (no way there; 10 blocks from it)');
    const e1 = events('no_path').pop();
    assert.ok(e1 && e1.left === 10 && e1.lib === 'goto resolved outside the goal' && e1.count >= 1, JSON.stringify(e1));
    pf.mode = 'stopped';
    const r2 = await A.INTENTS.go_to({ x: 0, y: 64, z: 6 });
    assert.strictEqual(r2.said, 'you set out for 0, 64, 6 but did not arrive; you stand at 0, 64, 0 (stopped part way; 6 blocks left)');
    const e2 = events('path_stopped').pop();
    assert.ok(e2 && e2.lib.startsWith('PathStopped: ') && e2.count >= 1, JSON.stringify(e2));
    pf.mode = 'in_place';
    const r3 = await A.INTENTS.go_to({ x: 1, y: 64, z: 0 }); // already within the goal's range
    assert.strictEqual(r3.said, 'you walked to 0, 64, 0');
    pf.mode = 'move';
    const r4 = await A.INTENTS.go_to({ x: 5, y: 64, z: 5 });
    assert.strictEqual(r4.said, 'you walked to 5, 64, 5');
    stub.entity.position = new Vec3(0.5, 64, 0.5);
  });

  await atest('W9 mine counts only breaks the world kept, and only drops of the mined kind as what came loose', async () => {
    await settle();
    inv.length = 0; stones.clear();
    stones.set('1,64,3', true);
    world.dig = 'refused';
    const r1 = await A.INTENTS.mine({ target: 'stone', count: 1 });
    assert.strictEqual(r1.said, 'you dug 0 of the 1 stone you meant, nothing came loose for you to hold; 1 you broke stood whole again afterwards');
    assert.ok(r1.ok === false && r1.count === 0 && r1.wanted === 1 && r1.items === 0, JSON.stringify(r1));
    assert.ok(events('dig_refused').some(e => e.block === 'stone'));
    inv.push({ name: 'dirt', type: 27, count: 1 }); // something else came to the hands on the way: not what came loose
    world.dig = 'break';
    const r2 = await A.INTENTS.mine({ target: 'stone', count: 1 });
    assert.strictEqual(r2.said, 'you dug 1 of the 1 stone you meant, nothing came loose for you to hold');
    assert.ok(r2.ok === true && r2.count === 1 && r2.items === 0);
    stones.set('2,64,3', true);
    world.dig = 'drop';
    const r3 = await A.INTENTS.mine({ target: 'stone', count: 1 });
    assert.strictEqual(r3.said, 'you dug 1 of the 1 stone you meant, and you are holding what came loose');
    assert.ok(r3.ok === true && r3.count === 1 && r3.items === 1, JSON.stringify(r3)); // the cobblestone, not the dirt
    world.dig = 'break'; stones.clear(); inv.length = 0;
    stub.entity.position = new Vec3(0.5, 64, 0.5);
  });

  await atest('W9 craft reports the items the inventory gained, not the recipe runs; nothing gained is said', async () => {
    inv.length = 0;
    world.craft = 'yield';
    const r1 = await A.INTENTS.craft({ item: 'oak_planks', count: 2 });
    assert.strictEqual(r1.said, 'you crafted 8 oak planks');
    assert.ok(r1.ok === true && r1.count === 8 && r1.wanted === 8);
    world.craft = 'nothing';
    const r2 = await A.INTENTS.craft({ item: 'oak_planks', count: 1 });
    assert.strictEqual(r2.said, 'your hands went through the shaping of oak planks, but nothing new came to them');
    assert.ok(r2.ok === false && r2.count === 0);
    world.craft = 'yield'; inv.length = 0;
  });

  await atest('W9 place_block and build decide from the world: a throw after the block stood is a success', async () => {
    inv.length = 0; placed.clear(); stones.clear();
    inv.push({ name: 'cobblestone', type: 35, count: 5 });
    stones.set('0,63,2', true); stones.set('1,63,2', true); // ground to set them on
    stub.entity.position = new Vec3(0.5, 64, 0.5);
    world.place = 'throw_but_placed';
    const r1 = await A.INTENTS.place_block({ block: 'cobblestone', x: 0, y: 64, z: 2 });
    assert.strictEqual(r1.said, 'cobblestone now stands at 0,64,2');
    assert.ok(r1.ok === true && r1.count === 1);
    assert.ok(events('place_threw_but_stood').length >= 1);
    world.place = 'refused';
    const r2 = await A.INTENTS.place_block({ block: 'cobblestone', x: 1, y: 64, z: 2 });
    assert.ok(r2.ok === false && r2.count === 0 && r2.said.startsWith('your hands did not set cobblestone there; '), r2.said);
    placed.clear(); world.place = 'ok';
    const r3 = await A.INTENTS.build({ blocks: [{ block: 'cobblestone', x: 0, y: 64, z: 2 }, { block: 'cobblestone', x: 0, y: 64, z: 2 }] });
    assert.ok(r3.ok === true && r3.count === 1 && r3.wanted === 2, JSON.stringify(r3)); // the second finds the place taken
    // the act event carries ok and count
    const now = Date.now();
    placed.clear();
    stubModel.onCall = (c) => setTimeout(() => c.answer([], ''), 0);
    S.queue.push({ name: 'place_block', args: { block: 'cobblestone', x: 0, y: 64, z: 2 }, origin: 'mind', think_id: 701, decided_ts: now, ts: now, life: S.deathCount });
    A.pump();
    await waitFor(() => events('act').some(e => e.think_id === 701), 3000, 'the act event');
    const ev = events('act').find(e => e.think_id === 701);
    assert.ok(ev.ok === true && ev.count === 1, JSON.stringify(ev));
    // bottom-up + multi-pass build + untruncated missed coordinates + self-hitbox step-aside
    placed.clear(); stones.clear(); inv.length = 0; world.place = 'ok';
    inv.push({ name: 'cobblestone', type: 35, count: 20 });
    stones.set('0,63,3', true);
    stub.entity.position = new Vec3(0.5, 64, 0.5);
    // give blocks out of order (roof before wall before base) + one unreachable floating block
    const r4 = await A.INTENTS.build({ blocks: [
      { block: 'cobblestone', x: 1, y: 66, z: 3 }, // needs horizontal wall neighbor (0,66,3) or vertical (1,65,3)
      { block: 'cobblestone', x: 0, y: 66, z: 3 },
      { block: 'cobblestone', x: 0, y: 65, z: 3 },
      { block: 'cobblestone', x: 0, y: 64, z: 3 },
      { block: 'cobblestone', x: 10, y: 80, z: 10 }, // truly floating, no support face
    ] });
    assert.strictEqual(r4.count, 4, JSON.stringify(r4));
    assert.strictEqual(r4.wanted, 5);
    assert.ok(r4.said.includes('built 4 of 5 blocks') && r4.said.includes('cobblestone@10,80,10 (no support face)'), r4.said);
    // self-hitbox step-aside when placing directly inside own body cell (0,64,0)
    placed.clear(); stones.clear();
    stones.set('0,63,0', true); stones.set('1,63,0', true);
    stub.entity.position = new Vec3(0.5, 64, 0.5);
    const rSelf = await A.INTENTS.place_block({ block: 'cobblestone', x: 0, y: 64, z: 0 });
    assert.strictEqual(rSelf.ok, true, rSelf.said);
    assert.ok(Math.floor(stub.entity.position.x) !== 0 || Math.floor(stub.entity.position.z) !== 0, 'stepped out of target cell before placing');
    await settle();
    stubModel.onCall = null;
    placed.clear(); stones.clear(); inv.length = 0; world.place = 'ok';
    stub.entity.position = new Vec3(0.5, 64, 0.5);
  });

  await atest('W10 while riding, acts that walk, dig, place or look are refused in one sentence; others still run', async () => {
    stub.vehicle = { id: 40, name: 'horse', displayName: 'Horse', position: new Vec3(0, 64, 0) };
    for (const [name, args] of [['go_to', { x: 1, y: 64, z: 1 }], ['mine', { target: 'stone', count: 1 }], ['look', { direction: 'east' }], ['place_block', { block: 'cobblestone' }], ['use_held', { target: 'cow' }]]) {
      const r = await A.runIntent(name, args, null);
      assert.strictEqual(r.said, 'you are riding Horse; dismount first', name);
      assert.strictEqual(r.ok, false);
    }
    const j = await A.runIntent('jump', { num: 1 }, null);
    assert.strictEqual(j.said, 'you leaped 1 time');
    assert.ok(events('riding_refused').length >= 5);
    stub.vehicle = null;
    const l = await A.runIntent('look', { direction: 'east' }, null);
    assert.strictEqual(l.said, 'you turned to face east');
  });

  await atest('W10 the action deadline also dismounts a riding body', async () => {
    await settle();
    stubModel.onCall = (c) => setTimeout(() => c.answer([], ''), 0);
    stub.vehicle = { id: 41, name: 'pig', displayName: 'Pig', position: new Vec3(0, 64, 0) };
    const realEquip = A.INTENTS.equip;
    A.INTENTS.equip = () => new Promise(() => {}); // an act that never resolves, as a look does on a mounted body
    const d0 = dismounts;
    const now = Date.now();
    S.queue.push({ name: 'equip', args: { item: 'stick' }, origin: 'mind', think_id: 801, decided_ts: now, ts: now, life: S.deathCount });
    A.pump();
    await waitFor(() => events('intent_timeout').some(e => e.name === 'equip'), A.CFG.actionDeadlineMs + 3000, 'the deadline');
    A.INTENTS.equip = realEquip;
    assert.strictEqual(dismounts, d0 + 1);
    assert.strictEqual(stub.vehicle, null);
    assert.ok(events('dismounted_at_deadline').some(e => e.vehicle === 'Pig'));
    await settle();
    stubModel.onCall = null;
  });

  await atest('W10 sneak tells the server with entity_action and reports what the world saw', async () => {
    writes.length = 0;
    world.sneakEcho = true;
    stub.entity.crouching = false;
    const r1 = await A.INTENTS.sneak({ on: true });
    assert.deepStrictEqual(writes.filter(w => w.name === 'entity_action').map(w => w.params.actionId), [0]);
    assert.ok(r1.ok === true && r1.said === 'you move crouched now');
    const r2 = await A.INTENTS.sneak({ on: false });
    assert.ok(r2.ok === true && r2.said === 'you stand tall again');
    assert.deepStrictEqual(writes.filter(w => w.name === 'entity_action').map(w => w.params.actionId), [0, 1]);
    world.sneakEcho = false; // the server does not show it
    const r3 = await A.INTENTS.sneak({ on: true });
    assert.ok(r3.ok === false && r3.said === 'your body crouched, but the world did not see it: to others you still stand tall', r3.said);
    writes.length = 0;
    A.abortCurrent(); // clearing the controls also tells the server the sneak ended
    assert.deepStrictEqual(writes.filter(w => w.name === 'entity_action').map(w => w.params.actionId), [1]);
    world.sneakEcho = true; stub.entity.crouching = false;
  });

  await atest('W11 the body takes death news and its own death line by translate key, and logs the path', async () => {
    await settle();
    stubModel.onCall = (c) => setTimeout(() => c.answer([], ''), 0);
    stub.entities[8] = { id: 8, username: 'Vel', type: 'player', name: 'player', position: new Vec3(3, 64, 3) };
    stub.emit('message', new ChatMessage({ translate: 'death.attack.arrow', with: [{ text: 'Vel' }, { text: 'Skeleton' }] }), 'system');
    const n = events('news').pop();
    assert.ok(n && n.who === 'Vel' && n.text === 'Vel was shot by Skeleton' && n.via === 'translate' && n.key === 'death.attack.arrow', JSON.stringify(n));
    stub.emit('message', new ChatMessage({ translate: 'death.attack.lava', with: [{ text: 'OfflineTest' }] }), 'system');
    const o = events('own_death_notice').pop();
    assert.ok(o && o.via === 'translate' && o.text === 'OfflineTest tried to swim in lava', JSON.stringify(o));
    assert.strictEqual(S.lastDamage, 'OfflineTest tried to swim in lava');
    S.lastDamage = null;
    delete stub.entities[8];
    await settle();
    stubModel.onCall = null;
  });

  // ---------- package 1 ----------
  await atest('P1 a burst of mind says is spaced by the chat gap, and paced_ms rides the emit event', async () => {
    const ctx = { name: 'say', origin: 'mind', think_id: 901, decided_ts: Date.now(), ts: Date.now(), life: S.deathCount };
    const rs = await Promise.all(['p1 first', 'p1 second', 'p1 third'].map((t) => A.INTENTS.say({ text: t }, ctx)));
    assert.ok(rs.every(r => r.ok === true));
    const em = events('emit').filter(e => e.think_id === 901);
    assert.strictEqual(em.length, 3);
    assert.deepStrictEqual(em.map(e => e.text), ['p1 first', 'p1 second', 'p1 third']);
    for (const e of em) assert.ok(typeof e.paced_ms === 'number' && e.paced_ms >= 0, JSON.stringify(e));
    for (let i = 1; i < em.length; i++) assert.ok(em[i].ts - em[i - 1].ts >= A.CFG.chatMinGapMs - 3, `gap ${em[i].ts - em[i - 1].ts}`);
    assert.ok(em.slice(1).every(e => e.paced_ms >= A.CFG.chatMinGapMs - 5), 'the later lines waited their gap');
    await settle();
  });

  await atest('P1 createBot is handed the keepalive check interval', async () => {
    assert.strictEqual(A.CFG.chatMinGapMs, 20);
    assert.strictEqual(A.CFG.windowTimeoutMs, 100);
    assert.ok(botOpts && typeof botOpts.checkTimeoutInterval === 'number');
    assert.strictEqual(botOpts.checkTimeoutInterval, A.CFG.checkTimeoutMs);
    assert.strictEqual(A.CFG.checkTimeoutMs, 120000); // the default, no env override in the test run
  });

  await atest('P1 a chest or furnace that never opens gives up after the window timeout, cleanly', async () => {
    containers.set('1,64,3', 'chest');
    containers.set('2,64,3', 'furnace');
    stub.openChest = () => new Promise(() => {}); // the window never opens
    stub.openFurnace = () => new Promise(() => {});
    let t0 = Date.now();
    const r = await A.INTENTS.interact_with({ target: 'chest' });
    const dChest = Date.now() - t0;
    assert.ok(r.said && r.said.includes('the chest would not open'), r.said);
    assert.ok(dChest >= A.CFG.windowTimeoutMs - 30 && dChest < 5000, 'chest gave up after the timeout, not 360 s');
    t0 = Date.now();
    const r2 = await A.INTENTS.interact_with({ target: 'furnace' });
    const dFurnace = Date.now() - t0;
    assert.ok(r2.said && r2.said.includes('the furnace would not open'), r2.said);
    assert.ok(dFurnace >= A.CFG.windowTimeoutMs - 30 && dFurnace < 5000, 'furnace gave up after the timeout');
    stub.openChest = undefined; stub.openFurnace = undefined;
    containers.clear();
  });

  await atest('P1 accepted peer speech logs exactly one heard event with from, text, kind and distance', async () => {
    stub.entities[9] = { id: 9, username: 'Osk', type: 'player', name: 'player', position: new Vec3(4, 64, 0) };
    stub.emit('chat', 'Osk', 'P1 hello there');
    const h = events('heard').filter(e => e.text === 'P1 hello there');
    assert.strictEqual(h.length, 1, 'logged once, not twice');
    assert.strictEqual(h[0].from, 'Osk');
    assert.strictEqual(h[0].kind, 'say');
    assert.strictEqual(h[0].dist, 4); // distance from (4,64,0) to the body at (0.5,64,0.5), rounded
    assert.ok(S.heard.some(x => x.text === 'P1 hello there'));
    // the chat debounce would wake the mind 2.5 s later; the test ends before that
    if (S.chatTimer) { clearTimeout(S.chatTimer); S.chatTimer = null; }
    delete stub.entities[9];
    await settle();
  });

  console.log(`\n${passed} tests passed${process.exitCode ? ', some FAILED' : ''}`);
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) { realLog('could not remove ' + tmpRoot + ': ' + e.message); }
  process.exit(process.exitCode || 0); // the body's timers would keep the process alive
})().catch((e) => { realLog('test harness error: ' + (e && e.stack || e)); process.exit(1); });
