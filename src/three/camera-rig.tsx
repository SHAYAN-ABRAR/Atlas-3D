'use client';

import { OrbitControls } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { on, touchInput, viewportRuntime } from '@/lib/bus';
import { settle } from '@/lib/easing';
import { bridgeDecks } from '@/lib/worldgen/road-profile';
import { useUIStore } from '@/stores/ui-store';
import type { GeneratedWorld } from '@/types/world';

const EYE_HEIGHT = 1.75;
const GRAVITY = 26;
const FLY_DURATION = 55; // seconds per loop
const MIN_DISTANCE = 4;
/** Radians of turn per pixel of mouse or finger travel. */
const MOUSE_TURN = 0.0021;
const TOUCH_TURN = 0.0052;

function isTyping(e: KeyboardEvent | Event): boolean {
  const t = e.target as HTMLElement | null;
  return (
    !!t &&
    (t.tagName === 'INPUT' ||
      t.tagName === 'TEXTAREA' ||
      t.tagName === 'SELECT' ||
      t.isContentEditable)
  );
}

const prefersStill = () =>
  !window.matchMedia || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A camera move in progress, as the target and the offset from it. */
interface Glide {
  t: number;
  seconds: number;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  from: THREE.Spherical;
  to: THREE.Spherical;
}

export function CameraRig({
  gen,
  waterEnabled = true,
}: {
  gen: GeneratedWorld;
  waterEnabled?: boolean;
}) {
  const mode = useUIStore((s) => s.cameraMode);
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const orbitRef = useRef<OrbitControlsImpl>(null);
  const keys = useRef<Set<string>>(new Set());
  const inputActive = useRef(false);
  const velY = useRef(0);
  const [flying, setFlying] = useState(false);
  const flyT = useRef(0);
  const glide = useRef<Glide | null>(null);
  const decks = useMemo(() => bridgeDecks(gen, waterEnabled), [gen, waterEnabled]);
  const surfaceAt = useMemo(
    () => (x: number, z: number) => {
      const water = waterEnabled ? (gen.waterAt?.(x, z) ?? gen.waterLevel) : -Infinity;
      let y = Math.max(gen.heightAt(x, z), water);
      for (let i = 0; i < decks.length; i += 4)
        if (Math.hypot(decks[i] - x, decks[i + 1] - z) < decks[i + 3])
          y = Math.max(y, decks[i + 2]);
      return y;
    },
    [gen, waterEnabled, decks],
  );

  const maxHeight = useMemo(() => {
    let m = 0;
    for (let i = 0; i < gen.heights.length; i += 7) m = Math.max(m, gen.heights[i]);
    return m;
  }, [gen]);
  const maxDistance = Math.max(900, gen.size * 1.8);
  /** Larger worlds are crossed at the same pace as small ones. */
  const pace = Math.max(1, gen.size / 400);

  const flyCurve = useMemo(() => {
    const pts: THREE.Vector3[] = [];
    const n = 8;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const r = gen.size * (i % 2 === 0 ? 0.4 : 0.26);
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const y = surfaceAt(x, z) + 26 + (i % 3) * 14 + (maxHeight - surfaceAt(x, z)) * 0.35;
      pts.push(new THREE.Vector3(x, y, z));
    }
    return new THREE.CatmullRomCurve3(pts, true, 'catmullrom', 0.6);
  }, [gen, maxHeight, surfaceAt]);

  /** Moves the camera along an arc around its target, or at once when motion is unwelcome. */
  const moveTo = useMemo(
    () => (position: THREE.Vector3, target: THREE.Vector3, seconds: number) => {
      velY.current = 0;
      const orbit = orbitRef.current;
      if (prefersStill() || !orbit) {
        glide.current = null;
        camera.position.copy(position);
        camera.lookAt(target);
        orbit?.target.copy(target);
        orbit?.update();
        return;
      }
      const from = new THREE.Spherical().setFromVector3(camera.position.clone().sub(orbit.target));
      const to = new THREE.Spherical().setFromVector3(position.clone().sub(target));
      // Turn the short way round.
      to.theta =
        from.theta +
        ((((to.theta - from.theta + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) -
        Math.PI;
      glide.current = {
        t: 0,
        seconds,
        fromTarget: orbit.target.clone(),
        toTarget: target.clone(),
        from,
        to,
      };
    },
    [camera],
  );

  const frameWorld = useMemo(
    () => (seconds: number) => {
      const { size } = gen;
      const aspect = (camera as THREE.PerspectiveCamera).aspect ?? 1.6;
      // A tall screen sees less to either side, so it needs more distance.
      const d = size * 0.475 * Math.max(1, Math.min(2, 1.3 / aspect));
      const ground = surfaceAt(0, 0);
      moveTo(
        new THREE.Vector3(d, ground + d * 0.79, d),
        new THREE.Vector3(0, ground + size * 0.01, 0),
        seconds,
      );
    },
    [camera, gen, moveTo, surfaceAt],
  );

  // Keyboard movement follows viewport focus. Pointer lock is only for mouse look.
  useEffect(() => {
    const canvas = gl.domElement;
    const previousTabIndex = canvas.tabIndex;
    canvas.tabIndex = 0;
    const activate = () => {
      inputActive.current = true;
      canvas.focus({ preventScroll: true });
    };
    const deactivate = () => {
      inputActive.current = false;
      keys.current.clear();
    };
    const outside = (e: Event) => {
      if (e.target !== canvas) deactivate();
    };
    const down = (e: KeyboardEvent) => {
      if (
        isTyping(e) ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        (!inputActive.current && !document.pointerLockElement)
      )
        return;
      if (e.code === 'Escape') {
        deactivate();
        return;
      }
      if (
        [
          'Space',
          'KeyW',
          'KeyA',
          'KeyS',
          'KeyD',
          'ArrowUp',
          'ArrowDown',
          'ArrowLeft',
          'ArrowRight',
        ].includes(e.code)
      )
        e.preventDefault();
      keys.current.add(e.code);
    };
    const up = (e: KeyboardEvent) => keys.current.delete(e.code);
    const lockChanged = () => {
      keys.current.clear();
    };
    const takeOver = () => {
      glide.current = null;
    };
    canvas.addEventListener('pointerdown', activate);
    canvas.addEventListener('pointerdown', takeOver);
    canvas.addEventListener('wheel', takeOver, { passive: true });
    canvas.addEventListener('focus', activate);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', deactivate);
    document.addEventListener('pointerlockchange', lockChanged);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', deactivate);
      document.removeEventListener('pointerlockchange', lockChanged);
      canvas.removeEventListener('pointerdown', activate);
      canvas.removeEventListener('pointerdown', takeOver);
      canvas.removeEventListener('wheel', takeOver);
      canvas.removeEventListener('focus', activate);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      canvas.tabIndex = previousTabIndex;
    };
  }, [gl]);

  // Looking around on foot or in the air: a locked mouse, or a dragging finger.
  useEffect(() => {
    if (mode === 'orbit') return;
    const canvas = gl.domElement;
    const euler = new THREE.Euler(0, 0, 0, 'YXZ');
    const finger = { id: -1, x: 0, y: 0 };
    let mouse = true;
    const turn = (dx: number, dy: number, rate: number) => {
      euler.setFromQuaternion(camera.quaternion);
      const limit = Math.PI / 2 - 0.02;
      euler.set(Math.max(-limit, Math.min(limit, euler.x - dy * rate)), euler.y - dx * rate, 0);
      camera.quaternion.setFromEuler(euler);
    };
    const down = (e: PointerEvent) => {
      mouse = e.pointerType !== 'touch' && e.pointerType !== 'pen';
      if (!mouse && finger.id < 0)
        Object.assign(finger, { id: e.pointerId, x: e.clientX, y: e.clientY });
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== finger.id) return;
      turn(e.clientX - finger.x, e.clientY - finger.y, TOUCH_TURN);
      Object.assign(finger, { x: e.clientX, y: e.clientY });
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId === finger.id) finger.id = -1;
    };
    const look = (e: MouseEvent) => {
      if (document.pointerLockElement === canvas) turn(e.movementX, e.movementY, MOUSE_TURN);
    };
    const lock = () => {
      if (!mouse || document.pointerLockElement === canvas) return;
      // Browsers refuse a new lock for a moment after Esc. The next click gets it.
      const request = canvas.requestPointerLock?.() as Promise<void> | undefined;
      request?.catch?.(() => undefined);
    };
    canvas.addEventListener('click', lock);
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    document.addEventListener('mousemove', look);
    return () => {
      canvas.removeEventListener('click', lock);
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
      document.removeEventListener('mousemove', look);
      if (document.pointerLockElement === canvas) document.exitPointerLock?.();
    };
  }, [mode, camera, gl]);

  // Imperative camera events.
  useEffect(() => {
    const v = (p: readonly number[]) => new THREE.Vector3(p[0], p[1], p[2]);
    const offs = [
      on('camera:pose', ({ position, target }) => moveTo(v(position), v(target), 1.1)),
      on('camera:frame', () => {
        // On foot there is nothing to frame, so the overview comes with orbit mode.
        if (useUIStore.getState().cameraMode === 'orbit') frameWorld(1.1);
        else {
          pendingFrame.current = true;
          useUIStore.getState().set({ cameraMode: 'orbit' });
        }
      }),
      on('camera:zoom', (factor) => {
        const orbit = orbitRef.current;
        if (!orbit) return;
        // Repeated clicks add up instead of restarting from wherever the camera got to.
        const goal = glide.current;
        const target = goal ? goal.toTarget : orbit.target;
        const offset = goal
          ? new THREE.Vector3().setFromSpherical(goal.to)
          : camera.position.clone().sub(orbit.target);
        offset.setLength(
          THREE.MathUtils.clamp(offset.length() * factor, MIN_DISTANCE, maxDistance),
        );
        moveTo(offset.add(target), target.clone(), 0.38);
      }),
      on('camera:north', () => {
        const orbit = orbitRef.current;
        if (orbit) {
          const offset = camera.position.clone().sub(orbit.target);
          const flat = Math.hypot(offset.x, offset.z);
          moveTo(new THREE.Vector3(0, offset.y, flat).add(orbit.target), orbit.target.clone(), 0.6);
          return;
        }
        const euler = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
        camera.quaternion.setFromEuler(euler.set(euler.x, 0, 0));
      }),
      on('minimap:teleport', ({ x, z }) => {
        const ground = surfaceAt(x, z);
        velY.current = 0;
        if (useUIStore.getState().cameraMode === 'orbit' && orbitRef.current) {
          const offset = camera.position.clone().sub(orbitRef.current.target);
          const target = new THREE.Vector3(x, ground, z);
          moveTo(target.clone().add(offset), target, 0.7);
        } else {
          camera.position.set(x, ground + EYE_HEIGHT, z);
        }
      }),
      on('camera:flythrough', () => {
        flyT.current = 0;
        glide.current = null;
        setFlying(true);
        viewportRuntime.flythrough = true;
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [camera, frameWorld, maxDistance, moveTo, surfaceAt]);

  // Any deliberate input ends the cinematic.
  useEffect(() => {
    if (!flying) return;
    const stop = () => {
      setFlying(false);
      viewportRuntime.flythrough = false;
      // Orbit carries on around whatever the tour was looking at.
      const orbit = orbitRef.current;
      if (!orbit) return;
      const ahead = camera.getWorldDirection(new THREE.Vector3());
      orbit.target.copy(camera.position).addScaledVector(ahead, 90);
      orbit.update();
    };
    const key = (e: KeyboardEvent) => {
      if (!isTyping(e)) stop();
    };
    const dom = gl.domElement;
    dom.addEventListener('pointerdown', stop);
    dom.addEventListener('wheel', stop);
    window.addEventListener('keydown', key);
    return () => {
      dom.removeEventListener('pointerdown', stop);
      dom.removeEventListener('wheel', stop);
      window.removeEventListener('keydown', key);
    };
  }, [flying, gl, camera]);
  useEffect(
    () => () => {
      viewportRuntime.flythrough = false;
    },
    [],
  );

  // Ground the camera when entering walk mode; hand orbit mode a sensible target.
  const pendingFrame = useRef(false);
  const lastMode = useRef(mode);
  useEffect(() => {
    keys.current.clear();
    if (mode === 'walk') {
      const g = surfaceAt(camera.position.x, camera.position.z);
      camera.position.y = g + EYE_HEIGHT;
      velY.current = 0;
    }
    const orbit = orbitRef.current;
    if (mode === 'orbit' && lastMode.current !== 'orbit' && orbit) {
      const ahead = camera.getWorldDirection(new THREE.Vector3());
      const drop = camera.position.y - surfaceAt(camera.position.x, camera.position.z);
      const reach = THREE.MathUtils.clamp(drop / Math.max(0.08, -ahead.y), 12, 260);
      orbit.target.copy(camera.position).addScaledVector(ahead, reach);
      orbit.target.y = Math.max(surfaceAt(orbit.target.x, orbit.target.z), orbit.target.y);
      orbit.update();
      if (pendingFrame.current) frameWorld(1.1);
      pendingFrame.current = false;
    }
    lastMode.current = mode;
  }, [mode, camera, surfaceAt, frameWorld]);

  // A different place, or a world of another size, gets framed when it arrives.
  const identity = gen.geo ? `${gen.geo.lat},${gen.geo.lon},${gen.geo.sideMeters}` : 'invented';
  const framed = useRef('invented');
  useEffect(() => {
    if (framed.current === identity) return;
    framed.current = identity;
    if (useUIStore.getState().cameraMode === 'orbit') frameWorld(1.4);
  }, [identity, frameWorld]);

  const fwd = useMemo(() => new THREE.Vector3(), []);
  const right = useMemo(() => new THREE.Vector3(), []);
  const UP = useMemo(() => new THREE.Vector3(0, 1, 0), []);
  const move = useMemo(() => new THREE.Vector3(), []);
  const arc = useMemo(() => new THREE.Spherical(), []);

  useFrame((_, rawDelta) => {
    const delta = Math.min(rawDelta, 0.05);
    const steering = touchInput.x !== 0 || touchInput.y !== 0 || touchInput.lift !== 0;

    if (flying) {
      flyT.current += delta / FLY_DURATION;
      const t = flyT.current % 1;
      const pos = flyCurve.getPointAt(t);
      camera.position.lerp(pos, Math.min(1, delta * 4 + 0.02));
      const ahead = flyCurve.getPointAt((t + 0.025) % 1);
      ahead.lerp(new THREE.Vector3(0, surfaceAt(0, 0) + 18, 0), 0.35);
      camera.lookAt(ahead);
    } else if (glide.current && orbitRef.current) {
      const g = glide.current;
      g.t = Math.min(1, g.t + delta / g.seconds);
      const k = settle(g.t);
      const orbit = orbitRef.current;
      arc.set(
        THREE.MathUtils.lerp(g.from.radius, g.to.radius, k),
        THREE.MathUtils.lerp(g.from.phi, g.to.phi, k),
        THREE.MathUtils.lerp(g.from.theta, g.to.theta, k),
      );
      orbit.target.lerpVectors(g.fromTarget, g.toTarget, k);
      camera.position.setFromSpherical(arc).add(orbit.target);
      camera.lookAt(orbit.target);
      orbit.update();
      if (g.t >= 1) glide.current = null;
    } else if (inputActive.current || steering || document.pointerLockElement === gl.domElement) {
      const k = keys.current;
      camera.getWorldDirection(fwd);
      if (mode !== 'fly') {
        fwd.y = 0;
        fwd.normalize();
      }
      right.crossVectors(fwd, UP).normalize();
      const sprint = k.has('ShiftLeft') || k.has('ShiftRight');
      const speed =
        (mode === 'orbit' ? 38 * pace : mode === 'fly' ? 46 * pace : 12) * (sprint ? 2.4 : 1);
      move.set(0, 0, 0);
      if (k.has('KeyW') || k.has('ArrowUp')) move.add(fwd);
      if (k.has('KeyS') || k.has('ArrowDown')) move.sub(fwd);
      if (k.has('KeyD') || k.has('ArrowRight')) move.add(right);
      if (k.has('KeyA') || k.has('ArrowLeft')) move.sub(right);
      if (move.lengthSq() > 0) move.normalize();
      if (steering && mode !== 'orbit')
        move.addScaledVector(fwd, -touchInput.y).addScaledVector(right, touchInput.x);
      move.multiplyScalar(speed * delta);
      if (mode === 'orbit') {
        const limit = gen.size * 0.75;
        move.x =
          THREE.MathUtils.clamp(camera.position.x + move.x, -limit, limit) - camera.position.x;
        move.z =
          THREE.MathUtils.clamp(camera.position.z + move.z, -limit, limit) - camera.position.z;
      }
      camera.position.add(move);
      if (mode === 'orbit') {
        orbitRef.current?.target.add(move);
        orbitRef.current?.update();
      }

      if (mode === 'fly') {
        if (k.has('Space') || k.has('KeyE')) camera.position.y += speed * delta;
        if (k.has('KeyQ') || k.has('KeyC')) camera.position.y -= speed * delta;
        camera.position.y += touchInput.lift * speed * delta;
      }
      // Keep inside the world bounds.
      const limit = gen.size * 0.75;
      camera.position.x = THREE.MathUtils.clamp(camera.position.x, -limit, limit);
      camera.position.z = THREE.MathUtils.clamp(camera.position.z, -limit, limit);
    }

    if (mode === 'walk' && !flying) {
      const ground = surfaceAt(camera.position.x, camera.position.z) + EYE_HEIGHT;
      const grounded = camera.position.y <= ground + 0.02;
      if (grounded && (keys.current.has('Space') || touchInput.lift > 0)) velY.current = 9.5;
      velY.current -= GRAVITY * delta;
      camera.position.y += velY.current * delta;
      if (camera.position.y < ground) {
        camera.position.y = ground;
        velY.current = 0;
      }
    } else if (!glide.current) {
      // Hills never swallow the camera.
      const floor = surfaceAt(camera.position.x, camera.position.z) + 1.2;
      if (camera.position.y < floor) camera.position.y = floor;
    }

    // Publish live pose for the minimap / status bar.
    camera.getWorldDirection(fwd);
    viewportRuntime.cameraPosition = [camera.position.x, camera.position.y, camera.position.z];
    viewportRuntime.cameraHeading = Math.atan2(fwd.x, fwd.z);
    viewportRuntime.cameraPitch = Math.asin(THREE.MathUtils.clamp(fwd.y, -1, 1));
    const target = orbitRef.current?.target;
    viewportRuntime.cameraTarget = target ? [target.x, target.y, target.z] : null;
  });

  const start = useMemo(() => new THREE.Vector3(0, gen.geo ? gen.heightAt(0, 0) : 8, 0), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (mode !== 'orbit') return null;
  return (
    <OrbitControls
      ref={orbitRef}
      makeDefault
      enabled={!flying}
      enableDamping
      dampingFactor={0.08}
      zoomToCursor
      maxPolarAngle={Math.PI / 2 - 0.01}
      minDistance={MIN_DISTANCE}
      maxDistance={maxDistance}
      target={start}
    />
  );
}
