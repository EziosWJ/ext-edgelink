#!/usr/bin/env node
/**
 * tests/polish-shots.cjs — P1 UI 精修补充截图（规格 §6.3）。
 *
 * 覆盖 final-shots.cjs（1440×900 × 9 路由 × 明/暗）之外的验收视口与场景：
 *   - 960×720 `#/devices`（三栏 → 双栏的检查器行为）
 *   - 390×844 `#/overview`（窄屏 KPI 网格与顶栏）
 *   - `core_offline` 场景 `#/overview`（冻结态）
 *   - `empty` 场景 `#/overview`（空状态引导）
 * 每个组合均输出浅色与深色截图，并检查 console error / pageerror / 失败请求 /
 * 页面级横向溢出。
 *
 * 输出：tests/screenshots/polish-*.png 与 tests/reports/polish-shots.json
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { resolvePlaywright, launchChromium, createServer, attachDiagnostics } = require("./pw.cjs");

const ROOT = path.resolve(__dirname, "..");
const SHOTS = path.join(ROOT, "tests", "screenshots");
const REPORTS = path.join(ROOT, "tests", "reports");
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(REPORTS, { recursive: true });

async function waitRoute(page, title) {
  await page.waitForFunction(
    (expected) => {
      const node = document.querySelector('[data-testid="view-title"]');
      return node && node.textContent.trim() === expected;
    },
    title,
    { timeout: 10000 },
  );
}

async function gotoHash(page, hash, title) {
  await page.evaluate((value) => {
    window.location.hash = value;
  }, hash);
  await waitRoute(page, title);
  await page.waitForTimeout(350);
}

async function selectScenario(page, scenario) {
  await page.selectOption('[data-testid="scenario-select"]', scenario);
  await page.waitForTimeout(900);
}

async function capture(page, diag, name, results) {
  const start = {
    console: diag.consoleErrors.length,
    page: diag.pageErrors.length,
    failed: diag.failedRequests.length,
    bad: diag.badResponses.length,
    external: diag.externalRequests.length,
  };
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  const file = path.join(SHOTS, `${name}.png`);
  await page.screenshot({ path: file });
  const problems = {
    console: diag.consoleErrors.slice(start.console),
    page: diag.pageErrors.slice(start.page),
    failed: diag.failedRequests.slice(start.failed),
    bad: diag.badResponses.slice(start.bad),
    external: diag.externalRequests.slice(start.external),
  };
  const ok =
    overflow <= 1 &&
    problems.console.length === 0 &&
    problems.page.length === 0 &&
    problems.failed.length === 0 &&
    problems.bad.length === 0 &&
    problems.external.length === 0;
  results.push({ name, file, overflow, ok, problems });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} — overflow=${overflow}px`);
}

async function runTheme(browser, base, theme, results) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: theme === "dark" ? "dark" : "light",
  });
  await context.addInitScript((value) => {
    try {
      window.localStorage.setItem("godesk-theme", value);
    } catch {
      /* storage unavailable */
    }
  }, theme);
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  const suffix = theme === "dark" ? "-dark" : "";

  await page.goto(`${base}/#/overview`, { waitUntil: "domcontentloaded" });
  await waitRoute(page, "运行概览");
  await page.waitForTimeout(350);

  await selectScenario(page, "core_offline");
  await capture(page, diag, `polish-core_offline-overview${suffix}`, results);

  await selectScenario(page, "empty");
  await capture(page, diag, `polish-empty-overview${suffix}`, results);

  await selectScenario(page, "normal");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(450);
  await capture(page, diag, `polish-390-overview${suffix}`, results);

  await page.setViewportSize({ width: 960, height: 720 });
  await gotoHash(page, "#/devices", "设备管理");
  await capture(page, diag, `polish-960-devices${suffix}`, results);

  await context.close();
}

async function main() {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true, args: ["--no-sandbox"] });
  const results = [];
  try {
    await runTheme(browser, base, "light", results);
    await runTheme(browser, base, "dark", results);
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
  const failed = results.filter((item) => !item.ok);
  const report = {
    generatedAt: new Date().toISOString(),
    base,
    total: results.length,
    passed: results.length - failed.length,
    failed: failed.length,
    results,
  };
  fs.writeFileSync(path.join(REPORTS, "polish-shots.json"), JSON.stringify(report, null, 2));
  console.log(`\npolish-shots: ${report.passed}/${report.total} passed, ${report.failed} failed`);
  console.log(`report: ${path.join(REPORTS, "polish-shots.json")}`);
  if (failed.length > 0) process.exitCode = 1;
}

main();
