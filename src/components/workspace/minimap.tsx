'use client';

import { useEffect, useRef } from 'react';
import { useGeneratedWorld } from '@/hooks/use-generated-world';
import { emit, viewportRuntime } from '@/lib/bus';
import { drawWorldToCanvas } from '@/lib/minimap-draw';
import { useUIStore } from '@/stores/ui-store';

const SIZE = 168;

/** The whole world from above, with the camera on it. Click to go somewhere. */
export function MiniMap() {
  const theme = useUIStore((s) => s.theme);
  const { world, gen } = useGeneratedWorld();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const px = SIZE * ratio;
    const base = document.createElement('canvas');
    base.width = base.height = px;
    drawWorldToCanvas(gen, world, base, theme);

    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    canvas.width = canvas.height = px;
    let raf = 0;
    let last = 0;
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (t - last < 66) return;
      last = t;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(base, 0, 0);
      ctx.scale(ratio, ratio);

      const [cx, , cz] = viewportRuntime.cameraPosition;
      // The camera can leave the map; its marker waits at the edge.
      const at = (v: number) =>
        Math.max(5, Math.min(SIZE - 5, ((v + gen.size / 2) / gen.size) * SIZE));
      ctx.translate(at(cx), at(cz));
      // heading = atan2(dirX, dirZ); canvas x is world x and canvas y is world z.
      ctx.rotate(Math.PI - viewportRuntime.cameraHeading);
      ctx.fillStyle = 'rgba(242,197,61,0.34)';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, 30, -Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f2c53d';
      ctx.strokeStyle = '#14181c';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(0, -6);
      ctx.lineTo(4.5, 5);
      ctx.lineTo(0, 2.6);
      ctx.lineTo(-4.5, 5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [gen, world, theme]);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label="Overview map. Click to move the camera there."
      style={{ width: SIZE, height: SIZE }}
      className="pointer-events-auto block cursor-crosshair rounded border border-line-strong bg-raised"
      onClick={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        emit('minimap:teleport', {
          x: ((e.clientX - box.left) / box.width - 0.5) * gen.size,
          z: ((e.clientY - box.top) / box.height - 0.5) * gen.size,
        });
      }}
    />
  );
}
