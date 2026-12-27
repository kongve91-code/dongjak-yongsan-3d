import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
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

type QualityMode = 'eco' | 'high';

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
      findBuildingByName: (substr: string) => number;
      inspectNearestShopBuilding: () => Record<string, unknown>;
      getStoreStats: () => Record<string, unknown>;
      waitForFullLoad: () => Promise<Record<string, unknown>>;
      getPerfStats: () => Record<string, unknown>;
      clickAtNormalized: (nx: number, ny: number) => number;
    };
  }
}

function setLoading(pct: number, msg: string) {
  const fill = document.getElementById('loading-bar-fill');
  const st = document.getElementById('loading-status');
  if (fill) fill.style.width = `${Math.max(4, Math.min(100, pct))}%`;
  if (st) st.textContent = msg;
}

const nextPaint = () =>
  new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    requestAnimationFrame(() => setTimeout(finish, 0));
    setTimeout(finish, 32);
  });

async function loadTextureFast(url: string): Promise<THREE.Texture> {
  if (typeof createImageBitmap === 'function') {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'flipY' });
    const tex = new THREE.Texture(bitmap);
    tex.needsUpdate = true;
    return tex;
  }
  const loader = new THREE.TextureLoader();
  return loader.loadAsync(url);
}

function createSafeRenderer(preferEco: boolean): THREE.WebGLRenderer {
  try {
    return new THREE.WebGLRenderer({
      antialias: !preferEco,
      powerPreference: 'default',
      logarithmicDepthBuffer: false,
    });
  } catch {
    return new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'default',
      logarithmicDepthBuffer: false,
    });
  }
}

function detectIntegratedGpu(renderer: THREE.WebGLRenderer): { isIntegrated: boolean; gpuName: string } {
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const gpuName = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '') : '';
    const isLowGpu = /Intel|UHD|Iris|Radeon\(TM\) Graphics|Apple M1|Adreno|Mali|SwiftShader|Basic Render/i.test(gpuName);
    const lowCores = (navigator.hardwareConcurrency || 4) <= 6;
    return { isIntegrated: isLowGpu || lowCores, gpuName };
  } catch {
    return { isIntegrated: true, gpuName: 'unknown' };
  }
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
  updateTheme: (theme: ThemeId, sunDir: THREE.Vector3) => void;
  updateTime: (elapsedSec: number) => void;
} {
  const uniforms = {
    uTop: { value: new THREE.Color('#2563eb') },
    uHorizon: { value: new THREE.Color('#cfe7fb') },
    uBottom: { value: new THREE.Color('#8cb5d9') },
    uSunDir: { value: new THREE.Vector3(-0.6, 0.45, 0.5).normalize() },
    uSunColor: { value: new THREE.Color('#fff5d6') },
    uCloudLit: { value: new THREE.Color('#ffffff') },
    uCloudShade: { value: new THREE.Color('#9ab4cf') },
    uCloudAmount: { value: 0.48 },
    uNight: { value: 0.0 },
    uTime: { value: 0.0 },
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
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uCloudLit;
      uniform vec3 uCloudShade;
      uniform float uCloudAmount;
      uniform float uNight;
      uniform float uTime;
      varying vec3 vPos;

      float skyHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float skyNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(skyHash(i), skyHash(i + vec2(1.0, 0.0)), u.x),
          mix(skyHash(i + vec2(0.0, 1.0)), skyHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
        for (int i = 0; i < 4; i++) {
          v += a * skyNoise(p);
          p = rot * p * 2.03 + vec2(11.3, 7.1);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 dir = normalize(vPos);
        float h = dir.y;
        vec3 col = h >= 0.0
          ? mix(uHorizon, uTop, pow(clamp(h, 0.0, 1.0), 0.55))
          : mix(uHorizon, uBottom, clamp(-h * 3.0, 0.0, 1.0));

        // Rayleigh/Mie solar or lunar disc + atmospheric scattering corona
        vec3 sd = normalize(uSunDir);
        float sunCos = max(dot(dir, sd), 0.0);
        float disc = smoothstep(0.99940, 0.99988, sunCos) * (uNight > 0.5 ? 0.95 : 1.55);
        float mie = (pow(sunCos, 6.0) * 0.16 + pow(sunCos, 48.0) * 0.30) * (uNight > 0.5 ? 0.18 : 0.65);
        col += uSunColor * (disc + mie);

        // Drifting 4-octave cumulus clouds with directional rim lighting
        if (h > 0.02 && uCloudAmount > 0.02) {
          vec2 cuv = dir.xz / (h + 0.15) * 1.35 + vec2(uTime * 0.0038, uTime * 0.0015);
          float n = fbm(cuv);
          float dens = smoothstep(1.0 - uCloudAmount, 1.02 - uCloudAmount * 0.45, n) * smoothstep(0.02, 0.20, h);
          if (dens > 0.005) {
            vec2 sunOff = normalize(sd.xz + vec2(0.001)) * 0.18;
            float nLit = fbm(cuv + sunOff);
            float lightMix = clamp((n - nLit) * 2.8 + 0.62, 0.0, 1.0);
            vec3 cCol = mix(uCloudShade, uCloudLit, lightMix);
            cCol += uSunColor * pow(sunCos, 8.0) * 0.38 * (1.0 - dens * 0.35);
            col = mix(col, cCol, dens * (uNight > 0.5 ? 0.45 : 0.84));
          }
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(18000, 32, 20), mat);

  const sCount = 780;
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

  const updateTheme = (theme: ThemeId, sunDir: THREE.Vector3) => {
    uniforms.uSunDir.value.copy(sunDir).normalize();
    if (theme === 'aerial') {
      uniforms.uTop.value.set('#2262c2');
      uniforms.uHorizon.value.set('#d4e8fb');
      uniforms.uBottom.value.set('#8db4d6');
      uniforms.uSunColor.value.set('#fff5d6');
      uniforms.uCloudLit.value.set('#ffffff');
      uniforms.uCloudShade.value.set('#8fb0cf');
      uniforms.uCloudAmount.value = 0.48;
      uniforms.uNight.value = 0.0;
      stars.visible = false;
    } else if (theme === 'twin') {
      uniforms.uTop.value.set('#050c1a');
      uniforms.uHorizon.value.set('#14253e');
      uniforms.uBottom.value.set('#07101f');
      uniforms.uSunColor.value.set('#7dd3fc');
      uniforms.uCloudAmount.value = 0.0;
      uniforms.uNight.value = 1.0;
      stars.visible = true;
    } else if (theme === 'sunset') {
      uniforms.uTop.value.set('#23255e');
      uniforms.uHorizon.value.set('#f59356');
      uniforms.uBottom.value.set('#7a3e3a');
      uniforms.uSunColor.value.set('#ffb35c');
      uniforms.uCloudLit.value.set('#ffd4a0');
      uniforms.uCloudShade.value.set('#5a3958');
      uniforms.uCloudAmount.value = 0.56;
      uniforms.uNight.value = 0.25;
      stars.visible = false;
    } else {
      uniforms.uTop.value.set('#020617');
      uniforms.uHorizon.value.set('#13213e');
      uniforms.uBottom.value.set('#060c1a');
      uniforms.uSunColor.value.set('#b9d4ff');
      uniforms.uCloudLit.value.set('#1e2d48');
      uniforms.uCloudShade.value.set('#08101f');
      uniforms.uCloudAmount.value = 0.34;
      uniforms.uNight.value = 1.0;
      stars.visible = true;
    }
  };

  return {
    mesh,
    stars,
    updateTheme,
    updateTime: (elapsedSec: number) => {
      uniforms.uTime.value = elapsedSec;
    },
  };
}

async function boot() {
  const bootT0 = performance.now();
  const dataUrl = (name: string) => `${import.meta.env.BASE_URL}data/${name}`;

  const isMobileLike = window.innerWidth <= 860;
  const preferEcoHint = isMobileLike || (navigator.hardwareConcurrency || 4) <= 6;

  // Stage 1: Fast Core Open (~4.7 MB raw) + background streaming of ortho2k & stores_and_meta!
  setLoading(12, '월드 메타데이터 및 지형(DEM) 불러오는 중...');
  await nextPaint();

  const ortho2kPromise = loadTextureFast(dataUrl('aerial_ortho_2k.jpg')).catch((err) => {
    console.warn('aerial_ortho_2k load failed:', err);
    return null;
  });
  const storesPromise = fetch(dataUrl('stores_and_meta.json'))
    .then((r) => r.json() as Promise<StoresAndMeta>)
    .catch((err) => {
      console.warn('stores_and_meta load failed:', err);
      return null;
    });

  const [meta, terrainAb, vectors, buildingsAb, searchItems] = await Promise.all([
    fetch(dataUrl('world_meta.json')).then((r) => r.json() as Promise<WorldMeta>),
    fetch(dataUrl('terrain.f32')).then((r) => r.arrayBuffer()),
    fetch(dataUrl('world_vectors.json')).then((r) => r.json() as Promise<WorldVectors>),
    fetch(dataUrl('buildings.bin')).then((r) => r.arrayBuffer()),
    fetch(dataUrl('search_index.json')).then((r) => r.json() as Promise<SearchItem[]>),
  ]);
  const terrainGrid = new Float32Array(terrainAb);

  setLoading(36, 'WebGL 렌더러 및 공간 충돌 격자 초기화 중...');
  await nextPaint();

  const root = document.getElementById('canvas-root')!;
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = createSafeRenderer(preferEcoHint);
  } catch {
    setLoading(100, 'WebGL을 사용할 수 없습니다. 브라우저 설정에서 하드웨어 가속을 켜거나 최신 Chrome/Edge로 접속하세요.');
    return;
  }

  const gpuInfo = detectIntegratedGpu(renderer);
  let qualityMode: QualityMode = isMobileLike || gpuInfo.isIntegrated ? 'eco' : 'high';
  let loadedHdOrtho = false;
  let loadingHdOrtho = false;
  let hdOrthoPromise: Promise<void> | null = null;

  const getTargetDpr = (mode: QualityMode) => {
    const dpr = window.devicePixelRatio || 1;
    if (mode === 'eco') return Math.min(dpr, isMobileLike ? 1.15 : 1.3);
    return Math.min(dpr, isMobileLike ? 1.5 : 2.0);
  };

  renderer.setPixelRatio(getTargetDpr(qualityMode));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.shadowMap.enabled = qualityMode === 'high';
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  root.appendChild(renderer.domElement);

  const buildingData = parseBuildingsBinary(buildingsAb);
  const sampler = new WorldSampler(meta, terrainGrid, vectors, buildingData);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0xd0e4f7, 0.00014);

  // PBR IBL environment reflections for glass curtain walls, steel bridge arches, bike & glider!
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.24;
  pmrem.dispose();

  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.8, 19000);
  scene.add(camera);

  // Selective Half-Float MSAA HDR Bloom Composer (lazily created for high-quality dusk/night/twin)
  let composer: EffectComposer | null = null;
  let bloomPass: UnrealBloomPass | null = null;
  const ensureComposer = () => {
    if (composer) return;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 });
    composer = new EffectComposer(renderer, rt);
    composer.setPixelRatio(getTargetDpr(qualityMode));
    composer.setSize(w, h);
    composer.addPass(new RenderPass(scene, camera));
    // High threshold (1.05) ensures ONLY true HDR lamps/lit windows/beacons bloom — crisp readable walls & signs!
    bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.18, 0.38, 1.05);
    composer.addPass(bloomPass);
    composer.addPass(new OutputPass());
  };

  const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x475569, 0.92);
  const sunLight = new THREE.DirectionalLight(0xfff6e5, 2.05);
  const currentSunDir = new THREE.Vector3(-0.56, 0.68, 0.47).normalize();
  sunLight.position.copy(currentSunDir).multiplyScalar(1100);
  sunLight.castShadow = qualityMode === 'high';
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 100;
  sunLight.shadow.camera.far = 2600;
  sunLight.shadow.camera.left = -460;
  sunLight.shadow.camera.right = 460;
  sunLight.shadow.camera.top = 460;
  sunLight.shadow.camera.bottom = -460;
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.035;
  const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.42);
  fillLight.position.set(1600, 1000, -1400);
  scene.add(hemiLight, sunLight, sunLight.target, fillLight);

  const sky = createSkyDome();
  scene.add(sky.mesh, sky.stars);

  setLoading(48, '한강 9대 교량·여의도·랜드마크·자전거도로 배치 중...');
  await nextPaint();

  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const terrainAndWater = new TerrainAndWater(
    meta,
    terrainGrid,
    null,
    vectors,
    sampler,
    maxAniso,
    qualityMode === 'eco'
  );
  const bridgesAndLandmarks = new BridgesAndLandmarks(meta, vectors, sampler);
  const roadAndCourse = new RoadAndCourseRenderer(vectors, sampler, qualityMode === 'eco');

  setLoading(56, '동작·여의도·용산 4.6만 동 3D 건물 청크 생성 중...');
  await nextPaint();

  const buildings = await BuildingRenderer.create(
    meta,
    buildingData,
    maxAniso,
    (done, total) => {
      setLoading(56 + Math.round((done / total) * 38), `3D 건물 청크 생성 중 (${done}/${total})...`);
    },
    nextPaint
  );

  scene.add(
    terrainAndWater.group,
    buildings.group,
    bridgesAndLandmarks.group,
    roadAndCourse.group
  );

  // Stage 2 refs (filled asynchronously without blocking first playable frame!)
  let storesMeta: StoresAndMeta | null = null;
  let signboards: SignboardManager | null = null;
  let bootStage2Ms = 0;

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

  const startLat = 37.5142;
  const startLon = 126.95694;
  const [sx, sz] = latLonToWorld(meta, startLat, startLon);
  const startHeading = (19.5 * Math.PI) / 180;
  bikeCtrl.place(sx, sz, startHeading, sampler, 26);
  flightCtrl.place(sx, 145, sz + 180, startHeading, sampler);
  if (activeCourse) roadAndCourse.setCourse(activeCourse);

  let lookPointerId: number | null = null;
  let downPtrX = 0;
  let downPtrY = 0;
  let lastPtrX = 0;
  let lastPtrY = 0;
  let camYawOffset = 0;
  let camPitchOffset = 0;
  const raycaster = new THREE.Raycaster();
  const ndcPtr = new THREE.Vector2();

  const openInspector = (bIdx: number) => {
    if (bIdx < 0 || bIdx >= buildingData.count) {
      buildings.highlightBuilding(-1);
      hud.hideInspector();
      return;
    }
    buildings.highlightBuilding(bIdx);
    const sList = signboards ? signboards.getStoresForBuilding(bIdx) : [];
    hud.showBuildingInspector(bIdx, buildingData, storesMeta, sList);
  };

  const pickAtNdc = (nx: number, ny: number): number => {
    ndcPtr.set(nx, ny);
    raycaster.setFromCamera(ndcPtr, camera);
    const o = raycaster.ray.origin;
    const d = raycaster.ray.direction;
    return sampler.pickBuildingByRay(o.x, o.y, o.z, d.x, d.y, d.z, 2600);
  };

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
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      openInspector(pickAtNdc(nx, ny));
    }
  };
  window.addEventListener('pointerup', endLook);
  window.addEventListener('pointercancel', endLook);

  const startHdOrthoStream = () => {
    if (loadedHdOrtho || loadingHdOrtho) return hdOrthoPromise;
    loadingHdOrtho = true;
    hdOrthoPromise = Promise.all([
      loadTextureFast(dataUrl('aerial_ortho_west.jpg')),
      loadTextureFast(dataUrl('aerial_ortho_east.jpg')),
    ])
      .then(([westTex, eastTex]) => {
        loadedHdOrtho = true;
        terrainAndWater.setHdDualAerialTextures(westTex, eastTex);
      })
      .catch((err) => {
        console.warn('HD z17 dual ortho load failed:', err);
        loadingHdOrtho = false;
      });
    return hdOrthoPromise;
  };

  const applyQualityMode = (next: QualityMode) => {
    qualityMode = next;
    renderer.setPixelRatio(getTargetDpr(qualityMode));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = next === 'high';
    sunLight.castShadow = next === 'high' && currentTheme !== 'night';
    if (next === 'high') {
      ensureComposer();
      composer?.setPixelRatio(getTargetDpr(qualityMode));
      composer?.setSize(window.innerWidth, window.innerHeight);
      bloomPass?.resolution.set(window.innerWidth, window.innerHeight);
      startHdOrthoStream();
    }
    hud.setQualityUI(qualityMode);
  };

  const applyTheme = (theme: ThemeId) => {
    currentTheme = theme;
    if (theme === 'aerial') {
      sunLight.color.setHex(0xfff6e5);
      sunLight.intensity = 2.05;
      currentSunDir.set(-1800, 2600, 1400).normalize();
      sunLight.castShadow = qualityMode === 'high';
      hemiLight.color.setHex(0xdbeafe);
      hemiLight.groundColor.setHex(0x475569);
      hemiLight.intensity = 0.85;
      (scene.fog as THREE.FogExp2).color.setHex(0xcce2f7);
      (scene.fog as THREE.FogExp2).density = 0.000105;
      scene.environmentIntensity = 0.24;
      renderer.toneMappingExposure = 1.02;
    } else if (theme === 'twin') {
      sunLight.color.setHex(0x7dd3fc);
      sunLight.intensity = 1.25;
      currentSunDir.set(1400, 2200, -1000).normalize();
      sunLight.castShadow = false;
      hemiLight.color.setHex(0x1e3a5f);
      hemiLight.groundColor.setHex(0x0b1526);
      hemiLight.intensity = 0.72;
      (scene.fog as THREE.FogExp2).color.setHex(0x0d1a2e);
      (scene.fog as THREE.FogExp2).density = 0.00010;
      scene.environmentIntensity = 0.08;
      renderer.toneMappingExposure = 1.02;
    } else if (theme === 'sunset') {
      sunLight.color.setHex(0xff9448);
      sunLight.intensity = 2.1;
      currentSunDir.set(-3400, 520, -120).normalize();
      sunLight.castShadow = qualityMode === 'high';
      hemiLight.color.setHex(0xf9a870);
      hemiLight.groundColor.setHex(0x2a1f3d);
      hemiLight.intensity = 0.62;
      (scene.fog as THREE.FogExp2).color.setHex(0xc96c4c);
      (scene.fog as THREE.FogExp2).density = 0.000135;
      scene.environmentIntensity = 0.14;
      renderer.toneMappingExposure = 0.96;
    } else {
      sunLight.color.setHex(0x6366f1);
      sunLight.intensity = 0.54;
      currentSunDir.set(1200, 1800, 1000).normalize();
      sunLight.castShadow = false;
      hemiLight.color.setHex(0x1e293b);
      hemiLight.groundColor.setHex(0x090f1d);
      hemiLight.intensity = 0.44;
      (scene.fog as THREE.FogExp2).color.setHex(0x070e1d);
      (scene.fog as THREE.FogExp2).density = 0.00012;
      scene.environmentIntensity = 0.03;
      renderer.toneMappingExposure = 1.04;
    }
    sunLight.position.copy(sunLight.target.position).addScaledVector(currentSunDir, 1100);
    sky.updateTheme(theme, currentSunDir);
    if (qualityMode === 'high' && theme !== 'aerial') {
      ensureComposer();
    }
    terrainAndWater.applyTheme(theme, currentSunDir);
    buildings.applyTheme(theme);
    bridgesAndLandmarks.applyTheme(theme);
    roadAndCourse.applyTheme(theme);
    signboards?.applyTheme(theme);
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

  let camInit = false;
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
    const hRad =
      headingDeg !== undefined
        ? (headingDeg * Math.PI) / 180
        : simMode === 'bicycle'
          ? bikeCtrl.heading
          : flightCtrl.heading;
    const m = targetMode ?? simMode;
    bikeCtrl.place(tx, tz, hRad, sampler, 45);
    const gY = sampler.sampleTerrain(tx, tz);
    flightCtrl.place(tx, altY ?? Math.max(gY + 110, 155), tz, hRad, sampler);
    simMode = m;
    camYawOffset = 0;
    camPitchOffset = 0;
    camInit = false;
    const loc = sampler.lookupLocation(tx, tz);
    lastLoc = loc;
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
      if (!signboards) return true;
      const next = !signboards.isEnabled();
      signboards.setEnabled(next);
      return next;
    },
    onToggleQuality: () => {
      const next: QualityMode = qualityMode === 'eco' ? 'high' : 'eco';
      applyQualityMode(next);
      return next;
    },
    onFocusBuilding: (bIdx, mode) => {
      const c = buildings.getBuildingCenter(bIdx);
      if (!c) return;
      const [lat, lon] = worldToLatLon(meta, c.x, c.z + c.radius + 14);
      teleportTo(lat, lon, mode, 0, mode === 'flight' ? c.y + 42 : undefined);
      openInspector(bIdx);
    },
    onFocusLatLonBuilding: (lat, lon, mode) => {
      const [tx, tz] = latLonToWorld(meta, lat, lon);
      const bIdx = sampler.findNearestBuildingAt(tx, tz, 36);
      if (bIdx >= 0) {
        const c = buildings.getBuildingCenter(bIdx);
        if (c) {
          const backDist = c.radius + (mode === 'flight' ? 95 : 22);
          const standX = c.x + backDist * 0.65;
          const standZ = c.z + backDist * 0.76;
          const hDeg = (Math.atan2(c.x - standX, -(c.z - standZ)) * 180) / Math.PI;
          const [camLat, camLon] = worldToLatLon(meta, standX, standZ);
          teleportTo(camLat, camLon, mode, hDeg, mode === 'flight' ? Math.max(c.y + 18, 95) : undefined);
          if (mode === 'flight') camPitchOffset = -0.20;
          openInspector(bIdx);
          return;
        }
      }
      teleportTo(lat, lon, mode);
    },
    onFocusStore: (sIdx) => {
      if (!storesMeta) return;
      const stX = storesMeta.sX[sIdx];
      const stZ = storesMeta.sZ[sIdx];
      const yawRad = (storesMeta.sYaw[sIdx] * Math.PI) / 180;
      const standX = stX + Math.sin(yawRad) * 14;
      const standZ = stZ - Math.cos(yawRad) * 14;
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
  hud.setQualityUI(qualityMode);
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
    const dpr = getTargetDpr(qualityMode);
    renderer.setPixelRatio(dpr);
    renderer.setSize(window.innerWidth, window.innerHeight);
    if (composer) {
      composer.setPixelRatio(dpr);
      composer.setSize(window.innerWidth, window.innerHeight);
      bloomPass?.resolution.set(window.innerWidth, window.innerHeight);
    }
  });

  fetchLiveWeather().then((w) => {
    weather = w;
    hud.setWeather(w);
  });

  const camPosSmooth = new THREE.Vector3();
  const camLookSmooth = new THREE.Vector3();
  let lastLoc = sampler.lookupLocation(bikeCtrl.x, bikeCtrl.z);
  let locAccum = 0;

  let frameCount = 0;
  let lastFpsSample = performance.now();
  let currentFps = 0;
  let lowFpsStreak = 0;
  let autoDowngraded = false;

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
      storesLoaded: storesMeta !== null,
      qualityMode,
      fps: currentFps,
    };
  };

  let lastTime = performance.now();
  let elapsed = 0;

  function stepFrame(dt: number, doRender = true) {
    elapsed += dt;
    locAccum += dt;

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
        const camGround = sampler.sampleTerrain(camPosSmooth.x, camPosSmooth.z);
        if (camPosSmooth.y < camGround + 1.2) camPosSmooth.y = camGround + 1.2;
        camera.position.copy(camPosSmooth);
        camera.lookAt(camLookSmooth);
        const targetFov = 60 + Math.min(12, bikeCtrl.speed * 0.65);
        camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 4);
        camera.updateProjectionMatrix();
      }

      if (doRender) {
        if (locAccum >= 0.085) {
          locAccum = 0;
          lastLoc = sampler.lookupLocation(bikeCtrl.x, bikeCtrl.z);
        }
        hud.updateFrame(
          dt,
          'bicycle',
          bikeCtrl.x,
          bikeCtrl.y,
          bikeCtrl.z,
          bikeCtrl.heading,
          bikeCtrl.speed,
          lastLoc.district,
          lastLoc.dong,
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
        if (locAccum >= 0.085) {
          locAccum = 0;
          lastLoc = sampler.lookupLocation(flightCtrl.x, flightCtrl.z);
        }
        const groundY = sampler.sampleTerrain(flightCtrl.x, flightCtrl.z);
        hud.updateFrame(
          dt,
          'flight',
          flightCtrl.x,
          flightCtrl.y,
          flightCtrl.z,
          flightCtrl.heading,
          flightCtrl.speed,
          lastLoc.district,
          lastLoc.dong,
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

    const focusX = simMode === 'bicycle' ? bikeCtrl.x : flightCtrl.x;
    const focusY = simMode === 'bicycle' ? bikeCtrl.y : flightCtrl.y;
    const focusZ = simMode === 'bicycle' ? bikeCtrl.z : flightCtrl.z;

    if (sunLight.castShadow) {
      const snapX = Math.round(focusX / 16) * 16;
      const snapZ = Math.round(focusZ / 16) * 16;
      sunLight.target.position.set(snapX, Math.max(meta.waterLevel, focusY), snapZ);
      sunLight.position.copy(sunLight.target.position).addScaledVector(currentSunDir, 1100);
    }

    sky.mesh.position.set(camera.position.x, 0, camera.position.z);
    sky.stars.position.set(camera.position.x, 0, camera.position.z);
    sky.updateTime(elapsed);

    terrainAndWater.update(elapsed);
    bridgesAndLandmarks.update(dt, elapsed);
    roadAndCourse.update(dt, elapsed);
    if (signboards) {
      signboards.update(elapsed, focusX, focusY, focusZ, camera, simMode === 'flight');
    }

    if (doRender) {
      if (qualityMode === 'high' && currentTheme !== 'aerial' && composer) {
        composer.render();
      } else {
        renderer.render(scene, camera);
      }
    }
  }

  // Render first playable frame immediately!
  stepFrame(1 / 60, true);
  const bootStage1Ms = Math.round(performance.now() - bootT0);

  setLoading(100, '준비 완료!');
  const overlay = document.getElementById('loading-overlay')!;
  const hudRoot = document.getElementById('hud-root')!;
  hudRoot.classList.remove('hidden');
  setTimeout(() => {
    overlay.classList.add('fade-out');
    setTimeout(() => overlay.remove(), 420);
  }, 120);

  // Stage 2: Seamless background attachment of 2K preview -> dual z17 HD ortho + 54k stores & upper-wall dong badges
  ortho2kPromise.then((tex) => {
    if (tex && !loadedHdOrtho) {
      terrainAndWater.setPreviewAerialTexture(tex);
    }
  });
  if (qualityMode === 'high') {
    startHdOrthoStream();
  }

  storesPromise.then((sm) => {
    if (!sm) return;
    storesMeta = sm;
    buildings.setBuildingNames(sm);
    signboards = new SignboardManager(sm, isMobileLike, qualityMode === 'eco', (bIdx, sIdx) => {
      if (bIdx >= 0) {
        openInspector(bIdx);
      } else {
        const [lat, lon] = worldToLatLon(meta, sm.sX[sIdx], sm.sZ[sIdx]);
        teleportTo(lat, lon, 'bicycle');
      }
    });
    signboards.applyTheme(currentTheme);
    scene.add(signboards.group);
    hud.setStoresMeta(sm);
    const activeBld = hud.getInspectedBuildingIdx();
    if (activeBld >= 0) openInspector(activeBld);
    bootStage2Ms = Math.round(performance.now() - bootT0);
  });

  const getStoreStats = () => ({
    totalStores: storesMeta ? storesMeta.sName.length : 0,
    visibleSigns: signboards ? signboards.getVisibleSignCount() : 0,
    registryMatched: meta.stats.registryMatchedCount ?? 0,
    searchIndexCount: searchItems.length + (storesMeta ? storesMeta.sName.length : 0),
    coreSearchCount: searchItems.length,
    storesLoaded: storesMeta !== null,
  });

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
    inspectBuilding: (bIdx: number) => {
      openInspector(bIdx);
      return {
        bIdx,
        name: storesMeta?.bName[bIdx] || '',
        road: storesMeta && storesMeta.bRoad[bIdx] >= 0 ? storesMeta.roads[storesMeta.bRoad[bIdx]] : '',
        roadNo: storesMeta?.bRoadNo[bIdx] || '',
        floors: buildingData.groundFloors[bIdx],
        usage: storesMeta && storesMeta.bUsage[bIdx] >= 0 ? storesMeta.usages[storesMeta.bUsage[bIdx]] : '',
        storeCount: signboards ? signboards.getStoresForBuilding(bIdx).length : 0,
      };
    },
    findBuildingByName: (substr: string) => {
      if (!storesMeta) return -1;
      for (let i = 0; i < storesMeta.bName.length; i++) {
        if ((storesMeta.bName[i] || '').includes(substr)) return i;
      }
      return -1;
    },
    inspectNearestShopBuilding: () => {
      if (!storesMeta) return { found: false, reason: 'stores_loading' };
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
        bldStores: signboards ? signboards.getStoresForBuilding(bi).length : 0,
      };
    },
    getStoreStats,
    waitForFullLoad: async () => {
      await Promise.all([ortho2kPromise, storesPromise, hdOrthoPromise ?? Promise.resolve()]);
      await nextPaint();
      return getStoreStats();
    },
    getPerfStats: () => ({
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      pixelRatio: Number(renderer.getPixelRatio().toFixed(2)),
      qualityMode,
      hdOrthoLoaded: loadedHdOrtho,
      shadowsEnabled: renderer.shadowMap.enabled,
      gpuName: gpuInfo.gpuName,
      bootStage1Ms,
      bootStage2Ms,
    }),
    clickAtNormalized: (nx: number, ny: number) => {
      const bi = pickAtNdc(nx, ny);
      openInspector(bi);
      return bi;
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

      // Adaptive FPS governor (ignores occluded <=5 FPS background tab throttling!)
      if (!autoDowngraded && !document.hidden && elapsed > 2.5 && currentFps > 5 && currentFps < 38) {
        lowFpsStreak++;
        if (lowFpsStreak >= 3) {
          autoDowngraded = true;
          qualityMode = 'eco';
          hud.setQualityUI('eco');
          renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 0.95));
          renderer.setSize(window.innerWidth, window.innerHeight);
        }
      } else {
        lowFpsStreak = 0;
      }
    }
    stepFrame(dt, true);
  }

  requestAnimationFrame(animate);
}

boot().catch((err) => {
  console.error(err);
  setLoading(100, `오류 발생: ${err.message}`);
});
