import * as THREE from 'three';
import { SIDEWALK_WIDTH } from '@/lib/worldgen/grading';
import type { GeneratedWorld, WorldState } from '@/types/world';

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
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  const ctx = canvas.getContext('2d')!;
  const k = px / gen.size;
  const at = (v: number) => (v + gen.size / 2) * k;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, px, px);

  // Multiplying by a color touches only the channels it darkens.
  ctx.globalCompositeOperation = 'multiply';
  ctx.lineCap = ctx.lineJoin = 'round';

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

  const trace = (b: GeneratedWorld['buildings'][number], grow: number) => {
    ctx.beginPath();
    if (b.ring) {
      b.ring.forEach(([x, z], i) => (i ? ctx.lineTo(at(x), at(z)) : ctx.moveTo(at(x), at(z))));
      ctx.closePath();
      return;
    }
    const c = Math.cos(b.rotation);
    const s = Math.sin(b.rotation);
    const corners = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([sx, sz]) => [sx * (b.w / 2 + grow), sz * (b.d / 2 + grow)]);
    corners.forEach(([lx, lz], i) => {
      const x = at(b.x + c * lx + s * lz);
      const z = at(b.z - s * lx + c * lz);
      if (i) ctx.lineTo(x, z);
      else ctx.moveTo(x, z);
    });
    ctx.closePath();
  };
  // Mown ground reaches a lawn's width out from every street and wall.
  for (const [reach, tone] of [
    [26, 'rgb(255,255,150)'],
    [20, 'rgb(255,255,90)'],
    [14, 'rgb(255,255,0)'],
  ] as const) {
    ctx.strokeStyle = tone;
    for (const road of gen.roadPolylines) {
      if (road.deck || road.foot) continue;
      ctx.lineWidth = (road.width + reach) * k;
      ctx.beginPath();
      road.pts.forEach(([x, z], i) => (i ? ctx.lineTo(at(x), at(z)) : ctx.moveTo(at(x), at(z))));
      ctx.stroke();
    }
    ctx.lineWidth = reach * k;
    for (const b of buildings) {
      trace(b, 0);
      ctx.stroke();
    }
  }
  // Three widening strokes stand in for a blur, which not every browser has here.
  for (const [width, tone] of [
    [7, 'rgb(255,226,255)'],
    [4, 'rgb(255,206,255)'],
    [1.8, 'rgb(255,184,255)'],
  ] as const) {
    ctx.strokeStyle = tone;
    ctx.lineWidth = Math.max(1, width * k);
    for (const b of buildings) {
      trace(b, 0);
      ctx.stroke();
    }
  }

  ctx.fillStyle = ctx.strokeStyle = 'rgb(0,255,255)';
  for (const b of buildings) {
    trace(b, 0.4);
    ctx.fill();
  }
  for (const road of gen.roadPolylines) {
    if (road.deck) continue;
    const edge = road.foot
      ? 0.4
      : 2 * (world.roads.sidewalks ? (road.walk ?? SIDEWALK_WIDTH) + 0.5 : 0.4);
    ctx.lineWidth = (road.width + edge) * k;
    ctx.beginPath();
    road.pts.forEach(([x, z], i) => (i ? ctx.lineTo(at(x), at(z)) : ctx.moveTo(at(x), at(z))));
    ctx.stroke();
  }
  for (const j of gen.junctions) {
    ctx.beginPath();
    j.ring.forEach(([x, z], i) => (i ? ctx.lineTo(at(x), at(z)) : ctx.moveTo(at(x), at(z))));
    ctx.closePath();
    ctx.lineWidth = 2 * k;
    ctx.fill();
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false; // row 0 is north, as in the heightfield
  texture.colorSpace = THREE.NoColorSpace;
  texture.anisotropy = 4;
  return texture;
}
