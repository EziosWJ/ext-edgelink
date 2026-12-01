#!/usr/bin/env node
/**
 * tests/polish-shell-shots.cjs — P1 壳层与响应式视觉自检截图。
 *
 * 覆盖：
 * - 960×720 顶栏：overview / devices / templates / rules（高度必须为 42px 单行）
 * - 390×844 overview 顶栏（<600 场景收进「更多」菜单）
 * - 1440 明/暗：forwarding 左栏卡片、slave 映射表、rules 动作图标、
 *   devices 检查器时序预算、templates 概览表单间距
 * - core_offline：templates 页头「已冻结」状态标签（保留 template-offline-notice）
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { resolvePlaywright, createServer, launchChromium } = require("./pw.cjs");

const ROOT = path.resolve(__dirname, "..");
const SHOTS = path.join(ROOT, "tests", "screenshots");
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];

function shotName(name) {
  return path.join(SHOTS, name);
}

async function goto(page, route) {
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#/${route}`);
  await page.waitForSelector('[data-testid="view-title"]', { timeout: 10000 });
  await page.waitForTimeout(450);
}

async function metrics(page, label) {
  const info = await page.evaluate(() => {
    const topbar = document.querySelector("header.el-topbar");
    const rect = topbar ? topbar.getBoundingClientRect() : null;
    const scenario = document.querySelector('[data-testid="scenario-select"]');
    const more = document.querySelector('[data-testid="topbar-more"]');
    return {
      topbarHeight: rect ? Math.round(rect.height * 100) / 100 : null,
      scenarioVisible: scenario ? getComputedStyle(scenario).display !== "none" : false,
      moreVisible: more ? getComputedStyle(more).display !== "none" : false,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  results.push({ label, ...info });
  return info;
}

async function capture(page, name) {
  await page.screenshot({ path: shotName(name) });
  results.push({ screenshot: `tests/screenshots/${name}` });
  return name;
}

async function runViewport(browser, base, { width, height, theme = "light", routes, prefix, openMore = false }) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: theme === "dark" ? "dark" : "light",
  });
  await context.addInitScript((value) => {
    try {
      window.localStorage.setItem("godesk-theme", value);
    } catch {
      /* storage unavailable */
    }
  }, theme);
  const page = await context.newPage();
  try {
    for (const route of routes) {
      await page.goto(`${base}/index.html#/${route}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('[data-testid="view-title"]', { timeout: 10000 });
      await page.waitForTimeout(500);
      await metrics(page, `${prefix}-${route}`);
      await capture(page, `${prefix}-${route}.png`);
      if (openMore && route === "overview") {
        await page.click('[data-testid="topbar-more"]');
        await page.waitForTimeout(250);
        await capture(page, `${prefix}-overview-more.png`);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(150);
      }
    }
  } finally {
    await context.close();
  }
}

async function runDesktopDetails(browser, base, theme) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: theme === "dark" ? "dark" : "light",
  });
  await context.addInitScript((value) => {
    try {
      window.localStorage.setItem("godesk-theme", value);
    } catch {
      /* storage unavailable */
    }
  }, theme);
  const page = await context.newPage();
  const suffix = theme === "dark" ? "-dark" : "";
  try {
    // devices：选通道 → 右侧检查器「时序预算」紧凑表单
    await page.goto(`${base}/index.html#/devices`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="device-tree"]', { timeout: 10000 });
    await page.waitForTimeout(600);
    const channel = page.locator('[data-testid="tree-channel-ch_rs485_1"]');
    if (await channel.count()) await channel.click();
    await page.waitForTimeout(600);
    const inspectorInfo = await page.evaluate(() => {
      const pane = document.querySelector('[data-testid="point-inspector"]');
      const field = pane ? pane.querySelector(".el-field--compact") : null;
      return {
        paneWidth: pane ? Math.round(pane.getBoundingClientRect().width) : null,
        compactFields: pane ? pane.querySelectorAll(".el-field--compact").length : 0,
        gridTemplate: field ? getComputedStyle(field).gridTemplateColumns : null,
        hintsVisible: pane ? pane.querySelectorAll(".el-field-hint").length : 0,
      };
    });
    results.push({ label: `devices-inspector${suffix}`, ...inspectorInfo });
    await capture(page, `polish-a3-devices-inspector${suffix}.png`);

    // templates：概览页信息表与表单间距
    await goto(page, "templates");
    const spacing = await page.evaluate(() => {
      const kv = document.querySelector('[data-testid="template-identity"]');
      const name = document.querySelector('[data-testid="template-name"]');
      const form = name ? name.closest(".el-form-grid") : null;
      const label = name ? name.closest(".el-field") : null;
      const labelNode = label ? label.querySelector(".el-field-label") : null;
      return {
        kvToForm: kv && form ? Math.round(form.getBoundingClientRect().top - kv.getBoundingClientRect().bottom) : null,
        labelToInput: labelNode && name ? Math.round(name.getBoundingClientRect().top - labelNode.getBoundingClientRect().bottom) : null,
        formGridGap: form ? getComputedStyle(form).gap : null,
      };
    });
    results.push({ label: `templates-spacing${suffix}`, ...spacing });
    await capture(page, `polish-a3-templates-overview${suffix}.png`);

    // forwarding：左侧目标卡片徽章节制
    await goto(page, "forwarding");
    await capture(page, `polish-a3-forwarding${suffix}.png`);
    const forwardInfo = await page.evaluate(() => {
      const row = document.querySelector('[data-testid^="forward-row-"]');
      if (!row) return null;
      const meta = row.querySelector(".el-forward-row-meta");
      return {
        badges: [...row.querySelectorAll(".el-badge")].map((b) => b.getAttribute("data-tone")),
        badgeTexts: [...row.querySelectorAll(".el-badge")].map((b) => b.textContent.trim()),
        meta: meta ? meta.textContent.trim() : null,
      };
    });
    results.push({ label: `forwarding${suffix}`, ...forwardInfo });

    // slave：映射表去重
    await goto(page, "slave");
    await capture(page, `polish-a3-slave${suffix}.png`);
    const slaveInfo = await page.evaluate(() => {
      const row = document.querySelector(".el-table tbody tr[data-row-key]");
      if (!row) return null;
      const cells = [...row.querySelectorAll("td")];
      return {
        registerType: cells[1] ? cells[1].innerText.replace(/\s+/g, " ").trim() : null,
        registerTitle: cells[1] ? (cells[1].querySelector(".el-badge") || {}).title : null,
        access: cells[4] ? cells[4].innerText.replace(/\s+/g, " ").trim() : null,
        accessTitle: cells[4] ? (cells[4].querySelector(".el-badge") || {}).title : null,
      };
    });
    results.push({ label: `slave${suffix}`, ...slaveInfo });

    // rules：动作类型图标区分
    await goto(page, "rules");
    await capture(page, `polish-a3-rules${suffix}.png`);
    const iconInfo = await page.evaluate(() => {
      const seen = new Map();
      for (const cell of document.querySelectorAll(".el-rules-type-cell")) {
        const badge = cell.querySelector(".el-badge");
        const svg = badge ? badge.querySelector("svg") : null;
        if (!svg) continue;
        const key = badge.textContent.trim();
        if (!seen.has(key)) seen.set(key, svg.innerHTML.length);
      }
      return [...seen.entries()];
    });
    results.push({ label: `rules-icons${suffix}`, icons: iconInfo });
    await capture(page, `polish-a3-rules-actions${suffix}.png`);

    // core_offline templates：页头状态标签
    if (theme === "light") {
      await goto(page, "templates");
      await page.selectOption('[data-testid="scenario-select"]', "core_offline");
      await page.waitForTimeout(900);
      const offline = await page.evaluate(() => {
        const tag = document.querySelector('[data-testid="template-offline-notice"]');
        return {
          tagVisible: tag ? Boolean(tag.offsetWidth || tag.offsetHeight) : false,
          tagText: tag ? tag.textContent.trim() : null,
          retry: Boolean(document.querySelector('[data-testid="template-offline-retry"]')),
          globalBanner: Boolean(document.querySelector('[data-testid="banner-core-offline"]')),
        };
      });
      results.push({ label: "templates-core-offline", ...offline });
      await capture(page, "polish-a3-templates-offline.png");
      await page.selectOption('[data-testid="scenario-select"]', "normal");
      await page.waitForTimeout(400);
    }
  } finally {
    await context.close();
  }
}

async function main() {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true, args: ["--no-sandbox"] });
  try {
    await runViewport(browser, base, {
      width: 960,
      height: 720,
      routes: ["overview", "devices", "templates", "rules"],
      prefix: "polish-a3-960",
      openMore: true,
    });
    await runViewport(browser, base, {
      width: 390,
      height: 844,
      routes: ["overview"],
      prefix: "polish-a3-390",
      openMore: true,
    });
    await runDesktopDetails(browser, base, "light");
    await runDesktopDetails(browser, base, "dark");
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
  console.log(JSON.stringify(results, null, 1));
  const bad = results.filter((item) => item.topbarHeight !== undefined && item.topbarHeight !== 42);
  if (bad.length) {
    console.error(`顶栏高度异常: ${bad.map((item) => `${item.label}=${item.topbarHeight}`).join(", ")}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
