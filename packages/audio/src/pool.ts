import { BlockAnalyzer, type SpectrumBlock } from "./analyzer.js";
import type { AudioFormat } from "./format.js";
import { createTransform, type Backend } from "./wasm.js";

type Job =
  | { kind: "init"; format: AudioFormat; backend: Backend }
  | { kind: "process"; samples: Float32Array; start: number }
  | { kind: "dispose" };
export type WorkerRequest = Job & { id: number; stream: number };
interface Analysis {
  block: SpectrumBlock;
  ms: number;
}
export interface AnalyzerPort {
  backend: "js" | "wasm";
  process(samples: Float32Array, start: number): Promise<Analysis>;
  dispose(): void;
}
let serial = 0;
const pool = new Set<Slot>();
class Slot {
  readonly worker = new Worker(new URL("./analysis-worker.js", import.meta.url), { type: "module" });
  clients = 0;
  private failure?: Error;
  private waiting = new Map<
    number,
    { resolve: (value: any) => void; reject: (error: Error) => void; stream: number }
  >();
  constructor() {
    this.worker.onmessage = ({ data }) => {
      const pending = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if (data.error) pending?.reject(new Error(data.error));
      else pending?.resolve(data.result);
    };
    this.worker.onerror = (event) => {
      event.preventDefault();
      this.failure = new Error(event.message || "无法启动分析 Worker");
      for (const pending of this.waiting.values()) pending.reject(this.failure);
      this.waiting.clear();
      pool.delete(this);
      this.worker.terminate();
    };
  }
  send<T>(stream: number, job: Job): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++serial;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject, stream });
      try {
        this.worker.postMessage({ ...job, id, stream }, job.kind === "process" ? [job.samples.buffer] : []);
      } catch (error) {
        this.waiting.delete(id);
        reject(error);
      }
    });
  }
  release(stream: number) {
    for (const [id, pending] of this.waiting) {
      if (pending.stream === stream) {
        this.waiting.delete(id);
        pending.reject(new DOMException("会话已关闭", "AbortError"));
      }
    }
    if (--this.clients === 0) {
      this.worker.terminate();
      pool.delete(this);
    } else this.worker.postMessage({ stream, kind: "dispose" });
  }
}
export async function openAnalyzer(
  format: AudioFormat,
  backend: Backend,
  worker: boolean,
): Promise<AnalyzerPort> {
  if (worker && typeof Worker !== "undefined") {
    const stream = ++serial;
    let slot: Slot | undefined;
    try {
      slot =
        pool.size < Math.min(4, navigator.hardwareConcurrency || 2)
          ? new Slot()
          : [...pool].sort((a, b) => a.clients - b.clients)[0];
      pool.add(slot);
      const active = slot;
      active.clients++;
      const actual = await active.send<"js" | "wasm">(stream, { kind: "init", format, backend });
      return {
        backend: actual,
        process: (samples, start) => active.send(stream, { kind: "process", samples, start }),
        dispose: () => active.release(stream),
      };
    } catch (error) {
      slot?.release(stream);
      if (backend === "wasm") throw error;
    }
  }
  const transform = await createTransform(format, backend);
  const analyzer = new BlockAnalyzer(format, transform);
  return {
    backend: transform.backend,
    async process(samples, start) {
      const begin = performance.now();
      return { block: analyzer.process(samples, start), ms: performance.now() - begin };
    },
    dispose() {},
  };
}
