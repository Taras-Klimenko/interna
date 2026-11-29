import { create } from 'zustand';
import type { GridPos, PlacedObject, RoomConfig, Rotation } from '@interna/shared';
import { useWorldStore, type RoomPlanExtra } from './worldStore';
import { useCharacterStore } from './characterStore';
import { useUiStore } from './uiStore';
import { furnitureCells, reshapeObjects } from '../editor/reshape';
import { finishPlan, startWork, type PlanWork } from '../editor/customPlan';
import type { Tool } from '../editor/strokes';
import { CELL_SIZE, type GridSize } from '@interna/shared';
import { houseOf, planValid, roomSurfaces, type RoomPlan } from '../scene/roomPlan';
import { canPlace, clampToRoom, findFreeSpot, findFreeWallSpot, footprintOf, isWallMounted, nextRotation } from '../editor/placement';

/**
 * Предмет «в руке»: новый из каталога (sourceId = null) или уже стоящий, который переносим.
 * offset — какая клетка предмета находится под курсором, чтобы он не «прыгал» при захвате.
 */
export interface Draft {
  defId: string;
  rotation: Rotation;
  pos: GridPos;
  offset: GridPos;
  sourceId: string | null;
  valid: boolean;
}

interface EditorStore {
  /** Режим расстановки включён. */
  active: boolean;
  selectedId: string | null;
  draft: Draft | null;
  /** Нажали на стоящий предмет, но ещё не сдвинули: это может быть и клик (выбор), и начало переноса. */
  grab: { id: string; cell: GridPos; clientX: number; clientY: number } | null;
  /** Короткое сообщение для пользователя («Здесь не поместится»). */
  notice: { text: string; seq: number } | null;
  notify: (text: string) => void;

  setActive: (active: boolean) => void;
  select: (id: string | null) => void;
  setGrab: (grab: EditorStore['grab']) => void;
  /** Взять из каталога новый предмет. */
  startPlacing: (defId: string) => void;
  /** Начать переносить стоящий предмет, ухватив его за клетку grabCell. */
  startMoving: (id: string, grabCell: GridPos) => void;
  /** Курсор над клеткой cell — двигаем предмет в руке. Настенному предмету передаём и поворот: к какой стене он прижат. */
  moveDraftTo: (cell: GridPos, rotation?: Rotation) => void;
  /** Поставить предмет из руки. false — не поместился. */
  commit: () => boolean;
  cancel: () => void;
  rotate: () => void;
  removeSelected: () => void;
  /** Новый размер или форма комнаты: вещи переставляются сами. false — чему-то не хватило места, всё осталось как было. */
  reshape: (plan: RoomPlan) => boolean;
  /** Стройка в 3D: выбранный инструмент; null — обычная расстановка. */
  buildTool: Tool | null;
  setBuildTool: (tool: Tool | null) => void;
  /** Открыт чертёж — рисование плана. */
  drawing: boolean;
  setDrawing: (drawing: boolean) => void;
  /**
   * Правка нарисованного плана (editor/customPlan). Возвращает сдвиг клеток (дом вырос влево или назад) или null —
   * так нельзя, всё осталось как было. autoDoors: false — не ставить двери самим (убирают дверь).
   */
  drawPlan: (change: (work: PlanWork) => void, autoDoors?: boolean) => GridPos | null;
  /** Перестройки за этот заход в режим расстановки: комната, вещи и место персонажа до шага и вещи сразу после него. */
  reshapeHistory: { room: RoomConfig; objects: PlacedObject[]; character: GridPos; after: PlacedObject[]; shift: GridPos }[];
  /** Возвращает, на сколько сдвинулись клетки дома (или null — отменять нечего). */
  undoReshape: () => GridPos | null;
}

/** Клетки, занятые персонажем: на них мебель ставить нельзя. */
function characterCells(): GridPos[] {
  const cells = [useWorldStore.getState().world.character.pos];
  const target = useCharacterStore.getState().target;
  if (target) cells.push(target);
  return cells;
}

function centerOffset(defId: string, rotation: Rotation): GridPos {
  const fp = footprintOf(defId, rotation);
  return { x: Math.floor((fp.w - 1) / 2), z: Math.floor((fp.h - 1) / 2) };
}

function withValidity(draft: Omit<Draft, 'valid'>): Draft {
  const { world } = useWorldStore.getState();
  const valid = canPlace(
    { defId: draft.defId, pos: draft.pos, rotation: draft.rotation, ignoreId: draft.sourceId },
    world.room,
    world.objects,
    characterCells(),
  );
  return { ...draft, valid };
}

export const useEditorStore = create<EditorStore>()((set, get) => {
  const notify = (text: string) => set((s) => ({ notice: { text, seq: (s.notice?.seq ?? 0) + 1 } }));

  /**
   * Дом стоит серединой в начале координат: вырос — и весь сдвинулся. Говорим камере, на сколько, чтобы она
   * сдвинулась вместе с ним и дом на экране не прыгнул (CameraRig).
   */
  function keepInView(before: GridSize, after: GridSize, shift: GridPos) {
    const x = shift.x * CELL_SIZE - ((after.w - before.w) * CELL_SIZE) / 2;
    const z = shift.z * CELL_SIZE - ((after.h - before.h) * CELL_SIZE) / 2;
    if (x || z) useUiStore.setState((s) => ({ houseMoved: { x, z, seq: s.houseMoved.seq + 1 } }));
  }

  /** Применить новый план: вещи переставляются сами. shift — на сколько сдвинулись клетки дома. */
  function applyPlan(plan: RoomPlan, extra: RoomPlanExtra, shift: GridPos = { x: 0, z: 0 }) {
    const { world, setRoomPlan } = useWorldStore.getState();
    const moved = shift.x || shift.z;
    const move = (pos: GridPos) => ({ x: pos.x + shift.x, z: pos.z + shift.z });
    const objects = moved ? world.objects.map((object) => ({ ...object, pos: move(object.pos) })) : world.objects;
    const result = reshapeObjects(world.room, plan, objects);
    if (!result.ok) {
      notify(`Не хватает места: ${result.name}. Уберите что-нибудь и попробуйте снова`);
      return false;
    }
    set({ draft: null, grab: null });
    keepInView(world.room.size, plan.size, shift);
    // Без перестановок массив всё равно новый: по нему видно, что после этого шага ничего не двигали.
    setRoomPlan(plan, [...result.objects], { ...extra, ...(moved ? { character: move(world.character.pos) } : {}) });
    const after = useWorldStore.getState().world.objects;
    set((s) => ({ reshapeHistory: [...s.reshapeHistory, { room: world.room, objects: world.objects, character: world.character.pos, after, shift }] }));
    if (result.moved > 0) notify(result.moved === 1 ? 'Одной вещи пришлось подвинуться' : `Подвинулось вещей: ${result.moved}`);
    return true;
  }

  return {
    active: false,
    selectedId: null,
    draft: null,
    grab: null,
    notice: null,
    notify,
    reshapeHistory: [],
    drawing: false,
    buildTool: null,
    setBuildTool: (buildTool) => {
      // Строим по всему дому: стены, загораживающие пол, опущены.
      if (buildTool) useUiStore.getState().setFocusRoom(null);
      set({ buildTool, draft: null, grab: null, selectedId: null });
    },
    setDrawing: (drawing) => set({ drawing, draft: null, grab: null, selectedId: null }),

    setActive: (active) => set({ active, drawing: false, buildTool: null, draft: null, grab: null, selectedId: null, notice: null, reshapeHistory: [] }),

    select: (id) => set({ selectedId: id }),
    setGrab: (grab) => set({ grab }),

    startPlacing: (defId) => {
      const { world } = useWorldStore.getState();
      if (isWallMounted(defId)) {
        const spot = findFreeWallSpot(defId, world.room, world.objects, useUiStore.getState().focusRoom) ?? { pos: { x: 0, z: 0 }, rotation: 0 as Rotation };
        set({ selectedId: null, draft: withValidity({ defId, ...spot, offset: { x: 0, z: 0 }, sourceId: null }) });
        return;
      }
      const rotation: Rotation = 0;
      const fp = footprintOf(defId, rotation);
      // Смотрите на одну из комнат — новое появляется в ней.
      const area = houseOf(world.room).rooms[useUiStore.getState().focusRoom ?? -1] ?? { x: 0, z: 0, ...world.room.size };
      const center = { x: area.x + Math.floor((area.w - fp.w) / 2), z: area.z + Math.floor((area.h - fp.h) / 2) };
      // Показываем предмет сразу на ближайшем свободном месте у центра, чтобы его было видно и без мыши (на телефоне).
      const pos = findFreeSpot({ defId, pos: center, rotation }, world.room, world.objects, characterCells()) ?? center;
      set({
        selectedId: null,
        draft: withValidity({ defId, rotation, pos, offset: centerOffset(defId, rotation), sourceId: null }),
      });
    },

    startMoving: (id, grabCell) => {
      const object = useWorldStore.getState().world.objects.find((o) => o.id === id);
      if (!object) return;
      const fp = footprintOf(object.defId, object.rotation);
      const offset = {
        x: Math.min(Math.max(grabCell.x - object.pos.x, 0), fp.w - 1),
        z: Math.min(Math.max(grabCell.z - object.pos.z, 0), fp.h - 1),
      };
      set({
        selectedId: id,
        draft: withValidity({ defId: object.defId, rotation: object.rotation, pos: object.pos, offset, sourceId: id }),
      });
    },

    moveDraftTo: (cell, rotation) => {
      const { draft } = get();
      if (!draft) return;
      const room = useWorldStore.getState().world.room.size;
      const facing = rotation ?? draft.rotation;
      const pos = clampToRoom(
        { x: cell.x - draft.offset.x, z: cell.z - draft.offset.z },
        footprintOf(draft.defId, facing),
        room,
      );
      if (pos.x === draft.pos.x && pos.z === draft.pos.z && facing === draft.rotation) return;
      set({ draft: withValidity({ ...draft, pos, rotation: facing }) });
    },

    commit: () => {
      const { draft } = get();
      if (!draft) return false;
      const checked = withValidity(draft);
      if (!checked.valid) {
        notify('Здесь не поместится');
        // Переносимый предмет возвращается на место, новый остаётся в руке — можно попробовать снова.
        if (checked.sourceId) set({ draft: null });
        else set({ draft: checked });
        return false;
      }
      const world = useWorldStore.getState();
      if (checked.sourceId) {
        world.moveObject(checked.sourceId, checked.pos, checked.rotation);
        set({ draft: null, selectedId: checked.sourceId });
      } else {
        const id = world.addObject(checked.defId, checked.pos, checked.rotation);
        set({ draft: null, selectedId: id });
      }
      return true;
    },

    cancel: () => {
      const { draft } = get();
      if (draft) set({ draft: null });
      else set({ selectedId: null });
    },

    rotate: () => {
      const { draft, selectedId } = get();
      const { world, moveObject } = useWorldStore.getState();
      const defId = draft?.defId ?? world.objects.find((o) => o.id === selectedId)?.defId;
      if (defId && isWallMounted(defId)) {
        notify('Настенный предмет смотрит в комнату — перетащите его на другую стену');
        return;
      }

      if (draft) {
        // Поворачиваем вокруг клетки под курсором.
        const pivot = { x: draft.pos.x + draft.offset.x, z: draft.pos.z + draft.offset.z };
        const rotation = nextRotation(draft.rotation);
        const offset = centerOffset(draft.defId, rotation);
        const pos = clampToRoom(
          { x: pivot.x - offset.x, z: pivot.z - offset.z },
          footprintOf(draft.defId, rotation),
          world.room.size,
        );
        set({ draft: withValidity({ ...draft, rotation, offset, pos }) });
        return;
      }

      const object = world.objects.find((o) => o.id === selectedId);
      if (!object) return;
      // Поворачиваем на месте, сохраняя центр предмета.
      const rotation = nextRotation(object.rotation);
      const before = centerOffset(object.defId, object.rotation);
      const after = centerOffset(object.defId, rotation);
      const pos = clampToRoom(
        { x: object.pos.x + before.x - after.x, z: object.pos.z + before.z - after.z },
        footprintOf(object.defId, rotation),
        world.room.size,
      );
      const ok = canPlace({ defId: object.defId, pos, rotation, ignoreId: object.id }, world.room, world.objects, characterCells());
      if (ok) moveObject(object.id, pos, rotation);
      else notify('Для поворота не хватает места');
    },

    reshape: (plan) => {
      const { room } = useWorldStore.getState().world;
      if (!planValid(plan)) {
        notify('Так комнаты не поместятся или останутся без прохода');
        return false;
      }
      // От нарисованного плана — к готовому: отделка первой комнаты снова «общая».
      return applyPlan(plan, room.custom && !plan.custom ? roomSurfaces(room, 0) : {});
    },

    drawPlan: (change, autoDoors = true) => {
      const { world } = useWorldStore.getState();
      const work = startWork(world.room);
      change(work);
      const result = finishPlan(work, world.room, furnitureCells(world.objects), autoDoors);
      if (!result.ok) {
        notify(result.error);
        return null;
      }
      return applyPlan(result.plan, { rooms: result.rooms }, result.shift) ? result.shift : null;
    },

    undoReshape: () => {
      const last = get().reshapeHistory.at(-1);
      const { world, setRoomPlan } = useWorldStore.getState();
      if (!last || last.after !== world.objects) return null;
      set((s) => ({ draft: null, grab: null, reshapeHistory: s.reshapeHistory.slice(0, -1) }));
      const { size, shape, layout, custom, rooms, floor, wall } = last.room;
      const back = { x: 0 - last.shift.x, z: 0 - last.shift.z };
      keepInView(world.room.size, size, back);
      // Номера комнат у нарисованного плана меняются вместе с ним — названия и отделку возвращаем тоже.
      const names = custom || world.room.custom ? { rooms, floor, wall } : {};
      setRoomPlan({ size, shape, layout, custom }, last.objects, { ...names, character: last.character });
      return back;
    },

    removeSelected: () => {
      const { draft, selectedId } = get();
      const id = draft?.sourceId ?? (draft ? null : selectedId);
      if (draft) set({ draft: null });
      if (id) {
        useWorldStore.getState().removeObject(id);
        set({ selectedId: null });
      }
    },
  };
});
