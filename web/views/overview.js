/**
 * web/views/overview.js — 运行概览。
 *
 * 面向“3 秒掌握网关健康度与瓶颈”的高密度态势面板：
 * 6 格 KPI、通道负载矩阵、吞吐/耗时趋势、未恢复故障、控制审计与转发队列。
 *
 * 刷新策略：mount 时并行拉取；tick/health 事件经 1.1s 节流合并为一次拉取，
 * 且只替换面板内部内容（KPI/表格/图表/列表），保留页面滚动、表格横向滚动、
 * 焦点与趋势指标选择，避免整页闪动。核心离线时展示最后已知数据并冻结提示。
 */

import {
  el,
  icon,
  iconButton,
  button,
  badge,
  controlBadge,
  severityBadge,
  serviceBadge,
  segmented,
  table,
  statTile,
  progressBar,
  emptyState,
  loadingState,
  errorState,
  setBusy,
  trendChart,
} from "../components.js";
import {
  fmtNumber,
  fmtInt,
  fmtPercent,
  fmtBytes,
  fmtLatency,
  fmtDuration,
  fmtTime,
  fmtRelative,
  fmtDateTime,
  modeLabel,
  modeShortLabel,
} from "../format.js";

/* -------------------------------------------------------------------------- */
/* 常量与展示映射                                                              */
/* -------------------------------------------------------------------------- */

const REFRESH_MIN_MS = 1100;
const RSS_TARGET_MB = 50;
const HISTORY_QUOTA_MB = 256;
const QUEUE_QUOTA_MB = 64;
const TREND_POINTS = 60;

const SEVERITY_RANK = { critical: 0, error: 1, warn: 2, warning: 2, info: 3 };

const CHANNEL_STATUS_META = {
  idle: { label: "空闲", tone: "neutral", icon: "circle" },
  polling: { label: "采集中", tone: "success", icon: "activity" },
  backoff: { label: "重连退避", tone: "warning", icon: "refresh" },
  disabled: { label: "停用", tone: "disabled", icon: "power" },
};

const ENTITY_LABELS = {
  channel: "通道",
  device: "设备",
  task: "任务",
  storage: "存储",
  forward: "转发",
};

const EVENT_LABELS = {
  offline: "离线",
  degraded: "降级",
  disconnected: "连接中断",
  crc_error: "CRC 错误",
  crc_error_spike: "CRC 错误升高",
  invalid_value: "值越界",
  paused: "任务暂停",
  disk_full: "磁盘满",
  disk_low: "磁盘不足",
  queue_backlog: "队列积压",
  recovered: "已恢复",
};

const FORWARD_TYPE_LABELS = {
  mqtt: "MQTT",
  http: "HTTP",
  tcp_custom: "TCP 自定义",
  udp_custom: "UDP 自定义",
};

const METRIC_META = {
  tx: {
    label: "总事务/s",
    key: "tx_per_sec",
    icon: "activity",
    color: "var(--godesk-accent)",
  },
  errors: {
    label: "超时与错误",
    key: "errors",
    icon: "alert-triangle",
    color: "var(--godesk-warning)",
  },
  latency: {
    label: "平均耗时(ms)",
    key: "avg_latency_ms",
    icon: "clock",
    color: "var(--godesk-info)",
  },
};

const METRIC_OPTIONS = Object.keys(METRIC_META).map((value) => ({
  value,
  label: METRIC_META[value].label,
  icon: METRIC_META[value].icon,
  title: `查看${METRIC_META[value].label}趋势`,
}));

const QUALITY_SEGMENTS = [
  { key: "good", label: "good", color: "var(--godesk-success)" },
  { key: "bad_comm", label: "bad_comm", color: "var(--godesk-danger)" },
  { key: "invalid", label: "invalid", color: "var(--godesk-warning)" },
  { key: "stale", label: "stale", color: "var(--godesk-warning)" },
  { key: "paused", label: "paused", color: "var(--godesk-disabled)" },
  { key: "init", label: "init", color: "var(--godesk-info)" },
];

const DEVICE_SEGMENTS = [
  { key: "online", label: "在线", color: "var(--godesk-success)" },
  { key: "degraded", label: "降级", color: "var(--godesk-warning)" },
  { key: "offline", label: "离线", color: "var(--godesk-danger)" },
  { key: "probing", label: "探测中", color: "var(--godesk-info)" },
  { key: "disabled", label: "停用", color: "var(--godesk-disabled)" },
];

/* -------------------------------------------------------------------------- */
/* 本地小工具                                                                  */
/* -------------------------------------------------------------------------- */

function num(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function isNodeLike(value) {
  return Boolean(value) && typeof value === "object" && typeof value.nodeType === "number";
}

function safeTestId(value, fallback) {
  const text = value === undefined || value === null || value === "" ? fallback : String(value);
  return text.replace(/\s+/g, "_");
}

function sumObjects(list, keys) {
  const out = {};
  for (const key of keys) out[key] = 0;
  for (const entry of list) {
    for (const key of keys) out[key] += num(entry && entry[key], 0);
  }
  return out;
}

function kpiSub(...lines) {
  const items = [];
  const texts = [];
  for (const line of lines) {
    if (line === null || line === undefined || line === "") continue;
    const node = isNodeLike(line) ? line : el("span", { class: "el-overview-kpi-line" }, String(line));
    items.push(node);
    const text = isNodeLike(line) ? String(line.textContent || "").trim() : String(line).trim();
    if (text) texts.push(text);
  }
  return el(
    "div",
    { class: "el-overview-kpi-sub el-vstack el-gap-2", title: texts.length > 0 ? texts.join(" · ") : undefined },
    ...items,
  );
}

/** 分式读数：分子继承 KPI 大字号，/分母 同行较小 muted。 */
function fractionValue(main, denom) {
  return el(
    "span",
    { class: "el-kpi-frac" },
    el("span", { class: "el-kpi-frac-main" }, String(main)),
    el("span", { class: "el-kpi-denom" }, `/${String(denom)}`),
  );
}

function inlineEmpty(iconName, text, tone) {
  return el(
    "div",
    { class: "el-overview-inline-empty el-hstack el-gap-8" },
    el(
      "span",
      {
        class: "el-overview-inline-empty-icon",
        style: { color: `var(--godesk-${tone || "muted"})`, display: "inline-flex", flex: "none" },
        "aria-hidden": "true",
      },
      icon(iconName, 16),
    ),
    el("span", { class: "el-muted" }, text),
  );
}

function segmentedBar(segments, ariaLabel) {
  const total = segments.reduce((acc, segment) => acc + Math.max(0, num(segment.value, 0)), 0);
  const summary = segments.map((segment) => `${segment.label} ${fmtInt(num(segment.value, 0))}`).join("，");
  const bar = el("div", {
    class: "el-kpi-bar el-overview-segbar",
    role: "img",
    "aria-label": `${ariaLabel}：${summary}`,
  });
  if (total <= 0) {
    const empty = el("span", { class: "el-overview-seg", "aria-hidden": "true" });
    empty.style.width = "100%";
    empty.style.backgroundColor = "var(--godesk-pressed)";
    bar.append(empty);
    return bar;
  }
  for (const segment of segments) {
    const value = Math.max(0, num(segment.value, 0));
    if (value <= 0) continue;
    const part = el("span", {
      class: "el-overview-seg",
      title: `${segment.label} ${fmtInt(value)}`,
      "aria-hidden": "true",
    });
    part.style.width = `${((value / total) * 100).toFixed(2)}%`;
    part.style.backgroundColor = segment.color;
    bar.append(part);
  }
  return bar;
}

function transportSummary(channel) {
  if (channel && channel.serial && channel.serial.device) {
    const serial = channel.serial;
    return `${serial.device} · ${fmtInt(serial.baud_rate)} ${serial.data_bits || 8}${serial.parity || "N"}${serial.stop_bits || 1}`;
  }
  if (channel && channel.network && channel.network.host) {
    return `${channel.network.host}:${fmtInt(channel.network.port)}`;
  }
  return "—";
}

function channelStatusBadge(channel) {
  const meta = CHANNEL_STATUS_META[channel && channel.status] || CHANNEL_STATUS_META.idle;
  return badge(meta.label, meta.tone, {
    icon: meta.icon,
    title: channel && channel.status_detail ? channel.status_detail : meta.label,
  });
}

function channelStatusTone(channel) {
  const rate = num(channel && channel.success_rate, 100);
  if ((channel && channel.status === "backoff") || rate < 90) return "danger";
  if (rate < 97) return "warning";
  return null;
}

function forwardTypeLabel(type) {
  return FORWARD_TYPE_LABELS[type] || String(type || "—");
}

function metricLabel(metric) {
  return METRIC_META[metric] ? METRIC_META[metric].label : metric;
}

/* -------------------------------------------------------------------------- */
/* mount                                                                       */
/* -------------------------------------------------------------------------- */

export function mount(root, ctx, route) {
  void route;
  let destroyed = false;
  let loading = false;
  let queued = false;
  let refreshTimer = 0;
  let lastLoadStarted = 0;
  let lastUpdatedAt = null;
  let refreshError = null;
  let dataLoaded = false;

  let health = null;
  let metrics = null;
  let topology = null;
  let faults = [];
  let audits = [];
  let targets = [];
  let templatesCount = 0;

  let activeMetric = "tx";
  let mode = "loading"; // loading | dashboard | empty | fatal
  let breakpoint =
    typeof ctx.getBreakpoint === "function" ? ctx.getBreakpoint() || "xl" : "xl";

  let kpiStrip = null;
  let channelBody = null;
  let channelTable = null;
  let channelSignature = "";
  let trendHost = null;
  let metricSwitch = null;
  let trendChartInstance = null;
  let frozenTrendMetric = null;
  let faultBody = null;
  let faultCountHost = null;
  let auditBody = null;
  let forwardBody = null;
  let emptySignature = "";

  let statusTagSignature = null;

  const notify = (message, options) => {
    if (typeof ctx.toast === "function") ctx.toast(message, options);
  };

  const go = (hash) => {
    if (typeof ctx.navigate !== "function") {
      if (typeof window !== "undefined") window.location.hash = hash;
      return;
    }
    try {
      const result = ctx.navigate(hash);
      if (result && typeof result.catch === "function") {
        result.catch((error) => console.warn("[overview] 导航失败", error));
      }
    } catch (error) {
      console.warn("[overview] 导航失败", error);
    }
  };

  /* ---------------------------- 壳层与工具栏 ---------------------------- */

  const statusText = el(
    "span",
    { class: "el-overview-status el-muted", testId: "overview-updated" },
    "加载中…",
  );
  const refreshBtn = iconButton(
    "refresh",
    "刷新运行概览",
    () => {
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = 0;
      }
      void load({ manual: true, force: true });
    },
    { size: "sm", testId: "overview-refresh", className: "el-overview-refresh" },
  );

  const stateTags = el("div", {
    class: "el-overview-statetags el-hstack el-gap-4",
    testId: "overview-state-tags",
  });
  stateTags.hidden = true;
  const toolbar = el(
    "div",
    { class: "el-view-toolbar el-overview-toolbar" },
    el(
      "div",
      { class: "el-view-heading" },
      el("h1", { class: "el-view-title", testId: "view-title" }, "运行概览"),
      el("span", { class: "el-view-subtitle" }, "网关健康度、通道负载与通信趋势"),
    ),
    el("span", { class: "el-spacer" }),
    stateTags,
    statusText,
    refreshBtn,
  );

  const bodySlot = el("div", { class: "el-overview-body" });
  const mainSlot = el("div", { class: "el-overview-main el-vstack el-gap-8" }, bodySlot);
  const content = el("div", { class: "el-content el-overview-content" }, mainSlot);

  const view = el(
    "div",
    { class: "el-view el-overview", data: { view: "overview" } },
    toolbar,
    content,
  );
  view.dataset.bp = breakpoint;
  root.append(view);

  bodySlot.append(loadingState("正在并行加载网关运行数据…"));

  /* ------------------------------- 图表 ------------------------------- */

  function destroyChart() {
    if (!trendChartInstance) return;
    try {
      trendChartInstance.destroy();
    } catch (error) {
      console.warn("[overview] 趋势图清理失败", error);
    }
    trendChartInstance = null;
  }

  // y 轴与浮标格式跟随当前指标，切换 segmented 时无需重建图表。
  function formatTrendY(value) {
    if (!Number.isFinite(value)) return "—";
    if (activeMetric === "errors") return `${fmtInt(Math.round(value))} 次`;
    if (activeMetric === "latency") return `${fmtNumber(value, 1)} ms`;
    return fmtNumber(value, 1);
  }

  function buildTrendData() {
    if (!metrics || !Array.isArray(metrics.trend) || metrics.trend.length === 0) return null;
    const points = metrics.trend.slice(-TREND_POINTS);
    const meta = METRIC_META[activeMetric] || METRIC_META.tx;
    const values = points.map((point) => {
      const value = Number(point && point[meta.key]);
      return Number.isFinite(value) ? value : null;
    });
    const labels = points.map((point) => num(point && point.ts, 0));
    return {
      labels,
      series: [{ id: meta.key, label: meta.label, color: meta.color, values }],
    };
  }

  function refreshTrendChart() {
    if (!trendHost) return;
    const offline = Boolean(health && health.status === "offline");
    // 核心离线时停止实时追加：同一指标只保留最后一次已知曲线；
    // 用户切换指标仍允许重绘（frozenTrendMetric 记录当前已冻结的指标）。
    if (offline && trendChartInstance && frozenTrendMetric === activeMetric) return;
    const data = buildTrendData();
    if (!data) {
      destroyChart();
      frozenTrendMetric = null;
      const hasEmpty = trendHost.querySelector('[data-testid="trend-chart-empty"]');
      if (!hasEmpty) {
        trendHost.replaceChildren(
          emptyState({
            icon: "activity",
            title: "暂无趋势数据",
            description: "采集事务产生后将自动刷新",
            testId: "trend-chart-empty",
            className: "el-overview-chart-empty",
          }),
        );
      }
      return;
    }
    if (!trendChartInstance) {
      trendHost.replaceChildren();
      trendChartInstance = trendChart({
        series: data.series,
        labels: data.labels,
        height: 172,
        yFormat: formatTrendY,
        xFormat: (ts) => fmtTime(ts, false),
        ariaLabel: `通信趋势 · ${metricLabel(activeMetric)}`,
        className: "el-overview-chart",
      });
      trendHost.append(trendChartInstance.element);
    } else {
      trendChartInstance.update({ series: data.series, labels: data.labels });
    }
    frozenTrendMetric = offline ? activeMetric : null;
  }

  function handleMetricChange(value) {
    if (!METRIC_META[value] || value === activeMetric) {
      refreshTrendChart();
      return;
    }
    activeMetric = value;
    refreshTrendChart();
  }

  /* ------------------------------- KPI -------------------------------- */

  function buildChannelKpi() {
    const channelOnline = (metrics && metrics.channel_online) || {};
    const online = num(channelOnline.online, 0);
    const total = num(channelOnline.total, 0);
    const serial = num(channelOnline.serial, 0);
    const network = num(channelOnline.network, 0);
    const tone = total > 0 && online < total ? (online === 0 ? "danger" : "warning") : undefined;
    return statTile({
      label: "采集通道在线",
      icon: "wifi",
      value: fractionValue(fmtInt(online), fmtInt(total)),
      unit: "通道",
      sub: kpiSub(`串口 ${fmtInt(serial)} · 网络 ${fmtInt(network)}`),
      tone,
      bar: { value: online, max: Math.max(1, total), tone: tone || "success" },
      testId: "kpi-channels",
    });
  }

  function buildDeviceKpi() {
    const counts = (metrics && metrics.device_health_counts) || {};
    const totals = sumObjects([counts], DEVICE_SEGMENTS.map((segment) => segment.key));
    const total = DEVICE_SEGMENTS.reduce((acc, segment) => acc + totals[segment.key], 0);
    const tone = totals.offline > 0 ? "danger" : totals.degraded > 0 ? "warning" : undefined;
    const tile = statTile({
      label: "设备健康",
      icon: "cpu",
      value: fractionValue(fmtInt(totals.online), fmtInt(total)),
      unit: "在线",
      sub: kpiSub(
        `在线 ${fmtInt(totals.online)} · 降级 ${fmtInt(totals.degraded)} · 离线 ${fmtInt(totals.offline)} · 探测 ${fmtInt(totals.probing)} · 停用 ${fmtInt(totals.disabled)}`,
      ),
      tone,
      testId: "kpi-devices",
    });
    tile.append(
      segmentedBar(
        DEVICE_SEGMENTS.map((segment) => ({ ...segment, value: totals[segment.key] })),
        "设备健康分布",
      ),
    );
    return tile;
  }

  function buildQualityKpi() {
    const counts = (metrics && metrics.point_quality_counts) || {};
    const values = {};
    let total = 0;
    for (const segment of QUALITY_SEGMENTS) {
      values[segment.key] = num(counts[segment.key], 0);
      total += values[segment.key];
    }
    const goodPct = total > 0 ? (values.good / total) * 100 : 0;
    const bad = values.bad_comm + values.invalid;
    const tone = bad > 0 ? "danger" : values.stale > 0 ? "warning" : undefined;
    const initLine = values.init > 0 ? `init ${fmtInt(values.init)}` : "";
    const tile = statTile({
      label: "测点质量",
      icon: "gauge",
      value: total > 0 ? fmtPercent(goodPct, 1) : "—",
      unit: "good",
      sub: kpiSub(
        `good ${fmtInt(values.good)} · bad_comm ${fmtInt(values.bad_comm)} · invalid ${fmtInt(values.invalid)}`,
        `stale ${fmtInt(values.stale)} · paused ${fmtInt(values.paused)}${initLine ? ` · ${initLine}` : ""}`,
      ),
      tone,
      testId: "kpi-quality",
    });
    tile.append(
      segmentedBar(
        QUALITY_SEGMENTS.map((segment) => ({ ...segment, value: values[segment.key] })),
        "测点质量占比",
      ),
    );
    return tile;
  }

  function buildTrafficKpi() {
    const current = metrics || {};
    return statTile({
      label: "通信事务",
      icon: "activity",
      value: fmtNumber(current.tx_per_sec, 1),
      unit: "tx/s",
      sub: kpiSub(
        `平均 ${fmtLatency(current.avg_latency_ms)} · 超时 ${fmtInt(current.timeouts_total)} · CRC ${fmtInt(current.crc_errors_total)}`,
      ),
      testId: "kpi-traffic",
    });
  }

  function forwardCapacity() {
    return targets
      .filter((target) => target && target.enabled !== false)
      .reduce((acc, target) => acc + num(target.queue && target.queue.max_items, 0), 0);
  }

  function buildForwardKpi() {
    const forwardOk = (metrics && metrics.forward_ok) || {};
    const ok = num(forwardOk.ok, 0);
    const total = num(forwardOk.total, 0);
    const backlog = num(metrics && metrics.forward_backlog, 0);
    const capacity = forwardCapacity();
    const percent = capacity > 0 ? (backlog / capacity) * 100 : 0;
    const hasTrouble = targets.some(
      (target) =>
        target &&
        target.enabled !== false &&
        (target.status === "error" || target.status === "reconnecting"),
    );
    const tone = percent >= 90 || hasTrouble ? "warning" : undefined;
    return statTile({
      label: "转发与积压",
      icon: "send",
      value: total > 0 ? fractionValue(fmtInt(ok), fmtInt(total)) : "—",
      unit: "正常",
      sub: kpiSub(
        total > 0
          ? `积压 ${fmtInt(backlog)} 条 · 容量 ${fmtPercent(percent, 1)}`
          : "尚未配置启用的转发目标",
      ),
      tone,
      bar: {
        value: backlog,
        max: Math.max(1, capacity),
        tone: percent >= 90 ? "danger" : hasTrouble ? "warning" : "success",
      },
      testId: "kpi-forward",
    });
  }

  function buildResourceKpi() {
    const current = metrics || {};
    const rss = num(current.rss_mb, 0);
    const sqlite = num(current.sqlite_mb, 0);
    const queueMb = num(current.queue_bytes, 0) / (1024 * 1024);
    const diskFree = num(current.disk_free_mb, 0);
    const rssTone = rss > RSS_TARGET_MB ? "danger" : rss > RSS_TARGET_MB * 0.85 ? "warning" : "success";
    const tone =
      sqlite > HISTORY_QUOTA_MB || diskFree < 20
        ? "danger"
        : rss > RSS_TARGET_MB || sqlite > HISTORY_QUOTA_MB * 0.9
          ? "warning"
          : undefined;
    return statTile({
      label: "网关资源预算",
      icon: "disk",
      value: fmtNumber(rss, 1),
      unit: "MB RSS",
      sub: kpiSub(
        `RSS 目标 ${fmtInt(RSS_TARGET_MB)} MB · SQLite ${fmtNumber(sqlite, 1)} / ${fmtInt(HISTORY_QUOTA_MB)} MB`,
        `队列 ${fmtNumber(queueMb, 1)} / ${fmtInt(QUEUE_QUOTA_MB)} MB · 磁盘剩余 ${fmtBytes(diskFree * 1024 * 1024)}`,
      ),
      tone,
      bar: { value: rss, max: RSS_TARGET_MB, tone: rssTone },
      testId: "kpi-resources",
    });
  }

  function renderKpis() {
    if (!kpiStrip) return;
    kpiStrip.replaceChildren(
      buildChannelKpi(),
      buildDeviceKpi(),
      buildQualityKpi(),
      buildTrafficKpi(),
      buildForwardKpi(),
      buildResourceKpi(),
    );
  }

  /* ---------------------------- 通道负载矩阵 ---------------------------- */

  function devicesHash(channelId) {
    return `#/devices?channel=${encodeURIComponent(channelId)}`;
  }

  function diagnosticsHash(channelId) {
    return `#/diagnostics?channel=${encodeURIComponent(channelId)}`;
  }

  function handleChannelRowClick(channel, index, event) {
    void index;
    if (event && (event.shiftKey || event.metaKey || event.ctrlKey)) {
      go(diagnosticsHash(channel.id));
    } else {
      go(devicesHash(channel.id));
    }
  }

  function buildChannelTable() {
    const channels = topology && Array.isArray(topology.channels) ? topology.channels : [];
    const wrap = table({
      testId: "channel-load-table",
      ariaLabel: "通道负载矩阵",
      dense: true,
      stickyHeader: true,
      rows: channels,
      rowKey: (row) => row.id,
      rowTestId: (row) => `channel-row-${safeTestId(row.id, "channel")}`,
      rowClass: () => "el-overview-channel-row",
      onRowClick: handleChannelRowClick,
      empty: "暂无通信通道",
      columns: [
        {
          key: "name",
          label: "通道 / 模式",
          width: 220,
          render: (channel) =>
            el(
              "div",
              { class: "el-overview-channel-name el-vstack el-gap-2" },
              el(
                "div",
                { class: "el-hstack el-gap-4" },
                el(
                  "span",
                  {
                    class: "el-overview-channel-title el-truncate",
                    title: `${channel.name || channel.id}`,
                    style: { flex: "1 1 auto", minWidth: 0 },
                  },
                  channel.name || channel.id,
                ),
                badge(modeShortLabel(channel.mode), "neutral", {
                  mono: true,
                  title: modeLabel(channel.mode),
                }),
              ),
              el(
                "div",
                { class: "el-hstack el-gap-4 el-muted el-overview-channel-sub" },
                el(
                  "span",
                  {
                    class: "el-mono el-overview-channel-id",
                    title: channel.id || "",
                    style: { flex: "none" },
                  },
                  channel.id || "",
                ),
                el(
                  "span",
                  { class: "el-overview-channel-sep", "aria-hidden": "true" },
                  "·",
                ),
                el(
                  "span",
                  {
                    class: "el-mono el-overview-channel-meta el-truncate",
                    title: transportSummary(channel),
                    style: { flex: "1 1 auto", minWidth: 0, display: "block" },
                  },
                  transportSummary(channel),
                ),
              ),
            ),
        },
        {
          key: "status",
          label: "链路状态",
          width: 84,
          render: (channel) => channelStatusBadge(channel),
        },
        {
          key: "devices",
          label: "设备 / 成功率",
          width: 92,
          align: "right",
          className: "el-overview-col-devices",
          render: (channel) =>
            el(
              "span",
              {
                class: "el-mono el-num el-overview-devices-cell",
                title: `${fmtInt(channel.online_count)} 在线 / ${fmtInt(channel.device_count)} 台 · 成功率 ${fmtPercent(channel.success_rate, 1)}`,
              },
              `${fmtInt(channel.online_count)}/${fmtInt(channel.device_count)} · ${fmtPercent(channel.success_rate, 1)}`,
            ),
        },
        {
          key: "p95",
          label: "P95 / 负载",
          width: 92,
          align: "right",
          className: "el-overview-col-p95",
          render: (channel) => {
            const p95 = num(channel.p95_ms, 0);
            const tone = p95 >= 100 ? "danger" : p95 >= 60 ? "warning" : "success";
            return el(
              "div",
              { class: "el-overview-p95-cell", title: `P95 响应 ${fmtLatency(p95)}` },
              el("span", { class: "el-mono el-num", style: { textAlign: "end" } }, fmtLatency(p95)),
              progressBar({
                value: p95,
                max: 100,
                tone,
                ariaLabel: `${channel.name || channel.id} P95 响应负载`,
              }),
            );
          },
        },
        {
          key: "last_error",
          label: "最近错误",
          width: 100,
          className: "el-overview-col-error",
          render: (channel) =>
            channel.last_error
              ? el(
                  "span",
                  { class: "el-overview-last-error el-truncate", title: channel.last_error, style: { display: "block" } },
                  channel.last_error,
                )
              : el("span", { class: "el-muted" }, "—"),
        },
        {
          key: "actions",
          label: "操作",
          width: 72,
          render: (channel) =>
            el(
              "div",
              { class: "el-hstack el-gap-2 el-overview-row-actions" },
              iconButton(
                "devices",
                `设备管理：${channel.name || channel.id}`,
                (event) => {
                  if (event && event.stopPropagation) event.stopPropagation();
                  go(devicesHash(channel.id));
                },
                { size: "sm", testId: `channel-open-devices-${safeTestId(channel.id, "channel")}` },
              ),
              iconButton(
                "diagnostics",
                `通信诊断：${channel.name || channel.id}`,
                (event) => {
                  if (event && event.stopPropagation) event.stopPropagation();
                  go(diagnosticsHash(channel.id));
                },
                { size: "sm", testId: `channel-open-diag-${safeTestId(channel.id, "channel")}` },
              ),
            ),
        },
      ],
    });

    // 固定列宽以保证截断与操作列可见；窄屏仍由 .el-table-wrap 局部横滚。
    wrap.table.style.tableLayout = "fixed";

    // 整行底色用于异常通道；CSS 已提供 tr[data-tone] 语义底色。
    for (const rowNode of Array.from(wrap.querySelectorAll("[data-row-key]"))) {
      const id = rowNode.getAttribute("data-row-key");
      const channel = channels.find((item) => String(item.id) === id);
      const tone = channelStatusTone(channel);
      if (tone) rowNode.dataset.tone = tone;
    }
    return wrap;
  }

  function syncChannelColumns() {
    if (!channelTable) return;
    const hideSecondary = breakpoint === "sm";
    for (const selector of [
      ".el-overview-col-devices",
      ".el-overview-col-p95",
      ".el-overview-col-error",
    ]) {
      for (const cell of Array.from(channelTable.querySelectorAll(selector))) {
        if (cell instanceof HTMLElement) cell.hidden = hideSecondary;
      }
    }
  }

  // 焦点在表格/列表内时跳过后台重建，避免键盘操作被 tick 刷新打断。
  function hasFocusInside(container) {
    if (!container) return false;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    return Boolean(active) && active !== container && container.contains(active);
  }

  function channelsSignature() {
    const channels = topology && Array.isArray(topology.channels) ? topology.channels : [];
    return JSON.stringify(
      channels.map((channel) => [
        channel.id,
        channel.name,
        channel.mode,
        channel.enabled,
        channel.status,
        channel.status_detail,
        channel.device_count,
        channel.online_count,
        channel.success_rate,
        channel.p95_ms,
        channel.last_error,
      ]),
    );
  }

  function renderChannelTable(force) {
    if (!channelBody) return;
    if (!force && hasFocusInside(channelTable)) return;
    const signature = channelsSignature();
    if (!force && channelTable && signature === channelSignature) {
      syncChannelColumns();
      return;
    }
    channelSignature = signature;

    const previous = channelTable;
    const previousScroll = previous ? { top: previous.scrollTop, left: previous.scrollLeft } : null;
    const next = buildChannelTable();
    channelTable = next;
    channelBody.replaceChildren(next);
    if (previousScroll) {
      next.scrollTop = previousScroll.top;
      next.scrollLeft = previousScroll.left;
    }
    syncChannelColumns();
  }

  /* ------------------------------ 故障流 ------------------------------- */

  function unresolvedFaults() {
    const list = Array.isArray(faults) ? faults.slice() : [];
    return list
      .filter((fault) => fault && (fault.resolved_at === null || fault.resolved_at === undefined))
      .sort((a, b) => {
        const rankA = SEVERITY_RANK[a.severity] === undefined ? 9 : SEVERITY_RANK[a.severity];
        const rankB = SEVERITY_RANK[b.severity] === undefined ? 9 : SEVERITY_RANK[b.severity];
        if (rankA !== rankB) return rankA - rankB;
        return num(b.ts_ms, 0) - num(a.ts_ms, 0);
      });
  }

  function faultDiagnosis(fault) {
    const entityId = String((fault && fault.entity_id) || "");
    switch (fault && fault.entity_type) {
      case "channel": {
        const params = new URLSearchParams({ channel: entityId });
        const eventType = String(fault.event_type || "");
        if (/crc/i.test(eventType)) params.set("result", "crc_err");
        else if (/offline|timeout|disconnect/i.test(eventType)) params.set("result", "timeout");
        return { label: "通信诊断", hash: `#/diagnostics?${params.toString()}` };
      }
      case "device":
      case "task": {
        const deviceId = fault.entity_type === "task" ? entityId.split(".")[0] : entityId;
        const device = topology && Array.isArray(topology.devices)
          ? topology.devices.find((item) => item.id === deviceId)
          : null;
        const params = new URLSearchParams();
        if (device && device.channel_id) params.set("channel", device.channel_id);
        if (deviceId) params.set("device", deviceId);
        return { label: "设备详情", hash: `#/devices?${params.toString()}` };
      }
      case "storage":
        return { label: "存储与故障", hash: "#/data?tab=faults" };
      case "forward":
        return { label: "转发详情", hash: `#/forwarding?target=${encodeURIComponent(entityId)}` };
      default:
        return null;
    }
  }

  function faultRow(fault) {
    const now = health && health.status === "offline" ? num(lastUpdatedAt, Date.now()) : Date.now();
    const duration = Math.max(0, now - num(fault.ts_ms, now));
    const diagnosis = faultDiagnosis(fault);
    const message = String(fault.message || "");
    const headRow = el(
      "div",
      { class: "el-hstack el-wrap el-gap-6 el-overview-fault-meta" },
      severityBadge(fault.severity),
      el(
        "span",
        {
          class: "el-overview-fault-entity el-truncate",
          title: `${ENTITY_LABELS[fault.entity_type] || fault.entity_type} · ${fault.entity_name} (${fault.entity_id})`,
        },
        `${ENTITY_LABELS[fault.entity_type] || fault.entity_type} · ${fault.entity_name || fault.entity_id}`,
      ),
      el(
        "span",
        { class: "el-mono el-muted el-overview-event-type" },
        EVENT_LABELS[fault.event_type] || fault.event_type || "—",
      ),
      el("span", { class: "el-spacer" }),
      el(
        "span",
        { class: "el-mono el-muted el-overview-fault-time", title: fmtDateTime(fault.ts_ms) },
        fmtRelative(fault.ts_ms),
      ),
      el("span", { class: "el-mono el-overview-fault-duration" }, `持续 ${fmtDuration(duration)}`),
    );
    const footRow = el(
      "div",
      { class: "el-hstack el-wrap el-gap-6 el-overview-fault-foot" },
      el(
        "span",
        { class: "el-mono el-muted el-overview-fault-id el-truncate", title: String(fault.entity_id || "") },
        String(fault.entity_id || "—"),
      ),
      el("span", { class: "el-overview-fault-sep", "aria-hidden": "true" }, "·"),
      el("span", { class: "el-overview-fault-message", title: message }, message || "—"),
      diagnosis
        ? button(diagnosis.label, {
            variant: "ghost",
            size: "sm",
            icon: "external",
            onClick: () => go(diagnosis.hash),
            testId: `fault-diagnose-${safeTestId(fault.id, "fault")}`,
          })
        : null,
    );
    return el(
      "div",
      { class: "el-overview-fault-row el-vstack el-gap-4", testId: `fault-row-${safeTestId(fault.id, "fault")}` },
      headRow,
      footRow,
    );
  }

  function renderFaults(force) {
    if (!faultBody) return;
    if (!force && hasFocusInside(faultBody)) return;
    const list = unresolvedFaults();
    if (faultCountHost) {
      faultCountHost.replaceChildren(
        badge(String(list.length), list.length > 0 ? "danger" : "success", {
          dot: true,
          title: `${list.length} 条未恢复故障`,
        }),
      );
    }
    if (list.length === 0) {
      faultBody.replaceChildren(inlineEmpty("check-circle", "当前无未恢复故障", "success"));
      return;
    }
    const nodes = [];
    list.forEach((fault, index) => {
      if (index > 0) nodes.push(el("div", { class: "el-divider" }));
      nodes.push(faultRow(fault));
    });
    faultBody.replaceChildren(...nodes);
  }

  /* ------------------------------ 控制审计 ----------------------------- */

  function auditRow(item) {
    const unknown = item.status === "unknown_timeout";
    const row = el("div", {
      class: `el-overview-audit-row el-vstack el-gap-4${unknown ? " el-overview-audit-row--unknown" : ""}`,
      testId: `control-audit-row-${safeTestId(item.exec_id, "audit")}`,
    });
    const head = el(
      "div",
      { class: "el-hstack el-wrap el-gap-6" },
      controlBadge(item.status),
      el(
        "span",
        { class: "el-overview-audit-name el-truncate", title: item.control_name || item.control_template_id },
        item.control_name || item.control_template_id || "控制",
      ),
      el("span", { class: "el-muted el-overview-audit-device el-truncate" }, item.device_name || item.device_id || ""),
      el("span", { class: "el-spacer" }),
      el("span", { class: "el-mono el-muted el-overview-audit-time" }, fmtRelative(item.created_at)),
    );
    row.append(head);
    if (unknown) {
      row.append(
        el(
          "div",
          { class: "el-overview-audit-warning el-hstack el-gap-4" },
          el(
            "span",
            { style: { color: "var(--godesk-warning)", display: "inline-flex", flex: "none" }, "aria-hidden": "true" },
            icon("alert-triangle", 14),
          ),
          el("span", { class: "el-overview-audit-warning-text" }, "可能已送达设备，禁止自动重试"),
        ),
      );
    }
    if (item.error_message) {
      row.append(
        el(
          "div",
          { class: "el-overview-audit-message el-muted", title: String(item.error_message) },
          String(item.error_message),
        ),
      );
    }
    row.append(
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-6 el-overview-audit-meta" },
        el(
          "span",
          { class: "el-mono el-muted el-overview-audit-id el-truncate", title: String(item.exec_id || "") },
          String(item.exec_id || "—"),
        ),
        item.source
          ? el(
              "span",
              { class: "el-mono el-muted el-overview-audit-source el-truncate", title: String(item.source) },
              String(item.source),
            )
          : null,
        el("span", { class: "el-spacer" }),
        el(
          "span",
          { class: "el-mono el-muted el-overview-audit-created", title: fmtDateTime(item.created_at) },
          `创建于 ${fmtTime(item.created_at, false)}`,
        ),
      ),
    );
    return row;
  }

  function renderAudits(force) {
    if (!auditBody) return;
    if (!force && hasFocusInside(auditBody)) return;
    const list = (Array.isArray(audits) ? audits.slice() : [])
      .filter(Boolean)
      .sort((a, b) => num(b.created_at, 0) - num(a.created_at, 0))
      .slice(0, 5);
    if (list.length === 0) {
      auditBody.replaceChildren(inlineEmpty("shield", "暂无控制审计记录", "muted"));
      return;
    }
    const nodes = [];
    list.forEach((item, index) => {
      if (index > 0) nodes.push(el("div", { class: "el-divider" }));
      nodes.push(auditRow(item));
    });
    auditBody.replaceChildren(...nodes);
  }

  /* ------------------------------ 转发队列 ----------------------------- */

  function forwardRow(target) {
    const queue = target.queue || {};
    const depth = num(queue.depth, 0);
    const maxItems = num(queue.max_items, 0);
    const bytes = num(queue.bytes, 0);
    const maxBytes = num(queue.max_bytes, 0);
    const percent = maxItems > 0 ? Math.min(100, (depth / maxItems) * 100) : 0;
    let tone = "success";
    if (target.status === "disabled") tone = "disabled";
    else if (target.status === "error") tone = "danger";
    else if (target.status === "reconnecting") tone = "warning";
    else if (percent >= 90) tone = "danger";
    else if (percent >= 70) tone = "warning";
    return el(
      "div",
      { class: "el-overview-forward-row el-vstack el-gap-4", testId: `forward-queue-${safeTestId(target.id, "target")}` },
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-8" },
        serviceBadge(target.status),
        el("span", { class: "el-overview-forward-name el-truncate", title: target.name }, target.name || target.id),
        el("span", { class: "el-muted el-overview-forward-type" }, forwardTypeLabel(target.type)),
        el("span", { class: "el-spacer" }),
        el("span", { class: "el-mono el-muted" }, `${fmtInt(depth)} / ${fmtInt(maxItems)} 条`),
        el("span", { class: "el-mono el-muted" }, `${fmtBytes(bytes)} / ${fmtBytes(maxBytes)}`),
        el("span", { class: "el-mono el-overview-forward-pct" }, fmtPercent(percent, percent >= 10 ? 0 : 1)),
      ),
      progressBar({
        value: depth,
        max: maxItems,
        tone,
        ariaLabel: `${target.name || target.id} 续传队列积压`,
        className: "el-overview-forward-bar",
      }),
      target.last_error
        ? el("div", { class: "el-muted el-overview-forward-error" }, String(target.last_error))
        : null,
    );
  }

  function renderForwardQueue(force) {
    if (!forwardBody) return;
    if (!force && hasFocusInside(forwardBody)) return;
    const list = Array.isArray(targets) ? targets.filter(Boolean) : [];
    if (list.length === 0) {
      forwardBody.replaceChildren(inlineEmpty("send", "暂无转发目标", "muted"));
      return;
    }
    const nodes = [];
    list.forEach((target, index) => {
      if (index > 0) nodes.push(el("div", { class: "el-divider" }));
      nodes.push(forwardRow(target));
    });
    forwardBody.replaceChildren(...nodes);
  }

  /* ------------------------------- 面板结构 ---------------------------- */

  function createPanel(opts) {
    const actionList = (Array.isArray(opts.actions) ? opts.actions : opts.actions ? [opts.actions] : []).filter(Boolean);
    const head = el(
      "div",
      { class: "el-panel-head" },
      el("h2", { class: "el-panel-title" }, opts.title),
      opts.subtitle ? el("span", { class: "el-panel-subtitle" }, opts.subtitle) : null,
      actionList.length > 0 ? el("div", { class: "el-panel-actions" }, ...actionList) : null,
    );
    const body = el("div", {
      class: `el-panel-body${opts.bodyClass ? ` ${opts.bodyClass}` : ""}`,
      testId: opts.bodyTestId,
    });
    const panel = el(
      "section",
      {
        class: `el-panel${opts.className ? ` ${opts.className}` : ""}`,
        testId: opts.testId,
        "aria-label": opts.title,
      },
      head,
      body,
    );
    return { root: panel, head, body };
  }

  function buildDashboard() {
    kpiStrip = el("div", {
      class: "el-kpi-strip el-dashboard-span-2 el-overview-kpis",
      testId: "kpi-strip",
      "aria-label": "运行关键指标",
    });

    const channelPanel = createPanel({
      title: "通道负载矩阵",
      subtitle: "点击行进入设备管理 · Shift+点击进入通信诊断",
      testId: "channel-load-panel",
      bodyTestId: "channel-load-body",
      bodyClass: "el-panel-body--flush el-overview-channel-body",
      className: "el-overview-channel-panel",
    });
    channelBody = channelPanel.body;

    metricSwitch = segmented(METRIC_OPTIONS, activeMetric, handleMetricChange, {
      testId: "trend-metric",
      ariaLabel: "趋势指标切换",
    });
    trendHost = el("div", { class: "el-overview-trend", testId: "trend-chart" });
    const trendPanel = createPanel({
      title: "通信吞吐与耗时趋势",
      subtitle: "最近 60 点 · 每 2 秒采样",
      testId: "trend-panel",
      bodyClass: "el-vstack el-gap-8 el-overview-trend-body",
      className: "el-overview-trend-panel",
    });
    trendPanel.body.append(
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-8 el-overview-trend-toolbar" },
        metricSwitch,
        el("span", { class: "el-spacer" }),
        el("span", { class: "el-muted el-overview-trend-note" }, "悬停查看精确值 · ←/→ 键盘游标"),
      ),
      trendHost,
    );

    faultCountHost = el("span", { class: "el-overview-fault-count" });
    const faultPanel = createPanel({
      title: "未恢复故障",
      subtitle: "按严重度与发生时间排序",
      testId: "fault-panel",
      bodyTestId: "fault-list",
      bodyClass: "el-overview-fault-body",
      className: "el-overview-fault-panel",
      actions: [
        faultCountHost,
        button("全部故障", {
          variant: "ghost",
          size: "sm",
          icon: "external",
          onClick: () => go("#/data?tab=faults"),
          testId: "fault-open-all",
        }),
      ],
    });
    faultBody = faultPanel.body;

    const auditPanel = createPanel({
      title: "近期控制审计",
      subtitle: "最近 5 条执行记录",
      testId: "control-audit-panel",
      bodyTestId: "control-audit-list",
      bodyClass: "el-overview-audit-body",
      className: "el-overview-audit-panel",
      actions: [
        button("审计日志", {
          variant: "ghost",
          size: "sm",
          icon: "external",
          onClick: () => go("#/data?tab=audit"),
          testId: "control-audit-open-all",
        }),
      ],
    });
    auditBody = auditPanel.body;

    const forwardPanel = createPanel({
      title: "转发队列",
      subtitle: "各目标续传积压与容量",
      testId: "forward-queue-panel",
      bodyTestId: "forward-queue-list",
      bodyClass: "el-overview-forward-body",
      className: "el-overview-forward-panel",
      actions: [
        button("转发配置", {
          variant: "ghost",
          size: "sm",
          icon: "external",
          onClick: () => go("#/forwarding"),
          testId: "forward-queue-open-all",
        }),
      ],
    });
    forwardBody = forwardPanel.body;

    const sideStack = el(
      "div",
      { class: "el-overview-side-stack el-vstack el-gap-8" },
      auditPanel.root,
      forwardPanel.root,
    );

    return el(
      "div",
      { class: "el-dashboard-grid el-overview-grid" },
      kpiStrip,
      channelPanel.root,
      trendPanel.root,
      faultPanel.root,
      sideStack,
    );
  }

  function releaseDashboard() {
    destroyChart();
    kpiStrip = null;
    channelBody = null;
    channelTable = null;
    channelSignature = "";
    trendHost = null;
    metricSwitch = null;
    faultBody = null;
    faultCountHost = null;
    auditBody = null;
    forwardBody = null;
  }

  function ensureDashboard() {
    if (
      mode === "dashboard" &&
      kpiStrip &&
      channelBody &&
      trendHost &&
      faultBody &&
      auditBody &&
      forwardBody
    ) {
      return;
    }
    releaseDashboard();
    bodySlot.replaceChildren(buildDashboard());
    mode = "dashboard";
  }

  /* ------------------------------- 状态面 ------------------------------ */

  function isEmptyData() {
    const scenario = topology && topology.scenario;
    const channels = topology && Array.isArray(topology.channels) ? topology.channels : [];
    const devices = topology && Array.isArray(topology.devices) ? topology.devices : [];
    const forwardCount = Array.isArray(targets) ? targets.length : 0;
    return scenario === "empty" || (channels.length === 0 && devices.length === 0 && forwardCount === 0);
  }

  function renderEmpty() {
    const channels = topology && Array.isArray(topology.channels) ? topology.channels : [];
    const devices = topology && Array.isArray(topology.devices) ? topology.devices : [];
    const forwards = Array.isArray(targets) ? targets.length : 0;
    const templates = Math.max(0, num(templatesCount, 0));
    const signature = `${channels.length}|${devices.length}|${templates}|${forwards}`;
    if (mode === "empty" && signature === emptySignature) return;
    releaseDashboard();
    emptySignature = signature;

    const steps = [
      {
        no: "①",
        title: "新建通信通道",
        detail: `当前 ${fmtInt(channels.length)} 个通道`,
        done: channels.length > 0,
        hash: "#/devices",
        testId: "overview-empty-create-channel",
      },
      {
        no: "②",
        title: "导入设备模板",
        detail: `当前 ${fmtInt(templates)} 个模板`,
        done: templates > 0,
        hash: "#/templates",
        testId: "overview-empty-import",
      },
      {
        no: "③",
        title: "添加设备实例",
        detail: `当前 ${fmtInt(devices.length)} 台设备`,
        done: devices.length > 0,
        hash: "#/devices",
        testId: "overview-empty-add-device",
      },
    ];
    const firstIncomplete = steps.find((step) => !step.done) || steps[0];

    const stepList = el(
      "div",
      { class: "el-overview-empty-steps" },
      ...steps.map((step) =>
        el(
          "div",
          { class: `el-overview-empty-step${step.done ? " is-done" : ""}` },
          el("span", { class: "el-overview-empty-step-no", "aria-hidden": "true" }, step.no),
          el(
            "div",
            { class: "el-overview-empty-step-main" },
            el("span", { class: "el-overview-empty-step-title" }, step.title),
            el("span", { class: "el-overview-empty-step-detail el-muted" }, step.detail),
          ),
          badge(step.done ? "已完成" : "未完成", step.done ? "success" : "neutral", {
            icon: step.done ? "check-circle" : "circle",
          }),
          button(step.done ? "查看" : "去完成", {
            variant: "ghost",
            size: "sm",
            icon: "external",
            title: step.title,
            onClick: () => go(step.hash),
            testId: step.testId,
          }),
        ),
      ),
    );

    const panel = el(
      "div",
      { class: "el-panel el-overview-empty-panel", testId: "overview-empty-panel" },
      el(
        "div",
        { class: "el-panel-body el-overview-empty-body" },
        emptyState({
          icon: "overview",
          title: "还没有可观测的运行配置",
          description: el(
            "div",
            { class: "el-overview-empty-guide" },
            el(
              "p",
              { class: "el-overview-empty-lead" },
              "按以下 3 步完成初始配置后，这里会显示通道在线、测点质量、通信趋势与转发积压。",
            ),
            stepList,
          ),
          testId: "overview-empty",
          className: "el-overview-empty",
          actions: [
            {
              label: `继续第 ${firstIncomplete.no} 步：${firstIncomplete.title}`,
              variant: "primary",
              icon: "arrow-right",
              onClick: () => go(firstIncomplete.hash),
              testId: "overview-empty-primary",
            },
          ],
        }),
      ),
    );
    bodySlot.replaceChildren(
      el("div", { class: "el-overview-empty-wrap" }, panel),
    );
    mode = "empty";
  }

  function renderFatal(error) {
    mode = "fatal";
    releaseDashboard();
    stateTags.replaceChildren();
    statusTagSignature = null;
    bodySlot.classList.remove("is-stale");
    statusText.textContent = "加载失败";
    statusText.title = "";
    statusText.style.color = "var(--godesk-danger)";
    bodySlot.replaceChildren(
      errorState(error, () => {
        void load({ initial: true, force: true });
      }),
    );
  }

  function syncStatusTags() {
    const status = health ? String(health.status || "") : "";
    const storageDegraded = Boolean(health && (health.storage_degraded || health.history_degraded));
    const diskFree = num(health && health.disk_free_mb, NaN);
    const lowDisk = Number.isFinite(diskFree) && diskFree > 0 && diskFree < 20;
    const signature = `${status}|${storageDegraded}|${lowDisk}|${Math.round(Number.isFinite(diskFree) ? diskFree : -1)}|${lastUpdatedAt || 0}`;
    if (signature === statusTagSignature) return;
    statusTagSignature = signature;

    const tags = [];
    if (status === "offline") {
      const knownTime = lastUpdatedAt ? fmtTime(lastUpdatedAt, false) : "—";
      tags.push(
        el(
          "span",
          {
            class: "el-overview-statetag",
            testId: "overview-core-offline",
            title:
              "核心服务离线 · 数据已冻结：当前展示最后一次已知运行数据，实时刷新已暂停；恢复核心连接后自动恢复刷新。",
          },
          badge("已冻结", "warning", { icon: "pause" }),
          el("span", { class: "el-overview-statetag-time el-mono" }, `最后已知 ${knownTime}`),
        ),
      );
    }
    if (storageDegraded || lowDisk) {
      const freeText = Number.isFinite(diskFree) ? fmtBytes(diskFree * 1024 * 1024) : "未知";
      tags.push(
        el(
          "span",
          {
            class: "el-overview-statetag",
            testId: "overview-storage-degraded",
            title: `磁盘剩余 ${freeText}${storageDegraded ? "，历史写入已暂停" : "，低于安全阈值"}；SQLite 配额 ${fmtInt(HISTORY_QUOTA_MB)} MB，控制与写报文可能被拒绝（503 STORAGE_UNAVAILABLE）。`,
          },
          badge(lowDisk ? "存储降级" : "存储告警", lowDisk ? "danger" : "warning", { icon: "disk" }),
          el("span", { class: "el-overview-statetag-time el-mono" }, `${freeText} 可用`),
        ),
      );
    }
    stateTags.replaceChildren(...tags);
    stateTags.hidden = tags.length === 0;
  }

  function updateStatus() {
    if (!lastUpdatedAt) {
      statusText.textContent = "加载中…";
      statusText.title = "";
      statusText.style.color = "";
      statusText.hidden = false;
      return;
    }
    const offline = health && health.status === "offline";
    let text = offline
      ? `最后已知 ${fmtTime(lastUpdatedAt, false)} · 已冻结`
      : `更新于 ${fmtTime(lastUpdatedAt, false)}`;
    if (refreshError) text += " · 刷新失败";
    statusText.textContent = text;
    statusText.title = fmtDateTime(lastUpdatedAt);
    statusText.style.color = refreshError
      ? "var(--godesk-danger)"
      : offline
        ? "var(--godesk-warning)"
        : "";
    // 离线时页头右侧已有「已冻结」状态标签，避免重复展示同一时间。
    statusText.hidden = Boolean(offline && !refreshError);
  }

  function applyData(force) {
    syncStatusTags();
    const offline = Boolean(health && health.status === "offline");
    bodySlot.classList.toggle("is-stale", offline);
    if (isEmptyData()) {
      renderEmpty();
      updateStatus();
      return;
    }
    ensureDashboard();
    renderKpis();
    renderChannelTable(force);
    refreshTrendChart();
    renderFaults(force);
    renderAudits(force);
    renderForwardQueue(force);
    updateStatus();
  }

  /* ------------------------------ 数据加载 ----------------------------- */

  async function load(options = {}) {
    if (destroyed) return;
    if (loading) {
      queued = true;
      return;
    }
    const manual = options.manual === true;
    const force = options.force === true || manual;
    const client = ctx && ctx.dataClient;
    if (
      !client ||
      !client.system ||
      !client.devices ||
      !client.data ||
      !client.forwarding
    ) {
      renderFatal(new Error("数据服务不可用，请刷新页面重试。"));
      return;
    }

    loading = true;
    lastLoadStarted = Date.now();
    if (manual) setBusy(refreshBtn, true);
    try {
      // 模板数量仅用于空态 3 步引导的完成态；失败时退化为 0，不影响主数据。
      const templatesPromise =
        client.templates && typeof client.templates.listTemplates === "function"
          ? client.templates.listTemplates().catch(() => [])
          : Promise.resolve([]);
      const [nextHealth, nextMetrics, nextTopology, nextFaults, nextAudits, nextTargets, nextTemplates] =
        await Promise.all([
          client.system.getHealth(),
          client.system.getMetrics(),
          client.devices.getTopologySnapshot(),
          client.data.listFaults({ unresolved_only: true }),
          client.data.listControlAudits({ limit: 5 }),
          client.forwarding.listTargets(),
          templatesPromise,
        ]);
      if (destroyed) return;
      health = nextHealth || null;
      metrics = nextMetrics || null;
      topology = nextTopology || null;
      faults = Array.isArray(nextFaults) ? nextFaults : [];
      audits = Array.isArray(nextAudits) ? nextAudits : [];
      targets = Array.isArray(nextTargets) ? nextTargets : [];
      templatesCount = Array.isArray(nextTemplates) ? nextTemplates.length : 0;
      refreshError = null;
      dataLoaded = true;
      lastUpdatedAt = Date.now();
      applyData(force);
    } catch (error) {
      if (destroyed) return;
      refreshError = error;
      const message = error && error.message ? error.message : String(error);
      console.warn("[overview] 运行概览刷新失败：" + message);
      if (!dataLoaded) {
        renderFatal(error);
      } else {
        updateStatus();
      }
      if (manual) {
        notify(`刷新失败：${message}`, { tone: "danger", testId: "overview-refresh-error" });
      }
    } finally {
      loading = false;
      if (destroyed) return;
      if (manual) setBusy(refreshBtn, false);
      if (queued) {
        queued = false;
        scheduleRefresh();
      }
    }
  }

  function scheduleRefresh() {
    if (destroyed || refreshTimer) return;
    const elapsed = Date.now() - lastLoadStarted;
    const wait = Math.max(0, REFRESH_MIN_MS - elapsed);
    refreshTimer = setTimeout(() => {
      refreshTimer = 0;
      if (!destroyed) void load({ quiet: true });
    }, wait);
  }

  /* ------------------------------ 订阅清理 ----------------------------- */

  const unsubscribes = [];
  const client = ctx && ctx.dataClient;
  if (client && typeof client.on === "function") {
    try {
      unsubscribes.push(client.on("tick", scheduleRefresh));
      unsubscribes.push(client.on("health", scheduleRefresh));
    } catch (error) {
      console.warn("[overview] 数据事件订阅失败", error);
    }
  }

  let layoutUnsub = null;
  if (typeof ctx.onLayout === "function") {
    layoutUnsub = ctx.onLayout((nextBreakpoint) => {
      if (destroyed) return;
      breakpoint = nextBreakpoint || breakpoint;
      view.dataset.bp = breakpoint;
      syncChannelColumns();
    });
  }

  void load({ initial: true });

  return {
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
          console.warn("[overview] 布局订阅清理失败", error);
        }
        layoutUnsub = null;
      }
      for (const unsubscribe of unsubscribes) {
        try {
          if (typeof unsubscribe === "function") unsubscribe();
        } catch (error) {
          console.warn("[overview] 数据订阅清理失败", error);
        }
      }
      unsubscribes.length = 0;
      releaseDashboard();
    },
  };
}
