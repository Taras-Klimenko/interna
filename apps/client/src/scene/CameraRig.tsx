import { useEffect, useLayoutEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Vector3 } from 'three';
import { CameraControls, CameraControlsImpl } from '@react-three/drei';
import { useUiStore } from '../store/uiStore';
import { useEditorStore } from '../store/editorStore';
import { useWorldStore } from '../store/worldStore';
import { footprintCenter, roomScale } from './grid';
import { houseOf } from './roomPlan';
import { viewCenter } from './wallView';
import { LEVEL_HEIGHT, activeLevel, levelOffset } from './levels';

const { ACTION } = CameraControlsImpl;

const QUARTER = Math.PI / 2;
/** Камера смотрит на комнату «из угла»: азимут 45° + k·90°. */
const CORNER_OFFSET = Math.PI / 4;
const START = { distance: 15.5, polar: 0.96 };
/** Камера смотрит чуть выше пола. */
const TARGET_HEIGHT = 0.3;
const LEVEL_STEP = LEVEL_HEIGHT;
const target = new Vector3();
/** На узких экранах (телефон в портретной ориентации) комнату ограничивает ширина: отодвигаем камеру. */
const NARROW_FIT = 13;

function fitDistance(aspect: number, scale: number) {
  return Math.max(START.distance, NARROW_FIT / aspect) * scale;
}

/**
 * Отключает вращение левой кнопкой и одним пальцем, пока в руке предмет.
 * Вызывается и напрямую из обработчика нажатия: React перерисует CameraRig позже,
 * а камера читает эти настройки уже на первом движении мыши.
 */
export function setCameraRotateLock(controls: CameraControlsImpl, locked: boolean) {
  controls.mouseButtons.left = locked ? ACTION.NONE : ACTION.ROTATE;
  controls.touches.one = locked ? ACTION.NONE : ACTION.TOUCH_ROTATE;
}

/**
 * Камера-диорама: вращение мышью вокруг комнаты, Q/E — поворот на 90° к следующему углу,
 * колесо — приближение. Сдвига (pan) нет, камера смотрит в центр дома или выбранной комнаты.
 */
export function CameraRig() {
  const ref = useRef<CameraControlsImpl>(null);
  const rotateRequest = useUiStore((s) => s.rotateRequest);
  const rotateLocked = useEditorStore((s) => s.draft !== null || s.grab !== null);
  const building = useEditorStore((s) => s.buildTool !== null);
  const houseMoved = useUiStore((s) => s.houseMoved);
  const aspect = useThree((s) => s.size.width / Math.max(1, s.size.height));
  const plan = useWorldStore((s) => s.world.room);
  const focusRoom = useUiStore((s) => s.focusRoom);
  // Выбрали комнату — камера смотрит на её середину и подъезжает; иначе — на весь дом.
  const area = focusRoom === null ? undefined : houseOf(plan).rooms[focusRoom];
  const houseScale = roomScale(plan.size);
  const scale = area ? roomScale(area) : houseScale;
  // Середина — на открытом этаже: его сдвиг в сцене.
  const level = useWorldStore((s) => activeLevel(s.world));
  // По числу на выборку: новый объект на каждый вызов стор принял бы за изменение.
  const offset = {
    x: useWorldStore((s) => levelOffset(s.world, activeLevel(s.world)).x),
    z: useWorldStore((s) => levelOffset(s.world, activeLevel(s.world)).z),
  };
  const local = area ? footprintCenter(area, area, plan.size) : { x: 0, z: 0 };
  const center = { x: local.x + offset.x, y: TARGET_HEIGHT + level * LEVEL_STEP, z: local.z + offset.z };
  const lastScale = useRef(scale);
  const startDistance = useRef(fitDistance(aspect, scale)).current;
  const startCenter = useRef(center).current;

  useEffect(() => {
    const controls = ref.current;
    if (!controls) return;
    const distance = startDistance;
    const { polar } = START;
    const horizontal = distance * Math.sin(polar);
    controls.setLookAt(
      startCenter.x + horizontal * Math.sin(CORNER_OFFSET),
      startCenter.y + distance * Math.cos(polar),
      startCenter.z + horizontal * Math.cos(CORNER_OFFSET),
      startCenter.x,
      startCenter.y,
      startCenter.z,
      false,
    );
  }, [startDistance, startCenter]);

  useEffect(() => {
    void ref.current?.moveTo(center.x, center.y, center.z, true);
  }, [center.x, center.y, center.z]);

  // Дом вырос и сдвинулся — камера в тот же миг сдвигается с ним, а потом плавно едет к новой середине.
  const lastMove = useRef(houseMoved.seq);
  useLayoutEffect(() => {
    const controls = ref.current;
    if (!controls || houseMoved.seq === lastMove.current) return;
    lastMove.current = houseMoved.seq;
    controls.getTarget(target, false);
    void controls.moveTo(target.x + houseMoved.x, center.y, target.z + houseMoved.z, false);
    void controls.moveTo(center.x, center.y, center.z, true);
  }, [houseMoved, center.x, center.y, center.z]);

  // Какие стены загораживают комнату, решается по направлению от этой точки к камере.
  useFrame(() => {
    ref.current?.getTarget(target);
    viewCenter.x = target.x;
    viewCenter.z = target.z;
  });

  // Комнату сделали больше или меньше — камера отъезжает или подъезжает во столько же раз.
  useEffect(() => {
    const controls = ref.current;
    if (!controls || scale === lastScale.current) return;
    void controls.dollyTo((controls.distance * scale) / lastScale.current, true);
    lastScale.current = scale;
  }, [scale]);

  useEffect(() => {
    const controls = ref.current;
    if (!controls || rotateRequest.seq === 0) return;
    const nearest = Math.round((controls.azimuthAngle - CORNER_OFFSET) / QUARTER);
    void controls.rotateAzimuthTo((nearest + rotateRequest.dir) * QUARTER + CORNER_OFFSET, true);
  }, [rotateRequest]);

  return (
    <CameraControls
      ref={ref}
      makeDefault
      minDistance={7}
      maxDistance={Math.max(20 * houseScale, fitDistance(aspect, houseScale) * 1.25)}
      minPolarAngle={0.35}
      maxPolarAngle={1.2}
      smoothTime={0.3}
      draggingSmoothTime={0.12}
      // При стройке левая кнопка и один палец рисуют, а камеру вращают правой кнопкой и двумя пальцами.
      mouseButtons={{ left: rotateLocked || building ? ACTION.NONE : ACTION.ROTATE, middle: ACTION.DOLLY, right: building ? ACTION.ROTATE : ACTION.NONE, wheel: ACTION.DOLLY }}
      touches={{ one: rotateLocked || building ? ACTION.NONE : ACTION.TOUCH_ROTATE, two: building ? ACTION.TOUCH_DOLLY_ROTATE : ACTION.TOUCH_DOLLY, three: ACTION.NONE }}
    />
  );
}
