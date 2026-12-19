import { readFile } from "node:fs/promises";
import { audioFormat, AudioHistory, BlockAnalyzer } from "@eacsu/mina-audio/core";
import { createTransform } from "@eacsu/mina-audio/wasm";
import { estimateSessionBytes } from "@eacsu/mina-audio/stream";
import assert from "node:assert/strict";
const binary = await WebAssembly.compile(
  await readFile(new URL("../packages/audio/dist/spectrum.wasm", import.meta.url)),
);
const format = audioFormat({ sampleRate: 16000 });
const pcm = Float32Array.from(
  { length: format.sampleRate * 5 },
  (_, i) => 0.25 * Math.sin(i * 0.137) + 0.11 * Math.sin(i * 0.319),
);
const frames = 1 + Math.floor((pcm.length - format.fftSize) / format.hop);
const output = new Uint8Array(frames * 513);
const times = {};
for (const backend of ["js", "wasm"]) {
  const fft = await createTransform(format, backend, binary);
  for (let i = 0; i < 4; i++) fft.run(pcm, frames, output);
  const measurements = [];
  for (let i = 0; i < 25; i++) {
    const start = performance.now();
    fft.run(pcm, frames, output);
    measurements.push(performance.now() - start);
  }
  times[backend] = measurements.sort((a, b) => a - b)[12];
}
console.log({ frames, ms: times, speedup: times.js / times.wasm });
for (const replay of ["int16", "float32"]) {
  const bytes = 8 * estimateSessionBytes({ sampleRate: 48000, replay });
  console.log({ replay, MiB: bytes / 2 ** 20 });
  assert(bytes <= (replay === "int16" ? 160 : 256) * 2 ** 20);
}
if (process.argv.includes("--day")) {
  const analyzer = new BlockAnalyzer(format, await createTransform(format, "wasm", binary));
  const history = new AudioHistory(format);
  const started = performance.now();
  for (let second = 0; second < 86400; second += 5) {
    history.appendBlock(analyzer.process(pcm, second));
    if (second % 3600 === 0)
      console.log({
        second,
        elapsed: Math.round(performance.now() - started),
        bytes: history.bytes,
        rss: process.memoryUsage().rss,
      });
  }
  assert.equal(history.start, 86280);
  assert.equal(history.end, 86400);
  assert.equal(history.gaps, 0);
  assert.equal(history.view().spectra.length, 5999);
  console.log("24h", { elapsedMs: performance.now() - started, bytes: history.bytes, gaps: history.gaps });
}
