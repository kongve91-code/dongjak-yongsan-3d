import * as THREE from 'three';
import {
  BuildingFootprintData,
  CourseDef,
  formatFloorLabel,
  headingToCompass,
  latLonToWorld,
  QUICK_PRESETS,
  SearchItem,
  SimMode,
  StoresAndMeta,
  ThemeId,
  WeatherState,
  WorldMeta,
  WorldVectors,
  worldToLatLon,
} from '../world/constants';

export interface HudCallbacks {
  onModeChange: (mode: SimMode) => void;
  onThemeChange: (theme: ThemeId) => void;
  onSelectCourse: (courseId: string) => void;
  onTeleportLatLon: (lat: number, lon: number, mode: SimMode, headingDeg?: number) => void;
  onToggleFlightSubMode: () => void;
  onToggleBikeCam: () => void;
  onToggleAutoGear: () => void;
  onToggleSound: () => boolean;
  onToggleSigns: () => boolean;
  onToggleQuality?: () => 'eco' | 'high';
  onFocusBuilding: (bIdx: number, mode: SimMode) => void;
  onFocusLatLonBuilding?: (lat: number, lon: number, mode: SimMode) => void;
  onFocusStore: (sIdx: number) => void;
  onCloseInspector: () => void;
}

export class HudController {
  private readonly meta: WorldMeta;
  private readonly vectors: WorldVectors;
  private readonly searchItems: SearchItem[];
  private readonly cb: HudCallbacks;

  private readonly elModeBike = document.getElementById('btn-mode-bike')!;
  private readonly elModeFlight = document.getElementById('btn-mode-flight')!;
  private readonly elDistrict = document.getElementById('loc-district')!;
  private readonly elDong = document.getElementById('loc-dong')!;
  private readonly elSurface = document.getElementById('loc-surface')!;
  private readonly elToast = document.getElementById('crossing-toast')!;
  private readonly elSearch = document.getElementById('search-input') as HTMLInputElement;
  private readonly elSearchClear = document.getElementById('search-clear')!;
  private readonly elSearchResults = document.getElementById('search-results')!;
  private readonly elWxIcon = document.getElementById('wx-icon')!;
  private readonly elWxTemp = document.getElementById('wx-temp')!;
  private readonly elWxWind = document.getElementById('wx-wind')!;
  private readonly elPinsBtn = document.getElementById('btn-pins')!;
  private readonly elQualityBtn = document.getElementById('btn-quality')!;
  private readonly elSignsBtn = document.getElementById('btn-signs')!;
  private readonly elMapToggle = document.getElementById('btn-map-toggle')!;
  private readonly elMinimapPanel = document.getElementById('minimap-panel')!;
  private readonly elSoundBtn = document.getElementById('btn-sound')!;

  private readonly elInsp = document.getElementById('building-inspector')!;
  private readonly elInspBadge = document.getElementById('insp-badge')!;
  private readonly elInspName = document.getElementById('insp-name')!;
  private readonly elInspAddr = document.getElementById('insp-addr')!;
  private readonly elInspSpecs = document.getElementById('insp-specs')!;
  private readonly elInspStoresHead = document.getElementById('insp-stores-head')!;
  private readonly elInspStoresList = document.getElementById('insp-stores-list')!;
  private readonly elInspClose = document.getElementById('btn-close-insp')!;
  private readonly elInspBike = document.getElementById('btn-insp-bike')!;
  private readonly elInspFly = document.getElementById('btn-insp-fly')!;
  private inspectedBldIdx = -1;
  private readonly elHelpBtn = document.getElementById('btn-help')!;
  private readonly elHelpModal = document.getElementById('help-modal')!;
  private readonly elCloseHelp = document.getElementById('btn-close-help')!;
  private readonly elLeftPanel = document.getElementById('left-panel')!;
  private readonly elTogglePanel = document.getElementById('btn-toggle-panel')!;
  private readonly elCourseList = document.getElementById('course-list')!;
  private readonly elPresetGrid = document.getElementById('preset-grid')!;
  private readonly elPinLayer = document.getElementById('pin-layer')!;

  private readonly elSpeed = document.getElementById('tele-speed')!;
  private readonly elAlt = document.getElementById('tele-alt')!;
  private readonly elLabelGrade = document.getElementById('label-grade')!;
  private readonly elGrade = document.getElementById('tele-grade')!;
  private readonly elLabelPower = document.getElementById('label-power')!;
  private readonly elPower = document.getElementById('tele-power')!;
  private readonly elLabelExtra = document.getElementById('label-extra')!;
  private readonly elExtra = document.getElementById('tele-extra')!;
  private readonly elHdg = document.getElementById('tele-hdg')!;
  private readonly elAttWrap = document.getElementById('attitude-wrap')!;
  private readonly elAttHorizon = document.getElementById('attitude-horizon')!;
  private readonly elProgress = document.getElementById('course-progress-label')!;

  private readonly elFlightGlider = document.getElementById('btn-flight-glider')!;
  private readonly elFlightDrone = document.getElementById('btn-flight-drone')!;
  private readonly elCamToggle = document.getElementById('btn-cam-toggle')!;
  private readonly elAutoGear = document.getElementById('btn-auto-gear')!;
  private readonly elFlightSubRow = document.getElementById('flight-sub-row')!;
  private readonly elBikeSubRow = document.getElementById('bike-sub-row')!;

  private readonly minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
  private readonly minimapCtx = this.minimapCanvas.getContext('2d')!;
  private readonly elevCanvas = document.getElementById('elev-canvas') as HTMLCanvasElement;
  private readonly elevCtx = this.elevCanvas.getContext('2d')!;
  private readonly staticMapCanvas: HTMLCanvasElement;

  private pinsEnabled = true;
  private pinElements: { el: HTMLElement; worldPos: THREE.Vector3; distEl: HTMLElement; isLandmark: boolean }[] = [];
  private activeCourse: CourseDef | null = null;
  private storesMeta: StoresAndMeta | null = null;
  private triggerSearch: (() => void) | null = null;
  private lastDistrict: string = '';
  private toastTimer = 0;
  private hudAccum = 1; // force first update immediately
  private lastPinDistTick = 1;
  private lastTextCache: Record<string, string> = {};

  constructor(
    meta: WorldMeta,
    vectors: WorldVectors,
    searchItems: SearchItem[],
    cb: HudCallbacks
  ) {
    this.meta = meta;
    this.vectors = vectors;
    this.searchItems = searchItems;
    this.cb = cb;

    // Pre-render static radar minimap base (district outlines, Han River, bridges, cycleways)
    this.staticMapCanvas = document.createElement('canvas');
    this.staticMapCanvas.width = 236;
    this.staticMapCanvas.height = 212;
    this.prerenderMinimapBase();

    this.buildCourseList();
    this.buildPresetGrid();
    this.buildLandmarkPins();
    this.bindEvents();

    // Auto-collapse left panel on phones/narrow viewports so the 3D scene breathes
    const syncCollapse = () => {
      if (window.innerWidth <= 860) {
        this.elLeftPanel.classList.add('collapsed');
        this.elTogglePanel.textContent = '▸';
      }
    };
    syncCollapse();
    window.addEventListener('resize', syncCollapse);
  }

  private worldToMini(x: number, z: number): [number, number] {
    const u = (x - this.meta.minX) / this.meta.worldWidth;
    const v = (z - this.meta.minZ) / this.meta.worldDepth;
    return [u * this.staticMapCanvas.width, v * this.staticMapCanvas.height];
  }

  private miniToLatLon(mx: number, my: number): [number, number] {
    const u = mx / this.staticMapCanvas.width;
    const v = my / this.staticMapCanvas.height;
    const lon = this.meta.minLon + u * (this.meta.maxLon - this.meta.minLon);
    const lat = this.meta.maxLat - v * (this.meta.maxLat - this.meta.minLat);
    return [lat, lon];
  }

  private prerenderMinimapBase() {
    const ctx = this.staticMapCanvas.getContext('2d')!;
    const W = this.staticMapCanvas.width;
    const H = this.staticMapCanvas.height;
    ctx.fillStyle = '#0d1526';
    ctx.fillRect(0, 0, W, H);

    // Subtle grid
    ctx.strokeStyle = 'rgba(148,163,184,0.08)';
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    for (let y = 0; y < H; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

    // District fills
    const drawPoly = (rings: [number, number][][], fill: string, stroke: string) => {
      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.4;
      for (const r of rings) {
        ctx.beginPath();
        r.forEach(([x, z], idx) => {
          const [px, py] = this.worldToMini(x, z);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    };
    drawPoly(this.vectors.dongjakRings, 'rgba(6,182,212,0.16)', 'rgba(6,182,212,0.85)');
    drawPoly(this.vectors.yongsanRings, 'rgba(245,158,11,0.16)', 'rgba(245,158,11,0.85)');
    if (this.vectors.yeouidoRings) {
      drawPoly(this.vectors.yeouidoRings, 'rgba(16,185,129,0.20)', 'rgba(52,211,153,0.9)');
    }

    // Cycleways
    ctx.strokeStyle = 'rgba(244,63,94,0.55)';
    ctx.lineWidth = 0.9;
    for (const cw of this.vectors.cycleways) {
      ctx.beginPath();
      cw.pts.forEach(([x, z], i) => {
        const [px, py] = this.worldToMini(x, z);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    // Bridges
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 2.2;
    for (const br of this.vectors.bridges) {
      if (br.style === 'ramp') continue;
      ctx.beginPath();
      br.points.forEach(([x, , z], i) => {
        const [px, py] = this.worldToMini(x, z);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    // Labels
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    const [djx, djy] = this.worldToMini(...latLonToWorld(this.meta, 37.498, 126.942));
    ctx.fillStyle = '#67e8f9';
    ctx.fillText('동작구', djx, djy);
    const [ysx, ysy] = this.worldToMini(...latLonToWorld(this.meta, 37.535, 126.978));
    ctx.fillStyle = '#fcd34d';
    ctx.fillText('용산구', ysx, ysy);
    const [ydx, ydy] = this.worldToMini(...latLonToWorld(this.meta, 37.526, 126.924));
    ctx.fillStyle = '#6ee7b7';
    ctx.fillText('여의도', ydx, ydy);
  }

  private buildCourseList() {
    this.elCourseList.innerHTML = '';
    for (const c of this.vectors.courses) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'course-item';
      btn.dataset.courseId = c.id;
      btn.innerHTML = `
        <div class="course-item-top">
          <span>${c.name}</span>
          <span class="course-badge">${c.badge} · ${(c.totalDistMeters / 1000).toFixed(1)}km</span>
        </div>
        <div class="course-item-desc">${c.desc}</div>
      `;
      btn.addEventListener('click', () => {
        this.cb.onSelectCourse(c.id);
        if (window.innerWidth <= 860) {
          this.elLeftPanel.classList.add('collapsed');
          this.elTogglePanel.textContent = '▸';
        }
      });
      this.elCourseList.appendChild(btn);
    }
  }

  private buildPresetGrid() {
    this.elPresetGrid.innerHTML = '';
    for (const p of QUICK_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-btn';
      btn.textContent = p.label;
      btn.addEventListener('click', () => {
        this.cb.onTeleportLatLon(p.lat, p.lon, p.defaultMode, p.headingDeg);
        if (window.innerWidth <= 860) {
          this.elLeftPanel.classList.add('collapsed');
          this.elTogglePanel.textContent = '▸';
        }
      });
      this.elPresetGrid.appendChild(btn);
    }
  }

  private buildLandmarkPins() {
    this.elPinLayer.innerHTML = '';
    this.pinElements = [];
    for (const lm of this.vectors.landmarks) {
      const [wx, wz] = latLonToWorld(this.meta, lm.lat, lm.lon);
      const pinEl = document.createElement('div');
      pinEl.className = 'world-pin';
      const distSpan = document.createElement('span');
      distSpan.className = 'pin-dist';
      const lbl = document.createElement('div');
      lbl.className = 'world-pin-label landmark';
      lbl.textContent = lm.name + ' ';
      lbl.appendChild(distSpan);
      const stem = document.createElement('div');
      stem.className = 'world-pin-stem';
      pinEl.append(lbl, stem);
      this.elPinLayer.appendChild(pinEl);
      this.pinElements.push({
        el: pinEl,
        distEl: distSpan,
        worldPos: new THREE.Vector3(wx, Math.max(lm.elev, 20) + (lm.id === 'n_tower' ? 160 : 42), wz),
        isLandmark: true,
      });
    }
  }

  private bindEvents() {
    this.elModeBike.addEventListener('click', () => this.cb.onModeChange('bicycle'));
    this.elModeFlight.addEventListener('click', () => this.cb.onModeChange('flight'));

    document.querySelectorAll<HTMLButtonElement>('.theme-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const theme = btn.dataset.theme as ThemeId;
        this.cb.onThemeChange(theme);
      });
    });

    this.elPinsBtn.addEventListener('click', () => this.togglePins());
    this.elQualityBtn.addEventListener('click', () => {
      if (this.cb.onToggleQuality) {
        this.setQualityUI(this.cb.onToggleQuality());
      }
    });
    this.elSignsBtn.addEventListener('click', () => {
      const on = this.cb.onToggleSigns();
      this.elSignsBtn.classList.toggle('active', on);
    });
    this.elInspClose.addEventListener('click', () => {
      this.hideInspector();
      this.cb.onCloseInspector();
    });
    this.elInspBike.addEventListener('click', () => {
      if (this.inspectedBldIdx >= 0) this.cb.onFocusBuilding(this.inspectedBldIdx, 'bicycle');
    });
    this.elInspFly.addEventListener('click', () => {
      if (this.inspectedBldIdx >= 0) this.cb.onFocusBuilding(this.inspectedBldIdx, 'flight');
    });
    this.elMapToggle.addEventListener('click', () => {
      const open = this.elMinimapPanel.classList.toggle('mobile-open');
      this.elMapToggle.classList.toggle('active', open);
    });
    this.elSoundBtn.addEventListener('click', () => {
      const on = this.cb.onToggleSound();
      this.elSoundBtn.classList.toggle('active', on);
      this.elSoundBtn.textContent = on ? '소리' : '무음';
    });
    this.elHelpBtn.addEventListener('click', () => this.toggleHelp());
    this.elCloseHelp.addEventListener('click', () => this.elHelpModal.classList.add('hidden'));
    this.elHelpModal.addEventListener('click', (e) => {
      if (e.target === this.elHelpModal) this.elHelpModal.classList.add('hidden');
    });
    this.elTogglePanel.addEventListener('click', () => {
      this.elLeftPanel.classList.toggle('collapsed');
      this.elTogglePanel.textContent = this.elLeftPanel.classList.contains('collapsed') ? '▸' : '▾';
    });

    this.elFlightGlider.addEventListener('click', () => this.cb.onToggleFlightSubMode());
    this.elFlightDrone.addEventListener('click', () => this.cb.onToggleFlightSubMode());
    this.elCamToggle.addEventListener('click', () => this.cb.onToggleBikeCam());
    this.elAutoGear.addEventListener('click', () => this.cb.onToggleAutoGear());

    // Minimap click teleport
    this.minimapCanvas.addEventListener('click', (e) => {
      const rect = this.minimapCanvas.getBoundingClientRect();
      const mx = ((e.clientX - rect.left) / rect.width) * this.minimapCanvas.width;
      const my = ((e.clientY - rect.top) / rect.height) * this.minimapCanvas.height;
      const [lat, lon] = this.miniToLatLon(mx, my);
      const isFlight = this.elModeFlight.classList.contains('active');
      this.cb.onTeleportLatLon(lat, lon, isFlight ? 'flight' : 'bicycle');
      if (window.innerWidth <= 860) {
        this.elMinimapPanel.classList.remove('mobile-open');
        this.elMapToggle.classList.remove('active');
      }
    });

    // Search autocomplete (searches core search_index + direct columnar stores_and_meta!)
    const renderSearch = () => {
      const q = this.elSearch.value.trim().toLowerCase();
      if (!q) {
        this.elSearchResults.classList.add('hidden');
        this.elSearchResults.innerHTML = '';
        return;
      }
      const matches: (SearchItem & { storeIdx?: number })[] = [];
      for (const it of this.searchItems) {
        if (
          it.name.toLowerCase().includes(q) ||
          (it.district && it.district.includes(q)) ||
          (it.kind && it.kind.toLowerCase().includes(q))
        ) {
          matches.push(it);
          if (matches.length >= 30) break;
        }
      }
      if (this.storesMeta && matches.length < 30) {
        const sm = this.storesMeta;
        const n = sm.sName.length;
        for (let i = 0; i < n && matches.length < 30; i++) {
          const sn = sm.sName[i];
          const catName = sm.cats[sm.sCat[i]]?.name || '상가';
          if (sn.toLowerCase().includes(q) || catName.includes(q)) {
            const [lat, lon] = worldToLatLon(this.meta, sm.sX[i], sm.sZ[i]);
            matches.push({ name: sn, kind: catName, district: '', lat, lon, storeIdx: i });
          }
        }
      }
      this.elSearchResults.classList.remove('hidden');
      if (matches.length === 0) {
        this.elSearchResults.innerHTML = '<div class="search-item"><span class="search-name">검색 결과 없음</span></div>';
        return;
      }
      this.elSearchResults.innerHTML = '';
      for (const m of matches) {
        const row = document.createElement('div');
        row.className = 'search-item';
        const left = document.createElement('div');
        left.className = 'search-item-left';
        left.innerHTML = `<span class="search-kind">${m.kind}</span><span class="search-name">${m.name}</span>`;
        const acts = document.createElement('div');
        acts.className = 'search-actions';
        const bBike = document.createElement('button');
        bBike.type = 'button';
        bBike.className = 'search-act-btn';
        bBike.textContent = '자전거';
        bBike.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (m.storeIdx !== undefined) this.cb.onFocusStore(m.storeIdx);
          else if (m.kind !== '행정동' && m.kind !== '지하철역' && this.cb.onFocusLatLonBuilding) {
            this.cb.onFocusLatLonBuilding(m.lat, m.lon, 'bicycle');
          } else this.cb.onTeleportLatLon(m.lat, m.lon, 'bicycle');
          this.elSearchResults.classList.add('hidden');
          this.elSearch.blur();
        });
        const bFly = document.createElement('button');
        bFly.type = 'button';
        bFly.className = 'search-act-btn fly';
        bFly.textContent = '비행';
        bFly.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (m.storeIdx === undefined && m.kind !== '행정동' && m.kind !== '지하철역' && this.cb.onFocusLatLonBuilding) {
            this.cb.onFocusLatLonBuilding(m.lat, m.lon, 'flight');
          } else this.cb.onTeleportLatLon(m.lat, m.lon, 'flight');
          this.elSearchResults.classList.add('hidden');
          this.elSearch.blur();
        });
        acts.append(bBike, bFly);
        row.append(left, acts);
        row.addEventListener('click', () => {
          const targetMode: SimMode = this.elModeFlight.classList.contains('active') ? 'flight' : 'bicycle';
          if (m.storeIdx !== undefined && targetMode === 'bicycle') {
            this.cb.onFocusStore(m.storeIdx);
          } else if (m.storeIdx === undefined && m.kind !== '행정동' && m.kind !== '지하철역' && this.cb.onFocusLatLonBuilding) {
            this.cb.onFocusLatLonBuilding(m.lat, m.lon, targetMode);
          } else {
            this.cb.onTeleportLatLon(m.lat, m.lon, targetMode);
          }
          this.elSearchResults.classList.add('hidden');
          this.elSearch.blur();
        });
        this.elSearchResults.appendChild(row);
      }
    };
    this.triggerSearch = renderSearch;

    this.elSearch.addEventListener('input', renderSearch);
    this.elSearch.addEventListener('focus', renderSearch);
    this.elSearchClear.addEventListener('click', () => {
      this.elSearch.value = '';
      renderSearch();
    });
    document.addEventListener('click', (e) => {
      if (!this.elSearch.contains(e.target as Node) && !this.elSearchResults.contains(e.target as Node)) {
        this.elSearchResults.classList.add('hidden');
      }
    });
  }

  setStoresMeta(sm: StoresAndMeta) {
    this.storesMeta = sm;
    if (!this.elSearchResults.classList.contains('hidden')) {
      this.triggerSearch?.();
    }
  }

  setQualityUI(q: 'eco' | 'high') {
    this.elQualityBtn.textContent = q === 'high' ? '고화질' : '쾌적';
    this.elQualityBtn.classList.toggle('active', q === 'high');
  }

  getInspectedBuildingIdx(): number {
    return this.inspectedBldIdx;
  }

  focusSearch() {
    this.elSearch.focus();
    this.elSearch.select();
  }

  hideInspector() {
    this.inspectedBldIdx = -1;
    this.elInsp.classList.add('hidden');
  }

  showBuildingInspector(
    bIdx: number,
    bData: BuildingFootprintData,
    sm: StoresAndMeta | null,
    storeIndices: number[]
  ) {
    if (bIdx < 0 || bIdx >= bData.count) {
      this.hideInspector();
      return;
    }
    this.inspectedBldIdx = bIdx;
    const dist = bData.districtCode[bIdx];
    const distLabel = dist === 1 ? '동작구' : dist === 2 ? '용산구' : dist === 3 ? '여의도' : '인접구';
    this.elInspBadge.textContent = distLabel;
    this.elInspBadge.className = `district-tag ${dist === 1 ? 'dj' : dist === 2 ? 'ys' : dist === 3 ? 'yd' : 'other'}`;

    const road = sm && sm.bRoad[bIdx] >= 0 ? sm.roads[sm.bRoad[bIdx]] : '';
    const roadNo = sm ? (sm.bRoadNo[bIdx] || '') : '';
    const dong = sm && sm.bDong[bIdx] >= 0 ? sm.dongs[sm.bDong[bIdx]] : '';
    const lot = sm ? (sm.bLot[bIdx] || '') : '';
    const usage = sm && sm.bUsage[bIdx] >= 0 ? sm.usages[sm.bUsage[bIdx]] : '';
    const struct = sm && sm.bStruct[bIdx] >= 0 ? sm.structs[sm.bStruct[bIdx]] : '';
    const bName = (sm && sm.bName[bIdx]) || (road ? `${road} ${roadNo} 건물` : `${dong || distLabel} 건물`);
    this.elInspName.textContent = bName;

    const parts: string[] = [];
    if (road) parts.push(`${distLabel} ${road}${roadNo ? ' ' + roadNo : ''}`);
    if (dong && lot) parts.push(`지번 ${dong} ${lot}`);
    else if (dong) parts.push(dong);
    this.elInspAddr.textContent = parts.join(' · ') || (sm ? `${distLabel} (주소 미등록)` : `${distLabel} · 상가/대장 스트리밍 중...`);

    const gf = bData.groundFloors[bIdx];
    const uf = bData.underFloors[bIdx];
    const h = Math.max(3, Math.round(bData.topY[bIdx] - bData.baseY[bIdx] - 1.8));
    const yr = bData.yearOffset[bIdx] > 0 ? 1900 + bData.yearOffset[bIdx] : 0;

    const chips: string[] = [];
    if (gf > 0) chips.push(`<span class="insp-chip registry">지상 ${gf}층${uf > 0 ? ` / 지하 ${uf}층` : ''}</span>`);
    chips.push(`<span class="insp-chip">높이 약 ${h}m</span>`);
    if (usage) chips.push(`<span class="insp-chip registry">${usage}</span>`);
    if (struct) chips.push(`<span class="insp-chip">${struct}</span>`);
    if (yr >= 1900) chips.push(`<span class="insp-chip">${yr}년 준공</span>`);
    this.elInspSpecs.innerHTML = chips.join('');

    if (!sm) {
      this.elInspStoresHead.textContent = '입점 상호 (불러오는 중...)';
      this.elInspStoresList.innerHTML = '<div class="insp-addr">상가·건축물대장 데이터 스트리밍 중입니다. 잠시 후 자동 표시됩니다.</div>';
      this.elInsp.classList.remove('hidden');
      return;
    }

    const sorted = storeIndices.slice().sort((a, b) => sm.sFloor[b] - sm.sFloor[a]);
    this.elInspStoresHead.textContent = `입점 상호 (${sorted.length}곳)`;
    this.elInspStoresList.innerHTML = '';
    if (sorted.length === 0) {
      this.elInspStoresList.innerHTML = '<div class="insp-addr">등록된 영업 상가가 없습니다.</div>';
    } else {
      for (const sIdx of sorted) {
        const cat = sm.cats[sm.sCat[sIdx]] || { name: '상가', bg: '#334155', fg: '#f8fafc' };
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'insp-store-row';
        row.innerHTML = `
          <span class="insp-fl">${formatFloorLabel(sm.sFloor[sIdx])}</span>
          <span class="insp-sname">${sm.sName[sIdx]}</span>
          <span class="insp-scat" style="background:${cat.bg};color:${cat.fg}">${cat.name}</span>
        `;
        row.addEventListener('click', () => this.cb.onFocusStore(sIdx));
        this.elInspStoresList.appendChild(row);
      }
    }

    this.elInsp.classList.remove('hidden');
  }

  togglePins() {
    this.pinsEnabled = !this.pinsEnabled;
    this.elPinsBtn.classList.toggle('active', this.pinsEnabled);
    this.elPinLayer.style.display = this.pinsEnabled ? 'block' : 'none';
  }

  toggleHelp() {
    this.elHelpModal.classList.toggle('hidden');
  }

  setActiveTheme(theme: ThemeId) {
    document.querySelectorAll<HTMLButtonElement>('.theme-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.theme === theme);
    });
  }

  setActiveCourse(course: CourseDef | null) {
    this.activeCourse = course;
    document.querySelectorAll<HTMLButtonElement>('.course-item').forEach((btn) => {
      btn.classList.toggle('active', Boolean(course && btn.dataset.courseId === course.id));
    });
  }

  resetCrossingToast(district: string) {
    this.lastDistrict = district;
    this.toastTimer = 0;
    this.elToast.classList.add('hidden');
  }

  setModeUI(mode: SimMode, flightSub: 'glider' | 'drone', bikeCam: 'chase' | 'cockpit', autoGear: boolean) {
    this.elModeBike.classList.toggle('active', mode === 'bicycle');
    this.elModeFlight.classList.toggle('active', mode === 'flight');
    this.elAttWrap.classList.toggle('hidden', mode !== 'flight');
    this.elFlightSubRow.style.display = mode === 'flight' ? 'flex' : 'none';
    this.elBikeSubRow.style.display = mode === 'bicycle' ? 'flex' : 'none';
    this.elFlightGlider.classList.toggle('active', flightSub === 'glider');
    this.elFlightDrone.classList.toggle('active', flightSub === 'drone');
    this.elCamToggle.textContent = bikeCam === 'cockpit' ? '1인칭' : '3인칭';
    this.elCamToggle.classList.toggle('active', bikeCam === 'cockpit');
    this.elAutoGear.classList.toggle('active', autoGear);
  }

  setWeather(w: WeatherState) {
    this.elWxIcon.textContent = w.icon;
    this.elWxTemp.textContent = `${w.tempC.toFixed(1)}°C`;
    this.elWxWind.textContent = `풍속 ${w.windSpeedMs.toFixed(1)}m/s`;
  }

  updateFrame(
    dt: number,
    mode: SimMode,
    x: number,
    y: number,
    z: number,
    headingRad: number,
    speedMs: number,
    district: string,
    dong: string,
    surfaceName: string,
    extra: {
      slopePct?: number;
      gear?: number;
      powerW?: number;
      cadenceRpm?: number;
      pitchRad?: number;
      rollRad?: number;
      agl?: number;
    },
    camera: THREE.PerspectiveCamera
  ) {
    // Toast countdown every frame
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.elToast.classList.add('hidden');
    }

    // Throttle telemetry DOM + minimap + elevation redraws to ~12 Hz
    this.hudAccum += dt;
    this.lastPinDistTick += dt;
    const doHudText = this.hudAccum >= 0.082;
    if (doHudText) {
      this.hudAccum = 0;
      const setTxt = (key: string, el: HTMLElement, val: string) => {
        if (this.lastTextCache[key] !== val) {
          this.lastTextCache[key] = val;
          el.textContent = val;
        }
      };

      setTxt('dist', this.elDistrict, district);
      const distCls = `district-tag ${district === '동작구' ? 'dj' : district === '용산구' ? 'ys' : district === '여의도' ? 'yd' : 'other'}`;
      if (this.lastTextCache['distCls'] !== distCls) {
        this.lastTextCache['distCls'] = distCls;
        this.elDistrict.className = distCls;
      }
      setTxt('dong', this.elDong, dong);
      setTxt('surf', this.elSurface, surfaceName || (mode === 'flight' ? '서울 상공' : '일반도로'));

      if (this.lastDistrict && this.lastDistrict !== district && (district === '동작구' || district === '용산구' || district === '여의도')) {
        this.elToast.textContent = `${this.lastDistrict} ▶ ${district} 진입! (${dong})`;
        this.elToast.classList.remove('hidden');
        this.toastTimer = 3.2;
      }
      this.lastDistrict = district;

      setTxt('spd', this.elSpeed, String(Math.round(speedMs * 3.6)));
      setTxt('alt', this.elAlt, `${y.toFixed(1)} m`);
      setTxt('hdg', this.elHdg, headingToCompass(headingRad));

      if (mode === 'bicycle') {
        const slope = extra.slopePct ?? 0;
        setTxt('lGrade', this.elLabelGrade, '경사도');
        setTxt('grade', this.elGrade, `${slope >= 0 ? '+' : ''}${slope.toFixed(1)}%`);
        const gc = Math.abs(slope) > 6 ? '#fb7185' : slope < -2 ? '#34d399' : '#f8fafc';
        if (this.lastTextCache['gCol'] !== gc) {
          this.lastTextCache['gCol'] = gc;
          this.elGrade.style.color = gc;
        }
        setTxt('lPwr', this.elLabelPower, '기어 · 파워');
        setTxt('pwr', this.elPower, `${extra.gear ?? 3}단 · ${extra.powerW ?? 0}W`);
        setTxt('lExt', this.elLabelExtra, '케이던스');
        setTxt('ext', this.elExtra, `${extra.cadenceRpm ?? 0} RPM`);
      } else {
        const pitchDeg = Math.round(((extra.pitchRad ?? 0) * 180) / Math.PI);
        const rollDeg = Math.round(((extra.rollRad ?? 0) * 180) / Math.PI);
        setTxt('lGrade', this.elLabelGrade, '대지고도');
        setTxt('grade', this.elGrade, `${Math.max(0, extra.agl ?? 0).toFixed(0)} m`);
        if (this.lastTextCache['gCol'] !== '#c084fc') {
          this.lastTextCache['gCol'] = '#c084fc';
          this.elGrade.style.color = '#c084fc';
        }
        setTxt('lPwr', this.elLabelPower, '피치 / 뱅크');
        setTxt('pwr', this.elPower, `${pitchDeg >= 0 ? '+' : ''}${pitchDeg}° / ${rollDeg}°`);
        setTxt('lExt', this.elLabelExtra, '고도계');
        setTxt('ext', this.elExtra, `ASL ${Math.round(y)}m`);
        this.elAttHorizon.style.transform = `translateY(${Math.max(-18, Math.min(18, -pitchDeg * 0.55))}px) rotate(${-rollDeg}deg)`;
      }

      if (window.innerWidth > 860 || this.elMinimapPanel.classList.contains('mobile-open')) {
        this.drawMinimap(x, z, headingRad, mode);
        this.drawElevProfile(x, z);
      }
    }

    // Project 3D Landmark Pins using GPU-composited translate3d (zero layout reflow!)
    if (this.pinsEnabled) {
      const doPinDist = this.lastPinDistTick >= 0.1;
      if (doPinDist) this.lastPinDistTick = 0;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const proj = new THREE.Vector3();
      for (const pin of this.pinElements) {
        proj.copy(pin.worldPos);
        const dist = Math.hypot(pin.worldPos.x - x, pin.worldPos.z - z);
        proj.project(camera);
        if (proj.z < -1 || proj.z > 1 || dist > 9000) {
          pin.el.style.opacity = '0';
          continue;
        }
        const sx = (proj.x * 0.5 + 0.5) * vw;
        const sy = (-proj.y * 0.5 + 0.5) * vh;
        if (sx < 20 || sx > vw - 20 || sy < 56 || sy > vh - 70) {
          pin.el.style.opacity = '0';
          continue;
        }
        pin.el.style.opacity = dist < 4000 ? '0.95' : '0.72';
        pin.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
        if (doPinDist) {
          pin.distEl.textContent = dist >= 1000 ? `${(dist / 1000).toFixed(1)}km` : `${Math.round(dist)}m`;
        }
      }
    }
  }

  private drawMinimap(x: number, z: number, headingRad: number, mode: SimMode) {
    const ctx = this.minimapCtx;
    ctx.drawImage(this.staticMapCanvas, 0, 0);

    // Active course polyline
    if (this.activeCourse && this.activeCourse.points.length >= 2) {
      ctx.strokeStyle = this.activeCourse.color || '#00d2ff';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      this.activeCourse.points.forEach(([px, , pz], i) => {
        const [mx, my] = this.worldToMini(px, pz);
        if (i === 0) ctx.moveTo(mx, my);
        else ctx.lineTo(mx, my);
      });
      ctx.stroke();
    }

    // Player cone + dot
    const [ux, uy] = this.worldToMini(x, z);
    ctx.save();
    ctx.translate(ux, uy);
    ctx.rotate(headingRad);
    ctx.fillStyle = mode === 'flight' ? 'rgba(168,85,247,0.3)' : 'rgba(56,189,248,0.28)';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-10, -24);
    ctx.lineTo(10, -24);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = mode === 'flight' ? '#c084fc' : '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.lineTo(-4.5, 4.5);
    ctx.lineTo(4.5, 4.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private drawElevProfile(x: number, z: number) {
    const ctx = this.elevCtx;
    const W = this.elevCanvas.width;
    const H = this.elevCanvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(15,23,42,0.85)';
    ctx.fillRect(0, 0, W, H);

    const c = this.activeCourse;
    if (!c || c.points.length < 2) return;

    let minY = Infinity, maxY = -Infinity;
    let nearestIdx = 0, bestD = Infinity;
    for (let i = 0; i < c.points.length; i++) {
      const p = c.points[i];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
      const d = (p[0] - x) ** 2 + (p[2] - z) ** 2;
      if (d < bestD) { bestD = d; nearestIdx = i; }
    }
    const spanY = Math.max(15, maxY - minY);
    const totalD = Math.max(1, c.totalDistMeters);

    this.elProgress.textContent = `${(c.points[nearestIdx][3] / 1000).toFixed(2)} / ${(totalD / 1000).toFixed(1)} km`;

    // Area fill
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (const p of c.points) {
      const px = (p[3] / totalD) * W;
      const py = H - 6 - ((p[1] - minY) / spanY) * (H - 14);
      ctx.lineTo(px, py);
    }
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56,189,248,0.22)';
    ctx.fill();

    // Line
    ctx.beginPath();
    c.points.forEach((p, i) => {
      const px = (p[3] / totalD) * W;
      const py = H - 6 - ((p[1] - minY) / spanY) * (H - 14);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = c.color || '#38bdf8';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Player marker
    const cur = c.points[nearestIdx];
    const cx = (cur[3] / totalD) * W;
    const cy = H - 6 - ((cur[1] - minY) / spanY) * (H - 14);
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '9px sans-serif';
    ctx.fillText(`고도 ${Math.round(minY)}∼${Math.round(maxY)}m`, 5, 11);
  }
}
