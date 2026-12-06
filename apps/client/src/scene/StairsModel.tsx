import { CELL_SIZE, type ObjectDef } from '@interna/shared';
import type { Look } from './PlacedObjectMesh';
import { LEVEL_HEIGHT } from './levels';

/** Ступеней на этаж. */
export const STEPS = 12;
const COLORS = { tread: '#a77b56', riser: '#ede3d4', stringer: '#7b5a42', rail: '#6f4c36' };

/**
 * Лестница: сплошные ступени (снизу — стенка) и перила с одной стороны. В координатах предмета низ — спереди (+z),
 * верх — сзади, на высоте этажа.
 */
export function StairsModel({ def, look }: { def: ObjectDef; look: Look }) {
  const width = def.footprint.w * CELL_SIZE;
  const length = def.footprint.h * CELL_SIZE;
  const rise = LEVEL_HEIGHT / STEPS;
  const run = length / STEPS;
  const surface = {
    transparent: look.ghost,
    opacity: look.ghost ? 0.55 : 1,
    depthWrite: !look.ghost,
    emissive: look.tint ?? '#000000',
    emissiveIntensity: look.tint ? look.tintIntensity : 0,
  };
  // Перила: от низа до верха, на стойках через ступень.
  const railStart = { y: 0.9, z: length / 2 - run / 2 };
  const railEnd = { y: LEVEL_HEIGHT + 0.9, z: -length / 2 + run / 2 };
  const railLength = Math.hypot(railEnd.z - railStart.z, railEnd.y - railStart.y);
  const railAngle = Math.atan2(railEnd.y - railStart.y, railStart.z - railEnd.z);
  const side = width / 2 - 0.04;

  return (
    <group>
      {Array.from({ length: STEPS }, (_, i) => {
        const top = (i + 1) * rise;
        const z = length / 2 - (i + 0.5) * run;
        return (
          <group key={i}>
            {/* Ступень сплошная до пола: под лестницей не заглянуть, зато просто и без щелей. */}
            <mesh position={[0, top / 2, z]} castShadow={!look.ghost} receiveShadow>
              <boxGeometry args={[width - 0.02, top, run]} />
              <meshStandardMaterial color={COLORS.riser} roughness={0.85} {...surface} />
            </mesh>
            <mesh position={[0, top + 0.015, z - 0.01]} castShadow={!look.ghost} receiveShadow>
              <boxGeometry args={[width, 0.03, run + 0.03]} />
              <meshStandardMaterial color={COLORS.tread} roughness={0.7} {...surface} />
            </mesh>
            {i % 2 === 0 && (
              <mesh position={[side, top + 0.45, z]} castShadow={!look.ghost}>
                <boxGeometry args={[0.035, 0.9, 0.035]} />
                <meshStandardMaterial color={COLORS.rail} roughness={0.7} {...surface} />
              </mesh>
            )}
          </group>
        );
      })}
      <mesh position={[side, (railStart.y + railEnd.y) / 2 + rise, (railStart.z + railEnd.z) / 2]} rotation={[railAngle, 0, 0]} castShadow={!look.ghost}>
        <boxGeometry args={[0.06, 0.05, railLength]} />
        <meshStandardMaterial color={COLORS.rail} roughness={0.6} {...surface} />
      </mesh>
    </group>
  );
}
