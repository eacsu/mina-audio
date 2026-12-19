import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createTransform } from "@eacsu/mina-audio/wasm";
import { createAudioSession, estimateSessionBytes } from "@eacsu/mina-audio/stream";
import {
  audioFormat,
  AudioHistory,
  analyze,
  BlockAnalyzer,
  frequencyAtPosition,
  frequencyPosition,
  historyBytes,
} from "@eacsu/mina-audio/core";

it("SIMD 与 JS 在不同窗、批次和帧移下的谱值误差不超过一级", async () => {
  const module = await WebAssembly.compile(await readFile("packages/audio/dist/spectrum.wasm"));
  for (const window of ["hann", "hamming", "blackman", "rectangular"] as const) {
    for (const fftSize of [256, 1024, 2048, 16384]) {
      const format = audioFormat({ sampleRate: 48000, fftSize, window, hop: 479, preEmphasis: 0.97 });
      const wasm = new BlockAnalyzer(format, await createTransform(format, "wasm", module));
      const js = new BlockAnalyzer(format);
      let seed = 1;
      for (let j = 0; j < 3; j++) {
        const pcm = Float32Array.from(
          { length: 17001 },
          (_, i) =>
            Math.sin(i * 0.345) * 0.2 + ((seed = Math.imul(seed, 16807) >>> 0) / 2 ** 32 - 0.5) * 0.05,
        );
        const expected = js.process(pcm, (j * pcm.length) / 48000).values;
        const actual = wasm.process(pcm, (j * pcm.length) / 48000).values;
        expect(actual.length).toBe(expected.length);
        expect(actual.reduce((max, x, i) => Math.max(max, Math.abs(x - expected[i])), 0)).toBeLessThanOrEqual(
          1,
        );
      }
    }
  }
});
it("PCM16 字节可任意分包，满窗覆盖、断流留白、清空和回听", async () => {
  const options = { sampleRate: 8000, seconds: 1, backend: "js", worker: false, replay: "int16" } as const;
  const session = await createAudioSession(options);
  const pcm = Int16Array.from({ length: 16000 }, (_, i) => i - 8000);
  const bytes = new Uint8Array(pcm.buffer);
  for (let i = 0; i < bytes.length; i += 277) await session.append(bytes.slice(i, i + 277));
  expect(session.bytes).toBe(estimateSessionBytes(options));
  expect(session.history.start).toBeCloseTo(1);
  expect(session.history.end).toBeCloseTo(2);
  expect(session.replay(1, 2)).toEqual(Float32Array.from(pcm.slice(8000), (x) => x / 32768));
  expect(() => session.replay(0, 1)).toThrow();
  await session.append(Int16Array.of(32767), 2.1);
  expect(session.replay(2, 2.1).every((x) => x === 0)).toBe(true);
  expect(session.history.gaps).toBe(1);
  await session.reset();
  expect(session.history.end).toBe(0);
  session.dispose();
});
it("兼容缺少 Nyquist 的 512 列摘要，分段轴双向一致", async () => {
  const options = { sampleRate: 16000, nyquist: false, mode: "summary" } as const;
  const session = await createAudioSession(options);
  const data = new BlockAnalyzer(audioFormat(options)).process(new Float32Array(1024), 0);
  expect(data.values.length).toBe(512);
  data.values.fill(255);
  session.appendSummary(data, [-90, 0]);
  expect(session.history.read(0.032, 511)).toBe(0);
  expect(() => session.replay(0, 0.01)).toThrow();
  expect(frequencyPosition(100, 8000, "hybrid")).toBeCloseTo(0.1);
  for (const f of [50, 100, 500, 8000])
    expect(frequencyAtPosition(frequencyPosition(f, 8000, "hybrid"), 8000, "hybrid")).toBeCloseTo(f);
  session.dispose();
});
it("高倍率缩小保留脉冲，单包和非整窗切分在不同步长下一致", () => {
  for (const hop of [63, 512, 960]) {
    const config = { sampleRate: 16000, hop, fftSize: 512, seconds: 2, preEmphasis: 0.5 };
    const audio = Float32Array.from({ length: 32000 }, (_, i) => (i === 20275 ? 1 : 0));
    const h = new AudioHistory(config);
    for (let i = 0; i < audio.length; i += 113)
      h.append({ samples: audio.subarray(i, i + 113), sampleRate: 16000, start: i / 16000 });
    expect(h.view()).toEqual(analyze(audio, config));
    expect(h.range(0, 2, 0.1).peaks.some((p) => p.high === 1)).toBe(true);
    expect(h.bytes).toBe(historyBytes(config));
  }
});

it("实时积压舍弃最早的等待包，回听保留原始 PCM，重置使旧任务失效", async () => {
  const session = await createAudioSession({ sampleRate: 16000, backend: "js", seconds: 1 });
  const block = new Float32Array(1600).fill(0.25);
  const result = await Promise.all([0, 1, 2, 3, 4].map(() => session.append(block)));
  expect(result).toEqual([true, false, false, true, true]);
  expect(session.droppedSamples).toBe(3200);
  expect(session.history.gaps).toBe(1);
  expect(session.replay(0.1, 0.3).every((v) => v === 0.25)).toBe(true);
  const old = session.append(block);
  await session.reset();
  expect(await old).toBe(false);
  expect(session.history.end).toBe(0);
  expect(session.droppedSamples).toBe(0);
  session.dispose();
});
it("浮点回听保留完整幅值，拒绝未对齐的输入和超预算配置", async () => {
  const session = await createAudioSession({ sampleRate: 16000, backend: "js", seconds: 1 });
  const raw = Float32Array.of(0.1234567, 1.25, -1.125);
  await session.append(raw);
  expect(session.replay(0, session.history.end)).toEqual(raw);
  await session.append(Uint8Array.of(123));
  expect(() => session.append(raw)).toThrow();
  await session.append(Uint8Array.of(0));
  expect(session.replay(3 / 16000, 4 / 16000)[0]).toBe(123 / 32768);
  session.dispose();
  await expect(createAudioSession({ sampleRate: 48000, hop: 1 })).rejects.toThrow();
  expect(() => audioFormat({ sampleRate: 16000, seconds: Number.MAX_VALUE })).toThrow();
});
it("不能装载 SIMD 时自动退回 JS，强制后端报告错误", async () => {
  const bad = await WebAssembly.compile(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
  const options = { sampleRate: 8000 };
  const fallback = await createTransform(options, "auto", bad);
  expect(fallback.backend).toBe("js");
  await expect(createTransform(options, "wasm", bad)).rejects.toThrow();
  expect(() => fallback.run(new Float32Array(1), 1, new Uint8Array(513))).toThrow();
});

it("麦克风按 20 毫秒分包，超过 120 秒只保留最近的波形和回听数据", async () => {
  const session = await createAudioSession({
    sampleRate: 8000,
    seconds: 120,
    mode: "live",
    worker: false,
    backend: "js",
    replay: "float32",
  });
  const bytes = session.bytes;
  const packet = new Float32Array(160);
  for (let i = 0; i < 6100; i++) await session.append(packet.fill(i / 6100), i / 50);
  expect(session.history.start).toBeCloseTo(2);
  expect(session.history.end).toBeCloseTo(122);
  expect(session.bytes).toBe(bytes);
  expect(() => session.replay(1, 1.1)).toThrow();
  expect(session.replay(121.98, 122)[0]).toBeCloseTo(6099 / 6100);
  session.dispose();
});
it("迟到帧回填和重叠覆盖后重建分析，过期帧不倒退", async () => {
  const session = await createAudioSession({ sampleRate: 8000, seconds: 1, backend: "js" });
  const put = (startSample: number, value: number) =>
    session.appendPCM({ startSample, sampleRate: 8000, samples: new Int16Array(800).fill(value) });
  await put(1600, 1);
  await put(0, 2);
  await put(800, 3);
  expect(session.available).toEqual([{ start: 0, end: 0.3 }]);
  expect(session.history.start).toBe(0);
  expect(session.history.gaps).toBe(0);
  await put(400, 4);
  expect(session.replay(0, 0.3)[800]).toBe(4 / 32768);
  await put(16000, 5);
  expect(await put(0, 2)).toBe(false);
  session.dispose();
});
it("无损队列背压可见，等待 drain 后重试不丢样本", async () => {
  const session = await createAudioSession({
    sampleRate: 8000,
    backend: "js",
    analysisPolicy: "lossless",
    maxQueuedSeconds: 0.1,
  });
  const block = new Int16Array(800);
  const jobs = [session.append(block), session.append(block)];
  expect(() => session.append(block)).toThrow(/队列/);
  expect(session.overflowed).toBe(true);
  await session.drain();
  expect(await Promise.all(jobs)).toEqual([true, true]);
  await session.append(block);
  expect(session.history.end).toBeCloseTo(0.3);
  expect(session.droppedSamples).toBe(0);
  session.dispose();
});
it("长断流滚动后仍可回听窗内的留白并回填", async () => {
  const session = await createAudioSession({ sampleRate: 8000, seconds: 1, backend: "js" });
  await session.append(new Int16Array(800), 0);
  await session.append(new Int16Array(800), 2);
  expect(session.pcmStart).toBeCloseTo(1.1);
  expect(session.replay(1.2, 1.3).every((x) => x === 0)).toBe(true);
  await session.appendPCM({ startSample: 9600, samples: new Int16Array(800).fill(800), sampleRate: 8000 });
  expect(session.replay(1.2, 1.3).every((x) => x === 800 / 32768)).toBe(true);
  session.dispose();
});
