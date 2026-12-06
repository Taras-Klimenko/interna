import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import {
  BufferGeometry,
  Float32BufferAttribute,
  MathUtils,
  Path,
  ExtrudeGeometry,
  Vector2,
  type Group,
  MeshStandardMaterial,
} from 'three';
import { CELL_SIZE, WALL_HEIGHT, type GridSize } from '@interna/shared';
import { useUiStore } from '../store/uiStore';
import { useEditorStore } from '../store/editorStore';
import { facingOf } from '../editor/placement';
import { roomDimensions } from './grid';
import {
  DOOR_WIDTH,
  INNER_WALL,
  doorSegments,
  floorTest,
  houseOf,
  roomSurfaces,
  wallLine,
  wallSegments,
  type Door,
  type RoomPlan,
  type WallEnd,
  type WallSegment,
} from './roomPlan';
import { isWallLowered } from './wallView';
import { SLAB, useLevelActive } from './levels';
import type { RoomConfig } from '@interna/shared';
import { planShape, slabGeometry } from './planGeometry';
import { DoorLeaves } from './DoorLeaves';
import { liveLighting } from './DayLight';
import { floorStyle, surfaceTexture, wallStyle, type SurfaceStyle } from './roomStyles';

const WALL_THICKNESS = 0.12;
const FLOOR_THICKNESS = 0.06;
const BASE_HEIGHT = 0.35;
/** Высота «плинтуса», до которой опускается спрятанная стена. */
const CUTAWAY_HEIGHT = 0.12;

const COLORS = {
  base: '#8a6a55',
  grid: '#a8835f',
};

/**
 * Копия общей текстуры пола или обоев с повтором под размер поверхности (repeatX × repeatY раз).
 * Картинка у копий общая, так что копия почти ничего не стоит.
 */
function useTiled(style: SurfaceStyle, repeatX: number, repeatY: number) {
  const texture = useMemo(() => {
    const copy = surfaceTexture(style).clone();
    copy.repeat.set(repeatX, repeatY);
    return copy;
  }, [style, repeatX, repeatY]);
  useEffect(() => () => texture.dispose(), [texture]);
  return texture;
}

/** Этаж дома. Открытый — с сеткой, прячущимися стенами и потолком изнутри; нижние — целиком, для вида. */
export function Room({ plan, level }: { plan: RoomConfig; level: number }) {
  const active = useLevelActive();
  const { size, shape, layout, custom } = plan;
  const floor = floorStyle(roomSurfaces(plan, 0).floor);
  // В режиме расстановки сетка видна всегда.
  const gridToggled = useUiStore((s) => s.showGrid);
  const editing = useEditorStore((s) => s.active);
  const firstPerson = useUiStore((s) => s.firstPerson);
  const showGrid = (gridToggled || editing) && !firstPerson && active;
  // Координаты текстуры у выдавленной плиты — в метрах.
  const floorMap = useTiled(floor, 1 / floor.tile, 1 / floor.tile);
  // Перекрытие: сверху пол, по краям (у проёма лестницы, у навеса) — штукатурка, а не растянутая плитка.
  // Материалы массивом по группам ExtrudeGeometry: 0 — верх и низ, 1 — бока.
  const slabMaterials = useMemo(
    () => (level === 0 ? null : [new MeshStandardMaterial({ map: floorMap, roughness: 0.75 }), new MeshStandardMaterial({ color: SLAB_EDGE, roughness: 0.95 })]),
    [floorMap, level],
  );
  useEffect(() => () => slabMaterials?.forEach((material) => material.dispose()), [slabMaterials]);

  const geometry = useMemo(() => {
    const outline: RoomPlan = { size, shape, layout, custom, stairs: plan.stairs };
    const house = houseOf(outline);
    const openings = doorSegments(outline);
    return {
      outline,
      doors: house.doors.map((door, i) => ({ door, side: openings[i * 2]! })),
      openings,
      rooms: house.rooms.length,
      // Подставка диорамы — только под первым этажом; у верхних пол — это перекрытие над нижним. Верхняя грань пола на y = 0.
      base: level === 0 ? slabGeometry(outline, WALL_THICKNESS + 0.1, BASE_HEIGHT, -FLOOR_THICKNESS) : null,
      floor: slabGeometry(outline, WALL_THICKNESS, level === 0 ? FLOOR_THICKNESS : SLAB, 0),
      ceiling: ceilingGeometry(outline, plan.stairs?.openings ?? []),
      walls: wallSegments(outline),
    };
  }, [size, shape, layout, custom, level, plan.stairs]);
  useEffect(
    () => () => {
      geometry.base?.dispose();
      geometry.floor.dispose();
      geometry.ceiling.dispose();
    },
    [geometry],
  );

  return (
    <group>
      {geometry.base && (
        <mesh geometry={geometry.base} receiveShadow>
          <meshStandardMaterial color={COLORS.base} roughness={0.9} />
        </mesh>
      )}
      {slabMaterials ? (
        <mesh geometry={geometry.floor} material={slabMaterials} receiveShadow castShadow />
      ) : (
        <mesh geometry={geometry.floor} receiveShadow>
          <meshStandardMaterial map={floorMap} roughness={0.75} />
        </mesh>
      )}

      {/* Первая комната — на общей плите, остальные — со своим полом поверх неё. */}
      {Array.from({ length: geometry.rooms - 1 }, (_, i) => (
        <RoomFloor key={i + 1} plan={geometry.outline} index={i + 1} style={floorStyle(roomSurfaces(plan, i + 1).floor)} />
      ))}

      {showGrid && <FloorGrid plan={geometry.outline} />}

      {/* Потолок нужен только изнутри: в диораме комната открыта сверху. */}
      {firstPerson && active && <Ceiling geometry={geometry.ceiling} />}

      {geometry.walls.map((segment) => (
        <Wall key={`${segment.rotation}:${segment.row}:${segment.from}:${segment.to}:${segment.room}:${segment.other}`} segment={segment} size={size} style={wallStyle(roomSurfaces(plan, segment.room).wall)} />
      ))}
      {geometry.openings.map((segment) => (
        <Wall key={`door:${segment.rotation}:${segment.row}:${segment.from}`} segment={segment} size={size} style={wallStyle(roomSurfaces(plan, segment.room).wall)} lintel />
      ))}
      {geometry.doors.map(({ door, side }) => (
        <DoorCasing key={door.key} door={door} size={size} side={side} leaves={plan.doorStyle !== 'arch'} />
      ))}
    </group>
  );
}

/** Сетка по клеткам пола; каждая пятая линия заметнее. */
function FloorGrid({ plan }: { plan: RoomPlan }) {
  const geometries = useMemo(() => {
    const { size } = plan;
    const isFloor = floorTest(plan);
    const { width, depth } = roomDimensions(size);
    const thin: number[] = [];
    const bold: number[] = [];
    const px = (x: number) => x * CELL_SIZE - width / 2;
    const pz = (z: number) => z * CELL_SIZE - depth / 2;
    for (let z = 0; z <= size.h; z++) {
      for (let x = 0; x <= size.w; x++) {
        // Линия рисуется, если хотя бы с одной её стороны пол.
        if (isFloor(x, z) || isFloor(x - 1, z)) (x % 5 === 0 ? bold : thin).push(px(x), 0, pz(z), px(x), 0, pz(z + 1));
        if (isFloor(x, z) || isFloor(x, z - 1)) (z % 5 === 0 ? bold : thin).push(px(x), 0, pz(z), px(x + 1), 0, pz(z));
      }
    }
    return [thin, bold].map((points) => new BufferGeometry().setAttribute('position', new Float32BufferAttribute(points, 3)));
  }, [plan]);
  useEffect(() => () => geometries.forEach((item) => item.dispose()), [geometries]);
  return (
    <>
      {geometries.map((item, i) => (
        <lineSegments key={i} geometry={item} position={[0, 0.004, 0]} raycast={() => null}>
          <lineBasicMaterial color={COLORS.grid} transparent opacity={i === 0 ? 0.35 : 0.6} depthWrite={false} />
        </lineSegments>
      ))}
    </>
  );
}

/**
 * Потолок смотрит вниз, и солнце сверху его не освещает: без подсветки он выходит тёмно-коричневым.
 * Днём подсвечиваем его, как будто свет отражается от пола, ночью подсветка почти гаснет и остаются лампы.
 */
function Ceiling({ geometry }: { geometry: BufferGeometry }) {
  const material = useRef<MeshStandardMaterial>(null);
  useFrame(() => {
    if (material.current) material.current.emissiveIntensity = 0.06 + 0.4 * liveLighting.daylight;
  });
  return (
    <mesh geometry={geometry} position={[0, WALL_HEIGHT, 0]} raycast={() => null}>
      <meshStandardMaterial ref={material} color="#f5eee4" emissive="#f3e6d4" roughness={0.95} />
    </mesh>
  );
}

/** Высота дверного проёма. */
const DOOR_HEIGHT = 2.1;
/** Наличник двери. */
const CASING = { width: 0.07, depth: 0.05, color: '#7a573f' };

/**
 * Сторона стены: внешняя стоит снаружи пола, у стены между комнатами — половина её толщины со своей стороны границы.
 * Опускается до плинтуса, когда загораживает комнату (как в The Sims), — см. wallView. lintel — только перемычка над дверью.
 */
function Wall({ segment, size, style, lintel = false }: { segment: WallSegment; size: GridSize; style: SurfaceStyle; lintel?: boolean }) {
  const ref = useRef<Group>(null);
  const active = useLevelActive();
  const { rotation } = segment;
  const inward = facingOf(rotation);
  const alongX = rotation === 0 || rotation === 180;
  const inner = segment.other >= 0;
  const railing = segment.railing;
  const thickness = inner ? INNER_WALL / 2 : railing ? RAILING.thickness : WALL_THICKNESS;

  // Углы: в одних стена вдоль x продлевается на толщину, в других стена вдоль z укорачивается — без щелей и наложений.
  const trim = (end: WallEnd) => {
    if (end === 'flat') return 0;
    const grows = inner ? end === 'inner' : end === 'outer';
    if (grows) return alongX ? thickness : 0;
    return alongX ? 0 : -thickness;
  };
  const { width, depth } = roomDimensions(size);
  const origin = alongX ? -width / 2 : -depth / 2;
  const start = segment.from * CELL_SIZE + origin - trim(segment.start);
  const end = segment.to * CELL_SIZE + origin + trim(segment.end);
  const length = end - start;
  const line = wallLine(segment) * CELL_SIZE - (alongX ? depth : width) / 2;
  const across = line + (alongX ? inward.z : inward.x) * (thickness / 2) * (inner ? 1 : -1);
  const bottom = lintel ? DOOR_HEIGHT : 0;
  const height = railing ? RAILING.height : WALL_HEIGHT - bottom;
  const map = useTiled(style, length / style.tile, height / style.tile);

  useFrame(({ camera }, delta) => {
    const group = ref.current;
    if (!group) return;
    // Перила низкие — не загораживают, их не опускаем.
    const target = active && !railing && isWallLowered(camera.position, segment) ? CUTAWAY_HEIGHT / WALL_HEIGHT : 1;
    group.scale.y = MathUtils.damp(group.scale.y, target, 10, delta);
    // Перемычка над дверью у опущенной стены висела бы порогом поперёк прохода.
    if (lintel) group.visible = group.scale.y > 0.5;
  });

  const middle = (start + end) / 2;
  return (
    <group ref={ref} position={alongX ? [middle, 0, across] : [across, 0, middle]}>
      {railing ? (
        <Railing length={length} alongX={alongX} />
      ) : (
        <mesh position={[0, bottom + height / 2, 0]} receiveShadow raycast={() => null}>
          <boxGeometry args={alongX ? [length, height, thickness] : [thickness, height, length]} />
          <meshStandardMaterial map={map} roughness={0.95} />
        </mesh>
      )}
    </group>
  );
}

/** Перила: поручень сверху, планка внизу и балясины между ними — сквозь них видно проём. */
function Railing({ length, alongX }: { length: number; alongX: boolean }) {
  const { height, thickness, color } = RAILING;
  const count = Math.max(2, Math.round(length / RAILING.spacing) + 1);
  const box = (long: number, tall: number, wide: number): [number, number, number] => (alongX ? [long, tall, wide] : [wide, tall, long]);
  const at = (along: number, y: number): [number, number, number] => (alongX ? [along, y, 0] : [0, y, along]);
  const balusters = Array.from({ length: count }, (_, i) => -length / 2 + thickness / 2 + ((length - thickness) * i) / (count - 1));
  return (
    <group>
      <mesh position={at(0, height - 0.025)} castShadow receiveShadow raycast={() => null}>
        <boxGeometry args={box(length, 0.05, thickness * 1.4)} />
        <meshStandardMaterial color={color} roughness={0.6} />
      </mesh>
      <mesh position={at(0, 0.04)} receiveShadow raycast={() => null}>
        <boxGeometry args={box(length, 0.04, thickness)} />
        <meshStandardMaterial color={color} roughness={0.7} />
      </mesh>
      {balusters.map((along, i) => (
        <mesh key={i} position={at(along, height / 2)} castShadow raycast={() => null}>
          <boxGeometry args={box(0.035, height - 0.05, 0.035)} />
          <meshStandardMaterial color={color} roughness={0.7} />
        </mesh>
      ))}
    </group>
  );
}

/** Наличник вокруг проёма — две стойки и верх — и, если не открытый проём, двери. Опускается вместе со стеной. */
function DoorCasing({ door, size, side, leaves }: { door: Door; size: GridSize; side: WallSegment; leaves: boolean }) {
  const ref = useRef<Group>(null);
  const leafGroup = useRef<Group>(null);
  const active = useLevelActive();
  const { width, depth } = roomDimensions(size);
  const span = DOOR_WIDTH * CELL_SIZE;
  const along = door.at * CELL_SIZE + span / 2 - (door.alongX ? width : depth) / 2;
  const across = door.line * CELL_SIZE - (door.alongX ? depth : width) / 2;
  const thickness = INNER_WALL + CASING.depth;

  useFrame(({ camera }, delta) => {
    const group = ref.current;
    if (!group) return;
    const target = active && isWallLowered(camera.position, side) ? CUTAWAY_HEIGHT / DOOR_HEIGHT : 1;
    group.scale.y = MathUtils.damp(group.scale.y, target, 10, delta);
    const top = group.children[2];
    if (top) top.visible = group.scale.y > 0.5;
    if (leafGroup.current) leafGroup.current.visible = group.scale.y > 0.5;
  });

  const bars: { size: [number, number, number]; at: [number, number, number] }[] = [
    { size: [CASING.width, DOOR_HEIGHT, thickness], at: [-(span - CASING.width) / 2, DOOR_HEIGHT / 2, 0] },
    { size: [CASING.width, DOOR_HEIGHT, thickness], at: [(span - CASING.width) / 2, DOOR_HEIGHT / 2, 0] },
    { size: [span, CASING.width, thickness], at: [0, DOOR_HEIGHT - CASING.width / 2, 0] },
  ];
  return (
    <group ref={ref} position={door.alongX ? [along, 0, across] : [across, 0, along]} rotation={[0, door.alongX ? 0 : Math.PI / 2, 0]}>
      {bars.map((bar, i) => (
        <mesh key={i} position={bar.at} castShadow receiveShadow raycast={() => null}>
          <boxGeometry args={bar.size} />
          <meshStandardMaterial color={CASING.color} roughness={0.7} />
        </mesh>
      ))}
      {leaves && (
        <group ref={leafGroup}>
          <DoorLeaves
            x={door.alongX ? along : across}
            z={door.alongX ? across : along}
            alongX={door.alongX}
            width={span - CASING.width * 2}
            height={DOOR_HEIGHT - CASING.width}
          />
        </group>
      )}
    </group>
  );
}

/**
 * Толщина потолка. Потолок — плита под перекрытием, а не плоскость: плоскость лежала на одной высоте с низом
 * перекрытия верхнего этажа и мерцала с ним (z-fighting), а у проёма над лестницей не было видно толщины.
 */
const CEILING_THICKNESS = 0.06;
/** Цвет боков перекрытия между этажами — как штукатурка потолка. */
const SLAB_EDGE = '#efe6da';

/** Потолок по контуру этажа, с проёмами над лестницами — сквозь них видно этаж выше. Верх — на высоте стен. */
function ceilingGeometry(plan: RoomPlan, openings: { x: number; z: number; w: number; h: number }[]) {
  const shape = planShape(plan, WALL_THICKNESS, -1);
  const { width, depth } = roomDimensions(plan.size);
  for (const rect of openings) {
    const [x0, x1] = [rect.x * CELL_SIZE - width / 2, (rect.x + rect.w) * CELL_SIZE - width / 2];
    const [z0, z1] = [rect.z * CELL_SIZE - depth / 2, (rect.z + rect.h) * CELL_SIZE - depth / 2];
    shape.holes.push(new Path([new Vector2(x0, z0), new Vector2(x1, z0), new Vector2(x1, z1), new Vector2(x0, z1)]));
  }
  // Выдавливание вдоль z после поворота уходит вниз: плита от WALL_HEIGHT − толщина до WALL_HEIGHT.
  return new ExtrudeGeometry(shape, { depth: CEILING_THICKNESS, bevelEnabled: false }).rotateX(Math.PI / 2);
}

/** Перила вокруг проёма: высота и цвет. */
const RAILING = { height: 0.95, thickness: 0.06, spacing: 0.14, color: '#7b5a42' };

/** Насколько пол комнаты поверх общей плиты: чтобы поверхности не мерцали. Ковры и сетка — ещё выше. */
const ROOM_FLOOR_LIFT = 0.002;

/** Пол одной комнаты: плоскость по её клеткам. Координаты текстуры — в метрах от угла дома. */
function RoomFloor({ plan, index, style }: { plan: RoomPlan; index: number; style: SurfaceStyle }) {
  const map = useTiled(style, 1 / style.tile, 1 / style.tile);
  const geometry = useMemo(() => {
    const house = houseOf(plan);
    const { width, depth } = roomDimensions(plan.size);
    const room = house.rooms[index]!;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let z = room.z; z < room.z + room.h; z++) {
      // Подряд идущие клетки ряда — один прямоугольник.
      for (let x = room.x; x < room.x + room.w; x++) {
        if (house.roomAt(x, z) !== index) continue;
        const from = x;
        while (house.roomAt(x + 1, z) === index) x++;
        const base = positions.length / 3;
        for (const [cx, cz] of [[from, z], [from, z + 1], [x + 1, z + 1], [x + 1, z]] as const) {
          positions.push(cx * CELL_SIZE - width / 2, 0, cz * CELL_SIZE - depth / 2);
          uvs.push(cx * CELL_SIZE, -cz * CELL_SIZE);
        }
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }
    const result = new BufferGeometry();
    result.setAttribute('position', new Float32BufferAttribute(positions, 3));
    result.setAttribute('normal', new Float32BufferAttribute(positions.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    result.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
    result.setIndex(indices);
    return result;
  }, [plan, index]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <mesh geometry={geometry} position={[0, ROOM_FLOOR_LIFT, 0]} receiveShadow raycast={() => null}>
      <meshStandardMaterial map={map} roughness={0.75} />
    </mesh>
  );
}
