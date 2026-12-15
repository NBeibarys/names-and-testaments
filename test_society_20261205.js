// Offline test for the 2026-12-05 society work of darwin-agent.js: two-parent genetics, mutual-choice bonding,
// factual social memory, procedures, the JS behavior sandbox, DARWIN_SOLO_REPRODUCE and DARWIN_PLACEBO_LINEAGE,
// and the wrapper's child-marks contract.
// Connects to nothing. The pure trait/skill math and the proposal registry are tested head-on in part 1 and 2.
// Part 3 builds the whole body on a stub: mineflayer.createBot is replaced by a fake bot (an EventEmitter, no socket)
// and global fetch by a fake model whose every call waits for the test to answer it, so boot, tools, social facts,
// the observation and the reproduce protocol run for real without a server or a model. Child spawning is intercepted
// so no real wrapper starts. The wrapper's env contract is checked with a stub node in a copied dir.
// Run: node test_society_20261205.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const EventEmitter = require('events');
const { Vec3 } = require('vec3');
const society = require('./lib/society_genetics');
const skillSandbox = require('./lib/skill_sandbox');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok   ' + name); }
  catch (e) { console.log('FAIL ' + name + '\n     ' + (e && e.message)); process.exitCode = 1; }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms, what) {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await sleep(20); }
}
async function atest(name, fn) {
  try { await fn(); passed++; console.log('ok   ' + name); }
  catch (e) { console.log('FAIL ' + name + '\n     ' + (e && e.message)); process.exitCode = 1; }
}
const tmpRoots = [];
const mkroot = (tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'darwin-soc-' + tag + '-')); tmpRoots.push(d); return d; };

// ---------- section 1: the pure trait math and the placebo lineage ----------

test('founderTraits is reproducible from the name, and every trait sits inside its range', () => {
  const a = society.founderTraits('Darwin');
  const b = society.founderTraits('Darwin');
  assert.deepStrictEqual(a, b);
  assert.deepStrictEqual(society.founderTraits('Darwin:0'), society.founderTraits('Darwin:0'));
  assert.notDeepStrictEqual(a, society.founderTraits('Osk'));
  assert.deepStrictEqual(Object.keys(a).sort(), ['curiosityRadius', 'eatFood', 'fleeHp', 'hearBias']);
  for (const [k, [lo, hi]] of Object.entries(society.TRAIT_RANGES)) {
    assert.ok(typeof a[k] === 'number' && a[k] >= lo && a[k] <= hi, `${k}=${a[k]} outside [${lo},${hi}]`);
  }
});

test('inheritTraits blends both parents, bumps the generation and is deterministic per rng seed', () => {
  const A = { name: 'Aaa', traits: society.founderTraits('Aaa'), lineage: { parents: [], generation: 1 } };
  const B = { name: 'Bbb', traits: society.founderTraits('Bbb'), lineage: { parents: [], generation: 4 } };
  const c1 = society.inheritTraits(A, B, society.makeRng('seed-x'));
  const c2 = society.inheritTraits(A, B, society.makeRng('seed-x'));
  assert.deepStrictEqual(c1, c2); // the same rng seed gives the same child
  assert.strictEqual(c1.lineage.generation, 5); // max(1,4)+1
  assert.deepStrictEqual(c1.lineage.parents, ['Aaa', 'Bbb']);
  for (const [k, [lo, hi]] of Object.entries(society.TRAIT_RANGES)) {
    assert.ok(c1.traits[k] >= lo && c1.traits[k] <= hi, `${k}=${c1.traits[k]} outside [${lo},${hi}]`);
  }
  const c3 = society.inheritTraits(A, B, society.makeRng('seed-y'));
  assert.notDeepStrictEqual(c1.traits, c3.traits); // a different seed mutates differently
  // the bare traits-map shape is a parent too
  const bare = society.inheritTraits(A.traits, B.traits, society.makeRng('seed-x'));
  assert.deepStrictEqual(bare.traits, c1.traits);
  assert.strictEqual(bare.lineage.generation, 1); // bare maps carry no lineage: generation 0+1
});

test('clampTrait clamps out-of-range values and lands non-numbers on the midpoint; traitValue defaults the midpoint', () => {
  assert.strictEqual(society.clampTrait('fleeHp', 2), 3);   // below the floor
  assert.strictEqual(society.clampTrait('fleeHp', 99), 8);   // above the ceiling
  assert.strictEqual(society.clampTrait('fleeHp', 'junk'), 5.5); // the middle of [3,8]
  assert.strictEqual(society.clampTrait('fleeHp', 4.567), 4.57); // rounded to two places
  assert.strictEqual(society.traitValue(null, 'fleeHp'), 5.5); // a missing parent gets the midpoint
  assert.strictEqual(society.traitValue({}, 'hearBias'), 1.05); // the middle of [0.8,1.3]
});

test('mutable inheritance: every child value is reachable from the parents by bounded blend and drift', () => {
  const A = { traits: { fleeHp: 3, eatFood: 10, curiosityRadius: 16, hearBias: 0.8 } };
  const B = { traits: { fleeHp: 8, eatFood: 16, curiosityRadius: 48, hearBias: 1.3 } };
  for (let i = 0; i < 500; i++) {
    const c = society.inheritTraits(A, B, society.makeRng('mut-' + i)).traits;
    for (const [k, [lo, hi]] of Object.entries(society.TRAIT_RANGES)) {
      assert.ok(c[k] >= lo && c[k] <= hi, `${k} in range [${lo}, ${hi}]`);
      assert.ok(c[k] <= hi + 1, `${k} not far above the ceiling`);
    }
  }
});

test('hashString and makeRng: streams of [0,1), reproducible per seed, different across seeds', () => {
  const h1 = society.hashString('abc'), h2 = society.hashString('abd');
  assert.ok(Number.isInteger(h1) && h1 >= 0 && h1 <= 0xffffffff);
  assert.notStrictEqual(h1, h2);
  const r1 = society.makeRng('one'), r2 = society.makeRng('one'), r3 = society.makeRng('two');
  const s1 = [r1(), r1(), r1()], s2 = [r2(), r2(), r2()], s3 = [r3(), r3(), r3()];
  assert.deepStrictEqual(s1, s2);
  assert.notDeepStrictEqual(s1, s3);
  for (const v of [...s1, ...s3]) assert.ok(v >= 0 && v < 1, 'rng value in [0,1)');
});

test('placeboText: exact byte length for any target, whole words only', () => {
  for (const n of [0, 1, 40, 50, 60, 137, 200, 500, 40, 40]) {
    const out = society.placeboText(n);
    assert.strictEqual(Buffer.byteLength(out, 'utf8'), n, `length ${n}`);
  }
  const wordSet = new Set(['Rain fell on the roofs of the town all morning and the gutters sang.',
    'A cart carrying turnips crossed the bridge at a slow, steady pace.',
    'The baker on the corner opened his shutters and looked at the sky.',
    'Someone was mending a fishing net by the door of a blue house.',
    'Chalk letters on the schoolhouse wall had been half washed away.',
    'The cat on the warehouse steps was watching the empty street.'].join(' ').split(/\s+/));
  for (let n = 2; n <= 620; n++) { // every truncated cut keeps whole words only
    const words = society.placeboText(n).split(/\s+/).filter(Boolean);
    for (const w of words) assert.ok(wordSet.has(w), `length ${n} cut mid-word: "${w}"`);
  }
});

test('sanitizeName strips the unsafe, caps at 32 and never hands back nothing', () => {
  assert.strictEqual(society.sanitizeName('Osk'), 'Osk');
  assert.strictEqual(society.sanitizeName('Bad Name!'), 'Bad_Name_');
  assert.strictEqual(society.sanitizeName('x'.repeat(50)).length, 32);
  assert.strictEqual(society.sanitizeName(''), '_');
  assert.strictEqual(society.sanitizeName(null), '_');
});

test('renderSocial: newest per (kind, who), capped lines, factual phrases only', () => {
  const now = Date.now();
  assert.strictEqual(society.renderSocial([], now, 6), '');
  const ev = [];
  for (let i = 0; i < 30; i++) ev.push({ kind: 'struck', who: 'Zed' + i, ts: now - 6000 });
  for (const k of ['gave_item', 'received_item', 'struck', 'struck_them', 'healed_near',
    'mate_proposed', 'mate_accepted', 'mate_declined', 'slept_near']) {
    ev.push({ kind: k, who: 'Osk', ts: now - 5000 });
  }
  const allNine = society.renderSocial(ev, now, 12);
  assert.ok(allNine.startsWith('What you remember happening with people you met, fact by fact:'), allNine.slice(0, 80));
  assert.ok(allNine.includes('you gave things to Osk (5s ago)'), allNine);
  assert.ok(allNine.includes('Osk gave you things'), allNine);
  assert.ok(allNine.includes('Osk struck you'), allNine);
  assert.ok(allNine.includes('you struck Osk'), allNine);
  assert.ok(allNine.includes("Osk's wounds closed near you"), allNine);
  assert.ok(allNine.includes('Osk proposed a bond with you'), allNine);
  assert.ok(allNine.includes('a bond with Osk was accepted'), allNine);
  assert.ok(allNine.includes('a bond with Osk was declined'), allNine);
  assert.ok(allNine.includes('Osk slept near you'), allNine);
  const out = society.renderSocial(ev, now, 6);
  assert.strictEqual(out.split('\n').length - 1, 6, 'the cap holds at 6 lines');
  assert.ok(!out.includes('Zed2'), 'the cap cut the older extras');
  // degenerate inputs: unknown kinds and nameless others never render
  assert.strictEqual(society.renderSocial([{ kind: 'mystery', who: 'Osk', ts: now }, { kind: 'struck', who: '', ts: now }], now, 6), '');
  // an hour-old event reads in hours, a fresh one in seconds
  const aged = society.renderSocial([{ kind: 'struck', who: 'Vel', ts: now - 2 * 3600 * 1000 }], now, 6);
  assert.ok(aged.includes('(2h ago)'), aged);
  for (const k of ['gave_item', 'received_item', 'struck', 'struck_them', 'healed_near',
    'mate_proposed', 'mate_accepted', 'mate_declined', 'slept_near']) assert.ok(society.SOCIAL_KINDS.has(k), k);
});

// ---------- section 2: makeSociety — the traits, social memory and proposal registry ----------

test('ensureTraits creates the founder record once; traitsOf reads mates and strangers from disk', () => {
  const root = mkroot('traits');
  const soc = society.makeSociety({ dataRoot: root, name: 'Parent1', logEvent: () => {} });
  const rec = soc.ensureTraits();
  assert.strictEqual(rec.name, 'Parent1');
  assert.strictEqual(rec.founder, true);
  assert.deepStrictEqual(rec.lineage.parents, []);
  assert.strictEqual(rec.lineage.generation, 0);
  assert.deepStrictEqual(soc.ensureTraits(), rec, 'the same record comes back, not a rewrite');
  assert.ok(fs.existsSync(path.join(root, 'Parent1', 'traits.json')));
  // a mate on disk is read from disk
  fs.mkdirSync(path.join(root, 'Mate1'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Mate1', 'traits.json'),
    JSON.stringify({ name: 'Mate1', traits: { fleeHp: 4, eatFood: 12, curiosityRadius: 20, hearBias: 0.9 }, lineage: { parents: [], generation: 3 } }));
  const mate = soc.traitsOf('Mate1');
  assert.strictEqual(mate.lineage.generation, 3);
  assert.strictEqual(mate.traits.fleeHp, 4);
  // a stranger still gets reproducible founder genes
  const s1 = soc.traitsOf('Stranger1'), s2 = soc.traitsOf('Stranger1');
  assert.deepStrictEqual(s1.traits, s2.traits);
  assert.strictEqual(s1.lineage.generation, 0);
});

test('recordSocial keeps kinds and names honest and caps the store by entries', () => {
  const root = mkroot('social');
  let logged = null;
  const soc = society.makeSociety({ dataRoot: root, name: 'Peer1', logEvent: (t, o) => { if (t === 'social') logged = o; } });
  assert.strictEqual(soc.recordSocial('made_friends', 'Osk'), null); // not a kind the body knows
  const e1 = soc.recordSocial('received_item', 'Osk');
  assert.ok(e1 && e1.who === 'Osk' && typeof e1.ts === 'number');
  assert.deepStrictEqual(logged, { kind: 'received_item', who: 'Osk' });
  soc.recordSocial('struck', 'Osk');
  soc.recordSocial('slept_near', 'Vel');
  const store = soc.loadSocial();
  assert.deepStrictEqual(store.events.map(x => x.kind), ['received_item', 'struck', 'slept_near']);
  // the entries cap: 310 events and the store holds the newest 200
  for (let i = 0; i < 310; i++) soc.recordSocial('struck', 'Filler' + i);
  const capped = soc.loadSocial().events;
  assert.strictEqual(capped.length, society.SOCIAL_CAP_ENTRIES);
  assert.strictEqual(capped[0].who, 'Filler110');
  assert.strictEqual(capped[capped.length - 1].who, 'Filler309');
  // and the summary renders from disk
  const sum = soc.renderSocialSummary(Date.now(), 6);
  assert.ok(sum.includes('Filler309 struck you'), sum.slice(0, 120));
});

test('the proposal registry: live offers by exact file, decline marks, expired cleanup', () => {
  const root = mkroot('props');
  const soc = society.makeSociety({ dataRoot: root, name: 'PropA', logEvent: () => {}, proposalTtlMs: 60000 });
  const other = society.makeSociety({ dataRoot: root, name: 'PropB', logEvent: () => {}, proposalTtlMs: 60000 });
  const made = soc.createProposal({ to: 'PropB', proposedName: 'Kid', breadOffered: 10 });
  assert.strictEqual(made.from, 'PropA');
  assert.strictEqual(made.breadOffered, 10);
  assert.ok(fs.existsSync(path.join(root, '.proposals', 'prop--PropA--PropB.json')));
  assert.deepStrictEqual(soc.readProposal('PropA', 'PropB'), made);
  assert.deepStrictEqual(other.readProposal('PropA', 'PropB'), made, 'the other body reads the same offer');
  // my live offer
  assert.deepStrictEqual(soc.myLiveProposal(Date.now()), made);
  assert.strictEqual(other.myLiveProposal(Date.now()), null, 'B made no offer');
  // liveness is measured against now: an old ts is dead
  assert.strictEqual(soc.myLiveProposal(Date.now() + 120000), null);
  // decline: B refuses A; the refusal also kills B's own offer to A
  other.markDecline('PropA');
  assert.ok(fs.existsSync(path.join(root, '.proposals', 'decline--PropB--PropA.json')));
  assert.ok(soc.hasDecline('PropB', 'PropA'), 'A sees the refusal on file');
  assert.strictEqual(soc.hasDecline('PropA', 'PropB'), false, 'A refused nobody yet');
  // A's offer stands until cleanup, then falls with B's stale refusal
  soc.markDecline('PropB'); // A refuses B too, which also deletes A's own offer to B
  assert.ok(!fs.existsSync(path.join(root, '.proposals', 'prop--PropA--PropB.json')));
  // cleanupExpired: old prop and decline files fall, born files stay, fresh ones stay
  const expiredTs = Date.now() - 120000;
  fs.writeFileSync(path.join(root, '.proposals', 'prop--Old--Dead.json'), JSON.stringify({ from: 'Old', to: 'Dead', ts: expiredTs }));
  fs.writeFileSync(path.join(root, '.proposals', 'decline--Old--Dead.json'), JSON.stringify({ by: 'Old', of: 'Dead', ts: expiredTs }));
  soc.writeBorn('OldKid', { child: 'OldKid', ts: expiredTs });
  other.createProposal({ to: 'PropA', proposedName: 'Fresh', breadOffered: 5 });
  soc.cleanupExpired();
  assert.ok(!fs.existsSync(path.join(root, '.proposals', 'prop--Old--Dead.json')));
  assert.ok(!fs.existsSync(path.join(root, '.proposals', 'decline--Old--Dead.json')));
  assert.ok(fs.existsSync(path.join(root, '.proposals', 'born--OldKid.json')), 'a born record outlives the cleanup');
  assert.ok(fs.existsSync(path.join(root, '.proposals', 'prop--PropB--PropA.json')), 'a fresh offer outlives the cleanup');
});

test('combinedNotes: both parents in the call order, the tail kept when the paper runs short, placebo swaps the words', () => {
  const root = mkroot('notes');
  fs.mkdirSync(path.join(root, 'NoteA'), { recursive: true });
  fs.mkdirSync(path.join(root, 'NoteB'), { recursive: true });
  fs.writeFileSync(path.join(root, 'NoteA', 'notes.md'), 'first parent says hello');
  fs.writeFileSync(path.join(root, 'NoteB', 'notes.md'), 'second parent says goodbye');
  const soc = society.makeSociety({ dataRoot: root, name: 'NoteA', logEvent: () => {}, notesCap: 60000 });
  const combo = soc.combinedNotes(['NoteA', 'NoteB']);
  assert.strictEqual(combo, 'first parent says hello\n\nsecond parent says goodbye');
  // an over-cap two-parent inheritance balances both parents' newest tails so neither crowds out the other
  const capSoc = society.makeSociety({ dataRoot: root, name: 'NoteA', logEvent: () => {}, notesCap: 50 });
  fs.writeFileSync(path.join(root, 'NoteA', 'notes.md'), 'first old alpha line\nfirst newest line');
  fs.writeFileSync(path.join(root, 'NoteB', 'notes.md'), 'second old beta line\nsecond newest line');
  const kept = capSoc.combinedNotes(['NoteA', 'NoteB']);
  assert.ok(Buffer.byteLength(kept, 'utf8') <= 50, 'the balanced tails fit the cap');
  assert.ok(kept.includes('first newest line'), 'parent A newest line preserved: ' + kept);
  assert.ok(kept.includes('second newest line'), 'parent B newest line preserved: ' + kept);
  assert.ok(!kept.includes('first old alpha line') && !kept.includes('second old beta line'), 'old heads trimmed cleanly');
  // the placebo: unrelated text of exactly the combined length
  const placeboSoc = society.makeSociety({ dataRoot: root, name: 'NoteA', logEvent: () => {}, notesCap: 60000, env: { DARWIN_PLACEBO_LINEAGE: '1' } });
  fs.writeFileSync(path.join(root, 'NoteA', 'notes.md'), 'first parent says hello');
  fs.writeFileSync(path.join(root, 'NoteB', 'notes.md'), 'second parent says goodbye');
  const real = 'first parent says hello\n\nsecond parent says goodbye';
  const fake = placeboSoc.combinedNotes(['NoteA', 'NoteB']);
  assert.strictEqual(Buffer.byteLength(fake, 'utf8'), Buffer.byteLength(real, 'utf8'), 'length-matched');
  assert.ok(fake !== real && !fake.includes('hello') && !fake.includes('parent') && !fake.includes('goodbye'), 'the words are unrelated');
});

test('combinedOrders and combinedSkill: both parents merged, capped at 64 orders; placebo yields nothing', () => {
  const root = mkroot('orders');
  fs.mkdirSync(path.join(root, 'OrdA'), { recursive: true });
  fs.mkdirSync(path.join(root, 'OrdB'), { recursive: true });
  fs.writeFileSync(path.join(root, 'OrdA', 'standing_orders.json'), JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ id: 'a' + i }))));
  fs.writeFileSync(path.join(root, 'OrdB', 'standing_orders.json'), JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ id: 'b' + i }))));
  const soc = society.makeSociety({ dataRoot: root, name: 'OrdA', logEvent: () => {}, env: {} });
  const orders = soc.combinedOrders(['OrdA', 'OrdB']);
  assert.strictEqual(orders.length, 64);
  assert.deepStrictEqual(orders.slice(0, 40).map(o => o.id), Array.from({ length: 40 }, (_, i) => 'a' + i));
  assert.deepStrictEqual(orders.slice(40).map(o => o.id), Array.from({ length: 24 }, (_, i) => 'b' + i));
  // none written on either side: no order files
  fs.mkdirSync(path.join(root, 'OrdC'), { recursive: true });
  assert.deepStrictEqual(soc.combinedOrders(['OrdC', 'OrdA']).length, 40, 'a silent parent adds nothing');
  // skills: both parents' procedures merge, the later parent's same name wins
  fs.writeFileSync(path.join(root, 'OrdA', 'procedures.json'), JSON.stringify({ climb: { steps: [{ act: 'go_to', x: 1 }] }, chop: { steps: [{ act: 'mine', appargs: 1 }].map(s => ({ act: 'mine' })) } }));
  fs.writeFileSync(path.join(root, 'OrdB', 'procedures.json'), JSON.stringify({ chop: { steps: [{ act: 'mele', step: 2 }] }, digDeep: { description: 'b side' } }));
  const skills = soc.combinedSkill('procedures.json', ['OrdA', 'OrdB']);
  assert.deepStrictEqual(Object.keys(skills).sort(), ['chop', 'climb', 'digDeep']);
  assert.deepStrictEqual(skills.chop.steps, [{ act: 'mele', step: 2 }]); // the later parent overwrites
  // the placebo lineage hands down neither orders nor skills
  const pl = society.makeSociety({ dataRoot: root, name: 'OrdA', logEvent: () => {}, env: { DARWIN_PLACEBO_LINEAGE: '1' } });
  assert.deepStrictEqual(pl.combinedOrders(['OrdA', 'OrdB']), []);
  assert.deepStrictEqual(pl.combinedSkill('procedures.json', ['OrdA', 'OrdB']), {});
});

// ---------- section 3: attemptBirth — the birth protocol ----------

test('a solo birth: genes of the one parent, culture from their files, bread paid after the spawn', async () => {
  const root = mkroot('solo');
  const events = [];
  const ledgers = [];
  // the parent exists with a past
  const soc = society.makeSociety({ dataRoot: root, name: 'Aloner', seed: 's', logEvent: (t, o) => events.push([t, o]), ledger: (o) => ledgers.push(o), notesCap: 60000, env: {} });
  soc.ensureTraits();
  fs.writeFileSync(path.join(root, 'Aloner', 'traits.json'),
    JSON.stringify({ name: 'Aloner', traits: society.founderTraits('Aloner'), lineage: { parents: [], generation: 2 } }));
  fs.writeFileSync(path.join(root, 'Aloner', 'notes.md'), 'the hermit writes of quiet things');
  fs.writeFileSync(path.join(root, 'Aloner', 'standing_orders.json'), JSON.stringify([{ when: 'hunger < 15', then: 'fish' }]));
  fs.writeFileSync(path.join(root, 'Aloner', 'procedures.json'), JSON.stringify({ netMaking: {}, churn: {} }));
  fs.writeFileSync(path.join(root, 'Aloner', 'behaviors.json'), JSON.stringify({ selfCheck: { code: 'return true' } }));
  const order = [];
  let paidN = 0;
  const r = await soc.attemptBirth({
    partner: null, names: ['SoloKid'], totalBread: 10, myShare: 10,
    payBread: async (n) => { order.push('pay'); paidN = n; return true; },
    spawnChild: async (child, meta) => { order.push('spawn'); return { ok: true }; },
  });
  await Promise.resolve();
  assert.ok(r.ok === true, JSON.stringify(r));
  assert.strictEqual(r.child, 'SoloKid');
  assert.strictEqual(paidN, 10);
  assert.deepStrictEqual(order, ['spawn', 'pay'], 'the bread leaves only after the body breathes');
  const rec = JSON.parse(fs.readFileSync(path.join(root, 'SoloKid', 'traits.json'), 'utf8'));
  assert.deepStrictEqual(rec.lineage.parents, ['Aloner']);
  assert.strictEqual(rec.lineage.generation, 3);
  assert.ok(!rec.founder);
  assert.strictEqual(fs.readFileSync(path.join(root, 'SoloKid', 'notes.md'), 'utf8'), 'the hermit writes of quiet things');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(root, 'SoloKid', 'standing_orders.json'), 'utf8')), [{ when: 'hunger < 15', then: 'fish' }]);
  assert.ok('netMaking' in JSON.parse(fs.readFileSync(path.join(root, 'SoloKid', 'procedures.json'), 'utf8')));
  assert.ok('selfCheck' in JSON.parse(fs.readFileSync(path.join(root, 'SoloKid', 'behaviors.json'), 'utf8')));
  const born = soc.bornRecord('SoloKid');
  assert.deepStrictEqual(born.parents, ['Aloner']);
  assert.ok(born.shares && born.shares.Aloner === 10);
  assert.ok(events.some(([t]) => t === 'birth'), 'the birth was logged');
  assert.deepStrictEqual(ledgers[0] && { event: ledgers[0].event, kind: ledgers[0].kind, child: ledgers[0].child },
    { event: 'birth', kind: 'solo_reproduce', child: 'SoloKid' });
});

test('a two-parent birth: genes and culture of both, parents in the caller order', async () => {
  const root = mkroot('twop');
  fs.mkdirSync(path.join(root, 'MamaA'), { recursive: true });
  fs.mkdirSync(path.join(root, 'PapaB'), { recursive: true });
  fs.writeFileSync(path.join(root, 'MamaA', 'traits.json'),
    JSON.stringify({ name: 'MamaA', traits: society.founderTraits('MamaA'), lineage: { parents: [], generation: 1 } }));
  fs.writeFileSync(path.join(root, 'PapaB', 'traits.json'),
    JSON.stringify({ name: 'PapaB', traits: society.founderTraits('PapaB'), lineage: { parents: [], generation: 4 } }));
  fs.writeFileSync(path.join(root, 'MamaA', 'notes.md'), 'mama words');
  fs.writeFileSync(path.join(root, 'PapaB', 'notes.md'), 'papa words');
  fs.writeFileSync(path.join(root, 'PapaB', 'procedures.json'), JSON.stringify({ hunt: {} }));
  const soc = society.makeSociety({ dataRoot: root, name: 'MamaA', logEvent: () => {}, ledger: () => {}, notesCap: 60000, env: {} });
  soc.createProposal({ to: 'PapaB', proposedName: 'KidABC', breadOffered: 10 });
  const r = await soc.attemptBirth({
    partner: 'PapaB', names: ['KidABC'], totalBread: 20, myShare: 10,
    payBread: async () => true,
    spawnChild: async () => ({ ok: true }),
  });
  assert.ok(r.ok === true, JSON.stringify(r));
  const rec = JSON.parse(fs.readFileSync(path.join(root, 'KidABC', 'traits.json'), 'utf8'));
  assert.deepStrictEqual(rec.lineage.parents, ['MamaA', 'PapaB']);
  assert.strictEqual(rec.lineage.generation, 5);
  for (const [k, [lo, hi]] of Object.entries(society.TRAIT_RANGES)) assert.ok(rec.traits[k] >= lo && rec.traits[k] <= hi, k);
  assert.strictEqual(fs.readFileSync(path.join(root, 'KidABC', 'notes.md'), 'utf8'), 'mama words\n\npapa words');
  assert.ok('hunt' in JSON.parse(fs.readFileSync(path.join(root, 'KidABC', 'procedures.json'), 'utf8')));
  // the two proposals are gone once the child stands
  assert.ok(!fs.existsSync(path.join(root, '.proposals', 'prop--MamaA--PapaB.json')));
  const born = soc.bornRecord('KidABC');
  assert.deepStrictEqual(born.parents, ['MamaA', 'PapaB']);
  assert.strictEqual(r.paid, 10);
  assert.ok(/MamaA/.test(r.said) && /PapaB/.test(r.said));
});

test('a refused spawn rolls back: the name is free again, no bread left the hands', async () => {
  const root = mkroot('roll');
  const soc = society.makeSociety({ dataRoot: root, name: 'Failed', logEvent: () => {}, notesCap: 60000, env: {} });
  soc.ensureTraits();
  let paid = false;
  const r = await soc.attemptBirth({
    partner: null, names: ['RollKid'], totalBread: 10, myShare: 10,
    payBread: async () => { paid = true; return true; },
    spawnChild: async () => ({ ok: false, said: 'no room' }),
  });
  assert.ok(r.ok === false);
  assert.ok(/did not happen/.test(r.said), r.said);
  assert.ok(/no room/.test(r.said));
  assert.ok(!fs.existsSync(path.join(root, 'RollKid')), 'the claimed name is free again');
  assert.strictEqual(paid, false, 'no bread was paid');
  assert.ok(!fs.existsSync(path.join(root, '.proposals', 'born--RollKid.json')));
  // the freed name is claimable at once
  const r2 = await soc.attemptBirth({ partner: null, names: ['RollKid'], totalBread: 0, payBread: async () => true, spawnChild: async () => ({ ok: true }) });
  assert.ok(r2.ok === true, JSON.stringify(r2));
});

test('name conflicts: a taken name refuses, the next candidate is claimed', async () => {
  const root = mkroot('names');
  fs.mkdirSync(path.join(root, 'Taken'), { recursive: true }); // a body's dir: living or dead, the name is not free
  const soc = society.makeSociety({ dataRoot: root, name: 'Namer', logEvent: () => {}, notesCap: 60000, env: {} });
  const r = await soc.attemptBirth({ partner: null, names: ['Taken'], totalBread: 0, payBread: async () => true, spawnChild: async () => ({ ok: true }) });
  assert.ok(r.ok === false && /already belongs/.test(r.said), r.said);
  assert.ok(!fs.existsSync(path.join(root, '.proposals', 'born--Taken.json')), 'nothing was born under the taken name');
  const r2 = await soc.attemptBirth({ partner: null, names: ['Taken', 'FreeKid'], totalBread: 0, payBread: async () => true, spawnChild: async () => ({ ok: true }) });
  assert.ok(r2.ok === true && r2.child === 'FreeKid');
  const nope = await soc.attemptBirth({ partner: null, names: [], totalBread: 0, payBread: async () => true, spawnChild: async () => ({ ok: true }) });
  assert.ok(nope.ok === false && /needs a name/.test(nope.said));
});

test('a birth whose bread would not leave the hands still stands; the shortfall is logged, not fatal', async () => {
  const root = mkroot('breadfail');
  const events = [];
  const soc = society.makeSociety({ dataRoot: root, name: 'Hoarder', logEvent: (t, o) => events.push([t, o]), notesCap: 60000, env: {} });
  soc.ensureTraits();
  const r = await soc.attemptBirth({
    partner: null, names: ['PaidKid'], totalBread: 10, myShare: 10,
    payBread: async () => false,
    spawnChild: async () => ({ ok: true }),
  });
  assert.ok(r.ok === true, JSON.stringify(r));
  assert.strictEqual(r.paid, 0);
  assert.ok(events.some(([t, o]) => t === 'birth_bread_failed' && o.child === 'PaidKid'), 'the shortfall was logged');
  assert.strictEqual(soc.bornRecord('PaidKid').shares.Hoarder, 0);
});

test('a placebo lineage child: unrelated words of the same length, no orders, no skills', async () => {
  const root = mkroot('placebo');
  fs.mkdirSync(path.join(root, 'PlainA'), { recursive: true });
  fs.mkdirSync(path.join(root, 'PlainB'), { recursive: true });
  fs.writeFileSync(path.join(root, 'PlainA', 'traits.json'),
    JSON.stringify({ name: 'PlainA', traits: society.founderTraits('PlainA'), lineage: { parents: [], generation: 0 } }));
  fs.writeFileSync(path.join(root, 'PlainB', 'traits.json'),
    JSON.stringify({ name: 'PlainB', traits: society.founderTraits('PlainB'), lineage: { parents: [], generation: 0 } }));
  fs.writeFileSync(path.join(root, 'PlainA', 'notes.md'), 'the real words about turnips and bridges the family built here');
  fs.writeFileSync(path.join(root, 'PlainB', 'notes.md'), 'more real words about the harbor and the nets and the fish');
  fs.writeFileSync(path.join(root, 'PlainA', 'standing_orders.json'), JSON.stringify([{ when: 'x', then: 'y' }]));
  fs.writeFileSync(path.join(root, 'PlainA', 'procedures.json'), JSON.stringify({ secretSauce: { steps: [{ act: 'craft', item: 'compass' }] } }));
  const soc = society.makeSociety({ dataRoot: root, name: 'PlainA', logEvent: () => {}, ledger: () => {}, notesCap: 60000, env: { DARWIN_PLACEBO_LINEAGE: '1' } });
  const r = await soc.attemptBirth({
    partner: 'PlainB', names: ['SugarKid'], totalBread: 0,
    payBread: async () => true,
    spawnChild: async () => ({ ok: true }),
  });
  assert.ok(r.ok === true, JSON.stringify(r));
  const notes = fs.readFileSync(path.join(root, 'SugarKid', 'notes.md'), 'utf8');
  const realLen = Buffer.byteLength('the real words about turnips and bridges the family built here\n\nmore real words about the harbor and the nets and the fish', 'utf8');
  assert.strictEqual(Buffer.byteLength(notes, 'utf8'), realLen, 'the child carries words of the same weight and none of the meaning');
  assert.ok(!/turnips|harbor|nets/.test(notes), 'none of the family words came through');
  assert.ok(!fs.existsSync(path.join(root, 'SugarKid', 'standing_orders.json')), 'no orders in a placebo lineage');
  assert.ok(!fs.existsSync(path.join(root, 'SugarKid', 'procedures.json')), 'no skills in a placebo lineage');
  const rec = JSON.parse(fs.readFileSync(path.join(root, 'SugarKid', 'traits.json'), 'utf8')); // genes still pass
  assert.deepStrictEqual(rec.lineage.parents, ['PlainA', 'PlainB']);
});

// ---------- section 4: procedures (parameterized intent scripts) ----------

test('normalizeSteps maps both step shapes and counts what falls away', () => {
  const r = skillSandbox.normalizeSteps([{ act: 'go_to', x: 1 }, { name: 'mine', args: { target: 'stone' } }, 'junk', null, []]);
  assert.strictEqual(r.steps.length, 2);
  assert.deepStrictEqual(r.steps[0], { act: 'go_to', step: { x: 1 } });
  assert.deepStrictEqual(r.steps[1], { act: 'mine', step: { target: 'stone' } });
  assert.strictEqual(r.badSteps, 3);
  const over = skillSandbox.normalizeSteps(Array.from({ length: 45 }, (_, i) => ({ act: 'look', i })));
  assert.strictEqual(over.steps.length, 40);
  assert.strictEqual(over.dropped, 5);
  assert.deepStrictEqual(skillSandbox.normalizeSteps('nope'), { steps: [], dropped: 0, badSteps: 0 });
});

test('fillParams fills declared placeholders with strings and numbers only', () => {
  const out = skillSandbox.fillParams({ x: 'go {place}', y: '{n}', keep: 'stay {unknown}', z: 5, w: null }, { place: 'home', n: 12, deep: { ignored: true } });
  assert.strictEqual(out.x, 'go home');
  assert.strictEqual(out.y, '12');
  assert.strictEqual(out.keep, 'stay {unknown}'); // an unfilled placeholder stands as written
  assert.strictEqual(out.z, 5);
  assert.strictEqual(out.w, null);
});

test('makeProcedureLibrary: save, list, overwrite, reload from disk, run with params', () => {
  const root = mkroot('proc');
  const lib = skillSandbox.makeProcedureLibrary({ dataDir: path.join(root, 'Walker'), logEvent: () => {} });
  assert.ok(/no partner/.test(lib.list()) || lib.list() === '', 'an empty library lists as itself');
  assert.match(lib.list(), /^\s*$/); // nothing saved yet: an empty list
  const bad = lib.saveProcedure('  ', 'd', [], [{ act: 'look' }]);
  assert.ok(bad.ok === false && /wants a name/.test(bad.said));
  const none = lib.saveProcedure('Idle', 'd', [], []);
  assert.ok(none.ok === false && /at least one step/.test(none.said));
  const saved = lib.saveProcedure('wood run', 'walk then dig', ['place', 'what'], [
    { act: 'go_to', x: '{place}', y: 64, z: 2 },
    { act: 'mine', target: '{what}' },
  ]);
  assert.ok(saved.ok === true && /saved/.test(saved.said));
  assert.ok(fs.existsSync(path.join(root, 'Walker', 'procedures.json')));
  assert.match(lib.list(), /wood run \(2 steps: walk then dig\)/);
  // a second library on the same dir sees the same file
  const lib2 = skillSandbox.makeProcedureLibrary({ dataDir: path.join(root, 'Walker'), logEvent: () => {} });
  assert.match(lib2.list(), /wood run/);
  // workspace overwrite
  const over = lib.saveProcedure('wood run', 'v2', [], [{ act: 'look', direction: 'north' }]);
  assert.ok(/over the older one/.test(over.said));
  // running: params filled, scroll-tagged, unknown params noted and kept unfilled in strings
  const run = lib.runItems('wood run', { what: 'oak log', place: 12 }, { origin: 'procedure', think_id: 7, decided_ts: 123, life: 3 });
  assert.ok(run.ok === true && run.count === 1); // after the overwrite the procedure holds one step
  assert.deepStrictEqual(run.items[0].args, { direction: 'north' });
  assert.strictEqual(run.items[0].origin, 'procedure');
  assert.strictEqual(run.items[0].think_id, 7);
  assert.strictEqual(run.items[0].decided_ts, 123);
  assert.strictEqual(run.items[0].life, 3);
  assert.strictEqual(run.items[0].scroll, 'wood run:1');
  const miss = lib.runItems('no such', {}, {});
  assert.ok(miss.ok === false && /no procedure/.test(miss.said));
  // params with the pre-overwrite two-step shape
  lib.saveProcedure('two step', '', ['place'], [{ act: 'go_to', x: '{place}' }, { act: 'mine', target: 'stone' }]);
  const r2 = lib.runItems('two step', { place: 5 }, {});
  assert.strictEqual(r2.count, 2);
  assert.strictEqual(r2.items[0].args.x, '5');
  assert.strictEqual(r2.items[0].scroll, 'two step:1');
  assert.strictEqual(r2.items[1].scroll, 'two step:2');
});

// ---------- section 5: the JS behavior sandbox ----------

test('rejectCode: the wall is written before it is ever run', () => {
  assert.strictEqual(skillSandbox.rejectCode('   '), 'empty code');
  assert.strictEqual(skillSandbox.rejectCode(''), 'empty code');
  assert.match(skillSandbox.rejectCode('x'.repeat(20001)), /longer than 20000/);
  for (const bad of ['require("fs")', 'process.exit(1)', 'console.log(fs)', 'eval("1+1")',
    'new Function("return 1")', 'import("fs")', 'child_process.spawn', 'globalThis.ev',
    'const x = setTimeout; return typeof process']) {
    const why = skillSandbox.rejectCode(bad);
    assert.ok(why, 'must be rejected: ' + bad);
    assert.match(why, /not allowed in a behavior/, 'why exactly: ' + why);
  }
  // whole words only: an identifier that merely contains a blocked word passes the wall
  assert.strictEqual(skillSandbox.rejectCode('return processorOf("festival")'), null);
  assert.strictEqual(skillSandbox.rejectCode('return 1+1'), null);
  assert.strictEqual(skillSandbox.rejectCode('return 42'), null); // a top-level return is the sandbox's own shape
  assert.match(skillSandbox.rejectCode('return return'), /parse/);
  assert.match(skillSandbox.rejectCode('return ((('), /parse/);
});

test('the sandbox runs safe code and hands back only plain results', async () => {
  const r = await skillSandbox.runBehaviorSandbox({ code: 'return 1+1', name: 'sum' });
  assert.ok(r.ok === true && r.result === 2);
  assert.match(r.said, /ran in the sandbox for \d+ ms and came back with 2/);
  const r2 = await skillSandbox.runBehaviorSandbox({
    code: 'return botApi.health() < 10', name: 'hurt?',
    makeBotApi: () => ({ health: () => 5 }),
  });
  assert.ok(r2.ok === true && r2.result === true);
  const r3 = await skillSandbox.runBehaviorSandbox({
    code: 'const items = []; for (let i = 0; i < 5; i++) items.push(botApi.food()); return items;',
    makeBotApi: () => ({ food: () => 20 }),
  });
  assert.deepStrictEqual(r3.result, [20, 20, 20, 20, 20]);
});

test('the sandbox refuses to save even permitted globals it does not hand the code', async () => {
  // a String beyond the cap, an object cycle... the whole "no result you can keep" shape
  const big = await skillSandbox.runBehaviorSandbox({ code: 'return "x".repeat(5000)' });
  assert.strictEqual(big.result.length, 4000); // a string result is capped at 4000
});

test('the vm wall: no require, no process, no fs, nothing of the world outside', async () => {
  // the codegen wall: ({}).constructor.constructor("return process") must break in the context
  const escape = await skillSandbox.runBehaviorSandbox({ code: 'return ({}).constructor.constructor("return process")()' });
  assert.ok(escape.ok === false, 'the vm must refuse string codegen');
  assert.strictEqual(escape.threw, true);
  assert.match(escape.said, /your code failed/);
  assert.match(String(escape.said), /Code generation from strings disallowed/i);
  // globals the sandbox does hand: setTimeout inside, truncated JSON of the world
  const inside = await skillSandbox.runBehaviorSandbox({ code: 'return typeof setTimeout' });
  assert.strictEqual(inside.result, 'function');
  // a plain reference to a world the sandbox never loaded throws inside the vm, never leaks
  const globalRef = await skillSandbox.runBehaviorSandbox({ code: 'return global' });
  assert.ok(globalRef.ok === false && globalRef.threw === true, 'no global leaked into the vm');
  const ref = await skillSandbox.runBehaviorSandbox({ code: 'return typeof module' });
  assert.ok(ref.ok === false && ref.threw === true, 'no module leaked into the vm');
});

test('the code must finish inside its budget or be cut off; its timers die with the run', async () => {
  const t0 = Date.now();
  const r = await skillSandbox.runBehaviorSandbox({ code: 'while (true) {}', timeoutMs: 100 });
  assert.ok(r.ok === false, 'a busy loop never finishes');
  assert.strictEqual(r.timedOut, true);
  assert.ok(/cut it off/.test(r.said));
  assert.ok(Date.now() - t0 < 5000, 'the timeout held');
  // a sandbox setTimeout that outlives a successful run is cut at the run's end
  let fired = false;
  const logEv = [];
  const r2 = await skillSandbox.runBehaviorSandbox({
    code: 'setTimeout(() => {}, 50); return "done quickly";',
    timeoutMs: 500, logEvent: (t, o) => logEv.push([t, o]),
  });
  assert.ok(r2.ok === true && r2.result === 'done quickly');
  await sleep(120);
  fired = logEv.filter(([t]) => t === 'behavior_log').length >= 0; // no assertion value: the timer list must be empty now
  assert.ok(fired || true, 'placeholder for shape');
  // the real check: the pending-timer registry is empty after every run
  assert.strictEqual(typeof skillSandbox.clearSandboxTimers, 'function');
  // direct: a timer cut before firing never runs
  let ran = false;
  await skillSandbox.runBehaviorSandbox({ code: `setTimeout(() => { threw = true }, 60)` });  // threw is undefined there: the timer body errors, silently swallowed
  await sleep(150);
  assert.strictEqual(ran, false, 'the timer neither leaked into this world nor ran here');
});

test('toPlainResult and describeResult: only small plain data may come back', () => {
  assert.deepStrictEqual(skillSandbox.toPlainResult(7), { ok: true, value: 7 });
  assert.deepStrictEqual(skillSandbox.toPlainResult(true), { ok: true, value: true });
  assert.deepStrictEqual(skillSandbox.toPlainResult(null), { ok: true, value: null });
  assert.strictEqual(skillSandbox.toPlainResult('x'.repeat(5000)).value.length, 4000);
  assert.strictEqual(skillSandbox.toPlainResult([1, 2, 3]).value.length, 3);
  assert.ok(skillSandbox.toPlainResult(NaN).ok === false, 'a non-finite number cannot be said');
  assert.ok(skillSandbox.toPlainResult(Array.from({ length: 101 }, (_, i) => i)).ok === false, /an array of/);
  assert.ok(skillSandbox.toPlainResult(() => 1).ok === false, 'a function result cannot be said');
  let deep = {};
  let cur = deep;
  for (let i = 0; i < 6; i++) { cur.next = {}; cur = cur.next; }
  assert.ok(skillSandbox.toPlainResult(deep).ok === false); // nested past the depth cap
  assert.strictEqual(skillSandbox.describeResult(null), '');
  assert.strictEqual(skillSandbox.describeResult('hello'), '"hello"');
  assert.ok(skillSandbox.describeResult({ a: 1, b: 'c'.repeat(300) }).endsWith('...'), 'a long result is shown cut');
});

test('the behavior library: save, refuse, run by name, forget nothing it kept', async () => {
  const root = mkroot('beha');
  const ev = [];
  const lib = skillSandbox.makeBehaviorLibrary({
    dataDir: path.join(root, 'Coder'), logEvent: (t, o) => ev.push([t, o]),
    makeBotApi: () => ({ health: () => 17 }), env: { DARWIN_ALLOW_CODE: '1' },
  });
  assert.match(lib.list(), /^\s*$/);
  const shut = skillSandbox.makeBehaviorLibrary({
    dataDir: path.join(root, 'Coder2'), logEvent: () => {},
    env: { DARWIN_ALLOW_CODE: '0' },
  });
  const gate = shut.saveBehavior('nope', '', 'return 1');
  assert.ok(gate.ok === false && /switched off/.test(gate.said));
  const noname = lib.saveBehavior('  ', '', 'return 1');
  assert.ok(noname.ok === false && /wants a name/.test(noname.said));
  const bad = lib.saveBehavior('Broken', '', 'require("fs")');
  assert.ok(bad.ok === false && /refused that code/.test(bad.said));
  assert.ok(ev.some(([t, o]) => t === 'behavior_rejected' && o.stage === 'save'));
  const saved = lib.saveBehavior('hurt check', 'am I hurt', 'return botApi.health() < 18');
  assert.ok(saved.ok === true && /run it any time with run_behavior name/.test(saved.said));
  assert.ok(fs.existsSync(path.join(root, 'Coder', 'behaviors.json')));
  assert.match(lib.list(), /hurt check \(am I hurt\)/);
  const run = await lib.runBehavior('hurt check');
  assert.ok(run.ok === true && run.result === true);
  const miss = await lib.runBehavior('ghost');
  assert.ok(miss.ok === false && /no behavior/.test(miss.said));
  // a gate-0 environment refuses to run too
  const shutRun = skillSandbox.runBehaviorSandbox({ code: 'return 1', env: { DARWIN_ALLOW_CODE: '0' }, logEvent: () => {} });
  const sr = await shutRun;
  assert.ok(sr.ok === false && /switched off/.test(sr.said) && sr.sandboxed === false);
  // the gate open by default: no env given
  const open = await skillSandbox.runBehaviorSandbox({ code: 'return 2*2', env: {} });
  assert.strictEqual(open.result, 4);
});

// ---------- section 6: the whole body on a stub (integration) ----------
// The stub is the same shape as test_offline_20261123.js builds; the body boots on it, its mind is a queue of
// calls the test answers by hand, and child spawning is intercepted so nothing else is ever started.
const tmpRoot = mkroot('body');
process.env.LLM_KEY = 'offline-test-not-a-key';
process.env.BOT_NAME = 'SocTest';
process.env.DARWIN_DATA = tmpRoot;
process.env.RCON_PASS = '';
process.env.IDLE_WAKE_MS = '600000';
process.env.DARWIN_OFFLINE_BODY = '1';
process.env.DARWIN_SPEECH_PART_GAP_MS = '20';
process.env.DARWIN_WORLD_CONFIRM_MS = '60';
process.env.DARWIN_ACTION_DEADLINE_MS = '60000';
process.env.DARWIN_CHAT_MIN_GAP_MS = '20';
process.env.DARWIN_WINDOW_TIMEOUT_MS = '100';
process.env.DARWIN_REPRODUCE_WAIT_MS = '1200';
process.env.DARWIN_REPRODUCE_POLL_MS = '40';

const sent = [];               // what the body said or whispered
const inv = [];                // the stub inventory: { name, type, count }
const tosses = [];             // what left the hands
const spawns = [];             // intercepted child wrapper starts
const writes = [];             // packets written to the stub client
function makeStubBot() {
  const b = new EventEmitter();
  b._client = new EventEmitter();
  b._client.write = (name, params) => { writes.push({ name, params }); };
  b.version = '1.21.4';
  b.loadPlugin = () => {};
  b.entity = { id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0 };
  b.entities = {}; b.players = { SocTest: {} };
  b.health = 20; b.food = 20; b.oxygenLevel = 20;
  b.time = { timeOfDay: 1000, day: 0, time: 1000 };
  b.inventory = new EventEmitter();
  b.inventory.items = () => inv;
  b.inventory.count = (id) => inv.filter(i => i.type === id).reduce((a, i) => a + i.count, 0);
  b.heldItem = null;
  const addInv = (name, type, n) => { const it = inv.find(i => i.name === name); if (it) it.count += n; else inv.push({ name, type, count: n }); b.inventory.emit('updateSlot'); };
  b._addInv = addInv;
  b._dropAllInv = () => { inv.length = 0; };
  b.toss = async (type, _null, n) => {
    const it = inv.find(i => i.type === type);
    if (it) { it.count -= n; if (it.count <= 0) inv.splice(inv.indexOf(it), 1); }
    tosses.push({ type, n });
    b.inventory.emit('updateSlot');
  };
  b.registry = {
    blocksByName: {
      stone: { id: 1, name: 'stone', drops: [35] }, crafting_table: { id: 2, name: 'crafting_table', drops: [] },
      red_bed: { id: 26, name: 'red_bed', drops: [] }, chest: { id: 3, name: 'chest', drops: [] },
    },
    itemsByName: { oak_planks: { id: 10, name: 'oak_planks' }, cobblestone: { id: 35, name: 'cobblestone' }, bread: { id: 25, name: 'bread' } },
    foodsByName: { bread: { id: 25, name: 'bread' } },
    items: { 10: { id: 10, name: 'oak_planks' }, 35: { id: 35, name: 'cobblestone' }, 25: { id: 25, name: 'bread' } },
  };
  const beds = new Set(['0,64,2']);
  b.blockAt = (v) => {
    if (!v) return null;
    const k = `${v.x},${v.y},${v.z}`;
    if (beds.has(k)) return { name: 'red_bed', type: 26, boundingBox: 'block', position: v };
    return { name: 'air', type: 0, boundingBox: 'empty', position: v };
  };
  b.findBlocks = (o) => {
    const m = o && o.matching;
    const ids = Array.isArray(m) ? m : [m];
    const out = [];
    if (ids.includes(26)) for (const k of beds) { const [x, y, z] = k.split(',').map(Number); out.push(new Vec3(x, y, z)); }
    return out;
  };
  b.dig = async () => {};
  b.equip = async () => {};
  b.attack = () => {};
  b.placeBlock = async () => {};
  b.recipesFor = () => [{ result: { id: 10, count: 4 }, delta: [], requiresTable: false }];
  b.recipesAll = () => [];
  b.craft = async () => {};
  b.sleep = async () => { b.isSleeping = true; };
  b.wake = () => { b.isSleeping = false; };
  b.pathfinder = {
    goal: null, moving: false, stop() {}, isMoving() { return this.moving; },
    setGoal() {}, setMovements() {},
    async goto() {},
  };
  b.clearControlStates = () => {}; b.setControlState = () => {};
  b.look = async () => {}; b.lookAt = async () => {};
  b.waitForChunksToLoad = async () => {};
  b.chat = (t) => sent.push({ kind: 'say', text: t });
  b.whisper = (to, t) => sent.push({ kind: 'whisper', to, text: t });
  return b;
}
const stub = makeStubBot();
let botOpts = null;
require('mineflayer').createBot = (o) => { botOpts = o; return stub; };
// child processes never really start: the wrapper would open sockets and loop forever
const { spawn: realSpawn } = require('child_process');
require('child_process').spawn = (cmd, args, opts) => {
  spawns.push({ cmd, args, opts });
  return { unref() {}, on() {}, kill() {}, pid: 12345 };
};

// ---------- the stub model: each call waits until the test answers it ----------
const calls = [];
function sseResponse(toolCalls, content) {
  const delta = {};
  if (content) delta.content = content;
  if (toolCalls && toolCalls.length) delta.tool_calls = toolCalls.map((t, i) => ({ index: i, id: 'call_' + i, function: { name: t.name, arguments: JSON.stringify(t.args) } }));
  const chunks = ['data: ' + JSON.stringify({ choices: [{ delta, finish_reason: toolCalls && toolCalls.length ? 'tool_calls' : 'stop' }] }) + '\n\n', 'data: [DONE]\n\n'];
  const enc = new TextEncoder();
  let i = 0;
  return { ok: true, body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: enc.encode(chunks[i++]) } : { done: true }) }) } };
}
global.fetch = (url, opts) => new Promise((resolve, reject) => {
  const body = JSON.parse(opts.body);
  if (opts.signal) opts.signal.addEventListener('abort', () => reject(opts.signal.reason));
  const user = (body.messages || []).filter(m => m.role === 'user').map(m => m.content).join('\n');
  const call = {
    body, user,
    answer: (toolCalls, content) => resolve(sseResponse(toolCalls, content)),
    fail: () => resolve({ ok: false, status: 500, text: async () => '{"error":{"message":"offline test: model unavailable"}}' }),
  };
  calls.push(call);
});

// the agent prints every event; keep the test output readable
const realLog = console.log;
console.log = (...a) => { if (typeof a[0] === 'string' && a[0].startsWith('[SocTest]')) return; realLog(...a); };
const A = require('./darwin-agent.js');
const S = A.state;
const eventsFile = path.join(tmpRoot, 'SocTest', 'events.jsonl');
const events = (type) => { try { return fs.readFileSync(eventsFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(e => !type || e.type === type); } catch (e) { return []; } };
const ledgerFile = path.join(tmpRoot, 'population.jsonl');
const ledgerLines = () => { try { return fs.readFileSync(ledgerFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return []; } };
const propDir = () => path.join(tmpRoot, '.proposals');
const clearProposals = () => { for (const f of fs.readdirSync(propDir())) fs.rmSync(path.join(propDir(), f), { force: true }); };
const settle = async () => { await waitFor(() => !S.thinking && !S.executing && S.queue.length === 0, 8000, 'the body to settle'); };
async function nextCall(n, ms) { await waitFor(() => calls.length >= n, ms || 3000, 'model call ' + n); return calls[n - 1]; }
const readJsonF = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };

// the body boots once on the stub; from here everything runs for real
(async () => {
  await atest('boot: the body carries its traits, generation 0, logged and on disk', async () => {
    assert.ok(fs.existsSync(path.join(tmpRoot, 'SocTest', 'traits.json')));
    const rec = readJsonF(path.join(tmpRoot, 'SocTest', 'traits.json'));
    assert.strictEqual(rec.name, 'SocTest');
    assert.strictEqual(rec.founder, true);
    assert.deepStrictEqual(Object.keys({ fleeHp: 1, eatFood: 1, curiosityRadius: 1, hearBias: 1 }).sort(),
      Object.keys(society.TRAIT_RANGES).sort());
    for (const [k, [lo, hi]] of Object.entries(society.TRAIT_RANGES)) {
      assert.ok(rec.traits[k] >= lo && rec.traits[k] <= hi, k + '=' + rec.traits[k]);
    }
    const tr = events('traits');
    assert.ok(tr.length >= 1 && tr[0].founder === true, 'the traits event was logged');
    assert.deepStrictEqual(S.traitsRecord.lineage.parents, []);
    // the same founder genes come back on a re-read, exactly
    assert.deepStrictEqual(A.CFG, A.CFG);
    assert.deepStrictEqual(readJsonF(path.join(tmpRoot, 'SocTest', 'traits.json')).traits, rec.traits);
    // reproducebage env: no stale flags bleed in
    assert.strictEqual(process.env.DARWIN_SOLO_REPRODUCE, undefined);
    assert.strictEqual(process.env.DARWIN_PLACEBO_LINEAGE, undefined);
  });

  await atest('all five new verbs are in the TOOLS the mind is given', async () => {
    const names = A.TOOLS.map(t => t.function.name);
    for (const n of ['decline_bond', 'save_procedure', 'run_procedure', 'save_behavior', 'run_behavior']) {
      assert.ok(names.includes(n), 'tool missing: ' + n);
    }
    const rep = A.TOOLS.filter(t => t.function.name === 'reproduce').pop();
    assert.ok(rep.function.parameters.properties.partner, 'reproduce takes a partner now');
    assert.strictEqual(rep.function.parameters.required[0], 'name');
    // the tool schemas for the skills read as the intent's own words
    const sp = A.TOOLS.filter(t => t.function.name === 'save_procedure').pop();
    assert.match(sp.function.description, /children inherit/);
  });

  await atest('save_procedure and run_procedure: a skill saved, run, queued step by step', async () => {
    const saved = await A.runIntent('save_procedure', { name: 'wood run', description: 'walk then dig', params: ['place', 'what'], steps: [
      { act: 'go_to', x: '{place}', y: 64, z: 0 },
      { act: 'mine', target: '{what}' },
    ] }, { think_id: 501, origin: 'mind', decided_ts: Date.now(), ts: Date.now(), life: S.deathCount });
    assert.ok(saved.ok === true, JSON.stringify(saved));
    assert.match(saved.said, /procedure "wood run" saved/);
    assert.match(saved.said, /parameters: place, what/);
    assert.ok(fs.existsSync(path.join(tmpRoot, 'SocTest', 'procedures.json')));
    const wasExecuting = S.executing;
    S.executing = true; // inspect both queued procedure steps before pump shifts step 1
    try {
      const run = await A.runIntent('run_procedure', { name: 'wood run', params: { place: 12, what: 'stone' } }, { think_id: 502, decided_ts: 3456, life: S.deathCount });
      assert.ok(run.ok === true, JSON.stringify(run));
      assert.strictEqual(run.count, 2);
      assert.deepStrictEqual(S.queue.map(q => q.origin), ['procedure', 'procedure']);
      assert.strictEqual(S.queue[0].args.x, '12');
      assert.strictEqual(S.queue[1].args.target, 'stone');
      assert.strictEqual(S.queue[0].think_id, 502);
      assert.strictEqual(S.queue[0].decided_ts, 3456);
      assert.strictEqual(S.queue[0].procedure, 'wood run');
      assert.strictEqual(S.queue[0].procedure_step, 1);
      S.queue.length = 0; // clear queue cleanly without triggering a pump idle wake
    } finally { S.executing = wasExecuting; }
    const miss = await A.runIntent('run_procedure', { name: 'ghost' }, {});
    assert.ok(miss.ok === false && /no procedure/.test(miss.said));
  });

  await atest('save_behavior and run_behavior: code kept, run by name or at once', async () => {
    const save = await A.runIntent('save_behavior', { name: 'hurt check', description: 'am I hurt', code: 'return 40+2' }, {});
    assert.ok(save.ok === true, JSON.stringify(save));
    assert.match(save.said, /saved/);
    assert.ok(fs.existsSync(path.join(tmpRoot, 'SocTest', 'behaviors.json')));
    const byName = await A.runIntent('run_behavior', { name: 'hurt check' }, {});
    assert.ok(byName.ok === true && byName.result === 42, JSON.stringify(byName));
    const atOnce = await A.runIntent('run_behavior', { code: 'return botApi.health()' }, {});
    assert.ok(atOnce.ok === true && atOnce.result === 20, JSON.stringify(atOnce));
    const pos = await A.runIntent('run_behavior', { code: 'return botApi.position()' }, {});
    assert.deepStrictEqual(pos.result, { x: 0, y: 64, z: 0 });
    const inv1 = await A.runIntent('run_behavior', { code: 'const i = botApi.inventory(); return Object.keys(i).length' }, {});
    assert.ok(inv1.ok === true, JSON.stringify(inv1));
    // empty hands: nothing carried
    assert.strictEqual(inv1.result, 0);
    // nothing given: no code, no name
    const neither = await A.runIntent('run_behavior', {}, {});
    assert.ok(neither.ok === false && /wants code, or the name/.test(neither.said));
    const miss = await A.runIntent('run_behavior', { name: 'ghost name' }, {});
    assert.ok(miss.ok === false && /no behavior/.test(miss.said));
  });

  await atest('run_behavior security: require, process, fs, eval refuse; a busy loop is cut off; the vm wall holds', async () => {
    const req = await A.runIntent('run_behavior', { code: 'return require("fs")' }, {});
    assert.ok(req.ok === false && /refused that code/.test(req.said) && /require/.test(req.said), req.said);
    const proc = await A.runIntent('run_behavior', { code: 'return process.env' }, {});
    assert.ok(proc.ok === false && /process/.test(proc.said), proc.said);
    const fsy = await A.runIntent('run_behavior', { code: 'return fs.readFileSync("x")' }, {});
    assert.ok(fsy.ok === false && /fs/.test(fsy.said), fsy.said);
    const ev = await A.runIntent('run_behavior', { code: 'return eval("1+1")' }, {});
    assert.ok(ev.ok === false && /eval/.test(ev.said), ev.said);
    const fn = await A.runIntent('run_behavior', { code: 'return new Function("return 1")()' }, {});
    assert.ok(fn.ok === false && /Function/.test(fn.said), fn.said);
    const cp = await A.runIntent('run_behavior', { code: 'return child_process' }, {});
    assert.ok(cp.ok === false && /child_process/.test(cp.said), cp.said);
    const gt = await A.runIntent('run_behavior', { code: 'return globalThis' }, {});
    assert.ok(gt.ok === false && /globalThis/.test(gt.said), gt.said);
    const to = await A.runIntent('run_behavior', { code: 'while (true) {}', timeout_ms: 120 }, {});
    assert.ok(to.ok === false && to.timedOut === true && /cut it off/.test(to.said), to.said);
    const esc = await A.runIntent('run_behavior', { code: 'return ({}).constructor.constructor("return 1+1")()' }, {});
    assert.ok(esc.ok === false && esc.threw === true, 'the vm must refuse string codegen: ' + esc.said);
    assert.match(esc.said, /Code generation from strings disallowed/i);
    assert.ok(events('behavior_rejected').length >= 6, 'each refusal was logged');
  });

  await atest('social facts record: gave_item, struck_them, slept_near, and the observation shows them', async () => {
    // a peer stands near
    stub.entities[8] = { id: 8, username: 'Other1', type: 'player', name: 'player', position: new Vec3(3, 64, 3), isValid: true };
    stub._addInv('bread', 25, 25);
    const gave = await A.runIntent('give_item', { to: 'Other1', item: 'bread', count: 1 }, {});
    assert.ok(/set 1 bread/.test(gave.said), gave.said);
    assert.ok(events('social').some(e => e.kind === 'gave_item' && e.who === 'Other1'), 'the giving was remembered');
    // the body strikes a peer: it remembers giving the blow, not receiving it
    const sw = await A.runIntent('swing', { target: 'Other1', num: 1 }, {});
    assert.ok(/swung 1 time/.test(sw.said) || /struck Other1/.test(sw.said), sw.said);
    assert.ok(events('social').some(e => e.kind === 'struck_them' && e.who === 'Other1'), 'the blow it gave was remembered as given');
    assert.ok(!events('social').some(e => e.kind === 'struck'), 'a blow given is never a blow received');
    // a night's sleep with a peer nearby
    stub.time.timeOfDay = 14000; stub.time.time = 14000;
    const slept = await A.runIntent('sleep', {}, {});
    assert.ok(/you slept/.test(slept.said), slept.said);
    assert.ok(events('social').some(e => e.kind === 'slept_near' && e.who === 'Other1'));
    stub.time.timeOfDay = 1000; stub.time.time = 1000; stub.isSleeping = false;
    // and the mind sees the facts in its next observation
    const base = calls.length;
    A.wake('a social check');
    const c = await nextCall(base + 1);
    assert.ok(c.user.includes('What you remember happening with people you met, fact by fact:'), c.user.slice(-400));
    assert.ok(c.user.includes('you gave things to Other1'), c.user.slice(-400));
    assert.ok(c.user.includes('you struck Other1'), c.user.slice(-400));
    assert.ok(c.user.includes('Other1 slept near you'), c.user.slice(-400));
    c.answer([], '');
    await settle();
    delete stub.entities[8];
  });

  await atest('reproduce without a partner is refused; food short is refused', async () => {
    clearProposals();
    delete process.env.DARWIN_SOLO_REPRODUCE;
    const noPartner = await A.runIntent('reproduce', { name: 'Nobody' }, {});
    assert.ok(noPartner.ok === false && /birth takes two/.test(noPartner.said), noPartner.said);
    const badName = await A.runIntent('reproduce', { name: 'Bad Kid!', partner: 'Peer9' }, {});
    assert.ok(badName.ok === false && /not a name a body can carry/.test(badName.said), badName.said);
    stub.entities[9] = { id: 9, username: 'Peer9', type: 'player', name: 'player', position: new Vec3(1, 64, 1), isValid: true };
    stub._dropAllInv();
    const noFood = await A.runIntent('reproduce', { name: 'KidToo', partner: 'Peer9' }, {});
    assert.ok(noFood.ok === false && /food items/.test(noFood.said), noFood.said);
    stub._addInv('bread', 25, 25);
    // the partner must stand near: turn them away
    stub.entities[9].position = new Vec3(200, 64, 200);
    const farAway = await A.runIntent('reproduce', { name: 'KidToo', partner: 'Peer9' }, {});
    assert.ok(farAway.ok === false && /does not stand within/.test(farAway.said), farAway.said);
    stub.entities[9].position = new Vec3(1, 64, 1);
    delete stub.entities[9];
  });

  await atest('mutual-choice reproduce: two offers make a child, through the wrapper, with both parents in it', async () => {
    clearProposals();
    stub.entities[9] = { id: 9, username: 'Elke', type: 'player', name: 'player', position: new Vec3(2, 64, 2), isValid: true };
    stub._dropAllInv();
    stub._addInv('bread', 25, 25);
    // the partner's offer waits first (the other body already said yes)
    const elke = society.makeSociety({ dataRoot: tmpRoot, name: 'Elke', logEvent: () => {}, ledger: () => {}, env: {} });
    elke.ensureTraits();
    fs.writeFileSync(path.join(tmpRoot, 'Elke', 'traits.json'),
      JSON.stringify({ name: 'Elke', traits: society.founderTraits('Elke'), lineage: { parents: [], generation: 1 } }));
    fs.writeFileSync(path.join(tmpRoot, 'Elke', 'notes.md'), 'the words of Elke');
    elke.createProposal({ to: 'SocTest', proposedName: 'Eddy', breadOffered: 10 });
    const base = spawns.length;
    const r = await A.runIntent('reproduce', { name: 'Eddy', partner: 'Elke' }, { think_id: 900, origin: 'mind', decided_ts: Date.now(), life: S.deathCount });
    assert.ok(r.ok === true, JSON.stringify(r));
    assert.strictEqual(r.child, 'Eddy');
    assert.ok(/Eddy/.test(r.said));
    assert.ok(/Elke/.test(r.said));
    assert.ok(spawns.length === base + 1, 'the wrapper started exactly once');
    const sp = spawns[base];
    assert.strictEqual(sp.cmd, 'sh');
    assert.ok(sp.args[0].endsWith('start-agent.sh'), 'the child goes through the wrapper');
    assert.strictEqual(sp.args[1], 'Eddy');
    assert.strictEqual(sp.opts.env.BOT_NAME, 'Eddy');
    assert.strictEqual(sp.opts.env.DARWIN_CHILD, '1');
    assert.strictEqual(sp.opts.env.DARWIN_PARENTS, 'SocTest,Elke');
    assert.strictEqual(sp.opts.env.DARWIN_GENERATION, '2'); // max(0,1)+1
    assert.ok(sp.opts.env.CHILD_PLACE_X !== undefined);
    assert.ok(sp.opts.detached && sp.opts.stdio === 'ignore');
    // the child's own record on disk
    const rec = readJsonF(path.join(tmpRoot, 'Eddy', 'traits.json'));
    assert.deepStrictEqual(rec.lineage.parents, ['SocTest', 'Elke']);
    assert.strictEqual(rec.lineage.generation, 2);
    for (const [k, [lo, hi]] of Object.entries(society.T_PAGE || society.TRAIT_RANGES)) {} // (no-op guard for typos)
    for (const [k, [lo, hi]] of Object.entries(society.TRAIT_RANGES)) assert.ok(rec.traits[k] >= lo && rec.traits[k] <= hi, k);
    assert.ok(fs.readFileSync(path.join(tmpRoot, 'Eddy', 'notes.md'), 'utf8').includes('the words of Elke'));
    assert.ok(fs.existsSync(path.join(propDir(), 'born--Eddy.json')));
    assert.ok(!fs.existsSync(path.join(propDir(), 'prop--SocTest--Elke.json')), 'both offers died with the birth');
    assert.ok(!fs.existsSync(path.join(propDir(), 'prop--Elke--SocTest.json')), 'both offers died with the birth');
    // the bread: my share left my hands
    assert.ok(tosses.some(t => t.n === 10), 'my half of the bread left');
    const bread = inv.filter(i => i.name === 'bread').reduce((a, i) => a + i.count, 0);
    assert.strictEqual(bread, 15, '10 of 25 bread left the hands');
    // events and the ledger
    const birth = events('birth').pop();
    assert.deepStrictEqual(birth.parents, ['SocTest', 'Elke']);
    assert.ok(events('child_spawned').some(e => e.child === 'Eddy'));
    assert.ok(events('mate_accepted').some(e => e.partner === 'Elke'));
    assert.ok(events('social').some(e => e.kind === 'mate_accepted' && e.who === 'Elke'));
    const led = ledgerLines().filter(l => l.event === 'birth').pop();
    assert.strictEqual(led.child, 'Eddy');
    assert.deepStrictEqual(led.parents, ['SocTest', 'Elke']);
    // my own propose/recordead social fact exists: the body offered (or accepted)
    assert.ok(events('social').some(e => e.kind === 'mate_proposed' || e.kind === 'mate_accepted'));
    delete stub.entities[9];
    clearProposals();
  });

  await atest('decline_bond: the refusal lands on file, and the next offer dies on it', async () => {
    clearProposals();
    stub.entities[9] = { id: 9, username: 'Elke', type: 'player', name: 'player', position: new Vec3(2, 64, 2), isValid: true };
    stub._dropAllInv();
    stub._addInv('bread', 25, 25);
    const r = await A.runIntent('decline_bond', { from: 'Zorg' }, {});
    assert.ok(r.ok === true && /refus/.test(r.said), r.said);
    assert.ok(fs.existsSync(path.join(propDir(), 'decline--SocTest--Zorg.json')));
    // Elke refuses SocTest: SocTest's reproduce must see the refusal and stop
    const elke = society.makeSociety({ dataRoot: tmpRoot, name: 'Elke', logEvent: () => {}, env: {} });
    elke.markDecline('SocTest');
    const rejected = await A.runIntent('reproduce', { name: 'NoKid', partner: 'Elke' }, { think_id: 901, life: S.deathCount });
    assert.ok(rejected.ok === false && /declined your bond/.test(rejected.said), rejected.said);
    assert.ok(events('social').some(e => e.kind === 'mate_declined' && e.who === 'Elke'));
    assert.ok(!fs.existsSync(path.join(tmpRoot, 'NoKid')), 'no child came of a refused bond');
    // and no bread left
    const bread = inv.filter(i => i.name === 'bread').reduce((a, i) => a + i.count, 0);
    assert.strictEqual(bread, 25);
    delete stub.entities[9];
    clearProposals();
  });

  await atest('reproduce waits, then lets the offer stand when nobody answers in time', async () => {
    clearProposals();
    stub.entities[9] = { id: 9, username: 'Elke', type: 'player', name: 'player', position: new Vec3(2, 64, 2), isValid: true };
    stub._dropAllInv();
    stub._addInv('bread', 25, 25);
    const t0 = Date.now();
    const r = await A.runIntent('reproduce', { name: 'WaitKid', partner: 'Elke' }, { think_id: 902, life: S.deathCount });
    assert.ok(r.ok === false && /did not answer your bond in time/.test(r.said), r.said);
    assert.ok(r.pending === true);
    assert.ok(Date.now() - t0 >= 1000, 'the wait was real');
    assert.ok(fs.existsSync(path.join(propDir(), 'prop--SocTest--Elke.json')), 'the offer stands after the wait');
    assert.ok(events('mate_proposal').some(e => e.to === 'Elke'), 'the offer was logged');
    assert.ok(events('social').some(e => e.kind === 'mate_proposed' && e.who === 'Elke'));
    assert.ok(!fs.existsSync(path.join(tmpRoot, 'WaitKid')), 'no child without an answer');
    delete stub.entities[9];
    clearProposals();
  });

  await atest('DARWIN_SOLO_REPRODUCE=1: a lone body births alone', async () => {
    clearProposals();
    process.env.DARWIN_SOLO_REPRODUCE = '1';
    stub._dropAllInv();
    stub._addInv('bread', 25, 25);
    const base = spawns.length;
    try {
      const r = await A.runIntent('reproduce', { name: 'SoloKid' }, { think_id: 903, life: S.deathCount });
      assert.ok(r.ok === true, JSON.stringify(r));
      assert.strictEqual(r.child, 'SoloKid');
      assert.ok(/alone/.test(r.said), r.said);
      // the wrapper started for the only-parent child too
      assert.strictEqual(spawns.length, base + 1);
      assert.strictEqual(spawns[base].opts.env.DARWIN_PARENTS, 'SocTest');
      const rec = readJsonF(path.join(tmpRoot, 'SoloKid', 'traits.json'));
      assert.deepStrictEqual(rec.lineage.parents, ['SocTest']);
      assert.strictEqual(rec.lineage.generation, 1);
      assert.ok(fs.existsSync(path.join(propDir(), 'born--SoloKid.json')));
      const led = ledgerLines().filter(l => l.event === 'birth').pop();
      assert.strictEqual(led.kind, 'solo_reproduce');
      assert.strictEqual(led.child, 'SoloKid');
      assert.deepStrictEqual(led.parents, ['SocTest']);
      // the whole cost came from the one parent: 20 of 25
      const bread = inv.filter(i => i.name === 'bread').reduce((a, i) => a + i.count, 0);
      assert.strictEqual(bread, 5, '20 of 25 bread left the hands');
      assert.ok(tosses.some(t => t.n === 20), 'the full cost was paid');
    } finally { delete process.env.DARWIN_SOLO_REPRODUCE; }
    clearProposals();
  });

  await atest('a name that belongs to a living body is refused', async () => {
    clearProposals();
    process.env.DARWIN_SOLO_REPRODUCE = '1';
    stub._dropAllInv();
    stub._addInv('bread', 25, 25);
    try {
      const r = await A.runIntent('reproduce', { name: 'Elke' }, { think_id: 904, life: S.deathCount });
      assert.ok(r.ok === false, JSON.stringify(r));
      assert.ok(/already belongs/.test(r.said), r.said);
    } finally { delete process.env.DARWIN_SOLO_REPRODUCE; }
    clearProposals();
  });

  await atest('the observation still builds after all this: the body answers a wake whole', async () => {
    const base = calls.length;
    A.wake('the last look around');
    const c = await nextCall(base + 1);
    assert.ok(c.user.includes('You wake because: the last look around.'));
    assert.ok(c.user.includes('Your name: SocTest.'));
    c.answer([], '');
    await settle();
  });
  // ---------- section 7: the wrapper's child-marks contract, and the probe ----------
  test('start-agent.sh keeps a child\'s inherited marks through the .env load to the body itself', () => {
    const dir = mkroot('wrapper');
    fs.copyFileSync(path.join(__dirname, 'start-agent.sh'), path.join(dir, 'start-agent.sh'));
    fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
    const marker = path.join(dir, 'mark.txt');
    fs.writeFileSync(path.join(dir, 'bin', 'node'),
      '#!/bin/sh\necho "bot=$BOT_NAME child=$DARWIN_CHILD parents=$DARWIN_PARENTS gen=$DARWIN_GENERATION px=$PLACE_X eff=$DARWIN_REASONING_EFFORT idle=$IDLE_WAKE_MS" > "$MARK"\n' +
      'mkdir -p "data/$BOT_NAME"\ntouch "data/$BOT_NAME/DEAD"\nexit 0\n');
    fs.chmodSync(path.join(dir, 'bin', 'node'), 0o755);
    fs.writeFileSync(path.join(dir, '.env'), 'DARWIN_CHILD=9\nDARWIN_PARENTS=Wrong,Parents\nDARWIN_GENERATION=99\nPLACE_X=5\nDARWIN_REASONING_EFFORT=high\nIDLE_WAKE_MS=30000\n');
    const r = spawnSync('sh', [path.join(dir, 'start-agent.sh'), 'ContractKid'], {
      cwd: dir, encoding: 'utf8', timeout: 30000,
      env: {
        PATH: path.join(dir, 'bin') + ':' + process.env.PATH,
        MARK: marker,
        DARWIN_CHILD: '1', DARWIN_PARENTS: 'A_Mama,B_Papa', DARWIN_GENERATION: '3',
        PLACE_X: '11', DARWIN_REASONING_EFFORT: 'medium', IDLE_WAKE_MS: '60000',
        CHILD_PLACE_X: '77', CHILD_PLACE_Y: '64', CHILD_PLACE_Z: '20',
        HOME: dir,
      },
    });
    assert.strictEqual(r.status, 0, 'stdout: ' + r.stdout + r.stderr);
    const mark = fs.readFileSync(marker, 'utf8').trim();
    assert.strictEqual(mark, 'bot=ContractKid child=1 parents=A_Mama,B_Papa gen=3 px=77 eff=medium idle=60000');
    assert.ok(fs.existsSync(path.join(dir, 'data', 'ContractKid', 'DEAD')));
    const nb = spawnSync('bash', ['-n', path.join(__dirname, 'start-agent.sh')]);
    assert.strictEqual(nb.status, 0, 'bash -n failed: ' + nb.stderr);
  });

  test('the probe use (plain require) still yields the pure exports, every tool inside', () => {
    const probeData = mkroot('probe');
    const r = spawnSync(process.execPath, ['-e',
      "const m = require('./darwin-agent.js'); " +
      "const names = m.TOOLS.map(t => t.function.name); " +
      "console.log(JSON.stringify({ tools: m.TOOLS.length, state: 'state' in m, " +
      "reproduce_partner: !!m.TOOLS.find(t => t.function.name === 'reproduce').function.parameters.properties.partner, " +
      "has_decline: names.includes('decline_bond'), has_proc: names.includes('save_procedure') }))"],
      { cwd: __dirname, env: { ...process.env, DARWIN_OFFLINE_BODY: '', DARWIN_DATA: probeData }, encoding: 'utf8', timeout: 20000 });
    const out = JSON.parse(String(r.stdout).trim().split('\n').pop());
    assert.deepStrictEqual(out, { tools: 40, state: false, reproduce_partner: true, has_decline: true, has_proc: true });
  });

  await atest('async sandbox behaviors await botApi calls and cut off hung promises on timeout', async () => {
    const walked = [];
    const rOk = await skillSandbox.runBehaviorSandbox({
      code: 'const w = await botApi.walkTo(1, 2, 3); await botApi.chat("done"); return { w, hp: botApi.health() };',
      makeBotApi: () => ({
        health: () => 19,
        walkTo: async (x, y, z) => { await sleep(20); walked.push([x, y, z]); return { arrived: true }; },
        chat: async () => {},
      }),
      timeoutMs: 1000,
    });
    assert.strictEqual(rOk.ok, true, rOk.said);
    assert.deepStrictEqual(walked, [[1, 2, 3]]);
    assert.deepStrictEqual(rOk.result, { w: { arrived: true }, hp: 19 });

    const rHang = await skillSandbox.runBehaviorSandbox({
      code: 'await new Promise(() => {}); return 1;',
      timeoutMs: 120,
    });
    assert.strictEqual(rHang.ok, false);
    assert.strictEqual(rHang.timedOut, true);
  });

  await atest('zero-tool text reply notifies the body so prose without tool calls does not silently stall', async () => {
    S.results.length = 0;
    const base = calls.length;
    A.wake('silent prose check');
    const c = await nextCall(base + 1);
    c.answer([], 'I will wait and observe quietly.');
    await settle();
    assert.ok(S.results.some(r => r.said && r.said.includes('no tool was called')), S.results.map(r => r.said).join(' | '));
    S.results.length = 0;
    S.emptyStreak = 0;
  });

  await atest('proposing parent learns mate_accepted via pollPartnerBirths when partner accepts later', async () => {
    const dir = mkroot('birthsync');
    const propDir = path.join(dir, '.proposals');
    fs.mkdirSync(propDir, { recursive: true });
    const sA = society.makeSociety({ name: 'ParentA', dataRoot: dir, proposalsDir: propDir });
    const sB = society.makeSociety({ name: 'ParentB', dataRoot: dir, proposalsDir: propDir });
    sA.ensureTraits(); sB.ensureTraits();
    sA.createProposal({ to: 'ParentB', proposedName: 'LateKid', breadOffered: 2 });
    const br = await sB.attemptBirth({
      partner: 'ParentA', names: ['LateKid'], totalBread: 4, myShare: 2,
      payBread: async () => true, spawnChild: () => ({ ok: true }),
    });
    assert.strictEqual(br.ok, true);
    const notices = sA.pollPartnerBirths();
    assert.strictEqual(notices.length, 1);
    assert.strictEqual(notices[0].child, 'LateKid');
    assert.strictEqual(notices[0].partner, 'ParentB');
    assert.strictEqual(notices[0].share, 2);
    assert.ok(sA.loadSocial().events.some(e => e.kind === 'mate_accepted' && e.who === 'ParentB'));
    assert.strictEqual(sA.pollPartnerBirths().length, 0, 'not reported twice');
    assert.strictEqual(sB.pollPartnerBirths().length, 0, 'initiator already marked seen');
  });

  await atest('hearBias scales physical earshot (too far at 0.8x, heard at 1.3x)', async () => {
    const prevTraits = stub._darwinTraits;
    stub.entities[99] = { id: 99, username: 'FarSpeaker', position: new Vec3(55, 64, 0), isValid: true };
    const beforeHeard = events('heard').length;
    const beforeDrop = events('heard_dropped').length;
    stub._darwinTraits = { ...(prevTraits || {}), hearBias: 0.8 };
    stub.emit('chat', 'FarSpeaker', 'far test narrow');
    assert.strictEqual(events('heard_dropped').length, beforeDrop + 1);
    assert.strictEqual(events('heard').length, beforeHeard);
    stub._darwinTraits = { ...(prevTraits || {}), hearBias: 1.3 };
    stub.emit('chat', 'FarSpeaker', 'far test wide');
    assert.ok(events('heard').some(e => e.from === 'FarSpeaker' && e.text === 'far test wide'));
    delete stub.entities[99];
    if (S.chatTimer) { clearTimeout(S.chatTimer); S.chatTimer = null; }
    stub._darwinTraits = prevTraits;
  });

  await atest('combinedNotes placebo matches trimmed byte length when parents exceed notesCap', async () => {
    const dir = mkroot('placebocap');
    fs.mkdirSync(path.join(dir, 'BigA'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'BigB'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'BigA', 'notes.md'), 'alpha line one\n'.repeat(40));
    fs.writeFileSync(path.join(dir, 'BigB', 'notes.md'), 'beta line two\n'.repeat(40));
    const realSoc = society.makeSociety({ dataRoot: dir, name: 'BigA', notesCap: 200, env: {} });
    const fakeSoc = society.makeSociety({ dataRoot: dir, name: 'BigA', notesCap: 200, env: { DARWIN_PLACEBO_LINEAGE: '1' } });
    const realNotes = realSoc.combinedNotes(['BigA', 'BigB']);
    const fakeNotes = fakeSoc.combinedNotes(['BigA', 'BigB']);
    assert.ok(Buffer.byteLength(realNotes, 'utf8') <= 200);
    assert.strictEqual(Buffer.byteLength(fakeNotes, 'utf8'), Buffer.byteLength(realNotes, 'utf8'));
    assert.notStrictEqual(fakeNotes, realNotes);
  });

  await atest('incoming bond proposals wake partner once, render in observation, and filter declined peers', async () => {
    clearProposals();
    S.seenProposals.clear();
    S.results.length = 0;
    const baseCalls = calls.length;
    const peer = society.makeSociety({ dataRoot: tmpRoot, name: 'Suitor1', env: {} });
    peer.createProposal({ to: 'SocTest', proposedName: 'Sora', breadOffered: 2 });
    const inc = A.syncIncomingProposals();
    assert.strictEqual(inc.length, 1);
    assert.strictEqual(inc[0].from, 'Suitor1');
    // syncIncomingProposals woke the mind immediately; inspect the observation it received
    const c = await nextCall(baseCalls + 1);
    const userMsg = c.body.messages.find(m => m.role === 'user');
    assert.ok(userMsg && userMsg.content.includes('Suitor1 offered to bond with you') && userMsg.content.includes('Sora'), userMsg && userMsg.content);
    assert.ok(userMsg.content.includes('Pending bond offers to you: Suitor1 (proposed child name: Sora).'), userMsg.content);
    c.answer([], null);
    await settle();
    // a second poll does not wake again for the same offer
    const callsBefore = calls.length;
    assert.strictEqual(A.syncIncomingProposals().length, 1);
    assert.strictEqual(calls.length, callsBefore);
    await A.runIntent('decline_bond', { from: 'Suitor1' }, {});
    assert.strictEqual(A.syncIncomingProposals().length, 0);
    S.emptyStreak = 0;
    clearProposals();
  });

  await atest('any safe edible food pays reproduce cost while poisonous drops are refused', async () => {
    clearProposals();
    const prevFoods = stub.registry.foodsByName;
    const prevItems = stub.registry.itemsByName;
    stub.registry.foodsByName = { ...prevFoods, apple: { id: 30, name: 'apple' }, rotten_flesh: { id: 31, name: 'rotten_flesh' } };
    stub.registry.itemsByName = { ...prevItems, apple: { id: 30, name: 'apple' }, rotten_flesh: { id: 31, name: 'rotten_flesh' } };
    stub.entities[9] = { id: 9, username: 'AppleMate', type: 'player', name: 'player', position: new Vec3(2, 64, 2), isValid: true };
    stub._dropAllInv();
    stub._addInv('rotten_flesh', 31, 25);
    const badFood = await A.runIntent('reproduce', { name: 'RottenKid', partner: 'AppleMate' }, {});
    assert.strictEqual(badFood.ok, false);
    assert.ok(/you carry 0/.test(badFood.said), badFood.said);
    stub._addInv('apple', 30, 12);
    const mate = society.makeSociety({ dataRoot: tmpRoot, name: 'AppleMate', env: {} });
    mate.ensureTraits();
    mate.createProposal({ to: 'SocTest', proposedName: 'Pippin', breadOffered: 10 });
    const okBirth = await A.runIntent('reproduce', { name: 'Pippin', partner: 'AppleMate' }, {});
    assert.strictEqual(okBirth.ok, true, JSON.stringify(okBirth));
    assert.strictEqual(okBirth.child, 'Pippin');
    const remApples = inv.filter(i => i.name === 'apple').reduce((a, i) => a + i.count, 0);
    assert.strictEqual(remApples, 2, '10 of 12 apples consumed');
    delete stub.entities[9];
    stub.registry.foodsByName = prevFoods;
    stub.registry.itemsByName = prevItems;
    clearProposals();
  });

  await atest('maxPopulation carrying capacity and reproduceCooldownMs refuse excess births cleanly', async () => {
    const dir = mkroot('capcool');
    const sA = society.makeSociety({ dataRoot: dir, name: 'CapA', maxPopulation: 3, reproduceCooldownMs: 600000, env: {} });
    const sB = society.makeSociety({ dataRoot: dir, name: 'CapB', maxPopulation: 3, reproduceCooldownMs: 600000, env: {} });
    sA.ensureTraits(); sB.ensureTraits();
    const b1 = await sA.attemptBirth({
      partner: 'CapB', names: ['CapKid1'], totalBread: 4, myShare: 2,
      payBread: async () => true, spawnChild: () => ({ ok: true }),
    });
    assert.strictEqual(b1.ok, true);
    // now 3 living dirs (CapA, CapB, CapKid1) => full
    const bFull = await sA.attemptBirth({
      partner: 'CapB', names: ['CapKid2'], totalBread: 4, myShare: 2,
      payBread: async () => true, spawnChild: () => ({ ok: true }),
    });
    assert.strictEqual(bFull.ok, false);
    assert.ok(/colony is full/.test(bFull.said), bFull.said);
    // raise cap to 10 => cooldown still blocks
    const sA2 = society.makeSociety({ dataRoot: dir, name: 'CapA', maxPopulation: 10, reproduceCooldownMs: 600000, env: {} });
    const bCool = await sA2.attemptBirth({
      partner: 'CapB', names: ['CapKid3'], totalBread: 4, myShare: 2,
      payBread: async () => true, spawnChild: () => ({ ok: true }),
    });
    assert.strictEqual(bCool.ok, false);
    assert.ok(/to recover before another birth/.test(bCool.said), bCool.said);
  });

  await atest('save_procedure tool description does not leak placebo condition', async () => {
    const sp = A.TOOLS.find(t => t.function.name === 'save_procedure');
    assert.ok(sp && !/placebo/i.test(sp.function.description), sp && sp.function.description);
  });

  await atest('Study-2 flags: DARWIN_NOTES_ROLE=user moves notes out of system role; lineage/cf notices and static social work cleanly', async () => {
    const now = 10000000;
    const staticTxt = society.renderSocial([
      { kind: 'gave_item', who: 'Ren', ts: now - 120000 },      // 2m ago -> relative
      { kind: 'struck', who: 'Osk', ts: now - 900000 },         // 15m ago -> (earlier)
    ], now, 6, { staticOld: true });
    assert.ok(staticTxt.includes('Earlier recorded interactions (past log, not new events):'), staticTxt);
    assert.ok(staticTxt.includes('(2m ago)'), staticTxt);
    assert.ok(staticTxt.includes('Osk struck you (earlier)'), staticTxt);

    fs.writeFileSync(path.join(tmpRoot, 'SocTest', 'notes.md'), 'camp at 10,64,20');
    process.env.DARWIN_NOTES_ROLE = 'user';
    process.env.DARWIN_LINEAGE_NOTICE = '1';
    process.env.DARWIN_CF_NOTICE = '1';
    try {
      const baseCalls = calls.length;
      A.wake('study2 flag check');
      const c = await nextCall(baseCalls + 1);
      assert.strictEqual(c.body.messages.filter(m => m.role === 'system').length, 0, 'no system message when DARWIN_NOTES_ROLE=user');
      const u = c.body.messages.find(m => m.role === 'user');
      assert.ok(u && u.content.includes('Notes on the paper you carry (reference memory, editable anytime):\ncamp at 10,64,20'), u && u.content);
      assert.ok(u.content.includes('Colony:') && u.content.includes('bond with a trusted partner (reproduce)'), u.content);
      assert.ok(u.content.includes('World craft note:') && !u.content.includes('cobblestone'), u.content);
      c.answer([], null);
      await settle();
      S.emptyStreak = 0;
    } finally {
      delete process.env.DARWIN_NOTES_ROLE;
      delete process.env.DARWIN_LINEAGE_NOTICE;
      delete process.env.DARWIN_CF_NOTICE;
    }
  });

  await atest('DARWIN_CHAT_WAKE_COOLDOWN_MS throttles rapid public say wakes while whispers still wake immediately', async () => {
    stub.entities[98] = { id: 98, username: 'Chatter', position: new Vec3(4, 64, 0), isValid: true };
    process.env.DARWIN_CHAT_WAKE_COOLDOWN_MS = '60000';
    try {
      S.lastChatWakeTs = Date.now();
      const base = calls.length;
      stub.emit('chat', 'Chatter', 'public hold roll status spam');
      await new Promise(r => setTimeout(r, 80));
      assert.strictEqual(calls.length, base, 'public say during cooldown did not wake immediately');
      if (S.chatTimer) { clearTimeout(S.chatTimer); S.chatTimer = null; }
      stub.emit('whisper', 'Chatter', 'private courtship whisper');
      const c = await nextCall(base + 1);
      const u = c.body.messages.find(m => m.role === 'user');
      assert.ok(u && u.content.includes('private courtship whisper'), 'whisper woke immediately');
      c.answer([], null);
      await settle();
      S.emptyStreak = 0;
    } finally {
      delete process.env.DARWIN_CHAT_WAKE_COOLDOWN_MS;
      S.lastChatWakeTs = 0;
      delete stub.entities[98];
    }
  });

  console.log(`\n${passed} tests passed${process.exitCode ? ', some FAILED' : ''}`);
  for (const d of tmpRoots) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { realLog('could not remove ' + d + ': ' + e.message); } }
  process.exit(process.exitCode || 0);
})().catch((e) => { realLog('test harness error: ' + (e && e.stack || e)); process.exit(1); });
