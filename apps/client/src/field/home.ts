import { CELL_SIZE, type PlacedObject, type Rotation, type RoomConfig } from '@interna/shared';
import { CATALOG } from '../catalog/catalog';
import { facingOf } from '../editor/placement';
import { roomDimensions } from '../scene/grid';
import { houseOf, wallCell, wallSegments } from '../scene/roomPlan';
import { useWorldStore } from '../store/worldStore';
import type { Biome } from '../store/uiStore';

/** Где на прогулке стоит ваш дом: середина входной двери и куда она смотрит (единичный вектор). */
export interface HomeSpot {
  x: number;
  z: number;
  out: { x: number; z: number };
}

/** Толщина внешних стен дома снаружи. */
export const OUTER_WALL = 0.12;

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

/** Где у дома вход, если дверь ещё не поставили: середина самой длинной внешней стены. */
function defaultEntrance(room: RoomConfig): Pick<PlacedObject, 'pos' | 'rotation'> {
  const outer = wallSegments(room).filter((segment) => segment.other < 0 && segment.to - segment.from >= 2);
  const longest = outer.sort((a, b) => b.to - b.from - (a.to - a.from))[0];
  if (!longest) return { pos: { x: 0, z: 0 }, rotation: 0 as Rotation };
  return { pos: wallCell(longest, Math.floor((longest.from + longest.to) / 2) - 1), rotation: longest.rotation };
}

/** Как дом стоит на прогулке: поворот и сдвиг из координат комнаты, и где на нём дверь. */
export interface HomeFrame {
  spot: HomeSpot;
  /** Поворот вокруг вертикали. */
  angle: number;
  /** Куда попадает середина комнаты. */
  x: number;
  z: number;
  /** Дверь в координатах комнаты. */
  door: { x: number; z: number; inward: { x: number; z: number } };
}

let cached: { room: RoomConfig; objects: PlacedObject[]; spot: HomeSpot; frame: HomeFrame } | null = null;

export function homeFrame(spot: HomeSpot): HomeFrame {
  const { room, objects } = useWorldStore.getState().world;
  if (cached && cached.room === room && cached.objects === objects && cached.spot === spot) return cached.frame;
  const door = entranceWall(findEntrance(objects) ?? defaultEntrance(room), room.size);
  // Дверь смотрит наружу против inward; поворачиваем дом так, чтобы наружу — это spot.out.
  const angle = Math.atan2(spot.out.x, spot.out.z) - Math.atan2(-door.inward.x, -door.inward.z);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const frame: HomeFrame = { spot, angle, x: spot.x - (door.x * cos + door.z * sin), z: spot.z - (-door.x * sin + door.z * cos), door };
  cached = { room, objects, spot, frame };
  return frame;
}

/** Дальше этого от двери дом точно не достаёт. */
const HOME_REACH = 19;

/** Точка внутри дома (с его стенами и вашим радиусом) — туда на прогулке не пройти. */
export function insideHome(spot: HomeSpot, x: number, z: number, radius: number) {
  if (Math.hypot(x - spot.x, z - spot.z) > HOME_REACH) return false;
  const frame = homeFrame(spot);
  const dx = x - frame.x;
  const dz = z - frame.z;
  const cos = Math.cos(frame.angle);
  const sin = Math.sin(frame.angle);
  const { room } = useWorldStore.getState().world;
  const { width, depth } = roomDimensions(room.size);
  const { isFloor } = houseOf(room);
  const u = dx * cos - dz * sin + width / 2;
  const v = dx * sin + dz * cos + depth / 2;
  const r = radius + OUTER_WALL;
  for (let cz = Math.floor((v - r) / CELL_SIZE); cz <= Math.floor((v + r) / CELL_SIZE); cz++) {
    for (let cx = Math.floor((u - r) / CELL_SIZE); cx <= Math.floor((u + r) / CELL_SIZE); cx++) {
      if (!isFloor(cx, cz)) continue;
      const nx = Math.min(Math.max(u, cx * CELL_SIZE), (cx + 1) * CELL_SIZE);
      const nz = Math.min(Math.max(v, cz * CELL_SIZE), (cz + 1) * CELL_SIZE);
      if (Math.hypot(u - nx, v - nz) < r) return true;
    }
  }
  return false;
}

/** Вы у двери дома: сколько до неё в сторону и наружу (метры). */
export function atDoor(spot: HomeSpot, x: number, z: number) {
  const dx = x - spot.x;
  const dz = z - spot.z;
  return { aside: Math.abs(dx * spot.out.z - dz * spot.out.x), ahead: dx * spot.out.x + dz * spot.out.z };
}

/** Середина дома по умолчанию — за дверью; вокруг неё на прогулке ровно и ничего не растёт. */
export const homeCenter = (spot: HomeSpot, behind = 6) => ({ x: spot.x - spot.out.x * behind, z: spot.z - spot.out.z * behind });

export const HOME_BIOMES: Biome[] = ['meadow', 'beach'];
