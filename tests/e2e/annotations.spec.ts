import { expect, test } from "@playwright/test";
import { phrases, songDuration } from "../../apps/showcase/src/signals";

test("乐句标注与原曲播放位置联动", async ({ page }) => {
  await page.goto("/#annotations");
  await expect(page.getByRole("article")).toHaveCount(phrases.length);
  const audio = page.locator("audio");
  await page.getByRole("article").nth(1).getByRole("link").press("Enter");
  await expect(audio).toHaveJSProperty("paused", false);
  const [time, duration] = await audio.evaluate((a) => [a.currentTime, a.duration]);
  expect(duration).toBeCloseTo(songDuration, 3);
  expect(time).toBeGreaterThanOrEqual(phrases[1].start - 0.01);
  expect(time).toBeLessThan(phrases[1].end);
  await expect(page.locator(".ma-region")).toBeVisible();
});

test("按误差定位、循环与暂停，切换时停止旧回听", async ({ page }) => {
  await page.goto("/#vad-eval");
  const audio = page.locator("audio");
  const status = page.locator(".review-info [role=status]");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(status).toContainText("漏检 · 120 ms");
  await expect(audio).toHaveJSProperty("paused", true);
  await expect.poll(() => audio.evaluate((a) => a.duration)).toBeCloseTo(songDuration, 3);
  await page.getByLabel("前后留白（秒）").fill("0.5");
  await button("回听选区").click();
  await expect(audio).toHaveJSProperty("paused", false);
  await expect.poll(() => audio.evaluate((a) => a.currentTime)).toBeCloseTo(6.93, 3);
  await button("下一处").click();
  await expect(status).toContainText("虚警 · 220 ms");
  await button("循环").click();
  await button("回听选区").click();
  await expect(audio).toHaveJSProperty("paused", false);
  await button("暂停").click();
  await expect(audio).toHaveJSProperty("paused", true);
  await button("继续").click();
  const time = () => audio.evaluate((a) => a.currentTime);
  await expect.poll(time, { intervals: [80] }).toBeGreaterThan(13.6);
  await expect.poll(time, { intervals: [80] }).toBeLessThan(13.5);
  await expect(audio).toHaveJSProperty("paused", false);
  await button("下一处").click();
  await expect(audio).toHaveJSProperty("paused", true);
  await expect(status).toContainText("漏检 · 10 ms");
  const mask = page.locator(".ma-track .ma-region").last();
  expect((await mask.boundingBox())!.width).toBeGreaterThan(1);
  await button("语谱图").click();
  await expect(page.getByRole("img", { name: /语谱图/ })).toBeVisible();
  await expect(status).toContainText("10 ms");
  await page.locator(".review-overview button").last().click();
  await expect(status).toContainText("340 ms");
  await button("下一处").click();
  await expect(status).toContainText("120 ms");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("偏移、类型和时长筛选同步更新误差，空结果可重置", async ({ page }) => {
  await page.goto("/#vad-eval");
  const settings = page.getByRole("button", { name: "筛选与偏移" });
  const apply = page.getByRole("button", { name: "应用", exact: true });
  await settings.click();
  await page.getByRole("combobox", { name: "误差类型" }).click();
  await page.getByRole("option", { name: "虚警", exact: true }).click();
  await page.getByLabel("预测偏移（ms）").fill("100");
  await apply.click();
  await expect(page.locator(".review-info")).toContainText("虚警 · 320 ms");
  await settings.click();
  await page.getByLabel("最短时长（ms）").fill("5000");
  await apply.click();
  await expect(page.getByText("没有符合条件的误差")).toBeVisible();
  await expect(page.getByRole("button", { name: "下一处" })).toBeDisabled();
  await expect(page.locator(".review-overview button")).toHaveCount(0);
  await settings.click();
  await page.getByRole("button", { name: "重置" }).click();
  await expect(page.locator(".review-overview button")).toHaveCount(4);
  await page.getByRole("group", { name: "全局波形" }).press("Space");
  await expect(page.locator("audio")).toHaveJSProperty("paused", false);
});

test("首尾留白裁剪到音源范围，重复定位不会叠加播放", async ({ page }) => {
  await page.goto("/#vad-eval");
  const audio = page.locator("audio");
  await page.getByLabel("前后留白（秒）").fill("10");
  await page.getByRole("button", { name: "回听选区" }).click();
  await expect(audio).toHaveJSProperty("paused", false);
  expect(await audio.evaluate((a) => a.currentTime)).toBeLessThan(1);
  await page.getByRole("button", { name: "上一处" }).click();
  await expect(audio).toHaveJSProperty("paused", true);
  await page.getByRole("button", { name: "回听选区" }).click();
  await expect(audio).toHaveJSProperty("paused", false);
  await audio.evaluate((a) => {
    a.currentTime = a.duration - 0.1;
  });
  await expect(audio).toHaveJSProperty("paused", true);
  expect(await audio.evaluate((a) => a.currentTime)).toBeCloseTo(songDuration, 3);
});
