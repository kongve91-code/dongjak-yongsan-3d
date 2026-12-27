import * as THREE from 'three';
import earcut from 'earcut';
import { BuildingFootprintData, ThemeId, WorldMeta } from './constants';

interface ChunkAcc {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  styles: number[]; // styleId + seed fraction
}

export class BuildingRenderer {
  readonly group = new THREE.Group();
  private readonly material: THREE.MeshStandardMaterial;
  private readonly nightUniform = { value: 0.0 };
  private readonly twinUniform = { value: 0.0 };

  constructor(meta: WorldMeta, data: BuildingFootprintData) {
    // 8x8 spatial chunking -> crisp frustum culling, ~64 draw calls max for 43,377 real buildings!
    const chunks = new Map<number, ChunkAcc>();
    const gridN = 8;
    const getChunk = (cx: number, cz: number): ChunkAcc => {
      const ix = Math.max(0, Math.min(gridN - 1, Math.floor(((cx - meta.minX) / meta.worldWidth) * gridN)));
      const iz = Math.max(0, Math.min(gridN - 1, Math.floor(((cz - meta.minZ) / meta.worldDepth) * gridN)));
      const key = iz * gridN + ix;
      let acc = chunks.get(key);
      if (!acc) {
        acc = { positions: [], normals: [], uvs: [], colors: [], styles: [] };
        chunks.set(key, acc);
      }
      return acc;
    };

    const col = new THREE.Color();
    const verts = data.vertices;
    const flatCoords: number[] = [];

    for (let i = 0; i < data.count; i++) {
      const vStart = data.vStart[i];
      const vCount = data.vCount[i];
      if (vCount < 3) continue;

      const baseY = data.baseY[i];
      const topY = data.topY[i];
      const height = topY - baseY;
      if (height < 1.5) continue;

      const style = data.styleType[i]; // 0=low, 1=mid-comm, 2=tall-glass, 3=apt, 4=civic
      const dist = data.districtCode[i]; // 1=dongjak, 2=yongsan, 0=outer
      const seed = data.seed[i];

      let cx = 0, cz = 0;
      flatCoords.length = 0;
      for (let j = 0; j < vCount; j++) {
        const x = verts[(vStart + j) * 2];
        const z = verts[(vStart + j) * 2 + 1];
        cx += x;
        cz += z;
        flatCoords.push(x, z);
      }
      cx /= vCount;
      cz /= vCount;
      const acc = getChunk(cx, cz);

      // Realistic Seoul building color palette per style
      if (style === 2) {
        // Tall glass curtain wall (Yongsan CBD / Yeouido)
        const palette = [0x8ea9c4, 0x7b9bb8, 0x99b3c9, 0x708ca6, 0xadc2d4];
        col.setHex(palette[Math.floor(seed * palette.length) % palette.length]);
      } else if (style === 3) {
        // Korean apartment towers (warm beige / ivory / light grey)
        const palette = [0xd8d3c8, 0xcfd2d6, 0xe0d8cc, 0xc5ccd1, 0xd4c9ba];
        col.setHex(palette[Math.floor(seed * palette.length) % palette.length]);
      } else if (style === 1) {
        // Mid commercial
        const palette = [0xc9c2b8, 0xbec5cc, 0xd4cfc7, 0xb4bcc5];
        col.setHex(palette[Math.floor(seed * palette.length) % palette.length]);
      } else if (style === 4) {
        // Civic / campus / school
        const palette = [0xc7a896, 0xd6d2ca, 0xbcaea2, 0xcfd4d8];
        col.setHex(palette[Math.floor(seed * palette.length) % palette.length]);
      } else {
        // Low-rise residential (Sangdo, Heukseok, Huam, Haebangchon brick/tile tones)
        const palette = [0xc9bfb2, 0xbeb5aa, 0xcbb6a6, 0xbec3c7, 0xd2c7b8, 0xb6a89a];
        col.setHex(palette[Math.floor(seed * palette.length) % palette.length]);
      }

      // Slightly tint Dongjak/Yongsan identity in Twin mode via aStyle attribute
      const encodedStyle = style + seed * 0.99; // integer part = style, fractional = per-building seed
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

      // 1) Walls (FrontSide strictly outward!)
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

        // For CCW-from-top ring (+X east, +Z south), outward normal = (-dz, 0, dx)
        const nx = -dz / len;
        const nz = dx / len;

        const wallR = col.r * 0.96;
        const wallG = col.g * 0.96;
        const wallB = col.b * 0.96;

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
        // Meter-scaled UVs so procedural shader renders realistic floor heights (~3.2m) & window bays (~4m)
        acc.uvs.push(
          0, 0,
          len, 0,
          len, height,
          0, 0,
          len, height,
          0, height
        );
      }

      // 2) Roof cap (triangulated via earcut)
      const indices = earcut(flatCoords);
      const roofMul = style === 2 ? 0.82 : style === 0 ? 0.86 : 0.92;
      const rr = Math.min(1, col.r * roofMul);
      const rg = Math.min(1, col.g * roofMul);
      const rb = Math.min(1, col.b * roofMul);

      for (let t = 0; t < indices.length; t += 3) {
        const i0 = indices[t];
        const i1 = indices[t + 1];
        const i2 = indices[t + 2];
        // Ensure upward (+Y) front-facing winding for roof triangles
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
          acc.styles.push(-1.0, packedDist); // negative style = roof (no windows)
          acc.uvs.push(0, 0);
        }
      }
    }

    // Custom procedural facade & night window shader (FrontSide back-face culling ON!)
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
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
          }
          `
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          if (uTwin > 0.5) {
            // Urban Digital Twin palette: Dongjak=cyan tint, Yongsan=amber tint, Outer=slate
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
            float floorH = (styleId >= 1.5 && styleId <= 2.5) ? 3.8 : 3.1;
            float bayW = (styleId >= 1.5 && styleId <= 2.5) ? 2.6 : 3.6;

            vec2 cell = floor(vec2(vMetersUv.x / bayW, vMetersUv.y / floorH));
            vec2 f = fract(vec2(vMetersUv.x / bayW, vMetersUv.y / floorH));

            float winPadX = (styleId >= 1.5 && styleId <= 2.5) ? 0.12 : 0.20;
            float winPadY = (styleId >= 1.5 && styleId <= 2.5) ? 0.18 : 0.26;
            float isWin = step(winPadX, f.x) * step(f.x, 1.0 - winPadX) * step(winPadY, f.y) * step(f.y, 1.0 - winPadY);
            float groundSkip = step(3.2, vMetersUv.y);
            float winMask = isWin * groundSkip;

            // Daytime glass tint / architectural depth
            vec3 winDay = (styleId >= 1.5 && styleId <= 2.5) ? vec3(0.18, 0.29, 0.40) : vec3(0.20, 0.24, 0.28);
            diffuseColor.rgb = mix(diffuseColor.rgb, winDay, winMask * 0.58);

            // Soft horizontal floor slab shading
            float slab = smoothstep(0.0, 0.12, f.y);
            diffuseColor.rgb *= mix(0.86, 1.0, slab);

            // Subtle base darkening (ambient occlusion near sidewalk)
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
            float floorH = (styleId >= 1.5 && styleId <= 2.5) ? 3.8 : 3.1;
            float bayW = (styleId >= 1.5 && styleId <= 2.5) ? 2.6 : 3.6;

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
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
  }

  applyTheme(theme: ThemeId) {
    if (theme === 'night') {
      this.nightUniform.value = 1.0;
      this.twinUniform.value = 0.0;
      this.material.roughness = 0.6;
      this.material.metalness = 0.25;
    } else if (theme === 'sunset') {
      this.nightUniform.value = 0.38;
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
