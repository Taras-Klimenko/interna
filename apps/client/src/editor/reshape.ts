import type { GridPos, PlacedObject, Rotation } from '@interna/shared';
import { CATALOG } from '../catalog/catalog';
import { DOOR_WIDTH, WALL_ROTATIONS, houseOf, wallCell, wallSegments, type RoomPlan } from '../scene/roomPlan';
import { canPlace, findFreeSpot, footprintOf, isFlat, nextRotation } from './placement';

export type ReshapeResult = { ok: true; objects: PlacedObject[]; moved: number } | { ok: false; name: string };

/**
 * Переставить вещи под новый план комнаты. Ничего не пропадает: если хоть одной вещи места нет, план не меняется.
 * - кому план не мешает — остаётся на месте;
 * - что висело или стояло спиной к правой и передней стене, едет вместе с ней (комната растёт в эти стороны) —
 *   если только на прежнем месте не осталась стена: пристроили соседнюю комнату;
 * - остальное — на ближайшее свободное место, настенное — на ближайшее место на стене.
 */
export function reshapeObjects(before: RoomPlan, after: RoomPlan, objects: PlacedObject[]): ReshapeResult {
  const placed: PlacedObject[] = [];
  const fits = (object: PlacedObject, pos: GridPos, rotation: Rotation = object.rotation) =>
    canPlace({ defId: object.defId, pos, rotation, ignoreId: object.id }, after, placed, []);

  // Комнат стало больше или меньше — внешние стены «переезжают» к новым комнатам, вещи за ними не едут.
  // А нарисованный план меняют как угодно: вещи остаются там, где стояли.
  const growsOneRoom = !after.custom && !before.custom && houseOf(before).rooms.length === houseOf(after).rooms.length;

  /** Куда вещь хочет: на своё место или вслед за своей стеной. */
  const wish = (object: PlacedObject): GridPos => {
    const fp = footprintOf(object.defId, object.rotation);
    const { x, z } = object.pos;
    if (!growsOneRoom) return { x, z };
    if (object.rotation === 90 && x + fp.w === before.size.w) return { x: x + after.size.w - before.size.w, z };
    if (object.rotation === 180 && z + fp.h === before.size.h) return { x, z: z + after.size.h - before.size.h };
    return { x, z };
  };

  const stays: PlacedObject[] = [];
  const follows: PlacedObject[] = [];
  for (const object of objects) {
    const goal = wish(object);
    (goal.x === object.pos.x && goal.z === object.pos.z ? stays : follows).push(object);
  }

  // Сначала те, кто остаётся, потом те, кто едет со стеной, последними — кому места не нашлось (крупные — раньше мелких).
  const homeless: PlacedObject[] = [];
  for (const object of [...stays, ...follows]) {
    const goal = wish(object);
    if (!CATALOG[object.defId] || fits(object, goal)) placed.push({ ...object, pos: goal });
    else homeless.push(object);
  }
  const area = (object: PlacedObject) => {
    const fp = footprintOf(object.defId, object.rotation);
    return fp.w * fp.h;
  };
  homeless.sort((a, b) => area(b) - area(a));

  for (const object of homeless) {
    const spot = CATALOG[object.defId]?.mount ? wallPlace(object, wish(object)) : floorPlace(object, wish(object));
    if (!spot) return { ok: false, name: CATALOG[object.defId]?.name ?? 'Предмет' };
    placed.push({ ...object, ...spot });
  }

  function floorPlace(object: PlacedObject, goal: GridPos) {
    // Та же сторона, потом — повернув: вдруг влезет только боком.
    let rotation = object.rotation;
    for (let i = 0; i < 4; i++) {
      const pos = findFreeSpot({ defId: object.defId, pos: goal, rotation, ignoreId: object.id }, after, placed, []);
      if (pos) return { pos, rotation };
      rotation = nextRotation(rotation);
    }
    return null;
  }

  function wallPlace(object: PlacedObject, goal: GridPos) {
    let best: { pos: GridPos; rotation: Rotation; score: number } | null = null;
    for (const segment of wallSegments(after)) {
      for (let i = segment.from; i < segment.to; i++) {
        const pos = wallCell(segment, i);
        // Другая стена — только если на своей места нет.
        const score = Math.hypot(pos.x - goal.x, pos.z - goal.z) + (segment.rotation === object.rotation ? 0 : 100 + WALL_ROTATIONS.indexOf(segment.rotation));
        if (best && best.score <= score) continue;
        if (fits(object, pos, segment.rotation)) best = { pos, rotation: segment.rotation, score };
      }
    }
    return best && { pos: best.pos, rotation: best.rotation };
  }

  // Порядок вещей в мире не меняем.
  const byId = new Map(placed.map((object) => [object.id, object]));
  const result = objects.map((object) => {
    const next = byId.get(object.id)!;
    const same = next.pos.x === object.pos.x && next.pos.z === object.pos.z && next.rotation === object.rotation;
    return same ? object : next;
  });
  return { ok: true, objects: result, moved: homeless.length };
}

/** Клетки под мебелью (ковры и настенное не в счёт): «x:z». */
export function furnitureCells(objects: PlacedObject[]) {
  const taken = new Set<string>();
  for (const object of objects) {
    const def = CATALOG[object.defId];
    if (!def || def.mount || isFlat(object.defId)) continue;
    const fp = footprintOf(object.defId, object.rotation);
    for (let dz = 0; dz < fp.h; dz++) for (let dx = 0; dx < fp.w; dx++) taken.add(`${object.pos.x + dx}:${object.pos.z + dz}`);
  }
  return taken;
}

/** Сдвинуть двери нового плана туда, где они никого не побеспокоят: ближе к середине стены, но не напротив мебели. */
export function dodgeFurniture(plan: RoomPlan, objects: PlacedObject[]): RoomPlan {
  if (!plan.layout) return plan;
  const taken = furnitureCells(objects);
  const doors: Record<string, number> = {};
  for (const door of houseOf(plan).doors) {
    const free = (at: number) => {
      for (let i = at; i < at + DOOR_WIDTH; i++) {
        for (const side of [door.line - 1, door.line]) if (taken.has(door.alongX ? `${i}:${side}` : `${side}:${i}`)) return false;
      }
      return true;
    };
    const spot = [...door.spots].sort((a, b) => Math.abs(a - door.at) - Math.abs(b - door.at)).find(free);
    if (spot !== undefined) doors[door.key] = spot;
  }
  return { ...plan, layout: { ...plan.layout, doors: { ...plan.layout.doors, ...doors } } };
}
