'use client';

import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { LIGHTING_PRESETS, QUALITY_LEVELS } from '@/config/constants';
import { DRY } from '@/lib/worldgen/place';
import { useUIStore } from '@/stores/ui-store';
import type { GeneratedWorld, WorldState } from '@/types/world';
import { RIPPLES_GLSL, after, bindWind, patch } from './shaders';
import { APRON_REACH } from './terrain';
import { waterRipples } from './textures';

const WATER_COLORS: Record<string, string> = {
  cyberpunk: '#0d1b2e',
  night: '#0c1a2a',
  rain: '#22333d',
  overcast: '#31424d',
};

/** Light lost per metre of water: a stream over gravel, and one that carries a town's silt. */
const CLEAR = 0.85;
const SILTY = 2;

/* ------------------------------------------------------------------ */
/* Mirror                                                              */
/* ------------------------------------------------------------------ */

const UP = new THREE.Vector3(0, 1, 0);
/** Water that takes up less of the picture than this, in steradians, only reflects the sky. */
const SMALLEST_MIRROR = 0.002;

/**
 * What still water shows: the scene drawn once more by a camera that hangs
 * upside down below the surface, as deep as the real one stands above it.
 */
class Mirror {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
  });
  private readonly camera = new THREE.PerspectiveCamera();
  private readonly plane = new THREE.Plane();
  private readonly clip = new THREE.Vector4();
  private readonly corner = new THREE.Vector4();
  private readonly size = new THREE.Vector2();
  readonly uniforms = {
    uMirror: { value: this.target.texture },
    uMirrorMatrix: { value: new THREE.Matrix4() },
    /** Height of the mirrored surface, and 1 where there is an image of it. */
    uMirrorLevel: { value: new THREE.Vector2() },
  };

  draw(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    view: THREE.PerspectiveCamera,
    level: number,
    share: number,
  ) {
    const { camera, target, plane, clip, corner, size, uniforms } = this;
    const eye = camera.position.setFromMatrixPosition(view.matrixWorld);
    uniforms.uMirrorLevel.value.set(level, 0);
    if (share <= 0 || eye.y < level + 0.05) return;
    renderer.getDrawingBufferSize(size).multiplyScalar(share).ceil();
    target.setSize(size.x, size.y);

    // The same view, reflected in the surface.
    const ahead = new THREE.Vector3(0, 0, -1).transformDirection(view.matrixWorld).reflect(UP);
    camera.up.set(0, 1, 0).transformDirection(view.matrixWorld).reflect(UP);
    eye.y = 2 * level - eye.y;
    camera.lookAt(ahead.add(eye));
    camera.updateMatrixWorld();
    camera.projectionMatrix.copy(view.projectionMatrix);
    const m = camera.projectionMatrix.elements;
    m[8] *= -1; // a view shifted sideways is shifted the other way in a mirror
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    uniforms.uMirrorMatrix.value
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(camera.projectionMatrix)
      .multiply(camera.matrixWorldInverse);

    // Tilt the near plane onto the water, or the bed would show up in the picture
    // (Lengyel, "Oblique View Frustum Depth Projection and Clipping").
    plane.set(UP, 0.06 - level).applyMatrix4(camera.matrixWorldInverse);
    clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    corner.set(
      (Math.sign(clip.x) + m[8]) / m[0],
      (Math.sign(clip.y) + m[9]) / m[5],
      -1,
      (1 + m[10]) / m[14],
    );
    clip.multiplyScalar(2 / clip.dot(corner));
    [m[2], m[6], m[10], m[14]] = [clip.x, clip.y, clip.z + 1, clip.w];

    const before = renderer.getRenderTarget();
    const { autoUpdate } = renderer.shadowMap;
    renderer.shadowMap.autoUpdate = false; // the sun has not moved since the main picture
    renderer.setRenderTarget(target);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.shadowMap.autoUpdate = autoUpdate;
    renderer.setRenderTarget(before);
    uniforms.uMirrorLevel.value.y = 1;
  }

  dispose() {
    this.target.dispose();
  }
}

/** The surface in sight. Real places have several, and the nearest one ahead gets the mirror. */
function levelAhead(gen: GeneratedWorld, camera: THREE.Camera): number {
  if (!gen.geo) return gen.waterLevel;
  const { elements: e } = camera.matrixWorld;
  const flat = Math.hypot(e[8], e[10]) || 1;
  for (const d of [0, 25, 60, 110, 180, 280, 420, 620]) {
    const [x, z] = [e[12] - (e[8] / flat) * d, e[14] - (e[10] / flat) * d];
    if (Math.max(Math.abs(x), Math.abs(z)) > gen.size / 2) continue;
    const level = gen.waterAt(x, z);
    if (level > gen.heightAt(x, z)) return level;
  }
  return gen.waterLevel;
}

/* ------------------------------------------------------------------ */
/* Surface                                                             */
/* ------------------------------------------------------------------ */

/** Rings of the surface around the map, in map sizes from its border. The last lies at the horizon. */
const RINGS = [0.04, 0.09, 0.16, 0.26, 0.42, APRON_REACH - 0.5];

export function Water({ gen, world }: { gen: GeneratedWorld; world: WorldState }) {
  const color = WATER_COLORS[world.lighting.preset] ?? '#2f5a5e';
  const share = QUALITY_LEVELS[useUIStore((s) => s.quality)].mirror;

  const { geometry, blocks } = useMemo(() => {
    const { size, res, cuts } = gen;
    const half = size / 2;
    const segments = res - 1 + RINGS.length * 2;
    const geo = new THREE.PlaneGeometry(size, size, segments, segments);
    geo.rotateX(-Math.PI / 2);
    const positions = geo.attributes.position;
    const depths = new Float32Array(positions.count);
    const open = new Uint8Array(positions.count);
    const step = size / (res - 1);
    for (let i = 0; i < positions.count; i++) {
      const col = i % (segments + 1);
      const row = Math.floor(i / (segments + 1));
      const place = (k: number) => {
        const [before, after] = [RINGS.length - 1 - k, k - (segments - RINGS.length) - 1];
        if (before >= 0) return -half - RINGS[before] * size;
        if (after >= 0) return half + RINGS[after] * size;
        return -half + (k - RINGS.length) * step;
      };
      const x = place(col);
      const z = place(row);
      const outside = Math.abs(x) > half + 1 || Math.abs(z) > half + 1;
      const level = gen.waterAt(x, z);
      const ground = outside ? gen.apronAt(x, z) : gen.heightAt(x, z);
      const depth = level - ground;
      // Dry land has no water level of its own; keep its vertices near the
      // ground so the surface next to a bank does not plunge away.
      positions.setXYZ(i, x, level === DRY ? ground - 6 : level, z);
      depths[i] = outside && !gen.geo ? 14 : Math.max(-6, depth);
      open[i] = depth > 0 && Math.max(Math.abs(x), Math.abs(z)) < half * 1.4 ? 1 : 0;
    }
    // Below a quay the surface runs on under the land, so it meets the wall and not a slope.
    cuts.forEach(({ high, low }, key) => {
      const k = key >> 1;
      const i = (Math.floor(k / res) + RINGS.length) * (segments + 1) + (k % res) + RINGS.length;
      const [along, across] = key & 1 ? [segments + 1, 1] : [1, segments + 1];
      const deep = Math.max(depths[i], depths[i + along]);
      if (high - low < 0.05 || deep <= 0) return;
      for (const at of [i, i + along])
        for (const n of [at - across, at, at + across]) depths[n] = Math.max(depths[n], deep);
    });
    geo.setAttribute('waterDepth', new THREE.BufferAttribute(depths, 1));
    // Most of a town is dry: only cells with water in them are drawn.
    const all = geo.index!.array;
    const index: number[] = [];
    // Where the surface lies open to view on the map and close around it, in blocks.
    const wet = new Map<number, { box: THREE.Box3; area: number }>();
    const [a, b, c] = [0, 1, 2].map(() => new THREE.Vector3());
    for (let i = 0; i < all.length; i += 3) {
      const corners = [all[i], all[i + 1], all[i + 2]];
      if (Math.max(...corners.map((k) => depths[k])) <= 0) continue;
      index.push(...corners);
      if (!corners.some((k) => open[k])) continue;
      const block =
        ((corners[0] % (segments + 1)) >> 4) * 1000 + ((corners[0] / (segments + 1)) >> 4);
      const found = wet.get(block) ?? { box: new THREE.Box3(), area: 0 };
      wet.set(block, found);
      [a, b, c].forEach((p, n) =>
        found.box.expandByPoint(p.fromBufferAttribute(positions, corners[n])),
      );
      found.area += Math.abs((b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z)) / 2;
    }
    geo.setIndex(index);
    return { geometry: geo, blocks: Array.from(wet.values()) };
  }, [gen]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  const { material, mirror, murk } = useMemo(() => {
    const mirror = new Mirror();
    const murk = { value: CLEAR };
    const material = patch(
      new THREE.MeshPhysicalMaterial({
        transparent: true,
        roughness: 0.07,
        metalness: 0,
        ior: 1.333,
        depthWrite: false,
      }),
      'water',
      (shader) => {
        bindWind(shader);
        shader.uniforms.uRipples = { value: waterRipples() };
        Object.assign(shader.uniforms, mirror.uniforms, { uMurk: murk });
        shader.vertexShader = after(
          shader.vertexShader,
          'common',
          'attribute float waterDepth; varying float vWaterDepth; varying vec4 vMirror; uniform mat4 uMirrorMatrix;',
        );
        shader.vertexShader = after(
          shader.vertexShader,
          'begin_vertex',
          'vWaterDepth = waterDepth; vMirror = uMirrorMatrix * modelMatrix * vec4(position, 1.0);',
        );
        const add = (chunk: string, code: string) => {
          shader.fragmentShader = after(shader.fragmentShader, chunk, code);
        };
        add(
          'common',
          `uniform sampler2D uMirror; uniform vec2 uMirrorLevel; uniform float uMurk; varying float vWaterDepth; varying vec4 vMirror;
          ${RIPPLES_GLSL}`,
        );
        add(
          'color_fragment',
          /* glsl */ `
          if (vWaterDepth < 0.015) discard;
          vec2 at = (cameraPosition + vAir).xz;
          float far = length(vAir);
          vec3 waves = atlasRipples(at);
          // Shallows and sheltered edges lie calmer than open water.
          vec2 slope = waves.xy * (0.05 + 0.07 * uWind.z) * mix(0.3, 1.0, smoothstep(0.0, 1.6, vWaterDepth));
          vec3 up = normalize(vec3(-slope.x, 1.0, -slope.y));
          // Water laps up the bank in a broken white line, two hands wide however flat the bank.
          float steep = length(vec2(dFdx(vWaterDepth), dFdy(vWaterDepth))) / max(length(fwidth(at)), 0.0001);
          float shore = vWaterDepth / max(steep, 0.02) + 0.25 * sin(uTime * 0.9 + waves.z * 3.0);
          float foam = (1.0 - smoothstep(0.1, 0.5, shore)) * smoothstep(-0.5, 0.6, waves.z) * 0.32;
          // Toward the depths the bed gives way to the water's own color.
          float clear = exp(-max(vWaterDepth, 0.0) * uMurk);
          diffuseColor.rgb *= mix(vec3(1.3, 1.2, 0.85), vec3(0.45), 1.0 - clear);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.75), foam);`,
        );
        // Waves too small to draw still scatter the reflection.
        add(
          'roughnessmap_fragment',
          'roughnessFactor = mix(roughnessFactor, 0.32, smoothstep(30.0, 700.0, far));',
        );
        add('normal_fragment_maps', 'normal = normalize((viewMatrix * vec4(up, 0.0)).xyz);');
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          /* glsl */ `
          float facing = saturate(dot(up, -normalize(vAir)));
          float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0);
          vec3 sky = reflectedLight.indirectSpecular;
          // The mirror holds one level; water higher up or further down keeps the sky's reflection.
          float level = uMirrorLevel.y * (1.0 - smoothstep(0.2, 0.6, abs(cameraPosition.y + vAir.y - uMirrorLevel.x)));
          if (level > 0.0) {
            vec2 seen = vMirror.xy / vMirror.w + slope * vec2(-0.6, 1.5) * (0.12 + 2.2 / (6.0 + far));
            sky = mix(sky, texture2D(uMirror, clamp(seen, 0.002, 0.998), 0.6).rgb * fresnel, level);
          }
          float body = max(1.0 - clear * (1.0 - fresnel) * (1.0 - foam), 0.004);
          outgoingLight = (totalDiffuse * (1.0 - clear * (1.0 - foam)) + reflectedLight.directSpecular + sky) / body;
          diffuseColor.a = body;
          #include <opaque_fragment>`,
        );
      },
    );
    return { material, mirror, murk };
  }, []);
  useEffect(
    () => () => {
      material.dispose();
      mirror.dispose();
    },
    [material, mirror],
  );
  material.color.set(color);
  murk.value = gen.geo ? SILTY : CLEAR;
  // The moon is lit far brighter than life, so its glitter is held back.
  material.specularIntensity = LIGHTING_PRESETS[world.lighting.preset].stars ? 0.3 : 1;

  // Runs just before the surface itself is drawn, so the mirror is never a frame behind.
  const mesh = useMemo(() => {
    const made = new THREE.Mesh(geometry, material);
    made.name = 'water';
    made.receiveShadow = true;
    const seen = new THREE.Matrix4();
    const frustum = new THREE.Frustum();
    const [eye, middle] = [new THREE.Vector3(), new THREE.Vector3()];
    made.onBeforeRender = (renderer, scene, camera) => {
      // The mirror costs a second look at the whole scene, so a pond far away does without.
      eye.setFromMatrixPosition(camera.matrixWorld);
      seen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(seen);
      let filled = 0; // solid angle
      for (const { box, area } of blocks)
        if (frustum.intersectsBox(box)) {
          const d = box.getCenter(middle).distanceTo(eye);
          filled += (area * Math.abs(eye.y - middle.y)) / d ** 3;
        }
      // Straight to the screen, as on the front page, it would need every shader a second time.
      if (filled < SMALLEST_MIRROR || !renderer.getRenderTarget()) {
        mirror.uniforms.uMirrorLevel.value.y = 0;
        return;
      }
      made.visible = false;
      mirror.draw(
        renderer as THREE.WebGLRenderer,
        scene as THREE.Scene,
        camera as THREE.PerspectiveCamera,
        levelAhead(gen, camera),
        share,
      );
      made.visible = true;
    };
    return made;
  }, [geometry, material, mirror, gen, share, blocks]);

  return <primitive object={mesh} />;
}
