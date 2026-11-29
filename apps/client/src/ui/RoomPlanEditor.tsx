import { CELL_SIZE, type RoomLayout, type RoomShape } from '@interna/shared';
import { useWorldStore } from '../store/worldStore';
import { useEditorStore } from '../store/editorStore';
import { footprintOf, isFlat } from '../editor/placement';
import { dodgeFurniture } from '../editor/reshape';
import { CATALOG } from '../catalog/catalog';
import {
  DOOR_WIDTH,
  LAYOUT_KINDS,
  LAYOUT_LABELS,
  MAX_SIDE,
  MIN_ROOM,
  MIN_SIDE,
  SHAPE_LABELS,
  addLayout,
  clampLayout,
  clampShape,
  cutLimits,
  defaultShape,
  floorCells,
  floorOutlines,
  houseOf,
  planValid,
  roomCount,
  roomName,
  shapeFits,
  splitAxes,
  type LayoutKind,
  type RoomPlan,
} from '../scene/roomPlan';

type Kind = RoomShape['kind'] | 'rect';
const KINDS: Kind[] = ['rect', 'l', 't', 'u'];
const MIN_CUT = 2;

const meters = (cells: number) => (cells * CELL_SIZE).toLocaleString('ru-RU', { maximumFractionDigits: 1 });
const squareMeters = (cells: number) => (cells * CELL_SIZE * CELL_SIZE).toLocaleString('ru-RU', { maximumFractionDigits: 1 });

/** Размер и форма комнаты. Меняется сразу; вещи, которым план мешает, переставляются, и каждый шаг можно отменить. */
export function RoomPlanEditor() {
  const room = useWorldStore((s) => s.world.room);
  const objects = useWorldStore((s) => s.world.objects);
  const history = useEditorStore((s) => s.reshapeHistory);
  const { reshape, undoReshape } = useEditorStore.getState();
  const { size, shape, layout, custom } = room;
  const kind: Kind = shape?.kind ?? 'rect';
  // Отменять можно, пока после перестройки ничего не двигали: иначе вещи вернулись бы не туда, где их оставили.
  const canUndo = history.length > 0 && history.at(-1)!.after === objects;

  const setSize = (patch: Partial<typeof size>) => {
    const next = { ...size, ...patch };
    reshape({ size: next, shape: clampShape(next, shape), layout: clampLayout(next, layout) });
  };
  const setKind = (next: Kind) => reshape({ size, shape: next === 'rect' ? undefined : defaultShape(size, next), layout });
  const setCut = (patch: Partial<RoomShape>) => shape && reshape({ size, shape: clampShape(size, { ...shape, ...patch }), layout });
  const setLayout = (next: LayoutKind | null) => {
    if (!next) return reshape({ size, shape });
    // Комнаты уже есть — новые стены в том же доме; первая планировка — пристройка к нынешней комнате.
    const axes = splitAxes(next);
    const inPlace = (layout || custom) && clampLayout(size, { kind: next, a: next === layout?.kind ? layout.a : Math.floor(size[axes.a] / 2), b: axes.b ? Math.floor(size[axes.b] / 2) : 0 });
    if (inPlace && planValid({ size, shape, layout: inPlace })) return reshape(dodgeFurniture({ size, shape, layout: inPlace }, objects));
    const added = addLayout(size, next);
    // Вырез у пристройки ни к чему: он был у одной комнаты.
    return added ? reshape(dodgeFurniture(added, objects)) : false;
  };
  const setSplit = (patch: Partial<RoomLayout>) => layout && reshape({ size, shape, layout: clampLayout(size, { ...layout, ...patch }) });
  const moveDoor = (key: string, at: number) => layout && reshape({ size, shape, layout: { ...layout, doors: { ...layout.doors, [key]: at } } });
  const turn = () => {
    if (!shape) return;
    // Боком вырез может и не поместиться — тогда сразу к следующей стороне.
    for (let i = 1; i <= 3; i++) {
      const next = clampShape(size, { ...shape, turn: ((shape.turn + i) % 4) as RoomShape['turn'] });
      if (next && planValid({ size, shape: next, layout })) return reshape({ size, shape: next, layout });
    }
  };

  const limits = shape && cutLimits(size, shape);
  const house = houseOf(room);
  const axes = layout && splitAxes(layout.kind);
  const shapeAllowed = (item: Kind) => item === 'rect' || (shapeFits(size, { kind: item, turn: 0 }) && planValid({ size, shape: defaultShape(size, item), layout }));

  return (
    <>
      <MiniPlan />
      <p className="plan-summary">
        {custom ? `Свой план, комнат: ${roomCount(room)}` : layout ? `Комнат: ${roomCount(room)}` : SHAPE_LABELS[kind]}, {meters(size.w)} × {meters(size.h)} м · {squareMeters(floorCells(room))} м²
      </p>

      <button type="button" className="book-submit plan-open" onClick={() => useEditorStore.getState().setDrawing(true)}>
        ✏️ Нарисовать план
      </button>
      <button type="button" className="chip plan-build" onClick={() => useEditorStore.getState().setBuildTool('room')}>
        🧱 Строить прямо в комнате
      </button>

      <span className="style-picker-label">{custom ? 'Вместо своего плана — готовый' : 'Комнаты'}</span>
      <div className="chip-row plan-kinds" role="group" aria-label="Планировка">
        <button type="button" className="chip chip-small" aria-pressed={!layout && !custom} onClick={() => (layout || custom) && setLayout(null)}>
          Одна
        </button>
        {LAYOUT_KINDS.map((item) => (
          <button key={item} type="button" className="chip chip-small" aria-pressed={layout?.kind === item} onClick={() => layout?.kind !== item && setLayout(item)}>
            {LAYOUT_LABELS[item]}
          </button>
        ))}
      </div>
      {layout && axes && (
        <>
          <Stepper
            label={axes.a === 'w' ? 'Стена слева на' : 'Стена сзади на'}
            value={layout.a}
            min={MIN_ROOM}
            max={size[axes.a] - MIN_ROOM}
            onChange={(a) => setSplit({ a })}
          />
          {axes.b && (
            <Stepper
              label={axes.b === 'w' ? 'Стена слева на' : 'Стена сзади на'}
              value={layout.b}
              min={MIN_ROOM}
              max={size[axes.b] - MIN_ROOM}
              onChange={(b) => setSplit({ b })}
            />
          )}
          {house.doors.map((door) => (
            <DoorStepper
              key={door.key}
              label={`${roomName(room, door.rooms[0])} — ${roomName(room, door.rooms[1])}`}
              at={door.at}
              spots={door.spots}
              onChange={(at) => moveDoor(door.key, at)}
            />
          ))}
        </>
      )}

      {!custom && (
      <>
      <span className="style-picker-label">Форма</span>

      <div className="chip-row plan-kinds" role="group" aria-label="Форма комнаты">
        {KINDS.map((item) => (
          <button
            key={item}
            type="button"
            className="chip chip-small"
            aria-pressed={kind === item}
            disabled={item !== kind && !shapeAllowed(item)}
            onClick={() => item !== kind && setKind(item)}
          >
            {SHAPE_LABELS[item]}
          </button>
        ))}
      </div>

      <Stepper label="Ширина" value={size.w} min={MIN_SIDE} max={MAX_SIDE} onChange={(w) => setSize({ w })} />
      <Stepper label="Глубина" value={size.h} min={MIN_SIDE} max={MAX_SIDE} onChange={(h) => setSize({ h })} />
      {shape && limits && (
        <>
          <Stepper
            label={shape.kind === 'u' ? 'Ширина ниши' : 'Ширина выреза'}
            value={shape.cutW}
            min={MIN_CUT}
            max={limits.w}
            onChange={(cutW) => setCut({ cutW })}
          />
          <Stepper
            label={shape.kind === 'u' ? 'Глубина ниши' : 'Глубина выреза'}
            value={shape.cutH}
            min={MIN_CUT}
            max={limits.h}
            onChange={(cutH) => setCut({ cutH })}
          />
        </>
      )}

      </>
      )}

      <div className="chip-row plan-actions">
        {shape && (
          <button type="button" className="chip" onClick={turn}>
            Повернуть форму
          </button>
        )}
        <button type="button" className="chip" onClick={undoReshape} disabled={!canUndo}>
          Отменить шаг
        </button>
      </div>
      <p className="panel-note">Новые комнаты пристраиваются к нынешней, дом растёт вправо и вперёд. Ничего не пропадёт: вещи, которым не хватило места, сами встанут рядом.</p>
    </>
  );
}

function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <span className="stepper-label">{label}</span>
      <button type="button" onClick={() => onChange(value - 1)} disabled={value <= min} aria-label={`${label}: меньше`}>
        −
      </button>
      <span className="stepper-value" aria-live="polite">
        {meters(value)} м
      </span>
      <button type="button" onClick={() => onChange(value + 1)} disabled={value >= max} aria-label={`${label}: больше`}>
        +
      </button>
    </div>
  );
}

/** Сдвинуть дверь вдоль стены. */
function DoorStepper({ label, at, spots, onChange }: { label: string; at: number; spots: number[]; onChange: (at: number) => void }) {
  return (
    <div className="stepper" role="group" aria-label={`Дверь ${label}`}>
      <span className="stepper-label">🚪 {label}</span>
      <button type="button" onClick={() => onChange(at - 1)} disabled={at <= spots[0]!} aria-label={`Дверь ${label}: сдвинуть назад`}>
        ←
      </button>
      <button type="button" onClick={() => onChange(at + 1)} disabled={at >= spots.at(-1)!} aria-label={`Дверь ${label}: сдвинуть вперёд`}>
        →
      </button>
    </div>
  );
}

/** План сверху: контур комнаты и мебель. Масштаб постоянный — видно, как комната растёт. */
function MiniPlan() {
  const room = useWorldStore((s) => s.world.room);
  const objects = useWorldStore((s) => s.world.objects);
  const character = useWorldStore((s) => s.world.character.pos);
  const { size }: RoomPlan = room;
  const { innerLines, doors } = houseOf(room);
  const path = floorOutlines(room)
    .map((loop) => `${loop.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.z}`).join('')}Z`)
    .join('');
  return (
    <svg
      className="mini-plan"
      viewBox={`${(size.w - MAX_SIDE) / 2 - 0.5} ${(size.h - MAX_SIDE) / 2 - 0.5} ${MAX_SIDE + 1} ${MAX_SIDE + 1}`}
      role="img"
      aria-label="План комнаты сверху"
    >
      <path d={path} fillRule="evenodd" className="mini-plan-floor" />
      {objects.map((object) => {
        const def = CATALOG[object.defId];
        if (!def || def.mount) return null;
        const fp = footprintOf(object.defId, object.rotation);
        return (
          <rect
            key={object.id}
            x={object.pos.x + 0.1}
            y={object.pos.z + 0.1}
            width={fp.w - 0.2}
            height={fp.h - 0.2}
            rx={0.25}
            className={isFlat(object.defId) ? 'mini-plan-rug' : 'mini-plan-object'}
          />
        );
      })}
      {innerLines.map((wall, i) => (
        <path key={i} d={wall.alongX ? `M${wall.from} ${wall.line}H${wall.to}` : `M${wall.line} ${wall.from}V${wall.to}`} className="mini-plan-wall" />
      ))}
      {doors.map((door) => (
        <path
          key={door.key}
          d={door.alongX ? `M${door.at} ${door.line}h${DOOR_WIDTH}` : `M${door.line} ${door.at}v${DOOR_WIDTH}`}
          className="mini-plan-door"
        />
      ))}
      <circle cx={character.x + 0.5} cy={character.z + 0.5} r={0.35} className="mini-plan-character" />
    </svg>
  );
}
