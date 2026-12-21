import { lazy, useEffect, useState, useRef, useMemo } from "react";
import { Headphones, Square } from "lucide-react";
import { Button, IconButton } from "@eacsu/mina-ui";
import { BlockAnalyzer, audioFormat, analyze, type Interval, type ScopeProps } from "@eacsu/mina-audio";
import {
  type SessionAnalysis,
  AudioComparison,
  AudioMonitor,
  AudioWorkbench,
} from "@eacsu/mina-audio/workbench";
import {
  LiveAudioPlayer,
  PlaybackControls,
  VolumeControl,
  useAudioPlayer,
  useWindowPlayer,
} from "@eacsu/mina-audio/playback";
import { createAudioSession, type AudioSession } from "@eacsu/mina-audio/stream";
import workletURL from "@eacsu/mina-audio/pcm-worklet.js?url";
import { createMelody, phrases, rate, song, songDuration, songFile, songView, wav } from "./signals";

const sampleRate = 48000;
const channels = [
  [0, 1],
  [-5, 0.8],
  [4, 1.2],
  [-12, 1.1],
  [7, 0.9],
  [-7, 1.3],
  [12, 0.75],
  [2, 1.5],
].map(([semitones, speed], index) => ({
  label: "CH 0" + (index + 1) + " · " + (semitones > 0 ? "+" : "") + semitones + " st · " + speed + "×",
  melody: createMelody(sampleRate, semitones, speed),
}));
function musicPacket(index: number, offset: number, count: number) {
  const pcm = new Int16Array(count);
  channels[index].melody.render(offset, pcm);
  return pcm;
}
type LiveAnalysis = { settings: SessionAnalysis["settings"]; display: Partial<ScopeProps> };
export function Live({
  summary = false,
  count = 1,
  analysis,
}: {
  summary?: boolean;
  count?: number;
  analysis?: LiveAnalysis;
}) {
  const [streams, set] = useState<AudioSession[]>([]);
  const [error, fail] = useState("");
  const [focus, pick] = useState(0);
  const current = useRef(0),
    gap = useRef(false);
  const [speaker] = useState(() => new LiveAudioPlayer({ workletURL }));
  useEffect(() => {
    const active: AudioSession[] = [];
    let closed = false;
    let timer: ReturnType<typeof setInterval>;
    const report = (error: Error) => {
      if (!closed) fail(error.message);
    };
    async function start() {
      const format = audioFormat({ sampleRate });
      const preroll = sampleRate * (count > 1 ? 10 : 3);
      const analyzer = summary ? new BlockAnalyzer(format) : null;
      const ready = await Promise.all(
        Array.from({ length: count }, async (_, index) => {
          const session = await createAudioSession({
            ...format,
            mode: summary ? "summary" : "live",
            replay: "int16",
          });
          if (closed) {
            session.dispose();
            return session;
          }
          active.push(session);
          const input = musicPacket(index, 0, preroll);
          if (analyzer)
            session.appendSummary(
              analyzer.process(
                Float32Array.from(input, (x) => x / 32768),
                0,
              ),
            );
          else await session.append(input);
          return session;
        }),
      );
      if (closed) return;
      set(ready);
      let offset = preroll;
      timer = setInterval(() => {
        if (gap.current) {
          offset += sampleRate;
          gap.current = false;
        }
        ready.forEach((session, i) => {
          const input = musicPacket(i, offset, 960);
          const start = offset / sampleRate;
          if (analyzer)
            session.appendSummary(
              analyzer.process(
                Float32Array.from(input, (x) => x / 32768),
                start,
              ),
            );
          else {
            void session.append(input, start).catch(report);
            if (i === current.current && speaker.state === "running")
              speaker.push({ sampleRate, start, samples: Float32Array.from(input, (x) => x / 32768) });
          }
        });
        offset += 960;
      }, 20);
    }
    void start().catch(report);
    return () => {
      closed = true;
      clearInterval(timer);
      speaker.stop();
      active.forEach((s) => s.dispose());
    };
  }, [summary, count, speaker]);
  const interrupt = <Button onClick={() => (gap.current = true)}>模拟断流</Button>;
  if (error) return <p role="alert">{error}</p>;
  if (!streams.length) return <p role="status">正在连接音频…</p>;
  if (summary)
    return <AudioWorkbench source={streams[0].history} maxHz={1200} seconds={10} controls={interrupt} />;
  return (
    <Monitor
      streams={streams}
      speaker={speaker}
      focus={focus}
      interrupt={interrupt}
      analysis={analysis}
      onFocusChange={(index) => {
        speaker.flush();
        current.current = index;
        pick(index);
      }}
    />
  );
}

function Monitor({
  streams,
  speaker,
  focus,
  onFocusChange,
  interrupt,
  analysis,
}: {
  analysis?: LiveAnalysis;
  streams: AudioSession[];
  speaker: LiveAudioPlayer;
  focus: number;
  onFocusChange: (index: number) => void;
  interrupt: React.ReactNode;
}) {
  const [sound, set] = useState(() => speaker.state === "running"),
    [volume, level] = useState(0.6);
  const [error, fail] = useState("");
  const [span, width] = useState(10);
  const player = useWindowPlayer(streams[focus]);
  const [stats, refresh] = useState("");
  useEffect(() => {
    function sample() {
      const dropped = streams.reduce((sum, s) => sum + s.droppedSamples, 0);
      const delay = Math.max(...streams.map((s) => s.queuedSeconds));
      const bytes = streams.reduce((sum, s) => sum + s.bytes, 0);
      refresh(
        "缓存 " +
          (bytes / 2 ** 20).toFixed(1) +
          " MiB · 排队 " +
          (delay * 1000).toFixed(0) +
          " ms · 丢样 " +
          dropped,
      );
    }
    sample();
    const id = setInterval(sample, 500);
    return () => clearInterval(id);
  }, [streams]);
  useEffect(() => speaker.setVolume(volume), [speaker, volume]);
  useEffect(() => player.setVolume(volume), [player.setVolume, volume]);
  function replay(range: Interval) {
    speaker.stop();
    set(false);
    player.playRange(range);
  }
  async function toggleSound() {
    try {
      fail("");
      player.pause();
      if (sound) speaker.stop();
      else await speaker.start();
      set(!sound);
    } catch (e) {
      fail(String(e));
    }
  }
  const props = {
    player: {
      ...player,
      playRange: replay,
      toggle: player.state === "playing" || player.state === "loading" ? player.pause : toggleSound,
    },
    seconds: span,
    maxHz: streams.length > 1 ? 1600 : 1200,
    controls: (
      <>
        <div role="group" aria-label="监听控制" className="ma-actions">
          <IconButton
            label={sound ? "停止试听" : "开始试听"}
            aria-pressed={sound}
            variant="primary"
            onClick={toggleSound}
          >
            {sound ? <Square fill="currentColor" aria-hidden="true" /> : <Headphones aria-hidden="true" />}
          </IconButton>
          <VolumeControl value={volume} onChange={level} />
          {(player.state === "playing" || player.state === "loading") && (
            <IconButton label="停止回听" onClick={player.pause}>
              <Square fill="currentColor" aria-hidden="true" />
            </IconButton>
          )}
        </div>
        <Button onClick={() => width(span === 10 ? 120 : 10)}>
          {span === 10 ? "查看 120 秒" : "查看 10 秒"}
        </Button>
        {interrupt}
      </>
    ),
  };
  return (
    <>
      {streams.length > 1 ? (
        <AudioMonitor
          tracks={streams.map((s, i) => ({ label: channels[i].label, source: s.history }))}
          focus={focus}
          onFocusChange={onFocusChange}
          {...props}
        />
      ) : (
        <AudioWorkbench
          source={streams[0].history}
          {...props}
          {...analysis?.display}
          analysis={analysis && { session: streams[0], settings: analysis.settings }}
        />
      )}
      <p role="status">
        {error ||
          player.error ||
          (sound ? speaker.engine + " · " : "") +
            channels[focus].label +
            " · " +
            streams[focus].backend +
            " · " +
            stats}
      </p>
    </>
  );
}

export function Compare() {
  const [active, set] = useState(0);
  const tracks = useMemo(() => {
    const quiet = song.map((x) => x * 0.5);
    return [
      { label: "A · 原始音量", source: songView(), src: songFile },
      { label: "B · −6 dB", source: analyze(quiet, { sampleRate: rate }), src: wav(quiet) },
    ];
  }, []);
  const a = useAudioPlayer(tracks[0].src, songDuration),
    b = useAudioPlayer(tracks[1].src, songDuration);
  const player = active ? b : a;
  function change(i: number) {
    if (active === i) return;
    const next = i ? b : a;
    player.ref.current?.pause();
    next.seek(player.time);
    if (player.state === "playing" || player.state === "loading") next.toggle();
    set(i);
  }
  return (
    <div className="stack">
      <div className="row">
        {tracks.map((t, i) => (
          <Button
            key={i}
            aria-pressed={active === i}
            variant={active === i ? "primary" : "secondary"}
            onClick={() => change(i)}
          >
            {t.label}
          </Button>
        ))}
      </div>
      {a.media}
      {b.media}
      <PlaybackControls shortcuts={false} player={player} />
      <AudioComparison
        tracks={[tracks[0], tracks[1]]}
        player={player}
        maxHz={1200}
        regions={[{ start: phrases[0].start, end: phrases[0].end, label: "第一乐句" }]}
      />
    </div>
  );
}
export const Performance = lazy(() => import("./performance"));
