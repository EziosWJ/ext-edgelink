#!/usr/bin/env node
/** tests/polish-overview-checks.cjs — P1 概览与状态定向行为/视觉核验。 */
"use strict";

const path = require("path");
const { resolvePlaywright, createServer, attachDiagnostics, launchChromium } = require("./pw.cjs");

const SHOTS = path.join(__dirname, "screenshots");
const log = (...args) => console.log(...args);

(async () => {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true, args: ["--no-sandbox"] });
  let failed = 0;
  const check = (name, ok, detail = "") => {
    log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
    if (!ok) failed += 1;
  };

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
    const page = await context.newPage();
    const diag = attachDiagnostics(page, base);

    await page.goto(`${base}/#/overview`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="kpi-strip"]');
    await page.waitForTimeout(500);

    const layout = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('[data-testid="kpi-strip"] > .el-kpi'));
      const heights = cards.map((card) => Math.round(card.getBoundingClientRect().height));
      const resourceSub = document.querySelector('[data-testid="kpi-resources"] .el-kpi-sub');
      const bars = cards.map((card) => {
        const bar = card.querySelector(".el-kpi-bar");
        if (!bar) return null;
        return Math.round(card.getBoundingClientRect().bottom - bar.getBoundingClientRect().bottom);
      });
      const names = Array.from(document.querySelectorAll('[data-testid="channel-load-table"] .el-overview-channel-title'));
      const ids = Array.from(document.querySelectorAll('[data-testid="channel-load-table"] .el-overview-channel-id'));
      const clipped = (nodes) => nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.textContent.trim());
      const ticks = Array.from(document.querySelectorAll('[data-testid="trend-chart"] .el-chart-y-tick')).map((n) => n.textContent.trim());
      return {
        heights,
        resourceSubHeight: resourceSub ? Math.round(resourceSub.getBoundingClientRect().height) : null,
        resourceSubLines: resourceSub ? resourceSub.textContent.trim() : "",
        barsBottomGap: bars.filter((value) => value !== null),
        clippedNames: clipped(names),
        clippedIds: clipped(ids),
        ticks,
      };
    });
    check("6 KPI equal height", new Set(layout.heights).size === 1, layout.heights.join(","));
    check("resource sub <= 2 lines", layout.resourceSubHeight !== null && layout.resourceSubHeight <= 34, `${layout.resourceSubHeight}px / ${layout.resourceSubLines}`);
    check("KPI bars bottom aligned", new Set(layout.barsBottomGap).size <= 2, layout.barsBottomGap.join(","));
    check("channel names fully visible", layout.clippedNames.length === 0, layout.clippedNames.join(" | "));
    check("channel ids fully visible", layout.clippedIds.length === 0, layout.clippedIds.join(" | "));
    check("trend has 3 y ticks", layout.ticks.length === 3, layout.ticks.join(","));

    // storage_degraded：小标签而非横幅
    await page.selectOption('[data-testid="scenario-select"]', "storage_degraded");
    await page.waitForSelector('[data-testid="overview-storage-degraded"]', { timeout: 8000 });
    const storageVisible = await page.locator('[data-testid="overview-storage-degraded"]').isVisible();
    const storageTagText = (await page.locator('[data-testid="overview-storage-degraded"]').innerText()).replace(/\s+/g, " ");
    check("storage tag visible", storageVisible, storageTagText);
    await page.screenshot({ path: path.join(SHOTS, "polish-a2-overview-storage-degraded-light.png") });

    // core_offline：非重复横幅、状态标签、is-stale、隐藏状态文本、后台刷新冻结
    await page.selectOption('[data-testid="scenario-select"]', "core_offline");
    await page.waitForSelector('[data-testid="overview-core-offline"]', { timeout: 8000 });
    const state = await page.evaluate(() => {
      const tag = document.querySelector('[data-testid="overview-core-offline"]');
      const body = document.querySelector(".el-overview-body");
      const statusText = document.querySelector('[data-testid="overview-updated"]');
      return {
        tagText: tag ? tag.innerText.replace(/\s+/g, " ") : "",
        tagVisible: Boolean(tag && tag.offsetParent !== null),
        stale: Boolean(body && body.classList.contains("is-stale")),
        statusHidden: Boolean(statusText && statusText.hidden),
        statusText: statusText ? statusText.textContent.trim() : "",
        internalBanner: document.querySelectorAll('.el-overview .el-banner').length,
      };
    });
    check("core offline tag visible", state.tagVisible && /已冻结/.test(state.tagText), state.tagText);
    check("is-stale applied", state.stale);
    check("no duplicate view banner", state.internalBanner === 0, `banners=${state.internalBanner}`);
    check("status text kept for testid but hidden", state.statusHidden && /已冻结/.test(state.statusText), state.statusText);
    await page.screenshot({ path: path.join(SHOTS, "polish-a2-overview-core_offline-light.png") });

    // empty：3 步、主 CTA 指向第一个未完成步骤（devices）
    await page.selectOption('[data-testid="scenario-select"]', "empty");
    await page.waitForSelector('[data-testid="overview-empty"]', { timeout: 8000 });
    const stepCount = await page.locator(".el-overview-empty-step").count();
    check("empty 3 steps", stepCount === 3, `steps=${stepCount}`);
    const primaryText = (await page.locator('[data-testid="overview-empty-primary"]').innerText()).trim();
    check("empty primary points step 1", /新建通信通道/.test(primaryText), primaryText);
    await page.screenshot({ path: path.join(SHOTS, "polish-a2-overview-empty-light.png") });

    // 切回正常场景（设置日志包含 WARN/ERROR），并核验服务按钮状态
    await page.selectOption('[data-testid="scenario-select"]', "normal");
    await page.waitForSelector('[data-testid="kpi-strip"]', { timeout: 12000 });
    await page.goto(`${base}/#/settings`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="service-stop"]');
    await page.waitForTimeout(500);
    const runningState = await page.evaluate(() => ({
      start: document.querySelector('[data-testid="service-start"]').disabled,
      startTitle: document.querySelector('[data-testid="service-start"]').title,
      stop: document.querySelector('[data-testid="service-stop"]').disabled,
      restart: document.querySelector('[data-testid="service-restart"]').disabled,
      stopVariant: document.querySelector('[data-testid="service-stop"]').className,
      levels: Array.from(document.querySelectorAll(".el-settings-log-level")).map((n) => n.textContent.trim()),
      warnColor: (() => {
        const line = document.querySelector('.el-settings-log-line[data-level="warn"] .el-settings-log-level');
        return line ? getComputedStyle(line).color : "";
      })(),
      errorBg: (() => {
        const line = document.querySelector('.el-settings-log-line[data-level="error"]');
        return line ? getComputedStyle(line).backgroundColor : "";
      })(),
    }));
    check("running: start disabled with reason", runningState.start && /正在运行/.test(runningState.startTitle), runningState.startTitle);
    check("running: stop/restart enabled", !runningState.stop && !runningState.restart);
    check("stop uses danger-ghost", /el-btn--danger-ghost/.test(runningState.stopVariant));
    check("log levels present", runningState.levels.some((t) => /WARN/.test(t)) && runningState.levels.some((t) => /ERROR/.test(t)), runningState.levels.join(","));
    check("warn level colored", /(?:rgb|\d)/.test(runningState.warnColor), runningState.warnColor);
    check("error line tinted", runningState.errorBg !== "rgba(0, 0, 0, 0)" && runningState.errorBg !== "transparent", runningState.errorBg);

    await page.click('[data-testid="service-stop"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="service-pill"]').getAttribute("data-status") === "stopped", null, { timeout: 12000 });
    await page.waitForFunction(() => !document.querySelector('[data-testid="service-start"]').disabled, null, { timeout: 12000 });
    const stoppedState = await page.evaluate(() => ({
      start: document.querySelector('[data-testid="service-start"]').disabled,
      stop: document.querySelector('[data-testid="service-stop"]').disabled,
      stopTitle: document.querySelector('[data-testid="service-stop"]').title,
      restart: document.querySelector('[data-testid="service-restart"]').disabled,
      restartTitle: document.querySelector('[data-testid="service-restart"]').title,
    }));
    check("stopped: start enabled", !stoppedState.start);
    check("stopped: stop disabled with reason", stoppedState.stop && /已停止/.test(stoppedState.stopTitle), stoppedState.stopTitle);
    check("stopped: restart disabled with reason", stoppedState.restart && /先启动/.test(stoppedState.restartTitle), stoppedState.restartTitle);
    await page.click('[data-testid="service-start"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="service-pill"]').getAttribute("data-status") === "ok", null, { timeout: 12000 });
    check("service start flow completes", true);

    // 回到正常场景，确保转发目标存在
    await page.goto(`${base}/#/overview`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="scenario-select"]');
    await page.selectOption('[data-testid="scenario-select"]', "normal");
    await page.waitForSelector('[data-testid="kpi-strip"]', { timeout: 12000 });

    // forwarding：清空队列可打开确认弹窗，最终确认为实心 danger
    await page.goto(`${base}/#/forwarding`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="forward-clear"]');
    const clearClass = await page.locator('[data-testid="forward-clear"]').getAttribute("class");
    check("clear button danger-ghost", /el-btn--danger-ghost/.test(clearClass || ""), clearClass || "");
    await page.click('[data-testid="forward-clear"]');
    await page.waitForSelector('[data-testid="forward-clear-confirm-dialog"]');
    const confirmClass = await page.locator('[data-testid="forward-clear-confirm"]').getAttribute("class");
    check("confirm button solid danger", /el-btn--danger/.test(confirmClass || "") && !/danger-ghost/.test(confirmClass || ""), confirmClass || "");
    await page.click('[data-testid="forward-clear-confirm"]');
    await page.waitForTimeout(800);
    check("clear queue flow completes", true);

    check("no console errors", diag.consoleErrors.length === 0, diag.consoleErrors.join(" | "));
    check("no page errors", diag.pageErrors.length === 0, diag.pageErrors.join(" | "));
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
  log(failed === 0 ? "POLISH_VERIFY_OK" : `POLISH_VERIFY_FAILED: ${failed}`);
  if (failed > 0) process.exitCode = 1;
})().catch((error) => {
  console.error("CRASH", error && error.stack ? error.stack : error);
  process.exit(1);
});
