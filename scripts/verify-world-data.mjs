import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', 'public', 'data');

let failed = false;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}: ${detail}`);
  if (!ok) failed = true;
}

const meta = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'world_meta.json'), 'utf8'));
const tBuf = fs.readFileSync(path.join(DATA_DIR, 'terrain.f32'));
const grid = new Float32Array(tBuf.buffer, tBuf.byteOffset, tBuf.byteLength / 4);
const vectors = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'world_vectors.json'), 'utf8'));
const searchIdx = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'search_index.json'), 'utf8'));
const bBuf = fs.readFileSync(path.join(DATA_DIR, 'buildings.bin'));
const orthoStat = fs.statSync(path.join(DATA_DIR, 'aerial_ortho.jpg'));

// Helpers
const toWorld = (lat, lon) => [
  (lon - meta.originLon) * meta.metersPerDegLon,
  -(lat - meta.originLat) * meta.metersPerDegLat,
];
function sampleTerrain(lat, lon) {
  const [x, z] = toWorld(lat, lon);
  const u = Math.max(0, Math.min(1, (x - meta.minX) / meta.worldWidth));
  const v = Math.max(0, Math.min(1, (z - meta.minZ) / meta.worldDepth));
  const gx = u * (meta.terrainW - 1);
  const gy = v * (meta.terrainH - 1);
  const ix = Math.min(meta.terrainW - 2, Math.floor(gx));
  const iy = Math.min(meta.terrainH - 2, Math.floor(gy));
  const fx = gx - ix, fy = gy - iy;
  const w = meta.terrainW;
  return (
    (grid[iy * w + ix] * (1 - fx) + grid[iy * w + ix + 1] * fx) * (1 - fy) +
    (grid[(iy + 1) * w + ix] * (1 - fx) + grid[(iy + 1) * w + ix + 1] * fx) * fy
  );
}

// 1. Terrain NaN / bounds
let bad = 0, tMin = Infinity, tMax = -Infinity;
for (let i = 0; i < grid.length; i++) {
  const v = grid[i];
  if (!Number.isFinite(v) || v < -50 || v > 500) bad++;
  if (v < tMin) tMin = v;
  if (v > tMax) tMax = v;
}
check('terrain.f32 integrity', bad === 0 && grid.length === meta.terrainW * meta.terrainH, `len=${grid.length}, min=${tMin.toFixed(1)}m, max=${tMax.toFixed(1)}m, bad=${bad}`);

// 2. Landmark elevations
const namsan = sampleTerrain(37.5512, 126.9882);
const nodeul = sampleTerrain(37.5176, 126.9562);
const river = sampleTerrain(37.5178, 126.9522);
check('Namsan summit DEM', namsan >= 240 && namsan <= 275, `${namsan.toFixed(1)}m (expected 240∼275m)`);
check('Nodeulseom DEM', nodeul >= 13 && nodeul <= 20, `${nodeul.toFixed(1)}m (expected 13∼20m)`);
check('Han River channel floor DEM', river < 5.0, `${river.toFixed(1)}m (expected < 5.0m)`);

// 3. Ortho image
check('aerial_ortho.jpg size', orthoStat.size > 500000, `${(orthoStat.size / 1024 / 1024).toFixed(2)} MB`);

// 4. Buildings binary
const magic = bBuf.toString('ascii', 0, 4);
const bCount = bBuf.readUInt32LE(8);
const vCount = bBuf.readUInt32LE(12);
check('buildings.bin magic & count', magic === 'DY3B' && bCount >= 20000, `magic=${magic}, buildings=${bCount}, verts=${vCount}, size=${(bBuf.length / 1024 / 1024).toFixed(2)} MB`);

// 5. District boundaries
check('Admin boundary rings', vectors.dongjakRings.length >= 1 && vectors.yongsanRings.length >= 1, `동작구=${vectors.dongjakRings.length}, 용산구=${vectors.yongsanRings.length}`);

// 6. Bridges continuity (sampleRideableSurface at 5m spacing over Han River crossings)
const majorBridgeIds = ['hangang', 'dongjak', 'jamsu', 'banpo', 'wonhyo'];
const bridgeMap = new Map(vectors.bridges.map((b) => [b.id, b]));
for (const bid of majorBridgeIds) {
  const br = bridgeMap.get(bid);
  let minY = Infinity, maxStep = 0;
  if (br) {
    for (let i = 0; i < br.points.length; i++) {
      const y = br.points[i][1];
      if (y < minY) minY = y;
      if (i > 0) {
        const dy = Math.abs(y - br.points[i - 1][1]);
        if (dy > maxStep) maxStep = dy;
      }
    }
  }
  const minReq = bid === 'jamsu' ? 8.5 : 15.0;
  check(`Bridge ${bid} continuity`, Boolean(br) && minY >= minReq && maxStep < 4.5, `pts=${br?.points.length ?? 0}, minY=${minY.toFixed(1)}m, maxStep=${maxStep.toFixed(2)}m`);
}

// 7. Courses continuity
for (const c of vectors.courses) {
  let maxStep = 0;
  for (let i = 1; i < c.points.length; i++) {
    const dy = Math.abs(c.points[i][1] - c.points[i - 1][1]);
    if (dy > maxStep) maxStep = dy;
  }
  const ok = c.mode === 'flight' ? maxStep < 30 : maxStep < 6.0;
  check(`Course ${c.id} (${c.name})`, ok && c.points.length >= 20, `dist=${(c.totalDistMeters / 1000).toFixed(2)}km, pts=${c.points.length}, maxStepY=${maxStep.toFixed(2)}m`);
}

// 8. Search index required Korean names
const requiredNames = ['상도동', '흑석동', '노량진', '노들섬', '이촌동', '용산역', '남산'];
const missing = requiredNames.filter((q) => !searchIdx.some((it) => it.name.includes(q)));
check('search_index.json coverage', searchIdx.length >= 3000 && missing.length === 0, `total=${searchIdx.length}, missing=${missing.join(',') || 'none'}`);

if (failed) {
  console.error('\nDATA VERIFICATION FAILED!');
  process.exit(1);
}
console.log('\nALL WORLD DATA CHECKS PASSED!');
