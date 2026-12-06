/** Размер одной клетки сетки в метрах. Все модели подгоняются под этот масштаб. */
export const CELL_SIZE = 0.5;

/** Высота стен комнаты в метрах. */
export const WALL_HEIGHT = 2.6;

export type Rotation = 0 | 90 | 180 | 270;

/** Клетка на сетке пола. В 3D «вверх» — это ось y, поэтому пол — плоскость x/z. */
export interface GridPos {
  x: number;
  z: number;
}

export interface GridSize {
  w: number;
  h: number;
}

export type ComponentDef =
  | { type: 'container'; accepts: 'book' | 'note'; capacity: number }
  | { type: 'media'; kind: 'audio' }
  | { type: 'display'; kind: 'image' }
  | { type: 'light' }
  | { type: 'seat' }
  | { type: 'bed' }
  | { type: 'needs'; need: 'water' }
  | { type: 'window' }
  /** Вход с улицы. */
  | { type: 'entrance' }
  /** Лестница на этаж выше. */
  | { type: 'stairs' };

/** Описание типа предмета в каталоге (статично, в коде). */
export interface ObjectDef {
  id: string;
  name: string;
  /** Путь к .glb. Пока моделей нет, предмет рисуется заглушкой. */
  model?: string;
  /** Цвет заглушки, пока нет модели. */
  placeholderColor: string;
  footprint: GridSize;
  /** Высота в метрах. */
  height: number;
  /**
   * Предмет висит на стене (рамка): стоит в клетке у стены и смотрит в комнату.
   * Не мешает ходить, а под ним можно поставить мебель ниже `bottom` метров.
   */
  mount?: { kind: 'wall'; bottom: number };
  components: ComponentDef[];
}

/** Книга пользователя на полке. */
export interface Book {
  id: string;
  kind: 'book';
  title: string;
  author: string;
  /** Заметка: чем понравилась, о чём, где остановился. */
  note: string;
  /** ISO-время, когда книгу поставили на полку. */
  addedAt: string;
  /** Книга загружена из файла: её можно читать. Сам файл лежит в хранилище браузера под id книги. */
  file?: BookFile;
  /** Цвет корешка (с обложки). Без него цвет выбирается по id. */
  color?: string;
  /** Где остановились в читалке. */
  progress?: ReadingProgress;
}

export interface BookFile {
  format: 'fb2' | 'epub';
  fileName: string;
  /** Размер файла в байтах. */
  size: number;
  /** Есть ли обложка (лежит в хранилище браузера под id книги). */
  hasCover: boolean;
}

export interface ReadingProgress {
  /** Номер главы, с нуля. */
  chapter: number;
  /** Насколько прокручена глава: 0 — начало, 1 — конец. */
  offset: number;
  /** Сколько прочитано от всей книги, 0–1. */
  percent: number;
  /** ISO-время, когда читали в последний раз. */
  updatedAt: string;
}

/** То, что может лежать в предмете-контейнере. Позже добавятся заметки. */
export type ContainerItem = Book;

/** Трек пользователя. Сам файл лежит в хранилище браузера (IndexedDB) под тем же id. */
export interface Track {
  id: string;
  kind: 'track';
  title: string;
  fileName: string;
  /** Размер файла в байтах. */
  size: number;
  addedAt: string;
}

/** Фото пользователя в рамке. Сама картинка лежит в хранилище браузера (IndexedDB) под тем же id. */
export interface Photo {
  id: string;
  kind: 'photo';
  /** Размер картинки в пикселях: по нему рамка подстраивает пропорции. */
  width: number;
  height: number;
  /** Что на фото — своими словами. Позже это будет знать персонаж. */
  caption: string;
  addedAt: string;
}

export interface ObjectState {
  light?: { on: boolean };
  /** 0 — совсем сухо, 1 — только что полили. */
  needs?: { water: number };
  container?: ContainerItem[];
  /** Плейлист колонки. Играет ли она сейчас — состояние плеера, оно не сохраняется. */
  media?: { playlist: Track[]; current?: string };
  /** Что висит в рамке. */
  display?: { photo?: Photo };
}

/** Предмет, поставленный в комнату. */
export interface PlacedObject {
  id: string;
  defId: string;
  pos: GridPos;
  rotation: Rotation;
  state: ObjectState;
}

/** Форма комнаты — прямоугольник с вырезом. */
export interface RoomShape {
  /** l — без угла (Г), t — без двух углов у одной стороны (Т), u — с нишей посередине стороны (П). */
  kind: 'l' | 't' | 'u';
  /** Где вырез. l — угол: 0 правый передний, 1 левый передний, 2 левый задний, 3 правый задний. t и u — сторона: 0 передняя, 1 левая, 2 задняя, 3 правая. */
  turn: 0 | 1 | 2 | 3;
  /** Размер выреза в клетках: вдоль стороны (у l — по x)… */
  cutW: number;
  /** …и в глубину (у l — по z). */
  cutH: number;
}

/**
 * Планировка дома: на какие комнаты поделён пол. Комната 0 — всегда в левом заднем углу.
 * cols — две рядом; rows — две одна за другой; three — одна слева, две справа; back — две сзади, одна спереди; four — четыре.
 */
export interface RoomLayout {
  kind: 'cols' | 'rows' | 'three' | 'back' | 'four';
  /** Где первая перегородка: по x у cols, three и four, по z у rows и back. */
  a: number;
  /** Где вторая: по z у three и four, по x у back. */
  b: number;
  /** Куда сдвинули двери: «0-1» → первая клетка проёма вдоль стены. Нет — посередине. */
  doors?: Record<string, number>;
}

/**
 * Нарисованный план дома — вместо формы и планировки. Комнаты найдены по замкнутым стенам,
 * отделка и названия — в RoomConfig.rooms по тем же номерам.
 */
export interface CustomPlan {
  /** Меняется с каждой правкой: по нему план узнают в кэше. */
  id: string;
  /** Ряды клеток сверху вниз: «.» — пола нет, буква — номер комнаты (a — 0, b — 1…). */
  cells: string[];
  /** Сколько комнат. */
  count: number;
  /** Стены между клетками пола (без проёмов): «x:линия:клетка» — стена вдоль x, «z:линия:клетка» — вдоль z. */
  walls: string[];
  /** Двери: где начинается проём в две клетки, в той же записи. */
  doors: string[];
}

export interface HouseRoom {
  name?: string;
  floor?: string;
  wall?: string;
}

export interface RoomConfig {
  /** Размер комнаты в клетках (с вырезом — габариты). */
  size: GridSize;
  /** Лестницы на этом этаже и с этажа ниже — выводятся из вещей (scene/stairs.ts), руками не правятся. */
  stairs?: StairsInfo;
  /** Где клетка (0, 0) этого этажа на сетке первого этажа. У первого этажа нет. */
  at?: GridPos;
  /** Нет — обычная прямоугольная комната. */
  shape?: RoomShape;
  /** Нет — одна комната на весь пол. */
  layout?: RoomLayout;
  /** План, нарисованный от руки: тогда shape и layout нет. */
  custom?: CustomPlan;
  /** Названия и отделка комнат по номерам. Чего нет — берётся по умолчанию; отделка комнаты 0 — floor и wall ниже. */
  rooms?: HouseRoom[];
  /** Что в проёмах между комнатами: двери (по умолчанию) или ничего. */
  doorStyle?: 'leaf' | 'arch';
  floor: string;
  wall: string;
}

export type BodyType = 'male' | 'female';

export interface CharacterAppearance {
  body: BodyType;
  /** Имя причёски из набора (например, 'Hair_Long') или null — без волос. */
  hair: string | null;
  beard: boolean;
  /** Цвет, на который умножается текстура волос. '#ffffff' — исходный цвет. */
  hairColor: string;
  /** Оттенок кожи. Нет — исходный цвет модели. */
  skin?: string;
  /** Цвет одежды. Нет — исходный (тёмный). */
  outfit?: string;
}

export interface Character {
  id: string;
  name: string;
  appearance: CharacterAppearance;
  /** Характер своими словами: модель читает его перед каждым разговором. */
  personality: string;
  /** Последняя клетка, где персонаж стоял. */
  pos: GridPos;
  /** На каком этаже (0 — первый). */
  level?: number;
}

export interface World {
  id: string;
  room: RoomConfig;
  objects: PlacedObject[];
  character: Character;
  /** Знакомство пройдено (выбраны комната и персонаж). false — новый мир, покажем онбординг. */
  onboarded?: boolean;
  /** Какой этаж открыт (его план и вещи — в room и objects). Нет — первый. */
  level?: number;
  /** Остальные этажи. */
  levels?: StoredLevel[];
}

interface CellRectData {
  x: number;
  z: number;
  w: number;
  h: number;
}

/** Лестницы этажа в его клетках. */
export interface StairsInfo {
  /** Проёмы в полу над лестницами с нижнего этажа и площадки за ними. */
  wells: (CellRectData & { landing: CellRectData })[];
  /** Входы перед нижними ступенями лестниц этого этажа. */
  entries: CellRectData[];
  /** Сами лестницы этого этажа: над ними в потолке проём. */
  openings: CellRectData[];
}

/** Этаж, который сейчас не открыт. */
export interface StoredLevel {
  level: number;
  room: RoomConfig;
  objects: PlacedObject[];
}
