import { SourceBar, useAudioDrop, type Input } from "./source-bar";
import { useEffect, useState } from "react";
import { useAnalysisParameters, AudioLoading, AudioWorkbench } from "@eacsu/mina-audio/workbench";
import { Select } from "@eacsu/mina-ui";
import { useAnalysisPanel } from "./analysis-panel";
import { type ScopeProps } from "@eacsu/mina-audio";
import { useWindowPlayer } from "@eacsu/mina-audio/playback";
import {
  createAudioSession,
  openAudioStream,
  type FileStream,
  type AudioSession,
} from "@eacsu/mina-audio/stream";
import { rate, song, wav } from "./signals";

type Result = { session: AudioSession; file?: FileStream };
function demoRecording() {
  const pcm = new Float32Array(song.length * 5);
  for (let i = 0; i < pcm.length; i += song.length) pcm.set(song, i);
  return wav(pcm);
}

function useAnalysis(
  input: Input,
  stream: boolean,
  settings: ReturnType<typeof useAnalysisParameters>["settings"],
  channel: number | "mix",
) {
  const [buffered, setBuffered] = useState<number>();
  const [result, set] = useState<Result>();
  const [error, fail] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let active: AudioSession | undefined;
    async function run() {
      set(undefined);
      setBuffered(undefined);
      fail("");
      // Defer synthetic signal generation while mounting and cancel superseded configurations.
      await new Promise((r) => setTimeout(r, 0));
      signal.throwIfAborted();
      if (input === "scarborough" && !stream) {
        const pcm = song;
        active = await createAudioSession({
          ...settings,
          sampleRate: rate,
          mode: "file",
          seconds: pcm.length / rate,
        });
        if (signal.aborted) return active.dispose();
        await active.append(pcm);
        if (!signal.aborted) set({ session: active });
      } else {
        const file = await openAudioStream(
          input === "scarborough" ? demoRecording() : input,
          {
            ...settings,
            channel,
            signal,
          },
          setBuffered,
        );
        if (!signal.aborted) set({ session: file.session, file });
      }
    }
    void run().catch((e) => {
      if (!signal.aborted) {
        active?.dispose();
        fail(e.message);
      }
    });
    return () => {
      controller.abort();
      active?.dispose();
    };
  }, [input, stream, settings, channel]);
  return { result, error, buffered };
}
function Plot({
  data,
  display,
  preloadSeconds,
}: {
  data: Result;
  display: Partial<ScopeProps>;
  preloadSeconds: number;
}) {
  const player = useWindowPlayer(data.file ?? data.session, { preloadSeconds });
  const file = player.file;
  const session = file?.session ?? data.session;
  const h = session.history;
  return (
    <>
      <AudioWorkbench transport {...display} realtime={false} file={file} source={h} player={player} />
      {file && (
        <div className="window-info">
          已缓存 {h.start.toFixed(1)} – {file.bufferedEnd.toFixed(1)} s ·{" "}
          {file.duration ? (file.estimated ? "约 " : "共 ") + file.timelineEnd.toFixed(1) + " s" : "时长未知"}{" "}
          ·{" "}
          {file.fullyBuffered
            ? "已读完"
            : Number.isFinite(preloadSeconds)
              ? `随播放预读 ${preloadSeconds} 秒`
              : "预读至结尾"}
        </div>
      )}
      <div className="telemetry">
        <span>{session.backend === "wasm" ? "Wasm SIMD" : "JavaScript"}</span>
        <span>{h.format.sampleRate / 1000} kHz</span>
        <span>{(h.format.sampleRate / h.format.fftSize).toFixed(2)} Hz / 频点</span>
        <span>
          {file ? "最近一批" : "分析"} {session.analysisMs.toFixed(2)} ms
        </span>
        <span>缓存 {((session.bytes + (file?.bufferedBytes ?? 0)) / 2 ** 20).toFixed(2)} MiB</span>
      </div>
    </>
  );
}
export function Laboratory({ stream = false }: { stream?: boolean }) {
  const [input, choose] = useState<Input>("scarborough");
  const [preloadSeconds, setPreload] = useState(10);
  const [channel, setChannel] = useState<number | "mix">("mix");
  const { settings, panel, resetBand } = useAnalysisParameters();
  const { result, error, buffered } = useAnalysis(input, stream, settings, channel);
  const limit = (result?.session.history.format.sampleRate ?? rate) / 2;
  const { fields, display } = panel(limit, input === "scarborough" ? 1200 : limit);
  const parameters = (
    <>
      {(stream || input !== "scarborough") && (
        <div className="ma-parameters">
          <h3>播放</h3>
          <div className="ma-param">
            <span>预加载</span>
            <Select
              label="预加载时长"
              value={String(preloadSeconds)}
              onValueChange={(v) => setPreload(Number(v))}
              options={[
                ...[5, 10, 30, 60].map((n) => ({ value: String(n), label: n + " 秒" })),
                { value: "Infinity", label: "直到结尾" },
              ]}
            />
          </div>
          {!Number.isFinite(preloadSeconds) && <small>将缓存剩余音频，长文件会占用更多内存。</small>}
        </div>
      )}
      {fields}
    </>
  );
  const pick = (value: Input) => {
    choose(value);
    setChannel("mix");
    resetBand();
  };
  const { over, drop } = useAudioDrop(pick);
  const { toggle, content } = useAnalysisPanel(parameters);
  const controls = (
    <SourceBar
      input={input}
      pick={pick}
      over={over}
      channels={result?.file?.channels}
      channel={channel}
      setChannel={setChannel}
    />
  );
  return (
    <main className="lab">
      <div className="lab-head">
        <h1>{stream ? "长音频回听" : "音频实验室"}</h1>
        {controls}
        {toggle}
      </div>
      <div className="lab-body">
        <section className="desk" {...drop}>
          {result ? (
            <Plot data={result} display={display} preloadSeconds={preloadSeconds} />
          ) : (
            <div className="placeholder">
              {error ? (
                <div role="alert">{error}</div>
              ) : (
                <AudioLoading
                  label={
                    input === "scarborough" && !stream
                      ? "正在分析音频"
                      : buffered === undefined
                        ? "正在打开音频"
                        : "正在缓冲首段"
                  }
                  fraction={buffered}
                />
              )}
            </div>
          )}
        </section>
        {content}
      </div>
    </main>
  );
}
