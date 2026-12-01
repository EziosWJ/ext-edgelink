#!/usr/bin/env node
/**
 * tests/scenario-matrix.cjs — 5 种 Mock 场景 × 9 路由的加载矩阵。
 *
 * 目的：证明每个场景下每个路由都能挂载、无未捕获错误、无页面级横向滚动，
 * 且全局离线/存储降级横幅在对应场景出现。它不替代各视图的深度交互验收。
 *
 * 输出：tests/reports/scenario-matrix.json
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { resolvePlaywright, createServer, attachDiagnostics, launchChromium } = require("./pw.cjs");

const ROOT = path.resolve(__dirname, "..");
const REPORTS = path.join(ROOT, "tests", "reports");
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
const SCENARIOS = ["normal", "comm_faults", "core_offline", "storage_degraded", "empty"];

async function main() {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true, args: ["--no-sandbox"] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const diag = attachDiagnostics(page, base);
  const results = [];
  let failed = 0;

  try {
    await page.goto(`${base}/#/overview`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="view-title"]', { timeout: 10000 });

    for (const scenario of SCENARIOS) {
      await page.selectOption('[data-testid="scenario-select"]', scenario);
      await page.waitForTimeout(900);
      const bannerState = {
        core: await page.locator('[data-testid="banner-core-offline"]').isVisible().catch(() => false),
        storage: await page.locator('[data-testid="banner-storage"]').isVisible().catch(() => false),
      };
      const scenarioOk =
        scenario === "core_offline"
          ? bannerState.core
          : scenario === "storage_degraded"
            ? bannerState.storage
            : scenario === "comm_faults" || scenario === "normal" || scenario === "empty"
              ? !bannerState.core && !bannerState.storage
              : true;
      for (const [route, expectedTitle] of ROUTES) {
        const start = {
          console: diag.consoleErrors.length,
          page: diag.pageErrors.length,
          failed: diag.failedRequests.length,
          bad: diag.badResponses.length,
          external: diag.externalRequests.length,
        };
        try {
          await page.evaluate((hash) => {
            window.location.hash = hash;
          }, `#/${route}`);
          await page.waitForFunction(
            (title) => {
              const node = document.querySelector('[data-testid="view-title"]');
              return node && node.textContent.trim() === title;
            },
            expectedTitle,
            { timeout: 10000 },
          );
          await page.waitForTimeout(200);
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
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
          results.push({ scenario, route, ok, overflow, bannerOk: scenarioOk, problems });
          if (!ok || !scenarioOk) failed += 1;
          console.log(`${ok && scenarioOk ? "PASS" : "FAIL"}  ${scenario}/${route} — overflow=${overflow}px; banner=${JSON.stringify(bannerState)}`);
        } catch (error) {
          failed += 1;
          results.push({ scenario, route, ok: false, error: error && error.message ? error.message : String(error) });
          console.log(`FAIL  ${scenario}/${route} — ${error && error.message ? error.message : error}`);
        }
      }
    }
    await page.selectOption('[data-testid="scenario-select"]', "normal");
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }

  const report = {
    generatedAt: new Date().toISOString(),
    total: results.length,
    passed: results.length - failed,
    failed,
    results,
  };
  fs.writeFileSync(path.join(REPORTS, "scenario-matrix.json"), JSON.stringify(report, null, 2));
  console.log(`\nscenario-matrix: ${report.passed}/${report.total} passed, ${report.failed} failed`);
  console.log(`report: ${path.join(REPORTS, "scenario-matrix.json")}`);
  if (failed > 0) process.exitCode = 1;
}

main();
