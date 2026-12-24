import * as THREE from 'three';

export type Vec3 = [number, number, number];
export type Rgb = readonly [number, number, number];

/** Hex color as linear RGB, ready for vertex attributes. */
export function rgb(hex: string, scale = 1): Rgb {
  const c = new THREE.Color(hex);
  return [c.r * scale, c.g * scale, c.b * scale];
}

class Floats {
  data: Float32Array;
  length = 0;
  constructor(capacity = 4096) {
    this.data = new Float32Array(capacity);
  }
  push(...values: number[]) {
    if (this.length + values.length > this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    for (const v of values) this.data[this.length++] = v;
  }
}

/**
 * Writes faces straight into vertex buffers, in the local frame of whatever is
 * being built. A district has tens of thousands of small parts; giving each
 * its own geometry object and merging them is far slower.
 *
 * `surface` carries roughness, metalness, glow and tint mask per vertex, so
 * metal, glass, rubber and paint can share one draw call. `grow` drives the
 * construction animation: ground height, full height, delay, start fraction.
 */
export class MeshBuilder {
  private position = new Floats();
  private normal = new Floats();
  private uv = new Floats();
  private color = new Floats();
  private surfaces = new Floats();
  private grows = new Floats();
  private index: number[] = [];
  private count = 0;
  private ox = 0;
  private oy = 0;
  private oz = 0;
  private c = 1;
  private s = 0;

  surface: [number, number, number, number] = [0.85, 0, 0, 0];
  grow: [number, number, number, number] = [0, 0, 0, 1];

  constructor(private options: { surface?: boolean; grow?: boolean } = {}) {}

  get empty() {
    return this.count === 0;
  }

  /** Vertices written so far. */
  get size() {
    return this.count;
  }

  /** Everything written next is placed and turned like this. */
  frame(x: number, y: number, z: number, rotation = 0): this {
    this.ox = x;
    this.oy = y;
    this.oz = z;
    this.c = Math.cos(rotation);
    this.s = Math.sin(rotation);
    return this;
  }

  /** Roughness, metalness, glow and tint mask for the faces that follow. */
  material(roughness: number, metalness = 0, glow = 0, tint = 0): this {
    this.surface = [roughness, metalness, glow, tint];
    return this;
  }

  vertex(p: Vec3, n: Vec3, u: number, v: number, color: Rgb): number {
    const { c, s } = this;
    this.position.push(
      this.ox + p[0] * c + p[2] * s,
      this.oy + p[1],
      this.oz - p[0] * s + p[2] * c,
    );
    this.normal.push(n[0] * c + n[2] * s, n[1], -n[0] * s + n[2] * c);
    this.uv.push(u, v);
    this.color.push(color[0], color[1], color[2]);
    if (this.options.surface) this.surfaces.push(...this.surface);
    if (this.options.grow) this.grows.push(...this.grow);
    return this.count++;
  }

  triangle(a: number, b: number, c: number) {
    this.index.push(a, b, c);
  }

  /** Corners run counter-clockwise seen from the front. */
  quad(
    a: Vec3,
    b: Vec3,
    c: Vec3,
    d: Vec3,
    color: Rgb,
    uv: [number, number, number, number] = [0, 0, 1, 1],
    normal?: Vec3,
  ) {
    const n = normal ?? faceNormal(a, b, d);
    const i = this.vertex(a, n, uv[0], uv[1], color);
    this.vertex(b, n, uv[2], uv[1], color);
    this.vertex(c, n, uv[2], uv[3], color);
    this.vertex(d, n, uv[0], uv[3], color);
    this.index.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  /** A quad whose winding is fixed up so it faces roughly along `toward`. */
  facing(
    a: Vec3,
    b: Vec3,
    c: Vec3,
    d: Vec3,
    toward: Vec3,
    color: Rgb,
    uv?: [number, number, number, number],
  ) {
    const n = faceNormal(a, b, d);
    if (n[0] * toward[0] + n[1] * toward[1] + n[2] * toward[2] >= 0)
      this.quad(a, b, c, d, color, uv);
    else this.quad(b, a, d, c, color, uv && [uv[2], uv[1], uv[0], uv[3]]);
  }

  /** Box centred on x and z, standing on y. `faces` leaves out hidden sides: +x -x +y -y +z -z. */
  box(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: Rgb,
    faces = '+x-x+y+z-z',
    uvScale = 1,
  ) {
    const x0 = x - w / 2;
    const x1 = x + w / 2;
    const y1 = y + h;
    const z0 = z - d / 2;
    const z1 = z + d / 2;
    const [uw, uh, ud] = [w * uvScale, h * uvScale, d * uvScale];
    if (faces.includes('+z'))
      this.quad(
        [x0, y, z1],
        [x1, y, z1],
        [x1, y1, z1],
        [x0, y1, z1],
        color,
        [0, 0, uw, uh],
        [0, 0, 1],
      );
    if (faces.includes('-z'))
      this.quad(
        [x1, y, z0],
        [x0, y, z0],
        [x0, y1, z0],
        [x1, y1, z0],
        color,
        [0, 0, uw, uh],
        [0, 0, -1],
      );
    if (faces.includes('+x'))
      this.quad(
        [x1, y, z1],
        [x1, y, z0],
        [x1, y1, z0],
        [x1, y1, z1],
        color,
        [0, 0, ud, uh],
        [1, 0, 0],
      );
    if (faces.includes('-x'))
      this.quad(
        [x0, y, z0],
        [x0, y, z1],
        [x0, y1, z1],
        [x0, y1, z0],
        color,
        [0, 0, ud, uh],
        [-1, 0, 0],
      );
    if (faces.includes('+y'))
      this.quad(
        [x0, y1, z1],
        [x1, y1, z1],
        [x1, y1, z0],
        [x0, y1, z0],
        color,
        [0, 0, uw, ud],
        [0, 1, 0],
      );
    if (faces.includes('-y'))
      this.quad(
        [x0, y, z0],
        [x1, y, z0],
        [x1, y, z1],
        [x0, y, z1],
        color,
        [0, 0, uw, ud],
        [0, -1, 0],
      );
  }

  /** Upright cylinder or cone frustum. */
  cylinder(
    x: number,
    y: number,
    z: number,
    bottom: number,
    top: number,
    h: number,
    color: Rgb,
    segments = 10,
    cap = true,
  ) {
    const slope = (bottom - top) / h;
    const k = 1 / Math.hypot(1, slope);
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const [cx, cz] = [Math.cos(a), Math.sin(a)];
      const n: Vec3 = [cx * k, slope * k, cz * k];
      const v = this.vertex([x + cx * bottom, y, z + cz * bottom], n, i / segments, 0, color);
      this.vertex([x + cx * top, y + h, z + cz * top], n, i / segments, 1, color);
      if (i > 0) this.index.push(v - 2, v - 1, v, v, v - 1, v + 1);
    }
    if (cap && top > 0) this.disc(x, y + h, z, top, color, segments);
  }

  /** Flat disc facing up. */
  disc(x: number, y: number, z: number, r: number, color: Rgb, segments = 10) {
    const centre = this.vertex([x, y, z], [0, 1, 0], 0.5, 0.5, color);
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const v = this.vertex(
        [x + Math.cos(a) * r, y, z + Math.sin(a) * r],
        [0, 1, 0],
        0.5 + Math.cos(a) / 2,
        0.5 + Math.sin(a) / 2,
        color,
      );
      if (i > 0) this.index.push(centre, v, v - 1);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    const set = (name: string, source: Floats, size: number) =>
      g.setAttribute(name, new THREE.BufferAttribute(source.data.slice(0, source.length), size));
    set('position', this.position, 3);
    set('normal', this.normal, 3);
    set('uv', this.uv, 2);
    set('color', this.color, 3);
    if (this.options.surface) set('aSurface', this.surfaces, 4);
    if (this.options.grow) set('aGrow', this.grows, 4);
    g.setIndex(this.index);
    return g;
  }
}

export function faceNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const n: Vec3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const len = Math.hypot(...n) || 1;
  return [n[0] / len, n[1] / len, n[2] / len];
}
