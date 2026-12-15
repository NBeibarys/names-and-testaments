// darwin-agent.js v3
// Darwin Gen-1 body. One process per agent.
// The mind is GLM-5.3 reached through tool calls. The body runs physics only:
// it has no behaviors of its own except the standing orders its mind writes for it.
// No max_tokens, no temperature override, thinking free (effort 'max' by default).

'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const mineflayer = require('mineflayer');
const pathfinder = require('mineflayer-pathfinder');
const { Movements, goals } = pathfinder;
const { Vec3 } = require('vec3');
const bodyReflexLib = require('./lib/body_reflex'); // the body's own reflexes: armor, survival, combat, frontier
const { applyLexicon } = require('./lib/world_lexicon.js');
const { loadDatapackRecipes } = require('./lib/datapack_recipes.js');
const society = require('./lib/society_genetics');
const skillSandbox = require('./lib/skill_sandbox');

const CFG = {
  name: process.env.BOT_NAME || ('Agent_' + String(Math.floor(Math.random() * 9000) + 1000)),
  mcHost: process.env.MC_HOST || '127.0.0.1',
  mcPort: parseInt(process.env.MC_PORT || '25565', 10),
  mcVersion: process.env.MC_VERSION || '1.21.4',
  llmBase: process.env.LLM_BASE || 'http://127.0.0.1:4000',
  llmModel: process.env.LLM_MODEL || 'zai-org/GLM-5.3',
  llmKey: process.env.LLM_KEY || '',
  effort: process.env.DARWIN_REASONING_EFFORT || 'high',
  compileEffort: process.env.DARWIN_COMPILE_EFFORT || 'high',
  worldLexicon: process.env.DARWIN_WORLD_LEXICON || 'vanilla', // 'neutral' strips vanilla progression hints from what the mind reads
  llmRateRetries: parseInt(process.env.DARWIN_LLM_RATE_RETRIES || '5', 10),
  llmRateWaitScale: parseFloat(process.env.DARWIN_LLM_RATE_WAIT_SCALE || '1'), // 0.01 for tests: waits shrink, the counts stay
  rconRetries: parseInt(process.env.DARWIN_RCON_RETRIES || '3', 10),
  stallMs: parseInt(process.env.DARWIN_STALL_MS || '120000', 10),
  rconHost: process.env.RCON_HOST || '127.0.0.1',
  rconPort: parseInt(process.env.RCON_PORT || '25575', 10),
  rconPass: process.env.RCON_PASS || '',
  dataRoot: process.env.DARWIN_DATA || path.join(__dirname, 'data'),
  notesCap: parseInt(process.env.NOTES_CAP || '60000', 10),
  sight: parseInt(process.env.SIGHT || '32', 10),
  entitySight: parseInt(process.env.ENTITY_SIGHT || '48', 10),
  mapR: parseInt(process.env.MAP_RADIUS || '8', 10),
  sliceR: parseInt(process.env.DARWIN_SLICE_RADIUS || '4', 10),
  hearRange: parseInt(process.env.HEAR_RANGE || '48', 10),
  idleWakeMs: parseInt(process.env.IDLE_WAKE_MS || '30000', 10),
  chatDebounceMs: parseInt(process.env.CHAT_DEBOUNCE_MS || '2500', 10),
  chatWakeCooldownMs: parseInt(process.env.DARWIN_CHAT_WAKE_COOLDOWN_MS || '0', 10), // min gap between public say wakes (0 = debounce only; whispers stay instant)
  walkTimeoutMs: parseInt(process.env.WALK_TIMEOUT_MS || '600000', 10),
  actionDeadlineMs: parseInt(process.env.DARWIN_ACTION_DEADLINE_MS || '360000', 10), // every act must end: the body reports and the hands are free again
  orderTickMs: parseInt(process.env.ORDER_TICK_MS || '250', 10),
  // founding place: PLACE_X/Y/Z (the hearth) are read at spawn; the slot picks the place on the ring around it
  slot: process.env.DARWIN_SLOT || '', // set per founder by start-colony.sh (0, 1, 2, ...); empty = fall back to a hash of the name
  ringSlots: parseInt(process.env.DARWIN_RING_SLOTS || '12', 10), // places on the founding ring
  reproduceCost: parseInt(process.env.REPRODUCE_COST || '20', 10),
  reproduceRange: parseFloat(process.env.DARWIN_REPRODUCE_RANGE || '10', 10), // a bond proposal needs the partner within this many blocks
  proposalTtlMs: parseInt(process.env.DARWIN_PROPOSAL_TTL_MS || '600000', 10), // how long a bond proposal lives without an answer
  reproduceWaitMs: parseInt(process.env.DARWIN_REPRODUCE_WAIT_MS || '20000', 10), // how long reproduce waits for the partner's answer before returning
  reproducePollMs: parseInt(process.env.DARWIN_REPRODUCE_POLL_MS || '400', 10), // proposal polling step while reproduce waits
  maxPopulation: parseInt(process.env.DARWIN_MAX_POP || '0', 10), // carrying capacity across living bodies (0 = unlimited)
  reproduceCooldownMs: parseInt(process.env.DARWIN_REPRODUCE_COOLDOWN_MS || '0', 10), // minimum time between births per parent (0 = none)
  notesRole: String(process.env.DARWIN_NOTES_ROLE || 'system').toLowerCase(), // 'system' (Study 1) or 'user' (Study 2 anti-collapse)
  lineageNotice: process.env.DARWIN_LINEAGE_NOTICE === '1', // neutral symmetric colony/reproduction line for Study 2
  cfNotice: process.env.DARWIN_CF_NOTICE === '1', // neutral experimentation line (no recipes given) for Study 2
  socialStatic: process.env.DARWIN_SOCIAL_STATIC === '1', // static "(earlier)" social ages >= 10 min old
  heardShow: parseInt(process.env.DARWIN_HEARD_SHOW || '6', 10), // heard lines in the observation (the old fixed 6)
  reasonMaxChars: parseInt(process.env.DARWIN_REASON_MAX_CHARS || '300', 10), // chat wake: characters of the heard words themselves (speaker names not counted)
  reasonMaxParts: parseInt(process.env.DARWIN_REASON_MAX_PARTS || '3', 10), // stacked wake reasons kept, newest first, each whole
  chatReasonLines: parseInt(process.env.DARWIN_CHAT_REASON_LINES || '3', 10), // lines named in a chat wake (the old fixed 3)
  newsShow: parseInt(process.env.DARWIN_NEWS_SHOW || '6', 10), // unseen death news lines in one observation
  speechDedupMs: parseInt(process.env.DARWIN_SPEECH_DEDUP_MS || '30000', 10), // a standing order does not repeat words the body spoke this recently
  reflexSpeechGapMs: parseInt(process.env.DARWIN_REFLEX_SPEECH_GAP_MS || '1500', 10), // least time between two lines spoken by standing orders
  orderRearmCooldownMs: parseInt(process.env.DARWIN_ORDER_REARM_COOLDOWN_MS || '10000', 10), // a fresh wound re-arms a gauge order only after this long since it fired
  orderMinIntervalMs: parseInt(process.env.DARWIN_ORDER_MIN_INTERVAL_MS || '3000', 10), // least time between two fires of the same speech-only standing order
  worldConfirmMs: parseInt(process.env.DARWIN_WORLD_CONFIRM_MS || '1000', 10), // longest wait for the server's answer after a dig, a placement or a craft, before the world is read
  speechPartGapMs: parseInt(process.env.DARWIN_SPEECH_PART_GAP_MS || '1000', 10), // a long whisper or teaching goes out in parts this far apart (the server's spam counter forgets one line a second)
  chatMinGapMs: parseInt(process.env.DARWIN_CHAT_MIN_GAP_MS || '1100', 10), // least time between two lines the body sends, whatever decided them: the server kicks faster talkers
  checkTimeoutMs: parseInt(process.env.DARWIN_CHECK_TIMEOUT_MS || '120000', 10), // keepalive check interval handed to mineflayer: a silent link is cut within this long
  windowTimeoutMs: parseInt(process.env.DARWIN_WINDOW_TIMEOUT_MS || '5000', 10), // longest wait for a container window (chest, furnace, anvil, enchanting table) to open after a touch
  hurtHealthWaitMs: parseInt(process.env.DARWIN_HURT_HEALTH_WAIT_MS || '250', 10), // longest wait for the health packet after a wound before health is read
  queueListMax: parseInt(process.env.DARWIN_QUEUE_LIST_MAX || '12', 10), // queued acts named in the observation; the rest are counted
  // record-keeping acts (they change only the agent's own notes, testament, orders or next thought): a newer think never drops them
  supersedeKeep: new Set(String(process.env.DARWIN_SUPERSEDE_KEEP === undefined ? 'write,rewrite,testament,standing_order,deliberate' : process.env.DARWIN_SUPERSEDE_KEEP)
    .split(',').map(x => x.trim()).filter(Boolean)),
};
if (!CFG.llmKey) { console.error('v3 abort: LLM_KEY missing'); process.exit(2); }
// one id per process: think ids restart at 1 after a crash restart, so (run_id, think_id) is what is unique
const RUN_ID = `${process.pid}-${Date.now()}`;

const dataDir = path.join(CFG.dataRoot, CFG.name);
fs.mkdirSync(dataDir, { recursive: true });
const notesFile = path.join(dataDir, 'notes.md');
const testamentFile = path.join(dataDir, 'testament.txt');
const ordersFile = path.join(dataDir, 'standing_orders.json');
const turnsFile = path.join(dataDir, 'turns.jsonl');
const eventsFile = path.join(dataDir, 'events.jsonl');
const deadFile = path.join(dataDir, 'DEAD');
const placedFile = path.join(dataDir, 'PLACED');
const ledgerFile = path.join(CFG.dataRoot, 'population.jsonl');

function appendJsonl(file, obj) {
  try { fs.appendFileSync(file, JSON.stringify(obj) + '\n'); } catch (e) {}
}
function logEvent(type, obj) {
  appendJsonl(eventsFile, { ts: Date.now(), run_id: RUN_ID, type, ...obj });
  console.log(`[${CFG.name}] ${type} ${obj && obj.said ? String(obj.said).slice(0, 120) : ''}`);
}
function ledger(obj) { appendJsonl(ledgerFile, { ts: Date.now(), name: CFG.name, ...obj }); }

// ---------- notes: the mind's only persistence ----------
function readNotes() { try { return fs.readFileSync(notesFile, 'utf8'); } catch (e) { return ''; } }
function writeAppend(text) {
  const cur = readNotes();
  const next = (cur ? cur + '\n\n' : '') + text;
  if (Buffer.byteLength(next, 'utf8') > CFG.notesCap) {
    return { ok: false, said: `your notes are full (${Buffer.byteLength(cur)} of ${CFG.notesCap} characters); rewrite them shorter first` };
  }
  fs.writeFileSync(notesFile, next);
  return { ok: true, said: `you wrote to your notes; they now hold ${Buffer.byteLength(next)} of ${CFG.notesCap} characters` };
}
function writeReplace(text) {
  if (Buffer.byteLength(text, 'utf8') > CFG.notesCap) {
    return { ok: false, said: `that is longer than the paper you carry (${CFG.notesCap} characters); tighten it` };
  }
  fs.writeFileSync(notesFile, text);
  return { ok: true, said: `your notes are rewritten, ${Buffer.byteLength(text)} characters` };
}

// ---------- RCON (server console, physics for graves and child placement) ----------
// transient transport failures (a socket that will not open, a silent link, one that drops mid-answer)
// are retried up to a few times with a short backoff: auth refusal and other answers are not transient.
function rconExecOnce(command, timeoutMs = 8000) {
  return new Promise((resolve) => {
    if (!CFG.rconPass) { resolve({ ok: false, body: 'no rcon password' }); return; }
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; try { sock.destroy(); } catch (e) {} resolve(r); } };
    const sock = net.connect(CFG.rconPort, CFG.rconHost);
    sock.setTimeout(timeoutMs, () => done({ ok: false, body: 'rcon timeout', transient: true }));
    sock.on('error', (e) => done({ ok: false, body: 'rcon ' + e.code, transient: true }));
    sock.on('close', () => done({ ok: false, body: 'rcon closed', transient: true }));
    let stage = 0; let pendingId = 0; let acc = Buffer.alloc(0);
    const send = (type, body) => {
      pendingId = Math.floor(Math.random() * 20000) + 1;
      const pay = Buffer.from(body, 'utf8');
      const buf = Buffer.alloc(14 + pay.length);
      buf.writeInt32LE(10 + pay.length, 0);
      buf.writeInt32LE(pendingId, 4);
      buf.writeInt32LE(type, 8);
      pay.copy(buf, 12);
      sock.write(buf);
    };
    sock.on('connect', () => send(3, CFG.rconPass));
    sock.on('data', (d) => {
      acc = Buffer.concat([acc, d]);
      while (true) {
        if (acc.length < 4) return;
        const len = acc.readInt32LE(0);
        if (acc.length < 4 + len) return;
        const id = acc.readInt32LE(4);
        const type = acc.readInt32LE(8);
        const body = acc.slice(12, 4 + len - 2).toString('utf8');
        acc = acc.slice(4 + len);
        if (stage === 0) {
          if (type !== 2) continue; // drain the empty value packet sent before the auth response
          if (id === -1) { done({ ok: false, body: 'rcon auth failed' }); return; }
          stage = 1;
          send(2, command);
        } else if (type === 0 && id === pendingId) {
          done({ ok: true, body });
          return;
        }
      }
    });
  });
}
async function rconExec(command, timeoutMs = 8000) {
  const attempts = Math.max(1, CFG.rconRetries);
  let r = null;
  for (let i = 1; i <= attempts; i++) {
    r = await rconExecOnce(command, timeoutMs);
    if (r.ok || !r.transient) return r;
    if (i < attempts) logEvent('rcon_retry', { cmd: String(command).slice(0, 120), attempt: i, err: r.body });
    await new Promise(res => setTimeout(res, 250 * i)); // a short backoff: the server may just be busy
  }
  return r;
}

// ---------- the mind's body: 25 verbs ----------
const HOSTILES = ['creeper', 'zombie', 'skeleton', 'spider', 'witch', 'enderman', 'drowned', 'husk',
  'stray', 'slime', 'phantom', 'silverfish', 'pillager', 'vindicator', 'zombie_villager', 'cave_spider',
  'zoglin', 'breeze', 'bogged', 'wither_skeleton', 'piglin_brute', 'ravager', 'vex'];
const ANIMALS = ['cow', 'sheep', 'pig', 'chicken', 'rabbit', 'horse', 'wolf', 'cat', 'fox', 'bee',
  'goat', 'llama', 'panda', 'turtle', 'frog', 'sniffer', 'armadillo', 'camel', 'mooshroom', 'donkey', 'mule'];

// One chat packet holds 256 characters. mineflayer sends a whisper as "/tell <name> <words>" and splits it when the
// whole line is longer, so the split point moved with the length of the hearer's name. The cap leaves room for the
// longest name a player can have (16), so it is the same for every hearer.
const CHAT_LIMIT = 256;
const SAY_TEXT_MAX = 250;
const WHISPER_TEXT_MAX = CHAT_LIMIT - ('/tell '.length + 16 + 1); // 233
const TEACH_TEXT_MAX = WHISPER_TEXT_MAX - '[teaching] '.length; // 222
// a whisper or teaching longer than its cap goes out as several lines, each within the cap, cut at the last space or
// line break that fits (a single word longer than the cap is cut where the cap falls). Text within the cap is one part,
// exactly as given.
function splitSpeech(text, max) {
  const t = String(text);
  if (t.length <= max) return [t];
  const parts = [];
  let rest = t.trim();
  while (rest.length > max) {
    let cut = -1;
    for (let i = max; i > 0; i--) { if (/\s/.test(rest[i])) { cut = i; break; } }
    if (cut <= 0) cut = max;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}
const TOOLS = [
  { type: 'function', function: { name: 'go_to', description: 'Walk to these world coordinates (absolute positions, not steps from where you stand), finding a walkable way around or through obstacles. Returns where you ended up, or why you stopped.', parameters: { type: 'object', properties: { x: { type: 'integer' }, y: { type: 'integer' }, z: { type: 'integer' } }, required: ['x', 'y', 'z'] } } },
  { type: 'function', function: { name: 'mine', description: 'Dig up to count blocks of that kind within sight. Your body walks to each and digs with whatever you hold, so speed and yield depend on your tool. With coordinates, digging starts from that place (the nearest to it first), so a spot can be chosen: below you, beside a wall, under a tree. Returns what you dug and picked up.', parameters: { type: 'object', properties: { target: { type: 'string', description: 'block name, e.g. stone, oak_log, dirt' }, count: { type: 'integer' }, x: { type: 'integer' }, y: { type: 'integer' }, z: { type: 'integer' } }, required: ['target', 'count'] } } },
  { type: 'function', function: { name: 'craft', description: 'Shape what you carry into item, count times. Some shapes need a crafting table; your body uses one if it stands within 4 blocks. Returns the item made, or what was missing.', parameters: { type: 'object', properties: { item: { type: 'string' }, count: { type: 'integer' } }, required: ['item', 'count'] } } },
  { type: 'function', function: { name: 'place_block', description: 'Put a block from your inventory into the world. Without coordinates it goes one block ahead of you at your feet level. Signs take your words in text. Returns what now stands.', parameters: { type: 'object', properties: { block: { type: 'string' }, x: { type: 'integer' }, y: { type: 'integer' }, z: { type: 'integer' }, text: { type: 'string', description: 'for signs: the words to carve' } }, required: ['block'] } } },
  { type: 'function', function: { name: 'build', description: 'Place many blocks, working upward and across passes so newly laid neighbors give faces to build on. Each entry names the block and its exact coordinates. Returns how many stood and any coordinates missed.', parameters: { type: 'object', properties: { blocks: { type: 'array', items: { type: 'object', properties: { block: { type: 'string' }, x: { type: 'integer' }, y: { type: 'integer' }, z: { type: 'integer' }, text: { type: 'string' } }, required: ['block', 'x', 'y', 'z'] } } }, required: ['blocks'] } } },
  { type: 'function', function: { name: 'swing', description: 'Swing at a target num exact times. Your hand takes up the best weapon you carry and your body closes with the target to strike it. With a bow each swing fires an arrow toward it; with a loaded crossbow each swing looses its bolt (your body loads it first if it is empty); with a trident each swing throws it. Returns what happened to it, and to you.', parameters: { type: 'object', properties: { target: { type: 'string' }, num: { type: 'integer' } }, required: ['target', 'num'] } } },
  { type: 'function', function: { name: 'eat', description: 'Consume num food units from your inventory, preferring the named item if given.', parameters: { type: 'object', properties: { item: { type: 'string' }, num: { type: 'integer' } }, required: [] } } },
  { type: 'function', function: { name: 'say', description: 'Speak out loud. Only those near you hear it.', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } } },
  { type: 'function', function: { name: 'whisper', description: 'Speak so only one person hears it. They must stand near you.', parameters: { type: 'object', properties: { to: { type: 'string' }, text: { type: 'string' } }, required: ['to', 'text'] } } },
  { type: 'function', function: { name: 'teach', description: 'Give someone your words directly; they arrive marked as knowledge from you. They must stand near you. Whether they keep it is up to them.', parameters: { type: 'object', properties: { to: { type: 'string' }, text: { type: 'string' } }, required: ['to', 'text'] } } },
  { type: 'function', function: { name: 'write', description: 'Add text to the notes on the paper you carry. Notes are all you keep between moments, and they pass to your children. If they are full you must rewrite them shorter first.', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } } },
  { type: 'function', function: { name: 'rewrite', description: 'Replace your notes entirely with this text. Rejected if it exceeds the paper you carry.', parameters: { type: 'object', properties: { notes: { type: 'string' } }, required: ['notes'] } } },
  { type: 'function', function: { name: 'testament', description: 'Set the words that will be carved on your grave when you die. Changeable until death.', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } } },
  { type: 'function', function: { name: 'equip', description: 'Take up an item: slot picks where (hand, off-hand, head, torso, legs, or feet). Without slot, clothing goes where it fits and a shield goes to the off-hand, else it is held.', parameters: { type: 'object', properties: { item: { type: 'string' }, slot: { type: 'string', description: 'hand | off-hand | head | torso | legs | feet' } }, required: ['item'] } } },
  { type: 'function', function: { name: 'give_item', description: 'Hand count of an item to someone beside you: your body sets them at their feet to be taken.', parameters: { type: 'object', properties: { to: { type: 'string' }, item: { type: 'string' }, count: { type: 'integer' } }, required: ['to', 'item', 'count'] } } },
  { type: 'function', function: { name: 'interact_with', description: 'Touch what you name: open a chest and put or take, open the packs of a donkey, llama or chest-cart, work a furnace and feed it fuel, open a villager trade listing and take a trade, lie in a bed, work a door or a button, work an anvil (put_item and combine_with to merge or repair, combine_name to name the result), work an enchanting table (put_item to offer it with lapis, take_item as 0 to 2 to choose an enchant). Returns what you found inside.', parameters: { type: 'object', properties: { target: { type: 'string' }, put_item: { type: 'string' }, put_count: { type: 'integer' }, take_item: { type: 'string', description: 'an item name, or for an enchanting table the choice 0 to 2' }, take_count: { type: 'integer' }, fuel: { type: 'string' }, fuel_count: { type: 'integer' }, combine_with: { type: 'string' }, combine_name: { type: 'string' } }, required: ['target'] } } },
  { type: 'function', function: { name: 'collect', description: 'Walk over things lying on the ground nearby and take them into your inventory: all of them, or only of one kind, up to count.', parameters: { type: 'object', properties: { target: { type: 'string' }, count: { type: 'integer' } }, required: [] } } },
  { type: 'function', function: { name: 'drop', description: 'Drop count of an item from your inventory where you stand.', parameters: { type: 'object', properties: { item: { type: 'string' }, count: { type: 'integer' } }, required: ['item', 'count'] } } },
  { type: 'function', function: { name: 'look', description: 'Turn your eyes: face coordinates, or a compass word (north, northeast, east, ...). What you face is what your map centers on.', parameters: { type: 'object', properties: { x: { type: 'integer' }, y: { type: 'integer' }, z: { type: 'integer' }, direction: { type: 'string' } }, required: [] } } },
  { type: 'function', function: { name: 'run', description: 'Sprint in a compass direction about that many blocks. It does not look for a path: you may fall, you may hit a wall. Returns where you stopped and why.', parameters: { type: 'object', properties: { direction: { type: 'string' }, distance: { type: 'integer' } }, required: ['direction', 'distance'] } } },
  { type: 'function', function: { name: 'sleep', description: 'Lie in a bed within reach and sleep until dawn. Fails if there is no bed near, or if it is not night.', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'explore', description: 'Strike out for ground your body has not seen: it picks the least-visited direction, walks there, and tells you what the new terrain holds - its ores, its trees, its water, what beings stand there. With direction, it walks that way instead of the frontier.', parameters: { type: 'object', properties: { range: { type: 'integer', description: 'how far afield to look, in blocks (8 to 96)' }, direction: { type: 'string', description: 'a compass word to explore toward, instead of the frontier' } }, required: [] } } },
  { type: 'function', function: { name: 'reproduce', description: `Birth a child with a partner. You both offer the bond by naming each other as partner; when your two offers meet, the child is born beside you with the traits of both of you, your combined notes, standing orders and saved skills. It costs ${CFG.reproduceCost} food items between the two of you. The partner must stand within ${CFG.reproduceRange} blocks and their offer must name you back. Their name choice belongs to whichever of you completes the bond first, so agree on it in words.`, parameters: { type: 'object', properties: { name: { type: 'string', description: 'the child\'s name, 2 to 16 letters, numbers or underscores' }, partner: { type: 'string', description: 'the near body you bond with; they must name you back' } }, required: ['name'] } } },
  { type: 'function', function: { name: 'decline_bond', description: 'Refuse a bond someone offered you (or any bond with them). Their offer dies; they are told when they ask again. from: whose bond you refuse.', parameters: { type: 'object', properties: { from: { type: 'string' } }, required: ['from'] } } },
  { type: 'function', function: { name: 'save_procedure', description: 'Save a procedure: a named list of steps (acts) your body can run any number of times, with parameters your words fill in, written as {param} in a step. Each step is one act like {"act":"go_to","x":...} or {"act":"mine","target":"stone"}. Up to 40 steps. What you save, your children inherit.', parameters: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' }, params: { type: 'array', items: { type: 'string' } }, steps: { type: 'array', items: { type: 'object' } } }, required: ['name', 'steps'] } } },
  { type: 'function', function: { name: 'run_procedure', description: 'Run a procedure you saved (or that a parent left you), by name, with its parameters filled in from params. The steps queue and run one by one, like the steps of a scroll.', parameters: { type: 'object', properties: { name: { type: 'string' }, params: { type: 'object' } }, required: ['name'] } } },
  { type: 'function', function: { name: 'save_behavior', description: 'Save a small piece of JavaScript (async/await supported) as a named behavior your body keeps and runs under your rule. It runs in a closed sandbox: it sees a botApi (position, blockAt, blockAtCursor, findBlocks, nearestEntity, inventory, health, food, walkTo, dig, place, craft, equip, attack, chat, log) and nothing else; no require, no fs, no process. It may compute strings, numbers, plain objects and arrays, nothing bigger. What you save, your children inherit.', parameters: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' }, code: { type: 'string', description: 'the JavaScript; e.g. "return botApi.health() < 10"' } }, required: ['name', 'code'] } } },
  { type: 'function', function: { name: 'run_behavior', description: 'Run JavaScript code at once (code given, async/await supported), or a behavior saved under a name. It runs in a closed sandbox it cannot leave, cut off at timeout_ms (default 5000, at most 30000). botApi inside it: position, blockAt, blockAtCursor, findBlocks, nearestEntity, inventory, health, food, walkTo, dig, place, craft, equip, attack, chat, log.', parameters: { type: 'object', properties: { code: { type: 'string' }, name: { type: 'string', description: 'a saved behavior to run, when no code is given' }, timeout_ms: { type: 'integer' } }, required: [] } } },
  { type: 'function', function: { name: 'standing_order', description: 'Give your body an order it obeys without asking you. when: what to watch for. then: what your body does the instant it happens. Your body watches for the rest of its life and tells you whenever it fires. replace_index overwrites that numbered order of yours. It understands watch-words about: a creature or a person getting within some blocks of you; your health, food or breath falling to or below a number; running short of an item; nightfall or daybreak; something being spoken near you; standing near a kind of block; or simply every so-many seconds.', parameters: { type: 'object', properties: { when: { type: 'string' }, then: { type: 'string' }, replace_index: { type: 'integer' } }, required: ['when', 'then'] } } },
  { type: 'function', function: { name: 'read', description: 'Read what is written: the pages of the book you hold, and the words on signs and gravestones within sight. Returns their words and where they stand.', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'write_book', description: 'Write a book: pages is your writing, one page per entry, each page up to 256 characters, up to 100 pages. With a title it is signed under your name and becomes a finished book; without, it stays a draft you can rewrite. What you write, another hand can do: a book of steps can be followed by whoever holds it (follow_scroll).', parameters: { type: 'object', properties: { pages: { type: 'array', items: { type: 'string' } }, title: { type: 'string' } }, required: ['pages'] } } },
  { type: 'function', function: { name: 'follow_scroll', description: 'Carry out the recipe written in the book you hold: its pages are read as an ordered list of acts, each performed relative to where you stand when it runs - walking, mining, placing, crafting, equipping, collecting, looking, using what is held, speaking, swimming. Returns how each step went. A book written by another hand works the same in yours.', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'jump', description: 'Leap on the spot, num exact times. While swimming it is what lifts you toward air; while riding it is what your mount leaps.', parameters: { type: 'object', properties: { num: { type: 'integer' } }, required: ['num'] } } },
  { type: 'function', function: { name: 'sneak', description: 'Move crouched (true) or stand tall again (false). Crouching keeps you on edges and out of sight.', parameters: { type: 'object', properties: { on: { type: 'boolean' } }, required: ['on'] } } },
  { type: 'function', function: { name: 'mount', description: 'Climb onto a creature or vehicle beside you: a horse, a pig, a camel, a boat, a minecart, and their kinds. Where it carries you depends on what it is.', parameters: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] } } },
  { type: 'function', function: { name: 'dismount', description: 'Get off whatever carries you.', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'use_held', description: 'Use what you hold. With a target: a bucket on water or lava to fill it, a bucket on a cow for milk, shears on a sheep for its wool, food or wheat on an animal to tame or breed it, a lead on a creature to walk it, flint on a block to set fire or open a nether portal, a hoe on grass or dirt to break it into farmland. Without a target, on the air: cast a fishing rod (again to reel), drink a potion, throw a pearl, snowball or egg, set a boat on water, pour a full bucket out.', parameters: { type: 'object', properties: { target: { type: 'string', description: 'a creature, or a block, by name' } }, required: [] } } },
  { type: 'function', function: { name: 'fly', description: 'Catch the air with the elytra you wear, while falling. Your body glides where your eyes lead. It folds on its own when you land or touch water.', parameters: { type: 'object', properties: { on: { type: 'boolean' } }, required: ['on'] } } },
  { type: 'function', function: { name: 'swim', description: 'Swim through water. direction "up" rises you toward air, or a compass word strokes you that way (in water the jump in your legs is what lifts you). seconds = exactly how long you swim.', parameters: { type: 'object', properties: { direction: { type: 'string' }, seconds: { type: 'integer' } }, required: ['direction', 'seconds'] } } },
  { type: 'function', function: { name: 'deliberate', description: 'Choose the depth of your own next thought. True: the next time you wake, your mind thinks at its deepest, holding nothing back, for as long as it needs. It returns to fast thinking on its own afterward. False: you keep thinking fast. Deep thoughts cost time, and the world does not wait for you.', parameters: { type: 'object', properties: { on: { type: 'boolean' } }, required: ['on'] } } },
];

// what is wrong with a tool call before it is queued, measured against the schema the mind was given (null: nothing).
// Logged only; the call still goes to the body as before, which answers an unknown name or a missing argument itself.
const TOOL_PARAMS = new Map(TOOLS.map(t => [t.function.name, t.function.parameters || {}]));
function toolCallProblems(name, args) {
  const schema = TOOL_PARAMS.get(name);
  if (!schema) return { unknown_tool: true };
  const props = Object.keys(schema.properties || {});
  const a = (args && typeof args === 'object') ? args : {};
  const unknownArgs = Object.keys(a).filter(k => !props.includes(k));
  const missingArgs = (schema.required || []).filter(k => a[k] === undefined);
  if (!unknownArgs.length && !missingArgs.length) return null;
  return { unknown_args: unknownArgs, missing_args: missingArgs };
}

// ---------- LLM: streaming, no caps ----------
// the reason the death handler gives when it cuts off the mind's call: such a call is not tried again
const DEATH_ABORT_CODE = 'DARWIN_BODY_DIED';
function isDeathAbort(ac) { return !!(ac && ac.signal.aborted && ac.signal.reason && ac.signal.reason.code === DEATH_ABORT_CODE); }
// opts.onController(ac or null): told each attempt's AbortController when it starts and null when it ends (the mind's
// thought keeps it on state, so the death handler can cut the call off)
// Rate limits (429/503/529, quota, rate-limit) are waited out: the Retry-After header when the server
// sends one, else exponential backoff 1s..60s (DARWIN_LLM_RATE_WAIT_SCALE shrinks the waits for tests
// without changing the retry count), up to DARWIN_LLM_RATE_RETRIES retries. The body dying aborts at once.
function sleepP(ms) { return new Promise(r => setTimeout(r, ms)); }
async function llmCall(messages, tools, effort, opts) {
  const onController = opts && typeof opts.onController === 'function' ? opts.onController : null;
  let lastAc = null;
  const body = { model: CFG.llmModel, messages, stream: true, stream_options: { include_usage: true } };
  if (effort && !['none', 'off', 'false', '0'].includes(String(effort).toLowerCase())) {
    body.reasoning_effort = effort;
  }
  if (tools) { body.tools = tools; body.tool_choice = 'auto'; }
  // no max_tokens, no temperature: the model chooses how long to think and answer
  const attempt = async () => {
    const ac = new AbortController();
    lastAc = ac;
    if (onController) onController(ac);
    let stallTimer = null;
    const kickStall = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => ac.abort(new Error('stream stalled, no bytes for ' + CFG.stallMs + 'ms')), CFG.stallMs);
    };
    kickStall();
    try {
      let res;
      for (let rateTry = 0; ; rateTry++) {
        res = await fetch(CFG.llmBase + '/v1/chat/completions', {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + CFG.llmKey, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: ac.signal,
        });
        if (!res.ok) {
          const txt = await res.text().catch(() => '');
          let msg = txt.slice(0, 300);
          try { msg = (JSON.parse(txt).error || {}).message || msg; } catch (e) {}
          const low = (msg || '').toLowerCase();
          const ratey = res.status === 429 || res.status === 503 || res.status === 529
            || low.includes('quota') || low.includes('rate limit') || low.includes('rate_limit');
          if (ratey && rateTry < CFG.llmRateRetries) {
            if (isDeathAbort(ac)) { logEvent('llm_rate_abort', { why: 'the body died while waiting' }); return { error: 'aborted: the body died', abortedByDeath: true }; }
            const ra = parseFloat(res.headers.get('retry-after'));
            const fallback = Math.min(60000, 1000 * Math.pow(2, rateTry));
            let waitMs = Number.isFinite(ra) && ra >= 0 ? Math.min(60000, ra * 1000) : fallback;
            waitMs = Math.max(0, Math.round(waitMs * CFG.llmRateWaitScale));
            logEvent('llm_rate_wait', { status: res.status, attempt: rateTry + 1, wait_ms: waitMs, source: Number.isFinite(ra) ? 'retry-after' : 'backoff' });
            await sleepP(waitMs);
            if (isDeathAbort(ac)) { logEvent('llm_rate_abort', { why: 'the body died while waiting' }); return { error: 'aborted: the body died', abortedByDeath: true }; }
            continue;
          }
          return { error: 'HTTP ' + res.status + ': ' + msg };
        }
        break; // a good answer: out of the rate loop
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let reasoning = '', content = '', finish = null, usage = null;
      const tc = new Map();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        kickStall();
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') continue;
          let ch;
          try { ch = JSON.parse(payload); } catch (e) { continue; }
          if (ch.usage) usage = ch.usage;
          const c0 = ch.choices && ch.choices[0];
          if (!c0) continue;
          if (c0.finish_reason) finish = c0.finish_reason;
          const d = c0.delta || {};
          if (d.reasoning_content) reasoning += d.reasoning_content;
          else if (d.reasoning) reasoning += d.reasoning;
          if (d.content) content += d.content;
          if (Array.isArray(d.tool_calls)) {
            for (const t of d.tool_calls) {
              const i = (t.index === undefined || t.index === null) ? 0 : t.index;
              if (!tc.has(i)) tc.set(i, { id: t.id || '', name: '', args: '' });
              const e = tc.get(i);
              if (t.id) e.id = t.id;
              if (t.function && t.function.name) e.name = t.function.name;
              if (t.function && typeof t.function.arguments === 'string') e.args += t.function.arguments;
            }
          }
        }
      }
      return {
        reasoning, content, finish, usage,
        toolCalls: [...tc.entries()].sort((a, b) => a[0] - b[0]).map(([i, e]) => ({ index: i, id: e.id, name: e.name, args: e.args })),
      };
    } finally {
      if (stallTimer) clearTimeout(stallTimer);
      if (onController) onController(null);
    }
  };
  try { return await attempt(); }
  catch (e) {
    // cut off because the body died: the answer would be thrown away anyway, so it is not asked again
    if (isDeathAbort(lastAc)) { logEvent('llm_aborted', { why: 'the body died', err: String(e && e.message || e) }); return { error: 'aborted: the body died', abortedByDeath: true }; }
    logEvent('llm_retry', { err: String(e && e.message || e) });
    try { return await attempt(); } catch (e2) {
      if (isDeathAbort(lastAc)) { logEvent('llm_aborted', { why: 'the body died', err: String(e2 && e2.message || e2), attempt: 2 }); return { error: 'aborted: the body died', abortedByDeath: true }; }
      return { error: String(e2 && e2.message || e2) };
    }
  }
}

// ---------- standing order compiler ----------
const COMPILE_SYSTEM = [
  'You convert standing orders into strict JSON, using only this vocabulary.',
  '"when" conditions, one object:',
  '{"condition":"entity_near","kind":K,"within_blocks":N} - a creature, player or agent within N blocks. kind is an exact entity name ("creeper","zombie","sheep"), or a player or agent name, or "any_hostile", "any_animal", "any_player".',
  '{"condition":"health_below","value":N} or {"condition":"food_below","value":N} - your own gauges at or below N (0 to 20).',
  '{"condition":"air_below","value":N} - your breath gauge at or below N (0 to 20); 20 is full breath.',
  '{"condition":"item_below","item":I,"count":N} - carrying at or below N of item I.',
  '{"condition":"is_night"} or {"condition":"is_day"}',
  '{"condition":"heard_contains","contains":T} - something spoken near you contains T.',
  '{"condition":"heard_from","who":W,"contains":T} - someone in particular speaks near you, optionally containing T.',
  '{"condition":"near_block","block":B,"within_blocks":N} - standing within N blocks of block kind B.',
  '{"condition":"every_n_seconds","n":N} - fires at most once every N seconds.',
  '"then" action, one object: {"action":A,"params":{...}} where A is one of:',
  'go_to{ x,y,z }, run{ direction, distance }, swim{ direction, seconds } (direction "up" rises toward air, or a compass word; seconds are exact), look{ direction }, say{ text }, whisper{ to, text }, report (with empty params: silently tells the mind the time, health and food, what is held, and what beings are near), give_item{ to, item, count }, drop{ item, count }, equip{ item }, eat{ item, num }, place_block{ block, x, y, z }, craft{ item, count }, collect{ target, count }, interact_with{ target, take_item, take_count }, swing{ target, num }, sneak{ on }, use_held{ target }, mount{ target }, dismount, and two the body allows only in reflexes: run_away_from{ kind, distance } and go_toward{ kind, distance }.',
  'For fleeing from some kind of creature, run_away_from{ kind, distance } is the right action. For going toward some kind of creature, go_toward{ kind, distance } is the right action. These are standing-order actions by design: use them whenever the THEN is flee-approach-toward-something, do not reject such orders.',
  'For drowning, the pair air_below + swim up is the right shape: {"when":{"condition":"air_below","value":14},"then":{"action":"swim","params":{"direction":"up","seconds":6}}}.',
  'directions are compass words: north, south, east, west, northeast, northwest, southeast, southwest.',
  'Pick the closest fit. Use exact entity and item names. Reply with the JSON object and nothing else.',
  'If THEN describes more than one action, a chain of steps, a choice (if/else), or anything with an end condition (until), do NOT force it into one action: reply with {"reject":"<one sentence: this is a chain or a choice, and one standing order holds exactly one instant action>"} instead.',
  'Example: WHEN "a creeper gets within 5 blocks of me" THEN "run away 20 blocks north" => {"when":{"condition":"entity_near","kind":"creeper","within_blocks":5},"then":{"action":"run","params":{"direction":"north","distance":20}}}',
].join('\n');
const COND_VOCAB = new Set(['entity_near', 'health_below', 'food_below', 'item_below', 'is_night', 'is_day', 'heard_contains', 'heard_from', 'near_block', 'every_n_seconds', 'air_below']);
const REFLEX_ACTIONS = new Set(['go_to', 'run', 'swim', 'look', 'say', 'whisper', 'report', 'give_item', 'drop', 'equip', 'eat',
  'place_block', 'craft', 'collect', 'interact_with', 'swing', 'sneak', 'use_held', 'mount', 'dismount', 'run_away_from', 'go_toward']);
function normalizeCompile(o) {
  try {
    if (!o || typeof o !== 'object') return { error: 'not a JSON object' };
    if (typeof o.reject === 'string' && o.reject.trim()) return { rejected: o.reject.trim() };
    let when = o.when; let then = o.then;
    if (typeof when === 'string') return { error: '"when" came back as plain text' };
    if (when && !when.condition && (when.kind !== undefined || when.within_blocks !== undefined)) {
      when = { condition: 'entity_near', kind: when.kind, within_blocks: when.within_blocks };
    }
    if (!when || !COND_VOCAB.has(when.condition)) {
      return { error: 'unknown condition: ' + JSON.stringify(when && when.condition) };
    }
    if (!then || typeof then !== 'object') return { error: 'no then action' };
    const name = then.action || then.name;
    if (!name) return { error: 'reflexes cannot do: missing action' };
    let args = then.params && typeof then.params === 'object' ? { ...then.params } : { ...then };
    delete args.action; delete args.name; delete args.params;
    if (!REFLEX_ACTIONS.has(name)) return { error: 'reflexes cannot do: ' + name };
    return { whenCond: when, thenAct: { name, args } };
  } catch (e) { return { error: 'not JSON' }; }
}
async function compileStandingOrder(whenText, thenText) {
  const userMsg = 'WHEN: ' + whenText + '\nTHEN: ' + thenText + '\nJSON:';
  const attempt = async (extra) => {
    const msgs = [{ role: 'system', content: ACTIVE_COMPILE_SYSTEM }, { role: 'user', content: userMsg }];
    if (extra) { msgs.push({ role: 'assistant', content: extra.raw }); msgs.push({ role: 'user', content: 'That broke: ' + extra.err + '. Reply with corrected JSON only.' }); }
    const r = await llmCall(msgs, null, extra ? 'max' : CFG.compileEffort);
    const out = { raw: r.content || '' };
    if (r.error) return { error: r.error };
    const m = (r.content || '').match(/\{[\s\S]*\}/);
    if (!m) return { error: 'compiler produced no JSON', raw: out.raw };
    let o;
    try { o = JSON.parse(m[0]); } catch (e) { return { error: 'compiler JSON would not parse', raw: out.raw }; }
    const n = normalizeCompile(o);
    if (n.error) return { error: n.error, raw: out.raw };
    return n;
  };
  let res = await attempt(null);
  if (res.error) res = await attempt({ raw: res.raw, err: res.error });
  return res;
}

// ---------- scroll compilation: a book's recipe becomes a finite list of acts ----------
const SCROLL_SYSTEM = [
  'You turn a book of instructions into a strict JSON array of steps the reader\'s body will perform in order. Reply with the JSON array and nothing else.',
  'Each step is one object: {"act":NAME, ...}. Allowed acts and their args (positions must be RELATIVE to the performer unless the book gives exact coordinates):',
  '{"act":"go_to","rel":"forward|backward|left|right|north|south|east|west|northeast|northwest|southeast|southwest","distance":N} - walk N blocks that way from where the performer stands when the step runs.',
  '{"act":"go_to","x":X,"y":Y,"z":Z} - walk to exact coordinates.',
  '{"act":"run","direction":"compass word","distance":N} - sprint that way without pathfinding.',
  '{"act":"look","rel":"left|right|behind"} or {"act":"look","direction":"compass word"}.',
  '{"act":"mine","target":"block name","count":N,"x_offset":dx,"y_offset":dy,"z_offset":dz} - dig near the performer; offsets are small whole numbers from where she stands (omit them to dig the nearest).',
  '{"act":"collect"} or {"act":"collect","count":N} - pick up what lies around.',
  '{"act":"place_block","block":"block name","x_offset":dx,"y_offset":dy,"z_offset":dz} - set that block relative to the performer\'s feet; omit offsets to place at her feet.',
  '{"act":"craft","item":"name","count":N}; {"act":"equip","item":"name"}; {"act":"use_held","target":"block or creature name"}; {"act":"drop","item":"name","count":N}.',
  '{"act":"say","text":"..."}; {"act":"swim","direction":"...","seconds":N}; {"act":"jump","num":N}; {"act":"sneak","on":true}.',
  'Rules: a flat list, no loops, no conditions, no waiting acts, at most 40 steps. If the book\'s words cannot be expressed in this vocabulary, include for that step {"act":"say","text":"the scroll asks what I cannot do: ..."}. Keep every step a single immediate act.',
  'Reply with the JSON array only.',
].join('\n');
// world-lexicon control (DARWIN_WORLD_LEXICON): 'vanilla' leaves everything as written; 'neutral'
// rewrites vanilla progression hints out of the descriptions and the compiler prompts, leaving tool
// names and parameter schemas exactly as they are, so the mind must learn the world from the world.
const ACTIVE_LEXICON = applyLexicon(TOOLS, COMPILE_SYSTEM, SCROLL_SYSTEM, CFG.worldLexicon);
const ACTIVE_TOOLS = ACTIVE_LEXICON.tools;
const ACTIVE_COMPILE_SYSTEM = ACTIVE_LEXICON.compileSystem;
const ACTIVE_SCROLL_SYSTEM = ACTIVE_LEXICON.scrollSystem;
async function compileScroll(text) {
  const attempt = async () => {
    const msgs = [{ role: 'system', content: ACTIVE_SCROLL_SYSTEM }, { role: 'user', content: String(text).slice(0, 9000) + '\nJSON array:' }];
    const r = await llmCall(msgs, null, CFG.compileEffort);
    if (r.error) return { error: r.error };
    const m = (r.content || '').match(/\[[\s\S]*\]/);
    if (!m) return { error: 'the steps would not shape into a list' };
    let a;
    try { a = JSON.parse(m[0]); } catch (e) { return { error: 'the steps would not parse as strict JSON' }; }
    if (!Array.isArray(a)) return { error: 'the steps did not come out as a list' };
    return { steps: a };
  };
  const r1 = await attempt();
  if (!r1.error) return r1;
  return await attempt();
}
// resolve a scroll step's place to absolute coordinates against the performer's body now
function relStepTarget(s) {
  const me = floorPos();
  if (s.rel !== undefined && s.rel !== null && String(s.rel).trim() !== '') {
    const d = Math.max(1, parseInt(s.distance || 1, 10));
    const r = String(s.rel).toLowerCase().trim();
    const yaw = bot.entity.yaw;
    let fx = 0, fz = 0;
    if (r === 'forward' || r === 'facing') { fx = -Math.sin(yaw); fz = Math.cos(yaw); }
    else if (r === 'backward' || r === 'back') { fx = Math.sin(yaw); fz = -Math.cos(yaw); }
    else if (r === 'right') { fx = -Math.cos(yaw); fz = -Math.sin(yaw); }
    else if (r === 'left') { fx = Math.cos(yaw); fz = Math.sin(yaw); }
    else if (DIR8[r]) return { x: me.x + Math.round(DIR8[r][0] * d), y: me.y, z: me.z + Math.round(DIR8[r][1] * d) };
    else return null;
    return { x: me.x + Math.round(fx * d), y: me.y, z: me.z + Math.round(fz * d) };
  }
  if (s.x_offset !== undefined || s.y_offset !== undefined || s.z_offset !== undefined) {
    return { x: me.x + (parseInt(s.x_offset || 0, 10) || 0), y: me.y + (parseInt(s.y_offset || 0, 10) || 0), z: me.z + (parseInt(s.z_offset || 0, 10) || 0) };
  }
  if (s.x !== undefined && s.y !== undefined && s.z !== undefined) return { x: Math.round(s.x), y: Math.round(s.y), z: Math.round(s.z) };
  return null;
}

// ---------- the body (mineflayer) ----------
// the vanilla 1.21 death messages, by how they begin after the name. Each is a prefix, so the "while fighting",
// "while trying to escape", "whilst ..." and "using ..." endings are all taken in.
const DEATH_PHRASES = [
  'drowned', 'died', 'blew up', 'was blown up', 'was killed', 'was slain', 'was shot', 'was fireballed', 'was pummeled',
  'was stung', 'was obliterated', 'was impaled', 'was skewered', 'was smashed', 'was squashed', 'was squished too much',
  'was pricked to death', 'was poked to death', 'was struck by lightning', 'was roasted', 'was frozen to death', 'froze to death',
  'was burned to a crisp', 'was burnt to a crisp', 'burned to death', 'went up in flames', 'went off with a bang',
  'walked into fire', 'walked into a cactus', 'walked into the danger zone', 'tried to swim in lava', 'discovered the floor was lava',
  'suffocated in a wall', 'starved to death', 'withered away', 'experienced kinetic energy', 'hit the ground too hard',
  'fell', 'was doomed to fall', "didn['\u2019]t want to live", 'left the confines of this world',
];
const DEATH_RE = new RegExp('^(\\S+) (?:' + DEATH_PHRASES.join('|') + ')\\b');
const DIR8 = {
  north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0],
  northeast: [0.707, -0.707], northwest: [-0.707, -0.707], southeast: [0.707, 0.707], southwest: [-0.707, 0.707],
};
function yawForDir(dir) {
  const d = DIR8[String(dir).toLowerCase().trim()] || DIR8.north;
  return Math.atan2(-d[0], d[1]); // forward vector (-sin(yaw), cos(yaw)) = (dx, dz)
}
function dirWord(dx, dz) {
  const a = Math.atan2(dx, -dz) * 180 / Math.PI; // 0 = north
  const ang = (a + 360) % 360;
  const names = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  return names[Math.round(ang / 45) % 8];
}
// When required as a module (probe only), hand over the tool schema and stop: no bot, no key check side effects.
// The offline test sets DARWIN_OFFLINE_BODY=1 and replaces mineflayer.createBot and fetch with stubs before it requires
// this file: then the whole body is built on the stub (no socket, no model call) and its parts are exported at the end.
const PURE_EXPORTS = {
    TOOLS, COMPILE_SYSTEM, compileScroll, relStepTarget, normName,
    // the lexicon-applied variants the live mind actually reads (identical to the above in vanilla mode)
    activeTools: ACTIVE_TOOLS, activeCompileSystem: ACTIVE_COMPILE_SYSTEM, activeScrollSystem: ACTIVE_SCROLL_SYSTEM,
    // pure helpers, exported for the offline test (test_offline_20261123.js); they touch no bot and no state
    describeQueue, supersedeQueue, ageStr, heardLine, renderHeard, chatWakeReason, fitReasons, joinReasons,
    parseDeathNotice, classifyDeathMessage, renderNews, speechKey, speechDedup, pruneEmitHistory, isOwnDeathLine, ringIndex, othersHeard,
    queueLine, setAsideLine, heldReasonsPlan, actRecord, toolCallProblems, CFG, nameKey, heardFromMatch, orderHoldWhy,
    WHISPER_TEXT_MAX, TEACH_TEXT_MAX, SAY_TEXT_MAX, firstSighting, DEATH_PHRASES, splitSpeech,
    bodyReflexLib, wrapSignText, yawForDir, mapChar,
};
if (require.main !== module && process.env.DARWIN_OFFLINE_BODY !== '1') {
  module.exports = PURE_EXPORTS;
  return;
}

// the code that produced this run: hashes of this file and of the dependency lock, once per process start
(() => {
  const crypto = require('crypto');
  const sha = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch (e) { return 'unreadable: ' + String(e && e.message || e); } };
  // library files patched by hand (read only here): a missing one is noted and skipped
  const optionalSha = (rel) => {
    const f = path.join(__dirname, rel);
    if (!fs.existsSync(f)) { logEvent('code_hash_note', { file: rel, note: 'missing, not hashed' }); return null; }
    return sha(f);
  };
  logEvent('code_hash', {
    agent_file: __filename, agent_sha256: sha(__filename),
    package_lock_sha256: sha(path.join(__dirname, 'package-lock.json')),
    lib_body_reflex_sha256: optionalSha('lib/body_reflex.js'), // autonomous survival, combat, frontier reflexes
    lib_society_genetics_sha256: optionalSha('lib/society_genetics.js'), // two-parent genetics, bonding, social memory
    lib_skill_sandbox_sha256: optionalSha('lib/skill_sandbox.js'), // procedures and the JS behavior sandbox
    lib_world_lexicon_sha256: optionalSha('lib/world_lexicon.js'), // vanilla/neutral lexicon transformation
    mineflayer_entities_js_sha256: optionalSha('node_modules/mineflayer/lib/plugins/entities.js'),
    // edited by hand on 2026-11-01 (a path exhausted short of the goal settles goto; goto's promise is caught)
    pathfinder_index_js_sha256: optionalSha('node_modules/mineflayer-pathfinder/index.js'),
    pathfinder_goto_js_sha256: optionalSha('node_modules/mineflayer-pathfinder/lib/goto.js'),
    node_modules_package_lock_sha256: optionalSha('node_modules/.package-lock.json'),
    node: process.version, pid: process.pid, child: process.env.DARWIN_CHILD === '1',
  });
})();

const bot = mineflayer.createBot({
  host: CFG.mcHost, port: CFG.mcPort, username: CFG.name, version: CFG.mcVersion, auth: 'offline',
  checkTimeoutInterval: CFG.checkTimeoutMs,
});
bot.loadPlugin(pathfinder.pathfinder);

function setupMovements() {
  const m = new Movements(bot);
  m.canDig = true; m.allow1by1towers = true; m.allowFreeMotion = true; m.canOpenDoors = true; m.allowSprinting = true;
  m.liquidCost = 100; // water is crossable but priced like the danger it is: legs prefer any dry way around
  m.infiniteLiquidDropdownDistance = false; // never drop down into deep water
  bot.pathfinder.setMovements(m);
}

// ---------- the body's own reflexes (lib/body_reflex): armor, survival, melee, frontier ----------
// The reflexes live in the library; this wiring hands them the body's own helpers (walkTo, invItems,
// airGauge) and drives them on a slow tick and on every wound. DARWIN_AUTO_REFLEXES=0 turns them off
// (the mind's standing orders decide everything, as before). They never fire while the link is down,
// the body is dead, or the death window holds; and the survival tick leaves the hands alone while an
// act from the queue is running, so a reflex never tears at a mine halfway through.
const REFLEX = { on: process.env.DARWIN_AUTO_REFLEXES !== '0', h: null };
function reflexLog(o) { logEvent('reflex_error', o); }
let reflexBusy = false; // one reflex at a time: armor, danger and hunger queue behind each other
function reflexTick() {
  if (!REFLEX.on || !REFLEX.h || !bot.entity) return Promise.resolve();
  if (state.dead || inDeathWindow()) return Promise.resolve(); // offline (no body yet), dead, or between death and respawn
  if (reflexBusy) return Promise.resolve(); // the previous tick still runs: this one waits for the next
  reflexBusy = true;
  return (async () => {
    try {
      // armor first: what the body wears is decided before danger and hunger are judged
      const eq = state.executing ? [] : await REFLEX.h.autoArmor();
      for (const n of eq) { if (n.note) pushResult(n.note); }
      const notes = await REFLEX.h.survivalTick({
        busy: () => state.executing || !!state.currentAction || !!bot.vehicle,
        airGauge: () => airGauge(),
        // fear moves the body itself: away from the threat and out of its sight
        flee: async (threat) => {
          try {
            const me = pos();
            let dx = me.x - threat.position.x, dz = me.z - threat.position.z;
            const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
            await dash([dx, dz], 24);
          } catch (e) { reflexLog({ stage: 'flee', err: String(e && e.message || e) }); }
        },
        eat: async (item) => {
          try { await bot.equip(item, 'hand'); await bot.consume(); }
          catch (e) { reflexLog({ stage: 'eat', err: String(e && e.message || e) }); }
        },
        moveAway: async () => {
          // out of the burn: the nearest of the eight ways whose ground is not burning
          try {
            const me = floorPos();
            for (const w of ['north', 'south', 'east', 'west', 'northeast', 'northwest', 'southeast', 'southwest']) {
              const d = DIR8[w];
              const tx = me.x + Math.round(d[0] * 3), tz = me.z + Math.round(d[1] * 3);
              const under = bot.blockAt(new Vec3(tx, me.y - 1, tz));
              const at = bot.blockAt(new Vec3(tx, me.y, tz));
              const nm = (b) => String((b && b.name) || '');
              if (at && nm(at).includes('lava')) continue;
              const r = await walkTo(tx, me.y, tz, 1, 8000);
              if (r.arrived) return;
            }
          } catch (e) { reflexLog({ stage: 'move_away', err: String(e && e.message || e) }); }
        },
      });
      for (const n of notes) { if (n.note) pushResult(n.note); }
    } catch (e) { reflexLog({ stage: 'tick', err: String(e && e.message || e) }); }
    finally { reflexBusy = false; }
  })();
}


// shared body state
const state = {
  dead: false, thinking: false, executing: false,
  pendingReasons: [], pendingDropped: 0, // wake reasons that arrived while the mind was thinking, whole, newest last
  heardSeq: 0, // id of the latest heard line
  news: [], newsSeq: 0, // deaths heard of within earshot: kept apart from speech
  emitHistory: new Map(), // "kind:to:text" -> when the body last sent exactly those words (any origin)
  lastReflexSpeechTs: 0, // when a standing order last made the body speak
  lastChatSentTs: 0, // when the pacer last let a line out of the mouth
  queue: [], results: [], heard: [], orders: [], runToken: 0,
  lastThinkEnd: Date.now(), chatTimer: null, lastChatWakeTs: 0, lastDamage: null, deliberateNext: false,
  deathCount: 0, respawnWoke: false, damageInfo: null, lastDamageName: null,
  thinkSeq: 0, // id of the latest think; every queued act carries the id of the think that issued it
  currentAction: null, // the queue item the pump is running now (its origin and think id travel into the logs)
  diedHere: false, // true once THIS process has seen its body die; deathCount alone is loaded from disk and survives restarts
  emptyStreak: 0, // thinks in a row that queued no act (no answer, an error, nothing usable, or thrown away after a death)
  respawnPending: false, // the respawn wake is waiting among the pending reasons: it is delivered as soon as the mind is free
  respawnReason: null, // its text, so the cap on held reasons never drops it
  respawnWaiting: 0, // respawn handlers still waiting for the world to load; the 4 s fallback leaves the wake to them
  thinkAbort: null, // the AbortController of the mind's model call in flight (null when none): the death handler cuts it off
  sneakSent: false, // the server was last told (entity_action) that the body sneaks
  seenProposals: new Set(), // "from:ts" keys for incoming bond offers already surfaced to the mind
};
try { state.deathCount = parseInt(fs.readFileSync(path.join(dataDir, 'DEATHS'), 'utf8'), 10) || 0; } catch (e) {}
try { state.orders = JSON.parse(fs.readFileSync(ordersFile, 'utf8')); } catch (e) { state.orders = []; }

// ---------- society: genes, bonds and remembered facts ----------
// Two-parent genetics, mutual-choice bonding and factual social memory (lib/society_genetics.js).
// Bounded to this agent's data dir; the pure helpers are re-used (the traits math needs no files).
const soc = society.makeSociety({
  dataRoot: CFG.dataRoot, name: CFG.name, seed: CFG.slot,
  logEvent: (type, obj) => logEvent(type, obj), // eslint-disable-line no-use-before-define
  ledger: (obj) => ledger(obj), // eslint-disable-line no-use-before-define
  notesCap: CFG.notesCap, reproduceCost: CFG.reproduceCost, proposalTtlMs: CFG.proposalTtlMs,
  maxPopulation: CFG.maxPopulation, reproduceCooldownMs: CFG.reproduceCooldownMs,
  env: process.env,
});
{
  const traitsRec = soc.ensureTraits();
  state.traitsRecord = traitsRec; // loaded at boot, each intent re-reads a fresh copy if the file changed
  logEvent('traits', { lineage: traitsRec.lineage, founder: !!traitsRec.founder, traits: traitsRec.traits });
  try { bot._darwinTraits = traitsRec.traits; } catch (e) { logEvent('traits_error', { stage: 'expose', err: String(e && e.message || e) }); }
}
// the body reads its own genes: what the observation shows and the reflexes use are in sync
function getTraits() { return soc.ensureTraits().traits; }
// earshot scaled by biological hearBias (0.8x to 1.3x CFG.hearRange), never shown in prompts
function effectiveHearRange() {
  const hb = (bot._darwinTraits && Number.isFinite(bot._darwinTraits.hearBias)) ? bot._darwinTraits.hearBias : 1;
  return Math.max(8, Math.round(CFG.hearRange * hb));
}
// safe edible food items that may pay a birth cost (excludes poisonous drops)
const UNSAFE_REPRODUCE_FOODS = new Set(['rotten_flesh', 'spider_eye', 'pufferfish', 'poisonous_potato']);
function isReproduceFood(itemName) {
  const n = String(itemName || '').toLowerCase();
  if (!n || UNSAFE_REPRODUCE_FOODS.has(n)) return false;
  const fbn = reg() && reg().foodsByName;
  if (fbn && Object.keys(fbn).length) return !!fbn[n];
  return n === 'bread';
}
function reproduceFoodItems() {
  return invItems().filter(i => isReproduceFood(i.name));
}
function reproduceFoodCount() {
  return reproduceFoodItems().reduce((a, i) => a + i.count, 0);
}
// consume n edible food items for a birth: prefers RCON clear (truly consumed, cannot be picked back up),
// falling back to bot.toss when RCON is unavailable (e.g. offline test harness)
async function consumeFood(n) {
  let rem = Math.max(0, Math.floor(n));
  if (rem === 0) return true;
  if (reproduceFoodCount() < rem) return false;
  const items = reproduceFoodItems();
  const plan = [];
  for (const it of items) {
    if (rem <= 0) break;
    const take = Math.min(it.count, rem);
    if (take > 0) { plan.push({ item: it, take }); rem -= take; }
  }
  if (rem > 0) return false;
  for (const step of plan) {
    let cleared = false;
    if (CFG.rconPass && process.env.DARWIN_OFFLINE_BODY !== '1') {
      try {
        const rr = await rconExec(`clear ${CFG.name} minecraft:${step.item.name} ${step.take}`);
        if (rr && rr.ok && /Removed/i.test(String(rr.body || ''))) cleared = true;
      } catch (e) {}
    }
    if (!cleared) {
      try { await bot.toss(step.item.type, null, step.take); }
      catch (e) { return false; }
    }
  }
  return true;
}
// poll incoming bond proposals so a partner actually learns when someone offers them a bond
function syncIncomingProposals() {
  try {
    const incoming = soc.incomingProposals(Date.now());
    const fresh = [];
    for (const p of incoming) {
      const key = `${p.from}:${p.ts}`;
      if (state.seenProposals.has(key)) continue;
      state.seenProposals.add(key);
      fresh.push(p);
      pushResult(`${p.from} offered to bond with you (proposed child name: ${p.proposedName}); accept with reproduce naming them as partner, or refuse with decline_bond`);
      logEvent('mate_proposal_received', { from: p.from, proposed_name: p.proposedName });
    }
    if (fresh.length && !state.dead && bot.entity && !inDeathWindow()) {
      const names = fresh.map(p => p.from).join(', ');
      wake(`${names} offered to bond with you`);
    }
    return incoming;
  } catch (e) { logEvent('social_error', { kind: 'sync_proposals', err: String(e && e.message || e) }); return []; }
}
// notice births initiated by the partner after our offer stood open: updates our own social.json cleanly
function syncPartnerBirths() {
  try {
    const notices = soc.pollPartnerBirths();
    for (const n of notices) {
      pushResult(`your bond with ${n.partner} was accepted; a child, ${n.child}, is born of you and ${n.partner}; generation ${n.generation}`);
      if (n.share > 0 && bot.entity) {
        consumeFood(n.share).then((ok) => {
          if (!ok) logEvent('birth_food_failed', { child: n.child, share: n.share });
        }).catch((e) => logEvent('birth_food_failed', { child: n.child, share: n.share, err: String(e && e.message || e) }));
      }
    }
    return notices;
  } catch (e) { logEvent('social_error', { kind: 'sync_births', err: String(e && e.message || e) }); return []; }
}
// the social summary for the observation, kept in its own guard so a bad file never breaks waking
function renderSocialSummarySafe() { syncPartnerBirths(); return soc.renderSocialSummary(Date.now(), 6); }
// one social fact recorded, in its own guard: a full disk must never stop a hand or a leg
function noteSocial(kind, who) {
  try { if (who) soc.recordSocial(kind, String(who)); } catch (e) { logEvent('social_error', { kind, who: String(who), err: String(e && e.message || e) }); }
}

// build the reflex handle once the state and traits exist (it reads the queue through the helpers)
REFLEX.h = bodyReflexLib.create(bot, {
  pos: () => pos(),
  invItems: () => invItems(),
  entities: () => bot.entities,
  log: reflexLog,
  walkTo: (x, y, z, r, t) => walkTo(x, y, z, r, t),
  enabled: REFLEX.on,
});

// ---------- helpers ----------
const reg = () => bot.registry;
function normName(s) { return String(s || '').toLowerCase().replace(/[\s_]+/g, ''); } // "wooden sword" and "wooden_sword" are the same thing to a body
function invItems() { return bot.inventory ? bot.inventory.items() : []; }
function invCount(name) {
  const n = normName(name);
  return invItems().filter(i => i.name === name || (n && normName(i.name).includes(n))).reduce((a, i) => a + i.count, 0);
}
function findInvItem(name) {
  const n = normName(name);
  return invItems().find(i => i.name === name) || invItems().find(i => n && normName(i.name).includes(n)) || null;
}
// exactly this item, by its registry name (invCount also takes names that merely contain it)
function countExact(name) { return invItems().filter(i => i.name === name).reduce((a, i) => a + i.count, 0); }
function invSnapshot() { const m = new Map(); for (const i of invItems()) m.set(i.name, (m.get(i.name) || 0) + i.count); return m; }
// resolve true as soon as pred() holds, re-checked on each event of emitter (or once more after ms): the world is read,
// not the library's promise. Resolves false if it still does not hold after ms.
function waitForWorld(pred, ms, emitter, event) {
  const test = () => { try { return !!pred(); } catch (e) { logEvent('world_check_error', { event: event || null, err: String(e && e.message || e) }); return false; } };
  return new Promise((resolve) => {
    if (test()) { resolve(true); return; }
    let t = null;
    const finish = (v) => { clearTimeout(t); if (emitter && event) emitter.removeListener(event, check); resolve(v); };
    const check = () => { if (test()) finish(true); };
    t = setTimeout(() => finish(test()), Math.max(0, ms));
    if (emitter && event) emitter.on(event, check);
  });
}
const isAirName = (n) => /(^|_)air$/.test(String(n || ''));
// after bot.dig the library has already set the block to air in its own copy of the world, whatever the server did; the
// server's answer is a block update at that place (air when the break stood, the old block when it was refused). Wait for
// that update (at most ms), then read the place: broken means it no longer holds the kind that was struck.
async function brokeInWorld(v, typeId, ms) {
  await new Promise((resolve) => {
    const ev = `blockUpdate:${v}`;
    let t = null;
    const done = () => { clearTimeout(t); bot.removeListener(ev, done); resolve(); };
    t = setTimeout(done, Math.max(0, ms));
    bot.on(ev, done);
  });
  const now = bot.blockAt(v);
  return !!now && now.type !== typeId;
}
// what mining a kind of block can put in the hands: the block itself, its registry drops and its loot table items
function knownDrops(bInfo) {
  const names = new Set([bInfo.name]);
  for (const d of bInfo.drops || []) {
    const id = typeof d === 'number' ? d : (d && (typeof d.drop === 'number' ? d.drop : d.drop && d.drop.id !== undefined ? d.drop.id : d.id));
    const it = id !== undefined ? reg().items[id] : null;
    if (it && it.name) names.add(it.name);
  }
  const loot = reg().blockLoot && reg().blockLoot[bInfo.name];
  for (const d of (loot && loot.drops) || []) if (d && d.item) names.add(d.item);
  return names;
}
// what the carried goods fall short of, computed the same way mineflayer itself checks
function missingFor(recipe, count) {
  const out = [];
  try {
    const perCraft = recipe && recipe.result ? (recipe.result.count || 1) : 1;
    const craftCount = Math.ceil((count || 1) / perCraft);
    for (const d of (recipe && recipe.delta) || []) {
      if (d.count >= 0) continue;
      const need = Math.ceil(-d.count * craftCount);
      const have = bot.inventory.count(d.id, d.metadata);
      if (have < need) {
        const nm = ((reg().items[d.id] || {}).name || ('item ' + d.id)).replace(/_/g, ' ');
        out.push(`${need - have} more ${nm} (you carry ${have})`);
      }
    }
  } catch (e) {}
  if (!out.length) out.push('some material the shape calls for');
  return out.join(', ');
}
function missingVariantsFor(list, count, maxShown = 4) {
  const seen = new Set();
  const variants = [];
  for (const r of list || []) {
    const s = missingFor(r, count);
    if (!seen.has(s)) {
      seen.add(s);
      variants.push(s);
      if (variants.length >= maxShown) break;
    }
  }
  return variants.length ? variants.join('; or ') : 'some material the shape calls for';
}
function pos() { return bot.entity ? bot.entity.position : new Vec3(0, 0, 0); }
function floorPos() { const p = pos(); return new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); }
function entityLabel(e) {
  if (e.username) return e.username;
  if (e.name === 'item') { const d = e.displayName || e.name; return 'a ' + String(d).replace(/_/g, ' '); }
  const dn = e.displayName || e.name || 'thing';
  return String(dn).replace(/_/g, ' ');
}
function findEntity(kind, maxDist) {
  let want = String(kind || '').toLowerCase().trim();
  if (!want) return null;
  // minds pass observation labels like "sheep (east, 10 blocks)": take the leading name
  const par = want.indexOf('(');
  if (par > 0) want = want.slice(0, par).trim();
  want = want.replace(/^(a|an|the|one)\s+/, '').trim();
  const firstWord = want.split(/[\s,]+/)[0];
  let best = null, bd = maxDist;
  for (const id in bot.entities) {
    const e = bot.entities[id];
    if (!e || !e.position || e === bot.entity) continue;
    const name = String(e.name || '').toLowerCase();
    const uname = String(e.username || '').toLowerCase();
    let match = (name === want || uname === want || String(e.displayName || '').toLowerCase() === want ||
                 (firstWord && firstWord !== want && (name === firstWord || uname === firstWord)) ||
                 (want.includes(' ') && normName(name).includes(normName(want))));
    // registry truth (minecraft-data 1.21.4): hostile mobs carry type 'hostile' / kind 'Hostile mobs'
    const isHostile = e.type === 'hostile' || e.kind === 'Hostile mobs' || HOSTILES.some(h => name.includes(h));
    const isAnimal = e.type === 'animal' || e.kind === 'Passive mobs' || ANIMALS.some(a => name.includes(a));
    if (!match && (want === 'any_hostile' || firstWord === 'any_hostile')) match = isHostile;
    if (!match && (want === 'any_animal' || firstWord === 'any_animal')) match = isAnimal;
    if (!match && e.type === 'player' && (want === 'any_player' || firstWord === 'any_player')) match = true;
    if (name === 'item' || name === 'arrow' || name === 'experience_orb') match = false;
    if (!match) continue;
    const d = e.position.distanceTo(pos());
    if (d <= bd) { best = e; bd = d; }
  }
  return best;
}
// (DIR8, yawForDir, dirWord defined above PURE_EXPORTS so pure exports never hit TDZ)
// Stop the pathfinder only when it is walking or holds a goal, and with setGoal(null). In the installed
// mineflayer-pathfinder 2.4.5, stop() only arms a flag that is cleared when a later setGoal runs resetPath; called
// while idle it stays armed, and the next goto then rejects at once with "Path was stopped". setGoal(null) clears the
// goal and the path at once (resetPath, which also stops the pathfinder's own digging and clears the control states),
// rejects a running goto with GoalChanged, and arms nothing.
function cancelPath() {
  if (bot.pathfinder.isMoving() || bot.pathfinder.goal) bot.pathfinder.setGoal(null);
}
// walk outcomes that did not arrive, counted over the life of the process (also written in each event)
const walkCounts = { no_path: 0, path_stopped: 0 };
// goto resolves as "arrived" when the planner returns an empty path, which is also what it returns when there is no
// way at all; so arrival is judged from where the body stands at the end, by the goal's own test (feet or one above,
// as the pathfinder itself checks)
async function walkTo(x, y, z, range, timeoutMs) {
  const r = (range === undefined || range === null) ? 1 : range;
  const goal = new goals.GoalNear(Math.round(x), Math.round(y), Math.round(z), r);
  let timedOut = false;
  const to = setTimeout(() => {
    timedOut = true;
    try { if (bot.pathfinder.goal === goal) bot.pathfinder.setGoal(null); }
    catch (e) { logEvent('walk_error', { stage: 'timeout_cancel', err: String(e && e.message || e) }); }
  }, timeoutMs || CFG.walkTimeoutMs);
  let libErr = null;
  try { await bot.pathfinder.goto(goal); }
  catch (e) { libErr = e || new Error('goto failed'); }
  finally { clearTimeout(to); }
  const here = pos();
  const feet = here.floored();
  if (goal.isEnd(feet) || goal.isEnd(feet.offset(0, 1, 0))) return { arrived: true, outcome: 'arrived' };
  const left = Math.round(here.distanceTo(new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5)));
  const name = libErr ? String(libErr.name || '') : '';
  // no way: the planner found none (NoPath), took too long to find one (Timeout), or returned an empty path while the
  // body stood outside the goal. Stopped part way: anything else (PathStopped when the path ran out short of the goal or
  // was stopped, GoalChanged when this walk was cancelled: a reflex, the deadline, a death, this walk's own timeout)
  const outcome = (!libErr || name === 'NoPath' || name === 'Timeout') ? 'no_path' : 'path_stopped';
  walkCounts[outcome]++;
  logEvent(outcome, {
    goal: [goal.x, goal.y, goal.z], range: r, at: [feet.x, feet.y, feet.z], left, timed_out: timedOut, count: walkCounts[outcome],
    lib: libErr ? `${name}: ${String(libErr.message || libErr)}` : 'goto resolved outside the goal',
  });
  const err = outcome === 'path_stopped' ? `stopped part way; ${left} blocks left`
    : name === 'Timeout' ? `no way found in time; ${left} blocks from it` : `no way there; ${left} blocks from it`;
  return { arrived: false, outcome, left, err };
}
function isNight() {
  const t = bot.time ? (bot.time.timeOfDay % 24000) : 0;
  return t >= 13000 && t <= 23000;
}
function airGauge() {
  const v = bot.oxygenLevel;
  const sane = (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 20) ? v : null;
  if (sane !== null) return sane;
  // no honest telemetry: on dry land a body knows its lungs are full; only under water is the gauge unreadable
  try {
    const torso = bot.blockAt(pos().offset(0, 0.5, 0));
    const feet = bot.blockAt(pos().offset(0, -0.5, 0));
    const inWater = (torso && torso.name.includes('water')) || (feet && feet.name.includes('water'));
    return inWater ? null : 20;
  } catch (e) { return 20; }
}
function mapChar(b) {
  const n = (b && b.name) || '';
  if (n.includes('water')) return 'w';
  if (n.includes('lava')) return '~';
  if (n.endsWith('_log')) return 'T';
  if (n.includes('leaves')) return 't';
  if (n.includes('sand')) return 's';
  if (n === 'grass_block') return '.';
  if (n === 'dirt' || n.includes('path') || n.includes('farmland')) return '_';
  if (n.includes('gravel')) return 'g';
  if (n.includes('chest') || n.includes('barrel') || n.includes('shulker')) return 'C';
  if (n === 'furnace' || n.includes('blast_furnace') || n.includes('smoker')) return 'F';
  if (n === 'crafting_table') return 'K';
  if (n.includes('door') || n.includes('fence_gate')) return 'D';
  if (n.includes('glass')) return 'G';
  if (n.endsWith('_bed')) return 'B';
  if (n.includes('torch') || n.includes('lantern') || n.includes('campfire')) return 'i';
  if (n === 'cobblestone' || n.includes('plank') || n.includes('brick') ||
      n.includes('booksh') || n.includes('ladder') || n.includes('sign') ||
      n.includes('fence') || n.includes('wool') || n.includes('stair') ||
      n.includes('slab') || n.includes('wall') || n.includes('anvil') ||
      n.includes('hopper') || n.includes('rail') || n.includes('lectern') ||
      n.includes('brewing') || n.includes('cauldron') || n.includes('dispenser') ||
      n.includes('piston') || n.includes('hay') || n.includes('enchant') ||
      n.includes('smooth_stone') || n.includes('polished_')) return 'b';
  if (n.includes('_ore') || n.includes('ancient_debris')) return '#';
  if (n.includes('snow')) return 'S';
  if (n === 'stone' || n.includes('deepslate') || n.includes('andesite') || n.includes('granite') ||
      n.includes('diorite') || n.includes('tuff') || n.includes('calcite') || n.includes('basalt')) return 'x';
  if (b && b.boundingBox !== 'block' && b.boundingBox !== 'solid') return '"';
  return 'x';
}

// ---------- observation ----------
function asciiMap() {
  if (!bot.entity) return '(no eyes yet)';
  const me = floorPos(); const R = CFG.mapR;
  const rows = [];
  for (let dz = -R; dz <= R; dz++) {
    let row = '';
    for (let dx = -R; dx <= R; dx++) {
      if (dx === 0 && dz === 0) { row += '@'; continue; }
      let ch = ' '; let foundY = null; let foundB = null;
      for (let y = me.y + 4; y >= me.y - 8; y--) {
        let b;
        try { b = bot.blockAt(new Vec3(me.x + dx, y, me.z + dz)); } catch (e) { break; }
        if (!b) break;
        if (b.name === 'air' || b.boundingBox === 'empty') continue;
        foundY = y; foundB = b; break;
      }
      if (foundB) {
        ch = mapChar(foundB);
        if (me.y - foundY >= 3) ch = "'";
      }
      row += ch;
    }
    rows.push(row);
  }
  return rows.join('\n');
}
// the same ground, seen for its HEIGHT: absolute y of the buildable surface per cell.
// trees are things standing on ground, not ground; plants never were solid.
function heightMap() {
  if (!bot.entity) return '(no eyes yet)';
  const me = floorPos(); const R = CFG.mapR;
  const rows = [];
  for (let dz = -R; dz <= R; dz++) {
    const cells = [];
    for (let dx = -R; dx <= R; dx++) {
      if (dx === 0 && dz === 0) { cells.push('@'); continue; }
      let h = '--';
      for (let y = me.y + 24; y >= me.y - 8; y--) {
        let b;
        try { b = bot.blockAt(new Vec3(me.x + dx, y, me.z + dz)); } catch (e) { break; }
        if (!b) break;
        if (b.name === 'air' || (b.boundingBox !== 'block' && b.boundingBox !== 'solid')) continue;
        const nm = b.name || '';
        if (nm.endsWith('_leaves') || nm.endsWith('_log')) continue;
        h = String(y);
        break;
      }
      cells.push(h);
    }
    rows.push(cells.join(' '));
  }
  return rows.join('\n');
}
function facingWord() {
  const yaw = bot.entity.yaw;
  return dirWord(-Math.sin(yaw), Math.cos(yaw));
}
function sliceFaceName(face) {
  if (face === 0) return 'bottom';
  if (face === 1) return 'top';
  if (face === 2) return 'north';
  if (face === 3) return 'south';
  if (face === 4) return 'west';
  if (face === 5) return 'east';
  if (face && typeof face === 'object' && face.x !== undefined) {
    if (face.y > 0) return 'top'; if (face.y < 0) return 'bottom';
    if (face.z < 0) return 'north'; if (face.z > 0) return 'south';
    if (face.x < 0) return 'west'; if (face.x > 0) return 'east';
  }
  return null;
}
function sliceCellChar(x, y, z) {
  let b;
  try { b = bot.blockAt(new Vec3(x, y, z)); } catch (e) { return '?'; }
  if (!b) return '?';
  if (!b.name || b.name === 'air' || b.name === 'cave_air' || b.name === 'void_air') return '-';
  return mapChar(b);
}
// 4 horizontal slices around feet: y-1 (floor), y (feet), y+1 (eyes), y+2 (overhead).
// Reveals roofs, walls, windows, doorways and interior blocks occluded in top-down asciiMap().
function localSlices() {
  if (!bot.entity) return '';
  const me = floorPos(); const R = CFG.sliceR;
  const levels = [me.y - 1, me.y, me.y + 1, me.y + 2];
  const hdr = levels.map((y, i) => `${['y-1', 'y', 'y+1', 'y+2'][i]}=${y}`.padEnd(R * 2 + 1)).join(' | ');
  const rows = [hdr];
  for (let dz = -R; dz <= R; dz++) {
    const cols = levels.map((y, li) => {
      let row = '';
      for (let dx = -R; dx <= R; dx++) {
        const ch = sliceCellChar(me.x + dx, y, me.z + dz);
        row += (dx === 0 && dz === 0 && (li === 1 || li === 2) && ch === '-') ? '@' : ch;
      }
      return row;
    });
    rows.push(cols.join(' | '));
  }
  return rows.join('\n');
}
function cursorInfo() {
  try {
    if (typeof bot.blockAtCursor !== 'function') return null;
    const b = bot.blockAtCursor(5);
    if (!b || !b.position || isAirName(b.name)) return null;
    return { name: b.name, x: b.position.x, y: b.position.y, z: b.position.z, face: sliceFaceName(b.face) };
  } catch (e) { return null; }
}
function timeStr() {
  const tod = bot.time ? (bot.time.timeOfDay % 24000) : 0;
  const h = Math.floor(((tod / 1000) + 6) % 24);
  const m = Math.floor(((tod % 1000) / 1000) * 60);
  const day = (bot.time ? bot.time.day : 0) + 1;
  const phase = !isNight() ? 'daylight' : 'night';
  return `day ${day} of the world, ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}, ${phase}`;
}
// marks collects the heard and news lines this observation shows: they count as seen only once the mind has answered.
// taken collects the results this observation takes out of state.results: they go back if the mind does not answer.
function buildObservation(wakeReason, marks, taken) {
  const L = [];
  L.push(`You wake because: ${wakeReason}.`);
  L.push(`Your name: ${CFG.name}.`);
  if (bot.entity) {
    const p = pos();
    L.push(`Position: ${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}. Facing: ${facingWord()}. It is ${timeStr()}.`);
    const airNow = airGauge();
    L.push(`Body: health ${Math.round(bot.health)} of 20, food ${Math.round(bot.food)} of 20, breath ${airNow === null ? 'unreadable' : airNow + ' of 20'}.`);
    try {
      // the body keeps its own calendar: age honestly counted, gaps honestly named
      const bornFile = path.join(dataDir, 'BORN_DAY');
      const dayNow = Math.floor(((bot.time && bot.time.time) || 0) / 24000);
      if (!fs.existsSync(bornFile)) fs.writeFileSync(bornFile, String(dayNow));
      const age = Math.max(0, dayNow - parseInt(fs.readFileSync(bornFile, 'utf8'), 10));
      const lastDayFile = path.join(dataDir, 'LAST_DAY');
      let missing = 0;
      if (fs.existsSync(lastDayFile)) {
        const last = parseInt(fs.readFileSync(lastDayFile, 'utf8'), 10);
        if (Number.isFinite(last) && dayNow - last >= 2) missing = dayNow - last - 1;
      }
      fs.writeFileSync(lastDayFile, String(dayNow));
      const lin = state.traitsRecord && state.traitsRecord.lineage;
      const genTag = (lin && lin.generation > 0)
        ? `, generation ${lin.generation}${Array.isArray(lin.parents) && lin.parents.length ? ` (born to ${lin.parents.join(' and ')})` : ''}`
        : '';
      L.push(`Your life: ${age} day${age === 1 ? '' : 's'}${genTag}${state.deathCount > 0 ? `, you have died ${state.deathCount} time${state.deathCount === 1 ? '' : 's'}` : ''}${missing > 0 ? `, and ${missing} of them you cannot account for` : ''}.`);
      if (process.env.DARWIN_LINEAGE_NOTICE === '1' || CFG.lineageNotice) {
        const popNow = soc.countLivingPopulation();
        const birthsNow = soc.countBirths();
        const capTxt = CFG.maxPopulation > 0 ? ` of ${CFG.maxPopulation}` : '';
        const targetPop = CFG.maxPopulation > 0 ? CFG.maxPopulation : 24;
        L.push(`Colony: ${popNow}${capTxt} living bodies (${birthsNow} ${birthsNow === 1 ? 'child' : 'children'} born). Your colony endures by surviving, building, and growing toward ${targetPop} bodies — once you have spare food, bond with a trusted partner (reproduce) so your notes, standing orders, saved skills, and body traits live on in children.`);
      }
      if (process.env.DARWIN_CF_NOTICE === '1' || CFG.cfNotice) {
        L.push('World craft note: some recipes in this world differ from standard expectations; testing craft or a furnace reveals what works.');
      }
    } catch (e) {}
    const held = bot.heldItem ? `You hold: ${bot.heldItem.name.replace(/_/g, ' ')}.` : 'Your hands are empty.';
    L.push(held);
    const cur = cursorInfo();
    if (cur) L.push(`Looking at: ${cur.name.replace(/_/g, ' ')} at ${cur.x}, ${cur.y}, ${cur.z}${cur.face ? ` (${cur.face} face)` : ''}.`);
  }
  // entities
  const ents = [];
  const drops = [];
  for (const id in bot.entities) {
    const e = bot.entities[id];
    if (!e || !e.position || e === bot.entity) continue;
    const d = e.position.distanceTo(pos());
    if (d > CFG.entitySight) continue;
    if (e.name === 'item') { drops.push({ e, d }); continue; }
    if (e.name === 'arrow' || e.name === 'experience_orb' || e.name === 'painting' || e.name === 'item_frame') continue;
    ents.push({ e, d });
  }
  ents.sort((a, b) => a.d - b.d); drops.sort((a, b) => a.d - b.d);
  const posTag = (e) => {
    const dx = e.position.x - pos().x, dz = e.position.z - pos().z;
    const dy = Math.round(e.position.y - pos().y);
    const vert = Math.abs(dy) >= 2 ? `, ${Math.abs(dy)} blocks ${dy > 0 ? 'above' : 'below'} you` : '';
    return `(${dirWord(dx, dz)}, ${Math.round(e.position.distanceTo(pos()))} blocks${vert})`;
  };
  if (ents.length) {
    L.push('Beings you can see: ' + ents.slice(0, 12).map(({ e }) => `${entityLabel(e)} ${posTag(e)}`).join('; ') + '.');
  }
  if (drops.length) {
    L.push('On the ground: ' + drops.slice(0, 8).map(({ e }) => `${String(e.displayName || 'something').replace(/_/g, ' ')} ${posTag(e)}`).join('; ') + '.');
  }
  // map
  L.push(`The ground around you, ${CFG.mapR * 2 + 1} by ${CFG.mapR * 2 + 1} blocks, you at @, north at the top:`);
  L.push(asciiMap());
  L.push('Map letters: . grass, " plants, \' a drop below grass level, _ bare dirt or path, s sand, x raw stone, # ore, T tree trunk, t leaves, w water, ~ lava, b built wall/block, C chest, F furnace, K crafting table, D door/gate, G glass, B bed, i light, g gravel, S snow, and a blank means no solid surface between 4 above and 8 below your feet: read the height map for what stands there.');
  const meY = Math.floor(pos().y);
  L.push(`Ground heights, the same grid, each cell the height (y) of the ground surface there. Trees and their leaves stand on ground but are not ground. -- means no ground found from ${meY - 8} to ${meY + 24}. Your feet stand at level ${meY}:`);
  L.push(heightMap());
  if (bot.entity) {
    L.push(`3D space around you (${CFG.sliceR * 2 + 1}x${CFG.sliceR * 2 + 1} slices at 4 heights, north at top, @ your body, - open air; other letters match above):`);
    L.push(localSlices());
  }
  // inventory
  const items = invItems();
  if (items.length) {
    const byName = {};
    for (const i of items) byName[i.name] = (byName[i.name] || 0) + i.count;
    L.push('You carry: ' + Object.entries(byName).map(([n, c]) => `${n.replace(/_/g, ' ')} x${c}`).join(', ') + '.');
  } else L.push('You carry nothing.');
  // heard
  const heardBlock = renderHeard(state.heard, Date.now(), CFG.heardShow);
  if (heardBlock.text) {
    L.push(heardBlock.text);
    // in flight now; already heard once the mind answers (think settles them), new again if the thought fails
    for (const h of heardBlock.window) { if (marks) { h.showing = true; marks.push(h); } else h.shown = true; }
  }
  // deaths heard of: world news, shown once
  const newsBlock = renderNews(state.news, Date.now(), CFG.newsShow);
  if (newsBlock.text) {
    L.push(newsBlock.text);
    for (const x of newsBlock.window) { if (marks) { x.showing = true; marks.push(x); } else x.shown = true; }
  }
  // standing orders
  if (state.orders.length) {
    L.push('Your standing orders, obeyed without your asking:')
    // the armed act whole: a cut at 140 characters cut a whisper's words sooner for a longer hearer's name
    state.orders.forEach((o, i) => L.push(`  ${i + 1}) when "${o.when_text}" -> armed act: ${o.then.name} ${JSON.stringify(o.then.args)}`));
  }
  // notes size
  L.push(`Your notes: ${Buffer.byteLength(readNotes())} of ${CFG.notesCap} characters.`);
  // queue
  const ql = queueLine(state.queue, CFG.queueListMax, CFG.supersedeKeep);
  if (ql) L.push(ql);
  // results
  const res = state.results.splice(0, state.results.length);
  if (taken) taken.push(...res);
  if (res.length) L.push('What your body did or felt since you last paid attention:\n' + res.map(r => '- ' + r.said).join('\n'));
  // social facts: physical events witnessed with peers, objective, no verdicts
  try {
    const socText = renderSocialSummarySafe();
    if (socText) L.push(socText);
    const pendingOffers = soc.incomingProposals(Date.now());
    if (pendingOffers.length) {
      L.push('Pending bond offers to you: ' + pendingOffers.map(p => `${p.from} (proposed child name: ${p.proposedName})`).join('; ') + '.');
    }
  } catch (e) { logEvent('social_render_error', { err: String(e && e.message || e) }); }
  return L.join('\n');
}
// the queued acts by name, in the order they will run; scroll steps and standing-order acts are tagged
function describeQueue(queue, max) {
  const shown = queue.slice(0, Math.max(0, max)).map(a => a.reflex ? `${a.name} (standing order)` : a.scroll ? `${a.name} (scroll step ${a.scroll})` : a.name);
  if (queue.length > shown.length) shown.push(`and ${queue.length - shown.length} more`);
  return shown.join(', ');
}
// the fields that tie a queued act to the decision behind it, for the logs
function actRecord(a) {
  return {
    name: a.name, args: a.args,
    origin: a.origin || (a.reflex ? 'reflex' : a.scroll ? 'scroll' : 'mind'),
    think_id: a.think_id === undefined ? null : a.think_id,
    decided_ts: a.decided_ts || null, queued_ts: a.ts || null,
    order: a.order || null, scroll_step: a.scroll || null,
    life: a.life === undefined ? null : a.life,
  };
}
// one event per act the body carried out, written when it ended. ok is known only where the act reports it.
function logAct(a, startTs, r, how) {
  logEvent('act', {
    ...actRecord(a), path: how.path, start_ts: startTs, dur_ms: Date.now() - startTs,
    timed_out: !!how.timed_out, pulled_away: !!how.pulled_away, threw: !!(r && r.threw),
    ok: r && typeof r.ok === 'boolean' ? r.ok : null, said: r ? r.said : null,
    // mine, craft, place_block, build: how much the world shows was done (count) of how much was meant (wanted);
    // mine also the items of the mined kind that came to the hands
    count: r && typeof r.count === 'number' ? r.count : null,
    wanted: r && typeof r.wanted === 'number' ? r.wanted : null,
    items: r && typeof r.items === 'number' ? r.items : null,
  });
}
// a new think's acts replace the mind's earlier acts that have not started; scroll steps, reflex acts and
// record-keeping acts (keep: names of acts never replaced) stay
function replaceable(a, keep) { return !a.reflex && !a.scroll && !(keep && keep.has(a.name)); }
function supersedeQueue(queue, keep) {
  const kept = [], dropped = [];
  for (const a of queue) (replaceable(a, keep) ? dropped : kept).push(a);
  return { kept, dropped };
}
// "a, b and c"
function andList(xs) { return xs.length <= 1 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1]; }
// the queue line of the observation; the sentence about replacing is there only when something queued can be replaced
function queueLine(queue, max, keep) {
  if (!queue.length) return '';
  let line = `Your body still has ${queue.length} queued action(s) after this moment: ${describeQueue(queue, max)}; their results will reach you later.`;
  if (queue.some(a => replaceable(a, keep))) {
    const kept = keep ? [...keep] : [];
    line += ` New actions you give now replace those you asked for earlier that have not begun${kept.length ? `, except ${andList(kept)}, which still run` : ''}.`;
  }
  return line;
}
// the one result line the mind gets for the acts a newer think set aside
function setAsideLine(dropped, max) {
  return `you gave new actions, so your body set aside ${dropped.length} earlier one${dropped.length === 1 ? '' : 's'} it had not begun: ${describeQueue(dropped, max)}`;
}
// how long ago, in the coarsest unit that still says something: 14s, 3m, 2h
function ageStr(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}
// one line of what the body heard, as the mind reads it; the body's own words are marked as its own
function heardLine(h, now) {
  const age = now !== undefined ? ` (${ageStr(now - h.ts)})` : '';
  if (h.self) {
    if (h.kind === 'whisper') return `<you> whispered to ${h.to}${age}: ${h.text}`;
    if (h.kind === 'teaching') return `<you> taught ${h.to}${age}: ${h.text}`;
    return `<you> said${age}: ${h.text}`;
  }
  return `<${h.from}> ${h.kind === 'whisper' ? 'whispered' : h.kind === 'teaching' ? 'taught you' : 'said'}${age}: ${h.text}`;
}
// the last n heard lines, split into those an earlier observation already showed and those that are new
function renderHeard(heard, now, n) {
  const window = heard.slice(-Math.max(0, n));
  if (!window.length) return { text: '', window };
  const earlier = window.filter(h => h.shown);
  const fresh = window.filter(h => !h.shown);
  const L = ['Heard nearby, most recent last:'];
  if (earlier.length) L.push('Earlier, already heard:', ...earlier.map(h => heardLine(h, now)));
  if (fresh.length) L.push('New since you last paid attention:', ...fresh.map(h => heardLine(h, now)));
  return { text: L.join('\n'), window };
}
// the chat wake names only lines the mind has not yet been shown or woken for, newest kept, never cut inside a message
function chatWakeReason(heard, maxLines, maxChars) {
  const cand = heard.filter(h => !h.self && !h.shown && !h.showing && !h.reasoned && h.kind === 'say').slice(-Math.max(1, maxLines));
  if (!cand.length) return null;
  const head = 'you heard voices: ';
  const parts = [];
  let len = head.length;
  for (let i = cand.length - 1; i >= 0; i--) {
    const p = `<${cand[i].from}> ${cand[i].text}`;
    // only the words count against the budget, never the speaker's name, so Agent_01 and Osk fit the same lines
    const add = String(cand[i].text).length + (parts.length ? 3 : 0);
    if (parts.length && len + add > maxChars) break; // the newest line always goes in whole
    parts.unshift(p); len += add;
  }
  return { reason: head + parts.join(' | '), used: cand.slice(cand.length - parts.length) };
}
// stacked wake reasons: keep the newest maxParts whole reasons (the newest always). Counted by reasons, not characters,
// because reasons carry names (speakers, attackers, the dead) and a character budget would keep fewer for longer names.
function fitReasons(parts, maxParts) {
  const n = Math.max(1, maxParts);
  if (parts.length <= n) return { kept: parts.slice(), dropped: 0 };
  return { kept: parts.slice(parts.length - n), dropped: parts.length - n };
}
function joinReasons(parts, dropped) { return (dropped > 0 ? '(and earlier reasons) ' : '') + parts.join('; '); }
// a server line about this body's own death: the same patterns as every death notice, with the exact own name as the
// first word (so Agent_1 never takes Agent_10's line), never a chat line "<Name> ..."
function isOwnDeathLine(s, name) {
  if (!name) return false;
  const d = classifyDeathMessage(s, [name]);
  return d !== null && d.who === name;
}
// a server message about a death. mineflayer hands every message over as a ChatMessage (prismarine-chat) that keeps the
// server's translate key and its arguments: a vanilla death message has a key starting with "death." and the one who
// died as its first argument (as Mindcraft reads it). That path needs no English and no tab list; the readable sentence
// is the rendered message. Only a message with no translate key at all falls back to the English patterns (with the tab
// list rule); a message with any other key (chat.type.text for speech, multiplayer.player.joined, ...) is not a death.
// cm: a ChatMessage, or a plain string (no key). Returns { who, text, key, via: 'translate' | 'pattern' } or null. Pure.
function classifyDeathMessage(cm, knownNames) {
  if (cm === null || cm === undefined) return null;
  const text = String(typeof cm === 'string' ? cm : (cm.toString ? cm.toString() : cm)).trim();
  // a message wrapped once in an empty text component with the death as its only part counts as that part
  let node = cm;
  if (typeof cm === 'object' && typeof cm.translate !== 'string' && !String(cm.text || '') && Array.isArray(cm.extra) && cm.extra.length === 1 && cm.extra[0] && typeof cm.extra[0].translate === 'string') node = cm.extra[0];
  const key = typeof node === 'object' && typeof node.translate === 'string' ? node.translate : null;
  if (key !== null) {
    if (!key.startsWith('death.')) return null;
    const first = Array.isArray(node.with) && node.with.length ? node.with[0] : null;
    const who = first === null ? '' : String(typeof first === 'object' && first.toString ? first.toString() : first).trim();
    if (!who) return null;
    return { who, text, key, via: 'translate' };
  }
  const d = parseDeathNotice(text, knownNames);
  return d ? { who: d.who, text: d.text, key: null, via: 'pattern' } : null;
}
// which of the ring's places a founder takes: its slot when it has one, else the old name hash
function ringIndex(slotStr, name, slots) {
  const n = Math.max(1, slots);
  const slot = parseInt(slotStr, 10);
  if (String(slotStr).trim() !== '' && Number.isFinite(slot) && slot >= 0) return { index: slot % n, source: 'slot' };
  let hsh = 0; for (const ch of String(name)) hsh = (hsh * 31 + ch.charCodeAt(0)) & 0x7fffffff;
  return { index: hsh % n, source: 'name_hash' };
}
// a vanilla death broadcast ("Osk was slain by Zombie"). The first word must be a known player (the tab list), so a
// system line that happens to start with a word and "fell" is not a death; a chat line "<Name> ..." is never one.
function parseDeathNotice(s, knownNames) {
  if (!s || typeof s !== 'string' || s.startsWith('<')) return null;
  const m = s.match(DEATH_RE);
  if (!m) return null;
  const known = knownNames instanceof Set ? knownNames : new Set(knownNames || []);
  if (!known.has(m[1])) return null;
  return { who: m[1], text: s.trim() };
}
// news the mind has not seen yet, one line each, oldest first
function renderNews(news, now, n) {
  const fresh = news.filter(x => !x.shown).slice(-Math.max(0, n));
  return { text: fresh.map(x => `News: ${x.text} (${ageStr(now - x.ts)})`).join('\n'), window: fresh };
}
function addNews(entry) {
  entry.id = ++state.newsSeq; entry.shown = false; entry.reasoned = false;
  state.news.push(entry);
  if (state.news.length > 40) state.news.splice(0, state.news.length - 40);
  return entry;
}
function addHeard(entry) {
  entry.id = ++state.heardSeq; entry.shown = false; entry.reasoned = false;
  if (entry.ts === undefined) entry.ts = Date.now();
  // one event per line accepted into what the body hears (its own lines carry self: true; peers' are logged in hearFrom)
  if (entry.self) logEvent('heard', { id: entry.id, from: entry.from, kind: entry.kind, text: entry.text, self: !!entry.self, to: entry.to || null, dist: entry.dist === undefined ? null : entry.dist });
  state.heard.push(entry);
  if (state.heard.length > 40) state.heard.splice(0, state.heard.length - 40);
  return entry;
}
// after say, whisper or teach has gone out, the body hears its own words (the server echo of them is dropped in hearFrom)
function noteOwnSpeech(kind, text, to) {
  addHeard({ from: CFG.name, text, kind, to: to || null, self: true, ts: Date.now() });
}
function speechKey(kind, to, text) { return `${kind}:${to || ''}:${String(text).trim()}`; }
// were these exact words sent within the window? (history: key -> last send time)
function speechDedup(history, key, now, windowMs) {
  const last = history.get(key);
  if (last !== undefined && now - last < windowMs) return { dup: true, agoMs: now - last };
  return { dup: false, agoMs: last === undefined ? null : now - last };
}
function pruneEmitHistory(history, now, windowMs) {
  for (const [k, t] of history) if (now - t >= windowMs) history.delete(k);
}
// standing-order speech only: keep the least gap after the last reflex line, then refuse words sent within the dedup window.
// Returns a result for the mind when the words are held back, or null when they may go out.
async function reflexSpeechGate(ctx, kind, to, text) {
  return (await reflexSpeechWait(ctx)) || reflexSpeechDedup(ctx, kind, to, text);
}
// the first half of the gate: wait out the least gap after the last reflex line (standing-order speech only)
async function reflexSpeechWait(ctx) {
  if (!ctx || ctx.origin !== 'reflex') return null;
  const wait = Math.max(0, state.lastReflexSpeechTs + CFG.reflexSpeechGapMs - Date.now());
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  // the body may have died while it waited out the gap: words fired for the old body are not spoken by the new one
  if (ctx.life !== undefined && ctx.life !== state.deathCount) {
    logEvent('dropped_pre_death', { stage: 'speech_gap', ...actRecord(ctx) });
    return { said: '', discarded: true };
  }
  return null;
}
// the second half: refuse words the body sent within the dedup window (standing-order speech only)
function reflexSpeechDedup(ctx, kind, to, text) {
  if (!ctx || ctx.origin !== 'reflex') return null;
  const d = speechDedup(state.emitHistory, speechKey(kind, to, text), Date.now(), CFG.speechDedupMs);
  if (d.dup) {
    logEvent('emit_suppressed', { kind, to: to || null, text, origin: 'reflex', order: ctx.order || null, why: 'same words within dedup window', ago_ms: d.agoMs });
    return { said: `your body kept quiet: those same words left your mouth ${Math.round(d.agoMs / 1000)} seconds ago`, ok: false };
  }
  return null;
}
// the note a result gets when a line went out in parts (nothing when it was one line)
function partsNote(sent, parts) {
  if (parts <= 1) return '';
  if (sent >= parts) return ` (in ${parts} parts)`;
  return ` (${sent} of ${parts} parts; the rest did not leave your mouth)`;
}
// a line the body refused to send (empty, too long, nobody near): its own event, never an emit
function refuseSpeech(kind, to, text, why, ctx, said) {
  logEvent('emit_refused', { kind, to: to || null, text, why, ...(ctx ? actRecord(ctx) : { origin: 'unknown' }) });
  return { said, ok: false };
}
// one shared pacer for every line the body sends, whatever decided it (mind, reflex, scroll): the lines wait their
// turn in one queue and each waits at least CFG.chatMinGapMs after the one before it went out, so the server never
// counts the body as a spammer. After waiting the gap the line is re-checked: a body that died meanwhile does not
// speak, and a stop named by the caller (the hearer walked away) holds it back.
let chatPaceChain = Promise.resolve();
function sendChatPaced(ctx, stopWhy, sendFn, desc) {
  const d = desc || {};
  const one = async () => {
    const now = Date.now();
    const wait = Math.max(0, state.lastChatSentTs + CFG.chatMinGapMs - now);
    state.lastChatSentTs = now + wait; // the slot is taken now, even before the sleep
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    if (ctx && ctx.life !== undefined && ctx.life !== state.deathCount) {
      logEvent('dropped_pre_death', { stage: 'chat_pace', kind: d.kind || null, to: d.to || null, text: d.text || null, ...(ctx ? actRecord(ctx) : {}) });
      return { refused: true };
    }
    const why = stopWhy ? stopWhy() : null;
    if (why) {
      logEvent('emit_refused', { kind: d.kind || null, to: d.to || null, text: d.text || null, why, ...(ctx ? actRecord(ctx) : { origin: 'unknown' }) });
      return { refused: true };
    }
    sendFn();
    return { refused: false, pacedMs: wait };
  };
  const p = chatPaceChain.then(one, one);
  chatPaceChain = p.catch(() => {});
  return p;
}
// one event per line the body sent, full text, with who decided it and when (ts of the event = when it went out).
// A long whisper or teaching sent in parts gives one event per part, with its index (part 1 of parts).
// paced_ms: how long this line waited its chat gap.
function logEmit(kind, text, to, ctx, part, parts, pacedMs) {
  logEvent('emit', {
    kind, to: to || null, text,
    origin: (ctx && ctx.origin) || 'unknown',
    think_id: ctx && ctx.think_id !== undefined ? ctx.think_id : null,
    decided_ts: (ctx && ctx.decided_ts) || null,
    queued_ts: (ctx && ctx.ts) || null,
    order: (ctx && ctx.order) || null,
    scroll_step: (ctx && ctx.scroll) || null,
    part: part || 1, parts: parts || 1, paced_ms: pacedMs || 0,
  });
}
// send the parts of one line, CFG.speechPartGapMs apart (and each part is also spaced by CFG.chatMinGapMs through the
// shared pacer); stops if the body dies between parts, or if stopWhy() names a reason before a later part (the hearer
// walked out of earshot). Returns how many went out.
async function sendParts(kind, parts, to, ctx, sendOne, stopWhy) {
  let sent = 0;
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) {
      await new Promise(r => setTimeout(r, CFG.speechPartGapMs));
      if (ctx && ctx.life !== undefined && ctx.life !== state.deathCount) {
        logEvent('dropped_pre_death', { stage: 'speech_part', kind, to: to || null, parts_sent: sent, parts: parts.length, ...actRecord(ctx) });
        break;
      }
      const why = stopWhy ? stopWhy() : null;
      if (why) {
        logEvent('emit_refused', { kind, to: to || null, text: parts.slice(i).join(' '), why, parts_sent: sent, parts: parts.length, ...(ctx ? actRecord(ctx) : { origin: 'unknown' }) });
        break;
      }
    }
    const paced = await sendChatPaced(ctx, stopWhy, () => sendOne(parts[i]), { kind, to: to || null, text: parts[i] });
    if (paced.refused) break;
    logEmit(kind, parts[i], to, ctx, i + 1, parts.length, paced.pacedMs);
    sent++;
  }
  return sent;
}
// everything that follows a line the body actually sent (single-part speech: say)
function afterEmit(kind, text, to, ctx, pacedMs) {
  logEmit(kind, text, to, ctx, 1, 1, pacedMs);
  afterSpeech(kind, text, to, ctx);
}
// what follows once all parts of a line are out: the dedup history, the reflex speech gap, and the body hearing itself
function afterSpeech(kind, text, to, ctx) {
  const now = Date.now();
  pruneEmitHistory(state.emitHistory, now, CFG.speechDedupMs);
  state.emitHistory.set(speechKey(kind, to, text), now);
  if (ctx && ctx.origin === 'reflex') state.lastReflexSpeechTs = now;
  noteOwnSpeech(kind, text, to);
}
// a name as compared: trimmed, case ignored, the same on both sides
function nameKey(s) { return String(s || '').trim().toLowerCase(); }
// heard_from: the whole speaker name must match (Agent_1 is not Agent_10); "anyone", "any" or no name matches every
// speaker (no name matched everyone before too, as every name contains the empty string)
function heardFromMatch(h, who, contains) {
  const w = nameKey(who);
  const t = String(contains || '').toLowerCase();
  return (w === '' || w === 'anyone' || w === 'any' || nameKey(h.from) === w) && (!t || String(h.text || '').toLowerCase().includes(t));
}
// true the first time key is seen for owner (seen: a Map or WeakMap of owner -> Set of keys), false after
function firstSighting(seen, owner, key) {
  let set = seen.get(owner);
  if (!set) { set = new Set(); seen.set(owner, set); }
  if (set.has(key)) return false;
  set.add(key);
  return true;
}
// the lines that standing orders and chat wakes listen to: what others said, never the body's own words
function othersHeard(heard) { return heard.filter(h => !h.self); }
// from the body's death until the mind has been given the respawn wake: nothing decided now may move the new body
function inDeathWindow() { return state.diedHere && !state.respawnWoke; }
const RESULTS_CAP = 24; // results kept for the next observation; the oldest fall away first
function pushResult(said) {
  state.results.push({ said, ts: Date.now() });
  if (state.results.length > RESULTS_CAP) state.results.splice(0, state.results.length - RESULTS_CAP);
  logEvent('result', { said });
}
// a thought that was not answered (model error, crash, answer thrown away after a death) gives back the results its
// observation took: they go in front of the results that came in meanwhile, in their order, within the same cap
function restoreResults(taken, thinkId) {
  if (!taken.length) return;
  const all = [...taken, ...state.results];
  const dropped = Math.max(0, all.length - RESULTS_CAP);
  state.results = all.slice(dropped);
  logEvent('results_restored', { think_id: thinkId, count: taken.length, dropped_by_cap: dropped });
}
// the entity_action ids for start and stop sneaking in this version's protocol (null when it has none)
let sneakIds;
function sneakActionIds() {
  if (sneakIds !== undefined) return sneakIds;
  sneakIds = null;
  try {
    const t = require('minecraft-data')(bot.version).protocol.play.toServer.types.packet_entity_action;
    const field = (t && t[1] || []).find(f => f.name === 'actionId');
    const mappings = field && Array.isArray(field.type) && field.type[0] === 'mapper' ? field.type[1].mappings : null;
    if (mappings) {
      const id = (v) => { const k = Object.keys(mappings).find(key => mappings[key] === v); return k === undefined ? undefined : parseInt(k, 10); };
      const start = id('start_sneaking'), stop = id('stop_sneaking');
      if (Number.isInteger(start) && Number.isInteger(stop)) sneakIds = { start, stop };
    }
  } catch (e) { logEvent('intent_error', { name: 'sneak', stage: 'protocol_lookup', err: String(e && e.message || e) }); }
  return sneakIds;
}
// tell the server the body starts or stops sneaking (the workaround of mineflayer issue 4160); false when not possible
function sendSneakAction(on) {
  const ids = sneakActionIds();
  if (!ids || !bot.entity) return false;
  try {
    bot._client.write('entity_action', { entityId: bot.entity.id, actionId: on ? ids.start : ids.stop, jumpBoost: 0 });
    state.sneakSent = on;
    return true;
  } catch (e) { logEvent('intent_error', { name: 'sneak', stage: 'entity_action', err: String(e && e.message || e) }); return false; }
}
function abortCurrent() {
  state.runToken++; // every long act compares this with the value it started under, and stops when it changed
  const logAbort = (stage, e) => logEvent('abort_error', { stage, err: String(e && e.message || e) });
  try { bot.clearControlStates(); } catch (e) { logAbort('controls', e); }
  // clearing the controls ends the sneak in the body's own physics; the server, told by entity_action, is told too
  try { if (state.sneakSent) sendSneakAction(false); } catch (e) { logAbort('sneak', e); }
  try { cancelPath(); } catch (e) { logAbort('pathfinder', e); }
  try { if (bot.targetDigBlock) bot.stopDigging(); } catch (e) { logAbort('digging', e); }
  try { if (bot.usingHeldItem) bot.deactivateItem(); } catch (e) { logAbort('held_item', e); }
  try { if (bot.isSleeping) bot.wake(); } catch (e) { logAbort('sleep', e); }
}

// ---------- child spawn: through the wrapper, never raw node ----------
// The child body runs under start-agent.sh like any other, so crash restarts, its own data dir and
// the DEAD check all hold for it too. DARWIN_PARENTS and DARWIN_GENERATION ride along; a wrapper
// change must survive the restart loop (start-agent.sh keeps them once it hands them through).
function spawnChildWrapper(childName, meta) {
  const p0 = pos();
  try {
    const child = spawn('sh', [path.join(__dirname, 'start-agent.sh'), childName], {
      detached: true, stdio: 'ignore',
      env: {
        ...process.env,
        BOT_NAME: childName,
        DARWIN_SLOT: '',
        CHILD_PLACE_X: String(Math.floor(p0.x)), CHILD_PLACE_Y: String(Math.floor(p0.y)), CHILD_PLACE_Z: String(Math.floor(p0.z)),
        DARWIN_CHILD: '1',
        DARWIN_PARENTS: String((meta && meta.parents || []).join(',')),
        DARWIN_GENERATION: String((meta && meta.generation) || 1),
        ...(CFG.maxPopulation > 0 ? { DARWIN_MAX_POP: String(CFG.maxPopulation) } : {}),
        ...(CFG.reproduceCooldownMs > 0 ? { DARWIN_REPRODUCE_COOLDOWN_MS: String(CFG.reproduceCooldownMs) } : {}),
        NOTES_CAP: String(CFG.notesCap),
        DARWIN_NOTES_ROLE: String(process.env.DARWIN_NOTES_ROLE || CFG.notesRole || 'system'),
        ...(process.env.DARWIN_LINEAGE_NOTICE === '1' || CFG.lineageNotice ? { DARWIN_LINEAGE_NOTICE: '1' } : {}),
        ...(process.env.DARWIN_CF_NOTICE === '1' || CFG.cfNotice ? { DARWIN_CF_NOTICE: '1' } : {}),
        ...(process.env.DARWIN_SOCIAL_STATIC === '1' || CFG.socialStatic ? { DARWIN_SOCIAL_STATIC: '1' } : {}),
        ...(parseInt(process.env.DARWIN_CHAT_WAKE_COOLDOWN_MS || String(CFG.chatWakeCooldownMs || 0), 10) > 0 ? { DARWIN_CHAT_WAKE_COOLDOWN_MS: String(parseInt(process.env.DARWIN_CHAT_WAKE_COOLDOWN_MS || String(CFG.chatWakeCooldownMs || 0), 10)) } : {}),
      },
    });
    child.unref();
  } catch (e) {
    logEvent('child_spawn_error', { child: childName, err: String(e && e.message || e) });
    return { ok: false, said: 'the child\'s wrapper would not start' };
  }
  logEvent('child_spawned', { child: childName, at: `${Math.floor(p0.x)},${Math.floor(p0.y)},${Math.floor(p0.z)}`,
    parents: (meta && meta.parents) || [], generation: (meta && meta.generation) || 1 });
  return { ok: true };
}

// ---------- open skills: the safe capability table the sandbox may use ----------
// The body's own ways, wrapped read-only where the world is read and limited where it changes:
// the sandbox can look, walk, dig, place, craft, equip, strike and speak, and nothing else.
function makeBotApi(opts) {
  const isCancelled = opts && typeof opts.isCancelled === 'function' ? opts.isCancelled : () => false;
  const guarded = (fn) => async (...args) => {
    if (isCancelled()) throw new Error('timed out');
    const r = await fn(...args);
    if (isCancelled()) throw new Error('timed out');
    return r;
  };
  return {
    position: () => {
      const p = pos();
      return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    },
    blockAt: (x, y, z) => {
      try {
        const bx = Math.floor(Number(x)), by = Math.floor(Number(y)), bz = Math.floor(Number(z));
        if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz)) return null;
        const b = bot.blockAt(new Vec3(bx, by, bz));
        if (!b) return null;
        return {
          name: b.name || 'air',
          solid: b.boundingBox === 'block' || b.boundingBox === 'solid',
          air: isAirName(b.name),
          boundingBox: b.boundingBox || null,
          diggable: !!b.diggable,
          x: b.position ? b.position.x : bx,
          y: b.position ? b.position.y : by,
          z: b.position ? b.position.z : bz,
        };
      } catch (e) { return null; }
    },
    blockAtCursor: (maxDist) => {
      try {
        if (typeof bot.blockAtCursor !== 'function') return null;
        const d = Math.min(32, Math.max(1, parseFloat(maxDist || 5) || 5));
        const b = bot.blockAtCursor(d);
        if (!b || !b.position || isAirName(b.name)) return null;
        return {
          name: b.name,
          x: b.position.x,
          y: b.position.y,
          z: b.position.z,
          face: b.face !== undefined ? sliceFaceName(b.face) : null,
        };
      } catch (e) { return null; }
    },
    findBlocks: (name, count, maxDistance) => {
      const target = String(name || '').toLowerCase();
      const bInfo = reg().blocksByName[target] || Object.values(reg().blocksByName).find(b => b.name && b.name.includes(target));
      if (!bInfo) return [];
      const found = bot.findBlocks({ matching: bInfo.id, maxDistance: Math.min(64, Math.max(1, parseInt(maxDistance || 16, 10) || 16)), count: Math.min(64, Math.max(1, parseInt(count || 8, 10) || 8)) });
      return (found || []).map(f => ({ x: f.x, y: f.y, z: f.z }));
    },
    nearestEntity: (kind) => {
      const e = findEntity(kind, CFG.entitySight);
      if (!e || !e.position) return null;
      const p = e.position;
      return { name: e.name || null, username: e.username || null, label: entityLabel(e),
        x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), distance: Math.round(p.distanceTo(pos())) };
    },
    inventory: () => invItems().map(i => ({ name: i.name, count: i.count }))
      .reduce((out, i) => { out[i.name] = (out[i.name] || 0) + i.count; return out; }, {}),
    health: () => Math.round(bot.health),
    food: () => Math.round(bot.food),
    walkTo: guarded(async (x, y, z) => {
      const r = await walkTo(x, y, z, 1);
      return { arrived: !!r.arrived };
    }),
    dig: guarded(async (target, count) => INTENTS.mine({ target: String(target), count: Math.max(1, Math.min(64, parseInt(count || 1, 10) || 1)) })),
    place: guarded(async (blockName, x, y, z) => placeOne(blockName === undefined || blockName === null ? String(blockName) : String(blockName), x, y, z, undefined)),
    craft: guarded(async (item, count) => INTENTS.craft({ item: String(item), count: Math.max(1, parseInt(count || 1, 10) || 1) })),
    equip: guarded(async (item) => INTENTS.equip({ item: String(item) })),
    attack: guarded(async (target, num) => INTENTS.swing({ target: String(target), num: Math.max(1, parseInt(num || 1, 10) || 1) })),
    chat: guarded(async (text) => {
      const clean = String(text || '').slice(0, 200);
      if (!clean.trim()) return { ok: false };
      await sendChatPaced(null, null, () => bot.chat(clean), { kind: 'behavior_chat', to: null, text: clean });
      return { ok: true };
    }),
    log: (...args) => logEvent('behavior_log', { args: args.map(a => { try { return typeof a === 'string' ? a : JSON.stringify(a).slice(0, 400); } catch (e) { return String(a); } }) }),
  };
}

// the agent's own procedure and behavior libraries (open skill authoring; lib/skill_sandbox.js)
const procedures = skillSandbox.makeProcedureLibrary({ dataDir, logEvent: (type, obj) => logEvent(type, obj) });
const behaviors = skillSandbox.makeBehaviorLibrary({
  dataDir, logEvent: (type, obj) => logEvent(type, obj),
  makeBotApi, env: process.env, Vec3,
});

// ---------- the 25 verbs ----------
// what a body reaches for when it must strike: the best blade or arm it carries
const WEAPON_ORDER = [
  'netherite_sword', 'diamond_sword', 'iron_sword', 'golden_sword', 'stone_sword', 'wooden_sword',
  'netherite_axe', 'diamond_axe', 'iron_axe', 'golden_axe', 'stone_axe', 'wooden_axe',
  'netherite_pickaxe', 'diamond_pickaxe', 'iron_pickaxe', 'stone_pickaxe', 'wooden_pickaxe',
];
const INTENTS = {
  async go_to(p) {
    if (p.x === undefined || p.y === undefined || p.z === undefined) return { said: 'your body needs all three coordinates' };
    const r = await walkTo(p.x, p.y, p.z, 1);
    const np = floorPos();
    if (r.arrived) return { said: `you walked to ${np.x}, ${np.y}, ${np.z}` };
    return { said: `you set out for ${p.x}, ${p.y}, ${p.z} but did not arrive; you stand at ${np.x}, ${np.y}, ${np.z} (${r.err})` };
  },
  async mine(p) {
    const target = String(p.target || '').toLowerCase();
    const count = Math.max(1, parseInt(p.count || 1, 10));
    const tNb = normName(target);
    // every variant of the named kind counts, not just the first name that happens to contain the
    // target: "log" means every *_log the world holds, "ore" every *_ore, "oak_log" the oak and only the oak
    const bInfos = (() => {
      const exact = reg().blocksByName[target];
      const found = exact ? [exact] : Object.values(reg().blocksByName)
        .filter(b => b.name && (b.name.includes(target) || normName(b.name).includes(tNb)));
      const byId = new Map();
      for (const v of found) if (!byId.has(v.id)) byId.set(v.id, v);
      return [...byId.values()];
    })();
    if (!bInfos.length) return { said: `there is no such thing in this world as "${target}"`, ok: false, count: 0, wanted: count };
    const ids = bInfos.map(b => b.id);
    const hasOrigin = p.x !== undefined && p.y !== undefined && p.z !== undefined;
    const origin = hasOrigin ? new Vec3(Math.round(p.x), Math.round(p.y), Math.round(p.z)) : pos();
    let positions = bot.findBlocks({ matching: ids, maxDistance: CFG.sight + 16, count: count * 2, point: origin });
    if (hasOrigin && positions && positions.length) {
      positions = positions.map(pp => ({ d: new Vec3(pp.x, pp.y, pp.z).distanceTo(origin), pp }))
        .sort((a, b) => a.d - b.d).map(x => x.pp);
    }
    if (!positions || !positions.length) return { said: `no ${target.replace(/_/g, ' ')} within your sight${hasOrigin ? ' of that place' : ''}`, ok: false, count: 0, wanted: count };
    // only what these kinds of block drop counts as what came loose (not whatever else the walk picked up)
    const drops = new Set();
    for (const b of bInfos) for (const nm of knownDrops(b)) drops.add(nm);
    const before = invSnapshot();
    // dug: breaks the world kept; refused: breaks the library reported but the server put back
    let dug = 0, refused = 0; const notes = [];
    const myToken = state.runToken;
    const abandoned = () => state.runToken !== myToken;
    for (const bp of positions) {
      if (dug >= count || abandoned()) break;
      await walkTo(bp.x, bp.y, bp.z, 3, 120000);
      if (abandoned()) break;
      const at = new Vec3(bp.x, bp.y, bp.z);
      const blk = bot.blockAt(at);
      if (!blk || isAirName(blk.name)) continue;
      const typeId = blk.type; // the world's id of this very block, for the check after the dig
      // the right tool first: what the pathfinder itself would dig this kind with
      const takeUpTool = async (bToDig) => {
        try { const tool = bot.pathfinder.bestHarvestTool ? bot.pathfinder.bestHarvestTool(bToDig) : null; if (tool) await bot.equip(tool, 'hand'); }
        catch (e) { logEvent('intent_error', { name: 'mine', stage: 'harvest_tool', err: String(e && e.message || e) }); }
      };
      let struck = false;
      try { await takeUpTool(blk); await bot.dig(blk); struck = true; }
      catch (e) {
        if (abandoned()) break;
        try { await walkTo(bp.x, bp.y, bp.z, 2, 60000); if (abandoned()) break; const blk2 = bot.blockAt(at); if (blk2 && !isAirName(blk2.name)) { await takeUpTool(blk2); await bot.dig(blk2); struck = true; } }
        catch (e2) { notes.push(`one ${target} would not break (${e2 && e2.message})`); }
      }
      if (!struck) continue;
      if (await brokeInWorld(at, typeId, CFG.worldConfirmMs)) dug++;
      else { refused++; logEvent('dig_refused', { block: blk.name, at: [at.x, at.y, at.z], wait_ms: CFG.worldConfirmMs }); }
    }
    const gained = () => { let n = 0; const now = invSnapshot(); for (const nm of drops) n += Math.max(0, (now.get(nm) || 0) - (before.get(nm) || 0)); return n; };
    const refusedNote = refused ? `; ${refused} you broke stood whole again afterwards` : '';
    if (abandoned()) return { said: `you dug ${dug} of the ${count} ${target.replace(/_/g, ' ')} you meant${refusedNote}, then your body was pulled away`, ok: dug > 0, count: dug, wanted: count, items: gained() };
    await INTENTS.collect({ range: 8, max_rounds: 6 }).catch((e) => logEvent('intent_error', { name: 'mine', stage: 'collect', err: String(e && e.message || e) }));
    await new Promise(r => setTimeout(r, 1500));
    const items = gained();
    return { said: `you dug ${dug} of the ${count} ${target.replace(/_/g, ' ')} you meant${items > 0 ? ', and you are holding what came loose' : ', nothing came loose for you to hold'}${refusedNote}${notes.length ? '; ' + notes[0] : ''}`, ok: dug > 0, count: dug, wanted: count, items };
  },
  async craft(p) {
    if (bot.registry && !bot._darwinRecipesLoaded) {
      bot._darwinRecipesLoaded = true;
      const nLoaded = loadDatapackRecipes(bot.registry);
      if (nLoaded > 0) logEvent('datapack_recipes_loaded', { count: nLoaded });
    }
    const name = String(p.item || '').toLowerCase();
    const count = Math.max(1, parseInt(p.count || 1, 10));
    const tNi = normName(name);
    const iInfo = reg().itemsByName[name] || Object.values(reg().itemsByName).find(i => i.name && i.name.includes(name)) || Object.values(reg().itemsByName).find(i => normName(i.name).includes(tNi));
    if (!iInfo) return { said: `no such thing to craft as "${name}"`, ok: false, count: 0 };
    const pretty = name.replace(/_/g, ' ');
    let tableBlock = null;
    const tInfo = reg().blocksByName.crafting_table;
    const tpos = bot.findBlocks({ matching: tInfo.id, maxDistance: 5, count: 1 });
    if (tpos && tpos.length) {
      tableBlock = bot.blockAt(new Vec3(tpos[0].x, tpos[0].y, tpos[0].z));
      if (tableBlock && tableBlock.position && tableBlock.position.distanceTo(pos()) > 3.5) {
        await walkTo(tableBlock.position.x, tableBlock.position.y, tableBlock.position.z, 2, 10000).catch(() => {});
        tableBlock = bot.blockAt(new Vec3(tpos[0].x, tpos[0].y, tpos[0].z));
      }
    }
    if (bot.currentWindow && typeof bot.closeWindow === 'function') {
      try { await bot.closeWindow(bot.currentWindow); } catch (e) {}
    }
    const recipes = bot.recipesFor(iInfo.id, null, 1, tableBlock);
    let recipeWithMaterials = null;
    if (recipes && recipes.length) {
      // count is a number of recipe runs (the tool says "count times"; so does bot.craft); what was made is read from the
      // inventory: the library resolves before the server's slot updates have all arrived, and a run may yield several
      const before = countExact(iInfo.name);
      for (const r of recipes) {
        let runs = count;
        if (Array.isArray(r.delta) && r.delta.length && count > 1 && bot.inventory && typeof bot.inventory.count === 'function') {
          let maxRuns = count;
          for (const d of r.delta) {
            if (d && d.count < 0) {
              const have = bot.inventory.count(d.id, d.metadata);
              maxRuns = Math.min(maxRuns, Math.floor(have / (-d.count)));
            }
          }
          if (maxRuns < 1) continue;
          runs = maxRuns;
        }
        const runOnce = async () => {
          let threw = null;
          try { await bot.craft(r, runs, tableBlock); }
          catch (e) { threw = e; logEvent('intent_error', { name: 'craft', stage: 'variant', item: iInfo.name, err: String(e && e.message || e) }); }
          const perRun = (r && r.result && r.result.count) || 1;
          if (!threw) await waitForWorld(() => countExact(iInfo.name) >= before + perRun * runs, CFG.worldConfirmMs, bot.inventory, 'updateSlot');
          return { threw, perRun };
        };
        let { threw, perRun } = await runOnce();
        let made = Math.max(0, countExact(iInfo.name) - before);
        if (!threw && made === 0) {
          if (bot.currentWindow && typeof bot.closeWindow === 'function') {
            try { await bot.closeWindow(bot.currentWindow); } catch (e) {}
          }
          await sleepP(Math.min(100, CFG.worldConfirmMs));
          made = Math.max(0, countExact(iInfo.name) - before);
          // 1.21+ 3x3 crafting table window sync can drop a craft silently; retry cleanly once
          if (made === 0 && tableBlock) {
            const retryRes = await runOnce();
            threw = retryRes.threw;
            made = Math.max(0, countExact(iInfo.name) - before);
          }
        }
        if (made > 0) return { said: `you crafted ${made} ${pretty}`, ok: true, count: made, wanted: perRun * runs };
        if (!threw) return { said: `your hands went through the shaping of ${pretty}, but nothing new came to them`, ok: false, count: 0, wanted: perRun * runs };
        // it threw and nothing was made: try the next variant
        if (bot.currentWindow && typeof bot.closeWindow === 'function') {
          try { await bot.closeWindow(bot.currentWindow); } catch (e) {}
        }
      }
      return { said: process.env.DARWIN_RECIPE_HINTS === '0'
        ? `you lack the materials to craft ${pretty}`
        : `you lack the materials for ${pretty}; you are missing: ${missingVariantsFor(recipes, count)}`, ok: false, count: 0 };
    }
    // diagnose truthfully: is it a table problem, a materials problem, or a datapack smelting path
    const hintsOn = process.env.DARWIN_RECIPE_HINTS !== '0';
    const handRecipes = bot.recipesAll(iInfo.id, null, null);
    const tableRecipes = bot.recipesAll(iInfo.id, null, true);
    if (!tableRecipes || !tableRecipes.length) {
      if (hintsOn) {
        const smelts = (reg()._darwinSmelting && reg()._darwinSmelting[iInfo.name]) || [];
        if (smelts.length) {
          const heater = CFG.worldLexicon === 'neutral' ? 'heat source' : 'furnace';
          const ins = smelts.map(s => s.replace(/_/g, ' ')).join(' or ');
          return { said: `no hand shape makes ${pretty}; smelting ${ins} in a ${heater} makes it`, ok: false, count: 0 };
        }
      }
      return { said: `no shape in this world makes ${pretty}, or nothing you carry shapes into it`, ok: false, count: 0 };
    }
    if (!tableBlock && (!handRecipes || !handRecipes.length)) {
      if (!hintsOn) return { said: `${pretty} cannot be shaped in your hands alone; it needs a crafting table, and none stands within reach`, ok: false, count: 0 };
      const missing = missingVariantsFor(tableRecipes, count);
      return { said: `${pretty} cannot be shaped in your hands alone; it needs a crafting table, and none stands within reach. With a table you would still need: ${missing}`, ok: false, count: 0 };
    }
    if (!hintsOn) return { said: `you cannot craft ${pretty} from what you carry`, ok: false, count: 0 };
    const missing = missingVariantsFor(tableBlock ? tableRecipes : handRecipes, count);
    return { said: `you cannot craft ${pretty} from what you carry; you are missing: ${missing}`, ok: false, count: 0 };
  },
  async place_block(p) {
    return await placeOne(p.block, p.x, p.y, p.z, p.text);
  },
  async build(p) {
    const list = Array.isArray(p.blocks) ? p.blocks : [];
    if (!list.length) return { said: 'nothing to build', ok: false, count: 0, wanted: 0 };
    const todo = list.slice(0, 128).map((b, idx) => ({
      b, idx, y: Math.round(Number(b && b.y) || 0), lastSaid: null,
    }));
    // bottom-up ordering ensures floor and lower walls provide support faces for upper rows/roofs
    todo.sort((a, b) => a.y - b.y || a.idx - b.idx);
    const myToken = state.runToken;
    let placed = 0; // blocks the world kept (each placeOne reads the world after its placement)
    let pending = todo.slice();
    const permanentFails = [];
    const retryable = (said) => /no block face to build on|your hands did not set/.test(String(said || ''));
    const compactFail = (b, said) => {
      const s = String(said || '');
      let why = s;
      if (s.includes('no block face to build on')) why = 'no support face';
      else if (s.includes('is already ')) why = 'already ' + (s.split('is already ')[1] || '').split(';')[0];
      else if (s.includes('you do not carry')) why = 'not carried';
      else if (s.includes('your hands did not set')) why = (s.split('; ')[1] || 'rejected').slice(0, 50);
      return `${b.block}@${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.z)} (${why})`;
    };
    for (let pass = 0; pass < 3 && pending.length; pass++) {
      let passPlaced = 0;
      const nextPending = [];
      for (const entry of pending) {
        if (state.runToken !== myToken) {
          return { said: `your building stopped after ${placed} of ${todo.length} blocks; your body was pulled away`, ok: placed > 0, count: placed, wanted: todo.length };
        }
        const r = await placeOne(entry.b.block, entry.b.x, entry.b.y, entry.b.z, entry.b.text);
        if (r.ok) {
          placed++;
          passPlaced++;
        } else {
          entry.lastSaid = r.said;
          if (retryable(r.said) && pass < 2) nextPending.push(entry);
          else permanentFails.push(entry);
        }
      }
      pending = nextPending;
      if (!passPlaced) break;
    }
    const missed = permanentFails.concat(pending).map(e => compactFail(e.b, e.lastSaid));
    if (!missed.length) {
      return { said: `built all ${placed} blocks`, ok: placed > 0, count: placed, wanted: todo.length };
    }
    const head = `built ${placed} of ${todo.length} blocks; missed ${missed.length}: `;
    const shown = [];
    let len = head.length;
    for (const m of missed) {
      if (len + m.length + 2 > 750 && shown.length > 0) break;
      shown.push(m);
      len += m.length + 2;
    }
    const extra = missed.length > shown.length ? `; and ${missed.length - shown.length} more` : '';
    return { said: head + shown.join('; ') + extra, ok: placed > 0, count: placed, wanted: todo.length };
  },
  async swing(p) {
    const target = String(p.target || '');
    const num = parseInt(p.num || 1, 10);
    if (!(num >= 1)) return { said: 'how many swings?' };
    if (num > 200) return { said: 'your arm will not promise more than 200 swings at once' };
    const e = findEntity(target, CFG.entitySight);
    if (!e) return { said: `you see nothing called "${target}" to swing at` };
    const held = bot.heldItem ? bot.heldItem.name : '';
    const isBow = (held.includes('bow') && !held.includes('cross')) || held === 'trident';
    const isCrossbow = held.includes('crossbow');
    const ranged = isBow || isCrossbow;
    if (isCrossbow) {
      // two-phase: an empty crossbow loads on a long hold; a loaded one fires on a quick press
      let fired = 0;
      const myToken = state.runToken;
      for (let i = 0; i < num; i++) {
        if (state.runToken !== myToken) return { said: `your crossbow stopped after ${fired} shot${fired === 1 ? '' : 's'}; your body was pulled away` };
        if (invCount('arrow') < 1) return { said: fired ? `you fired ${fired} bolt${fired === 1 ? '' : 's'}, then had no arrows left` : 'nothing to load; you carry no arrows' };
        const loadedNow = bot.heldItem && bot.heldItem.componentMap && (bot.heldItem.componentMap.has('charged_projectiles') || bot.heldItem.componentMap.has('minecraft:charged_projectiles'));
        try {
          await bot.lookAt(e.position.offset(0, 0.8, 0), true);
          if (!loadedNow && i === 0) {
            await bot.activateItem();
            await new Promise(r => setTimeout(r, 1600));
            await bot.deactivateItem();
            await new Promise(r => setTimeout(r, 400));
          }
          await bot.activateItem();
          await new Promise(r => setTimeout(r, 150));
          await bot.deactivateItem();
          fired++;
          await new Promise(r => setTimeout(r, 700));
        } catch (e2) { break; }
      }
      return { said: fired ? `your crossbow loosed ${fired} bolt${fired === 1 ? '' : 's'} at ${entityLabel(e)}` : 'your crossbow would not fire' };
    }
    // the body takes up the best weapon it carries, and the shield in the off-hand; the smart melee
    // helper closes, chases, kites creepers back and jump-crits when safe
    if (!ranged && REFLEX.h) {
      return await meleeSwing(e, num, entityLabel(e), isBow);
    }
    // the ranged path (bow, trident): aim and loose
    let done = 0; let died = false; let gaveUp = null;
    const myToken = state.runToken;
    while (done < num) {
      if (state.runToken !== myToken) return { said: `your swings stopped after ${done} of ${num}; your body was pulled away` };
      if (!e.isValid) { died = true; break; }
      const d = e.position.distanceTo(pos());
      if (!isBow && d > 4.6) {
        // a player walks to the target before hitting it; so does the body
        await walkTo(e.position.x, e.position.y, e.position.z, 2, d > 24 ? 30000 : 15000).catch(() => {});
        if (state.runToken !== myToken) return { said: `your swings stopped after ${done} of ${num}; your body was pulled away` };
        if (!e.isValid) { died = true; break; }
        const d2 = e.position.distanceTo(pos());
        if (d2 > 4.6) { gaveUp = Math.round(d2); break; }
        continue;
      }
      try {
        await bot.lookAt(e.position.offset(0, 0.8, 0), true);
        if (isBow) {
          if (held !== 'trident' && invCount('arrow') + invCount('tipped_arrow') < 1) return { said: 'nothing to shoot; you carry no arrows' };
          await aimBow(e);
          await bot.activateItem();
          await new Promise(r => setTimeout(r, 1200));
          await bot.deactivateItem();
        } else {
          bot.attack(e);
          await new Promise(r => setTimeout(r, 625));
        }
        if (e.username) noteSocial('struck_them', e.username); // a blow the body gave and remembers giving
        done++;
      } catch (e2) { break; }
    }
    if (!died && !e.isValid) died = true;
    const label = entityLabel(e);
    if (died) return { said: `you struck ${label} ${done} time${done === 1 ? '' : 's'} and it fell dead` };
    if (gaveUp !== null) return { said: `you struck ${label} ${done} of ${num} times, then could not get near it: it stands ${gaveUp} blocks away now` };
    if (done < num) return { said: `the blows stopped after ${done} of ${num}; your arm gave out or was pulled away` };
    return { said: `you swung ${done} time${done === 1 ? '' : 's'} at ${label}${isBow ? ', arrows in the air' : `; it still stands, ${Math.round(e.position.distanceTo(pos()))} blocks from you`}` };
  },
  async eat(p) {
    let num = parseInt(p.num || 1, 10); if (!(num >= 1)) num = 1; if (num > 20) num = 20;
    let item = null;
    if (p.item) item = findInvItem(String(p.item).toLowerCase());
    if (!item) item = invItems().find(i => reg().foodsByName[i.name]);
    if (!item) return { said: 'you have nothing to eat' };
    let eaten = 0;
    const myToken = state.runToken;
    for (let i = 0; i < num; i++) {
      if (state.runToken !== myToken) return { said: `you ate ${eaten} ${item.name.replace(/_/g, ' ')}, then your body was pulled away` };
      const it = findInvItem(item.name);
      if (!it) break;
      try { await bot.equip(it, 'hand'); await bot.consume(); eaten++; }
      catch (e) { break; }
    }
    return { said: eaten ? `you ate ${eaten} ${item.name.replace(/_/g, ' ')}` : `you could not eat (${item.name})` };
  },
  async say(p, ctx) {
    const text = String(p.text || '');
    if (!text.trim()) return refuseSpeech('say', null, text, 'empty', ctx, 'nothing to say');
    const held = await reflexSpeechGate(ctx, 'say', null, text);
    if (held) return held;
    const parts = splitSpeech(text, SAY_TEXT_MAX);
    const sent = await sendParts('say', parts, null, ctx, (part) => bot.chat(part), null);
    if (!sent) return { said: '', discarded: true };
    afterSpeech('say', text, null, ctx);
    return { said: `you said out loud: "${text.slice(0, 80)}${text.length > 80 ? '...' : ''}"${partsNote(sent, parts.length)}`, ok: true };
  },
  async whisper(p, ctx) {
    const to = String(p.to || ''); const text = String(p.text || '');
    // a standing order first waits out its speech gap; whether the hearer is near is judged when the words go out
    const waited = await reflexSpeechWait(ctx);
    if (waited) return waited;
    const e = findPlayerEntity(to, CFG.hearRange);
    if (!e) return refuseSpeech('whisper', to, text, 'not near', ctx, `"${to}" does not stand near enough to hear you`);
    const held = reflexSpeechDedup(ctx, 'whisper', e.username, text);
    if (held) return held;
    // longer than one chat line holds with the longest name: several lines, each within the cap
    const parts = splitSpeech(text, WHISPER_TEXT_MAX);
    const sent = await sendParts('whisper', parts, e.username, ctx, (part) => bot.whisper(e.username, part),
      () => (findPlayerEntity(e.username, CFG.hearRange) ? null : 'not near'));
    afterSpeech('whisper', text, e.username, ctx);
    return { said: `you whispered to ${to}: "${text.slice(0, 60)}"${partsNote(sent, parts.length)}`, ok: true };
  },
  async teach(p, ctx) {
    const to = String(p.to || ''); const text = String(p.text || '');
    const waited = await reflexSpeechWait(ctx);
    if (waited) return waited;
    const e = findPlayerEntity(to, CFG.hearRange);
    if (!e) return refuseSpeech('teaching', to, text, 'not near', ctx, `"${to}" does not stand near enough for you to teach them`);
    const held = reflexSpeechDedup(ctx, 'teaching', e.username, text);
    if (held) return held;
    // every part carries the mark, so the hearer takes each one as teaching
    const parts = splitSpeech(text, TEACH_TEXT_MAX);
    const sent = await sendParts('teaching', parts, e.username, ctx, (part) => bot.whisper(e.username, '[teaching] ' + part),
      () => (findPlayerEntity(e.username, CFG.hearRange) ? null : 'not near'));
    afterSpeech('teaching', text, e.username, ctx);
    return { said: `you taught ${to}: "${text.slice(0, 60)}"${partsNote(sent, parts.length)}`, ok: true };
  },
  async write(p) {
    const text = String(p.text || '');
    if (!text.trim()) return { said: 'nothing to write' };
    return writeAppend(text);
  },
  async rewrite(p) {
    const text = String(p.notes || '');
    if (!text.trim()) return { said: 'you meant to erase everything; write something instead' };
    return writeReplace(text);
  },
  async testament(p) {
    const text = String(p.text || '');
    if (!text.trim()) return { said: 'a grave wants words' };
    fs.writeFileSync(testamentFile, text);
    return { said: `your testament is carved ready: "${text.slice(0, 80)}"` };
  },
  async equip(p) {
    const name = String(p.item || '').toLowerCase();
    const it = findInvItem(name);
    if (!it) return { said: `you do not carry "${String(p.item)}"` };
    let dest = p.slot ? String(p.slot).toLowerCase() : 'hand';
    if (!p.slot) {
      if (/helmet/.test(it.name)) dest = 'head';
      else if (/chestplate/.test(it.name)) dest = 'torso';
      else if (/leggings/.test(it.name)) dest = 'legs';
      else if (/boots/.test(it.name)) dest = 'feet';
      else if (/shield/.test(it.name)) dest = 'off-hand';
    }
    try { await bot.equip(it, dest); return { said: `you took up ${it.name.replace(/_/g, ' ')} at ${dest === 'hand' ? 'your hand' : 'your ' + dest}` }; }
    catch (e) { return { said: `you could not hold ${it.name} (${e && e.message})` }; }
  },
  async give_item(p) {
    const to = String(p.to || ''); const name = String(p.item || '').toLowerCase();
    const count = Math.max(1, parseInt(p.count || 1, 10));
    const e = findPlayerEntity(to, CFG.hearRange);
    if (!e) return { said: `"${to}" does not stand near you` };
    const it = findInvItem(name);
    if (!it || invCount(it.name) < count) return { said: `you do not carry ${count} ${name}` };
    const myToken = state.runToken;
    await walkTo(e.position.x, e.position.y, e.position.z, 2, 30000);
    if (state.runToken !== myToken) return { said: `you did not hand anything to ${to}; your body was pulled away` };
    try {
      // face the one who takes: the tossed things leave toward where the eyes lead
      await bot.lookAt(e.position.offset(0, 1.2, 0), true);
    } catch (e0) { logEvent('intent_error', { name: 'give_item', stage: 'look', err: String(e0 && e0.message || e0) }); }
    try { await bot.toss(it.type, null, count); } catch (e2) { return { said: `your hands would not let go (${e2 && e2.message})` }; }
    await new Promise(r => setTimeout(r, 2500));
    noteSocial('gave_item', e.username);
    return { said: `you set ${count} ${it.name.replace(/_/g, ' ')} at ${to}'s feet` };
  },
  async interact_with(p) {
    const target = String(p.target || '').toLowerCase();
    // chest / furnace / barrel / villager / bed / door-ish
    const blockNames = Object.values(reg().blocksByName).filter(b => b.name.includes(target));
    if (blockNames.length) {
      const ids = blockNames.map(b => b.id);
      // a bed: every color matches, and one within 16 is walked to (sleep pulls from farther than an arm's reach)
      const isBed = target === 'bed' || /(^|_)bed$/.test(target);
      let found = bot.findBlocks({ matching: ids, maxDistance: isBed ? 16 : 6, count: isBed ? 8 : 1 });
      if (found && found.length) {
        if (isBed) {
          found = found.map(pp => ({ d: new Vec3(pp.x, pp.y, pp.z).distanceTo(pos()), pp }))
            .sort((a, b) => a.d - b.d).map(x => x.pp);
          for (const f of found) {
            const d = new Vec3(f.x, f.y, f.z).distanceTo(pos());
            if (d > 4.5) { const w = await walkTo(f.x, f.y, f.z, 2, 30000); if (!w.arrived) continue; }
            return await openBlockContainer(bot.blockAt(new Vec3(f.x, f.y, f.z)), p);
          }
        } else {
          const blk = bot.blockAt(new Vec3(found[0].x, found[0].y, found[0].z));
          return await openBlockContainer(blk, p);
        }
      }
    }
    const e = findEntity(target, CFG.entitySight);
    if (e) {
      try {
        await walkTo(e.position.x, e.position.y, e.position.z, 2, 60000);
        if (e.name === 'villager') {
          const v = await bot.openVillager(e);
          const trades = (v.trades || []).map(t => {
            const inPart = (t.inputs || []).map(i => `${i.count || 1} ${(i.item ? i.item.name : 'things').replace(/_/g, ' ')}`).join(' + ');
            const outPart = (t.outputs || []).map(o => `${o.count || 1} ${(o.item ? o.item.name : 'things').replace(/_/g, ' ')}`).join(' + ');
            return `${inPart} for ${outPart}`;
          }).join('; ');
          let did = '';
          if (p.take_item) {
            const want = String(p.take_item).toLowerCase();
            const idx = (v.trades || []).findIndex(t => (t.outputs || []).some(o => o.item && (o.item.name === want || o.item.name.includes(want))));
            if (idx >= 0) {
              const cnt = Math.max(1, parseInt(p.take_count || 1, 10));
              try { await v.trade(idx, cnt); did = ` you traded for ${cnt} ${want.replace(/_/g, ' ')};`; }
              catch (e3) { did = ` the villager refused (${e3 && e3.message});`; }
            } else did = ' no such trade offered;';
          }
          v.close();
          return { said: `the villager offers: ${trades || 'nothing right now'}.${did}` };
        }
        // pack animals and chest vehicles carry inventories too
        if (/(donkey|mule|llama|chest_boat|chest_minecart|chest_minecart)/.test(e.name) || e.name === 'chest_boat' || e.name.includes('chest')) {
          try {
            const c = await bot.openContainer(e);
            const inside = c.items().map(i => `${i.count} ${i.name.replace(/_/g, ' ')}`).join(', ');
            let did = '';
            try {
              if (p.put_item) {
                const it = findInvItem(String(p.put_item).toLowerCase());
                if (it) { const nn = Math.min(it.count, p.put_count || 1); await c.deposit(it.type, null, nn); did = ` you gave it ${nn} ${it.name.replace(/_/g, ' ')};`; }
              }
              if (p.take_item) {
                const want2 = String(p.take_item).toLowerCase();
                const there = c.items().find(i => i.name === want2 || i.name.includes(want2));
                if (there) { const nn = Math.min(there.count, p.take_count || 1); await c.withdraw(there.type, null, nn); did += ` you took ${nn} ${there.name.replace(/_/g, ' ')};`; }
              }
            } catch (e3) { did = ' your hands did not manage the exchange;'; }
            try { c.close(); } catch (e4) {}
            return { said: `you opened the packs of ${entityLabel(e)}: ${inside || 'nothing inside'}.${did}` };
          } catch (e5) { /* not a carrier after all; fall through to a touch */ }
        }
        await bot.activateEntity(e);
        return { said: `you touched ${entityLabel(e)}` };
      } catch (e2) { return { said: `it did not answer your touch (${e2 && e2.message})` }; }
    }
    return { said: `nothing called "${target}" stands within your reach` };
  },
  async collect(p) {
    // a stack split across slots is summed, not overwritten: two piles of 32 are 64, not the last 32
    const sumByName = (items) => { const m = new Map(); for (const i of items) m.set(i.name, (m.get(i.name) || 0) + i.count); return m; };
    const before = sumByName(invItems());
    const want = p.target ? String(p.target).toLowerCase() : null;
    let cap = parseInt(p.count || 64, 10); if (!(cap >= 1)) cap = 1;
    let picked = 0;
    const myToken = state.runToken;
    let cut = false;
    // the 1.21.4 item entity carries its stack in metadata (getDroppedItem, or the raw item components);
    // displayName alone is stale there, so it is the last resort
    const itemNameOf = (e) => {
      try { if (typeof e.getDroppedItem === 'function') { const it = e.getDroppedItem(); if (it && it.name) return String(it.name).toLowerCase(); } } catch (e2) {}
      try {
        const md = e.metadata;
        if (Array.isArray(md)) {
          for (const m of md) {
            const st = m && (m.itemStack || m.stack || (m.value && m.value.itemStack));
            const nm = st && (st.name || (st.value && st.value.item && (st.value.item.name || st.value.item.id !== undefined && reg().items[st.value.item.id] && reg().items[st.value.item.id].name)));
            if (nm) return String(nm).toLowerCase();
          }
        }
      } catch (e3) {}
      return String(e.displayName || '').toLowerCase();
    };
    const maxDist = Math.min(32, Math.max(2, Number(p.range) || 20));
    const maxRounds = Math.min(24, Math.max(1, parseInt(p.max_rounds || 24, 10) || 24));
    const tried = new Set();
    const tries = new Map();
    for (let round = 0; round < maxRounds && picked < cap; round++) {
      if (state.runToken !== myToken) { cut = true; break; }
      let best = null, bestId = null, bd = maxDist; // things lie farther than the old 9 blocks; legs reach them now
      for (const id in bot.entities) {
        if (tried.has(id)) continue;
        const e = bot.entities[id];
        if (!e || !e.position || e.name !== 'item') continue;
        if (want && !itemNameOf(e).includes(want)) continue;
        const d = e.position.distanceTo(pos());
        if (d < bd) { best = e; bestId = id; bd = d; }
      }
      if (!best) break;
      let wRes = null;
      try { wRes = await walkTo(best.position.x, best.position.y, best.position.z, 1, 5000); } catch (e) { logEvent('intent_error', { name: 'collect', stage: 'walk', err: String(e && e.message || e) }); }
      await new Promise(r => setTimeout(r, 350));
      const nTry = (tries.get(bestId) || 0) + 1;
      tries.set(bestId, nTry);
      const stillThere = bot.entities[bestId] === best;
      if (stillThere) {
        const afterDist = best.position ? best.position.distanceTo(pos()) : Infinity;
        if (nTry >= 2 || (wRes && wRes.arrived) || afterDist > bd - 3) tried.add(bestId);
      } else {
        picked++;
      }
    }
    const after = sumByName(invItems());
    const gained = [];
    for (const [n, c] of after) {
      const diff = c - (before.get(n) || 0);
      if (diff > 0) gained.push(`${diff} ${n.replace(/_/g, ' ')}`);
    }
    if (cut || state.runToken !== myToken) return { said: `your gathering was cut short; your body was pulled away${gained.length ? `; you gathered: ${gained.join(', ')}` : ''}` };
    return { said: gained.length ? `you gathered: ${gained.join(', ')}` : 'nothing came to your hands' };
  },
  async drop(p) {
    const name = String(p.item || '').toLowerCase();
    const count = Math.max(1, parseInt(p.count || 1, 10));
    const it = findInvItem(name);
    if (!it) return { said: `you do not carry "${name}"` };
    const have = invCount(it.name);
    const n = Math.min(count, have);
    try { await bot.toss(it.type, null, n); return { said: `you dropped ${n} ${it.name.replace(/_/g, ' ')} where you stand` }; }
    catch (e) { return { said: `your hands would not let go` }; }
  },
  async look(p) {
    if (p.direction && DIR8[String(p.direction).toLowerCase()]) {
      const dir = String(p.direction).toLowerCase();
      await bot.look(yawForDir(dir), 0, true);
      return { said: `you turned to face ${dir}` };
    }
    if (p.x !== undefined && p.y !== undefined && p.z !== undefined) {
      await bot.lookAt(new Vec3(p.x, p.y, p.z), true);
      return { said: `you turned to face ${p.x}, ${p.y}, ${p.z}` };
    }
    return { said: 'face where?' };
  },
  async run(p) {
    const dir = String(p.direction || '').toLowerCase();
    const dvec = DIR8[dir];
    if (!dvec) return { said: `you do not know a direction called "${p.direction}"` };
    let dist = parseInt(p.distance || 10, 10);
    if (!(dist >= 1)) dist = 1; if (dist > 200) { if (parseInt(p.distance, 10) > 200) return { said: 'your legs will not promise more than 200 blocks in one dash' }; }
    return await dash(dvec, dist);
  },
  async explore(p) {
    const traitRange = (bot._darwinTraits && Number.isFinite(bot._darwinTraits.curiosityRadius)) ? Math.round(bot._darwinTraits.curiosityRadius) : 48;
    let range = parseInt(p.range !== undefined && p.range !== null ? p.range : traitRange, 10);
    if (!(range >= 8)) range = 8; if (range > 96) range = 96;
    // the frontier planner works on the eight compass words; a named direction pins the sector
    const dir = p.direction ? String(p.direction).toLowerCase() : null;
    if (dir && !DIR8[dir]) return { said: `you do not know a direction called "${p.direction}"` };
    if (!REFLEX.h) return { said: 'your body has no legs for exploring just now', ok: false }; // unreachable while the reflexes live
    try {
      const startPos = floorPos();
      if (REFLEX.h.noteVisit) REFLEX.h.noteVisit(startPos.x, startPos.z);
      const plan = dir
        ? (() => {
            const me = startPos;
            const d = DIR8[dir];
            const s = REFLEX.h.surfaceAt(Math.round(me.x + d[0] * range), me.y, Math.round(me.z + d[1] * range))
              || REFLEX.h.surfaceAt(Math.round(me.x + d[0] * Math.round(range * 0.6)), me.y, Math.round(me.z + d[1] * Math.round(range * 0.6)))
              || REFLEX.h.surfaceAt(Math.round(me.x + d[0] * Math.round(range * 0.3)), me.y, Math.round(me.z + d[1] * Math.round(range * 0.3)));
            return s ? { sector: dir, x: s.x, y: s.y, z: s.z, visits: REFLEX.h.visitCount(s.x, s.z) } : null;
          })()
        : REFLEX.h.pickFrontierSector(range);
      if (!plan) return { said: `you looked for ground to walk ${dir || 'where your body has not been'}, but no walkable ground lies that way`, ok: false };
      const r = await walkTo(plan.x, plan.y, plan.z, 2, 180000);
      const np = floorPos();
      if (REFLEX.h.noteVisit) REFLEX.h.noteVisit(np.x, np.z);
      const seen = REFLEX.h.summarizeAround(np, 24);
      const memory = plan.visits === 0 ? 'ground no memory of yours had touched' : `ground your legs remembered ${plan.visits} time${plan.visits === 1 ? '' : 's'} before`;
      if (!r.arrived) return { said: `you set out ${plan.sector} toward ${memory}, but did not arrive; you stand at ${np.x}, ${np.y}, ${np.z} (${r.err})${seen.text ? '; ' + seen.text : ''}`, ok: false };
      return { said: `you walked ${plan.sector} toward ${memory} and stand at ${np.x}, ${np.y}, ${np.z}${seen.text ? '; newly around you: ' + seen.text : ''}`, ok: true, count: 1, wanted: 1 };
    } catch (e) { return { said: `your exploring failed: ${String(e && e.message || e).slice(0, 120)}`, ok: false }; }
  },
  async sleep() {
    if (!isNight()) return { said: 'it is not night; sleep pulls at you but the sun holds your eyes' };
    // every color of bed counts, not just the first name the registry happens to hold
    const bedIds = Object.values(reg().blocksByName).filter(b => b.name.endsWith('_bed') || b.name === 'bed').map(b => b.id);
    if (!bedIds.length) return { said: 'no bed within your reach' };
    let found = bot.findBlocks({ matching: bedIds, maxDistance: 16, count: 8 });
    if (!found || !found.length) return { said: 'no bed within your reach' };
    found = found.map(pp => ({ d: new Vec3(pp.x, pp.y, pp.z).distanceTo(pos()), pp }))
      .sort((a, b) => a.d - b.d).map(x => x.pp);
    for (const f of found) {
      const blk = bot.blockAt(new Vec3(f.x, f.y, f.z));
      if (!blk) continue;
      try {
        // near enough already: climb in; else walk there first (it was found within 16 blocks)
        const d = new Vec3(blk.position.x, blk.position.y, blk.position.z).distanceTo(pos());
        if (d > 4.5) { const r = await walkTo(blk.position.x, blk.position.y, blk.position.z, 2, 30000); if (!r.arrived) continue; }
        pushResult('your eyes close on a bed');
        await Promise.race([bot.sleep(blk), new Promise((_, rej) => setTimeout(() => rej(new Error('sleep would not take')), 600000))]);
        state.results.push({ said: 'you slept; it is a new day', ts: Date.now() });
        for (const id in bot.entities) { // who slept near: a fact the body's eyes record
          const o = bot.entities[id];
          if (o && o.username && id !== bot.entity.id) noteSocial('slept_near', o.username);
        }
        return { said: 'you slept; it is a new day' };
      } catch (e) { continue; } // this bed would not take: the next color may
    }
    return { said: 'no bed within your reach would take you' };
  },
  async reproduce(p, ctx) {
    const name = String(p.name || '').trim();
    if (!/^[A-Za-z0-9_]{2,16}$/.test(name)) return { said: `"${name}" is not a name a body can carry (2 to 16 letters, numbers, underscores)`, ok: false };
    const solo = process.env.DARWIN_SOLO_REPRODUCE === '1';
    const partner = p.partner ? String(p.partner).trim() : '';
    if (!solo && !partner) {
      return { said: `birth takes two: name the one you bond with as partner. They must stand within ${CFG.reproduceRange} blocks and your two offers must find each other; the child carries the traits, the words and the skills of both of you. It costs ${CFG.reproduceCost} food items between you.`, ok: false };
    }
    if (!solo && !/^[A-Za-z0-9_]{2,16}$/.test(partner)) return { said: `"${partner}" is not a name a body can carry`, ok: false };
    if (CFG.maxPopulation > 0) {
      const popNow = soc.countLivingPopulation();
      if (popNow >= CFG.maxPopulation) {
        return { said: `the colony is full (${popNow} of ${CFG.maxPopulation} living bodies); no new child can be born right now`, ok: false };
      }
    }
    if (CFG.reproduceCooldownMs > 0) {
      const now = Date.now();
      const checkParents = solo ? [CFG.name] : [CFG.name, partner];
      for (const pName of checkParents) {
        const prevTs = soc.lastBirthTs(pName);
        if (prevTs > 0 && now - prevTs < CFG.reproduceCooldownMs) {
          const remMin = Math.max(1, Math.ceil((CFG.reproduceCooldownMs - (now - prevTs)) / 60000));
          const who = pName === CFG.name ? 'your body needs' : `${pName}'s body needs`;
          return { said: `${who} about ${remMin} more minute${remMin === 1 ? '' : 's'} to recover before another birth`, ok: false };
        }
      }
    }
    // whose food, how much
    const total = CFG.reproduceCost;
    const have = reproduceFoodCount();
    const myShare = solo ? total : Math.max(1, Math.ceil(total / 2));
    if (have < myShare) {
      return { said: `birth needs ${total} food items between the two of you${solo ? ' from you alone' : ''}; you carry ${have}, and ${solo ? 'that must come from you' : `your half (${myShare}) must come from you`}`, ok: false };
    }
    // the partner must stand near, face to face
    if (!solo) {
      const e = findPlayerEntity(partner, CFG.reproduceRange);
      if (!e) return { said: `${partner} does not stand within ${CFG.reproduceRange} blocks of you; the bond must be offered face to face`, ok: false };
    }
    const birthOpts = (mate) => ({
      partner: mate || null,
      names: [name],
      totalBread: total,
      myShare: solo ? total : Math.max(1, Math.ceil(total / 2)),
      maxBread: have,
      payBread: async (n) => consumeFood(n),
      spawnChild: spawnChildWrapper,
    });
    if (solo) {
      const r = await soc.attemptBirth(birthOpts(null));
      return r;
    }
    // two-parent bonding: my offer first, then their answer, or their offer found already waiting
    let theirs = soc.readProposal(partner, CFG.name);
    if (!theirs || Date.now() - theirs.ts > CFG.proposalTtlMs) {
      // a fresh offer replaces an earlier one to someone else; a live offer to this partner is kept
      const prev = soc.myLiveProposal(Date.now());
      if (prev && prev.to !== partner) soc.deleteProposal(CFG.name, prev.to);
      if (!prev || prev.to !== partner) {
        soc.createProposal({ to: partner, proposedName: name, breadOffered: myShare });
        soc.recordSocial('mate_proposed', partner);
        pushResult(`your body offered its bond to ${partner}; if ${partner} names you as their partner too, a child begins`);
      }
    }
    // wait for their answer, up to reproduceWaitMs, unless they already offered
    const t0 = Date.now();
    while (Date.now() - t0 < CFG.reproduceWaitMs) {
      if (soc.hasDecline(partner, CFG.name)) {
        soc.markDecline(partner); // bookkeeping on my side too: my offer is gone
        soc.recordSocial('mate_declined', partner);
        return { said: `${partner} declined your bond; no child comes`, ok: false };
      }
      theirs = soc.readProposal(partner, CFG.name);
      if (theirs && Date.now() - theirs.ts <= CFG.proposalTtlMs) break;
      if (state.diedHere || state.dead) return { said: 'the bond waited, but your body fell', discarded: true };
      await new Promise(r => setTimeout(r, CFG.reproducePollMs));
    }
    if (!theirs || Date.now() - theirs.ts > CFG.proposalTtlMs) {
      return { said: `${partner} did not answer your bond in time; your offer stands ${Math.round(CFG.proposalTtlMs / 60000)} minutes if they change their mind`, ok: false, pending: true };
    }
    // both offered: the birth. Both sides race the same race; mkdir picks one winner cleanly.
    logEvent('mate_accepted', { partner, proposed_name: theirs.proposedName });
    soc.recordSocial('mate_accepted', partner);
    const r = await soc.attemptBirth(birthOpts(partner));
    if (r.ok) pushResult(`a child, ${r.child}, is born of you and ${partner}; generation ${r.generation}`);
    return r;
  },
  async decline_bond(p) {
    const from = String(p.from || '').trim();
    if (!from) return { said: 'name whose bond you refuse', ok: false };
    const has = soc.readProposal(from, CFG.name);
    soc.markDecline(from);
    soc.recordSocial('mate_declined', from);
    return { said: has
      ? `you refused the bond ${from} offered; they will know`
      : `you refuse any bond with ${from}; if they offer one, they will know`, ok: true };
  },
  async save_procedure(p) {
    const steps = Array.isArray(p.steps) ? p.steps
      : Array.isArray(p.step) ? p.step
      : (p.step && typeof p.step === 'object') ? [p.step] : [];
    const r = procedures.saveProcedure(p.name, p.description, p.params, steps);
    if (!r.ok) return r;
    const list = procedures.list();
    return { ...r, said: r.said + (list ? `. Your procedures: ${list}` : '') };
  },
  async run_procedure(p, ctx) {
    const params = (p.params && typeof p.params === 'object' && !Array.isArray(p.params)) ? p.params
      : (p.parameters && typeof p.parameters === 'object' && !Array.isArray(p.parameters)) ? p.parameters : {};
    const r = procedures.runItems(p.name, params, {
      origin: 'procedure', think_id: ctx && ctx.think_id !== undefined ? ctx.think_id : null,
      decided_ts: (ctx && ctx.decided_ts) || null, life: ctx && ctx.life !== undefined ? ctx.life : state.deathCount,
    });
    if (!r.ok) return r;
    for (const item of r.items) state.queue.push(item);
    pump();
    return { said: `procedure "${p.name}" runs: ${r.count} step${r.count === 1 ? '' : 's'} now move your body, one after another`, ok: true, count: r.count };
  },
  async save_behavior(p) {
    return behaviors.saveBehavior(p.name, p.description, p.code);
  },
  async run_behavior(p) {
    // code given: run it at once. Only a name given: run what was saved under it.
    if (p.code !== undefined && p.code !== null && String(p.code).trim()) {
      return skillSandbox.runBehaviorSandbox({
        code: String(p.code), name: p.name || null, timeoutMs: p.timeout_ms,
        makeBotApi, logEvent: (type, obj) => logEvent(type, obj), env: process.env, Vec3,
      });
    }
    if (p.name) return behaviors.runBehavior(String(p.name), p.timeout_ms);
    return { said: 'run_behavior wants code, or the name of a behavior you saved', ok: false };
  },
  async standing_order(p) {
    const whenText = String(p.when || '').trim();
    const thenText = String(p.then || '').trim();
    if (!whenText || !thenText) return { said: 'a standing order wants both: what to watch for, and what to then do' };
    const comp = await compileStandingOrder(whenText, thenText);
    if (comp.rejected) {
      return { said: `your body refused to arm that: this is a chain of actions or holds a choice, and one standing order is ONE instant act (${comp.rejected}). Chain actions as your own queued commands instead, and arm only single acts: watch, and then one deed.` };
    }
    if (comp.error) {
      return { said: `your body could not shape that order (${comp.error}). It understands watch-words about: a creature or person getting within blocks of you; your health or food falling to or below a number; running short of an item; nightfall or daybreak; something spoken near you; standing near a kind of block; or every so-many seconds.` };
    }
    let idx;
    const ri = parseInt(p.replace_index, 10);
    if (!isNaN(ri) && ri >= 1 && ri <= state.orders.length) {
      idx = ri - 1;
      state.orders[idx] = { when_text: whenText, then_text: thenText, when: comp.whenCond, then: comp.thenAct, armed: true };
    } else {
      state.orders.push({ when_text: whenText, then_text: thenText, when: comp.whenCond, then: comp.thenAct, armed: true });
      idx = state.orders.length - 1;
    }
    fs.writeFileSync(ordersFile, JSON.stringify(state.orders, null, 1));
    return { said: `your body will now watch for "${whenText}". The instant it happens, the armed act is: ${comp.thenAct.name} ${JSON.stringify(comp.thenAct.args)}. It is order number ${idx + 1} and you will be told each time it fires` };
  },
  async read() {
    // a book in your hands opens its pages to you
    const held = bot.heldItem;
    if (held && (held.name === 'written_book' || held.name === 'writable_book' || held.name === 'book_and_quill')) {
      try {
        let title = '', author = '', pages = [];
        // 1.20.5+ books carry their words as components, not NBT
        if (held.componentMap) {
          const content = held.componentMap.get('writable_book_content') || held.componentMap.get('written_book_content');
          if (content) {
            const s = JSON.stringify(content);
            const re = /"(?:text|content)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
            let m;
            while ((m = re.exec(s)) !== null) pages.push(m[1].replace(/\\n/g, ' ').replace(/\\"/g, '"'));
            const tm = s.match(/"title"\s*:\s*\{[^}]*"raw"\s*:\s*"((?:[^"\\]|\\.)*)"/) || s.match(/"title"\s*:\s*"((?:[^"\\]|\\.)*)"/);
            const am = s.match(/"author"\s*:\s*"((?:[^"\\]|\\.)*)"/);
            if (tm) title = tm[1];
            if (am) author = am[1];
          }
        }
        // older worlds or component misses: the pages may still sit in NBT
        if (!pages.length && held.nbt && held.nbt.value && held.nbt.value.pages && held.nbt.value.pages.value) {
          const plist = held.nbt.value.pages.value;
          for (let i = 0; i < plist.length; i++) {
            let s2 = plist[i];
            if (s2 && typeof s2 === 'object' && s2.value !== undefined) s2 = String(s2.value); else s2 = String(s2);
            try { const j = JSON.parse(s2); s2 = (j.text || '') + (Array.isArray(j.extra) ? j.extra.map(x => x.text || '').join('') : ''); } catch (e) {}
            pages.push(s2);
          }
          try { title = String(held.nbt.value.title.value || held.nbt.value.title || ''); } catch (e) {}
          try { author = String(held.nbt.value.author.value || held.nbt.value.author || ''); } catch (e) {}
        }
        if (!pages.length) return { said: title ? `you open "${title}": the pages are blank` : 'the book in your hands is blank' };
        return { said: `you read ${title ? `"${title}"${author ? ' by ' + author : ''}` : 'the book in your hands'}:\n${pages.map((p2, i) => `<page ${i + 1}> ${p2}`).join('\n')}` };
      } catch (e) { return { said: `the pages would not open to you (${e && e.message})` }; }
    }
    const signInfos = Object.values(reg().blocksByName).filter(b => b.name.includes('sign'));
    const ids = signInfos.map(b => b.id);
    const found = bot.findBlocks({ matching: ids, maxDistance: CFG.sight, count: 16 });
    if (!found || !found.length) return { said: 'nothing written stands within your sight' };
    const lines = [];
    let rconBudget = 4; // the library's sign reading was built for an older world; the server itself is asked for the true words
    for (const s of found) {
      const blk = bot.blockAt(new Vec3(s.x, s.y, s.z));
      let text = null;
      try {
        const st = blk.getSignText && blk.getSignText();
        if (Array.isArray(st) && st.length) text = st.join(' / ').replace(/\n/g, ' ').trim();
      } catch (e) {}
      if (!text) { try { text = blk.signText || null; } catch (e) {} }
      if (!text && blk.blockEntity) {
        try {
          const be = blk.blockEntity;
          const parts = [];
          const src = be.front_text && be.front_text.messages ? be.front_text.messages : be.messages;
          if (Array.isArray(src)) for (const m of src) parts.push(typeof m === 'string' ? m.replace(/^"|"$/g, '') : String(m));
          if (parts.length) text = parts.join(' / ');
        } catch (e) {}
      }
      if (!text && rconBudget > 0) {
        rconBudget--;
        try {
          const r = await rconExec('data get block ' + s.x + ' ' + s.y + ' ' + s.z + ' front_text');
          const rep = String((r && r.body) || '');
          if (rep.includes('messages:')) {
            const parts = [];
            const mm = rep.slice(rep.indexOf('messages:'));
            const msgs = mm.split("'").filter((_, k) => k % 2 === 1);
            for (const rawMsg of msgs.slice(0, 8)) {
              let q = rawMsg;
              try { const j = JSON.parse(q); q = (j && j.text) || q; } catch (e2) {}
              q = String(q).replace(/^"|"$/g, '');
              if (q.trim()) { parts.push(q.trim()); if (parts.length >= 4) break; }
            }
            if (parts.length) text = parts.join(' / ');
          }
        } catch (e) {}
      }
      if (text === null || text === undefined) text = '(your eyes fail on these words)';
      const dx = s.x - pos().x, dz = s.z - pos().z;
      lines.push(`at ${s.x},${s.y},${s.z} (${dirWord(dx, dz)}, ${Math.round(Math.hypot(dx, dz))} blocks): ${text}`);
    }
    return { said: 'written around you:\n' + lines.join('\n') };
  },
  async sneak(p) {
    const on = p.on !== false;
    // the body's own physics (slower steps, keeping to edges); mineflayer sends this to a 1.21.4 server only as the
    // shift bit of player_input, which the server does not count as sneaking (mineflayer issue 4160)
    bot.setControlState('sneak', !!on);
    // so the server is also told with entity_action start or stop sneaking, where the protocol of this version has them
    const sentAction = sendSneakAction(on);
    // did the world see it: the server echoes the body's own shared flags (crouching bit), which mineflayer keeps on
    // bot.entity.crouching
    const seen = await waitForWorld(() => !!(bot.entity && bot.entity.crouching) === on, CFG.worldConfirmMs, bot, on ? 'entityCrouch' : 'entityUncrouch');
    logEvent('sneak_result', { on, entity_action_sent: sentAction, seen_by_world: seen });
    if (seen) return { said: on ? 'you move crouched now' : 'you stand tall again', ok: true };
    if (on) return { said: 'your body crouched, but the world did not see it: to others you still stand tall', ok: false };
    return { said: 'you stood tall, but the world still shows you crouched', ok: false };
  },
  async jump(p) {
    let num = parseInt(p.num || 1, 10);
    if (!(num >= 1)) num = 1;
    if (num > 20) return { said: 'your legs will not promise more than 20 leaps at once' };
    for (let i = 0; i < num; i++) {
      const myToken = state.runToken;
      bot.setControlState('jump', true);
      await new Promise(r => setTimeout(r, 300));
      bot.setControlState('jump', false);
      await new Promise(r => setTimeout(r, 250));
      if (state.runToken !== myToken) return { said: `your leaps stopped after ${i + 1}` };
    }
    return { said: `you leaped ${num} time${num === 1 ? '' : 's'}` };
  },
  async write_book(p) {
    const pages = Array.isArray(p.pages) ? p.pages.map(x => String(x)) : (p.pages ? [String(p.pages)] : []);
    if (!pages.length) return { said: 'a book wants pages' };
    if (pages.length > 100) return { said: 'a book holds at most 100 pages' };
    for (let i = 0; i < pages.length; i++) {
      if (pages[i].length > 256) return { said: `page ${i + 1} runs ${pages[i].length} characters; a page holds 256` };
    }
    const bk = findInvItem('writable_book') || findInvItem('book_and_quill');
    if (!bk) return { said: 'you carry no blank book (a book and quill)' };
    try {
      await bot.equip(bk, 'hand');
      await new Promise(r => setTimeout(r, 400));
      const slot = 36 + bot.quickBarSlot;
      if (p.title) {
        const tt = String(p.title).slice(0, 32);
        await bot.signBook(slot, pages, CFG.name, tt);
        await new Promise(r => setTimeout(r, 1300)); // the world allows one book pen-stroke a second
        return { said: `you signed a book titled "${tt}", ${pages.length} page${pages.length === 1 ? '' : 's'}, under your name` };
      }
      await bot.writeBook(slot, pages);
      await new Promise(r => setTimeout(r, 1300));
      return { said: `you drafted ${pages.length} page${pages.length === 1 ? '' : 's'} in your book; a title would sign it under your name` };
    } catch (e) { return { said: `the writing failed: ${e && e.message}` }; }
  },
  async follow_scroll(p, ctx) {
    const parentAct = ctx || {}; // the steps carry the think id (and the life) of the act that opened the book
    const held = bot.heldItem;
    if (!held || !['written_book', 'writable_book', 'book_and_quill'].includes(held.name)) return { said: 'you hold no book whose steps your body could follow' };
    let pages = [];
    try {
      if (held.componentMap) {
        const content = held.componentMap.get('writable_book_content') || held.componentMap.get('written_book_content');
        if (content) {
          const s = JSON.stringify(content);
          const re = /"(?:text|content)"\s*:\s*"((?:[^"\\]|\\.)*)"/g; let m;
          while ((m = re.exec(s)) !== null) pages.push(m[1].replace(/\\n/g, ' ').replace(/\\"/g, '"'));
        }
      }
      if (!pages.length && held.nbt && held.nbt.value && held.nbt.value.pages && held.nbt.value.pages.value) {
        const plist = held.nbt.value.pages.value;
        for (let i = 0; i < plist.length; i++) {
          let s2 = plist[i];
          if (s2 && typeof s2 === 'object' && s2.value !== undefined) s2 = String(s2.value); else s2 = String(s2);
          try { const j = JSON.parse(s2); s2 = (j.text || '') + (Array.isArray(j.extra) ? j.extra.map(x => x.text || '').join('') : ''); } catch (e) {}
          pages.push(s2);
        }
      }
    } catch (e) {}
    if (!pages.length) return { said: 'the book in your hands is blank; there are no steps to follow' };
    pushResult(`your body opens the book and reads it to follow`);
    const myToken = state.runToken;
    const res = await compileScroll(pages.join('\n'));
    // reading the book can outlast the act's deadline; an abandoned reading must not queue its steps later
    if (state.runToken !== myToken) return { said: 'the book was not followed; your body was pulled away while it read' };
    if (res.error) return { said: `the steps would not be followed: ${res.error}` };
    const steps = (res.steps || []).slice(0, 40);
    let armed = 0;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i] || {};
      const act = String(s.act || s.name || '').toLowerCase().trim();
      if (!INTENTS[act]) { pushResult(`[scroll ${i + 1}] names no act your body knows, skipped`); continue; }
      let args = {};
      if (act === 'go_to') {
        const t = relStepTarget(s);
        if (!t) { pushResult(`[scroll ${i + 1}] names no place your body understands, skipped`); continue; }
        args = { x: t.x, y: t.y, z: t.z };
      } else if (act === 'mine') {
        args = { target: s.target, count: s.count || 1 };
        const t = relStepTarget(s);
        if (t) { args.x = t.x; args.y = t.y; args.z = t.z; }
      } else if (act === 'place_block') {
        if (!s.block) { pushResult(`[scroll ${i + 1}] names no block, skipped`); continue; }
        const t = relStepTarget(s) || { x: floorPos().x, y: floorPos().y, z: floorPos().z };
        args = { block: s.block, x: t.x, y: t.y, z: t.z };
      } else if (act === 'look' && s.rel) {
        const me = floorPos();
        const yaw = bot.entity.yaw;
        const r = String(s.rel).toLowerCase().trim();
        let vx = 0, vz = 0;
        const f = [-Math.sin(yaw), Math.cos(yaw)];
        if (r === 'behind') { vx = -f[0]; vz = -f[1]; }
        else if (r === 'right') { vx = -f[1]; vz = f[0]; }
        else if (r === 'left') { vx = f[1]; vz = -f[0]; }
        else { pushResult(`[scroll ${i + 1}] names no way to turn, skipped`); continue; }
        args = { x: me.x + vx * 8, y: me.y, z: me.z + vz * 8 };
      } else {
        args = { ...s }; delete args.act; delete args.name;
      }
      state.queue.push({ name: act, args, scroll: String(i + 1), origin: 'scroll', think_id: parentAct.think_id === undefined ? null : parentAct.think_id, decided_ts: parentAct.decided_ts || null, ts: Date.now(), life: parentAct.life === undefined ? state.deathCount : parentAct.life });
      armed++;
    }
    pump(); // the steps leave the mind's hands and enter the body's queue, one by one
    return { said: `the book is followed: ${armed} of ${steps.length} steps now move your body, one after another` };
  },
  async mount(p) {
    const t = String(p.target || '').toLowerCase();
    const MOUNTABLES = ['horse', 'donkey', 'mule', 'pig', 'boat', 'minecart', 'camel', 'strider'];
    const e = findEntity(t, 6);
    if (!e) return { said: `nothing called "${t}" stands beside you to climb` };
    const nm = String(e.name || '').toLowerCase();
    if (!MOUNTABLES.some(m => nm.includes(m))) return { said: `${entityLabel(e)} is not something your body can climb onto` };
    try { await bot.mount(e); return { said: `you climbed onto ${entityLabel(e)}` }; }
    catch (e2) { return { said: `you could not climb on (${e2 && e2.message})` }; }
  },
  async dismount() {
    try { const was = bot.vehicle ? entityLabel(bot.vehicle) : null; bot.dismount(); return { said: was ? `you got off the ${was}` : 'you got off' }; }
    catch (e) { return { said: 'you were not on anything' }; }
  },
  async use_held(p) {
    const held = bot.heldItem;
    if (!held) return { said: 'your hands are empty; there is nothing to use' };
    const hn = held.name.replace(/_/g, ' ');
    if (p.target) {
      const want = String(p.target).toLowerCase();
      const e = findEntity(want, CFG.entitySight);
      if (e) {
        if (e.position.distanceTo(pos()) > 4.5) { try { await walkTo(e.position.x, e.position.y, e.position.z, 2, 30000); } catch (e0) {} }
        try { await bot.activateEntity(e); return { said: `you used your ${hn} on ${entityLabel(e)}` }; }
        catch (e2) { return { said: `it did not take: ${e2 && e2.message}` }; }
      }
      const bInfo = reg().blocksByName[want] || Object.values(reg().blocksByName).find(b => b.name.includes(want)) || Object.values(reg().blocksByName).find(b => normName(b.name).includes(normName(want)));
      if (bInfo) {
        const f = bot.findBlocks({ matching: bInfo.id, maxDistance: 6, count: 1 });
        if (f && f.length) {
          const blk = bot.blockAt(new Vec3(f[0].x, f[0].y, f[0].z));
          try { await bot.activateBlock(blk); return { said: `you used your ${hn} on the ${blk.name.replace(/_/g, ' ')}` }; }
          catch (e2) { return { said: `the ${hn} did nothing there (${e2 && e2.message})` }; }
        }
      }
      return { said: `no "${String(p.target)}" within reach to use your ${hn} on` };
    }
    try { const was = bot.usingHeldItem; await bot.activateItem(); return { said: `you ${was ? 'stopped using' : 'used'} your ${hn}` }; }
    catch (e2) { return { said: `your ${hn} did nothing (${e2 && e2.message})` }; }
  },
  async fly(p) {
    if (p.on === false) return { said: 'your wings fold on their own when you land or touch water; they do not fold on command midair' };
    try { await bot.elytraFly(); return { said: 'your wings catch the air; you glide where your eyes lead' }; }
    catch (e) { return { said: `your wings would not catch: ${e && e.message}` }; }
  },
  async swim(p) {
    const dir = String(p.direction || 'up').toLowerCase().trim();
    let secs = parseInt(p.seconds || 4, 10);
    if (!(secs >= 1)) secs = 4;
    if (secs > 30) return { said: 'your body will not promise more than 30 seconds of swimming at once' };
    if (dir === 'up') await bot.look(bot.entity.yaw, -1.1, true);
    else if (DIR8[dir]) await bot.look(yawForDir(dir), 0, true);
    else return { said: `you do not know a way to swim called "${p.direction}"` };
    bot.setControlState('forward', true);
    bot.setControlState('sprint', true);
    bot.setControlState('jump', true);
    const myToken = state.runToken;
    const t0 = Date.now();
    while (Date.now() - t0 < secs * 1000 && state.runToken === myToken && !state.dead) {
      await new Promise(r => setTimeout(r, 250));
    }
    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);
    bot.setControlState('jump', false);
    const np = floorPos();
    const air = airGauge();
    return { said: `you swam ${dir} for ${Math.round((Date.now() - t0) / 1000)} seconds; you are at ${np.x}, ${np.y}, ${np.z} with breath ${air === null ? 'unreadable' : air + ' of 20'}` };
  },
  async report() {
    const seen = [];
    for (const id in bot.entities) {
      const e = bot.entities[id];
      if (!e || !e.position || e === bot.entity) continue;
      if (e.name === 'item' || e.name === 'arrow' || e.name === 'experience_orb') continue;
      const d = e.position.distanceTo(pos());
      if (d > 20) continue;
      seen.push(`${entityLabel(e)} ${Math.round(d)} blocks ${dirWord(e.position.x - pos().x, e.position.z - pos().z)}`);
    }
    return { said: `report: it is ${timeStr()}. Health ${Math.round(bot.health)} of 20, food ${Math.round(bot.food)} of 20. You hold ${bot.heldItem ? bot.heldItem.name.replace(/_/g, ' ') : 'nothing'}. Near you: ${seen.slice(0, 6).join('; ') || 'nothing moves'}.` };
  },
  async deliberate(p) {
    const on = p.on !== false;
    if (on) {
      state.deliberateNext = true;
      return { said: 'your next waking thought will run at your deepest, for as long as it needs; afterward you return to fast thinking. The world will not wait for it.' };
    }
    state.deliberateNext = false;
    return { said: 'you keep thinking fast' };
  },
  // reflex-only movement anchors, not exposed to the mind
  async run_away_from(p) {
    const kind = String(p.kind || 'any_hostile');
    const dist = Math.max(4, parseInt(p.distance || 30, 10));
    const e = findEntity(kind, CFG.entitySight);
    if (!e) return { said: `nothing called ${kind} stands near enough to flee` };
    const me = pos();
    let dx = me.x - e.position.x, dz = me.z - e.position.z;
    const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
    return await dash([dx, dz], dist);
  },
  async go_toward(p) {
    const kind = String(p.kind || 'any_player');
    const e = findEntity(kind, CFG.entitySight);
    if (!e) return { said: `nothing called ${kind} in sight` };
    const label = entityLabel(e);
    const r = await walkTo(e.position.x, e.position.y, e.position.z, 2);
    const np = floorPos();
    if (r.arrived) return { said: `you went to ${label}; you stand at ${np.x}, ${np.y}, ${np.z}`, ok: true };
    return { said: `you set out toward ${label} but did not reach it; you stand at ${np.x}, ${np.y}, ${np.z} (${r.err})`, ok: false };
  },
};

function findPlayerEntity(name, maxDist) {
  for (const id in bot.entities) {
    const e = bot.entities[id];
    if (!e || !e.position) continue;
    if (e.username && (e.username === name || e.username.toLowerCase() === String(name).toLowerCase())) {
      if (e.position.distanceTo(pos()) <= maxDist) return e;
      return null;
    }
  }
  return null;
}
// the melee the body fights with when the mind says swing and the hand holds no bow: the library's
// reflex helper does the closing, the chase, the creeper kite and the jump-crit; this wrapper only
// says what came of it in the same words the mind has always read
async function meleeSwing(e, num, label) {
  const myToken = state.runToken;
  const r = await REFLEX.h.melee(e, { num, abandoned: () => state.runToken !== myToken });
  if (r && r.done > 0 && e && e.username) noteSocial('struck_them', e.username);
  if (r.pulledAway) return { said: `your swings stopped after ${r.done} of ${num}; your body was pulled away` };
  if (r.died) return { said: `you struck ${label} ${r.done} time${r.done === 1 ? '' : 's'} and it fell dead` };
  if (r.gaveUp !== null && r.gaveUp !== undefined) return { said: `you struck ${label} ${r.done} of ${num} times, then could not get near it: it stands ${r.gaveUp} blocks away now` };
  if (r.done < num) return { said: `the blows stopped after ${r.done} of ${num}; your arm gave out or was pulled away` };
  return { said: `you swung ${r.done} time${r.done === 1 ? '' : 's'} at ${label}; it still stands, ${Math.round(e.position.distanceTo(pos()))} blocks from you` };
}
async function placeOne(blockName, x, y, z, text) {
  const name = String(blockName || '').toLowerCase();
  const it = findInvItem(name);
  if (!it) return { said: `you do not carry "${blockName}"`, ok: false, count: 0 };
  const mePos = pos();
  let target;
  if (x !== undefined && y !== undefined && z !== undefined) {
    target = new Vec3(Math.round(x), Math.round(y), Math.round(z));
  } else {
    const me = floorPos();
    const yaw = bot.entity.yaw;
    const fx = me.x + Math.round(-Math.sin(yaw)), fz = me.z + Math.round(Math.cos(yaw));
    const blkHere = bot.blockAt(new Vec3(fx, me.y, fz));
    target = (!blkHere || blkHere.name === 'air') ? new Vec3(fx, me.y, fz) : new Vec3(fx, me.y + 1, fz);
  }
  const existing = bot.blockAt(target);
  if (existing && existing.name !== 'air' && existing.boundingBox !== 'empty') {
    let hint = '';
    try {
      const above = bot.blockAt(target.offset(0, 1, 0));
      if (!above || above.name === 'air') hint = `; the open space there starts at ${target.y + 1}`;
    } catch (e) { logEvent('intent_error', { name: 'place_block', stage: 'hint', err: String(e && e.message || e) }); }
    return { said: `the space at ${target.x},${target.y},${target.z} is already ${existing.name.replace(/_/g, ' ')}${hint}`, ok: false, count: 0 };
  }
  // what stood there before (air, water, a plant): placed means something else stands there now
  const beforeName = existing ? existing.name : 'air';
  const standsNow = () => { const b = bot.blockAt(target); return !!b && !isAirName(b.name) && b.name !== beforeName; };
  if (Math.hypot(target.x - mePos.x, target.z - mePos.z) > 3 || Math.abs(target.y - mePos.y) > 3) {
    await walkTo(target.x, target.y, target.z, 2, 60000).catch(() => {});
  }
  // step aside if the body's own hitbox overlaps the target cell (Minecraft refuses placement inside player hitbox)
  const overlapsSelf = () => {
    const p = pos();
    return Math.abs(p.x - (target.x + 0.5)) < 0.85 && Math.abs(p.z - (target.z + 0.5)) < 0.85
      && target.y >= Math.floor(p.y) && target.y <= Math.floor(p.y + 1.8);
  };
  if (overlapsSelf()) {
    const stepOffsets = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];
    const standY = Math.floor(pos().y);
    for (const [ox, oz] of stepOffsets) {
      const sx = target.x + ox, sz = target.z + oz;
      let clear = true;
      try {
        const feetB = bot.blockAt(new Vec3(sx, standY, sz));
        const headB = bot.blockAt(new Vec3(sx, standY + 1, sz));
        const floorB = bot.blockAt(new Vec3(sx, standY - 1, sz));
        const solid = (b) => b && (b.boundingBox === 'block' || b.boundingBox === 'solid');
        if (solid(feetB) || solid(headB) || !solid(floorB)) clear = false;
      } catch (e) {}
      if (clear) { await walkTo(sx, standY, sz, 0, 8000).catch(() => {}); break; }
    }
  }
  // wait briefly for horizontal drift to settle before sending placeBlock
  if (bot.entity && bot.entity.velocity) {
    for (let s = 0; s < 5; s++) {
      const v = bot.entity.velocity;
      if (Math.hypot(v.x || 0, v.z || 0) <= 0.04) break;
      await sleepP(30);
    }
  }
  try { await bot.equip(it, 'hand'); } // mineflayer requires the block in hand before placing
  catch (e) { return { said: `your hands would not take up ${it.name.replace(/_/g, ' ')} (${e && e.message})`, ok: false, count: 0 }; }
  const neighbors = [new Vec3(0, -1, 0), new Vec3(0, 1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  // a neighbor that opens (chest, furnace, crafting table, barrel, anvil, door) would eat the touch meant
  // for the placement: the body crouches around it, and stands tall again after
  const INTERACTABLE = /chest|furnace|crafting|barrel|anvil|\bdoor\b|_door$/;
  const nbInteractive = neighbors.some((n) => {
    try { const nb = bot.blockAt(target.plus(n)); return !!nb && INTERACTABLE.test(String(nb.name || '')); } catch (e) { return false; }
  });
  if (nbInteractive) { try { bot.setControlState('sneak', true); sendSneakAction(true); } catch (e) { logEvent('intent_error', { name: 'place_block', stage: 'sneak', err: String(e && e.message || e) }); } }
  let lastErr = null; let sawFace = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    for (const n of neighbors) {
      const nb = bot.blockAt(target.plus(n));
      if (!nb || nb.name === 'air' || (nb.boundingBox !== 'block' && nb.boundingBox !== 'solid')) continue;
      sawFace = true;
      let threw = null;
      try { await bot.placeBlock(nb, n.scaled(-1)); }
      catch (e) { threw = e; }
      // the world decides: placeBlock can throw after the server placed the block (its wait for the update timed out),
      // so after a throw the place is watched a little longer before it counts as not placed
      const stands = threw ? await waitForWorld(standsNow, CFG.worldConfirmMs, bot, `blockUpdate:${target}`) : standsNow();
      if (stands) {
        if (nbInteractive) { try { bot.setControlState('sneak', false); sendSneakAction(false); } catch (e2) { logEvent('intent_error', { name: 'place_block', stage: 'unsneak', err: String(e2 && e2.message || e2) }); } }
        else { try { bot.setControlState('sneak', false); } catch (e3) {} }
        if (threw) logEvent('place_threw_but_stood', { block: it.name, at: [target.x, target.y, target.z], err: String(threw && threw.message || threw) });
        let said = `${it.name.replace(/_/g, ' ')} now stands at ${target.x},${target.y},${target.z}`;
        if (String(it.name).includes('sign') && text) {
          try { await bot.updateSign(bot.blockAt(target), wrapSignText(String(text))); said += ', carved with your words'; }
          catch (e) { logEvent('intent_error', { name: 'place_block', stage: 'sign_text', err: String(e && e.message || e) }); }
        }
        return { said, ok: true, count: 1 };
      }
      lastErr = threw ? (threw && threw.message) : 'the world did not keep it';
    }
    if (!sawFace) break;
    await sleepP(Math.min(100, CFG.worldConfirmMs));
  }
  if (!sawFace) {
    if (nbInteractive) { try { bot.setControlState('sneak', false); sendSneakAction(false); } catch (e) { logEvent('intent_error', { name: 'place_block', stage: 'unsneak', err: String(e && e.message || e) }); } }
    return { said: `no block face to build on touches ${target.x},${target.y},${target.z}; a block must be set against one that already stands, or against the ground there`, ok: false, count: 0 };
  }
  if (nbInteractive) { try { bot.setControlState('sneak', false); sendSneakAction(false); } catch (e) { logEvent('intent_error', { name: 'place_block', stage: 'unsneak', err: String(e && e.message || e) }); } }
  return { said: `your hands did not set ${name.replace(/_/g, ' ')} there; ${lastErr}`, ok: false, count: 0 };
}
// a sign holds four lines of fifteen characters: the words are laid onto them whole where they fit,
// cut at a space, never longer than the wood can carry (what does not fit falls away, said so)
function wrapSignText(text) {
  const MAXL = 15, MAXLN = 4;
  const lines = [];
  let rest = String(text || '').replace(/\s+/g, ' ').trim();
  while (rest.length && lines.length < MAXLN) {
    if (rest.length <= MAXL) { lines.push(rest); rest = ''; break; }
    let cut = -1;
    for (let i = MAXL; i > 0; i--) { if (/\s/.test(rest[i])) { cut = i; break; } }
    if (cut <= 0) cut = MAXL;
    lines.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  return lines; // no padding: lines left blank stay blank
}
// a container whose window never opens would hang the hands for six minutes; every open waits here instead
function openWithTimeout(promise, label) {
  let t;
  const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(label + ' would not open')), CFG.windowTimeoutMs); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}
async function openBlockContainer(blk, p) {
  const n = blk.name;
  try {
    if (n.includes('furnace') || n.includes('smoker')) {
      const f = await openWithTimeout(bot.openFurnace(blk), 'the furnace');
      const inS = f.inputItem() ? `inside sits ${f.inputItem().count} ${f.inputItem().name.replace(/_/g, ' ')}; ` : 'it is empty inside; ';
      const fuS = f.fuelItem() ? `burning on ${f.fuelItem().count} ${f.fuelItem().name.replace(/_/g, ' ')}` : 'no fuel burns';
      let did = '';
      try {
        if (p.put_item) { const it = findInvItem(String(p.put_item).toLowerCase()); if (it) { await f.putInput(it.type, null, Math.min(it.count, p.put_count || 1)); did = ' you set more inside;'; } }
        if (p.fuel) { const it = findInvItem(String(p.fuel).toLowerCase()); if (it) { await f.putFuel(it.type, null, Math.min(it.count, p.fuel_count || 1)); did = ' you fed it fuel;'; } }
        if (p.take_item) { await f_takeOutput(f, p); did = ' you took what was ready;'; }
      } catch (e) {}
      f.close();
      return { said: `you worked the ${n.replace(/_/g, ' ')}: ${inS}${fuS}.${did}` };
    }
    if ((n.includes('chest') && !n.includes('ender')) || n.includes('barrel') || n.includes('shulker')) {
      const c = await openWithTimeout(bot.openChest(blk), 'the chest');
      const inside = c.items().map(i => `${i.count} ${i.name.replace(/_/g, ' ')}`).join(', ');
      let did = '';
      try {
        if (p.put_item) {
          const it = findInvItem(String(p.put_item).toLowerCase());
          if (it) { await c.deposit(it.type, null, Math.min(it.count, p.put_count || 1)); did = ` you set ${Math.min(it.count, p.put_count || 1)} ${(it.name || p.put_item).replace(/_/g, ' ')} inside;`; }
        }
        if (p.take_item) {
          const want = String(p.take_item).toLowerCase();
          const there = c.items().find(i => i.name === want || i.name.includes(want));
          if (there) { await c.withdraw(there.type, null, Math.min(there.count, p.take_count || 1)); did += ` you took ${Math.min(there.count, p.take_count || 1)} ${there.name.replace(/_/g, ' ')};`; }
        }
      } catch (e) {}
      c.close();
      return { said: `you opened the ${n.replace(/_/g, ' ')}: ${inside || 'nothing inside'}.${did}` };
    }
    if (n.includes('bed')) {
      if (!isNight()) return { said: 'it is not night; sleep pulls at you but the sun holds your eyes' };
      pushResult('your eyes close on a bed');
      await Promise.race([bot.sleep(blk), new Promise((_, rej) => setTimeout(() => rej(new Error('sleep would not take')), 600000))]);
      return { said: 'you slept; it is a new day' };
    }
    if (n.includes('anvil')) {
      const a = await openWithTimeout(bot.openAnvil(blk), 'the anvil');
      let did = '';
      try {
        const nm = p.combine_name ? String(p.combine_name).slice(0, 50) : undefined;
        if (p.combine_with) {
          const one = findInvItem(String(p.put_item || '').toLowerCase());
          const two = findInvItem(String(p.combine_with).toLowerCase());
          if (one && two) { await a.combine(one, two, nm); did = ` you worked the anvil with ${one.name.replace(/_/g, ' ')} and ${two.name.replace(/_/g, ' ')}${nm ? ', and named it ' + nm : ''}`; }
          else did = ' you did not carry both things to combine;';
        } else if (p.put_item) {
          const one = findInvItem(String(p.put_item).toLowerCase());
          if (one) { await a.combine(one, nm); did = ` you worked the anvil with ${one.name.replace(/_/g, ' ')}${nm ? ', and named it ' + nm : ''}`; }
          else did = ' you did not carry it;';
        } else did = ' give put_item (and combine_with) to say what to work;';
      } catch (e) { did = ` the anvil refused: ${e && e.message}`; }
      try { a.close(); } catch (e) {}
      return { said: `you stood at the ${n.replace(/_/g, ' ')}.${did}` };
    }
    if (n.includes('enchant')) {
      const et = await openWithTimeout(bot.openEnchantmentTable(blk), 'the table');
      let did = '';
      try {
        if (p.put_item) {
          const it = findInvItem(String(p.put_item).toLowerCase());
          const lapis = findInvItem('lapis');
          if (it) {
            await et.putTargetItem(it);
            if (lapis) { try { await et.putLapis(lapis); } catch (e) {} }
            did = ` you offered your ${it.name.replace(/_/g, ' ')}${lapis ? ' with lapis' : ', though you carry no lapis'};`;
          } else did = ' you did not carry it;';
        }
        const lv = (et.enchantments || []).map((x, i) => `${i} requires level ${x.level}`).join(', ');
        if (p.take_item !== undefined) {
          const choice = parseInt(p.take_item, 10);
          if (!isNaN(choice) && choice >= 0 && choice <= 2) {
            const out = await et.enchant(choice);
            did = ` you took enchantment ${choice}${out ? ', the ' + out.name.replace(/_/g, ' ') + ' came away' : ''};`;
          } else did = ' take_item must be a choice 0 to 2;';
        } else did += ` it offers: ${lv || 'nothing yet'}. take_item picks one (0 to 2);`;
      } catch (e) { did = ` it refused: ${e && e.message}`; }
      try { et.close(); } catch (e) {}
      return { said: `you stood at the ${n.replace(/_/g, ' ')}.${did}` };
    }
    // every other container in the world opens the same way at the window level:
    // brewing stands, dispensers, hoppers and their kinds. Slot meanings belong to each kind.
    try {
      await bot.activateBlock(blk);
      const win = await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('it would not open')), 5000);
        bot.once('windowOpen', (w) => { clearTimeout(t); res(w); });
      });
      const inside = win.items().map(i => `${i.count} ${i.name.replace(/_/g, ' ')}`).join(', ');
      let did = '';
      try {
        if (p.put_item) {
          const it = findInvItem(String(p.put_item).toLowerCase());
          if (it) {
            const n2 = Math.min(it.count, p.put_count || 1);
            await win.deposit(it.type, null, n2);
            did = ` you set ${n2} ${it.name.replace(/_/g, ' ')} inside;`;
          }
        }
        if (p.take_item) {
          const want2 = String(p.take_item).toLowerCase();
          const there = win.items().find(i => i.name === want2 || i.name.includes(want2));
          if (there) {
            const n2 = Math.min(there.count, p.take_count || 1);
            await win.withdraw(there.type, null, n2);
            did += ` you took ${n2} ${there.name.replace(/_/g, ' ')};`;
          }
        }
      } catch (e2) { did = ' your hands did not manage the exchange;'; }
      try { win.close(); } catch (e3) {}
      return { said: `you opened the ${n.replace(/_/g, ' ')}: ${inside || 'nothing inside'}.${did}` };
    } catch (e) {
      try { const w2 = bot.currentWindow(); if (w2) w2.close(); } catch (e3) {}
      return { said: `you touched the ${n.replace(/_/g, ' ')}${e && e.message ? ` (${e.message})` : ''}` };
    }
  } catch (e) {
    return { said: `it did not answer your touch (${e && e.message})` };
  }
}
async function f_takeOutput(f, p) {
  const out = f.outputItem();
  if (out) await f.takeOutput(out.type, null, Math.min(out.count, p.take_count || 1));
}
async function aimBow(e) {
  const me = pos();
  const dx = e.position.x - me.x, dy = (e.position.y + 0.8) - (me.y + 1.5), dz = e.position.z - me.z;
  const dh = Math.hypot(dx, dz);
  const v = 59.1, g = 20;
  const disc = v * v * v * v - g * (g * dh * dh + 2 * dy * v * v);
  let pitch;
  if (disc < 0) pitch = -Math.PI / 4;
  else {
    const root = Math.sqrt(disc);
    const t1 = (v * v - root) / (g * dh);
    const t2 = (v * v + root) / (g * dh);
    pitch = -Math.atan(Math.min(Math.abs(t1), Math.abs(t2)));
  }
  // yaw follows the same convention as facingWord and the dash: the forward vector is
  // (-sin(yaw), cos(yaw)), so yaw = atan2(-dx, dz). The old mirrored sign looked away.
  const yaw = Math.atan2(-dx, dz);
  await bot.look(yaw, pitch, true);
}
async function dash(dvec, dist) {
  const me = pos();
  const yawReal = Math.atan2(-dvec[0], dvec[1]);
  await bot.look(yawReal, 0, true);
  bot.setControlState('forward', true);
  bot.setControlState('sprint', true);
  bot.setControlState('jump', false); // a sprint-jump is taken only when the ground ahead is sure
  const myToken = state.runToken;
  const t0 = Date.now();
  const budgetMs = dist * 350 + 6000;
  let lastPos = floorPos(); let lastMove = Date.now();
  let outOfBreath = false;
  // solid ground ahead and below: a block at feet level or one below, within two steps of the dash
  const groundAhead = () => {
    try {
      const here = floorPos();
      for (const dd of [1, 2]) {
        const fx = here.x + Math.round(-Math.sin(yawReal) * dd), fz = here.z + Math.round(Math.cos(yawReal) * dd);
        const at = bot.blockAt(new Vec3(fx, here.y, fz));
        if (at && at.boundingBox === 'block') return true;
        const below = bot.blockAt(new Vec3(fx, here.y - 1, fz));
        if (below && below.boundingBox === 'block') return true;
        const below2 = bot.blockAt(new Vec3(fx, here.y - 2, fz));
        if (below2 && below2.boundingBox === 'block') return true;
      }
      return false;
    } catch (e) { return true; } // eyes fail: the legs keep to old courage
  };
  try {
    while (Date.now() - t0 < budgetMs) {
      if (state.runToken !== myToken) return { said: `your dash was cut short; you stopped near ${floorPos().x}, ${floorPos().y}, ${floorPos().z}` };
      await new Promise(r => setTimeout(r, 150));
      const now = floorPos();
      // sprinting burns food: below 6 the legs keep walking strength and stop straining
      if (Number.isFinite(bot.food) && bot.food <= 6) {
        bot.setControlState('sprint', false);
        if (!outOfBreath) { outOfBreath = true; pushResult('your breath ran short (food 6 of 20); your legs stopped sprinting'); }
      }
      // no solid ground ahead or below: no blind sprint-jump off a cliff; the dash walks to the edge and stops
      if (!groundAhead()) {
        return { said: `the ground fell away ahead of you; you stopped at the edge, at ${now.x}, ${now.y}, ${now.z}` };
      }
      try { bot.setControlState('jump', true); } catch (e) {}
      const gone = Math.hypot(now.x - me.x, now.z - me.z);
      if (gone >= dist) {
        return { said: `you ran about ${Math.round(gone)} blocks and stopped at ${now.x}, ${now.y}, ${now.z}` };
      }
      if (now.x === lastPos.x && now.z === lastPos.z) {
        if (Date.now() - lastMove > 2500) { bot.setControlState('jump', false); return { said: `you ran into something you could not pass and stopped at ${now.x}, ${now.y}, ${now.z}` }; }
      } else { lastMove = Date.now(); lastPos = now; }
    }
    return { said: `your dash slowed and you stopped at ${floorPos().x}, ${floorPos().y}, ${floorPos().z}` };
  } finally {
    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);
    bot.setControlState('jump', false);
  }
}

// ---------- intent dispatch ----------
// ctx is the queue item being run (origin, think id, decision time travel into the logs); speech reads it, never state.currentAction
// Riding: mineflayer turns its own physics off on 'mount' (physics.js: bot.on('mount', () => { shouldUsePhysics = false })),
// and while it is off bot.look and bot.lookAt never resolve (mineflayer issue 4222, open on 4.39). Every act that waits
// on them (digging, placing, activating a block or a creature) or that walks would then hang until the action deadline.
// These acts are refused while the body rides. jump (it makes a mount leap), speech, eating, equipping, dropping and the
// rest do not look or walk and still run.
const RIDING_REFUSED = new Set(['go_to', 'mine', 'place_block', 'build', 'swing', 'give_item', 'interact_with', 'collect',
  'look', 'run', 'sleep', 'swim', 'run_away_from', 'go_toward', 'explore']);
function ridingRefusal(name, args) {
  if (!bot.vehicle) return null;
  let refuse = RIDING_REFUSED.has(name);
  if (name === 'use_held' && args && args.target) refuse = true; // on a creature or a block: it looks first
  if (name === 'craft') { // with a crafting table near, the body opens it, which looks first
    try { const t = reg().blocksByName.crafting_table; refuse = !!(t && (bot.findBlocks({ matching: t.id, maxDistance: 5, count: 1 }) || []).length); }
    catch (e) { logEvent('intent_error', { name, stage: 'riding_check', err: String(e && e.message || e) }); }
  }
  if (!refuse) return null;
  logEvent('riding_refused', { name, vehicle: entityLabel(bot.vehicle) });
  return { said: `you are riding ${entityLabel(bot.vehicle)}; dismount first`, ok: false, count: 0 };
}
async function runIntent(name, args, ctx) {
  const fn = INTENTS[name];
  if (!fn) return { said: `your body has no way to do "${name}"`, ok: false };
  const riding = ridingRefusal(name, args || {});
  if (riding) return riding;
  try { return await fn(args || {}, ctx || null); }
  catch (e) {
    try { abortCurrent(); } catch (e2) { logEvent('abort_error', { stage: 'intent_threw', err: String(e2 && e2.message || e2) }); }
    return { said: `your body failed: ${String(e && e.message || e).slice(0, 160)}`, threw: true };
  }
}

// ---------- the queue pump ----------
function pump() {
  if (state.executing || state.dead) return;
  state.executing = true;
  (async () => {
    while (state.queue.length && !state.dead) {
      const a = state.queue.shift();
      // an act decided for a body that has since died never runs on the new one (life = deaths counted when it was decided)
      if (a.life !== undefined && a.life !== state.deathCount) {
        logEvent('dropped_pre_death', { stage: 'pump', ...actRecord(a) });
        continue;
      }
      state.currentAction = a;
      const t0 = Date.now();
      const tokenAtStart = state.runToken; // changed by the end = something pulled the body away (an order, the deadline, a death)
      const p = runIntent(a.name, a.args, a);
      p.catch((e) => logEvent('intent_late_error', { name: a.name, err: String(e && e.message || e) })); // an act that outran its deadline may settle later on its own; nothing may treat that as unhandled
      let r = await Promise.race([p, new Promise(res => setTimeout(() => res({ __deadline: true }), CFG.actionDeadlineMs))]);
      // an intent that returned nothing (undefined, null, not an object) must not stop the pump
      if (!r || typeof r !== 'object') {
        logEvent('intent_error', { name: a.name, stage: 'no_result', got: r === undefined ? 'undefined' : String(r) });
        r = { said: `your body did "${a.name}" but could not tell what came of it` };
      }
      const timedOut = !!r.__deadline;
      if (timedOut) {
        try { abortCurrent(); } catch (e) { logEvent('abort_error', { stage: 'deadline', err: String(e && e.message || e) }); }
        // a body that rides has no physics in mineflayer, so whatever hung may hang again: the deadline also dismounts
        if (bot.vehicle) {
          try { const v = entityLabel(bot.vehicle); bot.dismount(); logEvent('dismounted_at_deadline', { name: a.name, vehicle: v }); }
          catch (e) { logEvent('abort_error', { stage: 'deadline_dismount', err: String(e && e.message || e) }); }
        }
        logEvent('intent_timeout', { name: a.name, age_ms: Date.now() - t0 });
        r = { said: 'your body could not finish that in time; it stands at rest and your hands are yours again' };
      }
      state.currentAction = null;
      if (!r.discarded) logAct(a, t0, r, { path: 'queue', timed_out: timedOut, pulled_away: !timedOut && !r.threw && state.runToken !== tokenAtStart });
      // words held back because the body died while they waited (the event is logged where they were held)
      if (!r.discarded) pushResult((a.reflex ? '[standing order] ' : a.scroll ? `[scroll step ${a.scroll}] ` : '') + r.said);
      // the "last thing" wake comes only after its result is recorded (and after any words it spoke have gone out),
      // so the observation it builds already holds them. No such wake between a death and the respawn wake.
      if (state.queue.length === 0 && !state.thinking && !inDeathWindow()) {
        wake('your body has finished the last thing you asked of it');
      }
    }
    state.executing = false;
  })().catch(e => { state.executing = false; logEvent('pump_error', { err: String(e) }); });
}

// ---------- think ----------
// The heard and news lines an observation showed count as seen only when the mind answered. After a model error, a
// crash, or an answer thrown away because the body died meanwhile, they are new again for the next observation, and the
// results that observation showed are given back to state.results.
async function think(reason) {
  const marks = [];
  const outcome = { answered: false, results: [] }; // results: what the observation took out of state.results
  try { return await thinkWith(reason, marks, outcome); }
  finally {
    for (const x of marks) { x.showing = false; if (outcome.answered) x.shown = true; }
    if (!outcome.answered && marks.length) logEvent('shown_reverted', { think_id: state.thinkSeq, heard_ids: marks.filter(x => x.from !== undefined).map(x => x.id), news_ids: marks.filter(x => x.from === undefined).map(x => x.id) });
    if (!outcome.answered) restoreResults(outcome.results, state.thinkSeq);
  }
}
async function thinkWith(reason, marks, outcome) {
  const thinkId = ++state.thinkSeq;
  const lifeAtStart = state.deathCount; // deaths counted when this thought began: a death while it runs voids its answer
  const obs = buildObservation(reason, marks, outcome.results);
  const messages = [];
  const notes = readNotes();
  const notesRole = String(process.env.DARWIN_NOTES_ROLE || CFG.notesRole || 'system').toLowerCase();
  if (notes.trim().length) {
    if (notesRole === 'user') {
      messages.push({ role: 'user', content: `Notes on the paper you carry (reference memory, editable anytime):\n${notes}\n\n---\n${obs}` });
    } else {
      messages.push({ role: 'system', content: notes });
      messages.push({ role: 'user', content: obs });
    }
  } else {
    messages.push({ role: 'user', content: obs });
  }
  const t0 = Date.now();
  appendJsonl(turnsFile, { ts: t0, run_id: RUN_ID, phase: 'request', think_id: thinkId, wake: reason, notes_chars: notes.length, obs, notes });
  const effort = state.deliberateNext ? 'max' : CFG.effort; // the mind buys its own depth with the deliberate verb
  state.deliberateNext = false;
  const res = await llmCall(messages, ACTIVE_TOOLS, effort, { onController: (ac) => { state.thinkAbort = ac; } });
  const decidedTs = Date.now(); // the moment the mind's answer arrived: when its acts were decided
  const voided = state.deathCount !== lifeAtStart; // the body died while this thought ran
  appendJsonl(turnsFile, {
    ts: t0, run_id: RUN_ID, phase: 'response', think_id: thinkId, decided_ts: decidedTs, dur_ms: decidedTs - t0, wake: reason, notes_chars: notes.length, effort,
    discarded_after_death: voided, aborted_by_death: !!res.abortedByDeath,
    obs, reasoning: res.reasoning || '', content: res.content || '',
    tool_calls: res.toolCalls || [], usage: res.usage || null, error: res.error || null,
  });
  // the body died while the mind was thinking: these acts were decided for the body that fell. They are logged
  // in full and thrown away; nothing is superseded and nothing is queued. The respawn wake follows. A call the death
  // handler cut off is logged the same way (no tool calls, aborted_by_death: true).
  if (voided) {
    logEvent('think_discarded_after_death', {
      think_id: thinkId, started_ts: t0, decided_ts: decidedTs, deaths_at_start: lifeAtStart, deaths_now: state.deathCount,
      aborted_by_death: !!res.abortedByDeath, error: res.error || null,
      tool_calls: (res.toolCalls || []).map(tc => {
        let args = null;
        try { args = tc.args ? JSON.parse(tc.args) : {}; } catch (e) { return { name: tc.name, args_raw: tc.args || '', parse_error: String(e && e.message || e) }; }
        return { name: tc.name, args };
      }),
    });
    return 0;
  }
  if (res.error) {
    logEvent('think_error', { err: res.error });
    return 0;
  }
  outcome.answered = true;
  const fresh = [];
  for (const tc of res.toolCalls || []) {
    let args = {};
    try { args = tc.args ? JSON.parse(tc.args) : {}; } catch (e) {
      logEvent('tool_call_invalid', { think_id: thinkId, name: tc.name, why: 'arguments are not JSON', args_raw: tc.args || '', queued: false });
      // the words whole: a cut at 120 characters cut sooner for a longer name inside them (a hearer, a place)
      pushResult(`you meant to ${tc.name} but your words for it would not shape: ${String(tc.args || '')}`);
      continue;
    }
    const problems = toolCallProblems(tc.name, args);
    if (problems) logEvent('tool_call_invalid', { think_id: thinkId, name: tc.name, args, ...problems, queued: true });
    fresh.push({ name: tc.name, args, origin: 'mind', think_id: thinkId, decided_ts: decidedTs, ts: decidedTs, life: lifeAtStart });
  }
  // a think that gives new acts replaces the mind's earlier acts that have not started yet
  let superseded = 0;
  if (fresh.length) {
    const { kept, dropped } = supersedeQueue(state.queue, CFG.supersedeKeep);
    if (dropped.length) {
      state.queue.splice(0, state.queue.length, ...kept);
      for (const a of dropped) {
        logEvent('superseded', { ...actRecord(a), by_think_id: thinkId, age_ms: a.ts ? decidedTs - a.ts : null });
      }
      superseded = dropped.length;
      pushResult(setAsideLine(dropped, CFG.queueListMax));
    }
    state.queue.push(...fresh);
  }
  const n = fresh.length;
  if (n === 0 && !(res.toolCalls || []).length && res.content && String(res.content).trim()) {
    pushResult('your words stayed inside your head (no tool was called, so your body did nothing and nobody heard you); call a tool or say to act');
  }
  logEvent('think', { think_id: thinkId, actions: n, superseded, dur_ms: Date.now() - t0, reasoning_chars: (res.reasoning || '').length, content_chars: (res.content || '').length });
  return n;
}
// fit held reasons to the cap; a waiting respawn wake is never the one that falls away (it may make one more than the cap)
function fitHeld(parts) {
  const f = fitReasons(parts, CFG.reasonMaxParts);
  const rr = state.respawnPending ? state.respawnReason : null;
  if (rr && parts.includes(rr) && !f.kept.includes(rr)) { f.kept.unshift(rr); f.dropped -= 1; }
  return f;
}
// a reason that cannot start a thought now is held whole; only the oldest whole reasons fall away when they no longer fit
function holdReason(reason) {
  const f = fitHeld([...state.pendingReasons, reason]);
  state.pendingReasons = f.kept; state.pendingDropped += f.dropped;
}
function wake(reason) {
  if (state.dead) return;
  // while the mind thinks, and from a death until the respawn wake, reasons wait (the respawn wake carries them)
  if (state.thinking || inDeathWindow()) { holdReason(reason); return; }
  startThink(reason);
}
// start one thought from the held reasons plus reason (reason null: the held reasons alone)
function startThink(reason) {
  const parts = (reason === null || reason === undefined) ? state.pendingReasons.slice() : [...state.pendingReasons, reason];
  if (!parts.length) return;
  const f = fitHeld(parts);
  const reason2 = joinReasons(f.kept, state.pendingDropped + f.dropped);
  state.pendingReasons = []; state.pendingDropped = 0; state.respawnPending = false; state.respawnReason = null;
  state.thinking = true;
  (async () => {
    let n = 0;
    try { n = await think(reason2); }
    catch (e) { logEvent('think_crash', { err: String(e && e.message || e) }); }
    finally {
      state.thinking = false;
      state.lastThinkEnd = Date.now();
      state.emptyStreak = n > 0 ? 0 : state.emptyStreak + 1;
      pump();
      deliverHeldReasons();
    }
  })();
}
// what to do with reasons that arrived while the mind was thinking, once it is free again. Pure, for the offline test.
//   'now'          think again with them at once, whatever the body is doing: the same as a reason that arrives
//                  while the mind is free, which wakes it at once (a busy body never made such a reason wait)
//   'wait_idle'    two thinks in a row queued nothing: they wait for the idle wake, or for the "last thing" wake when
//                  the body is busy, so a model that keeps answering with nothing (or keeps failing) never thinks nonstop
//   'wait_respawn' the body is between death and respawn: the respawn wake carries them
function heldReasonsPlan(s) {
  if (!s.pending || s.thinking) return 'none';
  if (s.deathWindow) return 'wait_respawn';
  if (s.respawnPending) return 'now'; // the respawn wake always reaches the mind, whatever the body is doing
  if (s.emptyStreak >= 2) return 'wait_idle';
  return 'now';
}
function deliverHeldReasons() {
  const plan = heldReasonsPlan({
    pending: state.pendingReasons.length, thinking: state.thinking, deathWindow: inDeathWindow(),
    respawnPending: state.respawnPending, bodyBusy: state.queue.length > 0 || state.executing, emptyStreak: state.emptyStreak,
  });
  if (plan === 'none') return;
  if (plan !== 'now') { logEvent('reasons_held', { plan, count: state.pendingReasons.length, empty_streak: state.emptyStreak, body_busy: state.queue.length > 0 || state.executing }); return; }
  // on the next turn of the event loop, never inside this finally: no recursion, and a newer wake may take them first
  setTimeout(() => {
    if (state.thinking || state.dead || inDeathWindow() || !state.pendingReasons.length) return;
    startThink(null);
  }, 0);
}

// ---------- standing order engine ----------
const WAKE_CONDITIONS = new Set(['entity_near', 'health_below', 'food_below', 'air_below', 'heard_from']);
const SPEECH_ACTS = new Set(['say', 'whisper', 'teach']); // acts that only speak: as standing orders they never interrupt the body
function gaugeWorsened(o) {
  const c = o.when || {};
  if (c._fireVal === undefined) return false;
  if (c.condition === 'health_below') return bot.health < c._fireVal - 0.5;
  if (c.condition === 'food_below') return bot.food < c._fireVal - 0.5;
  if (c.condition === 'air_below') { const a = airGauge(); return a !== null && a < c._fireVal - 0.5; }
  if (c.condition === 'item_below') return invCount(c.item || '') < c._fireVal - 0.5;
  return false;
}
const orderLastFire = new WeakMap(); // order -> when it last fired (kept off the order so it is not written to disk)
// an order whose condition throws would log every tick (4 times a second): each order logs each distinct error once
const orderErrorsSeen = new WeakMap(); // order -> Set of "stage: message" already logged
function logOrderError(o, i, stage, e) {
  const err = String(e && e.message || e);
  if (firstSighting(orderErrorsSeen, o, stage + ': ' + err)) logEvent('order_error', { stage, order: i + 1, err, note: 'logged once per order and message' });
}
const orderHeldLogged = new WeakSet(); // orders whose fire is being held (logged once per hold)
const orderLastItem = new WeakMap(); // order -> the act item its last fire made
const reflexSpeechPending = new Set(); // speech items of standing orders waiting on, or running on, the reflex speech path
// is this act still to run or running: in the queue, the pump's current act, or on the reflex speech path
function actPending(item) { return !!item && (state.queue.includes(item) || state.currentAction === item || reflexSpeechPending.has(item)); }
// why an order whose condition holds must not fire yet (null: it may fire). Pure, for the offline test.
//   its previous fire's act is still queued or running: firing again would abort that very act (a moving order aborts
//   what runs) or stack a second copy behind it;
//   a speech-only order (it does not protect the body) also keeps the least interval since its last fire.
function orderHoldWhy(prevPending, speechOnly, sinceLastMs, minIntervalMs) {
  if (prevPending) return 'own act still queued or running';
  if (speechOnly && sinceLastMs < minIntervalMs) return 'least interval for a speech order';
  return null;
}
// standing-order speech runs on its own path, one line after another (so the least gap between reflex lines holds),
// beside whatever the body is doing. Same gate, same emit event and origin as before; the context is the order's own item.
let reflexSpeechChain = Promise.resolve();
function queueReflexSpeech(item) {
  reflexSpeechPending.add(item);
  reflexSpeechChain = reflexSpeechChain
    .then(() => runReflexSpeech(item))
    .catch((e) => logEvent('reflex_speech_error', { ...actRecord(item), err: String(e && e.message || e) }))
    .finally(() => reflexSpeechPending.delete(item));
}
async function runReflexSpeech(item) {
  const t0 = Date.now();
  let r;
  // called directly, not through runIntent: a failure here must not abort the body's running act
  try { r = await INTENTS[item.name](item.args || {}, item); }
  catch (e) {
    logEvent('reflex_speech_error', { ...actRecord(item), err: String(e && e.message || e) });
    r = { said: `your body failed: ${String(e && e.message || e).slice(0, 160)}` };
  }
  if (r && r.discarded) return; // the body died before the words left; logged where they were held
  if (!r || typeof r !== 'object') {
    logEvent('intent_error', { name: item.name, stage: 'no_result', got: r === undefined ? 'undefined' : String(r) });
    r = { said: `your body did "${item.name}" but could not tell what came of it` };
  }
  logAct(item, t0, r, { path: 'reflex_speech', timed_out: false, pulled_away: false });
  pushResult('[standing order] ' + r.said);
}
function orderTick() {
  if (state.dead || !bot.entity) return;
  // from a death until the respawn wake no order fires: a health_below order would otherwise fire at health 0 and
  // its act would run on the respawned body. Conditions are judged again on the new body after the respawn wake.
  if (inDeathWindow()) return;
  for (let i = 0; i < state.orders.length; i++) {
    const o = state.orders[i];
    if (!o.armed) {
      try {
        if (!evalCondition(o.when)) o.armed = true;
        // a fresh wound or a newly empty pocket re-arms the reflex, but not again within the cool-down after it fired
        else if (gaugeWorsened(o) && Date.now() - (orderLastFire.get(o) || 0) >= CFG.orderRearmCooldownMs) o.armed = true;
      } catch (e) { logOrderError(o, i, 'rearm', e); o.armed = true; }
      continue;
    }
    let fire = false;
    try { fire = evalCondition(o.when); } catch (e) { logOrderError(o, i, 'eval', e); fire = false; }
    if (!fire) { orderHeldLogged.delete(o); continue; }
    // an order whose last act is still queued or running does not fire again (a moving order would abort its own act);
    // a speech order also keeps the least interval. Held, it stays armed and fires once the hold ends, if the condition
    // still holds then. A moving order whose act has ended fires again at once: a flee must not wait.
    const speechOnly = SPEECH_ACTS.has(o.then.name);
    const sinceLast = Date.now() - (orderLastFire.get(o) || 0);
    const holdWhy = orderHoldWhy(actPending(orderLastItem.get(o)), speechOnly, sinceLast, CFG.orderMinIntervalMs);
    if (holdWhy) {
      if (!orderHeldLogged.has(o)) { orderHeldLogged.add(o); logEvent('order_fire_held', { order: i + 1, why: holdWhy, since_last_ms: sinceLast, min_interval_ms: speechOnly ? CFG.orderMinIntervalMs : null }); }
      continue;
    }
    orderHeldLogged.delete(o);
    o.armed = false;
    orderLastFire.set(o, Date.now());
    if (o.when.condition === 'health_below') o.when._fireVal = bot.health;
    if (o.when.condition === 'food_below') o.when._fireVal = bot.food;
    if (o.when.condition === 'air_below') { const a = airGauge(); if (a !== null) o.when._fireVal = a; }
    if (o.when.condition === 'item_below') o.when._fireVal = invCount(o.when.item || '');
    const firedTs = Date.now();
    const item = { name: o.then.name, args: o.then.args, reflex: true, origin: 'reflex', order: i + 1, think_id: null, decided_ts: firedTs, ts: firedTs, life: state.deathCount };
    orderLastItem.set(o, item);
    // an order that moves the body interrupts what the body is doing; an order that only speaks does not
    if (!speechOnly) { abortCurrent(); state.queue.unshift(item); }
    pushResult(`[standing order ${i + 1}] "${o.when_text}" just happened; your body: "${o.then_text}"`);
    if (WAKE_CONDITIONS.has(o.when.condition)) {
      wake(`standing order ${i + 1} fired: "${o.when_text}"`);
    }
    if (speechOnly) queueReflexSpeech(item); // its own path: the running act, the queue and the run token are left alone
    else pump(); // the reflex runs NOW, mid-thought, before anything else the body is doing
    break; // one reflex per tick
  }
}
setInterval(orderTick, CFG.orderTickMs);
// the body's own reflexes: a slow tick for armor and hunger, an instant one for danger.
// The hurt hook fires between the wound and the mind's wake: armor goes on, and if the wound was
// mortal the flee/eat of the survival tick is the only thing that could still save the body.
setInterval(() => { try { reflexTick(); } catch (e) { reflexLog({ stage: 'tick_outer', err: String(e && e.message || e) }); } }, 4000);
bot.on('entityHurt', (entity, source) => {
  try {
    if (!entity || !bot.entity || entity.id !== bot.entity.id) return;
    setTimeout(() => { try { reflexTick(); } catch (e) { reflexLog({ stage: 'hurt_outer', err: String(e && e.message || e) }); } }, 50);
  } catch (e) { reflexLog({ stage: 'hurt_hook', err: String(e && e.message || e) }); }
});
function evalCondition(c) {
  switch (c.condition) {
    case 'entity_near': return !!findEntity(c.kind, c.within_blocks || 16);
    case 'health_below': return bot.health <= (c.value !== undefined ? c.value : (c.n !== undefined ? c.n : 0));
    case 'food_below': return bot.food <= (c.value !== undefined ? c.value : (c.n !== undefined ? c.n : 0));
    case 'air_below': { const a = airGauge(); return a !== null && a <= (c.value !== undefined ? c.value : (c.n !== undefined ? c.n : 0)); }
    case 'item_below': return invCount(c.item || '') <= (c.count !== undefined ? c.count : 0);
    case 'is_night': return isNight();
    case 'is_day': return !isNight();
    case 'heard_contains': {
      const t = String(c.contains || '').toLowerCase();
      return othersHeard(state.heard).slice(-4).some(h => h.text.toLowerCase().includes(t));
    }
    case 'heard_from':
      return othersHeard(state.heard).slice(-4).some(h => heardFromMatch(h, c.who, c.contains));
    case 'near_block': {
      const b = reg().blocksByName[String(c.block || '').toLowerCase()] ||
        Object.values(reg().blocksByName).find(x => x.name.includes(String(c.block || '').toLowerCase()));
      if (!b) return false;
      const f = bot.findBlocks({ matching: b.id, maxDistance: c.within_blocks || 8, count: 1 });
      return !!(f && f.length);
    }
    case 'every_n_seconds': {
      const n = Math.max(1, parseInt(c.n || 60, 10));
      const now = Date.now();
      if (!c._last) { c._last = now; return true; }
      if (now - c._last >= n * 1000) { c._last = now; return true; }
      return false;
    }
    default: return false;
  }
}

// ---------- perception ----------
function hearFrom(username, text, kind) {
  if (!username || username === CFG.name) return;
  // voices carry only so far
  let speaker = null;
  for (const id in bot.entities) {
    const e = bot.entities[id];
    if (e && e.username === username) { speaker = e; break; }
  }
  if (kind === 'say') {
    if (!speaker) { logEvent('heard_dropped', { from: username, text, why: 'out of earshot' }); return; }
    if (speaker.position.distanceTo(pos()) > effectiveHearRange()) { logEvent('heard_dropped', { from: username, text, why: 'too far' }); return; }
  }
  const entry = addHeard({ from: username, text, kind, ts: Date.now(), dist: speaker && speaker.position ? Math.round(speaker.position.distanceTo(pos())) : null });
  logEvent('heard', { id: entry.id, from: username, text, kind, dist: entry.dist });
  if (kind === 'whisper' || kind === 'teaching') {
    entry.reasoned = true;
    wake(`a voice reached only you: ${username} ${kind === 'teaching' ? 'taught you' : 'whispered'}: "${text}"`);
  } else {
    if (state.chatTimer) clearTimeout(state.chatTimer);
    const cool = parseInt(process.env.DARWIN_CHAT_WAKE_COOLDOWN_MS || String(CFG.chatWakeCooldownMs || 0), 10);
    const rem = (cool > 0 && state.lastChatWakeTs > 0) ? Math.max(0, cool - (Date.now() - state.lastChatWakeTs)) : 0;
    const delay = Math.max(CFG.chatDebounceMs, rem);
    state.chatTimer = setTimeout(() => {
      // only lines the mind has not yet been shown or woken for; if a think already showed them, no wake is owed
      const cr = chatWakeReason(state.heard, CFG.chatReasonLines, CFG.reasonMaxChars);
      if (!cr) { logEvent('chat_wake_skipped', { why: 'every line already shown' }); return; }
      for (const h of cr.used) h.reasoned = true;
      state.lastChatWakeTs = Date.now();
      wake(cr.reason);
    }, delay);
  }
}
bot.on('chat', (username, message) => hearFrom(username, message, 'say'));

// vanilla broadcasts every death to every player; a body hears it if the death was within earshot.
// A death it hears goes to its news, never to what was said: it is not speech, and standing orders do not listen to it.
bot.on('message', (cm, pos_) => {
  try {
    // by the translate key when the message has one, else by the English patterns (the first word on the tab list)
    const d = classifyDeathMessage(cm, Object.keys(bot.players || {}));
    if (!d) return;
    if (d.who === CFG.name) return; // my own death arrives later via the death event
    // earshot, as for speech: the one who died must stand within hearing range of this body
    let body = null;
    for (const id in bot.entities) {
      const e = bot.entities[id];
      if (e && e.username === d.who) { body = e; break; }
    }
    const dist = body && body.position ? body.position.distanceTo(pos()) : null;
    if (dist === null || dist > effectiveHearRange()) {
      logEvent('news_dropped', { who: d.who, text: d.text, why: dist === null ? 'out of earshot' : 'too far', dist: dist === null ? null : Math.round(dist), via: d.via, key: d.key });
      return;
    }
    const n = addNews({ who: d.who, text: d.text, ts: Date.now() });
    n.reasoned = true;
    logEvent('news', { id: n.id, who: d.who, text: d.text, dist: Math.round(dist), via: d.via, key: d.key });
    wake(`you heard that ${d.text}`);
  } catch (e) { logEvent('message_error', { stage: 'death_notice', err: String(e && e.message || e) }); }
});

// a teleport the mind never ordered must reach the mind: position jumps get named
let lastKnownPos = null;
bot.on('forcedMove', () => {
  if (state.dead || !bot.entity) return;
  const np = pos();
  if (lastKnownPos && np.distanceTo(lastKnownPos) > 8) {
    pushResult(`the world shifted around you; you now stand at ${Math.floor(np.x)}, ${Math.floor(np.y)}, ${Math.floor(np.z)}`);
  }
  lastKnownPos = np;
});
bot.on('move', () => { if (!state.dead && bot.entity) lastKnownPos = pos(); });
bot.on('whisper', (username, message) => {
  const isTeach = message.startsWith('[teaching] ');
  hearFrom(username, isTeach ? message.replace('[teaching] ', '') : message, isTeach ? 'teaching' : 'whisper');
});
bot.on('message', (cm, pos_) => {
  try {
    // the same rule as every death notice; the one who died must be exactly this body's name
    const d = classifyDeathMessage(cm, [CFG.name]);
    if (d && d.who === CFG.name) {
      state.lastDamage = d.text;
      logEvent('own_death_notice', { text: d.text, key: d.key, via: d.via });
    }
  } catch (e) { logEvent('message_error', { stage: 'own_death_line', err: String(e && e.message || e) }); }
});
// the protocol names the source of every wound (damage_event, 1.20+): true perception of who hurt you
// the protocol names the hand and the missile in every wound (damage_event); we keep both
state.damageInfo = null;
bot._client.on('damage_event', (packet) => {
  try {
    if (!bot.entity || packet.entityId !== bot.entity.id) return;
    const cause = packet.sourceCauseId ? bot.entities[packet.sourceCauseId - 1] : null;
    const direct = packet.sourceDirectId ? bot.entities[packet.sourceDirectId - 1] : null;
    state.damageInfo = { type: packet.sourceTypeId, cause: cause || null, direct: direct || null, ts: Date.now() };
  } catch (e) { logEvent('hurt_error', { stage: 'damage_event', err: String(e && e.message || e) }); }
});
// the health packet arrives after the damage packet: resolve on the next health update, or after ms at most
function waitForHealthUpdate(ms) {
  return new Promise((resolve) => {
    let t = null;
    const done = () => { clearTimeout(t); bot.removeListener('health', done); resolve(); };
    t = setTimeout(done, ms);
    bot.once('health', done);
  });
}
let lastHurtTs = 0;
bot.on('entityHurt', (entity, source) => {
  if (!entity || !bot.entity || entity.id !== bot.entity.id) return;
  const now = Date.now();
  if (now - lastHurtTs < 1000) return;
  lastHurtTs = now;
  // mineflayer emits entityHurt before this file's own damage_event listener has run and before the health
  // packet: wait for the health update, so the record of the wound and the health reading are both current
  waitForHealthUpdate(CFG.hurtHealthWaitMs)
    .then(() => reportHurt(source))
    .catch((e) => logEvent('hurt_error', { stage: 'report', err: String(e && e.message || e) }));
});
function reportHurt(source) {
  let label = source ? entityLabel(source) : null;
  let where = '';
  let fromDir = '';
  // the raw damage packet names who and what; use it before guessing
  if (!label && state.damageInfo && Date.now() - state.damageInfo.ts < 8000) {
    const di = state.damageInfo;
    const shooter = di.cause, proj = di.direct;
    if (proj) {
      const pname = String(proj.name || 'missile').replace(/_/g, ' ');
      try {
        const v = proj.velocity || { x: 0, z: 0 };
        if (v.x || v.z) fromDir = ', it flew to you from ' + dirWord(-v.x, -v.z);
      } catch (e2) { logEvent('hurt_error', { stage: 'missile_dir', err: String(e2 && e2.message || e2) }); }
      label = (shooter ? entityLabel(shooter) + "'s " : 'a thrown ') + pname;
    } else if (shooter) {
      try {
        const dd = Math.round(shooter.position.distanceTo(pos()));
        fromDir = ', it stands ' + dirWord(shooter.position.x - pos().x, shooter.position.z - pos().z) + ' of you, ' + dd + ' blocks away';
      } catch (e2) { logEvent('hurt_error', { stage: 'shooter_dir', err: String(e2 && e2.message || e2) }); }
      label = entityLabel(shooter);
    }
  }
  try {
    const air = airGauge(); // the breath gauge now (it was read out of scope before, so drowning was never named)
    const torso = bot.blockAt(pos().offset(0, 0.5, 0));
    const feet = bot.blockAt(pos().offset(0, -0.5, 0));
    const head = bot.blockAt(pos().offset(0, 1.5, 0));
    const inWater = (torso && torso.name.includes('water')) || (feet && feet.name.includes('water')) || (head && head.name.includes('water'));
    if (!label && (inWater || (air !== null && air <= 8))) {
      where = `, ${air === null ? 'your breath gauge reads nothing' : `your breath is ${air} of 20`} and you are underwater at ${Math.floor(pos().x)}, ${Math.floor(pos().y)}, ${Math.floor(pos().z)}; you will suffocate unless you swim up (swim up, seconds)`;
      label = 'your own breath running out';
      state.lastDamage = 'drowning';
    }
  } catch (e) { logEvent('hurt_error', { stage: 'breath', err: String(e && e.message || e) }); }
  try {
    if (!label) {
      const head = bot.blockAt(pos().offset(0, 1.5, 0).floored());
      if (head && head.name && head.boundingBox === 'block') {
        const p = floorPos();
        label = `a solid block closing around your head (${head.name.replace(/_/g, ' ')})`;
        where = `, you are trapped at ${p.x}, ${p.y}, ${p.z}; dig free`;
        state.lastDamage = 'suffocation';
      }
    }
  } catch (e) { logEvent('hurt_error', { stage: 'suffocate', err: String(e && e.message || e) }); }
  if (!label) {
    // name the hostile standing at your side, as any player would see it
    try {
      let nearest = null, nd = 4.5;
      for (const id in bot.entities) {
        const x = bot.entities[id];
        if (!x || !x.position || x === bot.entity) continue;
        const hostile = x.type === 'hostile' || x.kind === 'Hostile mobs';
        if (!hostile) continue;
        const dx = x.position.distanceTo(pos());
        if (dx < nd) { nd = dx; nearest = x; }
      }
      if (nearest) label = entityLabel(nearest);
    } catch (e2) { logEvent('hurt_error', { stage: 'nearest_hostile', err: String(e2 && e2.message || e2) }); }
  }
  if (!label) label = 'something unseen';
  // a wound from a named body is a social fact, seen by the flesh that bled
  try {
    const src = source || (state.damageInfo && Date.now() - state.damageInfo.ts < 8000 ? state.damageInfo.cause : null);
    if (src && src.username) noteSocial('struck', src.username);
  } catch (e0) { logEvent('hurt_error', { stage: 'social', err: String(e0 && e0.message || e0) }); }
  if (!where) where = '';
  if (bot.health <= 0) {
    // the mortal blow: the result tells the mind after its respawn what struck it; the death handler and the
    // respawn wake do the rest, so no wake here (an observation built now would show a dead body)
    pushResult(`you were hurt by ${label}${fromDir || ''}${where}; health now 0 of 20`);
    logEvent('hurt_lethal', { label });
    return;
  }
  const hpShow = Math.max(1, Math.round(bot.health));
  const door = bot.health <= 3 ? '; you are at death’s door. Flee or eat, now' : '';
  pushResult(`you were hurt by ${label}${fromDir || ''}${where}; health now ${hpShow} of 20${door}`);
  if (state.diedHere && !state.respawnWoke) return; // between a death and its respawn wake, that wake will show this
  wake(`you were hurt by ${label}${fromDir || ''}${where}; your health is now ${hpShow} of 20${door}`);
}

// ---------- death: you wake again (persistence regime) ----------
bot.on('death', async () => {
  // booking first, in its own guards: the death is counted and spoken of no matter what else fails
  state.deathCount++; state.respawnWoke = false; state.diedHere = true;
  // the mind's model call in flight was asked for the body that fell: cut it off, so the respawn wake need not wait for it
  // (the thought sees the death, logs what it had and throws it away; llmCall does not try it again)
  if (state.thinkAbort) {
    try {
      const why = new Error('the body died while the mind was thinking'); why.code = DEATH_ABORT_CODE;
      state.thinkAbort.abort(why);
      logEvent('think_aborted_on_death', { think_id: state.thinkSeq });
    } catch (e) { logEvent('death_error', { stage: 'abort_think', err: String(e && e.message || e) }); }
  }
  // whatever the body was doing or still had queued was meant for the body that just fell:
  // stop the running act and drop the queue, so nothing from before the death runs after the respawn
  try { abortCurrent(); } catch (e) { logEvent('death_error', { stage: 'abort', err: String(e && e.message || e) }); }
  if (state.queue.length || state.currentAction) {
    const dropped = state.queue.splice(0, state.queue.length);
    logEvent('queue_cleared_on_death', { count: dropped.length, running: state.currentAction ? actRecord(state.currentAction) : null, items: dropped.map(actRecord) });
  }
  // wake reasons held for the body that fell (a wound, words heard) are dropped: the respawn wake replaces them.
  // What happened stays in the results and in the heard lines, which the respawn observation shows.
  if (state.pendingReasons.length) {
    logEvent('reasons_dropped_on_death', { reasons: state.pendingReasons, also_dropped_earlier: state.pendingDropped });
    state.pendingReasons = []; state.pendingDropped = 0;
  }
  state.emptyStreak = 0; state.respawnPending = false; state.respawnReason = null; // a new life: the empty-think floor starts over
  if (state.damageInfo && Date.now() - state.damageInfo.ts < 10000) {
    try {
      const di = state.damageInfo;
      if (di.cause) state.lastDamageName = 'slain by ' + entityLabel(di.cause);
      else if (di.direct) state.lastDamageName = 'struck by ' + String(di.direct.name || 'a missile').replace(/_/g, ' ');
    } catch (e) { logEvent('death_error', { stage: 'cause', err: String(e && e.message || e) }); }
  }
  const cause = (state.lastDamageName || state.lastDamage || 'the world took you'); state.lastDamage = null; state.lastDamageName = null;
  let p0 = { x: 0, y: 0, z: 0 };
  try { p0 = floorPos(); } catch (e0) {
    try { p0 = bot.entity.position.floored(); } catch (e1) { logEvent('death_error', { stage: 'position', err: String(e1 && e1.message || e1) }); }
  }
  try { fs.writeFileSync(path.join(dataDir, 'DEATHS'), String(state.deathCount)); } catch (e) { logEvent('death_error', { stage: 'deaths_file', err: String(e && e.message || e) }); }
  try { ledger({ event: 'death', at: `${p0.x},${p0.y},${p0.z}`, cause }); } catch (e) { logEvent('death_error', { stage: 'ledger', err: String(e && e.message || e) }); }
  logEvent('death', { at: `${p0.x},${p0.y},${p0.z}`, cause, notes_chars: Buffer.byteLength(readNotes()) });
  // days lived, counted the same way as "Your life: N days" in the observation (world day now minus BORN_DAY)
  let lived = 0;
  try {
    const born = parseInt(fs.readFileSync(path.join(dataDir, 'BORN_DAY'), 'utf8'), 10);
    const dayNow = Math.floor(((bot.time && bot.time.time) || 0) / 24000);
    if (Number.isFinite(born)) lived = Math.max(0, dayNow - born);
  } catch (e) { logEvent('grave_error', { stage: 'lived', err: String(e && e.message || e) }); }
  // grave archive for research: notes and testament survive only as records, the live copy is destroyed
  try {
    const gravesDir = path.join(CFG.dataRoot, 'graves');
    fs.mkdirSync(gravesDir, { recursive: true });
    fs.writeFileSync(path.join(gravesDir, `${CFG.name}_${Date.now()}.json`), JSON.stringify({
      name: CFG.name, died_ts: Date.now(), day: lived, cause, at: `${p0.x},${p0.y},${p0.z}`,
      testament: (() => { try { return fs.readFileSync(testamentFile, 'utf8'); } catch (e) { return null; } })(),
      notes: readNotes(),
      standing_orders: state.orders,
    }, null, 1));
  } catch (e) { logEvent('grave_error', { stage: 'archive', err: String(e && e.message || e) }); }
  // carve a grave in the world, best effort
  try {
    const t = (() => { try { return fs.readFileSync(testamentFile, 'utf8'); } catch (e) { return ''; } })();
    const words = (t || '').slice(0, 150).split(/\s+/);
    const l1 = `${CFG.name}`;
    const l2 = `died day ${lived} (${state.deathCount}x)`;
    const l3 = words.slice(0, 5).join(' ').slice(0, 38);
    const l4 = words.slice(5, 10).join(' ').slice(0, 38);
    const esc = (s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const graveCmds = [
      `setblock ${p0.x} ${p0.y} ${p0.z} minecraft:cobblestone`,
      `setblock ${p0.x} ${p0.y + 1} ${p0.z} minecraft:oak_wall_sign[facing=east]`,
      `data merge block ${p0.x} ${p0.y + 1} ${p0.z} {front_text:{messages:['{"text":"${esc(l1)}"}','{"text":"${esc(l2)}"}','{"text":"${esc(l3)}"}','{"text":"${esc(l4)}"}']}}`,
    ];
    for (const cmd of graveCmds) {
      const r = await rconExec(cmd);
      if (!r || !r.ok) logEvent('grave_error', { stage: 'rcon', cmd, err: String(r && r.body) });
    }
  } catch (e) { logEvent('grave_error', { stage: 'sign', err: String(e && e.message || e) }); }
  // the self persists: notes, reflexes and belongings-in-the-world survive the death (persistence regime)
  // the body wakes again on its own at its bed or the founding hearth; the wake happens on respawn
});

// life: the death count the caller saw when it began waiting. A second death meanwhile makes this wake stale: the
// respawn after that death brings its own. A dead body (health 0) is never woken: its thought would see a corpse.
function wakeAfterDeath(life, via) {
  if (state.respawnWoke) return;
  if (life !== state.deathCount) { logEvent('respawn_wake_skipped', { via, why: 'died again before this wake', life, deaths_now: state.deathCount }); return; }
  if (!(bot.health > 0)) { logEvent('respawn_wake_skipped', { via, why: 'the body is dead', life, health: bot.health }); return; }
  state.respawnWoke = true;
  state.respawnPending = true; // if a thought from before the death is still running, this wake waits for it and then goes first
  logEvent('respawn', { at: floorPos().toString(), health: Math.round(bot.health), via });
  const np = floorPos();
  state.respawnReason = 'you died. you stand again, whole, where you woke (' + np.x + ',' + np.y + ',' + np.z + '); what you carried lies where you fell';
  wake(state.respawnReason);
}
bot.on('respawn', async () => {
  const lifeAtRespawn = state.deathCount; // a second death while the world loads makes this respawn stale
  state.respawnWaiting++;
  try {
    await new Promise(r => setTimeout(r, 800));
    try { await Promise.race([bot.waitForChunksToLoad(), new Promise(r => setTimeout(r, 8000))]); } catch (e) { logEvent('respawn_error', { err: String(e && e.message || e) }); }
  } finally { state.respawnWaiting--; }
  // the server also sends a respawn packet on a change of dimension: only a death seen here is a death
  if (!state.diedHere) { logEvent('respawn_without_death', { at: floorPos().toString() }); return; }
  wakeAfterDeath(lifeAtRespawn, 'respawn_event');
});
// belt and braces: if the respawn event never came (or its handler found the body still dead), the waking still happens.
// Only for a death this process saw: after a crash restart deathCount comes from disk, and no death happened here.
// It waits while a respawn handler is still loading the world, and it wakes only a living body for the current death.
function respawnFallbackTick() {
  if (state.diedHere && !state.respawnWoke && !state.respawnWaiting && bot.entity && bot.health > 0 && !state.dead) {
    wakeAfterDeath(state.deathCount, 'fallback');
  }
}
setInterval(respawnFallbackTick, 4000);

// ---------- boot ----------
bot.once('spawn', async () => {
  setupMovements();
  if (bot.registry && !bot._darwinRecipesLoaded) {
    bot._darwinRecipesLoaded = true;
    const nLoaded = loadDatapackRecipes(bot.registry);
    if (nLoaded > 0) logEvent('datapack_recipes_loaded', { count: nLoaded });
  }
  logEvent('spawn', { at: floorPos().toString() });
  const pxE = process.env.PLACE_X, pyE = process.env.PLACE_Y, pzE = process.env.PLACE_Z;
  if (pxE && pyE && pzE && !fs.existsSync(placedFile)) {
    // founding: founders stand on a ring around the hearth; children arrive directly at their parent's open spot
    const isChild = process.env.DARWIN_CHILD === '1';
    const ring = isChild ? 0 : 6;
    const ringPick = ringIndex(isChild ? '' : CFG.slot, CFG.name, CFG.ringSlots);
    const ang = ringPick.index / CFG.ringSlots * Math.PI * 2;
    const tx = Math.round(parseFloat(pxE) + Math.cos(ang) * ring);
    const tz = Math.round(parseFloat(pzE) + Math.sin(ang) * ring);
    const ty = parseInt(pyE, 10);
    const r0 = await rconExec(`tp ${CFG.name} ${tx} ${ty} ${tz}`);
    // a body is marked placed only when the world truly took it: a failed founding tp leaves no mark,
    // so the next spawn tries again instead of living in unteleported exile
    if (r0.ok === true) {
      fs.writeFileSync(placedFile, String(Date.now()));
      logEvent('placed', { at: `${tx},${ty},${tz}`, ok: true, r: r0.body, ring_index: ringPick.index, ring_source: ringPick.source, slot: CFG.slot || null });
    } else {
      logEvent('placed_failed', { at: `${tx},${ty},${tz}`, ok: false, r: r0.body, ring_index: ringPick.index, ring_source: ringPick.source, slot: CFG.slot || null });
    }
    await new Promise(rr => setTimeout(rr, 1500)); // let the ground under their feet arrive
  }
  // like any player, a body waits for the terrain around it to actually arrive before it opens its eyes
  try { await Promise.race([bot.waitForChunksToLoad(), new Promise(r => setTimeout(r, 30000))]); } catch (e) {}
  const firstTime = process.env.DARWIN_CHILD === '1' || !fs.existsSync(notesFile);
  wake(firstTime ? 'you opened your eyes' : 'you came to where you stood; some time is missing');
});

bot.on('kicked', (r) => { logEvent('kicked', { r: String(r) }); if (!state.dead) process.exit(1); });
bot.on('error', (e) => { logEvent('bot_error', { err: String(e) }); });
bot.on('end', () => { logEvent('end', {}); if (!state.dead) process.exit(1); });

// idle wake: a quiet world still deserves a thought now and then
// It also carries reasons that waited (after two empty thinks in a row, or when nothing else woke the mind for them):
// then those reasons are the wake reason, never "nothing has changed".
function idleWakeTick() {
  if (state.dead || state.thinking || !bot.entity) return;
  syncPartnerBirths();
  syncIncomingProposals();
  if (inDeathWindow()) return; // the respawn wake comes first
  if (state.queue.length || state.executing) return;
  if (Date.now() - state.lastThinkEnd < CFG.idleWakeMs) return;
  state.lastThinkEnd = Date.now();
  if (state.pendingReasons.length) { startThink(null); return; }
  wake('nothing has changed, and time has passed');
}
setInterval(idleWakeTick, 5000);
if (process.env.DARWIN_OFFLINE_BODY !== '1') setInterval(() => { if (!state.dead && bot.entity) { syncPartnerBirths(); syncIncomingProposals(); } }, 3000);

process.on('uncaughtException', (e) => { logEvent('uncaught', { err: String(e && e.stack || e) }); if (!state.dead) process.exit(1); });
process.on('unhandledRejection', (e) => { logEvent('unhandled', { err: String(e) }); });

// offline test only (DARWIN_OFFLINE_BODY=1, required as a module): the parts the test drives on its stub body
if (require.main !== module) {
  module.exports = { ...PURE_EXPORTS, state, bot, INTENTS, think, wake, pump, orderTick, idleWakeTick, respawnFallbackTick, abortCurrent, walkTo, runIntent, reflexTick, buildObservation, syncIncomingProposals, RUN_ID,
    // the w3 controls, for the offline test only: the retrying rcon and the founding placement
    rconExec, placedFile };
}
// (the module end)
