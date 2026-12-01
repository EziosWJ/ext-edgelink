#!/usr/bin/env node
"use strict";
const { resolvePlaywright, createServer, launchChromium } = require("./pw.cjs");

async function main() {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
    const page = await ctx.newPage();
    await page.goto(`${base}/index.html#/devices`, { waitUntil: "load", timeout: 25000 });
    await page.waitForSelector('[data-testid="device-tree"]');
    await page.click('[data-testid="tree-channel-ch_rs485_1"]');
    await page.waitForSelector('[data-testid="inspector-read-timeout"]');
    // 1) UI 本地编辑 read_timeout 500→750
    await page.fill('[data-testid="inspector-read-timeout"]', "750");
    await page.press('[data-testid="inspector-read-timeout"]', "Enter");
    await page.waitForFunction(() => /草稿未发布/.test(document.querySelector('[data-testid="draft-pill"]').textContent));
    const pill1 = (await page.locator('[data-testid="draft-pill"]').innerText()).trim();
    // 2) 模拟外部发布（409）
    await page.click('[data-testid="draft-pill"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="draft-drawer"]').dataset.open === "true");
    await page.click('[data-testid="drawer-tab-history"]');
    await page.waitForSelector('[data-testid="revision-row"]');
    await page.click('[data-testid="drawer-conflict-simulate"]');
    await page.waitForFunction(() => /草稿冲突/.test(document.querySelector('[data-testid="draft-pill"]').textContent));
    // 3) 合并并保留本地变更
    await page.click('[data-testid="drawer-tab-issues"]');
    await page.waitForSelector('[data-testid="drawer-conflict-block"]');
    await page.click('[data-testid="drawer-merge-conflict"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid="banner-conflict"]'), null, { timeout: 12000 });
    await page.waitForFunction(() => /草稿未发布/.test(document.querySelector('[data-testid="draft-pill"]').textContent));
    const pill2 = (await page.locator('[data-testid="draft-pill"]').innerText()).trim();
    // 4) Diff 中查看 system.history_retention_days 是否被“反向”计为本地变更
    await page.click('[data-testid="drawer-tab-diff"]');
    await page.waitForFunction(() => /变更摘要/.test(document.querySelector('[data-testid="draft-drawer"]').textContent));
    const diffText = (await page.locator('[data-testid="draft-drawer"]').innerText()).replace(/\s+/g, " ");
    // 5) 读取草稿与运行态字段
    const state = await page.evaluate(async () => {
      const { dataClient: c } = await import("/services/data-client.js");
      return {
        activeRev: (await c.config.listRevisions()).active_revision,
        draftDays: (await c.config.getDraft()).system.history_retention_days,
        activeDays: (await c.config.getActive()).system.history_retention_days,
        changed: (await c.config.getStatus()).changed_paths,
      };
    });
    console.log("PILL_BEFORE_CONFLICT " + pill1);
    console.log("PILL_AFTER_MERGE " + pill2);
    console.log("DIFF_HAS_HISTORY_DAYS " + /history_retention_days|历史保留天数/.test(diffText));
    console.log("DIFF_SNIPPET " + diffText.slice(diffText.indexOf("系统设置") >= 0 ? diffText.indexOf("系统设置") : 0, 900));
    console.log("STATE " + JSON.stringify(state));
    await ctx.close();
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
}
main().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
