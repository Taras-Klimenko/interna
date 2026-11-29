import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { CELL_SIZE, type GridPos } from '@interna/shared';
import { useWorldStore } from '../store/worldStore';
import { useEditorStore } from '../store/editorStore';
import { useUiStore } from '../store/uiStore';
import { CATALOG } from '../catalog/catalog';
import { footprintOf, isFlat } from '../editor/placement';
import { startWork, type PlanWork } from '../editor/customPlan';
import { TOOLS, meters, previewOf, strokeOf, type Point, type StrokePreview, type Tool } from '../editor/strokes';
import { DOOR_WIDTH, floorOutlines, houseOf, roomName } from '../scene/roomPlan';
import { PlanTools } from './BuildBar';
import { Notice } from './Notice';

const ROOM_TINTS = ['#fff6ea', '#f3efe0', '#eef3ea', '#eaf0f5', '#f4eaf1', '#f7ece6'];
/** Сколько пустых клеток вокруг дома: сюда можно пристраивать. */
const MARGIN = 4;
/** Ближе не увеличиваем: столько клеток по большей стороне. */
const MIN_VIEW = 8;
const squareMeters = (cells: number) => (cells * CELL_SIZE * CELL_SIZE).toLocaleString('ru-RU', { maximumFractionDigits: 1 });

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

  // Видимая часть чертежа. Пока её не двигали руками, дом виден целиком, а когда приблизили — вид только сдвигается вместе с клетками.
  const whole = { x: -MARGIN, z: -MARGIN, w: room.size.w + MARGIN * 2, h: room.size.h + MARGIN * 2 };
  const [view, setView] = useState(whole);
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    setView((v) => {
      const tight = v.x > -2 || v.z > -2 || v.x + v.w < room.size.w + 2 || v.z + v.h < room.size.h + 2;
      const loose = v.w > room.size.w + MARGIN * 4 || v.h > room.size.h + MARGIN * 4;
      return !zoomed && (tight || loose) ? { x: -MARGIN, z: -MARGIN, w: room.size.w + MARGIN * 2, h: room.size.h + MARGIN * 2 } : v;
    });
  }, [room.size.w, room.size.h, zoomed]);

  /** Дом вырос влево или назад — клетки сдвинулись: сдвигаем вид, чтобы картинка не прыгала. */
  const follow = (shift: GridPos | null) => {
    if (shift && (shift.x || shift.z)) setView((v) => ({ ...v, x: v.x + shift.x, z: v.z + shift.z }));
  };
  const apply = (change: (work: PlanWork) => void, autoDoors = true) => follow(useEditorStore.getState().drawPlan(change, autoDoors));
  const undo = () => follow(useEditorStore.getState().undoReshape());

  /** Изменить масштаб в k раз так, чтобы точка чертежа p оказалась под точкой экрана (sx, sy). */
  const zoomTo = (base: typeof view, k: number, p: Point, sx: number, sy: number) => {
    const rect = svg.current?.getBoundingClientRect();
    if (!rect) return;
    const limit = Math.max(whole.w, whole.h) * 1.4;
    const w = Math.min(Math.max(base.w / k, (base.w * MIN_VIEW) / Math.max(base.w, base.h)), (base.w * limit) / Math.max(base.w, base.h));
    const h = (base.h * w) / base.w;
    // Чертёж вписан в экран целиком: пикселей в клетке столько.
    const pixels = Math.min(rect.width / w, rect.height / h);
    const center = { x: p.u - (sx - rect.left - rect.width / 2) / pixels, z: p.v - (sy - rect.top - rect.height / 2) / pixels };
    // Не даём уехать от дома: середина экрана — над ним или рядом.
    const cx = Math.min(Math.max(center.x, -2), room.size.w + 2);
    const cz = Math.min(Math.max(center.z, -2), room.size.h + 2);
    setView({ x: cx - w / 2, z: cz - h / 2, w, h });
    setZoomed(true);
  };
  const zoomStep = (k: number) => {
    const rect = svg.current?.getBoundingClientRect();
    if (rect) zoomTo(view, k, { u: view.x + view.w / 2, v: view.z + view.h / 2 }, rect.left + rect.width / 2, rect.top + rect.height / 2);
  };
  const showWhole = () => {
    setZoomed(false);
    setView(whole);
  };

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

  const pointAt = (e: { clientX: number; clientY: number }): Point => {
    const matrix = svg.current?.getScreenCTM()?.inverse();
    if (!matrix) return { u: 0, v: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix);
    return { u: p.x, v: p.y };
  };

  // Два пальца (или правая кнопка мыши) двигают чертёж, один — рисует.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pan = useRef<{ base: typeof view; at: Point; distance: number } | null>(null);
  const grip = () => {
    const [a, b] = [...pointers.current.values()];
    if (!a) return null;
    return b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) } : { ...a, distance: 1 };
  };
  const startPan = () => {
    const now = grip();
    if (now) pan.current = { base: view, at: pointAt({ clientX: now.x, clientY: now.y }), distance: Math.max(1, now.distance) };
    setDrag(null);
    setHover(null);
  };

  // Колесо — увеличение под курсором. Слушатель не пассивный: страница при этом не прокручивается.
  const onWheel = useRef<(e: WheelEvent) => void>(() => undefined);
  onWheel.current = (e) => {
    e.preventDefault();
    zoomTo(view, Math.exp(-e.deltaY * 0.0015), pointAt(e), e.clientX, e.clientY);
  };
  useEffect(() => {
    const canvas = svg.current;
    const listener = (e: WheelEvent) => onWheel.current(e);
    canvas?.addEventListener('wheel', listener, { passive: false });
    return () => canvas?.removeEventListener('wheel', listener);
  }, []);

  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size > 1 || e.button === 1 || e.button === 2) {
      startPan();
      return;
    }
    if (e.button !== 0 || pan.current) return;
    const p = pointAt(e);
    setDrag({ from: p, to: p });
    setHover(null);
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pan.current) {
      const now = grip();
      if (now) zoomTo(pan.current.base, pointers.current.size > 1 ? Math.max(1, now.distance) / pan.current.distance : 1, pan.current.at, now.x, now.y);
      return;
    }
    const p = pointAt(e);
    if (drag) setDrag({ ...drag, to: p });
    else if (e.pointerType === 'mouse') setHover(p);
  };
  /** Палец или кнопку отпустили. true — это был конец сдвига, а не рисования. */
  const release = (e: PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    if (!pan.current) return false;
    // Остался один палец — ждём, пока отпустят и его: рисовать им сейчас никто не собирался.
    if (pointers.current.size === 0) pan.current = null;
    else startPan();
    return true;
  };
  const onUp = (e: PointerEvent<SVGSVGElement>) => {
    if (release(e) || !drag) return;
    const { from } = drag;
    const to = pointAt(e);
    setDrag(null);
    const stroke = strokeOf(tool, from, to, work);
    if (stroke) apply(stroke.change, stroke.autoDoors);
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
        onPointerCancel={(e) => {
          release(e);
          setDrag(null);
        }}
        onContextMenu={(e) => e.preventDefault()}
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
        <Preview preview={previewOf(tool, drag, hover, work)} />
      </svg>

      <div className="plan-draw-zoom" role="group" aria-label="Масштаб">
        <button type="button" onClick={() => zoomStep(1.4)} aria-label="Ближе" title="Ближе (колесо)">
          +
        </button>
        <button type="button" onClick={() => zoomStep(1 / 1.4)} aria-label="Дальше" title="Дальше (колесо)">
          −
        </button>
        <button type="button" onClick={showWhole} disabled={!zoomed} aria-label="Весь дом" title="Весь дом">
          ⤢
        </button>
      </div>

      <footer className="plan-draw-footer">
        <p className="plan-draw-hint">
          {active.hint} <span className="plan-draw-gestures">Два пальца — сдвинуть и увеличить.</span>
        </p>
        <PlanTools tool={tool} onPick={setTool} />
      </footer>
      <Notice notice={notice} />
    </div>
  );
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
function Preview({ preview }: { preview: StrokePreview | null }) {
  switch (preview?.kind) {
    case 'rect': {
      const { rect } = preview;
      return (
        <g className="plan-draw-preview" data-cut={preview.cut}>
          <rect x={rect.x} y={rect.z} width={rect.w} height={rect.h} />
          <text x={rect.x + rect.w / 2} y={rect.z - 0.35}>
            {preview.label}
          </text>
        </g>
      );
    }
    case 'line': {
      const { a, b } = preview;
      return (
        <g className="plan-draw-preview" data-cut={preview.cut}>
          <path d={`M${a.x} ${a.z}L${b.x} ${b.z}`} />
          <text x={(a.x + b.x) / 2} y={(a.z + b.z) / 2 - 0.4}>
            {preview.label}
          </text>
        </g>
      );
    }
    case 'door':
      return <path d={linePath(preview.door.alongX, preview.door.line, preview.door.at, DOOR_WIDTH)} className="plan-draw-ghost" data-cut={preview.cut} />;
    case 'edge':
      return <path d={linePath(preview.alongX, preview.line, preview.i, 1)} className="plan-draw-ghost" data-cut />;
    case 'node':
      return <circle cx={preview.x} cy={preview.z} r={0.18} className="plan-draw-node" />;
    default:
      return null;
  }
}
