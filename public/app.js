'use strict';

/* ---------- Hilfen ---------- */
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k) { try { return localStorage.getItem('flyer.' + k) || ''; } catch { return ''; } },
  set(k, v) { try { localStorage.setItem('flyer.' + k, v); } catch { /* privater Modus */ } },
};
// «12. Nov.» – bei älteren Einträgen mit Jahr, damit übernommene Notizen einzuordnen sind.
const day = (d) => {
  const t = new Date(d);
  return t.toLocaleDateString('de-CH', { day: 'numeric', month: 'short', ...(t.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
};
// Namen erscheinen überall als «Vorname N.» (gleiche Regel wie in lib/name.js).
function shortName(value) {
  const t = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (/[,&+/]| und /i.test(t)) return t;
  const parts = t.split(' ');
  const initial = parts.length > 1 ? [...parts.at(-1)][0] : '';
  return /\p{L}/u.test(initial) ? `${parts[0]} ${initial.toUpperCase()}.` : t;
}
const sameName = (a, b) => !!a && !!b && shortName(a).toLowerCase() === shortName(b).toLowerCase();
// «1000-1200» → 1200, «ca. 250» → 250, «» → 0
const flyerNum = (t) => { const m = /(\d+)(?:\s*[-–]\s*(\d+))?/.exec(t || ''); return m ? Number(m[2] || m[1]) : 0; };
const HAVE = 'bereits abgeholt';
// E-Mail-Adressen und Telefonnummern in (bereits maskiertem) Text antippbar machen.
const linkify = (safe) => safe
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, (m) => `<a href="mailto:${m}">${m}</a>`)
  .replace(/(?<![\w@.])\+?\d[\d ]{7,}\d/g, (m) => `<a href="tel:${m.replace(/ /g, '')}">${m}</a>`);
const STATUS = { free: 'frei', claimed: 'vergeben', done: 'verteilt' };
const LEGACY_PLANS = 'https://www.ps-ps.ch/gruene-6-10/karten/';
const MARK = { free: '', claimed: ' …', done: ' ✓' };

/* ---------- Zustand ---------- */
const params = new URLSearchParams(location.search);
const hashPw = new URLSearchParams(location.hash.slice(1)).get('pw');
if (hashPw) { store.set('pw', hashPw); history.replaceState(null, '', location.pathname + location.search); }

const S = {
  pw: store.get('pw'),
  name: shortName(store.get('name')),
  role: null,
  campaigns: [],
  pickups: [],
  elsewhere: [],
  campaign: Number(params.get('k') || store.get('campaign')) || null,
  areas: [],
  selected: null,
  view: 'map',
  drawing: null,
  three: false, // 3D-Ansicht aktiv
  tracking: null, // { id, edit } während «Häuser abhaken»
  gaps: null, // { list, index } während «Vergessene Häuser» (Admin)
  ignored: [],
  fitted: false,
  onlyFree: store.get('onlyFree') === '1',
};
const area = (id) => S.areas.find((a) => a.id === id);
const isMine = (a) => a.status !== 'free' && sameName(a.person, S.name);
const currentCampaign = () => S.campaigns.find((c) => c.id === S.campaign);

/* ---------- Server ---------- */
async function api(body) {
  const res = await fetch('/api/data' + (S.campaign ? '?c=' + S.campaign : ''), {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-password': encodeURIComponent(S.pw), 'x-name': encodeURIComponent(S.name) },
    body: body ? JSON.stringify({ campaign: S.campaign, ...body }) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    S.pw = ''; store.set('pw', '');
    login(S.role || hashPw || data.error ? 'Das Passwort stimmt nicht.' : '');
    throw new Error('auth');
  }
  // Gesperrt nach zu vielen falschen Passwörtern: wer noch nicht angemeldet war, tippt neu.
  if (res.status === 429 && !S.role) {
    S.pw = ''; store.set('pw', '');
    login(data.error || 'Zu viele Versuche – bitte später nochmals probieren.');
    throw new Error('auth');
  }
  if (data.areas) apply(data);
  if (!res.ok) { toast(data.error || 'Das hat leider nicht geklappt.'); throw new Error(data.error || 'error'); }
  return data;
}
const act = (body, okMessage) => api(body).then((data) => { if (data.notice || okMessage) toast(data.notice || okMessage); }).catch(() => {});

function apply(data) {
  S.role = data.role;
  S.campaigns = data.campaigns;
  S.pickups = data.pickups || [];
  S.elsewhere = data.elsewhere || [];
  S.ignored = data.ignored || [];
  S.campaign = data.campaign;
  S.areas = data.areas.sort((a, b) => (a.code || a.name).localeCompare(b.code || b.name, 'de', { numeric: true }));
  if (S.campaign) {
    store.set('campaign', String(S.campaign));
    history.replaceState(null, '', location.pathname + '?k=' + S.campaign);
  }
  // Noch nicht gesendete Häkchen nicht vom Serverstand überschreiben lassen.
  if (pending.size && S.tracking) {
    const a = area(S.tracking.id);
    if (a) applyStates(a, pending);
  }
  render();
  if (S.tracking) renderTracking();
  if (S.gaps) refreshGaps();
}

async function load(silent) {
  try { await api(); } catch (e) { if (!silent && e.message !== 'auth') console.warn(e); }
}

/* ---------- Karte ---------- */
const map = L.map('map', { zoomControl: false, zoomSnap: 0.25 }).setView([47.3975, 8.523], 13);
map.attributionControl.setPrefix(false);
// In der Übersicht sind die Marken klein und ein Antippen zoomt zuerst hinein.
const FAR = 13.5;
const markFar = () => map.getContainer().classList.toggle('far', map.getZoom() < FAR);
map.on('zoomend', markFar);
// Letzten Kartenausschnitt merken, damit man beim nächsten Besuch dort weitermacht.
const saveView = (lat, lng, zoom) => store.set('view', JSON.stringify([+lat.toFixed(5), +lng.toFixed(5), +zoom.toFixed(2)]));
const savedView = (() => { try { const v = JSON.parse(store.get('view')); return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v : null; } catch { return null; } })();
if (savedView) { map.setView([savedView[0], savedView[1]], savedView[2]); S.fitted = true; }
map.on('moveend', () => { if (!S.three) { const c = map.getCenter(); saveView(c.lat, c.lng, map.getZoom()); } });
// Doppeltippen auf ein Gebiet zählt wie einmal Antippen (siehe tap): kein zusätzliches Zoomen,
// das sich mit dem Öffnen der Angaben in die Quere käme.
const swallow = (e) => L.DomEvent.stop(e);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);
L.control.zoom({ position: 'topright' }).addTo(map);
map.pm.setLang('de');
const shapes = L.layerGroup().addTo(map);
const COLORS = { free: '#c4006a', claimed: '#f2b705', done: '#3f8f1f' };

// Äussere Ringe einer Fläche als Listen von [lng, lat].
const ringsOf = (g) => (g.type === 'Polygon' ? [g.coordinates[0]] : g.type === 'MultiPolygon' ? g.coordinates.map((p) => p[0]) : [])
  .filter((r) => Array.isArray(r) && r.length > 2);
const ringArea = (r) => r.reduce((sum, p, i) => { const q = r[(i + 1) % r.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

// Punkt für die Marke: Schwerpunkt der grössten Teilfläche. Liegt er ausserhalb (verwinkelte Gebiete),
// wird er auf gleicher Höhe in die Mitte des breitesten Stücks der Fläche geschoben.
function centerOf(a) {
  const g = a.geometry;
  if (g.type === 'Point') return L.latLng(g.coordinates[1], g.coordinates[0]);
  const ring = ringsOf(g).sort((p, q) => Math.abs(ringArea(q)) - Math.abs(ringArea(p)))[0];
  return (ring && ringLabel(ring)) || L.geoJSON(g).getBounds().getCenter();
}
function ringLabel(ring) {
  const area = ringArea(ring);
  if (!area) return null;
  let x = 0, y = 0;
  const cuts = [];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const f = p[0] * q[1] - q[0] * p[1];
    x += (p[0] + q[0]) * f; y += (p[1] + q[1]) * f;
  });
  x /= 6 * area; y /= 6 * area;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    if ((p[1] > y) !== (q[1] > y)) cuts.push(p[0] + ((y - p[1]) / (q[1] - p[1])) * (q[0] - p[0]));
  });
  cuts.sort((m, n) => m - n);
  let best = null;
  for (let i = 0; i + 1 < cuts.length; i += 2) {
    if (cuts[i] <= x && x <= cuts[i + 1]) return L.latLng(y, x);
    if (!best || cuts[i + 1] - cuts[i] > best[1] - best[0]) best = [cuts[i], cuts[i + 1]];
  }
  return L.latLng(y, best ? (best[0] + best[1]) / 2 : x);
}
// Ring an einem konvexen Vieleck abschneiden (Sutherland-Hodgman), beides als [lng, lat].
function clipRing(ring, clip) {
  const sign = Math.sign(ringArea(clip)) || 1;
  const inside = (p, a, b) => sign * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) >= 0;
  const cut = (p, q, a, b) => {
    const [x1, y1] = p, [x2, y2] = q, [x3, y3] = a, [x4, y4] = b;
    const d = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4) || 1e-12;
    const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / d;
    return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
  };
  let out = ring;
  for (let i = 0; i < clip.length && out.length; i += 1) {
    const a = clip[i], b = clip[(i + 1) % clip.length];
    const input = out;
    out = [];
    for (let j = 0; j < input.length; j += 1) {
      const p = input[j], q = input[(j + 1) % input.length];
      if (inside(q, a, b)) { if (!inside(p, a, b)) out.push(cut(p, q, a, b)); out.push(q); }
      else if (inside(p, a, b)) out.push(cut(p, q, a, b));
    }
  }
  return out;
}
// Wo die Marke eines Gebiets steht: in der Mitte des Teils, der gerade zu sehen ist. So weiss man auch
// nah herangezoomt immer, in welchem Gebiet man sich befindet. `view`: sichtbarer Ausschnitt als Vieleck.
function labelPoint(a, view) {
  if (a.geometry.type === 'Point' || !view) return centerOf(a);
  const pieces = ringsOf(a.geometry).map((r) => clipRing(r.slice(0, -1), view)).filter((r) => r.length > 2);
  if (!pieces.length) return centerOf(a);
  const best = pieces.sort((p, q) => Math.abs(ringArea(q)) - Math.abs(ringArea(p)))[0];
  return ringLabel([...best, best[0]]) || centerOf(a);
}
// Sichtbarer Teil der 2D-Karte ohne die Ränder, die von Legende, Knöpfen und Blatt verdeckt sind.
function view2d() {
  const { x: w, y: h } = map.getSize();
  const sheet = $('#sheet');
  const covered = sheet.hidden ? 0 : Math.max(0, map.getContainer().getBoundingClientRect().bottom - sheet.getBoundingClientRect().top);
  const top = 100, bottom = Math.min(h - 140, 30 + covered), side = 28;
  if (w < 120 || h - top - bottom < 60) return null;
  return [[side, top], [w - side, top], [w - side, h - bottom], [side, h - bottom]]
    .map(([x, y]) => { const ll = map.containerPointToLatLng([x, y]); return [ll.lng, ll.lat]; });
}
const boundsOf = (a) => (a.geometry.type === 'Point' ? L.latLngBounds([centerOf(a)]) : L.geoJSON(a.geometry).getBounds());
// Gebiet ins Bild holen: Flächen ganz zeigen, Punkte in der Nähe.
function focus(a, minZoom) {
  if (S.three && map3d) return focus3d(a, minZoom);
  if (a.geometry.type === 'Point') map.setView(centerOf(a), Math.max(map.getZoom(), minZoom));
  else map.fitBounds(boundsOf(a), { maxZoom: 16, paddingTopLeft: [24, 24], paddingBottomRight: [24, Math.round(map.getSize().y * 0.45)] });
}

// Antippen: Ist das Gebiet auf dem Bildschirm noch klein, will man näher heran; ist es gut
// zu erkennen, will man die Angaben sehen. Massgeblich ist die sichtbare Grösse, nicht die Zoomstufe.
const SMALL_PX = 80;
function looksSmall(a) {
  if (a.geometry.type === 'Point') return map.getZoom() < FAR;
  if (S.three && map3d) {
    const b = boundsOf(a);
    const pts = [[b.getWest(), b.getSouth()], [b.getEast(), b.getNorth()], [b.getWest(), b.getNorth()], [b.getEast(), b.getSouth()]].map((p) => map3d.project(p));
    return Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x)) < SMALL_PX
      && Math.max(...pts.map((p) => p.y)) - Math.min(...pts.map((p) => p.y)) < SMALL_PX;
  }
  const b = boundsOf(a);
  const ne = map.latLngToContainerPoint(b.getNorthEast()), sw = map.latLngToContainerPoint(b.getSouthWest());
  return Math.abs(ne.x - sw.x) < SMALL_PX && Math.abs(ne.y - sw.y) < SMALL_PX;
}
function tap(a) {
  if (looksSmall(a)) focus(a, 14.5);
  else select(a.id);
}
// Einmal auf die Marke tippen öffnet das Gebiet (siehe tap), zweimal zoomt hinein. Damit beim Doppeltippen
// nicht zuerst das Blatt aufgeht, wartet der einfache Tipp kurz, ob ein zweiter folgt.
const DOUBLE_MS = 280;
let tapTimer = null;
function oneOrTwo(single, double) {
  if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; double(); return; }
  tapTimer = setTimeout(() => { tapTimer = null; single(); }, DOUBLE_MS);
}
const labelTap = (a, zoomIn) => oneOrTwo(() => tap(a), zoomIn);

const pins2d = new Map();
// Marken beim Verschieben und Zoomen mitführen.
let placing = 0;
function placeLabels() {
  if (placing) return;
  placing = requestAnimationFrame(() => {
    placing = 0;
    const view = view2d();
    for (const [id, pin] of pins2d) { const a = area(id); if (a) pin.setLatLng(labelPoint(a, view)); }
  });
}
map.on('move zoom resize', placeLabels);
function renderMap() {
  shapes.clearLayers();
  pins2d.clear();
  const view = view2d();
  const interactive = !S.drawing && !S.tracking && !S.gaps;
  // Filter «Nur freie»: vergebene und verteilte Gebiete treten in den Hintergrund (bleiben aber antippbar).
  const dimmed = (a) => S.onlyFree && a.status !== 'free' && a.id !== S.selected;
  const bounds = L.latLngBounds([]);
  for (const a of S.areas) {
    const selected = a.id === S.selected;
    if (a.geometry.type !== 'Point') {
      // Die Fläche selbst reagiert nicht auf Tippen – geöffnet wird ein Gebiet über seine Marke.
      const poly = L.geoJSON(a.geometry, {
        interactive: false,
        style: S.tracking ? { color: COLORS[a.status], weight: a.id === S.tracking.id ? 3 : 1.5, fill: false, opacity: a.id === S.tracking.id ? 0.9 : 0.4 }
          : dimmed(a)
          ? { color: '#8a9285', weight: 1, fillColor: '#8a9285', fillOpacity: 0.08 }
          : { color: selected ? '#1c2416' : COLORS[a.status], weight: selected ? 4 : S.onlyFree ? 3.5 : 2.5, fillColor: COLORS[a.status], fillOpacity: a.status === 'done' || S.onlyFree ? 0.45 : 0.3 },
      });
      shapes.addLayer(poly);
    }
    bounds.extend(boundsOf(a));
    if (S.tracking || S.gaps) continue;
    const c = labelPoint(a, view);
    const pin = L.marker(c, {
      interactive,
      keyboard: false,
      snapIgnore: true,
      zIndexOffset: selected ? 1000 : dimmed(a) ? -500 : 0,
      icon: L.divIcon({
        className: '',
        iconSize: [0, 0],
        html: `<div class="pin${selected ? ' sel' : ''}${dimmed(a) ? ' dim' : ''}"><span class="badge ${a.status}${isMine(a) ? ' mine' : ''}">${esc(a.code || a.name)}${MARK[a.status]}</span></div>`,
      }),
    });
    if (interactive) {
      pin.on('click', (e) => labelTap(a, () => map.setZoomAround(e.latlng, map.getZoom() + 1))).on('dblclick', swallow);
    }
    pins2d.set(a.id, pin);
    shapes.addLayer(pin);
  }
  if (!S.fitted && bounds.isValid()) {
    S.fitted = true;
    map.fitBounds(bounds, { padding: [24, 24] });
    markFar();
  }
  if (S.three) render3d();
}

let me;
map.on('locationfound', (e) => {
  me?.remove();
  me = L.circleMarker(e.latlng, { radius: 8, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1, interactive: false }).addTo(map);
});
map.on('locationerror', () => toast('Standort nicht verfügbar – bitte im Browser erlauben.'));
$('#locate').onclick = () => (S.three ? locate3d() : map.locate({ setView: true, maxZoom: 16 }));

/* ---------- 3D-Ansicht (Basiskarte von swisstopo) ---------- */
// Wird erst beim ersten Antippen von «3D» geladen (MapLibre, ca. 1 MB). Bearbeiten und Häuser abhaken bleiben in 2D.
const STYLE_3D = 'https://vectortiles.geo.admin.ch/styles/ch.swisstopo.basemap.vt/style.json';
const BUILDINGS_3D = 13.5; // ab dieser Zoomstufe stehen die Gebäude in 3D
let map3d = null;
let pins3d = [];
let me3d = null;
const loadAsset = (tag, attrs) => new Promise((ok, fail) => {
  const el = Object.assign(document.createElement(tag), attrs, { onload: ok, onerror: fail });
  document.head.append(el);
});
const busy3d = (on) => {
  const btn = $('#view3d');
  btn.classList.toggle('busy', on);
  btn.setAttribute('aria-busy', on);
};
const showMap3d = (on) => {
  $('#map3d').hidden = !on;
  $('#view3d').textContent = on ? '2D' : '3D';
  $('#view3d').setAttribute('aria-label', on ? 'Zur Kartenansicht 2D' : '3D-Ansicht');
};
async function toggle3d() {
  if (S.three) return leave3d();
  const btn = $('#view3d');
  if (btn.classList.contains('busy')) return;
  if (!window.maplibregl) {
    busy3d(true);
    try {
      await Promise.all([loadAsset('link', { rel: 'stylesheet', href: 'vendor/maplibre-gl.css' }), loadAsset('script', { src: 'vendor/maplibre-gl.js' })]);
    } catch {
      busy3d(false);
      return toast('Die 3D-Ansicht konnte nicht geladen werden.');
    }
  }
  S.three = true;
  store.set('three', '1');
  showMap3d(true);
  // Gleicher Ausschnitt wie in 2D (MapLibre zählt die Zoomstufen um eins versetzt), dann schräg von Süden.
  const c = map.getCenter();
  const view = { center: [c.lng, c.lat], zoom: Math.max(map.getZoom() - 1, 13.5), pitch: 60, bearing: -15 };
  if (!map3d) {
    map3d = new maplibregl.Map({
      container: 'map3d', style: STYLE_3D, ...view, maxPitch: 75,
      attributionControl: { compact: true },
      // Die Kacheln liegen auch auf dem Haupt-Host; so genügt eine einzige Adresse.
      transformRequest: (url) => ({ url: url.replace(/\/\/vectortiles\d\.geo\.admin\.ch\//, '//vectortiles.geo.admin.ch/') }),
    });
    map3d.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    busy3d(true);
    map3d.on('load', () => { setup3d(); render3d(); });
    // Drehen, bis Karte und Gebäude im Bild geladen sind.
    map3d.once('idle', () => busy3d(false));
    let warned = false;
    map3d.on('error', () => {
      if (warned || map3d.isStyleLoaded()) return;
      warned = true;
      busy3d(false);
      toast('Die 3D-Karte von swisstopo ist gerade nicht erreichbar.');
    });
    map3d.on('moveend', () => { if (S.three) { const c = map3d.getCenter(); saveView(c.lat, c.lng, map3d.getZoom() + 1); } });
    map3d.on('error', (e) => console.warn('3D', e.error?.message || e));
  } else {
    map3d.resize();
    map3d.jumpTo(view);
    render3d();
  }
  const a = area(S.selected);
  if (a) focus3d(a);
}
function leave3d() {
  S.three = false;
  store.set('three', '');
  showMap3d(false);
  if (map3d) {
    const c = map3d.getCenter();
    map.setView([c.lat, c.lng], map3d.getZoom() + 1, { animate: false });
  }
  map.invalidateSize();
  markFar();
}
function setup3d() {
  const layers = map3d.getStyle().layers;
  const firstLabel = layers.find((l) => l.type === 'symbol')?.id;
  // Gebäude kommen über alle Flächen und Strassen (aber unter die Beschriftungen): Strassen verschwinden
  // so hinter den Häusern, Bäume und andere Bodensymbole ebenfalls.
  const lastGround = layers.reduce((m, l, i) => ((l.type === 'fill' || l.type === 'line') && !/hazard/.test(l.id) ? i : m), 0);
  const aboveGround = layers.slice(lastGround + 1).find((l) => l.type === 'symbol')?.id;
  // Schrift steht zur Betrachterin hin aufrecht, statt flach auf dem Boden zu liegen – auch bei starker Neigung lesbar.
  for (const l of layers) {
    if (l.type === 'symbol' && l.layout?.['text-field']) map3d.setLayoutProperty(l.id, 'text-pitch-alignment', 'viewport');
  }
  map3d.addSource('gebiete', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map3d.addLayer({ id: 'gebiete-fill', type: 'fill', source: 'gebiete', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': ['get', 'opacity'] } }, firstLabel);
  // Gebäude mit ihrer Höhe aus den swisstopo-Daten.
  const src = layers.find((l) => l['source-layer'] === 'building')?.source;
  if (src) {
    // Die flachen Grundrisse nur noch in der Übersicht zeigen: darüber stehen die 3D-Gebäude, und wegen
    // der Schrägsicht lägen Grundriss und Dach versetzt übereinander. Hausnummern schweben sonst auf den Dächern.
    for (const l of layers) {
      if (l['source-layer'] === 'building' || l['source-layer'] === 'building_ln') map3d.setLayerZoomRange(l.id, l.minzoom || 0, BUILDINGS_3D);
      if (l['source-layer'] === 'housenumber') map3d.setLayoutProperty(l.id, 'visibility', 'none');
    }
    map3d.setLight({ anchor: 'map', position: [1.3, 225, 35], intensity: 0.45, color: '#ffffff' });
    map3d.addLayer({
      id: 'bauten-3d', type: 'fill-extrusion', source: src, 'source-layer': 'building', minzoom: BUILDINGS_3D,
      paint: {
        // Aneinandergebaute Häuser sollen nicht wie ein einziger Block wirken. Die swisstopo-Daten kennen keine
        // Gebäude-Nummer, wohl aber die Höhe – und Nachbarhäuser sind fast immer verschieden hoch (in einer
        // Stichprobe 86 % der Paare). Ab Zoom 16 bekommt deshalb jede Höhe einen von vier leicht anderen Tönen.
        'fill-extrusion-color': ['interpolate', ['linear'], ['zoom'],
          15.5, '#f1ebe1',
          16.5, ['match', ['%', ['floor', ['coalesce', ['get', 'render_height'], 0]], 4],
            0, '#f5efe6', 1, '#e0d6c6', 2, '#ece3d4', '#d6cbba']],
        'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 6],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': 1,
        'fill-extrusion-vertical-gradient': true,
      },
    }, aboveGround);
  }
  // Grenzen am Boden, unter den Gebäuden.
  map3d.addLayer({ id: 'gebiete-line', type: 'line', source: 'gebiete', layout: { 'line-join': 'round' }, paint: { 'line-color': ['get', 'line'], 'line-width': ['get', 'width'] } }, map3d.getLayer('bauten-3d') ? 'bauten-3d' : aboveGround);
  // Tippen auf die Karte schliesst nur ein offenes Gebiet; geöffnet wird über die Marken.
  map3d.on('click', () => { if ($('#sheet').dataset.kind === 'area') closeSheet(); });
  map3d.on('move', placeLabels3d);
}
function view3d() {
  const c = map3d.getContainer();
  const w = c.clientWidth, h = c.clientHeight;
  const sheet = $('#sheet');
  const covered = sheet.hidden ? 0 : Math.max(0, c.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top);
  // Oben liegt bei starker Neigung der Horizont – dort keine Marken.
  const top = Math.max(100, h * (map3d.getPitch() > 40 ? 0.3 : 0.15)), bottom = Math.min(h - 140, 30 + covered), side = 28;
  if (h - top - bottom < 60) return null;
  return [[side, top], [w - side, top], [w - side, h - bottom], [side, h - bottom]]
    .map(([x, y]) => { const ll = map3d.unproject([x, y]); return [ll.lng, ll.lat]; });
}
let placing3d = 0;
function placeLabels3d() {
  if (placing3d) return;
  placing3d = requestAnimationFrame(() => {
    placing3d = 0;
    const view = view3d();
    for (const m of pins3d) { const a = area(m._areaId); if (a) { const c = labelPoint(a, view); m.setLngLat([c.lng, c.lat]); } }
  });
}
function render3d() {
  if (!map3d || !map3d.getSource('gebiete')) return;
  const dimmed = (a) => S.onlyFree && a.status !== 'free' && a.id !== S.selected;
  map3d.getSource('gebiete').setData({
    type: 'FeatureCollection',
    features: S.areas.filter((a) => a.geometry.type !== 'Point').map((a) => {
      const sel = a.id === S.selected;
      return {
        type: 'Feature', geometry: a.geometry,
        properties: {
          id: a.id,
          color: dimmed(a) ? '#8a9285' : COLORS[a.status],
          opacity: dimmed(a) ? 0.08 : a.status === 'done' || S.onlyFree ? 0.55 : 0.45,
          line: sel ? '#1c2416' : dimmed(a) ? '#8a9285' : COLORS[a.status],
          width: sel ? 5 : dimmed(a) ? 1 : 3.5,
        },
      };
    }),
  });
  pins3d.forEach((m) => m.remove());
  const view = view3d();
  pins3d = S.areas.map((a) => {
    const el = document.createElement('div');
    el.innerHTML = `<span class="badge ${dimmed(a) ? 'dim3d' : a.status}${isMine(a) ? ' mine' : ''}${a.id === S.selected ? ' sel3d' : ''}">${esc(a.code || a.name)}${MARK[a.status]}</span>`;
    el.className = 'pin3d';
    const c = labelPoint(a, view);
    const marker = new maplibregl.Marker({ element: el }).setLngLat([c.lng, c.lat]).addTo(map3d);
    marker._areaId = a.id;
    el.onclick = (e) => { e.stopPropagation(); labelTap(a, () => map3d.easeTo({ center: marker.getLngLat(), zoom: map3d.getZoom() + 1 })); };
    el.ondblclick = (e) => e.stopPropagation();
    return marker;
  });
}
function focus3d(a) {
  const b = boundsOf(a);
  const cam = map3d.cameraForBounds([[b.getWest(), b.getSouth()], [b.getEast(), b.getNorth()]], {
    padding: { top: 40, left: 30, right: 30, bottom: Math.round(map3d.getContainer().clientHeight * 0.45) },
    pitch: map3d.getPitch(), bearing: map3d.getBearing(),
  });
  if (cam) map3d.easeTo({ ...cam, zoom: Math.min(cam.zoom, 16.5), pitch: map3d.getPitch(), bearing: map3d.getBearing() });
}
function locate3d() {
  if (!navigator.geolocation) return toast('Standort nicht verfügbar.');
  navigator.geolocation.getCurrentPosition((pos) => {
    const ll = [pos.coords.longitude, pos.coords.latitude];
    if (!me3d) {
      const el = document.createElement('div');
      el.className = 'me3d';
      me3d = new maplibregl.Marker({ element: el });
    }
    me3d.setLngLat(ll).addTo(map3d);
    map3d.flyTo({ center: ll, zoom: 16 });
  }, () => toast('Standort nicht verfügbar – bitte im Browser erlauben.'), { enableHighAccuracy: true, timeout: 10000 });
}
$('#view3d').onclick = toggle3d;

/* ---------- Häuser abhaken ---------- */
// Gebäude aus OpenStreetMap liegen in einem festen Raster unter /gebaeude/ (erzeugt von scripts/gebaeude.js).
// Ein Gebäude gehört zum Gebiet, wenn seine Mitte in der Fläche liegt – so passt es auch nach einem Neuzeichnen.
const CELL = [0.005, 0.0025];
const cellKey = (lon, lat) => `${Math.floor(lon / CELL[0])}_${Math.floor(lat / CELL[1])}`;
const cells = new Map();
const loadCell = (k) => {
  if (!cells.has(k)) cells.set(k, fetch(`gebaeude/${k}.json`).then((r) => (r.ok ? r.json() : [])).catch(() => { cells.delete(k); return []; }));
  return cells.get(k);
};
const inRing = ([x, y], ring) => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
};
const inGeometry = (p, g) => (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [])
  .some((poly) => inRing(p, poly[0]) && !poly.slice(1).some((hole) => inRing(p, hole)));
// «Hardstrasse 12, 14 · Röntgenstrasse 3» → [['Hardstrasse', '12'], ['Hardstrasse', '14'], ['Röntgenstrasse', '3']]
const addresses = (label) => label.split(' · ').flatMap((part) => {
  const m = /^(.*?) (\d.*)$/.exec(part);
  return m ? m[2].split(', ').map((nr) => [m[1], nr]) : [];
});
const houseCache = new Map();
// Gebäude eines Gebiets: [{ id, label, ring: [[lat, lng], …] }], nach Adresse sortiert.
async function housesOf(a) {
  if (a.geometry.type === 'Point') return [];
  const key = `${a.id}:${JSON.stringify(a.geometry)}`;
  if (houseCache.has(key)) return houseCache.get(key);
  const b = boundsOf(a);
  const keys = [];
  for (let x = Math.floor(b.getWest() / CELL[0]); x <= Math.floor(b.getEast() / CELL[0]); x += 1) {
    for (let y = Math.floor(b.getSouth() / CELL[1]); y <= Math.floor(b.getNorth() / CELL[1]); y += 1) keys.push(`${x}_${y}`);
  }
  const list = (await Promise.all(keys.map(loadCell))).flat()
    .filter(([, , ring]) => inGeometry(ring.reduce((c, p) => [c[0] + p[0] / ring.length, c[1] + p[1] / ring.length], [0, 0]), a.geometry))
    .map(([id, label, ring]) => ({ id, label, ring: ring.map(([x, y]) => [y, x]) }))
    .sort((p, q) => (p.label || '~').localeCompare(q.label || '~', 'de', { numeric: true }));
  houseCache.set(key, list);
  return list;
}
const marked = (a) => new Set(a?.marks || []);
// Zustand eines Hauses: null (offen), 'done' (verteilt), 'issue' (Problem), 'invalid' (keine gültige Adresse).
const STATES = [null, 'done', 'issue', 'invalid'];
const STATE_STYLE = {
  done: { color: '#2b6a12', fill: COLORS.done },
  issue: { color: '#9a7400', fill: COLORS.claimed },
  invalid: { color: '#8e1b12', fill: '#d93025' },
};
const stateOf = (a, id) => (!a?.marks?.includes(id) ? null : a.flags?.[id] || 'done');
const nextState = (s) => STATES[(STATES.indexOf(s) + 1) % STATES.length];
function applyStates(a, changes) {
  const set = marked(a);
  const flags = { ...(a.flags || {}) };
  for (const [x, s] of changes) {
    if (s) set.add(x); else set.delete(x);
    if (s && s !== 'done') flags[x] = s; else delete flags[x];
  }
  a.marks = [...set];
  a.flags = flags;
}

const houses = L.layerGroup().addTo(map);
const houseRenderer = L.canvas({ padding: 0.3, tolerance: 4 });
const pending = new Map(); // Gebäude → neuer Zustand (null = offen), noch nicht gesendet
let pendingTimer = null;

async function startTracking(a, edit) {
  if (S.three) leave3d();
  closeSheet();
  setView('map');
  S.tracking = { id: a.id, edit, list: null };
  $('#trackbar').hidden = false;
  map.getContainer().classList.add('tracking');
  $('#legend').hidden = $('#onlyFree').hidden = $('#view3d').hidden = true;
  renderTrackbar();
  renderMap();
  map.fitBounds(boundsOf(a), { maxZoom: 18, padding: [16, 16], paddingTopLeft: [16, 70] });
  const list = await housesOf(a);
  if (S.tracking?.id !== a.id) return;
  S.tracking.list = list;
  if (!list.length) toast('Für dieses Gebiet sind keine Gebäude hinterlegt.');
  else if (edit) toast('Antippen: grün = verteilt, nochmals: gelb = Problem, nochmals: rot = keine gültige Adresse, nochmals: offen.', 6000);
  renderTracking();
}
function stopTracking() {
  flushMarks();
  S.tracking = null;
  $('#trackbar').hidden = true;
  map.getContainer().classList.remove('tracking');
  $('#legend').hidden = $('#onlyFree').hidden = $('#view3d').hidden = S.view !== 'map';
  houses.clearLayers();
  if ($('#sheet').dataset.kind === 'houses') { $('#sheet').hidden = true; $('#sheet').dataset.kind = ''; }
  renderMap();
}
function renderTrackbar() {
  const t = S.tracking;
  const a = t && area(t.id);
  if (!a) return;
  const done = marked(a);
  const total = t.list?.length;
  const n = t.list ? t.list.filter((h) => done.has(h.id)).length : done.size;
  const count = (s) => (t.list || []).filter((h) => stateOf(a, h.id) === s).length;
  const extra = [[count('issue'), 'Problem', 'Probleme'], [count('invalid'), 'ungültig', 'ungültig']]
    .filter(([k]) => k).map(([k, one, many]) => ` · ${k} ${k === 1 ? one : many}`).join('');
  $('#trackText').innerHTML = `<b>${esc(a.code || a.name)}</b> · ${total == null ? 'Gebäude laden …' : `${n} von ${total} Häusern${extra}`}
    ${total ? `<span class="bar"><i style="width:${(n / total) * 100}%"></i></span>` : ''}`;
  $('#trackList').textContent = $('#sheet').dataset.kind === 'houses' ? 'Karte' : 'Strassen';
}
function renderTracking() {
  houses.clearLayers();
  const t = S.tracking;
  const a = t && area(t.id);
  if (!a) { if (t) stopTracking(); return; }
  if (t.edit && !(a.status === 'claimed' && currentCampaign() && !currentCampaign().archived)) t.edit = false;
  for (const h of t.list || []) {
    const st = STATE_STYLE[stateOf(a, h.id)];
    const poly = L.polygon(h.ring, {
      renderer: houseRenderer, bubblingMouseEvents: false, interactive: true,
      color: st ? st.color : '#1c2416', weight: st ? 1 : 1.5, fillColor: st ? st.fill : '#ffffff', fillOpacity: st ? 0.75 : 0.55,
    });
    // Einmal tippen schaltet das Haus weiter, zweimal zoomt hinein (wie überall auf der Karte).
    poly.on('click', (e) => oneOrTwo(() => tapHouse(a, h), () => map.setZoomAround(e.latlng, map.getZoom() + 1)));
    houses.addLayer(poly);
  }
  renderTrackbar();
  if ($('#sheet').dataset.kind === 'houses') renderHouseList();
}
function tapHouse(a, h) {
  if (!S.tracking.edit) return toast(h.label || 'Gebäude ohne Adresse');
  const next = nextState(stateOf(a, h.id));
  setMarks(a, [h.id], next);
  const label = h.label || 'Gebäude ohne Adresse';
  toast({ done: `✓ ${label}`, issue: `⚠ ${label} – Problem (z. B. Briefkasten nicht zugänglich)`, invalid: `✕ ${label} – keine gültige Adresse`, null: `${label} – wieder offen` }[next]);
}
// Häkchen sofort zeigen, gesammelt senden (schnelles Antippen = eine Anfrage).
// `state`: 'done', 'issue', 'invalid' oder null (wieder offen).
function setMarks(a, ids, state) {
  const on = !!state;
  const wasMarked = marked(a);
  const changes = ids.map((x) => [x, state]);
  for (const [x, s] of changes) pending.set(x, s);
  applyStates(a, changes);
  const set = marked(a);
  renderTracking();
  clearTimeout(pendingTimer);
  pendingTimer = setTimeout(flushMarks, 800);
  const list = S.tracking?.list;
  if (on && ids.some((x) => !wasMarked.has(x)) && list?.length && list.every((h) => set.has(h.id))) {
    setTimeout(async () => {
      if (await ask({ title: 'Alle Häuser abgehakt!', text: `Ist ${a.code || a.name} damit fertig verteilt?`, ok: 'Ja, weiter', cancel: 'Noch nicht' })) {
        stopTracking();
        S.selected = a.id;
        renderSheet(true);
        $('#sheet [data-act="done"]')?.click();
      }
    }, 300);
  }
}
function flushMarks() {
  clearTimeout(pendingTimer);
  const id = S.tracking?.id;
  if (!pending.size || !id) return;
  const groups = STATES.map((s) => [s, [...pending].filter(([, v]) => v === s).map(([k]) => k)]);
  pending.clear();
  for (const [state, buildings] of groups) {
    if (buildings.length) api({ action: 'mark', id, buildings, on: !!state, state: state || undefined }).catch(() => {});
  }
}
$('#trackDone').onclick = () => {
  const id = S.tracking?.id;
  stopTracking();
  if (id) select(id);
};
$('#trackList').onclick = () => {
  if ($('#sheet').dataset.kind === 'houses') { $('#sheet').hidden = true; $('#sheet').dataset.kind = ''; renderTrackbar(); return; }
  renderHouseList();
};

// Häuser nach Strassen: Map Strasse → [{ h, nr }]. Ein Haus mit mehreren Nummern derselben Strasse wird zu «12/14».
function streetsOf(list) {
  const streets = new Map();
  for (const h of list) {
    const adr = addresses(h.label || '');
    for (const [st, nr] of adr.length ? adr : [['Ohne Adresse', '•']]) {
      if (!streets.has(st)) streets.set(st, []);
      const row = streets.get(st);
      if (!row.some((x) => x.h === h)) row.push({ h, nr });
      else row.find((x) => x.h === h).nr += `/${nr}`;
    }
  }
  return streets;
}
const streetOrder = (p, q) => (p[0] === 'Ohne Adresse') - (q[0] === 'Ohne Adresse') || p[0].localeCompare(q[0], 'de');

// Liste nach Strassen: ganze Strasse oder einzelne Hausnummern abhaken.
function renderHouseList() {
  const t = S.tracking;
  const a = t && area(t.id);
  if (!a || !t.list) return;
  const done = marked(a);
  const streets = streetsOf(t.list);
  const sheet = $('#sheet');
  const y = sheet.dataset.kind === 'houses' ? sheet.scrollTop : 0;
  sheet.dataset.kind = 'houses';
  sheet.hidden = false;
  sheet.innerHTML = `<div class="sheet-head"><h2>${esc(a.code || a.name)} · Strassen</h2>
      <button class="close" data-act="houses-close" aria-label="Schliessen">×</button></div>
    ${t.edit ? '<p class="hint">Strasse antippen = alle Häuser dieser Strasse verteilt. Nummer antippen = grün (verteilt), nochmals = gelb (Problem), nochmals = rot (keine gültige Adresse), nochmals = offen.</p>' : ''}
    ${[...streets].sort(streetOrder).map(([st, rows]) => {
      const n = rows.filter((r) => done.has(r.h.id)).length;
      return `<div class="street${n === rows.length ? ' all' : ''}">
        <button type="button" class="street-name" data-street="${esc(st)}" ${t.edit ? '' : 'disabled'}><span>${n === rows.length ? '✓ ' : ''}${esc(st)}</span><small>${n}/${rows.length}</small></button>
        <div class="nrs">${rows.map((r) => `<button type="button" class="nr${done.has(r.h.id) ? ' on ' + stateOf(a, r.h.id) : ''}" data-house="${esc(r.h.id)}" ${t.edit ? '' : 'disabled'}>${esc(r.nr)}</button>`).join('')}</div>
      </div>`;
    }).join('')}`;
  sheet.scrollTop = y;
  sheet._streets = streets;
  renderTrackbar();
}
$('#sheet').addEventListener('click', (e) => {
  if ($('#sheet').dataset.kind !== 'houses') return;
  const a = area(S.tracking?.id);
  if (!a) return;
  if (e.target.closest('[data-act="houses-close"]')) { $('#sheet').hidden = true; $('#sheet').dataset.kind = ''; renderTrackbar(); return; }
  if (!S.tracking.edit) return;
  const nr = e.target.closest('[data-house]');
  const st = e.target.closest('[data-street]');
  if (nr) setMarks(a, [nr.dataset.house], nextState(stateOf(a, nr.dataset.house)));
  else if (st) {
    // Ganze Strasse: offene Häuser werden verteilt; sind alle erledigt, wird sie wieder geleert.
    // Gelb oder rot markierte Häuser bleiben dabei, wie sie sind.
    const ids = $('#sheet')._streets.get(st.dataset.street).map((r) => r.h.id);
    const open = ids.filter((x) => !marked(a).has(x));
    if (open.length) setMarks(a, open, 'done');
    else setMarks(a, ids.filter((x) => stateOf(a, x) === 'done'), null);
  }
});
// Fortschritt im Gebietsblatt; die Gesamtzahl kommt nach, sobald die Gebäude geladen sind.
function houseProgress(a, box) {
  housesOf(a).then((list) => {
    if (!box.isConnected || !list.length) { if (box.isConnected && !list.length) box.remove(); return; }
    const done = marked(a);
    const n = list.filter((h) => done.has(h.id)).length;
    // Gelb und rot markierte Adressen aufführen, damit sie jemand nachprüfen kann.
    const flagged = (state, title) => {
      const hs = list.filter((h) => stateOf(a, h.id) === state);
      return hs.length ? `<p class="flagged ${state}"><b>${title} (${hs.length}):</b> ${hs.map((h) => esc(h.label || 'ohne Adresse')).join('; ')}</p>` : '';
    };
    box.querySelector('[data-count]').innerHTML = `<b>${n} von ${list.length}</b> Häusern abgehakt
      <span class="bar"><i style="width:${(n / list.length) * 100}%"></i></span>`;
    box.querySelectorAll('.flagged').forEach((el) => el.remove());
    box.querySelector('[data-count]').insertAdjacentHTML('afterend',
      flagged('issue', 'Problem, z. B. Briefkasten nicht zugänglich') + flagged('invalid', 'Keine gültige Adresse'));
  });
}

/* ---------- PDF zum Ausdrucken (A4) ---------- */
// Pro Gebiet zwei Seiten: die Karte (OpenStreetMap, Umgebung abgeschwächt) und die Strassen mit Hausnummern
// zum Abhaken auf Papier. Die PDF-Bibliothek (jsPDF, ca. 360 kB) wird erst beim ersten Export geladen.
const A4 = { w: 210, h: 297, m: 12 };
const TILE = 256;
const worldPx = (lat, lng, z) => {
  const n = TILE * 2 ** z, r = (lat * Math.PI) / 180;
  return [((lng + 180) / 360) * n, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n];
};
const loadTile = (z, x, y) => new Promise((ok) => {
  const n = 2 ** z;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => ok(img);
  img.onerror = () => ok(null);
  img.src = `https://tile.openstreetmap.org/${z}/${((x % n) + n) % n}/${y}.png`;
});
// Kartenbild für einen Rahmen von w × h mm. Zoomstufe so, dass ein Kartenpixel 0.13–0.26 mm misst:
// Strassennamen bleiben gedruckt lesbar und das Gebiet passt ganz hinein.
async function mapImage(a, w, h) {
  const b = boundsOf(a).pad(0.04);
  let z = 18, s;
  for (; z > 12; z -= 1) {
    const [x0, y0] = worldPx(b.getNorth(), b.getWest(), z), [x1, y1] = worldPx(b.getSouth(), b.getEast(), z);
    s = Math.min(w / (x1 - x0), h / (y1 - y0));
    if (s >= 0.13) break;
  }
  const c = b.getCenter();
  const [cx, cy] = worldPx(c.lat, c.lng, z);
  const W = Math.round(w / s), H = Math.round(h / s);
  const left = cx - W / 2, top = cy - H / 2;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d');
  g.fillStyle = '#f2efe9';
  g.fillRect(0, 0, W, H);
  const jobs = [];
  for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + W) / TILE); tx += 1) {
    for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + H) / TILE); ty += 1) jobs.push([tx, ty]);
  }
  const imgs = [];
  for (let i = 0; i < jobs.length; i += 6) { // höchstens 6 Kacheln gleichzeitig laden
    imgs.push(...(await Promise.all(jobs.slice(i, i + 6).map(([tx, ty]) => loadTile(z, tx, ty)))));
  }
  jobs.forEach(([tx, ty], i) => { if (imgs[i]) g.drawImage(imgs[i], Math.round(tx * TILE - left), Math.round(ty * TILE - top)); });
  const path = (geom) => {
    const p = new Path2D();
    for (const poly of geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates) {
      for (const ring of poly) {
        ring.forEach(([lng, lat], i) => { const [x, y] = worldPx(lat, lng, z); p[i ? 'lineTo' : 'moveTo'](x - left, y - top); });
        p.closePath();
      }
    }
    return p;
  };
  const own = path(a.geometry);
  // Alles ausserhalb des Gebiets aufhellen, damit das Gebiet heraussticht.
  g.save();
  const outside = new Path2D();
  outside.rect(0, 0, W, H);
  outside.addPath(own);
  g.fillStyle = 'rgba(255,255,255,0.55)';
  g.fill(outside, 'evenodd');
  g.restore();
  // Nachbargebiete fein mit ihrem Kürzel.
  g.lineJoin = 'round';
  for (const o of S.areas) {
    if (o.id === a.id || o.geometry.type === 'Point') continue;
    g.strokeStyle = 'rgba(90,100,85,0.8)'; g.lineWidth = 1.5; g.setLineDash([6, 4]);
    g.stroke(path(o.geometry));
  }
  g.setLineDash([]);
  g.strokeStyle = COLORS.free; g.lineWidth = 5;
  g.stroke(own);
  g.font = 'bold 22px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const o of S.areas) {
    if (o.id === a.id || o.geometry.type === 'Point' || !o.code) continue;
    const p = centerOf(o), [x, y] = worldPx(p.lat, p.lng, z);
    if (x < left + 20 || x > left + W - 20 || y < top + 20 || y > top + H - 20) continue;
    g.fillStyle = 'rgba(255,255,255,0.85)'; g.fillRect(x - left - 24, y - top - 14, 48, 28);
    g.fillStyle = '#5a6455'; g.fillText(o.code, x - left, y - top);
  }
  const mPerPx = (156543.034 * Math.cos((c.lat * Math.PI) / 180)) / 2 ** z;
  return { data: canvas.toDataURL('image/jpeg', 0.88), mPerMm: mPerPx / s };
}

function pdfHeader(doc, a, title, sub) {
  doc.setTextColor(28, 36, 22);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(17);
  doc.text(title, A4.m, A4.m + 6);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(90, 100, 85);
  doc.text(sub, A4.m, A4.m + 12);
  doc.setDrawColor(196, 0, 106); doc.setLineWidth(0.6);
  doc.line(A4.m, A4.m + 15, A4.w - A4.m, A4.m + 15);
}
const areaTitle = (a) => `${a.code ? a.code + ' · ' : ''}${a.name}`;
function areaSub(a, extra) {
  const c = currentCampaign();
  return [c?.name, a.flyers ? `${a.flyers} Flyer` : '', a.status !== 'free' && a.person ? a.person : '', extra, `Stand ${new Date().toLocaleDateString('de-CH')}`]
    .filter(Boolean).join('  ·  ');
}

async function pdfMapPage(doc, a, n) {
  pdfHeader(doc, a, areaTitle(a), areaSub(a, n ? `${n} Häuser` : ''));
  const top = A4.m + 19, w = A4.w - 2 * A4.m, h = A4.h - top - A4.m - 8;
  const img = await mapImage(a, w, h);
  doc.addImage(img.data, 'JPEG', A4.m, top, w, h, undefined, 'FAST');
  doc.setDrawColor(150, 160, 145); doc.setLineWidth(0.2); doc.rect(A4.m, top, w, h);
  // Massstab
  const want = img.mPerMm * 40;
  const nice = [20, 50, 100, 200, 250, 500, 1000, 2000].reduce((p, q) => (Math.abs(q - want) < Math.abs(p - want) ? q : p));
  const len = nice / img.mPerMm, y = top + h + 5;
  doc.setDrawColor(28, 36, 22); doc.setLineWidth(0.5);
  doc.line(A4.m, y, A4.m + len, y); doc.line(A4.m, y - 1.2, A4.m, y + 0.3); doc.line(A4.m + len, y - 1.2, A4.m + len, y + 0.3);
  doc.setFontSize(8); doc.setTextColor(28, 36, 22);
  doc.text(nice >= 1000 ? `${nice / 1000} km` : `${nice} m`, A4.m + len + 2, y + 1);
  doc.setTextColor(90, 100, 85);
  doc.text('Karte © OpenStreetMap-Mitwirkende', A4.w - A4.m, y + 1, { align: 'right' });
}

const STATE_PDF = { done: [[214, 236, 203], [63, 143, 31]], issue: [[252, 236, 170], [217, 164, 0]], invalid: [[248, 205, 200], [217, 48, 37]] };
function pdfStreetPage(doc, a, list) {
  const streets = [...streetsOf(list)].sort(streetOrder);
  const flagged = list.some((h) => stateOf(a, h.id));
  const top = A4.m + 21, bottom = A4.h - A4.m - (flagged ? 8 : 2);
  const cols = 2, gap = 8, cw = (A4.w - 2 * A4.m - gap) / cols;
  // Lay-out einmal "trocken" rechnen; passt es nicht auf die Seite, Schrift verkleinern (bis 70 %), sonst weitere Seiten.
  const layout = (k, draw) => {
    let col = 0, y = top, pages = 1;
    const nameH = 5.2 * k, chipH = 4.6 * k, chipGap = 1.1 * k, fs = 8.2 * k;
    const next = () => {
      col += 1; y = top;
      if (col === cols) { col = 0; pages += 1; if (draw) { doc.addPage(); pdfHeader(doc, a, `${areaTitle(a)} – Strassen (Fortsetzung)`, areaSub(a, '')); } }
    };
    for (const [st, rows] of streets) {
      doc.setFontSize(fs);
      // Höhe des Blocks vorab bestimmen, damit eine Strasse nicht mitten umbricht.
      let lines = 1, lx = 0;
      const widths = rows.map((r) => doc.getTextWidth(r.nr) + 2.6 * k);
      for (const wv of widths) { if (lx + wv > cw && lx > 0) { lines += 1; lx = 0; } lx += wv + chipGap; }
      const blockH = nameH + lines * (chipH + chipGap) + 2.4 * k;
      if (y + blockH > bottom && y > top) next();
      const x0 = A4.m + col * (cw + gap);
      if (draw) {
        doc.setDrawColor(28, 36, 22); doc.setLineWidth(0.3);
        doc.rect(x0, y + 0.6 * k, 3.4 * k, 3.4 * k); // Kästchen zum Abhaken der ganzen Strasse
        doc.setFont('helvetica', 'bold'); doc.setFontSize(9.6 * k); doc.setTextColor(28, 36, 22);
        doc.text(st, x0 + 5.2 * k, y + 3.6 * k);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(7.6 * k); doc.setTextColor(120, 128, 115);
        doc.text(String(rows.length), x0 + cw, y + 3.6 * k, { align: 'right' });
        doc.setFontSize(fs);
        let cx = x0, cy = y + nameH;
        rows.forEach((r, i) => {
          if (cx + widths[i] > x0 + cw && cx > x0) { cx = x0; cy += chipH + chipGap; }
          const stt = STATE_PDF[stateOf(a, r.h.id)];
          doc.setLineWidth(0.2);
          doc.setDrawColor(...(stt ? stt[1] : [160, 170, 150]));
          doc.setFillColor(...(stt ? stt[0] : [255, 255, 255]));
          doc.roundedRect(cx, cy, widths[i], chipH, 0.8, 0.8, 'FD');
          doc.setTextColor(28, 36, 22);
          doc.text(r.nr, cx + 1.3 * k, cy + chipH * 0.72);
          cx += widths[i] + chipGap;
        });
      }
      y += blockH;
    }
    return pages;
  };
  pdfHeader(doc, a, `${areaTitle(a)} – Strassen`, areaSub(a, `${list.length} Häuser in ${streets.length} Strassen`));
  if (!list.length) {
    doc.setFontSize(11); doc.setTextColor(28, 36, 22);
    doc.text('Für dieses Gebiet sind keine Gebäude hinterlegt.', A4.m, top + 4);
    if (a.description) doc.text(doc.splitTextToSize(a.description, A4.w - 2 * A4.m), A4.m, top + 12);
    return;
  }
  let k = 1;
  while (k > 0.7 && layout(k, false) > 1) k -= 0.05;
  layout(k, true);
  if (flagged) {
    const y = A4.h - A4.m - 2;
    let x = A4.m;
    doc.setFontSize(7.6); doc.setTextColor(90, 100, 85);
    for (const [st, label] of [['done', 'verteilt'], ['issue', 'Problem (z. B. Briefkasten)'], ['invalid', 'keine gültige Adresse']]) {
      doc.setFillColor(...STATE_PDF[st][0]); doc.setDrawColor(...STATE_PDF[st][1]);
      doc.roundedRect(x, y - 2.6, 5, 3.4, 0.6, 0.6, 'FD');
      doc.text(label, x + 6.5, y);
      x += 9 + doc.getTextWidth(label);
    }
  }
}

let pdfBusy = false;
async function exportPdf(list, name) {
  if (pdfBusy) return;
  pdfBusy = true;
  toast(list.length > 1 ? `PDF mit ${list.length} Gebieten wird erstellt …` : 'PDF wird erstellt …', 20000);
  try {
    if (!window.jspdf) await loadAsset('script', { src: 'vendor/jspdf.umd.min.js' });
    const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
    for (const [i, a] of list.entries()) {
      if (i) doc.addPage();
      const hs = await housesOf(a);
      await pdfMapPage(doc, a, hs.length);
      doc.addPage();
      pdfStreetPage(doc, a, hs);
    }
    doc.setProperties({ title: name.replace(/\.pdf$/, ''), creator: 'Flyer-Tool' });
    doc.save(name);
    toast('PDF ist bereit.');
  } catch (e) {
    console.error(e);
    toast('Das PDF liess sich nicht erstellen. Bitte nochmals versuchen.');
  } finally {
    pdfBusy = false;
  }
}
const fileName = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');

/* ---------- Vergessene Häuser (Admin) ---------- */
// Häuser, die in keinem Gebiet liegen, aber von Gebieten umgeben sind (höchstens 60 m vom nächsten,
// in mindestens 6 von 8 Richtungen liegt innert 150 m ein Gebiet). Häuser am äusseren Rand von
// Kreis 6 und 10 fallen so nicht auf.
const KX = 111320 * Math.cos((47.39 * Math.PI) / 180), KY = 110570;
const NEAR_M = 60, AROUND_M = 150;
const gapLayer = L.layerGroup().addTo(map);
const gapRenderer = L.canvas({ padding: 0.3, tolerance: 4 });

function segDist([px, py], [ax, ay], [bx, by]) {
  const dx = (bx - ax) * KX, dy = (by - ay) * KY;
  const t = Math.max(0, Math.min(1, (((px - ax) * KX) * dx + ((py - ay) * KY) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot((ax - px) * KX + t * dx, (ay - py) * KY + t * dy);
}
const geomDist = (p, g) => Math.min(...(g.type === 'Polygon' ? [g.coordinates] : g.coordinates)
  .flatMap((poly) => poly.flatMap((r) => r.slice(1).map((q, i) => segDist(p, r[i], q)))));

async function findForgotten() {
  const shapes = S.areas.filter((a) => a.geometry.type !== 'Point').map((a) => {
    const b = boundsOf(a);
    return { a, box: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] };
  });
  if (!shapes.length) return [];
  const mx = (AROUND_M + 20) / KX, my = (AROUND_M + 20) / KY;
  const all = [Math.min(...shapes.map((s) => s.box[0])) - mx, Math.min(...shapes.map((s) => s.box[1])) - my,
    Math.max(...shapes.map((s) => s.box[2])) + mx, Math.max(...shapes.map((s) => s.box[3])) + my];
  const keys = [];
  for (let x = Math.floor(all[0] / CELL[0]); x <= Math.floor(all[2] / CELL[0]); x += 1) {
    for (let y = Math.floor(all[1] / CELL[1]); y <= Math.floor(all[3] / CELL[1]); y += 1) keys.push(`${x}_${y}`);
  }
  const buildings = (await Promise.all(keys.map(loadCell))).flat();
  const within = (p, s, m) => p[0] >= s.box[0] - m / KX && p[0] <= s.box[2] + m / KX && p[1] >= s.box[1] - m / KY && p[1] <= s.box[3] + m / KY;
  const covered = (p) => shapes.some((s) => within(p, s, 0) && inGeometry(p, s.a.geometry));
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.71, 0.71], [-0.71, 0.71], [0.71, -0.71], [-0.71, -0.71]];
  const out = [];
  for (const [id, label, ring] of buildings) {
    const c = ring.reduce((m, p) => [m[0] + p[0] / ring.length, m[1] + p[1] / ring.length], [0, 0]);
    const close = shapes.filter((s) => within(c, s, AROUND_M));
    if (!close.length || close.some((s) => within(c, s, 0) && inGeometry(c, s.a.geometry))) continue;
    const near = close.map((s) => ({ a: s.a, d: geomDist(c, s.a.geometry) })).sort((p, q) => p.d - q.d);
    if (near[0].d > NEAR_M) continue;
    let around = 0;
    for (const [k, [dx, dy]] of dirs.entries()) {
      for (let m = 10; m <= AROUND_M; m += 10) {
        if (covered([c[0] + (dx * m) / KX, c[1] + (dy * m) / KY])) { around += 1; break; }
      }
      if (around + dirs.length - k - 1 < 6) break; // 6 Richtungen sind nicht mehr erreichbar
    }
    if (around < 6) continue;
    out.push({ id, label, c, ring: [...ring, ring[0]], latlngs: ring.map(([x, y]) => [y, x]), near: near.filter((n) => n.d <= AROUND_M).slice(0, 4) });
  }
  // Von Nord nach Süd, damit «Nächstes» der Reihe nach durch die Quartiere führt.
  return out.sort((p, q) => q.c[1] - p.c[1] || p.c[0] - q.c[0]);
}

async function startGaps() {
  closeSheet();
  setView('map');
  S.gaps = { list: null, index: -1 };
  $('#gapbar').hidden = false;
  $('#legend').hidden = $('#onlyFree').hidden = $('#view3d').hidden = true;
  map.getContainer().classList.add('tracking');
  if (S.three) leave3d();
  $('#gapText').textContent = 'Häuser werden geprüft …';
  renderMap();
  await refreshGaps();
  const list = S.gaps?.list || [];
  const open = list.filter((h) => !S.ignored.includes(h.id));
  if (open.length) map.fitBounds(L.latLngBounds(open.flatMap((h) => h.latlngs)), { padding: [20, 20], paddingTopLeft: [20, 80] });
}
function stopGaps() {
  S.gaps = null;
  $('#gapbar').hidden = true;
  $('#legend').hidden = $('#onlyFree').hidden = $('#view3d').hidden = S.view !== 'map';
  map.getContainer().classList.remove('tracking');
  gapLayer.clearLayers();
  renderMap();
}
let gapRun = 0;
async function refreshGaps() {
  const run = ++gapRun;
  const list = await findForgotten();
  if (!S.gaps || run !== gapRun) return;
  S.gaps.list = list;
  renderGaps();
}
function renderGaps() {
  gapLayer.clearLayers();
  const list = S.gaps?.list || [];
  const ignored = new Set(S.ignored);
  const open = list.filter((h) => !ignored.has(h.id));
  for (const h of list) {
    const off = ignored.has(h.id);
    const poly = L.polygon(h.latlngs, {
      renderer: gapRenderer, bubblingMouseEvents: false,
      color: off ? '#8a9285' : '#b3001b', weight: off ? 1 : 2, dashArray: off ? '3 3' : null,
      fillColor: off ? '#8a9285' : '#ff2d3d', fillOpacity: off ? 0.15 : 0.7,
    });
    poly.on('click', () => gapDialog(h));
    gapLayer.addLayer(poly);
  }
  $('#gapText').innerHTML = open.length
    ? `<b>${open.length} vergessene Häuser</b><small>rot – antippen zum Zuteilen</small>`
    : `<b>Keine vergessenen Häuser</b>${ignored.size ? '<small>ausgeblendete: grau gestrichelt</small>' : ''}`;
  $('#gapNext').hidden = !open.length;
}
// Benachbarte vergessene Häuser (bis 35 m Abstand, verkettet) – oft eine ganze Häuserzeile.
function gapCluster(h) {
  const ignored = new Set(S.ignored);
  const pool = S.gaps.list.filter((x) => !ignored.has(x.id));
  const group = [h];
  for (let i = 0; i < group.length && group.length < 40; i += 1) {
    for (const x of pool) {
      if (!group.includes(x) && Math.hypot((x.c[0] - group[i].c[0]) * KX, (x.c[1] - group[i].c[1]) * KY) <= 35) group.push(x);
    }
  }
  return group;
}
async function gapDialog(h) {
  if (S.ignored.includes(h.id)) {
    if (await ask({ title: h.label || 'Gebäude ohne Adresse', text: 'Dieses Haus ist als «gehört nicht zu uns» ausgeblendet.', ok: 'Wieder anzeigen' })) {
      act({ action: 'building_ignore', buildings: [h.id], on: false });
    }
    return;
  }
  const group = gapCluster(h);
  const options = h.near.map((n) => ({ value: n.a.id, label: `${n.a.code ? n.a.code + ' · ' : ''}${n.a.name}`, hint: `${Math.round(n.d)} m entfernt` }));
  const v = await ask({
    title: h.label || 'Gebäude ohne Adresse',
    text: 'Dieses Haus liegt in keinem Gebiet. Zu welchem gehört es?',
    fields: [
      { name: 'area', label: 'Gebiet', type: 'radio', value: options[0]?.value, options },
      ...(group.length > 1 ? [{
        name: 'scope', label: 'Welche Häuser?', type: 'radio', value: 'group',
        options: [
          { value: 'group', label: `Dieses und ${group.length - 1} benachbarte`, hint: group.slice(0, 8).map((x) => x.label || '–').join(', ') + (group.length > 8 ? ' …' : '') },
          { value: 'one', label: 'Nur dieses Haus' },
        ],
      }] : []),
    ],
    ok: 'Zum Gebiet hinzufügen',
    extra: { label: 'Gehört nicht zu uns – ausblenden', value: 'ignore', withForm: true },
  });
  if (!v) return;
  const chosen = v.scope === 'group' ? group : [h];
  if (v.extra === 'ignore') return act({ action: 'building_ignore', buildings: chosen.map((x) => x.id), on: true }, `${chosen.length === 1 ? 'Haus' : `${chosen.length} Häuser`} ausgeblendet.`);
  act({ action: 'area_extend', id: Number(v.area), houses: chosen.map((x) => x.ring) });
}
$('#gapDone').onclick = stopGaps;
$('#gapNext').onclick = () => {
  const ignored = new Set(S.ignored);
  const open = (S.gaps?.list || []).filter((h) => !ignored.has(h.id));
  if (!open.length) return;
  S.gaps.index = (S.gaps.index + 1) % open.length;
  const h = open[S.gaps.index];
  map.setView(L.latLngBounds(h.latlngs).getCenter(), Math.max(map.getZoom(), 18));
};

/* ---------- Flächen zeichnen (Admin) ---------- */
function startDraw(onDone) {
  closeSheet();
  setView('map');
  S.drawing = { onDone };
  $('#drawbar').hidden = false;
  renderMap();
  // Eckpunkte rasten an den Grenzen der Nachbargebiete ein. Was trotzdem überlappt, schneidet der Server ab.
  map.pm.enableDraw('Polygon', { snappable: true, snapDistance: 14, continueDrawing: false });
}
function stopDraw() {
  S.drawing = null;
  $('#drawbar').hidden = true;
  map.pm.disableDraw();
  renderMap();
}
map.on('pm:create', (e) => {
  const geometry = e.layer.toGeoJSON().geometry;
  e.layer.remove();
  const onDone = S.drawing?.onDone;
  stopDraw();
  onDone?.(geometry);
});
$('#drawCancel').onclick = stopDraw;
$('#drawDone').onclick = () => {
  try { map.pm.Draw.Polygon._finishShape(); } catch { /* zu wenige Punkte */ }
  if (S.drawing) toast('Bitte mindestens drei Eckpunkte setzen.');
};

/* ---------- Kopfzeile ---------- */
function renderHeader() {
  $('#who').textContent = S.name || 'Name';
  $('#adminBtn').hidden = S.role !== 'admin';
  $('#onlyFree').textContent = filterLabel();
  $('#onlyFree').setAttribute('aria-pressed', S.onlyFree);
  const sel = $('#campaign');
  sel.innerHTML = S.campaigns.length
    ? S.campaigns.map((c) => `<option value="${c.id}"${c.id === S.campaign ? ' selected' : ''}>${esc(c.name)}${c.archived ? ' (abgeschlossen)' : ''}</option>`).join('')
    : '<option>Noch keine Kampagne</option>';
  sel.disabled = S.campaigns.length < 2;

  const total = S.areas.length;
  const done = S.areas.filter((a) => a.status === 'done').length;
  const claimed = S.areas.filter((a) => a.status === 'claimed').length;
  $('#progress').innerHTML = total
    ? `<b>${done} von ${total}</b> verteilt${claimed ? ` · ${claimed} vergeben` : ''}
       <div class="bar"><i class="d" style="width:${(done / total) * 100}%"></i><i class="c" style="width:${(claimed / total) * 100}%"></i></div>`
    : '';
}
$('#campaign').onchange = (e) => { S.campaign = Number(e.target.value); load(); };
$('#who').onclick = () => login();
$('#adminBtn').onclick = () => { S.selected = null; openAdmin(); renderMap(); };

/* ---------- Filter «Nur freie Gebiete» ---------- */
const freeCount = () => S.areas.filter((a) => a.status === 'free').length;
const filterLabel = () => `${S.onlyFree ? '✓ ' : ''}Nur freie Gebiete (${freeCount()})`;
function toggleOnlyFree() {
  S.onlyFree = !S.onlyFree;
  store.set('onlyFree', S.onlyFree ? '1' : '');
  if (S.onlyFree && !freeCount()) toast('In dieser Kampagne ist kein Gebiet mehr frei.');
  render();
}
$('#onlyFree').onclick = toggleOnlyFree;

/* ---------- Liste ---------- */
function renderList() {
  const box = $('#list');
  if (S.view === 'map') { box.hidden = true; return; }
  box.hidden = false;
  const mineOnly = S.view === 'mine';
  const pool = mineOnly ? S.areas.filter(isMine) : S.areas;
  const filter = mineOnly || !S.areas.length ? '' : `<button type="button" class="filter" data-filter aria-pressed="${S.onlyFree}">${filterLabel()}</button>`;
  if (!currentCampaign()) { box.innerHTML = '<p class="empty">Es läuft gerade keine Kampagne.</p>'; return; }
  const others = mineOnly ? otherCampaigns() : '';
  if (!pool.length) {
    box.innerHTML = `<p class="empty">${mineOnly
      ? 'Du hast in dieser Kampagne noch kein Gebiet übernommen.<br>Tippe auf der Karte auf ein pinkes Gebiet.'
      : 'Noch keine Gebiete erfasst.'}</p>${others}`;
    return;
  }
  const groups = mineOnly
    ? [['claimed', 'Noch zu verteilen'], ['done', 'Erledigt – danke!']]
    : S.onlyFree ? [['free', 'Noch frei']]
      : [['free', 'Noch frei'], ['claimed', 'Vergeben'], ['done', 'Verteilt']];
  const printable = pool.filter((a) => a.geometry.type !== 'Point' && a.status === 'claimed');
  const pdf = mineOnly && printable.length ? `<button type="button" class="btn small pdf-all" data-pdf-all>Meine offenen Gebiete als PDF (${printable.length})</button>` : '';
  box.innerHTML = pdf + filter + (groups.map(([status, title]) => {
    const rows = pool.filter((a) => a.status === status);
    if (!rows.length) return '';
    return `<h2>${title} (${rows.length})</h2>` + rows.map((a) => {
      const detail = a.status === 'free'
        ? (a.flyers ? `${esc(a.flyers)} Flyer` : 'Flyerzahl offen')
        : `${esc(a.person)}${a.status === 'done' ? ' · ' + day(a.done_at) : ''}${a.status === 'claimed' && a.marks.length ? ` · ${a.marks.length} Häuser abgehakt` : ''}${a.shortfall ? ' · zu wenig Flyer' : ''}`;
      return `<button type="button" class="row" data-id="${a.id}">
        <span class="badge static ${a.status}${isMine(a) ? ' mine' : ''}">${esc(a.code || '•')}${MARK[a.status]}</span>
        <span class="txt"><b>${esc(a.name)}</b><small>${detail}</small></span>
      </button>`;
    }).join('');
  }).join('') || '<p class="empty">In dieser Kampagne ist kein Gebiet mehr frei.</p>') + others;
}

// «Meine Gebiete» aus den übrigen Kampagnen, abgesetzt unter der gewählten: erst laufende, dann abgeschlossene.
function otherCampaigns() {
  const groups = new Map();
  for (const e of S.elsewhere) {
    if (!groups.has(e.campaign_id)) groups.set(e.campaign_id, { ...e, rows: [] });
    groups.get(e.campaign_id).rows.push(e);
  }
  if (!groups.size) return '';
  return '<div class="elsewhere"><p class="sep">Deine Gebiete in anderen Kampagnen</p>' + [...groups.values()].map((g) => `
    <h2>${esc(g.campaign)}${g.archived ? ' · abgeschlossen' : ''} (${g.rows.length})</h2>` + g.rows.map((e) => {
    const a = area(e.area_id);
    if (!a) return '';
    return `<button type="button" class="row" data-id="${a.id}" data-campaign="${e.campaign_id}">
        <span class="badge static ${e.status}">${esc(a.code || '•')}${MARK[e.status]}</span>
        <span class="txt"><b>${esc(a.name)}</b><small>${e.status === 'done' ? `verteilt am ${day(e.done_at)}` : `noch zu verteilen · übernommen am ${day(e.claimed_at)}`}</small></span>
      </button>`;
  }).join('')).join('') + '</div>';
}
$('#list').onclick = (e) => {
  if (e.target.closest('[data-filter]')) return toggleOnlyFree();
  if (e.target.closest('[data-pdf-all]')) {
    const list = S.areas.filter((a) => isMine(a) && a.status === 'claimed' && a.geometry.type !== 'Point');
    return exportPdf(list, list.length === 1 ? `Flyer-${fileName(list[0].code || list[0].name)}.pdf` : 'Flyer-meine-Gebiete.pdf');
  }
  const row = e.target.closest('.row');
  if (!row) return;
  const other = Number(row.dataset.campaign);
  if (!other) return select(Number(row.dataset.id), true);
  // Gebiet aus einer anderen Kampagne: dorthin wechseln, sofern sie in der Auswahl steht.
  if (!S.campaigns.some((c) => c.id === other)) return toast('Diese Kampagne ist abgeschlossen.');
  S.campaign = other;
  load().then(() => select(Number(row.dataset.id), true));
};

function setView(view) {
  S.view = view;
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === view));
  $('#legend').hidden = $('#locate').hidden = $('#onlyFree').hidden = $('#view3d').hidden = view !== 'map';
  renderList();
  if (view === 'map') map.invalidateSize();
}
document.querySelector('.tabs').onclick = (e) => {
  const b = e.target.closest('button');
  if (b) { if (S.tracking) stopTracking(); if (S.gaps) stopGaps(); closeSheet(); setView(b.dataset.view); }
};

/* ---------- Gebiets-Detail (Bottom Sheet) ---------- */
// Schutz vor «Geisterklicks»: Beim Doppeltippen öffnet der erste Tipp das Gebiet, der zweite träfe
// sonst die Schaltfläche, die nun unter dem Finger liegt. Frisch geöffnete Blätter und Dialoge
// ignorieren deshalb Klicks in der ersten halben Sekunde.
const GUARD_MS = 500;
const justOpened = (el) => { el.dataset.opened = String(Date.now()); };
document.addEventListener('click', (e) => {
  const box = e.target.closest?.('#sheet, #modal');
  if (box && Date.now() - Number(box.dataset.opened || 0) < GUARD_MS) { e.preventDefault(); e.stopPropagation(); }
}, true);

function select(id, fromList) {
  if (S.selected !== id || $('#sheet').hidden) justOpened($('#sheet'));
  S.selected = id;
  const a = area(id);
  if (a && (fromList || S.view !== 'map')) {
    setView('map');
    focus(a, 15);
  }
  renderMap();
  renderSheet(true);
  placeLabels();
  if (S.three) placeLabels3d();
}
function closeSheet() {
  S.selected = null;
  $('#sheet').hidden = true;
  setTimeout(() => { placeLabels(); if (S.three) placeLabels3d(); });
  $('#sheet').dataset.kind = '';
  renderMap();
}

function renderSheet(force) {
  const sheet = $('#sheet');
  if (sheet.dataset.kind === 'houses') return;
  if (sheet.dataset.kind === 'admin' && !force) { openAdmin(); return; }
  const a = area(S.selected);
  if (!a) { if (sheet.dataset.kind === 'area') { sheet.hidden = true; sheet.dataset.kind = ''; } return; }
  // Beim automatischen Aktualisieren keine halb getippte Notiz überschreiben.
  if (!force && sheet.contains(document.activeElement) && /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;

  const open = currentCampaign() && !currentCampaign().archived;
  const mine = isMine(a);
  let state, buttons = '';
  if (a.status === 'free') {
    state = 'Dieses Gebiet ist <b>noch frei</b>.';
    buttons = `<div class="actions"><button class="btn go" data-act="claim">Ich übernehme dieses Gebiet</button>
      <button class="btn" data-act="done">Ist schon verteilt</button></div>`;
  } else if (a.status === 'claimed') {
    state = mine ? `<b>Du</b> hast dieses Gebiet übernommen (${day(a.claimed_at)}).` : `Übernommen von <b>${esc(a.person)}</b> (${day(a.claimed_at)}).`;
    buttons = mine
      ? `<div class="actions"><button class="btn primary" data-act="done">Fertig verteilt?</button>
         <button class="btn" data-act="release">Doch wieder freigeben</button></div>`
      : `<div class="actions two"><button class="btn" data-act="done">Als verteilt markieren</button>
         <button class="btn" data-act="release">Freigeben</button></div>`;
  } else {
    state = `<b>Verteilt</b> von ${mine ? 'dir' : esc(a.person)} am ${day(a.done_at)}${a.distributed != null ? ` · ${a.distributed} Flyer.` : /\.$/.test(day(a.done_at)) ? '' : '.'}`;
    buttons = `<div class="actions"><button class="btn" data-act="reopen">Rückgängig: doch noch nicht fertig</button></div>`;
  }
  if (!currentCampaign()) { state = 'Es läuft gerade keine Kampagne.'; buttons = ''; }
  else if (!open) buttons = '<p class="hint">Diese Kampagne ist abgeschlossen.</p>';

  const c = centerOf(a);
  const approx = a.geometry.type === 'Point';
  // Was beim Übernehmen angegeben wurde: Anzahl Flyer und woher sie kommen.
  const order = a.status === 'free' ? '' : [
    a.ordered != null ? `${a.ordered} Flyer genommen` : '',
    a.pickup === HAVE ? 'Flyer bereits abgeholt' : a.pickup ? `Abholung: ${esc(a.pickup)}${a.pickup_day ? ` (${esc(a.pickup_day)})` : ''}` : '',
  ].filter(Boolean).join(' · ');
  // Wer selbst noch abholen muss, sieht die Kontaktangaben des Abholorts.
  const place = a.status === 'claimed' && mine ? S.pickups.find((p) => p.label === a.pickup) : null;
  sheet.dataset.kind = 'area';
  sheet.hidden = false;
  sheet.innerHTML = `
    <div class="sheet-head">
      <h2>${a.code ? `<span class="badge static ${a.status}">${esc(a.code)}${MARK[a.status]}</span> ` : ''}${esc(a.name)}</h2>
      <button class="close" data-act="close" aria-label="Schliessen">×</button>
    </div>
    <p class="state">${state}</p>
    <p class="meta">${a.flyers ? `Benötigt: ${esc(a.flyers)} Flyer` : 'Flyerzahl noch unbekannt'}${order ? `<br>${order}` : ''}</p>
    ${a.shortfall ? `<p class="warn"><b>Zu wenig Flyer:</b> ${esc(a.shortfall)}</p>` : ''}
    ${place ? `<p class="pickup"><b>Abholen bei ${esc(place.label)}</b>${place.details ? `\n${linkify(esc(place.details))}` : ''}</p>` : ''}
    ${buttons}
    ${a.geometry.type !== 'Point' && (a.status !== 'free' || a.marks.length) && currentCampaign() ? `<div class="houses" data-houses>
        <p data-count>${a.marks.length ? `<b>${a.marks.length}</b> Häuser abgehakt` : 'Häuser werden geladen …'}</p>
        ${a.status === 'free' && a.marks.length ? '<p class="hint">Von früher gespeichert – bleibt erhalten, wenn jemand das Gebiet wieder übernimmt.</p>' : ''}
        ${mine && a.status === 'claimed' && open
          ? '<button class="btn" data-act="track">Häuser abhaken</button>'
          : a.marks.length ? '<button class="btn small" data-act="track-view">Abgehakte Häuser zeigen</button>' : ''}
        ${a.marks.length && open && ((mine && a.status === 'claimed') || S.role === 'admin') ? '<button class="btn small danger" data-act="marks-reset">Alle Häkchen zurücksetzen</button>' : ''}
      </div>` : ''}
    ${a.description ? `<p class="desc">${esc(a.description)}</p>` : ''}
    ${a.map_url ? `<a class="plan" href="${esc(a.map_url)}" target="_blank" rel="noopener">
        <img src="${esc(a.map_url)}" alt="Detailplan ${esc(a.name)}" loading="lazy" data-plan>
        <span>Detailplan gross öffnen ↗</span></a>` : ''}
    <div class="btnrow"><a class="btn small" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${c.lat.toFixed(5)},${c.lng.toFixed(5)}">In Google Maps öffnen${approx ? ' (ungefähre Lage)' : ''}</a>
    ${a.geometry.type !== 'Point' ? '<button class="btn small" data-act="pdf">PDF zum Ausdrucken</button>' : ''}</div>
    <h3 class="sub">Notizen zum Gebiet</h3>
    ${a.comments.map((n) => `<div class="note">
        ${S.role === 'admin' ? `<button data-act="note-remove" data-note="${n.id}" aria-label="Notiz löschen">×</button>` : ''}
        ${esc(n.body)}<small>${esc(n.author)} · ${day(n.created_at)}${n.campaign ? ' · ' + esc(n.campaign) : ''}</small></div>`).join('')
      || '<p class="hint">Noch keine Notizen. Tipps wie «Briefkästen im Innenhof» oder die tatsächliche Flyerzahl helfen den Nächsten.</p>'}
    <form class="noteform" data-form="note">
      <input type="text" name="body" maxlength="500" placeholder="Notiz hinzufügen …" aria-label="Notiz">
      <button class="btn small primary">Senden</button>
    </form>
    ${S.role === 'admin' ? `<div class="adminrow">
      <button class="btn small" data-act="edit">Bearbeiten</button>
      <button class="btn small" data-act="reshape">${approx ? 'Fläche einzeichnen' : 'Fläche neu zeichnen'}</button>
      <button class="btn small danger" data-act="remove">Löschen</button></div>` : ''}`;
  // Fehlt ein Detailplan lokal, wird er von der alten Seite geladen; gibt es ihn auch dort nicht, verschwindet das Bild.
  const img = sheet.querySelector('img[data-plan]');
  if (img) img.onerror = () => {
    const file = /^\/karten\/([^/]+)$/.exec(a.map_url)?.[1];
    if (file && !img.dataset.retry) { img.dataset.retry = '1'; img.src = img.parentElement.href = LEGACY_PLANS + file; }
    else img.remove();
  };
  const box = sheet.querySelector('[data-houses]');
  if (box) houseProgress(a, box);
  if (force) sheet.scrollTop = 0;
}

$('#sheet').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.target.dataset.form !== 'note') return;
  const body = e.target.body.value.trim();
  if (!body || !(await needName())) return;
  e.target.body.value = '';
  e.target.body.blur();
  act({ action: 'comment', id: S.selected, name: S.name, body });
});

$('#sheet').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const kind = btn.dataset.act;
  if (kind === 'close') return closeSheet();
  if (ADMIN[kind]) return ADMIN[kind](btn);
  const a = area(S.selected);
  if (!a) return;
  const id = a.id;

  if (kind === 'claim') {
    if (!(await needName())) return;
    const v = await ask({
      title: `${a.code || a.name} übernehmen`,
      fields: [
        {
          name: 'ordered', label: 'Wie viele Flyer nimmst du?', type: 'number', value: flyerNum(a.flyers) || '',
          hint: `${a.flyers ? `Geschätzt für dieses Gebiet: ${a.flyers}. ` : ''}Mehr oder weniger ist in Ordnung – die Zahlen sind ungenau, und auch ein teilweise verteiltes Gebiet hilft.`,
        },
        ...(S.pickups.length ? [
          {
            name: 'pickup', label: 'Woher bekommst du die Flyer?', type: 'radio', value: 'have',
            options: [{ value: 'have', label: 'Ich habe die Flyer schon' },
              ...S.pickups.map((p) => ({ value: p.id, label: `Ich hole sie ab: ${p.label}`, hint: p.details }))],
          },
          {
            name: 'day', label: 'Wann holst du sie ab?', placeholder: 'z. B. Donnerstagabend', maxlength: 60,
            hint: 'Bitte vorher kurz Bescheid geben, damit jemand da ist.', when: (x) => x.pickup && x.pickup !== 'have',
          },
        ] : []),
      ],
      ok: 'Gebiet übernehmen',
    });
    if (!v) return;
    act({ action: 'claim', id, name: S.name, ordered: v.ordered, pickup: v.pickup, day: v.pickup === 'have' ? '' : v.day }, `${a.code || a.name} gehört dir – danke!`);
  } else if (kind === 'done') {
    if (!(await needName())) return;
    const v = await ask({
      title: `${a.code || a.name} verteilt?`,
      text: 'Wenn du magst: Wie viele Flyer hast du ungefähr gebraucht? Das hilft bei der nächsten Planung.',
      fields: [
        { name: 'distributed', label: 'Anzahl Flyer (freiwillig)', type: 'number', placeholder: a.flyers ? `geschätzt: ${a.flyers}` : '' },
        {
          name: 'shortfall', label: 'Zu wenig Flyer gehabt? (freiwillig)', type: 'textarea', maxlength: 500,
          placeholder: 'Was fehlt noch? z. B. «Rötelstrasse ab Nr. 40, ca. 200 Flyer»',
        },
      ],
      ok: 'Als verteilt markieren',
    });
    if (v) act({ action: 'done', id, name: S.name, distributed: v.distributed, shortfall: v.shortfall }, 'Super, vielen Dank!');
  } else if (kind === 'release') {
    if (!isMine(a) && !(await ask({ title: 'Gebiet freigeben?', text: `${a.person} hat dieses Gebiet übernommen. Bitte nur freigeben, wenn das abgesprochen ist.`, ok: 'Freigeben' }))) return;
    act({ action: 'release', id }, a.marks.length ? 'Gebiet ist wieder frei. Die abgehakten Häuser bleiben gespeichert.' : 'Gebiet ist wieder frei.');
  } else if (kind === 'pdf') {
    exportPdf([a], `Flyer-${fileName(a.code || '')}-${fileName(a.name)}.pdf`.replace('--', '-'));
  } else if (kind === 'marks-reset') {
    if (await ask({ title: 'Alle Häkchen zurücksetzen?', text: `Alle ${a.marks.length} abgehakten und markierten Häuser in ${a.code || a.name} werden wieder offen. Das lässt sich nicht rückgängig machen.`, ok: 'Zurücksetzen' })) {
      act({ action: 'marks_reset', id }, 'Häkchen zurückgesetzt.');
    }
  } else if (kind === 'track' || kind === 'track-view') {
    startTracking(a, kind === 'track');
  } else if (kind === 'reopen') {
    act({ action: 'reopen', id });
  } else if (kind === 'note-remove') {
    act({ action: 'comment_remove', id: Number(btn.dataset.note) });
  } else if (kind === 'edit') {
    areaForm(a);
  } else if (kind === 'reshape') {
    startDraw((geometry) => act({ action: 'area_reshape', id, geometry }, 'Fläche gespeichert.'));
  } else if (kind === 'remove') {
    if (await ask({ title: `${a.code || a.name} löschen?`, text: 'Das Gebiet verschwindet aus allen Kampagnen, samt Notizen. Das lässt sich nicht rückgängig machen.', ok: 'Endgültig löschen' })) {
      S.selected = null;
      act({ action: 'area_remove', id });
    }
  }
});

/* ---------- Verwaltung (Admin) ---------- */
async function areaForm(a, geometry) {
  const v = await ask({
    title: a ? 'Gebiet bearbeiten' : 'Neues Gebiet',
    fields: [
      { name: 'code', label: 'Kürzel (z. B. W3)', value: a?.code, maxlength: 12 },
      { name: 'name', label: 'Name', value: a?.name, required: true, maxlength: 60 },
      { name: 'flyers', label: 'Anzahl Flyer (z. B. 1000 oder 900-1000)', value: a?.flyers, maxlength: 40 },
      { name: 'description', label: 'Abgrenzung / Beschreibung', type: 'textarea', value: a?.description },
      { name: 'map_url', label: 'Link zum Detailplan (Bild, optional)', value: a?.map_url },
    ],
    ok: 'Speichern',
  });
  if (!v) return;
  act(a ? { action: 'area_update', id: a.id, ...v } : { action: 'area_create', geometry, ...v }, 'Gespeichert.');
}

function openAdmin() {
  const sheet = $('#sheet');
  sheet.dataset.kind = 'admin';
  sheet.hidden = false;
  sheet.innerHTML = `
    <div class="sheet-head"><h2>Verwalten</h2><button class="close" data-act="close" aria-label="Schliessen">×</button></div>
    <h3 class="sub">Kampagnen</h3>
    ${S.campaigns.map((c) => `<div class="camp" data-id="${c.id}">
        <b>${esc(c.name)}${c.archived ? ' <span class="hint">(abgeschlossen)</span>' : ''}</b>
        <button class="btn small" data-act="c-rename">Umbenennen</button>
        <button class="btn small" data-act="c-archive">${c.archived ? 'Wieder öffnen' : 'Abschliessen'}</button>
        <button class="btn small" data-act="c-reset">Leeren</button>
        <button class="btn small danger" data-act="c-remove">Löschen</button>
      </div>`).join('') || '<p class="hint">Noch keine Kampagne – lege die erste an.</p>'}
    <div class="actions"><button class="btn primary" data-act="c-new">Neue Kampagne starten</button></div>
    <h3 class="sub">Abholorte für Flyer</h3>
    <p class="hint">Wer ein Gebiet übernimmt, wählt hier, wo die Flyer abgeholt werden. Darunter stehen die offenen Abholungen der gewählten Kampagne.</p>
    ${S.pickups.map((p) => {
      const open = S.areas.filter((a) => a.status === 'claimed' && a.pickup === p.label);
      const total = open.reduce((sum, a) => sum + (a.ordered || 0), 0);
      return `<div class="camp" data-id="${p.id}">
        <b>${esc(p.label)}${open.length ? ` <span class="hint">– ${open.length} offen${total ? `, ${total} Flyer` : ''}</span>` : ''}</b>
        ${p.details ? `<p class="hint pre">${linkify(esc(p.details))}</p>` : ''}
        ${open.map((a) => `<p class="hint order">${esc(a.code || a.name)} · ${esc(a.person)}${a.ordered != null ? ` · ${a.ordered} Flyer` : ''}${a.pickup_day ? ` · ${esc(a.pickup_day)}` : ''}</p>`).join('')}
        <button class="btn small" data-act="p-edit">Bearbeiten</button>
        <button class="btn small danger" data-act="p-remove">Löschen</button>
      </div>`;
    }).join('') || '<p class="hint">Noch kein Abholort – ohne Abholort wird beim Übernehmen nur die Anzahl Flyer gefragt.</p>'}
    <div class="actions"><button class="btn" data-act="p-new">Abholort hinzufügen</button></div>
    <h3 class="sub">Gebiete</h3>
    <p class="hint">Gebiete gelten für alle Kampagnen. Einzelne Gebiete bearbeitest du, indem du sie auf der Karte antippst.</p>
    <div class="actions two">
      <button class="btn" data-act="a-new">Gebiet einzeichnen</button>
      <button class="btn" data-act="a-import">GeoJSON importieren</button>
    </div>
    <div class="actions"><button class="btn" data-act="a-gaps">Vergessene Häuser finden</button></div>
    <h3 class="sub">Teilen &amp; Auswerten</h3>
    <div class="actions two">
      <button class="btn" data-act="invite">Einladungslink</button>
      <button class="btn" data-act="csv">Export (CSV)</button>
    </div>`;
}

async function pickupForm(p) {
  const v = await ask({
    title: p ? 'Abholort bearbeiten' : 'Neuer Abholort',
    fields: [
      { name: 'label', label: 'Bei wem / wo (kurz)', value: p?.label, required: true, maxlength: 80, placeholder: 'z. B. Anna M., Musterstrasse 8' },
      { name: 'details', label: 'Kontakt und Hinweise', type: 'textarea', value: p?.details, maxlength: 600, placeholder: 'Telefon, E-Mail, «bei Abwesenheit im Milchkasten» …' },
    ],
    ok: 'Speichern',
  });
  if (v) act({ action: 'pickup_save', id: p?.id, ...v }, 'Gespeichert.');
}

const campOf = (btn) => S.campaigns.find((c) => c.id === Number(btn.closest('.camp').dataset.id));
const ADMIN = {
  async 'c-new'() {
    const v = await ask({ title: 'Neue Kampagne', text: 'Alle Gebiete starten als «frei». Laufende Kampagnen bleiben unverändert.', fields: [{ name: 'name', label: 'Name (z. B. «Abstimmung 9. Februar»)', required: true, maxlength: 60 }], ok: 'Starten' });
    if (v) act({ action: 'campaign_create', name: v.name }, 'Kampagne gestartet.');
  },
  async 'c-rename'(btn) {
    const c = campOf(btn);
    const v = await ask({ title: 'Kampagne umbenennen', fields: [{ name: 'name', label: 'Name', value: c.name, required: true, maxlength: 60 }], ok: 'Speichern' });
    if (v) act({ action: 'campaign_update', id: c.id, name: v.name, archived: c.archived });
  },
  'c-archive'(btn) {
    const c = campOf(btn);
    act({ action: 'campaign_update', id: c.id, name: c.name, archived: !c.archived }, c.archived ? 'Kampagne wieder geöffnet.' : 'Kampagne abgeschlossen – für Freiwillige ausgeblendet.');
  },
  async 'c-reset'(btn) {
    const c = campOf(btn);
    if (await ask({ title: `«${c.name}» leeren?`, text: 'Alle Gebiete dieser Kampagne werden wieder frei. Notizen bleiben erhalten.', ok: 'Alles freigeben' })) act({ action: 'campaign_reset', id: c.id }, 'Alle Gebiete sind wieder frei.');
  },
  async 'c-remove'(btn) {
    const c = campOf(btn);
    if (await ask({ title: `«${c.name}» löschen?`, text: 'Die Kampagne und ihr Verteilstand werden endgültig gelöscht. Gebiete und Notizen bleiben.', ok: 'Endgültig löschen' })) act({ action: 'campaign_remove', id: c.id });
  },
  async 'p-new'() { pickupForm(); },
  async 'p-edit'(btn) { pickupForm(S.pickups.find((p) => p.id === Number(btn.closest('.camp').dataset.id))); },
  async 'p-remove'(btn) {
    const p = S.pickups.find((x) => x.id === Number(btn.closest('.camp').dataset.id));
    if (await ask({ title: `«${p.label}» löschen?`, text: 'Der Abholort steht danach nicht mehr zur Auswahl. Bereits erfasste Abholungen bleiben beim Gebiet vermerkt.', ok: 'Löschen' })) act({ action: 'pickup_remove', id: p.id });
  },
  'a-new'() { startDraw((geometry) => areaForm(null, geometry)); },
  'a-gaps'() { startGaps(); },
  'a-import'() {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.geojson,.json,application/geo+json,application/json' });
    input.onchange = async () => {
      try {
        const json = JSON.parse(await input.files[0].text());
        const feats = json.type === 'FeatureCollection' ? json.features : [json];
        const areas = feats.filter((f) => f?.geometry && ['Point', 'Polygon', 'MultiPolygon'].includes(f.geometry.type)).map((f) => {
          const p = f.properties || {};
          return { geometry: f.geometry, code: p.code || p.Code || p.kuerzel || '', name: p.name || p.Name || p.title || '', flyers: String(p.flyers ?? p.Flyer ?? ''), description: p.description || p.beschreibung || '', map_url: p.map_url || '' };
        });
        if (!areas.length) return toast('Keine Flächen oder Punkte in der Datei gefunden.');
        act({ action: 'area_import', areas }, `${areas.length} Gebiete importiert.`);
      } catch { toast('Die Datei ist kein gültiges GeoJSON.'); }
    };
    input.click();
  },
  async invite() {
    const v = await ask({
      title: 'Einladungslink',
      text: 'Mit dem Team-Passwort im Link müssen Freiwillige nur noch ihren Namen eingeben. Leer lassen für einen Link ohne Passwort.',
      fields: [{ name: 'pw', label: 'Team-Passwort (nicht das Admin-Passwort)' }], ok: 'Link kopieren',
    });
    if (!v) return;
    const link = `${location.origin}${location.pathname}${S.campaign ? '?k=' + S.campaign : ''}${v.pw ? '#pw=' + encodeURIComponent(v.pw) : ''}`;
    try { await navigator.clipboard.writeText(link); toast('Link kopiert.'); }
    catch { ask({ title: 'Link zum Kopieren', fields: [{ name: 'l', label: 'Link', value: link }], ok: 'Schliessen', cancel: '' }); }
  },
  csv() {
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['Kürzel', 'Gebiet', 'Flyer (Plan)', 'Status', 'Person', 'Übernommen', 'Flyer (genommen)', 'Abholort', 'Abholung wann', 'Verteilt', 'Flyer (verteilt)', 'Zu wenig Flyer', 'Notizen']]
      .concat(S.areas.map((a) => [a.code, a.name, a.flyers, STATUS[a.status], a.person, a.claimed_at ? day(a.claimed_at) : '', a.ordered, a.pickup, a.pickup_day, a.done_at ? day(a.done_at) : '', a.distributed, a.shortfall, a.comments.map((n) => `${n.author}: ${n.body}`).join(' | ')]));
    const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `flyer-${(currentCampaign()?.name || 'export').replace(/[^\wäöüÄÖÜ-]+/g, '_')}.csv` });
    link.click();
    URL.revokeObjectURL(link.href);
  },
};

/* ---------- Dialoge ---------- */
// `extra`: zusätzliche Schaltfläche unter den Hauptaktionen; sie beendet den Dialog mit ihrem `value`.
function ask({ title, text, fields = [], ok = 'OK', cancel = 'Abbrechen', error, extra }) {
  return new Promise((resolve) => {
    const modal = $('#modal');
    const attrs = (f) => `name="${f.name}" ${f.required ? 'required' : ''} ${f.maxlength ? `maxlength="${f.maxlength}"` : ''} placeholder="${esc(f.placeholder || '')}" ${f.autocomplete ? `autocomplete="${f.autocomplete}"` : ''}`;
    modal.innerHTML = `<form class="dialog">
      <h2>${esc(title)}</h2>
      ${text ? `<p>${esc(text)}</p>` : ''}
      ${error ? `<p class="error">${esc(error)}</p>` : ''}
      ${fields.map((f) => (f.type === 'radio'
        ? `<fieldset class="field choices" data-field="${f.name}"><legend>${esc(f.label)}</legend>${f.options.map((o) => `<label class="choice">
            <input type="radio" name="${f.name}" value="${esc(o.value)}" ${String(o.value) === String(f.value) ? 'checked' : ''}>
            <span><b>${esc(o.label)}</b>${o.hint ? `<small>${linkify(esc(o.hint))}</small>` : ''}</span></label>`).join('')}</fieldset>`
        : `<label class="field" data-field="${f.name}">${esc(f.label)}${f.type === 'textarea'
          ? `<textarea ${attrs(f)}>${esc(f.value || '')}</textarea>`
          : `<input type="${f.type || 'text'}" ${f.type === 'number' ? 'inputmode="numeric" min="0"' : ''} ${attrs(f)} value="${esc(f.value || '')}">`}${f.hint ? `<small>${esc(f.hint)}</small>` : ''}</label>`)).join('')}
      <div class="actions${cancel ? ' two' : ''}">
        ${cancel ? `<button type="button" class="btn" data-cancel>${esc(cancel)}</button>` : ''}
        <button class="btn primary">${esc(ok)}</button>
      </div>
      ${extra ? `<button type="button" class="btn small link" data-extra>${esc(extra.label)}</button>` : ''}</form>`;
    modal.hidden = false;
    justOpened(modal);
    const form = modal.firstElementChild;
    // Felder mit «when» erscheinen nur, solange die Bedingung auf die übrigen Eingaben zutrifft.
    const sync = () => {
      const values = Object.fromEntries(new FormData(form));
      for (const f of fields) if (f.when) form.querySelector(`[data-field="${f.name}"]`).hidden = !f.when(values);
    };
    form.onchange = sync;
    sync();
    (form.querySelector('input:not([type=radio]), textarea') || form.querySelector('.primary')).focus();
    const close = (value) => { modal.hidden = true; modal.innerHTML = ''; resolve(value); };
    form.onsubmit = (e) => { e.preventDefault(); close(Object.fromEntries(new FormData(form))); };
    if (cancel) form.querySelector('[data-cancel]').onclick = () => close(null);
    if (extra) form.querySelector('[data-extra]').onclick = () => close(extra.withForm ? { ...Object.fromEntries(new FormData(form)), extra: extra.value } : extra.value);
  });
}

let loggingIn = false;
async function login(error) {
  if (loggingIn) return;
  loggingIn = true;
  const needPw = !S.pw;
  const v = await ask({
    title: needPw ? 'Willkommen!' : 'Dein Name',
    text: needPw
      ? 'Hier koordinieren wir, wer wo Flyer verteilt. Gib deinen Namen und das Team-Passwort ein – das brauchst du nur einmal.'
      : 'Unter diesem Namen sehen die anderen, welche Gebiete du übernommen hast.',
    error,
    fields: [
      { name: 'name', label: 'Name', value: S.name, required: true, maxlength: 40, autocomplete: 'name' },
      ...(needPw ? [{ name: 'pw', label: 'Team-Passwort', type: 'password', required: true, autocomplete: 'current-password' }] : []),
    ],
    ok: needPw ? 'Los geht’s' : 'Speichern',
    cancel: needPw || !S.name ? '' : 'Abbrechen',
    extra: needPw ? null : { label: 'Ausloggen', value: 'logout' },
  });
  loggingIn = false;
  if (v === 'logout') return logout();
  if (!v) return;
  S.name = shortName(v.name); store.set('name', S.name);
  if (needPw) { S.pw = v.pw; store.set('pw', S.pw); }
  load();
}
// Ausloggen: Passwort und Name auf diesem Gerät vergessen und neu starten.
function logout() {
  for (const key of ['pw', 'name', 'campaign', 'view', 'three']) store.set(key, '');
  location.replace(location.pathname);
}
async function needName() {
  if (!S.name) await login();
  return !!S.name;
}

let toastTimer;
function toast(message, ms = 3500) {
  const t = $('#toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

/* ---------- Start ---------- */
function render() {
  renderHeader();
  renderMap();
  renderList();
  renderSheet();
}
map.on('click', () => { if (!S.drawing && !S.tracking && !S.gaps && $('#sheet').dataset.kind === 'area') closeSheet(); });

if (!S.pw || !S.name) login(); else load();
// Wer zuletzt in 3D unterwegs war, landet wieder dort.
if (store.get('three') === '1') toggle3d();
// Stand regelmässig nachladen, damit alle dieselbe Karte sehen.
setInterval(() => {
  if (!document.hidden && S.pw && !S.drawing && !S.gaps && !pending.size && $('#modal').hidden) load(true);
}, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.pw && !S.drawing && $('#modal').hidden) load(true); });
