#!/usr/bin/env node
/**
 * tests/verify-overview.cjs — 运行概览单路由冒烟（临时脚本，可删除）。
 * 复用 tests/pw.cjs 解析 Playwright 与本地静态服务器，避免版本/revision 错配。
 */
"use strict";

const path = require("path");
const { resolvePlaywright, createServer, attachDiagnostics, launchChromium } = require("./pw.cjs");

const OUT = path.join(__dirname, "screenshots", "overview-smoke.png");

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

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const diag = attachDiagnostics(page, base);
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="view-title"]', { timeout: 8000 });
    await page.waitForSelector('[data-testid="kpi-strip"]', { timeout: 8000 });

    check("title", (await page.textContent('[data-testid="view-title"]')).trim() === "运行概览");
    const kpiCount = await page.locator('[data-testid="kpi-strip"] > .el-kpi').count();
    check("kpi-strip 6 cells", kpiCount === 6, `got ${kpiCount}`);

    await page.waitForSelector('[data-testid="channel-load-table"] tbody tr', { timeout: 8000 });
    const rowCount = await page.locator('[data-testid="channel-load-table"] tbody tr').count();
    check("channel rows >= 4", rowCount >= 4, `got ${rowCount}`);

    for (const id of ["trend-chart", "fault-list", "control-audit-list", "forward-queue-list"]) {
      check(`testid ${id}`, (await page.locator(`[data-testid="${id}"]`).count()) === 1);
    }

    // 趋势图：悬停出现浮标，切换指标后浮标仍在。
    const trend = page.locator('[data-testid="trend-chart"]');
    await trend.hover();
    await page.waitForTimeout(120);
    const tooltipVisible = await page.locator('[data-testid="trend-chart"] .el-chart-tooltip:not([hidden])').count();
    check("trend tooltip on hover", tooltipVisible > 0);
    const segButtons = page.locator('[data-testid="trend-metric"] .el-seg');
    check("trend metric options 3", (await segButtons.count()) === 3);
    await segButtons.nth(1).click();
    await page.waitForTimeout(80);
    const activeLabel = (await page.locator('[data-testid="trend-metric"] .el-seg[aria-pressed="true"]').textContent()).trim();
    check("trend metric switched", activeLabel.includes("超时"), activeLabel);
    await page.waitForTimeout(1400); // 跨过一次 tick 刷新后指标选择必须保留
    const activeAfterTick = (await page.locator('[data-testid="trend-metric"] .el-seg[aria-pressed="true"]').textContent()).trim();
    const legendAfterTick = (await page.textContent('[data-testid="trend-chart"] .el-chart-legend')).trim();
    check("trend metric survives tick", activeAfterTick.includes("超时") && legendAfterTick.includes("超时"), `${activeAfterTick} / ${legendAfterTick}`);
    await trend.hover();
    await page.waitForTimeout(80);
    check(
      "trend tooltip after switch",
      (await page.locator('[data-testid="trend-chart"] .el-chart-tooltip:not([hidden])').count()) > 0,
    );

    // 控制审计中的结果未知记录必须带禁止自动重试说明
    const unknownNote = await page.evaluate(() =>
      document.body.textContent.includes("可能已送达设备，禁止自动重试"),
    );
    check("unknown_timeout warning note", unknownNote);

    // 刷新按钮可用
    await page.click('[data-testid="overview-refresh"]');
    await page.waitForTimeout(500);
    check("refresh button enabled", !(await page.locator('[data-testid="overview-refresh"]').isDisabled()));

    // 行内快捷按钮：设备管理 / 通信诊断
    await page.click('[data-testid="channel-open-devices-ch_rs485_1"]');
    await page.waitForFunction(() => window.location.hash.startsWith("#/devices?channel=ch_rs485_1"), { timeout: 4000 });
    check("inline devices action", true);
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="channel-open-diag-ch_rs485_1"]', { timeout: 8000 });
    await page.click('[data-testid="channel-open-diag-ch_rs485_1"]');
    await page.waitForFunction(() => window.location.hash.startsWith("#/diagnostics?channel=ch_rs485_1"), { timeout: 4000 });
    check("inline diagnostics action", true);

    // 行点击进入设备管理携带 channel；Shift+行点击进入诊断
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="channel-row-ch_rs485_1"]', { timeout: 8000 });
    await page.click('[data-testid="channel-row-ch_rs485_1"]');
    await page.waitForFunction(() => window.location.hash.startsWith("#/devices?channel=ch_rs485_1"), { timeout: 4000 });
    check("row click -> devices channel", true);
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="channel-row-ch_rs485_1"]', { timeout: 8000 });
    await page.locator('[data-testid="channel-row-ch_rs485_1"]').click({ modifiers: ["Shift"] });
    await page.waitForFunction(() => window.location.hash.startsWith("#/diagnostics?channel=ch_rs485_1"), { timeout: 4000 });
    check("shift row click -> diagnostics channel", true);
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="kpi-strip"]', { timeout: 8000 });

    // empty 场景
    await page.selectOption('[data-testid="scenario-select"]', "empty");
    await page.waitForSelector('[data-testid="overview-empty"]', { timeout: 8000 });
    check("empty overview", true);
    check("empty no kpi", (await page.locator('[data-testid="kpi-strip"]').count()) === 0);

    // storage_degraded 场景
    await page.selectOption('[data-testid="scenario-select"]', "storage_degraded");
    await page.waitForSelector('[data-testid="overview-storage-degraded"]', { timeout: 8000 });
    check("storage degraded banner", true);
    check("storage kpi present", (await page.locator('[data-testid="kpi-strip"]').count()) === 1);

    // core_offline 场景：数据冻结提示且保留最后已知表格
    await page.selectOption('[data-testid="scenario-select"]', "core_offline");
    await page.waitForSelector('[data-testid="overview-core-offline"]', { timeout: 8000 });
    await page.waitForSelector('[data-testid="channel-load-table"] tbody tr', { timeout: 4000 });
    const frozenRows = await page.locator('[data-testid="channel-load-table"] tbody tr').count();
    check("core_offline keeps last topology", frozenRows >= 4, `got ${frozenRows}`);
    const statusText = (await page.textContent('[data-testid="overview-updated"]')).trim();
    check("core_offline frozen status", /已冻结/.test(statusText), statusText);

    // 窄屏：无页面级横向滚动，表格局部横滚
    await page.selectOption('[data-testid="scenario-select"]', "normal");
    await page.waitForSelector('[data-testid="kpi-strip"]', { timeout: 8000 });
    await page.setViewportSize({ width: 360, height: 780 });
    await page.waitForTimeout(500);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    check("no page-level overflow at 360", overflow <= 1, `overflow ${overflow}`);
    const wrapOverflow = await page.evaluate(() => {
      const wrap = document.querySelector('[data-testid="channel-load-table"]');
      return wrap ? { client: wrap.clientWidth, scroll: wrap.scrollWidth } : null;
    });
    check(
      "table is locally contained or scrolls locally",
      Boolean(wrapOverflow) && wrapOverflow.scroll >= wrapOverflow.client,
      JSON.stringify(wrapOverflow),
    );

    // 回到宽屏截图
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: OUT, fullPage: true });

    check("no console errors", diag.consoleErrors.length === 0, diag.consoleErrors.join(" | "));
    check("no page errors", diag.pageErrors.length === 0, diag.pageErrors.join(" | "));
    check("no failed requests", diag.failedRequests.length === 0, diag.failedRequests.join(" | "));
    check("no bad local responses", diag.badResponses.length === 0, diag.badResponses.join(" | "));
    check("no external requests", diag.externalRequests.length === 0, diag.externalRequests.join(" | "));

    console.log(notes.join("\n"));
    if (diag.consoleWarnings.length) console.log("warnings:", diag.consoleWarnings.join(" | "));
    if (failures.length) {
      console.error("FAILURES:\n" + failures.join("\n"));
      process.exitCode = 1;
    } else {
      console.log("OVERVIEW_SMOKE_OK", OUT);
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((error) => {
  console.error("SMOKE CRASH:", error && error.stack ? error.stack : error);
  process.exit(1);
});
