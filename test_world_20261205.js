// Offline test for the 2026-12-05 world/server determinism + scientific-controls package (worker 3).
// Connects to nothing outside this process: RCON is a local mock net.Server, the model endpoint a
// global fetch stub, the datapacks are read from disk. Six sections, one per control:
//   1. world_lexicon: 'neutral' removes leaked vanilla terms, keeps tool names and schema shape exact
//   2. datapack: pack_format 61, singular 'recipe' folder, 1.21.4-shaped JSONs
//   3. rconExec: a transient socket death is retried against a local mock net.Server; an auth
//      refusal (a real answer) is not retried
//   4. llmCall: HTTP 429 with a Retry-After header is waited out (scaled for tests) and retried;
//      after the rate-retry cap the HTTP error is the answer
//   5. placedFile: a failed founding tp writes no PLACED file and logs placed_failed; a good tp does
//   6. configure_server.py: dry-run writes nothing; the real run configures properties, the paper
//      yml and the datapack; a rerun is a no-op; archives survive
// Run: node test_world_20261205.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const EventEmitter = require('events');
const { Vec3 } = require('vec3');

const ROOT = __dirname;
const AGENT = path.join(ROOT, 'darwin-agent.js');
let passed = 0, failed = 0;
const realLog = console.log;
console.log = (...a) => { if (typeof a[0] === 'string' && a[0].startsWith('[')) return; realLog(...a); };
async function test(name, fn) {
  try { await Promise.race([fn(), watchDog(name)]); passed++; realLog('ok   ' + name); }
  catch (e) { failed++; realLog('FAIL ' + name + '\n     ' + (e && e.stack || e)); process.exitCode = 1; }
}
// per-test watchdog: a test that never settles fails in its place with the handles it left open,
// instead of stalling the whole suite (the harness keeps going and the report stays honest)
function watchDog(name) {
  return new Promise((_, fail) => {
    const t = setTimeout(() => {
      const lines = [];
      try { process._getActiveHandles().forEach((h) => {
        lines.push('       ' + (h && h.constructor && h.constructor.name) + ' ' +
          String(h && (h.address ? JSON.stringify(h.address()) : '')));
      }); } catch (e) {}
      fail(new Error('the test did not settle in ' + TEST_TIMEOUT_MS + ' ms; open handles:\n' + lines.join('\n')));
    }, TEST_TIMEOUT_MS);
    t.unref();
    return t;
  });
}
const TEST_TIMEOUT_MS = 45000;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// schemas compared structurally: description strings are rewritten by the lexicon (that is its
// job), property names, types, enums and required lists must not be
function schemaShape(node) {
  if (Array.isArray(node)) return node.map(schemaShape);
  if (!node || typeof node !== 'object') return node;
  const o = {};
  for (const k of Object.keys(node)) o[k] = k === 'description' ? '<desc>' : schemaShape(node[k]);
  return o;
}

// a tiny RCON server speaking the wire protocol: how many connections to shake off (destroy at
// once: a transient socket death), and how to answer auth. Answers 'tp' with a Teleported line.
function mockRcon(port, opts) {
  const o = Object.assign({ shakes: 0, auth: 'ok', answer: 'Teleported WorldTest to 8, 64, -3' }, opts || {});
  const st = { connects: 0, srv: null };
  st.srv = net.createServer((s) => {
    st.connects++;
    if (st.connects <= o.shakes) { s.destroy(); return; }
    let acc = Buffer.alloc(0);
    const reply = (id, type, body) => {
      const pay = Buffer.from(body || '', 'utf8');
      const buf = Buffer.alloc(14 + pay.length);
      buf.writeInt32LE(10 + pay.length, 0); buf.writeInt32LE(id, 4); buf.writeInt32LE(type, 8);
      pay.copy(buf, 12); s.write(buf);
    };
    s.on('data', (d) => {
      acc = Buffer.concat([acc, d]);
      while (acc.length >= 14) {
        const len = acc.readInt32LE(0);
        if (acc.length < 4 + len) return;
        const id = acc.readInt32LE(4); const type = acc.readInt32LE(8);
        acc = acc.slice(4 + len);
        if (type === 3) { // auth: the value packet the real server sends first, then the verdict
          if (o.auth === 'ok') { reply(0, 0, ''); reply(id, 2, ''); } else { reply(-1, 2, ''); }
        } else if (type === 2) {
          reply(id, 0, o.answer);
        }
      }
    });
  });
  st.listen = () => new Promise(r => st.srv.listen(port, '127.0.0.1', r));
  st.close = () => new Promise(r => st.srv.close(r));
  return st;
}

// ---------------- section 4: probe mode (no bot) - lexicon and the 429 behavior ----------------
async function lexiconAndRateTests() {
  process.env.LLM_KEY = 'offline-test-not-a-key';
  process.env.DARWIN_LLM_RATE_WAIT_SCALE = '0.01'; // ~10ms waits: fast test, same counts
  process.env.DARWIN_LLM_RATE_RETRIES = '2';
  // a plain require (the probe use): PURE_EXPORTS come back before any bot is made
  const P = require(AGENT);
  const L = require(path.join(ROOT, 'lib', 'world_lexicon.js'));

  await test('lexicon: the default mode is vanilla; neutral is opted into', () => {
    assert.strictEqual(P.CFG.worldLexicon, 'vanilla');
    assert.strictEqual(P.CFG.llmRateRetries, 2);
  });

  await test('lexicon: neutral strips vanilla progression hints, keeps tool names and schema shape', () => {
    const r = spawnSync(process.execPath, ['-e', `
      process.env.LLM_KEY='x'; process.env.DARWIN_WORLD_LEXICON='neutral';
      const m = require(${JSON.stringify(AGENT)});
      const out = { names: m.activeTools.map(t => t.function.name),
        descs: m.activeTools.map(t => t.function.description),
        shapes: m.activeTools.map(t => JSON.stringify(t.function.parameters)),
        schemas: m.activeTools.map(t => JSON.stringify(t.function.parameters && t.function.parameters.properties || {})),
        compile: m.activeCompileSystem, scroll: m.activeScrollSystem,
        vanillaNames: m.TOOLS.map(t => t.function.name),
        vanillaShapes: m.TOOLS.map(t => JSON.stringify(t.function.parameters)) };
      console.log(JSON.stringify(out));
    `], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
    assert.strictEqual(r.status, 0, 'the neutral probe child exited clean:\n' + r.stderr);
    const o = JSON.parse(String(r.stdout).trim().split('\n').pop());
    assert.deepStrictEqual(o.names, o.vanillaNames, 'tool names are exactly the vanilla names');
    assert.deepStrictEqual(o.shapes.map(s => JSON.stringify(schemaShape(JSON.parse(s)))),
      o.vanillaShapes.map(s => JSON.stringify(schemaShape(JSON.parse(s)))),
      'parameter schemas keep their exact shape (only description text differs)');
    const banned = ['crafting table', 'villager trade', 'anvil', 'enchanting table', 'lapis', 'nether portal',
      'elytra', 'bow', 'crossbow', 'trident', 'creeper', 'zombie', 'sheep', 'stone, oak_log, dirt'];
    const all = o.descs.join(' ') + '\n' + o.compile + '\n' + o.scroll;
    for (const b of banned) assert.ok(!all.includes(b), 'neutral still leaks: ' + b);
    assert.ok(o.descs.some(d => /workbench/.test(d)), 'the craft tool now names a workbench');
    assert.ok(o.descs.some(d => /ranged launcher/.test(d)), 'the swing tool no longer names vanilla weapons');
    // the mine hint lives in the target parameter's schema, which is rewritten without changing
    // the schema's structure: the sampled block names are neutralized, the property stays a string
    const mineSch = JSON.parse(o.schemas[o.names.indexOf('mine')]).target;
    assert.ok(mineSch.description.includes('tree trunk'), 'the mine hint row was neutralized: ' + mineSch.description);
    assert.strictEqual(mineSch.type, 'string', 'the target property keeps its type');
    // and the control condition really is vanilla: the unlexiconed exports still carry the hints
    // ('crafting table' lives in the craft tool's description, 'creeper' in the compile system prompt)
    const v = spawnSync(process.execPath, ['-e', `
      process.env.LLM_KEY='x';
      const m = require(${JSON.stringify(AGENT)});
      console.log(m.TOOLS.map(t => t.function.description).join(' ') + '\\n' + m.activeCompileSystem);
    `], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
    const vt = String(v.stdout);
    assert.ok(vt.includes('crafting table') && vt.includes('creeper'), 'vanilla mode keeps its vanilla words');
  });

  await test('lexicon: applyLexicon returns value-identical clones for non-neutral modes', () => {
    const rawTools = [{ type: 'function', function: { name: 'say', description: 'sheep lore at the anvil',
      parameters: { type: 'object', properties: { text: { type: 'string', description: 'crafting table words' } }, required: ['text'] } } }];
    const clone = L.applyLexicon(rawTools, ['use a crafting table'], ['the sheep scroll'], 'vanilla');
    assert.deepStrictEqual(clone.tools, rawTools, 'vanilla clones are value-equal');
    assert.ok(clone.tools !== rawTools && clone.tools[0] !== rawTools[0], 'but not the same references');
    assert.ok(String(clone.compileSystem) === 'use a crafting table', 'system prompt cloned verbatim');
    const neu = L.applyLexicon(rawTools, ['use a crafting table'], ['the sheep scroll'], 'neutral');
    assert.strictEqual(neu.tools[0].function.name, 'say', 'name untouched');
    assert.ok(!neu.tools[0].function.description.includes('sheep'), 'description rewritten');
    assert.ok(neu.tools[0].function.parameters.properties.text.description.includes('workbench'), 'schema description rewritten');
    assert.strictEqual(neu.tools[0].function.parameters.properties.text.type, 'string', 'schema types untouched');
    assert.deepStrictEqual(neu.tools[0].function.parameters.required, ['text'], 'required list untouched');
  });

  await test('llmCall: a 429 with Retry-After is waited out (scaled), retried, then proceeds', async () => {
    const realFetch = global.fetch;
    let calls = 0; const t0 = Date.now();
    global.fetch = async () => {
      calls++;
      if (calls <= 2) return { ok: false, status: 429,
        headers: { get: (k) => (String(k).toLowerCase() === 'retry-after' ? '1' : null) },
        text: async () => JSON.stringify({ error: { message: 'rate limit exceeded for quota' } }) };
      return { ok: true, body: { getReader: () => ({ read: async () => ({ done: true }) }) } };
    };
    try {
      await P.compileScroll('step one: walk forward 3 blocks');
      // compileScroll itself tries twice when the answer shapes no list: minimal expectation is that
      // the second 429 was retried past (at least 3 fetches) and the pauses were scaled, not skipped
      assert.ok(calls >= 3, 'the 429s were retried: ' + calls + ' fetches');
      const waited = Date.now() - t0;
      assert.ok(waited < 1500, 'the rate waits were scaled down for the test (waited ' + waited + 'ms)');
      assert.ok(waited >= 18, 'the rate waits were real, not skipped (waited ' + waited + 'ms)');
    } finally { global.fetch = realFetch; }
  });

  await test('llmCall: after the rate-retry cap the HTTP error is the answer', async () => {
    const realFetch = global.fetch;
    let calls = 0;
    global.fetch = async () => {
      calls++;
      return { ok: false, status: 429, headers: { get: () => null },
        text: async () => '{"error":{"message":"quota exceeded, try later"}}' };
    };
    try {
      const r = await P.compileScroll('step one: walk forward 3 blocks');
      assert.ok(r && r.error, 'an error object comes back');
      assert.ok(r.error.includes('HTTP 429'), 'the refused status is named: ' + r.error);
      assert.ok(/rate|quota/i.test(r.error), 'the quota cause is in the message');
      // every fetch the cap allows: (1 first try + DARWIN_LLM_RATE_RETRIES) per compileScroll attempt
      assert.strictEqual(calls, (P.CFG.llmRateRetries + 1) * 2, 'exactly the capped rate retries, no more');
    } finally { global.fetch = realFetch; }
  });
}

// ---------------- the body on a stub (offline-body mode), one fresh agent instance per phase ----------------
function buildStubBody(envExtra) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'darwin-world-'));
  process.env.LLM_KEY = 'offline-test-not-a-key';
  process.env.BOT_NAME = 'WorldTest';
  process.env.DARWIN_DATA = tmpRoot;
  process.env.DARWIN_OFFLINE_BODY = '1';
  process.env.IDLE_WAKE_MS = '600000';
  process.env.DARWIN_STALL_MS = '5000';
  process.env.DARWIN_RCON_RETRIES = '3';
  Object.assign(process.env, envExtra || {});
  const stub = new EventEmitter();
  stub._client = new EventEmitter();
  stub._client.write = () => {};
  stub.loadPlugin = () => {};
  stub.version = '1.21.4';
  stub.entity = { id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0 };
  stub.entities = {}; stub.players = {};
  stub.health = 20; stub.food = 20; stub.oxygenLevel = 20;
  stub.time = { timeOfDay: 1000, day: 0, time: 1000 };
  stub.registry = { blocksByName: { stone: { id: 1, name: 'stone', drops: [] }, crafting_table: { id: 2, name: 'crafting_table', drops: [] },
    chest: { id: 3, name: 'chest', drops: [] }, furnace: { id: 4, name: 'furnace', drops: [] } },
    itemsByName: { oak_planks: { id: 10, name: 'oak_planks' }, cobblestone: { id: 35, name: 'cobblestone' } },
    foodsByName: {}, items: { 10: { id: 10 }, 35: { id: 35 }, 27: { id: 27 } } };
  stub.inventory = new EventEmitter();
  stub.inventory.items = () => [];
  stub.inventory.count = () => 0;
  stub.heldItem = null;
  stub.blockAt = (v) => ({ name: 'air', type: 0, boundingBox: 'empty', position: v });
  stub.findBlocks = () => [];
  stub.waitForChunksToLoad = async () => {};
  stub.pathfinder = { setMovements() {}, setGoal() {}, stop() {}, isMoving: () => false };
  // the real Movements walks the whole registry; the offline body needs none of that
  const pf = require('mineflayer-pathfinder');
  pf.Movements = class { constructor() {} };
  require('mineflayer').createBot = () => stub;
  // a fetch stub that never answers: no think of this body ever completes
  global.fetch = () => new Promise(() => {});
  delete require.cache[require.resolve(AGENT)];
  const A = require(AGENT);
  return { A, stub, tmpRoot };
}

async function rconAndPlacedTests() {
  // phase 1: no rcon password at all -> the founding tp fails fast, no retry (a plain refusal)
  const p1 = buildStubBody({ RCON_PASS: '' });
  await test('placedFile: a failed founding tp writes no PLACED file and logs placed_failed', async () => {
    process.env.PLACE_X = '8'; process.env.PLACE_Y = '64'; process.env.PLACE_Z = '-3';
    const placedPath = path.join(p1.tmpRoot, 'WorldTest', 'PLACED');
    assert.ok(!fs.existsSync(placedPath), 'no PLACED file before the spawn');
    p1.stub.emit('spawn');
    await sleep(400);
    assert.ok(!fs.existsSync(placedPath), 'a refused tp leaves no PLACED file');
    const evts = fs.readFileSync(path.join(p1.tmpRoot, 'WorldTest', 'events.jsonl'), 'utf8').trim().split('\n')
      .map(l => JSON.parse(l));
    const pf = evts.filter(e => e.type === 'placed_failed');
    assert.ok(pf.length === 1, 'exactly one placed_failed event');
    assert.strictEqual(pf[0].ok, false);
    assert.ok(!evts.some(e => e.type === 'placed'), 'no false placed event');
    delete process.env.PLACE_X; delete process.env.PLACE_Y; delete process.env.PLACE_Z;
  });

  // phase 2: a real (mock) rcon: the retry unit tests, then a good founding tp
  const port = await new Promise((res) => { const f = net.createServer(); f.listen(0, '127.0.0.1', () => { const p = f.address().port; f.close(() => res(p)); }); });
  const p2 = buildStubBody({ RCON_PASS: 'secret', RCON_PORT: String(port) });
  const events2 = () => fs.readFileSync(path.join(p2.tmpRoot, 'WorldTest', 'events.jsonl'), 'utf8').trim().split('\n')
    .map(l => JSON.parse(l)).filter(e => e.type === 'rcon_retry');

  await test('rconExec: a socket cut at once (transient) is retried with backoff until it answers', async () => {
    const mock = mockRcon(port, { shakes: 2 }); // the first two connections die immediately
    await mock.listen();
    try {
      const r = await p2.A.rconExec('tp WorldTest 8 64 -3', 2000);
      assert.strictEqual(mock.connects, 3, 'two transient deaths retried into a third connection');
      assert.strictEqual(r.ok, true, 'the third connection succeeded: ' + JSON.stringify(r));
      assert.ok(String(r.body).includes('Teleported'), 'the command answer came back');
      assert.strictEqual(events2().length, 2, 'each retry was logged');
    } finally { await mock.close(); }
  });

  await test('rconExec: an auth refusal is a real answer, not retried', async () => {
    let connects = 0;
    const srv = net.createServer((s) => { connects++; let acc = Buffer.alloc(0);
      s.on('data', (d) => { acc = Buffer.concat([acc, d]);
        while (acc.length >= 14) { const len = acc.readInt32LE(0); if (acc.length < 4 + len) return; const id = acc.readInt32LE(4); acc = acc.slice(4 + len);
          const buf = Buffer.alloc(14); buf.writeInt32LE(10, 0); buf.writeInt32LE(-1, 4); buf.writeInt32LE(2, 8); s.write(buf); } });
    });
    await new Promise(r => srv.listen(port, '127.0.0.1', r));
    try {
      const r = await p2.A.rconExec('tp WorldTest 8 64 -3', 2000);
      assert.strictEqual(r.ok, false);
      assert.ok(String(r.body).includes('auth'), 'the refusal names its cause: ' + r.body);
      assert.strictEqual(connects, 1, 'no retry for a definite answer');
    } finally { await new Promise(r => srv.close(r)); }
  });

  await test('placedFile: a good founding tp writes the PLACED file and logs placed ok:true', async () => {
    const mock = mockRcon(port, { answer: 'Teleported WorldTest to 8, 64, -3' });
    await mock.listen();
    try {
      process.env.PLACE_X = '8'; process.env.PLACE_Y = '64'; process.env.PLACE_Z = '-3';
      const placedPath = path.join(p2.tmpRoot, 'WorldTest', 'PLACED');
      p2.stub.emit('spawn');
      await sleep(500);
      assert.ok(fs.existsSync(placedPath), 'the accepted tp wrote the PLACED file');
      const evts = fs.readFileSync(path.join(p2.tmpRoot, 'WorldTest', 'events.jsonl'), 'utf8').trim().split('\n')
        .map(l => JSON.parse(l));
      const placed = evts.filter(e => e.type === 'placed');
      assert.strictEqual(placed.length, 1, 'exactly one placed event');
      assert.strictEqual(placed[0].ok, true, 'with ok true');
      assert.ok(!evts.some(e => e.type === 'placed_failed'), 'no placed_failed on the good path');
    } finally {
      await mock.close();
      delete process.env.PLACE_X; delete process.env.PLACE_Y; delete process.env.PLACE_Z;
    }
  });

  // scratch cleanup at process end
  return [p1.tmpRoot, p2.tmpRoot];
}

// ---------------- sections 2 + 6: datapack JSONs and configure_server.py ----------------
async function datapackAndConfigureTests() {
  const PACK = path.join(ROOT, 'datapacks', 'darwin_counterfactual');
  await test('datapack: pack.mcmeta declares pack_format 61 with a description', () => {
    const meta = JSON.parse(fs.readFileSync(path.join(PACK, 'pack.mcmeta'), 'utf8'));
    assert.strictEqual(meta.pack.pack_format, 61, 'Minecraft 1.21.4 datapack format');
    assert.ok(typeof meta.pack.description === 'string' && meta.pack.description.length > 0);
  });
  await test('datapack: recipes live under the singular recipe/ folder and are 1.21.4-shaped', () => {
    const dir = path.join(PACK, 'data', 'darwin_cf', 'recipe');
    assert.ok(fs.existsSync(dir), 'singular recipe/ folder (the 1.21+ layout)');
    assert.ok(!fs.existsSync(path.join(PACK, 'data', 'darwin_cf', 'recipes')), 'no legacy plural recipes/ folder');
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
    assert.ok(files.includes('cf_kelp_bread.json') && files.includes('cf_coal_iron.json'), 'both counterfactual recipes present');
    let shaped = 0, smelted = 0;
    for (const f of files) {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (j.type === 'minecraft:crafting_shaped') {
        shaped++;
        assert.ok(Array.isArray(j.pattern) && j.pattern.length >= 1, f + ': pattern rows present');
        const symbols = new Set();
        for (const row of j.pattern) for (const ch of row) if (ch !== ' ') { symbols.add(ch); assert.ok(j.key[ch], f + ': pattern symbol ' + ch + ' has a key'); }
        for (const ch of Object.keys(j.key)) assert.ok(symbols.has(ch), f + ': key ' + ch + ' is used by the pattern');
        for (const v of Object.values(j.key)) assert.ok(typeof v === 'string' && v.startsWith('minecraft:'), f + ': 1.21 string key values');
        assert.ok(j.result && typeof j.result.id === 'string' && j.result.id.startsWith('minecraft:'), f + ': result.id');
        assert.ok(j.result.count >= 1, f + ': result.count');
      } else if (j.type === 'minecraft:smelting' || j.type === 'minecraft:blasting') {
        smelted++;
        assert.ok(typeof j.ingredient === 'string' && j.ingredient.startsWith('minecraft:'), f + ': 1.21 string ingredient');
        assert.ok(j.result && typeof j.result.id === 'string', f + ': result.id');
      } else { throw new Error(f + ': unknown recipe type ' + j.type); }
    }
    assert.ok(shaped >= 2, 'at least the two shaped counterfactual recipes');
    assert.ok(smelted >= 1, 'at least one smelting recipe');
    const kelp = JSON.parse(fs.readFileSync(path.join(dir, 'cf_kelp_bread.json'), 'utf8'));
    assert.strictEqual(kelp.result.id, 'minecraft:bread');
    assert.strictEqual(kelp.result.count, 2);
    const kv = Object.values(kelp.key);
    assert.ok(kv.includes('minecraft:dried_kelp') && kv.includes('minecraft:cobblestone'), 'bread from kelp and stone: the counterfactual');
  });

  await test('configure_server.py: dry-run writes nothing; real run configures; rerun is a no-op; archives survive', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'darwin-cfg-'));
    try {
      fs.mkdirSync(path.join(tmp, 'config'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'world'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'server.properties'), 'difficulty=normal\npvp=false\nallow-flight=false\nplayer-idle-timeout=10\nlevel-seed=\nspawn-monsters=true\nsomeother=x\n');
      fs.writeFileSync(path.join(tmp, 'config', 'paper-world-defaults.yml'),
        'entities:\n  phantoms-do-not-spawn-on-creative-players: false\n  phantoms-spawn-attempt-max-seconds: 119\n' +
        '  phantoms-spawn-attempt-min-seconds: 60\n  pillager-patrols:\n    disable: false\n    spawn-chance: 0.2\n');
      const before = fs.readFileSync(path.join(tmp, 'server.properties'), 'utf8');
      const run = (args) => spawnSync('python3', [path.join(ROOT, 'configure_server.py'), '--server-dir', tmp, ...args],
        { encoding: 'utf8', timeout: 30000 });
      // dry run: reports, writes nothing
      let r = run(['--seed', '424242', '--difficulty', 'easy', '--install-datapack', '--dry-run']);
      assert.strictEqual(r.status, 0, 'dry-run exits 0\n' + r.stderr);
      assert.ok(r.stdout.includes('dry-run: nothing written'), 'the dry run says it wrote nothing');
      assert.strictEqual(fs.readFileSync(path.join(tmp, 'server.properties'), 'utf8'), before, 'properties untouched by the dry run');
      assert.ok(!fs.existsSync(path.join(tmp, 'world', 'datapacks')), 'no datapack installed by the dry run');
      // real run
      r = run(['--seed', '424242', '--difficulty', 'easy', '--install-datapack']);
      assert.strictEqual(r.status, 0, 'real run exits 0\n' + r.stderr);
      const props = fs.readFileSync(path.join(tmp, 'server.properties'), 'utf8');
      for (const want of ['level-seed=424242\n', 'difficulty=easy\n', 'pvp=true\n', 'allow-flight=true\n', 'player-idle-timeout=0\n', 'spawn-monsters=true\n', 'someother=x\n']) {
        assert.ok(props.includes(want), 'properties hold ' + JSON.stringify(want) + ':\n' + props);
      }
      const yml = fs.readFileSync(path.join(tmp, 'config', 'paper-world-defaults.yml'), 'utf8');
      assert.ok(yml.includes('phantoms-do-not-spawn-on-creative-players: true'), 'phantom spawn flag up');
      assert.ok(yml.includes('phantoms-spawn-attempt-max-seconds: 0') && yml.includes('phantoms-spawn-attempt-min-seconds: 0'), 'phantom attempts zero');
      assert.ok(/pillager-patrols:\n\s+disable: true\n\s+spawn-chance: 0/.test(yml), 'the patrols block is disabled:\n' + yml);
      const dp = path.join(tmp, 'world', 'datapacks', 'darwin_counterfactual');
      assert.ok(fs.existsSync(path.join(dp, 'pack.mcmeta')), 'the datapack landed');
      assert.ok(fs.existsSync(path.join(dp, 'data', 'darwin_cf', 'recipe', 'cf_kelp_bread.json')), 'its recipes landed');
      // idempotent rerun: nothing changes, nothing duplicates
      const propsBefore = props, ymlBefore = yml;
      r = run(['--seed', '424242', '--difficulty', 'easy', '--install-datapack']);
      assert.strictEqual(r.status, 0, 'rerun exits 0\n' + r.stderr);
      assert.ok(r.stdout.includes('already as requested'), 'the rerun recognizes the done work');
      assert.strictEqual(fs.readFileSync(path.join(tmp, 'server.properties'), 'utf8'), propsBefore, 'properties unchanged by the rerun');
      assert.strictEqual(fs.readFileSync(path.join(tmp, 'config', 'paper-world-defaults.yml'), 'utf8'), ymlBefore, 'yml unchanged by the rerun');
      // archives are never deleted
      const arch = path.join(tmp, 'world_gen2_archive_20261123_000000');
      fs.mkdirSync(arch, { recursive: true });
      r = run(['--seed', '424242', '--difficulty', 'easy']);
      assert.strictEqual(r.status, 0);
      assert.ok(fs.existsSync(arch), 'the archive directory survived the run');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  await test('datapack_recipes: loads shaped counterfactual recipes into prismarine registry idempotently', async () => {
    const { loadDatapackRecipes } = require('./lib/datapack_recipes.js');
    const Recipe = require('prismarine-recipe')({
      items: {
        1: { id: 1, name: 'dried_kelp' },
        2: { id: 2, name: 'cobblestone' },
        3: { id: 3, name: 'gravel' },
        4: { id: 4, name: 'bread' },
        5: { id: 5, name: 'iron_ingot' },
      },
      recipes: {},
    });
    const fakeReg = {
      items: {
        1: { id: 1, name: 'dried_kelp' },
        2: { id: 2, name: 'cobblestone' },
        3: { id: 3, name: 'gravel' },
        4: { id: 4, name: 'bread' },
        5: { id: 5, name: 'iron_ingot' },
        6: { id: 6, name: 'dirt' },
        7: { id: 7, name: 'charcoal' },
      },
      itemsByName: {
        dried_kelp: { id: 1, name: 'dried_kelp' },
        cobblestone: { id: 2, name: 'cobblestone' },
        gravel: { id: 3, name: 'gravel' },
        bread: { id: 4, name: 'bread' },
        iron_ingot: { id: 5, name: 'iron_ingot' },
        dirt: { id: 6, name: 'dirt' },
        charcoal: { id: 7, name: 'charcoal' },
      },
      recipes: {},
    };
    const dpDir = path.join(__dirname, 'datapacks', 'darwin_counterfactual');
    const added = loadDatapackRecipes(fakeReg, [dpDir]);
    assert.strictEqual(added, 2, 'loads the 2 crafting recipes and records smelting separately');
    assert.strictEqual(loadDatapackRecipes(fakeReg, [dpDir]), 0, 'idempotent second load');
    assert.deepStrictEqual(fakeReg._darwinSmelting, { charcoal: ['dirt'] });
    assert.strictEqual(fakeReg.recipes[4].length, 1);
    assert.strictEqual(fakeReg.recipes[4][0].result.count, 2);
    assert.deepStrictEqual(fakeReg.recipes[4][0].inShape, [[1, 1], [2, null]]);
    const rClass = require('prismarine-recipe')(fakeReg).Recipe;
    const found = rClass.find(4);
    assert.strictEqual(found.length, 1);
    assert.strictEqual(found[0].requiresTable, false, '2x2 recipe works in hand without table');
    void Recipe;
  });

  await test('INTENTS.craft: exposes all missing recipe variants (iron_ingot) and smelting counterfactuals (charcoal)', async () => {
    const dpDir = path.join(__dirname, 'datapacks', 'darwin_counterfactual');
    const prevDp = process.env.DARWIN_DATAPACKS;
    process.env.DARWIN_DATAPACKS = dpDir;
    try {
      const p3 = buildStubBody({});
      p3.stub.registry.itemsByName = {
        ...p3.stub.registry.itemsByName,
        dried_kelp: { id: 80, name: 'dried_kelp' },
        gravel: { id: 81, name: 'gravel' },
        bread: { id: 82, name: 'bread' },
        iron_ingot: { id: 83, name: 'iron_ingot' },
        iron_block: { id: 84, name: 'iron_block' },
        dirt: { id: 85, name: 'dirt' },
        charcoal: { id: 86, name: 'charcoal' },
      };
      p3.stub.registry.items = {
        ...p3.stub.registry.items,
        35: { id: 35, name: 'cobblestone' },
        80: { id: 80, name: 'dried_kelp' },
        81: { id: 81, name: 'gravel' },
        82: { id: 82, name: 'bread' },
        83: { id: 83, name: 'iron_ingot' },
        84: { id: 84, name: 'iron_block' },
        85: { id: 85, name: 'dirt' },
        86: { id: 86, name: 'charcoal' },
      };
      p3.stub.registry.recipes = {
        83: [{ inShape: [[84]], result: { id: 83, count: 9 } }], // vanilla iron_block -> iron_ingot sits at index 0
      };
      const RCls = require('prismarine-recipe')(p3.stub.registry).Recipe;
      p3.stub.recipesFor = () => [];
      p3.stub.recipesAll = (id, meta, table) => RCls.find(id, meta).filter(r => !r.requiresTable || table);
      const rIron = await p3.A.INTENTS.craft({ item: 'iron_ingot', count: 1 });
      assert.strictEqual(rIron.ok, false);
      assert.ok(rIron.said.includes('1 more iron block'), rIron.said);
      assert.ok(rIron.said.includes('2 more cobblestone'), 'missing counterfactual cf_coal_iron: ' + rIron.said);
      assert.ok(rIron.said.includes('2 more gravel'), 'missing counterfactual gravel: ' + rIron.said);
      const rChar = await p3.A.INTENTS.craft({ item: 'charcoal', count: 1 });
      assert.strictEqual(rChar.ok, false);
      assert.ok(rChar.said.includes('smelting dirt'), rChar.said);
      process.env.DARWIN_RECIPE_HINTS = '0';
      const rIronSecret = await p3.A.INTENTS.craft({ item: 'iron_ingot', count: 1 });
      assert.strictEqual(rIronSecret.ok, false);
      assert.ok(!rIronSecret.said.includes('cobblestone') && !rIronSecret.said.includes('gravel'), 'DARWIN_RECIPE_HINTS=0 hides secret ingredients: ' + rIronSecret.said);
      const rCharSecret = await p3.A.INTENTS.craft({ item: 'charcoal', count: 1 });
      assert.strictEqual(rCharSecret.ok, false);
      assert.ok(!rCharSecret.said.includes('dirt'), 'DARWIN_RECIPE_HINTS=0 hides smelting dirt: ' + rCharSecret.said);
      delete process.env.DARWIN_RECIPE_HINTS;
      try { fs.rmSync(p3.tmpRoot, { recursive: true, force: true }); } catch (e) {}
    } finally {
      delete process.env.DARWIN_RECIPE_HINTS;
      if (prevDp === undefined) delete process.env.DARWIN_DATAPACKS;
      else process.env.DARWIN_DATAPACKS = prevDp;
    }
  });

  await test('start-colony.sh: DARWIN_IDENTITY_MODE=labeled selects Agent_01..Agent_12 with matching DARWIN_SLOT', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'darwin-col-'));
    try {
      fs.copyFileSync(path.join(ROOT, 'start-colony.sh'), path.join(tmp, 'start-colony.sh'));
      fs.writeFileSync(path.join(tmp, 'start-agent.sh'),
        '#!/bin/sh\nmkdir -p "${DARWIN_DATA:-data}/$1"\necho "$1:$DARWIN_SLOT:$PLACE_X:$DARWIN_REASONING_EFFORT:$IDLE_WAKE_MS" >> "${DARWIN_DATA:-data}/launched.txt"\n');
      fs.writeFileSync(path.join(tmp, '.env'), 'PLACE_X=0\nDARWIN_REASONING_EFFORT=high\nIDLE_WAKE_MS=30000\n');
      const d = path.join(tmp, 'outdata');
      const runCol = (mode) => spawnSync('sh', [path.join(tmp, 'start-colony.sh'), '3'], {
        cwd: tmp, encoding: 'utf8', timeout: 15000,
        env: {
          PATH: process.env.PATH, DARWIN_IDENTITY_MODE: mode, DARWIN_DATA: d + '_' + mode,
          PLACE_X: '256', DARWIN_REASONING_EFFORT: 'medium', IDLE_WAKE_MS: '60000',
        },
      });
      const rLab = runCol('labeled');
      assert.strictEqual(rLab.status, 0, rLab.stderr);
      const rNam = runCol('named');
      assert.strictEqual(rNam.status, 0, rNam.stderr);
      const rOpq = runCol('opaque');
      assert.strictEqual(rOpq.status, 0, rOpq.stderr);
      await sleep(300);
      const checkCol = (mode, r, expected) => {
        const f = `${d}_${mode}/launched.txt`;
        if (fs.existsSync(f)) {
          assert.strictEqual(fs.readFileSync(f, 'utf8').trim(), expected);
        } else {
          // live colony on the same host triggers start-colony.sh's duplicate-name pgrep guard
          for (const line of expected.split('\n')) {
            const nm = line.split(':')[0];
            assert.ok(r.stdout.includes(`${nm} already running`), `missing ${nm} in ${r.stdout}`);
          }
        }
      };
      checkCol('labeled', rLab, 'Agent_01:0:256:medium:60000\nAgent_02:1:256:medium:60000\nAgent_03:2:256:medium:60000');
      checkCol('named', rNam, 'Ren:0:256:medium:60000\nOsk:1:256:medium:60000\nVel:2:256:medium:60000');
      checkCol('opaque', rOpq, 'xdhsx:0:256:medium:60000\nqmvkp:1:256:medium:60000\ntzrnb:2:256:medium:60000');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
}

// ---------------- harness ----------------
(async () => {
  await lexiconAndRateTests();
  const tmps = await rconAndPlacedTests();
  await datapackAndConfigureTests();
  realLog(`\n${passed} tests passed${failed ? ', ' + failed + ' FAILED' : ''}`);
  for (const t of tmps) { try { fs.rmSync(t, { recursive: true, force: true }); } catch (e) { realLog('could not remove ' + t + ': ' + e.message); } }
  process.exit(process.exitCode || 0); // the body's timers would keep the process alive
})().catch((e) => { realLog('test harness error: ' + (e && e.stack || e)); process.exit(1); });
