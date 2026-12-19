import { expect, test } from "@playwright/test";

for (const mode of ["file", "live"]) {
  test("A/B 联动播放与定位 " + mode, async ({ page }, info) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/#ab-" + mode);
    const file = mode === "file";
    const pos = page.getByLabel("播放位置");
    await expect(page.locator("canvas.ma-spec")).toHaveCount(2);
    await expect(page.locator(".ma-overview")).toHaveCount(file ? 2 : 0);
    if (file) {
      expect(Number(await pos.getAttribute("max"))).toBeGreaterThan(1800);
      await pos.fill("1200");
      await pos.fill("1500");
      await expect(pos).toHaveValue("1500");
    }
    await page.keyboard.press("Space");
    await expect(page.locator(".ma-play")).toHaveAttribute("aria-label", "暂停", { timeout: 9000 });
    const time = Number(await pos.inputValue());
    await page.locator(".ma-track-select").last().click();
    await expect(page.locator(".ma-track-select").last()).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => Number(await pos.inputValue())).toBeGreaterThan(time + 0.2);
    await page.keyboard.press("Space");
    await expect(page.locator(".ma-play")).toHaveAttribute("aria-label", "继续播放");
    if (!file) {
      await pos.fill("0.1");
      await expect(page.locator(".ma-live-state")).toContainText("历史回听");
      await page.getByLabel("返回现场").click();
      await expect(page.locator(".ma-live-state")).toContainText("现场监听");
      await page.getByLabel("停止采集").click();
      await expect(page.locator(".ma-overview")).toHaveCount(2);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    expect(errors).toEqual([]);
  });
}
test("降噪轨缺包时不回退原音，播放时钟继续推进", async ({ page }) => {
  await page.goto("/#ab-live");
  await page.getByText("丢包", { exact: true }).click();
  await page.locator(".ma-track-select").last().click();
  await page.locator(".ma-play").click();
  await expect(page.locator(".ma-pair-row").last().getByTitle("缺包").first()).toBeAttached({
    timeout: 8000,
  });
  const position = page.getByLabel("播放位置");
  const before = Number(await position.inputValue());
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(before + 0.5);
  await expect(page.locator(".ma-track-select").last()).toHaveAttribute("aria-pressed", "true");
});

test("选中模拟 VAD 后切换音轨，选区继续生效并精确停止", async ({ page }) => {
  await page.goto("/#ab-file");
  const canvas = page.locator("canvas.ma-spec").first();
  await expect(canvas).toBeVisible();
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.14, box.y + 24);
  await expect(page.getByLabel("试听选区")).toBeVisible();
  await page.locator(".ma-track-select").last().click();
  await page.locator(".ma-play").click();
  await expect(page.locator(".ma-play")).toHaveAttribute("aria-label", "继续播放");
  expect(Number(await page.getByLabel("播放位置").inputValue())).toBeCloseTo(2.6, 2);
});
