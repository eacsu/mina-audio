import { compareRates } from "./comparison-bench.mjs";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";

const seconds = Number(process.argv[2] ?? 130);
const server = createServer(async (req, res) => {
  if (req.url === "/") return res.end("<!doctype html><body>");
  if (!/^\/[\w-]+\.(wasm|js)$/.test(req.url)) return res.writeHead(404).end();
  try {
    const data = await readFile(new URL("../packages/audio/dist" + req.url, import.meta.url));
    res.setHeader("content-type", req.url.endsWith(".js") ? "text/javascript" : "application/wasm");
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  page.on("pageerror", console.error);
  await page.goto("http://127.0.0.1:" + server.address().port);
  console.table(await page.evaluate(compareRates));
  const report = await page.evaluate(async (seconds) => {
    const { createAudioSession } = await import("/stream.js");
    const { raster } = await import("/renderer.js");
    const streams = await Promise.all(
      Array.from({ length: 8 }, () =>
        createAudioSession({
          sampleRate: 48000,
          replay: "int16",
          backend: "wasm",
        }),
      ),
    );
    function plot(s, width, height) {
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "width:" + width + "px;height:" + height + "px";
      document.body.append(canvas);
      const render = raster(canvas, s.history, "spectrum", { pixelRatio: 1 });
      return () => render(s.history.end - 10, s.history.end);
    }
    const small = streams.map((s) => plot(s, 240, 60));
    const big = plot(streams[0], 1000, 200);
    const pcm = Int16Array.from({ length: 960 }, (_, i) => Math.round(18000 * Math.sin(i * 0.1)));
    const warm = new Int16Array(144000);
    for (let i = 0; i < warm.length; i += 960) warm.set(pcm, i);
    await Promise.all(streams.map((s) => s.append(warm)));
    small.forEach((f) => f());
    big();
    const snapshot = streams[0].history.view(3);
    const detail = ["wave", "spectrum"].map((kind) => {
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "width:1000px;height:" + (kind === "wave" ? 120 : 340) + "px";
      document.body.append(canvas);
      return raster(canvas, snapshot, kind, { pixelRatio: 1 });
    });
    const metrics = {
      scroll: [],
      dispatch: [],
      completion: [],
      workerSum: [],
      thumbnails: [],
      focus: [],
      raf: [],
    };
    const begin = performance.now();
    const jobs = new Set();
    const timer = setInterval(() => {
      const t = performance.now();
      const job = Promise.all(streams.map((s) => s.append(pcm))).then(() => {
        metrics.completion.push(performance.now() - t);
        metrics.workerSum.push(streams.reduce((sum, s) => sum + s.analysisMs, 0));
        jobs.delete(job);
      });
      jobs.add(job);
      metrics.dispatch.push(performance.now() - t);
    }, 20);
    let last,
      nextSmall = 0,
      nextFocus = 0;
    await new Promise((resolve) => {
      function update() {
        const time = performance.now();
        if (last) metrics.raf.push(time - last);
        last = time;
        const start = ((time - begin) % 2000) / 1000;
        const before = performance.now();
        for (const draw of detail) draw(start, start + 1);
        metrics.scroll.push(performance.now() - before);
        if (time >= nextSmall) {
          const t = performance.now();
          small.forEach((f) => f());
          metrics.thumbnails.push(performance.now() - t);
          nextSmall = Math.max(nextSmall + 100, time + 1);
        }
        if (time >= nextFocus) {
          const t = performance.now();
          big();
          metrics.focus.push(performance.now() - t);
          nextFocus = Math.max(nextFocus + 40, time + 1);
        }
        if (time - begin < seconds * 1000) requestAnimationFrame(update);
        else resolve();
      }
      nextFocus = nextSmall = begin;
      requestAnimationFrame(update);
    });
    clearInterval(timer);
    await Promise.all(jobs);
    const result = {
      backend: streams[0].backend,
      history: [streams[0].history.start, streams[0].history.end],
      gaps: streams.reduce((sum, s) => sum + s.history.gaps, 0),
      dropped: streams.reduce((sum, s) => sum + s.droppedSamples, 0),
      bytes: streams.reduce((sum, s) => sum + s.bytes, 0),
      ms: Object.fromEntries(
        Object.entries(metrics).map(([key, data]) => {
          data.sort((a, b) => a - b);
          return [key, { count: data.length, p95: +data[Math.floor(data.length * 0.95)].toFixed(3) }];
        }),
      ),
    };
    streams.forEach((s) => s.dispose());
    return result;
  }, seconds);
  console.log(browser.version(), report);
  assert.equal(report.dropped + report.gaps, 0);
  if (seconds >= 130) assert(report.history[0] > 0);
} finally {
  await browser?.close();
  server.close();
}
