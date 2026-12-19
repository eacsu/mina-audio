import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { wav, rate } from "../../apps/showcase/src/signals";

async function choose(page: Page, label: string, option: string) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
const frame = (page: Page) =>
  page
    .locator("canvas.ma-spec")
    .first()
    .evaluate((el: HTMLCanvasElement) => el.toDataURL());
test("实验室切换显示参数不重算，切换 FFT 和 JS 后端后可试听", async ({ page }, info) => {
  await page.goto("/");
  const mobile = info.project.name === "mobile";
  await expect(page.locator(".song-title")).toContainText("斯卡布罗集市");
  await expect(page.locator(".telemetry")).toContainText("Wasm SIMD");
  if (mobile) await page.getByRole("button", { name: "分析参数" }).click();
  const clock = await page.locator(".telemetry").innerText();
  const before = await frame(page);
  await choose(page, "色带", "灰阶");
  await expect.poll(() => frame(page)).not.toEqual(before);
  expect(await page.locator(".telemetry").innerText()).toBe(clock);
  await choose(page, "频率轴", "分段对数");
  await choose(page, "FFT 点数", "2048");
  await choose(page, "计算后端", "JavaScript");
  await expect(page.locator(".telemetry")).toContainText("JavaScript");
  await expect(page.locator(".telemetry")).toContainText("11.72");
  if (mobile) await page.getByRole("button", { name: "关闭抽屉" }).click();
  const canvas = page.locator("canvas.ma-spec");
  // Wait for the closing drawer to release pointer events before starting a drag.
  await canvas.hover();
  await expect(page.locator(".ma-track output")).toContainText("Hz");
  const box = (await canvas.boundingBox())!;
  const move = (x: number) => page.mouse.move(box.x + box.width * x, box.y + 10);
  await move(0.2);
  await page.mouse.down();
  await move(0.3);
  await page.mouse.up();
  await page.getByRole("button", { name: "试听选区" }).click();
  await expect(page.getByRole("button", { name: "继续播放" })).toBeVisible();
  expect(Number(await page.getByLabel("播放位置").inputValue())).toBeCloseTo(10 * 0.3, 0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test("总时长固定，缓存随播放扩展，暂停停止预读，替换文件释放解码器", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/#stream");
  const info = page.locator(".window-info");
  await expect(info).toContainText("2.0 s · 共 152.7 s");
  const before = await frame(page);
  await page.getByRole("button", { name: "播放", exact: true }).click();
  const progress = page.getByLabel("播放位置");
  await expect(progress).toHaveAttribute("min", "0");
  await expect(progress).toHaveAttribute("max", /^152\.6/);
  await expect(info).not.toContainText("0.0 – 2.0 s");
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  await expect.poll(() => frame(page)).not.toEqual(before);
  await page.waitForTimeout(150);
  const limit = await progress.getAttribute("max");
  const cached = await info.textContent();
  await page.waitForTimeout(550);
  expect(await progress.getAttribute("max")).toBe(limit);
  expect(await info.textContent()).toBe(cached);
  await progress.fill("1.4");
  const upload = page.locator("input[type=file]");
  await upload.setInputFiles({ name: "bad.wav", mimeType: "audio/wav", buffer: Buffer.of(1, 2, 3) });
  await expect(page.getByRole("alert")).toBeVisible();
  await upload.setInputFiles({
    name: "short.wav",
    mimeType: "audio/wav",
    buffer: Buffer.from(await wav(new Float32Array(rate)).arrayBuffer()),
  });
  await expect(info).toContainText("已读完");
  await expect(progress).toHaveAttribute("max", "1");
  expect(errors).toEqual([]);
});

test("底部全长进度条按需跳转，播放状态随跳转保留，连续定位以最后一次为准", async ({ page }) => {
  await page.goto("/#stream");
  const progress = page.getByLabel("播放位置");
  const info = page.locator(".window-info");
  await expect(info).toContainText("2.0 s · 共 152.7 s");
  const duration = await progress.getAttribute("max");
  await progress.fill("100");
  await expect(info).toContainText("95.0 – 105.");
  await expect(page.locator(".ma-play")).toHaveAccessibleName("继续播放");
  await expect(page.locator(".ma-axis span").first()).toHaveText("95 s");
  await page.keyboard.press("Space");
  await expect.poll(async () => Number(await progress.inputValue())).toBeGreaterThan(100.1);
  await progress.fill("30");
  await progress.fill("75");
  await expect(info).toContainText("70.0 – ");
  await expect.poll(async () => Number(await progress.inputValue())).toBeGreaterThan(75.1);
  await expect(page.locator(".ma-play")).toHaveAccessibleName("暂停");
  await expect(progress).toHaveAttribute("min", "0");
  expect(await progress.getAttribute("max")).toBe(duration);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("聚焦八路、摘要隔离、双轨切换与性能对比", async ({ page }, info) => {
  await page.goto("/#monitor");
  const volume = page.getByRole("button", { name: "音量", exact: true });
  await volume.click({ button: "right" });
  if (info.project.name === "desktop") {
    await expect(page.locator("canvas")).toHaveCount(18);
    await page.getByRole("button", { name: "聚焦 CH 04" }).click();
  } else {
    await choose(page, "聚焦声道", "CH 04 · -12 st · 1.1×");
    await expect(page.locator("canvas")).toHaveCount(2);
  }
  await expect(page.getByRole("status")).toContainText("CH 04 · -12 st · 1.1×");
  await expect(volume).toHaveAttribute("aria-description", "已静音");
  await page.goto("/#summary");
  await expect(page.locator("canvas")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "开始试听" })).toHaveCount(0);
  await page.goto("/#compare");
  await expect(page.locator("canvas")).toHaveCount(5);
  await page.getByLabel("播放位置").fill("1.5");
  await page.getByRole("button", { name: "B · −6 dB" }).click();
  await expect(page.getByLabel("播放位置")).toHaveValue("1.5");
  await page.goto("/#performance");
  await page.getByText("运行本机测试").click();
  await expect(page.getByRole("status")).toContainText("Wasm SIMD");
});

for (const format of ["flac", "mp3"]) {
  test("分块解码并切换双声道 " + format, async ({ page }) => {
    let buffer: Buffer;
    try {
      buffer = execFileSync("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=duration=4:sample_rate=24000",
        "-ac",
        "2",
        "-f",
        format,
        "pipe:1",
      ]);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return test.skip(true, "需要 FFmpeg 合成压缩音频");
    }
    await page.goto("/#stream");
    await page
      .locator("input[type=file]")
      .setInputFiles({ name: "stereo." + format, mimeType: "audio/" + format, buffer });
    await choose(page, "声道", "声道 2");
    await expect(page.getByRole("combobox", { name: "声道" })).toContainText("声道 2");
    await page.getByRole("button", { name: "播放", exact: true }).click();
    await expect(page.locator(".window-info")).toContainText("已读完", { timeout: 8000 });
    await expect(page.getByRole("button", { name: "继续播放" })).toBeVisible();
    expect(Number(await page.getByLabel("播放位置").inputValue())).toBeCloseTo(4, 0);
  });
}

test("播放时调整预加载，直到结尾不挤掉当前回听窗口", async ({ page }, info) => {
  await page.goto("/#stream");
  const mobile = info.project.name === "mobile";
  const summary = page.locator(".window-info");
  const position = page.getByLabel("播放位置");
  await expect(summary).toContainText("随播放预读 10 秒");
  await page.locator(".ma-play").click();
  const ahead = async () => {
    const end = Number((await summary.innerText()).match(/– ([0-9.]+)/)?.[1]);
    return end - Number(await position.inputValue());
  };
  await expect.poll(ahead).toBeGreaterThan(8);
  expect(await ahead()).toBeLessThan(10.5);
  if (mobile) await page.getByRole("button", { name: "分析参数" }).click();
  await choose(page, "预加载时长", "30 秒");
  await expect.poll(ahead).toBeGreaterThan(28);
  await choose(page, "预加载时长", "直到结尾");
  await expect(page.getByText(/会占用更多内存/)).toBeVisible();
  if (mobile) await page.getByRole("button", { name: "关闭抽屉" }).click();
  await expect(summary).toContainText("0.0 – 152.7 s · 共 152.7 s · 已读完", { timeout: 10000 });
  await expect(page.locator(".ma-play")).toHaveAccessibleName("暂停");
  const time = Number(await position.inputValue());
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(time + 0.15);
  await position.fill("110");
  await expect(summary).toContainText("152.7 s · 共 152.7 s · 已读完");
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(110.1);
  await expect(page.getByRole("alert")).toHaveCount(0);
});
