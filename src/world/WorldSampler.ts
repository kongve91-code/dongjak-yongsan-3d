import {
  BridgeDef,
  BuildingFootprintData,
  SurfaceSample,
  WorldMeta,
  WorldVectors,
  worldToLatLon,
} from './constants';

interface DeckSeg {
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
  halfW: number;
  deckType: 'bridge' | 'cycleway' | 'rail';
  bridgeId: string;
  name: string;
}

interface BldCollider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cx: number;
  cz: number;
  radius: number;
  baseY: number;
  topY: number;
}

function pointInRing(x: number, z: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], zi = ring[i][1];
    const xj = ring[j][0], zj = ring[j][1];
    const intersect = (zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export class WorldSampler {
  readonly meta: WorldMeta;
  readonly terrain: Float32Array;
  readonly vectors: WorldVectors;

  private readonly deckGrid = new Map<string, DeckSeg[]>();
  private readonly deckCellSize = 60;

  private readonly bldGrid = new Map<string, BldCollider[]>();
  private readonly bldCellSize = 28;

  private readonly cycleGrid = new Map<string, [number, number, number, number, string][]>();
  private readonly cycleCellSize = 50;

  private readonly djBounds: [number, number, number, number][];
  private readonly ysBounds: [number, number, number, number][];
  private readonly dongWorld: { name: string; x: number; z: number }[];

  constructor(
    meta: WorldMeta,
    terrain: Float32Array,
    vectors: WorldVectors,
    buildings: BuildingFootprintData
  ) {
    this.meta = meta;
    this.terrain = terrain;
    this.vectors = vectors;

    // Index bridge & ramp deck segments into spatial hash
    for (const br of vectors.bridges) {
      if (br.deckType === 'rail') continue;
      this.indexBridge(br);
    }

    // Index cycleway segments for surface classification
    for (const cw of vectors.cycleways) {
      for (let i = 0; i < cw.pts.length - 1; i++) {
        const [x1, z1] = cw.pts[i];
        const [x2, z2] = cw.pts[i + 1];
        const gx0 = Math.floor(Math.min(x1, x2) / this.cycleCellSize);
        const gx1 = Math.floor(Math.max(x1, x2) / this.cycleCellSize);
        const gz0 = Math.floor(Math.min(z1, z2) / this.cycleCellSize);
        const gz1 = Math.floor(Math.max(z1, z2) / this.cycleCellSize);
        for (let gz = gz0; gz <= gz1; gz++) {
          for (let gx = gx0; gx <= gx1; gx++) {
            const k = `${gx}_${gz}`;
            let arr = this.cycleGrid.get(k);
            if (!arr) { arr = []; this.cycleGrid.set(k, arr); }
            arr.push([x1, z1, x2, z2, cw.name || '자전거도로']);
          }
        }
      }
    }

    // Index building colliders into 28m spatial hash
    const verts = buildings.vertices;
    for (let i = 0; i < buildings.count; i++) {
      const start = buildings.vStart[i];
      const cnt = buildings.vCount[i];
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      let sx = 0, sz = 0;
      for (let j = 0; j < cnt; j++) {
        const x = verts[(start + j) * 2];
        const z = verts[(start + j) * 2 + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
        sx += x;
        sz += z;
      }
      const cx = sx / cnt;
      const cz = sz / cnt;
      const rad = Math.min(28, Math.max(2, Math.hypot(maxX - minX, maxZ - minZ) * 0.42));
      const col: BldCollider = {
        minX, maxX, minZ, maxZ, cx, cz, radius: rad,
        baseY: buildings.baseY[i], topY: buildings.topY[i],
      };
      const gx0 = Math.floor(minX / this.bldCellSize);
      const gx1 = Math.floor(maxX / this.bldCellSize);
      const gz0 = Math.floor(minZ / this.bldCellSize);
      const gz1 = Math.floor(maxZ / this.bldCellSize);
      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const k = `${gx}_${gz}`;
          let arr = this.bldGrid.get(k);
          if (!arr) { arr = []; this.bldGrid.set(k, arr); }
          arr.push(col);
        }
      }
    }

    const computeBounds = (rings: [number, number][][]) =>
      rings.map((r) => {
        let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
        for (const [x, z] of r) {
          if (x < bx0) bx0 = x;
          if (x > bx1) bx1 = x;
          if (z < bz0) bz0 = z;
          if (z > bz1) bz1 = z;
        }
        return [bx0, bz0, bx1, bz1] as [number, number, number, number];
      });
    this.djBounds = computeBounds(vectors.dongjakRings);
    this.ysBounds = computeBounds(vectors.yongsanRings);

    this.dongWorld = vectors.dongs.map((d) => ({
      name: d.name,
      x: (d.lon - meta.originLon) * meta.metersPerDegLon,
      z: -(d.lat - meta.originLat) * meta.metersPerDegLat,
    }));
  }

  private indexBridge(br: BridgeDef) {
    const pts = br.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const seg: DeckSeg = {
        x1: a[0], y1: a[1], z1: a[2],
        x2: b[0], y2: b[1], z2: b[2],
        halfW: br.halfWidth,
        deckType: br.deckType,
        bridgeId: br.id,
        name: br.name,
      };
      const pad = br.halfWidth + 2;
      const gx0 = Math.floor((Math.min(a[0], b[0]) - pad) / this.deckCellSize);
      const gx1 = Math.floor((Math.max(a[0], b[0]) + pad) / this.deckCellSize);
      const gz0 = Math.floor((Math.min(a[2], b[2]) - pad) / this.deckCellSize);
      const gz1 = Math.floor((Math.max(a[2], b[2]) + pad) / this.deckCellSize);
      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const k = `${gx}_${gz}`;
          let arr = this.deckGrid.get(k);
          if (!arr) { arr = []; this.deckGrid.set(k, arr); }
          arr.push(seg);
        }
      }
    }
  }

  sampleTerrain(x: number, z: number): number {
    const m = this.meta;
    const u = Math.max(0, Math.min(1, (x - m.minX) / m.worldWidth));
    const v = Math.max(0, Math.min(1, (z - m.minZ) / m.worldDepth));
    const gx = u * (m.terrainW - 1);
    const gy = v * (m.terrainH - 1);
    const ix = Math.min(m.terrainW - 2, Math.floor(gx));
    const iy = Math.min(m.terrainH - 2, Math.floor(gy));
    const fx = gx - ix;
    const fy = gy - iy;
    const w = m.terrainW;
    const t = this.terrain;
    const v00 = t[iy * w + ix];
    const v10 = t[iy * w + ix + 1];
    const v01 = t[(iy + 1) * w + ix];
    const v11 = t[(iy + 1) * w + ix + 1];
    return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
  }

  /**
   * Returns highest valid rideable surface (bridge deck or terrain)
   * such that deckY <= currentY + 2.4m. This enables passing UNDER Han River
   * bridges along riverside bike paths while riding ON TOP when taking ramps!
   */
  sampleRideableSurface(
    x: number,
    z: number,
    currentY: number,
    fwdX = 0,
    fwdZ = -1
  ): SurfaceSample {
    const groundY = this.sampleTerrain(x, z);
    let bestY = groundY;
    let kind: SurfaceSample['surfaceKind'] =
      groundY < this.meta.waterLevel - 0.15 ? 'water' : 'ground';
    let name = kind === 'water' ? '한강 수면' : '';
    let bridgeId: string | null = null;

    const gx = Math.floor(x / this.deckCellSize);
    const gz = Math.floor(z / this.deckCellSize);
    const segs = this.deckGrid.get(`${gx}_${gz}`);
    if (segs) {
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        const dx = s.x2 - s.x1, dz = s.z2 - s.z1;
        const l2 = dx * dx + dz * dz;
        if (l2 < 1e-4) continue;
        const t = Math.max(0, Math.min(1, ((x - s.x1) * dx + (z - s.z1) * dz) / l2));
        const px = s.x1 + t * dx;
        const pz = s.z1 + t * dz;
        const d = Math.hypot(x - px, z - pz);
        if (d <= s.halfW + 1.2) {
          const dy = s.y1 + t * (s.y2 - s.y1);
          if (dy <= currentY + 2.8 && dy >= bestY - 0.25) {
            bestY = dy;
            kind = s.deckType === 'cycleway' ? 'cycleway' : 'bridge';
            name = s.name;
            bridgeId = s.bridgeId;
          }
        }
      }
    }

    // If on ground, check whether near an OSM cycleway
    if (kind === 'ground') {
      const cSegs = this.cycleGrid.get(
        `${Math.floor(x / this.cycleCellSize)}_${Math.floor(z / this.cycleCellSize)}`
      );
      if (cSegs) {
        for (let i = 0; i < cSegs.length; i++) {
          const [x1, z1, x2, z2, cName] = cSegs[i];
          const dx = x2 - x1, dz = z2 - z1;
          const l2 = dx * dx + dz * dz;
          if (l2 < 1e-4) continue;
          const t = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / l2));
          if (Math.hypot(x - (x1 + t * dx), z - (z1 + t * dz)) <= 6.5) {
            kind = 'cycleway';
            name = cName;
            break;
          }
        }
      }
    }

    // Compute forward slope grade
    const ahead = 5.0;
    const aheadElev = this.quickSurfaceHeight(x + fwdX * ahead, z + fwdZ * ahead, bestY);
    const backElev = this.quickSurfaceHeight(x - fwdX * ahead, z - fwdZ * ahead, bestY);
    const rawSlope = (aheadElev - backElev) / (ahead * 2);
    const slopeGrade = Math.max(-0.22, Math.min(0.22, rawSlope));

    return { elevation: bestY, slopeGrade, surfaceKind: kind, surfaceName: name, onBridgeId: bridgeId };
  }

  private quickSurfaceHeight(x: number, z: number, refY: number): number {
    let bestY = this.sampleTerrain(x, z);
    const segs = this.deckGrid.get(
      `${Math.floor(x / this.deckCellSize)}_${Math.floor(z / this.deckCellSize)}`
    );
    if (segs) {
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        const dx = s.x2 - s.x1, dz = s.z2 - s.z1;
        const l2 = dx * dx + dz * dz;
        if (l2 < 1e-4) continue;
        const t = Math.max(0, Math.min(1, ((x - s.x1) * dx + (z - s.z1) * dz) / l2));
        const d = Math.hypot(x - (s.x1 + t * dx), z - (s.z1 + t * dz));
        if (d <= s.halfW + 1.2) {
          const dy = s.y1 + t * (s.y2 - s.y1);
          if (dy <= refY + 2.8 && dy >= bestY - 0.25) bestY = dy;
        }
      }
    }
    return bestY;
  }

  resolveBuildingCollision(
    x: number,
    z: number,
    y: number,
    radius: number
  ): { x: number; z: number; hit: boolean } {
    const gx = Math.floor(x / this.bldCellSize);
    const gz = Math.floor(z / this.bldCellSize);
    let nx = x, nz = z, hit = false;

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = this.bldGrid.get(`${gx + dx}_${gz + dz}`);
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const b = arr[i];
          if (y < b.baseY - 0.5 || y > b.topY + 1.0) continue;
          if (
            nx < b.minX - radius ||
            nx > b.maxX + radius ||
            nz < b.minZ - radius ||
            nz > b.maxZ + radius
          ) {
            continue;
          }
          // Push out along shortest AABB penetration axis (soft urban riding feel)
          const left = nx - (b.minX - radius);
          const right = b.maxX + radius - nx;
          const top = nz - (b.minZ - radius);
          const bottom = b.maxZ + radius - nz;
          const m = Math.min(left, right, top, bottom);
          if (m > 0 && m < radius * 2.5) {
            hit = true;
            if (m === left) nx -= left * 0.65;
            else if (m === right) nx += right * 0.65;
            else if (m === top) nz -= top * 0.65;
            else nz += bottom * 0.65;
          }
        }
      }
    }
    return { x: nx, z: nz, hit };
  }

  lookupLocation(x: number, z: number): { district: '동작구' | '용산구' | '인접구'; dong: string; lat: number; lon: number } {
    let district: '동작구' | '용산구' | '인접구' = '인접구';
    for (let i = 0; i < this.vectors.dongjakRings.length; i++) {
      const [bx0, bz0, bx1, bz1] = this.djBounds[i];
      if (x >= bx0 && x <= bx1 && z >= bz0 && z <= bz1 && pointInRing(x, z, this.vectors.dongjakRings[i])) {
        district = '동작구';
        break;
      }
    }
    if (district === '인접구') {
      for (let i = 0; i < this.vectors.yongsanRings.length; i++) {
        const [bx0, bz0, bx1, bz1] = this.ysBounds[i];
        if (x >= bx0 && x <= bx1 && z >= bz0 && z <= bz1 && pointInRing(x, z, this.vectors.yongsanRings[i])) {
          district = '용산구';
          break;
        }
      }
    }
    // Find nearest dong name
    let bestDong = district === '동작구' ? '노량진동' : district === '용산구' ? '이촌동' : '한강';
    let bestD = Infinity;
    for (let i = 0; i < this.dongWorld.length; i++) {
      const d = this.dongWorld[i];
      const distSq = (x - d.x) ** 2 + (z - d.z) ** 2;
      if (distSq < bestD) {
        bestD = distSq;
        bestDong = d.name;
      }
    }
    const [lat, lon] = worldToLatLon(this.meta, x, z);
    return { district, dong: bestDong, lat, lon };
  }

  clampToWorld(x: number, z: number, pad = 120): [number, number] {
    return [
      Math.max(this.meta.minX + pad, Math.min(this.meta.maxX - pad, x)),
      Math.max(this.meta.minZ + pad, Math.min(this.meta.maxZ - pad, z)),
    ];
  }
}
