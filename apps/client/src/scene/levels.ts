import { createContext, useContext } from 'react';
import { CELL_SIZE, WALL_HEIGHT, type GridPos, type PlacedObject, type RoomConfig, type World } from '@interna/shared';
import { useWorldStore } from '../store/worldStore';

/**
 * Этажи. Открытый этаж лежит в world.room и world.objects — с ним работают редактор, персонаж и вся логика комнаты;
 * остальные — в world.levels. Переключение этажа меняет их местами.
 * У этажей общая точка отсчёта — сетка первого этажа: room.at — где на ней клетка (0, 0) этажа. Первый этаж стоит
 * серединой в начале координат, остальные — над ним со своим сдвигом.
 */

/** Толщина перекрытия между этажами. */
export const SLAB = 0.2;
/** От пола одного этажа до пола следующего. */
export const LEVEL_HEIGHT = WALL_HEIGHT + SLAB;
/** Сколько всего этажей можно. */
export const MAX_LEVELS = 3;

export const activeLevel = (world: World) => world.level ?? 0;
export const characterLevel = (world: World) => world.character.level ?? 0;

export interface LevelView {
  level: number;
  room: RoomConfig;
  objects: PlacedObject[];
  active: boolean;
}

/** Все этажи снизу вверх. */
export function levelsOf(world: World): LevelView[] {
  const active = activeLevel(world);
  return [
    { level: active, room: world.room, objects: world.objects, active: true },
    ...(world.levels ?? []).map((item) => ({ ...item, active: false })),
  ].sort((a, b) => a.level - b.level);
}

export function levelView(world: World, level: number): LevelView | undefined {
  return levelsOf(world).find((item) => item.level === level);
}

/** Вещи всех этажей: файлы, музыка, растения и знания персонажа — про весь дом. */
export function allObjects(world: World): PlacedObject[] {
  return [world.objects, ...(world.levels ?? []).map((item) => item.objects)].flat();
}

/** Вещи первого этажа (там входная дверь). */
export const groundObjects = (world: World) => levelView(world, 0)?.objects ?? world.objects;

/** Где в сцене середина этажа: его комната рисуется в группе с этим сдвигом. */
export function levelOffset(world: World, level: number) {
  const ground = levelView(world, 0)?.room ?? world.room;
  const room = levelView(world, level)?.room ?? world.room;
  const at = room.at ?? { x: 0, z: 0 };
  return {
    x: at.x * CELL_SIZE - (ground.size.w * CELL_SIZE) / 2 + (room.size.w * CELL_SIZE) / 2,
    y: level * LEVEL_HEIGHT,
    z: at.z * CELL_SIZE - (ground.size.h * CELL_SIZE) / 2 + (room.size.h * CELL_SIZE) / 2,
  };
}

/** Сдвиг открытого этажа в сцене: из координат сцены (точка луча, клика) — в координаты этажа и обратно. */
export function activeOffset() {
  const { world } = useWorldStore.getState();
  return levelOffset(world, activeLevel(world));
}

/** Середина клетки этажа в координатах сцены. */
export function cellInScene(world: World, level: number, cell: GridPos) {
  const room = levelView(world, level)?.room ?? world.room;
  const offset = levelOffset(world, level);
  return {
    x: offset.x + (cell.x + 0.5) * CELL_SIZE - (room.size.w * CELL_SIZE) / 2,
    z: offset.z + (cell.z + 0.5) * CELL_SIZE - (room.size.h * CELL_SIZE) / 2,
  };
}

/** Рисуется ли этаж как открытый (с ним можно работать) или как нижний — для вида. */
export const LevelContext = createContext<{ active: boolean }>({ active: true });
export const useLevelActive = () => useContext(LevelContext).active;

/** Номер этажа для людей: первый, второй… */
export const levelName = (level: number) => `${level + 1} этаж`;
