// surface_y.js: print the verified solid-ground surface Y at (x, z), so launch scripts never
// trust a biome locate's Y (which can be an ocean floor or a cave ceiling) when placing founders.
// usage: node surface_y.js <x> <z>   -> prints one integer: the Y of the first air that stands
// directly on solid ground in that column; exit 1 if no such place was found (water, void,
// unloaded chunks); exit 2 on bad usage. The suite falls back to a safe Y when it fails.
const mineflayer = require('mineflayer');
const { Vec3 } = require('vec3');

const [xArg, zArg] = process.argv.slice(2);
const x = parseInt(xArg, 10), z = parseInt(zArg, 10);
if (!Number.isFinite(x) || !Number.isFinite(z)) { console.error('usage: node surface_y.js <x> <z>'); process.exit(2); }

const bot = mineflayer.createBot({ host: process.env.MC_HOST || '127.0.0.1', port: parseInt(process.env.MC_PORT || '25565', 10),
  username: 'Surf_' + Math.floor(Math.random() * 9000 + 1000), version: process.env.MC_VERSION || '1.21.4', auth: 'offline' });
const isSolid = (b) => b && (b.boundingBox === 'block' || b.boundingBox === 'solid');
const isAirish = (b) => !b || b.boundingBox === 'empty';
const kill = (code) => { try { bot.quit(); } catch (e) {} setTimeout(() => process.exit(code), 500); };

bot.once('spawn', async () => {
  try { await bot.waitForChunksToLoad(); } catch (e) {}
  await new Promise(r => setTimeout(r, 1500));
  // scan the column from high to low: the surface is the first air directly above solid ground
  let found = null;
  for (let y = 318; y >= -60; y--) {
    let above = null, at = null, below = null;
    try { above = bot.blockAt(new Vec3(x, y + 1, z)); at = bot.blockAt(new Vec3(x, y, z)); below = bot.blockAt(new Vec3(x, y - 1, z)); }
    catch (e) { continue; }
    if (isAirish(above) && isAirish(at) && isSolid(below)) { found = y; break; } // y: air with ground under it
  }
  if (found === null) { console.error('NO_SOLID_SURFACE ' + x + ' ' + z); kill(1); return; }
  console.log(found);
  kill(0);
});
bot.on('kicked', r => { console.error('kicked:', String(r).slice(0, 120)); process.exit(1); });
bot.on('error', e => { console.error('error:', e.message); });
bot.on('end', () => {});
setTimeout(() => { console.error('surface_y timeout'); try { bot.quit(); } catch (e) {} process.exit(1); }, 45000);
