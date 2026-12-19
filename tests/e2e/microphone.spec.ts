import { test, expect } from "@playwright/test";

test.use({
  launchOptions: {
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  },
});

test("麦克风按需启动，保留原声、切换输入、停止回听与离开释放", async ({ page }) => {
  await page.addInitScript(() => {
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const tracks: MediaStreamTrack[] = [];
    Object.assign(window, { tracks });
    navigator.mediaDevices.getUserMedia = async (options) => {
      const stream = await get(options);
      tracks.push(...stream.getAudioTracks());
      return stream;
    };
  });
  const states = () => page.evaluate(() => (window as any).tracks.map((t: MediaStreamTrack) => t.readyState));
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/#live");
  await expect(button("开启麦克风")).toBeVisible();
  expect(await states()).toEqual([]);
  await button("开启麦克风").click();
  const stats = page.locator(".telemetry");
  await expect(stats).toContainText("采集中");
  await expect(stats).toContainText("kHz");
  await expect(stats).toContainText("自动增益、降噪及回声消除已关闭");
  await expect(button("开启麦克风返听")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".ma-overview")).toHaveCount(0);
  await button("电平表").click();
  const meter = page.getByRole("meter", { name: "峰值" });
  await expect.poll(() => meter.evaluate((m: HTMLMeterElement) => m.value)).toBeGreaterThan(-60);
  await expect
    .poll(() =>
      page.locator("canvas.ma-spec").evaluate((c: HTMLCanvasElement) => {
        const ctx = c.getContext("2d")!;
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        return data.some((v, i) => i % 4 === 0 && v !== data[0]);
      }),
    )
    .toBe(true);
  await page.getByRole("combobox", { name: "输入设备" }).click();
  await page.getByRole("option").nth(1).click();
  await expect.poll(states).toEqual(["ended", "live"]);
  await expect(stats).toContainText(/缓存 [1-9]/);
  await button("停止采集").click();
  await expect(stats).toContainText("已停止");
  expect(await states()).toEqual(["ended", "ended"]);
  await page.locator(".ma-play").click();
  await expect.poll(async () => Number(await page.getByLabel("播放位置").inputValue())).toBeGreaterThan(0.05);
  await button("开启麦克风").click();
  await expect(stats).toContainText("采集中");
  await page.goto("/#files");
  await expect.poll(states).toEqual(["ended", "ended", "ended"]);
});

test("拒绝权限后保留示例曲，可以重试", async ({ page }) => {
  await page.addInitScript(() => {
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async () => {
      navigator.mediaDevices.getUserMedia = get;
      throw new DOMException("denied", "NotAllowedError");
    };
  });
  await page.goto("/#live");
  const start = page.getByRole("button", { name: "开启麦克风", exact: true });
  await start.click();
  await expect(page.getByRole("alert")).toContainText("权限被拒绝");
  await expect(page.getByRole("button", { name: "模拟断流" })).toBeVisible();
  await start.click();
  await expect(page.locator(".telemetry")).toContainText("采集中");
  await page.getByRole("button", { name: "返回示例曲" }).click();
  await expect(start).toBeVisible();
});

test("等待授权时取消，迟到的音轨被释放且不覆盖示例", async ({ page }) => {
  await page.addInitScript(() => {
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (options) => {
      const stream = await get(options);
      const track = stream.getAudioTracks()[0];
      document.body.dataset.track = track.readyState;
      await new Promise<void>((resolve) =>
        window.addEventListener("grant-late", () => resolve(), { once: true }),
      );
      setTimeout(() => {
        document.body.dataset.track = track.readyState;
      }, 50);
      return stream;
    };
  });
  await page.goto("/#live");
  await page.getByRole("button", { name: "开启麦克风", exact: true }).click();
  await expect(page.locator("body")).toHaveAttribute("data-track", "live");
  await page.getByRole("button", { name: "取消请求" }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("grant-late")));
  await expect(page.locator("body")).toHaveAttribute("data-track", "ended");
  await expect(page.getByRole("button", { name: "模拟断流" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("采集时可调参数，停止后按原始录音重算并保留定位与选区", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const panel = async (open: boolean) => {
    if (mobile) await button(open ? "分析参数" : "关闭抽屉").click();
  };
  const choose = async (name: string, value: string) => {
    await page.getByRole("combobox", { name, exact: true }).click();
    await page.getByRole("option", { name: value, exact: true }).click();
  };
  const stats = page.locator(".telemetry");
  const raster = () =>
    page.locator("canvas.ma-spec").evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  await page.goto("/#live");
  await button("开启麦克风").click();
  await expect(stats).toContainText("采集中");
  await panel(true);
  await choose("FFT 点数", "2048");
  await panel(false);
  await expect(stats).toContainText(/缓存 [1-9]/);
  await expect(page.locator(".ma-overview")).toHaveCount(0);
  await button("停止采集").click();
  await expect(stats).toContainText("已停止");
  await expect(page.locator(".ma-overview")).toBeVisible();
  const slider = page.getByLabel("播放位置");
  await slider.fill("0.5");
  const track = page.locator(".ma-track");
  await track.scrollIntoViewIfNeeded();
  const b = (await track.boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.25, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.7, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
  const selection = page.getByRole("group", { name: "选区" });
  await expect(selection).toBeVisible();
  const at = await slider.inputValue();
  const duration = await slider.getAttribute("max");
  await expect(page.locator(".ma-plots")).not.toHaveAttribute("aria-busy", "true");
  const before = await raster();
  await panel(true);
  await expect(page.getByRole("combobox", { name: "FFT 点数" })).toContainText("2048");
  await choose("FFT 点数", "512");
  await choose("FFT 点数", "4096");
  await panel(false);
  await expect.poll(async () => (await raster()) !== before).toBe(true);
  await expect(page.locator(".ma-plots")).not.toHaveAttribute("aria-busy", "true");
  await expect(slider).toHaveValue(at);
  expect(await slider.getAttribute("max")).toBe(duration);
  await expect(selection).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(stats).toContainText("已停止");
  await button("试听选区").click();
  await expect.poll(async () => Number(await slider.inputValue())).not.toBe(Number(at));
});
