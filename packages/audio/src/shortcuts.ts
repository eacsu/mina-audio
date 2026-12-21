import { createContext, useContext, useEffect, useRef } from "react";
import type { Player, WindowPlayer } from "./playback.js";
import type { Interval } from "./scope.js";

export type Shortcuts = "active" | "global" | false;
export const PlaybackShortcuts = createContext<Shortcuts>("active");

// Each document dispatches Space once, even with a dialog over its original player.
type Binding = { root: HTMLElement; global: boolean; run: () => void };
const bindings = new Set<Binding>();
function dispatch(event: KeyboardEvent) {
  if (
    event.key !== " " ||
    event.defaultPrevented ||
    event.isComposing ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  const target = event.target;
  if (
    !(target instanceof HTMLElement) ||
    target.isContentEditable ||
    target.closest(
      'input:not(.ma-position), textarea, select, button:not(.ma-play, [data-ma-playback-space]), [role="menu"], [role="listbox"], [role="textbox"], [role="combobox"]',
    )
  )
    return;
  const modal = target.closest('[role="dialog"]');
  const available = Array.from(bindings)
    .reverse()
    .filter(
      ({ root }) =>
        root.isConnected &&
        !root.closest('[inert],[aria-hidden="true"]') &&
        root.closest('[role="dialog"]') === modal,
    );
  const binding = available.find((b) => b.root.contains(target)) ?? available.find((b) => b.global);
  if (!binding) return;
  event.preventDefault();
  if (!event.repeat) binding.run();
}

export function usePlaybackShortcut(
  player?: Player | WindowPlayer | (() => void),
  mode?: Shortcuts,
  selection?: Interval,
) {
  const inherited = useContext(PlaybackShortcuts);
  const policy = mode ?? inherited;
  const ref = useRef<HTMLDivElement>(null);
  const paused = useRef<Interval | undefined>(undefined);
  const run = useRef(() => {});
  run.current = () => {
    if (!player) return;
    if (typeof player === "function") return player();
    const { time, state } = player;
    const playing = state === "loading" || state === "playing";
    if (!playing && selection && selection.end > selection.start) {
      const resume =
        paused.current?.start === selection.start &&
        paused.current.end === selection.end &&
        time >= selection.start &&
        time < selection.end;
      paused.current = undefined;
      player.playRange({ start: resume ? time : selection.start, end: selection.end });
    } else {
      paused.current = playing ? selection : undefined;
      player.toggle();
    }
  };
  const enabled = !!player && !!policy;
  useEffect(() => {
    const root = ref.current;
    if (!enabled || !root) return;
    const binding = { root, global: policy === "global", run: () => run.current() };
    const activate = () => {
      bindings.delete(binding);
      bindings.add(binding);
    };
    activate();
    root.addEventListener("focusin", activate);
    root.addEventListener("pointerdown", activate);
    document.addEventListener("keydown", dispatch);
    return () => {
      bindings.delete(binding);
      root.removeEventListener("focusin", activate);
      root.removeEventListener("pointerdown", activate);
      if (!bindings.size) document.removeEventListener("keydown", dispatch);
    };
  }, [enabled, policy]);
  return ref;
}
