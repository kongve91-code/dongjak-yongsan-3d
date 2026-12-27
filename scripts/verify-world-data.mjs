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
const smStat = fs.statSync(path.join(DATA_DIR, 'stores_and_meta.json'));
const sm = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'stores_and_meta.json'), 'utf8'));
const orthoStat = fs.statSync(path.join(DATA_DIR, 'aerial_ortho.jpg'));
const ortho2kStat = fs.statSync(path.join(DATA_DIR, 'aerial_ortho_2k.jpg'));
const orthoWestStat = fs.statSync(path.join(DATA_DIR, 'aerial_ortho_west.jpg'));
const orthoEastStat = fs.statSync(path.join(DATA_DIR, 'aerial_ortho_east.jpg'));
const searchStat = fs.statSync(path.join(DATA_DIR, 'search_index.json'));

const toWorld = (lat, lon) => [
  (lon - meta.originLon) * meta.metersPerDegLon,
  -(lat - meta.originLat) * meta.metersPerDegLat,
];
function sampleTerrain(lat, lon) {
  const [x, z] = toWorld(lat, lon);
  const u = Math.max(0, Math.min(1, (x - meta.minX) / meta.worldWidth));
  const v = Math.max(0, Math.min(1, (z - meta.minZ) / meta.worldDepth));
  const gx = u * (meta.terrainW - 1), gy = v * (meta.terrainH - 1);
  const ix = Math.min(meta.terrainW - 2, Math.floor(gx));
  const iy = Math.min(meta.terrainH - 2, Math.floor(gy));
  const fx = gx - ix, fy = gy - iy;
  const w = meta.terrainW;
  return (
    (grid[iy * w + ix] * (1 - fx) + grid[iy * w + ix + 1] * fx) * (1 - fy) +
    (grid[(iy + 1) * w + ix] * (1 - fx) + grid[(iy + 1) * w + ix + 1] * fx) * fy
  );
}

let bad = 0;
for (let i = 0; i < grid.length; i++) if (!Number.isFinite(grid[i]) || grid[i] < -50 || grid[i] > 500) bad++;
check('terrain.f32 integrity', bad === 0, `len=${grid.length}, bad=${bad}`);
check('Namsan summit DEM', sampleTerrain(37.5512, 126.9882) >= 240, `${sampleTerrain(37.5512, 126.9882).toFixed(1)}m`);
check('Nodeulseom DEM', sampleTerrain(37.5176, 126.9562) >= 13 && sampleTerrain(37.5176, 126.9562) <= 20, `${sampleTerrain(37.5176, 126.9562).toFixed(1)}m`);
check('Han River channel floor DEM', sampleTerrain(37.5178, 126.9522) < 5.0, `${sampleTerrain(37.5178, 126.9522).toFixed(1)}m`);
check('aerial_ortho.jpg size', orthoStat.size > 500000, `${(orthoStat.size / 1024 / 1024).toFixed(2)} MB`);
check('aerial_ortho_2k.jpg size', ortho2kStat.size >= 300000 && ortho2kStat.size <= 2.5 * 1024 * 1024, `${(ortho2kStat.size / 1024 / 1024).toFixed(2)} MB`);
check('aerial_ortho_west.jpg z17 HD', orthoWestStat.size >= 800000 && orthoWestStat.size <= 14 * 1024 * 1024, `${(orthoWestStat.size / 1024 / 1024).toFixed(2)} MB`);
check('aerial_ortho_east.jpg z17 HD', orthoEastStat.size >= 800000 && orthoEastStat.size <= 14 * 1024 * 1024, `${(orthoEastStat.size / 1024 / 1024).toFixed(2)} MB`);

const magic = bBuf.toString('ascii', 0, 4);
const ver = bBuf.readUInt32LE(4);
const bCount = bBuf.readUInt32LE(8);
check('buildings.bin v2 format', magic === 'DY3B' && ver === 2 && bCount >= 30000, `magic=${magic}, v=${ver}, buildings=${bCount}, size=${(bBuf.length / 1024 / 1024).toFixed(2)} MB`);

const sCount = sm.sName.length;
const regCount = meta.stats.registryMatchedCount || 0;
check('stores_and_meta.json stores', sCount >= 35000, `stores=${sCount}, size=${(smStat.size / 1024 / 1024).toFixed(2)} MB`);
check('stores_and_meta.json single file < 25MB', smStat.size < 25 * 1024 * 1024, `${(smStat.size / 1024 / 1024).toFixed(2)} MB`);
check('Building registry matched count', regCount >= 1000, `matched=${regCount}`);

const sampleBrands = ['스타벅스', 'CU', 'GS25', '약국', '치과'];
const missBrands = sampleBrands.filter((kw) => !sm.sName.some((n) => n.includes(kw)));
check('Store brand coverage', missBrands.length === 0, `missing=${missBrands.join(',') || 'none'}`);

const bridgeMap = new Map(vectors.bridges.map((b) => [b.id, b]));
for (const bid of ['hangang', 'dongjak', 'jamsu', 'banpo', 'wonhyo', 'mapo', 'seogang', 'seoulgyo', 'yeoui2']) {
  const br = bridgeMap.get(bid);
  let minY = Infinity, maxStep = 0;
  for (let i = 0; i < (br?.points.length || 0); i++) {
    minY = Math.min(minY, br.points[i][1]);
    if (i > 0) maxStep = Math.max(maxStep, Math.abs(br.points[i][1] - br.points[i - 1][1]));
  }
  const minReq = bid === 'jamsu' ? 8.5 : (bid === 'seoulgyo' || bid === 'yeoui2') ? 13.0 : 15.0;
  check(`Bridge ${bid}`, Boolean(br) && minY >= minReq && maxStep < 4.5, `minY=${minY.toFixed(1)}m, maxStep=${maxStep.toFixed(2)}m`);
}

// Verify exact Raemian Twin Park 101..105 dong towers!
for (const d of ['101동', '102동', '103동', '104동', '105동']) {
  const target = `래미안트윈파크 ${d}`;
  const bIdx = sm.bName.findIndex((n) => n === target);
  if (bIdx < 0) {
    check(`Raemian Twin Park ${d}`, false, 'MISSING from bName');
  } else {
    const off = 16 + bIdx * 28;
    const h = bBuf.readFloatLE(off + 4) - bBuf.readFloatLE(off);
    const st = bBuf.readUInt8(off + 10);
    const gf = bBuf.readUInt8(off + 20);
    check(`Raemian Twin Park ${d}`, h >= 66 && h <= 92 && st === 6, `h=${h.toFixed(1)}m, gf=${gf}, style=${st}, road=${sm.bRoad[bIdx] >= 0 ? sm.roads[sm.bRoad[bIdx]] : ''} ${sm.bRoadNo[bIdx]}`);
  }
}

// Verify Yeouido skyscraper heights & National Assembly
const maxHeightByKey = (kw) => {
  let mx = 0;
  for (let i = 0; i < sm.bName.length; i++) {
    if (sm.bName[i] && sm.bName[i].includes(kw)) {
      const off = 16 + i * 28;
      mx = Math.max(mx, bBuf.readFloatLE(off + 4) - bBuf.readFloatLE(off));
    }
  }
  return mx;
};
check('Yeouido Parc1 height', maxHeightByKey('파크원') >= 300, `${maxHeightByKey('파크원').toFixed(1)}m`);
check('Yeouido Three IFC height', maxHeightByKey('Three IFC') >= 270, `${maxHeightByKey('Three IFC').toFixed(1)}m`);
check('Yeouido 63 Square height', maxHeightByKey('63') >= 245, `${maxHeightByKey('63').toFixed(1)}m`);
check('Yeouido National Assembly', sm.bName.some((n) => n && n.includes('국회의사당')), 'present');
check('Yeouido boundary rings', Array.isArray(vectors.yeouidoRings) && vectors.yeouidoRings.length >= 1, `rings=${vectors.yeouidoRings?.length || 0}`);

for (const c of vectors.courses) {
  let maxStep = 0;
  for (let i = 1; i < c.points.length; i++) maxStep = Math.max(maxStep, Math.abs(c.points[i][1] - c.points[i - 1][1]));
  check(`Course ${c.id}`, c.mode === 'flight' ? maxStep < 30 : maxStep < 6.0, `dist=${(c.totalDistMeters / 1000).toFixed(2)}km, maxStepY=${maxStep.toFixed(2)}m`);
}

const requiredNames = ['래미안트윈파크', '더현대', '국회의사당', '상도동', '흑석동', '노량진', '노들섬', '이촌동', '용산역', '남산'];
const missing = requiredNames.filter((q) => !searchIdx.some((it) => it.name.includes(q)));
check(
  'search_index.json coverage',
  searchIdx.length >= 3000 && searchStat.size < 1.5 * 1024 * 1024 && (searchIdx.length + sCount) >= 40000 && missing.length === 0,
  `core=${searchIdx.length} (${(searchStat.size / 1024).toFixed(0)} KB), core+stores=${searchIdx.length + sCount}, missing=${missing.join(',') || 'none'}`
);

if (failed) {
  console.error('\nDATA VERIFICATION FAILED!');
  process.exit(1);
}
console.log('\nALL B-PLAN WORLD DATA CHECKS PASSED!');
