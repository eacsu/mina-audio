import { Annotations, ErrorReview } from "./annotations";
import { LiveComparison, LongComparison } from "./comparisons";
import { MicrophoneLab } from "./microphone";
import { SourceBar, useAudioDrop, type Input } from "./source-bar";
import { useEffect, useState, useMemo, type ComponentType } from "react";
import { Checkbox, Select, Slider } from "@eacsu/mina-ui";
import {
  MiniWaveform,
  LevelMeter,
  measure,
  Waveform,
  AudioScope,
  Spectrogram,
  spectrumPalettes,
  type Scale,
  type Interval,
  type AudioView,
} from "@eacsu/mina-audio";
import {
  ParameterNumber,
  SelectionControls,
  AudioWorkbench,
  analyze,
  analyzeFile,
  AudioLoading,
  type FileProgress,
} from "@eacsu/mina-audio/workbench";
import { AudioPreview, AudioPlayer, PlaybackControls, useAudioPlayer } from "@eacsu/mina-audio/playback";
import { Live, Compare, Performance } from "./scenarios";
import { song as demo, songFile as file, songDuration, rate, songView } from "./signals";
function Lab() {
  const [legend, toggleLegend] = useState(false);
  const [scale, setScale] = useState<Scale>("speech");
  const [size, setSize] = useState("2048"),
    [floor, setFloor] = useState(-88),
    [color, setColor] = useState("苍渊·白垣");
  const [view, setView] = useState<Interval>(),
    [selection, select] = useState<Interval>();
  const player = useAudioPlayer(file, songDuration);
  const source = useMemo(() => analyze(demo, { sampleRate: rate, fftSize: Number(size) }), [size]);
  return (
    <div className="stack">
      <div className="controls" style={{ margin: 0 }}>
        <span>斯卡布罗集市 · D 多利亚</span>
        <label>
          FFT{" "}
          <Select
            className="ma-line"
            label="分析窗"
            value={size}
            options={["256", "512", "1024", "2048", "4096", "8192", "16384"].map((value) => ({
              value,
              label: value,
            }))}
            onValueChange={setSize}
          />
        </label>
        <Select
          className="ma-line"
          label="频率刻度"
          value={scale}
          options={[
            { value: "speech", label: "语音对数" },
            { value: "mel", label: "Mel 刻度" },
            { value: "linear", label: "线性刻度" },
            { value: "log", label: "对数刻度" },
          ]}
          onValueChange={(s) => setScale(s as Scale)}
        />
        <Select
          className="ma-line"
          label="色带"
          options={Object.keys(spectrumPalettes).map((value) => ({ value, label: value }))}
          value={color}
          onValueChange={setColor}
        />
      </div>
      <Spectrogram
        source={source}
        selection={selection}
        onSelect={select}
        viewport={view}
        onViewportChange={setView}
        onResetView={
          view || selection
            ? () => {
                setView(undefined);
                select(undefined);
              }
            : undefined
        }
        maxHz={1200}
        showLegend={legend}
        minDB={floor}
        palette={spectrumPalettes[color]}
        scale={scale}
        playhead={player.time}
        onSeek={player.seek}
      />
      <div className="controls" style={{ margin: 0 }}>
        <label>
          显示下限
          <Slider
            value={floor}
            min={-120}
            max={-30}
            onChange={(e) => setFloor(e.currentTarget.valueAsNumber)}
          />
        </label>
        <ParameterNumber label="显示下限" value={floor} min={-120} max={-30} onCommit={setFloor} /> dBFS
        <label>
          <Checkbox checked={legend} onChange={(e) => toggleLegend(e.currentTarget.checked)} /> 显示色标
        </label>
        <span>{(rate / Number(size)).toFixed(2)} Hz / 频点</span>
        {selection && (
          <SelectionControls player={player} range={selection} onClear={() => select(undefined)} />
        )}
      </div>
      {player.media}
      <PlaybackControls selection={selection} player={player} />
    </div>
  );
}
function FileBench() {
  const player = useAudioPlayer(file, songDuration);
  return (
    <div className="file-bench">
      {player.media}
      <AudioWorkbench transport source={songView()} player={player} maxHz={1200} />
    </div>
  );
}
const stages = { read: "正在读取文件", decode: "正在解码音频", analyze: "正在分析音频" };
function LocalFile() {
  const [progress, report] = useState<FileProgress>({ stage: "read" });
  const [input, pick] = useState<Input>("scarborough");
  const blob = input === "scarborough" ? file : input;
  const { over, drop } = useAudioDrop(pick);
  const controls = <SourceBar input={input} pick={pick} over={over} offline />;
  const [result, update] = useState<AudioView>();
  const [error, fail] = useState("");
  const player = useAudioPlayer(blob, result?.end);
  useEffect(() => {
    const controller = new AbortController();
    fail("");
    update(undefined);
    if (blob === file) update(songView());
    else
      void analyzeFile(blob, {}, controller.signal, report)
        .then((value) => {
          if (!controller.signal.aborted) update(value);
        })
        .catch((e) => {
          if (!controller.signal.aborted) fail(e.message);
        });
    return () => controller.abort();
  }, [blob]);
  return (
    <div className="stack file-bench" {...drop}>
      {controls}
      {result ? (
        <AudioWorkbench transport source={result} player={player} maxHz={blob === file ? 1200 : undefined} />
      ) : error ? (
        <p role="alert">{error}</p>
      ) : (
        <AudioLoading label={stages[progress.stage]} fraction={progress.fraction} />
      )}
      {player.media}
    </div>
  );
}
function snippet(id: string, component: string, entry: string, props: string) {
  if (id === "annotations" || id === "vad-eval") {
    const imports = `import { AudioScope, type Source } from "@eacsu/mina-audio"
import { useAudioPlayer } from "@eacsu/mina-audio/playback"
import "@eacsu/mina-audio/styles.css"
`;
    if (id === "vad-eval") return imports + `import { maskRegions, type Mask } from "@eacsu/mina-charts/evaluation"

// 输入为同一时间轴上的 10 ms 帧
export function Example({file, view, refMask, prediction}: {
  file: File; view: Source; refMask: Mask; prediction: Mask
}) {
  const player = useAudioPlayer(file, view.end)
  const regions = maskRegions(refMask, prediction, 10)
    .filter(r => r.start < view.end * 1000 && (r.label === "miss" || r.label === "false_alarm"))
    .map(r => ({
      start: r.start / 1000, end: Math.min(view.end, r.end / 1000),
      color: r.label === "miss" ? "#dc354540" : "#e7991840"
    }))
  return <>
    {player.media}
    <AudioScope source={view} regions={regions} playhead={player.time} />
    {regions.map(r => <button key={r.start} onClick={() => player.playRange(r)}>
      回听 {r.start}–{r.end} s
    </button>)}
  </>
}`;
    return imports + `import { TimedTranscript, type TimedPhrase } from "@eacsu/mina-charts/time"
import "@eacsu/mina-charts/styles.css"

// 标注以毫秒为单位，播放器使用秒
export function Example({file, view, items}: {
  file: File; view: Source; items: TimedPhrase[]
}) {
  const player = useAudioPlayer(file, view.end)
  return <>
    {player.media}
    <AudioScope source={view} playhead={player.time} onSeek={player.seek} />
    <TimedTranscript items={items} tools={false}
      link={{playhead: player.time * 1000}}
      onSeek={(ms, item) => {
        if (item.end != null && item.end > ms)
          player.playRange({start: ms / 1000, end: item.end / 1000})
      }} />
  </>
}`;
  }
  if (id === "ab-live" || id === "ab-file") {
    const type = id === "ab-live" ? "AudioSession" : "FileStream";
    return `import { AudioComparison } from "@eacsu/mina-audio/workbench"
import type { ${type} } from "@eacsu/mina-audio/stream"
import "@eacsu/mina-ui/styles.css"
import "@eacsu/mina-audio/styles.css"

export function Compare({a,b}: {a: ${type}, b: ${type}}) {
  return <AudioComparison tracks={[
    { label: "原音", source: a },
    { label: "降噪", source: b },
  ]} ${props} />
}`;
  }
  if (id === "performance")
    return `import { audioFormat, BlockAnalyzer } from "@eacsu/mina-audio/core"
import { createTransform } from "@eacsu/mina-audio/wasm"

export async function measure(pcm: Float32Array, sampleRate: number) {
  const format = audioFormat({sampleRate})
  const fft = await createTransform(format, "auto")
  const analyzer = new BlockAnalyzer(format, fft)
  const start = performance.now()
  const block = analyzer.process(pcm, 0)
  return {block, backend: fft.backend, ms: performance.now() - start}
}`;
  const media = ["player", "preview"].includes(id);
  const live = ["live", "summary", "monitor"].includes(id);
  const monitor = id === "monitor";
  const summary = id === "summary";
  const code = [
    "import { " + component + ' } from "@eacsu/mina-audio' + entry + '"',
    ...(media ? ['import { ThemeProvider } from "@eacsu/mina-ui"'] : []),
    ...(entry ? ['import "@eacsu/mina-ui/styles.css"'] : []),
    'import "@eacsu/mina-audio/styles.css"',
  ];
  if (live) {
    code.push(
      'import { useEffect, useMemo, useState } from "react"',
      'import { AudioHistory, audioFormat, BlockAnalyzer } from "@eacsu/mina-audio/core"',
      "",
      "// 输入为已解码的 48 kHz 单声道乐曲，每路可传不同的移调版本",
      "const format = audioFormat({sampleRate: 48000})",
      "export default function Example({clips}: {clips: Float32Array[]}) {",
      "  const tracks = useMemo(() => Array.from({length: " + (monitor ? 8 : 1) + "}, (_, i) => ({",
      '    label: "CH " + (i + 1), source: new AudioHistory(format)',
      "  })), [])",
      "  const [focus, setFocus] = useState(0)",
      "  useEffect(() => {",
      "    tracks.forEach(t => t.source.clear())",
      ...(summary ? ["    const analyzer = new BlockAnalyzer(format)"] : []),
      "    const timer = setInterval(() => tracks.forEach(({source}, i) => {",
      "      const start = source.end",
      "      const clip = clips[i] ?? clips[0]",
      "      if (!clip?.length) return",
      "      const offset = Math.round(start * format.sampleRate)",
      "      const samples = Float32Array.from({length: 960}, (_, j) => clip[(offset+j)%clip.length])",
      summary
        ? "      source.appendBlock(analyzer.process(samples, start))"
        : "      source.append({start, sampleRate: format.sampleRate, samples})",
      "    }), 20)",
      "    return () => clearInterval(timer)",
      "  }, [tracks, clips])",
      monitor
        ? "  return <AudioMonitor tracks={tracks} focus={focus} onFocusChange={setFocus} />"
        : "  return <AudioWorkbench source={tracks[0].source} seconds={10} />",
      "}",
    );
    return code.join("\n");
  }
  const usesView = props.includes("view");
  if (usesView)
    code.push('import { analyze } from "@eacsu/mina-audio/core"', 'import { useMemo } from "react"');
  const params = media
    ? "{file}: {file: File}"
    : usesView
      ? "{pcm, sampleRate}: {pcm: Float32Array; sampleRate: number}"
      : "";
  code.push(
    "",
    "export default function Example(" + params + ") {",
    ...(usesView ? ["  const view = useMemo(() => analyze(pcm, {sampleRate}), [pcm, sampleRate])"] : []),
    ...(id === "compare"
      ? ["  const quiet = useMemo(() => analyze(pcm.map(x => x * 0.5), {sampleRate}), [pcm, sampleRate])"]
      : []),
    ...(media
      ? ["  return <ThemeProvider><" + component + " " + props + " /></ThemeProvider>"]
      : ["  return <" + component + " " + props + " />"]),
    "}",
  );
  return code.join("\n");
}
function page(
  id: string,
  group: string,
  title: string,
  description: string,
  Demo: ComponentType,
  component: string,
  props: string,
  entry = "",
) {
  return {
    id,
    group,
    title,
    description,
    Demo,
    code: snippet(id, component, entry, props),
  };
}
export const entries = [
  page(
    "spectrogram",
    "信号分析",
    "语谱图",
    "移动指针查看时间、频率与幅度，单击定位播放，拖动框选时间段。",
    Lab,
    "Spectrogram",
    'source={view} scale="speech" minDB={-88}',
  ),
  page(
    "wave",
    "信号分析",
    "音频波形",
    "查看采样峰值包络和标注区间。",
    () => <Waveform source={songView()} regions={[{ start: 1.2, end: 2.4, label: "乐句" }]} />,
    "Waveform",
    "source={view} regions={[{start:1,end:2}]}",
  ),
  page(
    "scope",
    "信号分析",
    "同步时间轴",
    "波形与语谱图共享游标和选区。",
    () => <AudioScope maxHz={1200} source={songView()} selection={{ start: 1.3, end: 1.9 }} />,
    "AudioScope",
    "source={view} selection={{ start: 1.3, end: 1.9 }}",
  ),
  page(
    "meter",
    "信号分析",
    "音频电平",
    "对照同一段音频的峰值和均方根电平。",
    () => <LevelMeter {...measure(demo)} />,
    "LevelMeter",
    "peakDB={-6} rmsDB={-22}",
  ),
  page(
    "mini",
    "信号分析",
    "紧凑波形",
    "根据归一化峰值序列生成列表预览。",
    () => (
      <MiniWaveform
        levels={Array.from(
          { length: 90 },
          (_, i) =>
            10 ** (measure(demo.subarray((i * demo.length) / 90, ((i + 1) * demo.length) / 90)).peakDB / 20),
        )}
      />
    ),
    "MiniWaveform",
    "levels={[0.2, 0.4, 0.8, 0.5]}",
  ),
  page(
    "player",
    "音频播放",
    "文件播放",
    "用右侧的音频分析按钮展开波形与语谱图，播放位置和音量保持同步。",
    () => <AudioPlayer src={file} durationHint={songDuration} />,
    "AudioPlayer",
    "src={file}",
    "/playback",
  ),
  page(
    "preview",
    "音频播放",
    "紧凑试听",
    "适合文件列表和采集记录，可通过 analysis 开启分析入口。",
    () => <AudioPreview src={file} durationHint={songDuration} />,
    "AudioPreview",
    "src={file}",
    "/playback",
  ),
  page(
    "files",
    "工作台",
    "音频分析工作台",
    "观察波形与语谱图，拖选片段，按空格试听。",
    FileBench,
    "AudioWorkbench",
    "source={view}",
    "/workbench",
  ),
  page(
    "import",
    "工作台",
    "本地文件分析",
    "选择或拖入短音频进行完整解码。长录音请使用音频实验室。",
    LocalFile,
    "AudioWorkbench",
    "source={view}",
    "/workbench",
  ),
  page(
    "live",
    "工作台",
    "实时监听",
    "使用麦克风观察实时波形和语谱图，停止后可回听最近 120 秒。",
    MicrophoneLab,
    "AudioWorkbench",
    "source={history} seconds={10}",
    "/workbench",
  ),
  page(
    "summary",
    "工作台",
    "预计算频谱",
    "模拟上游单独计算的频谱和峰值摘要，绘图区仅接收分析结果。",
    () => <Live summary />,
    "AudioWorkbench",
    "source={history} seconds={10}",
    "/workbench",
  ),
  page(
    "ab-live",
    "工作台",
    "实时降噪 A/B",
    "向原音添加模拟噪声，对照延迟返回的干净参考。点击轨道标题切换试听，拖动进度条回听最近 120 秒。麦克风仅在本地使用，建议佩戴耳机。",
    LiveComparison,
    "AudioComparison",
    "delaySeconds={2}",
    "/workbench",
  ),
  page(
    "ab-file",
    "工作台",
    "长文件 A/B",
    "对比 30 分钟以上的示例录音，或分别选择两份本地文件。拖动总览定位，滚轮联动缩放。",
    LongComparison,
    "AudioComparison",
    "preloadSeconds={10}",
    "/workbench",
  ),
  page(
    "compare",
    "工作台",
    "双轨对照",
    "对照《斯卡布罗集市》的原始音量与降低 6 dB 的版本。切换 A/B 保留播放位置。",
    Compare,
    "AudioComparison",
    'tracks={[{label:"A",source:view},{label:"B",source:quiet}]}',
    "/workbench",
  ),
  page(
    "monitor",
    "工作台",
    "八路监看",
    "八路《斯卡布罗集市》同步起播。st 表示移调半音数，× 表示速度倍率。点击声道可切换监听，每路保留 120 秒。",
    () => <Live count={8} />,
    "AudioMonitor",
    "",
    "/workbench",
  ),
  page(
    "annotations",
    "标注与回听",
    "时间标注联动",
    "点击乐句回听对应的旋律，播放时同步高亮音符标注。",
    Annotations,
    "AudioScope",
    "",
  ),
  page(
    "vad-eval",
    "标注与回听",
    "误差区间回听",
    "根据乐谱的发声与休止区间模拟 VAD 漏检和虚警，逐处回听误差前后的声音。",
    ErrorReview,
    "AudioScope",
    "",
  ),
  page(
    "performance",
    "性能",
    "性能测试",
    "《斯卡布罗集市》前 5 秒，24 kHz、FFT 1024、帧移 20 ms。预热 2 次，取随后 11 次 FFT 与量化耗时的中位数。",
    Performance,
    "createTransform",
    "",
    "/wasm",
  ),
];
