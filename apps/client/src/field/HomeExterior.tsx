import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { MathUtils, type Group, type MeshStandardMaterial } from 'three';
import { CELL_SIZE, WALL_HEIGHT } from '@interna/shared';
import { CATALOG } from '../catalog/catalog';
import { facingOf, footprintOf, wallItemCenter } from '../editor/placement';
import { footprintCenter, rotationToRadians } from '../scene/grid';
import { roofGeometry, slabGeometry } from '../scene/planGeometry';
import { liveLighting } from '../scene/DayLight';
import { houseOf, wallBehind } from '../scene/roomPlan';
import { useWorldStore } from '../store/worldStore';
import { walker } from './fieldState';
import { atDoor, homeFrame, OUTER_WALL, type HomeSpot } from './home';

const COLORS = { wall: '#e6d8c3', base: '#8d8279', eaves: '#7a5a45', roof: '#8c4b3a', frame: '#f3ece1', casing: '#6f4c36', leaf: '#4f6b5c', knob: '#c9a86a', chimney: '#9b6a55' };
const DOOR = { width: 1, height: 2.1 };
const OVERHANG = 0.4;
/** Насколько фундамент уходит в землю: на склоне дом не висит в воздухе. */
const BASE_DEPTH = 2;
/** Дальше этого дом не рисуем — его всё равно скрыл туман. */
const VISIBLE = 90;
/** Ближе этого к двери она открывается. */
const OPEN_AT = 2.4;

/**
 * Ваш дом снаружи: стены по плану, крыша, окна там же, где в комнатах, труба над камином. Вечером окна светятся,
 * если дома горит свет. Нажали на дом — идёте к двери, подошли — она открывается; шагнули в неё — вы дома.
 */
export function HomeExterior({ spot, heightAt }: { spot: HomeSpot; heightAt: (x: number, z: number) => number }) {
  const [near, setNear] = useState(true);
  useFrame(() => {
    const now = Math.hypot(walker.x - spot.x, walker.z - spot.z) < VISIBLE;
    if (now !== near) setNear(now);
  });
  return near ? <House spot={spot} ground={heightAt(spot.x, spot.z)} /> : null;
}

function House({ spot, ground }: { spot: HomeSpot; ground: number }) {
  const room = useWorldStore((s) => s.world.room);
  const objects = useWorldStore((s) => s.world.objects);
  const frame = homeFrame(spot);
  const lit = objects.some((object) => object.state.light?.on);

  const geometry = useMemo(
    () => ({
      base: slabGeometry(room, OUTER_WALL + 0.06, BASE_DEPTH, 0.04),
      walls: slabGeometry(room, OUTER_WALL, WALL_HEIGHT, WALL_HEIGHT),
      eaves: slabGeometry(room, OVERHANG - 0.04, 0.1, WALL_HEIGHT + 0.06),
      roof: roofGeometry(room, OVERHANG, WALL_HEIGHT + 0.05),
    }),
    [room],
  );
  useEffect(() => () => Object.values(geometry).forEach((item) => item.dispose()), [geometry]);

  const house = houseOf(room);
  const windows = objects.filter((object) => CATALOG[object.defId]?.components.some((c) => c.type === 'window') && wallBehind(house, object.pos.x, object.pos.z, object.rotation) === 'outer');
  const fireplaces = objects.filter((object) => object.defId === 'fireplace');

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 5) return;
    e.stopPropagation();
    // Сначала встать напротив двери, а оттуда — прямо в неё (см. WalkerRig: цель у двери ведёт до порога).
    walker.target = { x: spot.x + spot.out.x * 0.2, z: spot.z + spot.out.z * 0.2 };
  };

  return (
    <group position={[frame.x, ground, frame.z]} rotation={[0, frame.angle, 0]} onClick={onClick}>
      <mesh geometry={geometry.base} receiveShadow>
        <meshStandardMaterial color={COLORS.base} roughness={0.95} />
      </mesh>
      <mesh geometry={geometry.walls} castShadow receiveShadow>
        <meshStandardMaterial color={COLORS.wall} roughness={0.95} />
      </mesh>
      <mesh geometry={geometry.eaves} castShadow receiveShadow>
        <meshStandardMaterial color={COLORS.eaves} roughness={0.85} />
      </mesh>
      <mesh geometry={geometry.roof} castShadow receiveShadow>
        <meshStandardMaterial color={COLORS.roof} roughness={0.9} flatShading />
      </mesh>
      {windows.map((object) => {
        const def = CATALOG[object.defId]!;
        const fp = footprintOf(object.defId, object.rotation);
        const c = footprintCenter(object.pos, fp, room.size);
        const inward = facingOf(object.rotation);
        const out = CELL_SIZE / 2 + OUTER_WALL;
        return (
          <group
            key={object.id}
            position={[c.x - inward.x * out, wallItemCenter(def), c.z - inward.z * out]}
            rotation={[0, rotationToRadians(object.rotation) + Math.PI, 0]}
          >
            <OutsideWindow width={def.footprint.w * CELL_SIZE * 0.84} height={def.height} lit={lit} />
          </group>
        );
      })}
      {fireplaces.map((object) => {
        const c = footprintCenter(object.pos, footprintOf(object.defId, object.rotation), room.size);
        return (
          <mesh key={object.id} position={[c.x, WALL_HEIGHT + 1.2, c.z]} castShadow>
            <boxGeometry args={[0.55, 2.6, 0.55]} />
            <meshStandardMaterial color={COLORS.chimney} roughness={0.95} />
          </mesh>
        );
      })}
      <group
        position={[frame.door.x - frame.door.inward.x * OUTER_WALL, 0, frame.door.z - frame.door.inward.z * OUTER_WALL]}
        rotation={[0, Math.atan2(-frame.door.inward.x, -frame.door.inward.z), 0]}
      >
        <FrontDoor spot={spot} />
      </group>
    </group>
  );
}

/** Окно снаружи: рама и стекло — днём цвета неба, вечером тёплое, если дома горит свет. Смотрит в +z. */
function OutsideWindow({ width, height, lit }: { width: number; height: number; lit: boolean }) {
  const glass = useRef<MeshStandardMaterial>(null);
  useFrame(() => {
    const material = glass.current;
    if (!material) return;
    const night = 1 - liveLighting.daylight;
    material.color.copy(liveLighting.skyTop).multiplyScalar(0.75);
    material.emissiveIntensity = lit ? night * 1.1 : 0;
  });
  return (
    <>
      <mesh position={[0, 0, 0.02]} castShadow>
        <boxGeometry args={[width + 0.12, height + 0.12, 0.06]} />
        <meshStandardMaterial color={COLORS.frame} roughness={0.7} />
      </mesh>
      <mesh position={[0, 0, 0.052]}>
        <planeGeometry args={[width - 0.04, height - 0.04]} />
        <meshStandardMaterial ref={glass} emissive="#ffc879" roughness={0.2} />
      </mesh>
      <mesh position={[0, 0, 0.055]}>
        <boxGeometry args={[0.035, height, 0.02]} />
        <meshStandardMaterial color={COLORS.frame} roughness={0.7} />
      </mesh>
      <mesh position={[0, height * 0.16, 0.055]}>
        <boxGeometry args={[width, 0.035, 0.02]} />
        <meshStandardMaterial color={COLORS.frame} roughness={0.7} />
      </mesh>
      <mesh position={[0, -height / 2 - 0.08, 0.07]} castShadow>
        <boxGeometry args={[width + 0.22, 0.05, 0.18]} />
        <meshStandardMaterial color={COLORS.frame} roughness={0.7} />
      </mesh>
    </>
  );
}

/** Входная дверь снаружи: две створки, тёплый свет из прихожей и ступенька. Смотрит в +z. */
function FrontDoor({ spot }: { spot: HomeSpot }) {
  const left = useRef<Group>(null);
  const right = useRef<Group>(null);
  const angle = useRef(0);
  const leaf = DOOR.width / 2 - 0.08;

  useFrame((_, delta) => {
    const { aside, ahead } = atDoor(spot, walker.x, walker.z);
    const open = ahead > -0.5 && ahead < OPEN_AT && aside < 1.4;
    angle.current = MathUtils.damp(angle.current, open ? 1.7 : 0, 5, Math.min(delta, 0.1));
    if (left.current) left.current.rotation.y = -angle.current;
    if (right.current) right.current.rotation.y = angle.current;
  });

  return (
    <>
      {[-1, 1].map((side) => (
        <mesh key={side} position={[side * (DOOR.width / 2 - 0.04), DOOR.height / 2, 0.04]} castShadow>
          <boxGeometry args={[0.08, DOOR.height, 0.1]} />
          <meshStandardMaterial color={COLORS.casing} roughness={0.75} />
        </mesh>
      ))}
      <mesh position={[0, DOOR.height - 0.04, 0.04]} castShadow>
        <boxGeometry args={[DOOR.width, 0.08, 0.1]} />
        <meshStandardMaterial color={COLORS.casing} roughness={0.75} />
      </mesh>
      {/* Прихожая за дверью */}
      <mesh position={[0, DOOR.height / 2, 0.012]}>
        <planeGeometry args={[DOOR.width - 0.16, DOOR.height - 0.08]} />
        <meshStandardMaterial color="#8a6038" emissive="#ffb766" emissiveIntensity={0.55} roughness={1} />
      </mesh>
      {([1, -1] as const).map((direction) => (
        <group key={direction} ref={direction === 1 ? left : right} position={[-direction * (DOOR.width / 2 - 0.08), 0, 0.06]}>
          <mesh position={[(direction * leaf) / 2, (DOOR.height - 0.08) / 2, 0]} castShadow receiveShadow>
            <boxGeometry args={[leaf - 0.006, DOOR.height - 0.09, 0.045]} />
            <meshStandardMaterial color={COLORS.leaf} roughness={0.7} />
          </mesh>
          {[0.68, 0.26].map((at) => (
            <mesh key={at} position={[(direction * leaf) / 2, DOOR.height * at, 0]}>
              <boxGeometry args={[leaf * 0.6, DOOR.height * 0.3, 0.062]} />
              <meshStandardMaterial color="#456052" roughness={0.75} />
            </mesh>
          ))}
          <mesh position={[direction * (leaf - 0.05), 1, 0.045]}>
            <sphereGeometry args={[0.024, 12, 8]} />
            <meshStandardMaterial color={COLORS.knob} roughness={0.35} metalness={0.6} />
          </mesh>
        </group>
      ))}
      {/* Ступенька и козырёк */}
      <mesh position={[0, 0, 0.4]} receiveShadow castShadow>
        <boxGeometry args={[1.5, 0.12, 0.8]} />
        <meshStandardMaterial color={COLORS.base} roughness={0.95} />
      </mesh>
    </>
  );
}
