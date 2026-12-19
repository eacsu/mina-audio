import { expect, it } from "vitest";
import { MeterMotion } from "../../packages/audio/src/meter-motion";

const quiet = { peakDB: -90, rmsDB: -90 };
const tone = { peakDB: -10, rmsDB: -15 };

it("峰值快速响应并保持，RMS 上升和回落更平缓", () => {
  const m = new MeterMotion(quiet, 0);
  const onset = m.advance(tone, 10);
  expect(onset.peakDB).toBeCloseTo(-10 - 80 / Math.E);
  expect(onset.rmsDB).toBeLessThan(-80);
  m.advance(tone, 1000);
  expect(m.advance(quiet, 1150).peakDB).toBe(-10);
  const tail = m.advance(quiet, 1450);
  expect(tail.peakDB).toBeCloseTo(-90 + 80 / Math.E);
  expect(tail.rmsDB).toBeCloseTo(-90 + 75 / Math.E);
  expect(m.advance(quiet, 7000).settled).toBe(true);
});

it("不同帧率下保持和衰减一致，支持自定义时间常数", () => {
  function read(hz: number) {
    const m = new MeterMotion(tone, 0);
    for (let i = 1; i < hz; i++) m.advance(quiet, (i * 1000) / hz);
    return m.advance(quiet, 1000);
  }
  expect(read(30).peakDB).toBeCloseTo(read(120).peakDB, 6);
  expect(read(60).rmsDB).toBeCloseTo(read(144).rmsDB, 6);
  expect(
    new MeterMotion(tone, 0).advance(quiet, 1, { peakHold: 0, peakRelease: 0, rmsRelease: 0 }),
  ).toMatchObject(quiet);
});
