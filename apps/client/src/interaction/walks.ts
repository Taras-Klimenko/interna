import { CATALOG } from '../catalog/catalog';
import { buildOccupancy, nearestWalkable } from '../character/pathfinding';
import { facingOf, findFreeWallSpot } from '../editor/placement';
import { TERRAINS } from '../field/biomes';
import { resetWalk } from '../field/fieldState';
import { entranceWall, findEntrance } from '../field/home';
import { activeLevel, groundObjects } from '../scene/levels';
import { player } from '../scene/player';
import { useCharacterStore } from '../store/characterStore';
import { useEditorStore } from '../store/editorStore';
import { useInteractionStore } from '../store/interactionStore';
import { useUiStore, type Biome } from '../store/uiStore';
import { DEFAULT_CHARACTER_NAME, useWorldStore } from '../store/worldStore';
import { requestAction } from './actions';

/** Выйти из дома и вернуться: через входную дверь, если она есть, с плавным затемнением. */

/** Полсекунды на то, чтобы экран погас: под затемнением меняется сцена. */
const FADE_MS = 320;

function fade(change: () => void) {
  if (useUiStore.getState().fading) return;
  useUiStore.setState({ fading: true });
  window.setTimeout(() => {
    change();
    // Новой сцене нужен кадр-другой, чтобы появиться.
    window.setTimeout(() => useUiStore.setState({ fading: false }), 180);
  }, FADE_MS);
}

/** Куда собрались, пока персонаж идёт к двери. */
let heading: Biome | null = null;
/** Только что вышли или вошли: стоим у двери, обратно в неё не затягивает. */
let crossedAt = -Infinity;
const CROSS_PAUSE_MS = 1500;

export const justCrossed = () => performance.now() - crossedAt < CROSS_PAUSE_MS;

function outside(biome: Biome) {
  heading = null;
  fade(() => {
    useEditorStore.getState().setActive(false);
    useUiStore.getState().setFirstPerson(false);
    useInteractionStore.getState().reset();
    // «Идёт к двери» уже не к месту: иначе оно всплыло бы снова по возвращении.
    useInteractionStore.setState({ notice: null });
    useUiStore.getState().setBiome(biome);
    resetWalk(TERRAINS[biome].start);
    useUiStore.getState().setPlace('field');
    crossedAt = performance.now();
  });
}

/**
 * На прогулку — в поле или на пляж. Из комнаты персонаж (если идёт с вами) сначала доходит до входной двери;
 * нажали ещё раз — не ждём. Без двери, в одиночку, изнутри дома или с другой прогулки — сразу.
 */
export function goForWalk(biome: Biome) {
  const ui = useUiStore.getState();
  const { world } = useWorldStore.getState();
  // Ждём, пока персонаж дойдёт до двери (она на первом этаже; с другого этажа он спустится по лестнице).
  const entrance = findEntrance(groundObjects(world));
  const wait = ui.place === 'room' && !ui.firstPerson && ui.walkTogether && entrance && heading === null;
  if (!wait) {
    useCharacterStore.getState().cancelTask();
    return outside(biome);
  }
  heading = biome;
  useInteractionStore.getState().notify(`${world.character.name.trim() || DEFAULT_CHARACTER_NAME} идёт к двери`);
  requestAction(entrance.id, 'leave');
}

/** Персонаж дошёл до двери (действие leave). */
export function leaveThroughDoor() {
  outside(heading ?? useUiStore.getState().biome);
}

// Передумали: персонажа отправили по другому делу — выход отменяется.
useCharacterStore.subscribe((state, previous) => {
  if (previous.task?.action === 'leave' && state.task?.action !== 'leave' && state.task) heading = null;
  if (previous.task?.action === 'leave' && !state.task && state.target) heading = null;
});

/** Домой. Через дверь (byDoor) — вы оказываетесь внутри, у входа; кнопкой — видите дом сверху. Персонаж, если гулял с вами, — у двери. */
export function goHome(byDoor: boolean) {
  fade(() => {
    const ui = useUiStore.getState();
    // Входите через дверь — значит, на первый этаж.
    useWorldStore.getState().setLevel(0);
    const { world, setCharacterPos } = useWorldStore.getState();
    const entrance = findEntrance(world.objects);
    if (entrance) {
      const inward = facingOf(entrance.rotation);
      const alongX = entrance.rotation === 0 || entrance.rotation === 180;
      // Персонаж — в паре шагов от двери и сбоку: вошли вместе, но вид не загораживает.
      if (ui.walkTogether) {
        const cell = { x: entrance.pos.x + (alongX ? 3 : 0) + inward.x * 3, z: entrance.pos.z + (alongX ? 0 : 3) + inward.z * 3 };
        const free = nearestWalkable(buildOccupancy(world.room, world.objects), cell);
        if (free) setCharacterPos(free, 0);
      }
      if (byDoor) {
        const wall = entranceWall(entrance, world.room.size);
        player.x = wall.x + inward.x * 0.45;
        player.z = wall.z + inward.z * 0.45;
        player.yaw = Math.atan2(-inward.x, -inward.z);
        player.pitch = -0.08;
        player.route = [];
        player.placed = true;
      }
    }
    ui.setPlace('room');
    ui.setFirstPerson(byDoor);
    crossedAt = performance.now();
  });
}

/** Поставить входную дверь на свободное место внешней стены. */
export function addEntrance() {
  // Дверь на улицу — на первом этаже.
  useWorldStore.getState().setLevel(0);
  const { world, addObject } = useWorldStore.getState();
  const spot = findFreeWallSpot('entrance', world.room, world.objects);
  const { notify } = useInteractionStore.getState();
  if (!spot) {
    notify('На внешних стенах нет свободного места — освободите метр стены');
    return;
  }
  addObject('entrance', spot.pos, spot.rotation);
  notify(`${CATALOG.entrance!.name} на месте — её можно передвинуть в «Обставить»`);
}

/** Вы изнутри шагаете в дверь: стоите у неё и идёте наружу (dx, dz — шаг этого кадра). */
export function steppedIntoDoor(x: number, z: number, dx: number, dz: number) {
  if (justCrossed() || useUiStore.getState().fading) return false;
  const { world } = useWorldStore.getState();
  const entrance = activeLevel(world) === 0 ? findEntrance(world.objects) : null;
  if (!entrance) return false;
  const wall = entranceWall(entrance, world.room.size);
  const ahead = (x - wall.x) * wall.inward.x + (z - wall.z) * wall.inward.z;
  const aside = Math.abs((x - wall.x) * wall.inward.z - (z - wall.z) * wall.inward.x);
  const outward = -(dx * wall.inward.x + dz * wall.inward.z);
  return ahead < 0.32 && aside < 0.4 && outward > Math.hypot(dx, dz) * 0.6;
}
