#!/usr/bin/env node
/**
 * tests/static-check.cjs — 第一阶段静态自测。
 *
 * 检查项：
 *  1. web/ 下所有 .js 都能以 ES Module 语法通过 node --check；
 *  2. web/index.html 引用的相对 CSS / JS / 字体 / 图标存在；
 *  3. 仓库内（web/** 与 manifest.json）没有外部 http(s) 资源引用
 *     （SVG xmlns、注释/文档、manifest 元数据与本机地址除外）；
 *  4. web/**.js 不含 innerHTML / insertAdjacentHTML / document.write；
 *  5. manifest.json 可 JSON.parse；
 *  6. 本地字体文件、字体许可证、fonts.css 内 url(...) 引用均存在。
 *
 * 仅使用 Node 内置模块，零外部依赖。退出码 0 表示全部通过。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const WEB = path.join(ROOT, "web");

const failures = [];
const checks = [];

function record(name, ok, detail) {
  checks.push({ name, ok, detail });
  if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
}

function walk(dir, predicate, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, predicate, out);
    else if (entry.isFile() && predicate(full)) out.push(full);
  }
  return out;
}

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

/* -------------------------------------------------------------------------- */
/* 1. JS 语法（ES Module）                                                     */
/* -------------------------------------------------------------------------- */

const jsFiles = walk(WEB, (file) => file.endsWith(".js"));
for (const file of jsFiles) {
  const source = fs.readFileSync(file, "utf8");
  const result = spawnSync(
    process.execPath,
    ["--check", "--input-type=module"],
    { input: source, encoding: "utf8" },
  );
  if (result.status !== 0) {
    const message = (result.stderr || result.stdout || "").trim().split("\n").slice(0, 4).join(" | ");
    record(`JS 语法 ${rel(file)}`, false, message);
  }
}
record(`web/**/*.js 可被 node --check 解析（${jsFiles.length} 个文件）`, true);

/* -------------------------------------------------------------------------- */
/* 2. index.html 相对引用存在                                                  */
/* -------------------------------------------------------------------------- */

function stripHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, "");
}

const indexHtml = fs.readFileSync(path.join(WEB, "index.html"), "utf8");
const indexRefs = [];
const refPattern = /\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;
let refMatch;
while ((refMatch = refPattern.exec(stripHtmlComments(indexHtml))) !== null) {
  const value = refMatch[1].trim();
  if (!value || value.startsWith("#") || value.startsWith("data:")) continue;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) continue; // http:, mailto: 等
  indexRefs.push(value);
}

let indexRefsOk = true;
for (const ref of indexRefs) {
  if (ref.startsWith("//")) {
    indexRefsOk = false;
    record(`index.html 相对引用 ${ref}`, false, "协议相对外链不允许");
    continue;
  }
  const clean = ref.split("?")[0].split("#")[0];
  const target = path.resolve(WEB, clean.replace(/^\//, ""));
  if (!target.startsWith(WEB + path.sep) && target !== WEB) {
    indexRefsOk = false;
    record(`index.html 相对引用 ${ref}`, false, "越出 web/ 目录");
    continue;
  }
  if (!fs.existsSync(target)) {
    indexRefsOk = false;
    record(`index.html 相对引用 ${ref}`, false, "文件不存在");
  }
}
record(`index.html 相对引用全部存在（${indexRefs.length} 个）`, indexRefsOk);

/* -------------------------------------------------------------------------- */
/* 3. 外部 http(s) 资源引用                                                    */
/* -------------------------------------------------------------------------- */

function stripScriptCssComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n\r]*/g, "$1");
}

const EXTERNAL_URL = /\bhttps?:\/\/[^\s"'`<>()]+/gi;
const ALLOWED_URL_PREFIXES = [
  "http://www.w3.org/", // SVG / XHTML 命名空间
  "https://www.w3.org/",
];

const textFiles = walk(
  WEB,
  (file) => /\.(?:js|css|html|svg|json|txt)$/i.test(file) && !file.includes(`${path.sep}licenses${path.sep}`),
).filter((file) => !/\.woff2$/i.test(file));

let externalOk = true;
for (const file of textFiles) {
  let text = fs.readFileSync(file, "utf8");
  if (/\.(?:js|css)$/i.test(file)) text = stripScriptCssComments(text);
  if (/\.(?:html|svg)$/i.test(file)) text = stripHtmlComments(text);
  EXTERNAL_URL.lastIndex = 0;
  let urlMatch;
  while ((urlMatch = EXTERNAL_URL.exec(text)) !== null) {
    const url = urlMatch[0];
    if (ALLOWED_URL_PREFIXES.some((prefix) => url.startsWith(prefix))) continue;
    externalOk = false;
    record(`外部引用 ${rel(file)}`, false, url);
  }
}
record("web/** 无外部 http(s) 资源引用", externalOk);

function checkManifestUrls() {
  const manifestPath = path.join(ROOT, "manifest.json");
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    record("manifest.json 可解析", false, error.message);
    return;
  }
  record("manifest.json 可 JSON.parse", true);

  // 元数据字段允许携带作者/仓库主页；资源字段不允许外部网址。
  const metadataKeys = new Set(["url", "repository", "homepage"]);
  const localHosts = new Set(["127.0.0.1", "localhost", "0.0.0.0", "[::1]"]);

  function walkManifest(value, trail) {
    if (typeof value === "string") {
      EXTERNAL_URL.lastIndex = 0;
      let match;
      while ((match = EXTERNAL_URL.exec(value)) !== null) {
        let host = "";
        try {
          host = new URL(match[0]).hostname;
        } catch (error) {
          host = "";
        }
        const key = trail[trail.length - 1];
        if (localHosts.has(host)) continue;
        if (metadataKeys.has(key) && trail.length <= 2) continue;
        externalOk = false;
        record(`manifest 外部引用 ${trail.join(".") || "(root)"}`, false, match[0]);
      }
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, entry] of Object.entries(value)) walkManifest(entry, trail.concat(key));
  }
  walkManifest(manifest, []);
  record("manifest.json 无外部资源引用", externalOk);
}

checkManifestUrls();

/* -------------------------------------------------------------------------- */
/* 4. 禁用 DOM API                                                             */
/* -------------------------------------------------------------------------- */

const FORBIDDEN = [
  { name: "innerHTML", re: /\binnerHTML\b/ },
  { name: "outerHTML", re: /\bouterHTML\b/ },
  { name: "insertAdjacentHTML", re: /\binsertAdjacentHTML\b/ },
  { name: "document.write", re: /\bdocument\s*\.\s*write\s*\(/ },
];

for (const file of jsFiles) {
  const source = fs.readFileSync(file, "utf8");
  for (const item of FORBIDDEN) {
    if (item.re.test(source)) record(`禁用 API ${item.name}`, false, rel(file));
  }
}
record("web/**/*.js 不含危险 HTML 注入 API", failures.every((entry) => !entry.startsWith("禁用 API")));

/* -------------------------------------------------------------------------- */
/* 5. 字体、许可证与 fonts.css 引用                                            */
/* -------------------------------------------------------------------------- */

const fontsCssPath = path.join(WEB, "fonts", "fonts.css");
let fontsOk = true;
if (!fs.existsSync(fontsCssPath)) {
  fontsOk = false;
  record("web/fonts/fonts.css", false, "文件不存在");
} else {
  const fontsCss = fs.readFileSync(fontsCssPath, "utf8");
  const urlPattern = /url\(\s*["']?([^"')]+)["']?\s*\)/gi;
  let urlMatch;
  let count = 0;
  while ((urlMatch = urlPattern.exec(fontsCss)) !== null) {
    const ref = urlMatch[1].trim();
    if (!ref || ref.startsWith("data:")) continue;
    count += 1;
    const target = path.resolve(path.dirname(fontsCssPath), ref.split("?")[0].split("#")[0]);
    if (!fs.existsSync(target)) {
      fontsOk = false;
      record(`fonts.css 引用 ${ref}`, false, "字体文件不存在");
    }
  }
  record(`fonts.css 的 url(...) 引用全部存在（${count} 个）`, fontsOk);
}

const licensesDir = path.join(WEB, "fonts", "licenses");
const licenseFiles = fs.existsSync(licensesDir)
  ? fs.readdirSync(licensesDir).filter((name) => /^LICENSE-.+\.txt$/i.test(name))
  : [];
const licenseText = licenseFiles.map((name) => fs.readFileSync(path.join(licensesDir, name), "utf8")).join("\n");
const normalizeLicense = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const licenseFamilies = [
  { label: "Figtree", token: "figtree" },
  { label: "JetBrains Mono", token: "jetbrains mono" },
  { label: "Noto Sans SC", token: "noto sans sc" },
];
const normalizedLicenseNames = licenseFiles.map(normalizeLicense);
const normalizedLicenseText = normalizeLicense(licenseText);
for (const family of licenseFamilies) {
  const found = normalizedLicenseNames.some((name) => name.includes(family.token))
    || normalizedLicenseText.includes(family.token);
  record(`字体许可证 ${family.label}`, found, "缺少对应许可证");
}

/* -------------------------------------------------------------------------- */
/* 汇总                                                                       */
/* -------------------------------------------------------------------------- */

const failed = checks.filter((item) => !item.ok);
for (const item of checks) {
  if (!item.ok) console.log(`FAIL  ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
}
if (failed.length > 0) {
  console.error(`\nstatic-check 失败：${failed.length} 项`);
  process.exit(1);
}
console.log(`static-check 通过：${checks.length} 项检查全部成功。`);
