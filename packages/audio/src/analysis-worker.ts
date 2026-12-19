import { BlockAnalyzer } from "./analyzer.js";
import { createTransform } from "./wasm.js";
import type { WorkerRequest } from "./pool.js";

const streams = new Map<number, BlockAnalyzer>();
const port = self as unknown as { postMessage: (message: unknown, transfer: Transferable[]) => void };
self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  const { id, stream } = data;
  try {
    if (data.kind === "dispose") {
      streams.delete(stream);
      return;
    }
    if (data.kind === "init") {
      const transform = await createTransform(data.format, data.backend);
      streams.set(stream, new BlockAnalyzer(data.format, transform));
      port.postMessage({ id, result: transform.backend }, []);
      return;
    }
    const analyzer = streams.get(stream);
    if (!analyzer) throw new Error("分析会话已关闭");
    const begin = performance.now();
    const block = analyzer.process(data.samples, data.start);
    port.postMessage({ id, result: { block, ms: performance.now() - begin } }, [
      block.peaks.buffer,
      block.powers!.buffer,
      block.values.buffer,
    ]);
  } catch (error) {
    port.postMessage({ id, error: String(error) }, []);
  }
};
