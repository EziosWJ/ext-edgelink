/**
 * web/views/data.js — 数据管理（SQLite 配额、实时快照、历史查询、故障与控制审计）。
 *
 * 信息架构：顶部 SQLite 配额面板（历史 / 续传队列 / 磁盘 / 文件 / 保留 / WAL 掉电窗口），
 * 下方 4 个页签共享同一份实时快照缓存：
 *   1. 实时测点快照：跨设备扁平表，搜索/质量过滤、64 位 value_str 精确展示、行详情。
 *   2. 历史数据查询：设备→测点联动、时间预设或起止时间、SVG 曲线与游标分页。
 *   3. 故障事件记录：实体类型/未恢复/关键字过滤，恢复时间与持续时长。
 *   4. 控制审计日志：设备/状态/来源过滤，分步 TX/RX Hex 详情与 cleanup_error。
 *
 * 刷新策略：tick / health / control / scenario 事件经 1.1s 节流合并，只刷新当前页签
 * 所需数据；重建表格时恢复横向/纵向滚动，筛选控件不重建，因此筛选与滚动保持稳定。
 * 核心离线时保留最后数据并暂停历史查询；存储降级时行内提示历史写入暂停，不重复全局横幅。
 */

import {
  el,
  icon,
  iconButton,
  button,
  badge,
  qualityBadge,
  controlBadge,
  severityBadge,
  tabs,
  segmented,
  searchInput,
  select,
  input,
  field,
  formGrid,
  checkbox,
  kvList,
  table,
  progressBar,
  emptyState,
  loadingState,
  errorState,
  openModal,
  trendChart,
  jsonBlock,
  spacer,
} from "../components.js";
import {
  fmtNumber,
  fmtInt,
  fmtValue,
  fmtValueStr,
  fmtBytes,
  fmtPercent,
  fmtDuration,
  fmtLatency,
  fmtTime,
  fmtDateTime,
  fmtHex,
  qualityLabel,
  taskModeLabel,
  controlStatusLabel,
} from "../format.js";

/* -------------------------------------------------------------------------- */
/* 常量与展示映射                                                              */
/* -------------------------------------------------------------------------- */

const REFRESH_MIN_MS = 1100;
const SEARCH_DEBOUNCE_MS = 220;
const HISTORY_LIMIT = 120;
const MB = 1024 * 1024;
const DEFAULT_HISTORY_MAX_MB = 256;
const DEFAULT_QUEUE_MAX_MB = 64;

const TAB_IDS = new Set(["snapshot", "history", "faults", "audit"]);

const TAB_ITEMS = [
  { id: "snapshot", label: "实时测点快照", icon: "database", testId: "data-tab-snapshot" },
  { id: "history", label: "历史数据查询", icon: "history", testId: "data-tab-history" },
  { id: "faults", label: "故障事件记录", icon: "alert-triangle", testId: "data-tab-faults" },
  { id: "audit", label: "控制审计日志", icon: "terminal", testId: "data-tab-audit" },
];

const QUALITY_FILTER_OPTIONS = [
  { value: "all", label: "全部质量" },
  { value: "abnormal", label: "异常（非 good）" },
  { value: "good", label: "良好 (good)" },
  { value: "init", label: "初始化 (init)" },
  { value: "bad_comm", label: "通信中断 (bad_comm)" },
  { value: "invalid", label: "无效 (invalid)" },
  { value: "stale", label: "过期 (stale)" },
  { value: "paused", label: "暂停 (paused)" },
];

const ENTITY_TYPE_META = {
  channel: { label: "通道", tone: "info", icon: "network" },
  device: { label: "设备", tone: "neutral", icon: "cpu" },
  task: { label: "任务", tone: "neutral", icon: "clock" },
  storage: { label: "存储", tone: "danger", icon: "disk" },
  forward: { label: "转发", tone: "warning", icon: "send" },
};

const ENTITY_TYPE_OPTIONS = [
  { value: "all", label: "全部实体" },
  { value: "channel", label: "通道 (channel)" },
  { value: "device", label: "设备 (device)" },
  { value: "task", label: "任务 (task)" },
  { value: "storage", label: "存储 (storage)" },
  { value: "forward", label: "转发 (forward)" },
];

const FAULT_EVENT_LABELS = {
  offline: "设备离线",
  degraded: "通信降级",
  disconnected: "连接中断",
  crc_error: "CRC 校验错误",
  crc_error_spike: "CRC 错误升高",
  invalid_value: "值越界",
  paused: "任务暂停",
  disk_full: "磁盘满",
  disk_low: "磁盘不足",
  queue_backlog: "队列积压",
  recovered: "已恢复",
};

const AUDIT_STATUS_OPTIONS = [
  { value: "all", label: "全部状态" },
  { value: "accepted", label: controlStatusLabel("accepted") },
  { value: "running", label: controlStatusLabel("running") },
  { value: "succeeded", label: controlStatusLabel("succeeded") },
  { value: "failed", label: controlStatusLabel("failed") },
  { value: "unknown_timeout", label: controlStatusLabel("unknown_timeout") },
  { value: "rejected", label: controlStatusLabel("rejected") },
];

const AUDIT_SOURCE_OPTIONS = [
  { value: "all", label: "全部来源" },
  { value: "api", label: "API" },
  { value: "mqtt", label: "MQTT 转发" },
  { value: "modbus_slave", label: "Modbus 从站" },
  { value: "rule", label: "规则联动" },
  { value: "lua", label: "Lua 脚本" },
];

const STEP_TYPE_LABELS = {
  modbus_write: "写寄存器",
  delay: "延时等待",
  read_back: "读回校验",
  modbus_read: "读取寄存器",
  check_point: "前置检查",
};

const STEP_STATUS_META = {
  pending: { label: "待执行", tone: "neutral", icon: "clock" },
  running: { label: "执行中", tone: "info", icon: "activity" },
  succeeded: { label: "成功", tone: "success", icon: "check-circle" },
  failed: { label: "失败", tone: "danger", icon: "x-circle" },
  unknown_timeout: { label: "结果未知", tone: "warning", icon: "alert-triangle" },
  skipped: { label: "已跳过", tone: "disabled", icon: "minus" },
};

const HISTORY_POLICY_LABELS = {
  none: "不记录",
  periodic: "周期采样",
  on_change: "变化记录",
  deadband: "死区记录",
  all: "全量记录",
  on_event: "事件记录",
};

const NUMERIC_DATA_TYPES = new Set([
  "int16",
  "uint16",
  "int32",
  "uint32",
  "int64",
  "uint64",
  "float32",
  "float64",
]);

const RANGE_OPTIONS = [
  { value: "15m", label: "15m", testId: "history-range-15m" },
  { value: "1h", label: "1h", testId: "history-range-1h" },
  { value: "6h", label: "6h", testId: "history-range-6h" },
  { value: "24h", label: "24h", testId: "history-range-24h" },
  { value: "7d", label: "7d", testId: "history-range-7d" },
  { value: "custom", label: "自定义", testId: "history-range-custom" },
];

const RANGE_SPANS = {
  "15m": 15 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

const TONE_COLOR = {
  danger: "--godesk-danger",
  warning: "--godesk-warning",
  success: "--godesk-success",
  info: "--godesk-info",
  neutral: "--godesk-muted",
  accent: "--godesk-accent",
};

const TONE_TINT = {
  danger: "--el-tint-danger",
  warning: "--el-tint-warning",
  info: "--el-tint-info",
  neutral: "--el-tint-neutral",
};

/* -------------------------------------------------------------------------- */
/* 纯工具                                                                      */
/* -------------------------------------------------------------------------- */

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function safeId(value, fallback = "item") {
  const text = value === undefined || value === null ? "" : String(value);
  const cleaned = text.replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || fallback;
}

function errorMessage(error) {
  if (error === null || error === undefined) return "未知错误";
  if (typeof error === "string") return error;
  if (error.message !== undefined && error.message !== null && error.message !== "") {
    return String(error.message);
  }
  return String(error);
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function localInputValue(ms) {
  const date = new Date(Number(ms));
  if (Number.isNaN(date.getTime())) return "";
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  );
}

function parseLocalInput(text) {
  const value = String(text || "").trim();
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

function isNumericPoint(point) {
  return Boolean(point) && NUMERIC_DATA_TYPES.has(String(point.data_type));
}

function historyPolicyText(point) {
  const history = point && point.history ? point.history : {};
  const policy = history.policy || "none";
  const label = HISTORY_POLICY_LABELS[policy] || String(policy);
  if (policy === "periodic" && history.interval_ms) {
    return `${label} · 每 ${fmtDuration(history.interval_ms)}`;
  }
  if (policy === "deadband") {
    const deadband = history.deadband === undefined ? "" : `死区 ${fmtValue(history.deadband)}`;
    const interval = history.min_interval_ms ? `最小间隔 ${fmtDuration(history.min_interval_ms)}` : "";
    return [label, deadband, interval].filter(Boolean).join(" · ");
  }
  return label;
}

function displayPointValue(point) {
  if (!point) return "—";
  if (point.data_type === "bool" || point.data_type === "string") {
    return fmtValue(point.value);
  }
  return fmtValueStr(point.value, point.value_str);
}

function displayLastGoodValue(point) {
  if (!point) return "—";
  if (point.data_type === "bool" || point.data_type === "string") {
    return point.last_good_value === null || point.last_good_value === undefined
      ? "—"
      : fmtValue(point.last_good_value);
  }
  return fmtValueStr(point.last_good_value, point.last_good_str);
}

function rawText(point) {
  if (!point) return "—";
  if (point.raw_str !== undefined && point.raw_str !== null && String(point.raw_str) !== "") {
    return String(point.raw_str);
  }
  if (Array.isArray(point.raw)) return fmtHex(point.raw) || "—";
  if (typeof point.raw === "number") return fmtValue(point.raw);
  if (typeof point.raw === "string" && point.raw.trim() !== "") return point.raw;
  return "—";
}

function valueTitle(point) {
  if (!point) return "";
  const unit = point.unit ? ` ${point.unit}` : "";
  return `${point.name}：${displayPointValue(point)}${unit} · 质量 ${qualityLabel(point.quality)} · Raw ${rawText(point)}`;
}

function qualityHighlightTone(quality) {
  if (quality === "bad_comm" || quality === "invalid") return "danger";
  if (quality === "stale" || quality === "paused" || quality === "init") return "warning";
  return null;
}

function entityTypeBadge(type) {
  const meta = ENTITY_TYPE_META[type] || { label: String(type || "未知"), tone: "neutral", icon: "help-circle" };
  return badge(meta.label, meta.tone, { icon: meta.icon, title: type ? `${meta.label} (${type})` : meta.label });
}

function eventTypeLabel(type) {
  return FAULT_EVENT_LABELS[type] || String(type || "—");
}

function sourceLabel(source) {
  const text = String(source || "");
  if (!text) return "—";
  if (text === "api") return "API";
  if (text === "modbus_slave") return "Modbus 从站";
  if (text.startsWith("mqtt:")) return `MQTT · ${text.slice(5)}`;
  if (text.startsWith("rule:")) return `规则 · ${text.slice(5)}`;
  if (text.startsWith("lua:")) return `Lua · ${text.slice(4)}`;
  return text;
}

function stepTypeLabel(type) {
  return STEP_TYPE_LABELS[type] || String(type || "—");
}

function stepStatusBadge(status) {
  const meta = STEP_STATUS_META[status] || { label: String(status || "未知"), tone: "neutral", icon: "help-circle" };
  return badge(meta.label, meta.tone, { icon: meta.icon, title: status || meta.label });
}

function hexText(value) {
  const text = value === null || value === undefined ? "" : String(value).trim();
  if (!text) return "";
  return fmtHex(text) || text;
}

function buildDeviceModels(points) {
  const map = new Map();
  for (const point of Array.isArray(points) ? points : []) {
    if (!point || !point.device_id) continue;
    let model = map.get(point.device_id);
    if (!model) {
      model = { id: point.device_id, name: point.device_name || point.device_id, points: [] };
      map.set(point.device_id, model);
    }
    model.points.push(point);
  }
  const list = Array.from(map.values());
  for (const model of list) {
    model.points.sort((a, b) =>
      String(a.name || a.point_id).localeCompare(String(b.name || b.point_id), "zh-CN"),
    );
  }
  list.sort((a, b) => String(a.name).localeCompare(String(b.name), "zh-CN"));
  return list;
}

function deviceSignature(models) {
  return (Array.isArray(models) ? models : [])
    .map((device) => `${device.id}:${device.points.map((point) => point.point_id).join(",")}`)
    .join("|");
}

function toneForPercent(percent, warnAt = 75, dangerAt = 90) {
  if (!Number.isFinite(percent)) return "accent";
  if (percent >= dangerAt) return "danger";
  if (percent >= warnAt) return "warning";
  return "accent";
}

/* -------------------------------------------------------------------------- */
/* mount                                                                       */
/* -------------------------------------------------------------------------- */

export function mount(root, ctx, route) {
  const client = ctx && ctx.dataClient ? ctx.dataClient : null;
  const query = route && route.query && typeof route.query === "object" ? route.query : {};
  const initialTab = TAB_IDS.has(String(query.tab)) ? String(query.tab) : "snapshot";

  let destroyed = false;
  let breakpoint = typeof ctx.getBreakpoint === "function" ? ctx.getBreakpoint() || "xl" : "xl";
  let layoutUnsub = null;
  const unsubscribes = [];
  const els = {};

  const state = {
    activeTab: initialTab,
    scenario: "",
    coreLoaded: false,
    coreToken: 0,
    health: null,
    quota: null,
    metrics: null,
    errors: { core: null, quota: null, snapshot: null, faults: null, audits: null },
    lastUpdatedAt: null,
    devices: [],
    snapshot: {
      points: [],
      loaded: false,
      loading: false,
      error: null,
      q: "",
      quality: "all",
      selectedKey: null,
      deviceSignature: "",
      token: 0,
    },
    history: {
      deviceId: "",
      pointId: "",
      preset: "1h",
      optionsSignature: "",
      queried: false,
      loading: false,
      loadingMore: false,
      items: [],
      point: null,
      lastRange: null,
      nextCursor: null,
      hasMore: false,
      intervalMs: 0,
      queryToken: 0,
      error: null,
      chart: null,
    },
    faults: {
      entityType: "all",
      unresolvedOnly: false,
      q: "",
      items: [],
      loaded: false,
      loading: false,
      error: null,
      token: 0,
    },
    audit: {
      deviceId: "all",
      status: "all",
      source: "all",
      items: [],
      loaded: false,
      loading: false,
      error: null,
      token: 0,
      selectedKey: null,
      knownDevices: new Map(),
      optionsSignature: "",
    },
    deepLink: { applied: false },
    refreshTimer: 0,
    lastFlushAt: 0,
    snapshotSearchTimer: 0,
    faultSearchTimer: 0,
    openModal: null,
  };

  /* ------------------------------ 通用小工具 ------------------------------ */

  const notify = (message, options) => {
    if (!ctx || typeof ctx.toast !== "function") return;
    try {
      ctx.toast(message, options);
    } catch (error) {
      console.warn("[data] 通知失败：", error);
    }
  };

  const go = (hash) => {
    if (typeof ctx.navigate !== "function") return;
    try {
      const result = ctx.navigate(hash);
      if (result && typeof result.catch === "function") {
        result.catch((error) => console.warn("[data] 导航失败：", error));
      }
    } catch (error) {
      console.warn("[data] 导航失败：", error);
    }
  };

  const syncQuery = (patch) => {
    if (typeof ctx.setQuery !== "function") return;
    try {
      ctx.setQuery(patch);
    } catch (error) {
      console.warn("[data] URL 状态更新失败：", error);
    }
  };

  const setButtonLabel = (buttonNode, text) => {
    if (!buttonNode) return;
    const labelNode = buttonNode.querySelector(".el-btn-label");
    if (labelNode) labelNode.textContent = text;
    else buttonNode.textContent = text;
  };

  const styleControl = (node, basis, minWidth) => {
    if (!node) return node;
    node.style.flex = `0 1 ${basis}px`;
    node.style.width = "auto";
    node.style.minWidth = `${minWidth}px`;
    return node;
  };

  const fillSelect = (node, options, value) => {
    const list = Array.isArray(options) && options.length > 0 ? options : [{ value: "", label: "—" }];
    node.replaceChildren(
      ...list.map((option) => el("option", { value: option.value }, option.label)),
    );
    const values = list.map((option) => String(option.value));
    node.value = values.includes(String(value)) ? String(value) : String(list[0].value);
    return node.value;
  };

  const captureScroll = (container) => {
    const wrap = container ? container.querySelector(".el-table-wrap") : null;
    return wrap ? { left: wrap.scrollLeft, top: wrap.scrollTop } : null;
  };

  const restoreScroll = (container, snapshot) => {
    if (!snapshot || !container) return;
    const wrap = container.querySelector(".el-table-wrap");
    if (!wrap) return;
    wrap.scrollLeft = snapshot.left;
    wrap.scrollTop = snapshot.top;
  };

  const focusWithoutScroll = (node) => {
    if (!node) return;
    try {
      node.focus({ preventScroll: true });
    } catch {
      try {
        node.focus();
      } catch {
        /* 焦点恢复失败不阻塞数据刷新 */
      }
    }
  };

  const replaceContainer = (container, node, preserveScroll) => {
    const snapshot = preserveScroll ? captureScroll(container) : null;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    let focusRowKey = null;
    let focusWrap = false;
    if (active && container.contains(active)) {
      if (active.classList && active.classList.contains("el-table-wrap")) {
        focusWrap = true;
      } else if (typeof active.closest === "function") {
        const row = active.closest("tr[data-row-key]");
        if (row) focusRowKey = row.getAttribute("data-row-key");
      }
    }
    container.replaceChildren(node);
    if (preserveScroll) restoreScroll(container, snapshot);
    // 自动刷新重建表格时，恢复键盘焦点到原行或表格滚动区域。
    if (focusWrap) {
      focusWithoutScroll(container.querySelector(".el-table-wrap"));
    } else if (focusRowKey !== null) {
      for (const row of container.querySelectorAll("tbody tr[data-row-key]")) {
        if (row.getAttribute("data-row-key") === focusRowKey) {
          focusWithoutScroll(row);
          break;
        }
      }
    }
  };

  const setVisible = (node, visible) => {
    if (!node) return;
    node.hidden = !visible;
    node.style.display = visible ? "" : "none";
  };

  const markSelectedRow = (container, key) => {
    if (!container) return;
    for (const row of container.querySelectorAll("tbody tr[data-row-key]")) {
      const selected = row.getAttribute("data-row-key") === String(key);
      row.classList.toggle("is-selected", selected);
      row.setAttribute("aria-selected", selected ? "true" : "false");
      if (selected) row.dataset.selected = "true";
      else delete row.dataset.selected;
    }
  };

  const compactNotice = (tone, iconName, text, testId) => {
    const resolved = TONE_COLOR[tone] ? tone : "neutral";
    const node = el("div", {
      class: "el-data-notice",
      "data-tone": resolved,
      role: resolved === "danger" || resolved === "warning" ? "alert" : "status",
      testId,
      style: {
        display: "flex",
        alignItems: "flex-start",
        gap: "6px",
        minWidth: "0",
        padding: "5px 8px",
        border: "1px solid var(--godesk-divider)",
        borderRadius: "6px",
        background: `var(${TONE_TINT[resolved] || TONE_TINT.neutral})`,
        color: `var(${TONE_COLOR[resolved]})`,
      },
    });
    node.append(
      el(
        "span",
        {
          class: "el-data-notice-icon",
          "aria-hidden": "true",
          style: { display: "inline-flex", flex: "none", width: "14px", height: "14px", lineHeight: "0" },
        },
        icon(iconName, 14),
      ),
      el("span", {
        class: "el-data-notice-text",
        style: { flex: "1 1 auto", minWidth: "0", overflowWrap: "anywhere" },
        text,
      }),
    );
    return node;
  };

  const isCoreOffline = () =>
    state.scenario === "core_offline" || Boolean(state.health && state.health.status === "offline");

  const isHistoryDegraded = () =>
    state.scenario === "storage_degraded" ||
    Boolean(state.quota && state.quota.history_degraded) ||
    Boolean(state.health && state.health.history_degraded);

  const isStorageDegraded = () =>
    state.scenario === "storage_degraded" ||
    Boolean(state.health && state.health.storage_degraded) ||
    isHistoryDegraded();

  const hasLoadError = () => Object.keys(state.errors).some((key) => Boolean(state.errors[key]));

  /* ------------------------------ 工具栏 ------------------------------ */

  const updatedNode = el(
    "span",
    { class: "el-data-updated el-muted el-num", testId: "data-updated" },
    "加载中…",
  );
  const offlineTag = badge("已冻结", "warning", {
    icon: "pause",
    testId: "data-offline-notice",
    title: "核心服务离线：实时刷新与历史查询已暂停，当前显示最后已知快照与最后故障/审计数据。",
  });
  offlineTag.hidden = true;

  const refreshBtn = iconButton(
    "refresh",
    "刷新数据管理",
    () => {
      void refreshAll();
    },
    { size: "sm", testId: "data-refresh", className: "el-data-refresh" },
  );

  const toolbar = el(
    "div",
    { class: "el-view-toolbar el-data-toolbar", testId: "data-toolbar" },
    el(
      "div",
      { class: "el-view-heading" },
      el("h1", { class: "el-view-title", testId: "view-title" }, "数据管理"),
      el("span", { class: "el-view-subtitle" }, "SQLite 历史、实时快照、故障事件与控制审计"),
    ),
    spacer(),
    updatedNode,
    offlineTag,
    refreshBtn,
  );

  /* ------------------------------ 通知与配额 ------------------------------ */

  els.notices = el("div", {
    class: "el-data-notices el-vstack el-gap-4",
    testId: "data-notices",
    hidden: true,
    style: { display: "none" },
  });
  els.quotaHost = el("div", { class: "el-data-quota-host" });

  /* ------------------------------ 页签与面板 ------------------------------ */

  const tabRoot = tabs(TAB_ITEMS, state.activeTab, (id) => activateTab(id), {
    ariaLabel: "数据管理页签",
    className: "el-data-tabs",
  });

  els.snapshotPanel = el("section", {
    class: "el-tabpanel el-data-tabpanel",
    role: "tabpanel",
    ariaLabel: "实时测点快照",
    testId: "data-panel-snapshot",
  });
  els.historyPanel = el("section", {
    class: "el-tabpanel el-data-tabpanel",
    role: "tabpanel",
    ariaLabel: "历史数据查询",
    testId: "data-panel-history",
  });
  els.faultsPanel = el("section", {
    class: "el-tabpanel el-data-tabpanel",
    role: "tabpanel",
    ariaLabel: "故障事件记录",
    testId: "data-panel-faults",
  });
  els.auditPanel = el("section", {
    class: "el-tabpanel el-data-tabpanel",
    role: "tabpanel",
    ariaLabel: "控制审计日志",
    testId: "data-panel-audit",
  });

  for (const [tabId, panel] of [
    ["snapshot", els.snapshotPanel],
    ["history", els.historyPanel],
    ["faults", els.faultsPanel],
    ["audit", els.auditPanel],
  ]) {
    const panelId = tabRoot.panelId(tabId);
    const tabButtonId = tabRoot.tabId(tabId);
    if (panelId) panel.id = panelId;
    if (tabButtonId) panel.setAttribute("aria-labelledby", tabButtonId);
  }

  /* ----- 快照 ----- */

  els.snapshotSearch = searchInput({
    value: "",
    placeholder: "搜索设备 / 测点 / Key",
    ariaLabel: "搜索实时测点",
    testId: "snapshot-search",
    onInput: onSnapshotSearchInput,
  });
  els.snapshotSearch.style.flex = "1 1 220px";
  els.snapshotSearch.style.maxWidth = "360px";
  els.snapshotSearch.style.minWidth = "0";

  els.snapshotQuality = select({
    options: QUALITY_FILTER_OPTIONS,
    value: "all",
    ariaLabel: "质量过滤",
    testId: "snapshot-quality",
    onChange: onSnapshotQualityChange,
  });
  styleControl(els.snapshotQuality, 180, 128);

  els.snapshotCount = el(
    "span",
    { class: "el-data-count el-muted el-num", testId: "snapshot-count" },
    "—",
  );

  els.snapshotBody = el("div", { class: "el-data-table-body", testId: "snapshot-body" });
  els.snapshotBody.append(loadingState("正在加载跨设备实时快照…"));

  els.snapshotPanel.append(
    el(
      "div",
      { class: "el-toolbar-row el-data-filterbar" },
      els.snapshotSearch,
      els.snapshotQuality,
      spacer(),
      els.snapshotCount,
    ),
    els.snapshotBody,
  );

  /* ----- 历史 ----- */

  els.historyDevice = select({
    options: [{ value: "", label: "加载中…" }],
    value: "",
    disabled: true,
    ariaLabel: "历史查询设备",
    testId: "history-device",
    onChange: onHistoryDeviceChange,
  });
  els.historyPoint = select({
    options: [{ value: "", label: "加载中…" }],
    value: "",
    disabled: true,
    ariaLabel: "历史查询测点",
    testId: "history-point",
    onChange: onHistoryPointChange,
  });
  els.historyRange = segmented(RANGE_OPTIONS, state.history.preset, onRangePresetChange, {
    ariaLabel: "时间范围预设",
    testId: "history-range",
  });
  els.historyStart = input({
    type: "datetime-local",
    value: localInputValue(Date.now() - RANGE_SPANS["1h"]),
    disabled: true,
    mono: true,
    ariaLabel: "历史查询起始时间",
    testId: "history-start",
    onInput: onHistoryTimeInput,
  });
  els.historyEnd = input({
    type: "datetime-local",
    value: localInputValue(Date.now()),
    disabled: true,
    mono: true,
    ariaLabel: "历史查询结束时间",
    testId: "history-end",
    onInput: onHistoryTimeInput,
  });
  els.historyPointHint = el(
    "span",
    { class: "el-data-history-point-hint", testId: "history-point-hint" },
    "请选择设备与测点",
  );

  els.historyError = el("div", {
    class: "el-data-inline-error",
    role: "alert",
    testId: "history-range-error",
    hidden: true,
    style: { display: "none" },
  });
  els.historyQueryBtn = button("查询", {
    variant: "primary",
    icon: "search",
    type: "submit",
    testId: "history-query",
    disabled: true,
  });
  els.historyForm = el(
    "form",
    {
      class: "el-data-history-form",
      testId: "history-form",
      onSubmit: (event) => {
        event.preventDefault();
        void runHistoryQuery();
      },
    },
    formGrid(
      field("设备", els.historyDevice, { hint: "测点列表来自跨设备实时快照" }),
      field("测点", els.historyPoint, { hint: els.historyPointHint }),
      field("时间范围", els.historyRange),
      field("起始时间", els.historyStart),
      field("结束时间", els.historyEnd),
    ),
    el(
      "div",
      { class: "el-toolbar-row el-data-history-actions" },
      els.historyQueryBtn,
      els.historyError,
      spacer(),
    ),
  );

  els.historyContext = el("div", { class: "el-data-history-context el-vstack el-gap-4" });
  setVisible(els.historyContext, false);
  els.historyChart = el("div", { class: "el-data-chart", testId: "history-chart" });
  els.historyTableBody = el("div", { class: "el-data-table-body", testId: "history-table-body" });
  els.historySummary = el("span", { class: "el-data-summary el-muted el-num", testId: "history-summary" });
  els.historyLoadMore = button("加载更多", {
    variant: "secondary",
    icon: "chevron-down",
    size: "sm",
    testId: "history-load-more",
    disabled: true,
    onClick: () => {
      void runHistoryQuery({ append: true });
    },
  });
  els.historyFooter = el(
    "div",
    { class: "el-toolbar-row el-data-history-footer", hidden: true, style: { display: "none" } },
    els.historySummary,
    spacer(),
    els.historyLoadMore,
  );

  els.historyPanel.append(
    els.historyForm,
    els.historyContext,
    el(
      "div",
      { class: "el-data-history-results el-vstack el-gap-8" },
      els.historyChart,
      els.historyTableBody,
      els.historyFooter,
    ),
  );

  /* ----- 故障 ----- */

  els.faultSearch = searchInput({
    value: "",
    placeholder: "搜索实体 / 消息",
    ariaLabel: "搜索故障事件",
    testId: "fault-search",
    onInput: onFaultSearchInput,
  });
  els.faultSearch.style.flex = "1 1 200px";
  els.faultSearch.style.maxWidth = "340px";
  els.faultSearch.style.minWidth = "0";

  els.faultEntity = select({
    options: ENTITY_TYPE_OPTIONS,
    value: "all",
    ariaLabel: "实体类型过滤",
    testId: "fault-entity-filter",
    onChange: onFaultEntityChange,
  });
  styleControl(els.faultEntity, 170, 126);

  els.faultUnresolved = checkbox(
    "仅未恢复",
    false,
    () => {
      state.faults.unresolvedOnly = Boolean(els.faultUnresolved.input.checked);
      void loadFaults({ preserveScroll: false, userInitiated: true });
    },
    { testId: "fault-unresolved" },
  );

  els.faultCount = el("span", { class: "el-data-count el-muted el-num", testId: "fault-count" }, "—");
  els.faultBody = el("div", { class: "el-data-table-body", testId: "fault-body" });
  els.faultBody.append(loadingState("正在加载故障事件…"));

  els.faultsPanel.append(
    el(
      "div",
      { class: "el-toolbar-row el-data-filterbar" },
      els.faultSearch,
      els.faultEntity,
      els.faultUnresolved,
      spacer(),
      els.faultCount,
    ),
    els.faultBody,
  );

  /* ----- 审计 ----- */

  els.auditDevice = select({
    options: [{ value: "all", label: "全部设备" }],
    value: "all",
    ariaLabel: "审计设备过滤",
    testId: "audit-device-filter",
    onChange: onAuditDeviceChange,
  });
  styleControl(els.auditDevice, 180, 128);
  els.auditStatus = select({
    options: AUDIT_STATUS_OPTIONS,
    value: "all",
    ariaLabel: "审计状态过滤",
    testId: "audit-status-filter",
    onChange: onAuditStatusChange,
  });
  styleControl(els.auditStatus, 160, 122);
  els.auditSource = select({
    options: AUDIT_SOURCE_OPTIONS,
    value: "all",
    ariaLabel: "审计来源过滤",
    testId: "audit-source-filter",
    onChange: onAuditSourceChange,
  });
  styleControl(els.auditSource, 150, 116);
  els.auditCount = el("span", { class: "el-data-count el-muted el-num", testId: "audit-count" }, "—");
  els.auditBody = el("div", { class: "el-data-table-body", testId: "audit-body" });
  els.auditBody.append(loadingState("正在加载控制审计…"));

  els.auditPanel.append(
    el(
      "div",
      { class: "el-toolbar-row el-data-filterbar" },
      els.auditDevice,
      els.auditStatus,
      els.auditSource,
      spacer(),
      els.auditCount,
    ),
    els.auditBody,
  );

  /* ------------------------------ 装配视图 ------------------------------ */

  const main = el(
    "div",
    { class: "el-panel el-data-main" },
    tabRoot,
    el(
      "div",
      { class: "el-panel-body el-data-main-body is-flush" },
      els.snapshotPanel,
      els.historyPanel,
      els.faultsPanel,
      els.auditPanel,
    ),
  );

  const content = el(
    "div",
    { class: "el-content el-data-content" },
    els.notices,
    els.quotaHost,
    main,
  );

  const view = el(
    "div",
    { class: "el-view el-data", data: { view: "data" } },
    toolbar,
    content,
  );
  view.dataset.bp = breakpoint;
  root.append(view);

  syncTabPanels();
  renderUpdatedLabel();
  renderQuota();
  renderNotices();
  renderSnapshotBody({ preserveScroll: false });
  renderHistoryPanelState();
  renderFaultsBody({ preserveScroll: false });
  renderAuditsBody({ preserveScroll: false });

  /* ------------------------------ 页签 ------------------------------ */

  function syncTabPanels() {
    const map = {
      snapshot: els.snapshotPanel,
      history: els.historyPanel,
      faults: els.faultsPanel,
      audit: els.auditPanel,
    };
    for (const [id, panel] of Object.entries(map)) {
      const active = id === state.activeTab;
      panel.hidden = !active;
      panel.style.display = active ? "" : "none";
      panel.setAttribute("aria-hidden", active ? "false" : "true");
    }
  }

  function activateTab(id) {
    if (destroyed || !TAB_IDS.has(id) || id === state.activeTab) return;
    state.activeTab = id;
    syncTabPanels();
    syncQuery({ tab: id });
    if (id === "snapshot" && state.snapshot.loaded) {
      void loadSnapshot({ quiet: true, preserveScroll: true });
    } else if (id === "history") {
      renderHistoryPanelState();
      renderHistoryContext();
      updateHistoryControls();
    } else if (id === "faults" && state.faults.loaded) {
      void loadFaults({ quiet: true, preserveScroll: true });
    } else if (id === "audit" && state.audit.loaded) {
      void loadAudits({ quiet: true, preserveScroll: true });
    }
    renderUpdatedLabel();
  }

  /* ------------------------------ 通知与配额渲染 ------------------------------ */

  function renderUpdatedLabel() {
    if (destroyed) return;
    if (hasLoadError()) {
      updatedNode.textContent = "部分刷新失败 · 显示最后数据";
      updatedNode.style.color = "var(--godesk-warning)";
      return;
    }
    if (state.lastUpdatedAt === null) {
      updatedNode.textContent = "加载中…";
      updatedNode.style.color = "";
      return;
    }
    const offline = isCoreOffline();
    updatedNode.style.color = offline ? "var(--godesk-warning)" : "";
    updatedNode.textContent = offline
      ? `最后快照 · ${fmtTime(state.lastUpdatedAt, false)}`
      : `已更新 · ${fmtTime(state.lastUpdatedAt, false)}`;
    updatedNode.title = offline
      ? "核心服务离线：实时刷新与历史查询已暂停，当前显示最后已知快照与最后故障/审计数据。"
      : fmtDateTime(state.lastUpdatedAt);
    offlineTag.hidden = !offline;
  }

  function renderNotices() {
    if (destroyed) return;
    const notices = [];
    if (isStorageDegraded()) {
      const free = numberOrNull(state.quota && state.quota.disk_free_mb);
      const freeText = free === null ? "磁盘空间不足" : `磁盘剩余 ${fmtBytes(free * MB)}`;
      notices.push(
        compactNotice(
          "warning",
          "disk",
          `存储降级：${freeText}，历史写入已暂停；仅可查询 SQLite 中已有历史。`,
          "data-storage-notice",
        ),
      );
    }
    if (state.scenario === "comm_faults") {
      notices.push(
        compactNotice(
          "info",
          "activity",
          "部分通信异常：快照包含 bad_comm / invalid / paused 质量，故障与控制审计中包含 unknown_timeout。",
          "data-comm-notice",
        ),
      );
    }
    const visible = notices.length > 0;
    els.notices.replaceChildren(...notices);
    setVisible(els.notices, visible);
  }

  function renderHistoryContext() {
    if (destroyed) return;
    const notices = [];
    if (isCoreOffline()) {
      notices.push(
        compactNotice(
          "danger",
          "pause",
          "历史查询已暂停：核心 API 不可达，以下为最后一次查询结果。",
          "history-query-paused",
        ),
      );
    }
    if (isHistoryDegraded()) {
      notices.push(
        compactNotice(
          "warning",
          "disk",
          "历史写入已暂停（history_degraded）：新采集数据不会写入 SQLite，已有历史仍可查询。",
          "history-write-paused",
        ),
      );
    }
    if (state.history.queried && state.history.point && state.history.point.is_64bit) {
      notices.push(
        compactNotice(
          "info",
          "info",
          "64 位测点：曲线按数值近似绘制，表格与详情按 value_str 精确展示。",
          "history-64bit-note",
        ),
      );
    }
    els.historyContext.replaceChildren(...notices);
    setVisible(els.historyContext, notices.length > 0);
  }

  function quotaItem(testId, label, iconName, valueNode, subText, title) {
    const item = el("div", {
      class: "el-data-quota-item",
      testId,
      title,
      style: { display: "flex", flexDirection: "column", gap: "4px", minWidth: "0" },
    });
    const head = el("div", {
      class: "el-data-quota-label el-muted",
      style: { display: "flex", alignItems: "center", gap: "5px", minWidth: "0" },
    });
    if (iconName) {
      head.append(
        el(
          "span",
          {
            class: "el-data-quota-icon",
            "aria-hidden": "true",
            style: { display: "inline-flex", flex: "none", width: "14px", height: "14px", lineHeight: "0" },
          },
          icon(iconName, 14),
        ),
      );
    }
    head.append(el("span", null, label));
    item.append(head, valueNode);
    if (subText !== undefined && subText !== null && subText !== "") {
      item.append(
        el(
          "div",
          {
            class: "el-data-quota-sub el-muted",
            style: { fontSize: "0.75rem", lineHeight: "1.15rem", overflowWrap: "anywhere" },
          },
          subText,
        ),
      );
    }
    return item;
  }

  function renderQuota() {
    if (destroyed) return;
    const q = state.quota || {};
    const m = state.metrics || {};
    const hasQuota = state.quota !== null;
    const hasMetrics = state.metrics !== null;

    if (!state.coreLoaded && !hasQuota && !hasMetrics) {
      els.quotaHost.replaceChildren(
        el("div", { class: "el-data-quota-loading" }, loadingState("正在读取 SQLite 存储配额…")),
      );
      return;
    }

    if (!hasQuota && !hasMetrics && state.errors.quota) {
      els.quotaHost.replaceChildren(
        el(
          "div",
          { class: "el-data-quota-error", testId: "storage-error" },
          errorState(state.errors.quota, () => {
            void loadCore({ userInitiated: true });
          }),
        ),
      );
      return;
    }

    const historyUsed = numberOrNull(q.history_used_mb);
    const historyMax = numberOrNull(q.history_max_mb) || DEFAULT_HISTORY_MAX_MB;
    const historyPercent = historyUsed === null ? 0 : (historyUsed / historyMax) * 100;

    let queueUsed = numberOrNull(q.queue_used_mb);
    if (queueUsed === null) {
      const queueBytes = numberOrNull(m.queue_bytes);
      queueUsed = queueBytes === null ? null : queueBytes / MB;
    }
    const queueMax = numberOrNull(q.queue_max_mb) || DEFAULT_QUEUE_MAX_MB;
    const queuePercent = queueUsed === null ? 0 : (queueUsed / queueMax) * 100;

    const diskFree = numberOrNull(q.disk_free_mb) ?? numberOrNull(m.disk_free_mb);
    const diskTotal = numberOrNull(q.disk_total_mb) ?? numberOrNull(m.disk_total_mb);
    const diskFreePercent =
      diskFree !== null && diskTotal !== null && diskTotal > 0 ? (diskFree / diskTotal) * 100 : null;

    const sqliteMb = numberOrNull(q.sqlite_mb) ?? numberOrNull(m.sqlite_mb);
    const retention = numberOrNull(q.retention_days);
    const walMs = numberOrNull(q.wal_window_ms) ?? 1000;
    const walLower = Math.max(0.1, walMs / 1000);
    const walUpper = walLower + 1;
    const walText = `${Number.isInteger(walLower) ? walLower : walLower.toFixed(1)}–${walUpper.toFixed(0)}s`;

    const historyTableInfo = Array.isArray(q.tables)
      ? q.tables.find((entry) => entry && entry.name === "point_history")
      : null;

    const degraded = isHistoryDegraded();
    const stateBadge = badge(
      degraded ? "历史写入暂停" : "历史写入正常",
      degraded ? "danger" : "success",
      { icon: degraded ? "alert-triangle" : "check-circle", title: degraded ? "history_degraded=true" : "history_degraded=false" },
    );

    const section = el("section", {
      class: "el-panel el-data-quota",
      testId: "storage-quota",
      "aria-label": "SQLite 存储配额",
    });
    const head = el(
      "div",
      { class: "el-panel-head" },
      el("h2", { class: "el-panel-title" }, "SQLite 存储配额"),
      el("span", { class: "el-panel-subtitle" }, "历史 / 续传队列 / 磁盘 / WAL 掉电窗口"),
      spacer(),
      el("span", { class: "el-data-quota-state", testId: "storage-state" }, stateBadge),
    );

    const historyBar = progressBar({
      value: historyUsed === null ? 0 : historyUsed,
      max: historyMax,
      label: `${historyUsed === null ? "—" : fmtNumber(historyUsed, 1)} / ${fmtNumber(historyMax, 0)} MB`,
      showValue: true,
      tone: degraded ? "danger" : toneForPercent(historyPercent),
    });
    const historyTrack = historyBar.querySelector('[role="progressbar"]');
    if (historyTrack) {
      historyTrack.setAttribute(
        "aria-label",
        `历史占用 ${historyUsed === null ? "—" : fmtNumber(historyUsed, 1)} / ${fmtNumber(historyMax, 0)} MB`,
      );
    }
    const historySub = historyTableInfo
      ? `point_history ${fmtInt(historyTableInfo.rows)} 行 · ${fmtNumber(historyTableInfo.mb, 1)} MB`
      : `历史配额上限 ${fmtNumber(historyMax, 0)} MB`;

    const queueBar = progressBar({
      value: queueUsed === null ? 0 : queueUsed,
      max: queueMax,
      label: `${queueUsed === null ? "—" : fmtNumber(queueUsed, 1)} / ${fmtNumber(queueMax, 0)} MB`,
      showValue: true,
      tone: toneForPercent(queuePercent, 70, 90),
    });
    const queueTrack = queueBar.querySelector('[role="progressbar"]');
    if (queueTrack) {
      queueTrack.setAttribute(
        "aria-label",
        `续传队列 ${queueUsed === null ? "—" : fmtNumber(queueUsed, 1)} / ${fmtNumber(queueMax, 0)} MB`,
      );
    }
    const queueSub = `${fmtInt(m.queue_backlog)} 条积压 · 上限 ${fmtNumber(queueMax, 0)} MB`;

    const diskBar = progressBar({
      value: diskFree === null ? 0 : Math.max(0, diskFree),
      max: diskTotal !== null && diskTotal > 0 ? diskTotal : 1,
      label: `${diskFree === null ? "—" : fmtBytes(diskFree * MB)} / ${
        diskTotal === null ? "—" : fmtBytes(diskTotal * MB)
      }`,
      showValue: diskFreePercent !== null,
      tone:
        diskFree !== null && diskFree < 20
          ? "danger"
          : diskFreePercent !== null && diskFreePercent < 10
            ? "warning"
            : "accent",
    });
    const diskTrack = diskBar.querySelector('[role="progressbar"]');
    if (diskTrack) {
      diskTrack.setAttribute(
        "aria-label",
        `磁盘剩余 ${diskFree === null ? "—" : fmtBytes(diskFree * MB)} / ${
          diskTotal === null ? "—" : fmtBytes(diskTotal * MB)
        }`,
      );
    }
    const diskSub =
      diskFreePercent === null
        ? "磁盘指标不可用"
        : `${fmtPercent(diskFreePercent, 1)} 可用 · 总计 ${fmtBytes((diskTotal || 0) * MB)}`;

    const sqliteValue = el(
      "div",
      { class: "el-data-quota-value el-mono el-num", style: { fontSize: "1rem", fontWeight: "600" } },
      sqliteMb === null ? "—" : fmtBytes(sqliteMb * MB),
    );
    const retentionValue = el(
      "div",
      { class: "el-data-quota-value el-mono el-num", style: { fontSize: "1rem", fontWeight: "600" } },
      retention === null ? "—" : `${fmtNumber(retention, 0)} 天`,
    );
    const walValue = el(
      "div",
      { class: "el-data-quota-value el-mono el-num", style: { fontSize: "1rem", fontWeight: "600" } },
      walText,
    );

    const grid = el(
      "div",
      {
        class: "el-data-quota-grid",
        style: {
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 100px), 1fr))",
          gap: "10px 12px",
          alignItems: "start",
        },
      },
      quotaItem("storage-history", "历史占用", "database", historyBar, historySub),
      quotaItem("storage-queue", "续传队列", "send", queueBar, queueSub),
      quotaItem("storage-disk", "磁盘剩余", "disk", diskBar, diskSub),
      quotaItem(
        "storage-sqlite",
        "SQLite 文件",
        "file-text",
        sqliteValue,
        `${fmtInt(Array.isArray(q.tables) ? q.tables.length : 0)} 张表 · 单库 WAL 模式`,
      ),
      quotaItem(
        "storage-retention",
        "历史保留",
        "calendar",
        retentionValue,
        "由 history_retention_days 控制",
      ),
      quotaItem(
        "storage-wal",
        "WAL 掉电窗口",
        "zap",
        walValue,
        `断电时最近 ${walText} 普通历史可能丢失；控制审计同步落盘`,
        "SQLite WAL 模式下，进程/系统掉电时最近 1–2 秒的普通历史写入可能丢失；控制审计与关键清理步骤使用同步提交。",
      ),
    );

    if (!hasQuota && state.errors.quota) {
      grid.append(
        el(
          "div",
          {
            class: "el-data-quota-error el-muted",
            testId: "storage-error",
            style: { gridColumn: "1 / -1" },
          },
          `配额明细刷新失败：${errorMessage(state.errors.quota)}（显示运行指标）`,
        ),
      );
    }

    section.append(head, el("div", { class: "el-panel-body" }, grid));
    els.quotaHost.replaceChildren(section);
  }

  /* ------------------------------ 快照 ------------------------------ */

  function filteredSnapshotPoints() {
    const q = String(state.snapshot.q || "").trim().toLowerCase();
    const quality = state.snapshot.quality;
    return state.snapshot.points.filter((point) => {
      if (quality === "abnormal") {
        if (point.quality === "good") return false;
      } else if (quality !== "all" && point.quality !== quality) {
        return false;
      }
      if (!q) return true;
      return (
        String(point.device_name || "").toLowerCase().includes(q) ||
        String(point.name || "").toLowerCase().includes(q) ||
        String(point.key || "").toLowerCase().includes(q)
      );
    });
  }

  function updateSnapshotCount() {
    if (!els.snapshotCount) return;
    const total = state.snapshot.points.length;
    if (!state.snapshot.loaded) {
      els.snapshotCount.textContent = "—";
      return;
    }
    if (total === 0) {
      els.snapshotCount.textContent = "暂无测点";
      return;
    }
    const visible = filteredSnapshotPoints().length;
    const abnormal = state.snapshot.points.filter((point) => point.quality !== "good").length;
    els.snapshotCount.textContent = `显示 ${fmtInt(visible)} / ${fmtInt(total)} · 非 good ${fmtInt(abnormal)}`;
  }

  function updateSnapshotFilterState() {
    const disabled = !state.snapshot.loaded || state.snapshot.points.length === 0 || state.scenario === "empty";
    els.snapshotSearch.input.disabled = disabled;
    els.snapshotQuality.disabled = disabled;
    els.snapshotSearch.input.title = disabled ? "当前没有可筛选的测点" : "按设备、测点或 Key 搜索";
    els.snapshotQuality.title = disabled ? "当前没有可筛选的测点" : "按测点质量过滤";
  }

  function renderSnapshotBody({ preserveScroll = true } = {}) {
    if (destroyed) return;
    updateSnapshotCount();
    updateSnapshotFilterState();

    if (!state.snapshot.loaded && state.snapshot.error) {
      els.snapshotBody.replaceChildren(
        el(
          "div",
          { class: "el-data-error", testId: "snapshot-error" },
          errorState(state.snapshot.error, () => {
            void loadSnapshot({ userInitiated: true, preserveScroll: false });
          }),
        ),
      );
      return;
    }
    if (!state.snapshot.loaded) {
      els.snapshotBody.replaceChildren(loadingState("正在加载跨设备实时快照…"));
      return;
    }

    if (state.scenario === "empty" || state.snapshot.points.length === 0) {
      els.snapshotBody.replaceChildren(
        emptyState({
          icon: "database",
          title: "暂无实时测点",
          description: "当前网关没有设备或设备模板。创建通道与设备后，跨设备测点会在此实时刷新。",
          actions: [
            {
              label: "前往设备管理",
              variant: "secondary",
              icon: "devices",
              testId: "snapshot-empty-devices",
              onClick: () => go("#/devices"),
            },
          ],
          testId: "snapshot-empty",
        }),
      );
      return;
    }

    const visible = filteredSnapshotPoints();
    if (visible.length === 0) {
      els.snapshotBody.replaceChildren(
        emptyState({
          icon: "filter",
          title: "无匹配测点",
          description: "当前搜索关键字或质量筛选没有匹配项，可清除筛选后查看全部实时值。",
          actions: [
            {
              label: "清除筛选",
              variant: "secondary",
              icon: "filter",
              testId: "snapshot-clear-filters",
              onClick: () => resetSnapshotFilters(),
            },
          ],
          testId: "snapshot-no-match",
        }),
      );
      return;
    }

    const node = table({
      columns: snapshotColumns(),
      rows: visible,
      rowKey: (point) => point.key,
      selectedKey: state.snapshot.selectedKey,
      onRowClick: (point) => openSnapshotDetail(point),
      dense: true,
      stickyHeader: true,
      ariaLabel: "跨设备实时测点快照",
      testId: "snapshot-table",
      rowTestId: (point) => `snapshot-row-${safeId(point.key)}`,
      rowClass: (point) => (point.quality === "good" ? "" : "el-data-row-abnormal"),
    });
    replaceContainer(els.snapshotBody, node, preserveScroll);
    if (state.snapshot.selectedKey !== null) markSelectedRow(els.snapshotBody, state.snapshot.selectedKey);
  }

  function snapshotColumns() {
    return [
      {
        key: "point",
        label: "设备 / 测点",
        width: 240,
        render: (point) =>
          el(
            "div",
            {
              class: "el-data-point",
              title: `${point.device_name} · ${point.name} (${point.key})`,
            },
            el("div", { class: "el-data-device" }, point.device_name || point.device_id),
            el("div", { class: "el-data-point-name" }, point.name || point.point_id),
          ),
      },
      {
        key: "value",
        label: "工程值",
        width: 170,
        align: "right",
        render: (point) =>
          el(
            "div",
            {
              class: "el-data-value",
              title: valueTitle(point),
              style: { display: "inline-flex", alignItems: "center", gap: "4px", flexWrap: "wrap", minWidth: "0" },
            },
            el(
              "span",
              { class: "el-data-value-text el-mono el-num", "data-quality": point.quality },
              displayPointValue(point),
            ),
            point.unit ? el("span", { class: "el-data-unit el-muted" }, point.unit) : null,
            point.is_64bit
              ? el(
                  "span",
                  { class: "el-data-64" },
                  badge("64 位", "info", {
                    mono: true,
                    title: "64 位值按 value_str 精确展示，未经浮点转换",
                  }),
                )
              : null,
          ),
      },
      {
        key: "raw",
        label: "Raw",
        width: 100,
        align: "right",
        mono: true,
        title: (point) => `原始寄存器值：${rawText(point)}`,
        render: (point) => el("span", { class: "el-data-raw el-mono el-num" }, rawText(point)),
      },
      {
        key: "quality",
        label: "质量",
        width: 108,
        render: (point) => qualityBadge(point.quality),
      },
      {
        key: "sampled",
        label: "采集时间",
        width: 168,
        mono: true,
        render: (point) => fmtDateTime(point.sampled_at),
        title: (point) => (point.sampled_at ? `采样时间戳 ${point.sampled_at}` : "尚未采样"),
      },
      {
        key: "last_good",
        label: "最后有效值 / 时间",
        width: 200,
        render: (point) => lastGoodCell(point),
      },
    ];
  }

  function lastGoodCell(point) {
    const tone = qualityHighlightTone(point.quality);
    const quiet = !tone && displayLastGoodValue(point) === displayPointValue(point);
    const cell = el("div", {
      class: `el-data-lastgood${quiet ? " el-data-lastgood--quiet" : ""}`,
      "data-quality": point.quality,
      title: `最后有效值 ${displayLastGoodValue(point)}${point.unit ? ` ${point.unit}` : ""} · ${
        point.last_good_at ? fmtDateTime(point.last_good_at) : "无有效采样"
      }`,
      style: tone ? { color: `var(${TONE_COLOR[tone]})` } : undefined,
    });
    const valueRow = el("div", {
      class: "el-data-lastgood-value-row",
      style: { display: "flex", alignItems: "center", gap: "4px", minWidth: "0" },
    });
    if (tone) {
      valueRow.append(
        el(
          "span",
          {
            class: "el-data-lastgood-icon",
            "aria-hidden": "true",
            style: { display: "inline-flex", flex: "none", width: "12px", height: "12px", lineHeight: "0" },
          },
          icon("alert-triangle", 12),
        ),
      );
    }
    valueRow.append(
      el(
        "span",
        { class: "el-data-lastgood-value el-mono el-num" },
        `${displayLastGoodValue(point)}${point.unit ? ` ${point.unit}` : ""}`,
      ),
    );
    cell.append(
      valueRow,
      el(
        "div",
        { class: "el-data-lastgood-time el-muted el-mono el-num" },
        point.last_good_at ? fmtDateTime(point.last_good_at) : "—",
      ),
    );
    return cell;
  }

  function resetSnapshotFilters() {
    state.snapshot.q = "";
    state.snapshot.quality = "all";
    els.snapshotSearch.input.value = "";
    els.snapshotQuality.value = "all";
    renderSnapshotBody({ preserveScroll: false });
  }

  function onSnapshotSearchInput(value) {
    state.snapshot.q = value;
    if (state.snapshotSearchTimer) clearTimeout(state.snapshotSearchTimer);
    state.snapshotSearchTimer = setTimeout(() => {
      state.snapshotSearchTimer = 0;
      if (!destroyed) renderSnapshotBody({ preserveScroll: false });
    }, SEARCH_DEBOUNCE_MS);
  }

  function onSnapshotQualityChange(value) {
    state.snapshot.quality = String(value || "all");
    renderSnapshotBody({ preserveScroll: false });
  }

  function openSnapshotDetail(point) {
    if (destroyed || !point) return;
    state.snapshot.selectedKey = point.key;
    markSelectedRow(els.snapshotBody, point.key);
    if (state.openModal) {
      try {
        state.openModal.close("replaced");
      } catch (error) {
        console.warn("[data] 关闭旧详情失败：", error);
      }
      state.openModal = null;
    }
    let handle = null;
    handle = openModal({
      title: `${point.name} · 测点详情`,
      description: `${point.device_name} · ${point.key}`,
      testId: "snapshot-detail",
      width: 620,
      content: buildSnapshotDetail(point),
      actions: [
        {
          label: "前往设备",
          variant: "secondary",
          onClick: (modal) => {
            modal.close("navigate");
            go(`#/devices?device=${encodeURIComponent(point.device_id)}&tab=points`);
          },
        },
        { label: "关闭", variant: "secondary" },
      ],
      onClose: () => {
        if (state.openModal === handle) state.openModal = null;
      },
    });
    state.openModal = handle;
  }

  function buildSnapshotDetail(point) {
    const wrap = el("div", { class: "el-data-detail el-vstack el-gap-8" });
    const range =
      point.min_valid === null && point.max_valid === null
        ? "—"
        : `${point.min_valid === null ? "-∞" : fmtValue(point.min_valid)} – ${
            point.max_valid === null ? "+∞" : fmtValue(point.max_valid)
          }${point.unit ? ` ${point.unit}` : ""}`;
    const pairs = [
      { label: "设备", value: `${point.device_name} (${point.device_id})` },
      { label: "测点", value: `${point.name} (${point.point_id})` },
      { label: "Key", value: point.key, mono: true },
      {
        label: "任务",
        value: point.is_virtual
          ? "虚拟点"
          : point.task_name
            ? `${point.task_name} · ${taskModeLabel(point.task_mode)}`
            : "—",
      },
      {
        label: "数据类型",
        value: `${point.data_type} · ${point.byte_order || "—"}${point.is_64bit ? " · 64 位" : ""}`,
        mono: true,
      },
      {
        label: "地址",
        value: point.is_virtual ? "虚拟点" : fmtInt(point.address),
        mono: !point.is_virtual,
      },
      { label: "缩放 / 偏移", value: `×${fmtNumber(point.scale, 4)} / +${fmtNumber(point.offset, 4)}`, mono: true },
      { label: "公式", value: point.formula || "—", mono: true },
      { label: "质量", value: qualityBadge(point.quality) },
      { label: "Raw", value: rawText(point), mono: true },
      {
        label: "工程值",
        value: el(
          "span",
          { class: "el-mono el-num", testId: "snapshot-detail-value" },
          `${displayPointValue(point)}${point.unit ? ` ${point.unit}` : ""}`,
        ),
      },
      { label: "采集时间", value: point.sampled_at ? fmtDateTime(point.sampled_at) : "—", mono: true },
      {
        label: "最后有效值",
        value: `${displayLastGoodValue(point)}${point.unit ? ` ${point.unit}` : ""}`,
        mono: true,
        tone: qualityHighlightTone(point.quality),
      },
      {
        label: "最后有效时间",
        value: point.last_good_at ? fmtDateTime(point.last_good_at) : "—",
        mono: true,
      },
      { label: "历史策略", value: historyPolicyText(point) },
      { label: "有效范围", value: range, mono: true },
    ];
    wrap.append(kvList(pairs));
    if (point.is_64bit) {
      wrap.append(
        compactNotice(
          "info",
          "shield",
          "64 位保护：工程值使用 value_str 精确展示，Raw 使用 raw_str，未经过 IEEE-754 浮点转换。",
          "snapshot-detail-64bit",
        ),
      );
    }
    if (point.is_virtual && Array.isArray(point.depends_on) && point.depends_on.length > 0) {
      wrap.append(
        kvList([
          { label: "虚拟点依赖", value: point.depends_on.join(", "), mono: true },
          { label: "表达式", value: point.expression || "—", mono: true },
        ]),
      );
    }
    return wrap;
  }

  /* ------------------------------ 历史查询 ------------------------------ */

  function pointsForDevice(deviceId) {
    const model = state.devices.find((device) => device.id === deviceId);
    return model ? model.points : [];
  }

  function refreshHistoryOptions({ force = false } = {}) {
    if (destroyed) return;
    const signature = `${state.snapshot.deviceSignature}|${state.scenario}`;
    if (!force && signature === state.history.optionsSignature) {
      updateHistoryControls();
      return;
    }
    const previousDevice = state.history.deviceId;
    const previousPoint = state.history.pointId;
    state.history.optionsSignature = signature;

    const currentValid = state.devices.some((device) => device.id === state.history.deviceId);
    if (!currentValid) {
      state.history.deviceId = state.devices.length > 0 ? state.devices[0].id : "";
    }
    fillSelect(
      els.historyDevice,
      state.devices.length > 0
        ? state.devices.map((device) => ({ value: device.id, label: `${device.name} (${device.id})` }))
        : [{ value: "", label: "暂无设备" }],
      state.history.deviceId,
    );
    fillPointSelect();
    if (
      state.history.queried &&
      ((previousDevice && previousDevice !== state.history.deviceId) ||
        (previousPoint && previousPoint !== state.history.pointId))
    ) {
      resetHistoryResults();
    }
    updatePointHint();
    updateHistoryControls();
    if (!state.history.queried) renderHistoryPanelState();
  }

  function fillPointSelect() {
    const points = pointsForDevice(state.history.deviceId);
    const valid = points.some((point) => point.point_id === state.history.pointId);
    if (!valid) {
      state.history.pointId = points.length > 0 ? points[0].point_id : "";
    }
    fillSelect(
      els.historyPoint,
      points.length > 0
        ? points.map((point) => ({
            value: point.point_id,
            label: `${point.name || point.point_id}${point.unit ? ` (${point.unit})` : ""}`,
          }))
        : [{ value: "", label: state.snapshot.loaded ? "无测点" : "加载中…" }],
      state.history.pointId,
    );
  }

  function updatePointHint() {
    const point = pointsForDevice(state.history.deviceId).find(
      (entry) => entry.point_id === state.history.pointId,
    );
    if (!point) {
      els.historyPointHint.textContent = "请选择设备与测点";
      return;
    }
    const parts = [point.data_type, point.unit || "无单位", historyPolicyText(point)];
    if (point.is_64bit) parts.push("64 位");
    if (point.task_name) parts.push(point.task_name);
    els.historyPointHint.textContent = parts.join(" · ");
  }

  function onHistoryDeviceChange(value) {
    if (destroyed) return;
    const next = String(value || "");
    if (next === state.history.deviceId) return;
    state.history.deviceId = next;
    state.history.pointId = "";
    fillPointSelect();
    updatePointHint();
    resetHistoryResults();
    updateHistoryControls();
    syncQuery({ tab: "history", device: state.history.deviceId, point: state.history.pointId });
  }

  function onHistoryPointChange(value) {
    if (destroyed) return;
    const next = String(value || "");
    if (next === state.history.pointId) return;
    state.history.pointId = next;
    updatePointHint();
    resetHistoryResults();
    updateHistoryControls();
    syncQuery({ tab: "history", device: state.history.deviceId, point: state.history.pointId });
  }

  function onRangePresetChange(value) {
    state.history.preset = String(value || "custom");
    clearHistoryError();
    if (state.history.preset !== "custom") {
      const span = RANGE_SPANS[state.history.preset];
      if (span) {
        const end = Date.now();
        els.historyStart.value = localInputValue(end - span);
        els.historyEnd.value = localInputValue(end);
      }
    } else {
      try {
        els.historyStart.focus();
      } catch {
        /* 忽略焦点异常 */
      }
    }
  }

  function onHistoryTimeInput() {
    state.history.preset = "custom";
    if (els.historyRange && typeof els.historyRange.select === "function") {
      els.historyRange.select("custom", true);
    }
    clearHistoryError();
  }

  function setRangeInputs(startMs, endMs) {
    els.historyStart.value = localInputValue(startMs);
    els.historyEnd.value = localInputValue(endMs);
  }

  function readHistoryRange() {
    if (state.history.preset !== "custom") {
      const span = RANGE_SPANS[state.history.preset];
      if (span) {
        const end = Date.now();
        setRangeInputs(end - span, end);
      }
    }
    const startMs = parseLocalInput(els.historyStart.value);
    const endMs = parseLocalInput(els.historyEnd.value);
    if (startMs === null || endMs === null) {
      return { ok: false, error: "请填写有效的起始时间与结束时间。" };
    }
    if (startMs >= endMs) {
      return { ok: false, error: "起始时间必须早于结束时间。" };
    }
    return { ok: true, startMs, endMs };
  }

  function showHistoryError(message) {
    els.historyError.textContent = message;
    setVisible(els.historyError, true);
  }

  function clearHistoryError() {
    els.historyError.textContent = "";
    setVisible(els.historyError, false);
  }

  function setRangeControlDisabled(disabled) {
    if (!els.historyRange) return;
    for (const node of els.historyRange.querySelectorAll(".el-seg")) {
      node.disabled = disabled;
    }
    els.historyRange.setAttribute("aria-disabled", disabled ? "true" : "false");
  }

  function updateHistoryControls() {
    if (destroyed) return;
    const h = state.history;
    const paused = isCoreOffline();
    const empty = state.scenario === "empty" || (state.snapshot.loaded && state.devices.length === 0);
    const deviceMissing = !h.deviceId;
    const pointMissing = !h.pointId;
    const formDisabled = paused || empty || !state.snapshot.loaded;

    els.historyDevice.disabled = formDisabled || state.devices.length === 0;
    els.historyPoint.disabled = formDisabled || deviceMissing;
    els.historyStart.disabled = formDisabled;
    els.historyEnd.disabled = formDisabled;
    setRangeControlDisabled(formDisabled);

    const queryDisabled = formDisabled || deviceMissing || pointMissing || h.loading;
    els.historyQueryBtn.disabled = queryDisabled;
    els.historyQueryBtn.setAttribute("aria-busy", h.loading ? "true" : "false");
    setButtonLabel(els.historyQueryBtn, h.loading ? "查询中…" : "查询");
    if (paused) {
      els.historyQueryBtn.title = "核心服务离线，历史查询已暂停";
    } else if (empty) {
      els.historyQueryBtn.title = "当前没有可查询的设备与测点";
    } else if (deviceMissing || pointMissing) {
      els.historyQueryBtn.title = "请选择设备与测点";
    } else {
      els.historyQueryBtn.title = "按当前时间范围查询 SQLite 历史数据";
    }

    const loadMoreDisabled = paused || empty || h.loading || !h.hasMore;
    els.historyLoadMore.disabled = loadMoreDisabled;
    setButtonLabel(
      els.historyLoadMore,
      h.loadingMore ? "加载中…" : h.hasMore ? "加载更多" : "已加载全部",
    );
    els.historyLoadMore.title = paused
      ? "核心服务离线，历史查询已暂停"
      : h.hasMore
        ? "使用游标加载下一批历史记录"
        : "当前查询结果已全部加载";
  }

  function renderHistoryPanelState() {
    if (destroyed) return;
    const h = state.history;
    if (h.loading) {
      updateHistoryControls();
      return;
    }
    if (h.queried) {
      updateHistoryFooter();
      updateHistoryControls();
      return;
    }
    destroyHistoryChart();
    els.historyTableBody.replaceChildren();
    setVisible(els.historyFooter, false);
    els.historySummary.textContent = "";
    els.historyChart.replaceChildren();

    if (!state.snapshot.loaded && state.snapshot.error) {
      els.historyChart.append(
        el(
          "div",
          { class: "el-data-error", testId: "history-error" },
          errorState(state.snapshot.error, () => {
            void loadSnapshot({ userInitiated: true, preserveScroll: false });
          }),
        ),
      );
      return;
    }
    if (!state.snapshot.loaded) {
      els.historyChart.append(loadingState("正在加载设备与测点列表…"));
      return;
    }
    if (state.scenario === "empty" || state.devices.length === 0) {
      els.historyChart.append(
        emptyState({
          icon: "database",
          title: "暂无可用测点",
          description:
            state.scenario === "empty"
              ? "全新部署网关没有设备与历史记录，无法执行历史查询。"
              : "当前配置中没有可用测点，请先添加设备或模板。",
          actions: [
            {
              label: "前往设备管理",
              variant: "secondary",
              icon: "devices",
              testId: "history-empty-devices",
              onClick: () => go("#/devices"),
            },
          ],
          testId: "history-empty",
        }),
      );
      return;
    }
    els.historyChart.append(
      el(
        "div",
        { class: "el-data-history-prompt" },
        emptyState({
          icon: "history",
          title: "选择设备与测点开始查询",
          description: isCoreOffline()
            ? "核心服务离线，历史查询已暂停；恢复后可继续查询。"
            : "支持 15m / 1h / 6h / 24h / 7d 预设或自定义起止时间，结果支持游标加载更多。",
          testId: "history-prompt",
        }),
      ),
    );
  }

  function updateHistoryFooter() {
    const h = state.history;
    if (!h.queried || !h.lastRange) {
      setVisible(els.historyFooter, false);
      els.historySummary.textContent = "";
      return;
    }
    setVisible(els.historyFooter, true);
    const intervalText = h.intervalMs > 0 ? `采样间隔 ${fmtDuration(h.intervalMs)}` : "未配置采样间隔";
    els.historySummary.textContent =
      `${fmtDateTime(h.lastRange.startMs)} — ${fmtDateTime(h.lastRange.endMs)} · ` +
      `${fmtInt(h.items.length)} 条 · ${intervalText}`;
    updateHistoryControls();
  }

  function destroyHistoryChart() {
    if (!state.history.chart) return;
    try {
      state.history.chart.destroy();
    } catch (error) {
      console.warn("[data] 历史曲线清理失败：", error);
    }
    state.history.chart = null;
  }

  function chartHeight() {
    return breakpoint === "sm" ? 160 : 200;
  }

  function chartTimeLabel(ms) {
    const span = state.history.lastRange
      ? state.history.lastRange.endMs - state.history.lastRange.startMs
      : 0;
    return span > 24 * 60 * 60 * 1000
      ? fmtDateTime(ms).slice(5, 16)
      : fmtTime(ms, false);
  }

  function historyValueText(item) {
    const point = state.history.point;
    if (!point) return fmtValueStr(item.value, item.value_str);
    if (point.data_type === "bool" || point.data_type === "string") return fmtValue(item.value);
    return fmtValueStr(item.value, item.value_str);
  }

  function historyItemTime(item) {
    return Number(item && (item.ts_ms !== undefined ? item.ts_ms : item.ts)) || 0;
  }

  function renderHistoryChart() {
    const h = state.history;
    destroyHistoryChart();
    els.historyChart.replaceChildren();
    // 非数值测点即使没有记录也优先提示“不支持曲线”，避免误解为查询失败。
    if (h.point && !isNumericPoint(h.point)) {
      els.historyChart.append(
        el(
          "div",
          {
            class: "el-data-chart-note",
            testId: "history-chart-unsupported",
            style: { display: "flex", alignItems: "flex-start", gap: "6px", padding: "14px 8px" },
          },
          el(
            "span",
            {
              class: "el-data-chart-note-icon",
              "aria-hidden": "true",
              style: {
                display: "inline-flex",
                flex: "none",
                width: "16px",
                height: "16px",
                lineHeight: "0",
                color: "var(--godesk-warning)",
              },
            },
            icon("alert-triangle", 16),
          ),
          el(
            "span",
            null,
            `测点类型 ${h.point.data_type} 为非数值型，不支持曲线绘制；请使用下方表格查看记录。`,
          ),
        ),
      );
      return;
    }
    if (!h.items.length) {
      els.historyChart.append(
        el(
          "div",
          {
            class: "el-data-chart-note",
            testId: "history-no-data",
            style: { display: "flex", alignItems: "flex-start", gap: "6px", padding: "14px 8px" },
          },
          el(
            "span",
            {
              class: "el-data-chart-note-icon",
              "aria-hidden": "true",
              style: { display: "inline-flex", flex: "none", width: "16px", height: "16px", lineHeight: "0" },
            },
            icon("info", 16),
          ),
          el(
            "span",
            null,
            h.point && h.point.history && h.point.history.policy === "none"
              ? "该测点历史策略为 none，未记录任何历史样本。"
              : "该时间范围内没有历史记录。",
          ),
        ),
      );
      return;
    }
    const labels = h.items.map((item) => historyItemTime(item));
    const values = h.items.map((item) => numberOrNull(item.value));
    const seriesLabel = `${h.point ? h.point.name : "历史值"}${h.point && h.point.unit ? ` (${h.point.unit})` : ""}`;
    const chart = trendChart({
      series: [{ id: "history", label: seriesLabel, color: "var(--godesk-accent)", values }],
      labels,
      height: chartHeight(),
      yFormat: (value) => fmtNumber(value, 2),
      xFormat: (value) => chartTimeLabel(Number(value)),
      ariaLabel: `${seriesLabel} 历史曲线`,
    });
    els.historyChart.append(chart.element);
    h.chart = chart;
  }

  function renderHistoryTable({ preserveScroll = false } = {}) {
    const h = state.history;
    const point = h.point;
    const node = table({
      columns: [
        {
          key: "ts",
          label: "时间",
          width: 172,
          mono: true,
          render: (item) => fmtDateTime(historyItemTime(item)),
        },
        {
          key: "value",
          label: "值",
          width: 190,
          render: (item) => {
            const wrap = el(
              "span",
              {
                class: "el-data-history-value el-mono el-num",
                style: { display: "inline-flex", alignItems: "center", gap: "4px", flexWrap: "wrap" },
              },
              historyValueText(item),
            );
            if (point && point.unit) {
              wrap.append(el("span", { class: "el-data-unit el-muted" }, point.unit));
            }
            if (point && point.is_64bit) {
              wrap.append(
                el(
                  "span",
                  { class: "el-data-64" },
                  badge("64 位", "info", { mono: true, title: "按 value_str 精确展示" }),
                ),
              );
            }
            return wrap;
          },
        },
        {
          key: "quality",
          label: "质量",
          width: 110,
          render: (item) => qualityBadge(item.quality || "good"),
        },
      ],
      rows: h.items,
      rowKey: (item, index) => `${historyItemTime(item)}-${index}`,
      dense: true,
      stickyHeader: true,
      ariaLabel: "历史数据查询结果",
      testId: "history-table",
      empty: "该时间范围内没有历史记录",
    });
    replaceContainer(els.historyTableBody, node, preserveScroll);
  }

  function renderHistoryResults({ preserveScroll = false } = {}) {
    const h = state.history;
    clearHistoryError();
    renderHistoryChart();
    renderHistoryTable({ preserveScroll });
    updateHistoryFooter();
    renderHistoryContext();
    updateHistoryControls();
  }

  function resetHistoryResults() {
    const h = state.history;
    h.queryToken += 1;
    h.loading = false;
    h.loadingMore = false;
    h.queried = false;
    h.items = [];
    h.point = null;
    h.lastRange = null;
    h.nextCursor = null;
    h.hasMore = false;
    h.intervalMs = 0;
    h.error = null;
    destroyHistoryChart();
    clearHistoryError();
    renderHistoryPanelState();
    updateHistoryControls();
  }

  async function runHistoryQuery(options = {}) {
    const append = options.append === true;
    const h = state.history;
    if (destroyed || !client) return;
    if (isCoreOffline()) {
      notify("核心服务离线，历史查询已暂停。", { tone: "warning", testId: "data-history-paused-toast" });
      return;
    }
    if (!state.snapshot.loaded || state.scenario === "empty") return;
    if (!h.deviceId || !h.pointId) {
      showHistoryError("请选择设备与测点后再查询。");
      return;
    }
    if (h.loading) return;
    if (append && (!h.queried || !h.hasMore || !h.lastRange)) return;

    let range = h.lastRange;
    if (!append) {
      const nextRange = readHistoryRange();
      if (!nextRange.ok) {
        showHistoryError(nextRange.error);
        return;
      }
      range = { startMs: nextRange.startMs, endMs: nextRange.endMs };
      h.lastRange = range;
    }
    if (!range) return;

    const token = ++h.queryToken;
    h.loading = true;
    h.loadingMore = append;
    h.error = null;
    clearHistoryError();
    updateHistoryControls();

    if (!append && h.items.length === 0) {
      els.historyChart.replaceChildren(loadingState("正在查询历史数据…"));
      els.historyTableBody.replaceChildren(loadingState("正在读取历史记录…"));
    }

    try {
      const result = await client.data.queryHistory({
        deviceId: h.deviceId,
        pointId: h.pointId,
        startMs: range.startMs,
        endMs: range.endMs,
        limit: HISTORY_LIMIT,
        cursor: append ? h.nextCursor : undefined,
      });
      if (destroyed || token !== h.queryToken) return;

      const items = Array.isArray(result && result.items) ? result.items : [];
      h.point = result && result.point ? result.point : h.point;
      h.intervalMs = num(result && result.interval_ms, 0);
      h.hasMore = Boolean(result && result.has_more);
      h.nextCursor = result && result.next_cursor !== undefined ? result.next_cursor : null;
      h.items = append ? h.items.concat(items) : items;
      h.queried = true;
      h.loading = false;
      h.loadingMore = false;
      state.lastUpdatedAt = Date.now();
      renderHistoryResults({ preserveScroll: append });
      renderUpdatedLabel();
      updateHistoryFooter();
    } catch (error) {
      if (destroyed || token !== h.queryToken) return;
      h.loading = false;
      h.loadingMore = false;
      h.error = error;
      console.warn("[data] 历史查询失败：", error);
      notify(`历史查询失败：${errorMessage(error)}`, {
        tone: "danger",
        testId: "data-history-error",
      });
      showHistoryError(`查询失败：${errorMessage(error)}`);
      if (h.items.length === 0) {
        h.queried = true;
        els.historyChart.replaceChildren(
          el(
            "div",
            { class: "el-data-error", testId: "history-error" },
            errorState(error, () => {
              void runHistoryQuery();
            }),
          ),
        );
        els.historyTableBody.replaceChildren();
        setVisible(els.historyFooter, false);
      }
      updateHistoryControls();
    } finally {
      if (!destroyed && token === h.queryToken) {
        h.loading = false;
        h.loadingMore = false;
        updateHistoryControls();
        updateHistoryFooter();
        renderUpdatedLabel();
      }
    }
  }

  /* ------------------------------ 故障事件 ------------------------------ */

  function faultFiltersActive() {
    return (
      state.faults.entityType !== "all" ||
      state.faults.unresolvedOnly ||
      String(state.faults.q || "").trim() !== ""
    );
  }

  function updateFaultCount() {
    if (!state.faults.loaded) {
      els.faultCount.textContent = "—";
      return;
    }
    const items = state.faults.items;
    const open = items.filter((item) => item.resolved_at === null || item.resolved_at === undefined).length;
    els.faultCount.textContent = `${faultFiltersActive() ? "匹配 " : ""}${fmtInt(items.length)} 条 · 未恢复 ${fmtInt(open)}`;
  }

  function renderFaultsBody({ preserveScroll = true } = {}) {
    if (destroyed) return;
    updateFaultCount();

    if (!state.faults.loaded && state.faults.error) {
      els.faultBody.replaceChildren(
        el(
          "div",
          { class: "el-data-error", testId: "fault-error" },
          errorState(state.faults.error, () => {
            void loadFaults({ userInitiated: true, preserveScroll: false });
          }),
        ),
      );
      return;
    }
    if (!state.faults.loaded) {
      els.faultBody.replaceChildren(loadingState("正在加载故障事件…"));
      return;
    }
    if (state.faults.items.length === 0) {
      const filtered = faultFiltersActive();
      els.faultBody.replaceChildren(
        emptyState({
          icon: filtered ? "filter" : "check-circle",
          title: filtered ? "无匹配故障" : "暂无故障事件",
          description: filtered
            ? "当前实体类型、未恢复或关键字条件没有匹配的故障记录。"
            : state.scenario === "empty"
              ? "全新部署网关没有故障事件记录。"
              : "当前网关没有未恢复或已恢复的故障事件。",
          actions: filtered
            ? [
                {
                  label: "清除筛选",
                  variant: "secondary",
                  icon: "filter",
                  testId: "fault-clear-filters",
                  onClick: () => resetFaultFilters(),
                },
              ]
            : [],
          testId: filtered ? "fault-no-match" : "fault-empty",
        }),
      );
      return;
    }

    const now = Date.now();
    const node = table({
      columns: [
        {
          key: "ts",
          label: "发生时间",
          width: 168,
          mono: true,
          render: (fault) => fmtDateTime(fault.ts_ms),
          title: (fault) => String(fault.ts_ms || ""),
        },
        {
          key: "entity",
          label: "实体",
          width: 190,
          render: (fault) =>
            el(
              "div",
              { class: "el-data-fault-entity", title: `${fault.entity_name || ""} · ${fault.entity_id || ""}` },
              el("div", { class: "el-data-fault-entity-name" }, fault.entity_name || fault.entity_id || "—"),
              el("div", { class: "el-data-fault-entity-id el-mono el-muted" }, fault.entity_id || "—"),
            ),
        },
        {
          key: "type",
          label: "类型",
          width: 150,
          render: (fault) =>
            el(
              "div",
              {
                class: "el-data-fault-type",
                style: { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "3px", minWidth: "0" },
              },
              el("span", { class: "el-data-fault-event" }, eventTypeLabel(fault.event_type)),
              entityTypeBadge(fault.entity_type),
            ),
        },
        {
          key: "severity",
          label: "严重度",
          width: 96,
          render: (fault) => severityBadge(fault.severity),
        },
        {
          key: "message",
          label: "消息",
          render: (fault) =>
            el("span", { class: "el-data-fault-message", title: String(fault.message || "") }, fault.message || "—"),
        },
        {
          key: "resolved",
          label: "恢复时间",
          width: 168,
          render: (fault) => {
            if (fault.resolved_at === null || fault.resolved_at === undefined) {
              return el(
                "span",
                { class: "el-data-recovery", "data-state": "open", style: { color: "var(--godesk-warning)" } },
                "未恢复",
              );
            }
            return el("span", { class: "el-data-time el-mono el-num" }, fmtDateTime(fault.resolved_at));
          },
        },
        {
          key: "duration",
          label: "持续时长",
          width: 120,
          align: "right",
          mono: true,
          render: (fault) => {
            const open = fault.resolved_at === null || fault.resolved_at === undefined;
            const duration = open
              ? Math.max(0, now - num(fault.ts_ms, now))
              : Math.max(0, num(fault.resolved_at, 0) - num(fault.ts_ms, 0));
            return el(
              "span",
              {
                class: "el-data-duration",
                "data-state": open ? "open" : "resolved",
                style: open ? { color: "var(--godesk-warning)" } : undefined,
              },
              open ? `持续中 · ${fmtDuration(duration)}` : fmtDuration(duration),
            );
          },
        },
      ],
      rows: state.faults.items,
      rowKey: (fault) => fault.id,
      dense: true,
      stickyHeader: true,
      ariaLabel: "故障事件记录",
      testId: "fault-table",
      rowTestId: (fault) => `fault-row-${safeId(fault.id)}`,
      rowClass: (fault) => (fault.resolved_at === null ? "el-data-fault-open" : ""),
    });
    replaceContainer(els.faultBody, node, preserveScroll);
  }

  function resetFaultFilters() {
    state.faults.entityType = "all";
    state.faults.unresolvedOnly = false;
    state.faults.q = "";
    els.faultEntity.value = "all";
    els.faultUnresolved.input.checked = false;
    els.faultSearch.input.value = "";
    void loadFaults({ preserveScroll: false, userInitiated: true });
  }

  function onFaultEntityChange(value) {
    state.faults.entityType = String(value || "all");
    void loadFaults({ preserveScroll: false, userInitiated: true });
  }

  function onFaultSearchInput(value) {
    state.faults.q = value;
    if (state.faultSearchTimer) clearTimeout(state.faultSearchTimer);
    state.faultSearchTimer = setTimeout(() => {
      state.faultSearchTimer = 0;
      if (!destroyed) void loadFaults({ preserveScroll: false, userInitiated: true });
    }, SEARCH_DEBOUNCE_MS);
  }

  async function loadFaults({ quiet = false, preserveScroll = true, userInitiated = false } = {}) {
    if (destroyed || !client) return false;
    const token = ++state.faults.token;
    state.faults.loading = true;
    if (!state.faults.loaded) renderFaultsBody({ preserveScroll: false });
    try {
      const items = await client.data.listFaults({
        entity_type: state.faults.entityType !== "all" ? state.faults.entityType : undefined,
        unresolved_only: state.faults.unresolvedOnly ? true : undefined,
        q: String(state.faults.q || "").trim() || undefined,
      });
      if (destroyed || token !== state.faults.token) return false;
      state.faults.items = Array.isArray(items) ? items : [];
      state.faults.loaded = true;
      state.faults.error = null;
      state.errors.faults = null;
      state.lastUpdatedAt = Date.now();
      renderFaultsBody({ preserveScroll });
      renderUpdatedLabel();
      return true;
    } catch (error) {
      if (destroyed || token !== state.faults.token) return false;
      state.faults.error = error;
      state.errors.faults = error;
      console.warn("[data] 故障事件加载失败：", error);
      if (!state.faults.loaded || userInitiated) {
        renderFaultsBody({ preserveScroll: false });
      }
      if (userInitiated || (!quiet && !state.faults.loaded)) {
        notify(`故障事件加载失败：${errorMessage(error)}`, {
          tone: "danger",
          testId: "data-faults-error",
        });
      }
      renderUpdatedLabel();
      return false;
    } finally {
      if (!destroyed && token === state.faults.token) {
        state.faults.loading = false;
        if (!state.faults.loaded) renderFaultsBody({ preserveScroll: false });
      }
    }
  }

  /* ------------------------------ 控制审计 ------------------------------ */

  function auditFiltersActive() {
    return state.audit.deviceId !== "all" || state.audit.status !== "all" || state.audit.source !== "all";
  }

  function updateAuditCount() {
    if (!state.audit.loaded) {
      els.auditCount.textContent = "—";
      return;
    }
    els.auditCount.textContent = `${auditFiltersActive() ? "匹配 " : ""}${fmtInt(state.audit.items.length)} 条`;
  }

  function refreshAuditDeviceOptions(force = false) {
    if (destroyed) return false;
    const map = new Map();
    for (const device of state.devices) map.set(device.id, device.name || device.id);
    for (const [id, name] of state.audit.knownDevices) map.set(id, name);
    for (const item of state.audit.items) {
      if (item && item.device_id) map.set(item.device_id, item.device_name || item.device_id);
    }
    state.audit.knownDevices = map;
    const entries = Array.from(map.entries()).sort((a, b) =>
      String(a[1]).localeCompare(String(b[1]), "zh-CN"),
    );
    const signature = entries.map(([id, name]) => `${id}:${name}`).join("|");
    if (!force && signature === state.audit.optionsSignature) {
      return false;
    }
    state.audit.optionsSignature = signature;
    let changed = false;
    if (state.audit.deviceId !== "all" && !entries.some(([id]) => id === state.audit.deviceId)) {
      state.audit.deviceId = "all";
      changed = true;
    }
    fillSelect(
      els.auditDevice,
      [{ value: "all", label: "全部设备" }].concat(
        entries.map(([id, name]) => ({ value: id, label: `${name} (${id})` })),
      ),
      state.audit.deviceId,
    );
    els.auditDevice.value = state.audit.deviceId;
    return changed;
  }

  function auditErrorSummary(item) {
    const code = String(item.error_code || "");
    const message = String(item.error_message || "");
    if (!code && !message) return el("span", { class: "el-muted" }, "—");
    return el(
      "div",
      {
        class: "el-data-audit-error",
        title: [code, message].filter(Boolean).join(" · "),
        style: { display: "flex", flexDirection: "column", gap: "1px", minWidth: "0" },
      },
      code ? el("span", { class: "el-data-audit-error-code el-mono" }, code) : null,
      message
        ? el(
            "span",
            {
              class: "el-data-audit-error-msg",
              style: { overflowWrap: "anywhere", color: "var(--godesk-danger)" },
            },
            message,
          )
        : null,
    );
  }

  function renderAuditsBody({ preserveScroll = true } = {}) {
    if (destroyed) return;
    updateAuditCount();

    if (!state.audit.loaded && state.audit.error) {
      els.auditBody.replaceChildren(
        el(
          "div",
          { class: "el-data-error", testId: "audit-error" },
          errorState(state.audit.error, () => {
            void loadAudits({ userInitiated: true, preserveScroll: false });
          }),
        ),
      );
      return;
    }
    if (!state.audit.loaded) {
      els.auditBody.replaceChildren(loadingState("正在加载控制审计…"));
      return;
    }
    if (state.audit.items.length === 0) {
      const filtered = auditFiltersActive();
      els.auditBody.replaceChildren(
        emptyState({
          icon: filtered ? "filter" : "terminal",
          title: filtered ? "无匹配审计记录" : "暂无控制审计",
          description: filtered
            ? "当前设备、状态或来源条件没有匹配的控制执行记录。"
            : state.scenario === "empty"
              ? "全新部署网关没有控制执行记录。"
              : "当前网关尚无控制执行审计记录。",
          actions: filtered
            ? [
                {
                  label: "清除筛选",
                  variant: "secondary",
                  icon: "filter",
                  testId: "audit-clear-filters",
                  onClick: () => resetAuditFilters(),
                },
              ]
            : [],
          testId: filtered ? "audit-no-match" : "audit-empty",
        }),
      );
      return;
    }

    const node = table({
      columns: [
        {
          key: "exec_id",
          label: "exec_id",
          width: 196,
          mono: true,
          render: (item) =>
            el(
              "span",
              { class: "el-data-exec el-mono el-truncate", title: String(item.exec_id || "") },
              item.exec_id || "—",
            ),
        },
        {
          key: "source",
          label: "来源",
          width: 178,
          render: (item) => el("span", { class: "el-data-source", title: String(item.source || "") }, sourceLabel(item.source)),
        },
        {
          key: "device",
          label: "设备",
          width: 160,
          render: (item) =>
            el(
              "div",
              { class: "el-data-audit-device", title: String(item.device_id || "") },
              el("div", null, item.device_name || item.device_id || "—"),
            ),
        },
        {
          key: "control",
          label: "控制模板",
          width: 180,
          render: (item) =>
            el(
              "div",
              { class: "el-data-audit-control", title: String(item.control_template_id || "") },
              el("div", null, item.control_name || "—"),
              el("div", { class: "el-mono el-muted el-data-audit-control-id" }, item.control_template_id || "—"),
            ),
        },
        {
          key: "status",
          label: "状态",
          width: 130,
          render: (item) => controlBadge(item.status),
        },
        {
          key: "time",
          label: "时间",
          width: 168,
          mono: true,
          render: (item) => fmtDateTime(item.created_at),
          title: (item) => `创建 ${item.created_at || "—"}${item.finished_at ? ` · 完成 ${item.finished_at}` : ""}`,
        },
        {
          key: "error",
          label: "错误摘要",
          render: (item) => auditErrorSummary(item),
        },
      ],
      rows: state.audit.items,
      rowKey: (item) => item.exec_id,
      selectedKey: state.audit.selectedKey,
      onRowClick: (item) => openAuditDetail(item),
      dense: true,
      stickyHeader: true,
      ariaLabel: "控制审计日志",
      testId: "audit-table",
      rowTestId: (item) => `audit-row-${safeId(item.exec_id)}`,
      rowClass: (item) => (item.status === "unknown_timeout" ? "el-data-audit-unknown" : ""),
    });
    if (node.tbody) {
      const byId = new Map(state.audit.items.map((item) => [String(item.exec_id), item]));
      for (const row of node.tbody.querySelectorAll("tr[data-row-key]")) {
        const item = byId.get(row.getAttribute("data-row-key"));
        if (item && item.status === "unknown_timeout") row.dataset.tone = "warning";
      }
    }
    replaceContainer(els.auditBody, node, preserveScroll);
    if (state.audit.selectedKey !== null) markSelectedRow(els.auditBody, state.audit.selectedKey);
  }

  function resetAuditFilters() {
    state.audit.deviceId = "all";
    state.audit.status = "all";
    state.audit.source = "all";
    els.auditDevice.value = "all";
    els.auditStatus.value = "all";
    els.auditSource.value = "all";
    void loadAudits({ preserveScroll: false, userInitiated: true });
  }

  function onAuditDeviceChange(value) {
    state.audit.deviceId = String(value || "all");
    void loadAudits({ preserveScroll: false, userInitiated: true });
  }

  function onAuditStatusChange(value) {
    state.audit.status = String(value || "all");
    void loadAudits({ preserveScroll: false, userInitiated: true });
  }

  function onAuditSourceChange(value) {
    state.audit.source = String(value || "all");
    void loadAudits({ preserveScroll: false, userInitiated: true });
  }

  async function loadAudits({ quiet = false, preserveScroll = true, userInitiated = false } = {}) {
    if (destroyed || !client) return false;
    refreshAuditDeviceOptions(false);
    const token = ++state.audit.token;
    state.audit.loading = true;
    if (!state.audit.loaded) renderAuditsBody({ preserveScroll: false });
    try {
      const items = await client.data.listControlAudits({
        device_id: state.audit.deviceId !== "all" ? state.audit.deviceId : undefined,
        status: state.audit.status !== "all" ? state.audit.status : undefined,
        source: state.audit.source !== "all" ? state.audit.source : undefined,
      });
      if (destroyed || token !== state.audit.token) return false;
      state.audit.items = Array.isArray(items) ? items : [];
      state.audit.loaded = true;
      state.audit.error = null;
      state.errors.audits = null;
      state.lastUpdatedAt = Date.now();
      refreshAuditDeviceOptions(false);
      renderAuditsBody({ preserveScroll });
      renderUpdatedLabel();
      return true;
    } catch (error) {
      if (destroyed || token !== state.audit.token) return false;
      state.audit.error = error;
      state.errors.audits = error;
      console.warn("[data] 控制审计加载失败：", error);
      if (!state.audit.loaded || userInitiated) {
        renderAuditsBody({ preserveScroll: false });
      }
      if (userInitiated || (!quiet && !state.audit.loaded)) {
        notify(`控制审计加载失败：${errorMessage(error)}`, {
          tone: "danger",
          testId: "data-audit-error",
        });
      }
      renderUpdatedLabel();
      return false;
    } finally {
      if (!destroyed && token === state.audit.token) {
        state.audit.loading = false;
        if (!state.audit.loaded) renderAuditsBody({ preserveScroll: false });
      }
    }
  }

  function openAuditDetail(item) {
    if (destroyed || !item || !item.exec_id) return;
    state.audit.selectedKey = item.exec_id;
    markSelectedRow(els.auditBody, item.exec_id);
    if (state.openModal) {
      try {
        state.openModal.close("replaced");
      } catch (error) {
        console.warn("[data] 关闭旧详情失败：", error);
      }
      state.openModal = null;
    }
    let handle = null;
    handle = openModal({
      title: "控制审计详情",
      description: `${item.device_name || item.device_id || "—"} · ${item.control_name || item.control_template_id || "—"} · ${item.exec_id}`,
      testId: "audit-detail",
      width: 860,
      content: loadingState("正在加载控制审计详情…"),
      actions: [{ label: "关闭", variant: "secondary" }],
      onClose: () => {
        if (state.openModal === handle) state.openModal = null;
      },
    });
    state.openModal = handle;
    void loadAuditDetailInto(handle, item.exec_id);
  }

  async function loadAuditDetailInto(handle, execId) {
    try {
      const audit = await client.data.getControlAudit(execId);
      if (destroyed || state.openModal !== handle) return;
      handle.body.replaceChildren(buildAuditDetail(audit));
    } catch (error) {
      if (destroyed || state.openModal !== handle) return;
      console.warn("[data] 控制审计详情加载失败：", error);
      notify(`控制审计详情加载失败：${errorMessage(error)}`, {
        tone: "danger",
        testId: "data-audit-detail-error",
      });
      handle.body.replaceChildren(
        el(
          "div",
          { class: "el-data-error", testId: "audit-detail-error" },
          errorState(error, () => {
            handle.body.replaceChildren(loadingState("正在重新加载控制审计详情…"));
            void loadAuditDetailInto(handle, execId);
          }),
        ),
      );
    }
  }

  function elapsedText(ms) {
    const value = Math.max(0, num(ms, 0));
    return value < 1000 ? fmtLatency(value) : fmtDuration(value);
  }

  function stepDuration(step) {
    const started = numberOrNull(step.started_at);
    const finished = numberOrNull(step.finished_at);
    if (started === null) return "—";
    if (finished === null) return step.status === "running" ? "运行中" : "—";
    return elapsedText(finished - started);
  }

  function buildAuditDetail(audit) {
    const steps = Array.isArray(audit.steps) ? audit.steps : [];
    const wrap = el("div", { class: "el-data-detail el-vstack el-gap-8" });
    const header = el(
      "div",
      { class: "el-toolbar-row" },
      controlBadge(audit.status),
      audit.error_code ? badge(audit.error_code, "danger", { mono: true, title: audit.error_message || audit.error_code }) : null,
      spacer(),
      el("span", { class: "el-muted el-mono el-num" }, `创建 ${fmtDateTime(audit.created_at)}`),
    );
    wrap.append(header);

    if (audit.status === "unknown_timeout") {
      wrap.append(
        compactNotice(
          "warning",
          "alert-triangle",
          "结果未知（unknown_timeout）：写请求可能已送达设备，禁止自动重试；请人工核对设备状态后使用新的幂等键重新下发。",
          "audit-unknown-warning",
        ),
      );
    }

    const duration =
      audit.created_at !== null && audit.finished_at !== null
        ? elapsedText(num(audit.finished_at, 0) - num(audit.created_at, 0))
        : audit.finished_at === null
          ? "进行中"
          : "—";
    wrap.append(
      kvList([
        { label: "执行 ID", value: audit.exec_id || "—", mono: true },
        { label: "幂等键", value: audit.idempotency_key || "—", mono: true },
        { label: "来源", value: sourceLabel(audit.source), title: audit.source || "" },
        { label: "设备", value: `${audit.device_name || audit.device_id || "—"} (${audit.device_id || "—"})` },
        { label: "控制模板", value: `${audit.control_name || "—"} (${audit.control_template_id || "—"})` },
        { label: "创建时间", value: fmtDateTime(audit.created_at), mono: true },
        { label: "完成时间", value: audit.finished_at === null ? "进行中" : fmtDateTime(audit.finished_at), mono: true },
        { label: "总耗时", value: duration, mono: true },
        { label: "错误码", value: audit.error_code || "—", mono: true },
        { label: "错误信息", value: audit.error_message || "—" },
      ]),
    );

    wrap.append(
      jsonBlock(audit.params && typeof audit.params === "object" ? audit.params : {}, {
        title: "参数 JSON",
        testId: "audit-params",
        maxHeight: 180,
      }),
    );

    wrap.append(el("h3", { class: "el-data-detail-heading" }, `分步执行明细（${fmtInt(steps.length)} 步）`));
    wrap.append(
      table({
        columns: [
          { key: "step_id", label: "步骤", width: 160, mono: true },
          { key: "type", label: "类型", width: 100, render: (step) => stepTypeLabel(step.type) },
          { key: "status", label: "状态", width: 112, render: (step) => stepStatusBadge(step.status) },
          {
            key: "duration",
            label: "耗时",
            width: 90,
            align: "right",
            mono: true,
            render: (step) => stepDuration(step),
          },
          {
            key: "tx",
            label: "TX Hex",
            render: (step) => {
              const text = hexText(step.raw_tx_hex);
              return el(
                "span",
                { class: "el-data-step-hex el-mono", title: text || "无 TX 报文" },
                text || "—",
              );
            },
          },
          {
            key: "rx",
            label: "RX Hex",
            render: (step) => {
              const text = hexText(step.raw_rx_hex);
              return el(
                "span",
                { class: "el-data-step-hex el-mono", title: text || "无 RX 报文" },
                text || "—",
              );
            },
          },
          {
            key: "error",
            label: "错误",
            width: 150,
            render: (step) =>
              step.error
                ? el("span", { class: "el-data-audit-error-msg", style: { color: "var(--godesk-danger)" } }, step.error)
                : "—",
          },
        ],
        rows: steps,
        rowKey: (step, index) => step.step_id || `step-${index}`,
        dense: true,
        ariaLabel: "控制审计分步执行明细",
        testId: "audit-step-table",
        empty: "无步骤记录",
      }),
    );

    for (const step of steps) {
      if (!step.read_fields?.length) continue;
      wrap.append(jsonBlock(step.read_fields, {
        title: `${step.step_id} · 读取字段${step.attempt ? `（第 ${step.attempt} 次）` : ""}`,
        maxHeight: 220,
      }));
    }

    if (audit.cleanup_error) {
      wrap.append(
        compactNotice(
          "danger",
          "alert-triangle",
          `清理步骤错误（cleanup_error）：${audit.cleanup_error}`,
          "audit-cleanup-error",
        ),
      );
    }
    return wrap;
  }

  /* ------------------------------ 数据加载 ------------------------------ */

  function applyScenarioState() {
    view.dataset.scenario = state.scenario || "";
    renderNotices();
    renderHistoryContext();
    if (!state.history.queried && !state.history.loading) renderHistoryPanelState();
    renderUpdatedLabel();
  }

  async function loadCore({ quiet = false, userInitiated = false } = {}) {
    if (destroyed || !client) return false;
    const token = ++state.coreToken;
    const results = await Promise.allSettled([
      client.system.getScenario(),
      client.system.getHealth(),
      client.data.getStorageQuota(),
      client.system.getMetrics(),
    ]);
    if (destroyed || token !== state.coreToken) return false;

    const [scenarioResult, healthResult, quotaResult, metricsResult] = results;
    if (scenarioResult.status === "fulfilled" && typeof scenarioResult.value === "string") {
      state.scenario = scenarioResult.value;
    } else if (scenarioResult.status === "rejected") {
      console.warn("[data] 场景读取失败：", scenarioResult.reason);
    }
    if (healthResult.status === "fulfilled") {
      state.health = healthResult.value;
      state.errors.core = null;
    } else {
      state.errors.core = healthResult.reason;
      console.warn("[data] 健康状态读取失败：", healthResult.reason);
    }
    if (quotaResult.status === "fulfilled") {
      state.quota = quotaResult.value || null;
      state.errors.quota = null;
    } else {
      state.errors.quota = quotaResult.reason;
      console.warn("[data] 存储配额读取失败：", quotaResult.reason);
    }
    if (metricsResult.status === "fulfilled") {
      state.metrics = metricsResult.value || null;
    } else {
      console.warn("[data] 运行指标读取失败：", metricsResult.reason);
    }
    state.coreLoaded = true;
    renderQuota();
    applyScenarioState();
    updateHistoryControls();
    renderUpdatedLabel();
    if (userInitiated) {
      const failed = results.some((result) => result.status === "rejected");
      if (failed) {
        notify("部分存储或健康指标刷新失败。", { tone: "warning", testId: "data-core-error" });
      }
    } else if (!quiet) {
      const failed = results.some((result) => result.status === "rejected");
      if (failed) console.warn("[data] 部分核心指标加载失败");
    }
    return true;
  }

  async function loadSnapshot({ quiet = false, preserveScroll = true, userInitiated = false } = {}) {
    if (destroyed || !client) return false;
    const token = ++state.snapshot.token;
    state.snapshot.loading = true;
    if (!state.snapshot.loaded) renderSnapshotBody({ preserveScroll: false });
    try {
      const points = await client.data.getSnapshot();
      if (destroyed || token !== state.snapshot.token) return false;
      const list = Array.isArray(points) ? points : [];
      state.snapshot.points = list;
      state.snapshot.loaded = true;
      state.snapshot.loading = false;
      state.snapshot.error = null;
      state.errors.snapshot = null;
      const models = buildDeviceModels(list);
      state.devices = models;
      state.snapshot.deviceSignature = deviceSignature(models);
      state.lastUpdatedAt = Date.now();
      renderSnapshotBody({ preserveScroll });
      refreshHistoryOptions({ force: false });
      const auditOptionsChanged = refreshAuditDeviceOptions(false);
      if (!state.deepLink.applied) applyDeepLinkSelection();
      if (auditOptionsChanged && state.audit.loaded) {
        void loadAudits({ quiet: true, preserveScroll: true });
      }
      renderUpdatedLabel();
      return true;
    } catch (error) {
      if (destroyed || token !== state.snapshot.token) return false;
      state.snapshot.loading = false;
      state.snapshot.error = error;
      state.errors.snapshot = error;
      console.warn("[data] 实时快照加载失败：", error);
      if (!state.snapshot.loaded) {
        renderSnapshotBody({ preserveScroll: false });
      } else if (userInitiated) {
        notify(`实时快照刷新失败：${errorMessage(error)}`, {
          tone: "danger",
          testId: "data-snapshot-error",
        });
      }
      renderUpdatedLabel();
      return false;
    } finally {
      if (!destroyed && token === state.snapshot.token) {
        state.snapshot.loading = false;
        if (!state.snapshot.loaded) renderSnapshotBody({ preserveScroll: false });
      }
    }
  }

  function applyDeepLinkSelection() {
    if (destroyed || state.deepLink.applied || !state.coreLoaded || !state.snapshot.loaded) return;
    state.deepLink.applied = true;
    const rawDevice = String(query.device || "").trim();
    const rawPoint = String(query.point || "").trim();
    let device = state.devices.find((entry) => entry.id === rawDevice) || null;
    if (!device && rawPoint) {
      device = state.devices.find((entry) => entry.points.some((point) => point.point_id === rawPoint)) || null;
    }
    if (!device) return;
    const point = device.points.find((entry) => entry.point_id === rawPoint) || null;
    state.history.deviceId = device.id;
    state.history.pointId = point ? point.point_id : device.points.length > 0 ? device.points[0].point_id : "";
    refreshHistoryOptions({ force: true });
    updatePointHint();
    if (
      state.activeTab === "history" &&
      rawPoint &&
      point &&
      state.scenario !== "empty" &&
      !isCoreOffline()
    ) {
      void runHistoryQuery();
    }
  }

  async function bootstrap() {
    await Promise.allSettled([
      loadCore({ quiet: true }),
      loadSnapshot({ quiet: true, preserveScroll: false }),
      loadFaults({ quiet: true, preserveScroll: false }),
      loadAudits({ quiet: true, preserveScroll: false }),
    ]);
    if (destroyed) return;
    refreshHistoryOptions({ force: true });
    refreshAuditDeviceOptions(true);
    applyDeepLinkSelection();
    renderNotices();
    renderHistoryContext();
    renderHistoryPanelState();
    updateHistoryControls();
    renderUpdatedLabel();
  }

  async function refreshAll() {
    if (destroyed || refreshBtn.disabled) return;
    refreshBtn.disabled = true;
    refreshBtn.setAttribute("aria-busy", "true");
    try {
      await Promise.allSettled([
        loadCore({ quiet: false, userInitiated: true }),
        loadSnapshot({ quiet: false, preserveScroll: true, userInitiated: true }),
        loadFaults({ quiet: false, preserveScroll: true, userInitiated: true }),
        loadAudits({ quiet: false, preserveScroll: true, userInitiated: true }),
      ]);
    } finally {
      if (!destroyed) {
        refreshBtn.disabled = false;
        refreshBtn.removeAttribute("aria-busy");
        refreshHistoryOptions({ force: false });
        refreshAuditDeviceOptions(false);
        renderNotices();
        renderHistoryContext();
        updateHistoryControls();
        renderUpdatedLabel();
      }
    }
  }

  /* ------------------------------ 事件与节流 ------------------------------ */

  const pendingScopes = new Set();

  function scheduleRefresh(scope) {
    if (destroyed || state.openModal) return;
    pendingScopes.add(scope);
    if (state.refreshTimer) return;
    const wait = Math.max(40, REFRESH_MIN_MS - Math.max(0, Date.now() - state.lastFlushAt));
    state.refreshTimer = setTimeout(() => {
      state.refreshTimer = 0;
      void flushRefresh();
    }, wait);
  }

  async function flushRefresh() {
    if (destroyed) return;
    if (state.openModal) {
      pendingScopes.clear();
      return;
    }
    const scopes = Array.from(pendingScopes);
    pendingScopes.clear();
    if (scopes.length === 0) return;
    state.lastFlushAt = Date.now();
    const jobs = [];
    if (scopes.includes("snapshot")) jobs.push(loadSnapshot({ quiet: true, preserveScroll: true }));
    if (scopes.includes("faults")) jobs.push(loadFaults({ quiet: true, preserveScroll: true }));
    if (scopes.includes("audit")) jobs.push(loadAudits({ quiet: true, preserveScroll: true }));
    if (scopes.includes("core")) jobs.push(loadCore({ quiet: true }));
    await Promise.allSettled(jobs);
    if (!destroyed) {
      renderUpdatedLabel();
      if (state.activeTab === "history") updateHistoryControls();
    }
  }

  function clearRefreshTimer() {
    if (state.refreshTimer) {
      clearTimeout(state.refreshTimer);
      state.refreshTimer = 0;
    }
    pendingScopes.clear();
  }

  function onTickEvent() {
    if (destroyed || state.openModal) return;
    if (state.activeTab === "snapshot") scheduleRefresh("snapshot");
    else if (state.activeTab === "faults") scheduleRefresh("faults");
    else if (state.activeTab === "audit") scheduleRefresh("audit");
  }

  function onHealthEvent(health) {
    if (destroyed) return;
    if (health && typeof health === "object") state.health = health;
    scheduleRefresh("core");
    renderUpdatedLabel();
  }

  function onScenarioEvent(payload) {
    if (destroyed) return;
    const next =
      payload && typeof payload === "object"
        ? String(payload.scenario || payload.id || "")
        : String(payload || "");
    if (next) state.scenario = next;
    clearRefreshTimer();
    state.history.queryToken += 1;
    state.history.loading = false;
    state.history.loadingMore = false;
    state.audit.knownDevices = new Map();
    state.audit.optionsSignature = "";
    if (next === "empty") {
      state.snapshot.points = [];
      state.snapshot.loaded = true;
      state.snapshot.loading = false;
      state.snapshot.error = null;
      state.snapshot.deviceSignature = "";
      state.devices = [];
      state.faults.items = [];
      state.faults.loaded = true;
      state.faults.loading = false;
      state.faults.error = null;
      state.audit.items = [];
      state.audit.loaded = true;
      state.audit.loading = false;
      state.audit.error = null;
      state.audit.deviceId = "all";
      resetHistoryResults();
      renderSnapshotBody({ preserveScroll: false });
      renderFaultsBody({ preserveScroll: false });
      renderAuditsBody({ preserveScroll: false });
      refreshHistoryOptions({ force: true });
      refreshAuditDeviceOptions(true);
    }
    applyScenarioState();
    updateHistoryControls();
    renderUpdatedLabel();
    void Promise.allSettled([
      loadCore({ quiet: true }),
      loadSnapshot({ quiet: true, preserveScroll: next !== "empty" }),
      loadFaults({ quiet: true, preserveScroll: next !== "empty" }),
      loadAudits({ quiet: true, preserveScroll: next !== "empty" }),
    ]).then(() => {
      if (destroyed) return;
      refreshHistoryOptions({ force: true });
      refreshAuditDeviceOptions(true);
      applyScenarioState();
      updateHistoryControls();
      renderUpdatedLabel();
    });
  }

  function onControlEvent() {
    if (destroyed || state.openModal) return;
    if (state.activeTab === "audit") scheduleRefresh("audit");
    if (state.activeTab === "faults") scheduleRefresh("faults");
  }

  if (client && typeof client.on === "function") {
    try {
      unsubscribes.push(client.on("tick", onTickEvent));
      unsubscribes.push(client.on("health", onHealthEvent));
      unsubscribes.push(client.on("scenario", onScenarioEvent));
      unsubscribes.push(client.on("control", onControlEvent));
    } catch (error) {
      console.warn("[data] 事件订阅失败：", error);
    }
  }

  if (typeof ctx.onLayout === "function") {
    layoutUnsub = ctx.onLayout((nextBreakpoint) => {
      if (destroyed) return;
      breakpoint = nextBreakpoint;
      view.dataset.bp = nextBreakpoint;
      if (state.history.chart) {
        try {
          state.history.chart.update({ height: chartHeight() });
        } catch (error) {
          console.warn("[data] 历史曲线重绘失败：", error);
        }
      }
    });
  }

  try {
    els.historyRange.select(state.history.preset, true);
  } catch {
    /* 分段控件自身已初始化，忽略 */
  }

  void bootstrap();

  return {
    focusSearch() {
      if (destroyed) return false;
      const target =
        state.activeTab === "snapshot"
          ? els.snapshotSearch.input
          : state.activeTab === "faults"
            ? els.faultSearch.input
            : null;
      if (!target || target.disabled) return false;
      try {
        target.focus();
        return true;
      } catch {
        return false;
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearRefreshTimer();
      if (state.snapshotSearchTimer) {
        clearTimeout(state.snapshotSearchTimer);
        state.snapshotSearchTimer = 0;
      }
      if (state.faultSearchTimer) {
        clearTimeout(state.faultSearchTimer);
        state.faultSearchTimer = 0;
      }
      for (const unsubscribe of unsubscribes) {
        try {
          if (typeof unsubscribe === "function") unsubscribe();
        } catch (error) {
          console.warn("[data] 取消事件订阅失败：", error);
        }
      }
      unsubscribes.length = 0;
      if (typeof layoutUnsub === "function") {
        try {
          layoutUnsub();
        } catch (error) {
          console.warn("[data] 取消布局订阅失败：", error);
        }
        layoutUnsub = null;
      }
      destroyHistoryChart();
      if (state.openModal) {
        try {
          state.openModal.close("view-destroy");
        } catch (error) {
          console.warn("[data] 关闭详情失败：", error);
        }
        state.openModal = null;
      }
    },
  };
}
