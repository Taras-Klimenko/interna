import { useWorldStore } from '../store/worldStore';
import { useInteractionStore } from '../store/interactionStore';
import { activeLevel, characterLevel, levelName, levelsOf } from '../scene/levels';
import { DEFAULT_CHARACTER_NAME } from '../store/worldStore';

/** Открыть этаж (если он есть): карточки и подсказки прошлого этажа закрываются. */
export function openLevel(level: number) {
  const { world, setLevel } = useWorldStore.getState();
  if (level === activeLevel(world) || !levelsOf(world).some((item) => item.level === level)) return;
  useInteractionStore.getState().reset();
  setLevel(level);
}

/** Переключатель этажей слева: сверху вниз, как в доме. Видно, на каком этаже персонаж. */
export function LevelTabs() {
  const world = useWorldStore((s) => s.world);
  const levels = levelsOf(world);
  if (levels.length < 2) return null;
  const active = activeLevel(world);
  const withCharacter = characterLevel(world);
  const name = world.character.name.trim() || DEFAULT_CHARACTER_NAME;

  return (
    <div className="level-tabs" role="group" aria-label="Этажи">
      {[...levels].reverse().map((item) => (
        <button
          key={item.level}
          type="button"
          aria-pressed={item.level === active}
          onClick={() => openLevel(item.level)}
          title={`${item.level === withCharacter ? `${levelName(item.level)} — здесь ${name}` : levelName(item.level)} · PageUp / PageDown`}
          aria-label={item.level === withCharacter ? `${levelName(item.level)}, здесь ${name}` : levelName(item.level)}
        >
          {item.level + 1}
          {item.level === withCharacter && <span className="level-tabs-here" aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
}
