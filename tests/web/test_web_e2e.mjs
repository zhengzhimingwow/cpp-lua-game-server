// 《企鹅大乐斗》正式 H5 客户端端到端回归测试（需本地 game_server:9001 与 H5:8080 运行中）
import { chromium } from "playwright-core";

const URL = process.env.GAME_WEB_URL || "http://127.0.0.1:8080/";

async function main() {
  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("requestfailed", (req) => failedRequests.push(`${req.url()} (${req.failure()?.errorText})`));
  page.on("response", (res) => {
    if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url()}`);
  });

  // 1. 标准登录/注册入口
  await page.goto(URL, { waitUntil: "networkidle" });
  await page.waitForSelector("#auth-screen:not(.hidden)", { timeout: 5000 });
  await page.click("#btn-auth-switch");
  const acct = `web_${Date.now().toString().slice(-6)}`;
  await page.fill("#input-account", acct);
  await page.fill("#input-name", "企鹅测试员");
  await page.fill("#input-password", "pass123456");
  await page.fill("#input-confirm-password", "pass123456");
  await page.click("#btn-login");
  await page.waitForFunction(() => document.getElementById("cabinet")?.dataset.loggedIn === "true", { timeout: 8000 });
  await page.waitForSelector("#main-quest-tracker:not(.hidden)", { timeout: 5000 });

  // 2. 头像改名 + 战力构成公式
  await page.click("#btn-hero-avatar");
  await page.waitForSelector("#panel-stats:not(.hidden)", { timeout: 3000 });
  await page.click("#btn-open-rename");
  await page.fill("#input-rename", "红巾大师兄");
  await page.click("#btn-rename-save");
  await page.waitForFunction(() => document.getElementById("hero-name")?.textContent === "红巾大师兄", { timeout: 5000 });
  await page.click("#btn-close-drawer");

  await page.click("#btn-power-formula");
  await page.waitForSelector("#power-modal:not(.hidden)", { timeout: 3000 });
  await page.click("#btn-close-power");

  // 3. 武库显示全部兵器（1 拥有 + 1 灰显未解锁）
  await page.click("#nav-arsenal");
  await page.waitForSelector("#panel-arsenal:not(.hidden)", { timeout: 3000 });
  if ((await page.locator("#arsenal-list .arsenal-card").count()) !== 2 ||
      (await page.locator("#arsenal-list .arsenal-card.locked").count()) !== 1) {
    throw new Error("Expected 2 weapons (1 locked) in arsenal");
  }
  await page.click("#btn-close-drawer");

  // 4. 排行榜（清爽 4 页签无「奖单」）+ 邮箱抽屉 + 闯关单关焦点战书 + 第 1 关通关 + 主线推进
  await page.click("#nav-rank");
  if ((await page.locator("#drawer-title").innerText()) !== "排行榜") {
    throw new Error("Expected rank drawer title '排行榜'");
  }
  if ((await page.locator("#rank-tabs .rank-tab").count()) !== 4) {
    throw new Error("Expected 4 rank tabs without 奖单");
  }
  await page.click("#btn-close-drawer");

  await page.click("#nav-mail");
  await page.waitForSelector("#panel-mail:not(.hidden)", { timeout: 3000 });
  if ((await page.locator("#drawer-title").innerText()) !== "邮件") {
    throw new Error("Expected mail drawer title '邮件'");
  }
  await page.click("#btn-close-drawer");

  await page.click("#btn-mqt-action");
  await page.waitForSelector(".pve-spotlight", { timeout: 3000 });
  for (let i = 0; i < 4; i++) {
    if (i > 0) {
      await page.click("#nav-pve");
      await page.waitForSelector(".pve-spotlight", { timeout: 3000 });
    }
    await page.click('.pve-cta-btn[data-stage="1"]');
    await page.waitForFunction(() => document.getElementById("cabinet")?.dataset.mode === "battle", { timeout: 6000 });
    await page.waitForTimeout(400);
    if (await page.locator("#btn-skip").isVisible()) await page.click("#btn-skip");
    await page.waitForSelector("#battle-result:not(.hidden)", { timeout: 10000 });
    const title = await page.locator("#result-title").innerText();
    await page.click("#btn-close-battle");
    await page.waitForTimeout(350);
    while (await page.locator("#upgrade-modal:not(.hidden)").isVisible()) {
      const sickle = page.locator('#upgrade-cards button[data-id="1008"]');
      if (await sickle.count()) await sickle.click();
      else await page.locator("#upgrade-cards .upgrade-card").first().click();
      await page.waitForTimeout(350);
    }
    if (title.includes("大捷")) break;
  }

  await page.waitForSelector("#main-quest-tracker.claimable", { timeout: 5000 });
  await page.click("#btn-mqt-action");
  await page.waitForFunction(() => document.getElementById("mqt-title")?.textContent === "敲门问路", { timeout: 5000 });

  // 5. 设置：修改密码 -> 退出 -> 新密码重新登录
  await page.click("#btn-settings");
  await page.click("#btn-open-change-pwd");
  await page.fill("#input-old-pwd", "pass123456");
  await page.fill("#input-new-pwd", "newpass789");
  await page.fill("#input-confirm-new-pwd", "newpass789");
  await page.click("#btn-change-pwd-save");
  await page.waitForSelector("#change-pwd-form", { state: "hidden", timeout: 5000 });
  await page.click("#btn-logout");
  await page.waitForSelector("#auth-screen:not(.hidden)", { timeout: 5000 });
  await page.fill("#input-account", acct);
  await page.fill("#input-password", "newpass789");
  await page.click("#btn-login");
  await page.waitForFunction(() => document.getElementById("cabinet")?.dataset.loggedIn === "true", { timeout: 8000 });

  await browser.close();
  if (consoleErrors.length || pageErrors.length || failedRequests.length) {
    throw new Error(JSON.stringify({ consoleErrors, pageErrors, failedRequests }));
  }
  console.log("=== WEB E2E REGRESSION PASSED ===");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
