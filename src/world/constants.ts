export type SimMode = 'bicycle' | 'flight';
export type FlightSubMode = 'glider' | 'drone';
export type BikeCameraMode = 'chase' | 'cockpit';
export type ThemeId = 'aerial' | 'twin' | 'sunset' | 'night';

export interface WorldMeta {
  version: string;
  generatedAt: string;
  originLat: number;
  originLon: number;
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  metersPerDegLat: number;
  metersPerDegLon: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  worldWidth: number;
  worldDepth: number;
  terrainW: number;
  terrainH: number;
  orthoW: number;
  orthoH: number;
  waterLevel: number;
  stats: {
    buildingCount: number;
    buildingVertices: number;
    registryMatchedCount?: number;
    storeCount?: number;
    bridgeCount: number;
    cyclewayCount: number;
    roadCount: number;
    stationCount: number;
    bikeRentalCount: number;
    searchIndexCount: number;
  };
  sources: string[];
}

export interface BridgeDef {
  id: string;
  name: string;
  style: 'arch_hangang' | 'arch_dongjak' | 'arch_seogang' | 'jamsu' | 'banpo' | 'girder' | 'rail_truss' | 'ramp';
  deckType: 'bridge' | 'cycleway' | 'rail';
  halfWidth: number;
  points: [number, number, number][]; // [x, y, z]
}

export interface PolylineFeature {
  name: string;
  cls?: string;
  pts: [number, number][];
}

export interface GreenPoly {
  kind: 'park' | 'forest';
  pts: [number, number][];
}

export interface CourseDef {
  id: string;
  name: string;
  badge: string;
  mode: SimMode;
  desc: string;
  color: string;
  totalDistMeters: number;
  points: [number, number, number, number][]; // [x, y, z, cumDist]
}

export interface LandmarkDef {
  id: string;
  name: string;
  district: string;
  lat: number;
  lon: number;
  kind: string;
  elev: number;
}

export interface DongNode {
  name: string;
  lat: number;
  lon: number;
  place: string;
}

export interface StationNode {
  name: string;
  lat: number;
  lon: number;
}

export interface WorldVectors {
  dongjakRings: [number, number][][];
  yongsanRings: [number, number][][];
  yeouidoRings: [number, number][][];
  nodeulseomRings: [number, number][][];
  dongs: DongNode[];
  stations: StationNode[];
  bikeRentals: [number, number][];
  bridges: BridgeDef[];
  cycleways: PolylineFeature[];
  mainRoads: PolylineFeature[];
  greenPolys: GreenPoly[];
  courses: CourseDef[];
  landmarks: LandmarkDef[];
}

export interface SearchItem {
  name: string;
  kind: string;
  district: string;
  lat: number;
  lon: number;
  height?: number;
}

export interface WeatherState {
  tempC: number;
  windSpeedMs: number;
  windDirDeg: number; // meteorological: blowing FROM direction (0=N, 90=E)
  windVecX: number; // world +X (East) blowing TO
  windVecZ: number; // world +Z (South) blowing TO
  weatherCode: number;
  icon: string;
  label: string;
  isLive: boolean;
}

export interface BuildingFootprintData {
  version: number;
  count: number;
  baseY: Float32Array;
  topY: Float32Array;
  vStart: Uint32Array;
  vCount: Uint16Array;
  styleType: Uint8Array;
  districtCode: Uint8Array;
  groundFloors: Uint8Array;
  underFloors: Uint8Array;
  roofType: Uint8Array;
  yearOffset: Uint8Array; // year - 1900 (0 = unknown)
  seed: Float32Array;
  vertices: Float32Array; // [x, z, x, z, ...]
}

export interface StoreCatDef {
  name: string;
  bg: string;
  fg: string;
}

export interface StoresAndMeta {
  // String dictionaries for compact gzip transfer
  roads: string[];
  dongs: string[];
  usages: string[];
  structs: string[];
  cats: StoreCatDef[];
  // Per-building attributes (indexed by bIdx; sparse or full arrays)
  bName: string[];
  bRoad: number[]; // index into roads (-1 = none)
  bRoadNo: string[];
  bDong: number[]; // index into dongs (-1 = none)
  bLot: string[];
  bUsage: number[]; // index into usages (-1 = none)
  bStruct: number[]; // index into structs (-1 = none)
  // Full store inventory
  sName: string[];
  sCat: number[]; // index into cats
  sX: number[];
  sY: number[];
  sZ: number[];
  sYaw: number[]; // outward wall normal azimuth in integer degrees
  sFloor: number[]; // negative = underground (e.g. -1 = B1), 0 = unknown/1F, 1..N
  sBld: number[]; // owning building index (-1 if unmatched)
}

export interface SurfaceSample {
  elevation: number;
  slopeGrade: number; // rise/run (e.g. 0.08 = +8%)
  surfaceKind: 'cycleway' | 'bridge' | 'road' | 'ground' | 'water';
  surfaceName: string;
  onBridgeId: string | null;
}

export interface PresetSpot {
  id: string;
  label: string;
  lat: number;
  lon: number;
  defaultMode: SimMode;
  headingDeg?: number;
}

export const QUICK_PRESETS: PresetSpot[] = [
  { id: 'twinpark', label: '🏠 본동 래미안트윈파크', lat: 37.5131, lon: 126.9522, defaultMode: 'flight', headingDeg: 325 },
  { id: 'thehyundai', label: '더현대·파크원(여의도)', lat: 37.5260, lon: 126.9242, defaultMode: 'flight', headingDeg: 90 },
  { id: 'ifc', label: '여의도 IFC·콘래드', lat: 37.5240, lon: 126.9225, defaultMode: 'flight', headingDeg: 68 },
  { id: 'assembly', label: '국회의사당(여의도)', lat: 37.5290, lon: 126.9175, defaultMode: 'flight', headingDeg: 315 },
  { id: '63square', label: '여의도 63스퀘어', lat: 37.5180, lon: 126.9428, defaultMode: 'flight', headingDeg: 315 },
  { id: 'noryangjin', label: '노량진·수산시장', lat: 37.5133, lon: 126.9421, defaultMode: 'bicycle', headingDeg: 90 },
  { id: 'sangdo', label: '상도·장승배기', lat: 37.5030, lon: 126.9478, defaultMode: 'bicycle', headingDeg: 10 },
  { id: 'heukseok', label: '흑석·중앙대', lat: 37.5068, lon: 126.9586, defaultMode: 'bicycle', headingDeg: 55 },
  { id: 'hangang_br', label: '한강대교·노들섬', lat: 37.5155, lon: 126.9575, defaultMode: 'bicycle', headingDeg: 19.4 },
  { id: 'dongjak_br', label: '동작대교·현충원', lat: 37.5065, lon: 126.9811, defaultMode: 'bicycle', headingDeg: 6 },
  { id: 'ichon', label: '이촌한강공원', lat: 37.5186, lon: 126.9722, defaultMode: 'bicycle', headingDeg: 270 },
  { id: 'jamsu', label: '잠수교·서빙고', lat: 37.5158, lon: 126.9946, defaultMode: 'bicycle', headingDeg: 335 },
  { id: 'yongsan', label: '용산역·아모레', lat: 37.5287, lon: 126.9679, defaultMode: 'bicycle', headingDeg: 300 },
  { id: 'namsan', label: '남산 N서울타워', lat: 37.5512, lon: 126.9873, defaultMode: 'flight', headingDeg: 210 },
];

export function latLonToWorld(meta: WorldMeta, lat: number, lon: number): [number, number] {
  return [
    (lon - meta.originLon) * meta.metersPerDegLon,
    -(lat - meta.originLat) * meta.metersPerDegLat,
  ];
}

export function worldToLatLon(meta: WorldMeta, x: number, z: number): [number, number] {
  return [
    meta.originLat - z / meta.metersPerDegLat,
    meta.originLon + x / meta.metersPerDegLon,
  ];
}

export function headingToCompass(headingRad: number): string {
  // headingRad: 0 = North (-Z), +PI/2 = East (+X)
  const deg = ((headingRad * 180) / Math.PI + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round(deg / 45) % 8;
  return `${dirs[idx]} ${String(Math.round(deg)).padStart(3, '0')}°`;
}

export function formatFloorLabel(floor: number): string {
  if (floor < 0) return `B${Math.abs(floor)}`;
  if (floor === 0) return '1F';
  return `${floor}F`;
}

export function parseBuildingsBinary(ab: ArrayBuffer): BuildingFootprintData {
  const dv = new DataView(ab);
  const magic =
    String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'DY3B') {
    throw new Error(`Invalid buildings.bin magic: ${magic}`);
  }
  const version = dv.getUint32(4, true);
  const count = dv.getUint32(8, true);
  const vertexCount = dv.getUint32(12, true);
  const baseY = new Float32Array(count);
  const topY = new Float32Array(count);
  const vCount = new Uint16Array(count);
  const styleType = new Uint8Array(count);
  const districtCode = new Uint8Array(count);
  const vStart = new Uint32Array(count);
  const seed = new Float32Array(count);
  const groundFloors = new Uint8Array(count);
  const underFloors = new Uint8Array(count);
  const roofType = new Uint8Array(count);
  const yearOffset = new Uint8Array(count);

  const stride = version >= 2 ? 28 : 24;
  let off = 16;
  for (let i = 0; i < count; i++) {
    baseY[i] = dv.getFloat32(off, true);
    topY[i] = dv.getFloat32(off + 4, true);
    vCount[i] = dv.getUint16(off + 8, true);
    styleType[i] = dv.getUint8(off + 10);
    districtCode[i] = dv.getUint8(off + 11);
    vStart[i] = dv.getUint32(off + 12, true);
    seed[i] = dv.getFloat32(off + 16, true);
    if (version >= 2) {
      groundFloors[i] = dv.getUint8(off + 20);
      underFloors[i] = dv.getUint8(off + 21);
      roofType[i] = dv.getUint8(off + 22);
      yearOffset[i] = dv.getUint8(off + 23);
    }
    off += stride;
  }
  const vertices = new Float32Array(ab, off, vertexCount * 2);
  return {
    version,
    count,
    baseY,
    topY,
    vStart,
    vCount,
    styleType,
    districtCode,
    groundFloors,
    underFloors,
    roofType,
    yearOffset,
    seed,
    vertices,
  };
}
