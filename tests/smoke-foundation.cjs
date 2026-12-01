#!/usr/bin/env node
/**
 * tests/smoke-foundation.cjs — EdgeLink 工作台基础层真实冒烟测试。
 *
 * - 内置零依赖静态服务器（http + fs，root = web/，正确 MIME）。
 * - 使用 Playwright Chromium 打开 /，断言控制台错误、页面异常、失败资源为零。
 * - 覆盖壳层、9 项导航、默认视图、草稿抽屉 3 个 Tab、empty/normal 场景切换、
 *   深色主题与 localStorage、360x780 无横向滚动与导航抽屉。
 * - 页面内动态 import dataClient，抽查草稿校验/发布/回滚与 comm_faults 场景。
 * - 截图输出到 tests/screenshots/foundation-*.png。
 *
 * 运行：NODE_PATH=<playwright 的 node_modules> node tests/smoke-foundation.cjs
 */
"use strict";

const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { resolvePlaywright, launchChromium } = require("./pw.cjs");

const ROOT = path.resolve(__dirname, "..");
const WEB_ROOT = path.join(ROOT, "web");
const SHOTS = path.join(ROOT, "tests", "screenshots");
fs.mkdirSync(SHOTS, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
};

function createServer() {
  const server = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
    } catch (error) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }
    if (pathname === "/" || pathname === "") pathname = "/index.html";
    const target = path.resolve(WEB_ROOT, "." + pathname);
    if (target !== WEB_ROOT && !target.startsWith(WEB_ROOT + path.sep)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }
    fs.readFile(target, (error, buffer) => {
      if (error) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      const type = MIME[path.extname(target).toLowerCase()] || "application/octet-stream";
      res.writeHead(200, {
        "Content-Type": type,
        "Cache-Control": "no-store",
      });
      res.end(buffer);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ server, base: `http://127.0.0.1:${address.port}` });
    });
  });
}

const results = [];
let currentGroup = "";

function pass(name, detail) {
  results.push({ ok: true, group: currentGroup, name, detail });
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
}

function fail(name, detail) {
  results.push({ ok: false, group: currentGroup, name, detail });
  console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}

function assert(condition, name, detail) {
  if (condition) pass(name, detail);
  else fail(name, detail);
}

function assertEqual(actual, expected, name) {
  const ok = Object.is(actual, expected) || String(actual) === String(expected);
  assert(ok, name, ok ? `= ${JSON.stringify(actual)}` : `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}

async function main() {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const consoleErrors = [];
  const consoleWarnings = [];
  const pageErrors = [];
  const failedRequests = [];
  const badResponses = [];

  const isIgnorable = (url) => /favicon\.ico(?:$|\?)/i.test(url);

  page.on("console", (message) => {
    if (message.type() === "error") {
      const text = message.text();
      if (/favicon\.ico/i.test(text)) return;
      consoleErrors.push(text);
    } else if (message.type() === "warning") {
      consoleWarnings.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error && error.message ? error.message : String(error));
  });
  page.on("requestfailed", (request) => {
    const url = request.url();
    if (!url.startsWith(base) || isIgnorable(url)) return;
    const failure = request.failure();
    failedRequests.push(`${url} ${failure ? failure.errorText : "failed"}`);
  });
  page.on("response", (response) => {
    const url = response.url();
    if (!url.startsWith(base) || isIgnorable(url)) return;
    if (response.status() >= 400) badResponses.push(`${response.status()} ${url}`);
  });

  try {
    currentGroup = "首屏";
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="view-title"]', { timeout: 8000 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOTS, "foundation-initial.png"), fullPage: false });

    assertEqual(await page.title(), "运行概览 · EdgeLink 工作台", "文档标题正确");
    assert(await page.locator("#app").isVisible(), "#app 可见");
    assert(await page.locator(".el-topbar").isVisible(), "顶部状态栏可见");
    assert(await page.locator('[data-testid="banners"]').count() === 1, "全局横幅容器存在");
    assert(await page.locator('[data-testid="service-pill"]').isVisible(), "服务状态胶囊可见");
    assert(await page.locator('[data-testid="scenario-select"]').isVisible(), "场景选择器可见");
    assert(await page.locator('[data-testid="draft-pill"]').isVisible(), "草稿胶囊可见");
    assert(await page.locator('[data-testid="theme-button"]').isVisible(), "主题按钮可见");

    const viewTitle = (await page.locator('[data-testid="view-title"]').textContent()).trim();
    assertEqual(viewTitle, "运行概览", "默认视图标题为运行概览");

    currentGroup = "导航";
    const navNames = ["overview", "devices", "templates", "rules", "data", "forwarding", "slave", "diagnostics", "settings"];
    const navCount = await page.locator(".el-nav-item").count();
    assertEqual(navCount, 9, "导航项数量为 9");
    for (const name of navNames) {
      const count = await page.locator(`[data-testid="nav-${name}"]`).count();
      assert(count === 1, `导航项 nav-${name} 存在`);
    }

    currentGroup = "路由";
    const routeTitles = {
      overview: "运行概览",
      devices: "设备管理",
      templates: "设备模板",
      rules: "规则编排",
      data: "数据管理",
      forwarding: "数据转发",
      slave: "从站映射",
      diagnostics: "通信诊断",
      settings: "系统设置",
    };
    for (const [name, title] of Object.entries(routeTitles)) {
      await page.locator(`[data-testid="nav-${name}"]`).click();
      await page.waitForFunction(
        (expected) => {
          const heading = document.querySelector('[data-testid="view-title"]');
          return window.location.hash === `#/${expected.name}`
            && !!heading
            && heading.textContent.trim() === expected.title;
        },
        { name, title },
        { timeout: 5000 },
      );
      const heading = (await page.locator('[data-testid="view-title"]').textContent()).trim();
      assertEqual(heading, title, `路由 ${name} 标题为${title}`);
    }
    await page.locator('[data-testid="nav-overview"]').click();
    await page.waitForFunction(() => window.location.hash === "#/overview", { timeout: 5000 });

    currentGroup = "草稿抽屉";
    await page.locator('[data-testid="draft-pill"]').click();
    await page.waitForSelector('[data-testid="draft-drawer"][data-open="true"]', { timeout: 5000 });
    assert(await page.locator('[data-testid="draft-drawer"] .el-drawer-panel').isVisible(), "草稿抽屉面板可见");
    for (const tab of ["issues", "diff", "history"]) {
      const locator = page.locator(`[data-testid="drawer-tab-${tab}"]`);
      assert(await locator.isVisible(), `抽屉 Tab ${tab} 可见`);
    }
    await page.waitForFunction(
      () => {
        const body = document.querySelector('[data-testid="draft-drawer"] .el-drawer-body');
        return !!body && body.getAttribute("aria-busy") === "false";
      },
      { timeout: 8000 },
    );
    assert(
      await page.locator('[data-testid="draft-drawer"] .el-drawer-body').getAttribute("aria-busy") === "false",
      "草稿抽屉数据加载完成",
    );
    await page.screenshot({ path: path.join(SHOTS, "foundation-drawer.png"), fullPage: false });
    await page.locator('[data-testid="drawer-close"]').click();
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="draft-drawer"]') || {}).dataset?.open === "false",
      { timeout: 5000 },
    );
    pass("草稿抽屉可关闭");

    currentGroup = "场景切换";
    const runtimeMeta = page.locator('[data-testid="runtime-meta"]');
    await page.waitForFunction(
      () => /Rev #12$/.test((document.querySelector('[data-testid="runtime-meta"]') || {}).textContent || ""),
      { timeout: 8000 },
    );
    await page.locator('[data-testid="scenario-select"]').selectOption("empty");
    await page.waitForFunction(
      () => /Rev #1$/.test((document.querySelector('[data-testid="runtime-meta"]') || {}).textContent || ""),
      { timeout: 8000 },
    );
    assertEqual((await runtimeMeta.textContent()).trim(), "gw-edge-01 · Rev #1", "empty 场景刷新壳层版本为 Rev #1");
    assert(await page.locator("#app").isVisible(), "empty 场景壳层仍然可见");
    assert(await page.locator('[data-testid="view-title"]').isVisible(), "empty 场景视图仍然挂载");
    await page.locator('[data-testid="scenario-select"]').selectOption("normal");
    await page.waitForFunction(
      () => /Rev #12$/.test((document.querySelector('[data-testid="runtime-meta"]') || {}).textContent || ""),
      { timeout: 8000 },
    );
    pass("切回 normal 场景并刷新壳层");

    currentGroup = "dataClient 抽查";
    const checks = await page.evaluate(async () => {
      const { dataClient } = await import("/services/data-client.js");
      const out = {};

      const health = await dataClient.system.getHealth();
      out.healthStatus = health.status;
      out.healthRevision = health.active_revision;
      out.healthVersion = health.version;

      const status = await dataClient.config.updateDraft("channels.ch_rs485_1.timing.read_timeout_ms", 750);
      out.changedCount = status.changed_count;

      const validation = await dataClient.config.validateDraft();
      out.valid = validation.valid;

      const published = await dataClient.config.publishDraft("foundation smoke");
      out.publishRevision = published.revision;

      const rolledBack = await dataClient.config.rollbackRevision(12);
      out.rollbackRevision = rolledBack.revision;

      const draft = await dataClient.config.getDraft();
      const channel = (draft.channels || []).find((item) => item.id === "ch_rs485_1");
      out.timing = channel && channel.timing ? channel.timing.read_timeout_ms : null;

      await dataClient.system.setScenario("comm_faults");
      const device = await dataClient.devices.getDeviceDetail("dev_meter_02");
      out.meterHealth = device.health;

      await dataClient.system.setScenario("normal");
      return out;
    });
    assertEqual(checks.healthStatus, "ok", "getHealth normal 返回 ok");
    assertEqual(checks.healthRevision, 12, "getHealth normal active_revision=12");
    assertEqual(checks.healthVersion, "0.1.0-mock", "getHealth 版本为 0.1.0-mock");
    assertEqual(checks.changedCount, 1, "updateDraft 修改 timing 后 changed_count=1");
    assertEqual(checks.valid, true, "validateDraft 通过");
    assertEqual(checks.publishRevision, 13, "publishDraft 生成 revision=13");
    assertEqual(checks.rollbackRevision, 14, "rollbackRevision(12) 生成 revision=14");
    assertEqual(checks.timing, 500, "回滚后 ch_rs485_1 read_timeout_ms=500");
    assertEqual(checks.meterHealth, "offline", "comm_faults 下 dev_meter_02 离线");

    currentGroup = "主题";
    await page.locator('[data-testid="theme-button"]').click();
    await page.getByRole("menuitem", { name: "深色", exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark", { timeout: 5000 });
    const storedTheme = await page.evaluate(() => {
      try {
        return window.localStorage.getItem("godesk-theme");
      } catch (error) {
        return null;
      }
    });
    assertEqual(storedTheme, "dark", "深色主题写入 localStorage godesk-theme=dark");
    assertEqual(await page.evaluate(() => document.documentElement.dataset.theme), "dark", "html[data-theme=dark] 已生效");
    await page.screenshot({ path: path.join(SHOTS, "foundation-dark.png"), fullPage: false });

    currentGroup = "360x780";
    await page.setViewportSize({ width: 360, height: 780 });
    await page.waitForTimeout(600);
    const scroll = await page.evaluate(() => ({
      docScroll: document.documentElement.scrollWidth,
      docClient: document.documentElement.clientWidth,
      bodyScroll: document.body.scrollWidth,
      inner: window.innerWidth,
    }));
    assert(
      scroll.docScroll <= scroll.docClient + 1,
      "360 宽页面无横向滚动",
      `scrollWidth=${scroll.docScroll} clientWidth=${scroll.docClient}`,
    );
    assert(
      scroll.bodyScroll <= scroll.inner + 1,
      "360 宽 body 无横向滚动",
      `body.scrollWidth=${scroll.bodyScroll} innerWidth=${scroll.inner}`,
    );
    assert(await page.locator('[data-testid="nav-toggle"]').isVisible(), "360 宽显示导航按钮");
    await page.locator('[data-testid="nav-toggle"]').click();
    await page.waitForSelector('[data-testid="nav"][data-open="true"]', { timeout: 5000 });
    assert(
      await page.locator('[data-testid="nav"]').evaluate((node) => node.classList.contains("is-open")),
      "导航按钮打开抽屉",
    );
    assert(await page.locator('[data-testid="nav"]').isVisible(), "导航抽屉可见");
    await page.waitForTimeout(400);
    const navBox = await page.locator('[data-testid="nav"]').boundingBox();
    assert(
      Boolean(navBox) && navBox.width >= 160 && navBox.x >= -1,
      "导航抽屉尺寸与位置正常",
      navBox ? `width=${Math.round(navBox.width)} x=${Math.round(navBox.x)}` : "无 boundingBox",
    );
    await page.screenshot({ path: path.join(SHOTS, "foundation-mobile.png"), fullPage: false });
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="nav"]') || {}).dataset?.open === "false",
      { timeout: 5000 },
    );
    pass("Escape 关闭导航抽屉");

    currentGroup = "运行期错误";
    assertEqual(pageErrors.length, 0, "无 pageerror", pageErrors.join(" | "));
    assertEqual(consoleErrors.length, 0, "无 console error", consoleErrors.slice(0, 5).join(" | "));
    assertEqual(failedRequests.length, 0, "无失败本地请求", failedRequests.slice(0, 5).join(" | "));
    assertEqual(badResponses.length, 0, "无 4xx/5xx 本地响应", badResponses.slice(0, 5).join(" | "));
    if (consoleWarnings.length > 0) {
      console.log(`INFO  console.warn ${consoleWarnings.length} 条：${consoleWarnings.slice(0, 3).join(" | ")}`);
    }
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
  }

  const failed = results.filter((item) => !item.ok);
  console.log(`\n冒烟结果：${results.length - failed.length}/${results.length} 通过`);
  if (failed.length > 0) {
    console.error(`仍有 ${failed.length} 项失败：`);
    for (const item of failed) console.error(`  [${item.group}] ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
    process.exit(1);
  }
  console.log("smoke-foundation 全部通过。");
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
