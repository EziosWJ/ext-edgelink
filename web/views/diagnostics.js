/**
 * web/views/diagnostics.js — 通信诊断（实时报文流 / 译码器 / 通道统计 / 手动发送 / 抓包）。
 *
 * 设计要点：
 *  - 报文流采用“事件合并 + rAF 增量追加”，批量帧只触发一次 DOM 更新；
 *    暂停时冻结显示，恢复时重新拉取快照，避免本地缓存与核心状态漂移。
 *  - 过滤变化一律回到 dataClient.diagnostics.listFrames，保证与后端过滤语义一致。
 *  - 写功能码前端完整校验 + 二次确认；后端仍做 1–247、字节数等双保险。
 *  - 抓包倒计时/大小依赖 tick 事件轮询 getCaptureStatus；导出使用本地 Blob 下载，零网络。
 */

import {
  el,
  icon,
  button,
  iconButton,
  badge,
  tabs,
  spacer,
  select,
  input,
  field,
  formGrid,
  searchInput,
  segmented,
  emptyState,
  loadingState,
  errorState,
  banner,
  kvList,
  progressBar,
  resultBadge,
  directionBadge,
  openModal,
  setBusy,
  dot,
} from "../components.js";
import {
  fmtInt,
  fmtBytes,
  fmtPercent,
  fmtLatency,
  fmtTime,
  fmtDateTime,
  parseHex,
  parseModbusFrame,
  fcName,
  exceptionName,
  modeLabel,
  modeShortLabel,
  directionLabel,
  resultLabel,
  formatAddress,
  parseAddress,
} from "../format.js";

/* -------------------------------------------------------------------------- */
/* 常量与纯函数                                                               */
/* -------------------------------------------------------------------------- */

const FC_LIST = [1, 2, 3, 4, 5, 6, 15, 16];
const WRITE_FCS = new Set([5, 6, 15, 16]);
const RESULT_VALUES = ["ok", "timeout", "crc_err", "exception", "io_err"];
const WRITE_WARNING_TEXT =
  "将通过通道调度器直接发送至物理设备，强制记录审计且不自动重试（NoRetry）。";

const SOURCE_LABELS = Object.freeze({
  poll: "轮询",
  control: "控制",
  manual: "手动",
  probe: "探测",
});

const FRAME_COLUMNS = Object.freeze([
  { key: "seq", label: "序号", width: "48px", cls: "el-diag-col-seq", align: "right" },
  { key: "time", label: "时间", width: "100px", cls: "el-diag-col-time" },
  { key: "direction", label: "方向", width: "50px", cls: "el-diag-col-direction" },
  { key: "channel", label: "通道 / 模式", width: "118px", cls: "el-diag-col-channel" },
  { key: "device", label: "设备 (Slave)", width: "110px", cls: "el-diag-col-device" },
  { key: "source", label: "来源", width: "48px", cls: "el-diag-col-source" },
  { key: "fc", label: "FC", width: "36px", cls: "el-diag-col-fc" },
  { key: "hex", label: "Hex 原始帧", cls: "el-diag-col-hex" },
  { key: "duration", label: "耗时", width: "60px", cls: "el-diag-col-duration", align: "right" },
  { key: "result", label: "结果", width: "84px", cls: "el-diag-col-result" },
]);

const HEX_PART_LABELS = Object.freeze({
  mbap: "MBAP 头",
  unit: "SlaveID / UnitID",
  fc: "功能码",
  data: "PDU 数据",
  crc: "CRC16 校验",
});

const KIND_LABELS = Object.freeze({
  request: "请求",
  response: "响应",
  exception: "异常响应",
});

const CHANNEL_STATUS_LABELS = Object.freeze({
  idle: "空闲",
  polling: "轮询中",
  backoff: "退避重连",
  disabled: "停用",
});

const INLINE_NOTE_STYLE = Object.freeze({
  display: "flex",
  gap: "6px",
  alignItems: "flex-start",
  fontSize: "0.75rem",
  lineHeight: "1.4",
  padding: "2px 0",
});

function frameKey(frame) {
  if (!frame) return "";
  if (frame.seq !== undefined && frame.seq !== null) return String(frame.seq);
  return `${frame.ts}-${frame.direction}-${frame.hex}`;
}

function resultTone(result) {
  if (result === "timeout") return "warning";
  if (result === "crc_err" || result === "exception" || result === "io_err") return "danger";
  return null;
}

function fcHex(fc) {
  const value = Number(fc);
  if (!Number.isFinite(value)) return "—";
  return (value & 0xff).toString(16).toUpperCase().padStart(2, "0");
}

function crcHex(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return `0x${(number & 0xffff).toString(16).toUpperCase().padStart(4, "0")}`;
}

function registerTypeForFc(fc) {
  const code = Number(fc);
  if (code === 1 || code === 5 || code === 15) return "coil";
  if (code === 2) return "discrete";
  if (code === 4) return "input";
  return "holding";
}

function quantityLimitForFc(fc) {
  const code = Number(fc);
  if (code === 1 || code === 2) return 2000;
  if (code === 3 || code === 4) return 125;
  if (code === 15 || code === 16) return 123;
  return 1;
}

function byteLengthForFc(fc, quantity) {
  const code = Number(fc);
  const count = Math.max(1, Math.trunc(Number(quantity) || 1));
  if (code === 15) return Math.ceil(count / 8);
  if (code === 16) return count * 2;
  return 2;
}

function sourceLabelOf(source) {
  return SOURCE_LABELS[source] || String(source || "—");
}

function fullTimestamp(ts) {
  const date = new Date(Number(ts));
  if (Number.isNaN(date.getTime())) return "—";
  return `${fmtDateTime(ts)}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

function truncateHex(hex, maxLength = 64) {
  const text = String(hex || "");
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}…`;
}

function filtersActive(filter) {
  return (
    filter.channel_id !== "all" ||
    filter.device_id !== "all" ||
    filter.direction !== "all" ||
    filter.result !== "all" ||
    filter.fc !== "all" ||
    Boolean(String(filter.q || "").trim())
  );
}

function frameMatchesFilter(frame, filter) {
  if (!frame) return false;
  if (filter.channel_id !== "all" && frame.channel_id !== filter.channel_id) return false;
  if (filter.device_id !== "all" && frame.device_id !== filter.device_id) return false;
  if (filter.direction !== "all" && frame.direction !== filter.direction) return false;
  if (filter.result !== "all" && frame.result !== filter.result) return false;
  if (filter.fc !== "all" && String(frame.fc) !== String(filter.fc)) return false;
  const keyword = String(filter.q || "").trim().toLowerCase();
  if (keyword) {
    const haystack = [frame.hex, frame.device_id, frame.device_name, frame.error_msg]
      .map((value) => String(value === undefined || value === null ? "" : value).toLowerCase())
      .join(" ");
    if (!haystack.includes(keyword)) return false;
  }
  return true;
}

function apiFilterOf(filter) {
  const out = {};
  if (filter.channel_id !== "all") out.channel_id = filter.channel_id;
  if (filter.device_id !== "all") out.device_id = filter.device_id;
  if (filter.direction !== "all") out.direction = filter.direction;
  if (filter.result !== "all") out.result = filter.result;
  if (filter.fc !== "all") out.fc = Number(filter.fc);
  if (String(filter.q || "").trim()) out.q = String(filter.q).trim();
  return out;
}

function idleCapture() {
  return {
    active: false,
    status: "idle",
    started_at: null,
    max_duration_sec: 0,
    max_size_mb: 0,
    elapsed_sec: 0,
    bytes: 0,
    frames: 0,
    remaining_sec: 0,
    stop_reason: "",
  };
}

function normalizeCapture(status) {
  return Object.assign(idleCapture(), status && typeof status === "object" ? status : {});
}

function captureReasonLabel(reason) {
  if (reason === "manual") return "手动停止";
  if (reason === "duration") return "达到时长上限";
  if (reason === "size") return "达到文件大小上限";
  return "已结束";
}

function captureSummaryText(status) {
  const data = normalizeCapture(status);
  const elapsed = Math.max(0, Math.round(Number(data.elapsed_sec) || 0));
  return `抓包结束（${captureReasonLabel(data.stop_reason)}）· 时长 ${elapsed}s · 文件 ${fmtBytes(
    Number(data.bytes) || 0,
  )} · 报文 ${fmtInt(Number(data.frames) || 0)} 帧`;
}

function errorMessageOf(error) {
  if (!error) return "未知错误";
  if (typeof error === "string") return error;
  if (error.message) return String(error.message);
  return String(error);
}

function oneLine(value) {
  return String(value === undefined || value === null ? "" : value).replace(/[\t\r\n]+/g, " ");
}

/* -------------------------------------------------------------------------- */
/* 视图入口                                                                   */
/* -------------------------------------------------------------------------- */

export function mount(root, ctx, route) {
  const dc = ctx.dataClient;
  const initialQuery = route && route.query ? { ...route.query } : {};

  const state = {
    destroyed: false,
    ready: false,
    scenario: "normal",
    topology: null,
    channels: [],
    devices: [],
    frames: [],
    seqSet: new Set(),
    pending: [],
    rawCount: 0,
    capacity: 2000,
    selectedFrame: null,
    selectedSeq: null,
    filter: {
      channel_id: "all",
      device_id: "all",
      direction: "all",
      result: "all",
      fc: "all",
      q: "",
    },
    paused: false,
    autoscroll: true,
    activeTab: "decoder",
    channelStats: [],
    statsLoadedAt: 0,
    statsLoading: false,
    statsWarned: false,
    capture: idleCapture(),
    captureSummary: null,
    captureBusy: false,
    stopBusy: false,
    captureWarned: false,
    captureConfig: { maxDurationSec: 60, maxSizeMb: 5 },
    manual: {
      channelId: "",
      slave: "1",
      fc: "3",
      address: "0",
      addrMode: "offset",
      quantity: "1",
      data: "00 64",
    },
    manualBusy: false,
    flushRaf: 0,
    searchTimer: 0,
    exportTimer: 0,
    loadToken: 0,
    openModal: null,
  };

  const els = {
    pauseWrap: null,
    autoscrollWrap: null,
    clearBtn: null,
    refreshBtn: null,
    captureWrap: null,
    exportBtn: null,
    capacity: null,
    summary: null,
    pausedBadge: null,
    channelSelect: null,
    deviceSelect: null,
    directionSelect: null,
    resultSelect: null,
    fcSelect: null,
    searchRoot: null,
    searchInput: null,
    notices: null,
    frameWrap: null,
    frameBody: null,
    emptyRow: null,
    captureStrip: null,
    captureBody: null,
    captureMode: "",
    captureKey: "",
    tabs: null,
    decoderPanel: null,
    statsPanel: null,
    manualPanel: null,
    manualChannelSelect: null,
    manualMode: null,
    manualSlave: null,
    manualSlaveError: null,
    manualFc: null,
    manualAddress: null,
    manualAddressMode: null,
    manualAddressError: null,
    manualAddressPreview: null,
    manualQuantity: null,
    manualQuantityError: null,
    manualData: null,
    manualDataHint: null,
    manualDataError: null,
    manualFormError: null,
    manualSend: null,
    manualQuantityField: null,
    manualDataField: null,
    writeWarning: null,
  };

  const rowMap = new Map();
  const subscriptions = [];
  let layoutUnsub = null;
  let lastRecoveryAttempt = 0;

  const view = el("div", {
    class: "el-view",
    data: { view: "diagnostics" },
  });
  view.dataset.bp = typeof ctx.getBreakpoint === "function" ? ctx.getBreakpoint() : "lg";

  const toolbar = buildToolbar();
  const filterbar = buildFilterbar();
  const content = el("div", { class: "el-content el-content--fill el-diag-content" });
  content.append(loadingState("正在加载报文流与通道信息…"));
  view.append(toolbar, filterbar, content);
  root.append(view);

  if (typeof ctx.onLayout === "function") {
    layoutUnsub = ctx.onLayout((bp) => {
      view.dataset.bp = bp;
    });
  }

  subscriptions.push(dc.on("frame", onFrame));
  subscriptions.push(dc.on("tick", onTick));

  fire(loadInitial());

  return {    destroy,
    beforeLeave() {
      return true;
    },
    focusSearch() {
      if (els.searchInput && typeof els.searchInput.focus === "function") els.searchInput.focus();
    },
  };

  /* ------------------------------ 生命周期 ------------------------------ */

  /** 吞掉后台任务拒绝，避免任何未处理 Promise 进入全局错误流。 */
  function fire(promise) {
    if (promise && typeof promise.catch === "function") {
      promise.catch((error) => {
        console.warn("[diagnostics] 后台任务失败：", error);
      });
    }
  }

  function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    if (state.flushRaf) {
      cancelAnimationFrame(state.flushRaf);
      state.flushRaf = 0;
    }
    if (state.searchTimer) {
      clearTimeout(state.searchTimer);
      state.searchTimer = 0;
    }
    if (state.exportTimer) {
      clearTimeout(state.exportTimer);
      state.exportTimer = 0;
    }
    for (const unsubscribe of subscriptions.splice(0)) {
      try {
        if (typeof unsubscribe === "function") unsubscribe();
      } catch {
        /* 取消订阅失败不影响销毁 */
      }
    }
    if (layoutUnsub) {
      try {
        layoutUnsub();
      } catch {
        /* 忽略 */
      }
      layoutUnsub = null;
    }
    if (state.openModal) {
      try {
        state.openModal.close("view-destroy");
      } catch {
        /* 已关闭则忽略 */
      }
      state.openModal = null;
    }
    state.pending = [];
    rowMap.clear();
  }

  /* ------------------------------ 工具栏 ------------------------------ */

  function buildToolbar() {
    const bar = el("div", {
      class: "el-view-toolbar el-diag-toolbar",
      testId: "diag-toolbar",
    });
    bar.append(
      el(
        "div",
        { class: "el-view-heading" },
        el("h1", { class: "el-view-title", testId: "view-title" }, "通信诊断"),
        el("span", { class: "el-view-subtitle" }, "实时报文流 · 帧译码 · 手动发送"),
      ),
    );

    els.pauseWrap = el("span", { class: "el-diag-btn-wrap" });
    els.autoscrollWrap = el("span", { class: "el-diag-btn-wrap" });

    els.clearBtn = iconButton("trash", "清空报文缓冲", () => fire(clearFrames()), {
      size: "sm",
      testId: "diag-clear",
      title: "清空报文缓冲",
    });
    els.refreshBtn = iconButton("refresh", "刷新报文", () => fire(reloadFrames({ countAll: true, toast: true })), {
      size: "sm",
      testId: "diag-refresh",
      title: "立即刷新报文快照",
    });

    els.pausedBadge = el(
      "span",
      { class: "el-diag-paused-badge", hidden: true },
      badge("已暂停", "warning", { icon: "pause" }),
    );
    els.capacity = el(
      "span",
      { class: "el-diag-capacity el-muted el-num", testId: "diag-capacity" },
      "环形缓冲 2000 帧 · 当前 0",
    );
    els.captureWrap = el("span", { class: "el-diag-btn-wrap" });
    els.exportBtn = button("导出", {
      variant: "secondary",
      icon: "download",
      size: "sm",
      testId: "diag-export",
      title: "导出当前过滤报文为 .txt",
      onClick: () => exportFrames(),
    });

    bar.append(
      els.pauseWrap,
      els.autoscrollWrap,
      els.clearBtn,
      els.refreshBtn,
      spacer(),
      els.pausedBadge,
      els.capacity,
      els.captureWrap,
      els.exportBtn,
    );

    renderPauseButton();
    renderAutoscrollButton();
    renderCaptureButton();
    return bar;
  }

  function renderPauseButton() {
    if (!els.pauseWrap) return;
    const disabled = !state.ready || state.scenario === "empty";
    const node = button(state.paused ? "继续" : "暂停", {
      variant: state.paused ? "primary" : "secondary",
      icon: state.paused ? "play" : "pause",
      size: "sm",
      disabled,
      pressed: state.paused,
      testId: "diag-pause",
      title: state.paused ? "恢复实时报文流" : "暂停实时报文流",
      onClick: togglePause,
    });
    els.pauseWrap.replaceChildren(node);
  }

  function renderAutoscrollButton() {
    if (!els.autoscrollWrap) return;
    const disabled = !state.ready || state.scenario === "empty";
    const node = iconButton("arrow-down", "自动滚屏", toggleAutoscroll, {
      size: "sm",
      disabled,
      pressed: state.autoscroll,
      testId: "diag-autoscroll",
      title: state.autoscroll ? "关闭自动滚屏" : "开启自动滚屏",
    });
    els.autoscrollWrap.replaceChildren(node);
  }

  function captureBlockedReason() {
    if (!state.ready) return "数据加载中";
    if (state.scenario === "empty" || !state.channels.length) return "无可用通道，无法抓包";
    if (state.scenario === "core_offline") return "核心服务离线，无法启动抓包";
    return "";
  }

  function renderCaptureButton() {
    if (!els.captureWrap) return;
    const blocked = captureBlockedReason();
    const active = Boolean(state.capture && state.capture.active);
    const key = `${active ? "active" : "idle"}|${blocked}`;
    if (els.captureKey === key) return;
    els.captureKey = key;
    els.captureWrap.replaceChildren(
      button(active ? "抓包中" : "抓包", {
        variant: active ? "primary" : "secondary",
        icon: active ? "stop" : "scan",
        size: "sm",
        disabled: Boolean(blocked),
        title: blocked || (active ? "查看抓包进度 / 停止抓包" : "配置并启动按需磁盘抓包"),
        testId: "capture-toggle",
        onClick: () => fire(openCaptureModal()),
      }),
    );
  }

  /* ------------------------------ 过滤栏 ------------------------------ */

  function styleFilterControl(node, basis, minWidth) {
    node.style.flex = `0 1 ${basis}px`;
    node.style.width = "auto";
    node.style.minWidth = `${minWidth}px`;
    return node;
  }

  function buildFilterbar() {
    const bar = el("div", {
      class: "el-toolbar-row el-diag-filterbar",
      testId: "diag-filters",
      style: {
        flex: "none",
        padding: "6px 12px",
        borderBlockEnd: "1px solid var(--godesk-divider)",
        background: "var(--godesk-subtle)",
      },
    });

    els.channelSelect = styleFilterControl(
      select({
        options: [{ value: "all", label: "全部通道", title: "全部通道" }],
        value: "all",
        ariaLabel: "通道过滤",
        testId: "diag-channel-filter",
        onChange: onChannelFilterChange,
      }),
      156,
      124,
    );
    els.deviceSelect = styleFilterControl(
      select({
        options: [{ value: "all", label: "全部设备", title: "全部设备" }],
        value: "all",
        ariaLabel: "设备过滤",
        testId: "diag-device-filter",
        onChange: onDeviceFilterChange,
      }),
      148,
      118,
    );
    els.directionSelect = styleFilterControl(
      select({
        options: [
          { value: "all", label: "全部方向", title: "全部方向" },
          { value: "tx", label: "TX 发送" },
          { value: "rx", label: "RX 接收" },
        ],
        value: "all",
        ariaLabel: "方向过滤",
        testId: "diag-direction-filter",
        onChange: onDirectionFilterChange,
      }),
      120,
      104,
    );
    els.resultSelect = styleFilterControl(
      select({
        options: [{ value: "all", label: "全部结果", title: "全部结果" }].concat(
          RESULT_VALUES.map((result) => ({
            value: result,
            label: `${resultLabel(result)} (${result})`,
          })),
        ),
        value: "all",
        ariaLabel: "结果过滤",
        testId: "diag-result-filter",
        onChange: onResultFilterChange,
      }),
      148,
      126,
    );
    els.fcSelect = styleFilterControl(
      select({
        options: [{ value: "all", label: "全部功能码", title: "全部功能码" }].concat(
          FC_LIST.map((fc) => ({ value: String(fc), label: fcName(fc) })),
        ),
        value: "all",
        ariaLabel: "功能码过滤",
        testId: "diag-fc-filter",
        onChange: onFcFilterChange,
      }),
      134,
      108,
    );

    els.searchRoot = searchInput({
      value: "",
      placeholder: "关键字：Hex / 设备 / 错误",
      testId: "diag-search",
      ariaLabel: "报文关键字过滤",
      onInput: onSearchInput,
    });
    els.searchRoot.style.flex = "1 1 200px";
    els.searchRoot.style.maxWidth = "320px";
    els.searchInput = els.searchRoot.input;

    els.summary = el("span", {
      class: "el-muted el-diag-summary el-num",
      testId: "diag-stats-summary",
      style: { flex: "1 1 220px", minWidth: "0" },
    });
    els.summary.textContent = "显示 0 帧";

    bar.append(
      els.channelSelect,
      els.deviceSelect,
      els.directionSelect,
      els.resultSelect,
      els.fcSelect,
      els.searchRoot,
      els.summary,
    );
    return bar;
  }

  function setSelectOptions(node, options, value) {
    if (!node) return;
    const list = Array.isArray(options) ? options : [];
    node.replaceChildren();
    for (const option of list) {
      node.append(
        el(
          "option",
          {
            value: option.value === undefined || option.value === null ? "" : String(option.value),
            disabled: Boolean(option.disabled),
          },
          option.label,
        ),
      );
    }
    const desired = value === undefined || value === null ? "" : String(value);
    node.value = desired;
    if (node.value !== desired && list.length > 0) node.value = String(list[0].value);
  }

  function devicesForChannel(channelId) {
    if (channelId === "all") return state.devices.slice();
    return state.devices.filter((device) => device.channel_id === channelId);
  }

  function rebuildChannelOptions() {
    const options = [{ value: "all", label: "全部通道", title: "全部通道" }].concat(
      state.channels.map((channel) => ({
        value: channel.id,
        label: `${channel.name} · ${modeShortLabel(channel.mode)}`,
      })),
    );
    setSelectOptions(els.channelSelect, options, state.filter.channel_id);
  }

  function rebuildDeviceOptions() {
    const devices = devicesForChannel(state.filter.channel_id);
    if (
      state.filter.device_id !== "all" &&
      !devices.some((device) => device.id === state.filter.device_id)
    ) {
      state.filter.device_id = "all";
    }
    const options = [{ value: "all", label: "全部设备", title: "全部设备" }].concat(
      devices.map((device) => ({
        value: device.id,
        label: `${device.name} #${device.slave_id}`,
      })),
    );
    setSelectOptions(els.deviceSelect, options, state.filter.device_id);
  }

  function rebuildFilterOptions() {
    rebuildChannelOptions();
    rebuildDeviceOptions();
  }

  function syncFilterControls() {
    if (els.channelSelect) els.channelSelect.value = state.filter.channel_id;
    if (els.deviceSelect) els.deviceSelect.value = state.filter.device_id;
    if (els.directionSelect) els.directionSelect.value = state.filter.direction;
    if (els.resultSelect) els.resultSelect.value = state.filter.result;
    if (els.fcSelect) els.fcSelect.value = state.filter.fc;
    if (els.searchInput && els.searchInput.value !== state.filter.q) els.searchInput.value = state.filter.q;
  }

  function setFiltersEnabled(enabled) {
    for (const node of [
      els.channelSelect,
      els.deviceSelect,
      els.directionSelect,
      els.resultSelect,
      els.fcSelect,
    ]) {
      if (node) node.disabled = !enabled;
    }
    if (els.searchInput) els.searchInput.disabled = !enabled;
  }

  function syncFilterQuery() {
    try {
      const filter = state.filter;
      ctx.setQuery({
        channel: filter.channel_id === "all" ? "" : filter.channel_id,
        device: filter.device_id === "all" ? "" : filter.device_id,
        direction: filter.direction === "all" ? "" : filter.direction,
        result: filter.result === "all" ? "" : filter.result,
        fc: filter.fc === "all" ? "" : filter.fc,
        q: filter.q || "",
      });
    } catch (error) {
      console.warn("[diagnostics] 更新路由过滤参数失败：", error);
    }
  }

  function commitFilterChange() {
    state.pending = [];
    state.loadToken += 1;
    syncFilterQuery();
    fire(reloadFrames({ scrollBottom: true }));
  }

  function onChannelFilterChange(value) {
    const exists = value === "all" || state.channels.some((channel) => channel.id === value);
    state.filter.channel_id = exists ? value : "all";
    rebuildDeviceOptions();
    syncFilterControls();
    commitFilterChange();
  }

  function onDeviceFilterChange(value) {
    const devices = devicesForChannel(state.filter.channel_id);
    const exists = value === "all" || devices.some((device) => device.id === value);
    state.filter.device_id = exists ? value : "all";
    syncFilterControls();
    commitFilterChange();
  }

  function onDirectionFilterChange(value) {
    state.filter.direction = value === "tx" || value === "rx" ? value : "all";
    syncFilterControls();
    commitFilterChange();
  }

  function onResultFilterChange(value) {
    state.filter.result = RESULT_VALUES.includes(value) ? value : "all";
    syncFilterControls();
    commitFilterChange();
  }

  function onFcFilterChange(value) {
    state.filter.fc = FC_LIST.map(String).includes(String(value)) ? String(value) : "all";
    syncFilterControls();
    commitFilterChange();
  }

  function onSearchInput(value) {
    state.filter.q = String(value || "");
    if (state.searchTimer) clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      state.searchTimer = 0;
      if (state.destroyed || !state.ready) return;
      try {
        commitFilterChange();
      } catch (error) {
        console.warn("[diagnostics] 关键字过滤失败：", error);
      }
    }, 250);
  }

  function resetFilters() {
    state.filter = {
      channel_id: "all",
      device_id: "all",
      direction: "all",
      result: "all",
      fc: "all",
      q: "",
    };
    rebuildFilterOptions();
    syncFilterControls();
    commitFilterChange();
  }

  /* ------------------------------ 初始加载 ------------------------------ */

  async function loadInitial() {
    if (state.destroyed) return;
    state.ready = false;
    content.replaceChildren(loadingState("正在加载报文流与通道信息…"));
    setFiltersEnabled(false);
    applyInteractiveState();

    let topology = null;
    try {
      topology = await dc.devices.getTopologySnapshot();
    } catch (error) {
      console.warn("[diagnostics] 拓扑加载失败，使用空通道列表：", error);
    }
    if (state.destroyed) return;

    const safeTopology = topology && typeof topology === "object" ? topology : {
      scenario: "normal",
      channels: [],
      devices: [],
    };
    state.topology = safeTopology;
    state.channels = Array.isArray(safeTopology.channels) ? safeTopology.channels : [];
    state.devices = Array.isArray(safeTopology.devices) ? safeTopology.devices : [];
    state.scenario = typeof safeTopology.scenario === "string" ? safeTopology.scenario : "normal";

    applyInitialFilter(initialQuery);

    let frames = [];
    let allFrames = null;
    let stats = [];
    let captureStatus = idleCapture();
    let settings = null;
    try {
      const results = await Promise.all([
        dc.diagnostics.listFrames(apiFilterOf(state.filter)),
        dc.diagnostics.listFrames({}).catch((error) => {
          console.warn("[diagnostics] 全量报文计数失败：", error);
          return null;
        }),
        dc.diagnostics.getChannelStats().catch((error) => {
          console.warn("[diagnostics] 通道统计加载失败：", error);
          return [];
        }),
        dc.diagnostics.getCaptureStatus().catch((error) => {
          console.warn("[diagnostics] 抓包状态加载失败：", error);
          return idleCapture();
        }),
        dc.system.getSettings().catch((error) => {
          console.warn("[diagnostics] 系统设置加载失败：", error);
          return null;
        }),
      ]);
      frames = Array.isArray(results[0]) ? results[0] : [];
      allFrames = Array.isArray(results[1]) ? results[1] : null;
      stats = Array.isArray(results[2]) ? results[2] : [];
      captureStatus = results[3] || idleCapture();
      settings = results[4] || null;
    } catch (error) {
      if (state.destroyed) return;
      state.ready = false;
      console.warn("[diagnostics] 初始化失败：", error);
      content.replaceChildren(
        errorState(error, () => {
          fire(loadInitial());
        }),
      );
      applyInteractiveState();
      return;
    }

    if (state.destroyed) return;

    try {
      const capacity = Number(settings && settings.diag_ring_capacity);
      state.capacity = Number.isFinite(capacity) && capacity >= 100 ? Math.trunc(capacity) : 2000;
      state.channelStats = stats;
      state.statsLoadedAt = Date.now();
      state.capture = normalizeCapture(captureStatus);
      if (!state.capture.active && state.capture.status !== "idle") {
        state.captureSummary = state.capture;
      }
      state.rawCount = Math.min(
        state.capacity,
        allFrames ? allFrames.length : frames.length,
      );

      buildLayout();
      rebuildFilterOptions();
      syncFilterControls();
      replaceFrames(frames, { scrollBottom: true });
      applyScenarioState();
      renderStatsPanel();
      renderDecoderPanel();
      renderCapture();
      state.ready = true;
      setFiltersEnabled(state.scenario !== "empty" && state.channels.length > 0);
      applyInteractiveState();
      updateSummary();

      if (state.pending.length > 0) scheduleFlush();
      if (state.capture.active) fire(pollCapture());
    } catch (error) {
      if (state.destroyed) return;
      state.ready = false;
      console.warn("[diagnostics] 视图构建失败：", error);
      setFiltersEnabled(false);
      content.replaceChildren(
        errorState(error, () => {
          fire(loadInitial());
        }),
      );
      applyInteractiveState();
    }
  }

  function applyInitialFilter(query) {
    const channel = String(query.channel || "");
    state.filter.channel_id = state.channels.some((item) => item.id === channel) ? channel : "all";

    const device = String(query.device || "");
    const devices = devicesForChannel(state.filter.channel_id);
    state.filter.device_id = devices.some((item) => item.id === device) ? device : "all";

    const direction = String(query.direction || "");
    state.filter.direction = direction === "tx" || direction === "rx" ? direction : "all";

    const result = String(query.result || "");
    state.filter.result = RESULT_VALUES.includes(result) ? result : "all";

    const fc = String(query.fc || "");
    state.filter.fc = FC_LIST.map(String).includes(fc) ? fc : "all";

    state.filter.q = typeof query.q === "string" ? query.q : "";
  }

  /* ------------------------------ 场景与状态 ------------------------------ */

  function buildNotices() {
    const wrap = el("div", { class: "el-diag-notices" });
    if (state.scenario === "core_offline") {
      wrap.append(
        banner({
          tone: "danger",
          icon: "alert-triangle",
          title: "核心服务离线",
          message: "实时报文流与统计已暂停，当前显示最后已知数据；手动发送、清空与抓包已禁用。",
          testId: "diag-offline-notice",
          className: "el-banner--context",
        }),
      );
    }
    if (state.scenario === "storage_degraded") {
      wrap.append(
        banner({
          tone: "warning",
          icon: "disk",
          title: "存储降级",
          message: "磁盘剩余空间不足，写报文审计无法落盘；手动写操作将被服务端以 503 STORAGE_UNAVAILABLE 拒绝。",
          testId: "diag-storage-notice",
          className: "el-banner--context",
        }),
      );
    }
    return wrap;
  }

  function applyScenarioState() {
    view.dataset.scenario = state.scenario;
    const notices = buildNotices();
    if (els.notices) {
      els.notices.replaceChildren(...Array.from(notices.childNodes));
    }
    setFiltersEnabled(
      state.ready && state.scenario !== "empty" && state.channels.length > 0,
    );
    renderPauseButton();
    renderAutoscrollButton();
    renderCaptureButton();
    applyInteractiveState();
  }

  function applyInteractiveState() {
    if (els.clearBtn) {
      // Core owns the ring buffer and has no clear endpoint yet.
      if (dc.adapterKind !== "mock") els.clearBtn.hidden = true;
      els.clearBtn.disabled =
        !state.ready ||
        state.scenario === "core_offline" ||
        (state.frames.length === 0 && state.rawCount === 0);
    }
    if (els.refreshBtn) els.refreshBtn.disabled = !state.ready;
    if (els.pausedBadge) els.pausedBadge.hidden = !state.paused;
    if (els.pauseWrap) {
      const node = els.pauseWrap.querySelector("button");
      if (node) node.disabled = !state.ready || state.scenario === "empty";
    }
    if (els.autoscrollWrap) {
      const node = els.autoscrollWrap.querySelector("button");
      if (node) node.disabled = !state.ready || state.scenario === "empty";
    }
    renderCaptureButton();
    updateExportState();
    validateManual();
  }

  function updateExportState() {
    if (!els.exportBtn) return;
    const disabled = !state.ready || state.frames.length === 0;
    if (els.exportBtn.disabled !== disabled) els.exportBtn.disabled = disabled;
    els.exportBtn.title = disabled ? "当前没有可导出的报文" : "导出当前过滤报文为 .txt";
  }

  function togglePause() {
    if (!state.ready) return;
    state.paused = !state.paused;
    state.pending = [];
    state.flushRaf = 0;
    renderPauseButton();
    applyInteractiveState();
    if (state.paused) {
      ctx.toast("实时报文流已暂停，显示内容保持不变。", { tone: "info", title: "通信诊断" });
    } else {
      ctx.toast("已恢复实时刷新，正在同步最新报文…", { tone: "success", title: "通信诊断" });
      fire(reloadFrames({ countAll: true, scrollBottom: true }));
    }
  }

  function toggleAutoscroll() {
    state.autoscroll = !state.autoscroll;
    renderAutoscrollButton();
    if (state.autoscroll) scrollFrameToBottom();
  }

  /* ------------------------------ 报文表 ------------------------------ */

  function buildFrameTable() {
    const wrap = el("div", {
      class: "el-table-wrap el-diag-frame-wrap is-fill",
      role: "region",
      tabindex: "0",
      ariaLabel: "实时报文流水",
      testId: "frame-table",
    });
    wrap.style.setProperty("--el-table-row-h", "30px");

    const table = el("table", {
      class: "el-table el-table--dense el-table--sticky el-diag-frame-table",
      "aria-label": "实时报文流水",
    });
    table.style.minWidth = "840px";
    table.style.tableLayout = "fixed";

    const thead = el("thead");
    const headRow = el("tr");
    for (const column of FRAME_COLUMNS) {
      headRow.append(
        el(
          "th",
          {
            scope: "col",
            class: `el-table-th ${column.cls}`,
            "data-align": column.align === "right" ? "end" : undefined,
            style: column.width ? { width: column.width } : undefined,
            title: column.key === "time" ? "精确到毫秒" : undefined,
          },
          column.label,
        ),
      );
    }
    thead.append(headRow);

    const tbody = el("tbody");
    table.append(thead, tbody);
    wrap.append(table);

    els.frameWrap = wrap;
    els.frameBody = tbody;
    els.emptyRow = null;
    rowMap.clear();
    return wrap;
  }

  function buildFrameRow(frame) {
    const key = frameKey(frame);
    const selected = state.selectedSeq !== null && String(state.selectedSeq) === key;
    const tone = resultTone(frame.result);
    const row = el("tr", {
      class: `el-table-row el-diag-frame-row el-diag-frame-row--${frame.result || "unknown"}`,
      tabindex: "0",
      ariaSelected: selected ? "true" : "false",
      dataset: { rowKey: key, result: frame.result || "" },
      "data-tone": selected ? undefined : tone || undefined,
      testId: frame.seq === undefined || frame.seq === null ? undefined : `frame-row-${frame.seq}`,
    });
    if (selected) row.classList.add("is-selected");

    const seqCell = el(
      "td",
      { class: "el-table-td el-mono el-num el-diag-col-seq", style: { textAlign: "right" } },
      `#${frame.seq === undefined || frame.seq === null ? "—" : frame.seq}`,
    );

    const timeCell = el(
      "td",
      { class: "el-table-td el-mono el-diag-col-time" },
      fmtTime(frame.ts),
    );

    const directionCell = el(
      "td",
      { class: "el-table-td el-mono el-diag-direction", "data-direction": frame.direction || "" },
      directionLabel(frame.direction),
    );

    const channelCell = el("td", {
      class: "el-table-td el-diag-col-channel",
      title: `${frame.channel_name || frame.channel_id || "—"} · ${modeLabel(frame.mode)}`,
      style: {
        maxWidth: "130px",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      },
    });
    channelCell.append(
      el("span", null, frame.channel_name || frame.channel_id || "—"),
      el("span", { class: "el-muted el-diag-mode-tag" }, ` · ${modeShortLabel(frame.mode)}`),
    );

    const deviceCell = el("td", {
      class: "el-table-td el-diag-col-device",
      title: `${frame.device_name || frame.device_id || "—"} · Slave #${frame.slave_id}`,
      style: {
        maxWidth: "120px",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      },
    });
    deviceCell.append(
      el("span", null, frame.device_name || frame.device_id || "—"),
      el("span", { class: "el-muted el-diag-slave-tag" }, ` #${frame.slave_id}`),
    );

    const sourceCell = el(
      "td",
      {
        class: "el-table-td el-mono el-diag-source",
        title: `${sourceLabelOf(frame.source)}（${frame.source || "—"}）`,
      },
      frame.source || "—",
    );

    const fcCell = el(
      "td",
      { class: "el-table-td el-mono el-diag-col-fc", title: fcName(frame.fc) },
      fcHex(frame.fc),
    );

    const hexCell = el("td", {
      class: "el-table-td el-mono el-diag-hex-cell",
      title: frame.hex || "—",
      style: {
        maxWidth: "330px",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      },
    });
    hexCell.textContent = truncateHex(frame.hex || "—");

    const durationCell = el(
      "td",
      {
        class: "el-table-td el-mono el-num el-diag-col-duration",
        style: { textAlign: "right" },
      },
      fmtLatency(frame.duration_ms),
    );

    const resultCell = el("td", {
      class: "el-table-td el-diag-col-result",
      title: frame.error_msg || resultLabel(frame.result),
    });
    if (frame.result === "ok") {
      resultCell.append(
        el(
          "span",
          { class: "el-diag-ok-mark", role: "img", "aria-label": "成功", title: "成功" },
          dot("neutral"),
        ),
      );
    } else {
      resultCell.append(resultBadge(frame.result));
    }

    row.append(
      seqCell,
      timeCell,
      directionCell,
      channelCell,
      deviceCell,
      sourceCell,
      fcCell,
      hexCell,
      durationCell,
      resultCell,
    );

    row.addEventListener("click", () => {
      selectFrame(frame, { switchTab: true });
    });
    row.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      selectFrame(frame, { switchTab: true });
    });
    return row;
  }

  function appendFrameRow(frame) {
    if (!els.frameBody) return;
    if (els.emptyRow) {
      els.emptyRow.remove();
      els.emptyRow = null;
    }
    const row = buildFrameRow(frame);
    els.frameBody.append(row);
    rowMap.set(frameKey(frame), row);
  }

  function trimToCapacity() {
    while (state.frames.length > state.capacity) {
      const removed = state.frames.shift();
      const key = frameKey(removed);
      state.seqSet.delete(key);
      const row = rowMap.get(key);
      if (row) {
        row.remove();
        rowMap.delete(key);
      }
    }
  }

  function scrollFrameToBottom() {
    if (!els.frameWrap) return;
    els.frameWrap.scrollTop = els.frameWrap.scrollHeight;
  }

  function isFrameNearBottom() {
    if (!els.frameWrap) return true;
    const wrap = els.frameWrap;
    return wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 48;
  }

  function scrollRowIntoView(key) {
    const row = rowMap.get(String(key));
    if (!row) return;
    try {
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
    } catch {
      /* 老浏览器忽略滚动参数异常 */
    }
  }

  function emptyModeForTable() {
    if (state.scenario === "empty" || !state.channels.length) return "empty";
    if (filtersActive(state.filter)) return "nomatch";
    return "cleared";
  }

  function renderEmptyInTable(reason) {
    if (!els.frameBody) return;
    els.frameBody.replaceChildren();
    els.emptyRow = null;
    rowMap.clear();
    const mode = reason === "error" ? "error" : emptyModeForTable();
    let options;
    if (mode === "error") {
      options = {
        icon: "alert-circle",
        title: "报文加载失败",
        description: "请检查过滤条件或点击顶部刷新按钮重试。",
      };
    } else if (mode === "empty") {
      options = {
        icon: "inbox",
        title: "暂无报文",
        description: "尚未配置通信通道或设备；配置完成后实时报文将在此显示。",
        testId: "diag-empty",
        actions: [
          {
            label: "前往设备管理",
            variant: "secondary",
            size: "sm",
            icon: "devices",
            onClick: () => ctx.navigate("#/devices"),
          },
        ],
      };
    } else if (mode === "nomatch") {
      options = {
        icon: "filter",
        title: "无匹配报文",
        description: "当前过滤条件下没有报文，重置筛选可查看全部实时流水。",
        testId: "diag-no-match",
        actions: [
          {
            label: "重置筛选",
            variant: "secondary",
            size: "sm",
            icon: "undo",
            onClick: () => resetFilters(),
          },
        ],
      };
    } else {
      options = {
        icon: "inbox",
        title: "暂无报文",
        description: "报文缓冲已清空，等待新的通信事务写入。",
        testId: "diag-empty",
      };
    }

    const row = el("tr", { class: "el-table-empty-row el-diag-empty-row" });
    const cell = el("td", {
      class: "el-table-empty",
      colspan: String(FRAME_COLUMNS.length),
    });
    cell.append(emptyState(options));
    row.append(cell);
    els.frameBody.append(row);
    els.emptyRow = row;
  }

  function replaceFrames(frames, options = {}) {
    if (!els.frameBody || !els.frameWrap) return;
    const previousScroll = els.frameWrap.scrollTop;
    const trimmed = (Array.isArray(frames) ? frames : []).slice(-state.capacity);
    state.frames = trimmed;
    state.seqSet = new Set(trimmed.map((frame) => frameKey(frame)));
    state.pending = [];
    rowMap.clear();
    els.frameBody.replaceChildren();
    els.emptyRow = null;
    if (trimmed.length === 0) {
      renderEmptyInTable();
    } else {
      for (const frame of trimmed) appendFrameRow(frame);
    }
    updateRowSelection();
    updateSummary();
    updateExportState();
    applyInteractiveState();
    if (options.scrollBottom !== false && state.autoscroll) {
      scrollFrameToBottom();
    } else {
      els.frameWrap.scrollTop = previousScroll;
    }
  }

  function updateRowSelection() {
    rowMap.forEach((row, key) => {
      const selected = state.selectedSeq !== null && String(state.selectedSeq) === key;
      row.setAttribute("aria-selected", selected ? "true" : "false");
      row.classList.toggle("is-selected", selected);
      if (selected) {
        if (row.getAttribute("data-tone")) {
          row.dataset.savedTone = row.getAttribute("data-tone");
          row.removeAttribute("data-tone");
        }
      } else if (row.dataset.savedTone) {
        row.setAttribute("data-tone", row.dataset.savedTone);
        delete row.dataset.savedTone;
      }
    });
  }

  function selectFrame(frame, options = {}) {
    if (!frame) return;
    state.selectedFrame = frame;
    state.selectedSeq = frameKey(frame);
    updateRowSelection();
    renderDecoderPanel();
    if (options.switchTab !== false && els.tabs && typeof els.tabs.select === "function") {
      els.tabs.select("decoder");
    }
    if (options.scroll) scrollRowIntoView(state.selectedSeq);
  }

  /* ------------------------------ 实时增量 ------------------------------ */

  function scheduleFlush() {
    if (state.flushRaf || state.destroyed || !state.ready || state.paused) return;
    state.flushRaf = requestAnimationFrame(flushPendingFrames);
  }

  function onFrame(frame) {
    if (state.destroyed || !frame || !state.ready) return;
    if (state.paused) return;
    state.rawCount = Math.min(state.capacity, state.rawCount + 1);
    state.pending.push(frame);
    if (state.pending.length > 400) state.pending.splice(0, state.pending.length - 400);
    scheduleFlush();
  }

  function flushPendingFrames() {
    state.flushRaf = 0;
    if (state.destroyed || !state.ready || state.paused || !els.frameBody) return;
    try {
      if (state.pending.length === 0) {
        updateCapacityText();
        return;
      }
      const batch = state.pending;
      state.pending = [];
      const stick = state.autoscroll && isFrameNearBottom();
      let changed = false;
      for (const frame of batch) {
        if (!frameMatchesFilter(frame, state.filter)) continue;
        const key = frameKey(frame);
        if (state.seqSet.has(key)) continue;
        state.frames.push(frame);
        state.seqSet.add(key);
        appendFrameRow(frame);
        changed = true;
      }
      if (changed) {
        trimToCapacity();
        updateSummary();
        updateExportState();
        applyInteractiveState();
        if (stick) scrollFrameToBottom();
      }
      updateCapacityText();
    } catch (error) {
      console.warn("[diagnostics] 报文追加渲染失败：", error);
    }
  }

  function updateCapacityText() {
    if (!els.capacity) return;
    els.capacity.textContent = `环形缓冲 ${fmtInt(state.capacity)} 帧 · 当前 ${fmtInt(
      Math.min(state.capacity, Math.max(state.rawCount, state.frames.length)),
    )}`;
  }

  function updateSummary() {
    if (!els.summary) return;
    const frames = state.frames;
    if (frames.length === 0) {
      els.summary.textContent = filtersActive(state.filter) ? "显示 0 帧 · 无匹配" : "显示 0 帧";
      updateCapacityText();
      return;
    }
    let tx = 0;
    let rx = 0;
    let errors = 0;
    let durationSum = 0;
    let durationCount = 0;
    for (const frame of frames) {
      if (frame.direction === "tx") tx += 1;
      else rx += 1;
      if (frame.result !== "ok") errors += 1;
      const duration = Number(frame.duration_ms);
      if (Number.isFinite(duration) && duration > 0) {
        durationSum += duration;
        durationCount += 1;
      }
    }
    const average = durationCount > 0 ? durationSum / durationCount : 0;
    els.summary.textContent = `显示 ${fmtInt(frames.length)} 帧 · TX ${fmtInt(tx)} / RX ${fmtInt(
      rx,
    )} · 异常 ${fmtInt(errors)} · 平均 ${fmtLatency(average)}`;
    updateCapacityText();
  }

  /* ------------------------------ 拉取报文 ------------------------------ */

  async function reloadFrames(options = {}) {
    if (state.destroyed || !state.ready) return;
    const token = ++state.loadToken;
    if (els.frameWrap) els.frameWrap.setAttribute("aria-busy", "true");
    try {
      const [frames, allFrames] = await Promise.all([
        dc.diagnostics.listFrames(apiFilterOf(state.filter)),
        options.countAll
          ? dc.diagnostics.listFrames({}).catch((error) => {
              console.warn("[diagnostics] 全量报文计数失败：", error);
              return null;
            })
          : Promise.resolve(null),
      ]);
      if (state.destroyed || token !== state.loadToken) return;
      if (allFrames) state.rawCount = Math.min(state.capacity, allFrames.length);
      replaceFrames(Array.isArray(frames) ? frames : [], {
        scrollBottom: options.scrollBottom !== false,
      });
      if (options.toast) {
        ctx.toast(`已刷新 ${fmtInt(state.frames.length)} 帧报文`, {
          tone: "success",
          title: "通信诊断",
        });
      }
    } catch (error) {
      if (state.destroyed || token !== state.loadToken) return;
      console.warn("[diagnostics] 报文刷新失败：", error);
      ctx.toast(`报文刷新失败：${errorMessageOf(error)}`, {
        tone: "danger",
        title: "通信诊断",
      });
      if (state.frames.length === 0) renderEmptyInTable("error");
    } finally {
      if (!state.destroyed && token === state.loadToken && els.frameWrap) {
        els.frameWrap.removeAttribute("aria-busy");
      }
    }
  }

  async function clearFrames() {
    if (state.scenario === "core_offline") {
      ctx.toast("核心服务离线，无法清空报文缓冲。", { tone: "warning" });
      return;
    }
    if (els.clearBtn) setBusy(els.clearBtn, true);
    try {
      const result = await dc.diagnostics.clearFrames();
      if (state.destroyed) return;
      state.selectedFrame = null;
      state.selectedSeq = null;
      state.pending = [];
      state.rawCount = 0;
      state.loadToken += 1;
      replaceFrames([], { scrollBottom: true });
      renderDecoderPanel();
      ctx.toast(`已清空 ${fmtInt(Number(result && result.cleared) || 0)} 帧报文`, {
        tone: "success",
        title: "通信诊断",
      });
    } catch (error) {
      if (state.destroyed) return;
      console.warn("[diagnostics] 清空报文失败：", error);
      ctx.toast(`清空失败：${errorMessageOf(error)}`, { tone: "danger", title: "通信诊断" });
    } finally {
      if (!state.destroyed) {
        if (els.clearBtn) setBusy(els.clearBtn, false);
        applyInteractiveState();
      }
    }
  }

  /* ------------------------------ 侧栏构建 ------------------------------ */

  function buildLayout() {
    content.replaceChildren();
    els.notices = buildNotices();

    const layout = el("div", { class: "el-diag-layout" });
    const main = el("div", { class: "el-diag-main" });
    const captureStrip = buildCaptureStrip();
    const frameTable = buildFrameTable();
    main.append(captureStrip, frameTable);

    const side = el("aside", { class: "el-diag-side", "aria-label": "诊断辅助面板" });
    buildSide(side);

    layout.append(main, side);
    content.append(els.notices, layout);
  }

  function buildSide(side) {
    const tabsWrap = el("div", {
      class: "el-diag-side-tabs",
      style: { flex: "none", padding: "6px 8px 0" },
    });
    els.tabs = tabs(
      [
        { id: "decoder", label: "译码器", icon: "scan", testId: "diag-tab-decoder" },
        { id: "stats", label: "通道统计", icon: "activity", testId: "diag-tab-stats" },
        { id: "manual", label: "手动发送", icon: "terminal", testId: "diag-tab-manual" },
      ],
      state.activeTab,
      (id) => activateTab(id),
      { testId: "diag-tabs", ariaLabel: "诊断辅助面板" },
    );

    els.decoderPanel = el("div", {
      class: "el-tabpanel el-diag-panel",
      testId: "frame-decoder",
      style: { padding: "10px 12px", gap: "8px" },
    });
    els.statsPanel = el("div", {
      class: "el-tabpanel el-diag-panel",
      testId: "diag-stats",
      style: { padding: "10px 12px", gap: "4px" },
    });
    els.manualPanel = el("div", {
      class: "el-tabpanel el-diag-panel",
      testId: "manual-tx-form",
      style: { padding: "10px 12px", gap: "10px" },
    });

    buildManualForm(els.manualPanel);

    for (const [tabId, panel] of [
      ["decoder", els.decoderPanel],
      ["stats", els.statsPanel],
      ["manual", els.manualPanel],
    ]) {
      if (!panel) continue;
      panel.setAttribute("role", "tabpanel");
      const panelId = els.tabs.panelId(tabId);
      const tabButtonId = els.tabs.tabId(tabId);
      if (panelId) panel.id = panelId;
      if (tabButtonId) panel.setAttribute("aria-labelledby", tabButtonId);
    }

    const body = el("div", { class: "el-diag-side-body" });
    body.append(els.decoderPanel, els.statsPanel, els.manualPanel);
    tabsWrap.append(els.tabs);
    side.append(tabsWrap, body);

    activateTab(state.activeTab, { silent: true });
  }

  function activateTab(id, options = {}) {
    if (!els.decoderPanel) return;
    const allowed = id === "stats" || id === "manual" ? id : "decoder";
    state.activeTab = allowed;
    if (els.decoderPanel) els.decoderPanel.hidden = allowed !== "decoder";
    if (els.statsPanel) els.statsPanel.hidden = allowed !== "stats";
    if (els.manualPanel) els.manualPanel.hidden = allowed !== "manual";
    if (allowed === "decoder") renderDecoderPanel();
    if (allowed === "stats") {
      if (Date.now() - state.statsLoadedAt > 1500) fire(loadStats());
      else renderStatsPanel();
    }
    if (allowed === "manual") {
      updateManualDerived();
      validateManual();
    }
    if (!options.silent && els.tabs && els.tabs.getActive && els.tabs.getActive() !== allowed) {
      els.tabs.select(allowed);
    }
  }

  /* ------------------------------ 译码器 ------------------------------ */

  function decoderGroup(title, pairs) {
    return el(
      "div",
      { class: "el-diag-decoder-section", style: { marginTop: "8px" } },
      el("div", { class: "el-diag-group-title", style: { fontWeight: "600", marginBottom: "2px" } }, title),
      kvList(pairs, { className: "el-diag-kv" }),
    );
  }

  function hexPartColor(part, crcOk) {
    if (part === "mbap" || part === "unit") return "var(--godesk-info)";
    if (part === "fc") return "var(--godesk-accent)";
    if (part === "crc") return crcOk ? "var(--godesk-success)" : "var(--godesk-danger)";
    return "var(--godesk-fg)";
  }

  function hexHighlight(hex, mode, decoded) {
    const bytes = parseHex(hex);
    const wrap = el("div", {
      class: "el-diag-hex el-mono",
      "aria-label": "原始报文 Hex",
      style: { lineHeight: "1.7", wordBreak: "break-all" },
    });
    if (!bytes || bytes.length === 0) {
      wrap.append(el("span", { class: "el-muted" }, String(hex || "—")));
      return wrap;
    }
    const isTcp = String(mode) === "tcp";
    const crcOk = Boolean(decoded && decoded.crc && decoded.crc.ok);
    const length = bytes.length;
    for (let index = 0; index < length; index += 1) {
      let part;
      let title;
      if (isTcp) {
        if (index < 6) {
          part = "mbap";
          title = HEX_PART_LABELS.mbap;
        } else if (index === 6) {
          part = "unit";
          title = HEX_PART_LABELS.unit;
        } else if (index === 7) {
          part = "fc";
          title = HEX_PART_LABELS.fc;
        } else {
          part = "data";
          title = HEX_PART_LABELS.data;
        }
      } else if (index === 0) {
        part = "unit";
        title = HEX_PART_LABELS.unit;
      } else if (index === 1) {
        part = "fc";
        title = HEX_PART_LABELS.fc;
      } else if (index >= length - 2) {
        part = "crc";
        title = HEX_PART_LABELS.crc;
      } else {
        part = "data";
        title = HEX_PART_LABELS.data;
      }
      wrap.append(
        el(
          "span",
          {
            class: `el-diag-hex-byte el-diag-hex-${part}`,
            title,
            style: { color: hexPartColor(part, crcOk) },
          },
          bytes[index].toString(16).toUpperCase().padStart(2, "0"),
        ),
      );
      if (index < length - 1) wrap.append(document.createTextNode(" "));
    }
    return wrap;
  }

  function hexLegend(mode, decoded) {
    const legend = el("div", {
      class: "el-diag-hex-legend",
      style: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "2px 10px",
        marginTop: "4px",
        fontSize: "0.6875rem",
      },
    });
    const isTcp = String(mode) === "tcp";
    const crcOk = Boolean(decoded && decoded.crc && decoded.crc.ok);
    const entries = isTcp
      ? [
          { tone: "info", label: "MBAP 头 / UnitID" },
          { tone: "accent", label: "功能码" },
          { tone: "neutral", label: "PDU 数据" },
        ]
      : [
          { tone: "info", label: "SlaveID" },
          { tone: "accent", label: "功能码" },
          { tone: "neutral", label: "PDU 数据" },
          { tone: crcOk ? "success" : "danger", label: "CRC16" },
        ];
    for (const entry of entries) {
      legend.append(
        el(
          "span",
          {
            class: "el-diag-hex-key",
            style: { display: "inline-flex", alignItems: "center", gap: "4px" },
          },
          dot(entry.tone),
          el("span", null, entry.label),
        ),
      );
    }
    return legend;
  }

  function renderDecoderPanel() {
    if (!els.decoderPanel) return;
    const panel = els.decoderPanel;
    panel.replaceChildren();
    const frame = state.selectedFrame;
    if (!frame) {
      panel.append(
        emptyState({
          icon: "scan",
          title: "未选择报文",
          description: "点击左侧任意报文行，按通道模式查看 MBAP / RTU 深度译码与 CRC 校验。",
          testId: "frame-decoder-empty",
        }),
      );
      return;
    }

    const decoded = parseModbusFrame(frame.hex, frame.mode);
    const head = el("div", {
      class: "el-diag-decoder-head",
      style: { display: "flex", flexDirection: "column", gap: "2px" },
    });
    head.append(
      el(
        "div",
        { class: "el-hstack el-wrap el-diag-decoder-badges" },
        el("strong", { class: "el-mono el-num" }, `#${frame.seq === undefined ? "—" : frame.seq}`),
        directionBadge(frame.direction),
        resultBadge(frame.result),
      ),
      el(
        "div",
        { class: "el-muted el-diag-decoder-meta" },
        `${fullTimestamp(frame.ts)} · ${frame.channel_name || frame.channel_id || "—"} · ${modeLabel(
          frame.mode,
        )}`,
      ),
    );
    panel.append(head);

    if (decoded.error) {
      const crcFailed = Boolean(decoded.crc && decoded.crc.present && !decoded.crc.ok);
      panel.append(
        el(
          "div",
          {
            class: "el-diag-decoder-note",
            "data-tone": crcFailed ? "danger" : "warning",
            role: "note",
            style: {
              display: "flex",
              gap: "6px",
              alignItems: "flex-start",
              marginTop: "6px",
              fontSize: "0.75rem",
            },
          },
          icon("alert-triangle", 14),
          el("span", null, decoded.error),
        ),
      );
    }
    if (frame.result === "timeout") {
      panel.append(
        el(
          "div",
          {
            class: "el-diag-decoder-note",
            "data-tone": "warning",
            role: "note",
            style: {
              display: "flex",
              gap: "6px",
              alignItems: "flex-start",
              marginTop: "6px",
              fontSize: "0.75rem",
            },
          },
          icon("clock", 14),
          el("span", null, frame.error_msg || "未收到从站响应（事务超时）。"),
        ),
      );
    }

    const hexSection = el("div", { class: "el-diag-decoder-section" });
    const byteCount = (parseHex(frame.hex) || []).length;
    hexSection.append(
      el("div", { class: "el-diag-group-title" }, `原始帧 Hex · ${fmtInt(byteCount)} 字节`),
      hexHighlight(frame.hex, frame.mode, decoded),
      hexLegend(frame.mode, decoded),
    );
    panel.append(hexSection);

    if (decoded.mbap) {
      panel.append(
        decoderGroup("MBAP 头", [
          { label: "TxID", value: decoded.mbap.transactionId, mono: true },
          { label: "ProtoID", value: decoded.mbap.protocolId, mono: true },
          { label: "Length", value: decoded.mbap.length, mono: true },
          { label: "UnitID", value: decoded.mbap.unitId, mono: true },
        ]),
      );
    } else {
      const crcPairs = [
        { label: "SlaveID", value: decoded.slaveId === undefined ? frame.slave_id : decoded.slaveId, mono: true },
        { label: "功能码", value: decoded.fcLabel || fcName(frame.fc) },
      ];
      if (decoded.crc && decoded.crc.present) {
        crcPairs.push(
          { label: "CRC 接收", value: crcHex(decoded.crc.received), mono: true },
          { label: "CRC 计算", value: crcHex(decoded.crc.computed), mono: true },
          {
            label: "CRC 校验",
            value: badge(decoded.crc.ok ? "有效" : "失败", decoded.crc.ok ? "success" : "danger", {
              icon: decoded.crc.ok ? "check-circle" : "shield-alert",
            }),
          },
        );
      } else {
        crcPairs.push({ label: "CRC 校验", value: "—" });
      }
      panel.append(decoderGroup("RTU 帧", crcPairs));
    }

    const pduPairs = [
      { label: "功能码", value: decoded.fcLabel || fcName(frame.fc) },
      { label: "帧类型", value: KIND_LABELS[decoded.kind] || "未知" },
    ];
    if (decoded.startAddress !== undefined) {
      pduPairs.push({
        label: "起始地址",
        value: `${fmtInt(decoded.startAddress)} (0x${Number(decoded.startAddress)
          .toString(16)
          .toUpperCase()
          .padStart(4, "0")})`,
        mono: true,
      });
    }
    if (decoded.quantity !== undefined) {
      pduPairs.push({ label: "数量", value: fmtInt(decoded.quantity), mono: true });
    }
    if (decoded.byteCount !== undefined) {
      pduPairs.push({ label: "字节数", value: fmtInt(decoded.byteCount), mono: true });
    }
    pduPairs.push({
      label: "PDU",
      value: el("span", { class: "el-mono el-diag-pdu" }, decoded.pduHex || "—"),
    });
    panel.append(decoderGroup("PDU 解析", pduPairs));

    if (decoded.exception) {
      panel.append(
        decoderGroup("异常响应", [
          {
            label: "异常码",
            value: badge(exceptionName(decoded.exception.code), "danger", {
              icon: "alert-triangle",
              title: decoded.exception.label || "",
            }),
          },
        ]),
      );
    }

    panel.append(
      decoderGroup("报文上下文", [
        {
          label: "来源",
          value: `${sourceLabelOf(frame.source)}（${frame.source || "—"}）`,
        },
        { label: "设备", value: `${frame.device_name || frame.device_id || "—"} · Slave #${frame.slave_id}` },
        { label: "耗时", value: fmtLatency(frame.duration_ms), mono: true },
        { label: "结果", value: resultBadge(frame.result) },
        {
          label: "错误信息",
          value: frame.error_msg || "—",
          tone: frame.error_msg ? "danger" : undefined,
        },
      ]),
    );
  }

  /* ------------------------------ 通道统计 ------------------------------ */

  async function loadStats() {
    if (state.destroyed || !state.ready || state.statsLoading) return;
    state.statsLoading = true;
    try {
      const stats = await dc.diagnostics.getChannelStats();
      if (state.destroyed) return;
      state.channelStats = Array.isArray(stats) ? stats : [];
      state.statsLoadedAt = Date.now();
      renderStatsPanel();
    } catch (error) {
      console.warn("[diagnostics] 通道统计刷新失败：", error);
      if (!state.statsWarned) {
        state.statsWarned = true;
        ctx.toast(`通道统计刷新失败：${errorMessageOf(error)}`, {
          tone: "warning",
          title: "通信诊断",
        });
      }
    } finally {
      state.statsLoading = false;
    }
  }

  function buildStatCard(item) {
    const stats = item.stats && typeof item.stats === "object" ? item.stats : item;
    const total = Number(stats.total) || 0;
    const ok = Number(stats.ok) || 0;
    const successRate = Number.isFinite(Number(item.success_rate))
      ? Number(item.success_rate)
      : total
        ? (ok / total) * 100
        : 0;
    const tone = total === 0 ? "neutral" : successRate >= 99 ? "success" : successRate >= 95 ? "warning" : "danger";
    const name = item.channel_name || item.name || item.id || "未知通道";

    const card = el("div", {
      class: "el-diag-stat-card",
      style: {
        padding: "8px 0",
        borderBlockEnd: "1px solid var(--godesk-divider)",
      },
    });
    card.append(
      el(
        "div",
        {
          class: "el-diag-stat-head",
          style: {
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "4px 8px",
          },
        },
        el("span", { class: "el-panel-title", title: item.id || "" }, name),
        el(
          "span",
          { class: "el-muted el-diag-stat-rate-label", style: { fontSize: "0.6875rem" } },
          "成功率",
        ),
        badge(fmtPercent(successRate), tone, { mono: true, title: "成功率" }),
      ),
      el(
        "div",
        { class: "el-muted el-diag-stat-sub" },
        `${modeLabel(item.mode)} · ${
          CHANNEL_STATUS_LABELS[item.status] || item.status || "—"
        } · 设备 ${fmtInt(Number(item.online_count) || 0)}/${fmtInt(
          Number(item.device_count) || 0,
        )} 在线`,
      ),
    );

    const grid = el("div", {
      class: "el-diag-stat-grid",
      style: {
        display: "grid",
        gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
        gap: "2px 8px",
      },
    });
    const entries = [
      ["总数", fmtInt(total)],
      ["成功", fmtInt(ok)],
      ["超时", fmtInt(Number(stats.timeout) || 0)],
      ["CRC 错", fmtInt(Number(stats.crc_err) || 0)],
      ["异常", fmtInt(Number(stats.exception) || 0)],
      ["IO 错", fmtInt(Number(stats.io_err) || 0)],
      ["最小", fmtLatency(Number(stats.min_ms) || 0)],
      ["平均", fmtLatency(Number(stats.avg_ms) || 0)],
      ["P95", fmtLatency(Number(stats.p95_ms) || 0)],
    ];
    for (const [label, value] of entries) {
      grid.append(
        el(
          "div",
          { class: "el-diag-stat-metric" },
          el("div", { class: "el-diag-stat-label el-muted" }, label),
          el("div", { class: "el-diag-stat-value el-mono el-num" }, value),
        ),
      );
    }
    card.append(grid);
    card.append(
      progressBar({
        value: Math.max(0, Math.min(100, successRate)),
        max: 100,
        tone,
        ariaLabel: `${name} 成功率`,
        className: "el-diag-stat-bar",
      }),
    );
    return card;
  }

  function renderStatsPanel() {
    if (!els.statsPanel) return;
    const panel = els.statsPanel;
    panel.replaceChildren();
    const head = el(
      "div",
      { class: "el-diag-panel-head" },
      el("h3", { class: "el-panel-title" }, "通道统计"),
      el(
        "span",
        { class: "el-muted el-diag-panel-sub" },
        state.scenario === "core_offline" ? "最后已知" : "实时刷新",
      ),
    );
    panel.append(head);

    if (state.scenario === "core_offline") {
      panel.append(
        el(
          "div",
          { class: "el-diag-inline-note", "data-tone": "danger", style: INLINE_NOTE_STYLE },
          icon("alert-triangle", 14),
          el("span", null, "核心离线：以下为最后已知统计，不再实时更新。"),
        ),
      );
    }
    if (state.scenario === "storage_degraded") {
      panel.append(
        el(
          "div",
          { class: "el-diag-inline-note", "data-tone": "warning", style: INLINE_NOTE_STYLE },
          icon("disk", 14),
          el("span", null, "存储降级：写报文审计无法落盘，手动写操作将被拒绝。"),
        ),
      );
    }

    const stats = Array.isArray(state.channelStats) ? state.channelStats : [];
    if (stats.length === 0) {
      panel.append(
        emptyState({
          icon: "activity",
          title: "暂无通道统计",
          description: state.channels.length ? "统计加载中，请稍候…" : "尚未配置通信通道。",
          testId: "diag-stats-empty",
        }),
      );
      return;
    }
    for (const item of stats) panel.append(buildStatCard(item));
  }

  /* ------------------------------ 手动发送 ------------------------------ */

  function manualChannelOf(id) {
    return state.channels.find((channel) => channel.id === id) || null;
  }

  function setFieldError(node, message) {
    if (!node) return;
    node.textContent = message || "";
    node.hidden = !message;
  }

  function markInvalid(node, invalid) {
    if (!node) return;
    if (invalid) {
      node.setAttribute("aria-invalid", "true");
      node.classList.add("is-invalid");
    } else {
      node.removeAttribute("aria-invalid");
      node.classList.remove("is-invalid");
    }
  }

  function setManualFormError(message) {
    if (!els.manualFormError) return;
    els.manualFormError.textContent = message || "";
    els.manualFormError.hidden = !message;
  }

  function setManualChannelOptions() {
    if (!els.manualChannelSelect) return;
    const options = state.channels.map((channel) => ({
      value: channel.id,
      label: `${channel.name}（${modeShortLabel(channel.mode)}）`,
    }));
    if (options.length === 0) {
      setSelectOptions(els.manualChannelSelect, [{ value: "", label: "无可用通道", disabled: true }], "");
      state.manual.channelId = "";
      return;
    }
    let preferred = state.manual.channelId;
    if (!preferred || !options.some((option) => option.value === preferred)) {
      preferred =
        state.filter.channel_id !== "all" && options.some((option) => option.value === state.filter.channel_id)
          ? state.filter.channel_id
          : options[0].value;
    }
    state.manual.channelId = preferred;
    setSelectOptions(els.manualChannelSelect, options, preferred);
  }

  function syncManualMode() {
    if (!els.manualMode) return;
    const channel = manualChannelOf(state.manual.channelId);
    els.manualMode.replaceChildren(
      el("span", { class: "el-muted" }, "传输模式"),
      channel
        ? badge(modeLabel(channel.mode), "info", { mono: true, title: channel.id })
        : badge("—", "neutral"),
      el("span", { class: "el-muted el-diag-manual-mode-name" }, channel ? channel.name : "未选择通道"),
    );
  }

  function updateAddressPreview(result) {
    if (!els.manualAddressPreview) return;
    const info = result || parseManualState();
    const registerType = registerTypeForFc(state.manual.fc);
    if (info.address === null || info.address === undefined) {
      els.manualAddressPreview.textContent = "地址无效";
      return;
    }
    const plc = formatAddress(info.address, "plc", registerType);
    els.manualAddressPreview.textContent = `0-based ${info.address} · PLC ${plc === null ? "—" : plc}`;
  }

  function updateManualDerived() {
    const fc = Number(state.manual.fc);
    const isWrite = WRITE_FCS.has(fc);
    if (els.manualQuantityField) els.manualQuantityField.hidden = fc === 5 || fc === 6;
    if (els.manualDataField) els.manualDataField.hidden = !isWrite;
    if (els.writeWarning) els.writeWarning.hidden = !isWrite;
    if (els.manualDataHint) {
      if (fc === 15 || fc === 16) {
        const needed = byteLengthForFc(fc, state.manual.quantity);
        els.manualDataHint.textContent = `需要 ${needed} 字节（${needed * 2} 个十六进制字符），按数量自动校验。`;
      } else if (fc === 5) {
        els.manualDataHint.textContent = "2 字节：FF 00 表示 ON，00 00 表示 OFF。";
      } else if (fc === 6) {
        els.manualDataHint.textContent = "2 字节寄存器值，如 00 64 = 100。";
      } else {
        els.manualDataHint.textContent = "写功能码需填写数据 Hex。";
      }
    }
    syncManualMode();
  }

  function buildManualForm(panel) {
    panel.replaceChildren();
    panel.append(
      el(
        "div",
        { class: "el-diag-panel-head" },
        el("h3", { class: "el-panel-title" }, "手动报文发送"),
        el(
          "span",
          { class: "el-muted el-diag-panel-sub" },
          "按通道模式自动推导组帧；写操作需二次确认。",
        ),
      ),
    );

    if (state.scenario === "core_offline") {
      panel.append(
        banner({
          tone: "danger",
          icon: "alert-triangle",
          title: "核心离线",
          message: "手动发送已禁用；通道与设备参数仅作最后已知状态展示。",
          testId: "manual-offline-note",
        }),
      );
    }
    if (state.scenario === "storage_degraded") {
      panel.append(
        banner({
          tone: "warning",
          icon: "disk",
          title: "存储降级",
          message: "写报文审计无法落盘，服务端将拒绝写功能码发送（STORAGE_UNAVAILABLE）。",
          testId: "manual-storage-note",
        }),
      );
    }
    if (state.channels.length === 0) {
      panel.append(
        emptyState({
          icon: "inbox",
          title: "暂无可用通道",
          description: "创建并启用通信通道后，才能手动发送报文。",
          testId: "manual-empty",
        }),
      );
    }

    els.manualChannelSelect = select({
      options: [],
      value: "",
      ariaLabel: "手动发送通道",
      testId: "manual-channel",
      onChange: onManualChannelChange,
    });
    setManualChannelOptions();

    els.manualMode = el("div", {
      class: "el-diag-manual-mode",
      testId: "manual-mode",
      style: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "6px",
        minHeight: "24px",
      },
    });
    const channelField = field("通道", els.manualChannelSelect, {
      required: true,
      hint: "传输模式由通道自动推导（RTU / TCP / RTU over TCP / RTU over UDP）。",
      className: "el-diag-manual-channel",
    });

    els.manualSlave = input({
      type: "number",
      value: state.manual.slave,
      min: 1,
      max: 247,
      step: 1,
      inputMode: "numeric",
      mono: true,
      testId: "manual-slave",
      ariaLabel: "从站地址 1 到 247",
      onInput: (value) => {
        state.manual.slave = String(value);
        setManualFormError("");
        validateManual();
      },
    });
    els.manualSlaveError = el("div", {
      class: "el-field-error el-diag-slave-error",
      testId: "manual-slave-error",
      role: "alert",
      hidden: true,
    });
    const slaveField = field("从站地址 (Slave)", els.manualSlave, {
      required: true,
      hint: "严格 1–247；0 为广播地址，本阶段禁止发送。",
      className: "el-diag-manual-slave",
    });
    slaveField.append(els.manualSlaveError);

    els.manualFc = select({
      options: FC_LIST.map((fc) => ({ value: String(fc), label: fcName(fc) })),
      value: state.manual.fc,
      ariaLabel: "功能码",
      testId: "manual-fc",
      onChange: onManualFcChange,
    });
    const fcField = field("功能码 (FC)", els.manualFc, {
      required: true,
      hint: "01/02/03/04 读取；05/06/0F/10 写入。",
    });

    els.manualAddressMode = segmented(
      [
        { value: "offset", label: "0-based", title: "寄存器偏移从 0 开始" },
        { value: "plc", label: "PLC 编号", title: "显示 40001 / 30001 / 00001 等编号" },
      ],
      state.manual.addrMode,
      onManualAddressModeChange,
      { testId: "manual-address-mode", ariaLabel: "地址制式" },
    );
    const addressModeField = field("地址制式", els.manualAddressMode, {
      hint: "切换时自动互转当前地址。",
    });

    els.manualAddress = input({
      value: state.manual.address,
      mono: true,
      testId: "manual-address",
      ariaLabel: "起始地址",
      placeholder: "0",
      onInput: (value) => {
        state.manual.address = String(value);
        setManualFormError("");
        validateManual();
      },
    });
    els.manualAddressError = el("div", {
      class: "el-field-error el-diag-address-error",
      testId: "manual-address-error",
      role: "alert",
      hidden: true,
    });
    els.manualAddressPreview = el("div", {
      class: "el-field-hint el-diag-address-preview",
      testId: "manual-address-preview",
    });
    const addressField = field("起始地址", els.manualAddress, {
      required: true,
      hint: "支持 0-based 偏移或 PLC 编号；范围 0–65535。",
    });
    addressField.append(els.manualAddressError, els.manualAddressPreview);

    els.manualQuantity = input({
      type: "number",
      value: state.manual.quantity,
      min: 1,
      step: 1,
      inputMode: "numeric",
      mono: true,
      testId: "manual-quantity",
      ariaLabel: "读取或写入数量",
      onInput: (value) => {
        state.manual.quantity = String(value);
        setManualFormError("");
        updateManualDerived();
        validateManual();
      },
    });
    els.manualQuantityError = el("div", {
      class: "el-field-error el-diag-quantity-error",
      testId: "manual-quantity-error",
      role: "alert",
      hidden: true,
    });
    els.manualQuantityField = field("数量", els.manualQuantity, {
      required: true,
      hint: "01/02：1–2000 位；03/04：1–125；0F/10：1–123。",
    });
    els.manualQuantityField.append(els.manualQuantityError);

    els.manualData = input({
      value: state.manual.data,
      mono: true,
      testId: "manual-data",
      ariaLabel: "写入数据 Hex",
      placeholder: "00 64",
      onInput: (value) => {
        state.manual.data = String(value);
        setManualFormError("");
        validateManual();
      },
    });
    els.manualDataHint = el("div", {
      class: "el-field-hint el-diag-data-hint",
      testId: "manual-data-hint",
    });
    els.manualDataError = el("div", {
      class: "el-field-error el-diag-data-error",
      testId: "manual-data-error",
      role: "alert",
      hidden: true,
    });
    els.manualDataField = field("写入数据 (Hex)", els.manualData, {
      hint: "字节数按功能码与数量校验。",
    });
    els.manualDataField.append(els.manualDataHint, els.manualDataError);

    const grid = formGrid(
      el("div", { class: "is-wide el-diag-manual-mode-wrap" }, els.manualMode),
      channelField,
      slaveField,
      fcField,
      addressModeField,
      addressField,
      els.manualQuantityField,
      els.manualDataField,
    );

    els.writeWarning = banner({
      tone: "warning",
      icon: "shield-alert",
      title: "写报文安全护栏",
      message: WRITE_WARNING_TEXT,
      testId: "manual-write-warning",
    });

    els.manualFormError = el("div", {
      class: "el-field-error el-diag-form-error",
      testId: "manual-form-error",
      role: "alert",
      hidden: true,
    });

    els.manualSend = button("发送报文", {
      variant: "primary",
      icon: "send",
      size: "sm",
      testId: "manual-send",
      title: "发送手动报文",
      onClick: () => fire(submitManual()),
    });
    const actions = el(
      "div",
      { class: "el-diag-manual-actions" },
      els.manualSend,
      el("span", { class: "el-muted el-diag-manual-hint" }, "从站 1–247；写功能码二次确认后直接下发。"),
    );

    panel.append(grid, els.writeWarning, els.manualFormError, actions);
    updateManualDerived();
    validateManual();
  }

  function onManualChannelChange(value) {
    const channel = manualChannelOf(value);
    state.manual.channelId = channel ? channel.id : "";
    setManualFormError("");
    syncManualMode();
    validateManual();
  }

  function onManualFcChange(value) {
    const previousFc = Number(state.manual.fc);
    const previousRegisterType = registerTypeForFc(previousFc);
    const previousOffset = parseAddress(String(state.manual.address || "").trim(), previousRegisterType);
    const fc = Number(value);
    state.manual.fc = FC_LIST.includes(fc) ? String(fc) : "3";
    const nextFc = Number(state.manual.fc);
    const nextRegisterType = registerTypeForFc(nextFc);
    if (previousOffset !== null) {
      const converted = formatAddress(previousOffset, state.manual.addrMode, nextRegisterType);
      if (converted !== null) {
        state.manual.address = converted;
        if (els.manualAddress) els.manualAddress.value = converted;
      }
    }
    if (WRITE_FCS.has(nextFc)) {
      const defaults = { 5: "FF 00", 6: "00 64", 15: "FF", 16: "00 64" };
      const currentBytes = parseHex(String(state.manual.data || "").trim());
      const needed = byteLengthForFc(nextFc, state.manual.quantity);
      if (!currentBytes || currentBytes.length !== needed) {
        state.manual.data = defaults[nextFc] || "00 64";
        if (els.manualData) els.manualData.value = state.manual.data;
      }
    }
    setManualFormError("");
    updateManualDerived();
    validateManual();
  }

  function onManualAddressModeChange(value) {
    const registerType = registerTypeForFc(state.manual.fc);
    const offset = parseAddress(String(state.manual.address || "").trim(), registerType);
    state.manual.addrMode = value === "plc" ? "plc" : "offset";
    if (offset !== null) {
      const converted = formatAddress(offset, state.manual.addrMode, registerType);
      if (converted !== null) {
        state.manual.address = converted;
        if (els.manualAddress) els.manualAddress.value = converted;
      }
    }
    setManualFormError("");
    validateManual();
  }

  function parseManualState() {
    const errors = {};
    const channel = manualChannelOf(state.manual.channelId);
    if (!channel) errors.channel = "请选择可用通道。";

    const slaveText = String(state.manual.slave || "").trim();
    const slave = Number(slaveText);
    if (slaveText === "") {
      errors.slave = "请输入从站地址（1–247）。";
    } else if (!Number.isInteger(slave)) {
      errors.slave = "从站地址必须为整数。";
    } else if (slave === 0) {
      errors.slave = "从站地址 0 为广播地址，本阶段禁止发送（合法范围 1–247）。";
    } else if (slave < 1 || slave > 247) {
      errors.slave = "从站地址必须为 1–247 的整数。";
    }

    const fc = Number(state.manual.fc);
    if (!FC_LIST.includes(fc)) errors.fc = "不支持的功能码。";
    const registerType = registerTypeForFc(fc);
    const addressText = String(state.manual.address || "").trim();
    const address = parseAddress(addressText, registerType);
    if (address === null) {
      errors.address =
        state.manual.addrMode === "plc"
          ? "PLC 编号无效，请检查寄存器类型与编号范围。"
          : "地址必须为 0–65535 的整数。";
    }

    let quantity = 1;
    if (!(fc === 5 || fc === 6)) {
      const quantityText = String(state.manual.quantity || "").trim();
      quantity = Number(quantityText);
      const limit = quantityLimitForFc(fc);
      if (!/^\d+$/.test(quantityText) || !Number.isInteger(quantity) || quantity < 1 || quantity > limit) {
        errors.quantity = `数量需为 1–${limit} 的整数。`;
      }
    }

    const isWrite = WRITE_FCS.has(fc);
    let dataHex = "";
    let dataBytes = null;
    if (isWrite) {
      dataHex = String(state.manual.data || "").trim();
      const bytes = parseHex(dataHex);
      if (!bytes) {
        errors.data = "写入数据 Hex 非法：请输入偶数个十六进制字符（如 00 64）。";
      } else {
        const needed = byteLengthForFc(fc, quantity);
        if (bytes.length !== needed) {
          errors.data = `${fcHex(fc)} 需要 ${needed} 字节数据（当前 ${bytes.length} 字节）。`;
        } else {
          dataBytes = bytes;
        }
      }
    }

    return {
      ok: Object.keys(errors).length === 0 && Boolean(channel),
      errors,
      channel,
      slave,
      fc,
      address,
      quantity,
      isWrite,
      dataHex,
      dataBytes,
      registerType,
    };
  }

  function validateManual() {
    if (!els.manualSend) return null;
    const result = parseManualState();
    setFieldError(els.manualSlaveError, result.errors.slave);
    setFieldError(els.manualQuantityError, result.errors.quantity);
    setFieldError(els.manualAddressError, result.errors.address);
    setFieldError(els.manualDataError, result.errors.data);
    markInvalid(els.manualSlave, Boolean(result.errors.slave));
    markInvalid(els.manualQuantity, Boolean(result.errors.quantity));
    markInvalid(els.manualAddress, Boolean(result.errors.address));
    markInvalid(els.manualData, Boolean(result.errors.data));
    updateAddressPreview(result);

    let blocked = "";
    if (!state.ready) blocked = "数据加载中";
    else if (state.scenario === "core_offline") blocked = "核心服务离线，发送已禁用";
    else if (state.channels.length === 0) blocked = "无可用通道";
    else if (!result.ok) blocked = "请修正表单后再发送";
    els.manualSend.disabled = Boolean(blocked) || state.manualBusy;
    els.manualSend.title = blocked || "发送手动报文";
    return result;
  }

  function insertManualFrames(frames) {
    if (!els.frameBody) return;
    let changed = false;
    for (const frame of frames) {
      if (!frame) continue;
      const key = frameKey(frame);
      if (state.seqSet.has(key)) continue;
      state.frames.push(frame);
      state.seqSet.add(key);
      appendFrameRow(frame);
      changed = true;
      if (state.paused) state.rawCount = Math.min(state.capacity, state.rawCount + 1);
    }
    if (!changed) return;
    trimToCapacity();
    updateRowSelection();
    updateSummary();
    updateExportState();
    applyInteractiveState();
  }

  async function submitManual() {
    if (state.manualBusy) return;
    if (!state.ready) return;
    if (state.scenario === "core_offline") {
      setManualFormError("核心服务离线，手动发送已禁用。");
      return;
    }
    const result = validateManual();
    if (!result || !result.ok) {
      setManualFormError("请先修正表单中的错误后再发送。");
      return;
    }

    if (result.isWrite) {
      const confirmed = await ctx.confirm({
        title: "确认发送写报文",
        message: `将向「${result.channel.name}」的从站 #${result.slave} 发送 ${fcName(
          result.fc,
        )}（地址 ${state.manual.address}${result.quantity ? `，数量 ${result.quantity}` : ""}）。${WRITE_WARNING_TEXT}`,
        details: {
          channel: result.channel.id,
          mode: result.channel.mode,
          slave_id: result.slave,
          function_code: result.fc,
          address: result.address,
          quantity: result.quantity,
          data_hex: result.dataHex,
          retry: "NoRetry",
          audit: "强制记录",
        },
        confirmLabel: "确认发送",
        cancelLabel: "取消",
        danger: true,
        confirmTestId: "manual-confirm",
        testId: "manual-confirm-dialog",
      });
      if (!confirmed || state.destroyed) return;
    }

    state.manualBusy = true;
    setManualFormError("");
    if (els.manualSend) setBusy(els.manualSend, true);
    try {
      const response = await dc.diagnostics.sendManualTx({
        channelId: result.channel.id,
        slaveId: result.slave,
        functionCode: result.fc,
        address: result.address,
        quantity: result.quantity,
        dataHex: result.isWrite ? result.dataHex : undefined,
      });
      if (state.destroyed) return;
      insertManualFrames([response.tx, response.rx]);
      if (response.tx) selectFrame(response.tx, { switchTab: true, scroll: true });
      ctx.toast(
        result.isWrite
          ? `写报文已发送（NoRetry，已记录审计）· TX #${response.tx ? response.tx.seq : "—"} / RX #${
              response.rx ? response.rx.seq : "—"
            }`
          : `手动请求已发送 · TX #${response.tx ? response.tx.seq : "—"} / RX #${
              response.rx ? response.rx.seq : "—"
            }`,
        { tone: "success", title: "手动报文" },
      );
      fire(loadStats());
    } catch (error) {
      if (state.destroyed) return;
      const message = errorMessageOf(error);
      setManualFormError(message);
      ctx.toast(`手动发送失败：${message}`, { tone: "danger", title: "手动报文" });
      console.warn("[diagnostics] 手动发送失败：", error);
    } finally {
      if (!state.destroyed) {
        state.manualBusy = false;
        if (els.manualSend) setBusy(els.manualSend, false);
        validateManual();
      }
    }
  }

  /* ------------------------------ 抓包 ------------------------------ */

  function buildCaptureStrip() {
    const strip = el("div", {
      class: "el-diag-capture",
      hidden: true,
      testId: "capture-progress",
      ariaLive: "polite",
      style: {
        flex: "none",
        padding: "6px 10px",
        borderBlockEnd: "1px solid var(--godesk-divider)",
        background: "var(--godesk-subtle)",
      },
    });
    els.captureStrip = strip;
    els.captureBody = el("div", { class: "el-diag-capture-body" });
    strip.append(els.captureBody);
    els.captureMode = "hidden";
    return strip;
  }

  function setProgressValues(bar, value, max, text) {
    if (!bar) return;
    const safeMax = Math.max(1, Number(max) || 1);
    const safeValue = Math.max(0, Math.min(safeMax, Number(value) || 0));
    const percent = (safeValue / safeMax) * 100;
    const track = bar.querySelector(".el-progress-track");
    if (track) {
      track.setAttribute("aria-valuenow", String(safeValue));
      track.setAttribute("aria-valuemax", String(safeMax));
      track.setAttribute("aria-valuetext", text);
    }
    const fill = bar.querySelector(".el-progress-fill");
    if (fill) fill.style.width = `${Math.max(0, Math.min(100, percent)).toFixed(2)}%`;
    const valueNode = bar.querySelector(".el-progress-value");
    if (valueNode) valueNode.textContent = text;
  }

  function ensureCaptureActiveUI() {
    if (els.captureMode === "active") return;
    els.captureBody.replaceChildren();
    const row = el("div", {
      class: "el-diag-capture-row",
      style: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "6px 10px",
        minWidth: "0",
      },
    });
    const label = badge("抓包进行中", "danger", { icon: "radio" });
    els.captureText = el("span", { class: "el-diag-capture-text el-mono el-num" });
    const stopBtn = button("停止抓包", {
      variant: "ghost",
      className: "el-btn--danger-ghost",
      icon: "stop",
      size: "sm",
      testId: "capture-stop-inline",
      onClick: () => fire(stopCaptureFromUI()),
    });
    row.append(label, els.captureText, spacer(), stopBtn);

    const bars = el("div", {
      class: "el-diag-capture-bars",
      style: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
        gap: "4px 12px",
      },
    });
    els.captureTimeBar = progressBar({
      value: 0,
      max: 1,
      label: "时长",
      showValue: true,
      className: "el-diag-capture-bar",
    });
    els.captureSizeBar = progressBar({
      value: 0,
      max: 1,
      label: "文件大小",
      showValue: true,
      className: "el-diag-capture-bar",
    });
    bars.append(els.captureTimeBar, els.captureSizeBar);
    els.captureBody.append(row, bars);
    els.captureMode = "active";
  }

  function ensureCaptureSummaryUI() {
    if (els.captureMode === "summary") return;
    els.captureBody.replaceChildren();
    const row = el("div", {
      class: "el-diag-capture-row",
      style: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "6px 10px",
        minWidth: "0",
      },
    });
    row.append(
      badge("抓包摘要", "neutral", { icon: "check-circle" }),
      el(
        "span",
        { class: "el-diag-capture-text", testId: "capture-summary" },
        captureSummaryText(state.captureSummary),
      ),
      spacer(),
      iconButton("close", "收起抓包摘要", () => {
        state.captureSummary = null;
        renderCapture();
      }, { size: "sm", testId: "capture-summary-close" }),
    );
    els.captureBody.append(row);
    els.captureMode = "summary";
  }

  function updateCaptureActiveUI() {
    if (!els.captureText) return;
    const capture = normalizeCapture(state.capture);
    const remaining = Math.max(0, Math.round(Number(capture.remaining_sec) || 0));
    const maxSizeBytes = Math.max(1, (Number(capture.max_size_mb) || 0) * 1024 * 1024);
    const bytes = Math.max(0, Number(capture.bytes) || 0);
    els.captureText.textContent = `剩余 ${remaining}s · ${fmtInt(
      Number(capture.frames) || 0,
    )} 帧 · ${fmtBytes(bytes)} / ${fmtBytes(maxSizeBytes)}`;
    setProgressValues(
      els.captureTimeBar,
      Number(capture.elapsed_sec) || 0,
      Number(capture.max_duration_sec) || 1,
      `${Math.max(0, Math.round(Number(capture.elapsed_sec) || 0))}s / ${Math.round(
        Number(capture.max_duration_sec) || 0,
      )}s`,
    );
    setProgressValues(els.captureSizeBar, bytes, maxSizeBytes, fmtBytes(bytes));
  }

  function renderCapture() {
    if (!els.captureStrip) return;
    const capture = normalizeCapture(state.capture);
    if (capture.active) {
      ensureCaptureActiveUI();
      updateCaptureActiveUI();
      els.captureStrip.hidden = false;
      els.captureMode = "active";
    } else if (state.captureSummary) {
      ensureCaptureSummaryUI();
      els.captureStrip.hidden = false;
    } else {
      els.captureStrip.hidden = true;
      els.captureMode = "hidden";
    }
    renderCaptureButton();
  }

  async function pollCapture() {
    if (state.destroyed || state.captureBusy) return;
    state.captureBusy = true;
    try {
      const status = normalizeCapture(await dc.diagnostics.getCaptureStatus());
      if (state.destroyed) return;
      const wasActive = Boolean(state.capture && state.capture.active);
      state.capture = status;
      if (wasActive && !status.active) {
        state.captureSummary = status;
        renderCapture();
        if (status.status !== "idle") {
          ctx.toast(captureSummaryText(status), { tone: "info", title: "抓包结束" });
        }
      } else {
        renderCapture();
      }
    } catch (error) {
      if (!state.captureWarned) {
        state.captureWarned = true;
        console.warn("[diagnostics] 抓包状态查询失败：", error);
      }
    } finally {
      state.captureBusy = false;
    }
  }

  async function stopCaptureFromUI() {
    if (state.stopBusy) return;
    state.stopBusy = true;
    try {
      const status = normalizeCapture(await dc.diagnostics.stopCapture());
      if (state.destroyed) return;
      state.capture = status;
      state.captureSummary = status;
      renderCapture();
      ctx.toast(captureSummaryText(status), { tone: "success", title: "抓包已停止" });
    } catch (error) {
      if (state.destroyed) return;
      console.warn("[diagnostics] 停止抓包失败：", error);
      ctx.toast(`停止抓包失败：${errorMessageOf(error)}`, { tone: "danger", title: "通信诊断" });
    } finally {
      state.stopBusy = false;
    }
  }

  function openCaptureModal() {
    if (state.destroyed) return;
    const blocked = captureBlockedReason();
    if (blocked) {
      ctx.toast(blocked, { tone: "warning", title: "抓包" });
      return;
    }
    if (state.openModal) {
      try {
        state.openModal.close("replaced");
      } catch {
        /* 忽略 */
      }
      state.openModal = null;
    }

    let handle = null;
    const closeBtn = button("关闭", {
      variant: "secondary",
      onClick: () => {
        if (handle) handle.close("close");
      },
    });

    if (state.capture.active) {
      const capture = normalizeCapture(state.capture);
      const content = el(
        "div",
        { class: "el-diag-capture-modal" },
        el(
          "div",
          { class: "el-diag-capture-modal-status" },
          badge("抓包进行中", "danger", { icon: "radio" }),
          el(
            "span",
            { class: "el-mono el-num" },
            `剩余 ${Math.max(0, Math.round(Number(capture.remaining_sec) || 0))}s · ${fmtInt(
              Number(capture.frames) || 0,
            )} 帧 · ${fmtBytes(Number(capture.bytes) || 0)}`,
          ),
        ),
        el(
          "p",
          { class: "el-muted" },
          `最大时长 ${fmtInt(Number(capture.max_duration_sec) || 0)}s，文件上限 ${
            Number(capture.max_size_mb) || 0
          } MB；达到任一上限自动停止。`,
        ),
      );
      const stopBtn = button("停止抓包", {
        variant: "ghost",
        className: "el-btn--danger-ghost",
        icon: "stop",
        testId: "capture-stop",
        onClick: () => {
          fire(stopCaptureFromUI());
          if (handle) handle.close("stopped");
        },
      });
      handle = openModal({
        title: "报文抓包进度",
        content,
        actions: [stopBtn, closeBtn],
        width: 500,
        testId: "capture-modal",
        initialFocus: () => stopBtn,
        onClose: () => {
          if (state.openModal === handle) state.openModal = null;
        },
      });
      state.openModal = handle;
      return;
    }

    const durationInput = input({
      type: "number",
      min: 1,
      max: 300,
      step: 1,
      value: String(state.captureConfig.maxDurationSec),
      mono: true,
      testId: "capture-duration",
      ariaLabel: "抓包最大时长（秒）",
    });
    const sizeInput = input({
      type: "number",
      min: 0.1,
      max: 10,
      step: 0.1,
      value: String(state.captureConfig.maxSizeMb),
      mono: true,
      testId: "capture-size",
      ariaLabel: "抓包文件上限（MB）",
    });
    const durationError = el("div", {
      class: "el-field-error",
      testId: "capture-duration-error",
      role: "alert",
      hidden: true,
    });
    const sizeError = el("div", {
      class: "el-field-error",
      testId: "capture-size-error",
      role: "alert",
      hidden: true,
    });
    const formError = el("div", {
      class: "el-field-error",
      testId: "capture-form-error",
      role: "alert",
      hidden: true,
    });
    const durationField = field("最大时长（秒）", durationInput, {
      hint: "1–300 秒；达到时长后自动停止。",
    });
    durationField.append(durationError);
    const sizeField = field("文件上限（MB）", sizeInput, {
      hint: "大于 0 且不超过 10 MB。",
    });
    sizeField.append(sizeError);

    const content = el(
      "div",
      { class: "el-diag-capture-form" },
      el(
        "p",
        { class: "el-muted" },
        "按需将当前过滤报文写入本地抓包文件，达到时长或文件大小上限时自动停止。",
      ),
      el("div", { class: "el-form-grid" }, durationField, sizeField),
      formError,
    );
    if (state.scenario === "storage_degraded") {
      content.append(
        el(
          "div",
          { class: "el-diag-inline-note", "data-tone": "warning", style: INLINE_NOTE_STYLE },
          icon("disk", 14),
          el("span", null, "存储降级：抓包文件可能无法持久化，建议缩短时长与文件上限。"),
        ),
      );
    }

    function validateCaptureForm() {
      durationError.hidden = true;
      sizeError.hidden = true;
      formError.hidden = true;
      const duration = Number(durationInput.value);
      const size = Number(sizeInput.value);
      let ok = true;
      if (!Number.isFinite(duration) || duration < 1 || duration > 300) {
        durationError.textContent = "最大时长需在 1–300 秒之间。";
        durationError.hidden = false;
        ok = false;
      }
      if (!Number.isFinite(size) || size <= 0 || size > 10) {
        sizeError.textContent = "文件上限需大于 0 且不超过 10 MB。";
        sizeError.hidden = false;
        ok = false;
      }
      return ok ? { duration, size } : null;
    }

    const startBtn = button("开始抓包", {
      variant: "primary",
      icon: "radio",
      testId: "capture-start",
      onClick: async () => {
        const values = validateCaptureForm();
        if (!values) return;
        setBusy(startBtn, true);
        try {
          const status = normalizeCapture(
            await dc.diagnostics.startCapture({
              maxDurationSec: values.duration,
              maxSizeMb: values.size,
            }),
          );
          if (state.destroyed) return;
          state.captureConfig = { maxDurationSec: values.duration, maxSizeMb: values.size };
          state.capture = status;
          state.captureSummary = null;
          renderCapture();
          if (handle) handle.close("started");
          ctx.toast(
            `抓包已开始：最长 ${values.duration}s，文件上限 ${values.size} MB。`,
            { tone: "success", title: "抓包" },
          );
        } catch (error) {
          if (state.destroyed) return;
          formError.textContent = errorMessageOf(error);
          formError.hidden = false;
          ctx.toast(`启动抓包失败：${errorMessageOf(error)}`, {
            tone: "danger",
            title: "抓包",
          });
          console.warn("[diagnostics] 启动抓包失败：", error);
        } finally {
          setBusy(startBtn, false);
        }
      },
    });

    handle = openModal({
      title: "报文抓包配置",
      description: "最大时长 300 秒，文件上限 10 MB；启动后可在诊断栏查看倒计时与已抓取大小。",
      content,
      actions: [startBtn, closeBtn],
      width: 520,
      testId: "capture-modal",
      initialFocus: () => durationInput,
      onClose: () => {
        if (state.openModal === handle) state.openModal = null;
      },
    });
    state.openModal = handle;
  }

  /* ------------------------------ 导出 ------------------------------ */

  function filterDescription() {
    const channel =
      state.filter.channel_id === "all"
        ? "全部通道"
        : (state.channels.find((item) => item.id === state.filter.channel_id) || {}).name ||
          state.filter.channel_id;
    const device =
      state.filter.device_id === "all"
        ? "全部设备"
        : (state.devices.find((item) => item.id === state.filter.device_id) || {}).name ||
          state.filter.device_id;
    const direction = state.filter.direction === "all" ? "全部方向" : directionLabel(state.filter.direction);
    const result = state.filter.result === "all" ? "全部结果" : resultLabel(state.filter.result);
    const fc = state.filter.fc === "all" ? "全部功能码" : fcName(state.filter.fc);
    const keyword = String(state.filter.q || "").trim() || "无";
    return `通道=${channel}; 设备=${device}; 方向=${direction}; 结果=${result}; 功能码=${fc}; 关键字=${keyword}`;
  }

  function buildExportText(frames) {
    const lines = [];
    lines.push("EdgeLink 通信诊断报文导出");
    lines.push(`导出时间: ${fullTimestamp(Date.now())}`);
    lines.push(`过滤条件: ${filterDescription()}`);
    lines.push(`报文数量: ${frames.length}`);
    lines.push(
      "seq\t时间\t方向\t通道(模式)\t设备(Slave)\t来源\tFC\tHex\t耗时(ms)\t结果\t错误",
    );
    for (const frame of frames) {
      lines.push(
        [
          frame.seq === undefined ? "—" : frame.seq,
          fullTimestamp(frame.ts),
          frame.direction === "tx" ? "TX" : "RX",
          `${oneLine(frame.channel_name || frame.channel_id)}(${modeShortLabel(frame.mode)})`,
          `${oneLine(frame.device_name || frame.device_id)} #${frame.slave_id}`,
          frame.source || "",
          fcHex(frame.fc),
          oneLine(frame.hex),
          Number(frame.duration_ms) || 0,
          frame.result || "",
          oneLine(frame.error_msg || ""),
        ].join("\t"),
      );
    }
    lines.push("");
    return lines.join("\r\n");
  }

  function exportFrames() {
    const frames = state.frames.slice();
    if (frames.length === 0) {
      ctx.toast("当前没有可导出的报文。", { tone: "warning", title: "导出" });
      return;
    }
    try {
      const text = buildExportText(frames);
      const blob = new Blob(["﻿", text], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const stamp = new Date();
      const stampText = `${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, "0")}${String(
        stamp.getDate(),
      ).padStart(2, "0")}-${String(stamp.getHours()).padStart(2, "0")}${String(
        stamp.getMinutes(),
      ).padStart(2, "0")}${String(stamp.getSeconds()).padStart(2, "0")}`;
      anchor.href = url;
      anchor.download = `edgelink-diag-frames-${stampText}.txt`;
      anchor.rel = "noopener";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      if (state.exportTimer) clearTimeout(state.exportTimer);
      state.exportTimer = setTimeout(() => {
        state.exportTimer = 0;
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* 忽略 */
        }
      }, 1000);
      ctx.toast(`已导出 ${fmtInt(frames.length)} 帧报文（本地下载）。`, {
        tone: "success",
        title: "导出",
      });
    } catch (error) {
      console.warn("[diagnostics] 导出报文失败：", error);
      ctx.toast(`导出失败：${errorMessageOf(error)}`, { tone: "danger", title: "导出" });
    }
  }

  /* ------------------------------ 事件 ------------------------------ */

  function onTick() {
    if (state.destroyed) return;
    if (!state.ready) {
      // Core may have been offline during the first load; retry quietly.
      if (Date.now() - lastRecoveryAttempt > 3000) {
        lastRecoveryAttempt = Date.now();
        fire(loadInitial());
      }
      return;
    }
    if (state.capture && state.capture.active) fire(pollCapture());
    if (
      state.activeTab === "stats" &&
      !state.paused &&
      Date.now() - state.statsLoadedAt > 2000 &&
      !state.statsLoading
    ) {
      fire(loadStats());
    }
  }
}
