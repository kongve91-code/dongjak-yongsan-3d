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

const MIN_X = (MIN_LON - ORIGIN_LON) * METERS_PER_DEG_LON;
const MAX_X = (MAX_LON - ORIGIN_LON) * METERS_PER_DEG_LON;
const MIN_Z = -(MAX_LAT - ORIGIN_LAT) * METERS_PER_DEG_LAT;
const MAX_Z = -(MIN_LAT - ORIGIN_LAT) * METERS_PER_DEG_LAT;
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
// Geometry Utilities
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
      let bestD = 1e-4;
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
  if (fs.existsSync(cachePath) && fs.statSync(cachePath).size > 200) {
    console.log(`[cache] Loaded ${cacheName} (${(fs.statSync(cachePath).size / 1024).toFixed(1)} KB)`);
    return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  }
  const body = new URLSearchParams({ data: query }).toString();
  let lastErr;
  for (const mirror of OVERPASS_MIRRORS) {
    try {
      console.log(`[overpass] Fetching ${cacheName} from ${new URL(mirror).host}...`);
      const res = await fetchWithRetry(
        mirror,
        { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body },
        2,
        75000
      );
      const json = await res.json();
      if (!json.elements || json.elements.length === 0) throw new Error(`Empty elements`);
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
// 2. DEM Terrain (AWS Terrarium z=15)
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
  const tiles = new Map();
  await mapPool(coords, 12, async ([x, y]) => {
    tiles.set(`${x}_${y}`, await fetchTerrariumTile(z, x, y));
  });

  function sampleRawElev(lat, lon) {
    const tx = lonToTileX(lon, z) * 256;
    const ty = latToTileY(lat, z) * 256;
    const x0 = Math.floor(tx), y0 = Math.floor(ty);
    const fx = tx - x0, fy = ty - y0;
    const px = (gx, gy) => {
      const tileX = Math.floor(gx / 256), tileY = Math.floor(gy / 256);
      const lx = Math.max(0, Math.min(255, gx - tileX * 256));
      const ly = Math.max(0, Math.min(255, gy - tileY * 256));
      const png = tiles.get(`${tileX}_${tileY}`);
      if (!png) return 10;
      const idx = (ly * png.width + lx) * 4;
      return png.data[idx] * 256 + png.data[idx + 1] + png.data[idx + 2] / 256 - 32768;
    };
    return (px(x0, y0) * (1 - fx) + px(x0 + 1, y0) * fx) * (1 - fy) + (px(x0, y0 + 1) * (1 - fx) + px(x0 + 1, y0 + 1) * fx) * fy;
  }

  const grid = new Float32Array(TERRAIN_W * TERRAIN_H);
  const waterMask = new Uint8Array(TERRAIN_W * TERRAIN_H);
  const waterWorld = waterPolys.map((p) => {
    const outer = p.outer.map(([la, lo]) => toWorld(la, lo));
    return { outer, inners: p.inners.map((r) => r.map(([la, lo]) => toWorld(la, lo))), bbox: ringBounds(outer) };
  });
  const nodeulWorld = nodeulseomRings.map((r) => {
    const wr = r.map(([la, lo]) => toWorld(la, lo));
    return { ring: wr, bbox: ringBounds(wr) };
  });
  const [nCenterX, nCenterZ] = toWorld(37.5176, 126.9580);

  const isNodeulseom = (x, z) => {
    for (const nw of nodeulWorld) {
      if (x >= nw.bbox[0] && x <= nw.bbox[2] && z >= nw.bbox[1] && z <= nw.bbox[3] && pointInRing(x, z, nw.ring)) return true;
    }
    return false;
  };
  const isInWater = (x, z) => {
    if (isNodeulseom(x, z)) return false;
    for (const w of waterWorld) {
      if (x < w.bbox[0] || x > w.bbox[2] || z < w.bbox[1] || z > w.bbox[3]) continue;
      if (pointInRing(x, z, w.outer)) {
        if (!w.inners.some((inn) => pointInRing(x, z, inn))) return true;
      }
    }
    return false;
  };

  for (let iy = 0; iy < TERRAIN_H; iy++) {
    const lat = MAX_LAT - (iy / (TERRAIN_H - 1)) * (MAX_LAT - MIN_LAT);
    for (let ix = 0; ix < TERRAIN_W; ix++) {
      const lon = MIN_LON + (ix / (TERRAIN_W - 1)) * (MAX_LON - MIN_LON);
      const [wx, wz] = toWorld(lat, lon);
      let elev = sampleRawElev(lat, lon);
      if (!Number.isFinite(elev) || elev < -20 || elev > 500) elev = 10;
      const idx = iy * TERRAIN_W + ix;
      grid[idx] = elev;
      if (isInWater(wx, wz)) waterMask[idx] = 1;
    }
  }

  const rawCopy = new Float32Array(grid);
  for (let iy = 0; iy < TERRAIN_H; iy++) {
    for (let ix = 0; ix < TERRAIN_W; ix++) {
      const idx = iy * TERRAIN_W + ix;
      if (waterMask[idx] === 1) {
        let nearLand = false, minD = 9;
        for (let dy = -2; dy <= 2; dy++) {
          const ny = iy + dy; if (ny < 0 || ny >= TERRAIN_H) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = ix + dx; if (nx < 0 || nx >= TERRAIN_W) continue;
            if (waterMask[ny * TERRAIN_W + nx] === 0) {
              nearLand = true;
              minD = Math.min(minD, Math.hypot(dx, dy));
            }
          }
        }
        grid[idx] = nearLand && minD <= 1.5 ? Math.min(rawCopy[idx], 4.2) : 3.2;
      } else {
        const wx = MIN_X + (ix / (TERRAIN_W - 1)) * WORLD_WIDTH;
        const wz = MIN_Z + (iy / (TERRAIN_H - 1)) * WORLD_DEPTH;
        if (Math.hypot((wx - nCenterX) / 280, (wz - nCenterZ) / 95) < 0.85 && grid[idx] < 13.5) {
          grid[idx] = Math.max(grid[idx], 14.5);
        }
      }
    }
  }

  fs.writeFileSync(path.join(OUT_DIR, 'terrain.f32'), Buffer.from(grid.buffer, grid.byteOffset, grid.byteLength));
  console.log(`[dem] Wrote terrain.f32 (${(grid.byteLength / 1024).toFixed(1)} KB)`);

  function sampleTerrain(x, z) {
    const u = Math.max(0, Math.min(1, (x - MIN_X) / WORLD_WIDTH));
    const v = Math.max(0, Math.min(1, (z - MIN_Z) / WORLD_DEPTH));
    const gx = u * (TERRAIN_W - 1), gy = v * (TERRAIN_H - 1);
    const ix = Math.min(TERRAIN_W - 2, Math.floor(gx));
    const iy = Math.min(TERRAIN_H - 2, Math.floor(gy));
    const fx = gx - ix, fy = gy - iy;
    return (
      (grid[iy * TERRAIN_W + ix] * (1 - fx) + grid[iy * TERRAIN_W + ix + 1] * fx) * (1 - fy) +
      (grid[(iy + 1) * TERRAIN_W + ix] * (1 - fx) + grid[(iy + 1) * TERRAIN_W + ix + 1] * fx) * fy
    );
  }
  return { grid, sampleTerrain };
}

// =========================================================================
// 3. Aerial Ortho (Esri z=16)
// =========================================================================
async function buildHdAerialOrthoZ17() {
  const westPath = path.join(OUT_DIR, 'aerial_ortho_west.jpg');
  const eastPath = path.join(OUT_DIR, 'aerial_ortho_east.jpg');
  if (
    fs.existsSync(westPath) && fs.statSync(westPath).size > 800000 &&
    fs.existsSync(eastPath) && fs.statSync(eastPath).size > 800000
  ) {
    console.log(
      `[ortho-z17] Reusing west (${(fs.statSync(westPath).size / 1024 / 1024).toFixed(2)} MB) & east (${(fs.statSync(eastPath).size / 1024 / 1024).toFixed(2)} MB)`
    );
    return;
  }

  const z = 17;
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
  console.log(`[ortho-z17] Downloading/reading ${coords.length} Esri z=17 tiles (${cols}x${rows})...`);

  const mosaicW = cols * 256;
  const mosaicH = rows * 256;
  const mosaicBuf = Buffer.alloc(mosaicW * mosaicH * 3, 128);
  let done = 0;

  await mapPool(coords, 16, async ([x, y]) => {
    const dir = path.join(CACHE_DIR, 'esri', String(z), String(x));
    fs.mkdirSync(dir, { recursive: true });
    const fp = path.join(dir, `${y}.jpg`);
    let jpg;
    if (fs.existsSync(fp) && fs.statSync(fp).size > 600) {
      jpg = fs.readFileSync(fp);
    } else {
      const res = await fetchWithRetry(
        `https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
        {},
        4,
        20000
      );
      jpg = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(fp, jpg);
    }
    const { data, info } = await sharp(jpg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const ox = (x - xMin) * 256;
    const oy = (y - yMin) * 256;
    const copyW = Math.min(256, info.width);
    const copyH = Math.min(256, info.height);
    for (let ry = 0; ry < copyH; ry++) {
      data.copy(mosaicBuf, ((oy + ry) * mosaicW + ox) * 3, ry * info.width * 3, ry * info.width * 3 + copyW * 3);
    }
    done++;
    if (done % 400 === 0 || done === coords.length) {
      console.log(`[ortho-z17]   tiles ${done}/${coords.length}`);
    }
  });

  const TILE_W = 4096;
  const TILE_H = 5632;
  const midLon = (MIN_LON + MAX_LON) * 0.5;

  const writeHalf = async (lon0, lon1, outPath, label) => {
    const outBuf = Buffer.alloc(TILE_W * TILE_H * 3);
    const srcLeft = (lonToTileX(lon0, z) - xMin) * 256;
    const srcSpanX = (lonToTileX(lon1, z) - xMin) * 256 - srcLeft;
    const colSrcX = new Int32Array(TILE_W);
    for (let ox = 0; ox < TILE_W; ox++) {
      colSrcX[ox] = Math.max(0, Math.min(mosaicW - 1, Math.round(srcLeft + (ox / (TILE_W - 1)) * srcSpanX)));
    }
    for (let oy = 0; oy < TILE_H; oy++) {
      const lat = MAX_LAT - (oy / (TILE_H - 1)) * (MAX_LAT - MIN_LAT);
      const sy = Math.max(0, Math.min(mosaicH - 1, Math.round((latToTileY(lat, z) - yMin) * 256)));
      const srcRow = sy * mosaicW;
      const dstRow = oy * TILE_W;
      for (let ox = 0; ox < TILE_W; ox++) {
        const si = (srcRow + colSrcX[ox]) * 3;
        const di = (dstRow + ox) * 3;
        outBuf[di] = mosaicBuf[si];
        outBuf[di + 1] = mosaicBuf[si + 1];
        outBuf[di + 2] = mosaicBuf[si + 2];
      }
    }
    await sharp(outBuf, { raw: { width: TILE_W, height: TILE_H, channels: 3 } })
      .jpeg({ quality: 84, mozjpeg: true })
      .toFile(outPath);
    console.log(`[ortho-z17] Wrote ${label} (${(fs.statSync(outPath).size / 1024 / 1024).toFixed(2)} MB)`);
  };

  await writeHalf(MIN_LON, midLon, westPath, 'aerial_ortho_west.jpg');
  await writeHalf(midLon, MAX_LON, eastPath, 'aerial_ortho_east.jpg');
}

async function buildAerialOrtho() {
  const outPath = path.join(OUT_DIR, 'aerial_ortho.jpg');
  const out2kPath = path.join(OUT_DIR, 'aerial_ortho_2k.jpg');
  const ensure2k = async () => {
    if (!fs.existsSync(out2kPath) || fs.statSync(out2kPath).size < 200000) {
      await sharp(outPath)
        .resize(2048, 1832, { kernel: sharp.kernel.lanczos3 })
        .jpeg({ quality: 84, mozjpeg: true })
        .toFile(out2kPath);
      console.log(`[ortho] Wrote aerial_ortho_2k.jpg (${(fs.statSync(out2kPath).size / 1024 / 1024).toFixed(2)} MB)`);
    } else {
      console.log(`[ortho] Reusing aerial_ortho_2k.jpg (${(fs.statSync(out2kPath).size / 1024 / 1024).toFixed(2)} MB)`);
    }
  };
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 500000) {
    console.log(`[ortho] Reusing aerial_ortho.jpg (${(fs.statSync(outPath).size / 1024 / 1024).toFixed(2)} MB)`);
    await ensure2k();
    await buildHdAerialOrthoZ17();
    return;
  }
  const z = 16;
  const xMin = Math.floor(lonToTileX(MIN_LON, z));
  const xMax = Math.floor(lonToTileX(MAX_LON, z));
  const yMin = Math.floor(latToTileY(MAX_LAT, z));
  const yMax = Math.floor(latToTileY(MIN_LAT, z));
  const cols = xMax - xMin + 1, rows = yMax - yMin + 1;
  const coords = [];
  for (let y = yMin; y <= yMax; y++) for (let x = xMin; x <= xMax; x++) coords.push([x, y]);
  const mosaicW = cols * 256, mosaicH = rows * 256;
  const mosaicBuf = Buffer.alloc(mosaicW * mosaicH * 3, 128);
  await mapPool(coords, 16, async ([x, y]) => {
    const dir = path.join(CACHE_DIR, 'esri', String(z), String(x));
    fs.mkdirSync(dir, { recursive: true });
    const fp = path.join(dir, `${y}.jpg`);
    let jpg;
    if (fs.existsSync(fp) && fs.statSync(fp).size > 800) jpg = fs.readFileSync(fp);
    else {
      const res = await fetchWithRetry(`https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`, {}, 4, 20000);
      jpg = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(fp, jpg);
    }
    const { data, info } = await sharp(jpg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const ox = (x - xMin) * 256, oy = (y - yMin) * 256;
    for (let ry = 0; ry < Math.min(256, info.height); ry++) {
      data.copy(mosaicBuf, ((oy + ry) * mosaicW + ox) * 3, ry * info.width * 3, ry * info.width * 3 + Math.min(256, info.width) * 3);
    }
  });
  const outBuf = Buffer.alloc(ORTHO_W * ORTHO_H * 3);
  const srcLeft = (lonToTileX(MIN_LON, z) - xMin) * 256;
  const srcSpanX = (lonToTileX(MAX_LON, z) - xMin) * 256 - srcLeft;
  const colSrcX = new Int32Array(ORTHO_W);
  for (let ox = 0; ox < ORTHO_W; ox++) colSrcX[ox] = Math.max(0, Math.min(mosaicW - 1, Math.round(srcLeft + (ox / (ORTHO_W - 1)) * srcSpanX)));
  for (let oy = 0; oy < ORTHO_H; oy++) {
    const lat = MAX_LAT - (oy / (ORTHO_H - 1)) * (MAX_LAT - MIN_LAT);
    const sy = Math.max(0, Math.min(mosaicH - 1, Math.round((latToTileY(lat, z) - yMin) * 256)));
    for (let ox = 0; ox < ORTHO_W; ox++) {
      const si = (sy * mosaicW + colSrcX[ox]) * 3, di = (oy * ORTHO_W + ox) * 3;
      outBuf[di] = mosaicBuf[si]; outBuf[di + 1] = mosaicBuf[si + 1]; outBuf[di + 2] = mosaicBuf[si + 2];
    }
  }
  await sharp(outBuf, { raw: { width: ORTHO_W, height: ORTHO_H, channels: 3 } }).jpeg({ quality: 86, mozjpeg: true }).toFile(outPath);
  console.log(`[ortho] Wrote aerial_ortho.jpg (${(fs.statSync(outPath).size / 1024 / 1024).toFixed(2)} MB)`);
  await ensure2k();
}

// =========================================================================
// 4. Overture Maps Places (Floor/OSM Supplement)
// =========================================================================
class NodeHttpSource {
  constructor(url) { this.url = url; }
  getKey() { return this.url; }
  async getBytes(offset, length) {
    const res = await fetchWithRetry(this.url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } }, 4, 25000);
    return { data: await res.arrayBuffer() };
  }
}

async function loadOverturePlacesInBbox() {
  const cachePath = path.join(CACHE_DIR, 'overture_places_bbox.json');
  if (fs.existsSync(cachePath) && fs.statSync(cachePath).size > 100000) {
    console.log(`[cache] Loaded overture_places_bbox.json`);
    return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  }
  console.log('[places] Extracting Overture 2026-12-16.0 places.pmtiles...');
  const pm = new PMTiles(new NodeHttpSource('https://tiles.overturemaps.org/2026-12-16.0/places.pmtiles'));
  const z = 14;
  const xMin = Math.floor(lonToTileX(MIN_LON, z));
  const xMax = Math.floor(lonToTileX(MAX_LON, z));
  const yMin = Math.floor(latToTileY(MAX_LAT, z));
  const yMax = Math.floor(latToTileY(MIN_LAT, z));
  const coords = [];
  for (let y = yMin; y <= yMax; y++) for (let x = xMin; x <= xMax; x++) coords.push([x, y]);

  const out = [];
  await mapPool(coords, 6, async ([tx, ty]) => {
    const t = await pm.getZxy(z, tx, ty);
    if (!t?.data) return;
    let buf = Buffer.from(t.data);
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
    const vt = new VectorTile(new PbfReader(buf));
    const layer = vt.layers.place;
    if (!layer) return;
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      const p = f.properties || {};
      const nm = String(p['@name'] || '').trim();
      if (!nm || !/[가-힣]/.test(nm)) continue;
      const [lon, lat] = f.toGeoJSON(tx, ty, z).geometry.coordinates;
      if (lat < MIN_LAT || lat > MAX_LAT || lon < MIN_LON || lon > MAX_LON) continue;
      const addr = String(p.addresses || '');
      let fl = 0;
      const mB = addr.match(/(?:지하\s*|B)(\d+)/i);
      const mF = addr.match(/(\d+)\s*(?:층|F)\b/i);
      if (mB) fl = -Math.min(5, Math.max(1, parseInt(mB[1], 10)));
      else if (mF) fl = Math.min(30, Math.max(1, parseInt(mF[1], 10)));
      out.push({ n: nm, cat: String(p.basic_category || ''), fl, la: +lat.toFixed(6), lo: +lon.toFixed(6) });
    }
  });
  fs.writeFileSync(cachePath, JSON.stringify(out));
  console.log(`[places] Saved overture_places_bbox.json: ${out.length} Korean places`);
  return out;
}

// =========================================================================
// 5. Category Styling & Floor/Address Parsers
// =========================================================================
const CAT_TABLE = [
  { name: '한식', bg: '#b91c1c', fg: '#ffffff', match: /한식|백반|국밥|설렁탕|갈비|삼겹|곱창|찌개|냉면|칼국수|김밥|분식|국수|떡볶이|죽|해장국/ },
  { name: '중식·일식·아시안', bg: '#9a3412', fg: '#fef3c7', match: /중식|중국|짜장|짬뽕|일식|스시|초밥|라멘|돈까스|우동|베트남|태국|인도|마라/ },
  { name: '양식·치킨·패스트푸드', bg: '#c2410c', fg: '#ffffff', match: /양식|파스타|피자|버거|치킨|호프|패스트푸드|샌드위치|스테이크|restaurant|casual_eatery/ },
  { name: '카페·디저트', bg: '#451a03', fg: '#fde68a', match: /카페|커피|디저트|찻집|빙수|아이스크림|마카롱|cafe|coffee_shop/ },
  { name: '베이커리', bg: '#78350f', fg: '#fef08a', match: /빵|베이커리|제과|떡|도넛|케이크|bakery/ },
  { name: '주점·바', bg: '#4c1d95', fg: '#f5d0fe', match: /주점|술집|포차|이자카야|와인|맥주|bar|pub/ },
  { name: '편의점', bg: '#0369a1', fg: '#e0f2fe', match: /편의점|convenience_store/ },
  { name: '마트·슈퍼', bg: '#15803d', fg: '#f0fdf4', match: /슈퍼|마트|식료품|청과|정육|수산|반찬|grocery|food_and_beverage/ },
  { name: '약국', bg: '#059669', fg: '#ffffff', match: /약국|pharmacy/ },
  { name: '병원·의원', bg: '#0284c7', fg: '#f0f9ff', match: /병원|의원|치과|한의원|내과|외과|피부|안과|보건|의료|clinic|hospital|dental|medical/ },
  { name: '미용·네일·뷰티', bg: '#9d174d', fg: '#fce7f3', match: /미용|헤어|네일|피부관리|에스테틱|뷰티|이용원|이발|beauty|salon/ },
  { name: '부동산', bg: '#0f766e', fg: '#fefce8', match: /부동산|공인중개|real_estate/ },
  { name: '금융·은행', bg: '#1e3a8a', fg: '#ffffff', match: /은행|증권|보험|금융|금고|신협|bank|finance/ },
  { name: '학원·교육', bg: '#1d4ed8', fg: '#e0e7ff', match: /학원|교습|독서실|스터디|유치원|어린이집|학교|education|tutor/ },
  { name: '헬스·스포츠', bg: '#0f172a', fg: '#38bdf8', match: /헬스|피트니스|필라테스|요가|골프|당구|볼링|스포츠|gym|fitness/ },
  { name: '패션·잡화', bg: '#334155', fg: '#f8fafc', match: /의류|패션|신발|가방|액세서리|안경|시계|꽃|서점|문구|소품|fashion|shopping|apparel/ },
  { name: '세탁·수리·생활', bg: '#374151', fg: '#e5e7eb', match: /세탁|수선|열쇠|철물|인테리어|자동차|정비|주유|사진|인쇄|꽃집|반려|동물/ },
  { name: '숙박', bg: '#312e81', fg: '#e0e7ff', match: /호텔|모텔|게스트하우스|숙박|펜션|hotel|lodging/ },
  { name: '종교·공공·문화', bg: '#57534e', fg: '#fafaf9', match: /교회|성당|사찰|절|박물관|도서관|미술관|극장|church|temple|museum/ },
  { name: '상가', bg: '#1e293b', fg: '#f1f5f9', match: /.*/ },
];

function classifyStoreCat(c1, c2, c3, name) {
  const hay = `${name} ${c3} ${c2} ${c1}`;
  for (let i = 0; i < CAT_TABLE.length; i++) {
    if (CAT_TABLE[i].match.test(hay)) return i;
  }
  return CAT_TABLE.length - 1;
}

function parseFloorInt(flStr, hoStr = '', nameStr = '') {
  const s = `${flStr} ${hoStr}`.trim();
  if (s) {
    const mB = s.match(/(?:지하|B)\s*(\d+)/i);
    if (mB) return -Math.min(5, Math.max(1, parseInt(mB[1], 10)));
    const mN = s.match(/^-?\d+$/);
    if (mN) {
      const n = parseInt(s, 10);
      if (n !== 0 && n >= -5 && n <= 40) return n;
    }
    const mF = s.match(/(\d+)\s*(?:층|F)/i);
    if (mF) return Math.min(40, Math.max(1, parseInt(mF[1], 10)));
  }
  if (/지하/.test(nameStr)) return -1;
  return 0; // unknown -> default 1F
}

function parseRoadKeyFromAddr(rdAddr) {
  // Matches e.g. "서울특별시 동작구 여의대방로24다길 40", "서울특별시 용산구 회나무로13가길 25-1"
  const m = String(rdAddr || '').match(/(동작구|용산구|영등포구|관악구|서초구|중구|마포구)\s+([가-힣0-9]+(?:대로|로|길))\s+(\d+(?:-\d+)?)/);
  if (!m) return null;
  return { sgg: m[1], rd: m[2].trim(), rno: m[3] };
}

function normalizeStoreName(n) {
  return String(n || '').toLowerCase().replace(/[\s()_\-·,.점지점]/g, '').slice(0, 16);
}

const LANDMARK_HEIGHT_OVERRIDES = [
  { key: '63스퀘어', height: 252 }, { key: '63빌딩', height: 252 },
  { key: '파크원 타워1', height: 322 }, { key: 'NH금융타워', height: 256 },
  { key: 'Three IFC', height: 283 }, { key: 'One IFC', height: 185 }, { key: 'Two IFC', height: 176 },
  { key: 'Conrad Seoul', height: 199 }, { key: '전경련회관', height: 246 },
  { key: '래미안 첼리투스', height: 201 }, { key: '첼리투스', height: 195 },
  { key: '드래곤시티', height: 150 }, { key: '아모레퍼시픽', height: 110 },
  { key: '하이브', height: 85 }, { key: 'HYBE', height: 85 },
  { key: 'LS용산타워', height: 115 }, { key: 'LG유플러스', height: 95 },
  { key: '용산푸르지오써밋', height: 150 }, { key: '센트럴파크 해링턴', height: 148 },
];

const BESPOKE_EXCLUSIONS = [{ lat: 37.5512, lon: 126.9882, radius: 42 }];

function classifyBuildingStyle(props, reg, height, nameStr = '', gf = 1) {
  const usg = `${reg?.usg || ''} ${reg?.eusg || ''}`;
  const cls = String(props.class || '').toLowerCase();
  const sub = String(props.subtype || '').toLowerCase();
  const nm = `${nameStr} ${props['@name'] || ''} ${reg?.bn || ''}`;

  // Style 7: Signature Landmark Curtain Walls (63 Square Golden Glass / Parc1 Crimson Steel!)
  if (/63스퀘어|63빌딩/i.test(nm) && height >= 80) return 7;
  if (/파크원|parc\s*1|nh금융타워/i.test(nm) && height >= 120) return 7;

  if (usg.includes('업무시설') || usg.includes('숙박시설') || sub === 'commercial' || cls === 'office' || nm.includes('타워') || nm.includes('빌딩') || nm.includes('호텔') || /ifc|콘래드/i.test(nm)) {
    return height >= 36 ? 2 : 1; // 2=tall glass office, 1=commercial show-window
  }
  if (usg.includes('근린생활') || usg.includes('판매시설') || cls === 'retail' || cls === 'commercial' || /더현대/i.test(nm)) {
    return 1; // neighborhood shop building (1F storefront show-window!)
  }
  if (usg.includes('교육') || usg.includes('의료') || usg.includes('종교') || usg.includes('문화') || usg.includes('노유자') || sub === 'civic' || sub === 'education' || cls === 'school' || cls === 'church' || cls === 'hospital' || /국회의사당|박물관|기념관/i.test(nm)) {
    return 4; // civic/campus/hospital/religious
  }
  const isApt =
    usg.includes('아파트') ||
    cls === 'apartments' ||
    nm.includes('아파트') ||
    /^\d{3}동?$/.test(nm.trim()) ||
    /(래미안|자이|아크로|푸르지오|힐스테이트|아이파크|브라이튼|첼리투스|트럼프|리버하임|센트레빌|더샵|롯데캐슬|이편한|e편한|신동아|쌍용|한가람|시범)/.test(nm) ||
    (usg.includes('공동주택') && height >= 20);
  if (isApt) {
    const isPremium =
      /(래미안|자이|아크로|푸르지오|힐스테이트|아이파크|브라이튼|첼리투스|트럼프|리버하임|센트레빌|더샵|롯데캐슬|이편한|e편한)/i.test(nm) ||
      gf >= 22 ||
      (reg?.yr || 0) >= 2006;
    return isPremium ? 6 : 3; // 6=premium two-tone Raemian/brand tower, 3=classic slab apt
  }
  if (usg.includes('단독주택') && (reg?.gf || 2) <= 2) {
    return 5; // low-rise detached Korean house
  }
  if (height >= 32) return 3;
  return 0; // brick villa / multi-family
}

function normalizeComplexName(rawName) {
  let s = String(rawName || '').trim();
  if (!s) return '';
  if (/(래미안|자이|아크로|푸르지오|힐스테이트|아이파크|브라이튼|첼리투스|트럼프|리버하임|파크|팰리스|센트레빌|롯데캐슬|더샵|이편한|e편한|캐슬|타워|빌|시티|하이츠)/.test(s)) {
    s = s.replace(/아파트$/, '');
  }
  return s.trim();
}

function normalizeDongSuffix(rawDong) {
  const s = String(rawDong || '').trim().replace(/^제/, '');
  if (!s) return '';
  if (/^\d+$/.test(s)) return `${s}동`;
  if (/^\d+동$/.test(s)) return s;
  if (/^[A-Za-z]$/.test(s)) return `${s.toUpperCase()}동`;
  if (/^[A-Za-z]동$/i.test(s)) return `${s[0].toUpperCase()}동`;
  return '';
}

function parseMeters(v) {
  if (v === null || v === undefined) return 0;
  const m = String(v).match(/-?\d+(?:\.\d+)?/);
  return m ? parseFloat(m[0]) : 0;
}

function classifyRoofType(reg, style, groundFloors, areaM2) {
  const rf = `${reg?.rf || ''}`;
  if (groundFloors >= 7 || style === 2 || style === 3) return 2; // rooftop penthouse
  if (rf.includes('기와') || rf.includes('슬레이트') || rf.includes('경사') || (style === 5 && areaM2 < 240)) return 1; // hipped/pitched
  return 0; // flat slab
}

// =========================================================================
// 6. Buildings + Registry + Full Store Fusion!
// =========================================================================
async function buildBuildingsAndStores(dongjakRings, yongsanRings, yeouidoRings, osmBpJson, sampleTerrain, semasStores, bldRegistry, overturePlaces) {
  // Load cached Overture raw footprints
  const cacheBin = path.join(CACHE_DIR, 'overture_raw_features.json');
  let rawBuildings = [];
  let rawParts = [];
  if (fs.existsSync(cacheBin) && fs.statSync(cacheBin).size > 100000) {
    console.log(`[buildings] Loading cached Overture footprints...`);
    const cached = JSON.parse(fs.readFileSync(cacheBin, 'utf8'));
    rawBuildings = cached.buildings;
    rawParts = cached.parts;
  } else {
    throw new Error('Missing .cache/overture_raw_features.json — please keep cache or fetch Overture buildings.');
  }

  const djWorld = dongjakRings.map((r) => {
    const wr = r.map(([la, lo]) => toWorld(la, lo));
    return { ring: wr, bbox: ringBounds(wr) };
  });
  const ysWorld = yongsanRings.map((r) => {
    const wr = r.map(([la, lo]) => toWorld(la, lo));
    return { ring: wr, bbox: ringBounds(wr) };
  });
  const ydWorld = yeouidoRings.map((r) => {
    const wr = r.map(([la, lo]) => toWorld(la, lo));
    return { ring: wr, bbox: ringBounds(wr) };
  });
  const inDistrict = (x, z, list) => {
    for (const d of list) {
      if (x >= d.bbox[0] && x <= d.bbox[2] && z >= d.bbox[1] && z <= d.bbox[3] && pointInRing(x, z, d.ring)) return true;
    }
    return false;
  };
  const minDistToPolygonList = (x, z, list) => {
    let bestSq = Infinity;
    for (const d of list) {
      const dx = Math.max(d.bbox[0] - x, 0, x - d.bbox[2]);
      const dz = Math.max(d.bbox[1] - z, 0, z - d.bbox[3]);
      if (dx * dx + dz * dz > bestSq) continue;
      const r = d.ring;
      for (let i = 0; i < r.length - 1; i += 2) {
        const sq = pointToSegDistSq(x, z, r[i][0], r[i][1], r[Math.min(r.length - 1, i + 2)][0], r[Math.min(r.length - 1, i + 2)][1]);
        if (sq < bestSq) bestSq = sq;
      }
    }
    return Math.sqrt(bestSq);
  };

  // Extract OSM residential apartment complexes & exact OSM building:part / named buildings!
  const complexes = [];
  const osmBuildingParts = [];
  const osmRichBuildings = [];
  const osmExactGrid = new Map();
  const OSM_CELL = 25;

  const indexOsmExact = (wRing, id) => {
    const bb = ringBounds(wRing);
    const gx0 = Math.floor(bb[0] / OSM_CELL), gx1 = Math.floor(bb[2] / OSM_CELL);
    const gz0 = Math.floor(bb[1] / OSM_CELL), gz1 = Math.floor(bb[3] / OSM_CELL);
    const item = { ring: wRing, bbox: bb, id };
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const k = `${gx}_${gz}`;
        let arr = osmExactGrid.get(k);
        if (!arr) { arr = []; osmExactGrid.set(k, arr); }
        arr.push(item);
      }
    }
  };

  for (const el of osmBpJson?.elements || []) {
    const t = el.tags || {};
    const nm = (t['name:ko'] || t.name || '').trim();
    if (t.landuse === 'residential' && nm) {
      let rings = [];
      if (el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 4) {
        rings = [el.geometry.map((p) => toWorld(p.lat, p.lon))];
      } else if (el.type === 'relation' && Array.isArray(el.members)) {
        const segs = el.members
          .filter((m) => m.type === 'way' && m.role !== 'inner' && Array.isArray(m.geometry))
          .map((m) => m.geometry.map((p) => [p.lat, p.lon]));
        rings = stitchSegmentsToRings(segs).map((r) => r.map(([la, lo]) => toWorld(la, lo)));
      }
      for (const wr of rings) {
        if (wr.length < 4) continue;
        const area = Math.abs(ringAreaSigned(wr));
        if (area < 900) continue;
        complexes.push({
          rawName: nm,
          cleanName: normalizeComplexName(nm),
          ring: wr,
          bbox: ringBounds(wr),
          area,
          bIds: [],
          parcelKey: null,
          road: '',
          roadNo: '',
          dong: '',
          lot: '',
          sgg: '',
        });
      }
      continue;
    }

    if (el.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 4) {
      const geoLonLat = el.geometry.map((p) => [p.lon, p.lat]);
      const wRing = el.geometry.map((p) => toWorld(p.lat, p.lon));
      const h = parseMeters(t.height);
      const minH = parseMeters(t.min_height || t['building:min_height']) || parseMeters(t['building:min_level']) * 3.3;
      const lv = parseMeters(t['building:levels']);
      const featObj = {
        id: `osm_${el.id}`,
        ring: geoLonLat,
        wRing,
        props: {
          '@name': nm || null,
          height: h > 0 ? h : null,
          min_height: minH > 0 ? minH : null,
          num_floors: lv > 0 ? Math.round(lv) : null,
          class: t.building === 'apartments' ? 'apartments' : t.building === 'office' ? 'office' : t.building === 'commercial' ? 'commercial' : t.building || null,
          subtype: t.building === 'apartments' ? 'residential' : t.building === 'office' ? 'commercial' : null,
          src: 'OpenStreetMap',
        },
      };
      if (t['building:part'] && t['building:part'] !== 'no') {
        osmBuildingParts.push({ ...featObj, isPart: true, isOsmFresh: true });
        indexOsmExact(wRing, featObj.id);
      } else if (t.building) {
        osmRichBuildings.push({ ...featObj, isPart: false, isOsmFresh: true });
        indexOsmExact(wRing, featObj.id);
      }
    }
  }
  complexes.sort((a, b) => a.area - b.area); // smallest/most specific complex wins on overlap
  console.log(`[osm-v3] Complexes=${complexes.length}, building:part=${osmBuildingParts.length}, richBuildings=${osmRichBuildings.length}`);

  // Also index Overture OSM footprints so zenodo ML boxes overlapping real OSM buildings are dropped!
  for (const b of rawBuildings) {
    if (b.props.src === 'OpenStreetMap') {
      const wRing = b.ring.map(([lon, lat]) => toWorld(lat, lon));
      indexOsmExact(wRing, b.id);
    }
  }
  const overlapsRealOsm = (cx, cz) => {
    const gx = Math.floor(cx / OSM_CELL), gz = Math.floor(cz / OSM_CELL);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = osmExactGrid.get(`${gx + dx}_${gz + dz}`);
        if (!arr) continue;
        for (const it of arr) {
          if (cx >= it.bbox[0] && cx <= it.bbox[2] && cz >= it.bbox[1] && cz <= it.bbox[3] && pointInRing(cx, cz, it.ring)) {
            return true;
          }
        }
      }
    }
    return false;
  };

  // Build spatial grid of all fresh + Overture building:parts to cleanly suppress redundant podium parents
  const mergedParts = [...osmBuildingParts];
  const partCellSet = new Map();
  const seenPartKey = new Set();
  for (const mp of osmBuildingParts) {
    const [clon, clat] = ringCentroid(mp.ring);
    const [cx, cz] = toWorld(clat, clon);
    seenPartKey.add(`${Math.round(cx / 3)}_${Math.round(cz / 3)}_${Math.round(mp.props.height || 0)}`);
    const pk = `${Math.floor(cx / 40)}_${Math.floor(cz / 40)}`;
    let pa = partCellSet.get(pk);
    if (!pa) { pa = []; partCellSet.set(pk, pa); }
    pa.push({ cx, cz, h: mp.props.height || (mp.props.num_floors ? mp.props.num_floors * 3.3 : 12) });
  }
  for (const pt of rawParts) {
    const [clon, clat] = ringCentroid(pt.ring);
    const [cx, cz] = toWorld(clat, clon);
    const ph = pt.props.height || (pt.props.num_floors ? pt.props.num_floors * 3.3 : 12);
    const dk = `${Math.round(cx / 3)}_${Math.round(cz / 3)}_${Math.round(ph)}`;
    if (seenPartKey.has(dk)) continue;
    mergedParts.push({ ...pt, isPart: true });
    const pk = `${Math.floor(cx / 40)}_${Math.floor(cz / 40)}`;
    let pa = partCellSet.get(pk);
    if (!pa) { pa = []; partCellSet.set(pk, pa); }
    pa.push({ cx, cz, h: ph });
  }

  const allCandidates = [...mergedParts];
  const seenOsmBld = new Set();
  for (const ob of osmRichBuildings) {
    const [clon, clat] = ringCentroid(ob.ring);
    const [cx, cz] = toWorld(clat, clon);
    seenOsmBld.add(`${Math.round(cx / 4)}_${Math.round(cz / 4)}`);
    allCandidates.push(ob);
  }

  let zenodoDropped = 0;
  let parentSuppressed = 0;
  const parentIdsWithParts = new Set();
  for (const pt of rawParts) if (pt.parentId) parentIdsWithParts.add(pt.parentId);

  for (const b of rawBuildings) {
    const [clon, clat] = ringCentroid(b.ring);
    const [cx, cz] = toWorld(clat, clon);

    // Drop duplicate Overture copy if fresh OSM building already present at same centroid
    if (b.props.src === 'OpenStreetMap' && seenOsmBld.has(`${Math.round(cx / 4)}_${Math.round(cz / 4)}`)) {
      continue;
    }
    // Drop coarse ML zenodo bounding box if it overlaps ANY real OpenStreetMap building!
    if (b.props.src && b.props.src.includes('zenodo') && overlapsRealOsm(cx, cz)) {
      zenodoDropped++;
      continue;
    }
    if (b.props.has_parts) {
      if (parentIdsWithParts.has(b.id.split('#')[0])) {
        parentSuppressed++;
        continue;
      }
      const wRing = b.ring.map(([lon, lat]) => toWorld(lat, lon));
      const bb = ringBounds(wRing);
      const gx0 = Math.floor(bb[0] / 40), gx1 = Math.floor(bb[2] / 40);
      const gz0 = Math.floor(bb[1] / 40), gz1 = Math.floor(bb[3] / 40);
      let insideParts = 0, maxPartH = 0;
      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const pa = partCellSet.get(`${gx}_${gz}`);
          if (!pa) continue;
          for (const pp of pa) {
            if (pp.cx >= bb[0] && pp.cx <= bb[2] && pp.cz >= bb[1] && pp.cz <= bb[3] && pointInRing(pp.cx, pp.cz, wRing)) {
              insideParts++;
              if (pp.h > maxPartH) maxPartH = pp.h;
            }
          }
        }
      }
      const parentH = b.props.height || (b.props.num_floors ? b.props.num_floors * 3.3 : 0);
      if (insideParts >= 2 && (parentH <= 0 || maxPartH >= parentH * 0.8)) {
        parentSuppressed++;
        continue;
      }
    }
    allCandidates.push({ ...b, isPart: false });
  }
  console.log(`[dedup] zenodoDropped=${zenodoDropped}, parentSuppressed=${parentSuppressed}, totalCandidates=${allCandidates.length}`);

  const exclWorld = BESPOKE_EXCLUSIONS.map((e) => {
    const [ex, ez] = toWorld(e.lat, e.lon);
    return { x: ex, z: ez, r2: e.radius * e.radius };
  });

  // Build initial 3D building array
  const blds = [];
  const vertices = [];
  const bldGrid = new Map();
  const BLD_CELL = 30;

  for (const feat of allCandidates) {
    const [clon, clat] = ringCentroid(feat.ring);
    if (clat < MIN_LAT || clat > MAX_LAT || clon < MIN_LON || clon > MAX_LON) continue;
    const [cx, cz] = toWorld(clat, clon);
    if (exclWorld.some((ex) => (cx - ex.x) ** 2 + (cz - ex.z) ** 2 < ex.r2)) continue;

    const wRing = feat.ring.map(([lon, lat]) => toWorld(lat, lon));
    if (wRing.length >= 2 && Math.hypot(wRing[0][0] - wRing[wRing.length - 1][0], wRing[0][1] - wRing[wRing.length - 1][1]) < 0.05) wRing.pop();
    if (wRing.length < 3) continue;

    let signed = 0;
    for (let i = 0; i < wRing.length; i++) {
      const a = wRing[i], b = wRing[(i + 1) % wRing.length];
      signed += a[0] * b[1] - b[0] * a[1];
    }
    const areaM2 = Math.abs(signed) * 0.5;
    if (areaM2 < 12 || areaM2 > 180000) continue;
    if (signed < 0) wRing.reverse();

    let districtCode = 0;
    if (inDistrict(cx, cz, djWorld)) districtCode = 1;
    else if (inDistrict(cx, cz, ysWorld)) districtCode = 2;
    else if (inDistrict(cx, cz, ydWorld)) districtCode = 3;

    const p = feat.props;
    const nm = p['@name'] ? String(p['@name']).trim() : '';
    const seed = hashStr(feat.id);
    const osmHeight = p.height && p.height >= 2.5 && p.height <= 380 ? Number(p.height) : 0;
    const osmFloors = p.num_floors && p.num_floors >= 1 && p.num_floors <= 95 ? Number(p.num_floors) : 0;
    const minH = p.min_height && p.min_height > 0 && p.min_height < 320 ? Number(p.min_height) : 0;

    let estH = 10.5 + seed * 5.0;
    if (osmHeight > 0) estH = osmHeight;
    else if (osmFloors > 0) estH = osmFloors * 3.15;
    else if (areaM2 < 75) estH = 6.2 + seed * 3.4;
    else if (areaM2 < 240) estH = 10.2 + seed * 5.5;
    else if (areaM2 < 700) estH = 14.5 + seed * 11.0;
    else estH = 21.0 + seed * 16.0;

    let keep = districtCode !== 0 || feat.isPart;
    if (!keep) {
      if (
        minDistToPolygonList(cx, cz, djWorld) < 420 ||
        minDistToPolygonList(cx, cz, ysWorld) < 420 ||
        minDistToPolygonList(cx, cz, ydWorld) < 520
      ) keep = true;
      else if (estH >= 16 || areaM2 >= 200 || nm.length > 0) keep = true;
    }
    if (!keep) continue;

    // Simplify ring
    const simp = [];
    for (const pt of wRing) {
      if (simp.length === 0 || Math.hypot(pt[0] - simp[simp.length - 1][0], pt[1] - simp[simp.length - 1][1]) >= 0.45) simp.push(pt);
    }
    if (simp.length < 3) continue;
    if (simp.length > 64) {
      const ds = [];
      for (let i = 0; i < 64; i++) ds.push(simp[Math.floor((i * simp.length) / 64)]);
      simp.length = 0; simp.push(...ds);
    }

    const vStart = vertices.length / 2;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    let minTY = sampleTerrain(cx, cz);
    const centTY = minTY;
    for (const [vx, vz] of simp) {
      vertices.push(vx, vz);
      if (vx < minX) minX = vx; if (vx > maxX) maxX = vx;
      if (vz < minZ) minZ = vz; if (vz > maxZ) maxZ = vz;
      minTY = Math.min(minTY, sampleTerrain(vx, vz));
    }
    minTY = Math.max(4.5, minTY);

    const bIdx = blds.length;
    blds.push({
      bIdx,
      cx, cz, clat, clon, areaM2,
      minX, maxX, minZ, maxZ,
      ring: simp,
      vStart, vCount: simp.length,
      minTY, centTY,
      props: p,
      seed,
      districtCode,
      isPart: Boolean(feat.isPart),
      osmHeight,
      osmFloors,
      minH,
      complexIdx: -1,
      complexName: '',
      dongSuffix: '',
      reg: null,
      storeCount: 0,
      name: nm,
      road: '',
      roadNo: '',
      dong: '',
      lot: '',
      usage: '',
      struct: '',
      gf: osmFloors > 0 ? osmFloors : Math.max(1, Math.round(estH / 3.2)),
      uf: 0,
      yr: 0,
      finalH: estH,
      styleType: 0,
      roofType: 0,
    });

    const gx0 = Math.floor(minX / BLD_CELL), gx1 = Math.floor(maxX / BLD_CELL);
    const gz0 = Math.floor(minZ / BLD_CELL), gz1 = Math.floor(maxZ / BLD_CELL);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const k = `${gx}_${gz}`;
        let arr = bldGrid.get(k);
        if (!arr) { arr = []; bldGrid.set(k, arr); }
        arr.push(bIdx);
      }
    }
  }
  console.log(`[fusion] Spatial-indexed ${blds.length} 3D buildings.`);

  function findBuildingAt(x, z, maxDist = 20) {
    const gx = Math.floor(x / BLD_CELL), gz = Math.floor(z / BLD_CELL);
    // Pass 1: exact PIP
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = bldGrid.get(`${gx + dx}_${gz + dz}`);
        if (!arr) continue;
        for (const bi of arr) {
          const b = blds[bi];
          if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
          if (pointInRing(x, z, b.ring)) return bi;
        }
      }
    }
    // Pass 2: closest edge within maxDist
    let bestBi = -1, bestD2 = maxDist * maxDist;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = bldGrid.get(`${gx + dx}_${gz + dz}`);
        if (!arr) continue;
        for (const bi of arr) {
          const b = blds[bi];
          const bdx = Math.max(b.minX - x, 0, x - b.maxX);
          const bdz = Math.max(b.minZ - z, 0, z - b.maxZ);
          if (bdx * bdx + bdz * bdz > bestD2) continue;
          const r = b.ring;
          for (let i = 0; i < r.length; i++) {
            const a = r[i], c = r[(i + 1) % r.length];
            const d2 = pointToSegDistSq(x, z, a[0], a[1], c[0], c[1]);
            if (d2 < bestD2) { bestD2 = d2; bestBi = bi; }
          }
        }
      }
    }
    return bestBi;
  }

  // Step A: Build real Address -> (x, z) geocoding maps (Road address + Lot address!) from 117k SEMAS stores
  const roadAddrMap = new Map(); // "동작구|상도로|369" -> { sx, sz, n }
  const lotAddrMap = new Map(); // "동작구|대방동|509" -> { sx, sz, n }
  const roadSeriesMap = new Map(); // "동작구|상도로" -> [[num, x, z], ...]
  const storeMatches = [];

  for (const s of semasStores) {
    const [sx, sz] = toWorld(s.la, s.lo);
    const rk = parseRoadKeyFromAddr(s.rd);
    if (rk) {
      const key = `${rk.sgg}|${rk.rd}|${rk.rno}`;
      let rec = roadAddrMap.get(key);
      if (!rec) { rec = { sx: 0, sz: 0, n: 0 }; roadAddrMap.set(key, rec); }
      rec.sx += sx; rec.sz += sz; rec.n++;
      const sKey = `${rk.sgg}|${rk.rd}`;
      let list = roadSeriesMap.get(sKey);
      if (!list) { list = []; roadSeriesMap.set(sKey, list); }
      const mainNo = parseInt(rk.rno.split('-')[0], 10);
      if (Number.isFinite(mainNo)) list.push([mainNo, sx, sz]);
    }
    if (s.sgg && s.dong && s.lot) {
      const lm = s.lot.match(/(\d+(?:-\d+)?)$/);
      if (lm) {
        const lkey = `${s.sgg}|${s.dong}|${lm[1]}`;
        let lrec = lotAddrMap.get(lkey);
        if (!lrec) { lrec = { sx: 0, sz: 0, n: 0 }; lotAddrMap.set(lkey, lrec); }
        lrec.sx += sx; lrec.sz += sz; lrec.n++;
      }
    }
    storeMatches.push({ s, sx, sz, bi: findBuildingAt(sx, sz, 22) });
  }
  // Sort road interpolation series by building number
  for (const [k, list] of roadSeriesMap.entries()) {
    // Deduplicate nearby identical numbers
    const byNum = new Map();
    for (const [num, x, z] of list) {
      const prev = byNum.get(num);
      if (!prev) byNum.set(num, [x, z, 1]);
      else { prev[0] += x; prev[1] += z; prev[2]++; }
    }
    const sorted = Array.from(byNum.entries())
      .map(([num, [sx, sz, n]]) => [num, sx / n, sz / n])
      .sort((a, b) => a[0] - b[0]);
    roadSeriesMap.set(k, sorted);
  }
  console.log(`[geocode] Built ${roadAddrMap.size} exact road-address coords across ${roadSeriesMap.size} streets.`);

  // Step B: Spatial-join residential complexes + parcel-grouped multi-dong OA-22424 registry matching!
  for (let bi = 0; bi < blds.length; bi++) {
    const b = blds[bi];
    for (let ci = 0; ci < complexes.length; ci++) {
      const cpx = complexes[ci];
      if (
        b.cx >= cpx.bbox[0] && b.cx <= cpx.bbox[2] &&
        b.cz >= cpx.bbox[1] && b.cz <= cpx.bbox[3] &&
        pointInRing(b.cx, b.cz, cpx.ring)
      ) {
        b.complexIdx = ci;
        b.complexName = cpx.cleanName;
        cpx.bIds.push(bi);
        const ds = normalizeDongSuffix(b.name);
        if (ds) b.dongSuffix = ds;
        break;
      }
    }
  }

  // Group all 74,536 OA-22424 rows by road key AND lot key (above-ground gf > 0 only!)
  const regByRoad = new Map();
  const regByLot = new Map();
  for (const reg of bldRegistry) {
    if (!reg.sgg || (reg.gf || 0) <= 0) continue;
    if (reg.rd && reg.rno) {
      const rk = `${reg.sgg}|${reg.rd}|${reg.rno}`;
      let arr = regByRoad.get(rk);
      if (!arr) { arr = []; regByRoad.set(rk, arr); }
      arr.push(reg);
    }
    if (reg.dong && reg.lno) {
      const lk = `${reg.sgg}|${reg.dong}|${reg.lno}`;
      let arr = regByLot.get(lk);
      if (!arr) { arr = []; regByLot.set(lk, arr); }
      arr.push(reg);
    }
  }

  // Propagate known parcel address into each complex from SEMAS stores or exact matching rows
  for (const m of storeMatches) {
    if (m.bi < 0) continue;
    const b = blds[m.bi];
    if (b.complexIdx < 0) continue;
    const cpx = complexes[b.complexIdx];
    if (!cpx.road && m.s.rd) {
      const rk = parseRoadKeyFromAddr(m.s.rd);
      if (rk) { cpx.sgg = rk.sgg; cpx.road = rk.rd; cpx.roadNo = rk.rno; }
    }
    if (!cpx.lot && m.s.dong && m.s.lot) {
      const lm = m.s.lot.match(/(\d+(?:-\d+)?)$/);
      if (lm) { cpx.sgg = cpx.sgg || m.s.sgg; cpx.dong = m.s.dong; cpx.lot = lm[1]; }
    }
  }
  // Explicit parcel anchor for Bon-dong Raemian Twin Park (verified from OA-22424 CSV)
  for (const cpx of complexes) {
    if (cpx.rawName.includes('래미안트윈파크')) {
      cpx.sgg = '동작구';
      cpx.road = '노량진로23가길';
      cpx.roadNo = '23';
      cpx.dong = '본동';
      cpx.lot = '494';
    }
  }

  const pickBestRow = (rows, b) => {
    if (!rows || rows.length === 0) return null;
    // 1) Exact dong number match (e.g. "101동" === "101동")
    if (b.dongSuffix) {
      const exact = rows.find((r) => normalizeDongSuffix(r.dn) === b.dongSuffix);
      if (exact) return exact;
    }
    // 2) For low-rise shop building inside apartment complex, match "상가" row
    if (b.finalH <= 18 && b.props.class !== 'apartments') {
      const shop = rows.find((r) => /상가|근린/.test(`${r.dn} ${r.usg}`));
      if (shop) return shop;
    }
    // 3) Avoid letting ancillary 1-4F shop/daycare overwrite a tall apartment tower!
    const valid = rows.filter((r) => {
      const rh = r.hg > 0 ? r.hg : r.gf * 3.05;
      if (b.osmHeight >= 18 && rh < b.osmHeight * 0.5) return false;
      if (b.osmFloors >= 6 && r.gf < b.osmFloors * 0.5) return false;
      if (b.osmHeight >= 15 && rh > b.osmHeight * 1.55) return false;
      if (b.osmFloors >= 5 && r.gf > b.osmFloors * 1.55) return false;
      return true;
    });
    if (valid.length === 0) return null;
    valid.sort((a, b2) => (b2.main - a.main) || (b2.gf - a.gf));
    return valid[0];
  };

  let exactRegMatched = 0;
  let interpRegMatched = 0;

  // Match buildings inside complexes using parcel-grouped dong matching first
  for (const cpx of complexes) {
    const lotRows = cpx.sgg && cpx.dong && cpx.lot ? regByLot.get(`${cpx.sgg}|${cpx.dong}|${cpx.lot}`) : null;
    const rdRows = cpx.sgg && cpx.road && cpx.roadNo ? regByRoad.get(`${cpx.sgg}|${cpx.road}|${cpx.roadNo}`) : null;
    const pool = [...(lotRows || []), ...(rdRows || [])];
    for (const bi of cpx.bIds) {
      const b = blds[bi];
      if (!b.road && cpx.road) { b.road = cpx.road; b.roadNo = cpx.roadNo; }
      if (!b.dong && cpx.dong) { b.dong = cpx.dong; }
      if (!b.lot && cpx.lot) { b.lot = cpx.lot; }
      if (pool.length > 0) {
        const hit = pickBestRow(pool, b);
        if (hit) {
          b.reg = { ...hit, _exact: true };
          exactRegMatched++;
        }
      }
    }
  }

  // Remaining buildings: geocode OA-22424 rows via exact road -> exact lot -> road interpolation
  for (const reg of bldRegistry) {
    if (!reg.sgg || (reg.gf || 0) <= 0) continue;
    let rx = null, rz = null, isExact = false;
    if (reg.rd && reg.rno) {
      const hit = roadAddrMap.get(`${reg.sgg}|${reg.rd}|${reg.rno}`);
      if (hit) { rx = hit.sx / hit.n; rz = hit.sz / hit.n; isExact = true; }
    }
    if (rx === null && reg.dong && reg.lno) {
      const lhit = lotAddrMap.get(`${reg.sgg}|${reg.dong}|${reg.lno}`);
      if (lhit) { rx = lhit.sx / lhit.n; rz = lhit.sz / lhit.n; isExact = true; }
    }
    if (rx === null && reg.rd && reg.rno) {
      const sList = roadSeriesMap.get(`${reg.sgg}|${reg.rd}`);
      const targetNum = parseInt(reg.rno.split('-')[0], 10);
      if (sList && sList.length >= 2 && Number.isFinite(targetNum)) {
        let lo = 0, hi = sList.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (sList[mid][0] < targetNum) lo = mid + 1;
          else hi = mid;
        }
        if (lo > 0 && lo < sList.length) {
          const a = sList[lo - 1], b2 = sList[lo];
          const gap = b2[0] - a[0];
          const distM = Math.hypot(b2[1] - a[1], b2[2] - a[2]);
          if (gap > 0 && gap <= 18 && distM < 220) {
            const t = (targetNum - a[0]) / gap;
            rx = a[1] + (b2[1] - a[1]) * t;
            rz = a[2] + (b2[2] - a[2]) * t;
          }
        }
      }
    }
    if (rx === null || rz === null) continue;
    const bi = findBuildingAt(rx, rz, isExact ? 22 : 14);
    if (bi < 0) continue;
    const b = blds[bi];
    if (b.complexIdx >= 0 && b.reg) continue; // preserve exact complex dong match!

    // Height Protection Invariant: never overwrite tall OSM building with tiny shop/ancillary row!
    const rh = reg.hg > 0 ? reg.hg : reg.gf * 3.05;
    if (b.osmHeight >= 18 && rh < b.osmHeight * 0.5) continue;
    if (b.osmFloors >= 6 && reg.gf < b.osmFloors * 0.5) continue;
    if (b.osmHeight >= 15 && rh > b.osmHeight * 1.55) continue;
    if (b.osmFloors >= 5 && reg.gf > b.osmFloors * 1.55) continue;

    const better =
      !b.reg ||
      (isExact && !b.reg._exact) ||
      (reg.main > b.reg.main) ||
      (isExact === b.reg._exact && reg.main === b.reg.main && reg.gf > b.reg.gf);
    if (better) {
      b.reg = { ...reg, _exact: isExact };
      if (isExact) exactRegMatched++;
      else interpRegMatched++;
    }
  }
  const uniqueRegBuildings = blds.filter((b) => b.reg !== null).length;
  console.log(`[registry] Matched ${uniqueRegBuildings} unique 3D buildings to Seoul OA-22424 (3 districts, exactHits=${exactRegMatched}, interpHits=${interpRegMatched})`);

  // Step C: Merge SEMAS stores (ALL Dongjak + Yongsan + high-value buffer) + Overture Korean places (deduped!)
  const keepStores = [];
  const dedupGrid = new Map();
  const DEDUP_CELL = 25;

  const isDuplicateStore = (normName, sx, sz) => {
    const gx = Math.floor(sx / DEDUP_CELL), gz = Math.floor(sz / DEDUP_CELL);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = dedupGrid.get(`${gx + dx}_${gz + dz}`);
        if (!arr) continue;
        for (const [nn, ox, oz] of arr) {
          if (nn === normName && (sx - ox) ** 2 + (sz - oz) ** 2 <= 22 * 22) return true;
        }
      }
    }
    return false;
  };
  const registerDedup = (normName, sx, sz) => {
    const k = `${Math.floor(sx / DEDUP_CELL)}_${Math.floor(sz / DEDUP_CELL)}`;
    let arr = dedupGrid.get(k);
    if (!arr) { arr = []; dedupGrid.set(k, arr); }
    arr.push([normName, sx, sz]);
  };

  // Priority 1: Official SEMAS stores inside 동작구, 용산구 & 여의도!
  for (const m of storeMatches) {
    const s = m.s;
    const isCore =
      s.sgg === '동작구' ||
      s.sgg === '용산구' ||
      s.dong === '여의도동' ||
      (m.bi >= 0 && blds[m.bi].districtCode !== 0);
    // For outer districts (Yeouido/SeoulStn/Banpo/Gwanak), include well-known brands/major shops to stay compact
    const isOuterKeep =
      !isCore &&
      /(스타벅스|CU|GS25|세븐일레븐|이마트|올리브영|다이소|약국|병원|치과|한의원|카페|커피|파리바게뜨|투썸|빽다방|메가|컴포즈|은행)/.test(`${s.n} ${s.c3}`);
    if (!isCore && !isOuterKeep) continue;

    const norm = normalizeStoreName(s.n);
    if (!norm || isDuplicateStore(norm, m.sx, m.sz)) continue;
    registerDedup(norm, m.sx, m.sz);

    const fl = parseFloorInt(s.fl, s.ho, s.n);
    const catIdx = classifyStoreCat(s.c1, s.c2, s.c3, s.n);
    if (m.bi >= 0) {
      const b = blds[m.bi];
      b.storeCount++;
      if (!b.name && s.bn) b.name = s.bn;
      if (!b.road) {
        const rk = parseRoadKeyFromAddr(s.rd);
        if (rk) { b.road = rk.rd; b.roadNo = rk.rno; }
      }
      if (!b.dong && s.dong) b.dong = s.dong;
      if (!b.lot && s.lot) {
        const lm = s.lot.match(/(\d+(?:-\d+)?)$/);
        if (lm) b.lot = lm[1];
      }
    }
    keepStores.push({
      n: s.n,
      cat: catIdx,
      sx: m.sx,
      sz: m.sz,
      fl,
      bi: m.bi,
      sgg: s.sgg,
      dong: s.dong,
      rd: s.rd,
      la: s.la,
      lo: s.lo,
      src: 'semas',
    });
  }

  // Priority 2: Overture Maps Korean places not already in SEMAS (adds campuses, landmarks, newly opened spots & floor tags!)
  let overtureAdded = 0;
  for (const op of overturePlaces) {
    const [sx, sz] = toWorld(op.la, op.lo);
    const bi = findBuildingAt(sx, sz, 20);
    const inDj = inDistrict(sx, sz, djWorld);
    const inYs = inDistrict(sx, sz, ysWorld);
    const inYd = inDistrict(sx, sz, ydWorld);
    if (!inDj && !inYs && !inYd) continue;
    const norm = normalizeStoreName(op.n);
    if (!norm || isDuplicateStore(norm, sx, sz)) continue;
    registerDedup(norm, sx, sz);
    const catIdx = classifyStoreCat(op.cat, '', '', op.n);
    if (bi >= 0) blds[bi].storeCount++;
    keepStores.push({
      n: op.n,
      cat: catIdx,
      sx, sz,
      fl: op.fl || 0,
      bi,
      sgg: inDj ? '동작구' : inYs ? '용산구' : '여의도',
      dong: '',
      rd: '',
      la: op.la,
      lo: op.lo,
      src: 'overture',
    });
    overtureAdded++;
  }
  console.log(`[stores] Final deduped store count: ${keepStores.length} (Overture unique added=${overtureAdded})`);

  // Step D: Recompute final building names (with apartment complex!), heights, styles, roofs, and registry fields
  for (const b of blds) {
    const reg = b.reg;
    let nm = (reg?.bn ? (reg.dn ? `${reg.bn} ${reg.dn}` : reg.bn) : '') || b.name || (reg?.dn || '');
    if (b.complexName) {
      const ds = b.dongSuffix || normalizeDongSuffix(nm) || normalizeDongSuffix(reg?.dn);
      if (ds) {
        nm = `${b.complexName} ${ds}`;
      } else if (!nm || /^\d+동?$/.test(nm.trim())) {
        if ((reg?.gf || b.gf || 0) <= 4 && !/apartments/i.test(String(b.props.class || ''))) {
          nm = `${b.complexName} 상가`;
        } else {
          nm = b.complexName;
        }
      }
    }
    b.name = nm.trim();
    if (reg) {
      if (reg.rd) b.road = reg.rd;
      if (reg.rno) b.roadNo = reg.rno;
      if (reg.dong) b.dong = reg.dong;
      if (reg.lno) b.lot = reg.lno;
      if (reg.usg) b.usage = reg.usg;
      if (reg.str) b.struct = reg.str;
      if (reg.gf > 0 && !(b.osmFloors >= 6 && reg.gf < b.osmFloors * 0.5)) {
        b.gf = Math.min(95, reg.gf);
      }
      if (reg.uf > 0) b.uf = Math.min(12, reg.uf);
      if (reg.yr >= 1900) b.yr = reg.yr;
    }

    // Height precedence: landmark override -> OSM explicit building:part height -> registry HG (if safe) -> registry floors -> Overture -> fallback
    let h = null;
    for (const ov of LANDMARK_HEIGHT_OVERRIDES) {
      if (b.name && b.name.includes(ov.key)) { h = ov.height; break; }
    }
    if (h === null && b.isPart && b.osmHeight > 0) {
      h = b.osmHeight;
    } else if (h === null && reg?.hg && reg.hg >= 3 && reg.hg <= 380 && !(b.osmHeight >= 18 && reg.hg < b.osmHeight * 0.5)) {
      h = reg.hg;
    } else if (h === null && b.osmHeight > 0) {
      h = b.osmHeight;
    } else if (h === null && reg?.gf && reg.gf >= 1 && reg.gf <= 95 && !(b.osmFloors >= 6 && reg.gf < b.osmFloors * 0.5)) {
      const floorH = /근린|업무|판매|숙박/.test(b.usage) ? 3.65 : 3.05;
      h = reg.gf * floorH;
    } else {
      h = b.finalH;
    }
    b.finalH = Math.max(3.2, Math.min(380, h));

    // Seed override for iconic landmarks (63 Square gold glass < 0.5, Parc1 crimson columns >= 0.5!)
    if (/63스퀘어|63빌딩/i.test(b.name)) b.seed = 0.15;
    else if (/파크원|parc\s*1|nh금융타워/i.test(b.name)) b.seed = 0.85;

    let st = classifyBuildingStyle(b.props, reg, b.finalH, b.name, b.gf);
    if (b.storeCount > 0 && (st === 0 || st === 5) && b.finalH < 36) st = 1;
    b.styleType = st;
    b.roofType = classifyRoofType(reg, st, b.gf, b.areaM2);
  }

  // Step E: Compute outward wall 3D signboard placement (sX, sY, sZ, sYaw) per building!
  // Group stores by owning building and floor so signs spread neatly side-by-side without overlapping.
  const bldFloorBuckets = new Map();
  for (let i = 0; i < keepStores.length; i++) {
    const st = keepStores[i];
    if (st.fl === 0 && st.bi >= 0) {
      // Assign natural 1F (or upper floors if many shops) deterministically
      st.fl = 1;
    }
    if (st.bi >= 0) {
      const key = `${st.bi}|${st.fl}`;
      let arr = bldFloorBuckets.get(key);
      if (!arr) { arr = []; bldFloorBuckets.set(key, arr); }
      arr.push(i);
    }
  }

  const signX = new Float32Array(keepStores.length);
  const signY = new Float32Array(keepStores.length);
  const signZ = new Float32Array(keepStores.length);
  const signYaw = new Int16Array(keepStores.length);

  for (const [key, indices] of bldFloorBuckets.entries()) {
    const bi = parseInt(key.split('|')[0], 10);
    const fl = parseInt(key.split('|')[1], 10);
    const b = blds[bi];
    // Find longest edge(s) of building ring for crisp street-facing signboards
    const edges = [];
    for (let j = 0; j < b.ring.length; j++) {
      const p1 = b.ring[j], p2 = b.ring[(j + 1) % b.ring.length];
      const dx = p2[0] - p1[0], dz = p2[1] - p1[1];
      const len = Math.hypot(dx, dz);
      if (len >= 3.2) {
        // Outward normal for CCW-from-top ring (+X east, +Z south): (-dz, dx) / len
        // Wait: in our ring normalization above, signed >= 0 -> reversed so signed < 0
        // Wait: double-check above: `if (signed < 0) wRing.reverse();` means b.ring has signed >= 0!
        // For signed >= 0 (CW from above): outward normal is (+dz, -dx) / len.
        edges.push({ p1, p2, dx, dz, len, nx: dz / len, nz: -dx / len });
      }
    }
    edges.sort((a, b2) => b2.len - a.len);
    const useEdges = edges.slice(0, Math.min(3, edges.length));

    const maxVisualFloor = Math.max(1, Math.min(b.gf || 3, 10));
    const effFl = fl < 0 ? 1 : Math.min(fl, maxVisualFloor);
    const baseSignY = b.centTY + (effFl - 1) * 3.35 + (fl < 0 ? 2.15 : 3.25);

    if (useEdges.length === 0) {
      for (const si of indices) {
        const st = keepStores[si];
        signX[si] = +st.sx.toFixed(1);
        signZ[si] = +st.sz.toFixed(1);
        signY[si] = +baseSignY.toFixed(1);
        signYaw[si] = 0;
      }
      continue;
    }

    for (let k = 0; k < indices.length; k++) {
      const si = indices[k];
      const ed = useEdges[k % useEdges.length];
      const slotIdx = Math.floor(k / useEdges.length);
      const slotsPerEdge = Math.max(1, Math.floor(ed.len / 3.4));
      const t = ((slotIdx % slotsPerEdge) + 0.5) / slotsPerEdge;
      const tierBump = Math.floor(slotIdx / slotsPerEdge) * 0.92;
      const px = ed.p1[0] + ed.dx * t + ed.nx * 0.42;
      const pz = ed.p1[1] + ed.dz * t + ed.nz * 0.42;
      const yawDeg = Math.round((Math.atan2(ed.nx, -ed.nz) * 180) / Math.PI);
      signX[si] = +px.toFixed(1);
      signZ[si] = +pz.toFixed(1);
      signY[si] = +Math.min(b.centTY + b.finalH - 0.6, baseSignY + tierBump).toFixed(1);
      signYaw[si] = ((yawDeg % 360) + 360) % 360;
    }
  }

  // Unmatched stores sit at street-eye height
  for (let i = 0; i < keepStores.length; i++) {
    if (keepStores[i].bi < 0) {
      const st = keepStores[i];
      signX[i] = +st.sx.toFixed(1);
      signZ[i] = +st.sz.toFixed(1);
      signY[i] = +(sampleTerrain(st.sx, st.sz) + 3.0).toFixed(1);
      signYaw[i] = 0;
    }
  }

  // Step F: Write buildings.bin v2 (28 bytes per building!)
  const bCount = blds.length;
  const vCount = vertices.length / 2;
  const headerSize = 16;
  const metaStride = 28;
  const totalBytes = headerSize + bCount * metaStride + vCount * 8;
  const buf = Buffer.alloc(totalBytes);
  buf.write('DY3B', 0, 'ascii');
  buf.writeUInt32LE(2, 4); // version 2!
  buf.writeUInt32LE(bCount, 8);
  buf.writeUInt32LE(vCount, 12);

  let off = headerSize;
  for (let i = 0; i < bCount; i++) {
    const b = blds[i];
    const baseY = b.minH > 0 ? b.centTY + b.minH : b.minTY - 1.8;
    const topY = Math.max(baseY + 2.5, b.centTY + b.finalH);
    buf.writeFloatLE(baseY, off);
    buf.writeFloatLE(topY, off + 4);
    buf.writeUInt16LE(b.vCount, off + 8);
    buf.writeUInt8(b.styleType, off + 10);
    buf.writeUInt8(b.districtCode, off + 11);
    buf.writeUInt32LE(b.vStart, off + 12);
    buf.writeFloatLE(b.seed, off + 16);
    buf.writeUInt8(Math.min(255, b.gf || 0), off + 20);
    buf.writeUInt8(Math.min(255, b.uf || 0), off + 21);
    buf.writeUInt8(b.roofType, off + 22);
    buf.writeUInt8(b.yr >= 1900 ? Math.min(255, b.yr - 1900) : 0, off + 23);
    buf.writeUInt32LE(0, off + 24);
    off += metaStride;
  }
  const vArr = new Float32Array(vertices);
  Buffer.from(vArr.buffer).copy(buf, off);
  fs.writeFileSync(path.join(OUT_DIR, 'buildings.bin'), buf);
  console.log(`[buildings] Wrote DY3B v2 buildings.bin: ${bCount} buildings, ${(totalBytes / 1024 / 1024).toFixed(2)} MB`);

  // Step G: Write dictionary-compressed columnar stores_and_meta.json
  const makeDict = () => {
    const map = new Map();
    const list = [];
    const intern = (s) => {
      if (!s) return -1;
      let idx = map.get(s);
      if (idx === undefined) { idx = list.length; list.push(s); map.set(s, idx); }
      return idx;
    };
    return { list, intern };
  };
  const dRoads = makeDict();
  const dDongs = makeDict();
  const dUsages = makeDict();
  const dStructs = makeDict();

  const bName = [], bRoad = [], bRoadNo = [], bDong = [], bLot = [], bUsage = [], bStruct = [];
  for (const b of blds) {
    bName.push(b.name || '');
    bRoad.push(dRoads.intern(b.road));
    bRoadNo.push(b.roadNo || '');
    bDong.push(dDongs.intern(b.dong));
    bLot.push(b.lot || '');
    bUsage.push(dUsages.intern(b.usage));
    bStruct.push(dStructs.intern(b.struct));
  }

  const storesMeta = {
    roads: dRoads.list,
    dongs: dDongs.list,
    usages: dUsages.list,
    structs: dStructs.list,
    cats: CAT_TABLE.map(({ name, bg, fg }) => ({ name, bg, fg })),
    bName, bRoad, bRoadNo, bDong, bLot, bUsage, bStruct,
    sName: keepStores.map((s) => s.n),
    sCat: keepStores.map((s) => s.cat),
    sX: keepStores.map((_, i) => signX[i]),
    sY: keepStores.map((_, i) => signY[i]),
    sZ: keepStores.map((_, i) => signZ[i]),
    sYaw: keepStores.map((_, i) => signYaw[i]),
    sFloor: keepStores.map((s) => s.fl),
    sBld: keepStores.map((s) => s.bi),
  };
  const smStr = JSON.stringify(storesMeta);
  fs.writeFileSync(path.join(OUT_DIR, 'stores_and_meta.json'), smStr);
  console.log(`[stores] Wrote stores_and_meta.json: ${(smStr.length / 1024 / 1024).toFixed(2)} MB raw (${keepStores.length} stores, ${uniqueRegBuildings} registry-matched buildings)`);

  // Return named buildings (+ 1 summary search item per apartment complex!) & searchable store records
  const namedBuildings = blds
    .filter((b) => b.name && b.name.length >= 2 && /[가-힣A-Za-z]/.test(b.name) && !/^\d+동?$/.test(b.name))
    .map((b) => ({
      name: b.name,
      kind: (b.styleType === 3 || b.styleType === 6) ? '아파트' : b.styleType === 4 ? '공공·학교' : (b.styleType === 2 || b.styleType === 7) ? '타워·빌딩' : '건물',
      district: b.districtCode === 1 ? '동작구' : b.districtCode === 2 ? '용산구' : b.districtCode === 3 ? '여의도' : '인접구',
      lat: +b.clat.toFixed(5),
      lon: +b.clon.toFixed(5),
      height: Math.round(b.finalH),
    }));
  for (const cpx of complexes) {
    if (cpx.bIds.length === 0) continue;
    let sx = 0, sz = 0;
    for (const bi of cpx.bIds) { sx += blds[bi].cx; sz += blds[bi].cz; }
    sx /= cpx.bIds.length; sz /= cpx.bIds.length;
    const clat = ORIGIN_LAT - sz / METERS_PER_DEG_LAT;
    const clon = ORIGIN_LON + sx / METERS_PER_DEG_LON;
    const d0 = blds[cpx.bIds[0]].districtCode;
    namedBuildings.unshift({
      name: cpx.cleanName,
      kind: '아파트단지',
      district: d0 === 1 ? '동작구' : d0 === 2 ? '용산구' : d0 === 3 ? '여의도' : '인접구',
      lat: +clat.toFixed(5),
      lon: +clon.toFixed(5),
      height: Math.max(...cpx.bIds.map((bi) => Math.round(blds[bi].finalH))),
    });
  }

  return {
    buildingCount: bCount,
    vertexCount: vCount,
    registryMatchedCount: uniqueRegBuildings,
    storeCount: keepStores.length,
    namedBuildings,
    searchableStores: keepStores.map((s) => ({
      name: s.n,
      kind: CAT_TABLE[s.cat]?.name || '상가',
      district: s.sgg || '',
      lat: +s.la.toFixed(5),
      lon: +s.lo.toFixed(5),
    })),
  };
}

// =========================================================================
// 7. Bridges & Courses
// =========================================================================
function buildBridgeDecks(sampleTerrain) {
  const bridges = [
    {
      id: 'hangang',
      name: '한강대교',
      style: 'arch_hangang',
      deckType: 'bridge',
      halfWidth: 16.5,
      anchors: [
        [37.51225, 126.95605, null], [37.51335, 126.95655, 20.5], [37.51415, 126.95692, 22.0],
        [37.51555, 126.95748, 22.6], [37.51700, 126.95810, 22.2], [37.51765, 126.95838, 21.8],
        [37.51835, 126.95872, 22.2], [37.52000, 126.95948, 22.6], [37.52180, 126.96030, 22.0],
        [37.52310, 126.96090, 18.8], [37.52450, 126.96165, null],
      ],
    },
    {
      id: 'hangang_ramp_nodeul', name: '노들섬 연결 경사로', style: 'ramp', deckType: 'cycleway', halfWidth: 4.5,
      anchors: [[37.51765, 126.95820, 21.65], [37.51758, 126.95755, 18.8], [37.51752, 126.95680, 15.8], [37.51750, 126.95610, 13.5]],
    },
    {
      id: 'hangang_ramp_south_bike', name: '한강대교 남단 자전거 램프', style: 'ramp', deckType: 'cycleway', halfWidth: 3.8,
      anchors: [[37.51415, 126.95710, 21.85], [37.51380, 126.95820, 18.0], [37.51345, 126.95965, 13.8], [37.51320, 126.96090, 9.8]],
    },
    {
      id: 'hangang_ramp_north_bike', name: '한강대교 북단 자전거 램프', style: 'ramp', deckType: 'cycleway', halfWidth: 3.8,
      anchors: [[37.52180, 126.96048, 21.85], [37.52130, 126.96170, 17.8], [37.52080, 126.96315, 13.4], [37.52045, 126.96435, 9.4]],
    },
    {
      id: 'dongjak', name: '동작대교', style: 'arch_dongjak', deckType: 'bridge', halfWidth: 19.0,
      anchors: [[37.50290, 126.98065, null], [37.50485, 126.98090, 21.8], [37.50650, 126.98108, 23.2], [37.50960, 126.98142, 23.8], [37.51310, 126.98178, 23.6], [37.51590, 126.98205, 22.5], [37.51780, 126.98225, null]],
    },
    {
      id: 'dongjak_ramp_south', name: '동작대교 남단 자전거 경사로', style: 'ramp', deckType: 'cycleway', halfWidth: 3.6,
      anchors: [[37.50560, 126.98098, 22.5], [37.50575, 126.97945, 16.5], [37.50610, 126.97790, 11.2], [37.50655, 126.97655, null]],
    },
    {
      id: 'dongjak_ramp_north', name: '동작대교 북단 자전거 경사로', style: 'ramp', deckType: 'cycleway', halfWidth: 3.6,
      anchors: [[37.51590, 126.98205, 22.5], [37.51580, 126.98045, 16.4], [37.51620, 126.97890, 11.0], [37.51685, 126.97770, null]],
    },
    {
      id: 'jamsu', name: '잠수교 (자전거·보행)', style: 'jamsu', deckType: 'cycleway', halfWidth: 9.5,
      anchors: [[37.51175, 126.99635, 9.0], [37.51250, 126.99605, 9.6], [37.51410, 126.99535, 10.2], [37.51580, 126.99465, 10.4], [37.51755, 126.99392, 10.0], [37.51860, 126.99352, 9.2]],
    },
    {
      id: 'banpo', name: '반포대교 (상층)', style: 'banpo', deckType: 'bridge', halfWidth: 13.5,
      anchors: [[37.50995, 126.99710, 19.2], [37.51200, 126.99625, 21.8], [37.51500, 126.99498, 22.6], [37.51810, 126.99372, 22.0], [37.52040, 126.99278, 20.4]],
    },
    {
      id: 'wonhyo', name: '원효대교', style: 'girder', deckType: 'bridge', halfWidth: 14.0,
      anchors: [[37.52295, 126.94375, 18.2], [37.52430, 126.94450, 21.2], [37.52690, 126.94605, 22.0], [37.52970, 126.94775, 21.2], [37.53130, 126.94872, 18.2]],
    },
    {
      id: 'hangang_rail', name: '한강철교 (A·B·C·D선)', style: 'rail_truss', deckType: 'rail', halfWidth: 12.5,
      anchors: [[37.51620, 126.94985, 18.8], [37.51855, 126.95118, 19.6], [37.52105, 126.95258, 19.6], [37.52365, 126.95405, 19.6], [37.52610, 126.95542, 18.8]],
    },
    {
      id: 'mapo', name: '마포대교', style: 'girder', deckType: 'bridge', halfWidth: 17.5,
      anchors: [[37.52930, 126.92975, 18.8], [37.53150, 126.93310, 20.8], [37.53420, 126.93730, 21.4], [37.53640, 126.94090, 20.6], [37.53760, 126.94280, 18.5]],
    },
    {
      id: 'seogang', name: '서강대교', style: 'arch_seogang', deckType: 'bridge', halfWidth: 15.5,
      anchors: [[37.53245, 126.92190, 18.5], [37.53560, 126.92405, 21.0], [37.53960, 126.92670, 22.0], [37.54350, 126.92920, 21.0], [37.54665, 126.93125, 18.2]],
    },
    {
      id: 'seoulgyo', name: '서울교 (여의도↔영등포)', style: 'girder', deckType: 'bridge', halfWidth: 15.0,
      anchors: [[37.51989, 126.91493, 15.2], [37.52075, 126.91616, 15.8], [37.52161, 126.91739, 15.2]],
    },
    {
      id: 'yeoui2', name: '여의2교 (여의도↔영등포)', style: 'girder', deckType: 'bridge', halfWidth: 13.5,
      anchors: [[37.52556, 126.91101, 14.8], [37.52626, 126.91220, 15.5], [37.52696, 126.91340, 14.8]],
    },
  ];
  return bridges.map((br) => {
    const pts = br.anchors.map(([lat, lon, fixedY]) => {
      const [x, z] = toWorld(lat, lon);
      return { x, y: fixedY === null ? Math.max(WATER_LEVEL + 1.2, sampleTerrain(x, z)) : fixedY, z };
    });
    const dense = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 35));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        dense.push([+(a.x + (b.x - a.x) * t).toFixed(2), +(a.y + (b.y - a.y) * t).toFixed(2), +(a.z + (b.z - a.z) * t).toFixed(2)]);
      }
    }
    const last = pts[pts.length - 1];
    dense.push([+last.x.toFixed(2), +last.y.toFixed(2), +last.z.toFixed(2)]);
    return { id: br.id, name: br.name, style: br.style, deckType: br.deckType, halfWidth: br.halfWidth, points: dense };
  });
}

function buildRecommendedCourses(sampleTerrain, bridges) {
  const specs = [
    {
      id: 'dj_ys_main', name: '동작→용산 대표 종주', badge: '대표', mode: 'bicycle',
      desc: '노량진역 → 노들역 → 한강대교·노들섬 → 신용산 아모레퍼시픽 → 용산역', color: '#00d2ff',
      waypoints: [
        [37.51335, 126.94210, 'terrain'], [37.51315, 126.94650, 'terrain'], [37.51290, 126.95080, 'terrain'],
        [37.51275, 126.95315, 'terrain'], [37.51225, 126.95605, 'hangang'], [37.51335, 126.95655, 'hangang'],
        [37.51555, 126.95748, 'hangang'], [37.51765, 126.95838, 'hangang'], [37.52000, 126.95948, 'hangang'],
        [37.52180, 126.96030, 'hangang'], [37.52450, 126.96165, 'terrain'], [37.52700, 126.96480, 'terrain'],
        [37.52870, 126.96790, 'terrain'], [37.52970, 126.96490, 'terrain'],
      ],
    },
    {
      id: 'heukseok_dongjak_museum', name: '흑석·동작대교 리버뷰', badge: '자전거길', mode: 'bicycle',
      desc: '흑석 중앙대 → 한강남단 자전거길 → 동작대교 → 이촌 → 국립중앙박물관', color: '#10b981',
      waypoints: [
        [37.50685, 126.95865, 'terrain'], [37.50825, 126.96120, 'terrain'], [37.50885, 126.96650, 'terrain'],
        [37.50780, 126.97180, 'terrain'], [37.50655, 126.97655, 'dongjak_ramp_south'], [37.50560, 126.98098, 'dongjak'],
        [37.50960, 126.98142, 'dongjak'], [37.51590, 126.98205, 'dongjak'], [37.51685, 126.97770, 'dongjak_ramp_north'],
        [37.51860, 126.97650, 'terrain'], [37.52095, 126.97780, 'terrain'], [37.52360, 126.98040, 'terrain'],
      ],
    },
    {
      id: 'hanriver_loop', name: '한강 두 다리 순환 루프', badge: '순환', mode: 'bicycle',
      desc: '노들섬 → 한강대교 → 남단 한강길 → 잠수교 → 이촌 북단길 → 노들섬', color: '#f59e0b',
      waypoints: [
        [37.51750, 126.95610, 'terrain'], [37.51758, 126.95755, 'hangang_ramp_nodeul'], [37.51765, 126.95838, 'hangang'],
        [37.51415, 126.95692, 'hangang'], [37.51320, 126.96090, 'hangang_ramp_south_bike'], [37.51120, 126.96720, 'terrain'],
        [37.50760, 126.97350, 'terrain'], [37.50595, 126.98050, 'terrain'], [37.50775, 126.98850, 'terrain'],
        [37.51175, 126.99635, 'jamsu'], [37.51580, 126.99465, 'jamsu'], [37.51860, 126.99352, 'jamsu'],
        [37.51740, 126.98620, 'terrain'], [37.51710, 126.98080, 'terrain'], [37.51845, 126.97220, 'terrain'],
        [37.52045, 126.96435, 'hangang_ramp_north_bike'], [37.52180, 126.96030, 'hangang'], [37.51765, 126.95838, 'hangang'],
        [37.51750, 126.95610, 'terrain'],
      ],
    },
    {
      id: 'namsan_uphill', name: '동작→남산 업힐 챌린지', badge: '업힐', mode: 'bicycle',
      desc: '상도동 → 노들역 → 한강대교 → 후암·소월로 급경사 → N서울타워', color: '#f43f5e',
      waypoints: [
        [37.50295, 126.94785, 'terrain'], [37.50790, 126.95020, 'terrain'], [37.51275, 126.95315, 'terrain'],
        [37.51225, 126.95605, 'hangang'], [37.51765, 126.95838, 'hangang'], [37.52450, 126.96165, 'terrain'],
        [37.53050, 126.96980, 'terrain'], [37.53640, 126.97350, 'terrain'], [37.54320, 126.97560, 'terrain'],
        [37.54710, 126.98010, 'terrain'], [37.54980, 126.98380, 'terrain'], [37.55125, 126.98735, 'terrain'],
      ],
    },
    {
      id: 'twinpark_yeouido_yongsan', name: '래미안트윈파크→여의도→용산', badge: '신규', mode: 'bicycle',
      desc: '본동 래미안트윈파크 → 한강남단 자전거길 → 63스퀘어 → 여의도한강공원·더현대 → 원효대교 → 용산역', color: '#34d399',
      waypoints: [
        [37.51335, 126.95185, 'terrain'], [37.51420, 126.94820, 'terrain'], [37.51680, 126.94420, 'terrain'],
        [37.51940, 126.94120, 'terrain'], [37.52380, 126.93720, 'terrain'], [37.52690, 126.93340, 'terrain'],
        [37.52630, 126.92960, 'terrain'], [37.52760, 126.93480, 'terrain'], [37.52295, 126.94375, 'wonhyo'],
        [37.52690, 126.94605, 'wonhyo'], [37.53130, 126.94872, 'wonhyo'], [37.52990, 126.96480, 'terrain'],
      ],
    },
    {
      id: 'sky_tour', name: '창공 파노라마 비행 투어', badge: '비행', mode: 'flight',
      desc: '래미안트윈파크 상공 → 여의도 파크원·IFC·국회 → 서강·마포·원효 → 한강대교 → 남산 선회', color: '#a855f7',
      waypoints: [
        [37.5125, 126.9535, 115], [37.5195, 126.9420, 165], [37.5255, 126.9265, 225],
        [37.5318, 126.9142, 160], [37.5390, 126.9265, 130], [37.5342, 126.9373, 125],
        [37.5245, 126.9450, 125], [37.5175, 126.9580, 110], [37.5125, 126.9815, 110],
        [37.5295, 126.9665, 210], [37.5425, 126.9840, 290], [37.5512, 126.9882, 345],
      ],
    },
  ];
  const bridgeMap = new Map(bridges.map((b) => [b.id, b]));
  const lookupOnBridge = (brId, x, z) => {
    const br = bridgeMap.get(brId);
    if (!br) return sampleTerrain(x, z);
    let bestD = Infinity, bestY = sampleTerrain(x, z);
    for (let i = 0; i < br.points.length - 1; i++) {
      const a = br.points[i], b = br.points[i + 1];
      const dx = b[0] - a[0], dz = b[2] - a[2], l2 = dx * dx + dz * dz;
      if (l2 < 1e-4) continue;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / l2));
      const d = Math.hypot(x - (a[0] + t * dx), z - (a[2] + t * dz));
      if (d < bestD) { bestD = d; bestY = a[1] + t * (b[1] - a[1]); }
    }
    return bestY;
  };
  return specs.map((sp) => {
    const pts = []; let cumDist = 0;
    for (let i = 0; i < sp.waypoints.length - 1; i++) {
      const a = sp.waypoints[i], b = sp.waypoints[i + 1];
      const [ax, az] = toWorld(a[0], a[1]), [bx, bz] = toWorld(b[0], b[1]);
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (sp.mode === 'flight' ? 90 : 28)));
      const bridgeId = typeof a[2] === 'string' && a[2] !== 'terrain' ? a[2] : typeof b[2] === 'string' && b[2] !== 'terrain' && a[2] === b[2] ? b[2] : null;
      for (let s = 0; s < steps; s++) {
        const t = s / steps, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
        const y = sp.mode === 'flight' ? a[2] + (b[2] - a[2]) * t : bridgeId ? lookupOnBridge(bridgeId, x, z) : Math.max(WATER_LEVEL + 0.8, sampleTerrain(x, z));
        if (pts.length > 0) cumDist += Math.hypot(x - pts[pts.length - 1][0], z - pts[pts.length - 1][2]);
        pts.push([+x.toFixed(1), +y.toFixed(2), +z.toFixed(1), +cumDist.toFixed(1)]);
      }
    }
    const lastW = sp.waypoints[sp.waypoints.length - 1];
    const [lx, lz] = toWorld(lastW[0], lastW[1]);
    const ly = sp.mode === 'flight' ? lastW[2] : Math.max(WATER_LEVEL + 0.8, sampleTerrain(lx, lz));
    if (pts.length > 0) cumDist += Math.hypot(lx - pts[pts.length - 1][0], lz - pts[pts.length - 1][2]);
    pts.push([+lx.toFixed(1), +ly.toFixed(2), +lz.toFixed(1), +cumDist.toFixed(1)]);
    if (sp.mode === 'bicycle') {
      for (let pass = 0; pass < 3; pass++) {
        const origY = pts.map((p) => p[1]);
        for (let i = 1; i < pts.length - 1; i++) pts[i][1] = +((origY[i - 1] + origY[i] * 2 + origY[i + 1]) / 4).toFixed(2);
      }
      for (let i = 1; i < pts.length; i++) {
        const dy = pts[i][1] - pts[i - 1][1];
        if (Math.abs(dy) > 4.2) pts[i][1] = +(pts[i - 1][1] + Math.sign(dy) * 4.2).toFixed(2);
      }
    }
    return { id: sp.id, name: sp.name, badge: sp.badge, mode: sp.mode, desc: sp.desc, color: sp.color, totalDistMeters: Math.round(cumDist), points: pts };
  });
}

// =========================================================================
// Main Pipeline
// =========================================================================
async function main() {
  const t0 = Date.now();
  console.log('=== 동작·여의도·용산 3D 시뮬레이터 v3.0 (고해상도 PBR + z17 + 건물정밀 융합) 빌드 시작 ===');

  const bbox = `${MIN_LAT},${MIN_LON},${MAX_LAT},${MAX_LON}`;
  const [adminJson, wpJson, roadsJson, osmBpJson, overturePlaces] = await Promise.all([
    queryOverpass('osm_admin_places_v3', `[out:json][timeout:60];(relation(2414774);relation(2419955);relation(9645421);relation(3879672););out geom;(node["place"~"^(quarter|suburb|neighbourhood)$"](${bbox});node["railway"="station"](${bbox});node["amenity"="bicycle_rental"](${bbox}););out tags center;`),
    queryOverpass('osm_water_parks', `[out:json][timeout:60];(relation["name"="한강"]["water"="river"](${bbox});relation["natural"="water"]["water"="river"](${bbox});way["waterway"="riverbank"](${bbox});way["natural"="water"]["name"~"한강|거울못|보라매"](${bbox});relation["name"="노들섬"](${bbox});way["name"="노들섬"](${bbox});way["leisure"="park"](${bbox});relation["leisure"="park"](${bbox});way["landuse"="forest"](${bbox});relation["landuse"="forest"](${bbox});way["landuse"="cemetery"]["name"~"현충원"](${bbox}););out geom;`),
    queryOverpass('osm_roads_cycleways', `[out:json][timeout:60];(way["highway"~"^(motorway|trunk|primary|secondary|tertiary|cycleway)$"](${bbox});way["bicycle"="designated"](${bbox});way["cycleway"~"^(track|lane|shared_lane)$"](${bbox}););out geom;`),
    queryOverpass('osm_buildings_parts_v3', `[out:json][timeout:90];(way["landuse"="residential"]["name"](${bbox});relation["landuse"="residential"]["name"](${bbox});way["building:part"](${bbox});way["building"]["name"](${bbox});way["building"]["building:levels"](${bbox});way["building"]["height"](${bbox}););out geom tags;`),
    loadOverturePlacesInBbox(),
  ]);

  const semasPath = path.join(CACHE_DIR, 'kr_semas_stores.json');
  const regPath = path.join(CACHE_DIR, 'kr_bld_registry.json');
  const semasStores = fs.existsSync(semasPath) ? JSON.parse(fs.readFileSync(semasPath, 'utf8')) : [];
  const bldRegistry = fs.existsSync(regPath) ? JSON.parse(fs.readFileSync(regPath, 'utf8')) : [];
  console.log(`[inputs] SEMAS stores=${semasStores.length}, Building registry=${bldRegistry.length}, Overture places=${overturePlaces.length}`);

  const extractRelOuterRings = (relId) => {
    const rel = adminJson.elements.find((e) => e.type === 'relation' && e.id === relId);
    if (!rel) return [];
    return stitchSegmentsToRings((rel.members || []).filter((m) => m.type === 'way' && m.role === 'outer' && Array.isArray(m.geometry)).map((m) => m.geometry.map((pt) => [pt.lat, pt.lon])));
  };
  const dongjakRings = extractRelOuterRings(2414774);
  const yongsanRings = extractRelOuterRings(2419955);
  let yeouidoRings = extractRelOuterRings(9645421);
  if (yeouidoRings.length === 0) yeouidoRings = extractRelOuterRings(3879672);

  const dongs = [], stations = [], bikeRentals = [];
  for (const e of adminJson.elements) {
    if (e.type !== 'node' || !e.tags) continue;
    const name = e.tags['name:ko'] || e.tags.name;
    if (!name) continue;
    if (['quarter', 'suburb', 'neighbourhood'].includes(e.tags.place)) dongs.push({ name, lat: +e.lat.toFixed(5), lon: +e.lon.toFixed(5), place: e.tags.place });
    else if (e.tags.railway === 'station') stations.push({ name, lat: +e.lat.toFixed(5), lon: +e.lon.toFixed(5) });
    else if (e.tags.amenity === 'bicycle_rental') bikeRentals.push({ name, lat: +e.lat.toFixed(5), lon: +e.lon.toFixed(5) });
  }

  const waterPolys = [], nodeulseomRings = [], greenPolys = [];
  for (const e of wpJson.elements) {
    const nm = e.tags?.name || '';
    if (nm === '노들섬' && (e.type === 'way' || e.type === 'relation')) {
      if (e.type === 'way' && e.geometry?.length >= 4) nodeulseomRings.push(e.geometry.map((p) => [p.lat, p.lon]));
      else if (e.type === 'relation') nodeulseomRings.push(...stitchSegmentsToRings((e.members || []).filter((m) => m.type === 'way' && m.role !== 'inner' && m.geometry).map((m) => m.geometry.map((p) => [p.lat, p.lon]))));
      continue;
    }
    const isWater = (e.tags?.natural === 'water' && !nm.includes('거울못') && !nm.includes('보라매')) || e.tags?.waterway === 'riverbank' || e.tags?.water === 'river';
    if (isWater) {
      if (e.type === 'way' && e.geometry?.length >= 4) {
        const outer = e.geometry.map((p) => [p.lat, p.lon]);
        if (Math.abs(ringAreaSigned(outer)) > 1e-6) waterPolys.push({ outer, inners: [] });
      } else if (e.type === 'relation') {
        const outerSegs = [], innerSegs = [];
        for (const m of e.members || []) {
          if (m.type !== 'way' || !m.geometry) continue;
          const seg = m.geometry.map((p) => [p.lat, p.lon]);
          if (m.role === 'inner') innerSegs.push(seg); else outerSegs.push(seg);
        }
        const outers = stitchSegmentsToRings(outerSegs), inners = stitchSegmentsToRings(innerSegs);
        for (const inn of inners) if (pointInRing(37.5176, 126.9580, inn)) nodeulseomRings.push(inn);
        for (const outer of outers) if (Math.abs(ringAreaSigned(outer)) > 1e-6) waterPolys.push({ outer, inners });
      }
    } else if ((e.tags?.leisure === 'park' || e.tags?.landuse === 'forest' || e.tags?.landuse === 'cemetery') && e.type === 'way' && e.geometry?.length >= 4) {
      const ring = e.geometry.map((p) => [p.lat, p.lon]);
      if (Math.abs(ringAreaSigned(ring)) > 1.5e-6) greenPolys.push({ kind: e.tags.landuse === 'forest' ? 'forest' : 'park', ring });
    }
  }

  const [{ sampleTerrain }] = await Promise.all([buildTerrain(waterPolys, nodeulseomRings), buildAerialOrtho()]);
  const fusion = await buildBuildingsAndStores(dongjakRings, yongsanRings, yeouidoRings, osmBpJson, sampleTerrain, semasStores, bldRegistry, overturePlaces);

  const bridges = buildBridgeDecks(sampleTerrain);
  const cycleways = [], mainRoads = [];
  for (const e of roadsJson.elements) {
    if (e.type !== 'way' || !e.geometry || e.geometry.length < 2 || e.tags?.bridge === 'yes') continue;
    const hw = e.tags?.highway || '';
    const isCycle = hw === 'cycleway' || e.tags?.bicycle === 'designated' || ['track', 'lane', 'shared_lane'].includes(e.tags?.cycleway || '');
    const simp = simplifyPolyline(e.geometry.map((p) => { const [x, z] = toWorld(p.lat, p.lon); return [+x.toFixed(1), +z.toFixed(1)]; }), isCycle ? 16 : 64);
    if (simp.length < 2) continue;
    if (isCycle) cycleways.push({ name: e.tags?.name || '', pts: simp });
    else if (['motorway', 'trunk', 'primary', 'secondary'].includes(hw)) mainRoads.push({ cls: hw, name: e.tags?.name || '', pts: simp });
  }

  const courses = buildRecommendedCourses(sampleTerrain, bridges);
  const landmarks = [
    { id: 'twinpark', name: '래미안트윈파크', district: '동작구', lat: 37.5140, lon: 126.9508, kind: 'landmark', elev: 83 },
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
    { id: 'ichon_park', name: '이촌한강공원', district: '용산구', lat: 37.5192, lon: 126.9685, kind: 'landmark', elev: sampleTerrain(...toWorld(37.5192, 126.9685)) },
    { id: '63square', name: '여의도 63스퀘어', district: '여의도', lat: 37.5198, lon: 126.9402, kind: 'landmark', elev: 252 },
    { id: 'parc1', name: '더현대 서울·파크원', district: '여의도', lat: 37.5263, lon: 126.9278, kind: 'landmark', elev: 322 },
    { id: 'ifc', name: '여의도 IFC·콘래드', district: '여의도', lat: 37.5252, lon: 126.9258, kind: 'landmark', elev: 283 },
    { id: 'assembly', name: '국회의사당', district: '여의도', lat: 37.5318, lon: 126.9142, kind: 'landmark', elev: 45 },
    { id: 'lgtwin', name: 'LG트윈타워', district: '여의도', lat: 37.5279, lon: 126.9293, kind: 'landmark', elev: 144 },
    { id: 'yeouido_park', name: '여의도한강공원', district: '여의도', lat: 37.5284, lon: 126.9344, kind: 'landmark', elev: 12 },
  ];

  const rentalsInBounds = bikeRentals.filter((r) => r.lat >= MIN_LAT && r.lat <= MAX_LAT && r.lon >= MIN_LON && r.lon <= MAX_LON).slice(0, 450);
  const stationMap = new Map();
  for (const s of stations) if (s.lat >= MIN_LAT && s.lat <= MAX_LAT && s.lon >= MIN_LON && s.lon <= MAX_LON && !stationMap.has(s.name)) stationMap.set(s.name, s);
  const uniqueStations = Array.from(stationMap.values());

  const vectors = {
    dongjakRings: dongjakRings.map((r) => simplifyPolyline(r.map(([la, lo]) => { const [x, z] = toWorld(la, lo); return [+x.toFixed(1), +z.toFixed(1)]; }), 100)),
    yongsanRings: yongsanRings.map((r) => simplifyPolyline(r.map(([la, lo]) => { const [x, z] = toWorld(la, lo); return [+x.toFixed(1), +z.toFixed(1)]; }), 100)),
    yeouidoRings: yeouidoRings.map((r) => simplifyPolyline(r.map(([la, lo]) => { const [x, z] = toWorld(la, lo); return [+x.toFixed(1), +z.toFixed(1)]; }), 100)),
    nodeulseomRings: nodeulseomRings.map((r) => simplifyPolyline(r.map(([la, lo]) => { const [x, z] = toWorld(la, lo); return [+x.toFixed(1), +z.toFixed(1)]; }), 64)),
    dongs: dongs.filter((d) => d.lat >= MIN_LAT && d.lat <= MAX_LAT && d.lon >= MIN_LON && d.lon <= MAX_LON),
    stations: uniqueStations,
    bikeRentals: rentalsInBounds.map((r) => { const [x, z] = toWorld(r.lat, r.lon); return [+x.toFixed(1), +z.toFixed(1)]; }),
    bridges, cycleways, mainRoads,
    greenPolys: greenPolys.map((g) => ({ kind: g.kind, pts: simplifyPolyline(g.ring.map(([la, lo]) => { const [x, z] = toWorld(la, lo); return [+x.toFixed(1), +z.toFixed(1)]; }), 225) })).filter((g) => g.pts.length >= 4),
    courses, landmarks,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'world_vectors.json'), JSON.stringify(vectors));

  // Slim Search Index (landmarks + stations + dongs + named buildings + 따릉이; stores searched directly from stores_and_meta.json!)
  const searchItems = [];
  const seenKeys = new Set();
  const pushItem = (it) => {
    const k = `${it.name}|${Math.round(it.lat * 2000)}|${Math.round(it.lon * 2000)}`;
    if (seenKeys.has(k)) return;
    seenKeys.add(k);
    searchItems.push(it);
  };
  for (const lm of landmarks) pushItem({ name: lm.name, kind: '명소', district: lm.district, lat: lm.lat, lon: lm.lon });
  for (const s of uniqueStations) pushItem({ name: `${s.name}역`, kind: '역', district: '', lat: s.lat, lon: s.lon });
  for (const d of vectors.dongs) pushItem({ name: d.name, kind: '동', district: '', lat: d.lat, lon: d.lon });
  for (const b of fusion.namedBuildings) pushItem({ name: b.name, kind: b.kind, district: b.district, lat: b.lat, lon: b.lon, height: b.height });
  for (const r of rentalsInBounds) pushItem({ name: r.name, kind: '따릉이', district: '', lat: r.lat, lon: r.lon });
  fs.writeFileSync(path.join(OUT_DIR, 'search_index.json'), JSON.stringify(searchItems));

  const meta = {
    version: '3.0.0',
    generatedAt: new Date().toISOString(),
    originLat: ORIGIN_LAT, originLon: ORIGIN_LON,
    minLat: MIN_LAT, maxLat: MAX_LAT, minLon: MIN_LON, maxLon: MAX_LON,
    metersPerDegLat: METERS_PER_DEG_LAT, metersPerDegLon: METERS_PER_DEG_LON,
    minX: MIN_X, maxX: MAX_X, minZ: MIN_Z, maxZ: MAX_Z,
    worldWidth: WORLD_WIDTH, worldDepth: WORLD_DEPTH,
    terrainW: TERRAIN_W, terrainH: TERRAIN_H,
    orthoW: ORTHO_W, orthoH: ORTHO_H,
    waterLevel: WATER_LEVEL,
    stats: {
      buildingCount: fusion.buildingCount,
      buildingVertices: fusion.vertexCount,
      registryMatchedCount: fusion.registryMatchedCount,
      storeCount: fusion.storeCount,
      bridgeCount: bridges.length,
      cyclewayCount: cycleways.length,
      roadCount: mainRoads.length,
      stationCount: uniqueStations.length,
      bikeRentalCount: rentalsInBounds.length,
      searchIndexCount: searchItems.length + fusion.storeCount,
    },
    sources: [
      'AWS Open Data Terrarium DEM (z=15)',
      'Esri World Imagery (z=16)',
      'Overture Maps 2026-12-16.0 Buildings & Places',
      '소상공인시장진흥공단 상가(상권)정보 20260930 (공공데이터포털 15083033)',
      '서울특별시 건축물대장 표제부 정보 (서울 열린데이터광장 OA-22424)',
      'OpenStreetMap (Overpass API)',
      'Open-Meteo Weather API',
    ],
  };
  fs.writeFileSync(path.join(OUT_DIR, 'world_meta.json'), JSON.stringify(meta, null, 2));

  console.log(`=== B안 빌드 완료 (${((Date.now() - t0) / 1000).toFixed(1)}s) ===`);
  console.log(JSON.stringify(meta.stats, null, 2));
}

main().catch((err) => {
  console.error('BUILD FAILED:', err);
  process.exit(1);
});
