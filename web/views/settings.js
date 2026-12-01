/**
 * web/views/settings.js — 系统设置。
 *
 * 信息架构：左侧二级锚点导航（服务与宿主 / 节点与存储 / 配置导入导出 /
 * 外观与模拟），右侧紧凑设置面板；< 600px 时由基础 CSS 切换为顶部横向
 * 导航，内容保持单列。
 *
 * 交互边界：
 * - 服务启停、日志尾部、存储配额、草稿状态与 Mock 场景均来自 dataClient；
 * - 节点/存储参数只在本地校验通过后写入配置草稿（system.* 路径），发布前不生效；
 * - 导入 JSON 先本地解析预览，确认后才调用 config.importBundle；
 * - 核心离线时保留最后快照并禁用写操作，服务控制按钮仍允许点击以呈现
 *   CORE_OFFLINE 错误反馈；存储降级只显示紧凑的行内提示，不重复壳层横幅。
 *
 * 刷新策略：首次加载展示 loadingState；health 事件原地更新服务信息，
 * draft 事件合并后刷新草稿状态；所有更新只改文本/状态节点，不清空内容，
 * 因此不会丢失设置内容滚动位置与输入焦点。
 */

import {
  el,
  icon,
  iconButton,
  button,
  badge,
  serviceBadge,
  checkbox,
  input,
  textarea,
  segmented,
  kvList,
  section,
  table,
  progressBar,
  loadingState,
  errorState,
  setBusy,
} from "../components.js";
import {
  fmtNumber,
  fmtInt,
  fmtFloat,
  fmtBytes,
  fmtUptime,
  fmtTime,
  fmtRelative,
} from "../format.js";
import {
  getAppearance,
  setThemePreference,
  setAccentPreference,
  subscribeAppearance,
  THEME_OPTIONS,
  ACCENT_OPTIONS,
} from "../theme.js";

/* -------------------------------------------------------------------------- */
/* 常量与纯函数                                                               */
/* -------------------------------------------------------------------------- */

const LOG_LINES = 40;
const DRAFT_REFRESH_DELAY_MS = 350;
const CLOCK_REFRESH_MIN_MS = 1000;

const SETTINGS_SECTIONS = Object.freeze([
  { id: "service", label: "服务与宿主", icon: "server" },
  { id: "storage", label: "节点与存储", icon: "database" },
  { id: "config", label: "配置导入导出", icon: "file-json" },
  { id: "appearance", label: "外观与模拟", icon: "sliders" },
]);

const SECTION_IDS = new Set(SETTINGS_SECTIONS.map((item) => item.id));

const NODE_ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;

const FIELD_SPECS = Object.freeze([
  {
    key: "node_id",
    kind: "text",
    label: "节点 ID",
    unit: "",
    hint: "2–64 位，小写字母开头，仅含小写字母、数字、下划线或短横线。",
  },
  {
    key: "history_retention_days",
    kind: "int",
    label: "历史保留天数",
    unit: "天",
    min: 1,
    max: 365,
    rangeMessage: "需为 1–365 之间的整数",
    hint: "历史数据保留时长，范围 1–365 天（整数）。",
  },
  {
    key: "history_max_mb",
    kind: "int",
    label: "历史数据库配额",
    unit: "MB",
    min: 16,
    rangeMessage: "需 ≥ 16 MB（整数）",
    hint: "SQLite 历史库配额上限，最小 16 MB（整数）。",
  },
  {
    key: "forward_queue_max_mb",
    kind: "int",
    label: "转发续传队列配额",
    unit: "MB",
    min: 8,
    rangeMessage: "需 ≥ 8 MB（整数）",
    hint: "北向转发断点续传队列上限，最小 8 MB（整数）。",
  },
  {
    key: "diag_ring_capacity",
    kind: "int",
    label: "诊断环形缓冲",
    unit: "帧",
    min: 100,
    max: 100000,
    rangeMessage: "需为 100–100000 之间的整数",
    hint: "报文诊断环形缓冲容量，范围 100–100000 帧（整数）。",
  },
]);

const SERVICE_ACTIONS = Object.freeze({
  start: { label: "启动", done: "服务已启动", icon: "play" },
  stop: { label: "停止", done: "服务已停止", icon: "stop" },
  restart: { label: "重启", done: "服务已重启", icon: "refresh" },
});

const ALERT_BOX_STYLE = Object.freeze({
  padding: "6px 8px",
  border: "1px solid var(--godesk-divider)",
  borderRadius: "var(--el-radius-control)",
  background: "var(--godesk-panel)",
  lineHeight: "1.35",
});

const THEME_RESOLVED_LABELS = { light: "浅色", dark: "深色" };

const ACCENT_LABELS = Object.freeze(
  ACCENT_OPTIONS.reduce((map, option) => {
    map[option.id] = option.label;
    return map;
  }, {}),
);

function errorMessageOf(error) {
  if (error === null || error === undefined) return "未知错误";
  if (typeof error === "string") return error;
  if (typeof error.message === "string" && error.message !== "") return error.message;
  return String(error);
}

/**
 * 直接放在 flex/块容器中的图标必须固定像素尺寸：基础 CSS 的
 * `svg.el-icon { width:100% }` 在无宽度约束的父级中会被拉伸。
 */
function fixedIcon(name, size = 16) {
  const node = icon(name, size);
  node.style.width = `${size}px`;
  node.style.height = `${size}px`;
  node.style.flex = "none";
  return node;
}

function normalizeSectionId(value) {
  return typeof value === "string" && SECTION_IDS.has(value) ? value : null;
}

/** 与 mock-adapter 的 system.updateSettings 校验保持一致，非法输入不写草稿。 */
function parseFieldValue(spec, raw) {
  const text = raw === null || raw === undefined ? "" : String(raw).trim();
  if (spec.kind === "text") {
    if (text === "") return { error: "不能为空" };
    if (!NODE_ID_RE.test(text)) {
      return { error: "格式非法：需用小写字母开头，可含数字、下划线、短横线，长度 2–64。" };
    }
    return { value: text };
  }
  if (text === "") return { error: "请输入数字" };
  const value = Number(text);
  if (!Number.isFinite(value)) return { error: "请输入有效数字" };
  if (!Number.isInteger(value)) return { error: "必须为整数" };
  if (spec.min !== undefined && value < spec.min) {
    return { error: spec.rangeMessage || `不能小于 ${spec.min}` };
  }
  if (spec.max !== undefined && value > spec.max) {
    return { error: spec.rangeMessage || `不能大于 ${spec.max}` };
  }
  return { value };
}

function modelValueOf(spec, value) {
  if (spec.kind === "text") {
    return value === null || value === undefined ? "" : String(value);
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function stablePid(seed) {
  const text = seed === null || seed === undefined ? "gw-edge-01" : String(seed);
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
  }
  return 1024 + (hash % 64511);
}

function fileTimestamp() {
  try {
    return new Date().toISOString().replace(/[:.]/g, "-");
  } catch {
    return String(Date.now());
  }
}

function downloadJsonFile(text, filename) {
  let url = "";
  try {
    if (typeof document === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined") {
      return false;
    }
    if (typeof URL.createObjectURL !== "function") return false;
    const blob = new Blob([String(text)], { type: "application/json;charset=utf-8" });
    url = URL.createObjectURL(blob);
    const link = el("a", {
      class: "el-sr-only",
      href: url,
      download: filename,
      rel: "noopener",
      tabindex: "-1",
    });
    document.body.append(link);
    link.click();
    link.remove();
    return true;
  } catch {
    return false;
  } finally {
    if (url !== "") {
      setTimeout(() => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* 对象 URL 已释放时忽略 */
        }
      }, 0);
    }
  }
}

function readFileText(file) {
  if (file && typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    try {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("文件读取失败"));
      reader.readAsText(file, "utf-8");
    } catch (error) {
      reject(error);
    }
  });
}

/** 本地解析导入 JSON，不写入数据层；只统计与 dataClient.importBundle 一致的条目。 */
function parseBundlePreview(text) {
  const raw = text === null || text === undefined ? "" : String(text).trim();
  if (raw === "") return { ok: false, error: "请粘贴配置 JSON 或选择文件后再解析。" };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { ok: false, error: `JSON 解析失败：${errorMessageOf(error)}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "配置根节点必须为 JSON 对象。" };
  }
  let bundle = parsed;
  if (parsed.payload && typeof parsed.payload === "object" && !Array.isArray(parsed.payload)) {
    bundle = parsed.payload;
  } else if (parsed.config && typeof parsed.config === "object" && Array.isArray(parsed.config.channels)) {
    bundle = parsed.config;
  }
  const countOf = (value) => (Array.isArray(value) ? value.length : 0);
  const mappings =
    bundle.modbus_slave && Array.isArray(bundle.modbus_slave.mappings)
      ? bundle.modbus_slave.mappings.length
      : 0;
  return {
    ok: true,
    bundle,
    summary: {
      schema_version:
        bundle.schema_version === undefined || bundle.schema_version === null
          ? "—"
          : String(bundle.schema_version),
      revision:
        bundle.revision === undefined || bundle.revision === null ? "—" : String(bundle.revision),
      node_id:
        bundle.system && bundle.system.node_id
          ? String(bundle.system.node_id)
          : "—",
      channels: countOf(bundle.channels),
      devices: countOf(bundle.devices),
      templates: countOf(bundle.templates),
      rules: countOf(bundle.rules),
      scripts: countOf(bundle.scripts),
      forward_targets: countOf(bundle.forward_targets),
      modbus_mappings: mappings,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* mount                                                                      */
/* -------------------------------------------------------------------------- */

export function mount(root, ctx, route) {
  const client = ctx && ctx.dataClient;
  void route;

  let destroyed = false;
  let built = false;
  let loading = false;
  let queued = false;
  let queuedTimer = 0;
  let draftTimer = 0;
  let scrollRaf = 0;
  let scrollSpyTimer = 0;
  let suppressScrollSpy = false;
  let initialScrollRaf = 0;
  let lastUpdatedAt = 0;
  let breakpoint =
    typeof ctx.getBreakpoint === "function" ? ctx.getBreakpoint() || "xl" : "xl";

  let health = null;
  let settingsData = null;
  let quota = null;
  let quotaError = null;
  let logs = [];
  let logError = null;
  let configStatus = null;
  let scenario = null;

  let serviceBusy = false;
  let saving = false;
  let importing = false;
  let exportBusy = false;
  let scenarioBusy = false;
  let statusSeq = 0;
  let logSeq = 0;

  let appearance = getAppearance();
  let activeSection = normalizeSectionId(route && route.query ? route.query.section : "") || "service";

  const unsubscribes = [];
  const orderedSections = [];
  const sectionNodes = new Map();
  const navButtons = new Map();
  const fieldStates = new Map();
  let appearanceUnsub = null;
  let layoutUnsub = null;

  let emptyHintRef = null;
  let statusTextRef = null;
  let refreshBtn = null;
  let contentRef = null;
  let navRef = null;
  let layoutRef = null;

  // 服务区块
  let serviceStatusRef = null;
  let serviceVersionRef = null;
  let serviceUptimeRef = null;
  let serviceRssRef = null;
  let servicePidRef = null;
  let serviceApiRef = null;
  let serviceAlertRef = null;
  let serviceAlertSignature = "";
  let serviceFeedbackRef = null;
  let serviceButtons = [];
  let logHostRef = null;
  let logRefreshBtn = null;

  // 存储区块
  let storageAlertRef = null;
  let storageAlertSignature = "";
  let historyBarHost = null;
  let queueBarHost = null;
  let historyUsageRef = null;
  let queueUsageRef = null;
  let diskKvHost = null;
  let tablesHost = null;
  let tablesSignature = "";
  let saveBtn = null;
  let resetBtn = null;
  let saveStatusRef = null;

  // 配置区块
  let draftBadgeHost = null;
  let draftMetaRef = null;
  let redactCheckbox = null;
  let exportBtn = null;
  let exportStatusRef = null;
  let importTextarea = null;
  let importParseBtn = null;
  let importFileBtn = null;
  let importFileInput = null;
  let importConfirmBtn = null;
  let importPreviewHost = null;
  let pendingImport = null;

  // 外观区块
  let themeSwitch = null;
  let accentButtons = new Map();
  let appearanceSyncHost = null;
  let appearanceStatusRef = null;
  let scenarioHost = null;
  let scenarioStatusRef = null;
  let scenarioButtons = new Map();

  const notify = (message, options) => {
    try {
      if (typeof ctx.toast === "function") ctx.toast(message, options);
    } catch (error) {
      console.warn("[settings] 通知失败", error);
    }
  };

  const refreshShell = () => {
    try {
      if (typeof ctx.refreshShell === "function") {
        const result = ctx.refreshShell();
        if (result && typeof result.catch === "function") {
          result.catch((error) => console.warn("[settings] 刷新壳层失败", error));
        }
      }
    } catch (error) {
      console.warn("[settings] 刷新壳层失败", error);
    }
  };

  const isCoreOffline = () => Boolean(health && health.status === "offline");

  const prefersReducedMotion = () => {
    try {
      return typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : false;
    } catch {
      return false;
    }
  };

  /* ------------------------------ 页面骨架 ------------------------------ */

  const view = el("div", { class: "el-view el-settings", data: { view: "settings" } });
  view.dataset.bp = breakpoint;

  statusTextRef = el("span", {
    class: "el-settings-updated el-muted",
    testId: "settings-updated",
    role: "status",
    ariaLive: "polite",
  }, "加载中…");

  refreshBtn = iconButton(
    "refresh",
    "刷新系统设置",
    () => {
      void loadAll({ manual: true });
    },
    { size: "sm", testId: "settings-refresh", className: "el-settings-refresh" },
  );

  const toolbar = el(
    "div",
    { class: "el-view-toolbar el-settings-toolbar" },
    el(
      "div",
      { class: "el-view-heading" },
      el("h1", { class: "el-view-title", testId: "view-title" }, "系统设置"),
      el("span", { class: "el-view-subtitle" }, "服务宿主、节点存储、配置迁移与外观模拟"),
    ),
    el("span", { class: "el-spacer", "aria-hidden": "true" }),
    statusTextRef,
    refreshBtn,
  );

  navRef = el("nav", {
    class: "el-settings-nav",
    testId: "settings-nav",
    ariaLabel: "设置分节导航",
  });
  for (const meta of SETTINGS_SECTIONS) {
    const navButton = el(
      "button",
      {
        class: "el-settings-nav-item",
        type: "button",
        testId: `settings-nav-${meta.id}`,
        "aria-controls": `settings-section-${meta.id}`,
        disabled: true,
        title: meta.label,
      },
      fixedIcon(meta.icon, 15),
      el("span", { class: "el-settings-nav-label" }, meta.label),
    );
    navButton.addEventListener("click", () => onNavClick(meta.id));
    navButtons.set(meta.id, navButton);
    navRef.append(navButton);
  }

  contentRef = el("div", {
    class: "el-settings-content",
    testId: "settings-content",
    tabindex: "-1",
  });

  layoutRef = el(
    "div",
    { class: "el-settings-layout", data: { bp: breakpoint } },
    navRef,
    contentRef,
  );

  view.append(
    toolbar,
    el("div", { class: "el-content el-content--fill" }, layoutRef),
  );
  root.append(view);
  updateNavActive(activeSection);
  contentRef.append(loadingState("正在加载系统状态、存储配额与配置草稿…"));

  /* ---------------------------- 导航与滚动 ---------------------------- */

  function updateNavActive(sectionId) {
    if (!SECTION_IDS.has(sectionId)) return;
    activeSection = sectionId;
    for (const [id, buttonNode] of navButtons) {
      const active = id === sectionId;
      buttonNode.classList.toggle("is-active", active);
      if (active) buttonNode.setAttribute("aria-current", "true");
      else buttonNode.removeAttribute("aria-current");
    }
    // 窄容器里导航是横向滚动条：确保当前分节可见。
    const activeButton = navButtons.get(sectionId);
    if (activeButton && navRef && navRef.scrollWidth > navRef.clientWidth + 1) {
      const navRect = navRef.getBoundingClientRect();
      const buttonRect = activeButton.getBoundingClientRect();
      if (buttonRect.left < navRect.left) {
        navRef.scrollLeft -= navRect.left - buttonRect.left + 8;
      } else if (buttonRect.right > navRect.right) {
        navRef.scrollLeft += buttonRect.right - navRect.right + 8;
      }
    }
  }

  function setNavEnabled(enabled) {
    for (const buttonNode of navButtons.values()) buttonNode.disabled = !enabled;
  }

  function sectionOffsetTop(sectionNode) {
    const contentRect = contentRef.getBoundingClientRect();
    const sectionRect = sectionNode.getBoundingClientRect();
    return contentRef.scrollTop + (sectionRect.top - contentRect.top);
  }

  function scrollToSection(sectionId, smooth) {
    const sectionNode = sectionNodes.get(sectionId);
    if (!sectionNode) return;
    const target = Math.max(0, sectionOffsetTop(sectionNode) - 4);
    const behavior = smooth && !prefersReducedMotion() ? "smooth" : "auto";
    try {
      contentRef.scrollTo({ top: target, behavior });
    } catch {
      contentRef.scrollTop = target;
    }
  }

  function onNavClick(sectionId) {
    if (!built) return;
    // 平滑滚动期间保持点击分节的激活态，滚动停止后再交给 scroll spy。
    suppressScrollSpy = true;
    if (scrollSpyTimer) clearTimeout(scrollSpyTimer);
    scrollSpyTimer = setTimeout(() => {
      scrollSpyTimer = 0;
      suppressScrollSpy = false;
      if (!destroyed) syncActiveFromScroll();
    }, 900);
    updateNavActive(sectionId);
    scrollToSection(sectionId, true);
    try {
      if (typeof ctx.setQuery === "function") ctx.setQuery({ section: sectionId });
    } catch (error) {
      console.warn("[settings] 更新分节查询参数失败", error);
    }
  }

  function syncActiveFromScroll() {
    if (!built || orderedSections.length === 0) return;
    const contentRect = contentRef.getBoundingClientRect();
    const probe = contentRect.top + 24;
    let current = orderedSections[0].id;
    for (const entry of orderedSections) {
      const rect = entry.node.getBoundingClientRect();
      if (rect.top <= probe) current = entry.id;
      else break;
    }
    if (contentRef.scrollTop + contentRef.clientHeight >= contentRef.scrollHeight - 2) {
      current = orderedSections[orderedSections.length - 1].id;
    }
    if (current !== activeSection) updateNavActive(current);
  }

  function onContentScroll() {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      if (destroyed) return;
      if (suppressScrollSpy) {
        // 滚动持续时推迟解锁；停止 160ms 后再同步，避免点击后激活态闪跳。
        if (scrollSpyTimer) clearTimeout(scrollSpyTimer);
        scrollSpyTimer = setTimeout(() => {
          scrollSpyTimer = 0;
          suppressScrollSpy = false;
          if (!destroyed) syncActiveFromScroll();
        }, 160);
        return;
      }
      syncActiveFromScroll();
    });
  }

  contentRef.addEventListener("scroll", onContentScroll, { passive: true });

  /* ------------------------------ 通用 UI ------------------------------ */

  function updateHeader() {
    if (!statusTextRef) return;
    if (!lastUpdatedAt) {
      statusTextRef.textContent = loading ? "加载中…" : "尚未加载";
      return;
    }
    if (isCoreOffline()) {
      statusTextRef.textContent = `核心离线 · 最后快照 ${fmtTime(lastUpdatedAt, false)}`;
    } else {
      statusTextRef.textContent = `更新于 ${fmtTime(lastUpdatedAt, false)}`;
    }
  }

  function setServiceFeedback(message, tone) {
    if (!serviceFeedbackRef) return;
    serviceFeedbackRef.textContent = message || "";
    serviceFeedbackRef.dataset.tone = tone || "neutral";
    serviceFeedbackRef.style.color =
      tone === "danger"
        ? "var(--godesk-danger)"
        : tone === "warning"
          ? "var(--godesk-warning)"
          : tone === "success"
            ? "var(--godesk-success)"
            : "var(--godesk-muted)";
  }

  function describeErrorText(error) {
    return errorMessageOf(error);
  }

  /* ---------------------------- 主要数据加载 ---------------------------- */

  async function loadAll(options = {}) {
    if (destroyed) return;
    if (loading) {
      queued = true;
      return;
    }
    if (!client || !client.system || !client.config || !client.data) {
      renderFatal(new Error("数据服务不可用，请刷新页面重试。"));
      return;
    }
    const manual = options.manual === true;
    loading = true;
    if (manual && refreshBtn) setBusy(refreshBtn, true);
    updateHeader();
    try {
      const results = await Promise.allSettled([
        client.system.getHealth(),
        client.system.getSettings(),
        client.system.getLogTail(LOG_LINES),
        client.config.getStatus(),
        client.data.getStorageQuota(),
        client.system.getScenario(),
      ]);
      if (destroyed) return;
      const [healthResult, settingsResult, logResult, statusResult, quotaResult, scenarioResult] =
        results;
      let failures = 0;

      if (healthResult.status === "fulfilled" && healthResult.value) {
        health = healthResult.value;
      } else {
        failures += 1;
        if (healthResult.status === "rejected") {
          console.warn("[settings] 服务健康状态加载失败：" + describeErrorText(healthResult.reason));
        }
      }

      if (settingsResult.status === "fulfilled" && settingsResult.value) {
        settingsData = settingsResult.value;
      } else {
        failures += 1;
        if (settingsResult.status === "rejected") {
          console.warn("[settings] 系统设置加载失败：" + describeErrorText(settingsResult.reason));
        }
      }

      if (logResult.status === "fulfilled") {
        logs = Array.isArray(logResult.value) ? logResult.value : [];
        logError = null;
      } else {
        failures += 1;
        logError = logResult.reason || new Error("日志读取失败");
        console.warn("[settings] 日志尾部加载失败：" + describeErrorText(logError));
      }

      if (statusResult.status === "fulfilled" && statusResult.value) {
        configStatus = statusResult.value;
      } else {
        failures += 1;
        if (statusResult.status === "rejected") {
          console.warn("[settings] 草稿状态加载失败：" + describeErrorText(statusResult.reason));
        }
      }

      if (quotaResult.status === "fulfilled" && quotaResult.value) {
        quota = quotaResult.value;
        quotaError = null;
      } else {
        failures += 1;
        quotaError = quotaResult.reason || new Error("存储配额读取失败");
        console.warn("[settings] 存储配额加载失败：" + describeErrorText(quotaError));
      }

      if (scenarioResult.status === "fulfilled" && typeof scenarioResult.value === "string") {
        scenario = scenarioResult.value;
      } else if (scenarioResult.status === "rejected") {
        console.warn("[settings] 模拟场景读取失败：" + describeErrorText(scenarioResult.reason));
      }

      if (healthResult.status === "rejected" && settingsResult.status === "rejected" &&
          quotaResult.status === "rejected" && logResult.status === "rejected" &&
          statusResult.status === "rejected") {
        throw healthResult.reason || new Error("系统状态加载失败");
      }

      lastUpdatedAt = Date.now();
      if (!built) {
        buildSections();
      } else {
        updateAllUi();
      }
      if (manual && failures > 0) {
        notify("部分系统数据刷新失败，已保留最近成功数据", { tone: "warning" });
      }
    } catch (error) {
      if (destroyed) return;
      console.warn("[settings] 系统设置加载失败：" + describeErrorText(error));
      if (!built) {
        renderFatal(error);
      } else if (manual) {
        notify(`刷新失败：${describeErrorText(error)}`, { tone: "danger" });
      }
    } finally {
      loading = false;
      if (!destroyed) {
        if (manual && refreshBtn) setBusy(refreshBtn, false);
        updateHeader();
        if (queued) {
          queued = false;
          if (queuedTimer) clearTimeout(queuedTimer);
          queuedTimer = setTimeout(() => {
            queuedTimer = 0;
            if (!destroyed) void loadAll({});
          }, CLOCK_REFRESH_MIN_MS);
        }
      }
    }
  }

  function renderFatal(error) {
    built = false;
    setNavEnabled(false);
    sectionNodes.clear();
    orderedSections.length = 0;
    fieldStates.clear();
    if (statusTextRef) statusTextRef.textContent = "加载失败";
    contentRef.replaceChildren(
      errorState(error, () => {
        contentRef.replaceChildren(loadingState("正在重新加载系统设置…"));
        void loadAll({ manual: true });
      }),
    );
  }

  function updateAllUi() {
    if (!built) return;
    updateServiceUi();
    updateStorageUi();
    updateConfigUi();
    syncAppearanceUi(getAppearance());
    syncScenarioUi();
    updateEmptyHint();
    updateHeader();
    updateSaveState();
  }

  /* ------------------------------ 区块构建 ------------------------------ */

  function createSectionNode(meta, description) {
    const node = section(meta.label, [], {
      description,
      testId: `settings-section-${meta.id}`,
      className: "el-settings-section",
    });
    node.id = `settings-section-${meta.id}`;
    node.dataset.section = meta.id;
    const body = node.querySelector(".el-section-body");
    return { node, body, meta };
  }

  function buildSections() {
    sectionNodes.clear();
    orderedSections.length = 0;
    fieldStates.clear();
    serviceAlertSignature = "";
    storageAlertSignature = "";
    tablesSignature = "";

    const emptyHint = el(
      "div",
      {
        class: "el-settings-empty-hint el-card",
        testId: "settings-empty-hint",
        role: "status",
      },
      fixedIcon("inbox", 16),
      el(
        "span",
        null,
        "空配置：当前没有通道、设备或模板。仍可调整系统参数，或导入配置包后再发布。",
      ),
    );
    emptyHint.hidden = scenario !== "empty";
    emptyHintRef = emptyHint;

    contentRef.replaceChildren(emptyHint);
    contentRef.append(buildServiceSection());
    contentRef.append(buildStorageSection());
    contentRef.append(buildConfigSection());
    contentRef.append(buildAppearanceSection());

    built = true;
    applySettingsToFields(settingsData, true);
    setNavEnabled(true);
    updateAllUi();
    // 日志在挂载到文档后重绘一次，确保 scrollTop 能定位到最新一行。
    renderLogs();
    updateNavActive(activeSection);
    if (activeSection !== SETTINGS_SECTIONS[0].id) {
      initialScrollRaf = requestAnimationFrame(() => {
        initialScrollRaf = 0;
        if (!destroyed) {
          scrollToSection(activeSection, false);
          syncActiveFromScroll();
        }
      });
    }
  }

  /* ---------------------------- 服务与宿主 ---------------------------- */

  function buildServiceSection() {
    const meta = SETTINGS_SECTIONS[0];
    const { node, body } = createSectionNode(meta, "核心守护状态、API 监听边界与最近日志。");

    serviceStatusRef = el("span", { class: "el-settings-value", testId: "service-status-text" }, "—");
    serviceVersionRef = el("span", { class: "el-mono el-settings-value", testId: "service-version" }, "—");
    serviceUptimeRef = el("span", { class: "el-settings-value", testId: "service-uptime" }, "—");
    serviceRssRef = el("span", { class: "el-num el-settings-value", testId: "service-rss" }, "—");
    servicePidRef = el(
      "span",
      {
        class: "el-mono el-settings-value",
        testId: "service-pid",
        title: "Mock 环境无真实进程号；展示由节点 ID 派生的稳定演示值。",
      },
      "—",
    );

    const serviceKv = kvList(
      [
        { label: "服务状态", value: serviceStatusRef },
        { label: "版本", value: serviceVersionRef, mono: true },
        { label: "运行时长", value: serviceUptimeRef, mono: true },
        { label: "RSS", value: serviceRssRef, mono: true },
        { label: "PID（演示）", value: servicePidRef, mono: true },
      ],
      { testId: "service-kv", className: "el-settings-service-kv" },
    );

    serviceApiRef = el(
      "span",
      { class: "el-mono el-settings-api-address", testId: "service-api-address" },
      "—",
    );
    const apiCard = el(
      "div",
      { class: "el-card el-settings-api-card", testId: "service-api-card" },
      el(
        "div",
        { class: "el-hstack el-gap-6 el-settings-subheading" },
        fixedIcon("lock", 14),
        el("span", null, "API 监听边界"),
      ),
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-6 el-settings-api-line" },
        el("span", { class: "el-muted" }, "监听地址"),
        serviceApiRef,
      ),
      el(
        "div",
        { class: "el-settings-hint", testId: "service-api-note" },
        "首版本机无鉴权：管理 API 默认仅绑定 127.0.0.1:8080，任何本机进程均可调用；请勿通过端口转发或反向代理暴露到不可信网络。",
      ),
    );

    serviceAlertRef = el("div", {
      class: "el-settings-inline-alert",
      testId: "settings-service-alert",
      role: "status",
      hidden: true,
      style: ALERT_BOX_STYLE,
    });

    // Core lifecycle belongs to systemd/OpenRC in real mode. The plugin only
    // reads and displays Core state and must never stop the collector.
    const mockMode = !client || client.adapterKind === "mock";
    let actions;
    if (mockMode) {
      const startBtn = button("启动服务", {
        variant: "secondary",
        icon: "play",
        testId: "service-start",
        onClick: () => void runServiceAction("start", startBtn),
      });
      const stopBtn = button("停止服务", {
        variant: "ghost",
        className: "el-btn--danger-ghost",
        icon: "stop",
        testId: "service-stop",
        onClick: () => void runServiceAction("stop", stopBtn),
      });
      const restartBtn = button("重启服务", {
        variant: "secondary",
        icon: "refresh",
        testId: "service-restart",
        onClick: () => void runServiceAction("restart", restartBtn),
      });
      serviceButtons = [startBtn, stopBtn, restartBtn];
      actions = el(
        "div",
        { class: "el-hstack el-wrap el-gap-8 el-settings-service-actions" },
        startBtn,
        stopBtn,
        restartBtn,
      );
    } else {
      serviceButtons = [];
      actions = el(
        "div",
        { class: "el-settings-hint", testId: "service-managed-note" },
        "核心进程由 systemd 或 OpenRC 独立管理。插件只展示运行状态；启动、停止与重启请使用系统服务命令，关闭本页面或 GoDesk 不会中断采集。",
      );
    }

    serviceFeedbackRef = el("div", {
      class: "el-settings-service-feedback",
      testId: "settings-service-feedback",
      role: "status",
      ariaLive: "polite",
    });

    logRefreshBtn = iconButton(
      "refresh",
      "刷新日志尾部",
      () => void loadLogs({ manual: true }),
      { size: "sm", testId: "settings-log-refresh", className: "el-settings-log-refresh" },
    );
    const logHead = el(
      "div",
      { class: "el-hstack el-wrap el-gap-8 el-settings-log-head" },
      el(
        "div",
        { class: "el-vstack el-gap-2" },
        el(
          "div",
          { class: "el-hstack el-gap-6 el-settings-subheading" },
          fixedIcon("terminal", 14),
          el("span", null, "日志尾部"),
        ),
        el("div", { class: "el-settings-hint" }, "核心服务最近 40 行日志，按时间升序排列，最新在末尾。"),
      ),
      el("span", { class: "el-spacer", "aria-hidden": "true" }),
      logRefreshBtn,
    );

    logHostRef = el("div", { class: "el-settings-log-host", testId: "settings-log" });

    body.append(
      el(
        "div",
        { class: "el-vstack el-gap-8" },
        serviceAlertRef,
        serviceKv,
        apiCard,
        actions,
        serviceFeedbackRef,
        el("div", { class: "el-divider" }),
        logHead,
        logHostRef,
      ),
    );

    sectionNodes.set(meta.id, node);
    orderedSections.push({ id: meta.id, node });
    return node;
  }

  function syncServiceActions() {
    if (!built || serviceButtons.length < 3) return;
    const status = health && typeof health.status === "string" ? health.status : "";
    const running = status === "ok" || status === "running" || status === "degraded";
    const stopped = status === "stopped";
    const [startBtn, stopBtn, restartBtn] = serviceButtons;
    const apply = (node, disabled, reason) => {
      if (!node) return;
      node.disabled = disabled || serviceBusy;
      if (disabled) {
        node.title = reason;
        node.setAttribute("aria-disabled", "true");
      } else {
        node.removeAttribute("title");
        node.removeAttribute("aria-disabled");
      }
    };
    apply(startBtn, running, "服务正在运行，无需启动");
    apply(stopBtn, stopped, "服务已停止，无需停止");
    apply(restartBtn, stopped, "服务已停止，请先启动服务");
  }

  function updateServiceUi() {
    if (!built || !serviceStatusRef) return;
    const status = health && typeof health.status === "string" ? health.status : "";
    serviceStatusRef.replaceChildren(status ? serviceBadge(status) : badge("未知", "neutral"));
    serviceVersionRef.textContent =
      (health && health.version) || (settingsData && settingsData.version) || "—";
    serviceUptimeRef.textContent =
      health && Number.isFinite(Number(health.uptime_sec)) ? fmtUptime(Number(health.uptime_sec)) : "—";
    serviceRssRef.textContent =
      health && Number.isFinite(Number(health.rss_mb)) ? `${fmtNumber(health.rss_mb, 1)} MB` : "—";
    const seed = health && health.node_id ? health.node_id : "gw-edge-01";
    servicePidRef.textContent = String(stablePid(seed));
    const apiAddr =
      (health && health.api_addr) ||
      (settingsData && settingsData.api_addr) ||
      "127.0.0.1:8080";
    serviceApiRef.textContent = apiAddr;
    syncServiceActions();
    updateServiceAlert();
    updateSaveState();
    updateHeader();
  }

  function updateServiceAlert() {
    if (!serviceAlertRef) return;
    const status = health && typeof health.status === "string" ? health.status : "";
    let signature = "";
    if (status === "offline") signature = "offline";
    else if (status === "stopped") signature = "stopped";
    else if (status === "degraded") signature = "degraded";
    if (signature === serviceAlertSignature) return;
    serviceAlertSignature = signature;
    if (signature === "") {
      serviceAlertRef.hidden = true;
      serviceAlertRef.replaceChildren();
      return;
    }
    let tone = "warning";
    let iconName = "info";
    let text = "";
    if (signature === "offline") {
      tone = "danger";
      iconName = "plug";
      text = "核心离线：当前展示最后已知服务状态与日志；启停、设置写入与配置导入将返回 CORE_OFFLINE。点击服务按钮仍可查看错误反馈。";
    } else if (signature === "stopped") {
      iconName = "power";
      text = "服务已停止：采集、转发与历史写入暂停。可点击「启动服务」恢复（Mock 演示）。";
    } else {
      iconName = "alert-triangle";
      text = "服务降级运行：部分通道、存储或转发异常；详情见通信诊断与存储配额。";
    }
    serviceAlertRef.hidden = false;
    serviceAlertRef.dataset.tone = tone;
    serviceAlertRef.style.color =
      tone === "danger" ? "var(--godesk-danger)" : tone === "warning" ? "var(--godesk-warning)" : "var(--godesk-muted)";
    serviceAlertRef.replaceChildren(
      fixedIcon(iconName, 15),
      el("span", { class: "el-settings-alert-text" }, text),
    );
  }

  async function runServiceAction(action, buttonNode) {
    if (serviceBusy || destroyed) return;
    const meta = SERVICE_ACTIONS[action];
    if (!meta || !client || !client.system) return;
    if (isCoreOffline()) {
      setServiceFeedback("正在尝试服务控制（核心离线，预计返回 CORE_OFFLINE）…", "warning");
    } else {
      setServiceFeedback(`正在${meta.label}服务…`, "neutral");
    }
    serviceBusy = true;
    setBusy(buttonNode, true);
    for (const other of serviceButtons) {
      if (other !== buttonNode) other.disabled = true;
    }
    try {
      const result = await client.system.controlService(action);
      if (destroyed) return;
      const detail = result && result.status ? ` · ${result.status}` : "";
      setServiceFeedback(`${meta.done}${detail} · ${fmtTime(Date.now())}`, "success");
      notify(meta.done, { tone: "success" });
      await Promise.allSettled([loadHealth(), loadLogs({ silent: true })]);
      if (destroyed) return;
      refreshShell();
    } catch (error) {
      if (destroyed) return;
      const message = describeErrorText(error);
      console.warn(`[settings] 服务${meta.label}失败：${message}`);
      setServiceFeedback(`服务${meta.label}失败：${message}`, "danger");
      notify(`服务${meta.label}失败：${message}`, { tone: "danger" });
      // 失败后仍刷新一次状态，确保离线/停止时页面与壳层一致。
      void loadHealth();
      refreshShell();
    } finally {
      serviceBusy = false;
      if (!destroyed) {
        setBusy(buttonNode, false);
        for (const other of serviceButtons) other.disabled = false;
        syncServiceActions();
      }
    }
  }

  async function loadHealth() {
    if (!client || !client.system || destroyed) return;
    try {
      const next = await client.system.getHealth();
      if (destroyed || !next) return;
      health = next;
      updateServiceUi();
      updateStorageAlert();
    } catch (error) {
      console.warn("[settings] 服务状态刷新失败：" + describeErrorText(error));
    }
  }

  async function loadLogs(options = {}) {
    if (!client || !client.system || destroyed) return;
    const seq = ++logSeq;
    if (options.manual && logRefreshBtn) setBusy(logRefreshBtn, true);
    try {
      const next = await client.system.getLogTail(LOG_LINES);
      if (destroyed || seq !== logSeq) return;
      logs = Array.isArray(next) ? next : [];
      logError = null;
      renderLogs();
    } catch (error) {
      if (destroyed || seq !== logSeq) return;
      logError = error;
      console.warn("[settings] 日志尾部刷新失败：" + describeErrorText(error));
      renderLogs();
      if (options.manual) notify(`日志刷新失败：${describeErrorText(error)}`, { tone: "danger" });
    } finally {
      if (!destroyed && options.manual && logRefreshBtn) setBusy(logRefreshBtn, false);
    }
  }

  function logLevelTone(level) {
    const text = String(level || "INFO").trim().toUpperCase();
    if (text.startsWith("ERR") || text === "DANGER" || text === "FATAL" || text === "CRIT") return "error";
    if (text.startsWith("WARN")) return "warn";
    return "info";
  }

  function renderLogs() {
    if (!logHostRef) return;
    const code = el("code", { class: "el-mono" });
    const logLine = (prefix, levelText, message, level) =>
      el(
        "span",
        { class: "el-settings-log-line", data: { level } },
        prefix,
        el("span", { class: "el-settings-log-level" }, levelText),
        message,
      );
    if (logError) {
      code.append(
        logLine("", "[日志不可用]", ` ${describeErrorText(logError)}`, "error"),
      );
    } else if (!Array.isArray(logs) || logs.length === 0) {
      code.append(logLine("", "", "暂无日志", "info"));
    } else {
      logs.forEach((entry, index) => {
        const ts = entry && Number.isFinite(Number(entry.ts)) ? fmtTime(entry.ts, true) : "—";
        const level = entry && entry.level ? String(entry.level).toUpperCase().padEnd(5, " ") : "INFO ";
        const message = entry && entry.message !== undefined ? String(entry.message) : "";
        // 文本保留原格式（时间 [级别] 消息），着色只加在行/级别 token 上，兼容按文本查找。
        code.append(logLine(`${ts} `, `[${level}]`, ` ${message}`, logLevelTone(entry && entry.level)));
        if (index < logs.length - 1) code.append(document.createTextNode("\n"));
      });
    }
    const block = el(
      "pre",
      { class: "el-code el-code-body el-settings-log", "aria-label": "核心服务日志尾部" },
      code,
    );
    block.style.maxHeight = "220px";
    block.style.overflow = "auto";
    logHostRef.replaceChildren(block);
    block.scrollTop = block.scrollHeight;
  }

  /* ----------------------------- 节点与存储 ----------------------------- */

  function buildStorageSection() {
    const meta = SETTINGS_SECTIONS[1];
    const { node, body } = createSectionNode(
      meta,
      "节点标识与历史/队列配额；修改仅写入配置草稿，发布前不生效。",
    );

    storageAlertRef = el("div", {
      class: "el-settings-inline-alert",
      testId: "settings-storage-alert",
      role: "status",
      hidden: true,
      style: ALERT_BOX_STYLE,
    });

    const form = el("div", { class: "el-settings-form", testId: "settings-fields" });

    for (const spec of FIELD_SPECS) {
      const inputId = `setting-input-${spec.key}`;
      const hintId = `setting-hint-${spec.key}`;
      const errorId = `setting-error-${spec.key}`;

      const control = input({
        id: inputId,
        type: spec.kind === "int" ? "number" : "text",
        value: "",
        min: spec.min,
        max: spec.max,
        step: spec.kind === "int" ? 1 : undefined,
        mono: true,
        className: "el-settings-input",
        testId: `setting-input-${spec.key}`,
        ariaDescribedby: `${hintId} ${errorId}`,
        onInput: () => onFieldInput(spec),
      });
      control.style.width = "min(220px, 100%)";
      control.style.maxWidth = "220px";
      if (spec.kind === "text") {
        control.setAttribute("maxlength", "64");
        control.setAttribute("autocomplete", "off");
        control.spellcheck = false;
      } else {
        control.setAttribute("inputmode", "numeric");
      }

      const errorNode = el("div", {
        class: "el-field-error",
        id: errorId,
        testId: `setting-error-${spec.key}`,
        role: "alert",
        hidden: true,
      });
      const statusNode = el("div", {
        class: "el-settings-field-status",
        testId: `setting-status-${spec.key}`,
        "aria-live": "polite",
      });

      const controlGroup = el(
        "div",
        {
          class: "el-settings-control",
          style: {
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            flexWrap: "wrap",
            gap: "6px",
            width: "100%",
          },
        },
        control,
        spec.unit ? el("span", { class: "el-muted el-settings-unit" }, spec.unit) : null,
      );

      const fieldBox = el(
        "div",
        {
          class: "el-settings-field-box",
          style: {
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: "3px",
            flex: "1 1 260px",
            minWidth: "0",
          },
        },
        controlGroup,
        errorNode,
        statusNode,
      );

      const row = el(
        "div",
        { class: "el-settings-row", testId: `setting-row-${spec.key}` },
        el(
          "div",
          { class: "el-settings-label" },
          el("label", { class: "el-settings-name", for: inputId }, spec.label),
          el("div", { class: "el-settings-hint", id: hintId }, spec.hint),
        ),
        fieldBox,
      );

      fieldStates.set(spec.key, {
        spec,
        input: control,
        errorNode,
        statusNode,
        loadedRaw: "",
        loadedValue: null,
        loadedSet: false,
        parsed: { error: "尚未加载" },
      });
      form.append(row);
    }

    form.append(
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-8 el-settings-form-actions" },
        (saveBtn = button("保存到草稿", {
          variant: "primary",
          icon: "save",
          testId: "settings-save",
          disabled: true,
          onClick: () => void saveFields(),
        })),
        (resetBtn = button("撤销本地修改", {
          variant: "ghost",
          icon: "undo",
          testId: "settings-reset",
          disabled: true,
          onClick: () => resetLocalEdits(),
        })),
        (saveStatusRef = el("span", {
          class: "el-settings-save-status",
          testId: "settings-save-status",
          role: "status",
          ariaLive: "polite",
        }, "加载中…")),
      ),
    );

    historyBarHost = el("div", { class: "el-settings-quota-bar" });
    queueBarHost = el("div", { class: "el-settings-quota-bar" });
    historyUsageRef = el("div", { class: "el-settings-hint", testId: "storage-history-usage" });
    queueUsageRef = el("div", { class: "el-settings-hint", testId: "storage-queue-usage" });

    const quotaGrid = el(
      "div",
      { class: "el-grid-2 el-settings-quota-grid" },
      el(
        "div",
        { class: "el-card el-settings-quota-card" },
        el(
          "div",
          { class: "el-hstack el-gap-6 el-settings-subheading" },
          fixedIcon("database", 14),
          el("span", null, "历史数据配额"),
        ),
        historyBarHost,
        historyUsageRef,
      ),
      el(
        "div",
        { class: "el-card el-settings-quota-card" },
        el(
          "div",
          { class: "el-hstack el-gap-6 el-settings-subheading" },
          fixedIcon("send", 14),
          el("span", null, "转发续传队列"),
        ),
        queueBarHost,
        queueUsageRef,
      ),
    );

    diskKvHost = el("div", { class: "el-settings-disk-kv", testId: "storage-disk" });
    tablesHost = el("div", { class: "el-settings-tables", testId: "storage-tables" });

    const quotaBlock = el(
      "div",
      { class: "el-settings-quota", testId: "storage-quota" },
      el(
        "div",
        { class: "el-hstack el-gap-6 el-settings-subheading" },
        fixedIcon("hard-drive", 14),
        el("span", null, "存储配额摘要"),
      ),
      quotaGrid,
      diskKvHost,
      el("div", { class: "el-divider" }),
      el(
        "div",
        { class: "el-hstack el-gap-6 el-settings-subheading" },
        fixedIcon("database", 14),
        el("span", null, "SQLite 数据表占用"),
      ),
      tablesHost,
      el(
        "div",
        { class: "el-settings-hint" },
        "配额调整写入草稿后需校验并发布；历史降级时写操作可能被拒绝。",
      ),
    );

    body.append(
      el(
        "div",
        { class: "el-vstack el-gap-8" },
        storageAlertRef,
        form,
        el("div", { class: "el-divider" }),
        quotaBlock,
      ),
    );

    sectionNodes.set(meta.id, node);
    orderedSections.push({ id: meta.id, node });
    return node;
  }

  function onFieldInput(spec) {
    const state = fieldStates.get(spec.key);
    if (!state) return;
    state.parsed = parseFieldValue(spec, state.input.value);
    showFieldError(state, state.parsed.error || "");
    updateFieldStatus(spec);
    updateSaveState();
  }

  function showFieldError(state, message) {
    const hasError = Boolean(message);
    state.errorNode.textContent = message || "";
    state.errorNode.hidden = !hasError;
    state.input.setAttribute("aria-invalid", hasError ? "true" : "false");
  }

  function isFieldDirtyInDraft(key) {
    if (!configStatus || !Array.isArray(configStatus.changed_paths)) return false;
    return configStatus.changed_paths.includes(`system.${key}`);
  }

  function updateFieldStatus(spec) {
    const state = fieldStates.get(spec.key);
    if (!state) return;
    const parsed = parseFieldValue(spec, state.input.value);
    state.parsed = parsed;
    const rawDiff = state.input.value.trim() !== String(state.loadedRaw || "").trim();
    const draftDirty = isFieldDirtyInDraft(spec.key);
    let node;
    if (rawDiff && parsed.error) {
      node = badge("校验未通过", "danger", { icon: "alert-circle" });
    } else if (rawDiff) {
      node = badge("未保存修改", "info", { icon: "edit" });
    } else if (draftDirty) {
      node = badge("已写入草稿，未发布", "warning", { icon: "edit" });
      node.setAttribute("data-testid", `setting-draft-${spec.key}`);
    } else if (state.loadedSet) {
      node = el("span", { class: "el-settings-hint el-settings-field-synced" }, "已同步");
    } else {
      node = el("span", { class: "el-settings-hint" }, "尚未加载");
    }
    state.statusNode.replaceChildren(node);
  }

  function applySettingsToFields(data, force) {
    if (!data || typeof data !== "object") return;
    for (const spec of FIELD_SPECS) {
      const state = fieldStates.get(spec.key);
      if (!state) continue;
      const rawSource = data[spec.key];
      if (!force && state.input.value.trim() !== String(state.loadedRaw || "").trim()) {
        // 保留用户尚未保存的本地修改，不用远端快照覆盖。
        continue;
      }
      const raw = rawSource === null || rawSource === undefined ? "" : String(rawSource);
      state.loadedRaw = raw;
      state.loadedValue = modelValueOf(spec, rawSource);
      state.loadedSet = rawSource !== null && rawSource !== undefined;
      state.input.value = raw;
      state.parsed = parseFieldValue(spec, raw);
      showFieldError(state, "");
      updateFieldStatus(spec);
    }
    updateSaveState();
  }

  function hasLocalChanges() {
    for (const spec of FIELD_SPECS) {
      const state = fieldStates.get(spec.key);
      if (!state) continue;
      if (!state.loadedSet) return true;
      if (state.input.value.trim() !== String(state.loadedRaw || "").trim()) return true;
    }
    return false;
  }

  function setSaveStatus(message, tone) {
    if (!saveStatusRef) return;
    saveStatusRef.textContent = message || "";
    saveStatusRef.dataset.tone = tone || "neutral";
    saveStatusRef.style.color =
      tone === "danger"
        ? "var(--godesk-danger)"
        : tone === "warning"
          ? "var(--godesk-warning)"
          : tone === "success"
            ? "var(--godesk-success)"
            : tone === "info"
              ? "var(--godesk-info)"
              : "var(--godesk-muted)";
  }

  function countSystemDraftPaths() {
    if (!configStatus || !Array.isArray(configStatus.changed_paths)) return 0;
    return configStatus.changed_paths.filter(
      (path) => typeof path === "string" && /^system\.[^.]+$/.test(path),
    ).length;
  }

  function updateSaveState() {
    if (!built || !saveBtn) return;
    const offline = isCoreOffline();
    let invalid = false;
    let pending = 0;
    for (const spec of FIELD_SPECS) {
      const state = fieldStates.get(spec.key);
      if (!state) continue;
      const parsed = parseFieldValue(spec, state.input.value);
      state.parsed = parsed;
      if (parsed.error) {
        invalid = true;
        continue;
      }
      if (!state.loadedSet || parsed.value !== state.loadedValue) pending += 1;
    }
    saveBtn.disabled = saving || offline || invalid || pending === 0;
    if (resetBtn) resetBtn.disabled = saving || !hasLocalChanges();
    for (const spec of FIELD_SPECS) {
      const state = fieldStates.get(spec.key);
      if (state) state.input.disabled = offline;
    }
    if (importTextarea) importTextarea.disabled = offline;
    if (importParseBtn) importParseBtn.disabled = offline;
    if (importFileBtn) importFileBtn.disabled = offline;
    if (importConfirmBtn) customConfirmDisabled();
    if (offline) {
      setSaveStatus("核心离线：输入与导入已禁用，展示最后快照；服务控制将返回 CORE_OFFLINE。", "warning");
    } else if (invalid) {
      setSaveStatus("存在校验错误，修正后才能写入草稿。", "danger");
    } else if (pending > 0) {
      setSaveStatus(`有 ${pending} 项修改未保存。`, "info");
    } else {
      const draftCount = countSystemDraftPaths();
      if (draftCount > 0) {
        setSaveStatus(`草稿中已有 ${draftCount} 项系统设置变更未发布。`, "warning");
      } else {
        setSaveStatus("系统设置已同步。", "neutral");
      }
    }
  }

  function resetLocalEdits() {
    if (saving) return;
    for (const spec of FIELD_SPECS) {
      const state = fieldStates.get(spec.key);
      if (!state) continue;
      state.input.value = state.loadedRaw;
      state.parsed = parseFieldValue(spec, state.loadedRaw);
      showFieldError(state, "");
      updateFieldStatus(spec);
    }
    updateSaveState();
    setSaveStatus("已撤销本地未保存的修改。", "neutral");
  }

  async function saveFields() {
    if (saving || destroyed || !client || !client.system) return;
    if (isCoreOffline()) {
      notify("核心离线：无法写入配置草稿", { tone: "danger" });
      return;
    }
    const patch = Object.create(null);
    let firstInvalid = null;
    for (const spec of FIELD_SPECS) {
      const state = fieldStates.get(spec.key);
      if (!state) continue;
      const parsed = parseFieldValue(spec, state.input.value);
      state.parsed = parsed;
      showFieldError(state, parsed.error || "");
      if (parsed.error) {
        if (!firstInvalid) firstInvalid = state.input;
        continue;
      }
      if (!state.loadedSet || parsed.value !== state.loadedValue) {
        patch[spec.key] = parsed.value;
      }
    }
    if (firstInvalid) {
      setSaveStatus("设置校验未通过，未写入草稿。", "danger");
      notify("设置校验未通过，修正后再保存", { tone: "warning" });
      try {
        firstInvalid.focus();
      } catch {
        /* 忽略焦点失败 */
      }
      return;
    }
    const keys = Object.keys(patch);
    if (keys.length === 0) {
      setSaveStatus("没有需要写入草稿的修改。", "neutral");
      return;
    }
    saving = true;
    setBusy(saveBtn, true);
    updateSaveState();
    try {
      await client.system.updateSettings(patch);
      if (destroyed) return;
      for (const key of keys) {
        const spec = FIELD_SPECS.find((item) => item.key === key);
        const state = fieldStates.get(key);
        if (!spec || !state) continue;
        // 以实际写入的值作为新的基线；若用户在等待期间又改了同一字段，
        // rawDiff 会重新标记为“未保存修改”，不会误判为已同步。
        state.loadedRaw = String(patch[key]);
        state.loadedValue = patch[key];
        state.loadedSet = true;
        updateFieldStatus(spec);
      }
      setSaveStatus(`已写入草稿 · ${keys.length} 项变更未发布。`, "warning");
      notify(`已写入配置草稿（${keys.length} 项，未发布）`, { tone: "success" });
      await loadConfigStatus();
      if (!destroyed) refreshShell();
    } catch (error) {
      if (destroyed) return;
      const message = describeErrorText(error);
      console.warn("[settings] 设置写入草稿失败：" + message);
      setSaveStatus(`写入草稿失败：${message}`, "danger");
      notify(`写入草稿失败：${message}`, { tone: "danger" });
    } finally {
      saving = false;
      if (!destroyed) {
        setBusy(saveBtn, false);
        updateSaveState();
      }
    }
  }

  function updateStorageUi() {
    if (!built || !historyBarHost) return;
    if (!quota) {
      historyBarHost.replaceChildren(el("div", { class: "el-settings-hint" }, "配额数据不可用"));
      queueBarHost.replaceChildren(el("div", { class: "el-settings-hint" }, "配额数据不可用"));
      historyUsageRef.textContent = quotaError ? describeErrorText(quotaError) : "—";
      queueUsageRef.textContent = "—";
      diskKvHost.replaceChildren(el("div", { class: "el-settings-hint" }, "存储详情不可用"));
      tablesHost.replaceChildren(el("div", { class: "el-settings-hint" }, "SQLite 数据表信息不可用"));
      tablesSignature = "";
      updateStorageAlert();
      return;
    }
    const historyUsed = Number(quota.history_used_mb);
    const historyMax = Number(quota.history_max_mb);
    const queueUsed = Number(quota.queue_used_mb);
    const queueMax = Number(quota.queue_max_mb);
    const historyRatio = historyMax > 0 ? historyUsed / historyMax : 0;
    const queueRatio = queueMax > 0 ? queueUsed / queueMax : 0;
    const historyTone = quota.history_degraded
      ? "danger"
      : historyRatio >= 0.9
        ? "warning"
        : "accent";
    const queueTone = queueRatio >= 0.9 ? "warning" : "accent";
    historyBarHost.replaceChildren(
      progressBar({
        value: Number.isFinite(historyUsed) ? historyUsed : 0,
        max: Number.isFinite(historyMax) && historyMax > 0 ? historyMax : 1,
        tone: historyTone,
        label: "历史占用",
        showValue: true,
      }),
    );
    queueBarHost.replaceChildren(
      progressBar({
        value: Number.isFinite(queueUsed) ? queueUsed : 0,
        max: Number.isFinite(queueMax) && queueMax > 0 ? queueMax : 1,
        tone: queueTone,
        label: "队列占用",
        showValue: true,
      }),
    );
    historyUsageRef.textContent = `${fmtNumber(historyUsed, 1)} / ${fmtNumber(historyMax, 0)} MB · 保留 ${fmtNumber(quota.retention_days, 0)} 天`;
    queueUsageRef.textContent = `${fmtNumber(queueUsed, 1)} / ${fmtNumber(queueMax, 0)} MB · 续传队列`;
    diskKvHost.replaceChildren(
      kvList(
        [
          {
            label: "磁盘剩余",
            value: `${fmtNumber(quota.disk_free_mb, 0)} / ${fmtNumber(quota.disk_total_mb, 0)} MB`,
            mono: true,
            tone: Number(quota.disk_free_mb) < 20 ? "danger" : null,
          },
          { label: "SQLite 文件", value: `${fmtFloat(quota.sqlite_mb, 1)} MB`, mono: true },
          {
            label: "掉电窗口",
            value: `${fmtNumber(quota.wal_window_ms, 0)} ms（WAL）`,
            mono: true,
          },
          {
            label: "历史写入",
            value: quota.history_degraded
              ? badge("已暂停", "danger", { icon: "pause" })
              : badge("正常", "success", { icon: "check-circle" }),
          },
        ],
        { className: "el-settings-storage-kv" },
      ),
    );
    const tableRows = Array.isArray(quota.tables) ? quota.tables : [];
    const signature = tableRows
      .map((row) => `${row && row.name}:${row && row.rows}:${row && row.mb}`)
      .join("|");
    if (signature !== tablesSignature || tablesHost.childElementCount === 0) {
      tablesSignature = signature;
      tablesHost.replaceChildren(
        table({
          columns: [
            { key: "name", label: "数据表", mono: true },
            { key: "rows", label: "行数", align: "right", render: (row) => fmtInt(row.rows) },
            {
              key: "mb",
              label: "占用",
              align: "right",
              render: (row) => `${fmtFloat(row.mb, 1)} MB`,
            },
          ],
          rows: tableRows,
          rowKey: (row) => row.name,
          dense: true,
          ariaLabel: "SQLite 数据表占用",
          empty: "当前场景没有 SQLite 数据表",
        }),
      );
    }
    updateStorageAlert();
  }

  function updateStorageAlert() {
    if (!storageAlertRef) return;
    const freeMb = quota ? Number(quota.disk_free_mb) : null;
    const degraded = Boolean(
      (quota && quota.history_degraded) ||
      (health && (health.storage_degraded || health.history_degraded)) ||
      (Number.isFinite(freeMb) && freeMb < 20),
    );
    const signature = degraded ? `degraded:${Number.isFinite(freeMb) ? Math.round(freeMb) : "?"}` : "";
    if (signature === storageAlertSignature) return;
    storageAlertSignature = signature;
    if (!degraded) {
      storageAlertRef.hidden = true;
      storageAlertRef.replaceChildren();
      return;
    }
    storageAlertRef.hidden = false;
    storageAlertRef.dataset.tone = "danger";
    storageAlertRef.style.color = "var(--godesk-danger)";
    storageAlertRef.replaceChildren(
      fixedIcon("alert-triangle", 15),
      el(
        "span",
        { class: "el-settings-alert-text" },
        `存储配额告警：历史写入已暂停${Number.isFinite(freeMb) ? `，磁盘仅剩 ${fmtNumber(freeMb, 0)} MB` : ""}；配额修改仅写入草稿，发布与控制请求可能返回 503 STORAGE_UNAVAILABLE。`,
      ),
    );
  }

  /* --------------------------- 配置导入导出 --------------------------- */

  function buildConfigSection() {
    const meta = SETTINGS_SECTIONS[2];
    const { node, body } = createSectionNode(
      meta,
      "导出当前草稿、预览并导入外部配置包；导入不会直接生效。",
    );

    draftBadgeHost = el("span", { class: "el-hstack el-gap-6" });
    draftMetaRef = el("span", { class: "el-settings-hint el-mono" }, "—");
    const draftStrip = el(
      "div",
      { class: "el-hstack el-wrap el-gap-8 el-settings-draft-strip", testId: "settings-draft-status" },
      draftBadgeHost,
      draftMetaRef,
    );

    redactCheckbox = checkbox(
      "脱敏密码 / Token（***）",
      true,
      () => updateExportStatus(),
      { testId: "export-redact", className: "el-settings-redact" },
    );
    exportBtn = button("导出 JSON", {
      variant: "secondary",
      icon: "download",
      testId: "export-config",
      onClick: () => void handleExport(),
    });
    exportStatusRef = el("div", {
      class: "el-settings-hint",
      testId: "export-status",
      role: "status",
      ariaLive: "polite",
    });
    updateExportStatus();

    const exportRow = el(
      "div",
      { class: "el-settings-row" },
      el(
        "div",
        { class: "el-settings-label" },
        el("div", { class: "el-settings-name" }, "导出配置 JSON"),
        el(
          "div",
          { class: "el-settings-hint" },
          "导出当前配置草稿（含未发布修改）。勾选脱敏后，密码、Token 等敏感字段输出为 ***。",
        ),
      ),
      el(
        "div",
        { class: "el-vstack el-gap-6 el-settings-export-control" },
        el(
          "div",
          { class: "el-hstack el-wrap el-gap-8" },
          redactCheckbox,
          exportBtn,
        ),
        exportStatusRef,
      ),
    );

    importTextarea = textarea({
      testId: "import-json",
      rows: 6,
      mono: true,
      ariaLabel: "导入配置到草稿 JSON",
      placeholder: '粘贴配置 JSON，例如 { "schema_version": 1, "channels": [], "devices": [] }',
      className: "el-settings-import-json",
    });
    importTextarea.style.width = "100%";
    importTextarea.style.minHeight = "112px";
    importTextarea.addEventListener("input", () => {
      pendingImport = null;
      customConfirmDisabled();
      importPreviewHost.hidden = false;
      importPreviewHost.replaceChildren(
        el("div", { class: "el-settings-hint" }, "内容已变更，请重新点击「解析预览」。"),
      );
    });

    importFileInput = el("input", {
      type: "file",
      accept: ".json,application/json",
      hidden: true,
      testId: "import-file",
    });
    importFileInput.addEventListener("change", () => void handleFileSelection());

    importParseBtn = button("解析预览", {
      variant: "secondary",
      icon: "scan",
      testId: "import-config",
      onClick: () => runImportPreview(),
    });
    importFileBtn = button("选择文件", {
      variant: "ghost",
      icon: "upload",
      testId: "import-file-button",
      onClick: () => {
        if (importFileInput) importFileInput.click();
      },
    });
    importConfirmBtn = button("确认导入草稿", {
      variant: "primary",
      icon: "upload",
      testId: "import-confirm",
      disabled: true,
      onClick: () => void confirmImport(),
    });

    importPreviewHost = el("div", {
      class: "el-settings-import-preview",
      testId: "import-preview",
      "aria-live": "polite",
      style: {
        padding: "8px",
        border: "1px solid var(--godesk-divider)",
        borderRadius: "var(--el-radius-control)",
        background: "var(--godesk-subtle)",
      },
    });
    importPreviewHost.append(
      el("div", { class: "el-settings-hint" }, "解析后将在此显示通道、设备与模板数量；确认后才写入草稿。"),
    );

    const importActions = el(
      "div",
      { class: "el-hstack el-wrap el-gap-8 el-settings-import-actions" },
      importParseBtn,
      importFileBtn,
      importFileInput,
      importConfirmBtn,
    );

    const importBlock = el(
      "div",
      {
        class: "el-settings-import-block",
        style: { display: "grid", gap: "8px", minWidth: "0" },
      },
      el(
        "div",
        { class: "el-settings-label" },
        el("div", { class: "el-settings-name" }, "导入配置到草稿"),
        el(
          "div",
          { class: "el-settings-hint" },
          "可粘贴 JSON 或读取本地 .json 文件；导入前先本地解析预览，确认后调用 dataClient.config.importBundle。",
        ),
      ),
      importTextarea,
      importActions,
      importPreviewHost,
      el(
        "div",
        { class: "el-settings-hint", testId: "import-note" },
        "导入仅写入配置草稿，不会立即生效；需在变更与校验中校验、生成 Diff 并发布后才会应用。",
      ),
    );

    const historyRow = el(
      "div",
      { class: "el-settings-row" },
      el(
        "div",
        { class: "el-settings-label" },
        el("div", { class: "el-settings-name" }, "版本历史与回滚"),
        el(
          "div",
          { class: "el-settings-hint" },
          "查看版本时间线、Diff、回滚历史版本，或模拟外部发布的 409 冲突。",
        ),
      ),
      el(
        "div",
        { class: "el-settings-control" },
        button("打开版本历史", {
          variant: "secondary",
          icon: "history",
          testId: "settings-open-history",
          onClick: () => {
            try {
              if (typeof ctx.openDraftDrawer === "function") ctx.openDraftDrawer("history");
            } catch (error) {
              console.warn("[settings] 打开版本历史失败", error);
            }
          },
        }),
      ),
    );

    body.append(
      el(
        "div",
        { class: "el-vstack el-gap-8" },
        draftStrip,
        exportRow,
        el("div", { class: "el-divider" }),
        importBlock,
        el("div", { class: "el-divider" }),
        historyRow,
      ),
    );

    sectionNodes.set(meta.id, node);
    orderedSections.push({ id: meta.id, node });
    return node;
  }

  function updateExportStatus() {
    if (!exportStatusRef || !redactCheckbox) return;
    const redact = Boolean(redactCheckbox.input.checked);
    exportStatusRef.textContent = redact
      ? "导出时将把密码、Token 等敏感字段替换为 ***。"
      : "导出将包含明文敏感字段，仅在可信环境中使用。";
    exportStatusRef.dataset.tone = redact ? "neutral" : "warning";
    exportStatusRef.style.color = redact ? "" : "var(--godesk-warning)";
  }

  function updateConfigUi() {
    if (!built || !draftBadgeHost) return;
    if (!configStatus) {
      draftBadgeHost.replaceChildren(badge("草稿状态未知", "neutral"));
      draftMetaRef.textContent = "—";
      updateDraftMarkers();
      return;
    }
    const dirtyCount = Number(configStatus.changed_count) || 0;
    let badgeNode;
    if (configStatus.conflict) {
      badgeNode = badge("草稿冲突 · 需合并", "danger", { icon: "alert-triangle" });
    } else if (configStatus.dirty || dirtyCount > 0) {
      badgeNode = badge(`草稿未发布 · ${dirtyCount} 项变更`, "warning", { icon: "edit" });
    } else {
      badgeNode = badge(
        `配置已同步 · Rev #${configStatus.active_revision === undefined ? "—" : configStatus.active_revision}`,
        "success",
        { icon: "check-circle" },
      );
    }
    draftBadgeHost.replaceChildren(badgeNode);
    const active = configStatus.active_revision === undefined ? "—" : configStatus.active_revision;
    const base = configStatus.base_revision === undefined ? "—" : configStatus.base_revision;
    const validated = configStatus.last_validated_at
      ? `上次校验 ${fmtRelative(configStatus.last_validated_at)}`
      : "尚未校验";
    draftMetaRef.textContent = `active #${active} · base #${base} · ${validated}`;
    updateDraftMarkers();
  }

  function updateDraftMarkers() {
    for (const spec of FIELD_SPECS) updateFieldStatus(spec);
    updateSaveState();
  }

  async function loadConfigStatus() {
    if (!client || !client.config || destroyed) return;
    const seq = ++statusSeq;
    try {
      const next = await client.config.getStatus();
      if (destroyed || seq !== statusSeq) return;
      configStatus = next || null;
      updateConfigUi();
    } catch (error) {
      if (destroyed || seq !== statusSeq) return;
      console.warn("[settings] 草稿状态刷新失败：" + describeErrorText(error));
      configStatus = null;
      updateConfigUi();
    }
  }

  async function handleExport() {
    if (exportBusy || destroyed || !client || !client.config) return;
    exportBusy = true;
    setBusy(exportBtn, true);
    const redact = Boolean(redactCheckbox && redactCheckbox.input.checked);
    try {
      const result = await client.config.exportBundle(redact);
      if (destroyed) return;
      const json = result && typeof result.json === "string" ? result.json : "";
      if (json === "") throw new Error("导出结果为空");
      const filename = `edgelink-config-draft-${fileTimestamp()}${redact ? "-redacted" : ""}.json`;
      const downloaded = downloadJsonFile(json, filename);
      const bytes = typeof Blob === "function" ? new Blob([json]).size : json.length;
      if (downloaded) {
        exportStatusRef.textContent = `已导出 ${fmtBytes(bytes)} · ${filename}`;
        exportStatusRef.dataset.tone = "success";
        exportStatusRef.style.color = "var(--godesk-success)";
        notify(`配置 JSON 已导出${redact ? "（敏感字段已脱敏）" : ""}`, { tone: "success" });
      } else {
        exportStatusRef.textContent = "浏览器未能启动下载，请检查下载权限。";
        exportStatusRef.style.color = "var(--godesk-danger)";
        notify("导出失败：浏览器未启动下载", { tone: "danger" });
      }
    } catch (error) {
      if (destroyed) return;
      const message = describeErrorText(error);
      console.warn("[settings] 导出配置失败：" + message);
      exportStatusRef.textContent = `导出失败：${message}`;
      exportStatusRef.style.color = "var(--godesk-danger)";
      notify(`导出配置失败：${message}`, { tone: "danger" });
    } finally {
      exportBusy = false;
      if (!destroyed && exportBtn) setBusy(exportBtn, false);
    }
  }

  function customConfirmDisabled() {
    if (!importConfirmBtn) return;
    importConfirmBtn.disabled = importing || isCoreOffline() || !pendingImport;
  }

  function runImportPreview() {
    if (!importTextarea || !importPreviewHost) return;
    const parsed = parseBundlePreview(importTextarea.value);
    if (!parsed.ok) {
      pendingImport = null;
      customConfirmDisabled();
      importPreviewHost.replaceChildren(
        el(
          "div",
          {
            class: "el-settings-inline-alert",
            testId: "import-preview-error",
            role: "alert",
            style: { ...ALERT_BOX_STYLE, color: "var(--godesk-danger)" },
          },
          fixedIcon("alert-circle", 15),
          el("span", { class: "el-settings-alert-text" }, parsed.error),
        ),
      );
      return;
    }
    pendingImport = { text: importTextarea.value, summary: parsed.summary };
    customConfirmDisabled();
    importPreviewHost.replaceChildren(
      el(
        "div",
        { class: "el-hstack el-gap-6 el-settings-import-preview-head" },
        fixedIcon("check-circle", 15),
        el("span", null, "本地解析通过"),
      ),
      kvList(
        [
          { label: "schema_version", value: parsed.summary.schema_version, mono: true },
          { label: "revision", value: parsed.summary.revision, mono: true },
          { label: "节点 ID", value: parsed.summary.node_id, mono: true },
          { label: "通道", value: fmtInt(parsed.summary.channels) },
          { label: "设备", value: fmtInt(parsed.summary.devices) },
          { label: "模板", value: fmtInt(parsed.summary.templates) },
          {
            label: "规则 / 脚本",
            value: `${fmtInt(parsed.summary.rules)} / ${fmtInt(parsed.summary.scripts)}`,
          },
          {
            label: "转发目标 / 从站映射",
            value: `${fmtInt(parsed.summary.forward_targets)} / ${fmtInt(parsed.summary.modbus_mappings)}`,
          },
        ],
        { testId: "import-summary" },
      ),
      el(
        "div",
        { class: "el-settings-hint" },
        "确认后将覆盖草稿中的同名配置并写入 system.* 设置；不会立即改变运行中版本。",
      ),
    );
  }

  async function handleFileSelection() {
    if (!importFileInput) return;
    const file = importFileInput.files && importFileInput.files[0];
    if (!file) return;
    try {
      const text = await readFileText(file);
      if (destroyed || !importTextarea) return;
      importTextarea.value = text;
      runImportPreview();
      if (pendingImport) {
        importPreviewHost.prepend(
          el("div", { class: "el-settings-hint" }, `已读取文件：${file.name}`),
        );
      }
    } catch (error) {
      if (destroyed) return;
      const message = describeErrorText(error);
      console.warn("[settings] 读取配置文件失败：" + message);
      notify(`读取文件失败：${message}`, { tone: "danger" });
    } finally {
      importFileInput.value = "";
    }
  }

  async function confirmImport() {
    if (!pendingImport || destroyed || !client || !client.config) return;
    if (isCoreOffline()) {
      notify("核心离线：无法导入配置草稿", { tone: "danger" });
      return;
    }
    if (hasLocalChanges() && typeof ctx.confirm === "function") {
      let proceed = false;
      try {
        proceed = await ctx.confirm({
          title: "覆盖未保存的设置修改",
          message: "导入会刷新系统设置字段，当前未保存的修改将被覆盖。是否继续？",
          confirmLabel: "继续导入",
          danger: true,
        });
      } catch (error) {
        console.warn("[settings] 导入确认框失败", error);
        return;
      }
      if (!proceed || destroyed) return;
    }
    const pending = pendingImport;
    importing = true;
    setBusy(importConfirmBtn, true);
    try {
      const result = await client.config.importBundle(pending.text);
      if (destroyed) return;
      const summary = result && result.summary ? result.summary : {};
      const valid = summary.valid !== false;
      pendingImport = null;
      importPreviewHost.append(
        el(
          "div",
          { class: "el-hstack el-wrap el-gap-6 el-settings-import-result" },
          badge(valid ? "已写入草稿 · 校验通过" : "已写入草稿 · 存在校验错误", valid ? "success" : "danger", {
            icon: valid ? "check-circle" : "alert-triangle",
          }),
          el(
            "span",
            { class: "el-settings-hint" },
            `通道 ${fmtInt(summary.channels)} · 设备 ${fmtInt(summary.devices)} · 模板 ${fmtInt(summary.templates)} · 错误 ${fmtInt(summary.errors)} · 警告 ${fmtInt(summary.warnings)}`,
          ),
        ),
      );
      notify(
        valid
          ? "配置已导入草稿（未发布）"
          : `配置已导入草稿，但存在 ${fmtInt(summary.errors)} 项校验错误`,
        { tone: valid ? "success" : "warning" },
      );
      await Promise.allSettled([reloadSettingsFromDraft(), loadConfigStatus()]);
      if (!destroyed) refreshShell();
    } catch (error) {
      if (destroyed) return;
      const message = describeErrorText(error);
      console.warn("[settings] 导入配置失败：" + message);
      notify(`导入配置失败：${message}`, { tone: "danger" });
    } finally {
      importing = false;
      if (!destroyed) {
        setBusy(importConfirmBtn, false);
        customConfirmDisabled();
      }
    }
  }

  async function reloadSettingsFromDraft() {
    if (!client || !client.system || destroyed) return;
    try {
      const next = await client.system.getSettings();
      if (destroyed || !next) return;
      settingsData = next;
      applySettingsToFields(next, true);
    } catch (error) {
      console.warn("[settings] 重新加载系统设置失败：" + describeErrorText(error));
    }
  }

  /* ----------------------------- 外观与模拟 ----------------------------- */

  function buildAppearanceSection() {
    const meta = SETTINGS_SECTIONS[3];
    const { node, body } = createSectionNode(
      meta,
      "主题、强调色与第一阶段 Mock 场景；外观实时生效，场景切换会重置模拟数据。",
    );

    const themeOptions = THEME_OPTIONS.map((option) => ({
      value: option.id,
      label: option.label,
      testId: `theme-${option.id}`,
    }));
    themeSwitch = segmented(
      themeOptions,
      appearance.themePreference,
      (value) => {
        if (destroyed) return;
        const next = setThemePreference(value);
        syncAppearanceUi(next);
      },
      { testId: "settings-theme", ariaLabel: "主题偏好" },
    );

    const accentWrap = el("div", {
      class: "el-hstack el-wrap el-gap-8 el-settings-accent",
      testId: "settings-accent",
      role: "group",
      "aria-label": "强调色",
    });
    for (const option of ACCENT_OPTIONS) {
      const accentButton = el(
        "button",
        {
          class: "el-btn el-btn--ghost el-btn--sm el-settings-accent-option",
          type: "button",
          testId: `accent-${option.id}`,
          "aria-label": `强调色：${option.label}`,
          "aria-pressed": "false",
          title: option.label,
        },
        el("span", {
          class: "el-accent-dot",
          "aria-hidden": "true",
          data: { accent: option.id },
        }),
        el("span", { class: "el-btn-label el-settings-accent-label" }, option.label),
      );
      accentButton.addEventListener("click", () => {
        if (destroyed) return;
        const next = setAccentPreference(option.id);
        syncAppearanceUi(next);
      });
      accentButtons.set(option.id, accentButton);
      accentWrap.append(accentButton);
    }

    appearanceSyncHost = el("span", { class: "el-hstack el-gap-6" });
    appearanceStatusRef = el("span", {
      class: "el-settings-hint",
      testId: "appearance-status",
      role: "status",
      ariaLive: "polite",
    }, "—");

    const themeRow = el(
      "div",
      { class: "el-settings-row" },
      el(
        "div",
        { class: "el-settings-label" },
        el("div", { class: "el-settings-name" }, "主题偏好"),
        el("div", { class: "el-settings-hint" }, "跟随系统时响应 prefers-color-scheme；手动选择会记住在 localStorage。"),
      ),
      el("div", { class: "el-settings-control" }, themeSwitch),
    );

    const accentRow = el(
      "div",
      { class: "el-settings-row" },
      el(
        "div",
        { class: "el-settings-label" },
        el("div", { class: "el-settings-name" }, "强调色"),
        el("div", { class: "el-settings-hint" }, "5 套 GoDesk 预设；仅影响强调色、焦点与关键曲线。"),
      ),
      el("div", { class: "el-settings-control" }, accentWrap),
    );

    const syncRow = el(
      "div",
      { class: "el-settings-row" },
      el(
        "div",
        { class: "el-settings-label" },
        el("div", { class: "el-settings-name" }, "同源宿主同步"),
        el(
          "div",
          { class: "el-settings-hint" },
          "嵌入 GoDesk 同源宿主时跟随宿主的主题与强调色；独立打开时使用本地偏好。",
        ),
      ),
      el(
        "div",
        { class: "el-vstack el-gap-2 el-settings-appearance-status" },
        appearanceSyncHost,
        appearanceStatusRef,
      ),
    );

    scenarioStatusRef = el("span", {
      class: "el-settings-hint",
      testId: "settings-scenario-status",
      role: "status",
      ariaLive: "polite",
    }, "—");
    scenarioHost = el("div", {
      class: "el-grid-2 el-settings-scenario-list",
      testId: "settings-scenarios",
      role: "group",
      "aria-label": "Mock 场景切换",
    });

    const mockMode = !client || client.adapterKind === "mock";
    const scenarioBlock = mockMode
      ? el(
        "div",
        { class: "el-settings-scenario-block" },
        el(
          "div",
          { class: "el-hstack el-wrap el-gap-6 el-settings-subheading" },
          fixedIcon("sparkles", 14),
          el("span", null, "Mock 场景模拟"),
        ),
        el(
          "div",
          { class: "el-settings-hint" },
          "切换场景会重建 Mock 配置、运行态与草稿，并重新加载当前视图；用于验证正常、通信异常、核心离线、存储降级与空配置。",
        ),
        scenarioHost,
        scenarioStatusRef,
      )
      : el(
        "div",
        { class: "el-settings-hint", testId: "settings-realtime-note" },
        "实时模式：数据直接来自 EdgeLink Core，Mock 场景仅作为显式开发入口（?adapter=mock）。",
      );

    body.append(
      themeRow,
      accentRow,
      syncRow,
      el("div", { class: "el-divider" }),
      scenarioBlock,
    );

    renderScenarioOptions();
    syncAppearanceUi(appearance);
    sectionNodes.set(meta.id, node);
    orderedSections.push({ id: meta.id, node });
    return node;
  }

  function syncAppearanceUi(next) {
    appearance = next && typeof next === "object" ? next : getAppearance();
    if (themeSwitch) themeSwitch.select(appearance.themePreference, true);
    for (const [id, buttonNode] of accentButtons) {
      const active = id === appearance.accent;
      buttonNode.setAttribute("aria-pressed", active ? "true" : "false");
      buttonNode.classList.toggle("el-btn--pressed", active);
    }
    if (appearanceSyncHost) {
      appearanceSyncHost.replaceChildren(
        appearance.syncedFromHost
          ? badge("已同步 GoDesk 宿主", "success", { icon: "link" })
          : badge("独立运行 · 本地偏好", "neutral", { icon: "globe" }),
      );
    }
    if (appearanceStatusRef) {
      const resolved = THEME_RESOLVED_LABELS[appearance.resolvedTheme] || appearance.resolvedTheme || "—";
      const accent = ACCENT_LABELS[appearance.accent] || appearance.accent || "—";
      appearanceStatusRef.textContent = `当前生效：${resolved}主题 · ${accent}强调色 · 偏好 ${appearance.themePreference || "system"}`;
    }
  }

  function currentScenarioMeta(scenarioId) {
    const scenarios = client && Array.isArray(client.scenarios) ? client.scenarios : [];
    return scenarios.find((item) => item && item.id === scenarioId) || null;
  }

  function renderScenarioOptions() {
    if (!scenarioHost) return;
    const scenarios = client && Array.isArray(client.scenarios) ? client.scenarios : [];
    scenarioHost.replaceChildren();
    scenarioButtons.clear();
    if (scenarios.length === 0) {
      scenarioHost.append(
        el("div", { class: "el-settings-hint" }, "场景定义不可用，请刷新页面重试。"),
      );
      return;
    }
    for (const item of scenarios) {
      const active = item.id === scenario;
      const currentBadge = badge("当前场景", "accent", { icon: "check" });
      currentBadge.hidden = !active;
      const optionButton = el(
        "button",
        {
          class: `el-card el-settings-scenario-option${active ? " is-active" : ""}`,
          type: "button",
          testId: `settings-scenario-${item.id}`,
          "aria-pressed": active ? "true" : "false",
          title: item.description || item.label,
          style: {
            textAlign: "start",
            display: "flex",
            flexDirection: "column",
            gap: "4px",
            cursor: "pointer",
          },
        },
        el(
          "span",
          { class: "el-hstack el-wrap el-gap-6 el-settings-scenario-name" },
          el("span", null, item.label || item.id),
          currentBadge,
        ),
        el(
          "span",
          { class: "el-settings-scenario-desc" },
          item.description || "—",
        ),
        el(
          "span",
          { class: "el-mono el-settings-scenario-id" },
          item.id === item.label ? item.id : `${item.id} · ${item.short || item.label || ""}`,
        ),
      );
      if (active) {
        optionButton.style.borderColor = "var(--godesk-accent)";
        optionButton.style.background = "var(--godesk-selected)";
      }
      optionButton.addEventListener("click", () => void changeScenario(item.id));
      scenarioButtons.set(item.id, { button: optionButton, currentBadge });
      scenarioHost.append(optionButton);
    }
    syncScenarioUi();
  }

  function syncScenarioUi() {
    for (const [id, entry] of scenarioButtons) {
      if (!entry || !entry.button) continue;
      const active = id === scenario;
      entry.button.setAttribute("aria-pressed", active ? "true" : "false");
      entry.button.classList.toggle("is-active", active);
      entry.button.style.borderColor = active ? "var(--godesk-accent)" : "";
      entry.button.style.background = active ? "var(--godesk-selected)" : "";
      if (entry.currentBadge) entry.currentBadge.hidden = !active;
    }
    if (scenarioStatusRef) {
      const meta = currentScenarioMeta(scenario);
      scenarioStatusRef.textContent = meta
        ? `当前场景：${meta.label} · ${meta.short || meta.id}`
        : scenario
          ? `当前场景：${scenario}`
          : "场景状态未知";
    }
  }

  function setScenarioButtonsDisabled(disabled) {
    for (const entry of scenarioButtons.values()) {
      if (entry && entry.button) entry.button.disabled = Boolean(disabled);
    }
  }

  async function changeScenario(id) {
    if (scenarioBusy || destroyed || !id || id === scenario) return;
    if (!client || !client.system) return;
    const meta = currentScenarioMeta(id);
    scenarioBusy = true;
    setScenarioButtonsDisabled(true);
    if (scenarioStatusRef) scenarioStatusRef.textContent = `正在切换到「${meta ? meta.label : id}」…`;
    try {
      if (typeof ctx.setScenario === "function") {
        await ctx.setScenario(id);
      } else {
        await client.system.setScenario(id);
      }
      if (destroyed) return;
      const confirmed = await client.system.getScenario();
      if (destroyed) return;
      if (typeof confirmed === "string") scenario = confirmed;
      syncScenarioUi();
      updateEmptyHint();
      notify(`模拟场景已切换为「${meta ? meta.label : id}」`, { tone: "success" });
    } catch (error) {
      if (destroyed) return;
      const message = describeErrorText(error);
      console.warn("[settings] 切换模拟场景失败：" + message);
      notify(`切换模拟场景失败：${message}`, { tone: "danger" });
      if (scenarioStatusRef) scenarioStatusRef.textContent = `切换失败：${message}`;
    } finally {
      scenarioBusy = false;
      if (!destroyed) setScenarioButtonsDisabled(false);
    }
  }

  function updateEmptyHint() {
    if (!emptyHintRef) return;
    emptyHintRef.hidden = scenario !== "empty";
  }

  /* ------------------------------ 生命周期 ------------------------------ */

  if (client && typeof client.on === "function") {
    try {
      unsubscribes.push(
        client.on("health", (payload) => {
          if (destroyed || !payload) return;
          health = payload;
          updateServiceUi();
          updateStorageAlert();
        }),
      );
    } catch (error) {
      console.warn("[settings] health 订阅失败", error);
    }
    try {
      unsubscribes.push(
        client.on("draft", () => {
          if (destroyed || draftTimer) return;
          draftTimer = setTimeout(() => {
            draftTimer = 0;
            if (!destroyed) void loadConfigStatus();
          }, DRAFT_REFRESH_DELAY_MS);
        }),
      );
    } catch (error) {
      console.warn("[settings] draft 订阅失败", error);
    }
    try {
      unsubscribes.push(
        client.on("scenario", (payload) => {
          if (destroyed) return;
          const id = payload && (payload.scenario || payload.id);
          if (typeof id === "string" && id !== "") scenario = id;
          syncScenarioUi();
          updateEmptyHint();
        }),
      );
    } catch (error) {
      console.warn("[settings] scenario 订阅失败", error);
    }
  }

  try {
    appearanceUnsub = subscribeAppearance(() => {
      if (!destroyed) syncAppearanceUi(getAppearance());
    });
  } catch (error) {
    console.warn("[settings] 外观订阅失败", error);
  }

  if (typeof ctx.onLayout === "function") {
    try {
      layoutUnsub = ctx.onLayout((nextBreakpoint) => {
        if (destroyed) return;
        breakpoint = nextBreakpoint || breakpoint;
        view.dataset.bp = breakpoint;
        if (layoutRef) layoutRef.dataset.bp = breakpoint;
      });
    } catch (error) {
      console.warn("[settings] 布局订阅失败", error);
    }
  }

  void loadAll({ initial: true });

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (draftTimer) {
        clearTimeout(draftTimer);
        draftTimer = 0;
      }
      if (queuedTimer) {
        clearTimeout(queuedTimer);
        queuedTimer = 0;
      }
      if (scrollRaf) {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
      }
      if (scrollSpyTimer) {
        clearTimeout(scrollSpyTimer);
        scrollSpyTimer = 0;
      }
      if (initialScrollRaf) {
        cancelAnimationFrame(initialScrollRaf);
        initialScrollRaf = 0;
      }
      if (contentRef) contentRef.removeEventListener("scroll", onContentScroll);
      if (appearanceUnsub) {
        try {
          appearanceUnsub();
        } catch (error) {
          console.warn("[settings] 外观订阅清理失败", error);
        }
        appearanceUnsub = null;
      }
      if (layoutUnsub) {
        try {
          layoutUnsub();
        } catch (error) {
          console.warn("[settings] 布局订阅清理失败", error);
        }
        layoutUnsub = null;
      }
      for (const unsubscribe of unsubscribes) {
        try {
          if (typeof unsubscribe === "function") unsubscribe();
        } catch (error) {
          console.warn("[settings] 数据订阅清理失败", error);
        }
      }
      unsubscribes.length = 0;
      fieldStates.clear();
      sectionNodes.clear();
      orderedSections.length = 0;
      navButtons.clear();
      accentButtons.clear();
      scenarioButtons.clear();
    },
  };
}
