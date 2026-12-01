#!/usr/bin/env node
/**
 * tests/verify-templates.cjs — 设备模板视图单路由冒烟（Playwright）。
 * 复用 tests/pw.cjs 的 Playwright 解析与零依赖静态服务器。
 */
"use strict";

const path = require("path");
const fs = require("fs");
const { resolvePlaywright, createServer, attachDiagnostics, launchChromium } = require("./pw.cjs");

const SHOTS = path.join(__dirname, "screenshots");

function fail(message) {
  throw new Error(message);
}

async function main() {
  const playwright = resolvePlaywright();
  const { server, base } = await createServer();
  const browser = await launchChromium(playwright, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const diag = attachDiagnostics(page, base);
  fs.mkdirSync(SHOTS, { recursive: true });

  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok, detail: detail || "" });
    if (!ok) fail(`${name}${detail ? "：" + detail : ""}`);
  };

  try {
    await page.goto(`${base}/index.html#/templates`, { waitUntil: "load" });
    const item = page.getByTestId("template-item-tpl_power_meter");
    await item.waitFor({ state: "visible", timeout: 8000 });
    await page.getByTestId("template-tab-overview").waitFor({ state: "visible", timeout: 8000 });
    check("视图标题", (await page.getByTestId("view-title").textContent()).trim() === "设备模板");
    check("模板列表", await page.getByTestId("template-list").isVisible());
    check("模板编辑器", await page.getByTestId("template-editor").isVisible());
    check("六页签", (await page.locator('[data-testid^="template-tab-"]').count()) === 6);
    check("左侧列表项", (await page.locator('[data-testid="template-item-tpl_power_meter"]').count()) === 1);
    await page.screenshot({ path: path.join(SHOTS, "templates-smoke.png"), fullPage: false });

    // 概览：静态校验
    await page.getByTestId("template-validate").click();
    await page.waitForFunction(
      () => {
        const node = document.querySelector('[data-testid="template-validation-result"]');
        return node && /校验通过|项错误/.test(node.textContent || "");
      },
      { timeout: 5000 },
    );
    check("模板静态校验结果", /校验通过|项错误/.test(await page.getByTestId("template-validation-result").textContent()));
    check("导出按钮", await page.getByTestId("template-export").isVisible());

    // 编辑名称写入草稿
    const nameInput = page.getByTestId("template-name");
    const originalName = await nameInput.inputValue();
    await nameInput.fill(originalName + " · 冒烟");
    await page.keyboard.press("Tab");
    await page.waitForFunction(
      () => {
        const pill = document.querySelector('[data-testid="draft-pill"]');
        return pill && /草稿未发布|项变更/.test(pill.textContent || "");
      },
      { timeout: 5000 },
    );
    check("名称编辑写入草稿", /草稿未发布|项变更/.test(await page.getByTestId("draft-pill").textContent()));

    // 搜索筛选
    await page.getByTestId("template-search").fill("vfd");
    await page.waitForFunction(() => !document.querySelector('[data-testid="template-item-tpl_power_meter"]'));
    check("搜索筛选", (await page.locator('[data-testid="template-item-tpl_vfd"]').count()) === 1);
    await page.getByTestId("template-search").fill("");
    await item.waitFor({ state: "visible" });

    // 任务页签：区间条与新增模态
    await page.getByTestId("template-tab-tasks").click();
    await page.getByTestId("task-range-bar").waitFor({ state: "visible" });
    check("任务区间条", (await page.locator('[data-testid^="template-task-range-"]').count()) >= 6);
    await page.getByTestId("template-task-add").click();
    await page.getByTestId("template-task-modal").waitFor({ state: "visible" });
    check("任务编辑模态", (await page.getByTestId("template-task-modal").count()) === 1);
    await page.getByTestId("template-task-modal").getByRole("button", { name: "取消" }).click();
    await page.getByTestId("template-task-modal").waitFor({ state: "detached" });

    // 测点页签 + Hex 解码
    await page.getByTestId("template-tab-points").click();
    await page.getByTestId("point-editor-table").waitFor({ state: "visible" });
    check("测点表", (await page.locator('[data-testid^="template-point-row-"]').count()) > 20);
    check("Hex 默认输入", (await page.getByTestId("hex-tester-input").inputValue()) === "08 9D");
    await page.waitForFunction(
      () => {
        const preview = document.querySelector('[data-testid="hex-tester-preview"]');
        return preview && preview.textContent.includes("220.5");
      },
      { timeout: 5000 },
    );
    check("Hex 默认 220.5", (await page.getByTestId("hex-tester-preview").textContent()).includes("220.5"));
    for (const order of ["ABCD", "CDAB", "BADC", "DCBA"]) {
      check(`Hex 字序 ${order}`, (await page.getByTestId(`hex-order-${order}`).count()) === 1);
    }
    await page.getByTestId("hex-tester-input").fill("ZZ");
    await page.waitForFunction(() => {
      const node = document.querySelector('[data-testid="hex-tester-error"]');
      return node && !node.hidden && /非法/.test(node.textContent || "");
    });
    check("Hex 非法内联错误", /非法/.test(await page.getByTestId("hex-tester-error").textContent()));
    await page.getByTestId("hex-tester-input").fill("08 9D");
    await page.waitForFunction(() => {
      const preview = document.querySelector('[data-testid="hex-tester-preview"]');
      return preview && preview.textContent.includes("220.5");
    });
    await page.screenshot({ path: path.join(SHOTS, "templates-points-smoke.png"), fullPage: false });

    // 虚拟点：环检测 + 注入
    await page.getByTestId("template-tab-virtual").click();
    await page.getByTestId("vpoint-table").waitFor({ state: "visible" });
    check("依赖环通过", (await page.getByTestId("vpoint-cycle-status").textContent()).includes("依赖环检测通过"));
    await page.getByTestId("vpoint-cycle-demo").click();
    await page.waitForFunction(
      () => {
        const node = document.querySelector('[data-testid="vpoint-cycle-status"]');
        return node && node.textContent.includes("发现环") && node.textContent.includes("→");
      },
      { timeout: 5000 },
    );
    check("依赖环检出路径", (await page.getByTestId("vpoint-cycle-status").textContent()).includes("→"));

    // 控制模板：打开结构化编辑
    await page.getByTestId("template-tab-control").click();
    await page.getByTestId("template-control-edit-ctrl_trip_relay").click();
    await page.getByTestId("template-control-modal").waitFor({ state: "visible" });
    check("控制模板结构化编辑", (await page.getByTestId("control-editor-cleanup").count()) === 1);
    await page.getByTestId("template-control-modal").getByRole("button", { name: "取消" }).click();
    await page.getByTestId("template-control-modal").waitFor({ state: "detached" });

    // 规则与脚本：JSON 预览 + 校验
    await page.getByTestId("template-tab-script").click();
    await page.getByTestId("template-json").waitFor({ state: "visible" });
    check("模板 JSON 预览", (await page.getByTestId("template-json").textContent()).includes("tpl_power_meter"));
    await page.getByTestId("template-script-validate").click();
    await page.waitForFunction(
      () => {
        const node = document.querySelector('[data-testid="template-script-validation-result"]');
        return node && /校验通过|项错误/.test(node.textContent || "");
      },
      { timeout: 5000 },
    );
    check("脚本页校验结果", /校验通过|项错误/.test(await page.getByTestId("template-script-validation-result").textContent()));

    // 场景：empty
    await page.getByTestId("scenario-select").selectOption("empty");
    await page.getByTestId("template-list-empty").waitFor({ state: "visible", timeout: 5000 });
    check("empty 空态", (await page.getByTestId("template-empty-state").count()) === 1);
    check("empty 列表新建动作", await page.getByTestId("template-empty-new").isVisible());

    // 场景：core_offline
    await page.getByTestId("scenario-select").selectOption("core_offline");
    await page.getByTestId("template-item-tpl_power_meter").waitFor({ state: "visible", timeout: 5000 });
    await page.getByTestId("template-offline-notice").waitFor({ state: "visible", timeout: 5000 });
    check("core_offline 只读提示", await page.getByTestId("template-offline-notice").isVisible());
    check("core_offline 新建禁用", await page.getByTestId("template-new").isDisabled());
    await page.getByTestId("template-tab-overview").click();
    await page.getByTestId("template-name").waitFor({ state: "visible", timeout: 5000 });
    check("core_offline 保存控件禁用", await page.getByTestId("template-name").isDisabled());

    // 场景：storage_degraded
    await page.getByTestId("scenario-select").selectOption("storage_degraded");
    await page.getByTestId("template-storage-notice").waitFor({ state: "visible", timeout: 5000 });
    check("storage_degraded 降级提示", await page.getByTestId("template-storage-notice").isVisible());

    // 场景：comm_faults
    await page.getByTestId("scenario-select").selectOption("comm_faults");
    await page.getByTestId("template-item-tpl_power_meter").waitFor({ state: "visible", timeout: 5000 });
    check("comm_faults 可渲染", await page.getByTestId("template-editor").isVisible());

    // 恢复 normal，窄屏顺序视图
    await page.getByTestId("scenario-select").selectOption("normal");
    await page.getByTestId("template-item-tpl_power_meter").waitFor({ state: "visible", timeout: 5000 });
    await page.waitForTimeout(1000);
    await page.setViewportSize({ width: 360, height: 780 });
    await page.waitForTimeout(500);
    await page.getByTestId("template-item-tpl_power_meter").click();
    await page.getByTestId("template-back").waitFor({ state: "visible", timeout: 8000 });
    check("窄屏返回按钮", await page.getByTestId("template-back").isVisible());
    check("窄屏编辑器可见", await page.getByTestId("template-editor").isVisible());
    await page.getByTestId("template-back").click();
    await page.getByTestId("template-list").waitFor({ state: "visible" });
    check("窄屏返回列表", await page.getByTestId("template-list").isVisible());

    // 诊断
    check("控制台错误为 0", diag.consoleErrors.length === 0, diag.consoleErrors.join(" | "));
    check("pageerror 为 0", diag.pageErrors.length === 0, diag.pageErrors.join(" | "));
    check("失败请求为 0", diag.failedRequests.length === 0, diag.failedRequests.join(" | "));
    check("本地 4xx/5xx 为 0", diag.badResponses.length === 0, diag.badResponses.join(" | "));
    check("外部请求为 0", diag.externalRequests.length === 0, diag.externalRequests.join(" | "));

    console.log("verify-templates: PASS");
    for (const result of results) console.log(`  ✓ ${result.name}${result.detail ? " (" + result.detail + ")" : ""}`);
    if (diag.consoleWarnings.length) console.log("  warnings:", diag.consoleWarnings.slice(0, 10).join(" | "));
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error("verify-templates: FAIL");
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
