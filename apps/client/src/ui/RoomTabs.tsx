import { useEffect } from 'react';
import { useWorldStore } from '../store/worldStore';
import { useUiStore } from '../store/uiStore';
import { roomCount, roomName } from '../scene/roomPlan';

/** Переключатель комнат над диорамой: весь дом или одна комната — камера подъезжает, и её стены поднимаются. */
export function RoomTabs() {
  const room = useWorldStore((s) => s.world.room);
  const focus = useUiStore((s) => s.focusRoom);
  const setFocus = useUiStore((s) => s.setFocusRoom);
  const count = roomCount(room);

  // Комнат стало меньше — той, на которую смотрели, больше нет.
  useEffect(() => {
    if (focus !== null && (count < 2 || focus >= count)) setFocus(null);
  }, [focus, count, setFocus]);

  if (count < 2) return null;
  return (
    <div className="room-tabs" role="group" aria-label="Какую комнату показать">
      <button type="button" aria-pressed={focus === null} onClick={() => setFocus(null)}>
        Весь дом
      </button>
      {Array.from({ length: count }, (_, i) => (
        <button key={i} type="button" aria-pressed={focus === i} onClick={() => setFocus(i)}>
          {roomName(room, i)}
        </button>
      ))}
    </div>
  );
}
