import type {
  BuildingStyle,
  LightingPreset,
  MaterialOverride,
  TerrainStyle,
  VegetationStyle,
  WorldState,
} from '@/types/world';

export const APP_NAME = 'Atlas 3D';
export const APP_TAGLINE = 'Transform any 2D map into an explorable 3D world.';

/** World is a square WORLD_SIZE x WORLD_SIZE units, centered on origin. */
export const WORLD_SIZE = 420;
/** Heightfield samples per side. */
export const HEIGHTFIELD_RES = 176;
/** Cells along each side of the grid a map picture is read into. */
export const MAP_ANALYSIS_RES = 192;
/** Carriageway of an ordinary street, in metres. */
export const BASE_ROAD_WIDTH = 6.2;

export const STORAGE_PREFIX = 'atlas3d:';
export const DB_NAME = 'atlas3d';
export const DB_VERSION = 1;

export const OLLAMA_DEFAULT_URL = 'http://127.0.0.1:11434';
export const OLLAMA_DEFAULT_MODEL = 'gemma4:31b-cloud';
// Same-origin proxy that serves the assistant to visitors without Ollama
// (enabled by setting ASSISTANT_API_KEY on the deployment).
export const HOSTED_ASSISTANT_URL = '/api/assistant';

export const DEFAULT_WORLD: WorldState = {
  seed: 20260707,
  terrain: { style: 'rolling', amplitude: 26, frequency: 1, octaves: 5, waterLevel: 0.18, rivers: 1 },
  water: { enabled: true },
  city: { enabled: true, style: 'modern', layout: 'grid', density: 0.55, maxFloors: 14, extent: 0.55 },
  roads: { widthScale: 1, sidewalks: true },
  vegetation: { enabled: true, style: 'mixed', density: 0.5 },
  lighting: { preset: 'day', fog: 0.25, exposure: 1 },
  effects: { particles: 'none' },
  materials: { override: 'none' },
  map: { enabled: false, analysis: null },
};

/* ------------------------------------------------------------------ */
/* Lighting                                                            */
/* ------------------------------------------------------------------ */

export interface LightingPresetDef {
  label: string;
  /** Sun spherical coords in degrees. */
  elevation: number;
  azimuth: number;
  sunIntensity: number;
  sunColor: string;
  ambient: number;
  /** Atmospheric scattering for clear skies; null uses the zenith color instead. */
  sky: {
    turbidity: number;
    rayleigh: number;
    mieCoefficient: number;
    mieDirectionalG: number;
    /** Contrast and brightness of the finished sky. */
    air: [number, number];
  } | null;
  zenith: string;
  background: string;
  fogColor: string;
  fogBase: number;
  /** 0 clear, 1 closed. */
  clouds: number;
  /** Sunlit and shaded sides of the clouds. */
  cloudColors: [string, string];
  /** Breeze strength: 1 moves leaves, 2 bends trees. */
  wind: number;
  stars: boolean;
  /** Emissive intensity of building windows. */
  windowGlow: number;
  exposure: number;
  /** Light from the sky above and off the ground below, where the sun does not reach, and its strength. */
  shade: [string, string, number];
  /** How much of the sunlight the haze catches, and the height at which a third of it is left. */
  haze: { glow: number; height: number };
  /** Strength of the sun's rays through the haze; 0 where there are none to see. */
  beams: number;
}

export const LIGHTING_PRESETS: Record<LightingPreset, LightingPresetDef> = {
  day: {
    label: 'Midday',
    elevation: 48, azimuth: 130, sunIntensity: 6.6, sunColor: '#fff0da',
    ambient: 0.75,
    sky: { turbidity: 1.8, rayleigh: 0.72, mieCoefficient: 0.003, mieDirectionalG: 0.78, air: [2.6, 0.42] },
    zenith: '#3f78b5', background: '#cddce6', fogColor: '#cddbe5', fogBase: 0.0009,
    clouds: 0.47, cloudColors: ['#ffffff', '#b7c4d2'], wind: 1, stars: false, windowGlow: 0, exposure: 0.64,
    shade: ['#cbdcf8', '#a0967a', 1.4], haze: { glow: 0.035, height: 95 }, beams: 0,
  },
  dawn: {
    label: 'Dawn',
    elevation: 9, azimuth: 85, sunIntensity: 5.4, sunColor: '#ffc48a',
    ambient: 0.5,
    sky: { turbidity: 4, rayleigh: 1.1, mieCoefficient: 0.004, mieDirectionalG: 0.82, air: [1.5, 0.5] },
    zenith: '#6d86a8', background: '#cfc5cd', fogColor: '#cac3cd', fogBase: 0.0017,
    clouds: 0.44, cloudColors: ['#ffe0c4', '#a59cab'], wind: 0.6, stars: false, windowGlow: 0.55, exposure: 0.69,
    shade: ['#8fb0f5', '#5f6478', 2], haze: { glow: 0.24, height: 42 }, beams: 0.9,
  },
  sunset: {
    label: 'Sunset',
    elevation: 6, azimuth: 255, sunIntensity: 3.8, sunColor: '#ff9a55',
    ambient: 0.4,
    sky: { turbidity: 6, rayleigh: 1.5, mieCoefficient: 0.006, mieDirectionalG: 0.84, air: [1.45, 0.42] },
    zenith: '#58688c', background: '#dba784', fogColor: '#cfa692', fogBase: 0.0012,
    clouds: 0.48, cloudColors: ['#ffbd8a', '#8c7488'], wind: 0.8, stars: false, windowGlow: 0.95, exposure: 0.66,
    shade: ['#7f9ceb', '#5b566c', 1.35], haze: { glow: 0.22, height: 46 }, beams: 1,
  },
  night: {
    label: 'Night',
    elevation: 34, azimuth: 200, sunIntensity: 1.5, sunColor: '#a9bdea',
    ambient: 1.5,
    sky: null,
    zenith: '#0b1424', background: '#1d2a40', fogColor: '#1b2638', fogBase: 0.0013,
    clouds: 0.34, cloudColors: ['#3a4a66', '#141d30'], wind: 0.6, stars: true, windowGlow: 1.35, exposure: 0.9,
    shade: ['#4468b4', '#22242e', 2.3], haze: { glow: 0.05, height: 70 }, beams: 0,
  },
  overcast: {
    label: 'Overcast',
    elevation: 46, azimuth: 150, sunIntensity: 1.1, sunColor: '#e6ebf0',
    ambient: 1.35,
    sky: null,
    zenith: '#87939e', background: '#aab4bb', fogColor: '#a9b3ba', fogBase: 0.0026,
    clouds: 0.98, cloudColors: ['#c9d0d5', '#828d97'], wind: 1.25, stars: false, windowGlow: 0.3, exposure: 0.74,
    shade: ['#b4bfc9', '#6d6f6c', 1.3], haze: { glow: 0.06, height: 80 }, beams: 0,
  },
  rain: {
    label: 'Rainy evening',
    elevation: 24, azimuth: 210, sunIntensity: 0.6, sunColor: '#b4c2d2',
    ambient: 1.3,
    sky: null,
    zenith: '#3f4a55', background: '#5f6b76', fogColor: '#5d6973', fogBase: 0.004,
    clouds: 1, cloudColors: ['#7a8691', '#3b454f'], wind: 1.8, stars: false, windowGlow: 1.05, exposure: 0.8,
    shade: ['#6a7d92', '#33383d', 1.25], haze: { glow: 0.22, height: 60 }, beams: 0.6,
  },
  cyberpunk: {
    label: 'Cyberpunk night',
    elevation: 28, azimuth: 0, sunIntensity: 0.5, sunColor: '#93a2d8',
    ambient: 1.6,
    sky: null,
    zenith: '#0b0d18', background: '#352c4d', fogColor: '#33294a', fogBase: 0.0034,
    clouds: 0.8, cloudColors: ['#54446a', '#1b1927'], wind: 0.9, stars: false, windowGlow: 1.6, exposure: 0.88,
    shade: ['#465aa8', '#7d3a68', 2.4], haze: { glow: 0.08, height: 60 }, beams: 0,
  },
};

/* ------------------------------------------------------------------ */
/* Architecture                                                        */
/* ------------------------------------------------------------------ */

export interface BuildingStyleDef {
  label: string;
  walls: string[];
  roofs: string[];
  roofType: 'flat' | 'pyramid' | 'pagoda';
  floorHeight: number;
  minFootprint: number;
  maxFootprint: number;
  roughness: number;
  metalness: number;
  windowColor: string;
  /** Multiplier applied to city.maxFloors — medieval towns stay low. */
  heightBias: number;
}

export const BUILDING_STYLES: Record<BuildingStyle, BuildingStyleDef> = {
  modern: {
    label: 'Modern',
    walls: ['#cdc6b9', '#b4b3ae', '#dcd9d1', '#a59f94', '#8d9296', '#c2b39c', '#b7bdc0'],
    roofs: ['#6b7076', '#5d6268'],
    roofType: 'flat', floorHeight: 3.1, minFootprint: 8, maxFootprint: 15,
    roughness: 0.5, metalness: 0.12, windowColor: '#ffd98a', heightBias: 1,
  },
  medieval: {
    label: 'Medieval',
    walls: ['#c8b59a', '#bfa886', '#a89070', '#d3c3ab', '#9c8a70', '#b59d7e'],
    roofs: ['#7a4a32', '#6d4530', '#83543a', '#5f3d2a'],
    roofType: 'pyramid', floorHeight: 2.9, minFootprint: 6, maxFootprint: 12,
    roughness: 0.92, metalness: 0.02, windowColor: '#ffbf66', heightBias: 0.28,
  },
  japanese: {
    label: 'Japanese',
    walls: ['#e8e0d0', '#ddd2bd', '#cfc3ab', '#b7a284', '#8c7860'],
    roofs: ['#3d4148', '#33373d', '#4a4e55', '#5b4636'],
    roofType: 'pagoda', floorHeight: 2.8, minFootprint: 7, maxFootprint: 13,
    roughness: 0.85, metalness: 0.05, windowColor: '#ffd9a0', heightBias: 0.22,
  },
  cyberpunk: {
    label: 'Cyberpunk',
    walls: ['#3a3f4c', '#31353f', '#474d5d', '#2b2e38', '#525869'],
    roofs: ['#262932', '#2f333f'],
    roofType: 'flat', floorHeight: 3.2, minFootprint: 8, maxFootprint: 17,
    roughness: 0.32, metalness: 0.3, windowColor: '#59f0ff', heightBias: 1.6,
  },
  nordic: {
    label: 'Nordic',
    walls: ['#84402f', '#7d5136', '#3f4a52', '#c8beac', '#5d6b5a', '#96573b'],
    roofs: ['#2e3338', '#3a4046', '#443d33'],
    roofType: 'pyramid', floorHeight: 2.9, minFootprint: 6, maxFootprint: 11,
    roughness: 0.88, metalness: 0.03, windowColor: '#ffcf7d', heightBias: 0.24,
  },
  industrial: {
    label: 'Industrial',
    walls: ['#8a8078', '#75706a', '#9b9288', '#6a655f', '#935a4b'],
    roofs: ['#4c4844', '#57534e'],
    roofType: 'flat', floorHeight: 4.2, minFootprint: 12, maxFootprint: 22,
    roughness: 0.68, metalness: 0.15, windowColor: '#cfe3ff', heightBias: 0.45,
  },
};

/* ------------------------------------------------------------------ */
/* Materials                                                           */
/* ------------------------------------------------------------------ */

export interface MaterialOverrideDef {
  label: string;
  walls: string[];
  roofs: string[];
  roughness: number;
  metalness: number;
}

export const MATERIAL_OVERRIDES: Record<Exclude<MaterialOverride, 'none'>, MaterialOverrideDef> = {
  marble: { label: 'Marble', walls: ['#e8e6e1', '#dcd9d2', '#f0eee9', '#cfccc5'], roofs: ['#d5d2cb'], roughness: 0.18, metalness: 0.02 },
  walnut: { label: 'Dark walnut', walls: ['#4a3527', '#3d2c20', '#57402f', '#332419'], roofs: ['#2b1f16'], roughness: 0.6, metalness: 0.0 },
  concrete: { label: 'Concrete', walls: ['#9d9d99', '#8f8f8b', '#a8a8a4', '#83837f'], roofs: ['#787874'], roughness: 0.95, metalness: 0.0 },
  sandstone: { label: 'Sandstone', walls: ['#d9bd93', '#cfb083', '#e3caa2', '#c2a273'], roofs: ['#b39468'], roughness: 0.9, metalness: 0.0 },
  obsidian: { label: 'Obsidian', walls: ['#17181c', '#101114', '#1e2026', '#0b0c0f'], roofs: ['#0e0f12'], roughness: 0.12, metalness: 0.35 },
  copper: { label: 'Copper', walls: ['#a5673f', '#96582f', '#b3764c', '#8a4f2a'], roofs: ['#5e8f74'], roughness: 0.35, metalness: 0.85 },
};

/* ------------------------------------------------------------------ */
/* Vegetation                                                          */
/* ------------------------------------------------------------------ */

export interface VegetationStyleDef {
  label: string;
  canopy: string[];
  trunk: string;
  /** Probability a given tree is a conifer (kind 0). */
  coniferBias: number;
  scale: [number, number];
}

export const VEGETATION_STYLES: Record<VegetationStyle, VegetationStyleDef> = {
  mixed: { label: 'Mixed forest', canopy: ['#5e7c47', '#6d8e52', '#516d3e', '#7fa05f'], trunk: '#5a4632', coniferBias: 0.45, scale: [0.8, 1.5] },
  pine: { label: 'Pine', canopy: ['#42603c', '#385433', '#4d6b45', '#324b2d'], trunk: '#4c3f2f', coniferBias: 0.95, scale: [0.9, 1.7] },
  oak: { label: 'Oak', canopy: ['#6a8c4a', '#77995c', '#5c7c41', '#84a66a'], trunk: '#5e4a33', coniferBias: 0.05, scale: [0.9, 1.6] },
  palm: { label: 'Palm', canopy: ['#6c9c50', '#7cad5e', '#618c47'], trunk: '#87704f', coniferBias: 0.0, scale: [0.8, 1.3] },
  sparse: { label: 'Sparse scrub', canopy: ['#8d8d5b', '#9c9468', '#7c7c4f'], trunk: '#6a5940', coniferBias: 0.3, scale: [0.5, 0.9] },
};

/* ------------------------------------------------------------------ */
/* Terrain palettes                                                    */
/* ------------------------------------------------------------------ */

export interface TerrainPalette {
  /** [sand, low grass, high grass, rock, peak] as hex. */
  stops: [string, string, string, string, string];
}

export const TERRAIN_PALETTES: Record<TerrainStyle, TerrainPalette> = {
  flat: { stops: ['#c9b78f', '#7d8f56', '#6e8250', '#8a8574', '#b5b3a8'] },
  plains: { stops: ['#c9b78f', '#82945a', '#6f8750', '#8d8977', '#c2c0b5'] },
  rolling: { stops: ['#c4b189', '#7c8f55', '#63784a', '#87826f', '#cfcdc2'] },
  mountains: { stops: ['#b7a482', '#6f8250', '#5c7045', '#7d7466', '#e8e8e4'] },
  islands: { stops: ['#e0cfa5', '#8fa060', '#729052', '#8a8570', '#d5d3c8'] },
  canyon: { stops: ['#d9a06a', '#c08050', '#a06844', '#8a5638', '#c9915f'] },
};

/**
 * Presets the "Optimize" command and quality settings map to. `leaves` is how
 * far (in metres) trees keep full and medium detail; `grass` counts tufts;
 * `film` is the post-processing pass, by its samples per pixel, and `focus` its depth of field; `mirror`
 * is the resolution of reflections in water, as a share of the picture's.
 */
export const QUALITY_LEVELS = {
  mobile: {
    label: 'Mobile', dpr: 1, shadows: false, shadowMap: 1024, vegetationScale: 0.4,
    leaves: [28, 95], grass: 0, cars: 24, people: 0, clouds: false,
    film: 0, focus: false, mirror: 0,
  },
  balanced: {
    label: 'Balanced', dpr: 1.5, shadows: true, shadowMap: 2048, vegetationScale: 1,
    leaves: [60, 190], grass: 30000, cars: 70, people: 60, clouds: true,
    film: 2, focus: false, mirror: 0.4,
  },
  quality: {
    label: 'Quality', dpr: 2, shadows: true, shadowMap: 4096, vegetationScale: 1,
    leaves: [105, 320], grass: 64000, cars: 120, people: 130, clouds: true,
    film: 4, focus: true, mirror: 0.6,
  },
} as const;

export type QualityLevel = keyof typeof QUALITY_LEVELS;
