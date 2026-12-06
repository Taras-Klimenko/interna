import { CELL_SIZE, type GridPos } from '@interna/shared';
import { useCharacterStore, type CharacterTask, type Leg } from '../store/characterStore';
import { useWorldStore } from '../store/worldStore';
import { useUiStore } from '../store/uiStore';
import { activeLevel, characterLevel, levelView } from '../scene/levels';
import { between, isStairs, rectCells, stairsLayout } from '../scene/stairs';
import { buildOccupancy, findPath, type Occupancy } from './pathfinding';
// Взаимный импорт с actions.ts безопасен: друг друга они вызывают только внутри функций.
import { completeTask } from '../interaction/actions';
import type { World } from '@interna/shared';
import { STEPS } from '../scene/StairsModel';
import STAIRS_CLIPS from './stairs.generated.json';

/**
 * Маршруты между этажами: дойти до лестницы, подняться или спуститься, идти дальше. С анимацией персонаж проходит
 * ту часть пути, что на открытом этаже. На другом этаже его не видно, но идёт он столько же времени — клетка за
 * клеткой, а по лестнице — за время её клипа: откроете его этаж посреди пути — он там, куда успел дойти.
 */

/** Скорость ходьбы, м/с (и на сцене, и когда персонажа не видно). */
export const WALK_SPEED = 1.15;
/** Сколько «шагов» стоит лестница при выборе пути: подъём дольше, чем пройти столько же по полу. */
const CLIMB_COST = 8;

const STAIRS_INFO: Partial<Record<string, { duration: number; steps: number }>> = STAIRS_CLIPS;

/** Сколько секунд идёт подъём (или спуск): по ступеням — как клип на сцене, плюс клетка до лестницы и после. */
function climbSeconds(up: boolean) {
  const info = STAIRS_INFO[up ? 'Stairs_Up_Loop' : 'Stairs_Down_Loop'];
  const flight = info ? (STEPS / info.steps) * info.duration : (STEPS * 0.25) / (WALK_SPEED * 0.8);
  return flight + (2 * CELL_SIZE) / (WALK_SPEED * 0.8);
}

/** Шаг маршрута, который персонаж проходит, пока его не видно. */
let offscreen: number | null = null;

/**
 * Сколько пройдено по лестнице (0…1, по длине пути: клетка до лестницы, ступени, клетка после). Сменили этаж посреди
 * подъёма — персонаж продолжает с того же места: и невидимым (тогда доля растёт по времени, since), и снова на сцене.
 */
export const climbProgress: { leg: Leg | null; at: number; since: number | null; seconds: number } = { leg: null, at: 0, since: null, seconds: 1 };

/** Сколько пройдено по этому подъёму; другой подъём — с начала. */
export const climbAt = (leg: Leg) => (climbProgress.leg === leg ? climbProgress.at : 0);

/** Невидимый подъём прервали: запоминаем, докуда он дошёл. */
function freezeClimb() {
  if (climbProgress.since === null) return;
  climbProgress.at = Math.min(1, climbProgress.at + (performance.now() - climbProgress.since) / 1000 / climbProgress.seconds);
  climbProgress.since = null;
}

type Finish = (start: GridPos, occupancy: Occupancy) => { cells: GridPos[]; target: GridPos } | null;

const pathCost = (start: GridPos, cells: GridPos[]) => {
  let total = 0;
  let prev = start;
  for (const cell of cells) {
    total += Math.hypot(cell.x - prev.x, cell.z - prev.z);
    prev = cell;
  }
  return total;
};

function occupancyOf(world: World, level: number) {
  const view = levelView(world, level);
  return view && buildOccupancy(view.room, view.objects);
}

/** Путь с этажа from на этаж level; finish — последний кусок (до клетки или к предмету). null — не дойти. */
export function planRoute(world: World, from: { level: number; pos: GridPos }, level: number, finish: Finish): Leg[] | null {
  const best = search(world, from.level, from.pos, level, finish, new Set());
  return best?.legs ?? null;
}

function search(world: World, level: number, pos: GridPos, goal: number, finish: Finish, seen: Set<number>): { legs: Leg[]; cost: number } | null {
  const occupancy = occupancyOf(world, level);
  if (!occupancy) return null;
  if (level === goal) {
    const last = finish(pos, occupancy);
    return last && { legs: [{ kind: 'walk', level, cells: last.cells, target: last.target }], cost: pathCost(pos, last.cells) };
  }
  seen.add(level);
  const up = goal > level;
  // Вверх — по лестницам этого этажа; вниз — по лестницам этажа ниже, сверху — от их площадок.
  const stairsLevel = up ? level : level - 1;
  const next = up ? level + 1 : level - 1;
  if (seen.has(next)) return null;
  const view = levelView(world, stairsLevel);
  let best: { legs: Leg[]; cost: number } | null = null;
  for (const object of view?.objects ?? []) {
    if (!isStairs(object.defId)) continue;
    const layout = stairsLayout(object);
    const by = between(world, stairsLevel, stairsLevel + 1);
    const entries = rectCells(layout.entry);
    const landings = rectCells(layout.landing).map((c) => ({ x: c.x + by.x, z: c.z + by.z }));
    // Начало и конец подъёма на этом этаже и на следующем — в той же «колее» лестницы.
    const starts = up ? entries : landings;
    const ends = up ? landings : entries;
    for (let i = 0; i < starts.length; i++) {
      const start = starts[i]!;
      const cells = start.x === pos.x && start.z === pos.z ? [] : findPath(occupancy, pos, start);
      if (!cells) continue;
      const rest = search(world, next, ends[i]!, goal, finish, new Set(seen));
      if (!rest) continue;
      const cost = pathCost(pos, cells) + CLIMB_COST + rest.cost;
      if (best && best.cost <= cost) continue;
      best = {
        cost,
        legs: [{ kind: 'walk', level, cells, target: start }, { kind: 'climb', stairsId: object.id, stairsLevel, up, from: start, arrive: ends[i]! }, ...rest.legs],
      };
    }
  }
  return best;
}

/** Подъём виден с обоих этажей: снизу — на ступенях, сверху — в проёме лестницы. */
export const climbSeenFrom = (leg: Extract<Leg, { kind: 'climb' }>, level: number) => level === leg.stairsLevel || level === leg.stairsLevel + 1;

/** Виден ли персонаж сейчас (стоит на открытом этаже или поднимается на него, а вы дома) — тогда он идёт сам, с анимацией. */
const mounted = () => {
  const { world } = useWorldStore.getState();
  if (useUiStore.getState().place !== 'room') return false;
  const leg = useCharacterStore.getState().legs[0];
  if (leg?.kind === 'climb' && climbSeenFrom(leg, activeLevel(world))) return true;
  return characterLevel(world) === activeLevel(world);
};

/** Отправить персонажа по маршруту; task — дело в конце. */
export function startRoute(legs: Leg[], task?: Omit<CharacterTask, 'phase'>) {
  useCharacterStore.setState((s) => ({
    legs,
    climb: null,
    manualClip: null,
    task: task ? { ...task, phase: 'walking' } : null,
    target: legs.at(-1)?.kind === 'walk' ? (legs.at(-1) as Extract<Leg, { kind: 'walk' }>).target : null,
    path: { cells: [], seq: s.path.seq + 1 },
  }));
  runLegs();
}

/**
 * Следующий кусок маршрута. Персонаж виден — даём ему идти (или подниматься) самому; не виден — он идёт по времени
 * (а если вы не дома — кусок сразу).
 * Вызывают: начало маршрута, конец куска (Character), смена этажа, когда персонаж исчез со сцены.
 */
export function runLegs(): void {
  if (offscreen !== null) window.clearTimeout(offscreen);
  offscreen = null;
  freezeClimb();
  for (let guard = 0; guard < 16; guard++) {
    const { legs } = useCharacterStore.getState();
    const leg = legs[0];
    if (!leg) return;
    // Виден (в том числе поднимается на открытый этаж с другого — тогда он выходит из проёма лестницы или идёт
    // сверху по ступеням, а не появляется сразу наверху): идёт сам. На этаж назначения он переходит, дойдя до конца.
    if (mounted()) {
      const { world } = useWorldStore.getState();
      if (leg.kind === 'walk') {
        if (leg.level !== characterLevel(world)) return;
        // Уже стоит, где надо (у входа на лестницу или у цели) — идти нечего: кусок пройден. Пустой путь в конце
        // маршрута (Character) запускает дело, а посреди маршрута — ничего: дальше лестница.
        if (leg.cells.length === 0) {
          useCharacterStore.setState((s) => ({ legs: legs.slice(1), path: { cells: [], seq: s.path.seq + 1 }, climb: null }));
          if (legs.length > 1) continue;
          return;
        }
        useCharacterStore.setState((s) => ({ path: { cells: leg.cells, seq: s.path.seq + 1 }, climb: null }));
      } else {
        useCharacterStore.setState({ climb: leg });
      }
      return;
    }
    const { world, setCharacterPos } = useWorldStore.getState();
    // Не виден, но вы дома (смотрите другой этаж): идёт по-настоящему, только без анимации.
    if (useUiStore.getState().place === 'room') {
      // Тот же кусок ещё в начале маршрута — иначе маршрут уже сменили, и этот шаг не нужен.
      const current = () => useCharacterStore.getState().legs[0] === leg;
      if (leg.kind === 'walk' && leg.cells.length > 0) {
        const pos = world.character.pos;
        const next = leg.cells[0]!;
        const seconds = (Math.hypot(next.x - pos.x, next.z - pos.z) * CELL_SIZE) / WALK_SPEED;
        offscreen = window.setTimeout(() => {
          offscreen = null;
          if (!current()) return;
          setCharacterPos(next);
          useCharacterStore.setState((s) => ({ legs: [{ ...leg, cells: leg.cells.slice(1) }, ...s.legs.slice(1)] }));
          runLegs();
        }, seconds * 1000);
        return;
      }
      if (leg.kind === 'climb') {
        const seconds = climbSeconds(leg.up);
        const at = climbAt(leg);
        Object.assign(climbProgress, { leg, at, since: performance.now(), seconds });
        offscreen = window.setTimeout(() => {
          offscreen = null;
          if (!current()) return;
          Object.assign(climbProgress, { leg: null, at: 0, since: null });
          useWorldStore.getState().setCharacterPos(leg.arrive, leg.up ? leg.stairsLevel + 1 : leg.stairsLevel);
          const { legs: now } = useCharacterStore.getState();
          useCharacterStore.setState({ legs: now.slice(1), climb: null });
          if (now.length === 1) completeTask();
          else runLegs();
        }, (1 - at) * seconds * 1000);
        return;
      }
    }
    // Не виден и вы не дома (или кусок уже пройден): кусок — сразу.
    if (leg.kind === 'walk') setCharacterPos(leg.target);
    else setCharacterPos(leg.arrive, leg.up ? leg.stairsLevel + 1 : leg.stairsLevel);
    useCharacterStore.setState({ legs: legs.slice(1), climb: null });
    if (legs.length === 1) {
      // Пришёл, но его не видно: дело — тоже сразу.
      completeTask();
      return;
    }
  }
}

// Открыли другой этаж — персонаж, если он в пути, может стать видным (или перестать): пересчитываем, как он идёт.
// Если он при этом появляется на сцене или уходит с неё, то же самое сделает и Character — повторный вызов безвреден.
useWorldStore.subscribe((state, previous) => {
  if (activeLevel(state.world) === activeLevel(previous.world)) return;
  if (useCharacterStore.getState().legs.length > 0) runLegs();
});

/** Кусок пройден (Character): true — дальше ещё есть путь, false — это был последний. */
export function finishLeg(): boolean {
  const { legs } = useCharacterStore.getState();
  if (legs.length === 0) return false;
  useCharacterStore.setState({ legs: legs.slice(1), climb: null });
  if (legs.length === 1) return false;
  runLegs();
  return true;
}
