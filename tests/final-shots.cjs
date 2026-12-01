#!/usr/bin/env node
/**
 * tests/final-shots.cjs — 9 路由 × 浅/深主题的最终视觉回归与截图。
 *
 * - 复用 tests/pw.cjs 的 resolvePlaywright()/createServer()/attachDiagnostics()。
 * - 每个路由在 1440×900 下分别以 light / dark 加载一次，检查：
 *   页面标题、view-title、console error、pageerror、失败请求、外部请求、页面级横向溢出。
 * - 截图输出 tests/screenshots/final-<route>.png 与 final-<route>-dark.png。
 * - 报告输出 tests/reports/final-visual.json。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { resolvePlaywright, createServer, attachDiagnostics, launchChromium } = require("./pw.cjs");

const ROOT = path.resolve(__dirname, "..");
const SHOTS = path.join(ROOT, "tests", "screenshots");
const REPORTS = path.join(ROOT, "tests", "reports");
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(REPORTS, { recursive: true });

const ROUTES = [
  ["overview", "运行概览"],
  ["devices", "设备管理"],
  ["templates", "设备模板"],
  ["rules", "规则编排"],
  ["data", "数据管理"],
  ["forwarding", "数据转发"],
  ["slave", "从站映射"],
  ["diagnostics", "通信诊断"],
  ["settings", "系统设置"],
];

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

  for (const [route, title] of ROUTES) {
    const startErrors = {
      console: diag.consoleErrors.length,
      page: diag.pageErrors.length,
      failed: diag.failedRequests.length,
      bad: diag.badResponses.length,
      external: diag.externalRequests.length,
    };
    try {
      await page.goto(`${base}/#/${route}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('[data-testid="view-title"]', { timeout: 10000 });
      await page.waitForTimeout(350);
      const actualTitle = (await page.locator('[data-testid="view-title"]').textContent()).trim();
      const resolvedTheme = await page.evaluate(() => document.documentElement.dataset.theme);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      const suffix = theme === "dark" ? "-dark" : "";
      await page.screenshot({ path: path.join(SHOTS, `final-${route}${suffix}.png`) });
      const newProblems = {
        console: diag.consoleErrors.slice(startErrors.console),
        page: diag.pageErrors.slice(startErrors.page),
        failed: diag.failedRequests.slice(startErrors.failed),
        bad: diag.badResponses.slice(startErrors.bad),
        external: diag.externalRequests.slice(startErrors.external),
      };
      const ok =
        actualTitle === title &&
        resolvedTheme === theme &&
        overflow <= 1 &&
        newProblems.console.length === 0 &&
        newProblems.page.length === 0 &&
        newProblems.failed.length === 0 &&
        newProblems.bad.length === 0 &&
        newProblems.external.length === 0;
      results.push({ route, theme, title: actualTitle, resolvedTheme, overflow, ok, problems: newProblems });
      console.log(
        `${ok ? "PASS" : "FAIL"}  ${route} ${theme} — title=${actualTitle}; theme=${resolvedTheme}; overflow=${overflow}px`,
      );
    } catch (error) {
      results.push({ route, theme, ok: false, error: error && error.message ? error.message : String(error) });
      console.log(`FAIL  ${route} ${theme} — ${error && error.message ? error.message : error}`);
    }
  }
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
  fs.writeFileSync(path.join(REPORTS, "final-visual.json"), JSON.stringify(report, null, 2));
  console.log(`\nfinal-visual: ${report.passed}/${report.total} passed, ${report.failed} failed`);
  console.log(`report: ${path.join(REPORTS, "final-visual.json")}`);
  if (failed.length > 0) process.exitCode = 1;
}

main();
