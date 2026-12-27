import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoader } from './source-loader.mjs';

const load = createLoader();
const { DEFAULT_WORLD } = load('@/config/constants');
const { generateWorld } = load('@/lib/worldgen');
const { roadSurface } = load('@/lib/worldgen/road-profile');
const { buildLanes, Traffic, Pedestrians } = load('@/lib/traffic');

const world = { ...structuredClone(DEFAULT_WORLD), seed: 4242 };
const gen = generateWorld(world);
const surface = roadSurface(gen, true);
const point = () => ({ x: 0, y: 0, z: 0 });

test('lanes run on the correct side of the street and join through every junction', () => {
  for (const leftHand of [false, true]) {
    const lanes = buildLanes(gen, surface, leftHand);
    const roads = lanes.filter((l) => l.crossing < 0);
    assert.ok(roads.length > 40);
    for (const lane of roads) {
      const { pts, n } = lane.track;
      // The oncoming lane of the same street lies to the left when driving on the right.
      const dx = pts[3] - pts[0];
      const dz = pts[5] - pts[2];
      const twin = roads.find((o) => {
        const q = o.track.pts;
        const e = o.track.n * 3;
        const ax = q[e - 3] - q[e - 6];
        const az = q[e - 1] - q[e - 4];
        const opposite = (ax * dx + az * dz) / (Math.hypot(ax, az) * Math.hypot(dx, dz)) < -0.99;
        return o !== lane && opposite && Math.hypot(q[e - 3] - pts[0], q[e - 1] - pts[2]) < 4;
      });
      if (!twin) continue;
      const ox = twin.track.pts[twin.track.n * 3 - 3] - pts[0];
      const oz = twin.track.pts[twin.track.n * 3 - 1] - pts[2];
      const oncomingIsRight = dx * oz - dz * ox > 0;
      assert.equal(oncomingIsRight, leftHand);
      assert.ok(n > 1);
    }
    for (const lane of lanes)
      for (const next of lane.next) {
        const a = lane.track;
        const b = lanes[next].track;
        const gap = Math.hypot(
          a.pts[a.n * 3 - 3] - b.pts[0],
          a.pts[a.n * 3 - 2] - b.pts[1],
          a.pts[a.n * 3 - 1] - b.pts[2],
        );
        assert.ok(gap < 0.01, `lanes must meet, gap ${gap}`);
      }
  }
});

test('ten minutes of traffic: no collisions, no reversing, comfortable forces, nobody stuck', () => {
  const lanes = buildLanes(gen, surface, false);
  const traffic = new Traffic(lanes, 90);
  assert.ok(traffic.cars.length > 50, `${traffic.cars.length} cars`);
  const moved = new Map(traffic.cars.map((c) => [c, 0]));
  let hardest = 0;
  let sideways = 0;
  let pairs = 0;
  let clipped = 0;
  let sample;
  const dt = 1 / 30;
  const box = (car) => {
    const front = point();
    const rear = point();
    traffic.pointAt(car, car.length * 0.3, front);
    traffic.pointAt(car, -car.length * 0.3, rear);
    const len = Math.hypot(front.x - rear.x, front.z - rear.z) || 1;
    return {
      x: (front.x + rear.x) / 2,
      z: (front.z + rear.z) / 2,
      ux: (front.x - rear.x) / len,
      uz: (front.z - rear.z) / len,
      long: car.length / 2 - 0.15,
      wide: 0.85,
    };
  };
  /** Separating-axis test between two car bodies. */
  const overlap = (a, b) => {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    for (const [x, z] of [[a.ux, a.uz], [-a.uz, a.ux], [b.ux, b.uz], [-b.uz, b.ux]]) {
      const reach = (c) =>
        c.long * Math.abs(c.ux * x + c.uz * z) + c.wide * Math.abs(-c.uz * x + c.ux * z);
      if (Math.abs(dx * x + dz * z) > reach(a) + reach(b)) return false;
    }
    return true;
  };
  for (let frame = 0; frame < 18000; frame++) {
    const before = traffic.cars.map((c) => c.v);
    traffic.step(dt);
    traffic.cars.forEach((car, i) => {
      assert.ok(car.v >= 0 && Number.isFinite(car.s));
      if (car.presence < 1 || car.leaving) return;
      moved.set(car, moved.get(car) + car.v * dt);
      hardest = Math.max(hardest, (before[i] - car.v) / dt);
      const lane = lanes[car.lane];
      const k = lane.track.segment(car.s);
      if (lane.crossing >= 0 && k > 0) sideways = Math.max(sideways, car.v - lane.limit[k] * 1.35);
    });
    if (frame % 15) continue;
    const boxes = traffic.cars.map(box);
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = traffic.cars[i];
        const b = traffic.cars[j];
        if (a.presence < 1 || b.presence < 1) continue;
        if (Math.hypot(boxes[i].x - boxes[j].x, boxes[i].z - boxes[j].z) > 12) continue;
        pairs++;
        if (overlap(boxes[i], boxes[j])) {
          clipped++;
          sample ??= `frame ${frame}: lane ${a.lane} at ${a.s.toFixed(1)} and lane ${b.lane} at ${b.s.toFixed(1)}`;
        }
      }
  }
  assert.ok(pairs > 5000, `${pairs} close pairs checked`);
  assert.ok(clipped / pairs < 0.001, `${clipped} of ${pairs} close pairs overlap, first ${sample}`);
  assert.ok(hardest < 9, `hardest braking ${hardest.toFixed(1)} m/s²`);
  assert.ok(sideways < 0.2, `corner overspeed ${sideways.toFixed(2)} m/s`);
  const distances = [...moved.values()].sort((a, b) => a - b);
  assert.ok(distances[0] > 400, `slowest car covered ${distances[0].toFixed(0)} m in ten minutes`);
});

test('cars turn smoothly: the front and rear axle never jump between frames', () => {
  const traffic = new Traffic(buildLanes(gen, surface, true), 40);
  const last = new Map();
  for (let frame = 0; frame < 3000; frame++) {
    traffic.step(1 / 60);
    for (const car of traffic.cars) {
      const front = point();
      const rear = point();
      traffic.pointAt(car, car.length * 0.3, front);
      traffic.pointAt(car, -car.length * 0.3, rear);
      const previous = last.get(car);
      if (previous && previous.presence > 0 && car.presence > 0 && car.presence >= previous.presence) {
        assert.ok(Math.hypot(front.x - previous.front.x, front.z - previous.front.z) < 0.5);
        const turn = Math.atan2(front.x - rear.x, front.z - rear.z) - previous.heading;
        assert.ok(Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) < 0.09, 'heading jumped');
      }
      last.set(car, {
        front,
        presence: car.presence,
        heading: Math.atan2(front.x - rear.x, front.z - rear.z),
      });
    }
  }
});

test('wheels turn by exactly the way driven, and bodies dive and lean a little, then settle', () => {
  const lanes = buildLanes(gen, surface, false);
  const traffic = new Traffic(lanes, 60);
  const still = new Map();
  let [stops, dived, leaned] = [0, 0, 0];
  for (let frame = 0; frame < 5400; frame++) {
    const before = traffic.cars.map(({ rolled, s, lane, v }) => ({ rolled, s, lane, v }));
    traffic.step(1 / 30);
    traffic.cars.forEach((car, i) => {
      const was = before[i];
      if (car.lane === was.lane && !car.leaving && car.s >= was.s)
        assert.ok(Math.abs(car.rolled - was.rolled - (car.s - was.s)) < 1e-6, 'wheels slip');
      if (was.v === 0 && car.v === 0) assert.equal(car.rolled, was.rolled, 'wheels turn at a stop');
      dived = Math.max(dived, Math.abs(car.dive));
      leaned = Math.max(leaned, Math.abs(car.lean));
      still.set(car, car.v === 0 ? (still.get(car) ?? 0) + 1 : 0);
      if (still.get(car) !== 90) return;
      stops++;
      assert.ok(Math.abs(car.dive) + Math.abs(car.lean) < 0.004, 'still rocking after three seconds');
    });
  }
  assert.ok(stops > 5, `${stops} cars stopped for three seconds`);
  assert.ok(dived > 0.008 && dived < 0.09, `dived ${dived.toFixed(3)} rad`);
  assert.ok(leaned > 0.008 && leaned < 0.09, `leaned ${leaned.toFixed(3)} rad`);
});

test('people stay on the sidewalks and walk at human speed', () => {
  const people = new Pedestrians(surface, 80, { sidewalks: true, paved: true });
  assert.ok(people.walkers.length > 60);
  const p = point();
  const previous = new Map();
  for (let frame = 0; frame < 3600; frame++) {
    people.step(1 / 30);
    for (const w of people.walkers) {
      people.poseAt(w, 1 / 30, p);
      const was = previous.get(w);
      if (was) assert.ok(Math.hypot(p.x - was.x, p.z - was.z) < 0.55, 'people must not teleport');
      previous.set(w, { ...p });
      if (frame % 60) continue;
      let onPavement = false;
      surface.profiles.forEach((road) => {
        for (let k = 0; k < road.n; k += 2) {
          const d = Math.hypot(road.x[k] - p.x, road.z[k] - p.z);
          if (d < road.width / 2 - 0.4) onPavement = true;
        }
      });
      assert.equal(onPavement, false, 'nobody walks in the road');
    }
  }
});

test('feet never slide: one always stands, and it stays where it was put down', () => {
  const people = new Pedestrians(surface, 60, { sidewalks: true, paved: true });
  const p = point();
  let steps = 0;
  const stood = new Map();
  for (let frame = 0; frame < 2400; frame++) {
    people.step(1 / 60);
    for (const w of people.walkers) {
      people.poseAt(w, 1 / 60, p);
      assert.ok(w.feet.some((foot) => foot.planted), 'nobody floats');
      for (const foot of w.feet) {
        const was = stood.get(foot);
        assert.ok(Math.hypot(foot.x - p.x, foot.z - p.z) < 1.1, 'a leg is only so long');
        assert.ok(foot.y > p.y - 0.25 && foot.y < p.y + 0.35);
        if (foot.planted && was) assert.deepEqual([foot.x, foot.y, foot.z], was, 'a standing foot moved');
        if (foot.planted && !was) steps++;
        stood.set(foot, foot.planted ? [foot.x, foot.y, foot.z] : null);
      }
    }
  }
  // Forty seconds at one and a half to two steps a second.
  assert.ok(steps / people.walkers.length > 45, `${steps / people.walkers.length} steps each`);
});
