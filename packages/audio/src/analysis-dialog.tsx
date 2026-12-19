import type { Shortcuts } from "./shortcuts.js";
import { createPortal } from "react-dom";
import { PeakIndex } from "./peak-index.js";
import { useCallback, useMemo, useEffect, useRef, useState } from "react";
import { Dialog, Drawer, IconButton, Button, Select } from "@eacsu/mina-ui";
import { SlidersHorizontal } from "lucide-react";
import { openAudioStream, type FileStream } from "./file-stream.js";
import type { Player } from "./playback.js";
import { useAnalysisParameters } from "./parameters.js";

import { AudioLoading, AudioWorkbench } from "./workbench.js";

export interface AudioAnalysisDialogProps {
  src: string | Blob;
  player: Player;
  open: boolean;
  shortcuts?: Shortcuts;
  onOpenChange: (open: boolean) => void;
}

type Settings = ReturnType<typeof useAnalysisParameters>["settings"];

// Playback owns the clock. The decoder only advances while a visible window needs data.
function useAnalysisWindow(src: string | Blob, player: Player, settings: Settings, channel: number | "mix") {
  const peakIndex = useMemo(() => new PeakIndex(), [src, channel]);
  const [result, setWindow] = useState<{ file: FileStream }>();
  const [error, fail] = useState("");
  const [loading, setLoading] = useState<{ label: string; fraction?: number }>({ label: "正在打开音频" });
  const keepView = useRef(false);
  const [generation, reload] = useState(0);
  const clock = useRef(player.time);
  const active = useRef<FileStream | undefined>(undefined);
  const wake = useRef<() => void>(() => {});
  useEffect(() => {
    const jump = Math.abs(player.time - clock.current) > 1;
    clock.current = player.time;
    const h = active.current?.session.history;
    if (jump && (!h || player.time < h.start || player.time > h.end + 5)) {
      keepView.current = true;
      reload((n) => n + 1);
    } else wake.current();
  }, [player.time]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    if (!keepView.current) setWindow(undefined);
    keepView.current = false;
    fail("");
    setLoading({ label: "正在打开音频" });
    let running = false;
    active.current = undefined;
    function failure(e: unknown) {
      if (signal.aborted) return;
      fail(e instanceof Error ? e.message : String(e));
      controller.abort();
      setWindow(undefined);
    }
    // Cap the spectral ring for large FFTs / short hops, leaving space for waveform levels.
    const seconds = Math.min(
      120,
      Math.floor((((96 * 1024 * 1024) / (settings.fftSize / 2 + 17)) * settings.hopMs) / 1000),
    );
    const startAt =
      player.duration && player.duration <= seconds
        ? 0
        : Math.max(0, clock.current - Math.min(10, seconds / 3));
    async function run() {
      const stream = await openAudioStream(src, {
        ...settings,
        signal,
        seconds,
        startAt,
        channel,
        replay: false,
        peakIndex,
      });
      if (signal.aborted) return;
      active.current = stream;
      const h = stream.session.history;
      async function pump(initial = false) {
        if (running || signal.aborted) return;
        running = true;
        try {
          const entire =
            !!stream.duration && !stream.estimated && stream.duration <= seconds && h.start === 0;
          if (clock.current < h.start - 0.01) {
            controller.abort();
            reload((n) => n + 1);
            return;
          }
          const ahead = Math.min(8, seconds / 3);
          const end = h.end;
          const start = h.start;
          const goal = entire
            ? stream.duration!
            : Math.min(clock.current + ahead, stream.estimated ? Infinity : (stream.duration ?? Infinity));
          // Keep decoder chunk cadence independent of React renders.
          let nextReport = 0;
          function report() {
            const now = performance.now();
            if (signal.aborted || now < nextReport || goal <= start) return;
            nextReport = now + 50;
            setLoading({
              label: entire ? "正在分析音频" : "正在缓冲播放窗口",
              fraction: (h.end - start) / (goal - start),
            });
          }
          const stop = initial ? h.subscribe(report) : undefined;
          try {
            if (initial) report();
            while (!stream.done && (entire || h.end < clock.current + ahead)) {
              await stream.prefetch(h.end, Math.min(4.8, ahead));
              if (signal.aborted) return;
            }
          } finally {
            stop?.();
          }
          if (!signal.aborted && (initial || h.end !== end)) setWindow({ file: stream });
        } finally {
          running = false;
        }
      }
      wake.current = () => {
        if (clock.current < h.start || (!stream.done && h.end - clock.current < Math.min(8, seconds / 3)))
          void pump().catch(failure);
      };
      await pump(true);
    }
    void run().catch(failure);
    return () => {
      wake.current = () => {};
      controller.abort();
    };
  }, [src, settings, channel, generation]);
  return { file: result?.file, loading, error, retry: () => reload((n) => n + 1) };
}

export function AudioAnalysisDialog(props: AudioAnalysisDialogProps) {
  return props.open ? <AnalysisPanel {...props} /> : null;
}
function AnalysisPanel({ src, player, shortcuts, onOpenChange }: AudioAnalysisDialogProps) {
  const { settings, panel } = useAnalysisParameters();
  const [channel, setChannel] = useState<number | "mix">("mix");
  const [side, expand] = useState(true);
  const [drawer, show] = useState(false);
  const [mobile, compact] = useState(() => matchMedia("(max-width:900px)").matches);
  useEffect(() => {
    const media = matchMedia("(max-width:900px)");
    const change = () => {
      compact(media.matches);
      show(false);
    };
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  const { file, loading, error, retry } = useAnalysisWindow(src, player, settings, channel);
  const h = file?.session.history;
  const limit = (h?.format.sampleRate ?? 48000) / 2;
  const { display, fields } = useMemo(() => panel(limit), [panel, limit]);
  const expanded = mobile ? drawer : side;
  const params = (
    <>
      {file && file.channels > 1 && (
        <Select
          className="ma-line"
          label="声道"
          value={String(channel)}
          options={[
            { value: "mix", label: "混音" },
            ...Array.from({ length: file.channels }, (_, i) => ({
              value: String(i),
              label: "声道 " + (i + 1),
            })),
          ]}
          onValueChange={(v) => setChannel(v === "mix" ? "mix" : +v)}
        />
      )}
      {fields}
    </>
  );
  // Mina Dialog accepts a string title. Keep actions outside its accessible name.
  const [header, setHeader] = useState<HTMLElement | null>(null);
  const locateHeader = useCallback((node: HTMLDivElement | null) => {
    if (node) setHeader(node.closest(".mi-dialog")?.querySelector("header") ?? null);
  }, []);
  useEffect(() => {
    if (header && h && header.contains(document.activeElement))
      header.parentElement?.querySelector<HTMLElement>(".ma-track")?.focus({ preventScroll: true });
  }, [header, h]);
  const controls = (
    <div className="ma-analysis-tools">
      <IconButton
        label="分析参数"
        aria-expanded={expanded}
        selected={expanded}
        onClick={() => (mobile ? show(true) : expand(!side))}
      >
        <SlidersHorizontal aria-hidden="true" />
      </IconButton>
      {h && (
        <span>
          {h.format.sampleRate / 1000} kHz · {(h.format.sampleRate / settings.fftSize).toFixed(2)} Hz / 频点
        </span>
      )}
    </div>
  );
  return (
    <Dialog
      title="音频分析"
      size="xl"
      height="min(840px, calc(100dvh - 32px))"
      scroll="body"
      mobileFullscreen
      open
      onOpenChange={onOpenChange}
    >
      <div className="ma-analysis" ref={locateHeader}>
        {header && createPortal(controls, header)}
        <div className="ma-analysis-main">
          {h ? (
            <>
              <AudioWorkbench
                source={h}
                shortcuts={shortcuts}
                transport
                player={player.duration || !file?.duration ? player : { ...player, duration: file.duration }}
                {...display}
                realtime={false}
                file={file}
                extent={{ start: 0, end: Math.max(h.end, player.duration || file?.duration || 0) }}
              />
            </>
          ) : (
            <>
              {error ? (
                <div role="alert">
                  {error} <Button onClick={retry}>重试分析</Button>
                </div>
              ) : (
                <AudioLoading {...loading} />
              )}
            </>
          )}
        </div>
        {mobile ? (
          <Drawer title="分析参数" open={drawer} onOpenChange={show}>
            {params}
          </Drawer>
        ) : (
          side && <aside>{params}</aside>
        )}
      </div>
    </Dialog>
  );
}
