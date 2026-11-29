import type { GridPos, PlacedObject } from '@interna/shared';
import { CATALOG } from '../catalog/catalog';
import { rotatedFootprint } from '../scene/grid';
import { FLAT_HEIGHT } from '../editor/placement';
import { houseOf, type House, type RoomPlan } from '../scene/roomPlan';

/** Где можно ходить: занятые клетки и стены между клетками. */
export interface Occupancy {
  /** cells[z][x] === true — пройти нельзя (мебель или не пол). */
  cells: boolean[][];
  /** Стены между комнатами и двери. */
  house: House;
}

export function buildOccupancy(plan: RoomPlan, objects: PlacedObject[]): Occupancy {
  const { size } = plan;
  const house = houseOf(plan);
  const blocked = Array.from({ length: size.h }, (_, z) => Array.from({ length: size.w }, (_, x) => !house.isFloor(x, z)));
  for (const object of objects) {
    const def = CATALOG[object.defId];
    // Ковры, плоские и настенные предметы не мешают ходить.
    if (!def || def.mount || def.height < FLAT_HEIGHT) continue;
    const fp = rotatedFootprint(def.footprint, object.rotation);
    for (let dz = 0; dz < fp.h; dz++) {
      for (let dx = 0; dx < fp.w; dx++) {
        const row = blocked[object.pos.z + dz];
        if (row && object.pos.x + dx < size.w) row[object.pos.x + dx] = true;
      }
    }
  }
  return { cells: blocked, house };
}

export function isWalkable({ cells }: Occupancy, cell: GridPos) {
  return cells[cell.z]?.[cell.x] === false;
}

/** Ближайшая свободная клетка (по расширяющимся квадратам) или null, если свободных нет. */
export function nearestWalkable(blocked: Occupancy, from: GridPos): GridPos | null {
  const h = blocked.cells.length;
  const w = blocked.cells[0]?.length ?? 0;
  for (let r = 0; r <= Math.max(w, h); r++) {
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const cell = { x: from.x + dx, z: from.z + dz };
        if (isWalkable(blocked, cell)) return cell;
      }
    }
  }
  return null;
}

const DIRS = [
  { x: 1, z: 0, cost: 1 },
  { x: -1, z: 0, cost: 1 },
  { x: 0, z: 1, cost: 1 },
  { x: 0, z: -1, cost: 1 },
  { x: 1, z: 1, cost: Math.SQRT2 },
  { x: 1, z: -1, cost: Math.SQRT2 },
  { x: -1, z: 1, cost: Math.SQRT2 },
  { x: -1, z: -1, cost: Math.SQRT2 },
];

/**
 * A* по сетке с диагоналями (без срезания углов о мебель и косяки). Сквозь стены — только в двери.
 * Возвращает клетки пути без стартовой, или null, если дойти нельзя.
 */
export function findPath(blocked: Occupancy, start: GridPos, goal: GridPos): GridPos[] | null {
  const { wallBetween } = blocked.house;
  if (!isWalkable(blocked, goal)) return null;
  if (start.x === goal.x && start.z === goal.z) return [];

  const w = blocked.cells[0]?.length ?? 0;
  const key = (p: GridPos) => p.z * w + p.x;
  const heuristic = (p: GridPos) => {
    const dx = Math.abs(p.x - goal.x);
    const dz = Math.abs(p.z - goal.z);
    return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
  };

  const open = new Map<number, GridPos>([[key(start), start]]);
  const came = new Map<number, GridPos>();
  const g = new Map<number, number>([[key(start), 0]]);
  const f = new Map<number, number>([[key(start), heuristic(start)]]);

  while (open.size > 0) {
    // Дом небольшой (сотни клеток), поэтому обычный перебор вместо кучи.
    let current: GridPos | undefined;
    let best = Infinity;
    for (const [k, p] of open) {
      const score = f.get(k) ?? Infinity;
      if (score < best) {
        best = score;
        current = p;
      }
    }
    if (!current) break;
    const ck = key(current);
    if (current.x === goal.x && current.z === goal.z) return reconstruct(came, current, key);
    open.delete(ck);

    for (const dir of DIRS) {
      const next = { x: current.x + dir.x, z: current.z + dir.z };
      if (!isWalkable(blocked, next)) continue;
      if (dir.x !== 0 && dir.z !== 0) {
        // По диагонали можно, только если обе соседние клетки свободны и нигде рядом нет стены.
        const side = { x: current.x + dir.x, z: current.z };
        const front = { x: current.x, z: current.z + dir.z };
        if (!isWalkable(blocked, side) || !isWalkable(blocked, front)) continue;
        if (wallBetween(current.x, current.z, side.x, side.z) || wallBetween(current.x, current.z, front.x, front.z)) continue;
        if (wallBetween(side.x, side.z, next.x, next.z) || wallBetween(front.x, front.z, next.x, next.z)) continue;
      } else if (wallBetween(current.x, current.z, next.x, next.z)) continue;
      const nk = key(next);
      const tentative = (g.get(ck) ?? Infinity) + dir.cost;
      if (tentative < (g.get(nk) ?? Infinity)) {
        came.set(nk, current);
        g.set(nk, tentative);
        f.set(nk, tentative + heuristic(next));
        open.set(nk, next);
      }
    }
  }
  return null;
}

function reconstruct(came: Map<number, GridPos>, end: GridPos, key: (p: GridPos) => number) {
  const path = [end];
  let current = end;
  while (came.has(key(current))) {
    current = came.get(key(current))!;
    path.unshift(current);
  }
  path.shift(); // стартовая клетка
  return simplify(path);
}

/** Убирает промежуточные точки на прямых отрезках, чтобы персонаж не «дёргался» на каждой клетке. */
function simplify(path: GridPos[]) {
  if (path.length < 3) return path;
  const result: GridPos[] = [];
  for (let i = 0; i < path.length; i++) {
    const prev = path[i - 1];
    const cur = path[i]!;
    const next = path[i + 1];
    if (prev && next && cur.x - prev.x === next.x - cur.x && cur.z - prev.z === next.z - cur.z) continue;
    result.push(cur);
  }
  return result;
}
