import { decodeAudioStream, type FileSource } from "./decode.js";
let chunks: ReturnType<typeof decodeAudioStream>;
const port = self as unknown as { postMessage: (data: unknown, transfer: Transferable[]) => void };
self.onmessage = async ({ data }: MessageEvent<{ source?: FileSource; startAt?: number }>) => {
  try {
    if (data.source !== undefined) chunks = decodeAudioStream(data.source, undefined, data.startAt);
    const { value } = await chunks.next();
    port.postMessage({ value }, value?.channels.map((c: Float32Array) => c.buffer) ?? []);
  } catch (error) {
    port.postMessage({ error: String(error) }, []);
  }
};
