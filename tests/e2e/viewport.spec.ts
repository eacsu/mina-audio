import { test, expect } from "@playwright/test";

test("总览拖动出界定位起点，拉伸保留窗口内的播放头，滚轮按区域缩放", async ({ page }) => {
  await page.goto("/#lab");
  const axis = page.locator(".ma-axis span");
  const overview = page.locator(".ma-overview");
  await expect(axis.last()).toHaveText("10 s");
  await expect(page.locator(".ma-legend")).toHaveCount(0);
  const box = (await overview.boundingBox())!;
  const move = (x: number) => page.mouse.move(box.x + box.width * x, box.y + box.height / 2);
  await move(0.16);
  await page.mouse.down();
  await move(0.5);
  await page.mouse.up();
  await expect(axis.first()).not.toHaveText("0 s");
  const position = page.getByLabel("播放位置");
  const target = Number(await position.inputValue());
  expect(target).toBeCloseTo(parseFloat(await axis.first().innerText()), 1);
  await overview.locator('[data-edge="right"]').hover();
  await page.mouse.down();
  await move(0.8);
  await page.mouse.up();
  await expect.poll(async () => parseFloat(await axis.last().innerText())).toBeGreaterThan(23);
  expect(Number(await position.inputValue())).toBe(target);
  await position.fill("0");
  await overview.press("Home");
  await expect(axis.last()).toHaveText("10 s");
  const wave = page.locator(".ma-track canvas").first();
  const spec = page.locator("canvas.ma-spec");
  const amp = page.locator(".ma-y span").first();
  const freq = page.locator(".ma-y .ma-spec span").first();
  const max = await freq.innerText();
  await spec.hover();
  await page.mouse.wheel(0, -150);
  await expect(axis.last()).not.toHaveText("10 s");
  const end = await axis.last().innerText();
  await page.keyboard.down("Control");
  await wave.hover();
  await page.mouse.wheel(0, -150);
  await expect(amp).not.toHaveText("+1");
  await expect(freq).toHaveText(max);
  const gain = await amp.innerText();
  await spec.hover();
  await page.mouse.wheel(0, -150);
  await page.keyboard.up("Control");
  await expect(freq).not.toHaveText(max);
  await expect(amp).toHaveText(gain);
  await expect(axis.last()).toHaveText(end);
  await spec.dblclick();
  await expect(freq).toHaveText(max);
  await expect(amp).toHaveText(gain);
  await wave.dblclick();
  await expect(amp).toHaveText("+1");
});
test("点击长文件远端立即定位，按需加载该窗口，保持暂停", async ({ page }) => {
  await page.goto("/#stream");
  const info = page.locator(".window-info");
  await expect(info).toContainText("2.0 s · 共 152.7 s");
  const canvas = page.locator(".ma-overview canvas");
  const hasPeaks = () =>
    canvas.evaluate((el: HTMLCanvasElement) => {
      const data = el.getContext("2d")!.getImageData(Math.floor(el.width * 0.74), 0, 5, el.height).data;
      return data.some((v) => v !== 0);
    });
  await expect.poll(hasPeaks).toBe(false);
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + 0.75 * box.width, box.y + box.height / 2);
  await expect.poll(hasPeaks).toBe(true);
  await expect(info).not.toContainText("0.0 – 2.0 s");
  await expect
    .poll(async () => Number(await page.getByLabel("播放位置").inputValue()))
    .toBeCloseTo(152.7 * 0.75, 0);
  await expect(page.locator(".ma-play")).toHaveAccessibleName("继续播放");
  expect(parseFloat(await page.locator(".ma-axis span").first().innerText())).toBeCloseTo(
    152.7 * 0.75 - 5,
    0,
  );
});

test("播放头到达右边缘后连续滚动，完整显示到文件末尾", async ({ page }) => {
  await page.goto("/#lab");
  const slider = page.getByLabel("播放位置");
  const axis = page.locator(".ma-axis span");
  await slider.fill("7");
  await expect(axis.first()).toHaveText("0 s");
  await slider.fill("9.8");
  await expect(axis.first()).toHaveText("0 s");
  await page.keyboard.press("Space");
  await expect.poll(async () => parseFloat(await axis.first().innerText())).toBeGreaterThan(0.2);
  await page.keyboard.press("Space");
  const track = (await page.locator(".ma-track").boundingBox())!;
  const head = (await page.locator(".ma-track .ma-head").boundingBox())!;
  expect(head.x + head.width).toBeCloseTo(track.x + track.width, 1);
  await slider.fill("12");
  await expect(axis.first()).toHaveText("2 s");
  await expect(axis.last()).toHaveText("12 s");
  await slider.fill("30.3");
  await page.keyboard.press("Space");
  await expect(page.locator(".ma-play")).toHaveAccessibleName("继续播放");
  await expect(axis.last()).toHaveText("30.54 s");
});

test("定位后从新窗口起点播放，拉伸移出播放头时才重新定位", async ({ page }) => {
  await page.goto("/#files");
  const overview = page.locator(".ma-overview");
  const box = (await overview.boundingBox())!;
  const x = (v: number) => box.x + v * box.width;
  const y = box.y + box.height / 2;
  await page.mouse.click(x(0.5), y);
  const axis = page.locator(".ma-axis span").first();
  const time = () => page.getByLabel("播放位置").inputValue().then(Number);
  expect(await time()).toBeCloseTo(15.27, 0);
  await overview.locator('[data-edge="left"]').hover();
  await page.mouse.down();
  await page.mouse.move(x(0.55), y);
  await page.mouse.up();
  const start = parseFloat(await axis.innerText());
  expect(start).toBeCloseTo(16.8, 0);
  expect(await time()).toBeCloseTo(start, 1);
  await page.keyboard.press("Space");
  await expect.poll(time).toBeGreaterThan(start + 0.15);
  expect(parseFloat(await axis.innerText())).toBe(start);
  await page.mouse.click(x(0.25), y);
  await expect.poll(time).toBeLessThan(9);
  await expect(page.locator("audio")).toHaveJSProperty("paused", false);
});

test("窗口内连续定位不改变总览，已缓存光标更新 P95 小于 50ms", async ({ page }) => {
  await page.goto("/#files");
  const overview = page.locator(".ma-overview");
  await overview.scrollIntoViewIfNeeded();
  const box = (await overview.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.55, box.y + 12);
  const mask = page.locator(".ma-mask");
  const before = await mask.getAttribute("style");
  const axis = page.locator(".ma-axis");
  const labels = await axis.innerText();
  const track = page.locator(".ma-track");
  await track.scrollIntoViewIfNeeded();
  await track.evaluate((el) => {
    const head = el.querySelector(".ma-head")!;
    const timings: number[] = [];
    let start = 0;
    el.addEventListener(
      "pointerup",
      () => {
        start = performance.now();
      },
      { capture: true },
    );
    new MutationObserver(() => {
      if (start) {
        timings.push(performance.now() - start);
        start = 0;
      }
    }).observe(head, { attributes: true, attributeFilter: ["style"] });
    Object.assign(el, { timings });
  });
  const rect = (await track.boundingBox())!;
  for (let i = 0; i < 30; i++) {
    const ratio = [0.14, 0.83, 0.32, 0.91, 0.64][i % 5];
    await page.mouse.click(rect.x + rect.width * ratio, rect.y + (i % 2 ? rect.height - 40 : 30));
    await expect(mask).toHaveAttribute("style", before!);
    const head = (await track.locator(".ma-head").boundingBox())!;
    expect(Math.abs(head.x + head.width / 2 - rect.x - rect.width * ratio)).toBeLessThan(2);
  }
  expect(await axis.innerText()).toBe(labels);
  const times = await track.evaluate((el) => (el as HTMLElement & { timings: number[] }).timings);
  expect(times).toHaveLength(30);
  const p95 = times.sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1];
  console.log("pointerup → playhead DOM P95 (ms)", p95.toFixed(2));
  expect(p95).toBeLessThan(50);
});

test("滚动时原地按住松开只定位，回到窗口内后停止滚动", async ({ page }) => {
  await page.goto("/#lab");
  await page.getByLabel("播放位置").fill("13");
  const track = page.locator(".ma-track");
  await track.scrollIntoViewIfNeeded();
  const rect = (await track.boundingBox())!;
  await page.keyboard.press("Space");
  await expect(page.locator(".ma-play")).toHaveAccessibleName("暂停");
  await page.mouse.move(rect.x + rect.width * 0.3, rect.y + 30);
  await page.mouse.down();
  await page.waitForTimeout(200);
  await page.mouse.up();
  await expect(page.locator(".ma-region")).toHaveCount(0);
  const mask = page.locator(".ma-mask");
  const after = await mask.getAttribute("style");
  await page.waitForTimeout(250);
  await expect(mask).toHaveAttribute("style", after!);
  await expect(page.locator(".ma-play")).toHaveAccessibleName("暂停");
  const head = (await track.locator(".ma-head").boundingBox())!;
  expect((head.x - rect.x) / rect.width).toBeCloseTo(0.33, 1);
});

test("双击语谱图只执行一次媒体定位并复位纵轴", async ({ page }) => {
  await page.goto("/#files");
  await page.locator(".ma-play").click();
  await expect(page.locator(".ma-play")).toHaveAccessibleName("暂停");
  await page.locator(".ma-play").click();
  const audio = page.locator("audio");
  await audio.evaluate((el) => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime")!;
    el.dataset.seeks = "0";
    Object.defineProperty(el, "currentTime", {
      get: descriptor.get,
      set(t) {
        el.dataset.seeks = String(Number(el.dataset.seeks) + 1);
        descriptor.set!.call(el, t);
      },
    });
  });
  const spec = page.locator("canvas.ma-spec");
  const freq = page.locator(".ma-y .ma-spec span").first();
  const max = await freq.innerText();
  await spec.hover();
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -150);
  await page.keyboard.up("Control");
  await expect(freq).not.toHaveText(max);
  await spec.dblclick();
  await expect(freq).toHaveText(max);
  await expect(audio).toHaveAttribute("data-seeks", "1");
});

test("窗口包含播放头时，拖动中和松手后仅改变光标相对位置", async ({ page }) => {
  await page.goto("/#files");
  const overview = page.locator(".ma-overview");
  await overview.scrollIntoViewIfNeeded();
  const box = (await overview.boundingBox())!;
  const position = page.getByLabel("播放位置");
  await position.fill("5");
  const track = (await page.locator(".ma-track").boundingBox())!;
  const head = page.locator(".ma-track .ma-head");
  const relative = async () => {
    const r = (await head.boundingBox())!;
    return (r.x + r.width / 2 - track.x) / track.width;
  };
  const move = (seconds: number) =>
    page.mouse.move(box.x + (box.width * seconds) / 30.536, box.y + box.height / 2);
  expect(await relative()).toBeCloseTo(0.5, 2);
  await move(4);
  await page.mouse.down();
  await move(6);
  await expect.poll(relative).toBeCloseTo(0.3, 1);
  await expect(position).toHaveValue("5");
  await page.mouse.up();
  await expect(position).toHaveValue("5");
  expect(await relative()).toBeCloseTo(0.3, 1);
  await page.keyboard.press("Space");
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(5.1);
  await move(6);
  await page.mouse.down();
  await move(5);
  await page.mouse.up();
  await expect(page.locator("audio")).toHaveJSProperty("paused", false);
  expect(Number(await position.inputValue())).toBeGreaterThan(5);
});
