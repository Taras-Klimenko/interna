import type { GridPos, HouseRoom, RoomConfig } from '@interna/shared';
import { DOOR_WIDTH, MAX_SIDE, edgeKey, edgeSides, houseOf, parseEdge, roomName, roomSurfaces, type RoomPlan } from '../scene/roomPlan';

/**
 * Рисование плана. План разбирается на черновик (клетки пола, стены, двери), инструменты правят черновик,
 * а finishPlan собирает из него новый план: находит комнаты по замкнутым стенам, узнаёт прежние,
 * добавляет двери туда, куда иначе не попасть, и проверяет, что получился дом.
 */

export interface WorkDoor {
  alongX: boolean;
  line: number;
  /** Первая клетка проёма. */
  at: number;
}

export interface PlanWork {
  /** Клетка пола «x:z» → номер прежней комнаты; −1 — новый пол. Координаты могут быть и отрицательными. */
  cells: Map<string, number>;
  /** Стены без проёмов (edgeKey). */
  walls: Set<string>;
  doors: WorkDoor[];
}

export interface Rect extends GridPos {
  w: number;
  h: number;
}

const cellKey = (x: number, z: number) => `${x}:${z}`;
const parseCell = (key: string): GridPos => {
  const [x, z] = key.split(':');
  return { x: Number(x), z: Number(z) };
};
export const hasFloor = (work: PlanWork, x: number, z: number) => work.cells.has(cellKey(x, z));
const doorEdges = (door: WorkDoor) => Array.from({ length: DOOR_WIDTH }, (_, k) => edgeKey(door.alongX, door.line, door.at + k));
/** Есть ли пол по обе стороны границы — тогда на ней может стоять стена. */
const inside = (work: PlanWork, alongX: boolean, line: number, i: number) => edgeSides(alongX, line, i).every((c) => hasFloor(work, c.x, c.z));

/** Черновик из любого плана: прямоугольного, с вырезом, готовой планировки или уже нарисованного. */
export function startWork(plan: RoomPlan): PlanWork {
  // Проёмы над лестницами — не часть плана: там пол, просто открытый.
  const house = houseOf({ size: plan.size, shape: plan.shape, layout: plan.layout, custom: plan.custom });
  const cells = new Map<string, number>();
  for (let z = 0; z < plan.size.h; z++) {
    for (let x = 0; x < plan.size.w; x++) if (house.isFloor(x, z)) cells.set(cellKey(x, z), house.roomAt(x, z));
  }
  const walls = new Set<string>();
  for (const { alongX, line, from, to } of house.innerLines) for (let i = from; i < to; i++) walls.add(edgeKey(alongX, line, i));
  return { cells, walls, doors: house.doors.map(({ alongX, line, at }) => ({ alongX, line, at })) };
}

// --- Инструменты --------------------------------------------------------------------------------------------

/** Границы клеток вдоль отрезка между узлами сетки (по горизонтали или вертикали). */
export function lineEdges(a: GridPos, b: GridPos) {
  const alongX = a.z === b.z;
  const from = alongX ? Math.min(a.x, b.x) : Math.min(a.z, b.z);
  const to = alongX ? Math.max(a.x, b.x) : Math.max(a.z, b.z);
  return Array.from({ length: to - from }, (_, k) => ({ alongX, line: alongX ? a.z : a.x, i: from + k }));
}

function dropDoorsOn(work: PlanWork, keys: Set<string>) {
  work.doors = work.doors.filter((door) => {
    const edges = doorEdges(door);
    if (!edges.some((key) => keys.has(key))) return true;
    // Что осталось от проёма вне отрезка — снова стена.
    for (const key of edges) if (!keys.has(key)) work.walls.add(key);
    return false;
  });
}

export function drawWall(work: PlanWork, a: GridPos, b: GridPos) {
  const edges = lineEdges(a, b).filter(({ alongX, line, i }) => inside(work, alongX, line, i));
  dropDoorsOn(work, new Set(edges.map(({ alongX, line, i }) => edgeKey(alongX, line, i))));
  for (const { alongX, line, i } of edges) work.walls.add(edgeKey(alongX, line, i));
}

export function eraseWall(work: PlanWork, a: GridPos, b: GridPos) {
  const keys = new Set(lineEdges(a, b).map(({ alongX, line, i }) => edgeKey(alongX, line, i)));
  dropDoorsOn(work, keys);
  for (const key of keys) work.walls.delete(key);
}

/** Нажали ластиком на стену: стираем её прямой кусок до ближайших углов и перекрёстков. Дверь стирается вместе со своим куском. */
export function eraseAt(work: PlanWork, key: string) {
  const { alongX, line, i } = parseEdge(key);
  const isWall = (k: number) => work.walls.has(edgeKey(alongX, line, k)) || work.doors.some((door) => doorEdges(door).includes(edgeKey(alongX, line, k)));
  /** Подходит ли к узлу стены поперечная стена. */
  const junction = (node: number) => {
    const side = (at: number) => work.walls.has(edgeKey(!alongX, node, at)) || !inside(work, !alongX, node, at);
    return side(line - 1) || side(line);
  };
  let from = i;
  while (!junction(from) && isWall(from - 1)) from--;
  let to = i + 1;
  while (!junction(to) && isWall(to)) to++;
  const node = (at: number): GridPos => (alongX ? { x: at, z: line } : { x: line, z: at });
  eraseWall(work, node(from), node(to));
}

const inRect = (rect: Rect, x: number, z: number) => x >= rect.x && z >= rect.z && x < rect.x + rect.w && z < rect.z + rect.h;

/** Комната прямоугольником: пол внутри и стены по краям — там, где за ними тоже пол. Старые стены внутри пропадают. */
export function drawRoom(work: PlanWork, rect: Rect) {
  addFloor(work, rect);
  const inner = new Set<string>();
  for (let z = rect.z; z < rect.z + rect.h; z++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      if (z > rect.z) inner.add(edgeKey(true, z, x));
      if (x > rect.x) inner.add(edgeKey(false, x, z));
    }
  }
  work.doors = work.doors.filter((door) => !doorEdges(door).some((key) => inner.has(key)));
  for (const key of inner) work.walls.delete(key);

  const border = [
    ...lineEdges({ x: rect.x, z: rect.z }, { x: rect.x + rect.w, z: rect.z }),
    ...lineEdges({ x: rect.x, z: rect.z + rect.h }, { x: rect.x + rect.w, z: rect.z + rect.h }),
    ...lineEdges({ x: rect.x, z: rect.z }, { x: rect.x, z: rect.z + rect.h }),
    ...lineEdges({ x: rect.x + rect.w, z: rect.z }, { x: rect.x + rect.w, z: rect.z + rect.h }),
  ].filter(({ alongX, line, i }) => inside(work, alongX, line, i));
  const borderKeys = new Set(border.map(({ alongX, line, i }) => edgeKey(alongX, line, i)));
  // Дверь, которая уже стоит на краю целиком, остаётся дверью.
  const kept = new Set(work.doors.filter((door) => doorEdges(door).every((key) => borderKeys.has(key))).flatMap(doorEdges));
  for (const key of borderKeys) if (!kept.has(key)) work.walls.add(key);
}

/** Новый пол без стен: комната, к которой он примыкает, становится больше. */
export function addFloor(work: PlanWork, rect: Rect) {
  for (let z = rect.z; z < rect.z + rect.h; z++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) if (!hasFloor(work, x, z)) work.cells.set(cellKey(x, z), -1);
  }
}

export function removeFloor(work: PlanWork, rect: Rect) {
  for (const key of [...work.cells.keys()]) {
    const { x, z } = parseCell(key);
    if (inRect(rect, x, z)) work.cells.delete(key);
  }
}

/** Куда встанет дверь, если нажать на эту границу: на стене должно быть место на весь проём. */
export function doorSpot(work: PlanWork, key: string): WorkDoor | null {
  const { alongX, line, i } = parseEdge(key);
  for (const at of [i, i - 1]) {
    const door = { alongX, line, at };
    if (doorEdges(door).every((edge) => work.walls.has(edge))) return door;
  }
  return null;
}

export const doorAt = (work: PlanWork, key: string) => work.doors.find((door) => doorEdges(door).includes(key));

/** Поставить дверь в стену или (если она тут уже есть) заделать проём. */
export function toggleDoor(work: PlanWork, key: string): 'added' | 'removed' | null {
  const existing = doorAt(work, key);
  if (existing) {
    work.doors = work.doors.filter((door) => door !== existing);
    for (const edge of doorEdges(existing)) work.walls.add(edge);
    return 'removed';
  }
  const door = doorSpot(work, key);
  if (!door) return null;
  for (const edge of doorEdges(door)) work.walls.delete(edge);
  work.doors.push(door);
  return 'added';
}

// --- Сборка -------------------------------------------------------------------------------------------------

/** Меньше этого дом быть не может: 2 × 2 метра. */
const MIN_FLOOR = 16;
/** Комната — хотя бы метр на метр. */
const MIN_ROOM_CELLS = 4;
const MAX_ROOMS = 12;
const DEFAULT_NAMES = ['Комната', 'Гостиная', 'Кабинет', 'Кухня', 'Спальня', 'Прихожая', 'Ванная', 'Детская', 'Кладовая', 'Мастерская', 'Библиотека', 'Столовая'];

export type FinishResult =
  | { ok: true; plan: RoomPlan; rooms: HouseRoom[]; /** На сколько сдвинулись клетки: дом вырос влево или назад. */ shift: GridPos; addedDoors: number }
  | { ok: false; error: string };

const NEIGHBOURS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export function finishPlan(work: PlanWork, room: RoomConfig, taken: Set<string>, autoDoors = true): FinishResult {
  const { cells } = work;
  if (cells.size < MIN_FLOOR) return { ok: false, error: 'Дом получился бы слишком маленьким' };

  // Стены и двери без пола по обе стороны больше не нужны: там теперь внешняя стена или ничего.
  const walls = new Set([...work.walls].filter((key) => {
    const { alongX, line, i } = parseEdge(key);
    return inside(work, alongX, line, i);
  }));
  const doors: WorkDoor[] = [];
  for (const door of work.doors) {
    const fits = Array.from({ length: DOOR_WIDTH }, (_, k) => inside(work, door.alongX, door.line, door.at + k));
    if (fits.every(Boolean)) doors.push(door);
    else fits.forEach((ok, k) => ok && walls.add(edgeKey(door.alongX, door.line, door.at + k)));
  }
  for (const door of doors) for (const key of doorEdges(door)) walls.delete(key);

  const bounds = boundsOf(cells);
  if (bounds.w > MAX_SIDE || bounds.h > MAX_SIDE) return { ok: false, error: `Дом не больше ${MAX_SIDE / 2} метров по каждой стороне` };
  if (!onePiece(cells)) return { ok: false, error: 'Дом должен быть одним целым' };
  for (const key of cells.keys()) {
    const { x, z } = parseCell(key);
    for (const dx of [1, -1]) {
      if (cells.has(cellKey(x + dx, z + 1)) && !cells.has(cellKey(x + dx, z)) && !cells.has(cellKey(x, z + 1)))
        return { ok: false, error: 'Части дома касаются только углами — соедините их стеной к стене' };
    }
  }

  // Комнаты: куда можно дойти, не переступая стен и порогов.
  const barriers = new Set([...walls, ...doors.flatMap(doorEdges)]);
  const regions = findRegions(cells, barriers);
  if (regions.some((region) => region.length < MIN_ROOM_CELLS)) return { ok: false, error: 'Комната получилась бы меньше метра — сделайте её побольше' };
  if (regions.length > MAX_ROOMS) return { ok: false, error: `Комнат может быть не больше ${MAX_ROOMS}` };

  const ordered = matchRooms(regions, cells, room);
  const regionOf = new Map<string, number>();
  ordered.forEach(({ region }, index) => region.forEach((key) => regionOf.set(key, index)));

  // Из любой комнаты можно пройти в любую: где прохода нет — дверь.
  const before = doors.length;
  if (!connect(ordered.length, regionOf, walls, doors, taken, autoDoors)) {
    return { ok: false, error: autoDoors ? 'В одну из комнат негде поставить дверь' : 'Это единственный проход в комнату — сначала сделайте другой' };
  }

  // Клетки дома — от нуля.
  const shift = { x: -bounds.x, z: -bounds.z };
  const size = { w: bounds.w, h: bounds.h };
  const rows = Array.from({ length: size.h }, (_, z) =>
    Array.from({ length: size.w }, (_, x) => {
      const index = regionOf.get(cellKey(x + bounds.x, z + bounds.z));
      return index === undefined ? '.' : String.fromCharCode(97 + index);
    }).join(''),
  );
  const moveEdge = (alongX: boolean, line: number, i: number) => edgeKey(alongX, line + (alongX ? shift.z : shift.x), i + (alongX ? shift.x : shift.z));
  return {
    ok: true,
    plan: {
      size,
      custom: {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        cells: rows,
        count: ordered.length,
        walls: [...walls].map((key) => {
          const { alongX, line, i } = parseEdge(key);
          return moveEdge(alongX, line, i);
        }),
        doors: doors.map((door) => moveEdge(door.alongX, door.line, door.at)),
      },
    },
    rooms: ordered.map(({ info }) => info),
    shift,
    addedDoors: doors.length - before,
  };
}

function boundsOf(cells: Map<string, number>): Rect {
  let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const key of cells.keys()) {
    const { x, z } = parseCell(key);
    x0 = Math.min(x0, x);
    z0 = Math.min(z0, z);
    x1 = Math.max(x1, x);
    z1 = Math.max(z1, z);
  }
  return { x: x0, z: z0, w: x1 - x0 + 1, h: z1 - z0 + 1 };
}

/** Связан ли весь пол (стены не в счёт). */
function onePiece(cells: Map<string, number>) {
  return findRegions(cells, new Set()).length === 1;
}

function findRegions(cells: Map<string, number>, barriers: Set<string>): string[][] {
  const left = new Set(cells.keys());
  const regions: string[][] = [];
  while (left.size > 0) {
    const start = left.values().next().value!;
    left.delete(start);
    const region = [start];
    for (let k = 0; k < region.length; k++) {
      const { x, z } = parseCell(region[k]!);
      for (const [dx, dz] of NEIGHBOURS) {
        const next = cellKey(x + dx, z + dz);
        const barrier = dx === 0 ? edgeKey(true, Math.max(z, z + dz), x) : edgeKey(false, Math.max(x, x + dx), z);
        if (!left.has(next) || barriers.has(barrier)) continue;
        left.delete(next);
        region.push(next);
      }
    }
    regions.push(region);
  }
  return regions;
}

/**
 * Чьи это комнаты. Комната узнаёт себя по клеткам: если её разделили, имя остаётся за большей частью,
 * если объединили — за той, от которой больше. Новая берёт отделку комнаты, из которой выросла (или соседней), и свободное имя.
 */
function matchRooms(regions: string[][], cells: Map<string, number>, room: RoomConfig) {
  const counted = regions.map((region) => {
    const counts = new Map<number, number>();
    for (const key of region) {
      const old = cells.get(key)!;
      if (old >= 0) counts.set(old, (counts.get(old) ?? 0) + 1);
    }
    return { region, shares: [...counts].sort((a, b) => b[1] - a[1]) };
  });
  // Кто первый узнаёт прежнюю комнату — тот, в ком её больше.
  const claims = counted.flatMap((item) => item.shares.map(([old, share]) => ({ item, old, share }))).sort((a, b) => b.share - a.share);
  const owner = new Map<(typeof counted)[number], number>();
  const used = new Set<number>();
  for (const { item, old } of claims) {
    if (owner.has(item) || used.has(old)) continue;
    owner.set(item, old);
    used.add(old);
  }
  const names = new Set([...used].map((old) => roomName(room, old)));
  /** Чья отделка, если комната новая: откуда вырезали, иначе — соседа за стеной, иначе — первой комнаты. */
  const parentOf = (item: (typeof counted)[number]) => {
    if (item.shares[0]) return item.shares[0][0];
    for (const key of item.region) {
      const { x, z } = parseCell(key);
      for (const [dx, dz] of NEIGHBOURS) {
        const old = cells.get(cellKey(x + dx, z + dz));
        if (old !== undefined && old >= 0) return old;
      }
    }
    return 0;
  };
  return counted
    .sort((a, b) => (owner.get(a) ?? Infinity) - (owner.get(b) ?? Infinity) || b.region.length - a.region.length)
    .map((item) => {
      const old = owner.get(item);
      let name = old === undefined ? undefined : roomName(room, old);
      if (!name) {
        name = DEFAULT_NAMES.find((candidate) => !names.has(candidate)) ?? 'Комната';
        names.add(name);
      }
      return { region: item.region, info: { name, ...roomSurfaces(room, old ?? parentOf(item)) } satisfies HouseRoom };
    });
}

/** Соединить комнаты дверями; false — не получилось. Новая дверь встаёт у середины стены, по возможности не напротив мебели. */
function connect(count: number, regionOf: Map<string, number>, walls: Set<string>, doors: WorkDoor[], taken: Set<string>, autoDoors: boolean) {
  const group = Array.from({ length: count }, (_, i) => i);
  const join = (a: number, b: number) => {
    const [from, to] = [group[b]!, group[a]!];
    group.forEach((value, k) => value === from && (group[k] = to));
  };
  const sides = (alongX: boolean, line: number, i: number) => edgeSides(alongX, line, i).map((c) => regionOf.get(cellKey(c.x, c.z))!) as [number, number];
  for (const door of doors) {
    for (let k = 0; k < DOOR_WIDTH; k++) {
      const [p, q] = sides(door.alongX, door.line, door.at + k);
      join(p, q);
    }
  }
  const single = () => group.every((value) => value === group[0]);
  if (single()) return true;
  if (!autoDoors) return false;

  // Все места для проёма: две соседние границы со стеной между одной и той же парой комнат.
  const spots: (WorkDoor & { pair: [number, number]; run: number; busy: boolean; fromMiddle: number })[] = [];
  const done = new Set<string>();
  for (const key of walls) {
    if (done.has(key)) continue;
    const { alongX, line, i } = parseEdge(key);
    const [p, q] = sides(alongX, line, i);
    const same = (k: number) => {
      if (!walls.has(edgeKey(alongX, line, k))) return false;
      const [a, b] = sides(alongX, line, k);
      return a === p && b === q;
    };
    let from = i;
    while (same(from - 1)) from--;
    let to = i + 1;
    while (same(to)) to++;
    for (let k = from; k < to; k++) done.add(edgeKey(alongX, line, k));
    if (p === q) continue;
    for (let at = from; at + DOOR_WIDTH <= to; at++) {
      const busy = Array.from({ length: DOOR_WIDTH }, (_, k) => edgeSides(alongX, line, at + k)).flat().some((c) => taken.has(cellKey(c.x, c.z)));
      spots.push({ alongX, line, at, pair: [p, q], run: to - from, busy, fromMiddle: Math.abs(at + DOOR_WIDTH / 2 - (from + to) / 2) });
    }
  }
  spots.sort((a, b) => Number(a.busy) - Number(b.busy) || b.run - a.run || a.fromMiddle - b.fromMiddle);
  for (const { alongX, line, at, pair } of spots) {
    if (group[pair[0]] === group[pair[1]]) continue;
    const door = { alongX, line, at };
    for (const key of doorEdges(door)) walls.delete(key);
    doors.push(door);
    join(pair[0], pair[1]);
  }
  return single();
}
