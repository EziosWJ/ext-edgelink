#!/usr/bin/env node
"use strict";
/* 修复自检探针（非验收断言集）：逐条复核审计发现。 */
const { resolvePlaywright, createServer, launchChromium } = require("./pw.cjs");

function log(name, ok, detail) {
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
}

(async () => {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true });
  try {
    // 1) 校验错误可点击跳转并聚焦
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
      const page = await ctx.newPage();
      await page.goto(`${base}/index.html#/slave`, { waitUntil: "load" });
      await page.waitForSelector('[data-testid="slave-demo-validation"]');
      await page.click('[data-testid="slave-demo-validation"]');
      await page.waitForTimeout(500);
      await page.click('[data-testid="draft-pill"]');
      await page.waitForFunction(() => document.querySelector('[data-testid="draft-drawer"]').dataset.open === "true");
      await page.click('[data-testid="drawer-tab-issues"]');
      await page.click('[data-testid="drawer-validate"]');
      await page.waitForSelector('[data-testid="validation-item-danger-0"]');
      const tag = await page.evaluate(() => document.querySelector('[data-testid="validation-item-danger-0"]').tagName);
      await page.click('[data-testid="validation-item-danger-0"]');
      await page.waitForTimeout(800);
      const res = await page.evaluate(() => {
        const active = document.activeElement;
        return {
          hash: location.hash,
          activeTag: active ? active.tagName : "",
          activeTestId: active ? active.getAttribute("data-testid") : "",
          inRow: Boolean(active && active.closest && active.closest('[data-testid^="slave-mapping-row-"]')),
          drawerOpen: (() => { const d = document.querySelector('[data-testid="draft-drawer"]'); return d && d.dataset.open; })(),
        };
      });
      log("validation.item-is-button", tag === "BUTTON", tag);
      log("validation.jump-and-focus", /^#\/slave/.test(res.hash) && (res.inRow || /slave-mapping/.test(res.activeTestId || "")), JSON.stringify(res));
      await ctx.close();
    }

    // 2) scrim slideOver 焦点约束
    {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, colorScheme: "light" });
      const page = await ctx.newPage();
      await page.goto(`${base}/index.html#/slave`, { waitUntil: "load" });
      await page.waitForSelector('[data-testid="slave-mapping-row-map_voltage_a"]');
      await page.click('[data-testid="slave-mapping-row-map_voltage_a"]');
      await page.waitForTimeout(300);
      const info = await page.evaluate(() => {
        const panel = document.querySelector('.el-drawer[data-scrim="true"] .el-drawer-panel');
        return panel ? { ariaModal: panel.getAttribute("aria-modal") } : null;
      });
      let inside = [];
      for (let i = 0; i < 4; i += 1) {
        await page.keyboard.press("Tab");
        await page.waitForTimeout(60);
        inside.push(await page.evaluate(() => {
          const panel = document.querySelector('.el-drawer[data-scrim="true"] .el-drawer-panel');
          return Boolean(panel && panel.contains(document.activeElement));
        }));
      }
      log("slideover.scrim-modal", Boolean(info && info.ariaModal === "true"), JSON.stringify(info));
      log("slideover.focus-contained", inside.every(Boolean), JSON.stringify(inside));
      await ctx.close();
    }

    // 3) 移动导航抽屉焦点约束
    {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, colorScheme: "light" });
      const page = await ctx.newPage();
      await page.goto(`${base}/index.html#/overview`, { waitUntil: "load" });
      await page.waitForSelector('[data-testid="nav-toggle"]');
      await page.click('[data-testid="nav-toggle"]');
      await page.waitForTimeout(200);
      const inside = [];
      for (let i = 0; i < 12; i += 1) {
        await page.keyboard.press("Tab");
        inside.push(await page.evaluate(() => {
          const nav = document.querySelector('[data-testid="nav"]');
          return Boolean(nav && nav.contains(document.activeElement));
        }));
      }
      log("nav.focus-contained", inside.every(Boolean), JSON.stringify(inside));
      await ctx.close();
    }

    // 4) 设置强调色 360 / 320+200%
    for (const cfg of [
      { w: 360, font: null, label: "360" },
      { w: 320, font: "32px", label: "320-font200" },
    ]) {
      const ctx = await browser.newContext({ viewport: { width: cfg.w, height: 780 }, colorScheme: "light" });
      const page = await ctx.newPage();
      await page.goto(`${base}/index.html#/settings`, { waitUntil: "load" });
      if (cfg.font) await page.addStyleTag({ content: `html{font-size:${cfg.font} !important;}` });
      await page.waitForTimeout(400);
      const geo = await page.evaluate(() => {
        const nodes = Array.from(document.querySelectorAll('[data-testid^="accent-"]'));
        return nodes.map((n) => {
          const r = n.getBoundingClientRect();
          return { id: n.getAttribute("data-testid"), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), w: Math.round(r.width), visible: r.left >= 0 && r.right <= window.innerWidth + 1 };
        });
      });
      log(`settings.accent-visible-${cfg.label}`, geo.length === 5 && geo.every((g) => g.visible), JSON.stringify(geo));
      await ctx.close();
    }

    // 5) 设备测点表质量列在 1440 默认视图可见
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
      const page = await ctx.newPage();
      await page.goto(`${base}/index.html#/devices`, { waitUntil: "load" });
      await page.waitForSelector('[data-testid="tree-device-dev_meter_01"]');
      await page.click('[data-testid="tree-device-dev_meter_01"]');
      await page.waitForSelector('[data-testid="point-table"] tbody tr');
      const geo = await page.evaluate(() => {
        const wrap = document.querySelector('[data-testid="point-table"]');
        const wr = wrap.getBoundingClientRect();
        const ths = Array.from(wrap.querySelectorAll("thead th")).map((th) => {
          const r = th.getBoundingClientRect();
          return { label: th.textContent.trim(), left: Math.round(r.left - wr.left), right: Math.round(r.right - wr.left), hidden: getComputedStyle(th).display === "none" };
        });
        return { wrapW: Math.round(wr.width), tableW: wrap.querySelector("table").getBoundingClientRect().width, ths };
      });
      const quality = geo.ths.find((t) => t.label === "质量");
      log("devices.quality-visible", Boolean(quality) && !quality.hidden && quality.left < geo.wrapW && quality.right <= geo.wrapW + 1, JSON.stringify(geo));
      await ctx.close();
    }

    // 6) Tabs aria-controls / tabpanel
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
      const page = await ctx.newPage();
      const routes = ["devices", "templates", "diagnostics", "rules", "data"];
      const results = {};
      for (const route of routes) {
        await page.goto(`${base}/index.html#/${route}`, { waitUntil: "load" });
        await page.waitForTimeout(400);
        if (route === "devices") {
          await page.waitForSelector('[data-testid="tree-device-dev_meter_01"]', { timeout: 8000 });
          await page.click('[data-testid="tree-device-dev_meter_01"]');
          await page.waitForTimeout(300);
        }
        results[route] = await page.evaluate(() => {
          const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
          return {
            tabs: tabs.length,
            missingControls: tabs.filter((t) => !t.getAttribute("aria-controls")).length,
            panels: document.querySelectorAll('[role="tabpanel"]').length,
            labelled: Array.from(document.querySelectorAll('[role="tabpanel"]')).filter((p) => p.getAttribute("aria-labelledby")).length,
          };
        });
      }
      log("tabs.aria-controls", Object.values(results).every((r) => r.tabs === 0 || r.missingControls === 0), JSON.stringify(results));
      log("tabs.tabpanel-present", Object.values(results).every((r) => r.panels > 0), JSON.stringify(results));
      log("tabs.tabpanel-labelled", Object.values(results).every((r) => r.panels === 0 || r.labelled === r.panels), JSON.stringify(results));
      await ctx.close();
    }

    // 7) 导入原型污染
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
      const page = await ctx.newPage();
      await page.goto(`${base}/index.html#/overview`, { waitUntil: "load" });
      const polluted = await page.evaluate(async () => {
        const m = await import("/services/mock-adapter.js");
        const a = m.createMockAdapter({});
        await a.config.importBundle('{"__proto__":{"polluted":"yes"},"channels":[]}');
        return Object.getPrototypeOf(a.state.config.draft).polluted;
      });
      log("import.no-prototype-pollution", polluted === undefined, String(polluted));
      await ctx.close();
    }

    // 8) 字体等宽
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
      const page = await ctx.newPage();
      await page.goto(`${base}/index.html#/devices`, { waitUntil: "load" });
      await page.waitForSelector('[data-testid="tree-device-dev_meter_01"]');
      await page.click('[data-testid="tree-device-dev_meter_01"]');
      await page.waitForSelector('[data-testid="point-table"] tbody tr');
      const r = await page.evaluate(() => {
        const pick = (sel) => { const n = document.querySelector(sel); if (!n) return null; const cs = getComputedStyle(n); return { ff: cs.fontFamily, fv: cs.fontVariantNumeric }; };
        return { val: pick('.el-devices-point-value .el-mono'), lg: pick('.el-devices-lastgood .el-mono'), time: pick('.el-devices-lastgood-time') };
      });
      const ok = Object.values(r).every((x) => x && /Mono/.test(x.ff) && x.fv === "tabular-nums");
      log("fonts.value-mono", ok, JSON.stringify(r));
      await ctx.close();
    }

    // 9) 配额网格 960
    {
      const ctx = await browser.newContext({ viewport: { width: 960, height: 720 }, colorScheme: "light" });
      const page = await ctx.newPage();
      await page.goto(`${base}/index.html#/data`, { waitUntil: "load" });
      await page.waitForTimeout(500);
      const rows = await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll(".el-data-quota-item"));
        const tops = new Set(items.map((n) => Math.round(n.getBoundingClientRect().top)));
        return { count: items.length, tops: tops.size };
      });
      log("quota.single-row-960", rows.count === 6 && rows.tops === 1, JSON.stringify(rows));
      await ctx.close();
    }

    // 10) 概览通道 ID title
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
      const page = await ctx.newPage();
      await page.goto(`${base}/index.html#/overview`, { waitUntil: "load" });
      await page.waitForTimeout(500);
      const titles = await page.evaluate(() => Array.from(document.querySelectorAll(".el-overview-channel-id")).map((n) => ({ text: n.textContent.trim(), title: n.getAttribute("title") })));
      log("overview.channel-id-title", titles.length > 0 && titles.every((t) => t.title), JSON.stringify(titles));
      await ctx.close();
    }

    // 11) 版本历史“与当前版本 Diff” + 发布弹窗在途提示
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
      const page = await ctx.newPage();
      await page.goto(`${base}/index.html#/overview`, { waitUntil: "load" });
      await page.click('[data-testid="draft-pill"]');
      await page.waitForFunction(() => document.querySelector('[data-testid="draft-drawer"]').dataset.open === "true");
      await page.click('[data-testid="drawer-tab-history"]');
      await page.waitForSelector('[data-testid="revision-row"]');
      const diffBtns = await page.locator('[data-testid="revision-diff-current"]').count();
      await page.locator('[data-testid="revision-diff-current"]').first().click();
      await page.waitForSelector('[data-testid="revision-diff-modal"]');
      const diffText = (await page.locator('[data-testid="revision-diff-modal"]').innerText()).replace(/\s+/g, " ");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      await page.click('[data-testid="drawer-close"]');
      await page.waitForFunction(() => document.querySelector('[data-testid="draft-drawer"]').dataset.open === "false", null, { timeout: 8000 });
      await page.click('[data-testid="topbar-publish"]');
      await page.waitForSelector('[data-testid="publish-modal"]');
      const pubText = (await page.locator('[data-testid="publish-modal"]').innerText()).replace(/\s+/g, " ");
      log("history.revision-diff-action", diffBtns >= 1 && /Diff/.test(diffText), `count=${diffBtns}`);
      log("publish.in-flight-hint", /在途/.test(pubText) && /3\s*s|3s|3 秒/.test(pubText), pubText.slice(0, 160));
      await ctx.close();
    }
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
})().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
