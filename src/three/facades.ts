import type * as THREE from 'three';
import type { FacadeKind } from '@/types/world';
import { after, lampMask, lamplit, rimLight, scene } from './shaders';
import { BAY_WIDTH, FACADE_BAYS, FACADE_FLOORS, MARK, surfaceGrain } from './textures';

const USES = ['home', 'office', 'hall', 'shop', 'paper'] as const;

/** Behind the windows of each wall: window bays per room, its depth in metres, how many have a light on. */
const ROOMS: Record<FacadeKind, [number, number, number, (typeof USES)[number]]> = {
  curtain: [3, 8, 0.4, 'office'],
  ribbon: [3, 7, 0.42, 'office'],
  panel: [2, 6, 0.5, 'office'],
  punched: [1, 4.6, 0.4, 'home'],
  concrete: [1, 4.6, 0.44, 'home'],
  classic: [1, 5, 0.42, 'home'],
  brick: [1, 4.6, 0.4, 'home'],
  boards: [1, 4.4, 0.5, 'home'],
  halftimber: [1, 3.8, 0.6, 'home'],
  stone: [1, 3.4, 0.6, 'home'],
  screens: [2, 4, 0.62, 'paper'],
  factory: [8, 14, 0.4, 'hall'],
  warehouse: [8, 20, 0.35, 'hall'],
  shops: [2, 6, 0.85, 'shop'],
};

/**
 * A furnished room behind every window. There is no geometry back there: the
 * line of sight is followed through the glass to the walls, floor, ceiling and
 * furniture of a box, so rooms shift behind their windows as one walks past.
 */
const ROOM_GLSL = /* glsl */ `
uniform vec4 uRoom; // window bays, depth, share with a light on, use
vec4 atlasRoll(ivec2 cell, uint salt) {
  uvec4 v = uvec4(uvec2(cell), salt, 2891336453u) * 1664525u + 1013904223u;
  v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
  v ^= v >> 16u;
  v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
  return vec4(v >> 8u) / 16777215.0;
}
// Goods on shelves, side by side, each in a color of its own. From afar they blend.
vec3 atlasGoods(vec2 at, int salt, vec3 wood, float px) {
  vec2 slot = at / vec2(0.17, 0.42);
  vec4 thing = atlasRoll(ivec2(floor(slot)) + ivec2(salt, 0), 7u);
  vec2 part = fract(slot);
  bool stands = abs(part.x - 0.5) < 0.2 + 0.26 * thing.x && part.y < 0.36 + 0.5 * thing.y;
  vec3 tone = part.y < 0.08 ? wood : stands ? 0.06 + 0.8 * mix(thing.zzz, thing.yzw, 0.7) : wood * 0.3;
  return mix(tone, vec3(0.27, 0.24, 0.2), smoothstep(0.01, 0.03, px));
}
// \`cell\` counts window bays and storeys, \`look\` is the line of sight: right, up, inward.
// \`px\` is the size of a pixel in cells. Returns the room's own light, and what it does with daylight.
void atlasRoom(vec2 cell, vec3 look, float px, out vec3 lamps, out vec3 day) {
  int use = int(uRoom.w + 0.5);
  ivec2 bay = ivec2(floor(cell));
  ivec2 room = ivec2(bay.x / int(uRoom.x), bay.y);
  vec4 roll = atlasRoll(room, 1u);
  vec4 window = atlasRoll(bay, 2u);
  float level = step(roll.x, uRoom.z) * (0.4 + 0.6 * roll.y);
  // Bulbs from 2700 K in homes to 3200 K at work.
  vec3 lamp = mix(vec3(1.0, 0.386, 0.095), vec3(1.0, 0.479, 0.198),
    use == 0 ? 0.6 * roll.z : 0.5 + 0.5 * roll.z);

  if (use == 4) { // a paper screen glows evenly
    lamps = lamp * level * 0.75;
    day = vec3(0.0);
    return;
  }

  vec3 size = vec3(uRoom.x * ${BAY_WIDTH.toFixed(1)}, 2.9, uRoom.y);
  vec3 from = vec3(mod(cell.x, uRoom.x) * ${BAY_WIDTH.toFixed(1)}, min(fract(cell.y) * 3.3, 2.84), 0.0);
  look = vec3(abs(look.x) < 1e-4 ? 1e-4 : look.x, abs(look.y) < 1e-4 ? 1e-4 : look.y, max(look.z, 1e-3));
  vec3 ahead = (step(0.0, look) * size - from) / look;
  float reach = min(ahead.x, min(ahead.y, ahead.z));
  vec3 hit = from + look * reach;

  vec3 paint = use == 0
    ? mix(mix(vec3(0.72, 0.62, 0.48), vec3(0.42, 0.5, 0.5), roll.w), vec3(0.66, 0.36, 0.28), step(0.84, roll.y))
    : vec3(0.7, 0.69, 0.66);
  vec3 tone = paint * 0.85;
  float shine = 0.0;
  if (reach == ahead.y) {
    tone = look.y > 0.0 ? vec3(0.78) : mix(vec3(0.26, 0.15, 0.08), vec3(0.2), step(0.55, roll.w));
    // Ceiling lights in rows; too thin to draw from afar, where they would only sparkle.
    if (use > 0 && look.y > 0.0)
      shine = step(abs(fract(hit.x / 1.6) - 0.5), 0.07) * step(abs(fract(hit.z / 2.4) - 0.5), 0.32)
        * (1.0 - smoothstep(0.012, 0.03, px));
  } else if (reach == ahead.z) {
    tone = paint;
    vec4 hung = atlasRoll(ivec2(int(hit.x / 1.7) + room.x * 9, room.y), 3u);
    if (hung.x < 0.55 && abs(fract(hit.x / 1.7) - 0.5) < 0.12 + 0.12 * hung.y && abs(hit.y - 1.55) < 0.2 + 0.24 * hung.z)
      tone = hung.yzw * 0.6;
  }
  vec3 wood = mix(vec3(0.3, 0.2, 0.12), vec3(0.62, 0.6, 0.56), step(0.5, roll.w));
  if (use == 3 && reach != ahead.y && hit.y < 2.1)
    tone = atlasGoods(vec2(reach == ahead.x ? hit.z : hit.x, hit.y), room.x * 23, wood, px);
  // Furniture stands in two rows, like cards on a stage.
  for (int k = 0; k < 2; k++) {
    float t = uRoom.y * (k == 0 ? 0.3 : 0.7) / look.z;
    if (t > reach) break;
    vec3 at = from + look * t;
    float slot = at.x / (k == 0 ? 1.25 : 0.85);
    vec4 thing = atlasRoll(ivec2(int(floor(slot)) + room.x * 16, room.y), 5u + uint(k));
    float top = thing.x < 0.42 ? 0.0 : k == 0 ? 0.5 + 0.35 * thing.y : 0.8 + 1.15 * thing.y;
    if (use == 3 && top > 0.0) top = k == 0 ? 1.05 : 1.68;
    if (at.y < top && abs(fract(slot) - 0.5) < 0.2 + 0.28 * thing.z) {
      hit = at;
      reach = t;
      // In shops: tables with a row of things on top, and racks behind them.
      tone = use == 3
        ? k == 0 && at.y < 0.63 ? wood * 0.8 : atlasGoods(vec2(at.x, at.y + (k == 0 ? 0.21 : 0.0)), room.x * 23 + 9 + k, wood, px)
        : mix(vec3(0.07, 0.05, 0.04), vec3(0.4, 0.33, 0.27), thing.w);
      shine = 0.0;
      break;
    }
  }
  float light = use == 2 ? 0.4 : use == 3 ? 1.05 : 0.72;
  if (use == 0) {
    vec3 bulb = vec3(size.x * (0.3 + 0.4 * roll.w), 2.1, uRoom.y * 0.42);
    vec3 gap = hit - bulb;
    light = 0.12 + 1.7 / (0.9 + dot(gap, gap));
    float along = clamp(dot(bulb - from, look) / dot(look, look), 0.0, reach);
    shine = 1.0 - smoothstep(0.1, 0.2, length(from + look * along - bulb));
  }
  // Light has a hard time in corners.
  vec3 corner = smoothstep(vec3(-0.25), vec3(0.9), min(hit, size - hit));
  tone *= 0.35 + 0.65 * corner.x * corner.y * mix(1.0, corner.z, step(0.01, hit.z));
  lamps = lamp * level * (tone * light + shine * 3.2);
  day = tone * (0.03 + 0.42 * exp(-hit.z * 0.75));

  // Curtains to both sides or a blind from above, right behind the glass.
  float side = abs(fract(cell.x) - 0.5);
  float high = fract(cell.y);
  bool drapes = use == 0 && window.x < 0.5;
  bool blind = (use == 0 && window.x > 0.8) || (use == 1 && window.x < 0.35);
  if ((drapes && side > 0.05 + 0.24 * window.y) || (blind && high > 0.94 - 0.6 * window.y)) {
    float fold = drapes ? sin(cell.x * 150.0 + 2.0 * sin(cell.y * 9.0)) * (1.0 - smoothstep(0.004, 0.014, px)) : 0.0;
    vec3 cloth = mix(vec3(0.78, 0.71, 0.58), vec3(0.44, 0.4, 0.38), window.z) * (0.82 + 0.18 * fold);
    lamps = lamp * level * cloth * 0.42;
    day = cloth * 0.42;
  }
  // From afar a room is one patch of light, and further off a storey is.
  float close = 1.0 - smoothstep(0.035, 0.12, px);
  lamps = mix(lamp * level * 0.36, lamps, close);
  day = mix(vec3(0.12, 0.11, 0.1), day, close);
  lamps = mix(vec3(1.0, 0.43, 0.14) * uRoom.z * 0.26, lamps, 1.0 - smoothstep(0.4, 1.1, px));
}
`;

/**
 * Walls with windows in them. The wall keeps its own paint and any material
 * override; panes keep their coating, show the room behind and mirror the sky.
 */
export function facadeShader(
  shader: THREE.WebGLProgramParametersWithUniforms,
  kind: FacadeKind,
  finish: { value: THREE.Vector2 },
) {
  const [bays, depth, lit, use] = ROOMS[kind];
  lamplit(shader);
  shader.uniforms.uFinish = finish;
  shader.uniforms.uGrain = { value: surfaceGrain() };
  shader.uniforms.uRoom = { value: [bays, depth, lit, USES.indexOf(use)] };
  shader.uniforms.uGlow = scene.glow;
  shader.vertexShader = after(
    shader.vertexShader,
    'common',
    'attribute vec2 aEdge; varying vec2 vEdge;',
  );
  shader.vertexShader = after(shader.vertexShader, 'begin_vertex', 'vEdge = aEdge;');

  const add = (chunk: string, code: string) => {
    shader.fragmentShader = after(shader.fragmentShader, chunk, code);
  };
  add(
    'common',
    `uniform vec2 uFinish; uniform sampler2D uGrain; varying vec2 vEdge;\n${ROOM_GLSL}`,
  );
  add(
    'color_fragment',
    /* glsl */ `
    float pane = (1.0 - texture2D(roughnessMap, vRoughnessMapUv).a) * ${(1 / (1 - MARK)).toFixed(3)};
    float own = (1.0 - texture2D(normalMap, vNormalMapUv).a) * ${(1 / (1 - MARK)).toFixed(3)};
    // Wall paint stops at frames and windows. Glass has its own coating, one tint per building.
    float coat = sin(vColor.r * 61.0 + vColor.b * 37.0);
    vec3 glaze = coat > 0.0 ? mix(vec3(0.97, 1.0, 1.0), vec3(0.82, 0.98, 1.1), coat)
                            : mix(vec3(0.97, 1.0, 1.0), vec3(1.04, 0.98, 0.88), -coat);
    diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(1.0), glaze, pane) / max(vColor, vec3(0.01)), max(pane, own));
    vec2 cell = vMapUv * vec2(${FACADE_BAYS}.0, ${FACADE_FLOORS}.0);
    float px = max(fwidth(cell.x), fwidth(cell.y));
    vec4 grain = texture2D(uGrain, cell * vec2(${(BAY_WIDTH * 0.55).toFixed(2)}, 1.8));
    float matte = (1.0 - pane) * smoothstep(0.5, 0.75, texture2D(roughnessMap, vRoughnessMapUv).g);
    diffuseColor.rgb *= mix(1.0, grain.a * (0.8 + 0.4 * grain.b), matte * 0.7);`,
  );
  add(
    'metalnessmap_fragment',
    /* glsl */ `
    roughnessFactor *= 1.0 + (grain.b - 0.5) * 0.24 * matte;
    if (uFinish.x >= 0.0) {
      roughnessFactor = mix(uFinish.x, roughnessFactor, pane);
      metalnessFactor = mix(uFinish.y, metalnessFactor, pane);
    }`,
  );
  // The emissive map is painted for exported models; here the rooms take its place.
  add('common', '#undef USE_EMISSIVEMAP');
  shader.fragmentShader = shader.fragmentShader
    .replace('vec3 totalEmissiveRadiance = emissive;', 'vec3 totalEmissiveRadiance = vec3(0.0);')
    .replace(
      '#include <normal_fragment_maps>',
      /* glsl */ `
      vec3 relief = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0;
      relief.xy *= normalScale;
      relief.xy += (grain.xy * 2.0 - 1.0) * 0.3 * matte;
      // No two panes sit quite flush, which is what makes a glass front glitter.
      relief.xy += (atlasRoll(ivec2(floor(cell * vec2(2.0, 1.0))), 11u).xy - 0.5) * 0.022 * pane;
      normal = normalize(tbn * relief);
      // Real corners are worn round, and that sliver catches the light.
      float corner = min(vEdge.x, vEdge.y);
      float round_ = 1.0 - smoothstep(0.0, clamp(fwidth(corner) * 1.3, 0.05, 0.5), corner);
      normal = normalize(normal + tbn[0] * (vEdge.x < vEdge.y ? -0.8 : 0.8) * round_);
      // Where the relief turns within a pixel, so do its highlights: spread them, or they sparkle.
      roughnessFactor = min(1.0, roughnessFactor + 0.4 * length(fwidth(normal)));`,
    );
  add(
    'aomap_fragment',
    /* glsl */ `
    vec3 roomLight = vec3(0.0);
    if (pane > 0.01) {
      vec3 wall = inverseTransformDirection(normalize(vNormal), viewMatrix);
      vec3 ray = normalize(vAir);
      float facing = saturate(-dot(ray, wall));
      vec3 lamps;
      vec3 day;
      atlasRoom(cell, vec3(dot(ray, vec3(wall.z, 0.0, -wall.x)), ray.y, facing), px, lamps, day);
      // What the glass does not mirror comes through it.
      float through = pane * (0.9 - 0.86 * pow(1.0 - facing, 5.0));
      roomLight = lamps * uGlow * through;
      totalEmissiveRadiance += roomLight + day * (irradiance + iblIrradiance) * RECIPROCAL_PI * through;
    }`,
  );
  rimLight(shader, '0.2');
  lampMask(shader, 'roomLight');
}
