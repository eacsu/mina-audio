import { it, expect, vi } from "vitest";
import { decodeAudioStream, openAudioStream } from "@eacsu/mina-audio/stream";
import { wav, rate } from "../../apps/showcase/src/signals";

it("长 WAV 只随消费进度预读，限制上限，淘汰旧数据直到 EOF", async () => {
  const blob = wav(new Float32Array(rate * 14).fill(0.5));
  const controller = new AbortController();
  const progress = vi.fn();
  const stream = await openAudioStream(
    blob,
    {
      signal: controller.signal,
      seconds: 10,
      worker: false,
      backend: "js",
    },
    progress,
  );
  expect(progress).toHaveBeenLastCalledWith(1);
  expect(progress.mock.calls[0][0]).toBeLessThan(1);
  progress.mockClear();
  const h = stream.session.history;
  expect(stream.duration).toBe(14);
  expect(h.end).toBeCloseTo(2);
  expect(() => stream.prefetch(7)).toThrow();
  await stream.prefetch(1, 100);
  expect(h.end).toBeLessThanOrEqual(6.000001);
  expect(stream.session.replay(0, 0.2)[0]).toBe(0.5);
  while (!stream.done) await stream.prefetch(h.end);
  expect(progress).not.toHaveBeenCalled();
  expect(h.start).toBeCloseTo(4);
  expect(stream.duration).toBe(14);
  expect(() => stream.session.replay(0, 0.2)).toThrow();
  controller.abort();
  expect(() => stream.prefetch(14)).toThrow();
});

it("HTTP 可跨任意边界读取，退出时取消剩余字节", async () => {
  const raw = new Uint8Array(await wav(new Float32Array(rate)).arrayBuffer());
  let offset = 0;
  const cancel = vi.fn();
  const body = new ReadableStream({
    pull(controller) {
      controller.enqueue(raw.slice(offset, offset + 17));
      offset += 17;
    },
    cancel,
  });
  vi.stubGlobal("fetch", async () => new Response(body));
  try {
    for await (const chunk of decodeAudioStream("http://localhost/split.wav")) {
      expect(chunk.channels[0].length).toBe(rate / 5);
      break;
    }
    expect(cancel).toHaveBeenCalledOnce();
    expect(offset).toBeLessThan(raw.length);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("拒绝损坏的文件、无效声道及中止请求", async () => {
  const blob = wav(new Float32Array(rate));
  await expect(openAudioStream(blob.slice(0, 50))).rejects.toThrow();
  await expect(openAudioStream(blob, { channel: 2 })).rejects.toThrow();
  await expect(openAudioStream(blob, { signal: AbortSignal.abort() })).rejects.toThrow();
});

it("WAV 定位按采样对齐，保留原始时间戳并支持 HTTP Range", async () => {
  const pcm = new Float32Array(rate * 12);
  pcm.fill(0.5, rate * 7);
  const blob = wav(pcm);
  const at = 44 + rate * 7 * 2;
  const fetcher = vi.fn(async (_: string, options: RequestInit) => {
    if (options.headers)
      return new Response(blob.slice(at), {
        status: 206,
        headers: { "content-range": `bytes ${at}-${blob.size - 1}/${blob.size}` },
      });
    return new Response(blob, { headers: { "accept-ranges": "bytes" } });
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    for (const source of [blob, "https://example.org/sample.wav"]) {
      const stream = await openAudioStream(source, { worker: false, backend: "js", startAt: 7 });
      expect(stream.session.history.start).toBeCloseTo(7);
      expect(stream.duration).toBe(12);
      expect(stream.session.replay(7, 7.1)[0]).toBe(0.5);
      stream.dispose();
    }
    expect(fetcher.mock.calls[1][1].headers).toEqual({ Range: `bytes=${at}-` });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("有限预加载遵守播放时钟，无限预加载越过环形窗口后仍可连续回放", async () => {
  const samples = Float32Array.from({ length: rate * 16 }, (_, i) => Math.floor(i / rate) / 16);
  const file = await openAudioStream(wav(samples), { seconds: 6, worker: false, backend: "js" });
  const h = file.session.history;
  await file.preload(0, 5);
  expect(file.bufferedEnd).toBeCloseTo(5);
  expect(h.end).toBeCloseTo(3);
  expect(file.fullyBuffered).toBe(false);
  await file.preload(0, Infinity);
  expect(file.fullyBuffered).toBe(true);
  expect(file.done).toBe(false);
  expect(file.bufferedEnd).toBeCloseTo(16);
  expect(file.bufferedBytes).toBeGreaterThan(0);
  const cached = await file.inspect(12, 14, new AbortController().signal, "playback");
  expect(cached.fullyBuffered).toBe(true);
  expect(cached.bufferedEnd).toBeCloseTo(16);
  expect(cached.session.replay(12, 12.1)[0]).toBeCloseTo(0.75, 3);
  cached.dispose();
  for (let i = 0; i < 16; i++) {
    await file.preload(i, 5);
    expect(file.session.replay(i, i + 0.1)[0]).toBeCloseTo(i / 16, 3);
  }
  expect(file.done).toBe(true);
  expect(file.bufferedBytes).toBe(0);
  file.dispose();
});
it("双文件窗口同时跳转，短轨结束后长轨继续，释放不销毁输入", async () => {
  const { FileGroup } = await import("../../packages/audio/src/file-group");
  const files = await Promise.all(
    [6, 18].map((seconds) =>
      openAudioStream(wav(new Float32Array(rate * seconds)), { seconds: 4, worker: false, backend: "js" }),
    ),
  );
  const group = new FileGroup(files.map((source, i) => ({ id: String(i), source })));
  try {
    expect(group.duration).toBe(18);
    await group.position(4);
    expect(group.buffered(4).end).toBeGreaterThan(4);
    await group.position(15);
    expect(group.buffered(15).end).toBeGreaterThan(15);
    group.dispose();
    expect(files[0].session.replay(0, 1).length).toBe(rate);
  } finally {
    files.forEach((f) => f.dispose());
  }
});
