# 需求依据与架构决策

本次升级的使用者是需要查看长录音、监听实时链路、对照语音处理前后结果的工程师。验收重点是可读的时频细节、可回听的最近窗口、明确的开销和密集监看时的响应。编辑、转写、训练特征导出和录音保存仍由应用实现。

## 相邻应用的实际约束

以下是对本地同级工作区中应用代码的只读检查。路径以工作区的 `apps/` 为起点。没有改动这些应用，也没有把观察到的接口当作已完成的接入。

| 来源 | 观察到的需求 | 对应入口和限制 |
| --- | --- | --- |
| `atc-recoder/src/web/src/analysis.ts`、`AudioPlots.tsx`、`LiveWorkbench.tsx` | 16 kHz 单声道 PCM16、1024 点 FFT、512 个频点、底部 100 Hz 占 10%、VAD、冻结与监听分离 | `nyquist:false`、`scale:"hybrid"`、`regions`、`LiveAudioPlayer`。原窗为对称 Hann，需要精确复现时上游传摘要 |
| `b-recorder/src/web/src/scope-drawing.ts`、`AudioWorkbench.tsx` | 外部量化频谱、513 个频点、波形与频谱不同步长、最近窗口 | `mode:"summary"`、`appendSummary`、`waveHop`、`hop`。应用负责将原协议和 Base64 转为数组及帧中心 |
| `nsquelch/src/web/src/spectrogram.ts`、`Tracks.tsx` | 两轨共用时间线，16 kHz 下 FFT 512、帧移 160，−90 到 −20 dBFS，语音区间 | `AudioComparison`、共享选区与游标、切换当前播放器，可单独配置显示范围 |
| `labelau/src/web/src/renderer/App.tsx`、`workbench/AudioPanels.tsx` | 按需语谱、Worker、长记录浏览和精确定位 | 共享 Worker、波形多级包络和视窗联动。超出缓存的任意跳转、文档缓存、标注编辑仍需宿主负责 |
| `mina/src/web/tests/observation-figma.spec.ts`、`annotation-workspace.spec.ts` | 播放、暂停和定位复用同一语谱，图层可调高 | 播放线是独立覆盖层。图高使用 CSS 变量，分隔条、持久化由宿主提供 |
| `ninna/src/web/src/governance/audio-preview.tsx`、`labelau/renderer/range-audio.ts` | 列表按需试听、长录音分段访问 | `AudioPreview` 首次播放前不设 src。已有 Range 服务可自行取块再送 PCM，顺序流接口不替代随机访问协议 |

[Lobe UI](https://github.com/lobehub/lobe-ui) 的公开定位是 AIGC 应用界面库。[Lobe TTS 组件目录](https://tts.lobehub.com/sections/components) 列出文件播放器和实时频率条。对于语音质检，当前库把分析参数、时间轴、峰值保持、回听和缓存预算做成可独立使用的接口。此处比较的是已公开功能，没有同输入、同画布规格的 Lobe 性能数据。

## 模块职责

| 边界 | 唯一负责的内容 |
| --- | --- |
| `format.ts`、`fft.ts` | 参数校验与默认值，频率刻度、周期窗、旋转因子、增益和 dBFS 量化 |
| `analyzer.ts` | 采样时钟、跨包重叠、预加重状态、分帧、包络与断流。向任一 FFT 后端提交同一批次 |
| `wasm.ts`、`assembly/spectrum.ts` | 只替换批量窗函数、FFT 和强度量化内核。编译一次，实例和工作区按流隔离 |
| `history.ts` | 图形历史、绝对时间、读取与快照。分析器和外部摘要写同一类环形数组 |
| `pool.ts`、`session.ts` | 分析 Worker 复用、每路串行和重置隔离、积压处理、独立的可回听 PCM |
| `decode.ts`、`file-stream.ts` | 拉取文件字节、解析、按声道混音，依消费进度预读。读取下一块才推进解码 |
| `live.ts`、`window-player.ts`、`playback.tsx` | 现场监听、缓存回听和原生文件播放。AudioContext 时钟驱动回听，欠载时播放位置停止前进 |
| `renderer.ts`、`scope.tsx` | 频段、配色、可见像素、绘制节流、指针与选区。宿主决定显示哪段音频 |
| `workbench.tsx` 与画廊 | 前者组合控件与视图。后者负责示例信号、焦点音源和页面布局。库不依赖画廊、业务协议和应用状态 |

## 信号约定

默认 1024 点周期 Hann 窗，每 20 ms 取一帧，左对齐、不补零，只计算完整窗。时间戳为窗中心。频点间隔是采样率除以 FFT 长度。帧移可以大于窗长，此时跳过中间采样段，观察短暂瞬态时应减小帧移。信号间隙会切断重叠与预加重状态。包络默认约每 2 ms 保留一对极值。

单边幅度按窗系数和归一化，除直流和奈奎斯特外乘二，按 20 log₁₀ 换算。单帧浮点接口静音下限 −160 dBFS。显示缓存把 −120 到 0 dBFS 线性量化为 0 到 255。范围内单次舍入误差不超过约 0.24 dB，低于下限和高于上限的值饱和。两个后端因浮点运算顺序还会有细微差异。颜色和频率轴不改变分析内容。Mel 轴只变换显示坐标，未计算 Mel 滤波器组。缩小后一个像素覆盖多个频点或帧时取最强强度，悬停读数取对应时刻和最近频点，二者可能不同。

## 选择与复审条件

- FFT 用浮点工作区，显示缓存用 Uint8。回听数据独立保存，避免在前端保留整段浮点频谱。若下游需要训练或评测特征，应从原始信号独立计算。
- 默认 Worker 加 Wasm SIMD，环境不支持 SIMD 时可回退 JS。浏览器使用相同的 Wasm 文件，发包不需按服务端 x86_64、ARM64 分别编译。压缩格式解码器仍依赖 WebAssembly。禁止 Worker 时可传 `worker:false`。浏览器策略、跨域与打包配置由宿主验证。
- Canvas 2D 缓存频点映射和色表，滚动时只计算新列和可能因重叠而改变的尾部，变更视口倍率或尺寸时重新栅格化。当前八路测试符合预算。若目标机在规定分辨率上持续超出绘制预算，先分析重绘和像素搬运，再考虑 WebGPU。
- 长文件只向前读取。最近 120 秒由固定数组保留，其中包括已预读段。冻结仅复制可视图形，PCM 仍会被新数据覆盖。过期选区提示失效。需要全文件任意跳转时，宿主应提供文件索引、分段缓存或预计算摘要。
