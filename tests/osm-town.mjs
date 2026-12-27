/**
 * An invented town in the exact format the Overpass API returns: shared street
 * nodes, a lake split into member ways with an island, a canal, a flyover, a
 * landmark mapped in parts, and footprints with and without heights.
 */

export const TOWN = { lat: 23.7772, lon: 90.3751, sideMeters: 900 };

export function createTown({ lat, lon } = TOWN, { coast = false } = {}) {
  let seed = 41;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const p = (lat * Math.PI) / 180;
  const perLat = 111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p);
  const perLon = 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p) + 0.118 * Math.cos(5 * p);
  /** Metres east and south of the centre to a node. */
  const node = ([x, z]) => ({
    lat: Math.round((lat - z / perLat) * 1e7) / 1e7,
    lon: Math.round((lon + x / perLon) * 1e7) / 1e7,
  });
  const elements = [];
  let id = 1;
  const way = (tags, points) => {
    // Nothing stands in the sea.
    if (coast && !tags.natural && points.some(([, z]) => z < -325)) return;
    elements.push({ type: 'way', id: id++, tags, geometry: points.map(node) });
  };

  // Streets: a slightly turned, slightly bent grid, so nothing is axis-aligned.
  const angle = 0.21;
  const at = (u, v) => {
    const bend = Math.sin(v / 170) * 14;
    const x = (u + bend) * Math.cos(angle) - v * Math.sin(angle);
    const z = (u + bend) * Math.sin(angle) + v * Math.cos(angle);
    return [x, z];
  };
  const columns = [-430, -330, -240, -140, -40, 70, 160, 260, 360, 450];
  const rows = [-440, -360, -270, -180, -90, 0, 95, 190, 280, 370, 460];
  const inPark = (u, v) => u > 70 && u < 360 && v > 95 && v < 370;
  columns.forEach((u, i) => {
    const highway = i === 4 ? 'primary' : i % 3 === 0 ? 'tertiary' : 'residential';
    // Real maps cut a street into several ways that share their end node.
    for (let k = 0; k + 1 < rows.length; k++) {
      if (inPark(u, (rows[k] + rows[k + 1]) / 2) && u !== 70 && u !== 360) continue;
      const mid = (rows[k] + rows[k + 1]) / 2;
      way(
        { highway, name: `Road ${i + 1}`, ...(i === 4 ? { lanes: '4', surface: 'asphalt' } : {}) },
        [at(u, rows[k]), at(u, mid), at(u, rows[k + 1])],
      );
    }
  });
  rows.forEach((v, i) => {
    const points = [];
    for (const u of columns) {
      if (inPark(u, v) && v !== 95 && v !== 370) {
        if (points.length > 1) way({ highway: 'residential', oneway: 'yes' }, points.slice());
        points.length = 0;
        continue;
      }
      points.push(at(u, v));
    }
    if (points.length > 1)
      way(
        { highway: i === 5 ? 'secondary' : 'residential', ...(i === 3 ? { oneway: 'yes' } : {}) },
        points,
      );
  });
  // A flyover crosses the town without touching any street.
  way({ highway: 'trunk', bridge: 'yes', layer: '1', lanes: '4', oneway: 'no' }, [
    at(-470, -228),
    at(-200, -226),
    at(100, -224),
    at(470, -222),
  ]);
  way({ highway: 'service', service: 'alley' }, [at(-140, -40), at(-90, -42), at(-40, -44)]);
  way({ highway: 'footway' }, [at(80, 110), at(150, 170), at(210, 240), at(350, 350)]);
  way({ highway: 'footway', footway: 'sidewalk' }, [at(-36, -90), at(-36, 0)]);
  way({ highway: 'service', tunnel: 'yes' }, [at(-300, 40), at(-260, 40)]);

  // Park with a lake whose shore is two ways, plus an island.
  way({ leisure: 'park' }, [at(78, 103), at(352, 103), at(352, 362), at(78, 362), at(78, 103)]);
  const shore = (r, from, to, n) =>
    Array.from({ length: n + 1 }, (_, i) => {
      const a = from + ((to - from) * i) / n;
      return at(215 + Math.cos(a) * r * 1.35, 235 + Math.sin(a) * r);
    });
  const first = shore(72, 0, Math.PI, 14);
  const second = shore(72, Math.PI, Math.PI * 2, 14);
  second[0] = first[first.length - 1];
  second[second.length - 1] = first[0];
  elements.push({
    type: 'relation',
    id: id++,
    tags: { type: 'multipolygon', natural: 'water', name: 'Lake' },
    members: [
      { type: 'way', role: 'outer', geometry: first.map(node) },
      { type: 'way', role: 'outer', geometry: second.map(node) },
      { type: 'way', role: 'inner', geometry: closed(shore(16, 0, Math.PI * 2, 10)).map(node) },
    ],
  });
  way({ waterway: 'canal', width: '12' }, [at(-480, 235), at(-280, 232), at(-90, 240), at(40, 480)]);
  if (coast) {
    // Water lies on the right of the way: this one runs west, so the sea is north.
    way({ natural: 'coastline' }, [at(700, -330), at(0, -320), at(-700, -335)]);
    way(
      { natural: 'beach' },
      closed([at(700, -340), at(0, -330), at(-700, -345), at(-700, -290), at(0, -280), at(700, -290)]),
    );
  }

  // Buildings line both sides of every block.
  const box = (u, v, w, d, turn = 0) => {
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    return closed(
      [
        [-w / 2, -d / 2],
        [w / 2, -d / 2],
        [w / 2, d / 2],
        [-w / 2, d / 2],
      ].map(([a, b]) => at(u + a * c - b * s, v + a * s + b * c)),
    );
  };
  for (let i = 0; i + 1 < columns.length; i++) {
    for (let k = 0; k + 1 < rows.length; k++) {
      const [u0, u1] = [columns[i] + 9, columns[i + 1] - 9];
      const [v0, v1] = [rows[k] + 9, rows[k + 1] - 9];
      if (inPark((u0 + u1) / 2, (v0 + v1) / 2)) continue;
      for (let u = u0; u < u1 - 10; ) {
        const w = 11 + random() * 13;
        if (u + w > u1) break;
        for (const v of [v0, v1]) {
          if (random() < 0.12) continue;
          const d = 14 + random() * 14;
          const centre = v === v0 ? v + d / 2 : v - d / 2;
          const tags = { building: random() < 0.7 ? 'residential' : 'commercial' };
          if (random() < 0.45) tags['building:levels'] = String(2 + Math.floor(random() * 9));
          if (random() < 0.05) tags.height = `${28 + Math.floor(random() * 50)} m`;
          if (random() < 0.28) {
            const a = u + w;
            const b = centre - d / 2;
            way(
              tags,
              closed([at(u, b), at(a, b), at(a, b + d), at(u + w * 0.45, b + d), at(u + w * 0.45, b + d * 0.55), at(u, b + d * 0.55)]),
            );
          } else way(tags, box(u + w / 2, centre, w, d));
        }
        u += w + 1.5 + random() * 3;
      }
    }
  }
  // A landmark drawn in parts: podium, tower, crown. Its outline must not be built.
  way({ building: 'office', name: 'Landmark', height: '96' }, box(15, 47, 44, 40));
  way({ 'building:part': 'yes', height: '14' }, box(15, 47, 44, 40));
  way({ 'building:part': 'yes', height: '80', min_height: '14' }, box(15, 47, 26, 24));
  way({ 'building:part': 'yes', height: '96', min_height: '80' }, box(15, 47, 14, 13));
  elements.push({
    type: 'relation',
    id: id++,
    tags: { type: 'multipolygon', building: 'school', 'building:levels': '4' },
    members: [
      { type: 'way', role: 'outer', geometry: box(-285, 140, 62, 56).map(node) },
      { type: 'way', role: 'inner', geometry: box(-285, 140, 34, 28).map(node) },
    ],
  });
  way({ building: 'roof' }, box(120, -45, 16, 10));

  for (let v = -430; v < 440; v += 14)
    for (const u of [-51, -29])
      elements.push({ type: 'node', id: id++, tags: { natural: 'tree' }, ...node(at(u, v)) });
  return elements;
}

function closed(points) {
  return [...points, points[0]];
}

/** A Terrarium-style elevation grid: a gentle hill in the north-east. */
export function createRelief(n = 65) {
  const values = [];
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const u = x / (n - 1);
      const v = z / (n - 1);
      values.push(8 + 22 * Math.exp(-(((u - 0.85) / 0.3) ** 2 + ((v - 0.15) / 0.3) ** 2)));
    }
  return { width: n, height: n, values, source: 'terrain-tiles' };
}
