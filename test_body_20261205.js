// Offline test for the 2026-12-05 body package (worker 1): survival, combat, movement and
// exploration. Connects to nothing. The pure helpers (aimBow yaw, sign wrapping, armor, food,
// frontier cells) are checked directly; the wiring (mine multi-block and harvest tool, collect
// metadata and stack sums, multi-color beds, give_item's look, allowFreeMotion, explore, the
// survival reflex ticks) runs on the same kind of stub body as test_offline_20261123.js.
// Run: node test_body_20261205.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { Vec3 } = require('vec3');

// the module reads these at load; a throwaway data root keeps the real data/ untouched
process.env.LLM_KEY = 'offline-test-not-a-key';
process.env.BOT_NAME = 'BodyTest';
process.env.DARWIN_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'darwin-body-'));
process.env.RCON_PASS = '';
process.env.IDLE_WAKE_MS = '600000';
process.env.DARWIN_OFFLINE_BODY = ''; // first require: the pure exports only, no bot built
process.env.DARWIN_WORLD_CONFIRM_MS = '60';
process.env.DARWIN_ACTION_DEADLINE_MS = '6000';
process.env.DARWIN_AUTO_REFLEXES = '1';

const R = require('./lib/body_reflex.js');

let passed = 0;
const report = (ok, name, e) => { process.stdout.write((ok ? 'ok   ' : 'FAIL ') + name + '\n'); if (!ok) { process.stdout.write('     ' + (e && e.message || e) + '\n'); process.exitCode = 1; } else passed++; };
const testImg = (name, fn) => { try { fn(); report(true, name); } catch (e) { report(false, name, e); } };
const testImgAsync = (name, fn) => fn().then(() => report(true, name), (e) => report(false, name, e));

const W = require('./darwin-agent.js'); // plain require: PURE_EXPORTS only, no bot yet

// ---------- pure checks: aimBow yaw math ----------
// the convention of facingWord and the dash: forward is (-sin(yaw), cos(yaw)), so yaw = atan2(-dx, dz).
// The old mirrored sign atan2(-dx, -dz) made the body face exactly away from its target.
function yawFor(dx, dz) { return Math.atan2(-dx, dz); }
testImg('aimBow yaw math: atan2(-dx, dz) matches yawForDir, the old sign faced away', () => {
  // a target due north matches yawForDir("north"): in this world north is -z, yaw PI
  const north = yawFor(0, -10);
  assert.ok(Math.abs(Math.abs(north) - Math.PI) < 1e-9 && Math.abs(north - W.yawForDir('north')) < 1e-9, 'north yaw is +-PI, matching yawForDir; the old sign gave 0');
  const south = yawFor(0, 10);
  assert.ok(Math.abs(south - 0) < 1e-9, 'south yaw is 0');
  const east = yawFor(10, 0);
  assert.ok(Math.abs(east + Math.PI / 2) < 1e-9, 'east yaw is -PI/2');
  // the whole compass agrees with the body's own yawForDir
  const DIR8 = {
    north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0],
    northeast: [0.707, -0.707], northwest: [-0.707, -0.707], southeast: [0.707, 0.707], southwest: [-0.707, 0.707],
  };
  for (const w of Object.keys(DIR8)) {
    assert.ok(Math.abs(yawFor(DIR8[w][0] * 8, DIR8[w][1] * 8) - W.yawForDir(w)) < 1e-9, w + ' agrees with yawForDir');
  }
  // the forward vector of the yaw points at the target: (fx, fz) parallel to (dx, dz)
  for (const [dx, dz] of [[3, 4], [-4, 3], [-5, -12], [2, -2]]) {
    const y = yawFor(dx, dz);
    const fx = -Math.sin(y), fz = Math.cos(y);
    const cross = fx * dz - fz * dx;
    assert.ok(Math.abs(cross) < 1e-9, `forward aims at the target for (${dx}, ${dz})`);
    assert.ok(fx * dx + fz * dz > 0, 'forward points toward, not away');
  }
  // the file itself: the fixed form appears, the mirrored form never (as aimBow's own yaw)
  const src = fs.readFileSync(path.join(__dirname, 'darwin-agent.js'), 'utf8');
  assert.ok(src.includes('const yaw = Math.atan2(-dx, dz);'), 'aimBow uses the fixed form');
  assert.ok(!src.includes('Math.atan2(-dx, -dz)'), 'the mirrored form is gone');
});

// ---------- pure checks: sign wrapping (placeOne) ----------
testImg('wrapSignText lays words on 4 lines of 15, whole words where they fit', () => {
  assert.deepStrictEqual(W.wrapSignText('hello'), ['hello']);
  assert.deepStrictEqual(W.wrapSignText('the quick brown fox jumps over the lazy dog'),
    ['the quick brown', 'fox jumps over', 'the lazy dog']);
  assert.deepStrictEqual(W.wrapSignText('x'.repeat(50)), ['x'.repeat(15), 'x'.repeat(15), 'x'.repeat(15), 'x'.repeat(5)]);
  assert.deepStrictEqual(W.wrapSignText('   '), []);
  const lines = W.wrapSignText('one two three four five six seven eight nine ten eleven twelve thirteen');
  assert.strictEqual(lines.length, 4); // at most four
  for (const line of lines) assert.ok(line.length <= 15, JSON.stringify(line));
});

testImg('mapChar gives distinct symbols for chest, furnace, table, door, glass, bed, torch vs wall', () => {
  assert.strictEqual(W.mapChar({ name: 'chest', boundingBox: 'block' }), 'C');
  assert.strictEqual(W.mapChar({ name: 'furnace', boundingBox: 'block' }), 'F');
  assert.strictEqual(W.mapChar({ name: 'crafting_table', boundingBox: 'block' }), 'K');
  assert.strictEqual(W.mapChar({ name: 'oak_door', boundingBox: 'empty' }), 'D');
  assert.strictEqual(W.mapChar({ name: 'glass', boundingBox: 'block' }), 'G');
  assert.strictEqual(W.mapChar({ name: 'red_bed', boundingBox: 'block' }), 'B');
  assert.strictEqual(W.mapChar({ name: 'torch', boundingBox: 'empty' }), 'i');
  assert.strictEqual(W.mapChar({ name: 'cobblestone', boundingBox: 'block' }), 'b');
});

// ---------- pure checks: armor, weapons, food, hostiles ----------
testImg('armor tiers rank pieces and pick the best carried for a slot', () => {
  assert.ok(R.armorScore('diamond_helmet') > R.armorScore('iron_helmet'));
  assert.ok(R.armorScore('iron_chestplate') > R.armorScore('leather_chestplate'));
  assert.strictEqual(R.armorScore('stone_pickaxe'), 0, 'a tool is not armor');
  const inv = [{ name: 'leather_boots' }, { name: 'diamond_boots' }, { name: 'golden_boots' }];
  assert.strictEqual(R.bestArmorFor(inv, 'feet').name, 'diamond_boots');
  assert.strictEqual(R.bestArmorFor(inv, 'head'), null);
  assert.strictEqual(R.bestArmorFor([], 'head'), null);
});
testImg('bestWeaponFrom and chooseFood pick the best carried', () => {
  assert.strictEqual(R.bestWeaponFrom([{ name: 'stone_sword' }, { name: 'iron_sword' }]).name, 'iron_sword');
  assert.strictEqual(R.bestWeaponFrom([{ name: 'wooden_sword' }]).name, 'wooden_sword');
  assert.strictEqual(R.bestWeaponFrom([{ name: 'stone_axe' }]).name, 'stone_axe');
  // the body's order: any sword above any axe, as the agent's own WEAPON_ORDER always held
  assert.strictEqual(R.bestWeaponFrom([{ name: 'stone_axe' }, { name: 'wooden_sword' }]).name, 'wooden_sword');
  assert.strictEqual(R.bestWeaponFrom([{ name: 'dirt' }]), null);
  const reg = { foodsByName: { bread: { food: 5, saturation: 6 }, apple: { food: 4, saturation: 2.4 } } };
  assert.strictEqual(R.chooseFood([{ name: 'apple' }, { name: 'bread' }], reg).name, 'bread');
  assert.strictEqual(R.chooseFood([{ name: 'dirt' }], reg), null);
  assert.strictEqual(R.chooseFood([{ name: 'apple' }], {}), null, 'no registry: nothing known to be food');
});
testImg('isHostileEntity reads type, kind and name', () => {
  assert.strictEqual(R.isHostileEntity({ type: 'hostile' }), true);
  assert.strictEqual(R.isHostileEntity({ kind: 'Hostile mobs' }), true);
  assert.strictEqual(R.isHostileEntity({ name: 'creeper' }), true);
  assert.strictEqual(R.isHostileEntity({ name: 'zombie_villager' }), true);
  assert.strictEqual(R.isHostileEntity({ name: 'cow' }), false);
  assert.strictEqual(R.isHostileEntity({ name: 'item' }), false);
});
testImg('frontier cells are chunk-sized and signed', () => {
  assert.strictEqual(R.cellKey(0, 0), '0,0');
  assert.strictEqual(R.cellKey(15, -1), '0,-1');
  assert.strictEqual(R.cellKey(16, -17), '1,-2');
  assert.strictEqual(R.cellKey(-16, 31), '-1,1');
});

// ---------- the reflex helpers on a stub body (no agent wiring yet) ----------
function stubReflexBot() {
  const equipped = [];
  const controls = {};
  const b = {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    health: 20, food: 20, oxygenLevel: 20,
    inventory: { items: () => [], slots: {} },
    registry: { foodsByName: { bread: { food: 5, saturation: 6 } } },
    entities: {},
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    equip: async (it, slot) => { equipped.push([it.name, slot]); },
    setControlState: (k, v) => { controls[k] = v; },
    activateItem: async () => {},
    lookAt: async () => {},
    attack: () => {},
    heldItem: null,
    _equipLog: equipped, _controls: controls,
  };
  return b;
}
testImgAsync('autoArmor puts the best pieces on in slot order, and skips slots already wearing better', async () => {
  const b = stubReflexBot();
  b.inventory.items = () => [{ name: 'leather_helmet', count: 1 }, { name: 'diamond_chestplate', count: 1 }, { name: 'iron_boots', count: 1 }];
  const h = R.create(b, {});
  const notes = await h.autoArmor();
  assert.deepStrictEqual(b._equipLog, [['leather_helmet', 'head'], ['diamond_chestplate', 'torso'], ['iron_boots', 'feet']], JSON.stringify(b._equipLog));
  assert.strictEqual(notes.length, 3);
  b.inventory.slots[5] = { name: 'diamond_helmet' }; // a better helmet already on the head
  b.inventory.items = () => [{ name: 'iron_helmet', count: 1 }];
  b._equipLog.length = 0;
  const notes2 = await h.autoArmor();
  assert.deepStrictEqual(b._equipLog, []);
  assert.strictEqual(notes2.length, 0);
});
testImgAsync('survivalTick: drowning kicks up when the air runs out and nothing else runs', async () => {
  const b = stubReflexBot();
  const h = R.create(b, {});
  b.oxygenLevel = 20;
  assert.deepStrictEqual(await h.survivalTick({ airGauge: () => b.oxygenLevel }), []);
  b.oxygenLevel = 6;
  b.blockAt = () => ({ name: 'water', boundingBox: 'empty' });
  const notes = await h.survivalTick({ airGauge: () => b.oxygenLevel });
  assert.strictEqual(notes.filter(n => n.kind === 'breath').length, 1);
  assert.ok(notes[0].note.includes('breath 6 of 20'), notes[0].note);
  // busy (a swim already runs): no kick
  const notes2 = await h.survivalTick({ airGauge: () => b.oxygenLevel, busy: () => true });
  assert.strictEqual(notes2.length, 0);
});
testImgAsync('survivalTick: low health with a hostile near flees; hunger without a hostile eats', async () => {
  const b = stubReflexBot();
  let fled = null, ate = null;
  const h = R.create(b, {});
  b.entities[7] = { name: 'zombie', position: new Vec3(2, 64, 0), isValid: true };
  b.health = 4;
  const notes = await h.survivalTick({ flee: async (t) => { fled = t; }, eat: async (it) => {} });
  assert.strictEqual(fled && fled.name, 'zombie');
  assert.strictEqual(notes.filter(n => n.kind === 'flee').length, 1);
  // the fleeHp trait: a steadier body (fleeHp 3) holds its ground at 4
  b._darwinTraits = { fleeHp: 3 };
  fled = null;
  const notes2 = await h.survivalTick({ flee: async (t) => { fled = t; } });
  assert.strictEqual(fled, null);
  assert.strictEqual(notes2.length, 0);
  b._darwinTraits = {};
  // hunger: safe and idle, the best food
  b.health = 20;
  b.food = 10;
  delete b.entities[7];
  b.inventory.items = () => [{ name: 'bread', count: 2 }];
  const notes3 = await h.survivalTick({ eat: async (it) => { ate = it.name; } });
  assert.strictEqual(ate, 'bread');
  assert.strictEqual(notes3.filter(n => n.kind === 'eat').length, 1);
  // a hostile within 6 blocks: no eating
  b.entities[8] = { name: 'skeleton', position: new Vec3(4, 64, 0), isValid: true };
  ate = null;
  const notes4 = await h.survivalTick({ eat: async (it) => { ate = it.name; } });
  assert.strictEqual(ate, null);
  delete b.entities[8];
});
testImgAsync('survivalTick: in lava, the water bucket is taken up; without one the body moves away', async () => {
  const b = stubReflexBot();
  const h = R.create(b, {});
  b.blockAt = (v) => ({ name: v.y < 64 ? 'lava' : 'air', boundingBox: 'empty' });
  b.inventory.items = () => [{ name: 'water_bucket', count: 1 }];
  const notes = await h.survivalTick({});
  assert.deepStrictEqual(b._equipLog, [['water_bucket', 'hand']], JSON.stringify(b._equipLog));
  assert.strictEqual(notes.filter(n => n.kind === 'lava').length, 1);
  b._equipLog.length = 0;
  b.inventory.items = () => [];
  let moved = false;
  const notes2 = await h.survivalTick({ moveAway: async () => { moved = true; } });
  assert.ok(moved, 'with no bucket the body moves away');
  assert.strictEqual(notes2.filter(n => n.kind === 'lava').length, 1);
  assert.deepStrictEqual(b._equipLog, []);
});
testImgAsync('melee backs away from a creeper under 3.5 blocks instead of striking it', async () => {
  const b = stubReflexBot();
  const attacks = [];
  b.attack = (e) => { attacks.push(e); };
  b.inventory.items = () => [{ name: 'iron_sword', count: 1 }, { name: 'shield', count: 1 }];
  const h = R.create(b, {});
  const creeper = { name: 'creeper', position: new Vec3(2.5, 64, 0.5), isValid: true };
  const r = await h.melee(creeper, { num: 1 });
  assert.strictEqual(attacks.length, 0, 'a creeper that close is not struck');
  assert.strictEqual(r.done, 0);
  // far enough: one clean strike, weapon and shield taken up
  creeper.position = new Vec3(4.2, 64, 0.5);
  const r2 = await h.melee(creeper, { num: 1 });
  assert.strictEqual(r2.done, 1);
  assert.deepStrictEqual(b._equipLog, [['iron_sword', 'hand'], ['shield', 'off-hand']], JSON.stringify(b._equipLog));
});
testImgAsync('melee gives up on a target it cannot reach, and stops when pulled away', async () => {
  const b = stubReflexBot();
  const h = R.create(b, { walkTo: async () => ({ arrived: false }) });
  const far = { name: 'zombie', position: new Vec3(30, 64, 0), isValid: true };
  const r = await h.melee(far, { num: 3 });
  assert.strictEqual(r.done, 0);
  assert.ok(r.gaveUp >= 25, 'the gap is named: ' + r.gaveUp);
  const moved = { name: 'zombie', position: new Vec3(3, 64, 0), isValid: true };
  b.attack = () => {};
  const r3 = await h.melee(moved, { num: 5, abandoned: () => true });
  assert.strictEqual(r3.done, 0);
  assert.strictEqual(r3.pulledAway, true);
});
testImgAsync('melee jump-crits on a safe target, never on a creeper or an empty stomach', async () => {
  const jumps = [];
  const b = stubReflexBot();
  b.food = 20;
  b.setControlState = (k, v) => { if (k === 'jump') jumps.push(v); };
  b.attack = () => {};
  const h = R.create(b, {});
  const z = { name: 'zombie', position: new Vec3(2, 64, 0), isValid: true };
  await h.melee(z, { num: 1 });
  assert.ok(jumps.includes(true), 'a jump-crit against the zombie');
  jumps.length = 0;
  b.food = 5; // too hungry to spend fat on a jump
  await h.melee(z, { num: 1 });
  assert.ok(!jumps.includes(true), 'no jump-crit on an empty stomach');
  jumps.length = 0;
  const c = { name: 'creeper', position: new Vec3(3.8, 64, 0), isValid: true };
  b.food = 20;
  await h.melee(c, { num: 1 });
  assert.ok(!jumps.includes(true), 'never a jump next to a creeper');
});

// ---------- the frontier on a stub world ----------
function stubWorldBot(surfaceOf) {
  const b = stubReflexBot();
  b.blockAt = (v) => {
    const s = surfaceOf(v.x, v.z);
    if (!s) return null;
    if (v.y === s.y - 1) return { name: s.name, boundingBox: 'block' };
    return null; // over the surface: open sky
  };
  return b;
}
testImg('pickFrontierSector prefers the least-visited sector, and names its visits', () => {
  const b = stubWorldBot(() => ({ y: 64, name: 'grass_block' }));
  const h = R.create(b, {});
  const pick = h.pickFrontierSector(32);
  assert.ok(pick, 'a pick exists');
  assert.ok(['north', 'south', 'east', 'west', 'northeast', 'northwest', 'southeast', 'southwest'].includes(pick.sector), pick.sector);
  assert.strictEqual(pick.visits, 0, 'nothing visited yet');
  assert.strictEqual(pick.y, 64);
  // ground is remembered: wear one sector's cell down, and the pick moves to fresh ground
  h.noteVisit(pick.x, pick.z); h.noteVisit(pick.x, pick.z); h.noteVisit(pick.x, pick.z);
  const pick2 = h.pickFrontierSector(32);
  assert.strictEqual(pick2.visits, 0);
  assert.notStrictEqual(pick2.sector, pick.sector, 'the worn sector is left for fresh ground');
});
testImg('pickFrontierSector tries nearer distances when the far column has no ground', () => {
  const b = stubWorldBot((x, z) => (Math.hypot(x - 0.5, z - 0.5) <= 12 ? { y: 64, name: 'grass_block' } : null));
  const h = R.create(b, {});
  const pick = h.pickFrontierSector(48);
  assert.ok(pick, 'a nearer standoff was found');
  assert.ok(Math.hypot(pick.x - 0.5, pick.z - 0.5) <= 15, 'the pick is on the ground ring');
  const b2 = stubWorldBot(() => null); // no ground anywhere
  assert.strictEqual(R.create(b2, {}).pickFrontierSector(48), null);
});
testImg('surfaceAt wants two open blocks over solid ground', () => {
  const b = stubReflexBot();
  const solidAt = (y) => y === 63;
  b.blockAt = (v) => (solidAt(v.y) ? { name: 'stone', boundingBox: 'block' } : (v.y < 63 ? null : null));
  const h = R.create(b, {});
  // stone at 63, nothing above (null = unloaded/air to the walker): standable
  const s = h.surfaceAt(0, 64, 0);
  assert.ok(s && s.y === 64 && s.block === 'stone', JSON.stringify(s));
});
testImgAsync('explore walks the frontier and reports the ground and the beings', async () => {
  const b = stubWorldBot(() => ({ y: 64, name: 'grass_block' }));
  let walkedTo = null;
  const h = R.create(b, {
    walkTo: async (x, y, z) => { walkedTo = [x, y, z]; b.entity.position = new Vec3(x + 0.5, y, z + 0.5); return { arrived: true }; },
  });
  b.entities[9] = { name: 'sheep', position: new Vec3(1.5, 64, 1.5) };
  const r = await h.explore({ range: 10, sight: 16 });
  assert.strictEqual(r.ok, true);
  assert.ok(r.said.includes('you walked'), r.said);
  assert.ok(r.said.includes('ground no memory of yours had touched'), r.said);
  assert.ok(r.said.includes('sheep'), 'the beings met are named');
  assert.ok(Array.isArray(walkedTo) && walkedTo.length === 3);
  assert.ok(h.visited.size >= 2, 'both the start and the end are remembered');
  for (let i = 0; i < 8; i++) h.noteVisit(10.5, 0.5);
  const bStay = stubWorldBot(() => ({ y: 64, name: 'grass_block' }));
  const hStay = R.create(bStay, { walkTo: async (x, y, z) => { bStay.entity.position = new Vec3(x + 0.5, y, z + 0.5); return { arrived: true }; } });
  const sectors = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0], northeast: [0.7071, -0.7071], northwest: [-0.7071, -0.7071], southeast: [0.7071, 0.7071], southwest: [-0.7071, 0.7071] };
  for (const [, [dx, dz]] of Object.entries(sectors)) {
    for (const dist of [48, 29, 14, 10, 6]) hStay.noteVisit(Math.round(0.5 + dx * dist), Math.round(0.5 + dz * dist));
  }
  const r2 = await hStay.explore({ sight: 9 });
  assert.ok(r2.said.includes('your legs remembered'), 'when nearby cells were walked before, explore names its memory: ' + r2.said);
  const h2 = R.create(b, { walkTo: async () => ({ arrived: false }) });
  const r3 = await h2.explore({ sight: 9 });
  assert.strictEqual(r3.ok, false);
  assert.ok(r3.said.includes('did not arrive'), r3.said);
});
testImgAsync('the DARWIN_AUTO_REFLEXES=0 switch turns the reflexes off', async () => {
  const b = stubReflexBot();
  const h = R.create(b, { enabled: false });
  assert.strictEqual((await h.autoArmor()).length, 0);
  assert.strictEqual((await h.survivalTick({})).length, 0);
  const z = { name: 'zombie', position: new Vec3(2, 64, 0), isValid: true };
  assert.strictEqual((await h.melee(z, { num: 1 })).done, 0);
  assert.strictEqual((await h.explore({})).ok, false);
  assert.deepStrictEqual(b._equipLog, []);
});

// ---------- the wiring on the stub body (like test_offline_20261123.js) ----------
const sent = [];
const stones = new Map();  // "x,y,z" -> true
const logs2 = new Map();   // "x,y,z" -> 'oak_log' | 'birch_log'
const beds = new Map();    // "x,y,z" -> 'red_bed' | 'blue_bed' | 'bedrock'
const inv2 = [];
const walks = [];
const looks = [];
const sleptIn = [];
let survivedKickedOut = null;

function makeStubBody() {
  const b = new EventEmitter();
  b._client = new EventEmitter();
  b._client.write = () => {};
  b.version = '1.21.4';
  b.loadPlugin = () => {};
  b.entity = { id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0 };
  b.entities = {}; b.players = {};
  b.health = 20; b.food = 20; b.oxygenLevel = 20;
  b.time = { timeOfDay: 1000, day: 0, time: 1000 };
  b.registry = {
    blocksArray: [{ id: 0, name: 'air', diggable: true }, { id: 1, name: 'stone', diggable: true }],
    blocksByName: {
      air: { id: 0, name: 'air', drops: [] },
      stone: { id: 1, name: 'stone', drops: [35] },
      fire: { id: 40, name: 'fire', drops: [] },
      water: { id: 41, name: 'water', drops: [] },
      lava: { id: 42, name: 'lava', drops: [] },
      sand: { id: 43, name: 'sand', drops: [] },
      gravel: { id: 44, name: 'gravel', drops: [] },
      ladder: { id: 45, name: 'ladder', drops: [] },
      oak_log: { id: 11, name: 'oak_log', drops: [60] },
      birch_log: { id: 12, name: 'birch_log', drops: [61] },
      red_bed: { id: 21, name: 'red_bed', drops: [] },
      blue_bed: { id: 22, name: 'blue_bed', drops: [] },
      bedrock: { id: 23, name: 'bedrock', drops: [] },
      chest: { id: 3, name: 'chest', drops: [] },
      crafting_table: { id: 2, name: 'crafting_table', drops: [] },
    },
    itemsByName: { oak_log: { id: 60, name: 'oak_log' }, birch_log: { id: 61, name: 'birch_log' }, apple: { id: 70, name: 'apple' } },
    foodsByName: { apple: { food: 4, saturation: 2.4 } },
    items: { 60: { id: 60, name: 'oak_log' }, 61: { id: 61, name: 'birch_log' }, 35: { id: 35, name: 'cobblestone' } },
  };
  b.inventory = new EventEmitter();
  b.inventory.items = () => inv2;
  b.inventory.count = (id) => inv2.filter(i => i.type === id).reduce((a, i) => a + i.count, 0);
  b.heldItem = null;
  const addInv = (name, type, n) => { const it = inv2.find(i => i.name === name); if (it) it.count += n; else inv2.push({ name, type, count: n }); };
  b._addInv = addInv;
  b.blockAt = (v) => {
    if (!v) return null;
    const k = `${v.x},${v.y},${v.z}`;
    if (stones.has(k)) return { name: 'stone', type: 1, boundingBox: 'block', position: v };
    if (logs2.has(k)) { const nm = logs2.get(k); return { name: nm, type: nm === 'oak_log' ? 11 : 12, boundingBox: 'block', position: v }; }
    if (beds.has(k)) { const nm = beds.get(k); return { name: nm, type: nm === 'red_bed' ? 21 : nm === 'blue_bed' ? 22 : 23, boundingBox: 'block', position: v }; }
    if (v.y === 63) return { name: 'stone', type: 1, boundingBox: 'block', position: v }; // ground everywhere at 63
    return { name: 'air', type: 0, boundingBox: 'empty', position: v };
  };
  b.findBlocks = (o) => {
    const ids = Array.isArray(o.matching) ? o.matching : [o.matching];
    const typeIdOf = (nm) => nm === 'stone' ? 1 : nm === 'oak_log' ? 11 : nm === 'birch_log' ? 12 : nm === 'red_bed' ? 21 : nm === 'blue_bed' ? 22 : 23;
    const all = [...stones.entries()].map(([k, v2]) => [k, 'stone'])
      .concat([...logs2.entries()]).concat([...beds.entries()]);
    const out = [];
    for (const [k, nm] of all) {
      if (!ids.includes(typeIdOf(nm))) continue;
      const [x, y, z] = k.split(',').map(Number);
      const d = Math.hypot(x - (o.point ? o.point.x : 0.5), z - (o.point ? o.point.z : 0.5));
      if (o.maxDistance !== undefined && d > o.maxDistance) continue;
      out.push(new Vec3(x, y, z));
      if (o.count && out.length >= o.count) break;
    }
    return out;
  };
  const equipLog = [];
  const heldAtDig = [];
  b.dig = async (blk) => {
    await new Promise(r => setTimeout(r, 30));
    heldAtDig.push(b.heldItem ? b.heldItem.name : null);
    const k = `${blk.position.x},${blk.position.y},${blk.position.z}`;
    const nm = logs2.get(k);
    if (nm) { logs2.delete(k); addInv(nm, nm === 'oak_log' ? 60 : 61, 1); }
    if (stones.has(k)) { stones.delete(k); addInv('cobblestone', 35, 1); }
  };
  b.equip = async (it, slot) => {
    if (slot === 'hand' || slot === undefined) b.heldItem = it;
    equipLog.push([it.name, slot]);
  };
  b._equipLog = equipLog;
  b._heldAtDig = heldAtDig;
  b.pathfinder = {
    goal: null, moving: false, mode: 'move',
    bestHarvestTool: (blk) => ((blk.name === 'oak_log' || blk.name === 'birch_log') ? { name: 'iron_axe', count: 1, type: 99 } : null),
    setMovements() {}, setGoal() {}, isMoving() { return this.moving; },
    async goto(g) {
      walks.push([g.x, g.y, g.z]);
      if (this.mode === 'move') {
        b.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5);
        for (const id of Object.keys(b.entities)) {
          const e = b.entities[id];
          if (!e || e.name !== 'item' || !e.position) continue;
          if (e.position.distanceTo(b.entity.position) <= 2.5) {
            const st = typeof e.getDroppedItem === 'function' ? e.getDroppedItem() : null;
            const nm = (st && st.name) || String(e.displayName || '').toLowerCase().replace(/\s+/g, '_');
            const cnt = (st && st.count) || 1;
            const itemInfo = b.registry.itemsByName[nm] || { id: 999 };
            addInv(nm, itemInfo.id, cnt);
            delete b.entities[id];
          }
        }
      }
    },
  };
  b.clearControlStates = () => {}; b.setControlState = () => {};
  b.look = (yaw) => {} ; b.lookAt = async (target, force) => { looks.push({ x: target.x, y: target.y, z: target.z, force }); };
  b.waitForChunksToLoad = async () => {};
  b.chat = (t) => sent.push(t);
  b.attack = () => {};
  b.activateItem = async () => {}; b.deactivateItem = async () => {};
  b.sleep = async (blk) => { sleptIn.push(blk.name); };
  b.toss = async () => {};
  b.consume = async () => {};
  return b;
}
const stub2 = makeStubBody();
require('mineflayer').createBot = () => stub2;
global.fetch = () => new Promise(() => {}); // the model is never called in these tests
console.log = () => {}; // the agent's own events do not flood the output
delete require.cache[require.resolve('./darwin-agent.js')];
process.env.DARWIN_OFFLINE_BODY = '1';
const B = require('./darwin-agent.js');
const BS = B.state;

(async () => {
  const step = async (name, fn) => {
    try { await fn(); passed++; process.stdout.write('ok   ' + name + '\n'); }
    catch (e) { process.stdout.write('FAIL ' + name + '\n     ' + (e && e.message) + '\n'); process.exitCode = 1; }
  };

  await step('allowFreeMotion: the file sets the real flag, the typo is gone', async () => {
    const src = fs.readFileSync(path.join(__dirname, 'darwin-agent.js'), 'utf8');
    assert.ok(src.includes('m.allowFreeMotion = true'), 'the real flag is set');
    assert.ok(!src.includes('allowFreeINF'), 'the typo appears nowhere');
    // the real Movements object accepts the flag
    const M = require('mineflayer-pathfinder').Movements;
    const realReg = require('minecraft-data')('1.21.4');
    const m = new M({ registry: realReg });
    m.allowFreeMotion = true;
    assert.strictEqual(m.allowFreeMotion, true);
    assert.strictEqual(m.allowFreeINF, undefined);
  });

  await step('mine matches every *_log variant and digs each with the best harvest tool', async () => {
    inv2.length = 0; logs2.clear(); stub2._heldAtDig.length = 0; walks.length = 0;
    stub2.entity.position = new Vec3(0.5, 64, 0.5);
    logs2.set('3,64,0', 'oak_log');
    logs2.set('-3,64,2', 'birch_log');
    const r = await B.INTENTS.mine({ target: 'log', count: 4 });
    assert.strictEqual(r.count, 2, JSON.stringify(r));
    assert.strictEqual(r.ok, true);
    assert.strictEqual(logs2.size, 0, 'both variants gone from the world');
    assert.strictEqual(stub2._heldAtDig.filter(x => x === 'iron_axe').length, 2, 'the best harvest tool before every dig: ' + JSON.stringify(stub2._heldAtDig));
    assert.strictEqual(inv2.filter(i => i.name === 'oak_log').reduce((a, i) => a + i.count, 0), 1);
    assert.strictEqual(inv2.filter(i => i.name === 'birch_log').reduce((a, i) => a + i.count, 0), 1);
    assert.ok(r.said.includes('you are holding what came loose'), r.said);
  });

  await step('mine with an exact name digs only that variant', async () => {
    inv2.length = 0; logs2.clear(); stub2._heldAtDig.length = 0;
    logs2.set('3,64,0', 'oak_log');
    logs2.set('-3,64,2', 'birch_log');
    const r = await B.INTENTS.mine({ target: 'oak_log', count: 2 });
    assert.strictEqual(r.count, 1, JSON.stringify(r));
    assert.ok(logs2.has('-3,64,2'), 'the birch log was left standing');
    logs2.clear();
  });

  await step('collect reads the 1.21.4 dropped stack metadata, not the stale displayName alone', async () => {
    inv2.length = 0; walks.length = 0;
    stub2.pathfinder.mode = 'move';
    stub2.entities[5] = {
      id: 5, name: 'item', position: new Vec3(2, 64, 0),
      getDroppedItem: () => ({ name: 'birch_log', count: 3 }), // what the packet really holds
      displayName: 'Oak Log',                                  // stale: would be 'oak log' if trusted
    };
    const r = await B.INTENTS.collect({ target: 'birch_log' });
    assert.ok(r.said.includes('3 birch log'), 'gathered by the metadata name: ' + r.said);
    delete stub2.entities[5];
    // no getDroppedItem, no metadata: the displayName is the last resort
    stub2.entities[6] = { id: 6, name: 'item', position: new Vec3(2, 64, 0), displayName: 'oak log' };
    const r2 = await B.INTENTS.collect({ target: 'oak log' });
    assert.ok(!r2.said.includes('nothing came'), 'the fallback name matched: ' + r2.said);
    delete stub2.entities[6];
  });

  await step('collect sums duplicate stacks instead of overwriting them', async () => {
    inv2.length = 0;
    inv2.push({ name: 'oak_log', type: 60, count: 32 });
    inv2.push({ name: 'oak_log', type: 60, count: 16 }); // 48 before, in two stacks
    stub2.entities[7] = { id: 7, name: 'item', position: new Vec3(2, 64, 0), getDroppedItem: () => ({ name: 'oak_log', count: 8 }) };
    const r = await B.INTENTS.collect({ target: 'oak_log' });
    assert.ok(r.said.includes('8 oak log'), 'both pre-existing stacks summed (48 -> 56 = +8): ' + r.said);
    assert.ok(!r.said.includes('24 oak log'), r.said);
    delete stub2.entities[7];
  });

  await step('collect reaches things 12 blocks out (range 20, was 9)', async () => {
    walks.length = 0;
    stub2.pathfinder.mode = 'move';
    stub2.entities[8] = { id: 8, name: 'item', position: new Vec3(12.5, 64, 0.5), displayName: 'apple' };
    const r = await B.INTENTS.collect({ target: 'apple' });
    assert.ok(walks.some(w => Math.hypot(w[0] - 12, w[2] - 0) < 2), 'walked to the item 12 blocks out');
    delete stub2.entities[8];
  });

  await step('sleep walks to and lies in a bed of any color, never bedrock', async () => {
    stub2.pathfinder.mode = 'move';
    stub2.time.timeOfDay = 14000; // night
    beds.set('10,64,10', 'red_bed');
    beds.set('-10,64,-10', 'blue_bed');
    sleptIn.length = 0;
    const r = await B.INTENTS.sleep();
    assert.strictEqual(r.said, 'you slept; it is a new day', r.said);
    assert.deepStrictEqual(sleptIn, ['red_bed'], 'the nearer bed, by color');
    beds.delete('10,64,10');
    beds.set('11,63,-9', 'bedrock'); // a decoy: bedrock holds 'bed' as a substring
    sleptIn.length = 0;
    const r2 = await B.INTENTS.sleep();
    assert.strictEqual(r2.said, 'you slept; it is a new day', r2.said);
    assert.deepStrictEqual(sleptIn, ['blue_bed'], 'the blue one, and bedrock never lay in');
    beds.clear();
    stub2.time.timeOfDay = 1000; // day again
    const r3 = await B.INTENTS.sleep();
    assert.strictEqual(r3.said, 'it is not night; sleep pulls at you but the sun holds your eyes');
  });

  await step('give_item looks at the recipient before the toss', async () => {
    looks.length = 0;
    stub2.entities[9] = { id: 9, username: 'Osk', type: 'player', name: 'player', position: new Vec3(2, 64, 0) };
    inv2.length = 0;
    stub2._addInv('apple', 70, 5);
    const r = await B.INTENTS.give_item({ to: 'Osk', item: 'apple', count: 2 });
    assert.ok(looks.length >= 1, 'the body turned its eyes first');
    const look = looks[looks.length - 1];
    assert.ok(Math.abs(look.x - 2) < 0.01 && Math.abs(look.z - 0) < 0.01, JSON.stringify(look));
    assert.ok(Math.abs(look.y - 65.2) < 0.01, 'the look is at their middle (64 + 1.2): ' + look.y);
    assert.ok(look.force === true, 'the look settles before the hands open');
    assert.ok(r.said.includes("you set 2 apple at Osk's feet"), r.said);
    delete stub2.entities[9];
  });

  await step('swing uses the reflex melee: best sword, shield in the off-hand, clean words', async () => {
    inv2.length = 0;
    stub2._equipLog.length = 0;
    stub2._addInv('stone_sword', 90, 1);
    stub2._addInv('iron_sword', 91, 1);
    stub2._addInv('shield', 92, 1);
    let attacks = 0;
    stub2.attack = () => { attacks++; };
    stub2.entities[30] = { id: 30, name: 'zombie', type: 'hostile', position: new Vec3(2, 64, 0.5), isValid: true };
    const r = await B.INTENTS.swing({ target: 'zombie', num: 2 });
    assert.ok(r.said.includes('you swung 2 times at zombie'), r.said);
    assert.strictEqual(attacks, 2);
    assert.ok(stub2._equipLog.some(x => x[0] === 'iron_sword' && x[1] === 'hand'), 'the better sword: ' + JSON.stringify(stub2._equipLog));
    assert.ok(stub2._equipLog.some(x => x[0] === 'shield' && x[1] === 'off-hand'), 'the shield in the off-hand');
    delete stub2.entities[30];
    stub2.attack = () => {};
  });

  await step('explore walks a frontier sector and names what the new ground holds', async () => {
    walks.length = 0;
    stub2.pathfinder.mode = 'move';
    stub2.entity.position = new Vec3(0.5, 64, 0.5);
    const r = await B.INTENTS.explore({ range: 16 });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.ok(r.said.includes('you walked'), r.said);
    assert.ok(/ground no memory of yours had touched|your legs remembered/.test(r.said), r.said);
    assert.ok(walks.length >= 1, 'the body set out');
    // walking north 16 then returning south 16 steps back onto the cell remembered from the start
    stub2.entity.position = new Vec3(0.5, 64, 0.5);
    const rn = await B.INTENTS.explore({ direction: 'north', range: 16 });
    assert.strictEqual(rn.ok, true, JSON.stringify(rn));
    const r2 = await B.INTENTS.explore({ direction: 'south', range: 16 });
    assert.strictEqual(r2.ok, true);
    assert.ok(r2.said.includes('your legs remembered'), 'walking back to visited ground names its memory: ' + r2.said);
    const r3 = await B.INTENTS.explore({ direction: 'sideways' });
    assert.ok(r3.said.includes('you do not know a direction'), r3.said);
    const r4 = await B.INTENTS.explore({ direction: 'north', range: 16 });
    assert.strictEqual(r4.ok, true, JSON.stringify(r4));
    assert.ok(r4.said.includes('you walked north'), r4.said);
  });

  await step('the wired survival reflex: armor on the tick, food when hungry and safe', async () => {
    inv2.length = 0;
    stub2._equipLog.length = 0;
    stub2.registry.foodsByName = { apple: { food: 4, saturation: 2.4 } };
    stub2._addInv('diamond_helmet', 80, 1);
    stub2.health = 20; stub2.food = 20;
    BS.executing = false; BS.currentAction = null; BS.queue.length = 0;
    BS.dead = false; BS.diedHere = false; BS.respawnWoke = false;
    const rHead = stub2._equipLog.filter(x => x[1] === 'head').map(x => x[0]);
    await B.reflexTick();
    assert.deepStrictEqual(stub2._equipLog.filter(x => x[1] === 'head').map(x => x[0]).slice(rHead.length), ['diamond_helmet'],
      'the helmet went on: ' + JSON.stringify(stub2._equipLog));
    // hungry and safe: the apple is eaten without the mind asking
    stub2._equipLog.length = 0;
    stub2.food = 10;
    stub2._addInv('apple', 70, 3);
    let consumed = null;
    stub2.consume = async () => { consumed = stub2.heldItem && stub2.heldItem.name; };
    const resultsBefore = BS.results.length;
    await B.reflexTick();
    assert.strictEqual(consumed, 'apple', 'the apple reached the mouth');
    assert.ok(BS.results.slice(resultsBefore).some(x => x.said && x.said.includes('and safe, your body ate')),
      BS.results.slice(resultsBefore).map(x => x.said).join(' | '));
    stub2.consume = async () => {};
    stub2.food = 20;
  });

  await step('the wired reflex stays quiet in the death window, and while an act runs', async () => {
    // death window: no reflex dresses a corpse
    inv2.length = 0;
    stub2._equipLog.length = 0;
    stub2._addInv('diamond_helmet', 80, 1);
    BS.diedHere = true; BS.respawnWoke = false;
    stub2.food = 10;
    await B.reflexTick();
    assert.deepStrictEqual(stub2._equipLog, [], 'a dead body dresses itself for nothing');
    BS.diedHere = false; BS.respawnWoke = true;
    // busy: no eating while an act from the queue runs
    BS.executing = true;
    stub2._equipLog.length = 0;
    let consumed = null;
    stub2.consume = async () => { consumed = 'apple'; };
    const resultsBefore = BS.results.length;
    await B.reflexTick();
    assert.strictEqual(consumed, null, 'no eating while an act runs');
    assert.ok(!BS.results.slice(resultsBefore).some(x => x.said && x.said.includes('your body ate')), 'nothing said either');
    BS.executing = false;
    stub2.food = 20;
    stub2.consume = async () => {};
  });

  await step('collect skips an unreachable drop instead of retrying it 24 times', async () => {
    inv2.length = 0; walks.length = 0;
    stub2.entity.position = new Vec3(0.5, 64, 0.5);
    stub2.entities = {
      itemBad: { name: 'item', position: new Vec3(4.5, 64, 0.5), getDroppedItem: () => ({ name: 'oak_log', count: 1 }) },
      itemGood: { name: 'item', position: new Vec3(10.5, 64, 0.5), getDroppedItem: () => ({ name: 'apple', count: 2 }) },
    };
    const origGoto = stub2.pathfinder.goto.bind(stub2.pathfinder);
    let badTries = 0;
    stub2.pathfinder.goto = async (g) => {
      if (Math.round(g.x) === 5 || Math.round(g.x) === 4) { badTries++; const e = new Error('no path'); e.name = 'NoPath'; throw e; }
      return origGoto(g);
    };
    const r = await B.INTENTS.collect({ range: 15, max_rounds: 6 });
    stub2.pathfinder.goto = origGoto;
    stub2.entities = {};
    assert.strictEqual(badTries, 1, 'unreachable drop is tried once and skipped, got ' + badTries);
    assert.ok(r.said.includes('2 apple'), 'collect moved on to the reachable drop: ' + r.said);
  });

  await step('hurt detects a solid block closing around the head (suffocation) instead of unseen', async () => {
    BS.results.length = 0; BS.diedHere = true; BS.respawnWoke = false; // prevent wake from starting an unresolved fetch
    stub2.entity.position = new Vec3(0.5, 64, 0.5);
    stones.set('0,65,0', true);
    stub2.health = 18;
    stub2.emit('entityHurt', stub2.entity, null);
    stub2.emit('health');
    await new Promise(r => setTimeout(r, 80));
    stones.delete('0,65,0');
    BS.diedHere = false; BS.respawnWoke = false;
    assert.strictEqual(BS.lastDamage, 'suffocation');
    assert.ok(BS.results.some(r => r.said && r.said.includes('closing around your head (stone)') && r.said.includes('dig free')),
      BS.results.map(r => r.said).join(' | '));
  });

  await step('buildObservation renders 4-height 3D slices under roofs, cursor raycast, and botApi.blockAt', async () => {
    stones.clear(); logs2.clear(); beds.clear();
    stub2.entity.position = new Vec3(0.5, 64, 0.5);
    const origBlockAt = stub2.blockAt;
    const origCursor = stub2.blockAtCursor;
    // build a small roofed shelter around (0,64,0): chest at (1,64,0), door at (0,64,1), stone roof at y=66 covering everything
    const worldMap = new Map();
    for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) worldMap.set(`${x},66,${z}`, { name: 'oak_planks', boundingBox: 'block' });
    worldMap.set('1,64,0', { name: 'chest', boundingBox: 'block' });
    worldMap.set('0,64,1', { name: 'oak_door', boundingBox: 'empty' });
    worldMap.set('0,65,1', { name: 'glass', boundingBox: 'block' });
    stub2.blockAt = (v) => {
      if (!v) return null;
      const k = `${v.x},${v.y},${v.z}`;
      if (worldMap.has(k)) return { ...worldMap.get(k), position: v, diggable: true };
      return origBlockAt(v);
    };
    stub2.blockAtCursor = () => ({ name: 'chest', position: new Vec3(1, 64, 0), face: 4 });
    const obs = B.buildObservation('you opened your eyes');
    assert.ok(obs.includes('Looking at: chest at 1, 64, 0 (west face).'), obs);
    assert.ok(obs.includes('3D space around you (9x9 slices at 4 heights'), obs);
    assert.ok(obs.includes('y-1=63') && obs.includes('y=64') && obs.includes('y+1=65') && obs.includes('y+2=66'), obs);
    // verify the roof 'b' hides nothing indoors: chest 'C' at y=64, door 'D' at y=64, glass 'G' at y=65 all appear in the 3D slice section
    const slicePart = obs.split('3D space around you')[1].split('You carry')[0];
    assert.ok(slicePart.includes('C') && slicePart.includes('D') && slicePart.includes('G') && slicePart.includes('b'), slicePart);
    const beh = await B.INTENTS.run_behavior({
      code: 'const blk = botApi.blockAt(1, 64, 0); const cur = botApi.blockAtCursor(5); return { b: blk && blk.name, s: blk && blk.solid, c: cur && cur.name, f: cur && cur.face };',
    });
    assert.ok(beh.said.includes('"b":"chest"') && beh.said.includes('"s":true') && beh.said.includes('"c":"chest"') && beh.said.includes('"f":"west"'), beh.said);
    stub2.blockAt = origBlockAt;
    stub2.blockAtCursor = origCursor;
  });

  process.stdout.write(`\n${passed} tests passed${process.exitCode ? ', some FAILED' : ''}\n`);
  try { fs.rmSync(process.env.DARWIN_DATA, { recursive: true, force: true }); } catch (e) {}
  process.exit(process.exitCode || 0);
})().catch((e) => { process.stdout.write('harness error: ' + (e && e.stack || e) + '\n'); process.exit(1); });
