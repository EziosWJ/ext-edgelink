/**
 * web/views/rules.js — 规则编排（基础 JSON 规则 + 内置 Lua 脚本）。
 *
 * 页面由三段组成：
 * 1. 双页签：rule-tab-json / rule-tab-scripts，共用搜索、作用域筛选；
 * 2. JSON 规则列表 + 详情：规则行可选中，详情用 components.astTree 渲染嵌套条件树，
 *    启用开关与 cooldown_ms 编辑通过 dataClient.rules.updateRule 写入草稿；
 * 3. Lua 脚本列表 + 详情：触发器、监听测点、沙箱限额 chips、触发/丢弃/错误计数、
 *    可复制的代码块（codeBlock）。
 *
 * 响应式：lg/xl 双栏（列表 + 右侧详情），md/sm 单栏顺序查看（列表在上、详情在下，
 * 详情内提供“返回列表”）。所有布局重排由 ctx.getBreakpoint()/onLayout 驱动，
 * 不依赖 window.innerWidth。数据事件（draft/health/scenario）合并刷新，
 * 刷新时保留选中、筛选与表格横向滚动位置；destroy() 清理全部订阅与定时器。
 */

import {
  el,
  icon,
  iconButton,
  button,
  badge,
  tabs,
  toolbarGroup,
  spacer,
  searchInput,
  select,
  input,
  toggle,
  kvList,
  section,
  table,
  emptyState,
  loadingState,
  errorState,
  setBusy,
  codeBlock,
  astTree,
} from "../components.js";
import {
  fmtInt,
  fmtDuration,
  fmtRelative,
  fmtTime,
  fmtDateTime,
  fmtValue,
} from "../format.js";

/* -------------------------------------------------------------------------- */
/* 展示映射                                                                    */
/* -------------------------------------------------------------------------- */

const RULE_TYPE_META = {
  conditional_task: {
    label: "条件采集",
    icon: "filter",
    tone: "info",
    description: "条件成立时启用目标采集任务，条件不成立时恢复任务默认节奏；用于按需加密采集。",
  },
  event_task: {
    label: "边沿触发",
    icon: "zap",
    tone: "info",
    description: "检测到上升沿/下降沿等事件时触发一次目标任务的立即采集，不做周期轮询。",
  },
  set_virtual_point: {
    label: "虚拟点写入",
    icon: "sparkles",
    tone: "neutral",
    description: "条件成立时向目标虚拟测点写入指定值，供转发映射、从站映射与后续联动复用。",
  },
  trigger_control: {
    label: "联动控制",
    icon: "play",
    tone: "info",
    description: "条件成立时通过控制引擎触发目标控制模板；受冷却时间与幂等键保护，避免动作风暴。",
  },
};

const RULE_TYPE_ORDER = ["conditional_task", "event_task", "set_virtual_point", "trigger_control"];

const TRIGGER_META = {
  on_point_change: {
    label: "测点变化",
    icon: "activity",
    tone: "info",
    description: "监听指定测点的值变化；每次变化将事件投递到 Lua 沙箱队列，受队列深度与限流保护。",
  },
  on_interval: {
    label: "周期触发",
    icon: "clock",
    tone: "neutral",
    description: "按固定周期触发脚本；执行超时会被中断，不会阻塞采集与转发线程。",
  },
  on_control: {
    label: "控制编排",
    icon: "play",
    tone: "info",
    description: "作为控制编排脚本，在控制请求执行前后运行；可读取测点快照并提交控制。",
  },
};

const TRIGGER_ORDER = ["on_point_change", "on_interval", "on_control"];

const OP_LABELS = {
  and: "and · 全部满足",
  or: "or · 任一满足",
  not: "not · 取反",
  eq: "eq · 等于",
  ne: "ne · 不等于",
  gt: "gt · 大于",
  gte: "gte · 大于等于",
  lt: "lt · 小于",
  lte: "lte · 小于等于",
  changed: "changed · 值变化",
  rising_edge: "rising_edge · 上升沿",
  falling_edge: "falling_edge · 下降沿",
  quality_is: "quality_is · 质量匹配",
  allow_non_good: "allow_non_good · 允许非良好质量",
};

const COMPARE_TEXT = {
  eq: "=",
  ne: "≠",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
};

const SANDBOX_LIMITS = {
  timeout_ms: 200,
  call_stack: 64,
  queue: 32,
  rate_per_sec: 10,
};

const VALID_SCOPES = new Set(["all", "global", "template"]);
const VALID_TYPES = new Set(["all", ...RULE_TYPE_ORDER]);
const VALID_MODES = new Set(["all", ...TRIGGER_ORDER]);
const COOLDOWN_MAX_MS = 3600000;

/* -------------------------------------------------------------------------- */
/* 本地小工具                                                                  */
/* -------------------------------------------------------------------------- */

function num(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function ruleTypeMeta(type) {
  return RULE_TYPE_META[type] || { label: type || "未知动作", icon: "help-circle", tone: "neutral", description: "未知规则动作类型。" };
}

function triggerMeta(mode) {
  return TRIGGER_META[mode] || { label: mode || "未知触发", icon: "help-circle", tone: "neutral", description: "未知脚本触发器。" };
}

function opOf(node) {
  if (!node || typeof node !== "object") return "";
  const raw = node.op !== undefined ? node.op : node.operator !== undefined ? node.operator : node.type;
  return raw === undefined || raw === null ? "" : String(raw).toLowerCase();
}

function pointOf(node) {
  if (!node || typeof node !== "object") return "";
  const raw = node.point !== undefined
    ? node.point
    : node.point_id !== undefined
      ? node.point_id
      : node.path !== undefined
        ? node.path
        : node.point_key !== undefined
          ? node.point_key
          : node.name;
  return raw === undefined || raw === null ? "" : String(raw);
}

function childNodes(node) {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node.children)) return node.children;
  if (Array.isArray(node.nodes)) return node.nodes;
  if (Array.isArray(node.args)) return node.args;
  if (Array.isArray(node.conditions)) return node.conditions;
  if (node.child && typeof node.child === "object") return [node.child];
  return [];
}

function isLogicNode(node) {
  const op = opOf(node);
  return op === "and" || op === "or" || op === "not";
}

function astValueText(value) {
  if (value === null) return "null";
  if (value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number" && !Number.isFinite(value)) return "—";
  return String(value);
}

/** 一行 AST 摘要：用于列表“条件摘要”列与详情标题。 */
function summarizeNode(node) {
  if (!node || typeof node !== "object") return "—";
  const op = opOf(node);
  const children = childNodes(node);

  if (op === "and" || op === "or") {
    if (children.length === 0) return op;
    return children
      .map((child) => {
        const summary = summarizeNode(child);
        return isLogicNode(child) ? `(${summary})` : summary;
      })
      .join(op === "and" ? " 且 " : " 或 ");
  }
  if (op === "not") {
    if (children.length === 0) return "not (—)";
    const child = children[0];
    const summary = summarizeNode(child);
    return isLogicNode(child) ? `非 (${summary})` : `非 ${summary}`;
  }
  if (children.length > 0) {
    return `${op || "条件组"}(${children.map(summarizeNode).join("，")})`;
  }

  const point = pointOf(node) || "?";
  const value = node.value;
  if (op === "changed") return `${point} 发生变化`;
  if (op === "rising_edge") return `${point} 上升沿`;
  if (op === "falling_edge") return `${point} 下降沿`;
  if (op === "quality_is") return `${point} 质量 = ${astValueText(value)}`;
  if (op === "allow_non_good") return `${point} 允许非良好质量`;
  if (COMPARE_TEXT[op]) {
    const suffix = node.allow_non_good === true ? "（允许非良好）" : "";
    return `${point} ${COMPARE_TEXT[op]} ${astValueText(value)}${suffix}`;
  }
  const tail = value === undefined ? "" : ` ${astValueText(value)}`;
  const suffix = node.allow_non_good === true ? "（允许非良好）" : "";
  return `${point}${op ? ` ${op}` : ""}${tail}${suffix}`;
}

function astSummary(node) {
  const text = summarizeNode(node);
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

function astBranchNode(type, children) {
  // astTree 会把数组字段渲染成额外的 “children [n]” 层级；
  // 用编号对象字段承载子节点可让条件树直接展开为算子 → 叶子。
  const node = { type };
  children.forEach((child, index) => {
    node[`child_${index + 1}`] = child;
  });
  return node;
}

/**
 * 将原始 AST 转换为 astTree 友好的展示树。
 * astTree 用 type 作为节点标题，name/value/text 作为叶子明细；
 * 因此每个叶子显式携带 point、value 与 allow_non_good。
 */
function astDisplayTree(node) {
  if (!node || typeof node !== "object") {
    return { type: "值", name: astValueText(node) };
  }
  const op = opOf(node);
  const children = childNodes(node);

  if (op === "and" || op === "or") {
    return astBranchNode(
      OP_LABELS[op],
      children.length > 0 ? children.map(astDisplayTree) : [{ type: "（无子条件）" }],
    );
  }
  if (op === "not") {
    return astBranchNode(
      OP_LABELS.not,
      children.length > 0 ? children.map(astDisplayTree) : [{ type: "（无子条件）" }],
    );
  }
  if (children.length > 0) {
    return astBranchNode(
      OP_LABELS[op] || op || "条件组",
      children.map(astDisplayTree),
    );
  }

  const display = { type: OP_LABELS[op] || op || "条件" };
  const point = pointOf(node);
  if (point) display.name = `point=${point}`;
  if (node.value !== undefined) display.value = `value=${astValueText(node.value)}`;
  const details = [];
  if (node.quality !== undefined && node.value === undefined) {
    details.push(`quality=${astValueText(node.quality)}`);
  }
  if (
    node.allow_non_good !== undefined ||
    op === "eq" ||
    op === "ne" ||
    op === "gt" ||
    op === "gte" ||
    op === "lt" ||
    op === "lte" ||
    op === "quality_is"
  ) {
    details.push(`allow_non_good=${node.allow_non_good === true ? "true" : "false"}`);
  }
  if (details.length > 0) display.text = details.join(" · ");
  return display;
}

function hashFor(name, query) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return `#/${name}${text ? `?${text}` : ""}`;
}

function scopeValue(rule, linkTestId, compact) {
  if (rule.scope !== "template") {
    return badge("全局", "neutral", { icon: "globe", title: "全局跨设备联动规则" });
  }
  const templateName = rule.template_name || rule.scope_label || "模板派生";
  if (compact) {
    return badge(templateName, "info", { icon: "layers", title: rule.scope_label || templateName });
  }
  if (rule.template_id) {
    return el(
      "span",
      { class: "el-hstack el-wrap el-gap-4 el-rules-scope" },
      badge("模板派生", "info", { icon: "layers", title: rule.scope_label || templateName }),
      linkButton(templateName, hashFor("templates", { id: rule.template_id }), linkTestId),
      rule.template_version
        ? el("span", { class: "el-caption el-muted el-mono" }, `v${rule.template_version}`)
        : null,
    );
  }
  return badge(templateName, "info", { icon: "layers" });
}

function typeValue(type) {
  const meta = ruleTypeMeta(type);
  return el(
    "span",
    { class: "el-hstack el-wrap el-gap-4 el-rules-type" },
    badge(meta.label, meta.tone, { icon: meta.icon }),
    el("span", { class: "el-caption el-muted el-mono" }, type || "—"),
  );
}

function triggerValue(mode) {
  const meta = triggerMeta(mode);
  return el(
    "span",
    { class: "el-hstack el-wrap el-gap-4 el-rules-trigger-mode" },
    badge(meta.label, meta.tone, { icon: meta.icon }),
    el("span", { class: "el-caption el-muted el-mono" }, mode || "—"),
  );
}

function linkButton(label, hash, testId) {
  if (!hash) return el("span", { class: "el-mono" }, label);
  return el(
    "a",
    { class: "el-btn el-btn--ghost el-btn--sm", href: hash, testId, title: `跳转至 ${label}` },
    icon("arrow-up-right", 14),
    el("span", { class: "el-btn-label" }, label),
  );
}

function limitChips(limits, className) {
  const source = limits && typeof limits === "object" ? limits : {};
  const values = [
    { label: `执行 ${fmtInt(num(source.timeout_ms, SANDBOX_LIMITS.timeout_ms))}ms`, title: "单次脚本执行超时（毫秒）" },
    { label: `栈深 ${fmtInt(num(source.call_stack, SANDBOX_LIMITS.call_stack))}`, title: "Lua 调用栈深度上限" },
    { label: `队列 ${fmtInt(num(source.queue, SANDBOX_LIMITS.queue))}`, title: "事件队列最大长度" },
    { label: `限流 ${fmtInt(num(source.rate_per_sec, SANDBOX_LIMITS.rate_per_sec))}/s`, title: "每秒最多触发次数" },
  ];
  return el(
    "span",
    { class: `el-hstack el-wrap el-gap-4 el-rules-limits${className ? ` ${className}` : ""}` },
    ...values.map((entry) =>
      el("span", { class: "el-chip el-mono el-rules-limit-chip", title: entry.title }, entry.label),
    ),
  );
}

function counterBadges(script) {
  const counters = script && script.counters ? script.counters : {};
  const triggered = num(counters.triggered_total, 0);
  const dropped = num(counters.dropped_total, 0);
  const errors = num(counters.error_total, 0);
  return el(
    "span",
    { class: "el-hstack el-wrap el-gap-4 el-rules-counters" },
    badge(`触发 ${fmtInt(triggered)}`, "neutral", { icon: "activity", title: "累计触发次数" }),
    badge(`丢弃 ${fmtInt(dropped)}`, dropped > 0 ? "warning" : "neutral", { icon: "inbox", title: "因队列满或限流丢弃的事件数" }),
    badge(`错误 ${fmtInt(errors)}`, errors > 0 ? "danger" : "neutral", { icon: "alert-triangle", title: "脚本执行错误次数" }),
  );
}

function scriptPointList(script) {
  const trigger = script && script.trigger ? script.trigger : {};
  return listOf(trigger.points).map((point) => String(point));
}

function listenerSummary(script) {
  const trigger = script && script.trigger ? script.trigger : {};
  if (trigger.mode === "on_point_change") {
    const points = scriptPointList(script);
    if (points.length === 0) return "未绑定测点";
    return `${points.length} 个测点 · ${points[0]}${points.length > 1 ? ` +${points.length - 1}` : ""}`;
  }
  if (trigger.mode === "on_interval") {
    const interval = Number(trigger.interval_ms);
    return interval > 0 ? `每 ${fmtDuration(interval)}` : "未设置周期";
  }
  if (trigger.mode === "on_control") {
    return trigger.control_template_id ? String(trigger.control_template_id) : "未绑定控制模板";
  }
  return "—";
}

function listenerTitle(script) {
  const trigger = script && script.trigger ? script.trigger : {};
  if (trigger.mode === "on_point_change") {
    const points = scriptPointList(script);
    return points.length > 0 ? points.join("\n") : "未绑定测点";
  }
  if (trigger.mode === "on_interval") {
    return `周期 ${fmtInt(num(trigger.interval_ms, 0))} ms`;
  }
  if (trigger.mode === "on_control") {
    return trigger.control_template_id ? `控制模板 ${trigger.control_template_id}` : "未绑定控制模板";
  }
  return "";
}

function triggerPointsNode(script) {
  const points = scriptPointList(script);
  if (points.length === 0) {
    return el("div", { class: "el-muted el-caption" }, "未绑定监听测点");
  }
  return el(
    "div",
    { class: "el-hstack el-wrap el-gap-4 el-rules-trigger-points" },
    ...points.map((point) =>
      el("span", { class: "el-chip el-mono el-rules-trigger-point", title: point }, point),
    ),
  );
}

function scrollBehavior() {
  try {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    }
  } catch {
    /* 环境不支持 matchMedia 时直接跳转 */
  }
  return "auto";
}

/* -------------------------------------------------------------------------- */
/* mount                                                                       */
/* -------------------------------------------------------------------------- */

export function mount(root, ctx, route) {
  let destroyed = false;

  const client = ctx && ctx.dataClient ? ctx.dataClient : null;
  const routeQuery = (route && route.query) || (ctx && ctx.route && ctx.route.query) || {};

  const initialTab = routeQuery.tab === "scripts" ? "scripts" : "json";
  const initialScope = VALID_SCOPES.has(routeQuery.scope) && routeQuery.scope !== "all" ? routeQuery.scope : "all";
  const initialType = VALID_TYPES.has(routeQuery.type) && routeQuery.type !== "all" ? routeQuery.type : "all";
  const initialMode = VALID_MODES.has(routeQuery.mode) && routeQuery.mode !== "all" ? routeQuery.mode : "all";
  const initialId = routeQuery.id ? String(routeQuery.id) : null;

  const state = {
    rules: [],
    scripts: [],
    health: null,
    draftStatus: null,
    activeTab: initialTab,
    search: routeQuery.q ? String(routeQuery.q) : "",
    scope: initialScope,
    type: initialType,
    scriptMode: initialMode,
    selectedRuleId: initialTab === "json" ? initialId : null,
    selectedScriptId: initialTab === "scripts" ? initialId : null,
    readonly: false,
    storageDegraded: false,
    loaded: false,
    loading: false,
    queued: false,
    loadError: null,
    updatedAt: null,
    bp: typeof ctx.getBreakpoint === "function" ? ctx.getBreakpoint() || "xl" : "xl",
  };

  let refreshTimer = 0;
  let queryTimer = 0;
  let lastLocalWriteAt = 0;
  const savingRuleIds = new Set();

  let jsonTableWrap = null;

  const unsubscribes = [];
  let layoutUnsub = null;

  const notify = (message, options) => {
    if (typeof ctx.toast === "function") ctx.toast(message, options);
  };

  function go(hash) {
    if (!hash) return;
    if (typeof ctx.navigate === "function") {
      try {
        const result = ctx.navigate(hash);
        if (result && typeof result.catch === "function") {
          result.catch((error) => console.warn("[rules] 导航失败：" + (error && error.message ? error.message : error)));
        }
      } catch (error) {
        console.warn("[rules] 导航失败：" + (error && error.message ? error.message : error));
      }
      return;
    }
    if (typeof window !== "undefined") window.location.hash = hash;
  }

  function openDraftDrawer(tab) {
    if (typeof ctx.openDraftDrawer !== "function") return;
    try {
      ctx.openDraftDrawer(tab || "issues");
    } catch (error) {
      console.warn("[rules] 打开草稿抽屉失败：" + (error && error.message ? error.message : error));
    }
  }

  /* ------------------------------ DOM 骨架 ------------------------------ */

  const view = el("div", { class: "el-view el-rules", data: { view: "rules" } });
  view.dataset.bp = state.bp;

  const statusText = el(
    "span",
    { class: "el-caption el-muted el-rules-updated", testId: "rule-updated" },
    "加载中…",
  );
  const refreshBtn = iconButton(
    "refresh-cw",
    "刷新规则与脚本",
    () => {
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = 0;
      }
      runLoad({ manual: true });
    },
    { size: "sm", testId: "rules-refresh" },
  );

  const toolbarEl = el(
    "div",
    { class: "el-view-toolbar el-rules-toolbar" },
    el(
      "div",
      { class: "el-view-heading" },
      el("h1", { class: "el-view-title", testId: "view-title" }, "规则编排"),
      el("span", { class: "el-view-subtitle" }, "跨设备联动 · 条件 AST · Lua 沙箱"),
    ),
    spacer(),
    statusText,
    refreshBtn,
  );

  const ruleTabCount = el("span", { class: "el-rules-tab-count" }, "—");
  const scriptTabCount = el("span", { class: "el-rules-tab-count" }, "—");

  const tabsEl = tabs(
    [
      {
        id: "json",
        label: "基础 JSON 规则",
        icon: "file-json",
        badge: ruleTabCount,
        testId: "rule-tab-json",
      },
      {
        id: "scripts",
        label: "内置 Lua 脚本",
        icon: "terminal",
        badge: scriptTabCount,
        testId: "rule-tab-scripts",
      },
    ],
    state.activeTab,
    (id) => handleTabChange(id),
    { ariaLabel: "规则视图切换" },
  );

  const searchField = searchInput({
    value: state.search,
    placeholder: "搜索规则 ID / 名称 / 条件…",
    ariaLabel: "搜索规则或脚本",
    testId: "rule-search",
    onInput: (value) => handleSearchInput(value),
  });
  searchField.style.width = "100%";

  const scopeSelect = select({
    options: [
      { value: "all", label: "全部作用域" },
      { value: "global", label: "全局" },
      { value: "template", label: "模板派生" },
    ],
    value: state.scope,
    onChange: (value) => {
      state.scope = VALID_SCOPES.has(value) ? value : "all";
      renderLists();
      syncFiltersUI();
      writeQuery();
    },
    testId: "rule-scope-filter",
    ariaLabel: "按作用域筛选",
  });
  scopeSelect.style.width = "8.5rem";

  const typeSelect = select({
    options: [
      { value: "all", label: "全部动作类型" },
      ...RULE_TYPE_ORDER.map((type) => ({ value: type, label: RULE_TYPE_META[type].label })),
    ],
    value: state.type,
    onChange: (value) => {
      state.type = VALID_TYPES.has(value) ? value : "all";
      renderLists();
      syncFiltersUI();
      writeQuery();
    },
    testId: "rule-type-filter",
    ariaLabel: "按动作类型筛选",
  });
  typeSelect.style.width = "9.375rem";

  const modeSelect = select({
    options: [
      { value: "all", label: "全部触发器" },
      ...TRIGGER_ORDER.map((mode) => ({ value: mode, label: TRIGGER_META[mode].label })),
    ],
    value: state.scriptMode,
    onChange: (value) => {
      state.scriptMode = VALID_MODES.has(value) ? value : "all";
      renderLists();
      syncFiltersUI();
      writeQuery();
    },
    testId: "script-mode-filter",
    ariaLabel: "按脚本触发器筛选",
  });
  modeSelect.style.width = "8.875rem";

  const typeFilterWrap = toolbarGroup("动作类型", typeSelect);
  const modeFilterWrap = toolbarGroup("触发器", modeSelect);

  const clearFiltersBtn = button("清除筛选", {
    variant: "ghost",
    size: "sm",
    icon: "x",
    testId: "rule-clear-filters",
    onClick: () => clearFilters(),
  });

  const draftChip = el("button", {
    class: "el-chip el-rules-draft-chip",
    type: "button",
    testId: "rule-draft-chip",
    hidden: true,
    onClick: () => openDraftDrawer("issues"),
  });

  const filterBar = el(
    "div",
    { class: "el-toolbar el-rules-filter-bar" },
    el(
      "div",
      { class: "el-rules-search", style: { flex: "1 1 13.75rem", maxWidth: "21.25rem", minWidth: "0" } },
      searchField,
    ),
    toolbarGroup("作用域", scopeSelect),
    typeFilterWrap,
    modeFilterWrap,
    spacer(),
    clearFiltersBtn,
    draftChip,
  );

  const sandboxNote = el(
    "div",
    {
      class: "el-rules-sandbox-note",
      testId: "script-sandbox-note",
      style: {
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "6px",
        minWidth: "0",
        color: "var(--godesk-muted)",
        fontSize: "var(--el-text-caption)",
        lineHeight: "1.25rem",
      },
    },
    el(
      "span",
      { style: { display: "inline-flex", flex: "none", color: "var(--godesk-warning)" }, "aria-hidden": "true" },
      icon("shield-alert", 14),
    ),
    el(
      "span",
      { style: { minWidth: "0", overflowWrap: "anywhere" } },
      "Lua 沙箱：执行 200ms · 栈深 64 · 队列 32 · 限流 10/s；内存为 Go 堆软约束、非硬隔离。",
    ),
  );

  const filterWrap = el(
    "div",
    {
      class: "el-rules-filter-wrap",
      style: {
        display: "flex",
        flex: "none",
        flexDirection: "column",
        gap: "4px",
        minWidth: "0",
        padding: "6px 12px",
        borderBlockEnd: "1px solid var(--godesk-divider)",
        background: "var(--godesk-surface)",
      },
    },
    filterBar,
    sandboxNote,
  );

  const noticeSlot = el("div", { class: "el-rules-notices el-vstack el-gap-8" });
  noticeSlot.hidden = true;

  /* --------------------------- JSON 规则面板 --------------------------- */

  const jsonListSummary = el(
    "span",
    { class: "el-panel-subtitle el-muted el-rules-list-summary" },
    "加载中…",
  );
  const jsonListBody = el("div", {
    class: "el-panel-body is-flush el-rules-list-body",
    testId: "rule-list",
  });
  const jsonListHint = el(
    "span",
    { class: "el-caption el-muted el-rules-scroll-hint", style: { marginInlineStart: "auto" }, hidden: true },
    "横向滚动查看冷却、启用与触发列",
  );
  const jsonListPanel = el(
    "div",
    { class: "el-panel el-rules-list-panel" },
    el(
      "div",
      { class: "el-panel-head" },
      el("h2", { class: "el-panel-title" }, "JSON 规则"),
      jsonListSummary,
      jsonListHint,
    ),
    jsonListBody,
  );

  const jsonBackBtn = button("返回列表", {
    variant: "ghost",
    size: "sm",
    icon: "chevron-left",
    testId: "rule-back-to-list",
    onClick: () => focusList(jsonListPanel, jsonListBody),
  });
  jsonBackBtn.classList.add("el-rules-back");

  const jsonDetailBody = el("div", {
    class: "el-panel-body el-rules-detail-body",
    style: { display: "flex", flexDirection: "column", gap: "var(--el-gap)", minWidth: "0" },
  });
  const jsonDetailPanel = el(
    "div",
    { class: "el-panel el-rules-detail-panel", testId: "rule-detail" },
    el(
      "div",
      { class: "el-panel-head" },
      jsonBackBtn,
      el("h2", { class: "el-panel-title", testId: "rule-detail-panel-title" }, "规则详情"),
    ),
    jsonDetailBody,
  );

  /* --------------------------- Lua 脚本面板 --------------------------- */

  const scriptListSummary = el(
    "span",
    { class: "el-panel-subtitle el-muted el-rules-list-summary" },
    "加载中…",
  );
  const scriptListBody = el("div", {
    class: "el-panel-body is-flush el-rules-list-body",
    testId: "script-list",
  });
  const scriptListPanel = el(
    "div",
    { class: "el-panel el-rules-list-panel" },
    el(
      "div",
      { class: "el-panel-head" },
      el("h2", { class: "el-panel-title" }, "Lua 脚本"),
      scriptListSummary,
    ),
    scriptListBody,
  );

  const scriptBackBtn = button("返回列表", {
    variant: "ghost",
    size: "sm",
    icon: "chevron-left",
    testId: "script-back-to-list",
    onClick: () => focusList(scriptListPanel, scriptListBody),
  });
  scriptBackBtn.classList.add("el-rules-back");

  const scriptDetailBody = el("div", {
    class: "el-panel-body el-rules-detail-body",
    style: { display: "flex", flexDirection: "column", gap: "var(--el-gap)", minWidth: "0" },
  });
  const scriptDetailPanel = el(
    "div",
    { class: "el-panel el-rules-detail-panel", testId: "script-detail" },
    el(
      "div",
      { class: "el-panel-head" },
      scriptBackBtn,
      el("h2", { class: "el-panel-title", testId: "script-detail-panel-title" }, "脚本详情"),
    ),
    scriptDetailBody,
  );

  const jsonPane = el(
    "div",
    {
      class: "el-rules-pane el-rules-json-pane",
      role: "tabpanel",
      "aria-label": "基础 JSON 规则",
      style: { display: "grid", gap: "var(--el-pad)", minWidth: "0", alignItems: "start" },
    },
    jsonListPanel,
    jsonDetailPanel,
  );
  const scriptsPane = el(
    "div",
    {
      class: "el-rules-pane el-rules-scripts-pane",
      role: "tabpanel",
      "aria-label": "内置 Lua 脚本",
      style: { display: "grid", gap: "var(--el-pad)", minWidth: "0", alignItems: "start" },
    },
    scriptListPanel,
    scriptDetailPanel,
  );

  for (const [tabId, pane] of [["json", jsonPane], ["scripts", scriptsPane]]) {
    const panelId = tabsEl.panelId(tabId);
    const tabButtonId = tabsEl.tabId(tabId);
    if (panelId) pane.id = panelId;
    if (tabButtonId) pane.setAttribute("aria-labelledby", tabButtonId);
  }

  const layout = el(
    "div",
    {
      class: "el-rules-layout",
      style: { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "var(--el-pad)", minWidth: "0" },
    },
    jsonPane,
    scriptsPane,
  );

  const content = el("div", { class: "el-content el-rules-content" }, noticeSlot, layout);
  view.append(toolbarEl, tabsEl, filterWrap, content);
  root.append(view);

  /* ---------------------------- 初始骨架 ---------------------------- */

  jsonListBody.append(loadingState("正在加载 JSON 规则…"));
  scriptListBody.append(loadingState("正在加载 Lua 脚本…"));
  jsonDetailBody.append(loadingState("正在加载规则详情…"));
  scriptDetailBody.append(loadingState("正在加载脚本详情…"));
  syncPanes();
  syncFiltersUI();
  applyLayout();

  /* ------------------------------ 布局 ------------------------------ */

  function isTwoColumn() {
    return state.bp === "lg" || state.bp === "xl";
  }

  function applyLayout() {
    const twoColumn = isTwoColumn();
    const template = twoColumn
      ? state.bp === "xl"
        ? "minmax(0, 1fr) minmax(320px, 380px)"
        : "minmax(0, 1fr) minmax(300px, 340px)"
      : "minmax(0, 1fr)";
    for (const pane of [jsonPane, scriptsPane]) {
      pane.style.gridTemplateColumns = template;
    }
    const backDisplay = twoColumn ? "none" : "inline-flex";
    jsonBackBtn.style.display = backDisplay;
    scriptBackBtn.style.display = backDisplay;
    jsonListHint.hidden = state.bp === "sm" || filteredRules().length === 0;
    view.dataset.bp = state.bp;
  }

  function syncPanes() {
    const jsonActive = state.activeTab === "json";
    jsonPane.hidden = !jsonActive;
    scriptsPane.hidden = jsonActive;
  }

  /* ---------------------------- 查询与筛选 ---------------------------- */

  function hasActiveFilters() {
    if (String(state.search || "").trim() !== "") return true;
    if (state.scope !== "all") return true;
    if (state.activeTab === "json" && state.type !== "all") return true;
    if (state.activeTab === "scripts" && state.scriptMode !== "all") return true;
    return false;
  }

  function filteredRules() {
    const keyword = String(state.search || "").trim().toLowerCase();
    return state.rules.filter((rule) => {
      if (state.scope !== "all" && rule.scope !== state.scope) return false;
      if (state.type !== "all" && rule.type !== state.type) return false;
      if (!keyword) return true;
      const haystack = [
        rule.id,
        rule.name,
        rule.description,
        rule.type,
        rule.scope,
        rule.scope_label,
        rule.template_name,
        rule.target_task_id,
        rule.target_point_id,
        rule.control_template_id,
        astSummary(rule.when),
      ]
        .filter((entry) => entry !== undefined && entry !== null)
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }

  function filteredScripts() {
    const keyword = String(state.search || "").trim().toLowerCase();
    return state.scripts.filter((script) => {
      if (state.scope !== "all" && script.scope !== state.scope) return false;
      if (state.scriptMode !== "all" && (!script.trigger || script.trigger.mode !== state.scriptMode)) return false;
      if (!keyword) return true;
      const haystack = [
        script.id,
        script.name,
        script.description,
        script.scope,
        script.scope_label,
        script.template_name,
        script.trigger ? script.trigger.mode : "",
        scriptPointList(script).join(" "),
        script.trigger ? script.trigger.control_template_id : "",
      ]
        .filter((entry) => entry !== undefined && entry !== null)
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }

  function clearFilters() {
    state.search = "";
    state.scope = "all";
    state.type = "all";
    state.scriptMode = "all";
    if (searchField.input) searchField.input.value = "";
    scopeSelect.value = "all";
    typeSelect.value = "all";
    modeSelect.value = "all";
    renderLists();
    syncFiltersUI();
    writeQuery();
  }

  function handleSearchInput(value) {
    state.search = value;
    renderLists();
    syncFiltersUI();
    if (queryTimer) clearTimeout(queryTimer);
    queryTimer = setTimeout(() => {
      queryTimer = 0;
      if (!destroyed) writeQuery();
    }, 300);
  }

  function writeQuery() {
    if (typeof ctx.setQuery !== "function") return;
    const selected = state.activeTab === "json" ? state.selectedRuleId : state.selectedScriptId;
    const patch = {
      tab: state.activeTab,
      id: selected || "",
      q: state.search,
      scope: state.scope === "all" ? "" : state.scope,
      type: state.type === "all" ? "" : state.type,
      mode: state.scriptMode === "all" ? "" : state.scriptMode,
    };
    try {
      ctx.setQuery(patch);
    } catch (error) {
      console.warn("[rules] 更新路由查询失败：" + (error && error.message ? error.message : error));
    }
  }

  /* ---------------------------- 状态与提示 ---------------------------- */

  function updateStatus() {
    if (!state.updatedAt) {
      statusText.textContent = state.loadError ? "加载失败" : "加载中…";
      statusText.title = "";
      statusText.style.color = state.loadError ? "var(--godesk-danger)" : "";
      return;
    }
    let text;
    if (state.readonly) text = `最后已知 ${fmtTime(state.updatedAt, false)} · 已冻结`;
    else text = `更新于 ${fmtTime(state.updatedAt, false)}`;
    if (state.loadError && state.loaded) text += " · 刷新失败";
    statusText.textContent = text;
    statusText.title = state.readonly
      ? `核心离线：正在显示最后已知规则与脚本；启用开关和冷却编辑已禁用。最后已知 ${fmtDateTime(state.updatedAt)}`
      : fmtDateTime(state.updatedAt);
    statusText.style.color = state.readonly
      ? "var(--godesk-warning)"
      : state.loadError
        ? "var(--godesk-danger)"
        : "";
  }

  function inlineNote(tone, iconName, message, actionLabel, action) {
    const tones = {
      danger: { bg: "var(--el-tint-danger)", fg: "var(--godesk-danger)" },
      warning: { bg: "var(--el-tint-warning)", fg: "var(--godesk-warning)" },
      info: { bg: "var(--el-tint-info)", fg: "var(--godesk-info)" },
    };
    const palette = tones[tone] || tones.info;
    const root = el("div", {
      class: "el-rules-note",
      "data-tone": tone,
      role: tone === "danger" ? "alert" : "status",
      style: {
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "8px",
        minWidth: "0",
        padding: "6px 10px",
        border: "1px solid var(--el-border-soft)",
        borderRadius: "var(--el-radius-control)",
        background: palette.bg,
      },
    });
    root.append(
      el(
        "span",
        { style: { display: "inline-flex", flex: "none", color: palette.fg }, "aria-hidden": "true" },
        icon(iconName, 16),
      ),
    );
    root.append(
      el(
        "span",
        {
          style: {
            flex: "1 1 220px",
            minWidth: "0",
            overflowWrap: "anywhere",
            color: "var(--godesk-fg)",
            fontSize: "var(--el-text-compact)",
            lineHeight: "1.125rem",
          },
        },
        message,
      ),
    );
    if (actionLabel && typeof action === "function") {
      root.append(
        button(actionLabel, {
          variant: "ghost",
          size: "sm",
          onClick: action,
          className: "el-rules-note-action",
        }),
      );
    }
    return root;
  }

  function renderNotices() {
    const notes = [];
    if (state.storageDegraded) {
      notes.push(
        inlineNote(
          "warning",
          "disk",
          "存储降级：历史写入暂停；规则变更仅写入草稿，发布后生效，不会直接下发设备。",
        ),
      );
    }
    if (state.draftStatus && state.draftStatus.conflict) {
      notes.push(
        inlineNote(
          "warning",
          "git-compare",
          "草稿基于旧版本编辑，存在冲突；请先合并或丢弃后再发布。",
          "打开草稿",
          () => openDraftDrawer("issues"),
        ),
      );
    }
    noticeSlot.replaceChildren(...notes);
    noticeSlot.hidden = notes.length === 0;
  }

  function syncDraftChip() {
    const status = state.draftStatus;
    if (!status || typeof status !== "object") {
      draftChip.hidden = true;
      return;
    }
    const conflict = Boolean(status.conflict);
    const dirty = Boolean(status.dirty);
    const changed = num(status.changed_count, 0);
    const revision = num(status.active_revision, 0);
    draftChip.hidden = false;
    draftChip.dataset.tone = conflict ? "danger" : dirty ? "warning" : "success";
    draftChip.title = conflict
      ? "草稿与运行版本冲突，点击打开草稿抽屉处理"
      : dirty
        ? "有未发布变更，点击查看变更与校验"
        : "配置已同步，点击查看草稿与版本历史";
    draftChip.replaceChildren(
      el(
        "span",
        {
          class: "el-rules-draft-chip-icon",
          style: { display: "inline-flex", flex: "none", width: "14px", height: "14px" },
          "aria-hidden": "true",
        },
        icon(conflict ? "alert-triangle" : dirty ? "file-text" : "check-circle", 14),
      ),
      el(
        "span",
        { class: "el-rules-draft-chip-text" },
        conflict
          ? "草稿冲突 · 需合并"
          : dirty
            ? `草稿未发布 · ${fmtInt(changed)} 项变更`
            : `配置已同步 · Rev #${fmtInt(revision)}`,
      ),
    );
  }

  function syncTabBadges() {
    ruleTabCount.textContent = state.loaded ? fmtInt(state.rules.length) : "—";
    scriptTabCount.textContent = state.loaded ? fmtInt(state.scripts.length) : "—";
  }

  function syncFiltersUI() {
    typeFilterWrap.hidden = state.activeTab !== "json";
    modeFilterWrap.hidden = state.activeTab !== "scripts";
    sandboxNote.hidden = state.activeTab !== "scripts";
    clearFiltersBtn.hidden = !hasActiveFilters();
    if (searchField.input) {
      searchField.input.placeholder =
        state.activeTab === "json" ? "搜索规则 ID / 名称 / 条件…" : "搜索脚本 ID / 名称…";
    }
    scopeSelect.value = state.scope;
    typeSelect.value = state.type;
    modeSelect.value = state.scriptMode;
  }

  /* ------------------------------ 选中状态 ------------------------------ */

  function ensureSelections() {
    if (!state.rules.some((rule) => rule.id === state.selectedRuleId)) {
      state.selectedRuleId = state.rules.length > 0 ? state.rules[0].id : null;
    }
    if (!state.scripts.some((script) => script.id === state.selectedScriptId)) {
      state.selectedScriptId = state.scripts.length > 0 ? state.scripts[0].id : null;
    }
  }

  function handleTabChange(id) {
    if (destroyed || (id !== "json" && id !== "scripts") || id === state.activeTab) return;
    state.activeTab = id;
    syncPanes();
    syncFiltersUI();
    renderLists();
    renderRuleDetail();
    renderScriptDetail();
    updateStatus();
    writeQuery();
  }

  function selectRule(ruleId) {
    if (destroyed || !ruleId) return;
    const changed = state.selectedRuleId !== ruleId;
    state.selectedRuleId = ruleId;
    if (changed) {
      updateRuleRowSelection();
      renderRuleDetail();
      writeQuery();
    }
    scrollDetailIntoView(jsonDetailPanel);
  }

  function selectScript(scriptId) {
    if (destroyed || !scriptId) return;
    const changed = state.selectedScriptId !== scriptId;
    state.selectedScriptId = scriptId;
    if (changed) {
      updateScriptRowSelection();
      renderScriptDetail();
      writeQuery();
    }
    scrollDetailIntoView(scriptDetailPanel);
  }

  function scrollDetailIntoView(panel) {
    if (isTwoColumn() || !panel) return;
    try {
      panel.scrollIntoView({ block: "start", behavior: scrollBehavior() });
    } catch {
      /* 环境不支持 scrollIntoView 时保持原位 */
    }
  }

  function focusList(panel, body) {
    try {
      if (panel && typeof panel.scrollIntoView === "function") {
        panel.scrollIntoView({ block: "start", behavior: scrollBehavior() });
      }
    } catch {
      /* 忽略滚动异常 */
    }
    const row = body ? body.querySelector('[data-row-key][aria-selected="true"]') : null;
    if (row && typeof row.focus === "function") {
      row.focus();
      return;
    }
    if (searchField.input && typeof searchField.input.focus === "function") searchField.input.focus();
  }

  function updateRuleRowSelection() {
    if (!jsonListBody) return;
    for (const row of jsonListBody.querySelectorAll("tr[data-row-key]")) {
      const selected = row.getAttribute("data-row-key") === state.selectedRuleId;
      row.classList.toggle("el-table-row--selected", selected);
      row.setAttribute("aria-selected", selected ? "true" : "false");
      if (selected) row.setAttribute("data-selected", "true");
      else row.removeAttribute("data-selected");
    }
  }

  function updateScriptRowSelection() {
    if (!scriptListBody) return;
    for (const row of scriptListBody.querySelectorAll("[data-row-key]")) {
      const selected = row.getAttribute("data-row-key") === state.selectedScriptId;
      row.classList.toggle("is-selected", selected);
      row.classList.toggle("el-table-row--selected", selected);
      row.setAttribute("aria-selected", selected ? "true" : "false");
      row.setAttribute("aria-expanded", selected ? "true" : "false");
      row.setAttribute("aria-pressed", selected ? "true" : "false");
      row.style.background = selected ? "var(--godesk-selected)" : "var(--godesk-surface)";
      row.style.borderColor = selected ? "var(--godesk-accent)" : "var(--el-border-soft)";
      if (selected) row.setAttribute("data-selected", "true");
      else row.removeAttribute("data-selected");
    }
  }

  /* ------------------------------ 列表渲染 ------------------------------ */

  function captureListScrolls() {
    return {
      json: jsonTableWrap
        ? { left: jsonTableWrap.scrollLeft || 0, top: jsonTableWrap.scrollTop || 0 }
        : null,
    };
  }

  function restoreTableScroll(wrap, saved) {
    if (!wrap || !saved) return;
    wrap.scrollLeft = saved.left || 0;
    wrap.scrollTop = saved.top || 0;
  }

  function updateRuleSummary(rows) {
    const total = state.rules.length;
    const enabled = state.rules.filter((rule) => rule.enabled).length;
    let text = `共 ${fmtInt(total)} 条 · 启用 ${fmtInt(enabled)} 条`;
    if (rows.length !== total) text += ` · 匹配 ${fmtInt(rows.length)} 条`;
    jsonListSummary.textContent = text;
  }

  function updateScriptSummary(rows) {
    const total = state.scripts.length;
    const enabled = state.scripts.filter((script) => script.enabled).length;
    let text = `共 ${fmtInt(total)} 个 · 启用 ${fmtInt(enabled)} 个`;
    if (rows.length !== total) text += ` · 匹配 ${fmtInt(rows.length)} 个`;
    scriptListSummary.textContent = text;
  }

  function emptyListActions(kind) {
    const testPrefix = kind === "scripts" ? "script" : "rule";
    const actions = [];
    if (hasActiveFilters()) {
      actions.push({
        label: "清除筛选",
        variant: "secondary",
        icon: "x",
        testId: `${testPrefix}-empty-clear-filters`,
        onClick: () => clearFilters(),
      });
    } else {
      actions.push({
        label: "刷新",
        variant: "secondary",
        icon: "refresh-cw",
        onClick: () => runLoad({ manual: true }),
      });
      actions.push({
        label: "前往模板",
        variant: "ghost",
        icon: "layers",
        onClick: () => go("#/templates"),
      });
    }
    return actions;
  }

  function renderRuleList(savedScroll) {
    const rows = filteredRules();
    jsonTableWrap = null;
    jsonListBody.replaceChildren();

    if (!state.loaded && !state.loadError) {
      jsonListBody.append(loadingState("正在加载 JSON 规则…"));
      return;
    }
    if (!state.loaded && state.loadError) {
      jsonListSummary.textContent = "加载失败";
      jsonListBody.append(
        el(
          "div",
          { class: "el-rules-load-error", testId: "rule-load-error", style: { padding: "12px" } },
          errorState(state.loadError, () => runLoad({ manual: true })),
        ),
      );
      return;
    }
    updateRuleSummary(rows);
    jsonListHint.hidden = state.bp === "sm" || rows.length === 0;
    if (rows.length === 0) {
      const hasData = state.rules.length > 0;
      jsonListBody.append(
        emptyState({
          icon: "git-compare",
          title: hasData ? "没有匹配的规则" : "暂无 JSON 规则",
          description: hasData
            ? "当前搜索或筛选条件下没有规则；可调整条件后重试。"
            : "模板派生规则与全局跨设备联动规则将在此展示；规则启用开关写入草稿。",
          testId: "rule-list-empty",
          className: "el-rules-list-empty",
          actions: emptyListActions("rules"),
        }),
      );
      return;
    }

    const wrap = table({
      columns: [
        {
          key: "rule",
          label: "规则",
          width: 220,
          priority: 1,
          render: (rule) =>
            el(
              "span",
              { class: "el-rules-rule-cell", title: `${rule.name} · ${rule.id}` },
              el("span", { class: "el-rules-rule-name el-truncate" }, rule.name),
              el("span", { class: "el-rules-rule-id el-mono el-muted el-truncate" }, rule.id),
            ),
          title: (rule) => rule.description || rule.name,
        },
        {
          key: "scope",
          label: "作用域",
          width: 132,
          priority: 3,
          render: (rule) => scopeValue(rule, null, true),
        },
        {
          key: "type",
          label: "动作类型",
          width: 120,
          priority: 1,
          render: (rule) =>
            el(
              "span",
              { class: "el-vstack el-rules-type-cell", style: { gap: "1px", minWidth: "0" } },
              badge(ruleTypeMeta(rule.type).label, ruleTypeMeta(rule.type).tone, {
                icon: ruleTypeMeta(rule.type).icon,
                title: rule.type,
              }),
              el("span", { class: "el-caption el-muted el-mono", style: { fontSize: "0.6875rem" } }, rule.type),
            ),
        },
        {
          key: "when",
          label: "条件摘要",
          width: 240,
          priority: 1,
          render: (rule) =>
            el(
              "span",
              {
                class: "el-mono el-rules-when el-truncate",
                title: summarizeNode(rule.when),
                style: { display: "block", maxWidth: "100%" },
              },
              astSummary(rule.when),
            ),
        },
        {
          key: "cooldown",
          label: "cooldown_ms",
          width: 84,
          priority: 2,
          align: "right",
          mono: true,
          render: (rule) =>
            rule.cooldown_ms === undefined || rule.cooldown_ms === null
              ? el("span", { class: "el-muted" }, "—")
              : el(
                  "span",
                  { class: "el-mono", title: `${fmtInt(num(rule.cooldown_ms, 0))} ms` },
                  fmtDuration(rule.cooldown_ms),
                ),
        },
        {
          key: "enabled",
          label: "启用",
          width: 64,
          priority: 1,
          align: "center",
          render: (rule) => createRuleToggle(rule, { testId: `rule-enabled-${rule.id}` }),
        },
        {
          key: "last",
          label: "最近触发",
          width: 120,
          priority: 3,
          render: (rule) => ruleRecentCell(rule),
        },
      ],
      rows,
      rowKey: (rule) => rule.id,
      selectedKey: state.selectedRuleId,
      onRowClick: (rule) => selectRule(rule.id),
      rowTestId: (rule) => `rule-row-${rule.id}`,
      rowClass: (rule) => ["el-rule-row", rule.enabled ? "" : "el-rules-row-off"],
      dense: true,
      ariaLabel: "JSON 规则列表",
      testId: "rule-table",
    });
    jsonTableWrap = wrap;
    wrap.table.style.tableLayout = "fixed";
    jsonListBody.append(wrap);
    restoreTableScroll(wrap, savedScroll);
    updateRuleRowSelection();
  }

  function ruleRecentCell(rule) {
    const ts = rule.last_triggered_at;
    const count = num(rule.trigger_count, 0);
    const wrap = el("div", { class: "el-rules-recent", style: { display: "flex", flexDirection: "column", gap: "1px", minWidth: "0" } });
    if (ts === null || ts === undefined) {
      wrap.append(el("span", { class: "el-caption el-muted" }, "从未触发"));
    } else {
      wrap.append(
        el(
          "span",
          { class: "el-mono el-caption", title: fmtDateTime(ts) },
          fmtRelative(ts),
        ),
      );
    }
    wrap.append(el("span", { class: "el-caption el-muted" }, `${fmtInt(count)} 次`));
    return wrap;
  }

  function renderScriptList() {
    const rows = filteredScripts();
    scriptListBody.replaceChildren();

    if (!state.loaded && !state.loadError) {
      scriptListBody.append(loadingState("正在加载 Lua 脚本…"));
      return;
    }
    if (!state.loaded && state.loadError) {
      scriptListSummary.textContent = "加载失败";
      scriptListBody.append(
        el(
          "div",
          { class: "el-rules-load-error", testId: "script-load-error", style: { padding: "12px" } },
          errorState(state.loadError, () => runLoad({ manual: true })),
        ),
      );
      return;
    }
    updateScriptSummary(rows);
    if (rows.length === 0) {
      const hasData = state.scripts.length > 0;
      scriptListBody.append(
        emptyState({
          icon: "terminal",
          title: hasData ? "没有匹配的脚本" : "暂无 Lua 脚本",
          description: hasData
            ? "当前搜索或筛选条件下没有脚本；可调整条件后重试。"
            : "模板内脚本与全局脚本将在此展示；Lua 运行时受超时、栈深、队列与限流保护。",
          testId: "script-list-empty",
          className: "el-rules-list-empty",
          actions: emptyListActions("scripts"),
        }),
      );
      return;
    }

    const list = el("div", {
      class: "el-rules-script-list",
      style: { display: "flex", flexDirection: "column", gap: "6px", padding: "8px", minWidth: "0" },
    });
    for (const script of rows) {
      list.append(buildScriptCard(script));
    }
    scriptListBody.append(list);
    updateScriptRowSelection();
  }

  function buildScriptCard(script) {
    const selected = script.id === state.selectedScriptId;
    const scopeBadge =
      script.scope === "template"
        ? badge(script.template_name || script.scope_label || "模板派生", "info", {
            icon: "layers",
            title: script.scope_label || script.template_name || "",
          })
        : badge("全局", "neutral", { icon: "globe" });
    const enabledBadge = badge(script.enabled ? "启用" : "停用", script.enabled ? "success" : "disabled", {
      icon: script.enabled ? "check" : "pause",
    });
    const last = script.counters ? script.counters.last_triggered_at : null;
    const card = el(
      "button",
      {
        type: "button",
        class: `el-rule-script-row${selected ? " is-selected" : ""}${script.enabled ? "" : " el-rules-row-off"}`,
        testId: `script-row-${script.id}`,
        data: { rowKey: script.id, scriptId: script.id },
        "aria-expanded": selected ? "true" : "false",
        "aria-pressed": selected ? "true" : "false",
        style: {
          display: "flex",
          flexDirection: "column",
          alignItems: "stretch",
          gap: "4px",
          width: "100%",
          minWidth: "0",
          padding: "8px 10px",
          border: `1px solid ${selected ? "var(--godesk-accent)" : "var(--el-border-soft)"}`,
          borderRadius: "var(--el-radius-control)",
          background: selected ? "var(--godesk-selected)" : "var(--godesk-surface)",
          color: "var(--godesk-fg)",
          font: "inherit",
          textAlign: "start",
          cursor: "pointer",
          whiteSpace: "normal",
        },
        onClick: () => selectScript(script.id),
      },
      el(
        "span",
        { class: "el-hstack el-wrap el-gap-6", style: { minWidth: "0", width: "100%" } },
        el(
          "span",
          { class: "el-mono el-rules-id", style: { flex: "none", fontSize: "0.75rem" }, title: script.id },
          script.id,
        ),
        el(
          "span",
          {
            class: "el-rules-name",
            style: { flex: "1 1 180px", minWidth: "0", fontWeight: "600", overflowWrap: "anywhere" },
            title: script.description || script.name,
          },
          script.name,
        ),
        scopeBadge,
        enabledBadge,
      ),
      el(
        "span",
        { class: "el-hstack el-wrap el-gap-6", style: { minWidth: "0", width: "100%" } },
        triggerValue(script.trigger ? script.trigger.mode : ""),
        el(
          "span",
          {
            class: "el-mono el-caption el-muted el-truncate el-rules-listener",
            style: { flex: "1 1 140px", minWidth: "0", maxWidth: "100%" },
            title: listenerTitle(script),
          },
          listenerSummary(script),
        ),
      ),
      el(
        "span",
        {
          class: "el-hstack el-wrap el-gap-6",
          style: { minWidth: "0", width: "100%", justifyContent: "space-between", alignItems: "center" },
        },
        limitChips(script.limits),
        el(
          "span",
          { class: "el-hstack el-wrap el-gap-4", style: { minWidth: "0", alignItems: "center" } },
          counterBadges(script),
          el(
            "span",
            { class: "el-caption el-muted el-rules-script-last", title: last === null || last === undefined ? "" : fmtDateTime(last) },
            last === null || last === undefined ? "从未触发" : `最近 ${fmtRelative(last)}`,
          ),
        ),
      ),
    );
    return card;
  }

  function renderLists() {
    const saved = captureListScrolls();
    renderRuleList(saved.json);
    renderScriptList();
    syncTabBadges();
  }

  /* ------------------------------ 规则详情 ------------------------------ */

  function createRuleToggle(rule, options) {
    const opts = options || {};
    let control = null;
    control = toggle(
      Boolean(rule.enabled),
      (next) => {
        void applyRuleEnabled(rule.id, next, control);
      },
      {
        testId: opts.testId,
        label: opts.label,
        ariaLabel: opts.ariaLabel || `启用规则 ${rule.name}`,
        disabled: state.readonly || savingRuleIds.has(rule.id),
        title: state.readonly ? "核心离线：写操作已禁用" : "切换启用状态并写入草稿",
      },
    );
    return control;
  }

  async function applyRuleEnabled(ruleId, next, control) {
    const rule = state.rules.find((item) => item.id === ruleId);
    if (!rule) return;
    if (state.readonly) {
      if (control && typeof control.setChecked === "function") control.setChecked(!next);
      notify("核心离线：规则启用开关暂不可写。", { tone: "warning" });
      return;
    }
    if (savingRuleIds.has(ruleId)) {
      if (control && typeof control.setChecked === "function") control.setChecked(!next);
      return;
    }
    if (!client || !client.rules || typeof client.rules.updateRule !== "function") {
      if (control && typeof control.setChecked === "function") control.setChecked(!next);
      notify("规则数据服务不可用，无法写入草稿。", { tone: "danger" });
      return;
    }

    savingRuleIds.add(ruleId);
    lastLocalWriteAt = Date.now();
    if (control) control.disabled = true;
    try {
      const status = await client.rules.updateRule(ruleId, { enabled: next });
      if (destroyed) return;
      rule.enabled = next;
      if (status) state.draftStatus = status;
      if (typeof ctx.refreshShell === "function") ctx.refreshShell();
      notify(`规则「${rule.name}」已${next ? "启用" : "停用"}，已写入草稿。`, { tone: "success" });
      renderAll();
    } catch (error) {
      if (destroyed) return;
      if (control && typeof control.setChecked === "function") control.setChecked(!next);
      handleWriteError(error, "更新规则启用状态失败");
    } finally {
      savingRuleIds.delete(ruleId);
      if (control && control.isConnected) control.disabled = state.readonly;
    }
  }

  function handleWriteError(error, prefix) {
    const message = error && error.message ? error.message : String(error);
    console.warn(`[rules] ${prefix}：${message}`);
    if (error && error.code === "CORE_OFFLINE" && !state.readonly) {
      state.readonly = true;
      renderNotices();
      renderLists();
      renderRuleDetail();
      renderScriptDetail();
      updateStatus();
    }
    notify(`${prefix}：${message}`, { tone: "danger" });
  }

  async function saveCooldown(rule, rawValue, errorSlot, saveBtn) {
    if (!rule) return;
    if (state.readonly) {
      notify("核心离线：冷却编辑暂不可写。", { tone: "warning" });
      return;
    }
    const text = String(rawValue === undefined || rawValue === null ? "" : rawValue).trim();
    const value = Number(text);
    if (text === "" || !Number.isInteger(value) || value < 0 || value > COOLDOWN_MAX_MS) {
      console.warn(`[rules] 冷却值校验失败：${text === "" ? "(空)" : text}`);
      if (errorSlot) {
        errorSlot.textContent = `请输入 0–${fmtInt(COOLDOWN_MAX_MS)} 之间的整数毫秒值。`;
        errorSlot.hidden = false;
      }
      return;
    }
    if (errorSlot) {
      errorSlot.textContent = "";
      errorSlot.hidden = true;
    }
    if (saveBtn) setBusy(saveBtn, true);
    lastLocalWriteAt = Date.now();
    try {
      const status = await client.rules.updateRule(rule.id, { cooldown_ms: value });
      if (destroyed) return;
      rule.cooldown_ms = value;
      if (status) state.draftStatus = status;
      if (typeof ctx.refreshShell === "function") ctx.refreshShell();
      notify(`规则「${rule.name}」冷却已更新为 ${fmtDuration(value)}，已写入草稿。`, { tone: "success" });
      renderAll();
    } catch (error) {
      if (destroyed) return;
      const message = error && error.message ? error.message : String(error);
      console.warn(`[rules] 保存规则冷却失败：${message}`);
      const wentOffline = Boolean(error && error.code === "CORE_OFFLINE");
      if (wentOffline) state.readonly = true;
      if (errorSlot) {
        errorSlot.textContent = message;
        errorSlot.hidden = false;
      }
      notify(`保存规则冷却失败：${message}`, { tone: "danger" });
      renderLists();
      if (wentOffline) {
        renderNotices();
        renderRuleDetail();
      }
      updateStatus();
    } finally {
      if (saveBtn && saveBtn.isConnected) setBusy(saveBtn, false);
    }
  }

  function cooldownSection(rule) {
    const readonly = state.readonly;
    const cooldownInput = input({
      type: "number",
      id: "el-rule-cooldown-input",
      value: rule.cooldown_ms === undefined || rule.cooldown_ms === null ? "" : String(rule.cooldown_ms),
      placeholder: "未设置",
      min: 0,
      max: COOLDOWN_MAX_MS,
      step: 100,
      mono: true,
      disabled: readonly,
      ariaLabel: "规则冷却时间（毫秒）",
      testId: "rule-cooldown-input",
    });
    cooldownInput.style.width = "9.25rem";

    const errorSlot = el("div", {
      class: "el-field-error el-rules-cooldown-error",
      role: "alert",
      testId: "rule-cooldown-error",
      hidden: true,
    });

    const saveBtn = button("保存到草稿", {
      variant: "secondary",
      size: "sm",
      icon: "save",
      testId: "rule-cooldown-save",
      disabled: readonly,
      onClick: () => {
        void saveCooldown(rule, cooldownInput.value, errorSlot, saveBtn);
      },
    });
    cooldownInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      if (!saveBtn.disabled) saveBtn.click();
    });

    const cooldownBlock = el(
      "div",
      { class: "el-vstack el-rules-cooldown", style: { gap: "4px", minWidth: "0" } },
      el("label", { class: "el-field-label", for: "el-rule-cooldown-input" }, "冷却时间 cooldown_ms"),
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-8" },
        cooldownInput,
        saveBtn,
      ),
      el(
        "div",
        { class: "el-field-hint" },
        readonly
          ? "核心离线：编辑已禁用。"
          : "修改写入草稿，发布后生效；0 表示无冷却。",
      ),
      errorSlot,
    );

    const triggerKv = kvList([
      {
        label: "最近触发",
        value:
          rule.last_triggered_at === null || rule.last_triggered_at === undefined
            ? "从未触发"
            : `${fmtDateTime(rule.last_triggered_at)}（${fmtRelative(rule.last_triggered_at)}）`,
        mono: rule.last_triggered_at !== null && rule.last_triggered_at !== undefined,
        title:
          rule.last_triggered_at === null || rule.last_triggered_at === undefined
            ? ""
            : fmtDateTime(rule.last_triggered_at),
      },
      {
        label: "触发次数",
        value: `${fmtInt(num(rule.trigger_count, 0))} 次`,
        mono: true,
      },
      {
        label: "冷却间隔",
        value:
          rule.cooldown_ms === undefined || rule.cooldown_ms === null
            ? "未设置（无冷却）"
            : `${fmtDuration(rule.cooldown_ms)} · ${fmtInt(num(rule.cooldown_ms, 0))} ms`,
        mono: true,
      },
    ]);

    return section("冷却与触发", [cooldownBlock, triggerKv], {
      description: "冷却期间重复条件不会重复触发；启用开关与冷却修改均写入草稿。",
      testId: "rule-cooldown-section",
    });
  }

  function targetEntries(rule) {
    const entries = [
      { label: "规则 ID", value: rule.id, mono: true },
      { label: "作用域", value: scopeValue(rule, "rule-scope-link") },
      { label: "动作类型", value: typeValue(rule.type) },
    ];
    if (rule.target_device_id) {
      entries.push({
        label: "目标设备 target_device_id",
        value: linkButton(
          rule.target_device_id,
          hashFor("devices", { device: rule.target_device_id }),
          "rule-target-device-link",
        ),
      });
    }
    if (rule.target_task_id) {
      const targetHash =
        rule.scope === "template" && rule.template_id
          ? hashFor("templates", { id: rule.template_id, tab: "tasks" })
          : rule.target_device_id
            ? hashFor("devices", { device: rule.target_device_id, tab: "tasks" })
            : "";
      entries.push({
        label: "目标采集任务 target_task_id",
        value: targetHash
          ? linkButton(rule.target_task_id, targetHash, "rule-target-task-link")
          : el("span", { class: "el-mono" }, rule.target_task_id),
      });
    }
    if (rule.target_point_id) {
      const targetHash = rule.target_device_id
        ? hashFor("devices", { device: rule.target_device_id, tab: "points" })
        : "";
      entries.push({
        label: "目标虚拟点 target_point_id",
        value: targetHash
          ? linkButton(rule.target_point_id, targetHash, "rule-target-point-link")
          : el("span", { class: "el-mono" }, rule.target_point_id),
      });
    }
    if (rule.control_template_id) {
      const targetHash =
        rule.scope === "template" && rule.template_id
          ? hashFor("templates", { id: rule.template_id, tab: "control" })
          : "";
      entries.push({
        label: "联动控制模板 control_template_id",
        value: targetHash
          ? linkButton(rule.control_template_id, targetHash, "rule-target-control-link")
          : el("span", { class: "el-mono" }, rule.control_template_id),
      });
    }
    if (rule.type === "set_virtual_point" && rule.value !== undefined) {
      entries.push({
        label: "写入值",
        value: el("span", { class: "el-mono" }, fmtValue(rule.value)),
        mono: true,
      });
    }
    return entries;
  }

  function renderRuleDetail() {
    const rule = state.rules.find((item) => item.id === state.selectedRuleId) || null;
    jsonDetailBody.replaceChildren();

    if (!state.loaded && !state.loadError) {
      jsonDetailBody.append(loadingState("正在加载规则详情…"));
      return;
    }
    if (!rule) {
      jsonDetailBody.append(
        emptyState({
          icon: "panel-right",
          title: state.loadError && !state.loaded ? "规则详情不可用" : "选择规则查看详情",
          description:
            state.loadError && !state.loaded
              ? "规则数据加载失败，请刷新后重试。"
              : "点击左侧规则行，查看嵌套条件 AST、目标动作与冷却配置。",
          testId: "rule-detail-empty",
          className: "el-rules-detail-empty",
        }),
      );
      return;
    }

    const meta = ruleTypeMeta(rule.type);
    const titleRow = el(
      "div",
      { class: "el-hstack el-wrap el-gap-4 el-rules-detail-title-row" },
      el(
        "h3",
        { class: "el-rules-detail-title", testId: "rule-detail-title", style: { margin: "0", minWidth: "0" } },
        rule.name,
      ),
      badge(meta.label, meta.tone, { icon: meta.icon }),
      rule.scope === "template"
        ? badge(rule.template_name || rule.scope_label || "模板派生", "info", { icon: "layers" })
        : badge("全局", "neutral", { icon: "globe" }),
    );
    const heading = el(
      "div",
      { class: "el-rules-detail-heading", style: { flex: "1 1 220px", minWidth: "0" } },
      titleRow,
      el(
        "div",
        { class: "el-caption el-muted el-mono", style: { overflowWrap: "anywhere" } },
        rule.id,
      ),
    );
    const head = el(
      "div",
      { class: "el-hstack el-wrap el-gap-8 el-rules-detail-head", style: { alignItems: "flex-start" } },
      heading,
      createRuleToggle(rule, { testId: "rule-detail-toggle", label: "启用" }),
    );
    jsonDetailBody.append(head);

    if (rule.description) {
      jsonDetailBody.append(
        el(
          "p",
          {
            class: "el-rules-description",
            style: {
              margin: "0",
              minWidth: "0",
              color: "var(--godesk-muted)",
              fontSize: "var(--el-text-compact)",
              lineHeight: "1.25rem",
              overflowWrap: "anywhere",
            },
          },
          rule.description,
        ),
      );
    }

    const astSection = section(
      "条件表达式 AST",
      astTree(astDisplayTree(rule.when), { testId: "rule-ast", ariaLabel: `规则 ${rule.id} 的条件表达式` }),
      {
        description: astSummary(rule.when),
        testId: "rule-ast-section",
      },
    );
    jsonDetailBody.append(astSection);

    const actionChildren = [
      el(
        "p",
        {
          class: "el-rules-action-desc",
          style: {
            margin: "0",
            minWidth: "0",
            color: "var(--godesk-muted)",
            fontSize: "var(--el-text-compact)",
            lineHeight: "1.25rem",
            overflowWrap: "anywhere",
          },
        },
        meta.description,
      ),
      kvList(targetEntries(rule)),
    ];
    if (rule.params && typeof rule.params === "object" && Object.keys(rule.params).length > 0) {
      actionChildren.push(
        codeBlock(JSON.stringify(rule.params, null, 2), {
          title: "动作参数 params",
          copyable: true,
          maxHeight: 180,
          testId: "rule-action-params",
        }),
      );
    }
    jsonDetailBody.append(
      section("动作与目标", actionChildren, {
        description: "目标动作通过配置草稿提交，发布后按新版本生效。",
      }),
    );
    jsonDetailBody.append(cooldownSection(rule));
  }

  /* ------------------------------ 脚本详情 ------------------------------ */

  function scriptTriggerSection(script) {
    const trigger = script.trigger && typeof script.trigger === "object" ? script.trigger : {};
    const meta = triggerMeta(trigger.mode);
    const children = [triggerValue(trigger.mode)];
    if (trigger.mode === "on_point_change") {
      children.push(
        el(
          "div",
          { class: "el-caption el-muted" },
          `监听 ${fmtInt(scriptPointList(script).length)} 个测点；任一测点变化即投递脚本事件。`,
        ),
      );
      children.push(triggerPointsNode(script));
    } else if (trigger.mode === "on_interval") {
      const interval = num(trigger.interval_ms, 0);
      children.push(
        kvList([
          {
            label: "执行周期",
            value: interval > 0 ? `${fmtDuration(interval)} · ${fmtInt(interval)} ms` : "未设置",
            mono: true,
          },
        ]),
      );
    } else if (trigger.mode === "on_control") {
      const controlId = trigger.control_template_id ? String(trigger.control_template_id) : "";
      children.push(
        kvList([
          {
            label: "控制模板",
            value: controlId
              ? linkButton(controlId, hashFor("templates", { tab: "control" }), "script-control-link")
              : el("span", { class: "el-muted" }, "未绑定"),
          },
        ]),
      );
    }
    return section("触发器", children, {
      description: meta.description,
      testId: "script-trigger-section",
    });
  }

  function scriptLimitsSection(script) {
    return section(
      "沙箱安全限额",
      [
        limitChips(script.limits, "el-rules-detail-limits"),
        el(
          "p",
          {
            class: "el-rules-sandbox-note el-rules-detail-sandbox-note",
            style: {
              margin: "0",
              minWidth: "0",
              color: "var(--godesk-muted)",
              fontSize: "var(--el-text-caption)",
              lineHeight: "1.25rem",
              overflowWrap: "anywhere",
            },
          },
          "内存为 Go 堆软约束、非硬隔离；执行超时会中断本次脚本，栈深、队列与限流共同防止事件风暴拖垮宿主。",
        ),
      ],
      {
        description: "脚本在宿主的 Lua 沙箱中执行；以下为全局运行时保护参数。",
        testId: "script-limits-section",
      },
    );
  }

  function scriptCountersSection(script) {
    const counters = script.counters && typeof script.counters === "object" ? script.counters : {};
    const triggered = num(counters.triggered_total, 0);
    const dropped = num(counters.dropped_total, 0);
    const errors = num(counters.error_total, 0);
    const last = counters.last_triggered_at;
    return section(
      "运行统计",
      kvList([
        { label: "触发总次数", value: `${fmtInt(triggered)} 次`, mono: true },
        {
          label: "丢弃次数",
          value: `${fmtInt(dropped)} 次`,
          mono: true,
          tone: dropped > 0 ? "warning" : undefined,
        },
        {
          label: "错误次数",
          value: `${fmtInt(errors)} 次`,
          mono: true,
          tone: errors > 0 ? "danger" : undefined,
        },
        {
          label: "最近触发",
          value:
            last === null || last === undefined
              ? "从未触发"
              : `${fmtDateTime(last)}（${fmtRelative(last)}）`,
          mono: last !== null && last !== undefined,
          title: last === null || last === undefined ? "" : fmtDateTime(last),
        },
      ]),
      { testId: "script-counters-section" },
    );
  }

  function scriptCodeSection(script) {
    const code = typeof script.code === "string" && script.code.trim() !== "" ? script.code : "";
    if (!code) {
      return section("Lua 代码", el("div", { class: "el-muted el-caption" }, "该脚本未提供代码内容。"), {
        testId: "script-code-section",
      });
    }
    return section(
      "Lua 代码",
      codeBlock(code, {
        title: `script · ${script.id}`,
        copyable: true,
        maxHeight: 360,
        testId: "script-code",
      }),
      {
        description: "代码为只读展示；使用复制按钮可粘贴到外部编辑器审阅。",
        testId: "script-code-section",
      },
    );
  }

  function renderScriptDetail() {
    const script = state.scripts.find((item) => item.id === state.selectedScriptId) || null;
    scriptDetailBody.replaceChildren();

    if (!state.loaded && !state.loadError) {
      scriptDetailBody.append(loadingState("正在加载脚本详情…"));
      return;
    }
    if (!script) {
      scriptDetailBody.append(
        emptyState({
          icon: "panel-right",
          title: state.loadError && !state.loaded ? "脚本详情不可用" : "选择脚本查看详情",
          description:
            state.loadError && !state.loaded
              ? "脚本数据加载失败，请刷新后重试。"
              : "点击左侧脚本行，查看触发器、沙箱限额、运行计数与 Lua 代码。",
          testId: "script-detail-empty",
          className: "el-rules-detail-empty",
        }),
      );
      return;
    }

    const meta = triggerMeta(script.trigger ? script.trigger.mode : "");
    const titleRow = el(
      "div",
      { class: "el-hstack el-wrap el-gap-4 el-rules-detail-title-row" },
      el(
        "h3",
        { class: "el-rules-detail-title", testId: "script-detail-title", style: { margin: "0", minWidth: "0" } },
        script.name,
      ),
      badge(meta.label, meta.tone, { icon: meta.icon }),
      script.scope === "template"
        ? badge(script.template_name || script.scope_label || "模板派生", "info", { icon: "layers" })
        : badge("全局", "neutral", { icon: "globe" }),
      badge(script.enabled ? "启用" : "停用", script.enabled ? "success" : "disabled", {
        icon: script.enabled ? "check" : "pause",
      }),
    );
    scriptDetailBody.append(
      el(
        "div",
        { class: "el-rules-detail-heading", style: { minWidth: "0" } },
        titleRow,
        el(
          "div",
          { class: "el-caption el-muted el-mono", style: { overflowWrap: "anywhere" } },
          script.id,
        ),
      ),
    );
    if (script.description) {
      scriptDetailBody.append(
        el(
          "p",
          {
            class: "el-rules-description",
            style: {
              margin: "0",
              minWidth: "0",
              color: "var(--godesk-muted)",
              fontSize: "var(--el-text-compact)",
              lineHeight: "1.25rem",
              overflowWrap: "anywhere",
            },
          },
          script.description,
        ),
      );
    }
    scriptDetailBody.append(scriptTriggerSection(script));
    scriptDetailBody.append(scriptLimitsSection(script));
    scriptDetailBody.append(scriptCountersSection(script));
    scriptDetailBody.append(scriptCodeSection(script));
  }

  /* ------------------------------ 整体渲染 ------------------------------ */

  function renderAll(options) {
    const opts = options || {};
    const saved = opts.savedScrolls || captureListScrolls();
    renderRuleList(saved.json);
    renderScriptList();
    renderRuleDetail();
    renderScriptDetail();
    syncTabBadges();
    syncPanes();
    syncFiltersUI();
    syncDraftChip();
    renderNotices();
    updateStatus();
  }

  /* ------------------------------ 数据加载 ------------------------------ */

  function runLoad(options) {
    const result = load(options);
    if (result && typeof result.catch === "function") {
      result.catch((error) => {
        if (destroyed) return;
        const message = error && error.message ? error.message : String(error);
        console.warn("[rules] 加载规则数据异常：" + message);
        notify(`加载规则数据异常：${message}`, { tone: "danger" });
      });
    }
  }

  async function load(options) {
    if (destroyed) return;
    const opts = options || {};
    const manual = opts.manual === true;
    if (state.loading) {
      state.queued = true;
      return;
    }
    if (!client || !client.rules || typeof client.rules.listRules !== "function" || typeof client.rules.listScripts !== "function") {
      state.loadError = new Error("规则数据服务不可用，请刷新页面重试。");
      state.loaded = false;
      console.warn("[rules] 规则数据服务不可用");
      renderAll();
      updateStatus();
      return;
    }

    state.loading = true;
    if (manual) setBusy(refreshBtn, true);
    try {
      const results = await Promise.allSettled([
        client.rules.listRules({ scope: "all" }),
        client.rules.listScripts({ scope: "all" }),
        client.system && typeof client.system.getHealth === "function"
          ? client.system.getHealth()
          : Promise.resolve(null),
        client.config && typeof client.config.getStatus === "function"
          ? client.config.getStatus()
          : Promise.resolve(null),
      ]);
      if (destroyed) return;

      const rulesResult = results[0];
      const scriptsResult = results[1];
      const healthResult = results[2];
      const statusResult = results[3];
      if (rulesResult.status === "rejected") throw rulesResult.reason;
      if (scriptsResult.status === "rejected") throw scriptsResult.reason;

      const saved = captureListScrolls();
      state.rules = Array.isArray(rulesResult.value) ? rulesResult.value : [];
      state.scripts = Array.isArray(scriptsResult.value) ? scriptsResult.value : [];
      if (healthResult.status === "fulfilled" && healthResult.value) {
        state.health = healthResult.value;
      }
      if (statusResult.status === "fulfilled" && statusResult.value) {
        state.draftStatus = statusResult.value;
      }
      const health = state.health;
      state.readonly = Boolean(health && health.status === "offline");
      state.storageDegraded = Boolean(health && health.storage_degraded);
      state.loaded = true;
      state.loadError = null;
      state.updatedAt = Date.now();
      ensureSelections();
      renderAll({ savedScrolls: saved });
    } catch (error) {
      if (destroyed) return;
      state.loadError = error || new Error("加载规则数据失败");
      const message = error && error.message ? error.message : String(error);
      console.warn("[rules] 规则数据加载失败：" + message);
      if (!state.loaded) {
        renderFatal(state.loadError);
      } else {
        renderLists();
        renderNotices();
        updateStatus();
      }
      if (manual) notify(`刷新失败：${message}`, { tone: "danger" });
    } finally {
      state.loading = false;
      if (destroyed) return;
      if (manual) setBusy(refreshBtn, false);
      if (state.queued) {
        state.queued = false;
        scheduleRefresh(0);
      }
    }
  }

  function renderFatal(error) {
    jsonTableWrap = null;
    jsonListSummary.textContent = "加载失败";
    scriptListSummary.textContent = "加载失败";
    jsonListBody.replaceChildren(
      el(
        "div",
        { class: "el-rules-load-error", testId: "rule-load-error", style: { padding: "12px" } },
        errorState(error, () => runLoad({ manual: true })),
      ),
    );
    scriptListBody.replaceChildren(
      el(
        "div",
        { class: "el-rules-load-error", testId: "script-load-error", style: { padding: "12px" } },
        errorState(error, () => runLoad({ manual: true })),
      ),
    );
    jsonDetailBody.replaceChildren(
      emptyState({
        icon: "panel-right",
        title: "规则详情不可用",
        description: "数据加载失败，请重试。",
        testId: "rule-detail-empty",
        className: "el-rules-detail-empty",
      }),
    );
    scriptDetailBody.replaceChildren(
      emptyState({
        icon: "panel-right",
        title: "脚本详情不可用",
        description: "数据加载失败，请重试。",
        testId: "script-detail-empty",
        className: "el-rules-detail-empty",
      }),
    );
    updateStatus();
  }

  function scheduleRefresh(delay) {
    if (destroyed || refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = 0;
      if (!destroyed) runLoad({});
    }, Math.max(0, Number(delay) || 0));
  }

  /* ------------------------------ 事件订阅 ------------------------------ */

  function onDraftEvent(payload) {
    if (destroyed) return;
    if (payload && typeof payload === "object") {
      state.draftStatus = payload;
      syncDraftChip();
      renderNotices();
    }
    if (Date.now() - lastLocalWriteAt < 600) return;
    scheduleRefresh(220);
  }

  function onHealthEvent(payload) {
    if (destroyed || !state.loaded || !payload || typeof payload !== "object") return;
    const previousReadonly = state.readonly;
    const previousStorage = state.storageDegraded;
    state.health = payload;
    state.readonly = payload.status === "offline";
    state.storageDegraded = Boolean(payload.storage_degraded);
    if (previousReadonly !== state.readonly || previousStorage !== state.storageDegraded) {
      renderLists();
      renderRuleDetail();
      renderScriptDetail();
      renderNotices();
      updateStatus();
    }
  }

  function onScenarioEvent() {
    if (destroyed) return;
    scheduleRefresh(0);
  }

  if (client && typeof client.on === "function") {
    try {
      unsubscribes.push(client.on("draft", onDraftEvent));
      unsubscribes.push(client.on("health", onHealthEvent));
      unsubscribes.push(client.on("scenario", onScenarioEvent));
    } catch (error) {
      console.warn("[rules] 数据事件订阅失败：" + (error && error.message ? error.message : error));
    }
  }

  if (typeof ctx.onLayout === "function") {
    layoutUnsub = ctx.onLayout((nextBreakpoint) => {
      if (destroyed) return;
      state.bp = nextBreakpoint || state.bp;
      applyLayout();
    });
  }

  /* ------------------------------ 对外句柄 ------------------------------ */

  runLoad({});

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = 0;
      }
      if (queryTimer) {
        clearTimeout(queryTimer);
        queryTimer = 0;
      }
      if (layoutUnsub) {
        try {
          layoutUnsub();
        } catch (error) {
          console.warn("[rules] 布局订阅清理失败：" + (error && error.message ? error.message : error));
        }
        layoutUnsub = null;
      }
      for (const unsubscribe of unsubscribes.splice(0)) {
        try {
          if (typeof unsubscribe === "function") unsubscribe();
        } catch (error) {
          console.warn("[rules] 数据订阅清理失败：" + (error && error.message ? error.message : error));
        }
      }
      savingRuleIds.clear();
    },
    focusSearch() {
      if (destroyed || !searchField || !searchField.input) return false;
      try {
        searchField.input.focus();
        searchField.input.select();
        return true;
      } catch {
        return false;
      }
    },
  };
}
