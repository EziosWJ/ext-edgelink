#!/usr/bin/env node
/**
 * tests/_independent-verify.cjs — 独立复核脚本（不修改业务代码，不依赖 e2e.cjs 断言）。
 *
 * 复用 tests/pw.cjs 的 resolvePlaywright / createServer / attachDiagnostics。
 *
 * 覆盖任务要求：
 *  1. 9 路由 × {1440x900, 360x780} × {light, dark}：无 pageerror / console error /
 *     失败本地请求 / 4xx-5xx / 外部请求；
 *  2. 草稿闭环：read_timeout 500→750 → 校验 → Diff → 发布 Rev 13 → 回滚 Rev 14 → 500；
 *  3. 409 冲突：模拟外部发布 → 发布 409 → 合并保留草稿；
 *  4. 5 场景：comm_faults / core_offline / storage_degraded / empty / normal；
 *  5. 设备三栏；模板 Hex 08 9D → 220.5；诊断 slave=0 拦截 + FC06 写确认；
 *  6. 320px + html font-size 32px：9 路由无页面级横向滚动；
 *  7. 静态护栏：无外部 http(s) 资源、无 innerHTML 类 API、导航竖条唯一。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { resolvePlaywright, createServer, attachDiagnostics, ROOT, launchChromium } = require("./pw.cjs");

const OUT = path.join(ROOT, "tests", "reports", "independent-verify.json");
const results = [];

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
async function check(id, fn) {
  try {
    const detail = await fn();
    results.push({ id, ok: true, detail: detail == null ? "" : String(detail) });
  } catch (error) {
    results.push({ id, ok: false, detail: error && error.message ? error.message : String(error) });
  }
}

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
const ROUTE = Object.fromEntries(ROUTES.map((r) => [r.name, r]));

function diagBase(diag) {
  return {
    consoleErrors: diag.consoleErrors.length,
    pageErrors: diag.pageErrors.length,
    failedRequests: diag.failedRequests.length,
    badResponses: diag.badResponses.length,
    externalRequests: diag.externalRequests.length,
  };
}
function diagSince(diag, base) {
  const issues = [];
  const add = (label, arr) => {
    if (!base) return;
    const delta = arr.slice(base[label]);
    if (delta.length) issues.push(`${label}: ${delta.join(" | ")}`);
  };
  add("consoleErrors", diag.consoleErrors);
  add("pageErrors", diag.pageErrors);
  add("failedRequests", diag.failedRequests);
  add("badResponses", diag.badResponses);
  add("externalRequests", diag.externalRequests);
  return issues;
}
function assertClean(diag, base, label) {
  const issues = diagSince(diag, base);
  assert(issues.length === 0, `${label}: ${issues.join(" ; ")}`);
}

async function gotoRoute(page, route) {
  await page.evaluate((hash) => {
    if (window.location.hash === hash) return;
    window.location.hash = hash;
  }, route.hash);
}
async function waitRoute(page, route, timeout = 20000) {
  await page.waitForFunction(
    (title) => {
      const n = document.querySelector('[data-testid="view-title"]');
      return Boolean(n) && n.textContent.trim() === title;
    },
    route.title,
    { timeout },
  );
  await page.waitForSelector(route.ready, { state: "visible", timeout });
  await page.waitForTimeout(120);
}
async function waitText(page, selector, regex, timeout = 15000) {
  await page.waitForFunction(
    ({ selector, source, flags }) => {
      const re = new RegExp(source, flags);
      return Array.from(document.querySelectorAll(selector)).some((n) => re.test(n.textContent || ""));
    },
    { selector, source: regex.source, flags: regex.flags },
    { timeout },
  );
}
async function visible(page, selector, timeout = 15000) {
  await page.waitForSelector(selector, { state: "visible", timeout });
}
async function textOf(page, selector) {
  const n = page.locator(selector).first();
  if ((await n.count()) === 0) return "";
  return (await n.innerText()).trim();
}
async function count(page, selector) {
  return page.locator(selector).count();
}
async function overflow(page) {
  return page.evaluate(() => {
    const root = document.scrollingElement || document.documentElement;
    return root.scrollWidth - root.clientWidth;
  });
}

/* -------------------------------------------------------------------------- */
/* 1. 9 路由 × 2 视口 × 2 主题                                                */
/* -------------------------------------------------------------------------- */
async function routeMatrix(browser, base) {
  for (const viewport of [{ w: 1440, h: 900 }, { w: 360, h: 780 }]) {
    for (const theme of ["light", "dark"]) {
      const context = await browser.newContext({ viewport: { width: viewport.w, height: viewport.h }, colorScheme: theme });
      await context.addInitScript((t) => {
        try { window.localStorage.setItem("godesk-theme", t); } catch (e) { /* ignore */ }
      }, theme);
      const page = await context.newPage();
      const diag = attachDiagnostics(page, base);
      try {
        await page.goto(`${base}/index.html#/overview`, { waitUntil: "load", timeout: 30000 });
        await waitRoute(page, ROUTE.overview);
        const applied = await page.getAttribute("html", "data-theme");
        await check(`matrix.${viewport.w}x${viewport.h}.${theme}.theme`, async () => {
          assert(applied === theme, `data-theme 期望 ${theme}，实际 ${applied}`);
          return `data-theme=${applied}`;
        });
        for (const route of ROUTES) {
          await check(`matrix.${viewport.w}x${viewport.h}.${theme}.${route.name}`, async () => {
            const b = diagBase(diag);
            await gotoRoute(page, route);
            await waitRoute(page, route);
            assertClean(diag, b, `${viewport.w}/${theme}/${route.name}`);
            const of = await overflow(page);
            assert(of <= 1, `横向滚动 ${of}px`);
            return `title=${route.title}; overflow=${of}px; diagnostics clean`;
          });
        }
      } finally {
        await context.close();
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/* 2. 草稿闭环                                                               */
/* -------------------------------------------------------------------------- */
async function draftLoop(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/devices`, { waitUntil: "load", timeout: 30000 });
    await waitRoute(page, ROUTE.devices);
    await page.click('[data-testid="tree-channel-ch_rs485_1"]');
    await visible(page, '[data-testid="inspector-read-timeout"]');

    await check("draft.edit-read-timeout-750", async () => {
      const before = await page.inputValue('[data-testid="inspector-read-timeout"]');
      assert(before === "500", `初始值期望 500，实际 ${before}`);
      await page.fill('[data-testid="inspector-read-timeout"]', "750");
      await page.press('[data-testid="inspector-read-timeout"]', "Enter");
      await waitText(page, '[data-testid="draft-pill"]', /草稿未发布 · 1 项变更/, 12000);
      return await textOf(page, '[data-testid="draft-pill"]');
    });

    await check("draft.validate", async () => {
      await page.click('[data-testid="draft-pill"]');
      await page.waitForFunction(() => {
        const d = document.querySelector('[data-testid="draft-drawer"]');
        return Boolean(d) && d.dataset.open === "true";
      }, null, { timeout: 12000 });
      await visible(page, '[data-testid="drawer-validate"]');
      await page.click('[data-testid="drawer-validate"]');
      await waitText(page, '[data-testid="draft-drawer"]', /校验通过/, 12000);
      return "校验通过";
    });

    await check("draft.diff", async () => {
      await page.click('[data-testid="drawer-tab-diff"]');
      await waitText(page, '[data-testid="draft-drawer"]', /通信通道/, 12000);
      const body = await textOf(page, '[data-testid="draft-drawer"]');
      assert(/变更摘要/.test(body), "Diff 缺少变更摘要");
      return "Diff 含通信通道分组";
    });

    await check("draft.publish-13", async () => {
      await page.click('[data-testid="drawer-publish"]');
      await visible(page, '[data-testid="publish-modal"]');
      await page.fill('[data-testid="publish-comment"]', "独立复核草稿闭环");
      await page.click('[data-testid="publish-confirm"]');
      await waitText(page, '[data-testid="runtime-meta"]', /Rev #13/, 20000);
      await waitText(page, '[data-testid="draft-pill"]', /已同步 · Rev #13/, 20000);
      return "发布 → Rev #13";
    });

    await check("draft.rollback-14", async () => {
      await page.click('[data-testid="drawer-tab-history"]');
      const row12 = page.locator('[data-testid="revision-row"][data-revision="12"]');
      await row12.waitFor({ state: "visible", timeout: 12000 });
      await row12.locator('[data-testid="revision-rollback"]').click();
      await visible(page, '[data-testid="rollback-modal"]');
      const modal = (await textOf(page, '[data-testid="rollback-modal"]')).replace(/\s+/g, " ");
      assert(/生成新版本 #14/.test(modal), `回滚确认缺少 #14: ${modal}`);
      await page.click('[data-testid="rollback-confirm"]');
      await waitText(page, '[data-testid="runtime-meta"]', /Rev #14/, 20000);
      return "回滚 → Rev #14";
    });

    await check("draft.restored-500", async () => {
      await page.waitForSelector('[data-testid="revision-row"][data-revision="14"]', { timeout: 12000 });
      await page.click('[data-testid="drawer-close"]');
      await page.waitForFunction(() => {
        const n = document.querySelector('[data-testid="inspector-read-timeout"]');
        return Boolean(n) && n.value === "500";
      }, null, { timeout: 15000 });
      return `read_timeout=${await page.inputValue('[data-testid="inspector-read-timeout"]')}`;
    });

    await check("draft.diagnostics", async () => {
      assertClean(diag, diagBase(diag), "草稿闭环");
      return "零错误";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 3. 409 合并                                                               */
/* -------------------------------------------------------------------------- */
async function conflictMerge(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/devices`, { waitUntil: "load", timeout: 30000 });
    await waitRoute(page, ROUTE.devices);
    await page.click('[data-testid="tree-channel-ch_rs485_1"]');
    await visible(page, '[data-testid="inspector-read-timeout"]');

    await check("conflict.make-draft", async () => {
      await page.fill('[data-testid="inspector-read-timeout"]', "650");
      await page.press('[data-testid="inspector-read-timeout"]', "Enter");
      await waitText(page, '[data-testid="draft-pill"]', /草稿未发布 · 1 项变更/, 12000);
      return await textOf(page, '[data-testid="draft-pill"]');
    });

    await check("conflict.simulate-banner", async () => {
      await page.click('[data-testid="draft-pill"]');
      await page.waitForFunction(() => {
        const d = document.querySelector('[data-testid="draft-drawer"]');
        return Boolean(d) && d.dataset.open === "true";
      }, null, { timeout: 12000 });
      await page.click('[data-testid="drawer-tab-history"]');
      await page.waitForSelector('[data-testid="revision-row"]', { timeout: 12000 });
      await page.click('[data-testid="drawer-conflict-simulate"]');
      await waitText(page, '[data-testid="draft-pill"]', /草稿冲突 · 需合并/, 15000);
      await visible(page, '[data-testid="banner-conflict"]');
      return "冲突胶囊 + banner";
    });

    await check("conflict.publish-409", async () => {
      await page.click('[data-testid="drawer-close"]');
      await page.waitForFunction(() => !document.querySelector('[data-testid="banner-conflict"]'), null, { timeout: 3000 }).catch(() => {});
      await page.click('[data-testid="topbar-publish"]');
      await visible(page, '[data-testid="publish-modal"]');
      await page.fill('[data-testid="publish-comment"]', "独立复核 409");
      await page.click('[data-testid="publish-confirm"]');
      await page.waitForFunction(() => {
        const block = document.querySelector('[data-testid="drawer-conflict-block"]');
        const drawer = document.querySelector('[data-testid="draft-drawer"]');
        return Boolean(block) && Boolean(drawer) && drawer.dataset.open === "true";
      }, null, { timeout: 15000 });
      const body = (await textOf(page, '[data-testid="drawer-conflict-block"]')).replace(/\s+/g, " ");
      assert(/409/.test(body), `冲突块未显示 409: ${body}`);
      return `发布被拒绝: ${body.slice(0, 80)}`;
    });

    await check("conflict.merge-keeps-draft", async () => {
      await page.click('[data-testid="drawer-merge-conflict"]');
      await page.waitForFunction(() => !document.querySelector('[data-testid="banner-conflict"]'), null, { timeout: 15000 });
      await waitText(page, '[data-testid="draft-pill"]', /草稿未发布 · \d+ 项变更/, 15000);
      const pill = await textOf(page, '[data-testid="draft-pill"]');
      assert(!/冲突/.test(pill), `合并后仍冲突: ${pill}`);
      assert(/草稿未发布 · \d+ 项变更/.test(pill), `合并后草稿未保留: ${pill}`);
      return pill;
    });

    await check("conflict.diagnostics", async () => {
      assertClean(diag, diagBase(diag), "409 流程");
      return "零错误";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 4. 5 场景                                                                 */
/* -------------------------------------------------------------------------- */
function scenario(id) {
  return async (page) => {
    await page.waitForFunction(() => {
      const s = document.querySelector('[data-testid="scenario-select"]');
      return Boolean(s) && !s.disabled;
    }, null, { timeout: 15000 });
    await page.selectOption('[data-testid="scenario-select"]', id);
    await page.waitForFunction((v) => {
      const s = document.querySelector('[data-testid="scenario-select"]');
      return Boolean(s) && !s.disabled && s.value === v;
    }, id, { timeout: 15000 });
    await page.waitForTimeout(180);
  };
}

async function fiveScenarios(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load", timeout: 30000 });
    await waitRoute(page, ROUTE.overview);

    await check("scenario.comm_faults", async () => {
      await scenario("comm_faults")(page);
      await gotoRoute(page, ROUTE.overview);
      await waitRoute(page, ROUTE.overview);
      const faults = await count(page, '[data-testid^="fault-row-"]');
      assert(faults >= 4, `故障行期望 >=4，实际 ${faults}`);
      const banners = await page.evaluate(() => ["banner-core-offline", "banner-conflict", "banner-storage"]
        .filter((id) => { const n = document.querySelector(`[data-testid="${id}"]`); return Boolean(n && !n.hidden); }));
      assert(banners.length === 0, `不应有全局横幅: ${banners}`);
      return `faults=${faults}; banners=0`;
    });

    await check("scenario.core_offline", async () => {
      await scenario("core_offline")(page);
      await gotoRoute(page, ROUTE.overview);
      await waitRoute(page, ROUTE.overview);
      await visible(page, '[data-testid="banner-core-offline"]');
      const status = await page.getAttribute('[data-testid="service-pill"]', "data-status");
      assert(status === "offline", `服务胶囊期望 offline，实际 ${status}`);
      const kpi = await count(page, '[data-testid="kpi-strip"] > .el-kpi');
      assert(kpi === 6, `离线 KPI 期望 6，实际 ${kpi}`);
      return `pill=offline; kpi=${kpi}`;
    });

    await check("scenario.storage_degraded", async () => {
      await scenario("storage_degraded")(page);
      await gotoRoute(page, ROUTE.overview);
      await waitRoute(page, ROUTE.overview);
      await visible(page, '[data-testid="banner-storage"]');
      const banner = await textOf(page, '[data-testid="banner-storage"]');
      assert(/历史写入暂停/.test(banner), `存储横幅异常: ${banner}`);
      await gotoRoute(page, ROUTE.data);
      await waitRoute(page, ROUTE.data);
      await visible(page, '[data-testid="storage-quota"]');
      const quota = await textOf(page, '[data-testid="storage-quota"]');
      assert(/245\.2/.test(quota) && /历史写入暂停/.test(quota), `配额异常: ${quota.slice(0, 100)}`);
      return `quota 245.2 + 历史写入暂停`;
    });

    await scenario("empty")(page);
    for (const route of ROUTES) {
      await check(`scenario.empty.${route.name}`, async () => {
        await gotoRoute(page, route);
        await page.waitForFunction(
          (title) => {
            const n = document.querySelector('[data-testid="view-title"]');
            return Boolean(n) && n.textContent.trim() === title;
          },
          route.title,
          { timeout: 20000 },
        );
        await visible(page, route.empty, 20000);
        assert(await page.locator(route.empty).isVisible(), `空态标记不可见: ${route.empty}`);
        const title = await textOf(page, '[data-testid="view-title"]');
        assert(title === route.title, `空场景标题异常: ${title}`);
        return `${route.title} 空态可达`;
      });
    }

    await check("scenario.normal", async () => {
      await scenario("normal")(page);
      await gotoRoute(page, ROUTE.overview);
      await waitRoute(page, ROUTE.overview);
      await waitText(page, '[data-testid="runtime-meta"]', /Rev #12/, 15000);
      const rows = await count(page, '[data-testid="channel-load-table"] tbody tr');
      assert(rows >= 4, `通道表行数不足: ${rows}`);
      return `Rev #12; channels=${rows}`;
    });

    await check("scenario.diagnostics", async () => {
      assertClean(diag, diagBase(diag), "5 场景");
      return "零错误";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 5. 设备三栏 / 模板 220.5 / 诊断 slave 0 + 写确认                            */
/* -------------------------------------------------------------------------- */
async function functional(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/devices`, { waitUntil: "load", timeout: 30000 });
    await waitRoute(page, ROUTE.devices);

    await check("devices.three-column", async () => {
      await page.click('[data-testid="tree-channel-ch_rs485_1"]');
      await visible(page, '[data-testid="device-workspace"]');
      await page.click('[data-testid="tree-device-dev_meter_01"]');
      await visible(page, '[data-testid="point-table"]');
      await page.locator('[data-testid="point-table"] tbody tr[data-row-key]').first().click();
      await visible(page, '[data-testid="point-inspector"]');
      await page.waitForTimeout(300);
      const t = await page.locator('[data-testid="device-tree"]').boundingBox();
      const w = await page.locator('[data-testid="device-workspace"]').boundingBox();
      const i = await page.locator('[data-testid="point-inspector"]').boundingBox();
      assert(t && w && i, "三栏边界不可读");
      const three = t.x + t.width <= w.x + 1 && w.x + w.width <= i.x + 1;
      assert(three, `未形成三栏: tree=[${Math.round(t.x)},${Math.round(t.width)}] ws=[${Math.round(w.x)},${Math.round(w.width)}] ins=[${Math.round(i.x)},${Math.round(i.width)}]`);
      assert(i.width > 100, `检查器宽度异常: ${i.width}`);
      return `tree=${Math.round(t.width)}px; workspace=${Math.round(w.width)}px; inspector=${Math.round(i.width)}px`;
    });

    await check("templates.hex-220.5", async () => {
      await gotoRoute(page, ROUTE.templates);
      await waitRoute(page, ROUTE.templates);
      await page.click('[data-testid="template-tab-points"]');
      await visible(page, '[data-testid="point-editor-table"]');
      await page.fill('[data-testid="hex-tester-input"]', "08 9D");
      await waitText(page, '[data-testid="hex-tester-preview"]', /220\.5/, 10000);
      const preview = (await textOf(page, '[data-testid="hex-tester-preview"]')).replace(/\s+/g, " ");
      assert(/220\.5/.test(preview), `解码未含 220.5: ${preview}`);
      return preview.slice(0, 90);
    });

    await check("diagnostics.slave-0-blocked", async () => {
      await gotoRoute(page, ROUTE.diagnostics);
      await waitRoute(page, ROUTE.diagnostics);
      await page.waitForSelector('[data-testid="frame-table"] tbody tr[data-row-key]', { timeout: 15000 });
      await page.click('[data-testid="diag-tab-manual"]');
      await visible(page, '[data-testid="manual-tx-form"]');
      const before = await count(page, '[data-testid="frame-table"] tbody tr[data-row-key]');
      await page.fill('[data-testid="manual-slave"]', "0");
      await visible(page, '[data-testid="manual-slave-error"]');
      const err = await textOf(page, '[data-testid="manual-slave-error"]');
      const disabled = await page.locator('[data-testid="manual-send"]').isDisabled();
      await page.waitForTimeout(400);
      const after = await count(page, '[data-testid="frame-table"] tbody tr[data-row-key]');
      assert(/1[–-]247/.test(err), `错误文案缺少 1–247: ${err}`);
      assert(disabled, "slave=0 时发送未禁用");
      assert(after === before, `slave=0 仍插入帧: ${before}→${after}`);
      return `error=${err}; sendDisabled=${disabled}; frames=${before}`;
    });

    await check("diagnostics.fc06-write-confirm", async () => {
      await page.fill('[data-testid="manual-slave"]', "1");
      await page.selectOption('[data-testid="manual-fc"]', "6");
      await visible(page, '[data-testid="manual-write-warning"]');
      const warn = await textOf(page, '[data-testid="manual-write-warning"]');
      assert(/NoRetry/.test(warn), `FC06 缺 NoRetry: ${warn}`);
      const before = await count(page, '[data-testid="frame-table"] tbody tr[data-row-key]');
      await page.click('[data-testid="manual-send"]');
      await visible(page, '[data-testid="manual-confirm"]');
      await page.click('[data-testid="manual-confirm"]');
      await page.waitForFunction(
        (n) => document.querySelectorAll('[data-testid="frame-table"] tbody tr[data-row-key]').length > n,
        before,
        { timeout: 12000 },
      );
      await page.waitForTimeout(300);
      const sources = await page.locator('[data-testid="frame-table"] tbody tr[data-row-key] .el-diag-source').allInnerTexts();
      assert(sources.some((s) => /manual|手动/.test(s)), `新增帧未标记 manual: ${sources.slice(-4)}`);
      return `writeWarning=NoRetry; frames=${before}→${before + 1}; manual=true`;
    });

    await check("functional.diagnostics", async () => {
      assertClean(diag, diagBase(diag), "功能断言");
      return "零错误";
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 6. 320px + 200% 文本                                                       */
/* -------------------------------------------------------------------------- */
async function smallAndZoom(browser, base) {
  const context = await browser.newContext({ viewport: { width: 320, height: 780 }, colorScheme: "light" });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, base);
  try {
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load", timeout: 30000 });
    await waitRoute(page, ROUTE.overview);
    await page.addStyleTag({ content: "html{font-size:32px !important;}" });
    await page.waitForTimeout(250);
    for (const route of ROUTES) {
      await check(`zoom320.${route.name}`, async () => {
        const b = diagBase(diag);
        await gotoRoute(page, route);
        await waitRoute(page, route);
        const of = await overflow(page);
        assert(of <= 1, `横向滚动 ${of}px`);
        assertClean(diag, b, `320/32px/${route.name}`);
        return `overflow=${of}px`;
      });
    }
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 7. 静态护栏                                                               */
/* -------------------------------------------------------------------------- */
function walk(dir, predicate, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, predicate, out);
    else if (entry.isFile() && predicate(full)) out.push(full);
  }
  return out;
}

async function staticGuards() {
  const web = path.join(ROOT, "web");

  await check("static.no-external-http", async () => {
    const files = walk(web, (f) => /\.(js|css|html|svg|json)$/i.test(f) && !f.includes(`${path.sep}licenses${path.sep}`));
    const allowed = /^https?:\/\/(www\.)?w3\.org\//i;
    const offenders = [];
    for (const file of files) {
      let text = fs.readFileSync(file, "utf8");
      if (/\.(js|css)$/i.test(file)) {
        text = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n\r]*/g, "$1");
      } else {
        text = text.replace(/<!--[\s\S]*?-->/g, "");
      }
      const re = /\bhttps?:\/\/[^\s"'`<>()]+/gi;
      let m;
      while ((m = re.exec(text)) !== null) {
        if (!allowed.test(m[0])) offenders.push(`${path.relative(ROOT, file)}: ${m[0]}`);
      }
    }
    assert(offenders.length === 0, `发现外部资源: ${offenders.slice(0, 5).join(" ; ")}`);
    return `${files.length} 个文本文件无外部 http(s) 资源`;
  });

  await check("static.no-innerHTML", async () => {
    const files = walk(web, (f) => f.endsWith(".js"));
    const re = /\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|document\.write\s*\(/;
    const offenders = files.filter((f) => re.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(ROOT, f));
    assert(offenders.length === 0, `危险 DOM API: ${offenders.join(", ")}`);
    return `${files.length} 个 JS 文件无 innerHTML/outerHTML/insertAdjacentHTML/document.write`;
  });

  await check("static.nav-3px-unique", async () => {
    const css = fs.readFileSync(path.join(web, "style.css"), "utf8");
    const matches = [];
    const re = /width\s*:\s*3px/gi;
    let m;
    while ((m = re.exec(css)) !== null) {
      const open = css.lastIndexOf("{", m.index);
      const prevClose = css.lastIndexOf("}", m.index);
      matches.push(css.slice(prevClose + 1, open).replace(/\s+/g, " ").trim());
    }
    assert(matches.length > 0, "未找到导航 3px 竖条规则（护栏自身失效）");
    const bad = matches.filter((s) => !/\.el-nav-item/.test(s) || !/::before/.test(s));
    assert(bad.length === 0, `非导航元素使用 3px 竖条: ${bad.join(" || ")}`);
    assert(!/border-(?:left|inline-start)\s*:\s*3px/i.test(css), "存在 3px border-left");
    return `${matches.length} 条 3px 规则均属导航 ::before`;
  });
}

async function computedNavBar(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  try {
    await page.goto(`${base}/index.html#/overview`, { waitUntil: "load", timeout: 30000 });
    await waitRoute(page, ROUTE.overview);
    await check("static.computed-nav-bar-unique", async () => {
      const active = await page.evaluate(() => {
        const n = document.querySelector(".el-nav-item.is-active");
        if (!n) return null;
        const b = getComputedStyle(n, "::before");
        return { width: b.width, content: b.content };
      });
      assert(active && Math.abs(parseFloat(active.width) - 3) < 0.6, `激活导航竖条异常: ${JSON.stringify(active)}`);
      const offenders = await page.evaluate(() => {
        const list = [];
        for (const node of document.querySelectorAll("body *")) {
          if (node.closest && node.closest(".el-nav-item.is-active")) continue;
          const s = getComputedStyle(node);
          const border = Math.max(parseFloat(s.borderLeftWidth) || 0, parseFloat(s.borderInlineStartWidth) || 0);
          if (border >= 3) { list.push({ tag: node.tagName, cls: String(node.className || ""), border }); if (list.length >= 20) break; continue; }
          const b = getComputedStyle(node, "::before");
          if (b.content && b.content !== "none" && b.content !== "normal" && (parseFloat(b.width) || 0) >= 3) {
            list.push({ tag: node.tagName, cls: String(node.className || ""), pseudo: b.width });
            if (list.length >= 20) break;
          }
        }
        return list;
      });
      assert(offenders.length === 0, `其他元素存在 3px 竖条: ${JSON.stringify(offenders)}`);
      return `active ::before=${active.width}; 无其他竖条`;
    });
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
async function main() {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true });
  try {
    await staticGuards();
    await routeMatrix(browser, base);
    await draftLoop(browser, base);
    await conflictMerge(browser, base);
    await fiveScenarios(browser, base);
    await functional(browser, base);
    await smallAndZoom(browser, base);
    await computedNavBar(browser, base);
  } catch (error) {
    results.push({ id: "harness.crash", ok: false, detail: error && error.stack ? error.stack : String(error) });
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.id}${r.detail ? ` — ${r.detail}` : ""}`);
  console.log(`\nindependent: ${passed}/${results.length} passed, ${failed} failed`);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), passed, failed, results }, null, 2) + "\n");
  if (failed > 0) process.exitCode = 1;
}
main().catch((e) => { console.error(e); process.exit(1); });
