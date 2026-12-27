import * as THREE from 'three';
import { formatFloorLabel, StoresAndMeta, ThemeId } from './constants';

const ATLAS_COLS = 8;
const SLOT_W = 256;
const SLOT_H = 64;
const CELL_SIZE = 45;
const SIGN_FONT_FAMILY = "'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif";

function packCellKey(gx: number, gz: number): number {
  return ((gz + 2048) << 12) | ((gx + 2048) & 0xfff);
}

function getBrandStyle(name: string, fallbackBg: string, fallbackFg: string): { bg: string; fg: string; badge?: string } {
  if (/^CU\b|씨유/i.test(name)) return { bg: '#652c91', fg: '#b8e900', badge: '24' };
  if (/GS25|지에스25/i.test(name)) return { bg: '#0070ba', fg: '#ffffff', badge: '24' };
  if (/세븐일레븐|7-ELEVEN/i.test(name)) return { bg: '#008163', fg: '#ffeed9', badge: '24' };
  if (/이마트24/i.test(name)) return { bg: '#f5b400', fg: '#1e293b', badge: '24' };
  if (/스타벅스|STARBUCKS/i.test(name)) return { bg: '#006241', fg: '#f8fafc', badge: '★' };
  if (/메가엠지씨|메가커피|컴포즈커피|더벤티/i.test(name)) return { bg: '#facc15', fg: '#111827', badge: '☕' };
  if (/빽다방/i.test(name)) return { bg: '#023e8a', fg: '#fde047', badge: '☕' };
  if (/이디야/i.test(name)) return { bg: '#1d4ed8', fg: '#ffffff', badge: '☕' };
  if (/투썸플레이스|할리스/i.test(name)) return { bg: '#b91c1c', fg: '#ffffff', badge: '☕' };
  if (/약국/.test(name)) return { bg: '#059669', fg: '#ffffff', badge: '약' };
  if (/치과|의원|병원|한의원|내과|소아과|이비인후과|피부과|안과|정형외과/.test(name)) {
    return { bg: '#0284c7', fg: '#f0f9ff', badge: '+' };
  }
  if (/파리바게뜨|뚜레쥬르/.test(name)) return { bg: '#1e3a8a', fg: '#fef08a', badge: '빵' };
  if (/올리브영/.test(name)) return { bg: '#84cc16', fg: '#14532d' };
  if (/다이소/.test(name)) return { bg: '#dc2626', fg: '#ffffff' };
  if (/국민은행|신한은행|우리은행|하나은행|농협/.test(name)) return { bg: '#1e40af', fg: '#f8fafc' };
  if (/부동산|공인중개/.test(name)) return { bg: '#0f766e', fg: '#fefce8' };
  return { bg: fallbackBg, fg: fallbackFg };
}

export class SignboardManager {
  readonly group = new THREE.Group();
  private readonly data: StoresAndMeta;
  private readonly spatialGrid = new Map<number, number[]>();
  private readonly bldToStores = new Map<number, number[]>();

  private readonly atlasRows: number;
  private readonly maxQuads: number;
  private readonly mesh: THREE.Mesh;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly geom: THREE.BufferGeometry;
  private readonly mat: THREE.MeshBasicMaterial;

  private readonly atlasCanvas: HTMLCanvasElement;
  private readonly atlasCtx: CanvasRenderingContext2D;
  private readonly atlasTex: THREE.CanvasTexture;

  private readonly storeToSlot = new Map<number, number>();
  private readonly slotToStore: Int32Array;
  private readonly slotLastUsed: Int32Array;
  private frameTick = 0;

  private enabled = true;
  private lastRefreshX = Infinity;
  private lastRefreshY = Infinity;
  private lastRefreshZ = Infinity;
  private lastRefreshTime = -10;
  private lastLabelTime = -10;
  private visibleCount = 0;

  private readonly labelLayer: HTMLElement;
  private readonly labelEls: { el: HTMLElement; storeIdx: number }[] = [];
  private readonly onSelectStoreBuilding: (bIdx: number, sIdx: number) => void;

  constructor(
    data: StoresAndMeta,
    isMobile: boolean,
    lowSpec: boolean,
    onSelectStoreBuilding: (bIdx: number, sIdx: number) => void
  ) {
    this.data = data;
    this.atlasRows = lowSpec || isMobile ? 16 : 32; // 8MB atlas on eco/mobile vs 16MB on high desktop
    this.maxQuads = isMobile ? 84 : lowSpec ? 112 : 168;
    this.onSelectStoreBuilding = onSelectStoreBuilding;

    const totalSlots = ATLAS_COLS * this.atlasRows;
    this.slotToStore = new Int32Array(totalSlots).fill(-1);
    this.slotLastUsed = new Int32Array(totalSlots);

    // Index all 45k+ stores into integer-keyed 45m spatial hash AND bIdx -> store[] map
    const count = data.sName.length;
    for (let i = 0; i < count; i++) {
      const gx = Math.floor(data.sX[i] / CELL_SIZE);
      const gz = Math.floor(data.sZ[i] / CELL_SIZE);
      const key = packCellKey(gx, gz);
      let arr = this.spatialGrid.get(key);
      if (!arr) { arr = []; this.spatialGrid.set(key, arr); }
      arr.push(i);

      const bi = data.sBld[i];
      if (bi >= 0) {
        let barr = this.bldToStores.get(bi);
        if (!barr) { barr = []; this.bldToStores.set(bi, barr); }
        barr.push(i);
      }
    }

    this.atlasCanvas = document.createElement('canvas');
    this.atlasCanvas.width = ATLAS_COLS * SLOT_W;
    this.atlasCanvas.height = this.atlasRows * SLOT_H;
    this.atlasCtx = this.atlasCanvas.getContext('2d')!;
    this.atlasCtx.fillStyle = '#0f172a';
    this.atlasCtx.fillRect(0, 0, this.atlasCanvas.width, this.atlasCanvas.height);

    this.atlasTex = new THREE.CanvasTexture(this.atlasCanvas);
    this.atlasTex.colorSpace = THREE.SRGBColorSpace;
    this.atlasTex.minFilter = THREE.LinearFilter;
    this.atlasTex.magFilter = THREE.LinearFilter;
    this.atlasTex.flipY = false;

    // Single dynamic mesh for horizontal wall signs + double-sided projecting blade signs (1 draw call!)
    const maxVerts = this.maxQuads * 18;
    const posArr = new Float32Array(maxVerts * 3);
    const uvArr = new Float32Array(maxVerts * 2);
    this.posAttr = new THREE.BufferAttribute(posArr, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvAttr = new THREE.BufferAttribute(uvArr, 2);
    this.uvAttr.setUsage(THREE.DynamicDrawUsage);

    this.geom = new THREE.BufferGeometry();
    this.geom.setAttribute('position', this.posAttr);
    this.geom.setAttribute('uv', this.uvAttr);
    this.geom.setDrawRange(0, 0);

    this.mat = new THREE.MeshBasicMaterial({
      map: this.atlasTex,
      side: THREE.FrontSide,
      transparent: false,
    });
    this.mesh = new THREE.Mesh(this.geom, this.mat);
    this.mesh.frustumCulled = false;
    this.group.add(this.mesh);

    this.labelLayer = document.getElementById('store-label-layer')!;
    this.labelLayer.innerHTML = '';
    for (let i = 0; i < 8; i++) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'store-micro-label hidden';
      const entry = { el, storeIdx: -1 };
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (entry.storeIdx >= 0) {
          this.onSelectStoreBuilding(this.data.sBld[entry.storeIdx], entry.storeIdx);
        }
      });
      this.labelLayer.appendChild(el);
      this.labelEls.push(entry);
    }
  }

  getStoresForBuilding(bIdx: number): number[] {
    return this.bldToStores.get(bIdx) || [];
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    this.mesh.visible = on;
    this.labelLayer.style.display = on ? 'block' : 'none';
    if (!on) this.geom.setDrawRange(0, 0);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  applyTheme(theme: ThemeId) {
    if (theme === 'night') {
      this.mat.color.setHex(0xffffff);
    } else if (theme === 'sunset') {
      this.mat.color.setHex(0xfff1dc);
    } else {
      this.mat.color.setHex(0xf4f6f9);
    }
  }

  private drawSignSlot(slotIdx: number, storeIdx: number) {
    const col = slotIdx % ATLAS_COLS;
    const row = Math.floor(slotIdx / ATLAS_COLS);
    const ox = col * SLOT_W;
    const oy = row * SLOT_H;
    const ctx = this.atlasCtx;

    const rawName = this.data.sName[storeIdx];
    const cat = this.data.cats[this.data.sCat[storeIdx]] || { name: '상가', bg: '#1e293b', fg: '#f8fafc' };
    const st = getBrandStyle(rawName, cat.bg, cat.fg);
    const fl = formatFloorLabel(this.data.sFloor[storeIdx]);

    ctx.fillStyle = st.bg;
    ctx.fillRect(ox, oy, SLOT_W, SLOT_H);

    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 3;
    ctx.strokeRect(ox + 2, oy + 2, SLOT_W - 4, SLOT_H - 4);

    const badgeW = st.badge ? 46 : 38;
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.fillRect(ox + 5, oy + 5, badgeW, SLOT_H - 10);
    ctx.fillStyle = st.fg;
    ctx.font = `bold 20px ${SIGN_FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(st.badge || fl, ox + 5 + badgeW * 0.5, oy + SLOT_H * 0.5 + 1);

    // Single measureText at 26px + direct proportional fit (zero loop!)
    const maxTextW = SLOT_W - badgeW - 22;
    const dispName = rawName.length > 13 ? rawName.slice(0, 12) + '…' : rawName;
    ctx.font = `800 26px ${SIGN_FONT_FAMILY}`;
    const measuredW = ctx.measureText(dispName).width;
    if (measuredW > maxTextW) {
      const scaled = Math.max(15, Math.floor(26 * (maxTextW / measuredW)));
      ctx.font = `800 ${scaled}px ${SIGN_FONT_FAMILY}`;
    }
    ctx.fillStyle = st.fg;
    ctx.textAlign = 'left';
    ctx.fillText(dispName, ox + badgeW + 13, oy + (st.badge ? SLOT_H * 0.44 : SLOT_H * 0.52));

    if (st.badge) {
      ctx.font = `bold 12px ${SIGN_FONT_FAMILY}`;
      ctx.fillStyle = 'rgba(255,255,255,0.82)';
      ctx.fillText(`${fl} · ${cat.name}`, ox + badgeW + 13, oy + SLOT_H - 12);
    }
  }

  private ensureSlot(storeIdx: number): { slot: number; dirty: boolean } {
    const existing = this.storeToSlot.get(storeIdx);
    if (existing !== undefined) {
      this.slotLastUsed[existing] = this.frameTick;
      return { slot: existing, dirty: false };
    }
    const totalSlots = ATLAS_COLS * this.atlasRows;
    let bestSlot = 0;
    let bestTick = Infinity;
    for (let s = 0; s < totalSlots; s++) {
      if (this.slotToStore[s] === -1) {
        bestSlot = s;
        break;
      }
      if (this.slotLastUsed[s] < bestTick) {
        bestTick = this.slotLastUsed[s];
        bestSlot = s;
      }
    }
    const oldStore = this.slotToStore[bestSlot];
    if (oldStore >= 0) this.storeToSlot.delete(oldStore);
    this.slotToStore[bestSlot] = storeIdx;
    this.storeToSlot.set(storeIdx, bestSlot);
    this.slotLastUsed[bestSlot] = this.frameTick;
    this.drawSignSlot(bestSlot, storeIdx);
    return { slot: bestSlot, dirty: true };
  }

  update(
    elapsedSec: number,
    px: number,
    py: number,
    pz: number,
    camera: THREE.PerspectiveCamera,
    isFlight: boolean
  ) {
    if (!this.enabled) return;

    const moved = Math.hypot(px - this.lastRefreshX, pz - this.lastRefreshZ, (py - this.lastRefreshY) * 0.5);
    const radius = isFlight ? 140 : 95;
    const hideHigh = isFlight && py > 210;

    if (hideHigh) {
      this.geom.setDrawRange(0, 0);
      this.labelEls.forEach((l) => l.el.classList.add('hidden'));
      return;
    }

    if (moved > 8 || elapsedSec - this.lastRefreshTime > 0.35) {
      this.lastRefreshX = px;
      this.lastRefreshY = py;
      this.lastRefreshZ = pz;
      this.lastRefreshTime = elapsedSec;
      this.frameTick++;

      const gx0 = Math.floor((px - radius) / CELL_SIZE);
      const gx1 = Math.floor((px + radius) / CELL_SIZE);
      const gz0 = Math.floor((pz - radius) / CELL_SIZE);
      const gz1 = Math.floor((pz + radius) / CELL_SIZE);
      const r2 = radius * radius;
      const candidates: { idx: number; d2: number }[] = [];

      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const arr = this.spatialGrid.get(packCellKey(gx, gz));
          if (!arr) continue;
          for (let i = 0; i < arr.length; i++) {
            const idx = arr[i];
            const dx = this.data.sX[idx] - px;
            const dz = this.data.sZ[idx] - pz;
            const d2 = dx * dx + dz * dz;
            if (d2 <= r2) candidates.push({ idx, d2 });
          }
        }
      }
      candidates.sort((a, b) => a.d2 - b.d2);
      const pickN = Math.min(this.maxQuads, candidates.length);
      this.visibleCount = pickN;

      const posArr = this.posAttr.array as Float32Array;
      const uvArr = this.uvAttr.array as Float32Array;
      let atlasDirty = false;
      const signW = 3.0;
      const signH = 0.78;
      const bladeD0 = 0.12;
      const bladeD1 = 1.08;
      const bladeH = 0.62;
      const invW = 1 / this.atlasCanvas.width;
      const invH = 1 / this.atlasCanvas.height;
      let vertOut = 0;

      const writeQuad = (
        ax: number, ay: number, az: number,
        bx: number, by: number, bz: number,
        cx: number, cy: number, cz: number,
        dx: number, dy: number, dz: number,
        u0: number, v0: number, u1: number, v1: number
      ) => {
        const p = vertOut * 3;
        const uv = vertOut * 2;
        posArr[p] = ax; posArr[p + 1] = ay; posArr[p + 2] = az;
        posArr[p + 3] = bx; posArr[p + 4] = by; posArr[p + 5] = bz;
        posArr[p + 6] = cx; posArr[p + 7] = cy; posArr[p + 8] = cz;
        posArr[p + 9] = ax; posArr[p + 10] = ay; posArr[p + 11] = az;
        posArr[p + 12] = cx; posArr[p + 13] = cy; posArr[p + 14] = cz;
        posArr[p + 15] = dx; posArr[p + 16] = dy; posArr[p + 17] = dz;

        uvArr[uv] = u0; uvArr[uv + 1] = v1;
        uvArr[uv + 2] = u1; uvArr[uv + 3] = v1;
        uvArr[uv + 4] = u1; uvArr[uv + 5] = v0;
        uvArr[uv + 6] = u0; uvArr[uv + 7] = v1;
        uvArr[uv + 8] = u1; uvArr[uv + 9] = v0;
        uvArr[uv + 10] = u0; uvArr[uv + 11] = v0;
        vertOut += 6;
      };

      for (let q = 0; q < pickN; q++) {
        const sIdx = candidates[q].idx;
        const d2 = candidates[q].d2;
        const { slot, dirty } = this.ensureSlot(sIdx);
        if (dirty) atlasDirty = true;

        const sx = this.data.sX[sIdx];
        const sy = this.data.sY[sIdx];
        const sz = this.data.sZ[sIdx];
        const yawRad = (this.data.sYaw[sIdx] * Math.PI) / 180;
        const nx = Math.sin(yawRad);
        const nz = -Math.cos(yawRad);
        const rx = -Math.cos(yawRad);
        const rz = -Math.sin(yawRad);
        const hwx = rx * (signW * 0.5);
        const hwz = rz * (signW * 0.5);
        const y0 = sy - signH * 0.5;
        const y1 = sy + signH * 0.5;

        const col = slot % ATLAS_COLS;
        const row = Math.floor(slot / ATLAS_COLS);
        const u0 = (col * SLOT_W + 1) * invW;
        const u1 = ((col + 1) * SLOT_W - 1) * invW;
        const v0 = (row * SLOT_H + 1) * invH;
        const v1 = ((row + 1) * SLOT_H - 1) * invH;

        // Horizontal wall signboard (FrontSide outward along +normal)
        writeQuad(
          sx - hwx, y0, sz - hwz,
          sx + hwx, y0, sz + hwz,
          sx + hwx, y1, sz + hwz,
          sx - hwx, y1, sz - hwz,
          u0, v0, u1, v1
        );

        // Projecting perpendicular Korean blade sign (돌출 간판, non-mirrored on BOTH sides!)
        const fl = this.data.sFloor[sIdx];
        if ((fl >= 2 || sIdx % 3 === 0) && d2 <= 78 * 78) {
          const bx = sx + rx * (signW * 0.5 + 0.14);
          const bz = sz + rz * (signW * 0.5 + 0.14);
          const inX = bx + nx * bladeD0;
          const inZ = bz + nz * bladeD0;
          const outX = bx + nx * bladeD1;
          const outZ = bz + nz * bladeD1;
          const by0 = sy - bladeH * 0.5;
          const by1 = sy + bladeH * 0.5;
          // Side A (faces +rightVec): (in -> out) cross +Y points +rightVec!
          writeQuad(
            inX, by0, inZ,
            outX, by0, outZ,
            outX, by1, outZ,
            inX, by1, inZ,
            u0, v0, u1, v1
          );
          // Side B (faces -rightVec): (out -> in) cross +Y points -rightVec!
          writeQuad(
            outX, by0, outZ,
            inX, by0, inZ,
            inX, by1, inZ,
            outX, by1, outZ,
            u0, v0, u1, v1
          );
        }
      }

      this.posAttr.needsUpdate = true;
      this.uvAttr.needsUpdate = true;
      this.geom.setDrawRange(0, vertOut);
      if (atlasDirty) this.atlasTex.needsUpdate = true;
    }

    // Throttle micro-label DOM projection to 12 Hz using GPU-composited translate3d!
    if (elapsedSec - this.lastLabelTime >= 0.085) {
      this.lastLabelTime = elapsedSec;
      this.updateMicroLabels(px, pz, camera);
    }
  }

  private updateMicroLabels(px: number, pz: number, camera: THREE.PerspectiveCamera) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const proj = new THREE.Vector3();
    const placed: [number, number, number, number][] = [];

    const maxDist = 68;
    const gx0 = Math.floor((px - maxDist) / CELL_SIZE);
    const gx1 = Math.floor((px + maxDist) / CELL_SIZE);
    const gz0 = Math.floor((pz - maxDist) / CELL_SIZE);
    const gz1 = Math.floor((pz + maxDist) / CELL_SIZE);
    const nearby: { idx: number; d: number }[] = [];
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const arr = this.spatialGrid.get(packCellKey(gx, gz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const idx = arr[i];
          const d = Math.hypot(this.data.sX[idx] - px, this.data.sZ[idx] - pz);
          if (d >= 10 && d <= maxDist) nearby.push({ idx, d });
        }
      }
    }
    nearby.sort((a, b) => a.d - b.d);

    let used = 0;
    for (let i = 0; i < nearby.length && used < this.labelEls.length; i++) {
      const sIdx = nearby[i].idx;
      proj.set(this.data.sX[sIdx], this.data.sY[sIdx] + 1.0, this.data.sZ[sIdx]);
      proj.project(camera);
      if (proj.z < -1 || proj.z > 1) continue;
      const sx = (proj.x * 0.5 + 0.5) * vw;
      const sy = (-proj.y * 0.5 + 0.5) * vh;
      if (sx < 80 || sx > vw - 80 || sy < 72 || sy > vh - 120) continue;

      const boxW = 128, boxH = 26;
      const x0 = sx - boxW * 0.5, x1 = sx + boxW * 0.5;
      const y0 = sy - boxH, y1 = sy;
      let overlaps = false;
      for (const [ox0, oy0, ox1, oy1] of placed) {
        if (x0 < ox1 && x1 > ox0 && y0 < oy1 && y1 > oy0) { overlaps = true; break; }
      }
      if (overlaps) continue;
      placed.push([x0, y0, x1, y1]);

      const entry = this.labelEls[used++];
      if (entry.storeIdx !== sIdx) {
        entry.storeIdx = sIdx;
        const fl = formatFloorLabel(this.data.sFloor[sIdx]);
        const nm = this.data.sName[sIdx];
        entry.el.textContent = `${fl} ${nm.length > 10 ? nm.slice(0, 10) + '…' : nm}`;
      }
      entry.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
      entry.el.classList.remove('hidden');
    }

    for (let i = used; i < this.labelEls.length; i++) {
      this.labelEls[i].el.classList.add('hidden');
    }
  }

  getVisibleSignCount(): number {
    return this.visibleCount;
  }
}
