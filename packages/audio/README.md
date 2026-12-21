# @eacsu/mina-audio

面向语音应用的波形、语谱图、电平和回听组件。提供 ESM 和 TypeScript 声明。宿主使用 React 19 和 React DOM 19。工作台和播放控件另需 `@eacsu/mina-ui@0.5.0-alpha.0`，用 Mina UI 的 `ThemeProvider` 包住界面。

```bash
pnpm add @eacsu/mina-audio@0.3.0-alpha.0 @eacsu/mina-ui@0.5.0-alpha.0
```

| 入口 | 用途 |
| --- | --- |
| `/core` | `audioFormat`、`BlockAnalyzer`、`AudioHistory`、`analyze`、`analyzeAsync`、`createSpectrum`、`measure`、频率换算。无 React 或 DOM 导入 |
| `/stream` | `createAudioSession`、`estimateSessionBytes`、`decodeAudioStream`、`openAudioStream`、`MicrophoneCapture` |
| `/wasm` | `createTransform`。可从 `/spectrum.wasm` 取编译产物 |
| 主入口 | 核心接口、`AudioScope`、`AudioOverview`、`useTimeWindow`、`Spectrogram`、`Waveform`、`LevelMeter`、`MiniWaveform`、`AudioTimeline`、`AudioRegion`、`SpectrumRamp`、`spectrumPalettes` |
| `/playback` | `useComparisonPlayer`、`useWindowPlayer`、`useAudioPlayer`、`usePlaybackShortcut`、`AudioPreview`、`AudioPlayer`、`PlaybackControls`、`LiveAudioPlayer` |
| `/workbench` | `AudioWorkbench`、`AudioAnalysisDialog`、`AudioComparison`、`AudioMonitor`、`useAudioLevels`、`analyzeFile` |
| `/styles.css` | 可覆盖 `--ma-wave`、`--ma-bg`、`--ma-label`、`--ma-border`、`--ma-wave-height`、`--ma-spectrum-height` |

## 实时降噪 A/B

在 HTTPS 或 localhost 下启动采集。以下示例由宿主提供 `send` 函数，把每 100 ms 的单声道 PCM16 和起始样本位置发给算法。收到处理结果后，宿主调用 `receive`，传入处理结果对应的原始样本位置。

```ts
import { createAudioSession, MicrophoneCapture } from "@eacsu/mina-audio/stream"

export async function prepare(send: (startSample: number, pcm: Int16Array) => void) {
  const config = { sampleRate: 16000, seconds: 120, replay: "int16" } as const
  const original = await createAudioSession(config)
  const enhanced = await createAudioSession(config)
  const mic = new MicrophoneCapture({
    outputSampleRate: config.sampleRate, channels: 1, format: "pcm16", packetSamples: 1600,
    onPacket({ samples, startSample, sampleRate }) {
      if (!(samples instanceof Int16Array) || !samples.length) return
      void original.appendPCM({ samples, startSample, sampleRate }).catch(console.error)
      send(startSample, samples)
    },
    onError: console.error,
  })
  return {
    mic, original, enhanced,
    receive(startSample: number, samples: Int16Array) {
      return enhanced.appendPCM({ sampleRate: config.sampleRate, startSample, samples })
    },
    dispose() { mic.dispose(); original.dispose(); enhanced.dispose() },
  }
}
```

从用户操作中调用 `await mic.start(deviceId)`。原来的 `onFrame` 和采集会话沿用 AudioContext 的 Float32 数据，指定的输出格式只作用于 `onPacket`。同时保留采集会话和两路对比会话会占用三份缓存。采集入口默认保持原声，无自动外放。

- `await mic.pause()` 暂停输出，设备仍被占用。`await mic.resume()` 后时间戳连续。历史播放器不受影响。
- `await mic.flush()` 输出当前余量，保留累计样本位置。`await mic.stopAndFlush()` 输出最后一个 `final: true` 包并释放硬件。恰好整包时结束标记的样本数组为空。原有 `stop()` 仍立即关闭。
- 宿主负责等待网络发送和算法尾包完成，然后设置 `ended`。开始新录音或切换设备时，重建或重置两路会话，避免旧响应混入新时间轴。卸载时停止业务请求并调用 `dispose()`。
- `startSample` 从 0 开始，使用各自轨道的采样率。重复和重叠部分以后到的数据为准。已完全过期的数据返回 false。迟到数据立即修复 PCM，分析队列空闲时按保留的有效区间重建图像。频繁乱序会增加计算量，建议宿主尽可能按序提交。

```tsx
import type { AudioSession } from "@eacsu/mina-audio/stream"
import { useComparisonPlayer } from "@eacsu/mina-audio/playback"
import { AudioComparison } from "@eacsu/mina-audio/workbench"

export function Compare({ a, b, ended }: { a: AudioSession; b: AudioSession; ended: boolean }) {
  const tracks = [
    { id: "original", label: "原音", source: a },
    { id: "enhanced", label: "降噪", source: b, offsetSamples: 0 },
  ] as const
  const player = useComparisonPlayer({ mode: "live", tracks, delaySeconds: 2, ended })
  return <AudioComparison tracks={tracks} player={player}
    regions={[{ start: 1.2, end: 2.8, label: "语音" }]} />
}
```

第一轨提供实时采集进度。正的 `offsetSamples` 向后移动该轨，负值向前补偿算法引入的样本延迟。播放延迟 `delaySeconds` 默认 2 秒，应小于第一轨的缓存时长。点击播放后等待足够数据。降噪轨缺包处静音并标记，播放头继续前进。已播放的部分不会自动重播。采集暂停时可传 `paused: true`，让播放器在缓冲末尾停下。

拖动进度条进入历史回听，`returnToLive()` 恢复延迟监听。查看 `isLive`、`liveEdge`、`gaps` 和 `expired` 了解现场状态。缓存被覆盖时，过期播放位置移至最早有效位置。停止后可继续回听。切换试听调用 `setActiveTrack(id)`，共享时钟和总音量，增益在 8 ms 内交叉淡化。播放引擎支持多轨，`AudioComparison` 只展示两轨。

## 长文件 A/B

```tsx
import type { FileStream } from "@eacsu/mina-audio/stream"
import { AudioComparison } from "@eacsu/mina-audio/workbench"

export function CompareFiles({ a, b }: { a: FileStream; b: FileStream }) {
  return <AudioComparison preloadSeconds={10} tracks={[
    { label: "原音", source: a },
    { label: "降噪", source: b },
  ]} />
}
```

分别使用 `openAudioStream` 打开文件或 URL，保留回听缓存。建议共用 AbortController，加载失败或离开页面时取消两路。组件释放自己创建的临时窗口，宿主负责关闭传入的原始文件。播放位置共享同一时间轴，短轨结束后静音。加载不足时共同等待。WAV 可按需定位，MP3、FLAC 远距离跳转可能需要顺序解码。双轨总览只绘制已经读取的区域，初始窗口 10 秒。预加载默认 10 秒，`Infinity` 会缓存剩余音频，内存随剩余时长增长。

需要独立控制时使用 `useComparisonPlayer({ mode: "file", tracks, preloadSeconds: 10 })`，为每轨指定唯一 `id`，并将返回值传给组件。调用 `play()`、`pause()`、`seek(seconds)`、`setVolume(0.5)`、`setSelection(range)` 或 `playRange(range)`。从 `files` 查看当前窗口，从 `buffered` 读取公共缓冲范围。

两种模式均可传入 `viewport` 与 `onViewportChange`、`playhead` 与 `onSeek`、`selection` 与 `onSelectionChange`。受控选区传 `null` 表示无选区，省略则使用内部状态。时间单位为秒。共享和单轨 `regions` 可叠加，单击区间定位并选中，按空格试听。VAD 区间由宿主提供。传入 `analysisSettings` 可复用 `useAnalysisParameters().settings` 重算语谱图。传 `transport={false}` 可隐藏底栏。

## 分析队列和兼容性

`append` 保持原有顺序输入约定。新增 `appendPCM` 支持带样本位置的乱序包。两者均在分析前写入 PCM，所以实时积压导致的分析任务丢弃不再损失回听音频。真实缺包仍补零。可用 `pcmStart`、`pcmEnd` 和 `available` 检查回听范围及有效区间。

实时分析默认最多等待约 250 ms。需要逐包分析时，创建会话传 `analysisPolicy: "lossless", maxQueuedSeconds: 5`，生产者逐包 `await session.appendPCM(packet)`，结束时 `await session.drain()`。若并发写入超过时长上限或 256 个等待包，会同步抛错并置 `overflowed`。等待队列排空后重试原包，单包超限须先拆包。查看 `queueLength` 和 `queuedSeconds` 监测积压。无法放慢的设备输入仍需宿主处理过载。无损分析不延长环形缓存保留时间，也不改变语谱的 8 位存储。

## 短片段

```tsx
import { useMemo } from "react"
import { AudioScope, analyze } from "@eacsu/mina-audio"
import "@eacsu/mina-audio/styles.css"

export function Clip({ samples, sampleRate }: { samples: Float32Array, sampleRate: number }) {
  const view = useMemo(() => analyze(samples, {
    sampleRate, fftSize: 1024, hopMs: 20, window: "hann"
  }), [samples, sampleRate])
  return <AudioScope source={view} scale="speech" minDB={-92} maxDB={0} />
}
```

所有时间均为秒，频率为 Hz。采样值 ±1 为满刻度，峰值和 RMS 使用 dBFS。帧移可以用整数采样数 `hop` 或毫秒 `hopMs` 指定，二选一。窗长为 4 到 65536 的二次幂。周期窗支持 `hann`、`hamming`、`blackman`、`rectangular`。预加重 `preEmphasis` 为 0 到 1，默认 0，仅作用于 STFT。默认保留直流和奈奎斯特频点。

`scale` 默认采用语音对数轴 `speech`。以可见频段的 `log1p(Hz)` 坐标为基准，把 100 Hz 以下部分的原有高度乘以 0.1，其余高度分配给 100 Hz 以上部分。例如显示 0–8 kHz 时，低频高度从约 51.35% 降至 5.14%。整个频段位于 100 Hz 同一侧时使用普通对数轴。仍可显式选择 `linear`、`log`、`mel` 或 `hybrid`。其中 `hybrid` 保留原有的全频段底部 10% 线性映射。直接调用 `frequencyPosition`、`frequencyAtPosition` 的默认值仍为线性。

默认色带跟随最近的 `data-theme="abyssus"` 或 `data-theme="vallum"`，缺省时跟随系统。主入口导出 `abyssus`、`vallum`、`ocean` 及近似 Audition 风格的 `audition`，通过 `palette={audition}` 显式启用。自定义色带按能量从低到高传至少两个六位十六进制颜色。图例可用 `<SpectrumRamp palette={audition} />`。`scale`、`minHz`、`maxHz`、`minDB`、`maxDB`、`palette` 和 `pixelRatio` 只影响绘制。

## 总览与观察窗口

工作台接收已有音源。文件选择和拖放由宿主处理。传入同一段音频的分析结果和播放器，设置 `transport` 即可贴合图表显示播放条。已有外部播放器时省略 `transport`，避免重复挂载控件。

```tsx
import type { AudioView } from "@eacsu/mina-audio"
import { useAudioPlayer } from "@eacsu/mina-audio/playback"
import { AudioWorkbench } from "@eacsu/mina-audio/workbench"

export function Inspect({ file, view }: { file: File, view: AudioView }) {
  const player = useAudioPlayer(file, view.end)
  return <>
    {player.media}
    <AudioWorkbench source={view} player={player} transport realtime={false} />
  </>
}
```

播放时默认使用 `followMode="continuous"`，播放头到达最右边缘后图像连续左移。默认 `followAnchor={1}`，传 `followAnchor={0.8}` 可保留右侧 20% 的预览空间。可传 `"page"` 恢复分页，或传 `"off"` 关闭跟随。手动平移后再次播放会保留缩放并回到播放头。播放头和轮廓可分别通过 `--ma-playhead`、`--ma-playhead-outline` 覆盖。波形和语谱图使用同一色带的最低强度颜色铺底。

文件模式下向 `AudioWorkbench` 传入 `realtime={false}`。默认显示全局缩略图与前 10 秒的波形、语谱图。用 `initialWindowSeconds` 调整首屏长度，`overview={false}` 隐藏总览。单击总览定位到点击处，拖动或拉伸遮罩时同步预览下方视图，松手时仅在播放头出界时定位到新起点。滚轮缩放不改变播放位置。双击总览恢复跟随。独立组合时可用 `AudioOverview` 和 `AudioScope` 共享 `viewport`、`extent`、`onViewportChange`。可选的 `onPreview(view)` 在拖动期间返回临时窗口，结束或取消时返回 `undefined`。总览的可选 `onSeek(time, viewport)` 只在提交定位时触发，省略它即可只调整视图。

流式文件同时传入 `file={file}` 和 `source={file.session.history}`。总览保留已读波形的压缩峰值，最多 8192 个区间。浏览未缓存的片段会按需打开独立解码器，窗口超过回听容量时只展示已有缓存。实时输入和冻结视图默认省略全局总览，传 `overview={true}` 可显式开启。八路监看的通道预览独立保留。实时输入仅展示滚动历史，离开实时视图后可用「返回实时」恢复。

滚轮缩放时间，Shift 加滚轮平移，Ctrl 加滚轮在波形上缩放振幅、在语谱图上缩放频段。点击波形或语谱图立即定位，保留当前观察范围。双击时第一下定位，第二下仅复位该纵轴。通过 `amplitudeScale` 和 `onAmplitudeScaleChange` 控制振幅倍率，通过 `minHz`、`maxHz` 和 `onFrequencyRangeChange` 控制频段。缩放只影响显示。可用 `wheelZoom={false}` 关闭细节图缩放手势，`axisPosition` 可选 `inside`（默认）、`outside` 或 `hidden`，`showLegend` 默认关闭。

`AudioScope` 支持受控 `viewport`、`selection`、`regions`、`playhead` 和 `onViewportChange`、`onSelect`、`onSeek`。区间为 `{start,end}`。只读标注还可传 `label` 和 `color`。工作台内置缩放、平移、冻结与恢复，`controls` 可以传宿主工具栏。`AudioComparison` 接受两条 `{label, source}` 和当前播放器。`AudioMonitor` 接受轨道数组、受控 `focus` 索引和 `onFocusChange`，宿主负责把当前音源送到唯一监听器。

短文件可用 `analyzeFile(blob, options, signal)`。它会完整解码到内存，默认重采样到 48 kHz 后混音。`AudioPreview` 和 `AudioPlayer` 使用原生音频，传 `durationHint` 后可在首次播放前定位。长录音请走下方流式入口。

## 播放器与分析浮层

```tsx
import { ThemeProvider } from "@eacsu/mina-ui"
import { AudioPlayer, AudioPreview } from "@eacsu/mina-audio/playback"
import "@eacsu/mina-ui/styles.css"
import "@eacsu/mina-audio/styles.css"

export function Listen({ file }: { file: File }) {
  return <ThemeProvider>
    <AudioPlayer src={file} />
    <AudioPreview src={file} analysis />
  </ThemeProvider>
}
```

`AudioPlayer` 和 `PlaybackControls` 支持 `variant="default" | "embedded" | "compact"`。嵌入式播放条贴合容器，列表预览继续使用紧凑样式。单击喇叭展开半透明竖向滑块，悬停在喇叭或滑轨上约一秒显示音量百分比。双击或右键点击喇叭可静音或恢复上次非零音量。手动设置非零值立即按新音量播放。Escape 先关闭音量浮层。

快捷键默认作用于获得焦点的播放器或工作台（`shortcuts="active"`）。传 `"global"` 启用页面快捷键，传 `false` 禁用。也可用播放入口的 `<PlaybackShortcuts value="global">` 包裹整页。空格播放或暂停，选区优先，到末尾停止，再按从选区起点重播。输入和菜单控件保留原有操作。

标准播放器默认显示分析入口，传 `analysis={false}` 隐藏。列表预览默认隐藏，传 `analysis` 开启。使用自定义 `children` 时由宿主放置入口。可从 `/workbench` 导入受控组件 `<AudioAnalysisDialog src={file} player={player} open={open} onOpenChange={setOpen} />`。传入同一音源的 `useAudioPlayer` 实例，宿主只挂载一次 `player.media`。

内置按钮首次打开时加载浮层。分析支持 WAV、FLAC、MP3，远程地址须允许浏览器读取音频。原生播放器支持的其他格式仍可直接播放。关闭浮层会释放分析任务，播放、进度及音量保持不变。分析使用独立解码器，长录音按播放位置预读，缓存最多 120 秒，高密度频谱会自动缩短窗口。频率及动态范围可直接编辑或拖动滑块。播放中调整 FFT、帧移、窗函数、预加重、声道或计算后端会重新分析当前窗口。

## 长文件和 HTTP

```tsx
import { useEffect, useState } from "react"
import { ThemeProvider } from "@eacsu/mina-ui"
import { AudioScope } from "@eacsu/mina-audio"
import { openAudioStream, type FileStream } from "@eacsu/mina-audio/stream"
import { PlaybackControls, useWindowPlayer } from "@eacsu/mina-audio/playback"
import "@eacsu/mina-ui/styles.css"
import "@eacsu/mina-audio/styles.css"

function Listen({ file }: { file: FileStream }) {
  const player = useWindowPlayer(file)
  const { history } = file.session
  const start = Math.max(history.start, player.time - 5)
  return <>
    <AudioScope source={history} viewport={{start, end: start + 10}}
      playhead={player.time} onSeek={player.seek} onSelect={player.playRange} />
    <PlaybackControls player={player} />
  </>
}

export function Recording({ source }: { source: File | string }) {
  const [file, setFile] = useState<FileStream>()
  const [error, setError] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setFile(undefined)
    setError("")
    void openAudioStream(source, { signal, channel: "mix" })
      .then(value => { if (!signal.aborted) setFile(value) })
      .catch(e => { if (!signal.aborted) setError(String(e)) })
    return () => controller.abort()
  }, [source])
  return <ThemeProvider>{file ? <Listen file={file} /> : error || "正在预读…"}</ThemeProvider>
}
```

- 输入为 Blob、File 或允许浏览器访问的 URL。WAV 支持 RIFF/RF64 的 PCM16/24/32 和 Float32，最多八声道。FLAC 和 MP3 按需加载 Wasm 解码器。默认等权混音，可传从零开始的声道索引。切换声道或分析参数需重新打开。
- `openAudioStream(source, { startAt: 30, replay: false })` 可从第 30 秒开始分析并省去回听 PCM 缓存。需要 `useWindowPlayer` 回听时保留默认缓存。WAV 本地文件通过切片跳转，支持 Range 并暴露相关响应头的 HTTP 服务可按字节跳转。其他来源按顺序读取，长距离跳转可能需要等待。
- `openAudioStream` 首次预读约 2 秒。`useWindowPlayer` 随播放补充，暂停后停止请求下一块。手动驱动时调用 `await file.prefetch(position, ahead)` 和 `file.pause()`，只从当前位置向前读。每块最多约 200 ms，预读目标最多 4.8 秒。网络和解码器内部还可持有少量压缩数据。
- 进度条可用区间为 `history.start` 到 `history.end`，后者含预读。超过窗口的片段会失效。总时长见 `file.duration`，可能未知，`estimated` 为真表示估算，读完后校准。跨域授权、重试、任意位置远跳由宿主处理。切换文件时中止信号或调用 `file.dispose()`。
- 需要全部声道时可直接 `for await (const chunk of decodeAudioStream(source, signal))`，逐块消费 `chunk.channels` 和 `chunk.sampleRate`。

## 实时 PCM 与回听

```ts
import { createAudioSession } from "@eacsu/mina-audio/stream"
import { LiveAudioPlayer } from "@eacsu/mina-audio/playback"
import workletURL from "@eacsu/mina-audio/pcm-worklet.js?url"

const session = await createAudioSession({ sampleRate: 48000, replay: "int16" })
const monitor = new LiveAudioPlayer({ workletURL })
export const startListening = () => monitor.start()
export function receive(pcm: Int16Array, start: number) {
  monitor.push({ samples: Float32Array.from(pcm, x => x / 32768), start, sampleRate: 48000 })
  return session.append(pcm, start)
}
export function stop() {
  monitor.stop()
  session.dispose()
}
```

将 `session.history` 传给图表的 `source`。每路独立创建会话。用户点击后启动监听。安全上下文可用时使用 AudioWorklet，上例的 `?url` 是 Vite 语法，其他打包器可提供同源脚本 URL。未传脚本或不支持时使用 Web Audio 缓冲调度。读取 `engine` 确认路径。支持 `setVolume(0.6, false)` 和 `flush()`。

- `append` 接受 Float32、Int16 或小端 PCM16 字节，支持奇数字节拆包。默认回听缓存 Float32，PCM16 输入可选 `replay: "int16"`。禁用回听传 `false`。原始浮点信号不会经过语谱量化。调用 `session.replay(start,end)` 得到单声道 Float32 副本。播放器可用 `useWindowPlayer(session)`，回听前暂停现场监听。
- 可省略起点使数据连续，或按累计样本数给出时间戳。跳时切断重叠，图上留白，回听补零。时间倒退先 `await session.reset()`，采样率变化需重建。实时积压超过约 250 ms 或 256 个等待包时优先丢弃旧等待包，丢包的 Promise 返回 false。建议每包 10–50 ms。文件模式逐包 await。
- `backend` 为 `auto`、`wasm` 或 `js`。自动模式在 SIMD 不可用时回退 JS。浏览器默认共用最多四个分析 Worker。显式 `worker:false` 可在调用线程执行。Vite 配置使用 `worker: { format: "es" }`，保留 `new URL(..., import.meta.url)` 解析的 `analysis-worker.js`、`decode-worker.js`、`spectrum.wasm` 等资产。Node 可自行编译模块并传给 `createTransform(format,"wasm",module)`。
- 读取 `queuedSeconds`、`droppedSamples`、`analysisMs`、`backend`、`bytes` 检查排队、丢样、最近批次和缓存。单路固定数组预算上限 128 MiB，可用 `estimateSessionBytes(options)` 预估。缩短历史或增大帧移可降低预算。

## 预计算摘要和迁移

摘要会话传 `mode:"summary"`。按时间顺序调用 `session.appendSummary(block, [-120,0])`。输入与 `BlockAnalyzer.process` 的 `SpectrumBlock` 同形，`start/end` 表示本次新增区间，`spectrumStart/peakStart` 是首帧中心。频谱为按帧排列的 Uint8 数组，包络为低高值交错的 Int16 数组，还需传 `levels: {peakDB,rmsDB}`。第二个参数是上游字节对应的 dBFS 范围。接收端配置实际的 `sampleRate`、`fftSize`、`hop` 和 `waveHop`，缺少末端奈奎斯特频点时设 `nyquist:false`。摘要不含可回听音频。

| 原有用法 | 本次调整 |
| --- | --- |
| 隐式 FFT 2048、帧移 512 | 默认 FFT 1024、帧移 20 ms、历史 120 秒，复用旧图请显式传旧参数和时长 |
| 读取 `frame.db[i]` | 改为 `toDB(frame.values[i])`。显示数据固定 −120 至 0 dBFS，步距约 0.47 dB。需要单帧浮点幅度可用 `createSpectrum(size)` |
| `AudioHistory.append(frame)` | 仍支持同步 PCMFrame，`appendSummary` 仍可接收逐帧 `db: Float32Array`。异步高吞吐路径使用会话 |
| 保存历史引用 | `range()` 返回借用行，下一次写入前有效。`view(seconds,end)` 复制频谱供冻结和离线使用 |
| 直接引用播放或工作台 | 安装对应版本 Mina UI 并先引入它的样式。仅使用主入口图表和核心计算无需引入 Mina UI |


## 麦克风与电平

在 HTTPS 或受信任的本机环境中使用。下面的 Vite 示例在用户点击时申请权限，默认不外放。硬件和浏览器可能无法关闭全部音频处理，可从 `capture.trackSettings` 读取实际设置。

```ts
import { MicrophoneCapture } from "@eacsu/mina-audio/stream"
import workletURL from "@eacsu/mina-audio/pcm-worklet.js?url"

const capture = new MicrophoneCapture({ workletURL, onError: console.error })
async function startFromClick() {
  const session = await capture.start()
  return session.history
}
```

将返回的历史传给 `AudioWorkbench`，启用 `realtime`。采集使用单声道 Float32 PCM，每包约 20 毫秒。使用 `await capture.devices()` 获取输入设备，`await capture.switchDevice(deviceId)` 切换并返回新会话。调用 `capture.stop()` 释放设备，`capture.session` 仍保留最近 120 秒，供 `useWindowPlayer` 回听。卸载时调用 `capture.dispose()`。

`LevelMeter` 默认对条形显示做指数平滑，数字显示原始 dBFS，每秒最多刷新 8 次。传入 `smoothing={false}` 关闭，或传入 `smoothing={{ peakAttack: 10, peakHold: 150, peakRelease: 300, rmsAttack: 80, rmsRelease: 450 }}` 调节毫秒参数。切换来源时改变 `resetKey` 清除残留峰值。

### 调整采集和回听时的分析参数

使用 `useAnalysisParameters()` 生成设置和面板。将带有回听缓存的同一会话传给工作台，让分析参数变化时从原始 PCM 重算语谱图。组件卸载时自动清理附加分析会话，原始会话仍由调用者管理。

```tsx
import { AudioWorkbench, useAnalysisParameters } from "@eacsu/mina-audio/workbench"
import { useWindowPlayer } from "@eacsu/mina-audio/playback"
import type { AudioSession } from "@eacsu/mina-audio/stream"

function Recording({ session }: { session: AudioSession }) {
  const { settings, panel } = useAnalysisParameters()
  const { fields, display } = panel(session.history.format.sampleRate / 2)
  const player = useWindowPlayer(session)
  return <>
    <AudioWorkbench source={session.history} player={player} realtime={false}
      transport analysis={{ session, settings }} {...display} />
    {fields}
  </>
}
```

## 时间标注与区间回听

宿主将外部标注转换成以秒为单位的区间。用 `AudioScope` 的 `regions` 标出多个区域，`selection` 表示选区，`viewport` 控制可见范围。颜色可以指定带透明度的 CSS 颜色。播放位置来自同一个播放器的 `time`。

独立播放器可用 `useAudioPlayer(src, durationHint, "metadata")` 预读时长，默认按需加载。调用 `playFrom(seconds)` 从指定位置开始，`playRange({start,end}, true)` 循环回听，`pause()` 暂停并退出片段播放。应用已有空格键处理时，传 `<PlaybackControls player={player} shortcuts={false} />`。

暂停后用 `playRange({ start, end }, true, from)` 从区间内的 `from` 秒继续，下一轮仍从 `start` 开始。省略第三个参数或传入区间外位置时从 `start` 开始。自定义播放栏可以把 `usePlaybackShortcut(toggle)` 返回的 ref 挂在容器上，让空格键与按钮共用播放逻辑。
