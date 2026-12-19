import { expect, test } from "vitest";
import { trackingWindow, zoomTime } from "../../packages/audio/src/viewport";
import { frequencyAxis, zoomFrequency } from "../../packages/audio/src/renderer";
import { PeakIndex } from "../../packages/audio/src/peak-index";

test("时间缩放固定鼠标位置，平移不越界", () => {
  const bounds = { start: 0, end: 30 };
  const view = zoomTime(bounds, { start: 10, end: 20 }, 0.25, 0.5);
  expect(view).toEqual({ start: 11.25, end: 16.25 });
  expect(zoomTime(bounds, view, 0.25, 1, 10)).toEqual({ start: 25, end: 30 });
  expect(zoomTime(bounds, view, 0.25, 100)).toEqual(bounds);
});
for (const scale of ["speech", "log", "linear", "mel", "hybrid"] as const) {
  test(scale + " 纵轴缩放保持指向频率，最窄一个 FFT 频点", () => {
    const rate = 24000;
    for (const y of [0.25, 0.6, 0.85]) {
      const options = { scale, maxHz: 1200 };
      const [minHz, maxHz] = zoomFrequency(rate, 1024, options, y, 0.7);
      const hz = frequencyAxis(rate, options)(y);
      expect(Math.abs(frequencyAxis(rate, { scale, minHz, maxHz })(y) - hz)).toBeLessThan(3);
      const [a, b] = zoomFrequency(rate, 1024, options, y, 0.0001);
      expect(b - a).toBeGreaterThanOrEqual(rate / 1024);
    }
  });
}
test("总览合并相邻峰值，保留空洞和极值", () => {
  const index = new PeakIndex();
  index.append(
    Array.from({ length: 20000 }, (_, i) => ({
      time: i * 0.004,
      duration: 0.004,
      low: -0.1,
      high: i === 505 ? 1 : 0.1,
    })),
  );
  index.append([{ time: 250, duration: 0.004, low: -1, high: 0.5 }]);
  const peaks = Array.from(index.peaks);
  expect(peaks.length).toBeLessThanOrEqual(8192);
  expect(peaks.some((p) => p.high === 1)).toBe(true);
  expect(peaks.some((p) => p.time > 90 && p.time < 240)).toBe(false);
  expect(peaks.at(-1)?.low).toBe(-1);
});

test("连续跟随保持锚点并在两端夹紧窗口", () => {
  const all = { start: 0, end: 30 };
  expect(trackingWindow(all, 7.5, 10)).toEqual({ start: 0, end: 10 });
  expect(trackingWindow(all, 10, 10)).toEqual({ start: 0, end: 10 });
  expect(trackingWindow(all, 12, 10)).toEqual({ start: 2, end: 12 });
  expect(trackingWindow(all, 12, 10, 0.8)).toEqual({ start: 4, end: 14 });
  expect(trackingWindow(all, 12, 5, 0.6)).toEqual({ start: 9, end: 14 });
  expect(trackingWindow(all, 30, 10)).toEqual({ start: 20, end: 30 });
  expect(trackingWindow({ start: 0, end: 3 }, 2, 10)).toEqual({ start: 0, end: 3 });
});
