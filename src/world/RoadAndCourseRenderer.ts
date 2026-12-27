import * as THREE from 'three';
import { CourseDef, ThemeId, WorldVectors } from './constants';
import { WorldSampler } from './WorldSampler';

interface TrafficPath {
  pts: [number, number, number][];
  cum: number[];
  totalLen: number;
  laneOffset: number;
  isBridge: boolean;
}

interface TrafficVehicle {
  pathIdx: number;
  dist: number;
  speed: number;
  dir: 1 | -1;
  sx: number;
  sy: number;
  sz: number;
}

function buildRibbonMesh(
  polylines: { pts: [number, number][]; halfW: number; yOff: number }[],
  sampler: WorldSampler,
  mat: THREE.Material
): THREE.Mesh | null {
  let maxSegs = 0;
  for (const pl of polylines) maxSegs += Math.max(0, pl.pts.length - 1);
  if (maxSegs === 0) return null;

  const pos = new Float32Array(maxSegs * 4 * 3);
  const nrm = new Float32Array(maxSegs * 4 * 3);
  const uv = new Float32Array(maxSegs * 4 * 2);
  const idx = new Uint32Array(maxSegs * 6);

  let vCur = 0;
  let iCur = 0;
  const wl = sampler.meta.waterLevel;

  for (const pl of polylines) {
    const pts = pl.pts;
    const hw = pl.halfW;
    const yOff = pl.yOff;
    let cumD = 0;

    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, z1] = pts[i];
      const [x2, z2] = pts[i + 1];
      const dx = x2 - x1;
      const dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      if (len < 0.5) continue;

      const rx = (-dz / len) * hw;
      const rz = (dx / len) * hw;
      const y1 = Math.max(wl + 0.58, sampler.sampleTerrain(x1, z1)) + yOff;
      const y2 = Math.max(wl + 0.58, sampler.sampleTerrain(x2, z2)) + yOff;

      const b = vCur;
      const p = vCur * 3;
      const u = vCur * 2;
      // 4 vertices: aL, bL, bR, aR (CCW from +Y so FrontSide faces UP)
      pos[p] = x1 - rx; pos[p + 1] = y1; pos[p + 2] = z1 - rz;
      pos[p + 3] = x2 - rx; pos[p + 4] = y2; pos[p + 5] = z2 - rz;
      pos[p + 6] = x2 + rx; pos[p + 7] = y2; pos[p + 8] = z2 + rz;
      pos[p + 9] = x1 + rx; pos[p + 10] = y1; pos[p + 11] = z1 + rz;

      nrm[p] = 0; nrm[p + 1] = 1; nrm[p + 2] = 0;
      nrm[p + 3] = 0; nrm[p + 4] = 1; nrm[p + 5] = 0;
      nrm[p + 6] = 0; nrm[p + 7] = 1; nrm[p + 8] = 0;
      nrm[p + 9] = 0; nrm[p + 10] = 1; nrm[p + 11] = 0;

      uv[u] = -1; uv[u + 1] = cumD;
      uv[u + 2] = -1; uv[u + 3] = cumD + len;
      uv[u + 4] = 1; uv[u + 5] = cumD + len;
      uv[u + 6] = 1; uv[u + 7] = cumD;

      idx[iCur++] = b; idx[iCur++] = b + 2; idx[iCur++] = b + 1;
      idx[iCur++] = b; idx[iCur++] = b + 3; idx[iCur++] = b + 2;
      vCur += 4;
      cumD += len;
    }
  }

  if (vCur === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(pos.slice(0, vCur * 3), 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(nrm.slice(0, vCur * 3), 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uv.slice(0, vCur * 2), 2));
  geom.setIndex(new THREE.BufferAttribute(idx.slice(0, iCur), 1));
  geom.computeBoundingSphere();

  const mesh = new THREE.Mesh(geom, mat);
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  return mesh;
}

function createVehicleLightsGeometry(): THREE.BufferGeometry {
  // Single geometry combining front white headlights (-Z) & rear ruby-red taillights (+Z)
  const boxes: { cx: number; cy: number; cz: number; sx: number; sy: number; sz: number; r: number; g: number; b: number }[] = [
    // Headlights (warm-white HDR > 1.0 for night bloom!)
    { cx: -0.34, cy: 0.42, cz: -0.52, sx: 0.22, sy: 0.14, sz: 0.08, r: 1.0, g: 0.96, b: 0.85 },
    { cx: 0.34, cy: 0.42, cz: -0.52, sx: 0.22, sy: 0.14, sz: 0.08, r: 1.0, g: 0.96, b: 0.85 },
    // Taillights (vivid ruby-red)
    { cx: -0.34, cy: 0.44, cz: 0.52, sx: 0.24, sy: 0.14, sz: 0.08, r: 1.0, g: 0.14, b: 0.20 },
    { cx: 0.34, cy: 0.44, cz: 0.52, sx: 0.24, sy: 0.14, sz: 0.08, r: 1.0, g: 0.14, b: 0.20 },
  ];
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  let vBase = 0;

  for (const bx of boxes) {
    const x0 = bx.cx - bx.sx * 0.5, x1 = bx.cx + bx.sx * 0.5;
    const y0 = bx.cy - bx.sy * 0.5, y1 = bx.cy + bx.sy * 0.5;
    const z0 = bx.cz - bx.sz * 0.5, z1 = bx.cz + bx.sz * 0.5;
    const corners: [number, number, number][] = [
      [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
    ];
    for (const c of corners) {
      pos.push(c[0], c[1], c[2]);
      col.push(bx.r, bx.g, bx.b);
    }
    const faces = [
      [0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0],
    ];
    for (const f of faces) {
      idx.push(vBase + f[0], vBase + f[1], vBase + f[2], vBase + f[0], vBase + f[2], vBase + f[3]);
    }
    vBase += 8;
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}

export class RoadAndCourseRenderer {
  readonly group = new THREE.Group();
  private readonly courseGroup = new THREE.Group();
  private readonly rentalMarkers: THREE.InstancedMesh | null = null;
  private readonly lampHeadMat: THREE.MeshBasicMaterial;
  private readonly roadNightUniform = { value: 0.0 };
  private readonly roadTwinUniform = { value: 0.0 };
  private readonly cycleNightUniform = { value: 0.0 };
  private readonly cycleTwinUniform = { value: 0.0 };
  private readonly chevronUniform = { value: 0.0 };

  private readonly trafficPaths: TrafficPath[] = [];
  private readonly vehicles: TrafficVehicle[] = [];
  private readonly carBodyInst: THREE.InstancedMesh | null = null;
  private readonly carLightInst: THREE.InstancedMesh | null = null;
  private readonly carLightMat: THREE.MeshBasicMaterial;
  private readonly dummy = new THREE.Object3D();

  constructor(vectors: WorldVectors, sampler: WorldSampler, lowSpec = false) {
    // 1. 3D Procedural Asphalt Main Roads (1 merged indexed mesh!)
    const roadMat = new THREE.MeshStandardMaterial({
      color: 0x383e46,
      roughness: 0.84,
      metalness: 0.08,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    const rNight = this.roadNightUniform;
    const rTwin = this.roadTwinUniform;
    roadMat.onBeforeCompile = (shader) => {
      shader.uniforms.uNight = rNight;
      shader.uniforms.uTwin = rTwin;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vRoadUv;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvRoadUv = uv;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uNight;
          uniform float uTwin;
          varying vec2 vRoadUv;
          float rHash(vec2 p) {
            return fract(sin(dot(floor(p), vec2(127.1, 311.7))) * 43758.5453);
          }
          `
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          float au = abs(vRoadUv.x);
          if (uTwin > 0.5) {
            diffuseColor.rgb = vec3(0.11, 0.17, 0.28);
            float edge = smoothstep(0.86, 0.94, au);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.22, 0.74, 0.97), edge);
          } else {
            float grain = (rHash(vec2(vRoadUv.x * 16.0, vRoadUv.y * 0.7)) - 0.5) * 0.08;
            diffuseColor.rgb = vec3(0.21, 0.23, 0.26) + vec3(grain);
            // Yellow double center median line
            float yellowCenter = step(0.015, au) * step(au, 0.068);
            // White dashed lane dividers
            float dash = step(fract(vRoadUv.y / 9.0), 0.44);
            float laneMark = step(abs(au - 0.50), 0.028) * dash;
            // White curb edge lines
            float edgeLine = step(0.90, au) * step(au, 0.96);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92, 0.72, 0.18), yellowCenter * 0.92);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92, 0.94, 0.96), max(laneMark, edgeLine) * 0.88);
          }
          `
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          if (uTwin > 0.5) {
            float edgeGlow = smoothstep(0.84, 0.94, abs(vRoadUv.x));
            totalEmissiveRadiance += vec3(0.18, 0.72, 0.98) * edgeGlow * 0.85;
          } else if (uNight > 0.05) {
            float pool = 1.0 - smoothstep(0.0, 0.34, abs(fract(vRoadUv.y / 46.0) - 0.5));
            totalEmissiveRadiance += vec3(1.0, 0.76, 0.40) * pool * uNight * 0.22;
          }
          `
        );
    };

    const roadPolys = vectors.mainRoads.map((rd) => {
      const halfW =
        rd.cls === 'motorway' || rd.cls === 'trunk'
          ? 8.8
          : rd.cls === 'primary'
            ? 6.6
            : 4.6;
      const yOff = rd.cls === 'motorway' || rd.cls === 'trunk' || rd.cls === 'primary' ? 0.26 : 0.20;
      return { pts: rd.pts, halfW, yOff };
    });
    const roadMesh = buildRibbonMesh(roadPolys, sampler, roadMat);
    if (roadMesh) {
      roadMesh.receiveShadow = true;
      this.group.add(roadMesh);
    }

    // 2. 3D Han River Terracotta-Red Cycleway Ribbons (1 merged indexed mesh!)
    const cycleMat = new THREE.MeshStandardMaterial({
      color: 0xb8483c,
      roughness: 0.78,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    const cNight = this.cycleNightUniform;
    const cTwin = this.cycleTwinUniform;
    cycleMat.onBeforeCompile = (shader) => {
      shader.uniforms.uNight = cNight;
      shader.uniforms.uTwin = cTwin;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vCycleUv;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvCycleUv = uv;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uNight;\nuniform float uTwin;\nvarying vec2 vCycleUv;')
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          float au = abs(vCycleUv.x);
          if (uTwin > 0.5) {
            diffuseColor.rgb = vec3(0.06, 0.72, 0.52);
          } else {
            diffuseColor.rgb = vec3(0.72, 0.28, 0.24);
            float whiteEdge = step(0.82, au);
            float centerDash = step(au, 0.065) * step(fract(vCycleUv.y / 4.5), 0.45);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.95, 0.96), max(whiteEdge, centerDash) * 0.9);
          }
          `
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          if (uTwin > 0.5) {
            totalEmissiveRadiance += vec3(0.08, 0.78, 0.56) * 0.45;
          } else if (uNight > 0.05) {
            totalEmissiveRadiance += vec3(0.9, 0.35, 0.30) * uNight * 0.14;
          }
          `
        );
    };
    const cyclePolys = vectors.cycleways.map((cw) => ({ pts: cw.pts, halfW: 1.35, yOff: 0.34 }));
    const cycleMesh = buildRibbonMesh(cyclePolys, sampler, cycleMat);
    if (cycleMesh) {
      cycleMesh.receiveShadow = true;
      this.group.add(cycleMesh);
    }

    // 3. Instanced 3D Streetlights along primary/trunk roads & cycleways (2 draw calls!)
    this.lampHeadMat = new THREE.MeshBasicMaterial({ color: 0xdbeafe });
    const lampSpots: { px: number; py: number; pz: number; rotY: number }[] = [];
    const maxLamps = lowSpec ? 460 : 880;
    const sampleLamps = (pts: [number, number][], offset: number, spacing: number) => {
      let acc = 0;
      for (let i = 0; i < pts.length - 1 && lampSpots.length < maxLamps; i++) {
        const [x1, z1] = pts[i], [x2, z2] = pts[i + 1];
        const dx = x2 - x1, dz = z2 - z1;
        const len = Math.hypot(dx, dz);
        if (len < 1) continue;
        acc += len;
        if (acc >= spacing) {
          acc = 0;
          const mx = (x1 + x2) * 0.5;
          const mz = (z1 + z2) * 0.5;
          const nx = -dz / len;
          const nz = dx / len;
          const lx = mx + nx * offset;
          const lz = mz + nz * offset;
          const ly = Math.max(sampler.meta.waterLevel + 0.5, sampler.sampleTerrain(lx, lz));
          lampSpots.push({ px: lx, py: ly, pz: lz, rotY: Math.atan2(nx, nz) });
        }
      }
    };
    for (const rd of vectors.mainRoads) {
      if (rd.cls === 'primary' || rd.cls === 'trunk') sampleLamps(rd.pts, 7.6, 56);
    }
    for (const cw of vectors.cycleways) {
      sampleLamps(cw.pts, 2.1, 68);
    }
    if (lampSpots.length > 0) {
      const poleGeom = new THREE.CylinderGeometry(0.11, 0.16, 6.8, 5);
      poleGeom.translate(0, 3.4, 0);
      const poleInst = new THREE.InstancedMesh(
        poleGeom,
        new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.55, metalness: 0.65 }),
        lampSpots.length
      );
      const headGeom = new THREE.BoxGeometry(0.38, 0.20, 0.95);
      headGeom.translate(0, 6.85, -0.45);
      const headInst = new THREE.InstancedMesh(headGeom, this.lampHeadMat, lampSpots.length);

      for (let i = 0; i < lampSpots.length; i++) {
        const sp = lampSpots[i];
        this.dummy.position.set(sp.px, sp.py, sp.pz);
        this.dummy.rotation.set(0, sp.rotY, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        poleInst.setMatrixAt(i, this.dummy.matrix);
        headInst.setMatrixAt(i, this.dummy.matrix);
      }
      poleInst.instanceMatrix.needsUpdate = true;
      headInst.instanceMatrix.needsUpdate = true;
      this.group.add(poleInst, headInst);
    }

    // 4. Seoul 따릉이 bicycle rental dock beacons
    if (vectors.bikeRentals.length > 0) {
      const pinGeom = new THREE.CylinderGeometry(1.1, 0.3, 6.5, 6);
      pinGeom.translate(0, 3.25, 0);
      const pinMat = new THREE.MeshBasicMaterial({ color: 0x10b981, transparent: true, opacity: 0.72 });
      this.rentalMarkers = new THREE.InstancedMesh(pinGeom, pinMat, vectors.bikeRentals.length);
      for (let i = 0; i < vectors.bikeRentals.length; i++) {
        const [x, z] = vectors.bikeRentals[i];
        const y = Math.max(sampler.meta.waterLevel + 0.6, sampler.sampleTerrain(x, z));
        this.dummy.position.set(x, y + 0.2, z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.rentalMarkers.setMatrixAt(i, this.dummy.matrix);
      }
      this.rentalMarkers.instanceMatrix.needsUpdate = true;
      this.group.add(this.rentalMarkers);
    }

    // 5. Animated Instanced Seoul City Traffic (2 draw calls: bodies + headlights/taillights!)
    const addTrafficPath = (pts3: [number, number, number][], laneOffset: number, isBridge: boolean) => {
      if (pts3.length < 2) return;
      const cum: number[] = [0];
      let totalLen = 0;
      for (let i = 1; i < pts3.length; i++) {
        totalLen += Math.hypot(pts3[i][0] - pts3[i - 1][0], pts3[i][2] - pts3[i - 1][2]);
        cum.push(totalLen);
      }
      if (totalLen >= 280) {
        this.trafficPaths.push({ pts: pts3, cum, totalLen, laneOffset, isBridge });
      }
    };

    for (const br of vectors.bridges) {
      if (br.id === 'hangang' || br.id === 'dongjak' || br.id === 'banpo' || br.id === 'wonhyo') {
        addTrafficPath(br.points, 5.2, true);
      }
    }
    const longRoads = vectors.mainRoads
      .filter((r) => (r.cls === 'trunk' || r.cls === 'primary' || r.cls === 'motorway') && r.pts.length >= 4)
      .slice(0, 36);
    for (const rd of longRoads) {
      const pts3: [number, number, number][] = rd.pts.map(([x, z]) => [
        x,
        Math.max(sampler.meta.waterLevel + 0.65, sampler.sampleTerrain(x, z)) + 0.3,
        z,
      ]);
      addTrafficPath(pts3, rd.cls === 'primary' ? 3.2 : 4.4, false);
    }

    this.carLightMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    const vehCount = this.trafficPaths.length > 0 ? (lowSpec ? 160 : 300) : 0;
    if (vehCount > 0) {
      const bodyGeom = new THREE.BoxGeometry(1, 1, 1);
      bodyGeom.translate(0, 0.5, 0);
      const bodyMat = new THREE.MeshStandardMaterial({ roughness: 0.36, metalness: 0.42 });
      this.carBodyInst = new THREE.InstancedMesh(bodyGeom, bodyMat, vehCount);
      this.carLightInst = new THREE.InstancedMesh(createVehicleLightsGeometry(), this.carLightMat, vehCount);

      const sedanCols = [0xf8fafc, 0xe2e8f0, 0x334155, 0x1e293b, 0x64748b, 0x0f172a, 0x475569];
      const taxiCols = [0xf97316, 0xfacc15, 0xdbeafe];
      const col = new THREE.Color();

      let rng = 918273;
      const rand = () => {
        rng = (rng * 1664525 + 1013904223) >>> 0;
        return rng / 4294967295;
      };

      for (let i = 0; i < vehCount; i++) {
        // Put extra vehicles on Han River bridges so bridges always feel alive!
        const pIdx = i < 48 ? i % Math.min(4, this.trafficPaths.length) : Math.floor(rand() * this.trafficPaths.length);
        const path = this.trafficPaths[pIdx];
        const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;
        const r = rand();
        let sx = 1.85, sy = 1.48, sz = 4.4, hex = sedanCols[Math.floor(rand() * sedanCols.length)];
        let spd = 11.5 + rand() * 8.5;

        if (r < 0.16) {
          // Seoul Blue Trunk Bus or Green Feeder Bus!
          sx = 2.45; sy = 2.85; sz = 9.8;
          hex = rand() < 0.65 ? 0x2563eb : 0x16a34a;
          spd = 9.2 + rand() * 4.0;
        } else if (r < 0.38) {
          // Seoul Orange / Yellow / Silver Taxi
          hex = taxiCols[Math.floor(rand() * taxiCols.length)];
          spd = 13.0 + rand() * 7.5;
        }
        col.setHex(hex);
        this.carBodyInst.setColorAt(i, col);
        this.vehicles.push({
          pathIdx: pIdx,
          dist: rand() * path.totalLen,
          speed: spd,
          dir,
          sx,
          sy,
          sz,
        });
      }
      if (this.carBodyInst.instanceColor) this.carBodyInst.instanceColor.needsUpdate = true;
      this.carBodyInst.frustumCulled = false;
      this.carLightInst.frustumCulled = false;
      this.group.add(this.carBodyInst, this.carLightInst);
      this.updateTrafficTransforms();
    }

    this.group.add(this.courseGroup);
  }

  private updateTrafficTransforms() {
    if (!this.carBodyInst || !this.carLightInst) return;
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      const path = this.trafficPaths[v.pathIdx];
      const cum = path.cum;
      const pts = path.pts;

      // Binary search segment
      let lo = 0, hi = cum.length - 2;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid + 1] < v.dist) lo = mid + 1;
        else hi = mid;
      }
      const a = pts[lo];
      const b = pts[lo + 1];
      const segLen = Math.max(0.01, cum[lo + 1] - cum[lo]);
      const t = (v.dist - cum[lo]) / segLen;

      const dx = b[0] - a[0];
      const dz = b[2] - a[2];
      const fLen = Math.hypot(dx, dz) || 1;
      const fx = (dx / fLen) * v.dir;
      const fz = (dz / fLen) * v.dir;
      // Right-hand side traffic lane offset (+right of travel direction)
      const rx = -fz;
      const rz = fx;
      const wx = a[0] + dx * t + rx * path.laneOffset;
      const wy = a[1] + (b[1] - a[1]) * t + 0.08;
      const wz = a[2] + dz * t + rz * path.laneOffset;

      // Yaw facing -Z forward
      const yaw = Math.atan2(-fx, -fz);
      this.dummy.position.set(wx, wy, wz);
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.set(v.sx, v.sy, v.sz);
      this.dummy.updateMatrix();
      this.carBodyInst.setMatrixAt(i, this.dummy.matrix);
      this.carLightInst.setMatrixAt(i, this.dummy.matrix);
    }
    this.carBodyInst.instanceMatrix.needsUpdate = true;
    this.carLightInst.instanceMatrix.needsUpdate = true;
  }

  setCourse(course: CourseDef | null) {
    while (this.courseGroup.children.length > 0) {
      const c = this.courseGroup.children.pop() as THREE.Mesh;
      c.geometry?.dispose();
    }
    if (!course || course.points.length < 2) return;

    // Flat sleek road-hugging holographic chevron ribbon (replaces clunky thick tube!)
    const hw = course.mode === 'flight' ? 3.2 : 1.35;
    const yLift = course.mode === 'flight' ? 0 : 0.46;
    const pts = course.points;
    const nSeg = pts.length - 1;
    const pos = new Float32Array(nSeg * 4 * 3);
    const uv = new Float32Array(nSeg * 4 * 2);
    const idx = new Uint32Array(nSeg * 6);
    let vCur = 0, iCur = 0, cumD = 0;

    for (let i = 0; i < nSeg; i++) {
      const a = pts[i], b = pts[i + 1];
      const dx = b[0] - a[0], dz = b[2] - a[2];
      const len = Math.hypot(dx, dz);
      if (len < 0.2) continue;
      const rx = (-dz / len) * hw;
      const rz = (dx / len) * hw;
      const base = vCur;
      const p = vCur * 3, u = vCur * 2;
      pos[p] = a[0] - rx; pos[p + 1] = a[1] + yLift; pos[p + 2] = a[2] - rz;
      pos[p + 3] = b[0] - rx; pos[p + 4] = b[1] + yLift; pos[p + 5] = b[2] - rz;
      pos[p + 6] = b[0] + rx; pos[p + 7] = b[1] + yLift; pos[p + 8] = b[2] + rz;
      pos[p + 9] = a[0] + rx; pos[p + 10] = a[1] + yLift; pos[p + 11] = a[2] + rz;
      uv[u] = -1; uv[u + 1] = cumD;
      uv[u + 2] = -1; uv[u + 3] = cumD + len;
      uv[u + 4] = 1; uv[u + 5] = cumD + len;
      uv[u + 6] = 1; uv[u + 7] = cumD;
      idx[iCur++] = base; idx[iCur++] = base + 2; idx[iCur++] = base + 1;
      idx[iCur++] = base; idx[iCur++] = base + 3; idx[iCur++] = base + 2;
      vCur += 4;
      cumD += len;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos.slice(0, vCur * 3), 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uv.slice(0, vCur * 2), 2));
    geom.setIndex(new THREE.BufferAttribute(idx.slice(0, iCur), 1));

    const col = new THREE.Color(course.color || '#00d2ff');
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: this.chevronUniform,
        uColor: { value: col },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uColor;
        varying vec2 vUv;
        void main() {
          float au = abs(vUv.x);
          float edgeFade = smoothstep(1.0, 0.55, au);
          float chev = fract((vUv.y - au * 3.8) / 14.0 - uTime * 1.15);
          float arrow = smoothstep(0.0, 0.18, chev) * smoothstep(0.52, 0.24, chev);
          float core = smoothstep(0.85, 0.1, au) * 0.20;
          float alpha = (core + arrow * 0.52) * edgeFade;
          gl_FragColor = vec4(uColor * (1.0 + arrow * 0.65), alpha);
        }
      `,
    });
    this.courseGroup.add(new THREE.Mesh(geom, mat));

    // Gate rings along flight tour or sleek small bike milestones
    const ringGeom = new THREE.TorusGeometry(course.mode === 'flight' ? 22 : 4.2, course.mode === 'flight' ? 1.2 : 0.24, 8, 28);
    const ringMat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: course.mode === 'flight' ? 0.62 : 0.38 });
    const curve = new THREE.CatmullRomCurve3(pts.map(([x, y, z]) => new THREE.Vector3(x, y + yLift, z)));
    const nGates = course.mode === 'flight' ? 10 : 5;
    for (let i = 0; i <= nGates; i++) {
      const t = i / nGates;
      const p = curve.getPointAt(t);
      const tan = curve.getTangentAt(t);
      const ring = new THREE.Mesh(ringGeom, ringMat);
      ring.position.copy(p);
      ring.position.y += course.mode === 'flight' ? 0 : 3.2;
      ring.lookAt(ring.position.clone().add(tan));
      this.courseGroup.add(ring);
    }
  }

  applyTheme(theme: ThemeId) {
    if (theme === 'twin') {
      this.roadNightUniform.value = 0.0;
      this.roadTwinUniform.value = 1.0;
      this.cycleNightUniform.value = 0.0;
      this.cycleTwinUniform.value = 1.0;
      this.lampHeadMat.color.setHex(0x38bdf8);
      this.carLightMat.visible = true;
    } else if (theme === 'night') {
      this.roadNightUniform.value = 1.0;
      this.roadTwinUniform.value = 0.0;
      this.cycleNightUniform.value = 1.0;
      this.cycleTwinUniform.value = 0.0;
      this.lampHeadMat.color.setRGB(1.5, 1.28, 0.85);
      this.carLightMat.visible = true;
    } else if (theme === 'sunset') {
      this.roadNightUniform.value = 0.55;
      this.roadTwinUniform.value = 0.0;
      this.cycleNightUniform.value = 0.4;
      this.cycleTwinUniform.value = 0.0;
      this.lampHeadMat.color.setRGB(1.3, 1.08, 0.72);
      this.carLightMat.visible = true;
    } else {
      this.roadNightUniform.value = 0.0;
      this.roadTwinUniform.value = 0.0;
      this.cycleNightUniform.value = 0.0;
      this.cycleTwinUniform.value = 0.0;
      this.lampHeadMat.color.setHex(0xdbeafe);
      this.carLightMat.visible = false;
    }
  }

  update(dt: number, elapsedSec: number) {
    this.chevronUniform.value = elapsedSec;
    if (this.vehicles.length > 0) {
      for (let i = 0; i < this.vehicles.length; i++) {
        const v = this.vehicles[i];
        const path = this.trafficPaths[v.pathIdx];
        v.dist += v.speed * v.dir * dt;
        if (v.dist > path.totalLen) v.dist -= path.totalLen;
        else if (v.dist < 0) v.dist += path.totalLen;
      }
      this.updateTrafficTransforms();
    }
  }
}
