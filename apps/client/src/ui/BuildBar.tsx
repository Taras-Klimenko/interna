import { TOOLS, type Tool } from '../editor/strokes';
import { useEditorStore } from '../store/editorStore';
import { useWorldStore } from '../store/worldStore';

/** Кнопки инструментов рисования — на чертеже и при стройке в 3D. */
export function PlanTools({ tool, onPick }: { tool: Tool; onPick: (tool: Tool) => void }) {
  return (
    <div className="plan-draw-tools" role="toolbar" aria-label="Инструменты">
      {TOOLS.map((item) => (
        <button key={item.id} type="button" aria-pressed={tool === item.id} onClick={() => onPick(item.id)}>
          <span aria-hidden="true">{item.icon}</span>
          {item.label}
        </button>
      ))}
    </div>
  );
}

/** Панель стройки в 3D: инструменты, отмена и «Готово». */
export function BuildBar({ tool }: { tool: Tool }) {
  const history = useEditorStore((s) => s.reshapeHistory);
  const objects = useWorldStore((s) => s.world.objects);
  const { setBuildTool, undoReshape } = useEditorStore.getState();
  const canUndo = history.length > 0 && history.at(-1)!.after === objects;
  const active = TOOLS.find((item) => item.id === tool)!;

  return (
    <div className="build-bar" role="dialog" aria-label="Стройка">
      <div className="build-bar-head">
        <p className="plan-draw-hint">
          {active.hint}{' '}
          <span className="build-camera">
            <span className="build-camera-mouse">Камера — правая кнопка мыши.</span>
            <span className="plan-draw-gestures">Камера — два пальца.</span>
          </span>
        </p>
        <button type="button" className="chip" onClick={undoReshape} disabled={!canUndo} title="Ctrl+Z">
          ↶ Отменить
        </button>
        <button type="button" className="book-submit" onClick={() => setBuildTool(null)}>
          Готово
        </button>
      </div>
      <PlanTools tool={tool} onPick={setBuildTool} />
    </div>
  );
}
