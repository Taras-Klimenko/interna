import { Suspense, useEffect, useMemo, useRef } from 'react';
import { RoundedBox, useGLTF } from '@react-three/drei';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import type { CameraControlsImpl } from '@react-three/drei';
import { Color, MathUtils, Mesh, MeshStandardMaterial, type PointLight } from 'three';
import { CELL_SIZE, type ObjectDef, type PlacedObject } from '@interna/shared';
import { CATALOG, MODEL_DETAILS } from '../catalog/catalog';
import { useEditorStore } from '../store/editorStore';
import { useInteractionStore } from '../store/interactionStore';
import { hasInteractions } from '../interaction/actions';
import { BooksOnShelf } from './BooksOnShelf';
import { SpeakerModel } from './SpeakerModel';
import { PhotoFrame } from './PhotoFrame';
import { WindowModel } from './WindowModel';
import { EntranceModel } from './EntranceModel';
import { StairsModel } from './StairsModel';
import { entranceWall } from '../field/home';
import { useMusicStore } from '../audio/player';
import { footprintCenter, rotatedFootprint, rotationToRadians, worldToCell } from './grid';
import { setCameraRotateLock } from './CameraRig';
import { activeOffset, useLevelActive } from './levels';
import { facingOf, isFlat } from '../editor/placement';
import { INNER_WALL, houseOf, wallBehind, wallSideAt, type RoomPlan } from './roomPlan';

const COLORS = {
  selected: '#c9845f',
  valid: '#6fbf73',
  invalid: '#d9665b',
};

/**
 * Насколько приподнять ковёр над полом. У моделей ковров нижняя (и почти вся верхняя) поверхность —
 * ровно на высоте пола, и без зазора ковёр и пол «мерцают» полосами (z-fighting).
 */
const FLAT_LIFT = 0.005;

/** Больше стольких пикселей между нажатием и отпусканием — это вращение камеры, а не клик. */
const CLICK_TOLERANCE_PX = 5;

// Модели мебели маленькие (десятки КБ): грузим все сразу, чтобы каталог открывался без задержек.
for (const def of Object.values(CATALOG)) {
  if (def.model) useGLTF.preload(def.model);
}

/** Как подсветить предмет: «призрак» в руке или выбранный в редакторе. */
export interface Look {
  ghost: boolean;
  /** Светится ли плафон (у включённой лампы). */
  glow: boolean;
  /** Цвет подсветки или null — без подсветки. */
  tint: string | null;
  tintIntensity: number;
}

interface Props {
  object: PlacedObject;
  room: RoomPlan;
  /** normal — обычный предмет, ghost — полупрозрачный предмет «в руке». */
  variant?: 'normal' | 'ghost';
  /** Для ghost: помещается ли он здесь. */
  valid?: boolean;
}

/** Предмет в комнате: glTF-модель из каталога, а пока она грузится (или если модели нет) — блок-заглушка. */
export function PlacedObjectMesh({ object, room, variant = 'normal', valid = true }: Props) {
  const editing = useEditorStore((s) => s.active);
  const building = useEditorStore((s) => s.buildTool !== null);
  // Вещи нижних этажей — для вида: их не выбрать и не передвинуть.
  const active = useLevelActive();
  const selectedInEditor = useEditorStore((s) => s.selectedId === object.id);
  const selectedInRoom = useInteractionStore((s) => s.selectedId === object.id);
  const selected = variant === 'normal' && (editing ? selectedInEditor : selectedInRoom);
  const controls = useThree((s) => s.controls) as unknown as CameraControlsImpl | null;
  const playing = useMusicStore((s) => s.playing && s.speakerId === object.id && variant === 'normal');

  const def = CATALOG[object.defId];
  if (!def) return null;

  const roomSize = room.size;
  const ghost = variant === 'ghost';
  const occupied = rotatedFootprint(def.footprint, object.rotation);
  const center = footprintCenter(object.pos, occupied, roomSize);

  // Настенный предмет на стене между комнатами висит на её поверхности, а не на границе клеток внутри стены.
  const house = houseOf(room);
  const { x: cellX, z: cellZ } = object.pos;
  const side = wallSideAt(house, cellX, cellZ, object.rotation);
  if (def.mount && wallBehind(house, cellX, cellZ, object.rotation) === 'inner') {
    const facing = facingOf(object.rotation);
    center.x += facing.x * (INNER_WALL / 2);
    center.z += facing.z * (INNER_WALL / 2);
  }

  const flat = isFlat(def.id);
  const isLight = def.components.some((c) => c.type === 'light');
  const lightOn = !ghost && isLight && object.state.light?.on;

  const markerColor = ghost ? (valid ? COLORS.valid : COLORS.invalid) : COLORS.selected;
  const showMarker = ghost || selected;
  const look: Look = {
    ghost,
    glow: !!lightOn,
    tint: ghost || selected ? markerColor : null,
    tintIntensity: ghost ? 0.45 : 0.25,
  };

  // В режиме расстановки нажатие на предмет выбирает его, а сдвиг — начинает перенос (см. EditorController).
  const onPointerDown = (e: ThreeEvent<PointerEvent>) => {
    if (!e.nativeEvent.isPrimary) return;
    const editor = useEditorStore.getState();
    if (editor.draft) return;
    e.stopPropagation();
    const local = activeOffset();
    const cell = worldToCell(e.point.x - local.x, e.point.z - local.z, roomSize) ?? object.pos;
    editor.select(object.id);
    editor.setGrab({ id: object.id, cell, clientX: e.nativeEvent.clientX, clientY: e.nativeEvent.clientY });
    // Камера иначе начнёт вращаться тем же движением.
    if (controls) setCameraRotateLock(controls, true);
  };

  // В обычном режиме клик по предмету с действиями открывает его карточку.
  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > CLICK_TOLERANCE_PX) return;
    e.stopPropagation();
    useInteractionStore.getState().select(object.id);
  };

  const draggable = active && editing && !building && !ghost;
  const clickable = active && !editing && !ghost && hasInteractions(def);
  const cursor = draggable ? 'grab' : clickable ? 'pointer' : null;
  const details = MODEL_DETAILS[def.id];
  const shelves = details?.shelves;
  const placeholder = <PlaceholderBox def={def} look={look} />;

  return (
    <group>
      <group
        position={[center.x, flat ? FLAT_LIFT : 0, center.z]}
        rotation={[0, rotationToRadians(object.rotation), 0]}
        onPointerDown={draggable ? onPointerDown : undefined}
        onClick={clickable ? onClick : undefined}
        onPointerOver={cursor ? () => (document.body.style.cursor = cursor) : undefined}
        onPointerOut={cursor ? () => (document.body.style.cursor = '') : undefined}
      >
        {details?.procedural === 'speaker' ? (
          <SpeakerModel look={look} playing={playing} />
        ) : details?.procedural === 'frame' ? (
          <PhotoFrame def={def} look={look} photo={object.state.display?.photo} side={side} />
        ) : details?.procedural === 'window' ? (
          <WindowModel def={def} look={look} side={side} />
        ) : details?.procedural === 'stairs' ? (
          <StairsModel def={def} look={look} />
        ) : details?.procedural === 'entrance' ? (
          <EntranceModel def={def} look={look} side={side} wall={entranceWall(object, roomSize)} />
        ) : def.model ? (
          <Suspense fallback={placeholder}>
            <FurnitureModel url={def.model} look={look} shadeMaterial={details?.shadeMaterial} castShadow={!flat} />
          </Suspense>
        ) : (
          placeholder
        )}

        {shelves && !ghost && object.state.container && <BooksOnShelf books={object.state.container} layout={shelves} />}

        {/* У заглушки лампы нет — рисуем светящийся шар сверху. У модели плафон уже есть. */}
        {lightOn && !def.model && (
          <mesh position={[0, def.height + 0.08, 0]}>
            <sphereGeometry args={[0.12, 16, 16]} />
            <meshStandardMaterial color="#fff3c4" emissive="#ffd27a" emissiveIntensity={2} />
          </mesh>
        )}
        {isLight && !ghost && <LampLight on={!!lightOn} height={def.height * 0.9} />}
      </group>

      {/* Занимаемые клетки на полу: у выбранного предмета и у предмета в руке. */}
      {showMarker && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[center.x, 0.03, center.z]} raycast={() => null} renderOrder={1}>
          <planeGeometry args={[occupied.w * CELL_SIZE, occupied.h * CELL_SIZE]} />
          <meshBasicMaterial color={markerColor} transparent opacity={ghost ? 0.45 : 0.3} depthWrite={false} />
        </mesh>
      )}
    </group>
  );
}

/** Сила света включённой лампы. Ночью она главный источник света в комнате, днём — едва заметна. */
const LAMP_INTENSITY = 4;

/**
 * Свет лампы. Источник есть всегда, а при выключении гаснет до нуля: если добавлять и убирать
 * источник света, Three.js пересобирает шейдеры всех материалов, и картинка на миг подвисает.
 */
function LampLight({ on, height }: { on: boolean; height: number }) {
  const light = useRef<PointLight>(null);
  useFrame((_, delta) => {
    if (light.current) light.current.intensity = MathUtils.damp(light.current.intensity, on ? LAMP_INTENSITY : 0, 8, delta);
  });
  // intensity={0} — только начальное значение, дальше силой света управляет useFrame.
  return <pointLight ref={light} position={[0, height, 0]} color="#ffc37a" intensity={0} distance={5} decay={2} />;
}

/**
 * glTF-модель мебели. Модель уже отцентрована и отмасштабирована скриптом сборки:
 * центр — в центре занятых клеток, низ — на полу. Каждому экземпляру — свои материалы,
 * чтобы подсветка одного предмета не перекрашивала все такие же.
 */
const SHADE_GLOW = '#ffd29a';

/** castShadow: ковру тень не нужна — она лишь даёт рябь на тонкой модели. */
function FurnitureModel({ url, look, shadeMaterial, castShadow = true }: { url: string; look: Look; shadeMaterial?: string; castShadow?: boolean }) {
  const { scene } = useGLTF(url);

  const { root, materials } = useMemo(() => {
    const root = scene.clone(true);
    const materials: MeshStandardMaterial[] = [];
    root.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      const source = child.material;
      if (source instanceof MeshStandardMaterial) {
        const material = source.clone();
        child.material = material;
        materials.push(material);
      }
    });
    return { root, materials };
  }, [scene]);

  useEffect(() => () => materials.forEach((m) => m.dispose()), [materials]);

  useEffect(() => {
    root.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      child.castShadow = castShadow && !look.ghost;
      child.receiveShadow = !look.ghost;
    });
    for (const material of materials) {
      material.transparent = look.ghost;
      material.opacity = look.ghost ? 0.6 : 1;
      material.depthWrite = !look.ghost;
      // Подсветка выбора важнее свечения плафона: иначе не видно, что лампа выбрана.
      const glows = look.glow && !look.tint && material.name === shadeMaterial;
      material.emissive = new Color(look.tint ?? (glows ? SHADE_GLOW : '#000000'));
      // Плафон включённой лампы ярче белого — его подхватывает свечение (Bloom в Effects).
      material.emissiveIntensity = look.tint ? look.tintIntensity : glows ? 2.4 : 0;
      material.needsUpdate = true;
    }
  }, [root, materials, shadeMaterial, castShadow, look.ghost, look.glow, look.tint, look.tintIntensity]);

  return <primitive object={root} />;
}

function PlaceholderBox({ def, look }: { def: ObjectDef; look: Look }) {
  // Блок строится по исходному footprint и поворачивается вместе с группой.
  const w = def.footprint.w * CELL_SIZE * 0.92;
  const d = def.footprint.h * CELL_SIZE * 0.92;
  const radius = Math.min(0.05, def.height / 2 - 0.001, w / 2, d / 2);

  return (
    <RoundedBox
      args={[w, def.height, d]}
      radius={Math.max(radius, 0.001)}
      smoothness={3}
      position={[0, def.height / 2, 0]}
      castShadow={!look.ghost}
      receiveShadow={!look.ghost}
    >
      <meshStandardMaterial
        color={def.placeholderColor}
        roughness={0.8}
        transparent={look.ghost}
        opacity={look.ghost ? 0.6 : 1}
        depthWrite={!look.ghost}
        emissive={look.tint ?? '#000000'}
        emissiveIntensity={look.tint ? look.tintIntensity : 0}
      />
    </RoundedBox>
  );
}
