// lib/society_genetics.js
// Two-parent bonding, genetic traits and factual social-event memory for the Darwin bodies.
// Pure trait math lives at the top (no bot, no files); makeSociety() binds it to one agent's
// data directory. The reproduction protocol is mutual-choice: a birth happens only when two
// bodies have live proposals for each other, and a failed birth rolls the claim back cleanly.

'use strict';
const fs = require('fs');
const path = require('path');

// ---------- the embodied traits: continuous values, each a [min, max] range ----------
const TRAIT_RANGES = {
  fleeHp: [3, 8],            // health at or below which the body's legs make it flee
  eatFood: [10, 16],          // food at or below which the body reaches for food
  curiosityRadius: [16, 48],  // how far away a being still draws the body's eye
  hearBias: [0.8, 1.3],       // how strongly a voice the body hears reaches the ear
};
// bounded mutation: the child drifts at most this share of each trait's range off the blend
const TRAIT_MUTATION = {
  fleeHp: 0.25, eatFood: 0.25, curiosityRadius: 0.15, hearBias: 0.15,
};

function hashString(s) {
  let h = 2166136261;
  for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
// deterministic pseudo-random stream from a seed string (mulberry32): founders and children
// are reproducible: the same names and slot always yield the same genes
function makeRng(seed) {
  let a = (hashString(String(seed)) || 1) | 0;
  return function next() {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function round2(v) { return Math.round(v * 100) / 100; }
function clampTrait(k, v) {
  const [lo, hi] = TRAIT_RANGES[k];
  const num = Number(v);
  return round2(Math.min(hi, Math.max(lo, Number.isFinite(num) ? num : (lo + hi) / 2)));
}
// founders initialize with reproducible pseudo-random genes from their name (and slot)
function founderTraits(seed) {
  const rng = makeRng('darwin-founder:' + String(seed));
  const traits = {};
  for (const k of Object.keys(TRAIT_RANGES)) {
    const [lo, hi] = TRAIT_RANGES[k];
    traits[k] = round2(lo + rng() * (hi - lo));
  }
  return traits;
}
// traitValue: a parent may be a traits map, or the whole record written to traits.json
function traitValue(parent, k) {
  const t = parent && (parent.traits || parent);
  const v = t ? t[k] : undefined;
  return v === undefined ? clampTrait(k, (TRAIT_RANGES[k][0] + TRAIT_RANGES[k][1]) / 2) : clampTrait(k, v);
}
function parentGeneration(parent) {
  const g = parent && parent.lineage && parseInt(parent.lineage.generation, 10);
  return Number.isFinite(g) && g >= 0 ? g : 0;
}
// blends both parents' genes (a random but bounded weight on each trait) plus a small bounded
// mutation, and hands back the child's traits and its lineage record
function inheritTraits(parentA, parentB, rng) {
  const r = rng || makeRng('darwin-inherit');
  const traits = {};
  for (const k of Object.keys(TRAIT_RANGES)) {
    const a = traitValue(parentA, k);
    const b = traitValue(parentB, k);
    const w = Math.min(1, Math.max(0, 0.5 + (r() - 0.5) * 0.4)); // the blend favors neither parent by name
    const [lo, hi] = TRAIT_RANGES[k];
    const mutation = (r() * 2 - 1) * TRAIT_MUTATION[k] * (hi - lo); // bounded drift off the blend
    traits[k] = clampTrait(k, a * w + b * (1 - w) + mutation);
  }
  const nameOf = (p) => (p && p.name) ? String(p.name) : null;
  const parents = [nameOf(parentA), nameOf(parentB)].filter(x => x !== null);
  return {
    traits,
    lineage: {
      parents,
      generation: Math.max(parentGeneration(parentA), parentGeneration(parentB)) + 1,
    },
  };
}

// ---------- the placebo lineage: unrelated text of exactly the same length ----------
const PLACEBO_LINES = [
  'Rain fell on the roofs of the town all morning and the gutters sang.',
  'A cart carrying turnips crossed the bridge at a slow, steady pace.',
  'The baker on the corner opened his shutters and looked at the sky.',
  'Someone was mending a fishing net by the door of a blue house.',
  'Chalk letters on the schoolhouse wall had been half washed away.',
  'The cat on the warehouse steps was watching the empty street.',
];
function placeboText(lengthBytes) {
  const target = Math.max(0, Math.floor(lengthBytes));
  let out = '';
  let i = 0;
  while (Buffer.byteLength(out, 'utf8') < target) {
    out += (out ? ' ' : '') + PLACEBO_LINES[i % PLACEBO_LINES.length];
    i++;
  }
  const buf = Buffer.from(out, 'utf8');
  if (buf.length > target) {
    // never end mid-word: the cut backs up to the last whole-word boundary, and the word it fell inside
    // falls away whole. spaces pad back to the exact length: length-matched is the whole point
    let cut = target;
    while (cut > 0 && buf[cut - 1] !== 0x20) cut--;
    out = (cut > 0 ? buf.slice(0, cut) : Buffer.alloc(0)).toString('utf8').replace(/\s+$/, '');
    const deficit = target - Buffer.byteLength(out, 'utf8');
    if (deficit > 0) out += ' '.repeat(deficit);
  }
  return out;
}

// a name as it appears in proposal file names: filesystem-safe
function sanitizeName(s) { return String(s || '').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 32) || '_'; }

// ---------- social-event memory: facts only, kept cleanly bounded ----------
const SOCIAL_CAP_ENTRIES = 200;      // most events remembered, oldest dropped first
const SOCIAL_CAP_BYTES = 65536;     // most bytes the social.json may hold, trimmed by whole entries
const SOCIAL_KINDS = new Set(['gave_item', 'received_item', 'struck', 'struck_them', 'healed_near',
  'mate_proposed', 'mate_accepted', 'mate_declined', 'slept_near']);
// one factual line per kind; the age is the whole story, never a verdict
const SOCIAL_PHRASE = {
  gave_item: (who) => `you gave things to ${who}`,
  received_item: (who) => `${who} gave you things`,
  struck: (who) => `${who} struck you`,
  struck_them: (who) => `you struck ${who}`,
  healed_near: (who) => `${who}'s wounds closed near you`,
  mate_proposed: (who) => `${who} proposed a bond with you`,
  mate_accepted: (who) => `a bond with ${who} was accepted`,
  mate_declined: (who) => `a bond with ${who} was declined`,
  slept_near: (who) => `${who} slept near you`,
};
function socialAgeStr(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}
// renders the remembered events as a brief objective summary: the newest event of each
// (kind, who) first. No sentiment, no persona. Pure.
// opts.staticOld: events >= 10 min old print "(earlier)" instead of a ticking clock, preventing
// the source-monitoring illusion where old interactions appear to restamp every minute.
function renderSocial(events, now, maxLines, opts) {
  const cap = Math.max(1, maxLines || 6);
  if (!Array.isArray(events) || !events.length) return '';
  const staticOld = !!(opts && opts.staticOld);
  const lines = [];
  const seen = new Set();
  for (let i = events.length - 1; i >= 0 && lines.length < cap; i--) {
    const e = events[i];
    if (!e || !SOCIAL_KINDS.has(e.kind) || !e.who) continue;
    const key = e.kind + ':' + String(e.who);
    if (seen.has(key)) continue; // the same kind with the same person shows once, the newest
    seen.add(key);
    const phrase = SOCIAL_PHRASE[e.kind];
    if (!phrase) continue;
    let ago = '';
    if (e.ts !== undefined) {
      const diff = Math.max(0, now - e.ts);
      ago = (staticOld && diff >= 600000) ? ' (earlier)' : (' (' + socialAgeStr(diff) + ')');
    }
    lines.push(phrase(String(e.who)) + ago);
  }
  if (!lines.length) return '';
  const header = staticOld
    ? 'Earlier recorded interactions (past log, not new events):'
    : 'What you remember happening with people you met, fact by fact:';
  return header + '\n' +
    lines.map(l => '  ' + l).join('\n');
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}
function writeJsonAtomic(file, obj) {
  const tmp = file + '.tmp-' + process.pid + '-' + Math.floor(Math.random() * 1e9);
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);
}
function prettifyName(s) { return String(s || '').replace(/_/g, ' '); }

// ---------- one agent's society: traits file, social memory and the proposal registry ----------
// opts: { dataRoot, name, seed, logEvent, ledger, notesCap, reproduceCost, proposalTtlMs,
//         env (defaults to process.env) }
function makeSociety(opts) {
  const o = opts || {};
  const dataRoot = o.dataRoot;
  const name = String(o.name);
  const env = o.env || process.env;
  const notesCap = Number.isFinite(o.notesCap) ? o.notesCap : 60000;
  const reproduceCost = Number.isFinite(o.reproduceCost) ? o.reproduceCost : 20;
  const proposalTtlMs = Number.isFinite(o.proposalTtlMs) ? o.proposalTtlMs : 600000;
  const maxPopulation = (Number.isFinite(o.maxPopulation) && o.maxPopulation > 0) ? Math.floor(o.maxPopulation) : 0;
  const reproduceCooldownMs = (Number.isFinite(o.reproduceCooldownMs) && o.reproduceCooldownMs > 0) ? Math.floor(o.reproduceCooldownMs) : 0;
  const logEvent = typeof o.logEvent === 'function' ? o.logEvent : (() => {});
  const ledger = typeof o.ledger === 'function' ? o.ledger : (() => {});

  const dataDir = path.join(dataRoot, name);
  if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
  const traitsFile = path.join(dataDir, 'traits.json');
  const socialFile = path.join(dataDir, 'social.json');
  const proposalsDir = path.join(dataRoot, '.proposals');
  fs.mkdirSync(proposalsDir, { recursive: true });

  // ----- traits.json: the body's genes and lineage, created at first breath -----
  function ensureTraits() {
    const found = readJson(traitsFile, null);
    if (found && found.traits) return found;
    const seedStr = o.seed === undefined ? name : name + ':' + o.seed;
    const rec = {
      name,
      traits: founderTraits(seedStr),
      lineage: { parents: [], generation: 0 },
      founder: true, ts: Date.now(),
    };
    try { writeJsonAtomic(traitsFile, rec); } catch (e) { logEvent('traits_error', { stage: 'write', err: String(e && e.message || e) }); }
    return rec;
  }
  // traits of any agent under this data root (a mate, a parent); a body never seen gets founder genes
  function traitsOf(agentName) {
    if (String(agentName) === name) return ensureTraits();
    const other = readJson(path.join(dataRoot, String(agentName), 'traits.json'), null);
    if (other && other.traits) return other;
    return { name: String(agentName), traits: founderTraits('darwin-founder:' + agentName), lineage: { parents: [], generation: 0 } };
  }

  // ----- social.json: observed peer interactions, capped by whole entries -----
  function loadSocial() { return readJson(socialFile, { events: [] }); }
  function recordSocial(kind, who, extra) {
    if (!SOCIAL_KINDS.has(kind) || !who) return null;
    const store = loadSocial();
    if (!Array.isArray(store.events)) store.events = [];
    const entry = { kind, who: String(who), ts: Date.now(), ...(extra || {}) };
    store.events.push(entry);
    while (store.events.length > SOCIAL_CAP_ENTRIES) store.events.shift();
    // byte cap: drop whole oldest entries until the file fits
    let guard = 0;
    while (store.events.length && guard++ < SOCIAL_CAP_ENTRIES + 10) {
      if (Buffer.byteLength(JSON.stringify(store), 'utf8') <= SOCIAL_CAP_BYTES) break;
      store.events.shift();
    }
    try { fs.writeFileSync(socialFile, JSON.stringify(store)); } catch (e) {}
    logEvent('social', { kind, who: entry.who });
    return entry;
  }
  function renderSocialSummary(now, maxLines) {
    const staticOld = String(env.DARWIN_SOCIAL_STATIC || '') === '1';
    return renderSocial(loadSocial().events, now === undefined ? Date.now() : now, maxLines, { staticOld });
  }

  // ----- the proposal registry: atomic files in data/.proposals -----
  const propFile = (from, to) => path.join(proposalsDir, `prop--${sanitizeName(from)}--${sanitizeName(to)}.json`);
  const declineFile = (by, of) => path.join(proposalsDir, `decline--${sanitizeName(by)}--${sanitizeName(of)}.json`);
  const bornFile = (child) => path.join(proposalsDir, `born--${sanitizeName(child)}.json`);
  const live = (rec, now) => !!(rec && Number.isFinite(rec.ts) && now - rec.ts <= proposalTtlMs);

  function readProposal(from, to) { return readJson(propFile(from, to), null); }
  function createProposal({ to, proposedName, breadOffered, ts }) {
    const rec = { from: name, to: String(to), proposedName: String(proposedName),
      breadOffered: Math.max(0, Math.floor(breadOffered || 0)), ts: ts === undefined ? Date.now() : ts };
    writeJsonAtomic(propFile(name, rec.to), rec);
    logEvent('mate_proposal', { to: rec.to, proposed_name: rec.proposedName, bread_offered: rec.breadOffered });
    return rec;
  }
  function deleteProposal(from, to) { try { fs.unlinkSync(propFile(from, to)); return true; } catch (e) { return false; } }
  // my live proposal to anyone (null when none)
  function myLiveProposal(now) {
    for (const f of fs.readdirSync(proposalsDir)) {
      if (!f.startsWith('prop--')) continue;
      const m = f.match(/^prop--(.*)--(.*)\.json$/);
      if (!m || m[1] !== sanitizeName(name)) continue;
      const rec = readJson(path.join(proposalsDir, f), null);
      if (live(rec, now === undefined ? Date.now() : now)) return rec;
    }
    return null;
  }
  // live, un-declined bond proposals offered to this body by peers
  function incomingProposals(now) {
    const t = now === undefined ? Date.now() : now;
    const myKey = sanitizeName(name);
    let files = [];
    try { files = fs.readdirSync(proposalsDir); } catch (e) { return []; }
    const out = [];
    for (const f of files) {
      if (!f.startsWith('prop--') || !f.endsWith('.json')) continue;
      const m = f.match(/^prop--(.*)--(.*)\.json$/);
      if (!m || m[2] !== myKey) continue;
      const rec = readJson(path.join(proposalsDir, f), null);
      if (!live(rec, t) || !rec.from || rec.from === name) continue;
      if (hasDecline(name, rec.from)) continue;
      out.push(rec);
    }
    out.sort((a, b) => (a.ts || 0) - (b.ts || 0));
    return out;
  }
  function countLivingPopulation() {
    let entries = [];
    try { entries = fs.readdirSync(dataRoot, { withFileTypes: true }); } catch (e) { return 0; }
    let count = 0;
    for (const d of entries) {
      if (!d.isDirectory()) continue;
      if (d.name.startsWith('.') || d.name === 'graves') continue;
      if (fs.existsSync(path.join(dataRoot, d.name, 'DEAD'))) continue;
      count++;
    }
    return count;
  }
  function countBirths() {
    let files = [];
    try { files = fs.readdirSync(proposalsDir); } catch (e) { return 0; }
    return files.filter(f => f.startsWith('born--') && f.endsWith('.json')).length;
  }
  function lastBirthTs(agentName) {
    let files = [];
    try { files = fs.readdirSync(proposalsDir); } catch (e) { return 0; }
    let latest = 0;
    for (const f of files) {
      if (!f.startsWith('born--') || !f.endsWith('.json')) continue;
      const rec = readJson(path.join(proposalsDir, f), null);
      if (!rec || !Array.isArray(rec.parents) || !rec.parents.includes(String(agentName))) continue;
      if (Number.isFinite(rec.ts) && rec.ts > latest) latest = rec.ts;
    }
    return latest;
  }
  function hasDecline(by, of) { const r = readJson(declineFile(by, of), null); return !!(r && Number.isFinite(r.ts) && Date.now() - r.ts <= proposalTtlMs); }
  function markDecline(of) {
    writeJsonAtomic(declineFile(name, String(of)), { by: name, of: String(of), ts: Date.now() });
    deleteProposal(name, of); // my own offer to them is gone too
    logEvent('mate_decline', { of: String(of) });
  }
  // born markers: the whole settlement knows a child left the womb
  const seenBirthsFile = path.join(dataDir, 'seen_births.json');
  function writeBorn(child, rec) { writeJsonAtomic(bornFile(child), rec); }
  function bornRecord(child) { return readJson(bornFile(child), null); }
  function markBirthSeen(child, ts) {
    const seen = readJson(seenBirthsFile, {});
    if (!seen[child]) { seen[child] = ts || Date.now(); writeJsonAtomic(seenBirthsFile, seen); }
  }
  function pollPartnerBirths() {
    let files = [];
    try { files = fs.readdirSync(proposalsDir); } catch (e) { return []; }
    const seen = readJson(seenBirthsFile, {});
    const notices = [];
    let dirty = false;
    for (const f of files) {
      if (!f.startsWith('born--') || !f.endsWith('.json')) continue;
      const rec = readJson(path.join(proposalsDir, f), null);
      if (!rec || !rec.child || !Array.isArray(rec.parents) || !rec.parents.includes(name)) continue;
      if (seen[rec.child]) continue;
      seen[rec.child] = rec.ts || Date.now();
      dirty = true;
      if (rec.parents[0] !== name) {
        const partner = rec.parents.find(p => p !== name) || rec.parents[0];
        if (partner) recordSocial('mate_accepted', partner);
        logEvent('mate_accepted_synced', { child: rec.child, partner, generation: rec.generation });
        notices.push({
          child: rec.child, partner, generation: rec.generation,
          share: (rec.shares && Number(rec.shares[name])) || 0,
        });
      }
    }
    if (dirty) writeJsonAtomic(seenBirthsFile, seen);
    return notices;
  }
  function cleanupExpired(now) {
    const cutoff = (now === undefined ? Date.now() : now) - proposalTtlMs;
    for (const f of fs.readdirSync(proposalsDir)) {
      const p = path.join(proposalsDir, f);
      const rec = readJson(p, null);
      if (!rec || !Number.isFinite(rec.ts)) continue;
      if (rec.ts < cutoff && (f.startsWith('prop--') || f.startsWith('decline--'))) { try { fs.unlinkSync(p); } catch (e) {} }
    }
  }

  // ----- cultural inheritance: both parents' words, orders and skills, bounded to the paper -----
  function textOf(agentName, file) {
    try { return fs.readFileSync(path.join(dataRoot, String(agentName), file), 'utf8'); } catch (e) { return ''; }
  }
  function jsonOf(agentName, file) {
    const v = readJson(path.join(dataRoot, String(agentName), file), null);
    return (v && typeof v === 'object') ? v : null;
  }
  // tail-trim one text block cleanly to at most maxBytes, dropping any partial leading line
  function trimTailBytes(text, maxBytes) {
    if (maxBytes <= 0) return '';
    const buf = Buffer.from(text, 'utf8');
    if (buf.length <= maxBytes) return text;
    let slice = buf.slice(buf.length - maxBytes).toString('utf8');
    const nl = slice.indexOf('\n');
    if (nl !== -1 && nl < slice.length - 1) slice = slice.slice(nl + 1);
    return slice.trim();
  }
  // combined notes: both parents' words in call order. When two parents together exceed notesCap,
  // allocate up to half the paper to each parent (reclaiming unused budget if one parent wrote less)
  // so neither parent's notes silently crowd out the other's.
  function combinedNotes(parents) {
    const parts = [];
    for (const p of parents) {
      const t = textOf(p, 'notes.md').trim();
      if (t) parts.push(t);
    }
    let combined = parts.join('\n\n');
    if (Buffer.byteLength(combined, 'utf8') > notesCap) {
      if (parts.length === 2 && notesCap >= 8) {
        const sepBytes = 2; // "\n\n"
        const avail = Math.max(0, notesCap - sepBytes);
        const lenA = Buffer.byteLength(parts[0], 'utf8');
        const lenB = Buffer.byteLength(parts[1], 'utf8');
        const half = Math.floor(avail / 2);
        let capA = Math.min(lenA, half);
        let capB = Math.min(lenB, avail - capA);
        if (capB < avail - capA) capA = Math.min(lenA, avail - capB);
        const keepA = trimTailBytes(parts[0], capA);
        const keepB = trimTailBytes(parts[1], Math.max(0, avail - Buffer.byteLength(keepA, 'utf8')));
        combined = [keepA, keepB].filter(Boolean).join('\n\n');
      } else {
        combined = trimTailBytes(combined, notesCap);
      }
    }
    if (env.DARWIN_PLACEBO_LINEAGE === '1') return placeboText(Buffer.byteLength(combined, 'utf8'));
    return combined;
  }
  function combinedOrders(parents) {
    if (env.DARWIN_PLACEBO_LINEAGE === '1') return [];
    let out = [];
    for (const p of parents) {
      const o = jsonOf(p, 'standing_orders.json');
      if (Array.isArray(o)) out = out.concat(o);
    }
    return out.slice(0, 64);
  }
  // saved skills (procedures, behaviors) of both parents, the earlier parent's first; not notes themselves
  function combinedSkill(registry, parents) {
    if (env.DARWIN_PLACEBO_LINEAGE === '1') return {};
    const out = {};
    for (const p of parents) {
      const j = jsonOf(p, registry);
      if (!j) continue;
      for (const [k, v] of Object.entries(j)) out[k] = v;
    }
    return out;
  }

  // ----- the birth: names claimed atomically with mkdir, the bread handed over last -----
  // bopts: {
  //   partner: partner's name, or null for a solo birth
  //   names: ordered candidate child names (preferred first)
  //   totalBread / myShare: how much bread the child costs and what this parent pays (solo: the whole)
  //   payBread: async (n) => bool — this parent pays n bread from its own inventory
  //   spawnChild: (childName, meta) => { ok, said? } — start the wrapper; ok:false rolls everything back
  // }
  async function attemptBirth(bopts) {
    const b = bopts || {};
    const solo = !b.partner;
    const parents = solo ? [name] : [name, String(b.partner)];
    const total = Math.max(0, Math.floor(b.totalBread !== undefined ? b.totalBread : reproduceCost));
    const myShare = solo ? total : Math.max(1, b.myShare !== undefined && b.myShare !== null ? b.myShare : Math.ceil(total / 2));
    const names = (Array.isArray(b.names) ? b.names : []).map(n => String(n).trim()).filter(Boolean);
    if (!names.length) return { ok: false, said: 'a child needs a name' };
    if (maxPopulation > 0) {
      const popNow = countLivingPopulation();
      if (popNow >= maxPopulation) {
        return { ok: false, said: `the colony is full (${popNow} of ${maxPopulation} living bodies); no new child can be born right now` };
      }
    }
    if (reproduceCooldownMs > 0) {
      const now = Date.now();
      for (const pName of parents) {
        const prevTs = lastBirthTs(pName);
        if (prevTs > 0 && now - prevTs < reproduceCooldownMs) {
          const remMin = Math.max(1, Math.ceil((reproduceCooldownMs - (now - prevTs)) / 60000));
          const who = pName === name ? 'your body needs' : `${prettifyName(pName)}'s body needs`;
          return { ok: false, said: `${who} about ${remMin} more minute${remMin === 1 ? '' : 's'} to recover before another birth` };
        }
      }
    }
    // atomic name claim: mkdir, never existsSync; the loser of a race meets EEXIST
    let childName = null;
    let childDir = null;
    for (const cand of names) {
      const dir = path.join(dataRoot, cand);
      if (fs.existsSync(dir)) continue; // a body's dir, living or dead: the name is not free
      try { fs.mkdirSync(dir); childName = cand; childDir = dir; break; } // the atomic claim: only mkdir's winner takes the name
      catch (e) { continue; } // EEXIST: the other parent won the race
    }
    if (!childDir) return { ok: false, said: `the name "${names[0]}" already belongs to a living body` };
    try {
      // genes: both parents (or the one parent, alone)
      const seed = 'darwin-child:' + parents.join('+') + ':' + childName;
      const inher = inheritTraits(traitsOf(name), solo ? traitsOf(name) : traitsOf(parents[1]), makeRng(seed));
      const rec = { name: childName, traits: inher.traits, lineage: { parents: [...parents], generation: inher.lineage.generation }, born_to: parents.join(', '), ts: Date.now() };
      writeJsonAtomic(path.join(childDir, 'traits.json'), rec);
      // culture: notes, standing orders, and both parents' saved skills
      fs.writeFileSync(path.join(childDir, 'notes.md'), combinedNotes(parents));
      const orders = combinedOrders(parents);
      if (orders.length) fs.writeFileSync(path.join(childDir, 'standing_orders.json'), JSON.stringify(orders));
      const procs = combinedSkill('procedures.json', parents);
      if (Object.keys(procs).length) fs.writeFileSync(path.join(childDir, 'procedures.json'), JSON.stringify(procs, null, 1));
      const behaviors = combinedSkill('behaviors.json', parents);
      if (Object.keys(behaviors).length) fs.writeFileSync(path.join(childDir, 'behaviors.json'), JSON.stringify(behaviors, null, 1));
      // the body: the caller starts the wrapper (never raw node); ok:false throws, and all below rolls back
      const spawnRes = await Promise.resolve(b.spawnChild(childName, { parents, generation: rec.lineage.generation }));
      if (!spawnRes || spawnRes.ok !== true) {
        throw new Error('spawn refused: ' + (spawnRes && spawnRes.said ? String(spawnRes.said) : 'unknown'));
      }
      // bread last: nothing was paid while anything above could still fail
      let paid = 0;
      if (total > 0) {
        const want = Math.min(myShare, b.maxBread !== undefined ? b.maxBread : myShare);
        if (want > 0) {
          const okPay = await Promise.resolve(b.payBread ? b.payBread(want) : true);
          if (okPay === false) { logEvent('birth_bread_failed', { child: childName, share: want }); }
          else paid = want;
        }
      }
      const partnerShare = solo ? 0 : Math.max(0, total - paid);
      writeBorn(childName, { child: childName, parents, generation: rec.lineage.generation, ts: Date.now(),
        shares: { [name]: paid, [String(b.partner)]: partnerShare } });
      markBirthSeen(childName, rec.ts);
      if (!solo) { deleteProposal(name, b.partner); deleteProposal(b.partner, name); }
      logEvent('birth', { child: childName, parents: [...parents], generation: rec.lineage.generation,
        traits: rec.traits, paid, partner_share: partnerShare });
      ledger({ event: 'birth', kind: solo ? 'solo_reproduce' : 'reproduce', parents: [...parents], child: childName, generation: rec.lineage.generation });
      const otherHalf = solo ? '' : `, ${partnerShare} of it from ${prettifyName(String(b.partner))} to follow`;
      return {
        ok: true, child: childName, traits: rec.traits, generation: rec.lineage.generation, lineage: rec.lineage, paid,
        said: solo
          ? `your body birthed ${childName} alone; ${paid} food left your hands to become theirs; your notes now live in them`
          : `you and ${prettifyName(String(b.partner))} birthed ${childName}; you paid ${paid} of the ${total} food${otherHalf}; the words and skills of both of you now live in them`,
      };
    } catch (e) {
      // roll back: the claimed name is freed again, nothing was paid
      try { fs.rmSync(childDir, { recursive: true, force: true }); } catch (e2) {}
      if (!solo && b.partner) { deleteProposal(name, b.partner); deleteProposal(b.partner, name); }
      const why = String(e && e.message || e);
      logEvent('birth_failed', { child: names[0], err: why });
      return { ok: false, said: `the birth did not happen (${why.slice(0, 160)}); your food stayed in your hands` };
    }
  }

  return {
    dataDir, dataRoot, name, traitsFile, socialFile, proposalsDir, proposalTtlMs,
    ensureTraits, traitsOf,
    recordSocial, renderSocialSummary, loadSocial,
    createProposal, readProposal, deleteProposal, myLiveProposal, incomingProposals,
    countLivingPopulation, countBirths, lastBirthTs,
    hasDecline, markDecline,
    writeBorn, bornRecord, pollPartnerBirths, cleanupExpired,
    combinedNotes, combinedOrders, combinedSkill,
    attemptBirth,
  };
}

module.exports = {
  // pure
  TRAIT_RANGES, TRAIT_MUTATION, makeRng, hashString, founderTraits, inheritTraits, clampTrait, traitValue,
  placeboText, sanitizeName, renderSocial, SOCIAL_KINDS, SOCIAL_PHRASE,
  SOCIAL_CAP_ENTRIES, SOCIAL_CAP_BYTES,
  // bound
  makeSociety,
};
