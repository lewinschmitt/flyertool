// Regel beim Bearbeiten: Gebiete überlappen sich nicht. Eine neu gezeichnete Fläche wird an den
// bestehenden Gebieten abgeschnitten – man darf also grosszügig über die Nachbarn hinaus zeichnen,
// die gemeinsame Grenze stimmt danach genau.
import { difference, union } from 'polyclip-ts';

const multi = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);
// Fläche eines Rings in m² (für Zürich genau genug: Längengrade mit cos der Breite gestaucht).
function ringArea(ring) {
  const k = 111320 * 111320 * Math.cos((ring[0][1] * Math.PI) / 180);
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i += 1) sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return Math.abs(sum / 2) * k;
}
const polyArea = (poly) => poly.slice(1).reduce((a, hole) => a - ringArea(hole), ringArea(poly[0]));
const areaOf = (polys) => polys.reduce((a, p) => a + polyArea(p), 0);
function bbox(polys) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const poly of polys) for (const [x, y] of poly[0]) {
    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
  }
  return b;
}
const apart = (a, b) => a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1];
const round = (polys) => polys.map((poly) => poly.map((ring) => ring.map(([x, y]) => [+x.toFixed(7), +y.toFixed(7)])));

/**
 * Schneidet `geometry` an den Flächen in `others` ab.
 * Ergebnis: { geometry, trimmed } – oder null, wenn nichts Brauchbares übrig bleibt.
 * Punkte bleiben unverändert. Wirft bei ungültigen Flächen.
 */
export function withoutOverlap(geometry, others) {
  if (geometry.type === 'Point') return { geometry, trimmed: false };
  // union() bereinigt auch Flächen, deren Rand sich selbst kreuzt.
  const subject = union(multi(geometry));
  if (!subject.length) return null;
  const before = areaOf(subject);
  const box = bbox(subject);
  const clips = others.filter((o) => o.type !== 'Point').map(multi).filter((o) => !apart(box, bbox(o)));
  let rest = clips.length ? difference(subject, ...clips) : subject;
  // Splitter jenseits eines Nachbarn fallen weg.
  const largest = Math.max(0, ...rest.map(polyArea));
  rest = rest.filter((p) => polyArea(p) >= Math.max(200, largest * 0.05));
  if (!rest.length) return null;
  rest = round(rest);
  return {
    geometry: rest.length === 1 ? { type: 'Polygon', coordinates: rest[0] } : { type: 'MultiPolygon', coordinates: rest },
    trimmed: before - areaOf(rest) > 20,
  };
}

// ---- Vergessene Häuser einem Gebiet zuschlagen ----------------------------------
function hull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), q) <= 0) lower.pop(); lower.push(q); }
  for (const q of p.reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), q) <= 0) upper.pop(); upper.push(q); }
  const ring = lower.slice(0, -1).concat(upper.slice(0, -1));
  return [...ring, ring[0]];
}

/**
 * Erweitert `geometry` um die Gebäude in `houses` (Ringe aus [lng, lat]). Jedes Haus wird über einen
 * schmalen Keil mit der nächstgelegenen Stelle der Grenze verbunden, damit das Gebiet zusammenhängt.
 * Was in Nachbargebiete ragt, wird wie beim Zeichnen abgeschnitten.
 * Ergebnis: { geometry, added } – added = Zuwachs in m².
 */
export function extendArea(geometry, houses, others) {
  if (geometry.type === 'Point') throw new Error('point');
  const base = union(multi(geometry));
  const lat = base[0][0][0][1];
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110570;
  const edges = base.flatMap((poly) => poly[0].slice(1).map((b, i) => [poly[0][i], b]));
  // Haus mit Rand von PAD Metern (konvexe Hülle der um ein Achteck verschobenen Eckpunkte): Nachbarhäuser
  // verschmelzen so zu einem Band statt zu einzelnen Zacken.
  const PAD = 8;
  const pad = (ring) => hull(ring.flatMap(([x, y]) => [...Array(8)].map((_, k) => [
    x + (PAD * Math.cos((k * Math.PI) / 4)) / kx, y + (PAD * Math.sin((k * Math.PI) / 4)) / ky])));
  const wedges = houses.map((raw) => {
    const ring = pad(raw);
    const c = ring.reduce((s, p) => [s[0] + p[0] / ring.length, s[1] + p[1] / ring.length], [0, 0]);
    // Nächster Punkt auf der Grenze, gerechnet in Metern.
    let best = null;
    for (const [a, b] of edges) {
      const dx = (b[0] - a[0]) * kx, dy = (b[1] - a[1]) * ky;
      const len = Math.hypot(dx, dy) || 1;
      const t = Math.max(0, Math.min(1, (((c[0] - a[0]) * kx) * dx + ((c[1] - a[1]) * ky) * dy) / (len * len)));
      const d = Math.hypot((a[0] - c[0]) * kx + t * dx, (a[1] - c[1]) * ky + t * dy);
      if (!best || d < best.d) best = { d, a, b, t, len };
    }
    // Zwei Punkte je 4 m beidseits davon auf der Grenze: so ist die Verbindung breit genug.
    const at = (t) => [best.a[0] + (best.b[0] - best.a[0]) * t, best.a[1] + (best.b[1] - best.a[1]) * t];
    const step = 6 / best.len;
    return [hull([...ring, at(Math.max(0, best.t - step)), at(Math.min(1, best.t + step))])];
  });
  let grown = union(base, ...wedges.map((w) => [w]));
  // Kleine Löcher zwischen den angefügten Häusern schliessen.
  grown = grown.map((poly) => [poly[0], ...poly.slice(1).filter((hole) => ringArea(hole) > 400)]);
  const box = bbox(grown);
  const clips = others.filter((o) => o.type !== 'Point').map(multi).filter((o) => !apart(box, bbox(o)));
  if (clips.length) grown = difference(grown, ...clips);
  grown = round(grown.filter((p) => polyArea(p) >= 20));
  if (!grown.length) return null;
  return {
    geometry: grown.length === 1 ? { type: 'Polygon', coordinates: grown[0] } : { type: 'MultiPolygon', coordinates: grown },
    added: areaOf(grown) - areaOf(base),
  };
}
