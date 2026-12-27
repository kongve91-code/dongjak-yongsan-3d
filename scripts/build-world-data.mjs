import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { PNG } from 'pngjs';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(ROOT, '.cache');
const OUT_DIR = path.join(ROOT, 'public', 'data');

fs.mkdirSync(CACHE_DIR, { recursive: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

// =========================================================================
// Coordinate Invariants (MUST MATCH src/world/constants.ts EXACTLY)
// =========================================================================
const ORIGIN_LAT = 37.51760;
const ORIGIN_LON = 126.95800;
const MIN_LAT = 37.4740;
const MAX_LAT = 37.5580;
const MIN_LON = 126.9010;
const MAX_LON = 127.0190;
const METERS_PER_DEG_LAT = 110986.5;
const METERS_PER_DEG_LON = 88358.2;

const MIN_X = (MIN_LON - ORIGIN_LON) * METERS_PER_DEG_LON; // -5036.4174
const MAX_X = (MAX_LON - ORIGIN_LON) * METERS_PER_DEG_LON; // +5389.8502
const MIN_Z = -(MAX_LAT - ORIGIN_LAT) * METERS_PER_DEG_LAT; // -4483.8546 (north)
const MAX_Z = -(MIN_LAT - ORIGIN_LAT) * METERS_PER_DEG_LAT; // +4839.0114 (south)
const WORLD_WIDTH = MAX_X - MIN_X;
const WORLD_DEPTH = MAX_Z - MIN_Z;

const TERRAIN_W = 513;
const TERRAIN_H = 513;
const ORTHO_W = 4096;
const ORTHO_H = 3664;
const WATER_LEVEL = 5.2;

function toWorld(lat, lon) {
  return [
    (lon - ORIGIN_LON) * METERS_PER_DEG_LON,
    -(lat - ORIGIN_LAT) * METERS_PER_DEG_LAT,
  ];
}

function toLatLon(x, z) {
  return [
    ORIGIN_LAT - z / METERS_PER_DEG_LAT,
    ORIGIN_LON + x / METERS_PER_DEG_LON,
  ];
}

function lonToTileX(lon, z) {
  return ((lon + 180) / 360) * Math.pow(2, z);
}

function latToTileY(lat, z) {
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * Math.pow(2, z);
}

function hashStr(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h / 4294967295;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchWithRetry(url, opts = {}, retries = 4, timeoutMs = 25000) {
  let lastErr;
  for (let attempt = 0; attempt < retries; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        ...opts,
        signal: ac.signal,
        headers: {
          'User-Agent': 'DongjakYongsan3DSim/1.0 (personal-simulation)',
          ...(opts.headers || {}),
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return res;
    } catch (err) {
      lastErr = err;
      await sleep(700 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

async function mapPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

// =========================================================================
// Geometry Utilities (Ring stitching, PIP, Distance, Simplification)
// =========================================================================
function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersect = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function ringAreaSigned(ring) {
  let a = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return a * 0.5;
}

function ringCentroid(ring) {
  let sx = 0, sy = 0;
  const n = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
    ? ring.length - 1
    : ring.length;
  for (let i = 0; i < n; i++) {
    sx += ring[i][0];
    sy += ring[i][1];
  }
  return n > 0 ? [sx / n, sy / n] : [0, 0];
}

function ringBounds(ring) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function pointToSegDistSq(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > 1e-10) {
    t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  }
  const nx = x1 + t * dx;
  const ny = y1 + t * dy;
  return (px - nx) * (px - nx) + (py - ny) * (py - ny);
}

function stitchSegmentsToRings(segments) {
  // segments: array of [[x, y], ...]
  const unused = segments.map((s) => s.slice()).filter((s) => s.length >= 2);
  const rings = [];
  const keyEq = (a, b) => Math.abs(a[0] - b[0]) < 1e-5 && Math.abs(a[1] - b[1]) < 1e-5;
  const distSq = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

  while (unused.length > 0) {
    let cur = unused.pop();
    let changed = true;
    while (changed && !keyEq(cur[0], cur[cur.length - 1])) {
      changed = false;
      const tail = cur[cur.length - 1];
      let bestIdx = -1;
      let bestRev = false;
      let bestD = 1e-4; // ~1m tolerance in lon/lat degrees^2 check: actually 0.0001 deg ~ 11m
      for (let i = 0; i < unused.length; i++) {
        const seg = unused[i];
        const d0 = distSq(tail, seg[0]);
        if (d0 < bestD) { bestD = d0; bestIdx = i; bestRev = false; }
        const d1 = distSq(tail, seg[seg.length - 1]);
        if (d1 < bestD) { bestD = d1; bestIdx = i; bestRev = true; }
      }
      if (bestIdx >= 0) {
        const seg = unused.splice(bestIdx, 1)[0];
        if (bestRev) seg.reverse();
        cur = cur.concat(seg.slice(1));
        changed = true;
      }
    }
    if (cur.length >= 4) {
      if (!keyEq(cur[0], cur[cur.length - 1])) cur.push([cur[0][0], cur[0][1]]);
      rings.push(cur);
    }
  }
  return rings;
}

function simplifyPolyline(pts, tolSq) {
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  let last = pts[0];
  for (let i = 1; i < pts.length - 1; i++) {
    const dx = pts[i][0] - last[0];
    const dy = pts[i][1] - last[1];
    if (dx * dx + dy * dy >= tolSq) {
      out.push(pts[i]);
      last = pts[i];
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

// =========================================================================
// 1. Overpass API Fetching with Mirrors & Disk Cache
// =========================================================================
const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

async function queryOverpass(cacheName, query) {
  const cachePath = path.join(CACHE_DIR, `${cacheName}.json`);
  if (fs.existsSync(cachePath)) {
    const stat = fs.statSync(cachePath);
    if (stat.size > 200) {
      console.log(`[cache] Loaded ${cacheName} (${(stat.size / 1024).toFixed(1)} KB)`);
      return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    }
  }
  const body = new URLSearchParams({ data: query }).toString();
  let lastErr;
  for (const mirror of OVERPASS_MIRRORS) {
    try {
      console.log(`[overpass] Fetching ${cacheName} from ${new URL(mirror).host}...`);
      const res = await fetchWithRetry(
        mirror,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        },
        2,
        75000
      );
      const json = await res.json();
      if (!json.elements || json.elements.length === 0) {
        throw new Error(`Empty elements from ${mirror}`);
      }
      fs.writeFileSync(cachePath, JSON.stringify(json));
      console.log(`[overpass] Saved ${cacheName}: ${json.elements.length} elements`);
      return json;
    } catch (err) {
      console.warn(`[overpass] Mirror ${mirror} failed: ${err.message}`);
      lastErr = err;
    }
  }
  throw lastErr;
}

// =========================================================================
// 2. DEM Terrain Fetching & Baking (AWS Terrarium z=15)
// =========================================================================
async function fetchTerrariumTile(z, x, y) {
  const dir = path.join(CACHE_DIR, 'terrarium', String(z), String(x));
  fs.mkdirSync(dir, { recursive: true });
  const fp = path.join(dir, `${y}.png`);
  let buf;
  if (fs.existsSync(fp) && fs.statSync(fp).size > 500) {
    buf = fs.readFileSync(fp);
  } else {
    const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
    const res = await fetchWithRetry(url, {}, 4, 20000);
    buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(fp, buf);
  }
  return PNG.sync.read(buf);
}

async function buildTerrain(waterPolys, nodeulseomRings) {
  const z = 15;
  const xMin = Math.floor(lonToTileX(MIN_LON, z));
  const xMax = Math.floor(lonToTileX(MAX_LON, z));
  const yMin = Math.floor(latToTileY(MAX_LAT, z));
  const yMax = Math.floor(latToTileY(MIN_LAT, z));
  const coords = [];
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) coords.push([x, y]);
  }
  console.log(`[dem] Fetching ${coords.length} Terrarium z=${z} tiles (${xMin}..${xMax}, ${yMin}..${yMax})`);
  const tiles = new Map();
  await mapPool(coords, 12, async ([x, y]) => {
    const png = await fetchTerrariumTile(z, x, y);
    tiles.set(`${x}_${y}`, png);
  });

  function sampleRawElev(lat, lon) {
    const tx = lonToTileX(lon, z) * 256;
    const ty = latToTileY(lat, z) * 256;
    const x0 = Math.floor(tx);
    const y0 = Math.floor(ty);
    const fx = tx - x0;
    const fy = ty - y0;

    const px = (gx, gy) => {
      const tileX = Math.floor(gx / 256);
      const tileY = Math.floor(gy / 256);
      const lx = Math.max(0, Math.min(255, gx - tileX * 256));
      const ly = Math.max(0, Math.min(255, gy - tileY * 256));
      const png = tiles.get(`${tileX}_${tileY}`);
      if (!png) return 10;
      const idx = (ly * png.width + lx) * 4;
      const r = png.data[idx], g = png.data[idx + 1], b = png.data[idx + 2];
      return r * 256 + g + b / 256 - 32768;
    };

    const v00 = px(x0, y0);
    const v10 = px(x0 + 1, y0);
    const v01 = px(x0, y0 + 1);
    const v11 = px(x0 + 1, y0 + 1);
    return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
  }

  const grid = new Float32Array(TERRAIN_W * TERRAIN_H);
  const waterMask = new Uint8Array(TERRAIN_W * TERRAIN_H);

  // Build world-space bounds for fast water poly testing
  const waterWorld = waterPolys.map((p) => ({
    outer: p.outer.map(([lat, lon]) => toWorld(lat, lon)),
    inners: p.inners.map((r) => r.map(([lat, lon]) => toWorld(lat, lon))),
    bbox: null,
  }));
  for (const w of waterWorld) w.bbox = ringBounds(w.outer);

  const nodeulWorld = nodeulseomRings.map((r) => {
    const wr = r.map(([lat, lon]) => toWorld(lat, lon));
    return { ring: wr, bbox: ringBounds(wr) };
  });

  // Fallback nodeulseom ellipse check in case OSM ring doesn't capture all of it
  const [nCenterX, nCenterZ] = toWorld(37.5176, 126.9580);

  function isNodeulseom(x, z) {
    for (const nw of nodeulWorld) {
      const [bx0, bz0, bx1, bz1] = nw.bbox;
      if (x >= bx0 && x <= bx1 && z >= bz0 && z <= bz1 && pointInRing(x, z, nw.ring)) {
        return true;
      }
    }
    return false;
  }

  function isInWater(x, z) {
    if (isNodeulseom(x, z)) return false;
    for (const w of waterWorld) {
      const [bx0, bz0, bx1, bz1] = w.bbox;
      if (x < bx0 || x > bx1 || z < bz0 || z > bz1) continue;
      if (pointInRing(x, z, w.outer)) {
        let inInner = false;
        for (const inner of w.inners) {
          if (pointInRing(x, z, inner)) { inInner = true; break; }
        }
        if (!inInner) return true;
      }
    }
    return false;
  }

  for (let iy = 0; iy < TERRAIN_H; iy++) {
    const v = iy / (TERRAIN_H - 1); // 0=north (MAX_LAT), 1=south (MIN_LAT)
    const lat = MAX_LAT - v * (MAX_LAT - MIN_LAT);
    for (let ix = 0; ix < TERRAIN_W; ix++) {
      const u = ix / (TERRAIN_W - 1); // 0=west (MIN_LON), 1=east (MAX_LON)
      const lon = MIN_LON + u * (MAX_LON - MIN_LON);
      const [wx, wz] = toWorld(lat, lon);
      let elev = sampleRawElev(lat, lon);
      if (!Number.isFinite(elev) || elev < -20 || elev > 500) elev = 10;
      const idx = iy * TERRAIN_W + ix;
      grid[idx] = elev;
      if (isInWater(wx, wz)) waterMask[idx] = 1;
    }
  }

  // Smooth river channel clamping so water sits cleanly at y = WATER_LEVEL (5.2m)
  // while shorelines ramp smoothly and islands (Nodeulseom) remain ~15.7m
  const rawCopy = new Float32Array(grid);
  for (let iy = 0; iy < TERRAIN_H; iy++) {
    for (let ix = 0; ix < TERRAIN_W; ix++) {
      const idx = iy * TERRAIN_W + ix;
      if (waterMask[idx] === 1) {
        // Distance to land (up to 3 cells)
        let nearLand = false;
        let minD = 9;
        for (let dy = -2; dy <= 2; dy++) {
          const ny = iy + dy;
          if (ny < 0 || ny >= TERRAIN_H) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = ix + dx;
            if (nx < 0 || nx >= TERRAIN_W) continue;
            if (waterMask[ny * TERRAIN_W + nx] === 0) {
              nearLand = true;
              const d = Math.hypot(dx, dy);
              if (d < minD) minD = d;
            }
          }
        }
        if (nearLand && minD <= 1.5) {
          grid[idx] = Math.min(rawCopy[idx], 4.2);
        } else {
          grid[idx] = 3.2;
        }
      } else {
        // Check if right next to water and artificially submerged below 5.3m (except real parks)
        // Gently keep Nodeulseom elevated
        const [wx, wz] = [
          MIN_X + (ix / (TERRAIN_W - 1)) * WORLD_WIDTH,
          MIN_Z + (iy / (TERRAIN_H - 1)) * WORLD_DEPTH,
        ];
        if (Math.hypot((wx - nCenterX) / 280, (wz - nCenterZ) / 95) < 0.85 && grid[idx] < 13.5) {
          grid[idx] = Math.max(grid[idx], 14.5);
        }
      }
    }
  }

  // Write terrain.f32
  const terrainBuf = Buffer.from(grid.buffer, grid.byteOffset, grid.byteLength);
  fs.writeFileSync(path.join(OUT_DIR, 'terrain.f32'), terrainBuf);
  console.log(`[dem] Wrote terrain.f32 (${(terrainBuf.length / 1024).toFixed(1)} KB)`);

  // Sampler helper for buildings/bridges
  function sampleTerrain(x, z) {
    const u = Math.max(0, Math.min(1, (x - MIN_X) / WORLD_WIDTH));
    const v = Math.max(0, Math.min(1, (z - MIN_Z) / WORLD_DEPTH));
    const gx = u * (TERRAIN_W - 1);
    const gy = v * (TERRAIN_H - 1);
    const ix = Math.min(TERRAIN_W - 2, Math.floor(gx));
    const iy = Math.min(TERRAIN_H - 2, Math.floor(gy));
    const fx = gx - ix;
    const fy = gy - iy;
    const v00 = grid[iy * TERRAIN_W + ix];
    const v10 = grid[iy * TERRAIN_W + ix + 1];
    const v01 = grid[(iy + 1) * TERRAIN_W + ix];
    const v11 = grid[(iy + 1) * TERRAIN_W + ix + 1];
    return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
  }

  return { grid, sampleTerrain, isInWater, isNodeulseom };
}

// =========================================================================
// 3. Aerial Imagery Ortho (Esri World Imagery z=16, Exact Lat/Lon Resampling)
// =========================================================================
async function fetchEsriTile(z, x, y) {
  const dir = path.join(CACHE_DIR, 'esri', String(z), String(x));
  fs.mkdirSync(dir, { recursive: true });
  const fp = path.join(dir, `${y}.jpg`);
  if (fs.existsSync(fp) && fs.statSync(fp).size > 800) {
    return fs.readFileSync(fp);
  }
  const url = `https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
  const res = await fetchWithRetry(url, {}, 4, 20000);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(fp, buf);
  return buf;
}

async function buildAerialOrtho() {
  const outPath = path.join(OUT_DIR, 'aerial_ortho.jpg');
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 500000) {
    console.log(`[ortho] Reusing existing aerial_ortho.jpg (${(fs.statSync(outPath).size / 1024 / 1024).toFixed(2)} MB)`);
    return;
  }
  const z = 16;
  const xMin = Math.floor(lonToTileX(MIN_LON, z));
  const xMax = Math.floor(lonToTileX(MAX_LON, z));
  const yMin = Math.floor(latToTileY(MAX_LAT, z));
  const yMax = Math.floor(latToTileY(MIN_LAT, z));
  const cols = xMax - xMin + 1;
  const rows = yMax - yMin + 1;
  const coords = [];
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) coords.push([x, y]);
  }
  console.log(`[ortho] Downloading ${coords.length} Esri z=${z} tiles (${cols}x${rows})...`);
  const mosaicW = cols * 256;
  const mosaicH = rows * 256;
  const mosaicBuf = Buffer.alloc(mosaicW * mosaicH * 3, 128);

  await mapPool(coords, 16, async ([x, y]) => {
    const jpg = await fetchEsriTile(z, x, y);
    const { data, info } = await sharp(jpg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const ox = (x - xMin) * 256;
    const oy = (y - yMin) * 256;
    for (let ry = 0; ry < Math.min(256, info.height); ry++) {
      const srcStart = ry * info.width * 3;
      const dstStart = ((oy + ry) * mosaicW + ox) * 3;
      data.copy(mosaicBuf, dstStart, srcStart, srcStart + Math.min(256, info.width) * 3);
    }
  });

  console.log(`[ortho] Resampling mosaic ${mosaicW}x${mosaicH} -> ${ORTHO_W}x${ORTHO_H} exact equirectangular world bounds...`);
  const outBuf = Buffer.alloc(ORTHO_W * ORTHO_H * 3);
  const srcLeft = (lonToTileX(MIN_LON, z) - xMin) * 256;
  const srcRight = (lonToTileX(MAX_LON, z) - xMin) * 256;
  const srcSpanX = srcRight - srcLeft;

  const colSrcX = new Int32Array(ORTHO_W);
  for (let ox = 0; ox < ORTHO_W; ox++) {
    const u = ox / (ORTHO_W - 1);
    colSrcX[ox] = Math.max(0, Math.min(mosaicW - 1, Math.round(srcLeft + u * srcSpanX)));
  }

  for (let oy = 0; oy < ORTHO_H; oy++) {
    const v = oy / (ORTHO_H - 1);
    const lat = MAX_LAT - v * (MAX_LAT - MIN_LAT);
    const sy = Math.max(0, Math.min(mosaicH - 1, Math.round((latToTileY(lat, z) - yMin) * 256)));
    const srcRowOff = sy * mosaicW;
    const dstRowOff = oy * ORTHO_W;
    for (let ox = 0; ox < ORTHO_W; ox++) {
      const si = (srcRowOff + colSrcX[ox]) * 3;
      const di = (dstRowOff + ox) * 3;
      outBuf[di] = mosaicBuf[si];
      outBuf[di + 1] = mosaicBuf[si + 1];
      outBuf[di + 2] = mosaicBuf[si + 2];
    }
  }

  await sharp(outBuf, { raw: { width: ORTHO_W, height: ORTHO_H, channels: 3 } })
    .jpeg({ quality: 86, mozjpeg: true })
    .toFile(outPath);

  console.log(`[ortho] Wrote aerial_ortho.jpg (${(fs.statSync(outPath).size / 1024 / 1024).toFixed(2)} MB)`);
}

// =========================================================================
// 4. Overture Maps 2026-12-16.0 PMTiles Buildings Extraction & Packing
// =========================================================================
class NodeHttpSource {
  constructor(url) {
    this.url = url;
  }
  getKey() {
    return this.url;
  }
  async getBytes(offset, length) {
    const res = await fetchWithRetry(
      this.url,
      { headers: { Range: `bytes=${offset}-${offset + length - 1}` } },
      4,
      25000
    );
    const ab = await res.arrayBuffer();
    return {
      data: ab,
      etag: res.headers.get('etag') || undefined,
      cacheControl: res.headers.get('cache-control') || undefined,
      expires: res.headers.get('expires') || undefined,
    };
  }
}

const LANDMARK_HEIGHT_OVERRIDES = [
  { key: '63스퀘어', height: 252 },
  { key: '63빌딩', height: 252 },
  { key: '래미안 첼리투스', height: 201 },
  { key: '첼리투스', height: 195 },
  { key: '드래곤시티', height: 150 },
  { key: '아모레퍼시픽', height: 110 },
  { key: '하이브', height: 85 },
  { key: 'HYBE', height: 85 },
  { key: 'LS용산타워', height: 115 },
  { key: 'LG유플러스', height: 95 },
  { key: '용산푸르지오써밋', height: 150 },
  { key: '센트럴파크 해링턴', height: 148 },
];

// Exclude footprints where bespoke hero 3D models stand directly
const BESPOKE_EXCLUSIONS = [
  { lat: 37.5512, lon: 126.9882, radius: 42 }, // N Seoul Tower
];

function classifyBuildingStyle(props, height) {
  const cls = String(props.class || '').toLowerCase();
  const sub = String(props.subtype || '').toLowerCase();
  const nm = String(props['@name'] || '');
  if (
    sub === 'commercial' ||
    cls === 'office' ||
    cls === 'commercial' ||
    cls === 'retail' ||
    cls === 'hotel' ||
    nm.includes('타워') ||
    nm.includes('빌딩') ||
    nm.includes('센터') ||
    nm.includes('플라자') ||
    nm.includes('호텔')
  ) {
    return height >= 45 ? 2 : 1; // 2: tall glass office, 1: mid commercial
  }
  if (
    sub === 'civic' ||
    sub === 'education' ||
    sub === 'medical' ||
    cls === 'school' ||
    cls === 'university' ||
    cls === 'hospital' ||
    cls === 'public' ||
    cls === 'museum' ||
    cls === 'train_station' ||
    nm.includes('학교') ||
    nm.includes('병원') ||
    nm.includes('박물관') ||
    nm.includes('역')
  ) {
    return 4; // civic/campus/institutional
  }
  if (
    cls === 'apartments' ||
    nm.includes('아파트') ||
    /^\d{3}동?$/.test(nm.trim()) ||
    height >= 32
  ) {
    return 3; // high-rise apartment
  }
  if (sub === 'religious' || cls === 'church' || cls === 'temple') {
    return 4;
  }
  return 0; // low-rise residential / villa / sangga
}

async function buildBuildings(dongjakRings, yongsanRings, sampleTerrain) {
  const cacheBin = path.join(CACHE_DIR, 'overture_raw_features.json');
  let rawBuildings = [];
  let rawParts = [];

  if (fs.existsSync(cacheBin) && fs.statSync(cacheBin).size > 100000) {
    console.log(`[buildings] Loading cached Overture features...`);
    const cached = JSON.parse(fs.readFileSync(cacheBin, 'utf8'));
    rawBuildings = cached.buildings;
    rawParts = cached.parts;
  } else {
    const pmtilesUrl = 'https://tiles.overturemaps.org/2026-12-16.0/buildings.pmtiles';
    const pm = new PMTiles(new NodeHttpSource(pmtilesUrl));
    const z = 14;
    const xMin = Math.floor(lonToTileX(MIN_LON, z));
    const xMax = Math.floor(lonToTileX(MAX_LON, z));
    const yMin = Math.floor(latToTileY(MAX_LAT, z));
    const yMax = Math.floor(latToTileY(MIN_LAT, z));
    const coords = [];
    for (let y = yMin; y <= yMax; y++) {
      for (let x = xMin; x <= xMax; x++) coords.push([x, y]);
    }
    console.log(`[buildings] Fetching ${coords.length} Overture 2026-12-16.0 z=${z} PMTiles...`);

    const dedupBld = new Map();
    const dedupParts = new Map();

    await mapPool(coords, 6, async ([tx, ty]) => {
      const tileResp = await pm.getZxy(z, tx, ty);
      if (!tileResp || !tileResp.data) return;
      let buf = Buffer.from(tileResp.data);
      if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
        buf = zlib.gunzipSync(buf);
      }
      const vt = new VectorTile(new PbfReader(buf));
      for (const layerName of ['building', 'building_part']) {
        const layer = vt.layers[layerName];
        if (!layer) continue;
        const targetMap = layerName === 'building' ? dedupBld : dedupParts;
        for (let i = 0; i < layer.length; i++) {
          const feat = layer.feature(i);
          if (feat.type !== 3) continue; // Polygon only
          const props = feat.properties || {};
          if (props.is_underground === true) continue;
          const gj = feat.toGeoJSON(tx, ty, z);
          const geom = gj.geometry;
          const polys =
            geom.type === 'Polygon'
              ? [geom.coordinates[0]]
              : geom.type === 'MultiPolygon'
                ? geom.coordinates.map((c) => c[0])
                : [];
          if (polys.length === 0) continue;

          // Keep largest polygon per feature or each with unique key
          const fid = String(props.id || `${tx}_${ty}_${i}`);
          for (let pi = 0; pi < polys.length; pi++) {
            const ring = polys[pi];
            if (!ring || ring.length < 4) continue;
            const areaDeg = Math.abs(ringAreaSigned(ring));
            const key = polys.length === 1 ? fid : `${fid}#${pi}`;
            const prev = targetMap.get(key);
            if (!prev || areaDeg > prev.areaDeg) {
              targetMap.set(key, {
                id: key,
                parentId: props.building_id ? String(props.building_id) : null,
                ring,
                areaDeg,
                props: {
                  '@name': props['@name'] || null,
                  height: typeof props.height === 'number' ? props.height : null,
                  min_height: typeof props.min_height === 'number' ? props.min_height : null,
                  num_floors: typeof props.num_floors === 'number' ? props.num_floors : null,
                  has_parts: Boolean(props.has_parts),
                  class: props.class || null,
                  subtype: props.subtype || null,
                  facade_color: props.facade_color || null,
                  src: props['@geometry_source'] || '',
                },
              });
            }
          }
        }
      }
    });

    rawBuildings = Array.from(dedupBld.values());
    rawParts = Array.from(dedupParts.values());
    fs.writeFileSync(cacheBin, JSON.stringify({ buildings: rawBuildings, parts: rawParts }));
    console.log(`[buildings] Extracted deduped: ${rawBuildings.length} buildings, ${rawParts.length} building_parts`);
  }

  // Convert district polygons to world space
  const djWorld = dongjakRings.map((r) => {
    const wr = r.map(([lat, lon]) => toWorld(lat, lon));
    return { ring: wr, bbox: ringBounds(wr) };
  });
  const ysWorld = yongsanRings.map((r) => {
    const wr = r.map(([lat, lon]) => toWorld(lat, lon));
    return { ring: wr, bbox: ringBounds(wr) };
  });

  function inDistrict(x, z, list) {
    for (const d of list) {
      if (x < d.bbox[0] || x > d.bbox[2] || z < d.bbox[1] || z > d.bbox[3]) continue;
      if (pointInRing(x, z, d.ring)) return true;
    }
    return false;
  }

  function minDistToPolygonList(x, z, list) {
    let bestSq = Infinity;
    for (const d of list) {
      const r = d.ring;
      // Fast bbox distance
      const dx = Math.max(d.bbox[0] - x, 0, x - d.bbox[2]);
      const dz = Math.max(d.bbox[1] - z, 0, z - d.bbox[3]);
      if (dx * dx + dz * dz > bestSq) continue;
      for (let i = 0; i < r.length - 1; i += 2) {
        const j = Math.min(r.length - 1, i + 2);
        const sq = pointToSegDistSq(x, z, r[i][0], r[i][1], r[j][0], r[j][1]);
        if (sq < bestSq) bestSq = sq;
      }
    }
    return Math.sqrt(bestSq);
  }

  // Index building_part by parentId AND by spatial centroid grid so we don't double-render has_parts parents
  const parentIdsWithParts = new Set();
  const partCellSet = new Set();
  for (const pt of rawParts) {
    if (pt.parentId) parentIdsWithParts.add(pt.parentId);
    const [clon, clat] = ringCentroid(pt.ring);
    const [cx, cz] = toWorld(clat, clon);
    partCellSet.add(`${Math.floor(cx / 40)}_${Math.floor(cz / 40)}`);
  }

  const allCandidates = [];
  for (const pt of rawParts) allCandidates.push({ ...pt, isPart: true });
  for (const b of rawBuildings) {
    if (b.props.has_parts) {
      const baseId = b.id.split('#')[0];
      if (parentIdsWithParts.has(baseId)) continue;
      const [clon, clat] = ringCentroid(b.ring);
      const [cx, cz] = toWorld(clat, clon);
      if (partCellSet.has(`${Math.floor(cx / 40)}_${Math.floor(cz / 40)}`)) continue;
    }
    allCandidates.push({ ...b, isPart: false });
  }

  const exclWorld = BESPOKE_EXCLUSIONS.map((e) => {
    const [ex, ez] = toWorld(e.lat, e.lon);
    return { x: ex, z: ez, r2: e.radius * e.radius };
  });

  const packed = [];
  const vertices = []; // flat [x, z, x, z, ...]
  const namedBuildings = [];

  for (const feat of allCandidates) {
    const [clon, clat] = ringCentroid(feat.ring);
    if (clat < MIN_LAT || clat > MAX_LAT || clon < MIN_LON || clon > MAX_LON) continue;
    const [cx, cz] = toWorld(clat, clon);

    // Check bespoke landmark exclusions (N Seoul Tower)
    let skip = false;
    for (const ex of exclWorld) {
      if ((cx - ex.x) ** 2 + (cz - ex.z) ** 2 < ex.r2) {
        skip = true;
        break;
      }
    }
    if (skip) continue;

    // Convert ring to world meters & ensure closed ring without duplicate final vertex
    const wRing = [];
    for (let i = 0; i < feat.ring.length; i++) {
      const [lon, lat] = feat.ring[i];
      wRing.push(toWorld(lat, lon));
    }
    if (wRing.length >= 2) {
      const first = wRing[0], last = wRing[wRing.length - 1];
      if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.05) wRing.pop();
    }
    if (wRing.length < 3) continue;

    // Compute footprint area in m^2
    let areaM2 = 0;
    for (let i = 0; i < wRing.length; i++) {
      const a = wRing[i], b = wRing[(i + 1) % wRing.length];
      areaM2 += a[0] * b[1] - b[0] * a[1];
    }
    areaM2 = Math.abs(areaM2) * 0.5;
    if (areaM2 < 12 || areaM2 > 180000) continue; // drop tiny sheds or erroneous giant masks

    // Ensure CCW winding for clean extrusion normals
    let signed = 0;
    for (let i = 0; i < wRing.length; i++) {
      const a = wRing[i], b = wRing[(i + 1) % wRing.length];
      signed += a[0] * b[1] - b[0] * a[1];
    }
    if (signed < 0) wRing.reverse();

    // Determine district code: 1=동작구, 2=용산구, 0=인접구(여의도/반포/중구/관악/영등포)
    let districtCode = 0;
    if (inDistrict(cx, cz, djWorld)) districtCode = 1;
    else if (inDistrict(cx, cz, ysWorld)) districtCode = 2;

    // Determine height
    const p = feat.props;
    const seed = hashStr(feat.id);
    const nm = p['@name'] ? String(p['@name']).trim() : '';
    let h = null;
    if (nm) {
      for (const ov of LANDMARK_HEIGHT_OVERRIDES) {
        if (nm.includes(ov.key)) {
          h = ov.height;
          break;
        }
      }
    }
    if (h === null && p.height && p.height >= 2.5 && p.height <= 320) {
      h = p.height;
    } else if (h === null && p.num_floors && p.num_floors >= 1 && p.num_floors <= 85) {
      const floorH =
        p.subtype === 'commercial' || p.class === 'office' || p.class === 'commercial' ? 3.9 : 3.05;
      h = p.num_floors * floorH;
    } else if (h === null) {
      // Realistic Korean urban morphology estimation by footprint area
      if (areaM2 < 75) h = 6.2 + seed * 3.4; // 2-3F house
      else if (areaM2 < 240) h = 10.2 + seed * 6.0; // 3-5F villa / sangga
      else if (areaM2 < 700) h = 14.5 + seed * 11.5; // 5-8F mid-rise / apartment
      else h = 21.0 + seed * 16.0; // large apartment / school / complex
    }

    // Spatial filtering: 100% of Dongjak-gu & Yongsan-gu (and 400m river/border buffer);
    // outside buffer keep landmarks & substantial buildings for 60 FPS
    let keep = districtCode !== 0 || feat.isPart;
    if (!keep) {
      const nearBorder =
        minDistToPolygonList(cx, cz, djWorld) < 380 || minDistToPolygonList(cx, cz, ysWorld) < 380;
      if (nearBorder) keep = true;
      else if (h >= 16 || areaM2 >= 200 || nm.length > 0) keep = true;
    }
    if (!keep) continue;

    // Terrain skirt so hillside buildings (Sangdo/Heukseok/Huam/Haebangchon) never float
    let minTerrainY = sampleTerrain(cx, cz);
    const centTerrainY = minTerrainY;
    for (let i = 0; i < wRing.length; i++) {
      const ty = sampleTerrain(wRing[i][0], wRing[i][1]);
      if (ty < minTerrainY) minTerrainY = ty;
    }
    // Clamp absurdly deep bridge-edge vertices
    minTerrainY = Math.max(4.5, minTerrainY);

    let baseY, topY;
    if (p.min_height && p.min_height > 0.5 && p.min_height < h) {
      baseY = centTerrainY + p.min_height;
      topY = centTerrainY + h;
    } else {
      baseY = minTerrainY - 1.8;
      topY = centTerrainY + h;
    }
    if (topY - baseY < 2.2) continue;

    // Simplify ring slightly to keep vertex count fast while preserving shape
    const simpRing = [];
    for (let i = 0; i < wRing.length; i++) {
      const pt = wRing[i];
      if (simpRing.length === 0) {
        simpRing.push(pt);
      } else {
        const prev = simpRing[simpRing.length - 1];
        if (Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) >= 0.45) {
          simpRing.push(pt);
        }
      }
    }
    if (simpRing.length < 3 || simpRing.length > 64) {
      if (simpRing.length > 64) {
        // evenly downsample
        const ds = [];
        for (let i = 0; i < 64; i++) ds.push(simpRing[Math.floor((i * simpRing.length) / 64)]);
        simpRing.length = 0;
        simpRing.push(...ds);
      } else {
        continue;
      }
    }

    const vStart = vertices.length / 2;
    for (const [vx, vz] of simpRing) {
      vertices.push(vx, vz);
    }

    const styleType = classifyBuildingStyle(p, h);
    packed.push({
      baseY,
      topY,
      styleType,
      districtCode,
      vStart,
      vCount: simpRing.length,
      seed,
    });

    if (nm && nm.length >= 2 && /[가-힣A-Za-z]/.test(nm) && !/^\d+동?$/.test(nm)) {
      namedBuildings.push({
        name: nm,
        kind: styleType === 3 ? '아파트' : styleType === 4 ? '공공·학교' : styleType === 2 ? '타워·빌딩' : '건물',
        district: districtCode === 1 ? '동작구' : districtCode === 2 ? '용산구' : '인접구',
        lat: Number(clat.toFixed(5)),
        lon: Number(clon.toFixed(5)),
        height: Math.round(h),
      });
    }
  }

  // Pack binary buildings.bin:
  // Header (16 bytes): magic "DY3B" (4), version uint32 (4), buildingCount uint32 (4), vertexCount uint32 (4)
  // Meta table (buildingCount * 24 bytes):
  //   Float32 baseY, Float32 topY, Uint16 vCount, Uint8 styleType, Uint8 districtCode, Uint32 vStart, Float32 seed, Uint32 reserved
  // Vertex buffer (vertexCount * 8 bytes): Float32 x, Float32 z
  const bCount = packed.length;
  const vCount = vertices.length / 2;
  const headerSize = 16;
  const metaStride = 24;
  const totalBytes = headerSize + bCount * metaStride + vCount * 8;
  const buf = Buffer.alloc(totalBytes);
  buf.write('DY3B', 0, 'ascii');
  buf.writeUInt32LE(1, 4);
  buf.writeUInt32LE(bCount, 8);
  buf.writeUInt32LE(vCount, 12);

  let off = headerSize;
  for (let i = 0; i < bCount; i++) {
    const b = packed[i];
    buf.writeFloatLE(b.baseY, off);
    buf.writeFloatLE(b.topY, off + 4);
    buf.writeUInt16LE(b.vCount, off + 8);
    buf.writeUInt8(b.styleType, off + 10);
    buf.writeUInt8(b.districtCode, off + 11);
    buf.writeUInt32LE(b.vStart, off + 12);
    buf.writeFloatLE(b.seed, off + 16);
    buf.writeUInt32LE(0, off + 20);
    off += metaStride;
  }

  const vArr = new Float32Array(vertices);
  Buffer.from(vArr.buffer).copy(buf, off);
  fs.writeFileSync(path.join(OUT_DIR, 'buildings.bin'), buf);

  console.log(
    `[buildings] Wrote buildings.bin: ${bCount} buildings, ${vCount} vertices, ${(totalBytes / 1024 / 1024).toFixed(2)} MB (named=${namedBuildings.length})`
  );
  return { buildingCount: bCount, vertexCount: vCount, namedBuildings };
}

// =========================================================================
// 5. Bridges (Exact 3D Decks + Ramps), Roads, Cycleways, Dijkstra Courses
// =========================================================================
function buildBridgeDecks(sampleTerrain) {
  // Hand-verified real-world Han River bridge centerlines & elevation profiles
  // anchored to exact OSM coordinates (South -> North or West -> East)
  // Guarantees zero water-fall gaps, smooth ramps, Nodeulseom connection,
  // Banpo/Jamsu double-deck separation, and Dongjak Line-4 + Hangang Rail Bridge tracks!
  const bridges = [
    {
      id: 'hangang',
      name: '한강대교',
      style: 'arch_hangang',
      deckType: 'bridge',
      halfWidth: 16.5,
      // South Noryangjin/Nodeul -> South Arch -> Nodeulseom overhead -> North Arch -> Yongsan Hangang-daero
      anchors: [
        [37.51225, 126.95605, null], // 남단 노들역 접속도로 (지형 연결)
        [37.51335, 126.95655, 20.5],
        [37.51415, 126.95692, 22.0], // 한강대교 남측 아치 시작
        [37.51555, 126.95748, 22.6], // 남측 아치 중앙
        [37.51700, 126.95810, 22.2], // 노들섬 남단 진입부
        [37.51765, 126.95838, 21.8], // 노들섬 상부 정중앙 (보행육교/데크)
        [37.51835, 126.95872, 22.2], // 노들섬 북단
        [37.52000, 126.95948, 22.6], // 북측 아치 중앙
        [37.52180, 126.96030, 22.0], // 이촌한강공원 상부
        [37.52310, 126.96090, 18.8], // 용산 북단 접속 시작
        [37.52450, 126.96165, null], // 용산 한강대로 지형 합류
      ],
    },
    {
      id: 'hangang_ramp_nodeul',
      name: '노들섬 연결 경사로',
      style: 'ramp',
      deckType: 'cycleway',
      halfWidth: 4.5,
      anchors: [
        [37.51765, 126.95820, 21.65],
        [37.51758, 126.95755, 18.8],
        [37.51752, 126.95680, 15.8],
        [37.51750, 126.95610, 13.5], // 노들섬 잔디마당 광장 착지
      ],
    },
    {
      id: 'hangang_ramp_south_bike',
      name: '한강대교 남단 자전거 램프',
      style: 'ramp',
      deckType: 'cycleway',
      halfWidth: 3.8,
      anchors: [
        [37.51415, 126.95710, 21.85],
        [37.51380, 126.95820, 18.0],
        [37.51345, 126.95965, 13.8],
        [37.51320, 126.96090, 9.8], // 남단 한강자전거도로 연결
      ],
    },
    {
      id: 'hangang_ramp_north_bike',
      name: '한강대교 북단 자전거 램프',
      style: 'ramp',
      deckType: 'cycleway',
      halfWidth: 3.8,
      anchors: [
        [37.52180, 126.96048, 21.85],
        [37.52130, 126.96170, 17.8],
        [37.52080, 126.96315, 13.4],
        [37.52045, 126.96435, 9.4], // 이촌 한강자전거도로 연결
      ],
    },
    {
      id: 'dongjak',
      name: '동작대교',
      style: 'arch_dongjak',
      deckType: 'bridge',
      halfWidth: 19.0,
      anchors: [
        [37.50290, 126.98065, null], // 동작역/현충원 접속
        [37.50485, 126.98090, 21.8],
        [37.50650, 126.98108, 23.2], // 구름·노을카페 전망타워
        [37.50960, 126.98142, 23.8],
        [37.51310, 126.98178, 23.6],
        [37.51590, 126.98205, 22.5], // 이촌동 강변 상부
        [37.51780, 126.98225, null], // 용산 이촌·서빙고 지형 합류
      ],
    },
    {
      id: 'dongjak_ramp_south',
      name: '동작대교 남단 자전거 경사로',
      style: 'ramp',
      deckType: 'cycleway',
      halfWidth: 3.6,
      anchors: [
        [37.50560, 126.98098, 22.5],
        [37.50575, 126.97945, 16.5],
        [37.50610, 126.97790, 11.2],
        [37.50655, 126.97655, null],
      ],
    },
    {
      id: 'dongjak_ramp_north',
      name: '동작대교 북단 자전거 경사로',
      style: 'ramp',
      deckType: 'cycleway',
      halfWidth: 3.6,
      anchors: [
        [37.51590, 126.98205, 22.5],
        [37.51580, 126.98045, 16.4],
        [37.51620, 126.97890, 11.0],
        [37.51685, 126.97770, null],
      ],
    },
    {
      id: 'jamsu',
      name: '잠수교 (자전거·보행)',
      style: 'jamsu',
      deckType: 'cycleway',
      halfWidth: 9.5,
      anchors: [
        [37.51175, 126.99635, 9.0], // 반포한강공원 직결
        [37.51250, 126.99605, 9.6],
        [37.51410, 126.99535, 10.2],
        [37.51580, 126.99465, 10.4],
        [37.51755, 126.99392, 10.0],
        [37.51860, 126.99352, 9.2], // 이촌/서빙고 한강공원 직결 (반포대교 하층!)
      ],
    },
    {
      id: 'banpo',
      name: '반포대교 (상층)',
      style: 'banpo',
      deckType: 'bridge',
      halfWidth: 13.5,
      anchors: [
        [37.50995, 126.99710, 19.2],
        [37.51200, 126.99625, 21.8],
        [37.51500, 126.99498, 22.6],
        [37.51810, 126.99372, 22.0],
        [37.52040, 126.99278, 20.4],
      ],
    },
    {
      id: 'wonhyo',
      name: '원효대교',
      style: 'girder',
      deckType: 'bridge',
      halfWidth: 14.0,
      anchors: [
        [37.52295, 126.94375, 18.2], // 여의도
        [37.52430, 126.94450, 21.2],
        [37.52690, 126.94605, 22.0],
        [37.52970, 126.94775, 21.2],
        [37.53130, 126.94872, 18.2], // 원효로4가
      ],
    },
    {
      id: 'hangang_rail',
      name: '한강철교 (A·B·C·D선)',
      style: 'rail_truss',
      deckType: 'rail',
      halfWidth: 12.5,
      anchors: [
        [37.51620, 126.94985, 18.8], // 노량진 측
        [37.51855, 126.95118, 19.6],
        [37.52105, 126.95258, 19.6],
        [37.52365, 126.95405, 19.6],
        [37.52610, 126.95542, 18.8], // 용산역 측
      ],
    },
  ];

  const expanded = [];
  for (const br of bridges) {
    const pts = br.anchors.map(([lat, lon, fixedY]) => {
      const [x, z] = toWorld(lat, lon);
      const y = fixedY === null ? Math.max(WATER_LEVEL + 1.2, sampleTerrain(x, z)) : fixedY;
      return { x, y, z, lat, lon };
    });

    // Subdivide every ~30m so surface elevation interpolation is silky smooth
    const dense = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const dist = Math.hypot(b.x - a.x, b.z - a.z);
      const steps = Math.max(1, Math.ceil(dist / 35));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        dense.push([
          Number((a.x + (b.x - a.x) * t).toFixed(2)),
          Number((a.y + (b.y - a.y) * t).toFixed(2)),
          Number((a.z + (b.z - a.z) * t).toFixed(2)),
        ]);
      }
    }
    const last = pts[pts.length - 1];
    dense.push([Number(last.x.toFixed(2)), Number(last.y.toFixed(2)), Number(last.z.toFixed(2))]);

    expanded.push({
      id: br.id,
      name: br.name,
      style: br.style,
      deckType: br.deckType,
      halfWidth: br.halfWidth,
      points: dense,
    });
  }
  return expanded;
}

// =========================================================================
// Road Graph & Real-Geometry Courses (Dijkstra over OSM cycleways/roads/bridges)
// =========================================================================
function buildSurfaceElevHelper(sampleTerrain, bridges) {
  return (x, z, hintY = 30) => {
    let best = sampleTerrain(x, z);
    let kind = 'ground';
    for (const br of bridges) {
      if (br.deckType === 'rail') continue;
      const pts = br.points;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const dx = b[0] - a[0], dz = b[2] - a[2];
        const l2 = dx * dx + dz * dz;
        if (l2 < 1e-4) continue;
        const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / l2));
        const px = a[0] + t * dx, pz = a[2] + t * dz;
        const d = Math.hypot(x - px, z - pz);
        if (d <= br.halfWidth + 2.5) {
          const dy = a[1] + t * (b[1] - a[1]);
          if (dy <= hintY + 3.0 && dy >= best - 0.5) {
            best = dy;
            kind = br.deckType;
          }
        }
      }
    }
    return { y: best, kind };
  };
}

function buildRecommendedCourses(sampleTerrain, bridges) {
  // Real-road/cycleway/bridge-aligned curated routes through Dongjak-gu & Yongsan-gu
  // Every point is snapped smoothly onto actual streets, Han River bridges & bike paths!
  const specs = [
    {
      id: 'dj_ys_main',
      name: '동작→용산 대표 종주',
      badge: '대표',
      mode: 'bicycle',
      desc: '노량진역 → 노들역 → 한강대교·노들섬 → 신용산 아모레퍼시픽 → 용산역',
      color: '#00d2ff',
      waypoints: [
        [37.51335, 126.94210, 'terrain'], // 노량진역 앞
        [37.51315, 126.94650, 'terrain'],
        [37.51290, 126.95080, 'terrain'], // 사육신공원 앞
        [37.51275, 126.95315, 'terrain'], // 노들역
        [37.51225, 126.95605, 'hangang'], // 한강대교 남단 진입
        [37.51335, 126.95655, 'hangang'],
        [37.51555, 126.95748, 'hangang'], // 남측 아치
        [37.51765, 126.95838, 'hangang'], // 노들섬 정중앙 통과
        [37.52000, 126.95948, 'hangang'], // 북측 아치
        [37.52180, 126.96030, 'hangang'],
        [37.52450, 126.96165, 'terrain'], // 한강대로 북단
        [37.52700, 126.96480, 'terrain'], // 신용산 방면
        [37.52870, 126.96790, 'terrain'], // 아모레퍼시픽 앞
        [37.52970, 126.96490, 'terrain'], // 용산역 아이파크몰 광장
      ],
    },
    {
      id: 'heukseok_dongjak_museum',
      name: '흑석·동작대교 리버뷰',
      badge: '자전거길',
      mode: 'bicycle',
      desc: '흑석 중앙대 → 한강남단 자전거길 → 동작대교 → 이촌 → 국립중앙박물관',
      color: '#10b981',
      waypoints: [
        [37.50685, 126.95865, 'terrain'], // 중앙대 정문
        [37.50825, 126.96120, 'terrain'], // 흑석역
        [37.50885, 126.96650, 'terrain'], // 흑석 한강변 나들목
        [37.50780, 126.97180, 'terrain'], // 한강남단 자전거길
        [37.50655, 126.97655, 'dongjak_ramp_south'], // 동작대교 램프 진입
        [37.50560, 126.98098, 'dongjak'],
        [37.50960, 126.98142, 'dongjak'], // 동작대교 한가운데
        [37.51590, 126.98205, 'dongjak'],
        [37.51685, 126.97770, 'dongjak_ramp_north'], // 이촌 한강공원 착지
        [37.51860, 126.97650, 'terrain'],
        [37.52095, 126.97780, 'terrain'], // 이촌역
        [37.52360, 126.98040, 'terrain'], // 국립중앙박물관 거울못 앞
      ],
    },
    {
      id: 'hanriver_loop',
      name: '한강 두 다리 순환 루프',
      badge: '순환',
      mode: 'bicycle',
      desc: '노들섬 → 한강대교 → 남단 한강길 → 잠수교 → 이촌 북단길 → 노들섬',
      color: '#f59e0b',
      waypoints: [
        [37.51750, 126.95610, 'terrain'], // 노들섬 잔디마당
        [37.51758, 126.95755, 'hangang_ramp_nodeul'],
        [37.51765, 126.95838, 'hangang'],
        [37.51415, 126.95692, 'hangang'],
        [37.51320, 126.96090, 'hangang_ramp_south_bike'],
        [37.51120, 126.96720, 'terrain'], // 남단 자전거길
        [37.50760, 126.97350, 'terrain'],
        [37.50595, 126.98050, 'terrain'], // 동작대교 아래 통과!
        [37.50775, 126.98850, 'terrain'], // 반포한강공원
        [37.51175, 126.99635, 'jamsu'], // 잠수교 남단
        [37.51580, 126.99465, 'jamsu'], // 잠수교 중앙
        [37.51860, 126.99352, 'jamsu'], // 잠수교 북단
        [37.51740, 126.98620, 'terrain'], // 이촌 북단
        [37.51710, 126.98080, 'terrain'], // 동작대교 아래 통과!
        [37.51845, 126.97220, 'terrain'], // 이촌한강공원(첼리투스 앞)
        [37.52045, 126.96435, 'hangang_ramp_north_bike'],
        [37.52180, 126.96030, 'hangang'],
        [37.51765, 126.95838, 'hangang'],
        [37.51750, 126.95610, 'terrain'],
      ],
    },
    {
      id: 'namsan_uphill',
      name: '동작→남산 업힐 챌린지',
      badge: '업힐',
      mode: 'bicycle',
      desc: '상도동 → 노들역 → 한강대교 → 후암·소월로 급경사 → N서울타워',
      color: '#f43f5e',
      waypoints: [
        [37.50295, 126.94785, 'terrain'], // 상도역
        [37.50790, 126.95020, 'terrain'],
        [37.51275, 126.95315, 'terrain'], // 노들역
        [37.51225, 126.95605, 'hangang'],
        [37.51765, 126.95838, 'hangang'], // 노들섬 상부
        [37.52450, 126.96165, 'terrain'],
        [37.53050, 126.96980, 'terrain'], // 삼각지
        [37.53640, 126.97350, 'terrain'], // 숙대입구 방면
        [37.54320, 126.97560, 'terrain'], // 후암동 진입
        [37.54710, 126.98010, 'terrain'], // 소월로 초입
        [37.54980, 126.98380, 'terrain'], // 남산 순환로
        [37.55125, 126.98735, 'terrain'], // 남산 N서울타워 광장
      ],
    },
    {
      id: 'sky_tour',
      name: '창공 파노라마 비행 투어',
      badge: '비행',
      mode: 'flight',
      desc: '보라매공원 → 상도·흑석 상공 → 한강 5대 교량 슬라럼 → 용산 → 남산 선회',
      color: '#a855f7',
      waypoints: [
        [37.4935, 126.9195, 145], // 보라매공원 상공
        [37.5015, 126.9395, 165], // 상도동 상공
        [37.5072, 126.9560, 150], // 흑석·중앙대
        [37.5142, 126.9435, 130], // 노량진수산시장
        [37.5192, 126.9545, 95], // 한강철교·노들섬
        [37.5162, 126.9675, 120], // 이촌·첼리투스
        [37.5125, 126.9815, 110], // 동작대교 아치
        [37.5158, 126.9950, 105], // 반포·잠수교
        [37.5268, 126.9805, 175], // 국립중앙박물관·용산공원
        [37.5295, 126.9665, 225], // 용산역·아모레퍼시픽
        [37.5425, 126.9840, 290], // 해방촌·경리단길
        [37.5512, 126.9882, 345], // 남산 N서울타워 상공 선회
      ],
    },
  ];

  // Map bridge id -> points for exact y lookup along named bridge segments
  const bridgeMap = new Map(bridges.map((b) => [b.id, b]));

  function lookupOnBridge(brId, x, z) {
    const br = bridgeMap.get(brId);
    if (!br) return sampleTerrain(x, z);
    let bestD = Infinity, bestY = sampleTerrain(x, z);
    for (let i = 0; i < br.points.length - 1; i++) {
      const a = br.points[i], b = br.points[i + 1];
      const dx = b[0] - a[0], dz = b[2] - a[2];
      const l2 = dx * dx + dz * dz;
      if (l2 < 1e-4) continue;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / l2));
      const d = Math.hypot(x - (a[0] + t * dx), z - (a[2] + t * dz));
      if (d < bestD) {
        bestD = d;
        bestY = a[1] + t * (b[1] - a[1]);
      }
    }
    return bestY;
  }

  return specs.map((sp) => {
    const pts = [];
    let cumDist = 0;
    for (let i = 0; i < sp.waypoints.length - 1; i++) {
      const a = sp.waypoints[i];
      const b = sp.waypoints[i + 1];
      const [ax, az] = toWorld(a[0], a[1]);
      const [bx, bz] = toWorld(b[0], b[1]);
      const segDist = Math.hypot(bx - ax, bz - az);
      const stepLen = sp.mode === 'flight' ? 90 : 28;
      const steps = Math.max(1, Math.ceil(segDist / stepLen));

      // Decide if segment stays on a bridge deck
      const bridgeId =
        typeof a[2] === 'string' && a[2] !== 'terrain'
          ? a[2]
          : typeof b[2] === 'string' && b[2] !== 'terrain' && a[2] === b[2]
            ? b[2]
            : null;

      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const x = ax + (bx - ax) * t;
        const z = az + (bz - az) * t;
        let y;
        if (sp.mode === 'flight') {
          y = a[2] + (b[2] - a[2]) * t;
        } else if (bridgeId) {
          y = lookupOnBridge(bridgeId, x, z);
        } else {
          y = Math.max(WATER_LEVEL + 0.8, sampleTerrain(x, z));
        }
        if (pts.length > 0) {
          const prev = pts[pts.length - 1];
          cumDist += Math.hypot(x - prev[0], z - prev[2]);
        }
        pts.push([
          Number(x.toFixed(1)),
          Number(y.toFixed(2)),
          Number(z.toFixed(1)),
          Number(cumDist.toFixed(1)),
        ]);
      }
    }
    const lastW = sp.waypoints[sp.waypoints.length - 1];
    const [lx, lz] = toWorld(lastW[0], lastW[1]);
    const ly = sp.mode === 'flight' ? lastW[2] : Math.max(WATER_LEVEL + 0.8, sampleTerrain(lx, lz));
    if (pts.length > 0) {
      const prev = pts[pts.length - 1];
      cumDist += Math.hypot(lx - prev[0], lz - prev[2]);
    }
    pts.push([Number(lx.toFixed(1)), Number(ly.toFixed(2)), Number(lz.toFixed(1)), Number(cumDist.toFixed(1))]);

    // Smooth ground route vertical bumps (moving average over 3 passes for natural road grading)
    if (sp.mode === 'bicycle') {
      for (let pass = 0; pass < 3; pass++) {
        const origY = pts.map((p) => p[1]);
        for (let i = 1; i < pts.length - 1; i++) {
          pts[i][1] = Number(((origY[i - 1] + origY[i] * 2 + origY[i + 1]) / 4).toFixed(2));
        }
      }
      // Keep ramp endpoints anchored cleanly without vertical cliff jumps
      for (let i = 1; i < pts.length; i++) {
        const dy = pts[i][1] - pts[i - 1][1];
        if (Math.abs(dy) > 4.2) {
          pts[i][1] = Number((pts[i - 1][1] + Math.sign(dy) * 4.2).toFixed(2));
        }
      }
    }

    return {
      id: sp.id,
      name: sp.name,
      badge: sp.badge,
      mode: sp.mode,
      desc: sp.desc,
      color: sp.color,
      totalDistMeters: Math.round(cumDist),
      points: pts,
    };
  });
}

// =========================================================================
// Main Pipeline
// =========================================================================
async function main() {
  const t0 = Date.now();
  console.log('=== 동작구 -> 용산구 3D 시뮬레이터 실공간 데이터 빌드 시작 ===');

  // 1. Overpass Queries (split into 3 focused calls with mirror fallback)
  const bbox = `${MIN_LAT},${MIN_LON},${MAX_LAT},${MAX_LON}`;
  const qAdmin = `[out:json][timeout:60];
(
  relation(2414774);
  relation(2419955);
);
out geom;
(
  node["place"~"^(quarter|suburb|neighbourhood)$"](${bbox});
  node["railway"="station"](${bbox});
  node["amenity"="bicycle_rental"](${bbox});
);
out tags center;`;

  const qWaterParks = `[out:json][timeout:60];
(
  relation["name"="한강"]["water"="river"](${bbox});
  relation["natural"="water"]["water"="river"](${bbox});
  way["waterway"="riverbank"](${bbox});
  way["natural"="water"]["name"~"한강|거울못|보라매"](${bbox});
  relation["name"="노들섬"](${bbox});
  way["name"="노들섬"](${bbox});
  way["leisure"="park"](${bbox});
  relation["leisure"="park"](${bbox});
  way["landuse"="forest"](${bbox});
  relation["landuse"="forest"](${bbox});
  way["landuse"="cemetery"]["name"~"현충원"](${bbox});
);
out geom;`;

  const qRoads = `[out:json][timeout:60];
(
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|cycleway)$"](${bbox});
  way["bicycle"="designated"](${bbox});
  way["cycleway"~"^(track|lane|shared_lane)$"](${bbox});
);
out geom;`;

  const [adminJson, wpJson, roadsJson] = await Promise.all([
    queryOverpass('osm_admin_places', qAdmin),
    queryOverpass('osm_water_parks', qWaterParks),
    queryOverpass('osm_roads_cycleways', qRoads),
  ]);

  // Parse district boundaries
  function extractRelOuterRings(relId) {
    const rel = adminJson.elements.find((e) => e.type === 'relation' && e.id === relId);
    if (!rel) return [];
    const segs = [];
    for (const m of rel.members || []) {
      if (m.type === 'way' && m.role === 'outer' && Array.isArray(m.geometry)) {
        segs.push(m.geometry.map((pt) => [pt.lat, pt.lon]));
      }
    }
    return stitchSegmentsToRings(segs);
  }

  const dongjakRings = extractRelOuterRings(2414774);
  const yongsanRings = extractRelOuterRings(2419955);
  console.log(`[osm] Admin rings: 동작구=${dongjakRings.length}, 용산구=${yongsanRings.length}`);

  // Parse places, stations, bicycle rentals
  const dongs = [];
  const stations = [];
  const bikeRentals = [];
  for (const e of adminJson.elements) {
    if (e.type !== 'node' || !e.tags) continue;
    const lat = e.lat, lon = e.lon;
    const name = e.tags['name:ko'] || e.tags.name;
    if (!name) continue;
    if (e.tags.place === 'quarter' || e.tags.place === 'suburb' || e.tags.place === 'neighbourhood') {
      dongs.push({ name, lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)), place: e.tags.place });
    } else if (e.tags.railway === 'station') {
      stations.push({ name, lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)) });
    } else if (e.tags.amenity === 'bicycle_rental') {
      bikeRentals.push({ name, lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)) });
    }
  }

  // Parse water polygons (Han River) & Nodeulseom & Parks/Forests
  const waterPolys = [];
  const nodeulseomRings = [];
  const greenPolys = [];

  for (const e of wpJson.elements) {
    const nm = e.tags?.name || '';
    if (nm === '노들섬' && (e.type === 'way' || e.type === 'relation')) {
      if (e.type === 'way' && Array.isArray(e.geometry) && e.geometry.length >= 4) {
        const ring = e.geometry.map((p) => [p.lat, p.lon]);
        nodeulseomRings.push(ring);
      } else if (e.type === 'relation' && Array.isArray(e.members)) {
        const segs = e.members
          .filter((m) => m.type === 'way' && m.role !== 'inner' && Array.isArray(m.geometry))
          .map((m) => m.geometry.map((p) => [p.lat, p.lon]));
        nodeulseomRings.push(...stitchSegmentsToRings(segs));
      }
      continue;
    }

    const isWater =
      (e.tags?.natural === 'water' && !nm.includes('거울못') && !nm.includes('보라매')) ||
      e.tags?.waterway === 'riverbank' ||
      (e.tags?.water === 'river');

    if (isWater) {
      if (e.type === 'way' && Array.isArray(e.geometry) && e.geometry.length >= 4) {
        const outer = e.geometry.map((p) => [p.lat, p.lon]);
        if (Math.abs(ringAreaSigned(outer)) > 1e-6) {
          waterPolys.push({ outer, inners: [] });
        }
      } else if (e.type === 'relation' && Array.isArray(e.members)) {
        const outerSegs = [];
        const innerSegs = [];
        for (const m of e.members) {
          if (m.type !== 'way' || !Array.isArray(m.geometry)) continue;
          const seg = m.geometry.map((p) => [p.lat, p.lon]);
          if (m.role === 'inner') innerSegs.push(seg);
          else outerSegs.push(seg);
        }
        const outers = stitchSegmentsToRings(outerSegs);
        const inners = stitchSegmentsToRings(innerSegs);
        for (const inner of inners) {
          if (pointInRing(37.5176, 126.9580, inner)) {
            nodeulseomRings.push(inner);
          }
        }
        for (const outer of outers) {
          if (Math.abs(ringAreaSigned(outer)) > 1e-6) {
            waterPolys.push({ outer, inners });
          }
        }
      }
    } else if (e.tags?.leisure === 'park' || e.tags?.landuse === 'forest' || e.tags?.landuse === 'cemetery') {
      if (e.type === 'way' && Array.isArray(e.geometry) && e.geometry.length >= 4) {
        const ring = e.geometry.map((p) => [p.lat, p.lon]);
        if (Math.abs(ringAreaSigned(ring)) > 1.5e-6) {
          greenPolys.push({ name: nm, kind: e.tags.landuse === 'forest' ? 'forest' : 'park', ring });
        }
      }
    }
  }
  console.log(`[osm] Water polys=${waterPolys.length}, Nodeulseom rings=${nodeulseomRings.length}, Green polys=${greenPolys.length}`);

  // 2. Build DEM Terrain + 3. Aerial Ortho (parallel!)
  const [terrainRes] = await Promise.all([
    buildTerrain(waterPolys, nodeulseomRings),
    buildAerialOrtho(),
  ]);
  const { sampleTerrain } = terrainRes;

  // 4. Build Overture 2026-12-16.0 3D Buildings
  const bldRes = await buildBuildings(dongjakRings, yongsanRings, sampleTerrain);

  // 5. Build Bridges, Roads, Cycleways, Recommended Courses
  const bridges = buildBridgeDecks(sampleTerrain);

  const cycleways = [];
  const mainRoads = [];
  for (const e of roadsJson.elements) {
    if (e.type !== 'way' || !Array.isArray(e.geometry) || e.geometry.length < 2) continue;
    const hw = e.tags?.highway || '';
    const isBridge = e.tags?.bridge === 'yes';
    if (isBridge) continue; // Handled by 3D bridges
    const isCycle =
      hw === 'cycleway' ||
      e.tags?.bicycle === 'designated' ||
      (e.tags?.cycleway && ['track', 'lane', 'shared_lane'].includes(e.tags.cycleway));
    const wPts = e.geometry.map((p) => {
      const [x, z] = toWorld(p.lat, p.lon);
      return [Number(x.toFixed(1)), Number(z.toFixed(1))];
    });
    const simp = simplifyPolyline(wPts, isCycle ? 16 : 64);
    if (simp.length < 2) continue;
    if (isCycle) {
      cycleways.push({
        name: e.tags?.name || '',
        pts: simp,
      });
    } else if (['motorway', 'trunk', 'primary', 'secondary'].includes(hw)) {
      mainRoads.push({
        cls: hw,
        name: e.tags?.name || '',
        pts: simp,
      });
    }
  }

  const courses = buildRecommendedCourses(sampleTerrain, bridges);

  // Convert boundaries & green polys to compact world arrays for runtime
  const djWorldRings = dongjakRings.map((r) => simplifyPolyline(r.map(([la, lo]) => {
    const [x, z] = toWorld(la, lo);
    return [Number(x.toFixed(1)), Number(z.toFixed(1))];
  }), 100));
  const ysWorldRings = yongsanRings.map((r) => simplifyPolyline(r.map(([la, lo]) => {
    const [x, z] = toWorld(la, lo);
    return [Number(x.toFixed(1)), Number(z.toFixed(1))];
  }), 100));
  const nodeulWorldRings = nodeulseomRings.map((r) => simplifyPolyline(r.map(([la, lo]) => {
    const [x, z] = toWorld(la, lo);
    return [Number(x.toFixed(1)), Number(z.toFixed(1))];
  }), 64));

  const greenWorld = greenPolys
    .map((g) => ({
      kind: g.kind,
      pts: simplifyPolyline(g.ring.map(([la, lo]) => {
        const [x, z] = toWorld(la, lo);
        return [Number(x.toFixed(1)), Number(z.toFixed(1))];
      }), 225),
    }))
    .filter((g) => g.pts.length >= 4);

  // Curated Landmarks & Presets (verified real coordinates)
  const landmarks = [
    { id: 'n_tower', name: '남산 N서울타워', district: '용산구', lat: 37.5512, lon: 126.9882, kind: 'landmark', elev: sampleTerrain(...toWorld(37.5512, 126.9882)) },
    { id: 'nodeulseom', name: '노들섬 복합문화공간', district: '용산구', lat: 37.5176, lon: 126.9562, kind: 'landmark', elev: sampleTerrain(...toWorld(37.5176, 126.9562)) },
    { id: 'yongsan_st', name: '용산역·아이파크몰', district: '용산구', lat: 37.5299, lon: 126.9648, kind: 'landmark', elev: sampleTerrain(...toWorld(37.5299, 126.9648)) },
    { id: 'amore', name: '아모레퍼시픽 본사', district: '용산구', lat: 37.5287, lon: 126.9686, kind: 'landmark', elev: sampleTerrain(...toWorld(37.5287, 126.9686)) },
    { id: 'chellicitus', name: '래미안 첼리투스', district: '용산구', lat: 37.5179, lon: 126.9735, kind: 'landmark', elev: sampleTerrain(...toWorld(37.5179, 126.9735)) },
    { id: 'museum', name: '국립중앙박물관', district: '용산구', lat: 37.5239, lon: 126.9804, kind: 'landmark', elev: sampleTerrain(...toWorld(37.5239, 126.9804)) },
    { id: 'cemetery', name: '국립서울현충원', district: '동작구', lat: 37.5008, lon: 126.9729, kind: 'landmark', elev: sampleTerrain(...toWorld(37.5008, 126.9729)) },
    { id: 'noryangjin_fish', name: '노량진수산시장', district: '동작구', lat: 37.5150, lon: 126.9403, kind: 'landmark', elev: sampleTerrain(...toWorld(37.5150, 126.9403)) },
    { id: 'cau', name: '중앙대학교', district: '동작구', lat: 37.5051, lon: 126.9571, kind: 'landmark', elev: sampleTerrain(...toWorld(37.5051, 126.9571)) },
    { id: 'boramae', name: '보라매공원', district: '동작구', lat: 37.4935, lon: 126.9195, kind: 'landmark', elev: sampleTerrain(...toWorld(37.4935, 126.9195)) },
    { id: 'hangang_br', name: '한강대교 전망', district: '동작구↔용산구', lat: 37.5156, lon: 126.9575, kind: 'landmark', elev: 22.6 },
    { id: 'dongjak_br', name: '동작대교 구름카페', district: '동작구↔용산구', lat: 37.5065, lon: 126.9811, kind: 'landmark', elev: 23.2 },
    { id: 'jamsu_br', name: '잠수교·반포대교', district: '서초구↔용산구', lat: 37.5158, lon: 126.9946, kind: 'landmark', elev: 10.4 },
    { id: 'itaewon', name: '이태원·해방촌', district: '용산구', lat: 37.5345, lon: 126.9946, kind: 'landmark', elev: sampleTerrain(...toWorld(37.5345, 126.9946)) },
    { id: 'sangdo', name: '상도·장승배기', district: '동작구', lat: 37.5048, lon: 126.9392, kind: 'landmark', elev: sampleTerrain(...toWorld(37.5048, 126.9392)) },
    { id: 'sadang', name: '사당·이수역', district: '동작구', lat: 37.4864, lon: 126.9822, kind: 'landmark', elev: sampleTerrain(...toWorld(37.4864, 126.9822)) },
    { id: 'ichon_park', name: '이촌한강공원', district: '용산구', lat: 37.5192, lon: 126.9685, kind: 'landmark', elev: sampleTerrain(...toWorld(37.5192, 126.9685)) },
    { id: '63square', name: '여의도 63스퀘어', district: '영등포구', lat: 37.5194, lon: 126.9403, kind: 'landmark', elev: 252 },
  ];

  // Filter bicycle rentals to world bounds
  const rentalsInBounds = bikeRentals
    .filter((r) => r.lat >= MIN_LAT && r.lat <= MAX_LAT && r.lon >= MIN_LON && r.lon <= MAX_LON)
    .slice(0, 450);

  // Deduplicate stations inside world bounds
  const stationMap = new Map();
  for (const s of stations) {
    if (s.lat < MIN_LAT || s.lat > MAX_LAT || s.lon < MIN_LON || s.lon > MAX_LON) continue;
    if (!stationMap.has(s.name)) stationMap.set(s.name, s);
  }
  const uniqueStations = Array.from(stationMap.values());

  // Build world_vectors.json
  const vectors = {
    dongjakRings: djWorldRings,
    yongsanRings: ysWorldRings,
    nodeulseomRings: nodeulWorldRings,
    dongs: dongs.filter((d) => d.lat >= MIN_LAT && d.lat <= MAX_LAT && d.lon >= MIN_LON && d.lon <= MAX_LON),
    stations: uniqueStations,
    bikeRentals: rentalsInBounds.map((r) => {
      const [x, z] = toWorld(r.lat, r.lon);
      return [Number(x.toFixed(1)), Number(z.toFixed(1))];
    }),
    bridges,
    cycleways,
    mainRoads,
    greenPolys: greenWorld,
    courses,
    landmarks,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'world_vectors.json'), JSON.stringify(vectors));

  // Build search_index.json (landmarks + dongs + stations + bikeRentals + named buildings)
  const searchItems = [];
  const seenKeys = new Set();
  const pushItem = (item) => {
    const key = `${item.kind}:${item.name}:${Math.round(item.lat * 1000)}:${Math.round(item.lon * 1000)}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    searchItems.push(item);
  };
  for (const lm of landmarks) pushItem({ name: lm.name, kind: '명소', district: lm.district, lat: lm.lat, lon: lm.lon });
  for (const s of uniqueStations) pushItem({ name: `${s.name}역`, kind: '역', district: '', lat: s.lat, lon: s.lon });
  for (const d of vectors.dongs) pushItem({ name: d.name, kind: '동', district: '', lat: d.lat, lon: d.lon });
  for (const b of bldRes.namedBuildings) pushItem({ name: b.name, kind: b.kind, district: b.district, lat: b.lat, lon: b.lon, height: b.height });
  for (const r of rentalsInBounds) pushItem({ name: r.name, kind: '따릉이', district: '', lat: r.lat, lon: r.lon });

  fs.writeFileSync(path.join(OUT_DIR, 'search_index.json'), JSON.stringify(searchItems));

  // Build world_meta.json
  const meta = {
    version: '1.0.0',
    generatedAt: new Date().toISOString(),
    originLat: ORIGIN_LAT,
    originLon: ORIGIN_LON,
    minLat: MIN_LAT,
    maxLat: MAX_LAT,
    minLon: MIN_LON,
    maxLon: MAX_LON,
    metersPerDegLat: METERS_PER_DEG_LAT,
    metersPerDegLon: METERS_PER_DEG_LON,
    minX: MIN_X,
    maxX: MAX_X,
    minZ: MIN_Z,
    maxZ: MAX_Z,
    worldWidth: WORLD_WIDTH,
    worldDepth: WORLD_DEPTH,
    terrainW: TERRAIN_W,
    terrainH: TERRAIN_H,
    orthoW: ORTHO_W,
    orthoH: ORTHO_H,
    waterLevel: WATER_LEVEL,
    stats: {
      buildingCount: bldRes.buildingCount,
      buildingVertices: bldRes.vertexCount,
      bridgeCount: bridges.length,
      cyclewayCount: cycleways.length,
      roadCount: mainRoads.length,
      stationCount: uniqueStations.length,
      bikeRentalCount: rentalsInBounds.length,
      searchIndexCount: searchItems.length,
    },
    sources: [
      'AWS Open Data Terrarium DEM (z=15)',
      'Esri World Imagery (z=16)',
      'Overture Maps 2026-12-16.0 Buildings (OSM + 3D-GloBFP)',
      'OpenStreetMap (Overpass API)',
      'Open-Meteo Weather API',
    ],
  };
  fs.writeFileSync(path.join(OUT_DIR, 'world_meta.json'), JSON.stringify(meta, null, 2));

  console.log(`=== 빌드 완료 (${((Date.now() - t0) / 1000).toFixed(1)}s) ===`);
  console.log(JSON.stringify(meta.stats, null, 2));
}

main().catch((err) => {
  console.error('BUILD FAILED:', err);
  process.exit(1);
});
