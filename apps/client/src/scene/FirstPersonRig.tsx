import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { MathUtils, type PerspectiveCamera } from 'three';
import { CELL_SIZE } from '@interna/shared';
import { useWorldStore } from '../store/worldStore';
import { useUiStore } from '../store/uiStore';
import { useInteractionStore } from '../store/interactionStore';
import { buildOccupancy, findPath, nearestWalkable, type Occupancy } from '../character/pathfinding';
import { cellCenter, roomDimensions, worldToCell } from './grid';
import { EYE_HEIGHT, PLAYER_RADIUS, canStand, player } from './player';
import { activeLevel, activeOffset } from './levels';
import { floorHeightAt, isStairs, stairsLayout } from './stairs';
import { houseOf } from './roomPlan';
import type { RoomConfig } from '@interna/shared';
import { goForWalk, steppedIntoDoor } from '../interaction/walks';

const FOV = 70;
const WALK_SPEED = 1.5;
const RUN_SPEED = 2.6;
/** Поворот стрелками, рад/с. */
const TURN_SPEED = 2.2;
/** Чувствительность обзора: радиан на пиксель перетаскивания. */
const LOOK_SPEED = 0.005;
const MAX_PITCH = 1.25;
/** Больше стольких пикселей между нажатием и отпусканием — это обзор, а не клик. */
const CLICK_TOLERANCE_PX = 5;

const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);

/**
 * Вид от первого лица: вы стоите в комнате на высоте глаз. WASD и стрелки — ходить, перетаскивание
 * мышью или пальцем — смотреть, клик по полу — дойти туда. В мебель и в персонажа не проходите.
 */
export function FirstPersonRig() {
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  const gl = useThree((s) => s.gl);
  const plan = useWorldStore((s) => s.world.room);
  const room = plan.size;
  const objects = useWorldStore((s) => s.world.objects);
  // По лестнице вы ходите сами (персонаж — по своему маршруту): её клетки для вас проходимы.
  const blocked = useMemo(() => {
    const occupancy = buildOccupancy(plan, objects);
    for (const object of objects) {
      if (!isStairs(object.defId)) continue;
      const { cells } = stairsLayout(object);
      for (let z = cells.z; z < cells.z + cells.h; z++) for (let x = cells.x; x < cells.x + cells.w; x++) if (occupancy.cells[z]) occupancy.cells[z]![x] = false;
    }
    return occupancy;
  }, [plan, objects]);
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const keys = useRef(new Set<string>());
  const stuck = useRef(0);
  /** Высота глаз в сцене — плавно: на ступенях и при смене этажа камера не дёргается. */
  const eye = useRef<number | null>(null);

  // Вход: камера на высоте глаз, шире угол обзора. Выход: возвращаем как было (диорама сама поставит камеру на место).
  useEffect(() => {
    const saved = { fov: camera.fov, near: camera.near };
    camera.fov = FOV;
    camera.near = 0.05;
    camera.updateProjectionMatrix();
    // Комнату могли перестроить или обставить: там, где вы стояли, теперь стена или шкаф — ставим заново.
    if (!player.placed || !canStand(player.x, player.z, blockedRef.current, room)) placePlayer(blockedRef.current, room);
    player.active = true;
    return () => {
      player.active = false;
      player.route = [];
      camera.fov = saved.fov;
      camera.near = saved.near;
      camera.updateProjectionMatrix();
    };
    // Только при входе в режим: размер комнаты во время прогулки не меняется.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera]);

  // Клавиши и обзор перетаскиванием.
  useEffect(() => {
    const canvas = gl.domElement;
    const previousTouchAction = canvas.style.touchAction;
    canvas.style.touchAction = 'none';
    let drag: { id: number; x: number; y: number; touch: boolean } | null = null;

    const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    const onKeyDown = (e: KeyboardEvent) => {
      if (typing(e) || !MOVE_KEYS.has(e.code)) return;
      keys.current.add(e.code);
      player.route = [];
      useUiStore.getState().setWalkGoal(null);
      if (e.code.startsWith('Arrow')) e.preventDefault();
    };
    const onKeyUp = (e: KeyboardEvent) => keys.current.delete(e.code);
    const onBlur = () => keys.current.clear();
    const onDown = (e: PointerEvent) => {
      if (drag) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse' };
    };
    const onMove = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return;
      // Мышью поворачиваем голову вслед за курсором, пальцем «тянем» комнату, как фото-панораму.
      const sign = drag.touch ? 1 : -1;
      player.yaw += sign * (e.clientX - drag.x) * LOOK_SPEED;
      player.pitch = Math.min(MAX_PITCH, Math.max(-MAX_PITCH, player.pitch + sign * (e.clientY - drag.y) * LOOK_SPEED));
      drag.x = e.clientX;
      drag.y = e.clientY;
    };
    const onUp = (e: PointerEvent) => {
      if (drag?.id === e.pointerId) drag = null;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    canvas.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      canvas.style.touchAction = previousTouchAction;
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      canvas.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [gl]);

  useFrame((_, rawDelta) => {
    const delta = Math.min(rawDelta, 0.1);
    const k = keys.current;
    const pressed = (...codes: string[]) => codes.some((c) => k.has(c));
    const forward = (pressed('KeyW', 'ArrowUp') ? 1 : 0) - (pressed('KeyS', 'ArrowDown') ? 1 : 0);
    const strafe = (pressed('KeyD') ? 1 : 0) - (pressed('KeyA') ? 1 : 0);
    player.yaw += ((pressed('ArrowLeft') ? 1 : 0) - (pressed('ArrowRight') ? 1 : 0)) * TURN_SPEED * delta;

    let dx = 0;
    let dz = 0;
    if (forward || strafe) {
      // Камера при yaw = 0 смотрит в −z.
      const sin = Math.sin(player.yaw);
      const cos = Math.cos(player.yaw);
      dx = -sin * forward + cos * strafe;
      dz = -cos * forward - sin * strafe;
      const len = Math.hypot(dx, dz);
      const speed = (pressed('ShiftLeft', 'ShiftRight') ? RUN_SPEED : WALK_SPEED) * delta;
      dx = (dx / len) * speed;
      dz = (dz / len) * speed;
    } else if (player.route.length > 0) {
      const next = player.route[0]!;
      const tx = next.x - player.x;
      const tz = next.z - player.z;
      const dist = Math.hypot(tx, tz);
      const step = WALK_SPEED * delta;
      if (dist <= step) {
        player.route.shift();
        if (player.route.length === 0) useUiStore.getState().setWalkGoal(null);
      }
      const move = Math.min(step, dist);
      if (dist > 1e-4) {
        dx = (tx / dist) * move;
        dz = (tz / dist) * move;
      }
    }

    // Шагнули во входную дверь — на прогулку, туда же, где гуляли в прошлый раз.
    if ((dx || dz) && steppedIntoDoor(player.x, player.z, dx, dz)) {
      player.route = [];
      goForWalk(useUiStore.getState().biome);
    }

    // Лестница: поднялись до верха и шагнули дальше — вы на этаже выше; шагнули с площадки в проём — на этаже ниже.
    if ((dx || dz) && changeFloor(player.x, player.z, dx, dz)) {
      player.route = [];
      useUiStore.getState().setWalkGoal(null);
      return;
    }

    if (dx || dz) {
      const before = { x: player.x, z: player.z };
      // По осям отдельно: упёрлись в стол — скользим вдоль него.
      if (canStand(player.x + dx, player.z, blockedRef.current, room)) player.x += dx;
      if (canStand(player.x, player.z + dz, blockedRef.current, room)) player.z += dz;
      // Маршрут упёрся (например, в персонажа) — через секунду бросаем его.
      const movedEnough = Math.hypot(player.x - before.x, player.z - before.z) > Math.hypot(dx, dz) * 0.3;
      stuck.current = movedEnough ? 0 : stuck.current + delta;
      if (stuck.current > 1 && player.route.length > 0) {
        player.route = [];
        useUiStore.getState().setWalkGoal(null);
      }
    }

    // Вы стоите на открытом этаже: его сдвиг в сцене.
    const local = activeOffset();
    const { world } = useWorldStore.getState();
    player.y = floorHeightAt(world.objects, world.room.size, player.x, player.z);
    const eyeY = player.y + EYE_HEIGHT + local.y;
    eye.current = eye.current === null ? eyeY : MathUtils.damp(eye.current, eyeY, 14, delta);
    camera.position.set(player.x + local.x, eye.current, player.z + local.z);
    camera.rotation.set(player.pitch, player.yaw, 0, 'YXZ');
  });

  return <PlayerFloorPicker blocked={blocked} />;
}

/**
 * Переход между этажами по лестнице. Наверху: вы на лестнице этого этажа, почти на верхней ступени, и шаг уводит
 * за её верхний край — переходите на этаж выше, на площадку. Внизу: стоите на площадке этажа и шагаете в проём —
 * переходите на этаж ниже, на верхнюю ступень. Точка в сцене при этом не меняется — меняется только этаж.
 */
function changeFloor(x: number, z: number, dx: number, dz: number) {
  const store = useWorldStore.getState();
  const { world } = store;
  const level = activeLevel(world);
  const size = world.room.size;
  const toCell = (px: number, pz: number) => ({ x: Math.floor((px + (size.w * CELL_SIZE) / 2) / CELL_SIZE), z: Math.floor((pz + (size.h * CELL_SIZE) / 2) / CELL_SIZE) });
  const here = toCell(x, z);
  // Смотрим на радиус тела вперёд: в край ступени (или перил) тело упирается раньше, чем туда дойдёт его центр.
  const len = Math.hypot(dx, dz);
  const reach = PLAYER_RADIUS + 0.02;
  const next = toCell(x + (dx / len) * reach, z + (dz / len) * reach);
  if (next.x === here.x && next.z === here.z) return false;
  // На новом этаже вы уже в следующей клетке и не задеваете ту, откуда пришли (там проём или стена).
  const move = (to: number) => {
    const margin = PLAYER_RADIUS + 0.01;
    const edge = (cell: number, count: number) => cell * CELL_SIZE - (count * CELL_SIZE) / 2;
    const into = (value: number, cell: number, count: number) => Math.min(Math.max(value, edge(cell, count) + margin), edge(cell + 1, count) - margin);
    const before = activeOffset();
    const scene = {
      x: (next.x !== here.x ? into(x, next.x, size.w) : x) + before.x,
      z: (next.z !== here.z ? into(z, next.z, size.h) : z) + before.z,
    };
    store.setLevel(to);
    const after = activeOffset();
    player.x = scene.x - after.x;
    player.z = scene.z - after.z;
  };

  // Вверх: с лестницы этого этажа за её верхний край.
  const climbing = world.objects.find((object) => isStairs(object.defId) && inside(stairsLayout(object).cells, here) && inside(stairsLayout(object).landing, next));
  if (climbing && floorHeightAt(world.objects, size, x, z) > LEVEL_STEP_TOP) {
    move(level + 1);
    return true;
  }
  // Вниз: с площадки в проём над лестницей нижнего этажа.
  const house = houseOf(world.room as RoomConfig);
  if (level > 0 && house.wellAt(next.x, next.z) && house.openToWell(here.x, here.z, next.x, next.z)) {
    move(level - 1);
    return true;
  }
  return false;
}

/** Выше этой высоты на лестнице вы уже почти наверху — можно шагнуть на этаж выше. */
const LEVEL_STEP_TOP = 2.4;

const inside = (rect: { x: number; z: number; w: number; h: number }, cell: { x: number; z: number }) =>
  cell.x >= rect.x && cell.z >= rect.z && cell.x < rect.x + rect.w && cell.z < rect.z + rect.h;

/** Ставит вас в комнату: у передней стены, ближе к углу, откуда смотрела диорама, лицом к середине. */
function placePlayer(blocked: Occupancy, room: { w: number; h: number }) {
  const cell = nearestWalkable(blocked, { x: room.w - 2, z: room.h - 2 }) ?? { x: 0, z: 0 };
  let spot = cellCenter(cell, room);
  if (!canStand(spot.x, spot.z, blocked, room)) {
    // В этой клетке стоит персонаж: берём соседнюю свободную.
    for (const [ox, oz] of [[-1, 0], [0, -1], [-1, -1], [1, 0], [0, 1]] as const) {
      const c = cellCenter({ x: cell.x + ox, z: cell.z + oz }, room);
      if (canStand(c.x, c.z, blocked, room)) {
        spot = c;
        break;
      }
    }
  }
  player.x = spot.x;
  player.z = spot.z;
  player.yaw = Math.atan2(spot.x, spot.z);
  player.pitch = -0.15;
  player.placed = true;
}

/** Клик по полу — идти туда по клеткам, обходя мебель. */
function PlayerFloorPicker({ blocked }: { blocked: Occupancy }) {
  const room = useWorldStore((s) => s.world.room.size);
  const goal = useUiStore((s) => s.walkGoal);
  const { width, depth } = roomDimensions(room);

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > CLICK_TOLERANCE_PX) return;
    useInteractionStore.getState().select(null);
    const from = worldToCell(player.x, player.z, room);
    const local = activeOffset();
    const point = { x: e.point.x - local.x, z: e.point.z - local.z };
    const to = worldToCell(point.x, point.z, room);
    if (!from || !to) return;
    const cells = findPath(blocked, from, to);
    if (!cells) return;
    const route = cells.map((c) => cellCenter(c, room));
    // Последняя точка — ровно туда, куда кликнули, если там можно стоять.
    if (canStand(point.x, point.z, blocked, room)) {
      if (route.length > 0) route[route.length - 1] = point;
      else route.push(point);
    }
    player.route = route;
    useUiStore.getState().setWalkGoal(route.at(-1) ?? null);
  };

  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 0]} onClick={onClick}>
        <planeGeometry args={[width, depth]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
      {goal && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[goal.x, 0.025, goal.z]} raycast={() => null}>
          <ringGeometry args={[CELL_SIZE * 0.18, CELL_SIZE * 0.28, 32]} />
          <meshBasicMaterial color="#c9845f" transparent opacity={0.7} depthWrite={false} />
        </mesh>
      )}
    </group>
  );
}
