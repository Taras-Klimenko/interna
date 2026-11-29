import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { BufferAttribute, PlaneGeometry, type MeshBasicMaterial } from 'three';
import { CELL_SIZE, type ObjectDef, type Rotation } from '@interna/shared';
import type { Look } from './PlacedObjectMesh';
import type { WallSide } from './wallView';
import { DoorLeaves } from './DoorLeaves';
import { liveLighting } from './DayLight';
import { useHideWithWall } from './useHideWithWall';

const CASING = { width: 0.07, depth: 0.08, color: '#6f4c36' };

/**
 * Входная дверь на внешней стене: наличник, две створки, которые открываются в комнату перед тем, кто подошёл,
 * а за ними — улица: небо по времени суток и трава. Перед дверью коврик. Стена сплошная — «проём» нарисован на ней.
 * wall — середина двери на линии стены, в координатах сцены.
 */
export function EntranceModel({ def, look, side, wall }: { def: ObjectDef; look: Look; side: WallSide; wall: { x: number; z: number } }) {
  const { group, raycast } = useHideWithWall(side, look.ghost);
  const width = def.footprint.w * CELL_SIZE;
  const height = def.height;
  const back = -def.footprint.h * CELL_SIZE * 0.5;
  const rotation: Rotation = side.rotation;
  const surface = {
    transparent: look.ghost,
    opacity: look.ghost ? 0.6 : 1,
    depthWrite: !look.ghost,
    emissive: look.tint ?? '#000000',
    emissiveIntensity: look.tint ? look.tintIntensity : 0,
  };
  const bars: { size: [number, number, number]; at: [number, number] }[] = [
    { size: [CASING.width, height, CASING.depth], at: [-(width - CASING.width) / 2, height / 2] },
    { size: [CASING.width, height, CASING.depth], at: [(width - CASING.width) / 2, height / 2] },
    { size: [width, CASING.width, CASING.depth], at: [0, height - CASING.width / 2] },
  ];

  return (
    <>
      <group ref={group} position={[0, 0, back]}>
        {bars.map((bar, i) => (
          <mesh key={i} position={[bar.at[0], bar.at[1], CASING.depth / 2]} castShadow={!look.ghost} receiveShadow raycast={raycast}>
            <boxGeometry args={bar.size} />
            <meshStandardMaterial color={CASING.color} roughness={0.7} {...surface} />
          </mesh>
        ))}
        {/* За дверью — улица. По этой же плоскости дверь и нажимают. */}
        <Outdoors width={width - CASING.width * 2} height={height - CASING.width} raycast={raycast} ghost={look.ghost} />
        <group position={[0, 0, CASING.depth - 0.03]}>
          <DoorLeaves
            x={wall.x}
            z={wall.z}
            alongX={rotation === 0 || rotation === 180}
            width={width - CASING.width * 2}
            height={height - CASING.width}
            side={1}
            ghost={look.ghost}
          />
        </group>
      </group>
      {/* Коврик */}
      <mesh position={[0, 0.012, back + 0.36]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow raycast={() => null}>
        <planeGeometry args={[0.76, 0.42]} />
        <meshStandardMaterial color="#7c5f4a" roughness={1} transparent={look.ghost} opacity={look.ghost ? 0.5 : 1} />
      </mesh>
    </>
  );
}

const GRASS_DAY = [0.36, 0.5, 0.22] as const;

/** Улица за дверью: снизу трава, выше небо от горизонта к зениту; меняется со временем суток. */
function Outdoors({ width, height, raycast, ghost }: { width: number; height: number; raycast: ReturnType<typeof useHideWithWall>['raycast']; ghost: boolean }) {
  const material = useRef<MeshBasicMaterial>(null);
  const geometry = useMemo(() => {
    // Ряды вершин сверху вниз: зенит, у горизонта, горизонт травы, трава у порога.
    const plane = new PlaneGeometry(width, height, 1, 4);
    plane.setAttribute('color', new BufferAttribute(new Float32Array(plane.getAttribute('position').count * 3), 3));
    return plane;
  }, [width, height]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  useFrame(() => {
    const colors = geometry.getAttribute('color') as BufferAttribute;
    const { skyTop, skyBottom, daylight } = liveLighting;
    const light = 0.12 + 0.88 * daylight;
    for (let row = 0; row < 5; row++) {
      for (let k = 0; k < 2; k++) {
        const i = row * 2 + k;
        if (row < 3) {
          const t = row / 2;
          colors.setXYZ(i, skyTop.r + (skyBottom.r - skyTop.r) * t, skyTop.g + (skyBottom.g - skyTop.g) * t, skyTop.b + (skyBottom.b - skyTop.b) * t);
        } else {
          colors.setXYZ(i, GRASS_DAY[0] * light, GRASS_DAY[1] * light, GRASS_DAY[2] * light);
        }
      }
    }
    colors.needsUpdate = true;
  });

  return (
    <mesh geometry={geometry} position={[0, height / 2, 0.006]} raycast={raycast}>
      <meshBasicMaterial ref={material} vertexColors toneMapped={false} transparent={ghost} opacity={ghost ? 0.6 : 1} />
    </mesh>
  );
}
