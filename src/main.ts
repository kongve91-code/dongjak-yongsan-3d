import * as THREE from 'three';
import './styles.css';
import {
  CourseDef,
  latLonToWorld,
  parseBuildingsBinary,
  SearchItem,
  SimMode,
  StoresAndMeta,
  ThemeId,
  WeatherState,
  WorldMeta,
  WorldVectors,
  worldToLatLon,
} from './world/constants';
import { WorldSampler } from './world/WorldSampler';
import { TerrainAndWater } from './world/TerrainAndWater';
import { BuildingRenderer } from './world/BuildingRenderer';
import { BridgesAndLandmarks } from './world/BridgesAndLandmarks';
import { RoadAndCourseRenderer } from './world/RoadAndCourseRenderer';
import { SignboardManager } from './world/SignboardManager';
import { BikeAvatar } from './sim/BikeAvatar';
import { GliderAvatar } from './sim/GliderAvatar';
import { BicycleController } from './sim/BicycleController';
import { FlightController } from './sim/FlightController';
import { SoundEngine } from './sim/SoundEngine';
import { HudController } from './ui/HudController';
import { TouchController } from './ui/TouchController';

declare global {
  interface Window {
    __SIM_DEBUG__?: {
      getState: () => Record<string, unknown>;
      setMode: (mode: SimMode) => void;
      setTheme: (theme: ThemeId) => void;
      selectCourse: (courseId: string) => void;
      teleportTo: (lat: number, lon: number, mode?: SimMode, headingDeg?: number, altY?: number) => void;
      stepInput: (action: string, durationMs?: number) => Promise<Record<string, unknown>>;
      simulateSteps: (action: string, steps?: number, fixedDt?: number) => Record<string, unknown>;
      setCameraOffsets: (yaw: number, pitch: number) => void;
      inspectBuilding: (bIdx: number) => Record<string, unknown>;
      inspectNearestShopBuilding: () => Record<string, unknown>;
      getStoreStats: () => Record<string, unknown>;
    };
  }
}

function setLoading(pct: number, msg: string) {
  const fill = document.getElementById('loading-bar-fill');
  const st = document.getElementById('loading-status');
  if (fill) fill.style.width = `${Math.max(4, Math.min(100, pct))}%`;
  if (st) st.textContent = msg;
}

async function fetchLiveWeather(): Promise<WeatherState> {
  const fallback: WeatherState = {
    tempC: 4.0,
    windSpeedMs: 2.3,
    windDirDeg: 290,
    windVecX: 2.1,
    windVecZ: 0.8,
    weatherCode: 0,
    icon: '☀️',
    label: '맑음',
    isLive: false,
  };
  try {
    const url =
      'https://api.open-meteo.com/v1/forecast?latitude=37.5176&longitude=126.958&current=temperature_2m,weather_code,wind_speed_10m,wind_direction_10m,cloud_cover,is_day&timezone=Asia%2FSeoul';
    const res = await fetch(url);
    if (!res.ok) return fallback;
    const json = await res.json();
    const cur = json.current || {};
    const speedKmh = Number(cur.wind_speed_10m ?? 8.0);
    const windSpeedMs = speedKmh / 3.6;
    const dirFromDeg = Number(cur.wind_direction_10m ?? 290);
    // Meteorological direction is WHERE wind blows FROM; convert to blowing TO vector
    const toRad = ((dirFromDeg + 180) * Math.PI) / 180;
    const windVecX = Math.sin(toRad) * windSpeedMs;
    const windVecZ = -Math.cos(toRad) * windSpeedMs;
    const code = Number(cur.weather_code ?? 0);
    const isDay = cur.is_day !== 0;
    const icon =
      code >= 71 ? '❄️' : code >= 51 ? '🌧️' : code >= 2 ? '⛅' : isDay ? '☀️' : '🌙';
    return {
      tempC: Number(cur.temperature_2m ?? 4.0),
      windSpeedMs,
      windDirDeg: dirFromDeg,
      windVecX,
      windVecZ,
      weatherCode: code,
      icon,
      label: code >= 71 ? '눈' : code >= 51 ? '비' : code >= 2 ? '구름' : '맑음',
      isLive: true,
    };
  } catch {
    return fallback;
  }
}

function createSkyDome(): {
  mesh: THREE.Mesh;
  stars: THREE.Points;
  updateTheme: (theme: ThemeId) => void;
} {
  const uniforms = {
    uTop: { value: new THREE.Color('#2563eb') },
    uHorizon: { value: new THREE.Color('#cfe7fb') },
    uBottom: { value: new THREE.Color('#8cb5d9') },
  };
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vPos;
      void main() {
        vPos = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uTop;
      uniform vec3 uHorizon;
      uniform vec3 uBottom;
      varying vec3 vPos;
      void main() {
        float h = vPos.y;
        vec3 col = h >= 0.0
          ? mix(uHorizon, uTop, pow(clamp(h, 0.0, 1.0), 0.55))
          : mix(uHorizon, uBottom, clamp(-h * 3.0, 0.0, 1.0));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(18000, 32, 20), mat);

  // Twinkling stars for night theme
  const sCount = 900;
  const sPos = new Float32Array(sCount * 3);
  for (let i = 0; i < sCount; i++) {
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(Math.random() * 0.85 + 0.12);
    const r = 14000;
    sPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    sPos[i * 3 + 1] = r * Math.cos(phi);
    sPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
  }
  const sGeom = new THREE.BufferGeometry();
  sGeom.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
  const stars = new THREE.Points(
    sGeom,
    new THREE.PointsMaterial({ color: 0xe2e8f0, size: 22, sizeAttenuation: true, transparent: true, opacity: 0.85 })
  );
  stars.visible = false;

  const updateTheme = (theme: ThemeId) => {
    if (theme === 'aerial') {
      uniforms.uTop.value.set('#2c6fcb');
      uniforms.uHorizon.value.set('#d4e8fb');
      uniforms.uBottom.value.set('#8db4d6');
      stars.visible = false;
    } else if (theme === 'twin') {
      uniforms.uTop.value.set('#050c1a');
      uniforms.uHorizon.value.set('#14253e');
      uniforms.uBottom.value.set('#07101f');
      stars.visible = true;
    } else if (theme === 'sunset') {
      uniforms.uTop.value.set('#2a2a6b');
      uniforms.uHorizon.value.set('#f59356');
      uniforms.uBottom.value.set('#7a3e3a');
      stars.visible = false;
    } else {
      uniforms.uTop.value.set('#020617');
      uniforms.uHorizon.value.set('#13213e');
      uniforms.uBottom.value.set('#060c1a');
      stars.visible = true;
    }
  };

  return { mesh, stars, updateTheme };
}

async function boot() {
  const dataUrl = (name: string) => `${import.meta.env.BASE_URL}data/${name}`;

  setLoading(10, '월드 메타데이터 및 지형(DEM z15) 불러오는 중...');
  const [meta, terrainAb] = await Promise.all([
    fetch(dataUrl('world_meta.json')).then((r) => r.json() as Promise<WorldMeta>),
    fetch(dataUrl('terrain.f32')).then((r) => r.arrayBuffer()),
  ]);
  const terrainGrid = new Float32Array(terrainAb);

  setLoading(32, '위성 항공정사영상·Overture 3D 건물·전수 상가/건축물대장 로드 중...');
  const texLoader = new THREE.TextureLoader();
  const [orthoTex, buildingsAb, vectors, searchItems, storesMeta] = await Promise.all([
    texLoader.loadAsync(dataUrl('aerial_ortho.jpg')),
    fetch(dataUrl('buildings.bin')).then((r) => r.arrayBuffer()),
    fetch(dataUrl('world_vectors.json')).then((r) => r.json() as Promise<WorldVectors>),
    fetch(dataUrl('search_index.json')).then((r) => r.json() as Promise<SearchItem[]>),
    fetch(dataUrl('stores_and_meta.json')).then((r) => r.json() as Promise<StoresAndMeta>),
  ]);

  setLoading(64, '3D 공간 해시 및 수만 동 건물 청크 생성 중...');
  const buildingData = parseBuildingsBinary(buildingsAb);
  const sampler = new WorldSampler(meta, terrainGrid, vectors, buildingData);

  // Renderer & Scene
  const root = document.getElementById('canvas-root')!;
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
    logarithmicDepthBuffer: false,
  });
  const isMobileLike = window.innerWidth <= 860 || navigator.maxTouchPoints > 1;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobileLike ? 1.35 : 1.75));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = false;
  root.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0xd0e4f7, 0.00014);

  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.8, 19000);
  scene.add(camera);

  // Lighting
  const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x475569, 0.95);
  const sunLight = new THREE.DirectionalLight(0xfff6e5, 1.9);
  sunLight.position.set(-1800, 2600, 1400);
  sunLight.castShadow = false;
  const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.45);
  fillLight.position.set(1600, 1000, -1400);
  scene.add(hemiLight, sunLight, fillLight);

  const sky = createSkyDome();
  scene.add(sky.mesh, sky.stars);

  // Subtle performance telemetry for debug
  let frameCount = 0;
  let lastFpsSample = performance.now();
  let currentFps = 0;

  setLoading(82, '한강 5대 교량·랜드마크·자전거도로 배치 중...');
  const terrainAndWater = new TerrainAndWater(
    meta,
    terrainGrid,
    orthoTex,
    vectors,
    sampler,
    renderer.capabilities.getMaxAnisotropy()
  );
  const buildings = new BuildingRenderer(meta, buildingData);
  const bridgesAndLandmarks = new BridgesAndLandmarks(meta, vectors, sampler);
  const roadAndCourse = new RoadAndCourseRenderer(vectors, sampler);

  let signboards: SignboardManager;
  const openInspector = (bIdx: number) => {
    if (bIdx < 0 || bIdx >= buildingData.count) {
      buildings.highlightBuilding(-1);
      hud.hideInspector();
      return;
    }
    buildings.highlightBuilding(bIdx);
    const sList = signboards.getStoresForBuilding(bIdx);
    hud.showBuildingInspector(bIdx, buildingData, storesMeta, sList);
  };

  signboards = new SignboardManager(storesMeta, isMobileLike, (bIdx, sIdx) => {
    if (bIdx >= 0) {
      openInspector(bIdx);
    } else {
      const [lat, lon] = worldToLatLon(meta, storesMeta.sX[sIdx], storesMeta.sZ[sIdx]);
      teleportTo(lat, lon, 'bicycle');
    }
  });

  scene.add(
    terrainAndWater.group,
    buildings.group,
    bridgesAndLandmarks.group,
    roadAndCourse.group,
    signboards.group
  );

  // Avatars & Controllers
  const bikeAvatar = new BikeAvatar();
  const gliderAvatar = new GliderAvatar();
  scene.add(bikeAvatar.root, gliderAvatar.root);
  camera.add(bikeAvatar.cockpitGroup);

  const bikeCtrl = new BicycleController();
  const flightCtrl = new FlightController();
  const sound = new SoundEngine();

  let simMode: SimMode = 'bicycle';
  let currentTheme: ThemeId = 'aerial';
  let activeCourse: CourseDef | null = vectors.courses[0] || null;
  let weather: WeatherState = {
    tempC: 4.0,
    windSpeedMs: 2.3,
    windDirDeg: 290,
    windVecX: 2.1,
    windVecZ: 0.8,
    weatherCode: 0,
    icon: '☀️',
    label: '맑음',
    isLive: false,
  };

  // Start right on Hangang Bridge south arch (동작구 본동 -> 노들섬 -> 용산 -> 남산타워 조망!)
  const startLat = 37.5142;
  const startLon = 126.95694;
  const [sx, sz] = latLonToWorld(meta, startLat, startLon);
  const startHeading = (19.5 * Math.PI) / 180; // Exact Hangang Bridge centerline bearing toward Nodeulseom & N Seoul Tower!
  bikeCtrl.place(sx, sz, startHeading, sampler, 26);
  flightCtrl.place(sx, 145, sz + 180, startHeading, sampler);
  if (activeCourse) roadAndCourse.setCourse(activeCourse);

  // Camera drag offsets + click/tap building picking (distinguishes drag vs tap < 7px!)
  let lookPointerId: number | null = null;
  let downPtrX = 0;
  let downPtrY = 0;
  let lastPtrX = 0;
  let lastPtrY = 0;
  let camYawOffset = 0;
  let camPitchOffset = 0;
  const raycaster = new THREE.Raycaster();
  const ndcPtr = new THREE.Vector2();

  const domCanvas = renderer.domElement;
  domCanvas.addEventListener('pointerdown', (e) => {
    if (lookPointerId !== null) return;
    lookPointerId = e.pointerId;
    downPtrX = e.clientX;
    downPtrY = e.clientY;
    lastPtrX = e.clientX;
    lastPtrY = e.clientY;
    sound.unlock();
  });
  window.addEventListener('pointermove', (e) => {
    if (e.pointerId !== lookPointerId) return;
    const dx = e.clientX - lastPtrX;
    const dy = e.clientY - lastPtrY;
    lastPtrX = e.clientX;
    lastPtrY = e.clientY;
    camYawOffset += dx * 0.006;
    camPitchOffset = Math.max(-0.55, Math.min(0.85, camPitchOffset + dy * 0.005));
  });
  const endLook = (e: PointerEvent) => {
    if (e.pointerId !== lookPointerId) return;
    const movedPx = Math.hypot(e.clientX - downPtrX, e.clientY - downPtrY);
    lookPointerId = null;
    if (movedPx < 7) {
      const rect = domCanvas.getBoundingClientRect();
      ndcPtr.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndcPtr.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndcPtr, camera);
      const picked = buildings.pickBuilding(raycaster);
      openInspector(picked);
    }
  };
  window.addEventListener('pointerup', endLook);
  window.addEventListener('pointercancel', endLook);

  // Theme manager
  const applyTheme = (theme: ThemeId) => {
    currentTheme = theme;
    sky.updateTheme(theme);
    const sunDir = new THREE.Vector3();
    if (theme === 'aerial') {
      sunLight.color.setHex(0xfff6e5);
      sunLight.intensity = 1.95;
      sunLight.position.set(-1800, 2600, 1400);
      hemiLight.color.setHex(0xdbeafe);
      hemiLight.groundColor.setHex(0x475569);
      hemiLight.intensity = 0.95;
      (scene.fog as THREE.FogExp2).color.setHex(0xcce2f7);
      (scene.fog as THREE.FogExp2).density = 0.00012;
      renderer.toneMappingExposure = 1.08;
    } else if (theme === 'twin') {
      sunLight.color.setHex(0x7dd3fc);
      sunLight.intensity = 1.3;
      sunLight.position.set(1400, 2200, -1000);
      hemiLight.color.setHex(0x1e3a5f);
      hemiLight.groundColor.setHex(0x0b1526);
      hemiLight.intensity = 0.85;
      (scene.fog as THREE.FogExp2).color.setHex(0x0d1a2e);
      (scene.fog as THREE.FogExp2).density = 0.00011;
      renderer.toneMappingExposure = 1.05;
    } else if (theme === 'sunset') {
      sunLight.color.setHex(0xff9b54);
      sunLight.intensity = 2.4;
      sunLight.position.set(-3400, 560, 200);
      hemiLight.color.setHex(0xf9a870);
      hemiLight.groundColor.setHex(0x2a1f3d);
      hemiLight.intensity = 0.8;
      (scene.fog as THREE.FogExp2).color.setHex(0xd67c5c);
      (scene.fog as THREE.FogExp2).density = 0.00015;
      renderer.toneMappingExposure = 1.02;
    } else {
      sunLight.color.setHex(0x6366f1);
      sunLight.intensity = 0.6;
      sunLight.position.set(1200, 1800, 1000);
      hemiLight.color.setHex(0x1e293b);
      hemiLight.groundColor.setHex(0x090f1d);
      hemiLight.intensity = 0.55;
      (scene.fog as THREE.FogExp2).color.setHex(0x070e1d);
      (scene.fog as THREE.FogExp2).density = 0.00013;
      renderer.toneMappingExposure = 1.15;
    }
    sunDir.copy(sunLight.position).normalize();
    terrainAndWater.applyTheme(theme, sunDir);
    buildings.applyTheme(theme);
    bridgesAndLandmarks.applyTheme(theme);
    roadAndCourse.applyTheme(theme);
    signboards.applyTheme(theme);
    bikeAvatar.setNightMode(theme === 'night', theme === 'sunset');
    hud.setActiveTheme(theme);
  };

  const touchCtrl = new TouchController(
    () => sound.unlock(),
    () => {
      if (simMode === 'bicycle') {
        sound.ringBell();
      } else {
        flightCtrl.toggleSubMode();
        hud.setModeUI(simMode, flightCtrl.subMode, bikeCtrl.cameraMode, bikeCtrl.autoGear);
        touchCtrl.setModeLabels(simMode, flightCtrl.subMode);
      }
    }
  );

  // Mode switching (keeps exact horizontal position!)
  const setMode = (next: SimMode) => {
    if (simMode === next) return;
    if (next === 'flight') {
      flightCtrl.place(bikeCtrl.x, Math.max(bikeCtrl.y + 48, 85), bikeCtrl.z, bikeCtrl.heading, sampler);
      flightCtrl.speed = Math.max(38, bikeCtrl.speed * 2.2);
    } else {
      bikeCtrl.place(flightCtrl.x, flightCtrl.z, flightCtrl.heading, sampler, flightCtrl.y + 4);
    }
    simMode = next;
    camYawOffset = 0;
    camPitchOffset = 0;
    camInit = false;
    bikeAvatar.root.visible = simMode === 'bicycle' && bikeCtrl.cameraMode === 'chase';
    bikeAvatar.cockpitGroup.visible = simMode === 'bicycle' && bikeCtrl.cameraMode === 'cockpit';
    gliderAvatar.root.visible = simMode === 'flight' && flightCtrl.subMode === 'glider';
    hud.setModeUI(simMode, flightCtrl.subMode, bikeCtrl.cameraMode, bikeCtrl.autoGear);
    touchCtrl.setModeLabels(simMode, flightCtrl.subMode);
  };

  const teleportTo = (
    lat: number,
    lon: number,
    targetMode?: SimMode,
    headingDeg?: number,
    altY?: number
  ) => {
    const [tx, tz] = latLonToWorld(meta, lat, lon);
    const hRad = headingDeg !== undefined ? (headingDeg * Math.PI) / 180 : simMode === 'bicycle' ? bikeCtrl.heading : flightCtrl.heading;
    const m = targetMode ?? simMode;
    bikeCtrl.place(tx, tz, hRad, sampler, 45);
    const gY = sampler.sampleTerrain(tx, tz);
    flightCtrl.place(tx, altY ?? Math.max(gY + 110, 155), tz, hRad, sampler);
    simMode = m;
    camYawOffset = 0;
    camPitchOffset = 0;
    camInit = false;
    const loc = sampler.lookupLocation(tx, tz);
    hud.resetCrossingToast(loc.district);
    hud.setModeUI(simMode, flightCtrl.subMode, bikeCtrl.cameraMode, bikeCtrl.autoGear);
    touchCtrl.setModeLabels(simMode, flightCtrl.subMode);
  };

  const selectCourse = (courseId: string) => {
    const c = vectors.courses.find((x) => x.id === courseId);
    if (!c || c.points.length < 2) return;
    activeCourse = c;
    roadAndCourse.setCourse(c);
    hud.setActiveCourse(c);
    const p0 = c.points[0];
    const p1 = c.points[Math.min(2, c.points.length - 1)];
    const hRad = Math.atan2(p1[0] - p0[0], -(p1[2] - p0[2]));
    const [lat, lon] = worldToLatLon(meta, p0[0], p0[2]);
    teleportTo(lat, lon, c.mode, (hRad * 180) / Math.PI, c.mode === 'flight' ? p0[1] : undefined);
  };

  const hud = new HudController(meta, vectors, searchItems, {
    onModeChange: setMode,
    onThemeChange: applyTheme,
    onSelectCourse: selectCourse,
    onTeleportLatLon: (lat, lon, mode, headingDeg) => teleportTo(lat, lon, mode, headingDeg),
    onToggleFlightSubMode: () => {
      flightCtrl.toggleSubMode();
      hud.setModeUI(simMode, flightCtrl.subMode, bikeCtrl.cameraMode, bikeCtrl.autoGear);
      touchCtrl.setModeLabels(simMode, flightCtrl.subMode);
    },
    onToggleBikeCam: () => {
      bikeCtrl.toggleCamera();
      hud.setModeUI(simMode, flightCtrl.subMode, bikeCtrl.cameraMode, bikeCtrl.autoGear);
    },
    onToggleAutoGear: () => {
      bikeCtrl.toggleAutoGear();
      hud.setModeUI(simMode, flightCtrl.subMode, bikeCtrl.cameraMode, bikeCtrl.autoGear);
    },
    onToggleSound: () => {
      const next = !sound.isEnabled();
      sound.setEnabled(next);
      return next;
    },
    onToggleSigns: () => {
      const next = !signboards.isEnabled();
      signboards.setEnabled(next);
      return next;
    },
    onFocusBuilding: (bIdx, mode) => {
      const c = buildings.getBuildingCenter(bIdx);
      if (!c) return;
      const [lat, lon] = worldToLatLon(meta, c.x, c.z + c.radius + 14);
      teleportTo(lat, lon, mode, 0, mode === 'flight' ? c.y + 42 : undefined);
      openInspector(bIdx);
    },
    onFocusStore: (sIdx) => {
      const sx = storesMeta.sX[sIdx];
      const sz = storesMeta.sZ[sIdx];
      const yawRad = (storesMeta.sYaw[sIdx] * Math.PI) / 180;
      // Stand right in front of the signboard facing it!
      const standX = sx + Math.sin(yawRad) * 14;
      const standZ = sz - Math.cos(yawRad) * 14;
      const faceDeg = (((yawRad + Math.PI) * 180) / Math.PI + 360) % 360;
      const [lat, lon] = worldToLatLon(meta, standX, standZ);
      teleportTo(lat, lon, 'bicycle', faceDeg);
      const bi = storesMeta.sBld[sIdx];
      if (bi >= 0) openInspector(bi);
    },
    onCloseInspector: () => {
      buildings.highlightBuilding(-1);
    },
  });

  hud.setActiveCourse(activeCourse);
  hud.setModeUI(simMode, flightCtrl.subMode, bikeCtrl.cameraMode, bikeCtrl.autoGear);
  touchCtrl.setModeLabels(simMode, flightCtrl.subMode);
  hud.setWeather(weather);
  applyTheme('aerial');

  // Keyboard handling
  const keys = new Set<string>();
  const synthKeys = new Set<string>();
  const isDown = (code: string) => keys.has(code) || synthKeys.has(code);

  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');

    if (e.key === '/' && !typing) {
      e.preventDefault();
      hud.focusSearch();
      return;
    }
    if (typing) {
      if (e.key === 'Escape') (target as HTMLInputElement).blur();
      return;
    }

    sound.unlock();
    if (['Tab', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
      e.preventDefault();
    }
    keys.add(e.code);

    if (e.code === 'Tab') {
      setMode(simMode === 'bicycle' ? 'flight' : 'bicycle');
    } else if (e.code === 'KeyV') {
      if (simMode === 'flight') {
        flightCtrl.toggleSubMode();
        hud.setModeUI(simMode, flightCtrl.subMode, bikeCtrl.cameraMode, bikeCtrl.autoGear);
      }
    } else if (e.code === 'KeyC') {
      if (simMode === 'bicycle') {
        bikeCtrl.toggleCamera();
        hud.setModeUI(simMode, flightCtrl.subMode, bikeCtrl.cameraMode, bikeCtrl.autoGear);
      }
    } else if (e.code === 'KeyQ' && simMode === 'bicycle') {
      bikeCtrl.shiftDown();
      hud.setModeUI(simMode, flightCtrl.subMode, bikeCtrl.cameraMode, bikeCtrl.autoGear);
    } else if (e.code === 'KeyE' && simMode === 'bicycle') {
      bikeCtrl.shiftUp();
      hud.setModeUI(simMode, flightCtrl.subMode, bikeCtrl.cameraMode, bikeCtrl.autoGear);
    } else if (e.code === 'KeyB') {
      sound.ringBell();
    } else if (e.code === 'KeyL') {
      hud.togglePins();
    } else if (e.code === 'KeyH') {
      hud.toggleHelp();
    } else if (e.code === 'KeyR' && activeCourse) {
      selectCourse(activeCourse.id);
    } else if (e.code === 'Digit1') applyTheme('aerial');
    else if (e.code === 'Digit2') applyTheme('twin');
    else if (e.code === 'Digit3') applyTheme('sunset');
    else if (e.code === 'Digit4') applyTheme('night');
  });

  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
  });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // Live Open-Meteo Seoul weather update (non-blocking)
  fetchLiveWeather().then((w) => {
    weather = w;
    hud.setWeather(w);
  });

  // Ready! Hide loading screen
  setLoading(100, '준비 완료!');
  const overlay = document.getElementById('loading-overlay')!;
  const hudRoot = document.getElementById('hud-root')!;
  hudRoot.classList.remove('hidden');
  setTimeout(() => {
    overlay.classList.add('fade-out');
    setTimeout(() => overlay.remove(), 480);
  }, 180);

  // Camera smoothing state
  const camPosSmooth = new THREE.Vector3();
  const camLookSmooth = new THREE.Vector3();
  let camInit = false;

  const getState = () => {
    const x = simMode === 'bicycle' ? bikeCtrl.x : flightCtrl.x;
    const y = simMode === 'bicycle' ? bikeCtrl.y : flightCtrl.y;
    const z = simMode === 'bicycle' ? bikeCtrl.z : flightCtrl.z;
    const loc = sampler.lookupLocation(x, z);
    const groundY = sampler.sampleTerrain(x, z);
    return {
      mode: simMode,
      theme: currentTheme,
      flightSubMode: flightCtrl.subMode,
      bikeCameraMode: bikeCtrl.cameraMode,
      x: Number(x.toFixed(1)),
      y: Number(y.toFixed(2)),
      z: Number(z.toFixed(1)),
      lat: Number(loc.lat.toFixed(5)),
      lon: Number(loc.lon.toFixed(5)),
      groundY: Number(groundY.toFixed(2)),
      agl: Number((y - groundY).toFixed(2)),
      speedKmh: Number(((simMode === 'bicycle' ? bikeCtrl.speed : flightCtrl.speed) * 3.6).toFixed(1)),
      headingDeg: Number(((((simMode === 'bicycle' ? bikeCtrl.heading : flightCtrl.heading) * 180) / Math.PI) + 360) % 360).toFixed(1),
      district: loc.district,
      dong: loc.dong,
      surfaceKind: simMode === 'bicycle' ? bikeCtrl.surfaceKind : 'air',
      surfaceName: simMode === 'bicycle' ? bikeCtrl.surfaceName : '서울 상공',
      onBridgeId: simMode === 'bicycle' ? bikeCtrl.onBridgeId : null,
      buildingCount: meta.stats.buildingCount,
      fps: currentFps,
    };
  };

  window.__SIM_DEBUG__ = {
    getState,
    setMode,
    setTheme: applyTheme,
    selectCourse,
    teleportTo,
    setCameraOffsets: (yaw: number, pitch: number) => {
      camYawOffset = yaw;
      camPitchOffset = pitch;
    },
    stepInput: async (action: string, durationMs = 1500) => {
      const mapping: Record<string, string[]> = {
        forward: ['KeyW'],
        sprint: ['KeyW', 'ShiftLeft'],
        left: ['KeyW', 'KeyA'],
        right: ['KeyW', 'KeyD'],
        boost: ['ShiftLeft'],
        up: ['Space'],
        down: ['KeyC'],
      };
      const codes = mapping[action] || [];
      codes.forEach((c) => synthKeys.add(c));
      await new Promise((r) => setTimeout(r, durationMs));
      codes.forEach((c) => synthKeys.delete(c));
      return getState();
    },
    simulateSteps: () => getState(),
    inspectBuilding: (bIdx: number) => {
      openInspector(bIdx);
      return {
        bIdx,
        name: storesMeta.bName[bIdx] || '',
        road: storesMeta.bRoad[bIdx] >= 0 ? storesMeta.roads[storesMeta.bRoad[bIdx]] : '',
        roadNo: storesMeta.bRoadNo[bIdx] || '',
        floors: buildingData.groundFloors[bIdx],
        usage: storesMeta.bUsage[bIdx] >= 0 ? storesMeta.usages[storesMeta.bUsage[bIdx]] : '',
        storeCount: signboards.getStoresForBuilding(bIdx).length,
      };
    },
    inspectNearestShopBuilding: () => {
      const px = simMode === 'bicycle' ? bikeCtrl.x : flightCtrl.x;
      const pz = simMode === 'bicycle' ? bikeCtrl.z : flightCtrl.z;
      let bestSi = -1, bestD2 = Infinity;
      for (let i = 0; i < storesMeta.sName.length; i++) {
        if (storesMeta.sBld[i] < 0) continue;
        const d2 = (storesMeta.sX[i] - px) ** 2 + (storesMeta.sZ[i] - pz) ** 2;
        if (d2 < bestD2) { bestD2 = d2; bestSi = i; }
      }
      if (bestSi < 0) return { found: false };
      const bi = storesMeta.sBld[bestSi];
      openInspector(bi);
      return {
        found: true,
        bIdx: bi,
        storeName: storesMeta.sName[bestSi],
        distM: Number(Math.sqrt(bestD2).toFixed(1)),
        bldName: storesMeta.bName[bi] || '',
        road: storesMeta.bRoad[bi] >= 0 ? storesMeta.roads[storesMeta.bRoad[bi]] : '',
        roadNo: storesMeta.bRoadNo[bi] || '',
        floors: buildingData.groundFloors[bi],
        usage: storesMeta.bUsage[bi] >= 0 ? storesMeta.usages[storesMeta.bUsage[bi]] : '',
        bldStores: signboards.getStoresForBuilding(bi).length,
      };
    },
    getStoreStats: () => ({
      totalStores: storesMeta.sName.length,
      visibleSigns: signboards.getVisibleSignCount(),
      registryMatched: meta.stats.registryMatchedCount ?? 0,
      searchIndexCount: searchItems.length,
    }),
  };

  // Main Animation Loop
  let lastTime = performance.now();
  let elapsed = 0;

  function stepFrame(dt: number, doRender = true) {
    elapsed += dt;

    // Gentle auto-return for camera yaw offset if not dragging in bike mode
    if (lookPointerId === null && simMode === 'bicycle' && Math.abs(camYawOffset) > 0.001) {
      camYawOffset *= Math.max(0, 1 - dt * 1.4);
    }

    const tState = touchCtrl.state;
    const touchForward = tState.active && tState.joyY < -0.15;
    const touchThrottle = touchForward ? Math.min(1, (-tState.joyY - 0.15) / 0.7) : 0;
    const touchSprint = tState.active && (tState.boost || tState.joyY < -0.88);
    const touchBrake = tState.active && (tState.down || tState.joyY > 0.32);

    if (simMode === 'bicycle') {
      gliderAvatar.root.visible = false;
      bikeCtrl.update(
        dt,
        {
          forward: isDown('KeyW') || isDown('ArrowUp') || touchForward,
          brake: isDown('KeyS') || isDown('ArrowDown') || isDown('Space') || touchBrake,
          left: isDown('KeyA') || isDown('ArrowLeft'),
          right: isDown('KeyD') || isDown('ArrowRight'),
          sprint: isDown('ShiftLeft') || isDown('ShiftRight') || touchSprint,
          jump: isDown('AltLeft') || isDown('AltRight') || (tState.active && tState.up),
          yawOffset: camYawOffset,
          pitchOffset: camPitchOffset,
          analogSteer: tState.active ? tState.joyX : 0,
          analogThrottle: touchThrottle,
        },
        sampler,
        weather,
        bikeAvatar
      );

      // Update camera (3rd-person dynamic chase OR 1st-person handlebar cockpit!)
      if (bikeCtrl.cameraMode === 'cockpit') {
        const headX = bikeCtrl.x;
        const headY = bikeCtrl.y + 1.58;
        const headZ = bikeCtrl.z;
        const lookYaw = bikeCtrl.heading + camYawOffset;
        const fx = Math.sin(lookYaw), fz = -Math.cos(lookYaw);
        camera.position.set(headX, headY, headZ);
        camera.lookAt(headX + fx * 30, headY - camPitchOffset * 12 + Math.atan(bikeCtrl.slopeGrade) * 18, headZ + fz * 30);
        camera.fov += (68 - camera.fov) * Math.min(1, dt * 6);
        camera.updateProjectionMatrix();
      } else {
        const orbitYaw = bikeCtrl.heading + camYawOffset;
        const dist = 7.4 + bikeCtrl.speed * 0.12;
        const targetPos = new THREE.Vector3(
          bikeCtrl.x - Math.sin(orbitYaw) * dist,
          bikeCtrl.y + 3.25 + camPitchOffset * 4.5,
          bikeCtrl.z + Math.cos(orbitYaw) * dist
        );
        const lookTarget = new THREE.Vector3(
          bikeCtrl.x + Math.sin(bikeCtrl.heading) * 14,
          bikeCtrl.y + 1.6 + Math.atan(bikeCtrl.slopeGrade) * 8,
          bikeCtrl.z - Math.cos(bikeCtrl.heading) * 14
        );
        if (!camInit) {
          camPosSmooth.copy(targetPos);
          camLookSmooth.copy(lookTarget);
          camInit = true;
        } else {
          camPosSmooth.lerp(targetPos, Math.min(1, dt * 10));
          camLookSmooth.lerp(lookTarget, Math.min(1, dt * 12));
        }
        // Prevent camera dipping below terrain
        const camGround = sampler.sampleTerrain(camPosSmooth.x, camPosSmooth.z);
        if (camPosSmooth.y < camGround + 1.2) camPosSmooth.y = camGround + 1.2;
        camera.position.copy(camPosSmooth);
        camera.lookAt(camLookSmooth);
        const targetFov = 60 + Math.min(12, bikeCtrl.speed * 0.65);
        camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 4);
        camera.updateProjectionMatrix();
      }

      if (doRender) {
        const loc = sampler.lookupLocation(bikeCtrl.x, bikeCtrl.z);
        hud.updateFrame(
          dt,
          'bicycle',
          bikeCtrl.x,
          bikeCtrl.y,
          bikeCtrl.z,
          bikeCtrl.heading,
          bikeCtrl.speed,
          loc.district,
          loc.dong,
          bikeCtrl.surfaceName,
          {
            slopePct: bikeCtrl.slopeGrade * 100,
            gear: bikeCtrl.gear,
            powerW: bikeCtrl.powerW,
            cadenceRpm: bikeCtrl.cadenceRpm,
          },
          camera
        );
      }
      sound.update(dt, bikeCtrl.speed, 'bicycle', bikeCtrl.coasting, isDown('ShiftLeft'));
    } else {
      bikeAvatar.root.visible = false;
      bikeAvatar.cockpitGroup.visible = false;
      flightCtrl.update(
        dt,
        {
          forward: isDown('KeyW') || isDown('ArrowUp'),
          back: isDown('KeyS') || isDown('ArrowDown'),
          left: isDown('KeyA') || isDown('ArrowLeft'),
          right: isDown('KeyD') || isDown('ArrowRight'),
          up: isDown('Space') || (tState.active && tState.up),
          down: isDown('KeyC') || (tState.active && tState.down),
          boost: isDown('ShiftLeft') || isDown('ShiftRight') || (tState.active && tState.boost),
          airbrake: isDown('ControlLeft') || isDown('ControlRight'),
          yawOffset: camYawOffset,
          pitchOffset: camPitchOffset,
          analogRoll: tState.active ? tState.joyX : 0,
          analogPitch: tState.active ? tState.joyY : 0,
        },
        sampler,
        weather,
        gliderAvatar
      );

      if (flightCtrl.subMode === 'glider') {
        const backDist = 14 + (isDown('ShiftLeft') ? 4.5 : 0);
        const orbitYaw = flightCtrl.heading + camYawOffset;
        const targetPos = new THREE.Vector3(
          flightCtrl.x - Math.sin(orbitYaw) * backDist,
          flightCtrl.y + 4.2 - Math.sin(flightCtrl.pitch) * 6 + camPitchOffset * 8,
          flightCtrl.z + Math.cos(orbitYaw) * backDist
        );
        const lookTarget = new THREE.Vector3(
          flightCtrl.x + Math.sin(flightCtrl.heading) * 60,
          flightCtrl.y + Math.sin(flightCtrl.pitch) * 50 - 3,
          flightCtrl.z - Math.cos(flightCtrl.heading) * 60
        );
        if (!camInit) {
          camPosSmooth.copy(targetPos);
          camLookSmooth.copy(lookTarget);
          camInit = true;
        } else {
          camPosSmooth.lerp(targetPos, Math.min(1, dt * 8));
          camLookSmooth.lerp(lookTarget, Math.min(1, dt * 10));
        }
        camera.position.copy(camPosSmooth);
        camera.lookAt(camLookSmooth);
        const targetFov = isDown('ShiftLeft') ? 76 : 62;
        camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 4);
        camera.updateProjectionMatrix();
      } else {
        const hdg = flightCtrl.heading + camYawOffset;
        camera.position.set(flightCtrl.x, flightCtrl.y, flightCtrl.z);
        camera.lookAt(
          flightCtrl.x + Math.sin(hdg) * 60,
          flightCtrl.y + Math.sin(flightCtrl.pitch) * 60,
          flightCtrl.z - Math.cos(hdg) * 60
        );
        camera.fov += (60 - camera.fov) * Math.min(1, dt * 5);
        camera.updateProjectionMatrix();
      }

      if (doRender) {
        const loc = sampler.lookupLocation(flightCtrl.x, flightCtrl.z);
        const groundY = sampler.sampleTerrain(flightCtrl.x, flightCtrl.z);
        hud.updateFrame(
          dt,
          'flight',
          flightCtrl.x,
          flightCtrl.y,
          flightCtrl.z,
          flightCtrl.heading,
          flightCtrl.speed,
          loc.district,
          loc.dong,
          flightCtrl.subMode === 'glider' ? '글라이더 비행' : '자유 호버 드론',
          {
            pitchRad: flightCtrl.pitch,
            rollRad: flightCtrl.roll,
            agl: flightCtrl.y - groundY,
          },
          camera
        );
      }
      sound.update(dt, flightCtrl.speed, 'flight', false, isDown('ShiftLeft'));
    }

    // Sky dome follows camera horizontally so horizon never clips
    sky.mesh.position.set(camera.position.x, 0, camera.position.z);
    sky.stars.position.set(camera.position.x, 0, camera.position.z);

    terrainAndWater.update(elapsed);
    bridgesAndLandmarks.update(dt, elapsed);
    roadAndCourse.update(elapsed);
    signboards.update(
      elapsed,
      simMode === 'bicycle' ? bikeCtrl.x : flightCtrl.x,
      simMode === 'bicycle' ? bikeCtrl.y : flightCtrl.y,
      simMode === 'bicycle' ? bikeCtrl.z : flightCtrl.z,
      camera,
      simMode === 'flight'
    );

    if (doRender) {
      renderer.render(scene, camera);
    }
  }

  // Expose deterministic simulateSteps on debug bridge
  const prevDebug = window.__SIM_DEBUG__!;
  window.__SIM_DEBUG__ = {
    ...prevDebug,
    simulateSteps: (action: string, steps = 240, fixedDt = 1 / 60) => {
      const mapping: Record<string, string[]> = {
        forward: ['KeyW'],
        sprint: ['KeyW', 'ShiftLeft'],
        left: ['KeyW', 'KeyA'],
        right: ['KeyW', 'KeyD'],
        boost: ['ShiftLeft'],
        up: ['Space'],
        down: ['KeyC'],
      };
      const codes = mapping[action] || [];
      codes.forEach((c) => synthKeys.add(c));
      for (let i = 0; i < steps; i++) {
        stepFrame(fixedDt, i === steps - 1);
      }
      codes.forEach((c) => synthKeys.delete(c));
      return getState();
    },
  };

  function animate(now: number) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;
    frameCount++;
    if (now - lastFpsSample >= 500) {
      currentFps = Number(((frameCount * 1000) / (now - lastFpsSample)).toFixed(1));
      frameCount = 0;
      lastFpsSample = now;
    }
    stepFrame(dt, true);
  }

  requestAnimationFrame(animate);
}

boot().catch((err) => {
  console.error(err);
  setLoading(100, `오류 발생: ${err.message}`);
});
