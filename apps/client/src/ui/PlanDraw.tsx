import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { CELL_SIZE, type GridPos } from '@interna/shared';
import { useWorldStore } from '../store/worldStore';
import { useEditorStore } from '../store/editorStore';
import { useUiStore } from '../store/uiStore';
import { CATALOG } from '../catalog/catalog';
import { footprintOf, isFlat } from '../editor/placement';
import { addFloor, doorAt, doorSpot, drawRoom, drawWall, eraseAt, eraseWall, removeFloor, startWork, toggleDoor, type PlanWork, type Rect } from '../editor/customPlan';
import { DOOR_WIDTH, edgeKey, floorOutlines, houseOf, parseEdge, roomName } from '../scene/roomPlan';
import { Notice } from './Notice';

type Tool = 'room' | 'wall' | 'door' | 'erase' | 'floor' | 'cut';

const TOOLS: { id: Tool; icon: string; label: string; hint: string }[] = [
  { id: 'room', icon: '▭', label: 'Комната', hint: 'Проведите по диагонали — получится комната. Можно внутри дома или рядом с ним: пристройка соединится дверью.' },
  { id: 'wall', icon: '╱', label: 'Стена', hint: 'Проведите линию — встанет стена. Замкнёте со всех сторон — получится новая комната.' },
  { id: 'door', icon: '🚪', label: 'Дверь', hint: 'Нажмите на стену — появится дверь, нажмите на дверь — она исчезнет. Двери — только между комнатами.' },
  { id: 'erase', icon: '⌫', label: 'Стереть', hint: 'Нажмите на стену — исчезнет весь кусок до угла. Проведите вдоль стены — только эта часть.' },
  { id: 'floor', icon: '＋', label: 'Пол', hint: 'Проведите по диагонали — комната рядом станет больше.' },
  { id: 'cut', icon: '－', label: 'Убрать пол', hint: 'Проведите по диагонали — этой части дома не станет. Так делаются вырезы и дворики.' },
];
const RECT_TOOLS = new Set<Tool>(['room', 'floor', 'cut']);

const ROOM_TINTS = ['#fff6ea', '#f3efe0', '#eef3ea', '#eaf0f5', '#f4eaf1', '#f7ece6'];
/** Сколько пустых клеток вокруг дома: сюда можно пристраивать. */
const MARGIN = 4;
/** На таком расстоянии (в клетках) нажатие ещё попадает в стену. */
const EDGE_REACH = 0.75;

const meters = (cells: number) => (cells * CELL_SIZE).toLocaleString('ru-RU', { maximumFractionDigits: 1 });
const squareMeters = (cells: number) => (cells * CELL_SIZE * CELL_SIZE).toLocaleString('ru-RU', { maximumFractionDigits: 1 });

/** Точка на чертеже в клетках (дробная). */
interface Point {
  u: number;
  v: number;
}

/**
 * Чертёж: план дома сверху на весь экран, инструменты внизу. Каждый штрих сразу меняет дом (и его можно отменить):
 * комнаты находятся сами по замкнутым стенам, вещи, которым план мешает, переставляются.
 */
export function PlanDraw() {
  const room = useWorldStore((s) => s.world.room);
  const objects = useWorldStore((s) => s.world.objects);
  const history = useEditorStore((s) => s.reshapeHistory);
  const notice = useEditorStore((s) => s.notice);
  const [tool, setTool] = useState<Tool>('room');
  const [drag, setDrag] = useState<{ from: Point; to: Point } | null>(null);
  const [hover, setHover] = useState<Point | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const work = useMemo(() => startWork(room), [room]);
  const canUndo = history.length > 0 && history.at(-1)!.after === objects;

  // Дом под чертежом не видно — не рисуем его.
  useEffect(() => {
    useUiStore.setState({ roomCovered: true });
    return () => useUiStore.setState({ roomCovered: false });
  }, []);

  // Видимая часть чертежа. Дом вырос влево или назад — клетки сдвинулись: сдвигаем вид, чтобы картинка не прыгала.
  const fit = () => ({ x: -MARGIN, z: -MARGIN, w: room.size.w + MARGIN * 2, h: room.size.h + MARGIN * 2 });
  const [view, setView] = useState(fit);
  useEffect(() => {
    // У края не осталось места (или после отмены дом ушёл из вида) — показываем его заново целиком.
    setView((v) => {
      const tight = v.x > -2 || v.z > -2 || v.x + v.w < room.size.w + 2 || v.z + v.h < room.size.h + 2;
      const loose = v.w > room.size.w + MARGIN * 4 || v.h > room.size.h + MARGIN * 4;
      return tight || loose ? { x: -MARGIN, z: -MARGIN, w: room.size.w + MARGIN * 2, h: room.size.h + MARGIN * 2 } : v;
    });
  }, [room.size.w, room.size.h]);

  const apply = (change: (work: PlanWork) => void, autoDoors = true) => {
    const shift = useEditorStore.getState().drawPlan(change, autoDoors);
    if (shift && (shift.x || shift.z)) setView((v) => ({ ...v, x: v.x + shift.x, z: v.z + shift.z }));
  };
  const undo = () => useEditorStore.getState().undoReshape();
  const close = () => useEditorStore.getState().setDrawing(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        if (drag) setDrag(null);
        else close();
      } else if (e.code === 'KeyZ' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drag]);

  const pointAt = (e: PointerEvent): Point => {
    const matrix = svg.current?.getScreenCTM()?.inverse();
    if (!matrix) return { u: 0, v: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix);
    return { u: p.x, v: p.y };
  };

  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    if (!e.isPrimary || e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const p = pointAt(e);
    setDrag({ from: p, to: p });
    setHover(null);
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!e.isPrimary) return;
    const p = pointAt(e);
    if (drag) setDrag({ ...drag, to: p });
    else if (e.pointerType === 'mouse') setHover(p);
  };
  const onUp = (e: PointerEvent<SVGSVGElement>) => {
    if (!e.isPrimary || !drag) return;
    const { from } = drag;
    const to = pointAt(e);
    setDrag(null);
    if (RECT_TOOLS.has(tool)) {
      const rect = rectOf(from, to);
      apply((w) => (tool === 'room' ? drawRoom(w, rect) : tool === 'floor' ? addFloor(w, rect) : removeFloor(w, rect)));
      return;
    }
    if (tool === 'door') {
      const edge = nearestEdge(work, to);
      if (edge) apply((w) => void toggleDoor(w, edge), !doorAt(work, edge));
      return;
    }
    const [a, b] = lineOf(from, to);
    if (a.x !== b.x || a.z !== b.z) apply((w) => (tool === 'wall' ? drawWall(w, a, b) : eraseWall(w, a, b)));
    else if (tool === 'erase') {
      const edge = nearestEdge(work, to);
      if (edge) apply((w) => eraseAt(w, edge));
    }
  };

  const active = TOOLS.find((item) => item.id === tool)!;
  const house = houseOf(room);
  const outline = floorOutlines(room)
    .map((loop) => `${loop.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.z}`).join('')}Z`)
    .join('');

  return (
    <div className="plan-draw" role="dialog" aria-label="Чертёж дома">
      <header className="plan-draw-header">
        <h2>Чертёж</h2>
        <span className="plan-draw-size">
          {meters(room.size.w)} × {meters(room.size.h)} м
        </span>
        <button type="button" className="chip" onClick={undo} disabled={!canUndo} title="Ctrl+Z">
          ↶ Отменить
        </button>
        <button type="button" className="book-submit" onClick={close}>
          Готово
        </button>
      </header>

      <svg
        ref={svg}
        className="plan-draw-canvas"
        viewBox={`${view.x} ${view.z} ${view.w} ${view.h}`}
        data-tool={tool}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => setDrag(null)}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <pattern id="plan-grid" width="1" height="1" patternUnits="userSpaceOnUse">
            <path d="M1 0H0V1" className="plan-grid" />
          </pattern>
        </defs>
        <rect x={view.x - 50} y={view.z - 50} width={view.w + 100} height={view.h + 100} fill="url(#plan-grid)" />

        {house.rooms.map((_, index) => (
          <path key={index} d={roomPath(house, index)} fill={ROOM_TINTS[index % ROOM_TINTS.length]} />
        ))}
        {objects.map((object) => {
          const def = CATALOG[object.defId];
          if (!def) return null;
          const fp = footprintOf(object.defId, object.rotation);
          if (def.mount) {
            // Окно или рамка — чёрточка у своей стены.
            const horizontal = object.rotation === 0 || object.rotation === 180;
            const line = object.rotation === 0 ? object.pos.z : object.rotation === 180 ? object.pos.z + 1 : object.rotation === 270 ? object.pos.x : object.pos.x + 1;
            const inwards = object.rotation === 0 || object.rotation === 270 ? 0.22 : -0.22;
            return (
              <path
                key={object.id}
                d={horizontal ? `M${object.pos.x + 0.15} ${line + inwards}h${fp.w - 0.3}` : `M${line + inwards} ${object.pos.z + 0.15}v${fp.h - 0.3}`}
                className="plan-draw-mounted"
              />
            );
          }
          return (
            <rect
              key={object.id}
              x={object.pos.x + 0.12}
              y={object.pos.z + 0.12}
              width={fp.w - 0.24}
              height={fp.h - 0.24}
              rx={0.2}
              className={isFlat(object.defId) ? 'mini-plan-rug' : 'mini-plan-object'}
            />
          );
        })}
        <path d={outline} className="plan-draw-outline" />
        {house.innerLines.map((wall, i) => (
          <path key={i} d={wall.alongX ? `M${wall.from} ${wall.line}H${wall.to}` : `M${wall.line} ${wall.from}V${wall.to}`} className="plan-draw-wall" />
        ))}
        {house.doors.map((door) => (
          <path key={door.key} d={linePath(door.alongX, door.line, door.at, DOOR_WIDTH)} className="plan-draw-door" />
        ))}
        {house.rooms.map((area, index) => {
          const spot = labelSpot(house, index);
          return (
            <text key={index} x={spot.x} y={spot.z} className="plan-draw-label">
              <tspan x={spot.x}>{roomName(room, index)}</tspan>
              <tspan x={spot.x} dy="0.95" className="plan-draw-area">
                {squareMeters(area.cells)} м²
              </tspan>
            </text>
          );
        })}
        <Preview tool={tool} drag={drag} hover={hover} work={work} />
      </svg>

      <footer className="plan-draw-footer">
        <p className="plan-draw-hint">{active.hint}</p>
        <div className="plan-draw-tools" role="toolbar" aria-label="Инструменты">
          {TOOLS.map((item) => (
            <button key={item.id} type="button" aria-pressed={tool === item.id} onClick={() => setTool(item.id)}>
              <span aria-hidden="true">{item.icon}</span>
              {item.label}
            </button>
          ))}
        </div>
      </footer>
      <Notice notice={notice} />
    </div>
  );
}

/** Прямоугольник из целых клеток между двумя точками (хотя бы одна клетка). */
function rectOf(a: Point, b: Point): Rect {
  const [x0, x1] = [Math.floor(Math.min(a.u, b.u)), Math.floor(Math.max(a.u, b.u))];
  const [z0, z1] = [Math.floor(Math.min(a.v, b.v)), Math.floor(Math.max(a.v, b.v))];
  return { x: x0, z: z0, w: x1 - x0 + 1, h: z1 - z0 + 1 };
}

/** Отрезок по узлам сетки: от первой точки по горизонтали или вертикали — куда протянули сильнее. */
function lineOf(a: Point, b: Point): [GridPos, GridPos] {
  const from = { x: Math.round(a.u), z: Math.round(a.v) };
  const to = { x: Math.round(b.u), z: Math.round(b.v) };
  return [from, Math.abs(b.u - a.u) >= Math.abs(b.v - a.v) ? { x: to.x, z: from.z } : { x: from.x, z: to.z }];
}

/** Ближайшая к точке стена или дверь. */
function nearestEdge(work: PlanWork, p: Point): string | null {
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

const linePath = (alongX: boolean, line: number, from: number, length: number) => (alongX ? `M${from} ${line}h${length}` : `M${line} ${from}v${length}`);

function roomPath(house: ReturnType<typeof houseOf>, index: number) {
  const area = house.rooms[index]!;
  let path = '';
  for (let z = area.z; z < area.z + area.h; z++) {
    for (let x = area.x; x < area.x + area.w; x++) {
      if (house.roomAt(x, z) !== index) continue;
      const from = x;
      while (house.roomAt(x + 1, z) === index) x++;
      path += `M${from} ${z}h${x + 1 - from}v1h${from - x - 1}z`;
    }
  }
  return path;
}

/** Где подписать комнату: клетка комнаты, ближайшая к середине её габаритов (у Г-образной середина может быть вне её). */
function labelSpot(house: ReturnType<typeof houseOf>, index: number) {
  const area = house.rooms[index]!;
  const middle = { x: area.x + area.w / 2, z: area.z + area.h / 2 };
  let best = middle;
  let distance = Infinity;
  for (let z = area.z; z < area.z + area.h; z++) {
    for (let x = area.x; x < area.x + area.w; x++) {
      if (house.roomAt(x, z) !== index) continue;
      const d = Math.hypot(x + 0.5 - middle.x, z + 0.5 - middle.z);
      if (d < distance) [best, distance] = [{ x: x + 0.5, z: z + 0.5 }, d];
    }
  }
  return distance < 0.8 ? middle : best;
}

/** Что получится, если отпустить сейчас: прямоугольник или линия с размером, дверь под курсором. */
function Preview({ tool, drag, hover, work }: { tool: Tool; drag: { from: Point; to: Point } | null; hover: Point | null; work: PlanWork }) {
  if (RECT_TOOLS.has(tool)) {
    if (!drag) return null;
    const rect = rectOf(drag.from, drag.to);
    return (
      <g className="plan-draw-preview" data-cut={tool === 'cut'}>
        <rect x={rect.x} y={rect.z} width={rect.w} height={rect.h} />
        <text x={rect.x + rect.w / 2} y={rect.z - 0.35}>
          {meters(rect.w)} × {meters(rect.h)} м
        </text>
      </g>
    );
  }
  const at = drag?.to ?? hover;
  if (tool === 'door') {
    const edge = at && nearestEdge(work, at);
    const door = edge && (doorAt(work, edge) ?? doorSpot(work, edge));
    if (!door) return null;
    return <path d={linePath(door.alongX, door.line, door.at, DOOR_WIDTH)} className="plan-draw-ghost" data-cut={!!doorAt(work, edge)} />;
  }
  if (drag) {
    const [a, b] = lineOf(drag.from, drag.to);
    const length = Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
    if (length > 0) {
      return (
        <g className="plan-draw-preview" data-cut={tool === 'erase'}>
          <path d={`M${a.x} ${a.z}L${b.x} ${b.z}`} />
          <text x={(a.x + b.x) / 2} y={(a.z + b.z) / 2 - 0.4}>
            {meters(length)} м
          </text>
        </g>
      );
    }
  }
  if (tool === 'erase' && at) {
    const edge = nearestEdge(work, at);
    if (!edge) return null;
    const { alongX, line, i } = parseEdge(edge);
    return <path d={linePath(alongX, line, i, 1)} className="plan-draw-ghost" data-cut />;
  }
  if (tool === 'wall' && at) return <circle cx={Math.round(at.u)} cy={Math.round(at.v)} r={0.18} className="plan-draw-node" />;
  return null;
}
