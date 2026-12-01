// EdgeLink 工作台通用组件：安全 DOM 原语、徽章、表格、模态、抽屉、SVG 图表。
//
// 安全边界：所有来自数据或用户的字符串只通过 textContent / createTextNode
// 写入 DOM；`el()` 显式忽略 `html` 属性；SVG 仅通过 createElementNS 与常量路径创建。
//
// 样式边界：全部类名使用 el- 前缀，颜色只来自 --godesk-* / --el-* 令牌或 currentColor。

import * as formatModule from "./format.js";

/* -------------------------------------------------------------------------- */
/* 安全 DOM 基础                                                              */
/* -------------------------------------------------------------------------- */

const SVG_NS = "http://www.w3.org/2000/svg";

let idSequence = 0;

export function uid(prefix = "el") {
  idSequence += 1;
  return `${prefix}-${idSequence}`;
}

const formatNamespace = formatModule && typeof formatModule === "object" ? formatModule : {};

function pickFormat(name, fallback) {
  const candidate = formatNamespace[name];
  return typeof candidate === "function" ? candidate : fallback;
}

function cls(...parts) {
  const out = [];
  for (const part of parts) {
    if (!part) continue;
    if (Array.isArray(part)) {
      const nested = cls(...part);
      if (nested) out.push(nested);
      continue;
    }
    out.push(String(part));
  }
  return out.join(" ");
}

function isNode(value) {
  return Boolean(value) && typeof value === "object" && typeof value.nodeType === "number";
}

function textOf(value) {
  if (value === null || value === undefined) return "";
  return String(value);
}

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === true || child === "") continue;
    if (Array.isArray(child)) {
      appendChildren(node, child);
      continue;
    }
    if (isNode(child)) {
      node.append(child);
      continue;
    }
    node.append(document.createTextNode(String(child)));
  }
}

function focusNode(node) {
  if (!node || typeof node.focus !== "function") return;
  try {
    node.focus({ preventScroll: true });
  } catch {
    try {
      node.focus();
    } catch {
      /* 忽略焦点异常，不阻塞交互 */
    }
  }
}

/** 数字列右对齐的判定只认可真实的 number/bigint，不猜测数字字符串。 */
function isNumericValue(value) {
  return (typeof value === "number" && Number.isFinite(value)) || typeof value === "bigint";
}

function toTestId(testId) {
  return testId === undefined || testId === null || testId === "" ? undefined : String(testId);
}

const ARIA_ATTRS = {
  ariaLabel: "aria-label",
  ariaPressed: "aria-pressed",
  ariaExpanded: "aria-expanded",
  ariaLive: "aria-live",
  ariaAtomic: "aria-atomic",
  ariaHidden: "aria-hidden",
  ariaModal: "aria-modal",
  ariaControls: "aria-controls",
  ariaHasPopup: "aria-haspopup",
  ariaSelected: "aria-selected",
  ariaBusy: "aria-busy",
  ariaInvalid: "aria-invalid",
  ariaDescribedby: "aria-describedby",
  ariaLabelledby: "aria-labelledby",
  ariaCurrent: "aria-current",
  ariaOrientation: "aria-orientation",
  ariaValueNow: "aria-valuenow",
  ariaValueMax: "aria-valuemax",
  ariaValueMin: "aria-valuemin",
  ariaValueText: "aria-valuetext",
  ariaSort: "aria-sort",
  ariaChecked: "aria-checked",
  ariaRequired: "aria-required",
  ariaDisabled: "aria-disabled",
  ariaActiveDescendant: "aria-activedescendant",
  ariaRoleDescription: "aria-roledescription",
  ariaDescription: "aria-description",
};

const BOOLEAN_PROPS = new Set([
  "checked",
  "defaultChecked",
  "disabled",
  "hidden",
  "indeterminate",
  "multiple",
  "noValidate",
  "open",
  "readOnly",
  "required",
  "selected",
  "autofocus",
  "inert",
]);

const STRINGIFIED_BOOLEANS = new Set(["spellcheck", "contenteditable", "draggable"]);

function applyStyle(node, style) {
  if (!style) return;
  if (typeof style === "string") {
    node.setAttribute("style", style);
    return;
  }
  if (typeof style !== "object") return;
  for (const [key, rawValue] of Object.entries(style)) {
    if (rawValue === undefined || rawValue === null) continue;
    const value = String(rawValue);
    if (key.startsWith("--") || key.includes("-")) node.style.setProperty(key, value);
    else node.style[key] = value;
  }
}

function isEventHandlerKey(key) {
  return key.length > 2 && key.slice(0, 2).toLowerCase() === "on";
}

/**
 * 安全元素构造器。attrs 支持 class/text/title/role/id/type/value/disabled/
 * checked/selected/min/max/step/name/href、aria*、data{}、on{}、props{}、style{}。
 * `html` 属性被静默忽略，字符串子节点一律成为文本节点。
 */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  const attrMap = attrs && typeof attrs === "object" ? attrs : {};

  for (const [key, value] of Object.entries(attrMap)) {
    if (key === "html") continue;
    if (key === "text") {
      if (value !== undefined && value !== null) node.textContent = String(value);
      continue;
    }
    if (key === "class" || key === "className") {
      if (value === undefined || value === null) continue;
      node.setAttribute("class", Array.isArray(value) ? cls(...value) : String(value));
      continue;
    }
    if (key === "style") {
      applyStyle(node, value);
      continue;
    }
    if (key === "dataset" || key === "data") {
      if (!value || typeof value !== "object") continue;
      for (const [dataKey, dataValue] of Object.entries(value)) {
        if (dataValue === undefined || dataValue === null) continue;
        node.dataset[dataKey] = String(dataValue);
      }
      continue;
    }
    if (key === "props") {
      if (value && typeof value === "object") Object.assign(node, value);
      continue;
    }
    if (key === "testId") {
      const id = toTestId(value);
      if (id) node.setAttribute("data-testid", id);
      continue;
    }
    if (typeof value === "function") {
      if (isEventHandlerKey(key)) node.addEventListener(key.slice(2).toLowerCase(), value);
      continue;
    }
    if (value === undefined) continue;
    if (ARIA_ATTRS[key]) {
      if (value === null) continue;
      node.setAttribute(ARIA_ATTRS[key], value === true ? "true" : value === false ? "false" : String(value));
      continue;
    }
    if (BOOLEAN_PROPS.has(key)) {
      node[key] = Boolean(value);
      continue;
    }
    if (key === "value") {
      if (value === null) continue;
      node.value = value;
      continue;
    }
    if (value === null) continue;
    if (typeof value === "boolean" && STRINGIFIED_BOOLEANS.has(key)) {
      node.setAttribute(key, value ? "true" : "false");
      continue;
    }
    if (value === false) continue;
    if (value === true) {
      node.setAttribute(key, "");
      continue;
    }
    node.setAttribute(key, String(value));
  }

  appendChildren(node, children);
  return node;
}

/* -------------------------------------------------------------------------- */
/* 内联 Lucide 风格图标                                                       */
/* -------------------------------------------------------------------------- */

const CUBE_OUTLINE = "M3 8l9-5 9 5v8l-9 5-9-5V8z";
const CUBE_TOP = "M3 8l9 5 9-5";
const CUBE_MID = "M12 13V21";
const SHIELD_OUTLINE = "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z";
const GEAR_PATH =
  "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z";

const ICONS = {
  dashboard: [
    ["rect", { x: "3", y: "3", width: "7", height: "9", rx: "1" }],
    ["rect", { x: "14", y: "3", width: "7", height: "5", rx: "1" }],
    ["rect", { x: "14", y: "12", width: "7", height: "9", rx: "1" }],
    ["rect", { x: "3", y: "16", width: "7", height: "5", rx: "1" }],
  ],
  cpu: [
    ["rect", { x: "4", y: "4", width: "16", height: "16", rx: "2" }],
    ["rect", { x: "9", y: "9", width: "6", height: "6", rx: "1" }],
    ["line", { x1: "12", y1: "1.5", x2: "12", y2: "4" }],
    ["line", { x1: "12", y1: "20", x2: "12", y2: "22.5" }],
    ["line", { x1: "1.5", y1: "12", x2: "4", y2: "12" }],
    ["line", { x1: "20", y1: "12", x2: "22.5", y2: "12" }],
  ],
  layers: [
    ["polygon", { points: "12 2 2 7 12 12 22 7 12 2" }],
    ["polyline", { points: "2 12 12 17 22 12" }],
    ["polyline", { points: "2 17 12 22 22 17" }],
  ],
  "git-compare": [
    ["circle", { cx: "6", cy: "6", r: "3" }],
    ["circle", { cx: "18", cy: "18", r: "3" }],
    ["path", { d: "M6 9v3a3 3 0 0 0 3 3h6" }],
    ["path", { d: "M18 15V9a3 3 0 0 0-3-3H9" }],
  ],
  database: [
    ["ellipse", { cx: "12", cy: "5", rx: "9", ry: "3" }],
    ["path", { d: "M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" }],
    ["path", { d: "M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" }],
  ],
  send: [
    ["path", { d: "M22 2 11 13" }],
    ["path", { d: "M22 2 15 22l-4-9-9-4 20-7z" }],
  ],
  server: [
    ["rect", { x: "2", y: "2", width: "20", height: "8", rx: "2" }],
    ["rect", { x: "2", y: "14", width: "20", height: "8", rx: "2" }],
    ["line", { x1: "6", y1: "6", x2: "6.01", y2: "6" }],
    ["line", { x1: "6", y1: "18", x2: "6.01", y2: "18" }],
  ],
  activity: [["path", { d: "M22 12h-4l-3 9L9 3l-3 9H2" }]],
  settings: [
    ["path", { d: GEAR_PATH }],
    ["circle", { cx: "12", cy: "12", r: "3" }],
  ],
  menu: [
    ["line", { x1: "3", y1: "6", x2: "21", y2: "6" }],
    ["line", { x1: "3", y1: "12", x2: "21", y2: "12" }],
    ["line", { x1: "3", y1: "18", x2: "21", y2: "18" }],
  ],
  x: [
    ["line", { x1: "18", y1: "6", x2: "6", y2: "18" }],
    ["line", { x1: "6", y1: "6", x2: "18", y2: "18" }],
  ],
  "chevron-down": [["polyline", { points: "6 9 12 15 18 9" }]],
  "chevron-up": [["polyline", { points: "18 15 12 9 6 15" }]],
  "chevron-left": [["polyline", { points: "15 18 9 12 15 6" }]],
  "chevron-right": [["polyline", { points: "9 18 15 12 9 6" }]],
  search: [
    ["circle", { cx: "11", cy: "11", r: "8" }],
    ["line", { x1: "21", y1: "21", x2: "16.65", y2: "16.65" }],
  ],
  plus: [
    ["line", { x1: "12", y1: "5", x2: "12", y2: "19" }],
    ["line", { x1: "5", y1: "12", x2: "19", y2: "12" }],
  ],
  minus: [["line", { x1: "5", y1: "12", x2: "19", y2: "12" }]],
  "refresh-cw": [
    ["path", { d: "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" }],
    ["path", { d: "M21 3v5h-5" }],
    ["path", { d: "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" }],
    ["path", { d: "M8 16H3v5" }],
  ],
  check: [["polyline", { points: "20 6 9 17 4 12" }]],
  "check-circle": [
    ["path", { d: "M22 11.08V12a10 10 0 1 1-5.93-9.14" }],
    ["polyline", { points: "22 4 12 14.01 9 11.01" }],
  ],
  "alert-triangle": [
    ["path", { d: "M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" }],
    ["line", { x1: "12", y1: "9", x2: "12", y2: "13" }],
    ["line", { x1: "12", y1: "17", x2: "12.01", y2: "17" }],
  ],
  "x-circle": [
    ["circle", { cx: "12", cy: "12", r: "10" }],
    ["line", { x1: "15", y1: "9", x2: "9", y2: "15" }],
    ["line", { x1: "9", y1: "9", x2: "15", y2: "15" }],
  ],
  "alert-circle": [
    ["circle", { cx: "12", cy: "12", r: "10" }],
    ["line", { x1: "12", y1: "8", x2: "12", y2: "12" }],
    ["line", { x1: "12", y1: "16", x2: "12.01", y2: "16" }],
  ],
  info: [
    ["circle", { cx: "12", cy: "12", r: "10" }],
    ["line", { x1: "12", y1: "16", x2: "12", y2: "12" }],
    ["line", { x1: "12", y1: "8", x2: "12.01", y2: "8" }],
  ],
  clock: [
    ["circle", { cx: "12", cy: "12", r: "10" }],
    ["polyline", { points: "12 6 12 12 16 14" }],
  ],
  wifi: [
    ["path", { d: "M5 12.55a11 11 0 0 1 14.08 0" }],
    ["path", { d: "M1.42 9a16 16 0 0 1 21.16 0" }],
    ["path", { d: "M8.53 16.11a6 6 0 0 1 6.95 0" }],
    ["line", { x1: "12", y1: "20", x2: "12.01", y2: "20" }],
  ],
  "hard-drive": [
    ["line", { x1: "22", y1: "12", x2: "2", y2: "12" }],
    ["path", { d: "M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" }],
    ["line", { x1: "6", y1: "16", x2: "6.01", y2: "16" }],
    ["line", { x1: "10", y1: "16", x2: "10.01", y2: "16" }],
  ],
  "arrow-up": [
    ["line", { x1: "12", y1: "19", x2: "12", y2: "5" }],
    ["polyline", { points: "5 12 12 5 19 12" }],
  ],
  "arrow-down": [
    ["line", { x1: "12", y1: "5", x2: "12", y2: "19" }],
    ["polyline", { points: "19 12 12 19 5 12" }],
  ],
  "arrow-left": [
    ["line", { x1: "19", y1: "12", x2: "5", y2: "12" }],
    ["polyline", { points: "12 19 5 12 12 5" }],
  ],
  "arrow-right": [
    ["line", { x1: "5", y1: "12", x2: "19", y2: "12" }],
    ["polyline", { points: "12 5 19 12 12 19" }],
  ],
  "arrow-up-right": [
    ["line", { x1: "7", y1: "17", x2: "17", y2: "7" }],
    ["polyline", { points: "7 7 17 7 17 17" }],
  ],
  play: [["polygon", { points: "6 3 20 12 6 21 6 3" }]],
  pause: [
    ["rect", { x: "6", y: "4", width: "4", height: "16" }],
    ["rect", { x: "14", y: "4", width: "4", height: "16" }],
  ],
  square: [["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }]],
  download: [
    ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }],
    ["polyline", { points: "7 10 12 15 17 10" }],
    ["line", { x1: "12", y1: "15", x2: "12", y2: "3" }],
  ],
  upload: [
    ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }],
    ["polyline", { points: "17 8 12 3 7 8" }],
    ["line", { x1: "12", y1: "3", x2: "12", y2: "15" }],
  ],
  history: [
    ["path", { d: "M3 3v5h5" }],
    ["path", { d: "M3.05 13A9 9 0 1 0 6 5.3L3 8" }],
    ["polyline", { points: "12 7 12 12 15.5 14" }],
  ],
  sliders: [
    ["line", { x1: "3", y1: "6", x2: "9", y2: "6" }],
    ["line", { x1: "13", y1: "6", x2: "21", y2: "6" }],
    ["line", { x1: "3", y1: "12", x2: "6", y2: "12" }],
    ["line", { x1: "10", y1: "12", x2: "21", y2: "12" }],
    ["line", { x1: "3", y1: "18", x2: "13", y2: "18" }],
    ["line", { x1: "17", y1: "18", x2: "21", y2: "18" }],
    ["rect", { x: "9", y: "4", width: "4", height: "4", rx: "1" }],
    ["rect", { x: "6", y: "10", width: "4", height: "4", rx: "1" }],
    ["rect", { x: "13", y: "16", width: "4", height: "4", rx: "1" }],
  ],
  "more-horizontal": [
    ["circle", { cx: "5", cy: "12", r: "1" }],
    ["circle", { cx: "12", cy: "12", r: "1" }],
    ["circle", { cx: "19", cy: "12", r: "1" }],
  ],
  filter: [["polygon", { points: "22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" }]],
  copy: [
    ["rect", { x: "9", y: "9", width: "13", height: "13", rx: "2" }],
    ["path", { d: "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" }],
  ],
  "external-link": [
    ["path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }],
    ["polyline", { points: "15 3 21 3 21 9" }],
    ["line", { x1: "10", y1: "14", x2: "21", y2: "3" }],
  ],
  shield: [["path", { d: SHIELD_OUTLINE }]],
  "shield-alert": [
    ["path", { d: SHIELD_OUTLINE }],
    ["line", { x1: "12", y1: "8", x2: "12", y2: "12" }],
    ["line", { x1: "12", y1: "16", x2: "12.01", y2: "16" }],
  ],
  zap: [["polygon", { points: "13 2 3 14 12 14 11 22 21 10 12 10 13 2" }]],
  terminal: [
    ["polyline", { points: "4 17 10 11 4 5" }],
    ["line", { x1: "12", y1: "19", x2: "20", y2: "19" }],
  ],
  columns: [
    ["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }],
    ["line", { x1: "9", y1: "3", x2: "9", y2: "21" }],
    ["line", { x1: "15", y1: "3", x2: "15", y2: "21" }],
  ],
  trash: [
    ["polyline", { points: "3 6 5 6 21 6" }],
    ["path", { d: "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" }],
    ["path", { d: "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" }],
    ["line", { x1: "10", y1: "11", x2: "10", y2: "17" }],
    ["line", { x1: "14", y1: "11", x2: "14", y2: "17" }],
  ],
  edit: [
    ["path", { d: "M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" }],
    ["path", { d: "M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" }],
  ],
  save: [
    ["path", { d: "M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" }],
    ["polyline", { points: "17 21 17 13 7 13 7 21" }],
    ["polyline", { points: "7 3 7 8 15 8" }],
  ],
  undo: [
    ["path", { d: "M9 14 4 9l5-5" }],
    ["path", { d: "M4 9h10.5a5.5 5.5 0 0 1 0 11H11" }],
  ],
  "rotate-cw": [
    ["path", { d: "M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" }],
    ["path", { d: "M21 3v5h-5" }],
  ],
  link: [
    ["path", { d: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" }],
    ["path", { d: "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" }],
  ],
  lock: [
    ["rect", { x: "3", y: "11", width: "18", height: "11", rx: "2" }],
    ["path", { d: "M7 11V7a5 5 0 0 1 10 0v4" }],
  ],
  eye: [
    ["path", { d: "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" }],
    ["circle", { cx: "12", cy: "12", r: "3" }],
  ],
  "eye-off": [
    ["path", { d: "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" }],
    ["circle", { cx: "12", cy: "12", r: "3" }],
    ["line", { x1: "3", y1: "3", x2: "21", y2: "21" }],
  ],
  globe: [
    ["circle", { cx: "12", cy: "12", r: "10" }],
    ["line", { x1: "2", y1: "12", x2: "22", y2: "12" }],
    ["path", { d: "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" }],
  ],
  thermometer: [
    ["path", { d: "M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4.5 4.5 0 1 0 5 0z" }],
  ],
  gauge: [
    ["path", { d: "M3.34 19a10 10 0 1 1 17.32 0" }],
    ["line", { x1: "12", y1: "14", x2: "16", y2: "10" }],
  ],
  signal: [
    ["path", { d: "M2 20h.01" }],
    ["path", { d: "M7 20v-4" }],
    ["path", { d: "M12 20v-8" }],
    ["path", { d: "M17 20V8" }],
    ["path", { d: "M22 4v16" }],
  ],
  plug: [
    ["line", { x1: "9", y1: "2", x2: "9", y2: "7" }],
    ["line", { x1: "15", y1: "2", x2: "15", y2: "7" }],
    ["path", { d: "M6 7h12v3a6 6 0 0 1-12 0V7z" }],
    ["path", { d: "M12 16v6" }],
  ],
  circle: [["circle", { cx: "12", cy: "12", r: "10" }]],
  "file-json": [
    ["path", { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" }],
    ["polyline", { points: "14 2 14 8 20 8" }],
    ["path", { d: "M9 13l-2 3 2 3" }],
    ["path", { d: "M15 13l2 3-2 3" }],
  ],
  scan: [
    ["path", { d: "M3 7V5a2 2 0 0 1 2-2h2" }],
    ["path", { d: "M17 3h2a2 2 0 0 1 2 2v2" }],
    ["path", { d: "M21 17v2a2 2 0 0 1-2 2h-2" }],
    ["path", { d: "M7 21H5a2 2 0 0 1-2-2v-2" }],
    ["line", { x1: "7", y1: "12", x2: "17", y2: "12" }],
  ],
  "map-pin": [
    ["path", { d: "M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" }],
    ["circle", { cx: "12", cy: "10", r: "3" }],
  ],
  power: [
    ["path", { d: "M18.36 6.64a9 9 0 1 1-12.73 0" }],
    ["line", { x1: "12", y1: "2", x2: "12", y2: "12" }],
  ],
  cloud: [["path", { d: "M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z" }]],
  radio: [
    ["circle", { cx: "12", cy: "12", r: "2" }],
    ["path", { d: "M4.93 19.07a10 10 0 0 1 0-14.14" }],
    ["path", { d: "M7.76 16.24a6 6 0 0 1 0-8.48" }],
    ["path", { d: "M16.24 7.76a6 6 0 0 1 0 8.48" }],
    ["path", { d: "M19.07 4.93a10 10 0 0 1 0 14.14" }],
  ],
  inbox: [
    ["polyline", { points: "22 12 16 12 14 15 10 15 8 12 2 12" }],
    ["path", { d: "M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" }],
  ],
  loader: [["path", { d: "M21 12a9 9 0 1 1-6.219-8.56" }]],
  sparkles: [
    ["path", { d: "M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" }],
    ["path", { d: "M20 3v4" }],
    ["path", { d: "M22 5h-4" }],
  ],
  package: [
    ["path", { d: CUBE_OUTLINE }],
    ["path", { d: CUBE_TOP }],
    ["path", { d: CUBE_MID }],
    ["path", { d: "M7.5 5.4L12 8l4.5-2.6" }],
  ],
  key: [
    ["circle", { cx: "7.5", cy: "15.5", r: "5.5" }],
    ["path", { d: "M21 2l-9.6 9.6" }],
    ["path", { d: "M15.5 7.5l3 3L22 7l-3-3" }],
  ],
  list: [
    ["line", { x1: "8", y1: "6", x2: "21", y2: "6" }],
    ["line", { x1: "8", y1: "12", x2: "21", y2: "12" }],
    ["line", { x1: "8", y1: "18", x2: "21", y2: "18" }],
    ["line", { x1: "3", y1: "6", x2: "3.01", y2: "6" }],
    ["line", { x1: "3", y1: "12", x2: "3.01", y2: "12" }],
    ["line", { x1: "3", y1: "18", x2: "3.01", y2: "18" }],
  ],
  calendar: [
    ["rect", { x: "3", y: "4", width: "18", height: "18", rx: "2" }],
    ["line", { x1: "16", y1: "2", x2: "16", y2: "6" }],
    ["line", { x1: "8", y1: "2", x2: "8", y2: "6" }],
    ["line", { x1: "3", y1: "10", x2: "21", y2: "10" }],
  ],
  hash: [
    ["line", { x1: "4", y1: "9", x2: "20", y2: "9" }],
    ["line", { x1: "4", y1: "15", x2: "20", y2: "15" }],
    ["line", { x1: "10", y1: "3", x2: "8", y2: "21" }],
    ["line", { x1: "16", y1: "3", x2: "14", y2: "21" }],
  ],
  tag: [
    ["path", { d: "M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V4a2 2 0 0 1 2-2h8l8.59 8.59a2 2 0 0 1 0 2.82z" }],
    ["line", { x1: "7", y1: "7", x2: "7.01", y2: "7" }],
  ],
  folder: [["path", { d: "M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" }]],
  "file-text": [
    ["path", { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" }],
    ["polyline", { points: "14 2 14 8 20 8" }],
    ["line", { x1: "16", y1: "13", x2: "8", y2: "13" }],
    ["line", { x1: "16", y1: "17", x2: "8", y2: "17" }],
    ["line", { x1: "10", y1: "9", x2: "8", y2: "9" }],
  ],
  "help-circle": [
    ["circle", { cx: "12", cy: "12", r: "10" }],
    ["path", { d: "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" }],
    ["line", { x1: "12", y1: "17", x2: "12.01", y2: "17" }],
  ],
  network: [
    ["rect", { x: "9", y: "2", width: "6", height: "5", rx: "1" }],
    ["rect", { x: "2", y: "16", width: "6", height: "5", rx: "1" }],
    ["rect", { x: "16", y: "16", width: "6", height: "5", rx: "1" }],
    ["path", { d: "M12 7v4" }],
    ["path", { d: "M12 11H5v5" }],
    ["path", { d: "M12 11h7v5" }],
  ],
  blocks: [
    ["rect", { x: "3", y: "3", width: "7", height: "7", rx: "1" }],
    ["rect", { x: "14", y: "3", width: "7", height: "7", rx: "1" }],
    ["rect", { x: "3", y: "14", width: "7", height: "7", rx: "1" }],
    ["rect", { x: "14", y: "14", width: "7", height: "7", rx: "1" }],
  ],
  wrench: [
    ["path", { d: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" }],
  ],
  "panel-right": [
    ["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }],
    ["line", { x1: "15", y1: "3", x2: "15", y2: "21" }],
  ],
  "maximize-2": [
    ["polyline", { points: "15 3 21 3 21 9" }],
    ["polyline", { points: "9 21 3 21 3 15" }],
    ["line", { x1: "21", y1: "3", x2: "14.5", y2: "9.5" }],
    ["line", { x1: "3", y1: "21", x2: "9.5", y2: "14.5" }],
  ],
  "minimize-2": [
    ["polyline", { points: "4 14 10 14 10 20" }],
    ["polyline", { points: "20 10 14 10 14 4" }],
    ["line", { x1: "10", y1: "14", x2: "3", y2: "21" }],
    ["line", { x1: "14", y1: "10", x2: "21", y2: "3" }],
  ],
  unlink: [
    ["path", { d: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" }],
    ["path", { d: "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" }],
    ["line", { x1: "3.5", y1: "3.5", x2: "20.5", y2: "20.5" }],
  ],
};

// 语义别名：视图层统一使用业务名称，路径仍复用同一份常量。
ICONS.overview = ICONS.dashboard;
ICONS.devices = ICONS.cpu;
ICONS.template = ICONS.layers;
ICONS.rules = ICONS["git-compare"];
ICONS.data = ICONS.database;
ICONS.forward = ICONS.send;
ICONS.slave = ICONS.server;
ICONS.diagnostics = ICONS.activity;
ICONS.close = ICONS.x;
ICONS.refresh = ICONS["refresh-cw"];
ICONS.warning = ICONS["alert-triangle"];
ICONS.error = ICONS["x-circle"];
ICONS.disk = ICONS["hard-drive"];
ICONS.more = ICONS["more-horizontal"];
ICONS.external = ICONS["external-link"];
ICONS.rotate = ICONS["rotate-cw"];
ICONS.stop = ICONS.square;
ICONS.pin = ICONS["map-pin"];

export const ICON_NAMES = Object.freeze(Object.keys(ICONS));

export function icon(name, size = 16, opts = {}) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", String(opts.strokeWidth || 2));
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", cls("el-icon", opts.className));
  const spec = (Object.prototype.hasOwnProperty.call(ICONS, name) ? ICONS[name] : null) || ICONS.circle;
  for (const entry of spec) {
    const node = document.createElementNS(SVG_NS, entry[0]);
    const attributes = entry[1];
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    svg.append(node);
  }
  return svg;
}

/* -------------------------------------------------------------------------- */
/* format.js 标签与百分比的受控回退                                            */
/* -------------------------------------------------------------------------- */

const HEALTH_LABELS = {
  ok: "正常",
  online: "在线",
  degraded: "降级",
  offline: "离线",
  probing: "探测中",
  disabled: "已禁用",
  stopped: "已停止",
};

const QUALITY_LABELS = {
  good: "良好",
  init: "初始化",
  bad_comm: "通信失败",
  invalid: "无效",
  stale: "过期",
  paused: "已暂停",
};

const CONTROL_LABELS = {
  accepted: "已受理",
  running: "执行中",
  succeeded: "成功",
  failed: "失败",
  unknown_timeout: "未知超时",
  rejected: "已拒绝",
};

const RESULT_LABELS = {
  ok: "成功",
  timeout: "超时",
  crc_err: "CRC 错误",
  exception: "异常响应",
  io_err: "IO 错误",
  error: "错误",
  paused: "已暂停",
};

const SEVERITY_LABELS = {
  info: "信息",
  warn: "警告",
  warning: "警告",
  error: "错误",
  critical: "严重",
};

const DIRECTION_LABELS = {
  tx: "TX ▶",
  rx: "◀ RX",
};

const SERVICE_LABELS = {
  ok: "运行中",
  online: "在线",
  degraded: "降级运行",
  connected: "已连接",
  reconnecting: "重连中",
  offline: "服务离线",
  error: "错误",
  stopped: "已停止",
  disabled: "已禁用",
  probing: "探测中",
};

const healthLabelFn = pickFormat("healthLabel", null);
const qualityLabelFn = pickFormat("qualityLabel", null);
const controlLabelFn = pickFormat("controlStatusLabel", null);
const resultLabelFn = pickFormat("resultLabel", null);
const severityLabelFn = pickFormat("severityLabel", null);
const directionLabelFn = pickFormat("directionLabel", null);
const fmtHexFn = pickFormat("fmtHex", null);
const fmtPercentFn = pickFormat("fmtPercent", null);
const fmtNumberFn = pickFormat("fmtNumber", null);

function labelOf(formatFn, value, fallbackMap) {
  if (formatFn) {
    try {
      const result = formatFn(value);
      if (result !== undefined && result !== null && result !== "") return String(result);
    } catch {
      /* 格式化失败时退回本地标签 */
    }
  }
  if (fallbackMap && Object.prototype.hasOwnProperty.call(fallbackMap, value)) return fallbackMap[value];
  return value === null || value === undefined || value === "" ? "—" : String(value);
}

function fallbackPercent(value, digits = 1) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return `${number.toFixed(digits)}%`;
}

function formatPercent(value, digits = 1) {
  if (fmtPercentFn) {
    try {
      const result = fmtPercentFn(value, digits);
      if (result !== undefined && result !== null && result !== "") return String(result);
    } catch {
      /* 使用本地回退 */
    }
  }
  return fallbackPercent(value, digits);
}

function fallbackHex(input) {
  if (input === null || input === undefined) return "";
  if (typeof input === "string") return input.trim().toUpperCase();
  if (input instanceof Uint8Array || Array.isArray(input)) {
    return Array.from(input)
      .map((byte) => {
        const number = Number(byte);
        return Number.isFinite(number) ? Math.max(0, Math.min(255, Math.trunc(number))).toString(16).padStart(2, "0").toUpperCase() : "??";
      })
      .join(" ");
  }
  return String(input);
}

function formatHex(input) {
  if (fmtHexFn) {
    try {
      const result = fmtHexFn(input);
      if (result !== undefined && result !== null && result !== "") return String(result);
    } catch {
      /* 使用本地回退 */
    }
  }
  return fallbackHex(input);
}

/* -------------------------------------------------------------------------- */
/* 按钮                                                                       */
/* -------------------------------------------------------------------------- */

function spinnerEl(size = 14) {
  const node = el("span", { class: "el-spinner", "aria-hidden": "true" });
  const pixels = Math.max(8, Number(size) || 14);
  node.style.width = `${pixels}px`;
  node.style.height = `${pixels}px`;
  return node;
}

const BUTTON_VARIANTS = new Set(["primary", "secondary", "ghost", "danger"]);

export function button(label, opts = {}) {
  const variant = BUTTON_VARIANTS.has(opts.variant) ? opts.variant : "secondary";
  const iconOnly = Boolean(opts.iconOnly);
  const hasLabel = !iconOnly && label !== null && label !== undefined && String(label) !== "";
  const labelText = hasLabel ? String(label) : "";
  const plainLabel = label !== null && label !== undefined && String(label) !== "" ? String(label) : "";
  const ariaLabel = opts.ariaLabel || (!hasLabel ? opts.title || plainLabel || (opts.icon ? String(opts.icon) : "操作") : undefined);
  const btn = el(
    "button",
    {
      class: cls("el-btn", `el-btn--${variant}`, opts.size === "sm" && "el-btn--sm", iconOnly && "el-btn--icon", opts.pressed === true && "el-btn--pressed", opts.className),
      type: opts.type || "button",
      id: opts.id,
      name: opts.name,
      disabled: opts.disabled,
      title: opts.title,
      "aria-label": ariaLabel,
      "aria-pressed": opts.pressed === undefined ? undefined : opts.pressed ? "true" : "false",
      testId: opts.testId,
    },
    opts.icon ? icon(opts.icon, opts.size === "sm" ? 14 : 16) : null,
    hasLabel ? el("span", { class: "el-btn-label" }, labelText) : null,
  );
  if (typeof opts.onClick === "function") btn.addEventListener("click", opts.onClick);
  return btn;
}

export function iconButton(name, label, onClick, opts = {}) {
  const accessibleLabel = label === null || label === undefined || label === "" ? "操作" : String(label);
  return button("", {
    variant: opts.variant || "ghost",
    icon: name,
    iconOnly: true,
    size: opts.size,
    disabled: opts.disabled,
    onClick,
    title: opts.title || accessibleLabel,
    ariaLabel: accessibleLabel,
    testId: opts.testId,
    pressed: opts.pressed,
    className: opts.className,
  });
}

/** 在忙碌与空闲之间切换按钮，保留原标签、图标与禁用状态。 */
export function setBusy(btn, busy) {
  if (!btn || isNode(btn) === false) return btn;
  if (busy) {
    if (!btn._elIdleState) {
      btn._elIdleState = {
        nodes: Array.from(btn.childNodes).map((node) => node.cloneNode(true)),
        disabled: btn.disabled,
        ariaLabel: btn.getAttribute("aria-label"),
      };
    }
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    btn.replaceChildren(spinnerEl(13), el("span", { class: "el-btn-label" }, "处理中…"));
    return btn;
  }
  btn.removeAttribute("aria-busy");
  if (btn._elIdleState) {
    btn.replaceChildren(...btn._elIdleState.nodes.map((node) => node.cloneNode(true)));
    btn.disabled = btn._elIdleState.disabled;
    if (btn._elIdleState.ariaLabel) btn.setAttribute("aria-label", btn._elIdleState.ariaLabel);
    delete btn._elIdleState;
  }
  return btn;
}

/* -------------------------------------------------------------------------- */
/* 徽章与状态                                                                 */
/* -------------------------------------------------------------------------- */

const TONES = new Set(["success", "warning", "danger", "info", "neutral", "disabled", "accent"]);

function toneName(tone) {
  return TONES.has(tone) ? tone : "neutral";
}

export function badge(text, tone = "neutral", opts = {}) {
  const resolved = toneName(tone);
  const root = el("span", {
    class: cls("el-badge", `el-badge--${resolved}`, opts.mono && "el-mono", opts.className),
    "data-tone": resolved,
    title: opts.title,
    testId: opts.testId,
  });
  if (opts.dot) {
    root.append(el("span", { class: "el-dot", "data-tone": resolved, "aria-hidden": "true" }));
  }
  if (opts.icon) root.append(icon(opts.icon, 12));
  if (isNode(text)) root.append(text);
  else root.append(el("span", { class: "el-badge-text" }, textOf(text)));
  return root;
}

export function dot(tone = "neutral") {
  return el("span", { class: "el-dot", "data-tone": toneName(tone), "aria-hidden": "true" });
}

const HEALTH_META = {
  ok: { tone: "success", icon: "check-circle" },
  online: { tone: "success", icon: "check-circle" },
  degraded: { tone: "warning", icon: "alert-triangle" },
  offline: { tone: "danger", icon: "x-circle" },
  probing: { tone: "info", icon: "activity" },
  disabled: { tone: "disabled", icon: "power" },
  stopped: { tone: "disabled", icon: "power" },
};

export function healthBadge(health) {
  const meta = HEALTH_META[health] || { tone: "neutral", icon: "help-circle" };
  return badge(labelOf(healthLabelFn, health, HEALTH_LABELS), meta.tone, { icon: meta.icon, title: textOf(health) });
}

const QUALITY_META = {
  good: { tone: "success", icon: "check-circle" },
  init: { tone: "info", icon: "clock" },
  bad_comm: { tone: "danger", icon: "x-circle" },
  invalid: { tone: "danger", icon: "alert-triangle" },
  stale: { tone: "warning", icon: "clock" },
  paused: { tone: "disabled", icon: "pause" },
};

export function qualityBadge(quality) {
  const meta = QUALITY_META[quality] || { tone: "neutral", icon: "help-circle" };
  return badge(labelOf(qualityLabelFn, quality, QUALITY_LABELS), meta.tone, { icon: meta.icon, title: textOf(quality) });
}

const CONTROL_META = {
  accepted: { tone: "info", icon: "clock" },
  running: { tone: "info", icon: "activity" },
  succeeded: { tone: "success", icon: "check-circle" },
  failed: { tone: "danger", icon: "x-circle" },
  unknown_timeout: { tone: "warning", icon: "alert-triangle" },
  rejected: { tone: "danger", icon: "shield-alert" },
};

export function controlBadge(status) {
  const meta = CONTROL_META[status] || { tone: "neutral", icon: "help-circle" };
  const title = status === "unknown_timeout" ? "可能已送达设备，禁止自动重试" : textOf(status);
  return badge(labelOf(controlLabelFn, status, CONTROL_LABELS), meta.tone, { icon: meta.icon, title });
}

const RESULT_META = {
  ok: { tone: "success", icon: "check-circle" },
  timeout: { tone: "warning", icon: "clock" },
  crc_err: { tone: "danger", icon: "shield-alert" },
  exception: { tone: "danger", icon: "alert-triangle" },
  io_err: { tone: "danger", icon: "plug" },
  error: { tone: "danger", icon: "x-circle" },
  paused: { tone: "disabled", icon: "pause" },
};

export function resultBadge(result) {
  const meta = RESULT_META[result] || { tone: "neutral", icon: "help-circle" };
  return badge(labelOf(resultLabelFn, result, RESULT_LABELS), meta.tone, { icon: meta.icon, title: textOf(result) });
}

const SEVERITY_META = {
  info: { tone: "info", icon: "info" },
  warn: { tone: "warning", icon: "alert-triangle" },
  warning: { tone: "warning", icon: "alert-triangle" },
  error: { tone: "danger", icon: "x-circle" },
  critical: { tone: "danger", icon: "alert-circle" },
};

export function severityBadge(severity) {
  const meta = SEVERITY_META[severity] || { tone: "neutral", icon: "help-circle" };
  return badge(labelOf(severityLabelFn, severity, SEVERITY_LABELS), meta.tone, { icon: meta.icon, title: textOf(severity) });
}

export function directionBadge(direction) {
  const isTx = direction === "tx";
  return badge(labelOf(directionLabelFn, direction, DIRECTION_LABELS), "neutral", {
    icon: isTx ? "arrow-up" : "arrow-down",
    title: textOf(direction),
  });
}

const SERVICE_META = {
  ok: { tone: "success", icon: "check-circle" },
  online: { tone: "success", icon: "check-circle" },
  connected: { tone: "success", icon: "link" },
  degraded: { tone: "warning", icon: "alert-triangle" },
  reconnecting: { tone: "warning", icon: "refresh" },
  offline: { tone: "danger", icon: "x-circle" },
  error: { tone: "danger", icon: "alert-circle" },
  stopped: { tone: "disabled", icon: "power" },
  disabled: { tone: "disabled", icon: "power" },
  probing: { tone: "info", icon: "activity" },
};

export function serviceBadge(status) {
  const meta = SERVICE_META[status] || { tone: "neutral", icon: "circle" };
  return badge(SERVICE_LABELS[status] || textOf(status) || "—", meta.tone, { icon: meta.icon, title: textOf(status) });
}

/* -------------------------------------------------------------------------- */
/* 标签页与工具栏                                                             */
/* -------------------------------------------------------------------------- */

const FOCUSABLE_SELECTOR =
  "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1']), [contenteditable='true']";

export function tabs(items, activeId, onChange, opts = {}) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  const root = el("div", {
    class: cls("el-tabs", opts.className),
    role: "tablist",
    "aria-label": opts.ariaLabel || opts.label || "标签页",
    testId: opts.testId,
  });
  const buttons = new Map();
  const panelIds = new Map();
  const tabIds = new Map();
  const idPrefix = opts.idPrefix || uid("el-tabs");
  let current = null;

  function apply(id, focus, silent) {
    if (!buttons.has(id)) return false;
    current = id;
    for (const [itemId, btn] of buttons) {
      const active = itemId === id;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
      btn.tabIndex = active ? 0 : -1;
      if (active && focus) focusNode(btn);
    }
    if (!silent && typeof onChange === "function") onChange(id);
    return true;
  }

  function select(id, focus = false) {
    return apply(id, focus, false);
  }

  for (const item of list) {
    const key = String(item.id);
    const tabId = uid("el-tab");
    const panelId = `${idPrefix}-panel-${key.replace(/[^a-zA-Z0-9_-]+/g, "-")}`;
    tabIds.set(key, tabId);
    panelIds.set(key, panelId);
    const btn = el(
      "button",
      {
        class: "el-tab",
        type: "button",
        role: "tab",
        id: tabId,
        "aria-selected": "false",
        "aria-controls": panelId,
        tabindex: "-1",
        disabled: Boolean(item.disabled),
        title: item.title,
        testId: item.testId,
      },
      item.icon ? icon(item.icon, 16) : null,
      el("span", { class: "el-tab-label" }, isNode(item.label) ? item.label : textOf(item.label)),
      item.badge === undefined || item.badge === null ? null : item.badge && typeof item.badge === "object" && !isNode(item.badge)
        ? badge(item.badge.text !== undefined ? item.badge.text : item.badge.label, item.badge.tone || "neutral", { icon: item.badge.icon })
        : el("span", { class: "el-tab-badge" }, isNode(item.badge) ? item.badge : textOf(item.badge)),
    );
    btn.addEventListener("click", () => select(item.id));
    btn.addEventListener("keydown", (event) => {
      const enabled = list.filter((entry) => !entry.disabled).map((entry) => entry.id);
      if (enabled.length === 0) return;
      const index = enabled.indexOf(item.id);
      let nextId = null;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") nextId = enabled[(index + 1) % enabled.length];
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextId = enabled[(index - 1 + enabled.length) % enabled.length];
      else if (event.key === "Home") nextId = enabled[0];
      else if (event.key === "End") nextId = enabled[enabled.length - 1];
      if (nextId === null) return;
      event.preventDefault();
      select(nextId, true);
    });
    buttons.set(item.id, btn);
    root.append(btn);
  }

  const initial = activeId !== undefined && activeId !== null ? activeId : list[0] && list[0].id;
  if (initial !== undefined && initial !== null && !apply(initial, false, true) && list.length > 0) {
    apply(list[0].id, false, true);
  }

  root.select = select;
  root.getActive = () => current;
  root.panelId = (id) => panelIds.get(String(id));
  root.tabId = (id) => tabIds.get(String(id));
  return root;
}

export function toolbar(...children) {
  return el("div", { class: "el-toolbar" }, ...children);
}

export function toolbarGroup(label, ...children) {
  const root = el("div", { class: "el-toolbar-group" });
  let items = children;
  if (typeof label === "string") {
    if (label !== "") root.append(el("span", { class: "el-toolbar-label el-toolbar-group-label" }, label));
  } else if (label !== null && label !== undefined) {
    items = [label, ...children];
  }
  appendChildren(root, items);
  return root;
}

export function spacer() {
  return el("span", { class: "el-spacer", "aria-hidden": "true" });
}

export function searchInput(opts = {}) {
  const input = el("input", {
    class: cls("el-input", "el-search-input", opts.className),
    type: "search",
    value: opts.value,
    placeholder: opts.placeholder || "搜索",
    "aria-label": opts.ariaLabel || opts.placeholder || "搜索",
    autocomplete: "off",
    spellcheck: "false",
    testId: opts.testId,
    disabled: opts.disabled,
  });
  const root = el("div", { class: "el-search" });
  root.append(el("span", { class: "el-search-icon", "aria-hidden": "true" }, icon("search", 14)), input);
  input.addEventListener("input", (event) => {
    if (typeof opts.onInput === "function") opts.onInput(input.value, event);
  });
  if (typeof opts.onKeyDown === "function") input.addEventListener("keydown", opts.onKeyDown);
  root.input = input;
  return root;
}

export function segmented(options, value, onChange, opts = {}) {
  const list = Array.isArray(options) ? options.filter(Boolean) : [];
  const root = el("div", {
    class: cls("el-segmented", opts.className),
    role: "group",
    "aria-label": opts.ariaLabel || opts.label || "分段选择",
    testId: opts.testId,
  });
  const buttons = new Map();
  let current = value;

  function apply(next, focus, silent) {
    if (!buttons.has(next)) return false;
    current = next;
    for (const [entryValue, btn] of buttons) {
      const active = entryValue === next;
      btn.classList.toggle("el-seg--active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.tabIndex = active ? 0 : -1;
      if (active && focus) focusNode(btn);
    }
    if (!silent && typeof onChange === "function") onChange(next);
    return true;
  }

  for (const option of list) {
    const optionValue = option.value !== undefined ? option.value : option.id;
    const btn = el(
      "button",
      {
        class: "el-seg",
        type: "button",
        "aria-pressed": "false",
        tabindex: "-1",
        title: option.title,
        testId: option.testId,
        disabled: option.disabled,
      },
      option.icon ? icon(option.icon, 14) : null,
      el("span", { class: "el-seg-label" }, isNode(option.label) ? option.label : textOf(option.label !== undefined ? option.label : optionValue)),
    );
    btn.addEventListener("click", () => apply(optionValue, false, false));
    btn.addEventListener("keydown", (event) => {
      const enabled = list.filter((entry) => !entry.disabled).map((entry) => (entry.value !== undefined ? entry.value : entry.id));
      if (enabled.length === 0) return;
      const index = enabled.indexOf(optionValue);
      let next = null;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") next = enabled[(index + 1) % enabled.length];
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = enabled[(index - 1 + enabled.length) % enabled.length];
      else if (event.key === "Home") next = enabled[0];
      else if (event.key === "End") next = enabled[enabled.length - 1];
      if (next === null) return;
      event.preventDefault();
      apply(next, true, false);
    });
    buttons.set(optionValue, btn);
    root.append(btn);
  }

  const initial = current !== undefined && current !== null ? current : list[0] && (list[0].value !== undefined ? list[0].value : list[0].id);
  if (initial !== undefined && initial !== null && !apply(initial, false, true)) {
    const fallbackValue = list[0] && (list[0].value !== undefined ? list[0].value : list[0].id);
    if (fallbackValue !== undefined) apply(fallbackValue, false, true);
  }

  root.select = (next, silent = false) => apply(next, false, silent);
  root.getActive = () => current;
  return root;
}

/* -------------------------------------------------------------------------- */
/* 表单控件                                                                   */
/* -------------------------------------------------------------------------- */

function bindExtraHandlers(node, opts, skip) {
  if (!opts || typeof opts !== "object") return;
  for (const [key, value] of Object.entries(opts)) {
    if (typeof value !== "function" || !isEventHandlerKey(key)) continue;
    if (skip && skip.has(key)) continue;
    node.addEventListener(key.slice(2).toLowerCase(), value);
  }
}

function optionNode(option) {
  const value = option.value !== undefined ? option.value : option.id !== undefined ? option.id : option;
  const label = option.label !== undefined ? option.label : option.name !== undefined ? option.name : value;
  return el(
    "option",
    {
      value: value === null || value === undefined ? "" : value,
      disabled: option.disabled,
      title: option.title,
      testId: option.testId,
    },
    textOf(label),
  );
}

function appendOptions(selectNode, options) {
  for (const option of options) {
    if (!option) continue;
    if (Array.isArray(option.options)) {
      const group = el("optgroup", { label: textOf(option.label), disabled: option.disabled });
      appendChildren(group, option.options.map((entry) => optionNode(entry)));
      selectNode.append(group);
      continue;
    }
    selectNode.append(optionNode(option));
  }
}

export function select(opts = {}) {
  const options = Array.isArray(opts.options) ? opts.options : [];
  const control = el("select", {
    class: cls("el-select", opts.mono && "el-mono", opts.className),
    id: opts.id,
    name: opts.name,
    disabled: opts.disabled,
    required: opts.required,
    title: opts.title,
    "aria-label": opts.ariaLabel || opts.label,
    "aria-describedby": opts.ariaDescribedby,
    testId: opts.testId,
  });
  if (opts.placeholder !== undefined && opts.placeholder !== null && opts.placeholder !== "") {
    control.append(el("option", { value: "", disabled: opts.placeholderDisabled !== false }, textOf(opts.placeholder)));
  }
  appendOptions(control, options);
  if (opts.value !== undefined && opts.value !== null) control.value = String(opts.value);
  control.addEventListener("change", () => {
    if (typeof opts.onChange === "function") opts.onChange(control.value, control);
  });
  bindExtraHandlers(control, opts, new Set(["onChange"]));
  return control;
}

export function input(opts = {}) {
  const control = el("input", {
    class: cls("el-input", opts.mono && "el-mono", opts.className),
    type: opts.type || "text",
    id: opts.id,
    name: opts.name,
    value: opts.value,
    placeholder: opts.placeholder,
    min: opts.min,
    max: opts.max,
    step: opts.step,
    minlength: opts.minLength,
    maxlength: opts.maxLength,
    autocomplete: opts.autocomplete,
    inputmode: opts.inputMode,
    disabled: opts.disabled,
    readOnly: opts.readOnly,
    required: opts.required,
    title: opts.title,
    "aria-label": opts.ariaLabel || opts.label,
    "aria-invalid": opts.ariaInvalid,
    "aria-describedby": opts.ariaDescribedby,
    testId: opts.testId,
  });
  control.addEventListener("input", () => {
    if (typeof opts.onInput === "function") opts.onInput(control.value, control);
  });
  control.addEventListener("change", () => {
    if (typeof opts.onChange === "function") opts.onChange(control.value, control);
  });
  bindExtraHandlers(control, opts, new Set(["onInput", "onChange"]));
  return control;
}

export function textarea(opts = {}) {
  const control = el("textarea", {
    class: cls("el-textarea", opts.mono && "el-mono", opts.className),
    id: opts.id,
    name: opts.name,
    rows: opts.rows === undefined ? 4 : opts.rows,
    placeholder: opts.placeholder,
    maxlength: opts.maxLength,
    disabled: opts.disabled,
    readOnly: opts.readOnly,
    required: opts.required,
    title: opts.title,
    "aria-label": opts.ariaLabel || opts.label,
    "aria-invalid": opts.ariaInvalid,
    "aria-describedby": opts.ariaDescribedby,
    testId: opts.testId,
    spellcheck: "false",
  });
  if (opts.value !== undefined && opts.value !== null) control.value = String(opts.value);
  control.addEventListener("input", () => {
    if (typeof opts.onInput === "function") opts.onInput(control.value, control);
  });
  control.addEventListener("change", () => {
    if (typeof opts.onChange === "function") opts.onChange(control.value, control);
  });
  bindExtraHandlers(control, opts, new Set(["onInput", "onChange"]));
  return control;
}

export function field(label, control, opts = {}) {
  const root = el("div", { class: cls("el-field", opts.className), testId: opts.testId });
  const controlId = opts.htmlFor || (control && control.id) || uid("el-field-control");
  if (control && !control.id) control.id = controlId;
  const hintId = uid("el-field-hint");
  const errorId = uid("el-field-error");

  const labelNode = el("label", { class: "el-field-label", for: controlId });
  if (isNode(label)) labelNode.append(label);
  else labelNode.append(document.createTextNode(textOf(label)));
  if (opts.required) {
    labelNode.append(el("span", { class: "el-field-required", "aria-hidden": "true" }, "*"));
    if (control) {
      control.setAttribute("aria-required", "true");
      if ("required" in control) control.required = true;
    }
  }
  root.append(labelNode);
  if (control) root.append(control);

  const hasError = opts.error !== undefined && opts.error !== null && opts.error !== "";
  if (hasError) root.classList.add("is-invalid");
  let describedBy = opts.describedBy || (control && control.getAttribute("aria-describedby")) || "";
  if (hasError) {
    const errorNode = el("div", { class: "el-field-error", id: errorId, role: "alert" });
    if (isNode(opts.error)) errorNode.append(opts.error);
    else errorNode.textContent = textOf(opts.error);
    root.append(errorNode);
    describedBy = describedBy ? `${describedBy} ${errorId}` : errorId;
    if (control) {
      control.setAttribute("aria-invalid", "true");
      control.setAttribute("aria-describedby", describedBy);
    }
    return root;
  }

  if (opts.hint !== undefined && opts.hint !== null && opts.hint !== "") {
    const hintNode = el("div", { class: "el-field-hint", id: hintId });
    if (isNode(opts.hint)) hintNode.append(opts.hint);
    else hintNode.textContent = textOf(opts.hint);
    root.append(hintNode);
    describedBy = describedBy ? `${describedBy} ${hintId}` : hintId;
    if (control) control.setAttribute("aria-describedby", describedBy);
  }
  return root;
}

export function formGrid(...children) {
  return el("div", { class: "el-form-grid" }, ...children);
}

export function checkbox(label, checked, onChange, opts = {}) {
  const box = el("input", {
    class: "el-check-input",
    type: "checkbox",
    id: opts.id,
    name: opts.name,
    value: opts.value,
    checked: Boolean(checked),
    disabled: opts.disabled,
    title: opts.title,
    "aria-label": opts.ariaLabel || (typeof label === "string" ? label : "复选框"),
    testId: opts.testId,
  });
  box.addEventListener("change", () => {
    if (typeof onChange === "function") onChange(box.checked, box);
  });
  const root = el(
    "label",
    { class: cls("el-check", opts.className) },
    box,
    el("span", { class: "el-check-label" }, isNode(label) ? label : textOf(label)),
  );
  root.input = box;
  return root;
}

export function toggle(checked, onChange, opts = {}) {
  let state = Boolean(checked);
  const label = opts.label;
  const root = el("button", {
    class: cls("el-toggle", state && "el-toggle--on", opts.className),
    type: "button",
    role: "switch",
    "aria-checked": state ? "true" : "false",
    "aria-label": opts.ariaLabel || (typeof label === "string" ? label : "开关"),
    title: opts.title,
    disabled: opts.disabled,
    testId: opts.testId,
  });
  const track = el(
    "span",
    { class: "el-toggle-track", "aria-hidden": "true" },
    el("span", { class: "el-toggle-thumb" }),
  );
  root.append(track);
  if (label !== undefined && label !== null && label !== "") {
    root.append(el("span", { class: "el-toggle-label" }, isNode(label) ? label : textOf(label)));
  }

  function apply(next, silent) {
    state = Boolean(next);
    root.classList.toggle("el-toggle--on", state);
    root.setAttribute("aria-checked", state ? "true" : "false");
    if (!silent && typeof onChange === "function") onChange(state);
  }

  root.addEventListener("click", () => {
    if (root.disabled) return;
    apply(!state, false);
  });
  root.setChecked = (next, silent = true) => apply(next, silent);
  root.isChecked = () => state;
  return root;
}

export function kvList(pairs, opts = {}) {
  const list = Array.isArray(pairs) ? pairs : pairs && typeof pairs === "object" ? Object.entries(pairs).map(([label, value]) => ({ label, value })) : [];
  const root = el("dl", { class: cls("el-kv", opts.className), testId: opts.testId });
  for (const pair of list) {
    if (!pair) continue;
    const entry = Array.isArray(pair) ? { label: pair[0], value: pair[1] } : pair;
    const tone = entry.tone ? toneName(entry.tone) : null;
    const row = el("div", { class: "el-kv-row" });
    row.append(el("dt", { class: "el-kv-label" }, textOf(entry.label)));
    const valueNode = el("dd", {
      class: cls("el-kv-value", entry.mono && "el-mono"),
      title: entry.title,
      "data-tone": tone || undefined,
    });
    if (isNode(entry.value)) valueNode.append(entry.value);
    else valueNode.textContent = entry.value === null || entry.value === undefined || entry.value === "" ? "—" : String(entry.value);
    row.append(valueNode);
    root.append(row);
  }
  return root;
}

export function section(title, children, opts = {}) {
  const headingId = uid("el-section-title");
  const root = el("section", {
    class: cls("el-section", opts.className),
    "aria-labelledby": opts.title ? headingId : undefined,
    testId: opts.testId,
  });
  const head = el("div", { class: "el-section-head" });
  const headingWrap = el("div", { class: "el-section-heading" });
  if (title !== undefined && title !== null && title !== "") {
    headingWrap.append(el("h2", { class: "el-section-title", id: headingId }, isNode(title) ? title : textOf(title)));
  }
  if (opts.description !== undefined && opts.description !== null && opts.description !== "") {
    headingWrap.append(
      el("div", { class: "el-section-subtitle el-section-desc" }, isNode(opts.description) ? opts.description : textOf(opts.description)),
    );
  }
  head.append(headingWrap);
  if (opts.actions) {
    const actions = el("div", { class: "el-section-actions" });
    appendActions(actions, opts.actions);
    if (actions.childElementCount > 0) head.append(actions);
  }
  root.append(head);
  const body = el("div", { class: "el-section-body" });
  appendChildren(body, Array.isArray(children) ? children : [children]);
  root.append(body);
  return root;
}

/* -------------------------------------------------------------------------- */
/* 表格                                                                       */
/* -------------------------------------------------------------------------- */

const ROW_INTERACTIVE_SELECTOR =
  "a, button, input, select, textarea, label, [role='button'], [role='link'], [role='checkbox'], [role='switch'], [role='menuitem'], [contenteditable='true']";

function eventInsideInteractive(event) {
  const target = event.target;
  if (!isNode(target) || typeof target.closest !== "function") return false;
  return Boolean(target.closest(ROW_INTERACTIVE_SELECTOR));
}

function normalizeWidth(width) {
  if (width === undefined || width === null || width === "") return undefined;
  return typeof width === "number" ? `${width}px` : String(width);
}

export function table(opts = {}) {
  const columns = Array.isArray(opts.columns) ? opts.columns.filter(Boolean) : [];
  const rows = Array.isArray(opts.rows) ? opts.rows : [];
  const keyOf =
    typeof opts.rowKey === "function"
      ? opts.rowKey
      : typeof opts.rowKey === "string"
        ? (row) => (row ? row[opts.rowKey] : undefined)
        : (row, index) => {
            if (row && row.id !== undefined && row.id !== null) return row.id;
            if (row && row.key !== undefined && row.key !== null) return row.key;
            return index;
          };
  const selectedKeyProvided = opts.selectedKey !== undefined && opts.selectedKey !== null;
  const selectedMatches = (key) => selectedKeyProvided && String(opts.selectedKey) === String(key);

  const wrap = el("div", {
    class: "el-table-wrap",
    role: "region",
    tabindex: "0",
    "aria-label": opts.ariaLabel || "数据表格",
    testId: opts.testId,
  });

  const tableNode = el("table", {
    class: cls(
      "el-table",
      opts.dense && "el-table--dense",
      opts.stickyHeader && "el-table--sticky",
      opts.onRowClick && "el-table--clickable",
      opts.className,
    ),
    "aria-label": opts.ariaLabel,
  });

  const priorityOf = (column) => {
    const value = Number(column && column.priority);
    return value === 1 || value === 2 || value === 3 ? String(value) : undefined;
  };

  const thead = el("thead");
  const headRow = el("tr");
  for (const column of columns) {
    const align = column.align === "right" ? "end" : column.align === "center" ? "center" : column.align === "left" ? "start" : undefined;
    const th = el("th", {
      scope: "col",
      class: cls("el-table-th", column.mono && "el-mono", column.className),
      "data-align": align,
      "data-priority": priorityOf(column),
      style: column.width ? { width: normalizeWidth(column.width) } : undefined,
      title: column.headerTitle,
    });
    if (isNode(column.label)) th.append(column.label);
    else th.textContent = column.label === undefined || column.label === null ? "" : String(column.label);
    headRow.append(th);
  }
  thead.append(headRow);

  const tbody = el("tbody");

  rows.forEach((row, index) => {
    const key = keyOf(row, index);
    const selected = selectedMatches(key);
    const rowClass = typeof opts.rowClass === "function" ? opts.rowClass(row, index) : "";
    const tr = el("tr", {
      class: cls("el-table-row", selected && "el-table-row--selected", rowClass),
      tabindex: opts.onRowClick ? "0" : undefined,
      "aria-selected": opts.onRowClick || selectedKeyProvided ? (selected ? "true" : "false") : undefined,
      "data-selected": selected ? "true" : undefined,
      "data-row-key": textOf(key),
      testId: typeof opts.rowTestId === "function" ? opts.rowTestId(row) : undefined,
    });

    if (typeof opts.onRowClick === "function") {
      tr.addEventListener("click", (event) => {
        if (eventInsideInteractive(event)) return;
        opts.onRowClick(row, index, event);
      });
      tr.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        if (eventInsideInteractive(event)) return;
        event.preventDefault();
        opts.onRowClick(row, index, event);
      });
    }

    for (const column of columns) {
      const rendered = typeof column.render === "function"
        ? column.render(row, index)
        : column.key !== undefined && row
          ? row[column.key]
          : undefined;
      const numeric = isNumericValue(rendered);
      const numericAlign = numeric || column.align === "right";
      const align = column.align === "right" ? "end" : column.align === "center" ? "center" : column.align === "left" ? "start" : numeric ? "end" : undefined;
      const cellStyle = {};
      if (column.width) cellStyle.width = normalizeWidth(column.width);
      if (numericAlign) cellStyle.fontVariantNumeric = "tabular-nums";
      const td = el("td", {
        class: cls("el-table-td", column.mono && "el-mono", numericAlign && "el-num", column.className),
        "data-align": align,
        "data-priority": priorityOf(column),
        style: Object.keys(cellStyle).length > 0 ? cellStyle : undefined,
        title: typeof column.title === "function" ? column.title(row, index) : typeof column.title === "string" ? column.title : undefined,
      });
      if (isNode(rendered)) {
        td.append(rendered);
      } else if (rendered === null || rendered === undefined || rendered === "") {
        td.classList.add("el-muted");
        td.textContent = "—";
      } else {
        td.textContent = String(rendered);
      }
      tr.append(td);
    }
    tbody.append(tr);
  });

  if (rows.length === 0) {
    const emptyCell = el("td", { class: "el-table-empty", colspan: String(Math.max(1, columns.length)) });
    if (isNode(opts.empty)) emptyCell.append(opts.empty);
    else emptyCell.textContent = opts.empty ? textOf(opts.empty) : "暂无数据";
    tbody.append(el("tr", { class: "el-table-empty-row" }, emptyCell));
  }

  tableNode.append(thead, tbody);
  wrap.append(tableNode);
  wrap.table = tableNode;
  wrap.tbody = tbody;
  return wrap;
}

/* -------------------------------------------------------------------------- */
/* 指标、进度与空状态                                                         */
/* -------------------------------------------------------------------------- */

export function statTile(opts = {}) {
  const root = el("div", {
    class: cls("el-kpi", opts.className),
    "data-tone": opts.tone ? toneName(opts.tone) : undefined,
    testId: opts.testId,
  });
  const labelRow = el("div", { class: "el-kpi-label" });
  if (opts.icon) labelRow.append(icon(opts.icon, 14));
  labelRow.append(el("span", null, textOf(opts.label)));
  root.append(labelRow);

  const valueRow = el("div", {
    class: "el-kpi-value",
    "data-tone": opts.tone ? toneName(opts.tone) : undefined,
  });
  if (isNode(opts.value)) valueRow.append(opts.value);
  else valueRow.append(document.createTextNode(opts.value === undefined || opts.value === null ? "—" : String(opts.value)));
  if (opts.unit !== undefined && opts.unit !== null && opts.unit !== "") {
    valueRow.append(el("span", { class: "el-kpi-unit" }, textOf(opts.unit)));
  }
  root.append(valueRow);

  if (opts.sub !== undefined && opts.sub !== null && opts.sub !== "") {
    root.append(el("div", { class: "el-kpi-sub" }, isNode(opts.sub) ? opts.sub : textOf(opts.sub)));
  }

  if (opts.bar !== undefined && opts.bar !== null && opts.bar !== false) {
    const bar = typeof opts.bar === "object" ? opts.bar : { value: Number(opts.bar), max: 100 };
    const max = Number(bar.max) > 0 ? Number(bar.max) : 100;
    const value = Number(bar.value);
    const percent = Number.isFinite(value) ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
    const track = el("div", {
      class: "el-kpi-bar",
      "data-tone": toneName(bar.tone || opts.tone || "accent"),
      role: "progressbar",
      "aria-valuemin": "0",
      "aria-valuemax": String(max),
      "aria-valuenow": String(Number.isFinite(value) ? value : 0),
    });
    const fill = el("span", { class: "el-kpi-bar-fill" });
    fill.style.width = `${percent.toFixed(2)}%`;
    track.append(fill);
    root.append(track);
  }
  return root;
}

export function progressBar(opts = {}) {
  const max = Number(opts.max) > 0 ? Number(opts.max) : 100;
  const rawValue = Number(opts.value);
  const value = Number.isFinite(rawValue) ? Math.max(0, Math.min(max, rawValue)) : 0;
  const percent = max > 0 ? (value / max) * 100 : 0;
  const tone = opts.tone ? toneName(opts.tone) : "accent";
  const label = opts.label;
  const root = el("div", {
    class: cls("el-progress", opts.className),
    "data-tone": tone,
    testId: opts.testId,
  });
  if (label !== undefined || opts.showValue) {
    const head = el("div", { class: "el-progress-head" });
    const labelNode = el("span", { class: "el-progress-label" });
    if (isNode(label)) labelNode.append(label);
    else labelNode.textContent = label === undefined || label === null ? "" : String(label);
    head.append(labelNode);
    if (opts.showValue) head.append(el("span", { class: "el-progress-value el-num" }, formatPercent(percent, percent >= 10 ? 0 : 1)));
    root.append(head);
  }
  const track = el("div", {
    class: "el-progress-track",
    role: "progressbar",
    "aria-valuemin": "0",
    "aria-valuemax": String(max),
    "aria-valuenow": String(value),
    "aria-valuetext": formatPercent(percent, 1),
    "aria-label": typeof label === "string" ? label : opts.ariaLabel || "进度",
  });
  const fill = el("span", { class: "el-progress-fill" });
  fill.style.width = `${Math.max(0, Math.min(100, percent)).toFixed(2)}%`;
  track.append(fill);
  root.append(track);
  return root;
}

export function rangeBar(opts = {}) {
  const start = Number(opts.start);
  const quantity = Number(opts.quantity);
  const safeStart = Number.isFinite(start) ? start : 0;
  const safeQuantity = Number.isFinite(quantity) ? Math.max(0, quantity) : 0;
  const derivedMax = safeStart + safeQuantity;
  const max = Number(opts.max) > 0 ? Number(opts.max) : Math.max(1, derivedMax);
  const left = Math.max(0, Math.min(100, (safeStart / max) * 100));
  const width = Math.max(0, Math.min(100 - left, (safeQuantity / max) * 100));
  const tone = opts.tone ? toneName(opts.tone) : "accent";

  const root = el("div", {
    class: cls("el-range", opts.className),
    "data-tone": tone,
    role: "img",
    "aria-label": `${opts.label ? `${textOf(opts.label)}：` : ""}起始 ${safeStart}，长度 ${safeQuantity}，总量 ${max}`,
    testId: opts.testId,
  });
  const track = el("div", { class: "el-range-track" });
  if (opts.height !== undefined && opts.height !== null) {
    const height = typeof opts.height === "number" ? `${opts.height}px` : String(opts.height);
    root.style.setProperty("--el-range-height", height);
    track.style.height = height;
  }
  const segment = el("span", { class: "el-range-span", "data-tone": tone });
  segment.style.left = `${left.toFixed(2)}%`;
  segment.style.width = `${width.toFixed(2)}%`;
  track.append(segment);

  const marks = Array.isArray(opts.marks) ? opts.marks : [];
  for (const mark of marks) {
    if (mark === null || mark === undefined) continue;
    const entry = typeof mark === "object" ? mark : { value: mark };
    const markValue = Number(entry.value !== undefined ? entry.value : entry.at !== undefined ? entry.at : entry.start);
    if (!Number.isFinite(markValue)) continue;
    const position = Math.max(0, Math.min(100, (markValue / max) * 100));
    const marker = el("span", {
      class: "el-range-mark",
      "data-tone": entry.tone ? toneName(entry.tone) : undefined,
      title: entry.title || entry.label || String(markValue),
      "aria-hidden": "true",
    });
    marker.style.left = `${position.toFixed(2)}%`;
    track.append(marker);
  }
  root.append(track);
  if (opts.label !== undefined) root.append(el("span", { class: "el-range-label" }, isNode(opts.label) ? opts.label : textOf(opts.label)));
  return root;
}

function actionToNode(action) {
  if (!action) return null;
  if (isNode(action)) return action;
  if (typeof action === "object" && action.label !== undefined) {
    return button(action.label, {
      variant: action.variant || "secondary",
      icon: action.icon,
      size: action.size,
      disabled: action.disabled,
      onClick: action.onClick,
      title: action.title,
      testId: action.testId,
    });
  }
  return null;
}

function appendActions(container, actions) {
  const list = Array.isArray(actions) ? actions : [actions];
  for (const action of list) {
    if (Array.isArray(action)) {
      appendActions(container, action);
      continue;
    }
    const node = actionToNode(action);
    if (node) container.append(node);
  }
}

export function emptyState(opts = {}) {
  const root = el("div", { class: cls("el-empty", opts.className), testId: opts.testId });
  root.append(el("div", { class: "el-empty-icon", "aria-hidden": "true" }, icon(opts.icon || "inbox", 24)));
  root.append(el("h3", { class: "el-empty-title" }, isNode(opts.title) ? opts.title : textOf(opts.title || "暂无数据")));
  const description = opts.description !== undefined ? opts.description : opts.body;
  if (description !== undefined && description !== null && description !== "") {
    root.append(el("div", { class: "el-empty-body el-empty-desc" }, isNode(description) ? description : textOf(description)));
  }
  if (opts.actions) {
    const actions = el("div", { class: "el-empty-actions" });
    appendActions(actions, opts.actions);
    if (actions.childElementCount > 0) root.append(actions);
  }
  return root;
}

export function loadingState(text = "加载中…") {
  return el(
    "div",
    { class: "el-state el-state--loading", role: "status", "aria-live": "polite" },
    spinnerEl(18),
    el("span", { class: "el-state-message el-state-text" }, isNode(text) ? text : textOf(text)),
  );
}

function errorMessageOf(error) {
  if (error === null || error === undefined) return "操作失败，请重试。";
  if (typeof error === "string") return error;
  if (isNode(error)) return error;
  if (error.message !== undefined && error.message !== null && error.message !== "") return String(error.message);
  if (error.error !== undefined && error.error !== null && error.error !== "") return String(error.error);
  return String(error);
}

export function errorState(error, onRetry) {
  const root = el("div", { class: "el-state el-state--error", role: "alert" });
  root.append(el("div", { class: "el-state-icon", "data-tone": "danger", "aria-hidden": "true" }, icon("alert-circle", 22)));
  root.append(el("h3", { class: "el-state-title" }, "加载失败"));
  const message = errorMessageOf(error);
  root.append(el("div", { class: "el-state-message el-state-desc" }, isNode(message) ? message : textOf(message)));
  if (typeof onRetry === "function") {
    root.append(
      el(
        "div",
        { class: "el-state-actions" },
        button("重试", { variant: "secondary", icon: "refresh", onClick: onRetry }),
      ),
    );
  }
  return root;
}

/* -------------------------------------------------------------------------- */
/* Toast                                                                      */
/* -------------------------------------------------------------------------- */

let toastHost = null;

function ensureToastHost() {
  if (!toastHost || !toastHost.isConnected) {
    toastHost = el("div", { class: "el-toasts", "aria-live": "polite", "aria-atomic": "false" });
    document.body.append(toastHost);
  }
  return toastHost;
}

function toneIcon(tone) {
  switch (toneName(tone)) {
    case "success":
      return "check-circle";
    case "warning":
      return "alert-triangle";
    case "danger":
      return "x-circle";
    case "disabled":
      return "power";
    case "accent":
      return "zap";
    default:
      return "info";
  }
}

export function toast(message, opts = {}) {
  if (typeof document === "undefined") return () => {};
  const config = typeof opts === "string" ? { tone: opts } : opts && typeof opts === "object" ? opts : {};
  const tone = toneName(config.tone || "info");
  const item = el("div", {
    class: cls("el-toast", `el-toast--${tone}`),
    "data-tone": tone,
    role: "status",
    testId: config.testId,
  });

  const iconWrap = el("span", { class: "el-toast-icon", "aria-hidden": "true" }, icon(toneIcon(tone), 16));
  const body = el("div", { class: "el-toast-content el-toast-body" });
  if (config.title !== undefined && config.title !== null && config.title !== "") {
    body.append(el("div", { class: "el-toast-title" }, isNode(config.title) ? config.title : textOf(config.title)));
  }
  if (message !== null && message !== undefined && message !== "") {
    const messageNode = el("div", { class: "el-toast-message" });
    if (isNode(message)) messageNode.append(message);
    else messageNode.textContent = String(message);
    body.append(messageNode);
  }

  let remove = () => {};
  const actions = el("div", { class: "el-toast-actions" });
  if (config.action) {
    if (isNode(config.action)) actions.append(config.action);
    else if (typeof config.action === "object" && config.action.label !== undefined) {
      const actionBtn = button(config.action.label, {
        variant: config.action.variant || "ghost",
        size: "sm",
        icon: config.action.icon,
        onClick: (event) => {
          if (typeof config.action.onClick === "function") config.action.onClick(event);
          if (config.action.close !== false) remove();
        },
      });
      actions.append(actionBtn);
    }
  }

  const close = iconButton("close", "关闭通知", () => remove(), { size: "sm", className: "el-toast-close" });
  if (actions.childElementCount > 0) body.append(actions);
  item.append(iconWrap, body, close);

  const host = ensureToastHost();
  host.append(item);
  while (host.childElementCount > 4) host.firstElementChild.remove();

  let removed = false;
  let timer = null;
  remove = () => {
    if (removed) return;
    removed = true;
    if (timer) clearTimeout(timer);
    item.classList.add("el-toast--leaving");
    setTimeout(() => item.remove(), 160);
  };

  const duration = config.duration === undefined ? (tone === "danger" || tone === "warning" ? 8000 : 4500) : Number(config.duration);
  if (Number.isFinite(duration) && duration > 0) timer = setTimeout(remove, duration);
  return remove;
}

/* -------------------------------------------------------------------------- */
/* 模态对话框                                                                 */
/* -------------------------------------------------------------------------- */

function collectFocusable(root) {
  return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter((node) => {
    if (node.hasAttribute("disabled") || node.getAttribute("aria-hidden") === "true") return false;
    if (node.hidden) return false;
    return true;
  });
}

function resolveInitialFocus(spec, root, fallback) {
  if (typeof spec === "function") {
    try {
      return spec(root) || fallback;
    } catch {
      return fallback;
    }
  }
  if (typeof spec === "string") return root.querySelector(spec) || fallback;
  if (isNode(spec)) return spec;
  return fallback;
}

export function openModal(opts = {}) {
  const titleId = uid("el-modal-title");
  const descId = uid("el-modal-desc");
  const tone = opts.tone ? toneName(opts.tone) : null;
  const dialog = el("dialog", {
    class: cls("el-modal", tone && `el-modal--${tone}`, opts.className),
    "aria-labelledby": opts.title !== undefined && opts.title !== null && opts.title !== "" ? titleId : undefined,
    "aria-label": opts.ariaLabel || (opts.title === undefined || opts.title === null || opts.title === "" ? "对话框" : undefined),
    "aria-describedby": opts.description ? descId : undefined,
    "data-tone": tone || undefined,
    testId: opts.testId,
  });
  const panel = el("div", { class: "el-modal-panel" });
  if (opts.width !== undefined && opts.width !== null && opts.width !== "") {
    const width = typeof opts.width === "number" ? `${opts.width}px` : String(opts.width);
    panel.style.width = `min(${width}, 92vw)`;
    panel.style.maxWidth = `min(${width}, 92vw)`;
    panel.style.setProperty("--el-modal-width", width);
  }

  const head = el("div", { class: "el-modal-head" });
  const heading = el("div", { class: "el-modal-heading" });
  if (opts.title !== undefined && opts.title !== null && opts.title !== "") {
    heading.append(el("h2", { class: "el-modal-title", id: titleId }, isNode(opts.title) ? opts.title : textOf(opts.title)));
  }
  if (opts.description !== undefined && opts.description !== null && opts.description !== "") {
    heading.append(
      el("div", { class: "el-modal-description el-modal-desc", id: descId }, isNode(opts.description) ? opts.description : textOf(opts.description)),
    );
  }
  const closeBtn = iconButton("close", "关闭对话框", () => handle.close(""), { size: "sm", className: "el-modal-close" });
  head.append(heading, closeBtn);

  const bodyEl = el("div", { class: "el-modal-body" });
  const content = opts.content;
  if (isNode(content)) bodyEl.append(content);
  else if (Array.isArray(content)) appendChildren(bodyEl, content);
  else if (content !== undefined && content !== null && content !== "") {
    bodyEl.append(el("p", { class: "el-modal-message el-modal-text" }, textOf(content)));
  }

  const footer = el("div", { class: "el-modal-foot" });
  const actions = Array.isArray(opts.actions) ? opts.actions : [];
  for (const action of actions) {
    if (!action) continue;
    if (isNode(action)) {
      footer.append(action);
      continue;
    }
    if (typeof action === "object" && action.label !== undefined) {
      footer.append(
        button(action.label, {
          variant: action.variant || "secondary",
          icon: action.icon,
          disabled: action.disabled,
          testId: action.testId,
          onClick: (event) => {
            if (typeof action.onClick === "function") action.onClick(handle, event);
            else handle.close(action.value === undefined ? "" : action.value);
          },
        }),
      );
    }
  }
  panel.append(head, bodyEl);
  if (footer.childElementCount > 0) panel.append(footer);
  dialog.append(panel);

  const previousFocus = typeof document !== "undefined" ? document.activeElement : null;
  const state = { closed: false };
  const closeOnScrim = opts.closeOnScrim !== false;
  let rAF = 0;

  function restoreFocus() {
    if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === "function") focusNode(previousFocus);
  }

  function finalize(value) {
    if (state.closed) return;
    state.closed = true;
    if (rAF && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rAF);
    if (dialog.isConnected) dialog.remove();
    restoreFocus();
    if (typeof opts.onClose === "function") {
      try {
        opts.onClose(value);
      } catch {
        /* 关闭回调异常不影响焦点归还 */
      }
    }
  }

  const handle = {
    element: dialog,
    body: bodyEl,
    footer,
    close(value) {
      if (state.closed) return;
      const result = value === undefined ? "" : String(value);
      if (dialog.open && typeof dialog.close === "function") {
        dialog.returnValue = result;
        dialog.close(result);
        // 原生 close 事件负责收尾；在极少数环境里事件同步缺失时兜底。
        if (!state.closed && !dialog.open) finalize(result);
        return;
      }
      finalize(result);
    },
  };

  closeBtn.addEventListener("click", () => handle.close(""));
  dialog.addEventListener("close", () => finalize(dialog.returnValue));
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    handle.close("cancel");
  });
  if (closeOnScrim) {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) handle.close("scrim");
    });
  }
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const list = collectFocusable(dialog);
    if (list.length === 0) {
      event.preventDefault();
      focusNode(dialog);
      return;
    }
    const first = list[0];
    const last = list[list.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === dialog || !dialog.contains(active))) {
      event.preventDefault();
      focusNode(last);
    } else if (!event.shiftKey && (active === last || active === dialog || !dialog.contains(active))) {
      event.preventDefault();
      focusNode(first);
    }
  });

  document.body.append(dialog);
  if (typeof dialog.showModal === "function") {
    try {
      dialog.showModal();
    } catch {
      dialog.setAttribute("open", "");
    }
  } else {
    dialog.setAttribute("open", "");
  }

  const fallbackFocus =
    bodyEl.querySelector("input:not([disabled]), select:not([disabled]), textarea:not([disabled])") ||
    footer.querySelector("button:not([disabled])") ||
    closeBtn ||
    panel;
  const applyFocus = () => {
    if (state.closed || !dialog.open) return;
    const target = resolveInitialFocus(opts.initialFocus, dialog, fallbackFocus);
    if (target) {
      if (!target.hasAttribute("tabindex") && target === panel) target.tabIndex = -1;
      focusNode(target);
    }
  };
  applyFocus();
  if (typeof requestAnimationFrame === "function") rAF = requestAnimationFrame(applyFocus);
  else rAF = 0;
  return handle;
}

export function confirmDialog(opts = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(Boolean(value));
    };

    const bodyEl = el("div", { class: "el-confirm el-modal-message" });
    const message = opts.message !== undefined ? opts.message : opts.description !== undefined ? opts.description : opts.body !== undefined ? opts.body : opts.content;
    if (isNode(message)) bodyEl.append(message);
    else if (Array.isArray(message)) appendChildren(bodyEl, message);
    else if (message !== undefined && message !== null && message !== "") {
      bodyEl.append(el("p", { class: "el-confirm-message" }, textOf(message)));
    }
    if (opts.details !== undefined && opts.details !== null && opts.details !== "") {
      const details = el("details", { class: "el-confirm-details" });
      details.append(el("summary", null, "详细信息"));
      const pre = el("pre", { class: "el-confirm-pre" });
      pre.textContent = typeof opts.details === "string" ? opts.details : (() => {
        try {
          return JSON.stringify(opts.details, null, 2);
        } catch {
          return String(opts.details);
        }
      })();
      details.append(pre);
      bodyEl.append(details);
    }

    const cancelBtn = button(opts.cancelLabel || "取消", { variant: "secondary", testId: opts.cancelTestId });
    const confirmBtn = button(opts.confirmLabel || "确认", {
      variant: opts.danger ? "danger" : "primary",
      icon: opts.confirmIcon,
      testId: opts.confirmTestId,
    });

    let handle = null;
    try {
      handle = openModal({
        title: opts.title || "确认操作",
        content: bodyEl,
        actions: [cancelBtn, confirmBtn],
        width: opts.width || 440,
        tone: opts.danger ? "danger" : opts.tone,
        testId: opts.testId,
        closeOnScrim: opts.closeOnScrim !== false,
        initialFocus: () => cancelBtn,
        onClose: () => finish(false),
      });
    } catch {
      finish(false);
      return;
    }

    cancelBtn.addEventListener("click", () => {
      finish(false);
      handle.close("cancel");
    });
    confirmBtn.addEventListener("click", () => {
      finish(true);
      handle.close("confirm");
    });
  });
}

/* -------------------------------------------------------------------------- */
/* 非模态抽屉                                                                 */
/* -------------------------------------------------------------------------- */

// 菜单是全局单例浮层：抽屉在 Escape 时需要避让已打开的菜单。
let activeMenu = null;

function appendContent(container, content) {
  if (content === null || content === undefined) return;
  if (isNode(content)) {
    container.append(content);
    return;
  }
  if (Array.isArray(content)) {
    for (const entry of content) appendContent(container, entry);
    return;
  }
  if (typeof content === "string" || typeof content === "number") {
    container.append(el("p", { class: "el-drawer-text" }, String(content)));
  }
}

export function slideOver(opts = {}) {
  const titleId = uid("el-drawer-title");
  const previousFocus = typeof document !== "undefined" ? document.activeElement : null;
  const state = { closed: false };
  const useScrim = opts.scrim === true;

  const side = opts.side === "left" ? "start" : "end";
  const root = el("div", {
    class: cls("el-drawer", `el-drawer--${side}`, useScrim && "el-drawer--scrim"),
    "data-side": side,
    "data-scrim": useScrim ? "true" : "false",
    testId: opts.testId,
  });
  const panel = el("aside", {
    class: "el-drawer-panel",
    role: "dialog",
    "aria-modal": useScrim ? "true" : "false",
    "aria-labelledby": opts.title !== undefined && opts.title !== null && opts.title !== "" ? titleId : undefined,
    "aria-label": opts.title === undefined || opts.title === null || opts.title === "" ? opts.ariaLabel || "详情" : undefined,
    tabindex: "-1",
  });
  if (opts.width !== undefined && opts.width !== null && opts.width !== "") {
    const width = typeof opts.width === "number" ? `${opts.width}px` : String(opts.width);
    panel.style.width = `min(${width}, 92vw)`;
    panel.style.maxWidth = `min(${width}, 92vw)`;
  }

  const head = el("div", { class: "el-drawer-head" });
  const heading = el("div", { class: "el-drawer-heading" });
  if (opts.title !== undefined && opts.title !== null && opts.title !== "") {
    heading.append(el("h2", { class: "el-drawer-title", id: titleId }, isNode(opts.title) ? opts.title : textOf(opts.title)));
  }
  if (opts.description !== undefined && opts.description !== null && opts.description !== "") {
    heading.append(el("p", { class: "el-drawer-subtitle el-drawer-desc" }, isNode(opts.description) ? opts.description : textOf(opts.description)));
  }
  const closeBtn = iconButton("close", "关闭详情", () => close("close"), { size: "sm", className: "el-drawer-close" });
  head.append(heading, closeBtn);

  const body = el("div", { class: "el-drawer-body" });
  appendContent(body, opts.content);

  const footer = el("div", { class: "el-drawer-foot" });
  if (opts.actions) appendActions(footer, opts.actions);

  panel.append(head, body);
  if (footer.childElementCount > 0) panel.append(footer);

  let scrim = null;
  if (useScrim) {
    scrim = el("div", { class: "el-drawer-scrim" });
    root.append(scrim);
  }
  root.append(panel);

  function onKeydown(event) {
    if (event.key === "Tab" && useScrim && !event.defaultPrevented) {
      // 模态滑出抽屉：把焦点约束在面板内（契约 §2.9）。
      if (typeof document.querySelector === "function" && document.querySelector("dialog.el-modal[open]")) return;
      const list = collectFocusable(panel).filter((node) => {
        if (typeof node.getClientRects === "function" && node.getClientRects().length === 0) return false;
        return true;
      });
      if (list.length === 0) {
        event.preventDefault();
        focusNode(panel);
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !panel.contains(active)) {
          event.preventDefault();
          focusNode(last);
        }
      } else if (active === last || !panel.contains(active)) {
        event.preventDefault();
        focusNode(first);
      }
      return;
    }
    if (event.key !== "Escape" || event.defaultPrevented) return;
    // 菜单或模态优先处理 Escape 时，不让底层抽屉被连带关闭。
    if (activeMenu) return;
    if (typeof document.querySelector === "function" && document.querySelector("dialog.el-modal[open]")) return;
    event.preventDefault();
    close("escape");
  }

  function close(reason) {
    if (state.closed) return;
    state.closed = true;
    document.removeEventListener("keydown", onKeydown, true);
    if (root.isConnected) root.remove();
    if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === "function") focusNode(previousFocus);
    if (typeof opts.onClose === "function") {
      try {
        opts.onClose(reason === undefined ? "close" : reason);
      } catch {
        /* 关闭回调异常不阻塞清理 */
      }
    }
  }

  if (scrim) scrim.addEventListener("click", () => close("scrim"));
  document.addEventListener("keydown", onKeydown, true);
  document.body.append(root);
  // style.css 的打开态选择器在个别版本中可能失配，显示层兜底保证非模态抽屉可见。
  root.classList.add("is-open");
  root.setAttribute("data-open", "true");
  root.style.position = "fixed";
  root.style.visibility = "visible";
  root.style.opacity = "1";
  root.style.background = "none";
  root.style.pointerEvents = useScrim ? "auto" : "none";

  const fallbackFocus = collectFocusable(panel)[0] || closeBtn || panel;
  const target = resolveInitialFocus(opts.initialFocus, panel, fallbackFocus);
  if (target) {
    if (target === panel && !panel.hasAttribute("tabindex")) panel.tabIndex = -1;
    focusNode(target);
  }

  const result = {
    element: root,
    panel,
    body,
    close,
    setContent(content) {
      body.replaceChildren();
      appendContent(body, content);
    },
  };
  root.drawer = result;
  return result;
}

/* -------------------------------------------------------------------------- */
/* 菜单按钮                                                                   */
/* -------------------------------------------------------------------------- */

function activeMenuItemNodes(popover) {
  return Array.from(popover.querySelectorAll('[role="menuitem"]')).filter(
    (node) => !node.disabled && node.getAttribute("aria-disabled") !== "true",
  );
}

function closeActiveMenu(restoreFocus = false) {
  const ctx = activeMenu;
  if (!ctx) return;
  activeMenu = null;
  ctx.detach();
  if (ctx.popover.isConnected) ctx.popover.remove();
  ctx.trigger.classList.remove("el-menu-button--open");
  ctx.trigger.setAttribute("aria-expanded", "false");
  if (restoreFocus && ctx.trigger.isConnected) focusNode(ctx.trigger);
}

function positionMenu(ctx) {
  const { trigger, popover, align } = ctx;
  popover.style.visibility = "hidden";
  const viewportWidth = window.innerWidth || 0;
  const viewportHeight = window.innerHeight || 0;
  popover.style.maxWidth = `${Math.max(160, viewportWidth - 16)}px`;
  popover.style.maxHeight = `${Math.max(120, viewportHeight - 16)}px`;
  popover.style.overflowY = "auto";
  const triggerRect = trigger.getBoundingClientRect();
  const popoverRect = popover.getBoundingClientRect();
  let left = triggerRect.left;
  if (align === "start") left = triggerRect.left;
  else if (align === "center") left = triggerRect.left + triggerRect.width / 2 - popoverRect.width / 2;
  else left = triggerRect.right - popoverRect.width;
  left = Math.max(8, Math.min(left, Math.max(8, viewportWidth - popoverRect.width - 8)));
  const spaceBelow = viewportHeight - triggerRect.bottom - 8;
  const openAbove = spaceBelow < popoverRect.height && triggerRect.top - 8 >= popoverRect.height;
  let top = openAbove ? triggerRect.top - popoverRect.height - 6 : triggerRect.bottom + 6;
  top = Math.max(8, Math.min(top, Math.max(8, viewportHeight - popoverRect.height - 8)));
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
  popover.style.visibility = "";
}

export function menuButton(opts = {}) {
  const items = Array.isArray(opts.items) ? opts.items : [];
  const label = opts.label || "更多操作";
  const iconName = opts.icon || "more";
  const showLabel = opts.showLabel === true || opts.iconOnly === false || !iconName;
  const menuId = uid("el-menu");
  const popover = el("div", {
    class: "el-menu",
    id: menuId,
    role: "menu",
    hidden: true,
    "aria-label": label,
    "aria-orientation": "vertical",
  });
  popover.style.position = "fixed";
  popover.style.zIndex = "1600";

  let ctx = null;

  function activateItem(item, event) {
    closeActiveMenu(true);
    if (typeof item.onSelect === "function") item.onSelect(item, event);
    else if (typeof item.onClick === "function") item.onClick(item, event);
  }

  for (const item of items) {
    if (!item) continue;
    if (item.divider) {
      popover.append(el("div", { class: "el-menu-divider", role: "separator" }));
      continue;
    }
    if (item.heading) {
      popover.append(el("div", { class: "el-menu-label", role: "presentation" }, textOf(item.heading)));
      continue;
    }
    if (item.href) {
      const link = el(
        "a",
        {
          class: cls("el-menu-item", item.danger && "el-menu-item--danger"),
          role: "menuitem",
          href: item.href,
          tabindex: "-1",
          target: item.external ? "_blank" : undefined,
          rel: item.external ? "noopener noreferrer" : undefined,
          testId: item.testId,
        },
        item.icon ? icon(item.icon, 15) : null,
        el("span", { class: "el-menu-item-label" }, textOf(item.label)),
        item.shortcut ? el("span", { class: "el-menu-item-shortcut el-mono" }, textOf(item.shortcut)) : null,
      );
      link.addEventListener("click", (event) => activateItem(item, event));
      popover.append(link);
      continue;
    }
    const btn = el(
      "button",
      {
        class: cls("el-menu-item", item.danger && "el-menu-item--danger"),
        type: "button",
        role: "menuitem",
        tabindex: "-1",
        disabled: Boolean(item.disabled),
        "aria-disabled": item.disabled ? "true" : undefined,
        title: item.title,
        testId: item.testId,
      },
      item.icon ? icon(item.icon, 15) : null,
      el("span", { class: "el-menu-item-label" }, textOf(item.label)),
      item.shortcut ? el("span", { class: "el-menu-item-shortcut el-mono" }, textOf(item.shortcut)) : null,
    );
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      activateItem(item, event);
    });
    popover.append(btn);
  }

  const trigger = button(showLabel ? label : "", {
    variant: opts.variant || "ghost",
    icon: iconName,
    iconOnly: !showLabel,
    size: opts.size,
    title: label,
    ariaLabel: label,
    disabled: opts.disabled,
    testId: opts.testId,
    className: "el-menu-button-trigger",
  });
  if (!showLabel) trigger.append(el("span", { class: "el-sr-only" }, textOf(label)));
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", menuId);

  function detach() {
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeydown, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("hashchange", onHashChange);
  }

  function onPointerDown(event) {
    if (!activeMenu || activeMenu.ctx !== ctx) return;
    const target = event.target;
    if (trigger.contains(target) || popover.contains(target)) return;
    closeActiveMenu(false);
  }

  function onKeydown(event) {
    if (!activeMenu || activeMenu.ctx !== ctx) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeActiveMenu(true);
      return;
    }
    if (event.key === "Tab") {
      closeActiveMenu(true);
    }
  }

  function onScroll(event) {
    if (!activeMenu || activeMenu.ctx !== ctx) return;
    const target = event.target;
    if (isNode(target) && popover.contains(target)) return;
    closeActiveMenu(false);
  }

  function onResize() {
    if (activeMenu && activeMenu.ctx === ctx) closeActiveMenu(false);
  }

  function onHashChange() {
    if (activeMenu && activeMenu.ctx === ctx) closeActiveMenu(false);
  }

  function attach() {
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeydown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("hashchange", onHashChange);
  }

  ctx = { trigger, popover, align: opts.align === "start" || opts.align === "center" ? opts.align : "end", attach, detach, ctx: null };
  ctx.ctx = ctx;

  function openMenu(focusEdge) {
    if (activeMenu && activeMenu.ctx !== ctx) closeActiveMenu(false);
    if (activeMenu && activeMenu.ctx === ctx) {
      closeActiveMenu(false);
      return;
    }
    document.body.append(popover);
    popover.hidden = false;
    trigger.classList.add("el-menu-button--open");
    trigger.setAttribute("aria-expanded", "true");
    positionMenu(ctx);
    activeMenu = ctx;
    attach();
    const nodes = activeMenuItemNodes(popover);
    if (nodes.length > 0) focusNode(focusEdge === "last" ? nodes[nodes.length - 1] : nodes[0]);
  }

  trigger.addEventListener("click", (event) => {
    event.stopPropagation();
    if (activeMenu && activeMenu.ctx === ctx) closeActiveMenu(false);
    else openMenu("first");
  });
  trigger.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (activeMenu && activeMenu.ctx === ctx) {
      const nodes = activeMenuItemNodes(popover);
      focusNode(event.key === "ArrowDown" ? nodes[0] : nodes[nodes.length - 1]);
      return;
    }
    openMenu(event.key === "ArrowUp" ? "last" : "first");
  });
  popover.addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      closeActiveMenu(true);
      return;
    }
    const nodes = activeMenuItemNodes(popover);
    if (nodes.length === 0) return;
    const index = nodes.indexOf(document.activeElement);
    let next = null;
    if (event.key === "ArrowDown") next = nodes[(index + 1) % nodes.length];
    else if (event.key === "ArrowUp") next = index <= 0 ? nodes[nodes.length - 1] : nodes[index - 1];
    else if (event.key === "Home") next = nodes[0];
    else if (event.key === "End") next = nodes[nodes.length - 1];
    if (!next) return;
    event.preventDefault();
    focusNode(next);
  });

  const root = el("div", { class: "el-menu-button" }, trigger);
  root.closeMenu = () => closeActiveMenu(false);
  return root;
}

/* -------------------------------------------------------------------------- */
/* 趋势图与迷你趋势                                                           */
/* -------------------------------------------------------------------------- */

const CHART_PALETTE = [
  "var(--godesk-accent)",
  "var(--godesk-warning)",
  "var(--godesk-info)",
  "var(--godesk-success)",
  "var(--godesk-danger)",
  "var(--godesk-muted)",
];

function chartColor(series, index) {
  const raw = series && typeof series.color === "string" ? series.color.trim() : "";
  if (raw.startsWith("var(--godesk-") || raw.startsWith("var(--el-")) return raw;
  const tones = {
    accent: "var(--godesk-accent)",
    primary: "var(--godesk-accent)",
    warning: "var(--godesk-warning)",
    info: "var(--godesk-info)",
    success: "var(--godesk-success)",
    danger: "var(--godesk-danger)",
    muted: "var(--godesk-muted)",
  };
  if (tones[raw]) return tones[raw];
  return CHART_PALETTE[index % CHART_PALETTE.length];
}

function sparkTone(tone) {
  const tones = {
    accent: "var(--godesk-accent)",
    primary: "var(--godesk-accent)",
    success: "var(--godesk-success)",
    warning: "var(--godesk-warning)",
    danger: "var(--godesk-danger)",
    info: "var(--godesk-info)",
    neutral: "var(--godesk-muted)",
    muted: "var(--godesk-muted)",
  };
  return tones[tone] || "var(--godesk-accent)";
}

function svgEl(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null) continue;
      node.setAttribute(key, String(value));
    }
  }
  return node;
}

function chartNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function defaultYFormat(value) {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  if (fmtNumberFn) {
    try {
      const result = fmtNumberFn(value, digits);
      if (result !== undefined && result !== null && result !== "") {
        const text = String(result);
        return text.includes(".") ? text.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : text;
      }
    } catch {
      /* 使用本地回退 */
    }
  }
  if (abs >= 1000) return value.toFixed(0);
  if (abs >= 10) return value.toFixed(1).replace(/\.0$/, "");
  return value.toFixed(2).replace(/\.?0+$/, "");
}

function roundCoord(value) {
  return Math.round(value * 100) / 100;
}

export function trendChart(opts = {}) {
  const root = el("div", {
    class: cls("el-chart", opts.className),
    testId: opts.testId,
  });
  const plot = el("div", {
    class: "el-chart-plot",
    tabindex: "0",
    role: "img",
    "aria-label": opts.ariaLabel || "趋势图",
  });
  const svg = svgEl("svg", { class: "el-chart-svg", width: "100%", height: String(Number(opts.height) || 170) });
  svg.style.display = "block";
  const empty = el("div", { class: "el-chart-empty", hidden: true }, "暂无数据");
  const tooltip = el("div", { class: "el-chart-tooltip", "aria-hidden": "true", hidden: true });
  plot.append(svg, empty, tooltip);
  const axis = el("div", { class: "el-chart-axis", style: { display: "flex", justifyContent: "space-between", gap: "8px" } });
  const legend = el("div", { class: "el-chart-legend" });
  const live = el("span", { class: "el-sr-only", role: "status", "aria-live": "polite" });
  root.append(plot, axis, legend, live);

  let height = Number(opts.height) > 0 ? Number(opts.height) : 170;
  let labels = Array.isArray(opts.labels) ? opts.labels.slice() : [];
  let series = Array.isArray(opts.series) ? opts.series.slice() : [];
  let cursor = null;
  let points = [];
  let crosshair = null;
  let dotNodes = [];
  let tooltipRows = [];
  let count = 0;
  let lastWidth = 0;
  let destroyed = false;
  let resizeObserver = null;
  let rafId = 0;

  plot.style.height = `${height}px`;
  svg.setAttribute("height", String(height));

  const formatX = typeof opts.xFormat === "function" ? opts.xFormat : (value, index) => (value === undefined || value === null ? String(index) : String(value));
  const formatY = typeof opts.yFormat === "function" ? opts.yFormat : defaultYFormat;

  function measureWidth() {
    const rect = plot.getBoundingClientRect();
    return Math.max(120, Math.round(rect.width || plot.clientWidth || 600));
  }

  function measureScale(width, values) {
    let min = Infinity;
    let max = -Infinity;
    for (const value of values) {
      if (value === null) continue;
      if (value < min) min = value;
      if (value > max) max = value;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      const emptyPad = { left: 4, right: 8, top: 12, bottom: 8 };
      return {
        pad: emptyPad,
        innerWidth: Math.max(1, width - emptyPad.left - emptyPad.right),
        innerHeight: Math.max(1, height - emptyPad.top - emptyPad.bottom),
        yMin: 0,
        yMax: 1,
        hasData: false,
      };
    }
    if (max - min < 1e-9) {
      const padding = Math.max(Math.abs(max) * 0.1, 1);
      min -= padding;
      max += padding;
    } else {
      const padding = (max - min) * 0.08;
      min -= padding;
      max += padding;
    }
    // 左侧 Y 轴刻度（最小/中值/最大）需要留白；按格式化后的字符数估算宽度。
    const tickTexts = [formatY(max), formatY((max + min) / 2), formatY(min)];
    let labelChars = 0;
    for (const text of tickTexts) labelChars = Math.max(labelChars, String(text).length);
    const padLeft = Math.max(32, Math.min(92, Math.ceil(labelChars * 7) + 12));
    const pad = { left: padLeft, right: 8, top: 12, bottom: 8 };
    const innerWidth = Math.max(1, width - pad.left - pad.right);
    const innerHeight = Math.max(1, height - pad.top - pad.bottom);
    return { pad, innerWidth, innerHeight, yMin: min, yMax: max, hasData: true };
  }

  function buildLine(pointsList, xFor, yFor) {
    let d = "";
    let open = false;
    for (const point of pointsList) {
      if (!point) {
        open = false;
        continue;
      }
      const command = open ? "L" : "M";
      d += `${command} ${roundCoord(xFor(point.index))} ${roundCoord(yFor(point.value))} `;
      open = true;
    }
    return d.trim();
  }

  function buildArea(pointsList, xFor, yFor, bottom) {
    let d = "";
    let segment = [];
    const flush = () => {
      if (segment.length === 0) return;
      if (segment.length === 1) {
        const single = segment[0];
        d += `M ${roundCoord(xFor(single.index))} ${roundCoord(bottom)} L ${roundCoord(xFor(single.index))} ${roundCoord(yFor(single.value))} L ${roundCoord(xFor(single.index))} ${roundCoord(bottom)} Z `;
      } else {
        d += `M ${roundCoord(xFor(segment[0].index))} ${roundCoord(bottom)} L `;
        d += segment.map((point) => `${roundCoord(xFor(point.index))} ${roundCoord(yFor(point.value))}`).join(" L ");
        d += ` L ${roundCoord(xFor(segment[segment.length - 1].index))} ${roundCoord(bottom)} Z `;
      }
      segment = [];
    };
    for (const point of pointsList) {
      if (!point) {
        flush();
        continue;
      }
      segment.push(point);
    }
    flush();
    return d.trim();
  }

  function draw() {
    if (destroyed) return;
    const width = measureWidth();
    lastWidth = width;
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("height", String(height));
    svg.replaceChildren();

    const normalizedSeries = series.map((entry, index) => ({
      id: entry && entry.id !== undefined ? entry.id : `series-${index}`,
      label: entry && entry.label !== undefined ? entry.label : entry && entry.id !== undefined ? entry.id : `系列 ${index + 1}`,
      color: chartColor(entry || {}, index),
      values: entry && Array.isArray(entry.values) ? entry.values : [],
    }));
    count = Math.max(labels.length, ...normalizedSeries.map((entry) => entry.values.length), 1);
    if (labels.length === 0 && count > 0) {
      labels = Array.from({ length: count }, (_, index) => `#${index + 1}`);
    }

    const allValues = [];
    for (const entry of normalizedSeries) {
      for (let index = 0; index < count; index += 1) {
        const value = chartNumber(entry.values[index]);
        if (value !== null) allValues.push(value);
      }
    }
    const scale = measureScale(width, allValues);
    const { pad, innerWidth, innerHeight, yMin, yMax } = scale;
    const bottom = pad.top + innerHeight;
    const xFor = (index) => (count <= 1 ? pad.left + innerWidth / 2 : pad.left + (index / (count - 1)) * innerWidth);
    const yFor = (value) => pad.top + (1 - (value - yMin) / Math.max(1e-9, yMax - yMin)) * innerHeight;

    const colors = normalizedSeries.map((entry) => entry.color);
    let areaIndex = -1;
    normalizedSeries.forEach((entry, index) => {
      if (areaIndex === -1 && entry.values.some((value) => chartNumber(value) !== null)) areaIndex = index;
    });
    const areaColor = areaIndex >= 0 ? colors[areaIndex] : colors[0] || "var(--godesk-accent)";
    if (scale.hasData) {
      const defs = svgEl("defs");
      const gradientId = uid("el-chart-grad");
      const gradient = svgEl("linearGradient", { id: gradientId, x1: "0", y1: "0", x2: "0", y2: "1" });
      const stopTop = svgEl("stop", { offset: "0%", "stop-opacity": "0.26" });
      stopTop.style.setProperty("stop-color", areaColor);
      const stopBottom = svgEl("stop", { offset: "100%", "stop-opacity": "0" });
      stopBottom.style.setProperty("stop-color", areaColor);
      gradient.append(stopTop, stopBottom);
      defs.append(gradient);
      svg.append(defs);

      const gridGroup = svgEl("g", { class: "el-chart-grid-group" });
      for (let index = 0; index <= 4; index += 1) {
        const y = pad.top + (innerHeight / 4) * index;
        const line = svgEl("line", {
          class: "el-chart-grid",
          x1: pad.left,
          y1: roundCoord(y),
          x2: pad.left + innerWidth,
          y2: roundCoord(y),
          "vector-effect": "non-scaling-stroke",
        });
        line.style.setProperty("stroke", "color-mix(in srgb, var(--godesk-fg) 8%, transparent)");
        line.style.setProperty("stroke-width", "1");
        gridGroup.append(line);
        // 顶部 / 中值 / 底部三档 Y 轴刻度，与网格线共享同一刻度位置。
        if (index === 0 || index === 2 || index === 4) {
          const tickValue = index === 0 ? yMax : index === 2 ? (yMax + yMin) / 2 : yMin;
          const tick = svgEl("text", {
            class: "el-chart-y-tick",
            x: roundCoord(pad.left - 6),
            y: roundCoord(y),
            "text-anchor": "end",
            "dominant-baseline": "middle",
          });
          tick.textContent = String(formatY(tickValue));
          gridGroup.append(tick);
        }
      }
      svg.append(gridGroup);

      points = normalizedSeries.map((entry) => {
        const list = [];
        for (let index = 0; index < count; index += 1) {
          const value = chartNumber(entry.values[index]);
          list.push(value === null ? null : { index, value });
        }
        return list;
      });

      if (areaIndex >= 0 && points[areaIndex]) {
        const areaPath = buildArea(points[areaIndex], xFor, yFor, bottom);
        if (areaPath) {
          const area = svgEl("path", { class: "el-chart-area", d: areaPath, "fill-rule": "nonzero" });
          area.setAttribute("fill", `url(#${gradientId})`);
          area.style.setProperty("fill", `url(#${gradientId})`);
          area.setAttribute("stroke", "none");
          svg.append(area);
        }
      }

      points.forEach((list, index) => {
        const d = buildLine(list, xFor, yFor);
        if (d) {
          const line = svgEl("path", { class: cls("el-chart-line", `el-chart-series-${index + 1}`), d, fill: "none", "vector-effect": "non-scaling-stroke", "stroke-width": "2", "stroke-linejoin": "round", "stroke-linecap": "round" });
          line.style.setProperty("stroke", colors[index] || CHART_PALETTE[index % CHART_PALETTE.length]);
          svg.append(line);
        }
      });

      crosshair = svgEl("line", {
        class: "el-chart-cursor el-chart-crosshair",
        x1: 0,
        y1: pad.top,
        x2: 0,
        y2: bottom,
        "vector-effect": "non-scaling-stroke",
      });
      crosshair.style.setProperty("stroke", "var(--godesk-border)");
      crosshair.style.setProperty("stroke-width", "1");
      crosshair.style.display = "none";
      svg.append(crosshair);

      const dotsGroup = svgEl("g", { class: "el-chart-dots" });
      dotNodes = points.map((_, index) => {
        const dot = svgEl("circle", { class: "el-chart-dot", r: "3.5", cx: 0, cy: 0 });
        dot.style.setProperty("fill", colors[index] || CHART_PALETTE[index % CHART_PALETTE.length]);
        dot.style.setProperty("stroke", "var(--godesk-surface)");
        dot.style.setProperty("stroke-width", "1.5");
        dot.style.display = "none";
        dotsGroup.append(dot);
        return dot;
      });
      svg.append(dotsGroup);
      svg.style.display = "block";
      empty.hidden = true;
    } else {
      points = [];
      crosshair = null;
      dotNodes = [];
      svg.style.display = "none";
      empty.hidden = false;
    }

    // 图例与浮标内容随数据重建，全部文本走 textContent。
    legend.replaceChildren();
    normalizedSeries.forEach((entry, index) => {
      const item = el("div", { class: "el-chart-legend-item" });
      const swatch = el("span", { class: "el-chart-legend-swatch el-chart-swatch", "data-series": String(index + 1), "aria-hidden": "true" });
      swatch.style.setProperty("background", colors[index] || CHART_PALETTE[index % CHART_PALETTE.length]);
      item.append(swatch, el("span", { class: "el-chart-legend-label" }, textOf(entry.label)));
      legend.append(item);
    });

    tooltip.replaceChildren();
    tooltipRows = [];
    if (scale.hasData) {
      const time = el("div", { class: "el-chart-tooltip-time" });
      tooltip.append(time);
      normalizedSeries.forEach((entry, index) => {
        const row = el("div", { class: "el-chart-tooltip-row" });
        const swatch = el("span", { class: "el-chart-legend-swatch el-chart-swatch", "aria-hidden": "true" });
        swatch.style.setProperty("background", colors[index] || CHART_PALETTE[index % CHART_PALETTE.length]);
        const value = el("span", { class: "el-chart-tooltip-value el-mono" }, "—");
        row.append(swatch, el("span", { class: "el-chart-tooltip-label" }, textOf(entry.label)), value);
        tooltip.append(row);
        tooltipRows.push({ valueNode: value, index });
      });
    }

    axis.replaceChildren();
    if (labels.length > 0 && scale.hasData) {
      const indexes = count <= 2 ? [0, count - 1] : [0, Math.floor((count - 1) / 2), count - 1];
      const unique = indexes.filter((value, index) => indexes.indexOf(value) === index);
      for (const index of unique) {
        axis.append(el("span", { class: "el-chart-axis-label" }, formatX(labels[index], index)));
      }
    }

    const label = opts.ariaLabel || "趋势图";
    if (scale.hasData) {
      plot.setAttribute("aria-label", `${label}，共 ${count} 个数据点。使用左右方向键查看数值。`);
      root.setAttribute("aria-label", `${label}，共 ${count} 个数据点`);
    } else {
      plot.setAttribute("aria-label", `${label}，暂无数据`);
      root.setAttribute("aria-label", `${label}，暂无数据`);
      tooltip.hidden = true;
      live.textContent = "";
      cursor = null;
    }

    // 保存几何信息供指针与键盘复用；必须在 showCursor 之前完成。
    draw.xFor = xFor;
    draw.yFor = yFor;
    draw.pad = pad;
    draw.bottom = bottom;

    if (scale.hasData && cursor !== null) showCursor(cursor);
    else {
      if (crosshair) crosshair.style.display = "none";
      for (const dot of dotNodes) dot.style.display = "none";
      tooltip.hidden = true;
    }
  }

  function valueAt(seriesIndex, index) {
    const list = points[seriesIndex];
    if (!list || index < 0 || index >= list.length) return null;
    return list[index];
  }

  function showCursor(index) {
    if (!crosshair || points.length === 0) return;
    const bounded = Math.max(0, Math.min(count - 1, index));
    cursor = bounded;
    const x = draw.xFor(bounded);
    crosshair.setAttribute("x1", String(roundCoord(x)));
    crosshair.setAttribute("x2", String(roundCoord(x)));
    crosshair.style.display = "block";
    dotNodes.forEach((dot, seriesIndex) => {
      const point = valueAt(seriesIndex, bounded);
      if (!point) {
        dot.style.display = "none";
        return;
      }
      dot.setAttribute("cx", String(roundCoord(x)));
      dot.setAttribute("cy", String(roundCoord(draw.yFor(point.value))));
      dot.style.display = "block";
    });

    const timeNode = tooltip.querySelector(".el-chart-tooltip-time");
    if (timeNode) timeNode.textContent = formatX(labels[bounded], bounded);
    const parts = [];
    for (const row of tooltipRows) {
      const point = valueAt(row.index, bounded);
      row.valueNode.textContent = point ? formatY(point.value) : "—";
      if (point) parts.push(`${textOf(series[row.index] && series[row.index].label !== undefined ? series[row.index].label : row.index + 1)} ${formatY(point.value)}`);
    }
    tooltip.hidden = false;
    positionTooltip(x);
    live.textContent = `${formatX(labels[bounded], bounded)}：${parts.join("；")}`;
  }

  function positionTooltip(x) {
    const rect = plot.getBoundingClientRect();
    if (!rect.width) return;
    const px = (x / Math.max(1, lastWidth)) * rect.width;
    const tipWidth = tooltip.offsetWidth || 160;
    const left = Math.max(4, Math.min(px + 12, Math.max(4, rect.width - tipWidth - 4)));
    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = "8px";
  }

  function hideCursor() {
    cursor = null;
    if (crosshair) crosshair.style.display = "none";
    for (const dot of dotNodes) dot.style.display = "none";
    tooltip.hidden = true;
    live.textContent = "";
  }

  function onPointerMove(event) {
    if (points.length === 0) return;
    const rect = plot.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    showCursor(Math.round(ratio * Math.max(0, count - 1)));
  }

  function onPointerLeave() {
    hideCursor();
  }

  function onKeydown(event) {
    if (points.length === 0) return;
    let next = null;
    if (event.key === "ArrowRight") next = cursor === null ? 0 : cursor + 1;
    else if (event.key === "ArrowLeft") next = cursor === null ? count - 1 : cursor - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = count - 1;
    else if (event.key === "Escape") {
      hideCursor();
      return;
    } else {
      return;
    }
    event.preventDefault();
    showCursor(next);
  }

  function onFocus() {
    if (points.length === 0) return;
    if (cursor === null) showCursor(count - 1);
  }

  function onBlur() {
    hideCursor();
  }

  plot.addEventListener("pointermove", onPointerMove);
  plot.addEventListener("pointerleave", onPointerLeave);
  plot.addEventListener("pointercancel", onPointerLeave);
  plot.addEventListener("keydown", onKeydown);
  plot.addEventListener("focus", onFocus);
  plot.addEventListener("blur", onBlur);

  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      if (destroyed) return;
      const width = Math.round(plot.clientWidth || 0);
      if (!width || width === lastWidth) return;
      if (rafId) return;
      rafId = typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(() => {
            rafId = 0;
            if (!destroyed) draw();
          })
        : setTimeout(() => {
            rafId = 0;
            if (!destroyed) draw();
          }, 0);
    });
    resizeObserver.observe(plot);
  }

  draw();

  return {
    element: root,
    update(data) {
      if (destroyed || !data || typeof data !== "object") return;
      if (Array.isArray(data.series)) series = data.series.slice();
      if (Array.isArray(data.labels)) labels = data.labels.slice();
      if (data.height !== undefined && Number(data.height) > 0) {
        height = Number(data.height);
        plot.style.height = `${height}px`;
        svg.setAttribute("height", String(height));
      }
      draw();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (rafId) {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
        else clearTimeout(rafId);
        rafId = 0;
      }
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      plot.removeEventListener("pointermove", onPointerMove);
      plot.removeEventListener("pointerleave", onPointerLeave);
      plot.removeEventListener("pointercancel", onPointerLeave);
      plot.removeEventListener("keydown", onKeydown);
      plot.removeEventListener("focus", onFocus);
      plot.removeEventListener("blur", onBlur);
      cursor = null;
      points = [];
    },
  };
}

export function sparkline(values, opts = {}) {
  const list = Array.isArray(values) ? values.map(chartNumber) : [];
  const finite = list.filter((value) => value !== null);
  const height = Number(opts.height) > 0 ? Number(opts.height) : 32;
  const color = sparkTone(opts.tone || "accent");
  const svg = svgEl("svg", {
    class: cls("el-chart", "el-sparkline", opts.className),
    viewBox: `0 0 100 ${height}`,
    preserveAspectRatio: "none",
    width: "100%",
    height: String(height),
    role: "img",
    "aria-label": opts.ariaLabel || (finite.length > 0 ? `迷你趋势，最新 ${defaultYFormat(finite[finite.length - 1])}` : "迷你趋势，暂无数据"),
  });
  if (opts.testId) svg.setAttribute("data-testid", String(opts.testId));
  svg.style.display = "block";
  if (finite.length === 0) return svg;

  let min = Math.min(...finite);
  let max = Math.max(...finite);
  if (max - min < 1e-9) {
    const padding = Math.max(Math.abs(max) * 0.1, 1);
    min -= padding;
    max += padding;
  }
  const padX = 1.5;
  const padY = 3;
  const innerH = Math.max(1, height - padY * 2);
  const xFor = (index) => (list.length <= 1 ? 50 : padX + (index / (list.length - 1)) * (100 - padX * 2));
  const yFor = (value) => padY + (1 - (value - min) / Math.max(1e-9, max - min)) * innerH;

  const segments = [];
  let current = [];
  list.forEach((value, index) => {
    if (value === null) {
      if (current.length > 0) segments.push(current);
      current = [];
      return;
    }
    current.push({ x: roundCoord(xFor(index)), y: roundCoord(yFor(value)) });
  });
  if (current.length > 0) segments.push(current);

  for (const segment of segments) {
    if (segment.length === 0) continue;
    const points = segment.length === 1
      ? `${segment[0].x} ${segment[0].y} ${segment[0].x + 0.01} ${segment[0].y}`
      : segment.map((point) => `${point.x} ${point.y}`).join(" ");
    const line = svgEl("polyline", {
      class: "el-sparkline-line",
      points,
      fill: "none",
      "vector-effect": "non-scaling-stroke",
      "stroke-width": String(opts.strokeWidth || 1.5),
      "stroke-linejoin": "round",
      "stroke-linecap": "round",
    });
    line.style.setProperty("stroke", color);
    svg.append(line);
  }
  if (opts.fill !== false) {
    for (const segment of segments) {
      if (segment.length < 2) continue;
      const area = svgEl("path", {
        class: "el-sparkline-area",
        d: `M ${segment[0].x} ${height} L ${segment.map((point) => `${point.x} ${point.y}`).join(" L ")} L ${segment[segment.length - 1].x} ${height} Z`,
        stroke: "none",
      });
      area.style.setProperty("fill", `color-mix(in srgb, ${color} 16%, transparent)`);
      svg.prepend(area);
    }
  }
  return svg;
}

/* -------------------------------------------------------------------------- */
/* 代码、JSON、Hex 与 AST                                                     */
/* -------------------------------------------------------------------------- */

export function codeBlock(text, opts = {}) {
  const root = el("div", { class: cls("el-code", opts.className), testId: opts.testId });
  const copyable = opts.copyable === true;
  if (opts.title !== undefined || copyable) {
    const head = el("div", { class: "el-code-head" });
    if (opts.title !== undefined && opts.title !== null && opts.title !== "") {
      head.append(el("span", { class: "el-code-title" }, isNode(opts.title) ? opts.title : textOf(opts.title)));
    } else {
      head.append(el("span", { class: "el-code-title" }, ""));
    }
    if (copyable) {
      const raw = isNode(text) ? "" : textOf(text);
      const actions = el("div", { class: "el-code-actions" });
      actions.append(iconButton("copy", opts.copyLabel || "复制", () => copyText(raw), { size: "sm" }));
      head.append(actions);
    }
    root.append(head);
  }
  const pre = el("pre", { class: "el-code-body el-code-pre" });
  if (opts.maxHeight !== undefined && opts.maxHeight !== null && opts.maxHeight !== "") {
    pre.style.maxHeight = typeof opts.maxHeight === "number" ? `${opts.maxHeight}px` : String(opts.maxHeight);
    pre.style.overflow = "auto";
  }
  const code = el("code", { class: "el-mono" });
  if (isNode(text)) code.append(text);
  else code.textContent = textOf(text);
  pre.append(code);
  root.append(pre);
  return root;
}

export function jsonBlock(value, opts = {}) {
  let text;
  try {
    text = JSON.stringify(value, (key, entry) => (typeof entry === "bigint" ? entry.toString() : entry), 2);
  } catch {
    text = "[数据无法序列化]";
  }
  if (text === undefined) text = "null";
  return codeBlock(text, {
    ...opts,
    title: opts.title === undefined ? "JSON" : opts.title,
    copyable: opts.copyable !== false,
    className: cls("el-json", opts.className),
  });
}

export function hexBlock(hex, opts = {}) {
  const display = formatHex(hex);
  return codeBlock(display, {
    ...opts,
    title: opts.title === undefined ? "HEX" : opts.title,
    copyable: opts.copyable !== false,
    className: cls("el-hex", opts.className),
  });
}

export function astTree(node, opts = {}) {
  const root = el("div", { class: cls("el-ast", opts.className), testId: opts.testId });
  const seen = new WeakSet();
  const maxDepth = Number.isFinite(Number(opts.maxDepth)) ? Number(opts.maxDepth) : 40;
  const defaultOpen = opts.expanded !== false;

  function primitiveText(value) {
    if (value === null) return "null";
    if (value === undefined) return "—";
    if (typeof value === "string") return value.length > 80 ? `${value.slice(0, 77)}…` : value;
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
    return "";
  }

  function detailOf(value) {
    const parts = [];
    const fields = ["name", "value", "op", "operator", "text", "literal", "raw"];
    for (const field of fields) {
      if (value && value[field] !== undefined && value[field] !== null && typeof value[field] !== "object") {
        const text = primitiveText(value[field]);
        if (parts.indexOf(text) === -1) parts.push(text);
      }
    }
    return parts.join(" · ");
  }

  function childEntries(value) {
    if (Array.isArray(value)) return value.map((entry, index) => [String(index), entry]);
    const entries = [];
    const used = new Set(["type", "kind", "name", "value", "op", "operator", "text", "literal", "raw"]);
    const preferred = ["children", "body", "statements", "args", "arguments", "params", "elements", "fields", "items"];
    for (const key of preferred) {
      if (Array.isArray(value[key]) && value[key].length > 0) {
        entries.push([key, value[key]]);
        used.add(key);
      } else if (value[key] && typeof value[key] === "object" && !Array.isArray(value[key])) {
        entries.push([key, value[key]]);
        used.add(key);
      }
    }
    for (const [key, entry] of Object.entries(value)) {
      if (used.has(key)) continue;
      if (entry && typeof entry === "object") entries.push([key, entry]);
    }
    return entries;
  }

  function branchTitle(value, key) {
    if (Array.isArray(value)) return key !== undefined ? `${key} [${value.length}]` : `[${value.length}]`;
    const type = value && (value.type || value.kind || value.nodeType || value.name || value.label);
    if (type !== undefined && type !== null && type !== "") return String(type);
    return key !== undefined ? String(key) : "节点";
  }

  function buildItem(value, key, depth) {
    const li = el("li", { class: "el-ast-node", role: "treeitem" });
    if (depth > maxDepth) {
      li.append(el("span", { class: "el-ast-detail el-ast-muted" }, "…（超出深度限制）"));
      return li;
    }
    if (value === null || typeof value !== "object") {
      const row = el("div", { class: "el-ast-row" });
      row.append(el("span", { class: "el-ast-key" }, key === undefined ? "值" : String(key)));
      row.append(el("span", { class: "el-ast-detail el-ast-value el-mono" }, primitiveText(value)));
      li.append(row);
      return li;
    }
    if (seen.has(value)) {
      const row = el("div", { class: "el-ast-row" });
      row.append(el("span", { class: "el-ast-type el-ast-op" }, branchTitle(value, key)));
      row.append(el("span", { class: "el-ast-detail el-ast-muted" }, "循环引用"));
      li.append(row);
      return li;
    }
    seen.add(value);

    const entries = childEntries(value);
    const row = el("div", { class: "el-ast-row" });
    let expanded = defaultOpen;
    let childWrap = null;

    if (entries.length > 0) {
      const toggle = el("button", {
        class: "el-ast-toggle",
        type: "button",
        "aria-expanded": expanded ? "true" : "false",
        "aria-label": expanded ? "折叠节点" : "展开节点",
      });
      toggle.append(icon(expanded ? "chevron-down" : "chevron-right", 13));
      toggle.addEventListener("click", () => {
        expanded = !expanded;
        toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
        toggle.setAttribute("aria-label", expanded ? "折叠节点" : "展开节点");
        toggle.replaceChildren(icon(expanded ? "chevron-down" : "chevron-right", 13));
        if (childWrap) childWrap.hidden = !expanded;
        li.setAttribute("aria-expanded", expanded ? "true" : "false");
      });
      row.append(toggle);
    } else {
      row.append(el("span", { class: "el-ast-toggle el-ast-toggle--empty el-ast-muted", "aria-hidden": "true" }, icon("circle", 8)));
    }

    row.append(el("span", { class: "el-ast-type el-ast-op" }, branchTitle(value, key)));
    const detail = detailOf(value);
    if (detail) row.append(el("span", { class: "el-ast-detail el-ast-value el-mono" }, detail));
    li.append(row);

    if (entries.length > 0) {
      li.setAttribute("aria-expanded", expanded ? "true" : "false");
      childWrap = el("ul", { class: "el-ast-list el-ast-children", role: "group" });
      childWrap.hidden = !expanded;
      for (const [childKey, childValue] of entries) childWrap.append(buildItem(childValue, childKey, depth + 1));
      li.append(childWrap);
    }
    return li;
  }

  const list = el("ul", { class: "el-ast-list", role: "tree", "aria-label": opts.ariaLabel || "语法树" });
  list.append(buildItem(node, undefined, 0));
  root.append(list);
  return root;
}

/* -------------------------------------------------------------------------- */
/* 帮助、横幅与复制                                                           */
/* -------------------------------------------------------------------------- */

export function helpTip(text, label) {
  const tipId = uid("el-help-tip");
  const accessibleLabel = label ? String(label) : "帮助";
  const root = el("span", { class: "el-help" });
  const trigger = el("button", {
    class: "el-help-trigger",
    type: "button",
    "aria-label": label ? `帮助：${accessibleLabel}` : "帮助",
    "aria-describedby": tipId,
    "aria-expanded": "false",
    title: typeof text === "string" ? text : accessibleLabel,
  });
  trigger.append(icon("help-circle", 14));
  const tip = el("span", { class: "el-help-tip", id: tipId, role: "tooltip", hidden: true });
  if (isNode(text)) tip.append(text);
  else tip.textContent = textOf(text);

  function show() {
    tip.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    root.classList.add("el-help--open");
  }
  function hide() {
    tip.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    root.classList.remove("el-help--open");
  }
  trigger.addEventListener("mouseenter", show);
  trigger.addEventListener("mouseleave", hide);
  trigger.addEventListener("focus", show);
  trigger.addEventListener("blur", hide);
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      hide();
      event.stopPropagation();
    }
  });
  root.append(trigger, tip);
  return root;
}

export function banner(opts = {}) {
  const tone = toneName(opts.tone || "info");
  const root = el("div", {
    class: cls("el-banner", `el-banner--${tone}`, opts.className),
    "data-tone": tone,
    role: tone === "danger" || tone === "warning" ? "alert" : "status",
    testId: opts.testId,
  });
  root.append(el("span", { class: "el-banner-icon", "aria-hidden": "true" }, icon(opts.icon || toneIcon(tone), 18)));
  const content = el("div", { class: "el-banner-content" });
  if (opts.title !== undefined && opts.title !== null && opts.title !== "") {
    content.append(el("div", { class: "el-banner-title" }, isNode(opts.title) ? opts.title : textOf(opts.title)));
  }
  if (opts.message !== undefined && opts.message !== null && opts.message !== "") {
    content.append(el("div", { class: "el-banner-message" }, isNode(opts.message) ? opts.message : textOf(opts.message)));
  }
  root.append(content);
  if (opts.actions) {
    const actions = el("div", { class: "el-banner-actions" });
    appendActions(actions, opts.actions);
    if (actions.childElementCount > 0) root.append(actions);
  }
  return root;
}

async function writeClipboard(value) {
  const text = textOf(value);
  if (typeof navigator !== "undefined" && navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* 回退到旧版复制路径 */
    }
  }
  try {
    const proxy = el("textarea", { readonly: true, "aria-hidden": "true", tabindex: "-1" });
    proxy.value = text;
    proxy.style.position = "fixed";
    proxy.style.top = "-9999px";
    proxy.style.opacity = "0";
    document.body.append(proxy);
    proxy.select();
    const ok = typeof document.execCommand === "function" ? document.execCommand("copy") : false;
    proxy.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

export async function copyText(text) {
  const ok = await writeClipboard(text);
  if (ok) toast("已复制到剪贴板", { tone: "success" });
  else toast("复制失败，请手动选择文本", { tone: "danger" });
  return ok;
}
