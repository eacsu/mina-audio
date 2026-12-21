import { useState } from "react";
import { AudioOverview, AudioScope, type Interval } from "@eacsu/mina-audio";
import {
  PlaybackControls,
  useAudioPlayer,
  usePlaybackShortcut,
  VolumeControl,
} from "@eacsu/mina-audio/playback";
import { maskRegions, vadMask } from "@eacsu/mina-charts/evaluation";
import { TimedTranscript } from "@eacsu/mina-charts/time";
import { Button, Drawer, IconButton, Input, Select } from "@eacsu/mina-ui";
import { ChevronLeft, ChevronRight, Crosshair, Pause, Play, Repeat, SlidersHorizontal } from "lucide-react";
import { phrases, songDuration, songFile, songTitle, songView } from "./signals";
import "@eacsu/mina-charts/styles.css";
import "./annotations.css";

function milliseconds({ start, end }: Interval) {
  return { start: start * 1000, end: end * 1000 };
}

const annotations = phrases.map((phrase, i) => {
  const words = phrase.notes.map((note, j) => ({
    ...milliseconds(note),
    text: (j ? "  " : "") + note.text,
  }));
  return {
    ...milliseconds(phrase),
    id: String(i + 1),
    source: "乐句 " + (i + 1),
    text: words.map((w) => w.text).join(""),
    words,
  };
});

export function Annotations() {
  const player = useAudioPlayer(songFile, songDuration);
  const [selection, select] = useState<Interval>();
  return (
    <div className="stack">
      {player.media}
      <strong>{songTitle}</strong>
      <AudioScope
        source={songView()}
        spectrum={false}
        playhead={player.time}
        selection={selection}
        onSelect={select}
        onSeek={player.seek}
      />
      <PlaybackControls player={player} selection={selection} />
      <TimedTranscript
        items={annotations}
        tools={false}
        duration={songDuration * 1000}
        link={{ playhead: player.time * 1000, selection: selection && milliseconds(selection) }}
        onSeek={(ms, phrase) => {
          if (phrase.end == null || phrase.end <= ms) return;
          const range = { start: ms / 1000, end: phrase.end / 1000 };
          select(range);
          player.playRange(range);
        }}
      />
    </div>
  );
}

const extent = { start: 0, end: songDuration };
const frameMs = 10;
const reference = phrases.map(milliseconds);
const activity = vadMask(reference, songDuration * 1000, frameMs);
// Simulate a clipped tail, an overrun, a one-frame miss and a late onset.
const gap = Math.round((reference[2].start + reference[2].end) / 2 / frameMs) * frameMs;
const prediction = [
  { ...reference[0], end: reference[0].end - 120 },
  { ...reference[1], end: reference[1].end + 220 },
  { ...reference[2], end: gap },
  { ...reference[2], start: gap + frameMs },
  { ...reference[3], start: reference[3].start + 340 },
];

const labels = { miss: "漏检", false_alarm: "虚警" };
const defaults = { kind: "all", minimum: 0, offset: 0 };
type Filters = typeof defaults;

function evaluate(filters: Filters) {
  const { offset, kind, minimum } = filters;
  const shifted = prediction.map(({ start, end }) => ({ start: start + offset, end: end + offset }));
  const mask = vadMask(shifted, songDuration * 1000, frameMs);
  const errors = maskRegions(activity, mask, frameMs).flatMap(({ start, end, label }) => {
    if (label !== "miss" && label !== "false_alarm") return [];
    const stop = Math.min(songDuration * 1000, end);
    if ((kind !== "all" && kind !== label) || stop - start < minimum) return [];
    return [{ start: start / 1000, end: stop / 1000, label, duration: stop - start }];
  });
  return { filters, errors };
}

function Settings({ filters, apply }: { filters: Filters; apply: (value: Filters) => void }) {
  const [kind, choose] = useState(filters.kind);
  return (
    <form
      className="review-settings"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        apply({ kind, minimum: Number(form.get("minimum")), offset: Number(form.get("offset")) });
      }}
    >
      <label>
        误差类型
        <Select
          label="误差类型"
          value={kind}
          onValueChange={choose}
          options={[
            { value: "all", label: "全部错误" },
            { value: "miss", label: "漏检" },
            { value: "false_alarm", label: "虚警" },
          ]}
        />
      </label>
      <label>
        最短时长（ms）
        <Input type="number" name="minimum" min={0} defaultValue={filters.minimum} required />
      </label>
      <label>
        预测偏移（ms）
        <Input type="number" name="offset" defaultValue={filters.offset} required />
      </label>
      <div>
        <Button type="button" variant="ghost" onClick={() => apply(defaults)}>
          重置
        </Button>
        <Button type="submit" variant="primary">
          应用
        </Button>
      </div>
    </form>
  );
}

export function ErrorReview() {
  const player = useAudioPlayer(songFile, songDuration, "metadata");
  const [{ filters, errors }, setResult] = useState(() => evaluate(defaults));
  const [settings, showSettings] = useState(false);
  const [index, setIndex] = useState(0);
  const [loop, setLoop] = useState(false);
  const [spectrum, setSpectrum] = useState(false);
  const [padding, setPadding] = useState(0.25);
  const [manual, setManual] = useState<Interval>();
  const [resume, setResume] = useState<number>();
  const [gain, setGain] = useState(3);
  const current = errors[index];
  const misses = errors.filter((e) => e.label === "miss").length;
  const range = current
    ? {
        start: Math.max(0, current.start - padding),
        end: Math.min(songDuration, current.end + padding),
      }
    : extent;
  const margin = Math.max(0.15, padding * 0.6);
  const focus = { start: Math.max(0, range.start - margin), end: Math.min(songDuration, range.end + margin) };
  const viewport = manual ?? focus;
  const playing = player.state === "playing" || player.state === "loading";
  function locate(next: number, list = errors) {
    player.pause();
    player.seek(list[next]?.start ?? 0);
    setResume(undefined);
    setIndex(next);
    setManual(undefined);
  }
  function toggle() {
    if (playing) {
      setResume(player.time);
      player.pause();
      return;
    }
    if (current && (current.start < viewport.start || current.end > viewport.end)) setManual(undefined);
    player.playRange(range, loop, resume);
    setResume(undefined);
  }
  const root = usePlaybackShortcut(toggle);
  const regions = errors.map((error) => {
    const tone = "var(--review-" + error.label + ")";
    const fill = "color-mix(in srgb, " + tone + " 22%, transparent)";
    const color =
      error === current
        ? `linear-gradient(to right, ${tone} 2px, ${fill} 2px calc(100% - 2px), ${tone} calc(100% - 2px))`
        : fill;
    return { start: error.start, end: error.end, color };
  });
  if (current) regions.unshift({ ...range, color: "var(--review-context)" });
  return (
    <div className="error-review" ref={root}>
      {player.media}
      <div className="review-heading">
        <strong>
          {songTitle} <small>{songDuration.toFixed(2)} s</small>
        </strong>
        <div className="review-counts">
          {filters.offset !== 0 && <span>偏移 {filters.offset} ms</span>}
          {filters.minimum > 0 && <span>≥ {filters.minimum} ms</span>}
          <span data-kind="miss">漏检 {misses}</span>
          <span data-kind="false_alarm">虚警 {errors.length - misses}</span>
        </div>
        <IconButton
          label="筛选与偏移"
          selected={filters.kind !== "all" || filters.minimum > 0 || filters.offset !== 0}
          onClick={() => showSettings(true)}
        >
          <SlidersHorizontal aria-hidden="true" />
        </IconButton>
      </div>
      <div className="review-overview">
        <AudioOverview
          source={songView()}
          viewport={viewport}
          extent={extent}
          playhead={player.time}
          onViewportChange={setManual}
          onResetView={() => setManual(extent)}
        />
        {errors.map((error, i) => (
          <button
            key={error.start}
            data-kind={error.label}
            aria-current={i === index}
            aria-label={labels[error.label] + " " + error.start.toFixed(3) + " 秒"}
            style={{ left: ((error.start + error.end) / 2 / songDuration) * 100 + "%" }}
            onClick={() => locate(i)}
          />
        ))}
      </div>
      <div className="review-info">
        <div role="status">
          {current ? (
            <>
              <strong data-kind={current.label}>
                {labels[current.label]} · {Math.round(current.duration)} ms
              </strong>
              <span>
                {current.start.toFixed(3)} – {current.end.toFixed(3)} s
              </span>
            </>
          ) : (
            <strong>没有符合条件的误差</strong>
          )}
        </div>
        <Button variant="ghost" selected={spectrum} onClick={() => setSpectrum(!spectrum)}>
          {spectrum ? "波形" : "语谱图"}
        </Button>
        <IconButton label="聚焦当前误差" disabled={!current} onClick={() => setManual(undefined)}>
          <Crosshair aria-hidden="true" />
        </IconButton>
      </div>
      <AudioScope
        source={songView()}
        maxHz={1200}
        wave={!spectrum}
        spectrum={spectrum}
        amplitudeScale={gain}
        onAmplitudeScaleChange={setGain}
        viewport={viewport}
        onViewportChange={setManual}
        onResetView={() => setManual(extent)}
        regions={regions}
        playhead={player.time}
        onSeek={(time) => {
          const hit = errors.findIndex((e) => time >= e.start && time < e.end);
          if (hit >= 0 && hit !== index) return locate(hit);
          player.pause();
          player.seek(time);
          setResume(time >= range.start && time < range.end ? time : undefined);
        }}
      />
      <div className="review-transport">
        <div className="review-navigation">
          <IconButton
            label="上一处"
            disabled={errors.length < 2}
            onClick={() => locate((index + errors.length - 1) % errors.length)}
          >
            <ChevronLeft />
          </IconButton>
          <span>
            {current ? index + 1 : 0} / {errors.length}
          </span>
          <IconButton
            label="下一处"
            disabled={errors.length < 2}
            onClick={() => locate((index + 1) % errors.length)}
          >
            <ChevronRight />
          </IconButton>
        </div>
        <Button variant="primary" onClick={toggle}>
          {playing ? <Pause size={16} /> : <Play size={16} />}
          {playing ? "暂停" : resume != null ? "继续" : current ? "回听选区" : "播放全曲"}
        </Button>
        <IconButton
          label="循环"
          selected={loop}
          aria-pressed={loop}
          onClick={() => {
            player.setLoop(!loop);
            setLoop(!loop);
          }}
        >
          <Repeat />
        </IconButton>
        <label>
          前后留白（秒）
          <Input
            variant="underline"
            className="ma-number"
            type="number"
            step="0.1"
            min={0}
            max={10}
            disabled={!current}
            value={padding}
            onChange={(event) => {
              setPadding(Math.max(0, Math.min(10, Number(event.currentTarget.value))));
              locate(index);
            }}
          />
        </label>
        <VolumeControl value={player.volume} onChange={player.setVolume} />
      </div>
      {player.state === "error" && <p role="alert">播放失败，请重新回听。</p>}
      <Drawer title="筛选与偏移" open={settings} onOpenChange={showSettings}>
        {settings && (
          <Settings
            filters={filters}
            apply={(next) => {
              const result = evaluate(next);
              locate(0, result.errors);
              setResult(result);
              showSettings(false);
            }}
          />
        )}
      </Drawer>
    </div>
  );
}
