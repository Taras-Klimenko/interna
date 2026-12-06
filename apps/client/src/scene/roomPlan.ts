import type { GridPos, GridSize, Rotation, RoomConfig, RoomLayout, RoomShape } from '@interna/shared';

/**
 * План дома: какие клетки — пол (прямоугольник size минус вырез shape) и на какие комнаты он поделён (layout).
 * Всё остальное — стены, двери, контур пола, где можно ходить и что на какой стене висит — вычисляется отсюда, а не хранится.
 */
export type RoomPlan = Pick<RoomConfig, 'size' | 'shape' | 'layout' | 'custom' | 'stairs'>;

/** Стороны дома в клетках (клетка — полметра): от 3 до 12 метров. */
export const MIN_SIDE = 6;
export const MAX_SIDE = 24;
/** Уже этого комната в планировке быть не может (2,5 м). */
export const MIN_ROOM = 5;
/** Ширина дверного проёма в клетках. */
export const DOOR_WIDTH = 2;
/** Толщина стены между комнатами в метрах; по половине — с каждой стороны от границы клеток. */
export const INNER_WALL = 0.1;
/** Комната по умолчанию — 5 × 5 м: под неё сделаны шаблоны. */
export const DEFAULT_SIZE: GridSize = { w: 10, h: 10 };
/** Уже этого «рукав» комнаты быть не может: в нём должны помещаться мебель и проход. */
const MIN_ARM = 4;
/** Мельче этого вырез делать незачем. */
const MIN_CUT = 2;

export interface CellRect extends GridPos, GridSize {}

/** Сторона, из которой вырезаем: 0 — передняя (к вам в начале), 1 — левая, 2 — задняя, 3 — правая. */
const alongX = (turn: RoomShape['turn']) => turn === 0 || turn === 2;

/** Насколько большим может быть вырез в комнате такого размера: w — вдоль стороны, h — в глубину. */
export function cutLimits(size: GridSize, shape: Pick<RoomShape, 'kind' | 'turn'>): { w: number; h: number } {
  // У Г-образной вырез — угол: w всегда по x, h по z.
  const along = shape.kind === 'l' || alongX(shape.turn) ? size.w : size.h;
  const deep = shape.kind === 'l' || alongX(shape.turn) ? size.h : size.w;
  const w = shape.kind === 'l' ? along - MIN_ARM : shape.kind === 't' ? Math.floor((along - MIN_ARM) / 2) : along - 2 * MIN_ARM;
  return { w, h: deep - MIN_ARM };
}

/** Помещается ли вообще такая форма в комнату такого размера. */
export function shapeFits(size: GridSize, shape: Pick<RoomShape, 'kind' | 'turn'>) {
  const limits = cutLimits(size, shape);
  return limits.w >= MIN_CUT && limits.h >= MIN_CUT;
}

/** Вырез в допустимых пределах; undefined — форма не помещается, комната остаётся прямоугольной. */
export function clampShape(size: GridSize, shape: RoomShape | undefined): RoomShape | undefined {
  if (!shape || !shapeFits(size, shape)) return undefined;
  const limits = cutLimits(size, shape);
  const clamp = (value: number, max: number) => Math.min(Math.max(value, MIN_CUT), max);
  return { ...shape, cutW: clamp(shape.cutW, limits.w), cutH: clamp(shape.cutH, limits.h) };
}

/** Вырез по умолчанию — около 40% стороны. */
export function defaultShape(size: GridSize, kind: RoomShape['kind'], turn: RoomShape['turn'] = 0): RoomShape | undefined {
  const limits = cutLimits(size, { kind, turn });
  const part = kind === 't' ? 0.3 : 0.4;
  const along = kind === 'l' || alongX(turn) ? size.w : size.h;
  const deep = kind === 'l' || alongX(turn) ? size.h : size.w;
  return clampShape(size, { kind, turn, cutW: Math.min(limits.w, Math.round(along * part)), cutH: Math.min(limits.h, Math.round(deep * 0.4)) });
}

/** Прямоугольники клеток, которых в комнате нет. */
export function cutRects({ size, shape }: RoomPlan): CellRect[] {
  if (!shape) return [];
  const { kind, turn, cutW, cutH } = shape;
  const { w, h } = size;
  if (kind === 'l') {
    // Угол: 0 — правый передний, 1 — левый передний, 2 — левый задний, 3 — правый задний.
    const left = turn === 1 || turn === 2;
    const back = turn === 2 || turn === 3;
    return [{ x: left ? 0 : w - cutW, z: back ? 0 : h - cutH, w: cutW, h: cutH }];
  }
  const length = alongX(turn) ? w : h;
  // Т — два угла у одной стороны, П — ниша посередине стороны.
  const starts = kind === 't' ? [0, length - cutW] : [Math.floor((length - cutW) / 2)];
  return starts.map((at) => {
    if (turn === 0) return { x: at, z: h - cutH, w: cutW, h: cutH };
    if (turn === 2) return { x: at, z: 0, w: cutW, h: cutH };
    if (turn === 1) return { x: 0, z: at, w: cutH, h: cutW };
    return { x: w - cutH, z: at, w: cutH, h: cutW };
  });
}

// --- Планировки --------------------------------------------------------------------------------------------

export type LayoutKind = RoomLayout['kind'];
export const LAYOUT_KINDS: LayoutKind[] = ['cols', 'rows', 'three', 'back', 'four'];
export const LAYOUT_LABELS: Record<LayoutKind, string> = {
  cols: 'Две рядом',
  rows: 'Одна за другой',
  three: 'Одна и две справа',
  back: 'Две и одна спереди',
  four: 'Четыре',
};
const ROOM_COUNT: Record<LayoutKind, number> = { cols: 2, rows: 2, three: 3, back: 3, four: 4 };
/** Между какими комнатами двери — в первую очередь; если из-за выреза они не соседи, проходы найдутся другие. */
const DOOR_PAIRS: Record<LayoutKind, [number, number][]> = {
  cols: [[0, 1]],
  rows: [[0, 1]],
  three: [[0, 1], [0, 2]],
  back: [[0, 2], [1, 2]],
  four: [[0, 1], [0, 2], [2, 3]],
};

export const roomCount = (plan: RoomPlan) => plan.custom?.count ?? (plan.layout ? ROOM_COUNT[plan.layout.kind] : 1);

/** Вдоль какой стороны дома ходят перегородки a и b (нет — второй перегородки нет). */
export function splitAxes(kind: LayoutKind): { a: 'w' | 'h'; b?: 'w' | 'h' } {
  if (kind === 'cols') return { a: 'w' };
  if (kind === 'rows') return { a: 'h' };
  return kind === 'back' ? { a: 'h', b: 'w' } : { a: 'w', b: 'h' };
}

/** В какой комнате клетка пола. */
function roomIndex({ kind, a, b }: RoomLayout, x: number, z: number) {
  switch (kind) {
    case 'cols':
      return x < a ? 0 : 1;
    case 'rows':
      return z < a ? 0 : 1;
    case 'three':
      return x < a ? 0 : z < b ? 1 : 2;
    case 'back':
      return z >= a ? 2 : x < b ? 0 : 1;
    case 'four':
      return (z < b ? 0 : 2) + (x < a ? 0 : 1);
  }
}

/** Перегородки в допустимых пределах; undefined — дом слишком мал для такой планировки. */
export function clampLayout(size: GridSize, layout: RoomLayout | undefined): RoomLayout | undefined {
  if (!layout) return undefined;
  const axes = splitAxes(layout.kind);
  if (size[axes.a] < MIN_ROOM * 2 || (axes.b && size[axes.b] < MIN_ROOM * 2)) return undefined;
  const clamp = (value: number, side: number) => Math.min(Math.max(value, MIN_ROOM), side - MIN_ROOM);
  return { ...layout, a: clamp(layout.a, size[axes.a]), b: axes.b ? clamp(layout.b, size[axes.b]) : layout.b };
}

/** Сколько клеток пристраиваем к дому под новые комнаты: 4 метра. */
const EXTENSION = 8;

/**
 * Новая планировка: нынешний дом целиком становится комнатой 0, а новые пристраиваются справа и спереди.
 * Если уже некуда расти — комнаты делят то место, что есть.
 */
export function addLayout(size: GridSize, kind: LayoutKind): { size: GridSize; layout: RoomLayout } | null {
  const axes = splitAxes(kind);
  const grow = (side: 'w' | 'h') => Math.min(MAX_SIDE, size[side] + EXTENSION);
  const next = { ...size, [axes.a]: grow(axes.a) };
  // У three перегородка b делит пристройку пополам, дом по ней не растёт; у остальных — пристраиваем и по ней.
  if (axes.b && kind !== 'three') next[axes.b] = grow(axes.b);
  if (kind === 'three') next.h = Math.max(next.h, MIN_ROOM * 2);
  const b = !axes.b ? 0 : kind === 'three' ? Math.floor(next.h / 2) : size[axes.b];
  const layout = clampLayout(next, { kind, a: size[axes.a], b });
  return layout ? { size: next, layout } : null;
}

// --- Дом: комнаты, стены и двери ------------------------------------------------------------------------------

export interface Door {
  /** Номера комнат по обе стороны. */
  rooms: [number, number];
  /** Как дверь записана в layout.doors. */
  key: string;
  /** Стена идёт вдоль x (дверь ведёт по z) или вдоль z. */
  alongX: boolean;
  /** Линия стены: граница перед клеткой с этим номером. */
  line: number;
  /** Первая клетка проёма вдоль стены и где ещё он может быть. */
  at: number;
  spots: number[];
}

/** Кусок стены между комнатами без дверей: линия и от какой до какой клетки (в клетках). */
export interface InnerLine {
  alongX: boolean;
  line: number;
  from: number;
  to: number;
}

export interface House {
  plan: RoomPlan;
  isFloor: (x: number, z: number) => boolean;
  /** Номер комнаты или −1, если это не пол. */
  roomAt: (x: number, z: number) => number;
  /** Есть ли стена между соседними (по стороне) клетками пола. */
  wallBetween: (ax: number, az: number, bx: number, bz: number) => boolean;
  /** Проём ли двери между соседними клетками. */
  openingBetween: (ax: number, az: number, bx: number, bz: number) => boolean;
  doors: Door[];
  /** Клетки у проёмов и лестниц: мебель сюда не ставится, иначе не пройти. */
  atDoor: (x: number, z: number) => boolean;
  /** Проём над лестницей с этажа ниже. */
  wellAt: (x: number, z: number) => boolean;
  /** Из этой клетки площадки — прямо в проём (там перил нет). */
  openToWell: (ax: number, az: number, bx: number, bz: number) => boolean;
  innerLines: InnerLine[];
  /** Габариты комнат (у комнаты с вырезом — вместе с ним) и сколько в них клеток. */
  rooms: { x: number; z: number; w: number; h: number; cells: number }[];
}

/** Дом считается один раз на план: проверок «можно ли сюда поставить» за одно движение бывают тысячи. */
const houses = new Map<string, House>();
const HOUSE_CACHE = 64;

const planKey = ({ size, shape, layout, custom, stairs }: RoomPlan) =>
  (stairs ? `${JSON.stringify(stairs)}|` : '') +
  (custom?.id ??
  `${size.w}x${size.h}|${shape ? `${shape.kind}${shape.turn}:${shape.cutW}:${shape.cutH}` : ''}|${layout ? `${layout.kind}:${layout.a}:${layout.b}:${layout.doors ? JSON.stringify(layout.doors) : ''}` : ''}`);

export function houseOf(plan: RoomPlan): House {
  const key = planKey(plan);
  let house = houses.get(key);
  if (!house) {
    // Копия: план мог прийти черновиком стора (immer), который скоро станет недоступен.
    house = buildHouse(JSON.parse(JSON.stringify({ size: plan.size, shape: plan.shape, layout: plan.layout, custom: plan.custom, stairs: plan.stairs })) as RoomPlan);
    if (houses.size >= HOUSE_CACHE) houses.delete(houses.keys().next().value!);
    houses.set(key, house);
  }
  return house;
}

/** Граница двух соседних клеток — место для куска стены: alongX — стена вдоль x. */
export const edgeKey = (alongX: boolean, line: number, i: number) => `${alongX ? 'x' : 'z'}:${line}:${i}`;

export function parseEdge(key: string) {
  const [axis, line, i] = key.split(':');
  return { alongX: axis === 'x', line: Number(line), i: Number(i) };
}

/** Клетки по обе стороны границы. */
export const edgeSides = (alongX: boolean, line: number, i: number): [GridPos, GridPos] =>
  alongX
    ? [
        { x: i, z: line - 1 },
        { x: i, z: line },
      ]
    : [
        { x: line - 1, z: i },
        { x: line, z: i },
      ];

function buildHouse(plan: RoomPlan): House {
  const { size, layout, custom } = plan;
  const cuts = cutRects(plan);
  const grid = new Int8Array(size.w * size.h).fill(-1);
  for (let z = 0; z < size.h; z++) {
    for (let x = 0; x < size.w; x++) {
      if (cuts.some((c) => x >= c.x && x < c.x + c.w && z >= c.z && z < c.z + c.h)) continue;
      const letter = custom ? (custom.cells[z]?.[x] ?? '.') : '';
      if (letter === '.') continue;
      grid[z * size.w + x] = custom ? letter.charCodeAt(0) - 97 : layout ? roomIndex(layout, x, z) : 0;
    }
  }
  // Проёмы над лестницами снизу — не пол; из площадки в проём перил нет: там спускаются.
  const wells = new Set<string>();
  const openToWell = new Set<string>();
  for (const well of plan.stairs?.wells ?? []) {
    for (let z = well.z; z < well.z + well.h; z++) {
      for (let x = well.x; x < well.x + well.w; x++) {
        if (x < 0 || z < 0 || x >= size.w || z >= size.h) continue;
        grid[z * size.w + x] = -1;
        wells.add(`${x}:${z}`);
      }
    }
    const { landing } = well;
    for (let z = landing.z; z < landing.z + landing.h; z++) {
      for (let x = landing.x; x < landing.x + landing.w; x++) {
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const [wx, wz] = [x + dx, z + dz];
          if (wx >= well.x && wz >= well.z && wx < well.x + well.w && wz < well.z + well.h) openToWell.add(`${x}:${z}>${wx}:${wz}`);
        }
      }
    }
  }
  const roomAt = (x: number, z: number) => (x < 0 || z < 0 || x >= size.w || z >= size.h ? -1 : grid[z * size.w + x]!);
  const isFloor = (x: number, z: number) => roomAt(x, z) >= 0;

  const rooms = Array.from({ length: roomCount(plan) }, (_, index) => {
    let [x0, z0, x1, z1, cells] = [size.w, size.h, -1, -1, 0];
    for (let z = 0; z < size.h; z++) {
      for (let x = 0; x < size.w; x++) {
        if (roomAt(x, z) !== index) continue;
        cells++;
        x0 = Math.min(x0, x);
        z0 = Math.min(z0, z);
        x1 = Math.max(x1, x);
        z1 = Math.max(z1, z);
      }
    }
    return cells ? { x: x0, z: z0, w: x1 - x0 + 1, h: z1 - z0 + 1, cells } : { x: 0, z: 0, w: 0, h: 0, cells: 0 };
  });

  // Общие стены комнат: прямые куски, где по разные стороны — разные комнаты.
  const shared: (InnerLine & { pair: [number, number] })[] = [];
  for (const alongX of [true, false]) {
    const lines = alongX ? size.h : size.w;
    const length = alongX ? size.w : size.h;
    for (let line = 1; line < lines; line++) {
      let run: (InnerLine & { pair: [number, number] }) | null = null;
      for (let i = 0; i < length; i++) {
        const p = alongX ? roomAt(i, line - 1) : roomAt(line - 1, i);
        const q = alongX ? roomAt(i, line) : roomAt(line, i);
        if (p < 0 || q < 0 || p === q) {
          run = null;
          continue;
        }
        const pair: [number, number] = [Math.min(p, q), Math.max(p, q)];
        if (run && run.pair[0] === pair[0] && run.pair[1] === pair[1]) run.to = i + 1;
        else shared.push((run = { alongX, line, from: i, to: i + 1, pair }));
      }
    }
  }

  // Нарисованные двери — как нарисованы; в готовой планировке — по одной между комнатами.
  const doors: Door[] = custom
    ? custom.doors.map((key) => {
        const { alongX, line, i } = parseEdge(key);
        const [p, q] = edgeSides(alongX, line, i).map((cell) => roomAt(cell.x, cell.z)) as [number, number];
        return { rooms: [Math.min(p, q), Math.max(p, q)], key, alongX, line, at: i, spots: [i] };
      })
    : layout
      ? placeDoors(layout, rooms.length, shared)
      : [];
  const openings = new Set<string>();
  const nearDoor = new Set<string>();
  for (const door of doors) {
    for (let i = door.at; i < door.at + DOOR_WIDTH; i++) {
      openings.add(edgeKey(door.alongX, door.line, i));
      for (const side of [door.line - 1, door.line]) nearDoor.add(door.alongX ? `${i}:${side}` : `${side}:${i}`);
    }
  }
  // Все стены внутри дома, без проёмов.
  const walls = new Set(custom ? custom.walls : shared.flatMap(({ alongX, line, from, to }) => Array.from({ length: to - from }, (_, k) => edgeKey(alongX, line, from + k))));
  for (const key of openings) walls.delete(key);
  const between = (ax: number, az: number, bx: number, bz: number) => (ax === bx ? edgeKey(true, Math.max(az, bz), ax) : edgeKey(false, Math.max(ax, bx), az));
  const wallBetween = (ax: number, az: number, bx: number, bz: number) => walls.size > 0 && walls.has(between(ax, az, bx, bz));
  const openingBetween = (ax: number, az: number, bx: number, bz: number) => openings.size > 0 && openings.has(between(ax, az, bx, bz));

  // Прямые куски стен.
  const innerLines: InnerLine[] = [];
  for (const alongX of [true, false]) {
    for (let line = 1; line < (alongX ? size.h : size.w); line++) {
      let run: InnerLine | null = null;
      for (let i = 0; i < (alongX ? size.w : size.h); i++) {
        if (!walls.has(edgeKey(alongX, line, i))) run = null;
        else if (run) run.to = i + 1;
        else innerLines.push((run = { alongX, line, from: i, to: i + 1 }));
      }
    }
  }

  // Входы к лестницам и площадки над ними держим свободными, как проходы у дверей.
  for (const rect of [...(plan.stairs?.entries ?? []), ...(plan.stairs?.wells ?? []).map((well) => well.landing)]) {
    for (let z = rect.z; z < rect.z + rect.h; z++) for (let x = rect.x; x < rect.x + rect.w; x++) nearDoor.add(`${x}:${z}`);
  }
  return {
    plan,
    isFloor,
    roomAt,
    wallBetween,
    openingBetween,
    doors,
    atDoor: (x, z) => nearDoor.has(`${x}:${z}`),
    wellAt: (x, z) => wells.has(`${x}:${z}`),
    openToWell: (ax, az, bx, bz) => openToWell.has(`${ax}:${az}>${bx}:${bz}`),
    innerLines,
    rooms,
  };
}

/** Двери: по одной на пару, пока все комнаты не соединены. Сначала — пары из планировки, потом любые соседние. */
function placeDoors(layout: RoomLayout, count: number, shared: (InnerLine & { pair: [number, number] })[]): Door[] {
  const group = Array.from({ length: count }, (_, i) => i);
  const doors: Door[] = [];
  const wanted = [...DOOR_PAIRS[layout.kind], ...shared.map((run) => run.pair)];
  for (const [i, j] of wanted) {
    if (group[i] === group[j]) continue;
    const runs = shared.filter((run) => run.pair[0] === i && run.pair[1] === j && run.to - run.from >= DOOR_WIDTH);
    const run = runs.sort((p, q) => q.to - q.from - (p.to - p.from))[0];
    if (!run) continue;
    const key = `${i}-${j}`;
    const spots = Array.from({ length: run.to - run.from - DOOR_WIDTH + 1 }, (_, k) => run.from + k);
    const wish = layout.doors?.[key] ?? Math.floor((run.from + run.to - DOOR_WIDTH) / 2);
    const at = Math.min(Math.max(wish, spots[0]!), spots.at(-1)!);
    doors.push({ rooms: [i, j], key, alongX: run.alongX, line: run.line, at, spots });
    const merged = group[j]!;
    group.forEach((value, k) => value === merged && (group[k] = group[i]!));
  }
  return doors;
}

/** Годится ли план: все комнаты не крошечные, цельные, и из любой можно пройти в любую. */
export function planValid(plan: RoomPlan) {
  // Нарисованный план проверен при рисовании (editor/customPlan).
  if (plan.custom) return true;
  const house = houseOf(plan);
  if (house.doors.length !== house.rooms.length - 1) return false;
  return house.rooms.every((room, index) => {
    if (room.cells < MIN_ARM * MIN_ARM) return false;
    // Комната — один кусок: обходим её от любой клетки.
    const seen = new Set<string>();
    const stack: GridPos[] = [];
    const visit = (x: number, z: number) => {
      if (house.roomAt(x, z) !== index || seen.has(`${x}:${z}`)) return;
      seen.add(`${x}:${z}`);
      stack.push({ x, z });
    };
    for (let z = room.z; z < room.z + room.h && stack.length === 0; z++) for (let x = room.x; x < room.x + room.w && stack.length === 0; x++) visit(x, z);
    while (stack.length > 0) {
      const { x, z } = stack.pop()!;
      visit(x + 1, z);
      visit(x - 1, z);
      visit(x, z + 1);
      visit(x, z - 1);
    }
    return seen.size === room.cells;
  });
}

/** Функция «эта клетка — пол?». */
export const floorTest = (plan: RoomPlan) => houseOf(plan).isFloor;

/** Сколько клеток пола. */
export const floorCells = (plan: RoomPlan) => houseOf(plan).rooms.reduce((sum, room) => sum + room.cells, 0);

/** Куда от пола смотреть, чтобы увидеть стену с такой внутренней нормалью (поворот — как у настенных предметов). */
const BEHIND: Record<Rotation, GridPos> = {
  0: { x: 0, z: -1 },
  90: { x: 1, z: 0 },
  180: { x: 0, z: 1 },
  270: { x: -1, z: 0 },
};

/** Какая стена за спиной у предмета в этой клетке с таким поворотом: внешняя, между комнатами или никакой. */
export function wallBehind(house: House, x: number, z: number, rotation: Rotation): 'outer' | 'inner' | 'railing' | null {
  if (!house.isFloor(x, z)) return null;
  const behind = BEHIND[rotation];
  // За клеткой — проём над лестницей: перила, а со стороны площадки — ничего.
  if (house.wellAt(x + behind.x, z + behind.z)) return house.openToWell(x, z, x + behind.x, z + behind.z) ? null : 'railing';
  if (!house.isFloor(x + behind.x, z + behind.z)) return 'outer';
  return house.wallBetween(x, z, x + behind.x, z + behind.z) ? 'inner' : null;
}

/** Комната по ту сторону стены (−1 — улица). */
export const roomBehind = (house: House, x: number, z: number, rotation: Rotation) => house.roomAt(x + BEHIND[rotation].x, z + BEHIND[rotation].z);

/** Столько клеток за стеной она закрывает от камеры диорамы: четыре метра. */
const COVER_DEPTH = 8;

/** Стоит ли за внешней стеной другая часть дома: такая стена загораживает её. У дома из одной комнаты это не важно. */
function coversFloor(house: House, x: number, z: number, rotation: Rotation) {
  if (house.rooms.length < 2) return false;
  const { x: dx, z: dz } = BEHIND[rotation];
  for (let k = 2; k <= COVER_DEPTH; k++) if (house.isFloor(x + dx * k, z + dz * k)) return true;
  return false;
}

/** Сторона стены за спиной у предмета в этой клетке — что о ней нужно, чтобы понять, видна ли она (scene/wallView). */
export function wallSideAt(house: House, x: number, z: number, rotation: Rotation) {
  const other = roomBehind(house, x, z, rotation);
  const railing = house.wellAt(x + BEHIND[rotation].x, z + BEHIND[rotation].z);
  return { rotation, room: house.roomAt(x, z), other, railing, covers: other < 0 && !railing && coversFloor(house, x, z, rotation) };
}

/** Прямой кусок стены: одна её сторона, обращённая в комнату room. */
export interface WallSegment {
  /** Куда смотрит внутрь комнаты — как поворот настенного предмета: 0 — в +z, 90 — в −x, 180 — в −z, 270 — в +x. */
  rotation: Rotation;
  /** Ряд клеток у стены: z для поворотов 0 и 180, x для 90 и 270. */
  row: number;
  /** Клетки вдоль стены: от from до to (не включая). */
  from: number;
  to: number;
  room: number;
  /** Комната за стеной; −1 — внешняя стена. */
  other: number;
  /** Внешняя стена, за которой — другая часть дома (углубление, дворик): стоя, она её загораживает. */
  covers: boolean;
  /** Перила вокруг проёма над лестницей, а не стена. */
  railing: boolean;
  /**
   * Что на концах. Угол комнаты выступает наружу (outer) или внутрь (inner) — там стены подгоняются друг к другу;
   * flat — стена продолжается (другая комната, проём) или упирается в другую.
   */
  start: WallEnd;
  end: WallEnd;
}
export type WallEnd = 'outer' | 'inner' | 'flat';

export const WALL_ROTATIONS: Rotation[] = [0, 270, 90, 180];
const isHorizontal = (rotation: Rotation) => rotation === 0 || rotation === 180;

/** Куски, где подряд идут клетки с одинаковой меткой (null — стены нет). */
function runs<T>(plan: RoomPlan, rotation: Rotation, mark: (x: number, z: number) => T | null, same: (a: T, b: T) => boolean) {
  const result: { row: number; from: number; to: number; mark: T }[] = [];
  const rows = isHorizontal(rotation) ? plan.size.h : plan.size.w;
  const length = isHorizontal(rotation) ? plan.size.w : plan.size.h;
  for (let row = 0; row < rows; row++) {
    let run: { row: number; from: number; to: number; mark: T } | null = null;
    for (let i = 0; i < length; i++) {
      const value = isHorizontal(rotation) ? mark(i, row) : mark(row, i);
      if (value === null) run = null;
      else if (run && same(run.mark, value)) run.to = i + 1;
      else result.push((run = { row, from: i, to: i + 1, mark: value }));
    }
  }
  return result;
}

/** Все стены дома: внешние и обе стороны стен между комнатами. Порядок: задние, левые, правые, передние. */
export function wallSegments(plan: RoomPlan): WallSegment[] {
  const house = houseOf(plan);
  return WALL_ROTATIONS.flatMap((rotation) =>
    runs(
      plan,
      rotation,
      (x, z) => (wallBehind(house, x, z, rotation) ? wallSideAt(house, x, z, rotation) : null),
      (a, b) => a.room === b.room && a.other === b.other && a.covers === b.covers && a.railing === b.railing,
    ).map(({ row, from, to, mark }) => {
      /** Что за концом: last — крайняя клетка стены, next — следующая за ней. */
      const endAt = (lastIndex: number, nextIndex: number): WallEnd => {
        const [last, next] = isHorizontal(rotation)
          ? [{ x: lastIndex, z: row }, { x: nextIndex, z: row }]
          : [{ x: row, z: lastIndex }, { x: row, z: nextIndex }];
        const floor = house.isFloor(next.x, next.z);
        if (mark.other < 0) {
          if (!floor) return 'outer';
          // Стена идёт дальше — уже другой комнаты; иначе за ней пол: угол у выреза.
          return wallBehind(house, next.x, next.z, rotation) === (mark.railing ? 'railing' : 'outer') ? 'flat' : 'inner';
        }
        // Стена между комнатами: упёрлась во внешнюю — просто до неё; в другую такую же — угол комнаты.
        if (!floor) return 'flat';
        // Стена идёт дальше (у другой пары комнат) или дальше проём.
        const past = { x: next.x + BEHIND[rotation].x, z: next.z + BEHIND[rotation].z };
        if (house.wallBetween(next.x, next.z, past.x, past.z) && !house.wallBetween(last.x, last.z, next.x, next.z)) return 'flat';
        if (house.openingBetween(next.x, next.z, past.x, past.z)) return 'flat';
        if (house.wallBetween(last.x, last.z, next.x, next.z)) return 'outer';
        return house.roomAt(past.x, past.z) === mark.room && house.roomAt(next.x, next.z) === mark.room ? 'inner' : 'flat';
      };
      return { ...mark, row, from, to, start: endAt(from, from - 1), end: endAt(to - 1, to) };
    }),
  );
}

/** Проёмы — обе стороны каждой двери: над ними тоже кусок стены. */
export function doorSegments(plan: RoomPlan): WallSegment[] {
  const house = houseOf(plan);
  return house.doors.flatMap((door) => {
    const sides: [Rotation, number][] = door.alongX
      ? [
          [180, door.line - 1],
          [0, door.line],
        ]
      : [
          [90, door.line - 1],
          [270, door.line],
        ];
    return sides.map(([rotation, row]) => {
      const cell = wallCell({ rotation, row }, door.at);
      return {
        rotation,
        row,
        from: door.at,
        to: door.at + DOOR_WIDTH,
        room: house.roomAt(cell.x, cell.z),
        other: roomBehind(house, cell.x, cell.z, rotation),
        covers: false,
        railing: false,
        start: 'flat' as const,
        end: 'flat' as const,
      };
    });
  });
}

/** Клетка у стены: i — номер вдоль неё. */
export function wallCell(segment: Pick<WallSegment, 'rotation' | 'row'>, i: number): GridPos {
  return isHorizontal(segment.rotation) ? { x: i, z: segment.row } : { x: segment.row, z: i };
}

/** Линия стены в клетках: у задней и левой — край клетки со стороны нуля, у передней и правой — дальний. */
export const wallLine = (segment: Pick<WallSegment, 'rotation' | 'row'>) =>
  segment.row + (segment.rotation === 90 || segment.rotation === 180 ? 1 : 0);

/**
 * Контур пола — замкнутая ломаная по углам клеток, отодвинутая наружу на margin клеток (под стены и подставку).
 * Обходим так, чтобы пол был справа: задняя стена слева направо, правая вперёд, передняя назад влево, левая назад.
 * Первая ломаная — внешняя, остальные (у нарисованного плана) — дворики внутри дома.
 */
export function floorOutlines(plan: RoomPlan, margin = 0): { x: number; z: number }[][] {
  const { isFloor } = houseOf(plan);
  const edges = WALL_ROTATIONS.flatMap((rotation) => {
    const out = BEHIND[rotation];
    return runs(plan, rotation, (x, z) => (isFloor(x, z) && !isFloor(x + out.x, z + out.z) ? true : null), () => true).map(({ row, from, to }) => {
      const line = wallLine({ rotation, row });
      const a = isHorizontal(rotation) ? { x: from, z: line } : { x: line, z: from };
      const b = isHorizontal(rotation) ? { x: to, z: line } : { x: line, z: to };
      const forward = rotation === 0 || rotation === 90;
      return { start: forward ? a : b, end: forward ? b : a, out };
    });
  });
  const key = (p: GridPos) => `${p.x}:${p.z}`;
  const byStart = new Map(edges.map((edge) => [key(edge.start), edge]));
  const loops: { x: number; z: number }[][] = [];
  const left = new Set(edges);
  while (left.size > 0) {
    const points: { x: number; z: number }[] = [];
    let edge = left.values().next().value!;
    while (left.delete(edge)) {
      const next = byStart.get(key(edge.end));
      if (!next) break;
      // Угол сдвигается наружу от обеих своих стен.
      points.push({ x: edge.end.x + (edge.out.x + next.out.x) * margin, z: edge.end.z + (edge.out.z + next.out.z) * margin });
      edge = next;
    }
    loops.push(points);
  }
  const area = (points: { x: number; z: number }[]) =>
    Math.abs(points.reduce((sum, p, i) => sum + p.x * points[(i + 1) % points.length]!.z - points[(i + 1) % points.length]!.x * p.z, 0));
  return loops.sort((a, b) => area(b) - area(a));
}

/** Как комнаты зовут, пока их не назвали. */
const ROOM_NAMES: Record<LayoutKind, string[]> = {
  cols: ['Комната', 'Гостиная'],
  rows: ['Комната', 'Гостиная'],
  three: ['Комната', 'Гостиная', 'Кабинет'],
  back: ['Комната', 'Кабинет', 'Гостиная'],
  four: ['Комната', 'Гостиная', 'Кабинет', 'Кухня'],
};

export const roomName = (room: RoomConfig, index: number) => room.rooms?.[index]?.name?.trim() || (room.layout && ROOM_NAMES[room.layout.kind][index]) || 'Комната';

/** Пол и обои комнаты. */
export function roomSurfaces(room: RoomConfig, index: number) {
  // У нарисованного плана отделка записана у каждой комнаты.
  if (index === 0 && !room.custom) return { floor: room.floor, wall: room.wall };
  const own = room.rooms?.[index];
  return { floor: own?.floor ?? room.floor, wall: own?.wall ?? room.wall };
}

/** Форма словами: для панели и для персонажа. */
export const SHAPE_LABELS: Record<RoomShape['kind'] | 'rect', string> = {
  rect: 'Прямоугольная',
  l: 'Г-образная',
  t: 'Т-образная',
  u: 'П-образная',
};
