#!/usr/bin/env node
/**
 * tests/verify-diagnostics.cjs — 通信诊断视图单路由冒烟（临时验收脚本）。
 *
 * 使用 tests/pw.cjs 的 Playwright 解析与静态服务器，验证：
 *  - 报文表渲染、行选中译码、结果过滤；
 *  - slave=0 前端拦截、写功能码警示与二次确认、发送结果帧；
 *  - 抓包启动/倒计时/停止摘要、导出下载；
 *  - empty / core_offline / storage_degraded 场景不白屏且提示可见；
 *  - 360px 无页面级横向滚动并截图。
 */
"use strict";

const path = require("path");
const fs = require("fs");
const { resolvePlaywright, createServer, attachDiagnostics, launchChromium } = require("./pw.cjs");

const OUT = path.join(__dirname, "screenshots");
fs.mkdirSync(OUT, { recursive: true });

function fail(message) {
  throw new Error(message);
}

async function main() {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const diag = attachDiagnostics(page, base);
  const consoleLines = [];
  page.on("console", (msg) => {
    if (msg.type() === "warning" || msg.type() === "error") {
      consoleLines.push(`[${msg.type()}] ${msg.text()}`);
    }
  });

  try {
    await page.goto(`${base}/#/diagnostics`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="view-title"]', { timeout: 8000 });
    const title = await page.locator('[data-testid="view-title"]').innerText();
    if (!title.includes("通信诊断")) fail(`标题异常：${title}`);

    await page.waitForSelector('[data-testid="frame-table"] tbody tr[data-row-key]', {
      timeout: 8000,
    });
    const initialRows = await page.locator('[data-testid="frame-table"] tbody tr[data-row-key]').count();
    if (initialRows < 5) fail(`初始报文行过少：${initialRows}`);

    // 行选中 → 自动切到译码器。
    await page.locator('[data-testid="frame-table"] tbody tr[data-row-key]').first().click();
    await page.waitForSelector('[data-testid="frame-decoder"] .el-diag-decoder-head', {
      timeout: 4000,
    });
    const decoderText = await page.locator('[data-testid="frame-decoder"]').innerText();
    if (!/MBAP|RTU|功能码|CRC/.test(decoderText)) fail("译码器未显示协议字段");

    // 暂停 / 手动刷新 / 继续。
    await page.click('[data-testid="diag-pause"]');
    if ((await page.getAttribute('[data-testid="diag-pause"]', "aria-pressed")) !== "true") {
      fail("暂停按钮未进入按下状态");
    }
    await page.click('[data-testid="diag-refresh"]');
    await page.waitForTimeout(250);
    await page.click('[data-testid="diag-pause"]');
    await page.waitForTimeout(350);

    const autoBefore = await page.getAttribute('[data-testid="diag-autoscroll"]', "aria-pressed");
    await page.click('[data-testid="diag-autoscroll"]');
    const autoAfter = await page.getAttribute('[data-testid="diag-autoscroll"]', "aria-pressed");
    if (autoBefore === autoAfter) fail("自动滚屏开关状态未切换");
    await page.click('[data-testid="diag-autoscroll"]');

    // 通道统计面板。
    await page.click('[data-testid="diag-tab-stats"]');
    await page.waitForSelector('[data-testid="diag-stats"] .el-diag-stat-card', { timeout: 4000 });
    const statsText = await page.locator('[data-testid="diag-stats"]').innerText();
    if (!/总数/.test(statsText) || !/P95/.test(statsText)) fail("通道统计缺少字段");
    await page.click('[data-testid="diag-tab-decoder"]');

    // 结果过滤 ok（normal 场景无超时，异常过滤放到 comm_faults）。
    await page.selectOption('[data-testid="diag-result-filter"]', "ok");
    await page.waitForTimeout(250);
    const okRows = await page.locator('[data-testid="frame-table"] tbody tr[data-row-key]').count();
    if (okRows < 1) fail("ok 过滤后没有报文");
    await page.selectOption('[data-testid="diag-result-filter"]', "all");
    await page.waitForTimeout(250);

    // 手动发送：slave=0 拦截 → 合法写请求 → 二次确认。
    await page.click('[data-testid="diag-tab-manual"]');
    await page.locator('[data-testid="manual-address-mode"] button', { hasText: "PLC 编号" }).click();
    if ((await page.inputValue('[data-testid="manual-address"]')) !== "40001") {
      fail("地址制式切换未互转为 PLC 40001");
    }
    await page.locator('[data-testid="manual-address-mode"] button', { hasText: "0-based" }).click();
    if ((await page.inputValue('[data-testid="manual-address"]')) !== "0") {
      fail("地址制式切换未互转回 0-based 0");
    }
    await page.fill('[data-testid="manual-slave"]', "0");
    await page.waitForTimeout(80);
    const slaveErrorVisible = await page.locator('[data-testid="manual-slave-error"]').isVisible();
    if (!slaveErrorVisible) fail("slave=0 未显示内联错误");
    const slaveErrorText = await page.locator('[data-testid="manual-slave-error"]').innerText();
    if (!slaveErrorText.includes("1–247")) fail(`slave 错误文案异常：${slaveErrorText}`);
    if (!(await page.locator('[data-testid="manual-send"]').isDisabled())) fail("slave=0 时发送按钮未禁用");

    await page.fill('[data-testid="manual-slave"]', "1");
    await page.selectOption('[data-testid="manual-fc"]', "6");
    await page.waitForTimeout(80);
    if (!(await page.locator('[data-testid="manual-write-warning"]').isVisible())) {
      fail("写功能码警示未显示");
    }
    const warningText = await page.locator('[data-testid="manual-write-warning"]').innerText();
    if (!warningText.includes("NoRetry")) fail("写报文警示缺少 NoRetry");

    await page.click('[data-testid="manual-send"]');
    await page.waitForSelector('[data-testid="manual-confirm"]', { timeout: 4000 });
    await page.click('[data-testid="manual-confirm"]');
    await page.waitForTimeout(350);
    const toastText = await page.locator(".el-toast").allInnerTexts();
    if (!toastText.some((text) => /写报文已发送|手动报文/.test(text))) {
      fail("写报文发送后缺少 toast");
    }
    const manualRows = await page.locator('[data-testid="frame-table"] tbody tr[data-row-key]').count();
    if (manualRows <= initialRows) fail("手动发送后报文流未插入新帧");
    const decoderAfter = await page.locator('[data-testid="frame-decoder"]').innerText();
    if (!/功能码|PDU|原始帧/.test(decoderAfter)) fail("手动 TX 未自动选中并译码");

    // 写功能码字节数校验：0F 数量 2 只需 1 字节。
    await page.click('[data-testid="diag-tab-manual"]');
    await page.selectOption('[data-testid="manual-fc"]', "15");
    await page.fill('[data-testid="manual-quantity"]', "2");
    await page.fill('[data-testid="manual-data"]', "00 64");
    await page.waitForTimeout(80);
    if (!(await page.locator('[data-testid="manual-data-error"]').isVisible())) {
      fail("0F 字节数不匹配未显示错误");
    }
    if (!(await page.locator('[data-testid="manual-send"]').isDisabled())) fail("0F 字节数不匹配仍可发送");
    await page.fill('[data-testid="manual-data"]', "FF");
    await page.waitForTimeout(80);
    if (await page.locator('[data-testid="manual-data-error"]').isVisible()) {
      fail("0F 合法数据仍显示字节数错误");
    }

    // 抓包：配置 → 进度 → 停止摘要。
    await page.click('[data-testid="capture-toggle"]');
    await page.waitForSelector('[data-testid="capture-duration"]', { timeout: 4000 });
    await page.fill('[data-testid="capture-duration"]', "5");
    await page.fill('[data-testid="capture-size"]', "2");
    await page.click('[data-testid="capture-start"]');
    await page.waitForTimeout(1200);
    if (!(await page.locator('[data-testid="capture-progress"]').isVisible())) {
      fail("抓包进度条未显示");
    }
    const progressText = await page.locator('[data-testid="capture-progress"]').innerText();
    if (!/抓包进行中|剩余/.test(progressText)) fail(`抓包进度文案异常：${progressText}`);

    // 导出下载。
    const downloadPromise = page.waitForEvent("download", { timeout: 5000 }).catch(() => null);
    await page.click('[data-testid="diag-export"]');
    const download = await downloadPromise;
    if (!download) fail("导出未触发下载");
    if (!/\.txt$/.test(download.suggestedFilename())) fail("导出文件名不是 .txt");

    // 停止抓包并出现摘要。
    await page.click('[data-testid="capture-stop-inline"]');
    await page.waitForTimeout(300);
    const summaryVisible = await page.locator('[data-testid="capture-summary"]').isVisible();
    if (!summaryVisible) fail("停止抓包后未显示摘要");
    const summaryText = await page.locator('[data-testid="capture-summary"]').innerText();
    if (!/抓包结束/.test(summaryText)) fail(`抓包摘要异常：${summaryText}`);

    await page.click('[data-testid="diag-tab-decoder"]');
    await page.waitForTimeout(4800);
    await page.screenshot({ path: path.join(OUT, "diagnostics-smoke.png"), fullPage: false });

    // 清空缓冲（local 清空后立即为空；下一次 tick 前检查）。
    await page.click('[data-testid="diag-clear"]');
    await page.waitForTimeout(150);
    const rowsAfterClear = await page.locator('[data-testid="frame-table"] tbody tr[data-row-key]').count();
    if (rowsAfterClear !== 0) fail(`清空后仍有 ${rowsAfterClear} 行报文`);

    // 五种场景：empty / core_offline / storage_degraded 结构不白屏。
    await page.selectOption('[data-testid="scenario-select"]', "empty");
    await page.waitForSelector('.el-view[data-scenario="empty"] [data-testid="diag-empty"]', {
      timeout: 8000,
    });
    const emptyTitle = await page.locator('[data-testid="diag-empty"]').innerText();
    if (!/暂无报文/.test(emptyTitle)) fail(`empty 场景空态异常：${emptyTitle}`);
    if (!(await page.locator('[data-testid="capture-toggle"]').isDisabled())) fail("empty 场景抓包未禁用");
    if (!(await page.locator('[data-testid="diag-clear"]').isDisabled())) fail("empty 场景清空未禁用");

    await page.selectOption('[data-testid="scenario-select"]', "core_offline");
    await page.waitForSelector('[data-testid="diag-offline-notice"]', { timeout: 8000 });
    await page.waitForSelector('[data-testid="frame-table"]', { timeout: 8000 });
    if (!(await page.locator('[data-testid="capture-toggle"]').isDisabled())) fail("离线场景抓包未禁用");
    await page.click('[data-testid="diag-tab-manual"]');
    if (!(await page.locator('[data-testid="manual-offline-note"]').isVisible())) {
      fail("离线场景手动发送提示未显示");
    }
    if (!(await page.locator('[data-testid="manual-send"]').isDisabled())) fail("离线场景发送按钮未禁用");

    await page.selectOption('[data-testid="scenario-select"]', "storage_degraded");
    await page.waitForSelector('[data-testid="diag-storage-notice"]', { timeout: 8000 });
    if (!(await page.locator('[data-testid="diag-storage-notice"]').isVisible())) {
      fail("存储降级提示未显示");
    }
    await page.click('[data-testid="diag-tab-manual"]');
    if (!(await page.locator('[data-testid="manual-storage-note"]').isVisible())) {
      fail("存储降级手动发送提示未显示");
    }
    await page.selectOption('[data-testid="manual-fc"]', "6");
    await page.waitForTimeout(100);
    await page.click('[data-testid="manual-send"]');
    await page.waitForSelector('[data-testid="manual-confirm"]', { timeout: 4000 });
    await page.click('[data-testid="manual-confirm"]');
    await page.waitForTimeout(450);
    const storageErrorVisible = await page.locator('[data-testid="manual-form-error"]').isVisible();
    if (!storageErrorVisible) fail("存储降级下写报文未显示错误提示");
    const storageErrorText = await page.locator('[data-testid="manual-form-error"]').innerText();
    if (!/存储|STORAGE|磁盘/.test(storageErrorText)) {
      fail(`存储降级写错误文案异常：${storageErrorText}`);
    }

    // comm_faults 过滤异常帧。
    await page.selectOption('[data-testid="scenario-select"]', "comm_faults");
    await page.waitForSelector('.el-view[data-scenario="comm_faults"] tbody tr[data-row-key]', {
      timeout: 8000,
    });
    await page.selectOption('[data-testid="diag-channel-filter"]', "ch_rs485_1");
    await page.waitForTimeout(200);
    await page.selectOption('[data-testid="diag-result-filter"]', "timeout");
    await page.waitForTimeout(250);
    const faultRows = await page.locator('[data-testid="frame-table"] tbody tr[data-row-key]').count();
    if (faultRows < 1) fail("comm_faults 下 timeout 过滤无结果");
    const faultText = await page.locator('[data-testid="frame-table"] tbody').innerText();
    if (!/超时/.test(faultText)) fail("comm_faults 过滤结果缺少超时行");

    // CRC 错帧与异常响应帧的译码语义。
    await page.selectOption('[data-testid="diag-channel-filter"]', "ch_rs485_2");
    await page.selectOption('[data-testid="diag-result-filter"]', "crc_err");
    await page.waitForTimeout(250);
    if ((await page.locator('[data-testid="frame-table"] tbody tr[data-row-key]').count()) < 1) {
      fail("comm_faults 下 CRC 错过滤无结果");
    }
    await page.locator('[data-testid="frame-table"] tbody tr[data-row-key]').first().click();
    const crcDecoder = await page.locator('[data-testid="frame-decoder"]').innerText();
    if (!/CRC/.test(crcDecoder) || !/失败/.test(crcDecoder)) fail("CRC 错帧译码缺少失败提示");

    await page.selectOption('[data-testid="diag-channel-filter"]', "ch_tcp_plc1");
    await page.selectOption('[data-testid="diag-result-filter"]', "exception");
    await page.waitForTimeout(250);
    if ((await page.locator('[data-testid="frame-table"] tbody tr[data-row-key]').count()) < 1) {
      fail("comm_faults 下 exception 过滤无结果");
    }
    await page.locator('[data-testid="frame-table"] tbody tr[data-row-key]').first().click();
    const exceptionDecoder = await page.locator('[data-testid="frame-decoder"]').innerText();
    if (!/Illegal Data Address|异常/.test(exceptionDecoder)) fail("异常响应译码缺少异常码含义");

    // 360px 响应式：工具栏换行、无页面级横向滚动。
    await page.setViewportSize({ width: 360, height: 780 });
    await page.waitForTimeout(250);
    const overflow = await page.evaluate(() => {
      const root = document.scrollingElement || document.documentElement;
      return root.scrollWidth - root.clientWidth;
    });
    if (overflow > 1) fail(`360px 出现页面级横向滚动：${overflow}px`);
    const toolbarVisible = await page.locator('[data-testid="diag-pause"]').isVisible();
    if (!toolbarVisible) fail("360px 下暂停按钮不可见");
    await page.screenshot({ path: path.join(OUT, "diagnostics-mobile.png"), fullPage: false });

    if (diag.consoleErrors.length) fail(`控制台 error：${diag.consoleErrors.join(" | ")}`);
    if (diag.pageErrors.length) fail(`pageerror：${diag.pageErrors.join(" | ")}`);
    if (diag.failedRequests.length) fail(`失败请求：${diag.failedRequests.join(" | ")}`);
    if (diag.badResponses.length) fail(`4xx/5xx 响应：${diag.badResponses.join(" | ")}`);
    if (diag.externalRequests.length) fail(`外部请求：${diag.externalRequests.join(" | ")}`);

    console.log("verify-diagnostics: PASS");
    console.log(`rows initial=${initialRows} ok=${okRows} manual=${manualRows} fault=${faultRows}`);
    if (consoleLines.length) console.log(consoleLines.slice(0, 10).join("\n"));
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
