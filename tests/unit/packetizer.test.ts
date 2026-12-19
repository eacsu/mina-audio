import { it, expect } from "vitest";
import { Packetizer, type CapturePacket } from "../../packages/audio/src/packetizer";
it("PCM16 满幅饱和、尾包及时间戳", () => {
  const packets: CapturePacket[] = [];
  const p = new Packetizer(16000, 16000, 3, true, (v) => packets.push(v));
  p.push(Float32Array.of(-2, 1, 0, 0.5), true);
  expect(packets[0].samples).toEqual(Int16Array.of(-32768, 32767, 0));
  expect(packets[1]).toMatchObject({
    startSample: 3,
    final: true,
    samples: Int16Array.of(16384),
  });
});
it.each([44100, 48000])("跨包 %i → 16k 无漂移且抑制混叠", (rate) => {
  const packets: CapturePacket[] = [];
  const p = new Packetizer(rate, 16000, 1600, false, (v) => packets.push(v));
  const data = Float32Array.from({ length: rate * 2 }, (_, i) => Math.sin((2 * Math.PI * 12000 * i) / rate));
  for (let i = 0; i < data.length; i += 137) p.push(data.subarray(i, i + 137));
  p.push(new Float32Array(), true);
  expect(packets.at(-1)?.startSample).toBe(32000);
  expect(packets[3].samples.every((x) => Math.abs(x) < 0.002)).toBe(true);
});
it("暂停排空保留重采样累计相位，停止时只出现一次结束标记", () => {
  const packets: CapturePacket[] = [];
  const p = new Packetizer(44100, 16000, 1600, true, (v) => packets.push(v));
  p.push(new Float32Array(1880), false, true);
  expect(packets[0].samples.length).toBe(Math.round((1880 * 16000) / 44100));
  p.push(new Float32Array(2530), true);
  expect(packets[1].startSample + packets[1].samples.length).toBe(1600);
  expect(packets.map((p) => p.final)).toEqual([false, true]);
});
