import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';
import type { Book, CharacterAppearance, ReadingProgress, GridPos, Photo, PlacedObject, RoomConfig, Rotation, Track, World } from '@interna/shared';
import { DEFAULT_PERSONALITY, PERSONALITY_MAX } from '../character/personalities';
import { buildOccupancy, nearestWalkable } from '../character/pathfinding';
import { DEFAULT_TEMPLATE, ROOM_TEMPLATES } from './roomTemplates';
import { CATALOG } from '../catalog/catalog';
import { DEFAULT_SIZE, type RoomPlan } from '../scene/roomPlan';
import { MAX_LEVELS, activeLevel, characterLevel, levelsOf } from '../scene/levels';
import { finishPlan, startWork } from '../editor/customPlan';
import { isStairs, syncStairs } from '../scene/stairs';
import type { HouseRoom } from '@interna/shared';

/** Стартовая расстановка: её же возвращает кнопка «Сбросить комнату» (если шаблон не выбран). */
const initialObjects: PlacedObject[] = DEFAULT_TEMPLATE.objects;

/** За столько часов без полива растение пересыхает полностью. */
const PLANT_DRY_HOURS = 72;

/** Имя персонажа по умолчанию; его можно поменять в панели персонажа. */
export const DEFAULT_CHARACTER_NAME = 'Ева';
/** Так персонажа звали по умолчанию в прошлых версиях прототипа. */
const OLD_DEFAULT_NAMES = ['Тест', 'Саша'];

/**
 * Мир из старой версии (из браузера или с сервера) — к нынешнему виду. Срабатывает один раз:
 * у старого мира нет характера, а после обновления он есть, и имя больше не трогаем.
 * Миры из версий до знакомства (онбординга) уже обжиты — знакомство им не показываем.
 */
function upgradeWorld(world: World): World {
  if (world.onboarded === undefined) world.onboarded = true;
  const character = world.character as World['character'] & { personality?: string };
  if (typeof character.personality !== 'string') {
    character.personality = DEFAULT_PERSONALITY;
    if (OLD_DEFAULT_NAMES.includes(character.name)) character.name = DEFAULT_CHARACTER_NAME;
  }
  return world;
}

/** Новые габариты, форма и планировка. Прямоугольная комната — без поля shape вовсе, одна комната — без layout. */
function applyPlan(room: RoomConfig, plan: RoomPlan) {
  room.size = { ...plan.size };
  if (plan.shape) room.shape = { ...plan.shape };
  else delete room.shape;
  if (plan.layout) room.layout = copyOf(plan.layout);
  else delete room.layout;
  if (plan.custom) room.custom = copyOf(plan.custom);
  else delete room.custom;
}

/** Отделка первой комнаты этажа (как roomSurfaces(room, 0)). */
function roomSurfacesOf(room: RoomConfig) {
  if (!room.custom) return { floor: room.floor, wall: room.wall };
  return { floor: room.rooms?.[0]?.floor ?? room.floor, wall: room.rooms?.[0]?.wall ?? room.wall };
}

/** Снова один этаж — первый (сброс комнаты, шаблон знакомства). */
function dropLevels(world: World) {
  const ground = world.levels?.find((item) => item.level === 0);
  if (ground && activeLevel(world) !== 0) world.room = ground.room;
  delete world.levels;
  delete world.level;
  delete world.room.at;
  delete world.character.level;
  syncStairs(world);
}

/** Копия обычных данных: план может прийти замороженным (из истории) или черновиком immer. */
const copyOf = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Вещь по id на любом этаже: музыка играет и растения сохнут и там, куда сейчас не смотрят. */
function byId(world: World, id: string) {
  return world.objects.find((o) => o.id === id) ?? world.levels?.flatMap((item) => item.objects).find((o) => o.id === id);
}

/** Комнату перестроили: если клетка персонажа теперь занята или это уже не пол — ставим на ближайшую свободную. */
function settleCharacter(world: World) {
  // Персонаж на другом этаже — его этот план не касается.
  if (characterLevel(world) !== activeLevel(world)) return;
  const free = nearestWalkable(buildOccupancy(world.room, world.objects), world.character.pos);
  if (free) world.character.pos = free;
}

/** Стартовый мир нового человека: знакомство (онбординг) ещё впереди. */
const initialWorld: World = {
  id: 'local',
  room: { size: DEFAULT_SIZE, floor: DEFAULT_TEMPLATE.floor, wall: DEFAULT_TEMPLATE.wall },
  objects: initialObjects,
  onboarded: false,
  character: {
    id: 'c1',
    name: DEFAULT_CHARACTER_NAME,
    personality: DEFAULT_PERSONALITY,
    appearance: { body: 'female', hair: 'Hair_Long', beard: false, hairColor: '#ffffff' },
    pos: { x: 5, z: 3 },
  },
};

export function newId() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `o-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Что ещё меняется вместе с планом: названия и отделка комнат, место персонажа. */
export interface RoomPlanExtra {
  rooms?: HouseRoom[];
  floor?: string;
  wall?: string;
  character?: GridPos;
  /** На сколько сдвинулись клетки открытого этажа: остальные этажи остаются на месте. */
  shift?: GridPos;
}

interface WorldStore {
  world: World;
  /** Растёт, когда персонажа нужно мгновенно переставить (например, после сброса комнаты). */
  teleportSeq: number;
  setAppearance: (patch: Partial<CharacterAppearance>) => void;
  setCharacterName: (name: string) => void;
  setPersonality: (text: string) => void;
  /** level — перевести на другой этаж. */
  setCharacterPos: (pos: GridPos, level?: number) => void;
  /** Ставит новый предмет и возвращает его id. Проверка «помещается ли» — на стороне вызывающего. */
  addObject: (defId: string, pos: GridPos, rotation: Rotation) => string;
  moveObject: (id: string, pos: GridPos, rotation: Rotation) => void;
  removeObject: (id: string) => void;
  resetRoom: () => void;
  /** Открыть этаж: его план и вещи встают в room и objects. */
  setLevel: (level: number) => void;
  /** Достроить этаж сверху (по контуру верхнего, одной комнатой) и открыть его. false — больше нельзя. */
  addLevel: () => boolean;
  /** Убрать верхний этаж. Причина отказа — или null, если убран. */
  removeLevel: () => string | null;
  /** Обставить комнату по шаблону (знакомство): предметы, пол и обои, место персонажа. */
  applyTemplate: (id: string) => void;
  /** Знакомство пройдено. */
  setOnboarded: () => void;
  /** Заменить мир целиком: пришёл с сервера (вход с другого устройства, правки с телефона). */
  replaceWorld: (world: World) => void;
  /** Новый план комнаты и вещи, уже переставленные под него (editor/reshape). */
  setRoomPlan: (plan: RoomPlan, objects: PlacedObject[], extra?: RoomPlanExtra) => void;
  /** Пол, обои (id варианта из scene/roomStyles) и название комнаты с этим номером. */
  setRoomInfo: (index: number, patch: HouseRoom) => void;
  /** Двери в проёмах или открытые проёмы. */
  setDoorStyle: (style: 'leaf' | 'arch') => void;
  setLight: (id: string, on: boolean) => void;
  water: (id: string) => void;
  /** Прошло столько часов — растения подсохли (полностью — примерно за три дня). */
  dryPlants: (hours: number) => void;
  /** Книга из файла приходит со своим id: под ним файл уже лежит в хранилище. */
  addBook: (objectId: string, book: Pick<Book, 'title' | 'author' | 'note'> & Partial<Pick<Book, 'id' | 'file' | 'color'>>) => void;
  removeBook: (objectId: string, bookId: string) => void;
  setBookProgress: (objectId: string, bookId: string, progress: ReadingProgress) => void;
  addTracks: (objectId: string, tracks: Track[]) => void;
  removeTrack: (objectId: string, trackId: string) => void;
  setCurrentTrack: (objectId: string, trackId: string) => void;
  /** Повесить фото в рамку (undefined — снять). Файл сохраняет и удаляет вызывающий. */
  setPhoto: (objectId: string, photo: Photo | undefined) => void;
  setPhotoCaption: (objectId: string, caption: string) => void;
}

/** Ключ в localStorage. Номер версии меняем, когда формат World ломается несовместимо. */
const STORAGE_KEY = 'interna.world';
/** 2 — персонажа «Тест» зовут по-новому; 3 — у персонажа есть характер, по умолчанию его зовут Ева. */
const STORAGE_VERSION = 3;

export const useWorldStore = create<WorldStore>()(
  persist(
    immer((set) => ({
      world: initialWorld,
      teleportSeq: 0,
      setAppearance: (patch) =>
        set((s) => {
          Object.assign(s.world.character.appearance, patch);
        }),
      setCharacterName: (name) =>
        set((s) => {
          s.world.character.name = name.slice(0, 40);
        }),
      setPersonality: (text) =>
        set((s) => {
          s.world.character.personality = text.slice(0, PERSONALITY_MAX);
        }),
      setCharacterPos: (pos, level) =>
        set((s) => {
          s.world.character.pos = pos;
          if (level !== undefined) {
            if (level === 0) delete s.world.character.level;
            else s.world.character.level = level;
          }
        }),
      setLevel: (level) =>
        set((s) => {
          const { world } = s;
          const current = activeLevel(world);
          const stored = world.levels?.find((item) => item.level === level);
          if (level === current || !stored) return;
          world.levels = [...(world.levels ?? []).filter((item) => item !== stored), { level: current, room: world.room, objects: world.objects }].sort(
            (a, b) => a.level - b.level,
          );
          world.room = stored.room;
          world.objects = stored.objects;
          if (level === 0) delete world.level;
          else world.level = level;
          s.teleportSeq += 1;
        }),
      addLevel: () => {
        const { world } = useWorldStore.getState();
        const levels = levelsOf(world);
        const top = levels.at(-1)!;
        if (levels.length >= MAX_LEVELS) return false;
        // Новый этаж — по контуру верхнего, пока одной комнатой: стены и двери можно нарисовать потом.
        const work = startWork(top.room);
        work.walls.clear();
        work.doors = [];
        for (const key of work.cells.keys()) work.cells.set(key, 0);
        const plan = finishPlan(work, top.room, new Set());
        if (!plan.ok) return false;
        const room: RoomConfig = {
          ...copyOf(plan.plan),
          at: { ...(top.room.at ?? { x: 0, z: 0 }) },
          floor: roomSurfacesOf(top.room).floor,
          wall: roomSurfacesOf(top.room).wall,
          rooms: [{ name: 'Комната', ...roomSurfacesOf(top.room) }],
        };
        set((s) => {
          (s.world.levels ??= []).push({ level: top.level + 1, room, objects: [] });
          syncStairs(s.world);
        });
        useWorldStore.getState().setLevel(top.level + 1);
        return true;
      },
      removeLevel: () => {
        const { world } = useWorldStore.getState();
        const levels = levelsOf(world);
        const top = levels.at(-1)!;
        if (top.level === 0) return 'Первый этаж убрать нельзя';
        if (top.objects.length > 0) return 'Сначала уберите с этажа все вещи';
        if (characterLevel(world) === top.level) return 'На этом этаже персонаж — сначала позовите его вниз';
        // Лестница снизу вела бы в никуда.
        if (levels.at(-2)?.objects.some((object) => isStairs(object.defId))) return 'К этому этажу ведёт лестница — сначала уберите её';
        if (top.active) useWorldStore.getState().setLevel(top.level - 1);
        set((s) => {
          s.world.levels = s.world.levels?.filter((item) => item.level !== top.level);
          if (s.world.levels?.length === 0) delete s.world.levels;
          syncStairs(s.world);
        });
        return null;
      },
      addObject: (defId, pos, rotation) => {
        const id = newId();
        set((s) => {
          s.world.objects.push({ id, defId, pos, rotation, state: {} });
          syncStairs(s.world);
        });
        return id;
      },
      moveObject: (id, pos, rotation) =>
        set((s) => {
          const object = s.world.objects.find((o) => o.id === id);
          if (!object) return;
          object.pos = pos;
          object.rotation = rotation;
          syncStairs(s.world);
        }),
      removeObject: (id) =>
        set((s) => {
          s.world.objects = s.world.objects.filter((o) => o.id !== id);
          syncStairs(s.world);
        }),
      resetRoom: () =>
        set((s) => {
          s.world.objects = structuredClone(initialObjects);
          // Стартовая комната — одна, на первом этаже.
          dropLevels(s.world);
          // Стартовая расстановка рассчитана на стартовую комнату.
          applyPlan(s.world.room, { size: DEFAULT_SIZE });
          delete s.world.room.rooms;
          settleCharacter(s.world);
          s.teleportSeq += 1;
        }),
      applyTemplate: (id) =>
        set((s) => {
          const template = ROOM_TEMPLATES.find((item) => item.id === id);
          if (!template) return;
          s.world.objects = structuredClone(template.objects);
          dropLevels(s.world);
          applyPlan(s.world.room, { size: DEFAULT_SIZE });
          delete s.world.room.rooms;
          s.world.room.floor = template.floor;
          s.world.room.wall = template.wall;
          s.world.character.pos = { ...template.character };
          s.teleportSeq += 1;
        }),
      setOnboarded: () =>
        set((s) => {
          s.world.onboarded = true;
        }),
      setRoomPlan: (plan, objects, extra = {}) =>
        set((s) => {
          applyPlan(s.world.room, plan);
          if ('rooms' in extra) {
            if (extra.rooms) s.world.room.rooms = copyOf(extra.rooms);
            else delete s.world.room.rooms;
          }
          if (extra.floor) s.world.room.floor = extra.floor;
          if (extra.wall) s.world.room.wall = extra.wall;
          if (extra.character) s.world.character.pos = { ...extra.character };
          const shift = extra.shift;
          if (shift && (shift.x || shift.z)) {
            // Клетки открытого этажа сдвинулись. Первый этаж — точка отсчёта: остальные сдвигаются вместе с его сеткой;
            // другой этаж — меняется только его собственная привязка.
            if (activeLevel(s.world) === 0) {
              for (const item of s.world.levels ?? []) item.room.at = { x: (item.room.at?.x ?? 0) + shift.x, z: (item.room.at?.z ?? 0) + shift.z };
            } else {
              s.world.room.at = { x: (s.world.room.at?.x ?? 0) - shift.x, z: (s.world.room.at?.z ?? 0) - shift.z };
            }
          }
          s.world.objects = objects;
          settleCharacter(s.world);
          syncStairs(s.world);
          // Комната стоит центром в начале координат: с новым размером сдвигаются все клетки, и персонаж тоже.
          s.teleportSeq += 1;
        }),
      setDoorStyle: (style) =>
        set((s) => {
          s.world.room.doorStyle = style;
        }),
      setRoomInfo: (index, { name, floor, wall }) =>
        set((s) => {
          const { room } = s.world;
          // Отделка первой комнаты — это отделка «всей комнаты» из тех времён, когда она была одна.
          const shared = index === 0 && !room.custom;
          if (shared) {
            if (floor) room.floor = floor;
            if (wall) room.wall = wall;
            if (name === undefined) return;
          }
          room.rooms ??= [];
          while (room.rooms.length <= index) room.rooms.push({});
          const own = room.rooms[index]!;
          if (name !== undefined) own.name = name.slice(0, 30);
          if (!shared && floor) own.floor = floor;
          if (!shared && wall) own.wall = wall;
        }),
      replaceWorld: (world) =>
        set((s) => {
          s.world = upgradeWorld(world);
          s.teleportSeq += 1;
        }),
      setLight: (id, on) =>
        set((s) => {
          const object = byId(s.world, id);
          if (object) object.state.light = { on };
        }),
      water: (id) =>
        set((s) => {
          const object = byId(s.world, id);
          if (object) object.state.needs = { water: 1 };
        }),
      dryPlants: (hours) =>
        set((s) => {
          for (const object of [s.world.objects, ...(s.world.levels ?? []).map((item) => item.objects)].flat()) {
            if (!CATALOG[object.defId]?.components.some((c) => c.type === 'needs')) continue;
            const water = object.state.needs?.water ?? 1;
            object.state.needs = { water: Math.max(0, water - hours / PLANT_DRY_HOURS) };
          }
        }),
      addBook: (objectId, book) =>
        set((s) => {
          const object = byId(s.world, objectId);
          if (!object) return;
          (object.state.container ??= []).push({ id: newId(), kind: 'book', ...book, addedAt: new Date().toISOString() });
        }),
      setBookProgress: (objectId, bookId, progress) =>
        set((s) => {
          const book = byId(s.world, objectId)?.state.container?.find((b) => b.id === bookId);
          if (book) book.progress = progress;
        }),
      removeBook: (objectId, bookId) =>
        set((s) => {
          const object = byId(s.world, objectId);
          if (object?.state.container) object.state.container = object.state.container.filter((b) => b.id !== bookId);
        }),
      addTracks: (objectId, tracks) =>
        set((s) => {
          const object = byId(s.world, objectId);
          if (!object) return;
          (object.state.media ??= { playlist: [] }).playlist.push(...tracks);
        }),
      removeTrack: (objectId, trackId) =>
        set((s) => {
          const media = byId(s.world, objectId)?.state.media;
          if (!media) return;
          media.playlist = media.playlist.filter((t) => t.id !== trackId);
          if (media.current === trackId) delete media.current;
        }),
      setCurrentTrack: (objectId, trackId) =>
        set((s) => {
          const media = byId(s.world, objectId)?.state.media;
          if (media) media.current = trackId;
        }),
      setPhoto: (objectId, photo) =>
        set((s) => {
          const object = byId(s.world, objectId);
          if (object) object.state.display = photo ? { photo } : {};
        }),
      setPhotoCaption: (objectId, caption) =>
        set((s) => {
          const photo = byId(s.world, objectId)?.state.display?.photo;
          if (photo) photo.caption = caption;
        }),
    })),
    {
      name: STORAGE_KEY,
      version: STORAGE_VERSION,
      storage: createJSONStorage(() => localStorage),
      // Сохраняем только сам мир, служебные счётчики — нет.
      partialize: (s) => ({ world: s.world }),
      migrate: (persisted) => {
        const state = persisted as { world?: World } | undefined;
        if (state?.world) upgradeWorld(state.world);
        return state as WorldStore;
      },
    },
  ),
);
