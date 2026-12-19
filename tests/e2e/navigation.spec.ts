import { test, expect } from "@playwright/test";

test("分组目录、同类侧栏与历史记录", async ({ page }, info) => {
  await page.goto("/#player");
  const mobile = info.project.name === "mobile";
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const side = page.getByRole("complementary", { name: "音频播放" });
  if (mobile) {
    await expect(side).toBeHidden();
    await button("打开导航").click();
    await button("组件目录").click();
  } else {
    await expect(side.getByRole("link")).toHaveCount(2);
    await expect(side.locator('[aria-current="page"]')).toContainText("文件播放");
    const grip = side.getByRole("separator");
    await grip.press("ArrowRight");
    await expect(grip).toHaveAttribute("aria-valuenow", "250");
    await button("收起音频播放").click();
    await button("展开音频播放").click();
    await expect(grip).toHaveAttribute("aria-valuenow", "250");
    await button("组件目录").press("ArrowDown");
  }
  const nav = page.getByRole("navigation", { name: "主导航" });
  await expect(nav.getByRole("link", { name: "长音频回听" })).toBeVisible();
  await nav.getByRole("link", { name: "语谱图", exact: true }).click();
  await expect(page).toHaveURL(/#spectrogram$/);
  if (!mobile)
    await expect(page.getByRole("complementary", { name: "信号分析" }).getByRole("link")).toHaveCount(5);
  await page.goBack();
  await expect(page.locator("h1")).toHaveText("文件播放");
});
test("全局搜索和性能图表", async ({ page }) => {
  await page.goto("/#lab");
  await page.getByRole("button", { name: "查找组件" }).click();
  const input = page.getByPlaceholder("搜索名称、分类或组件名");
  await input.fill("不存在的组件");
  await expect(page.getByText("没有匹配的组件")).toBeVisible();
  await input.fill("openAudioStream");
  await expect(page.getByRole("dialog").getByText("长音频回听")).toBeVisible();
  await input.fill("性能测试");
  await input.press("Enter");
  await expect(page).toHaveURL(/#performance$/);
  await expect(page.locator("#siblings")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "回听与图形缓存" })).toContainText("MiB");
  await page.getByText("运行本机测试").click();
  await expect(page.getByRole("group", { name: "FFT 与量化耗时中位数" })).toContainText("Wasm SIMD");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
