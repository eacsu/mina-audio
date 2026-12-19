import { useState } from "react";
import { Button } from "@eacsu/mina-ui";
import { HorizontalBarChart } from "@eacsu/mina-charts";
import "@eacsu/mina-charts/styles.css";
import { audioFormat } from "@eacsu/mina-audio";
import { estimateSessionBytes } from "@eacsu/mina-audio/stream";
import { createTransform } from "@eacsu/mina-audio/wasm";
import { song, rate } from "./signals";
const memory = (["int16", "float32"] as const).map((replay) => ({
  id: replay,
  label: replay === "int16" ? "PCM16" : "Float32",
  value: (8 * estimateSessionBytes({ sampleRate: 48000, replay })) / 2 ** 20,
}));
export default function Performance() {
  const [busy, set] = useState(false);
  const [timings, record] = useState<{ id: string; label: string; value: number }[]>([]);
  const [result, update] = useState<string[]>([]);
  async function run() {
    set(true);
    update([]);
    record([]);
    try {
      const samples = song.subarray(0, rate * 5);
      const config = audioFormat({ sampleRate: rate });
      const count = 1 + Math.floor((samples.length - config.fftSize) / config.hop);
      const output = new Uint8Array(count * 513);
      let reference = 0;
      for (const backend of ["js", "wasm"] as const) {
        const transform = await createTransform(config, backend);
        const times = [];
        for (let i = 0; i < 13; i++) {
          await new Promise((r) => setTimeout(r, 0));
          const begin = performance.now();
          transform.run(samples, count, output);
          if (i >= 2) times.push(performance.now() - begin);
        }
        const ms = times.sort((a, b) => a - b)[5];
        record((prev) => [
          ...prev,
          { id: backend, label: backend === "js" ? "JavaScript" : "Wasm SIMD", value: ms },
        ]);
        if (!reference) reference = ms;
        update((prev) => [
          ...prev,
          (backend === "js" ? "JavaScript" : "Wasm SIMD") +
            " · " +
            count +
            " 帧 · " +
            ms.toFixed(2) +
            " ms · " +
            (ms > 0 ? (reference / ms).toFixed(2) + "×" : "低于计时精度"),
        ]);
      }
    } catch (error) {
      update((prev) => [...prev, String(error)]);
    } finally {
      set(false);
    }
  }
  return (
    <div className="stack">
      <div>
        <Button variant="primary" disabled={busy} onClick={run}>
          {busy ? "正在测试…" : "运行本机测试"}
        </Button>
      </div>
      <div role="status">
        {result.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
      {timings.length > 0 && (
        <HorizontalBarChart
          label="FFT 与量化耗时中位数"
          data={timings}
          formatValue={(v) => v.toFixed(2) + " ms"}
          formatPercent={() => ""}
        />
      )}
      <strong>八路 48 kHz · 每路 120 秒 · 回听与图形缓存</strong>
      <HorizontalBarChart
        label="回听与图形缓存"
        data={memory}
        formatValue={(v) => v.toFixed(2) + " MiB"}
        formatPercent={() => ""}
      />
      <a href="#monitor">查看八路实时负载</a>
    </div>
  );
}
