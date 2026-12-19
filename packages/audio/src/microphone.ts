import type { PCMFrame } from "./history.js";
import { createAudioSession, type AudioSession } from "./session.js";

export interface MicrophoneOptions {
  workletURL?: string | URL;
  onFrame?: (frame: PCMFrame) => void;
  onError?: (error: Error) => void;
}

export class MicrophoneCapture {
  private release?: () => void;
  private current?: AudioSession;
  private settings?: MediaTrackSettings;
  constructor(private options: MicrophoneOptions = {}) {}

  get session() {
    return this.current;
  }
  get trackSettings() {
    return this.settings;
  }
  get active() {
    return !!this.release;
  }

  async devices() {
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
  }

  /** Stop hardware capture, retaining the ring for local replay. */
  stop() {
    this.release?.();
    this.release = undefined;
  }

  dispose() {
    this.stop();
    this.current?.dispose();
    this.current = undefined;
    this.settings = undefined;
  }

  switchDevice(deviceId: string) {
    return this.start(deviceId);
  }

  async start(deviceId?: string): Promise<AudioSession> {
    this.stop();
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
      throw new Error("请使用受信任的 HTTPS 地址和支持麦克风的浏览器");
    const context = new AudioContext({ latencyHint: "interactive" });
    let stream: MediaStream | undefined;
    let input: MediaStreamAudioSourceNode | undefined;
    let node: AudioWorkletNode | undefined;
    let session: AudioSession | undefined;
    const release = () => {
      if (node) {
        node.port.onmessage = null;
        node.port.close();
        node.disconnect();
      }
      input?.disconnect();
      stream?.getTracks().forEach((track) => track.stop());
      void context.close().catch(() => {});
    };
    this.release = release;
    const check = () => {
      if (this.release !== release) throw new DOMException("采集已取消", "AbortError");
    };
    const fail = (error: Error) => {
      if (this.release !== release) return;
      this.stop();
      this.options.onError?.(error);
    };
    try {
      if (!context.audioWorklet) throw new Error("此浏览器不支持 AudioWorklet 采集");
      await context.resume();
      check();
      stream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          channelCount: { ideal: 1 },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      // getUserMedia can resolve after a cancel or a route change.
      if (this.release !== release) stream.getTracks().forEach((track) => track.stop());
      check();
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState === "ended") throw new Error("麦克风已断开");
      track.onended = () => fail(new Error("麦克风已断开或权限已撤销"));
      await context.audioWorklet.addModule(
        this.options.workletURL ?? new URL("./pcm-worklet.js", import.meta.url),
      );
      check();
      session = await createAudioSession({
        sampleRate: context.sampleRate,
        mode: "live",
        seconds: 120,
        replay: "float32",
      });
      check();
      input = context.createMediaStreamSource(stream);
      node = new AudioWorkletNode(context, "mina-pcm-input", {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 1,
        channelCountMode: "explicit",
      });
      node.onprocessorerror = () => fail(new Error("麦克风音频处理失败"));
      const target = session;
      node.port.onmessage = ({ data }: MessageEvent<PCMFrame>) => {
        if (this.release !== release) return;
        try {
          void target.append(data.samples, data.start).catch(fail);
          this.options.onFrame?.(data);
        } catch (error) {
          fail(error as Error);
        }
      };
      input.connect(node);
      this.current?.dispose();
      this.current = session;
      this.settings = track.getSettings();
      return session;
    } catch (error) {
      if (this.release === release) this.stop();
      session?.dispose();
      throw error;
    }
  }
}
