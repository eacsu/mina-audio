import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, IconButton, Select } from "@eacsu/mina-ui";
import { Mic, Music2, Square, FolderOpen, RotateCcw } from "lucide-react";
import {
  createAudioSession,
  MicrophoneCapture,
  openAudioStream,
  type AudioSession,
  type FileStream,
} from "@eacsu/mina-audio/stream";
import { useComparisonPlayer, type ComparisonOptions } from "@eacsu/mina-audio/playback";
import { AudioComparison, AudioLoading, useAnalysisParameters } from "@eacsu/mina-audio/workbench";
import { useAnalysisPanel } from "./analysis-panel";
import { createMelody, song, wav } from "./signals";

const names = ["原音", "降噪参考"];
const rates = [0, 100, 300, 800, 1500, 2500];
function Choice({
  name,
  value,
  values,
  change,
  unit,
}: {
  name: string;
  value: number;
  values: number[];
  change: (v: number) => void;
  unit: string;
}) {
  return (
    <label>
      {name}
      <Select
        label={name}
        className="ma-line"
        value={String(value)}
        options={values.map((v) => ({ label: v + " " + unit, value: String(v) }))}
        onValueChange={(v) => change(Number(v))}
      />
    </label>
  );
}
function Display({ options, simulated }: { options: ComparisonOptions; simulated: boolean }) {
  const player = useComparisonPlayer(options);
  const { settings, panel } = useAnalysisParameters();
  const limit = Math.min(...player.voices.map((v) => v.session.history.format.sampleRate)) / 2;
  const { fields, display } = panel(limit, simulated ? 1800 : limit);
  const { toggle, content } = useAnalysisPanel(fields, 1250);
  const [a, b] = player.voices.map((v, i) => ({
    label: simulated ? names[i] : i ? "音轨 B" : "音轨 A",
    source: v.session.history,
  }));
  const first = Math.floor(player.start / 6) * 6;
  const vad = simulated
    ? Array.from({ length: Math.ceil((player.duration - first) / 6) }, (_, i) => ({
        start: first + i * 6 + 0.6,
        end: first + i * 6 + 2.6,
        label: "VAD · 模拟",
      }))
    : [];
  return (
    <>
      <div className="ma-controls mic-controls">
        <span>{simulated ? "斯卡布罗集市 · D 多利亚" : "双轨对比"}</span>
        <span>{player.mode === "live" ? "模拟降噪 · 参考轨未加噪" : "流式解码"}</span>
        {toggle}
      </div>
      <div className="lab-body">
        <div className="comparison-plots">
          <AudioComparison
            tracks={[a, b]}
            player={player}
            analysisSettings={settings}
            regions={vad}
            {...display}
          />
          <div className="comparison-stats">
            {player.voices.map(({ session }, i) => (
              <span key={i}>
                {i ? "B" : "A"} · {session.history.format.sampleRate / 1000} kHz · 分析{" "}
                {session.analysisMs.toFixed(2)} ms · 积压 {session.queuedSeconds.toFixed(2)} s ·{" "}
                {(session.bytes / 1048576).toFixed(1)} MiB
              </span>
            ))}
            {player.buffered && (
              <span>共同缓冲 {Math.max(0, player.buffered.end - player.time).toFixed(1)} s</span>
            )}
          </div>
        </div>
        {content}
      </div>
    </>
  );
}
function noise(i: number) {
  return (((Math.imul(i, 1664525) ^ Math.imul(i + 123, 1013904223)) >>> 0) / 4294967296 - 0.5) * 0.055;
}
type Pair<T> = [T, T];
export function LiveComparison() {
  const [sessions, set] = useState<Pair<AudioSession>>();
  const [mic, useMic] = useState(false);
  const [done, finish] = useState(false);
  const [error, fail] = useState("");
  const [delay, latency] = useState(2);
  const [lag, wait] = useState(300);
  const [jitter, vary] = useState(0);
  const [loss, drop] = useState(false);
  const [shuffle, reorder] = useState(false);
  const config = useRef({ lag, jitter, loss, shuffle });
  config.current = { lag, jitter, loss, shuffle };
  const stop = useRef(() => {});
  const [revision, reset] = useState(0);
  useEffect(() => {
    let closed = false,
      stopped = false,
      timer: number | undefined;
    const sampleRate = 16000;
    const jobs = new Set<number>();
    const owned: AudioSession[] = [];
    const failure = (e: unknown) => {
      if (!closed) fail(String(e));
    };
    const capture = new MicrophoneCapture({
      outputSampleRate: sampleRate,
      packetSamples: 1600,
      format: "pcm16",
      onPacket: ({ startSample, samples }) => feed(startSample, samples as Int16Array),
      onError: failure,
    });
    function feed(startSample: number, samples: Int16Array) {
      if (closed || stopped || !samples.length) return;
      const input = Int16Array.from(samples, (s, i) =>
        Math.max(-32768, Math.min(32767, s + noise(i + startSample) * 32768)),
      );
      const frame = { startSample, sampleRate };
      void owned[0].appendPCM({ ...frame, samples: input }).catch(failure);
      const n = startSample / 1600;
      const { lag, jitter, loss, shuffle } = config.current;
      if (loss && n % 12 === 4) return;
      const id = window.setTimeout(
        () => {
          jobs.delete(id);
          if (!closed) void owned[1].appendPCM({ ...frame, samples }).catch(failure);
          if (stopped && !jobs.size && !closed) finish(true);
        },
        lag + jitter * (0.5 + 0.5 * Math.sin(n * 1.7)) + (shuffle && n % 20 === 8 ? 350 : 0),
      );
      jobs.add(id);
    }
    set(undefined);
    fail("");
    finish(false);
    async function start() {
      for (let i = 0; i < 2; i++) {
        const session = await createAudioSession({ sampleRate, seconds: 120, replay: "int16" });
        if (closed) return session.dispose();
        owned.push(session);
      }
      if (mic) await capture.start();
      else {
        const melody = createMelody(sampleRate);
        let sample = 0;
        const next = () => {
          const data = new Int16Array(1600);
          melody.render(sample, data);
          feed(sample, data);
          sample += 1600;
        };
        next();
        timer = window.setInterval(next, 100);
      }
      if (closed) return;
      set([owned[0], owned[1]]);
      stop.current = () => {
        void (async () => {
          clearInterval(timer);
          if (mic) await capture.stopAndFlush();
          stopped = true;
          if (!jobs.size && !closed) finish(true);
        })().catch(failure);
      };
    }
    void start().catch(failure);
    return () => {
      closed = true;
      clearInterval(timer);
      for (const id of jobs) clearTimeout(id);
      capture.dispose();
      owned.forEach((s) => s.dispose());
    };
  }, [mic, revision]);
  return (
    <>
      <div className="controls">
        <IconButton label={mic ? "返回示例曲" : "开启麦克风"} onClick={() => useMic(!mic)}>
          {mic ? <Music2 /> : <Mic />}
        </IconButton>
        <IconButton
          label={done || error ? "重新采集" : "停止采集"}
          onClick={() => (done || error ? reset((n) => n + 1) : stop.current())}
        >
          {done || error ? <RotateCcw /> : <Square />}
        </IconButton>
        <Choice name="播放延迟" values={[0, 0.5, 1, 2, 3, 5]} value={delay} change={latency} unit="s" />
        <Choice name="返回" values={rates} value={lag} change={wait} unit="ms" />
        <Choice name="抖动" values={rates} value={jitter} change={vary} unit="ms" />
        <label>
          <Checkbox checked={loss} onChange={(e) => drop(e.target.checked)} />
          丢包
        </label>
        <label>
          <Checkbox checked={shuffle} onChange={(e) => reorder(e.target.checked)} />
          乱序
        </label>
      </div>
      {error && <span role="alert">{error}</span>}
      {sessions ? (
        <Display
          simulated={!mic}
          options={{
            mode: "live",
            delaySeconds: delay,
            ended: done,
            tracks: [
              { id: "A", source: sessions[0] },
              { id: "B", source: sessions[1] },
            ],
          }}
        />
      ) : (
        !error && <AudioLoading label="正在准备双轨采集" />
      )}
    </>
  );
}

// Composite Blob parts share the melody data. Decode only the requested WAV ranges.
async function longFile(noisy: boolean) {
  const block = wav(noisy ? Float32Array.from(song, (v, i) => v + noise(i)) : song);
  const body = block.slice(44);
  const header = new DataView(await block.slice(0, 44).arrayBuffer());
  const count = 60;
  header.setUint32(4, 36 + body.size * count, true);
  header.setUint32(40, body.size * count, true);
  return new Blob([header, ...Array<Blob>(count).fill(body)], { type: "audio/wav" });
}
export function LongComparison() {
  const [inputs, pick] = useState<Pair<File | undefined>>([undefined, undefined]);
  const [files, set] = useState<Pair<FileStream>>();
  const [error, fail] = useState("");
  const [ahead, preload] = useState(10);
  useEffect(() => {
    const ctrl = new AbortController();
    set(undefined);
    fail("");
    void Promise.all(
      inputs.map(async (file, i) => {
        const source = file ?? (await longFile(!i));
        return openAudioStream(source, { signal: ctrl.signal });
      }),
    )
      .then(([a, b]) => {
        if (!ctrl.signal.aborted) set([a, b]);
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) {
          ctrl.abort();
          fail(String(e));
        }
      });
    return () => ctrl.abort();
  }, [inputs]);
  return (
    <>
      <div className="controls">
        {inputs.map((file, i) => (
          <label key={i}>
            <Button
              data-ma-playback-space=""
              onClick={(e) => (e.currentTarget.nextElementSibling as HTMLInputElement).click()}
            >
              <FolderOpen size={16} />
              {i ? "B" : "A"} · {file?.name ?? "打开音频"}
            </Button>
            <input
              hidden
              type="file"
              accept=".wav,.flac,.mp3"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) pick(i ? [inputs[0], file] : [file, inputs[1]]);
                e.target.value = "";
              }}
            />
          </label>
        ))}
        <IconButton label="恢复示例" onClick={() => pick([undefined, undefined])}>
          <RotateCcw />
        </IconButton>
        <Choice name="预加载" value={ahead} values={[5, 10, 30, 60]} change={preload} unit="s" />
      </div>
      {error ? (
        <span role="alert">
          {error}
          <Button onClick={() => pick([...inputs])}>重试</Button>
        </span>
      ) : files ? (
        <Display
          simulated={!inputs.some(Boolean)}
          options={{
            mode: "file",
            tracks: [
              { id: "A", source: files[0] },
              { id: "B", source: files[1] },
            ],
            preloadSeconds: ahead,
          }}
        />
      ) : (
        <AudioLoading label="读取原音与参考音频" />
      )}
    </>
  );
}
