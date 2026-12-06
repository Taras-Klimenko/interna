import { useMemo, useState } from 'react';
import type { ThreeEvent } from '@react-three/fiber';
import { CELL_SIZE, type GridPos, type GridSize } from '@interna/shared';
import { useWorldStore } from '../store/worldStore';
import { useCharacterStore } from '../store/characterStore';
import { useInteractionStore } from '../store/interactionStore';
import { buildOccupancy, findPath, isWalkable } from '../character/pathfinding';
import { cellCenter, roomDimensions, worldToCell } from './grid';
import { floorTest } from './roomPlan';
import { activeLevel, activeOffset, characterLevel } from './levels';
import { planRoute, startRoute } from '../character/route';

/** Больше стольких пикселей между нажатием и отпусканием — это вращение камеры, а не клик. */
const CLICK_TOLERANCE_PX = 5;

/**
 * Невидимая плоскость над полом: подсвечивает клетку под курсором,
 * по клику строит маршрут для персонажа.
 */
export function FloorPicker() {
  const room = useWorldStore((s) => s.world.room);
  const objects = useWorldStore((s) => s.world.objects);
  const target = useCharacterStore((s) => s.target);
  const walk = useCharacterStore((s) => s.walk);
  const [hover, setHover] = useState<GridPos | null>(null);

  const blocked = useMemo(() => buildOccupancy(room, objects), [room, objects]);
  const { width, depth } = roomDimensions(room.size);

  // В вырезе пола нет: там нечего подсвечивать и некуда идти.
  const cellAt = (e: ThreeEvent<PointerEvent | MouseEvent>) => {
    const local = activeOffset();
    const cell = worldToCell(e.point.x - local.x, e.point.z - local.z, room.size);
    return cell && floorTest(room)(cell.x, cell.z) ? cell : null;
  };

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > CLICK_TOLERANCE_PX) return;
    // Клик мимо предметов закрывает карточку выбранного предмета.
    useInteractionStore.getState().select(null);
    const goal = cellAt(e);
    if (!goal) return;
    const { world } = useWorldStore.getState();
    // Персонаж на другом этаже — идёт сюда через лестницу.
    if (characterLevel(world) !== activeLevel(world)) {
      const legs = planRoute(world, { level: characterLevel(world), pos: world.character.pos }, activeLevel(world), (from, occupancy) => {
        const cells = findPath(occupancy, from, goal);
        return cells && { cells, target: goal };
      });
      if (legs) startRoute(legs);
      return;
    }
    const path = findPath(blocked, world.character.pos, goal);
    if (path && path.length > 0) walk(path, goal);
  };

  return (
    <group>
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0.01, 0]}
        onPointerMove={(e) => setHover(cellAt(e))}
        onPointerOut={() => setHover(null)}
        onClick={onClick}
      >
        <planeGeometry args={[width, depth]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>

      {hover && <CellMarker cell={hover} roomSize={room.size} color={isWalkable(blocked, hover) ? '#6fbf73' : '#d9665b'} opacity={0.35} />}
      {target && <CellMarker cell={target} roomSize={room.size} color="#c9845f" opacity={0.6} ring />}
    </group>
  );
}

interface CellMarkerProps {
  cell: GridPos;
  roomSize: GridSize;
  color: string;
  opacity: number;
  ring?: boolean;
}

function CellMarker({ cell, roomSize, color, opacity, ring = false }: CellMarkerProps) {
  const c = cellCenter(cell, roomSize);
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[c.x, 0.012, c.z]} raycast={() => null}>
      {ring ? (
        <ringGeometry args={[CELL_SIZE * 0.25, CELL_SIZE * 0.4, 32]} />
      ) : (
        <planeGeometry args={[CELL_SIZE * 0.92, CELL_SIZE * 0.92]} />
      )}
      <meshBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} />
    </mesh>
  );
}
