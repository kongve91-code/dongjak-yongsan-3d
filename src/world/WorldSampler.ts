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

function packCellKey(gx: number, gz: number): number {
  return ((gz + 2048) << 12) | ((gx + 2048) & 0xfff);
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

function pointInFlatRing(
  x: number,
  z: number,
  verts: Float32Array,
  vStart: number,
  vCount: number
): boolean {
  let inside = false;
  for (let i = 0, j = vCount - 1; i < vCount; j = i++) {
    const xi = verts[(vStart + i) * 2];
    const zi = verts[(vStart + i) * 2 + 1];
    const xj = verts[(vStart + j) * 2];
    const zj = verts[(vStart + j) * 2 + 1];
    const intersect = (zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export class WorldSampler {
  readonly meta: WorldMeta;
  readonly terrain: Float32Array;
  readonly vectors: WorldVectors;
  readonly buildings: BuildingFootprintData;

  private readonly deckGrid = new Map<number, DeckSeg[]>();
  private readonly deckCellSize = 60;

  // Zero-GC flat typed-array CSR spatial grid for 42k+ buildings
  private readonly bldCellSize = 32;
  private readonly bldOriginX: number;
  private readonly bldOriginZ: number;
  private readonly bldGridW: number;
  private readonly bldGridH: number;
  private readonly bldMinX: Float32Array;
  private readonly bldMaxX: Float32Array;
  private readonly bldMinZ: Float32Array;
  private readonly bldMaxZ: Float32Array;
  private readonly bldCellStart: Uint32Array;
  private readonly bldCellItems: Uint32Array;
  private readonly pickStamp: Uint32Array;
  private pickTick = 1;

  private readonly cycleGrid = new Map<number, [number, number, number, number, string][]>();
  private readonly cycleCellSize = 50;

  private readonly djBounds: [number, number, number, number][];
  private readonly ysBounds: [number, number, number, number][];
  private readonly ydBounds: [number, number, number, number][];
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
    this.buildings = buildings;

    // Index bridge & ramp deck segments into integer-keyed spatial hash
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
            const k = packCellKey(gx, gz);
            let arr = this.cycleGrid.get(k);
            if (!arr) { arr = []; this.cycleGrid.set(k, arr); }
            arr.push([x1, z1, x2, z2, cw.name || '자전거도로']);
          }
        }
      }
    }

    // Build flat two-pass CSR spatial index for building collision & analytical 2.5D ray picking
    const bCount = buildings.count;
    this.bldOriginX = meta.minX - 64;
    this.bldOriginZ = meta.minZ - 64;
    this.bldGridW = Math.ceil((meta.worldWidth + 128) / this.bldCellSize);
    this.bldGridH = Math.ceil((meta.worldDepth + 128) / this.bldCellSize);
    const numCells = this.bldGridW * this.bldGridH;

    this.bldMinX = new Float32Array(bCount);
    this.bldMaxX = new Float32Array(bCount);
    this.bldMinZ = new Float32Array(bCount);
    this.bldMaxZ = new Float32Array(bCount);
    this.pickStamp = new Uint32Array(bCount);

    const cellCounts = new Uint32Array(numCells);
    const verts = buildings.vertices;
    const invCell = 1 / this.bldCellSize;
    const maxGX = this.bldGridW - 1;
    const maxGZ = this.bldGridH - 1;
    let totalRefs = 0;

    // Pass 1: AABBs + cell counts
    for (let i = 0; i < bCount; i++) {
      const start = buildings.vStart[i];
      const cnt = buildings.vCount[i];
      if (cnt < 3) {
        this.bldMinX[i] = 1e9;
        this.bldMaxX[i] = -1e9;
        this.bldMinZ[i] = 1e9;
        this.bldMaxZ[i] = -1e9;
        continue;
      }
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let j = 0; j < cnt; j++) {
        const x = verts[(start + j) * 2];
        const z = verts[(start + j) * 2 + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      this.bldMinX[i] = minX;
      this.bldMaxX[i] = maxX;
      this.bldMinZ[i] = minZ;
      this.bldMaxZ[i] = maxZ;

      const gx0 = Math.max(0, Math.min(maxGX, Math.floor((minX - this.bldOriginX) * invCell)));
      const gx1 = Math.max(0, Math.min(maxGX, Math.floor((maxX - this.bldOriginX) * invCell)));
      const gz0 = Math.max(0, Math.min(maxGZ, Math.floor((minZ - this.bldOriginZ) * invCell)));
      const gz1 = Math.max(0, Math.min(maxGZ, Math.floor((maxZ - this.bldOriginZ) * invCell)));
      for (let gz = gz0; gz <= gz1; gz++) {
        const rowOff = gz * this.bldGridW;
        for (let gx = gx0; gx <= gx1; gx++) {
          cellCounts[rowOff + gx]++;
          totalRefs++;
        }
      }
    }

    // Prefix sum into CSR start offsets
    this.bldCellStart = new Uint32Array(numCells + 1);
    let running = 0;
    for (let c = 0; c < numCells; c++) {
      this.bldCellStart[c] = running;
      running += cellCounts[c];
    }
    this.bldCellStart[numCells] = running;

    // Pass 2: Fill flat item array
    this.bldCellItems = new Uint32Array(totalRefs);
    const cursor = new Uint32Array(this.bldCellStart.subarray(0, numCells));
    for (let i = 0; i < bCount; i++) {
      const minX = this.bldMinX[i];
      if (minX > this.bldMaxX[i]) continue;
      const gx0 = Math.max(0, Math.min(maxGX, Math.floor((minX - this.bldOriginX) * invCell)));
      const gx1 = Math.max(0, Math.min(maxGX, Math.floor((this.bldMaxX[i] - this.bldOriginX) * invCell)));
      const gz0 = Math.max(0, Math.min(maxGZ, Math.floor((this.bldMinZ[i] - this.bldOriginZ) * invCell)));
      const gz1 = Math.max(0, Math.min(maxGZ, Math.floor((this.bldMaxZ[i] - this.bldOriginZ) * invCell)));
      for (let gz = gz0; gz <= gz1; gz++) {
        const rowOff = gz * this.bldGridW;
        for (let gx = gx0; gx <= gx1; gx++) {
          const ci = rowOff + gx;
          this.bldCellItems[cursor[ci]++] = i;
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
    this.ydBounds = computeBounds(vectors.yeouidoRings || []);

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
          const k = packCellKey(gx, gz);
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
    const segs = this.deckGrid.get(packCellKey(gx, gz));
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

    if (kind === 'ground') {
      const cSegs = this.cycleGrid.get(
        packCellKey(Math.floor(x / this.cycleCellSize), Math.floor(z / this.cycleCellSize))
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
      packCellKey(Math.floor(x / this.deckCellSize), Math.floor(z / this.deckCellSize))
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
    const invCell = 1 / this.bldCellSize;
    const gx = Math.floor((x - this.bldOriginX) * invCell);
    const gz = Math.floor((z - this.bldOriginZ) * invCell);
    const gw = this.bldGridW;
    const gh = this.bldGridH;
    const baseYArr = this.buildings.baseY;
    const topYArr = this.buildings.topY;
    const minXArr = this.bldMinX;
    const maxXArr = this.bldMaxX;
    const minZArr = this.bldMinZ;
    const maxZArr = this.bldMaxZ;
    const cellStart = this.bldCellStart;
    const cellItems = this.bldCellItems;

    let nx = x, nz = z, hit = false;
    for (let dz = -1; dz <= 1; dz++) {
      const cz = gz + dz;
      if (cz < 0 || cz >= gh) continue;
      const rowOff = cz * gw;
      for (let dx = -1; dx <= 1; dx++) {
        const cx = gx + dx;
        if (cx < 0 || cx >= gw) continue;
        const ci = rowOff + cx;
        const s = cellStart[ci];
        const e = cellStart[ci + 1];
        for (let k = s; k < e; k++) {
          const bi = cellItems[k];
          if (y < baseYArr[bi] - 0.5 || y > topYArr[bi] + 1.0) continue;
          const bMinX = minXArr[bi];
          const bMaxX = maxXArr[bi];
          const bMinZ = minZArr[bi];
          const bMaxZ = maxZArr[bi];
          if (
            nx < bMinX - radius ||
            nx > bMaxX + radius ||
            nz < bMinZ - radius ||
            nz > bMaxZ + radius
          ) {
            continue;
          }
          const left = nx - (bMinX - radius);
          const right = bMaxX + radius - nx;
          const top = nz - (bMinZ - radius);
          const bottom = bMaxZ + radius - nz;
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

  /**
   * Sub-millisecond analytical 2.5D ray-building picker using Amanatides-Woo grid traversal.
   * Zero Three.js CPU triangle raycasting required!
   */
  pickBuildingByRay(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist = 2600
  ): number {
    this.pickTick++;
    if (this.pickTick >= 0xfffffff0) {
      this.pickStamp.fill(0);
      this.pickTick = 1;
    }
    const tick = this.pickTick;
    const stamp = this.pickStamp;
    const gw = this.bldGridW;
    const gh = this.bldGridH;
    const cellSize = this.bldCellSize;
    const origX = this.bldOriginX;
    const origZ = this.bldOriginZ;
    const gridMaxX = origX + gw * cellSize;
    const gridMaxZ = origZ + gh * cellSize;

    let bestT = maxDist;
    let bestBld = -1;

    const baseYArr = this.buildings.baseY;
    const topYArr = this.buildings.topY;
    const vStartArr = this.buildings.vStart;
    const vCountArr = this.buildings.vCount;
    const verts = this.buildings.vertices;
    const minXArr = this.bldMinX;
    const maxXArr = this.bldMaxX;
    const minZArr = this.bldMinZ;
    const maxZArr = this.bldMaxZ;
    const cellStart = this.bldCellStart;
    const cellItems = this.bldCellItems;

    const invDx = Math.abs(dx) > 1e-8 ? 1 / dx : 0;
    const invDy = Math.abs(dy) > 1e-8 ? 1 / dy : 0;
    const invDz = Math.abs(dz) > 1e-8 ? 1 / dz : 0;

    const testCell = (cx: number, cz: number) => {
      if (cx < 0 || cx >= gw || cz < 0 || cz >= gh) return;
      const ci = cz * gw + cx;
      const s = cellStart[ci];
      const e = cellStart[ci + 1];
      for (let k = s; k < e; k++) {
        const bi = cellItems[k];
        if (stamp[bi] === tick) continue;
        stamp[bi] = tick;

        const bMinX = minXArr[bi];
        const bMaxX = maxXArr[bi];
        const bMinZ = minZArr[bi];
        const bMaxZ = maxZArr[bi];
        const baseY = baseYArr[bi];
        const topY = topYArr[bi];

        // 3D Ray-AABB slab test
        let tMin = 0.5;
        let tMax = bestT;

        if (invDx !== 0) {
          const tx1 = (bMinX - ox) * invDx;
          const tx2 = (bMaxX - ox) * invDx;
          const tLo = tx1 < tx2 ? tx1 : tx2;
          const tHi = tx1 < tx2 ? tx2 : tx1;
          if (tLo > tMin) tMin = tLo;
          if (tHi < tMax) tMax = tHi;
          if (tMin > tMax) continue;
        } else if (ox < bMinX || ox > bMaxX) {
          continue;
        }

        if (invDy !== 0) {
          const ty1 = (baseY - oy) * invDy;
          const ty2 = (topY - oy) * invDy;
          const tLo = ty1 < ty2 ? ty1 : ty2;
          const tHi = ty1 < ty2 ? ty2 : ty1;
          if (tLo > tMin) tMin = tLo;
          if (tHi < tMax) tMax = tHi;
          if (tMin > tMax) continue;
        } else if (oy < baseY || oy > topY) {
          continue;
        }

        if (invDz !== 0) {
          const tz1 = (bMinZ - oz) * invDz;
          const tz2 = (bMaxZ - oz) * invDz;
          const tLo = tz1 < tz2 ? tz1 : tz2;
          const tHi = tz1 < tz2 ? tz2 : tz1;
          if (tLo > tMin) tMin = tLo;
          if (tHi < tMax) tMax = tHi;
          if (tMin > tMax) continue;
        } else if (oz < bMinZ || oz > bMaxZ) {
          continue;
        }

        const vStart = vStartArr[bi];
        const vCount = vCountArr[bi];

        // Roof cap test
        if (dy < -1e-6) {
          const tCap = (topY - oy) / dy;
          if (tCap > 0.5 && tCap < bestT) {
            const hx = ox + dx * tCap;
            const hz = oz + dz * tCap;
            if (hx >= bMinX && hx <= bMaxX && hz >= bMinZ && hz <= bMaxZ && pointInFlatRing(hx, hz, verts, vStart, vCount)) {
              bestT = tCap;
              bestBld = bi;
            }
          }
        }

        // Vertical wall segment tests
        for (let j = 0; j < vCount; j++) {
          const jn = (j + 1) % vCount;
          const x1 = verts[(vStart + j) * 2];
          const z1 = verts[(vStart + j) * 2 + 1];
          const ex = verts[(vStart + jn) * 2] - x1;
          const ez = verts[(vStart + jn) * 2 + 1] - z1;
          const denom = dx * ez - dz * ex;
          if (Math.abs(denom) <= 1e-8) continue;
          const rx = x1 - ox;
          const rz = z1 - oz;
          const t = (rx * ez - rz * ex) / denom;
          if (t <= 0.5 || t >= bestT) continue;
          const u = (rx * dz - rz * dx) / denom;
          if (u < 0 || u > 1) continue;
          const hy = oy + dy * t;
          if (hy >= baseY && hy <= topY) {
            bestT = t;
            bestBld = bi;
          }
        }
      }
    };

    // Near-vertical ray fast path
    if (Math.hypot(dx, dz) < 1e-5) {
      const cx = Math.floor((ox - origX) / cellSize);
      const cz = Math.floor((oz - origZ) / cellSize);
      testCell(cx, cz);
      return bestBld;
    }

    // Clip ray to 2D grid bounds
    let tEnter = 0;
    let tExit = maxDist;
    if (invDx !== 0) {
      const tx1 = (origX - ox) * invDx;
      const tx2 = (gridMaxX - ox) * invDx;
      tEnter = Math.max(tEnter, Math.min(tx1, tx2));
      tExit = Math.min(tExit, Math.max(tx1, tx2));
    } else if (ox < origX || ox > gridMaxX) {
      return -1;
    }
    if (invDz !== 0) {
      const tz1 = (origZ - oz) * invDz;
      const tz2 = (gridMaxZ - oz) * invDz;
      tEnter = Math.max(tEnter, Math.min(tz1, tz2));
      tExit = Math.min(tExit, Math.max(tz1, tz2));
    } else if (oz < origZ || oz > gridMaxZ) {
      return -1;
    }
    if (tEnter > tExit) return -1;

    const sx = ox + dx * (tEnter + 1e-4);
    const sz = oz + dz * (tEnter + 1e-4);
    let gx = Math.max(0, Math.min(gw - 1, Math.floor((sx - origX) / cellSize)));
    let gz = Math.max(0, Math.min(gh - 1, Math.floor((sz - origZ) / cellSize)));

    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    const tDeltaX = stepX !== 0 ? Math.abs(cellSize * invDx) : Infinity;
    const tDeltaZ = stepZ !== 0 ? Math.abs(cellSize * invDz) : Infinity;

    const nextBoundX = stepX > 0 ? origX + (gx + 1) * cellSize : origX + gx * cellSize;
    const nextBoundZ = stepZ > 0 ? origZ + (gz + 1) * cellSize : origZ + gz * cellSize;
    let tMaxX = stepX !== 0 ? (nextBoundX - ox) * invDx : Infinity;
    let tMaxZ = stepZ !== 0 ? (nextBoundZ - oz) * invDz : Infinity;
    let tCellEnter = tEnter;

    const maxSteps = gw + gh + 4;
    for (let s = 0; s < maxSteps; s++) {
      if (tCellEnter >= bestT || tCellEnter > tExit) break;
      testCell(gx, gz);
      if (tMaxX < tMaxZ) {
        tCellEnter = tMaxX;
        gx += stepX;
        tMaxX += tDeltaX;
        if (gx < 0 || gx >= gw) break;
      } else {
        tCellEnter = tMaxZ;
        gz += stepZ;
        tMaxZ += tDeltaZ;
        if (gz < 0 || gz >= gh) break;
      }
    }

    return bestBld;
  }

  findNearestBuildingAt(x: number, z: number, maxRadius = 28): number {
    const r = Math.max(4, maxRadius);
    const cellSize = this.bldCellSize;
    const gx0 = Math.max(0, Math.floor((x - r - this.bldOriginX) / cellSize));
    const gx1 = Math.min(this.bldGridW - 1, Math.floor((x + r - this.bldOriginX) / cellSize));
    const gz0 = Math.max(0, Math.floor((z - r - this.bldOriginZ) / cellSize));
    const gz1 = Math.min(this.bldGridH - 1, Math.floor((z + r - this.bldOriginZ) / cellSize));

    const verts = this.buildings.vertices;
    let bestHit = -1;
    let bestTop = -Infinity;
    let bestDist2 = r * r;
    let bestNear = -1;

    for (let gz = gz0; gz <= gz1; gz++) {
      const rowOff = gz * this.bldGridW;
      for (let gx = gx0; gx <= gx1; gx++) {
        const ci = rowOff + gx;
        const start = this.bldCellStart[ci];
        const end = this.bldCellStart[ci + 1];
        for (let p = start; p < end; p++) {
          const i = this.bldCellItems[p];
          if (x >= this.bldMinX[i] && x <= this.bldMaxX[i] && z >= this.bldMinZ[i] && z <= this.bldMaxZ[i]) {
            const vs = this.buildings.vStart[i];
            const vc = this.buildings.vCount[i];
            let inside = false;
            for (let j = 0, k = vc - 1; j < vc; k = j++) {
              const xj = verts[(vs + j) * 2], zj = verts[(vs + j) * 2 + 1];
              const xk = verts[(vs + k) * 2], zk = verts[(vs + k) * 2 + 1];
              if ((zj > z) !== (zk > z) && x < ((xk - xj) * (z - zj)) / (zk - zj + 1e-12) + xj) {
                inside = !inside;
              }
            }
            if (inside && this.buildings.topY[i] > bestTop) {
              bestTop = this.buildings.topY[i];
              bestHit = i;
            }
          }
          const cx = (this.bldMinX[i] + this.bldMaxX[i]) * 0.5;
          const cz = (this.bldMinZ[i] + this.bldMaxZ[i]) * 0.5;
          const d2 = (cx - x) ** 2 + (cz - z) ** 2;
          if (d2 < bestDist2) {
            bestDist2 = d2;
            bestNear = i;
          }
        }
      }
    }
    return bestHit >= 0 ? bestHit : bestNear;
  }

  lookupLocation(x: number, z: number): { district: '동작구' | '용산구' | '여의도' | '인접구'; dong: string; lat: number; lon: number } {
    let district: '동작구' | '용산구' | '여의도' | '인접구' = '인접구';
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
    if (district === '인접구' && this.vectors.yeouidoRings) {
      for (let i = 0; i < this.vectors.yeouidoRings.length; i++) {
        const [bx0, bz0, bx1, bz1] = this.ydBounds[i];
        if (x >= bx0 && x <= bx1 && z >= bz0 && z <= bz1 && pointInRing(x, z, this.vectors.yeouidoRings[i])) {
          district = '여의도';
          break;
        }
      }
    }
    let bestDong =
      district === '동작구' ? '노량진동' : district === '용산구' ? '이촌동' : district === '여의도' ? '여의도동' : '한강';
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
