import { expect, test } from "@playwright/test";

test("普通播放器按需分析，开关浮层时保留唯一播放实例、音量与播放状态", async ({ page }, info) => {
  await page.goto("/#player");
  const audio = page.locator("audio");
  const trigger = page.getByRole("button", { name: "音频分析" });
  const modal = page.getByRole("dialog", { name: "音频分析" });
  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(page.locator(".ma-play")).toHaveCSS("width", info.project.name === "mobile" ? "44px" : "32px");
  await trigger.click();
  await expect(modal.locator("canvas")).toHaveCount(3);
  await expect(audio).not.toHaveAttribute("src", /.+/);
  expect(await modal.locator(".ma-player").evaluate((el) => el.clientWidth)).toBeGreaterThan(240);
  await modal.getByRole("slider", { name: "播放位置" }).fill("6");
  await modal.getByRole("button", { name: "音量" }).click();
  await page.getByRole("slider", { name: "音量" }).fill("0.43");
  await page.keyboard.press("Escape");
  await modal.getByRole("button", { name: "播放", exact: true }).click();
  await expect(modal.getByRole("button", { name: "暂停" })).toBeVisible();
  await modal.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(trigger).toBeFocused();
  await expect(audio).toHaveJSProperty("volume", 0.43);
  await expect(audio).toHaveJSProperty("paused", false);
  expect(await audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThanOrEqual(6);
  for (let i = 0; i < 2; i++) {
    await trigger.click();
    await expect(modal.locator("canvas")).toHaveCount(3);
    await expect(audio).toHaveCount(1);
    await modal.getByRole("button", { name: "音量" }).click();
    await expect(page.getByRole("slider", { name: "音量" })).toHaveValue("0.43");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("slider", {name:"音量"})).toHaveCount(0);
    await expect(modal).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
  }
  await page.goto("/#preview");
  await expect(trigger).toHaveCount(0);
});

test("精确参数双向同步、撤销与范围校验", async ({ page }, info) => {
  await page.goto("/");
  await expect(page.locator(".telemetry")).toBeVisible();
  if (info.project.name === "mobile") await page.getByRole("button", { name: "分析参数" }).click();
  const hz = page.getByRole("spinbutton", { name: "频率范围上限" });
  await hz.fill("1843");
  await hz.press("Enter");
  const slider = page.getByRole("slider", { name: "频率范围上限" });
  await expect(slider).toHaveValue("1843");
  await slider.fill("1255");
  await expect(hz).toHaveValue("1255");
  await hz.fill("999999");
  await hz.press("Enter");
  await expect(hz).toHaveValue("1255");
  const db = page.getByRole("spinbutton", { name: "动态范围下限" });
  await db.fill("-80");
  await db.press("Escape");
  await expect(db).toHaveValue("-88");
});

test("独立语谱图实时响应主题，显式 Audition 色带不受影响", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/#spectrogram");
  const pixel = () =>
    page
      .locator("canvas.ma-spec")
      .evaluate((el: HTMLCanvasElement) => Array.from(el.getContext("2d")!.getImageData(4, 0, 1, 1).data));
  await expect.poll(pixel).toEqual([248, 247, 242, 255]);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(pixel).toEqual([8, 10, 13, 255]);
  await page.getByRole("combobox", { name: "色带" }).click();
  await page.getByRole("option", { name: "Audition" }).click();
  await expect.poll(pixel).toEqual([0, 0, 0, 255]);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator(".gallery")).toHaveAttribute("data-theme", "vallum");
  expect(await pixel()).toEqual([0, 0, 0, 255]);
});

test("本地文件按钮支持返回示例、再次选择同一文件", async ({ page }) => {
  await page.goto("/#import");
  const upload = page.locator('input[type="file"]');
  await expect(upload).toBeHidden();
  for (let i = 0; i < 2; i++) {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "打开音频" }).click();
    await (
      await chooser
    ).setFiles({ name: "本地测试".repeat(12) + ".wav", mimeType: "audio/wav", buffer: Buffer.from([1]) });
    await expect(page.getByRole("alert")).toBeVisible();
    await page.getByRole("combobox", { name: "音频来源" }).click();
    await page.getByRole("option", { name: /斯卡布罗/ }).click();
    await expect(page.locator("canvas")).toHaveCount(3);
  }
});

test("编辑中的 Escape 只撤销数字，保留分析窗口和参数面板", async ({ page }, info) => {
  await page.goto("/#player");
  await page.locator(".ma-analyze").click();
  const modal = page.getByRole("dialog", { name: "音频分析" });
  await expect(modal.locator("canvas")).toHaveCount(3);
  if (info.project.name === "mobile") await modal.getByRole("button", { name: "分析参数" }).click();
  const field = page.getByRole("spinbutton", { name: "动态范围下限" });
  await field.fill("-78");
  await field.press("Escape");
  await expect(field).toHaveValue("-88");
  await expect(field).toBeFocused();
  await field.press("Enter");
  await expect(page.getByRole("slider", { name: "动态范围下限" })).toHaveValue("-88");
});

test("本地读取按字节显示进度，解码不虚报百分比，切换来源清除加载状态", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/#import");
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function (blob) {
      this.dispatchEvent(
        new ProgressEvent("progress", { loaded: 3, total: blob.size, lengthComputable: true }),
      );
      window.addEventListener("resume-read", () => read.call(this, blob), { once: true });
    };
    OfflineAudioContext.prototype.decodeAudioData = () => new Promise<AudioBuffer>(() => {});
  });
  await page.locator("input[type=file]").setInputFiles({
    name: "test.wav",
    mimeType: "audio/wav",
    buffer: Buffer.alloc(8),
  });
  const progress = page.getByRole("progressbar");
  await expect(progress).toHaveAccessibleName("正在读取文件");
  await expect(progress).toHaveAttribute("aria-valuenow", "37");
  await expect(progress.locator("i").first()).toHaveCSS("animation-name", "none");
  await page.evaluate(() => window.dispatchEvent(new Event("resume-read")));
  await expect(progress).toHaveAccessibleName("正在解码音频");
  await expect(progress).not.toHaveAttribute("aria-valuenow", /.+/);
  await page.getByRole("combobox", { name: "音频来源" }).click();
  await page.getByRole("option", { name: /斯卡布罗/ }).click();
  await expect(page.locator("canvas")).toHaveCount(3);
  await expect(progress).toHaveCount(0);
});
