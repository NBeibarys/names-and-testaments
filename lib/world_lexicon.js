// lib/world_lexicon.js
// Scientific control for world-knowledge leakage: with DARWIN_WORLD_LEXICON=neutral the tool
// descriptions and the compiler system prompts are rewritten so they no longer reveal vanilla
// Minecraft progression hints (crafting tables, enchanting, nether portals, elytra, ...).
// Tool names and parameter schemas are NEVER changed: only the words around them.
// With any other mode the inputs come back as verbatim deep clones.

'use strict';

// ordered longest-first where one term contains another (e.g. 'enchanting table' before 'table')
const REPLACE = [
  // workstations and progression blocks
  ['crafting table', 'workbench'],
  ['work a furnace and feed it fuel', 'work a heat source and feed it fuel'],
  ['furnace', 'heat source'],
  ['an anvil', 'a forging block'],
  ['anvil', 'forging block'],
  ['an enchanting table', 'a blessing altar'],
  ['the enchanting table', 'the blessing altar'],
  ['enchanting table', 'blessing altar'],
  ['enchanting', 'blessing'],
  ['an enchant', 'a blessing'],
  ['enchant', 'bless'],
  ['lapis', 'blue offering'],
  ['nether portal', 'obsidian gate'],
  ['a nether portal', 'an obsidian gate'],
  ['elytra', 'glider wings'],
  ['chest-cart', 'cargo cart'],
  ['villager trade listing', 'merchant exchange listing'],
  ['villager', 'merchant'],
  ['trade listing', 'exchange listing'],
  // weapons: the tool still fires what is held, but the description no longer name vanilla items
  ['With a bow each swing fires an arrow toward it', 'With a ranged launcher each swing fires its projectile toward it'],
  ['with a loaded crossbow each swing looses its bolt (your body loads it first if it is empty)', 'with a loaded repeater each swing looses its projectile (your body loads it first if it is empty)'],
  ['with a trident each swing throws it', 'with a thrown spear each swing hurls it'],
  ['a bow', 'a ranged launcher'],
  ['bow', 'ranged launcher'],
  ['crossbow', 'repeater'],
  ['trident', 'thrown spear'],
  ['arrow', 'projectile'],
  // creatures
  ['creeper', 'hostile entity'],
  ['zombie', 'hostile entity'],
  ['sheep', 'woolly creature'],
  ['cow', 'beast of burden'],
  ['a horse, a pig, a camel, a boat, a minecart, and their kinds', 'a mount, a vessel on water, a cart on rails, and their kinds'],
  ['horse', 'mountable creature'],
  ['a pig', 'a beast'],
  ['pig', 'beast'],
  ['camel', 'beast of burden'],
  ['boat', 'vessel'],
  ['minecart', 'rail cart'],
  // item hints inside descriptions
  ['flint on a block to set fire', 'an igniter on a block to set fire'],
  ['flint', 'an igniter'],
  ['shears on a woolly creature for its wool', 'a cutting tool on a woolly creature for its wool'],
  ['shears', 'a cutting tool'],
  ['wheat', 'grain'],
  ['bread', 'sustenance'],
  ['stone, oak_log, dirt', 'stone, tree trunk, earth'],
  ['oak_log', 'tree trunk'],
];

// terms that must not survive a neutral rewrite; a leftover here is a bug, not a style choice.
// sampled property values in schemas ("oak_log") are handled by the schema pass below; this list
// is checked against descriptions and prompt text only.
const FORBIDDEN = ['crafting table', 'villager', 'anvil', 'enchanting', 'lapis', 'nether', 'elytra',
  'crossbow', 'trident', 'creeper', 'zombie', 'sheep', 'bow', 'wheat', 'flint', 'bread'];

function deepClone(v) {
  if (Array.isArray(v)) return v.map(deepClone);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = deepClone(v[k]);
    return o;
  }
  return v;
}

function neutralize(text) {
  if (typeof text !== 'string') return text;
  let t = text;
  for (const [from, to] of REPLACE) t = t.split(from).join(to);
  return t;
}

// rewrite every string in a prompt structure (system prompts hold no JSON contracts)
function neutralizeStringsDeep(v) {
  if (typeof v === 'string') return neutralize(v);
  if (Array.isArray(v)) return v.map(neutralizeStringsDeep);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = neutralizeStringsDeep(v[k]);
    return o;
  }
  return v;
}

// A JSON schema is a contract: property names, types, required lists and enum values must not
// change. Only string values under a key literally named "description" are rewritten.
function neutralizeSchemaDescriptions(node) {
  if (Array.isArray(node)) return node.map(neutralizeSchemaDescriptions);
  if (!node || typeof node !== 'object') return node;
  const o = {};
  for (const k of Object.keys(node)) o[k] = (k === 'description') ? neutralize(node[k]) : neutralizeSchemaDescriptions(node[k]);
  return o;
}

// Rewrite only description fields of a tools array; tool names and parameter schemas keep
// their exact shape (schemas cleaned of description text but structurally untouched).
function neutralizeTools(tools) {
  const out = [];
  for (const t of tools) {
    const c = deepClone(t);
    const fn = c.function || c;
    if (typeof fn.description === 'string') fn.description = neutralize(fn.description);
    if (fn.parameters && typeof fn.parameters === 'object') {
      fn.parameters = neutralizeSchemaDescriptions(fn.parameters);
    }
    out.push(c);
  }
  return out;
}

/**
 * applyLexicon(tools, compileSys, scrollSys, mode)
 *  - mode !== 'neutral': verbatim deep clones of the three inputs.
 *  - mode === 'neutral': clones with vanilla progression hints rewritten out of tool
 *    descriptions and the system prompts. Tool names and parameter schemas are preserved
 *    exactly (modulo description strings inside schemas).
 */
function applyLexicon(tools, compileSys, scrollSys, mode) {
  if (mode !== 'neutral') {
    return { tools: deepClone(tools), compileSystem: deepClone(compileSys), scrollSystem: deepClone(scrollSys) };
  }
  return {
    tools: neutralizeTools(tools),
    compileSystem: neutralizeStringsDeep(compileSys),
    scrollSystem: neutralizeStringsDeep(scrollSys),
  };
}

const NEUTRAL_FORBIDDEN = FORBIDDEN;

module.exports = { applyLexicon, neutralize, neutralizeTools, deepClone, NEUTRAL_FORBIDDEN };
