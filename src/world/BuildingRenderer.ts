import * as THREE from 'three';
import earcut from 'earcut';
import { BuildingFootprintData, ThemeId, WorldMeta } from './constants';

const PALETTE_OFFICE = [0x8ea9c4, 0x7b9bb8, 0x99b3c9, 0x708ca6, 0xadc2d4];
const PALETTE_APT = [0xdcd7cd, 0xcfd4d9, 0xe2dbd0, 0xc7cdd2, 0xd8cec0];
const PALETTE_SHOP = [0xd2cabf, 0xc2c9d1, 0xd9d2c8, 0xb9c2cc, 0xd6c1b4];
const PALETTE_CIVIC = [0xc7a896, 0xd6d2ca, 0xbcaea2, 0xcfd4d8];
const PALETTE_HOUSE = [0xd0b9a6, 0xcbb9a8, 0xc5aa98, 0xd4cbc0, 0xbda89a];
const PALETTE_VILLA = [0xc9bfb2, 0xbeb5aa, 0xcbb6a6, 0xbec3c7, 0xd2c7b8, 0xb6a89a];
const PALETTE_ROOF = [0x7c4f41, 0x52616b, 0x6b564b];

function hexToRgb255(hex: number): [number, number, number] {
  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
}

export class BuildingRenderer {
  readonly group = new THREE.Group();
  readonly data: BuildingFootprintData;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly chunkMeshes: THREE.Mesh[] = [];
  private readonly highlightGroup = new THREE.Group();
  private readonly nightUniform = { value: 0.0 };
  private readonly twinUniform = { value: 0.0 };

  private constructor(data: BuildingFootprintData) {
    this.data = data;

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

    this.group.add(this.highlightGroup);
  }

  /**
   * Zero-GC indexed chunk builder with reusable typed-array scratch buffers
   * and frame-yielding so laptop browsers never freeze during startup.
   */
  static async create(
    meta: WorldMeta,
    data: BuildingFootprintData,
    onProgress?: (doneChunks: number, totalChunks: number) => void,
    yieldFrame?: () => Promise<void>
  ): Promise<BuildingRenderer> {
    const renderer = new BuildingRenderer(data);
    const gridN = 8;
    const totalChunks = gridN * gridN;

    // 1. Bucket all building indices into 64 spatial chunks via typed-array linked list
    const chunkHead = new Int32Array(totalChunks).fill(-1);
    const chunkNext = new Int32Array(data.count);
    const verts = data.vertices;

    for (let i = 0; i < data.count; i++) {
      const vStart = data.vStart[i];
      const vCount = data.vCount[i];
      if (vCount < 3) continue;
      if (data.topY[i] - data.baseY[i] < 1.5) continue;

      let cx = 0, cz = 0;
      for (let j = 0; j < vCount; j++) {
        cx += verts[(vStart + j) * 2];
        cz += verts[(vStart + j) * 2 + 1];
      }
      cx /= vCount;
      cz /= vCount;
      const ix = Math.max(0, Math.min(gridN - 1, Math.floor(((cx - meta.minX) / meta.worldWidth) * gridN)));
      const iz = Math.max(0, Math.min(gridN - 1, Math.floor(((cz - meta.minZ) / meta.worldDepth) * gridN)));
      const key = iz * gridN + ix;
      chunkNext[i] = chunkHead[key];
      chunkHead[key] = i;
    }

    // 2. Reusable scratch typed arrays (allocated ONCE, reused across all 64 chunks!)
    let capVerts = 65536;
    let capIdx = 131072;
    let posS = new Float32Array(capVerts * 3);
    let nrmS = new Float32Array(capVerts * 3);
    let uvS = new Float32Array(capVerts * 2);
    let colS = new Uint8Array(capVerts * 3);
    let styS = new Float32Array(capVerts * 2);
    let idxS = new Uint32Array(capIdx);

    const ensureCap = (needV: number, needI: number) => {
      if (vCur + needV > capVerts) {
        const nextCap = Math.max(Math.ceil(capVerts * 1.6), vCur + needV);
        const np = new Float32Array(nextCap * 3); np.set(posS); posS = np;
        const nn = new Float32Array(nextCap * 3); nn.set(nrmS); nrmS = nn;
        const nu = new Float32Array(nextCap * 2); nu.set(uvS); uvS = nu;
        const nc = new Uint8Array(nextCap * 3); nc.set(colS); colS = nc;
        const ns = new Float32Array(nextCap * 2); ns.set(styS); styS = ns;
        capVerts = nextCap;
      }
      if (iCur + needI > capIdx) {
        const nextCap = Math.max(Math.ceil(capIdx * 1.6), iCur + needI);
        const ni = new Uint32Array(nextCap); ni.set(idxS); idxS = ni;
        capIdx = nextCap;
      }
    };

    let vCur = 0;
    let iCur = 0;
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;

    const pushVert = (
      x: number, y: number, z: number,
      nx: number, ny: number, nz: number,
      u: number, v: number,
      cr: number, cg: number, cb: number,
      st: number, pd: number
    ) => {
      const p3 = vCur * 3;
      const p2 = vCur * 2;
      posS[p3] = x; posS[p3 + 1] = y; posS[p3 + 2] = z;
      nrmS[p3] = nx; nrmS[p3 + 1] = ny; nrmS[p3 + 2] = nz;
      colS[p3] = cr; colS[p3 + 1] = cg; colS[p3 + 2] = cb;
      uvS[p2] = u; uvS[p2 + 1] = v;
      styS[p2] = st; styS[p2 + 1] = pd;
      if (x < cMinX) cMinX = x; if (x > cMaxX) cMaxX = x;
      if (y < cMinY) cMinY = y; if (y > cMaxY) cMaxY = y;
      if (z < cMinZ) cMinZ = z; if (z > cMaxZ) cMaxZ = z;
      return vCur++;
    };

    const pushIndexedBox = (
      cx: number, cz: number, y0: number, y1: number, hw: number, hd: number,
      cr: number, cg: number, cb: number, pd: number
    ) => {
      ensureCap(20, 30);
      const x0 = cx - hw, x1 = cx + hw;
      const z0 = cz - hd, z1 = cz + hd;
      // Front (+Z)
      let b0 = pushVert(x0, y0, z1, 0, 0, 1, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x1, y0, z1, 0, 0, 1, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x1, y1, z1, 0, 0, 1, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x0, y1, z1, 0, 0, 1, 0, 0, cr, cg, cb, -1, pd);
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 2; idxS[iCur++] = b0 + 3;
      // Back (-Z)
      b0 = pushVert(x1, y0, z0, 0, 0, -1, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x0, y0, z0, 0, 0, -1, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x0, y1, z0, 0, 0, -1, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x1, y1, z0, 0, 0, -1, 0, 0, cr, cg, cb, -1, pd);
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 2; idxS[iCur++] = b0 + 3;
      // Right (+X)
      b0 = pushVert(x1, y0, z1, 1, 0, 0, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x1, y0, z0, 1, 0, 0, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x1, y1, z0, 1, 0, 0, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x1, y1, z1, 1, 0, 0, 0, 0, cr, cg, cb, -1, pd);
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 2; idxS[iCur++] = b0 + 3;
      // Left (-X)
      b0 = pushVert(x0, y0, z0, -1, 0, 0, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x0, y0, z1, -1, 0, 0, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x0, y1, z1, -1, 0, 0, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x0, y1, z0, -1, 0, 0, 0, 0, cr, cg, cb, -1, pd);
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 2; idxS[iCur++] = b0 + 3;
      // Top (+Y)
      b0 = pushVert(x0, y1, z1, 0, 1, 0, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x1, y1, z1, 0, 1, 0, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x1, y1, z0, 0, 1, 0, 0, 0, cr, cg, cb, -1, pd);
      pushVert(x0, y1, z0, 0, 1, 0, 0, 0, cr, cg, cb, -1, pd);
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 2; idxS[iCur++] = b0 + 3;
    };

    const flatCoords: number[] = [];
    let sliceStart = performance.now();

    for (let ck = 0; ck < totalChunks; ck++) {
      let i = chunkHead[ck];
      if (i < 0) continue;

      vCur = 0;
      iCur = 0;
      cMinX = Infinity; cMinY = Infinity; cMinZ = Infinity;
      cMaxX = -Infinity; cMaxY = -Infinity; cMaxZ = -Infinity;

      while (i >= 0) {
        const vStart = data.vStart[i];
        const vCount = data.vCount[i];
        const baseY = data.baseY[i];
        const topY = data.topY[i];
        const height = topY - baseY;
        const style = data.styleType[i];
        const dist = data.districtCode[i];
        const roofType = data.roofType[i];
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

        // Guarantee CCW winding in (x, z) when viewed from +Y
        let signed = 0;
        for (let j = 0; j < vCount; j++) {
          const jn = (j + 1) % vCount;
          signed += flatCoords[j * 2] * flatCoords[jn * 2 + 1] - flatCoords[jn * 2] * flatCoords[j * 2 + 1];
        }
        if (signed > 0) {
          for (let l = 0, r = vCount - 1; l < r; l++, r--) {
            const tx = flatCoords[l * 2], tz = flatCoords[l * 2 + 1];
            flatCoords[l * 2] = flatCoords[r * 2];
            flatCoords[l * 2 + 1] = flatCoords[r * 2 + 1];
            flatCoords[r * 2] = tx;
            flatCoords[r * 2 + 1] = tz;
          }
        }

        const pal =
          style === 2 ? PALETTE_OFFICE
            : style === 3 ? PALETTE_APT
              : style === 1 ? PALETTE_SHOP
                : style === 4 ? PALETTE_CIVIC
                  : style === 5 ? PALETTE_HOUSE
                    : PALETTE_VILLA;
        const [br, bg, bb] = hexToRgb255(pal[Math.floor(seed * pal.length) % pal.length]);
        const wallR = Math.round(br * 0.97);
        const wallG = Math.round(bg * 0.97);
        const wallB = Math.round(bb * 0.97);
        const encodedStyle = style + seed * 0.99;
        const packedDist = dist === 1 ? 1.0 : dist === 2 ? 2.0 : 0.0;

        // 1) Indexed Walls (4 verts + 6 indices per edge -> 33% fewer verts!)
        ensureCap(vCount * 4, vCount * 6);
        for (let j = 0; j < vCount; j++) {
          const jn = (j + 1) % vCount;
          const x1 = flatCoords[j * 2];
          const z1 = flatCoords[j * 2 + 1];
          const x2 = flatCoords[jn * 2];
          const z2 = flatCoords[jn * 2 + 1];
          const dx = x2 - x1;
          const dz = z2 - z1;
          const len = Math.hypot(dx, dz);
          if (len < 0.05) continue;

          const nx = -dz / len;
          const nz = dx / len;
          const b0 = pushVert(x1, baseY, z1, nx, 0, nz, 0, 0, wallR, wallG, wallB, encodedStyle, packedDist);
          pushVert(x2, baseY, z2, nx, 0, nz, len, 0, wallR, wallG, wallB, encodedStyle, packedDist);
          pushVert(x2, topY, z2, nx, 0, nz, len, height, wallR, wallG, wallB, encodedStyle, packedDist);
          pushVert(x1, topY, z1, nx, 0, nz, 0, height, wallR, wallG, wallB, encodedStyle, packedDist);
          idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
          idxS[iCur++] = b0; idxS[iCur++] = b0 + 2; idxS[iCur++] = b0 + 3;
        }

        // 2) Roof cap
        const areaApprox = Math.abs(signed) * 0.5;
        if (roofType === 1 && vCount <= 12 && areaApprox < 420) {
          const ridgeH = Math.min(2.6, Math.max(1.1, Math.sqrt(areaApprox) * 0.16));
          const rHex = seed > 0.5 ? PALETTE_ROOF[2] : seed > 0.25 ? PALETTE_ROOF[1] : PALETTE_ROOF[0];
          const [rr, rg, rb] = hexToRgb255(rHex);
          ensureCap(vCount * 3, vCount * 3);
          for (let j = 0; j < vCount; j++) {
            const jn = (j + 1) % vCount;
            const x1 = flatCoords[j * 2], z1 = flatCoords[j * 2 + 1];
            const x2 = flatCoords[jn * 2], z2 = flatCoords[jn * 2 + 1];
            const ux = x2 - x1, uz = z2 - z1;
            const vx = cx - x1, vy = ridgeH, vz = cz - z1;
            let rnx = -uz * vy;
            let rny = uz * vx - ux * vz;
            let rnz = ux * vy;
            const rl = Math.hypot(rnx, rny, rnz) || 1;
            if (rny < 0) {
              rnx = -rnx; rny = -rny; rnz = -rnz;
              const b0 = pushVert(x1, topY, z1, rnx / rl, rny / rl, rnz / rl, 0, 0, rr, rg, rb, -1, packedDist);
              pushVert(cx, topY + ridgeH, cz, rnx / rl, rny / rl, rnz / rl, 0, 0, rr, rg, rb, -1, packedDist);
              pushVert(x2, topY, z2, rnx / rl, rny / rl, rnz / rl, 0, 0, rr, rg, rb, -1, packedDist);
              idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
            } else {
              const b0 = pushVert(x1, topY, z1, rnx / rl, rny / rl, rnz / rl, 0, 0, rr, rg, rb, -1, packedDist);
              pushVert(x2, topY, z2, rnx / rl, rny / rl, rnz / rl, 0, 0, rr, rg, rb, -1, packedDist);
              pushVert(cx, topY + ridgeH, cz, rnx / rl, rny / rl, rnz / rl, 0, 0, rr, rg, rb, -1, packedDist);
              idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
            }
          }
        } else {
          // Shared indexed flat roof (only vCount verts instead of 3 * (vCount - 2)!)
          const roofMul = style === 2 ? 0.80 : style === 0 ? 0.84 : 0.90;
          const rr = Math.min(255, Math.round(br * roofMul));
          const rg = Math.min(255, Math.round(bg * roofMul));
          const rb = Math.min(255, Math.round(bb * roofMul));
          const indices = earcut(flatCoords);
          ensureCap(vCount, indices.length);
          const baseVert = vCur;
          for (let j = 0; j < vCount; j++) {
            pushVert(flatCoords[j * 2], topY, flatCoords[j * 2 + 1], 0, 1, 0, 0, 0, rr, rg, rb, -1, packedDist);
          }
          for (let t = 0; t < indices.length; t += 3) {
            const i0 = indices[t], i1 = indices[t + 1], i2 = indices[t + 2];
            const x0 = flatCoords[i0 * 2], z0 = flatCoords[i0 * 2 + 1];
            const x1 = flatCoords[i1 * 2], z1 = flatCoords[i1 * 2 + 1];
            const x2 = flatCoords[i2 * 2], z2 = flatCoords[i2 * 2 + 1];
            const crossY = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
            if (crossY >= 0) {
              idxS[iCur++] = baseVert + i0;
              idxS[iCur++] = baseVert + i1;
              idxS[iCur++] = baseVert + i2;
            } else {
              idxS[iCur++] = baseVert + i0;
              idxS[iCur++] = baseVert + i2;
              idxS[iCur++] = baseVert + i1;
            }
          }

          // Rooftop penthouse box only on tall/prominent buildings (saves ~400k triangles!)
          if (roofType === 2 && height >= 26 && areaApprox >= 150) {
            const hw = Math.min(3.8, Math.max(1.8, (maxX - minX) * 0.14));
            const hd = Math.min(3.8, Math.max(1.8, (maxZ - minZ) * 0.14));
            const ph = Math.min(3.6, Math.max(2.2, height * 0.045));
            pushIndexedBox(
              cx, cz, topY - 0.1, topY + ph, hw, hd,
              Math.round(rr * 0.86), Math.round(rg * 0.86), Math.round(rb * 0.86),
              packedDist
            );
          }
        }

        i = chunkNext[i];
      }

      if (vCur > 0 && iCur > 0) {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(posS.slice(0, vCur * 3), 3));
        geom.setAttribute('normal', new THREE.BufferAttribute(nrmS.slice(0, vCur * 3), 3));
        geom.setAttribute('uv', new THREE.BufferAttribute(uvS.slice(0, vCur * 2), 2));
        geom.setAttribute('color', new THREE.BufferAttribute(colS.slice(0, vCur * 3), 3, true));
        geom.setAttribute('aStyleDist', new THREE.BufferAttribute(styS.slice(0, vCur * 2), 2));
        geom.setIndex(new THREE.BufferAttribute(idxS.slice(0, iCur), 1));

        // Exact bounding box & sphere directly from tracked AABB (zero extra pass!)
        const bb = new THREE.Box3(
          new THREE.Vector3(cMinX, cMinY, cMinZ),
          new THREE.Vector3(cMaxX, cMaxY, cMaxZ)
        );
        geom.boundingBox = bb;
        geom.boundingSphere = bb.getBoundingSphere(new THREE.Sphere());

        const mesh = new THREE.Mesh(geom, renderer.material);
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        renderer.chunkMeshes.push(mesh);
        renderer.group.add(mesh);
      }

      // Yield to browser UI every ~24ms so progress bar animates smoothly without over-yielding
      if (yieldFrame && performance.now() - sliceStart >= 24) {
        onProgress?.(ck + 1, totalChunks);
        await yieldFrame();
        sliceStart = performance.now();
      }
    }

    onProgress?.(totalChunks, totalChunks);
    return renderer;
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
