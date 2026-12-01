#!/usr/bin/env node
/**
 * tests/e2e.cjs — EdgeLink 工作台第一阶段端到端验收（A–J）。
 *
 * 严格复用 tests/pw.cjs：
 *   - resolvePlaywright() 选择与本机 Chromium revision 匹配的 Playwright；
 *   - createServer() 启动零依赖本地静态服务器；
 *   - attachDiagnostics() 收集 console error / pageerror / 失败本地请求 /
 *     4xx-5xx 本地响应 / 非本地外部请求。
 *
 * 覆盖：
 *   A 启动 normal@1440x900：topbar / nav 9 项 / 服务胶囊 / Rev #12 / 零错误 / 无外部请求；
 *   B 9 路由标题、关键 testid、逐路由截图 e2e-<route>-normal.png；
 *   C devices 三栏联动、测点表、地址制式、检查器 LastGood、任务/控制 Tab、comm_faults；
 *   D templates 6 Tab、Hex 08 9D → 220.5、区间条、虚拟点环检测；
 *   E diagnostics 报文/译码、slave=0 拦截、FC06 写警示、确认后新增 manual 帧、抓包开关；
 *   F 草稿闭环 Rev 12→13→14、read_timeout 500→750→500；
 *   G 409 冲突：横幅、发布 409、合并保留草稿；
 *   H 5 场景：comm_faults / core_offline / storage_degraded / empty / normal；
 *   I 明暗主题、4 视口无页面级横向滚动、360 导航抽屉、960/640 设备布局、320+200% 文本；
 *   J 静态护栏：唯一 3px 左侧强调竖条、无 innerHTML 等。
 *
 * 输出：
 *   tests/screenshots/e2e-*.png
 *   tests/reports/e2e.json
 *
 * 运行：node tests/e2e.cjs
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { resolvePlaywright, createServer, attachDiagnostics, ROOT, launchChromium } = require("./pw.cjs");

const SHOTS = path.join(ROOT, "tests", "screenshots");
const REPORTS = path.join(ROOT, "tests", "reports");
const REPORT_PATH = path.join(REPORTS, "e2e.json");
const COMMAND = "node tests/e2e.cjs";

const ROUTES = [
  { name: "overview", hash: "#/overview", title: "运行概览", ready: '[data-testid="kpi-strip"]', empty: '[data-testid="overview-empty"]' },
  { name: "devices", hash: "#/devices", title: "设备管理", ready: '[data-testid="device-tree"]', empty: '[data-testid="device-tree-empty"]' },
  { name: "templates", hash: "#/templates", title: "设备模板", ready: '[data-testid="template-list"]', empty: '[data-testid="template-list-empty"]' },
  { name: "rules", hash: "#/rules", title: "规则编排", ready: '[data-testid="rule-list"]', empty: '[data-testid="rule-list-empty"]' },
  { name: "data", hash: "#/data", title: "数据管理", ready: '[data-testid="data-toolbar"]', empty: '[data-testid="snapshot-empty"]' },
  { name: "forwarding", hash: "#/forwarding", title: "数据转发", ready: '[data-testid="forward-list"]', empty: '[data-testid="forward-list-empty"]' },
  { name: "slave", hash: "#/slave", title: "从站映射", ready: '[data-testid="slave-config"]', empty: '[data-testid="slave-empty"]' },
  { name: "diagnostics", hash: "#/diagnostics", title: "通信诊断", ready: '[data-testid="frame-table"]', empty: '[data-testid="diag-empty"]' },
  { name: "settings", hash: "#/settings", title: "系统设置", ready: '[data-testid="settings-nav"]', empty: '[data-testid="settings-empty-hint"]' },
];

const ROUTE_BY_NAME = Object.fromEntries(ROUTES.map((route) => [route.name, route]));

const results = [];
const producedScreenshots = new Set();

/* -------------------------------------------------------------------------- */
/* 结果记录                                                                    */
/* -------------------------------------------------------------------------- */

function record(id, ok, detail, shots, error) {
  results.push({
    id,
    ok: Boolean(ok),
    detail: detail === undefined || detail === null ? "" : String(detail),
    error: ok ? null : (error ? String(error.stack || error) : String(detail || "")),
    screenshots: Array.isArray(shots) ? shots.slice() : [],
  });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function test(id, fn) {
  const shots = [];
  try {
    const detail = await fn(shots);
    record(id, true, typeof detail === "string" ? detail : "", shots);
    return true;
  } catch (error) {
    record(id, false, error && error.message ? error.message : String(error), shots, error);
    return false;
  }
}

async function snap(page, shots, name, options = {}) {
  const rel = `tests/screenshots/${name}`;
  await page.screenshot({ path: path.join(SHOTS, name), fullPage: Boolean(options.fullPage) });
  shots.push(rel);
  producedScreenshots.add(name);
  return rel;
}

/* -------------------------------------------------------------------------- */
/* 页面辅助                                                                    */
/* -------------------------------------------------------------------------- */

function diagBase(diag) {
  return {
    consoleErrors: diag.consoleErrors.length,
    pageErrors: diag.pageErrors.length,
    failedRequests: diag.failedRequests.length,
    badResponses: diag.badResponses.length,
    externalRequests: diag.externalRequests.length,
  };
}

function diagIssuesSince(diag, base) {
  if (!base) return [];
  const issues = [];
  let list = diag.consoleErrors.slice(base.consoleErrors);
  if (list.length) issues.push(`console error: ${list.join(" | ")}`);
  list = diag.pageErrors.slice(base.pageErrors);
  if (list.length) issues.push(`pageerror: ${list.join(" | ")}`);
  list = diag.failedRequests.slice(base.failedRequests);
  if (list.length) issues.push(`failed request: ${list.join(" | ")}`);
  list = diag.badResponses.slice(base.badResponses);
  if (list.length) issues.push(`bad response: ${list.join(" | ")}`);
  list = diag.externalRequests.slice(base.externalRequests);
  if (list.length) issues.push(`external request: ${list.join(" | ")}`);
  return issues;
}

function assertNoNewDiagnostics(diag, base, label) {
  const issues = diagIssuesSince(diag, base);
  assert(issues.length === 0, `${label}: ${issues.join(" ; ")}`);
}

async function gotoRoute(page, route) {
  await page.evaluate((hash) => {
    if (window.location.hash === hash) return;
    window.location.hash = hash;
  }, route.hash);
}

async function waitRoute(page, route, marker, timeout = 15000) {
  await page.waitForFunction(
    ({ title }) => {
      const node = document.querySelector('[data-testid="view-title"]');
      return Boolean(node) && node.textContent.trim() === title;
    },
    { title: route.title },
    { timeout },
  );
  const selector = marker || route.ready;
  if (selector) await page.waitForSelector(selector, { state: "visible", timeout });
  await page.waitForTimeout(120);
}

async function waitText(page, selector, regex, timeout = 15000) {
  await page.waitForFunction(
    ({ selector: sel, source, flags }) => {
      const re = new RegExp(source, flags);
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (re.test(node.textContent || "")) return true;
      }
      return false;
    },
    { selector, source: regex.source, flags: regex.flags },
    { timeout },
  );
}

async function waitVisible(page, selector, timeout = 15000) {
  await page.waitForSelector(selector, { state: "visible", timeout });
}

async function waitHidden(page, selector, timeout = 15000) {
  await page.waitForFunction(
    (sel) => {
      const node = document.querySelector(sel);
      if (!node) return true;
      if (node.hidden) return true;
      const style = getComputedStyle(node);
      return style.display === "none" || style.visibility === "hidden";
    },
    selector,
    { timeout },
  );
}

async function count(page, selector) {
  return page.locator(selector).count();
}

async function textOf(page, selector) {
  const node = page.locator(selector).first();
  if ((await node.count()) === 0) return "";
  return (await node.innerText()).trim();
}

async function pageOverflow(page) {
  return page.evaluate(() => {
    const root = document.scrollingElement || document.documentElement;
    return root.scrollWidth - root.clientWidth;
  });
}

async function switchScenario(page, id) {
  await page.waitForFunction(() => {
    const select = document.querySelector('[data-testid="scenario-select"]');
    return Boolean(select) && !select.disabled;
  }, null, { timeout: 15000 });
  await page.selectOption('[data-testid="scenario-select"]', id);
  await page.waitForFunction(
    (value) => {
      const select = document.querySelector('[data-testid="scenario-select"]');
      return Boolean(select) && !select.disabled && select.value === value;
    },
    id,
    { timeout: 15000 },
  );
  await page.waitForTimeout(150);
}

/* -------------------------------------------------------------------------- */
/* A. 启动 normal @ 1440x900                                                  */
/* -------------------------------------------------------------------------- */

async function blockA(page, diag) {
  await test("A.startup.ready", async (shots) => {
    await page.goto(`${page.__base}/index.html#/overview`, { waitUntil: "load", timeout: 25000 });
    await waitRoute(page, ROUTE_BY_NAME.overview);
    await waitText(page, '[data-testid="runtime-meta"]', /Rev #12/, 15000);
    assert(await page.locator("header.el-topbar").isVisible(), "topbar 不可见");
    const navItems = await count(page, 'nav[data-testid="nav"] a.el-nav-item');
    assert(navItems === 9, `导航应为 9 项，实际 ${navItems}`);
    assert(await page.locator('[data-testid="service-pill"]').isVisible(), "服务胶囊不可见");
    await waitText(page, '[data-testid="service-pill"]', /运行中/);
    const meta = await textOf(page, '[data-testid="runtime-meta"]');
    assert(/gw-edge-01/.test(meta) && /Rev #12/.test(meta), `runtime-meta 异常: ${meta}`);
    await snap(page, shots, "e2e-startup-normal-1440.png");
    return `nav=${navItems}; meta=${meta}`;
  });

  await test("A.startup.diagnostics", async () => {
    assertNoNewDiagnostics(diag, page.__diagBase, "启动后诊断");
    const base = page.__diagBase;
    assert(diag.externalRequests.length === base.externalRequests, "启动阶段出现外部请求");
    return "console/pageerror/failed/bad/external 均为 0";
  });
}

/* -------------------------------------------------------------------------- */
/* B. 9 路由                                                                  */
/* -------------------------------------------------------------------------- */

async function blockB(page, diag) {
  for (const route of ROUTES) {
    await test(`B.route.${route.name}`, async (shots) => {
      const base = diagBase(diag);
      await gotoRoute(page, route);
      await waitRoute(page, route);
      const title = await textOf(page, '[data-testid="view-title"]');
      assert(title === route.title, `标题期望 ${route.title}，实际 ${title}`);
      assert(await page.locator(route.ready).isVisible(), `关键元素不可见: ${route.ready}`);
      await page.waitForTimeout(120);
      await snap(page, shots, `e2e-${route.name}-normal.png`);
      assertNoNewDiagnostics(diag, base, `${route.name} 路由`);
      return `title=${title}; ready=${route.ready}`;
    });
  }
}

/* -------------------------------------------------------------------------- */
/* C. devices                                                                 */
/* -------------------------------------------------------------------------- */

async function blockC(page, diag) {
  await test("C.devices.channel-2-devices", async () => {
    await gotoRoute(page, ROUTE_BY_NAME.devices);
    await waitRoute(page, ROUTE_BY_NAME.devices);
    await page.click('[data-testid="tree-channel-ch_rs485_1"]');
    await waitVisible(page, '[data-testid="channel-device-table"]');
    await page.waitForTimeout(220);
    const rows = await count(page, '[data-testid="channel-device-table"] tbody tr[data-row-key]');
    assert(rows === 2, `通道 ch_rs485_1 设备数期望 2，实际 ${rows}`);
    return `rows=${rows}`;
  });

  await test("C.devices.meter-points-ge-20", async () => {
    await page.click('[data-testid="tree-device-dev_meter_01"]');
    await waitVisible(page, '[data-testid="point-table"]');
    await page.waitForTimeout(300);
    const rows = await count(page, '[data-testid="point-table"] tbody tr[data-row-key]');
    assert(rows >= 20, `dev_meter_01 测点数期望 >=20，实际 ${rows}`);
    return `rows=${rows}`;
  });

  await test("C.devices.addr-mode-plc-40001", async () => {
    await page.locator('[data-testid="addr-mode"] button', { hasText: "PLC" }).click();
    await page.waitForTimeout(220);
    const addr = await textOf(page, '[data-testid="point-row-dev_meter_01.pt_voltage_a"] .el-devices-addr');
    assert(addr === "40001", `首点 PLC 地址期望 40001，实际 ${addr}`);
    return `firstPointAddr=${addr}`;
  });

  await test("C.devices.point-inspector-lastgood", async (shots) => {
    await page.click('[data-testid="point-row-dev_meter_01.pt_voltage_a"]');
    await waitVisible(page, '[data-testid="point-inspector"]');
    const text = await textOf(page, '[data-testid="point-inspector"]');
    assert(/最后有效值/.test(text), "检查器缺少“最后有效值”");
    await snap(page, shots, "e2e-devices-c-inspector.png");
    return "inspector 含最后有效值";
  });

  await test("C.devices.tab-tasks", async () => {
    await page.click('[data-testid="device-tab-tasks"]');
    await waitVisible(page, '[data-testid="task-table"]');
    return "task-table 可见";
  });

  await test("C.devices.tab-control", async () => {
    await page.click('[data-testid="device-tab-control"]');
    await waitVisible(page, '[data-testid="control-submit"]');
    return "control-submit 可见";
  });

  await test("C.devices.comm_faults.dev_meter_02-offline", async () => {
    await switchScenario(page, "comm_faults");
    await waitVisible(page, '[data-testid="device-tree"]');
    let label = "";
    const deadline = Date.now() + 15000;
    do {
      const node = page.locator('[data-testid="tree-device-dev_meter_02"]');
      if ((await node.count()) === 1) label = (await node.getAttribute("aria-label")) || "";
      if (/离线/.test(label)) break;
      await page.waitForTimeout(200);
    } while (Date.now() < deadline);
    assert(/离线/.test(label), `dev_meter_02 未显示离线: ${label || "missing"}`);
    return `aria-label=${label}`;
  });

  await test("C.devices.comm_faults.paused-lastgood", async () => {
    await page.click('[data-testid="tree-device-dev_temp_01"]');
    await waitVisible(page, '[data-testid="point-table"]');
    await page.waitForTimeout(400);
    const rows = page.locator('[data-testid="point-table"] tr[data-quality="paused"]');
    const n = await rows.count();
    assert(n >= 1, "dev_temp_01 无 paused 质量测点");
    const text = (await rows.first().locator(".el-devices-lastgood").innerText()).trim();
    assert(/保留/.test(text) && /\d/.test(text), `paused 行缺少保留值: ${text}`);
    return `paused=${n}; lastgood=${text}`;
  });

  await test("C.devices.restore-normal", async () => {
    await switchScenario(page, "normal");
    await waitVisible(page, '[data-testid="device-tree"]');
    return "已恢复 normal";
  });

  await test("C.devices.diagnostics", async () => {
    assertNoNewDiagnostics(diag, page.__diagBase, "devices 块");
    return "devices 全程无新错误";
  });
}

/* -------------------------------------------------------------------------- */
/* D. templates                                                               */
/* -------------------------------------------------------------------------- */

async function blockD(page, diag) {
  await test("D.templates.open", async () => {
    await gotoRoute(page, ROUTE_BY_NAME.templates);
    await waitRoute(page, ROUTE_BY_NAME.templates);
    const items = await count(page, '[data-testid^="template-item-"]');
    assert(items >= 4, `模板条目期望 >=4，实际 ${items}`);
    const tabs = await count(page, '[data-testid^="template-tab-"]');
    assert(tabs === 6, `模板 Tab 期望 6，实际 ${tabs}`);
    return `templates=${items}; tabs=${tabs}`;
  });

  const panels = [
    ["overview", "template-overview"],
    ["tasks", "template-tasks"],
    ["points", "template-points"],
    ["virtual", "template-virtual"],
    ["control", "template-control"],
    ["script", "template-script"],
  ];
  for (const [tab, panel] of panels) {
    await test(`D.templates.tab-${tab}`, async () => {
      await page.click(`[data-testid="template-tab-${tab}"]`);
      await waitVisible(page, `[data-testid="${panel}"]`);
      return `${panel} 可见`;
    });
  }

  await test("D.templates.task-range-bar", async () => {
    await page.click('[data-testid="template-tab-tasks"]');
    await waitVisible(page, '[data-testid="task-range-bar"]');
    return "task-range-bar 存在";
  });

  await test("D.templates.vpoint-cycle-status", async () => {
    await page.click('[data-testid="template-tab-virtual"]');
    await waitVisible(page, '[data-testid="vpoint-table"]');
    const n = await count(page, '[data-testid="vpoint-cycle-status"]');
    assert(n === 1, `vpoint-cycle-status 期望 1，实际 ${n}`);
    return "vpoint-cycle-status 存在";
  });

  await test("D.templates.hex-08-9D-220.5", async (shots) => {
    await page.click('[data-testid="template-tab-points"]');
    await waitVisible(page, '[data-testid="point-editor-table"]');
    const input = await page.inputValue('[data-testid="hex-tester-input"]');
    const dataType = await page.inputValue('[data-testid="hex-tester-datatype"]');
    const scale = await page.inputValue('[data-testid="hex-tester-scale"]');
    const order = (await page.locator('[data-testid="hex-tester-byteorder"] [aria-pressed="true"]').innerText()).trim();
    assert(input === "08 9D", `Hex 默认期望 08 9D，实际 ${input}`);
    assert(dataType === "uint16", `默认 dataType 期望 uint16，实际 ${dataType}`);
    assert(order === "ABCD", `默认字序期望 ABCD，实际 ${order}`);
    assert(scale === "0.1", `默认 scale 期望 0.1，实际 ${scale}`);
    await page.fill('[data-testid="hex-tester-input"]', "08 9D");
    await waitText(page, '[data-testid="hex-tester-preview"]', /220\.5/, 8000);
    const preview = (await textOf(page, '[data-testid="hex-tester-preview"]')).replace(/\s+/g, " ");
    assert(/220\.5/.test(preview), `解码预览未包含 220.5: ${preview}`);
    await snap(page, shots, "e2e-templates-hex.png");
    return `input=${input}; preview=${preview.slice(0, 100)}`;
  });

  await test("D.templates.diagnostics", async () => {
    assertNoNewDiagnostics(diag, page.__diagBase, "templates 块");
    return "templates 全程无新错误";
  });
}

/* -------------------------------------------------------------------------- */
/* E. diagnostics                                                             */
/* -------------------------------------------------------------------------- */

async function blockE(page, diag) {
  await test("E.diagnostics.frame-and-decoder", async () => {
    await gotoRoute(page, ROUTE_BY_NAME.diagnostics);
    await waitRoute(page, ROUTE_BY_NAME.diagnostics);
    await page.waitForSelector('[data-testid="frame-table"] tbody tr[data-row-key]', { timeout: 15000 });
    await page.locator('[data-testid="frame-table"] tbody tr[data-row-key]').first().click();
    await waitVisible(page, '[data-testid="frame-decoder"]');
    const text = await textOf(page, '[data-testid="frame-decoder"]');
    assert(/MBAP|RTU/.test(text), "译码器缺少 MBAP/RTU 协议信息");
    assert(/CRC|功能码/.test(text), "译码器缺少 CRC/功能码字段");
    return "frame 行 + 译码字段存在";
  });

  await test("E.diagnostics.manual-tab", async () => {
    await page.click('[data-testid="diag-tab-manual"]');
    await waitVisible(page, '[data-testid="manual-tx-form"]');
    return "manual-tx-form 可见";
  });

  let framesBefore = 0;
  await test("E.diagnostics.manual-slave-0-blocked", async () => {
    framesBefore = await count(page, '[data-testid="frame-table"] tbody tr[data-row-key]');
    await page.fill('[data-testid="manual-slave"]', "0");
    await waitVisible(page, '[data-testid="manual-slave-error"]');
    const errorText = (await page.locator('[data-testid="manual-slave-error"]').innerText()).trim();
    const disabled = await page.locator('[data-testid="manual-send"]').isDisabled();
    await page.waitForTimeout(400);
    const after = await count(page, '[data-testid="frame-table"] tbody tr[data-row-key]');
    assert(/1[–-]247/.test(errorText), `错误文案未包含 1–247: ${errorText}`);
    assert(disabled, "slave=0 时发送按钮未禁用");
    assert(after === framesBefore, `slave=0 时仍插入了帧: ${framesBefore}→${after}`);
    return `error=${errorText}; sendDisabled=${disabled}; frames=${framesBefore}`;
  });

  await test("E.diagnostics.manual-fc06-warning", async () => {
    await page.fill('[data-testid="manual-slave"]', "1");
    await page.selectOption('[data-testid="manual-fc"]', "6");
    await waitVisible(page, '[data-testid="manual-write-warning"]');
    const text = await textOf(page, '[data-testid="manual-write-warning"]');
    assert(/NoRetry/.test(text), "FC06 写警示缺少 NoRetry");
    return "FC06 显示 NoRetry 写警示";
  });

  await test("E.diagnostics.manual-confirm-inserts-tx", async (shots) => {
    await page.click('[data-testid="manual-send"]');
    await waitVisible(page, '[data-testid="manual-confirm"]');
    await page.click('[data-testid="manual-confirm"]');
    await page.waitForFunction(
      (before) => document.querySelectorAll('[data-testid="frame-table"] tbody tr[data-row-key]').length > before,
      framesBefore,
      { timeout: 10000 },
    );
    await page.waitForTimeout(350);
    const after = await count(page, '[data-testid="frame-table"] tbody tr[data-row-key]');
    const sources = await page.locator('[data-testid="frame-table"] tbody tr[data-row-key] .el-diag-source').allInnerTexts();
    const hasManual = sources.some((item) => /manual|手动/.test(item));
    assert(after > framesBefore, `确认后未新增帧: ${framesBefore}→${after}`);
    assert(hasManual, `新增帧来源未标记 manual: ${sources.slice(-4).join(",")}`);
    await snap(page, shots, "e2e-diagnostics-manual.png");
    return `frames=${framesBefore}→${after}; manual=true`;
  });

  await test("E.diagnostics.capture-toggle", async (shots) => {
    await waitVisible(page, '[data-testid="capture-toggle"]');
    await page.click('[data-testid="capture-toggle"]');
    await waitVisible(page, '[data-testid="capture-modal"]');
    await waitVisible(page, '[data-testid="capture-start"]');
    await page.click('[data-testid="capture-start"]');
    await page.waitForFunction(() => {
      const node = document.querySelector('[data-testid="capture-progress"]');
      return Boolean(node) && !node.hidden;
    }, null, { timeout: 10000 });
    const activeText = await textOf(page, '[data-testid="capture-toggle"]');
    assert(/抓包中/.test(activeText), `抓包启动后按钮文案异常: ${activeText}`);
    await snap(page, shots, "e2e-diagnostics-capture.png");
    await page.click('[data-testid="capture-toggle"]');
    await waitVisible(page, '[data-testid="capture-stop"]');
    await page.click('[data-testid="capture-stop"]');
    await page.waitForFunction(() => {
      const node = document.querySelector('[data-testid="capture-toggle"]');
      return Boolean(node) && node.textContent.trim() === "抓包";
    }, null, { timeout: 10000 });
    const summary = (await textOf(page, '[data-testid="capture-progress"]')).replace(/\s+/g, " ");
    assert(/停止|完成|抓取/.test(summary), `抓包停止后未显示结束摘要: ${summary}`);
    const idleText = await textOf(page, '[data-testid="capture-toggle"]');
    assert(!/抓包中/.test(idleText), `抓包停止后按钮仍为抓包中: ${idleText}`);
    return `start=抓包中; stop=${idleText}; summary=${summary.slice(0, 70)}`;
  });

  await test("E.diagnostics.diagnostics", async () => {
    assertNoNewDiagnostics(diag, page.__diagBase, "diagnostics 块");
    return "diagnostics 全程无新错误";
  });
}

/* -------------------------------------------------------------------------- */
/* F. 草稿闭环 Rev 12 → 13 → 14                                               */
/* -------------------------------------------------------------------------- */

async function blockF(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/devices`, { waitUntil: "load", timeout: 25000 });
    await waitRoute(page, ROUTE_BY_NAME.devices);
    await page.click('[data-testid="tree-channel-ch_rs485_1"]');
    await waitVisible(page, '[data-testid="inspector-read-timeout"]');

    await test("F.draft.edit-read-timeout-750", async (shots) => {
      const before = await page.inputValue('[data-testid="inspector-read-timeout"]');
      assert(before === "500", `初始 read_timeout 期望 500，实际 ${before}`);
      await page.fill('[data-testid="inspector-read-timeout"]', "750");
      await page.press('[data-testid="inspector-read-timeout"]', "Enter");
      await waitText(page, '[data-testid="draft-pill"]', /草稿未发布 · 1 项变更/, 10000);
      const pill = await textOf(page, '[data-testid="draft-pill"]');
      await snap(page, shots, "e2e-draft-change.png");
      return `pill=${pill}`;
    });

    await test("F.draft.open-validate", async () => {
      await page.click('[data-testid="draft-pill"]');
      await page.waitForFunction(() => {
        const drawer = document.querySelector('[data-testid="draft-drawer"]');
        return Boolean(drawer) && drawer.dataset.open === "true";
      }, null, { timeout: 10000 });
      await waitVisible(page, '[data-testid="drawer-validate"]');
      await page.click('[data-testid="drawer-validate"]');
      await waitText(page, '[data-testid="draft-drawer"]', /校验通过/, 10000);
      return "草稿校验通过";
    });

    await test("F.draft.diff-channels-group", async (shots) => {
      await page.click('[data-testid="drawer-tab-diff"]');
      await waitText(page, '[data-testid="draft-drawer"]', /变更摘要/, 10000);
      await waitText(page, '[data-testid="draft-drawer"]', /通信通道/, 10000);
      const body = (await textOf(page, '[data-testid="draft-drawer"]')).replace(/\s+/g, " ");
      assert(/通信通道/.test(body), "Diff 中缺少 channels 分组（通信通道）");
      await snap(page, shots, "e2e-draft-diff.png");
      return "Diff 含 channels 分组";
    });

    await test("F.draft.publish-13", async (shots) => {
      await page.click('[data-testid="drawer-publish"]');
      await waitVisible(page, '[data-testid="publish-modal"]');
      await page.fill('[data-testid="publish-comment"]', "E2E 草稿闭环备注");
      await page.click('[data-testid="publish-confirm"]');
      await waitText(page, '[data-testid="runtime-meta"]', /Rev #13/, 15000);
      await waitText(page, '[data-testid="draft-pill"]', /已同步 · Rev #13/, 15000);
      await snap(page, shots, "e2e-draft-published-13.png");
      return "发布成功 → Rev #13，草稿转同步";
    });

    await test("F.draft.history-13-active", async (shots) => {
      await page.click('[data-testid="drawer-tab-history"]');
      await page.waitForSelector('[data-testid="revision-row"][data-revision="13"]', { timeout: 10000 });
      const text = (await page.locator('[data-testid="revision-row"][data-revision="13"]').innerText()).replace(/\s+/g, " ");
      assert(/当前运行/.test(text), `Rev #13 未标记当前运行: ${text}`);
      await snap(page, shots, "e2e-draft-history13.png");
      return "历史显示 #13 active";
    });

    await test("F.draft.rollback-12-to-14", async (shots) => {
      const row12 = page.locator('[data-testid="revision-row"][data-revision="12"]');
      await row12.waitFor({ state: "visible", timeout: 10000 });
      await row12.locator('[data-testid="revision-rollback"]').click();
      await waitVisible(page, '[data-testid="rollback-modal"]');
      const modalText = (await textOf(page, '[data-testid="rollback-modal"]')).replace(/\s+/g, " ");
      assert(/生成新版本 #14/.test(modalText), `回滚确认缺少新版本 #14: ${modalText}`);
      assert(/历史采集数据与已执行的物理设备动作不会被回滚/.test(modalText), "回滚确认缺少安全说明");
      await page.click('[data-testid="rollback-confirm"]');
      await waitText(page, '[data-testid="runtime-meta"]', /Rev #14/, 15000);
      await snap(page, shots, "e2e-draft-rolledback-14.png");
      return "回滚确认 → 新版本 Rev #14";
    });

    await test("F.draft.read-timeout-restored-500", async () => {
      await page.waitForSelector('[data-testid="revision-row"][data-revision="14"]', { timeout: 10000 });
      const row14 = (await page.locator('[data-testid="revision-row"][data-revision="14"]').innerText()).replace(/\s+/g, " ");
      assert(/当前运行/.test(row14), `Rev #14 未标记当前运行: ${row14}`);
      await page.click('[data-testid="drawer-close"]');
      await waitHidden(page, '[data-testid="draft-drawer"]', 8000);
      await page.waitForFunction(() => {
        const node = document.querySelector('[data-testid="inspector-read-timeout"]');
        return Boolean(node) && node.value === "500";
      }, null, { timeout: 15000 });
      const value = await page.inputValue('[data-testid="inspector-read-timeout"]');
      assert(value === "500", `回滚后 read_timeout 期望 500，实际 ${value}`);
      return `read_timeout=${value}`;
    });

    await test("F.draft.zero-errors", async () => {
      assertNoNewDiagnostics(diag, diagBase(diag), "草稿闭环");
      return "草稿闭环全程零错误";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* G. 409 冲突                                                                */
/* -------------------------------------------------------------------------- */

async function blockG(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/devices`, { waitUntil: "load", timeout: 25000 });
    await waitRoute(page, ROUTE_BY_NAME.devices);
    await page.click('[data-testid="tree-channel-ch_rs485_1"]');
    await waitVisible(page, '[data-testid="inspector-read-timeout"]');

    await test("G.conflict.make-draft", async () => {
      await page.fill('[data-testid="inspector-read-timeout"]', "650");
      await page.press('[data-testid="inspector-read-timeout"]', "Enter");
      await waitText(page, '[data-testid="draft-pill"]', /草稿未发布 · 1 项变更/, 10000);
      return "草稿已变更为 1 项";
    });

    await test("G.conflict.simulate-and-banner", async (shots) => {
      await page.click('[data-testid="draft-pill"]');
      await page.waitForFunction(() => {
        const drawer = document.querySelector('[data-testid="draft-drawer"]');
        return Boolean(drawer) && drawer.dataset.open === "true";
      }, null, { timeout: 10000 });
      await page.click('[data-testid="drawer-tab-history"]');
      await page.waitForSelector('[data-testid="revision-row"]', { timeout: 10000 });
      await page.click('[data-testid="drawer-conflict-simulate"]');
      await waitText(page, '[data-testid="draft-pill"]', /草稿冲突 · 需合并/, 12000);
      await waitVisible(page, '[data-testid="banner-conflict"]');
      await page.click('[data-testid="drawer-close"]');
      await waitHidden(page, '[data-testid="draft-drawer"]', 8000);
      assert(await page.locator('[data-testid="banner-conflict"]').isVisible(), "关闭抽屉后冲突横幅不可见");
      await snap(page, shots, "e2e-conflict-banner.png");
      return "模拟外部发布 → 冲突胶囊 + banner-conflict";
    });

    await test("G.conflict.publish-409", async (shots) => {
      await page.click('[data-testid="topbar-publish"]');
      await waitVisible(page, '[data-testid="publish-modal"]');
      await page.fill('[data-testid="publish-comment"]', "409 冲突发布尝试");
      await page.click('[data-testid="publish-confirm"]');
      await page.waitForFunction(() => {
        const block = document.querySelector('[data-testid="drawer-conflict-block"]');
        const drawer = document.querySelector('[data-testid="draft-drawer"]');
        return Boolean(block) && Boolean(drawer) && drawer.dataset.open === "true";
      }, null, { timeout: 12000 });
      const blockText = (await textOf(page, '[data-testid="drawer-conflict-block"]')).replace(/\s+/g, " ");
      assert(/409/.test(blockText), `冲突块未显示 409: ${blockText}`);
      await snap(page, shots, "e2e-conflict-publish409.png");
      return `发布被拒绝并自动打开冲突抽屉: ${blockText.slice(0, 90)}`;
    });

    await test("G.conflict.merge-keeps-draft", async (shots) => {
      await page.click('[data-testid="drawer-merge-conflict"]');
      await page.waitForFunction(() => !document.querySelector('[data-testid="banner-conflict"]'), null, {
        timeout: 12000,
      });
      await waitText(page, '[data-testid="draft-pill"]', /草稿未发布 · \d+ 项变更/, 12000);
      const pill = await textOf(page, '[data-testid="draft-pill"]');
      assert(!/冲突/.test(pill), `合并后胶囊仍显示冲突: ${pill}`);
      assert(/草稿未发布 · \d+ 项变更/.test(pill), `合并后草稿未保留: ${pill}`);
      await snap(page, shots, "e2e-conflict-merged.png");
      return `横幅消失；草稿保留：${pill}`;
    });

    await test("G.conflict.zero-errors", async () => {
      assertNoNewDiagnostics(diag, diagBase(diag), "409 冲突");
      return "409 流程全程零错误";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* H. 5 场景                                                                  */
/* -------------------------------------------------------------------------- */

async function blockH(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load", timeout: 25000 });
    await waitRoute(page, ROUTE_BY_NAME.overview);

    await test("H.comm_faults", async (shots) => {
      await switchScenario(page, "comm_faults");
      await gotoRoute(page, ROUTE_BY_NAME.overview);
      await waitRoute(page, ROUTE_BY_NAME.overview);
      const banners = await page.evaluate(() =>
        ["banner-core-offline", "banner-conflict", "banner-storage"].filter((id) => {
          const node = document.querySelector(`[data-testid="${id}"]`);
          return Boolean(node && !node.hidden);
        }),
      );
      assert(banners.length === 0, `comm_faults 不应出现全局横幅: ${banners.join(",")}`);
      const faults = await count(page, '[data-testid^="fault-row-"]');
      assert(faults >= 4, `comm_faults 未恢复故障期望 4，实际可见 ${faults}`);
      await page.waitForFunction(() => {
        const badge = document.querySelector('[data-testid="nav-data"] .el-nav-badge');
        return Boolean(badge && !badge.hidden && badge.textContent.trim() === "4");
      }, null, { timeout: 12000 });
      const devBadge = await page.locator('[data-testid="nav-devices"] .el-nav-badge').innerText();
      assert(/\d/.test(devBadge), `devices 导航角标未显示异常数: ${devBadge}`);
      await snap(page, shots, "e2e-scenario-comm_faults.png");
      await gotoRoute(page, ROUTE_BY_NAME.data);
      await waitRoute(page, ROUTE_BY_NAME.data);
      await page.click('[data-testid="data-tab-audit"]');
      await waitVisible(page, '[data-testid="audit-table"]');
      await waitText(page, '[data-testid="audit-table"]', /unknown_timeout|结果未知|禁止自动重试/, 12000);
      return `banners=0; faults=${faults}; navData=4; navDevices=${devBadge}; audit=unknown_timeout`;
    });

    await test("H.core_offline", async () => {
      await switchScenario(page, "core_offline");
      await gotoRoute(page, ROUTE_BY_NAME.overview);
      await waitRoute(page, ROUTE_BY_NAME.overview);
      await waitVisible(page, '[data-testid="banner-core-offline"]');
      const pillStatus = await page.getAttribute('[data-testid="service-pill"]', "data-status");
      const pillText = await textOf(page, '[data-testid="service-pill"]');
      assert(pillStatus === "offline", `服务胶囊 data-status 期望 offline，实际 ${pillStatus}`);
      assert(/服务离线/.test(pillText), `服务胶囊文案未显示离线: ${pillText}`);
      const kpi = await count(page, '[data-testid="kpi-strip"] > .el-kpi');
      assert(kpi === 6, `离线时应保留最后已知 KPI，实际 ${kpi}`);
      const rows = await count(page, '[data-testid="channel-load-table"] tbody tr');
      assert(rows >= 4, `离线时应保留最后已知通道表，实际 ${rows}`);
      await gotoRoute(page, ROUTE_BY_NAME.devices);
      await waitRoute(page, ROUTE_BY_NAME.devices);
      await page.click('[data-testid="tree-device-dev_meter_01"]');
      await waitVisible(page, '[data-testid="probe-button"]');
      const probeDisabled = await page.locator('[data-testid="probe-button"]').isDisabled();
      const probeTitle = (await page.locator('[data-testid="probe-button"]').getAttribute("title")) || "";
      assert(probeDisabled, "核心离线时人工探测按钮应被禁用");
      assert(/核心离线/.test(probeTitle), `探测禁用提示缺少核心离线: ${probeTitle}`);
      // 走发布这条真实写路径，验证 503/CORE_OFFLINE 失败提示。
      await page.click('[data-testid="topbar-publish"]');
      await waitVisible(page, '[data-testid="publish-modal"]');
      await page.fill('[data-testid="publish-comment"]', "核心离线写操作验证");
      await page.click('[data-testid="publish-confirm"]');
      await waitText(page, "dialog.el-modal[open]", /核心服务离线|CORE_OFFLINE|发布失败/, 10000);
      const failureText = (await textOf(page, "dialog.el-modal[open]")).replace(/\s+/g, " ");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("dialog.el-modal[open]"), null, { timeout: 8000 });
      return `banner=core-offline; pill=${pillText}; kpi=${kpi}; channels=${rows}; probe.disabled=${probeDisabled}; 写失败=${failureText.slice(0, 80)}`;
    });

    await test("H.storage_degraded", async (shots) => {
      await switchScenario(page, "storage_degraded");
      await gotoRoute(page, ROUTE_BY_NAME.overview);
      await waitRoute(page, ROUTE_BY_NAME.overview);
      await waitVisible(page, '[data-testid="banner-storage"]');
      const banner = (await textOf(page, '[data-testid="banner-storage"]')).replace(/\s+/g, " ");
      assert(/历史写入暂停/.test(banner), `存储横幅缺少历史写入暂停: ${banner}`);
      await gotoRoute(page, ROUTE_BY_NAME.data);
      await waitRoute(page, ROUTE_BY_NAME.data);
      await waitVisible(page, '[data-testid="storage-quota"]');
      const quota = (await textOf(page, '[data-testid="storage-quota"]')).replace(/\s+/g, " ");
      assert(/历史写入暂停/.test(quota), `配额区缺少降级告警: ${quota.slice(0, 120)}`);
      assert(/245\.2/.test(quota), `配额区缺少高占用 245.2: ${quota.slice(0, 160)}`);
      await snap(page, shots, "e2e-scenario-storage_degraded.png");
      await gotoRoute(page, ROUTE_BY_NAME.devices);
      await waitRoute(page, ROUTE_BY_NAME.devices);
      await page.click('[data-testid="tree-device-dev_meter_01"]');
      await waitVisible(page, '[data-testid="device-tab-control"]');
      await page.click('[data-testid="device-tab-control"]');
      await waitVisible(page, '[data-testid="control-submit"]');
      await page.click('[data-testid="control-submit"]');
      await page.waitForFunction(() => /503|STORAGE_UNAVAILABLE/.test(document.body.innerText), null, {
        timeout: 10000,
      });
      return `banner=storage; quota=245.2/历史写入暂停; 写控制=503`;
    });

    await switchScenario(page, "empty");
    for (const route of ROUTES) {
      await test(`H.empty.${route.name}`, async (shots) => {
        const baseDiag = diagBase(diag);
        await gotoRoute(page, route);
        await waitRoute(page, route, route.empty);
        const title = await textOf(page, '[data-testid="view-title"]');
        assert(title === route.title, `空场景标题异常: ${title}`);
        assert(await page.locator(route.empty).isVisible(), `空态标记不可见: ${route.empty}`);
        assertNoNewDiagnostics(diag, baseDiag, `empty/${route.name}`);
        if (route.name === "overview" || route.name === "diagnostics") {
          await snap(page, shots, `e2e-empty-${route.name}.png`);
        }
        return `${route.title} 空态可达 (${route.empty})`;
      });
    }

    await test("H.normal-restore", async () => {
      await switchScenario(page, "normal");
      await gotoRoute(page, ROUTE_BY_NAME.overview);
      await waitRoute(page, ROUTE_BY_NAME.overview);
      await waitText(page, '[data-testid="runtime-meta"]', /Rev #12/, 12000);
      const rows = await count(page, '[data-testid="channel-load-table"] tbody tr');
      assert(rows >= 4, `normal 恢复后通道表行数不足: ${rows}`);
      const banners = await page.evaluate(() =>
        ["banner-core-offline", "banner-conflict", "banner-storage"].filter((id) => {
          const node = document.querySelector(`[data-testid="${id}"]`);
          return Boolean(node && !node.hidden);
        }),
      );
      assert(banners.length === 0, `normal 恢复后仍有横幅: ${banners.join(",")}`);
      return `Rev #12; channels=${rows}; banners=0`;
    });

    await test("H.diagnostics", async () => {
      assertNoNewDiagnostics(diag, diagBase(diag), "场景矩阵");
      return "5 场景全程零错误";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* I. 主题、视口、抽屉与布局                                                   */
/* -------------------------------------------------------------------------- */

async function blockIThemes(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load", timeout: 25000 });
    await waitRoute(page, ROUTE_BY_NAME.overview);

    await test("I.theme.light-to-dark", async (shots) => {
      const initial = await page.getAttribute("html", "data-theme");
      assert(initial === "light", `初始主题期望 light，实际 ${initial}`);
      await page.click('[data-testid="theme-button"]');
      await waitVisible(page, '[data-testid="theme-option-dark"]');
      await page.click('[data-testid="theme-option-dark"]');
      await page.waitForFunction(() => document.documentElement.dataset.theme === "dark", null, { timeout: 8000 });
      const stored = await page.evaluate(() => localStorage.getItem("godesk-theme"));
      assert(stored === "dark", `localStorage godesk-theme 期望 dark，实际 ${stored}`);
      await snap(page, shots, "e2e-theme-dark.png");
      return `data-theme=dark; localStorage=${stored}`;
    });

    await test("I.theme.dark-to-light", async (shots) => {
      await page.click('[data-testid="theme-button"]');
      await waitVisible(page, '[data-testid="theme-option-light"]');
      await page.click('[data-testid="theme-option-light"]');
      await page.waitForFunction(() => document.documentElement.dataset.theme === "light", null, { timeout: 8000 });
      const stored = await page.evaluate(() => localStorage.getItem("godesk-theme"));
      assert(stored === "light", `localStorage godesk-theme 期望 light，实际 ${stored}`);
      await snap(page, shots, "e2e-theme-light.png");
      return `data-theme=light; localStorage=${stored}`;
    });

    await test("I.diagnostics", async () => {
      assertNoNewDiagnostics(diag, diagBase(diag), "主题切换");
      return "主题切换零错误";
    });
  } finally {
    await context.close();
  }
}

async function blockIViewports(browser, base) {
  const viewports = [
    { width: 1440, height: 900, label: "1440x900" },
    { width: 960, height: 720, label: "960x720" },
    { width: 640, height: 720, label: "640x720" },
    { width: 360, height: 780, label: "360x780" },
  ];
  for (const viewport of viewports) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, colorScheme: "light" });
    const page = await context.newPage();
    const diag = attachDiagnostics(page, base);
    try {
      await page.goto(`${base}/index.html#/overview`, { waitUntil: "load", timeout: 25000 });
      await waitRoute(page, ROUTE_BY_NAME.overview);
      for (const route of ROUTES) {
        await test(`I.viewport.${viewport.label}.${route.name}`, async (shots) => {
          const baseDiag = diagBase(diag);
          await gotoRoute(page, route);
          await waitRoute(page, route);
          const overflow = await pageOverflow(page);
          assert(overflow <= 1, `页面级横向滚动 ${overflow}px`);
          assertNoNewDiagnostics(diag, baseDiag, `${viewport.label}/${route.name}`);
          if (viewport.width === 360 && (route.name === "overview" || route.name === "devices")) {
            await snap(page, shots, `e2e-${route.name}-360.png`);
          }
          return `overflow=${overflow}px`;
        });
      }

      if (viewport.width === 360) {
        await test("I.nav-drawer.360-open", async (shots) => {
          await gotoRoute(page, ROUTE_BY_NAME.overview);
          await waitRoute(page, ROUTE_BY_NAME.overview);
          await page.click('[data-testid="nav-toggle"]');
          await page.waitForFunction(() => {
            const nav = document.querySelector('[data-testid="nav"]');
            const toggle = document.querySelector('[data-testid="nav-toggle"]');
            return Boolean(nav && nav.dataset.open === "true") && toggle.getAttribute("aria-expanded") === "true";
          }, null, { timeout: 8000 });
          // 等待滑出过渡结束，避免读取到 translateX(-100%) 的中间帧。
          await page.waitForFunction(() => {
            const nav = document.querySelector('[data-testid="nav"]');
            return Boolean(nav) && nav.getBoundingClientRect().x >= -1;
          }, null, { timeout: 8000 });
          const box = await page.locator('[data-testid="nav"]').boundingBox();
          assert(box && box.x >= -1 && box.x + box.width <= viewport.width + 1, `导航抽屉越界: ${JSON.stringify(box)}`);
          await snap(page, shots, "e2e-nav-drawer-360.png");
          await page.keyboard.press("Escape");
          await page.waitForFunction(() => {
            const nav = document.querySelector('[data-testid="nav"]');
            return Boolean(nav && nav.dataset.open === "false");
          }, null, { timeout: 8000 });
          return `drawer x=${Math.round(box.x)} w=${Math.round(box.width)}`;
        });
      }
    } finally {
      await context.close();
    }
  }
}

async function blockIDevicesLayout(browser, base) {
  for (const size of [{ width: 960, height: 720 }, { width: 640, height: 720 }]) {
    const label = `${size.width}x${size.height}`;
    const context = await browser.newContext({ viewport: size, colorScheme: "light" });
    const page = await context.newPage();
    const diag = attachDiagnostics(page, base);
    try {
      await page.goto(`${base}/index.html#/devices`, { waitUntil: "load", timeout: 25000 });
      await waitRoute(page, ROUTE_BY_NAME.devices);

      await test(`I.devices.${label}.two-column`, async () => {
        const tree = page.locator('[data-testid="device-tree"]');
        const workspace = page.locator('[data-testid="device-workspace"]');
        assert(await tree.isVisible(), "device-tree 不可见");
        assert(await workspace.isVisible(), "device-workspace 不可见");
        const treeBox = await tree.boundingBox();
        const wsBox = await workspace.boundingBox();
        assert(treeBox && wsBox, "无法读取栏位边界");
        const sideBySide = treeBox.x + treeBox.width <= wsBox.x + 1;
        assert(sideBySide, `未形成双栏: tree=[${treeBox.x},${treeBox.width}] ws=[${wsBox.x},${wsBox.width}]`);
        return `tree=${Math.round(treeBox.width)}px; workspace=${Math.round(wsBox.width)}px`;
      });

      await test(`I.devices.${label}.inspector-contained`, async (shots) => {
        await page.click('[data-testid="tree-device-dev_meter_01"]');
        await waitVisible(page, '[data-testid="point-table"]');
        await page.locator('[data-testid="point-table"] tbody tr[data-row-key]').first().click();
        await waitVisible(page, '[data-testid="point-inspector"]');
        await page.waitForTimeout(250);
        const box = await page.locator('[data-testid="point-inspector"]').boundingBox();
        assert(box, "检查器边界不可读");
        const overflow = await pageOverflow(page);
        const horizontally = box.x >= -1 && box.x + box.width <= size.width + 1 && box.width <= size.width + 1;
        const vertically = box.y >= -1 && box.y + box.height <= size.height + 1;
        assert(horizontally, `检查器水平越界: x=${box.x} w=${box.width} viewport=${size.width}`);
        assert(vertically, `检查器垂直越界: y=${box.y} h=${box.height} viewport=${size.height}`);
        assert(overflow <= 1, `页面级横向滚动 ${overflow}px`);
        await snap(page, shots, `e2e-devices-${size.width}-inspector.png`);
        return `inspector w=${Math.round(box.width)}; overflow=${overflow}px`;
      });

      await test(`I.devices.${label}.diagnostics`, async () => {
        assertNoNewDiagnostics(diag, diagBase(diag), `devices ${label}`);
        return "零错误";
      });
    } finally {
      await context.close();
    }
  }
}

async function blockI200Percent(browser, base) {
  const context = await browser.newContext({ viewport: { width: 320, height: 780 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load", timeout: 25000 });
    await waitRoute(page, ROUTE_BY_NAME.overview);
    await page.addStyleTag({ content: "html{font-size:32px !important;}" });
    await page.waitForTimeout(250);
    for (const route of ROUTES) {
      await test(`I.font200.320x780.${route.name}`, async (shots) => {
        const baseDiag = diagBase(diag);
        await gotoRoute(page, route);
        await waitRoute(page, route);
        const overflow = await pageOverflow(page);
        assert(overflow <= 1, `200% 文本缩放页面级横向滚动 ${overflow}px`);
        assertNoNewDiagnostics(diag, baseDiag, `font200/${route.name}`);
        if (route.name === "overview") await snap(page, shots, "e2e-overview-320-font32.png");
        return `overflow=${overflow}px`;
      });
    }
    await test("I.font200.diagnostics", async () => {
      assertNoNewDiagnostics(diag, diagBase(diag), "200% 文本缩放");
      return "零错误";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* J. 静态护栏                                                               */
/* -------------------------------------------------------------------------- */

function readAllWebJs() {
  const files = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".js")) files.push(full);
    }
  }
  walk(path.join(ROOT, "web"));
  return files;
}

async function blockJ(browser, base) {
  const cssPath = path.join(ROOT, "web", "style.css");
  const css = fs.readFileSync(cssPath, "utf8");

  await test("J.static.only-nav-3px-left-bar", async () => {
    const matches = [];
    const re = /width\s*:\s*3px/gi;
    let match;
    while ((match = re.exec(css)) !== null) {
      const open = css.lastIndexOf("{", match.index);
      assert(open >= 0, "无法定位 3px 规则选择器");
      const previousClose = css.lastIndexOf("}", match.index);
      const selector = css.slice(previousClose + 1, open).replace(/\s+/g, " ").trim();
      matches.push(selector);
    }
    assert(matches.length > 0, "未找到导航 3px 竖条规则（护栏自身失效）");
    const offenders = matches.filter((selector) => !/\.el-nav-item/.test(selector) || !/::before/.test(selector));
    assert(offenders.length === 0, `非导航元素使用 3px 竖条: ${offenders.join(" || ")}`);
    const borderBar = /border-(?:left|inline-start)\s*:\s*3px/i.test(css);
    assert(!borderBar, "style.css 存在 3px border-left/border-inline-start");
    return `3px 规则选择器: ${matches.join(" ; ")}`;
  });

  await test("J.static.no-innerHTML", async () => {
    const files = readAllWebJs();
    const offenders = [];
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      if (/\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|document\.write\s*\(/.test(source)) {
        offenders.push(path.relative(ROOT, file));
      }
    }
    assert(offenders.length === 0, `存在不安全 DOM 写入: ${offenders.join(", ")}`);
    return `${files.length} 个 web JS 文件无 innerHTML/outerHTML/insertAdjacentHTML/document.write`;
  });

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  try {
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load", timeout: 25000 });
    await waitRoute(page, ROUTE_BY_NAME.overview);
    await test("J.computed.only-active-nav-has-left-bar", async () => {
      const activeBar = await page.evaluate(() => {
        const active = document.querySelector(".el-nav-item.is-active");
        if (!active) return null;
        const before = getComputedStyle(active, "::before");
        return { width: before.width, content: before.content };
      });
      assert(activeBar && Math.abs(parseFloat(activeBar.width) - 3) < 0.6, `激活导航竖条宽度异常: ${JSON.stringify(activeBar)}`);
      const offenders = await page.evaluate(() => {
        const list = [];
        for (const node of document.querySelectorAll("body *")) {
          if (node.closest && node.closest(".el-nav-item.is-active")) continue;
          const style = getComputedStyle(node);
          const border = Math.max(parseFloat(style.borderLeftWidth) || 0, parseFloat(style.borderInlineStartWidth) || 0);
          if (border >= 3) {
            list.push({ tag: node.tagName, cls: String(node.className || ""), border });
            if (list.length >= 20) break;
            continue;
          }
          const before = getComputedStyle(node, "::before");
          const content = before.content;
          const width = parseFloat(before.width) || 0;
          if (content && content !== "none" && content !== "normal" && width >= 3) {
            list.push({ tag: node.tagName, cls: String(node.className || ""), pseudo: before.width });
            if (list.length >= 20) break;
          }
        }
        return list;
      });
      assert(offenders.length === 0, `发现非导航左侧竖条: ${JSON.stringify(offenders)}`);
      return `激活导航 ::before=${activeBar.width}; 其他元素无 3px 竖条`;
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 报告                                                                       */
/* -------------------------------------------------------------------------- */

function listScreenshots() {
  return Array.from(producedScreenshots).sort();
}

function writeReport() {
  const passed = results.filter((item) => item.ok).length;
  const failed = results.length - passed;
  const report = {
    generatedAt: new Date().toISOString(),
    command: COMMAND,
    workspace: ROOT,
    viewports: ["1440x900", "960x720", "640x720", "360x780", "320x780@200%"],
    themes: ["light", "dark"],
    total: results.length,
    passed,
    failed,
    results,
    screenshots: listScreenshots().map((name) => `tests/screenshots/${name}`),
  };
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + "\n");
  return report;
}

/* -------------------------------------------------------------------------- */
/* 主流程                                                                     */
/* -------------------------------------------------------------------------- */

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.mkdirSync(REPORTS, { recursive: true });

  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true });
  let report;

  // A–E、H 使用同一主浏览器上下文；F/G 各自独立上下文保证 Mock 状态互不污染。
  const mainContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const mainPage = await mainContext.newPage();
  const mainDiag = attachDiagnostics(mainPage, base);
  mainPage.__base = base;
  mainPage.__diagBase = diagBase(mainDiag);

  try {
    await test("harness.ready", async () => {
      return "Playwright 与本地静态服务器已启动";
    });
    await blockA(mainPage, mainDiag);
    await blockB(mainPage, mainDiag);
    await blockC(mainPage, mainDiag);
    await blockD(mainPage, mainDiag);
    await blockE(mainPage, mainDiag);
    await blockF(browser, base);
    await blockG(browser, base);
    await blockH(browser, base);
    await blockIThemes(browser, base);
    await blockIViewports(browser, base);
    await blockIDevicesLayout(browser, base);
    await blockI200Percent(browser, base);
    await blockJ(browser, base);
  } catch (error) {
    record("harness.crash", false, error && error.message ? error.message : String(error), [], error);
  } finally {
    try {
      await mainContext.close();
    } catch {
      /* 忽略主上下文关闭异常 */
    }
    report = writeReport();
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  for (const item of results) {
    console.log(`${item.ok ? "PASS" : "FAIL"} ${item.id}${item.detail ? ` — ${item.detail}` : ""}`);
  }
  console.log(`\ne2e: ${report.passed}/${report.total} passed, ${report.failed} failed`);
  console.log(`report: ${REPORT_PATH}`);
  console.log(`screenshots: ${path.join(SHOTS)} (${report.screenshots.length} e2e-*.png)`);
  if (report.failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error("e2e harness crashed:", error && error.stack ? error.stack : error);
  process.exit(1);
});
