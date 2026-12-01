#!/usr/bin/env node
/**
 * tests/_audit-functional.cjs — 独立功能对抗审计（只读业务代码，临时测试）。
 *
 * 覆盖现有 e2e/verify-core 未覆盖的边界：
 *   1. 校验错误路径（slave_id=0 / 测点地址越出任务）→ validate 报错并阻断发布
 *   2. 丢弃草稿
 *   3. 409 冲突「丢弃」两分支（抽屉按钮 / 横幅按钮）
 *   4. 控制前置条件拒绝
 *   5. storage_degraded 写控制 503
 *   6. 导出脱敏
 *   7. 导入 JSON（合法 / 非法 / 带校验错误）
 *   8. 抓包启动/停止/导出 + 参数上限
 *   9. 历史查询游标加载更多
 *  10. 转发清空/重连
 *  11. 从站重叠演示
 *  12. 设置启停服务
 *  13. empty 场景逐页交互
 *
 * 说明：通过页面内动态 import('/services/data-client.js') 取得与 UI 相同的单例
 * dataClient 作为测试夹具（仅用于修改草稿/读取状态），交互仍走真实 UI。
 *
 * 运行：node tests/_audit-functional.cjs
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { resolvePlaywright, createServer, attachDiagnostics, launchChromium } = require("./pw.cjs");

const results = [];
function record(id, ok, detail) {
  results.push({ id, ok: Boolean(ok), detail: detail == null ? "" : String(detail) });
  console.log(`${ok ? "PASS" : "FAIL"} ${id}${detail ? " — " + detail : ""}`);
}
async function check(id, fn) {
  try {
    const value = await fn();
    record(id, true, typeof value === "string" ? value : "");
    return true;
  } catch (error) {
    record(id, false, error && error.message ? error.message : String(error));
    return false;
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function waitText(page, selector, re, timeout = 15000) {
  await page.waitForFunction(
    ({ selector: sel, source, flags }) => {
      const rx = new RegExp(source, flags);
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) if (rx.test(node.textContent || "")) return true;
      return false;
    },
    { selector, source: re.source, flags: re.flags },
    { timeout },
  );
}
async function waitToast(page, re, timeout = 12000) {
  await waitText(page, ".el-toast", re, timeout);
}
async function goto(page, hash) {
  await page.evaluate((h) => {
    if (window.location.hash !== h) window.location.hash = h;
  }, hash);
}
async function waitTitle(page, title, timeout = 15000) {
  await page.waitForFunction(
    (t) => {
      const n = document.querySelector('[data-testid="view-title"]');
      return Boolean(n) && n.textContent.trim() === t;
    },
    title,
    { timeout },
  );
}
async function rowCount(page, selector) {
  return page.locator(selector).count();
}
async function dcEval(page, fn, arg) {
  // fn: 源码字符串，形如 "async (client, arg) => {...}"；在页面内对单例 dataClient 执行。
  return page.evaluate(
    async ({ source, arg }) => {
      const mod = await import("/services/data-client.js");
      const client = mod.dataClient;
      // eslint-disable-next-line no-new-func
      const f = new Function("client", "arg", "return (" + source + ")(client, arg)");
      return await f(client, arg);
    },
    { source: fn, arg: arg === undefined ? null : arg },
  );
}
async function discardViaData(page) {
  return dcEval(page, "async (c) => { await c.config.discardDraft(); return c.config.getStatus(); }");
}

function newCtx(browser) {
  return browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light", acceptDownloads: true });
}

/* -------------------------------------------------------------------------- */
/* 1) 校验错误路径                                                            */
/* -------------------------------------------------------------------------- */
async function blockValidation(browser, base) {
  const context = await newCtx(browser);
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/devices`, { waitUntil: "load", timeout: 25000 });
    await waitTitle(page, "设备管理");
    await page.waitForSelector('[data-testid="device-tree"]');

    await check("validation.slave_id_0_blocks_validate_and_publish", async () => {
      const active0 = await dcEval(page, "async (c) => (await c.config.listRevisions()).active_revision");
      await dcEval(page, "async (c) => c.config.updateDraft('devices.dev_meter_01.slave_id', 0)");
      await waitText(page, '[data-testid="draft-pill"]', /草稿未发布/);
      await page.click('[data-testid="draft-pill"]');
      await page.waitForFunction(() => {
        const d = document.querySelector('[data-testid="draft-drawer"]');
        return Boolean(d) && d.dataset.open === "true";
      });
      await page.click('[data-testid="drawer-validate"]');
      await waitText(page, '[data-testid="draft-drawer"]', /SLAVE_ID_RANGE/);
      const drawerText = (await page.locator('[data-testid="draft-drawer"]').innerText()).replace(/\s+/g, " ");
      assert(/错误（阻断发布）/.test(drawerText), `校验未标注阻断发布: ${drawerText.slice(0, 200)}`);
      assert(/1[–-]247/.test(drawerText), `未出现 1–247 错误信息: ${drawerText.slice(0, 300)}`);

      await page.click('[data-testid="drawer-publish"]');
      await page.waitForSelector('[data-testid="publish-modal"]');
      await page.fill('[data-testid="publish-comment"]', "审计-非法 slave_id");
      await page.click('[data-testid="publish-confirm"]');
      await page.waitForFunction(() => {
        const modal = document.querySelector('[data-testid="publish-modal"]');
        return Boolean(modal && /配置校验失败|校验未通过/.test(modal.innerText));
      }, null, { timeout: 12000 });
      const activeAfter = await dcEval(page, "async (c) => (await c.config.listRevisions()).active_revision");
      assert(activeAfter === active0, `非法配置仍推进了版本: ${active0} → ${activeAfter}`);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("dialog.el-modal[open]"), null, { timeout: 8000 });
      return `rev 保持 #${activeAfter}; 校验含 SLAVE_ID_RANGE`;
    });

    await check("validation.discard_clears_invalid_draft", async () => {
      // 抽屉仍打开，丢弃非法草稿
      await page.click('[data-testid="drawer-discard"]');
      await page.waitForSelector('[data-testid="discard-draft-modal"]');
      await page.click('[data-testid="discard-draft-confirm"]');
      await waitText(page, '[data-testid="draft-pill"]', /已同步 · Rev #12/);
      const status = await dcEval(page, "async (c) => c.config.getStatus()");
      assert(status.dirty === false, `丢弃后仍 dirty: ${JSON.stringify(status)}`);
      const val = await dcEval(page, "async (c) => (await c.config.getDraft()).devices.find(d => d.id === 'dev_meter_01').slave_id");
      assert(val === 1, `丢弃后 slave_id 未恢复为 1: ${val}`);
      return `dirty=false; slave_id=${val}`;
    });

    await check("validation.point_address_out_of_task", async () => {
      await dcEval(page, "async (c) => c.config.updateDraft('templates.tpl_power_meter@1.0.0.points.pt_voltage_a.address', 5000)");
      await waitText(page, '[data-testid="draft-pill"]', /草稿未发布/);
      const validation = await dcEval(page, "async (c) => c.config.validateDraft()");
      assert(validation.valid === false, "越界测点地址未判定为无效");
      const codes = validation.errors.map((e) => e.code);
      assert(codes.includes("ADDRESS_OUT_OF_TASK"), `缺少 ADDRESS_OUT_OF_TASK: ${codes.join(",")}`);
      const active0 = await dcEval(page, "async (c) => (await c.config.listRevisions()).active_revision");
      const pub = await dcEval(
        page,
        "async (c) => { try { await c.config.publishDraft('审计-越界地址'); return { ok: true }; } catch (e) { return { ok: false, code: e.code, status: e.status }; } }",
      );
      assert(pub.ok === false && pub.code === "CONFIG_VALIDATION_FAILED", `发布未被阻断: ${JSON.stringify(pub)}`);
      const activeAfter = await dcEval(page, "async (c) => (await c.config.listRevisions()).active_revision");
      assert(activeAfter === active0, `越界配置推进了版本: ${active0}→${activeAfter}`);
      await discardViaData(page);
      return `ADDRESS_OUT_OF_TASK 阻断发布; rev #${activeAfter}`;
    });

    await check("validation.no_console_errors", async () => {
      assert(diag.pageErrors.length === 0, `pageerror: ${diag.pageErrors.join(" | ")}`);
      assert(diag.consoleErrors.length === 0, `console.error: ${diag.consoleErrors.join(" | ")}`);
      return "0 console/page errors";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 3) 409 冲突丢弃两分支                                                      */
/* -------------------------------------------------------------------------- */
async function blockConflictDiscard(browser, base) {
  const context = await newCtx(browser);
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/devices`, { waitUntil: "load", timeout: 25000 });
    await waitTitle(page, "设备管理");

    await check("conflict.discard_via_drawer_button", async () => {
      await dcEval(page, "async (c) => c.config.updateDraft('channels.ch_rs485_1.timing.read_timeout_ms', 650)");
      await waitText(page, '[data-testid="draft-pill"]', /草稿未发布/);
      await page.click('[data-testid="draft-pill"]');
      await page.waitForFunction(() => {
        const d = document.querySelector('[data-testid="draft-drawer"]');
        return Boolean(d) && d.dataset.open === "true";
      });
      await page.click('[data-testid="drawer-tab-history"]');
      await page.waitForSelector('[data-testid="revision-row"]');
      await page.click('[data-testid="drawer-conflict-simulate"]');
      await waitText(page, '[data-testid="draft-pill"]', /草稿冲突 · 需合并/);
      await page.click('[data-testid="drawer-tab-issues"]');
      await page.waitForSelector('[data-testid="drawer-conflict-block"]');
      await page.click('[data-testid="drawer-discard-conflict"]');
      await page.waitForFunction(() => !document.querySelector('[data-testid="banner-conflict"]'), null, { timeout: 12000 });
      await waitText(page, '[data-testid="draft-pill"]', /已同步 · Rev #13/);
      const status = await dcEval(page, "async (c) => c.config.getStatus()");
      assert(status.conflict === false && status.dirty === false, `丢弃冲突后状态异常: ${JSON.stringify(status)}`);
      const rt = await dcEval(page, "async (c) => (await c.config.getDraft()).channels.find(x => x.id === 'ch_rs485_1').timing.read_timeout_ms");
      assert(rt === 500, `丢弃冲突后 read_timeout 未恢复: ${rt}`);
      return `banner 消失; pill=已同步 Rev #13; read_timeout=${rt}`;
    });

    await check("conflict.discard_via_banner_button", async () => {
      // 上一测试结束时抽屉仍打开，会遮挡顶部胶囊；先关闭。
      const drawerOpen = await page.evaluate(() => {
        const d = document.querySelector('[data-testid="draft-drawer"]');
        return Boolean(d) && d.dataset.open === "true";
      });
      if (drawerOpen) {
        await page.click('[data-testid="drawer-close"]');
        await page.waitForFunction(() => {
          const d = document.querySelector('[data-testid="draft-drawer"]');
          return Boolean(d) && d.dataset.open === "false";
        });
      }
      await dcEval(page, "async (c) => c.config.updateDraft('channels.ch_rs485_2.timing.read_timeout_ms', 640)");
      await page.click('[data-testid="draft-pill"]');
      await page.waitForFunction(() => {
        const d = document.querySelector('[data-testid="draft-drawer"]');
        return Boolean(d) && d.dataset.open === "true";
      });
      await page.click('[data-testid="drawer-conflict-simulate"]');
      await waitText(page, '[data-testid="draft-pill"]', /草稿冲突/);
      await page.click('[data-testid="drawer-close"]');
      await page.waitForFunction(() => {
        const d = document.querySelector('[data-testid="draft-drawer"]');
        return Boolean(d) && d.dataset.open === "false";
      });
      const banner = page.locator('[data-testid="banner-conflict"]');
      await banner.waitFor({ state: "visible", timeout: 12000 });
      await banner.locator("button", { hasText: "丢弃本地草稿刷新" }).click();
      await page.waitForSelector('[data-testid="banner-conflict-discard-modal"]');
      await page.click('[data-testid="banner-conflict-discard-confirm"]');
      await page.waitForFunction(() => !document.querySelector('[data-testid="banner-conflict"]'), null, { timeout: 12000 });
      await waitText(page, '[data-testid="draft-pill"]', /已同步 · Rev #14/);
      const status = await dcEval(page, "async (c) => c.config.getStatus()");
      assert(status.conflict === false, "横幅丢弃后仍冲突");
      return `banner 丢弃成功; pill=已同步 Rev #14`;
    });

    await check("conflict.no_console_errors", async () => {
      assert(diag.pageErrors.length === 0 && diag.consoleErrors.length === 0, `errors: ${diag.pageErrors.concat(diag.consoleErrors).join(" | ")}`);
      return "0 console/page errors";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 4) 控制前置条件拒绝                                                        */
/* -------------------------------------------------------------------------- */
async function blockControlPrecondition(browser, base) {
  const context = await newCtx(browser);
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/devices`, { waitUntil: "load", timeout: 25000 });
    await waitTitle(page, "设备管理");
    await page.waitForSelector('[data-testid="device-tree"]');

    await check("control.precondition_rejected", async () => {
      // 夹具：把 ctrl_trip_relay 的一个前置条件改成永不满足（合法算符/合法测点，校验仍通过）。
      await dcEval(
        page,
        "async (c) => c.config.updateDraft('templates.tpl_power_meter@1.0.0.control_templates.ctrl_trip_relay.preconditions', [{ point: 'pt_voltage_a', op: 'gt', value: 99999, require_good_quality: true }])",
      );
      // 切换路由重挂载，让设备详情按更新后的草稿重新计算前置条件。
      await goto(page, "#/overview");
      await waitTitle(page, "运行概览");
      await goto(page, "#/devices");
      await waitTitle(page, "设备管理");
      await page.click('[data-testid="tree-device-dev_meter_01"]');
      await page.waitForSelector('[data-testid="device-tab-control"]');
      await page.click('[data-testid="device-tab-control"]');
      await page.waitForSelector('[data-testid="control-submit"]');
      const pre = page.locator('[data-testid="control-precondition-ctrl_trip_relay-0"]');
      await pre.waitFor({ state: "visible", timeout: 10000 });
      const satisfied = await pre.getAttribute("data-satisfied");
      assert(satisfied === "false", `前置条件未显示为阻塞: data-satisfied=${satisfied}`);
      await page.locator('[data-testid="control-submit"]').first().click();
      await page.waitForFunction(() => {
        const panel = document.querySelector('[data-testid="control-exec-status"]');
        return Boolean(panel) && panel.getAttribute("data-status") === "rejected";
      }, null, { timeout: 12000 });
      const panelText = (await page.locator('[data-testid="control-exec-status"]').innerText()).replace(/\s+/g, " ");
      assert(/前置条件不满足|PRECONDITION_FAILED/.test(panelText), `未显示前置条件拒绝: ${panelText.slice(0, 200)}`);
      await waitToast(page, /控制未执行/);
      await discardViaData(page);
      return `precondition.satisfied=false; rejected: ${panelText.slice(0, 90)}`;
    });

    await check("control.no_console_errors", async () => {
      assert(diag.pageErrors.length === 0 && diag.consoleErrors.length === 0, `errors: ${diag.pageErrors.concat(diag.consoleErrors).join(" | ")}`);
      return "0 console/page errors";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 5) storage_degraded 写控制 503                                             */
/* -------------------------------------------------------------------------- */
async function blockStorage503(browser, base) {
  const context = await newCtx(browser);
  const page = await context.newPage();
  try {
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load", timeout: 25000 });
    await waitTitle(page, "运行概览");
    await check("storage_degraded.control_503", async () => {
      await page.selectOption('[data-testid="scenario-select"]', "storage_degraded");
      await page.waitForFunction(() => {
        const s = document.querySelector('[data-testid="scenario-select"]');
        return Boolean(s) && s.value === "storage_degraded";
      });
      await page.waitForSelector('[data-testid="banner-storage"]', { state: "visible", timeout: 12000 });
      await goto(page, "#/devices");
      await waitTitle(page, "设备管理");
      await page.click('[data-testid="tree-device-dev_meter_01"]');
      await page.waitForSelector('[data-testid="device-tab-control"]');
      await page.click('[data-testid="device-tab-control"]');
      await page.waitForSelector('[data-testid="control-submit"]');
      const auditsBefore = await dcEval(page, "async (c) => (await c.data.listControlAudits({})).length");
      await page.locator('[data-testid="control-submit"]').first().click();
      await waitToast(page, /503|STORAGE_UNAVAILABLE/);
      const auditsAfter = await dcEval(page, "async (c) => (await c.data.listControlAudits({})).length");
      assert(auditsAfter === auditsBefore, `503 仍写入审计: ${auditsBefore} → ${auditsAfter}`);
      return `toast 含 503/STORAGE_UNAVAILABLE; 审计数不变=${auditsAfter}`;
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 6/7) 导出脱敏 + 导入 JSON                                                  */
/* -------------------------------------------------------------------------- */
async function blockExportImport(browser, base) {
  const context = await newCtx(browser);
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/settings`, { waitUntil: "load", timeout: 25000 });
    await waitTitle(page, "系统设置");
    await page.click('[data-testid="settings-nav-config"]');
    await page.waitForSelector('[data-testid="export-config"]', { state: "visible" });

    async function downloadText(triggerSelector) {
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 15000 }),
        page.click(triggerSelector),
      ]);
      const file = await download.path();
      return fs.readFileSync(file, "utf8");
    }

    await check("export.redacted_by_default", async () => {
      // checkbox() 将 testId 直接放在原生 input 上。
      const redactInput = page.locator('input[data-testid="export-redact"]');
      assert((await redactInput.count()) === 1, "未找到脱敏复选框 input");
      assert(await redactInput.isChecked(), "脱敏复选框默认应勾选");
      const text = await downloadText('[data-testid="export-config"]');
      assert(!text.includes("Mqtt!2026#gw01"), "脱敏导出泄露 MQTT 密码");
      assert(!text.includes("mock-token-7f3a9c2d4e"), "脱敏导出泄露 Authorization");
      assert(!text.includes("mes-gw-token-9c1f2a"), "脱敏导出泄露 auth_token");
      assert(text.includes("***"), "脱敏导出缺少 *** 掩码");
      return `长度=${text.length}; 敏感值均被替换为 ***`;
    });

    await check("export.unredacted_preserves_secret", async () => {
      const redactInput = page.locator('input[data-testid="export-redact"]');
      await redactInput.uncheck();
      const text = await downloadText('[data-testid="export-config"]');
      assert(text.includes("Mqtt!2026#gw01"), "不脱敏导出缺少原始 MQTT 密码");
      assert(!/"password":\s*"\*\*\*"/.test(text), "不脱敏导出仍含 ***");
      return "不脱敏导出包含原始密码";
    });

    await check("import.invalid_json_preview_error", async () => {
      await page.fill('[data-testid="import-json"]', "{ this is not json");
      await page.click('[data-testid="import-config"]');
      await page.waitForSelector('[data-testid="import-preview-error"]', { state: "visible" });
      const text = (await page.locator('[data-testid="import-preview-error"]').innerText()).replace(/\s+/g, " ");
      assert(/解析|JSON|失败/.test(text), `非法 JSON 未给出解析错误: ${text}`);
      return text.slice(0, 100);
    });

    await check("import.valid_bundle_writes_draft", async () => {
      const bundle = {
        schema_version: 1,
        system: { node_id: "gw-edge-01", history_retention_days: 9, history_max_mb: 256, forward_queue_max_mb: 64, diag_ring_capacity: 2000 },
      };
      await page.fill('[data-testid="import-json"]', JSON.stringify(bundle));
      await page.click('[data-testid="import-config"]');
      await page.waitForSelector('[data-testid="import-summary"]', { state: "visible" });
      const confirmDisabled = await page.locator('[data-testid="import-confirm"]').isDisabled();
      assert(!confirmDisabled, "合法预览后确认按钮仍禁用");
      await page.click('[data-testid="import-confirm"]');
      await waitText(page, '[data-testid="import-preview"]', /已写入草稿/);
      const days = await dcEval(page, "async (c) => (await c.config.getDraft()).system.history_retention_days");
      assert(days === 9, `导入后 history_retention_days 期望 9，实际 ${days}`);
      const status = await dcEval(page, "async (c) => c.config.getStatus()");
      assert(status.dirty === true, "导入合法配置后草稿未标记为脏");
      await discardViaData(page);
      return `history_retention_days=${days}; dirty=true`;
    });

    await check("import.invalid_config_marks_validation_error", async () => {
      // 导入一个 slave_id=0 的设备：UI 导入应成功写入草稿但暴露校验错误。
      const device = await dcEval(page, "async (c) => { const d = (await c.config.getDraft()).devices.find(x => x.id === 'dev_meter_01'); d.slave_id = 0; return d; }");
      const bundle = { schema_version: 1, devices: [device] };
      await page.fill('[data-testid="import-json"]', JSON.stringify(bundle));
      await page.click('[data-testid="import-config"]');
      await page.waitForSelector('[data-testid="import-summary"]', { state: "visible" });
      await page.click('[data-testid="import-confirm"]');
      await waitText(page, '[data-testid="import-preview"]', /存在校验错误/);
      const validation = await dcEval(page, "async (c) => c.config.validateDraft()");
      assert(validation.valid === false && validation.errors.some((e) => e.code === "SLAVE_ID_RANGE"), "导入带错配置后 validate 未命中 SLAVE_ID_RANGE");
      await discardViaData(page);
      return `导入暴露 SLAVE_ID_RANGE; errors=${validation.errors.length}`;
    });

    await check("export_import.no_console_errors", async () => {
      assert(diag.pageErrors.length === 0 && diag.consoleErrors.length === 0, `errors: ${diag.pageErrors.concat(diag.consoleErrors).join(" | ")}`);
      return "0 console/page errors";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 8) 抓包启动/停止/导出                                                      */
/* -------------------------------------------------------------------------- */
async function blockCapture(browser, base) {
  const context = await newCtx(browser);
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/diagnostics`, { waitUntil: "load", timeout: 25000 });
    await waitTitle(page, "通信诊断");
    await page.waitForSelector('[data-testid="frame-table"] tbody tr[data-row-key]');

    await check("capture.invalid_limits_rejected", async () => {
      await page.click('[data-testid="capture-toggle"]');
      await page.waitForSelector('[data-testid="capture-modal"]');
      await page.fill('[data-testid="capture-duration"]', "0");
      await page.fill('[data-testid="capture-size"]', "1");
      await page.click('[data-testid="capture-start"]');
      await page.waitForSelector('[data-testid="capture-duration-error"]', { state: "visible" });
      let text = (await page.locator('[data-testid="capture-duration-error"]').innerText()).trim();
      assert(/1[–-]300/.test(text), `时长 0 未报 1–300: ${text}`);
      await page.fill('[data-testid="capture-duration"]', "301");
      await page.click('[data-testid="capture-start"]');
      await page.waitForSelector('[data-testid="capture-duration-error"]', { state: "visible" });
      text = (await page.locator('[data-testid="capture-duration-error"]').innerText()).trim();
      assert(/1[–-]300/.test(text), `时长 301 未报 1–300: ${text}`);
      await page.fill('[data-testid="capture-duration"]', "60");
      await page.fill('[data-testid="capture-size"]', "11");
      await page.click('[data-testid="capture-start"]');
      await page.waitForSelector('[data-testid="capture-size-error"]', { state: "visible" });
      const sizeText = (await page.locator('[data-testid="capture-size-error"]').innerText()).trim();
      assert(/10|0/.test(sizeText), `文件上限 11MB 未报错: ${sizeText}`);
      return `duration 0/301 拦截; size 11MB 拦截`;
    });

    await check("capture.start_stop_summary", async () => {
      await page.fill('[data-testid="capture-duration"]', "60");
      await page.fill('[data-testid="capture-size"]', "1");
      await page.click('[data-testid="capture-start"]');
      await page.waitForFunction(() => {
        const p = document.querySelector('[data-testid="capture-progress"]');
        return Boolean(p) && !p.hidden;
      }, null, { timeout: 12000 });
      await waitText(page, '[data-testid="capture-toggle"]', /抓包中/);
      await page.click('[data-testid="capture-toggle"]');
      await page.waitForSelector('[data-testid="capture-stop"]', { state: "visible" });
      await page.click('[data-testid="capture-stop"]');
      await page.waitForFunction(() => {
        const b = document.querySelector('[data-testid="capture-toggle"]');
        return Boolean(b) && b.textContent.trim() === "抓包";
      }, null, { timeout: 12000 });
      const summary = (await page.locator('[data-testid="capture-progress"]').innerText()).replace(/\s+/g, " ");
      assert(/停止|完成|抓取/.test(summary), `抓包停止后无摘要: ${summary}`);
      return `start→抓包中; stop→摘要 ${summary.slice(0, 70)}`;
    });

    await check("capture.export_frames_download", async () => {
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 15000 }),
        page.click('[data-testid="diag-export"]'),
      ]);
      const file = await download.path();
      const text = fs.readFileSync(file, "utf8");
      assert(text.includes("EdgeLink 通信诊断报文导出"), "导出缺少标题");
      assert(/报文数量:\s*\d+/.test(text), "导出缺少报文数量");
      const dataLines = text.split(/\r?\n/).filter((line) => line.includes("\t"));
      assert(dataLines.length >= 1, "导出无报文数据行");
      return `导出 ${dataLines.length} 行报文; 文件名=${download.suggestedFilename()}`;
    });

    await check("capture.no_console_errors", async () => {
      assert(diag.pageErrors.length === 0 && diag.consoleErrors.length === 0, `errors: ${diag.pageErrors.concat(diag.consoleErrors).join(" | ")}`);
      return "0 console/page errors";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 9) 历史查询游标加载更多                                                    */
/* -------------------------------------------------------------------------- */
async function blockHistoryCursor(browser, base) {
  const context = await newCtx(browser);
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/data?tab=history&device=dev_meter_01&point=pt_voltage_a`, {
      waitUntil: "load",
      timeout: 25000,
    });
    await waitTitle(page, "数据管理");
    await check("history.cursor_load_more", async () => {
      await page.waitForSelector('[data-testid="history-table"] tbody tr[data-row-key]', { timeout: 15000 });
      const before = await rowCount(page, '[data-testid="history-table"] tbody tr[data-row-key]');
      const loadMore = page.locator('[data-testid="history-load-more"]');
      await loadMore.waitFor({ state: "visible" });
      assert(!(await loadMore.isDisabled()), "加载更多按钮不可用");
      const cursor1 = await dcEval(
        page,
        "async (c) => { const r = await c.data.queryHistory({ deviceId: 'dev_meter_01', pointId: 'pt_voltage_a', limit: 120 }); return { next: r.next_cursor, more: r.has_more, n: r.items.length }; }",
      );
      await loadMore.click();
      await page.waitForFunction((n) => document.querySelectorAll('[data-testid="history-table"] tbody tr[data-row-key]').length > n, before, { timeout: 15000 });
      const after = await rowCount(page, '[data-testid="history-table"] tbody tr[data-row-key]');
      assert(after > before, `加载更多未追加记录: ${before} → ${after}`);
      assert(cursor1.more === true && cursor1.next, `游标应存在: ${JSON.stringify(cursor1)}`);
      const summary = (await page.locator('[data-testid="history-summary"]').innerText()).replace(/\s+/g, " ");
      return `rows ${before}→${after}; cursor=${cursor1.next}; summary=${summary.slice(0, 80)}`;
    });
    await check("history.no_console_errors", async () => {
      assert(diag.pageErrors.length === 0 && diag.consoleErrors.length === 0, `errors: ${diag.pageErrors.concat(diag.consoleErrors).join(" | ")}`);
      return "0 console/page errors";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 10) 转发清空/重连                                                          */
/* -------------------------------------------------------------------------- */
async function blockForwarding(browser, base) {
  const context = await newCtx(browser);
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/forwarding`, { waitUntil: "load", timeout: 25000 });
    await waitTitle(page, "数据转发");
    await page.waitForSelector('[data-testid="forward-row-fwd_mes_tcp"]');

    await check("forwarding.reconnect_and_clear", async () => {
      await page.click('[data-testid="forward-row-fwd_mes_tcp"]');
      await page.waitForSelector('[data-testid="forward-detail"]');
      const before = await dcEval(page, "async (c) => { const t = await c.forwarding.getTarget('fwd_mes_tcp'); return { status: t.status, depth: t.queue.depth, bytes: t.queue.bytes }; }");
      assert(before.status === "reconnecting", `fwd_mes_tcp 初始应重连中: ${before.status}`);
      await page.click('[data-testid="forward-reconnect"]');
      await waitToast(page, /已重新连接/);
      const reconnected = await dcEval(page, "async (c) => (await c.forwarding.getTarget('fwd_mes_tcp')).status");
      assert(reconnected === "connected", `重连后状态应 connected: ${reconnected}`);

      // 等待队列有积压再清空。
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="forward-queue-items"]');
        return Boolean(el);
      }, null, { timeout: 10000 });
      await page.click('[data-testid="forward-clear"]');
      await page.waitForSelector('[data-testid="forward-clear-confirm-dialog"]');
      await page.click('[data-testid="forward-clear-confirm"]');
      await waitToast(page, /已清空/);
      const after = await dcEval(page, "async (c) => { const t = await c.forwarding.getTarget('fwd_mes_tcp'); return { status: t.status, depth: t.queue.depth }; }");
      assert(after.depth < before.depth, `清空队列后积压未下降: ${before.depth} → ${after.depth}`);
      return `status ${before.status}→${reconnected}; depth ${before.depth}→${after.depth}`;
    });
    await check("forwarding.no_console_errors", async () => {
      assert(diag.pageErrors.length === 0 && diag.consoleErrors.length === 0, `errors: ${diag.pageErrors.concat(diag.consoleErrors).join(" | ")}`);
      return "0 console/page errors";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 11) 从站重叠演示                                                           */
/* -------------------------------------------------------------------------- */
async function blockSlaveDemo(browser, base) {
  const context = await newCtx(browser);
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/slave`, { waitUntil: "load", timeout: 25000 });
    await waitTitle(page, "从站映射");
    await page.waitForSelector('[data-testid="slave-config"]');

    await check("slave.overlap_demo_injects_and_flags", async () => {
      await page.click('[data-testid="slave-demo-validation"]');
      // 校验 banner 恒常渲染（含“校验通过”态），需等待演示映射真正写入草稿。
      await page.waitForFunction(async () => {
        const mod = await import("/services/data-client.js");
        const cfg = await mod.dataClient.slave.getConfig();
        return cfg.mappings.some((m) => m.id === "map_demo_overlap") && cfg.mappings.some((m) => m.id === "map_demo_unbound");
      }, null, { timeout: 12000 });
      await page.waitForSelector('[data-testid="slave-overlap-alert"]', { state: "visible", timeout: 12000 });
      const alert = (await page.locator('[data-testid="slave-overlap-alert"]').innerText()).replace(/\s+/g, " ");
      const config = await dcEval(page, "async (c) => c.slave.getConfig()");
      const ids = config.mappings.map((m) => m.id);
      assert(ids.includes("map_demo_overlap") && ids.includes("map_demo_unbound"), `演示映射未写入草稿: ${ids.join(",")}`);
      assert(Array.isArray(config.conflicts) && config.conflicts.length >= 1, `重叠冲突未检出: ${JSON.stringify(config.conflicts)}`);
      assert(/重叠|未绑定|校验/.test(alert), `告警未描述重叠/未绑定: ${alert.slice(0, 160)}`);
      return `conflicts=${config.conflicts.length}; mappings+2; alert=${alert.slice(0, 80)}`;
    });
    await check("slave.no_console_errors", async () => {
      assert(diag.pageErrors.length === 0 && diag.consoleErrors.length === 0, `errors: ${diag.pageErrors.concat(diag.consoleErrors).join(" | ")}`);
      return "0 console/page errors";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 12) 设置启停服务                                                           */
/* -------------------------------------------------------------------------- */
async function blockServiceControl(browser, base) {
  const context = await newCtx(browser);
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/settings`, { waitUntil: "load", timeout: 25000 });
    await waitTitle(page, "系统设置");
    await page.waitForSelector('[data-testid="service-stop"]');

    await check("service.stop_then_start", async () => {
      await page.click('[data-testid="service-stop"]');
      await waitText(page, '[data-testid="settings-service-feedback"]', /服务已停止/, 15000);
      await page.waitForFunction(() => {
        const pill = document.querySelector('[data-testid="service-pill"]');
        return Boolean(pill) && pill.getAttribute("data-status") === "stopped";
      }, null, { timeout: 12000 });
      const stoppedText = (await page.locator('[data-testid="service-status-text"]').innerText()).trim();

      await page.click('[data-testid="service-start"]');
      await waitText(page, '[data-testid="settings-service-feedback"]', /服务已启动/, 15000);
      await page.waitForFunction(() => {
        const pill = document.querySelector('[data-testid="service-pill"]');
        return Boolean(pill) && pill.getAttribute("data-status") === "ok";
      }, null, { timeout: 12000 });
      const runningText = (await page.locator('[data-testid="service-status-text"]').innerText()).trim();
      assert(/停止/.test(stoppedText), `停止后状态文本异常: ${stoppedText}`);
      assert(/运行/.test(runningText), `启动后状态文本异常: ${runningText}`);
      return `stop→${stoppedText}; start→${runningText}`;
    });
    await check("service.no_console_errors", async () => {
      assert(diag.pageErrors.length === 0 && diag.consoleErrors.length === 0, `errors: ${diag.pageErrors.concat(diag.consoleErrors).join(" | ")}`);
      return "0 console/page errors";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 13) empty 场景逐页交互                                                     */
/* -------------------------------------------------------------------------- */
async function blockEmptyInteractions(browser, base) {
  const context = await newCtx(browser);
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load", timeout: 25000 });
    await waitTitle(page, "运行概览");
    await page.selectOption('[data-testid="scenario-select"]', "empty");
    await page.waitForSelector('[data-testid="overview-empty"]', { state: "visible", timeout: 12000 });

    await check("empty.overview_cta_navigates_devices", async () => {
      await page.click('[data-testid="overview-empty-create-channel"]');
      await waitTitle(page, "设备管理");
      assert((await page.evaluate(() => location.hash)).startsWith("#/devices"), "未跳转到设备管理");
      return "overview-empty → #/devices";
    });

    await check("empty.devices_new_channel_modal", async () => {
      await page.waitForSelector('[data-testid="tree-empty-new-channel"]', { state: "visible" });
      await page.click('[data-testid="tree-empty-new-channel"]');
      await page.waitForSelector('[data-testid="new-channel-modal"]', { state: "visible", timeout: 10000 });
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("dialog.el-modal[open]"), null, { timeout: 8000 });
      return "empty devices 新建通道模态可打开/关闭";
    });

    await check("empty.templates_new_modal", async () => {
      await goto(page, "#/templates");
      await waitTitle(page, "设备模板");
      await page.waitForSelector('[data-testid="template-empty-new"]', { state: "visible" });
      await page.click('[data-testid="template-empty-new"]');
      await page.waitForSelector('[data-testid="template-new-modal"]', { state: "visible", timeout: 10000 });
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("dialog.el-modal[open]"), null, { timeout: 8000 });
      return "empty templates 新建模板模态可打开/关闭";
    });

    await check("empty.rules_renders_list_empty", async () => {
      await goto(page, "#/rules");
      await waitTitle(page, "规则编排");
      await page.waitForSelector('[data-testid="rule-list-empty"]', { state: "visible" });
      return "empty rules 空列表可达";
    });

    await check("empty.data_cta_navigates_devices", async () => {
      await goto(page, "#/data");
      await waitTitle(page, "数据管理");
      await page.waitForSelector('[data-testid="snapshot-empty"]', { state: "visible" });
      await page.click('[data-testid="snapshot-empty-devices"]');
      await waitTitle(page, "设备管理");
      return "empty data → #/devices";
    });

    await check("empty.forwarding_refresh_stays_empty", async () => {
      await goto(page, "#/forwarding");
      await waitTitle(page, "数据转发");
      await page.waitForSelector('[data-testid="forward-list-empty"]', { state: "visible" });
      await page.click('[data-testid="forward-empty-refresh"]');
      await page.waitForSelector('[data-testid="forward-list-empty"]', { state: "visible", timeout: 10000 });
      return "empty forwarding 刷新后仍为空且无报错";
    });

    await check("empty.slave_enable_writes_draft", async () => {
      await goto(page, "#/slave");
      await waitTitle(page, "从站映射");
      await page.waitForSelector('[data-testid="slave-empty-enable"]', { state: "visible" });
      await page.click('[data-testid="slave-empty-enable"]');
      await page.waitForFunction(async () => {
        const mod = await import("/services/data-client.js");
        const cfg = await mod.dataClient.slave.getConfig();
        return cfg.enabled === true;
      }, null, { timeout: 12000 });
      const cfg = await dcEval(page, "async (c) => c.slave.getConfig()");
      assert(cfg.enabled === true, "启用从站后草稿未置为 enabled");
      return `empty slave enabled=${cfg.enabled}`;
    });

    await check("empty.diagnostics_cta_navigates_devices", async () => {
      await goto(page, "#/diagnostics");
      await waitTitle(page, "通信诊断");
      await page.waitForSelector('[data-testid="diag-empty"]', { state: "visible" });
      await page.locator('[data-testid="diag-empty"] button', { hasText: "前往设备管理" }).first().click();
      await waitTitle(page, "设备管理");
      return "empty diagnostics → #/devices";
    });

    await check("empty.settings_hint_visible", async () => {
      await goto(page, "#/settings");
      await waitTitle(page, "系统设置");
      await page.waitForSelector('[data-testid="settings-empty-hint"]', { state: "visible" });
      return "empty settings 空提示可见";
    });

    await check("empty.no_console_errors", async () => {
      assert(diag.pageErrors.length === 0 && diag.consoleErrors.length === 0, `errors: ${diag.pageErrors.concat(diag.consoleErrors).join(" | ")}`);
      return "0 console/page errors";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 主流程                                                                     */
/* -------------------------------------------------------------------------- */
async function main() {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true });
  try {
    await blockValidation(browser, base);
    await blockConflictDiscard(browser, base);
    await blockControlPrecondition(browser, base);
    await blockStorage503(browser, base);
    await blockExportImport(browser, base);
    await blockCapture(browser, base);
    await blockHistoryCursor(browser, base);
    await blockForwarding(browser, base);
    await blockSlaveDemo(browser, base);
    await blockServiceControl(browser, base);
    await blockEmptyInteractions(browser, base);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`\n_audit-functional: ${passed}/${results.length} passed, ${failed} failed`);
  if (failed > 0) {
    console.log("\nFAILURES:");
    for (const r of results.filter((x) => !x.ok)) console.log(` - ${r.id}: ${r.detail}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("audit harness crashed:", error && error.stack ? error.stack : error);
  process.exit(1);
});
