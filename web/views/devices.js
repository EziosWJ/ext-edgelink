/**
 * web/views/devices.js — 设备管理（严格三栏）。
 *
 * 左：通信通道 / 设备实例树；中：通道设备表或设备测点 / 任务 / 控制工作区；
 * 右：随左侧或中区选中对象切换的非模态属性检查器。
 *
 * 关键实现约束：
 * - 仅通过 dataClient 读取与写草稿，不直接修改 active 配置；
 * - 测点 tick 刷新采用单元格增量更新，不重建表格，保留筛选、滚动与选中行；
 * - 场景 core_offline 下保留最后已知拓扑，所有写入口禁用并提示；
 * - 响应式完全依赖 #app 容器断点（ctx.getBreakpoint/onLayout）。
 */

import {
  el,
  icon,
  button,
  iconButton,
  badge,
  healthBadge,
  qualityBadge,
  controlBadge,
  tabs,
  spacer,
  searchInput,
  segmented,
  select,
  input,
  field,
  formGrid,
  helpTip,
  toggle,
  kvList,
  section,
  table,
  emptyState,
  loadingState,
  errorState,
  toast,
  openModal,
  menuButton,
  setBusy,
} from "../components.js";
import {
  fmtValue,
  fmtValueStr,
  fmtInt,
  fmtFloat,
  fmtPercent,
  fmtDuration,
  fmtTime,
  fmtDateTime,
  formatAddress,
  modeLabel,
  modeShortLabel,
  fcName,
  taskModeLabel,
  healthLabel,
} from "../format.js";
import { dataClient } from "../services/data-client.js";

/* -------------------------------------------------------------------------- */
/* 常量与小工具                                                                */
/* -------------------------------------------------------------------------- */

const VIEW_NAME = "devices";
const ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const TAB_IDS = ["points", "tasks", "control"];
const QUALITY_FILTERS = [
  { value: "all", label: "全部" },
  { value: "abnormal", label: "异常" },
  { value: "good", label: "good" },
  { value: "paused", label: "paused" },
];
const ADDR_MODES = [
  { value: "offset", label: "0-based 偏移" },
  { value: "plc", label: "PLC 编号" },
];

const CHANNEL_STATUS = {
  idle: { label: "空闲", tone: "neutral", icon: "clock" },
  polling: { label: "采集中", tone: "success", icon: "activity" },
  backoff: { label: "重连退避", tone: "warning", icon: "refresh" },
  disabled: { label: "已停用", tone: "disabled", icon: "power" },
};

const HEALTH_META = {
  online: { icon: "check-circle", color: "var(--godesk-success)" },
  degraded: { icon: "alert-triangle", color: "var(--godesk-warning)" },
  offline: { icon: "x-circle", color: "var(--godesk-danger)" },
  probing: { icon: "activity", color: "var(--godesk-info)" },
  disabled: { icon: "power", color: "var(--godesk-muted)" },
};

const TASK_MODE_TONE = {
  periodic: "info",
  conditional: "warning",
  event: "accent",
};

const OP_LABELS = {
  eq: "等于",
  ne: "不等于",
  gt: "大于",
  gte: "大于等于",
  lt: "小于",
  lte: "小于等于",
  changed: "变化",
  rising_edge: "上升沿",
  falling_edge: "下降沿",
  quality_is: "质量为",
};

const STEP_TYPE_LABELS = {
  modbus_write: "写寄存器",
  delay: "延时",
  read_back: "读回确认",
  modbus_read: "读取寄存器",
  check_point: "前置检查",
};

const STEP_STATUS = {
  pending: { label: "待执行", tone: "neutral", icon: "clock" },
  running: { label: "执行中", tone: "info", icon: "activity" },
  succeeded: { label: "成功", tone: "success", icon: "check-circle" },
  failed: { label: "失败", tone: "danger", icon: "x-circle" },
  unknown_timeout: { label: "结果未知", tone: "warning", icon: "alert-triangle" },
  skipped: { label: "已跳过", tone: "disabled", icon: "minus" },
};

const HISTORY_POLICY_LABELS = {
  none: "不记录",
  periodic: "周期记录",
  on_change: "变化记录",
  deadband: "死区记录",
  all: "全量记录",
  on_event: "事件记录",
};

const DATA_TYPE_BYTES = {
  bool: 1,
  int16: 2,
  uint16: 2,
  int32: 4,
  uint32: 4,
  int64: 8,
  uint64: 8,
  float32: 4,
  float64: 8,
};

/* 检查器紧凑字段的本地 id 序号（仅用于 label/for 与 aria-describedby 关联）。 */
let compactFieldSeq = 0;

function pad2(value) {
  return String(value).padStart(2, "0");
}

function coreOfflineOf(scenario) {
  return scenario === "core_offline";
}

function storageDegradedOf(scenario) {
  return scenario === "storage_degraded";
}

function channelStatusMeta(status) {
  return CHANNEL_STATUS[status] || { label: status || "未知", tone: "neutral", icon: "circle" };
}

function healthMeta(health) {
  return HEALTH_META[health] || { icon: "help-circle", color: "var(--godesk-muted)" };
}

function channelLinkSummary(channel) {
  if (!channel) return "—";
  if (channel.mode === "rtu" || channel.mode === "rtu_over_udp" && channel.serial) {
    const serial = channel.serial || {};
    if (serial.device) {
      return `${serial.device} · ${fmtInt(serial.baud_rate)} · ${serial.data_bits || 8}${serial.parity || "N"}${serial.stop_bits || 1}`;
    }
  }
  const network = channel.network || {};
  if (network.host) return `${network.host}:${network.port || "—"}`;
  const serial = channel.serial || {};
  return serial.device ? `${serial.device} · ${fmtInt(serial.baud_rate)}` : "—";
}

function registerTypeForFunctionCode(fc) {
  const value = Number(fc);
  if (value === 1) return "coil";
  if (value === 2) return "discrete";
  if (value === 4) return "input";
  return "holding";
}

function channelStatusBadge(channel) {
  const meta = channelStatusMeta(channel && channel.status);
  return badge(meta.label, meta.tone, {
    icon: meta.icon,
    title: channel && channel.status_detail ? channel.status_detail : meta.label,
  });
}

function channelEnableBadge(enabled) {
  return enabled
    ? badge("已启用", "success", { icon: "check-circle" })
    : badge("已停用", "disabled", { icon: "power" });
}

function taskStatusBadge(task) {
  const status = task ? task.last_status : "idle";
  const map = {
    ok: { label: "正常", tone: "success", icon: "check-circle" },
    timeout: { label: "超时", tone: "warning", icon: "clock" },
    paused: { label: "暂停", tone: "disabled", icon: "pause" },
    idle: { label: "空闲", tone: "neutral", icon: "clock" },
    error: { label: "错误", tone: "danger", icon: "x-circle" },
  };
  const meta = map[status] || { label: status || "—", tone: "neutral", icon: "circle" };
  return badge(meta.label, meta.tone, { icon: meta.icon, title: task && task.last_error ? task.last_error : meta.label });
}

function stepStatusBadge(status) {
  const meta = STEP_STATUS[status] || { label: status || "—", tone: "neutral", icon: "circle" };
  return badge(meta.label, meta.tone, { icon: meta.icon, title: status || "" });
}

function noticeIcon(tone) {
  if (tone === "success") return "check-circle";
  if (tone === "warning") return "alert-triangle";
  if (tone === "danger") return "x-circle";
  return "info";
}

function historyPolicyLabel(policy) {
  return HISTORY_POLICY_LABELS[policy] || "不记录";
}

function historyDetailText(history) {
  const value = history && typeof history === "object" ? history : {};
  let text = historyPolicyLabel(value.policy);
  if (value.deadband !== undefined && value.deadband !== null) text += ` · 死区 ${fmtFloat(value.deadband, Math.max(2, String(value.deadband).split(".")[1] ? String(value.deadband).split(".")[1].length : 2))}`;
  if (value.interval_ms !== undefined && value.interval_ms !== null) text += ` · ${fmtInt(value.interval_ms)} ms`;
  if (value.min_interval_ms !== undefined && value.min_interval_ms !== null) text += ` · 最小间隔 ${fmtInt(value.min_interval_ms)} ms`;
  return text;
}

function pointValueText(point) {
  if (!point) return "—";
  if (point.data_type === "bool") return fmtValue(point.value);
  return fmtValueStr(point.value, point.value_str);
}

function lastGoodText(point) {
  if (!point) return "—";
  if (point.data_type === "bool") return fmtValue(point.last_good_value);
  return fmtValueStr(point.last_good_value, point.last_good_str);
}

function rawText(point) {
  if (!point || point.is_virtual) return "—";
  if (point.raw_str !== undefined && point.raw_str !== null && String(point.raw_str) !== "") return String(point.raw_str);
  return fmtValue(point.raw);
}

function rawHexInfo(point) {
  if (!point || point.is_virtual) return { hex: "", words: "", note: "虚拟点由表达式计算，无原始寄存器。" };
  const width = DATA_TYPE_BYTES[point.data_type];
  if (!width) return { hex: "", words: "", note: "该数据类型无固定寄存器宽度。" };
  const text = point.raw_str !== undefined && point.raw_str !== null ? String(point.raw_str).trim() : "";
  if (!/^[-+]?\d+$/.test(text)) return { hex: "", words: "", note: "当前 Raw 值不可用于重建寄存器字节。" };
  try {
    const rawBig = BigInt(text);
    const mask = (1n << BigInt(width * 8)) - 1n;
    const unsigned = rawBig & mask;
    const hex = unsigned.toString(16).toUpperCase().padStart(width * 2, "0");
    const bytes = hex.match(/.{2}/g) || [];
    const words = width >= 2 ? (hex.match(/.{4}/g) || []).map((item) => "0x" + item) : ["0x" + hex];
    return {
      hex: bytes.join(" "),
      words: words.join(" "),
      note: point.data_type === "float32" || point.data_type === "float64"
        ? "Mock 的 Raw 为数值近似，Hex 由 Raw 反推，仅作展示。"
        : "",
    };
  } catch {
    return { hex: "", words: "", note: "64 位 Raw 解析失败。" };
  }
}

function factorText(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fmtValue(value);
  if (Number.isInteger(number)) return fmtInt(number);
  return String(number);
}

function taskIntervalLabel(task) {  if (!task) return "—";
  if (task.mode === "event" && !Number(task.interval_ms)) return "事件触发";
  return `${fmtInt(task.interval_ms)} ms`;
}

function taskEffectiveLabel(task) {
  if (!task) return "—";
  if (task.mode === "event" && !Number(task.effective_interval_ms)) return "事件触发";
  return `${fmtInt(task.effective_interval_ms)} ms`;
}

function addClass(node, ...names) {
  for (const name of names) {
    if (name) node.classList.add(name);
  }
  return node;
}

function fixedIcon(name, size = 14) {
  return el(
    "span",
    {
      class: "el-devices-icon",
      "aria-hidden": "true",
      style: {
        display: "inline-flex",
        flex: "none",
        alignItems: "center",
        justifyContent: "center",
        width: `${size}px`,
        height: `${size}px`,
      },
    },
    icon(name, size),
  );
}

function setTableLayout(wrap, width) {
  if (!wrap || !wrap.table) return wrap;
  wrap.table.style.tableLayout = "fixed";
  wrap.table.style.width = `${width}px`;
  wrap.table.style.minWidth = `${width}px`;
  return wrap;
}

/* 测点表按容器宽度收起次要列，保证「质量」在默认三栏视图可见。 */
const POINT_COLUMN_WIDTHS = Object.freeze({
  name: 136,
  task: 76,
  address: 128,
  value: 100,
  raw: 64,
  quality: 84,
  sampled: 90,
  lastgood: 136,
});

function applyPointTableLayout(wrap) {
  if (!wrap || !wrap.table) return;
  const widths = POINT_COLUMN_WIDTHS;
  const table = wrap.table;
  const width = wrap.clientWidth || 0;
  const hideRaw = width > 0 && width < 900;
  const hideSampled = width > 0 && width < 900;
  const hideAddress = width > 0 && width < 600;
  const hideTask = width > 0 && width < 520;
  const hideLastgood = width > 0 && width < 460;
  table.classList.toggle("el-points-hide-raw", hideRaw);
  table.classList.toggle("el-points-hide-sampled", hideSampled);
  table.classList.toggle("el-points-hide-address", hideAddress);
  table.classList.toggle("el-points-hide-task", hideTask);
  table.classList.toggle("el-points-hide-lastgood", hideLastgood);
  let visible = widths.name + widths.task + widths.address + widths.value
    + widths.raw + widths.quality + widths.sampled + widths.lastgood;
  if (hideRaw) visible -= widths.raw;
  if (hideSampled) visible -= widths.sampled;
  if (hideAddress) visible -= widths.address;
  if (hideTask) visible -= widths.task;
  if (hideLastgood) visible -= widths.lastgood;
  const finalWidth = Math.max(visible, width || visible);
  table.style.tableLayout = "fixed";
  table.style.width = `${finalWidth}px`;
  table.style.minWidth = `${finalWidth}px`;
}

function keepSingleLine(node) {
  node.style.display = "block";
  node.style.whiteSpace = "nowrap";
  node.style.overflow = "hidden";
  node.style.textOverflow = "ellipsis";
  return node;
}

function focusNode(node) {
  if (!node || typeof node.focus !== "function") return;
  try {
    node.focus({ preventScroll: true });
  } catch {
    try {
      node.focus();
    } catch {
      /* 忽略焦点异常 */
    }
  }
}

function toastError(error, fallback, title) {
  const message = error && error.message ? error.message : fallback || "操作失败";
  const options = { tone: "danger" };
  if (title) options.title = title;
  if (error && error.code) {
    options.title = options.title || `${error.code}`;
  }
  toast(message, options);
}

function nextId(prefix, ids) {
  let index = 1;
  while (ids.has(prefix + index)) index += 1;
  return prefix + index;
}

function compareVersions(a, b) {
  const left = String(a || "").split(".").map((item) => Number(item) || 0);
  const right = String(b || "").split(".").map((item) => Number(item) || 0);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function defaultTiming() {
  return {
    inter_tx_gap_ms: 100,
    read_timeout_ms: 500,
    write_timeout_ms: 1000,
    read_retries: 1,
    offline_fail_threshold: 3,
    offline_probe_interval_ms: 5000,
    reconnect_backoff_min_ms: 1000,
    reconnect_backoff_max_ms: 30000,
  };
}

/* -------------------------------------------------------------------------- */
/* 视图挂载                                                                    */
/* -------------------------------------------------------------------------- */

export function mount(root, ctx, route) {
  const query = (route && route.query) || {};
  const state = {
    bp: ctx.getBreakpoint(),
    scenario: null,
    topology: null,
    templates: [],
    templatesLoaded: false,
    channelId: typeof query.channel === "string" && query.channel ? query.channel : null,
    deviceId: typeof query.device === "string" && query.device ? query.device : null,
    device: null,
    pointsAll: [],
    pointKey: typeof query.point === "string" && query.point ? query.point : null,
    point: null,
    tab: TAB_IDS.includes(query.tab) ? query.tab : "points",
    addrMode: query.addr === "plc" ? "plc" : "offset",
    pointQuality: ["all", "abnormal", "good", "paused"].includes(query.quality) ? query.quality : "all",
    pointQuery: typeof query.q === "string" ? query.q : "",
    pointTask: "all",
    frozen: false,
    treeQuery: "",
    treeFilter: "all",
    loading: true,
    loadError: null,
    workspaceMode: "loading",
    mobilePane: query.channel || query.device ? "main" : "tree",
    inspectorOpen: false,
    inspectorOpener: null,
    treeSignature: "",
    audits: [],
    latestExec: null,
    execSource: "history",
    controlId: null,
    controlParams: {},
    queryResults: new Map(),
    queryFeedback: new Map(),
    pointScrollTop: 0,
    treeScrollTop: 0,
  };

  const refs = {
    view: null,
    treeScroll: null,
    treeSearchInput: null,
    treeNewTrigger: null,
    treeNewMenu: null,
    backBtn: null,
    summary: null,
    refreshBtn: null,
    inspectorToggle: null,
    three: null,
    workspaceBody: null,
    inspectorPane: null,
    inspectorTitle: null,
    inspectorSub: null,
    inspectorBadges: null,
    inspectorBody: null,
    inspectorClose: null,
    channelView: null,
    deviceHeader: null,
    tabsNode: null,
    tabPanel: null,
    points: null,
    tasks: null,
    controls: null,
    execPanel: null,
  };

  let destroyed = false;
  let loadSeq = 0;
  let detailSeq = 0;
  let reloadTimer = null;
  let tickPointsBusy = false;
  let tickControlsBusy = false;
  let controlPollTimer = null;
  let controlPollExecId = null;
  let controlPollAttempts = 0;
  let saveBusy = false;
  let pointResizeObserver = null;
  const timers = new Set();
  const inputTimers = new Map();
  const unsubs = [];
  const modalHandles = [];

  function alive() {
    return !destroyed;
  }

  function coreOffline() {
    return coreOfflineOf(state.scenario);
  }

  function storageDegraded() {
    return storageDegradedOf(state.scenario);
  }

  function currentChannel() {
    const topology = state.topology;
    if (!topology || !Array.isArray(topology.channels)) return null;
    return topology.channels.find((item) => item.id === state.channelId) || null;
  }



  function taskForPoint(point) {
    const tasks = state.device && Array.isArray(state.device.tasks) ? state.device.tasks : [];
    return tasks.find((item) => item.id === point.task_id) || null;
  }

  function functionCodeForPoint(point) {
    const task = taskForPoint(point);
    return task ? Number(task.function_code) || 3 : 3;
  }

  function addressTextForPoint(point) {
    if (!point || point.is_virtual || point.address === null || point.address === undefined) return "—";
    const task = taskForPoint(point);
    const registerType = registerTypeForFunctionCode(task ? task.function_code : 3);
    return formatAddress(point.address, state.addrMode, registerType) || "—";
  }

  function pointTypeText(point) {
    if (!point) return "—";
    if (point.is_virtual) return "虚拟点 · 表达式";
    const fc = functionCodeForPoint(point);
    return `FC${pad2(fc)} · ${point.data_type} · ${point.byte_order}`;
  }

  function isTreeAbnormalDevice(device) {
    return device.health !== "online" || Number(device.bad_point_count) > 0;
  }

  function matchText(haystack, needle) {
    return String(haystack === null || haystack === undefined ? "" : haystack).toLowerCase().includes(needle);
  }

  function deviceMatchesQuery(device, q) {
    if (!q) return true;
    return (
      matchText(device.name, q) ||
      matchText(device.id, q) ||
      matchText(device.slave_id, q) ||
      matchText("#" + device.slave_id, q) ||
      matchText(device.template_id, q)
    );
  }

  function channelMatchesQuery(channel, q) {
    if (!q) return true;
    return (
      matchText(channel.name, q) ||
      matchText(channel.id, q) ||
      matchText(modeShortLabel(channel.mode), q) ||
      matchText(modeLabel(channel.mode), q) ||
      matchText(channelLinkSummary(channel), q)
    );
  }

  function pointMatchesFilters(point) {
    const q = state.pointQuery.trim().toLowerCase();
    if (q) {
      const hit =
        matchText(point.name, q) ||
        matchText(point.point_id, q) ||
        matchText(point.key, q);
      if (!hit) return false;
    }
    if (state.pointTask !== "all" && point.task_id !== state.pointTask) return false;
    if (state.pointQuality === "abnormal" && point.quality === "good") return false;
    if (state.pointQuality !== "all" && state.pointQuality !== "abnormal" && point.quality !== state.pointQuality) {
      return false;
    }
    return true;
  }

  function focusInside(node) {
    const active = typeof document !== "undefined" ? document.activeElement : null;
    return Boolean(node && active && node.contains(active));
  }

  function later(fn, ms) {
    const id = setTimeout(() => {
      timers.delete(id);
      try {
        fn();
      } catch (error) {
        console.warn("[devices] 延时任务失败", error);
      }
    }, ms);
    timers.add(id);
    return id;
  }

  function clearTimers() {
    for (const id of timers) clearTimeout(id);
    timers.clear();
    for (const id of inputTimers.values()) clearTimeout(id);
    inputTimers.clear();
    if (reloadTimer) {
      clearTimeout(reloadTimer);
      reloadTimer = null;
    }
  }

  function debounceInput(key, fn, delay = 450) {
    const existing = inputTimers.get(key);
    if (existing) clearTimeout(existing);
    const id = setTimeout(() => {
      inputTimers.delete(key);
      if (!alive()) return;
      try {
        fn();
      } catch (error) {
        console.warn("[devices] 输入提交失败", error);
      }
    }, delay);
    inputTimers.set(key, id);
  }

  function cancelInputTimer(key) {
    const existing = inputTimers.get(key);
    if (existing) {
      clearTimeout(existing);
      inputTimers.delete(key);
    }
  }

  /* ------------------------------- 静态壳层 ------------------------------- */

  function buildNotice(tone, message, options = {}) {
    const tones = { danger: "danger", warning: "warning", success: "success", info: "info" };
    const resolved = tones[tone] || "info";
    const color = resolved === "warning" ? "var(--godesk-warning)"
      : resolved === "danger" ? "var(--godesk-danger)"
        : resolved === "success" ? "var(--godesk-success)"
          : "var(--godesk-info)";
    return el(
      "div",
      {
        class: `el-devices-notice el-devices-notice--${resolved}`,
        role: "note",
        testId: options.testId,
        style: {
          display: "flex",
          alignItems: "flex-start",
          gap: "6px",
          padding: "6px 8px",
          borderRadius: "var(--el-radius-control)",
          border: "1px solid var(--el-border-soft)",
          background: `var(--el-tint-${resolved})`,
          color,
          fontSize: "var(--el-text-caption)",
          lineHeight: "var(--el-text-caption-lh)",
        },
      },
      fixedIcon(noticeIcon(resolved), 14),
      el("span", {
        class: "el-devices-notice-text",
        style: { flex: "1 1 auto", minWidth: "0", overflowWrap: "anywhere" },
      }, message),
    );
  }

  function syncTreeFilterToggle(node) {
    if (!node) return;
    const active = state.treeFilter === "abnormal";
    node.classList.toggle("el-btn--pressed", active);
    node.setAttribute("aria-pressed", active ? "true" : "false");
    node.setAttribute("aria-label", active ? "筛选：仅显示异常（已启用）" : "筛选：显示全部（未启用）");
    node.title = active
      ? "筛选：仅显示异常通道 / 设备（点击恢复全部）"
      : "筛选：显示全部通道 / 设备（点击仅显示异常）";
  }

  function buildShell() {
    const title = el("h1", { class: "el-view-title", testId: "view-title" }, "设备管理");
    const summary = el("div", {
      class: "el-view-subtitle el-devices-summary",
      testId: "devices-summary",
    }, "加载设备拓扑…");
    const heading = el("div", { class: "el-view-heading" }, title, summary);

    const inspectorToggle = iconButton("panel-right", "切换属性检查器", () => {
      if (state.bp === "xl") return;
      if (state.inspectorOpen) closeInspector(true);
      else openInspector({ opener: inspectorToggle, focus: true });
    }, {
      size: "sm",
      testId: "inspector-toggle",
      pressed: false,
      title: "切换属性检查器",
    });
    const refreshBtn = button("刷新", {
      icon: "refresh",
      size: "sm",
      variant: "ghost",
      testId: "devices-refresh",
      onClick: () => { void handleRefresh(); },
    });

    const toolbarNode = el(
      "div",
      { class: "el-view-toolbar" },
      heading,
      spacer(),
      inspectorToggle,
      refreshBtn,
    );

    const search = searchInput({
      value: state.treeQuery,
      placeholder: "搜索通道/设备/从站",
      testId: "tree-filter",
      onInput: (value) => {
        state.treeQuery = value;
        renderTree();
      },
    });
    refs.treeSearchInput = search.input;
    // 筛选由「全部 / 异常」分段控件收为图标开关，保证搜索框与「新建」同处一行。
    const filterToggle = button("", {
      variant: "ghost",
      icon: "filter",
      iconOnly: true,
      size: "sm",
      testId: "tree-filter-mode",
      ariaLabel: "筛选：显示全部通道与设备",
      title: "筛选：显示全部通道与设备",
      onClick: () => {
        state.treeFilter = state.treeFilter === "abnormal" ? "all" : "abnormal";
        syncTreeFilterToggle(filterToggle);
        renderTree();
      },
    });
    syncTreeFilterToggle(filterToggle);
    const newMenu = menuButton({
      label: "新建通道或设备实例",
      icon: "plus",
      variant: "secondary",
      size: "sm",
      testId: "tree-new",
      disabled: coreOffline(),
      items: [
        {
          label: "新建通道",
          icon: "network",
          testId: "tree-new-channel",
          onSelect: () => { openNewChannelModal(); },
        },
        {
          label: "新建设备实例",
          icon: "cpu",
          testId: "tree-new-device",
          onSelect: () => { void openNewDeviceModal(); },
        },
      ],
    });
    const newMenuTrigger = newMenu.querySelector("button");
    const searchRow = el(
      "div",
      { class: "el-tree-search el-tree-search--compact" },
      search,
      filterToggle,
      newMenu,
    );

    const treeScroll = el("div", {
      class: "el-device-tree",
      "aria-label": "通信通道与设备树",
    });
    treeScroll.addEventListener("scroll", () => {
      state.treeScrollTop = treeScroll.scrollTop;
    }, { passive: true });
    const treePane = el(
      "div",
      { class: "el-pane-tree", testId: "device-tree" },
      searchRow,
      treeScroll,
    );

    const backBtn = button("返回树", {
      icon: "arrow-left",
      variant: "ghost",
      size: "sm",
      testId: "back-to-tree",
      onClick: () => { backToTree(); },
    });
    addClass(backBtn, "el-device-back");

    const workspaceBody = el("div", { class: "el-tabpanel el-devices-workspace" });
    const mainPane = el(
      "div",
      { class: "el-pane-main", testId: "device-workspace" },
      backBtn,
      workspaceBody,
    );

    const inspectorTitle = el("h2", { class: "el-inspector-title" }, "属性检查器");
    const inspectorSub = el("div", { class: "el-inspector-sub" });
    const inspectorBadges = el("div", { class: "el-devices-inspector-badges el-hstack el-wrap el-gap-4" });
    const inspectorClose = iconButton("close", "关闭属性检查器", () => { closeInspector(true); }, {
      size: "sm",
      testId: "inspector-close",
      title: "关闭属性检查器",
      className: "el-devices-inspector-close",
    });
    const inspectorHeading = el(
      "div",
      { class: "el-devices-inspector-heading" },
      inspectorTitle,
      inspectorSub,
      inspectorBadges,
    );
    inspectorHeading.style.display = "flex";
    inspectorHeading.style.flex = "1 1 auto";
    inspectorHeading.style.flexDirection = "column";
    inspectorHeading.style.gap = "2px";
    inspectorHeading.style.minWidth = "0";
    inspectorSub.style.overflowWrap = "anywhere";
    inspectorSub.style.wordBreak = "break-word";
    const inspectorHead = el(
      "div",
      { class: "el-inspector-head" },
      inspectorHeading,
      el("div", { class: "el-inspector-actions" }, inspectorClose),
    );
    const inspectorBody = el("div", { class: "el-inspector-body", tabindex: "-1" });
    const inspectorPane = el(
      "div",
      { class: "el-pane-inspector", testId: "point-inspector", "aria-label": "属性检查器" },
      inspectorHead,
      inspectorBody,
    );
    // 基础样式在 xl 常驻态未声明 flex-direction；视图内兜底为纵向排列。
    inspectorPane.style.flexDirection = "column";
    inspectorPane.style.minHeight = "0";

    const three = el("div", { class: "el-three" }, treePane, mainPane, inspectorPane);
    const content = el("div", { class: "el-content el-content--fill" }, three);
    const view = el(
      "div",
      { class: "el-view", data: { view: VIEW_NAME } },
      toolbarNode,
      content,
    );

    refs.view = view;
    refs.summary = summary;
    refs.refreshBtn = refreshBtn;
    refs.backBtn = backBtn;
    refs.treeNewTrigger = newMenuTrigger;
    refs.treeNewMenu = newMenu;
    refs.inspectorToggle = inspectorToggle;
    refs.three = three;
    refs.treeScroll = treeScroll;
    refs.workspaceBody = workspaceBody;
    refs.inspectorPane = inspectorPane;
    refs.inspectorTitle = inspectorTitle;
    refs.inspectorSub = inspectorSub;
    refs.inspectorBadges = inspectorBadges;
    refs.inspectorBody = inspectorBody;
    refs.inspectorClose = inspectorClose;

    root.append(view);
    applyLayout();
  }

  /* ------------------------------- 布局切换 ------------------------------- */

  function applyLayout() {
    if (!refs.three) return;
    if (refs.treeNewTrigger) {
      refs.treeNewTrigger.disabled = coreOffline();
      refs.treeNewTrigger.title = coreOffline() ? "核心离线，写操作已暂停" : "新建通道或设备实例";
    }
    const bp = state.bp;
    const inspectorVisible = state.inspectorOpen && bp !== "xl";
    refs.three.classList.toggle("is-inspector-open", inspectorVisible);
    if (bp === "sm") {
      refs.three.dataset.pane = state.inspectorOpen ? "inspector" : state.mobilePane;
    } else {
      delete refs.three.dataset.pane;
    }
    if (refs.inspectorToggle) {
      refs.inspectorToggle.hidden = bp === "xl";
      refs.inspectorToggle.setAttribute("aria-pressed", state.inspectorOpen ? "true" : "false");
      refs.inspectorToggle.setAttribute("aria-expanded", state.inspectorOpen ? "true" : "false");
    }
    if (refs.inspectorClose) refs.inspectorClose.hidden = bp === "xl";
  }

  function openInspector(options = {}) {
    if (state.bp === "xl") {
      applyLayout();
      return;
    }
    if (!state.inspectorOpen) {
      state.inspectorOpener = options.opener || (typeof document !== "undefined" ? document.activeElement : null);
    }
    state.inspectorOpen = true;
    applyLayout();
    if (options.focus !== false) focusNode(refs.inspectorClose || refs.inspectorBody);
  }

  function closeInspector(restoreFocus) {
    if (!state.inspectorOpen) return;
    state.inspectorOpen = false;
    applyLayout();
    if (restoreFocus === false) return;
    const opener = state.inspectorOpener;
    state.inspectorOpener = null;
    if (opener && opener.isConnected) {
      focusNode(opener);
    } else if (refs.inspectorToggle && !refs.inspectorToggle.hidden) {
      focusNode(refs.inspectorToggle);
    } else if (refs.treeSearchInput) {
      focusNode(refs.treeSearchInput);
    }
  }

  function backToTree() {
    state.mobilePane = "tree";
    state.inspectorOpen = false;
    applyLayout();
    const target =
      (state.deviceId && refs.treeScroll && refs.treeScroll.querySelector(`[data-testid="tree-device-${state.deviceId}"]`)) ||
      (state.channelId && refs.treeScroll && refs.treeScroll.querySelector(`[data-testid="tree-channel-${state.channelId}"]`)) ||
      refs.treeSearchInput;
    focusNode(target);
  }

  /* ------------------------------- 选中与路由 ------------------------------- */

  function syncQuery(patch) {
    try {
      ctx.setQuery(patch);
    } catch (error) {
      console.warn("[devices] 路由更新失败", error);
    }
  }

  function clearPointSelection() {
    state.pointKey = null;
    state.point = null;
  }

  function normalizeSelection(topology) {
    const channels = (topology && topology.channels) || [];
    const devices = (topology && topology.devices) || [];
    let device = state.deviceId ? devices.find((item) => item.id === state.deviceId) : null;
    if (!device) {
      state.deviceId = null;
      clearPointSelection();
    }
    let channel = null;
    if (device) channel = channels.find((item) => item.id === device.channel_id) || null;
    if (!channel && state.channelId) channel = channels.find((item) => item.id === state.channelId) || null;
    if (!channel && channels.length > 0) channel = channels[0];
    if (!device && state.deviceId) {
      state.deviceId = null;
      clearPointSelection();
    }
    state.channelId = channel ? channel.id : null;
    if (!state.deviceId && state.pointKey) clearPointSelection();
    if (!TAB_IDS.includes(state.tab)) state.tab = "points";
  }

  async function selectChannel(channelId) {
    if (destroyed) return;
    const channel = (state.topology && state.topology.channels || []).find((item) => item.id === channelId);
    if (!channel) return;
    stopControlPolling();
    state.channelId = channel.id;
    state.deviceId = null;
    state.device = null;
    state.pointsAll = [];
    state.audits = [];
    state.latestExec = null;
    state.execSource = "history";
    state.controlId = null;
    state.controlParams = {};
    clearPointSelection();
    state.mobilePane = "main";
    state.inspectorOpen = false;
    state.loadError = null;
    syncQuery({ channel: channel.id, device: null, point: null, tab: null });
    renderTree(true);
    renderWorkspace();
    renderInspector();
    applyLayout();
    if (state.bp === "sm" && refs.backBtn) focusNode(refs.backBtn);
  }

  async function selectDevice(deviceId) {
    if (destroyed) return;
    const summary = (state.topology && state.topology.devices || []).find((item) => item.id === deviceId);
    if (!summary) return;
    stopControlPolling();
    state.deviceId = summary.id;
    state.channelId = summary.channel_id;
    state.device = null;
    state.pointsAll = [];
    state.audits = [];
    state.latestExec = null;
    state.execSource = "history";
    state.controlId = null;
    state.controlParams = {};
    clearPointSelection();
    state.tab = "points";
    state.pointTask = "all";
    state.pointQuery = "";
    state.pointQuality = "all";
    state.pointScrollTop = 0;
    state.mobilePane = "main";
    state.inspectorOpen = false;
    state.loadError = null;
    syncQuery({ channel: summary.channel_id, device: summary.id, tab: "points", point: null });
    renderTree(true);
    renderWorkspace();
    renderInspector();
    applyLayout();
    if (state.bp === "sm" && refs.backBtn) focusNode(refs.backBtn);
    await loadDeviceDetail(summary.id, { full: true });
  }

  function selectPoint(pointKey, pointHint) {
    if (destroyed) return;
    const point = (state.pointsAll || []).find((item) => item.key === pointKey) || pointHint;
    if (!point) return;
    state.pointKey = point.key;
    state.point = point;
    updatePointRowSelection();
    renderInspector();
    if (state.bp !== "xl") {
      const row = refs.points && refs.points.rows.has(point.key) ? refs.points.rows.get(point.key).row : null;
      openInspector({ opener: row || document.activeElement, focus: true });
    }
    syncQuery({ point: point.key });
  }

  function updatePointRowSelection() {
    if (!refs.points || !refs.points.rows) return;
    for (const [key, entry] of refs.points.rows) {
      if (!entry.row) continue;
      const selected = key === state.pointKey;
      entry.row.classList.toggle("el-table-row--selected", selected);
      entry.row.setAttribute("aria-selected", selected ? "true" : "false");
      if (selected) entry.row.setAttribute("data-selected", "true");
      else entry.row.removeAttribute("data-selected");
    }
  }

  /* ------------------------------- 加载数据 ------------------------------- */

  async function fetchDeviceExtras(deviceId) {
    const [detailResult, auditsResult] = await Promise.allSettled([
      dataClient.devices.getDeviceDetail(deviceId),
      dataClient.data.listControlAudits({ device_id: deviceId, limit: 20 }),
    ]);
    if (detailResult.status !== "fulfilled") throw detailResult.reason;
    if (auditsResult.status === "rejected") {
      console.warn("[devices] 控制审计加载失败", auditsResult.reason);
    }
    const detail = detailResult.value;
    const audits = auditsResult.status === "fulfilled" && Array.isArray(auditsResult.value) ? auditsResult.value : [];
    const missingSuccess = (detail?.controls || []).filter((control) =>
      control.show_as_query && !audits.some((record) => record.control_template_id === control.id &&
        record.status === "succeeded" && queryReadSteps(record).length));
    const olderSuccesses = await Promise.allSettled(missingSuccess.map((control) =>
      dataClient.data.listControlAudits({ device_id: deviceId, control_template_id: control.id, status: "succeeded", limit: 1 })));
    for (const result of olderSuccesses) {
      if (result.status !== "fulfilled") continue;
      const record = result.value[0];
      if (record && queryReadSteps(record).length && !audits.some((item) => item.exec_id === record.exec_id)) {
        audits.push(record);
      }
    }
    audits.sort((left, right) => (right.created_at || 0) - (left.created_at || 0));
    return { detail, audits };
  }

  function applyDeviceDetail(detail, audits) {
    if (!detail || !state.deviceId || detail.id !== state.deviceId) return;
    const previousDeviceId = state.device ? state.device.id : null;
    state.device = detail;
    state.pointsAll = Array.isArray(detail.points) ? detail.points.slice() : [];
    state.audits = Array.isArray(audits) ? audits : [];
    if (state.pointKey) {
      const found = state.pointsAll.find((item) => item.key === state.pointKey) || null;
      if (found) state.point = found;
      else clearPointSelection();
    } else {
      state.point = null;
    }
    if (!(state.execSource === "live" && state.latestExec && state.latestExec.device_id === detail.id)) {
      state.latestExec = state.audits.length > 0 ? state.audits[0] : null;
      state.execSource = "history";
    }
    if (!state.controlId || !(detail.controls || []).some((item) => item.id === state.controlId)) {
      state.controlId = detail.controls && detail.controls.length > 0 ? detail.controls[0].id : null;
    }
    if (previousDeviceId !== detail.id) state.controlParams = {};
    const running = state.latestExec;
    if (!controlPollExecId && running?.exec_id && !terminalStatus(running.status) &&
        currentDeviceControl(running.control_template_id)?.show_as_query &&
        !state.queryFeedback.has(queryKey(detail.id, running.control_template_id))) {
      startControlPolling(running.exec_id);
    }
  }

  async function loadDeviceDetail(deviceId, options = {}) {
    const token = ++detailSeq;
    try {
      const { detail, audits } = await fetchDeviceExtras(deviceId);
      if (destroyed || token !== detailSeq || state.deviceId !== deviceId) return;
      applyDeviceDetail(detail, audits);
      state.loadError = null;
      renderTree();
      if (options.full !== false) renderWorkspace();
      else updateLiveWorkspace();
      renderInspectorSafe();
      applyLayout();
      if (state.pointKey && state.bp !== "xl" && !state.inspectorOpen) {
        // 深链 point 参数在移动端直接展示检查器。
        openInspector({ focus: false, opener: refs.inspectorToggle });
        renderInspector();
      }
    } catch (error) {
      if (destroyed || token !== detailSeq) return;
      console.warn("[devices] 设备详情加载失败", error);
      if (error && error.code === "NOT_FOUND") {
        state.deviceId = null;
        clearPointSelection();
        normalizeSelection(state.topology || { channels: [], devices: [] });
        renderTree(true);
        renderWorkspace();
        renderInspector();
        return;
      }
      state.loadError = error;
      renderWorkspace();
      renderInspector();
      toastError(error, "设备详情加载失败", "设备详情");
    }
  }

  function applySnapshot(topology, detail, audits) {
    state.topology = topology;
    state.scenario = topology ? topology.scenario : state.scenario;
    state.channelId = state.channelId || null;
    if (detail && state.deviceId) applyDeviceDetail(detail, audits);
    else if (!state.deviceId) {
      state.device = null;
      state.pointsAll = [];
      state.audits = [];
      state.latestExec = null;
      state.execSource = "history";
    }
  }

  async function loadAll(options = {}) {
    if (destroyed) return;
    const seq = ++loadSeq;
    const initial = options.initial === true;
    const forceTemplates = options.forceTemplates === true || !state.templatesLoaded;
    if (initial) {
      state.loading = true;
      state.loadError = null;
      renderSummary();
      renderTree(true);
      renderWorkspace();
      renderInspector();
    }
    let topology = null;
    try {
      const [topologyResult, templatesResult] = await Promise.allSettled([
        dataClient.devices.getTopologySnapshot(),
        forceTemplates ? dataClient.templates.listTemplates() : Promise.resolve(state.templates),
      ]);
      if (destroyed || seq !== loadSeq) return;
      if (topologyResult.status !== "fulfilled") throw topologyResult.reason;
      topology = topologyResult.value;
      if (templatesResult.status === "fulfilled") {
        state.templates = Array.isArray(templatesResult.value) ? templatesResult.value : [];
        state.templatesLoaded = true;
      } else {
        console.warn("[devices] 模板摘要加载失败", templatesResult.reason);
        if (!state.templatesLoaded) state.templates = [];
      }
      state.topology = topology;
      state.scenario = topology.scenario;
      normalizeSelection(topology);
      let detail = null;
      let audits = [];
      if (state.deviceId) {
        try {
          const extras = await fetchDeviceExtras(state.deviceId);
          if (destroyed || seq !== loadSeq) return;
          detail = extras.detail;
          audits = extras.audits;
        } catch (error) {
          if (destroyed || seq !== loadSeq) return;
          if (error && error.code === "NOT_FOUND") {
            state.deviceId = null;
            clearPointSelection();
            normalizeSelection(topology);
          } else if (initial || !state.device) {
            throw error;
          } else {
            console.warn("[devices] 设备详情刷新失败", error);
          }
        }
      }
      if (destroyed || seq !== loadSeq) return;
      state.loading = false;
      state.loadError = null;
      if (detail && detail.id !== state.deviceId) {
        detail = null;
        audits = [];
      }
      applySnapshot(topology, detail, audits);
      if (options.full !== false || initial) {
        renderSummary();
        renderTree(true);
        renderWorkspace();
        renderInspector();
      } else {
        renderSummary();
        renderTree();
        updateLiveWorkspace();
        renderInspectorSafe();
      }
      applyLayout();
      if (initial && state.pointKey && state.bp !== "xl") {
        openInspector({ focus: false, opener: refs.inspectorToggle });
        renderInspector();
      }
    } catch (error) {
      if (destroyed || seq !== loadSeq) return;
      console.warn("[devices] 拓扑加载失败", error);
      if (initial || !state.topology) {
        state.loading = false;
        state.loadError = error;
        renderSummary();
        renderTree(true);
        renderWorkspace();
        renderInspector();
      } else {
        toastError(error, "设备数据刷新失败", "设备管理");
      }
    }
  }

  /* ------------------------------- 工具栏摘要 ------------------------------- */

  function renderSummary() {
    if (!refs.summary) return;
    if (!state.topology) {
      refs.summary.replaceChildren(el("span", null, state.loadError ? "拓扑加载失败" : "加载设备拓扑…"));
      return;
    }
    const counts = state.topology.counts || {};
    const channels = Array.isArray(state.topology.channels) ? state.topology.channels.length : 0;
    const devices = Array.isArray(state.topology.devices) ? state.topology.devices.length : 0;
    const online = Number(counts.online_devices) || 0;
    const offline = Number(counts.offline_devices) || 0;
    const degraded = Number(counts.degraded_devices) || 0;
    const parts = [
      el("span", null, `${channels} 通道 · ${devices} 设备 · 在线 ${online}`),
    ];
    if (offline > 0) {
      parts.push(el("span", { class: "el-devices-summary-danger", style: { color: "var(--godesk-danger)" } }, ` · ${offline} 离线`));
    }
    if (degraded > 0) {
      parts.push(el("span", { class: "el-devices-summary-warning", style: { color: "var(--godesk-warning)" } }, ` · ${degraded} 降级`));
    }
    if (state.scenario === "core_offline") {
      parts.push(el("span", { style: { color: "var(--godesk-danger)" } }, " · 核心离线，实时刷新暂停"));
    } else if (state.scenario === "storage_degraded") {
      parts.push(el("span", { style: { color: "var(--godesk-warning)" } }, " · 存储降级"));
    } else if (state.scenario === "empty") {
      parts.push(el("span", { class: "el-muted" }, " · 空配置"));
    }
    refs.summary.replaceChildren(...parts);
  }

  /* ------------------------------- 左树渲染 ------------------------------- */

  function treeSignature() {
    const topology = state.topology;
    const channels = topology && Array.isArray(topology.channels) ? topology.channels : [];
    const parts = [
      state.scenario || "",
      state.channelId || "",
      state.deviceId || "",
      state.treeQuery,
      state.treeFilter,
      state.mobilePane,
      channels.map((channel) => [
        channel.id,
        channel.enabled ? 1 : 0,
        channel.status,
        channel.online_count,
        (channel.devices || []).map((device) => [device.id, device.health, device.bad_point_count, device.fail_count]).join("|"),
      ].join("/")).join(";"),
    ];
    return parts.join("::");
  }

  function buildTreeEmpty(queryActive) {
    if (queryActive) {
      return emptyState({
        icon: "filter",
        title: "没有匹配的通道或设备",
        description: "尝试清除搜索条件或切换为「全部」。",
        testId: "device-tree-empty",
        className: "el-devices-tree-empty",
        actions: [
          {
            label: "清除筛选",
            variant: "secondary",
            size: "sm",
            onClick: () => {
              state.treeQuery = "";
              state.treeFilter = "all";
              if (refs.treeSearchInput) refs.treeSearchInput.value = "";
              renderTree(true);
            },
          },
        ],
      });
    }
    return emptyState({
      icon: "network",
      title: "尚未配置通信通道",
      description: "创建第一条 Modbus 通信通道后即可添加设备实例。",
      testId: "device-tree-empty",
      className: "el-devices-tree-empty",
      actions: [
        {
          label: "新建通道",
          icon: "plus",
          variant: "primary",
          size: "sm",
          disabled: coreOffline(),
          testId: "tree-empty-new-channel",
          onClick: () => { openNewChannelModal(); },
        },
      ],
    });
  }

  function renderTree(force = false) {
    if (!refs.treeScroll) return;
    const signature = treeSignature();
    if (!force && signature === state.treeSignature) return;
    state.treeSignature = signature;
    const scrollTop = refs.treeScroll.scrollTop || state.treeScrollTop || 0;
    const activeElement = typeof document !== "undefined" ? document.activeElement : null;
    const activeTestId = activeElement && refs.treeScroll.contains(activeElement)
      ? activeElement.getAttribute("data-testid")
      : null;
    refs.treeScroll.replaceChildren();

    if (!state.topology) {
      if (state.loadError) {
        refs.treeScroll.append(el("div", { class: "el-tree-empty" }, "通道树加载失败，请点击顶部「刷新」重试。"));
      } else {
        refs.treeScroll.append(loadingState("加载通道树…"));
      }
      return;
    }

    const channels = Array.isArray(state.topology.channels) ? state.topology.channels : [];
    if (channels.length === 0) {
      refs.treeScroll.append(buildTreeEmpty(false));
      return;
    }

    const q = state.treeQuery.trim().toLowerCase();
    const abnormalOnly = state.treeFilter === "abnormal";
    let renderedGroups = 0;

    for (const channel of channels) {
      const channelHit = channelMatchesQuery(channel, q);
      const devices = Array.isArray(channel.devices) ? channel.devices : [];
      const visibleDevices = devices.filter((device) => {
        if (abnormalOnly && !isTreeAbnormalDevice(device)) return false;
        if (!q) return true;
        return channelHit || deviceMatchesQuery(device, q);
      });
      const channelSelfAbnormal = abnormalOnly && (channel.status === "backoff" || channel.status === "disabled" || channel.enabled === false);
      if (q && !channelHit && visibleDevices.length === 0) continue;
      if (abnormalOnly && visibleDevices.length === 0 && !channelSelfAbnormal) continue;

      const group = el("div", { class: "el-tree-group" });
      const activeChannel = state.channelId === channel.id && !state.deviceId;
      const meta = channelStatusMeta(channel.status);
      const channelTop = el(
        "span",
        { class: "el-devices-channel-row", style: { display: "flex", alignItems: "center", gap: "6px", width: "100%", minWidth: "0" } },
        badge(modeShortLabel(channel.mode), "neutral", { mono: true, className: "el-devices-mode" }),
        el("span", { class: "el-dot", "data-tone": meta.tone, title: meta.label, "aria-hidden": "true" }),
        el("span", { class: "el-sr-only" }, `状态：${meta.label}`),
        el("span", { class: "el-tree-channel-name" }, channel.name),
        el("span", { class: "el-tree-count", title: `在线 ${channel.online_count}/${channel.device_count}` }, `${channel.online_count}/${channel.device_count}`),
      );
      const channelMetaLine = el(
        "span",
        {
          class: "el-tree-meta el-devices-channel-meta",
          style: { display: "block", paddingInlineStart: "6px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
          title: `${meta.label} · ${channelLinkSummary(channel)}`,
        },
        `${meta.label} · ${channelLinkSummary(channel)}`,
      );
      const channelBtn = el(
        "button",
        {
          class: activeChannel ? "el-tree-channel is-active" : "el-tree-channel",
          type: "button",
          testId: `tree-channel-${channel.id}`,
          ariaSelected: activeChannel ? "true" : "false",
          ariaCurrent: activeChannel ? "true" : undefined,
          title: `${channel.name} · ${modeLabel(channel.mode)} · ${meta.label}${channel.status_detail ? ` · ${channel.status_detail}` : ""}`,
          style: { flexDirection: "column", alignItems: "stretch", gap: "1px", paddingBlock: "4px" },
          onClick: () => { void selectChannel(channel.id); },
        },
        channelTop,
        channelMetaLine,
      );
      group.append(channelBtn);

      for (const device of visibleDevices) {
        const activeDevice = state.deviceId === device.id;
        const health = healthMeta(device.health);
        const badCount = Number(device.bad_point_count) || 0;
        const deviceBtn = el(
          "button",
          {
            class: activeDevice ? "el-tree-device is-active" : "el-tree-device",
            type: "button",
            testId: `tree-device-${device.id}`,
            ariaSelected: activeDevice ? "true" : "false",
            ariaCurrent: activeDevice ? "true" : undefined,
            title: `${device.name} · ${device.id} · Slave ${device.slave_id} · ${healthLabel(device.health)}`,
            "aria-label": `${device.name}，设备 ${device.id}，从站地址 ${device.slave_id}，健康状态 ${healthLabel(device.health)}${badCount > 0 ? `，${badCount} 个异常测点` : ""}`,
            onClick: () => { void selectDevice(device.id); },
          },
          el("span", {
            class: "el-devices-tree-health",
            title: `健康：${healthLabel(device.health)}`,
            style: { color: health.color, display: "inline-flex", flex: "none", width: "14px", height: "14px" },
          }, icon(health.icon, 14)),
          el("span", { class: "el-tree-slave" }, `#${device.slave_id}`),
          el("span", { class: "el-tree-device-name" }, device.name),
          el("span", { class: "el-sr-only" }, `健康：${healthLabel(device.health)}`),
          badCount > 0
            ? el("span", { class: "el-tree-fault-dot", title: `${badCount} 个异常测点`, "aria-hidden": "true" })
            : null,
          badCount > 0 ? el("span", { class: "el-sr-only" }, `${badCount} 个异常测点`) : null,
        );
        group.append(deviceBtn);
      }

      refs.treeScroll.append(group);
      renderedGroups += 1;
    }

    if (renderedGroups === 0) {
      refs.treeScroll.append(buildTreeEmpty(true));
    }
    refs.treeScroll.scrollTop = scrollTop;
    if (activeTestId) {
      const restored = refs.treeScroll.querySelector(`[data-testid="${activeTestId}"]`);
      if (restored) focusNode(restored);
    }
  }

  /* ------------------------------- 中区工作区 ------------------------------- */

  function workspaceEmpty() {
    if (!state.topology || (state.topology.channels || []).length === 0) {
      return emptyState({
        icon: "network",
        title: "还没有通信通道",
        description: "先创建通信通道，再为总线添加电表、变频器等设备实例。",
        testId: "workspace-empty",
        className: "el-devices-workspace-empty",
        actions: [
          {
            label: "新建通信通道",
            icon: "plus",
            variant: "primary",
            disabled: coreOffline(),
            testId: "workspace-empty-new-channel",
            onClick: () => { openNewChannelModal(); },
          },
        ],
      });
    }
    return emptyState({
      icon: "panel-right",
      title: "选择左侧通道或设备",
      description: "通道视图展示下属设备；设备视图提供测点、任务与控制执行。",
      testId: "workspace-empty",
      className: "el-devices-workspace-empty",
    });
  }

  function renderWorkspace() {
    const host = refs.workspaceBody;
    if (!host) return;
    host.replaceChildren();
    refs.points = null;
    refs.tasks = null;
    refs.controls = null;
    refs.execPanel = null;
    refs.channelView = null;
    refs.deviceHeader = null;
    refs.tabsNode = null;
    refs.tabPanel = null;

    if (state.loadError) {
      state.workspaceMode = "error";
      host.append(errorState(state.loadError, () => { void handleRefresh(); }));
      return;
    }
    if (state.loading && !state.topology) {
      state.workspaceMode = "loading";
      host.append(loadingState("加载设备拓扑…"));
      return;
    }
    if (!state.channelId && !state.deviceId) {
      state.workspaceMode = "empty";
      host.append(workspaceEmpty());
      return;
    }
    if (state.deviceId) {
      if (!state.device) {
        state.workspaceMode = "loading-device";
        host.append(loadingState("加载设备详情…"));
        return;
      }
      renderDeviceWorkspace(state.device, host);
      return;
    }
    const channel = currentChannel();
    if (!channel) {
      state.workspaceMode = "empty";
      host.append(workspaceEmpty());
      return;
    }
    renderChannelWorkspace(channel, host);
  }

  function metricItem(label, valueNode, title) {
    return el(
      "span",
      { class: "el-devices-metric", title },
      el("span", { class: "el-devices-metric-label" }, label),
      el("span", { class: "el-devices-metric-value el-mono el-num" }, valueNode),
    );
  }

  function templateTaskCount(device) {
    if (!device || !state.templatesLoaded) return null;
    const key = `${device.template_id}@${device.template_version}`;
    const summary = state.templates.find((item) => item.key === key || (item.id === device.template_id && item.version === device.template_version));
    return summary ? Number(summary.task_count) || 0 : null;
  }

  function renderChannelWorkspace(channel, host) {
    state.workspaceMode = "channel";
    const title = el("h2", { class: "el-panel-title el-devices-channel-title" }, channel.name);
    const sub = el("div", { class: "el-panel-subtitle el-devices-channel-sub" });
    const statusWrap = el("span", { class: "el-devices-channel-status" });
    const enabledBadgeWrap = el("span", { class: "el-devices-channel-enabled" });
    enabledBadgeWrap.append(channelEnableBadge(channel.enabled));
    const enabledToggle = toggle(Boolean(channel.enabled), (next) => {
      void setChannelEnabled(channel, next, enabledToggle);
    }, {
      label: "通道启用",
      testId: "channel-enable",
      disabled: coreOffline(),
      title: coreOffline() ? "核心离线，写操作已暂停" : "启停将写入草稿，发布后生效",
    });
    const addBtn = button("添加设备", {
      icon: "plus",
      size: "sm",
      testId: "channel-add-device",
      disabled: coreOffline(),
      title: coreOffline() ? "核心离线，写操作已暂停" : "新建设备实例并写入草稿",
      onClick: () => { void openNewDeviceModal(); },
    });
    const diagBtn = button("前往报文诊断", {
      icon: "activity",
      size: "sm",
      variant: "ghost",
      testId: "channel-diagnostics",
      onClick: () => {
        ctx.navigate(`#/diagnostics?channel=${encodeURIComponent(channel.id)}`);
      },
    });
    const head = el(
      "div",
      { class: "el-panel-head el-devices-channel-head" },
      el(
        "div",
        { class: "el-devices-channel-heading" },
        el("div", { class: "el-hstack el-wrap el-gap-8" }, title, statusWrap, enabledBadgeWrap),
        sub,
      ),
      el("div", { class: "el-panel-actions" }, enabledToggle, addBtn, diagBtn),
    );
    const notices = el("div", { class: "el-devices-notices el-vstack el-gap-4" });
    notices.style.flex = "none";
    if (coreOffline()) {
      notices.append(buildNotice("danger", "核心服务离线：当前为最后已知拓扑，实时刷新已暂停，所有配置写操作被禁用。", { testId: "channel-core-offline-notice" }));
    } else if (storageDegraded()) {
      notices.append(buildNotice("warning", "存储降级：历史写入暂停；控制下发与写报文将返回 503 STORAGE_UNAVAILABLE。", { testId: "channel-storage-notice" }));
    }
    if (channel.last_error) {
      notices.append(buildNotice("warning", `通道最近错误：${channel.last_error}`));
    }

    const taskCountLabel = (device) => {
      const count = templateTaskCount(device);
      return count === null ? "—" : String(count);
    };
    const rows = Array.isArray(channel.devices) ? channel.devices : [];
    const deviceTable = table({
      columns: [
        {
          key: "health",
          label: "状态",
          width: 88,
          priority: 1,
          render: (device) => healthBadge(device.health),
        },
        {
          key: "slave_id",
          label: "Slave",
          width: 56,
          priority: 1,
          align: "right",
          mono: true,
          render: (device) => `#${device.slave_id}`,
        },
        {
          key: "name",
          label: "设备名称 / ID",
          width: 170,
          priority: 1,
          render: (device) => keepSingleLine(el(
            "div",
            { class: "el-devices-row-name" },
            el("span", { class: "el-devices-row-title" }, device.name),
            el("span", { class: "el-devices-row-meta el-mono" }, ` ${device.id}`),
            device.enabled === false ? badge("已停用", "disabled", { icon: "power" }) : null,
          )),
          title: (device) => device.last_error || device.name,
        },
        {
          key: "template",
          label: "模板@版本",
          width: 150,
          priority: 3,
          mono: true,
          render: (device) => keepSingleLine(el(
            "span",
            { class: "el-mono" },
            `${device.template_id}@${device.template_version}`,
          )),
          title: (device) => `${device.template_id}@${device.template_version}`,
        },
        {
          key: "tasks",
          label: "任务",
          width: 48,
          priority: 2,
          align: "right",
          render: (device) => taskCountLabel(device),
        },
        {
          key: "fail_count",
          label: "连续失败",
          width: 64,
          priority: 1,
          align: "right",
          mono: true,
          render: (device) => String(Number(device.fail_count) || 0),
        },
        {
          key: "last_success_at",
          label: "最后成功",
          width: 88,
          priority: 1,
          mono: true,
          render: (device) => (device.last_success_at ? fmtTime(device.last_success_at, false) : "—"),
          title: (device) => (device.last_success_at ? fmtDateTime(device.last_success_at) : "无成功记录"),
        },
        {
          key: "success_rate",
          label: "成功率",
          width: 68,
          priority: 1,
          align: "right",
          mono: true,
          render: (device) => fmtPercent(device.success_rate),
        },
        {
          key: "actions",
          label: "操作",
          width: 60,
          priority: 1,
          render: (device) => button("打开", {
            size: "sm",
            variant: "ghost",
            testId: `channel-device-open-${device.id}`,
            onClick: (event) => {
              if (event) event.stopPropagation();
              void selectDevice(device.id);
            },
          }),
        },
      ],
      rows,
      rowKey: (device) => device.id,
      rowTestId: (device) => `channel-device-row-${device.id}`,
      dense: true,
      stickyHeader: true,
      ariaLabel: "通道下属设备",
      testId: "channel-device-table",
      empty: "该通道暂无设备，使用「添加设备」创建实例。",
      onRowClick: (device) => { void selectDevice(device.id); },
    });
    addClass(deviceTable, "is-fill");
    deviceTable.table.style.tableLayout = "fixed";

    host.append(head);
    if (notices.childElementCount > 0) host.append(notices);
    host.append(deviceTable);

    refs.channelView = { sub, statusWrap, toggle: enabledToggle, enabledBadge: enabledBadgeWrap };
    updateChannelHeaderLive(channel);
  }

  function updateChannelHeaderLive(channel) {
    if (!channel || !refs.channelView) return;
    const meta = channelStatusMeta(channel.status);
    refs.channelView.statusWrap.replaceChildren(channelStatusBadge(channel));
    if (refs.channelView.enabledBadge) {
      refs.channelView.enabledBadge.replaceChildren(channelEnableBadge(channel.enabled));
    }
    if (refs.channelView.toggle) refs.channelView.toggle.setChecked(Boolean(channel.enabled), true);
    refs.channelView.sub.textContent =
      `${channel.id} · ${modeLabel(channel.mode)} · ${channelLinkSummary(channel)} · 成功率 ${fmtPercent(channel.success_rate)} · P95 ${channel.p95_ms ? `${fmtInt(channel.p95_ms)} ms` : "—"}` +
      (channel.status_detail ? ` · ${channel.status_detail}` : "") +
      (meta.label ? ` · ${meta.label}` : "");
  }

  async function setChannelEnabled(channel, next, toggleNode) {
    if (destroyed) return false;
    if (coreOffline()) {
      toast("核心服务离线，通道启停已暂停。", { tone: "danger", title: "写操作被禁用" });
      if (toggleNode && toggleNode.setChecked) toggleNode.setChecked(!next, true);
      return false;
    }
    if (!channel) return false;
    try {
      await dataClient.config.updateDraft(`channels.${channel.id}.enabled`, Boolean(next));
      if (!alive()) return true;
      channel.enabled = Boolean(next);
      toast(`通道已${next ? "启用" : "停用"}（草稿待发布）`, {
        tone: next ? "success" : "warning",
        title: "草稿已更新",
      });
      ctx.refreshShell();
      scheduleLiveRefresh(60);
      return true;
    } catch (error) {
      console.warn("[devices] 通道启停写入失败", error);
      toastError(error, "通道启停写入失败", "草稿写入失败");
      if (toggleNode && toggleNode.setChecked) toggleNode.setChecked(!next, true);
      return false;
    }
  }

  function buildDeviceHeader(device) {
    const title = el("h2", { class: "el-panel-title el-devices-device-title" }, device.name);
    const info = el("div", { class: "el-panel-subtitle el-devices-device-sub" });
    const healthWrap = el("span", { class: "el-devices-device-health" });
    const failValue = el("span", { class: "el-mono el-num" }, "—");
    const rateValue = el("span", { class: "el-mono el-num" }, "—");
    const lastSuccessValue = el("span", { class: "el-mono el-num" }, "—");
    const pointsValue = el("span", { class: "el-mono el-num" }, String((device.points || []).length));
    const metrics = el(
      "div",
      { class: "el-devices-metrics el-hstack el-wrap el-gap-12" },
      metricItem("连续失败", failValue),
      metricItem("成功率", rateValue),
      metricItem("最后成功", lastSuccessValue),
      metricItem("测点", pointsValue),
    );

    const probeBtn = button("人工探测", {
      icon: "radio",
      size: "sm",
      variant: "secondary",
      testId: "probe-button",
      onClick: () => { void handleProbe(probeBtn); },
    });
    const editBtn = button("编辑草稿", {
      icon: "edit",
      size: "sm",
      variant: "ghost",
      testId: "device-edit-button",
      onClick: () => { openDeviceEditModal(); },
    });

    const head = el(
      "div",
      { class: "el-panel-head el-devices-device-head", testId: "device-header" },
      el(
        "div",
        { class: "el-devices-device-heading" },
        el("div", { class: "el-hstack el-wrap el-gap-8" }, title, healthWrap),
        info,
        metrics,
      ),
      el("div", { class: "el-panel-actions" }, probeBtn, editBtn),
    );

    refs.deviceHeader = {
      title,
      info,
      healthWrap,
      failValue,
      rateValue,
      lastSuccessValue,
      pointsValue,
      probeBtn,
      editBtn,
    };
    updateDeviceHeader(device);
    return head;
  }

  function updateDeviceHeader(device) {
    const header = refs.deviceHeader;
    if (!header || !device) return;
    header.title.textContent = device.name;
    header.info.textContent =
      `${device.id} · ${device.channel_name || device.channel_id} / Slave #${device.slave_id} · 模板 ${device.template_id}@${device.template_version}` +
      (device.last_error ? ` · 最近错误：${device.last_error}` : "");
    header.healthWrap.replaceChildren(healthBadge(device.health));
    header.failValue.textContent = String(Number(device.fail_count) || 0);
    header.rateValue.textContent = fmtPercent(device.success_rate);
    header.lastSuccessValue.textContent = device.last_success_at ? fmtTime(device.last_success_at, false) : "—";
    header.lastSuccessValue.title = device.last_success_at ? fmtDateTime(device.last_success_at) : "无成功记录";
    header.pointsValue.textContent = String((device.points || []).length);
    const offline = coreOffline();
    header.probeBtn.disabled = offline || device.health === "disabled";
    header.probeBtn.title = offline ? "核心离线，探测已暂停" : device.health === "disabled" ? "设备已停用" : "触发一次人工单次探测";
    header.editBtn.disabled = offline;
    header.editBtn.title = offline ? "核心离线，编辑已暂停" : "编辑名称 / Slave ID / 模板版本（写入草稿）";
  }

  function renderDeviceWorkspace(device, host) {
    state.workspaceMode = "device";
    if (!state.controlId || !(device.controls || []).some((item) => item.id === state.controlId)) {
      state.controlId = device.controls && device.controls.length > 0 ? device.controls[0].id : null;
    }
    if (storageDegraded() || coreOffline()) {
      // 提示放在工作区头部之下，避免遮挡设备摘要。
    }
    const header = buildDeviceHeader(device);
    const notices = el("div", { class: "el-devices-notices el-vstack el-gap-4" });
    notices.style.flex = "none";
    if (coreOffline()) {
      notices.append(buildNotice("danger", "核心服务离线：设备数据为最后已知快照，测点值冻结，探测、任务覆盖与控制下发均被禁用。", { testId: "device-core-offline-notice" }));
    } else if (storageDegraded()) {
      notices.append(buildNotice("warning", "存储降级：控制审计无法落盘，提交控制将返回 503 STORAGE_UNAVAILABLE。", { testId: "device-storage-notice" }));
    }

    const tabItems = [
      { id: "points", label: "实时测点", badge: (device.points || []).length, testId: "device-tab-points" },
      { id: "tasks", label: "采集任务", badge: (device.tasks || []).length, testId: "device-tab-tasks" },
      { id: "control", label: "控制执行", badge: (device.controls || []).length, testId: "device-tab-control" },
    ];
    const tabsNode = tabs(tabItems, state.tab, (id) => { onTabChange(id); }, {
      ariaLabel: "设备工作区页签",
    });
    const tabPanel = el("div", { class: "el-tabpanel el-devices-tabpanel" });
    refs.tabsNode = tabsNode;
    refs.tabPanel = tabPanel;

    host.append(header);
    if (notices.childElementCount > 0) host.append(notices);
    host.append(tabsNode, tabPanel);
    renderTabContent();
  }

  function onTabChange(id) {
    if (!TAB_IDS.includes(id) || id === state.tab) return;
    state.tab = id;
    clearPointSelection();
    syncQuery({ tab: id, point: null });
    renderTabContent();
    renderInspector();
  }

  function renderTabContent() {
    const panel = refs.tabPanel;
    if (!panel) return;
    panel.setAttribute("role", "tabpanel");
    if (refs.tabsNode) {
      const panelId = refs.tabsNode.panelId(state.tab);
      const tabId = refs.tabsNode.tabId(state.tab);
      if (panelId) panel.id = panelId;
      if (tabId) panel.setAttribute("aria-labelledby", tabId);
    }
    panel.replaceChildren();
    refs.points = null;
    refs.tasks = null;
    refs.controls = null;
    refs.execPanel = null;
    if (!state.device) {
      panel.append(loadingState("加载设备详情…"));
      return;
    }
    try {
      if (state.tab === "tasks") renderTasksTab(panel, state.device);
      else if (state.tab === "control") renderControlTab(panel, state.device);
      else renderPointsTab(panel, state.device);
    } catch (error) {
      console.warn("[devices] 工作区页签渲染失败", error);
      panel.append(errorState(error, () => { renderTabContent(); }));
    }
  }

  /* ------------------------------- 测点页签 ------------------------------- */

  function pointValueNode(point) {
    const node = el("span", { class: "el-devices-point-value" });
    fillPointValue(node, point);
    return node;
  }

  function fillPointValue(node, point) {
    node.replaceChildren();
    keepSingleLine(node);
    node.append(el("span", { class: "el-mono el-num" }, pointValueText(point)));
    if (point.unit) node.append(el("span", { class: "el-devices-point-unit" }, ` ${point.unit}`));
    if (point.is_64bit) {
      node.append(badge("64 位", "info", {
        icon: "shield",
        className: "el-devices-precision",
        title: "64 位整型按 value_str 精确字符串显示，未经浮点转换",
      }));
    }
    if (point.is_virtual) {
      node.append(badge("虚拟", "neutral", { className: "el-devices-precision", title: point.expression || "虚拟点" }));
    }
    node.title = `${pointValueText(point)}${point.unit ? ` ${point.unit}` : ""}`;
  }

  function fillRaw(node, point) {
    node.textContent = rawText(point);
    keepSingleLine(node);
    node.title = point && point.is_virtual ? "虚拟点无原始寄存器" : `Raw ${rawText(point)}`;
  }

  function fillQuality(node, point) {
    node.replaceChildren();
    if (point) node.append(qualityBadge(point.quality));
  }

  function fillSampled(node, point) {
    node.textContent = point && point.sampled_at ? fmtTime(point.sampled_at) : "—";
    keepSingleLine(node);
    node.title = point && point.sampled_at ? fmtDateTime(point.sampled_at) : "尚未采集";
  }

  function fillLastGood(node, point) {
    node.replaceChildren();
    const bad = point.quality !== "good";
    const sameAsCurrent = !bad && lastGoodText(point) === pointValueText(point);
    node.classList.toggle("is-warning", bad);
    node.classList.toggle("is-quiet", sameAsCurrent);
    node.style.color = bad ? "var(--godesk-warning)" : "";
    const valueRow = el("span", { class: "el-lastgood-value-row" });
    if (bad) valueRow.append(fixedIcon("alert-triangle", 12), el("span", { class: "el-devices-lastgood-label" }, " 保留 "));
    valueRow.append(el("span", { class: "el-mono el-num el-lastgood-value" }, lastGoodText(point)));
    if (point.unit) valueRow.append(el("span", { class: "el-devices-point-unit" }, ` ${point.unit}`));
    const fullTime = point.last_good_at ? fmtDateTime(point.last_good_at) : "无";
    node.append(
      valueRow,
      el("span", { class: "el-lastgood-time el-mono" }, point.last_good_at ? fmtTime(point.last_good_at) : "—"),
    );
    node.title = `最后有效值 ${lastGoodText(point)}${point.unit ? ` ${point.unit}` : ""} · ${fullTime}`;
  }

  function fillAddress(node, point) {
    node.textContent = addressTextForPoint(point);
    node.title = point.is_virtual ? "虚拟点" : `0-based ${point.address} · PLC 编号 ${addressTextForPoint({ ...point })}`;
    if (state.addrMode === "plc" && !point.is_virtual) {
      node.title = `PLC 编号 ${formatAddress(point.address, "plc", registerTypeForFunctionCode(functionCodeForPoint(point)))} · 0-based ${point.address}`;
    }
  }

  function updatePointRow(entry, point) {
    if (!entry || !point) return;
    entry.point = point;
    if (entry.value) fillPointValue(entry.value, point);
    if (entry.raw) fillRaw(entry.raw, point);
    if (entry.quality) fillQuality(entry.quality, point);
    if (entry.sampled) fillSampled(entry.sampled, point);
    if (entry.lastGood) fillLastGood(entry.lastGood, point);
    if (entry.address) fillAddress(entry.address, point);
    if (entry.row) entry.row.setAttribute("data-quality", point.quality || "");
  }

  function updateAddressCells() {
    if (!refs.points || !refs.points.rows) return;
    for (const entry of refs.points.rows.values()) {
      if (entry.address && entry.point) fillAddress(entry.address, entry.point);
    }
  }

  function applyPointFilter() {
    if (!refs.points) return;
    const points = state.pointsAll || [];
    let visible = 0;
    for (const point of points) {
      const entry = refs.points.rows.get(point.key);
      if (!entry || !entry.row) continue;
      const match = pointMatchesFilters(point);
      entry.row.hidden = !match;
      if (match) visible += 1;
    }
    if (refs.points.count) {
      refs.points.count.textContent = `显示 ${visible} / ${points.length}`;
    }
    if (refs.points.filterEmpty) {
      refs.points.filterEmpty.hidden = !(points.length > 0 && visible === 0);
    }
  }

  function applyPointsData(points) {
    if (!Array.isArray(points)) return;
    state.pointsAll = points;
    if (state.device) state.device.points = points;
    if (state.pointKey && !points.some((point) => point.key === state.pointKey)) {
      clearPointSelection();
    }
    const rows = refs.points && refs.points.rows;
    if (!rows) return;
    const same =
      points.length === rows.size &&
      points.every((point) => rows.has(point.key));
    if (!same) {
      renderTabContent();
      return;
    }
    for (const point of points) {
      const entry = rows.get(point.key);
      if (entry) updatePointRow(entry, point);
    }
    if (state.pointKey) {
      const selected = points.find((point) => point.key === state.pointKey) || null;
      if (selected) state.point = selected;
      else clearPointSelection();
    }
    applyPointFilter();
  }

  function buildPointRowsStore(points) {
    const store = new Map();
    for (const point of points) store.set(point.key, { point });
    return store;
  }

  function renderPointsTab(panel, device) {
    const points = Array.isArray(device.points) ? device.points : [];
    state.pointsAll = points;
    if (state.pointTask !== "all" && !(device.tasks || []).some((task) => task.id === state.pointTask)) {
      state.pointTask = "all";
    }
    const rowsStore = buildPointRowsStore(points);

    const search = searchInput({
      value: state.pointQuery,
      placeholder: "搜索测点名称 / ID",
      testId: "points-search",
      onInput: (value) => {
        state.pointQuery = value;
        applyPointFilter();
      },
    });
    search.style.flex = "0 1 220px";
    search.style.minWidth = "150px";

    const taskOptions = [{ value: "all", label: "全部任务" }].concat(
      (device.tasks || []).map((task) => ({ value: task.id, label: task.name })),
    );
    const taskFilter = select({
      options: taskOptions,
      value: state.pointTask,
      testId: "task-filter",
      ariaLabel: "按任务过滤测点",
      onChange: (value) => {
        state.pointTask = value;
        applyPointFilter();
      },
    });

    const qualityFilter = segmented(QUALITY_FILTERS, state.pointQuality, (value) => {
      state.pointQuality = value;
      applyPointFilter();
      syncQuery({ quality: value });
    }, { testId: "quality-filter", ariaLabel: "按质量过滤测点" });

    const addrMode = segmented(ADDR_MODES, state.addrMode, (value) => {
      state.addrMode = value;
      updateAddressCells();
      syncQuery({ addr: value });
    }, { testId: "addr-mode", ariaLabel: "地址制式切换" });

    const countNode = el("span", { class: "el-caption el-muted el-num", testId: "points-count" }, `显示 ${points.length} / ${points.length}`);
    const freezeToggle = toggle(state.frozen, (value) => {
      state.frozen = value;
      if (!value) {
        void refreshPointValues();
        toast("已恢复测点实时刷新。", { tone: "info", title: "实时刷新" });
      } else {
        toast("测点值已冻结，切回「冻结刷新」可恢复。", { tone: "info", title: "冻结刷新" });
      }
    }, {
      label: "冻结刷新",
      testId: "points-freeze",
      title: "冻结/恢复测点实时刷新",
    });

    const toolbarNode = el(
      "div",
      { class: "el-toolbar el-devices-point-toolbar" },
      search,
      taskFilter,
      el("span", { class: "el-caption el-muted" }, "质量"),
      qualityFilter,
      addrMode,
      spacer(),
      countNode,
      freezeToggle,
    );
    toolbarNode.style.padding = "6px 12px";
    toolbarNode.style.flex = "none";

    const filterEmpty = el("div", {
      class: "el-devices-filter-empty",
      role: "status",
      hidden: true,
    }, "没有匹配当前筛选条件的测点。");
    filterEmpty.style.padding = "8px 12px";
    filterEmpty.style.color = "var(--godesk-muted)";
    filterEmpty.style.fontSize = "var(--el-text-caption)";
    filterEmpty.style.flex = "none";

    const pointTable = table({
      columns: [
        {
          key: "name",
          label: "测点名称 / ID",
          width: 136,
          render: (point) => {
            const entry = rowsStore.get(point.key);
            if (entry) entry.point = point;
            return keepSingleLine(el(
              "div",
              { class: "el-devices-point-name" },
              el("span", { class: "el-devices-point-title" }, point.name),
              el("span", { class: "el-devices-point-id el-mono" }, ` ${point.point_id}`),
            ));
          },
          title: (point) => `${point.name} · ${point.key}`,
        },
        {
          key: "task",
          label: "任务",
          width: 76,
          className: "el-col-task",
          render: (point) => {
            if (point.is_virtual) return el("span", { class: "el-caption el-muted" }, "虚拟点");
            const task = taskForPoint(point);
            const node = el(
              "span",
              { class: "el-devices-task-cell" },
              el("span", { class: "el-devices-task-name" }, task ? task.name : point.task_name || "—"),
            );
            keepSingleLine(node);
            node.title = `${task ? task.name : point.task_name || ""} · ${taskModeLabel(point.task_mode)}`;
            return node;
          },
          title: (point) => (point.is_virtual ? point.expression || "虚拟点" : point.task_name || ""),
        },
        {
          key: "address",
          label: "地址 · 类型",
          width: 128,
          className: "el-col-address",
          render: (point) => {
            const entry = rowsStore.get(point.key);
            const addr = el("span", { class: "el-devices-addr el-mono el-num" });
            if (entry) entry.address = addr;
            fillAddress(addr, point);
            const cell = el(
              "span",
              { class: "el-devices-addr-cell" },
              addr,
              el("span", { class: "el-devices-type" }, ` · ${pointTypeText(point)}`),
            );
            keepSingleLine(cell);
            cell.title = `${addressTextForPoint(point)} · ${pointTypeText(point)}`;
            return cell;
          },
        },
        {
          key: "value",
          label: "当前值",
          width: 100,
          align: "right",
          render: (point) => {
            const node = el("span", { class: "el-devices-point-value" });
            const entry = rowsStore.get(point.key);
            if (entry) entry.value = node;
            fillPointValue(node, point);
            return node;
          },
        },
        {
          key: "raw",
          label: "Raw",
          width: 64,
          align: "right",
          mono: true,
          className: "el-col-raw",
          render: (point) => {
            const node = el("span", { class: "el-mono el-num" });
            const entry = rowsStore.get(point.key);
            if (entry) entry.raw = node;
            fillRaw(node, point);
            return node;
          },
        },
        {
          key: "quality",
          label: "质量",
          width: 84,
          render: (point) => {
            const node = el("span");
            const entry = rowsStore.get(point.key);
            if (entry) entry.quality = node;
            fillQuality(node, point);
            return node;
          },
        },
        {
          key: "sampled",
          label: "采集时间",
          width: 90,
          mono: true,
          className: "el-col-sampled",
          render: (point) => {
            const node = el("span", { class: "el-mono el-num" });
            const entry = rowsStore.get(point.key);
            if (entry) entry.sampled = node;
            fillSampled(node, point);
            return node;
          },
        },
        {
          key: "last_good",
          label: "最后有效值 / 时间",
          width: 136,
          className: "el-col-lastgood",
          render: (point) => {
            const node = el("span", { class: "el-devices-lastgood el-lastgood-stacked" });
            const entry = rowsStore.get(point.key);
            if (entry) entry.lastGood = node;
            fillLastGood(node, point);
            return node;
          },
        },
      ],
      rows: points,
      rowKey: (point) => point.key,
      rowTestId: (point) => `point-row-${point.key}`,
      selectedKey: state.pointKey || undefined,
      dense: true,
      stickyHeader: true,
      ariaLabel: "设备实时测点",
      testId: "point-table",
      empty: "该设备暂无可采集测点。",
      onRowClick: (point) => { selectPoint(point.key, point); },
    });
    addClass(pointTable, "is-fill");
    applyPointTableLayout(pointTable);
    if (typeof ResizeObserver === "function") {
      if (pointResizeObserver) pointResizeObserver.disconnect();
      pointResizeObserver = new ResizeObserver(() => applyPointTableLayout(pointTable));
      pointResizeObserver.observe(pointTable);
    }

    for (const tr of pointTable.tbody.querySelectorAll("tr[data-row-key]")) {
      const key = tr.getAttribute("data-row-key");
      const entry = rowsStore.get(key);
      if (entry) entry.row = tr;
    }
    for (const [key, entry] of rowsStore) {
      if (!entry.row) continue;
      entry.row.setAttribute("data-quality", entry.point ? entry.point.quality : "");
      entry.row.title = `${key}${entry.point ? ` · ${entry.point.name}` : ""}`;
    }
    pointTable.addEventListener("scroll", () => {
      state.pointScrollTop = pointTable.scrollTop;
    }, { passive: true });

    panel.append(toolbarNode, pointTable, filterEmpty);
    refs.points = {
      panel,
      rows: rowsStore,
      count: countNode,
      filterEmpty,
      freezeToggle,
      table: pointTable,
    };
    updatePointRowSelection();
    applyPointFilter();
    pointTable.scrollTop = state.pointScrollTop || 0;
  }

  async function refreshPointValues() {
    if (destroyed || !state.device || state.tab !== "points" || !refs.points) return;
    if (tickPointsBusy) return;
    tickPointsBusy = true;
    const deviceId = state.device.id;
    try {
      const points = await dataClient.devices.getDevicePoints(deviceId);
      if (!alive() || !state.device || state.device.id !== deviceId) return;
      applyPointsData(points);
      renderInspectorSafe();
    } catch (error) {
      console.warn("[devices] 测点增量刷新失败", error);
    } finally {
      tickPointsBusy = false;
    }
  }

  /* ------------------------------- 任务页签 ------------------------------- */

  function commitTaskInterval(device, task, control, silent) {
    if (!device || !task || !control) return;
    if (coreOffline()) {
      control.value = String(task.effective_interval_ms || "");
      toast("核心服务离线，任务周期不能写入草稿。", { tone: "danger", title: "写操作被禁用" });
      return;
    }
    const raw = String(control.value || "").trim();
    if (raw === "") {
      control.value = String(task.effective_interval_ms || task.interval_ms || 50);
      return;
    }
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 50 || value > 600000) {
      toast("覆盖周期需为 50–600000 之间的整数毫秒。", { tone: "warning", title: "周期无效" });
      control.value = String(task.effective_interval_ms || "");
      return;
    }
    if (value === Number(task.effective_interval_ms)) return;
    const previous = Number(task.effective_interval_ms);
    void (async () => {
      try {
        await dataClient.config.updateDraft(`devices.${device.id}.overrides.task_intervals_ms.${task.id}`, value);
        if (!alive()) return;
        task.effective_interval_ms = value;
        if (!silent) {
          toast(`任务「${task.name}」覆盖周期已写入草稿：${fmtInt(value)} ms`, {
            tone: "info",
            title: "草稿已更新",
          });
        }
        ctx.refreshShell();
        scheduleLiveRefresh(60);
      } catch (error) {
        console.warn("[devices] 任务覆盖周期写入失败", error);
        control.value = String(previous || "");
        toastError(error, "任务覆盖周期写入失败", "草稿写入失败");
      }
    })();
  }

  function renderTasksTab(panel, device) {
    const tasks = Array.isArray(device.tasks) ? device.tasks : [];
    const toolbarNode = el(
      "div",
      { class: "el-toolbar el-devices-task-toolbar" },
      el("span", { class: "el-caption el-muted" }, `模板任务 ${tasks.length} 项 · 覆盖周期仅写入草稿`),
      spacer(),
      coreOffline() ? badge("只读 · 核心离线", "danger", { icon: "x-circle" }) : null,
    );
    toolbarNode.style.padding = "6px 12px";
    toolbarNode.style.flex = "none";

    const taskTable = table({
      columns: [
        {
          key: "name",
          label: "任务",
          width: 190,
          render: (task) => keepSingleLine(el(
            "div",
            { class: "el-devices-task-title" },
            el("span", { class: "el-devices-row-title" }, task.name),
            el("span", { class: "el-devices-row-meta el-mono" }, ` ${task.id}`),
          )),
          title: (task) => task.last_error || task.name,
        },
        {
          key: "mode",
          label: "模式",
          width: 92,
          render: (task) => badge(taskModeLabel(task.mode), TASK_MODE_TONE[task.mode] || "neutral", {
            icon: task.mode === "event" ? "zap" : task.mode === "conditional" ? "git-compare" : "clock",
          }),
        },
        {
          key: "function_code",
          label: "FC",
          width: 58,
          mono: true,
          render: (task) => `FC${pad2(task.function_code)}`,
          title: (task) => fcName(task.function_code),
        },
        {
          key: "range",
          label: "起始 / 数量",
          width: 132,
          mono: true,
          render: (task) => {
            const registerType = registerTypeForFunctionCode(task.function_code);
            const start = formatAddress(task.start_address, state.addrMode, registerType);
            const end = formatAddress(task.start_address + Math.max(0, task.quantity - 1), state.addrMode, registerType);
            return `${start || "—"} – ${end || "—"} · ${task.quantity}`;
          },
        },
        {
          key: "interval_ms",
          label: "周期",
          width: 90,
          align: "right",
          mono: true,
          render: (task) => taskIntervalLabel(task),
        },
        {
          key: "effective_interval_ms",
          label: "有效覆盖",
          width: 104,
          align: "right",
          mono: true,
          render: (task) => {
            const overridden = Number(task.effective_interval_ms) !== Number(task.interval_ms);
            return el(
              "span",
              { class: "el-hstack el-gap-4" },
              el("span", { class: "el-mono el-num" }, taskEffectiveLabel(task)),
              overridden ? badge("覆盖", "accent", { icon: "edit", title: "存在实例覆盖" }) : null,
            );
          },
        },
        {
          key: "enabled",
          label: "启用",
          width: 72,
          render: (task) => (task.enabled
            ? badge("启用", "success", { icon: "check-circle" })
            : badge("停用", "disabled", { icon: "pause" })),
        },
        {
          key: "last",
          label: "最后耗时 / 状态",
          width: 150,
          render: (task) => {
            const node = el(
              "span",
              { class: "el-hstack el-gap-4" },
              taskStatusBadge(task),
              el("span", { class: "el-caption el-muted el-num" }, task.last_duration_ms ? fmtInt(task.last_duration_ms) + " ms" : "—"),
              el("span", { class: "el-caption el-muted el-num" }, task.last_run_at ? fmtTime(task.last_run_at, false) : ""),
            );
            keepSingleLine(node);
            return node;
          },
          title: (task) => task.last_error || "",
        },
        {
          key: "override",
          label: "覆盖周期 (ms)",
          width: 132,
          render: (task) => {
            const control = input({
              type: "number",
              min: 50,
              max: 600000,
              step: 50,
              value: task.effective_interval_ms,
              mono: true,
              className: "el-devices-task-interval",
              testId: `task-interval-${task.id}`,
              ariaLabel: `${task.name} 覆盖周期毫秒`,
              disabled: coreOffline() || task.mode === "event",
              title: task.mode === "event" ? "事件任务无周期覆盖" : "写入 devices.<id>.overrides.task_intervals_ms.<task_id>",
              onInput: () => {
                if (coreOffline() || task.mode === "event") return;
                debounceInput(`task:${device.id}:${task.id}`, () => commitTaskInterval(device, task, control, true), 550);
              },
              onChange: () => {
                cancelInputTimer(`task:${device.id}:${task.id}`);
                commitTaskInterval(device, task, control, false);
              },
              onKeydown: (event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  cancelInputTimer(`task:${device.id}:${task.id}`);
                  commitTaskInterval(device, task, control, false);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  control.value = String(task.effective_interval_ms || "");
                  control.blur();
                }
              },
            });
            control.style.width = "100%";
            return control;
          },
          title: () => "留空或回车提交；写入草稿后需发布",
        },
      ],
      rows: tasks,
      rowKey: (task) => task.id,
      rowTestId: (task) => `task-row-${task.id}`,
      dense: true,
      stickyHeader: true,
      ariaLabel: "设备采集任务",
      testId: "task-table",
      empty: "该设备模板未定义采集任务。",
    });
    addClass(taskTable, "is-fill");
    setTableLayout(taskTable, 1040);

    const hint = el(
      "div",
      { class: "el-devices-task-hint el-caption el-muted" },
      "覆盖周期写入草稿路径 devices.<id>.overrides.task_intervals_ms.<task_id>；发布后生效。事件任务无周期覆盖。",
    );
    hint.style.padding = "6px 12px";
    hint.style.flex = "none";

    panel.append(toolbarNode, taskTable, hint);
    refs.tasks = { table: taskTable };
  }

  /* ------------------------------- 控制页签 ------------------------------- */

  function controlParamValues(control) {
    if (!control) return {};
    if (!state.controlParams[control.id]) state.controlParams[control.id] = {};
    const values = state.controlParams[control.id];
    for (const def of control.params || []) {
      if (!(def.name in values)) {
        values[def.name] = def.default !== undefined ? def.default : def.type === "bool" ? false : "";
      }
    }
    return values;
  }

  function collectControlParams(control) {
    const values = controlParamValues(control);
    const out = {};
    for (const def of control.params || []) {
      const raw = values[def.name];
      if (def.type === "bool") {
        out[def.name] = raw === true || raw === "true";
        continue;
      }
      if (def.type === "string" || raw === undefined || raw === null || String(raw).trim() === "") {
        if (def.required) return { ok: false, message: `缺少必填参数：${def.name}`, field: def.name };
        out[def.name] = raw === undefined || raw === null ? "" : String(raw);
        continue;
      }
      const number = Number(raw);
      if (!Number.isFinite(number)) {
        return { ok: false, message: `参数 ${def.name} 必须为数值`, field: def.name };
      }
      if ((def.type === "uint16" || def.type === "int16" || def.type === "uint32" || def.type === "int32") && !Number.isInteger(number)) {
        return { ok: false, message: `参数 ${def.name} 必须为整数`, field: def.name };
      }
      if (def.min !== undefined && number < Number(def.min)) {
        return { ok: false, message: `参数 ${def.name} 小于最小值 ${def.min}`, field: def.name };
      }
      if (def.max !== undefined && number > Number(def.max)) {
        return { ok: false, message: `参数 ${def.name} 大于最大值 ${def.max}`, field: def.name };
      }
      out[def.name] = number;
    }
    return { ok: true, params: out };
  }

  function preconditionRow(control, precondition, index) {
    const row = el("div", {
      class: "el-devices-precondition",
      testId: `control-precondition-${control.id}-${index}`,
      "data-satisfied": precondition.satisfied ? "true" : "false",
      style: {
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "4px 8px",
        padding: "4px 6px",
        borderRadius: "var(--el-radius-control)",
        background: precondition.satisfied ? "var(--el-tint-success)" : "var(--el-tint-danger)",
      },
    });
    const text = el(
      "span",
      { class: "el-devices-precondition-text" },
      `${precondition.point_name || precondition.point} (${precondition.point}) ${OP_LABELS[precondition.op] || precondition.op} ${fmtValue(precondition.value)}`,
    );
    const actual = el("span", { class: "el-caption el-muted" }, `实际 ${fmtValue(precondition.actual)}`);
    const quality = el("span");
    quality.append(qualityBadge(precondition.quality));
    const status = el("span");
    status.append(precondition.satisfied
      ? badge("满足", "success", { icon: "check-circle" })
      : badge("阻塞", "danger", { icon: "x-circle" }));
    row.append(text, actual, quality, status);
    if (precondition.require_good_quality !== false) {
      row.title = "要求测点质量 good";
    }
    return { row, actual, quality, status };
  }

  function updatePreconditionRow(entry, precondition) {
    if (!entry || !precondition) return;
    entry.actual.textContent = `实际 ${fmtValue(precondition.actual)}`;
    entry.quality.replaceChildren(qualityBadge(precondition.quality));
    entry.status.replaceChildren(precondition.satisfied
      ? badge("满足", "success", { icon: "check-circle" })
      : badge("阻塞", "danger", { icon: "x-circle" }));
    entry.row.setAttribute("data-satisfied", precondition.satisfied ? "true" : "false");
    entry.row.style.background = precondition.satisfied ? "var(--el-tint-success)" : "var(--el-tint-danger)";
  }

  function controlSummaryBadge(control) {
    const conditions = control.preconditions || [];
    if (conditions.length === 0) return badge("无前置条件", "neutral", { icon: "info" });
    const satisfied = conditions.every((item) => item.satisfied);
    return satisfied
      ? badge("前置条件满足", "success", { icon: "check-circle" })
      : badge("存在阻塞条件", "danger", { icon: "x-circle" });
  }

  function queryKey(deviceId, controlId) {
    return JSON.stringify([deviceId, controlId]);
  }

  function queryReadSteps(execution) {
    return (execution?.steps || []).filter((step) =>
      step.type === "modbus_read" && !step.cleanup && step.status === "succeeded" && step.read_fields?.length);
  }

  function renderQueryResult(root, deviceId, controlId) {
    if (!root || !root.isConnected) return;
    const key = queryKey(deviceId, controlId);
    const latest = state.latestExec?.control_template_id === controlId && state.latestExec.device_id === deviceId
      ? state.latestExec
      : null;
    if (latest?.status === "succeeded" && queryReadSteps(latest).length) {
      state.queryResults.set(key, latest);
    }
    const feedback = state.queryFeedback.get(key);
    const audited = state.audits.filter((record) => record.control_template_id === controlId);
    const lastAttempt = latest || audited[0];
    const cached = state.queryResults.get(key);
    const auditedSuccess = audited.find((record) => record.status === "succeeded" && queryReadSteps(record).length);
    const success = cached && (!auditedSuccess || cached.created_at >= auditedSuccess.created_at) ? cached : auditedSuccess;
    const signature = JSON.stringify([feedback, lastAttempt?.exec_id, lastAttempt?.status, lastAttempt?.error_message, success?.exec_id]);
    if (root.dataset.resultSignature === signature) return;
    root.dataset.resultSignature = signature;
    root.replaceChildren();

    let error = feedback?.error || "";
    if (!error && lastAttempt && ["failed", "rejected", "unknown_timeout"].includes(lastAttempt.status)) {
      error = lastAttempt.error_message || "查询失败";
    }
    if (error) root.append(buildNotice("danger", error, { testId: "device-query-error" }));
    if (!error && (feedback?.pending || lastAttempt?.status === "accepted" || lastAttempt?.status === "running")) {
      root.append(el("div", { class: "el-caption el-muted" }, "正在查询…"));
    }
    if (!success) return;
    const steps = queryReadSteps(success);
    const sampledAt = steps.at(-1).finished_at || success.finished_at;
    const previous = Boolean(feedback || lastAttempt?.exec_id !== success.exec_id);
    const definitions = currentDeviceControl(controlId)?.params || [];
    const parameters = Object.entries(success.params || {}).map(([name, value]) => {
      const parameter = definitions.find((item) => item.name === name);
      return `${parameter?.label || name} ${fmtValue(value)}`;
    });
    root.append(el("div", { class: "el-caption el-muted", testId: "device-query-sample" },
      [previous ? "上次成功结果" : "查询结果", ...parameters, `采样于 ${fmtDateTime(sampledAt)}`].join(" · ")));
    const list = el("dl", { class: "el-devices-query-fields", testId: "device-query-fields" });
    for (const step of steps) {
      for (const field of step.read_fields) {
        const value = [fmtValue(field.value), field.unit].filter(Boolean).join(" ");
        list.append(el("div", null,
          el("dt", null, field.name || field.id),
          el("dd", { class: "el-mono" }, field.label ? `${field.label}（${value}）` : value),
        ));
      }
    }
    root.append(list);
  }

  function currentDeviceControl(controlId) {
    return (state.device?.controls || []).find((control) => control.id === controlId);
  }

  function renderControlTab(panel, device) {
    panel.replaceChildren();
    refs.controls = null;
    refs.execPanel = null;
    const wrap = el("div", { class: "el-content el-devices-controls" });
    if (coreOffline()) {
      wrap.append(buildNotice("danger", "核心服务离线：控制下发已禁用，以下仅展示最后已知配置与审计记录。", { testId: "control-core-offline-notice" }));
    } else if (storageDegraded()) {
      wrap.append(buildNotice("warning", "存储降级：控制审计无法落盘，提交控制将返回 503 STORAGE_UNAVAILABLE。", { testId: "control-storage-notice" }));
    }
    const unknown = (state.audits || []).find((item) => item.status === "unknown_timeout");
    if (unknown) {
      wrap.append(buildNotice(
        "danger",
        `安全提醒：该设备存在 unknown_timeout 控制（${unknown.control_name || unknown.control_template_id} · ${unknown.exec_id}）。可能已送达设备，禁止自动重试。`,
        { testId: "control-unknown-warning" },
      ));
    }

    const execPanel = el("div", {
      class: "el-devices-exec",
      testId: "control-exec-status",
      role: "region",
      "aria-label": "控制执行状态",
    });
    refs.execPanel = execPanel;
    wrap.append(execPanel);

    const controls = Array.isArray(device.controls) ? device.controls : [];
    if (controls.length === 0) {
      wrap.append(emptyState({
        icon: "zap",
        title: "模板未定义控制模板",
        description: "该设备模板没有可执行的控制动作。",
        testId: "control-empty",
        className: "el-devices-control-empty",
      }));
      for (const child of wrap.children) child.style.flex = "none";
      panel.append(wrap);
      refs.controls = { preRefs: new Map(), summaries: new Map(), submitButtons: new Map(), queryPanels: new Map() };
      renderExecStatus();
      return;
    }
    if (!state.controlId || !controls.some((item) => item.id === state.controlId)) {
      state.controlId = controls[0].id;
    }

    const list = el("div", { class: "el-vstack el-gap-8" });
    const preRefs = new Map();
    const summaries = new Map();
    const submitButtons = new Map();
    const queryPanels = new Map();

    for (const control of controls) {
      const active = control.id === state.controlId;
      const card = el("section", {
        class: active ? "el-devices-control-card is-active" : "el-devices-control-card",
        "aria-label": control.name,
      });
      const summaryWrap = el("span");
      summaryWrap.append(controlSummaryBadge(control));
      summaries.set(control.id, summaryWrap);
      const headBtn = el(
        "button",
        {
          class: "el-panel-head el-devices-control-head",
          type: "button",
          testId: `control-select-${control.id}`,
          ariaExpanded: active ? "true" : "false",
          onClick: () => {
            if (state.controlId === control.id) return;
            state.controlId = control.id;
            renderControlTab(panel, state.device);
            const next = panel.querySelector(`[data-testid="control-select-${control.id}"]`);
            focusNode(next);
          },
        },
        fixedIcon("zap", 15),
        el("span", { class: "el-devices-control-heading el-vstack el-gap-2", style: { flex: "1 1 auto", minWidth: "0" } },
          el("span", { class: "el-devices-control-title" }, control.name),
          el("span", { class: "el-caption el-muted el-devices-control-desc" }, control.description || "—"),
        ),
        summaryWrap,
        fixedIcon(active ? "chevron-up" : "chevron-down", 15),
      );
      card.append(headBtn);

      const preList = el("div", { class: "el-devices-preconditions el-vstack el-gap-4" });
      const conditionRefs = [];
      (control.preconditions || []).forEach((precondition, index) => {
        const entry = preconditionRow(control, precondition, index);
        conditionRefs.push(entry);
        preList.append(entry.row);
      });
      if (conditionRefs.length === 0) {
        preList.append(el("div", { class: "el-caption el-muted" }, "该控制没有前置条件。"));
      }
      card.append(preList);
      preRefs.set(control.id, conditionRefs);

      if (active) {
        const values = controlParamValues(control);
        const form = el("div", { class: "el-form-grid el-devices-control-form", testId: `control-form-${control.id}` });
        if ((control.params || []).length === 0) {
          form.append(el("div", { class: "el-caption el-muted" }, "该控制无参数，可直接提交。"));
        }
        for (const def of control.params || []) {
          let controlNode;
          if (def.type === "bool") {
            controlNode = select({
              options: [{ value: "true", label: "true" }, { value: "false", label: "false" }],
              value: values[def.name] ? "true" : "false",
              testId: `control-param-${control.id}-${def.name}`,
              onChange: (value) => { values[def.name] = value === "true"; },
            });
          } else if (def.type === "string") {
            controlNode = input({
              value: values[def.name] === undefined ? "" : String(values[def.name]),
              testId: `control-param-${control.id}-${def.name}`,
              onInput: (value) => { values[def.name] = value; },
            });
          } else {
            controlNode = input({
              type: "number",
              value: values[def.name] === undefined ? "" : String(values[def.name]),
              min: def.min,
              max: def.max,
              step: def.type === "uint16" || def.type === "int16" ? 1 : "any",
              mono: true,
              testId: `control-param-${control.id}-${def.name}`,
              onInput: (value) => { values[def.name] = value; },
            });
          }
          const hints = [];
          if (def.required) hints.push("必填");
          if (def.min !== undefined) hints.push(`≥ ${def.min}`);
          if (def.max !== undefined) hints.push(`≤ ${def.max}`);
          if (def.default !== undefined) hints.push(`默认 ${def.default}`);
          form.append(field(
            `${def.label || def.name}${def.required ? " *" : ""}`,
            controlNode,
            { hint: hints.join(" · ") || undefined },
          ));
        }
        const submitBtn = button(control.show_as_query ? control.name : "提交控制", {
          icon: control.show_as_query ? "search" : "zap",
          variant: "primary",
          testId: "control-submit",
          disabled: coreOffline() || device.health === "offline" || device.health === "disabled",
          title: coreOffline()
            ? "核心离线，控制下发已禁用"
            : device.health === "offline" || device.health === "disabled"
              ? "设备离线或已停用，无法下发控制"
              : "提交控制执行（可能已送达设备，禁止自动重试）",
          onClick: () => { void submitControl(control, submitBtn); },
        });
        submitButtons.set(control.id, submitBtn);
        const actions = el(
          "div",
          { class: "el-devices-control-form-actions el-hstack el-wrap el-gap-8" },
          submitBtn,
          control.show_as_query ? null : el("span", { class: "el-caption el-muted" }, "控制下发会强制记录审计；unknown_timeout 时不得自动重试。"),
        );
        form.append(actions);
        card.append(form);
        if (control.show_as_query) {
          const queryPanel = el("div", {
            class: "el-devices-query-result",
            "aria-live": "polite",
            testId: `device-query-result-${control.id}`,
          });
          queryPanels.set(control.id, queryPanel);
          card.append(queryPanel);
        }
      }

      if ((control.steps || []).length > 0) {
        const details = el("details", { class: "el-devices-control-steps" });
        details.append(el("summary", null, `步骤序列（${control.steps.length}）`));
        const stepList = el("ol", { class: "el-devices-step-preview" });
        for (const step of control.steps) {
          stepList.append(el(
            "li",
            null,
            `${STEP_TYPE_LABELS[step.type] || step.type} · ${step.summary || step.id}`,
          ));
        }
        details.append(stepList);
        if ((control.cleanup_steps || []).length > 0) {
          const cleanup = el("div", { class: "el-caption el-muted" },
            `失败清理：${control.cleanup_steps.map((step) => STEP_TYPE_LABELS[step.type] || step.type).join(" → ")}`);
          details.append(cleanup);
        }
        card.append(details);
      }

      list.append(card);
    }

    wrap.append(list);
    for (const child of wrap.children) child.style.flex = "none";
    panel.append(wrap);
    refs.controls = { preRefs, summaries, submitButtons, queryPanels };
    updateControlsLive(device);
    renderExecStatus();
  }

  async function submitControl(control, submitBtn) {
    if (destroyed || !state.device) return;
    if (coreOffline()) {
      toast("核心服务离线，控制下发已禁用。", { tone: "danger", title: "控制未提交" });
      return;
    }
    const collected = collectControlParams(control);
    if (!collected.ok) {
      toast(collected.message, { tone: "warning", title: "参数校验失败" });
      return;
    }
    const deviceId = state.device.id;
    const key = queryKey(deviceId, control.id);
    if (control.show_as_query) {
      const pending = state.queryFeedback.get(key)?.pending;
      const executing = state.latestExec?.device_id === deviceId && !terminalStatus(state.latestExec.status);
      if (pending || (executing && controlPollExecId)) return;
      state.queryFeedback.set(key, { pending: true });
      renderExecStatus();
    }
    setBusy(submitBtn, true);
    try {
      const record = await dataClient.devices.executeControl({
        deviceId,
        controlTemplateId: control.id,
        params: collected.params,
        source: "api",
      });
      if (control.show_as_query) {
        state.queryFeedback.delete(key);
        if (record.status === "succeeded" && queryReadSteps(record).length) state.queryResults.set(key, record);
      }
      if (!alive() || state.device?.id !== deviceId) return;
      state.latestExec = record;
      state.execSource = "live";
      controlPollAttempts = 0;
      if (refs.execPanel) renderExecStatus();
      if (record.status === "rejected") {
        toast(record.error_message || "控制被拒绝", { tone: "danger", title: "控制未执行" });
        if (record.error_code === "PRECONDITION_FAILED") {
          // 前置条件被拒绝时刷新实时前置状态。
          scheduleLiveRefresh(80);
        }
      } else {
        if (!control.show_as_query) {
          toast(`控制「${control.name}」已受理，执行状态实时推进中。`, { tone: "info", title: "控制执行" });
        }
        startControlPolling(record.exec_id);
      }
    } catch (error) {
      if (control.show_as_query) {
        state.queryFeedback.set(key, { error: error?.message || "查询提交失败" });
        if (state.device?.id === deviceId) renderExecStatus();
      }
      console.warn("[devices] 控制下发失败", error);
      if (error && error.code === "STORAGE_UNAVAILABLE") {
        toast(`${error.message || "控制审计无法落盘"}（503 STORAGE_UNAVAILABLE）`, {
          tone: "danger",
          title: "存储降级",
        });
      } else {
        const title = error && error.code === "CORE_OFFLINE"
          ? "核心离线"
          : error && error.code === "DEVICE_OFFLINE"
            ? "设备离线"
            : "控制未执行";
        toastError(error, "控制下发失败", title);
      }
    } finally {
      if (submitBtn && submitBtn.isConnected) setBusy(submitBtn, false);
      if (state.device?.id === deviceId) updateControlsLive(state.device);
    }
  }

  function renderExecStatus() {
    const panel = refs.execPanel;
    if (!panel || !panel.isConnected) return;
    for (const [controlId, root] of refs.controls?.queryPanels || []) {
      renderQueryResult(root, state.deviceId, controlId);
    }
    panel.replaceChildren();
    const exec = state.latestExec;
    if (exec && exec.status) {
      panel.setAttribute("data-status", exec.status);
      if (exec.exec_id) panel.setAttribute("data-exec-id", exec.exec_id);
    } else {
      panel.setAttribute("data-status", "idle");
    }
    const heading = el(
      "div",
      { class: "el-devices-exec-head el-hstack el-wrap el-gap-8" },
      el("h3", { class: "el-devices-exec-title" }, "控制执行状态"),
      exec ? controlBadge(exec.status) : badge("尚未提交", "neutral", { icon: "clock" }),
      exec ? badge(state.execSource === "live" ? "本次提交" : "最近执行记录", "neutral") : null,
      exec && exec.exec_id ? el("span", { class: "el-caption el-muted el-mono" }, exec.exec_id) : null,
    );
    panel.append(heading);
    if (!exec) {
      panel.append(el(
        "div",
        { class: "el-caption el-muted el-devices-exec-empty" },
        "选择控制模板、填写参数并提交后，将在此展示 accepted → running → succeeded / failed / unknown_timeout 的实时推进与步骤明细。",
      ));
      return;
    }
    if (exec.status === "unknown_timeout") {
      panel.append(buildNotice(
        "danger",
        "可能已送达设备，禁止自动重试。请人工核验设备实际状态后，再决定是否重新下发。",
        { testId: "control-exec-unknown-warning" },
      ));
    }
    if (exec.error_message) {
      const errorTone = exec.status === "rejected" || exec.status === "failed" ? "danger" : "warning";
      panel.append(buildNotice(errorTone, `[${exec.error_code || "ERROR"}] ${exec.error_message}`));
    }
    const meta = el(
      "div",
      { class: "el-devices-exec-meta el-caption el-muted" },
      `${exec.control_name || exec.control_template_id || "—"} · 来源 ${exec.source || "—"} · 创建 ${exec.created_at ? fmtDateTime(exec.created_at) : "—"}` +
      (exec.finished_at ? ` · 完成 ${fmtDateTime(exec.finished_at)}` : ""),
    );
    panel.append(meta);
    if (exec.params && Object.keys(exec.params).length > 0) {
      const paramsText = Object.entries(exec.params)
        .map(([key, value]) => `${key}=${fmtValue(value)}`)
        .join(" · ");
      panel.append(el("div", { class: "el-caption el-muted" }, `参数：${paramsText}`));
    }

    const steps = Array.isArray(exec.steps) ? exec.steps : [];
    if (steps.length === 0) {
      panel.append(el("div", { class: "el-caption el-muted" }, "本次执行没有步骤明细。"));
      return;
    }
    const list = el("ol", { class: "el-devices-exec-steps" });
    for (const step of steps) {
      const item = el("li", {
        class: "el-devices-exec-step",
        testId: `control-exec-step-${step.step_id}`,
        "data-status": step.status || "pending",
      });
      const stepHead = el(
        "div",
        { class: "el-devices-exec-step-head el-hstack el-wrap el-gap-8" },
        el("span", { class: "el-devices-exec-step-index el-mono" }, pad2(steps.indexOf(step) + 1)),
        el("span", { class: "el-devices-exec-step-type" }, STEP_TYPE_LABELS[step.type] || step.type || "步骤"),
        stepStatusBadge(step.status),
        el("span", { class: "el-caption el-muted el-mono" }, step.step_id || ""),
      );
      item.append(stepHead);
      const times = [];
      if (step.started_at) times.push(`开始 ${fmtTime(step.started_at)}`);
      if (step.finished_at) times.push(`结束 ${fmtTime(step.finished_at)}`);
      if (times.length > 0) item.append(el("div", { class: "el-caption el-muted el-mono" }, times.join(" · ")));
      if (step.raw_tx_hex) {
        item.append(el("div", { class: "el-devices-hex-row" },
          el("span", { class: "el-caption el-muted" }, "TX"),
          el("code", { class: "el-devices-hex el-mono" }, step.raw_tx_hex),
        ));
      }
      if (step.raw_rx_hex) {
        item.append(el("div", { class: "el-devices-hex-row" },
          el("span", { class: "el-caption el-muted" }, "RX"),
          el("code", { class: "el-devices-hex el-mono" }, step.raw_rx_hex),
        ));
      }
      if (step.error) {
        item.append(el("div", { class: "el-devices-step-error", style: { color: "var(--godesk-danger)" } }, step.error));
        for (const field of step.read_fields || []) {
          item.append(el("div", { class: "el-caption el-muted" },
            `${field.name || field.id} · ${field.error || fmtValue(field.value)}`));
        }
      }
      list.append(item);
    }
    panel.append(list);
    if (exec.cleanup_error) {
      panel.append(buildNotice("warning", `清理步骤错误：${exec.cleanup_error}`, { testId: "control-exec-cleanup-error" }));
    }
  }

  function terminalStatus(status) {
    return status === "succeeded" || status === "failed" || status === "unknown_timeout" || status === "rejected";
  }

  function stopControlPolling() {
    if (controlPollTimer) {
      clearTimeout(controlPollTimer);
      controlPollTimer = null;
    }
    controlPollExecId = null;
    controlPollAttempts = 0;
  }

  function pauseQueryPolling() {
    const latest = state.latestExec;
    if (!latest || !currentDeviceControl(latest.control_template_id)?.show_as_query) return;
    state.queryFeedback.set(queryKey(latest.device_id, latest.control_template_id), {
      error: "暂未取得查询状态，请在控制审计中查看最终结果。",
    });
    if (state.device) updateControlsLive(state.device);
    renderExecStatus();
  }

  function startControlPolling(execId) {
    stopControlPolling();
    if (!execId) return;
    controlPollExecId = execId;
    controlPollAttempts = 0;
    if (state.device) updateControlsLive(state.device);
    const poll = async () => {
      if (destroyed || controlPollExecId !== execId) return;
      try {
        const control = await dataClient.devices.getControlStatus(execId);
        if (destroyed || controlPollExecId !== execId) return;
        if (!state.device || (control.device_id && control.device_id !== state.device.id)) {
          stopControlPolling();
          return;
        }
        state.latestExec = control;
        state.execSource = "live";
        if (terminalStatus(control.status)) {
          if (control.status === "succeeded" && queryReadSteps(control).length) {
            state.queryResults.set(queryKey(control.device_id, control.control_template_id), control);
          }
          stopControlPolling();
          updateControlsLive(state.device);
          if (control.status === "unknown_timeout") {
            if (!state.audits.some((item) => item.exec_id === control.exec_id)) {
              state.audits = [control, ...state.audits];
            }
            toast("控制结果未知：可能已送达设备，禁止自动重试。", {
              tone: "warning",
              title: "unknown_timeout",
              duration: 10000,
            });
          } else if (control.status === "succeeded") {
            toast("控制执行成功。", { tone: "success", title: "控制完成" });
          } else if (control.status === "failed") {
            toast(control.error_message || "控制执行失败。", { tone: "danger", title: "控制失败" });
          } else if (control.status === "rejected") {
            toast(control.error_message || "控制被拒绝。", { tone: "danger", title: "控制未执行" });
          }
          if (refs.execPanel && refs.execPanel.isConnected) renderExecStatus();
          if (state.pointKey) renderInspectorSafe();
          scheduleLiveRefresh(120);
          return;
        }
        if (refs.execPanel && refs.execPanel.isConnected) renderExecStatus();
        controlPollAttempts += 1;
        if (controlPollAttempts < 80) {
          controlPollTimer = setTimeout(poll, 700);
        } else {
          stopControlPolling();
          pauseQueryPolling();
          toast("控制状态轮询已达到上限，请稍后在控制审计中查看最终结果。", {
            tone: "warning",
            title: "轮询暂停",
          });
        }
      } catch (error) {
        console.warn("[devices] 控制状态轮询失败", error);
        controlPollAttempts += 1;
        if (controlPollAttempts < 5) controlPollTimer = setTimeout(poll, 800);
        else {
          stopControlPolling();
          pauseQueryPolling();
        }
      }
    };
    controlPollTimer = setTimeout(poll, 420);
  }

  async function refreshControlsLive() {
    if (destroyed || !state.device || state.tab !== "control" || !refs.controls) return;
    if (tickControlsBusy) return;
    tickControlsBusy = true;
    const deviceId = state.device.id;
    try {
      const detail = await dataClient.devices.getDeviceDetail(deviceId);
      if (!alive() || !state.device || state.device.id !== deviceId) return;
      state.device = detail;
      state.pointsAll = Array.isArray(detail.points) ? detail.points : state.pointsAll;
      updateDeviceHeader(detail);
      updateControlsLive(detail);
      if (refs.execPanel) renderExecStatus();
      renderInspectorSafe();
    } catch (error) {
      console.warn("[devices] 控制前置条件刷新失败", error);
    } finally {
      tickControlsBusy = false;
    }
  }

  function updateControlsLive(detail) {
    if (!detail || !refs.controls) return;
    for (const control of detail.controls || []) {
      const entries = refs.controls.preRefs.get(control.id);
      if (entries) {
        (control.preconditions || []).forEach((precondition, index) => {
          if (entries[index]) updatePreconditionRow(entries[index], precondition);
        });
      }
      const summaryWrap = refs.controls.summaries.get(control.id);
      if (summaryWrap) summaryWrap.replaceChildren(controlSummaryBadge(control));
      const submitBtn = refs.controls.submitButtons.get(control.id);
      if (submitBtn) {
        const pendingQuery = control.show_as_query &&
          (state.queryFeedback.get(queryKey(detail.id, control.id))?.pending || Boolean(controlPollExecId));
        submitBtn.disabled = coreOffline() || detail.health === "offline" || detail.health === "disabled" || Boolean(pendingQuery);
      }
    }
  }

  /* ------------------------------- 检查器 ------------------------------- */

  function setInspectorContent(nodes) {
    const body = refs.inspectorBody;
    const list = (Array.isArray(nodes) ? nodes : [nodes]).filter(Boolean);
    body.replaceChildren(...list);
    for (const child of body.children) {
      child.style.flex = "none";
      if (!child.style.minWidth) child.style.minWidth = "0";
    }
  }

  function renderInspector() {
    if (!refs.inspectorBody) return;
    refs.inspectorBadges.replaceChildren();
    const body = refs.inspectorBody;
    if (!state.topology) {
      refs.inspectorTitle.textContent = "属性检查器";
      refs.inspectorSub.textContent = "正在加载…";
      body.replaceChildren(loadingState("加载属性…"));
      return;
    }
    if (state.pointKey && state.point && state.device) {
      refs.inspectorTitle.textContent = state.point.name;
      refs.inspectorSub.textContent = `${state.point.key} · ${state.point.task_name || "测点"}`;
      refs.inspectorBadges.append(...[
        qualityBadge(state.point.quality),
        state.point.is_64bit ? badge("64 位", "info", { icon: "shield" }) : null,
        state.point.is_virtual ? badge("虚拟点", "neutral", { icon: "git-compare" }) : null,
      ].filter(Boolean));
      setInspectorContent(renderPointInspector(state.point, state.device));
      return;
    }
    if (state.deviceId && state.device) {
      refs.inspectorTitle.textContent = state.device.name;
      refs.inspectorSub.textContent = `${state.device.id} · ${state.device.channel_name || state.device.channel_id} / Slave #${state.device.slave_id}`;
      refs.inspectorBadges.append(healthBadge(state.device.health));
      setInspectorContent(renderDeviceInspector(state.device, currentChannel()));
      return;
    }
    if (state.channelId) {
      const channel = currentChannel();
      if (channel) {
        refs.inspectorTitle.textContent = channel.name;
        refs.inspectorSub.textContent = `${channel.id} · ${modeLabel(channel.mode)} · ${channelLinkSummary(channel)}`;
        refs.inspectorBadges.append(channelStatusBadge(channel), channelEnableBadge(channel.enabled));
        setInspectorContent(renderChannelInspector(channel));
        return;
      }
    }
    refs.inspectorTitle.textContent = "属性检查器";
    refs.inspectorSub.textContent = "未选择对象";
    body.replaceChildren(emptyState({
      icon: "panel-right",
      title: "未选择对象",
      description: "从左侧选择通道或设备，或点击测点行查看解码链与最后有效值。",
      testId: "inspector-empty",
      className: "el-devices-inspector-empty",
    }));
  }

  function renderInspectorSafe() {
    if (!refs.inspectorBody) return;
    const bodyFocus = refs.inspectorBody.contains(typeof document !== "undefined" ? document.activeElement : null);
    if (bodyFocus && !state.pointKey) return;
    const scrollTop = refs.inspectorBody.scrollTop;
    renderInspector();
    refs.inspectorBody.scrollTop = scrollTop;
  }

  /**
   * 检查器紧凑字段：label 左 / 控件右（容器足够宽时由容器查询切成两列），
   * 帮助文本收进 label 旁的 ⓘ tooltip；input 仍通过 aria-describedby 关联说明。
   * 校验错误节点保持常显（本函数只处理 hint，不隐藏 error）。
   */
  function compactInspectorField(label, control, opts = {}) {
    compactFieldSeq += 1;
    if (control && !control.id) control.id = `el-inspector-field-${compactFieldSeq}`;
    const root = el("div", { class: "el-field el-field--compact" });
    const labelNode = el("label", { class: "el-field-label", for: control ? control.id : undefined, title: opts.title });
    if (typeof Node !== "undefined" && label instanceof Node) labelNode.append(label);
    else labelNode.append(document.createTextNode(String(label)));
    if (opts.required) {
      labelNode.append(el("span", { class: "el-field-required", "aria-hidden": "true" }, "*"));
      if (control) {
        control.setAttribute("aria-required", "true");
        if ("required" in control) control.required = true;
      }
    }
    const heading = el("div", { class: "el-field-heading" }, labelNode);
    if (opts.hint) {
      const help = helpTip(opts.hint, typeof label === "string" ? label : "字段说明");
      const tip = help.querySelector(".el-help-tip");
      if (tip && tip.id && control) control.setAttribute("aria-describedby", tip.id);
      positionInspectorHelpTip(help);
      heading.append(help);
    }
    root.append(heading);
    if (control) root.append(control);
    return root;
  }

  /** helpTip 的浮层为 position:fixed 且无定位逻辑，这里按触发器位置摆放，避免被检查器滚动容器裁剪。 */
  function positionInspectorHelpTip(help) {
    const trigger = help.querySelector(".el-help-trigger");
    const tip = help.querySelector(".el-help-tip");
    if (!trigger || !tip) return;
    const place = () => {
      if (tip.hidden) return;
      const rect = trigger.getBoundingClientRect();
      const margin = 8;
      const width = Math.min(300, Math.max(160, window.innerWidth - margin * 2));
      tip.style.maxWidth = `${width}px`;
      const left = Math.max(margin, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - margin));
      const height = tip.offsetHeight || 48;
      const below = rect.bottom + 6;
      const above = rect.top - height - 6;
      const top = below + height > window.innerHeight - margin && above > margin ? above : below;
      tip.style.left = `${Math.round(left)}px`;
      tip.style.top = `${Math.round(top)}px`;
    };
    for (const type of ["mouseenter", "focus", "click"]) {
      trigger.addEventListener(type, () => {
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(place);
        else place();
      });
    }
  }

  function buildNumberField(options) {
    const channel = options.channel;
    const key = options.key;
    const label = options.label;
    const currentValue = Number(channel.timing && channel.timing[key]);
    const control = input({
      type: "number",
      value: String(Number.isFinite(currentValue) ? currentValue : ""),
      min: options.min,
      max: options.max,
      step: options.step || 1,
      mono: true,
      disabled: coreOffline(),
      testId: options.testId,
      ariaLabel: label,
      onInput: () => {
        debounceInput(`timing:${channel.id}:${key}`, () => commit(), 500);
      },
      onChange: () => {
        cancelInputTimer(`timing:${channel.id}:${key}`);
        commit();
      },
      onKeydown: (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          cancelInputTimer(`timing:${channel.id}:${key}`);
          commit();
        } else if (event.key === "Escape") {
          event.preventDefault();
          control.value = String(Number(channel.timing && channel.timing[key]) || "");
          control.blur();
        }
      },
    });

    function commit() {
      if (destroyed || coreOffline()) {
        control.value = String(Number(channel.timing && channel.timing[key]) || "");
        if (coreOffline()) toast("核心服务离线，时序参数不能写入草稿。", { tone: "danger", title: "写操作被禁用" });
        return;
      }
      const raw = String(control.value || "").trim();
      const value = Number(raw);
      if (raw === "" || !Number.isFinite(value) || !Number.isInteger(value) || value < options.min || value > options.max) {
        toast(`${label} 需为 ${options.min}–${options.max} 的整数。`, { tone: "warning", title: "输入无效" });
        control.value = String(Number(channel.timing && channel.timing[key]) || "");
        return;
      }
      const previous = Number(channel.timing && channel.timing[key]);
      if (Number.isFinite(previous) && value === previous) return;
      void (async () => {
        try {
          await dataClient.config.updateDraft(`channels.${channel.id}.timing.${key}`, value);
          if (!alive()) return;
          channel.timing[key] = value;
          toast(`草稿已更新：${label} = ${fmtInt(value)} ms`, { tone: "info", title: "草稿已更新" });
          ctx.refreshShell();
          scheduleLiveRefresh(80);
        } catch (error) {
          console.warn("[devices] 通道时序写入失败", error);
          control.value = String(Number(channel.timing && channel.timing[key]) || "");
          toastError(error, "通道时序写入失败", "草稿写入失败");
        }
      })();
    }

    return compactInspectorField(label, control, {
      hint: options.hint,
      required: true,
      title: options.key,
    });
  }

  function buildTimingForm(channel) {
    return el(
      "div",
      { class: "el-vstack el-gap-8" },
      buildNumberField({
        channel,
        key: "inter_tx_gap_ms",
        label: "帧间隔",
        min: 0,
        max: 10000,
        testId: "inspector-inter-tx-gap",
        hint: "inter_tx_gap_ms · 0–10000 ms；RTU 总线相邻帧静默间隔。",
      }),
      buildNumberField({
        channel,
        key: "read_timeout_ms",
        label: "读超时",
        min: 1,
        max: 60000,
        testId: "inspector-read-timeout",
        hint: "read_timeout_ms · 必须为正数；建议小于离线探测间隔。",
      }),
      buildNumberField({
        channel,
        key: "read_retries",
        label: "读重试",
        min: 0,
        max: 5,
        testId: "inspector-read-retries",
        hint: "read_retries · 0–5；超时后的额外重试次数。",
      }),
      buildNumberField({
        channel,
        key: "offline_fail_threshold",
        label: "离线阈值",
        min: 1,
        max: 20,
        testId: "inspector-offline-fail-threshold",
        hint: "offline_fail_threshold · 1–20；连续失败达到阈值后标记离线。",
      }),
      buildNumberField({
        channel,
        key: "offline_probe_interval_ms",
        label: "离线探测间隔",
        min: 500,
        max: 300000,
        testId: "inspector-offline-probe-interval",
        hint: "offline_probe_interval_ms · ≥ 500 ms；离线设备的降频探测间隔。",
      }),
      buildNumberField({
        channel,
        key: "reconnect_backoff_min_ms",
        label: "最小重连退避",
        min: 100,
        max: 600000,
        testId: "inspector-backoff-min",
        hint: "reconnect_backoff_min_ms · ≥ 100 ms；指数退避下限。",
      }),
      buildNumberField({
        channel,
        key: "reconnect_backoff_max_ms",
        label: "最大重连退避",
        min: 100,
        max: 3600000,
        testId: "inspector-backoff-max",
        hint: "reconnect_backoff_max_ms · 需 ≥ 最小退避；指数退避上限。",
      }),
      el("div", { class: "el-caption el-muted" },
        "校验约束：inter_tx_gap_ms 0–10000；read_timeout_ms > 0；read_retries 0–5；offline_probe_interval_ms ≥ 500；退避上限需不小于下限。以上修改仅写入草稿。"),
      coreOffline()
        ? buildNotice("danger", "核心离线：时序参数输入已禁用，仅展示最后已知值。")
        : null,
    );
  }

  function renderChannelInspector(channel) {
    const serial = channel.serial || null;
    const network = channel.network || null;
    const linkPairs = [
      { label: "通道 ID", value: channel.id, mono: true },
      { label: "传输模式", value: modeLabel(channel.mode) },
      { label: "调度状态", value: channelStatusBadge(channel) },
      { label: "设备 / 在线", value: `${channel.device_count} / ${channel.online_count}`, mono: true },
      { label: "成功率", value: fmtPercent(channel.success_rate), mono: true },
      { label: "P95 耗时", value: channel.p95_ms ? `${fmtInt(channel.p95_ms)} ms` : "—", mono: true },
    ];
    if (serial) {
      linkPairs.push(
        { label: "串口设备", value: serial.device || "—", mono: true },
        { label: "波特率 / 校验", value: `${fmtInt(serial.baud_rate)} · ${serial.data_bits || 8}${serial.parity || "N"}${serial.stop_bits || 1}`, mono: true },
      );
    }
    if (network) {
      linkPairs.push(
        { label: "主机 / 端口", value: `${network.host || "—"}:${network.port || "—"}`, mono: true },
        { label: "连接超时", value: network.connect_timeout_ms ? `${fmtInt(network.connect_timeout_ms)} ms` : "—", mono: true },
      );
    }
    linkPairs.push({ label: "最近错误", value: channel.last_error || "无", tone: channel.last_error ? "warning" : null });

    return [
      kvList(linkPairs),
      section("时序预算", buildTimingForm(channel), { className: "is-flush", description: "修改写入草稿，发布后热更新通道。" }),
      buildNotice("info", "时序预算按“草稿 → 校验 → 发布”生效；核心离线时不可写入。"),
    ];
  }

  function checkUpgrade(device) {
    void (async () => {
      if (coreOffline()) {
        toast("核心服务离线，模板升级检查暂不可用。", { tone: "warning", title: "离线只读" });
        return;
      }
      let templates = state.templates;
      if (!state.templatesLoaded) {
        try {
          templates = await dataClient.templates.listTemplates();
          if (!alive()) return;
          state.templates = templates;
          state.templatesLoaded = true;
        } catch (error) {
          console.warn("[devices] 模板列表加载失败", error);
          toastError(error, "模板列表加载失败", "升级检查");
          return;
        }
      }
      const versions = templates
        .filter((item) => item.id === device.template_id)
        .map((item) => item.version)
        .sort(compareVersions);
      if (versions.length === 0) {
        toast("未在模板库中找到该模板，无法检查升级。", { tone: "warning", title: "升级检查" });
        return;
      }
      const latest = versions[versions.length - 1];
      if (compareVersions(latest, device.template_version) > 0) {
        toast(`发现模板新版本 v${latest}（当前 v${device.template_version}）。升级需先创建/确认模板版本，再编辑设备草稿。`, {
          tone: "info",
          title: "模板升级检查",
          duration: 8000,
          action: {
            label: "打开设备模板",
            onClick: () => ctx.navigate(`#/templates?id=${encodeURIComponent(device.template_id)}&tab=overview`),
          },
        });
      } else {
        toast(`模板 ${device.template_id}@${device.template_version} 已是最新版本。`, {
          tone: "success",
          title: "模板升级检查",
        });
      }
    })();
  }

  function renderDeviceInspector(device, channel) {
    const timing = channel && channel.timing ? channel.timing : {};
    const taskCount = templateTaskCount(device);
    const versionValue = el(
      "span",
      { class: "el-hstack el-wrap el-gap-4" },
      el("span", { class: "el-mono" }, `v${device.template_version}`),
      button("检查升级", {
        icon: "refresh",
        size: "sm",
        variant: "ghost",
        testId: "device-upgrade-check",
        onClick: () => { checkUpgrade(device); },
      }),
    );
    const info = kvList([
      { label: "设备 ID", value: device.id, mono: true },
      { label: "所属通道", value: device.channel_name || device.channel_id },
      { label: "Slave ID", value: `#${device.slave_id}`, mono: true },
      { label: "模板", value: device.template_id, mono: true },
      { label: "模板版本", value: versionValue },
      { label: "任务", value: taskCount === null ? "—" : `${taskCount} 项`, mono: true },
      { label: "启用", value: device.enabled ? "已启用" : "已停用", tone: device.enabled ? "success" : "warning" },
    ]);
    const healthPairs = [
      { label: "健康状态", value: healthBadge(device.health) },
      { label: "连续失败", value: String(Number(device.fail_count) || 0), mono: true },
      { label: "成功率", value: fmtPercent(device.success_rate), mono: true },
      { label: "最后成功", value: device.last_success_at ? fmtDateTime(device.last_success_at) : "—", mono: true },
      { label: "最后错误", value: device.last_error || "无", tone: device.last_error ? "warning" : null },
    ];
    const stateMachine = el(
      "div",
      { class: "el-devices-health-explain el-caption el-muted" },
      `状态机：probing（手动/自动探测）→ online；连续失败达到阈值（当前 ${fmtInt(timing.offline_fail_threshold || 3)} 次）→ offline，并按 ${fmtInt(timing.offline_probe_interval_ms || 5000)} ms 降频探测；设备停用直接进入 disabled。`,
    );
    const overridePairs = [];
    const overrides = device.overrides || {};
    for (const [key, value] of Object.entries(overrides.params || {})) {
      overridePairs.push({ label: key, value: fmtValue(value), mono: true });
    }
    for (const [taskId, interval] of Object.entries(overrides.task_intervals_ms || {})) {
      overridePairs.push({ label: `周期 ${taskId}`, value: interval === null ? "—" : `${fmtInt(interval)} ms`, mono: true });
    }
    const overrideNode = overridePairs.length > 0
      ? kvList(overridePairs)
      : el("div", { class: "el-caption el-muted" }, "无实例覆盖，全部使用模板默认值。");
    return [
      info,
      section("健康状态", [kvList(healthPairs), stateMachine], { className: "is-flush" }),
      section("参数覆盖", overrideNode, { className: "is-flush" }),
      coreOffline()
        ? buildNotice("danger", "核心离线：当前为最后已知健康状态，写操作已暂停。")
        : null,
    ];
  }

  function chainStep(label, value, sub) {
    const node = el(
      "div",
      { class: "el-devices-chain-step" },
      el("span", { class: "el-devices-chain-label" }, label),
      el("span", { class: "el-devices-chain-value el-mono" }, value),
      sub ? el("span", { class: "el-devices-chain-sub el-caption el-muted" }, sub) : null,
    );
    node.style.display = "flex";
    node.style.flexDirection = "column";
    node.style.gap = "2px";
    node.style.flex = "1 1 118px";
    node.style.minWidth = "0";
    node.style.padding = "6px 8px";
    node.style.border = "1px solid var(--el-border-soft)";
    node.style.borderRadius = "var(--el-radius-control)";
    node.style.background = "var(--godesk-subtle)";
    return node;
  }

  function buildDecodeChain(point) {
    const raw = rawHexInfo(point);
    const steps = [];
    steps.push(chainStep(
      "Raw 寄存器",
      point.is_virtual ? "—" : rawText(point),
      point.is_virtual ? point.expression || "表达式计算" : (raw.hex ? `Hex ${raw.hex}${raw.words ? ` · 字 ${raw.words}` : ""}` : raw.note || ""),
    ));
    steps.push(chainStep(
      "字节序 / 解码",
      point.is_virtual ? "表达式" : `${point.byte_order} → 规范大端`,
      point.data_type === "string" ? "字符串按 UTF-8 解码" : `数据类型 ${point.data_type}`,
    ));
    const formula = point.formula ? ` · 公式 ${point.formula}` : "";
    steps.push(chainStep(
      "变换 scale / offset",
      `× ${factorText(point.scale)} + ${factorText(point.offset)}`,
      formula.trim() || "工程值 = raw × scale + offset",
    ));
    steps.push(chainStep(
      "工程值",
      `${pointValueText(point)}${point.unit ? ` ${point.unit}` : ""}`,
      point.is_64bit ? "64 位精确字符串，未经浮点转换" : "",
    ));
    steps.push(chainStep(
      "有效范围",
      point.min_valid === null && point.max_valid === null
        ? "未限定"
        : `${point.min_valid === null ? "−∞" : fmtValue(point.min_valid)} … ${point.max_valid === null ? "+∞" : fmtValue(point.max_valid)}`,
      point.quality !== "good" ? "当前质量非 good，读数不可信" : "",
    ));
    const chain = el("div", { class: "el-devices-chain" });
    chain.style.display = "flex";
    chain.style.flexWrap = "wrap";
    chain.style.alignItems = "stretch";
    chain.style.gap = "6px";
    steps.forEach((step, index) => {
      if (index > 0) {
        const arrow = el("span", { class: "el-devices-chain-arrow", "aria-hidden": "true" }, fixedIcon("chevron-right", 14));
        arrow.style.display = "inline-flex";
        arrow.style.alignItems = "center";
        arrow.style.flex = "none";
        chain.append(arrow);
      }
      chain.append(step);
    });
    return chain;
  }

  function renderPointInspector(point, device) {
    const nodes = [];
    if (point.quality !== "good") {
      nodes.push(buildNotice(
        "warning",
        `当前质量 ${qualityBadge(point.quality).textContent || point.quality}，实时读数不可信；下方保留最后有效值（LastGoodValue）与采集时间，不会以坏值覆盖。`,
        { testId: "point-quality-warning" },
      ));
    }
    const livePairs = [
      { label: "当前值", value: `${pointValueText(point)}${point.unit ? ` ${point.unit}` : ""}`, mono: true },
      { label: "Raw", value: rawText(point), mono: true },
      { label: "采集时间", value: point.sampled_at ? `${fmtDateTime(point.sampled_at)}.${String(new Date(point.sampled_at).getMilliseconds()).padStart(3, "0")}` : "—", mono: true },
      { label: "最后有效值", value: `${lastGoodText(point)}${point.unit ? ` ${point.unit}` : ""}`, mono: true, tone: point.quality !== "good" ? "warning" : null },
      { label: "最后有效时间", value: point.last_good_at ? `${fmtDateTime(point.last_good_at)}.${String(new Date(point.last_good_at).getMilliseconds()).padStart(3, "0")}` : "—", mono: true },
    ];
    if (point.is_64bit) {
      livePairs.push({
        label: "64 位原始字符串",
        value: point.last_good_str || point.value_str || "—",
        mono: true,
        title: "LastGoodValue 精确十进制字符串，禁止 Number/float 转换",
      });
    }
    nodes.push(kvList(livePairs));

    const typePairs = [
      { label: "数据类型", value: `${point.data_type}${point.is_64bit ? " · 64 位" : ""}`, mono: true },
      { label: "字序", value: point.byte_order, mono: true },
      { label: "位偏移", value: point.bit_offset === null || point.bit_offset === undefined ? "—" : String(point.bit_offset), mono: true },
      { label: "任务", value: point.is_virtual ? "虚拟点 · 表达式" : `${point.task_name || "—"} (${point.task_id || "—"})` },
      { label: "历史策略", value: historyDetailText(point.history) },
      { label: "stale_after", value: point.stale_after_ms === null || point.stale_after_ms === undefined ? "未设置" : `${fmtInt(point.stale_after_ms)} ms（${fmtDuration(point.stale_after_ms)}）`, mono: true },
    ];
    if (point.is_virtual) {
      typePairs.push(
        { label: "表达式", value: point.expression || "—", mono: true },
        { label: "依赖测点", value: (point.depends_on || []).join(", ") || "—", mono: true },
      );
    }
    nodes.push(section("解码链", buildDecodeChain(point), {
      className: "is-flush",
      description: "Raw → byte_order → scale/offset/formula → 工程值 → 有效范围",
      testId: "point-decode-chain",
    }));
    nodes.push(section("数据类型与历史", kvList(typePairs), { className: "is-flush" }));

    const unknown = (state.audits || []).find((item) => item.status === "unknown_timeout");
    if (unknown) {
      nodes.push(buildNotice(
        "danger",
        `该设备存在 unknown_timeout 控制（${unknown.control_name || unknown.control_template_id} · ${unknown.exec_id}）。可能已送达设备，禁止自动重试；请人工核验物理状态。`,
        { testId: "point-unknown-timeout-warning" },
      ));
    }
    if (coreOffline()) {
      nodes.push(buildNotice("danger", "核心离线：检查器展示最后已知快照，测点值不会继续刷新。"));
    }
    return nodes;
  }

  /* ------------------------------- 数据事件 ------------------------------- */

  function scheduleLiveRefresh(delay = 90) {
    if (destroyed || reloadTimer) return;
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      if (!alive()) return;
      void loadAll({ full: false });
    }, delay);
  }

  function updateLiveWorkspace() {
    if (!state.topology) return;
    if (state.deviceId) {
      if (state.workspaceMode !== "device" || !refs.deviceHeader) {
        if (state.device) renderWorkspace();
        return;
      }
      if (!state.device) return;
      updateDeviceHeader(state.device);
      if (state.tab === "points" && refs.points) {
        if (!state.frozen) applyPointsData(state.device.points || []);
      } else if (state.tab === "tasks") {
        if (!focusInside(refs.tabPanel)) renderTabContent();
      } else if (state.tab === "control") {
        updateControlsLive(state.device);
        if (refs.execPanel) renderExecStatus();
      }
      return;
    }
    if (state.channelId) {
      if (state.workspaceMode !== "channel" || !refs.channelView) {
        renderWorkspace();
        return;
      }
      updateChannelHeaderLive(currentChannel());
      return;
    }
    if (state.workspaceMode !== "empty") renderWorkspace();
  }

  async function onTick() {
    if (destroyed) return;
    try {
      if (!state.device) return;
      if (state.tab === "points" && refs.points && !state.frozen) {
        await refreshPointValues();
      } else if (state.tab === "control" && refs.controls) {
        await refreshControlsLive();
      }
    } catch (error) {
      console.warn("[devices] tick 处理失败", error);
    }
  }

  function onHealthEvent() {
    if (destroyed) return;
    scheduleLiveRefresh(120);
  }

  function onDraftEvent(status) {
    if (destroyed) return;
    try {
      const paths = status && Array.isArray(status.changed_paths) ? status.changed_paths : [];
      if (paths.some((path) => String(path).startsWith("templates."))) {
        state.templatesLoaded = false;
      }
    } catch {
      /* 事件载荷异常不影响刷新 */
    }
    scheduleLiveRefresh(70);
  }

  function onControlEvent(payload) {
    if (destroyed || !payload) return;
    if (state.execSource === "live") return;
    if (payload.device_id === state.deviceId && state.tab === "control") {
      const current = state.latestExec;
      if (!current || Number(payload.created_at) > Number(current.created_at)) {
        state.latestExec = payload;
        state.execSource = "history";
        if (refs.execPanel) renderExecStatus();
      }
    }
  }

  function onScenarioEvent() {
    if (destroyed) return;
    stopControlPolling();
    state.topology = null;
    state.device = null;
    state.pointsAll = [];
    state.audits = [];
    state.latestExec = null;
    state.execSource = "history";
    state.controlId = null;
    state.controlParams = {};
    state.templates = [];
    state.templatesLoaded = false;
    state.queryResults.clear();
    state.queryFeedback.clear();
    state.channelId = null;
    state.deviceId = null;
    clearPointSelection();
    state.mobilePane = "tree";
    state.inspectorOpen = false;
    state.treeSignature = "";
    void loadAll({ initial: true, full: true, forceTemplates: true });
  }

  function onDocumentKeydown(event) {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (!state.inspectorOpen || state.bp === "xl") return;
    if (typeof document.querySelector === "function") {
      if (document.querySelector("dialog.el-modal[open]")) return;
      if (document.querySelector(".el-menu:not([hidden])")) return;
      if (document.querySelector(".el-drawer.is-open, .el-drawer[data-open=\"true\"]")) return;
    }
    event.preventDefault();
    closeInspector(true);
  }

  async function handleRefresh() {
    if (saveBusy) return;
    saveBusy = true;
    setBusy(refs.refreshBtn, true);
    try {
      await loadAll({ full: true, forceTemplates: true });
    } finally {
      saveBusy = false;
      if (refs.refreshBtn && refs.refreshBtn.isConnected) setBusy(refs.refreshBtn, false);
    }
  }

  /* ------------------------------- 新建/编辑模态 ------------------------------- */

  function formErrorNode(testId) {
    const node = el("div", { class: "el-field-error", role: "alert", hidden: true, testId });
    return node;
  }

  function setFormError(node, message) {
    if (!node) return;
    node.hidden = !message;
    node.textContent = message || "";
  }

  function openNewChannelModal() {
    if (destroyed) return;
    if (coreOffline()) {
      toast("核心服务离线，不能新建通信通道。", { tone: "danger", title: "写操作被禁用" });
      return;
    }
    const ids = new Set(((state.topology && state.topology.channels) || []).map((item) => item.id));
    const idInput = input({
      value: nextId("ch_new_", ids),
      testId: "new-channel-id",
      placeholder: "ch_new_1",
      required: true,
      ariaLabel: "通道 ID",
    });
    const nameInput = input({
      value: "新通信通道",
      testId: "new-channel-name",
      required: true,
      ariaLabel: "通道名称",
    });
    const modeSelect = select({
      options: [
        { value: "rtu", label: modeLabel("rtu") },
        { value: "tcp", label: modeLabel("tcp") },
        { value: "rtu_over_tcp", label: modeLabel("rtu_over_tcp") },
        { value: "rtu_over_udp", label: modeLabel("rtu_over_udp") },
      ],
      value: "rtu",
      testId: "new-channel-mode",
      ariaLabel: "传输模式",
      onChange: () => syncMode(),
    });
    const serialDevice = input({ value: "/dev/ttyS3", testId: "new-channel-serial-device", mono: true, ariaLabel: "串口设备" });
    const baudInput = input({ type: "number", value: "9600", min: 300, max: 4000000, step: 300, mono: true, testId: "new-channel-baud", ariaLabel: "波特率" });
    const dataBits = select({
      options: [{ value: "8", label: "8" }, { value: "7", label: "7" }],
      value: "8",
      testId: "new-channel-data-bits",
      ariaLabel: "数据位",
    });
    const parity = select({
      options: [{ value: "N", label: "N（无）" }, { value: "E", label: "E（偶）" }, { value: "O", label: "O（奇）" }],
      value: "N",
      testId: "new-channel-parity",
      ariaLabel: "校验位",
    });
    const stopBits = select({
      options: [{ value: "1", label: "1" }, { value: "2", label: "2" }],
      value: "1",
      testId: "new-channel-stop-bits",
      ariaLabel: "停止位",
    });
    const hostInput = input({ value: "192.168.10.50", testId: "new-channel-host", mono: true, ariaLabel: "主机地址" });
    const portInput = input({ type: "number", value: "502", min: 1, max: 65535, step: 1, mono: true, testId: "new-channel-port", ariaLabel: "端口" });

    const serialFields = el(
      "div",
      { class: "el-vstack el-gap-8", testId: "new-channel-serial" },
      field("串口设备", serialDevice, { required: true, hint: "例如 /dev/ttyS1" }),
      formGrid(
        field("波特率", baudInput, { required: true }),
        field("数据位", dataBits, { required: true }),
        field("校验位", parity, { required: true }),
        field("停止位", stopBits, { required: true }),
      ),
    );
    const networkFields = el(
      "div",
      { class: "el-vstack el-gap-8", testId: "new-channel-network", hidden: true },
      formGrid(
        field("主机 / IP", hostInput, { required: true }),
        field("端口", portInput, { required: true, hint: "1–65535" }),
      ),
    );
    function syncMode() {
      const rtu = modeSelect.value === "rtu";
      serialFields.hidden = !rtu;
      networkFields.hidden = rtu;
    }
    const errorBox = formErrorNode("new-channel-error");
    const content = el(
      "div",
      { class: "el-vstack el-gap-12" },
      errorBox,
      formGrid(
        field("通道 ID", idInput, { required: true, hint: "小写字母开头，2–64 位 [a-z0-9_-]" }),
        field("通道名称", nameInput, { required: true }),
      ),
      field("传输模式", modeSelect, { required: true }),
      serialFields,
      networkFields,
    );
    const modal = openModal({
      title: "新建通信通道",
      description: "通道创建仅写入草稿，发布后生效；不会立即影响运行态。",
      content,
      width: 560,
      testId: "new-channel-modal",
      actions: [
        { label: "取消", onClick: (handle) => handle.close() },
        {
          label: "写入草稿",
          variant: "primary",
          icon: "save",
          testId: "new-channel-submit",
          onClick: (handle, event) => {
            const submit = event && event.currentTarget;
            void (async () => {
              setFormError(errorBox, "");
              const id = idInput.value.trim();
              const name = nameInput.value.trim();
              const mode = modeSelect.value;
              if (!ID_RE.test(id)) {
                setFormError(errorBox, "通道 ID 需以小写字母开头，仅含小写字母、数字、下划线或连字符（2–64 位）。");
                idInput.focus();
                return;
              }
              if (ids.has(id)) {
                setFormError(errorBox, `通道 ID 已存在：${id}`);
                idInput.focus();
                return;
              }
              if (!name) {
                setFormError(errorBox, "通道名称不能为空。");
                nameInput.focus();
                return;
              }
              let serial = null;
              let network = null;
              if (mode === "rtu") {
                const baud = Number(baudInput.value);
                if (!serialDevice.value.trim()) {
                  setFormError(errorBox, "RTU 通道必须填写串口设备。");
                  serialDevice.focus();
                  return;
                }
                if (!Number.isInteger(baud) || baud <= 0) {
                  setFormError(errorBox, "波特率必须为正整数。");
                  baudInput.focus();
                  return;
                }
                serial = {
                  device: serialDevice.value.trim(),
                  baud_rate: baud,
                  data_bits: Number(dataBits.value),
                  parity: parity.value,
                  stop_bits: Number(stopBits.value),
                };
              } else {
                const port = Number(portInput.value);
                if (!hostInput.value.trim()) {
                  setFormError(errorBox, "网络通道必须填写主机地址。");
                  hostInput.focus();
                  return;
                }
                if (!Number.isInteger(port) || port < 1 || port > 65535) {
                  setFormError(errorBox, "端口需在 1–65535 之间。");
                  portInput.focus();
                  return;
                }
                network = {
                  host: hostInput.value.trim(),
                  port,
                  connect_timeout_ms: 2000,
                  idle_timeout_ms: 60000,
                  strict_udp_source: false,
                };
              }
              const payload = {
                id,
                name,
                enabled: true,
                mode,
                serial,
                network,
                timing: defaultTiming(),
              };
              if (submit) setBusy(submit, true);
              try {
                await dataClient.config.updateDraft(`channels.${id}`, payload);
                if (!alive()) return;
                let validationMessage = "";
                try {
                  const validation = await dataClient.config.validateDraft();
                  if (validation && Array.isArray(validation.errors) && validation.errors.length > 0) {
                    validationMessage = `；校验发现 ${validation.errors.length} 个错误，请在草稿抽屉查看`;
                  }
                } catch (error) {
                  console.warn("[devices] 新建通道后校验失败", error);
                }
                toast(`通道「${name}」已写入草稿${validationMessage}`, { tone: "success", title: "草稿已更新" });
                ctx.refreshShell();
                handle.close();
                state.channelId = id;
                state.deviceId = null;
                clearPointSelection();
                state.mobilePane = "main";
                state.inspectorOpen = false;
                syncQuery({ channel: id, device: null, point: null, tab: null });
                await loadAll({ full: true, forceTemplates: false });
              } catch (error) {
                console.warn("[devices] 新建通道写入失败", error);
                setFormError(errorBox, error && error.message ? error.message : "通道写入草稿失败。");
                toastError(error, "通道写入草稿失败", "草稿写入失败");
              } finally {
                if (submit && submit.isConnected) setBusy(submit, false);
              }
            })();
          },
        },
      ],
    });
    modalHandles.push(modal);
  }

  function nextFreeSlave(channelId) {
    const used = new Set(
      ((state.topology && state.topology.devices) || [])
        .filter((device) => device.channel_id === channelId)
        .map((device) => Number(device.slave_id)),
    );
    for (let id = 1; id <= 247; id += 1) {
      if (!used.has(id)) return id;
    }
    return 247;
  }

  async function openNewDeviceModal() {
    if (destroyed) return;
    if (coreOffline()) {
      toast("核心服务离线，不能新建设备实例。", { tone: "danger", title: "写操作被禁用" });
      return;
    }
    const channels = (state.topology && state.topology.channels) || [];
    if (channels.length === 0) {
      toast("请先创建通信通道，再添加设备实例。", { tone: "warning", title: "缺少通信通道" });
      return;
    }
    let templates = state.templates;
    try {
      templates = await dataClient.templates.listTemplates();
      state.templates = Array.isArray(templates) ? templates : [];
      state.templatesLoaded = true;
    } catch (error) {
      console.warn("[devices] 模板列表加载失败", error);
      toastError(error, "模板列表加载失败", "新建设备");
      return;
    }
    if (!templates || templates.length === 0) {
      toast("暂无可用设备模板，请先在设备模板页创建模板。", { tone: "warning", title: "无法新建设备" });
      return;
    }
    if (destroyed) return;

    const defaultChannelId = state.channelId || channels[0].id;
    const ids = new Set(((state.topology && state.topology.devices) || []).map((item) => item.id));
    const idInput = input({
      value: nextId("dev_new_", ids),
      testId: "new-device-id",
      required: true,
      ariaLabel: "设备 ID",
    });
    const nameInput = input({
      value: "新设备实例",
      testId: "new-device-name",
      required: true,
      ariaLabel: "设备名称",
    });
    const channelSelect = select({
      options: channels.map((channel) => ({ value: channel.id, label: `${channel.name} · ${channel.id}` })),
      value: defaultChannelId,
      testId: "new-device-channel",
      ariaLabel: "所属通道",
      onChange: (value) => {
        slaveInput.value = String(nextFreeSlave(value));
      },
    });
    const slaveInput = input({
      type: "number",
      value: String(nextFreeSlave(defaultChannelId)),
      min: 1,
      max: 247,
      step: 1,
      mono: true,
      testId: "new-device-slave",
      ariaLabel: "从站地址",
    });
    const templateSelect = select({
      options: templates.map((template) => ({
        value: `${template.id}@${template.version}`,
        label: `${template.name} · ${template.id}@${template.version}`,
      })),
      value: `${templates[0].id}@${templates[0].version}`,
      testId: "new-device-template",
      ariaLabel: "绑定模板",
    });
    const errorBox = formErrorNode("new-device-error");
    const content = el(
      "div",
      { class: "el-vstack el-gap-12" },
      errorBox,
      formGrid(
        field("设备 ID", idInput, { required: true, hint: "小写字母开头，2–64 位 [a-z0-9_-]" }),
        field("设备名称", nameInput, { required: true }),
      ),
      formGrid(
        field("所属通道", channelSelect, { required: true }),
        field("Slave ID", slaveInput, { required: true, hint: "1–247，同一通道内唯一" }),
      ),
      field("绑定模板", templateSelect, { required: true, hint: "模板版本不可变；后续升级请编辑设备草稿。" }),
    );
    const modal = openModal({
      title: "新建设备实例",
      description: "设备实例写入草稿；发布前不会影响运行态。",
      content,
      width: 560,
      testId: "new-device-modal",
      actions: [
        { label: "取消", onClick: (handle) => handle.close() },
        {
          label: "写入草稿",
          variant: "primary",
          icon: "save",
          testId: "new-device-submit",
          onClick: (handle, event) => {
            const submit = event && event.currentTarget;
            void (async () => {
              setFormError(errorBox, "");
              const id = idInput.value.trim();
              const name = nameInput.value.trim();
              const channelId = channelSelect.value;
              const slaveId = Number(slaveInput.value);
              const templateKey = templateSelect.value;
              if (!ID_RE.test(id)) {
                setFormError(errorBox, "设备 ID 需以小写字母开头，仅含小写字母、数字、下划线或连字符（2–64 位）。");
                idInput.focus();
                return;
              }
              if (ids.has(id)) {
                setFormError(errorBox, `设备 ID 已存在：${id}`);
                idInput.focus();
                return;
              }
              if (!name) {
                setFormError(errorBox, "设备名称不能为空。");
                nameInput.focus();
                return;
              }
              if (!channels.some((channel) => channel.id === channelId)) {
                setFormError(errorBox, "所属通道不存在。");
                return;
              }
              if (!Number.isInteger(slaveId) || slaveId < 1 || slaveId > 247) {
                setFormError(errorBox, "Slave ID 必须在 1–247 范围内。");
                slaveInput.focus();
                return;
              }
              const occupied = ((state.topology && state.topology.devices) || []).find(
                (device) => device.channel_id === channelId && Number(device.slave_id) === slaveId,
              );
              if (occupied) {
                setFormError(errorBox, `该通道的 Slave ID ${slaveId} 已被 ${occupied.name}（${occupied.id}）占用。`);
                slaveInput.focus();
                return;
              }
              const separator = templateKey.lastIndexOf("@");
              const templateId = separator > 0 ? templateKey.slice(0, separator) : templateKey;
              const templateVersion = separator > 0 ? templateKey.slice(separator + 1) : "";
              const matched = templates.find((template) => template.id === templateId && template.version === templateVersion);
              if (!matched) {
                setFormError(errorBox, "所选模板版本不存在，请刷新后重试。");
                return;
              }
              const payload = {
                id,
                name,
                enabled: true,
                channel_id: channelId,
                slave_id: slaveId,
                template_id: templateId,
                template_version: templateVersion,
                overrides: { task_intervals_ms: {}, point_history: {}, params: {} },
              };
              if (submit) setBusy(submit, true);
              try {
                await dataClient.config.updateDraft(`devices.${id}`, payload);
                if (!alive()) return;
                let validationMessage = "";
                try {
                  const validation = await dataClient.config.validateDraft();
                  if (validation && Array.isArray(validation.errors) && validation.errors.length > 0) {
                    validationMessage = `；校验发现 ${validation.errors.length} 个错误，请在草稿抽屉查看`;
                  }
                } catch (error) {
                  console.warn("[devices] 新建设备后校验失败", error);
                }
                toast(`设备「${name}」已写入草稿${validationMessage}`, { tone: "success", title: "草稿已更新" });
                ctx.refreshShell();
                handle.close();
                state.channelId = channelId;
                state.deviceId = id;
                state.tab = "points";
                state.pointTask = "all";
                state.pointQuery = "";
                state.pointQuality = "all";
                state.pointScrollTop = 0;
                clearPointSelection();
                state.mobilePane = "main";
                state.inspectorOpen = false;
                syncQuery({ channel: channelId, device: id, tab: "points", point: null });
                await loadAll({ full: true, forceTemplates: false });
              } catch (error) {
                console.warn("[devices] 新建设备写入失败", error);
                setFormError(errorBox, error && error.message ? error.message : "设备写入草稿失败。");
                toastError(error, "设备写入草稿失败", "草稿写入失败");
              } finally {
                if (submit && submit.isConnected) setBusy(submit, false);
              }
            })();
          },
        },
      ],
    });
    modalHandles.push(modal);
  }

  function openDeviceEditModal() {
    if (destroyed || !state.device) return;
    if (coreOffline()) {
      toast("核心服务离线，设备编辑已暂停。", { tone: "danger", title: "写操作被禁用" });
      return;
    }
    const device = state.device;
    // v0.7 only opens the device name for editing. Slave ID and template
    // version changes stay out of the single-editor acceptance scope.
    const nameInput = input({
      value: device.name,
      testId: "device-edit-name",
      required: true,
      ariaLabel: "设备名称",
    });
    const errorBox = formErrorNode("device-edit-error");
    const conflictText = el("div", { class: "el-settings-hint" }, "");
    const conflictBox = el(
      "div",
      {
        class: "el-settings-inline-alert",
        testId: "device-edit-conflict",
        role: "status",
        hidden: true,
      },
      el("strong", null, "草稿基线冲突（409）"),
      conflictText,
    );
    const content = el(
      "div",
      { class: "el-vstack el-gap-12" },
      errorBox,
      conflictBox,
      field("设备名称", nameInput, { required: true }),
      el("div", { class: "el-caption el-muted" }, `仅设备名称可编辑；设备 ID ${device.id}、Slave ID ${device.slave_id} 与通道 ${device.channel_name || device.channel_id} 保持不变。`),
    );

    let baseRevision = state.draft && state.draft.base_revision !== undefined
      ? Number(state.draft.base_revision)
      : null;
    void dataClient.config.getStatus()
      .then((status) => {
        if (alive() && status && status.base_revision !== undefined) baseRevision = Number(status.base_revision);
      })
      .catch(() => {});

    let submitButton = null;
    let busy = false;

    async function rebaseAfterConflict() {
      // Refresh the running revision and the shared draft, then wait for the
      // operator to confirm the retry. The typed name stays in the input.
      try {
        await dataClient.config.resolveConflict("merge");
      } catch (error) {
        console.warn("[devices] 冲突草稿合并失败，尝试刷新草稿", error);
        try {
          await dataClient.config.discardDraft();
        } catch (discardError) {
          console.warn("[devices] 丢弃冲突草稿失败", discardError);
        }
      }
      const refreshed = await dataClient.config.getStatus().catch(() => null);
      if (refreshed && refreshed.base_revision !== undefined) baseRevision = Number(refreshed.base_revision);
      const base = refreshed ? refreshed.base_revision : "—";
      const active = refreshed ? refreshed.active_revision : "—";
      conflictText.textContent =
        `运行版本已刷新到 Rev #${active}，草稿基线为 Rev #${base}。你输入的名称「${nameInput.value.trim()}」已保留；点击“保存草稿”确认以刷新后的草稿为底稿重新提交。`;
      conflictBox.hidden = false;
      ctx.refreshShell();
      toast("运行版本已变化，输入已保留；请确认后重新提交。", { tone: "warning", title: "409 冲突" });
    }

    async function submitDraft(handle) {
      if (busy) return;
      setFormError(errorBox, "");
      const name = nameInput.value.trim();
      if (!name) {
        setFormError(errorBox, "设备名称不能为空。");
        nameInput.focus();
        return;
      }
      busy = true;
      if (submitButton) setBusy(submitButton, true);
      try {
        const edits = [{ path: `devices.${device.id}.name`, value: name }];
        await dataClient.config.saveDraft(
          baseRevision === null ? edits : { edits, base_revision: baseRevision },
        );
        if (!alive()) return;
        conflictBox.hidden = true;
        let validationMessage = "校验通过";
        try {
          const validation = await dataClient.config.validateDraft();
          if (validation && Array.isArray(validation.errors) && validation.errors.length > 0) {
            validationMessage = `校验发现 ${validation.errors.length} 个错误，请在草稿抽屉查看`;
          } else if (validation && Array.isArray(validation.warnings) && validation.warnings.length > 0) {
            validationMessage = `校验通过，含 ${validation.warnings.length} 个警告`;
          }
        } catch (error) {
          console.warn("[devices] 设备草稿校验失败", error);
          validationMessage = "校验请求失败";
        }
        toast(`设备草稿已保存；${validationMessage}`, { tone: "success", title: "草稿已更新" });
        ctx.refreshShell();
        handle.close();
        await loadAll({ full: true, forceTemplates: false });
      } catch (error) {
        if (error && (error.status === 409 || error.code === "REVISION_CONFLICT")) {
          console.warn("[devices] 设备草稿基线冲突", error);
          await rebaseAfterConflict();
          return;
        }
        console.warn("[devices] 设备草稿保存失败", error);
        setFormError(errorBox, error && error.message ? error.message : "设备草稿保存失败。");
        toastError(error, "设备草稿保存失败", "草稿写入失败");
      } finally {
        busy = false;
        if (submitButton && submitButton.isConnected) setBusy(submitButton, false);
      }
    }

    const modal = openModal({
      title: "编辑设备草稿",
      description: "仅修改设备名称；保存后执行草稿校验，再由草稿抽屉统一查看差异并发布。",
      content,
      width: 520,
      testId: "device-edit-modal",
      actions: [
        { label: "取消", onClick: (handle) => handle.close() },
        {
          label: "保存草稿",
          variant: "primary",
          icon: "save",
          testId: "device-edit-submit",
          onClick: (handle, event) => {
            submitButton = event && event.currentTarget ? event.currentTarget : submitButton;
            void submitDraft(handle);
          },
        },
      ],
    });
    modalHandles.push(modal);
  }

  async function handleProbe(probeBtn) {
    if (destroyed || !state.device) return;
    if (coreOffline()) {
      toast("核心服务离线，人工探测已暂停。", { tone: "danger", title: "写操作被禁用" });
      return;
    }
    const deviceName = state.device.name;
    setBusy(probeBtn, true);
    try {
      const result = await dataClient.devices.triggerProbe(state.device.id);
      if (!alive()) return;
      const health = result && result.health ? result.health : "probing";
      toast(
        result && result.accepted === false
          ? `设备「${deviceName}」已停用，探测未受理（${healthLabel(health)}）。`
          : `已发起人工探测：${deviceName}（当前 ${healthLabel(health)}）。`,
        {
          tone: result && result.accepted === false ? "warning" : "info",
          title: "人工单次探测",
        },
      );
      scheduleLiveRefresh(80);
      later(() => {
        if (!destroyed) {
          void loadAll({ full: false });
          if (state.deviceId) void loadDeviceDetail(state.deviceId, { full: false });
        }
      }, 1500);
    } catch (error) {
      console.warn("[devices] 人工探测失败", error);
      toastError(error, "人工探测失败", "探测");
    } finally {
      if (probeBtn && probeBtn.isConnected) setBusy(probeBtn, false);
    }
  }

  /* ------------------------------- 订阅与生命周期 ------------------------------- */

  function bindEvents() {
    unsubs.push(dataClient.on("tick", () => { void onTick(); }));
    unsubs.push(dataClient.on("health", onHealthEvent));
    unsubs.push(dataClient.on("draft", onDraftEvent));
    unsubs.push(dataClient.on("control", onControlEvent));
    unsubs.push(dataClient.on("scenario", onScenarioEvent));
    const offLayout = ctx.onLayout((bp) => {
      state.bp = bp;
      if (bp === "xl") {
        state.inspectorOpen = false;
      }
      applyLayout();
    });
    if (typeof offLayout === "function") unsubs.push(offLayout);
    document.addEventListener("keydown", onDocumentKeydown);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearTimers();
    stopControlPolling();
    if (pointResizeObserver) {
      try {
        pointResizeObserver.disconnect();
      } catch {
        /* 忽略 ResizeObserver 清理异常 */
      }
      pointResizeObserver = null;
    }
    if (typeof document !== "undefined") document.removeEventListener("keydown", onDocumentKeydown);
    for (const unsubscribe of unsubs) {
      try {
        if (typeof unsubscribe === "function") unsubscribe();
      } catch (error) {
        console.warn("[devices] 取消订阅失败", error);
      }
    }
    unsubs.length = 0;
    for (const handle of modalHandles) {
      try {
        if (handle && typeof handle.close === "function") handle.close();
      } catch {
        /* 已关闭的模态忽略 */
      }
    }
    modalHandles.length = 0;
    if (
      refs.treeNewMenu &&
      typeof refs.treeNewMenu.closeMenu === "function" &&
      refs.treeNewTrigger &&
      refs.treeNewTrigger.getAttribute("aria-expanded") === "true"
    ) {
      try {
        refs.treeNewMenu.closeMenu();
      } catch {
        /* 菜单已关闭时忽略 */
      }
    }
    if (refs.view && refs.view.parentNode) refs.view.parentNode.removeChild(refs.view);
  }

  buildShell();
  bindEvents();
  renderSummary();
  renderTree(true);
  renderWorkspace();
  renderInspector();
  void loadAll({ initial: true, full: true, forceTemplates: true });

  return {
    destroy,
    focusSearch() {
      focusNode(refs.treeSearchInput);
      if (refs.treeSearchInput && typeof refs.treeSearchInput.select === "function") {
        try {
          refs.treeSearchInput.select();
        } catch {
          /* 选择失败不影响搜索框焦点 */
        }
      }
    },
  };
}
