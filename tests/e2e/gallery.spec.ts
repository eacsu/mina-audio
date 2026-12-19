import { test, expect } from "@playwright/test";
test("主题和布局", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("h1")).toBeVisible();
  const button = page.locator('button[aria-label^="主题偏好"]').first();
  await button.click();
  await expect(page.locator(".gallery")).toHaveAttribute("data-theme", "abyssus");
  await button.click({ button: "right" });
  await expect(button).toHaveAccessibleName(/主题偏好：跟随系统/);
});

test("画廊全目录、画布与音频源", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  for (const [key, selector] of Object.entries({
    spectrogram: ".ma-spec",
    wave: "canvas",
    scope: "canvas",
    meter: "meter",
    mini: ".ma-mini",
    player: "audio",
    preview: "audio",
    files: "canvas",
    live: "canvas",
    summary: "canvas",
  })) {
    await page.goto("/#" + key);
    await expect(page.locator("main " + selector).first()).toBeAttached();
    if (await page.locator("canvas").count())
      await expect
        .poll(() =>
          page
            .locator("canvas")
            .last()
            .evaluate((el: HTMLCanvasElement) =>
              el
                .getContext("2d")!
                .getImageData(0, 0, el.width, el.height)
                .data.some((n) => n > 0),
            ),
        )
        .toBeTruthy();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), { message: key })
      .toBeTruthy();
  }
  expect(errors).toEqual([]);
});
test("语谱读数、缩放与选区", async ({ page }) => {
  await page.goto("/#spectrogram");
  const canvas = page.locator("canvas");
  await canvas.hover();
  await expect(page.locator("output")).toContainText("dBFS");
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.2, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + 10);
  await page.mouse.up();
  await expect(page.locator(".ma-region")).toBeVisible();
  await page.locator(".ma-track").press("+");
  await expect(page.locator(".ma-axis")).toContainText("7.63 s");
  await page.locator(".ma-track").press("Home");
  await expect(page.locator(".ma-region")).toHaveCount(0);
});
test("按需文件试听与进度", async ({ page }) => {
  await page.goto("/#preview");
  const audio = page.locator("audio");
  await expect(audio).not.toHaveAttribute("src", /.+/);
  await expect(page.getByLabel("播放位置")).toHaveAttribute("max", /^30\.53/);
  await page.getByLabel("播放位置").fill("1.5");
  await expect(audio).not.toHaveAttribute("src", /.+/);
  await page.getByRole("button", { name: "播放", exact: true }).click();
  await page.getByRole("button", { name: "暂停", exact: true }).click();
  expect(await audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThanOrEqual(1.49);
  await page.getByLabel("播放位置").fill("2.5");
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeCloseTo(2.5, 1);
});
test("实时暂停绘图与播放相互独立", async ({ page }) => {
  await page.goto("/#live");
  await page.getByRole("button", { name: "开始试听" }).click();
  await expect(page.locator("p[role=status]")).toContainText("worklet");
  await page.getByRole("button", { name: "冻结画面" }).click();
  await expect(page.locator(".ma-overview")).toHaveCount(0);
  const canvas = page.locator("canvas").last();
  const frame = () => canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL());
  await page.waitForTimeout(250);
  const state = await frame();
  await page.getByText("模拟断流").click();
  await page.waitForTimeout(300);
  expect((await frame()) === state).toBeTruthy();
  await page.getByRole("button", { name: "返回实时" }).click();
  await page.getByRole("button", { name: "停止试听" }).click();
  await expect.poll(async () => (await frame()) !== state).toBeTruthy();
});

test("文件先选后播，末尾停在选区终点", async ({ page }) => {
  await page.goto("/#files");
  const track = page.locator(".ma-track");
  await track.scrollIntoViewIfNeeded();
  const box = (await track.boundingBox())!;
  const move = (fraction: number) => page.mouse.move(box.x + box.width * fraction, box.y + 30);
  await move(0.04);
  await page.mouse.down();
  await move(0.07);
  await page.mouse.up();
  const audio = page.locator("audio");
  await expect(audio).not.toHaveAttribute("src", /.+/);
  await page.getByRole("button", { name: "试听选区" }).click();
  await expect(page.getByRole("button", { name: "继续播放" })).toBeVisible();
  const t = await audio.evaluate((el: HTMLAudioElement) => el.currentTime);
  expect(Math.abs(t - 0.07 * 10)).toBeLessThan(0.1);
});

test("导入本地 WAV、分析并从无效文件恢复", async ({ page }) => {
  await page.goto("/#import");
  const upload = page.locator("input[type=file]");
  await upload.setInputFiles({ name: "bad.wav", mimeType: "audio/wav", buffer: Buffer.from([1, 2]) });
  await expect(page.getByRole("alert")).toBeVisible();
  const buffer = Buffer.alloc(44 + 16000);
  buffer.write("RIFF");
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24);
  buffer.writeUInt32LE(16000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(16000, 40);
  for (let i = 0; i < 8000; i++)
    buffer.writeInt16LE(Math.round(10000 * Math.sin((Math.PI * i) / 4)), 44 + i * 2);
  await upload.setInputFiles({ name: "tone.wav", mimeType: "audio/wav", buffer });
  await expect(page.locator(".ma-axis span").last()).toHaveText("1 s");
  await expect(page.locator("canvas")).toHaveCount(3);
});

test("浏览器标签图标跟随系统，顶栏复用品牌图形", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  const icon = page.locator('link[rel="icon"]');
  const mark = page.locator(".wordmark .mark");
  await expect(mark).toBeVisible();
  await expect(mark).toHaveCSS("mask-image", /favicon-light[.]svg/);
  for (const mode of ["light", "dark", "light"] as const) {
    await page.emulateMedia({ colorScheme: mode });
    await expect(icon).toHaveAttribute("href", new RegExp("favicon-" + mode + "[.]svg$"));
    const response = await page.request.get(await icon.evaluate((el: HTMLLinkElement) => el.href));
    expect(response.ok()).toBeTruthy();
    expect((await response.text()).match(/<path /g)).toHaveLength(6);
  }
});

test("播放器使用图标和键盘操作，静音后恢复之前的音量", async ({ page }, info) => {
  await page.goto("/#player");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const play = button("播放");
  await expect(play).toHaveText("");
  await expect(play.locator("svg")).toBeVisible();
  await expect(play).toHaveAttribute("title", "播放");
  const volume = page.getByRole("slider", { name: "音量" });
  await expect(volume).toHaveCount(0);
  await button("音量").click();
  await expect(volume).toHaveAttribute("aria-orientation", "vertical");
  await volume.fill("0.37");
  const audio = page.locator("audio");
  await page.keyboard.press("Escape");
  await expect(volume).toHaveCount(0);
  await button("音量").dblclick();
  await expect(audio).toHaveJSProperty("volume", 0);
  await button("音量").click({ button: "right" });
  await expect(audio).toHaveJSProperty("volume", 0.37);
  await expect(audio).not.toHaveAttribute("src", /.+/);
  await expect(volume).toHaveCount(0);
  await play.press("Space");
  await expect(button("暂停").locator("svg")).toBeVisible();
  await button("暂停").press("Enter");
  await expect(button("继续播放")).toBeFocused();
  const mobile = info.project.name === "mobile";
  await page.goto("/#preview");
  await expect(button("播放")).toHaveCSS("width", mobile ? "44px" : "32px");
  await expect(volume).toHaveCount(0);
  if (mobile) {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("/#player");
    await expect(page.locator(".ma-player")).toHaveCSS("height", "44px");
  }
});
