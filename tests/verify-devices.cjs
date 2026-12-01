#!/usr/bin/env node
"use strict";

/**
 * devices 视图单路由冒烟（临时自测脚本，可删除）。
 * 复用 tests/pw.cjs 的 Playwright 解析与静态服务器。
 */

const fs = require("fs");
const path = require("path");
const { resolvePlaywright, createServer, attachDiagnostics, ROOT, launchChromium } = require("./pw.cjs");

const SCREENSHOT_DIR = path.join(ROOT, "tests", "screenshots");

async function main() {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const diag = attachDiagnostics(page, base);
  const results = [];
  const check = (name, ok, detail = "") => {
    results.push({ name, ok: Boolean(ok), detail });
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  };

  try {
    await page.goto(`${base}/#/devices`, { waitUntil: "load" });
    await page.waitForSelector('[data-testid="view-title"]');
    await page.waitForSelector('[data-testid="tree-channel-ch_rs485_1"]', { timeout: 8000 });
    check("view-title", (await page.textContent('[data-testid="view-title"]')) === "设备管理");
    check("tree channels", (await page.locator('[data-testid^="tree-channel-"]').count()) === 4);
    check("inspector-read-timeout exists", (await page.locator('[data-testid="inspector-read-timeout"]').count()) === 1);

    await page.click('[data-testid="tree-channel-ch_rs485_1"]');
    await page.waitForSelector('[data-testid="channel-device-table"]');
    await page.waitForTimeout(200);
    check(
      "channel table rows",
      (await page.locator('[data-testid="channel-device-table"] tbody tr[data-row-key]').count()) === 2,
      String(await page.locator('[data-testid="channel-device-table"] tbody tr[data-row-key]').count()),
    );

    await page.click('[data-testid="tree-device-dev_meter_01"]');
    await page.waitForSelector('[data-testid="point-table"]');
    await page.waitForTimeout(300);
    const pointRows = await page.locator('[data-testid="point-table"] tbody tr[data-row-key]').count();
    check("point table rows >= 20", pointRows >= 20, String(pointRows));
    check(
      "64-bit precision marker",
      (await page.locator('[data-testid="point-row-dev_meter_01.pt_energy_total"]').getByText("64 位").count()) >= 1,
    );

    await page.click('[data-testid="addr-mode"] button:has-text("PLC")');
    await page.waitForTimeout(150);
    const firstPointAddress = await page.locator('[data-testid="point-row-dev_meter_01.pt_voltage_a"] .el-devices-addr').textContent();
    check("PLC address 40001", firstPointAddress.trim() === "40001", firstPointAddress.trim());

    await page.click('[data-testid="point-row-dev_meter_01.pt_voltage_a"]');
    await page.waitForTimeout(150);
    check(
      "point inspector lastgood label",
      (await page.locator('[data-testid="point-inspector"]').getByText("最后有效值", { exact: false }).count()) >= 1,
    );
    check("point decode chain", (await page.locator('[data-testid="point-decode-chain"]').count()) === 1);

    // 任务页签 + 覆盖周期写入草稿
    await page.click('[data-testid="device-tab-tasks"]');
    await page.waitForSelector('[data-testid="task-table"]');
    check("task table", (await page.locator('[data-testid="task-table"] tbody tr[data-row-key]').count()) >= 5);
    await page.fill('[data-testid="task-interval-task_vi"]', "700");
    await page.press('[data-testid="task-interval-task_vi"]', "Enter");
    await page.waitForTimeout(400);
    const draftText = await page.locator('[data-testid="draft-pill"]').textContent();
    check("task interval draft written", /1\s*项变更|1 项/.test(draftText), draftText.trim());

    // 控制页签：提交并观察状态推进
    await page.click('[data-testid="device-tab-control"]');
    await page.waitForSelector('[data-testid="control-submit"]');
    check("control exec status panel", (await page.locator('[data-testid="control-exec-status"]').count()) === 1);
    await page.click('[data-testid="control-submit"]');
    await page.waitForTimeout(2500);
    const execText = await page.locator('[data-testid="control-exec-status"]').textContent();
    check("control status advanced", /成功|执行中|已受理|结果未知/.test(execText), execText.slice(0, 80).replace(/\s+/g, " "));
    check("control step hex", /[0-9A-F]{2}\s[0-9A-F]{2}/.test(execText));

    // 通道检查器读超时写草稿（先回到通道）
    await page.click('[data-testid="tree-channel-ch_rs485_1"]');
    await page.waitForSelector('[data-testid="inspector-read-timeout"]');
    const currentTimeout = await page.inputValue('[data-testid="inspector-read-timeout"]');
    await page.fill('[data-testid="inspector-read-timeout"]', "750");
    await page.press('[data-testid="inspector-read-timeout"]', "Enter");
    await page.waitForTimeout(500);
    const pill2 = await page.locator('[data-testid="draft-pill"]').textContent();
    check("read-timeout draft written", /项变更/.test(pill2), `${currentTimeout} -> ${pill2.trim()}`);

    await fs.promises.mkdir(SCREENSHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "devices-smoke.png"), fullPage: false });

    // 窄屏顺序视图
    await page.setViewportSize({ width: 360, height: 780 });
    await page.waitForTimeout(300);
    if (!(await page.locator('[data-testid="device-tree"]').isVisible())) {
      await page.click('[data-testid="back-to-tree"]');
      await page.waitForTimeout(200);
    }
    check("sm tree pane visible", await page.locator('[data-testid="device-tree"]').isVisible());
    await page.click('[data-testid="tree-device-dev_meter_01"]');
    await page.waitForTimeout(400);
    check("sm workspace visible after selection", await page.locator('[data-testid="device-workspace"]').isVisible());
    check("sm back-to-tree visible", await page.locator('[data-testid="back-to-tree"]').isVisible());
    await page.click('[data-testid="back-to-tree"]');
    await page.waitForTimeout(200);
    check("sm back to tree", await page.locator('[data-testid="device-tree"]').isVisible());

    // 场景切换：empty
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.selectOption('[data-testid="scenario-select"]', "empty");
    await page.waitForTimeout(600);
    check("empty tree state", (await page.locator('[data-testid="tree-empty-new-channel"]').count()) === 1);
    check("empty workspace state", (await page.locator('[data-testid="workspace-empty-new-channel"]').count()) === 1);
    check("empty no channels", (await page.locator('[data-testid^="tree-channel-"]').count()) === 0);

    // comm_faults
    await page.selectOption('[data-testid="scenario-select"]', "comm_faults");
    await page.waitForTimeout(700);
    await page.waitForSelector('[data-testid="tree-device-dev_meter_02"]');
    const offlineLabel = await page.locator('[data-testid="tree-device-dev_meter_02"]').getAttribute("aria-label");
    check("comm_faults offline device", /离线/.test(offlineLabel || ""), offlineLabel || "");
    await page.click('[data-testid="tree-device-dev_temp_01"]');
    await page.waitForSelector('[data-testid="point-table"]');
    await page.waitForTimeout(400);
    const pausedRowText = await page.locator('[data-testid="point-table"]').textContent();
    check("comm_faults paused + lastgood", /paused|暂停/.test(pausedRowText) && /保留/.test(pausedRowText));

    // core_offline：保留拓扑 + 写控件禁用
    await page.selectOption('[data-testid="scenario-select"]', "core_offline");
    await page.waitForTimeout(700);
    await page.waitForSelector('[data-testid="tree-device-dev_meter_01"]', { timeout: 8000 });
    check("core_offline tree retained", (await page.locator('[data-testid="tree-device-dev_meter_01"]').count()) === 1);
    check("core_offline notice", (await page.locator('[data-testid="device-core-offline-notice"]').count()) >= 1);
    const probeDisabled = await page.locator('[data-testid="probe-button"]').isDisabled();
    check("core_offline probe disabled", probeDisabled);

    // storage_degraded：控制提交 503 toast
    await page.selectOption('[data-testid="scenario-select"]', "storage_degraded");
    await page.waitForTimeout(700);
    await page.click('[data-testid="tree-device-dev_meter_01"]');
    await page.waitForSelector('[data-testid="device-tab-control"]');
    await page.click('[data-testid="device-tab-control"]');
    await page.waitForSelector('[data-testid="control-submit"]');
    await page.click('[data-testid="control-submit"]');
    await page.waitForTimeout(500);
    const toastText = await page.locator(".el-toasts").textContent();
    check("storage degrade control toast 503", /存储|503|审计|不可用|UNAVAILABLE/.test(toastText), toastText.replace(/\s+/g, " ").slice(0, 120));

    check("console errors", diag.consoleErrors.length === 0, diag.consoleErrors.join(" | "));
    check("page errors", diag.pageErrors.length === 0, diag.pageErrors.join(" | "));
    check("failed requests", diag.failedRequests.length === 0, diag.failedRequests.join(" | "));
    check("bad responses", diag.badResponses.length === 0, diag.badResponses.join(" | "));
    check("external requests", diag.externalRequests.length === 0, diag.externalRequests.join(" | "));

    const failed = results.filter((item) => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    if (failed.length > 0) process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
