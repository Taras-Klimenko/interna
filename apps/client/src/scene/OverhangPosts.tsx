import { useMemo } from 'react';
import { CELL_SIZE, type World } from '@interna/shared';
import { useWorldStore } from '../store/worldStore';
import { LEVEL_HEIGHT, SLAB, levelView } from './levels';
import { houseOf } from './roomPlan';
import { between } from './stairs';

/**
 * Опоры под нависающим этажом: там, где под полом этажа нет ни пола, ни проёма этажа ниже, перекрытие держат
 * деревянные столбы — по углам навеса и вдоль длинных краёв. Столб стоит под внешней стеной и уходит вниз до пола
 * ближайшего этажа под ним, а если под ним ничего нет — до низа подставки диорамы.
 */

const POST = { width: 0.14, color: '#7b5a42' };
const FOOTING = { width: 0.26, height: 0.08, color: '#b9ad9b' };
/** Вдоль длинного края навеса — столб хотя бы через столько клеток. */
const EDGE_STEP = 4;
/** Толщина внешней стены (как в Room): столб — под её серединой. */
const WALL_THICKNESS = 0.12;
/** Низ подставки диорамы под первым этажом (её толщина вместе с полом, как в Room). */
const BASE_BOTTOM = -(0.06 + 0.35);

interface Post {
  x: number;
  z: number;
  /** Низ и верх столба в координатах этажа. */
  bottom: number;
  top: number;
  footing: boolean;
}

export function postsUnder(world: World, level: number): Post[] {
  const view = levelView(world, level);
  if (!view || level === 0) return [];
  const house = houseOf(view.room);
  const { w, h } = view.room.size;
  // Этажи ниже: есть ли у них под клеткой этого этажа пол (или проём над лестницей — он тоже держит перекрытие).
  const lower = Array.from({ length: level }, (_, k) => {
    const below = levelView(world, k);
    if (!below) return null;
    const by = between(world, k, level);
    const test = houseOf(below.room);
    return (x: number, z: number) => test.isFloor(x - by.x, z - by.z) || test.wellAt(x - by.x, z - by.z);
  });
  const supported = (x: number, z: number) => lower[level - 1]?.(x, z) ?? false;
  const overhang = (x: number, z: number) => house.isFloor(x, z) && !supported(x, z);

  const posts: Post[] = [];
  for (let vz = 0; vz <= h; vz++) {
    for (let vx = 0; vx <= w; vx++) {
      const around = [
        { x: vx - 1, z: vz - 1 },
        { x: vx, z: vz - 1 },
        { x: vx - 1, z: vz },
        { x: vx, z: vz },
      ];
      // Рядом стена нижнего этажа — она и держит.
      if (around.some((c) => supported(c.x, c.z))) continue;
      const over = around.map((c) => overhang(c.x, c.z));
      const count = over.filter(Boolean).length;
      if (count === 0 || count === 4) continue;
      const [a, b, c, d] = over;
      const straight = count === 2 && ((a && b) || (c && d) || (a && c) || (b && d));
      // Прямой край — столб только через EDGE_STEP клеток, на углах — всегда.
      if (straight) {
        const alongX = (a && b) || (c && d);
        if ((alongX ? vx : vz) % EDGE_STEP !== 0) continue;
      }
      // Наружу от пола — к клеткам без пола: туда, где стоит внешняя стена.
      let ox = 0;
      let oz = 0;
      around.forEach((cell, i) => {
        const sign = over[i] ? -1 : 1;
        ox += sign * (cell.x < vx ? -1 : 1);
        oz += sign * (cell.z < vz ? -1 : 1);
      });
      const x = vx * CELL_SIZE - (w * CELL_SIZE) / 2 + Math.sign(ox) * (WALL_THICKNESS / 2);
      const z = vz * CELL_SIZE - (h * CELL_SIZE) / 2 + Math.sign(oz) * (WALL_THICKNESS / 2);
      // Вниз до ближайшего этажа, у которого здесь пол; нет такого — до низа подставки.
      const inner = around.find((_, i) => over[i])!;
      let floorBelow = -1;
      for (let k = level - 2; k >= 0; k--) {
        if (lower[k]?.(inner.x, inner.z)) {
          floorBelow = k;
          break;
        }
      }
      const bottom = floorBelow >= 0 ? (floorBelow - level) * LEVEL_HEIGHT : BASE_BOTTOM - level * LEVEL_HEIGHT;
      posts.push({ x, z, bottom, top: -SLAB, footing: floorBelow < 0 });
    }
  }
  return posts;
}

/** Столбы под этажом level — в координатах его группы. */
export function OverhangPosts({ level }: { level: number }) {
  const world = useWorldStore((s) => s.world);
  const posts = useMemo(
    () => postsUnder(world, level),
    // Столбы зависят только от планов этажей, не от вещей и персонажа.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [world.room, world.levels, world.level, level],
  );
  return (
    <group>
      {posts.map((post, i) => (
        <group key={i} position={[post.x, 0, post.z]}>
          <mesh position={[0, (post.bottom + post.top) / 2, 0]} castShadow receiveShadow raycast={() => null}>
            <boxGeometry args={[POST.width, post.top - post.bottom, POST.width]} />
            <meshStandardMaterial color={POST.color} roughness={0.75} />
          </mesh>
          {post.footing && (
            <mesh position={[0, post.bottom + FOOTING.height / 2, 0]} receiveShadow raycast={() => null}>
              <boxGeometry args={[FOOTING.width, FOOTING.height, FOOTING.width]} />
              <meshStandardMaterial color={FOOTING.color} roughness={0.9} />
            </mesh>
          )}
        </group>
      ))}
    </group>
  );
}
