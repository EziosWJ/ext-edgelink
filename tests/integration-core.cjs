#!/usr/bin/env node
/**
 * tests/integration-core.cjs — 四个核心视图路由集成冒烟。
 * 加载 overview/devices/templates/diagnostics 的 normal 与 empty 场景，
 * 收集 console error、pageerror、失败请求，检查根结构/重复 id/横向滚动，
 * 输出截图 tests/screenshots/integration-core-*.png。
 */
"use strict";

const path = require("path");
const { resolvePlaywright, createServer, attachDiagnostics, launchChromium } = require("./pw.cjs");

const OUT_DIR = path.join(__dirname, "screenshots");
const ROUTES = ["overview", "devices", "templates", "diagnostics"];
const TITLES = {
  overview: "运行概览",
  devices: "设备管理",
  templates: "设备模板",
  diagnostics: "通信诊断",
};

(async () => {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true });
  const failures = [];
  const notes = [];
  const check = (name, ok, detail = "") => {
    if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
    else notes.push(`PASS ${name}`);
  };

  async function inspectRoute(page, diag, scenario, route, viewport) {
    const label = `${scenario}/${route}@${viewport.width}`;
    await page.setViewportSize(viewport);
    const url = `${base}/index.html#/${route}`;
    await page.goto(url, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="view-title"]', { timeout: 10000 });
    // 场景在页面加载后通过 UI 选择（Mock 场景状态随页面刷新重置）
    if (scenario === "empty") {
      await page.selectOption('[data-testid="scenario-select"]', "empty");
      await page.waitForTimeout(800);
    }
    // 等待异步数据落地（视图骨架 → 内容）
    await page.waitForTimeout(scenario === "empty" ? 500 : 1200);

    const title = (await page.locator('[data-testid="view-title"]').first().textContent()).trim();
    check(`${label} title`, title === TITLES[route], `got "${title}"`);

    const rootCount = await page.locator(`.el-view[data-view="${route}"]`).count();
    check(`${label} view root`, rootCount === 1, `got ${rootCount}`);

    const before = { ce: diag.consoleErrors.length, pe: diag.pageErrors.length, br: diag.badResponses.length, fr: diag.failedRequests.length };
    // 至少等待一次 tick 刷新，捕捉异步报错
    await page.waitForTimeout(1500);

    const dupIds = await page.evaluate(() => {
      const seen = new Map();
      const dups = [];
      for (const node of document.querySelectorAll("[id]")) {
        const id = node.id;
        if (!id) continue;
        if (seen.has(id)) dups.push(id);
        else seen.set(id, true);
      }
      return dups;
    });
    check(`${label} no duplicate ids`, dupIds.length === 0, dupIds.join(","));

    const hScroll = await page.evaluate(() => {
      const doc = document.documentElement;
      return { scrollW: doc.scrollWidth, clientW: doc.clientWidth, bodyScrollW: document.body.scrollWidth };
    });
    check(`${label} no page h-scroll`, hScroll.scrollW <= hScroll.clientW + 1, JSON.stringify(hScroll));

    const newCE = diag.consoleErrors.slice(before.ce);
    const newPE = diag.pageErrors.slice(before.pe);
    const newBR = diag.badResponses.slice(before.br);
    const newFR = diag.failedRequests.slice(before.fr);
    check(`${label} console errors 0`, newCE.length === 0, newCE.join(" | "));
    check(`${label} pageerrors 0`, newPE.length === 0, newPE.join(" | "));
    check(`${label} bad responses 0`, newBR.length === 0, newBR.join(" | "));
    check(`${label} failed requests 0`, newFR.length === 0, newFR.join(" | "));

    const shot = path.join(OUT_DIR, `integration-core-${route}-${scenario}-${viewport.width}.png`);
    await page.screenshot({ path: shot, fullPage: false });
    notes.push(`SHOT ${shot}`);
  }

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const diag = attachDiagnostics(page, base);
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="view-title"]', { timeout: 10000 });

    // normal 场景四路由
    await page.selectOption('[data-testid="scenario-select"]', "normal");
    await page.waitForTimeout(400);
    for (const route of ROUTES) {
      await inspectRoute(page, diag, "normal", route, { width: 1440, height: 900 });
    }

    // 中间与窄屏回流
    for (const width of [960, 640, 360]) {
      for (const route of ROUTES) {
        await inspectRoute(page, diag, "normal", route, { width, height: 780 });
      }
    }
    for (const route of ROUTES) {
      await inspectRoute(page, diag, "normal", route, { width: 320, height: 780 });
    }

    // 深色主题（1440）：通过 prefers-color-scheme 让首帧脚本选择 dark，仅检查结构与零报错
    await page.emulateMedia({ colorScheme: "dark" });
    for (const route of ROUTES) {
      await inspectRoute(page, diag, "dark", route, { width: 1440, height: 900 });
    }
    await page.emulateMedia({ colorScheme: "light" });

    // empty 场景四路由
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="scenario-select"]', { timeout: 10000 });
    await page.selectOption('[data-testid="scenario-select"]', "empty");
    await page.waitForTimeout(600);
    for (const route of ROUTES) {
      await inspectRoute(page, diag, "empty", route, { width: 1440, height: 900 });
    }

    // 汇总所有路由累计的诊断（避免重复计数）
    check("cumulative console errors 0", diag.consoleErrors.length === 0, diag.consoleErrors.slice(0, 5).join(" | "));
    check("cumulative pageerrors 0", diag.pageErrors.length === 0, diag.pageErrors.slice(0, 5).join(" | "));
    check("cumulative bad responses 0", diag.badResponses.length === 0, diag.badResponses.slice(0, 5).join(" | "));
    check("no external requests", diag.externalRequests.length === 0, diag.externalRequests.slice(0, 5).join(" | "));
  } finally {
    await browser.close();
    server.close();
  }

  const uniqueFailures = Array.from(new Set(failures));
  if (uniqueFailures.length > 0) {
    console.error(`\n集成冒烟失败 ${uniqueFailures.length} 项：`);
    for (const item of uniqueFailures) console.error(`  FAIL ${item}`);
    process.exitCode = 1;
  } else {
    console.log(`集成冒烟通过：${notes.filter((n) => n.startsWith("PASS")).length} 项检查全部成功。`);
    const shots = notes.filter((n) => n.startsWith("SHOT"));
    console.log(`截图 ${shots.length} 张：`);
    for (const shot of shots) console.log(`  ${shot.slice(5)}`);
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
