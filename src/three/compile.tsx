'use client';

import { useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import * as THREE from 'three';

/**
 * Compiles all the scene's shaders side by side and off the page's own thread.
 * Left to the first picture, they would follow one another and freeze the page
 * for seconds. It goes last in a canvas that draws nothing until `onReady`.
 */
export function Compile({ film, onReady }: { film: boolean; onReady: () => void }) {
  const { gl, scene, camera } = useThree();
  useEffect(() => {
    // Drawn for the film, a material needs another shader than on the screen.
    const buffer = film ? new THREE.WebGLRenderTarget(1, 1) : null;
    gl.setRenderTarget(buffer);
    gl.compile(scene, camera);
    gl.setRenderTarget(null);
    buffer?.dispose();
    const programs = gl.info.programs as unknown as { isReady(): boolean }[];
    const timer = setInterval(() => {
      if (!programs.every((program) => program.isReady())) return;
      clearInterval(timer);
      onReady();
    }, 20);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
