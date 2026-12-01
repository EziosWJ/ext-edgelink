/**
 * web/views/forwarding.js — 数据转发（第一阶段 IA + 基础交互原型）。
 *
 * 信息架构：左侧转发目标列表（搜索 / 协议 / 状态过滤 + 积压可视化），
 * 右侧目标详情（连接参数、绑定测点、格式与转换、ACK 语义、续传队列、发送时序）。
 *
 * 刷新策略：tick / health / draft 事件经 1.4s 节流合并为一次拉取；仅在数据签名
 * 变化时重建列表与详情，并恢复滚动位置、键盘焦点、筛选与选中，避免整页闪烁。
 * 核心离线时保留最后已知数据并禁用写操作；存储降级仅做行内提示，不重复全局横幅。
 */

import {
  el,
  icon,
  iconButton,
  button,
  badge,
  serviceBadge,
  qualityBadge,
  toggle,
  searchInput,
  select,
  table,
  progressBar,
  emptyState,
  loadingState,
  errorState,
  setBusy,
  codeBlock,
  section,
  kvList,
  toast,
  confirmDialog,
  openModal,
} from "../components.js";
import {
  fmtInt,
  fmtBytes,
  fmtPercent,
  fmtValueStr,
  fmtTime,
  fmtDateTime,
  fmtRelative,
  fmtDuration,
  formatAddress,
} from "../format.js";

/* -------------------------------------------------------------------------- */
/* 展示映射与常量                                                              */
/* -------------------------------------------------------------------------- */

const REFRESH_MIN_MS = 1400;

const TYPE_META = {
  mqtt: { label: "MQTT", icon: "radio" },
  http: { label: "HTTP/HTTPS", icon: "globe" },
  tcp_custom: { label: "TCP 自定义", icon: "terminal" },
  udp_custom: { label: "UDP 自定义", icon: "signal" },
};

const FORMAT_LABELS = {
  json_default: "JSON 默认格式",
  custom_line_v1: "自定义行协议 v1",
};

const PROTO_OPTIONS = [
  { value: "all", label: "全部协议" },
  { value: "mqtt", label: "MQTT" },
  { value: "http", label: "HTTP" },
  { value: "tcp_custom", label: "TCP 自定义" },
  { value: "udp_custom", label: "UDP 自定义" },
];

const STATUS_OPTIONS = [
  { value: "all", label: "全部状态" },
  { value: "connected", label: "已连接" },
  { value: "reconnecting", label: "重连中" },
  { value: "error", label: "错误" },
  { value: "disabled", label: "已停用" },
];

const SAMPLE_STATUS_META = {
  sent: { label: "已发送", tone: "success", icon: "check-circle" },
  queued: { label: "排队中", tone: "info", icon: "clock" },
  failed: { label: "发送失败", tone: "danger", icon: "x-circle" },
};

const TONE_VAR = {
  danger: "--godesk-danger",
  warning: "--godesk-warning",
  success: "--godesk-success",
  info: "--godesk-info",
  neutral: "--godesk-muted",
  accent: "--godesk-accent",
};

/* -------------------------------------------------------------------------- */
/* 本地小工具                                                                  */
/* -------------------------------------------------------------------------- */

function num(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function safeId(value) {
  return String(value === undefined || value === null ? "" : value)
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "item";
}

function typeMeta(type) {
  return TYPE_META[type] || { label: String(type || "未知协议"), icon: "send" };
}

function triggerLabel(target) {
  const trigger = target && target.trigger ? target.trigger : {};
  const mode = trigger.mode;
  if (mode === "periodic") {
    const interval = num(trigger.interval_ms, 0);
    return interval > 0 ? `周期 ${fmtDuration(interval)}` : "周期发送";
  }
  if (mode === "on_change") return "变化触发";
  return mode ? String(mode) : "—";
}

function triggerTitle(target) {
  const trigger = target && target.trigger ? target.trigger : {};
  if (trigger.mode === "on_change") {
    const count = Array.isArray(trigger.on_change_points) ? trigger.on_change_points.length : 0;
    return count > 0 ? `监听 ${count} 个测点变化触发` : "测点变化触发";
  }
  return triggerLabel(target);
}

function ackShort(target) {
  const ack = target && target.ack ? target.ack : {};
  const connection = target && target.connection ? target.connection : {};
  switch (target && target.type) {
    case "mqtt": {
      const qos = Number(connection.qos);
      const normalized = Number.isFinite(qos) ? qos : 1;
      return `QoS ${normalized} ${normalized === 0 ? "尽力而为" : "PUBACK"}`;
    }
    case "http":
      return "HTTP 2xx";
    case "tcp_custom":
      return connection.ack_mode === "match" ? "TCP match" : "TCP none";
    case "udp_custom":
      return connection.ack_mode === "match" ? "UDP match" : "UDP none";
    default:
      return ack.label ? String(ack.label) : "—";
  }
}

function backlogMetrics(target) {
  const queue = target && target.queue ? target.queue : {};
  const depth = num(queue.depth, 0);
  const maxItems = num(queue.max_items, 0);
  const bytes = num(queue.bytes, 0);
  const maxBytes = num(queue.max_bytes, 0);
  return {
    depth,
    maxItems,
    bytes,
    maxBytes,
    itemPct: maxItems > 0 ? Math.min(100, (depth / maxItems) * 100) : 0,
    bytePct: maxBytes > 0 ? Math.min(100, (bytes / maxBytes) * 100) : 0,
    sent: num(queue.sent_total, 0),
    failed: num(queue.failed_total, 0),
    evicted: num(queue.evicted_total, 0),
  };
}

function backlogTone(target) {
  if (target && target.enabled === false) return "disabled";
  if (target && target.status === "error") return "danger";
  if (target && target.status === "reconnecting") return "warning";
  const metrics = backlogMetrics(target);
  if (metrics.itemPct >= 90 || metrics.bytePct >= 90) return "danger";
  if (metrics.itemPct >= 70 || metrics.bytePct >= 70) return "warning";
  return "success";
}

function isBacklogWarning(target) {
  if (!target || target.enabled === false) return false;
  if (target.status === "error" || target.status === "reconnecting") return true;
  const metrics = backlogMetrics(target);
  return metrics.depth >= 1000 || metrics.itemPct >= 50 || metrics.bytePct >= 50 || metrics.evicted > 0;
}

function formatLabel(format) {
  return FORMAT_LABELS[format] || (format ? String(format) : "—");
}

function splitPointKey(key) {
  const text = String(key || "");
  const index = text.indexOf(".");
  if (index < 0) return { deviceId: "", pointId: text };
  return { deviceId: text.slice(0, index), pointId: text.slice(index + 1) };
}

function pointValueText(point) {
  if (!point) return "—";
  const value = fmtValueStr(point.value, point.value_str);
  return point.unit ? `${value} ${point.unit}` : value;
}

// 列表窄栏只显示一份单位（两侧单位一致时），避免字节配额文本被裁切。
function compactBytesPair(bytes, maxBytes) {
  const used = fmtBytes(bytes);
  const max = fmtBytes(maxBytes);
  const usedIndex = used.lastIndexOf(" ");
  const maxIndex = max.lastIndexOf(" ");
  if (usedIndex > 0 && maxIndex > 0 && used.slice(usedIndex) === max.slice(maxIndex)) {
    return `${used.slice(0, usedIndex)}/${max}`;
  }
  return `${used}/${max}`;
}

function buildFormatSample(target) {
  try {
    const points = Array.isArray(target.points) ? target.points.slice(0, 3) : [];
    if (target.format === "custom_line_v1") {
      const lines = [
        "AA 55 01 " + String(points.length || 0).padStart(2, "0") + "  |  fixed header",
        "count:uint32 BE · line_speed:uint16 BE · alarm_code:uint16 BE · estop:uint8",
        "",
      ];
      for (const key of points) {
        const parts = splitPointKey(key);
        lines.push(`${parts.deviceId}/${parts.pointId} → <value>`);
      }
      return lines.join("\n");
    }
    const sample = {
      msg_id: "01JCV7Q2M8T9K3N5P1R7S0X2",
      node_id: "gw-edge-01",
      ts_ms: 1764670000000,
      points: points.map((key) => {
        const parts = splitPointKey(key);
        return {
          device_id: parts.deviceId,
          point_id: parts.pointId,
          value: "<value>",
          quality: "good",
          sampled_at: 1764670000000,
        };
      }),
    };
    return JSON.stringify(sample, null, 2);
  } catch {
    return "示例生成失败：格式描述不完整。";
  }
}

function toneNotice(tone, iconName, text, testId) {
  const variable = `var(${TONE_VAR[tone] || TONE_VAR.info})`;
  return el(
    "div",
    {
      class: "el-forward-notice",
      "data-tone": tone,
      role: tone === "danger" ? "alert" : "status",
      testId,
      style: {
        display: "flex",
        alignItems: "flex-start",
        gap: "6px",
        minWidth: "0",
        padding: "5px 8px",
        borderRadius: "var(--el-radius-control)",
        border: `1px solid color-mix(in srgb, ${variable} 30%, var(--godesk-divider))`,
        background: `color-mix(in srgb, ${variable} 8%, var(--godesk-surface))`,
        fontSize: "var(--el-text-caption)",
        lineHeight: "var(--el-text-caption-lh)",
      },
    },
    el(
      "span",
      {
        class: "el-forward-notice-icon",
        "aria-hidden": "true",
        style: { display: "inline-flex", flex: "none", color: variable, marginTop: "1px" },
      },
      icon(iconName, 14),
    ),
    el("div", { class: "el-forward-notice-body", style: { minWidth: "0", overflowWrap: "anywhere" } }, text),
  );
}

/* -------------------------------------------------------------------------- */
/* mount                                                                       */
/* -------------------------------------------------------------------------- */

export function mount(root, ctx, route) {
  const dc = ctx && ctx.dataClient ? ctx.dataClient : null;
  let destroyed = false;
  let refreshTimer = 0;
  let layoutUnsub = null;
  const unsubscribes = [];

  const state = {
    bp: typeof ctx.getBreakpoint === "function" ? ctx.getBreakpoint() || "xl" : "xl",
    health: null,
    targets: [],
    pointMap: new Map(),
    snapshotAvailable: false,
    snapshotWarned: false,
    coreOffline: false,
    storageDegraded: false,
    filters: { q: "", proto: "all", status: "all" },
    selectedId: null,
    visibleTargets: [],
    mobilePane: "aside",
    loading: false,
    queued: false,
    dataLoaded: false,
    lastLoadStarted: 0,
    lastLoadedAt: null,
    refreshError: null,
    action: null,
    layoutBuilt: false,
    renderedSignature: "",
    openModal: null,
  };

  let initialTargetQuery =
    route && route.query && typeof route.query.target === "string" ? route.query.target : "";

  const refs = {
    view: null,
    content: null,
    twoPane: null,
    aside: null,
    detailPane: null,
    detailScroll: null,
    listScroll: null,
    countHost: null,
    filterRow: null,
    searchWrap: null,
    protoSelect: null,
    statusSelect: null,
    backBtn: null,
    summaryHost: null,
    statusText: null,
    refreshBtn: null,
    reconnectBtn: null,
    clearBtn: null,
    samplesBtn: null,
    toggleNode: null,
    toggleHint: null,
    detailTitle: null,
  };

  const pointCells = new Map();
  const rowNodes = new Map();

  /* ------------------------------ 基础工具 ------------------------------ */

  const notify = (message, options) => {
    try {
      if (typeof ctx.toast === "function") ctx.toast(message, options);
      else toast(message, options);
    } catch (error) {
      console.warn("[forwarding] toast 失败：" + (error && error.message ? error.message : error));
    }
  };

  const go = (hash) => {
    if (typeof ctx.navigate === "function") {
      try {
        const result = ctx.navigate(hash);
        if (result && typeof result.catch === "function") {
          result.catch((error) => console.warn("[forwarding] 导航失败", error));
        }
        return;
      } catch (error) {
        console.warn("[forwarding] 导航失败", error);
      }
    }
    if (typeof window !== "undefined") window.location.hash = hash;
  };

  const askConfirm = (options) => {
    try {
      if (typeof ctx.confirm === "function") return ctx.confirm(options);
      return confirmDialog(options);
    } catch (error) {
      console.warn("[forwarding] 确认框失败", error);
      return Promise.resolve(false);
    }
  };

  const focusNode = (node) => {
    if (!node || typeof node.focus !== "function") return;
    try {
      node.focus({ preventScroll: true });
    } catch {
      try {
        node.focus();
      } catch {
        /* 焦点失败不阻塞交互 */
      }
    }
  };

  function captureFocusKey(container) {
    if (!container) return "";
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (!active || active === container || !container.contains(active)) return "";
    return active.getAttribute("data-testid") || "";
  }

  function restoreFocusKey(container, key) {
    if (!container || !key) return;
    const escaped = String(key).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    let node = null;
    try {
      node = container.querySelector(`[data-testid="${escaped}"]`);
    } catch {
      node = null;
    }
    if (node && typeof node.focus === "function") focusNode(node);
  }

  function getSelectedTarget() {
    if (!state.selectedId) return null;
    return state.targets.find((target) => target.id === state.selectedId) || null;
  }

  function searchText(target) {
    const parts = [];
    parts.push(target.id, target.name, target.type, typeMeta(target.type).label);
    parts.push(target.status, target.format, target.transform_script_id);
    if (target.ack) parts.push(target.ack.label);
    if (target.last_error) parts.push(target.last_error);
    if (Array.isArray(target.points)) parts.push(...target.points);
    const connection = target.connection || {};
    for (const value of Object.values(connection)) {
      if (typeof value === "string") parts.push(value);
    }
    return parts.filter(Boolean).join(" ").toLowerCase();
  }

  function filteredTargets() {
    const q = state.filters.q.trim().toLowerCase();
    return state.targets.filter((target) => {
      if (state.filters.proto !== "all" && target.type !== state.filters.proto) return false;
      if (state.filters.status !== "all" && target.status !== state.filters.status) return false;
      if (!q) return true;
      return searchText(target).includes(q);
    });
  }

  function currentSignature() {
    return JSON.stringify({
      selected: state.selectedId,
      core: state.coreOffline,
      storage: state.storageDegraded,
      health: state.health
        ? [state.health.status, Boolean(state.health.storage_degraded), Boolean(state.health.history_degraded), state.health.disk_free_mb]
        : null,
      targets: state.targets.map((target) => [
        target.id,
        target.name,
        target.enabled,
        target.type,
        target.status,
        target.trigger ? target.trigger.mode : "",
        target.trigger ? target.trigger.interval_ms : 0,
        target.format,
        target.transform_script_id,
        target.ack ? target.ack.label : "",
        target.ack ? target.ack.reliable : false,
        target.last_error,
        target.last_sent_at,
        target.queue ? target.queue.depth : 0,
        target.queue ? target.queue.bytes : 0,
        target.queue ? target.queue.max_items : 0,
        target.queue ? target.queue.max_bytes : 0,
        target.queue ? target.queue.sent_total : 0,
        target.queue ? target.queue.failed_total : 0,
        target.queue ? target.queue.evicted_total : 0,
        target.connection ? target.connection.connected_at : null,
        target.connection ? target.connection.reconnect_attempts : 0,
        target.connection ? target.connection.next_retry_in_ms : 0,
        Array.isArray(target.points) ? target.points.join(",") : "",
      ]),
    });
  }

  /* ------------------------------ 工具栏 ------------------------------ */

  const statusText = el(
    "span",
    { class: "el-forward-status el-muted", testId: "forward-updated", ariaLive: "polite" },
    "加载中…",
  );
  const summaryHost = el("div", {
    class: "el-forward-toolbar-summary el-hstack el-wrap el-gap-4",
    testId: "forward-summary",
  });
  const refreshBtn = iconButton(
    "refresh",
    "刷新转发目标",
    () => {
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = 0;
      }
      void load({ manual: true, force: true });
    },
    { size: "sm", testId: "forward-refresh", className: "el-forward-refresh" },
  );

  const toolbar = el(
    "div",
    { class: "el-view-toolbar el-forward-toolbar" },
    el(
      "div",
      { class: "el-view-heading" },
      el("h1", { class: "el-view-title", testId: "view-title" }, "数据转发"),
      el("span", { class: "el-view-subtitle" }, "北向目标、ACK 可靠性与续传队列"),
    ),
    el("span", { class: "el-spacer" }),
    summaryHost,
    statusText,
    refreshBtn,
  );

  const content = el(
    "div",
    { class: "el-content el-content--fill" },
    loadingState("正在加载转发目标与续传队列…"),
  );

  const view = el(
    "div",
    { class: "el-view el-forward-view", data: { view: "forwarding" } },
    toolbar,
    content,
  );
  view.dataset.bp = state.bp;
  refs.view = view;
  refs.content = content;
  refs.summaryHost = summaryHost;
  refs.statusText = statusText;
  refs.refreshBtn = refreshBtn;
  root.append(view);

  /* ------------------------------ 列表侧 ------------------------------ */

  function buildAside() {
    const searchWrap = searchInput({
      value: state.filters.q,
      placeholder: "搜索名称 / ID / 主题 / 测点",
      ariaLabel: "搜索转发目标",
      testId: "forward-search",
      onInput: (value) => {
        state.filters.q = String(value || "");
        renderList({ resetScroll: true });
        updateSummary();
      },
    });
    searchWrap.style.minWidth = "0";
    searchWrap.style.flex = "0 0 auto";
    if (searchWrap.input) searchWrap.input.style.minWidth = "0";

    const protoSelect = select({
      options: PROTO_OPTIONS,
      value: state.filters.proto,
      ariaLabel: "按协议筛选转发目标",
      title: "协议筛选",
      testId: "forward-proto-filter",
      onChange: (value) => {
        state.filters.proto = value;
        renderList({ resetScroll: true });
        updateSummary();
      },
    });
    protoSelect.style.maxWidth = "100%";

    const statusSelect = select({
      options: STATUS_OPTIONS,
      value: state.filters.status,
      ariaLabel: "按连接状态筛选转发目标",
      title: "状态筛选",
      testId: "forward-status-filter",
      onChange: (value) => {
        state.filters.status = value;
        renderList({ resetScroll: true });
        updateSummary();
      },
    });
    statusSelect.style.maxWidth = "100%";

    const filterRow = el(
      "div",
      { class: "el-forward-filters el-vstack el-gap-4", style: { padding: "6px 8px 8px" } },
      searchWrap,
      el(
        "div",
        { class: "el-forward-filter-selects el-hstack el-wrap el-gap-4" },
        el("span", { class: "el-forward-filter-label el-muted" }, "协议"),
        protoSelect,
        el("span", { class: "el-forward-filter-label el-muted" }, "状态"),
        statusSelect,
      ),
    );

    const countHost = el("span", { class: "el-forward-aside-count", testId: "forward-count" });
    const listScroll = el("div", {
      class: "el-forward-list",
      role: "listbox",
      "aria-label": "转发目标列表",
      tabindex: "-1",
      testId: "forward-list",
      style: { flex: "1 1 auto", minHeight: "0", overflowY: "auto", overflowX: "hidden" },
    });

    const aside = el(
      "div",
      { class: "el-pane-aside el-forward-aside" },
      el(
        "div",
        { class: "el-forward-aside-head", style: { padding: "8px 8px 0" } },
        el(
          "div",
          { class: "el-forward-aside-title-row el-hstack el-gap-4" },
          el("h2", { class: "el-forward-aside-title", style: { margin: "0", fontSize: "0.8125rem" } }, "转发目标"),
          countHost,
        ),
        el(
          "div",
          { class: "el-forward-aside-sub el-muted" },
          "按连接异常与积压快速定位",
        ),
      ),
      filterRow,
      listScroll,
    );

    refs.aside = aside;
    refs.filterRow = filterRow;
    refs.searchWrap = searchWrap;
    refs.protoSelect = protoSelect;
    refs.statusSelect = statusSelect;
    refs.countHost = countHost;
    refs.listScroll = listScroll;
    return aside;
  }

  function buildListEmpty() {
    return emptyState({
      icon: "forward",
      title: "暂无转发目标",
      description: "尚未配置北向转发目标；发布配置后目标会出现在此处。",
      testId: "forward-list-empty",
      className: "el-forward-empty el-forward-empty--inline",
      actions: [
        {
          label: "查看说明",
          variant: "secondary",
          icon: "info",
          onClick: () => {
            state.mobilePane = "main";
            applyLayout();
            renderDetail({ focusTitle: true });
          },
          testId: "forward-list-empty-open",
        },
      ],
    });
  }

  function buildNoMatch() {
    return el(
      "div",
      {
        class: "el-forward-filter-empty",
        testId: "forward-filter-empty",
        style: { padding: "16px 10px", display: "flex", flexDirection: "column", gap: "8px", alignItems: "center" },
      },
      el(
        "div",
        { class: "el-hstack el-gap-4 el-muted" },
        el("span", { "aria-hidden": "true", style: { display: "inline-flex" } }, icon("search", 14)),
        el("span", null, "没有匹配的转发目标"),
      ),
      button("清除筛选", { variant: "ghost", size: "sm", icon: "x", onClick: clearFilters, testId: "forward-clear-filters" }),
    );
  }

  function clearFilters() {
    state.filters = { q: "", proto: "all", status: "all" };
    if (refs.searchWrap && refs.searchWrap.input) refs.searchWrap.input.value = "";
    if (refs.protoSelect) refs.protoSelect.value = "all";
    if (refs.statusSelect) refs.statusSelect.value = "all";
    renderList({ resetScroll: true });
    updateSummary();
  }

  function buildTargetRow(target) {
    const selected = target.id === state.selectedId;
    const meta = typeMeta(target.type);
    const metrics = backlogMetrics(target);
    const tone = backlogTone(target);
    const warning = isBacklogWarning(target);
    const errorText = target.enabled === false ? "" : String(target.last_error || "");

    const row = el("div", {
      class: selected ? "el-forward-row is-selected" : "el-forward-row",
      role: "option",
      "aria-selected": selected ? "true" : "false",
      tabindex: selected ? "0" : "-1",
      testId: `forward-row-${safeId(target.id)}`,
      data: { targetId: target.id, status: target.status },
      style: {
        display: "flex",
        flexDirection: "column",
        gap: "5px",
        padding: "8px 10px",
        borderBottom: "1px solid var(--godesk-divider)",
        cursor: "pointer",
        background: selected ? "var(--godesk-selected)" : "",
        borderRadius: selected ? "var(--el-radius-control)" : "",
        outlineOffset: "-2px",
      },
      onClick: () => selectTarget(target.id),
      onKeydown: (event) => handleRowKeydown(event, target.id),
    });

    const iconWrap = el(
      "span",
      { class: "el-forward-row-icon", "aria-hidden": "true", title: meta.label },
      icon(meta.icon, 16),
    );
    iconWrap.style.cssText =
      "display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;flex:none;" +
      "border-radius:6px;background:var(--godesk-subtle);color:var(--godesk-accent);";

    const ackDetail = target.ack && target.ack.detail ? target.ack.detail : ackShort(target);
    const metaLine = [meta.label, triggerLabel(target), ackShort(target)].filter(Boolean).join(" · ");
    const textBlock = el(
      "div",
      { class: "el-forward-row-text el-vstack el-gap-2", style: { flex: "1 1 auto", minWidth: "0" } },
      el(
        "div",
        { class: "el-forward-row-title el-hstack el-wrap el-gap-4" },
        el("span", { class: "el-forward-row-name el-truncate", title: target.name || target.id }, target.name || target.id),
        serviceBadge(target.status),
      ),
      // 每张目标卡片只保留连接状态徽章；协议 / 策略 / ACK 降级为一行 muted 文本。
      el(
        "div",
        {
          class: "el-forward-row-meta el-caption el-muted el-truncate",
          title: `协议 ${meta.label}（${target.type}） · 策略 ${triggerTitle(target)} · ACK ${ackDetail}`,
        },
        metaLine,
      ),
      el(
        "div",
        { class: "el-forward-row-id el-mono el-muted el-truncate", title: target.id },
        target.id,
      ),
    );

    row.append(
      el(
        "div",
        { class: "el-forward-row-main el-hstack el-gap-8", style: { alignItems: "flex-start" } },
        iconWrap,
        textBlock,
      ),
    );

    const queueLine = el(
      "div",
      { class: "el-forward-row-queue-line el-hstack el-wrap el-gap-4 el-muted", style: { minWidth: "0" } },
      warning
        ? el(
            "span",
            { class: "el-forward-row-warn", "aria-hidden": "true", style: { display: "inline-flex", flex: "none", color: "var(--godesk-warning)" } },
            icon("alert-triangle", 12),
          )
        : null,
      el("span", { class: "el-mono", style: { whiteSpace: "nowrap" } }, `${fmtInt(metrics.depth)}/${fmtInt(metrics.maxItems)} 条`),
      el("span", { class: "el-spacer" }),
      el(
        "span",
        {
          class: "el-mono",
          style: { whiteSpace: "nowrap" },
          title: `${fmtBytes(metrics.bytes)} / ${fmtBytes(metrics.maxBytes)}`,
        },
        compactBytesPair(metrics.bytes, metrics.maxBytes),
      ),
    );

    row.append(
      el(
        "div",
        { class: "el-forward-row-queue el-vstack el-gap-2" },
        queueLine,
        progressBar({
          value: metrics.depth,
          max: Math.max(1, metrics.maxItems),
          tone,
          ariaLabel: `${target.name || target.id} 续传队列积压`,
          className: "el-forward-row-bar",
        }),
      ),
    );

    if (errorText) {
      row.append(
        el(
          "div",
          { class: "el-forward-row-error el-hstack el-gap-4", title: errorText, style: { minWidth: "0", color: "var(--godesk-danger)" } },
          el("span", { "aria-hidden": "true", style: { display: "inline-flex", flex: "none", marginTop: "1px" } }, icon("alert-triangle", 12)),
          el("span", { class: "el-truncate", style: { minWidth: "0" } }, errorText),
        ),
      );
    }

    return row;
  }

  function handleRowKeydown(event, targetId) {
    const key = event.key;
    if (key === "Enter" || key === " " || key === "Spacebar") {
      event.preventDefault();
      selectTarget(targetId);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
    const ids = state.visibleTargets.map((target) => target.id);
    if (ids.length === 0) return;
    event.preventDefault();
    const currentIndex = Math.max(0, ids.indexOf(targetId));
    let nextIndex = currentIndex;
    if (key === "ArrowDown") nextIndex = (currentIndex + 1) % ids.length;
    else if (key === "ArrowUp") nextIndex = (currentIndex - 1 + ids.length) % ids.length;
    else if (key === "Home") nextIndex = 0;
    else if (key === "End") nextIndex = ids.length - 1;
    selectTarget(ids[nextIndex], { focusRow: true });
  }

  function updateRowSelection() {
    let firstVisibleId = null;
    for (const [id, node] of rowNodes) {
      if (!firstVisibleId) firstVisibleId = id;
      const selected = id === state.selectedId;
      node.classList.toggle("is-selected", selected);
      node.setAttribute("aria-selected", selected ? "true" : "false");
      node.tabIndex = selected ? 0 : -1;
      node.style.background = selected ? "var(--godesk-selected)" : "";
      node.style.borderRadius = selected ? "var(--el-radius-control)" : "";
    }
    if (firstVisibleId && !rowNodes.has(state.selectedId)) {
      const first = rowNodes.get(firstVisibleId);
      if (first) first.tabIndex = 0;
    }
  }

  function renderList(options = {}) {
    if (!refs.listScroll) return;
    const focusKey = captureFocusKey(refs.listScroll);
    const previousScroll = refs.listScroll.scrollTop;
    const visible = filteredTargets();
    state.visibleTargets = visible;

    if (refs.countHost) {
      const total = state.targets.length;
      const label = total === 0 ? "0" : `${visible.length}/${total}`;
      refs.countHost.replaceChildren(
        badge(label, visible.length === total ? "neutral" : "accent", {
          mono: true,
          title: `显示 ${visible.length} / ${total} 个目标`,
        }),
      );
    }
    if (refs.filterRow) refs.filterRow.hidden = state.targets.length === 0;

    rowNodes.clear();
    if (state.targets.length === 0) {
      refs.listScroll.replaceChildren(buildListEmpty());
    } else if (visible.length === 0) {
      refs.listScroll.replaceChildren(buildNoMatch());
    } else {
      const nodes = visible.map((target) => {
        const node = buildTargetRow(target);
        rowNodes.set(target.id, node);
        return node;
      });
      refs.listScroll.replaceChildren(...nodes);
      updateRowSelection();
    }

    refs.listScroll.scrollTop = options.resetScroll
      ? 0
      : Math.min(previousScroll, Math.max(0, refs.listScroll.scrollHeight - refs.listScroll.clientHeight));
    restoreFocusKey(refs.listScroll, focusKey);
  }

  /* ------------------------------ 详情侧 ------------------------------ */

  function buildDetailPane() {
    const backBtn = button("返回列表", {
      icon: "arrow-left",
      variant: "ghost",
      size: "sm",
      testId: "forward-back",
      onClick: () => backToList(),
    });
    backBtn.classList.add("el-device-back");
    backBtn.hidden = true;

    const detailScroll = el("div", {
      class: "el-forward-detail",
      tabindex: "-1",
      style: {
        flex: "1 1 auto",
        minHeight: "0",
        overflowY: "auto",
        overflowX: "hidden",
        padding: "12px",
      },
    });

    const detailPane = el(
      "div",
      { class: "el-pane-main el-forward-detail-pane", testId: "forward-detail" },
      backBtn,
      detailScroll,
    );

    refs.backBtn = backBtn;
    refs.detailScroll = detailScroll;
    refs.detailPane = detailPane;
    return detailPane;
  }

  function buildDetailEmpty() {
    if (state.targets.length === 0) {
      return emptyState({
        icon: "forward",
        title: "尚未配置数据转发目标",
        description:
          "当前网关没有北向转发配置。完成配置草稿中的 forward_targets 并发布后，MQTT / HTTP / TCP / UDP 目标会显示在这里。",
        testId: "forwarding-empty",
        className: "el-forward-empty",
        actions: [
          {
            label: "刷新列表",
            variant: "primary",
            icon: "refresh",
            onClick: () => void load({ manual: true, force: true }),
            testId: "forward-empty-refresh",
          },
          {
            label: "查看运行概览",
            variant: "secondary",
            icon: "external",
            onClick: () => go("#/overview"),
            testId: "forward-empty-overview",
          },
        ],
      });
    }
    return emptyState({
      icon: "forward",
      title: "选择转发目标",
      description: "从左侧列表选择一个目标，查看连接参数、绑定测点、ACK 语义与续传队列。",
      testId: "forward-detail-empty",
      className: "el-forward-empty",
    });
  }

  function buildDetailHeader(target) {
    const meta = typeMeta(target.type);
    const title = el(
      "h2",
      { class: "el-forward-detail-title", tabindex: "-1", style: { margin: "0", fontSize: "1rem", lineHeight: "1.5rem" } },
      target.name || target.id,
    );
    refs.detailTitle = title;

    const sub = el(
      "div",
      { class: "el-forward-detail-sub el-muted el-wrap" },
      el("span", { class: "el-mono" }, target.id),
      el("span", null, " · "),
      el("span", null, meta.label),
      el("span", null, " · "),
      el("span", null, triggerLabel(target)),
      el("span", null, " · "),
      el("span", null, `ACK ${ackShort(target)}`),
    );

    const badges = el(
      "div",
      { class: "el-forward-detail-badges el-hstack el-wrap el-gap-4" },
      serviceBadge(target.status),
      badge(meta.label, "neutral", { icon: meta.icon }),
      badge(target.enabled ? `已启用 · ${triggerLabel(target)}` : "已停用", target.enabled ? "success" : "disabled", {
        icon: target.enabled ? "check" : "power",
        title: triggerTitle(target),
      }),
    );

    const toggleNode = toggle(
      Boolean(target.enabled),
      (next) => {
        void handleToggle(next);
      },
      {
        ariaLabel: `启用转发目标 ${target.name || target.id}`,
        testId: "forward-enabled-toggle",
        disabled: state.coreOffline,
      },
    );
    const toggleHint = el("span", { class: "el-forward-toggle-hint el-muted" }, toggleHintText(target));
    refs.toggleNode = toggleNode;
    refs.toggleHint = toggleHint;
    const toggleRow = el(
      "div",
      { class: "el-forward-toggle-row el-hstack el-wrap el-gap-8" },
      el("span", { class: "el-forward-toggle-label" }, "运行启停"),
      toggleNode,
      toggleHint,
    );

    const reconnectBtn = button("重连", {
      variant: "secondary",
      size: "sm",
      icon: "refresh",
      testId: "forward-reconnect",
      onClick: () => void handleReconnect(),
    });
    const clearBtn = button("清空队列", {
      variant: "ghost",
      className: "el-btn--danger-ghost",
      size: "sm",
      icon: "trash",
      testId: "forward-clear",
      onClick: () => void handleClear(),
    });
    const samplesBtn = button("积压样例", {
      variant: "ghost",
      size: "sm",
      icon: "list",
      testId: "forward-samples",
      onClick: () => void openSamples(),
    });
    refs.reconnectBtn = reconnectBtn;
    refs.clearBtn = clearBtn;
    refs.samplesBtn = samplesBtn;
    const actions = el(
      "div",
      { class: "el-forward-detail-actions el-hstack el-wrap el-gap-4" },
      reconnectBtn,
      clearBtn,
      samplesBtn,
    );

    const header = el(
      "div",
      {
        class: "el-forward-detail-head el-vstack el-gap-6",
        style: { paddingBottom: "6px", borderBottom: "1px solid var(--godesk-divider)" },
      },
      el(
        "div",
        { class: "el-forward-detail-title-row el-hstack el-wrap el-gap-8", style: { alignItems: "center" } },
        el(
          "span",
          { class: "el-forward-detail-icon", "aria-hidden": "true", style: { display: "inline-flex", flex: "none", color: "var(--godesk-accent)" } },
          icon(meta.icon, 20),
        ),
        title,
      ),
      sub,
      badges,
      toggleRow,
      actions,
    );

    return header;
  }

  function toggleHintText(target) {
    if (state.coreOffline) return "核心离线：启停写操作已禁用。";
    if (state.action === "toggle") return "正在写入配置草稿…";
    if (!target.enabled) return "目标已停用，不产生新的发送；改动需发布后生效。";
    return "启停改动写入配置草稿，发布后生效。";
  }

  function buildDetailNotices(target) {
    const nodes = [];
    if (state.coreOffline) {
      nodes.push(
        toneNotice(
          "danger",
          "plug",
          "核心服务离线：当前展示最后已知的转发运行态；启停、重连与清空队列等写操作已禁用，恢复核心连接后自动恢复。",
          "forward-core-offline-hint",
        ),
      );
    }
    if (state.storageDegraded) {
      nodes.push(
        toneNotice(
          "warning",
          "disk",
          "存储降级：磁盘空间不足，低优先级转发入队已暂停，积压可能持续增长；请清理磁盘或调整入队策略。",
          "forward-storage-hint",
        ),
      );
    }
    if (target.enabled !== false && (target.status === "error" || target.status === "reconnecting")) {
      const message = target.last_error ? String(target.last_error) : "正在等待重新连接";
      nodes.push(
        toneNotice(
          target.status === "error" ? "danger" : "warning",
          "plug",
          `连接异常：${message}`,
          "forward-connection-warning",
        ),
      );
    }
    if (isBacklogWarning(target)) {
      const metrics = backlogMetrics(target);
      const severe = metrics.itemPct >= 90 || metrics.bytePct >= 90;
      const tail =
        target.status === "reconnecting"
          ? "目标重连中，恢复后按批次续传。"
          : "排空后自动恢复，请检查对端服务与网络。";
      const evicted = metrics.evicted > 0 ? ` 已因容量淘汰 ${fmtInt(metrics.evicted)} 条。` : "";
      nodes.push(
        toneNotice(
          severe ? "danger" : "warning",
          "inbox",
          `续传队列积压 ${fmtInt(metrics.depth)} 条（容量 ${fmtPercent(metrics.itemPct, 0)}），字节 ${fmtBytes(
            metrics.bytes,
          )} / ${fmtBytes(metrics.maxBytes)}；${tail}${evicted}`,
          "forward-backlog-warning",
        ),
      );
    }
    if (target.enabled === false) {
      nodes.push(
        toneNotice(
          "info",
          "power",
          "目标已停用：不产生新的发送与积压；启停改动需发布后生效。",
          "forward-disabled-hint",
        ),
      );
    }
    if (nodes.length === 0) return null;
    return el("div", { class: "el-forward-notices el-vstack el-gap-4" }, ...nodes);
  }

  function connectionRow(label, value, note, options = {}) {
    return {
      label,
      value: value === undefined || value === null || value === "" ? "—" : value,
      note: note || "",
      mono: Boolean(options.mono),
      secret: Boolean(options.secret),
      isSet: Boolean(options.isSet),
      title: options.title,
    };
  }

  function secretCell(value, isSet) {
    const configured = isSet || (typeof value === "string" && value !== "");
    if (!configured) return el("span", { class: "el-muted" }, "未设置");
    return el(
      "span",
      { class: "el-forward-secret el-hstack el-gap-4", title: "敏感字段已脱敏，仅显示是否已配置" },
      el(
        "span",
        { class: "el-muted", "aria-hidden": "true", style: { display: "inline-flex", flex: "none" } },
        icon("lock", 12),
      ),
      el("span", { class: "el-mono" }, "***"),
      el("span", { class: "el-muted" }, "（已脱敏）"),
    );
  }

  function buildConnectionRows(target) {
    const connection = target.connection || {};
    const rows = [];
    if (target.type === "mqtt") {
      rows.push(connectionRow("Broker", connection.broker, "MQTT 接入地址", { mono: true }));
      rows.push(connectionRow("客户端 ID", connection.client_id, "Broker 侧会话标识", { mono: true }));
      rows.push(connectionRow("发布主题", connection.topic, "遥测数据发布主题", { mono: true }));
      rows.push(connectionRow("QoS", connection.qos, "决定 PUBACK 可靠性", { mono: true }));
      rows.push(connectionRow("用户名", connection.username, "非敏感字段", { mono: true }));
      rows.push(
        connectionRow("密码", connection.password, "敏感字段，仅显示是否设置", {
          secret: true,
          isSet: connection.password_set,
        }),
      );
      rows.push(connectionRow("控制订阅主题", connection.control_sub_topic, "远端控制请求", { mono: true }));
      rows.push(connectionRow("控制确认主题", connection.control_ack_topic, "控制回执发布", { mono: true }));
      rows.push(connectionRow("Keepalive", connection.keepalive_sec ? `${fmtInt(connection.keepalive_sec)} s` : "—", "心跳周期", { mono: true }));
      rows.push(
        connectionRow(
          "会话",
          connection.clean_session === undefined ? "—" : connection.clean_session ? "清理会话" : "保持会话",
          "clean_session",
        ),
      );
      rows.push(connectionRow("TLS", connection.tls ? "启用" : "未启用", "传输加密"));
      rows.push(connectionRow("连接建立", connection.connected_at ? fmtDateTime(connection.connected_at) : "—", "当前连接建立时间", { mono: true }));
      rows.push(connectionRow("重连次数", fmtInt(connection.reconnect_attempts), "运行态计数", { mono: true }));
      return { rows, hasSecrets: true };
    }
    if (target.type === "http") {
      rows.push(connectionRow("URL", connection.url, "批量上报地址", { mono: true }));
      rows.push(connectionRow("方法", connection.method, "HTTP 方法", { mono: true }));
      rows.push(
        connectionRow(
          "请求头",
          Array.isArray(connection.header_names) && connection.header_names.length > 0
            ? connection.header_names.join("、")
            : "—",
          "仅显示头名称",
        ),
      );
      rows.push(
        connectionRow("Authorization", connection.authorization, "敏感字段，仅显示是否设置", {
          secret: true,
          isSet: connection.authorization_set,
        }),
      );
      rows.push(connectionRow("超时", connection.timeout_ms ? `${fmtInt(connection.timeout_ms)} ms` : "—", "单次请求超时", { mono: true }));
      rows.push(connectionRow("最近状态码", connection.last_status_code, "最近一次响应", { mono: true }));
      rows.push(connectionRow("连接建立", connection.connected_at ? fmtDateTime(connection.connected_at) : "—", "最近成功建链时间", { mono: true }));
      rows.push(connectionRow("重连次数", fmtInt(connection.reconnect_attempts), "运行态计数", { mono: true }));
      return { rows, hasSecrets: true };
    }
    if (target.type === "tcp_custom") {
      rows.push(connectionRow("主机", connection.host, "TCP 对端主机", { mono: true }));
      rows.push(connectionRow("端口", connection.port, "TCP 对端端口", { mono: true }));
      rows.push(connectionRow("连接超时", connection.connect_timeout_ms ? `${fmtInt(connection.connect_timeout_ms)} ms` : "—", "建链超时", { mono: true }));
      rows.push(connectionRow("ACK 模式", connection.ack_mode, "应用层确认策略", { mono: true }));
      rows.push(connectionRow("期望应答", connection.ack_expect_hex, "匹配应答字节", { mono: true }));
      rows.push(connectionRow("ACK 超时", connection.ack_timeout_ms ? `${fmtInt(connection.ack_timeout_ms)} ms` : "—", "等待匹配应答", { mono: true }));
      rows.push(
        connectionRow("认证 Token", connection.auth_token, "敏感字段，仅显示是否设置", {
          secret: true,
          isSet: connection.auth_token_set,
        }),
      );
      rows.push(connectionRow("连接建立", connection.connected_at ? fmtDateTime(connection.connected_at) : "—", "当前连接建立时间", { mono: true }));
      rows.push(connectionRow("重连次数", fmtInt(connection.reconnect_attempts), "运行态计数", { mono: true }));
      rows.push(
        connectionRow(
          "下次重试",
          connection.next_retry_in_ms > 0 ? `约 ${fmtDuration(connection.next_retry_in_ms)} 后` : "—",
          "重连退避",
          { mono: true },
        ),
      );
      return { rows, hasSecrets: true };
    }
    if (target.type === "udp_custom") {
      rows.push(connectionRow("主机", connection.host, "UDP 对端主机", { mono: true }));
      rows.push(connectionRow("端口", connection.port, "UDP 对端端口", { mono: true }));
      rows.push(connectionRow("ACK 模式", connection.ack_mode, "UDP 无连接，依赖应用层确认", { mono: true }));
      rows.push(
        connectionRow(
          "最大数据报",
          connection.max_datagram_bytes ? `${fmtInt(connection.max_datagram_bytes)} B` : "—",
          "单包负载上限",
          { mono: true },
        ),
      );
      rows.push(
        connectionRow(
          "严格源地址",
          connection.strict_source === undefined ? "—" : connection.strict_source ? "启用" : "关闭",
          "是否校验来源",
        ),
      );
      rows.push(connectionRow("最近发送", connection.last_send_at ? fmtDateTime(connection.last_send_at) : "—", "最近一次写出时间", { mono: true }));
      return { rows, hasSecrets: false };
    }
    return { rows, hasSecrets: false };
  }

  function buildConnectionSection(target) {
    const { rows, hasSecrets } = buildConnectionRows(target);
    const tableNode = table({
      testId: "forward-connection",
      ariaLabel: "连接参数表",
      dense: true,
      rows,
      rowKey: (row) => row.label,
      columns: [
        { key: "label", label: "参数", width: 120, render: (row) => el("span", null, row.label) },
        {
          key: "value",
          label: "值",
          render: (row) => {
            if (row.secret) return secretCell(row.value, row.isSet);
            return el(
              "span",
              { class: row.mono ? "el-mono" : "", title: row.title || (row.mono ? String(row.value) : undefined) },
              String(row.value),
            );
          },
        },
        {
          key: "note",
          label: "说明",
          width: 170,
          render: (row) => el("span", { class: "el-muted" }, row.note || "—"),
        },
      ],
      empty: "该协议暂无可展示的连接参数",
    });

    const children = [tableNode];
    if (hasSecrets) {
      children.push(
        el(
          "div",
          {
            class: "el-forward-secret-note el-hstack el-gap-4 el-muted",
            testId: "forward-secret-note",
            style: { fontSize: "var(--el-text-caption)", lineHeight: "var(--el-text-caption-lh)" },
          },
          el("span", { "aria-hidden": "true", style: { display: "inline-flex", flex: "none" } }, icon("lock", 12)),
          el(
            "span",
            null,
            "密码 / Token / Authorization 等敏感字段已脱敏为 ***；界面仅显示是否已配置，完整值不会通过读取接口返回。",
          ),
        ),
      );
    }
    return section("连接参数", el("div", { class: "el-forward-connection-body el-vstack el-gap-6" }, ...children), {
      description: "连接参数来自运行态快照，敏感字段仅展示脱敏占位。",
      className: "el-forward-section",
    });
  }

  function registerPointCell(key, point) {
    const valueNode = el("span", { class: "el-mono el-num el-forward-point-value", style: { display: "block", textAlign: "end" } });
    const qualityHost = el("span", { class: "el-forward-point-quality" });
    const cells = { valueNode, qualityHost };
    pointCells.set(key, cells);
    applyPointCell(cells, point);
    return cells;
  }

  function applyPointCell(cells, point) {
    if (!cells) return;
    if (!point) {
      cells.valueNode.textContent = "—";
      cells.valueNode.title = "快照中未找到该测点";
      cells.qualityHost.replaceChildren(el("span", { class: "el-muted" }, "—"));
      return;
    }
    cells.valueNode.textContent = pointValueText(point);
    const sampled = point.sampled_at ? fmtDateTime(point.sampled_at) : "—";
    let title = `采集于 ${sampled}`;
    if (point.quality !== "good" && point.last_good_str !== undefined) {
      title += ` · 最后有效值 ${fmtValueStr(point.last_good_value, point.last_good_str)}`;
      if (point.last_good_at) title += ` @ ${fmtDateTime(point.last_good_at)}`;
    }
    cells.valueNode.title = title;
    if (point.quality) cells.qualityHost.replaceChildren(qualityBadge(point.quality));
    else cells.qualityHost.replaceChildren(el("span", { class: "el-muted" }, "—"));
  }

  function syncPointCells() {
    for (const [key, cells] of pointCells) {
      applyPointCell(cells, state.pointMap.get(key) || null);
    }
  }

  function openPoint(deviceId, pointId) {
    if (!deviceId) return;
    const params = new URLSearchParams();
    params.set("device", deviceId);
    params.set("tab", "points");
    if (pointId) params.set("point", pointId);
    go(`#/devices?${params.toString()}`);
  }

  function buildPointsSection(target) {
    const sourceKeys = Array.isArray(target.points) ? target.points : [];
    const keys = Array.from(new Set(sourceKeys.filter((key) => key !== null && key !== undefined).map(String)));
    const rows = keys.map((key) => {
      const parts = splitPointKey(key);
      const point = state.pointMap.get(key) || null;
      const cells = registerPointCell(key, point);
      return { key, deviceId: parts.deviceId, pointId: parts.pointId, point, cells };
    });

    const tableNode = table({
      testId: "forward-points",
      ariaLabel: "绑定测点列表",
      dense: true,
      rows,
      rowKey: (row) => row.key,
      rowTestId: (row) => `forward-point-row-${safeId(row.key)}`,
      onRowClick: (row) => openPoint(row.deviceId, row.pointId),
      columns: [
        {
          key: "name",
          label: "测点",
          render: (row) => {
            const point = row.point;
            const address =
              point && Number.isFinite(Number(point.address))
                ? `${formatAddress(Number(point.address), "offset")} · ${point.data_type || "—"} · ${point.byte_order || "—"}`
                : "快照中未找到该测点";
            return el(
              "div",
              { class: "el-forward-point-cell el-vstack el-gap-2", style: { minWidth: "0" } },
              el(
                "span",
                { class: "el-forward-point-name el-truncate", title: point ? point.name : row.key },
                point ? point.name : row.key,
              ),
              el("span", { class: "el-forward-point-key el-mono el-muted el-truncate", title: row.key }, row.key),
              el("span", { class: "el-forward-point-meta el-mono el-muted el-truncate", title: address }, address),
            );
          },
        },
        {
          key: "quality",
          label: "质量",
          width: 84,
          render: (row) => row.cells.qualityHost,
        },
        {
          key: "value",
          label: "当前值",
          width: 112,
          align: "right",
          render: (row) => row.cells.valueNode,
        },
        {
          key: "device",
          label: "设备",
          width: 112,
          render: (row) => el("span", { class: "el-truncate", title: row.point ? row.point.device_name : row.deviceId }, row.point ? row.point.device_name : row.deviceId || "—"),
        },
        {
          key: "open",
          label: "操作",
          width: 52,
          render: (row) =>
            iconButton(
              "external",
              `在设备管理中查看 ${row.point ? row.point.name : row.key}`,
              (event) => {
                if (event && event.stopPropagation) event.stopPropagation();
                openPoint(row.deviceId, row.pointId);
              },
              { size: "sm", testId: `forward-point-open-${safeId(row.key)}` },
            ),
        },
      ],
      empty: "该目标尚未绑定测点",
    });

    const children = [tableNode];
    if (!state.snapshotAvailable && keys.length > 0) {
      children.push(toneNotice("info", "info", "测点快照暂不可用，当前仅显示绑定键。", "forward-points-unavailable"));
    } else {
      children.push(
        el(
          "div",
          { class: "el-forward-points-note el-muted", style: { fontSize: "var(--el-text-caption)", lineHeight: "var(--el-text-caption-lh)" } },
          "点击测点行可在设备管理中打开对应测点；值来自最近一次采集快照。",
        ),
      );
    }

    return section(
      "绑定测点",
      el("div", { class: "el-forward-points-body el-vstack el-gap-6" }, ...children),
      {
        description: keys.length > 0 ? `${fmtInt(keys.length)} 个测点绑定到该目标` : "尚未绑定测点",
        className: "el-forward-section",
      },
    );
  }

  function buildFormatSection(target) {
    const pairs = [
      {
        label: "报文格式",
        value: el(
          "span",
          { class: "el-hstack el-wrap el-gap-4" },
          el("span", null, formatLabel(target.format)),
          el("span", { class: "el-mono el-muted" }, target.format ? String(target.format) : "—"),
        ),
      },
      {
        label: "转换脚本",
        value: target.transform_script_id || "未绑定（使用内置格式）",
        mono: Boolean(target.transform_script_id),
      },
    ];
    const children = [kvList(pairs, { testId: "forward-format" })];
    children.push(
      codeBlock(buildFormatSample(target), {
        title: "编码预览（示例）",
        copyable: true,
        maxHeight: 190,
      }),
    );
    return section("格式与转换脚本", el("div", { class: "el-forward-format-body el-vstack el-gap-6" }, ...children), {
      description: target.transform_script_id
        ? "转换脚本优先于默认字段映射；脚本变更需通过配置草稿发布。"
        : "未绑定转换脚本，按内置格式直接编码；示例不含真实敏感值。",
      className: "el-forward-section",
    });
  }

  function buildAckSection(target) {
    const ack = target.ack || { label: "—", reliable: false, detail: "缺少 ACK 元数据。" };
    const reliable = Boolean(ack.reliable);
    const pairs = [
      {
        label: "ACK 语义",
        value: badge(ack.label || "—", reliable ? "success" : "warning", {
          icon: reliable ? "check-circle" : "alert-triangle",
        }),
      },
      {
        label: "可靠性",
        value: reliable ? "可靠确认（收到确认后出队）" : "尽力而为（无应用层确认）",
        tone: reliable ? "success" : "warning",
      },
      {
        label: "出队策略",
        value: reliable ? "收到确认后删除队列记录；失败按指数退避重试" : "写出即从队列删除；网络或对端异常时可能丢失",
      },
    ];
    const children = [kvList(pairs, { testId: "forward-ack" })];
    if (!reliable) {
      children.push(
        toneNotice(
          "warning",
          "alert-triangle",
          `当前 ACK 语义不可靠：${ack.detail || "无应用层确认，无法保证送达。"}`,
          "forward-ack-warning",
        ),
      );
    }
    return section("ACK 与可靠性", el("div", { class: "el-forward-ack-body el-vstack el-gap-6" }, ...children), {
      description: ack.detail || "",
      className: "el-forward-section",
    });
  }

  function buildQueueSection(target) {
    const metrics = backlogMetrics(target);
    const tone = backlogTone(target);
    const children = [];

    if (isBacklogWarning(target)) {
      children.push(
        el(
          "div",
          { class: "el-forward-queue-warning el-hstack el-gap-4 el-muted", style: { color: "var(--godesk-warning)" } },
          el("span", { "aria-hidden": "true", style: { display: "inline-flex", flex: "none" } }, icon("alert-triangle", 13)),
          el("span", null, "队列积压较高，排空后自动恢复；请检查对端服务与网络。"),
        ),
      );
    }

    children.push(
      el(
        "div",
        { class: "el-forward-queue-bars el-vstack el-gap-6" },
        progressBar({
          label: `积压条数 ${fmtInt(metrics.depth)} / ${fmtInt(metrics.maxItems)}`,
          value: metrics.depth,
          max: Math.max(1, metrics.maxItems),
          tone,
          showValue: true,
          testId: "forward-queue-items",
          className: "el-forward-queue-bar",
        }),
        progressBar({
          label: `字节配额 ${fmtBytes(metrics.bytes)} / ${fmtBytes(metrics.maxBytes)}`,
          value: metrics.bytes,
          max: Math.max(1, metrics.maxBytes),
          tone,
          showValue: true,
          testId: "forward-queue-bytes",
          className: "el-forward-queue-bar",
        }),
      ),
    );

    children.push(
      kvList(
        [
          { label: "当前积压", value: `${fmtInt(metrics.depth)} 条`, mono: true, tone: isBacklogWarning(target) ? "warning" : undefined },
          { label: "字节占用", value: `${fmtBytes(metrics.bytes)} / ${fmtBytes(metrics.maxBytes)}`, mono: true },
          { label: "累计发送", value: fmtInt(metrics.sent), mono: true },
          { label: "累计失败", value: fmtInt(metrics.failed), mono: true, tone: metrics.failed > 0 ? "warning" : undefined },
          { label: "容量淘汰", value: fmtInt(metrics.evicted), mono: true, tone: metrics.evicted > 0 ? "warning" : undefined },
          { label: "容量上限", value: `${fmtInt(metrics.maxItems)} 条`, mono: true },
          { label: "字节上限", value: fmtBytes(metrics.maxBytes), mono: true },
        ],
        { testId: "forward-queue" },
      ),
    );

    return section("续传队列与统计", el("div", { class: "el-forward-queue-body el-vstack el-gap-6" }, ...children), {
      description: "独立续传队列；ACK 确认成功后才删除记录，容量淘汰会丢失未发送数据。",
      className: "el-forward-section",
    });
  }

  function buildTimingSection(target) {
    const connection = target.connection || {};
    const lastError =
      target.enabled === false ? "目标已停用" : target.last_error ? String(target.last_error) : "—";
    const retryMs = num(connection.next_retry_in_ms, 0);
    const pairs = [
      { label: "触发策略", value: triggerLabel(target), title: triggerTitle(target) },
      {
        label: "上次发送",
        value: target.last_sent_at
          ? `${fmtDateTime(target.last_sent_at)}（${fmtRelative(target.last_sent_at)}）`
          : "—",
        mono: true,
      },
      {
        label: "连接建立",
        value: connection.connected_at ? fmtDateTime(connection.connected_at) : "—",
        mono: true,
      },
      {
        label: "下次重试",
        value: retryMs > 0 ? `约 ${fmtDuration(retryMs)} 后` : "—",
        mono: true,
      },
      { label: "重连尝试", value: fmtInt(connection.reconnect_attempts), mono: true },
      {
        label: "最近错误",
        value: lastError,
        tone: lastError !== "—" && lastError !== "目标已停用" ? "danger" : undefined,
        title: lastError,
      },
    ];
    const children = [kvList(pairs, { testId: "forward-timing" })];
    if (target.enabled !== false && target.last_error) {
      children.push(
        toneNotice(
          target.status === "error" ? "danger" : "warning",
          "alert-triangle",
          `最近发送错误：${target.last_error}`,
          "forward-last-error",
        ),
      );
    }
    return section("发送时序与最近错误", el("div", { class: "el-forward-timing-body el-vstack el-gap-6" }, ...children), {
      description: "时间为网关本地时间；重试由目标队列按指数退避驱动。",
      className: "el-forward-section",
    });
  }

  function renderDetail(options = {}) {
    if (!refs.detailScroll) return;
    const focusKey = captureFocusKey(refs.detailScroll);
    const previousScroll = refs.detailScroll.scrollTop;
    const target = getSelectedTarget();

    pointCells.clear();
    refs.reconnectBtn = null;
    refs.clearBtn = null;
    refs.samplesBtn = null;
    refs.toggleNode = null;
    refs.toggleHint = null;
    refs.detailTitle = null;

    if (!target) {
      refs.detailScroll.replaceChildren(buildDetailEmpty());
      refs.detailScroll.scrollTop = 0;
      return;
    }

    const nodes = [];
    nodes.push(buildDetailHeader(target));
    const notices = buildDetailNotices(target);
    if (notices) nodes.push(notices);
    nodes.push(buildConnectionSection(target));
    nodes.push(buildPointsSection(target));
    nodes.push(buildFormatSection(target));
    nodes.push(buildAckSection(target));
    nodes.push(buildQueueSection(target));
    nodes.push(buildTimingSection(target));

    refs.detailScroll.replaceChildren(
      el("div", { class: "el-forward-detail-stack el-vstack el-gap-8" }, ...nodes),
    );
    refs.detailScroll.scrollTop = options.resetScroll ? 0 : previousScroll;
    updateActionState();
    restoreFocusKey(refs.detailScroll, focusKey);
    if (options.focusTitle && refs.detailTitle) focusNode(refs.detailTitle);
    syncPointCells();
  }

  function updateActionState() {
    const target = getSelectedTarget();
    if (!target) return;
    const metrics = backlogMetrics(target);
    const busy = state.action !== null;
    if (refs.reconnectBtn) {
      refs.reconnectBtn.disabled = state.coreOffline || target.enabled === false || busy;
      refs.reconnectBtn.title = state.coreOffline
        ? "核心服务离线，重连不可用"
        : target.enabled === false
          ? "目标已停用，先启用后再重连"
          : "请求重新建立连接，不写入配置草稿";
    }
    if (refs.clearBtn) {
      refs.clearBtn.disabled = state.coreOffline || metrics.depth <= 0 || busy;
      refs.clearBtn.title = state.coreOffline
        ? "核心服务离线，清空队列不可用"
        : metrics.depth <= 0
          ? "队列为空，无需清空"
          : `清空 ${fmtInt(metrics.depth)} 条积压（不可恢复）`;
    }
    if (refs.toggleNode) refs.toggleNode.disabled = state.coreOffline;
    if (refs.toggleHint) refs.toggleHint.textContent = toggleHintText(target);
    if (refs.samplesBtn) refs.samplesBtn.disabled = false;
  }

  /* ------------------------------ 布局与选中 ------------------------------ */

  function applyLayout() {
    if (!refs.twoPane) return;
    if (refs.view) refs.view.dataset.bp = state.bp;
    if (state.bp === "sm") {
      refs.twoPane.dataset.pane = state.mobilePane;
      if (refs.backBtn) refs.backBtn.hidden = false;
    } else {
      delete refs.twoPane.dataset.pane;
      if (refs.backBtn) refs.backBtn.hidden = true;
    }
  }

  function syncQueryTarget() {
    if (!state.selectedId) return;
    try {
      if (typeof ctx.setQuery === "function") ctx.setQuery({ target: state.selectedId });
    } catch (error) {
      console.warn("[forwarding] 更新路由参数失败", error);
    }
  }

  function selectTarget(targetId, options = {}) {
    if (destroyed) return;
    const exists = state.targets.some((target) => target.id === targetId);
    if (!exists) return;
    const changed = state.selectedId !== targetId;
    if (!changed && state.bp !== "sm") return;

    state.selectedId = targetId;
    if (state.bp === "sm") state.mobilePane = "main";
    applyLayout();
    updateRowSelection();
    renderDetail({ focusTitle: state.bp === "sm", resetScroll: changed });
    if (options.focusRow && state.bp !== "sm") {
      const node = rowNodes.get(targetId);
      if (node) focusNode(node);
    }
    syncQueryTarget();
  }

  function backToList() {
    state.mobilePane = "aside";
    applyLayout();
    const node = rowNodes.get(state.selectedId);
    if (node) {
      focusNode(node);
    } else if (state.targets.length === 0 && refs.listScroll) {
      focusNode(refs.listScroll);
    } else if (refs.searchWrap && refs.searchWrap.input) {
      focusNode(refs.searchWrap.input);
    }
  }

  /* ------------------------------ 摘要/状态 ------------------------------ */

  function updateSummary() {
    if (!refs.summaryHost) return;
    const total = state.targets.length;
    const trouble = state.targets.filter(
      (target) => target.status === "error" || target.status === "reconnecting",
    ).length;
    const backlog = state.targets.reduce((sum, target) => sum + num(target.queue && target.queue.depth, 0), 0);
    const nodes = [badge(`${fmtInt(total)} 个目标`, "neutral", { icon: "forward" })];
    if (total > 0) {
      nodes.push(
        trouble > 0
          ? badge(`${fmtInt(trouble)} 个异常`, "warning", { icon: "alert-triangle", dot: true })
          : badge("无连接异常", "success", { icon: "check-circle" }),
      );
    }
    nodes.push(
      badge(`积压 ${fmtInt(backlog)} 条`, backlog > 0 ? "info" : "neutral", { icon: "inbox" }),
    );
    if (state.storageDegraded) nodes.push(badge("存储降级", "warning", { icon: "disk" }));
    if (state.coreOffline) nodes.push(badge("核心离线", "danger", { icon: "plug" }));
    refs.summaryHost.replaceChildren(...nodes);
  }

  function updateStatus() {
    if (!refs.statusText) return;
    if (!state.lastLoadedAt) {
      refs.statusText.textContent = state.refreshError ? "加载失败" : "加载中…";
      refs.statusText.title = "";
      refs.statusText.style.color = state.refreshError ? "var(--godesk-danger)" : "";
      return;
    }
    const frozen = state.coreOffline;
    let text = frozen
      ? `最后已知 ${fmtTime(state.lastLoadedAt, false)} · 已冻结`
      : `更新于 ${fmtTime(state.lastLoadedAt, false)}`;
    if (state.refreshError) text += " · 刷新失败";
    refs.statusText.textContent = text;
    refs.statusText.title = fmtDateTime(state.lastLoadedAt);
    refs.statusText.style.color = state.refreshError
      ? "var(--godesk-danger)"
      : frozen
        ? "var(--godesk-warning)"
        : "";
  }

  function renderFatal(error) {
    state.layoutBuilt = false;
    state.renderedSignature = "";
    pointCells.clear();
    rowNodes.clear();
    if (refs.content) {
      refs.content.classList.remove("el-content--fill");
      refs.content.replaceChildren(
        errorState(error, () => {
          void load({ force: true, initial: true });
        }),
      );
    }
    if (refs.summaryHost) refs.summaryHost.replaceChildren();
    updateStatus();
  }

  /* ------------------------------ 布局构建 ------------------------------ */

  function buildLayout() {
    refs.content.classList.add("el-content--fill");
    buildAside();
    buildDetailPane();
    refs.twoPane = el(
      "div",
      { class: "el-two-pane el-forward-pane" },
      refs.aside,
      refs.detailPane,
    );
    refs.content.replaceChildren(refs.twoPane);
    state.layoutBuilt = true;
    applyLayout();
    renderList();
    renderDetail();
    updateSummary();
    updateStatus();
    state.renderedSignature = currentSignature();
  }

  /* ------------------------------ 写操作 ------------------------------ */

  async function handleToggle(next) {
    const target = getSelectedTarget();
    if (destroyed || !target || state.action) return;
    if (state.coreOffline) {
      notify("核心服务离线，启停写操作已禁用。", { tone: "warning" });
      renderDetail();
      return;
    }
    if (!dc || !dc.forwarding) return;

    state.action = "toggle";
    if (refs.toggleHint) refs.toggleHint.textContent = "正在写入配置草稿…";
    updateActionState();

    try {
      await dc.forwarding.updateTarget(target.id, { enabled: Boolean(next) });
      if (destroyed) return;
      notify(
        `已写入草稿：${next ? "启用" : "停用"}「${target.name || target.id}」，发布后生效。`,
        { tone: "success", title: "草稿已更新" },
      );
    } catch (error) {
      if (destroyed) return;
      const message = error && error.message ? error.message : String(error);
      console.warn("[forwarding] 启停写入失败：" + message);
      notify(`启停写入失败：${message}`, { tone: "danger" });
    } finally {
      state.action = null;
    }
    if (!destroyed) await load({ force: true });
  }

  async function handleReconnect() {
    const target = getSelectedTarget();
    if (destroyed || !target || state.action) return;
    if (state.coreOffline) {
      notify("核心服务离线，无法发起重连。", { tone: "warning" });
      return;
    }
    if (target.enabled === false) {
      notify("目标已停用，未发起重连。", { tone: "info" });
      return;
    }
    if (!dc || !dc.forwarding) return;

    state.action = "reconnect";
    updateActionState();
    if (refs.reconnectBtn) setBusy(refs.reconnectBtn, true);

    try {
      const result = await dc.forwarding.reconnect(target.id);
      if (destroyed) return;
      if (result && result.status === "disabled") {
        notify("目标已停用，未发起重连。", { tone: "info" });
      } else {
        notify(`已重新连接「${target.name || target.id}」。`, { tone: "success", title: "重连完成" });
      }
    } catch (error) {
      if (destroyed) return;
      const message = error && error.message ? error.message : String(error);
      console.warn("[forwarding] 重连失败：" + message);
      notify(`重连失败：${message}`, { tone: "danger" });
    } finally {
      state.action = null;
      if (refs.reconnectBtn && refs.reconnectBtn.isConnected) setBusy(refs.reconnectBtn, false);
    }
    if (!destroyed) await load({ force: true });
  }

  async function handleClear() {
    const target = getSelectedTarget();
    if (destroyed || !target || state.action) return;
    if (state.coreOffline) {
      notify("核心服务离线，清空队列不可用。", { tone: "warning" });
      return;
    }
    if (!dc || !dc.forwarding) return;
    const metrics = backlogMetrics(target);
    if (metrics.depth <= 0) {
      notify("队列为空，无需清空。", { tone: "info" });
      return;
    }

    const confirmed = await askConfirm({
      title: "清空续传队列",
      message: `将清空「${target.name || target.id}」续传队列中的 ${fmtInt(metrics.depth)} 条积压（${fmtBytes(
        metrics.bytes,
      )}）。该操作不可恢复：未发送的积压数据将被永久丢弃，已成功送达的消息不受影响。`,
      details: {
        target_id: target.id,
        depth: metrics.depth,
        bytes: metrics.bytes,
        max_items: metrics.maxItems,
        max_bytes: metrics.maxBytes,
        irreversible: true,
      },
      confirmLabel: "清空队列",
      cancelLabel: "取消",
      danger: true,
      testId: "forward-clear-confirm-dialog",
      confirmTestId: "forward-clear-confirm",
    });
    if (!confirmed || destroyed) return;

    state.action = "clear";
    updateActionState();
    if (refs.clearBtn) setBusy(refs.clearBtn, true);

    try {
      await dc.forwarding.clearQueue(target.id);
      if (destroyed) return;
      notify(
        `已清空「${target.name || target.id}」的 ${fmtInt(metrics.depth)} 条积压（${fmtBytes(metrics.bytes)}），该操作不可恢复。`,
        { tone: "success", title: "队列已清空" },
      );
    } catch (error) {
      if (destroyed) return;
      const message = error && error.message ? error.message : String(error);
      console.warn("[forwarding] 清空队列失败：" + message);
      notify(`清空队列失败：${message}`, { tone: "danger" });
    } finally {
      state.action = null;
      if (refs.clearBtn && refs.clearBtn.isConnected) setBusy(refs.clearBtn, false);
    }
    if (!destroyed) await load({ force: true });
  }

  /* ------------------------------ 积压样例模态 ------------------------------ */

  function buildSamplesContent(target, samples, warningText) {
    const list = Array.isArray(samples) ? samples.slice() : [];
    const nodes = [];
    if (warningText) {
      nodes.push(toneNotice("warning", "alert-triangle", warningText, "forward-samples-warning"));
    }
    if (list.length === 0) {
      nodes.push(
        emptyState({
          icon: "inbox",
          title: "暂无积压样例",
          description: "当前目标没有可展示的队列样例（队列可能为空）。",
          testId: "forward-samples-empty",
          className: "el-forward-empty",
        }),
      );
      return nodes;
    }
    const sampleTable = table({
      testId: "forward-samples-table",
      ariaLabel: "续传队列积压样例",
      dense: true,
      rows: list,
      rowKey: (row, index) => row.msg_id || index,
      rowTestId: (row, index) => `forward-sample-row-${safeId(row.msg_id || index)}`,
      columns: [
        {
          key: "ts",
          label: "时间",
          width: 142,
          mono: true,
          render: (row) =>
            el("span", { class: "el-mono", title: row.ts ? fmtDateTime(row.ts) : "" }, row.ts ? fmtDateTime(row.ts) : "—"),
        },
        {
          key: "msg_id",
          label: "消息 ID",
          width: 168,
          mono: true,
          render: (row) =>
            el(
              "span",
              {
                class: "el-mono el-forward-sample-msgid el-truncate",
                title: String(row.msg_id || ""),
                style: { display: "block", maxWidth: "100%" },
              },
              String(row.msg_id || "—"),
            ),
        },
        {
          key: "bytes",
          label: "字节",
          width: 64,
          align: "right",
          render: (row) => el("span", { class: "el-mono el-num" }, fmtBytes(row.bytes)),
        },
        {
          key: "preview",
          label: "报文预览",
          render: (row) =>
            el(
              "span",
              {
                class: "el-mono el-forward-sample-preview el-truncate",
                title: String(row.preview || ""),
                style: { display: "block", maxWidth: "200px" },
              },
              String(row.preview || "—"),
            ),
        },
        {
          key: "status",
          label: "状态",
          width: 84,
          render: (row) => {
            const meta = SAMPLE_STATUS_META[row.status] || { label: String(row.status || "未知"), tone: "neutral", icon: "circle" };
            return badge(meta.label, meta.tone, { icon: meta.icon, title: String(row.status || "") });
          },
        },
      ],
      empty: "暂无积压样例",
    });
    nodes.push(sampleTable);
    nodes.push(
      el(
        "div",
        { class: "el-forward-samples-note el-muted", style: { fontSize: "var(--el-text-caption)", lineHeight: "var(--el-text-caption-lh)" } },
        `共 ${fmtInt(list.length)} 条样例；样例仅展示队列头部记录，不代表全部积压。当前队列积压 ${fmtInt(
          backlogMetrics(target).depth,
        )} 条。`,
      ),
    );
    return nodes;
  }

  async function openSamples() {
    const target = getSelectedTarget();
    if (destroyed || !target) return;
    if (state.openModal) {
      try {
        state.openModal.close("reopen");
      } catch {
        /* 已关闭的模态忽略 */
      }
      state.openModal = null;
    }

    const bodyHost = el("div", { class: "el-forward-samples-body el-vstack el-gap-8" });
    const handle = openSamplesModal(target, bodyHost);
    state.openModal = handle;
    bodyHost.append(loadingState("正在读取积压样例…"));

    try {
      const samples = await dc.forwarding.getQueueSamples(target.id);
      if (destroyed || !handle.element.isConnected) return;
      bodyHost.replaceChildren(...buildSamplesContent(target, samples, ""));
    } catch (error) {
      if (destroyed || !handle.element.isConnected) return;
      const message = error && error.message ? error.message : String(error);
      console.warn("[forwarding] 读取积压样例失败：" + message);
      const fallback = Array.isArray(target.samples) ? target.samples : [];
      bodyHost.replaceChildren(
        ...buildSamplesContent(target, fallback, `读取最新样例失败：${message}。以下为缓存样例。`),
      );
    }
  }

  function openSamplesModal(target, bodyHost) {
    return openModalSafe({
      title: `积压样例 · ${target.name || target.id}`,
      description: `续传队列积压 ${fmtInt(backlogMetrics(target).depth)} 条；以下为队首样例，用于排查报文与 ACK 问题。`,
      content: bodyHost,
      width: 760,
      testId: "forward-samples-modal",
      initialFocus: () => bodyHost.querySelector("button") || null,
      actions: [{ label: "关闭", variant: "secondary" }],
    });
  }

  // openModal 通过 components.js 导入；此处包一层便于异常时降级清理。
  function openModalSafe(options) {
    try {
      return openModal(options);
    } catch (error) {
      console.warn("[forwarding] 打开模态失败", error);
      return { element: el("div"), body: options.content || el("div"), close() {} };
    }
  }

  /* ------------------------------ 数据加载 ------------------------------ */

  async function load(options = {}) {
    if (destroyed) return;
    if (state.loading) {
      state.queued = true;
      return;
    }
    if (state.action && options.force !== true) {
      scheduleRefresh();
      return;
    }
    if (!dc || !dc.forwarding) {
      renderFatal(new Error("数据服务不可用，请刷新页面重试。"));
      return;
    }

    state.loading = true;
    state.lastLoadStarted = Date.now();
    const manual = options.manual === true;
    if (manual && refs.refreshBtn) setBusy(refs.refreshBtn, true);

    try {
      const [healthResult, targetsResult, pointsResult] = await Promise.allSettled([
        dc.system ? dc.system.getHealth() : Promise.resolve(null),
        dc.forwarding.listTargets(),
        dc.data ? dc.data.getSnapshot() : Promise.resolve([]),
      ]);
      if (destroyed) return;

      if (targetsResult.status !== "fulfilled") throw targetsResult.reason;
      const nextTargets = Array.isArray(targetsResult.value) ? targetsResult.value : [];
      state.targets = nextTargets.filter((target) => target && typeof target === "object" && target.id !== undefined);

      if (healthResult.status === "fulfilled" && healthResult.value) {
        state.health = healthResult.value;
      }
      state.coreOffline = Boolean(state.health && state.health.status === "offline");
      const diskFree = state.health ? num(state.health.disk_free_mb, NaN) : NaN;
      state.storageDegraded = Boolean(
        state.health &&
          (state.health.storage_degraded ||
            state.health.history_degraded ||
            (Number.isFinite(diskFree) && diskFree > 0 && diskFree < 20)),
      );

      if (pointsResult.status === "fulfilled") {
        const points = Array.isArray(pointsResult.value) ? pointsResult.value : [];
        const map = new Map();
        for (const point of points) {
          if (point && point.key !== undefined) map.set(String(point.key), point);
        }
        state.pointMap = map;
        state.snapshotAvailable = true;
      } else {
        state.snapshotAvailable = false;
        if (!state.snapshotWarned) {
          state.snapshotWarned = true;
          const message =
            pointsResult.reason && pointsResult.reason.message
              ? pointsResult.reason.message
              : String(pointsResult.reason);
          console.warn("[forwarding] 测点快照读取失败：" + message);
        }
      }

      state.refreshError = null;
      state.dataLoaded = true;
      state.lastLoadedAt = Date.now();
      reconcileSelection();
      if (!state.layoutBuilt) {
        buildLayout();
      } else {
        const signature = currentSignature();
        if (manual || options.force === true || signature !== state.renderedSignature) {
          renderList();
          renderDetail();
          updateSummary();
          updateStatus();
          state.renderedSignature = currentSignature();
        } else {
          syncPointCells();
          updateSummary();
          updateStatus();
          updateActionState();
        }
      }
    } catch (error) {
      if (destroyed) return;
      state.refreshError = error;
      const message = error && error.message ? error.message : String(error);
      console.warn("[forwarding] 数据刷新失败：" + message);
      if (!state.dataLoaded) {
        renderFatal(error);
      } else {
        updateStatus();
      }
      if (manual) {
        notify(`刷新失败：${message}`, { tone: "danger" });
      }
    } finally {
      state.loading = false;
      if (!destroyed) {
        if (manual && refs.refreshBtn) setBusy(refs.refreshBtn, false);
        if (state.queued) {
          state.queued = false;
          scheduleRefresh();
        }
      }
    }
  }

  function reconcileSelection() {
    const ids = state.targets.map((target) => target.id);
    if (state.selectedId && ids.includes(state.selectedId)) {
      initialTargetQuery = "";
      return;
    }
    if (initialTargetQuery && ids.includes(initialTargetQuery)) {
      state.selectedId = initialTargetQuery;
      initialTargetQuery = "";
      if (state.bp === "sm") state.mobilePane = "main";
      return;
    }
    initialTargetQuery = "";
    state.selectedId = ids.length > 0 ? ids[0] : null;
    if (!state.selectedId && state.bp === "sm") state.mobilePane = "main";
  }

  function scheduleRefresh() {
    if (destroyed || refreshTimer) return;
    const elapsed = Date.now() - state.lastLoadStarted;
    const wait = Math.max(0, REFRESH_MIN_MS - elapsed);
    refreshTimer = setTimeout(() => {
      refreshTimer = 0;
      if (!destroyed) void load({ quiet: true });
    }, wait);
  }

  /* ------------------------------ 订阅与生命周期 ------------------------------ */

  if (dc && typeof dc.on === "function") {
    try {
      unsubscribes.push(dc.on("tick", scheduleRefresh));
      unsubscribes.push(dc.on("health", scheduleRefresh));
      unsubscribes.push(dc.on("draft", scheduleRefresh));
    } catch (error) {
      console.warn("[forwarding] 数据事件订阅失败", error);
    }
  }

  if (typeof ctx.onLayout === "function") {
    try {
      layoutUnsub = ctx.onLayout((nextBreakpoint) => {
        if (destroyed) return;
        state.bp = nextBreakpoint || state.bp;
        applyLayout();
      });
    } catch (error) {
      console.warn("[forwarding] 布局订阅失败", error);
    }
  }

  void load({ initial: true });

  return {
    focusSearch() {
      if (refs.searchWrap && refs.searchWrap.input) focusNode(refs.searchWrap.input);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = 0;
      }
      if (layoutUnsub) {
        try {
          layoutUnsub();
        } catch (error) {
          console.warn("[forwarding] 布局订阅清理失败", error);
        }
        layoutUnsub = null;
      }
      for (const unsubscribe of unsubscribes) {
        try {
          if (typeof unsubscribe === "function") unsubscribe();
        } catch (error) {
          console.warn("[forwarding] 数据订阅清理失败", error);
        }
      }
      unsubscribes.length = 0;
      if (state.openModal) {
        try {
          state.openModal.close("destroy");
        } catch {
          /* 模态已关闭时忽略 */
        }
        state.openModal = null;
      }
      pointCells.clear();
      rowNodes.clear();
      for (const key of Object.keys(refs)) refs[key] = null;
    },
  };
}
