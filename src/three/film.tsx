'use client';

import { EffectComposer, ToneMapping } from '@react-three/postprocessing';
import { useThree } from '@react-three/fiber';
import {
  BlendFunction,
  BloomEffect,
  Effect,
  EffectAttribute,
  ShaderPass,
  ToneMappingMode,
  type EffectComposer as Composer,
} from 'postprocessing';
import { memo, useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { viewportRuntime } from '@/lib/bus';
import { air, scene, sunlight } from './shaders';

/* ------------------------------------------------------------------ */
/* Sunbeams                                                            */
/* ------------------------------------------------------------------ */

const STEPS = 20;

/**
 * Rays of sun through haze. Each view ray is walked in steps, and the sun's own
 * shadow map says which stretches of air are lit, so the beams fall between
 * buildings and crowns exactly where the light on the ground does.
 */
class Sunbeams extends Effect {
  /** Light gathered along each ray, and its depth, at half size. */
  private readonly gathered = new THREE.WebGLRenderTarget(1, 1, {
    depthBuffer: false,
    type: THREE.HalfFloatType,
    format: THREE.RGFormat,
  });
  private readonly walk = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      uAir: air,
      depthMap: { value: null },
      shadowMap: { value: null },
      shadowMatrix: { value: new THREE.Matrix4() },
      unproject: { value: new THREE.Matrix4() },
      eye: { value: new THREE.Vector3() },
      reach: { value: 1 },
      lens: { value: new THREE.Vector2() },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      #include <packing>
      varying vec2 vUv;
      uniform vec4 uAir[4];
      uniform sampler2D depthMap; uniform sampler2D shadowMap;
      uniform mat4 shadowMatrix; uniform mat4 unproject;
      uniform vec3 eye; uniform float reach; uniform vec2 lens;
      void main() {
        float depth = texture2D(depthMap, vUv).r;
        vec4 end = unproject * vec4(vec3(vUv, depth) * 2.0 - 1.0, 1.0);
        vec3 ray = end.xyz / end.w - eye;
        float far = length(ray);
        ray /= far;
        float span = min(far, reach) / ${STEPS}.0;
        // Neighbouring pixels start at different depths, and the blur afterwards averages them.
        float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        float light = 0.0;
        for (int i = 0; i < ${STEPS}; i++) {
          vec3 at = eye + ray * span * (float(i) + jitter);
          vec3 spot = (shadowMatrix * vec4(at, 1.0)).xyz;
          float lit = 1.0;
          if (all(equal(spot, clamp(spot, 0.0, 1.0))))
            lit = step(spot.z - 0.0002, unpackRGBAToDepth(texture2D(shadowMap, spot.xy)));
          light += lit * exp(-max(at.y - uAir[0].w, 0.0) * uAir[1].w);
        }
        // Haze scatters light mostly onward, so beams show best against the sun.
        float g = 0.62;
        float phase = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * dot(ray, uAir[0].xyz), 1.5);
        gl_FragColor = vec4(light * span * phase, lens.x * lens.y / (lens.y - (lens.y - lens.x) * depth), 0.0, 1.0);
      }`,
  });
  private readonly pass = new ShaderPass(this.walk);

  constructor(private readonly view: THREE.PerspectiveCamera) {
    super(
      'Sunbeams',
      /* glsl */ `
      uniform sampler2D beamMap; uniform vec2 beamTexel; uniform vec2 beamLens; uniform vec3 beamColor;
      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        outputColor = inputColor;
        if (beamColor.r <= 0.0) return;
        float here = beamLens.x * beamLens.y / (beamLens.y - (beamLens.y - beamLens.x) * depth);
        vec2 sum = vec2(0.0);
        for (int i = 0; i < 9; i++) {
          vec2 near = texture2D(beamMap, uv + vec2(float(i % 3) - 1.0, float(i / 3) - 1.0) * beamTexel).rg;
          float weight = 1.0 / (0.02 + abs(near.g - here) / here);
          sum += vec2(near.r * weight, weight);
        }
        outputColor.rgb += beamColor * sum.x / sum.y;
      }`,
      {
        attributes: EffectAttribute.DEPTH,
        blendFunction: BlendFunction.SRC,
        uniforms: new Map<string, THREE.Uniform>([
          ['beamMap', new THREE.Uniform(null)],
          ['beamTexel', new THREE.Uniform(new THREE.Vector2())],
          ['beamLens', new THREE.Uniform(new THREE.Vector2())],
          ['beamColor', new THREE.Uniform(new THREE.Color(0, 0, 0))],
        ]),
      },
    );
    this.uniforms.get('beamMap')!.value = this.gathered.texture;
  }

  override setDepthTexture(depth: THREE.Texture) {
    this.walk.uniforms.depthMap.value = depth;
  }

  override setSize(width: number, height: number) {
    this.gathered.setSize(Math.ceil(width / 2), Math.ceil(height / 2));
    this.uniforms.get('beamTexel')!.value.set(1 / this.gathered.width, 1 / this.gathered.height);
  }

  override update(renderer: THREE.WebGLRenderer) {
    const { light, reach, beams } = sunlight;
    const color: THREE.Color = this.uniforms.get('beamColor')!.value;
    const map = light?.shadow.map;
    if (!light || !map || beams <= 0) {
      color.setRGB(0, 0, 0);
      return;
    }
    color.copy(light.color).multiplyScalar(light.intensity * beams * 0.00016);
    const { near, far, matrixWorld, projectionMatrixInverse } = this.view;
    this.uniforms.get('beamLens')!.value.set(near, far);
    const { uniforms } = this.walk;
    uniforms.lens.value.set(near, far);
    uniforms.shadowMap.value = map.texture;
    uniforms.shadowMatrix.value.copy(light.shadow.matrix);
    uniforms.unproject.value.multiplyMatrices(matrixWorld, projectionMatrixInverse);
    uniforms.eye.value.setFromMatrixPosition(matrixWorld);
    uniforms.reach.value = reach;
    this.pass.render(renderer, null, this.gathered);
  }
}

/* ------------------------------------------------------------------ */
/* Glow and grain                                                      */
/* ------------------------------------------------------------------ */

const GLOW = 0.85;

/**
 * Bloom from lamps, headlights and lit windows and from nothing else, however
 * bright the sun makes it. Their materials write what share of a pixel is lamp
 * into its alpha, as one minus that share; see `lampMask`.
 */
class LampBloom extends BloomEffect {
  constructor() {
    super({
      blendFunction: BlendFunction.ADD,
      mipmapBlur: true,
      intensity: GLOW,
      radius: 0.74,
      levels: 7,
    });
    this.luminancePass.resolution.scale = 0.5;
    this.luminanceMaterial.fragmentShader = /* glsl */ `
      uniform mediump sampler2D inputBuffer;
      varying vec2 vUv;
      void main() {
        vec4 texel = texture2D(inputBuffer, vUv);
        gl_FragColor = vec4(min(texel.rgb, vec3(12.0)) * clamp(1.0 - texel.a, 0.0, 1.0), 1.0);
      }`;
  }

  override update(...args: Parameters<BloomEffect['update']>) {
    // By day no lamp is on, and there is nothing to spread.
    const lit = scene.glow.value > 0;
    this.intensity = lit ? GLOW : 0;
    if (lit) super.update(...args);
  }
}

/**
 * A shallow lens: what lies far behind or before the point in focus softens by
 * a pixel or two. The sky stays sharp, or stars would turn to discs.
 */
class Lens extends Effect {
  private readonly focus = new THREE.Vector3();

  constructor(private readonly view: THREE.PerspectiveCamera) {
    super(
      'Lens',
      /* glsl */ `
      uniform vec4 lens; // near and far plane, distance in focus, and how far from it all is soft
      float softness(float depth) {
        float away = lens.x * lens.y / (lens.y - (lens.y - lens.x) * depth);
        return depth > 0.99999 ? 0.0 : 2.0 * smoothstep(0.0, lens.w, abs(away - lens.z));
      }
      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        float own = softness(depth);
        vec4 sum = vec4(inputColor.rgb, 1.0);
        for (int i = 0; i < 14; i++) {
          float away = sqrt((float(i) + 0.5) / 14.0) * 2.0;
          float turn = float(i) * 2.39996;
          vec2 at = uv + vec2(cos(turn), sin(turn)) * away * texelSize;
          float there = readDepth(at);
          // A neighbour spreads over this pixel if it is blurred that widely, but
          // what lies behind never spreads over something sharp in front of it.
          float disc = there > depth ? min(softness(there), own) : softness(there);
          sum += vec4(texture2D(inputBuffer, at).rgb, 1.0) * smoothstep(away - 0.5, away + 0.5, disc);
        }
        outputColor = vec4(sum.rgb / sum.a, inputColor.a);
      }`,
      {
        attributes: EffectAttribute.DEPTH,
        blendFunction: BlendFunction.SRC,
        uniforms: new Map([['lens', new THREE.Uniform(new THREE.Vector4())]]),
      },
    );
  }

  override update() {
    // Focus on what the camera turns around; on foot, a little way ahead.
    const at = viewportRuntime.cameraTarget;
    const distance = at ? this.view.position.distanceTo(this.focus.set(...at)) : 16;
    this.uniforms
      .get('lens')!
      .value.set(this.view.near, this.view.far, distance, 190 + distance * 3.2);
  }
}

/** Grain one pixel wide: strongest in the shadows, none in white. It also hides banding in dark skies. */
class Grain extends Effect {
  constructor() {
    super(
      'Grain',
      /* glsl */ `
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec2 at = gl_FragCoord.xy + fract(time * 7.31) * 411.0;
        float grain = rand(at) + rand(at + 17.0) - 1.0;
        float light = dot(inputColor.rgb, vec3(0.2126, 0.7152, 0.0722));
        outputColor = vec4(inputColor.rgb * (1.0 + 0.055 * grain * (1.0 - light)), 1.0);
      }`,
      { blendFunction: BlendFunction.SRC },
    );
  }
}

/* ------------------------------------------------------------------ */

/**
 * The camera the scene is filmed with: sunbeams, glow around lamps, a gentle
 * depth of field, ACES filmic tone mapping and fine grain, merged into one pass
 * over the picture.
 */
export const Film = memo(function Film({ focus, samples }: { focus: boolean; samples: number }) {
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const { width, height } = useThree((s) => s.size);
  const dpr = useThree((s) => s.viewport.dpr);
  const composer = useRef<Composer>(null);

  const stack = useMemo(
    () => ({
      blur: focus ? new Lens(camera) : null,
      beams: new Sunbeams(camera),
      bloom: new LampBloom(),
      grain: new Grain(),
    }),
    [camera, focus],
  );
  useEffect(() => () => Object.values(stack).forEach((effect) => effect?.dispose()), [stack]);

  // The composer follows the canvas's size by itself, but not its pixel ratio.
  useEffect(() => composer.current?.setSize(width, height), [width, height, dpr]);
  useEffect(() => {
    const made = composer.current;
    // The composer turns this off for good, and plain rendering relies on it.
    gl.autoClear = false;
    return () => {
      made?.dispose();
      gl.autoClear = true;
    };
  }, [gl, samples]); // the number of samples makes it a new composer

  return (
    <EffectComposer ref={composer} multisampling={samples}>
      <>
        {stack.blur && <primitive object={stack.blur} />}
        <primitive object={stack.beams} />
        <primitive object={stack.bloom} />
        <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
        <primitive object={stack.grain} />
      </>
    </EffectComposer>
  );
});
