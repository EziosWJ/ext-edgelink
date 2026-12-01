#!/usr/bin/env node
/**
 * tests/polish-shots-a1.cjs — P1 表格精修截图与几何验收。
 *
 * 覆盖：
 * - 1440×900 明/暗：devices（通道 + 测点）、rules、data、diagnostics；
 * - 960×720：devices、rules（页面级横向溢出）；
 * - 表格容器无横向滚动、列优先级生效、双行单元格对齐、诊断降噪。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { resolvePlaywright, createServer, attachDiagnostics, launchChromium } = require("./pw.cjs");

const ROOT = path.resolve(__dirname, "..");
const SHOTS = path.join(ROOT, "tests", "screenshots");
fs.mkdirSync(SHOTS, { recursive: true });

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail: detail === undefined ? "" : String(detail) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : ` — ${detail}`}`);
}

async function openRoute(page, base, hash, title) {
  await page.evaluate((next) => {
    window.location.hash = next;
  }, hash);
  await page.waitForFunction(
    (expected) => {
      const node = document.querySelector('[data-testid="view-title"]');
      return node && node.textContent.trim() === expected;
    },
    title,
    { timeout: 10000 },
  );
  await page.waitForTimeout(600);
}

async function tableMetrics(page, testId) {
  return page.evaluate((id) => {
    const wrap = document.querySelector(`[data-testid="${id}"]`);
    if (!wrap) return null;
    const table = wrap.querySelector("table");
    const headers = [...wrap.querySelectorAll("thead th")]
      .filter((th) => getComputedStyle(th).display !== "none")
      .map((th) => th.textContent.trim());
    const rows = [...wrap.querySelectorAll("tbody tr[data-row-key]")];
    const cellsOverflow = [];
    for (const tr of rows.slice(0, 5)) {
      for (const td of tr.children) {
        if (getComputedStyle(td).display === "none") continue;
        if (td.scrollWidth - td.clientWidth > 1) {
          cellsOverflow.push({ row: tr.getAttribute("data-row-key"), text: td.textContent.trim().slice(0, 40) });
        }
      }
    }
    return {
      wrapWidth: wrap.clientWidth,
      tableWidth: table ? table.getBoundingClientRect().width : 0,
      scrollWidth: wrap.scrollWidth,
      clientWidth: wrap.clientWidth,
      headers,
      cellsOverflow,
      hiddenHeaders: [...wrap.querySelectorAll("thead th")]
        .filter((th) => getComputedStyle(th).display === "none")
        .map((th) => th.textContent.trim()),
    };
  }, testId);
}

async function runTheme(browser, base, theme, results) {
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
  attachDiagnostics(page, base);
  const suffix = theme === "dark" ? "-dark" : "";

  await page.goto(`${base}/#/devices`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="channel-device-table"]');
  await page.waitForTimeout(600);
  const devices = await tableMetrics(page, "channel-device-table");
  const lastSuccess = await page.evaluate(() => {
    const wrap = document.querySelector('[data-testid="channel-device-table"]');
    const headers = [...wrap.querySelectorAll("thead th")];
    const index = headers.findIndex((th) => th.textContent.trim() === "最后成功");
    const rows = [...wrap.querySelectorAll("tbody tr[data-row-key]")];
    return rows.map((tr) => (index >= 0 && tr.children[index] ? tr.children[index].textContent.trim() : ""));
  });
  check(`devices-${theme} 设备表无容器横向滚动`, devices && devices.scrollWidth <= devices.clientWidth + 1, JSON.stringify(devices && { scrollWidth: devices.scrollWidth, clientWidth: devices.clientWidth }));
  check(`devices-${theme} 最后成功时间完整`, lastSuccess.every((text) => /^\d{2}:\d{2}:\d{2}$/.test(text)), JSON.stringify(lastSuccess));
  check(`devices-${theme} 无截断单元格`, devices && devices.cellsOverflow.length === 0, JSON.stringify(devices && devices.cellsOverflow));
  await page.screenshot({ path: path.join(SHOTS, `polish-devices${suffix}.png`) });

  await openRoute(page, base, "#/devices?device=dev_meter_01&tab=points", "设备管理");
  await page.waitForSelector('[data-testid="point-table"]');
  await page.waitForTimeout(700);
  const points = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="point-table"] tbody tr[data-row-key]')].slice(0, 3);
    return rows.map((tr) => {
      const cell = tr.querySelector(".el-devices-lastgood");
      const value = cell && cell.querySelector(".el-lastgood-value");
      const time = cell && cell.querySelector(".el-lastgood-time");
      return cell && {
        rows: cell.children.length,
        sameLeft: Math.abs(value.getBoundingClientRect().left - time.getBoundingClientRect().left) < 1,
        timeAboveValue: time.getBoundingClientRect().top >= value.getBoundingClientRect().top,
        timeAlign: getComputedStyle(time).textAlign,
        timeFontSize: getComputedStyle(time).fontSize,
        tdHeight: cell.closest("td").getBoundingClientRect().height,
        rowHeight: tr.getBoundingClientRect().height,
      };
    });
  });
  check(
    `devices-points-${theme} 最后有效值为两行同左对齐`,
    points.every((item) => item && item.rows === 2 && item.sameLeft && item.timeAboveValue && item.timeAlign === "start" && item.timeFontSize === "12px"),
    JSON.stringify(points),
  );
  const pointTable = await tableMetrics(page, "point-table");
  check(`devices-points-${theme} 测点表无截断单元格`, pointTable && pointTable.cellsOverflow.length === 0, JSON.stringify(pointTable && pointTable.cellsOverflow));
  await page.screenshot({ path: path.join(SHOTS, `polish-devices-points${suffix}.png`) });

  await openRoute(page, base, "#/rules", "规则编排");
  const rules = await tableMetrics(page, "rule-table");
  const required = ["规则", "动作类型", "条件摘要", "启用"];
  check(`rules-${theme} 四列可见`, rules && required.every((label) => rules.headers.includes(label)), JSON.stringify(rules && rules.headers));
  check(`rules-${theme} 条件摘要省略号 + title`, await page.evaluate(() => {
    const span = document.querySelector('[data-testid="rule-table"] tbody .el-rules-when');
    if (!span) return false;
    return (
      getComputedStyle(span).textOverflow === "ellipsis" &&
      Boolean(span.title) &&
      span.scrollWidth > span.clientWidth
    );
  }));
  await page.screenshot({ path: path.join(SHOTS, `polish-rules${suffix}.png`) });

  await openRoute(page, base, "#/data", "数据管理");
  const snapshot = await tableMetrics(page, "snapshot-table");
  const dataLastGood = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--godesk-muted)";
    document.body.append(probe);
    const mutedColor = getComputedStyle(probe).color;
    probe.remove();
    const cells = [...document.querySelectorAll('[data-testid="snapshot-table"] tbody .el-data-lastgood')].slice(0, 3);
    return cells.map((cell) => {
      const value = cell.querySelector(".el-data-lastgood-value");
      const time = cell.querySelector(".el-data-lastgood-time");
      const color = getComputedStyle(cell).color;
      return {
        sameLeft: Math.abs(value.getBoundingClientRect().left - time.getBoundingClientRect().left) < 1,
        align: getComputedStyle(time).textAlign,
        quiet: cell.classList.contains("el-data-lastgood--quiet"),
        color,
        muted: color === mutedColor,
      };
    });
  });
  check(
    `data-${theme} lastGood 两行左对齐且静默弱化`,
    dataLastGood.every((item) => item.sameLeft && item.align === "start" && item.quiet && item.muted),
    JSON.stringify(dataLastGood),
  );
  check(`data-${theme} 无截断单元格`, snapshot && snapshot.cellsOverflow.length === 0, JSON.stringify(snapshot && snapshot.cellsOverflow));
  await page.screenshot({ path: path.join(SHOTS, `polish-data${suffix}.png`) });

  await openRoute(page, base, "#/diagnostics", "通信诊断");
  await page.waitForSelector('[data-testid="frame-table"]');
  await page.waitForTimeout(500);
  const diag = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="frame-table"] tbody tr[data-row-key]')];
    const okRows = rows.filter((tr) => tr.getAttribute("data-result") === "ok");
    const abnormal = rows.filter((tr) => tr.getAttribute("data-result") !== "ok");
    const labels = [...document.querySelectorAll('[data-testid="diag-filters"] select')].map((select) =>
      select.selectedOptions[0] ? select.selectedOptions[0].textContent.trim() : "",
    );
    return {
      okCount: okRows.length,
      okBadges: okRows.reduce((sum, tr) => sum + tr.querySelectorAll(".el-badge").length, 0),
      okDots: okRows.reduce((sum, tr) => sum + tr.querySelectorAll(".el-diag-ok-mark .el-dot").length, 0),
      abnormalBadges: abnormal.reduce((sum, tr) => sum + tr.querySelectorAll(".el-badge").length, 0),
      abnormalTones: abnormal.map((tr) => tr.getAttribute("data-tone")),
      labels,
      txColor: (() => {
        const tr = rows.find((row) => row.querySelector('.el-diag-direction[data-direction="tx"]'));
        return tr ? getComputedStyle(tr.querySelector('.el-diag-direction[data-direction="tx"]')).color : null;
      })(),
      rxColor: (() => {
        const tr = rows.find((row) => row.querySelector('.el-diag-direction[data-direction="rx"]'));
        return tr ? getComputedStyle(tr.querySelector('.el-diag-direction[data-direction="rx"]')).color : null;
      })(),
      hexDisplay: (() => {
        const td = document.querySelector('[data-testid="frame-table"] .el-diag-hex-cell');
        return td ? getComputedStyle(td).display : null;
      })(),
    };
  });
  check(`diagnostics-${theme} ok 行无彩色徽章仅有 muted 圆点`, diag.okCount > 0 && diag.okBadges === 0 && diag.okDots === diag.okCount, JSON.stringify({ okCount: diag.okCount, okBadges: diag.okBadges, okDots: diag.okDots }));
  check(`diagnostics-${theme} 异常行保留徽章`, diag.abnormalBadges >= diag.abnormalTones.length, JSON.stringify({ abnormalBadges: diag.abnormalBadges, tones: diag.abnormalTones }));
  check(
    `diagnostics-${theme} 5 个筛选器无需悬停可分辨`,
    JSON.stringify(diag.labels) === JSON.stringify(["全部通道", "全部设备", "全部方向", "全部结果", "全部功能码"]),
    JSON.stringify(diag.labels),
  );
  check(`diagnostics-${theme} TX/RX 弱语义色不同`, Boolean(diag.txColor) && diag.txColor !== diag.rxColor, `${diag.txColor} vs ${diag.rxColor}`);
  check(`diagnostics-${theme} Hex 单元格 table-cell 基线`, diag.hexDisplay === "table-cell", diag.hexDisplay);
  await page.screenshot({ path: path.join(SHOTS, `polish-diagnostics${suffix}.png`) });

  await context.close();
}

async function runNarrow(browser, base) {
  const context = await browser.newContext({ viewport: { width: 960, height: 720 } });
  const page = await context.newPage();
  attachDiagnostics(page, base);
  for (const [hash, title, testId, file] of [
    ["#/devices", "设备管理", "channel-device-table", "polish-960-devices.png"],
    ["#/rules", "规则编排", "rule-table", "polish-960-rules.png"],
  ]) {
    await page.goto(`${base}/${hash}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(`[data-testid="${testId}"]`);
    await page.waitForTimeout(700);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    check(`960 ${hash} 无页面级横向溢出`, overflow <= 1, `${overflow}px`);
    await page.screenshot({ path: path.join(SHOTS, file) });
  }
  await context.close();
}

async function main() {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true, args: ["--no-sandbox"] });
  try {
    await runTheme(browser, base, "light");
    await runTheme(browser, base, "dark");
    await runNarrow(browser, base);
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
  const failed = checks.filter((item) => !item.ok);
  console.log(`\npolish-tables: ${checks.length - failed.length}/${checks.length} passed, ${failed.length} failed`);
  if (failed.length > 0) process.exitCode = 1;
}

main();
