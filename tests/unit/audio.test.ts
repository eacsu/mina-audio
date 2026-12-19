import { playbackLevels } from "../../packages/audio/src/playback-levels";
import { StreamResampler } from "../../packages/audio/src/resampler";
import { it, expect } from "vitest";
import {
  AudioHistory,
  analyzeAsync,
  createSpectrum,
  decodePCM16,
  measure,
  frequencyPosition,
  frequencyAtPosition,
} from "@eacsu/mina-audio/core";
import { analyze } from "@eacsu/mina-audio/workbench";
const sampleRate = 16000;
const tone = Float32Array.from({ length: sampleRate }, (_, i) => 0.1 * Math.sin((2 * Math.PI * i) / 16));
it("单边正弦幅度、DC 与 Nyquist", () => {
  const fft = createSpectrum(1024),
    db = fft(tone.slice(0, 1024));
  expect(db.length).toBe(513);
  expect(db.indexOf(Math.max(...db))).toBe(64);
  expect(db[64]).toBeCloseTo(-20, 4);
  expect(fft(new Float32Array(1024).fill(1))[0]).toBeCloseTo(0);
  expect(fft(Float32Array.from({ length: 1024 }, (_, i) => (i % 2 ? -1 : 1)))[512]).toBeCloseTo(0);
  expect(measure(tone).rmsDB).toBeCloseTo(-23.0103);
  expect(fft(new Float32Array(1024))[0]).toBe(-160);
  expect(() => fft(tone)).toThrow();
});
it("PCM16 小端及三种频率轴往返", () => {
  expect([...decodePCM16(new Uint8Array([0, 128, 0, 64]).buffer)]).toEqual([-1, 0.5]);
  for (const scale of ["linear", "log", "mel"] as const)
    for (const hz of [0, 30, 100, 1000, 8000])
      expect(frequencyAtPosition(frequencyPosition(hz, 8000, scale), 8000, scale)).toBeCloseTo(hz, 6);
});
it("分块分析等同于整段，支持任意帧移", () => {
  const format = { sampleRate, fftSize: 512, hop: 131, seconds: 1 };
  const history = new AudioHistory(format);
  for (let i = 0; i < tone.length; i += 173)
    history.append({
      sampleRate,
      samples: tone.slice(i, i + 173),
      start: i / sampleRate,
    });
  expect(history.view(1)).toEqual(analyze(tone, format));
  expect(history.gaps).toBe(0);
});
it("静态快照、断流隔离、过期历史和清空", () => {
  const h = new AudioHistory({ sampleRate, seconds: 1 });
  h.append({ sampleRate, start: 0, samples: tone });
  const snapshot = h.view();
  h.append({ sampleRate, start: 2, samples: tone.slice(0, 500) });
  expect(h.view().spectra).toHaveLength(0);
  expect(h.gaps).toBe(1);
  expect(() => h.append({ sampleRate, start: 1, samples: tone })).toThrow();
  h.clear();
  expect(snapshot.spectra.length).toBeGreaterThan(1);
  expect(h.view().peaks).toHaveLength(0);
});
it("预计算输入校验和内存边界", () => {
  const h = new AudioHistory({ sampleRate, seconds: 1 });
  const block = { sampleRate, start: 0, end: 1, fftSize: h.format.fftSize };
  const view = analyze(tone, { sampleRate });
  h.appendSummary({ ...block, peaks: view.peaks, spectra: view.spectra });
  expect(h.view()).toEqual(view);
  expect(() => h.appendSummary({ ...block, fftSize: 2048 })).toThrow();
  expect(() => new AudioHistory({ sampleRate, seconds: 1e6 })).toThrow();
});

it("保留不足一个包络帧的末尾，并跨重置隔离", () => {
  const h = new AudioHistory({ sampleRate, waveHop: 32 });
  h.append({ start: 0, sampleRate, samples: Float32Array.of(-1, 0.5) });
  expect(h.view().peaks).toMatchObject([{ low: -1, high: 0.5 }]);
  h.append({
    start: 2 / sampleRate,
    sampleRate,
    samples: new Float32Array(30),
  });
  expect(h.view().peaks).toHaveLength(1);
  h.append({
    start: 0,
    sampleRate,
    reset: true,
    samples: new Float32Array(32),
  });
  expect(h.generation).toBe(1);
  expect(h.view().peaks).toMatchObject([{ low: 0, high: 0 }]);
});

it("分段混音与直接分析一致，取消信号中断后续计算", async () => {
  const settings = { sampleRate, fftSize: 512, hop: 63 };
  const half = Float32Array.from(tone, (x) => x / 2);
  const fractions: number[] = [];
  const mixed = await analyzeAsync([tone, new Float32Array(tone.length)], settings, undefined, (value) =>
    fractions.push(value),
  );
  expect(fractions.at(-1)).toBe(1);
  expect(mixed).toEqual(analyze(half, settings));
  await expect(analyzeAsync([tone, half.subarray(1)], settings)).rejects.toThrow();
  const abort = new AbortController();
  const pending = analyzeAsync(new Float32Array(160000), settings, abort.signal);
  abort.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});

it("不同输入和播放采样率下，分包插值与连续插值逐样本一致", () => {
  for (const [from, to] of [
    [16000, 48000],
    [48000, 44100],
    [44100, 48000],
    [48000, 24000],
    [48000, 48000],
  ]) {
    const stream = new StreamResampler();
    const actual: number[] = [];
    for (let i = 0; i < tone.length; i += 71)
      actual.push(...stream.convert(tone.subarray(i, i + 71), from, to));
    expect(actual.length).toBe(Math.floor(((tone.length - 1) * to) / from) + 1);
    stream.reset();
    expect(Float32Array.from(actual)).toEqual(stream.convert(tone, from, to));
  }
  const example = new StreamResampler();
  expect([...example.convert(Float32Array.of(0, 1), 1, 2)]).toEqual([0, 0.5, 1]);
  expect([...example.convert(Float32Array.of(0), 1, 2)]).toEqual([0.5, 0]);
});

import { frequencyAxis } from "@eacsu/mina-audio";
it("语音轴压缩可见低频的原对数高度，并保持正逆一致", () => {
  for (const max of [80, 1200, 8000, 24000]) {
    for (const hz of [0, 20, 80, 100, 101, 500, max].filter((f) => f <= max)) {
      const p = frequencyPosition(hz, max, "speech");
      expect(frequencyAtPosition(p, max, "speech")).toBeCloseTo(hz, 7);
    }
    for (const min of [0, 40, 150].filter((f) => f < max)) {
      const axis = frequencyAxis(48000, { minHz: min, maxHz: max });
      expect(axis(1)).toBeCloseTo(min);
      expect(axis(0)).toBeCloseTo(max);
      const log = frequencyAxis(48000, {
        scale: "log",
        minHz: min,
        maxHz: max,
      });
      if (min < 100 && max > 100) {
        const knee = (Math.log1p(100) - Math.log1p(min)) / (Math.log1p(max) - Math.log1p(min)) / 10;
        expect(axis(1 - knee)).toBeCloseTo(100);
        expect(axis(1 - knee / 2)).toBeCloseTo(log(1 - 5 * knee));
      } else expect(axis(0.5)).toBeCloseTo(log(0.5));
    }
  }
});

it("播放电平跟随播放头，按原始信号的短时能量计算 RMS，不受预读和分包影响", () => {
  const samples = new Float32Array(sampleRate);
  samples.set(tone.subarray(0, sampleRate / 2));
  const h = new AudioHistory({ sampleRate, seconds: 1 });
  for (let i = 0; i < samples.length; i += 173)
    h.append({ sampleRate, start: i / sampleRate, samples: samples.subarray(i, i + 173) });
  for (const source of [h, h.view()]) {
    const levels = playbackLevels(source, 0.4);
    expect(levels.peakDB).toBeCloseTo(-20, 2);
    expect(levels.rmsDB).toBeCloseTo(-23.0103, 3);
    expect(playbackLevels(source, 0.52).rmsDB).toBeCloseTo(-26.0206, 3);
    expect(playbackLevels(source, 0.8)).toEqual({ peakDB: -160, rmsDB: -160 });
  }
});
