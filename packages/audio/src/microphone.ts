import { Packetizer, type CapturePacket } from "./packetizer.js";
import type { PCMFrame } from "./history.js";
import { createAudioSession, type AudioSession } from "./session.js";

export interface MicrophoneOptions {
  outputSampleRate?: number;
  channels?: 1;
  format?: "float32" | "pcm16";
  packetSamples?: number;
  onPacket?: (packet: CapturePacket) => void;
  workletURL?: string | URL;
  onFrame?: (frame: PCMFrame) => void;
  onError?: (error: Error) => void;
}

export class MicrophoneCapture {
  private control?: (command: string) => Promise<void>;
  private finishing?: Promise<void>;
  private suspended = false;
  get paused() {
    return this.suspended;
  }
  pause() {
    return this.command("pause");
  }
  resume() {
    return this.command("resume");
  }
  flush() {
    return this.command("flush");
  }
  private command(name: string) {
    if (!this.control || this.finishing) return Promise.reject(new Error("采集未就绪"));
    return this.control(name);
  }
  stopAndFlush() {
    const release = this.release;
    if (!this.control) {
      this.stop();
      return Promise.resolve();
    }
    return (this.finishing ??= this.control("stop").finally(() => {
      if (this.release === release) this.stop();
    }));
  }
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
    this.control = undefined;
    this.finishing = undefined;
    this.suspended = false;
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
    const requests = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
    const release = () => {
      for (const waiter of requests.values()) waiter.reject(new DOMException("采集已取消", "AbortError"));
      requests.clear();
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
      const rate = this.options.outputSampleRate ?? context.sampleRate;
      const packets =
        this.options.onPacket &&
        new Packetizer(
          context.sampleRate,
          rate,
          this.options.packetSamples ?? Math.max(1, Math.round(rate / 50)),
          this.options.format === "pcm16",
          this.options.onPacket,
        );
      let serial = 0;
      this.control = (command) =>
        new Promise((resolve, reject) => {
          requests.set(++serial, { resolve, reject });
          node!.port.postMessage({ command, id: serial });
        });
      node.port.onmessage = ({ data }: MessageEvent<PCMFrame | { command: string; id: number }>) => {
        if (this.release !== release) return;
        try {
          if ("command" in data) {
            if (data.command === "stop") packets?.push(new Float32Array(), true);
            if (data.command === "flush") packets?.push(new Float32Array(), false, true);
            if (data.command === "pause" || data.command === "resume")
              this.suspended = data.command === "pause";
            requests.get(data.id)?.resolve();
            requests.delete(data.id);
            return;
          }
          packets?.push(data.samples);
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
