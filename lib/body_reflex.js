// lib/body_reflex.js - the body's own reflexes: armor, survival, combat, frontier.
// CommonJS, offline-testable: every function takes the bot (or a stub of it) and
// optional helpers, touches no sockets, and never requires a server or a model.
// Genetic trait offsets are read from bot._darwinTraits || {} so a body born with
// steadier nerves (fleeHp) or a bigger appetite (eatFood) behaves differently.
'use strict';
const { Vec3 } = require('vec3');

// ---------- armor ----------
// higher tier first; the piece word tells the slot
const ARMOR_TIERS = ['netherite', 'diamond', 'iron', 'chainmail', 'golden', 'leather', 'turtle'];
const ARMOR_PIECE = { head: 'helmet', torso: 'chestplate', legs: 'leggings', feet: 'boots' };
const ARMOR_SLOTS = ['head', 'torso', 'legs', 'feet'];

function armorTier(name) {
  const n = String(name || '');
  for (let i = 0; i < ARMOR_TIERS.length; i++) if (n.startsWith(ARMOR_TIERS[i] + '_')) return ARMOR_TIERS.length - i;
  return 0;
}
function armorScore(name) {
  const n = String(name || '');
  for (const slot of ARMOR_SLOTS) if (n.includes(ARMOR_PIECE[slot])) return armorTier(n);
  return 0;
}
// the best carried item for one armor slot, or null
function bestArmorFor(items, slot) {
  const piece = ARMOR_PIECE[slot];
  let best = null, bs = 0;
  for (const it of items || []) {
    const n = String((it && it.name) || '');
    if (!n.includes(piece)) continue;
    const s = armorTier(n);
    if (s > bs) { bs = s; best = it; }
  }
  return best;
}

// ---------- weapons ----------
const WEAPON_ORDER = [
  'netherite_sword', 'diamond_sword', 'iron_sword', 'golden_sword', 'stone_sword', 'wooden_sword',
  'netherite_axe', 'diamond_axe', 'iron_axe', 'golden_axe', 'stone_axe', 'wooden_axe',
];
function bestWeaponFrom(items) {
  for (const w of WEAPON_ORDER) {
    const it = (items || []).find(i => i && i.name === w);
    if (it) return it;
  }
  return null;
}

// ---------- hostiles ----------
const HOSTILE_NAMES = ['creeper', 'zombie', 'skeleton', 'spider', 'witch', 'enderman', 'drowned', 'husk',
  'stray', 'slime', 'phantom', 'silverfish', 'pillager', 'vindicator', 'zombie_villager', 'cave_spider',
  'zoglin', 'breeze', 'bogged', 'wither_skeleton', 'piglin_brute', 'ravager', 'vex'];
function isHostileEntity(e) {
  if (!e) return false;
  if (e.type === 'hostile' || e.kind === 'Hostile mobs') return true;
  const n = String(e.name || '').toLowerCase();
  return HOSTILE_NAMES.some(h => n.includes(h));
}

// ---------- food ----------
// the best carried food by how much it feeds (food points, saturation as the tiebreaker)
function chooseFood(items, registry) {
  const foods = (registry && registry.foodsByName) || {};
  let best = null, bv = -1;
  for (const it of items || []) {
    const f = foods[it && it.name];
    if (!f) continue;
    const v = (f.food || 0) * 10 + (f.saturation || 0);
    if (v > bv) { bv = v; best = it; }
  }
  return best;
}

// ---------- the eight compass sectors, for the frontier ----------
const DIRS = {
  north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0],
  northeast: [0.7071, -0.7071], northwest: [-0.7071, -0.7071], southeast: [0.7071, 0.7071], southwest: [-0.7071, 0.7071],
};
const CELL = 16; // one memory cell is 16x16 blocks, chunk-sized
function cellKey(x, z) { return `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`; }

// ---------- the factory ----------
// h (all optional, with sensible defaults):
//   pos(), invItems(), entities(), log(o), walkTo(x,y,z,range,timeoutMs)
//   enabled: false turns every reflex into a no-op (the DARWIN_AUTO_REFLEXES=0 switch)
function create(bot, h) {
  h = h || {};
  const pos = h.pos || (() => (bot.entity ? bot.entity.position : null));
  const invItems = h.invItems || (() => (bot.inventory && bot.inventory.items ? bot.inventory.items() : []));
  const entitiesOf = h.entities || (() => bot.entities || {});
  const log = h.log || (() => {});
  const walkTo = h.walkTo || null;
  const enabled = h.enabled !== false;
  const traits = () => (bot._darwinTraits || {});
  const visited = new Map(); // cellKey -> times the body stood there

  const quiet = (stage, e) => { try { log({ stage, err: String(e && e.message || e) }); } catch (e2) {} };
  const noteVisit = (x, z) => { const k = cellKey(x, z); visited.set(k, (visited.get(k) || 0) + 1); };
  const visitCount = (x, z) => visited.get(cellKey(x, z)) || 0;

  // what the body already wears on one slot (best effort: newer mineflayer first, slot ids after)
  const equippedName = (slot) => {
    try {
      const idx = { 'head': 5, 'torso': 6, 'legs': 7, 'feet': 8, 'off-hand': 45 }[slot];
      const it = bot.inventory && bot.inventory.slots ? bot.inventory.slots[idx] : null;
      if (it && it.name) return it.name;
    } catch (e) {}
    return null;
  };

  // put on the best armor carried, piece by piece; skips slots already wearing better
  async function autoArmor() {
    const notes = [];
    if (!enabled || !bot.entity) return notes;
    for (const slot of ARMOR_SLOTS) {
      const best = bestArmorFor(invItems(), slot);
      if (!best) continue;
      const worn = equippedName(slot);
      if (worn && armorScore(worn) >= armorScore(best.name)) continue;
      try { await bot.equip(best, slot); notes.push({ kind: 'armor', slot, item: best.name, note: `your body put on ${best.name.replace(/_/g, ' ')} before you thought of it` }); }
      catch (e) { quiet('auto_armor', e); }
    }
    return notes;
  }

  const nearestHostile = (range) => {
    let best = null, bd = range;
    for (const id in entitiesOf()) {
      const e = entitiesOf()[id];
      if (!e || !e.position || e === bot.entity) continue;
      if (!isHostileEntity(e)) continue;
      const d = e.position.distanceTo(pos());
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  };

  // the emergency tick: lava, drowning, mortal fear, hunger. Returns what it did.
  // ctx (all optional): busy(), airGauge(), flee(threat), eat(item), moveAway()
  async function survivalTick(ctx) {
    ctx = ctx || {};
    const notes = [];
    if (!enabled || !bot.entity) return notes;
    const me = pos();
    if (!me) return notes;
    const t = traits();

    // in lava or fire: the water bucket if carried, else away from the burn
    try {
      const feet = bot.blockAt(me.offset(0, -0.5, 0));
      const torso = bot.blockAt(me.offset(0, 0.5, 0));
      const nm = (b) => String((b && b.name) || '');
      const burning = nm(feet).includes('lava') || nm(torso).includes('lava') || nm(feet).includes('fire') || nm(torso).includes('fire');
      if (burning) {
        const bucket = invItems().find(i => i && i.name === 'water_bucket');
        if (bucket) {
          try {
            await bot.equip(bucket, 'hand');
            if (typeof bot.activateItem === 'function') { try { await bot.activateItem(); } catch (e) { quiet('bucket_pour', e); } }
            notes.push({ kind: 'lava', note: 'your body reached for the water bucket against the burn' });
          } catch (e) { quiet('bucket_equip', e); }
        } else if (ctx.moveAway) {
          await ctx.moveAway();
          notes.push({ kind: 'lava', note: 'your body pulled itself away from the burn' });
        }
        return notes; // nothing else matters while the body burns
      }
    } catch (e) { quiet('lava_check', e); }

    // drowning: kick toward the air unless a swim or a walk is already running
    try {
      const air = ctx.airGauge ? ctx.airGauge() : bot.oxygenLevel;
      const busy = ctx.busy ? ctx.busy() : false;
      if (typeof air === 'number' && air <= 8 && !busy) {
        const torso = bot.blockAt(me.offset(0, 0.5, 0));
        if (torso && String(torso.name || '').includes('water')) {
          try {
            bot.setControlState('jump', true);
            setTimeout(() => { try { bot.setControlState('jump', false); } catch (e) {} }, 1500);
            notes.push({ kind: 'breath', note: `your lungs burned (breath ${air} of 20) and your legs kicked you upward` });
          } catch (e) { quiet('swim_up', e); }
          return notes;
        }
      }
    } catch (e) { quiet('air_check', e); }

    // mortal fear: at or below fleeHp with a hostile near, run
    try {
      const hp = bot.health;
      const fleeHp = (t.fleeHp !== undefined ? t.fleeHp : 5);
      if (Number.isFinite(hp) && hp > 0 && hp <= fleeHp) {
        const threat = nearestHostile(12);
        if (threat) {
          if (ctx.flee) {
            await ctx.flee(threat);
            notes.push({ kind: 'flee', note: `hurt to ${Math.round(hp)} of 20 with ${String(threat.name || 'a hostile').replace(/_/g, ' ')} at the body's side, your legs ran before you asked them to` });
          }
          return notes;
        }
      }
    } catch (e) { quiet('flee_check', e); }

    // hunger: below eatFood, safe (no hostile within 6 blocks) and idle, the best carried food
    try {
      const food = bot.food;
      const eatAt = (t.eatFood !== undefined ? t.eatFood : 12);
      if (Number.isFinite(food) && food <= eatAt && !(ctx.busy && ctx.busy()) && !nearestHostile(6)) {
        const best = chooseFood(invItems(), bot.registry);
        if (best && ctx.eat) {
          await ctx.eat(best);
          notes.push({ kind: 'eat', note: `hungry (${Math.round(food)} of 20) and safe, your body ate ${best.name.replace(/_/g, ' ')}` });
        }
      }
    } catch (e) { quiet('eat_check', e); }

    return notes;
  }

  // smart melee: best blade in hand, shield in the off-hand, chase, kite, jump-crit.
  // target: an entity. ctx: { num, reach?, abandoned?() } - abandoned() true stops at once.
  // Returns { done, died, gaveUp, pulledAway }.
  async function melee(target, ctx) {
    ctx = ctx || {};
    const num = Math.max(1, ctx.num || 1);
    const reach = ctx.reach || 4.6;
    let done = 0, died = false, gaveUp = null, pulledAway = false;
    if (!enabled || !target || !bot.entity) return { done, died, pulledAway, gaveUp: 0 };

    try {
      const heldName = bot.heldItem ? bot.heldItem.name : '';
      const best = bestWeaponFrom(invItems());
      if (best && best.name !== heldName) await bot.equip(best, 'hand');
    } catch (e) { quiet('weapon_equip', e); }
    try {
      const off = equippedName('off-hand');
      if (!off) {
        const shield = invItems().find(i => i && i.name === 'shield');
        if (shield) await bot.equip(shield, 'off-hand');
      }
    } catch (e) { quiet('shield_equip', e); }

    while (done < num) {
      if (ctx.abandoned && ctx.abandoned()) { pulledAway = true; break; }
      if (!target.isValid) { died = true; break; }
      const me = pos();
      if (!me) break;
      let d = target.position.distanceTo(me);
      const name = String(target.name || '').toLowerCase();

      // close the distance: a short re-goal every step, so a moving target is chased smoothly
      if (d > reach) {
        if (walkTo) { try { await walkTo(target.position.x, target.position.y, target.position.z, 2, Math.min(15000, 2000 + d * 250)); } catch (e) { quiet('chase', e); } }
        if (ctx.abandoned && ctx.abandoned()) { pulledAway = true; break; }
        if (!target.isValid) { died = true; break; }
        const d2 = target.position.distanceTo(pos());
        if (d2 > reach) { gaveUp = Math.round(d2); break; }
        continue;
      }

      // a creeper that came too close is not struck: the body backs away first
      if (name.includes('creeper') && d < 3.5) {
        try {
          await bot.lookAt(target.position.offset(0, 0.8, 0), true);
          bot.setControlState('back', true);
          await new Promise(r => setTimeout(r, 400));
          bot.setControlState('back', false);
        } catch (e) { quiet('kite_creeper', e); }
        continue; // re-judge the distance after backing up; no swing counted
      }

      try {
        await bot.lookAt(target.position.offset(0, 0.8, 0), true);
        // a jump-crit when the fat is there to spend and the blast is not one breath away
        const safeJump = !name.includes('creeper') && (bot.food === undefined || bot.food > 6) && d < 3;
        try { if (safeJump) bot.setControlState('jump', true); } catch (e) {}
        bot.attack(target);
        if (safeJump) { await new Promise(r => setTimeout(r, 120)); try { bot.setControlState('jump', false); } catch (e) {} }
        done++;
        await new Promise(r => setTimeout(r, 380));
      } catch (e) { quiet('strike', e); break; }
    }
    return { done, died, gaveUp, pulledAway };
  }

  // walkable surface at (x, z) near level y: the top solid block with two empty blocks over it,
  // or null when the column holds no ground a body could stand on
  function surfaceAt(x, y, z) {
    try {
      for (let yy = y + 6; yy >= y - 8; yy--) {
        const b = bot.blockAt(new Vec3(x, yy, z));
        if (!b || b.name === 'air' || (b.boundingBox !== 'block' && b.boundingBox !== 'solid')) continue;
        const above1 = bot.blockAt(new Vec3(x, yy + 1, z));
        const above2 = bot.blockAt(new Vec3(x, yy + 2, z));
        const open = (bb) => !bb || bb === 'empty';
        if (above1 && above1.name !== 'air' && !open(above1.boundingBox)) continue;
        if (above2 && above2.name !== 'air' && !open(above2.boundingBox)) continue;
        return { x, y: yy + 1, z, block: b.name };
      }
    } catch (e) { quiet('surface', e); }
    return null;
  }

  // the frontier: the least-visited compass sector with walkable ground, near first on a tie.
  // Returns { sector, x, y, z, visits } or null when no sector holds ground.
  function pickFrontierSector(range) {
    const me = pos();
    if (!me) return null;
    const r = Math.max(8, range || 48);
    const baseY = Math.floor(me.y);
    const candidates = [];
    for (const word of Object.keys(DIRS)) {
      const d = DIRS[word];
      for (const dist of [r, Math.round(r * 0.6), Math.round(r * 0.3), Math.round(r * 0.2), 6]) {
        const cx = Math.round(me.x + d[0] * dist);
        const cz = Math.round(me.z + d[1] * dist);
        const s = surfaceAt(cx, baseY, cz);
        if (!s) continue; // no ground that far: try nearer
        candidates.push({ sector: word, x: s.x, y: s.y, z: s.z, visits: visitCount(s.x, s.z), dist });
        break;
      }
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => (a.visits - b.visits) || (a.dist - b.dist));
    const pick = candidates[0];
    return { sector: pick.sector, x: pick.x, y: pick.y, z: pick.z, visits: pick.visits };
  }

  // walk the frontier and report what the new ground held
  async function explore(ctx) {
    ctx = ctx || {};
    if (!enabled || !bot.entity) return { said: 'your body keeps still; its reflexes are switched off', ok: false };
    const me = pos();
    if (me) noteVisit(me.x, me.z);
    const plan = pickFrontierSector(ctx.range);
    if (!plan) return { said: 'you looked for ground you have not seen, but no walkable ground lies in any direction you know', ok: false };
    let walked = true;
    if (walkTo) {
      const r = await walkTo(plan.x, plan.y, plan.z, 2, ctx.walkTimeoutMs || 180000).catch((e) => ({ arrived: false, err: String(e && e.message || e) }));
      walked = !!(r && r.arrived);
    }
    const after = pos() || me;
    noteVisit(after.x, after.z);
    const seen = summarizeAround(after, ctx.sight || 24);
    if (!walked) {
      return { said: `you set out ${plan.sector} toward ground you had not seen, but did not arrive; you stand at ${Math.floor(after.x)}, ${Math.floor(after.y)}, ${Math.floor(after.z)}${seen.text ? '; ' + seen.text : ''}`, ok: false, sector: plan.sector };
    }
    return {
      said: `you walked ${plan.sector} toward ${plan.visits === 0 ? 'ground no memory of yours had touched' : `ground your legs remembered ${plan.visits} time${plan.visits === 1 ? '' : 's'} before`} and stand at ${Math.floor(after.x)}, ${Math.floor(after.y)}, ${Math.floor(after.z)}${seen.text ? '; newly around you: ' + seen.text : ''}`,
      ok: true, sector: plan.sector,
    };
  }

  // what the new ground holds: ores, trees, water, lava, and the beings within sight
  function summarizeAround(me, sight) {
    const kinds = new Map(); // block name -> count seen on the surface
    let ores = 0, logs = 0, water = 0, lava = 0;
    try {
      const baseY = Math.floor(me.y);
      for (let dx = -sight; dx <= sight; dx += 3) {
        for (let dz = -sight; dz <= sight; dz += 3) {
          const s = surfaceAt(Math.floor(me.x) + dx, baseY, Math.floor(me.z) + dz);
          if (!s) continue;
          const n = s.block;
          kinds.set(n, (kinds.get(n) || 0) + 1);
          if (n.endsWith('_ore') || n.includes('ancient_debris')) ores++;
          else if (n.endsWith('_log')) logs++;
          else if (n.includes('water')) water++;
          else if (n.includes('lava')) lava++;
        }
      }
    } catch (e) { quiet('summarize', e); }
    const beings = [];
    try {
      for (const id in entitiesOf()) {
        const e = entitiesOf()[id];
        if (!e || !e.position || e === bot.entity) continue;
        const nm = String(e.name || '');
        if (nm === 'item' || nm === 'arrow' || nm === 'experience_orb') continue;
        const d = e.position.distanceTo(me);
        if (d > sight + 8) continue;
        beings.push({ name: nm || e.username || 'being', d: Math.round(d) });
      }
      beings.sort((a, b) => a.d - b.d);
    } catch (e) { quiet('beings', e); }
    const parts = [];
    const topBlocks = [...kinds.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n]) => n.replace(/_/g, ' '));
    if (topBlocks.length) parts.push(topBlocks.join(', '));
    if (ores) parts.push(`${ores} signs of ore`);
    if (logs) parts.push(`${logs} tree trunks`);
    if (water) parts.push('water');
    if (lava) parts.push('lava');
    if (beings.length) parts.push(`beings near: ${beings.slice(0, 4).map(b => `${b.name.replace(/_/g, ' ')} ${b.d} blocks`).join(', ')}`);
    return { text: parts.join('; '), beings: beings.length, ores, logs };
  }

  return {
    autoArmor, survivalTick, melee, explore, pickFrontierSector, surfaceAt,
    noteVisit, visitCount, visited, summarizeAround, nearestHostile,
  };
}

module.exports = {
  create, armorScore, armorTier, bestArmorFor, bestWeaponFrom, chooseFood, isHostileEntity,
  cellKey, ARMOR_TIERS, ARMOR_SLOTS, WEAPON_ORDER, HOSTILE_NAMES,
};
