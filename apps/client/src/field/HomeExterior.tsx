import { useRef } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { MathUtils, type Group, type MeshStandardMaterial, type PointLight } from 'three';
import { liveLighting } from '../scene/DayLight';
import { walker } from './fieldState';
import { atDoor, PORTAL, type HomeSpot } from './home';

const DOOR = { width: 1, height: 2.1 };
const COLORS = { casing: '#6f4c36', leaf: '#4f6b5c', panel: '#456052', knob: '#c9a86a', stone: '#9a8f84', back: '#5c4433' };
/** Ближе этого к двери она открывается. */
const OPEN_AT = 2.4;

/**
 * Дверь домой посреди прогулки: дом — хаб, из которого выходят в разные места, а отсюда видна только его дверь.
 * Каменный порог, рама, две створки и фонарь над ними. Подходите — створки открываются, за ними тёплый свет прихожей;
 * шагнули внутрь — вы дома (см. WalkerRig). С обратной стороны — закрытая дверь.
 */
export function HomeExterior({ spot, heightAt }: { spot: HomeSpot; heightAt: (x: number, z: number) => number }) {
  const left = useRef<Group>(null);
  const right = useRef<Group>(null);
  const angle = useRef(0);
  const lamp = useRef<MeshStandardMaterial>(null);
  const light = useRef<PointLight>(null);
  const leaf = DOOR.width / 2 - 0.02;

  useFrame((_, delta) => {
    const { aside, ahead } = atDoor(spot, walker.x, walker.z);
    const open = ahead > -0.2 && ahead < OPEN_AT && aside < 1.4;
    angle.current = MathUtils.damp(angle.current, open ? 1.75 : 0, 5, Math.min(delta, 0.1));
    if (left.current) left.current.rotation.y = -angle.current;
    if (right.current) right.current.rotation.y = angle.current;
    // Фонарь горит в сумерках и ночью.
    const night = 1 - liveLighting.daylight;
    if (lamp.current) lamp.current.emissiveIntensity = 0.3 + night * 2.2;
    if (light.current) light.current.intensity = night * 2.5;
  });

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 5) return;
    e.stopPropagation();
    // Встать перед дверью, а оттуда — прямо в неё (см. WalkerRig: шаг в открытую дверь ведёт домой).
    walker.target = { x: spot.x + spot.out.x * 0.2, z: spot.z + spot.out.z * 0.2 };
  };

  const ground = heightAt(spot.x, spot.z);
  return (
    <group position={[spot.x, ground, spot.z]} rotation={[0, Math.atan2(spot.out.x, spot.out.z), 0]} onClick={onClick}>
      {/* Порог и ступенька */}
      <mesh position={[0, -0.25, -PORTAL.depth / 2 + 0.2]} castShadow receiveShadow>
        <boxGeometry args={[PORTAL.width + 0.3, 0.6, PORTAL.depth + 0.9]} />
        <meshStandardMaterial color={COLORS.stone} roughness={0.95} />
      </mesh>
      {/* Рама: стойки и верх */}
      {[-1, 1].map((side) => (
        <mesh key={side} position={[side * (DOOR.width / 2 + 0.07), DOOR.height / 2 + 0.05, -PORTAL.depth / 2]} castShadow receiveShadow>
          <boxGeometry args={[0.14, DOOR.height + 0.1, PORTAL.depth]} />
          <meshStandardMaterial color={COLORS.casing} roughness={0.75} />
        </mesh>
      ))}
      <mesh position={[0, DOOR.height + 0.15, -PORTAL.depth / 2]} castShadow receiveShadow>
        <boxGeometry args={[PORTAL.width, 0.2, PORTAL.depth + 0.04]} />
        <meshStandardMaterial color={COLORS.casing} roughness={0.75} />
      </mesh>
      {/* Прихожая за створками: тёплый свет. С обратной стороны — тёмная доска. */}
      <mesh position={[0, DOOR.height / 2 + 0.05, -PORTAL.depth + 0.04]}>
        <planeGeometry args={[DOOR.width, DOOR.height]} />
        <meshStandardMaterial color="#8a6038" emissive="#ffb766" emissiveIntensity={0.7} roughness={1} />
      </mesh>
      <mesh position={[0, DOOR.height / 2 + 0.05, -PORTAL.depth + 0.02]} rotation={[0, Math.PI, 0]}>
        <planeGeometry args={[DOOR.width, DOOR.height]} />
        <meshStandardMaterial color={COLORS.back} roughness={0.85} />
      </mesh>
      {([1, -1] as const).map((direction) => (
        <group key={direction} ref={direction === 1 ? left : right} position={[-direction * (DOOR.width / 2), 0.05, -0.05]}>
          <mesh position={[(direction * leaf) / 2, DOOR.height / 2, 0]} castShadow receiveShadow>
            <boxGeometry args={[leaf - 0.01, DOOR.height - 0.02, 0.05]} />
            <meshStandardMaterial color={COLORS.leaf} roughness={0.7} />
          </mesh>
          {[0.68, 0.26].map((at) => (
            <mesh key={at} position={[(direction * leaf) / 2, DOOR.height * at, 0]}>
              <boxGeometry args={[leaf * 0.6, DOOR.height * 0.3, 0.068]} />
              <meshStandardMaterial color={COLORS.panel} roughness={0.75} />
            </mesh>
          ))}
          <mesh position={[direction * (leaf - 0.06), 1, 0.045]}>
            <sphereGeometry args={[0.026, 12, 8]} />
            <meshStandardMaterial color={COLORS.knob} roughness={0.35} metalness={0.6} />
          </mesh>
        </group>
      ))}
      {/* Фонарь над дверью */}
      <mesh position={[0, DOOR.height + 0.42, 0.06]}>
        <boxGeometry args={[0.16, 0.24, 0.16]} />
        <meshStandardMaterial ref={lamp} color="#fff1d0" emissive="#ffc46b" emissiveIntensity={0.3} />
      </mesh>
      <pointLight ref={light} position={[0, DOOR.height + 0.35, 0.5]} color="#ffc98a" distance={6} decay={2} intensity={0} />
    </group>
  );
}
