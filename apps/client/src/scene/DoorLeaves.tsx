import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { MathUtils, type Group } from 'three';
import { playDoor } from '../audio/ambience';
import { characterBody, player } from './player';

/** Насколько близко подойти, чтобы двери открылись: вдоль прохода и в сторону (метры). */
const OPEN_AHEAD = 1.15;
const OPEN_ASIDE = 0.8;
const OPEN_ANGLE = 1.6;
const SPEED = 6;
const THICKNESS = 0.04;
/** Зазор по краям, чтобы створки не «мерцали» о наличник и друг о друга. */
const GAP = 0.006;
const COLORS = { leaf: '#946f52', panel: '#86634a', knob: '#c9a86a' };

/**
 * Распашные двери: две узкие створки. Открываются от того, кто подходит (персонаж или вы), и закрываются за ним.
 * Две створки вместо одной — чтобы в открытом виде они умещались в клетке у двери, где мебели не бывает.
 * side — открываются всегда в эту сторону (входная дверь: внутрь). ghost — «призрак» в руке: закрыты и полупрозрачны.
 * Рисуются в системе координат проёма: x — вдоль стены, z — поперёк; x и z — середина проёма в сцене.
 */
export function DoorLeaves({ x, z, alongX, width, height, side, ghost = false }: { x: number; z: number; alongX: boolean; width: number; height: number; side?: 1 | -1; ghost?: boolean }) {
  const left = useRef<Group>(null);
  const right = useRef<Group>(null);
  const state = useRef({ angle: 0, side: 1, open: false });
  const leaf = width / 2 - GAP * 1.5;

  useFrame((_, delta) => {
    if (ghost) return;
    const s = state.current;
    let near = false;
    let from = 0;
    const check = (bx: number, bz: number) => {
      const along = alongX ? bx - x : bz - z;
      const across = alongX ? bz - z : bx - x;
      if (Math.abs(along) > OPEN_ASIDE || Math.abs(across) > OPEN_AHEAD) return;
      near = true;
      from = across;
    };
    check(characterBody.x, characterBody.z);
    if (player.active) check(player.x, player.z);

    if (near && !s.open) {
      // Пока створки почти закрыты — решаем, в какую сторону: от того, кто подошёл.
      if (Math.abs(s.angle) < 0.05) s.side = side ?? (from < 0 ? 1 : -1);
      playDoor(true);
    } else if (!near && s.open) playDoor(false);
    s.open = near;
    s.angle = MathUtils.damp(s.angle, near ? OPEN_ANGLE : 0, SPEED, Math.min(delta, 0.1));
    if (left.current) left.current.rotation.y = -s.side * s.angle;
    if (right.current) right.current.rotation.y = s.side * s.angle;
  });

  return (
    <>
      <group ref={left} position={[-width / 2 + GAP, 0, 0]}>
        <Leaf width={leaf} height={height} direction={1} ghost={ghost} />
      </group>
      <group ref={right} position={[width / 2 - GAP, 0, 0]}>
        <Leaf width={leaf} height={height} direction={-1} ghost={ghost} />
      </group>
    </>
  );
}

/** Створка: полотно, две филёнки с обеих сторон и ручка у свободного края. direction — куда она тянется от петель. */
function Leaf({ width, height, direction, ghost }: { width: number; height: number; direction: 1 | -1; ghost: boolean }) {
  const see = { transparent: ghost, opacity: ghost ? 0.6 : 1 };
  const middle = (direction * width) / 2;
  const panels = [
    { h: height * 0.5, y: height * 0.68 },
    { h: height * 0.28, y: height * 0.23 },
  ];
  return (
    <>
      <mesh position={[middle, height / 2 + GAP, 0]} castShadow receiveShadow raycast={() => null}>
        <boxGeometry args={[width, height - GAP * 2, THICKNESS]} />
        <meshStandardMaterial color={COLORS.leaf} roughness={0.7} {...see} />
      </mesh>
      {panels.map((panel) => (
        <mesh key={panel.y} position={[middle, panel.y, 0]} receiveShadow raycast={() => null}>
          <boxGeometry args={[width * 0.62, panel.h, THICKNESS + 0.016]} />
          <meshStandardMaterial color={COLORS.panel} roughness={0.75} {...see} />
        </mesh>
      ))}
      {[1, -1].map((side) => (
        <mesh key={side} position={[direction * (width - 0.05), 1, side * (THICKNESS / 2 + 0.02)]} raycast={() => null}>
          <sphereGeometry args={[0.022, 12, 8]} />
          <meshStandardMaterial color={COLORS.knob} roughness={0.35} metalness={0.6} />
        </mesh>
      ))}
    </>
  );
}
