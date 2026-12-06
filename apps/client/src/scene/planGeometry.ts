import { ExtrudeGeometry, Path, Shape, Vector2 } from 'three';
import { CELL_SIZE } from '@interna/shared';
import { roomDimensions } from './grid';
import { floorOutlines, type RoomPlan } from './roomPlan';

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
