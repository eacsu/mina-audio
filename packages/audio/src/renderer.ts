import { themePalette } from "./palettes.js";
import { speechAxis } from "./format.js";
import {
  frequencyAtPosition,
  binCount,
  toDB,
  frequencyPosition,
  type Scale,
  type AudioView,
  type AudioHistory,
} from "./core.js";
export interface DisplayOptions {
  scale?: Scale;
  amplitudeScale?: number;
  minHz?: number;
  maxHz?: number;
  minDB?: number;
  maxDB?: number;
  /** CSS hex colours, from quiet to loud. */
  palette?: readonly string[];
  pixelRatio?: number;
}
function mapping(rate: number, options: DisplayOptions) {
  const { scale = "speech", minHz = 0, maxHz = rate / 2 } = options;
  if (!(minHz >= 0 && maxHz > minHz && maxHz <= rate / 2))
    throw new RangeError("频率范围应在零和奈奎斯特频率之间");
  if (scale === "speech") return speechAxis(minHz, maxHz);
  const from = frequencyPosition(minHz, rate / 2, scale);
  const to = frequencyPosition(maxHz, rate / 2, scale);
  return {
    position: (hz: number) => (frequencyPosition(hz, rate / 2, scale) - from) / (to - from),
    frequency: (p: number) => frequencyAtPosition(from + (to - from) * p, rate / 2, scale),
  };
}
export function frequencyAxis(rate: number, options: DisplayOptions) {
  const axis = mapping(rate, options);
  return (y: number) => axis.frequency(1 - y);
}
export function frequencyTicks(rate: number, options: DisplayOptions, height: number) {
  const axis = mapping(rate, options);
  const { minHz = 0, maxHz = rate / 2 } = options;
  const ticks = [
    { hz: maxHz, y: 0 },
    { hz: minHz, y: 1 },
  ];
  const candidates = [100, 200, 500, 1000, 2000, 4000, 8000, 16000, 32000];
  for (let unit = 1; unit <= maxHz; unit *= 10) candidates.push(unit, unit * 2, unit * 5);
  for (const hz of candidates) {
    if (hz <= minHz || hz >= maxHz) continue;
    const y = 1 - axis.position(hz);
    if (ticks.every((t) => Math.abs(t.y - y) * height >= (t.y === 0 || t.y === 1 ? 24 : 15)))
      ticks.push({ hz, y });
  }
  return ticks.sort((a, b) => a.y - b.y);
}
export function colorMap(colors: readonly string[]) {
  if (colors.length < 2 || colors.some((c) => !/^#[0-9a-f]{6}$/i.test(c)))
    throw new Error("色带需要至少两个六位十六进制颜色");
  const rgb = colors.map((value) => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)));
  return Array.from({ length: 256 }, (_, i) => {
    const position = (i / 255) * (rgb.length - 1);
    const left = Math.min(rgb.length - 2, Math.floor(position));
    return rgb[left].map((channel, k) =>
      Math.round(channel + (rgb[left + 1][k] - channel) * (position - left)),
    );
  });
}
export type Source = AudioHistory | AudioView;
/** Keep raster pixels tied to sample time. Rebuild only the visible interval on resize or seek. */
export function raster(
  canvas: HTMLCanvasElement,
  source: Source,
  kind: "wave" | "spectrum",
  options: DisplayOptions,
) {
  const ctx = canvas.getContext("2d")!;
  const { minDB = -100, maxDB = 0, palette = themePalette(canvas) } = options;
  if (!(maxDB > minDB)) throw new RangeError("分贝上限必须大于下限");
  const colors = colorMap(palette);
  const paletteBytes = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const index = Math.max(0, Math.min(255, Math.round(((toDB(i) - minDB) * 255) / (maxDB - minDB))));
    paletteBytes.set(colors[index], 4 * i);
    paletteBytes[4 * i + 3] = 255;
  }
  const table = new Uint32Array(paletteBytes.buffer);
  const { sampleRate, fftSize, hop, waveHop } = source.format;
  const axis = frequencyAxis(sampleRate, options);
  let lastGain = 1;
  let fill = "",
    generation = -1;
  let previous = NaN,
    lastEnd = NaN,
    lastStart = NaN,
    span = 0,
    version = -1;
  let bins: Uint32Array;
  let image: ImageData;
  let pixels: Uint32Array;
  let strength: Uint8Array;
  return (start: number, end: number) => {
    const ratio = Math.max(0.5, Math.min(2, options.pixelRatio ?? window.devicePixelRatio ?? 1));
    const w = Math.round(canvas.clientWidth * ratio),
      h = Math.round(canvas.clientHeight * ratio);
    if (!w || !h || !(end > start)) return;
    if (w !== canvas.width || h !== canvas.height || !bins) {
      canvas.width = w;
      canvas.height = h;
      bins = Uint32Array.from({ length: h + 1 }, (_, i) =>
        Math.min(binCount(source.format) - 1, Math.round((axis(i / h) * fftSize) / sampleRate)),
      );
      previous = NaN;
    }
    const duration = end - start;
    const step = duration / w;
    const tick = Math.round(end / step);

    const live = "view" in source;
    if (kind === "wave") {
      const color = getComputedStyle(canvas).color;
      if (fill !== color || lastGain !== (options.amplitudeScale ?? 1)) {
        lastGain = options.amplitudeScale ?? 1;
        fill = color;
        previous = NaN;
      }
    }
    if (live && generation !== source.generation) {
      generation = source.generation;
      previous = NaN;
    }
    const changed = live && source.version !== version;
    const shift = tick - previous;
    if (!changed && shift === 0 && Math.abs(span - duration) < 1e-6) return;
    const incremental =
      shift >= 0 &&
      shift < w &&
      Math.abs(span - duration) < 1e-6 &&
      (!live || (version <= source.version && !(source.start > lastStart && source.start > start + step)));
    const tail = Math.ceil((fftSize + Math.max(hop, waveHop)) / sampleRate / step) + 2;
    // A prefetched file can extend in the middle of a fixed viewport.
    const firstNew = changed ? Math.floor((lastEnd - start) / step) : w;
    const left = incremental ? Math.max(0, Math.min(w - shift, firstNew) - tail) : 0;
    if (left && shift) {
      // Replace transparent pixels, too, so gaps and peaks leave no ghost image.
      ctx.globalCompositeOperation = "copy";
      ctx.drawImage(canvas, -shift, 0);
      ctx.globalCompositeOperation = "source-over";
    }
    ctx.clearRect(left, 0, w - left, h);
    previous = tick;
    lastEnd = source.end;
    lastStart = source.start;
    span = duration;
    const offset = (tick - w) * step;
    const data = live ? source.range(offset + left * step, tick * step, step, kind) : source;
    if (live) version = source.version;
    const x = (time: number) => Math.floor((time - offset) / step);
    if (kind === "wave") {
      const gain = options.amplitudeScale ?? 1;
      ctx.fillStyle = fill;
      for (
        let index = live ? 0 : firstVisible(data.peaks, offset + left * step);
        index < data.peaks.length;
        index++
      ) {
        const p = data.peaks[index];
        if (p.time - p.duration / 2 > end + step) break;
        const l = Math.max(left, x(p.time - p.duration / 2)),
          r = x(p.time + p.duration / 2);
        if (r < l || l >= w) continue;
        ctx.fillRect(
          l,
          ((1 - p.high * gain) * h) / 2,
          Math.max(1, r - l),
          Math.max(ratio, ((p.high - p.low) * gain * h) / 2),
        );
      }
      return;
    }
    const width = w - left;
    if (!image || image.width !== width || image.height !== h) {
      image = ctx.createImageData(width, h);
      pixels = new Uint32Array(image.data.buffer);
      strength = new Uint8Array(width * h);
    } else {
      pixels.fill(0);
      strength.fill(0);
    }
    for (
      let index = live ? 0 : firstVisible(data.spectra, offset + left * step);
      index < data.spectra.length;
      index++
    ) {
      const frame = data.spectra[index];
      if (frame.time - frame.duration / 2 > end + step) break;
      const l = Math.max(left, x(frame.time - frame.duration / 2)),
        r = Math.min(w, x(frame.time + frame.duration / 2));
      if (r < l || l >= w) continue;
      for (let y = 0; y < h; y++) {
        let value = 0;
        for (let j = bins[y + 1]; j <= bins[y]; j++) value = Math.max(value, frame.values[j]);
        for (let i = l; i < Math.max(l + 1, r); i++) {
          const k = y * (w - left) + i - left;
          if (value < strength[k]) continue;
          strength[k] = value;
          pixels[k] = table[value];
        }
      }
    }
    ctx.putImageData(image, left, 0);
  };
}

/** Solve in scale coordinates. Speech's knee depends on BOTH visible endpoints,
 * so the ordinary affine cursor formula alone drifts when crossing 100 Hz. */
export function zoomFrequency(
  rate: number,
  fftSize: number,
  options: DisplayOptions,
  y: number,
  factor: number,
): [number, number] {
  const { scale = "speech", minHz = 0, maxHz = rate / 2 } = options;
  const anchor = frequencyAxis(rate, options)(y);
  const domain = mapping(rate, { scale: scale === "speech" ? "log" : scale });
  const width = Math.min(1, (domain.position(maxHz) - domain.position(minHz)) * factor);
  const n = rate / 2;
  const hz = (p: number) => Math.max(0, Math.min(n, domain.frequency(p)));
  let low = 0,
    high = 1 - width;
  for (let i = 0; i < 36; i++) {
    const left = (low + high) / 2;
    const min = hz(left),
      max = hz(left + width);
    if (max <= min) break;
    const cursor = mapping(rate, { scale, minHz: min, maxHz: max }).frequency(1 - y);
    if (cursor < anchor) low = left;
    else high = left;
  }
  let a = Math.round(hz(low)),
    b = Math.min(n, Math.round(hz(low + width)));
  const bin = Math.ceil(rate / fftSize);
  if (b - a < bin) {
    a = Math.max(0, Math.min(n - bin, Math.round(anchor - (1 - y) * bin)));
    b = a + bin;
  }
  return [a, b];
}

// AudioView rows are chronological. Include the boundary pixel shared with the previous row.
function firstVisible(rows: readonly { time: number; duration: number }[], t: number) {
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const row = rows[mid];
    if (row.time + row.duration / 2 < t) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}
