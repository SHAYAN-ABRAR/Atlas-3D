import type { GeneratedWorld, WorldState } from '@/types/world';
import { streetEdge } from './worldgen/grading';

type Tone = [number, number, number];

interface MapInk {
  land: Tone;
  green: Tone;
  high: Tone;
  sand: Tone;
  water: Tone;
  road: string;
  casing: string;
  building: string;
}

/** A printed sheet and its night version. */
const INK: Record<'light' | 'dark', MapInk> = {
  light: {
    land: [233, 233, 226],
    green: [205, 217, 190],
    high: [214, 205, 188],
    sand: [238, 226, 194],
    water: [167, 197, 212],
    road: '#ffffff',
    casing: '#c4c3bb',
    building: '#a6a6a1',
  },
  dark: {
    land: [44, 49, 54],
    green: [46, 58, 49],
    high: [62, 60, 56],
    sand: [74, 69, 55],
    water: [30, 52, 66],
    road: '#747c84',
    casing: '#22262a',
    building: '#a3aab0',
  },
};

/**
 * Renders a top-down map of the generated world onto a 2D canvas.
 * Shared by the viewport minimap and project thumbnails.
 */
export function drawWorldToCanvas(
  gen: GeneratedWorld,
  world: WorldState,
  canvas: HTMLCanvasElement,
  theme: 'light' | 'dark' = 'light',
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width: W, height: H } = canvas;
  const { res, heights, size } = gen;
  const ink = INK[theme];

  // Thumbnails are wider than the world is; show its middle instead of squashing it.
  const scale = Math.max(W, H) / size;
  const toPx = (x: number) => W / 2 + x * scale;
  const toPy = (z: number) => H / 2 + z * scale;

  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i < heights.length; i += 5) {
    low = Math.min(low, heights[i]);
    high = Math.max(high, heights[i]);
  }
  const relief = Math.max(8, high - low);
  const cell = size / (res - 1);
  const sampleAt = (v: number) => Math.min(res - 1, Math.max(0, Math.round((v + size / 2) / cell)));
  const img = ctx.createImageData(W, H);
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const x = (px + 0.5 - W / 2) / scale;
      const z = (py + 0.5 - H / 2) / scale;
      const h = gen.heightAt(x, z);
      const level = world.water.enabled ? gen.waterAt(x, z) : -Infinity;
      const tone: Tone = [0, 0, 0];
      if (h < level) {
        const depth = Math.min(1, (level - h) / 9);
        for (let c = 0; c < 3; c++) tone[c] = ink.water[c] * (1 - depth * 0.16);
      } else {
        const t = Math.min(1, Math.max(0, (h - low) / relief)) ** 1.4 * (gen.geo ? 0.35 : 0.8);
        // Hillshade with the light in the north-west, as maps have it.
        const slope = (gen.heightAt(x + cell, z) - h + (gen.heightAt(x, z + cell) - h)) / cell;
        const shade = 1 + Math.max(-0.24, Math.min(0.16, slope * 0.34));
        const sandy = gen.sand?.[sampleAt(z) * res + sampleAt(x)] ?? 0;
        for (let c = 0; c < 3; c++) {
          const land = ink.land[c] + (ink.high[c] - ink.land[c]) * t;
          tone[c] = (land + (ink.sand[c] - land) * sandy) * shade;
        }
      }
      const i = (py * W + px) * 4;
      img.data[i] = tone[0];
      img.data[i + 1] = tone[1];
      img.data[i + 2] = tone[2];
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Woods, as soft overlapping dots.
  ctx.fillStyle = `rgba(${ink.green.join(',')},0.55)`;
  for (const tree of gen.trees) {
    ctx.beginPath();
    ctx.arc(toPx(tree.x), toPy(tree.z), Math.max(1, 5.5 * scale), 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.lineCap = ctx.lineJoin = 'round';
  // Sidewalks hide the ground that is cut away below them, so the map does, too.
  if (world.roads.sidewalks) {
    ctx.strokeStyle = `rgb(${ink.land.join(',')})`;
    for (const road of gen.roadPolylines) {
      if (road.foot) continue;
      ctx.lineWidth = streetEdge(road) * 2 * scale;
      ctx.beginPath();
      for (const [x, z] of road.pts) ctx.lineTo(toPx(x), toPy(z));
      ctx.stroke();
    }
  }
  // Streets: a casing first, then the road on top of it.
  for (const [color, extra] of [
    [ink.casing, 1.4],
    [ink.road, 0],
  ] as const) {
    ctx.strokeStyle = color;
    for (const road of gen.roads) {
      ctx.lineWidth = Math.max(0.7, road.width * scale) + extra;
      ctx.beginPath();
      ctx.moveTo(toPx(road.ax), toPy(road.az));
      ctx.lineTo(toPx(road.bx), toPy(road.bz));
      ctx.stroke();
    }
  }

  ctx.fillStyle = ink.building;
  for (const b of gen.buildings) {
    ctx.beginPath();
    if (b.ring) {
      b.ring.forEach(([x, z], i) =>
        i ? ctx.lineTo(toPx(x), toPy(z)) : ctx.moveTo(toPx(x), toPy(z)),
      );
    } else {
      const c = Math.cos(b.rotation);
      const s = Math.sin(b.rotation);
      [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].forEach(([sx, sz], i) => {
        const lx = (sx * b.w) / 2;
        const lz = (sz * b.d) / 2;
        const px = toPx(b.x + c * lx + s * lz);
        const py = toPy(b.z - s * lx + c * lz);
        if (i) ctx.lineTo(px, py);
        else ctx.moveTo(px, py);
      });
    }
    ctx.closePath();
    ctx.fill();
  }
}

/** Small JPEG thumbnail for the project gallery. */
export function renderThumbnail(gen: GeneratedWorld, world: WorldState, px = 320): string {
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = Math.round(px * 0.625);
  drawWorldToCanvas(gen, world, canvas);
  return canvas.toDataURL('image/jpeg', 0.8);
}
