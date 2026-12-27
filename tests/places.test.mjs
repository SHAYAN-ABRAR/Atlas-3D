import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoader } from './source-loader.mjs';
import { TOWN, createRelief, createTown } from './osm-town.mjs';

const load = createLoader();
const geo = load('@/lib/geo');
const osm = load('@/services/osm');
const { groundFrom } = load('@/services/elevation');
const { DEFAULT_WORLD } = load('@/config/constants');
const { generateWorld } = load('@/lib/worldgen');
const { DRY, orientedBox, outlineOf, placeBuildings } = load('@/lib/worldgen/place');
const { along } = load('@/lib/worldgen/near');
const { insideRings } = load('@/lib/polygon');
const { roadSurface } = load('@/lib/worldgen/road-profile');
const { buildSharedNodeNetwork } = load('@/lib/worldgen/road-network');
const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ''} ${actual} != ${expected}`);

/** The analysis the app builds from a download, without the network. */
function analyzeTown(options = {}) {
  const elements = createTown(TOWN, options);
  const bbox = geo.bboxAround(TOWN, TOWN.sideMeters);
  const cells = osm.rasterizeOsm(elements, bbox, 192);
  const footprints = osm.extractFootprints(elements, bbox, 192);
  const sea = osm.seaOf(elements, bbox, 192);
  return {
    width: 192,
    height: 192,
    cells,
    sourceName: 'test',
    source: 'osm',
    location: 'Testville',
    roadPaths: osm.extractRoadPaths(elements, bbox, 192),
    footprints,
    treePoints: osm.extractTrees(elements, bbox, 192),
    elevation: groundFrom(createRelief(), footprints, cells, sea, TOWN.sideMeters),
    geo: { ...TOWN, bbox, method: 'search', countryCode: 'bd' },
    coverage: { water: 0, vegetation: 0, road: 0, building: 0 },
  };
}
const townWorld = (options) => {
  const world = structuredClone(DEFAULT_WORLD);
  world.map = { enabled: true, analysis: analyzeTown(options) };
  return world;
};

test('coordinates are read from every format people paste, and names are not mistaken for them', () => {
  const same = (text, lat, lon) => {
    const p = geo.parseCoordinates(text);
    assert.ok(p, text);
    near(p.lat, lat, 1e-4, text);
    near(p.lon, lon, 1e-4, text);
  };
  same('23.7772, 90.3751', 23.7772, 90.3751);
  same(' -33.8568  151.2153 ', -33.8568, 151.2153);
  same('23.7772° N, 90.3751° E', 23.7772, 90.3751);
  same('33.8568 S, 151.2153 E', -33.8568, 151.2153);
  same(`23°46'37.9"N 90°22'30.4"E`, 23.77719, 90.37511);
  same('40°41′21″N 74°02′40″W', 40.68917, -74.04444);
  same('https://www.google.com/maps/@48.8584,2.2945,17z', 48.8584, 2.2945);
  same('https://www.google.com/maps/place/X/@1,2,3z/data=!3d48.8584!4d2.2945', 48.8584, 2.2945);
  same('https://www.openstreetmap.org/#map=17/51.50740/-0.12780', 51.5074, -0.1278);
  same('https://maps.apple.com/?ll=35.6586,139.7454', 35.6586, 139.7454);
  same('geo:35.6586,139.7454?z=16', 35.6586, 139.7454);
  for (const text of ['Dhaka', '221B Baker Street', '10, Downing Street', '95.2, 20.1', '', '12'])
    assert.equal(geo.parseCoordinates(text), null, text);
  near(geo.findCoordinates('site_23.7772_90.3751.png').lon, 90.3751, 1e-9);
  assert.equal(geo.findCoordinates('IMG_2024.11.02_14.30.png'), null);
});

test('the area box is square on the ground at any latitude', () => {
  for (const lat of [0, 23.8, 51.5, -33.9, 69.6]) {
    const [s, w, n, e] = geo.bboxAround({ lat, lon: 10 }, 1000);
    near(geo.haversineMeters({ lat: s, lon: 10 }, { lat: n, lon: 10 }), 1000, 6, `height ${lat}`);
    near(geo.haversineMeters({ lat, lon: w }, { lat, lon: e }), 1000, 6, `width ${lat}`);
  }
  const back = geo.worldToLatLon(TOWN, 120, -340);
  near(geo.haversineMeters(TOWN, back), Math.hypot(120, 340), 2); // sphere against ellipsoid
  const tile = geo.toTile(TOWN, 15);
  near(geo.fromTile(tile.x, tile.y, 15).lat, TOWN.lat, 1e-9);
});

test('label positions recover the exact map scale and ignore a label matched to the wrong town', () => {
  const metersPerPixel = 1.7;
  const per = geo.metersPerDegree(TOWN.lat);
  const label = (n, px, py, name) => ({
    label: n,
    px,
    py,
    name,
    lat: TOWN.lat - ((py - 400) * metersPerPixel) / per.lat,
    lon: TOWN.lon + ((px - 640) * metersPerPixel) / per.lon,
  });
  const hits = [
    label(0, 180, 120, 'North Road'),
    { ...label(0, 180, 120, 'North Road'), lat: 51.5, lon: -0.12 },
    label(1, 1010, 210, 'City Park'),
    label(2, 620, 660, 'Central Station'),
    { ...label(3, 300, 500, 'High Street'), lat: TOWN.lat + 0.4 },
  ];
  const fit = geo.fitLabels(hits, 1280);
  near(fit.metersPerPixel, metersPerPixel, 0.01);
  assert.equal(fit.hits.length, 3);
  near(geo.haversineMeters(fit.at(640, 400), TOWN), 0, 2, 'image centre');
  assert.equal(geo.fitLabels(hits.slice(0, 1), 1280), null);
  // Two labels in mirrored positions are a wrong match, not an upside-down map.
  const swapped = [label(0, 100, 100, 'A'), label(1, 1100, 700, 'B')];
  [swapped[0].px, swapped[1].px] = [swapped[1].px, swapped[0].px];
  [swapped[0].py, swapped[1].py] = [swapped[1].py, swapped[0].py];
  assert.equal(geo.fitLabels(swapped, 1280), null);
});

test('footprints keep position, size and height, and mapped parts replace their outline', () => {
  const { footprints, geo: ref } = analyzeTown();
  const toMeters = (flat) => {
    const out = [];
    for (let i = 0; i < flat.length; i += 2)
      out.push([(flat[i] / 192 - 0.5) * ref.sideMeters, (flat[i + 1] / 192 - 0.5) * ref.sideMeters]);
    return out;
  };
  const boxes = footprints.map((f) => ({ ...f, box: orientedBox(toMeters(f.ring)) }));
  const tower = boxes.find((f) => f.h === 80);
  near(tower.box.w * tower.box.d * tower.box.fill, 26 * 24, 3, 'tower area');
  assert.equal(tower.base, 14);
  assert.ok(!boxes.some((f) => f.h === 96 && !f.base), 'the landmark outline must be dropped');
  const school = boxes.find((f) => f.holes);
  near(school.h, 12.4, 0.01);
  assert.equal(school.holes.length, 1);
  assert.ok(!boxes.some((f) => Math.abs(f.box.w * f.box.d - 160) < 1 && f.h === undefined && f.roof));
  assert.ok(footprints.length > 250);
});

test('mapped parts rest on the roof below them, while arches and bridges between towers stay open', () => {
  const part = (x, z, w, d, base, h) => ({
    ring: [-w, -d, w, -d, w, d, -w, d].map((v, i) => 96 + v / 2 + (i % 2 ? z : x)),
    base,
    h,
  });
  const footprints = [
    // A church. Both parts of its nave start too high, and overlap each other and a turret.
    part(0, 0, 40, 18, 0, 25), part(4, 0, 28, 11, 30, 34), part(-2, 0, 17, 11, 30, 34), part(-10, -6, 3, 3, 0, 36),
    // An arch between two houses, over a street.
    part(-70, 0, 10, 10, 0, 12), part(-50, 0, 10, 10, 0, 12), part(-60, 0, 11, 8, 4, 12),
    // A bridge between two towers, high above a hall.
    part(50, 40, 12, 12, 0, 60), part(80, 40, 12, 12, 0, 60), part(65, 40, 19, 5, 30, 34), part(65, 40, 17, 12, 0, 8),
    // A top floor that only touches the lift shaft in its middle.
    part(-60, 50, 20, 20, 0, 28), part(-60, 50, 5, 5, 0, 40), part(-60, 50, 14, 14, 33, 37),
  ];
  const buildings = placeBuildings(DEFAULT_WORLD, { width: 192, height: 192, footprints }, () => 10, 192);
  assert.deepEqual(buildings.map((b) => b.base ?? 0), [0, 25, 25, 0, 0, 0, 4, 0, 0, 30, 0, 0, 0, 28]);
  buildings.forEach((b, i) => near((b.base ?? 0) + b.h, footprints[i].h, 1e-9, 'top'));
});

test('a lake split into ways fills completely, keeps its island, and streets never dam it', () => {
  const { cells } = analyzeTown();
  const at = (x, z) => cells[Math.floor((z / 900 + 0.5) * 192) * 192 + Math.floor((x / 900 + 0.5) * 192)];
  const turn = (u, v) => {
    const bend = Math.sin(v / 170) * 14;
    return [
      (u + bend) * Math.cos(0.21) - v * Math.sin(0.21),
      (u + bend) * Math.sin(0.21) + v * Math.cos(0.21),
    ];
  };
  assert.equal(at(...turn(250, 235)), 1, 'open water');
  assert.equal(at(...turn(170, 215)), 1, 'open water');
  assert.equal(at(...turn(215, 235)), 2, 'the island stays parkland');
  assert.equal(at(...turn(100, 340)), 2, 'park around the lake');
});

test('coastlines flood only the seaward side', () => {
  const { cells } = analyzeTown({ coast: true });
  assert.equal(cells[3 * 192 + 96], 1, 'north is sea');
  assert.equal(cells[188 * 192 + 96] === 1, false, 'south is land');
  const sea = cells.filter((c) => c === 1).length / cells.length;
  assert.ok(sea > 0.1 && sea < 0.3, `sea share ${sea}`);
});

test('streets that share a point meet, and a flyover passes over them', () => {
  const lines = [
    { width: 6, pts: [[-50, 0], [0, 0]] },
    { width: 6, pts: [[0, 0], [50, 0]] },
    { width: 6, pts: [[0, -50], [0, 0], [0, 50]] },
    { width: 9, deck: 5.5, pts: [[-50, 20], [50, 20]] },
    { width: 2, foot: true, pts: [[10, 10], [40, 40]] },
  ];
  const net = buildSharedNodeNetwork(lines, 3);
  assert.equal(net.junctions.length, 1);
  assert.equal(net.junctions[0].arms.length, 4);
  assert.equal(net.ribbons.filter((r) => r.deck).length, 1, 'the flyover is one uncut ribbon');
  assert.equal(net.ribbons.filter((r) => r.foot).length, 1);
  // Two ways that only continue each other become one street with no joint.
  const joined = buildSharedNodeNetwork([lines[0], lines[1]], 3);
  assert.equal(joined.junctions.length, 0);
  assert.equal(joined.ribbons.length, 1);
  assert.equal(joined.ribbons[0].pts.length, 3);
  // One-way pieces pointing at each other stay separate.
  const clash = buildSharedNodeNetwork([
    { width: 6, oneway: true, pts: [[-50, 0], [0, 0]] },
    { width: 6, oneway: true, pts: [[50, 0], [0, 0]] },
  ]);
  assert.equal(clash.ribbons.length, 2);
});

test('a real place builds to scale on its own terrain', () => {
  const world = townWorld();
  const gen = generateWorld(world);
  assert.equal(gen.size, 900);
  assert.equal(gen.geo.countryCode, 'bd');
  assert.ok(gen.buildings.length > 250, `${gen.buildings.length} buildings`);
  // The hill in the north-east stands about 22 m above the plain.
  near(gen.heightAt(300, -330) - gen.heightAt(-400, 400), 21, 4, 'relief');
  const altitude = (y) => y + gen.seaLevelOffset;
  near(altitude(gen.heightAt(-400, 400)), 8, 1.5, 'metres above sea level');
  // Every building stands on the ground it covers.
  for (const b of gen.buildings) {
    assert.ok(Number.isFinite(b.y) && b.footing <= b.y + 1e-3);
    assert.ok(b.h >= 2.4 && b.h < 120);
  }
  const doubled = structuredClone(world);
  doubled.map.exaggeration = 2;
  const tall = generateWorld(doubled);
  near(tall.heightAt(300, -330) - tall.heightAt(-400, 400), 42, 7, 'exaggerated relief');
  assert.equal(generateWorld(structuredClone(world)), gen, 'equal input reuses the cached world');
});

test('buildings stand on the ground: no floating foundations, no lots in the water, level shop fronts', () => {
  const gen = generateWorld(townWorld());
  let [doors, level] = [0, 0];
  for (const b of gen.buildings) {
    if (b.base) continue;
    const walls = outlineOf(b);
    for (const { x, z } of along(walls, 3, true)) {
      const ground = gen.heightAt(x, z);
      assert.ok(ground > b.footing - 0.02, `the ground falls away under a wall at ${x}, ${z}`);
    }
    // The canal of this town runs through some lots; their houses stay, above the water.
    assert.ok(b.y > gen.waterAt(b.x, b.z) + 0.5);
    if (b.front === undefined) continue;
    assert.ok(b.fronts.includes(b.front));
    assert.ok(b.shopfronts.every((wall) => b.fronts.includes(wall)));
    const [[ax, az], [bx, bz]] = [walls[b.front], walls[(b.front + 1) % walls.length]];
    const len = Math.hypot(bx - ax, bz - az);
    const before = gen.heightAt((ax + bx) / 2 + ((az - bz) / len) * 1.5, (az + bz) / 2 + ((bx - ax) / len) * 1.5);
    doors++;
    if (Math.abs(before - b.y) < 0.5) level++;
  }
  assert.ok(doors > 200 && level / doors > 0.9, `${level} of ${doors} doors are level with the ground`);
});

test('streets by the water stand on quays: level paving to the edge, then straight down', () => {
  const gen = generateWorld(townWorld());
  assert.ok(gen.quays.length > 1);
  let checked = 0;
  for (const { pts } of gen.quays)
    for (let i = 1; i + 1 < pts.length; i++) {
      const [a, p, b] = [pts[i - 1], pts[i], pts[i + 1]];
      if (a.open || p.open || b.open) continue; // a street runs out over the wall
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const [nx, nz] = [(a.z - b.z) / len, (b.x - a.x) / len];
      assert.ok(p.y > p.level + 0.7, 'the wall stands out of the water');
      const [land, bed] = [1, -1].map((side) => gen.heightAt(p.x + nx * side, p.z + nz * side));
      if (Math.abs(land - p.y) < 0.6 && bed < p.level - 0.5) checked++;
      else checked -= 9;
    }
  assert.ok(checked > 50, `${checked}`);
});

test('bridges clear the water and leave it open below, and bends of streets meet without steps', () => {
  const gen = generateWorld(townWorld());
  const surface = roadSurface(gen, true);
  let spans = 0;
  surface.profiles.forEach((road, i) => {
    if (gen.roadPolylines[i].deck !== undefined) return;
    for (let k = 0; k < road.n; k++) {
      const level = gen.waterAt(road.x[k], road.z[k]);
      if (level === DRY || road.ground[k] > level - 0.5) continue;
      spans++;
      assert.ok(road.y[k] > level + 0.5, 'the deck stands clear of the water');
    }
  });
  assert.ok(spans > 10, `${spans} samples over water`);
  gen.junctions.forEach((a, i) =>
    gen.junctions.slice(i + 1).forEach((b, j) => {
      if (Math.hypot(a.x - b.x, a.z - b.z) > 40) return;
      for (const [x, z] of [...a.ring, ...b.ring])
        if (insideRings(x, z, [a.ring]) && insideRings(x, z, [b.ring]))
          near(surface.junctionAt(i, x, z), surface.junctionAt(i + 1 + j, x, z), 0.05, 'floors');
    }),
  );
});

test('mapped trees keep off the lanes, and the sea goes on past the edge of the map', () => {
  const gen = generateWorld(townWorld({ coast: true }));
  const lanes = gen.roadPolylines.filter((road) => !road.foot && road.deck === undefined);
  const spots = lanes.flatMap((road) => along(road.pts, 1).map((p) => ({ ...p, half: road.width / 2 })));
  assert.ok(gen.trees.length > 50);
  for (const tree of gen.trees)
    for (const { x, z, half } of spots)
      assert.ok(Math.hypot(tree.x - x, tree.z - z) > half - 0.6, `a tree in the road at ${tree.x}, ${tree.z}`);
  // The hill in this town's elevation data runs on into the sea, which is level all the same.
  for (const [x, z] of [[-300, -445], [400, -445], [0, -700], [300, -1400]]) {
    near(gen.waterAt(x, z), gen.waterAt(0, -440), 0.01, 'one sea');
    const ground = Math.abs(z) < 450 ? gen.heightAt(x, z) : gen.apronAt(x, z);
    assert.ok(ground < gen.waterAt(x, z), `dry sea bed at ${x}, ${z}`);
  }
  assert.ok(gen.apronAt(0, 700) > gen.waterAt(0, -440), 'land in the south');
});

test('a mapped beach is sand down to the water, with nothing planted on it', () => {
  const gen = generateWorld(townWorld({ coast: true }));
  const { heights, res, sand, size } = gen;
  const at = (x, z) => Math.round((z / size + 0.5) * (res - 1)) * res + Math.round((x / size + 0.5) * (res - 1));
  assert.ok(sand[at(-9, -300)] > 0.99, 'the middle of the beach');
  assert.equal(sand[at(-60, 40)], 0, 'the town');
  // Going north from there, the sand reaches the waterline.
  let z = -300;
  while (heights[at(-9, z)] > gen.waterAt(-9, z)) z--;
  assert.ok(z < -304 && sand[at(-9, z + 3)] > 0.8, `${z}: ${sand[at(-9, z + 3)]}`);
  const mapped = new Set(gen.trees.filter((t) => sand[at(t.x, t.z)] > 0.9));
  assert.ok(mapped.size < 12, `${mapped.size} trees on the beach`);
});

test('false elevation at the shore is put right: the sea is level and beaches slope into it', () => {
  // 81 posts, 10 m apart: a slope from 24 m down to a shore at x = 400 m, water east of it.
  const n = 81;
  const sea = Array.from({ length: 192 * 192 }, (_, i) => i % 192 > 95);
  const map = sea.map((wet) => (wet ? 1 : 0));
  const grid = (at) => ({
    width: n,
    height: n,
    source: 'terrain-tiles',
    values: Array.from({ length: n * n }, (_, i) => at((i % n) * 10)),
  });
  const profile = (measured) => {
    const { values } = groundFrom(grid(measured), [], map, sea, 800);
    return values.slice(40 * n, 41 * n);
  };
  const land = (x) => (400 - x) * 0.06;
  // The sea bed instead of the surface, a dip at the beach, and hills that run on into the water.
  const bed = profile((x) => (x < 400 ? land(x) : -(x - 400) * 0.05));
  const dip = profile((x) => (x >= 380 && x < 400 ? -70 : Math.max(0, land(x))));
  const hills = profile((x) => (x < 370 ? land(x) : x < 390 ? -500 : 29 - x / 100));
  for (const [name, shore] of Object.entries({ bed, dip, hills })) {
    for (let i = 42; i < n; i++) assert.equal(shore[i], 0, `${name}: water at ${i * 10} m`);
    for (let i = 1; i < 41; i++) {
      assert.ok(shore[i] >= 0 && shore[i] <= shore[i - 1] + 0.05, `${name}: ${shore[i]} m at ${i * 10} m`);
      near(shore[i], Math.max(0, land(i * 10)), 2, name);
    }
  }
  // The Caspian Sea lies at -28 m, and its data says so.
  near(profile((x) => (x < 400 ? land(x) - 28 : -28))[60], -28, 0.05);
  // Without a sea nothing changes: polders and canyons stay as deep as they are.
  const inland = groundFrom(grid((x) => -30 - x / 40), [], map.map(() => 0), sea.map(() => false), 800);
  near(inland.values[40 * n + 40], -40, 0.2);
});

test('pavement stays on the ground: streets never sink into terrain or hover over it', () => {
  for (const world of [townWorld(), { ...structuredClone(DEFAULT_WORLD), seed: 99 }]) {
    const gen = generateWorld(world);
    const surface = roadSurface(gen, true);
    let checked = 0;
    let buried = 0;
    surface.profiles.forEach((road, i) => {
      if (road.foot || gen.roadPolylines[i].deck) return;
      for (let k = 0; k < road.n; k++) {
        const over = road.y[k] - road.ground[k];
        if (over > 0.6) continue; // a bridge span
        for (const side of [-0.48, 0.48]) {
          const x = road.x[k] + road.nx[k] * road.width * side;
          const z = road.z[k] + road.nz[k] * road.width * side;
          checked++;
          if (gen.heightAt(x, z) > road.y[k] + 0.02) buried++;
        }
      }
    });
    assert.ok(checked > 500);
    assert.ok(buried / checked < 0.02, `${buried} of ${checked} edge samples are under ground`);
  }
});

test('elevation smoothing removes rooftop noise but keeps the slope', () => {
  const { smoothElevation, decodeTerrarium } = load('@/services/elevation');
  near(decodeTerrarium(128, 8, 128), 8.5, 1e-9);
  near(decodeTerrarium(127, 255, 0), -1, 1e-9);
  const n = 33;
  const values = Array.from({ length: n * n }, (_, i) => (i % n) * 1.5 + ((i * 7919) % 13 === 0 ? 9 : 0));
  const out = smoothElevation({ width: n, height: n, values, source: 'terrain-tiles' }, 4).values;
  const row = 16 * n;
  near(out[row + 26] - out[row + 6], 30, 1.2);
  for (let x = 4; x < n - 5; x++) assert.ok(Math.abs(out[row + x + 1] - out[row + x] - 1.5) < 1.1);
});
