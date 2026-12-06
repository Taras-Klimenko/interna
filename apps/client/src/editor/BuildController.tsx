import { useEffect, useMemo, useRef, useState } from 'react';
import { useThree } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import { BufferGeometry, Float32BufferAttribute, Plane, Raycaster, Vector2, Vector3 } from 'three';
import { CELL_SIZE } from '@interna/shared';
import { useEditorStore } from '../store/editorStore';
import { useWorldStore } from '../store/worldStore';
import { roomDimensions } from '../scene/grid';
import { DOOR_WIDTH, MAX_SIDE } from '../scene/roomPlan';
import { startWork } from './customPlan';
import { activeOffset } from '../scene/levels';
import { previewOf, strokeOf, type Point, type StrokePreview } from './strokes';

const FLOOR = new Plane(new Vector3(0, 1, 0), 0);
const raycaster = new Raycaster();
const ndc = new Vector2();
const hit = new Vector3();

/** Сколько клеток вокруг дома показываем для пристроек. */
const MARGIN = 5;
const COLORS = { add: '#4f9a54', cut: '#c0533a', grid: '#a8835f' };

/**
 * Стройка прямо в 3D: штрихи по полу теми же инструментами, что на чертеже. Левая кнопка и один палец рисуют,
 * камеру вращают правой кнопкой или двумя пальцами (это настраивает CameraRig). Курсор — луч до плоскости пола,
 * поэтому стоящие стены и мебель рисовать не мешают.
 */
export function BuildController() {
  const gl = useThree((s) => s.gl);
  const get = useThree((s) => s.get);
  const tool = useEditorStore((s) => s.buildTool);
  const room = useWorldStore((s) => s.world.room);
  const work = useMemo(() => startWork(room), [room]);
  const [drag, setDrag] = useState<{ from: Point; to: Point } | null>(null);
  const [hover, setHover] = useState<Point | null>(null);

  // Обработчики живут дольше одного рендера: свежие значения — через ref.
  const live = useRef({ tool, room, work, drag });
  live.current = { tool, room, work, drag };

  useEffect(() => {
    const canvas = gl.domElement;
    const pointers = new Set<number>();

    const pointAt = (e: PointerEvent): Point | null => {
      const rect = canvas.getBoundingClientRect();
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, get().camera);
      const local = activeOffset();
      FLOOR.constant = -local.y;
      if (!raycaster.ray.intersectPlane(FLOOR, hit)) return null;
      const { width, depth } = roomDimensions(live.current.room.size);
      return { u: (hit.x - local.x + width / 2) / CELL_SIZE, v: (hit.z - local.z + depth / 2) / CELL_SIZE };
    };
    const update = (next: typeof drag) => {
      live.current.drag = next;
      setDrag(next);
    };

    const onDown = (e: PointerEvent) => {
      pointers.add(e.pointerId);
      // Второй палец — это камера: начатый штрих отменяем.
      if (pointers.size > 1) return update(null);
      if (e.button !== 0) return;
      const p = pointAt(e);
      if (p) update({ from: p, to: p });
      setHover(null);
    };
    const onMove = (e: PointerEvent) => {
      const { drag: now } = live.current;
      if (now) {
        const p = pointers.has(e.pointerId) ? pointAt(e) : null;
        if (p) update({ from: now.from, to: p });
      } else if (e.pointerType === 'mouse' && e.target === canvas && pointers.size === 0) setHover(pointAt(e));
      else setHover(null);
    };
    const onUp = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId)) return;
      const { drag: now, tool: active, work: current } = live.current;
      update(null);
      if (!now || !active || e.type === 'pointercancel') return;
      const stroke = strokeOf(active, now.from, pointAt(e) ?? now.to, current);
      if (stroke) useEditorStore.getState().drawPlan(stroke.change, stroke.autoDoors);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        if (live.current.drag) update(null);
        else useEditorStore.getState().setBuildTool(null);
      } else if (e.code === 'KeyZ' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        useEditorStore.getState().undoReshape();
      }
    };
    const onMenu = (e: Event) => e.preventDefault();

    canvas.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKey);
    canvas.addEventListener('contextmenu', onMenu);
    canvas.style.cursor = 'crosshair';
    return () => {
      canvas.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKey);
      canvas.removeEventListener('contextmenu', onMenu);
      canvas.style.cursor = '';
    };
  }, [gl, get]);

  if (!tool) return null;
  const { width, depth } = roomDimensions(room.size);
  const preview = previewOf(tool, drag, hover, work);
  return (
    <group position={[-width / 2, 0, -depth / 2]}>
      <BuildGrid w={room.size.w} h={room.size.h} />
      {preview && <Preview preview={preview} />}
    </group>
  );
}

/** Сетка вокруг дома: сюда можно пристраивать. Дальше предельного размера дома её нет. */
function BuildGrid({ w, h }: { w: number; h: number }) {
  const geometry = useMemo(() => {
    const mx = Math.min(MARGIN, MAX_SIDE - w);
    const mz = Math.min(MARGIN, MAX_SIDE - h);
    const points: number[] = [];
    for (let x = -mx; x <= w + mx; x++) points.push(x * CELL_SIZE, 0, -mz * CELL_SIZE, x * CELL_SIZE, 0, (h + mz) * CELL_SIZE);
    for (let z = -mz; z <= h + mz; z++) points.push(-mx * CELL_SIZE, 0, z * CELL_SIZE, (w + mx) * CELL_SIZE, 0, z * CELL_SIZE);
    return new BufferGeometry().setAttribute('position', new Float32BufferAttribute(points, 3));
  }, [w, h]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <lineSegments geometry={geometry} position={[0, -0.02, 0]} raycast={() => null}>
      <lineBasicMaterial color={COLORS.grid} transparent opacity={0.28} depthWrite={false} />
    </lineSegments>
  );
}

/** Что получится, если отпустить сейчас: прямоугольник, стена с размером, дверь. Видно сквозь мебель и стены. */
function Preview({ preview }: { preview: StrokePreview }) {
  const s = CELL_SIZE;
  if (preview.kind === 'rect') {
    const { rect, cut, label } = preview;
    const at: [number, number, number] = [(rect.x + rect.w / 2) * s, 0.03, (rect.z + rect.h / 2) * s];
    return (
      <>
        <mesh position={at} rotation={[-Math.PI / 2, 0, 0]} renderOrder={5} raycast={() => null}>
          <planeGeometry args={[rect.w * s, rect.h * s]} />
          <meshBasicMaterial color={cut ? COLORS.cut : COLORS.add} transparent opacity={0.35} depthTest={false} depthWrite={false} toneMapped={false} />
        </mesh>
        <Label at={at} text={label} />
      </>
    );
  }
  if (preview.kind === 'node') {
    return (
      <mesh position={[preview.x * s, 0.05, preview.z * s]} renderOrder={5} raycast={() => null}>
        <sphereGeometry args={[0.07, 16, 12]} />
        <meshBasicMaterial color={COLORS.add} depthTest={false} transparent opacity={0.9} toneMapped={false} />
      </mesh>
    );
  }
  const line =
    preview.kind === 'line'
      ? { alongX: preview.a.z === preview.b.z, line: preview.a.z === preview.b.z ? preview.a.z : preview.a.x, from: preview.a.z === preview.b.z ? Math.min(preview.a.x, preview.b.x) : Math.min(preview.a.z, preview.b.z), length: Math.abs(preview.a.x - preview.b.x) + Math.abs(preview.a.z - preview.b.z), cut: preview.cut }
      : preview.kind === 'door'
        ? { alongX: preview.door.alongX, line: preview.door.line, from: preview.door.at, length: DOOR_WIDTH, cut: preview.cut }
        : { alongX: preview.alongX, line: preview.line, from: preview.i, length: 1, cut: true };
  const middle = (line.from + line.length / 2) * s;
  const height = preview.kind === 'door' ? 0.5 : 0.35;
  const at: [number, number, number] = line.alongX ? [middle, height / 2, line.line * s] : [line.line * s, height / 2, middle];
  return (
    <>
      <mesh position={at} renderOrder={5} raycast={() => null}>
        <boxGeometry args={line.alongX ? [line.length * s, height, 0.16] : [0.16, height, line.length * s]} />
        <meshBasicMaterial color={line.cut ? COLORS.cut : COLORS.add} transparent opacity={0.6} depthTest={false} depthWrite={false} toneMapped={false} />
      </mesh>
      {preview.kind === 'line' && <Label at={[at[0], height, at[2]]} text={preview.label} />}
    </>
  );
}

function Label({ at, text }: { at: [number, number, number]; text: string }) {
  return (
    <Html position={at} center zIndexRange={[2, 0]} style={{ pointerEvents: 'none' }}>
      <span className="build-label">{text}</span>
    </Html>
  );
}
