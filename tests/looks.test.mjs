import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoader } from './source-loader.mjs';
import { TOWN } from './osm-town.mjs';

const load = createLoader();
const { BUILDING_STYLES } = load('@/config/constants');
const geo = load('@/lib/geo');
const { extractFootprints, paintOf } = load('@/services/osm');
const { dress, regionOf } = load('@/lib/worldgen/regions');
const { orientedBox } = load('@/lib/worldgen/place');
const { crossesItself, offsetRing, ringArea, shrinkRing, wound } = load('@/lib/polygon');
const { MeshBuilder, rgb } = load('@/three/mesh-builder');
const { buildArchitecture } = load('@/three/architecture');
const { mulberry32 } = load('@/lib/rng');
const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ''} ${actual} != ${expected}`);

const PLACES = {
  southAsia: { countryCode: 'bd', lat: 23.8, lon: 90.4 },
  japan: { countryCode: 'jp', lat: 35.7, lon: 139.7 },
  france: { countryCode: 'fr', lat: 48.9, lon: 2.3 },
  lowCountries: { countryCode: 'NL', lat: 52.4, lon: 4.9 },
  mediterranean: { countryCode: 'pt', lat: 38.7, lon: -9.1 },
  northAmerica: { countryCode: 'us', lat: 40.7, lon: -74 },
  pacificCoast: { countryCode: 'us', lat: 37.8, lon: -122.4 },
  africa: { lat: 6.5, lon: 3.4 },
  nordic: { lat: 60.2, lon: 24.9 },
};

test('a place gets the architecture of its country, or of its latitude where the country is unknown', () => {
  for (const [region, place] of Object.entries(PLACES)) assert.equal(regionOf(place), region);
});

test('mapped colors read as paint: names, hex values, and nothing for anything else', () => {
  assert.equal(paintOf('light gray'), paintOf('LightGrey'));
  assert.equal(paintOf('red'), '#9e4c3c');
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(paintOf('#0f0').slice(i, i + 2), 16));
  assert.ok(g > r && r === b && g < 239 && r > 33, 'never as loud as a screen');
  for (const value of [undefined, '', 'none', 'see photo', '#12345']) assert.equal(paintOf(value), undefined);
});

/** Map data for buildings around the middle of the test town: tags, and where they stand in metres. */
function footprintsOf(...buildings) {
  const per = geo.metersPerDegree(TOWN.lat);
  const elements = buildings.map(([tags, x, z, w, d], id) => ({
    type: 'way',
    id,
    tags,
    geometry: [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([a, b]) => ({
      lat: TOWN.lat - (z + (b * d) / 2) / per.lat,
      lon: TOWN.lon + (x + (a * w) / 2) / per.lon,
    })),
  }));
  return extractFootprints(elements, geo.bboxAround(TOWN, 900), 192);
}

test('building tags carry over: walls, colors, roofs, storeys, age and what the zone around is for', () => {
  const [plant, house] = footprintsOf(
    [{ building: 'yes' }, 0, 0, 40, 30],
    [
      {
        building: 'house',
        'building:levels': '3',
        'building:material': 'red_brick',
        'roof:shape': 'gabled',
        'roof:material': 'slate',
        'roof:levels': '1',
        start_date: 'C1890',
      },
      200, 0, 10, 8,
    ],
    [{ landuse: 'industrial' }, 0, 0, 120, 120],
  );
  assert.equal(plant.use, 'industry');
  const { use, h, levels, wall, roof, roofColor, rise, year } = house;
  assert.deepEqual(
    { use, h, levels, wall, roof, roofColor, rise, year },
    { use: 'house', h: 9.3, levels: 3, wall: 'brick', roof: 'gabled', roofColor: '#4b5058', rise: 2.7, year: 1890 },
  );
});

test('a landmark in parts: they share its looks, and its body ends where they begin', () => {
  const [body, ...towers] = footprintsOf(
    [{ building: 'church', height: '60', 'building:material': 'stone', 'building:colour': 'beige' }, 0, 0, 40, 20],
    [{ 'building:part': 'yes', height: '60', min_height: '18' }, -14, 0, 6, 6],
    [{ 'building:part': 'yes', height: '50', min_height: '18', 'building:colour': 'white' }, 14, 0, 6, 6],
  );
  assert.equal(body.h, 18);
  for (const tower of towers) {
    assert.equal(tower.of, body.of);
    assert.equal(tower.use, 'worship');
    assert.equal(tower.wall, 'stone');
  }
  assert.deepEqual(towers.map((t) => t.color).sort(), [paintOf('beige'), paintOf('white')].sort());
});

test('dormers mapped one by one are as gray as the roof they stand on, and a green spire colors nothing', () => {
  const [hall, wing, dormer, spire] = footprintsOf(
    [{ building: 'yes' }, 0, 0, 40, 20],
    [{ 'building:part': 'yes', height: '20', 'building:colour': 'white' }, -8, 0, 24, 20],
    [{ 'building:part': 'yes', height: '20', 'roof:colour': 'gray' }, 12, 0, 16, 18],
    [{ 'building:part': 'yes', height: '22' }, 12, 0, 4, 3],
    [{ 'building:part': 'yes', height: '40', 'roof:colour': 'green', 'building:colour': 'red' }, -8, 0, 3, 3],
  );
  assert.deepEqual([hall, wing, dormer, spire].map((f) => f.roofColor), [undefined, paintOf('gray'), paintOf('gray'), paintOf('green')]);
  assert.deepEqual([hall, wing, dormer, spire].map((f) => f.color), [...Array(3).fill(paintOf('white')), paintOf('red')]);
});

const houseSite = { area: 80, short: 8, plain: true, floors: 3 };

test('looks follow the map first and the region and age of a building after that', () => {
  const seeds = Array.from({ length: 60 }, (_, i) => mulberry32(i));
  for (const place of Object.values(PLACES)) {
    const region = regionOf(place);
    for (const rng of seeds) {
      for (const site of [houseSite, { area: 600, short: 18, plain: true, floors: 6 }]) {
        const { look } = dress({ ring: [], year: 1890 }, site, region, rng);
        assert.doesNotMatch(look.facade, /concrete|panel|ribbon|curtain/, `${region}: built in 1890`);
      }
      const { look } = dress({ ring: [], wall: 'brick', color: '#7c95ab', roof: 'hipped' }, houseSite, region, rng);
      assert.deepEqual([look.facade, look.wall, look.shape], ['brick', '#7c95ab', 'hipped']);
      const shed = dress({ ring: [] }, { area: 14, short: 3, plain: true, floors: 1 }, region, rng);
      assert.ok(shed.h < 4 && !shed.look.shops && !shed.look.balconies);
    }
  }
});

test('a mapped height reaches the ridge, and one worked out from storeys the eaves', () => {
  const rng = mulberry32(1);
  const tall = dress({ ring: [], h: 12, levels: 3, roof: 'gabled' }, houseSite, 'centralEurope', rng);
  near(tall.h + tall.look.rise, 12, 1e-6);
  assert.ok(tall.h > 7 && tall.look.rise > 2);
  const counted = dress({ ring: [], h: 9.3, levels: 3, roof: 'gabled' }, houseSite, 'centralEurope', rng);
  near(counted.h, 9.3, 1e-6);
  assert.ok(counted.look.rise > 2);
  const flat = dress({ ring: [], h: 12, levels: 4, roof: 'flat' }, houseSite, 'centralEurope', rng);
  assert.deepEqual([flat.h, flat.look.rise], [12, 0]);
});

/** Outlines with steps, notches and slants, the way real ones have them. */
function outlines(count) {
  const rng = mulberry32(11);
  return Array.from({ length: count }, () => {
    const corners = 5 + Math.floor(rng() * 9);
    return wound(
      Array.from({ length: corners }, (_, i) => {
        const [turn, far] = [((i + rng() * 0.7) / corners) * Math.PI * 2, 6 + rng() * 9];
        return [Math.cos(turn) * far, Math.sin(turn) * far];
      }),
    );
  }).filter((ring) => !crossesItself(ring));
}

test('walls moved inwards or outwards never turn round, however short they are', () => {
  // A wall 0.2 m long between two long ones is gone long before the others have moved 1 m.
  const step = wound([[0, 0], [10, 0], [10, 6], [5, 6], [5, 5.8], [0, 5.8]]);
  for (const ring of [step, ...outlines(200)])
    for (const by of [-2, -0.3, 0.3, 1, 2]) {
      const moved = offsetRing(ring, by);
      assert.equal(moved.length, ring.length);
      ring.forEach(([ax, az], i) => {
        const j = (i + 1) % ring.length;
        const [dx, dz] = [ring[j][0] - ax, ring[j][1] - az];
        const [mx, mz] = [moved[j][0] - moved[i][0], moved[j][1] - moved[i][1]];
        assert.ok(dx * mx + dz * mz > -1e-6, `wall ${i} of ${ring.length} by ${by}`);
      });
    }
  const square = wound([[0, 0], [10, 0], [10, 10], [0, 10]]);
  near(Math.abs(ringArea(offsetRing(square, 1))), 64, 1e-9);
  near(Math.abs(ringArea(offsetRing(square, -1))), 144, 1e-9);
});

test('roof slopes cover their outline exactly and meet in a ridge over a rectangle', () => {
  const rect = wound([[0, 0], [10, 0], [10, 6], [0, 6]]);
  const { bands, rest } = shrinkRing(rect, 9);
  assert.equal(rest.length, 0, 'nothing is left in the middle');
  near(bands[bands.length - 1].s1, 3, 1e-6, 'the ridge lies half the width away from the eaves');
  for (const ring of outlines(200)) {
    const roof = shrinkRing(ring, 4);
    const slopes = roof.bands.reduce(
      (sum, { from, to }) => sum + Math.abs(ringArea(from)) - Math.abs(ringArea(to)),
      0,
    );
    const left = roof.rest.length ? Math.abs(ringArea(roof.rest)) : 0;
    near(slopes + left, Math.abs(ringArea(ring)), 0.9, `${ring.length} corners`);
  }
});

test('faces pinched to a point keep a normal of length one, and faces without an area are left out', () => {
  const m = new MeshBuilder();
  const paint = rgb('#ffffff');
  m.quad([0, 0, 0], [1, 0, 0], [1, 1, 0], [1, 1, 0], paint);
  m.facing([0, 0, 0], [0, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, -1], paint);
  assert.equal(m.size, 8);
  m.quad([0, 0, 0], [1, 0, 0], [1, 0, 0], [0, 0, 0], paint);
  assert.equal(m.size, 8);
  const { array } = m.build().getAttribute('normal');
  for (let i = 0; i < array.length; i += 3) near(Math.hypot(array[i], array[i + 1], array[i + 2]), 1, 1e-6);
  assert.deepEqual([array[2], array[14]], [1, -1], 'facing the way it is told');
});

/** Every mesh of some buildings, as [name, geometry]. */
function meshesOf(buildings, styleId = 'modern') {
  const built = buildArchitecture(buildings, { styleId, style: BUILDING_STYLES[styleId], override: null });
  const { facades, ...rest } = built;
  return [...facades, ...Object.entries(rest)].filter(([, geometry]) => geometry);
}
const building = (x, ring, h, extra = {}) => {
  const box = orientedBox(ring);
  const at = ring.map(([px, pz]) => [px + x, pz]);
  return { ...box, x: box.x + x, h, y: 10, footing: 8, colorIndex: 0, hasRoof: false, ring: at, front: 0, fronts: [0], shopfronts: [0], ...extra };
};

test('every kind of building is a closed, finite shape between its foundation and its roof', () => {
  const rng = mulberry32(4);
  const uses = ['house', 'flats', 'office', 'shop', 'industry', 'worship', 'civic', 'shed'];
  const roofs = [undefined, 'flat', 'gabled', 'hipped', 'mansard', 'pyramidal', 'dome', 'onion', 'sawtooth'];
  const shapes = outlines(40);
  const real = Object.values(PLACES).flatMap((place, p) =>
    uses.flatMap((use, u) =>
      roofs.map((roof, r) => {
        const n = (p * 8 + u) * 9 + r;
        const plain = n % 2 === 0;
        const [w, d] = [6 + rng() * 14, 6 + rng() * 14];
        const ring = plain
          ? [[-w / 2, d / 2], [w / 2, d / 2], [w / 2, -d / 2], [-w / 2, -d / 2]]
          : shapes[n % shapes.length];
        const box = orientedBox(ring);
        const site = { area: box.w * box.d * box.fill, short: Math.min(box.w, box.d), plain, floors: 1 + (n % 14) };
        const { h, look } = dress({ ring: [], use, roof }, site, regionOf(place), rng);
        const made = building((n % 30) * 60, ring, h, { look });
        return plain ? { ...made, ring: undefined, w, d, rotation: 0 } : made;
      }),
    ),
  );
  // As tall as the "Most floors" slider allows.
  const invented = Object.entries(BUILDING_STYLES).map(([style, { heightBias, floorHeight }]) => [
    Array.from({ length: 30 }, (_, i) => ({
      ...building(
        i * 60,
        [[-6, 5], [6, 5], [6, -5], [-6, -5]],
        (1 + (i % Math.round(40 * heightBias))) * floorHeight,
      ),
      ring: undefined,
      hasRoof: i % 2 === 0,
      rotation: i,
    })),
    style,
  ]);
  for (const [buildings, style] of [[real, 'modern'], ...invented]) {
    const top = 10 + Math.max(...buildings.map((b) => b.h + (b.look?.rise ?? b.h * 0.6))) + 24;
    for (const [name, geometry] of meshesOf(buildings, style)) {
      const [p, n] = ['position', 'normal'].map((k) => geometry.getAttribute(k).array);
      const index = geometry.index.array;
      let turned = 0;
      for (let i = 0; i < p.length; i += 3) {
        near(Math.hypot(n[i], n[i + 1], n[i + 2]), 1, 1e-3, `${style} ${name}: normal`);
        assert.ok(p[i + 1] > 7.3 && p[i + 1] < top, `${style} ${name}: height ${p[i + 1]}`);
      }
      for (let i = 0; i < index.length; i += 3) {
        const [a, b, c] = [index[i], index[i + 1], index[i + 2]].map((k) => k * 3);
        const [ux, uy, uz] = [0, 1, 2].map((k) => p[b + k] - p[a + k]);
        const [vx, vy, vz] = [0, 1, 2].map((k) => p[c + k] - p[a + k]);
        const face = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
        const area = Math.hypot(...face);
        if (area > 1e-3 && face[0] * n[a] + face[1] * n[a + 1] + face[2] * n[a + 2] < -0.2 * area) turned++;
      }
      assert.equal(turned, 0, `${style} ${name}: ${turned} of ${index.length / 3} faces look inwards`);
    }
  }
});

test('the door is in the wall along the street, and turrets have none', () => {
  const ring = [[-5, 4], [5, 4], [5, -4], [-5, -4]];
  const look = { facade: 'classic', wall: '#dddddd', roof: '#555555', shape: 'flat', rise: 0, storey: 3 };
  /** Corners of all details lower than a door, relative to the middle of the building. */
  const low = (extra) => {
    const details = meshesOf([building(0, ring, 9, { look, ...extra })]).find(([name]) => name === 'details')[1];
    const p = details.getAttribute('position').array;
    const out = [];
    for (let i = 0; i < p.length; i += 3) if (p[i + 1] > 10.4 && p[i + 1] < 12.2) out.push([p[i], p[i + 2]]);
    return out;
  };
  assert.equal(low({ front: undefined, fronts: [], shopfronts: [] }).length, 0);
  // Walls run +z, +x, -z, -x: each door stands out on its own side.
  [[1, 1], [0, 1], [1, -1], [0, -1]].forEach(([axis, sign], front) => {
    const corners = low({ front, fronts: [front], shopfronts: [] });
    assert.ok(corners.length > 8, `door in wall ${front}`);
    const wall = axis ? 4 : 5;
    for (const corner of corners) assert.ok(corner[axis] * sign > wall - 0.8, `wall ${front}: ${corner}`);
  });
});
