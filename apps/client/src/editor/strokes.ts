import { CELL_SIZE, type GridPos } from '@interna/shared';
import { DOOR_WIDTH, edgeKey, parseEdge } from '../scene/roomPlan';
import { addFloor, doorAt, doorSpot, drawRoom, drawWall, eraseAt, eraseWall, removeFloor, toggleDoor, type PlanWork, type Rect, type WorkDoor } from './customPlan';

/**
 * Инструменты рисования плана — общие для чертежа (ui/PlanDraw) и стройки в 3D (editor/BuildController):
 * какой штрих что делает и что показать, пока его ведут.
 */

export type Tool = 'room' | 'wall' | 'door' | 'erase' | 'floor' | 'cut';

export const TOOLS: { id: Tool; icon: string; label: string; hint: string }[] = [
  { id: 'room', icon: '▭', label: 'Комната', hint: 'Проведите по диагонали — получится комната. Можно внутри дома или рядом с ним: пристройка соединится дверью.' },
  { id: 'wall', icon: '╱', label: 'Стена', hint: 'Проведите линию — встанет стена. Замкнёте со всех сторон — получится новая комната.' },
  { id: 'door', icon: '🚪', label: 'Дверь', hint: 'Нажмите на стену — появится дверь, нажмите на дверь — она исчезнет. Двери — только между комнатами.' },
  { id: 'erase', icon: '⌫', label: 'Стереть', hint: 'Нажмите на стену — исчезнет весь кусок до угла. Проведите вдоль стены — только эта часть.' },
  { id: 'floor', icon: '＋', label: 'Пол', hint: 'Проведите по диагонали — комната рядом станет больше.' },
  { id: 'cut', icon: '－', label: 'Убрать пол', hint: 'Проведите по диагонали — этой части дома не станет. Так делаются вырезы и дворики.' },
];

/** Точка плана в клетках (дробная). */
export interface Point {
  u: number;
  v: number;
}

/** На таком расстоянии (в клетках) нажатие ещё попадает в стену. */
const EDGE_REACH = 0.75;

export const isRectTool = (tool: Tool) => tool === 'room' || tool === 'floor' || tool === 'cut';
export const meters = (cells: number) => (cells * CELL_SIZE).toLocaleString('ru-RU', { maximumFractionDigits: 1 });

/** Прямоугольник из целых клеток между двумя точками (хотя бы одна клетка). */
export function rectOf(a: Point, b: Point): Rect {
  const [x0, x1] = [Math.floor(Math.min(a.u, b.u)), Math.floor(Math.max(a.u, b.u))];
  const [z0, z1] = [Math.floor(Math.min(a.v, b.v)), Math.floor(Math.max(a.v, b.v))];
  return { x: x0, z: z0, w: x1 - x0 + 1, h: z1 - z0 + 1 };
}

/** Отрезок по узлам сетки: от первой точки по горизонтали или вертикали — куда протянули сильнее. */
export function lineOf(a: Point, b: Point): [GridPos, GridPos] {
  const from = { x: Math.round(a.u), z: Math.round(a.v) };
  const to = { x: Math.round(b.u), z: Math.round(b.v) };
  return [from, Math.abs(b.u - a.u) >= Math.abs(b.v - a.v) ? { x: to.x, z: from.z } : { x: from.x, z: to.z }];
}

/** Ближайшая к точке стена или дверь. */
export function nearestEdge(work: PlanWork, p: Point): string | null {
  let best: { key: string; distance: number } | null = null;
  const keys = [...work.walls, ...work.doors.flatMap((door) => Array.from({ length: DOOR_WIDTH }, (_, k) => edgeKey(door.alongX, door.line, door.at + k)))];
  for (const key of keys) {
    const { alongX, line, i } = parseEdge(key);
    const along = alongX ? p.u : p.v;
    const across = alongX ? p.v : p.u;
    const distance = Math.hypot(across - line, Math.max(i - along, along - i - 1, 0));
    if (distance <= EDGE_REACH && (!best || distance < best.distance)) best = { key, distance };
  }
  return best?.key ?? null;
}

/** Что сделает законченный штрих; null — ничего (например, дверь мимо стены). autoDoors: false — двери сами не ставятся. */
export function strokeOf(tool: Tool, from: Point, to: Point, work: PlanWork): { change: (work: PlanWork) => void; autoDoors: boolean } | null {
  if (isRectTool(tool)) {
    const rect = rectOf(from, to);
    return { change: (w) => (tool === 'room' ? drawRoom(w, rect) : tool === 'floor' ? addFloor(w, rect) : removeFloor(w, rect)), autoDoors: true };
  }
  if (tool === 'door') {
    const edge = nearestEdge(work, to);
    return edge ? { change: (w) => void toggleDoor(w, edge), autoDoors: !doorAt(work, edge) } : null;
  }
  const [a, b] = lineOf(from, to);
  if (a.x !== b.x || a.z !== b.z) return { change: (w) => (tool === 'wall' ? drawWall(w, a, b) : eraseWall(w, a, b)), autoDoors: true };
  const edge = tool === 'erase' ? nearestEdge(work, to) : null;
  return edge ? { change: (w) => eraseAt(w, edge), autoDoors: true } : null;
}

/** Что показать, пока штрих ведут или просто водят курсором. cut — это удаление (красным). */
export type StrokePreview =
  | { kind: 'rect'; rect: Rect; cut: boolean; label: string }
  | { kind: 'line'; a: GridPos; b: GridPos; cut: boolean; label: string }
  | { kind: 'door'; door: WorkDoor; cut: boolean }
  | { kind: 'edge'; alongX: boolean; line: number; i: number }
  | { kind: 'node'; x: number; z: number };

export function previewOf(tool: Tool, drag: { from: Point; to: Point } | null, hover: Point | null, work: PlanWork): StrokePreview | null {
  if (isRectTool(tool)) {
    if (!drag) return null;
    const rect = rectOf(drag.from, drag.to);
    return { kind: 'rect', rect, cut: tool === 'cut', label: `${meters(rect.w)} × ${meters(rect.h)} м` };
  }
  const at = drag?.to ?? hover;
  if (tool === 'door') {
    const edge = at && nearestEdge(work, at);
    if (!edge) return null;
    const existing = doorAt(work, edge);
    const door = existing ?? doorSpot(work, edge);
    return door ? { kind: 'door', door, cut: !!existing } : null;
  }
  if (drag) {
    const [a, b] = lineOf(drag.from, drag.to);
    const length = Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
    if (length > 0) return { kind: 'line', a, b, cut: tool === 'erase', label: `${meters(length)} м` };
  }
  if (!at) return null;
  if (tool === 'erase') {
    const edge = nearestEdge(work, at);
    return edge ? { kind: 'edge', ...parseEdge(edge) } : null;
  }
  return { kind: 'node', x: Math.round(at.u), z: Math.round(at.v) };
}
