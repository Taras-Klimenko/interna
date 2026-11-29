import { BufferGeometry, ExtrudeGeometry, Float32BufferAttribute, Path, Shape, Vector2 } from 'three';
import { CELL_SIZE } from '@interna/shared';
import { roomDimensions } from './grid';
import { floorOutlines, houseOf, type RoomPlan } from './roomPlan';

/** Контур дома, отодвинутый наружу на margin метров, — фигура для выдавливания: x — вправо, y — «от нас» (−z). */
export function planShape(plan: RoomPlan, margin: number, flip = 1) {
  const { width, depth } = roomDimensions(plan.size);
  const [outer, ...yards] = floorOutlines(plan, margin / CELL_SIZE).map((loop) =>
    loop.map((p) => new Vector2(p.x * CELL_SIZE - width / 2, -flip * (p.z * CELL_SIZE - depth / 2))),
  );
  const shape = new Shape(outer);
  shape.holes = yards.map((loop) => new Path(loop));
  return shape;
}

/** Плита по контуру дома: верхняя грань на высоте top. */
export function slabGeometry(plan: RoomPlan, margin: number, thickness: number, top: number) {
  return new ExtrudeGeometry(planShape(plan, margin), { depth: thickness, bevelEnabled: false }).rotateX(-Math.PI / 2).translate(0, top - thickness, 0);
}

interface CellRect {
  x: number;
  z: number;
  w: number;
  h: number;
}

/** Прямоугольники пола, которые вместе закрывают весь дом (могут перекрываться): над каждым — своя крыша. */
export function floorRects(plan: RoomPlan): CellRect[] {
  const { isFloor } = houseOf(plan);
  const { w, h } = plan.size;
  const covered = new Uint8Array(w * h);
  // Суммы по прямоугольникам: сколько в них пола и сколько ещё не закрыто.
  const table = (value: (x: number, z: number) => number) => {
    const sum = new Int32Array((w + 1) * (h + 1));
    for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) sum[(z + 1) * (w + 1) + x + 1] = value(x, z) + sum[z * (w + 1) + x + 1]! + sum[(z + 1) * (w + 1) + x]! - sum[z * (w + 1) + x]!;
    return (x0: number, z0: number, x1: number, z1: number) => sum[z1 * (w + 1) + x1]! - sum[z0 * (w + 1) + x1]! - sum[z1 * (w + 1) + x0]! + sum[z0 * (w + 1) + x0]!;
  };
  const floor = table((x, z) => Number(isFloor(x, z)));
  const rects: CellRect[] = [];
  for (let guard = 0; guard < 24; guard++) {
    const open = table((x, z) => Number(isFloor(x, z) && !covered[z * w + x]));
    if (open(0, 0, w, h) === 0) break;
    let best: (CellRect & { gain: number }) | null = null;
    for (let z0 = 0; z0 < h; z0++) {
      for (let x0 = 0; x0 < w; x0++) {
        if (!isFloor(x0, z0)) continue;
        for (let z1 = z0 + 1; z1 <= h; z1++) {
          for (let x1 = x0 + 1; x1 <= w; x1++) {
            const area = (x1 - x0) * (z1 - z0);
            if (floor(x0, z0, x1, z1) !== area) break;
            const gain = open(x0, z0, x1, z1);
            if (gain > 0 && (!best || gain > best.gain || (gain === best.gain && area > best.w * best.h))) best = { x: x0, z: z0, w: x1 - x0, h: z1 - z0, gain };
          }
        }
      }
    }
    if (!best) break;
    for (let z = best.z; z < best.z + best.h; z++) for (let x = best.x; x < best.x + best.w; x++) covered[z * w + x] = 1;
    rects.push({ x: best.x, z: best.z, w: best.w, h: best.h });
  }
  return rects;
}

/** Уклон крыши и её наибольшая высота. */
const ROOF_PITCH = 0.62;
const ROOF_MAX = 2.4;

/** Вальмовая (четырёхскатная) крыша над домом: по крыше на каждый прямоугольник пола; на стыках они врезаются друг в друга. */
export function roofGeometry(plan: RoomPlan, overhang: number, bottom: number) {
  const { width, depth } = roomDimensions(plan.size);
  const positions: number[] = [];
  const tri = (a: number[], b: number[], c: number[]) => positions.push(...a, ...b, ...c);
  for (const rect of floorRects(plan)) {
    const x0 = rect.x * CELL_SIZE - width / 2 - overhang;
    const x1 = (rect.x + rect.w) * CELL_SIZE - width / 2 + overhang;
    const z0 = rect.z * CELL_SIZE - depth / 2 - overhang;
    const z1 = (rect.z + rect.h) * CELL_SIZE - depth / 2 + overhang;
    const half = Math.min(x1 - x0, z1 - z0) / 2;
    const top = bottom + Math.min(ROOF_MAX, half * ROOF_PITCH);
    // Конёк — вдоль длинной стороны.
    const [p, q] =
      x1 - x0 >= z1 - z0
        ? [
            [x0 + half, top, (z0 + z1) / 2],
            [x1 - half, top, (z0 + z1) / 2],
          ]
        : [
            [(x0 + x1) / 2, top, z0 + half],
            [(x0 + x1) / 2, top, z1 - half],
          ];
    const a = [x0, bottom, z0];
    const b = [x1, bottom, z0];
    const c = [x1, bottom, z1];
    const d = [x0, bottom, z1];
    if (x1 - x0 >= z1 - z0) {
      tri(d, c, q!);
      tri(d, q!, p!);
      tri(b, a, p!);
      tri(b, p!, q!);
      tri(a, d, p!);
      tri(c, b, q!);
    } else {
      tri(a, d, q!);
      tri(a, q!, p!);
      tri(c, b, p!);
      tri(c, p!, q!);
      tri(b, a, p!);
      tri(d, c, q!);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}
