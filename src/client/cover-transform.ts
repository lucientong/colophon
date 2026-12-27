export type Point = { x: number; y: number };
export type Corners = [Point, Point, Point, Point];
export const frame: Corners = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

function turn(a: Point, b: Point, c: Point) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

// Inverse perspective mapping from the output rectangle to a clockwise quadrilateral.
// Approximate the physical aspect ratio with the longer edge of each opposite pair.
export function projection(points: Corners, width: number, height: number) {
  const [a, b, c, d] = points;
  if (Math.min(turn(a, b, c), turn(b, c, d), turn(c, d, a), turn(d, a, b)) < 0.01) return;
  const length = (p: Point, q: Point) => Math.hypot((q.x - p.x) * width, (q.y - p.y) * height);
  const w = Math.max(length(a, b), length(c, d));
  const h = Math.max(length(a, d), length(b, c));
  const scale = Math.min(1, 1000 / Math.max(w, h));
  if (Math.min(w, h) * scale < 48) return;

  const dx = a.x - b.x + c.x - d.x;
  const dy = a.y - b.y + c.y - d.y;
  const determinant = turn(c, b, d);
  const g = (dx * (d.y - c.y) - dy * (d.x - c.x)) / determinant;
  const k = (dy * (b.x - c.x) - dx * (b.y - c.y)) / determinant;
  const ux = b.x * (1 + g) - a.x,
    uy = b.y * (1 + g) - a.y;
  const vx = d.x * (1 + k) - a.x,
    vy = d.y * (1 + k) - a.y;
  return {
    width: Math.round(w * scale),
    height: Math.round(h * scale),
    sample(u: number, v: number) {
      const den = 1 + g * u + k * v;
      return {
        x: Math.min(width - 1, Math.max(0, ((a.x + ux * u + vx * v) / den) * (width - 1))),
        y: Math.min(height - 1, Math.max(0, ((a.y + uy * u + vy * v) / den) * (height - 1))),
      };
    },
  };
}

export function rectify(src: ImageData, points: Corners) {
  const transform = projection(points, src.width, src.height);
  if (!transform) throw Error();
  const { width, height, sample } = transform;
  const out = new ImageData(width, height);
  const stride = src.width * 4;
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const { x, y } = sample(col / (width - 1), row / (height - 1));
      const x0 = Math.floor(x),
        y0 = Math.floor(y);
      const fx = x - x0,
        fy = y - y0;
      const right = x0 < src.width - 1 ? 4 : 0;
      const down = y0 < src.height - 1 ? stride : 0;
      const index = (row * width + col) * 4;
      for (let ch = 0; ch < 4; ch++) {
        const offset = y0 * stride + x0 * 4 + ch;
        const top = (src.data[offset] ?? 0) * (1 - fx) + (src.data[offset + right] ?? 0) * fx;
        const bottom =
          (src.data[offset + down] ?? 0) * (1 - fx) + (src.data[offset + down + right] ?? 0) * fx;
        out.data[index + ch] = top * (1 - fy) + bottom * fy;
      }
    }
  }
  return out;
}
