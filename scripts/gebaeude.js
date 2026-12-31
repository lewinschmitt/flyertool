// Erzeugt die Gebäude zum Abhaken (public/gebaeude/*.json) aus OpenStreetMap.
// Aufruf: node scripts/gebaeude.js   (lädt ~90 Kacheln von api.openstreetmap.org, ca. 2 Minuten)
//
// Die Gebäude werden nicht pro Gebiet, sondern in einem festen Raster abgelegt: So stimmen sie auch,
// wenn ein Gebiet neu gezeichnet wird – die App wählt die Gebäude anhand der aktuellen Fläche aus.
// Daten © OpenStreetMap-Mitwirkende, ODbL.
import { mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { GRENZEN } from '../lib/grenzen.js';

// Raster der Gebäudedateien: ein Feld ist 0.005° × 0.0025° (ca. 380 × 280 m). Gleiche Werte in public/app.js.
const CELL = [0.005, 0.0025];
const cellKey = (lon, lat) => `${Math.floor(lon / CELL[0])}_${Math.floor(lat / CELL[1])}`;

const OUT = new URL('../public/gebaeude/', import.meta.url);
const CACHE = process.env.OSM_CACHE ? new URL(`file://${process.env.OSM_CACHE.replace(/\/?$/, '/')}`) : null;

// Gebäude ohne Briefkasten.
const SKIP = new Set(['garage', 'garages', 'shed', 'roof', 'hut', 'carport', 'kiosk', 'toilets', 'service',
  'transformer_tower', 'bunker', 'ruins', 'construction', 'greenhouse', 'parking', 'cabin', 'bridge',
  'container', 'tank', 'silo', 'water_tower', 'gatehouse', 'shelter', 'no', 'storage_tank', 'pavilion']);

// Ausdehnung aller Gebiete plus etwas Rand.
let [w, s, e, n] = [180, 90, -180, -90];
const walk = (c) => (typeof c[0] === 'number'
  ? ([w, s, e, n] = [Math.min(w, c[0]), Math.min(s, c[1]), Math.max(e, c[0]), Math.max(n, c[1])])
  : c.forEach(walk));
Object.values(GRENZEN).forEach((g) => walk(g.coordinates));
const STEP = [0.01, 0.005];
const x0 = Math.floor((w - 0.003) / STEP[0]) * STEP[0];
const y0 = Math.floor((s - 0.002) / STEP[1]) * STEP[1];

async function tile(bw, bs, be, bn) {
  const name = `${bw.toFixed(3)}_${bs.toFixed(3)}.json`;
  if (CACHE) try { return JSON.parse(await readFile(new URL(name, CACHE), 'utf8')); } catch { /* laden */ }
  const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${[bw, bs, be, bn].map((v) => v.toFixed(5)).join(',')}`;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'flyer-tool-gebaeude/1.0' }, signal: AbortSignal.timeout(90000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (CACHE) { await mkdir(CACHE, { recursive: true }); await writeFile(new URL(name, CACHE), text); }
      return JSON.parse(text);
    } catch (err) {
      if (attempt >= 4) throw err;
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
}

const nodes = new Map();
const ways = new Map();
const relations = new Map();
let tiles = 0;
for (let x = x0; x < e + 0.003; x += STEP[0]) {
  for (let y = y0; y < n + 0.002; y += STEP[1]) {
    const data = await tile(x, y, x + STEP[0], y + STEP[1]);
    for (const el of data.elements) {
      if (el.type === 'node') nodes.set(el.id, el);
      else if (el.type === 'way') ways.set(el.id, el);
      else if (el.type === 'relation') relations.set(el.id, el);
    }
    tiles += 1;
    process.stdout.write(`\rKacheln: ${tiles}`);
  }
}
console.log();

const ringOf = (way) => {
  const pts = way?.nodes?.map((id) => nodes.get(id)).filter(Boolean);
  if (!pts || pts.length < 4 || pts.length !== way.nodes.length || way.nodes[0] !== way.nodes.at(-1)) return null;
  return pts.map((p) => [p.lon, p.lat]);
};
const inside = ([x, y], ring) => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
};
const area = (r) => Math.abs(r.reduce((sum, p, i) => { const q = r[(i + 1) % r.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
const M2 = 111320 * 75300; // Grad² → m² auf dieser Breite (ungefähr)

// Gebäude sammeln: geschlossene Wege, bei Multipolygonen der grösste äussere Ring.
const buildings = [];
const used = new Set();
const keep = (tags) => tags?.building && !SKIP.has(tags.building);
for (const r of relations.values()) {
  if (!keep(r.tags) || r.tags.type !== 'multipolygon') continue;
  const rings = r.members.filter((m) => m.type === 'way' && m.role === 'outer').map((m) => ringOf(ways.get(m.ref))).filter(Boolean);
  if (!rings.length) continue;
  rings.sort((a, b) => area(b) - area(a));
  buildings.push({ id: `r${r.id}`, tags: r.tags, ring: rings[0] });
  r.members.forEach((m) => used.add(m.ref));
}
for (const wy of ways.values()) {
  if (used.has(wy.id) || !keep(wy.tags)) continue;
  const ring = ringOf(wy);
  if (ring) buildings.push({ id: `w${wy.id}`, tags: wy.tags, ring });
}

// Adressen: am Gebäude selbst oder als Adresspunkt darin.
const addr = (t) => (t?.['addr:housenumber'] && t['addr:street'] ? [t['addr:street'], t['addr:housenumber']] : null);
const byCell = new Map();
const put = (b, [x, y]) => { const k = cellKey(x, y); if (!byCell.has(k)) byCell.set(k, []); byCell.get(k).push(b); };
const nodeCells = new Map();
for (const nd of nodes.values()) {
  const a = addr(nd.tags);
  if (!a) continue;
  const k = cellKey(nd.lon, nd.lat);
  if (!nodeCells.has(k)) nodeCells.set(k, []);
  nodeCells.get(k).push({ p: [nd.lon, nd.lat], a });
}
const near = (x, y) => [-1, 0, 1].flatMap((dx) => [-1, 0, 1].flatMap((dy) => nodeCells.get(cellKey(x + dx * CELL[0], y + dy * CELL[1])) || []));

const sortAddr = (a, b) => a[0].localeCompare(b[0], 'de') || a[1].localeCompare(b[1], 'de', { numeric: true });
let withAddr = 0, dropped = 0;
for (const b of buildings) {
  const xs = b.ring.map((p) => p[0]), ys = b.ring.map((p) => p[1]);
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const c = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  if (c[0] < w - 0.003 || c[0] > e + 0.003 || c[1] < s - 0.002 || c[1] > n + 0.002) continue;
  const list = [];
  const own = addr(b.tags);
  if (own) list.push(own);
  for (const pt of near(...c)) {
    if (pt.p[0] >= box[0] && pt.p[0] <= box[2] && pt.p[1] >= box[1] && pt.p[1] <= box[3] && inside(pt.p, b.ring)) list.push(pt.a);
  }
  const m2 = area(b.ring) * M2;
  // Ohne Adresse nur grössere Wohn- und Geschäftshäuser – kleine Nebenbauten haben keinen Briefkasten.
  if (!list.length && (m2 < 60 || !['yes', 'residential', 'apartments', 'house', 'detached', 'semidetached_house', 'terrace', 'commercial', 'retail', 'office', 'mixed', 'school', 'dormitory'].includes(b.tags.building))) { dropped += 1; continue; }
  if (list.length) withAddr += 1;
  // «Hardstrasse 12, 14 · Röntgenstrasse 3»
  const uniq = [...new Map(list.map((a) => [a.join(' '), a])).values()].sort(sortAddr);
  const streets = new Map();
  for (const [st, nr] of uniq) { if (!streets.has(st)) streets.set(st, []); streets.get(st).push(nr); }
  const label = [...streets].map(([st, nrs]) => `${st} ${nrs.join(', ')}`).join(' · ');
  // Kompakt: Koordinaten auf ~1 m gerundet, letzter Punkt (= erster) weggelassen.
  const ring = b.ring.slice(0, -1).map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5]);
  put([b.id, label, ring], c);
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
let bytes = 0, count = 0;
for (const [k, list] of byCell) {
  const json = JSON.stringify(list);
  bytes += json.length; count += list.length;
  await writeFile(new URL(`${k}.json`, OUT), json);
}
console.log(`Gebäude: ${count} in ${byCell.size} Rasterfeldern (${withAddr} mit Adresse, ${dropped} Nebenbauten weggelassen), ${(bytes / 1024).toFixed(0)} KB.`);
