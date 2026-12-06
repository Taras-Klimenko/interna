import type { GridPos, GridSize, ObjectDef, PlacedObject } from '@interna/shared';
import { houseOf } from '../scene/roomPlan';
import { activeLevel, allObjects, characterLevel, levelView, levelsOf } from '../scene/levels';
import { planRoute, startRoute } from '../character/route';
import { CATALOG } from '../catalog/catalog';
import { buildOccupancy, findPath, isWalkable, type Occupancy } from '../character/pathfinding';
import { cellCenter, footprintCenter, rotatedFootprint } from '../scene/grid';
import { useWorldStore } from '../store/worldStore';
import { useCharacterStore } from '../store/characterStore';
import { useInteractionStore } from '../store/interactionStore';
import { pause, playTrack, resume, useMusicStore } from '../audio/player';
import { playerCanReach } from '../scene/player';
import { leaveThroughDoor } from './walks';

/**
 * Что персонаж умеет делать с предметами. Их же (через сервер) выбирает модель в разговоре:
 * см. apps/server/src/chat/tools.ts.
 */
export type ActionId = 'lightOn' | 'lightOff' | 'water' | 'musicOn' | 'musicOff' | 'visit' | 'takeBook' | 'leave';

interface ActionDef {
  /** Анимация у предмета. Эффект применяется, когда она доиграет; null — без анимации, сразу. */
  clip: string | null;
  /** Что делает персонаж — для подписи в карточке предмета: пока идёт и когда уже на месте. */
  going: string;
  doing: string;
  /** arg — уточнение дела: название трека, название книги. */
  apply: (objectId: string, arg?: string) => void;
}

export const ACTIONS: Record<ActionId, ActionDef> = {
  lightOn: {
    clip: 'Interact',
    going: 'идёт включить свет',
    doing: 'включает свет',
    apply: (id) => useWorldStore.getState().setLight(id, true),
  },
  lightOff: {
    clip: 'Interact',
    going: 'идёт выключить свет',
    doing: 'выключает свет',
    apply: (id) => useWorldStore.getState().setLight(id, false),
  },
  water: {
    clip: 'Farm_Watering',
    going: 'идёт поливать',
    doing: 'поливает',
    apply: (id) => useWorldStore.getState().water(id),
  },
  musicOn: {
    clip: 'Interact',
    going: 'идёт включить музыку',
    doing: 'включает музыку',
    apply: (id, title) => {
      const track = title && playlistOf(id).find((item) => item.title === title);
      void (track ? playTrack(id, track.id) : resume(id));
    },
  },
  musicOff: {
    clip: 'Interact',
    going: 'идёт выключить музыку',
    doing: 'выключает музыку',
    apply: (id) => {
      if (useMusicStore.getState().speakerId === id) pause();
    },
  },
  visit: {
    clip: null,
    going: 'идёт сюда',
    doing: 'рядом',
    apply: () => undefined,
  },
  leave: {
    clip: null,
    going: 'идёт к двери',
    doing: 'выходит',
    apply: () => leaveThroughDoor(),
  },
  takeBook: {
    clip: 'PickUp_Table',
    going: 'идёт за книгой',
    doing: 'берёт книгу',
    apply: (_, title) => {
      if (!title) return;
      const name = useWorldStore.getState().world.character.name;
      useInteractionStore.getState().notify(`${name} берёт с полки «${title}»`);
    },
  },
};

function playlistOf(objectId: string) {
  return allObjects(useWorldStore.getState().world).find((o) => o.id === objectId)?.state.media?.playlist ?? [];
}

/** Есть ли у предмета что-то, кроме «просто стоять»: такие предметы открывают карточку по клику. */
export function hasInteractions(def: ObjectDef) {
  return def.components.some(
    (c) =>
      c.type === 'light' ||
      c.type === 'needs' ||
      c.type === 'media' ||
      c.type === 'display' ||
      c.type === 'entrance' ||
      (c.type === 'container' && c.accepts === 'book'),
  );
}

/** Сколько книг помещается в предмет, или null, если книги в него не ставят. */
export function bookCapacity(def: ObjectDef): number | null {
  for (const c of def.components) if (c.type === 'container' && c.accepts === 'book') return c.capacity;
  return null;
}

/** Подход не спереди — чуть «дороже»: к шкафу лучше подойти лицом к полкам, даже если сбоку на шаг ближе. */
const SIDE_PENALTY = 2;

/**
 * Клетка рядом с предметом, куда персонажу встать, и путь до неё.
 * Берём соседние по стороне клетки (не по диагонали), выбираем ближайшую по пути, предпочитая переднюю сторону.
 * null — подойти нельзя (предмет со всех сторон заставлен).
 */
export function planApproach(
  object: PlacedObject,
  roomSize: GridSize,
  blocked: Occupancy,
  start: GridPos,
): { cells: GridPos[]; target: GridPos } | null {
  const def = CATALOG[object.defId];
  if (!def) return null;
  const fp = rotatedFootprint(def.footprint, object.rotation);
  const { x, z } = object.pos;

  // Модель при повороте 0 смотрит в +z; поворот идёт по часовой стрелке (если смотреть сверху).
  const front = { 0: '+z', 90: '-x', 180: '-z', 270: '+x' }[object.rotation];
  /** cell — где встать, next — клетка предмета рядом с ней. */
  const candidates: { cell: GridPos; next: GridPos; side: string }[] = [];
  for (let dx = 0; dx < fp.w; dx++) {
    candidates.push({ cell: { x: x + dx, z: z - 1 }, next: { x: x + dx, z }, side: '-z' });
    candidates.push({ cell: { x: x + dx, z: z + fp.h }, next: { x: x + dx, z: z + fp.h - 1 }, side: '+z' });
  }
  for (let dz = 0; dz < fp.h; dz++) {
    candidates.push({ cell: { x: x - 1, z: z + dz }, next: { x, z: z + dz }, side: '-x' });
    candidates.push({ cell: { x: x + fp.w, z: z + dz }, next: { x: x + fp.w - 1, z: z + dz }, side: '+x' });
  }

  let best: { cells: GridPos[]; target: GridPos; score: number } | null = null;
  for (const { cell, next, side } of candidates) {
    if (cell.x < 0 || cell.z < 0 || cell.x >= roomSize.w || cell.z >= roomSize.h) continue;
    if (!isWalkable(blocked, cell)) continue;
    // Клетка за стеной — не «рядом с предметом».
    if (blocked.house.roomAt(cell.x, cell.z) !== blocked.house.roomAt(x, z) || blocked.house.wallBetween(cell.x, cell.z, next.x, next.z)) continue;
    const cells = findPath(blocked, start, cell);
    if (!cells) continue;
    const score = pathLength(start, cells) + (side === front ? 0 : SIDE_PENALTY);
    if (!best || score < best.score) best = { cells, target: cell, score };
  }
  return best && { cells: best.cells, target: best.target };
}

function pathLength(start: GridPos, cells: GridPos[]) {
  let length = 0;
  let prev = start;
  for (const cell of cells) {
    length += Math.hypot(cell.x - prev.x, cell.z - prev.z);
    prev = cell;
  }
  return length;
}

export interface PlannedAction {
  objectId: string;
  action: ActionId;
  arg?: string;
  /** Вместо предмета — просто пройти в комнату с этим номером (на этаже level, по умолчанию — открытом). */
  room?: number;
  level?: number;
}

/** Дела, которые персонаж выполнит следом за текущим (несколько просьб в одном ответе в разговоре). */
const queue: PlannedAction[] = [];
/** Дело завершилось своим чередом, а не было отменено. */
let completing = false;

/**
 * Попросить персонажа сделать что-то с предметом: он подходит, поворачивается к предмету и играет анимацию.
 * Если подойти нельзя — делаем сразу, чтобы кнопка не «молчала». А если вы сами (от первого лица)
 * стоите рядом с предметом — делаете сами. Новая просьба отменяет очередь дел из разговора.
 */
export function requestAction(objectId: string, action: ActionId) {
  queue.length = 0;
  startAction({ objectId, action }, false);
}

/**
 * Дело, которое персонаж выбрал сам в разговоре: делает он, даже если вы стоите рядом, а если уже занят —
 * встаёт в очередь.
 */
export function enqueueCharacterAction(planned: PlannedAction) {
  const { task, target } = useCharacterStore.getState();
  if (task || target) queue.push(planned);
  else startAction(planned, true);
}

/** Пройти в комнату: ближайшая к её середине клетка, до которой можно дойти. Комната может быть и на другом этаже. */
function startWalkToRoom(index: number, level: number) {
  const { world } = useWorldStore.getState();
  const view = levelView(world, level);
  const house = view && houseOf(view.room);
  const room = house?.rooms[index];
  if (!view || !house || !room) return runNext();
  const blocked = buildOccupancy(view.room, view.objects);
  const middle = { x: room.x + (room.w - 1) / 2, z: room.z + (room.h - 1) / 2 };
  const cells: GridPos[] = [];
  for (let z = room.z; z < room.z + room.h; z++) for (let x = room.x; x < room.x + room.w; x++) if (house.roomAt(x, z) === index) cells.push({ x, z });
  cells.sort((a, b) => Math.hypot(a.x - middle.x, a.z - middle.z) - Math.hypot(b.x - middle.x, b.z - middle.z));
  const visible = characterLevel(world) === level && level === activeLevel(world);
  for (const goal of cells) {
    if (!isWalkable(blocked, goal)) continue;
    // Уже там — поворачиваться и идти некуда.
    const task = { objectId: '', action: 'visit' as const, face: cellCenter(goal, view.room.size) };
    if (visible) {
      const path = findPath(blocked, world.character.pos, goal);
      if (!path) continue;
      useCharacterStore.getState().walkForTask(path, goal, task);
      return;
    }
    // Другой этаж (или персонаж не на открытом): по лестнице, невидимая часть пути — сразу.
    const legs = planRoute(world, { level: characterLevel(world), pos: world.character.pos }, level, (from, occupancy) => {
      const path = findPath(occupancy, from, goal);
      return path && { cells: path, target: goal };
    });
    if (!legs) continue;
    startRoute(legs, task);
    return;
  }
  runNext();
}

/** Предмет и этаж, на котором он стоит. */
function findObject(id: string) {
  for (const view of levelsOf(useWorldStore.getState().world)) {
    const object = view.objects.find((o) => o.id === id);
    if (object) return { object, view };
  }
  return null;
}

function startAction({ objectId, action, arg, room, level }: PlannedAction, byCharacter: boolean) {
  const { world } = useWorldStore.getState();
  if (room !== undefined) return startWalkToRoom(room, level ?? activeLevel(world));
  const found = findObject(objectId);
  const def = found && CATALOG[found.object.defId];
  if (!found || !def) return runNext();
  const { object, view } = found;
  const open = view.level === activeLevel(world);

  // От первого лица вы стоите рядом с предметом — делаете сами, сразу.
  if (!byCharacter && open && playerCanReach(object, world.room)) {
    ACTIONS[action].apply(objectId, arg);
    return;
  }

  const face = footprintCenter(object.pos, rotatedFootprint(def.footprint, object.rotation), view.room.size);
  // Предмет не там, где персонаж (или их этаж не открыт): по лестнице и к предмету — невидимые куски пути сразу.
  if (characterLevel(world) !== view.level || !open) {
    const legs = planRoute(world, { level: characterLevel(world), pos: world.character.pos }, view.level, (from, occupancy) =>
      planApproach(object, view.room.size, occupancy, from),
    );
    if (legs) {
      startRoute(legs, { objectId, action, face, arg });
      return;
    }
  }

  const blocked = buildOccupancy(world.room, world.objects);
  const plan = characterLevel(world) === view.level && open ? planApproach(object, world.room.size, blocked, world.character.pos) : null;
  if (!plan) {
    ACTIONS[action].apply(objectId, arg);
    if (action !== 'visit' && action !== 'leave') useInteractionStore.getState().notify('Персонажу не подойти — сделано без него');
    return runNext();
  }
  useCharacterStore.getState().walkForTask(plan.cells, plan.target, { objectId, action, face, arg });
}

function runNext() {
  const next = queue.shift();
  if (next) startAction(next, true);
}

/** Анимация дела доиграла (или дело без анимации — персонаж дошёл): применяем эффект, если предмет ещё на месте. */
export function completeTask() {
  const { task } = useCharacterStore.getState();
  if (!task) return;
  completing = true;
  useCharacterStore.getState().cancelTask();
  completing = false;
  if (allObjects(useWorldStore.getState().world).some((o) => o.id === task.objectId)) ACTIONS[task.action].apply(task.objectId, task.arg);
  runNext();
}

// Дело отменили (клик по полу, режим расстановки) — очередь из разговора тоже отменяется.
useCharacterStore.subscribe((state, previous) => {
  if (previous.task && !state.task && !completing) queue.length = 0;
});
