import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoader } from './source-loader.mjs';

const load = createLoader();
const { PICTURE, readMap, squareUp } = load('@/lib/map-reading');
const { readDrawnMap } = load('@/lib/map-inks');
const { insideRings, ringArea } = load('@/lib/polygon');
const { DEFAULT_WORLD } = load('@/config/constants');
const { generateWorld } = load('@/lib/worldgen');
const { mulberry32 } = load('@/lib/rng');
const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ''} ${actual} != ${expected}`);

/** The RGBA pixels of a picture in which `ink(x, z)` colors every spot, with the soft edges a map renderer draws. */
function paint(ink) {
  const data = new Uint8ClampedArray(PICTURE * PICTURE * 4).fill(255);
  for (let i = 0; i < PICTURE * PICTURE; i++) {
    const [x, z] = [i % PICTURE, Math.floor(i / PICTURE)];
    const spots = [0.25, 0.75].flatMap((u) => [0.25, 0.75].map((v) => ink(x + u, z + v)));
    for (let k = 0; k < 3; k++) data[i * 4 + k] = spots.reduce((sum, s) => sum + s[k], 0) / 4;
  }
  return data;
}

const CELL = PICTURE / 192;
const classAt = ({ cells }, x, z) => cells[Math.floor(z / CELL) * 192 + Math.floor(x / CELL)];
const pointsOf = ({ ring }) =>
  Array.from({ length: ring.length / 2 }, (_, i) => [ring[i * 2] * CELL, ring[i * 2 + 1] * CELL]);

/* A drawn map: a river, a park, streets over a bridge, and buildings of four shapes. */

const [LAND, WATER, PARK, STREET, HOUSE, LETTER] = [
  [242, 239, 233],
  [170, 211, 223],
  [205, 235, 176],
  [255, 255, 255],
  [217, 208, 201],
  [95, 99, 104],
];
const [COLUMNS, ROWS] = [[200, 560], [150, 620]];
const box = (x, z, w, d, turn = 0) => {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  return [[-w, -d], [w, -d], [w, d], [-w, d]].map(([a, b]) => [
    x + (a * c - b * s) / 2,
    z + (a * s + b * c) / 2,
  ]);
};
const HOUSES = [
  [box(300, 220, 60, 36)],
  [box(420, 225, 48, 30, 0.4)],
  [[[60, 60], [130, 60], [130, 90], [95, 90], [95, 125], [60, 125]]], // an L
  [box(660, 250, 80, 70), box(660, 250, 36, 30)], // around a courtyard
];
const inRiver = (z) => Math.abs(z - 420) < 34;
const drawing = paint((x, z) => {
  // The name of a street, written over it.
  if (Math.abs(z - 150) < 4 && x > 330 && x < 420 && Math.floor(x / 3) % 3) return LETTER;
  if (COLUMNS.some((c) => Math.abs(x - c) < 7) || ROWS.some((r) => Math.abs(z - r) < 7)) return STREET;
  if (inRiver(z)) return WATER;
  if (HOUSES.some((rings) => insideRings(x, z, rings))) return HOUSE;
  if (x > 600 && z > 480 && z < 590) return PARK;
  return LAND;
});

test('a drawn map: every ink is told apart, names are read past, and water runs on under bridges', () => {
  const map = readMap(drawing);
  assert.equal(classAt(map, 380, 420), 1, 'river');
  assert.equal(classAt(map, 200, 420), 1, 'the river under a bridge');
  assert.equal(classAt(map, 700, 530), 2, 'park');
  assert.equal(classAt(map, 300, 220), 4, 'house');
  assert.equal(classAt(map, 200, 300), 3, 'street');
  assert.equal(classAt(map, 375, 150), 3, 'street under its name');
  assert.equal(classAt(map, 660, 250), 0, 'courtyard');
  assert.equal(classAt(map, 380, 300), 0, 'land');
});

test('streets of a drawn map are lines of the right width that meet in shared points', () => {
  const { roadPaths } = readMap(drawing);
  const points = roadPaths.flatMap(({ pts }) => pts);
  assert.ok(points.flat().every(Number.isFinite));
  for (const { m } of roadPaths) near(m, (14 * 420) / PICTURE, 1, 'width in metres');
  for (const x of COLUMNS)
    for (const z of ROWS) {
      const here = points.filter((p) => Math.hypot(p[0] * CELL - x, p[1] * CELL - z) < 5);
      assert.ok(here.length >= 2, `streets meet at ${x}, ${z}`);
      assert.equal(new Set(here.map(String)).size, 1, 'and in one point');
    }
  // One line from edge to edge, bridge and lettering included.
  const covered = (x, z) =>
    roadPaths.some(({ pts }) =>
      pts.some(([bx, bz], i) => {
        if (!i) return false;
        const [ax, az] = pts[i - 1];
        const [dx, dz] = [bx - ax, bz - az];
        const t = Math.max(0, Math.min(1, ((x / CELL - ax) * dx + (z / CELL - az) * dz) / (dx * dx + dz * dz)));
        return Math.hypot(ax + dx * t - x / CELL, az + dz * t - z / CELL) * CELL < 2.5;
      }),
    );
  for (let s = 12; s < PICTURE - 12; s += 6) {
    for (const x of COLUMNS) assert.ok(covered(x, s), `street at ${x}, ${s}`);
    for (const z of ROWS) assert.ok(covered(s, z), `street at ${s}, ${z}`);
  }
});

test('buildings of a drawn map keep their shape: straight walls, right angles, courtyards', () => {
  const { footprints } = readMap(drawing);
  assert.equal(footprints.length, HOUSES.length);
  for (const [outline, courtyard] of HOUSES) {
    const [cx, cz] = [0, 1].map((k) => outline.reduce((sum, p) => sum + p[k], 0) / outline.length);
    const read = footprints
      .map((f) => ({ f, ring: pointsOf(f) }))
      .find(({ ring }) => Math.hypot(ring[0][0] - cx, ring[0][1] - cz) < 60);
    assert.equal(read.ring.length, outline.length, 'corners');
    near(Math.abs(ringArea(read.ring)) / Math.abs(ringArea(outline)), 1, 0.08, 'area');
    read.ring.forEach(([x, z], i) => {
      const n = read.ring.length;
      const [[ax, az], [bx, bz]] = [read.ring[(i + n - 1) % n], read.ring[(i + 1) % n]];
      const [ux, uz, vx, vz] = [ax - x, az - z, bx - x, bz - z];
      near((ux * vx + uz * vz) / (Math.hypot(ux, uz) * Math.hypot(vx, vz)), 0, 0.02, 'right angle');
    });
    assert.equal(read.f.holes?.length ?? 0, courtyard ? 1 : 0);
  }
  // A round tower stays round.
  const round = Array.from({ length: 16 }, (_, i) => [
    100 + Math.cos((i / 8) * Math.PI) * 30,
    100 + Math.sin((i / 8) * Math.PI) * 30,
  ]);
  assert.equal(squareUp(round).length, 16);
});

/* An aerial photograph: everything has a grain, a street is even along its length, and a lake is dark and calm. */

test('a photograph is told from a drawing, and shows its lake, its street and roofs beside it', () => {
  const rng = mulberry32(5);
  const grain = Float32Array.from({ length: 193 * 193 }, () => rng() - 0.5);
  const rough = (x, z, size) => grain[(Math.floor(z / size) % 193) * 193 + (Math.floor(x / size) % 193)];
  const roof = (x, z) => {
    // Rows of houses on both sides of the street, with yards between them.
    const side = Math.abs(z - 380) - 30;
    return side > 0 && side < 150 && side % 50 < 36 && x % 42 < 32;
  };
  const photo = paint((x, z) => {
    const fine = rough(x, z, 1) * 14;
    if (Math.hypot(x - 600, (z - 640) * 1.4) < 110) return [38 + fine / 6, 52 + fine / 6, 58 + fine / 6];
    if (Math.abs(z - 380) < 8) return [146 + fine / 3, 145 + fine / 3, 142 + fine / 3];
    if (roof(x, z)) {
      const tone = 150 + rough(x, z, 42) * 70 + fine * 2;
      return [tone + 6, tone, tone - 8];
    }
    if (z < 130 || z > 560) {
      const leaves = rough(x, z, 5) * 46 + fine;
      return [70 + leaves, 98 + leaves, 52 + leaves];
    }
    return [104 + fine * 2 + rough(x, z, 9) * 24, 98 + fine * 2 + rough(x, z, 9) * 24, 86 + fine * 2];
  });
  assert.equal(readDrawnMap(photo, PICTURE), null, 'no drawing');
  assert.ok(readDrawnMap(drawing, PICTURE), 'no photograph');
  const map = readMap(photo);
  assert.equal(classAt(map, 600, 640), 1, 'lake');
  assert.equal(classAt(map, 200, 60), 2, 'wood');
  assert.ok(map.treePoints.length > 100, `${map.treePoints.length} trees`);
  const along = map.roadPaths.flatMap(({ pts }) => pts).filter(([, z]) => Math.abs(z * CELL - 380) < 8);
  assert.ok(Math.max(...along.map(([x]) => x)) - Math.min(...along.map(([x]) => x)) > 130, 'street');
  assert.ok(map.footprints.length > 12, `${map.footprints.length} houses`);
  for (const footprint of map.footprints) {
    const ring = pointsOf(footprint);
    const [x, z] = [0, 1].map((k) => ring.reduce((sum, p) => sum + p[k], 0) / ring.length);
    assert.ok(Math.abs(z - 380) > 12, `a house at ${x.toFixed()}, ${z.toFixed()} stands in the street`);
    assert.ok(z > 150 && z < 600, `a house at ${x.toFixed()}, ${z.toFixed()} stands in the wood`);
  }
});

const builtOn = (analysis) =>
  generateWorld({ ...DEFAULT_WORLD, map: { enabled: true, analysis: { sourceName: '', ...analysis } } }).buildings;

test('a photograph of a wild shore becomes no town', () => {
  const rng = mulberry32(9);
  const grain = Float32Array.from({ length: 193 * 193 }, () => rng() - 0.5);
  const rough = (x, z, size) => grain[(Math.floor(z / size) % 193) * 193 + (Math.floor(x / size) % 193)];
  const rocks = [[120, 520], [430, 600], [610, 470], [300, 700]];
  const photo = paint((x, z) => {
    const fine = rough(x, z, 1) * 14;
    if (z < 380) return [16 + fine / 6, 17 + fine / 6, 26 + fine / 6];
    // The even edge of a clearing looks just like a street, and leads nowhere.
    if (Math.abs(z - 540) < 6 && x > 200 && x < 330) return [146 + fine / 3, 145 + fine / 3, 142 + fine / 3];
    if (rocks.some(([u, v]) => Math.hypot(u - x, v - z) < 42)) {
      const tone = 120 + rough(x, z, 9) * 110 + fine;
      return [tone + 4, tone, tone - 6];
    }
    const leaves = rough(x, z, 5) * 46 + fine;
    return [70 + leaves, 98 + leaves, 52 + leaves];
  });
  const map = readMap(photo);
  assert.equal(classAt(map, 400, 200), 1, 'lake');
  assert.equal(map.roadPaths.length, 0, 'streets');
  assert.deepEqual(map.footprints, []);
  assert.ok(!map.cells.includes(4), 'rocks are no roofs');
  assert.equal(builtOn({ width: 192, height: 192, ...map }).length, 0);
});

test('where a map only shows that there are buildings, their size does not hang on how finely it was read', () => {
  const [coarse, fine] = [96, 192].map((res) => {
    const cells = Array.from({ length: res * res }, (_, i) => {
      const [x, z] = [(i % res) / res, Math.floor(i / res) / res];
      return Math.hypot(x - 0.5, z - 0.5) < 0.3 ? 4 : 0;
    });
    return builtOn({ width: res, height: res, cells });
  });
  const middle = (all, size) => all.map(size).sort((a, b) => a - b)[all.length >> 1];
  assert.ok(coarse.length > 60, `${coarse.length} buildings`);
  near(fine.length / coarse.length, 1, 0.15, 'number');
  near(middle(fine, (b) => b.w), middle(coarse, (b) => b.w), 0.5, 'width');
  for (const { w, d, h } of [...coarse, ...fine])
    assert.ok(h <= 8 * Math.min(w, d), `${h.toFixed()} m tall on ${w.toFixed(1)} by ${d.toFixed(1)} m`);
});
