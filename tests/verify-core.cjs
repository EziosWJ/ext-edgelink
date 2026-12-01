#!/usr/bin/env node
/**
 * tests/verify-core.cjs — 四个核心视图真实浏览器验收。
 *
 * 严格复用 tests/pw.cjs：
 *   - resolvePlaywright() 选择与本机 Chromium revision 匹配的 Playwright；
 *   - createServer() 启动零依赖本地静态服务器；
 *   - attachDiagnostics() 收集 console error / pageerror / 失败本地请求 / 4xx-5xx。
 *
 * 覆盖：
 *   1. 四路由 × {1440x900, 360x780} × {light, dark} 加载诊断、标题、横向溢出；
 *   2. overview / devices / templates / diagnostics 的核心交互断言；
 *   3. devices 在 960x720 与 640x720 的双栏与检查器抽屉不溢出。
 *
 * 输出：
 *   tests/screenshots/verify-core-*.png
 *   tests/reports/core-verify.json
 *
 * 运行：node tests/verify-core.cjs
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { resolvePlaywright, createServer, attachDiagnostics, ROOT, launchChromium } = require("./pw.cjs");

const SHOTS = path.join(ROOT, "tests", "screenshots");
const REPORTS = path.join(ROOT, "tests", "reports");
const REPORT_PATH = path.join(REPORTS, "core-verify.json");
const COMMAND = "node tests/verify-core.cjs";

const ROUTES = [
  {
    name: "overview",
    hash: "#/overview",
    title: "运行概览",
    ready: '[data-testid="kpi-strip"]',
  },
  {
    name: "devices",
    hash: "#/devices",
    title: "设备管理",
    ready: '[data-testid="tree-channel-ch_rs485_1"]',
  },
  {
    name: "templates",
    hash: "#/templates",
    title: "设备模板",
    ready: '[data-testid="template-item-tpl_power_meter"]',
  },
  {
    name: "diagnostics",
    hash: "#/diagnostics",
    title: "通信诊断",
    ready: '[data-testid="frame-table"] tbody tr[data-row-key]',
  },
];

const VIEWPORTS = [
  { width: 1440, height: 900, label: "1440x900" },
  { width: 360, height: 780, label: "360x780" },
];
const THEMES = ["light", "dark"];

const results = [];

function record(id, ok, detail) {
  results.push({ id, ok: Boolean(ok), detail: detail ? String(detail) : "" });
}

async function check(id, fn) {
  try {
    const value = await fn();
    if (value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, "ok")) {
      record(id, value.ok, value.detail);
    } else {
      record(id, Boolean(value), "");
    }
  } catch (error) {
    record(id, false, error && error.message ? error.message : String(error));
  }
}

function diagIssues(diag) {
  const issues = [];
  if (diag.consoleErrors.length) issues.push(`console error: ${diag.consoleErrors.join(" | ")}`);
  if (diag.pageErrors.length) issues.push(`pageerror: ${diag.pageErrors.join(" | ")}`);
  if (diag.failedRequests.length) issues.push(`failed request: ${diag.failedRequests.join(" | ")}`);
  if (diag.badResponses.length) issues.push(`bad response: ${diag.badResponses.join(" | ")}`);
  if (diag.externalRequests.length) issues.push(`external request: ${diag.externalRequests.join(" | ")}`);
  return issues;
}

async function checkDiagnostics(id, diag) {
  const issues = diagIssues(diag);
  record(id, issues.length === 0, issues.join(" ; "));
}

async function waitView(page, route) {
  await page.waitForSelector('[data-testid="view-title"]', { timeout: 15000 });
  await page.waitForSelector(route.ready, { timeout: 15000 });
}

async function pageOverflow(page) {
  return page.evaluate(() => {
    const root = document.scrollingElement || document.documentElement;
    return root.scrollWidth - root.clientWidth;
  });
}

async function countRows(page, selector) {
  return page.locator(selector).count();
}

/* ------------------------------------------------------------------ */
/* 1. 加载矩阵：四路由 × 两视口 × 明暗主题                            */
/* ------------------------------------------------------------------ */

async function runLoadMatrix(browser, base) {
  for (const theme of THEMES) {
    const context = await browser.newContext({ colorScheme: theme });
    try {
      for (const viewport of VIEWPORTS) {
        for (const route of ROUTES) {
          const prefix = `load.${route.name}.${theme}.${viewport.label}`;
          const page = await context.newPage();
          await page.setViewportSize({ width: viewport.width, height: viewport.height });
          const diag = attachDiagnostics(page, base);
          try {
            await check(`${prefix}.ready`, async () => {
              await page.goto(`${base}/index.html${route.hash}`, { waitUntil: "load", timeout: 20000 });
              await waitView(page, route);
              await page.waitForTimeout(180);
              return { ok: true };
            });

            await check(`${prefix}.title`, async () => {
              const text = (await page.textContent('[data-testid="view-title"]')).trim();
              return { ok: text === route.title, detail: `got=${text}` };
            });

            await check(`${prefix}.theme`, async () => {
              const applied = await page.getAttribute("html", "data-theme");
              return { ok: applied === theme, detail: `data-theme=${applied}` };
            });

            await check(`${prefix}.no-page-horizontal-scroll`, async () => {
              const overflow = await pageOverflow(page);
              return { ok: overflow <= 1, detail: `overflow=${overflow}px` };
            });

            await checkDiagnostics(`${prefix}.diagnostics`, diag);

            if (viewport.width === 1440 && (theme === "light" || route.name === "overview")) {
              await page.screenshot({
                path: path.join(SHOTS, `verify-core-${route.name}-1440-${theme}.png`),
                fullPage: false,
              });
            }
            if (viewport.width === 360 && theme === "light") {
              await page.screenshot({
                path: path.join(SHOTS, `verify-core-${route.name}-360-light.png`),
                fullPage: false,
              });
            }
          } finally {
            await page.close();
          }
        }
      }
    } finally {
      await context.close();
    }
  }
}

/* ------------------------------------------------------------------ */
/* 2. overview                                                        */
/* ------------------------------------------------------------------ */

async function blockOverview(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load" });
    await waitView(page, ROUTES[0]);
    await page.waitForTimeout(250);

    await check("overview.kpi-strip-6", async () => {
      const n = await page.locator('[data-testid="kpi-strip"] > .el-kpi').count();
      return { ok: n === 6, detail: `cells=${n}` };
    });

    await check("overview.channel-load-table-rows-ge-4", async () => {
      const n = await countRows(page, '[data-testid="channel-load-table"] tbody tr');
      return { ok: n >= 4, detail: `rows=${n}` };
    });

    await check("overview.trend-chart-exists", async () => {
      const n = await page.locator('[data-testid="trend-chart"]').count();
      return { ok: n === 1, detail: `count=${n}` };
    });

    await check("overview.trend-chart-hover-tooltip", async () => {
      const trend = page.locator('[data-testid="trend-chart"]');
      await trend.hover();
      await page.waitForTimeout(180);
      const n = await page.locator('[data-testid="trend-chart"] .el-chart-tooltip:not([hidden])').count();
      return { ok: n > 0, detail: `visibleTooltips=${n}` };
    });

    for (const id of ["fault-list", "control-audit-list", "forward-queue-list"]) {
      await check(`overview.${id}-exists`, async () => {
        const n = await page.locator(`[data-testid="${id}"]`).count();
        return { ok: n === 1, detail: `count=${n}` };
      });
    }

    await check("overview.empty-scenario", async () => {
      await page.selectOption('[data-testid="scenario-select"]', "empty");
      await page.waitForSelector('[data-testid="overview-empty"]', { timeout: 12000 });
      const visible = await page.locator('[data-testid="overview-empty"]').isVisible();
      return { ok: visible, detail: `overview-empty visible=${visible}` };
    });

    await checkDiagnostics("overview.interaction-diagnostics", diag);
  } finally {
    await page.close();
    await context.close();
  }
}

/* ------------------------------------------------------------------ */
/* 3. devices                                                         */
/* ------------------------------------------------------------------ */

async function blockDevices(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/devices`, { waitUntil: "load" });
    await waitView(page, ROUTES[1]);
    await page.waitForTimeout(200);

    await check("devices.tree-4-channels", async () => {
      const n = await page.locator('[data-testid^="tree-channel-"]').count();
      return { ok: n === 4, detail: `channels=${n}` };
    });

    await check("devices.channel-device-table-2-devices", async () => {
      await page.click('[data-testid="tree-channel-ch_rs485_1"]');
      await page.waitForSelector('[data-testid="channel-device-table"]', { timeout: 10000 });
      await page.waitForTimeout(250);
      const n = await countRows(page, '[data-testid="channel-device-table"] tbody tr[data-row-key]');
      return { ok: n === 2, detail: `rows=${n}` };
    });

    await check("devices.point-table-rows-ge-20", async () => {
      await page.click('[data-testid="tree-device-dev_meter_01"]');
      await page.waitForSelector('[data-testid="point-table"]', { timeout: 10000 });
      await page.waitForTimeout(350);
      const n = await countRows(page, '[data-testid="point-table"] tbody tr[data-row-key]');
      return { ok: n >= 20, detail: `rows=${n}` };
    });

    await check("devices.addr-mode-plc-40001", async () => {
      await page.locator('[data-testid="addr-mode"] button', { hasText: "PLC" }).click();
      await page.waitForTimeout(220);
      const text = (await page.locator('[data-testid="point-row-dev_meter_01.pt_voltage_a"] .el-devices-addr').innerText()).trim();
      return { ok: text === "40001", detail: `firstPointAddr=${text}` };
    });

    await check("devices.point-inspector-lastgood", async () => {
      await page.click('[data-testid="point-row-dev_meter_01.pt_voltage_a"]');
      await page.waitForTimeout(220);
      const inspector = page.locator('[data-testid="point-inspector"]');
      if ((await inspector.count()) !== 1) return { ok: false, detail: "point-inspector missing" };
      const text = await inspector.innerText();
      return { ok: /最后有效值/.test(text), detail: `contains最后有效值=${/最后有效值/.test(text)}` };
    });

    await page.screenshot({ path: path.join(SHOTS, "verify-core-devices-inspector-1440.png"), fullPage: false });

    await check("devices.tab-tasks", async () => {
      await page.click('[data-testid="device-tab-tasks"]');
      await page.waitForSelector('[data-testid="task-table"]', { state: "visible", timeout: 10000 });
      return { ok: await page.locator('[data-testid="task-table"]').isVisible() };
    });

    await check("devices.tab-control", async () => {
      await page.click('[data-testid="device-tab-control"]');
      await page.waitForSelector('[data-testid="control-submit"]', { state: "visible", timeout: 10000 });
      return { ok: await page.locator('[data-testid="control-submit"]').isVisible() };
    });

    await check("devices.comm_faults-dev_meter_02-offline", async () => {
      await page.selectOption('[data-testid="scenario-select"]', "comm_faults");
      // 场景切换后数据需异步重载；轮询等待设备树健康状态刷新，避免读取旧 aria-label。
      let label = "";
      const deadline = Date.now() + 12000;
      do {
        const node = page.locator('[data-testid="tree-device-dev_meter_02"]');
        if ((await node.count()) === 1) label = (await node.getAttribute("aria-label")) || "";
        if (/离线/.test(label)) break;
        await page.waitForTimeout(200);
      } while (Date.now() < deadline);
      return { ok: /离线/.test(label), detail: `aria-label=${label || "missing"}` };
    });

    await check("devices.comm_faults-paused-lastgood", async () => {
      await page.click('[data-testid="tree-device-dev_temp_01"]');
      await page.waitForSelector('[data-testid="point-table"]', { timeout: 10000 });
      await page.waitForTimeout(450);
      const rows = page.locator('[data-testid="point-table"] tr[data-quality="paused"]');
      const n = await rows.count();
      if (n < 1) {
        return { ok: false, detail: "no tr[data-quality=paused] in point-table" };
      }
      const text = (await rows.first().locator(".el-devices-lastgood").innerText()).trim();
      return { ok: /保留/.test(text) && /\d/.test(text), detail: `paused-lastgood=${text}` };
    });

    await check("devices.empty-scenario", async () => {
      await page.selectOption('[data-testid="scenario-select"]', "empty");
      await page.waitForSelector('[data-testid="tree-empty-new-channel"]', { timeout: 12000 });
      const treeEmpty = await page.locator('[data-testid="tree-empty-new-channel"]').count();
      const workspaceEmpty = await page.locator('[data-testid="workspace-empty-new-channel"]').count();
      return { ok: treeEmpty === 1 && workspaceEmpty === 1, detail: `tree=${treeEmpty} workspace=${workspaceEmpty}` };
    });

    await checkDiagnostics("devices.interaction-diagnostics", diag);
  } finally {
    await page.close();
    await context.close();
  }
}

/* ------------------------------------------------------------------ */
/* 4. templates                                                       */
/* ------------------------------------------------------------------ */

async function blockTemplates(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/templates`, { waitUntil: "load" });
    await waitView(page, ROUTES[2]);
    await page.waitForTimeout(200);

    await check("templates.template-list-ge-4", async () => {
      const n = await page.locator('[data-testid^="template-item-"]').count();
      return { ok: n >= 4, detail: `items=${n}` };
    });

    await check("templates.six-tabs", async () => {
      const n = await page.locator('[data-testid^="template-tab-"]').count();
      return { ok: n === 6, detail: `tabs=${n}` };
    });

    const tabPanels = [
      ["overview", "template-overview"],
      ["tasks", "template-tasks"],
      ["points", "template-points"],
      ["virtual", "template-virtual"],
      ["control", "template-control"],
      ["script", "template-script"],
    ];
    for (const [tab, panel] of tabPanels) {
      await check(`templates.tab-${tab}-switchable`, async () => {
        await page.click(`[data-testid="template-tab-${tab}"]`);
        await page.waitForSelector(`[data-testid="${panel}"]`, { state: "visible", timeout: 10000 });
        return { ok: await page.locator(`[data-testid="${panel}"]`).isVisible() };
      });
    }

    await check("templates.task-range-bar-exists", async () => {
      await page.click('[data-testid="template-tab-tasks"]');
      await page.waitForSelector('[data-testid="task-range-bar"]', { state: "visible", timeout: 10000 });
      return { ok: (await page.locator('[data-testid="task-range-bar"]').count()) === 1 };
    });

    await check("templates.vpoint-cycle-status-exists", async () => {
      await page.click('[data-testid="template-tab-virtual"]');
      await page.waitForSelector('[data-testid="vpoint-table"]', { state: "visible", timeout: 10000 });
      const n = await page.locator('[data-testid="vpoint-cycle-status"]').count();
      return { ok: n === 1, detail: `count=${n}` };
    });

    await check("templates.hex-defaults-uint16-ABCD-0.1", async () => {
      await page.click('[data-testid="template-tab-points"]');
      await page.waitForSelector('[data-testid="point-editor-table"]', { state: "visible", timeout: 10000 });
      const input = await page.inputValue('[data-testid="hex-tester-input"]');
      const dataType = await page.inputValue('[data-testid="hex-tester-datatype"]');
      const scale = await page.inputValue('[data-testid="hex-tester-scale"]');
      const order = (await page.locator('[data-testid="hex-tester-byteorder"] [aria-pressed="true"]').innerText()).trim();
      return {
        ok: input === "08 9D" && dataType === "uint16" && order === "ABCD" && scale === "0.1",
        detail: `input=${input} datatype=${dataType} order=${order} scale=${scale}`,
      };
    });

    await check("templates.hex-preview-220.5", async () => {
      await page.fill('[data-testid="hex-tester-input"]', "08 9D");
      await page.waitForFunction(
        () => {
          const node = document.querySelector('[data-testid="hex-tester-preview"]');
          return node && node.textContent.includes("220.5");
        },
        { timeout: 8000 },
      );
      const text = await page.locator('[data-testid="hex-tester-preview"]').innerText();
      return { ok: text.includes("220.5"), detail: `preview=${text.replace(/\s+/g, " ").slice(0, 140)}` };
    });

    await page.screenshot({ path: path.join(SHOTS, "verify-core-templates-points-1440.png"), fullPage: false });

    await check("templates.empty-scenario", async () => {
      await page.selectOption('[data-testid="scenario-select"]', "empty");
      await page.waitForSelector('[data-testid="template-list-empty"]', { timeout: 12000 });
      const emptyState = await page.locator('[data-testid="template-empty-state"]').count();
      const listEmpty = await page.locator('[data-testid="template-list-empty"]').isVisible();
      return { ok: emptyState === 1 && listEmpty, detail: `emptyState=${emptyState} listEmpty=${listEmpty}` };
    });

    await checkDiagnostics("templates.interaction-diagnostics", diag);
  } finally {
    await page.close();
    await context.close();
  }
}

/* ------------------------------------------------------------------ */
/* 5. diagnostics                                                     */
/* ------------------------------------------------------------------ */

async function blockDiagnostics(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/diagnostics`, { waitUntil: "load" });
    await waitView(page, ROUTES[3]);
    await page.waitForTimeout(250);

    await check("diagnostics.frame-table-has-rows", async () => {
      const n = await countRows(page, '[data-testid="frame-table"] tbody tr[data-row-key]');
      return { ok: n > 0, detail: `rows=${n}` };
    });

    await check("diagnostics.frame-decoder-MBAP-or-RTU-CRC", async () => {
      await page.locator('[data-testid="frame-table"] tbody tr[data-row-key]').first().click();
      await page.waitForSelector('[data-testid="frame-decoder"] .el-diag-decoder-head', { timeout: 8000 });
      const text = await page.locator('[data-testid="frame-decoder"]').innerText();
      const protocol = /MBAP|RTU/.test(text);
      const field = /CRC|功能码/.test(text);
      return { ok: protocol && field, detail: `protocol=${protocol} field=${field}` };
    });

    await page.click('[data-testid="diag-tab-manual"]');
    await page.waitForSelector('[data-testid="manual-tx-form"]', { state: "visible", timeout: 8000 });

    await check("diagnostics.pause-stream", async () => {
      await page.click('[data-testid="diag-pause"]');
      await page.waitForTimeout(300);
      const pressed = await page.getAttribute('[data-testid="diag-pause"]', "aria-pressed");
      return { ok: pressed === "true", detail: `aria-pressed=${pressed}` };
    });

    const frameCountBefore = await countRows(page, '[data-testid="frame-table"] tbody tr[data-row-key]');

    await check("diagnostics.manual-slave-0-blocked", async () => {
      await page.fill('[data-testid="manual-slave"]', "0");
      await page.waitForTimeout(150);
      const errorVisible = await page.locator('[data-testid="manual-slave-error"]').isVisible();
      const errorText = errorVisible ? await page.locator('[data-testid="manual-slave-error"]').innerText() : "";
      const sendDisabled = await page.locator('[data-testid="manual-send"]').isDisabled();
      await page.waitForTimeout(400);
      const after = await countRows(page, '[data-testid="frame-table"] tbody tr[data-row-key]');
      const ok = errorVisible && /1[–-]247/.test(errorText) && sendDisabled && after === frameCountBefore;
      return {
        ok,
        detail: `errorVisible=${errorVisible} error="${errorText.replace(/\s+/g, " ")}" sendDisabled=${sendDisabled} framesBefore=${frameCountBefore} framesAfter=${after}`,
      };
    });

    await check("diagnostics.manual-fc-06-write-warning", async () => {
      await page.fill('[data-testid="manual-slave"]', "1");
      await page.selectOption('[data-testid="manual-fc"]', "6");
      await page.waitForTimeout(180);
      const visible = await page.locator('[data-testid="manual-write-warning"]').isVisible();
      const text = visible ? await page.locator('[data-testid="manual-write-warning"]').innerText() : "";
      return { ok: visible && /NoRetry/.test(text), detail: `visible=${visible} containsNoRetry=${/NoRetry/.test(text)}` };
    });

    await check("diagnostics.manual-confirm-inserts-new-tx", async () => {
      await page.click('[data-testid="manual-send"]');
      await page.waitForSelector('[data-testid="manual-confirm"]', { timeout: 8000 });
      await page.click('[data-testid="manual-confirm"]');
      await page.waitForFunction(
        (before) => document.querySelectorAll('[data-testid="frame-table"] tbody tr[data-row-key]').length > before,
        frameCountBefore,
        { timeout: 8000 },
      );
      await page.waitForTimeout(400);
      const after = await countRows(page, '[data-testid="frame-table"] tbody tr[data-row-key]');
      const sources = await page.locator('[data-testid="frame-table"] tbody tr[data-row-key] .el-diag-source').allInnerTexts();
      const hasManual = sources.some((item) => /manual|手动/.test(item));
      return { ok: after > frameCountBefore && hasManual, detail: `framesBefore=${frameCountBefore} framesAfter=${after} sources=${sources.slice(-4).join(",")}` };
    });

    await page.screenshot({ path: path.join(SHOTS, "verify-core-diagnostics-manual-1440.png"), fullPage: false });

    await check("diagnostics.comm_faults-renders", async () => {
      await page.selectOption('[data-testid="scenario-select"]', "comm_faults");
      await page.waitForSelector('[data-testid="frame-table"] tbody tr[data-row-key]', { timeout: 15000 });
      return { ok: true };
    });

    const filters = [
      { channel: "ch_rs485_1", result: "timeout", expect: /超时/ },
      { channel: "ch_rs485_2", result: "crc_err", expect: /CRC|校验/ },
      { channel: "ch_tcp_plc1", result: "exception", expect: /异常|Illegal|exception/i },
    ];
    for (const filter of filters) {
      await check(`diagnostics.comm_faults-filter-${filter.result}`, async () => {
        await page.selectOption('[data-testid="diag-channel-filter"]', filter.channel);
        await page.selectOption('[data-testid="diag-result-filter"]', filter.result);
        await page.waitForTimeout(350);
        const n = await countRows(page, '[data-testid="frame-table"] tbody tr[data-row-key]');
        const body = n > 0 ? await page.locator('[data-testid="frame-table"] tbody').innerText() : "";
        return { ok: n >= 1 && filter.expect.test(body), detail: `rows=${n} expected=${filter.expect}` };
      });
    }

    await check("diagnostics.empty-scenario", async () => {
      await page.selectOption('[data-testid="scenario-select"]', "empty");
      await page.waitForSelector('[data-testid="diag-empty"]', { timeout: 15000 });
      const text = await page.locator('[data-testid="diag-empty"]').innerText();
      return { ok: /暂无报文/.test(text), detail: text.replace(/\s+/g, " ").slice(0, 120) };
    });

    await checkDiagnostics("diagnostics.interaction-diagnostics", diag);
  } finally {
    await page.close();
    await context.close();
  }
}

/* ------------------------------------------------------------------ */
/* 6. devices 中屏：双栏 + 检查器抽屉不溢出                            */
/* ------------------------------------------------------------------ */

async function blockDevicesLayout(browser, base, width, height) {
  const label = `${width}x${height}`;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/devices`, { waitUntil: "load" });
    await waitView(page, ROUTES[1]);
    await page.waitForTimeout(200);

    await check(`devices.${label}.two-column`, async () => {
      const tree = page.locator('[data-testid="device-tree"]');
      const workspace = page.locator('[data-testid="device-workspace"]');
      const treeVisible = await tree.isVisible();
      const wsVisible = await workspace.isVisible();
      if (!treeVisible || !wsVisible) {
        return { ok: false, detail: `treeVisible=${treeVisible} workspaceVisible=${wsVisible}` };
      }
      const treeBox = await tree.boundingBox();
      const wsBox = await workspace.boundingBox();
      if (!treeBox || !wsBox) return { ok: false, detail: "boundingBox unavailable" };
      const sideBySide = treeBox.x + treeBox.width <= wsBox.x + 1;
      return {
        ok: sideBySide && treeBox.width > 0 && wsBox.width > 0,
        detail: `tree=[${treeBox.x},${treeBox.width}] workspace=[${wsBox.x},${wsBox.width}] sideBySide=${sideBySide}`,
      };
    });

    await page.click('[data-testid="tree-device-dev_meter_01"]');
    await page.waitForSelector('[data-testid="point-table"]', { timeout: 10000 });

    await check(`devices.${label}.inspector-drawer-contained`, async () => {
      await page.click('[data-testid="point-row-dev_meter_01.pt_voltage_a"]');
      await page.waitForSelector('[data-testid="point-inspector"]', { state: "visible", timeout: 8000 });
      await page.waitForTimeout(250);
      const inspector = page.locator('[data-testid="point-inspector"]');
      const box = await inspector.boundingBox();
      if (!box) return { ok: false, detail: "inspector boundingBox unavailable" };
      const overflow = await pageOverflow(page);
      const horizontallyContained = box.x >= -1 && box.x + box.width <= width + 1 && box.width <= width + 1;
      const verticallyContained = box.y >= -1 && box.y + box.height <= height + 1;
      return {
        ok: horizontallyContained && verticallyContained && overflow <= 1,
        detail: `inspector=[x=${Math.round(box.x)},y=${Math.round(box.y)},w=${Math.round(box.width)},h=${Math.round(box.height)}] pageOverflow=${overflow}px`,
      };
    });

    await page.screenshot({ path: path.join(SHOTS, `verify-core-devices-${width}-inspector.png`), fullPage: false });
    await checkDiagnostics(`devices.${label}.diagnostics`, diag);
  } finally {
    await page.close();
    await context.close();
  }
}

/* ------------------------------------------------------------------ */
/* 报告                                                               */
/* ------------------------------------------------------------------ */

function writeReport() {
  const passed = results.filter((item) => item.ok).length;
  const failed = results.length - passed;
  let screenshots = [];
  try {
    screenshots = fs
      .readdirSync(SHOTS)
      .filter((name) => name.startsWith("verify-core-") && name.endsWith(".png"))
      .sort();
  } catch {
    screenshots = [];
  }
  const report = {
    generatedAt: new Date().toISOString(),
    command: COMMAND,
    workspace: ROOT,
    viewports: VIEWPORTS.map((item) => item.label),
    themes: THEMES,
    total: results.length,
    passed,
    failed,
    results,
    screenshots,
  };
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + "\n");
  return report;
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.mkdirSync(REPORTS, { recursive: true });

  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true });
  let report;

  try {
    await runLoadMatrix(browser, base);
    await blockOverview(browser, base);
    await blockDevices(browser, base);
    await blockTemplates(browser, base);
    await blockDiagnostics(browser, base);
    await blockDevicesLayout(browser, base, 960, 720);
    await blockDevicesLayout(browser, base, 640, 720);
  } catch (error) {
    record("harness.crash", false, error && error.stack ? error.stack : String(error));
  } finally {
    report = writeReport();
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  for (const item of results) {
    console.log(`${item.ok ? "PASS" : "FAIL"} ${item.id}${item.detail ? ` — ${item.detail}` : ""}`);
  }
  console.log(`\ncore-verify: ${report.passed}/${report.total} passed, ${report.failed} failed`);
  console.log(`report: ${REPORT_PATH}`);
  if (report.failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error("core-verify harness crashed:", error && error.stack ? error.stack : error);
  process.exit(1);
});
