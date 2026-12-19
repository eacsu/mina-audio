export {
  createAudioSession,
  estimateSessionBytes,
  type AudioSession,
  type SessionOptions,
  type StreamPCM,
} from "./session.js";
export * from "./decode.js";
export { openAudioStream, type FileStream, type FileOptions } from "./file-stream.js";

export { PeakIndex } from "./peak-index.js";
export { MicrophoneCapture, type MicrophoneOptions } from "./microphone.js";
export type { CapturePacket } from "./packetizer.js";
