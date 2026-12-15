// lib/datapack_recipes.js
// Loads crafting_shaped and crafting_shapeless JSON files from active server datapacks into a
// prismarine-registry / bot.registry so bot.recipesFor() and bot.craft() see custom counterfactual
// recipes alongside vanilla ones. Only reads paths that actually exist on disk (by default
// $SERVER_DIR/world/datapacks, or DARWIN_DATAPACKS if set), so vanilla worlds stay vanilla.

'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_SERVER_DIR = path.join(os.homedir(), 'minecraft-server');

function resolveDatapackRoots(explicitRoots) {
  if (Array.isArray(explicitRoots)) return explicitRoots.filter(Boolean);
  const env = process.env.DARWIN_DATAPACKS;
  if (env !== undefined) {
    const trimmed = String(env).trim();
    if (!trimmed || trimmed === '0' || trimmed === 'none' || trimmed === 'false') return [];
    return trimmed.split(/[,\n:]/).map(s => s.trim()).filter(Boolean);
  }
  const srv = process.env.SERVER_DIR || DEFAULT_SERVER_DIR;
  return [path.join(srv, 'world', 'datapacks')];
}

function stripNamespace(name) {
  const s = String(name || '').trim();
  if (!s || s.startsWith('#')) return null;
  const idx = s.indexOf(':');
  return idx >= 0 ? s.slice(idx + 1) : s;
}

function resolveIngredientId(entry, itemsByName) {
  if (!entry) return null;
  if (Array.isArray(entry)) {
    for (const sub of entry) {
      const id = resolveIngredientId(sub, itemsByName);
      if (id !== null) return id;
    }
    return null;
  }
  if (typeof entry === 'string') {
    const k = stripNamespace(entry);
    return k && itemsByName[k] ? itemsByName[k].id : null;
  }
  if (typeof entry === 'object') {
    if (entry.item) return resolveIngredientId(entry.item, itemsByName);
    if (entry.id) return resolveIngredientId(entry.id, itemsByName);
  }
  if (type === 'smelting' || type === 'blasting' || type === 'smoking') {
    const ingId = resolveIngredientId(doc.ingredient, itemsByName);
    const ingShort = ingId !== null ? stripNamespace(typeof doc.ingredient === 'string' ? doc.ingredient : (doc.ingredient && (doc.ingredient.item || doc.ingredient.id))) : null;
    if (!ingShort) return null;
    return { kind: 'smelt', resultName: resShort, ingredient: ingShort, type };
  }

  return null;
}

function collectPackDirs(rootDir) {
  if (!rootDir || !fs.existsSync(rootDir)) return [];
  const packs = [];
  if (fs.existsSync(path.join(rootDir, 'data'))) {
    packs.push(rootDir);
    return packs;
  }
  let entries = [];
  try { entries = fs.readdirSync(rootDir, { withFileTypes: true }); } catch (e) { return []; }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const p = path.join(rootDir, ent.name);
    if (fs.existsSync(path.join(p, 'data'))) packs.push(p);
  }
  return packs;
}

function walkJsonFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const ent of entries) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJsonFiles(p, out);
    else if (ent.isFile() && ent.name.endsWith('.json')) out.push(p);
  }
  return out;
}

function parseRecipeJson(doc, itemsByName) {
  if (!doc || typeof doc !== 'object') return null;
  const type = stripNamespace(doc.type || '');
  const resObj = doc.result;
  const resName = resObj && typeof resObj === 'object' ? (resObj.id || resObj.item) : resObj;
  const resShort = stripNamespace(resName);
  const resItem = resShort ? itemsByName[resShort] : null;
  if (!resItem || typeof resItem.id !== 'number') return null;
  const count = Math.max(1, parseInt((resObj && resObj.count) || 1, 10) || 1);

  if (type === 'crafting_shaped') {
    if (!Array.isArray(doc.pattern) || !doc.pattern.length || !doc.key || typeof doc.key !== 'object') return null;
    const rows = doc.pattern.map(String);
    if (rows.length > 3 || rows.some(r => r.length === 0 || r.length > 3)) return null;
    const width = Math.max(...rows.map(r => r.length));
    const inShape = [];
    for (const row of rows) {
      const rArr = [];
      for (let x = 0; x < width; x++) {
        const ch = row[x] || ' ';
        if (ch === ' ') { rArr.push(null); continue; }
        const ingId = resolveIngredientId(doc.key[ch], itemsByName);
        if (ingId === null) return null;
        rArr.push(ingId);
      }
      inShape.push(rArr);
    }
    return { resultId: resItem.id, entry: { inShape, result: { id: resItem.id, count } } };
  }

  if (type === 'crafting_shapeless') {
    if (!Array.isArray(doc.ingredients) || !doc.ingredients.length || doc.ingredients.length > 9) return null;
    const ingredients = [];
    for (const ing of doc.ingredients) {
      const ingId = resolveIngredientId(ing, itemsByName);
      if (ingId === null) return null;
      ingredients.push(ingId);
    }
    return { resultId: resItem.id, entry: { ingredients, result: { id: resItem.id, count } } };
  }

  if (type === 'smelting' || type === 'blasting' || type === 'smoking') {
    const ingId = resolveIngredientId(doc.ingredient, itemsByName);
    const ingShort = ingId !== null ? stripNamespace(typeof doc.ingredient === 'string' ? doc.ingredient : (doc.ingredient && (doc.ingredient.item || doc.ingredient.id))) : null;
    if (!ingShort) return null;
    return { kind: 'smelt', resultName: resShort, ingredient: ingShort, type };
  }

  return null;
}

function recipeSignature(r) {
  return JSON.stringify({
    inShape: r.inShape || null,
    ingredients: r.ingredients || null,
    result: r.result ? { id: r.result.id, count: r.result.count || 1 } : null,
  });
}

function loadDatapackRecipes(registry, explicitRoots) {
  if (!registry || !registry.itemsByName) return 0;
  if (!registry.recipes || typeof registry.recipes !== 'object') registry.recipes = {};
  const roots = resolveDatapackRoots(explicitRoots);
  if (!roots.length) return 0;

  let added = 0;
  for (const root of roots) {
    for (const pack of collectPackDirs(root)) {
      const dataDir = path.join(pack, 'data');
      let namespaces = [];
      try { namespaces = fs.readdirSync(dataDir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch (e) { continue; }
      for (const ns of namespaces) {
        const files = []
          .concat(walkJsonFiles(path.join(dataDir, ns, 'recipe')))
          .concat(walkJsonFiles(path.join(dataDir, ns, 'recipes')));
        files.sort();
        for (const f of files) {
          let doc = null;
          try { doc = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { continue; }
          const parsed = parseRecipeJson(doc, registry.itemsByName);
          if (!parsed) continue;
          if (parsed.kind === 'smelt') {
            if (!registry._darwinSmelting || typeof registry._darwinSmelting !== 'object') registry._darwinSmelting = {};
            const list = registry._darwinSmelting[parsed.resultName] || (registry._darwinSmelting[parsed.resultName] = []);
            if (!list.includes(parsed.ingredient)) list.push(parsed.ingredient);
            continue;
          }
          const bucket = registry.recipes[parsed.resultId] || (registry.recipes[parsed.resultId] = []);
          const sig = recipeSignature(parsed.entry);
          if (bucket.some(existing => recipeSignature(existing) === sig)) continue;
          bucket.push(parsed.entry);
          added++;
        }
      }
    }
  }
  return added;
}

module.exports = {
  resolveDatapackRoots,
  parseRecipeJson,
  loadDatapackRecipes,
};
