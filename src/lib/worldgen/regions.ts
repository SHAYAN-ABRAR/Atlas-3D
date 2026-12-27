import { pick, type Rng } from '@/lib/rng';
import { clamp } from '@/lib/utils';
import type {
  BuildingLook,
  BuildingUse,
  FacadeKind,
  Footprint,
  GeoReference,
  RoofShape,
} from '@/types/world';

/**
 * What buildings usually look like in a part of the world. Map tags come
 * first; this fills in what nobody has mapped, which is most of it.
 */

/** Facades with how common each is. */
type Mix = Partial<Record<FacadeKind, number>>;

interface Region {
  /** ISO 3166-1 alpha-2 codes. */
  countries: string;
  /** Up to three storeys, up to twelve, and above. */
  house: Mix;
  block: Mix;
  tower: Mix;
  paint: string[];
  /** Paint of blocks with more than six storeys, where houses are more colorful. */
  pale?: string[];
  brick: string[];
  boards?: string[];
  /** Pitched roofs. */
  roofs: string[];
  shape: RoofShape;
  /** The usual pitched roof of a block of flats, when it differs from a house. */
  blockShape?: RoofShape;
  /** Rise over run. */
  slope: number;
  /** How many houses, and how many blocks of up to six storeys, have a pitched roof. */
  pitched: [number, number];
  /** Those roofs are mostly sheet metal. */
  sheet?: boolean;
  /** Height of one storey in metres. */
  storey: number;
  /** How many ground floors of blocks are shops, and how many flat roofs carry water tanks. */
  shops: number;
  tanks: number;
  chimneys?: boolean;
  worship: 'church' | 'mosque' | 'hall';
  /** The trees that stand out among the broadleaf ones, and their share. */
  accent: ['palm' | 'conifer', number];
  /** Ground between houses, and whether that is bare earth or paved. */
  yard?: string;
  earth?: boolean;
}

const REGIONS = {
  southAsia: {
    countries: 'bd in pk lk np bt mv mm',
    house: { punched: 5, concrete: 3, brick: 2 },
    block: { concrete: 6, punched: 4, brick: 1 },
    tower: { ribbon: 4, concrete: 3, curtain: 3 },
    paint: ['#e4d9bf', '#dcc49a', '#d6b79c', '#c7d0bb', '#b8cacf', '#e8e3d6', '#d3a388', '#cbbfa6'],
    brick: ['#9a5240', '#a55f48', '#8b4c3c'],
    roofs: ['#8c8f90', '#9a5a44', '#7d8a8c'],
    shape: 'gabled',
    slope: 0.32,
    pitched: [0.1, 0],
    sheet: true,
    storey: 3.1,
    shops: 0.55,
    tanks: 0.75,
    worship: 'mosque',
    accent: ['palm', 0.2],
    yard: '#a3947c',
    earth: true,
  },
  southeastAsia: {
    countries: 'th vn la kh my sg id ph bn tl',
    house: { punched: 6, concrete: 2, boards: 1 },
    block: { punched: 5, concrete: 4, ribbon: 1 },
    tower: { curtain: 4, ribbon: 4, punched: 2 },
    paint: ['#ece5d4', '#e3d0a9', '#c9d6c6', '#d9c0b0', '#bfcdd6', '#e0ddd2', '#d8b48f'],
    brick: ['#9c5a45', '#8a4e3e'],
    roofs: ['#a45a3c', '#8f4f38', '#5f7268', '#7f878a'],
    shape: 'hipped',
    slope: 0.5,
    pitched: [0.7, 0.12],
    storey: 3.1,
    shops: 0.6,
    tanks: 0.35,
    worship: 'hall',
    accent: ['palm', 0.3],
    yard: '#a59a86',
    earth: true,
  },
  eastAsia: {
    countries: 'cn hk tw mo kr kp mn',
    house: { punched: 5, brick: 2, concrete: 1 },
    block: { punched: 5, concrete: 3, ribbon: 2 },
    tower: { punched: 4, ribbon: 4, curtain: 3 },
    paint: ['#dcd6c9', '#cfc6b4', '#c9b39c', '#d9cdbd', '#b9bcbb', '#e2ddd3', '#c4a48c'],
    brick: ['#9b6a55', '#8a5a48'],
    roofs: ['#4d5358', '#5c6468', '#7a4a3c'],
    shape: 'gabled',
    slope: 0.4,
    pitched: [0.35, 0],
    storey: 3,
    shops: 0.6,
    tanks: 0.2,
    worship: 'hall',
    accent: ['conifer', 0.1],
  },
  japan: {
    countries: 'jp',
    house: { punched: 6, boards: 2, panel: 1 },
    block: { punched: 4, concrete: 4, panel: 2 },
    tower: { ribbon: 4, curtain: 3, panel: 3 },
    paint: ['#e3ddd0', '#d5cdbd', '#c7bdab', '#bdbdb8', '#d9d4ca', '#a89e90', '#ece8de'],
    brick: ['#8f6a58'],
    boards: ['#7a6552', '#5d5046', '#bcb3a2', '#8d8374'],
    roofs: ['#3f454c', '#4a4f56', '#5a4c44', '#6b5a4d'],
    shape: 'hipped',
    slope: 0.45,
    pitched: [0.85, 0.05],
    storey: 2.9,
    shops: 0.4,
    tanks: 0.1,
    worship: 'hall',
    accent: ['conifer', 0.2],
  },
  middleEast: {
    countries: 'ae sa qa kw bh om ye iq ir jo lb sy il ps eg ly tn dz ma eh sd mr af',
    house: { punched: 7, classic: 2 },
    block: { punched: 6, concrete: 3 },
    tower: { curtain: 6, ribbon: 3 },
    paint: ['#dfcba6', '#d8c096', '#e6d8bb', '#cfb48a', '#ead9c0', '#d4bf9f', '#e9e2d2'],
    brick: ['#b98e63', '#a87d56'],
    roofs: ['#a5714f'],
    shape: 'gabled',
    slope: 0.3,
    pitched: [0.04, 0],
    storey: 3.2,
    shops: 0.45,
    tanks: 0.6,
    worship: 'mosque',
    accent: ['palm', 0.45],
    yard: '#c2ae8b',
    earth: true,
  },
  africa: {
    countries:
      'ng gh ci sn ml bf ne td cm ga cg cd cf gq st tg bj lr sl gn gw gm cv ke tz ug rw bi et er dj so ss mg mw zm zw mz ao na bw za ls sz km mu sc re yt',
    house: { punched: 8, brick: 2 },
    block: { punched: 5, concrete: 4, brick: 1 },
    tower: { ribbon: 4, curtain: 3, concrete: 2 },
    paint: ['#e5d7bb', '#d9b98c', '#c98f68', '#d8cbb4', '#b9c8bf', '#e9e1cf', '#caa27c'],
    brick: ['#a5644a', '#93573f'],
    roofs: ['#8d9396', '#a0614a', '#7a5a4c', '#6f8087'],
    shape: 'hipped',
    slope: 0.36,
    pitched: [0.8, 0.05],
    sheet: true,
    storey: 3,
    shops: 0.35,
    tanks: 0.4,
    worship: 'church',
    accent: ['palm', 0.15],
    yard: '#ad8c6a',
    earth: true,
  },
  mediterranean: {
    countries: 'it es pt gr hr mt cy al me tr mk ba si sm va ad gi',
    house: { punched: 6, classic: 3 },
    block: { classic: 6, punched: 4, brick: 1 },
    tower: { ribbon: 4, concrete: 3, curtain: 2 },
    paint: ['#e3c99b', '#d9b07f', '#cf9e76', '#e8dcc2', '#d8a58a', '#e4d3ad', '#c98f6c', '#ede6d6'],
    brick: ['#a8684c', '#b57a58'],
    roofs: ['#b06a47', '#a65f40', '#bb7a55', '#9c5a3e'],
    shape: 'hipped',
    slope: 0.36,
    pitched: [0.85, 0.6],
    storey: 3.2,
    shops: 0.5,
    tanks: 0,
    chimneys: true,
    worship: 'church',
    accent: ['palm', 0.08],
    yard: '#b9ae99',
  },
  britain: {
    countries: 'gb ie im je gg',
    house: { brick: 7, punched: 3 },
    block: { brick: 6, classic: 3, punched: 1 },
    tower: { curtain: 4, ribbon: 3, panel: 2, concrete: 2 },
    paint: ['#e6e0d2', '#d8cfbd', '#efeae0', '#cfc8b8'],
    brick: ['#8f5646', '#7d4b3f', '#a2795a', '#b08d64', '#6f4a40'],
    roofs: ['#4b5058', '#5a4a44', '#7a4b3c', '#565b60'],
    shape: 'gabled',
    slope: 0.8,
    pitched: [0.95, 0.45],
    storey: 2.9,
    shops: 0.45,
    tanks: 0,
    chimneys: true,
    worship: 'church',
    accent: ['conifer', 0.05],
  },
  lowCountries: {
    countries: 'nl be lu',
    house: { brick: 9, punched: 1 },
    block: { brick: 8, concrete: 1, punched: 1 },
    tower: { curtain: 4, ribbon: 3, brick: 2 },
    paint: ['#e4dfd3', '#d2cbbb', '#c4bba8'],
    brick: ['#7d4a3c', '#8f5a48', '#6b4438', '#a3755a', '#574039'],
    roofs: ['#9a5238', '#4a4e55', '#7d4534'],
    shape: 'gabled',
    slope: 0.95,
    pitched: [0.95, 0.45],
    storey: 3,
    shops: 0.45,
    tanks: 0,
    chimneys: true,
    worship: 'church',
    accent: ['conifer', 0.03],
    yard: '#9a8b80',
  },
  france: {
    countries: 'fr mc',
    house: { punched: 6, classic: 3 },
    block: { classic: 8, punched: 2 },
    tower: { ribbon: 4, concrete: 3, curtain: 3 },
    paint: ['#e6dcc6', '#ddd0b4', '#ece5d5', '#d6c6a6', '#e2d6c0'],
    brick: ['#a5674e', '#94583f'],
    roofs: ['#5b636b', '#68707a', '#a8684a', '#50575f'],
    shape: 'gabled',
    blockShape: 'mansard',
    slope: 0.8,
    pitched: [0.95, 0.8],
    storey: 3.1,
    shops: 0.55,
    tanks: 0,
    chimneys: true,
    worship: 'church',
    accent: ['conifer', 0.03],
    yard: '#b3a78f',
  },
  centralEurope: {
    countries: 'de at ch li cz sk pl hu',
    house: { punched: 8, classic: 1, halftimber: 1 },
    block: { classic: 5, punched: 5 },
    tower: { ribbon: 4, curtain: 3, concrete: 3 },
    paint: ['#ece3cd', '#e3cf9f', '#d9b88e', '#cfd3bd', '#d9b5a0', '#e9e5da', '#c7cdd0', '#e0d2b4'],
    brick: ['#8f5443', '#a0664f'],
    roofs: ['#9c4f38', '#a85a3f', '#8a4634', '#5a5551'],
    shape: 'gabled',
    slope: 0.9,
    pitched: [0.96, 0.7],
    storey: 3,
    shops: 0.4,
    tanks: 0,
    chimneys: true,
    worship: 'church',
    accent: ['conifer', 0.1],
  },
  nordic: {
    countries: 'no se fi is dk fo gl ax sj',
    house: { boards: 8, punched: 2 },
    block: { punched: 5, brick: 3, classic: 2 },
    tower: { ribbon: 4, curtain: 3, panel: 2 },
    paint: ['#d9b98a', '#e0cba3', '#c98f6a', '#d8d2c3', '#bfa58a'],
    brick: ['#8a4f3f', '#9a6550'],
    boards: ['#8c3f30', '#c9a45e', '#e9e6dc', '#5f6a66', '#a8532f', '#d8cdb4', '#45525a'],
    roofs: ['#3c4147', '#7c4234', '#54585c', '#2f3439'],
    shape: 'gabled',
    slope: 0.75,
    pitched: [0.97, 0.55],
    storey: 2.9,
    shops: 0.3,
    tanks: 0,
    chimneys: true,
    worship: 'church',
    accent: ['conifer', 0.35],
  },
  easternEurope: {
    countries: 'ru by ua ro bg md rs xk kz kg uz tm tj ge am az ee lv lt',
    house: { punched: 5, brick: 3, boards: 2 },
    block: { concrete: 6, punched: 4, brick: 3, classic: 2 },
    tower: { concrete: 6, punched: 3, curtain: 2 },
    paint: ['#dcd3bf', '#c9c2b2', '#d8c39a', '#bfc6c4', '#cbb5a0', '#e2ddd0'],
    brick: ['#9c6650', '#b08a6a', '#c2b39a'],
    boards: ['#6f7f6a', '#8a6a4c', '#5f7a8a', '#a08a62'],
    roofs: ['#6d7377', '#7a4a3c', '#5e6c62', '#8a8f92'],
    shape: 'gabled',
    slope: 0.7,
    pitched: [0.95, 0.2],
    sheet: true,
    storey: 2.9,
    shops: 0.3,
    tanks: 0,
    chimneys: true,
    worship: 'church',
    accent: ['conifer', 0.22],
  },
  northAmerica: {
    countries: 'us ca pm',
    house: { boards: 7, brick: 2, punched: 2 },
    block: { brick: 5, punched: 4, panel: 1 },
    tower: { curtain: 6, ribbon: 3, punched: 2, classic: 1 },
    paint: ['#d9d4c7', '#c8bfae', '#b7a892', '#cfc9bf', '#a89a88'],
    brick: ['#8a4f40', '#7a4638', '#9c6a52', '#6d473b', '#a57d62'],
    boards: ['#e6e3da', '#b9c0bf', '#c9c0ac', '#8f9a9c', '#a7a595', '#d8cdb9', '#7d8890'],
    roofs: ['#5d5954', '#4b4a49', '#6b635a', '#54504c'],
    shape: 'gabled',
    slope: 0.6,
    pitched: [0.9, 0.12],
    storey: 3,
    shops: 0.3,
    tanks: 0,
    chimneys: true,
    worship: 'church',
    accent: ['conifer', 0.12],
  },
  /** Earthquake country: timber and stucco where the east of the continent has brick. */
  pacificCoast: {
    countries: '',
    house: { boards: 5, punched: 6 },
    block: { punched: 8, boards: 2, concrete: 1, brick: 1 },
    tower: { curtain: 5, ribbon: 3, punched: 3 },
    paint: ['#ebe5d8', '#ddd2bd', '#c9d1d0', '#dcc8b4', '#d0d4c5', '#e6dac9', '#bcc6cc', '#d9b9a2'],
    brick: ['#8a4f40', '#9c6a52', '#a57d62'],
    boards: ['#e9e6dd', '#c3cbcb', '#d6ccb8', '#a3b0b4', '#c6c9b4', '#dfd3c2', '#8f9ca3'],
    roofs: ['#5d5954', '#6b635a', '#7a6a5c', '#54504c'],
    shape: 'gabled',
    slope: 0.5,
    pitched: [0.5, 0.06],
    storey: 3,
    shops: 0.35,
    tanks: 0,
    worship: 'church',
    accent: ['conifer', 0.15],
  },
  latinAmerica: {
    countries:
      'mx gt bz sv hn ni cr pa cu do ht pr jm tt bb gd lc vc dm ag kn bs co ve ec pe bo br py uy ar cl gy sr gf gp mq aw cw',
    house: { punched: 8, brick: 1, concrete: 1 },
    block: { punched: 5, concrete: 4, brick: 1 },
    tower: { ribbon: 4, concrete: 3, curtain: 3 },
    paint: ['#e2c58f', '#d99b74', '#c9d0b4', '#dcb0a0', '#a9c2c6', '#efe7d7', '#d8b56c', '#cf8a6a'],
    pale: ['#e6e0d3', '#d8cfbe', '#cdc5b6', '#dcd9d0', '#c6c4bd', '#d9c9b2', '#c3c8c6', '#dcc3a4'],
    brick: ['#a8604a', '#96543f'],
    roofs: ['#ad6544', '#a05a3e', '#8d9294'],
    shape: 'gabled',
    slope: 0.35,
    pitched: [0.45, 0.05],
    storey: 3,
    shops: 0.45,
    tanks: 0.45,
    worship: 'church',
    accent: ['palm', 0.2],
    yard: '#ab9b84',
    earth: true,
  },
  oceania: {
    countries: 'au nz fj pg sb vu nc pf ws to',
    house: { brick: 5, boards: 4, punched: 2 },
    block: { punched: 4, brick: 4, panel: 2 },
    tower: { curtain: 5, ribbon: 4 },
    paint: ['#e2dccd', '#cfc7b6', '#d9d4ca', '#b9b3a6'],
    brick: ['#9a5f4a', '#a8765a', '#8a5444', '#b59274'],
    boards: ['#e8e4da', '#c6c9c2', '#a9b0ac', '#d6ccb8'],
    roofs: ['#7b4a3c', '#4f555a', '#8a8f92', '#6b4c40'],
    shape: 'hipped',
    slope: 0.5,
    pitched: [0.93, 0.1],
    storey: 2.9,
    shops: 0.35,
    tanks: 0,
    worship: 'church',
    accent: ['palm', 0.12],
  },
} satisfies Record<string, Region>;

export type RegionName = keyof typeof REGIONS;

/** What grows, and what the ground between houses is made of, around here. A picture of a map does not say where it is. */
export function groundsOf(geo: Pick<GeoReference, 'lat' | 'lon' | 'countryCode'> | null) {
  const {
    accent,
    yard = '#a59f94',
    earth,
  }: Region = REGIONS[geo ? regionOf(geo) : 'centralEurope'];
  return { palms: accent[0] === 'palm', accent: accent[1], yard, slabs: !earth };
}

/** The building region of a place: by country, or by latitude where the country is unknown. */
export function regionOf(geo: Pick<GeoReference, 'lat' | 'lon' | 'countryCode'>): RegionName {
  const code = geo.countryCode?.toLowerCase();
  if ((code === 'us' || code === 'ca') && geo.lon < -114) return 'pacificCoast';
  if (code)
    for (const name of Object.keys(REGIONS) as RegionName[])
      if (REGIONS[name].countries.split(' ').includes(code)) return name;
  const from = Math.abs(geo.lat);
  return from < 24
    ? 'africa'
    : from < 44
      ? 'mediterranean'
      : from < 58
        ? 'centralEurope'
        : 'nordic';
}

/** Walls nobody built before the war. */
const RECENT = /^(concrete|panel|ribbon|curtain)$/;

/** The facade that `luck`, 0..1, picks from a mix. */
function draw(mix: Mix, luck: number, old = false): FacadeKind {
  const options = (Object.entries(mix) as [FacadeKind, number][]).filter(
    ([kind]) => !old || !RECENT.test(kind),
  );
  if (!options.length) return 'punched';
  let left = luck * options.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [kind, weight] of options) if ((left -= weight) <= 0) return kind;
  return options[0][0];
}

const among = <T>(options: T[], luck: number) => options[Math.floor(luck * options.length)];

const STONE = ['#cbbd9f', '#b9b09c', '#d3c6ab', '#a9a294'];
const SHEET = ['#b8bfc2', '#9aa7ad', '#c9c5b8', '#7f93a0', '#a9b3a6'];
const GLASS_FRONT = ['#b9bfc2', '#a7adb0', '#cfcabf', '#8f979c'];
const FLAT_ROOFS = ['#6b7076', '#7d7c78', '#5d6268', '#8d8a83'];

/** Height of a mapped storey, where the map gives no height. */
export const LEVEL_METERS = 3.1;
/** Tallest walls that still count as a house, and as a block. */
const HOUSE_STOREYS = 3;
const BLOCK_STOREYS = 12;
/** How many blocks with walls like these have balconies on the street. */
const BALCONIES: Partial<Record<FacadeKind, number>> = {
  concrete: 0.75,
  punched: 0.55,
  classic: 0.6,
  brick: 0.18,
};

export interface Site {
  /** Ground the building covers, in square metres. */
  area: number;
  /** Shorter side of the rectangle around it, in metres. */
  short: number;
  /** The outline is a plain rectangle. */
  plain: boolean;
  /** Storeys usual for a building of this size around here. */
  floors: number;
}

/** Everything about a building's looks, and the height of its walls. */
export function dress(
  mapped: Footprint,
  site: Site,
  name: RegionName,
  rng: Rng,
): { h: number; look: BuildingLook } {
  const region: Region = REGIONS[name];
  const { area, short, plain } = site;
  const part = !!mapped.base;
  const tall = part || (mapped.h ?? 0) > 5 || (mapped.levels ?? 0) > 1;
  const use: BuildingUse =
    mapped.use ??
    (area < 26 && !tall
      ? 'shed'
      : area < 260 && (mapped.levels ?? site.floors) <= 3
        ? 'house'
        : 'flats');
  const old = !!mapped.year && mapped.year < 1940;
  const [paintLuck, brick] = [rng(), pick(rng, region.brick)];
  // Drawn before anything depends on shape or size: parts of one building share these.
  const [wallLuck, roofLuck] = [rng(), rng()];

  /* ---------------- height ---------------- */

  const base = mapped.base ?? 0;
  const storey =
    use === 'industry' ? 5 : use === 'worship' ? 5.5 : use === 'shed' ? 2.7 : region.storey;
  const whole =
    mapped.h !== undefined
      ? mapped.h - base
      : (use === 'shed' ? 1 : use === 'industry' || use === 'worship' ? 1.6 : site.floors) * storey;
  const levels = mapped.levels ?? Math.max(1, Math.round(whole / storey));

  /* ---------------- roof ---------------- */

  const usual = (): RoofShape => {
    if (part || (use !== 'industry' && levels > 6)) return 'flat';
    if (use === 'industry') return plain && rng() < 0.75 ? 'gabled' : 'flat';
    if (use === 'worship') return region.worship === 'mosque' ? 'dome' : 'gabled';
    const home = use === 'house' || use === 'shed';
    if (!home && use !== 'flats' && !old && area > 900) return 'flat';
    const share = region.pitched[home && levels <= HOUSE_STOREYS ? 0 : 1];
    if (rng() > (old ? 1 - (1 - share) * 0.4 : share)) return 'flat';
    return home ? region.shape : (region.blockShape ?? region.shape);
  };
  let shape = mapped.roof === 'pyramid' ? 'gabled' : (mapped.roof ?? usual());
  // Only a rectangle has two walls for a gable to stand on.
  if (!plain && (shape === 'gabled' || shape === 'sawtooth')) shape = 'hipped';
  const slope =
    use === 'industry'
      ? 0.16
      : use === 'worship' && region.worship === 'church'
        ? 1.2
        : region.slope;
  // Deep blocks have shallower roofs, or they would be all roof.
  const usualRise = {
    flat: 0,
    sawtooth: 0,
    gabled: Math.min(7, (short / 2) * slope),
    hipped: Math.min(5, (short / 2) * slope),
    mansard: 3.4,
    pyramidal: (short / 2) * Math.max(0.8, slope),
    dome: short * (part ? 0.5 : 0.34),
    onion: short * 0.9,
  }[shape];
  let rise = mapped.rise ?? usualRise;
  // A mapped height reaches the ridge. One worked out from storeys stops at the eaves.
  let h = whole;
  const counted =
    !!mapped.levels && Math.abs((mapped.h ?? 0) - mapped.levels * LEVEL_METERS) < 0.06;
  if (rise && mapped.h !== undefined && !counted) {
    // Storeys say where the walls end, unless that leaves far too much roof: then they are tall ones.
    const eaves =
      mapped.levels && mapped.rise === undefined
        ? Math.max(mapped.levels * region.storey - base, whole - usualRise * 1.6)
        : whole - rise;
    h = clamp(eaves, Math.max(2.4, whole * 0.35), Math.max(2.4, whole - 0.4));
    if (whole > h) rise = whole - h;
  }

  /* ---------------- walls ---------------- */

  const floors = Math.max(1, Math.round(h / storey));
  // Glass and bands of windows came with flat roofs.
  const modern = !old && shape === 'flat';
  const facade = ((): FacadeKind => {
    const low = floors <= 2 && h < 14;
    switch (mapped.wall) {
      case 'brick':
        return use === 'industry' && floors <= 3 ? 'factory' : 'brick';
      case 'concrete':
        return 'concrete';
      case 'glass':
        return 'curtain';
      case 'metal':
        return low ? 'warehouse' : 'panel';
      case 'stone':
        return use === 'worship' ? 'stone' : 'classic';
      case 'timber':
        return 'halftimber';
      case 'wood':
        return 'boards';
      case 'plaster':
        return 'punched';
    }
    if (use === 'industry') return old ? 'factory' : low ? 'warehouse' : 'ribbon';
    if (use === 'worship') return region.worship === 'church' ? 'stone' : 'punched';
    if (use === 'shed')
      return region.house.boards ? 'boards' : mapped.use ? 'warehouse' : 'punched';
    if (use === 'shop' && area > 1400 && low) return 'warehouse';
    if (floors > BLOCK_STOREYS)
      return use === 'office' ? 'curtain' : draw(region.tower, wallLuck, old);
    if (use === 'office' && modern && floors > 3) return wallLuck < 0.55 ? 'ribbon' : 'curtain';
    if (use === 'civic' && modern && wallLuck > 0.6) return 'ribbon';
    const mix = floors <= HOUSE_STOREYS && use === 'house' ? region.house : region.block;
    return draw(mix, wallLuck, old);
  })();
  const wall =
    mapped.color ??
    (facade === 'brick' || facade === 'factory'
      ? brick
      : facade === 'boards'
        ? pick(rng, region.boards ?? region.paint)
        : facade === 'stone' || (mapped.wall === 'stone' && facade === 'classic')
          ? pick(rng, STONE)
          : facade === 'warehouse'
            ? pick(rng, SHEET)
            : facade === 'curtain' || facade === 'ribbon' || facade === 'panel'
              ? pick(rng, GLASS_FRONT)
              : // Buildings mapped in parts are large ones, and their parts share a color.
                among(
                  region.pale && (mapped.of !== undefined || levels > 6)
                    ? region.pale
                    : region.paint,
                  paintLuck,
                ));

  const street = use === 'flats' || use === 'office' || use === 'shop';
  return {
    h: Math.max(2.4, h),
    look: {
      facade,
      wall,
      roof:
        mapped.roofColor ??
        (shape === 'flat' || shape === 'dome'
          ? among(FLAT_ROOFS, roofLuck)
          : use === 'industry'
            ? among(SHEET, roofLuck)
            : among(region.roofs, roofLuck)),
      shape,
      rise,
      storey: clamp(mapped.levels ? (h + base) / mapped.levels : storey, 2.5, 6),
      ...(use === 'industry' || use === 'shed' || (region.sheet && shape !== 'flat')
        ? { sheet: true }
        : {}),
      ...(!part && street && floors > 1 && (use === 'shop' || rng() < region.shops)
        ? { shops: true }
        : {}),
      ...(use === 'flats' && !part && rng() < (BALCONIES[facade] ?? 0) ? { balconies: true } : {}),
      ...(region.chimneys && shape !== 'flat' && (use === 'house' || use === 'flats')
        ? { chimney: true }
        : {}),
      ...(shape === 'flat' && (use === 'house' || use === 'flats') && rng() < region.tanks
        ? { tanks: true }
        : {}),
    },
  };
}
