/**
 * Bridge span geometry: real bridges cross water in a straight line between
 * their abutments, with a level (or evenly graded) deck — they don't follow
 * the drowned road's curve or dip toward the middle of the lake.
 */

/**
 * Finds contiguous runs of samples whose ground lies under water, snaps each
 * run onto the straight chord between the dry anchor samples on either side,
 * and returns a per-sample deck height for the run: linear between the two
 * anchors' deck heights and never below `waterLevel + freeboard`. Samples
 * outside water runs get null (the deck follows terrain there).
 *
 * `samples` is modified in place; call before computing ribbon offsets.
 */
export function straightenWaterSpans(
  samples: [number, number][],
  heightAt: (x: number, z: number) => number,
  waterLevel: number | ((x: number, z: number) => number),
  freeboard: number,
): (number | null)[] {
  const n = samples.length;
  const deck: (number | null)[] = new Array(n).fill(null);
  const levelAt = typeof waterLevel === 'number' ? () => waterLevel : waterLevel;
  const wet = samples.map(([x, z]) => heightAt(x, z) < levelAt(x, z) - 0.2);
  let i = 0;
  while (i < n) {
    if (!wet[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && wet[j]) j++;
    // Clear the highest water under the span.
    let floor = -Infinity;
    for (let k = i; k < j; k++)
      floor = Math.max(floor, levelAt(samples[k][0], samples[k][1]) + freeboard);
    // Anchors: the dry sample on each side — or the polyline's own endpoint
    // when the span reaches it (a ribbon ending at a mid-water junction).
    // That endpoint is pinned by the road network, so it anchors the chord
    // just as well as a shore would.
    const a = i - 1 >= 0 ? i - 1 : i;
    const b = j < n ? j : j - 1;
    if (b > a) {
      const [ax, az] = samples[a];
      const [bx, bz] = samples[b];
      const da = Math.max(heightAt(ax, az), floor);
      const db = Math.max(heightAt(bx, bz), floor);
      // Resampled bends have uneven spacing: project using original arc length.
      const distances = [0];
      for (let k = a + 1; k <= b; k++) {
        distances.push(
          distances[k - a - 1] +
            Math.hypot(samples[k][0] - samples[k - 1][0], samples[k][1] - samples[k - 1][1]),
        );
      }
      const total = distances[distances.length - 1];
      for (let k = i; k < j; k++) {
        const t = total > 0 ? distances[k - a] / total : (k - a) / (b - a);
        samples[k][0] = ax + (bx - ax) * t;
        samples[k][1] = az + (bz - az) * t;
        deck[k] = Math.max(da + (db - da) * t, floor);
      }
    } else {
      for (let k = i; k < j; k++) deck[k] = floor;
    }
    i = j;
  }
  return deck;
}
