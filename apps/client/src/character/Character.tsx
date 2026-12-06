import { useCallback, useEffect, useRef, useState } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { Vector3, type Group } from 'three';
import { useWorldStore } from '../store/worldStore';
import { useCharacterStore } from '../store/characterStore';
import { useEditorStore } from '../store/editorStore';
import { CELL_SIZE } from '@interna/shared';
import { cellCenter, worldToCell } from '../scene/grid';
import { CHARACTER_RADIUS, PLAYER_RADIUS, characterBody, player } from '../scene/player';
import { LEVEL_HEIGHT, activeLevel, activeOffset, characterLevel } from '../scene/levels';
import { between, stairsLayout } from '../scene/stairs';
import { WALK_SPEED, climbAt, climbProgress, finishLeg, runLegs } from './route';
import { levelView } from '../scene/levels';
import { buildOccupancy, findPath } from './pathfinding';
import { CharacterModel } from './CharacterModel';
import { IDLE_CLIP, WALK_CLIP } from './assets';
import { STEPS } from '../scene/StairsModel';
import STAIRS_CLIPS from './stairs.generated.json';
import { ACTIONS, completeTask } from '../interaction/actions';
import { TALK_CLIP, useChatStore } from '../store/chatStore';

/** Сдвиг указателя (px), после которого нажатие считается перетаскиванием камеры, а не кликом. */
const CLICK_TOLERANCE_PX = 5;

/** Скорость ходьбы в м/с: подобрана под шаг клипа Walk_Loop, чтобы ноги не «скользили». */
/** Насколько быстро персонаж разворачивается к направлению движения. */
const TURN_RATE = 10;
/** Вы стоите на пути: столько секунд персонаж ждёт, потом ищет обход. */
const WAIT_BEFORE_DETOUR = 1.2;
/** Ближе этого (м) персонаж поворачивается к вам, а подойдя ещё ближе — кивает. */
const NOTICE_DISTANCE = 3;
const GREET_DISTANCE = 1.7;
/** Снова кивнёт не раньше, чем через столько секунд. */
const GREET_COOLDOWN = 20;

/**
 * Персонаж в комнате: идёт по маршруту из стора, разворачивается по ходу движения
 * и выбирает анимацию (ходьба, ожидание или клип из тестовой панели).
 */
export function Character() {
  const appearance = useWorldStore((s) => s.world.character.appearance);
  const roomSize = useWorldStore((s) => s.world.room.size);
  const setCharacterPos = useWorldStore((s) => s.setCharacterPos);
  const path = useCharacterStore((s) => s.path);
  const climb = useCharacterStore((s) => s.climb);
  /** Подъём по лестнице: точки (в координатах этажа, с высотой) и сколько уже пройдено. */
  const ascent = useRef<{ points: Vector3[]; leg: NonNullable<typeof climb>; flight: number; total: number } | null>(null);
  const stairsClipRef = useRef<StairsClip | null>(null);
  const manualClip = useCharacterStore((s) => s.manualClip);
  const arrive = useCharacterStore((s) => s.arrive);
  const playClip = useCharacterStore((s) => s.playClip);
  const setCurrentClip = useCharacterStore((s) => s.setCurrentClip);
  const editing = useEditorStore((s) => s.active);
  const teleportSeq = useWorldStore((s) => s.teleportSeq);
  const openLevel = useWorldStore((s) => activeLevel(s.world));

  const ref = useRef<Group>(null);
  const waypoints = useRef<{ point: Vector3; cell: { x: number; z: number } }[]>([]);
  const yaw = useRef(0);
  const targetYaw = useRef(0);
  const [moving, setMoving] = useState(false);
  /** На ступенях — свой клип (подъём или спуск), а не ходьба. */
  const [stairsClip, setStairsClip] = useState<StairsClip | null>(null);
  const [waiting, setWaiting] = useState(false);
  const waited = useRef(0);
  const lastGreet = useRef(-Infinity);
  const greeted = useRef(false);

  /** Дошли до предмета: поворачиваемся к нему лицом и начинаем анимацию дела. */
  const beginTask = useCallback(() => {
    const { task } = useCharacterStore.getState();
    const group = ref.current;
    if (!task || task.phase !== 'walking' || !group) return;
    targetYaw.current = Math.atan2(task.face.x - group.position.x, task.face.z - group.position.z);
    const clip = ACTIONS[task.action].clip;
    useCharacterStore.setState({ task: { ...task, phase: 'acting' }, manualClip: clip });
    // Дело без анимации (просто подойти) готово сразу.
    if (!clip) completeTask();
  }, []);

  // Стартовая позиция — из сохранённого мира. Её же берём после сброса комнаты (teleportSeq).
  useEffect(() => {
    const start = useWorldStore.getState().world.character.pos;
    const c = cellCenter(start, roomSize);
    ref.current?.position.set(c.x, 0, c.z);
    waypoints.current = [];
    setMoving(false);
    useCharacterStore.getState().arrive();
  }, [roomSize, teleportSeq]);

  // Персонаж ушёл со сцены (на другом этаже, на прогулке) — больше никому не стоит на пути, а свой маршрут
  // (если он ещё не кончился) дальше проходит без анимации. Появился — продолжает маршрут сам.
  useEffect(() => {
    runLegs();
    return () => {
      characterBody.x = 1e6;
      characterBody.z = 1e6;
      ascent.current = null;
      // Шёл по этажу — недойденные клетки становятся куском маршрута: его он дойдёт и невидимым, за то же время.
      const remaining = waypoints.current.map((w) => w.cell);
      waypoints.current = [];
      // Старый путь забываем: появившись снова, персонаж не должен заново пройти его с начала.
      useCharacterStore.setState((s) => ({ path: { cells: [], seq: s.path.seq } }));
      const goal = remaining.at(-1);
      if (goal) {
        const { legs } = useCharacterStore.getState();
        const first = legs[0];
        if (first?.kind === 'walk') useCharacterStore.setState({ legs: [{ ...first, cells: remaining }, ...legs.slice(1)] });
        else if (legs.length === 0) {
          const level = characterLevel(useWorldStore.getState().world);
          useCharacterStore.setState({ legs: [{ kind: 'walk', level, cells: remaining, target: goal }] });
        }
      }
      window.setTimeout(runLegs, 0);
    };
  }, []);

  // Пора подниматься (или спускаться): точки пути по ступеням — в координатах этого этажа.
  useEffect(() => {
    if (!climb) {
      ascent.current = null;
      stairsClipRef.current = null;
      setStairsClip(null);
      return;
    }
    const { world } = useWorldStore.getState();
    const stairs = levelView(world, climb.stairsLevel)?.objects.find((o) => o.id === climb.stairsId);
    if (!stairs) {
      finishLeg();
      return;
    }
    const layout = stairsLayout(stairs);
    // Подъём рисуется на открытом этаже: на нижнем (лестница здесь же) или на верхнем — тогда точки в клетках
    // верхнего этажа, а лестница ниже, на минус высоту этажа (персонаж выходит из проёма).
    const onUpper = activeLevel(world) === climb.stairsLevel + 1;
    const by = onUpper ? between(world, climb.stairsLevel, climb.stairsLevel + 1) : { x: 0, z: 0 };
    const base = onUpper ? -LEVEL_HEIGHT : 0;
    const at = (cell: { x: number; z: number }, y: number) => {
      const c = cellCenter({ x: cell.x + by.x, z: cell.z + by.z }, roomSize);
      return new Vector3(c.x, y, c.z);
    };
    // Колея — та, по которой идём: вход, нижняя и верхняя ступень и площадка — в одном ряду. Вниз (front) — к входу.
    const entry = climb.up ? climb.from : climb.arrive;
    const f = layout.front;
    const steps = f.z !== 0 ? layout.cells.h : layout.cells.w;
    const bottom = { x: entry.x - f.x, z: entry.z - f.z };
    const top = { x: bottom.x - f.x * (steps - 1), z: bottom.z - f.z * (steps - 1) };
    // Наклон — через середины проступей (а не по низу подступенков): он начинается на полступени перед лестницей
    // и выходит на высоту этажа на полступени раньше её верхнего края. Так ступни встают на ступени, а не в них.
    const halfCell = CELL_SIZE / 2;
    const halfRun = (steps * CELL_SIZE) / STEPS / 2;
    const along = (d: number) => new Vector3(f.x * d, 0, f.z * d);
    const points = [
      at(entry, base),
      at(bottom, base).add(along(halfCell + halfRun)),
      at(top, base + LEVEL_HEIGHT).sub(along(halfCell - halfRun)),
      at({ x: top.x - f.x, z: top.z - f.z }, base + LEVEL_HEIGHT),
    ];
    const path = climb.up ? points : points.reverse();
    const lengths = path.slice(1).map((point, i) => point.distanceTo(path[i]!));
    const total = lengths.reduce((a, b) => a + b, 0);
    // Ступени — второй отрезок пути (между клеткой до лестницы и клеткой после).
    const flight = lengths[1]!;
    // С того места, докуда персонаж уже дошёл по этой лестнице (сменили этаж посреди подъёма), иначе — с начала:
    // если он только что появился на этаже (идёт снизу на открытый), он ещё не там.
    let left = climbAt(climb) * total;
    let k = 0;
    while (k < lengths.length - 1 && left > lengths[k]!) left -= lengths[k++]!;
    let t = Math.min(1, left / Math.max(lengths[k]!, 1e-6));
    // На ступенях — с начала цикла клипа (через каждые две ступени), чтобы ступни попадали на ступени.
    const info = STAIRS_INFO[climb.up ? 'Stairs_Up_Loop' : 'Stairs_Down_Loop'];
    if (k === 1 && info) {
      const cycles = STEPS / info.steps;
      t = Math.round(t * cycles) / cycles;
    }
    ref.current?.position.lerpVectors(path[k]!, path[k + 1]!, t);
    ascent.current = { points: path.slice(k + 1), leg: climb, flight, total };
    setMoving(true);
    // Открыли другой этаж посреди подъёма — персонаж остаётся на сцене, но точки пересчитываем для нового этажа.
  }, [climb, roomSize, openLevel]);

  // Начали обставлять комнату: персонаж доходит до ближайшей клетки маршрута и останавливается,
  // чтобы не пройти сквозь только что поставленную мебель. Эта клетка остаётся «занятой» для редактора.
  // Дело при этом отменяется: предмет могут передвинуть или убрать.
  useEffect(() => {
    if (!editing) return;
    const next = waypoints.current[0];
    waypoints.current = next ? [next] : [];
    useCharacterStore.setState({ target: next?.cell ?? null, task: null, manualClip: null, legs: [], climb: null });
  }, [editing]);

  // Новый маршрут. Размер комнаты — на момент маршрута, а не в зависимостях: открыли другой этаж, пока персонаж
  // виден с обоих (идёт по лестнице), — старый, уже пройденный путь не должен начаться заново.
  useEffect(() => {
    const size = useWorldStore.getState().world.room.size;
    waypoints.current = path.cells.map((cell) => {
      const c = cellCenter(cell, size);
      return { point: new Vector3(c.x, 0, c.z), cell };
    });
    // На лестнице (персонаж только что появился на этаже посреди подъёма) — тоже идёт, а не стоит.
    setMoving(waypoints.current.length > 0 || ascent.current !== null);
    // Уже стоим рядом с предметом — идти никуда не нужно, сразу делаем дело. Но не посреди маршрута между этажами.
    if (waypoints.current.length === 0 && !ascent.current && useCharacterStore.getState().legs.length === 0) beginTask();
  }, [path, beginTask]);

  /** Обход вас: тот же конечный пункт, но ваша клетка считается занятой. */
  const detour = (x: number, z: number) => {
    const { world } = useWorldStore.getState();
    const from = worldToCell(x, z, world.room.size);
    const goal = waypoints.current.at(-1)?.cell;
    const blocked = buildOccupancy(world.room, world.objects);
    const mine = worldToCell(player.x, player.z, world.room.size);
    if (!from || !goal || !mine) return;
    if (mine.x === goal.x && mine.z === goal.z) return; // вы стоите ровно там, куда он идёт: ждём
    blocked.cells[mine.z]![mine.x] = true;
    const cells = findPath(blocked, from, goal);
    if (!cells) return;
    const start = cellCenter(from, world.room.size);
    waypoints.current = [{ point: new Vector3(start.x, 0, start.z), cell: from }, ...cells.map((cell) => {
      const c = cellCenter(cell, world.room.size);
      return { point: new Vector3(c.x, 0, c.z), cell };
    })];
  };

  useFrame(({ clock, camera }, delta) => {
    const group = ref.current;
    if (!group) return;
    const next = waypoints.current[0];

    if (next) {
      const toNext = next.point.clone().sub(group.position);
      const dist = toNext.length();
      const step = WALK_SPEED * delta;
      if (dist > 1e-4) targetYaw.current = Math.atan2(toNext.x, toNext.z);

      // Вы стоите на пути (режим от первого лица): ждём, а если не уходите — ищем обход.
      const ahead = group.position.clone().addScaledVector(toNext, Math.min(step, dist) / Math.max(dist, 1e-4));
      const blockedByPlayer = player.active && Math.hypot(ahead.x - player.x, ahead.z - player.z) < PLAYER_RADIUS + CHARACTER_RADIUS + 0.05;
      if (blockedByPlayer) {
        waited.current += delta;
        if (!waiting) setWaiting(true);
        if (waited.current > WAIT_BEFORE_DETOUR) {
          waited.current = 0;
          detour(group.position.x, group.position.z);
        }
      } else {
        waited.current = 0;
        if (waiting) setWaiting(false);
      }

      if (blockedByPlayer) {
        // стоим
      } else if (dist <= step) {
        group.position.copy(next.point);
        waypoints.current.shift();
        setCharacterPos(next.cell);
        if (waypoints.current.length === 0) {
          setMoving(false);
          arrive();
          // Это был кусок маршрута между этажами — дальше лестница; иначе пришли и делаем дело.
          if (!finishLeg()) beginTask();
        }
      } else {
        group.position.addScaledVector(toNext, step / dist);
      }
    }

    // По лестнице: от точки к точке, с высотой. Дошли до конца — уже на другом этаже (и исчезаем с этого).
    const climbing = ascent.current;
    if (climbing && !next) {
      const target = climbing.points[0];
      if (target) {
        const to = target.clone().sub(group.position);
        const dist = to.length();
        // На ступенях (точка выше или ниже) — шаг клипа на ступеньку: цикл из двух шагов проходит две ступени.
        const onStairs = Math.abs(to.y) > 0.01;
        const clipName: StairsClip = climbing.leg.up ? 'Stairs_Up_Loop' : 'Stairs_Down_Loop';
        // Клипа может не быть (скрипт отбраковал файл, который не замыкается в цикл) — тогда обычная ходьба.
        const info = STAIRS_INFO[clipName];
        const shown = onStairs && info ? clipName : null;
        if (shown !== stairsClipRef.current) {
          stairsClipRef.current = shown;
          setStairsClip(shown);
        }
        const speed = onStairs && info ? climbing.flight / ((STEPS / info.steps) * info.duration) : WALK_SPEED * 0.8;
        // Шаг времени ограничен: после паузы (вкладка была в фоне) персонаж не перелетает лестницу за кадр.
        const step = speed * Math.min(delta, 0.1);
        if (Math.hypot(to.x, to.z) > 1e-4) targetYaw.current = Math.atan2(to.x, to.z);
        if (dist <= step) {
          group.position.copy(target);
          climbing.points.shift();
        } else group.position.addScaledVector(to, step / dist);
        // Сколько уже пройдено — на случай, если этаж сменят посреди подъёма.
        let left = climbing.points[0] ? group.position.distanceTo(climbing.points[0]) : 0;
        for (let i = 1; i < climbing.points.length; i++) left += climbing.points[i]!.distanceTo(climbing.points[i - 1]!);
        Object.assign(climbProgress, { leg: climbing.leg, at: 1 - left / climbing.total, since: null });
      }
      if (climbing.points.length === 0) {
        const { leg } = climbing;
        ascent.current = null;
        Object.assign(climbProgress, { leg: null, at: 0, since: null });
        stairsClipRef.current = null;
        setStairsClip(null);
        group.position.y = 0;
        setMoving(false);
        setCharacterPos(leg.arrive, leg.up ? leg.stairsLevel + 1 : leg.stairsLevel);
        if (!finishLeg()) beginTask();
      }
    }

    // Без дела и рядом с вами — поворачивается к вам, а подойдёте ближе — кивает.
    const { task: currentTask, manualClip: currentManual } = useCharacterStore.getState();
    const talking = currentManual === TALK_CLIP;
    const idle = !waypoints.current[0] && !currentTask && !currentManual;
    // Отвечает вам, глядя на комнату сверху, — поворачивается к камере.
    if (talking && !player.active) {
      // Камера — в сцене, персонаж — на своём этаже.
      const local = activeOffset();
      targetYaw.current = Math.atan2(camera.position.x - local.x - group.position.x, camera.position.z - local.z - group.position.z);
    }
    if (player.active) {
      const toPlayer = Math.hypot(player.x - group.position.x, player.z - group.position.z);
      if ((idle || talking) && toPlayer < NOTICE_DISTANCE) targetYaw.current = Math.atan2(player.x - group.position.x, player.z - group.position.z);
      if (toPlayer > NOTICE_DISTANCE) greeted.current = false;
      const now = clock.elapsedTime;
      if (idle && !greeted.current && toPlayer < GREET_DISTANCE && now - lastGreet.current > GREET_COOLDOWN) {
        greeted.current = true;
        lastGreet.current = now;
        playClip('Yes');
      }
    }
    characterBody.x = group.position.x;
    characterBody.y = group.position.y;
    characterBody.z = group.position.z;

    // Поворот по кратчайшей дуге.
    let diff = targetYaw.current - yaw.current;
    diff = ((((diff + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;
    yaw.current += diff * (1 - Math.exp(-TURN_RATE * delta));
    group.rotation.y = yaw.current;
  });

  const clip = stairsClip ?? (moving && !waiting ? WALK_CLIP : (manualClip ?? IDLE_CLIP));

  useEffect(() => {
    setCurrentClip(clip);
  }, [clip, setCurrentClip]);

  // Разовый клип доиграл — возвращаемся к ожиданию.
  // Если это была анимация дела — сначала применяем его эффект (свет, полив).
  const onClipFinished = useCallback(
    (finished: string) => {
      const { manualClip, task } = useCharacterStore.getState();
      if (manualClip !== finished) return;
      if (task?.phase === 'acting') {
        // Сначала снимаем анимацию, потом завершаем дело: оно может сразу начать следующее из очереди.
        useCharacterStore.setState({ manualClip: null });
        completeTask();
      } else {
        playClip(null);
      }
    },
    [playClip],
  );

  // Клик по персонажу — поговорить с ним.
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (editing || e.delta > CLICK_TOLERANCE_PX) return;
    e.stopPropagation();
    useChatStore.getState().openChat();
  };

  return (
    <group
      ref={ref}
      onClick={onClick}
      onPointerOver={() => !editing && (document.body.style.cursor = 'pointer')}
      onPointerOut={() => (document.body.style.cursor = '')}
    >
      {/* Новое тело — новый скелет, поэтому модель пересоздаётся вместе с микшером анимаций. */}
      <CharacterModel key={appearance.body} appearance={appearance} clip={clip} onClipFinished={onClipFinished} />
    </group>
  );
}

/** Клипы лестницы (assets/scripts/build-stairs.mjs, анимации Mixamo). */
type StairsClip = 'Stairs_Up_Loop' | 'Stairs_Down_Loop';
/** Длительность цикла и сколько он проходит ступеней — для тех клипов, что собраны. */
const STAIRS_INFO: Partial<Record<StairsClip, { duration: number; rise: number; steps: number }>> = STAIRS_CLIPS;
