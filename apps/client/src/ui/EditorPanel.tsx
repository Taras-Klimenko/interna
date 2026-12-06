import { useEffect, useState } from 'react';
import { CELL_SIZE, type GridSize } from '@interna/shared';
import { CATALOG } from '../catalog/catalog';
import { useEditorStore } from '../store/editorStore';
import { useWorldStore } from '../store/worldStore';
import { Notice } from './Notice';
import { RoomPlanEditor } from './RoomPlanEditor';
import { PlanDraw } from './PlanDraw';
import { BuildBar } from './BuildBar';
import { useUiStore } from '../store/uiStore';
import { MAX_LEVELS, activeLevel, levelName, levelsOf } from '../scene/levels';
import { houseOf, roomCount, roomName, roomSurfaces } from '../scene/roomPlan';
import { FLOOR_STYLES, WALL_STYLES, floorStyle, surfacePreview, wallStyle, type SurfaceStyle } from '../scene/roomStyles';

const NARROW = '(max-width: 767px)';
const isNarrow = () => typeof window !== 'undefined' && window.matchMedia(NARROW).matches;

const meters = (cells: number) => (cells * CELL_SIZE).toLocaleString('ru-RU', { maximumFractionDigits: 1 });
const sizeLabel = (fp: GridSize) => `${meters(fp.w)} × ${meters(fp.h)} м`;

const CATALOG_ITEMS = Object.values(CATALOG);
/** Входная дверь — только на первом этаже: снаружи она стоит на земле. */
const UPSTAIRS_ITEMS = CATALOG_ITEMS.filter((def) => !def.components.some((c) => c.type === 'entrance'));
const hasStairs = (def: (typeof CATALOG_ITEMS)[number]) => def.components.some((c) => c.type === 'stairs');

/** Панель режима расстановки: каталог предметов и действия с выбранным предметом. */
export function EditorPanel() {
  const draft = useEditorStore((s) => s.draft);
  const selectedId = useEditorStore((s) => s.selectedId);
  const notice = useEditorStore((s) => s.notice);
  const drawing = useEditorStore((s) => s.drawing);
  const buildTool = useEditorStore((s) => s.buildTool);
  const { startPlacing, rotate, removeSelected, cancel } = useEditorStore.getState();
  const selected = useWorldStore((s) => s.world.objects.find((o) => o.id === selectedId) ?? null);
  const resetRoom = useWorldStore((s) => s.resetRoom);
  const [collapsed, setCollapsed] = useState(isNarrow);
  const [tab, setTab] = useState<'furniture' | 'room'>('furniture');
  const upstairs = useWorldStore((s) => activeLevel(s.world) > 0);
  // Лестница ведёт на этаж выше — на верхнем этаже её не поставить.
  const topFloor = useWorldStore((s) => levelsOf(s.world).at(-1)!.level === activeLevel(s.world));

  // Клавиши режима расстановки.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const editor = useEditorStore.getState();
      // На чертеже и при стройке свои клавиши.
      if (editor.drawing || editor.buildTool) return;
      if (e.code === 'KeyR') editor.rotate();
      else if (e.code === 'Delete' || e.code === 'Backspace') editor.removeSelected();
      else if (e.code === 'Escape') editor.cancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const pick = (defId: string) => {
    startPlacing(defId);
    // На телефоне панель закрывает полкомнаты: сворачиваем, чтобы было видно, куда ставить.
    if (isNarrow()) setCollapsed(true);
  };

  const onReset = () => {
    if (window.confirm('Вернуть стартовую комнату? Размер, форма, другие комнаты и текущая расстановка пропадут.')) {
      cancel();
      useEditorStore.getState().select(null);
      resetRoom();
    }
  };

  const activeDefId = draft?.defId ?? selected?.defId ?? null;
  const activeDef = activeDefId ? CATALOG[activeDefId] : undefined;
  const canRemove = draft ? draft.sourceId !== null : selected !== null;

  return (
    <>
      {/* При стройке панель не нужна — только инструменты внизу. */}
      <aside className="panel" data-collapsed={collapsed} aria-label="Расстановка" hidden={buildTool !== null}>
        <button
          type="button"
          className="panel-toggle"
          aria-expanded={!collapsed}
          aria-controls="editor-panel-body"
          onClick={() => setCollapsed((c) => !c)}
        >
          <span className="panel-title">Расстановка</span>
          <span className="panel-chevron" aria-hidden="true">
            ▾
          </span>
        </button>

        <div id="editor-panel-body" className="panel-body" hidden={collapsed}>
          <div className="chip-row editor-tabs" role="tablist" aria-label="Что менять">
            <button type="button" role="tab" className="chip" aria-selected={tab === 'furniture'} aria-pressed={tab === 'furniture'} onClick={() => setTab('furniture')}>
              Мебель
            </button>
            <button type="button" role="tab" className="chip" aria-selected={tab === 'room'} aria-pressed={tab === 'room'} onClick={() => setTab('room')}>
              Комната
            </button>
          </div>

          {tab === 'furniture' && (
          <section className="panel-section">
            <h3>Каталог</h3>
            <ul className="catalog">
              {(upstairs ? UPSTAIRS_ITEMS : CATALOG_ITEMS).filter((def) => !topFloor || !hasStairs(def)).map((def) => (
                <li key={def.id}>
                  <button
                    type="button"
                    className="catalog-item"
                    aria-pressed={draft?.defId === def.id && draft.sourceId === null}
                    onClick={() => pick(def.id)}
                  >
                    <span className="catalog-swatch" style={{ background: def.placeholderColor }} aria-hidden="true" />
                    <span className="catalog-name">{def.name}</span>
                    <span className="catalog-size">{sizeLabel(def.footprint)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
          )}

          {tab === 'room' && (
          <>
          <section className="panel-section">
            <h3>Этажи</h3>
            <LevelControls />
          </section>
          <section className="panel-section">
            <h3>Размер и форма</h3>
            <RoomPlanEditor />
          </section>
          <section className="panel-section">
            <h3>Отделка</h3>
            <RoomStylePickers />
            <button type="button" className="chip" onClick={onReset}>
              Сбросить комнату
            </button>
            <p className="panel-note">Всё сохраняется автоматически.</p>
          </section>
          </>
          )}
        </div>
      </aside>

      {/* Действия с предметом — внизу, рядом с пальцем и курсором, и видны даже при свёрнутой панели. */}
      {activeDef && (
        <div className="object-bar" role="toolbar" aria-label={`Предмет: ${activeDef.name}`}>
          <span className="object-bar-name">
            {activeDef.name}
            {draft && <span className={draft.valid ? 'object-bar-ok' : 'object-bar-bad'}>{draft.valid ? ' · можно поставить' : ' · не помещается'}</span>}
          </span>
          {/* Настенный предмет поворачивается сам — смотрит от стены, к которой его прижали. */}
          {!activeDef.mount && (
            <button type="button" onClick={rotate} title="Повернуть (R)">
              Повернуть
            </button>
          )}
          {canRemove && (
            <button type="button" onClick={removeSelected} title="Убрать из комнаты (Del)">
              Убрать
            </button>
          )}
          <button type="button" onClick={cancel} title="Esc">
            {draft ? 'Отмена' : 'Снять выбор'}
          </button>
        </div>
      )}

      {buildTool && <BuildBar tool={buildTool} />}
      {drawing ? <PlanDraw /> : <Notice notice={notice} />}
    </>
  );
}

/** Этажи: достроить сверху, убрать верхний. План и вещи у каждого этажа свои; открыт тот, что выбран слева. */
function LevelControls() {
  const world = useWorldStore((s) => s.world);
  const levels = levelsOf(world);
  const active = activeLevel(world);
  const top = levels.at(-1)!;
  const notify = useEditorStore.getState().notify;
  return (
    <>
      <p className="plan-summary">
        {levels.length === 1 ? 'Дом в один этаж' : `Этажей: ${levels.length}, открыт ${levelName(active).toLowerCase()}`}
      </p>
      <div className="chip-row plan-actions">
        <button
          type="button"
          className="chip"
          disabled={levels.length >= MAX_LEVELS}
          onClick={() => {
            if (useWorldStore.getState().addLevel()) notify(`Достроен ${levelName(top.level + 1).toLowerCase()} — по контуру нижнего, одной комнатой`);
          }}
        >
          ＋ Этаж сверху
        </button>
        {levels.length > 1 && (
          <button
            type="button"
            className="chip"
            onClick={() => {
              const refusal = useWorldStore.getState().removeLevel();
              notify(refusal ?? `${levelName(top.level)} убран`);
            }}
          >
            Убрать {levelName(top.level).toLowerCase()}
          </button>
        )}
      </div>
      {levels.length > 1 && <p className="panel-note">Чтобы ходить между этажами, поставьте лестницу из каталога на нижнем этаже: наверху над ней появится проём.</p>}
    </>
  );
}

/** Выбор пола и обоев: образцы с настоящим узором. */
function RoomStylePickers() {
  const room = useWorldStore((s) => s.world.room);
  const setRoomInfo = useWorldStore((s) => s.setRoomInfo);
  const setDoorStyle = useWorldStore((s) => s.setDoorStyle);
  const hasDoors = houseOf(room).doors.length > 0;
  const focus = useUiStore((s) => s.focusRoom);
  const count = roomCount(room);
  // Выбрана комната в переключателе — отделываем её; весь дом — первую.
  const index = focus !== null && focus < count ? focus : 0;
  const surfaces = roomSurfaces(room, index);
  return (
    <>
      {count > 1 && (
        <>
          <div className="chip-row plan-kinds" role="group" aria-label="Какую комнату отделываем">
            {Array.from({ length: count }, (_, i) => (
              <button key={i} type="button" className="chip chip-small" aria-pressed={i === index} onClick={() => useUiStore.getState().setFocusRoom(i)}>
                {roomName(room, i)}
              </button>
            ))}
          </div>
          <input
            key={index}
            className="panel-input room-name"
            defaultValue={roomName(room, index)}
            onChange={(e) => setRoomInfo(index, { name: e.target.value })}
            onBlur={(e) => (e.target.value = roomName(useWorldStore.getState().world.room, index))}
            maxLength={30}
            aria-label="Название комнаты"
            spellCheck={false}
          />
        </>
      )}
      <StylePicker label="Пол" styles={FLOOR_STYLES} current={floorStyle(surfaces.floor)} onPick={(id) => setRoomInfo(index, { floor: id })} />
      <StylePicker label="Стены" styles={WALL_STYLES} current={wallStyle(surfaces.wall)} onPick={(id) => setRoomInfo(index, { wall: id })} />
      {hasDoors && (
        <>
          <span className="style-picker-label">Между комнатами</span>
          <div className="chip-row plan-kinds" role="group" aria-label="Что в проёмах между комнатами">
            <button type="button" className="chip chip-small" aria-pressed={room.doorStyle !== 'arch'} onClick={() => setDoorStyle('leaf')}>
              Двери
            </button>
            <button type="button" className="chip chip-small" aria-pressed={room.doorStyle === 'arch'} onClick={() => setDoorStyle('arch')}>
              Открытые проёмы
            </button>
          </div>
        </>
      )}
    </>
  );
}

function StylePicker({
  label,
  styles,
  current,
  onPick,
}: {
  label: string;
  styles: SurfaceStyle[];
  current: SurfaceStyle;
  onPick: (id: string) => void;
}) {
  return (
    <div className="style-picker" role="group" aria-label={label}>
      <span className="style-picker-label">
        {label}: <b>{current.name}</b>
      </span>
      <div className="style-row">
        {styles.map((style) => (
          <button
            key={style.id}
            type="button"
            className="style-swatch"
            aria-pressed={style.id === current.id}
            aria-label={style.name}
            title={style.name}
            style={{ backgroundImage: `url(${surfacePreview(style)})` }}
            onClick={() => onPick(style.id)}
          />
        ))}
      </div>
    </div>
  );
}
