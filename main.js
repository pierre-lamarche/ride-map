const BASE_URL = 'https://minio.lab.sspcloud.fr/pierrelamarche/strava';
const METADATA_URL = `${BASE_URL}/metadata.json.gz`;
const TRACES_URL = `${BASE_URL}/traces`;
const FETCH_CONCURRENCY = 6;

const map = L.map('map').setView([48.8566, 2.3522], 6);

L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 19,
  attribution: '&copy; Esri, Maxar, Earthstar Geographics'
}).addTo(map);

const statusEl = document.getElementById('status');
const listEl = document.getElementById('list');
const fromEl = document.getElementById('from');
const toEl = document.getElementById('to');
const overlayBtn = document.getElementById('overlayBtn');
const clearBtn = document.getElementById('clearBtn');
const legendEl = document.getElementById('legend');
const legendBarEl = document.getElementById('legend-bar');
const legendFromEl = document.getElementById('legend-from');
const legendToEl = document.getElementById('legend-to');

let allRows = [];
let busy = false;
const lineCache = new Map();
const activeLines = new Map();

const GRADIENT = ['#3066be', '#42b5c9', '#5fc98e', '#f2c14e', '#e8590c'];

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function gradientColor(t) {
  const clamped = Math.min(Math.max(t, 0), 1);
  const n = GRADIENT.length - 1;
  const seg = Math.min(Math.floor(clamped * n), n - 1);
  const local = clamped * n - seg;
  const a = hexToRgb(GRADIENT[seg]);
  const b = hexToRgb(GRADIENT[seg + 1]);
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * local));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function rangeBounds() {
  const from = fromEl.value || (allRows[0] && allRows[0].day) || '';
  const to = toEl.value || (allRows.length && allRows[allRows.length - 1].day) || '';
  return [from, to];
}

function dateT(day) {
  const [from, to] = rangeBounds();
  if (!from || !to) return 0.5;
  const a = new Date(from).getTime();
  const b = new Date(to).getTime();
  if (b <= a) return 0.5;
  return (new Date(day).getTime() - a) / (b - a);
}

function lineColor(row) {
  return gradientColor(dateT(row.day));
}

function setStatus(text) {
  statusEl.textContent = text;
}

async function fetchGzJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} sur ${url}`);
  const stream = res.body.pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}

function formatDistance(meters) {
  const m = Number(meters);
  if (!Number.isFinite(m) || m === 0) return '';
  return m >= 1000 ? `${(m / 1000).toFixed(0)} km` : `${m.toFixed(0)} m`;
}

function formatDuration(seconds) {
  const s = Math.round(Number(seconds));
  if (!Number.isFinite(s) || s < 0) return '';
  const h = Math.floor(s / 3600);
  const mn = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return `${p(h)}:${p(mn)}:${p(ss)}`;
}

function fmtDay(day) {
  if (!day) return '';
  return day.split('-').reverse().join('/');
}

function filteredRows() {
  const [from, to] = rangeBounds();
  return allRows.filter(
    (r) => (!from || r.day >= from) && (!to || r.day <= to)
  );
}

function updateLegend() {
  if (!activeLines.size) {
    legendEl.style.display = 'none';
    return;
  }
  legendEl.style.display = 'flex';
  const [from, to] = rangeBounds();
  legendFromEl.textContent = fmtDay(from);
  legendToEl.textContent = fmtDay(to);
}

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function buildListItem(row) {
  const li = document.createElement('li');
  li.dataset.id = row.id;

  const head = createEl('div', 'row');
  head.append(createEl('span', 'nom', row.nom));
  head.append(createEl('span', 'badge', formatDistance(row.distance_m)));

  const meta = createEl('div', 'meta');
  meta.append(createEl('span', 'badge', row.type));
  meta.append(createEl('span', '', formatDuration(row.duree_s)));

  li.append(head, createEl('div', 'date', row.date), meta);
  li.addEventListener('click', () => onItemClicked(row));
  return li;
}

function setItemActive(id, color) {
  const li = listEl.querySelector(`li[data-id="${CSS.escape(id)}"]`);
  if (!li) return;
  if (color) {
    li.classList.add('active');
    li.style.borderLeftColor = color;
  } else {
    li.classList.remove('active');
    li.style.borderLeftColor = '';
  }
}

function renderList() {
  const rows = filteredRows();
  listEl.replaceChildren();
  for (const row of rows) {
    const li = buildListItem(row);
    const entry = activeLines.get(row.id);
    if (entry) {
      li.classList.add('active');
      li.style.borderLeftColor = entry.color;
    }
    listEl.appendChild(li);
  }
  overlayBtn.textContent = `Superposer tout (${rows.length})`;
  overlayBtn.disabled = busy || rows.length === 0;
}

async function loadTrace(id) {
  let pts = lineCache.get(id);
  if (!pts) {
    const raw = await fetchGzJson(`${TRACES_URL}/${id}.json.gz`);
    pts = raw
      .map((p) => [p.lat, p.long])
      .filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon));
    lineCache.set(id, pts);
  }
  return pts;
}

async function addLine(row, { fit = false } = {}) {
  const pts = await loadTrace(row.id);
  if (!pts.length) return;
  const color = lineColor(row);
  const line = L.polyline(pts, { color, weight: 3, opacity: 0.7 }).addTo(map);
  line.bindTooltip(`${row.nom} — ${row.date}`, { sticky: true, direction: 'top' });
  line.on('mouseover', () => {
    line.setStyle({ weight: 5, opacity: 1 });
    line.bringToFront();
  });
  line.on('mouseout', () => line.setStyle({ weight: 3, opacity: 0.7 }));
  activeLines.set(row.id, { line, color, row });

  setItemActive(row.id, color);
  if (fit) map.fitBounds(line.getBounds());
  updateLegend();
}

function removeLine(id) {
  const entry = activeLines.get(id);
  if (!entry) return;
  map.removeLayer(entry.line);
  activeLines.delete(id);
  setItemActive(id, null);
  updateLegend();
}

function clearAll() {
  for (const id of [...activeLines.keys()]) removeLine(id);
}

async function onItemClicked(row) {
  if (busy) return;
  try {
    if (activeLines.has(row.id)) {
      removeLine(row.id);
    } else {
      await addLine(row, { fit: activeLines.size === 0 });
    }
    setStatus(`${activeLines.size} tracés affichés`);
  } catch (err) {
    console.error(err);
    setStatus(`Erreur : ${err.message}`);
  }
}

async function runWithConcurrency(items, limit, fn) {
  let next = 0;
  let failure = null;

  async function worker() {
    while (!failure && next < items.length) {
      const item = items[next++];
      try {
        await fn(item);
      } catch (err) {
        failure = err;
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    () => worker()
  );
  await Promise.all(workers);
  if (failure) throw failure;
}

async function overlayRange() {
  if (busy) return;
  const rows = filteredRows();
  if (!rows.length) return;
  busy = true;
  overlayBtn.disabled = true;
  clearAll();
  try {
    let done = 0;
    await runWithConcurrency(rows, FETCH_CONCURRENCY, async (row) => {
      await addLine(row);
      done++;
      setStatus(`Chargement ${done}/${rows.length} : ${row.nom}…`);
    });
    let bounds = null;
    for (const { line } of activeLines.values()) {
      bounds = bounds ? bounds.extend(line.getBounds()) : line.getBounds();
    }
    if (bounds) map.fitBounds(bounds);
    setStatus(`${activeLines.size} tracés superposés`);
  } catch (err) {
    console.error(err);
    setStatus(`Erreur : ${err.message}`);
  } finally {
    busy = false;
    renderList();
  }
}

async function loadMetadata() {
  setStatus('Téléchargement des métadonnées…');
  const raw = await fetchGzJson(METADATA_URL);
  return raw
    .map((r) => {
      const [day, time] = r.date.split('T');
      const [y, m, d] = day.split('-');
      return {
        id: String(r.id),
        nom: r.nom,
        type: r.type,
        distance_m: r.distance_m,
        duree_s: r.duree_s,
        day,
        date: `${d}/${m}/${y} ${time.slice(0, 5)}`,
        ts: Date.parse(r.date)
      };
    })
    .sort((a, b) => a.ts - b.ts);
}

async function main() {
  legendBarEl.style.background = `linear-gradient(to right, ${GRADIENT.join(',')})`;
  fromEl.addEventListener('change', () => renderList());
  toEl.addEventListener('change', () => renderList());
  overlayBtn.addEventListener('click', overlayRange);
  clearBtn.addEventListener('click', () => {
    if (busy) return;
    clearAll();
    setStatus('Aucun tracé affiché');
  });
  try {
    allRows = await loadMetadata();
    if (allRows.length) {
      fromEl.value = allRows[0].day;
      toEl.value = allRows[allRows.length - 1].day;
    }
    setStatus(`${allRows.length} activités chargées`);
    renderList();
  } catch (err) {
    console.error(err);
    setStatus(`Erreur : ${err.message}`);
  }
}

main();
