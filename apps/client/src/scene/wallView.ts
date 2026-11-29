import type { Vector3 } from 'three';
import type { Rotation } from '@interna/shared';
import { facingOf } from '../editor/placement';
import { useUiStore } from '../store/uiStore';
import { player } from './player';
import type { WallSegment } from './roomPlan';

/** Точка, вокруг которой вращается камера диорамы: середина дома или выбранной комнаты. Пишет CameraRig каждый кадр. */
export const viewCenter = { x: 0, z: 0 };

/** Видна ли камере внутренняя сторона стены с таким поворотом (камера не с её изнанки). */
function facesCamera(camera: Vector3, rotation: Rotation) {
  const inward = facingOf(rotation);
  const dx = camera.x - viewCenter.x;
  const dz = camera.z - viewCenter.z;
  const len = Math.hypot(dx, dz) || 1;
  return (dx / len) * inward.x + (dz / len) * inward.z >= -0.25;
}

const OPPOSITE: Record<Rotation, Rotation> = { 0: 180, 90: 270, 180: 0, 270: 90 };

export type WallSide = Pick<WallSegment, 'rotation' | 'room' | 'other'>;

/**
 * Опущена ли стена до плинтуса, чтобы не загораживать комнату. Тем же правилом прячутся и висящие на ней предметы.
 * - внешняя — когда камера с её наружной стороны;
 * - между комнатами — всегда, кроме стен выбранной комнаты (focusRoom), обращённых к камере: иначе ближняя комната
 *   закрывала бы собой дальнюю. Обе стороны такой стены поднимаются вместе.
 * Изнутри дома (от первого лица) стоят все.
 */
export function isWallLowered(camera: Vector3, { rotation, room, other }: WallSide) {
  if (player.active) return false;
  if (other < 0) return !facesCamera(camera, rotation);
  const focus = useUiStore.getState().focusRoom;
  if (focus === room) return !facesCamera(camera, rotation);
  if (focus === other) return !facesCamera(camera, OPPOSITE[rotation]);
  return true;
}

/** Можно ли вешать на эту сторону стены: она поднята и повёрнута к камере. */
export function canHangOn(camera: Vector3, side: WallSide) {
  return !isWallLowered(camera, side) && facesCamera(camera, side.rotation);
}
