import * as THREE from 'three';
import { BridgeDef, latLonToWorld, ThemeId, WorldMeta, WorldVectors } from './constants';
import { WorldSampler } from './WorldSampler';

interface AnimatedTrain {
  mesh: THREE.Group;
  curve: THREE.CatmullRomCurve3;
  progress: number;
  speed: number; // fraction per sec
  offsetSide: number;
  yOffset: number;
}

interface AnimatedFerry {
  mesh: THREE.Group;
  curve: THREE.CatmullRomCurve3;
  progress: number;
  speed: number;
  dir: 1 | -1;
}

export class BridgesAndLandmarks {
  readonly group = new THREE.Group();
  private readonly trains: AnimatedTrain[] = [];
  private readonly ferries: AnimatedFerry[] = [];
  private readonly archAccentMats: THREE.MeshStandardMaterial[] = [];
  private readonly beaconLights: THREE.MeshBasicMaterial[] = [];
  private readonly aviationBeacons: THREE.MeshBasicMaterial[] = [];
  private readonly fountainGroup = new THREE.Group();
  private fountainParticles: THREE.Points | null = null;
  private fountainVel: Float32Array | null = null;
  private fountainBase: Float32Array | null = null;
  private nTowerBeacon: THREE.PointLight | null = null;
  private lampMat: THREE.MeshBasicMaterial;
  private readonly banpoCurve: THREE.CatmullRomCurve3 | null = null;
  private readonly pierTransforms: { x: number; y: number; z: number; rotY: number; sx: number; sy: number; sz: number }[] = [];
  private readonly lampPositions: THREE.Vector3[] = [];

  constructor(meta: WorldMeta, vectors: WorldVectors, sampler: WorldSampler) {
    this.lampMat = new THREE.MeshBasicMaterial({ color: 0xffe8a3 });

    // 1. Build all Han River bridges with authentic decks, piers, arches, ramps & lights
    let banpoPts: THREE.Vector3[] = [];
    for (const br of vectors.bridges) {
      this.buildBridge(br, meta.waterLevel);
      if (br.id === 'banpo') {
        banpoPts = br.points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
      }
      if (br.id === 'dongjak') {
        this.spawnTrain(br, 0.018, 0.0, 0.9, 0x0ea5e9, 4); // Line 4 light-blue train!
        this.spawnTrain(br, -0.016, 4.2, 0.9, 0x0ea5e9, 4);
      }
      if (br.id === 'hangang_rail') {
        this.spawnTrain(br, 0.025, -4.5, 0.85, 0x3b82f6, 5); // KTX-Sancheon
        this.spawnTrain(br, -0.019, 3.8, 0.85, 0x1e40af, 6); // Line 1
      }
    }

    // Batch ALL bridge piers and streetlamps into 2 InstancedMeshes (cuts ~320 draw calls -> 2!)
    const dummy = new THREE.Object3D();
    if (this.pierTransforms.length > 0) {
      const pierMat = new THREE.MeshStandardMaterial({ color: 0x8b95a1, roughness: 0.88 });
      const pierInst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), pierMat, this.pierTransforms.length);
      for (let i = 0; i < this.pierTransforms.length; i++) {
        const pt = this.pierTransforms[i];
        dummy.position.set(pt.x, pt.y, pt.z);
        dummy.rotation.set(0, pt.rotY, 0);
        dummy.scale.set(pt.sx, pt.sy, pt.sz);
        dummy.updateMatrix();
        pierInst.setMatrixAt(i, dummy.matrix);
      }
      pierInst.instanceMatrix.needsUpdate = true;
      pierInst.castShadow = false;
      pierInst.receiveShadow = false;
      this.group.add(pierInst);
    }
    if (this.lampPositions.length > 0) {
      const lampInst = new THREE.InstancedMesh(new THREE.SphereGeometry(0.65, 6, 6), this.lampMat, this.lampPositions.length);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      for (let i = 0; i < this.lampPositions.length; i++) {
        dummy.position.copy(this.lampPositions[i]);
        dummy.updateMatrix();
        lampInst.setMatrixAt(i, dummy.matrix);
      }
      lampInst.instanceMatrix.needsUpdate = true;
      this.group.add(lampInst);
    }

    if (banpoPts.length >= 2) {
      this.banpoCurve = new THREE.CatmullRomCurve3(banpoPts);
      this.buildBanpoRainbowFountain(this.banpoCurve, meta.waterLevel);
      this.group.add(this.fountainGroup);
      this.fountainGroup.visible = false;
    }

    // 2. Iconic Dongjak · Yeouido · Yongsan Landmarks (real OSM footprints render bodies; add non-overlapping signature roofs, domes, gates & beacons!)
    this.buildNSeoulTower(meta, sampler);
    this.buildNodeulseomComplex(meta, sampler);
    this.buildNationalMuseum(meta, sampler);
    this.buildSeoulNationalCemetery(meta, sampler);
    this.buildNoryangjinFishMarket(meta, sampler);
    this.buildWarMemorial(meta, sampler);
    this.buildNationalAssemblyDome(meta, sampler);
    this.buildTheHyundaiSeoulRoof(meta, sampler);
    this.buildParc1RedColumns();
    this.buildRaemianTwinParkDetails(meta, sampler);
    this.buildLandmarkBeacons(meta, sampler);

    // 3. Animated Han River Cruise Ferries (한강 유람선 — 4 vessels spanning Yeouido ↔ Banpo!)
    this.spawnRiverFerries(meta);
  }

  private buildBridge(br: BridgeDef, waterLevel: number) {
    const pts = br.points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
    if (pts.length < 2) return;

    const isRamp = br.style === 'ramp';
    const isJamsu = br.style === 'jamsu';
    const isRail = br.style === 'rail_truss';
    const hw = br.halfWidth;
    const thickness = isRamp ? 0.9 : isJamsu ? 1.4 : isRail ? 1.8 : 2.3;

    // Deck ribbon geometry (top surface, bottom, side girders)
    const pos: number[] = [];
    const norm: number[] = [];
    const colors: number[] = [];
    const colTop = new THREE.Color(
      isRamp ? 0xb45348 : isJamsu ? 0x6c7c93 : isRail ? 0x526071 : 0x525d6d
    );
    const colBike = new THREE.Color(0xc24c41); // Seoul Han River red-terracotta bike path!
    const colLane = new THREE.Color(0xe2e8f0);
    const colMedian = new THREE.Color(0x94a3b8);
    const colSide = new THREE.Color(
      br.style === 'arch_hangang'
        ? 0xdce4ec
        : br.style === 'arch_dongjak'
          ? 0x5f8f99
          : br.style === 'arch_seogang'
            ? 0xb91c1c
            : br.style === 'rail_truss'
              ? 0x6c7a89
              : 0x9aa4b2
    );

    const pushQuad = (
      a: THREE.Vector3,
      b: THREE.Vector3,
      c: THREE.Vector3,
      d: THREE.Vector3,
      n: THREE.Vector3,
      col: THREE.Color
    ) => {
      pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      pos.push(a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z);
      for (let k = 0; k < 6; k++) {
        norm.push(n.x, n.y, n.z);
        colors.push(col.r, col.g, col.b);
      }
    };

    const up = new THREE.Vector3(0, 1, 0);
    const down = new THREE.Vector3(0, -1, 0);

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const dir = b.clone().sub(a);
      const flatDir = new THREE.Vector3(dir.x, 0, dir.z).normalize();
      const right = new THREE.Vector3(-flatDir.z, 0, flatDir.x);

      const aL = a.clone().addScaledVector(right, -hw);
      const aR = a.clone().addScaledVector(right, hw);
      const bL = b.clone().addScaledVector(right, -hw);
      const bR = b.clone().addScaledVector(right, hw);

      // Top deck (slightly above sampled y? No: exact y so bike tires touch perfectly!)
      pushQuad(aL, bL, bR, aR, up, colTop);

      // Terracotta bike lane stripes along outer edges of Hangang, Dongjak, Jamsu & Mapo bridges!
      if (br.style === 'arch_hangang' || br.style === 'arch_dongjak' || isJamsu || br.id === 'mapo') {
        const bw = Math.min(3.2, hw * 0.2);
        const yB = 0.06;
        // Left bike strip
        const al1 = aL.clone().add(new THREE.Vector3(0, yB, 0));
        const al2 = aL.clone().addScaledVector(right, bw).add(new THREE.Vector3(0, yB, 0));
        const bl1 = bL.clone().add(new THREE.Vector3(0, yB, 0));
        const bl2 = bL.clone().addScaledVector(right, bw).add(new THREE.Vector3(0, yB, 0));
        pushQuad(al1, bl1, bl2, al2, up, colBike);
        // Right bike strip
        const ar1 = aR.clone().addScaledVector(right, -bw).add(new THREE.Vector3(0, yB, 0));
        const ar2 = aR.clone().add(new THREE.Vector3(0, yB, 0));
        const br1 = bR.clone().addScaledVector(right, -bw).add(new THREE.Vector3(0, yB, 0));
        const br2 = bR.clone().add(new THREE.Vector3(0, yB, 0));
        pushQuad(ar1, br1, br2, ar2, up, colBike);
      }

      // Road bridge concrete center median & crisp dashed white lane dividers (0 extra draw calls!)
      if (!isRail && !isRamp && hw >= 8.5) {
        const yM = 0.07;
        const mW = 0.42;
        const amL = a.clone().addScaledVector(right, -mW).add(new THREE.Vector3(0, yM, 0));
        const amR = a.clone().addScaledVector(right, mW).add(new THREE.Vector3(0, yM, 0));
        const bmL = b.clone().addScaledVector(right, -mW).add(new THREE.Vector3(0, yM, 0));
        const bmR = b.clone().addScaledVector(right, mW).add(new THREE.Vector3(0, yM, 0));
        pushQuad(amL, bmL, bmR, amR, up, colMedian);
        if (i % 2 === 0) {
          for (const side of [-1, 1]) {
            const off = side * (hw * 0.48);
            const al = a.clone().addScaledVector(right, off - 0.14).add(new THREE.Vector3(0, yM, 0));
            const ar = a.clone().addScaledVector(right, off + 0.14).add(new THREE.Vector3(0, yM, 0));
            const bl = b.clone().addScaledVector(right, off - 0.14).add(new THREE.Vector3(0, yM, 0));
            const br2 = b.clone().addScaledVector(right, off + 0.14).add(new THREE.Vector3(0, yM, 0));
            pushQuad(al, bl, br2, ar, up, colLane);
          }
        }
      }

      // Bottom soffit
      const aLb = aL.clone().add(new THREE.Vector3(0, -thickness, 0));
      const aRb = aR.clone().add(new THREE.Vector3(0, -thickness, 0));
      const bLb = bL.clone().add(new THREE.Vector3(0, -thickness, 0));
      const bRb = bR.clone().add(new THREE.Vector3(0, -thickness, 0));
      pushQuad(aLb, aRb, bRb, bLb, down, colSide);

      // Left & Right girder walls
      pushQuad(aLb, bLb, bL, aL, right.clone().negate(), colSide);
      pushQuad(aR, bR, bRb, aRb, right, colSide);

      // Guardrails
      if (!isRail) {
        const rh = 1.15;
        const aLTop = aL.clone().add(new THREE.Vector3(0, rh, 0));
        const bLTop = bL.clone().add(new THREE.Vector3(0, rh, 0));
        const aRTop = aR.clone().add(new THREE.Vector3(0, rh, 0));
        const bRTop = bR.clone().add(new THREE.Vector3(0, rh, 0));
        pushQuad(aL, bL, bLTop, aLTop, right, colSide);
        pushQuad(aRTop, bRTop, bR, aR, right.clone().negate(), colSide);
      }
    }

    const deckGeom = new THREE.BufferGeometry();
    deckGeom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    deckGeom.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    deckGeom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    deckGeom.computeBoundingSphere();

    const deckMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.22,
      side: THREE.DoubleSide,
    });
    const deckMesh = new THREE.Mesh(deckGeom, deckMat);
    deckMesh.castShadow = false;
    deckMesh.receiveShadow = false;
    this.group.add(deckMesh);

    // Bridge Piers & Streetlamps (collected for InstancedMesh batching!)
    const curve = new THREE.CatmullRomCurve3(pts);
    const totalLen = curve.getLength();
    const pierSpacing = isRamp ? 70 : isJamsu ? 48 : 88;
    const pierCount = Math.max(2, Math.floor(totalLen / pierSpacing));

    for (let i = 1; i < pierCount; i++) {
      const t = i / pierCount;
      const p = curve.getPointAt(t);
      const tan = curve.getTangentAt(t);
      const ang = Math.atan2(tan.x, tan.z);
      const h = p.y - thickness - (waterLevel - 2.5);
      if (h < 1.5) continue;
      if (br.id === 'hangang' && t > 0.44 && t < 0.56) continue;

      this.pierTransforms.push({
        x: p.x,
        y: p.y - thickness - h * 0.5,
        z: p.z,
        rotY: ang,
        sx: hw * (isRamp ? 0.55 : 1.45),
        sy: h,
        sz: isJamsu ? 2.4 : 4.2,
      });
    }

    // Streetlight globes along major road/bike bridges
    if (!isRail && !isRamp) {
      const lampCount = Math.floor(totalLen / 55);
      for (let i = 1; i < lampCount; i++) {
        const t = i / lampCount;
        const p = curve.getPointAt(t);
        const tan = curve.getTangentAt(t).normalize();
        const right = new THREE.Vector3(-tan.z, 0, tan.x);
        for (const side of [-1, 1]) {
          this.lampPositions.push(
            p.clone().addScaledVector(right, side * (hw - 0.8)).add(new THREE.Vector3(0, 6.2, 0))
          );
        }
      }
    }

    // Signature Arches for Hangang Bridge (4 iconic twin steel arches flanking Nodeulseom!)
    if (br.style === 'arch_hangang') {
      const archMat = new THREE.MeshStandardMaterial({
        color: 0xe6eff7,
        roughness: 0.35,
        metalness: 0.55,
        emissive: new THREE.Color(0x000000),
      });
      this.archAccentMats.push(archMat);
      const spans: [number, number][] = [
        [0.16, 0.42], // South arch section
        [0.58, 0.84], // North arch section
      ];
      for (const [t0, t1] of spans) {
        const mid = (t0 + t1) * 0.5;
        for (const sub of [
          [t0, mid],
          [mid, t1],
        ]) {
          this.addSteelArch(curve, sub[0], sub[1], hw - 0.9, 25, archMat, 1.35);
          this.addSteelArch(curve, sub[0], sub[1], -(hw - 0.9), 25, archMat, 1.35);
        }
      }
    }

    // Signature Arches + Gureum/Noeul Cafe Observatory Towers for Dongjak Bridge!
    if (br.style === 'arch_dongjak') {
      const archMat = new THREE.MeshStandardMaterial({
        color: 0x4ca6a8,
        roughness: 0.38,
        metalness: 0.52,
        emissive: new THREE.Color(0x000000),
      });
      this.archAccentMats.push(archMat);
      const nSpans = 6;
      for (let s = 0; s < nSpans; s++) {
        const t0 = 0.14 + (0.72 * s) / nSpans;
        const t1 = 0.14 + (0.72 * (s + 1)) / nSpans;
        this.addSteelArch(curve, t0, t1, hw - 1.2, 18, archMat, 1.15);
        this.addSteelArch(curve, t0, t1, -(hw - 1.2), 18, archMat, 1.15);
      }

      // Gureum Cafe (East) & Noeul Cafe (West) tilted observation towers at south end
      const pCafe = curve.getPointAt(0.24);
      const tan = curve.getTangentAt(0.24).normalize();
      const right = new THREE.Vector3(-tan.z, 0, tan.x);
      const cafeMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.3, metalness: 0.4 });
      const glassMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        roughness: 0.15,
        metalness: 0.7,
        emissive: new THREE.Color(0x0e3a5c),
        emissiveIntensity: 0.35,
      });
      for (const side of [-1, 1]) {
        const tower = new THREE.Group();
        const cyl = new THREE.Mesh(new THREE.CylinderGeometry(8.2, 6.2, 26, 18), cafeMat);
        cyl.position.y = 13;
        const crown = new THREE.Mesh(new THREE.CylinderGeometry(9.0, 8.6, 5.5, 18), glassMat);
        crown.position.y = 22.5;
        tower.add(cyl, crown);
        tower.position.copy(pCafe).addScaledVector(right, side * (hw + 6.5));
        tower.position.y -= 1.0;
        this.group.add(tower);
      }
    }

    // Signature Crimson-Red Tied Steel Arches for Seogang Bridge (서강대교 붉은 아치!)
    if (br.style === 'arch_seogang') {
      const redArchMat = new THREE.MeshStandardMaterial({
        color: 0xdc2626,
        roughness: 0.34,
        metalness: 0.48,
        emissive: new THREE.Color(0x000000),
      });
      this.archAccentMats.push(redArchMat);
      this.addSteelArch(curve, 0.28, 0.72, hw - 1.0, 38, redArchMat, 1.55);
      this.addSteelArch(curve, 0.28, 0.72, -(hw - 1.0), 38, redArchMat, 1.55);
      // Secondary flanking low crimson ribs
      this.addSteelArch(curve, 0.14, 0.28, hw - 1.0, 14, redArchMat, 1.05);
      this.addSteelArch(curve, 0.14, 0.28, -(hw - 1.0), 14, redArchMat, 1.05);
      this.addSteelArch(curve, 0.72, 0.86, hw - 1.0, 14, redArchMat, 1.05);
      this.addSteelArch(curve, 0.72, 0.86, -(hw - 1.0), 14, redArchMat, 1.05);
    }

    // Hangang Rail Bridge continuous steel trusses
    if (br.style === 'rail_truss') {
      const trussMat = new THREE.MeshStandardMaterial({
        color: 0x5c6f82,
        roughness: 0.55,
        metalness: 0.65,
      });
      for (let s = 0; s < 5; s++) {
        const t0 = 0.08 + (0.84 * s) / 5;
        const t1 = 0.08 + (0.84 * (s + 1)) / 5;
        this.addSteelArch(curve, t0, t1, hw - 0.5, 16, trussMat, 1.0);
        this.addSteelArch(curve, t0, t1, -(hw - 0.5), 16, trussMat, 1.0);
        this.addSteelArch(curve, t0, t1, 0, 16, trussMat, 0.85);
      }
    }
  }

  private addSteelArch(
    curve: THREE.CatmullRomCurve3,
    t0: number,
    t1: number,
    sideOffset: number,
    archHeight: number,
    mat: THREE.Material,
    tubeRadius: number
  ) {
    const segs = 14;
    const archPts: THREE.Vector3[] = [];
    const basePts: THREE.Vector3[] = [];
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const t = t0 + (t1 - t0) * u;
      const p = curve.getPointAt(t);
      const tan = curve.getTangentAt(t).normalize();
      const right = new THREE.Vector3(-tan.z, 0, tan.x);
      const base = p.clone().addScaledVector(right, sideOffset);
      basePts.push(base);
      const h = Math.sin(u * Math.PI) * archHeight;
      archPts.push(base.clone().add(new THREE.Vector3(0, h, 0)));
    }
    const archCurve = new THREE.CatmullRomCurve3(archPts);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(archCurve, 18, tubeRadius, 8, false), mat);
    this.group.add(tube);

    // Vertical hanger cables (+ overhead lateral cross-tie struts when paired twin arch)
    const cableMat = new THREE.LineBasicMaterial({ color: 0x9fb3c8, transparent: true, opacity: 0.72 });
    const lPts: THREE.Vector3[] = [];
    for (let i = 1; i < segs; i += 2) {
      lPts.push(basePts[i], archPts[i]);
    }
    const lg = new THREE.BufferGeometry().setFromPoints(lPts);
    this.group.add(new THREE.LineSegments(lg, cableMat));

    if (sideOffset > 10 && archHeight >= 18) {
      const tiePts: THREE.Vector3[] = [];
      for (let i = 3; i < segs - 2; i += 2) {
        const u = i / segs;
        const t = t0 + (t1 - t0) * u;
        const p = curve.getPointAt(t);
        const tan = curve.getTangentAt(t).normalize();
        const right = new THREE.Vector3(-tan.z, 0, tan.x);
        const h = Math.sin(u * Math.PI) * archHeight;
        tiePts.push(
          p.clone().addScaledVector(right, sideOffset).add(new THREE.Vector3(0, h, 0)),
          p.clone().addScaledVector(right, -sideOffset).add(new THREE.Vector3(0, h, 0))
        );
      }
      if (tiePts.length > 0) {
        this.group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(tiePts), cableMat));
      }
    }
  }

  private spawnTrain(
    br: BridgeDef,
    speed: number,
    offsetSide: number,
    yOffset: number,
    colorHex: number,
    cars: number
  ) {
    const pts = br.points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
    const curve = new THREE.CatmullRomCurve3(pts);
    const grp = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.35, metalness: 0.4 });
    const stripeMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
    const winMat = new THREE.MeshBasicMaterial({ color: 0xffe49e });
    for (let i = 0; i < cars; i++) {
      const car = new THREE.Mesh(new THREE.BoxGeometry(2.8, 3.2, 16.5), bodyMat);
      car.position.set(0, 1.6, (i - (cars - 1) * 0.5) * 17.5);
      const win = new THREE.Mesh(new THREE.BoxGeometry(2.9, 1.1, 13.5), winMat);
      win.position.y = 0.45;
      car.add(win);
      const top = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.3, 16.4), stripeMat);
      top.position.y = 1.5;
      car.add(top);
      grp.add(car);
    }
    this.group.add(grp);
    this.trains.push({
      mesh: grp,
      curve,
      progress: Math.random(),
      speed,
      offsetSide,
      yOffset,
    });
  }

  private buildBanpoRainbowFountain(curve: THREE.CatmullRomCurve3, waterLevel: number) {
    const count = 420;
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const base = new Float32Array(count * 3);
    const vel = new Float32Array(count * 3);
    const rainbow = [0xf43f5e, 0xf59e0b, 0xfacc15, 0x10b981, 0x38bdf8, 0xa855f7];
    const tmpCol = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const t = 0.16 + (0.68 * i) / count;
      const side = i % 2 === 0 ? 1 : -1;
      const p = curve.getPointAt(t);
      const tan = curve.getTangentAt(t).normalize();
      const right = new THREE.Vector3(-tan.z, 0, tan.x);
      const bx = p.x + right.x * 13.6 * side;
      const by = p.y - 0.5;
      const bz = p.z + right.z * 13.6 * side;
      base[i * 3] = bx;
      base[i * 3 + 1] = by;
      base[i * 3 + 2] = bz;
      vel[i * 3] = right.x * side * (16 + Math.random() * 8);
      vel[i * 3 + 1] = 2 + Math.random() * 2;
      vel[i * 3 + 2] = right.z * side * (16 + Math.random() * 8);
      pos[i * 3] = bx;
      pos[i * 3 + 1] = by;
      pos[i * 3 + 2] = bz;
      tmpCol.setHex(rainbow[Math.floor((i / 6) % rainbow.length)]);
      col[i * 3] = tmpCol.r;
      col[i * 3 + 1] = tmpCol.g;
      col[i * 3 + 2] = tmpCol.b;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.PointsMaterial({
      size: 4.5,
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this.fountainParticles = new THREE.Points(geom, mat);
    this.fountainBase = base;
    this.fountainVel = vel;
    this.fountainGroup.add(this.fountainParticles);
    void waterLevel;
  }

  // ===================== ICONIC LANDMARKS =====================
  private buildNSeoulTower(meta: WorldMeta, sampler: WorldSampler) {
    const [x, z] = latLonToWorld(meta, 37.5512, 126.9882);
    const groundY = sampler.sampleTerrain(x, z);
    const g = new THREE.Group();
    g.position.set(x, groundY - 2, z);

    const baseMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.55 });
    const deckMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.45, metalness: 0.35 });
    const podGlow = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    this.beaconLights.push(podGlow);

    // Plaza podium
    const plaza = new THREE.Mesh(new THREE.CylinderGeometry(28, 32, 12, 24), baseMat);
    plaza.position.y = 6;
    // Tall iconic cylindrical concrete shaft
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(6.2, 7.6, 132, 24), baseMat);
    shaft.position.y = 74;
    // Glowing collar ring beneath observatory
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(16, 11, 6, 28), podGlow);
    ring.position.y = 138;
    // Main Observatory saucer
    const pod = new THREE.Mesh(new THREE.CylinderGeometry(22, 18, 22, 32), deckMat);
    pod.position.y = 152;
    const winBand = new THREE.Mesh(
      new THREE.CylinderGeometry(22.4, 22.1, 6.5, 32),
      new THREE.MeshBasicMaterial({ color: 0xfef3c7 })
    );
    winBand.position.y = 151;
    // Upper tower & antenna spire (~236.7m total!)
    const upper = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 6.5, 22, 16), baseMat);
    upper.position.y = 174;
    const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 2.8, 56, 12), deckMat);
    spire.position.y = 212;
    const tip = new THREE.Mesh(new THREE.SphereGeometry(2.6, 12, 12), podGlow);
    tip.position.y = 240;

    g.add(plaza, shaft, ring, pod, winBand, upper, spire, tip);

    this.nTowerBeacon = new THREE.PointLight(0x38bdf8, 0, 550, 1.4);
    this.nTowerBeacon.position.y = 155;
    g.add(this.nTowerBeacon);
    this.group.add(g);
  }

  private buildNodeulseomComplex(meta: WorldMeta, sampler: WorldSampler) {
    const [x, z] = latLonToWorld(meta, 37.5175, 126.9560);
    const groundY = sampler.sampleTerrain(x, z);
    const g = new THREE.Group();
    g.position.set(x, groundY, z);

    // Oval green lawn terrace
    const lawn = new THREE.Mesh(
      new THREE.CylinderGeometry(64, 68, 1.2, 28),
      new THREE.MeshStandardMaterial({ color: 0x4c8c4a, roughness: 0.96 })
    );
    lawn.scale.set(1.55, 1, 0.72);
    lawn.position.set(-18, 0.3, 0);
    g.add(lawn);

    // Live House & Music Cultural Hall (warm timber + glass pavilions)
    const timber = new THREE.MeshStandardMaterial({ color: 0x9c6e46, roughness: 0.8 });
    const hall = new THREE.Mesh(new THREE.BoxGeometry(58, 13, 24), timber);
    hall.position.set(22, 6.5, -18);
    const hall2 = new THREE.Mesh(
      new THREE.BoxGeometry(36, 9, 20),
      new THREE.MeshStandardMaterial({ color: 0xdbeafe, roughness: 0.25, metalness: 0.5 })
    );
    hall2.position.set(38, 4.5, 18);
    g.add(hall, hall2);
    this.group.add(g);
  }

  private buildNationalMuseum(meta: WorldMeta, sampler: WorldSampler) {
    const [x, z] = latLonToWorld(meta, 37.5239, 126.9804);
    const y = sampler.sampleTerrain(x, z);
    const g = new THREE.Group();
    g.position.set(x, y - 0.5, z);
    const stone = new THREE.MeshStandardMaterial({ color: 0xd6cfc2, roughness: 0.72 });
    const wingW = new THREE.Mesh(new THREE.BoxGeometry(165, 24, 38), stone);
    wingW.position.set(-96, 12, 0);
    const wingE = new THREE.Mesh(new THREE.BoxGeometry(165, 24, 38), stone);
    wingE.position.set(96, 12, 0);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(360, 5, 42), stone);
    roof.position.set(0, 25, 0);
    const pond = new THREE.Mesh(
      new THREE.PlaneGeometry(240, 66),
      new THREE.MeshStandardMaterial({ color: 0x1e6091, roughness: 0.12, metalness: 0.7 })
    );
    pond.rotation.x = -Math.PI / 2;
    pond.position.set(0, 0.8, 72);
    g.add(wingW, wingE, roof, pond);
    this.group.add(g);
  }

  private buildSeoulNationalCemetery(meta: WorldMeta, sampler: WorldSampler) {
    const [x, z] = latLonToWorld(meta, 37.4998, 126.9735);
    const y = sampler.sampleTerrain(x, z);
    const g = new THREE.Group();
    g.position.set(x, y - 1, z);
    const monument = new THREE.Mesh(
      new THREE.CylinderGeometry(3.2, 6.2, 34, 8),
      new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.65 })
    );
    monument.position.y = 17;
    const roof = new THREE.Mesh(
      new THREE.ConeGeometry(8.8, 5, 8),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.6 })
    );
    roof.position.y = 35;
    g.add(monument, roof);
    this.group.add(g);
  }

  private buildNoryangjinFishMarket(meta: WorldMeta, sampler: WorldSampler) {
    const [x, z] = latLonToWorld(meta, 37.5150, 126.9403);
    const y = sampler.sampleTerrain(x, z);
    const g = new THREE.Group();
    g.position.set(x, y - 0.5, z);
    const roofMat = new THREE.MeshStandardMaterial({ color: 0xdbeafe, roughness: 0.35, metalness: 0.5 });
    for (let i = -2; i <= 2; i++) {
      const wave = new THREE.Mesh(new THREE.CylinderGeometry(18, 18, 130, 12, 1, false, 0, Math.PI), roofMat);
      wave.rotation.z = Math.PI / 2;
      wave.position.set(0, 18, i * 32);
      g.add(wave);
    }
    this.group.add(g);
  }

  private buildWarMemorial(meta: WorldMeta, sampler: WorldSampler) {
    const [x, z] = latLonToWorld(meta, 37.5366, 126.9771);
    const y = sampler.sampleTerrain(x, z);
    const g = new THREE.Group();
    g.position.set(x, y - 0.5, z);
    const stone = new THREE.MeshStandardMaterial({ color: 0xe2dcd2, roughness: 0.68 });
    const podium = new THREE.Mesh(new THREE.BoxGeometry(138, 8, 56), stone);
    podium.position.y = 4;
    const hall = new THREE.Mesh(new THREE.BoxGeometry(118, 22, 34), stone);
    hall.position.y = 19;
    const dome = new THREE.Mesh(new THREE.CylinderGeometry(16, 18, 8, 20), stone);
    dome.position.y = 33;
    g.add(podium, hall, dome);
    this.group.add(g);
  }

  private buildNationalAssemblyDome(meta: WorldMeta, _sampler: WorldSampler) {
    // 국회의사당 — iconic copper-mint dome capping the exact real OSM 64-gon drum (cx=-3874.5, cz=-1586.8, baseY=94.9, topY=112.9)
    const [x, z] = latLonToWorld(meta, 37.53190, 126.91415);
    const g = new THREE.Group();
    g.position.set(x, 111.0, z);

    const mintDomeMat = new THREE.MeshStandardMaterial({
      color: 0x43a697,
      roughness: 0.34,
      metalness: 0.28,
    });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x33756c, roughness: 0.40, metalness: 0.34 });

    // Lower collar wrapping cleanly over the top rim of the real OSM drum (no double drum!)
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(31.5, 31.8, 3.2, 36), trimMat);
    ring.position.y = 1.6;

    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(30.8, 36, 20, 0, Math.PI * 2, 0, Math.PI * 0.5),
      mintDomeMat
    );
    dome.scale.set(1, 0.72, 1);
    dome.position.y = 2.6;
    dome.castShadow = true;

    const finial = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 2.8, 7.0, 12), trimMat);
    finial.position.y = 26.2;

    g.add(ring, dome, finial);
    this.group.add(g);
  }

  private buildTheHyundaiSeoulRoof(meta: WorldMeta, sampler: WorldSampler) {
    // 더현대 서울 — signature crimson-red external suspension crane masts & central glass skylight (topY=45.3m!)
    const [x, z] = latLonToWorld(meta, 37.52605, 126.92825);
    const groundY = sampler.sampleTerrain(x, z);
    const g = new THREE.Group();
    g.position.set(x, Math.max(groundY + 28.8, 45.1), z);
    g.rotation.y = 0.66; // Match Yeouido street grid (~38 deg)

    const redSteel = new THREE.MeshStandardMaterial({ color: 0xc81e1e, roughness: 0.34, metalness: 0.50 });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xdbeafe,
      roughness: 0.14,
      metalness: 0.45,
      transparent: true,
      opacity: 0.74,
    });
    const mastX = [-54, 0, 54];
    for (const mx of mastX) {
      const mL = new THREE.Mesh(new THREE.BoxGeometry(2.8, 28, 2.8), redSteel);
      mL.position.set(mx, 14, -34);
      const mR = new THREE.Mesh(new THREE.BoxGeometry(2.8, 28, 2.8), redSteel);
      mR.position.set(mx, 14, 34);
      const beam = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.6, 70), redSteel);
      beam.position.set(mx, 27.5, 0);
      mL.castShadow = true;
      mR.castShadow = true;
      g.add(mL, mR, beam);
    }
    const longBeamW = new THREE.Mesh(new THREE.BoxGeometry(112, 2.4, 2.4), redSteel);
    longBeamW.position.set(0, 27.5, -34);
    const longBeamE = new THREE.Mesh(new THREE.BoxGeometry(112, 2.4, 2.4), redSteel);
    longBeamE.position.set(0, 27.5, 34);
    const skylight = new THREE.Mesh(new THREE.BoxGeometry(92, 1.8, 52), glassMat);
    skylight.position.set(0, 1.5, 0);
    g.add(longBeamW, longBeamE, skylight);
    this.group.add(g);
  }

  private buildParc1RedColumns() {
    // Richard Rogers signature crimson-red corner mega-columns & rooftop crown beams on Parc1 Tower 1 & Tower 2 (NH금융타워)!
    const redMat = new THREE.MeshStandardMaterial({ color: 0xc81e1e, roughness: 0.34, metalness: 0.48 });
    const towers: { corners: [number, number][]; y0: number; y1: number }[] = [
      {
        corners: [
          [-2716.3, -1044.5],
          [-2687.8, -1008.7],
          [-2715.1, -971.4],
          [-2756.1, -1013.1],
        ],
        y0: 16.5,
        y1: 344.5,
      },
      {
        corners: [
          [-2660.8, -1087.7],
          [-2632.3, -1051.9],
          [-2659.6, -1014.6],
          [-2700.6, -1056.3],
        ],
        y0: 22.0,
        y1: 289.8,
      },
    ];
    for (const tw of towers) {
      const h = tw.y1 - tw.y0;
      const colGeom = new THREE.BoxGeometry(3.8, h, 3.8);
      for (const [cx, cz] of tw.corners) {
        const col = new THREE.Mesh(colGeom, redMat);
        col.position.set(cx, tw.y0 + h * 0.5, cz);
        col.rotation.y = 0.66;
        col.castShadow = true;
        this.group.add(col);
      }
      // Red crown perimeter beams connecting the 4 corner mega-columns at the top
      for (let i = 0; i < 4; i++) {
        const a = tw.corners[i];
        const b = tw.corners[(i + 1) % 4];
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const len = Math.hypot(dx, dz);
        const beam = new THREE.Mesh(new THREE.BoxGeometry(len + 3.2, 3.6, 3.6), redMat);
        beam.position.set((a[0] + b[0]) * 0.5, tw.y1 - 1.2, (a[1] + b[1]) * 0.5);
        beam.rotation.y = -Math.atan2(dz, dx);
        this.group.add(beam);
      }
    }
  }

  private buildRaemianTwinParkDetails(meta: WorldMeta, sampler: WorldSampler) {
    // 본동 래미안트윈파크 — grand entrance gate (문주) at 노량진로23가길 + manicured courtyard trees
    const [gx, gz] = latLonToWorld(meta, 37.51328, 126.95162);
    const gy = sampler.sampleTerrain(gx, gz);
    const gate = new THREE.Group();
    gate.position.set(gx, gy - 0.3, gz);
    gate.rotation.y = -0.35;

    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x3b3530, roughness: 0.58, metalness: 0.16 });
    const bronzeMat = new THREE.MeshStandardMaterial({ color: 0x8f7a5a, roughness: 0.38, metalness: 0.45 });
    const tealAccent = new THREE.MeshStandardMaterial({ color: 0x0d9488, roughness: 0.32, metalness: 0.35 });

    const pillarL = new THREE.Mesh(new THREE.BoxGeometry(3.2, 10.6, 2.8), stoneMat);
    pillarL.position.set(-10.5, 2.5, 0);
    pillarL.castShadow = true;
    const pillarR = new THREE.Mesh(new THREE.BoxGeometry(3.2, 10.6, 2.8), stoneMat);
    pillarR.position.set(10.5, 2.5, 0);
    pillarR.castShadow = true;
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(25.2, 2.2, 3.2), bronzeMat);
    lintel.position.set(0, 7.8, 0);
    lintel.castShadow = true;
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(25.4, 0.55, 3.35), tealAccent);
    stripe.position.set(0, 8.95, 0);

    // Subtle illuminated gate sign texture ("RAEMIAN TWIN PARK")
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#2d2824';
    ctx.fillRect(0, 0, 512, 64);
    ctx.fillStyle = '#e8d8b8';
    ctx.font = 'bold 30px "Malgun Gothic", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('RAEMIAN TWIN PARK', 256, 33);
    const signTex = new THREE.CanvasTexture(c);
    signTex.colorSpace = THREE.SRGBColorSpace;
    const signMat = new THREE.MeshBasicMaterial({ map: signTex });
    const signFront = new THREE.Mesh(new THREE.PlaneGeometry(16, 1.8), signMat);
    signFront.position.set(0, 7.8, 1.66);
    const signBack = signFront.clone();
    signBack.rotation.y = Math.PI;
    signBack.position.z = -1.66;

    gate.add(pillarL, pillarR, lintel, stripe, signFront, signBack);
    this.group.add(gate);

    // Landscaped courtyard trees carefully placed in open plaza pockets between 101동∼105동
    const treeCoords: [number, number, number][] = [
      [37.51445, 126.95118, 1.05],
      [37.51422, 126.95088, 0.92],
      [37.51395, 126.95062, 1.12],
      [37.51378, 126.95138, 0.95],
      [37.51358, 126.95092, 1.0],
      [37.51348, 126.95142, 0.85],
      [37.51468, 126.95074, 0.98],
      [37.51412, 126.95155, 1.08],
      [37.51366, 126.95035, 0.92],
      [37.51434, 126.95025, 1.04],
      [37.51335, 126.95066, 0.88],
      [37.51452, 126.95148, 0.96],
    ];
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c4636, roughness: 0.92 });
    const leafMatA = new THREE.MeshStandardMaterial({ color: 0x3b733e, roughness: 0.88 });
    const leafMatB = new THREE.MeshStandardMaterial({ color: 0x4b7f41, roughness: 0.88 });
    for (let i = 0; i < treeCoords.length; i++) {
      const [la, lo, sc] = treeCoords[i];
      const [tx, tz] = latLonToWorld(meta, la, lo);
      const ty = sampler.sampleTerrain(tx, tz);
      const t = new THREE.Group();
      t.position.set(tx, ty - 0.1, tz);
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.28 * sc, 0.42 * sc, 3.6 * sc, 6), trunkMat);
      trunk.position.y = 1.8 * sc;
      const crown = new THREE.Mesh(new THREE.DodecahedronGeometry(3.1 * sc, 0), i % 2 === 0 ? leafMatA : leafMatB);
      crown.position.y = 4.9 * sc;
      crown.scale.set(1, 0.86, 1);
      crown.castShadow = true;
      t.add(trunk, crown);
      this.group.add(t);
    }
  }

  private buildLandmarkBeacons(meta: WorldMeta, sampler: WorldSampler) {
    // Non-overlapping aviation warning beacons at exact DY3B topY elevations of iconic skyscrapers
    const absBeacons: [number, number, number][] = [
      [37.51983, 126.94023, 287], // 63스퀘어 (topY=285.5)
      [37.52660, 126.92728, 346], // 파크원 타워1 (topY=343.2)
      [37.52500, 126.92584, 302], // Three IFC (topY=300.2)
    ];
    for (const [la, lo, yAbs] of absBeacons) {
      const [bx, bz] = latLonToWorld(meta, la, lo);
      this.addAviationBeacon(this.group, bx, yAbs, bz);
    }
    const relBeacons: [number, number, number][] = [
      [37.5179, 126.9735, 199], // 래미안 첼리투스
      [37.5320, 126.9602, 156], // 서울드래곤시티
      [37.5287, 126.9686, 111], // 아모레퍼시픽
      [37.5246, 126.9642, 87],  // HYBE 용산
    ];
    for (const [la, lo, h] of relBeacons) {
      const [bx, bz] = latLonToWorld(meta, la, lo);
      const by = sampler.sampleTerrain(bx, bz);
      this.addAviationBeacon(this.group, bx, by + h, bz);
    }
  }

  private addAviationBeacon(parent: THREE.Object3D, x: number, y: number, z: number) {
    const mat = new THREE.MeshBasicMaterial({ color: 0xff2222 });
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(1.5, 8, 8), mat);
    bulb.position.set(x, y, z);
    parent.add(bulb);
    this.aviationBeacons.push(mat);
  }

  private spawnRiverFerries(meta: WorldMeta) {
    const waypoints: [number, number][] = [
      [37.5355, 126.9245], // Yeouido National Assembly riverside
      [37.5320, 126.9345], // Yeouido Parc1/Mapo Bridge
      [37.5270, 126.9420],
      [37.5205, 126.9510],
      [37.5150, 126.9590],
      [37.5112, 126.9690],
      [37.5108, 126.9815],
      [37.5142, 126.9950],
      [37.5175, 127.0070],
    ];
    const curve = new THREE.CatmullRomCurve3(
      waypoints.map(([la, lo]) => {
        const [wx, wz] = latLonToWorld(meta, la, lo);
        return new THREE.Vector3(wx, meta.waterLevel + 0.15, wz);
      })
    );

    const hullMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.28, metalness: 0.2 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.35, metalness: 0.3 });
    const cabinGlow = new THREE.MeshBasicMaterial({ color: 0xfef3c7 });
    const wakeMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    });

    const configs: { p: number; dir: 1 | -1; spd: number }[] = [
      { p: 0.14, dir: 1, spd: 0.0075 },
      { p: 0.36, dir: -1, spd: 0.007 },
      { p: 0.62, dir: 1, spd: 0.0068 },
      { p: 0.85, dir: -1, spd: 0.0072 },
    ];
    for (const cfg of configs) {
      const f = new THREE.Group();
      const hull = new THREE.Mesh(new THREE.BoxGeometry(9.0, 3.0, 34), hullMat);
      hull.position.y = 1.4;
      const bow = new THREE.Mesh(new THREE.ConeGeometry(4.5, 8.5, 4), hullMat);
      bow.rotation.x = Math.PI / 2;
      bow.rotation.z = Math.PI / 4;
      bow.position.set(0, 1.4, 21.0);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(9.3, 0.7, 34.2), trimMat);
      stripe.position.y = 1.0;
      const deck2 = new THREE.Mesh(new THREE.BoxGeometry(7.6, 3.4, 24), hullMat);
      deck2.position.set(0, 4.4, -1.5);
      const winBand = new THREE.Mesh(new THREE.BoxGeometry(7.9, 1.5, 21.5), cabinGlow);
      winBand.position.set(0, 4.5, -1.5);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(7.8, 0.4, 25), trimMat);
      roof.position.set(0, 6.2, -1.5);
      const wake = new THREE.Mesh(new THREE.PlaneGeometry(14, 38), wakeMat);
      wake.rotation.x = -Math.PI / 2;
      wake.position.set(0, 0.18, -33);
      f.add(hull, bow, stripe, deck2, winBand, roof, wake);
      this.group.add(f);
      this.ferries.push({ mesh: f, curve, progress: cfg.p, speed: cfg.spd, dir: cfg.dir });
    }
  }

  applyTheme(theme: ThemeId) {
    if (theme === 'night') {
      this.lampMat.color.setHex(0xffdf80);
      this.archAccentMats.forEach((m, i) => {
        m.emissive.setHex(i === 0 ? 0x28568f : 0x106a6e);
        m.emissiveIntensity = 0.85;
      });
      if (this.nTowerBeacon) this.nTowerBeacon.intensity = 1200;
      this.fountainGroup.visible = true;
    } else if (theme === 'sunset') {
      this.lampMat.color.setHex(0xffc971);
      this.archAccentMats.forEach((m, i) => {
        m.emissive.setHex(i === 0 ? 0x1a365d : 0x0d4f52);
        m.emissiveIntensity = 0.35;
      });
      if (this.nTowerBeacon) this.nTowerBeacon.intensity = 500;
      this.fountainGroup.visible = true;
    } else {
      this.lampMat.color.setHex(0xf1f5f9);
      this.archAccentMats.forEach((m) => {
        m.emissive.setHex(0x000000);
        m.emissiveIntensity = 0;
      });
      if (this.nTowerBeacon) this.nTowerBeacon.intensity = 0;
      this.fountainGroup.visible = false;
    }
  }

  update(dt: number, elapsedSec: number) {
    // Animate Seoul Line 4 & KTX/Line 1 trains crossing Han River!
    const tmpPos = new THREE.Vector3();
    const tmpTan = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    for (const tr of this.trains) {
      tr.progress = (tr.progress + tr.speed * dt + 1) % 1;
      tr.curve.getPointAt(tr.progress, tmpPos);
      tr.curve.getTangentAt(tr.progress, tmpTan);
      const right = tmpTan.clone().cross(up).normalize();
      tr.mesh.position.copy(tmpPos).addScaledVector(right, tr.offsetSide);
      tr.mesh.position.y += tr.yOffset;
      tr.mesh.lookAt(tr.mesh.position.clone().add(tmpTan));
    }

    // Animate N Seoul Tower beacon + tall-building red aviation warning beacons
    if (this.nTowerBeacon && this.nTowerBeacon.intensity > 0) {
      const hue = 0.54 + Math.sin(elapsedSec * 0.4) * 0.08;
      this.nTowerBeacon.color.setHSL(hue, 0.85, 0.6);
      this.beaconLights.forEach((m) => m.color.setHSL(hue, 0.85, 0.68));
    }
    const avPulse = Math.sin(elapsedSec * 3.4) > 0.2 ? 1.0 : 0.18;
    for (let i = 0; i < this.aviationBeacons.length; i++) {
      this.aviationBeacons[i].color.setRGB(1.8 * avPulse, 0.12 * avPulse, 0.12 * avPulse);
    }

    // Animate Han River cruise ferries (한강 유람선)
    for (const fe of this.ferries) {
      fe.progress += fe.speed * fe.dir * dt;
      if (fe.progress > 0.96) { fe.progress = 0.96; fe.dir = -1; }
      if (fe.progress < 0.04) { fe.progress = 0.04; fe.dir = 1; }
      fe.curve.getPointAt(fe.progress, tmpPos);
      fe.curve.getTangentAt(fe.progress, tmpTan);
      tmpTan.multiplyScalar(fe.dir);
      fe.mesh.position.copy(tmpPos);
      fe.mesh.lookAt(tmpPos.x + tmpTan.x, tmpPos.y, tmpPos.z + tmpTan.z);
    }

    // Animate Banpo Rainbow Fountain water arcs
    if (this.fountainGroup.visible && this.fountainParticles && this.fountainBase && this.fountainVel) {
      const attr = this.fountainParticles.geometry.attributes.position as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      const n = arr.length / 3;
      for (let i = 0; i < n; i++) {
        const life = (elapsedSec * 0.9 + (i * 0.037)) % 1.0;
        const idx = i * 3;
        arr[idx] = this.fountainBase[idx] + this.fountainVel[idx] * life * 1.4;
        arr[idx + 1] = this.fountainBase[idx + 1] + this.fountainVel[idx + 1] * life - 19 * life * life;
        arr[idx + 2] = this.fountainBase[idx + 2] + this.fountainVel[idx + 2] * life * 1.4;
      }
      attr.needsUpdate = true;
    }
  }
}
