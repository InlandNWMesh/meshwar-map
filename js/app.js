// MeshCore Wardrive Map - Main Application
// ==========================================

// ---------------------
// Theme management
// ---------------------
let isDarkTheme = true;
let tileLayer = null;

// Carto needs an API key (served by /js/map-config.js from the server's CARTO_API_KEY).
const CARTO_KEY = (window.MAP_CONFIG && window.MAP_CONFIG.cartoKey) || '';
const cartoKeyParam = CARTO_KEY ? '?key=' + encodeURIComponent(CARTO_KEY) : '';

const BASEMAPS = {
    dark: {
        url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png' + cartoKeyParam,
        options: {
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
            subdomains: 'abcd',
            maxZoom: 19,
        },
    },
    topo: {
        url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
        options: {
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://opentopomap.org">OpenTopoMap</a>',
            subdomains: 'abc',
            maxZoom: 17,
            className: 'greyscale-tiles',
        },
    },
    light: {
        url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        options: {
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
            maxZoom: 19,
        },
    },
};

let currentBasemap = localStorage.getItem('basemap') || 'topo';

function setBasemap(name) {
    if (!BASEMAPS[name]) return;
    currentBasemap = name;
    localStorage.setItem('basemap', name);
    updateMapTiles();
    updateLegendColors();
    if (typeof scheduleRender === 'function' && cachedCoverage) scheduleRender();
    const sel = document.getElementById('basemap-select');
    if (sel) sel.value = name;
}

const savedTheme = localStorage.getItem('mapTheme') || 'dark';
if (savedTheme === 'light') {
    isDarkTheme = false;
    document.body.classList.add('light-theme');
}

function toggleTheme() {
    isDarkTheme = !isDarkTheme;
    document.body.classList.toggle('light-theme');
    localStorage.setItem('mapTheme', isDarkTheme ? 'dark' : 'light');
}

function toggleInfoPanel() {
    document.getElementById('info-panel').classList.toggle('hidden');
}

document.addEventListener('click', function (e) {
    const panel = document.getElementById('info-panel');
    if (panel.classList.contains('hidden')) return;
    if (!panel.contains(e.target) && !e.target.closest('.menu-button')) {
        panel.classList.add('hidden');
    }
});

function toggleToolsPanel() {
    document.getElementById('measure-control').classList.toggle('hidden');
}


function updateMapTiles() {
    if (tileLayer) map.removeLayer(tileLayer);
    const bm = BASEMAPS[currentBasemap] || BASEMAPS.dark;
    tileLayer = L.tileLayer(bm.url, bm.options);
    tileLayer.addTo(map);
    const tilePane = map.getPane('tilePane');
    if (tilePane) tilePane.style.filter = currentBasemap === 'topo' ? 'saturate(0) contrast(1.1)' : '';
}

// ---------------------
// Initialize map (Canvas renderer for performance)
// ---------------------
const map = L.map('map', {
    center: [47.6588, -117.4260],
    zoom: 16,
    preferCanvas: true,
    worldCopyJump: false,
    maxBounds: [[-90, -180], [90, 180]],
    maxBoundsViscosity: 1.0,
    zoomControl: false,
});
L.control.zoom({ position: 'topright' }).addTo(map);

// Popup scroll handling
map.on('popupopen', (e) => {
    popupOpen = true;
    const el = e.popup.getElement()?.querySelector('.leaflet-popup-content');
    if (el) {
        L.DomEvent.disableScrollPropagation(el);
        L.DomEvent.disableClickPropagation(el);
    }
    e.popup.options.autoPan = true;
    e.popup.options.autoPanPaddingTopLeft = [16, 64];
    e.popup.options.autoPanPaddingBottomRight = [16, 64];
});
map.on('popupclose', () => { popupOpen = false; });

updateMapTiles();
// Restore saved basemap selection in the dropdown
document.addEventListener('DOMContentLoaded', () => {
    const sel = document.getElementById('basemap-select');
    if (sel) sel.value = currentBasemap;
});

// ── Geofence display filter ──────────────────────────────
let displayGeofence = null; // polygon: [{lat,lng},...] or null

function pointInPolygon(lat, lng, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].lat, yi = polygon[i].lng;
    const xj = polygon[j].lat, yj = polygon[j].lng;
    if (((yi > lng) !== (yj > lng)) && (lat < (xj - xi) * (lng - yi) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

async function loadDisplayGeofence() {
  try {
    const r = await fetch('/api/geofence');
    if (r.ok) {
      const data = await r.json();
      displayGeofence = data ? data.polygon : null;
    }
  } catch (e) { /* no geofence */ }
}

loadDisplayGeofence();

// ---------------------
// Layer groups
// ---------------------
const canvasRenderer = L.canvas({ padding: 0.5 });
// Repeater focus view: its lines and squares draw above the (faded) coverage.
map.createPane('focusPane').style.zIndex = 450;
map.getPane('focusPane').style.pointerEvents = 'none';   // never steal clicks from squares
const focusRenderer = L.canvas({ padding: 0.5, pane: 'focusPane' });
const coverageLayer = L.layerGroup().addTo(map);
// Repeaters from CoreScope, grouped into count bubbles when zoomed out.
const repeaterLayer = L.markerClusterGroup ? L.markerClusterGroup({
    maxClusterRadius: 45,
    showCoverageOnHover: false,
    spiderfyOnMaxZoom: true,
    chunkedLoading: true,
    iconCreateFunction: (cluster) => {
        const n = cluster.getChildCount();
        const size = n < 10 ? 34 : n < 100 ? 40 : 46;
        return L.divIcon({ className: 'rep-cluster', html: `<div><span>${n}</span></div>`, iconSize: [size, size] });
    },
}) : L.layerGroup();
const linkLayer    = L.layerGroup().addTo(map);
const heatmapLayer = L.layerGroup(); // Not added by default
const populationLayer = L.layerGroup(); // Not added by default — survey-priority overlay
const measureLayer = L.layerGroup().addTo(map);

// ---------------------
// State
// ---------------------
let cachedCoverage = null;      // Raw coverage data from API (precision 7)
let currentETag = null;         // ETag for conditional requests
let visibleRectangles = {};     // Map of hash -> L.rectangle currently on screen
let visibleCells = {};          // Map of hash -> cell data, parallel to visibleRectangles
let hoveredHash = null;         // Hash of cell currently under the mouse
let coveragePrecision = 7;      // User-selected display precision
let showRepeaters = false;
let activeLinksHash = null;     // Geohash of the cell whose repeater links are shown
let showHeatmap = false;
let showPopulation = false;
let populationCells = null;     // { geohash7: [pop2025, growth] } — lazy-loaded, static
let populationMeta = null;      // provenance shown in the legend
let renderPending = false;      // Debounce flag for viewport rendering
let popupOpen = false;          // True while a cell popup is visible

// Time-lapse state
let timelapseActive = false;
let timelapseDate = null;       // Current slider date (null = show all)
let timelapseInterval = null;   // Animation interval
let timelapseMinDate = null;
let timelapseMaxDate = null;

// Measure tool state
let measureActive = false;

// Signal-only filter state
let showSignalOnly = false;
let hideDeadZones = false;

// Repeater filter state
let hiddenRepeaters = new Set();  // nodeIds toggled off
let repeaterFilterOpen = false;
let repeaterPanelHovered = false;
let repeaterTypeSearch = '';
let repeaterTypeTimer = null;

// My Data filter state
let myDataFilterActive = false;
let myDataHashes = null;        // Set of precision-7 geohashes from the server
let myDataPrefixSets = {};      // Precomputed sets per precision level (4–7)
let measurePoints = [];
let measureUnit = 'km';
let measureMarkers = [];
let measureLine = null;

// Shard state (KV sharding)
let shardIndex = {};            // { prefix: { cells, samples, lastUpdate, version } }
let cachedShardVersions = {};   // { prefix: version } - tracks fetched shard versions
let shardLoadPending = false;   // Prevents concurrent shard loads

// Expiry: cells older than this are not rendered
const EXPIRY_DAYS = 365;

// ---------------------
// Utility functions
// ---------------------
function geohashToBounds(hash) {
    const b = Geohash.bounds(hash);
    return [[b.sw.lat, b.sw.lon], [b.ne.lat, b.ne.lon]];
}

function ageInDays(timestamp) {
    return Math.floor((Date.now() - new Date(timestamp).getTime()) / (1000 * 60 * 60 * 24));
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
}

// Short repeater ID as MeshCore apps show it (3 bytes = 6 hex chars, e.g. C3A262).
const REPEATER_SHORT_ID_LENGTH = 6;
function shortRepeaterId(nodeId) {
    return String(nodeId || '').slice(0, REPEATER_SHORT_ID_LENGTH).toUpperCase();
}

function timeAgo(timestamp) {
    const t = timestamp ? new Date(timestamp).getTime() : NaN;
    if (!Number.isFinite(t)) return 'unknown';
    const minutes = Math.max(0, Math.floor((Date.now() - t) / 60000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} h ago`;
    const days = Math.floor(hours / 24);
    if (days < 60) return `${days} day${days === 1 ? '' : 's'} ago`;
    return new Date(t).toLocaleDateString();
}

// Repeaters of every stored cell inside a (possibly aggregated) square, from what is
// already downloaded. complete=false when some of those cells came without their list.
function cellRepeatersFromCache(cellHash) {
    const repeaters = {};
    let complete = true;
    Object.entries(cachedCoverage || {}).forEach(([h, c]) => {
        if (!h.startsWith(cellHash) || ageInDays(c.lastUpdate) > EXPIRY_DAYS) return;
        if (!c.repeaters) { complete = false; return; }
        Object.entries(c.repeaters).forEach(([nodeId, rep]) => {
            const existing = repeaters[nodeId];
            if (!existing || (rep.lastSeen || '') > (existing.lastSeen || '')) repeaters[nodeId] = rep;
        });
    });
    return { repeaters, complete };
}

document.addEventListener('click', (e) => {
    const link = e.target.closest && e.target.closest('.repeater-link[data-node]');
    if (!link) return;
    const cell = link.dataset.cell === detailsHash ? detailsCell : visibleCells[link.dataset.cell];
    const rep = cell?.repeaters?.[link.dataset.node];
    if (!rep) return;
    showRepeaterInfo(rep.name || 'Unknown', rep.rssi, rep.snr, rep.lastSeen, link.dataset.node);
});

// Square colours: bright on the dark basemap, MeshMapper-style muted tones on the light
// ones (topo, OSM), where the bright greens and yellows glare.
// Order: >=80%, 50-80%, 30-50%, 10-30%, <10%, no ping data.
const COVERAGE_PALETTES = {
    bright: ['#00ff00', '#88ff00', '#ffff00', '#ffaa00', '#ff0000', '#cccccc'],
    muted:  ['#2e8b57', '#7cb342', '#e0b43a', '#f08c3c', '#d0505a', '#9e9e9e'],
};

function mutedSquares() {
    return currentBasemap !== 'dark';
}

function coveragePalette() {
    return mutedSquares() ? COVERAGE_PALETTES.muted : COVERAGE_PALETTES.bright;
}

function getCoverageColor(received, lost) {
    const pal = coveragePalette();
    const total = received + lost;
    if (total === 0) return pal[5];

    const rate = received / total;
    if (rate >= 0.80) return pal[0];
    if (rate >= 0.50) return pal[1];
    if (rate >= 0.30) return pal[2];
    if (rate >= 0.10) return pal[3];
    return pal[4];
}

function updateLegendColors() {
    const pal = coveragePalette();
    document.querySelectorAll('.legend-color[data-q]').forEach(el => {
        el.style.background = pal[Number(el.dataset.q)];
    });
    // Freshness swatches: one signal colour, drawn the way renderVisibleCoverage draws age
    // in the current style (muted: how solid the fill is; bright: edge strength and dashes).
    const base = pal[1];
    const onWhite = (hex, a) => {
        const n = parseInt(hex.slice(1), 16), mix = (c) => Math.round(c * a + 255 * (1 - a));
        return `rgb(${mix(n >> 16)}, ${mix((n >> 8) & 255)}, ${mix(n & 255)})`;
    };
    const rgba = (hex, a) => {
        const n = parseInt(hex.slice(1), 16);
        return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
    };
    document.querySelectorAll('.legend-color[data-fresh]').forEach(el => {
        const st = squareStyle(base, getFreshnessStatus([0, 10, 60][Number(el.dataset.fresh)]));
        el.style.opacity = '';
        // Light maps: blend with white, as the square looks on the map (the panel is dark).
        el.style.background = mutedSquares() ? onWhite(base, st.fillOpacity) : rgba(base, st.fillOpacity);
        el.style.border = `${st.weight === 1 ? 1 : 2}px ${st.dashArray ? 'dashed' : 'solid'} ${rgba(base, st.opacity)}`;
    });
}

// How a coverage square is drawn: colour = signal, age = how solid it is.
// Muted (light maps): solid tiles, fill 0.8 live / 0.6 recent / 0.35 older, older dashed.
// Bright (dark map): outlined, edge strength and dashes from freshness.
function squareStyle(color, freshness) {
    if (mutedSquares()) {
        const fill = { 1.0: 0.8, 0.8: 0.6 }[freshness.opacity] ?? 0.35;
        return { color, fillColor: color, weight: 1, opacity: 0.95, fillOpacity: fill,
                 dashArray: freshness.dashArray ? '3, 3' : null };
    }
    return { color, fillColor: color, weight: 2, opacity: freshness.opacity,
             fillOpacity: freshness.opacity * 0.3, dashArray: freshness.dashArray };
}

function getFreshnessStatus(daysOld) {
    if (daysOld <= 7) {
        return { label: '🟢 Live Coverage', color: '#00ff00', opacity: 1.0, dashArray: null };
    } else if (daysOld <= 30) {
        return { label: `🟡 Recent Coverage (${daysOld} days ago)`, color: '#ffff00', opacity: 0.8, dashArray: null };
    }
    return { label: `⚪ Last Known Coverage (${daysOld} days ago)`, color: '#888888', opacity: 0.6, dashArray: '5, 5' };
}

// Get appropriate precision for current zoom level
function getPrecisionForZoom(zoom) {
    if (zoom < 9)  return 5;    // ~5km cells at regional zoom
    if (zoom <= 11) return 6;   // ~1.2km cells at city zoom
    return 7;                   // ~153m cells when zoomed in
}

// ---------------------
// Viewport-based rendering
// ---------------------
function scheduleRender() {
    if (renderPending) return;
    renderPending = true;
    requestAnimationFrame(() => {
        renderPending = false;
        renderVisibleCoverage();
    });
}

function renderVisibleCoverage() {
    if (!cachedCoverage) return;
    if (popupOpen) return;  // Don't destroy cells while a popup is open (autopan fires moveend)

    const mapBounds = map.getBounds();
    const zoom = map.getZoom();
    const autoPrecision = getPrecisionForZoom(zoom);

    // Auto-precision based on zoom; manual selector can only make it coarser, not finer
    const selector = document.getElementById('resolution-selector');
    const manualPrecision = parseInt(selector.value);
    const targetPrecision = Math.min(autoPrecision, manualPrecision);

    // Re-aggregate at target precision if different from storage precision (7)
    const aggregated = aggregateAtPrecision(cachedCoverage, targetPrecision);

    // Auto-adjust the resolution selector to match zoom if user hasn't manually changed it
    // (We leave this to user control via the dropdown)

    // Clear existing rectangles
    coverageLayer.clearLayers();
    visibleRectangles = {};
    visibleCells = {};

    let visibleCount = 0;

    Object.entries(aggregated).forEach(([hash, cell]) => {
        // Time-lapse filter
        if (timelapseActive && timelapseDate) {
            const cellDate = new Date(cell.lastUpdate);
            if (cellDate > timelapseDate) return;
        }

        // Expiry filter: hide cells older than EXPIRY_DAYS (1 year)
        if (ageInDays(cell.lastUpdate) > EXPIRY_DAYS) return;

        // My Data filter — use precision-appropriate set
        if (myDataFilterActive && myDataHashes) {
            const precision = hash.length;
            const set = myDataPrefixSets[precision];
            if (set && !set.has(hash)) return;
        }

        // Geofence display filter
        if (displayGeofence) {
            const center = Geohash.center(hash);
            if (!pointInPolygon(center.lat, center.lon, displayGeofence)) return;
        }

        // Signal-only filter
        if (showSignalOnly && cell.received <= 0) return;

        // Dead-zone filter — hide red cells (<10% success rate)
        if (hideDeadZones) {
            const total = cell.received + cell.lost;
            if (total > 0 && cell.received / total < 0.1) return;
        }

        // Repeater filter — hide cells where every heard repeater is toggled off
        if (hiddenRepeaters.size > 0 && cell.repeaters) {
            const ids = Object.keys(cell.repeaters);
            if (ids.length > 0 && ids.every(id => hiddenRepeaters.has(id))) return;
        }

        const bounds = geohashToBounds(hash);
        const cellBounds = L.latLngBounds(bounds);

        // Viewport culling: skip cells not visible on screen
        if (!mapBounds.intersects(cellBounds)) return;

        visibleCount++;
        const daysOld = ageInDays(cell.lastUpdate);
        const freshness = getFreshnessStatus(daysOld);
        const color = getCoverageColor(cell.received, cell.lost);

        const rectangle = L.rectangle(bounds, { renderer: canvasRenderer, ...squareStyle(color, freshness) });

        // Details open in the side panel (bottom sheet on phones), not a popup over
        // the middle of the map.
        rectangle.on('click', (e) => {
            if (measureActive) return;   // let the click through to the measuring tool
            L.DomEvent.stopPropagation(e);
            openCellDetails(hash, cell);
        });
        if (hash === detailsHash) highlightRect(rectangle, true);
        coverageLayer.addLayer(rectangle);
        visibleRectangles[hash] = rectangle;
        visibleCells[hash] = cell;
    });

    console.log(`Rendered ${visibleCount} cells at precision ${targetPrecision} (${Object.keys(aggregated).length} total)`);

    // Update heatmap if active
    if (showHeatmap) updateHeatmap(aggregated);

    // Update repeater markers if active
    if (showRepeaters) updateRepeaterMarkers(aggregated);

    // Survey-priority overlay: population MINUS what we have already driven.
    // Recomputed here so it tracks both zoom (precision) and new uploads.
    if (showPopulation && populationCells) {
        renderPopulationOverlay(aggregated, targetPrecision, mapBounds);
    }
}

// Re-aggregate coverage cells from precision 7 to a target precision
function aggregateAtPrecision(coverage, targetPrecision) {
    if (targetPrecision === 7) return coverage; // Already at storage precision

    const aggregated = {};

    Object.entries(coverage).forEach(([hash, cell]) => {
        // Expiry filter: skip cells older than EXPIRY_DAYS (1 year)
        if (ageInDays(cell.lastUpdate) > EXPIRY_DAYS) return;

        // Time-lapse filter for aggregation
        if (timelapseActive && timelapseDate) {
            const cellDate = new Date(cell.lastUpdate);
            if (cellDate > timelapseDate) return;
        }

        const center = Geohash.center(hash);
        const newHash = Geohash.encode(center.lat, center.lon, targetPrecision);

        if (!aggregated[newHash]) {
            aggregated[newHash] = {
                received: 0, lost: 0, samples: 0,
                repeaters: {},
                lastUpdate: cell.lastUpdate,
                appVersion: cell.appVersion || 'unknown'
            };
        }

        const agg = aggregated[newHash];
        agg.received += cell.received || 0;
        agg.lost += cell.lost || 0;
        agg.samples += cell.samples || 0;

        // Merge repeaters (keep best signal per repeater)
        if (!cell.repeaters) agg.repeatersMissing = true; // slim download: list fetched on popup open
        if (cell.repeaters && typeof cell.repeaters === 'object') {
            Object.entries(cell.repeaters).forEach(([nodeId, rep]) => {
                const existing = agg.repeaters[nodeId];
                if (!existing || (rep.lastSeen || '') > (existing.lastSeen || '')) {
                    agg.repeaters[nodeId] = rep;
                }
            });
        }

        // Keep most recent version info
        if (cell.appVersion && cell.appVersion !== 'unknown') {
            if (agg.appVersion === 'unknown' || cell.lastUpdate > agg.lastUpdate) {
                agg.appVersion = cell.appVersion;
            }
        }
        if (cell.lastUpdate > agg.lastUpdate) {
            agg.lastUpdate = cell.lastUpdate;
        }
    });

    return aggregated;
}

// ---------------------
// Heatmap layer
// ---------------------
let heatLayer = null;

// ─── Survey-priority overlay ──────────────────────────────────────────────────
//
// Shows where people live that we have NEVER driven. Population is static
// (WA OFM SAEP, annual, keyed to 2020 census blocks); coverage changes every
// upload — so the gap is computed HERE, live, rather than precomputed. The
// overlay thins out on its own as the map fills in.
//
// Deliberately renders population MINUS coverage, not raw population. Raw
// population would keep downtown glowing brightest long after it is fully
// surveyed, which makes the layer useless for deciding where to drive.

async function loadPopulationData() {
    if (populationCells) return true;
    try {
        const r = await fetch('/data/population-geohash7.json');
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const d = await r.json();
        populationCells = d.cells;
        populationMeta = { source: d.source, vintage: d.vintage, county: d.county };
        return true;
    } catch (e) {
        console.error('Population overlay unavailable:', e);
        return false;
    }
}

// Sum population/growth up to the map's current display precision.
function aggregatePopulation(precision) {
    if (precision >= 7) return populationCells;
    const out = {};
    for (const [hash, v] of Object.entries(populationCells)) {
        const k = hash.substring(0, precision);
        if (!out[k]) out[k] = [0, 0, 9999];
        out[k][0] += v[0];
        out[k][1] += v[1];
        // Oldest vintage wins: a merged cell is only as current as its stalest input.
        out[k][2] = Math.min(out[k][2], v[2] || 2025);
    }
    return out;
}

// Unsurveyed population → colour, using QUANTILES of what is actually on screen
// rather than fixed thresholds.
//
// Fixed thresholds do not survive zoom. A geohash-7 cell holds ~47 people
// (median) while a geohash-5 cell holds thousands, and scaling by area fails too
// because population does not scale with area in a mostly-rural county — a
// 32x-per-level scale rendered 90% of the zoomed-out map in one flat band.
// Ranking against the visible distribution self-adjusts to any zoom, any region,
// and keeps adapting as coverage fills in.
// Blues, deliberately. The coverage grid owns the warm ramp (#ff0000 through
// #00ff00) and the heatmap reuses it, so a warm palette here read as "bad
// coverage" rather than "not yet surveyed" — two very different meanings. Cool
// tones keep the layers separable when both are on. Skips ColorBrewer's palest
// Blues step, which disappears against the greyscale topo basemap and against
// the #cccccc used for no-data cells.
const POP_COLORS = ['#c6dbef', '#9ecae1', '#6baed6', '#3182bd', '#08519c'];

function populationBreaks(scores) {
    if (scores.length < 5) return null;
    const s = scores.slice().sort((a, b) => a - b);
    const at = q => s[Math.min(s.length - 1, Math.floor(s.length * q))];
    return [at(0.50), at(0.75), at(0.90), at(0.97)];
}

function colorForScore(score, breaks) {
    if (!breaks) return POP_COLORS[0];
    for (let i = breaks.length - 1; i >= 0; i--) {
        if (score >= breaks[i]) return POP_COLORS[i + 1];
    }
    return POP_COLORS[0];
}

// The map keeps a square's coverage for a year (EXPIRY_DAYS), but for planning drives a
// square last driven more than this long ago is due again.
const RESURVEY_DAYS = 90;

function renderPopulationOverlay(coverage, precision, mapBounds) {
    populationLayer.clearLayers();
    if (!showPopulation || !populationCells) return;

    const agg = aggregatePopulation(precision);

    // Pass 1: collect what is eligible and in view, with its priority score.
    // Growth counts double — a neighbourhood that did not exist at the last
    // census is the likeliest to be missing from the mesh entirely.
    const candidates = [];
    for (const [hash, v] of Object.entries(agg)) {
        const covered = coverage[hash];
        const lastDriven = covered ? ageInDays(covered.lastUpdate) : null;
        if (covered && lastDriven <= RESURVEY_DAYS) continue;   // driven recently: not a target
        const [pop, growth, vintage] = v;
        if (pop < 10) continue;                  // genuinely empty
        const bounds = geohashToBounds(hash);
        if (!mapBounds.intersects(L.latLngBounds(bounds))) continue;
        candidates.push({ hash, pop, growth, bounds, vintage: vintage || 2025,
                          score: pop + Math.max(0, growth) * 2,
                          stale: !!covered, lastDriven, lastDate: covered ? covered.lastUpdate : null });
    }

    // Pass 2: rank against the visible distribution, then draw.
    const breaks = populationBreaks(candidates.map(c => c.score));
    // One ranking for both kinds, so the colour is always "how many people"; the style
    // says which kind: never driven is filled, due for a resurvey is a dashed outline.
    let unsurveyedPop = 0, stalePop = 0, staleCount = 0;
    for (const c of candidates) {
        const color = colorForScore(c.score, breaks);
        // Resurvey squares sit on top of their (old) coverage colour, so their outline is
        // drawn two steps darker and thicker to stay readable.
        const darker = POP_COLORS[Math.min(POP_COLORS.length - 1, POP_COLORS.indexOf(color) + 2)];
        const rect = L.rectangle(c.bounds, c.stale ? {
            renderer: canvasRenderer,
            color: darker, fillColor: color,
            weight: 3, opacity: 1, fillOpacity: 0.15, dashArray: '6, 4'
        } : {
            renderer: canvasRenderer,
            color: color, fillColor: color,
            weight: 1, opacity: 0.55, fillOpacity: 0.35
        });
        const grew = c.growth > 0
            ? `<br><strong>+${Math.round(c.growth).toLocaleString()}</strong> since 2020`
            : '';
        // Idaho has no annual block-level state programme, so its growth is
        // DERIVED here: ACS block-group ratios applied to 2020 block counts.
        // Say so — it is spatially coarser and less certain than Washington's
        // published block-level estimates, and a reader comparing the two sides
        // of the state line deserves to know which is which.
        const stale = c.vintage < 2025
            ? `<br><em>~${c.vintage} estimate (Idaho: ACS-derived, coarser)</em>`
            : '';
        rect.bindTooltip(
            `<strong>${Math.round(c.pop).toLocaleString()}</strong> residents`
            + `${grew}${stale}<br><em>${c.stale
                ? `last driven ${escapeHtml(new Date(c.lastDate).toLocaleDateString())} (${c.lastDriven} days ago): due for a resurvey`
                : 'no wardrive samples here'}</em>`,
            { sticky: true }
        );
        populationLayer.addLayer(rect);
        if (c.stale) { stalePop += c.pop; staleCount++; }
        else unsurveyedPop += c.pop;
    }
    const neverCount = candidates.length - staleCount;

    const el = document.getElementById('population-summary');
    if (el) {
        // Numbers only go into this markup, so innerHTML is safe here.
        const lines = ['Blue: people live here, but coverage is missing or old. Darker = more people.'];
        if (neverCount) lines.push(`<b>Filled</b>: ${neverCount.toLocaleString()} squares never driven (${Math.round(unsurveyedPop).toLocaleString()} people)`);
        if (staleCount) lines.push(`<b>Outlined</b>: ${staleCount.toLocaleString()} not driven in ${RESURVEY_DAYS} days (${Math.round(stalePop).toLocaleString()} people)`);
        el.innerHTML = candidates.length ? lines.join('<br>') : 'Every populated square in view has recent coverage.';
    }
}

async function togglePopulationLayer() {
    showPopulation = document.getElementById('toggle-population').checked;
    const el = document.getElementById('population-summary');
    if (showPopulation) {
        if (el) el.textContent = 'Loading population data…';
        const ok = await loadPopulationData();
        if (!ok) {
            if (el) el.textContent = 'Population data unavailable';
            document.getElementById('toggle-population').checked = false;
            showPopulation = false;
            return;
        }
        populationLayer.addTo(map);
    } else {
        map.removeLayer(populationLayer);
        if (el) el.textContent = '';
    }
    scheduleRender();
}

function toggleHeatmapLayer() {
    showHeatmap = document.getElementById('toggle-heatmap').checked;
    if (showHeatmap) {
        map.addLayer(heatmapLayer);
        if (cachedCoverage) {
            const aggregated = aggregateAtPrecision(cachedCoverage, parseInt(document.getElementById('resolution-selector').value));
            updateHeatmap(aggregated);
        }
    } else {
        map.removeLayer(heatmapLayer);
        if (heatLayer) {
            heatmapLayer.removeLayer(heatLayer);
            heatLayer = null;
        }
    }
}

function updateHeatmap(aggregated) {
    if (!showHeatmap) return;

    // Remove old heat layer
    if (heatLayer) {
        heatmapLayer.removeLayer(heatLayer);
        heatLayer = null;
    }

    const heatData = [];
    const mapBounds = map.getBounds();

    Object.entries(aggregated).forEach(([hash, cell]) => {
        const center = Geohash.center(hash);

        // Viewport culling
        if (!mapBounds.contains([center.lat, center.lon])) return;

        // Geofence display filter
        if (displayGeofence && !pointInPolygon(center.lat, center.lon, displayGeofence)) return;

        const total = cell.received + cell.lost;
        if (total === 0) return;

        // Intensity based on success rate (0-1)
        const intensity = cell.received / total;
        heatData.push([center.lat, center.lon, intensity]);
    });

    if (heatData.length > 0 && typeof L.heatLayer === 'function') {
        heatLayer = L.heatLayer(heatData, {
            radius: 25,
            blur: 15,
            maxZoom: 17,
            max: 1.0,
            gradient: {
                0.0: '#ff0000',
                0.25: '#ffaa00',
                0.5: '#ffff00',
                0.75: '#88ff00',
                1.0: '#00ff00'
            }
        });
        heatmapLayer.addLayer(heatLayer);
    }
}

// ---------------------
// Repeater markers
// ---------------------
const REPEATER_MAX_AGE_DAYS = 30;   // hide repeaters CoreScope hasn't heard for this long
let repeaterMarkersBuilt = false;

function toggleRepeaterLayer() {
    showRepeaters = document.getElementById('toggle-repeaters').checked;
    localStorage.setItem('showRepeaters', showRepeaters ? '1' : '0');
    if (showRepeaters) {
        if (!detailsRepeater) map.addLayer(repeaterLayer);
        updateRepeaterMarkers();
    } else {
        map.removeLayer(repeaterLayer);
    }
    if (detailsHash) drawDetailsLinks();   // its labels depend on whether markers show
}

// The ID a repeater puts in packet paths: the first hash_size bytes of its key.
function repeaterLabel(r) {
    return r.k.slice(0, (r.h || 1) * 2);
}

function repeaterStatus(r) {
    const days = ageInDays(r.s);
    if (days < 1) return { cls: 'online', color: '#00e676', text: `Heard by CoreScope ${timeAgo(r.s)}` };
    if (days < 7) return { cls: 'quiet', color: '#ffaa00', text: `Last heard by CoreScope ${timeAgo(r.s)}` };
    return { cls: 'stale', color: '#9e9e9e', text: `Not heard by CoreScope for ${Math.floor(days)} days` };
}

// Called on every render; builds the markers once, from CoreScope's list.
function updateRepeaterMarkers() {
    if (!showRepeaters || repeaterMarkersBuilt) return;
    loadScopeRepeaters().then(() => {
        if (!scopeRepeaterList || repeaterMarkersBuilt) return;
        repeaterMarkersBuilt = true;
        const cutoff = Date.now() - REPEATER_MAX_AGE_DAYS * 86400000;
        const markers = [];
        for (const r of scopeRepeaterList) {
            if ((Date.parse(r.s) || 0) < cutoff) continue;
            const st = repeaterStatus(r);
            const icon = L.divIcon({
                className: 'rep-pill-anchor',
                html: `<div class="rep-pill rep-${st.cls}${r.r === 'room' ? ' rep-room' : ''}">${escapeHtml(repeaterLabel(r))}</div>`,
                iconSize: null,
            });
            const m = L.marker([r.la, r.lo], { icon, title: r.n || repeaterLabel(r), riseOnHover: true });
            m.on('click', (e) => { L.DomEvent.stopPropagation(e); openRepeaterDetails(r); });
            markers.push(m);
        }
        if (repeaterLayer.addLayers) repeaterLayer.addLayers(markers);
        else markers.forEach(m => repeaterLayer.addLayer(m));
        console.log(`Plotted ${markers.length} repeaters from CoreScope`);
    });
}

// ---------------------
// Square details panel (right side on desktop, bottom sheet on phones)
// ---------------------
let detailsHash = null;   // geohash of the square shown in the panel
let detailsCell = null;   // its data (kept: re-renders replace visibleCells)
let detailsMatches = {};  // nodeId -> { repeater, km, certain } from CoreScope
let detailsRepeater = null;          // CoreScope repeater shown in the panel instead of a square
let detailsRepeaterCoverage = null;  // its squares from /api/samples/heard-by, once loaded

// Repeater locations from CoreScope (via /api/repeaters), loaded on first use.
let scopeRepeaterIndex = null;
let scopeRepeaterList = null;
let scopeSource = null;           // CoreScope base URL, for links
let scopeRepeatersPromise = null;
function loadScopeRepeaters() {
    if (scopeRepeaterIndex) return Promise.resolve(scopeRepeaterIndex);
    if (!scopeRepeatersPromise) {
        scopeRepeatersPromise = fetch('/api/repeaters')
            .then(r => (r.ok ? r.json() : null))
            .then(d => {
                if (d && Array.isArray(d.repeaters)) {
                    scopeRepeaterList = d.repeaters;
                    scopeSource = d.source || null;
                    scopeRepeaterIndex = RepeaterMatch.buildIndex(d.repeaters);
                }
                return scopeRepeaterIndex;
            })
            .catch(() => null)
            .finally(() => { if (!scopeRepeaterIndex) scopeRepeatersPromise = null; }); // retry next open
    }
    return scopeRepeatersPromise;
}

function highlightRect(rect, on) {
    if (!rect) return;
    if (on) {
        rect._baseStyle = rect._baseStyle || {
            color: rect.options.color, weight: rect.options.weight,
            opacity: rect.options.opacity, dashArray: rect.options.dashArray,
        };
        // Solid bright blue reads on every basemap (white vanished on the light ones).
        rect.setStyle({ color: '#2979ff', weight: 4, opacity: 1, dashArray: null });
        rect.bringToFront?.();
    } else if (rect._baseStyle) {
        rect.setStyle(rect._baseStyle);
    }
}

function openCellDetails(hash, cell) {
    if (detailsRepeater) closeCellDetails();
    if (detailsHash && detailsHash !== hash) highlightRect(visibleRectangles[detailsHash], false);
    document.querySelector('#cell-details .cd-title').textContent = 'Square details';
    detailsHash = hash;
    detailsCell = cell;
    highlightRect(visibleRectangles[hash], true);
    document.getElementById('info-panel')?.classList.add('hidden');
    const panel = document.getElementById('cell-details');
    panel.classList.remove('hidden');
    document.body.classList.add('details-open');
    keepSquareInView(hash);
    panel.scrollTop = 0;
    drawDetailsLinks();
    renderCellDetails();
    if (!cell.repeaters || cell.repeatersMissing) loadDetailsRepeaters(hash);
    if (!scopeRepeaterIndex) {
        loadScopeRepeaters().then(idx => {
            if (idx && detailsHash === hash) { drawDetailsLinks(); renderCellDetails(); }
        });
    }
}

function closeCellDetails() {
    if (!detailsHash && !detailsRepeater) return;
    if (detailsHash) highlightRect(visibleRectangles[detailsHash], false);
    detailsHash = null;
    detailsCell = null;
    if (detailsRepeater) setRepeaterFocus(null);
    detailsRepeater = null;
    detailsRepeaterCoverage = null;
    clearRepeaterLinks();
    document.getElementById('cell-details').classList.add('hidden');
    document.body.classList.remove('details-open');
}

// Pan just enough that the opened square isn't hidden under the panel (right side on
// desktop, bottom sheet on phones).
function keepSquareInView(hash) {
    const rect = visibleRectangles[hash];
    if (rect) keepBoundsInView(rect.getBounds());
}

function keepBoundsInView(b) {
    const size = map.getSize();
    const ne = map.latLngToContainerPoint(b.getNorthEast());
    const sw = map.latLngToContainerPoint(b.getSouthWest());
    const phone = window.matchMedia('(max-width: 768px)').matches;
    let dx = 0, dy = 0;
    if (phone) {
        const visibleBottom = size.y * 0.45 - 16;   // the sheet takes up to 55vh
        if (sw.y > visibleBottom) dy = sw.y - visibleBottom;
    } else {
        const visibleRight = size.x - 370;          // panel is 340 px + margins
        if (ne.x > visibleRight) dx = ne.x - visibleRight;
    }
    if (dx || dy) map.panBy([dx, dy], { animate: true });
}

// Dot colour for a repeater's reading: RSSI when we have it, else SNR.
function signalColor(rep) {
    if (rep.rssi != null && rep.rssi > -999) return rssiToLinkColor(rep.rssi);
    const snr = rep.snr;
    if (snr == null) return '#aaaaaa';
    if (snr >= 5) return '#00e676';
    if (snr >= 0) return '#ffff00';
    if (snr >= -7) return '#ffaa00';
    return '#ff4444';
}

function drawDetailsLinks() {
    clearRepeaterLinks();
    detailsMatches = {};
    if (!detailsCell || !detailsCell.repeaters || detailsCell.repeatersMissing) return;
    if (scopeRepeaterIndex) drawScopeLinks(detailsHash, detailsCell);
    else showRepeaterLinks(detailsHash, detailsCell);  // fallback: where each is heard best
}

// Lines from the square to each repeater's real location (CoreScope), labelled with its
// short ID. Dashed when the ID is short and shared, and the nearest repeater was taken.
function drawScopeLinks(hash, cell, forPanel = true) {
    const c = Geohash.center(hash);
    const from = [c.lat, c.lon];
    const ids = Object.keys(cell.repeaters).map(id => id.toUpperCase());
    Object.entries(cell.repeaters).forEach(([nodeId, rep]) => {
        // "BA" next to "BA8F71" in the same square is the same repeater heard with a
        // shorter hash: don't guess a different "BA" for it.
        const up = nodeId.toUpperCase();
        const longer = ids.find(o => o.length > up.length && o.startsWith(up));
        if (longer) { if (forPanel) detailsMatches[nodeId] = { sameAs: longer }; return; }
        const m = RepeaterMatch.match(scopeRepeaterIndex, nodeId, { lat: c.lat, lon: c.lon });
        if (!m) return;
        if (forPanel) detailsMatches[nodeId] = m;
        const to = [m.repeater.la, m.repeater.lo];
        const color = signalColor(rep);
        // Not clickable: the lines start on the square, and must not catch its click
        // (the panel lists each repeater's name, distance and signal).
        linkLayer.addLayer(L.polyline([from, to], {
            renderer: focusRenderer, color, weight: 3, opacity: 0.9, dashArray: m.certain ? null : '6, 6', interactive: false,
        }));
        const dot = L.circleMarker(to, { renderer: focusRenderer, radius: 6, color: '#ffffff', weight: 2, fillColor: color, fillOpacity: 1, interactive: false });
        if (!showRepeaters) {   // the repeater markers already carry the ID
            dot.bindTooltip(escapeHtml(shortRepeaterId(nodeId)), { permanent: true, direction: 'top', offset: [0, -6], className: 'rep-label' });
        }
        linkLayer.addLayer(dot);
    });
    activeLinksHash = hash;
}

// Squares download without their repeater lists unless the repeater overlay is on (keeps
// the map fast): fetch just this square's list when it's opened.
async function loadDetailsRepeaters(hash) {
    if (hash.length < 3) { renderCellDetails('Zoom in to see which repeaters heard this area'); return; }
    let repeaters = null;
    const known = cellRepeatersFromCache(hash);
    if (known.complete) {
        repeaters = known.repeaters;
    } else {
        try {
            const resp = await fetch(`/api/samples/repeaters?cell=${encodeURIComponent(hash)}`);
            if (resp.ok) repeaters = (await resp.json()).repeaters || {};
        } catch (e) {
            console.error('Error loading repeaters for', hash, e);
        }
    }
    if (detailsHash !== hash) return;  // another square was opened meanwhile
    if (!repeaters) { renderCellDetails('Could not load the repeater list. Tap the square again.'); return; }
    detailsCell = { ...detailsCell, repeaters, repeatersMissing: false };
    if (visibleCells[hash]) { visibleCells[hash].repeaters = repeaters; visibleCells[hash].repeatersMissing = false; }
    drawDetailsLinks();
    renderCellDetails();
}

function signalText(rep) {
    const parts = [];
    if (rep.rssi != null) parts.push(`RSSI ${rep.rssi} dBm`);
    if (rep.snr != null) parts.push(`SNR ${rep.snr} dB`);
    return parts.join(' · ');
}

function renderCellDetails(repeaterNote) {
    const hash = detailsHash, cell = detailsCell;
    if (!hash || !cell) return;
    const total = cell.received + cell.lost;
    const rate = total > 0 ? Math.round((cell.received / total) * 100) : null;
    const freshness = getFreshnessStatus(ageInDays(cell.lastUpdate));
    const reps = cell.repeaters && !cell.repeatersMissing ? cell.repeaters : null;
    const entries = reps ? Object.entries(reps).sort(([, a], [, b]) =>
        (new Date(b.lastSeen).getTime() || 0) - (new Date(a.lastSeen).getTime() || 0)) : [];
    const tile = (value, label, color) =>
        `<div class="cd-tile"><div class="cd-tile-value"${color ? ` style="color:${color}"` : ''}>${value}</div><div class="cd-tile-label">${label}</div></div>`;

    let heard;
    if (repeaterNote) heard = `<div class="cd-empty">${escapeHtml(repeaterNote)}</div>`;
    else if (!reps) heard = '<div class="cd-empty">Loading…</div>';
    else if (!entries.length) heard = '<div class="cd-empty">No repeater has answered here yet.</div>';
    else heard = entries.map(([nodeId, rep]) => {
        const id = shortRepeaterId(nodeId);
        const mm = detailsMatches[nodeId];
        const sameAs = mm && mm.sameAs;
        const m = mm && mm.repeater ? mm : null;
        const ownName = rep.name && !id.startsWith(String(rep.name).toUpperCase()) && !String(rep.name).toUpperCase().startsWith(id) ? rep.name : null;
        const displayName = ownName || (m && m.repeater.n) || null;
        const showName = !!displayName;
        const color = signalColor(rep);
        const where = sameAs
            ? (shortRepeaterId(sameAs) === id ? 'same repeater, heard with a shorter ID' : `probably ${shortRepeaterId(sameAs)}`)
            : m ? `${m.km.toFixed(1)} km${m.certain ? '' : ' (nearest with this ID)'}`
            : (scopeRepeaterIndex ? 'location unknown' : '');
        const sig = [signalText(rep), where].filter(Boolean).join(' · ');
        return `<div class="cd-rep repeater-link" data-cell="${escapeHtml(hash)}" data-node="${escapeHtml(nodeId)}" title="Signal details">
            <span class="cd-rep-dot" style="background:${color}"></span>
            <div class="cd-rep-main">
                <div><code class="repeater-id">${escapeHtml(id)}</code>${showName ? ` <span class="cd-rep-name">${escapeHtml(displayName)}</span>` : ''}</div>
                <div class="cd-rep-meta">${sig ? `${escapeHtml(sig)} · ` : ''}${escapeHtml(timeAgo(rep.lastSeen))}</div>
            </div>
        </div>`;
    }).join('');

    const linked = entries.length && linkLayer.getLayers().length > 0;
    const anyGuess = Object.values(detailsMatches).some(m => m.repeater && !m.certain);
    const linkNote = scopeRepeaterIndex
        ? `Lines go to each repeater's location from CoreScope.${anyGuess ? ' Dashed: a short ID several repeaters share; the nearest one is shown.' : ''}`
        : 'Lines point to where each repeater is heard best on this map, not its exact location.';
    document.getElementById('cd-cell').textContent = hash;
    document.getElementById('cd-body').innerHTML = `
        <div class="cd-fresh" style="color:${freshness.color}">${escapeHtml(freshness.label)}</div>
        <div class="cd-tiles">
            ${tile(rate == null ? '–' : rate + '%', 'Success', rate == null ? null : getCoverageColor(cell.received, cell.lost))}
            ${tile(Math.round(cell.received), 'Received', '#00e676')}
            ${tile(Math.round(cell.lost), 'Lost', '#ff5252')}
            ${tile(cell.samples, 'Samples')}
            ${tile(reps ? entries.length : '…', 'Repeaters')}
            ${tile(escapeHtml(timeAgo(cell.lastUpdate)), 'Last ping')}
        </div>
        ${total > 0 ? `<div class="cd-bar"><span style="width:${(cell.received / total) * 100}%"></span></div>` : ''}
        <div class="cd-section">Heard by</div>
        <div class="cd-reps">${heard}</div>
        ${linked ? `<div class="cd-note">${linkNote}</div>` : ''}
        <div class="cd-foot">
            Last update ${new Date(cell.lastUpdate).toLocaleString()}${cell.appVersion && cell.appVersion !== 'unknown' ? ` · app ${escapeHtml(cell.appVersion)}` : ''}<br>
            cell ${escapeHtml(hash)} · shard ${escapeHtml(hash.slice(0, 3))}
        </div>`;
}

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (detailsHash || detailsRepeater) && !document.querySelector('.modal.show')) closeCellDetails();
});

// ---------------------
// Repeater details (same panel): CoreScope facts plus where wardrivers heard it
// ---------------------
function openRepeaterDetails(r) {
    closeCellDetails();
    detailsRepeater = r;
    setRepeaterFocus(r);
    document.getElementById('info-panel')?.classList.add('hidden');
    const panel = document.getElementById('cell-details');
    panel.querySelector('.cd-title').textContent = r.n || 'Repeater';
    panel.classList.remove('hidden');
    panel.scrollTop = 0;
    document.body.classList.add('details-open');
    keepBoundsInView(L.latLngBounds([[r.la, r.lo], [r.la, r.lo]]));
    renderRepeaterDetails();
    loadRepeaterCoverage(r);
}

async function loadRepeaterCoverage(r) {
    let data = null;
    try {
        const resp = await fetch(`/api/samples/heard-by?key=${encodeURIComponent(r.k)}`);
        if (resp.ok) data = await resp.json();
    } catch (_) { /* shown as unavailable below */ }
    if (detailsRepeater !== r) return;
    if (!data || !Array.isArray(data.cells)) { detailsRepeaterCoverage = { error: true }; renderRepeaterDetails(); return; }

    // One reading per square: the best among the IDs that really are this repeater.
    const byCell = {};
    const score = (x) => (x.rssi != null && x.rssi > -999 ? x.rssi : (x.snr != null ? x.snr * 3 - 100 : -999));
    for (const row of data.cells) {
        const c = Geohash.center(row.c);
        const m = RepeaterMatch.match(scopeRepeaterIndex, row.id, { lat: c.lat, lon: c.lon });
        if (!m || m.repeater.k !== r.k) continue;
        const prev = byCell[row.c];
        const certain = m.certain || (prev ? prev.certain : false);
        if (!prev || score(row) > score(prev)) byCell[row.c] = { ...row, lat: c.lat, lon: c.lon, km: m.km, certain };
        else prev.certain = certain;
    }
    detailsRepeaterCoverage = { cells: Object.values(byCell), truncated: data.truncated };
    drawRepeaterCoverageLinks();
    renderRepeaterDetails();
    fitRepeaterCoverage(r, detailsRepeaterCoverage.cells);
}

// Zoom out (never in) so the repeater and every square that reached it are on screen,
// clear of the panel.
function fitRepeaterCoverage(r, cells) {
    if (!cells.length) return;
    const pts = [[r.la, r.lo], ...cells.filter(c => c.certain).map(c => [c.lat, c.lon])];
    if (pts.length < 2 && showGuesses) pts.push(...cells.map(c => [c.lat, c.lon]));
    if (pts.length < 2) return;
    const bounds = L.latLngBounds(pts);
    const phone = window.matchMedia('(max-width: 768px)').matches;
    const size = map.getSize();
    const opts = phone
        ? { paddingTopLeft: [20, 70], paddingBottomRight: [20, Math.round(size.y * 0.55) + 10] }
        : { paddingTopLeft: [30, 30], paddingBottomRight: [380, 30] };
    if (map.getBounds().contains(bounds) && !phone) { keepBoundsInView(bounds); return; }
    map.fitBounds(bounds, { ...opts, maxZoom: map.getZoom(), animate: true });
}

// Focus on one repeater, like MeshMapper's detail view: the other repeaters go, the
// coverage fades, and only this repeater, its lines and its squares stand out.
let focusMarker = null;
function setRepeaterFocus(r) {
    const coverageCanvas = canvasRenderer._container;
    if (focusMarker) { map.removeLayer(focusMarker); focusMarker = null; }
    if (r) {
        if (map.hasLayer(repeaterLayer)) map.removeLayer(repeaterLayer);
        if (coverageCanvas) coverageCanvas.style.opacity = '0.3';
        const icon = L.divIcon({
            className: 'rep-pill-anchor',
            html: `<div class="rep-pill rep-focus">${escapeHtml(repeaterLabel(r))}</div>`,
            iconSize: null,
        });
        focusMarker = L.marker([r.la, r.lo], { icon, interactive: false, zIndexOffset: 1000 }).addTo(map);
    } else {
        if (coverageCanvas) coverageCanvas.style.opacity = '';
        if (showRepeaters) map.addLayer(repeaterLayer);
    }
}

// Squares that only recorded a short ID other repeaters share are guesses (the nearest
// repeater with that ID). Hidden by default: a 1-byte ID like "FE" can tie a repeater to
// squares far from it (Roger, 2026-12-13). The panel has a switch to show them.
let showGuesses = localStorage.getItem('showGuesses') === '1';
function visibleCoverageCells(cov) {
    return showGuesses ? cov.cells : cov.cells.filter(c => c.certain);
}
function toggleGuesses(on) {
    showGuesses = !!on;
    localStorage.setItem('showGuesses', showGuesses ? '1' : '0');
    drawRepeaterCoverageLinks();
    renderRepeaterDetails();
}

function drawRepeaterCoverageLinks() {
    clearRepeaterLinks();
    const r = detailsRepeater, cov = detailsRepeaterCoverage;
    if (!r || !cov || !cov.cells) return;
    const from = [r.la, r.lo];
    const cells = visibleCoverageCells(cov);
    for (const cell of cells) {
        linkLayer.addLayer(L.polyline([from, [cell.lat, cell.lon]], {
            renderer: focusRenderer, color: signalColor(cell), weight: 1.5,
            opacity: cell.certain ? 0.6 : 0.3, dashArray: cell.certain ? null : '2, 5',
            interactive: false,
        }));
    }
    // The squares that reached it, solid, in their signal colour, over the lines.
    for (const cell of cells) {
        const color = signalColor(cell);
        linkLayer.addLayer(L.rectangle(geohashToBounds(cell.c), {
            renderer: focusRenderer, color, fillColor: color, weight: 1,
            opacity: 1, fillOpacity: cell.certain ? 0.85 : 0.4, interactive: false,
        }));
    }
}

// Small SNR-against-distance scatter (log distance), one dot per square.
function signalDistancePlot(cells) {
    const pts = cells.filter(c => c.snr != null && c.km > 0);
    if (pts.length < 2) return '';
    const W = 300, H = 140, L0 = 30, R0 = 8, T0 = 8, B0 = 22;
    const maxKm = Math.max(1, ...pts.map(p => p.km));
    const xMin = Math.log10(0.1), xMax = Math.log10(maxKm * 1.2);
    const yMin = Math.min(-20, ...pts.map(p => p.snr)), yMax = Math.max(15, ...pts.map(p => p.snr));
    const x = km => L0 + (Math.log10(Math.max(0.1, km)) - xMin) / (xMax - xMin) * (W - L0 - R0);
    const y = snr => T0 + (yMax - snr) / (yMax - yMin) * (H - T0 - B0);
    let g = '';
    for (const v of [-20, -10, 0, 10]) {
        if (v < yMin || v > yMax) continue;
        g += `<line x1="${L0}" x2="${W - R0}" y1="${y(v)}" y2="${y(v)}" class="sp-grid"/><text x="${L0 - 4}" y="${y(v) + 3}" class="sp-lab" text-anchor="end">${v}</text>`;
    }
    for (const km of [0.1, 0.3, 1, 3, 10, 30, 100]) {
        if (km > maxKm * 1.2) break;
        g += `<text x="${x(km)}" y="${H - 6}" class="sp-lab" text-anchor="middle">${km}</text>`;
    }
    const dots = pts.map(p => `<circle cx="${x(p.km).toFixed(1)}" cy="${y(p.snr).toFixed(1)}" r="2.6" fill="${signalColor(p)}" fill-opacity="${p.certain ? 0.9 : 0.35}"/>`).join('');
    return `<div class="cd-section">Signal vs distance</div>
        <svg class="signal-plot" viewBox="0 0 ${W} ${H}" role="img" aria-label="SNR against distance">${g}${dots}</svg>
        <div class="cd-note">SNR (dB) against distance (km, log scale).</div>`;
}

function renderRepeaterDetails() {
    const r = detailsRepeater;
    if (!r) return;
    const st = repeaterStatus(r);
    const label = repeaterLabel(r);
    const row = (icon, text, color) =>
        `<div class="rd-row"><span class="rd-ico"${color ? ` style="color:${color}"` : ''}>${icon}</span><span>${text}</span></div>`;
    const tile = (value, lab, color) =>
        `<div class="cd-tile"><div class="cd-tile-value"${color ? ` style="color:${color}"` : ''}>${value}</div><div class="cd-tile-label">${lab}</div></div>`;

    const info = [
        row('●', escapeHtml(st.text), st.color),
        row('#', `<code>${escapeHtml(label)}</code> <span class="rd-dim">(${escapeHtml(r.k)}…)</span>`),
        row('⇄', r.h ? `Path ID: ${r.h} byte${r.h > 1 ? 's' : ''}` : 'Path ID size unknown'),
        r.f ? row('◷', `First heard ${escapeHtml(new Date(r.f).toLocaleDateString())} (${Math.floor(ageInDays(r.f))} days ago)`) : '',
        r.b ? row('▮', `Battery ${(r.b / 1000).toFixed(2)} V`) : '',
        r.a != null ? row('↗', `Relayed ${r.a.toLocaleString()} packets in the last 24 h`) : '',
    ].join('');

    const cov = detailsRepeaterCoverage;
    let coverage;
    if (!cov) coverage = '<div class="cd-empty">Loading…</div>';
    else if (cov.error) coverage = '<div class="cd-empty">Couldn\'t load wardrive data for this repeater.</div>';
    else if (!cov.cells.length) coverage = '<div class="cd-empty">No wardrive ping has reached this repeater yet.</div>';
    else {
        const certainCells = cov.cells.filter(c => c.certain);
        const guesses = cov.cells.length - certainCells.length;
        const cells = visibleCoverageCells(cov);
        const guessSwitch = guesses ? `
            <label class="cd-switch"><input type="checkbox" ${showGuesses ? 'checked' : ''} onchange="toggleGuesses(this.checked)">
                Show ${guesses.toLocaleString()} guessed square${guesses > 1 ? 's' : ''}</label>
            <div class="cd-note">Guessed squares only recorded a short ID that other repeaters share; this is the nearest repeater with it, so they may really belong to another one.${showGuesses ? ' Shown faint and dotted, and left out of max range.' : ''}</div>` : '';
        if (!cells.length) {
            coverage = `<div class="cd-empty">No square is certain to have reached this repeater.</div>${guessSwitch}`;
        } else {
            const best = (key) => { const v = cells.map(c => c[key]).filter(v => v != null && v > -999); return v.length ? Math.max(...v) : null; };
            const bestSnr = best('snr'), bestRssi = best('rssi');
            const rangeCells = certainCells.length ? certainCells : cells;
            const maxKm = Math.max(...rangeCells.map(c => c.km));
            const last = cells.reduce((a, c) => ((Date.parse(c.t) || 0) > (Date.parse(a) || 0) ? c.t : a), null);
            coverage = `
            <div class="cd-tiles">
                ${tile(cells.length.toLocaleString(), 'Squares')}
                ${tile(maxKm.toFixed(1) + ' km', 'Max range', '#2979ff')}
                ${tile(escapeHtml(timeAgo(last)), 'Last heard')}
                ${tile(bestSnr == null ? '–' : bestSnr + ' dB', 'Best SNR', bestSnr == null ? null : signalColor({ snr: bestSnr }))}
                ${tile(bestRssi == null ? '–' : bestRssi + ' dBm', 'Best RSSI', bestRssi == null ? null : signalColor({ rssi: bestRssi }))}
                ${tile(guesses ? (showGuesses ? `${guesses.toLocaleString()} shown` : `${guesses.toLocaleString()} hidden`) : 'none', 'Guesses')}
            </div>
            ${signalDistancePlot(cells)}
            <div class="cd-note">Lines go to every square where a wardrive ping reached it.${cov.truncated ? ' Only the first 5,000 squares are shown.' : ''}</div>
            ${guessSwitch}`;
        }
    }

    const scope = scopeSource && r.p ? `${scopeSource}/#/nodes/${encodeURIComponent(r.p)}` : null;
    document.getElementById('cd-cell').textContent = r.r === 'room' ? 'room server' : 'repeater';
    document.getElementById('cd-body').innerHTML = `
        <div class="rd-info">${info}</div>
        <div class="cd-section">Wardrive coverage</div>
        ${coverage}
        ${scope ? `<a class="rd-link" href="${escapeHtml(scope)}" target="_blank" rel="noopener">Open in CoreScope ↗</a>` : ''}
        <div class="cd-foot">Location and status from CoreScope</div>`;
}

// Tapping empty map closes the panel (squares stop their own clicks), except while measuring.
map.on('click', () => { if (!measureActive) closeCellDetails(); });

// ---------------------
// Repeater link lines
// ---------------------
function rssiToLinkColor(rssi) {
    if (rssi == null || rssi <= -999) return '#aaaaaa';
    if (rssi >= -70)  return '#00e676';
    if (rssi >= -85)  return '#ffff00';
    if (rssi >= -100) return '#ffaa00';
    return '#ff4444';
}

// Build a nodeId → best-position index from precision-7 data
function buildRepeaterPositionIndex() {
    if (!cachedCoverage) return {};
    const index = {};
    Object.entries(cachedCoverage).forEach(([hash, cell]) => {
        if (!cell.repeaters || typeof cell.repeaters !== 'object') return;
        const center = Geohash.center(hash);
        Object.entries(cell.repeaters).forEach(([nodeId, rep]) => {
            const existing = index[nodeId];
            const rssi = rep.rssi ?? -999;
            if (!existing || rssi > (existing.rssi ?? -999)) {
                index[nodeId] = { lat: center.lat, lon: center.lon, name: rep.name, rssi: rep.rssi };
            }
        });
    });
    return index;
}

function clearRepeaterLinks() {
    linkLayer.clearLayers();
    activeLinksHash = null;
}

function showRepeaterLinks(hash, cell) {
    // Toggle off when clicking the same cell again
    if (activeLinksHash === hash) {
        clearRepeaterLinks();
        return;
    }
    clearRepeaterLinks();

    if (!cell.repeaters || !Object.keys(cell.repeaters).length) return;
    if (scopeRepeaterIndex) { drawScopeLinks(hash, cell, false); return; }

    const posIndex = buildRepeaterPositionIndex();
    const cellCenter = Geohash.center(hash);
    const from = [cellCenter.lat, cellCenter.lon];

    Object.entries(cell.repeaters).forEach(([nodeId, rep]) => {
        const pos = posIndex[nodeId];
        if (!pos) return;

        const color = rssiToLinkColor(rep.rssi);
        const to = [pos.lat, pos.lon];

        // Not clickable: the lines start on the square, and must not catch its click.
        linkLayer.addLayer(L.polyline([from, to], {
            renderer: focusRenderer,
            color,
            weight: 2,
            opacity: 0.85,
            dashArray: '6, 4',
            interactive: false,
        }));

        // Dot at the repeater end
        linkLayer.addLayer(L.circleMarker(to, {
            renderer: focusRenderer,
            radius: 5,
            color,
            fillColor: color,
            fillOpacity: 0.9,
            weight: 1,
            interactive: false,
        }));
    });

    activeLinksHash = hash;
}

// ---------------------
// Time-lapse
// ---------------------
function toggleTimelapse() {
    timelapseActive = !timelapseActive;
    const control = document.getElementById('timelapse-control');
    const btn = document.getElementById('timelapse-toggle-btn');

    if (timelapseActive) {
        control.classList.add('show');
        btn.textContent = '⏹ Stop Time-lapse';
        initTimelapse();
    } else {
        control.classList.remove('show');
        btn.textContent = '⏱ Time-lapse';
        stopTimelapseAnimation();
        timelapseDate = null;
        scheduleRender();
    }
}

function initTimelapse() {
    if (!cachedCoverage) return;

    // Find date range from coverage data
    let minTime = Infinity, maxTime = 0;
    Object.values(cachedCoverage).forEach(cell => {
        const t = new Date(cell.lastUpdate).getTime();
        if (t < minTime) minTime = t;
        if (t > maxTime) maxTime = t;
    });

    timelapseMinDate = new Date(minTime);
    timelapseMaxDate = new Date(maxTime);

    const slider = document.getElementById('timelapse-slider');
    slider.min = 0;
    slider.max = 100;
    slider.value = 100;

    timelapseDate = timelapseMaxDate;
    updateTimelapseDisplay();
    scheduleRender();
}

function onTimelapseSliderChange() {
    const slider = document.getElementById('timelapse-slider');
    const pct = parseInt(slider.value) / 100;

    const minT = timelapseMinDate.getTime();
    const maxT = timelapseMaxDate.getTime();
    timelapseDate = new Date(minT + (maxT - minT) * pct);

    updateTimelapseDisplay();
    scheduleRender();
}

function updateTimelapseDisplay() {
    const dateEl = document.getElementById('timelapse-date');
    if (timelapseDate) {
        dateEl.textContent = timelapseDate.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    }
}

function playTimelapse() {
    if (timelapseInterval) {
        stopTimelapseAnimation();
        return;
    }

    const slider = document.getElementById('timelapse-slider');
    const playBtn = document.getElementById('timelapse-play-btn');
    playBtn.textContent = '⏸ Pause';
    playBtn.classList.add('active');

    // Start from beginning if at end
    if (parseInt(slider.value) >= 100) slider.value = 0;

    timelapseInterval = setInterval(() => {
        let val = parseInt(slider.value) + 1;
        if (val > 100) {
            stopTimelapseAnimation();
            return;
        }
        slider.value = val;
        onTimelapseSliderChange();
    }, 200);
}

function stopTimelapseAnimation() {
    if (timelapseInterval) {
        clearInterval(timelapseInterval);
        timelapseInterval = null;
    }
    const playBtn = document.getElementById('timelapse-play-btn');
    if (playBtn) {
        playBtn.textContent = '▶ Play';
        playBtn.classList.remove('active');
    }
}

function resetTimelapse() {
    stopTimelapseAnimation();
    const slider = document.getElementById('timelapse-slider');
    slider.value = 100;
    timelapseDate = timelapseMaxDate;
    updateTimelapseDisplay();
    scheduleRender();
}

// ---------------------
// Shard-aware data loading
// ---------------------

const GEOHASH_BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';
const SUBSHARD_ZOOM  = 13; // zoom >= this requests 4-char sub-prefixes

// Return the visible geohash prefixes for the current viewport and zoom.
// At high zoom returns 4-char sub-prefixes; at low zoom returns 3-char.
function getVisiblePrefixes() {
    const bounds = map.getBounds();
    const zoom   = map.getZoom();
    const visible = [];

    Object.keys(shardIndex).forEach(prefix3 => {
        try {
            const b3 = Geohash.bounds(prefix3);
            const bounds3 = L.latLngBounds([b3.sw.lat, b3.sw.lon], [b3.ne.lat, b3.ne.lon]);
            if (!bounds.intersects(bounds3)) return;
        } catch(e) { /* include this shard */ }

        if (zoom >= SUBSHARD_ZOOM) {
            // Enumerate all 32 4-char sub-prefixes and keep the visible ones
            for (const ch of GEOHASH_BASE32) {
                const prefix4 = prefix3 + ch;
                try {
                    const b4 = Geohash.bounds(prefix4);
                    const bounds4 = L.latLngBounds([b4.sw.lat, b4.sw.lon], [b4.ne.lat, b4.ne.lon]);
                    if (bounds.intersects(bounds4)) visible.push(prefix4);
                } catch(e) {
                    visible.push(prefix4);
                }
            }
        } else {
            visible.push(prefix3);
        }
    });

    return visible;
}

// Fetch specific shard prefixes from the API.
// Pass full=true when repeater data is needed (overlay or filter active).
async function loadShardData(prefixList, full = false) {
    if (prefixList.length === 0) return;
    if (!cachedCoverage) cachedCoverage = {};

    const slim = full ? '' : '&slim=1';
    try {
        const resp = await fetch(`/api/samples?prefixes=${prefixList.join(',')}${slim}`);
        if (!resp.ok) {
            console.error('Failed to load shards:', resp.status);
            return;
        }

        const data = await resp.json();
        if (!data.coverage) return;

        // Merge into cached coverage; preserve existing repeater data when
        // the new response is slim (avoids losing repeaters on refresh).
        Object.entries(data.coverage).forEach(([hash, cell]) => {
            if (!full && cachedCoverage[hash]?.repeaters) {
                cachedCoverage[hash] = { ...cell, repeaters: cachedCoverage[hash].repeaters };
            } else {
                cachedCoverage[hash] = cell;
            }
        });

        // Mark these prefixes as fetched. For 4-char sub-prefixes use the
        // parent 3-char shard version so staleness detection still works.
        prefixList.forEach(p => {
            const parentKey = p.length === 4 ? p.slice(0, 3) : p;
            if (shardIndex[parentKey]) {
                cachedShardVersions[p] = shardIndex[parentKey].version;
            }
        });
    } catch(e) {
        console.error('Error loading shard data:', e);
    }
}

// Load visible shards that are new or have changed.
// Passes full=true when repeater overlay or filter is active.
async function loadVisibleShards() {
    const needsFull = showRepeaters || hiddenRepeaters.size > 0;
    const visible = getVisiblePrefixes();
    const toFetch = visible.filter(p => {
        const parentKey = p.length === 4 ? p.slice(0, 3) : p;
        const remote = shardIndex[parentKey];
        const cached = cachedShardVersions[p];
        return remote && (cached === undefined || cached !== remote.version);
    });

    if (toFetch.length === 0) return false;

    await loadShardData(toFetch, needsFull);
    return true;
}

// Update stats from cached coverage data
function updateStatsFromCoverage() {
    if (!cachedCoverage) return;

    const uniqueNodes = new Set();
    let totalSamples = 0;

    Object.values(cachedCoverage).forEach(cell => {
        if (cell.repeaters && typeof cell.repeaters === 'object') {
            Object.keys(cell.repeaters).forEach(nodeId => uniqueNodes.add(nodeId.substring(0, 2)));
        }
        totalSamples += cell.samples || 0;
    });

    document.getElementById('total-samples').textContent = totalSamples.toLocaleString();
    document.getElementById('unique-nodes').textContent = uniqueNodes.size;
    document.getElementById('last-update').textContent = new Date().toLocaleString();
}

// Update node count from loaded data
function updateNodeCount() {
    const uniqueNodes = new Set();
    Object.values(cachedCoverage).forEach(cell => {
        if (cell.repeaters && typeof cell.repeaters === 'object') {
            Object.keys(cell.repeaters).forEach(nodeId => uniqueNodes.add(nodeId.substring(0, 2)));
        }
    });
    document.getElementById('unique-nodes').textContent = uniqueNodes.size;
}

// Handle viewport changes — load new shards as user pans/zooms
async function onViewportChange() {
    scheduleRender();

    if (Object.keys(shardIndex).length > 0 && !shardLoadPending) {
        shardLoadPending = true;
        try {
            const loaded = await loadVisibleShards();
            if (loaded) {
                updateNodeCount();
                if (repeaterFilterOpen) renderRepeaterList();
                scheduleRender();
            }
        } finally {
            shardLoadPending = false;
        }
    }
}

// ---------------------
// Data loading with ETag caching (shard-aware)
// ---------------------
async function loadData() {
    try {
        const headers = {};
        if (currentETag) {
            headers['If-None-Match'] = currentETag;
        }

        const response = await fetch('/api/samples', { headers });

        // 304 Not Modified — data hasn't changed
        if (response.status === 304) {
            return;
        }

        // Save ETag for next request
        const etag = response.headers.get('ETag');
        if (etag) currentETag = etag;

        const data = await response.json();
        document.getElementById('loading').style.display = 'none';

        // --- Legacy format (pre-migration) ---
        if (data.coverage) {
            cachedCoverage = data.coverage;
            updateStatsFromCoverage();
            if (timelapseActive) initTimelapse();
            scheduleRender();
            return;
        }

        // --- Sharded format ---
        if (data.shards) {
            shardIndex = data.shards;

            // Show stats from index metadata immediately
            document.getElementById('total-samples').textContent = (data.totalSamples || 0).toLocaleString();
            document.getElementById('last-update').textContent = new Date().toLocaleString();

            // Load visible shards
            await loadVisibleShards();

            // Update node count from actual loaded data
            updateNodeCount();
            if (repeaterFilterOpen) renderRepeaterList();

            if (timelapseActive) initTimelapse();
            scheduleRender();
            return;
        }

        console.log('No coverage data found');

    } catch (error) {
        console.error('Error loading data:', error);
        document.getElementById('loading').textContent = 'Error loading data. Check console.';
    }
}

// ---------------------
// Resolution change handler
// ---------------------
function changeResolution() {
    coveragePrecision = parseInt(document.getElementById('resolution-selector').value);
    scheduleRender();
}

// ---------------------
// Map event handlers for viewport rendering
// ---------------------
map.on('moveend', onViewportChange);
map.on('zoomend', onViewportChange);

// Hover over cells to show repeater link lines
map.on('mousemove', (e) => {
    if (detailsHash || detailsRepeater) return;  // the open panel's lines stay until it closes
    const latlng = e.latlng;
    for (const [hash, rect] of Object.entries(visibleRectangles)) {
        if (rect.getBounds().contains(latlng)) {
            if (hoveredHash !== hash) {
                hoveredHash = hash;
                showRepeaterLinks(hash, visibleCells[hash]);
            }
            return;
        }
    }
    if (hoveredHash !== null) {
        hoveredHash = null;
        clearRepeaterLinks();
    }
});
map.on('mouseout', () => {
    if (detailsHash || detailsRepeater) return;
    hoveredHash = null;
    clearRepeaterLinks();
});

// ---------------------
// Toggle functions
// ---------------------
function toggleSignalOnly() {
    showSignalOnly = document.getElementById('toggle-signal-only').checked;
    scheduleRender();
}

function toggleHideDeadZones() {
    hideDeadZones = document.getElementById('toggle-hide-dead-zones').checked;
    scheduleRender();
}

function toggleRepeaterFilterPanel() {
    repeaterFilterOpen = !repeaterFilterOpen;
    document.getElementById('repeater-filter-body').style.display = repeaterFilterOpen ? '' : 'none';
    document.getElementById('repeater-filter-arrow').textContent = repeaterFilterOpen ? '▼' : '▶';
    if (repeaterFilterOpen) renderRepeaterList();
}

function buildRepeaterCatalog() {
    if (!cachedCoverage) return {};
    const catalog = {};
    Object.values(cachedCoverage).forEach(cell => {
        if (!cell.repeaters || typeof cell.repeaters !== 'object') return;
        Object.entries(cell.repeaters).forEach(([nodeId, rep]) => {
            if (!catalog[nodeId]) {
                catalog[nodeId] = { name: rep.name || nodeId, cellCount: 0, lastSeen: rep.lastSeen || '' };
            } else {
                if ((rep.lastSeen || '') > catalog[nodeId].lastSeen) catalog[nodeId].lastSeen = rep.lastSeen;
            }
            catalog[nodeId].cellCount++;
        });
    });
    return catalog;
}

function renderRepeaterList() {
    const list = document.getElementById('repeater-list');
    const countEl = document.getElementById('repeater-filter-count');
    if (!list || !countEl) return;

    const catalog = buildRepeaterCatalog();
    const entries = Object.entries(catalog).sort((a, b) =>
        (a[1].name).localeCompare(b[1].name)
    );

    const total = entries.length;
    const active = entries.filter(([id]) => !hiddenRepeaters.has(id)).length;
    countEl.textContent = hiddenRepeaters.size > 0 ? `(${active}/${total})` : `(${total})`;

    list.innerHTML = entries.map(([nodeId, rep]) => {
        const checked = !hiddenRepeaters.has(nodeId) ? 'checked' : '';
        const safeName = rep.name.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
        const shortId = nodeId.substring(0, 8);
        return `<div class="toggle-item" style="margin-bottom:5px; align-items:flex-start;">
            <input type="checkbox" id="rep-${nodeId}" ${checked} onchange="toggleRepeater('${nodeId}', this.checked)" style="margin-top:2px; flex-shrink:0;">
            <label for="rep-${nodeId}" style="font-size:11px; line-height:1.4; cursor:pointer;">
                <span style="color:#fff; font-weight:500;">${safeName}</span><br>
                <span style="color:#555; font-family:monospace; font-size:10px;">${shortId}</span>
                <span style="color:#555; font-size:10px;"> · ${rep.cellCount} cells</span>
            </label>
        </div>`;
    }).join('');
}

function toggleRepeater(nodeId, visible) {
    if (visible) {
        hiddenRepeaters.delete(nodeId);
    } else {
        hiddenRepeaters.add(nodeId);
    }
    renderRepeaterList();
    scheduleRender();
}

function setAllRepeaters(visible) {
    const catalog = buildRepeaterCatalog();
    if (visible) {
        hiddenRepeaters.clear();
    } else {
        Object.keys(catalog).forEach(id => hiddenRepeaters.add(id));
    }
    renderRepeaterList();
    scheduleRender();
}

function toggleCoverage() {
    if (document.getElementById('toggle-coverage').checked) {
        map.addLayer(coverageLayer);
    } else {
        map.removeLayer(coverageLayer);
    }
}

// ---------------------
// Measure tool
// ---------------------
function calculateDistance(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon/2) * Math.sin(dLon/2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    return R * c;
}

function convertDistance(distanceKm) {
    switch(measureUnit) {
        case 'mi': return distanceKm * 0.621371;
        case 'm': return distanceKm * 1000;
        case 'ft': return distanceKm * 3280.84;
        default: return distanceKm;
    }
}

function formatDistance(distanceKm) {
    const converted = convertDistance(distanceKm);
    const formatted = (measureUnit === 'm' || measureUnit === 'ft')
        ? Math.round(converted).toLocaleString()
        : converted.toFixed(2);
    return `${formatted} ${measureUnit}`;
}

function updateMeasureDisplay() {
    if (measurePoints.length === 2) {
        const distance = calculateDistance(
            measurePoints[0].lat, measurePoints[0].lng,
            measurePoints[1].lat, measurePoints[1].lng
        );
        document.getElementById('measure-distance').textContent = formatDistance(distance);
        document.getElementById('measure-info').classList.add('show');
    } else {
        document.getElementById('measure-info').classList.remove('show');
    }
}

function toggleMeasure() {
    measureActive = !measureActive;
    const btn = document.getElementById('measure-btn');

    if (measureActive) {
        btn.classList.add('active');
        btn.textContent = '✕ Cancel Measure';
        map.getContainer().style.cursor = 'crosshair';
    } else {
        btn.classList.remove('active');
        btn.textContent = '📏 Measure Distance';
        map.getContainer().style.cursor = '';
        clearMeasure();
    }
}

function clearMeasure() {
    measurePoints = [];
    measureMarkers.forEach(marker => measureLayer.removeLayer(marker));
    measureMarkers = [];
    if (measureLine) {
        measureLayer.removeLayer(measureLine);
        measureLine = null;
    }
    updateMeasureDisplay();
}

function setUnit(unit) {
    measureUnit = unit;
    document.querySelectorAll('.unit-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.unit === unit);
    });
    updateMeasureDisplay();
}

map.on('click', function(e) {
    if (!measureActive) {
        clearRepeaterLinks();
        return;
    }

    if (measurePoints.length < 2) {
        measurePoints.push(e.latlng);

        // Drawn on the click-through layer, so squares stay clickable afterwards.
        const marker = L.circleMarker(e.latlng, {
            renderer: focusRenderer, interactive: false,
            radius: 6, fillColor: '#00e676', color: '#fff',
            weight: 2, opacity: 1, fillOpacity: 1
        });

        const label = measurePoints.length === 1 ? 'Point A' : 'Point B';
        marker.bindPopup(label).openPopup();
        measureMarkers.push(marker);
        measureLayer.addLayer(marker);

        if (measurePoints.length === 2) {
            measureLine = L.polyline(measurePoints, {
                renderer: focusRenderer, interactive: false,
                color: '#00e676', weight: 3, opacity: 0.8, dashArray: '10, 5'
            });
            measureLayer.addLayer(measureLine);
            updateMeasureDisplay();
        }
    }
});

// ---------------------
// Modal functions
// ---------------------
let __scrollLockY = 0;

function lockPageScroll() {
    __scrollLockY = window.scrollY || window.pageYOffset || 0;
    document.body.style.position = 'fixed';
    document.body.style.top = `-${__scrollLockY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';
    document.body.classList.add('modal-open');
}

function unlockPageScroll() {
    document.body.style.position = '';
    document.body.style.top = '';
    document.body.style.left = '';
    document.body.style.right = '';
    document.body.style.width = '';
    document.body.classList.remove('modal-open');
    window.scrollTo(0, __scrollLockY);
}

function closeModal(event) {
    if (!event || event.target.id === 'signal-modal') {
        document.getElementById('signal-modal').classList.remove('show');
        unlockPageScroll();
        try {
            map.dragging.enable();
            map.touchZoom.enable();
            map.doubleClickZoom.enable();
            map.boxZoom.enable();
            map.keyboard.enable();
        } catch(e) {}
    }
}

function lockMapAndScroll() {
    try {
        map.closePopup();
        map.dragging.disable();
        map.touchZoom.disable();
        map.doubleClickZoom.disable();
        map.boxZoom.disable();
        map.keyboard.disable();
    } catch(e) {}
    lockPageScroll();
    document.body.classList.add('modal-open');
}

function showRepeaterInfo(name, rssi, snr, lastSeen, nodeId) {
    lockMapAndScroll();

    document.getElementById('modal-title').textContent = `Repeater: ${name}`;
    name = escapeHtml(name);
    nodeId = nodeId ? escapeHtml(nodeId) : nodeId;

    const rssiText = rssi !== null && rssi !== 'null' ? `${rssi} dBm` : 'N/A';
    const snrText = snr !== null && snr !== 'null' ? `${snr} dB` : 'N/A';
    const lastSeenDate = new Date(lastSeen).toLocaleString();

    document.getElementById('modal-body').innerHTML = `
        <div style="padding: 15px;">
            <div style="margin-bottom: 12px;">
                <div style="font-weight: 600; margin-bottom: 8px; font-size: 14px;">Last Signal Reading</div>
            </div>
            <div style="background: rgba(0, 230, 118, 0.15); padding: 12px; border-radius: 4px; margin-bottom: 12px;">
                <div style="margin: 8px 0;">
                    <span style="color: #aaa;">Repeater Name:</span>
                    <strong style="font-size: 15px; color: #00e676; margin-left: 8px;">${name}</strong>
                </div>
                ${nodeId ? `<div style="margin: 8px 0;">
                    <span style="color: #aaa;">Node ID:</span>
                    <strong style="font-size: 13px; color: #fff; margin-left: 8px; font-family: monospace;">${nodeId}</strong>
                </div>` : ''}
                <div style="margin: 8px 0;">
                    <span style="color: #aaa;">RSSI:</span>
                    <strong style="font-size: 15px; color: #00e676; margin-left: 8px;">${rssiText}</strong>
                </div>
                <div style="margin: 8px 0;">
                    <span style="color: #aaa;">SNR:</span>
                    <strong style="font-size: 15px; color: #00e676; margin-left: 8px;">${snrText}</strong>
                </div>
                <div style="margin: 8px 0;">
                    <span style="color: #aaa;">Last Heard:</span>
                    <strong style="font-size: 13px; color: #fff; margin-left: 8px;">${lastSeenDate}</strong>
                </div>
            </div>
            <div style="font-size: 11px; color: #888; text-align: center;">
                This is the most recent reading from this repeater in this coverage area.
            </div>
        </div>
    `;

    document.getElementById('signal-modal').classList.add('show');
}

// ---------------------
// Modal touch guards (iOS Safari)
// ---------------------
(function initModalTouchGuards(){
    const overlay = document.getElementById('signal-modal');
    const content = overlay?.querySelector('.modal-content');
    if (!overlay) return;
    overlay.addEventListener('touchmove', (e) => {
        if (!content || !content.contains(e.target)) e.preventDefault();
    }, { passive: false });
    overlay.addEventListener('touchstart', () => {}, { passive: true });
    content?.addEventListener('touchmove', (e) => {
        e.stopPropagation();
    }, { passive: false });
})();

// ---------------------
// Contributor session
// ---------------------
let contributorToken = null; // JWT for portal API calls
let contributorKey = null;   // submission key for /api/contributions/:key

async function initContributorSession() {
    // Use the same sessionStorage keys as admin.html so sessions are shared
    const token = sessionStorage.getItem('token');
    const username = sessionStorage.getItem('username');
    const role = sessionStorage.getItem('role');
    if (!token || !username) return;

    // Show portal link for any logged-in user
    document.getElementById('portal-btn').style.display = '';

    if (role !== 'contributor') return;

    contributorToken = token;

    // Try cached key first, otherwise fetch from API
    const cachedKey = sessionStorage.getItem('mapContributorKey');
    if (cachedKey) {
        contributorKey = cachedKey;
        showContributorSignedIn(username);
        return;
    }

    try {
        const res = await fetch('/api/me/token', {
            headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) { sessionStorage.clear(); return; }
        const data = await res.json();
        if (data.key) {
            contributorKey = data.key;
            sessionStorage.setItem('mapContributorKey', data.key);
            showContributorSignedIn(username);
        }
    } catch { /* network error — silent */ }
}

function showContributorSignedIn(username) {
    document.getElementById('mydata-signedout').style.display = 'none';
    document.getElementById('mydata-signedin').style.display = '';
    document.getElementById('mydata-username').textContent = username;
    document.getElementById('portal-btn').style.display = '';
}

function showContributorSignedOut() {
    document.getElementById('mydata-signedout').style.display = '';
    document.getElementById('mydata-signedin').style.display = 'none';
    const cb = document.getElementById('toggle-mydata');
    if (cb) cb.checked = false;
}

function openContributorLogin() {
    const modal = document.getElementById('contributor-login-modal');
    modal.style.display = 'flex';
    document.getElementById('cl-username').value = '';
    document.getElementById('cl-password').value = '';
    document.getElementById('cl-error').style.display = 'none';
    setTimeout(() => document.getElementById('cl-username').focus(), 50);
}

function closeContributorLogin() {
    document.getElementById('contributor-login-modal').style.display = 'none';
}

async function submitContributorLogin() {
    const username = document.getElementById('cl-username').value.trim();
    const password = document.getElementById('cl-password').value;
    const errEl = document.getElementById('cl-error');
    const btn = document.getElementById('cl-btn');

    errEl.style.display = 'none';
    if (!username || !password) { errEl.textContent = 'Username and password required'; errEl.style.display = ''; return; }

    btn.disabled = true;
    btn.textContent = 'Signing in...';

    try {
        const loginRes = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password }),
        });
        const loginData = await loginRes.json();
        if (!loginRes.ok) {
            errEl.textContent = loginData.error || 'Invalid credentials';
            errEl.style.display = '';
            btn.disabled = false; btn.textContent = 'Sign In';
            return;
        }
        if (loginData.role !== 'contributor') {
            errEl.textContent = 'Only contributor accounts can sign in here.';
            errEl.style.display = '';
            btn.disabled = false; btn.textContent = 'Sign In';
            return;
        }

        // Fetch submission token
        const tokenRes = await fetch('/api/me/token', {
            headers: { Authorization: `Bearer ${loginData.token}` },
        });
        const tokenData = await tokenRes.json();
        if (!tokenRes.ok || !tokenData.key) {
            errEl.textContent = 'Could not load your token. Contact an admin.';
            errEl.style.display = '';
            btn.disabled = false; btn.textContent = 'Sign In';
            return;
        }

        // Store with shared keys so admin.html also picks up the session
        sessionStorage.setItem('token', loginData.token);
        sessionStorage.setItem('username', loginData.username);
        sessionStorage.setItem('role', loginData.role);
        sessionStorage.setItem('mapContributorKey', tokenData.key);

        closeContributorLogin();
        window.location.href = '/admin';
    } catch {
        errEl.textContent = 'Network error — try again';
        errEl.style.display = '';
        btn.disabled = false; btn.textContent = 'Sign In';
    }

    btn.disabled = false; btn.textContent = 'Sign In';
}

function contributorSignOut() {
    contributorToken = null;
    contributorKey = null;
    sessionStorage.removeItem('token');
    sessionStorage.removeItem('username');
    sessionStorage.removeItem('role');
    sessionStorage.removeItem('mapContributorKey');
    myDataFilterActive = false;
    myDataHashes = null;
    myDataPrefixSets = {};
    document.getElementById('portal-btn').style.display = 'none';
    showContributorSignedOut();
    renderVisibleCoverage();
}

// ---------------------
// My Data filter
// ---------------------
async function onMyDataToggle() {
    const checked = document.getElementById('toggle-mydata').checked;
    const activeLabel = document.getElementById('mydata-active-label');
    const errorEl = document.getElementById('mydata-error');

    errorEl.style.display = 'none';

    if (!checked) {
        myDataFilterActive = false;
        myDataHashes = null;
        myDataPrefixSets = {};
        activeLabel.style.display = 'none';
        renderVisibleCoverage();
        return;
    }

    // Use the session key directly
    if (!contributorKey) {
        document.getElementById('toggle-mydata').checked = false;
        return;
    }

    // If hashes already loaded, re-enable immediately
    if (myDataHashes) {
        myDataFilterActive = true;
        activeLabel.style.display = '';
        renderVisibleCoverage();
        return;
    }

    await loadMyContributions(contributorKey);
}

async function loadMyContributions(key) {
    const errorEl = document.getElementById('mydata-error');
    const activeLabel = document.getElementById('mydata-active-label');
    try {
        const res = await fetch(`/api/contributions/${encodeURIComponent(key)}`);
        const data = await res.json();
        if (!res.ok) {
            errorEl.textContent = data.error || 'Failed to load contributions';
            errorEl.style.display = '';
            document.getElementById('toggle-mydata').checked = false;
            return;
        }
        myDataHashes = new Set(data.geohashes);
        myDataPrefixSets = {};
        for (let p = 4; p <= 7; p++) {
            myDataPrefixSets[p] = new Set(data.geohashes.map(h => h.substring(0, p)));
        }
        myDataFilterActive = true;
        activeLabel.style.display = '';
        renderVisibleCoverage();
    } catch {
        errorEl.textContent = 'Network error — try again';
        errorEl.style.display = '';
        document.getElementById('toggle-mydata').checked = false;
    }
}

// ---------------------
// Repeater list type-ahead
// ---------------------
(function () {
    const section = document.getElementById('repeater-filter-section');
    if (section) {
        section.addEventListener('mouseenter', () => { repeaterPanelHovered = true; });
        section.addEventListener('mouseleave', () => { repeaterPanelHovered = false; });
    }

    document.addEventListener('keydown', (e) => {
        if (!repeaterFilterOpen || !repeaterPanelHovered) return;
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;

        repeaterTypeSearch += e.key.toLowerCase();

        clearTimeout(repeaterTypeTimer);
        repeaterTypeTimer = setTimeout(() => { repeaterTypeSearch = ''; }, 2000);

        const catalog = buildRepeaterCatalog();
        const match = Object.entries(catalog)
            .sort((a, b) => a[1].name.localeCompare(b[1].name))
            .find(([, rep]) => rep.name.toLowerCase().includes(repeaterTypeSearch));

        if (!match) return;
        const el = document.getElementById(`rep-${match[0]}`);
        if (!el) return;
        const item = el.closest('.toggle-item');
        if (!item) return;
        item.scrollIntoView({ block: 'nearest' });
        item.style.transition = 'background 0.15s';
        item.style.background = 'rgba(0,230,118,0.15)';
        clearTimeout(item._highlightTimer);
        item._highlightTimer = setTimeout(() => { item.style.background = ''; }, 1500);
    });
})();

// ---------------------
// Initialize
// ---------------------
initContributorSession();
loadData();
openRepeaterFromUrl();

// /?repeater=<public key> opens that repeater's focus view (CoreScope's repeater page links
// here, INWW-59). Matches the full key, or a prefix of at least 12 hex.
function openRepeaterFromUrl() {
    const want = String(new URLSearchParams(window.location.search).get('repeater') || '').toLowerCase();
    if (!/^[0-9a-f]{12,64}$/.test(want)) return;
    loadScopeRepeaters().then(() => {
        const r = (scopeRepeaterList || []).find(x => x.p === want || (x.p && x.p.startsWith(want)));
        if (!r) return;
        map.setView([r.la, r.lo], Math.max(map.getZoom(), 11), { animate: false });
        openRepeaterDetails(r);
    });
}

// Auto-refresh every 30 seconds
setInterval(loadData, 30000);

// Repeater markers are on unless this browser turned them off.
{
    const cb = document.getElementById('toggle-repeaters');
    if (cb) {
        cb.checked = localStorage.getItem('showRepeaters') !== '0';
        if (cb.checked) toggleRepeaterLayer();
    }
}

updateLegendColors();

// A short explanation under each map switch, shown while the switch is on.
function updateToggleNotes() {
    document.querySelectorAll('.toggle-note[data-note-for]').forEach(note => {
        const cb = document.getElementById(note.dataset.noteFor);
        note.hidden = !(cb && cb.checked);
    });
}
document.querySelectorAll('.layer-toggles input[type=checkbox]').forEach(cb => cb.addEventListener('change', updateToggleNotes));
updateToggleNotes();
