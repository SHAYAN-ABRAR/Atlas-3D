/**
 * CSS-style cubic-bezier easing for things CSS cannot animate. The curve runs
 * from (0,0) to (1,1); the arguments are its two control points.
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const axis = (a: number, b: number, t: number) =>
    3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  return (x: number): number => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    // Time runs along x, so solve x(t) = x before reading y.
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (axis(x1, x2, mid) < x) lo = mid;
      else hi = mid;
    }
    return axis(y1, y2, (lo + hi) / 2);
  };
}

/** Quick start, long settle, no overshoot. The same curve the interface uses. */
export const settle = cubicBezier(0.22, 1, 0.36, 1);
