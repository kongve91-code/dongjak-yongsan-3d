import * as THREE from 'three';
import { ThemeId, WorldMeta, WorldVectors } from './constants';
import { WorldSampler } from './WorldSampler';

export class TerrainAndWater {
  readonly group = new THREE.Group();
  readonly terrainMesh: THREE.Mesh;
  readonly waterMesh: THREE.Mesh;
  private readonly terrainMat: THREE.MeshStandardMaterial;
  private readonly waterUniforms: {
    uTime: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uWaterColor: { value: THREE.Color };
    uDeepColor: { value: THREE.Color };
    uSkyColor: { value: THREE.Color };
    uSunColor: { value: THREE.Color };
    uGlintStrength: { value: number };
  };
  private aerialTex: THREE.Texture;
  private hasRealOrtho: boolean;
  private readonly maxAnisotropy: number;
  private currentTheme: ThemeId = 'aerial';
  private lastSunDir = new THREE.Vector3(-0.6, 0.45, 0.5).normalize();
  private readonly twinGroup = new THREE.Group();
  private readonly boundaryGroup = new THREE.Group();
  private readonly treeGroup = new THREE.Group();

  constructor(
    meta: WorldMeta,
    terrainGrid: Float32Array,
    orthoTex: THREE.Texture | null,
    vectors: WorldVectors,
    sampler: WorldSampler,
    maxAnisotropy: number,
    lowSpec = false
  ) {
    this.maxAnisotropy = maxAnisotropy;
    if (orthoTex) {
      this.aerialTex = orthoTex;
      this.hasRealOrtho = true;
      this.aerialTex.colorSpace = THREE.SRGBColorSpace;
      this.aerialTex.anisotropy = Math.min(lowSpec ? 2 : 4, maxAnisotropy);
      this.aerialTex.wrapS = THREE.ClampToEdgeWrapping;
      this.aerialTex.wrapT = THREE.ClampToEdgeWrapping;
      this.aerialTex.needsUpdate = true;
    } else {
      const placeholder = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
      placeholder.colorSpace = THREE.SRGBColorSpace;
      placeholder.needsUpdate = true;
      this.aerialTex = placeholder;
      this.hasRealOrtho = false;
    }

    // 1. Visual DEM terrain PlaneGeometry downsampled 2x (256x256 = 131k tris vs 524k tris!)
    // Physics in WorldSampler still samples exact 513x513 terrain.f32!
    const segW = Math.max(2, Math.floor((meta.terrainW - 1) / 2));
    const segH = Math.max(2, Math.floor((meta.terrainH - 1) / 2));
    const geom = new THREE.PlaneGeometry(meta.worldWidth, meta.worldDepth, segW, segH);
    geom.rotateX(-Math.PI / 2);

    const pos = geom.attributes.position as THREE.BufferAttribute;
    const cols = segW + 1;
    const rows = segH + 1;
    for (let iy = 0; iy < rows; iy++) {
      const srcY = Math.min(meta.terrainH - 1, iy * 2);
      const srcRowOff = srcY * meta.terrainW;
      const dstRowOff = iy * cols;
      for (let ix = 0; ix < cols; ix++) {
        const srcX = Math.min(meta.terrainW - 1, ix * 2);
        pos.setY(dstRowOff + ix, terrainGrid[srcRowOff + srcX]);
      }
    }
    geom.computeVertexNormals();

    this.terrainMat = new THREE.MeshStandardMaterial({
      map: this.aerialTex,
      roughness: 0.94,
      metalness: 0.02,
      color: new THREE.Color(this.hasRealOrtho ? 0xffffff : 0x3d4c43),
    });
    // Subtle close-range world-space micro-detail so ground stays crisp at street level
    this.terrainMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vTerrWorldPos;')
        .replace(
          '#include <worldpos_vertex>',
          '#include <worldpos_vertex>\nvTerrWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          varying vec3 vTerrWorldPos;
          float tHash(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
          }
          float tNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            vec2 u = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(tHash(i), tHash(i + vec2(1.0, 0.0)), u.x),
              mix(tHash(i + vec2(0.0, 1.0)), tHash(i + vec2(1.0, 1.0)), u.x),
              u.y
            );
          }
          `
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          float tDist = length(cameraPosition - vTerrWorldPos);
          float detailFade = 1.0 - smoothstep(140.0, 420.0, tDist);
          if (detailFade > 0.01) {
            float g1 = tNoise(vTerrWorldPos.xz * 0.55);
            float g2 = tNoise(vTerrWorldPos.xz * 0.14);
            float micro = ((g1 * 0.55 + g2 * 0.45) - 0.5) * 0.14 * detailFade;
            diffuseColor.rgb *= (1.0 + micro);
          }
          `
        );
    };

    this.terrainMesh = new THREE.Mesh(geom, this.terrainMat);
    this.terrainMesh.position.set(
      (meta.minX + meta.maxX) * 0.5,
      0,
      (meta.minZ + meta.maxZ) * 0.5
    );
    this.terrainMesh.receiveShadow = false;
    this.group.add(this.terrainMesh);

    // 2. Animated Han River water shader at y = WATER_LEVEL (5.2m)
    this.waterUniforms = {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(-0.6, 0.45, 0.5).normalize() },
      uWaterColor: { value: new THREE.Color('#1d5e80') },
      uDeepColor: { value: new THREE.Color('#0c2f47') },
      uSkyColor: { value: new THREE.Color('#8ec5e8') },
      uSunColor: { value: new THREE.Color('#fff1cc') },
      uGlintStrength: { value: 0.7 },
    };

    // Clip transparent water shader strictly to Han River corridor (Z in [-2750, +2450]) -> >60% less overdraw!
    const waterGeom = new THREE.PlaneGeometry(meta.worldWidth + 2000, 5200, 1, 1);
    waterGeom.rotateX(-Math.PI / 2);

    const waterMat = new THREE.ShaderMaterial({
      transparent: true,
      uniforms: this.waterUniforms,
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uWaterColor;
        uniform vec3 uDeepColor;
        uniform vec3 uSkyColor;
        uniform vec3 uSunColor;
        uniform float uGlintStrength;
        varying vec3 vWorldPos;

        float wave(vec2 p, vec2 dir, float freq, float speed) {
          return sin(dot(p, dir) * freq + uTime * speed);
        }

        void main() {
          vec2 p = vWorldPos.xz;
          float camDist = length(cameraPosition - vWorldPos);
          float distFade = exp(-camDist * 0.00042);

          float h1 = wave(p, normalize(vec2(1.0, 0.19)), 0.031, 0.9);
          float h2 = wave(p, normalize(vec2(-0.57, 0.82)), 0.053, 1.3);
          float h3 = wave(p, normalize(vec2(0.37, -0.93)), 0.097, 1.75);
          float h4 = wave(p, normalize(vec2(0.81, 0.59)), 0.017, 0.6);
          float h5 = wave(p, normalize(vec2(-0.91, -0.41)), 0.163, 2.2) * distFade;
          float h6 = wave(p, normalize(vec2(0.45, 0.89)), 0.27, 2.8) * distFade;

          vec3 n = normalize(vec3(
            h1 * 0.015 + h2 * 0.012 + h3 * 0.009 + h5 * 0.008 + h6 * 0.006,
            1.0,
            h2 * 0.013 - h3 * 0.010 + h4 * 0.014 + h5 * 0.006 - h6 * 0.005
          ));
          vec3 v = normalize(cameraPosition - vWorldPos);
          float fresnel = pow(1.0 - max(dot(n, v), 0.0), 3.1);

          vec3 base = mix(uDeepColor, uWaterColor, 0.52 + 0.24 * (h4 * 0.6 + h1 * 0.4));
          vec3 col = mix(base, uSkyColor, clamp(fresnel * 0.86 + 0.11, 0.0, 0.92));

          // Crisp sun-glitter / moon-glint reflection
          vec3 hVec = normalize(uSunDir + v);
          float spec = pow(max(dot(n, hVec), 0.0), 140.0) * 1.45 * uGlintStrength;
          float broadSpec = pow(max(dot(n, hVec), 0.0), 16.0) * 0.26 * uGlintStrength;
          col += uSunColor * (spec + broadSpec);

          float foam = smoothstep(0.84, 0.98, 0.5 + 0.5 * h1 * h3) * 0.04 * distFade;
          col += vec3(foam);

          gl_FragColor = vec4(col, 0.92);
        }
      `,
    });

    this.waterMesh = new THREE.Mesh(waterGeom, waterMat);
    this.waterMesh.position.set(
      (meta.minX + meta.maxX) * 0.5,
      meta.waterLevel,
      -150
    );
    this.group.add(this.waterMesh);

    // 3. District boundaries (동작구 Cyan / 용산구 Amber) — visible in Digital Twin mode (subtle in aerial)
    this.buildBoundaries(vectors, sampler);
    this.group.add(this.boundaryGroup);

    // 4. Procedural 3D trees on Namsan, Seodalsan, Guksabong, Boramae, Nodeulseom, Yongsan Park
    this.buildVegetation(vectors, sampler, lowSpec);
    this.group.add(this.treeGroup);

    // 5. Twin ground subtle grid overlay
    this.buildTwinGrid(meta);
    this.group.add(this.twinGroup);
    this.twinGroup.visible = false;
  }

  private buildBoundaries(vectors: WorldVectors, sampler: WorldSampler) {
    const addRing = (rings: [number, number][][], color: number, yOff: number, opacity: number) => {
      const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity });
      for (const ring of rings) {
        const pts: THREE.Vector3[] = [];
        for (const [x, z] of ring) {
          const y = Math.max(sampler.meta.waterLevel + 1.4, sampler.sampleTerrain(x, z)) + yOff;
          pts.push(new THREE.Vector3(x, y, z));
        }
        if (pts.length >= 3) {
          const g = new THREE.BufferGeometry().setFromPoints(pts);
          this.boundaryGroup.add(new THREE.Line(g, mat));
        }
      }
    };
    addRing(vectors.dongjakRings, 0x06b6d4, 6.0, 0.78);
    addRing(vectors.yongsanRings, 0xf59e0b, 6.5, 0.82);
  }

  private buildTwinGrid(meta: WorldMeta) {
    const grid = new THREE.GridHelper(Math.max(meta.worldWidth, meta.worldDepth), 48, 0x1e3a5f, 0x122238);
    grid.position.set(
      (meta.minX + meta.maxX) * 0.5,
      meta.waterLevel - 0.15,
      (meta.minZ + meta.maxZ) * 0.5
    );
    this.twinGroup.add(grid);
  }

  setAerialTexture(tex: THREE.Texture) {
    const old = this.aerialTex;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(4, this.maxAnisotropy);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    this.aerialTex = tex;
    this.hasRealOrtho = true;
    if (old && old !== tex) old.dispose();
    this.applyTheme(this.currentTheme, this.lastSunDir);
  }

  private buildVegetation(vectors: WorldVectors, sampler: WorldSampler, lowSpec: boolean) {
    // Scatter realistic trees inside OSM green polygons (parks/forests) & Namsan/Seodalsan slopes
    const positions: { x: number; y: number; z: number; scale: number; tint: number }[] = [];
    let rng = 42197;
    const rand = () => {
      rng = (rng * 1664525 + 1013904223) >>> 0;
      return rng / 4294967295;
    };

    const pointInPoly = (x: number, z: number, pts: [number, number][]) => {
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const xi = pts[i][0], zi = pts[i][1];
        const xj = pts[j][0], zj = pts[j][1];
        if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi) {
          inside = !inside;
        }
      }
      return inside;
    };

    // Place trees inside larger OSM park/forest polygons
    const maxTrees = lowSpec ? 1600 : 3000;
    const maxTotalTrees = lowSpec ? 2200 : 4200;
    const polys = vectors.greenPolys;
    for (let pi = 0; pi < polys.length && positions.length < maxTrees; pi++) {
      const poly = polys[pi];
      let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
      for (const [x, z] of poly.pts) {
        if (x < bx0) bx0 = x;
        if (x > bx1) bx1 = x;
        if (z < bz0) bz0 = z;
        if (z > bz1) bz1 = z;
      }
      const areaApprox = (bx1 - bx0) * (bz1 - bz0);
      if (areaApprox < 3000) continue;
      const density = poly.kind === 'forest' ? 1 / 2800 : 1 / 5200;
      const target = Math.min(120, Math.floor(areaApprox * density));
      let tries = 0;
      let added = 0;
      while (added < target && tries < target * 4 && positions.length < maxTrees) {
        tries++;
        const x = bx0 + rand() * (bx1 - bx0);
        const z = bz0 + rand() * (bz1 - bz0);
        if (!pointInPoly(x, z, poly.pts)) continue;
        const y = sampler.sampleTerrain(x, z);
        if (y < sampler.meta.waterLevel + 1.0) continue;
        positions.push({
          x,
          y,
          z,
          scale: 0.72 + rand() * 0.95,
          tint: rand(),
        });
        added++;
      }
    }

    // Extra lush groves on Namsan, Seodalsan (National Cemetery), and Nodeulseom lawn edge
    const extraGroves = [
      { cx: (126.9882 - sampler.meta.originLon) * sampler.meta.metersPerDegLon, cz: -(37.5512 - sampler.meta.originLat) * sampler.meta.metersPerDegLat, r: 620, n: 650 },
      { cx: (126.9612 - sampler.meta.originLon) * sampler.meta.metersPerDegLon, cz: -(37.5003 - sampler.meta.originLat) * sampler.meta.metersPerDegLat, r: 420, n: 320 },
      { cx: (126.9422 - sampler.meta.originLon) * sampler.meta.metersPerDegLon, cz: -(37.4968 - sampler.meta.originLat) * sampler.meta.metersPerDegLat, r: 340, n: 220 },
      { cx: (126.9562 - sampler.meta.originLon) * sampler.meta.metersPerDegLon, cz: -(37.5176 - sampler.meta.originLat) * sampler.meta.metersPerDegLat, r: 160, n: 60 },
    ];
    for (const g of extraGroves) {
      for (let i = 0; i < g.n && positions.length < maxTotalTrees; i++) {
        const ang = rand() * Math.PI * 2;
        const rad = Math.sqrt(rand()) * g.r;
        const x = g.cx + Math.cos(ang) * rad;
        const z = g.cz + Math.sin(ang) * rad;
        if (rad < 48 && g.r > 500) continue; // Keep N Seoul Tower plaza clear
        const y = sampler.sampleTerrain(x, z);
        if (y < sampler.meta.waterLevel + 1.5) continue;
        positions.push({ x, y, z, scale: 0.78 + rand() * 0.9, tint: rand() });
      }
    }

    if (positions.length === 0) return;
    const crownGeom = new THREE.DodecahedronGeometry(4.6, 0);
    crownGeom.translate(0, 5.2, 0);
    const crownMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0.0 });

    const pineGeom = new THREE.ConeGeometry(3.8, 10.5, 6);
    pineGeom.translate(0, 5.4, 0);

    const pinePositions = positions.filter((_, i) => i % 5 === 0);
    const broadPositions = positions.filter((_, i) => i % 5 !== 0);

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const broadPalette = [0x2f5f35, 0x3b733e, 0x264e2e, 0x4b7f41, 0x5c803b, 0x6f8f45];
    const pinePalette = [0x1f4d2e, 0x275934, 0x1b4328, 0x336339];

    const inst = new THREE.InstancedMesh(crownGeom, crownMat, broadPositions.length);
    for (let i = 0; i < broadPositions.length; i++) {
      const p = broadPositions[i];
      dummy.position.set(p.x, p.y - 0.5, p.z);
      dummy.rotation.set(0, p.tint * Math.PI * 2, 0);
      dummy.scale.set(p.scale, p.scale * (0.88 + p.tint * 0.35), p.scale);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      color.setHex(broadPalette[Math.floor(p.tint * broadPalette.length) % broadPalette.length]);
      inst.setColorAt(i, color);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.castShadow = false;
    inst.receiveShadow = false;
    this.treeGroup.add(inst);

    if (pinePositions.length > 0) {
      const pineInst = new THREE.InstancedMesh(pineGeom, crownMat, pinePositions.length);
      for (let i = 0; i < pinePositions.length; i++) {
        const p = pinePositions[i];
        dummy.position.set(p.x, p.y - 0.5, p.z);
        dummy.rotation.set(0, p.tint * Math.PI * 2, 0);
        dummy.scale.set(p.scale * 0.9, p.scale * (0.95 + p.tint * 0.4), p.scale * 0.9);
        dummy.updateMatrix();
        pineInst.setMatrixAt(i, dummy.matrix);
        color.setHex(pinePalette[Math.floor(p.tint * pinePalette.length) % pinePalette.length]);
        pineInst.setColorAt(i, color);
      }
      pineInst.instanceMatrix.needsUpdate = true;
      if (pineInst.instanceColor) pineInst.instanceColor.needsUpdate = true;
      pineInst.castShadow = false;
      pineInst.receiveShadow = false;
      this.treeGroup.add(pineInst);
    }
  }

  applyTheme(theme: ThemeId, sunDir: THREE.Vector3) {
    this.currentTheme = theme;
    this.lastSunDir.copy(sunDir).normalize();
    this.waterUniforms.uSunDir.value.copy(this.lastSunDir);
    if (theme === 'aerial') {
      this.terrainMat.map = this.aerialTex;
      this.terrainMat.color.setHex(this.hasRealOrtho ? 0xffffff : 0x3d4c43);
      this.terrainMat.roughness = 0.94;
      this.terrainMat.needsUpdate = true;
      this.waterUniforms.uWaterColor.value.set('#1f668c');
      this.waterUniforms.uDeepColor.value.set('#0e324b');
      this.waterUniforms.uSkyColor.value.set('#9fd0f0');
      this.waterUniforms.uSunColor.value.set('#fff5db');
      this.waterUniforms.uGlintStrength.value = 0.72;
      this.twinGroup.visible = false;
      this.boundaryGroup.children.forEach((c) => {
        const l = c as THREE.Line;
        (l.material as THREE.LineBasicMaterial).opacity = 0.35;
      });
      this.treeGroup.visible = true;
    } else if (theme === 'twin') {
      this.terrainMat.map = null;
      this.terrainMat.color.setHex(0x162235);
      this.terrainMat.roughness = 0.85;
      this.terrainMat.needsUpdate = true;
      this.waterUniforms.uWaterColor.value.set('#0b2f4f');
      this.waterUniforms.uDeepColor.value.set('#06192c');
      this.waterUniforms.uSkyColor.value.set('#1e3a5f');
      this.waterUniforms.uSunColor.value.set('#38bdf8');
      this.waterUniforms.uGlintStrength.value = 0.35;
      this.twinGroup.visible = true;
      this.boundaryGroup.children.forEach((c) => {
        const l = c as THREE.Line;
        (l.material as THREE.LineBasicMaterial).opacity = 1.0;
      });
      this.treeGroup.visible = false;
    } else if (theme === 'sunset') {
      this.terrainMat.map = this.aerialTex;
      this.terrainMat.color.setHex(this.hasRealOrtho ? 0xffd7b5 : 0x52413a);
      this.terrainMat.roughness = 0.92;
      this.terrainMat.needsUpdate = true;
      this.waterUniforms.uWaterColor.value.set('#34506d');
      this.waterUniforms.uDeepColor.value.set('#1a2335');
      this.waterUniforms.uSkyColor.value.set('#f59e5a');
      this.waterUniforms.uSunColor.value.set('#ff9b42');
      this.waterUniforms.uGlintStrength.value = 0.92;
      this.twinGroup.visible = false;
      this.boundaryGroup.children.forEach((c) => {
        const l = c as THREE.Line;
        (l.material as THREE.LineBasicMaterial).opacity = 0.45;
      });
      this.treeGroup.visible = true;
    } else {
      // night
      this.terrainMat.map = this.aerialTex;
      this.terrainMat.color.setHex(this.hasRealOrtho ? 0x28354f : 0x182234);
      this.terrainMat.roughness = 0.9;
      this.terrainMat.needsUpdate = true;
      this.waterUniforms.uWaterColor.value.set('#142a4d');
      this.waterUniforms.uDeepColor.value.set('#081326');
      this.waterUniforms.uSkyColor.value.set('#22355d');
      this.waterUniforms.uSunColor.value.set('#93c5fd');
      this.waterUniforms.uGlintStrength.value = 0.65;
      this.twinGroup.visible = false;
      this.boundaryGroup.children.forEach((c) => {
        const l = c as THREE.Line;
        (l.material as THREE.LineBasicMaterial).opacity = 0.72;
      });
      this.treeGroup.visible = true;
    }
  }

  update(elapsedSec: number) {
    this.waterUniforms.uTime.value = elapsedSec;
  }
}
