/**
 * web/app.js — EdgeLink 工作台壳层（第一阶段）。
 *
 * 职责：
 *  - 顶部服务状态栏、左侧分组导航、全局异常横幅、全局草稿抽屉。
 *  - Hash 路由（#/name?query）与视图挂载/销毁；挂载令牌防止异步竞态。
 *  - 容器断点（#app 内联宽度）经 ResizeObserver 写入 data-bp 并广播。
 *  - 主题菜单（setThemePreference）与 GoDesk 宿主同步状态展示。
 *  - 草稿校验 / Diff / 发布 / 版本历史 / 回滚 / 409 冲突合并。
 *
 * 约束：原生 ES Modules；不使用任何远程资源；所有动态文本经 textContent；
 * 类名统一 el- 前缀；除左侧主导航激活项外不引入任何左侧竖条。
 */

import { dataClient } from "./services/data-client.js";
import {
  el,
  icon,
  button,
  iconButton,
  badge,
  tabs,
  banner,
  toast,
  openModal,
  confirmDialog,
  menuButton,
  errorState,
  loadingState,
  kvList,
  table,
  progressBar,
  jsonBlock,
  setBusy,
} from "./components.js";
import {
  fmtInt,
  fmtFloat,
  fmtDateTime,
  fmtRelative,
  fmtUptime,
  fmtValue,
} from "./format.js";
import {
  initThemeSync,
  getAppearance,
  setThemePreference,
  subscribeAppearance,
  THEME_OPTIONS,
} from "./theme.js";
import * as overviewView from "./views/overview.js";
import * as devicesView from "./views/devices.js";
import * as templatesView from "./views/templates.js";
import * as rulesView from "./views/rules.js";
import * as dataView from "./views/data.js";
import * as forwardingView from "./views/forwarding.js";
import * as slaveView from "./views/slave.js";
import * as diagnosticsView from "./views/diagnostics.js";
import * as settingsView from "./views/settings.js";

/* -------------------------------------------------------------------------- */
/* 路由与导航常量                                                              */
/* -------------------------------------------------------------------------- */

const ROUTES = Object.freeze({
  overview: { title: "运行概览" },
  devices: { title: "设备管理" },
  templates: { title: "设备模板" },
  rules: { title: "规则编排" },
  data: { title: "数据管理" },
  forwarding: { title: "数据转发" },
  slave: { title: "从站映射" },
  diagnostics: { title: "通信诊断" },
  settings: { title: "系统设置" },
});

const VIEW_MODULES = Object.freeze({
  overview: overviewView,
  devices: devicesView,
  templates: templatesView,
  rules: rulesView,
  data: dataView,
  forwarding: forwardingView,
  slave: slaveView,
  diagnostics: diagnosticsView,
  settings: settingsView,
});

const NAV_GROUPS = Object.freeze([
  {
    title: "监控与资产",
    items: [
      { name: "overview", label: "运行概览", icon: "overview" },
      { name: "devices", label: "设备管理", icon: "devices" },
      { name: "templates", label: "设备模板", icon: "layers" },
    ],
  },
  {
    title: "逻辑与数据",
    items: [
      { name: "rules", label: "规则编排", icon: "rules" },
      { name: "data", label: "数据管理", icon: "data" },
    ],
  },
  {
    title: "北向与南向",
    items: [
      { name: "forwarding", label: "数据转发", icon: "forward" },
      { name: "slave", label: "从站映射", icon: "slave" },
    ],
  },
  {
    title: "运维与系统",
    items: [
      { name: "diagnostics", label: "通信诊断", icon: "diagnostics" },
      { name: "settings", label: "系统设置", icon: "settings" },
    ],
  },
]);

const APP_TITLE = "EdgeLink 工作台";
const DRAFT_TABS = Object.freeze([
  { id: "issues", label: "变更与校验", testId: "drawer-tab-issues" },
  { id: "diff", label: "Diff", testId: "drawer-tab-diff" },
  { id: "history", label: "版本历史", testId: "drawer-tab-history" },
]);
const TAB_IDS = new Set(DRAFT_TABS.map((item) => item.id));
const FOCUSABLE_SELECTOR =
  "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
const SHELL_MIN_INTERVAL_MS = 250;
const BADGE_MIN_INTERVAL_MS = 4000;

const MODULE_LABELS = {
  system: "系统设置",
  channels: "通信通道",
  devices: "设备实例",
  templates: "设备模板",
  rules: "规则",
  scripts: "脚本",
  forward_targets: "转发目标",
  modbus_slave: "从站映射",
};

const CHANGE_META = {
  added: { label: "新增", tone: "success" },
  removed: { label: "删除", tone: "danger" },
  modified: { label: "修改", tone: "warning" },
};

/* -------------------------------------------------------------------------- */
/* 运行期状态                                                                  */
/* -------------------------------------------------------------------------- */

const els = {};

const state = {
  health: null,
  metrics: null,
  draft: null,
  scenario: null,
  scenarioBusy: false,
  bannerKey: "",
  shellSeq: 0,
  shellTimer: null,
  shellInFlight: false,
  shellQueued: false,
  lastShellAt: 0,
  badgeInFlight: false,
  badgePending: false,
  badgeTimer: null,
  lastBadgeAt: 0,
  layoutBp: "md",
  resizeObserver: null,
  navOpen: false,
  pendingNavFocus: false,
  renderToken: 0,
  activeHandle: null,
  activeRoute: null,
  committedHash: "#/overview",
  navigating: false,
  hashPending: false,
  draftEventSuppress: 0,
  drawerReloadTimer: null,
  runtimeToastAt: 0,
  cleanupStarted: false,
  booted: false,
};

const drawer = {
  built: false,
  open: false,
  tab: "issues",
  root: null,
  panel: null,
  body: null,
  foot: null,
  head: null,
  subtitle: null,
  closeBtn: null,
  tabs: null,
  buttons: {},
  status: null,
  validation: null,
  validationError: null,
  diff: null,
  revisions: null,
  lastPublish: null,
  loading: false,
  error: null,
  busy: false,
  seq: 0,
  returnFocus: null,
  syncTab: false,
};

const layoutSubs = new Set();
const navBadgeEls = new Map();
const dataUnsubs = [];
let appearanceUnsub = null;
let lifeAbort = null;

/* -------------------------------------------------------------------------- */
/* 通用小工具                                                                  */
/* -------------------------------------------------------------------------- */

function isNode(value) {
  return Boolean(value) && typeof value === "object" && typeof value.nodeType === "number";
}

function appendAll(parent, content) {
  if (parent === null || parent === undefined) return;
  const list = Array.isArray(content) ? content : [content];
  for (const child of list) {
    if (child === null || child === undefined || child === false || child === true || child === "") continue;
    if (Array.isArray(child)) {
      appendAll(parent, child);
      continue;
    }
    if (isNode(child)) {
      parent.append(child);
      continue;
    }
    parent.append(document.createTextNode(String(child)));
  }
}

function focusNode(node) {
  if (!node || typeof node.focus !== "function" || node.isConnected === false) return;
  try {
    node.focus({ preventScroll: true });
  } catch (error) {
    try {
      node.focus();
    } catch (ignored) {
      /* 焦点失败不阻塞交互 */
    }
  }
}

function errorMessageOf(error) {
  if (error === null || error === undefined) return "未知错误";
  if (typeof error === "string") return error;
  if (error.message !== undefined && error.message !== null && error.message !== "") {
    return String(error.message);
  }
  return String(error);
}

function mbText(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return `${fmtFloat(number, 1)} MB`;
}

function serviceStateOf(status) {
  switch (status) {
    case "ok":
    case "running":
      return { data: "ok", label: "运行中" };
    case "degraded":
      return { data: "degraded", label: "降级运行" };
    case "offline":
      return { data: "offline", label: "服务离线" };
    case "stopped":
      return { data: "stopped", label: "已停止" };
    default:
      return { data: "", label: "连接中…" };
  }
}

function normalizeHash(target) {
  const text = String(target === undefined || target === null ? "" : target).trim();
  if (!text || text === "#") return "#/overview";
  if (text.startsWith("#")) return text;
  if (text.startsWith("/")) return `#${text}`;
  return `#/${text}`;
}

function currentHash() {
  const raw = typeof window !== "undefined" && window.location ? window.location.hash : "";
  return raw || "#/overview";
}

function parseRoute(input) {
  const raw = normalizeHash(input === undefined || input === null ? currentHash() : input);
  const withoutHash = raw.slice(1);
  const queryIndex = withoutHash.indexOf("?");
  const pathPart = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  const queryText = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : "";
  const query = {};
  if (queryText) {
    try {
      new URLSearchParams(queryText).forEach((value, key) => {
        query[key] = value;
      });
    } catch (error) {
      /* 非法 query 按空对象处理 */
    }
  }
  const segments = pathPart.split("/").filter((segment) => segment !== "");
  const name = segments.length > 0 ? segments[0].toLowerCase() : "overview";
  return { name, query, raw };
}

function buildHash(name, query) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null || value === "") continue;
    params.append(key, String(value));
  }
  const queryText = params.toString();
  return `#/${name}${queryText ? `?${queryText}` : ""}`;
}

function routeTitle(name) {
  return ROUTES[name] ? ROUTES[name].title : "运行概览";
}

function isConflictStatus(status) {
  if (!status) return false;
  if (status.conflict === true) return true;
  return (
    status.base_revision !== undefined &&
    status.active_revision !== undefined &&
    Number(status.base_revision) !== Number(status.active_revision)
  );
}

function isDirtyStatus(status) {
  if (!status) return false;
  if (status.dirty === true) return true;
  return Number(status.changed_count) > 0 || (Array.isArray(status.changed_paths) && status.changed_paths.length > 0);
}

function normalizeDrawerTab(tab) {
  return TAB_IDS.has(tab) ? tab : "issues";
}

function isNavDrawerMode() {
  return state.layoutBp === "sm" || state.layoutBp === "md";
}

/* -------------------------------------------------------------------------- */
/* 壳层构建                                                                    */
/* -------------------------------------------------------------------------- */

function buildShell() {
  let app = document.getElementById("app");
  if (!app) {
    app = el("div", { id: "app" });
    document.body.append(app);
  }
  app.classList.add("el-app");
  els.app = app;

  const initialWidth = app.clientWidth || window.innerWidth || 0;
  state.layoutBp = computeBreakpoint(initialWidth);
  app.dataset.bp = state.layoutBp;

  const topbar = buildTopbar();
  const nav = buildNav();
  const scrim = el("button", {
    class: "el-nav-scrim",
    type: "button",
    tabindex: "-1",
    ariaLabel: "关闭导航",
    title: "关闭导航",
  });
  scrim.addEventListener("click", () => closeNav(true));

  const banners = el("div", { class: "el-banners", testId: "banners" });
  const view = el("section", { id: "view", tabindex: "-1" });
  const main = el("main", { class: "el-main" });
  main.append(banners, view);

  const shell = el("div", { class: "el-shell" });
  shell.append(nav, scrim, main);

  app.replaceChildren(topbar, shell);

  els.nav = nav;
  els.scrim = scrim;
  els.banners = banners;
  els.view = view;
  els.main = main;

  updateThemeMenu();
}

function buildTopbar() {
  const topbar = el("header", { class: "el-topbar" });
  const left = el("div", { class: "el-topbar-left" });
  const right = el("div", { class: "el-topbar-right" });

  const navToggle = el(
    "button",
    {
      class: "el-nav-toggle",
      type: "button",
      testId: "nav-toggle",
      ariaLabel: "打开导航",
      title: "打开导航",
      "aria-controls": "el-main-nav",
      "aria-expanded": "false",
    },
    icon("menu", 16),
  );
  navToggle.addEventListener("click", () => {
    if (state.navOpen) setNavOpen(false, { restoreFocus: true });
    else setNavOpen(true, { restoreFocus: false });
  });
  els.navToggle = navToggle;

  const brand = el(
    "a",
    { class: "el-brand", href: "#/overview", ariaLabel: "EdgeLink 工作台首页" },
    el("span", { class: "el-brand-mark", "aria-hidden": "true" }, icon("package", 16)),
    el(
      "span",
      { class: "el-brand-text" },
      el("span", { class: "el-brand-title" }, "EdgeLink"),
      el("span", { class: "el-brand-sub" }, "边缘采集工作台"),
    ),
  );
  brand.addEventListener("click", () => {
    if (isNavDrawerMode() && state.navOpen) closeNav(false);
  });

  const servicePill = el("button", {
    class: "el-service-pill",
    type: "button",
    testId: "service-pill",
    title: "打开系统设置",
    "aria-label": "服务状态与系统设置",
  });
  const serviceDot = el("span", { class: "el-service-dot", "aria-hidden": "true" });
  const serviceLabel = el("span", { class: "el-service-label" }, "连接中…");
  const serviceVersion = el("span", { class: "el-service-version" });
  servicePill.append(serviceDot, serviceLabel, serviceVersion);
  servicePill.addEventListener("click", () => {
    void navigate("#/settings");
  });
  els.servicePill = servicePill;
  els.serviceDot = serviceDot;
  els.serviceLabel = serviceLabel;
  els.serviceVersion = serviceVersion;

  const runtimeMeta = el("div", { class: "el-runtime-meta", testId: "runtime-meta" }, "—");
  els.runtimeMeta = runtimeMeta;

  const metrics = el("div", { class: "el-metrics", testId: "metrics-summary" });
  els.metricRss = buildMetric("RSS", "核心进程常驻内存", "#/overview", "查看运行概览");
  els.metricQueue = buildMetric("队列", "转发续传队列积压条数", "#/forwarding", "打开数据转发与续传队列");
  els.metricAlerts = buildMetric("告警", "未恢复故障数", "#/data?tab=faults", "打开故障事件记录");
  metrics.append(els.metricRss.root, els.metricQueue.root, els.metricAlerts.root);
  els.metrics = metrics;

  left.append(navToggle, brand, servicePill, runtimeMeta, metrics);

  const scenarioSelect = buildScenarioSelect();
  els.scenarioSelect = scenarioSelect;

  const draftPill = el("button", {
    class: "el-draft-pill",
    type: "button",
    testId: "draft-pill",
    "aria-haspopup": "dialog",
    "aria-controls": "el-draft-drawer",
  });
  const draftDot = el("span", { class: "el-draft-dot", "aria-hidden": "true" });
  const draftLabel = el("span", { class: "el-draft-label" }, "草稿状态读取中…");
  draftPill.append(draftDot, draftLabel);
  draftPill.addEventListener("click", () => {
    void openDraftDrawer("issues");
  });
  els.draftPill = draftPill;
  els.draftLabel = draftLabel;

  const actions = el("div", { class: "el-topbar-actions" });
  const validateBtn = button("校验", {
    variant: "ghost",
    icon: "check-circle",
    size: "sm",
    testId: "topbar-validate",
    ariaLabel: "校验草稿",
    title: "校验草稿",
    onClick: () => handleValidateAction(),
  });
  const publishBtn = button("发布", {
    variant: "ghost",
    icon: "upload",
    size: "sm",
    testId: "topbar-publish",
    ariaLabel: "发布草稿",
    title: "发布草稿",
    onClick: () => openPublishModal(),
  });
  const historyBtn = button("历史", {
    variant: "ghost",
    icon: "history",
    size: "sm",
    testId: "topbar-history",
    ariaLabel: "版本历史与回滚",
    title: "版本历史与回滚",
    onClick: () => handleHistoryAction(),
  });
  actions.append(validateBtn, publishBtn, historyBtn);
  els.topbarActions = actions;

  const themeHost = el("div", { class: "el-theme-menu" });
  els.themeHost = themeHost;

  const moreHost = buildMoreMenu();
  els.moreHost = moreHost;

  right.append(scenarioSelect, draftPill, actions, themeHost, moreHost);
  topbar.append(left, right);
  els.topbar = topbar;
  return topbar;
}

function buildMetric(label, title, href, ariaLabel) {
  const value = el("span", { class: "el-metric-value" }, "—");
  const root = el(
    "a",
    {
      class: "el-metric el-metric--link",
      title,
      href: href || undefined,
      ariaLabel: ariaLabel ? `${ariaLabel}：${label}` : undefined,
    },
    el("span", { class: "el-metric-label" }, label),
    value,
  );
  return { root, value };
}

function buildScenarioSelect() {
  if (dataClient.adapterKind !== "mock") {
    return el(
      "span",
      {
        class: "el-settings-hint el-scenario-live",
        testId: "scenario-realtime",
        title: "实时模式：数据来自 EdgeLink Core，Mock 场景仅在 ?adapter=mock 时可用",
      },
      "实时数据",
    );
  }
  const scenarios = Array.isArray(dataClient.scenarios) ? dataClient.scenarios : [];
  const options = scenarios.map((item) => ({
    value: item.id,
    label: item.label || item.short || item.id,
    short: item.short || item.label || item.id,
    title: item.description || item.label || item.id,
  }));
  if (options.length === 0) {
    options.push(
      { value: "normal", label: "正常运行", short: "正常" },
      { value: "comm_faults", label: "部分通信异常", short: "通信异常" },
      { value: "core_offline", label: "核心服务离线", short: "核心离线" },
      { value: "storage_degraded", label: "存储降级", short: "存储降级" },
      { value: "empty", label: "空配置", short: "空配置" },
    );
  }
  const initial = options.some((item) => item.value === state.scenario) ? state.scenario : options[0].value;
  const control = el("select", {
    class: "el-select el-scenario-select",
    testId: "scenario-select",
    ariaLabel: "模拟场景",
    title: "切换 Mock 场景（第一阶段原型）",
    onChange: (event) => {
      const value = event && event.target ? event.target.value : "";
      if (value) void switchScenario(value);
    },
  });
  for (const option of options) {
    control.append(el("option", { value: option.value, title: option.title }, option.label));
  }
  control.value = initial;
  control.__scenarioOptions = options;
  syncScenarioOptionLabels(control);
  return control;
}

const SCENARIO_ULTRA_SHORT = Object.freeze({
  normal: "正常",
  comm_faults: "异常",
  core_offline: "离线",
  storage_degraded: "降级",
  empty: "空",
});

function syncScenarioOptionLabels(control) {
  const select = control || els.scenarioSelect;
  if (!select || !Array.isArray(select.__scenarioOptions)) return;
  const compact = state.layoutBp === "sm";
  const nodes = select.querySelectorAll("option");
  select.__scenarioOptions.forEach((meta, index) => {
    const node = nodes[index];
    if (!node) return;
    node.textContent = compact
      ? (SCENARIO_ULTRA_SHORT[meta.value] || meta.short || meta.label)
      : meta.label;
    if (meta.title) node.title = meta.title;
  });
}

function scenarioMenuItems() {
  if (dataClient.adapterKind !== "mock") return [];
  const select = els.scenarioSelect;
  const options = select && Array.isArray(select.__scenarioOptions) ? select.__scenarioOptions : [];
  const items = [{ heading: "模拟场景" }];
  for (const option of options) {
    items.push({
      label: option.label,
      title: option.title || `切换到 ${option.label}`,
      icon: option.value === state.scenario ? "check" : undefined,
      testId: `menu-scenario-${option.value}`,
      onSelect: () => {
        void switchScenario(option.value);
      },
    });
  }
  return items;
}

function buildMoreMenu() {
  const items = [
    { label: "校验", icon: "check-circle", onSelect: () => handleValidateAction() },
    { label: "发布", icon: "upload", onSelect: () => openPublishModal() },
    { label: "历史", icon: "history", onSelect: () => handleHistoryAction() },
    { divider: true },
    ...scenarioMenuItems(),
    { divider: true },
    { label: "系统设置", icon: "settings", onSelect: () => void navigate("#/settings") },
    { label: "通信诊断", icon: "activity", onSelect: () => void navigate("#/diagnostics") },
  ];
  const root = menuButton({
    label: "更多操作",
    icon: "more",
    testId: "topbar-more",
    align: "end",
    items,
  });
  const trigger = root.querySelector("button");
  if (trigger) trigger.classList.add("el-topbar-more");
  return root;
}

function updateMoreMenu() {
  if (!els.moreHost) return;
  els.moreHost.replaceChildren(buildMoreMenu());
}

function buildNav() {
  const nav = el("nav", {
    class: "el-nav",
    id: "el-main-nav",
    testId: "nav",
    ariaLabel: "主导航",
  });
  nav.dataset.open = "false";
  els.navItems = new Map();
  navBadgeEls.clear();

  for (const group of NAV_GROUPS) {
    const groupNode = el("div", { class: "el-nav-group" });
    groupNode.append(el("div", { class: "el-nav-title" }, group.title));
    for (const item of group.items) {
      const badgeNode = el("span", { class: "el-nav-badge", hidden: true });
      navBadgeEls.set(item.name, badgeNode);
      const link = el(
        "a",
        {
          class: "el-nav-item",
          href: `#/${item.name}`,
          testId: `nav-${item.name}`,
          title: item.label,
        },
        icon(item.icon, 16),
        el("span", { class: "el-nav-label" }, item.label),
        badgeNode,
      );
      link.addEventListener("click", () => {
        if (!isNavDrawerMode() || !state.navOpen) return;
        const target = link.getAttribute("href");
        if (target === currentHash()) {
          state.pendingNavFocus = false;
          closeNav(false);
          focusNode(els.view);
          return;
        }
        state.pendingNavFocus = true;
        closeNav(false);
      });
      els.navItems.set(item.name, link);
      groupNode.append(link);
    }
    nav.append(groupNode);
  }
  return nav;
}

/* -------------------------------------------------------------------------- */
/* 顶部栏与导航刷新                                                            */
/* -------------------------------------------------------------------------- */

function updateThemeMenu() {
  if (!els.themeHost) return;
  const hadFocus = els.themeHost.contains(document.activeElement);
  const appearance = getAppearance();
  const currentOption = THEME_OPTIONS.find((option) => option.id === appearance.themePreference);
  const currentLabel = currentOption ? currentOption.label : "跟随系统";
  const items = [{ heading: "主题" }];
  for (const option of THEME_OPTIONS) {
    items.push({
      label: option.label,
      icon: appearance.themePreference === option.id ? "check" : undefined,
      testId: `theme-option-${option.id}`,
      onSelect: () => {
        setThemePreference(option.id);
      },
    });
  }
  items.push({ divider: true });
  items.push({
    heading: appearance.syncedFromHost ? "已同步 GoDesk 宿主外观" : "独立运行 · 本地外观设置",
  });
  const menu = menuButton({
    label: `外观：${currentLabel}`,
    icon: "sliders",
    testId: "theme-button",
    align: "end",
    items,
  });
  els.themeHost.replaceChildren(menu);
  if (hadFocus) {
    const trigger = menu.querySelector("button");
    if (trigger) focusNode(trigger);
  }
}

function updateServicePill() {
  if (!els.servicePill) return;
  const health = state.health;
  const status = health ? health.status : "";
  const meta = serviceStateOf(status);
  els.serviceLabel.textContent = meta.label;
  els.serviceVersion.textContent = health && health.version ? `· v${health.version}` : "";
  if (meta.data) els.servicePill.dataset.status = meta.data;
  else delete els.servicePill.dataset.status;
  const uptime = health && health.uptime_sec !== undefined ? fmtUptime(health.uptime_sec) : "—";
  const api = health && health.api_addr ? health.api_addr : "127.0.0.1:8080";
  els.servicePill.title = health
    ? `${meta.label} · 运行 ${uptime} · API ${api}`
    : "正在读取服务状态…";
  els.servicePill.setAttribute("aria-label", `服务状态：${meta.label}，打开系统设置`);
}

function updateRuntimeMeta() {
  if (!els.runtimeMeta) return;
  const health = state.health;
  const revision = health && health.active_revision !== undefined
    ? health.active_revision
    : state.draft && state.draft.active_revision !== undefined
      ? state.draft.active_revision
      : null;
  const node = health && health.node_id ? health.node_id : "gw-edge-01";
  els.runtimeMeta.textContent = `${node} · Rev #${revision === null ? "—" : revision}`;
  els.runtimeMeta.title = health
    ? `节点 ${node} · 激活版本 ${revision === null ? "—" : revision} · API ${health.api_addr || "—"}`
    : "运行时信息";
}

function updateMetrics() {
  const health = state.health;
  const metrics = state.metrics;
  const rss = health && Number.isFinite(Number(health.rss_mb))
    ? `${fmtFloat(health.rss_mb, 1)} MB`
    : "—";
  const queue = health && health.queue_depth !== undefined
    ? health.queue_depth
    : metrics
      ? metrics.queue_backlog
      : null;
  const alerts = health && health.unresolved_faults !== undefined
    ? health.unresolved_faults
    : metrics
      ? metrics.unresolved_faults
      : null;
  els.metricRss.value.textContent = rss;
  els.metricRss.root.title = `核心 RSS ${rss}，点击查看运行概览`;
  els.metricRss.root.setAttribute("aria-label", `核心 RSS ${rss}，查看运行概览`);
  els.metricQueue.value.textContent = queue === null || queue === undefined ? "—" : fmtInt(queue);
  els.metricQueue.root.title = `转发续传队列积压 ${queue === null || queue === undefined ? "—" : fmtInt(queue)} 条，点击打开数据转发`;
  els.metricQueue.root.setAttribute("aria-label", `转发续传队列积压 ${queue === null || queue === undefined ? "—" : fmtInt(queue)} 条，打开数据转发`);
  els.metricAlerts.value.textContent = alerts === null || alerts === undefined ? "—" : fmtInt(alerts);
  els.metricAlerts.root.title = `未恢复故障 ${alerts === null || alerts === undefined ? "—" : fmtInt(alerts)} 条，点击打开故障记录`;
  els.metricAlerts.root.setAttribute("aria-label", `未恢复故障 ${alerts === null || alerts === undefined ? "—" : fmtInt(alerts)} 条，打开故障事件记录`);
}

function syncDraftPill() {
  if (!els.draftPill) return;
  const status = state.draft;
  const compact = state.layoutBp === "sm";
  let visualState = "neutral";
  let text = "草稿状态读取中…";
  let fullText = text;
  let title = "打开配置草稿与发布抽屉";
  if (status) {
    if (isConflictStatus(status)) {
      visualState = "conflict";
      fullText = "草稿冲突 · 需合并";
      text = compact ? "冲突" : fullText;
      title = `草稿基于 Rev #${status.base_revision}，运行态为 Rev #${status.active_revision}；点击查看差异并合并`;
    } else if (isDirtyStatus(status)) {
      visualState = "dirty";
      const count = Number(status.changed_count) || (Array.isArray(status.changed_paths) ? status.changed_paths.length : 0);
      fullText = `草稿未发布 · ${count} 项变更`;
      text = compact ? "变更" : fullText;
      title = `草稿基于 Rev #${status.base_revision}，点击打开变更与校验`;
    } else {
      visualState = "synced";
      fullText = `配置已同步 · Rev #${status.active_revision === undefined ? "—" : status.active_revision}`;
      text = compact ? "同步" : fullText;
      title = "配置已与运行版本同步";
    }
  }
  els.draftPill.dataset.state = visualState;
  els.draftLabel.textContent = text;
  // 窄容器下用短文案，但保留完整状态作为悬浮提示与无障碍名称。
  els.draftPill.title = status ? `${fullText} · ${title}` : title;
  els.draftPill.setAttribute("aria-label", `${fullText}，打开草稿抽屉`);
}

function applyDraftStatus(status) {
  if (!status) return;
  state.draft = status;
  syncDraftPill();
  renderBanners();
  updateDrawerSubtitle();
  updateDrawerFooter();
}

function setNavBadge(name, text, tone, title) {
  const node = navBadgeEls.get(name);
  if (!node) return;
  if (text === null || text === undefined || text === "") {
    node.hidden = true;
    node.textContent = "";
    node.removeAttribute("data-tone");
    node.removeAttribute("title");
    return;
  }
  node.hidden = false;
  node.textContent = String(text);
  node.dataset.tone = tone || "neutral";
  if (title) node.title = title;
  else node.removeAttribute("title");
}

function applyFastNavBadges() {
  if (state.health) {
    const faults = Number(state.health.unresolved_faults) || 0;
    setNavBadge(
      "data",
      faults > 0 ? String(faults) : null,
      "danger",
      faults > 0 ? `${faults} 条未恢复故障` : "",
    );
  }
  if (state.metrics) {
    const counts = state.metrics.device_health_counts || {};
    const anomaly = (Number(counts.degraded) || 0) + (Number(counts.offline) || 0) + (Number(counts.probing) || 0);
    setNavBadge(
      "devices",
      anomaly > 0 ? String(anomaly) : null,
      "danger",
      anomaly > 0 ? `${anomaly} 台设备异常（降级、离线或探测中）` : "",
    );
    const forward = state.metrics.forward_ok || {};
    const total = Number(forward.total) || 0;
    const ok = Number(forward.ok) || 0;
    const abnormal = Math.max(0, total - ok);
    setNavBadge(
      "forwarding",
      abnormal > 0 ? String(abnormal) : null,
      "warning",
      abnormal > 0 ? `${abnormal} 个转发目标未连接` : "",
    );
  }
}

async function refreshNavBadges(force = false) {
  if (state.cleanupStarted) return;
  if (state.badgeInFlight) {
    state.badgePending = true;
    return;
  }
  if (force && state.badgeTimer) {
    clearTimeout(state.badgeTimer);
    state.badgeTimer = null;
  }
  const now = Date.now();
  if (!force && now - state.lastBadgeAt < BADGE_MIN_INTERVAL_MS) {
    if (!state.badgeTimer) {
      const wait = BADGE_MIN_INTERVAL_MS - (now - state.lastBadgeAt);
      state.badgeTimer = setTimeout(() => {
        state.badgeTimer = null;
        void refreshNavBadges(true);
      }, Math.max(0, wait));
    }
    return;
  }
  state.lastBadgeAt = now;
  state.badgeInFlight = true;
  try {
    const results = await Promise.allSettled([
      dataClient.templates.listTemplates(),
      dataClient.rules.listRules({ enabled: true }),
      dataClient.diagnostics.getCaptureStatus(),
      dataClient.diagnostics.getChannelStats(),
      dataClient.slave.getConfig(),
    ]);
    if (state.cleanupStarted) return;
    const [templates, rules, capture, stats, slave] = results;

    if (templates.status === "fulfilled") {
      const list = Array.isArray(templates.value) ? templates.value : [];
      setNavBadge("templates", String(list.length), "neutral", `共 ${list.length} 个设备模板版本`);
    } else {
      setNavBadge("templates", null);
    }

    if (rules.status === "fulfilled") {
      const list = Array.isArray(rules.value) ? rules.value : [];
      setNavBadge("rules", String(list.length), "neutral", `${list.length} 条启用规则`);
    } else {
      setNavBadge("rules", null);
    }

    const captureActive = capture.status === "fulfilled" && capture.value
      && (capture.value.active === true || capture.value.status === "capturing" || capture.value.status === "recording");
    if (captureActive) {
      const frames = Number(capture.value.frames) || 0;
      setNavBadge("diagnostics", "抓包", "accent", `抓包进行中：已捕获 ${frames} 帧`);
    } else if (stats.status === "fulfilled" && Array.isArray(stats.value)) {
      let errors = 0;
      for (const entry of stats.value) {
        errors += Number(entry.timeout) || 0;
        errors += Number(entry.crc_err) || 0;
        errors += Number(entry.exception) || 0;
        errors += Number(entry.io_err) || 0;
      }
      if (errors > 0) {
        setNavBadge(
          "diagnostics",
          errors > 99 ? "异常" : String(errors),
          "warning",
          `累计异常帧 ${errors} 条（超时 / CRC / 异常响应 / IO）`,
        );
      } else {
        setNavBadge("diagnostics", null);
      }
    } else {
      setNavBadge("diagnostics", null);
    }

    if (slave.status === "fulfilled" && slave.value) {
      const config = slave.value;
      const listening = config.enabled === true || config.listening === true;
      if (listening) {
        setNavBadge(
          "slave",
          "监听",
          "success",
          `从站监听 ${config.listen_addr || "0.0.0.0:5020"} · Unit ${config.unit_id === undefined ? "1" : config.unit_id}`,
        );
      } else {
        setNavBadge("slave", "停用", "disabled", "Modbus TCP 从站未启用");
      }
    } else {
      setNavBadge("slave", null);
    }
  } catch (error) {
    /* 角标是辅助信息：读取失败时保留现有状态，不打断主流程 */
  } finally {
    state.badgeInFlight = false;
    if (state.badgePending && !state.cleanupStarted) {
      state.badgePending = false;
      void refreshNavBadges(true);
    }
  }
}

function setActiveNav(name) {
  if (!els.navItems) return;
  for (const [key, link] of els.navItems) {
    const active = key === name;
    link.classList.toggle("is-active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

/* -------------------------------------------------------------------------- */
/* 壳层刷新与横幅                                                              */
/* -------------------------------------------------------------------------- */

// One shell refresh at a time. While Core is unreachable the proxy request can
// take seconds; without this guard every tick would start a new refresh and the
// sequence check would discard every result, hiding the offline banner.
function refreshShell() {
  if (state.shellInFlight) {
    state.shellQueued = true;
    return Promise.resolve();
  }
  state.shellInFlight = true;
  return refreshShellNow().finally(() => {
    state.shellInFlight = false;
    if (state.shellQueued && !state.cleanupStarted) {
      state.shellQueued = false;
      scheduleShellRefresh(0);
    }
  });
}

async function refreshShellNow() {
  state.lastShellAt = Date.now();
  const seq = ++state.shellSeq;
  const results = await Promise.allSettled([
    dataClient.system.getHealth(),
    dataClient.system.getMetrics(),
    dataClient.config.getStatus(),
  ]);
  if (seq !== state.shellSeq || state.cleanupStarted) return;
  const [health, metrics, draft] = results;
  if (health.status === "fulfilled" && health.value) state.health = health.value;
  if (metrics.status === "fulfilled" && metrics.value) state.metrics = metrics.value;
  if (draft.status === "fulfilled" && draft.value) state.draft = draft.value;
  try {
    updateServicePill();
    updateRuntimeMeta();
    updateMetrics();
    syncDraftPill();
    renderBanners();
    updateDrawerSubtitle();
    updateDrawerFooter();
    applyFastNavBadges();
  } catch (error) {
    console.warn("[app] 刷新壳层状态失败", error);
  }
  void refreshNavBadges(false);
}

function scheduleShellRefresh(minInterval = SHELL_MIN_INTERVAL_MS) {
  if (state.cleanupStarted) return;
  if (state.shellTimer) return;
  const elapsed = Date.now() - state.lastShellAt;
  const wait = Math.max(0, minInterval - elapsed);
  if (wait === 0) {
    void refreshShell();
    return;
  }
  state.shellTimer = setTimeout(() => {
    state.shellTimer = null;
    void refreshShell();
  }, wait);
}

function computeBannerKey() {
  const health = state.health;
  if (health && health.status === "offline") return "offline";
  const status = state.draft;
  if (isConflictStatus(status)) {
    return `conflict:${status.base_revision}:${status.active_revision}`;
  }
  if (health && (health.storage_degraded || health.history_degraded)) {
    return `storage:${Math.round(Number(health.disk_free_mb) || 0)}:${health.history_degraded ? "1" : "0"}`;
  }
  return "";
}

function renderBanners() {
  if (!els.banners) return;
  const key = computeBannerKey();
  if (key === state.bannerKey) return;
  state.bannerKey = key;
  els.banners.replaceChildren();
  if (!key) return;
  if (key === "offline") els.banners.append(buildOfflineBanner());
  else if (key.indexOf("conflict") === 0) els.banners.append(buildConflictBanner());
  else els.banners.append(buildStorageBanner());
}

function buildOfflineBanner() {
  const health = state.health || {};
  const api = health.api_addr || "127.0.0.1:8080";
  return banner({
    tone: "danger",
    icon: "plug",
    testId: "banner-core-offline",
    title: "核心服务离线",
    message: `无法连接 EdgeLink 核心服务（${api}）。实时刷新已暂停，当前展示最后已知拓扑与测点；变更请求将返回 CORE_OFFLINE。`,
    actions: [
      {
        label: "重试连接",
        variant: "secondary",
        icon: "refresh",
        onClick: () => void retryConnection(),
      },
      {
        label: "仅查看本地草稿",
        variant: "ghost",
        icon: "file-text",
        onClick: () => void openDraftDrawer("issues"),
      },
      {
        label: "服务管理",
        variant: "ghost",
        icon: "settings",
        onClick: () => void navigate("#/settings"),
      },
    ],
  });
}

function buildConflictBanner() {
  const status = state.draft || {};
  const base = status.base_revision === undefined ? "—" : status.base_revision;
  const active = status.active_revision === undefined ? "—" : status.active_revision;
  return banner({
    tone: "warning",
    icon: "git-compare",
    testId: "banner-conflict",
    title: "草稿基线冲突（409）",
    message: `草稿基于 Rev #${base} 编辑，运行态已发布至 Rev #${active}。请打开差异面板合并本地变更，或丢弃本地草稿后刷新。`,
    actions: [
      {
        label: "查看差异并合并",
        variant: "secondary",
        icon: "git-compare",
        onClick: () => void openDraftDrawer("diff"),
      },
      {
        label: "丢弃本地草稿刷新",
        variant: "ghost",
        icon: "trash",
        onClick: () => void discardConflictFromBanner(),
      },
    ],
  });
}

function buildStorageBanner() {
  const health = state.health || {};
  const free = Number(health.disk_free_mb);
  const tone = Number.isFinite(free) && free < 20 ? "danger" : "warning";
  return banner({
    tone,
    icon: "hard-drive",
    testId: "banner-storage",
    title: "存储降级：历史写入暂停",
    message: `磁盘剩余 ${mbText(health.disk_free_mb)}（总计 ${mbText(health.disk_total_mb)}）；已暂停普通历史落盘。若审计存储不可写，核心将拒绝下发控制命令。`,
    actions: [
      {
        label: "查看存储配额",
        variant: "secondary",
        icon: "database",
        onClick: () => void showStorageQuota(),
      },
      {
        label: "了解降级策略",
        variant: "ghost",
        icon: "help-circle",
        onClick: () => void showStorageStrategy(),
      },
    ],
  });
}

async function retryConnection() {
  try {
    await dataClient.system.controlService("retry");
    toast("已重新连接核心服务", { tone: "success", title: "连接恢复" });
  } catch (error) {
    toast(`重试连接失败：${errorMessageOf(error)}`, { tone: "danger", title: "核心仍不可达" });
  }
  await refreshShell();
}

async function showStorageQuota() {
  try {
    const quota = await dataClient.data.getStorageQuota();
    const degraded = quota && quota.history_degraded
      ? badge("历史写入已暂停", "danger", { icon: "alert-triangle" })
      : badge("历史写入正常", "success", { icon: "check-circle" });
    const maxHistory = Number(quota && quota.history_max_mb) > 0 ? Number(quota.history_max_mb) : 1;
    const maxQueue = Number(quota && quota.queue_max_mb) > 0 ? Number(quota.queue_max_mb) : 1;
    const content = el(
      "div",
      { class: "el-vstack el-gap-8" },
      degraded,
      kvList([
        { label: "历史数据", value: `${mbText(quota && quota.history_used_mb)} / ${mbText(quota && quota.history_max_mb)}`, mono: true },
        { label: "转发队列", value: `${mbText(quota && quota.queue_used_mb)} / ${mbText(quota && quota.queue_max_mb)}`, mono: true },
        { label: "SQLite", value: mbText(quota && quota.sqlite_mb), mono: true },
        { label: "磁盘剩余", value: `${mbText(quota && quota.disk_free_mb)} / ${mbText(quota && quota.disk_total_mb)}`, mono: true },
        { label: "历史保留", value: `${fmtInt(quota && quota.retention_days)} 天`, mono: true },
        { label: "WAL 掉电窗口", value: `${fmtInt(quota && quota.wal_window_ms)} ms`, mono: true },
      ]),
      progressBar({
        label: "历史配额",
        value: Number(quota && quota.history_used_mb) || 0,
        max: maxHistory,
        tone: quota && quota.history_degraded ? "danger" : "accent",
        showValue: true,
      }),
      progressBar({
        label: "转发队列配额",
        value: Number(quota && quota.queue_used_mb) || 0,
        max: maxQueue,
        tone: "info",
        showValue: true,
      }),
    );
    openModal({
      title: "存储配额与降级状态",
      width: 560,
      testId: "storage-quota-modal",
      content,
      actions: [{ label: "关闭", variant: "secondary" }],
    });
  } catch (error) {
    toast(`读取存储配额失败：${errorMessageOf(error)}`, { tone: "danger" });
  }
}

async function showStorageStrategy() {
  let quota = null;
  try {
    quota = await dataClient.data.getStorageQuota();
  } catch (error) {
    quota = null;
  }
  const content = el(
    "div",
    { class: "el-vstack el-gap-8" },
    el("p", { class: "el-modal-text" }, "存储降级时，核心会暂停普通历史落盘，实时采集与北向转发继续运行；历史缺口不会被回填。"),
    el("p", { class: "el-modal-text" }, "审计存储不可写时，核心将拒绝下发控制命令，避免产生无审计记录的物理设备动作。"),
    el("p", { class: "el-modal-text" }, "请清理磁盘空间或调整历史配额；恢复后新的采集数据继续写入，已暂停区间保持缺失状态。"),
  );
  if (quota) {
    content.append(
      kvList([
        { label: "磁盘剩余", value: mbText(quota.disk_free_mb), mono: true, tone: Number(quota.disk_free_mb) < 20 ? "danger" : undefined },
        { label: "历史配额", value: `${mbText(quota.history_used_mb)} / ${mbText(quota.history_max_mb)}`, mono: true },
        { label: "保留天数", value: `${fmtInt(quota.retention_days)} 天`, mono: true },
      ]),
    );
  }
  openModal({
    title: "存储降级策略",
    width: 520,
    testId: "storage-strategy-modal",
    content,
    actions: [{ label: "关闭", variant: "secondary" }],
  });
}

/* -------------------------------------------------------------------------- */
/* 布局断点与导航抽屉                                                          */
/* -------------------------------------------------------------------------- */

function computeBreakpoint(width) {
  const size = Number(width) || 0;
  if (size < 600) return "sm";
  if (size < 960) return "md";
  if (size < 1160) return "lg";
  return "xl";
}

function applyLayout() {
  if (!els.app) return;
  const width = els.app.clientWidth || window.innerWidth || 0;
  const next = computeBreakpoint(width);
  const changed = next !== state.layoutBp;
  state.layoutBp = next;
  els.app.dataset.bp = next;
  syncNavInert();
  syncDraftPill();
  syncScenarioOptionLabels();
  if (!changed) return;
  if (next === "lg" || next === "xl") {
    setNavOpen(false, { restoreFocus: false });
  }
  for (const handler of Array.from(layoutSubs)) {
    try {
      handler(next);
    } catch (error) {
      console.warn("[app] 布局订阅回调失败", error);
    }
  }
}

function onLayout(handler) {
  if (typeof handler !== "function") return () => {};
  layoutSubs.add(handler);
  return () => {
    layoutSubs.delete(handler);
  };
}

function syncNavInert() {
  if (!els.nav) return;
  const inert = isNavDrawerMode() && !state.navOpen;
  if ("inert" in els.nav) {
    els.nav.inert = inert;
  } else if (inert) {
    els.nav.setAttribute("inert", "");
  } else {
    els.nav.removeAttribute("inert");
  }
}

function setNavOpen(open, { restoreFocus = false } = {}) {
  if (!els.nav || !els.app) return;
  const next = Boolean(open) && isNavDrawerMode();
  state.navOpen = next;
  els.app.classList.toggle("nav-open", next);
  els.nav.classList.toggle("is-open", next);
  els.nav.dataset.open = next ? "true" : "false";
  els.scrim.classList.toggle("is-open", next);
  els.scrim.dataset.open = next ? "true" : "false";
  if (els.navToggle) {
    els.navToggle.setAttribute("aria-expanded", next ? "true" : "false");
    els.navToggle.setAttribute("aria-label", next ? "关闭导航" : "打开导航");
    els.navToggle.title = next ? "关闭导航" : "打开导航";
  }
  syncNavInert();
  if (next) {
    const target = els.nav.querySelector(".el-nav-item.is-active") || els.nav.querySelector(".el-nav-item");
    if (target) focusNode(target);
  } else if (restoreFocus && els.navToggle) {
    focusNode(els.navToggle);
  }
}

function closeNav(restoreFocus = true) {
  if (!state.navOpen) return;
  setNavOpen(false, { restoreFocus });
}

/* -------------------------------------------------------------------------- */
/* 路由                                                                       */
/* -------------------------------------------------------------------------- */

async function navigate(target, { replace = false } = {}) {
  closeNav(false);
  let raw = normalizeHash(target);
  let route = parseRoute(raw);
  if (!ROUTES[route.name]) {
    raw = buildHash("overview", {});
    route = parseRoute(raw);
  }
  if (replace) {
    window.history.replaceState(null, "", raw);
    await render(route);
    state.committedHash = route.raw;
    return;
  }
  if (currentHash() === raw) return;
  window.location.hash = raw;
}

function setQuery(patch) {
  if (!state.activeRoute) return;
  const query = { ...state.activeRoute.query };
  for (const [key, value] of Object.entries(patch || {})) {
    if (value === undefined || value === null || value === "") delete query[key];
    else query[key] = String(value);
  }
  const raw = buildHash(state.activeRoute.name, query);
  window.history.replaceState(null, "", raw);
  state.activeRoute.query = query;
  state.activeRoute.raw = raw;
  state.committedHash = raw;
}

function createCtx(route) {
  return {
    dataClient,
    route,
    navigate,
    setQuery,
    toast: (message, options) => toast(message, options),
    confirm: (options) => confirmDialog(options),
    openDraftDrawer: (tab) => {
      void openDraftDrawer(tab);
    },
    refreshShell: () => refreshShell(),
    getBreakpoint: () => state.layoutBp,
    onLayout: (handler) => onLayout(handler),
    setScenario: (id) => switchScenario(id),
  };
}

async function render(route) {
  const name = route && ROUTES[route.name] ? route.name : "overview";
  const token = ++state.renderToken;
  const previous = state.activeHandle;
  state.activeHandle = null;
  state.activeRoute = route;
  if (previous && typeof previous.destroy === "function") {
    try {
      previous.destroy();
    } catch (error) {
      console.warn("[app] 视图清理失败", error);
    }
  }
  setActiveNav(name);
  document.title = `${routeTitle(name)} · ${APP_TITLE}`;
  els.view.replaceChildren();

  const module = VIEW_MODULES[name];
  if (!module || typeof module.mount !== "function") {
    els.view.append(
      errorState(new Error(`路由 ${name} 对应的视图模块缺少 mount()`), () => {
        void render(parseRoute(currentHash()));
      }),
    );
    return;
  }

  let handle = null;
  try {
    handle = module.mount(els.view, createCtx(route), route);
    if (handle && typeof handle.then === "function") handle = await handle;
  } catch (error) {
    if (token !== state.renderToken) return;
    state.activeHandle = null;
    els.view.replaceChildren(
      errorState(error, () => {
        void render(parseRoute(currentHash()));
      }),
    );
    return;
  }

  if (token !== state.renderToken) {
    if (handle && typeof handle.destroy === "function") {
      try {
        handle.destroy();
      } catch (error) {
        console.warn("[app] 过期视图清理失败", error);
      }
    }
    return;
  }
  state.activeHandle = handle || null;
  if (state.pendingNavFocus) {
    state.pendingNavFocus = false;
    focusNode(els.view);
  }
}

async function syncRouteFromHash() {
  let raw = currentHash();
  if (!window.location.hash || window.location.hash === "#") {
    window.history.replaceState(null, "", "#/overview");
    raw = "#/overview";
  }
  let route = parseRoute(raw);
  if (!ROUTES[route.name]) {
    window.history.replaceState(null, "", buildHash("overview", {}));
    route = parseRoute("#/overview");
  }
  if (route.raw === state.committedHash && state.activeHandle) return;

  const previous = state.activeHandle;
  if (previous && typeof previous.beforeLeave === "function") {
    let allowed = true;
    try {
      const result = await Promise.resolve(previous.beforeLeave());
      allowed = result !== false;
    } catch (error) {
      console.warn("[app] 视图离开确认失败", error);
      allowed = true;
    }
    if (!allowed) {
      state.pendingNavFocus = false;
      if (state.committedHash) window.history.replaceState(null, "", state.committedHash);
      return;
    }
  }

  const latest = parseRoute(currentHash());
  await render(latest);
  state.committedHash = latest.raw;
}

async function handleHashChange() {
  if (state.navigating) {
    state.hashPending = true;
    return;
  }
  state.navigating = true;
  try {
    do {
      state.hashPending = false;
      await syncRouteFromHash();
    } while (state.hashPending);
  } catch (error) {
    console.warn("[app] 路由处理失败", error);
  } finally {
    state.navigating = false;
    if (currentHash() !== state.committedHash) {
      setTimeout(() => {
        if (currentHash() !== state.committedHash) void handleHashChange();
      }, 0);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* 草稿抽屉：构建与开关                                                        */
/* -------------------------------------------------------------------------- */

function buildDraftDrawer() {
  if (drawer.built) return;
  const headingId = "el-draft-drawer-title";
  const root = el("div", {
    class: "el-drawer",
    id: "el-draft-drawer",
    testId: "draft-drawer",
  });
  root.dataset.open = "false";
  root.dataset.side = "end";
  root.setAttribute("aria-hidden", "true");

  const scrim = el("div", { class: "el-drawer-scrim", "aria-hidden": "true" });
  scrim.addEventListener("click", () => closeDraftDrawer({ restoreFocus: true }));

  const panel = el("aside", {
    class: "el-drawer-panel",
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": headingId,
    tabindex: "-1",
  });

  const head = el("div", { class: "el-drawer-head" });
  const heading = el("div", { class: "el-drawer-heading" });
  heading.append(el("h2", { class: "el-drawer-title", id: headingId }, "配置草稿"));
  const subtitle = el("p", { class: "el-drawer-subtitle" }, "校验、差异与版本历史");
  heading.append(subtitle);
  const closeBtn = iconButton("close", "关闭草稿抽屉", () => closeDraftDrawer({ restoreFocus: true }), {
    size: "sm",
    testId: "drawer-close",
    className: "el-drawer-close",
  });
  head.append(heading, closeBtn);

  const tabsRoot = tabs(
    DRAFT_TABS.map((item) => ({ id: item.id, label: item.label, testId: item.testId })),
    drawer.tab,
    (id) => {
      if (drawer.syncTab) return;
      activateDrawerTab(id);
    },
    { className: "el-drawer-tabs", ariaLabel: "草稿抽屉标签页" },
  );

  const body = el("div", { class: "el-drawer-body" });

  const foot = el("div", { class: "el-drawer-foot" });
  const simulateBtn = dataClient.adapterKind === "mock"
    ? button("模拟外部发布（409）", {
      variant: "ghost",
      icon: "git-compare",
      size: "sm",
      testId: "drawer-conflict-simulate",
      title: "使运行版本前进而草稿基线落后，用于演示 409 冲突",
      onClick: () => void simulateConflict(),
    })
    : null;
  const discardBtn = button("丢弃草稿", {
    variant: "ghost",
    icon: "trash",
    size: "sm",
    testId: "drawer-discard",
    onClick: () => void discardDraft(),
  });
  const validateBtn = button("校验", {
    variant: "secondary",
    icon: "check-circle",
    size: "sm",
    testId: "drawer-validate",
    onClick: () => void validateFromDrawer(),
  });
  const publishBtn = button("发布", {
    variant: "primary",
    icon: "upload",
    size: "sm",
    testId: "drawer-publish",
    onClick: () => openPublishModal(),
  });
  const footItems = simulateBtn
    ? [simulateBtn, el("span", { class: "el-spacer", "aria-hidden": "true" }), discardBtn, validateBtn, publishBtn]
    : [el("span", { class: "el-spacer", "aria-hidden": "true" }), discardBtn, validateBtn, publishBtn];
  foot.append(...footItems);

  panel.append(head, tabsRoot, body, foot);
  root.append(scrim, panel);
  document.body.append(root);

  drawer.built = true;
  drawer.root = root;
  drawer.panel = panel;
  drawer.body = body;
  drawer.foot = foot;
  drawer.head = head;
  drawer.subtitle = subtitle;
  drawer.closeBtn = closeBtn;
  drawer.tabs = tabsRoot;
  drawer.buttons = { simulate: simulateBtn, discard: discardBtn, validate: validateBtn, publish: publishBtn };
}

function setDrawerVisibility(open) {
  if (!drawer.root) return;
  const root = drawer.root;
  if (open) {
    root.classList.add("is-open");
    root.dataset.open = "true";
    root.dataset.state = "open";
    root.setAttribute("aria-hidden", "false");
    root.style.position = "fixed";
    root.style.visibility = "visible";
    root.style.opacity = "1";
    root.style.background = "none";
    root.style.pointerEvents = "auto";
  } else {
    root.classList.remove("is-open");
    root.dataset.open = "false";
    delete root.dataset.state;
    root.setAttribute("aria-hidden", "true");
    root.style.visibility = "hidden";
    root.style.opacity = "0";
    root.style.pointerEvents = "none";
  }
}

function syncDrawerTabs(tab) {
  if (!drawer.tabs) return;
  drawer.syncTab = true;
  try {
    drawer.tabs.select(tab);
  } finally {
    drawer.syncTab = false;
  }
}

function openDraftDrawer(tab, options = {}) {
  const next = normalizeDrawerTab(tab);
  if (!drawer.built) buildDraftDrawer();
  const wasOpen = drawer.open;
  if (!drawer.open) {
    drawer.returnFocus = document.activeElement;
    drawer.open = true;
    drawer.error = null;
    setDrawerVisibility(true);
    if (state.navOpen) setNavOpen(false, { restoreFocus: false });
  }
  drawer.tab = next;
  if (drawer.tabs && drawer.tabs.getActive() !== next) syncDrawerTabs(next);
  updateDrawerSubtitle();
  updateDrawerFooter();
  if (!wasOpen && drawer.closeBtn) focusNode(drawer.closeBtn);
  const validate = options.validate === undefined ? next === "issues" : Boolean(options.validate);
  return loadDrawer({ validate, notify: Boolean(options.notify) });
}

function closeDraftDrawer({ restoreFocus = true } = {}) {
  if (!drawer.built) return;
  const wasOpen = drawer.open;
  const target = drawer.returnFocus;
  drawer.open = false;
  drawer.seq += 1;
  drawer.loading = false;
  drawer.error = null;
  setDrawerVisibility(false);
  drawer.returnFocus = null;
  if (wasOpen && restoreFocus && target && target.isConnected) focusNode(target);
}

function activateDrawerTab(id) {
  if (!drawer.open) return;
  const next = normalizeDrawerTab(id);
  if (next === drawer.tab) return;
  drawer.tab = next;
  updateDrawerSubtitle();
  void loadDrawer({ validate: next === "issues" });
}

function setDrawerTabProgrammatic(tab) {
  const next = normalizeDrawerTab(tab);
  drawer.tab = next;
  if (drawer.tabs && drawer.tabs.getActive() !== next) syncDrawerTabs(next);
  updateDrawerSubtitle();
}

function trapFocusWithin(container, event) {
  if (!container) return;
  const list = Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((node) => {
    if (node.disabled) return false;
    if (node.getAttribute("aria-disabled") === "true") return false;
    if (node.hidden) return false;
    if (typeof node.getClientRects === "function" && node.getClientRects().length === 0) return false;
    return true;
  });
  if (list.length === 0) {
    event.preventDefault();
    focusNode(container);
    return;
  }
  const first = list[0];
  const last = list[list.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !container.contains(active)) {
      event.preventDefault();
      focusNode(last);
    }
  } else if (active === last || !container.contains(active)) {
    event.preventDefault();
    focusNode(first);
  }
}

function trapDrawerFocus(event) {
  if (!drawer.open || !drawer.panel) return;
  trapFocusWithin(drawer.panel, event);
}

function trapNavFocus(event) {
  if (!state.navOpen || !els.nav) return;
  trapFocusWithin(els.nav, event);
}

/* -------------------------------------------------------------------------- */
/* 草稿抽屉：数据加载与渲染                                                    */
/* -------------------------------------------------------------------------- */

async function quietly(action) {
  state.draftEventSuppress += 1;
  try {
    return await action();
  } finally {
    state.draftEventSuppress = Math.max(0, state.draftEventSuppress - 1);
  }
}

async function loadDrawer(options = {}) {
  if (!drawer.built || !drawer.open) return;
  const seq = ++drawer.seq;
  const tab = drawer.tab;
  const validate = options.validate === undefined ? tab === "issues" : Boolean(options.validate);
  drawer.loading = true;
  drawer.error = null;
  if (validate) drawer.validationError = null;
  renderDrawer();

  try {
    const statusResult = await Promise.allSettled([dataClient.config.getStatus()]);
    if (seq !== drawer.seq || !drawer.open) return;
    if (statusResult[0].status === "fulfilled" && statusResult[0].value) {
      drawer.status = statusResult[0].value;
      applyDraftStatus(drawer.status);
    }

    let diff = null;
    let validation = null;
    if (tab === "issues" || tab === "diff") {
      const needsValidation = validate && tab === "issues";
      const results = await Promise.allSettled([
        dataClient.config.diffDraft(),
        needsValidation ? quietly(() => dataClient.config.validateDraft()) : Promise.resolve(null),
      ]);
      if (seq !== drawer.seq || !drawer.open) return;
      if (results[0].status === "fulfilled") diff = results[0].value;
      if (needsValidation) {
        if (results[1].status === "fulfilled" && results[1].value) validation = results[1].value;
        else if (results[1].status === "rejected") drawer.validationError = results[1].reason;
      }
    }

    if (seq !== drawer.seq || !drawer.open) return;
    if (diff) drawer.diff = diff;
    if (validation) {
      drawer.validation = validation;
      drawer.validationError = null;
      if (validation.checked_at) {
        if (drawer.status) drawer.status.last_validated_at = validation.checked_at;
        if (state.draft) state.draft.last_validated_at = validation.checked_at;
      }
    }

    if (tab === "history") {
      const revisionResult = await Promise.allSettled([dataClient.config.listRevisions()]);
      if (seq !== drawer.seq || !drawer.open) return;
      if (revisionResult[0].status === "fulfilled") drawer.revisions = revisionResult[0].value;
      else drawer.revisions = null;
    }

    drawer.loading = false;
    drawer.error = null;
    renderDrawer();
    if (options.notify) announceValidation();
  } catch (error) {
    if (seq !== drawer.seq || !drawer.open) return;
    drawer.loading = false;
    drawer.error = error;
    renderDrawer();
    if (options.notify) toast(`读取草稿失败：${errorMessageOf(error)}`, { tone: "danger" });
  }
}

function announceValidation() {
  if (drawer.validationError) {
    toast(`校验失败：${errorMessageOf(drawer.validationError)}`, { tone: "danger", title: "校验未完成" });
    return;
  }
  const validation = drawer.validation;
  if (!validation) {
    toast("校验未返回结果", { tone: "warning" });
    return;
  }
  const errors = Array.isArray(validation.errors) ? validation.errors : [];
  const warnings = Array.isArray(validation.warnings) ? validation.warnings : [];
  if (errors.length > 0 || validation.valid === false) {
    toast(`校验发现 ${errors.length} 处错误、${warnings.length} 处警告`, {
      tone: "danger",
      title: "配置校验未通过",
    });
  } else if (warnings.length > 0) {
    toast(`校验通过，但存在 ${warnings.length} 处警告`, { tone: "warning", title: "配置校验" });
  } else {
    toast("校验通过，未发现配置错误", { tone: "success", title: "配置校验" });
  }
}

function updateDrawerSubtitle() {
  if (!drawer.subtitle) return;
  const status = state.draft || drawer.status;
  if (!status) {
    drawer.subtitle.textContent = "校验、差异与版本历史";
    return;
  }
  if (isConflictStatus(status)) {
    drawer.subtitle.textContent = `基线 Rev #${status.base_revision} 与运行 Rev #${status.active_revision} 冲突，需合并或丢弃`;
  } else if (isDirtyStatus(status)) {
    const count = Number(status.changed_count) || (Array.isArray(status.changed_paths) ? status.changed_paths.length : 0);
    drawer.subtitle.textContent = `${count} 项未发布变更 · 基线 Rev #${status.base_revision}`;
  } else {
    drawer.subtitle.textContent = `已与运行版本 Rev #${status.active_revision === undefined ? "—" : status.active_revision} 同步`;
  }
}

function updateDrawerFooter() {
  if (!drawer.built) return;
  const busy = drawer.busy;
  if (drawer.buttons.discard) drawer.buttons.discard.disabled = busy;
  if (drawer.buttons.validate) drawer.buttons.validate.disabled = busy;
  if (drawer.buttons.publish) drawer.buttons.publish.disabled = busy;
  if (drawer.buttons.simulate) drawer.buttons.simulate.disabled = busy;
}

function renderDrawer() {
  if (!drawer.built || !drawer.body) return;
  updateDrawerSubtitle();
  updateDrawerFooter();
  const body = drawer.body;
  body.replaceChildren();
  body.setAttribute("aria-busy", drawer.loading ? "true" : "false");
  if (drawer.loading) {
    const text = drawer.tab === "history" ? "正在加载版本历史…" : drawer.tab === "diff" ? "正在计算差异…" : "正在校验草稿…";
    body.append(loadingState(text));
    return;
  }
  if (drawer.error) {
    body.append(
      errorState(drawer.error, () => {
        void loadDrawer({ validate: drawer.tab === "issues" });
      }),
    );
    return;
  }
  if (drawer.tab === "issues") renderIssuesBody(body);
  else if (drawer.tab === "diff") renderDiffBody(body);
  else renderHistoryBody(body);
}

function panelBlock(title, content, actions) {
  const panel = el("div", { class: "el-panel" });
  const head = el("div", { class: "el-panel-head" });
  const titleNode = el("div", { class: "el-panel-title" });
  if (isNode(title)) titleNode.append(title);
  else titleNode.textContent = title === undefined || title === null ? "" : String(title);
  head.append(titleNode);
  if (actions) {
    const actionWrap = el("div", { class: "el-panel-actions" });
    appendAll(actionWrap, actions);
    if (actionWrap.childElementCount > 0) head.append(actionWrap);
  }
  const body = el("div", { class: "el-panel-body" });
  appendAll(body, content);
  panel.append(head, body);
  return panel;
}

function statusRows(status) {
  const conflict = isConflictStatus(status);
  const dirty = isDirtyStatus(status);
  return kvList([
    {
      label: "草稿状态",
      value: conflict ? "冲突，需合并" : dirty ? "未发布" : "已同步",
      tone: conflict ? "danger" : dirty ? "warning" : "success",
    },
    {
      label: "变更项",
      value: fmtInt(status.changed_count === undefined ? (Array.isArray(status.changed_paths) ? status.changed_paths.length : 0) : status.changed_count),
      mono: true,
    },
    { label: "基线版本", value: `Rev #${status.base_revision === undefined ? "—" : status.base_revision}`, mono: true },
    { label: "运行版本", value: `Rev #${status.active_revision === undefined ? "—" : status.active_revision}`, mono: true },
    {
      label: "最近更新",
      value: status.updated_at ? fmtRelative(status.updated_at) : "—",
      mono: true,
      title: status.updated_at ? fmtDateTime(status.updated_at) : "",
    },
    {
      label: "最近校验",
      value: status.last_validated_at ? fmtDateTime(status.last_validated_at) : "—",
      mono: true,
    },
  ]);
}

function safeTestIdPart(value, fallback = "item") {
  const text = value === undefined || value === null || value === "" ? fallback : String(value);
  return text.replace(/[^a-zA-Z0-9_-]+/g, "_");
}

const VALIDATION_FIELD_TESTIDS = {
  inter_tx_gap_ms: "inspector-inter-tx-gap",
  read_timeout_ms: "inspector-read-timeout",
  read_retries: "inspector-read-retries",
  offline_fail_threshold: "inspector-offline-fail-threshold",
  offline_probe_interval_ms: "inspector-offline-probe-interval",
  reconnect_backoff_ms: "inspector-backoff-min",
};

/** 将校验错误路径映射到可跳转的路由与可聚焦的选择器（规范 §4.1）。 */
function validationTargetFor(entry) {
  if (!entry || typeof entry !== "object") return null;
  const path = String(entry.path || "");
  const entityId = entry.entity_id ? String(entry.entity_id) : "";
  const tokens = path.split(".");
  const last = tokens[tokens.length - 1] || "";
  if (path.startsWith("modbus_slave")) {
    const mappingId = entityId || (tokens[1] === "mappings" ? tokens[2] : "");
    return {
      hash: "#/slave",
      selectors: mappingId
        ? [
            `[data-testid="slave-mapping-row-${safeTestIdPart(mappingId)}"]`,
            `[data-testid="slave-range-${safeTestIdPart(mappingId)}"]`,
          ]
        : ["[data-testid=slave-mapping-table]"],
    };
  }
  if (tokens[0] === "channels") {
    const id = tokens[1] || entityId;
    const fieldSelector = VALIDATION_FIELD_TESTIDS[last]
      ? `[data-testid="${VALIDATION_FIELD_TESTIDS[last]}"]`
      : null;
    return {
      hash: `#/devices?channel=${encodeURIComponent(id)}`,
      selectors: [fieldSelector, id ? `[data-testid="tree-channel-${safeTestIdPart(id)}"]` : null].filter(Boolean),
    };
  }
  if (tokens[0] === "devices") {
    const id = tokens[1] || entityId;
    return {
      hash: `#/devices?device=${encodeURIComponent(id)}`,
      selectors: id ? [`[data-testid="tree-device-${safeTestIdPart(id)}"]`] : ["[data-testid=device-tree]"],
    };
  }
  if (tokens[0] === "templates") {
    return { hash: "#/templates", selectors: ["[data-testid=template-editor]", "[data-testid=template-list]"] };
  }
  if (tokens[0] === "rules") {
    const id = tokens[1] || entityId;
    return {
      hash: "#/rules",
      selectors: [id ? `[data-testid="rule-row-${safeTestIdPart(id)}"]` : "[data-testid=rule-list]"],
    };
  }
  if (tokens[0] === "scripts") {
    return { hash: "#/rules", selectors: ["[data-testid=script-list]"] };
  }
  if (tokens[0] === "forward_targets") {
    const id = tokens[1] || entityId;
    return { hash: id ? `#/forwarding?target=${encodeURIComponent(id)}` : "#/forwarding", selectors: null };
  }
  if (tokens[0] === "system" || path === "schema_version") {
    const key = path === "schema_version" ? "" : last;
    return {
      hash: "#/settings",
      selectors: [key ? `[data-testid="setting-row-${safeTestIdPart(key)}"]` : "[data-testid=settings-content]"],
    };
  }
  return { hash: "#/overview", selectors: ["[data-testid=view-title]"] };
}

function focusValidationTarget(target) {
  for (const selector of target.selectors || []) {
    const node = document.querySelector(selector);
    if (!node) continue;
    const focusable = node.matches("input,select,textarea,button,a[href],[tabindex]")
      ? node
      : node.querySelector("input:not([disabled]),select:not([disabled]),textarea:not([disabled]),button:not([disabled]),a[href],[tabindex]");
    const finalTarget = focusable || node;
    try {
      node.scrollIntoView({ block: "center", inline: "nearest" });
    } catch {
      /* 部分环境不支持平滑滚动选项 */
    }
    focusNode(finalTarget);
    return true;
  }
  return false;
}

/** 关闭抽屉并跳转到对应实体，等待视图渲染后聚焦目标字段。 */
function jumpToValidationTarget(target) {
  if (!target) return;
  closeDraftDrawer({ restoreFocus: false });
  if (window.location.hash !== target.hash) navigate(target.hash);
  let tries = 0;
  const attempt = () => {
    if (focusValidationTarget(target)) return;
    tries += 1;
    if (tries < 60) setTimeout(attempt, 100);
  };
  setTimeout(attempt, 0);
}

function validationList(title, items, tone, iconName) {
  const wrap = el("div", { class: "el-vstack el-gap-4" });
  wrap.append(el("div", { class: "el-muted" }, title));
  items.forEach((entry, index) => {
    const item = entry && typeof entry === "object" ? entry : { message: String(entry) };
    const target = validationTargetFor(item);
    const row = el(target ? "button" : "div", {
      class: target
        ? "el-vstack el-gap-2 el-wrap-text el-validation-item is-clickable"
        : "el-vstack el-gap-2 el-wrap-text el-validation-item",
      type: target ? "button" : undefined,
      testId: `validation-item-${tone}-${index}`,
      title: target ? "点击跳转并聚焦到对应字段" : undefined,
    });
    const headRow = el("span", { class: "el-hstack el-wrap el-gap-4" });
    headRow.append(badge(item.code || "问题", tone, { icon: iconName, mono: true }));
    if (item.path) headRow.append(el("span", { class: "el-mono el-muted" }, item.path));
    if (item.entity_id) headRow.append(badge(item.entity_id, "neutral", { mono: true }));
    row.append(headRow);
    row.append(el("span", { class: "el-wrap-text", style: { display: "block" } }, item.message || item.code || ""));
    if (target) row.addEventListener("click", () => jumpToValidationTarget(target));
    wrap.append(row);
  });
  return wrap;
}

function buildValidationPanel(status) {
  const validation = drawer.validation;
  const content = [];
  if (!validation) {
    content.push(el("div", { class: "el-muted" }, "尚未校验。点击抽屉底部“校验”检查配置错误与警告。"));
  } else {
    const errors = Array.isArray(validation.errors) ? validation.errors : [];
    const warnings = Array.isArray(validation.warnings) ? validation.warnings : [];
    const headRow = el("div", { class: "el-hstack el-wrap el-gap-4" });
    if (validation.valid !== false && errors.length === 0) {
      headRow.append(badge("校验通过", "success", { icon: "check-circle" }));
    } else {
      headRow.append(badge(`${errors.length} 处错误`, "danger", { icon: "x-circle" }));
    }
    if (warnings.length > 0) headRow.append(badge(`${warnings.length} 处警告`, "warning", { icon: "alert-triangle" }));
    if (validation.checked_at) {
      headRow.append(el("span", { class: "el-muted el-mono" }, fmtDateTime(validation.checked_at)));
    }
    if (status && validation.checked_at && status.updated_at && Number(status.updated_at) > Number(validation.checked_at)) {
      headRow.append(badge("草稿已变更，需重新校验", "warning", { icon: "refresh" }));
    }
    content.push(headRow);
    if (errors.length > 0) content.push(validationList("错误（阻断发布）", errors, "danger", "x-circle"));
    else if (validation.valid !== false) content.push(el("div", { class: "el-muted" }, "未发现阻断发布的错误。"));
    if (warnings.length > 0) content.push(validationList("警告", warnings, "warning", "alert-triangle"));
  }
  if (drawer.validationError) {
    content.push(
      el("div", { class: "el-field-error", role: "alert" }, `校验请求失败：${errorMessageOf(drawer.validationError)}`),
    );
  }
  return panelBlock("校验结果", content);
}

function buildAffectedPanel() {
  const diff = drawer.diff;
  if (!diff) {
    return panelBlock(
      "受影响通道与热更新影响面",
      el("div", { class: "el-muted" }, "运行校验或打开 Diff 后显示受影响通道。"),
    );
  }
  const affected = Array.isArray(diff.channels_affected) ? diff.channels_affected : [];
  const unaffected = Array.isArray(diff.channels_unaffected) ? diff.channels_unaffected : [];
  const summary = diff.summary || {};
  const content = [];
  content.push(
    el(
      "div",
      { class: "el-hstack el-wrap el-gap-4" },
      badge(`新增 ${fmtInt(summary.added === undefined ? 0 : summary.added)}`, "success", { mono: true }),
      badge(`修改 ${fmtInt(summary.modified === undefined ? 0 : summary.modified)}`, "warning", { mono: true }),
      badge(`删除 ${fmtInt(summary.removed === undefined ? 0 : summary.removed)}`, "danger", { mono: true }),
      badge(
        `热重启通道 ${fmtInt(summary.hot_restart_channels === undefined ? affected.length : summary.hot_restart_channels)}`,
        "info",
        { mono: true },
      ),
    ),
  );
  if (affected.length > 0) {
    const list = el("div", { class: "el-vstack el-gap-4" });
    for (const channel of affected) {
      const row = el("div", { class: "el-hstack el-wrap el-gap-4 el-wrap-text" });
      row.append(badge(channel.name || channel.id || "通道", "warning", { icon: "refresh" }));
      if (channel.id) row.append(el("span", { class: "el-mono el-muted" }, channel.id));
      if (channel.reason) row.append(el("span", { class: "el-wrap-text el-muted" }, channel.reason));
      list.append(row);
    }
    content.push(list);
  } else {
    content.push(el("div", { class: "el-muted" }, "无通道需要热重启。"));
  }
  if (unaffected.length > 0) {
    content.push(el("div", { class: "el-muted" }, `其余 ${unaffected.length} 个通道继续采集，不受本次发布影响。`));
  }
  return panelBlock("受影响通道与热更新影响面", content);
}

function buildPublishResultPanel() {
  const result = drawer.lastPublish;
  if (!result) return null;
  const apply = result.apply_summary || {};
  const restarted = Array.isArray(apply.restarted_channels) ? apply.restarted_channels : [];
  const updated = Array.isArray(apply.updated_entities) ? apply.updated_entities : [];
  const skipped = Array.isArray(apply.skipped) ? apply.skipped : [];
  const content = [];
  const headRow = el("div", { class: "el-hstack el-wrap el-gap-4" });
  headRow.append(badge(`Rev #${result.revision}`, "success", { mono: true, icon: "check-circle" }));
  if (result.published_at) headRow.append(el("span", { class: "el-muted el-mono" }, fmtDateTime(result.published_at)));
  content.push(headRow);
  if (result.comment) content.push(el("div", { class: "el-wrap-text" }, result.comment));
  content.push(
    kvList([
      { label: "热重启通道", value: restarted.length > 0 ? restarted.join("、") : "无", mono: true },
      { label: "更新实体数", value: fmtInt(updated.length), mono: true },
      { label: "跳过实体", value: skipped.length > 0 ? String(skipped.length) : "无", mono: true },
    ]),
  );
  return panelBlock("最近发布结果", content);
}

function buildConflictPanel() {
  const status = state.draft || drawer.status || {};
  const base = status.base_revision === undefined ? "—" : status.base_revision;
  const active = status.active_revision === undefined ? "—" : status.active_revision;
  return banner({
    tone: "warning",
    icon: "git-compare",
    testId: "drawer-conflict-block",
    title: "草稿基线冲突（409）",
    message: `草稿基于 Rev #${base} 编辑，运行态已推进至 Rev #${active}。合并会保留本地变更并 rebase 到最新版本；丢弃会刷新为运行配置。`,
    actions: [
      {
        label: "合并并保留本地变更",
        variant: "secondary",
        icon: "git-compare",
        testId: "drawer-merge-conflict",
        onClick: () => void mergeConflict(),
      },
      {
        label: "丢弃本地草稿",
        variant: "ghost",
        icon: "trash",
        testId: "drawer-discard-conflict",
        onClick: () => void discardConflict(),
      },
    ],
  });
}

function renderIssuesBody(body) {
  const status = state.draft || drawer.status;
  if (isConflictStatus(status)) body.append(buildConflictPanel());
  if (status) body.append(panelBlock("草稿状态", statusRows(status)));
  else body.append(panelBlock("草稿状态", el("div", { class: "el-muted" }, "草稿状态未知。")));
  const publishPanel = buildPublishResultPanel();
  if (publishPanel) body.append(publishPanel);
  body.append(buildValidationPanel(status));
  body.append(buildAffectedPanel());
}

function diffValueText(value) {
  if (value === undefined || value === null) return "—";
  if (typeof value === "string") return value === "" ? "—" : value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return fmtValue(value);
  }
  try {
    const text = JSON.stringify(value);
    return text === undefined ? "—" : text;
  } catch (error) {
    return String(value);
  }
}

function diffValueNode(value) {
  const full = diffValueText(value);
  const display = full.length > 220 ? `${full.slice(0, 220)}…` : full;
  return el("span", { class: "el-mono el-wrap-text", title: full.length > 220 ? full.slice(0, 500) : undefined }, display);
}

function buildDiffGroupPanel(group) {
  const changeMeta = CHANGE_META[group.change] || { label: group.change || "变更", tone: "neutral" };
  const title = el(
    "span",
    { class: "el-hstack el-wrap el-gap-4" },
    el("span", null, `${MODULE_LABELS[group.module] || group.module || "配置"} · ${group.entity_name || group.entity_id || "实体"}`),
    badge(changeMeta.label, changeMeta.tone, { mono: true }),
  );
  const fields = Array.isArray(group.fields) ? group.fields : [];
  const fieldTable = table({
    columns: [
      { key: "label", label: "字段" },
      { key: "path", label: "路径", mono: true },
      { key: "before", label: "发布前", render: (row) => diffValueNode(row.before) },
      { key: "after", label: "草稿后", render: (row) => diffValueNode(row.after) },
    ],
    rows: fields,
    rowKey: (row, index) => `${row && row.path ? row.path : "field"}#${index}`,
    dense: true,
    ariaLabel: `${group.entity_name || group.entity_id || "实体"} 字段差异`,
    empty: "无字段差异",
  });
  return panelBlock(title, fieldTable);
}

function renderDiffBody(body) {
  const status = state.draft || drawer.status;
  if (isConflictStatus(status)) body.append(buildConflictPanel());
  const diff = drawer.diff;
  if (!diff) {
    body.append(panelBlock("Diff 对比", el("div", { class: "el-muted" }, "尚未加载差异。")));
    return;
  }
  const groups = Array.isArray(diff.groups) ? diff.groups : [];
  const summary = diff.summary || {};
  body.append(
    panelBlock(
      "变更摘要",
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-4" },
        badge(`新增 ${fmtInt(summary.added === undefined ? 0 : summary.added)}`, "success", { mono: true }),
        badge(`修改 ${fmtInt(summary.modified === undefined ? 0 : summary.modified)}`, "warning", { mono: true }),
        badge(`删除 ${fmtInt(summary.removed === undefined ? 0 : summary.removed)}`, "danger", { mono: true }),
        badge(`变更路径 ${fmtInt(Array.isArray(diff.changed_paths) ? diff.changed_paths.length : 0)}`, "neutral", { mono: true }),
      ),
    ),
  );
  if (groups.length === 0) {
    body.append(panelBlock("字段级差异", el("div", { class: "el-muted" }, "草稿与运行版本一致，没有可发布的差异。")));
  } else {
    for (const group of groups) body.append(buildDiffGroupPanel(group));
  }
  body.append(buildAffectedPanel());
}

function revisionStatusBadge(item, active) {
  if (active || item.status === "active") {
    return badge("当前运行", "success", { icon: "check-circle" });
  }
  if (item.status === "failed") return badge("发布失败", "danger", { icon: "x-circle" });
  return badge("历史版本", "neutral", { icon: "history" });
}

function nextRevisionNumber() {
  let max = Number(state.draft && state.draft.active_revision) || 0;
  if (state.health && Number(state.health.active_revision)) {
    max = Math.max(max, Number(state.health.active_revision));
  }
  const data = drawer.revisions;
  if (data && Array.isArray(data.items)) {
    for (const item of data.items) max = Math.max(max, Number(item.revision) || 0);
  }
  return max + 1;
}

function collectPayloadDiffs(before, after, path, out) {
  if (before === undefined && after === undefined) return;
  if (before === undefined) {
    out.push({ path, before: null, after, change: "added" });
    return;
  }
  if (after === undefined) {
    out.push({ path, before, after: null, change: "removed" });
    return;
  }
  const beforeIsObj = before && typeof before === "object" && !Array.isArray(before);
  const afterIsObj = after && typeof after === "object" && !Array.isArray(after);
  if (beforeIsObj && afterIsObj) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
      collectPayloadDiffs(before[key], after[key], path ? `${path}.${key}` : key, out);
    }
    return;
  }
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    out.push({ path, before, after, change: "modified" });
  }
}

async function showRevisionDiff(revision, trigger) {
  if (trigger) setBusy(trigger, true);
  try {
    const [detail, active] = await Promise.all([
      dataClient.config.getRevision(revision),
      dataClient.config.getActive(),
    ]);
    const before = detail && detail.payload ? { ...detail.payload } : {};
    const after = active ? { ...active } : {};
    for (const bundle of [before, after]) {
      delete bundle.base_revision;
      delete bundle.revision;
      delete bundle.exported_at;
    }
    const entries = [];
    collectPayloadDiffs(before, after, "", entries);
    const rows = entries.map((entry, index) => ({ ...entry, key: `${entry.path || "root"}#${index}` }));
    const diffTable = table({
      columns: [
        { key: "path", label: "字段路径", mono: true },
        { key: "before", label: `Rev #${revision}`, render: (row) => diffValueNode(row.before) },
        { key: "after", label: `当前 Rev #${active && active.revision !== undefined ? active.revision : "—"}`, render: (row) => diffValueNode(row.after) },
      ],
      rows,
      rowKey: (row) => row.key,
      dense: true,
      ariaLabel: `Rev #${revision} 与当前版本差异`,
      empty: "与当前运行版本无差异。",
    });
    const content = el(
      "div",
      { class: "el-vstack el-gap-8" },
      el("div", { class: "el-muted" }, `比较 Rev #${revision} 与当前运行版本；正值表示当前版本新值。`),
      diffTable,
    );
    openModal({
      title: `Rev #${revision} 与当前版本 Diff`,
      width: 860,
      testId: "revision-diff-modal",
      content,
      actions: [{ label: "关闭", variant: "secondary" }],
    });
  } catch (error) {
    toast(`读取版本差异失败：${errorMessageOf(error)}`, { tone: "danger" });
  } finally {
    if (trigger) setBusy(trigger, false);
  }
}

function buildRevisionCard(item, activeRevision) {
  const isActive = Boolean(item.is_active || item.status === "active" || Number(item.revision) === Number(activeRevision));
  const card = el("div", { class: "el-panel", testId: "revision-row", dataset: { revision: String(item.revision) } });
  const head = el("div", { class: "el-panel-head" });
  const title = el(
    "div",
    { class: "el-panel-title" },
    el(
      "span",
      { class: "el-hstack el-wrap el-gap-4" },
      el("span", { class: "el-mono" }, `Rev #${item.revision}`),
      revisionStatusBadge(item, isActive),
    ),
  );
  const actions = el("div", { class: "el-panel-actions" });
  const time = el(
    "span",
    { class: "el-muted el-mono", title: item.created_at ? fmtDateTime(item.created_at) : "" },
    item.created_at ? fmtDateTime(item.created_at) : "—",
  );
  actions.append(time);
  const viewBtn = button("查看快照", {
    variant: "ghost",
    icon: "eye",
    size: "sm",
    title: `查看 Rev #${item.revision} 完整配置快照`,
    testId: "revision-snapshot",
    onClick: () => void showRevisionSnapshot(item.revision, viewBtn),
  });
  actions.append(viewBtn);
  if (!isActive) {
    const diffBtn = button("与当前版本 Diff", {
      variant: "ghost",
      icon: "git-compare",
      size: "sm",
      testId: "revision-diff-current",
      title: `比较 Rev #${item.revision} 与当前运行版本`,
      onClick: () => void showRevisionDiff(item.revision, diffBtn),
    });
    actions.append(diffBtn);
    const rollbackBtn = button("回滚到此版本", {
      variant: "secondary",
      icon: "undo",
      size: "sm",
      testId: "revision-rollback",
      onClick: () => void requestRollback(item),
    });
    actions.append(rollbackBtn);
  }
  head.append(title, actions);
  const body = el("div", { class: "el-panel-body el-vstack el-gap-4" });
  body.append(el("div", { class: "el-wrap-text" }, item.comment ? String(item.comment) : "（无发布备注）"));
  if (item.schema_version !== undefined && item.schema_version !== null) {
    body.append(el("div", { class: "el-muted el-mono" }, `schema v${item.schema_version}`));
  }
  card.append(head, body);
  return card;
}

function renderHistoryBody(body) {
  const status = state.draft || drawer.status;
  if (isConflictStatus(status)) body.append(buildConflictPanel());
  const data = drawer.revisions;
  if (!data) {
    body.append(panelBlock("版本时间线", el("div", { class: "el-muted" }, "尚未加载版本历史。")));
    return;
  }
  const items = Array.isArray(data.items) ? data.items : [];
  const list = el("div", { class: "el-vstack el-gap-8" });
  if (items.length === 0) {
    list.append(el("div", { class: "el-muted" }, "暂无版本历史。"));
  } else {
    for (const item of items) list.append(buildRevisionCard(item, data.active_revision));
  }
  body.append(panelBlock("版本时间线", list));
  body.append(
    panelBlock(
      "原型：模拟外部发布（409）",
      el(
        "div",
        { class: "el-vstack el-gap-4" },
        el("div", { class: "el-muted" }, "点击抽屉底部的“模拟外部发布（409）”按钮，使运行版本前进而草稿基线落后，用于验证冲突横幅、合并与丢弃流程。"),
      ),
    ),
  );
}

/* -------------------------------------------------------------------------- */
/* 草稿操作                                                                    */
/* -------------------------------------------------------------------------- */

function handleValidateAction() {
  void openDraftDrawer("issues", { notify: true });
}

function handleHistoryAction() {
  void openDraftDrawer("history");
}

async function validateFromDrawer() {
  drawer.busy = true;
  updateDrawerFooter();
  try {
    await loadDrawer({ validate: true, notify: true });
  } finally {
    drawer.busy = false;
    updateDrawerFooter();
  }
}

async function discardDraft() {
  const confirmed = await confirmDialog({
    title: "丢弃草稿",
    message: "确定丢弃全部未发布的草稿更改并恢复到当前运行版本吗？此操作不可撤销。",
    confirmLabel: "丢弃草稿",
    cancelLabel: "取消",
    danger: true,
    testId: "discard-draft-modal",
    confirmTestId: "discard-draft-confirm",
  });
  if (!confirmed) return;
  drawer.busy = true;
  updateDrawerFooter();
  try {
    await quietly(() => dataClient.config.discardDraft());
    drawer.validation = null;
    drawer.validationError = null;
    drawer.diff = null;
    drawer.revisions = null;
    toast("已丢弃草稿，配置已与运行版本同步", { tone: "warning", title: "草稿已丢弃" });
    await refreshShell();
    if (drawer.open) await loadDrawer({ validate: true });
  } catch (error) {
    toast(`丢弃草稿失败：${errorMessageOf(error)}`, { tone: "danger" });
  } finally {
    drawer.busy = false;
    updateDrawerFooter();
  }
}

async function mergeConflict() {
  drawer.busy = true;
  updateDrawerFooter();
  try {
    await quietly(() => dataClient.config.resolveConflict("merge"));
    drawer.validation = null;
    drawer.validationError = null;
    drawer.diff = null;
    toast("已合并冲突：本地变更已 rebase 到最新运行版本", { tone: "success", title: "冲突已合并" });
    await refreshShell();
    if (drawer.open) await loadDrawer({ validate: true });
  } catch (error) {
    toast(`合并冲突失败：${errorMessageOf(error)}`, { tone: "danger" });
  } finally {
    drawer.busy = false;
    updateDrawerFooter();
  }
}

async function discardConflict() {
  drawer.busy = true;
  updateDrawerFooter();
  try {
    await quietly(() => dataClient.config.resolveConflict("discard"));
    drawer.validation = null;
    drawer.validationError = null;
    drawer.diff = null;
    toast("已丢弃本地草稿，并刷新到当前运行版本", { tone: "warning", title: "冲突已丢弃" });
    await refreshShell();
    if (drawer.open) await loadDrawer({ validate: true });
  } catch (error) {
    toast(`丢弃冲突草稿失败：${errorMessageOf(error)}`, { tone: "danger" });
  } finally {
    drawer.busy = false;
    updateDrawerFooter();
  }
}

async function discardConflictFromBanner() {
  const confirmed = await confirmDialog({
    title: "丢弃冲突草稿",
    message: "将丢弃本地未发布的更改并使用运行版本刷新草稿，此操作不可撤销。",
    confirmLabel: "丢弃并刷新",
    danger: true,
    testId: "banner-conflict-discard-modal",
    confirmTestId: "banner-conflict-discard-confirm",
  });
  if (!confirmed) return;
  try {
    await quietly(() => dataClient.config.resolveConflict("discard"));
    drawer.validation = null;
    drawer.diff = null;
    toast("已丢弃本地草稿并刷新到运行版本", { tone: "warning" });
  } catch (error) {
    toast(`丢弃冲突草稿失败：${errorMessageOf(error)}`, { tone: "danger" });
  }
  await refreshShell();
  if (drawer.open) await loadDrawer({ validate: true });
}

async function simulateConflict() {
  drawer.busy = true;
  updateDrawerFooter();
  try {
    const result = await quietly(() => dataClient.config.simulateBaselineConflict());
    const activeRevision = result && result.active_revision !== undefined ? result.active_revision : "—";
    drawer.validation = null;
    drawer.validationError = null;
    drawer.diff = null;
    drawer.revisions = null;
    toast(`已模拟外部发布：运行版本前进至 Rev #${activeRevision}，草稿基线已落后`, {
      tone: "warning",
      title: "409 冲突已注入",
    });
    await refreshShell();
    if (drawer.open) await loadDrawer({ validate: false });
  } catch (error) {
    toast(`模拟外部发布失败：${errorMessageOf(error)}`, { tone: "danger" });
  } finally {
    drawer.busy = false;
    updateDrawerFooter();
  }
}

async function showRevisionSnapshot(revision, trigger) {
  if (trigger) setBusy(trigger, true);
  try {
    const detail = await dataClient.config.getRevision(revision);
    const content = el(
      "div",
      { class: "el-vstack el-gap-8" },
      kvList([
        { label: "版本", value: `Rev #${detail.revision}`, mono: true },
        { label: "状态", value: detail.status || "—", mono: true },
        { label: "备注", value: detail.comment || "（无备注）" },
        { label: "时间", value: detail.created_at ? fmtDateTime(detail.created_at) : "—", mono: true },
      ]),
      jsonBlock(detail.payload, { title: "payload", maxHeight: 360, copyable: false }),
    );
    openModal({
      title: `Revision #${revision} 快照`,
      width: 760,
      testId: "revision-snapshot-modal",
      content,
      actions: [{ label: "关闭", variant: "secondary" }],
    });
  } catch (error) {
    toast(`读取版本快照失败：${errorMessageOf(error)}`, { tone: "danger" });
  } finally {
    if (trigger) setBusy(trigger, false);
  }
}

async function requestRollback(item) {
  const next = nextRevisionNumber();
  const confirmed = await confirmDialog({
    title: `回滚到 Rev #${item.revision}`,
    message: `将当前运行配置回滚到 Rev #${item.revision}。回滚将生成新版本 #${next} 恢复目标配置，历史采集数据与已执行的物理设备动作不会被回滚。`,
    confirmLabel: "回滚并发布",
    cancelLabel: "取消",
    danger: true,
    testId: "rollback-modal",
    confirmTestId: "rollback-confirm",
  });
  if (!confirmed) return;
  drawer.busy = true;
  updateDrawerFooter();
  try {
    const result = await quietly(() => dataClient.config.rollbackRevision(item.revision));
    drawer.lastPublish = result;
    drawer.validation = null;
    drawer.validationError = null;
    drawer.diff = null;
    drawer.revisions = null;
    toast(`已回滚至 Rev #${item.revision}，生成新版本 Rev #${result.revision}`, {
      tone: "success",
      title: "回滚完成",
    });
    await refreshShell();
    if (drawer.open) await loadDrawer({ validate: true });
  } catch (error) {
    toast(`回滚失败：${errorMessageOf(error)}`, { tone: "danger" });
  } finally {
    drawer.busy = false;
    updateDrawerFooter();
  }
}

function openPublishModal() {
  const commentInput = el("textarea", {
    class: "el-textarea",
    rows: 3,
    placeholder: "可留空；备注会记录在版本历史中。",
    testId: "publish-comment",
    ariaLabel: "发布备注",
    spellcheck: "false",
  });
  const errorBox = el("div", { class: "el-field-error", role: "alert", hidden: true });
  const content = el(
    "div",
    { class: "el-vstack el-gap-8" },
    el(
      "label",
      { class: "el-field" },
      el("span", { class: "el-field-label" }, "发布备注"),
      commentInput,
      el("span", { class: "el-field-hint" }, "备注会记录在版本历史中，可留空。"),
    ),
    errorBox,
  );

  let modal = null;
  const cancelBtn = button("取消", {
    variant: "secondary",
    onClick: () => {
      if (modal) modal.close("cancel");
    },
  });
  const confirmBtn = button("确认发布", {
    variant: "primary",
    icon: "upload",
    testId: "publish-confirm",
  });
  modal = openModal({
    title: "发布配置",
    description:
      "发布前会检查在途控制：若受影响通道存在在途控制，将最多等待 3s 让其排空；随后生成新的 Revision 并应用到运行态，受影响通道会按计划热重启。",
    width: 560,
    testId: "publish-modal",
    content,
    actions: [cancelBtn, confirmBtn],
    initialFocus: () => commentInput,
  });
  confirmBtn.addEventListener("click", () => {
    if (confirmBtn.disabled) return;
    void submitPublish(commentInput, errorBox, confirmBtn, modal);
  });
}

async function submitPublish(commentInput, errorBox, confirmBtn, modal) {
  errorBox.hidden = true;
  errorBox.textContent = "";
  setBusy(confirmBtn, true);
  try {
    const comment = commentInput && typeof commentInput.value === "string" ? commentInput.value.trim() : "";
    const result = await quietly(() => dataClient.config.publishDraft(comment));
    drawer.lastPublish = result;
    drawer.validation = null;
    drawer.validationError = null;
    drawer.diff = null;
    drawer.revisions = null;
    if (modal) modal.close("published");
    toast(`已发布 Rev #${result.revision}`, {
      tone: "success",
      title: "配置发布成功",
      action: {
        label: "查看摘要",
        onClick: () => {
          void openDraftDrawer("issues");
        },
      },
    });
    await refreshShell();
    if (drawer.open) {
      if (drawer.tab !== "issues") setDrawerTabProgrammatic("issues");
      await loadDrawer({ validate: true });
    }
  } catch (error) {
    setBusy(confirmBtn, false);
    const message = errorMessageOf(error);
    errorBox.textContent = message;
    errorBox.hidden = false;
    if (error && (error.status === 409 || error.code === "REVISION_CONFLICT")) {
      toast("草稿基于旧版本编辑（409），请先合并或丢弃冲突", {
        tone: "danger",
        title: "发布被拒绝",
      });
      if (modal) modal.close("conflict");
      void refreshShell();
      void openDraftDrawer("issues");
      return;
    }
    if (error && error.code === "CONFIG_VALIDATION_FAILED") {
      const details = Array.isArray(error.details) ? error.details : [];
      drawer.validation = { valid: false, errors: details, warnings: [], checked_at: Date.now() };
      drawer.validationError = null;
      toast(`发布失败：${message}`, { tone: "danger", title: "配置校验未通过" });
      if (!drawer.open) {
        void openDraftDrawer("issues", { validate: false });
      } else {
        if (drawer.tab !== "issues") setDrawerTabProgrammatic("issues");
        await loadDrawer({ validate: false });
      }
      return;
    }
    toast(`发布失败：${message}`, { tone: "danger" });
    if (drawer.open) await loadDrawer({ validate: false });
  }
}

/* -------------------------------------------------------------------------- */
/* 场景切换与视图重挂载                                                        */
/* -------------------------------------------------------------------------- */

function updateScenarioValue() {
  if (!els.scenarioSelect || dataClient.adapterKind !== "mock") return;
  const value = state.scenario;
  if (!value) return;
  const options = Array.from(els.scenarioSelect.options || []);
  if (options.some((option) => option.value === value)) els.scenarioSelect.value = value;
}

function updateScenarioDisabled(disabled) {
  if (els.scenarioSelect && dataClient.adapterKind === "mock") {
    els.scenarioSelect.disabled = Boolean(disabled);
  }
}

async function switchScenario(id) {
  const next = String(id === undefined || id === null ? "" : id).trim();
  if (!next || state.scenarioBusy) {
    updateScenarioValue();
    return;
  }
  state.scenarioBusy = true;
  updateScenarioDisabled(true);
  try {
    await dataClient.system.setScenario(next);
    state.scenario = next;
  } catch (error) {
    toast(`切换模拟场景失败：${errorMessageOf(error)}`, { tone: "danger" });
  } finally {
    state.scenarioBusy = false;
    updateScenarioDisabled(false);
    updateScenarioValue();
    updateMoreMenu();
  }
}

function closeOpenDialogs() {
  const dialogs = document.querySelectorAll("dialog.el-modal[open]");
  for (const dialog of dialogs) {
    try {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    } catch (error) {
      /* 已关闭的对话框忽略 */
    }
  }
}

function handleScenarioEvent(payload) {
  try {
    const id = payload && (payload.scenario || payload.id);
    if (typeof id === "string" && id !== "") state.scenario = id;
    updateScenarioValue();
    updateMoreMenu();
    closeOpenDialogs();
    if (drawer.open) closeDraftDrawer({ restoreFocus: false });
    const active = document.activeElement;
    const focusInOverlay = Boolean(
      active &&
      ((drawer.root && drawer.root.contains(active)) || (els.nav && els.nav.contains(active))),
    );
    if (focusInOverlay) focusNode(els.view);
    if (state.navOpen) setNavOpen(false, { restoreFocus: false });
    drawer.status = null;
    drawer.validation = null;
    drawer.validationError = null;
    drawer.diff = null;
    drawer.revisions = null;
    drawer.lastPublish = null;
    drawer.loading = false;
    drawer.error = null;
    state.draft = null;
    state.bannerKey = "";
    state.shellSeq += 1;
    syncDraftPill();
    renderBanners();
    void refreshShell();
    void refreshNavBadges(true);
    void render(parseRoute(currentHash()));
  } catch (error) {
    console.warn("[app] 场景切换处理失败", error);
  }
}

/* -------------------------------------------------------------------------- */
/* 数据事件、全局错误与生命周期                                                */
/* -------------------------------------------------------------------------- */

function onDraftEvent() {
  scheduleShellRefresh(50);
  if (state.draftEventSuppress > 0) return;
  if (!drawer.open) return;
  if (state.drawerReloadTimer) clearTimeout(state.drawerReloadTimer);
  state.drawerReloadTimer = setTimeout(() => {
    state.drawerReloadTimer = null;
    if (drawer.open) void loadDrawer({ validate: false });
  }, 120);
}

function subscribeDataEvents() {
  dataUnsubs.push(
    dataClient.on("tick", () => {
      scheduleShellRefresh(SHELL_MIN_INTERVAL_MS);
    }),
  );
  dataUnsubs.push(
    dataClient.on("health", () => {
      scheduleShellRefresh(100);
    }),
  );
  dataUnsubs.push(dataClient.on("draft", () => onDraftEvent()));
  dataUnsubs.push(
    dataClient.on("control", () => {
      scheduleShellRefresh(SHELL_MIN_INTERVAL_MS);
    }),
  );
  dataUnsubs.push(
    dataClient.on("scenario", (payload) => {
      handleScenarioEvent(payload);
    }),
  );
}

function surfaceRuntimeError(message) {
  const now = Date.now();
  if (now - state.runtimeToastAt < 3000) return;
  state.runtimeToastAt = now;
  toast(message, { tone: "danger", title: "运行时错误" });
}

function onWindowError(event) {
  if (!event) return;
  if (event.target && event.target !== window && event.target !== document) return;
  const message = event.error && event.error.message ? event.error.message : event.message;
  if (!message) return;
  if (/ResizeObserver loop/i.test(message)) return;
  if (typeof event.preventDefault === "function") event.preventDefault();
  surfaceRuntimeError(String(message));
}

function onUnhandledRejection(event) {
  if (!event) return;
  const reason = event.reason;
  const message = reason && reason.message
    ? reason.message
    : typeof reason === "string"
      ? reason
      : "未处理的异步错误";
  if (typeof event.preventDefault === "function") event.preventDefault();
  surfaceRuntimeError(String(message));
}

function onGlobalKeydown(event) {
  if (!event || event.defaultPrevented) return;
  if (document.querySelector("dialog.el-modal[open]")) return;
  if (event.key === "Escape") {
    if (drawer.open) {
      event.preventDefault();
      closeDraftDrawer({ restoreFocus: true });
      return;
    }
    if (state.navOpen) {
      event.preventDefault();
      setNavOpen(false, { restoreFocus: true });
    }
    return;
  }
  if (event.key === "Tab" && drawer.open) {
    trapDrawerFocus(event);
    return;
  }
  if (event.key === "Tab" && state.navOpen) {
    trapNavFocus(event);
    return;
  }
  const isSearch = (event.key === "k" || event.key === "K") && (event.ctrlKey || event.metaKey) && !event.altKey;
  if (isSearch && !drawer.open) {
    event.preventDefault();
    focusViewSearch();
  }
}

function focusViewSearch() {
  const handle = state.activeHandle;
  if (handle && typeof handle.focusSearch === "function") {
    try {
      const result = handle.focusSearch();
      if (result === false) toast("当前视图没有可搜索的内容", { tone: "info" });
    } catch (error) {
      toast("当前视图没有可搜索的内容", { tone: "info" });
    }
    return;
  }
  toast("当前视图没有可搜索的内容", { tone: "info" });
}

function onPageHide(event) {
  if (event && event.persisted) return;
  cleanup();
}

function bindGlobalListeners() {
  lifeAbort = new AbortController();
  const signal = lifeAbort.signal;
  document.addEventListener("keydown", onGlobalKeydown, { signal });
  window.addEventListener("hashchange", () => {
    closeNav(false);
    void handleHashChange();
  }, { signal });
  window.addEventListener("error", onWindowError, { capture: true, signal });
  window.addEventListener("unhandledrejection", onUnhandledRejection, { signal });
  window.addEventListener("pagehide", onPageHide, { signal });

  if (els.app) {
    if (typeof ResizeObserver === "function") {
      state.resizeObserver = new ResizeObserver(() => applyLayout());
      state.resizeObserver.observe(els.app);
    } else {
      window.addEventListener("resize", () => applyLayout(), { signal });
    }
  }
}

function cleanup() {
  if (state.cleanupStarted) return;
  state.cleanupStarted = true;
  if (lifeAbort) {
    try {
      lifeAbort.abort();
    } catch (error) {
      /* 忽略重复 abort */
    }
  }
  if (appearanceUnsub) {
    try {
      appearanceUnsub();
    } catch (error) {
      /* 忽略订阅清理异常 */
    }
    appearanceUnsub = null;
  }
  while (dataUnsubs.length > 0) {
    const unsubscribe = dataUnsubs.pop();
    try {
      unsubscribe();
    } catch (error) {
      /* 忽略订阅清理异常 */
    }
  }
  layoutSubs.clear();
  if (state.shellTimer) {
    clearTimeout(state.shellTimer);
    state.shellTimer = null;
  }
  if (state.badgeTimer) {
    clearTimeout(state.badgeTimer);
    state.badgeTimer = null;
  }
  if (state.drawerReloadTimer) {
    clearTimeout(state.drawerReloadTimer);
    state.drawerReloadTimer = null;
  }
  if (state.resizeObserver) {
    state.resizeObserver.disconnect();
    state.resizeObserver = null;
  }
  const handle = state.activeHandle;
  state.activeHandle = null;
  if (handle && typeof handle.destroy === "function") {
    try {
      handle.destroy();
    } catch (error) {
      /* 页面卸载时忽略视图清理异常 */
    }
  }
  try {
    closeDraftDrawer({ restoreFocus: false });
  } catch (error) {
    /* 忽略抽屉清理异常 */
  }
}

/* -------------------------------------------------------------------------- */
/* 启动                                                                       */
/* -------------------------------------------------------------------------- */

// 浏览器在缺少 favicon 声明时会请求 /favicon.ico 并产生 404；
// 插件包已随附 web/icon.svg，这里提前声明，避免验收把该请求视为资源错误。
function ensureFavicon() {
  if (!document.head) return;
  if (document.head.querySelector('link[rel="icon"]')) return;
  const link = document.createElement("link");
  link.rel = "icon";
  link.type = "image/svg+xml";
  link.href = "./icon.svg";
  document.head.append(link);
}

ensureFavicon();

async function boot() {
  initThemeSync();
  buildShell();
  applyLayout();
  bindGlobalListeners();
  subscribeDataEvents();
  appearanceUnsub = subscribeAppearance(() => updateThemeMenu());

  if (!window.location.hash || window.location.hash === "#") {
    window.history.replaceState(null, "", "#/overview");
  }
  let route = parseRoute(currentHash());
  if (!ROUTES[route.name]) {
    window.history.replaceState(null, "", buildHash("overview", {}));
    route = parseRoute("#/overview");
  }
  state.committedHash = route.raw;
  updateScenarioValue();

  // 先挂载视图，再读取壳层数据，避免慢适配器阻塞首屏。
  await render(route);

  if (dataClient.adapterKind === "mock") {
    try {
      const scenario = await dataClient.system.getScenario();
      if (typeof scenario === "string" && scenario !== "") {
        state.scenario = scenario;
        updateScenarioValue();
        updateMoreMenu();
      }
    } catch (error) {
      /* 适配器未提供场景信息时保持默认值 */
    }
  }

  await refreshShell();
  state.booted = true;
}

boot().catch((error) => {
  surfaceRuntimeError(`工作台启动失败：${errorMessageOf(error)}`);
});
