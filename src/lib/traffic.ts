/**
 * Street life: cars that follow lanes, keep their distance, slow for bends and
 * take turns at junctions, and people who walk the sidewalks step by step. Pure
 * simulation, so it runs in tests without a renderer.
 */

import { mulberry32, type Rng } from '@/lib/rng';
import type { GeneratedWorld } from '@/types/world';
import { CURB_HEIGHT, CURB_WIDTH, SIDEWALK_WIDTH } from './worldgen/grading';
import { FREE, roomBeside, type RoadSurface } from './worldgen/road-profile';

/* ------------------------------------------------------------------ */
/* Tracks                                                              */
/* ------------------------------------------------------------------ */

/** A 3D path measured by distance. */
export class Track {
  readonly n: number;
  readonly s: Float32Array;
  readonly length: number;

  /** `pts` holds x, y, z triples. */
  constructor(readonly pts: Float32Array) {
    this.n = pts.length / 3;
    this.s = new Float32Array(this.n);
    for (let i = 1; i < this.n; i++)
      this.s[i] =
        this.s[i - 1] + Math.hypot(pts[i * 3] - pts[i * 3 - 3], pts[i * 3 + 2] - pts[i * 3 - 1]);
    this.length = this.s[this.n - 1];
  }

  /** Index of the segment containing distance `s`. */
  segment(s: number): number {
    let lo = 0;
    let hi = this.n - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.s[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  at(s: number, out: Point): void {
    const i = this.segment(s);
    const span = this.s[i + 1] - this.s[i] || 1;
    const t = Math.min(1, Math.max(0, (s - this.s[i]) / span));
    const p = this.pts;
    const a = i * 3;
    out.x = p[a] + (p[a + 3] - p[a]) * t;
    out.y = p[a + 1] + (p[a + 4] - p[a + 1]) * t;
    out.z = p[a + 2] + (p[a + 5] - p[a + 2]) * t;
  }
}

type Point = { x: number; y: number; z: number };

/** The same angle between -π and π. */
const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** Comfortable sideways acceleration, m/s². */
const LATERAL = 2.3;
const BRAKE = 2.6;
const ACCELERATE = 1.9;

export interface Lane {
  track: Track;
  /** Highest comfortable speed at each point, already easing into bends. */
  limit: Float32Array;
  /** Junction this lane crosses, or -1 on open road. */
  crossing: number;
  next: number[];
  /** Crossing lanes this one would hit. */
  conflicts: Set<number>;
  /** Crossing lanes that start at the same point, and how far they run side by side. */
  forks: Map<number, number>;
  /** Nothing leads into it: cars arrive here from outside the map. */
  entry: boolean;
}

function makeLane(points: number[], freeSpeed: number, crossing: number): Lane {
  const track = new Track(Float32Array.from(points));
  const { n, pts, s } = track;
  const limit = new Float32Array(n).fill(freeSpeed);
  for (let i = 1; i < n - 1; i++) {
    const ax = pts[i * 3] - pts[i * 3 - 3];
    const az = pts[i * 3 + 2] - pts[i * 3 - 1];
    const bx = pts[i * 3 + 3] - pts[i * 3];
    const bz = pts[i * 3 + 5] - pts[i * 3 + 2];
    const turn = Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz));
    const span = (s[i + 1] - s[i - 1]) / 2;
    if (turn > 0.01 && span > 0)
      limit[i] = Math.max(2, Math.min(freeSpeed, Math.sqrt((LATERAL * span) / turn)));
  }
  for (let i = n - 2; i >= 0; i--)
    limit[i] = Math.min(limit[i], Math.sqrt(limit[i + 1] ** 2 + 2 * BRAKE * (s[i + 1] - s[i])));
  return { track, limit, crossing, next: [], conflicts: new Set(), forks: new Map(), entry: false };
}

/** Lanes on every street wide enough for two cars, joined through the junctions. */
export function buildLanes(gen: GeneratedWorld, surface: RoadSurface, leftHand: boolean): Lane[] {
  const lanes: Lane[] = [];
  /** Lanes that arrive at / leave from each ribbon end, inner lane first. */
  const arriving = new Map<string, number[]>();
  const leaving = new Map<string, number[]>();
  const side = leftHand ? -1 : 1;

  surface.profiles.forEach((road, ribbon) => {
    if (road.foot || road.length < 6 || road.n < 2) return;
    if (road.lanes < 2 && !(road.oneway && road.width >= 3)) return;
    const freeSpeed = road.width > 12 ? 13 : road.width > 8.5 ? 11 : 8.5;
    const laneWidth = road.width / road.lanes;
    const add = (offset: number, forward: boolean) => {
      const points: number[] = [];
      for (let k = 0; k < road.n; k++) {
        const i = forward ? k : road.n - 1 - k;
        points.push(road.x[i] + road.nx[i] * offset, road.y[i], road.z[i] + road.nz[i] * offset);
      }
      const id = lanes.push(makeLane(points, freeSpeed, -1)) - 1;
      const start = `${ribbon}:${forward ? 'head' : 'tail'}`;
      const end = `${ribbon}:${forward ? 'tail' : 'head'}`;
      leaving.set(start, [...(leaving.get(start) ?? []), id]);
      arriving.set(end, [...(arriving.get(end) ?? []), id]);
    };
    if (road.oneway) {
      for (let i = 0; i < road.lanes; i++) add((i - (road.lanes - 1) / 2) * laneWidth * side, true);
    } else {
      for (let i = 0; i < road.lanes / 2; i++) {
        add((i + 0.5) * laneWidth * side, true);
        add(-(i + 0.5) * laneWidth * side, false);
      }
    }
  });

  const fed = new Set<number>();
  (gen.junctions ?? []).forEach((junction, ji) => {
    const crossings: number[] = [];
    const ends = (junction.arms ?? []).map((a) => `${a.ribbon}:${a.head ? 'head' : 'tail'}`);
    ends.forEach((from, fi) => {
      const incoming = arriving.get(from) ?? [];
      incoming.forEach((laneIn, inIndex) => {
        const a = lanes[laneIn].track;
        const ax = a.pts[a.n * 3 - 3];
        const az = a.pts[a.n * 3 - 1];
        const dax = ax - a.pts[a.n * 3 - 6];
        const daz = az - a.pts[a.n * 3 - 4];
        const la = Math.hypot(dax, daz) || 1;
        ends.forEach((to, ti) => {
          const outgoing = leaving.get(to) ?? [];
          if (ti === fi || outgoing.length === 0) return;
          const b0 = lanes[outgoing[0]].track.pts;
          let dbx = b0[3] - b0[0];
          let dbz = b0[5] - b0[2];
          const lb = Math.hypot(dbx, dbz) || 1;
          dbx /= lb;
          dbz /= lb;
          const dot = (dax * dbx + daz * dbz) / la;
          const turn = ((dax * dbz - daz * dbx) / la) * side; // positive turns to the near side
          if (dot < -0.9) return; // no U-turns
          // Near-side turns leave from the outer lane, far-side turns from the inner one.
          if (dot < 0.6 && incoming.length > 1) {
            if (turn > 0 && inIndex !== incoming.length - 1) return;
            if (turn <= 0 && inIndex !== 0) return;
          }
          const target =
            outgoing[
              dot < 0.6
                ? turn > 0
                  ? outgoing.length - 1
                  : 0
                : Math.min(inIndex, outgoing.length - 1)
            ];
          const b = lanes[target].track.pts;
          const reach = Math.hypot(b[0] - ax, b[2] - az) * 0.38;
          const points: number[] = [];
          for (let k = 0; k <= 12; k++) {
            const t = k / 12;
            const q = 1 - t;
            const w = [q * q * q, 3 * q * q * t, 3 * q * t * t, t * t * t];
            const x =
              w[0] * ax +
              w[1] * (ax + (dax / la) * reach) +
              w[2] * (b[0] - dbx * reach) +
              w[3] * b[0];
            const z =
              w[0] * az +
              w[1] * (az + (daz / la) * reach) +
              w[2] * (b[2] - dbz * reach) +
              w[3] * b[2];
            const ya = a.pts[a.n * 3 - 2];
            const y = surface.junctionAt(ji, x, z);
            // Meet both street surfaces exactly at the ends.
            points.push(x, k === 0 ? ya : k === 12 ? b[1] : y, z);
          }
          const id = lanes.push(makeLane(points, 7.5, ji)) - 1;
          lanes[id].next.push(target);
          lanes[laneIn].next.push(id);
          fed.add(target);
          crossings.push(id);
        });
      });
    });
    // Two crossing lanes conflict when they pass within a car's width.
    for (let i = 0; i < crossings.length; i++)
      for (let j = i + 1; j < crossings.length; j++) {
        const a = lanes[crossings[i]].track;
        const b = lanes[crossings[j]].track;
        if (a.pts[0] === b.pts[0] && a.pts[2] === b.pts[2]) {
          // One queue that splits: follow the car in front until the paths part.
          let k = 0;
          while (
            k < a.n - 1 &&
            Math.hypot(a.pts[k * 3] - b.pts[k * 3], a.pts[k * 3 + 2] - b.pts[k * 3 + 2]) < 2.2
          )
            k++;
          lanes[crossings[i]].forks.set(crossings[j], a.s[k]);
          lanes[crossings[j]].forks.set(crossings[i], b.s[k]);
          continue;
        }
        let near = Infinity;
        for (let p = 0; p < a.n; p++)
          for (let q = 0; q < b.n; q++)
            near = Math.min(
              near,
              Math.hypot(a.pts[p * 3] - b.pts[q * 3], a.pts[p * 3 + 2] - b.pts[q * 3 + 2]),
            );
        if (near < 2.4) {
          lanes[crossings[i]].conflicts.add(crossings[j]);
          lanes[crossings[j]].conflicts.add(crossings[i]);
        }
      }
  });
  lanes.forEach((lane, i) => {
    lane.entry = lane.crossing < 0 && !fed.has(i);
  });
  return lanes;
}

/* ------------------------------------------------------------------ */
/* Cars                                                                */
/* ------------------------------------------------------------------ */

export interface Car {
  lane: number;
  previous: number;
  /** Lane chosen after this one, -1 at the edge of the map. */
  next: number;
  /** Distance of the car's middle along its lane. */
  s: number;
  v: number;
  a: number;
  length: number;
  /** Which body to draw, 0..1. */
  look: number;
  /** 0 while arriving or leaving, 1 on the road. */
  presence: number;
  leaving: boolean;
  granted: boolean;
  /** Metres driven, which is all that turns the wheels. */
  rolled: number;
  /** Where the body points; NaN until it has stood on the road once. */
  heading: number;
  /** Front wheels against the body, positive to the left. */
  steer: number;
  braking: boolean;
  /** The body on its springs: nose down and left side up, in radians, and how fast both change. */
  dive: number;
  diveRate: number;
  lean: number;
  leanRate: number;
}

const MIN_GAP = 2;
const HEADWAY = 1.15;

/** How far a body tips per m/s² it is pulled with. */
const DIVE = 0.0075;
const LEAN = 0.009;
/** Springs that swing one and a half times a second and settle after two swings. */
const SPRING = 95;
const DAMPING = 7.5;

export class Traffic {
  readonly cars: Car[] = [];
  /** Cars on each lane, front of the queue first. */
  private queues: Car[][];
  /** Crossing lanes in use at each junction. */
  private reserved = new Map<number, Map<Car, number>>();
  private roads: number[];
  private entries: number[];

  constructor(
    readonly lanes: Lane[],
    count: number,
    private rng: Rng = mulberry32(7),
  ) {
    this.queues = lanes.map(() => []);
    this.roads = lanes.flatMap((l, i) => (l.crossing < 0 && l.track.length > 10 ? [i] : []));
    this.entries = this.roads.filter((i) => lanes[i].entry);
    // Leave room: a street holds about one car every 24 m at most.
    const space = this.roads.reduce((sum, i) => sum + lanes[i].track.length, 0);
    const total = Math.min(count, Math.floor(space / 24));
    for (let i = 0; i < total; i++) {
      const car = this.createCar();
      if (this.place(car, true)) this.cars.push(car);
    }
  }

  private createCar(): Car {
    const look = this.rng();
    return {
      lane: 0,
      previous: -1,
      next: -1,
      s: 0,
      v: 0,
      a: 0,
      length: look > 0.94 ? 10.5 : look > 0.8 ? 5.3 : 4.4,
      look,
      presence: 1,
      leaving: false,
      granted: false,
      rolled: 0,
      heading: NaN,
      steer: 0,
      braking: false,
      dive: 0,
      diveRate: 0,
      lean: 0,
      leanRate: 0,
    };
  }

  private chooseNext(lane: number): number {
    const options = this.lanes[lane].next;
    return options.length ? options[Math.floor(this.rng() * options.length)] : -1;
  }

  /** Puts a car on the network: anywhere at the start, at the map's edge later. */
  private place(car: Car, anywhere: boolean): boolean {
    const pool = !anywhere && this.entries.length ? this.entries : this.roads;
    for (let attempt = 0; attempt < 12; attempt++) {
      const lane = pool[Math.floor(this.rng() * pool.length)];
      if (lane === undefined) return false;
      const length = this.lanes[lane].track.length;
      if (length < car.length + 4) continue;
      // Keep clear of a junction's exit, where someone may be about to arrive.
      const from = this.lanes[lane].entry ? car.length / 2 : 14;
      const to = length - car.length / 2 - 1;
      if (from > to) continue;
      const s = anywhere ? from + this.rng() * (to - from) : car.length / 2 + 0.5;
      const queue = this.queues[lane];
      if (queue.some((o) => Math.abs(o.s - s) < (o.length + car.length) / 2 + 5)) continue;
      Object.assign(car, {
        lane,
        previous: -1,
        next: this.chooseNext(lane),
        s,
        v: this.limitAt(lane, s) * 0.7,
        a: 0,
        presence: anywhere ? 1 : 0,
        leaving: false,
        granted: false,
        heading: NaN,
      });
      queue.push(car);
      queue.sort((a, b) => b.s - a.s);
      return true;
    }
    return false;
  }

  private limitAt(lane: number, s: number): number {
    const { track, limit } = this.lanes[lane];
    const i = track.segment(s);
    const span = track.s[i + 1] - track.s[i] || 1;
    const t = Math.min(1, Math.max(0, (s - track.s[i]) / span));
    return limit[i] + (limit[i + 1] - limit[i]) * t;
  }

  /** A crossing is granted when nobody in the junction would be hit and the exit has room. */
  private requestCrossing(car: Car): boolean {
    if (car.granted) return true;
    const crossing = this.lanes[car.next];
    let users = this.reserved.get(crossing.crossing);
    if (!users) this.reserved.set(crossing.crossing, (users = new Map()));
    for (const lane of Array.from(users.values())) if (crossing.conflicts.has(lane)) return false;
    const exit = this.queues[crossing.next[0]];
    const last = exit[exit.length - 1];
    if (last && last.s - last.length / 2 < car.length + MIN_GAP) return false;
    users.set(car, car.next);
    car.granted = true;
    return true;
  }

  private release(car: Car, junction: number) {
    this.reserved.get(junction)?.delete(car);
    car.granted = false;
  }

  step(dt: number): void {
    if (dt <= 0) return; // the first frame has no length, and accelerations divide by it
    for (const car of this.cars) {
      const lane = this.lanes[car.lane];
      const queue = this.queues[car.lane];
      const ahead = queue[queue.indexOf(car) - 1];
      const remaining = lane.track.length - car.s;
      let target = this.limitAt(car.lane, car.s);
      let gap = Infinity;
      let leaderSpeed = 0;

      const follow = (space: number, speed: number) => {
        if (space < gap) {
          gap = space;
          leaderSpeed = speed;
        }
      };
      // Someone from the same queue who is still beside this path counts as the car ahead.
      const forked = (crossing: number, from: number) => {
        this.lanes[crossing].forks.forEach((until, sibling) => {
          for (const other of this.queues[sibling]) {
            const rear = other.s - other.length / 2;
            if (rear < until && other.s > from)
              follow(other.s - from - (other.length + car.length) / 2, other.v);
          }
        });
      };
      if (lane.crossing >= 0) forked(car.lane, car.s);

      if (ahead) {
        follow(ahead.s - car.s - (ahead.length + car.length) / 2, ahead.v);
      } else if (car.next >= 0) {
        const nextLane = this.lanes[car.next];
        // Ease down to the speed the next lane starts with.
        target = Math.min(target, Math.sqrt(nextLane.limit[0] ** 2 + 2 * BRAKE * remaining));
        const stopping = (car.v * car.v) / (2 * BRAKE) + car.length + 6;
        if (nextLane.crossing >= 0 && remaining < stopping && !this.requestCrossing(car)) {
          follow(remaining - car.length / 2 - 0.4, 0); // wait at the stop line
        } else {
          const nextQueue = this.queues[car.next];
          const last = nextQueue[nextQueue.length - 1];
          if (last) follow(remaining + last.s - (last.length + car.length) / 2, last.v);
          if (nextLane.crossing >= 0) forked(car.next, -remaining);
        }
      }

      // Intelligent Driver Model: free-road pull minus the pressure of the gap.
      let wanted = ACCELERATE * (1 - (car.v / Math.max(0.5, target)) ** 4);
      if (gap < Infinity) {
        const desired =
          MIN_GAP +
          Math.max(
            0,
            car.v * HEADWAY + (car.v * (car.v - leaderSpeed)) / (2 * Math.sqrt(ACCELERATE * BRAKE)),
          );
        wanted -= ACCELERATE * (desired / Math.max(0.1, gap)) ** 2;
      }
      wanted = Math.max(-8, wanted);
      // Pedals move at a finite rate, so speed changes never snap.
      const jerk = (wanted < car.a ? 18 : 5) * dt;
      car.a += Math.min(jerk, Math.max(-jerk, wanted - car.a));
      const v = Math.max(0, car.v + car.a * dt);
      // Never roll through whatever is ahead, however long the frame was.
      const travel = Math.min(((car.v + v) / 2) * dt, Math.max(0, gap - 0.3));
      const before = car.v;
      car.v = travel > 0 || v < car.v ? v : 0;
      car.s += travel;
      car.rolled += travel;
      const pull = (car.v - before) / dt;

      if (car.next < 0 && remaining < car.length * 0.8) car.leaving = true;
      car.presence = car.leaving
        ? Math.max(0, car.presence - dt * 2.5)
        : Math.min(1, car.presence + dt * 1.6);

      if (car.s >= lane.track.length) this.advance(car);
      else if (car.leaving && car.presence === 0) this.recycle(car);
      this.ride(car, pull, dt);
    }
  }

  private readonly axles: Point[] = [0, 0, 0].map(() => ({ x: 0, y: 0, z: 0 }));

  /** Steers the front wheels along the path, and lets the body dive and lean on its springs. */
  private ride(car: Car, pull: number, dt: number) {
    const [front, rear, ahead] = this.axles;
    const axle = car.length * 0.3;
    this.pointAt(car, axle, front);
    this.pointAt(car, -axle, rear);
    this.pointAt(car, axle + 0.8, ahead);
    const heading = Math.atan2(front.x - rear.x, front.z - rear.z);
    const turned = Number.isNaN(car.heading) ? 0 : wrap(heading - car.heading);
    car.heading = heading;
    const steer = wrap(Math.atan2(ahead.x - front.x, ahead.z - front.z) - heading);
    car.steer += (Math.min(0.6, Math.max(-0.6, steer)) - car.steer) * Math.min(1, dt * 8);
    car.braking = car.v < 0.2 || pull < -0.7;

    const sideways = Math.min(5, Math.max(-5, (car.v * turned) / dt));
    car.diveRate += ((-DIVE * pull - car.dive) * SPRING - car.diveRate * DAMPING) * dt;
    car.dive += car.diveRate * dt;
    car.leanRate += ((LEAN * sideways - car.lean) * SPRING - car.leanRate * DAMPING) * dt;
    car.lean += car.leanRate * dt;
  }

  private advance(car: Car) {
    const lane = this.lanes[car.lane];
    if (car.next < 0) {
      this.recycle(car);
      return;
    }
    const queue = this.queues[car.lane];
    queue.splice(queue.indexOf(car), 1);
    if (lane.crossing >= 0) this.release(car, lane.crossing);
    car.s -= lane.track.length;
    car.previous = car.lane;
    car.lane = car.next;
    car.next = this.chooseNext(car.lane);
    this.queues[car.lane].push(car);
  }

  private recycle(car: Car) {
    const queue = this.queues[car.lane];
    queue.splice(queue.indexOf(car), 1);
    if (!this.place(car, false) && !this.place(car, true)) {
      // Everywhere is full: wait invisibly at the back of the same lane.
      Object.assign(car, {
        s: 0,
        v: 0,
        a: 0,
        presence: 0,
        leaving: false,
        next: this.chooseNext(car.lane),
      });
      queue.push(car);
    }
  }

  /** Point on the car's path `offset` metres ahead of its middle, across lane changes. */
  pointAt(car: Car, offset: number, out: Point): void {
    const s = car.s + offset;
    const { track } = this.lanes[car.lane];
    if (s < 0 && car.previous >= 0) {
      const back = this.lanes[car.previous].track;
      back.at(back.length + s, out);
    } else if (s > track.length && car.next >= 0) {
      this.lanes[car.next].track.at(s - track.length, out);
    } else {
      track.at(s, out);
    }
  }
}

/* ------------------------------------------------------------------ */
/* People                                                              */
/* ------------------------------------------------------------------ */

interface WalkEdge {
  track: Track;
  a: string;
  b: string;
}

/** Share of a stride a foot spends on the ground; above a half, one foot always does. */
const STANCE = 0.6;
/** From the middle of the body to the middle of a foot. */
const STANCE_WIDTH = 0.085;

/** The sole of a foot under its ankle, in the world. */
export interface Foot extends Point {
  /** Where it left the ground, or where it stands. */
  from: Point;
  planted: boolean;
  /** Toes down (rolling off) or up (striking), in radians. */
  tilt: number;
}

export interface Walker {
  edge: number;
  /** 1 walks from a to b, -1 the other way. */
  direction: 1 | -1;
  s: number;
  speed: number;
  /** Sideways offset, so people do not share one line. */
  aside: number;
  /** How far through its stride, 0..1: the left foot strikes at 0, the right one at a half. */
  phase: number;
  /** Left and right. */
  feet: [Foot, Foot];
  heading: number;
  /** Cosine of the angle still to turn before it looks where it is going. */
  facing: number;
  /** Where the body was last; NaN before its first step. */
  x: number;
  z: number;
  look: number;
}

export class Pedestrians {
  readonly walkers: Walker[] = [];
  private edges: WalkEdge[] = [];
  private nodes = new Map<string, number[]>();

  constructor(
    surface: RoadSurface,
    count: number,
    options: { sidewalks: boolean; paved: boolean },
    private rng: Rng = mulberry32(11),
  ) {
    const curb = options.paved ? CURB_HEIGHT : 0;
    const walkOf = (ribbon: number) => {
      const road = surface.profiles[ribbon];
      return options.sidewalks ? (road.walk ?? SIDEWALK_WIDTH) : 0;
    };
    const offsetOf = (ribbon: number) => {
      const walk = options.paved ? walkOf(ribbon) : 0;
      return walk > 0 ? CURB_WIDTH + walk / 2 : -0.55;
    };
    surface.profiles.forEach((road, ribbon) => {
      if (road.n < 2 || road.length < 5) return;
      if (road.foot) {
        const points: number[] = [];
        for (let i = 0; i < road.n; i++) points.push(road.x[i], road.y[i], road.z[i]);
        this.addEdge(points, `${ribbon}:head:0`, `${ribbon}:tail:0`);
        return;
      }
      const rise = offsetOf(ribbon) > 0 ? curb : 0;
      for (const side of [1, -1]) {
        const limits = side > 0 ? road.limitRight : road.limitLeft;
        const points: number[] = [];
        // Nobody walks on this side where another street takes its place, or
        // on the pavement of one whose sidewalks are mapped on their own.
        const wanted = CURB_WIDTH + walkOf(ribbon);
        const closed = (i: number) =>
          rise ? !roomBeside(road, i, side, wanted) : road.seam[side > 0 ? 0 : 1][i] < FREE;
        if (options.paved && Array.from(road.s).some((_, i) => closed(i))) continue;
        for (let i = 0; i < road.n; i++) {
          const offset = Math.min(road.width / 2 + offsetOf(ribbon), limits[i]) * side;
          points.push(
            road.x[i] + road.nx[i] * offset,
            road.y[i] + rise,
            road.z[i] + road.nz[i] * offset,
          );
        }
        this.addEdge(points, `${ribbon}:head:${side}`, `${ribbon}:tail:${side}`);
      }
    });
    for (const corner of surface.corners) {
      const a = offsetOf(corner.from.ribbon);
      const b = offsetOf(corner.to.ribbon);
      if (a > 0 !== b > 0 || (a > 0 && !Math.min(...corner.room))) continue;
      const points = corner
        .curve(Math.min(a, b))
        .flatMap(([x, z]) => [
          x,
          surface.junctionAt(corner.junction, x, z) + (a > 0 ? curb : 0),
          z,
        ]);
      const name = (end: typeof corner.from) =>
        `${end.ribbon}:${end.head ? 'head' : 'tail'}:${end.side}`;
      this.addEdge(points, name(corner.from), name(corner.to));
    }
    const usable = this.edges.flatMap((e, i) => (e.track.length > 6 ? [i] : []));
    const space = usable.reduce((sum, i) => sum + this.edges[i].track.length, 0);
    for (let i = 0; i < Math.min(count, Math.floor(space / 9)); i++) {
      const edge = usable[Math.floor(rng() * usable.length)];
      this.walkers.push({
        edge,
        direction: rng() < 0.5 ? 1 : -1,
        s: rng() * this.edges[edge].track.length,
        speed: 1.05 + rng() * 0.55,
        aside: (rng() - 0.5) * 0.9,
        phase: rng(),
        feet: [0, 1].map(() => ({
          x: 0,
          y: 0,
          z: 0,
          from: { x: 0, y: 0, z: 0 },
          planted: false,
          tilt: 0,
        })) as [Foot, Foot],
        heading: NaN,
        facing: 1,
        x: NaN,
        z: NaN,
        look: rng(),
      });
    }
  }

  private addEdge(points: number[], a: string, b: string) {
    const track = new Track(Float32Array.from(points));
    if (!(track.length > 0.3)) return;
    const id = this.edges.push({ track, a, b }) - 1;
    for (const node of [a, b]) this.nodes.set(node, [...(this.nodes.get(node) ?? []), id]);
  }

  step(dt: number): void {
    for (const w of this.walkers) {
      const edge = this.edges[w.edge];
      // Whoever turns round does so on the spot and only then walks on.
      const travel = w.speed * dt * Math.max(0, w.facing);
      w.s += travel * w.direction;
      if (w.s >= 0 && w.s <= edge.track.length) continue;
      const node = w.direction > 0 ? edge.b : edge.a;
      const options = (this.nodes.get(node) ?? []).filter((id) => id !== w.edge);
      if (options.length === 0) {
        w.direction = w.direction > 0 ? -1 : 1;
        w.s = Math.min(edge.track.length, Math.max(0, w.s));
        continue;
      }
      w.edge = options[Math.floor(this.rng() * options.length)];
      const next = this.edges[w.edge];
      w.direction = next.a === node ? 1 : -1;
      w.s = w.direction > 0 ? 0 : next.track.length;
    }
  }

  /** Position and facing, and steps with the feet. `dt` eases the turn so nobody spins on the spot. */
  poseAt(w: Walker, dt: number, out: Point): number {
    const { track } = this.edges[w.edge];
    const i = track.segment(w.s) * 3;
    const dx = (track.pts[i + 3] - track.pts[i]) * w.direction;
    const dz = (track.pts[i + 5] - track.pts[i + 2]) * w.direction;
    const target = Math.atan2(dx, dz);
    if (Number.isNaN(w.heading)) w.heading = target;
    const turn = wrap(target - w.heading) * Math.min(1, dt * 5);
    w.heading += turn;
    w.facing = Math.cos(target - w.heading);
    track.at(w.s, out);
    out.x += Math.cos(w.heading) * w.aside;
    out.z -= Math.sin(w.heading) * w.aside;
    const slope = ((track.pts[i + 4] - track.pts[i + 1]) * w.direction) / (Math.hypot(dx, dz) || 1);
    this.stepWith(w, out, slope, Math.abs(turn));
    return w.heading;
  }

  /**
   * A foot on the ground stays exactly where it was put down while the body
   * passes over it. The other swings to where the body will be half a step
   * before it next needs a leg to stand on.
   */
  private stepWith(w: Walker, body: Point, slope: number, turned: number) {
    const [sin, cos] = [Math.sin(w.heading), Math.cos(w.heading)];
    const first = Number.isNaN(w.x);
    const ahead = first ? 0 : (body.x - w.x) * sin + (body.z - w.z) * cos;
    w.x = body.x;
    w.z = body.z;
    const stride = 0.7 + 0.42 * w.speed;
    // Turning on the spot takes small steps too.
    w.phase = (w.phase + Math.max(0, ahead) / stride + turned * 0.18) % 1;
    w.feet.forEach((foot, k) => {
      const p = (w.phase + k / 2) % 1;
      const side = k ? -STANCE_WIDTH : STANCE_WIDTH; // facing +z, left is +x
      // Below the body when half the stance is over.
      const along = (STANCE / 2 - (p < STANCE ? p : p - 1)) * stride;
      const x = body.x + sin * along + cos * side;
      const y = body.y + slope * along;
      const z = body.z + cos * along - sin * side;
      if (p < STANCE) {
        if (!foot.planted) Object.assign(foot, { planted: true, from: { x, y, z } });
        Object.assign(foot, foot.from);
        // The heel strikes first and leaves first.
        foot.tilt =
          p < 0.09 ? -0.34 * (1 - p / 0.09) : 0.75 * Math.max(0, (p - 0.36) / 0.24) ** 1.6;
        return;
      }
      if (first) Object.assign(foot.from, { x, y, z });
      foot.planted = false;
      const t = (p - STANCE) / (1 - STANCE);
      const swing = t * t * (3 - 2 * t);
      foot.x = foot.from.x + (x - foot.from.x) * swing;
      foot.z = foot.from.z + (z - foot.from.z) * swing;
      foot.y =
        foot.from.y + (y - foot.from.y) * swing + 0.075 * Math.sin(Math.PI * t) * (1 - 0.4 * t);
      foot.tilt = 0.75 - 1.09 * swing;
    });
  }
}
