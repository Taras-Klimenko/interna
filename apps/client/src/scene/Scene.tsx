import { Suspense, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useFrame } from '@react-three/fiber';
import { MathUtils, type Group } from 'three';
import { useWorldStore } from '../store/worldStore';
import { useEditorStore } from '../store/editorStore';
import { EditorController } from '../editor/EditorController';
import { BuildController } from '../editor/BuildController';
import { Character } from '../character/Character';
import { climbSeenFrom } from '../character/route';
import { useCharacterStore } from '../store/characterStore';
import { SpeechBubble } from './SpeechBubble';
import { CameraRig } from './CameraRig';
import { FirstPersonRig } from './FirstPersonRig';
import { useUiStore } from '../store/uiStore';
import { DayLight } from './DayLight';
import { Effects } from './Effects';
import { OverhangPosts } from './OverhangPosts';
import { Room } from './Room';
import { FloorPicker } from './FloorPicker';
import { PlacedObjectMesh } from './PlacedObjectMesh';
import { FieldScene } from '../field/FieldScene';
import { LevelContext, activeLevel, characterLevel, levelOffset, levelsOf } from './levels';

const STILL = { active: false };
const LIVE = { active: true };

export function Scene() {
  const world = useWorldStore((s) => s.world);
  const climb = useCharacterStore((s) => s.climb);
  const editing = useEditorStore((s) => s.active);
  const building = useEditorStore((s) => s.buildTool !== null);
  const draft = useEditorStore((s) => s.draft);
  const firstPerson = useUiStore((s) => s.firstPerson) && !editing;
  const outside = useUiStore((s) => s.place === 'field');
  const together = useUiStore((s) => s.walkTogether);

  // На прогулке комнаты не видно: вокруг поле, рядом персонаж.
  if (outside) {
    return (
      <>
        <DayLight />
        <Effects />
        <FieldScene />
        {together && (
          <Suspense fallback={null}>
            <SpeechBubble />
          </Suspense>
        )}
      </>
    );
  }

  const level = activeLevel(world);
  const offset = levelOffset(world, level);
  // Этажи выше открытого не рисуем: сверху на открытый этаж ничего не загораживает. Изнутри — следующий виден в проём лестницы.
  const below = levelsOf(world).filter((item) => item.level < level || (firstPerson && item.level === level + 1));
  // Персонаж — на своём этаже, а пока поднимается или спускается — виден с обоих этажей лестницы.
  const characterHere = characterLevel(world) === level || (climb !== null && climbSeenFrom(climb, level));

  return (
    <>
      <DayLight />
      <Effects />

      {/* Вид от первого лица сам ловит клики по полу: вы идёте туда, а не персонаж. */}
      {firstPerson ? <FirstPersonRig /> : <CameraRig />}

      {below.map((item) => {
        const at = levelOffset(world, item.level);
        return (
          <LevelContext.Provider key={item.level} value={STILL}>
            <group position={[at.x, at.y, at.z]}>
              <Room plan={item.room} level={item.level} />
              {item.level > 0 && <OverhangPosts level={item.level} />}
              {item.objects.map((object) => (
                <PlacedObjectMesh key={object.id} object={object} room={item.room} />
              ))}
            </group>
          </LevelContext.Provider>
        );
      })}

      <LevelContext.Provider value={LIVE}>
        <RisingFloor level={level} animate={!firstPerson} position={[offset.x, offset.y, offset.z]}>
          <Room plan={world.room} level={level} />
          {level > 0 && <OverhangPosts level={level} />}
          {building ? <BuildController /> : editing ? <EditorController /> : firstPerson ? null : <FloorPicker />}
          {world.objects.map((object) =>
            // Переносимый предмет прячем: вместо него рисуется полупрозрачный «призрак».
            object.id === draft?.sourceId ? null : <PlacedObjectMesh key={object.id} object={object} room={world.room} />,
          )}
          {draft && (
            <PlacedObjectMesh
              object={{
                id: 'draft',
                defId: draft.defId,
                pos: draft.pos,
                rotation: draft.rotation,
                // У переносимого предмета «призрак» сохраняет вид (например, пропорции фото в рамке).
                state: world.objects.find((o) => o.id === draft.sourceId)?.state ?? {},
              }}
              room={world.room}
              variant="ghost"
              valid={draft.valid}
            />
          )}
          {/* Персонаж — на своём этаже; открыли другой — его не видно. */}
          {characterHere && (
            <Suspense fallback={null}>
              <Character />
              <SpeechBubble />
            </Suspense>
          )}
        </RisingFloor>
      </LevelContext.Provider>
    </>
  );
}

/** С какой высоты опускается открытый этаж, когда поднимаетесь на него. */
const RISE_FROM = 1.4;

/**
 * Группа открытого этажа. Поднялись на этаж выше — он мягко опускается на место сверху, а не появляется рывком.
 * Изнутри (animate = false) — без этого: там вы сами поднимаетесь по лестнице.
 */
function RisingFloor({ level, animate, position, children }: { level: number; animate: boolean; position: [number, number, number]; children: ReactNode }) {
  const ref = useRef<Group>(null);
  const lift = useRef(0);
  const last = useRef(level);
  useLayoutEffect(() => {
    if (animate && level > last.current) lift.current = RISE_FROM;
    last.current = level;
  }, [level, animate]);
  useFrame((_, delta) => {
    const group = ref.current;
    if (!group) return;
    lift.current = lift.current < 0.002 ? 0 : MathUtils.damp(lift.current, 0, 9, Math.min(delta, 0.1));
    group.position.set(position[0], position[1] + lift.current, position[2]);
  });
  return (
    <group ref={ref} position={[position[0], position[1] + lift.current, position[2]]}>
      {children}
    </group>
  );
}
