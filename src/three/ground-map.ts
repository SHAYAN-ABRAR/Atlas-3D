import * as THREE from 'three';
import type { Point } from '@/lib/polygon';
import { SIDEWALK_WIDTH, streetEdge } from '@/lib/worldgen/grading';
import { runsOf } from '@/lib/worldgen/near';
import { outlineOf } from '@/lib/worldgen/place';
import { PROMENADE } from '@/lib/worldgen/quays';
import { WALL_THICKNESS, besideStreet, roadSurface } from '@/lib/worldgen/road-profile';
import type { BuildingInstance, GeneratedWorld, WorldState } from '@/types/world';
import { soften } from './textures';

/** Shade and wild ground change slowly, so a coarse grid will do. Its margin keeps blurs from wrapping around. */
const CELLS = 512;
const MARGIN = 20;
/** Walls higher than this take no more of the sky. */
const TALLEST = 40;

/** A square canvas that shows `metres` of the world around its centre. */
function sheet(px: number, metres: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  // All of it is read back, and thousands of shapes hold up the graphics process for seconds.
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.lineCap = ctx.lineJoin = 'round';
  const k = px / metres;
  const at = (v: number) => (v + metres / 2) * k;
  /** Adds a line to the current path. */
  const line = (pts: Point[], closed = false) => {
    pts.forEach(([x, z], i) => (i ? ctx.lineTo(at(x), at(z)) : ctx.moveTo(at(x), at(z))));
    if (closed) ctx.closePath();
  };
  return { canvas, ctx, k, at, line };
}

/** Distance in cells from the nearest marked one, close enough for the edge of a lawn. */
function distances(marked: boolean[], n: number): Float32Array {
  const out = Float32Array.from(marked, (on) => (on ? 0 : 1e3));
  const D = Math.SQRT2;
  for (let i = n + 1; i < n * n; i++)
    out[i] = Math.min(
      out[i],
      out[i - 1] + 1,
      out[i - n] + 1,
      out[i - n - 1] + D,
      out[i - n + 1] + D,
    );
  for (let i = n * n - n - 2; i >= 0; i--)
    out[i] = Math.min(
      out[i],
      out[i + 1] + 1,
      out[i + n] + 1,
      out[i + n + 1] + D,
      out[i + n - 1] + D,
    );
  return out;
}

/** What walls leave of the sky in green, and how wild the ground may grow in blue. */
function surroundings(gen: GeneratedWorld, buildings: BuildingInstance[]): HTMLCanvasElement {
  const metres = (gen.size * CELLS) / (CELLS - 2 * MARGIN);
  const { canvas, ctx, k, line } = sheet(CELLS, metres);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, CELLS, CELLS);
  // Heights of houses in red, mown ground in green.
  for (const b of buildings) {
    ctx.fillStyle = `rgb(${Math.round((255 * Math.min(TALLEST, b.h)) / TALLEST)},255,0)`;
    ctx.beginPath();
    line(outlineOf(b), true);
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'lighten';
  ctx.strokeStyle = '#0f0';
  for (const road of gen.roadPolylines) {
    if (road.deck !== undefined || road.foot) continue;
    ctx.lineWidth = road.width * k;
    ctx.beginPath();
    line(road.pts);
    ctx.stroke();
  }
  const image = ctx.getImageData(0, 0, CELLS, CELLS);
  const { data } = image;
  const sky = new Float32Array(CELLS * CELLS).fill(1);
  // A wall takes light from as far away as it is high, and less the farther.
  for (const [reach, share] of [
    [3, 0.22],
    [6, 0.22],
    [12, 0.2],
  ]) {
    const near = Float32Array.from(sky, (_, i) =>
      Math.min(1, ((data[i * 4] / 255) * TALLEST) / reach),
    );
    const blocked = soften(near, CELLS, CELLS, Math.max(1, Math.round((reach * k) / 2)));
    for (let i = 0; i < sky.length; i++) sky[i] *= 1 - share * blocked[i];
  }
  const mown = distances(
    Array.from(sky, (_, i) => data[i * 4 + 1] > 127),
    CELLS,
  );
  for (let i = 0; i < sky.length; i++)
    data.set([255, 255 * sky[i], 255 * THREE.MathUtils.smoothstep(mown[i] / k, 5, 14), 255], i * 4);
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/**
 * A top-down plan of the world with three things in it. Red is open ground,
 * where grass may grow: streets and buildings are cut out. Green is ground
 * light: it darkens under tree crowns and along walls, where less sky shows.
 * Blue is wild ground: it falls to nothing near streets and houses, where
 * somebody mows.
 */
export function createGroundMap(
  gen: GeneratedWorld,
  world: WorldState,
  withBuildings = true,
): THREE.CanvasTexture {
  // Hidden buildings leave no shade and no bare patches behind.
  const buildings = withBuildings ? gen.buildings.filter((b) => !b.base) : [];
  const px = gen.geo ? 2048 : 1024;
  const { canvas, ctx, k, at, line } = sheet(px, gen.size);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, px, px);

  // Multiplying by a color touches only the channels it darkens.
  ctx.globalCompositeOperation = 'multiply';
  const inner = CELLS - 2 * MARGIN;
  ctx.drawImage(surroundings(gen, buildings), MARGIN, MARGIN, inner, inner, 0, 0, px, px);

  const crown = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  crown.addColorStop(0, 'rgb(255,104,255)');
  crown.addColorStop(0.55, 'rgb(255,150,255)');
  crown.addColorStop(1, 'rgb(255,255,255)');
  ctx.fillStyle = crown;
  for (const tree of gen.trees) {
    const r = tree.scale * (tree.kind ? 3.6 : 2.7) * k;
    if (r < 0.6) continue;
    ctx.setTransform(r, 0, 0, r, at(tree.x), at(tree.z));
    ctx.fillRect(-1, -1, 2, 2);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const strokeAll = (lines: Point[][], width: number, closed = false) => {
    ctx.lineWidth = width * k;
    ctx.beginPath();
    for (const pts of lines) line(pts, closed);
    ctx.stroke();
  };
  // The dark seam where a wall meets the ground.
  const outlines = buildings.map(outlineOf);
  for (const [width, tone] of [
    [2.2, 'rgb(255,206,255)'],
    [1, 'rgb(255,176,255)'],
  ] as const) {
    ctx.strokeStyle = tone;
    strokeAll(outlines, width, true);
  }
  /** Walls beside streets that were cut into a slope. */
  const walls = roadSurface(gen, world.water.enabled).profiles.flatMap((road) =>
    (road.walls ?? []).flatMap((ground, n) =>
      runsOf(Array.from(ground, (height) => !Number.isNaN(height))).map(([from, to]) =>
        Array.from({ length: to - from + 1 }, (_, i) =>
          besideStreet(road, from + i, streetEdge(road) + WALL_THICKNESS / 2, n ? -1 : 1),
        ),
      ),
    ),
  );
  ctx.strokeStyle = 'rgb(255,200,255)';
  strokeAll(walls, 1.8);

  ctx.fillStyle = ctx.strokeStyle = 'rgb(0,255,255)';
  strokeAll(walls, 1);
  strokeAll(outlines, 0.8, true);
  ctx.fill();
  if (world.water.enabled)
    strokeAll(
      (gen.quays ?? []).map(({ pts }) => pts.map(({ x, z }): Point => [x, z])),
      2 * (PROMENADE + 0.3),
    );
  for (const road of gen.roadPolylines) {
    if (road.deck !== undefined) continue;
    const edge = road.foot
      ? 0.4
      : 2 * (world.roads.sidewalks ? (road.walk ?? SIDEWALK_WIDTH) + 0.5 : 0.4);
    strokeAll([road.pts], road.width + edge);
  }
  strokeAll(
    gen.junctions.map((j) => j.ring),
    2,
    true,
  );
  ctx.fill();

  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false; // row 0 is north, as in the heightfield
  texture.colorSpace = THREE.NoColorSpace;
  texture.anisotropy = 4;
  return texture;
}
