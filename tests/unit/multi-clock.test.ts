import { it, expect, vi } from "vitest";
import { MultiClock, missing } from "../../packages/audio/src/multi-clock";
import { createAudioSession } from "../../packages/audio/src/session";
it("三轨共享采样时间轴，切换只调增益，不重排音源", async () => {
  const starts: number[] = [];
  const ramp = vi.fn();
  class Context {
    currentTime = 5;
    createGain() {
      return { connect() {}, gain: { value: 0, cancelAndHoldAtTime() {}, linearRampToValueAtTime: ramp } };
    }
    createBufferSource() {
      return {
        connect() {},
        disconnect() {},
        start(t: number) {
          starts.push(t);
        },
        stop() {},
      };
    }
    createBuffer() {
      return { getChannelData: () => new Float32Array(48000) };
    }
    resume() {}
    close() {}
  }
  vi.stubGlobal("AudioContext", Context);
  const clock = new MultiClock(3, 0);
  const voices = await Promise.all(
    [16000, 24000, 48000].map(async (sampleRate) => {
      const session = await createAudioSession({ sampleRate, backend: "js", seconds: 1 });
      await session.append(new Int16Array(sampleRate / 5));
      return { session, offset: 0 };
    }),
  );
  try {
    await clock.unlock();
    clock.anchor(0);
    clock.schedule(voices, 0, 0.1);
    clock.select(1);
    clock.select(2);
    expect(new Set(starts).size).toBe(1);
    expect(starts.length).toBe(3);
    expect(ramp).toHaveBeenCalledTimes(6);
    expect(missing(voices[0], 0, 1)).toEqual([{ start: 0.2, end: 1 }]);
  } finally {
    clock.dispose();
    voices.forEach((v) => v.session.dispose());
    vi.unstubAllGlobals();
  }
});
