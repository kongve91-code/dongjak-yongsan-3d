import * as THREE from 'three';
import earcut from 'earcut';
import { BuildingFootprintData, StoresAndMeta, ThemeId, WorldMeta } from './constants';

const PALETTE_OFFICE = [0x8ea9c4, 0x7b9bb8, 0x99b3c9, 0x708ca6, 0xadc2d4];
const PALETTE_APT = [0xdcd7cd, 0xcfd4d9, 0xe2dbd0, 0xc7cdd2, 0xd8cec0];
const PALETTE_SHOP = [0xd2cabf, 0xc2c9d1, 0xd9d2c8, 0xb9c2cc, 0xd6c1b4];
const PALETTE_CIVIC = [0xc7a896, 0xd6d2ca, 0xbcaea2, 0xcfd4d8];
const PALETTE_HOUSE = [0xd0b9a6, 0xcbb9a8, 0xc5aa98, 0xd4cbc0, 0xbda89a];
const PALETTE_VILLA = [0xc9bfb2, 0xbeb5aa, 0xcbb6a6, 0xbec3c7, 0xd2c7b8, 0xb6a89a];
const PALETTE_PREM_APT = [0xe8e2d8, 0xe2dcd0, 0xdad5cc, 0xeee9e0];
const PALETTE_ROOF = [0x7c4f41, 0x52616b, 0x6b564b];

function hexToRgb255(hex: number): [number, number, number] {
  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
}

/**
 * Generates a crisp 2048x2048 PBR Architectural Facade Atlas (4 cols x 2 rows = 8 tiles of 512x1024 px).
 * Each tile represents ~12m wide x 12m tall (or 4 floors) of authentic Korean architecture (~2cm/texel!).
 * Sampled with WebGL2 textureGrad() in the shader so hardware mipmaps never bleed across tile borders.
 */
function createFacadeAtlas(): THREE.CanvasTexture {
  const W = 2048;
  const H = 2048;
  const TW = 512;
  const TH = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  const tileOrigin = (idx: number): [number, number] => [
    (idx % 4) * TW,
    Math.floor(idx / 4) * TH,
  ];

  // Deterministic pseudo-random helper for crisp architectural variation
  let s = 1337;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967295;
  };

  // --- Tile 0: Korean Red/Tan Brick Villa (벽돌 빌라 + 흰색 이중창 PVC 창틀 + 블라인드) ---
  {
    const [ox, oy] = tileOrigin(0);
    ctx.fillStyle = '#c4bab0';
    ctx.fillRect(ox, oy, TW, TH);
    // Subtle brick courses
    const brickH = 16;
    const brickW = 48;
    for (let y = 0; y < TH; y += brickH) {
      const row = Math.floor(y / brickH);
      const off = (row % 2) * (brickW / 2);
      for (let x = -brickW; x < TW + brickW; x += brickW) {
        const bx = Math.max(0, x + off);
        const bw = Math.min(TW - bx, brickW - 2);
        if (bw <= 0) continue;
        const v = Math.floor((rnd() - 0.5) * 20);
        ctx.fillStyle = `rgb(${198 + v}, ${184 + v}, ${170 + v})`;
        ctx.fillRect(ox + bx, oy + y + 1, bw, brickH - 2);
      }
    }
    // 4 floors x 2 bays
    for (let f = 0; f < 4; f++) {
      const fy = oy + f * 256;
      // Floor slab drip edge
      ctx.fillStyle = 'rgba(0,0,0,0.16)';
      ctx.fillRect(ox, fy + 244, TW, 12);
      for (let b = 0; b < 2; b++) {
        const wx = ox + b * 256 + 46;
        const wy = fy + 56;
        const ww = 164;
        const wh = 132;
        // Lintel drop shadow
        ctx.fillStyle = 'rgba(0,0,0,0.28)';
        ctx.fillRect(wx - 4, wy - 6, ww + 8, wh + 14);
        // White PVC frame
        ctx.fillStyle = '#e5e7eb';
        ctx.fillRect(wx, wy, ww, wh);
        // Dark reflective double-sash glass
        const grad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
        grad.addColorStop(0, '#1e2c3a');
        grad.addColorStop(0.55, '#33485c');
        grad.addColorStop(1, '#18222d');
        ctx.fillStyle = grad;
        ctx.fillRect(wx + 8, wy + 8, ww - 16, wh - 16);
        // Subtle venetian blind slats
        if (rnd() > 0.35) {
          ctx.fillStyle = 'rgba(225,215,198,0.28)';
          for (let sy = wy + 12; sy < wy + 68; sy += 7) {
            ctx.fillRect(wx + 10, sy, ww - 20, 3);
          }
        }
        // Center sash mullion
        ctx.fillStyle = '#d1d5db';
        ctx.fillRect(wx + ww / 2 - 4, wy + 6, 8, wh - 12);
        // Window sill
        ctx.fillStyle = '#cbd5e1';
        ctx.fillRect(wx - 8, wy + wh, ww + 16, 10);
      }
    }
  }

  // --- Tile 1: Neighborhood Commercial / Travertine Stone Panels ---
  {
    const [ox, oy] = tileOrigin(1);
    ctx.fillStyle = '#d5cec3';
    ctx.fillRect(ox, oy, TW, TH);
    for (let y = 0; y < TH; y += 64) {
      for (let x = 0; x < TW; x += 128) {
        const v = Math.floor((rnd() - 0.5) * 16);
        ctx.fillStyle = `rgb(${214 + v}, ${208 + v}, ${198 + v})`;
        ctx.fillRect(ox + x + 2, oy + y + 2, 124, 60);
      }
    }
    for (let f = 0; f < 4; f++) {
      const fy = oy + f * 256;
      ctx.fillStyle = 'rgba(0,0,0,0.14)';
      ctx.fillRect(ox, fy + 240, TW, 16);
      for (let b = 0; b < 2; b++) {
        const wx = ox + b * 256 + 22;
        const wy = fy + 44;
        const ww = 212;
        const wh = 152;
        ctx.fillStyle = '#334155';
        ctx.fillRect(wx, wy, ww, wh);
        const grad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
        grad.addColorStop(0, '#1f3042');
        grad.addColorStop(0.5, '#3b5369');
        grad.addColorStop(1, '#1a2530');
        ctx.fillStyle = grad;
        ctx.fillRect(wx + 6, wy + 6, ww - 12, wh - 12);
        // Aluminum mullions
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(wx + ww / 2 - 3, wy, 6, wh);
        ctx.fillRect(wx, wy + wh * 0.65, ww, 5);
        // AC louver grille on alternating bays
        if ((f + b) % 3 === 0) {
          ctx.fillStyle = '#64748b';
          ctx.fillRect(wx + ww - 54, wy + 12, 42, 42);
          ctx.fillStyle = '#334155';
          for (let ly = wy + 16; ly < wy + 52; ly += 6) ctx.fillRect(wx + ww - 50, ly, 34, 3);
        }
      }
    }
  }

  // --- Tile 2: Sleek Glass Curtain-Wall Skyscraper (IFC, Conrad, Yeouido/Yongsan offices) ---
  {
    const [ox, oy] = tileOrigin(2);
    ctx.fillStyle = '#1d2d3d';
    ctx.fillRect(ox, oy, TW, TH);
    for (let f = 0; f < 4; f++) {
      const fy = oy + f * 256;
      // Structural spandrel band
      ctx.fillStyle = '#182433';
      ctx.fillRect(ox, fy, TW, 48);
      ctx.fillStyle = '#475569';
      ctx.fillRect(ox, fy + 44, TW, 5);
      for (let b = 0; b < 4; b++) {
        const px = ox + b * 128;
        const tint = Math.floor((rnd() - 0.5) * 26);
        const grad = ctx.createLinearGradient(px, fy + 48, px, fy + 256);
        grad.addColorStop(0, `rgb(${48 + tint}, ${78 + tint}, ${108 + tint})`);
        grad.addColorStop(0.55, `rgb(${76 + tint}, ${112 + tint}, ${142 + tint})`);
        grad.addColorStop(1, `rgb(${32 + tint}, ${54 + tint}, ${78 + tint})`);
        ctx.fillStyle = grad;
        ctx.fillRect(px + 3, fy + 50, 122, 200);
        // Subtle interior ceiling fixture bar
        if (rnd() > 0.35) {
          ctx.fillStyle = 'rgba(235, 245, 255, 0.14)';
          ctx.fillRect(px + 18, fy + 66, 92, 12);
        }
        // Thin metallic vertical mullion
        ctx.fillStyle = '#64748b';
        ctx.fillRect(px, fy, 4, 256);
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(px + 4, fy, 1, 256);
      }
      ctx.fillStyle = '#334155';
      ctx.fillRect(ox, fy + 248, TW, 8);
    }
  }

  // --- Tile 3: Classic Korean Slab Apartment (발코니 난간 + 미닫이 샷시 + 콘크리트 코어) ---
  {
    const [ox, oy] = tileOrigin(3);
    ctx.fillStyle = '#dcd7ce';
    ctx.fillRect(ox, oy, TW, TH);
    for (let f = 0; f < 4; f++) {
      const fy = oy + f * 256;
      // Floor shadow strip
      ctx.fillStyle = 'rgba(0,0,0,0.12)';
      ctx.fillRect(ox, fy + 244, TW, 12);
      for (let b = 0; b < 2; b++) {
        const bx = ox + b * 256;
        // Concrete dividing pier
        ctx.fillStyle = '#d3cdc3';
        ctx.fillRect(bx, fy, 28, 256);
        // Balcony recessed dark interior + sliding glass doors
        const wx = bx + 28;
        const wy = fy + 24;
        const ww = 200;
        const wh = 132;
        ctx.fillStyle = '#24303e';
        ctx.fillRect(wx, wy, ww, wh);
        const grad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
        grad.addColorStop(0, '#27384a');
        grad.addColorStop(1, '#1a2632');
        ctx.fillStyle = grad;
        ctx.fillRect(wx + 6, wy + 6, ww - 12, wh - 12);
        // White PVC sliding window frames
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 5;
        ctx.strokeRect(wx + 4, wy + 4, ww - 8, wh - 8);
        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(wx + ww / 2 - 3, wy + 4, 6, wh - 8);
        // Balcony concrete parapet & metal rail
        ctx.fillStyle = '#cbc4b9';
        ctx.fillRect(wx, wy + wh, ww, 88);
        ctx.fillStyle = '#64748b';
        ctx.fillRect(wx, wy + wh, ww, 6);
        ctx.fillStyle = 'rgba(0,0,0,0.18)';
        ctx.fillRect(wx, wy + wh + 6, ww, 8);
      }
    }
  }

  // --- Tile 4: Civic / Campus / Museum Architectural Limestone ---
  {
    const [ox, oy] = tileOrigin(4);
    ctx.fillStyle = '#cfc5b7';
    ctx.fillRect(ox, oy, TW, TH);
    for (let y = 0; y < TH; y += 64) {
      for (let x = 0; x < TW; x += 128) {
        const v = Math.floor((rnd() - 0.5) * 12);
        ctx.fillStyle = `rgb(${208 + v}, ${198 + v}, ${184 + v})`;
        ctx.fillRect(ox + x + 2, oy + y + 2, 124, 60);
      }
    }
    for (let f = 0; f < 4; f++) {
      const fy = oy + f * 256;
      for (let b = 0; b < 2; b++) {
        const wx = ox + b * 256 + 44;
        const wy = fy + 40;
        const ww = 168;
        const wh = 172;
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.fillRect(wx - 4, wy - 4, ww + 8, wh + 8);
        ctx.fillStyle = '#253240';
        ctx.fillRect(wx, wy, ww, wh);
        ctx.strokeStyle = '#9ca3af';
        ctx.lineWidth = 4;
        ctx.strokeRect(wx + 2, wy + 2, ww - 4, wh - 4);
        ctx.fillStyle = '#9ca3af';
        ctx.fillRect(wx + ww / 2 - 2, wy, 4, wh);
        ctx.fillRect(wx, wy + wh / 2 - 2, ww, 4);
      }
    }
  }

  // --- Tile 5: Warm Detached House / Plaster & Timber ---
  {
    const [ox, oy] = tileOrigin(5);
    ctx.fillStyle = '#d8cbbd';
    ctx.fillRect(ox, oy, TW, TH);
    for (let f = 0; f < 4; f++) {
      const fy = oy + f * 256;
      ctx.fillStyle = 'rgba(0,0,0,0.10)';
      ctx.fillRect(ox, fy + 246, TW, 10);
      for (let b = 0; b < 2; b++) {
        const wx = ox + b * 256 + 64;
        const wy = fy + 70;
        ctx.fillStyle = '#6b4f3a';
        ctx.fillRect(wx, wy, 128, 114);
        ctx.fillStyle = '#1f2e3d';
        ctx.fillRect(wx + 8, wy + 8, 112, 98);
        ctx.fillStyle = '#8b684c';
        ctx.fillRect(wx + 61, wy + 8, 6, 98);
      }
    }
  }

  // --- Tile 6: Premium Korean Brand Apartment (래미안트윈파크 / 자이 / 아크로 / 브라이튼!) ---
  // Modern two-tone champagne-ivory stone piers + dark taupe spandrels + panoramic bronze-blue glass!
  {
    const [ox, oy] = tileOrigin(6);
    // Warm champagne-ivory background
    ctx.fillStyle = '#ece6dc';
    ctx.fillRect(ox, oy, TW, TH);

    for (let f = 0; f < 4; f++) {
      const fy = oy + f * 256;
      // Sleek architectural dark taupe-gray horizontal floor spandrel band
      ctx.fillStyle = '#52565c';
      ctx.fillRect(ox, fy, TW, 52);
      ctx.fillStyle = '#3d4147';
      ctx.fillRect(ox, fy + 44, TW, 8);
      // Warm champagne hairline trim above window
      ctx.fillStyle = '#d6cdc0';
      ctx.fillRect(ox, fy + 52, TW, 5);

      for (let b = 0; b < 2; b++) {
        const bx = ox + b * 256;
        // Bold modern ivory structural pier
        ctx.fillStyle = '#ebe5db';
        ctx.fillRect(bx, fy + 52, 26, 204);
        ctx.fillStyle = '#d5cdc0';
        ctx.fillRect(bx + 24, fy + 52, 4, 204);

        // Panoramic living-room low-E bronze-blue curtain glass (거실 통창!)
        const wx = bx + 28;
        const wy = fy + 57;
        const ww = 212;
        const wh = 160;
        const grad = ctx.createLinearGradient(wx, wy, wx + ww, wy + wh);
        grad.addColorStop(0, '#21364a');
        grad.addColorStop(0.45, '#3b5870');
        grad.addColorStop(0.85, '#2b4052');
        grad.addColorStop(1, '#1c2b38');
        ctx.fillStyle = grad;
        ctx.fillRect(wx, wy, ww, wh);

        // Subtle warm interior room glow hint at top of glass
        if (rnd() > 0.42) {
          ctx.fillStyle = 'rgba(245, 224, 185, 0.14)';
          ctx.fillRect(wx + 12, wy + 12, ww - 24, 42);
        }

        // Crisp dark-bronze anodized aluminum mullions
        ctx.fillStyle = '#2d3238';
        ctx.fillRect(wx, wy, ww, 5);
        ctx.fillRect(wx, wy + wh - 5, ww, 5);
        ctx.fillRect(wx + ww * 0.33, wy, 5, wh);
        ctx.fillRect(wx + ww * 0.67, wy, 5, wh);
        ctx.fillRect(wx, wy + wh * 0.68, ww, 4);

        // Glass safety railing band at bottom of floor-to-ceiling window
        ctx.fillStyle = 'rgba(148, 178, 202, 0.25)';
        ctx.fillRect(wx, wy + wh * 0.68, ww, wh * 0.32);

        // Lower stone apron panel
        ctx.fillStyle = '#5e6268';
        ctx.fillRect(wx, wy + wh, ww, 39);
      }
    }
  }

  // --- Tile 7: Signature Landmark Curtain-Wall (Top Half = 63 Square Gold / Bottom Half = Parc1 Silver+Crimson!) ---
  {
    const [ox, oy] = tileOrigin(7);
    // Upper half (v in [0.5..1.0] in GL? Note Canvas y=0 is TOP! In Shader we sample exact half!)
    // Draw 63 Square 24K Gold glass on TOP 512px (y: 0..512)
    ctx.fillStyle = '#8e6821';
    ctx.fillRect(ox, oy, TW, 512);
    for (let f = 0; f < 4; f++) {
      const fy = oy + f * 128;
      ctx.fillStyle = '#6a4b12';
      ctx.fillRect(ox, fy, TW, 18);
      for (let b = 0; b < 4; b++) {
        const px = ox + b * 128;
        const t = Math.floor((rnd() - 0.5) * 28);
        const grad = ctx.createLinearGradient(px, fy + 18, px + 128, fy + 128);
        grad.addColorStop(0, `rgb(${218 + t}, ${172 + t}, ${68 + t})`);
        grad.addColorStop(0.5, `rgb(${242 + t * 0.4}, ${198 + t * 0.5}, ${96 + t * 0.5})`);
        grad.addColorStop(1, `rgb(${156 + t}, ${114 + t}, ${36 + t})`);
        ctx.fillStyle = grad;
        ctx.fillRect(px + 2, fy + 18, 124, 108);
        ctx.fillStyle = '#70511a';
        ctx.fillRect(px, fy, 4, 128);
      }
    }
    // Draw Parc1 (파크원) silver-blue diagrid glass + signature crimson structural columns on BOTTOM 512px (y: 512..1024)
    ctx.fillStyle = '#2d445c';
    ctx.fillRect(ox, oy + 512, TW, 512);
    for (let f = 0; f < 4; f++) {
      const fy = oy + 512 + f * 128;
      ctx.fillStyle = '#243547';
      ctx.fillRect(ox, fy, TW, 16);
      for (let b = 0; b < 4; b++) {
        const px = ox + b * 128;
        const grad = ctx.createLinearGradient(px, fy + 16, px, fy + 128);
        grad.addColorStop(0, '#5a7f9e');
        grad.addColorStop(0.5, '#86adc9');
        grad.addColorStop(1, '#3d5e7a');
        ctx.fillStyle = grad;
        ctx.fillRect(px + 2, fy + 16, 124, 110);
        ctx.fillStyle = '#cbd5e1';
        ctx.fillRect(px, fy, 3, 128);
      }
    }
    // Signature Parc1 vivid crimson vertical mega-columns!
    ctx.fillStyle = '#b91c1c';
    ctx.fillRect(ox + 16, oy + 512, 34, 512);
    ctx.fillRect(ox + TW - 50, oy + 512, 34, 512);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(ox + 22, oy + 512, 12, 512);
    ctx.fillRect(ox + TW - 44, oy + 512, 12, 512);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.flipY = false; // y=0 is top of canvas (row 0 = tiles 0..3)!
  tex.needsUpdate = true;
  return tex;
}

export class BuildingRenderer {
  readonly group = new THREE.Group();
  readonly data: BuildingFootprintData;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly chunkMeshes: THREE.Mesh[] = [];
  private readonly highlightGroup = new THREE.Group();
  private readonly badgeGroup = new THREE.Group();
  private readonly nightUniform = { value: 0.0 };
  private readonly twinUniform = { value: 0.0 };
  private readonly facadeAtlas: THREE.CanvasTexture;

  private constructor(data: BuildingFootprintData, maxAnisotropy: number) {
    this.data = data;
    this.facadeAtlas = createFacadeAtlas();
    this.facadeAtlas.anisotropy = Math.min(16, maxAnisotropy);

    this.material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.14,
      side: THREE.FrontSide,
    });

    const nightUniform = this.nightUniform;
    const twinUniform = this.twinUniform;
    const facadeAtlas = this.facadeAtlas;

    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uNight = nightUniform;
      shader.uniforms.uTwin = twinUniform;
      shader.uniforms.uFacadeAtlas = { value: facadeAtlas };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute vec2 aStyleDist;
          attribute float aWallH;
          varying vec2 vMetersUv;
          varying vec2 vStyleDist;
          varying float vNormalY;
          varying float vWallH;
          `
        )
        .replace(
          '#include <uv_vertex>',
          /* glsl */ `
          #include <uv_vertex>
          vMetersUv = uv;
          vStyleDist = aStyleDist;
          vNormalY = normal.y;
          vWallH = aWallH;
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uNight;
          uniform float uTwin;
          uniform sampler2D uFacadeAtlas;
          varying vec2 vMetersUv;
          varying vec2 vStyleDist;
          varying float vNormalY;
          varying float vWallH;

          float bHash(vec2 p) {
            vec2 q = floor(p);
            vec3 p3 = fract(vec3(q.xyx) * 0.1031);
            p3 += dot(p3, p3.yzx + 33.33);
            return fract((p3.x + p3.y) * p3.z);
          }

          vec3 sampleFacadeTile(float tileIdx, vec2 localMeters, vec2 tileSizeMeters, float subY0, float subY1) {
            float col = mod(tileIdx, 4.0);
            float row = floor(tileIdx / 4.0);
            vec2 uvTile = fract(localMeters / tileSizeMeters);
            // Inset slightly away from tile border to guarantee zero seam artifacts
            uvTile = uvTile * 0.992 + 0.004;
            float uSpan = 0.25;
            float vSpan = 0.5 * (subY1 - subY0);
            vec2 atlasUv = vec2(
              (col + uvTile.x) * 0.25,
              (row + subY0 + uvTile.y * (subY1 - subY0)) * 0.5
            );
            vec2 ddx = dFdx(localMeters / tileSizeMeters) * vec2(uSpan, vSpan) * 0.992;
            vec2 ddy = dFdy(localMeters / tileSizeMeters) * vec2(uSpan, vSpan) * 0.992;
            return textureGrad(uFacadeAtlas, atlasUv, ddx, ddy).rgb;
          }
          `
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          float bGlassMask = 0.0;
          if (uTwin > 0.5) {
            if (vStyleDist.y > 0.5 && vStyleDist.y < 1.5) {
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.72, 0.88), 0.55);
            } else if (vStyleDist.y > 1.5 && vStyleDist.y < 2.5) {
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.68, 0.25), 0.55);
            } else if (vStyleDist.y > 2.5) {
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.84, 0.62), 0.58);
            } else {
              diffuseColor.rgb = vec3(0.32, 0.39, 0.48);
            }
          } else if (vNormalY > 0.75 && vStyleDist.x < -0.8) {
            // Authentic Korean flat rooftops: concrete parapet wall + green/gray urethane waterproofing!
            float rVal = -vStyleDist.x - 1.0;
            float rStyle = floor(rVal + 0.001);
            float rSeed = fract(rVal);
            float edge = max(abs(vMetersUv.x), abs(vMetersUv.y));
            float isParapet = smoothstep(0.86, 0.91, edge);
            float innerRimShadow = smoothstep(0.79, 0.86, edge) * (1.0 - isParapet);
            float deckMask = 1.0 - isParapet;

            bool isUrethane = (rStyle < 0.5 || (rStyle > 4.5 && rStyle < 5.5) || (rStyle < 1.5 && rSeed < 0.56));
            vec3 parapetCol = mix(diffuseColor.rgb * 1.08, vec3(0.76, 0.75, 0.72), 0.35);
            vec3 deckCol = diffuseColor.rgb;
            if (isUrethane) {
              vec3 greenUre = mix(vec3(0.18, 0.45, 0.32), vec3(0.25, 0.52, 0.38), rSeed);
              vec3 grayUre = vec3(0.39, 0.43, 0.46);
              deckCol = (rSeed > 0.76) ? grayUre : greenUre;
              float joint = smoothstep(0.94, 0.98, abs(fract(vMetersUv.x * 3.0) - 0.5) * 2.0)
                + smoothstep(0.94, 0.98, abs(fract(vMetersUv.y * 3.0) - 0.5) * 2.0);
              deckCol *= mix(1.0, 0.88, clamp(joint, 0.0, 1.0) * 0.65);
            } else if (rStyle > 5.5 && rStyle < 6.5) {
              // Premium brand apartment rooftop: crisp slate stone deck + central core green pad
              deckCol = mix(vec3(0.45, 0.47, 0.50), vec3(0.24, 0.42, 0.36), step(max(abs(vMetersUv.x), abs(vMetersUv.y)), 0.36) * 0.45);
            } else {
              float paver = smoothstep(0.91, 0.97, abs(fract(vMetersUv.x * 4.5) - 0.5) * 2.0)
                + smoothstep(0.91, 0.97, abs(fract(vMetersUv.y * 4.5) - 0.5) * 2.0);
              deckCol = mix(diffuseColor.rgb * 0.96, vec3(0.55, 0.57, 0.60), 0.3);
              deckCol *= mix(1.0, 0.88, clamp(paver, 0.0, 1.0) * 0.5);
            }
            diffuseColor.rgb = mix(deckCol, parapetCol, isParapet);
            diffuseColor.rgb *= mix(1.0, 0.74, innerRimShadow * deckMask);
          }

          if (vNormalY < 0.5 && vStyleDist.x >= 0.0 && uTwin < 0.5) {
            float styleId = floor(vStyleDist.x + 0.001);
            float bSeed = fract(vStyleDist.x);
            vec2 tileSize = (styleId > 6.5)
              ? vec2(14.0, 16.0)
              : (styleId > 5.5)
                ? vec2(9.2, 12.2)
                : (styleId > 1.5 && styleId < 2.5)
                  ? vec2(10.0, 15.2)
                  : (styleId > 2.5 && styleId < 3.5)
                    ? vec2(10.8, 12.4)
                    : vec2(7.0, 12.8);

            // Sample high-resolution 2048x2048 PBR architectural atlas with textureGrad()!
            vec3 texCol;
            if (styleId > 6.5) {
              // Style 7: 63 Square gold (top half 0..0.5) vs Parc1 crimson+silver (bottom half 0.5..1.0)
              float sub0 = bSeed < 0.5 ? 0.0 : 0.5;
              float sub1 = bSeed < 0.5 ? 0.5 : 1.0;
              texCol = sampleFacadeTile(7.0, vMetersUv, tileSize, sub0, sub1);
              diffuseColor.rgb = texCol;
              bGlassMask = 0.90;
            } else {
              texCol = sampleFacadeTile(clamp(styleId, 0.0, 6.0), vMetersUv, tileSize, 0.0, 1.0);
              diffuseColor.rgb = mix(texCol, texCol * diffuseColor.rgb * 1.15, (styleId > 5.5) ? 0.25 : 0.55);
              float lum = dot(texCol, vec3(0.299, 0.587, 0.114));
              bGlassMask = smoothstep(0.55, 0.20, lum) * ((styleId > 1.5 && styleId < 2.5) ? 0.92 : (styleId > 5.5) ? 0.85 : 0.62);
            }

            // 1F Commercial Storefront show-window & striped awning
            if (styleId >= 0.5 && styleId <= 1.5 && vMetersUv.y < 4.05) {
              if (vMetersUv.y >= 0.32 && vMetersUv.y <= 3.55) {
                float pane = step(0.08, fract(vMetersUv.x / 2.8)) * step(fract(vMetersUv.x / 2.8), 0.92);
                vec3 sGlass = mix(vec3(0.11, 0.16, 0.24), vec3(0.58, 0.48, 0.34), bHash(vec2(floor(vMetersUv.x / 2.8), bSeed * 20.0)) * 0.45);
                diffuseColor.rgb = mix(vec3(0.16, 0.18, 0.21), sGlass, pane);
                bGlassMask = pane * 0.90;
              } else if (vMetersUv.y > 3.55) {
                float stripe = step(0.5, fract(vMetersUv.x / 0.9));
                vec3 awnA = mix(vec3(0.11, 0.28, 0.48), vec3(0.58, 0.18, 0.15), step(0.5, bSeed));
                diffuseColor.rgb = mix(awnA, vec3(0.92, 0.90, 0.86), stripe * 0.38);
              }
            }

            // Villa ground-floor piloti parking recess
            if (styleId < 0.5 && bSeed > 0.46 && vMetersUv.y < 3.0) {
              float col = step(0.84, fract(vMetersUv.x / 3.8));
              diffuseColor.rgb = mix(vec3(0.16, 0.17, 0.19), vec3(0.60, 0.58, 0.56), col);
              bGlassMask = 0.0;
            }

            // Architectural Crown / Brand Accent Trim near roofline (Raemian emerald-teal band & skyscraper louver!)
            float distFromTop = vWallH - vMetersUv.y;
            if (vWallH >= 24.0 && distFromTop >= 0.0 && distFromTop <= 5.2) {
              if (styleId > 5.5 && styleId < 6.5) {
                // Raemian / premium apartment upper stone crown + teal/gold horizontal trim
                vec3 crownTone = mix(vec3(0.90, 0.87, 0.81), vec3(0.16, 0.44, 0.42), step(3.5, distFromTop) * step(distFromTop, 4.4));
                diffuseColor.rgb = mix(diffuseColor.rgb, crownTone, 0.82);
              } else if (styleId > 1.5 && styleId < 2.5) {
                // Office tower dark mechanical crown louver
                float lv = step(0.5, fract(vMetersUv.y * 2.5));
                diffuseColor.rgb = mix(vec3(0.15, 0.20, 0.26), vec3(0.28, 0.34, 0.40), lv * 0.55);
              }
            }

            // Ground ambient occlusion
            float ao = clamp(vMetersUv.y / 8.5, 0.68, 1.0);
            diffuseColor.rgb *= ao;
          }
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          #include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, 0.20, bGlassMask);
          `
        )
        .replace(
          '#include <metalnessmap_fragment>',
          /* glsl */ `
          #include <metalnessmap_fragment>
          metalnessFactor = mix(metalnessFactor, 0.46, bGlassMask);
          `
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `
          #include <emissivemap_fragment>
          if (uNight > 0.01 && vNormalY < 0.5 && vStyleDist.x >= 0.0) {
            float styleId = floor(vStyleDist.x + 0.001);
            float bSeed = fract(vStyleDist.x);
            float floorH = (styleId >= 1.5 && styleId <= 2.5) ? 3.8 : (styleId > 5.5 && styleId < 6.5) ? 3.05 : 3.2;
            float bayW = (styleId >= 1.5 && styleId <= 2.5) ? 2.5 : (styleId > 5.5 && styleId < 6.5) ? 4.6 : 3.5;

            if (styleId >= 0.5 && styleId <= 1.5 && vMetersUv.y >= 0.35 && vMetersUv.y <= 3.55) {
              float pane = step(0.10, fract(vMetersUv.x / 2.8)) * step(fract(vMetersUv.x / 2.8), 0.90);
              float shopLit = step(0.22, bHash(vec2(floor(vMetersUv.x / 2.8), bSeed * 43.0)));
              vec3 shopGlow = mix(vec3(1.0, 0.85, 0.58), vec3(0.88, 0.95, 1.0), bHash(vec2(bSeed * 19.0, 3.1)));
              totalEmissiveRadiance += shopGlow * pane * shopLit * uNight * 1.15;
            } else {
              vec2 cell = floor(vec2(vMetersUv.x / bayW, vMetersUv.y / floorH));
              vec2 f = fract(vec2(vMetersUv.x / bayW, vMetersUv.y / floorH));
              float winPadX = (styleId >= 1.5 && styleId <= 2.5 || styleId > 5.5) ? 0.14 : 0.22;
              float winPadY = (styleId >= 1.5 && styleId <= 2.5 || styleId > 5.5) ? 0.20 : 0.26;
              float isWin = step(winPadX, f.x) * step(f.x, 1.0 - winPadX) * step(winPadY, f.y) * step(f.y, 1.0 - winPadY) * step(3.2, vMetersUv.y);
              float litProb = (styleId >= 1.5 && styleId <= 2.5 || styleId > 6.5) ? 0.44 : (styleId > 5.5) ? 0.38 : 0.30;
              float r = bHash(cell + vec2(bSeed * 100.0, bSeed * 57.0));
              float isLit = step(1.0 - litProb, r);
              vec3 warm = mix(vec3(1.0, 0.80, 0.46), vec3(0.75, 0.88, 1.0), bHash(cell * 1.7 + bSeed));
              totalEmissiveRadiance += warm * isWin * isLit * uNight * 1.32;
            }
          }
          `
        );
    };

    this.group.add(this.badgeGroup, this.highlightGroup);
  }

  static async create(
    meta: WorldMeta,
    data: BuildingFootprintData,
    maxAnisotropy: number,
    onProgress?: (doneChunks: number, totalChunks: number) => void,
    yieldFrame?: () => Promise<void>
  ): Promise<BuildingRenderer> {
    const renderer = new BuildingRenderer(data, maxAnisotropy);
    const gridN = 8;
    const totalChunks = gridN * gridN;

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

    let capVerts = 65536;
    let capIdx = 131072;
    let posS = new Float32Array(capVerts * 3);
    let nrmS = new Float32Array(capVerts * 3);
    let uvS = new Float32Array(capVerts * 2);
    let colS = new Uint8Array(capVerts * 3);
    let styS = new Float32Array(capVerts * 2);
    let wallHS = new Float32Array(capVerts);
    let idxS = new Uint32Array(capIdx);

    const ensureCap = (needV: number, needI: number) => {
      if (vCur + needV > capVerts) {
        const nextCap = Math.max(Math.ceil(capVerts * 1.6), vCur + needV);
        const np = new Float32Array(nextCap * 3); np.set(posS); posS = np;
        const nn = new Float32Array(nextCap * 3); nn.set(nrmS); nrmS = nn;
        const nu = new Float32Array(nextCap * 2); nu.set(uvS); uvS = nu;
        const nc = new Uint8Array(nextCap * 3); nc.set(colS); colS = nc;
        const ns = new Float32Array(nextCap * 2); ns.set(styS); styS = ns;
        const nw = new Float32Array(nextCap); nw.set(wallHS); wallHS = nw;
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
      st: number, pd: number, wallH: number
    ) => {
      const p3 = vCur * 3;
      const p2 = vCur * 2;
      posS[p3] = x; posS[p3 + 1] = y; posS[p3 + 2] = z;
      nrmS[p3] = nx; nrmS[p3 + 1] = ny; nrmS[p3 + 2] = nz;
      colS[p3] = cr; colS[p3 + 1] = cg; colS[p3 + 2] = cb;
      uvS[p2] = u; uvS[p2 + 1] = v;
      styS[p2] = st; styS[p2 + 1] = pd;
      wallHS[vCur] = wallH;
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
      let b0 = pushVert(x0, y0, z1, 0, 0, 1, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x1, y0, z1, 0, 0, 1, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x1, y1, z1, 0, 0, 1, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x0, y1, z1, 0, 0, 1, 0, 0, cr, cg, cb, -0.25, pd, 0);
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 2; idxS[iCur++] = b0 + 3;
      b0 = pushVert(x1, y0, z0, 0, 0, -1, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x0, y0, z0, 0, 0, -1, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x0, y1, z0, 0, 0, -1, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x1, y1, z0, 0, 0, -1, 0, 0, cr, cg, cb, -0.25, pd, 0);
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 2; idxS[iCur++] = b0 + 3;
      b0 = pushVert(x1, y0, z1, 1, 0, 0, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x1, y0, z0, 1, 0, 0, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x1, y1, z0, 1, 0, 0, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x1, y1, z1, 1, 0, 0, 0, 0, cr, cg, cb, -0.25, pd, 0);
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 2; idxS[iCur++] = b0 + 3;
      b0 = pushVert(x0, y0, z0, -1, 0, 0, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x0, y0, z1, -1, 0, 0, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x0, y1, z1, -1, 0, 0, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x0, y1, z0, -1, 0, 0, 0, 0, cr, cg, cb, -0.25, pd, 0);
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
      idxS[iCur++] = b0; idxS[iCur++] = b0 + 2; idxS[iCur++] = b0 + 3;
      b0 = pushVert(x0, y1, z1, 0, 1, 0, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x1, y1, z1, 0, 1, 0, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x1, y1, z0, 0, 1, 0, 0, 0, cr, cg, cb, -0.25, pd, 0);
      pushVert(x0, y1, z0, 0, 1, 0, 0, 0, cr, cg, cb, -0.25, pd, 0);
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
          cx += x; cz += z;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
          flatCoords.push(x, z);
        }
        cx /= vCount;
        cz /= vCount;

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
          style === 7 ? PALETTE_OFFICE
            : style === 6 ? PALETTE_PREM_APT
              : style === 2 ? PALETTE_OFFICE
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
        const packedDist = dist === 1 ? 1.0 : dist === 2 ? 2.0 : dist === 3 ? 3.0 : 0.0;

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
          const b0 = pushVert(x1, baseY, z1, nx, 0, nz, 0, 0, wallR, wallG, wallB, encodedStyle, packedDist, height);
          pushVert(x2, baseY, z2, nx, 0, nz, len, 0, wallR, wallG, wallB, encodedStyle, packedDist, height);
          pushVert(x2, topY, z2, nx, 0, nz, len, height, wallR, wallG, wallB, encodedStyle, packedDist, height);
          pushVert(x1, topY, z1, nx, 0, nz, 0, height, wallR, wallG, wallB, encodedStyle, packedDist, height);
          idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
          idxS[iCur++] = b0; idxS[iCur++] = b0 + 2; idxS[iCur++] = b0 + 3;
        }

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
              const b0 = pushVert(x1, topY, z1, rnx / rl, rny / rl, rnz / rl, 0, 0, rr, rg, rb, -0.25, packedDist, 0);
              pushVert(cx, topY + ridgeH, cz, rnx / rl, rny / rl, rnz / rl, 0, 0, rr, rg, rb, -0.25, packedDist, 0);
              pushVert(x2, topY, z2, rnx / rl, rny / rl, rnz / rl, 0, 0, rr, rg, rb, -0.25, packedDist, 0);
              idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
            } else {
              const b0 = pushVert(x1, topY, z1, rnx / rl, rny / rl, rnz / rl, 0, 0, rr, rg, rb, -0.25, packedDist, 0);
              pushVert(x2, topY, z2, rnx / rl, rny / rl, rnz / rl, 0, 0, rr, rg, rb, -0.25, packedDist, 0);
              pushVert(cx, topY + ridgeH, cz, rnx / rl, rny / rl, rnz / rl, 0, 0, rr, rg, rb, -0.25, packedDist, 0);
              idxS[iCur++] = b0; idxS[iCur++] = b0 + 1; idxS[iCur++] = b0 + 2;
            }
          }
        } else {
          const roofMul = style === 2 ? 0.80 : style === 0 ? 0.84 : 0.90;
          const rr = Math.min(255, Math.round(br * roofMul));
          const rg = Math.min(255, Math.round(bg * roofMul));
          const rb = Math.min(255, Math.round(bb * roofMul));
          const halfX = Math.max(2.0, (maxX - minX) * 0.5);
          const halfZ = Math.max(2.0, (maxZ - minZ) * 0.5);
          const roofStyleTag = -(style + 1.0 + seed * 0.99);
          const indices = earcut(flatCoords);
          ensureCap(vCount, indices.length);
          const baseVert = vCur;
          for (let j = 0; j < vCount; j++) {
            const fx = flatCoords[j * 2];
            const fz = flatCoords[j * 2 + 1];
            pushVert(
              fx, topY, fz,
              0, 1, 0,
              (fx - cx) / halfX, (fz - cz) / halfZ,
              rr, rg, rb, roofStyleTag, packedDist, 0
            );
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

          if (roofType === 2 && height >= 26 && areaApprox >= 150 && style !== 7) {
            const hw = Math.min(4.0, Math.max(2.0, (maxX - minX) * 0.14));
            const hd = Math.min(4.0, Math.max(2.0, (maxZ - minZ) * 0.14));
            const ph = Math.min(4.2, Math.max(2.4, height * 0.048));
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
        geom.setAttribute('aWallH', new THREE.BufferAttribute(wallHS.slice(0, vCur), 1));
        geom.setIndex(new THREE.BufferAttribute(idxS.slice(0, iCur), 1));

        const bb = new THREE.Box3(
          new THREE.Vector3(cMinX, cMinY, cMinZ),
          new THREE.Vector3(cMaxX, cMaxY, cMaxZ)
        );
        geom.boundingBox = bb;
        geom.boundingSphere = bb.getBoundingSphere(new THREE.Sphere());

        const mesh = new THREE.Mesh(geom, renderer.material);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        renderer.chunkMeshes.push(mesh);
        renderer.group.add(mesh);
      }

      if (yieldFrame && performance.now() - sliceStart >= 24) {
        onProgress?.(ck + 1, totalChunks);
        await yieldFrame();
        sliceStart = performance.now();
      }
    }

    onProgress?.(totalChunks, totalChunks);
    return renderer;
  }

  /**
   * Renders crisp 3D Korean apartment upper-wall brand & dong-number badges (e.g. "래미안 101", "시범 12", "자이 103")
   * in ONE single draw call (up to 256 buildings x 2 longest street-facing walls!).
   */
  setBuildingNames(sm: StoresAndMeta) {
    while (this.badgeGroup.children.length > 0) {
      const m = this.badgeGroup.children.pop() as THREE.Mesh;
      m.geometry?.dispose();
    }

    const targets: { bIdx: number; brand: string; dong: string; accent: string; bg: string; fg: string }[] = [];
    for (let i = 0; i < this.data.count; i++) {
      const st = this.data.styleType[i];
      if (st !== 3 && st !== 6) continue;
      const h = this.data.topY[i] - this.data.baseY[i];
      if (h < 28) continue;
      const nm = sm.bName[i] || '';
      if (!nm) continue;
      const mDong = nm.match(/(\d{1,4})동/);
      if (!mDong) continue;

      let brand = nm.replace(/\s*\d{1,4}동.*$/, '').replace(/아파트$/, '').trim();
      if (!brand || brand.length > 10) brand = brand.slice(0, 8);
      let accent = '#334155', bg = 'rgba(244,242,238,0.92)', fg = '#1e293b';
      if (brand.includes('래미안')) { accent = '#0d9488'; bg = '#f3f1ec'; fg = '#0f3d3e'; }
      else if (brand.includes('자이') || brand.includes('Xi')) { accent = '#1d4ed8'; bg = '#f1f5f9'; fg = '#1e3a8a'; }
      else if (brand.includes('아크로') || brand.includes('푸르지오')) { accent = '#047857'; bg = '#f2f0ea'; fg = '#064e3b'; }
      else if (brand.includes('브라이튼') || brand.includes('첼리투스')) { accent = '#b45309'; bg = '#f8f5ef'; fg = '#451a03'; }
      targets.push({ bIdx: i, brand, dong: mDong[1], accent, bg, fg });
    }

    // Prioritize Raemian Twin Park & Yeouido/landmark high-rises first!
    targets.sort((a, b) => {
      const pa = a.brand.includes('래미안트윈파크') ? 0 : a.brand.includes('래미안') || a.brand.includes('브라이튼') || a.brand.includes('시범') ? 1 : 2;
      const pb = b.brand.includes('래미안트윈파크') ? 0 : b.brand.includes('래미안') || b.brand.includes('브라이튼') || b.brand.includes('시범') ? 1 : 2;
      return pa - pb || (this.data.topY[b.bIdx] - this.data.topY[a.bIdx]);
    });
    const picked = targets.slice(0, 256);
    if (picked.length === 0) return;

    const COLS = 16, ROWS = 16, SW = 128, SH = 64;
    const canvas = document.createElement('canvas');
    canvas.width = COLS * SW;
    canvas.height = ROWS * SH;
    const ctx = canvas.getContext('2d')!;

    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    let vCur = 0;

    const verts = this.data.vertices;
    for (let slot = 0; slot < picked.length; slot++) {
      const t = picked[slot];
      const col = slot % COLS;
      const row = Math.floor(slot / COLS);
      const ox = col * SW, oy = row * SH;

      ctx.fillStyle = t.bg;
      ctx.fillRect(ox, oy, SW, SH);
      // Iconic brand accent stripe
      ctx.fillStyle = t.accent;
      ctx.fillRect(ox, oy, SW, 10);
      ctx.fillRect(ox, oy + SH - 4, SW, 4);
      ctx.font = 'bold 16px "Malgun Gothic", "Apple SD Gothic Neo", sans-serif';
      ctx.fillStyle = t.accent;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const dispBrand = t.brand.replace('트윈파크', '');
      ctx.fillText(dispBrand, ox + SW * 0.5, oy + 24);
      ctx.font = '900 28px "Malgun Gothic", "Apple SD Gothic Neo", sans-serif';
      ctx.fillStyle = t.fg;
      ctx.fillText(t.dong, ox + SW * 0.5, oy + 46);

      // Find up to 2 longest outer edges facing outward
      const vStart = this.data.vStart[t.bIdx];
      const vCount = this.data.vCount[t.bIdx];
      const edges: { x1: number; z1: number; x2: number; z2: number; len: number; nx: number; nz: number }[] = [];
      let signed = 0;
      for (let j = 0; j < vCount; j++) {
        const jn = (j + 1) % vCount;
        const x1 = verts[(vStart + j) * 2], z1 = verts[(vStart + j) * 2 + 1];
        const x2 = verts[(vStart + jn) * 2], z2 = verts[(vStart + jn) * 2 + 1];
        signed += x1 * z2 - x2 * z1;
      }
      const ccw = signed <= 0;
      for (let j = 0; j < vCount; j++) {
        const jn = (j + 1) % vCount;
        const x1 = verts[(vStart + j) * 2], z1 = verts[(vStart + j) * 2 + 1];
        const x2 = verts[(vStart + jn) * 2], z2 = verts[(vStart + jn) * 2 + 1];
        const dx = x2 - x1, dz = z2 - z1;
        const len = Math.hypot(dx, dz);
        if (len >= 5.5) {
          const nx = ccw ? -dz / len : dz / len;
          const nz = ccw ? dx / len : -dx / len;
          edges.push({ x1, z1, x2, z2, len, nx, nz });
        }
      }
      // Pick outermost protruding edge in each cardinal quadrant (N, S, E, W) so cross-shaped towers always show badges on outer arm tips!
      let cx = 0, cz = 0;
      for (let j = 0; j < vCount; j++) {
        cx += verts[(vStart + j) * 2];
        cz += verts[(vStart + j) * 2 + 1];
      }
      cx /= vCount;
      cz /= vCount;
      const scored = edges.map((ed) => {
        const emx = (ed.x1 + ed.x2) * 0.5;
        const emz = (ed.z1 + ed.z2) * 0.5;
        const outwardDist = (emx - cx) * ed.nx + (emz - cz) * ed.nz;
        return { ...ed, score: ed.len * 0.5 + outwardDist * 1.4 };
      });
      scored.sort((a, b) => b.score - a.score);

      const chosenEdges: typeof edges = [];
      for (const ed of scored) {
        if (chosenEdges.length >= 4) break;
        const distinct = chosenEdges.every((c) => c.nx * ed.nx + c.nz * ed.nz < 0.45);
        if (distinct) chosenEdges.push(ed);
      }

      const topY = this.data.topY[t.bIdx];
      const cy = topY - 12.0;
      const bw = 9.2, bh = 4.6;
      const u0 = (col * SW + 1) / canvas.width;
      const u1 = ((col + 1) * SW - 1) / canvas.width;
      const v0 = (row * SH + 1) / canvas.height;
      const v1 = ((row + 1) * SH - 1) / canvas.height;

      for (const ed of chosenEdges) {
        const mx = (ed.x1 + ed.x2) * 0.5 + ed.nx * 0.75;
        const mz = (ed.z1 + ed.z2) * 0.5 + ed.nz * 0.75;
        const rx = ed.nz * (bw * 0.5);
        const rz = -ed.nx * (bw * 0.5);
        const y0 = cy - bh * 0.5;
        const y1 = cy + bh * 0.5;
        const b0 = vCur;
        pos.push(
          mx - rx, y0, mz - rz,
          mx + rx, y0, mz + rz,
          mx + rx, y1, mz + rz,
          mx - rx, y1, mz - rz
        );
        uv.push(u0, v1, u1, v1, u1, v0, u0, v0);
        idx.push(b0, b0 + 1, b0 + 2, b0, b0 + 2, b0 + 3);
        vCur += 4;
      }
    }

    if (vCur === 0) return;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.anisotropy = 4;
    tex.needsUpdate = true;

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geom.setIndex(idx);
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    this.badgeGroup.add(new THREE.Mesh(geom, mat));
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
