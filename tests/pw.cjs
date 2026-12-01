#!/usr/bin/env node
/**
 * tests/pw.cjs — 共享 Playwright 解析与零依赖静态服务器。
 *
 * 本机同时存在多个 Playwright 版本，且 Playwright 必须与其期望的
 * Chromium revision 匹配。本模块优先选择"已安装浏览器 revision"匹配的
 * Playwright；环境无匹配版本时回退到 NODE_PATH / 默认解析。
 *
 * 用法：
 *   const { resolvePlaywright, createServer, attachDiagnostics } = require("./pw.cjs");
 */
"use strict";

const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const WEB_ROOT = path.join(ROOT, "web");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
};

function chromiumRevisionOf(pkgPath) {
  const coreRoots = [
    path.join(pkgPath, "playwright-core"),
    path.join(pkgPath, "node_modules", "playwright-core"),
    path.join(path.dirname(pkgPath), "playwright-core"),
  ];
  for (const coreRoot of coreRoots) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(coreRoot, "browsers.json"), "utf8"));
      const entry = (data.browsers || []).find((item) => item.name === "chromium");
      if (entry && entry.revision) return String(entry.revision);
    } catch {
      /* 尝试下一个位置 */
    }
  }
  return null;
}

function browserCacheRoot() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  return path.join(os.homedir(), ".cache", "ms-playwright");
}

function hasInstalledChromium(revision) {
  if (!revision) return false;
  const root = browserCacheRoot();
  return (
    fs.existsSync(path.join(root, `chromium-${revision}`)) ||
    fs.existsSync(path.join(root, `chromium_headless_shell-${revision}`))
  );
}

function installedChromiumRevisions() {
  const root = browserCacheRoot();
  let entries = [];
  try {
    entries = fs.readdirSync(root);
  } catch {
    return [];
  }
  const revisions = new Set();
  for (const entry of entries) {
    const match = /^chromium(?:_headless_shell)?-(\d+)$/.exec(entry);
    if (match) revisions.add(match[1]);
  }
  return [...revisions].sort();
}

function describeCandidates(candidates) {
  return candidates.map((candidate) => {
    const revision = chromiumRevisionOf(candidate);
    return `  - ${candidate}（期望 Chromium ${revision || "未知 revision"}）`;
  });
}

function resolvePlaywright() {
  const candidates = [];
  const add = (value) => {
    if (value && !candidates.includes(value)) candidates.push(value);
  };
  if (process.env.PLAYWRIGHT_PATH) add(process.env.PLAYWRIGHT_PATH);
  if (process.env.NODE_PATH) {
    for (const entry of process.env.NODE_PATH.split(path.delimiter)) {
      if (entry) add(path.join(entry, "playwright"));
    }
  }
  add("/home/wangjian/.npm/_npx/41b79885fbdb2a18/node_modules/playwright");
  try {
    const npxRoot = path.join(os.homedir(), ".npm", "_npx");
    for (const dir of fs.readdirSync(npxRoot)) {
      add(path.join(npxRoot, dir, "node_modules", "playwright"));
    }
  } catch {
    /* 没有 npx 缓存时忽略 */
  }
  for (const known of [
    "/home/wangjian/project/golang/edge-platform/web/node_modules/playwright",
    "/home/wangjian/project/golang/company/weighbridge/web/node_modules/playwright",
    "/home/wangjian/project/golang/edge-collector/react-admin/web/node_modules/playwright",
  ]) {
    add(known);
  }

  const externalExecutable = Boolean(process.env.PW_CHROMIUM_EXECUTABLE);
  let unmatched = null;
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const revision = chromiumRevisionOf(candidate);
    if (hasInstalledChromium(revision) || externalExecutable) {
      try {
        return require(candidate);
      } catch {
        /* 尝试下一个候选 */
      }
    }
    if (!unmatched) unmatched = candidate;
  }
  if (!unmatched) {
    // 默认解析仅在存在可用 Playwright 时才有意义；这里给出比 launch 失败更清晰的错误。
    try {
      const fallback = require("playwright");
      if (externalExecutable) return fallback;
    } catch {
      /* 忽略，进入统一报错 */
    }
  }

  const installed = installedChromiumRevisions();
  throw new Error(
    [
      "未找到可用的 Playwright + Chromium 组合。",
      installed.length > 0
        ? `本机已安装的 Chromium revision：${installed.join(", ")}（目录：${browserCacheRoot()}）`
        : `本机未在 ${browserCacheRoot()} 找到任何 Chromium。`,
      "已尝试的 Playwright 候选：",
      ...describeCandidates(candidates),
      "解决办法：安装与某个候选 Playwright 匹配的 Chromium（npx playwright install chromium），",
      "或显式指定浏览器可执行文件：PW_CHROMIUM_EXECUTABLE=/path/to/chrome-headless-shell node tests/<script>.cjs",
    ].join("\n"),
  );
}

/**
 * 统一启动 Chromium。
 * - 优先使用 opts.executablePath；
 * - 其次使用环境变量 PW_CHROMIUM_EXECUTABLE；
 * - 否则交由 Playwright 解析其期望的 revision。
 */
function launchChromium(playwright, opts = {}) {
  if (!playwright || !playwright.chromium) {
    throw new Error("launchChromium(playwright, opts) 需要传入 Playwright 模块（含 chromium）。");
  }
  const launchOptions = { headless: true, ...opts };
  if (!launchOptions.executablePath && process.env.PW_CHROMIUM_EXECUTABLE) {
    launchOptions.executablePath = process.env.PW_CHROMIUM_EXECUTABLE;
  }
  return playwright.chromium.launch(launchOptions);
}

function createServer() {
  const server = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }
    if (pathname === "/" || pathname === "") pathname = "/index.html";
    const target = path.resolve(WEB_ROOT, "." + pathname);
    if (target !== WEB_ROOT && !target.startsWith(WEB_ROOT + path.sep)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }
    fs.readFile(target, (error, buffer) => {
      if (error) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      const type = MIME[path.extname(target).toLowerCase()] || "application/octet-stream";
      res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(buffer);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ server, base: `http://127.0.0.1:${address.port}` });
    });
  });
}

/**
 * 收集页面控制台错误、pageerror、失败请求与 >=400 本地响应。
 * 忽略 favicon.ico 404。
 */
function attachDiagnostics(page, base) {
  const consoleErrors = [];
  const consoleWarnings = [];
  const pageErrors = [];
  const failedRequests = [];
  const badResponses = [];
  const externalRequests = [];
  const isIgnorable = (url) => /favicon\.ico(?:$|\?)/i.test(url);
  page.on("console", (message) => {
    if (message.type() === "error") {
      if (/favicon\.ico/i.test(message.text())) return;
      consoleErrors.push(message.text());
    } else if (message.type() === "warning") {
      consoleWarnings.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error && error.message ? error.message : String(error));
  });
  page.on("requestfailed", (request) => {
    const url = request.url();
    if (!url.startsWith(base) || isIgnorable(url)) return;
    const failure = request.failure();
    failedRequests.push(`${url} ${failure ? failure.errorText : "failed"}`);
  });
  page.on("response", (response) => {
    const url = response.url();
    if (url.startsWith(base) && !isIgnorable(url) && response.status() >= 400) {
      badResponses.push(`${response.status()} ${url}`);
    }
  });
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith(base) && !url.startsWith("data:") && !url.startsWith("blob:")) {
      externalRequests.push(url);
    }
  });
  return { consoleErrors, consoleWarnings, pageErrors, failedRequests, badResponses, externalRequests };
}

module.exports = {
  ROOT,
  WEB_ROOT,
  MIME,
  resolvePlaywright,
  launchChromium,
  createServer,
  attachDiagnostics,
};
