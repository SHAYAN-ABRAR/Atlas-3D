/** Serializable world description. Everything needed to regenerate a scene deterministically. */

export type TerrainStyle = 'flat' | 'plains' | 'rolling' | 'mountains' | 'islands' | 'canyon';
export type BuildingStyle =
  | 'modern'
  | 'medieval'
  | 'japanese'
  | 'cyberpunk'
  | 'nordic'
  | 'industrial';
export type CityLayout = 'grid' | 'organic' | 'radial';
export type VegetationStyle = 'mixed' | 'pine' | 'oak' | 'palm' | 'sparse';
export type LightingPreset =
  | 'day'
  | 'dawn'
  | 'sunset'
  | 'night'
  | 'overcast'
  | 'rain'
  | 'cyberpunk';
export type ParticleMode = 'none' | 'rain' | 'snow' | 'fireflies' | 'embers';
export type MaterialOverride =
  | 'none'
  | 'marble'
  | 'walnut'
  | 'concrete'
  | 'sandstone'
  | 'obsidian'
  | 'copper';

export interface TerrainSettings {
  style: TerrainStyle;
  /** Peak height in world units. */
  amplitude: number;
  /** Base noise frequency multiplier. */
  frequency: number;
  octaves: number;
  /** Water plane height as a 0..1 fraction of amplitude. */
  waterLevel: number;
  rivers: number;
}

export interface CitySettings {
  enabled: boolean;
  style: BuildingStyle;
  layout: CityLayout;
  /** 0..1 how much of buildable land gets built. */
  density: number;
  maxFloors: number;
  /** 0..1 fraction of world radius the city occupies. */
  extent: number;
}

export interface RoadSettings {
  widthScale: number;
  sidewalks: boolean;
}

export interface VegetationSettings {
  enabled: boolean;
  style: VegetationStyle;
  density: number;
}

export interface LightingSettings {
  preset: LightingPreset;
  /** 0..1 extra fog on top of the preset. */
  fog: number;
  exposure: number;
}

export interface EffectsSettings {
  particles: ParticleMode;
}

export interface MaterialSettings {
  override: MaterialOverride;
}

/** Where on Earth a map was taken from. */
export interface GeoReference {
  /** Centre of the mapped square, WGS84 degrees. */
  lat: number;
  lon: number;
  /** [south, west, north, east] in degrees. */
  bbox: [number, number, number, number];
  /** Side of the mapped square. Real places build at one unit per metre. */
  sideMeters: number;
  /** Full address from the geocoder. */
  address?: string;
  /** ISO 3166-1 alpha-2, lower case. Decides which side traffic drives on. */
  countryCode?: string;
  /** How the position was found. */
  method: 'search' | 'coordinates' | 'labels' | 'photo';
}

/** Ground elevation over the mapped square, north-west corner first, row-major. */
export interface ElevationGrid {
  width: number;
  height: number;
  /** Metres above sea level. */
  values: number[];
  source: 'terrain-tiles' | 'open-meteo';
}

/** One street centerline in grid coordinates (0..width floats). */
export interface RoadPath {
  /** Width multiplier of the base street, by road class. */
  w: number;
  pts: [number, number][];
  /** Carriageway width in metres. Set for real places. */
  m?: number;
  lanes?: number;
  oneway?: boolean;
  /** Metres above the ground for flyovers. */
  deck?: number;
  /** Paths for people, not vehicles. */
  foot?: boolean;
}

/** What a wall looks like: each has its own procedural facade. */
export type FacadeKind =
  | 'curtain' // glass tower
  | 'ribbon' // office floors with continuous window bands
  | 'punched' // plaster walls with single windows
  | 'brick'
  | 'factory' // brick piers with tall steel windows
  | 'halftimber'
  | 'stone' // ashlar with narrow openings
  | 'boards' // painted timber cladding
  | 'screens' // timber posts with paper screens
  | 'panel' // dark metal cladding
  | 'classic' // stucco or limestone, tall windows with surrounds and iron rails
  | 'concrete' // exposed frame with rendered infill and sliding windows
  | 'warehouse' // ribbed sheet metal, daylight strips up high
  | 'shops'; // ground floors: glass fronts under a fascia

export type BuildingUse =
  | 'house'
  | 'flats'
  | 'office'
  | 'shop'
  | 'industry'
  | 'civic'
  | 'worship'
  | 'shed';
export type WallMaterial =
  | 'brick'
  | 'concrete'
  | 'glass'
  | 'metal'
  | 'plaster'
  | 'stone'
  | 'timber' // a frame that shows, with plaster between the beams
  | 'wood';
export type RoofShape =
  | 'flat'
  | 'gabled'
  | 'hipped'
  | 'mansard'
  | 'pyramidal'
  | 'dome'
  | 'onion'
  | 'sawtooth';

/**
 * A real building outline in grid coordinates. Everything but the ring is only
 * there when the map records it.
 */
export interface Footprint {
  /** Outer ring as x0, z0, x1, z1… without a closing point. */
  ring: number[];
  holes?: number[][];
  /** Height of the whole building in metres. */
  h?: number;
  /** Storeys below the eaves. */
  levels?: number;
  /** Height of the underside, for parts that start above the ground. */
  base?: number;
  /** The same number on all parts of one building, which look alike. */
  of?: number;
  use?: BuildingUse;
  wall?: WallMaterial;
  color?: string;
  /** Projects saved by older versions say 'pyramid' for anything that is not flat. */
  roof?: RoofShape | 'pyramid';
  roofColor?: string;
  /** Height of the roof alone, in metres. */
  rise?: number;
  /** Year it was built. */
  year?: number;
}

/** Classified cells from an uploaded map. Values: 0 terrain, 1 water, 2 vegetation, 3 road, 4 building, 5 sand. */
export interface MapAnalysis {
  width: number;
  height: number;
  /** Row-major cell classes, length = width * height. */
  cells: number[];
  sourceName: string;
  /** Human-readable place name when the map was auto-located. */
  location?: string;
  /** How the cells were derived: real OpenStreetMap data or pixel classification. */
  source?: 'osm' | 'classifier';
  /**
   * Exact road centerlines in grid coordinates (0..width floats), present
   * when the map came from real OSM data. Generation uses these directly so
   * streets keep their true curves instead of being re-traced from cells.
   */
  roadPaths?: RoadPath[];
  /** Present when the map is a known place: the world then builds to scale. */
  geo?: GeoReference;
  elevation?: ElevationGrid;
  footprints?: Footprint[];
  /** Individually mapped trees, grid coordinates. */
  treePoints?: [number, number][];
  coverage: { water: number; vegetation: number; road: number; building: number };
}

export interface WorldState {
  seed: number;
  terrain: TerrainSettings;
  water: { enabled: boolean };
  city: CitySettings;
  roads: RoadSettings;
  vegetation: VegetationSettings;
  lighting: LightingSettings;
  effects: EffectsSettings;
  materials: MaterialSettings;
  /**
   * When set and enabled, generation is guided by the analyzed map.
   * `exaggeration` stretches real elevation; 1 is true to life.
   */
  map: { enabled: boolean; analysis: MapAnalysis | null; exaggeration?: number };
}

/* ------------------------------------------------------------------ */
/* Generated (derived) world — never persisted, always recomputed.     */
/* ------------------------------------------------------------------ */

export interface RoadSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  width: number;
}

/**
 * A whole street as one world-space polyline. Rendering drapes each as a
 * single continuous mitered ribbon, so curves stay smooth and lane dashes
 * run unbroken; `roads` segments are derived from these for grading,
 * clearance and occupancy.
 */
export interface RoadPolyline {
  pts: [number, number][];
  width: number;
  /** Travel lanes over the whole carriageway. Derived from width when absent. */
  lanes?: number;
  oneway?: boolean;
  /** Set on a bridge that streets or paths pass under: how far it rises above the line between its ends. */
  deck?: number;
  /** Where the street itself passes under a bridge: [x, z, highest level that leaves room]. */
  dips?: [number, number, number][];
  foot?: boolean;
  /** Sidewalk width on each side. The world's sidewalk setting decides when absent. */
  walk?: number;
}

/**
 * A paved intersection. `ring` is the junction polygon boundary, built from
 * the trimmed end corners of every ribbon meeting here — the ribbons stop
 * at this boundary, so the network renders seamlessly with no overlaps.
 */
export interface RoadJunction {
  x: number;
  z: number;
  ring: [number, number][];
  /** Ribbons that meet here and which end of each one does. */
  arms?: { ribbon: number; head: boolean }[];
}

/** How one real building looks: what its map tags say, and what is usual in its region. */
export interface BuildingLook {
  facade: FacadeKind;
  wall: string;
  roof: string;
  shape: RoofShape;
  /** Height of the roof above the walls, in metres. */
  rise: number;
  /** Height of one storey, in metres. */
  storey: number;
  /** Roof of sheet metal instead of tiles. */
  sheet?: boolean;
  /** Shop fronts along the ground floor. */
  shops?: boolean;
  balconies?: boolean;
  chimney?: boolean;
  /** Water tanks on the roof. */
  tanks?: boolean;
}

export interface BuildingInstance {
  x: number;
  z: number;
  /** Footprint width/depth in world units. */
  w: number;
  d: number;
  h: number;
  rotation: number;
  /** Ground elevation of the lot. */
  y: number;
  colorIndex: number;
  hasRoof: boolean;
  /** Lowest ground under the footprint, so foundations never float. */
  footing?: number;
  /** Real outline in world units when it is not a plain rectangle. */
  ring?: [number, number][];
  holes?: [number, number][][];
  /** Height of the underside above `y`, for parts that start above the ground. */
  base?: number;
  /** Set for real buildings, unless another architecture was chosen for the place. */
  look?: BuildingLook;
  /** Which wall faces the street: an index into `ring`, or into the sides +z, +x, -z, -x. */
  front?: number;
  /** Every wall along a street, and those with the pavement level with the floor, where shops can be. */
  fronts?: number[];
  shopfronts?: number[];
}

export interface TreeInstance {
  x: number;
  z: number;
  y: number;
  scale: number;
  /** 0 = conifer, or palm where those grow; 1 = broadleaf. */
  kind: 0 | 1;
  tint: number;
}

export interface WorldStats {
  buildings: number;
  tallestBuilding: number;
  trees: number;
  roadLength: number;
  waterCoverage: number;
  greenCoverage: number;
  triangleEstimate: number;
}

/** A jump in the ground where a wall or quay crosses one edge of the heightfield's grid. */
export interface GroundCut {
  /** Where on the edge: 0 at its first sample, 1 at its second. */
  t: number;
  high: number;
  low: number;
  /** The first sample stands on the high side. */
  up: boolean;
}

/** A walled shore, with the land to the right of the line. */
export interface Quay {
  pts: {
    x: number;
    z: number;
    /** Top of the wall. */
    y: number;
    /** Surface of the water below. */
    level: number;
    /** A street crosses the wall here. */
    open?: boolean;
  }[];
}

export interface GeneratedWorld {
  key: string;
  /** World is a square, size x size units, centered on origin. */
  size: number;
  /** Heightfield resolution (res x res samples). */
  res: number;
  heights: Float32Array;
  /** Jumps in the ground by grid edge: sample number × 2, plus 1 for the edge that runs along z. */
  cuts: Map<number, GroundCut>;
  quays: Quay[];
  /** How much of the ground is paved or bare, 0..1 at every sample. Only for real places. */
  paved?: Float32Array;
  /** How sandy the ground is, 0..1 at every sample. Only where a map shows a beach. */
  sand?: Float32Array;
  waterLevel: number;
  roads: RoadSegment[];
  roadPolylines: RoadPolyline[];
  junctions: RoadJunction[];
  buildings: BuildingInstance[];
  trees: TreeInstance[];
  stats: WorldStats;
  heightAt: (x: number, z: number) => number;
  /** Water surface height. Constant for generated worlds, per water body for real places. */
  waterAt: (x: number, z: number) => number;
  /** Ground beyond the world's edge, so the horizon is land instead of a cliff. */
  apronAt: (x: number, z: number) => number;
  /** Set when the world is a real place. */
  geo: GeoReference | null;
  /** Metres above sea level at y = 0. */
  seaLevelOffset: number;
  /** How long generation took, in milliseconds. */
  ms: number;
}
