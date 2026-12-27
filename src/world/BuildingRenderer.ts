import * as THREE from 'three';
import earcut from 'earcut';
import { BuildingFootprintData, ThemeId, WorldMeta } from './constants';

interface ChunkAcc {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  styles: number[]; // styleId + seed fraction, districtCode
  triToBld: number[]; // triangle index -> global bIdx
}

export class BuildingRenderer {
  readonly group = new THREE.Group();
  readonly data: BuildingFootprintData;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly chunkMeshes: THREE.Mesh[] = [];
  private readonly highlightGroup = new THREE.Group();
  private readonly nightUniform = { value: 0.0 };
  private readonly twinUniform = { value: 0.0 };

  constructor(meta: WorldMeta, data: BuildingFootprintData) {
    this.data = data;

    // 8x8 spatial chunking -> crisp frustum culling, fast raycasting for building inspection!
    const chunks = new Map<number, ChunkAcc>();
    const gridN = 8;
    const getChunk = (cx: number, cz: number): ChunkAcc => {
      const ix = Math.max(0, Math.min(gridN - 1, Math.floor(((cx - meta.minX) / meta.worldWidth) * gridN)));
      const iz = Math.max(0, Math.min(gridN - 1, Math.floor(((cz - meta.minZ) / meta.worldDepth) * gridN)));
      const key = iz * gridN + ix;
      let acc = chunks.get(key);
      if (!acc) {
        acc = { positions: [], normals: [], uvs: [], colors: [], styles: [], triToBld: [] };
        chunks.set(key, acc);
      }
      return acc;
    };

    const col = new THREE.Color();
    const verts = data.vertices;
    const flatCoords: number[] = [];

    const pushBox = (
      acc: ChunkAcc,
      cx: number,
      cz: number,
      y0: number,
      y1: number,
      hw: number,
      hd: number,
      r: number,
      g: number,
      b: number,
      bIdx: number,
      packedDist: number
    ) => {
      const x0 = cx - hw, x1 = cx + hw;
      const z0 = cz - hd, z1 = cz + hd;
      const faces: [number[], number[]][] = [
        // Front (+Z), Back (-Z), Right (+X), Left (-X), Top (+Y)
        [[x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y0, z1, x1, y1, z1, x0, y1, z1], [0, 0, 1]],
        [[x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y0, z0, x0, y1, z0, x1, y1, z0], [0, 0, -1]],
        [[x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y0, z1, x1, y1, z0, x1, y1, z1], [1, 0, 0]],
        [[x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y0, z0, x0, y1, z1, x0, y1, z0], [-1, 0, 0]],
        [[x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z1, x1, y1, z0, x0, y1, z0], [0, 1, 0]],
      ];
      for (const [fpos, fnrm] of faces) {
        for (let k = 0; k < fpos.length; k++) acc.positions.push(fpos[k]);
        for (let k = 0; k < 6; k++) {
          acc.normals.push(fnrm[0], fnrm[1], fnrm[2]);
          acc.colors.push(r, g, b);
          acc.styles.push(-1.0, packedDist); // solid mechanical box, no windows
          acc.uvs.push(0, 0);
        }
        acc.triToBld.push(bIdx, bIdx);
      }
    };

    for (let i = 0; i < data.count; i++) {
      const vStart = data.vStart[i];
      const vCount = data.vCount[i];
      if (vCount < 3) continue;

      const baseY = data.baseY[i];
      const topY = data.topY[i];
      const height = topY - baseY;
      if (height < 1.5) continue;

      const style = data.styleType[i]; // 0=villa, 1=commercial(show-window), 2=tall-glass, 3=apt, 4=civic, 5=house
      const dist = data.districtCode[i];
      const roofType = data.roofType[i]; // 0=flat, 1=hipped/pitched, 2=rooftop penthouse
      const seed = data.seed[i];

      let cx = 0, cz = 0;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      flatCoords.length = 0;
      for (let j = 0; j < vCount; j++) {
        const x = verts[(vStart + j) * 2];
        const z = verts[(vStart + j) * 2 + 1];
        cx += x;
        cz += z;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
        flatCoords.push(x, z);
      }
      cx /= vCount;
      cz /= vCount;
      const acc = getChunk(cx, cz);

      // Realistic Seoul building color palette per style
      if (style === 2) {
        const palette = [0x8ea9c4, 0x7b9bb8, 0x99b3c9, 0x708ca6, 0xadc2d4];
        col.setHex(palette[Math.floor(seed * palette.length) % palette.length]);
      } else if (style === 3) {
        const palette = [0xdcd7cd, 0xcfd4d9, 0xe2dbd0, 0xc7cdd2, 0xd8cec0];
        col.setHex(palette[Math.floor(seed * palette.length) % palette.length]);
      } else if (style === 1) {
        // Neighborhood retail / commercial building
        const palette = [0xd2cabf, 0xc2c9d1, 0xd9d2c8, 0xb9c2cc, 0xd6c1b4];
        col.setHex(palette[Math.floor(seed * palette.length) % palette.length]);
      } else if (style === 4) {
        const palette = [0xc7a896, 0xd6d2ca, 0xbcaea2, 0xcfd4d8];
        col.setHex(palette[Math.floor(seed * palette.length) % palette.length]);
      } else if (style === 5) {
        // Detached house (warm brick / cream / plaster)
        const palette = [0xd0b9a6, 0xcbb9a8, 0xc5aa98, 0xd4cbc0, 0xbda89a];
        col.setHex(palette[Math.floor(seed * palette.length) % palette.length]);
      } else {
        // Low-rise Korean brick villa
        const palette = [0xc9bfb2, 0xbeb5aa, 0xcbb6a6, 0xbec3c7, 0xd2c7b8, 0xb6a89a];
        col.setHex(palette[Math.floor(seed * palette.length) % palette.length]);
      }

      const encodedStyle = style + seed * 0.99;
      const packedDist = dist === 1 ? 1.0 : dist === 2 ? 2.0 : 0.0;

      // Guarantee CCW winding in (x, z) when viewed from +Y (signed < 0 in +X right, +Z down)
      let signed = 0;
      for (let j = 0; j < vCount; j++) {
        const jn = (j + 1) % vCount;
        signed +=
          flatCoords[j * 2] * flatCoords[jn * 2 + 1] -
          flatCoords[jn * 2] * flatCoords[j * 2 + 1];
      }
      if (signed > 0) {
        const rev: number[] = [];
        for (let j = vCount - 1; j >= 0; j--) rev.push(flatCoords[j * 2], flatCoords[j * 2 + 1]);
        flatCoords.length = 0;
        flatCoords.push(...rev);
      }

      const wallR = col.r * 0.97;
      const wallG = col.g * 0.97;
      const wallB = col.b * 0.97;

      // 1) Walls (FrontSide strictly outward)
      for (let j = 0; j < vCount; j++) {
        const jNext = (j + 1) % vCount;
        const x1 = flatCoords[j * 2];
        const z1 = flatCoords[j * 2 + 1];
        const x2 = flatCoords[jNext * 2];
        const z2 = flatCoords[jNext * 2 + 1];
        const dx = x2 - x1;
        const dz = z2 - z1;
        const len = Math.hypot(dx, dz);
        if (len < 0.05) continue;

        const nx = -dz / len;
        const nz = dx / len;

        acc.positions.push(
          x1, baseY, z1,
          x2, baseY, z2,
          x2, topY, z2,
          x1, baseY, z1,
          x2, topY, z2,
          x1, topY, z1
        );
        for (let k = 0; k < 6; k++) {
          acc.normals.push(nx, 0, nz);
          acc.colors.push(wallR, wallG, wallB);
          acc.styles.push(encodedStyle, packedDist);
        }
        acc.uvs.push(0, 0, len, 0, len, height, 0, 0, len, height, 0, height);
        acc.triToBld.push(i, i);
      }

      // 2) Roof cap: Hipped/pitched roof (roofType===1) OR flat + rooftop penthouse (roofType===2)
      const areaApprox = Math.abs(signed) * 0.5;
      if (roofType === 1 && vCount <= 12 && areaApprox < 420) {
        const ridgeH = Math.min(2.6, Math.max(1.1, Math.sqrt(areaApprox) * 0.16));
        const roofCol = new THREE.Color(seed > 0.5 ? 0x6b564b : seed > 0.25 ? 0x52616b : 0x7c4f41);
        for (let j = 0; j < vCount; j++) {
          const jNext = (j + 1) % vCount;
          const x1 = flatCoords[j * 2], z1 = flatCoords[j * 2 + 1];
          const x2 = flatCoords[jNext * 2], z2 = flatCoords[jNext * 2 + 1];
          // Outward upward normal for triangle (p1, p2, apex)
          const ux = x2 - x1, uy = 0, uz = z2 - z1;
          const vx = cx - x1, vy = ridgeH, vz = cz - z1;
          let rnx = uy * vz - uz * vy;
          let rny = uz * vx - ux * vz;
          let rnz = ux * vy - uy * vx;
          const rl = Math.hypot(rnx, rny, rnz) || 1;
          if (rny < 0) {
            rnx = -rnx; rny = -rny; rnz = -rnz;
            acc.positions.push(x1, topY, z1, cx, topY + ridgeH, cz, x2, topY, z2);
          } else {
            acc.positions.push(x1, topY, z1, x2, topY, z2, cx, topY + ridgeH, cz);
          }
          for (let k = 0; k < 3; k++) {
            acc.normals.push(rnx / rl, rny / rl, rnz / rl);
            acc.colors.push(roofCol.r, roofCol.g, roofCol.b);
            acc.styles.push(-1.0, packedDist);
            acc.uvs.push(0, 0);
          }
          acc.triToBld.push(i);
        }
      } else {
        const indices = earcut(flatCoords);
        const roofMul = style === 2 ? 0.80 : style === 0 ? 0.84 : 0.90;
        const rr = Math.min(1, col.r * roofMul);
        const rg = Math.min(1, col.g * roofMul);
        const rb = Math.min(1, col.b * roofMul);

        for (let t = 0; t < indices.length; t += 3) {
          const i0 = indices[t], i1 = indices[t + 1], i2 = indices[t + 2];
          const x0 = flatCoords[i0 * 2], z0 = flatCoords[i0 * 2 + 1];
          const x1 = flatCoords[i1 * 2], z1 = flatCoords[i1 * 2 + 1];
          const x2 = flatCoords[i2 * 2], z2 = flatCoords[i2 * 2 + 1];
          const crossY = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
          if (crossY >= 0) {
            acc.positions.push(x0, topY, z0, x1, topY, z1, x2, topY, z2);
          } else {
            acc.positions.push(x0, topY, z0, x2, topY, z2, x1, topY, z1);
          }
          for (let k = 0; k < 3; k++) {
            acc.normals.push(0, 1, 0);
            acc.colors.push(rr, rg, rb);
            acc.styles.push(-1.0, packedDist);
            acc.uvs.push(0, 0);
          }
          acc.triToBld.push(i);
        }

        // Rooftop elevator/HVAC penthouse box on mid/high-rise buildings (zero extra draw calls!)
        if (roofType === 2 && areaApprox >= 95) {
          const spanX = maxX - minX;
          const spanZ = maxZ - minZ;
          const hw = Math.min(3.8, Math.max(1.8, spanX * 0.14));
          const hd = Math.min(3.8, Math.max(1.8, spanZ * 0.14));
          const ph = Math.min(3.6, Math.max(2.2, height * 0.045));
          pushBox(
            acc,
            cx,
            cz,
            topY - 0.1,
            topY + ph,
            hw,
            hd,
            rr * 0.86,
            rg * 0.86,
            rb * 0.86,
            i,
            packedDist
          );
        }
      }
    }

    // Custom procedural facade, 1F storefront show-window, awning & night window shader
    this.material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.14,
      side: THREE.FrontSide,
    });

    const nightUniform = this.nightUniform;
    const twinUniform = this.twinUniform;

    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uNight = nightUniform;
      shader.uniforms.uTwin = twinUniform;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute vec2 aStyleDist;
          varying vec2 vMetersUv;
          varying vec2 vStyleDist;
          varying float vNormalY;
          `
        )
        .replace(
          '#include <uv_vertex>',
          /* glsl */ `
          #include <uv_vertex>
          vMetersUv = uv;
          vStyleDist = aStyleDist;
          vNormalY = normal.y;
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uNight;
          uniform float uTwin;
          varying vec2 vMetersUv;
          varying vec2 vStyleDist;
          varying float vNormalY;

          float bHash(vec2 p) {
            vec2 q = floor(p);
            vec3 p3 = fract(vec3(q.xyx) * 0.1031);
            p3 += dot(p3, p3.yzx + 33.33);
            return fract((p3.x + p3.y) * p3.z);
          }
          `
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          if (uTwin > 0.5) {
            if (vStyleDist.y > 0.5 && vStyleDist.y < 1.5) {
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.72, 0.88), 0.55);
            } else if (vStyleDist.y > 1.5) {
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.68, 0.25), 0.55);
            } else {
              diffuseColor.rgb = vec3(0.32, 0.39, 0.48);
            }
          }
          if (vNormalY < 0.5 && vStyleDist.x >= 0.0) {
            float styleId = floor(vStyleDist.x + 0.001);
            float bSeed = fract(vStyleDist.x);
            float floorH = (styleId >= 1.5 && styleId <= 2.5) ? 3.8 : 3.2;
            float bayW = (styleId >= 1.5 && styleId <= 2.5) ? 2.6 : 3.5;

            vec2 cell = floor(vec2(vMetersUv.x / bayW, vMetersUv.y / floorH));
            vec2 f = fract(vec2(vMetersUv.x / bayW, vMetersUv.y / floorH));

            float isShopBuilding = (styleId >= 0.5 && styleId <= 1.5) ? 1.0 : 0.0;
            float isGroundShop = isShopBuilding * step(0.35, vMetersUv.y) * step(vMetersUv.y, 3.6);
            float isAwning = isShopBuilding * step(3.5, vMetersUv.y) * step(vMetersUv.y, 4.0);

            // 1st-floor storefront wide glass show-window & mullion frames
            if (isGroundShop > 0.5) {
              float shopPane = step(0.08, fract(vMetersUv.x / 2.8)) * step(fract(vMetersUv.x / 2.8), 0.92);
              vec3 storeGlass = mix(vec3(0.14, 0.20, 0.28), vec3(0.58, 0.50, 0.36), bHash(vec2(floor(vMetersUv.x / 2.8), bSeed * 20.0)) * 0.42);
              diffuseColor.rgb = mix(vec3(0.18, 0.20, 0.23), storeGlass, shopPane);
            } else if (isAwning > 0.5) {
              vec3 awnCol = mix(vec3(0.12, 0.28, 0.44), vec3(0.55, 0.19, 0.16), step(0.5, bSeed));
              diffuseColor.rgb = awnCol;
            } else {
              float winPadX = (styleId >= 1.5 && styleId <= 2.5) ? 0.12 : 0.20;
              float winPadY = (styleId >= 1.5 && styleId <= 2.5) ? 0.18 : 0.26;
              float isWin = step(winPadX, f.x) * step(f.x, 1.0 - winPadX) * step(winPadY, f.y) * step(f.y, 1.0 - winPadY);
              float groundSkip = step(3.2, vMetersUv.y);
              float winMask = isWin * groundSkip;
              vec3 winDay = (styleId >= 1.5 && styleId <= 2.5) ? vec3(0.18, 0.29, 0.40) : vec3(0.20, 0.24, 0.28);
              diffuseColor.rgb = mix(diffuseColor.rgb, winDay, winMask * 0.58);
            }

            float slab = smoothstep(0.0, 0.12, f.y);
            diffuseColor.rgb *= mix(0.86, 1.0, slab);
            float ao = clamp(vMetersUv.y / 8.0, 0.72, 1.0);
            diffuseColor.rgb *= ao;
          }
          `
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          if (uNight > 0.01 && vNormalY < 0.5 && vStyleDist.x >= 0.0) {
            float styleId = floor(vStyleDist.x + 0.001);
            float bSeed = fract(vStyleDist.x);
            float floorH = (styleId >= 1.5 && styleId <= 2.5) ? 3.8 : 3.2;
            float bayW = (styleId >= 1.5 && styleId <= 2.5) ? 2.6 : 3.5;

            if (styleId >= 0.5 && styleId <= 1.5 && vMetersUv.y >= 0.35 && vMetersUv.y <= 3.55) {
              // Warm illuminated 1st-floor storefront show-window at dusk/night!
              float pane = step(0.10, fract(vMetersUv.x / 2.8)) * step(fract(vMetersUv.x / 2.8), 0.90);
              float shopLit = step(0.22, bHash(vec2(floor(vMetersUv.x / 2.8), bSeed * 43.0)));
              vec3 shopGlow = mix(vec3(1.0, 0.85, 0.58), vec3(0.88, 0.95, 1.0), bHash(vec2(bSeed * 19.0, 3.1)));
              totalEmissiveRadiance += shopGlow * pane * shopLit * uNight * 1.15;
            } else {
              vec2 cell = floor(vec2(vMetersUv.x / bayW, vMetersUv.y / floorH));
              vec2 f = fract(vec2(vMetersUv.x / bayW, vMetersUv.y / floorH));
              float winPadX = (styleId >= 1.5 && styleId <= 2.5) ? 0.12 : 0.20;
              float winPadY = (styleId >= 1.5 && styleId <= 2.5) ? 0.18 : 0.26;
              float isWin = step(winPadX, f.x) * step(f.x, 1.0 - winPadX) * step(winPadY, f.y) * step(f.y, 1.0 - winPadY) * step(3.2, vMetersUv.y);
              float litProb = (styleId >= 1.5 && styleId <= 2.5) ? 0.42 : 0.30;
              float r = bHash(cell + vec2(bSeed * 100.0, bSeed * 57.0));
              float isLit = step(1.0 - litProb, r);
              vec3 warm = mix(vec3(1.0, 0.80, 0.46), vec3(0.75, 0.88, 1.0), bHash(cell * 1.7 + bSeed));
              totalEmissiveRadiance += warm * isWin * isLit * uNight * 1.35;
            }
          }
          `
        );
    };

    for (const acc of chunks.values()) {
      if (acc.positions.length === 0) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
      geom.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3));
      geom.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uvs, 2));
      geom.setAttribute('color', new THREE.Float32BufferAttribute(acc.colors, 3));
      geom.setAttribute('aStyleDist', new THREE.Float32BufferAttribute(acc.styles, 2));
      geom.computeBoundingSphere();
      const mesh = new THREE.Mesh(geom, this.material);
      mesh.userData.triToBld = new Int32Array(acc.triToBld);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      this.chunkMeshes.push(mesh);
      this.group.add(mesh);
    }

    this.group.add(this.highlightGroup);
  }

  pickBuilding(raycaster: THREE.Raycaster): number {
    const hits = raycaster.intersectObjects(this.chunkMeshes, false);
    if (hits.length === 0) return -1;
    const hit = hits[0];
    const faceIndex = hit.faceIndex;
    if (faceIndex === undefined || faceIndex === null) return -1;
    const map = hit.object.userData.triToBld as Int32Array | undefined;
    if (!map || faceIndex < 0 || faceIndex >= map.length) return -1;
    return map[faceIndex];
  }

  getBuildingCenter(bIdx: number): { x: number; y: number; z: number; radius: number } | null {
    if (bIdx < 0 || bIdx >= this.data.count) return null;
    const start = this.data.vStart[bIdx];
    const cnt = this.data.vCount[bIdx];
    let sx = 0, sz = 0, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let j = 0; j < cnt; j++) {
      const x = this.data.vertices[(start + j) * 2];
      const z = this.data.vertices[(start + j) * 2 + 1];
      sx += x; sz += z;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    return {
      x: sx / cnt,
      y: this.data.topY[bIdx],
      z: sz / cnt,
      radius: Math.max(8, Math.hypot(maxX - minX, maxZ - minZ) * 0.5),
    };
  }

  highlightBuilding(bIdx: number) {
    while (this.highlightGroup.children.length > 0) {
      const obj = this.highlightGroup.children.pop() as THREE.Line;
      obj.geometry?.dispose();
    }
    if (bIdx < 0 || bIdx >= this.data.count) return;
    const start = this.data.vStart[bIdx];
    const cnt = this.data.vCount[bIdx];
    const baseY = this.data.baseY[bIdx] + 1.8;
    const topY = this.data.topY[bIdx] + 0.45;
    const linePts: THREE.Vector3[] = [];
    for (let j = 0; j < cnt; j++) {
      const x = this.data.vertices[(start + j) * 2];
      const z = this.data.vertices[(start + j) * 2 + 1];
      const jn = (j + 1) % cnt;
      const xn = this.data.vertices[(start + jn) * 2];
      const zn = this.data.vertices[(start + jn) * 2 + 1];
      linePts.push(new THREE.Vector3(x, topY, z), new THREE.Vector3(xn, topY, zn));
      linePts.push(new THREE.Vector3(x, baseY, z), new THREE.Vector3(x, topY, z));
    }
    const g = new THREE.BufferGeometry().setFromPoints(linePts);
    const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.95 });
    this.highlightGroup.add(new THREE.LineSegments(g, mat));
  }

  applyTheme(theme: ThemeId) {
    if (theme === 'night') {
      this.nightUniform.value = 1.0;
      this.twinUniform.value = 0.0;
      this.material.roughness = 0.6;
      this.material.metalness = 0.25;
    } else if (theme === 'sunset') {
      this.nightUniform.value = 0.42;
      this.twinUniform.value = 0.0;
      this.material.roughness = 0.68;
      this.material.metalness = 0.2;
    } else if (theme === 'twin') {
      this.nightUniform.value = 0.15;
      this.twinUniform.value = 1.0;
      this.material.roughness = 0.55;
      this.material.metalness = 0.18;
    } else {
      this.nightUniform.value = 0.0;
      this.twinUniform.value = 0.0;
      this.material.roughness = 0.72;
      this.material.metalness = 0.14;
    }
  }
}
