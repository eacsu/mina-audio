import { useEffect, useState } from "react";
import { createAudioSession, type AudioSession } from "./session.js";
import type { useAnalysisParameters } from "./parameters.js";

export interface SessionAnalysis {
  session: AudioSession;
  settings: ReturnType<typeof useAnalysisParameters>["settings"];
}

type Result = { input: AudioSession; output?: AudioSession; busy?: boolean; error?: string };

/** The capture session owns the playback clock and PCM. Only the plot changes. */
export function useSessionAnalysis(analysis: SessionAnalysis | undefined, live: boolean) {
  const session = analysis?.session;
  const generation = session?.history.generation;
  const { fftSize, window, preEmphasis, hopMs, backend } = analysis?.settings ?? {};
  const [result, set] = useState<Result>();
  useEffect(() => {
    if (!session || !hopMs) {
      set(undefined);
      return;
    }
    const input = session;
    const h = input.history;
    const f = h.format;
    const { sampleRate } = f;
    if (
      f.fftSize === fftSize &&
      f.window === window &&
      f.preEmphasis === preEmphasis &&
      f.hop === Math.round((sampleRate * hopMs) / 1000) &&
      (backend === "auto" || input.backend === backend)
    ) {
      set(undefined);
      return;
    }
    let closed = false;
    let output: AudioSession | undefined;
    let unsubscribe: (() => void) | undefined;
    function close() {
      closed = true;
      unsubscribe?.();
      output?.dispose();
    }
    function failed(error: unknown) {
      if (closed) return;
      close();
      set({ input, error: error instanceof Error ? error.message : String(error) });
    }
    set((old) => ({ input, output: old?.input === input ? old.output : undefined, busy: true }));
    async function open() {
      const next = await createAudioSession({
        mode: "file",
        replay: false,
        sampleRate,
        fftSize,
        window,
        preEmphasis,
        hopMs,
        backend,
        seconds: live ? f.seconds : Math.min(f.seconds, Math.max(1, Math.ceil(h.end - h.start) + 1)),
      });
      if (closed) return next.dispose();
      output = next;
      let cursor = h.start;
      let running = false;
      let ready = false;
      async function drain() {
        if (running || closed) return;
        running = true;
        try {
          while (!closed && cursor < h.end) {
            cursor = Math.max(cursor, h.start);
            const end = Math.min(cursor + 0.25, h.end);
            await next.append(input.replay(cursor, end), cursor);
            cursor = end;
          }
          if (!closed && !ready) {
            ready = true;
            set({ input, output: next });
          }
        } catch (error) {
          failed(error);
        } finally {
          running = false;
        }
      }
      unsubscribe = h.subscribe(() => void drain());
      await drain();
    }
    const timer = setTimeout(() => void open().catch(failed), 100);
    return () => {
      clearTimeout(timer);
      close();
    };
  }, [session, generation, live, fftSize, window, preEmphasis, hopMs, backend]);
  return session && result?.input === session ? result : undefined;
}
