import { CELL_SIZE, type GridPos, type PlacedObject, type RoomConfig, type Rotation, type StairsInfo, type World } from '@interna/shared';
import { CATALOG } from '../catalog/catalog';
import { facingOf, footprintOf, isFlat } from '../editor/placement';
import { houseOf } from './roomPlan';
import { LEVEL_HEIGHT, levelView, type LevelView } from './levels';

/**
 * Лестница стоит на нижнем этаже и ведёт на следующий. Низ — спереди (куда она «смотрит»), верх — сзади.
 * Перед нижней ступенью — вход (две клетки), за верхней на этаже выше — площадка, а над самой лестницей там — проём
 * в полу. Всё это выводится из лестниц и хранится в room.stairs каждого этажа (syncStairs), а план этажа с ним считается.
 */

export interface Rect extends GridPos {
  w: number;
  h: number;
}

export const isStairs = (defId: string) => !!CATALOG[defId]?.components.some((c) => c.type === 'stairs');

/** Клетки лестницы, вход перед ней и площадка за ней (в клетках её этажа). */
export function stairsLayout(object: Pick<PlacedObject, 'defId' | 'pos' | 'rotation'>) {
  const fp = footprintOf(object.defId, object.rotation);
  const { x, z } = object.pos;
  const f = facingOf(object.rotation);
  const cells: Rect = { x, z, w: fp.w, h: fp.h };
  let entry: Rect;
  let landing: Rect;
  if (f.z === 1) [entry, landing] = [{ x, z: z + fp.h, w: fp.w, h: 1 }, { x, z: z - 1, w: fp.w, h: 1 }];
  else if (f.z === -1) [entry, landing] = [{ x, z: z - 1, w: fp.w, h: 1 }, { x, z: z + fp.h, w: fp.w, h: 1 }];
  else if (f.x === -1) [entry, landing] = [{ x: x - 1, z, w: 1, h: fp.h }, { x: x + fp.w, z, w: 1, h: fp.h }];
  else [entry, landing] = [{ x: x + fp.w, z, w: 1, h: fp.h }, { x: x - 1, z, w: 1, h: fp.h }];
  return { cells, entry, landing, front: f };
}

export const rectCells = (rect: Rect): GridPos[] =>
  Array.from({ length: rect.w * rect.h }, (_, i) => ({ x: rect.x + (i % rect.w), z: rect.z + Math.floor(i / rect.w) }));
const inRect = (rect: Rect, x: number, z: number) => x >= rect.x && z >= rect.z && x < rect.x + rect.w && z < rect.z + rect.h;
const moveRect = (rect: Rect, by: GridPos): Rect => ({ ...rect, x: rect.x + by.x, z: rect.z + by.z });

/** Сдвиг из клеток этажа lower в клетки этажа upper. */
export function between(world: World, lower: number, upper: number): GridPos {
  const a = levelView(world, lower)?.room.at ?? { x: 0, z: 0 };
  const b = levelView(world, upper)?.room.at ?? { x: 0, z: 0 };
  return { x: a.x - b.x, z: a.z - b.z };
}

/** Пересчитать room.stairs всех этажей по лестницам (вызывать после изменений вещей и планов; world может быть черновиком). */
export function syncStairs(world: World) {
  const rooms: { level: number; room: RoomConfig; objects: PlacedObject[] }[] = [
    { level: world.level ?? 0, room: world.room, objects: world.objects },
    ...(world.levels ?? []),
  ];
  const info = new Map<RoomConfig, StairsInfo>();
  const of = (room: RoomConfig) => {
    let item = info.get(room);
    if (!item) info.set(room, (item = { wells: [], entries: [], openings: [] }));
    return item;
  };
  for (const { level, room, objects } of rooms) {
    for (const object of objects) {
      if (!isStairs(object.defId)) continue;
      const layout = stairsLayout(object);
      of(room).entries.push(layout.entry);
      of(room).openings.push(layout.cells);
      const upper = rooms.find((item) => item.level === level + 1);
      if (!upper) continue;
      const by = between(world, level, level + 1);
      of(upper.room).wells.push({ ...moveRect(layout.cells, by), landing: moveRect(layout.landing, by) });
    }
  }
  for (const { room } of rooms) {
    const item = info.get(room);
    if (item) room.stairs = item;
    else delete room.stairs;
  }
}

/** Сдвинуть данные лестниц вместе с клетками этажа (перестройка с пристройкой влево или назад). */
export function shiftStairs(stairs: StairsInfo | undefined, by: GridPos): StairsInfo | undefined {
  if (!stairs || (!by.x && !by.z)) return stairs;
  return {
    wells: stairs.wells.map((well) => ({ ...moveRect(well, by), landing: moveRect(well.landing, by) })),
    entries: stairs.entries.map((rect) => moveRect(rect, by)),
    openings: stairs.openings.map((rect) => moveRect(rect, by)),
  };
}

/** Что мешает лестнице на этаже level (null — ничего). Смотрит этаж выше: пол над лестницей, площадку, вещи. */
export function stairsProblem(world: World, level: number, object: Pick<PlacedObject, 'id' | 'defId' | 'pos' | 'rotation'>): string | null {
  const upper = levelView(world, level + 1);
  if (!upper) return 'Над лестницей нет этажа — сначала достройте его';
  const by = between(world, level, level + 1);
  const layout = stairsLayout(object);
  // Пол наверху — без проёмов: проём этой же лестницы там уже может быть.
  const slab = houseOf({ size: upper.room.size, shape: upper.room.shape, layout: upper.room.layout, custom: upper.room.custom });
  const well = rectCells(moveRect(layout.cells, by));
  const landing = rectCells(moveRect(layout.landing, by));
  if (well.some((c) => !slab.isFloor(c.x, c.z))) return 'Над лестницей нужен пол на этаже выше';
  if (landing.some((c) => !slab.isFloor(c.x, c.z))) return 'За верхней ступенью нужна площадка на этаже выше';
  // Между проёмом и площадкой не должно быть стены.
  const top = layout.front;
  if (landing.some((c) => slab.wallBetween(c.x, c.z, c.x + top.x, c.z + top.z))) return 'Наверху площадку от проёма отделяет стена';
  // Другие проёмы этажа — не та же лестница.
  const others = (upper.room.stairs?.wells ?? []).filter((item) => !rectCells(item).every((c) => well.some((w) => w.x === c.x && w.z === c.z)));
  if (others.some((item) => well.some((c) => inRect(item, c.x, c.z)) || landing.some((c) => inRect(item, c.x, c.z)))) return 'Наверху тут уже проём другой лестницы';
  if (blocking(upper, well, false) || blocking(upper, landing, true)) return 'Наверху над лестницей стоят вещи — уберите их';
  return null;
}

/** Стоит ли на этих клетках этажа что-то: в проёме — что угодно, на площадке — мебель. */
function blocking(view: LevelView, cells: GridPos[], onlySolid: boolean) {
  return view.objects.some((other) => {
    const def = CATALOG[other.defId];
    if (!def || (onlySolid && (def.mount || isFlat(other.defId)))) return false;
    const fp = footprintOf(other.defId, other.rotation);
    return cells.some((c) => c.x >= other.pos.x && c.z >= other.pos.z && c.x < other.pos.x + fp.w && c.z < other.pos.z + fp.h);
  });
}

/** Первая лестница дома, которой что-то мешает. */
export function anyStairsProblem(world: World): string | null {
  for (const view of [{ level: world.level ?? 0, objects: world.objects }, ...(world.levels ?? [])]) {
    for (const object of view.objects) {
      if (!isStairs(object.defId)) continue;
      const problem = stairsProblem(world, view.level, object);
      if (problem) return problem;
    }
  }
  return null;
}

/**
 * На какой высоте пол в точке этажа (метры): на лестнице — по ступеням, иначе 0. x, z — в координатах этажа.
 * Пологий подъём вместо ступенек: камера не дёргается.
 */
export function floorHeightAt(objects: PlacedObject[], size: RoomConfig['size'], x: number, z: number) {
  const u = x / CELL_SIZE + size.w / 2;
  const v = z / CELL_SIZE + size.h / 2;
  for (const object of objects) {
    if (!isStairs(object.defId)) continue;
    const { cells, front } = stairsLayout(object);
    if (u < cells.x || v < cells.z || u > cells.x + cells.w || v > cells.z + cells.h) continue;
    // От переднего края (низ) к заднему (верх).
    const t = front.z === 1 ? (cells.z + cells.h - v) / cells.h : front.z === -1 ? (v - cells.z) / cells.h : front.x === -1 ? (u - cells.x) / cells.w : (cells.x + cells.w - u) / cells.w;
    return Math.min(1, Math.max(0, t)) * LEVEL_HEIGHT;
  }
  return 0;
}

/** Куда смотрит лестница с таким поворотом — для модели и подъёма: «вперёд» — вниз по ступеням. */
export const stairsFront = (rotation: Rotation) => facingOf(rotation);
