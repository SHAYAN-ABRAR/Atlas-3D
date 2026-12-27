import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoader } from './source-loader.mjs';

const load = createLoader();
const { DEFAULT_WORLD } = load('@/config/constants');
const { buildHeightfield, maskOf } = load('@/lib/worldgen/heightfield');
const { cutGround, splitCell, steppedSampler } = load('@/lib/worldgen/cuts');
const { traceShore } = load('@/lib/worldgen/quays');
const { BRIDGE_FREEBOARD, levelsOverWater, settleBridges, stopAtShores, straightenWaterSpans, waterSpans } =
  load('@/lib/worldgen/bridges');
const { mulberry32 } = load('@/lib/rng');
const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ''} ${actual} != ${expected}`);
const DRY = () => -1e4;

test('past the edge of a map seas go on, while rivers and islands at its border end', () => {
  const N = 192;
  const cells = Array.from({ length: N * N }, (_, i) => {
    const [x, z] = [i % N, Math.floor(i / N)];
    const island = x < 12 && z > 60 && z < 75;
    const river = x >= 50 && z >= 120 && z < 130;
    return (x < 50 && !island) || river ? 1 : 0;
  });
  const wet = maskOf({ cells, width: N, height: N }, (c) => c === 1, 2);
  assert.ok(wet(-60, 150) > 0.95, 'the sea goes on');
  assert.ok(wet(-60, 67) > 0.95, 'the island ends');
  assert.ok(wet(N + 60, 125) < 0.05, 'the river ends');
  assert.ok(wet(N + 60, 30) < 0.05, 'land goes on');
  for (let z = 1; z < N; z++)
    for (const x of [0, N])
      near(wet(x - 0.01, z), wet(x + 0.01, z), 0.35, `no step at the border, ${x}, ${z}`);
});

test('a town fills the puddles it is built on and keeps its ponds', () => {
  const [res, size] = [176, 420];
  const cell = size / (res - 1);
  /** Separate pieces of water: how large, and how near the middle of the map. */
  const waters = ({ heights, waterLevel }) => {
    const seen = new Uint8Array(heights.length);
    const out = [];
    for (let start = 0; start < heights.length; start++) {
      if (seen[start] || heights[start] >= waterLevel) continue;
      const piece = [start];
      seen[start] = 1;
      let middle = Infinity;
      for (const k of piece) {
        const [x, z] = [k % res, Math.floor(k / res)];
        middle = Math.min(middle, Math.hypot(x * cell - size / 2, z * cell - size / 2));
        for (const [n, there] of [[k - 1, x > 0], [k + 1, x < res - 1], [k - res, z > 0], [k + res, z < res - 1]])
          if (there && !seen[n] && heights[n] < waterLevel) {
            seen[n] = 1;
            piece.push(n);
          }
      }
      out.push({ area: piece.length * cell * cell, middle });
    }
    return out;
  };
  let filled = 0;
  for (let seed = 1; seed <= 16; seed++) {
    const world = { ...structuredClone(DEFAULT_WORLD), seed };
    const reach = (world.city.extent * size) / 2;
    const town = waters(buildHeightfield(world, res, size));
    world.city.enabled = false;
    const wild = waters(buildHeightfield(world, res, size));
    const puddle = ({ area, middle }) => area <= 300 && middle <= reach;
    assert.equal(town.filter(puddle).length, 0, `seed ${seed}`);
    assert.deepEqual(town, wild.filter((w) => !puddle(w)), `seed ${seed}: other water stays`);
    filled += wild.filter(puddle).length;
  }
  assert.ok(filled > 2, `${filled} puddles`);
});

test('a jump in the ground is a clean wall: level up to its line on both sides', () => {
  const grid = { res: 21, size: 40, heights: new Float32Array(21 * 21) };
  // High ground lies to the right of a line that runs north, a little askew.
  const [from, to] = [{ x: 5.3, z: 21 }, { x: -3.1, z: -21 }];
  const high = (x, z) => (z - from.z) * (to.x - from.x) - (x - from.x) * (to.z - from.z) > 0;
  for (let i = 0; i < 21 * 21; i++) grid.heights[i] = high((i % 21) * 2 - 20, Math.floor(i / 21) * 2 - 20) ? 10 : 2;
  const cuts = new Map();
  cutGround(cuts, grid, [from, to].map((p) => ({ ...p, high: 10, low: 2 })));
  const heightAt = steppedSampler(grid, cuts);
  const rng = mulberry32(3);
  for (let i = 0; i < 4000; i++) {
    const [x, z] = [rng() * 39.8 - 19.9, rng() * 39.8 - 19.9];
    near(heightAt(x, z), high(x, z) ? 10 : 2, 1e-4, `${x}, ${z}`);
  }
  // The two parts of a split cell cover it exactly and both face up.
  let split = 0;
  for (let k = 0; k < 20 * 21; k++) {
    const parts = k % 21 < 20 && splitCell(cuts, 21, k);
    if (!parts) continue;
    split++;
    const areas = [parts.high, parts.low].map((part) => {
      const corners = part.map((id) => {
        const at = id < 0 ? ~id >> 1 : id;
        const t = id < 0 ? cuts.get(~id).t : 0;
        return [(at % 21) + (~id & 1 ? 0 : t), Math.floor(at / 21) + (~id & 1 ? t : 0)];
      });
      return corners.reduce((sum, [x, z], i) => {
        const [u, v] = corners[(i + 1) % corners.length];
        return sum + (z * u - x * v) / 2;
      }, 0);
    });
    assert.ok(areas[0] > 0 && areas[1] > 0);
    near(areas[0] + areas[1], 1, 1e-6, 'area');
  }
  assert.ok(split >= 20, `${split} cells`);
});

test('a shore is traced with the land on its right, and an island all the way round', () => {
  const [res, size] = [41, 80];
  const depth = new Float32Array(res * res);
  for (let i = 0; i < depth.length; i++) {
    const [x, z] = [(i % res) * 2 - 40, Math.floor(i / res) * 2 - 40];
    depth[i] = Math.hypot(x, z) - 15;
  }
  const lines = traceShore({ res, size }, depth);
  assert.equal(lines.length, 1);
  const [line] = lines;
  assert.deepEqual(line[0], line[line.length - 1]);
  for (let i = 1; i < line.length; i++) {
    const [[ax, az], [bx, bz]] = [line[i - 1], line[i]];
    near(Math.hypot(bx, bz), 15, 0.1);
    assert.ok(-az * (bx - ax) + ax * (bz - az) > 0, 'the island is on the right');
  }
});

test('mapped bridges rise only over what passes below, as far as their ramps allow', () => {
  const lines = [
    { width: 7, pts: [[0, -80], [0, 80]] },
    { width: 9, deck: 1, pts: [[-60, 0], [60, 0]] },
    { width: 7, deck: 1, pts: [[-60, 40], [-20, 40]] }, // from bank to bank, over nothing but water
    { width: 2, foot: true, deck: 1, pts: [[-14, 60], [14, 60]] },
  ];
  settleBridges(lines, () => 5, DRY, 400);
  const [street, bridge, plain, footbridge] = lines;
  near(bridge.deck, 60 * 0.07, 1e-6, 'a street climbs 7 in 100');
  assert.deepEqual(street.dips.length, 1);
  near(street.dips[0][2], 5 - (5.2 - bridge.deck), 1e-6, 'the street below is dug in for the rest');
  assert.equal(plain.deck, undefined);
  near(footbridge.deck, 5.2, 1e-6, 'a footbridge takes the stairs');
});

test('invented streets cross narrow water once and end on dry ground at wide water', () => {
  // A river 24 m wide, and a lake from x = 120 on. Water stands at 0.
  const heightAt = (x) => Math.max(-3, Math.min(4, (Math.abs(x) - 12) / 2, (120 - x) / 2));
  const street = (z) => ({ width: 8, pts: [[-100, z], [180, z]] });
  const [one, ...others] = stopAtShores([street(0), street(12)], heightAt, 0);
  const ends = ({ pts }) => [pts[0], pts[pts.length - 1]].map(([x]) => x);
  assert.equal(others.length, 2, 'the street beside the bridge stops on both banks');
  for (const line of [one, ...others]) assert.ok(heightAt(ends(line)[1]) > 0.8, 'dry end');
  assert.ok(ends(one)[0] < -90 && ends(one)[1] > 100, 'the bridge leads on to the lake');
  const over = others.some((line) => ends(line)[0] < 0 && ends(line)[1] > 0);
  assert.equal(over, false);
});

test('bridges start at the top of their banks and run straight between them', () => {
  const s = Array.from({ length: 41 }, (_, i) => i);
  // Banks climb 1 in 1 out of water that is 12 m wide, up to 4 m on one side and 3 on the other.
  const heightAt = (x) => (x < 20 ? Math.min(4, 14 - x) : Math.min(3, x - 26));
  const wet = s.map((x) => heightAt(x) < -0.2);
  assert.deepEqual(waterSpans(s.map(heightAt), wet, s), [[10, 29]]);
  const samples = s.map((x) => [x, Math.sin(x)]);
  const deck = straightenWaterSpans(samples, heightAt, 0, 1.1);
  for (let k = 11; k < 29; k++) {
    near(deck[k], 4 + (3 - 4) * ((k - 10) / 19), 0.06, `deck at ${k}`);
    const t = (samples[k][0] - 10) / 19;
    near(samples[k][1], Math.sin(10) + (Math.sin(29) - Math.sin(10)) * t, 1e-6, 'straight');
  }
  assert.equal(deck[9], null);
  // Where the street stops over the water, it does so at the level it is given.
  const half = s.slice(0, 21).map((x) => [x, 0]);
  near(straightenWaterSpans(half, heightAt, 0, 1.1, [undefined, 6])[20], 6, 1e-6);
});

test('streets that meet over water hang between their banks, and the nearest one counts most', () => {
  // Banks at 2 m in the west, 30 m away, and at 6 m in the east, 10 m away.
  const heightAt = (x) => (x < -30 ? 2 : x > 10 ? 6 : -4);
  const lines = [
    { width: 6, pts: [[0, 0], [-60, 0]] },
    { width: 6, pts: [[0, 0], [60, 0]] },
  ];
  const junctions = [
    { x: 0, z: 0, ring: [], arms: [{ ribbon: 0, head: true }, { ribbon: 1, head: true }] },
    { x: 60, z: 0, ring: [], arms: [{ ribbon: 1, head: false }] },
  ];
  const [over, onLand] = levelsOverWater(lines, junctions, heightAt, () => 0);
  assert.ok(over > 4.5 && over < 6, `${over}`);
  assert.equal(onLand, undefined);
  const low = levelsOverWater(lines, junctions, (x) => heightAt(x) - 5.5, () => 0)[0];
  near(low, BRIDGE_FREEBOARD, 1e-6, 'never below the freeboard');
});
