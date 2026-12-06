import { CELL_SIZE, type PlacedObject, type RoomConfig } from '@interna/shared';
import { CATALOG } from '../catalog/catalog';
import { facingOf } from '../editor/placement';
import { roomDimensions } from '../scene/grid';
import type { Biome } from '../store/uiStore';

/**
 * Дом — это хаб: из него выходят в разные места, а снаружи от него видна только входная дверь,
 * которая стоит посреди поля или на берегу. Здесь — где она стоит и как с ней сталкиваются.
 */

/** Где на прогулке стоит дверь домой: её середина и куда она смотрит (единичный вектор). */
export interface HomeSpot {
  x: number;
  z: number;
  out: { x: number; z: number };
}

/** Входная дверь в комнате (первая, если их несколько). */
export function findEntrance(objects: PlacedObject[]) {
  return objects.find((object) => CATALOG[object.defId]?.components.some((c) => c.type === 'entrance')) ?? null;
}

/** Середина входной двери на линии стены в координатах комнаты и её поворот (куда она смотрит — внутрь). */
export function entranceWall(entrance: Pick<PlacedObject, 'pos' | 'rotation'>, size: RoomConfig['size'], cells = 2) {
  const { width, depth } = roomDimensions(size);
  const { rotation, pos } = entrance;
  const alongX = rotation === 0 || rotation === 180;
  const inward = facingOf(rotation);
  const x = (pos.x + (alongX ? cells : 1) / 2) * CELL_SIZE - width / 2 - inward.x * (CELL_SIZE / 2);
  const z = (pos.z + (alongX ? 1 : cells) / 2) * CELL_SIZE - depth / 2 - inward.z * (CELL_SIZE / 2);
  return { x, z, inward, rotation };
}

/** Размер двери на прогулке: ширина с наличником и толщина рамы. */
export const PORTAL = { width: 1.3, depth: 0.32 };

/** Вы у двери: сколько до неё в сторону и сколько перед ней (метры; меньше нуля — за ней). */
export function atDoor(spot: HomeSpot, x: number, z: number) {
  const dx = x - spot.x;
  const dz = z - spot.z;
  return { aside: Math.abs(dx * spot.out.z - dz * spot.out.x), ahead: dx * spot.out.x + dz * spot.out.z };
}

/** Сквозь дверь не пройти (и за неё тоже — там рама и обратная сторона створок). */
export function insideDoor(spot: HomeSpot, x: number, z: number, radius: number) {
  const { aside, ahead } = atDoor(spot, x, z);
  return aside < PORTAL.width / 2 + radius && ahead < radius && ahead > -PORTAL.depth - radius;
}

export const HOME_BIOMES: Biome[] = ['meadow', 'beach'];
