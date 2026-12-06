import { CELL_SIZE, type GridPos, type GridSize, type ObjectDef, type PlacedObject, type Rotation } from '@interna/shared';
import { CATALOG } from '../catalog/catalog';
import { roomDimensions, rotatedFootprint } from '../scene/grid';
import { houseOf, wallBehind, wallCell, wallLine, wallSegments, type RoomPlan, type WallSegment } from '../scene/roomPlan';

/** Предметы ниже этой высоты (ковры) лежат на полу: по ним можно ходить и ставить на них мебель. */
export const FLAT_HEIGHT = 0.05;

export function isFlat(defId: string) {
  const def = CATALOG[defId];
  return !!def && !def.mount && def.height < FLAT_HEIGHT;
}

export function isWallMounted(defId: string) {
  return !!CATALOG[defId]?.mount;
}

/** Высота центра настенного предмета над полом. */
export function wallItemCenter(def: ObjectDef) {
  return (def.mount?.bottom ?? 0) + def.height / 2;
}

/**
 * Куда смотрит предмет с таким поворотом (единичный вектор в плоскости x/z).
 * Для настенного предмета это заодно направление «от стены в комнату».
 */
export function facingOf(rotation: Rotation): { x: number; z: number } {
  switch (rotation) {
    case 0:
      return { x: 0, z: 1 };
    case 90:
      return { x: -1, z: 0 };
    case 180:
      return { x: 0, z: -1 };
    case 270:
      return { x: 1, z: 0 };
  }
}

export interface WallSpot {
  pos: GridPos;
  rotation: Rotation;
}

/**
 * Место на ближайшей стене к точке (x, z) в мировых координатах. Точка может быть и за стеной.
 * span — ширина предмета вдоль стены в клетках: широкий предмет (окно) встаёт серединой под курсор.
 * usable — на какие стены можно вешать (например, только на видимые с камеры); inner — можно ли на стены между комнатами.
 */
export function wallSpotAt(
  x: number,
  z: number,
  room: RoomPlan,
  span = 1,
  usable: (segment: WallSegment) => boolean = () => true,
  inner = true,
): WallSpot {
  const { width, depth } = roomDimensions(room.size);
  // Точка в клетках.
  const u = (x + width / 2) / CELL_SIZE;
  const v = (z + depth / 2) / CELL_SIZE;
  const walls = wallSegments(room)
    // На кусок стены уже предмета повесить его нельзя.
    .filter((segment) => segment.to - segment.from >= span && (inner || segment.other < 0))
    .map((segment) => {
      const horizontal = segment.rotation === 0 || segment.rotation === 180;
      const along = horizontal ? u : v;
      const across = horizontal ? v : u;
      const first = Math.min(Math.max(Math.round(along - span / 2), segment.from), segment.to - span);
      // Расстояние до самого куска стены: точка может быть и по ту сторону, за углом комнаты.
      const beyond = Math.max(segment.from - along, along - segment.to, 0);
      const distance = Math.hypot(across - wallLine(segment), beyond);
      return { distance, segment, spot: { pos: wallCell(segment, first), rotation: segment.rotation } };
    });
  const candidates = walls.filter(({ segment }) => usable(segment));
  const pool = candidates.length > 0 ? candidates : walls;
  pool.sort((a, b) => a.distance - b.distance);
  return pool[0]?.spot ?? { pos: { x: 0, z: 0 }, rotation: 0 };
}

/** Окно и входная дверь — только во внешней стене: за стеной между комнатами улицы нет. */
export function needsOuterWall(defId: string) {
  return !!CATALOG[defId]?.components.some((c) => c.type === 'window' || c.type === 'entrance');
}

export function footprintOf(defId: string, rotation: Rotation): GridSize {
  const def = CATALOG[defId];
  return def ? rotatedFootprint(def.footprint, rotation) : { w: 1, h: 1 };
}

export function nextRotation(rotation: Rotation): Rotation {
  return ((rotation + 90) % 360) as Rotation;
}

/** Сдвигает предмет так, чтобы он целиком помещался в комнате (упирается в стену, а не уходит за неё). */
export function clampToRoom(pos: GridPos, footprint: GridSize, room: GridSize): GridPos {
  return {
    x: Math.min(Math.max(pos.x, 0), Math.max(0, room.w - footprint.w)),
    z: Math.min(Math.max(pos.z, 0), Math.max(0, room.h - footprint.h)),
  };
}

function overlaps(aPos: GridPos, aSize: GridSize, bPos: GridPos, bSize: GridSize) {
  return aPos.x < bPos.x + bSize.w && bPos.x < aPos.x + aSize.w && aPos.z < bPos.z + bSize.h && bPos.z < aPos.z + aSize.h;
}

export interface PlacementQuery {
  defId: string;
  pos: GridPos;
  rotation: Rotation;
  /** Предмет, который сейчас переносим: с самим собой он не пересекается. */
  ignoreId?: string | null;
}

/**
 * Можно ли поставить предмет. Правила:
 * - целиком на полу одной комнаты (не в вырезе и не сквозь стену);
 * - мебель не загораживает двери;
 * - мебель не пересекается с мебелью, ковёр — с ковром, а мебель на ковре — можно;
 * - мебель нельзя ставить на клетки, где стоит персонаж;
 * - настенный предмет висит у «своей» стены, не на другом настенном и не за высокой мебелью
 *   (рамку над комодом повесить можно, а над шкафом — нет).
 */
export function canPlace(
  query: PlacementQuery,
  room: RoomPlan,
  objects: PlacedObject[],
  characterCells: GridPos[],
): boolean {
  const def = CATALOG[query.defId];
  if (!def) return false;
  const size = rotatedFootprint(def.footprint, query.rotation);
  const { pos } = query;
  const house = houseOf(room);
  const roomIndex = house.roomAt(pos.x, pos.z);
  if (roomIndex < 0) return false;
  const solid = !def.mount && def.height >= FLAT_HEIGHT;
  for (let dz = 0; dz < size.h; dz++) {
    for (let dx = 0; dx < size.w; dx++) {
      const [x, z] = [pos.x + dx, pos.z + dz];
      if (house.roomAt(x, z) !== roomIndex) return false;
      // Перегородка внутри комнаты: предмет не может стоять по обе её стороны сразу.
      if ((dx > 0 && house.wallBetween(x - 1, z, x, z)) || (dz > 0 && house.wallBetween(x, z - 1, x, z))) return false;
      if (solid && house.atDoor(x, z)) return false;
      if (!def.mount) continue;
      // Настенный предмет — у своей стены всей шириной: рамка с поворотом 0 смотрит в +z, значит, стена у неё за спиной, в −z.
      const wall = wallBehind(house, x, z, query.rotation);
      if (!wall || wall === 'railing' || (wall === 'inner' && needsOuterWall(query.defId))) return false;
    }
  }

  if (def.mount) {
    for (const other of objects) {
      const otherDef = CATALOG[other.defId];
      if (other.id === query.ignoreId || !otherDef) continue;
      const otherSize = rotatedFootprint(otherDef.footprint, other.rotation);
      if (!overlaps(pos, size, other.pos, otherSize)) continue;
      if (otherDef.mount ? other.rotation === query.rotation : otherDef.height > def.mount.bottom) return false;
    }
    return true;
  }

  const flat = def.height < FLAT_HEIGHT;
  // Перед нижней ступенью лестницы — пол той же комнаты, и туда можно подойти.
  if (def.components.some((c) => c.type === 'stairs')) {
    const front = facingOf(query.rotation);
    const fpEntry = front.z === 1 ? { x: pos.x, z: pos.z + size.h, w: size.w, h: 1 } : front.z === -1 ? { x: pos.x, z: pos.z - 1, w: size.w, h: 1 } : front.x === -1 ? { x: pos.x - 1, z: pos.z, w: 1, h: size.h } : { x: pos.x + size.w, z: pos.z, w: 1, h: size.h };
    for (let dz = 0; dz < fpEntry.h; dz++) {
      for (let dx = 0; dx < fpEntry.w; dx++) {
        const [x, z] = [fpEntry.x + dx, fpEntry.z + dz];
        if (house.roomAt(x, z) !== roomIndex || house.wallBetween(x - front.x, z - front.z, x, z)) return false;
      }
    }
    for (const other of objects) {
      if (other.id === query.ignoreId || isFlat(other.defId) || CATALOG[other.defId]?.mount) continue;
      if (overlaps(fpEntry, { w: fpEntry.w, h: fpEntry.h }, other.pos, footprintOf(other.defId, other.rotation))) return false;
    }
  }
  for (const other of objects) {
    if (other.id === query.ignoreId) continue;
    const otherDef = CATALOG[other.defId];
    if (otherDef?.mount) {
      // Высокая мебель упрётся в висящую на стене рамку.
      if (def.height > otherDef.mount.bottom && overlaps(pos, size, other.pos, footprintOf(other.defId, other.rotation))) return false;
      continue;
    }
    if (isFlat(other.defId) !== flat) continue;
    if (overlaps(pos, size, other.pos, footprintOf(other.defId, other.rotation))) return false;
  }

  if (!flat) {
    for (const cell of characterCells) {
      if (overlaps(pos, size, cell, { w: 1, h: 1 })) return false;
    }
  }
  return true;
}

/**
 * Ближайшая к `preferred` позиция, где предмет помещается. Ищем по расширяющимся квадратам.
 * null — места в комнате нет совсем.
 */
export function findFreeSpot(
  query: PlacementQuery,
  room: RoomPlan,
  objects: PlacedObject[],
  characterCells: GridPos[],
): GridPos | null {
  const size = footprintOf(query.defId, query.rotation);
  const start = clampToRoom(query.pos, size, room.size);
  const maxRadius = Math.max(room.size.w, room.size.h);
  for (let r = 0; r <= maxRadius; r++) {
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const pos = { x: start.x + dx, z: start.z + dz };
        if (canPlace({ ...query, pos }, room, objects, characterCells)) return pos;
      }
    }
  }
  return null;
}

/**
 * Свободное место для настенного предмета: сначала задняя стена (её видно с начального ракурса),
 * потом боковые и передняя, на каждой — поближе к середине. Стены между комнатами — последними: в общем виде они опущены.
 * prefer — в какой комнате искать сначала.
 */
export function findFreeWallSpot(defId: string, room: RoomPlan, objects: PlacedObject[], prefer: number | null = null): WallSpot | null {
  // wallSegments идут в нужном порядке: задние, левые, правые, передние.
  const rank = (wall: WallSegment) => (prefer !== null && wall.room !== prefer ? 2 : 0) + (wall.other < 0 ? 0 : 1);
  for (const wall of wallSegments(room).sort((a, b) => rank(a) - rank(b))) {
    const middle = (wall.from + wall.to - 1) / 2;
    const order = Array.from({ length: wall.to - wall.from }, (_, i) => wall.from + i).sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle));
    for (const i of order) {
      const spot = { pos: wallCell(wall, i), rotation: wall.rotation };
      if (canPlace({ defId, ...spot }, room, objects, [])) return spot;
    }
  }
  return null;
}
