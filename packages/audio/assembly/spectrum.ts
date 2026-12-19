// All scratch space belongs to this instance. No allocation in the render loop.
export function base(): i32 {
  return (i32(__heap_base) + 15) & ~15;
}

function butterflies(re: i32, im: i32, cos: i32, sin: i32, size: i32): void {
  for (let span = 4; span < size; span *= 2) {
    for (let group = 0; group < size; group += span * 2) {
      let left = group;
      for (; left + 16 <= group + span; left += 16) {
        const right = left + span;
        const k = right - group;
        const c = v128.load(cos + k);
        const s = v128.load(sin + k);
        const a = v128.load(re + right);
        const b = v128.load(im + right);
        const x = f32x4.sub(f32x4.mul(a, c), f32x4.mul(b, s));
        const y = f32x4.add(f32x4.mul(a, s), f32x4.mul(b, c));
        const l = v128.load(re + left);
        const m = v128.load(im + left);
        v128.store(re + right, f32x4.sub(l, x));
        v128.store(im + right, f32x4.sub(m, y));
        v128.store(re + left, f32x4.add(l, x));
        v128.store(im + left, f32x4.add(m, y));
      }
      for (; left < group + span; left += 4) {
        const right = left + span;
        const k = right - group;
        const c = load<f32>(cos + k),
          s = load<f32>(sin + k);
        const a = load<f32>(re + right),
          b = load<f32>(im + right);
        const x = a * c - b * s,
          y = a * s + b * c;
        const l = load<f32>(re + left),
          m = load<f32>(im + left);
        store<f32>(re + right, l - x);
        store<f32>(im + right, m - y);
        store<f32>(re + left, l + x);
        store<f32>(im + left, m + y);
      }
    }
  }
}

export function analyze(n: i32, hop: i32, bins: i32, gain: f32, input: i32, frames: i32, output: i32): void {
  const bytes = n * 4;
  const window = base(),
    reversed = window + bytes,
    cos = reversed + bytes,
    sin = cos + bytes;
  const real = sin + bytes,
    imag = real + bytes;
  for (let frame = 0; frame < frames; frame++) {
    memory.fill(imag, 0, bytes);
    for (let j = 0; j < bytes; j += 4) {
      const dest = load<i32>(reversed + j) * 4;
      store<f32>(real + dest, load<f32>(input + j) * load<f32>(window + j));
    }
    butterflies(real, imag, cos, sin, bytes);
    for (let bin = 0; bin < bins; bin++) {
      const x = load<f32>(real + bin * 4),
        y = load<f32>(imag + bin * 4);
      const factor = bin == 0 || bin == n / 2 ? gain * 0.5 : gain;
      const power = (x * x + y * y) * factor * factor;
      const scaled = 255.0 + 21.25 * Mathf.log10(Mathf.max(power, 1e-12));
      store<u8>(output + bin, u8(Mathf.min(255, Mathf.max(0, f32(scaled) + 0.5))));
    }
    output += bins;
    input += hop * 4;
  }
}
