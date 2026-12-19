import { expect, test } from "@playwright/test";
import { songFile } from "../../apps/showcase/src/signals";

test("选完本地音频后空格播放和暂停，Enter 仍可打开文件", async ({ page }) => {
  await page.goto("/#import");
  const open = page.getByRole("button", { name: "打开音频" });
  const audio = page.locator("audio");
  let dialogs = 0;
  page.on("filechooser", () => dialogs++);
  const chooser = page.waitForEvent("filechooser");
  await open.click();
  await (await chooser).setFiles({
    name: "斯卡布罗集市.wav",
    mimeType: "audio/wav",
    buffer: Buffer.from(await songFile.arrayBuffer()),
  });
  await expect(page.getByRole("combobox", { name: "音频来源" })).toBeVisible();
  await expect(page.locator("canvas")).toHaveCount(3);
  await open.focus();
  await page.keyboard.press("Space");
  await expect(audio).toHaveJSProperty("paused", false);
  await page.keyboard.press("Space");
  await expect(audio).toHaveJSProperty("paused", true);
  expect(dialogs).toBe(1);
  await open.press("Enter");
  await expect.poll(() => dialogs).toBe(2);
});

test("全页空格恢复原播放进度，保留浏览缩放，忽略长按重复事件", async ({ page }) => {
  await page.goto("/#files");
  await expect(page.locator(".ma-overview")).toBeVisible();
  await expect(page.locator(".ma-controls,.source-bar,input[type=file]")).toHaveCount(0);
  await page.keyboard.press("Space");
  const audio = page.locator("audio");
  const time = () => audio.evaluate((a: HTMLAudioElement) => a.currentTime);
  await expect.poll(time).toBeGreaterThan(0.15);
  await page.keyboard.press("Space");
  await expect(audio).toHaveJSProperty("paused", true);
  const paused = await time();
  const overview = page.locator(".ma-overview");
  await overview.press("+");
  await overview.press("ArrowRight");
  const axis = page.locator(".ma-axis span");
  await expect(axis.first()).not.toHaveText("0 s");
  await page.keyboard.down("Space");
  await page.keyboard.down("Space");
  await page.keyboard.up("Space");
  await expect(axis.first()).toHaveText("0 s");
  await expect(axis.last()).toHaveText("5 s");
  await expect.poll(time).toBeGreaterThan(paused);
  await expect(audio).toHaveJSProperty("paused", false);
  expect(await time()).toBeLessThan(2);
});
test("拖选后空格暂停、续播、到终点停止并可重播", async ({ page }) => {
  await page.goto("/#files");
  const track = page.locator(".ma-track");
  await track.scrollIntoViewIfNeeded();
  const b = (await track.boundingBox())!;
  const move = (x: number) => page.mouse.move(b.x + x * b.width, b.y + 20);
  await move(0.2);
  await page.mouse.down();
  await move(0.38);
  await page.mouse.up();
  const audio = page.locator("audio");
  const time = () => audio.evaluate((a: HTMLAudioElement) => a.currentTime);
  await page.keyboard.press("Space");
  await expect.poll(time).toBeGreaterThan(2.3);
  await page.keyboard.press("Space");
  await expect(audio).toHaveJSProperty("paused", true);
  const paused = await time();
  await page.keyboard.press("Space");
  await expect(audio).toHaveJSProperty("paused", false);
  expect(await time()).toBeGreaterThanOrEqual(paused - 0.02);
  await expect(audio).toHaveJSProperty("paused", true);
  expect(await time()).toBeCloseTo(3.8, 1);
  await page.keyboard.press("Space");
  await expect.poll(time).toBeLessThan(3);
});
test("音量上弹后沿竖轴增减，工作台无外围留白", async ({ page }) => {
  await page.goto("/#files");
  const plots = page.locator(".ma-plots");
  const player = page.locator('.ma-player[data-variant="embedded"]');
  await expect(player).toBeVisible();
  const b = (await plots.boundingBox())!,
    p = (await player.boundingBox())!;
  expect(p.x).toBeCloseTo(b.x);
  expect(p.y).toBeCloseTo(b.y + b.height);
  expect(p.width).toBeCloseTo(b.width);
  const button = page.getByRole("button", { name: "音量", exact: true });
  await button.click();
  const slider = page.getByRole("slider", { name: "音量" });
  const r = (await slider.boundingBox())!;
  expect(r.height).toBeGreaterThan(r.width);
  expect(r.y + r.height).toBeLessThan((await button.boundingBox())!.y);
  const audio = page.locator("audio");
  for (const fraction of [0.8, 0.2]) {
    await page.mouse.click(r.x + r.width / 2, r.y + r.height * fraction);
    await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.volume)).toBeCloseTo(1 - fraction, 1);
  }
  await page.keyboard.press("Escape");
  await expect(slider).toHaveCount(0);
});
test("深浅主题下时域和频域底色一致，播放头使用主题文字色", async ({ page }) => {
  await page.goto("/#files");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const bg = colorScheme === "light" ? "rgb(248, 247, 242)" : "rgb(8, 10, 13)";
    await expect(page.locator(".ma-track canvas").first()).toHaveCSS("background-color", bg);
    await expect
      .poll(() =>
        page.locator("canvas.ma-spec").evaluate((canvas: HTMLCanvasElement) => {
          const pixel = canvas.getContext("2d")!.getImageData(5, 0, 1, 1).data;
          return "rgb(" + Array.from(pixel.slice(0, 3)).join(", ") + ")";
        }),
      )
      .toBe(bg);
    for (const head of await page.locator(".ma-head").all())
      await expect(head).toHaveCSS(
        "background-color",
        colorScheme === "light" ? "rgb(37, 42, 42)" : "rgb(231, 238, 244)",
      );
  }
});

test("分析浮层默认接收空格，输入区域保留原生行为", async ({ page }) => {
  await page.goto("/#player");
  await page.locator(".ma-analyze").click();
  const modal = page.getByRole("dialog", { name: "音频分析" });
  await expect(modal.locator(".ma-track")).toBeFocused();
  await page.keyboard.press("Space");
  const audio = page.locator("audio");
  await expect(audio).toHaveJSProperty("paused", false);
  await page.keyboard.press("Space");
  await expect(audio).toHaveJSProperty("paused", true);
  if ((await modal.getByRole("spinbutton").count()) === 0)
    await modal.getByRole("button", { name: "分析参数" }).click();
  const input = page.getByRole("spinbutton", { name: "动态范围下限" });
  await input.press("Space");
  await expect(input).toBeFocused();
  await expect(audio).toHaveJSProperty("paused", true);
});

test("音量仅悬停一秒后显示，手动设定音量退出静音", async ({ page }) => {
  await page.goto("/#files");
  const button = page.getByRole("button", { name: "音量", exact: true });
  const tip = page.getByRole("tooltip");
  await button.hover();
  await page.waitForTimeout(450);
  await expect(tip).toHaveCount(0);
  await expect(tip).toHaveText("100%", { timeout: 1200 });
  await button.click({ button: "right" });
  const audio = page.locator("audio");
  await expect(audio).toHaveJSProperty("volume", 0);
  await button.click();
  const panel = page.getByRole("dialog", { name: "调节音量" });
  await expect(panel).toHaveAttribute("data-surface", "glass");
  await expect(panel.locator("button,svg")).toHaveCount(0);
  await expect(panel).toHaveText("");
  const slider = page.getByRole("slider", { name: "音量" });
  await slider.fill("0.43");
  await expect(audio).toHaveJSProperty("volume", 0.43);
  await slider.hover();
  await expect(tip).toHaveText("43%");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await button.dblclick();
  await expect(audio).toHaveJSProperty("volume", 0);
  await button.click({ button: "right" });
  await expect(audio).toHaveJSProperty("volume", 0.43);
});

test("实时监听没有总览，电平跟随主题", async ({ page }) => {
  await page.goto("/#live");
  const toggle = page.getByRole("button", { name: "电平表" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("meter")).toHaveCount(0);
  await toggle.click();
  await expect(page.locator(".ma-track canvas")).toHaveCount(2);
  await expect(page.locator(".ma-overview")).toHaveCount(0);
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator(".gallery")).toHaveAttribute(
      "data-theme",
      colorScheme === "dark" ? "abyssus" : "vallum",
    );
    const fills = await page
      .locator("meter")
      .evaluateAll((els) =>
        els.map((el) => getComputedStyle(el).getPropertyValue("--ma-level-fill").trim().toLowerCase()),
      );
    expect(fills).toEqual(colorScheme === "dark" ? ["#9fc4e2", "#607d99"] : ["#5d706c", "#637774"]);
    await expect(page.getByRole("meter", { name: "峰值" })).toHaveCSS("height", "4px");
  }
});

for (const route of ["files", "stream", "player"]) {
  test(`工作台电平默认关闭，跟随播放、暂停和关闭 · ${route}`, async ({ page }) => {
    await page.goto("/#" + route);
    if (route === "player") await page.getByRole("button", { name: "音频分析" }).click();
    const toggle = page.getByRole("button", { name: "电平表" });
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("meter")).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    const peak = page.getByRole("meter", { name: "峰值" });
    const rms = page.getByRole("meter", { name: "RMS" });
    await expect(peak).toHaveJSProperty("value", -90);
    await page.keyboard.press("Space");
    const value = () => rms.evaluate((el: HTMLMeterElement) => el.value);
    await expect.poll(value).toBeGreaterThan(-30);
    await expect.poll(async () => peak.evaluate((el: HTMLMeterElement) => el.value)).toBeGreaterThan(-25);
    // First rest of the demo recording, followed by the next phrase.
    await page.locator(".ma-workbench .ma-position").fill("6.55");
    await expect.poll(value, { intervals: [20, 30, 40] }).toBeLessThan(-45);
    await expect.poll(value).toBeGreaterThan(-30);
    await page.keyboard.press("Space");
    await expect(peak).toHaveJSProperty("value", -90);
    await toggle.click();
    await expect(page.locator("meter")).toHaveCount(0);
  });
}
