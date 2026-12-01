/**
 * web/views/templates.js — 设备模板编辑（左侧模板/版本库 + 右侧六页签结构化编辑器）。
 *
 * 所有编辑均通过 DataClient 写入全局草稿（config.updateDraft 的 templates 路径），
 * 不直接修改 active 配置；订阅 draft/health 事件做合并刷新并保留选中、筛选与滚动。
 */

import {
  el,
  icon,
  button,
  iconButton,
  badge,
  tabs,
  spacer,
  searchInput,
  segmented,
  select,
  input,
  textarea,
  field,
  formGrid,
  checkbox,
  toggle,
  kvList,
  section,
  table,
  rangeBar,
  emptyState,
  loadingState,
  errorState,
  toast,
  openModal,
  confirmDialog,
  setBusy,
  codeBlock,
  jsonBlock,
  banner,
} from "../components.js";
import {
  fmtNumber,
  fmtInt,
  fmtValue,
  fmtDateTime,
  taskModeLabel,
  fcName,
  parseHex,
  topoSortVirtualPoints,
  deepClone,
  sameJSON,
} from "../format.js";

/* -------------------------------------------------------------------------- */
/* 常量                                                                        */
/* -------------------------------------------------------------------------- */

const DATA_TYPES = [
  "bool",
  "int16",
  "uint16",
  "int32",
  "uint32",
  "int64",
  "uint64",
  "float32",
  "float64",
  "string",
];
const BYTE_ORDERS = ["ABCD", "CDAB", "BADC", "DCBA"];
const TASK_MODES = ["periodic", "conditional", "event"];
const PRIORITIES = ["high", "normal", "low"];
const HISTORY_POLICIES = ["none", "periodic", "on_change", "deadband", "all", "on_event"];
const CONDITION_OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "changed", "rising_edge", "falling_edge", "quality_is"];
const RULE_TYPES = ["conditional_task", "event_task", "set_virtual_point", "trigger_control"];
const SOURCE_TYPES = ["expression", "lua"];
const STEP_TYPES = ["modbus_write", "delay", "read_back", "check_point"];
const FC_READ = [1, 2, 3, 4];
const FC_WRITE = [5, 6, 15, 16];
const ID_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/;
const PARAM_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const DATA_REGS = { bool: 1, int16: 1, uint16: 1, int32: 2, uint32: 2, int64: 4, uint64: 4, float32: 2, float64: 4, string: 1 };
const HISTORY_LABELS = {
  none: "不记录",
  periodic: "周期落盘",
  on_change: "变化时",
  deadband: "死区",
  all: "全部",
  on_event: "事件触发",
};
const PRIORITY_LABELS = { high: "高", normal: "普通", low: "低" };
const MODE_TONE = { periodic: "info", conditional: "warning", event: "accent" };
const SOURCE_LABELS = { expression: "表达式", lua: "Lua" };
const RULE_TYPE_LABELS = {
  conditional_task: "条件采集",
  event_task: "事件采集",
  set_virtual_point: "虚拟点赋值",
  trigger_control: "联动控制",
};
const STEP_TYPE_LABELS = {
  modbus_write: "Modbus 写",
  delay: "延时",
  read_back: "读回确认",
  check_point: "测点检查",
};

const TAB_DEFS = [
  { id: "overview", label: "概览与参数", testId: "template-tab-overview" },
  { id: "tasks", label: "采集任务", testId: "template-tab-tasks" },
  { id: "points", label: "物理测点", testId: "template-tab-points" },
  { id: "virtual", label: "虚拟测点", testId: "template-tab-virtual" },
  { id: "control", label: "控制模板", testId: "template-tab-control" },
  { id: "script", label: "规则与脚本", testId: "template-tab-script" },
];
const TAB_IDS = new Set(TAB_DEFS.map((item) => item.id));

/* -------------------------------------------------------------------------- */
/* 纯工具                                                                      */
/* -------------------------------------------------------------------------- */

function keyOf(id, version) {
  return String(id) + "@" + String(version);
}

function splitKey(key) {
  const text = String(key || "");
  const at = text.indexOf("@");
  if (at < 0) return { id: text, version: "" };
  return { id: text.slice(0, at), version: text.slice(at + 1) };
}

function semverParts(version) {
  return String(version || "0.0.0")
    .split(".")
    .map((part) => Number(part) || 0);
}

function semverCompare(a, b) {
  const pa = semverParts(a);
  const pb = semverParts(b);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function bumpMinor(version) {
  const parts = semverParts(version);
  return parts[0] + "." + (parts[1] + 1) + "." + parts[2];
}

function newId(prefix, existing) {
  const used = existing instanceof Set ? existing : new Set(Array.isArray(existing) ? existing : []);
  let index = 1;
  while (used.has(prefix + index)) index += 1;
  return prefix + index;
}

function toNumberOr(value, fallback) {
  const text = value === null || value === undefined ? "" : String(value).trim();
  if (text === "") return fallback;
  const number = Number(text);
  return Number.isFinite(number) ? number : NaN;
}

function formatInterval(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return "—";
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60000) return `${(value / 1000).toFixed(value % 1000 === 0 ? 0 : 1)} s`;
  const minutes = Math.floor(value / 60000);
  const seconds = Math.round((value % 60000) / 1000);
  return seconds ? `${minutes}m ${String(seconds).padStart(2, "0")}s` : `${minutes}m`;
}

function literalText(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function parseLiteral(text) {
  const value = String(text === null || text === undefined ? "" : text).trim();
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "") return "";
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  return value;
}

function jsonText(value) {
  try {
    return JSON.stringify(value, (key, entry) => (typeof entry === "bigint" ? entry.toString() : entry), 2);
  } catch {
    return "[数据无法序列化]";
  }
}

function downloadJson(value, filename) {
  const text = jsonText(value);
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = el("a", { href: url, download: filename, "aria-hidden": "true", tabindex: "-1" });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* 忽略释放失败 */
    }
  }, 1000);
}

function readFileText(file) {
  if (!file) return Promise.reject(new Error("未选择文件"));
  if (typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
    reader.readAsText(file);
  });
}

function dataRegs(point) {
  const type = point && point.data_type;
  if (type === "string") {
    const length = Number(point.byte_len) || 2;
    return Math.max(1, Math.ceil(length / 2));
  }
  return DATA_REGS[type] || 1;
}

function pointTask(template, point) {
  return (template.tasks || []).find((task) => task && task.id === point.task_id) || null;
}

function pointProblem(template, point) {
  const task = pointTask(template, point);
  if (!task) return { label: "任务缺失", message: "关联 task_id 不存在：" + point.task_id };
  const start = Number(task.start_address);
  const quantity = Number(task.quantity);
  const address = Number(point.address);
  const regs = dataRegs(point);
  if (!Number.isInteger(address) || address < 0 || address > 65535) {
    return { label: "地址非法", message: "测点地址必须在 0–65535" };
  }
  if (address + regs > 65536) {
    return { label: "地址越界", message: `测点寄存器区间越过 65536（+${regs}）` };
  }
  if (!Number.isInteger(start) || !Number.isInteger(quantity) || quantity <= 0) {
    return { label: "任务区间非法", message: "任务起始地址或数量非法" };
  }
  if (address < start || address + regs > start + quantity) {
    return {
      label: "越界",
      message: `地址区间 [${address}, ${address + regs}) 不在任务 [${start}, ${start + quantity}) 内`,
    };
  }
  const fc = Number(task.function_code);
  if ((fc === 1 || fc === 2) && point.data_type !== "bool") {
    return { label: "功能码不兼容", message: "功能码 01/02 仅允许 bool 测点" };
  }
  return null;
}

function orderedTemplates(list) {
  const groups = new Map();
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || !item.id) continue;
    if (!groups.has(item.id)) groups.set(item.id, []);
    groups.get(item.id).push(item);
  }
  const out = [];
  for (const items of groups.values()) {
    items.sort((a, b) => semverCompare(a.version, b.version));
    out.push(...items);
  }
  return out;
}

function stripRuntime(raw) {
  const copy = deepClone(raw || {});
  delete copy.device_count;
  delete copy.device_ids;
  return copy;
}

function conditionText(when) {
  if (!when || typeof when !== "object") return "—";
  const parts = [];
  if (when.op) parts.push(when.op);
  if (when.point) parts.push(when.point);
  if (when.target_point_id) parts.push(when.target_point_id);
  if (Object.prototype.hasOwnProperty.call(when, "value") && when.value !== undefined) parts.push(literalText(when.value));
  return parts.length ? parts.join(" ") : "—";
}

function historySummary(history) {
  const policy = (history && history.policy) || "none";
  const label = HISTORY_LABELS[policy] || policy;
  if (policy === "deadband") {
    const deadband = history && history.deadband !== undefined ? fmtValue(history.deadband) : "—";
    const minInterval = history && history.min_interval_ms !== undefined ? formatInterval(history.min_interval_ms) : "—";
    return `${label} · ${deadband} / ${minInterval}`;
  }
  if (policy === "periodic") return `${label} · ${formatInterval(history && history.interval_ms)}`;
  return label;
}

function stepDefault(type, pointId) {
  if (type === "delay") return { id: "", type, delay_ms: 100 };
  if (type === "read_back") {
    return { id: "", type, function_code: 3, address: 0, data_type: "uint16", quantity: 1, expected_expr: "", timeout_ms: 1000 };
  }
  if (type === "check_point") return { id: "", type, point: pointId || "", op: "eq", value: true };
  return { id: "", type: "modbus_write", function_code: 6, address: 0, value_expr: "", timeout_ms: 1000 };
}

function taskLimitFor(fc) {
  if (fc === 1 || fc === 2) return 2000;
  if (fc === 3 || fc === 4) return 125;
  return null;
}

/* -------------------------------------------------------------------------- */
/* 视图                                                                        */
/* -------------------------------------------------------------------------- */

export function mount(root, ctx, route) {
  const dataClient = ctx.dataClient;
  let destroyed = false;
  let saveTimer = null;
  let hexTimer = null;
  let refreshTimer = null;
  let saveChain = Promise.resolve();
  let selectionToken = 0;
  let lastRefreshAt = 0;
  let lastLocalSaveAt = 0;
  let layoutUnsub = () => {};
  let hexPreviewEl = null;
  let hexErrorEl = null;
  let pointsTableSlot = null;
  let tabBodyEl = null;
  let panelEl = null;
  let tabsElRef = null;
  let draftBadgeSlot = null;
  let listSummaryEl = null;
  let countBadge = null;
  let searchField = null;
  let prevBp = null;
  const unsubs = [];
  const openModals = new Set();
  const rafIds = new Set();

  const routeQuery = (route && route.query) || {};
  const initialTab = TAB_IDS.has(routeQuery.tab) ? routeQuery.tab : "overview";

  const state = {
    templates: [],
    working: null,
    selectedKey: null,
    refs: { device_count: 0, device_ids: [] },
    activeTab: initialTab,
    search: "",
    pointFilter: "",
    taskFilter: "all",
    bp: typeof ctx.getBreakpoint === "function" ? ctx.getBreakpoint() : "lg",
    readonly: false,
    storageDegraded: false,
    health: null,
    draftStatus: null,
    validation: null,
    loadError: null,
    saving: 0,
    booted: false,
    duplicateBtn: null,
    newBtn: null,
    importBtn: null,
    hex: {
      input: "08 9D",
      dataType: "uint16",
      byteOrder: "ABCD",
      scale: "0.1",
      offset: "0",
      result: null,
      error: "",
      token: 0,
    },
  };

  /* ------------------------------ DOM 骨架 ------------------------------ */

  const view = el("div", { class: "el-view", data: { view: "templates" } });
  const title = el("h1", { class: "el-view-title", testId: "view-title" }, "设备模板");
  const heading = el(
    "div",
    { class: "el-view-heading" },
    title,
    el("span", { class: "el-view-subtitle" }, "模板库 · 草稿编辑 · 发布后生效"),
  );
  countBadge = el("span", { class: "el-template-count-badge" });
  const refreshBtn = iconButton("refresh-cw", "刷新模板库", () => void manualRefresh(refreshBtn), {
    size: "sm",
    testId: "template-refresh",
  });
  const toolbar = el(
    "div",
    { class: "el-view-toolbar" },
    heading,
    countBadge,
    spacer(),
    el("span", { class: "el-caption el-muted el-template-toolbar-hint" }, "所有编辑写入草稿"),
    refreshBtn,
  );

  const twoPane = el("div", { class: "el-two-pane" });
  twoPane.dataset.pane = "aside";
  const aside = el("div", { class: "el-pane-aside el-template-aside" });
  const main = el("div", { class: "el-pane-main el-template-main" });
  twoPane.append(aside, main);

  searchField = searchInput({
    value: state.search,
    placeholder: "搜索模板名称 / ID / 版本",
    ariaLabel: "搜索设备模板",
    testId: "template-search",
    onInput: (value) => {
      state.search = value;
      renderList();
    },
  });
  searchField.style.width = "100%";

  const newBtn = button("新建模板", {
    variant: "primary",
    size: "sm",
    icon: "plus",
    testId: "template-new",
    onClick: () => openNewTemplate(),
  });
  const importBtn = button("导入 JSON", {
    variant: "secondary",
    size: "sm",
    icon: "upload",
    iconOnly: true,
    title: "导入模板 JSON",
    testId: "template-import",
    onClick: () => openImportTemplate(),
  });
  const duplicateBtn = button("复制升版", {
    variant: "secondary",
    size: "sm",
    icon: "copy",
    iconOnly: true,
    title: "复制当前模板为新版本",
    testId: "template-duplicate",
    onClick: () => openDuplicateTemplate(),
  });
  state.newBtn = newBtn;
  state.importBtn = importBtn;
  state.duplicateBtn = duplicateBtn;

  listSummaryEl = el("div", { class: "el-caption el-muted el-template-list-summary" }, "正在加载模板…");
  const asideHead = el(
    "div",
    {
      class: "el-template-aside-head",
      style: {
        flex: "none",
        display: "flex",
        flexDirection: "column",
        gap: "6px",
        padding: "8px",
        borderBottom: "1px solid var(--godesk-divider)",
      },
    },
    searchField,
    el("div", { class: "el-template-actions el-hstack el-wrap" }, newBtn, importBtn, duplicateBtn),
    listSummaryEl,
  );
  const listEl = el("div", {
    class: "el-template-list",
    testId: "template-list",
    role: "group",
    "aria-label": "模板与版本列表",
    style: {
      flex: "1 1 auto",
      minHeight: "0",
      overflowY: "auto",
      overscrollBehavior: "contain",
      padding: "4px",
    },
  });
  aside.append(asideHead, listEl);

  const editorEl = el("div", {
    class: "el-template-editor",
    testId: "template-editor",
    style: { display: "flex", flexDirection: "column", flex: "1 1 auto", minWidth: "0", minHeight: "0" },
  });
  main.append(editorEl);

  const content = el("div", { class: "el-content is-fill" }, twoPane);
  view.append(toolbar, content);
  root.append(view);

  listEl.append(loadingState("正在加载模板库…"));
  editorEl.append(loadingState("正在加载设备模板…"));

  /* ------------------------------ 帧调度 ------------------------------ */

  function afterFrame(fn) {
    if (destroyed || typeof requestAnimationFrame !== "function") {
      if (!destroyed) fn();
      return;
    }
    const id = requestAnimationFrame(() => {
      rafIds.delete(id);
      if (!destroyed) fn();
    });
    rafIds.add(id);
  }

  /* ------------------------------ 错误与健康 ------------------------------ */

  function canEdit() {
    return !destroyed && !state.readonly && Boolean(state.working);
  }

  function handleError(error, label) {
    const message = error && error.message ? error.message : String(error || "");
    if (error && error.code === "CORE_OFFLINE") {
      if (!state.readonly) {
        state.readonly = true;
        updateActionAvailability();
        renderList();
        if (state.working) renderEditor({ preserveScroll: true });
      }
      toast("核心服务离线，模板编辑已切换为只读", { tone: "danger", title: label || "操作失败" });
      return;
    }
    console.warn(`[templates] ${label || "操作"}失败：${message}`);
    toast(`${label ? label + "：" : ""}${message || "操作失败"}`, { tone: "danger" });
  }

  function applyHealthFlags(health) {
    state.health = health || null;
    const nextReadonly = Boolean(health && health.status === "offline");
    const nextStorage = Boolean(health && (health.storage_degraded || health.history_degraded));
    const changed = nextReadonly !== state.readonly || nextStorage !== state.storageDegraded;
    state.readonly = nextReadonly;
    state.storageDegraded = nextStorage;
    if (changed) updateActionAvailability();
    return changed;
  }

  function updateActionAvailability() {
    if (state.newBtn) state.newBtn.disabled = state.readonly;
    if (state.importBtn) state.importBtn.disabled = state.readonly;
    if (state.duplicateBtn) state.duplicateBtn.disabled = state.readonly || !state.working;
  }

  async function retryOffline() {
    try {
      await dataClient.system.controlService("retry");
      toast("核心服务重试已受理", { tone: "info" });
    } catch (error) {
      handleError(error, "重试核心服务");
    }
  }

  /* ------------------------------ 草稿持久化 ------------------------------ */

  function templatePath(template) {
    return `templates.${template.id}@${template.version}`;
  }

  function enqueueSnapshot() {
    if (!canEdit()) return Promise.resolve(false);
    const snapshot = stripRuntime(state.working);
    const key = state.selectedKey;
    const run = saveChain.then(async () => {
      if (destroyed || state.selectedKey !== key) return false;
      state.saving += 1;
      try {
        const status = await dataClient.config.updateDraft(templatePath(snapshot), snapshot);
        if (destroyed) return true;
        state.draftStatus = status;
        lastLocalSaveAt = Date.now();
        updateDraftBadge();
        return true;
      } catch (error) {
        if (!destroyed) handleError(error, "保存模板草稿");
        return false;
      } finally {
        state.saving -= 1;
      }
    });
    saveChain = run.then(
      (value) => Boolean(value),
      () => false,
    );
    return run;
  }

  function invalidateValidation() {
    if (!state.validation) return;
    state.validation = null;
    const slots = editorEl
      ? editorEl.querySelectorAll('[data-testid="template-validation-result"], [data-testid="template-script-validation-result"]')
      : [];
    for (const slot of slots) {
      slot.replaceChildren(el("div", { class: "el-caption el-muted" }, "配置已修改，请重新校验。"));
    }
  }

  function scheduleSave() {
    if (!canEdit()) return;
    invalidateValidation();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void enqueueSnapshot();
    }, 300);
  }

  function persistImmediate() {
    invalidateValidation();
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    return enqueueSnapshot();
  }

  async function flushSaveNow() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await enqueueSnapshot();
    }
    await saveChain;
  }

  /* ------------------------------ 列表 ------------------------------ */

  function latestVersionMap() {
    const map = new Map();
    for (const item of state.templates) {
      const current = map.get(item.id);
      if (!current || semverCompare(item.version, current) > 0) map.set(item.id, item.version);
    }
    return map;
  }

  function renderList({ preserveScroll = true } = {}) {
    if (!listEl) return;
    const scrollTop = preserveScroll ? listEl.scrollTop : 0;
    const hadFocus = listEl.contains(document.activeElement);
    const latest = latestVersionMap();
    listEl.replaceChildren();
    listSummaryEl.textContent = state.templates.length
      ? `${state.templates.length} 个版本 · ${latest.size} 个模板`
      : "0 个模板 · 0 个版本";
    updateCountBadge();

    if (!state.templates.length) {
      const offline = state.readonly;
      listEl.append(
        emptyState({
          icon: "package",
          title: "模板库为空",
          description: offline ? "核心服务离线，暂不可新建或导入模板。" : "新建模板或从 JSON 导入，模板编辑仅写入草稿。",
          actions: [
            {
              label: "新建模板",
              icon: "plus",
              variant: "primary",
              testId: "template-empty-new",
              disabled: offline,
              onClick: () => openNewTemplate(),
            },
            {
              label: "导入 JSON",
              icon: "upload",
              variant: "secondary",
              testId: "template-empty-import",
              disabled: offline,
              onClick: () => openImportTemplate(),
            },
          ],
          testId: "template-list-empty",
        }),
      );
      if (hadFocus) searchField.input.focus();
      return;
    }

    const query = state.search.trim().toLowerCase();
    const filtered = state.templates.filter((item) => {
      if (!query) return true;
      return `${item.name || ""} ${item.id || ""} ${item.version || ""}`.toLowerCase().includes(query);
    });

    if (!filtered.length) {
      listEl.append(
        emptyState({
          icon: "search",
          title: "未找到匹配模板",
          description: `没有名称、ID 或版本包含“${state.search}”的模板。`,
          actions: [
            {
              label: "清除搜索",
              icon: "x",
              variant: "secondary",
              testId: "template-search-clear",
              onClick: () => {
                state.search = "";
                searchField.input.value = "";
                renderList();
                searchField.input.focus();
              },
            },
          ],
          testId: "template-search-empty",
        }),
      );
      if (hadFocus) searchField.input.focus();
      return;
    }

    for (const item of filtered) {
      const selected = keyOf(item.id, item.version) === state.selectedKey;
      const isLatest = latest.get(item.id) === item.version;
      const testId = isLatest
        ? `template-item-${item.id}`
        : `template-item-${item.id}-v${String(item.version).replace(/\./g, "-")}`;
      const hasRefs = Number(item.device_count) > 0;
      const row = el(
        "button",
        {
          class: ["el-template-item", selected && "is-active"],
          type: "button",
          testId,
          ariaPressed: selected ? "true" : "false",
          title: `${item.name || item.id} · ${item.id}@${item.version}`,
          data: { templateKey: keyOf(item.id, item.version) },
          style: {
            display: "flex",
            flexDirection: "column",
            alignItems: "stretch",
            gap: "2px",
            width: "100%",
            padding: "7px 8px",
            border: "0",
            borderBottom: "1px solid var(--godesk-divider)",
            borderRadius: "4px",
            background: selected ? "var(--godesk-selected)" : "transparent",
            color: "inherit",
            textAlign: "start",
            cursor: "pointer",
          },
          onClick: () => void selectTemplate(item.id, item.version, { user: true }),
        },
        el(
          "span",
          { class: "el-hstack el-wrap el-template-item-title-row" },
          el(
            "span",
            { class: "el-template-item-name el-truncate", style: { flex: "1 1 110px", fontWeight: "600" } },
            item.name || item.id,
          ),
          badge(`v${item.version}`, selected ? "accent" : "neutral", { mono: true }),
        ),
        el(
          "span",
          { class: "el-hstack el-wrap el-template-item-meta" },
          el("span", { class: "el-mono el-caption el-muted" }, item.id),
          el("span", { class: "el-caption el-muted" }, `${fmtInt(item.task_count)} 任务 · ${fmtInt(item.point_count)} 测点`),
          el("span", { class: "el-caption el-muted" }, `${fmtInt(item.virtual_point_count)} 虚拟 · ${fmtInt(item.control_count)} 控制`),
        ),
        el(
          "span",
          {
            class: "el-hstack el-template-item-note el-caption",
            style: { color: hasRefs ? "var(--godesk-warning)" : "var(--godesk-muted)", gap: "4px" },
          },
          sizedIcon(hasRefs ? "shield" : "edit", 12),
          el(
            "span",
            { style: { flex: "1 1 auto", minWidth: "0", lineHeight: "1rem" } },
            hasRefs
              ? `引用 ${fmtInt(item.device_count)} 台设备 · 不可变快照，建议复制升版`
              : "未被设备引用 · 草稿可编辑",
          ),
        ),
      );
      listEl.append(row);
    }

    if (preserveScroll) listEl.scrollTop = scrollTop;
    if (hadFocus) {
      const active = listEl.querySelector(".el-template-item.is-active");
      if (active) active.focus();
      else searchField.input.focus();
    }
    updateActionAvailability();
  }

  function scrollSelectedIntoView() {
    if (!listEl) return;
    const row = Array.from(listEl.querySelectorAll(".el-template-item")).find(
      (node) => node.dataset && node.dataset.templateKey === state.selectedKey,
    );
    if (row && typeof row.scrollIntoView === "function") {
      try {
        row.scrollIntoView({ block: "nearest" });
      } catch {
        /* 忽略滚动定位异常 */
      }
    }
  }

  function syncListSelection() {
    if (!listEl) return;
    for (const row of listEl.querySelectorAll(".el-template-item")) {
      const selected = row.dataset ? row.dataset.templateKey === state.selectedKey : false;
      row.classList.toggle("is-active", selected);
      row.setAttribute("aria-pressed", selected ? "true" : "false");
      row.style.background = selected ? "var(--godesk-selected)" : "transparent";
      const versionBadge = row.querySelector(".el-badge");
      if (versionBadge) {
        versionBadge.setAttribute("data-tone", selected ? "accent" : "neutral");
        versionBadge.classList.toggle("el-badge--accent", selected);
        versionBadge.classList.toggle("el-badge--neutral", !selected);
      }
    }
    updateActionAvailability();
  }

  function updateCountBadge() {
    if (!countBadge) return;
    const versions = state.templates.length;
    const templates = new Set(state.templates.map((item) => item.id)).size;
    countBadge.replaceChildren(
      badge(`${fmtInt(templates)} 个模板 · ${fmtInt(versions)} 个版本`, state.readonly ? "warning" : "neutral", {
        icon: state.readonly ? "power" : "package",
      }),
    );
  }

  function updateDraftBadge() {
    if (!draftBadgeSlot || !draftBadgeSlot.isConnected) return;
    draftBadgeSlot.replaceChildren(draftBadgeNode());
  }

  function draftBadgeNode() {
    const status = state.draftStatus;
    if (!status) return badge("草稿状态未知", "neutral");
    if (status.conflict) return badge("草稿冲突 · 需合并", "danger", { icon: "alert-triangle" });
    if (status.dirty) {
      return badge(`草稿未发布 · ${fmtInt(status.changed_count)} 项变更`, "warning", { icon: "edit" });
    }
    return badge(`配置已同步 · Rev #${fmtInt(status.active_revision)}`, "success", { icon: "check-circle" });
  }

  /* ------------------------------ 选择与载入 ------------------------------ */

  async function selectTemplate(id, version, options = {}) {
    if (!options.initial) await flushSaveNow();
    if (destroyed) return false;
    if (options.user && state.bp === "sm") twoPane.dataset.pane = "main";
    return loadTemplate(id, version, options);
  }

  async function loadTemplate(id, version, options = {}) {
    const token = ++selectionToken;
    state.selectedKey = keyOf(id, version);
    state.loadError = null;
    state.working = null;
    state.validation = null;
    editorEl.replaceChildren(loadingState("正在加载模板…"));
    syncListSelection();
    updateActionAvailability();
    try {
      const raw = await dataClient.templates.getTemplate(id, version);
      if (token !== selectionToken || destroyed) return false;
      state.working = stripRuntime(raw);
      state.refs = {
        device_count: Number(raw.device_count) || 0,
        device_ids: Array.isArray(raw.device_ids) ? raw.device_ids.slice() : [],
      };
      if (options.tab && TAB_IDS.has(options.tab)) state.activeTab = options.tab;
      renderEditor();
      syncListSelection();
      afterFrame(() => scrollSelectedIntoView());
      updateActionAvailability();
      if (options.reveal && state.bp === "sm") twoPane.dataset.pane = "main";
      if (options.updateQuery !== false) {
        ctx.setQuery({ id: state.working.id, version: state.working.version, tab: state.activeTab });
      }
      return true;
    } catch (error) {
      if (token !== selectionToken || destroyed) return false;
      state.loadError = error;
      renderEditorError(error, () => void loadTemplate(id, version, options));
      syncListSelection();
      return false;
    }
  }

  async function reloadTemplatesAndSelect(id, version, options = {}) {
    try {
      const list = await dataClient.templates.listTemplates();
      if (destroyed) return;
      state.templates = orderedTemplates(list);
      renderList({ preserveScroll: true });
      await selectTemplate(id, version, { user: options.user !== false, updateQuery: true });
    } catch (error) {
      if (!destroyed) handleError(error, "刷新模板库");
    }
  }

  function pickInitialRecord(id, version) {
    if (!state.templates.length) return null;
    if (id) {
      const group = state.templates.filter((item) => item.id === id);
      if (group.length) {
        if (version) return group.find((item) => item.version === version) || group[group.length - 1];
        return group[group.length - 1];
      }
    }
    const firstId = state.templates[0].id;
    const group = state.templates.filter((item) => item.id === firstId);
    return group[group.length - 1] || state.templates[0];
  }

  /* ------------------------------ 编辑器骨架 ------------------------------ */

  function renderEditorEmpty() {
    const emptyLibrary = state.templates.length === 0;
    editorEl.replaceChildren(
      el(
        "div",
        { class: "el-template-editor-empty", style: { padding: "20px", overflowY: "auto" } },
        emptyState({
          icon: "package",
          title: state.readonly ? "核心离线 · 模板只读" : emptyLibrary ? "模板库为空" : "尚未选择模板",
          description: state.readonly
            ? "已加载最后已知模板数据；服务恢复后可继续编辑。"
            : emptyLibrary
              ? "在左侧新建模板或从 JSON 导入，编辑内容仅写入草稿。"
              : "在左侧选择模板，或新建 / 导入模板开始编辑。",
          testId: "template-empty-state",
        }),
      ),
    );
  }

  function renderEditorError(error, retry) {
    editorEl.replaceChildren(
      el(
        "div",
        { class: "el-template-editor-error", style: { padding: "20px", overflowY: "auto" }, testId: "template-editor-error" },
        errorState(error, retry),
      ),
    );
  }

  function renderEditor({ preserveScroll = true } = {}) {
    const previousScroll = preserveScroll && tabBodyEl && tabBodyEl.isConnected ? tabBodyEl.scrollTop : 0;
    editorEl.replaceChildren();
    tabBodyEl = null;
    panelEl = null;
    draftBadgeSlot = null;
    if (!state.working) {
      renderEditorEmpty();
      return;
    }
    const t = state.working;
    const hasRefs = state.refs.device_count > 0;
    const versions = state.templates.filter((item) => item.id === t.id);
    versions.sort((a, b) => semverCompare(a.version, b.version));

    const backBtn = el(
      "button",
      {
        class: "el-device-back el-template-back",
        type: "button",
        testId: "template-back",
        onClick: () => {
          twoPane.dataset.pane = "aside";
          searchField.input.focus();
        },
      },
      sizedIcon("chevron-left", 14),
      el("span", null, "模板列表"),
    );

    draftBadgeSlot = el("span", { class: "el-template-draft-slot" });
    draftBadgeSlot.append(draftBadgeNode());

    // 核心离线：仅保留全局离线横幅，视图内降级为页头状态标签（testId 保留供回归定位）。
    const offlineTag = state.readonly
      ? el(
          "span",
          {
            class: "el-template-offline-tag el-hstack el-gap-4",
            testId: "template-offline-notice",
            role: "status",
            title: "核心服务离线：已保留最后已知模板数据；新建、导入、复制与保存被禁用，若仍触发将返回 CORE_OFFLINE。",
          },
          badge("已冻结 · 模板只读", "warning", { icon: "power" }),
          iconButton("refresh-cw", "重试连接核心服务", () => void retryOffline(), {
            size: "sm",
            testId: "template-offline-retry",
            title: "重试连接核心服务",
          }),
        )
      : null;

    const versionControl =
      versions.length > 1
        ? select({
            options: versions.map((item) => ({
              value: item.version,
              label: `v${item.version}${item.version === t.version ? "（当前）" : ""}`,
            })),
            value: t.version,
            ariaLabel: "切换模板版本",
            testId: "template-version-select",
            onChange: (value) => {
              if (value === t.version) return;
              void selectTemplate(t.id, value, { user: true });
            },
            mono: true,
          })
        : badge("唯一版本", "neutral");

    const head = el(
      "div",
      {
        class: "el-template-editor-head",
        style: {
          display: "flex",
          flexWrap: "wrap",
          alignItems: "flex-start",
          gap: "8px",
          padding: "8px 12px",
          borderBottom: "1px solid var(--godesk-divider)",
          flex: "none",
        },
      },
      backBtn,
      el(
        "div",
        { class: "el-template-head-main", style: { display: "flex", flexDirection: "column", gap: "3px", minWidth: "0", flex: "1 1 280px" } },
        el(
          "div",
          { class: "el-hstack el-wrap el-template-title-row" },
          el(
            "h2",
            { class: "el-template-title el-truncate", style: { margin: "0", fontSize: "0.9375rem", lineHeight: "1.375rem" } },
            t.name || t.id,
          ),
          badge(hasRefs ? `引用 ${fmtInt(state.refs.device_count)} 台设备` : "未被设备引用", hasRefs ? "info" : "neutral", {
            icon: hasRefs ? "shield" : "package",
          }),
          hasRefs ? badge("不可变快照 · 建议复制升版", "warning", { icon: "info" }) : null,
          draftBadgeSlot,
          offlineTag,
        ),
        el(
          "div",
          { class: "el-hstack el-wrap el-template-key-row" },
          el("span", { class: "el-mono el-caption el-muted" }, `${t.id}@${t.version}`),
          el("span", { class: "el-caption el-muted" }, `${fmtInt((t.tasks || []).length)} 任务 · ${fmtInt((t.points || []).length)} 测点 · ${fmtInt((t.virtual_points || []).length)} 虚拟 · ${fmtInt((t.control_templates || []).length)} 控制`),
          el("span", { class: "el-caption el-muted" }, "版本号只读：修改被引用模板请复制升版"),
        ),
        el("div", { class: "el-hstack el-wrap el-template-version-row" }, el("span", { class: "el-caption el-muted" }, "版本"), versionControl),
      ),
      el(
        "div",
        { class: "el-hstack el-wrap el-template-head-actions" },
        button("校验", {
          variant: "secondary",
          size: "sm",
          icon: "shield",
          testId: "template-validate",
          onClick: (event) => void runValidation(event.currentTarget),
        }),
        button("导出", {
          variant: "secondary",
          size: "sm",
          icon: "download",
          testId: "template-export",
          onClick: () => exportTemplate(),
        }),
      ),
    );

    const notices = el("div", { class: "el-template-notices" });
    if (state.storageDegraded) {
      const free = state.health && Number.isFinite(Number(state.health.disk_free_mb)) ? fmtNumber(state.health.disk_free_mb, 1) + " MB" : "未知";
      notices.append(
        banner({
          tone: "warning",
          icon: "hard-drive",
          title: "存储降级 · 历史写入暂停",
          message: `磁盘剩余 ${free}，模板草稿仍可编辑，但发布可能因存储不可用失败。`,
          testId: "template-storage-notice",
          className: "el-banner--context",
        }),
      );
    }

    const tabsEl = tabs(
      TAB_DEFS.map((item) => ({ id: item.id, label: item.label, testId: item.testId })),
      state.activeTab,
      (id) => switchTab(id),
      { ariaLabel: "模板编辑分区", testId: "template-tabs" },
    );

    tabsElRef = tabsEl;
    tabBodyEl = el("div", {
      class: "el-template-tabbody",
      style: { flex: "1 1 auto", minHeight: "0", overflowY: "auto", overscrollBehavior: "contain", padding: "10px 12px" },
    });
    panelEl = el("div", { class: "el-tabpanel", testId: "template-panel" });
    tabBodyEl.append(panelEl);

    editorEl.append(head, notices, el("div", { class: "el-template-tabs", style: { flex: "none" } }, tabsEl), tabBodyEl);
    renderTabPanel({ preserveScroll: false });
    if (preserveScroll && previousScroll > 0) {
      afterFrame(() => {
        if (tabBodyEl && tabBodyEl.isConnected) tabBodyEl.scrollTop = previousScroll;
      });
    }
    updateActionAvailability();
  }

  function switchTab(id) {
    if (!TAB_IDS.has(id) || !state.working) return;
    state.activeTab = id;
    renderTabPanel();
    ctx.setQuery({ id: state.working.id, version: state.working.version, tab: id });
  }

  function renderTabPanel({ preserveScroll = true } = {}) {
    if (!panelEl || !tabBodyEl) return;
    panelEl.setAttribute("role", "tabpanel");
    if (tabsElRef) {
      const panelId = tabsElRef.panelId(state.activeTab);
      const tabId = tabsElRef.tabId(state.activeTab);
      if (panelId) panelEl.id = panelId;
      if (tabId) panelEl.setAttribute("aria-labelledby", tabId);
    }
    const scrollTop = preserveScroll ? tabBodyEl.scrollTop : 0;
    hexPreviewEl = null;
    hexErrorEl = null;
    pointsTableSlot = null;
    let contentNode;
    try {
      contentNode = renderTabContent();
    } catch (error) {
      console.warn("[templates] 渲染模板页签失败：" + (error && error.message ? error.message : error));
      contentNode = el(
        "div",
        { class: "el-template-tab-error" },
        errorState(error, () => renderTabPanel({ preserveScroll: false })),
      );
    }
    panelEl.replaceChildren(contentNode);
    if (preserveScroll) {
      afterFrame(() => {
        if (tabBodyEl && tabBodyEl.isConnected) tabBodyEl.scrollTop = scrollTop;
      });
    }
  }

  function renderTabContent() {
    if (!state.working) return el("div");
    switch (state.activeTab) {
      case "tasks":
        return renderTasksTab();
      case "points":
        return renderPointsTab();
      case "virtual":
        return renderVirtualTab();
      case "control":
        return renderControlTab();
      case "script":
        return renderScriptTab();
      case "overview":
      default:
        return renderOverviewTab();
    }
  }

  /* ------------------------------ 通用小部件 ------------------------------ */

  function sizedIcon(name, size) {
    const node = icon(name, size);
    node.style.width = size + "px";
    node.style.height = size + "px";
    node.style.flex = "0 0 auto";
    return node;
  }

  function labeled(labelText, control) {
    return el("label", { class: "el-field el-template-inline-field" }, el("span", { class: "el-field-label" }, labelText), control);
  }

  function hintText(text) {
    return el("div", { class: "el-caption el-muted el-template-hint" }, text);
  }

  function validationResultNode(result) {
    if (!result) {
      return el("div", { class: "el-caption el-muted" }, "尚未执行校验。校验会检查任务区间、测点地址、依赖环、控制步骤与规则引用。");
    }
    const box = el("div", { class: "el-vstack el-template-validation", style: { gap: "6px" } });
    box.append(
      el(
        "div",
        { class: "el-hstack el-wrap" },
        badge(result.valid ? "校验通过" : `${fmtInt(result.errors.length)} 项错误`, result.valid ? "success" : "danger", {
          icon: result.valid ? "check-circle" : "x-circle",
        }),
        badge(`${fmtInt(result.warnings.length)} 项警告`, result.warnings.length ? "warning" : "neutral"),
        result.checked_at ? el("span", { class: "el-caption el-muted" }, `检查于 ${fmtDateTime(result.checked_at)}`) : null,
      ),
    );
    const entries = [
      ...(result.errors || []).map((item) => ({ tone: "danger", label: "错误", item })),
      ...(result.warnings || []).map((item) => ({ tone: "warning", label: "警告", item })),
    ];
    if (!entries.length) {
      box.append(el("div", { class: "el-caption el-muted" }, "未发现错误或警告。"));
    } else {
      for (const entry of entries.slice(0, 80)) {
        box.append(
          el(
            "div",
            { class: "el-hstack el-wrap el-template-validation-row", style: { alignItems: "flex-start" } },
            badge(entry.label, entry.tone),
            el("span", { class: "el-mono el-caption", style: { flex: "0 1 auto", overflowWrap: "anywhere" } }, entry.item.path || "—"),
            el("span", { class: "el-caption", style: { flex: "1 1 180px" } }, entry.item.message || ""),
          ),
        );
      }
      if (entries.length > 80) {
        box.append(el("div", { class: "el-caption el-muted" }, `其余 ${entries.length - 80} 条已省略。`));
      }
    }
    return box;
  }

  async function runValidation(btn) {
    if (!state.working) return;
    setBusy(btn, true);
    try {
      const result = await dataClient.templates.validateTemplate(stripRuntime(state.working));
      if (destroyed) return;
      state.validation = result;
      toast(result.valid ? "模板静态校验通过" : `模板校验失败：${fmtInt(result.errors.length)} 项错误`, {
        tone: result.valid ? "success" : "warning",
      });
      renderTabPanel();
    } catch (error) {
      if (!destroyed) handleError(error, "模板静态校验");
    } finally {
      if (btn.isConnected) setBusy(btn, false);
    }
  }

  function exportTemplate() {
    if (!state.working) return;
    try {
      const template = stripRuntime(state.working);
      const filename = `${template.id}@${template.version}.json`.replace(/[^a-zA-Z0-9_.@-]/g, "_");
      downloadJson(template, filename);
      toast("已导出模板 JSON", { tone: "success" });
    } catch (error) {
      handleError(error, "导出模板 JSON");
    }
  }

  /* ------------------------------ 概览与参数 ------------------------------ */

  function renderOverviewTab() {
    const t = state.working;
    const root = el("div", { class: "el-vstack el-template-overview", testId: "template-overview" });
    root.append(
      el(
        "div",
        { class: "el-hstack el-wrap" },
        badge(`任务 ${fmtInt((t.tasks || []).length)}`, "neutral", { icon: "activity" }),
        badge(`测点 ${fmtInt((t.points || []).length)}`, "neutral", { icon: "list" }),
        badge(`虚拟点 ${fmtInt((t.virtual_points || []).length)}`, "neutral", { icon: "network" }),
        badge(`控制 ${fmtInt((t.control_templates || []).length)}`, "neutral", { icon: "zap" }),
        badge(`规则 ${fmtInt((t.rules || []).length)}`, "neutral", { icon: "git-compare" }),
        badge(`脚本 ${fmtInt((t.scripts || []).length)}`, "neutral", { icon: "terminal" }),
      ),
    );

    const identity = section(
      "模板标识与语义",
      el(
        "div",
        { class: "el-vstack el-gap-16" },
        kvList(
          [
            { label: "模板 ID", value: el("span", { class: "el-mono" }, t.id), mono: true, title: t.id },
            { label: "版本", value: el("span", { class: "el-mono" }, t.version), mono: true },
            { label: "主键", value: el("span", { class: "el-mono" }, `${t.id}@${t.version}`), mono: true },
            { label: "引用设备", value: `${fmtInt(state.refs.device_count)} 台`, mono: true },
            {
              label: "快照语义",
              value: state.refs.device_count > 0 ? "已被设备引用 · 建议复制升版，不破坏已有实例" : "未被引用 · 当前草稿可自由编辑",
              tone: state.refs.device_count > 0 ? "warning" : "success",
            },
          ],
          { testId: "template-identity" },
        ),
        formGrid(
          field(
            "模板名称",
            input({
              value: t.name || "",
              testId: "template-name",
              disabled: state.readonly,
              onInput: (value) => {
                t.name = value;
                invalidateValidation();
                const titleNode = editorEl.querySelector(".el-template-title");
                if (titleNode) titleNode.textContent = value || t.id;
                scheduleSave();
              },
            }),
            { required: true },
          ),
          field(
            "模板版本（只读）",
            input({ value: t.version || "", readOnly: true, disabled: true, mono: true, testId: "template-version" }),
            { hint: "版本号是 (id, version) 快照的一部分；被引用版本请复制升版后再修改。" },
          ),
        ),
        field(
          "模板描述",
          textarea({
            value: t.description || "",
            rows: 3,
            testId: "template-description",
            disabled: state.readonly,
            onInput: (value) => {
              t.description = value;
              invalidateValidation();
              scheduleSave();
            },
          }),
          { hint: "描述仅用于模板库展示与实例化说明。" },
        ),
      ),
      { testId: "template-identity-section" },
    );

    const params = Array.isArray(t.params) ? t.params : [];
    let paramsBody;
    if (params.length) {
      paramsBody = table({
        columns: [
          { key: "name", label: "参数名", mono: true, render: (row) => el("span", { class: "el-mono" }, row.name || "—") },
          { key: "type", label: "类型", render: (row) => badge(row.type || "uint16", "neutral", { mono: true }) },
          { key: "required", label: "必填", align: "center", render: (row) => (row.required ? badge("必填", "warning") : badge("可选", "neutral")) },
          { key: "default", label: "默认值", mono: true, render: (row) => fmtValue(row.default) },
          {
            key: "range",
            label: "范围",
            mono: true,
            render: (row) => `${row.min === undefined || row.min === null ? "—" : fmtValue(row.min)} ~ ${row.max === undefined || row.max === null ? "—" : fmtValue(row.max)}`,
          },
          {
            key: "actions",
            label: "操作",
            render: (row, index) =>
              el(
                "span",
                { class: "el-hstack el-gap-4" },
                iconButton("edit", "编辑参数", () => openParamModal(index), {
                  size: "sm",
                  disabled: state.readonly,
                  testId: `template-param-edit-${index}`,
                }),
                iconButton("trash", "删除参数", () => void deleteParam(index), {
                  size: "sm",
                  disabled: state.readonly,
                  testId: `template-param-delete-${index}`,
                }),
              ),
          },
        ],
        rows: params,
        rowKey: (row, index) => row.name || index,
        rowTestId: (row) => `template-param-row-${row.name || "unknown"}`,
        dense: true,
        ariaLabel: "实例参数定义",
        empty: "尚未定义实例参数",
      });
    } else {
      paramsBody = el("div", { class: "el-caption el-muted" }, "尚未定义实例参数；设备实例默认使用模板内的固定值。");
    }
    const paramsSection = section("实例化可覆盖参数", paramsBody, {
      description: "设备实例可在 overrides.params 中按名称覆盖这些参数；未覆盖时使用默认值。",
      actions: [
        button("新增参数", {
          variant: "secondary",
          size: "sm",
          icon: "plus",
          testId: "template-param-add",
          disabled: state.readonly,
          onClick: () => openParamModal(-1),
        }),
      ],
      testId: "template-param-section",
    });

    const validationSlot = el("div", { class: "el-template-validation-slot", testId: "template-validation-result" });
    validationSlot.append(validationResultNode(state.validation));
    const validateSection = section(
      "模板静态校验与导出",
      [
        validationSlot,
        el("div", { class: "el-caption el-muted" }, "校验只读执行，不会写入草稿；导出内容为当前模板完整 JSON（含参数定义）。"),
      ],
      {
        description: "检查任务地址区间、测点地址、虚拟点依赖、控制步骤引用与规则目标。",
        actions: [
          button("静态校验", {
            variant: "secondary",
            size: "sm",
            icon: "shield",
            testId: "template-overview-validate",
            onClick: (event) => void runValidation(event.currentTarget),
          }),
          button("导出 JSON", {
            variant: "secondary",
            size: "sm",
            icon: "download",
            testId: "template-overview-export",
            onClick: () => exportTemplate(),
          }),
        ],
        testId: "template-validate-section",
      },
    );

    root.append(identity, paramsSection, validateSection);
    return root;
  }

  function openParamModal(index) {
    if (!canEdit()) return;
    const t = state.working;
    if (!Array.isArray(t.params)) t.params = [];
    const editing = index >= 0 && t.params[index] ? deepClone(t.params[index]) : {
      name: newId("param_", new Set(t.params.map((item) => item && item.name))),
      type: "uint16",
      required: false,
      default: 0,
      min: undefined,
      max: undefined,
    };
    let errorEl;
    let modal;
    const nameInput = input({
      value: editing.name || "",
      testId: "param-form-name",
      mono: true,
      onInput: (value) => {
        editing.name = value;
        errorEl.hidden = true;
      },
    });
    const typeSelect = select({
      options: DATA_TYPES.map((type) => ({ value: type, label: type })),
      value: editing.type || "uint16",
      testId: "param-form-type",
      ariaLabel: "参数类型",
      onChange: (value) => {
        editing.type = value;
      },
    });
    const requiredBox = checkbox("实例化成必填", Boolean(editing.required), (checked) => {
      editing.required = checked;
    }, { testId: "param-form-required" });
    const defaultInput = input({
      value: literalText(editing.default),
      testId: "param-form-default",
      onInput: (value) => {
        editing.default = parseLiteral(value);
      },
    });
    const minInput = input({
      value: literalText(editing.min),
      type: "number",
      step: "any",
      testId: "param-form-min",
      onInput: (value) => {
        editing.min = toNumberOr(value, undefined);
      },
    });
    const maxInput = input({
      value: literalText(editing.max),
      type: "number",
      step: "any",
      testId: "param-form-max",
      onInput: (value) => {
        editing.max = toNumberOr(value, undefined);
      },
    });
    errorEl = el("div", { class: "el-field-error", role: "alert", hidden: true, testId: "param-form-error" });
    const form = el(
      "div",
      { class: "el-vstack" },
      formGrid(
        field("参数名", nameInput, { required: true, hint: "与设备 overrides.params 的键一致，如 rated_current。" }),
        field("数据类型", typeSelect),
        field("默认值", defaultInput, { hint: "为空表示无默认值。" }),
        field("最小值", minInput),
        field("最大值", maxInput),
      ),
      requiredBox,
      errorEl,
    );
    const saveBtn = button("保存参数", {
      variant: "primary",
      icon: "save",
      testId: "param-form-save",
      onClick: async () => {
        const name = String(editing.name || "").trim();
        if (!name) {
          errorEl.textContent = "参数名不能为空";
          errorEl.hidden = false;
          return;
        }
        if (!PARAM_PATTERN.test(name)) {
          errorEl.textContent = "参数名需字母或下划线开头，可含数字、下划线、点、连字符。";
          errorEl.hidden = false;
          return;
        }
        const duplicate = t.params.some((item, i) => i !== index && item && item.name === name);
        if (duplicate) {
          errorEl.textContent = "参数名重复：" + name;
          errorEl.hidden = false;
          return;
        }
        if (editing.min !== undefined && editing.max !== undefined && Number(editing.min) > Number(editing.max)) {
          errorEl.textContent = "最小值不得大于最大值。";
          errorEl.hidden = false;
          return;
        }
        editing.name = name;
        editing.type = String(editing.type || "uint16");
        if (editing.min === undefined) delete editing.min;
        if (editing.max === undefined) delete editing.max;
        setBusy(saveBtn, true);
        if (index >= 0) t.params[index] = editing;
        else t.params.push(editing);
        state.validation = null;
        const ok = await persistImmediate();
        if (!destroyed && ok) {
          modal.close();
          renderTabPanel();
          toast("参数定义已写入草稿", { tone: "success" });
        }
        if (saveBtn.isConnected) setBusy(saveBtn, false);
      },
    });
    modal = openViewModal({
      title: index >= 0 ? "编辑实例参数" : "新增实例参数",
      description: "参数定义仅描述实例化时可覆盖的键；不会修改已有设备覆盖值。",
      content: form,
      width: 560,
      testId: "template-param-modal",
      initialFocus: nameInput,
      actions: [button("取消", { variant: "secondary", onClick: () => modal.close() }), saveBtn],
    });
  }

  async function deleteParam(index) {
    if (!canEdit()) return;
    const t = state.working;
    const param = (t.params || [])[index];
    if (!param) return;
    const yes = await confirmDialog({
      title: "删除参数定义",
      message: `确认删除参数 “${param.name}”？已有设备覆盖值不会自动清理。`,
      confirmLabel: "删除",
      danger: true,
      testId: "template-param-delete-confirm",
      confirmTestId: "template-param-delete-confirm-ok",
    });
    if (!yes || destroyed) return;
    t.params.splice(index, 1);
    state.validation = null;
    const ok = await persistImmediate();
    if (destroyed) return;
    renderTabPanel();
    if (ok) toast("参数已删除并写入草稿", { tone: "success" });
  }

  /* ------------------------------ 采集任务 ------------------------------ */

  function analyzeTaskRanges(tasks) {
    const byId = new Map();
    const issues = [];
    const valid = [];
    let domainMax = 1;
    const mark = (task, tone, message) => {
      const entry = byId.get(task.id) || { tone: "warning", messages: [] };
      if (tone === "danger" || entry.tone !== "danger") entry.tone = tone;
      entry.messages.push(message);
      byId.set(task.id, entry);
    };
    const flag = (task, message) => {
      mark(task, "danger", message);
      issues.push({ tone: "danger", message: `${task.id || "任务"}：${message}` });
    };
    for (const task of tasks) {
      if (!task || typeof task !== "object") continue;
      const start = Number(task.start_address);
      const quantity = Number(task.quantity);
      const fc = Number(task.function_code);
      if (!Number.isInteger(start) || start < 0 || start > 65535) {
        flag(task, "起始地址必须在 0–65535");
      }
      if (!Number.isInteger(quantity) || quantity <= 0) {
        flag(task, "寄存器数量必须为正整数");
      }
      if (Number.isInteger(start) && quantity > 0 && start + quantity > 65536) {
        flag(task, "任务区间越过 65536");
      }
      const limit = taskLimitFor(fc);
      if (limit && quantity > limit) {
        flag(task, `功能码 ${String(fc).padStart(2, "0")} 单次数量不得超过 ${limit}`);
      }
      if (Number.isInteger(start) && quantity > 0 && start >= 0) {
        const end = start + quantity;
        valid.push({ task, start, end });
        domainMax = Math.max(domainMax, end);
      }
    }
    valid.sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 0; i < valid.length; i += 1) {
      for (let j = i + 1; j < valid.length; j += 1) {
        const a = valid[i];
        const b = valid[j];
        // 线圈/离散输入/保持寄存器/输入寄存器是四个独立地址空间，仅同功能码内判重叠。
        if (Number(a.task.function_code) !== Number(b.task.function_code)) continue;
        if (b.start < a.end) {
          const overlapStart = b.start;
          const overlapEnd = Math.min(a.end, b.end);
          issues.push({
            tone: "warning",
            message: `任务重叠：${a.task.id} 与 ${b.task.id} 在 [${overlapStart}, ${overlapEnd}) 区间重叠`,
          });
          mark(a.task, "warning", "区间与 " + b.task.id + " 重叠");
          mark(b.task, "warning", "区间与 " + a.task.id + " 重叠");
        }
      }
    }
    return { byId, issues, domainMax };
  }

  function renderTasksTab() {
    const t = state.working;
    const tasks = Array.isArray(t.tasks) ? t.tasks : [];
    const analysis = analyzeTaskRanges(tasks);
    const root = el("div", { class: "el-vstack el-template-tasks", testId: "template-tasks" });
    root.append(
      el(
        "div",
        { class: "el-hstack el-wrap" },
        el("span", { class: "el-caption el-muted" }, `${fmtInt(tasks.length)} 个采集任务 · 单次读取上限：线圈 2000 / 寄存器 125`),
        spacer(),
        button("新增任务", {
          variant: "primary",
          size: "sm",
          icon: "plus",
          testId: "template-task-add",
          disabled: state.readonly,
          onClick: () => openTaskModal(-1),
        }),
      ),
    );

    const taskTable = table({
      columns: [
        {
          key: "name",
          label: "任务",
          render: (task) =>
            el(
              "div",
              { class: "el-vstack", style: { gap: "1px" } },
              el("span", { class: "el-truncate", title: task.name || task.id }, task.name || task.id || "—"),
              el("span", { class: "el-mono el-caption el-muted" }, task.id || "—"),
            ),
        },
        { key: "mode", label: "模式", render: (task) => badge(taskModeLabel(task.mode), MODE_TONE[task.mode] || "neutral") },
        { key: "interval_ms", label: "周期", mono: true, render: (task) => (task.mode === "event" ? "事件触发" : formatInterval(task.interval_ms)) },
        { key: "function_code", label: "功能码", mono: true, render: (task) => `FC ${String(Number(task.function_code) || 0).padStart(2, "0")}` },
        { key: "start_address", label: "起始", mono: true, render: (task) => fmtInt(task.start_address) },
        {
          key: "quantity",
          label: "数量",
          mono: true,
          render: (task) => {
            const limit = taskLimitFor(Number(task.function_code));
            const over = limit && Number(task.quantity) > limit;
            return el(
              "span",
              { class: "el-hstack el-gap-4" },
              el("span", { class: "el-mono" }, fmtInt(task.quantity)),
              over ? badge(`> ${limit}`, "danger") : null,
            );
          },
        },
        { key: "priority", label: "优先级", render: (task) => badge(PRIORITY_LABELS[task.priority] || task.priority || "普通", task.priority === "high" ? "warning" : "neutral") },
        {
          key: "enabled",
          label: "启用",
          align: "center",
          render: (task) =>
            toggle(Boolean(task.enabled), (checked) => {
              if (!canEdit()) return;
              task.enabled = checked;
              invalidateValidation();
              void persistImmediate();
            }, {
              disabled: state.readonly,
              ariaLabel: `启用任务 ${task.id}`,
              testId: `template-task-enabled-${task.id}`,
            }),
        },
        {
          key: "actions",
          label: "操作",
          render: (task, index) =>
            el(
              "span",
              { class: "el-hstack el-gap-4" },
              iconButton("edit", "编辑任务", () => openTaskModal(index), {
                size: "sm",
                disabled: state.readonly,
                testId: `template-task-edit-${task.id}`,
              }),
              iconButton("trash", "删除任务", () => void deleteTask(index), {
                size: "sm",
                disabled: state.readonly,
                testId: `template-task-delete-${task.id}`,
              }),
            ),
        },
      ],
      rows: tasks,
      rowKey: (task) => task.id,
      rowTestId: (task) => `template-task-row-${task.id}`,
      rowClass: (task) => (analysis.byId.get(task.id) ? "el-template-row-flagged" : ""),
      dense: true,
      ariaLabel: "模板采集任务",
      empty: "尚未定义采集任务",
      testId: "template-task-table",
    });

    const rangeBox = el("div", { class: "el-template-range-list el-vstack", testId: "task-range-bar", style: { gap: "6px" } });
    if (!tasks.length) {
      rangeBox.append(el("div", { class: "el-caption el-muted" }, "尚无任务，新增任务后将在此可视化寄存器覆盖区间。"));
    } else {
      rangeBox.append(
        el("div", { class: "el-hstack el-wrap" }, el("span", { class: "el-caption el-muted" }, "寄存器覆盖区间"), badge(`横轴 0 – ${fmtInt(analysis.domainMax)}`, "neutral", { mono: true })),
      );
      for (const task of tasks) {
        const issue = analysis.byId.get(task.id);
        const tone = issue ? issue.tone : task.enabled === false ? "neutral" : "accent";
        rangeBox.append(
          el(
            "div",
            {
              class: "el-template-range-row",
              style: {
                display: "grid",
                gridTemplateColumns: "minmax(110px, 220px) minmax(0, 1fr)",
                alignItems: "center",
                gap: "8px",
              },
            },
            el(
              "div",
              { class: "el-vstack el-template-range-label", style: { gap: "1px", minWidth: "0" } },
              el("span", { class: "el-truncate", title: task.name || task.id }, task.name || task.id),
              el(
                "span",
                { class: "el-caption el-muted el-mono" },
                `${task.id} · FC ${String(Number(task.function_code) || 0).padStart(2, "0")} · ${fmtInt(task.start_address)}–${fmtInt(Number(task.start_address) + Number(task.quantity))}`,
              ),
            ),
            rangeBar({
              start: Number(task.start_address),
              quantity: Number(task.quantity),
              max: analysis.domainMax,
              height: 10,
              tone,
              testId: `template-task-range-${task.id}`,
            }),
          ),
        );
      }
      const status = el("div", { class: "el-template-range-status el-vstack", style: { gap: "4px" } });
      if (!analysis.issues.length) {
        status.append(
          el(
            "div",
            { class: "el-hstack el-wrap" },
            badge("未发现越界或重叠", "success", { icon: "check-circle" }),
            el("span", { class: "el-caption el-muted" }, "任务区间彼此独立且位于 0–65535 地址空间内。"),
          ),
        );
      } else {
        for (const issue of analysis.issues.slice(0, 30)) {
          status.append(
            el(
              "div",
              { class: "el-hstack el-wrap", style: { alignItems: "flex-start" } },
              badge(issue.tone === "danger" ? "越界" : "重叠", issue.tone, { icon: "alert-triangle" }),
              el("span", { class: "el-caption", style: { flex: "1 1 200px" } }, issue.message),
            ),
          );
        }
      }
      rangeBox.append(status);
    }

    root.append(taskTable, section("寄存器地址区间", rangeBox, {
      description: "所有任务的覆盖范围按月叠展示；越界与区间重叠会即时标记，发布前仍由模板校验复核。",
      testId: "template-task-range-section",
    }));
    return root;
  }

  function openTaskModal(index) {
    if (!canEdit()) return;
    const t = state.working;
    if (!Array.isArray(t.tasks)) t.tasks = [];
    const tasks = t.tasks;
    const editing = index >= 0 && tasks[index]
      ? deepClone(tasks[index])
      : {
          id: newId("task_custom_", new Set(tasks.map((item) => item.id))),
          name: "新建采集任务",
          mode: "periodic",
          interval_ms: 1000,
          function_code: 3,
          start_address: 0,
          quantity: 4,
          priority: "normal",
          enabled: true,
        };
    const errorEl = el("div", { class: "el-field-error", role: "alert", hidden: true, testId: "task-form-error" });
    let modal;
    const nameInput = input({
      value: editing.name || "",
      testId: "task-form-name",
      onInput: (value) => {
        editing.name = value;
      },
    });
    const idInput = input({
      value: editing.id || "",
      mono: true,
      testId: "task-form-id",
      onInput: (value) => {
        editing.id = value;
        errorEl.hidden = true;
      },
    });
    const modeSelect = select({
      options: TASK_MODES.map((mode) => ({ value: mode, label: taskModeLabel(mode) })),
      value: editing.mode || "periodic",
      testId: "task-form-mode",
      ariaLabel: "任务模式",
      onChange: (value) => {
        editing.mode = value;
        if (value === "event") {
          intervalInput.value = "0";
          intervalInput.disabled = true;
        } else {
          intervalInput.disabled = false;
          if (Number(intervalInput.value) <= 0) intervalInput.value = "1000";
        }
      },
    });
    const intervalInput = input({
      value: String(editing.interval_ms === undefined ? 1000 : editing.interval_ms),
      type: "number",
      min: 0,
      step: 50,
      testId: "task-form-interval",
      disabled: editing.mode === "event",
      onInput: (value) => {
        editing.interval_ms = toNumberOr(value, 0);
      },
    });
    const fcSelect = select({
      options: [1, 2, 3, 4].map((fc) => ({ value: String(fc), label: fcName(fc) })),
      value: String(editing.function_code || 3),
      testId: "task-form-fc",
      ariaLabel: "功能码",
      onChange: (value) => {
        editing.function_code = Number(value);
        const limit = taskLimitFor(Number(value));
        quantityInput.max = limit ? String(limit) : "65535";
        quantityHint.textContent = limit
          ? `功能码 ${String(Number(value)).padStart(2, "0")} 单次数量上限 ${limit}；写回任务区间不得超过 65536。`
          : "数量必须为正整数且任务区间不得超过 65536。";
      },
    });
    const startInput = input({
      value: String(editing.start_address === undefined ? 0 : editing.start_address),
      type: "number",
      min: 0,
      max: 65535,
      step: 1,
      mono: true,
      testId: "task-form-start",
      onInput: (value) => {
        editing.start_address = toNumberOr(value, NaN);
      },
    });
    const quantityInput = input({
      value: String(editing.quantity === undefined ? 4 : editing.quantity),
      type: "number",
      min: 1,
      max: String(taskLimitFor(Number(editing.function_code)) || 65535),
      step: 1,
      mono: true,
      testId: "task-form-quantity",
      onInput: (value) => {
        editing.quantity = toNumberOr(value, NaN);
      },
    });
    const quantityHint = el(
      "div",
      { class: "el-field-hint" },
      `功能码 ${String(Number(editing.function_code) || 3).padStart(2, "0")} 单次数量上限 ${taskLimitFor(Number(editing.function_code)) || "—"}；写回任务区间不得超过 65536。`,
    );
    const prioritySelect = select({
      options: PRIORITIES.map((priority) => ({ value: priority, label: PRIORITY_LABELS[priority] })),
      value: editing.priority || "normal",
      testId: "task-form-priority",
      ariaLabel: "任务优先级",
      onChange: (value) => {
        editing.priority = value;
      },
    });
    const enabledBox = checkbox("启用任务", editing.enabled !== false, (checked) => {
      editing.enabled = checked;
    }, { testId: "task-form-enabled" });

    const form = el(
      "div",
      { class: "el-vstack" },
      formGrid(
        field("任务名称", nameInput, { required: true }),
        field("任务 ID", idInput, { required: true, hint: "修改 ID 会同步更新引用该任务的测点 task_id。" }),
        field("任务模式", modeSelect, { hint: "periodic 周期 / conditional 条件 / event 事件触发。" }),
        field("周期 (ms)", intervalInput, { hint: "事件任务周期固定为 0；非事件任务需 ≥ 50ms。" }),
        field("功能码", fcSelect),
        field("起始地址 (0–65535)", startInput, { required: true }),
        field("寄存器数量", quantityInput, { required: true, hint: quantityHint }),
        field("优先级", prioritySelect),
      ),
      enabledBox,
      errorEl,
    );

    const saveBtn = button("保存任务", {
      variant: "primary",
      icon: "save",
      testId: "task-form-save",
      onClick: async () => {
        const next = {
          id: String(idInput.value || "").trim(),
          name: String(nameInput.value || "").trim(),
          mode: String(modeSelect.value || "periodic"),
          interval_ms: Number(intervalInput.value) || 0,
          function_code: Number(fcSelect.value) || 3,
          start_address: Number(startInput.value),
          quantity: Number(quantityInput.value),
          priority: String(prioritySelect.value || "normal"),
          enabled: Boolean(enabledBox.input.checked),
        };
        const message = validateTask(next, tasks, index);
        if (message) {
          errorEl.textContent = message;
          errorEl.hidden = false;
          return;
        }
        setBusy(saveBtn, true);
        const oldId = index >= 0 ? tasks[index].id : null;
        if (index >= 0) tasks[index] = next;
        else tasks.push(next);
        if (oldId && oldId !== next.id) {
          for (const point of t.points || []) {
            if (point && point.task_id === oldId) point.task_id = next.id;
          }
        }
        state.validation = null;
        const ok = await persistImmediate();
        if (saveBtn.isConnected) setBusy(saveBtn, false);
        if (!destroyed && ok) {
          modal.close();
          renderTabPanel();
          toast(index >= 0 ? "任务已更新到草稿" : "任务已添加到草稿", { tone: "success" });
        }
      },
    });
    modal = openViewModal({
      title: index >= 0 ? "编辑采集任务" : "新增采集任务",
      description: "任务定义写回模板草稿；地址区间越界或数量超限会即时标记。",
      content: form,
      width: 680,
      testId: "template-task-modal",
      initialFocus: nameInput,
      actions: [button("取消", { variant: "secondary", onClick: () => modal.close() }), saveBtn],
    });
  }

  function validateTask(task, tasks, index) {
    if (!ID_PATTERN.test(task.id)) return "任务 ID 需小写字母开头，2–64 位，可含数字、下划线、连字符。";
    if (tasks.some((item, i) => i !== index && item.id === task.id)) return "任务 ID 重复：" + task.id;
    if (!task.name) return "任务名称不能为空。";
    if (!TASK_MODES.includes(task.mode)) return "任务模式非法。";
    if (task.mode === "event") {
      task.interval_ms = 0;
    } else if (!Number.isFinite(task.interval_ms) || task.interval_ms < 50) {
      return "非事件任务周期必须 ≥ 50ms。";
    }
    if (![1, 2, 3, 4].includes(task.function_code)) return "功能码必须为 01–04。";
    if (!Number.isInteger(task.start_address) || task.start_address < 0 || task.start_address > 65535) {
      return "起始地址必须是 0–65535 的整数。";
    }
    if (!Number.isInteger(task.quantity) || task.quantity <= 0) return "寄存器数量必须为正整数。";
    const limit = taskLimitFor(task.function_code);
    if (limit && task.quantity > limit) {
      return `功能码 ${String(task.function_code).padStart(2, "0")} 单次数量不得超过 ${limit}。`;
    }
    if (task.start_address + task.quantity > 65536) return "任务区间越过 65536。";
    if (!PRIORITIES.includes(task.priority)) return "优先级非法。";
    return "";
  }

  async function deleteTask(index) {
    if (!canEdit()) return;
    const t = state.working;
    const task = (t.tasks || [])[index];
    if (!task) return;
    const refs = (t.points || []).filter((point) => point && point.task_id === task.id);
    if (refs.length) {
      toast(`任务 ${task.id} 仍被 ${refs.length} 个测点引用，请先调整测点 task_id。`, { tone: "warning" });
      return;
    }
    const yes = await confirmDialog({
      title: "删除采集任务",
      message: `确认删除任务 “${task.name || task.id}”（${task.id}）？`,
      confirmLabel: "删除",
      danger: true,
      testId: "template-task-delete-confirm",
      confirmTestId: "template-task-delete-confirm-ok",
    });
    if (!yes || destroyed) return;
    t.tasks.splice(index, 1);
    state.validation = null;
    const ok = await persistImmediate();
    if (destroyed) return;
    renderTabPanel();
    if (ok) toast("任务已删除并写入草稿", { tone: "success" });
  }

  /* ------------------------------ 物理测点 ------------------------------ */

  function renderPointsTab() {
    const t = state.working;
    const tasks = Array.isArray(t.tasks) ? t.tasks : [];
    if (state.taskFilter !== "all" && !tasks.some((task) => task && task.id === state.taskFilter)) {
      state.taskFilter = "all";
    }
    const root = el("div", { class: "el-vstack el-template-points", testId: "template-points" });
    const search = searchInput({
      value: state.pointFilter,
      placeholder: "搜索测点名称 / ID",
      ariaLabel: "搜索模板测点",
      testId: "point-editor-search",
      onInput: (value) => {
        state.pointFilter = value;
        renderPointsTable();
      },
    });
    search.style.flex = "1 1 180px";
    const taskFilter = select({
      options: [{ value: "all", label: "全部任务" }, ...tasks.map((task) => ({ value: task.id, label: `${task.name || task.id}（${task.id}）` }))],
      value: state.taskFilter,
      ariaLabel: "按任务筛选测点",
      testId: "point-editor-task-filter",
      onChange: (value) => {
        state.taskFilter = value;
        renderPointsTable();
      },
    });
    root.append(
      el(
        "div",
        { class: "el-toolbar-row" },
        search,
        taskFilter,
        spacer(),
        button("新增测点", {
          variant: "primary",
          size: "sm",
          icon: "plus",
          testId: "template-point-add",
          disabled: state.readonly,
          onClick: () => openPointModal(-1),
        }),
      ),
    );
    pointsTableSlot = el("div", { class: "el-template-points-slot", "aria-live": "polite" });
    root.append(pointsTableSlot);
    renderPointsTable();
    root.append(buildHexTesterSection());
    return root;
  }

  function pointsForTable() {
    const t = state.working;
    const all = Array.isArray(t.points) ? t.points : [];
    const query = state.pointFilter.trim().toLowerCase();
    return all.filter((point) => {
      if (!point) return false;
      if (state.taskFilter !== "all" && point.task_id !== state.taskFilter) return false;
      if (!query) return true;
      return `${point.id || ""} ${point.name || ""}`.toLowerCase().includes(query);
    });
  }

  function renderPointsTable() {
    const slot = pointsTableSlot;
    if (!slot || !state.working) return;
    const t = state.working;
    const all = Array.isArray(t.points) ? t.points : [];
    const rows = pointsForTable();
    slot.replaceChildren(
      el(
        "div",
        { class: "el-hstack el-wrap", style: { marginBottom: "4px" } },
        el("span", { class: "el-caption el-muted" }, `${fmtInt(rows.length)} / ${fmtInt(all.length)} 个物理测点`),
        el("span", { class: "el-caption el-muted" }, "地址为 0-based 寄存器偏移；越界行即时标记"),
      ),
      table({
        columns: [
          {
            key: "name",
            label: "测点",
            render: (point) =>
              el(
                "div",
                { class: "el-vstack", style: { gap: "1px" } },
                el("span", { class: "el-truncate", title: point.name || point.id }, point.name || point.id || "—"),
                el("span", { class: "el-mono el-caption el-muted" }, point.id || "—"),
              ),
          },
          {
            key: "task_id",
            label: "任务",
            render: (point) => {
              const task = pointTask(t, point);
              return el(
                "div",
                { class: "el-vstack", style: { gap: "1px" } },
                badge(task ? task.id : "任务缺失", task ? "neutral" : "danger", { mono: Boolean(task) }),
                el("span", { class: "el-caption el-muted" }, task ? taskModeLabel(task.mode) : "—"),
              );
            },
          },
          {
            key: "address",
            label: "地址",
            mono: true,
            render: (point) => {
              const regs = dataRegs(point);
              return el(
                "div",
                { class: "el-vstack", style: { gap: "1px" } },
                el("span", { class: "el-mono" }, fmtInt(point.address)),
                el("span", { class: "el-caption el-muted el-mono" }, `+${regs} 寄存器`),
              );
            },
          },
          {
            key: "data_type",
            label: "类型 / 字序",
            render: (point) =>
              el(
                "div",
                { class: "el-hstack el-wrap" },
                badge(point.data_type || "—", "neutral", { mono: true }),
                el("span", { class: "el-mono el-caption" }, point.byte_order || "ABCD"),
                point.bit_offset !== undefined && point.bit_offset !== null
                  ? el("span", { class: "el-caption el-muted el-mono" }, `bit ${point.bit_offset}`)
                  : null,
              ),
          },
          {
            key: "scale",
            label: "scale / offset",
            mono: true,
            render: (point) => {
              const formula = point.formula ? ` · ${point.formula}` : "";
              return el("span", { class: "el-mono" }, `×${fmtValue(point.scale === undefined ? 1 : point.scale)} / +${fmtValue(point.offset === undefined ? 0 : point.offset)}${formula}`);
            },
          },
          { key: "unit", label: "单位", mono: true, render: (point) => point.unit || "—" },
          { key: "history", label: "历史策略", render: (point) => el("span", { class: "el-caption" }, historySummary(point.history || {})) },
          { key: "stale_after_ms", label: "stale_after", mono: true, render: (point) => formatInterval(point.stale_after_ms) },
          {
            key: "status",
            label: "状态",
            render: (point) => {
              const problem = pointProblem(t, point);
              return problem
                ? el("span", { title: problem.message }, badge(problem.label, "danger", { icon: "alert-triangle" }))
                : badge("区间有效", "success", { icon: "check-circle" });
            },
          },
          {
            key: "actions",
            label: "操作",
            render: (point) =>
              iconButton("edit", "编辑测点", () => {
                const pointIndex = (t.points || []).findIndex((item) => item && item.id === point.id);
                openPointModal(pointIndex);
              }, {
                size: "sm",
                disabled: state.readonly,
                testId: `template-point-edit-${point.id}`,
              }),
          },
        ],
        rows,
        rowKey: (point) => point.id,
        rowTestId: (point) => `template-point-row-${point.id}`,
        rowClass: (point) => (pointProblem(t, point) ? "el-template-row-flagged" : ""),
        dense: true,
        ariaLabel: "模板物理测点编辑表",
        empty: all.length ? "没有符合筛选条件的测点" : "尚未定义物理测点",
        testId: "point-editor-table",
      }),
    );
  }

  function buildHexTesterSection() {
    const hex = state.hex;
    const preview = el("div", { class: "el-template-hex-preview", testId: "hex-tester-preview" });
    const error = el("div", { class: "el-field-error el-template-hex-error", role: "alert", testId: "hex-tester-error" });
    hexPreviewEl = preview;
    hexErrorEl = error;

    const syncError = () => {
      const message = hex.error || "";
      error.textContent = message;
      error.hidden = !message;
    };
    syncError();

    function onHexInput(value, control) {
      hex.input = value;
      const bytes = parseHex(value);
      if (!bytes) {
        hex.error = "十六进制格式非法：请使用 00–FF 空格分隔的字节，例如 08 9D。";
        hex.result = null;
        if (control) control.setAttribute("aria-invalid", "true");
        syncError();
        renderHexPreview();
        return;
      }
      hex.error = "";
      if (control) control.removeAttribute("aria-invalid");
      syncError();
      scheduleHexPreview();
    }

    const inputField = field(
      "模拟寄存器 Hex",
      input({
        value: hex.input,
        mono: true,
        placeholder: "08 9D",
        testId: "hex-tester-input",
        onInput: (value, control) => onHexInput(value, control),
      }),
      { hint: "输入寄存器字节（空格分隔）；默认 08 9D 对应 uint16/ABCD/scale 0.1 的 220.5。", className: "el-field--wide" },
    );
    inputField.append(error);

    const datatypeSelect = select({
      options: DATA_TYPES.map((type) => ({ value: type, label: type })),
      value: hex.dataType,
      testId: "hex-tester-datatype",
      ariaLabel: "解码数据类型",
      onChange: (value) => {
        hex.dataType = value;
        scheduleHexPreview();
      },
    });
    const byteOrderSeg = segmented(
      BYTE_ORDERS.map((order) => ({ value: order, label: order, title: `字节序 ${order}` })),
      hex.byteOrder,
      (value) => {
        hex.byteOrder = value;
        scheduleHexPreview();
      },
      { ariaLabel: "字节序", testId: "hex-tester-byteorder" },
    );
    const scaleInput = input({
      value: hex.scale,
      type: "number",
      step: "any",
      mono: true,
      testId: "hex-tester-scale",
      onInput: (value) => {
        hex.scale = value;
        scheduleHexPreview();
      },
    });
    const offsetInput = input({
      value: hex.offset,
      type: "number",
      step: "any",
      mono: true,
      testId: "hex-tester-offset",
      onInput: (value) => {
        hex.offset = value;
        scheduleHexPreview();
      },
    });

    const form = el(
      "div",
      { class: "el-template-hex-form" },
      inputField,
      formGrid(
        field("数据类型", datatypeSelect),
        field("字节序", byteOrderSeg),
        field("scale", scaleInput),
        field("offset", offsetInput),
      ),
    );
    const sectionNode = section("寄存器解码测试器", [form, preview], {
      description: "调用 DataClient 的 decodePreview，一次展示 ABCD / CDAB / BADC / DCBA 四种字序的原始值与工程值；不写入草稿。",
      testId: "hex-tester",
      className: "el-template-hex-tester",
    });
    afterFrame(() => void refreshHexPreview());
    return sectionNode;
  }

  function scheduleHexPreview() {
    if (hexTimer) clearTimeout(hexTimer);
    hexTimer = setTimeout(() => {
      hexTimer = null;
      void refreshHexPreview();
    }, 120);
  }

  async function refreshHexPreview() {
    const token = ++state.hex.token;
    const hex = state.hex;
    const bytes = parseHex(hex.input);
    if (!bytes) {
      hex.result = null;
      hex.error = "十六进制格式非法：请使用 00–FF 空格分隔的字节，例如 08 9D。";
      if (hexErrorEl) {
        hexErrorEl.textContent = hex.error;
        hexErrorEl.hidden = false;
      }
      renderHexPreview();
      return;
    }
    hex.error = "";
    if (hexErrorEl) {
      hexErrorEl.textContent = "";
      hexErrorEl.hidden = true;
    }
    const scaleText = String(hex.scale === undefined || hex.scale === null ? "" : hex.scale).trim();
    const offsetText = String(hex.offset === undefined || hex.offset === null ? "" : hex.offset).trim();
    const scale = scaleText === "" ? 1 : Number(scaleText);
    const offset = offsetText === "" ? 0 : Number(offsetText);
    if (!Number.isFinite(scale) || !Number.isFinite(offset)) {
      hex.result = null;
      if (hexErrorEl) {
        hexErrorEl.textContent = "scale / offset 必须为数值。";
        hexErrorEl.hidden = false;
      }
      renderHexPreview();
      return;
    }
    try {
      const result = await dataClient.templates.decodePreview(hex.input, {
        dataType: hex.dataType,
        byteOrder: hex.byteOrder,
        scale,
        offset,
      });
      if (destroyed || token !== state.hex.token) return;
      hex.result = result;
      renderHexPreview();
    } catch (error) {
      if (destroyed || token !== state.hex.token) return;
      hex.result = null;
      console.warn("[templates] 解码预览失败：" + (error && error.message ? error.message : error));
      if (hexErrorEl) {
        hexErrorEl.textContent = error && error.message ? error.message : "解码预览失败";
        hexErrorEl.hidden = false;
      }
      renderHexPreview();
    }
  }

  function orderDisplay(order) {
    if (!order) return { raw: "—", value: "—", error: "" };
    if (!order.ok) return { raw: "—", value: "—", error: order.error || "解码失败" };
    const raw = order.raw_str !== undefined && order.raw_str !== null && order.raw_str !== "" ? String(order.raw_str) : order.raw_value !== undefined && order.raw_value !== null ? String(order.raw_value) : "—";
    const value = order.value_str !== undefined && order.value_str !== null && order.value_str !== "" ? String(order.value_str) : order.value !== undefined && order.value !== null ? String(order.value) : "—";
    return { raw, value, error: "" };
  }

  function renderHexPreview() {
    const slot = hexPreviewEl;
    if (!slot || !slot.isConnected) return;
    slot.replaceChildren();
    const result = state.hex.result;
    if (!result) {
      slot.append(
        el(
          "div",
          { class: "el-template-hex-empty el-caption el-muted" },
          state.hex.error || "输入有效十六进制字节后显示四种字序的解码结果。",
        ),
      );
      return;
    }
    const orders = Array.isArray(result.all_orders) ? result.all_orders : [];
    const selected = orders.find((item) => item.byte_order === state.hex.byteOrder) || orders[0] || null;
    const selectedDisplay = orderDisplay(selected);
    const summary = el(
      "div",
      { class: "el-template-hex-summary el-hstack el-wrap" },
      badge(`${state.hex.dataType} · ${state.hex.byteOrder}`, "accent", { mono: true }),
      el("span", { class: "el-caption el-muted" }, "Raw"),
      el("span", { class: "el-mono el-template-hex-big", testId: "hex-tester-raw" }, selectedDisplay.raw),
      el("span", { class: "el-caption el-muted" }, "工程值"),
      el("span", { class: "el-mono el-template-hex-big", testId: "hex-tester-value" }, selectedDisplay.value),
      selectedDisplay.error ? badge(selectedDisplay.error, "danger", { icon: "alert-triangle" }) : null,
      selected && selected.out_of_range ? badge("超出有效范围", "warning") : null,
    );
    const grid = el("div", {
      class: "el-template-hex-grid",
      style: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
        gap: "6px",
        marginTop: "6px",
      },
    });
    for (const order of orders) {
      const display = orderDisplay(order);
      const active = order.byte_order === state.hex.byteOrder;
      grid.append(
        el(
          "div",
          {
            class: ["el-template-hex-order", active && "is-active"],
            data: { order: order.byte_order },
            testId: `hex-order-${order.byte_order}`,
            style: {
              display: "flex",
              flexDirection: "column",
              gap: "4px",
              padding: "6px 8px",
              border: active ? "1px solid var(--godesk-accent)" : "1px solid var(--godesk-divider)",
              borderRadius: "6px",
              background: active ? "var(--godesk-selected)" : "transparent",
            },
          },
          el(
            "div",
            { class: "el-hstack" },
            badge(order.byte_order, active ? "accent" : "neutral", { mono: true }),
            order.out_of_range ? badge("越界", "warning") : null,
          ),
          el(
            "div",
            { class: "el-hstack el-gap-8 el-template-hex-pair" },
            el("span", { class: "el-caption el-muted", style: { minWidth: "3em" } }, "Raw"),
            el("span", { class: "el-mono" }, display.raw),
          ),
          el(
            "div",
            { class: "el-hstack el-gap-8 el-template-hex-pair" },
            el("span", { class: "el-caption el-muted", style: { minWidth: "3em" } }, "工程值"),
            el("span", { class: "el-mono el-template-hex-order-value" }, display.value),
          ),
          display.error ? el("div", { class: "el-caption", style: { color: "var(--godesk-danger)" } }, display.error) : null,
        ),
      );
    }
    slot.append(summary, grid);
  }

  function pointFormDefaults(t) {
    const tasks = Array.isArray(t.tasks) ? t.tasks : [];
    const first = tasks[0];
    return {
      id: newId("pt_custom_", new Set((t.points || []).map((point) => point.id))),
      name: "新建物理测点",
      task_id: first ? first.id : "",
      address: first ? Number(first.start_address) || 0 : 0,
      data_type: "uint16",
      byte_order: "ABCD",
      scale: 1,
      offset: 0,
      unit: "",
      stale_after_ms: 5000,
      history: { policy: "none" },
    };
  }

  function openPointModal(index) {
    if (!canEdit()) return;
    const t = state.working;
    if (!Array.isArray(t.points)) t.points = [];
    const tasks = Array.isArray(t.tasks) ? t.tasks : [];
    if (!tasks.length) {
      toast("请先创建采集任务，再添加物理测点。", { tone: "warning" });
      return;
    }
    const editing = index >= 0 && t.points[index] ? deepClone(t.points[index]) : pointFormDefaults(t);
    const errorEl = el("div", { class: "el-field-error", role: "alert", hidden: true, testId: "point-form-error" });
    const addressError = el("div", { class: "el-field-error", role: "alert", hidden: true, testId: "point-form-address-error" });
    let modal;
    let historyDetail;
    const idInput = input({
      value: editing.id || "",
      mono: true,
      testId: "point-form-id",
      onInput: (value) => {
        editing.id = value;
        errorEl.hidden = true;
      },
    });
    const nameInput = input({
      value: editing.name || "",
      testId: "point-form-name",
      onInput: (value) => {
        editing.name = value;
      },
    });
    const taskSelect = select({
      options: tasks.map((task) => ({ value: task.id, label: `${task.name || task.id}（${task.id}）` })),
      value: editing.task_id || tasks[0].id,
      testId: "point-form-task",
      ariaLabel: "关联采集任务",
      onChange: (value) => {
        editing.task_id = value;
        updateAddressCheck();
      },
    });
    const addressInput = input({
      value: String(editing.address === undefined ? 0 : editing.address),
      type: "number",
      min: 0,
      max: 65535,
      step: 1,
      mono: true,
      testId: "point-form-address",
      onInput: (value) => {
        editing.address = toNumberOr(value, NaN);
        updateAddressCheck();
      },
    });
    const datatypeSelect = select({
      options: DATA_TYPES.map((type) => ({ value: type, label: type })),
      value: editing.data_type || "uint16",
      testId: "point-form-datatype",
      ariaLabel: "数据类型",
      onChange: (value) => {
        editing.data_type = value;
        updateTypeSpecific();
        updateAddressCheck();
      },
    });
    const byteOrderSelect = select({
      options: BYTE_ORDERS.map((order) => ({ value: order, label: order })),
      value: editing.byte_order || "ABCD",
      testId: "point-form-byteorder",
      ariaLabel: "字节序",
      onChange: (value) => {
        editing.byte_order = value;
      },
    });
    const bitOffsetInput = input({
      value: editing.bit_offset === undefined || editing.bit_offset === null ? "" : String(editing.bit_offset),
      type: "number",
      min: 0,
      max: 15,
      step: 1,
      mono: true,
      testId: "point-form-bitoffset",
      onInput: (value) => {
        const number = toNumberOr(value, null);
        editing.bit_offset = number === null ? null : number;
      },
    });
    const bitOffsetField = field("bit_offset（仅 bool）", bitOffsetInput, { hint: "bool 位偏移 0–15；非 bool 请留空。" });
    const scaleInput = input({
      value: literalText(editing.scale === undefined ? 1 : editing.scale),
      type: "number",
      step: "any",
      testId: "point-form-scale",
      onInput: (value) => {
        editing.scale = toNumberOr(value, NaN);
      },
    });
    const offsetInput = input({
      value: literalText(editing.offset === undefined ? 0 : editing.offset),
      type: "number",
      step: "any",
      testId: "point-form-offset",
      onInput: (value) => {
        editing.offset = toNumberOr(value, NaN);
      },
    });
    const formulaInput = input({
      value: editing.formula || "",
      mono: true,
      testId: "point-form-formula",
      onInput: (value) => {
        editing.formula = value;
      },
    });
    const unitInput = input({
      value: editing.unit || "",
      testId: "point-form-unit",
      onInput: (value) => {
        editing.unit = value;
      },
    });
    const minInput = input({
      value: literalText(editing.min_valid),
      type: "number",
      step: "any",
      testId: "point-form-min",
      onInput: (value) => {
        editing.min_valid = toNumberOr(value, undefined);
      },
    });
    const maxInput = input({
      value: literalText(editing.max_valid),
      type: "number",
      step: "any",
      testId: "point-form-max",
      onInput: (value) => {
        editing.max_valid = toNumberOr(value, undefined);
      },
    });
    const staleInput = input({
      value: String(editing.stale_after_ms === undefined ? 5000 : editing.stale_after_ms),
      type: "number",
      min: 0,
      step: 100,
      mono: true,
      testId: "point-form-stale",
      onInput: (value) => {
        editing.stale_after_ms = toNumberOr(value, NaN);
      },
    });
    const historyPolicySelect = select({
      options: HISTORY_POLICIES.map((policy) => ({ value: policy, label: `${policy} · ${HISTORY_LABELS[policy]}` })),
      value: (editing.history && editing.history.policy) || "none",
      testId: "point-form-history",
      ariaLabel: "历史策略",
      onChange: (value) => {
        editing.history = editing.history || {};
        editing.history.policy = value;
        renderHistoryDetail();
      },
    });
    const stringFields = el("div", { class: "el-hstack el-wrap", style: { gap: "8px" } });
    const byteLenInput = input({
      value: String(editing.byte_len === undefined ? 2 : editing.byte_len),
      type: "number",
      min: 1,
      max: 246,
      step: 1,
      mono: true,
      testId: "point-form-bytelen",
      onInput: (value) => {
        editing.byte_len = toNumberOr(value, 2);
      },
    });
    const swapBox = checkbox("string_swap_bytes", Boolean(editing.string_swap_bytes), (checked) => {
      editing.string_swap_bytes = checked;
    }, { testId: "point-form-swap" });
    stringFields.append(labeled("byte_len", byteLenInput), swapBox);

    function renderHistoryDetail() {
      const history = editing.history || (editing.history = { policy: "none" });
      historyDetail.replaceChildren();
      if (history.policy === "deadband") {
        const deadbandInput = input({
          value: literalText(history.deadband === undefined ? 0.5 : history.deadband),
          type: "number",
          step: "any",
          testId: "point-form-deadband",
          onInput: (value) => {
            history.deadband = toNumberOr(value, NaN);
          },
        });
        const minIntervalInput = input({
          value: String(history.min_interval_ms === undefined ? 5000 : history.min_interval_ms),
          type: "number",
          min: 0,
          step: 100,
          mono: true,
          testId: "point-form-min-interval",
          onInput: (value) => {
            history.min_interval_ms = toNumberOr(value, NaN);
          },
        });
        historyDetail.append(formGrid(field("deadband", deadbandInput), field("min_interval_ms", minIntervalInput)));
      } else if (history.policy === "periodic") {
        const intervalInput = input({
          value: String(history.interval_ms === undefined ? 60000 : history.interval_ms),
          type: "number",
          min: 0,
          step: 100,
          mono: true,
          testId: "point-form-history-interval",
          onInput: (value) => {
            history.interval_ms = toNumberOr(value, NaN);
          },
        });
        historyDetail.append(formGrid(field("interval_ms", intervalInput)));
      }
    }

    function updateTypeSpecific() {
      const isBool = editing.data_type === "bool";
      bitOffsetField.hidden = !isBool;
      stringFields.hidden = editing.data_type !== "string";
    }

    function updateAddressCheck() {
      const task = tasks.find((item) => item.id === taskSelect.value);
      const address = Number(addressInput.value);
      const regs = dataRegs(editing);
      let message = "";
      if (!task) {
        message = "请选择有效的采集任务。";
      } else {
        const start = Number(task.start_address);
        const end = start + Number(task.quantity);
        if (!Number.isInteger(address) || address < 0) {
          message = "地址必须是 ≥ 0 的整数。";
        } else if (address < start || address + regs > end) {
          message = `地址区间 [${address}, ${address + regs}) 必须落在任务 [${start}, ${end}) 内。`;
        }
      }
      addressError.textContent = message;
      addressError.hidden = !message;
      addressInput.setAttribute("aria-invalid", message ? "true" : "false");
      return message;
    }

    const historyWrap = el("div", { class: "el-vstack", style: { gap: "4px" } }, field("历史策略", historyPolicySelect));
    historyDetail = el("div", { class: "el-template-history-detail" });
    historyWrap.append(historyDetail);
    renderHistoryDetail();

    const form = el(
      "div",
      { class: "el-vstack" },
      formGrid(
        field("测点名称", nameInput, { required: true }),
        field("测点 ID", idInput, { required: true }),
        field("关联任务", taskSelect, { required: true }),
        field("地址（寄存器偏移）", addressInput, { required: true }),
        field("数据类型", datatypeSelect),
        field("字节序", byteOrderSelect),
        bitOffsetField,
        field("比例 scale", scaleInput),
        field("偏移 offset", offsetInput),
        field("公式 formula", formulaInput, { hint: "可选，用于派生工程值（如 x*2+1）。" }),
        field("单位", unitInput),
        field("stale_after_ms", staleInput),
        field("min_valid", minInput),
        field("max_valid", maxInput),
      ),
      stringFields,
      historyWrap,
      errorEl,
      addressError,
    );
    updateTypeSpecific();
    updateAddressCheck();

    const saveBtn = button("保存测点", {
      variant: "primary",
      icon: "save",
      testId: "point-form-save",
      onClick: async () => {
        const next = deepClone(editing);
        next.id = String(idInput.value || "").trim();
        next.name = String(nameInput.value || "").trim();
        next.task_id = String(taskSelect.value || "");
        next.address = Number(addressInput.value);
        next.data_type = String(datatypeSelect.value || "uint16");
        next.byte_order = String(byteOrderSelect.value || "ABCD");
        next.scale = Number(scaleInput.value);
        next.offset = Number(offsetInput.value);
        next.unit = String(unitInput.value || "");
        next.formula = String(formulaInput.value || "");
        next.stale_after_ms = Number(staleInput.value);
        if (minInput.value.trim() === "") delete next.min_valid;
        else next.min_valid = Number(minInput.value);
        if (maxInput.value.trim() === "") delete next.max_valid;
        else next.max_valid = Number(maxInput.value);
        if (next.data_type === "bool") {
          const bitText = String(bitOffsetInput.value || "").trim();
          if (bitText === "") delete next.bit_offset;
          else next.bit_offset = Number(bitText);
        } else {
          delete next.bit_offset;
        }
        if (next.data_type === "string") {
          next.byte_len = Number(byteLenInput.value) || 2;
          next.string_swap_bytes = Boolean(swapBox.input.checked);
        } else {
          delete next.byte_len;
          delete next.string_swap_bytes;
        }
        next.history = next.history || { policy: "none" };
        const message = validatePoint(t, next, index, tasks);
        if (message) {
          errorEl.textContent = message;
          errorEl.hidden = false;
          return;
        }
        const addressMessage = updateAddressCheck();
        if (addressMessage) {
          errorEl.textContent = addressMessage;
          errorEl.hidden = false;
          return;
        }
        setBusy(saveBtn, true);
        if (index >= 0) t.points[index] = next;
        else t.points.push(next);
        state.validation = null;
        const ok = await persistImmediate();
        if (saveBtn.isConnected) setBusy(saveBtn, false);
        if (!destroyed && ok) {
          modal.close();
          renderTabPanel();
          toast(index >= 0 ? "测点已更新到草稿" : "测点已添加到草稿", { tone: "success" });
        }
      },
    });
    modal = openViewModal({
      title: index >= 0 ? "编辑物理测点" : "新增物理测点",
      description: "地址必须落在所属任务的寄存器区间内；保存写入模板草稿。",
      content: form,
      width: 760,
      testId: "template-point-modal",
      initialFocus: nameInput,
      actions: [button("取消", { variant: "secondary", onClick: () => modal.close() }), saveBtn],
    });
  }

  function validatePoint(template, point, index, tasks) {
    const points = template.points || [];
    if (!ID_PATTERN.test(point.id)) return "测点 ID 需小写字母开头，2–64 位，可含数字、下划线、连字符。";
    if (points.some((item, i) => i !== index && item.id === point.id)) return "测点 ID 重复：" + point.id;
    if (!point.name) return "测点名称不能为空。";
    const task = tasks.find((item) => item.id === point.task_id);
    if (!task) return "关联任务不存在：" + point.task_id;
    if (!DATA_TYPES.includes(point.data_type)) return "数据类型非法。";
    if (!BYTE_ORDERS.includes(point.byte_order)) return "字节序必须为 ABCD / CDAB / BADC / DCBA。";
    if (!Number.isInteger(point.address) || point.address < 0 || point.address > 65535) return "地址必须是 0–65535 的整数。";
    const regs = dataRegs(point);
    if (point.address + regs > 65536) return "测点寄存器区间越过 65536。";
    const start = Number(task.start_address);
    const end = start + Number(task.quantity);
    if (point.address < start || point.address + regs > end) {
      return `地址区间 [${point.address}, ${point.address + regs}) 不在任务 [${start}, ${end}) 内。`;
    }
    const fc = Number(task.function_code);
    if ((fc === 1 || fc === 2) && point.data_type !== "bool") return "功能码 01/02 仅允许 bool 测点。";
    if (Number.isFinite(point.bit_offset) && (point.bit_offset < 0 || point.bit_offset > 15)) return "bit_offset 必须在 0–15。";
    if (point.bit_offset !== undefined && point.bit_offset !== null && point.data_type !== "bool") return "只有 bool 测点允许 bit_offset。";
    if (!Number.isFinite(point.scale)) return "scale 必须为数值。";
    if (!Number.isFinite(point.offset)) return "offset 必须为数值。";
    if (!Number.isFinite(point.stale_after_ms) || point.stale_after_ms < 0) return "stale_after_ms 必须为 ≥ 0 的数值。";
    if (point.min_valid !== undefined && !Number.isFinite(Number(point.min_valid))) return "min_valid 必须为数值。";
    if (point.max_valid !== undefined && !Number.isFinite(Number(point.max_valid))) return "max_valid 必须为数值。";
    if (point.min_valid !== undefined && point.max_valid !== undefined && Number(point.min_valid) > Number(point.max_valid)) {
      return "min_valid 不得大于 max_valid。";
    }
    return "";
  }

  /* ------------------------------ 虚拟测点 ------------------------------ */

  function virtualDependencyState() {
    const virtualPoints = Array.isArray(state.working.virtual_points) ? state.working.virtual_points : [];
    const topo = topoSortVirtualPoints(
      virtualPoints.map((item) => ({ id: item && item.id, depends_on: item && item.depends_on })),
    );
    return { virtualPoints, topo };
  }

  function renderVirtualTab() {
    const t = state.working;
    const { virtualPoints, topo } = virtualDependencyState();
    const root = el("div", { class: "el-vstack el-template-virtual", testId: "template-virtual" });
    root.append(
      el(
        "div",
        { class: "el-hstack el-wrap" },
        el("span", { class: "el-caption el-muted" }, `${fmtInt(virtualPoints.length)} 个虚拟测点 · 依赖环由前端拓扑排序实时检测`),
        spacer(),
        button("新增虚拟点", {
          variant: "primary",
          size: "sm",
          icon: "plus",
          testId: "template-vpoint-add",
          disabled: state.readonly,
          onClick: () => openVpointModal(-1),
        }),
      ),
    );

    const vtable = table({
      columns: [
        {
          key: "id",
          label: "虚拟点",
          render: (point) =>
            el(
              "div",
              { class: "el-vstack", style: { gap: "1px" } },
              el("span", { class: "el-truncate", title: point.name || point.id }, point.name || point.id || "—"),
              el("span", { class: "el-mono el-caption el-muted" }, point.id || "—"),
            ),
        },
        { key: "data_type", label: "类型", render: (point) => badge(point.data_type || "—", "neutral", { mono: true }) },
        {
          key: "source",
          label: "来源",
          render: (point) => badge(SOURCE_LABELS[point.source] || point.source || "—", point.source === "lua" ? "warning" : "info"),
        },
        {
          key: "expression",
          label: "表达式 / Lua",
          render: (point) =>
            el(
              "span",
              { class: "el-mono el-caption el-template-expression", title: point.expression || "" },
              point.expression || "—",
            ),
        },
        {
          key: "depends_on",
          label: "依赖",
          render: (point) => {
            const deps = Array.isArray(point.depends_on) ? point.depends_on : [];
            if (!deps.length) return el("span", { class: "el-caption el-muted" }, "无外部依赖");
            return el(
              "span",
              { class: "el-hstack el-wrap el-gap-4" },
              deps.map((dep) => badge(dep, "neutral", { mono: true })),
            );
          },
        },
        {
          key: "actions",
          label: "操作",
          render: (point, index) =>
            el(
              "span",
              { class: "el-hstack el-gap-4" },
              iconButton("edit", "编辑虚拟点", () => openVpointModal(index), {
                size: "sm",
                disabled: state.readonly,
                testId: `template-vpoint-edit-${point.id}`,
              }),
              iconButton("trash", "删除虚拟点", () => void deleteVpoint(index), {
                size: "sm",
                disabled: state.readonly,
                testId: `template-vpoint-delete-${point.id}`,
              }),
            ),
        },
      ],
      rows: virtualPoints,
      rowKey: (point) => point.id,
      rowTestId: (point) => `template-vpoint-row-${point.id}`,
      dense: true,
      ariaLabel: "虚拟测点列表",
      empty: "尚未定义虚拟测点",
      testId: "vpoint-table",
    });

    const statusBox = el("div", {
      class: "el-template-vpoint-status el-vstack",
      testId: "vpoint-cycle-status",
      style: { gap: "6px" },
    });
    if (topo.cycle.length) {
      const path = topo.cycle.concat(topo.cycle[0]).join(" → ");
      statusBox.append(
        el(
          "div",
          { class: "el-hstack el-wrap" },
          badge("依赖环检测：发现环", "danger", { icon: "alert-triangle" }),
          el("span", { class: "el-caption el-muted" }, `涉及 ${fmtInt(topo.cycle.length)} 个虚拟点；模板校验将报 VIRTUAL_POINT_CYCLE。`),
        ),
        el(
          "div",
          {
            class: "el-mono el-template-cycle-path",
            style: {
              padding: "6px 8px",
              border: "1px solid var(--godesk-danger)",
              borderRadius: "6px",
              color: "var(--godesk-danger)",
              overflowWrap: "anywhere",
            },
          },
          path,
        ),
      );
    } else {
      statusBox.append(
        el(
          "div",
          { class: "el-hstack el-wrap" },
          badge("依赖环检测通过", "success", { icon: "check-circle" }),
          el(
            "span",
            { class: "el-caption el-muted" },
            topo.order.length ? `拓扑顺序：${topo.order.join(" → ")}` : "尚无虚拟点依赖关系，可直接添加虚拟点。",
          ),
        ),
      );
    }
    statusBox.append(
      el(
        "div",
        { class: "el-hstack el-wrap" },
        button("示例：注入循环依赖", {
          variant: "secondary",
          size: "sm",
          icon: "alert-triangle",
          testId: "vpoint-cycle-demo",
          disabled: state.readonly,
          onClick: () => void injectCycleDemo(),
        }),
        el("span", { class: "el-caption el-muted" }, "用于演示环检测与发布阻断，可随后手动修正依赖。"),
      ),
    );

    root.append(vtable, section("依赖环检测", statusBox, {
      description: "每次配置变化后对虚拟点依赖做拓扑排序；环路径以危险色列出。",
      testId: "template-vpoint-status-section",
    }));
    return root;
  }

  function openVpointModal(index) {
    if (!canEdit()) return;
    const t = state.working;
    if (!Array.isArray(t.virtual_points)) t.virtual_points = [];
    const points = Array.isArray(t.points) ? t.points : [];
    const virtualPoints = t.virtual_points;
    const editing = index >= 0 && virtualPoints[index]
      ? deepClone(virtualPoints[index])
      : {
          id: newId("vpt_custom_", new Set(virtualPoints.map((item) => item.id))),
          name: "新建虚拟测点",
          data_type: "float64",
          source: "expression",
          expression: "",
          depends_on: [],
          history: { policy: "on_change" },
        };
    const selectedDeps = new Set(Array.isArray(editing.depends_on) ? editing.depends_on : []);
    const errorEl = el("div", { class: "el-field-error", role: "alert", hidden: true, testId: "vpoint-form-error" });
    let modal;
    const idInput = input({
      value: editing.id || "",
      mono: true,
      testId: "vpoint-form-id",
      onInput: (value) => {
        editing.id = value;
        errorEl.hidden = true;
      },
    });
    const nameInput = input({
      value: editing.name || "",
      testId: "vpoint-form-name",
      onInput: (value) => {
        editing.name = value;
      },
    });
    const datatypeSelect = select({
      options: DATA_TYPES.map((type) => ({ value: type, label: type })),
      value: editing.data_type || "float64",
      testId: "vpoint-form-datatype",
      ariaLabel: "虚拟点数据类型",
      onChange: (value) => {
        editing.data_type = value;
      },
    });
    const sourceSelect = select({
      options: SOURCE_TYPES.map((source) => ({ value: source, label: SOURCE_LABELS[source] })),
      value: editing.source || "expression",
      testId: "vpoint-form-source",
      ariaLabel: "虚拟点来源",
      onChange: (value) => {
        editing.source = value;
      },
    });
    const expressionInput = textarea({
      value: editing.expression || "",
      rows: 5,
      mono: true,
      testId: "vpoint-form-expression",
      placeholder: "expression：pt_voltage_a > 250；lua：可粘贴 Lua 片段",
      onInput: (value) => {
        editing.expression = value;
      },
    });
    const depBox = el("div", {
      class: "el-template-dep-box",
      style: {
        display: "flex",
        flexDirection: "column",
        gap: "3px",
        maxHeight: "180px",
        overflowY: "auto",
        padding: "6px 8px",
        border: "1px solid var(--godesk-divider)",
        borderRadius: "6px",
      },
    });
    const candidates = [
      ...points.map((point) => ({ id: point.id, name: point.name, kind: "物理点" })),
      ...virtualPoints
        .filter((point) => !index || index < 0 || point.id !== virtualPoints[index].id)
        .map((point) => ({ id: point.id, name: point.name, kind: "虚拟点" })),
    ];
    if (!candidates.length) {
      depBox.append(el("div", { class: "el-caption el-muted" }, "当前模板没有可作为依赖的测点。"));
    }
    for (const candidate of candidates) {
      depBox.append(
        checkbox(
          el(
            "span",
            { class: "el-hstack el-wrap" },
            el("span", { class: "el-mono" }, candidate.id),
            el("span", { class: "el-caption el-muted" }, `${candidate.name || ""} · ${candidate.kind}`),
          ),
          selectedDeps.has(candidate.id),
          (checked) => {
            if (checked) selectedDeps.add(candidate.id);
            else selectedDeps.delete(candidate.id);
          },
          { testId: `vpoint-dep-${candidate.id}`, ariaLabel: `依赖 ${candidate.id}（${candidate.name || ""}）` },
        ),
      );
    }

    const form = el(
      "div",
      { class: "el-vstack" },
      formGrid(
        field("虚拟点名称", nameInput, { required: true }),
        field("虚拟点 ID", idInput, { required: true }),
        field("数据类型", datatypeSelect),
        field("来源", sourceSelect),
      ),
      field("表达式 / Lua 代码", expressionInput, { required: true }),
      el("div", { class: "el-field" }, el("span", { class: "el-field-label" }, "依赖测点（depends_on）"), depBox),
      errorEl,
    );

    const saveBtn = button("保存虚拟点", {
      variant: "primary",
      icon: "save",
      testId: "vpoint-form-save",
      onClick: async () => {
        const next = deepClone(editing);
        next.id = String(idInput.value || "").trim();
        next.name = String(nameInput.value || "").trim();
        next.data_type = String(datatypeSelect.value || "float64");
        next.source = String(sourceSelect.value || "expression");
        next.expression = String(expressionInput.value || "");
        next.depends_on = Array.from(selectedDeps);
        const message = validateVpoint(t, next, index);
        if (message) {
          errorEl.textContent = message;
          errorEl.hidden = false;
          return;
        }
        setBusy(saveBtn, true);
        if (index >= 0) t.virtual_points[index] = next;
        else t.virtual_points.push(next);
        state.validation = null;
        const ok = await persistImmediate();
        if (saveBtn.isConnected) setBusy(saveBtn, false);
        if (!destroyed && ok) {
          modal.close();
          renderTabPanel();
          const topo = topoSortVirtualPoints((t.virtual_points || []).map((item) => ({ id: item.id, depends_on: item.depends_on })));
          toast(topo.cycle.length ? "虚拟点已保存，但依赖存在环，请修正" : "虚拟点已写入草稿", {
            tone: topo.cycle.length ? "warning" : "success",
          });
        }
      },
    });
    modal = openViewModal({
      title: index >= 0 ? "编辑虚拟测点" : "新增虚拟测点",
      description: "depends_on 可多选物理点或其他虚拟点；保存后立即重新检测依赖环。",
      content: form,
      width: 720,
      testId: "template-vpoint-modal",
      initialFocus: nameInput,
      actions: [button("取消", { variant: "secondary", onClick: () => modal.close() }), saveBtn],
    });
  }

  function validateVpoint(template, point, index) {
    const list = template.virtual_points || [];
    if (!ID_PATTERN.test(point.id)) return "虚拟点 ID 需小写字母开头，2–64 位，可含数字、下划线、连字符。";
    if (list.some((item, i) => i !== index && item.id === point.id)) return "虚拟点 ID 重复：" + point.id;
    if (!point.name) return "虚拟点名称不能为空。";
    if (!DATA_TYPES.includes(point.data_type)) return "数据类型非法。";
    if (!SOURCE_TYPES.includes(point.source)) return "来源必须为 expression 或 lua。";
    if (!point.expression || !String(point.expression).trim()) return "表达式不能为空。";
    const known = new Set([
      ...(template.points || []).map((item) => item.id),
      ...list.map((item) => item.id),
    ]);
    for (const dep of point.depends_on || []) {
      if (dep === point.id) return "虚拟点不能依赖自身。";
      if (!known.has(dep)) return "依赖测点不存在：" + dep;
    }
    return "";
  }

  async function deleteVpoint(index) {
    if (!canEdit()) return;
    const t = state.working;
    const point = (t.virtual_points || [])[index];
    if (!point) return;
    const dependents = (t.virtual_points || []).filter((item) => item && item.id !== point.id && Array.isArray(item.depends_on) && item.depends_on.includes(point.id));
    if (dependents.length) {
      toast(`虚拟点 ${point.id} 仍被 ${dependents.length} 个虚拟点依赖，请先移除依赖。`, { tone: "warning" });
      return;
    }
    const yes = await confirmDialog({
      title: "删除虚拟测点",
      message: `确认删除虚拟点 “${point.name || point.id}”（${point.id}）？`,
      confirmLabel: "删除",
      danger: true,
      testId: "template-vpoint-delete-confirm",
      confirmTestId: "template-vpoint-delete-confirm-ok",
    });
    if (!yes || destroyed) return;
    t.virtual_points.splice(index, 1);
    state.validation = null;
    const ok = await persistImmediate();
    if (destroyed) return;
    renderTabPanel();
    if (ok) toast("虚拟点已删除并写入草稿", { tone: "success" });
  }

  async function injectCycleDemo() {
    if (!canEdit()) return;
    const t = state.working;
    if (!Array.isArray(t.virtual_points)) t.virtual_points = [];
    const list = t.virtual_points;
    let message = "";
    if (list.length === 0) {
      const used = new Set();
      const idA = newId("vpt_demo_a", used);
      used.add(idA);
      const idB = newId("vpt_demo_b", used);
      list.push(
        { id: idA, name: "演示虚拟点 A", data_type: "float64", source: "expression", expression: `${idB} + 1`, depends_on: [idB], history: { policy: "on_change" } },
        { id: idB, name: "演示虚拟点 B", data_type: "float64", source: "expression", expression: `${idA} + 1`, depends_on: [idA], history: { policy: "on_change" } },
      );
      message = "已创建两个互相依赖的虚拟点，用于演示依赖环。";
    } else if (list.length === 1) {
      const point = list[0];
      point.depends_on = Array.from(new Set([...(Array.isArray(point.depends_on) ? point.depends_on : []), point.id]));
      message = `已让 ${point.id} 依赖自身，用于演示依赖环。`;
    } else {
      const a = list[0];
      const b = list[1];
      a.depends_on = Array.from(new Set([...(Array.isArray(a.depends_on) ? a.depends_on : []), b.id]));
      b.depends_on = Array.from(new Set([...(Array.isArray(b.depends_on) ? b.depends_on : []), a.id]));
      message = `已注入 ${a.id} ↔ ${b.id} 的循环依赖，用于演示环检测。`;
    }
    state.validation = null;
    const ok = await persistImmediate();
    if (destroyed) return;
    renderTabPanel();
    toast(message, { tone: ok ? "warning" : "danger" });
  }

  /* ------------------------------ 控制模板 ------------------------------ */

  function renderControlTab() {
    const t = state.working;
    const controls = Array.isArray(t.control_templates) ? t.control_templates : [];
    const root = el("div", { class: "el-vstack el-template-control", testId: "template-control" });
    root.append(
      el(
        "div",
        { class: "el-hstack el-wrap" },
        el("span", { class: "el-caption el-muted" }, `${fmtInt(controls.length)} 个控制模板 · 步骤顺序与清理步骤均写入模板草稿`),
        spacer(),
        button("新增控制模板", {
          variant: "primary",
          size: "sm",
          icon: "plus",
          testId: "template-control-add",
          disabled: state.readonly,
          onClick: () => openControlModal(-1),
        }),
      ),
    );
    if (!controls.length) {
      root.append(el("div", { class: "el-caption el-muted" }, "尚未定义控制模板；设备实例将无法下发控制。"));
      return root;
    }
    for (let index = 0; index < controls.length; index += 1) {
      const control = controls[index];
      const params = Array.isArray(control.params) ? control.params : [];
      const preconditions = Array.isArray(control.preconditions) ? control.preconditions : [];
      const steps = Array.isArray(control.steps) ? control.steps : [];
      const cleanup = Array.isArray(control.cleanup_steps) ? control.cleanup_steps : [];
      const body = el(
        "div",
        { class: "el-vstack", style: { gap: "6px" } },
        control.description ? el("div", { class: "el-caption el-muted" }, control.description) : null,
        el(
          "div",
          { class: "el-hstack el-wrap" },
          badge(`参数 ${fmtInt(params.length)}`, "neutral"),
          badge(`前置条件 ${fmtInt(preconditions.length)}`, "neutral"),
          badge(`步骤 ${fmtInt(steps.length)}`, "neutral"),
          badge(`清理步骤 ${fmtInt(cleanup.length)}`, cleanup.length ? "warning" : "neutral"),
          el("span", { class: "el-mono el-caption el-muted" }, control.id || ""),
        ),
        preconditions.length
          ? el(
              "div",
              { class: "el-hstack el-wrap el-gap-4" },
              preconditions.map((precondition) =>
                badge(`${precondition.point || "?"} ${precondition.op || "?"} ${literalText(precondition.value)}`, "info", { mono: true }),
              ),
            )
          : el("div", { class: "el-caption el-muted" }, "无前置条件"),
      );
      root.append(
        section(
          control.name || control.id || "未命名控制模板",
          body,
          {
            actions: [
              button("编辑", {
                variant: "secondary",
                size: "sm",
                icon: "edit",
                testId: `template-control-edit-${control.id}`,
                disabled: state.readonly,
                onClick: () => openControlModal(index),
              }),
              button("删除", {
                variant: "ghost",
                className: "el-btn--danger-ghost",
                size: "sm",
                icon: "trash",
                testId: `template-control-delete-${control.id}`,
                disabled: state.readonly,
                onClick: () => void deleteControl(index),
              }),
            ],
            testId: `template-control-card-${control.id}`,
            className: "el-template-control-card",
          },
        ),
      );
    }
    return root;
  }

  function pointIdOptions(t) {
    return [
      ...(t.points || []).map((point) => ({ value: point.id, label: `${point.id} · ${point.name || ""}` })),
      ...(t.virtual_points || []).map((point) => ({ value: point.id, label: `${point.id} · ${point.name || ""}（虚拟）` })),
    ];
  }

  function openControlModal(index) {
    if (!canEdit()) return;
    const t = state.working;
    if (!Array.isArray(t.control_templates)) t.control_templates = [];
    const list = t.control_templates;
    const existing = index >= 0 && list[index] ? list[index] : null;
    const draft = existing
      ? deepClone(existing)
      : {
          id: newId("ctrl_custom_", new Set(list.map((item) => item.id))),
          name: "新建控制模板",
          description: "",
          params: [],
          preconditions: [],
          steps: [],
          cleanup_steps: [],
        };
    draft.params = Array.isArray(draft.params) ? draft.params : [];
    draft.preconditions = Array.isArray(draft.preconditions) ? draft.preconditions : [];
    draft.steps = Array.isArray(draft.steps) ? draft.steps : [];
    draft.cleanup_steps = Array.isArray(draft.cleanup_steps) ? draft.cleanup_steps : [];

    const pointOptions = pointIdOptions(t);
    const errorEl = el("div", { class: "el-field-error", role: "alert", hidden: true, testId: "control-form-error" });
    let modal;

    const idInput = input({
      value: draft.id || "",
      mono: true,
      testId: "control-form-id",
      onInput: (value) => {
        draft.id = value;
        errorEl.hidden = true;
      },
    });
    const nameInput = input({
      value: draft.name || "",
      testId: "control-form-name",
      onInput: (value) => {
        draft.name = value;
      },
    });
    const descriptionInput = textarea({
      value: draft.description || "",
      rows: 2,
      testId: "control-form-description",
      onInput: (value) => {
        draft.description = value;
      },
    });

    const paramsBox = el("div", { class: "el-vstack el-template-param-rows", style: { gap: "6px" } });
    const preBox = el("div", { class: "el-vstack el-template-pre-rows", style: { gap: "6px" } });
    const stepsBox = el("div", { class: "el-vstack el-template-step-rows", style: { gap: "6px" } });
    const cleanupBox = el("div", { class: "el-vstack el-template-step-rows", style: { gap: "6px" } });

    function nextStepId(prefix) {
      const used = new Set(
        [...draft.steps, ...draft.cleanup_steps].map((step) => step && step.id).filter(Boolean),
      );
      let index = 1;
      while (used.has(prefix + "_" + index)) index += 1;
      return prefix + "_" + index;
    }

    function renderParams() {
      paramsBox.replaceChildren();
      if (!draft.params.length) paramsBox.append(el("div", { class: "el-caption el-muted" }, "暂无参数。"));
      draft.params.forEach((param, i) => {
        const nameField = input({
          value: param.name || "",
          mono: true,
          testId: `control-param-name-${i}`,
          onInput: (value) => {
            param.name = value;
          },
        });
        const typeField = select({
          options: DATA_TYPES.map((type) => ({ value: type, label: type })),
          value: param.type || "uint16",
          testId: `control-param-type-${i}`,
          ariaLabel: "参数类型",
          onChange: (value) => {
            param.type = value;
          },
        });
        const requiredField = checkbox("必填", Boolean(param.required), (checked) => {
          param.required = checked;
        }, { testId: `control-param-required-${i}` });
        const minField = input({
          value: literalText(param.min),
          type: "number",
          step: "any",
          testId: `control-param-min-${i}`,
          onInput: (value) => {
            param.min = toNumberOr(value, undefined);
          },
        });
        const maxField = input({
          value: literalText(param.max),
          type: "number",
          step: "any",
          testId: `control-param-max-${i}`,
          onInput: (value) => {
            param.max = toNumberOr(value, undefined);
          },
        });
        const defaultField = input({
          value: literalText(param.default),
          testId: `control-param-default-${i}`,
          onInput: (value) => {
            param.default = parseLiteral(value);
          },
        });
        paramsBox.append(
          el(
            "div",
            {
              class: "el-template-grid-row el-template-param-row",
              style: {
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))",
                gap: "6px",
                alignItems: "end",
                padding: "6px",
                border: "1px solid var(--godesk-divider)",
                borderRadius: "6px",
              },
            },
            labeled("参数名", nameField),
            labeled("类型", typeField),
            requiredField,
            labeled("min", minField),
            labeled("max", maxField),
            labeled("默认值", defaultField),
            iconButton("trash", "删除参数", () => {
              draft.params.splice(i, 1);
              renderParams();
            }, { size: "sm", disabled: state.readonly, testId: `control-param-remove-${i}` }),
          ),
        );
      });
    }

    function renderPreconditions() {
      preBox.replaceChildren();
      if (!draft.preconditions.length) preBox.append(el("div", { class: "el-caption el-muted" }, "暂无前置条件。"));
      draft.preconditions.forEach((precondition, i) => {
        const pointField = select({
          options: [{ value: "", label: "选择测点…" }, ...pointOptions],
          value: precondition.point || "",
          testId: `control-pre-point-${i}`,
          ariaLabel: "前置条件测点",
          onChange: (value) => {
            precondition.point = value;
          },
        });
        const opField = select({
          options: ["eq", "ne", "gt", "gte", "lt", "lte"].map((op) => ({ value: op, label: op })),
          value: precondition.op || "eq",
          testId: `control-pre-op-${i}`,
          ariaLabel: "比较算子",
          onChange: (value) => {
            precondition.op = value;
          },
        });
        const valueField = input({
          value: literalText(precondition.value),
          testId: `control-pre-value-${i}`,
          onInput: (value) => {
            precondition.value = parseLiteral(value);
          },
        });
        const qualityBox = checkbox("要求 good 质量", Boolean(precondition.require_good_quality), (checked) => {
          precondition.require_good_quality = checked;
        }, { testId: `control-pre-quality-${i}` });
        preBox.append(
          el(
            "div",
            {
              class: "el-template-grid-row el-template-pre-row",
              style: {
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
                gap: "6px",
                alignItems: "end",
                padding: "6px",
                border: "1px solid var(--godesk-divider)",
                borderRadius: "6px",
              },
            },
            labeled("测点", pointField),
            labeled("算子", opField),
            labeled("目标值", valueField),
            qualityBox,
            iconButton("trash", "删除前置条件", () => {
              draft.preconditions.splice(i, 1);
              renderPreconditions();
            }, { size: "sm", disabled: state.readonly, testId: `control-pre-remove-${i}` }),
          ),
        );
      });
    }

    function stepFields(step, prefix, i) {
      const fields = el("div", { class: "el-template-step-fields el-form-grid" });
      if (step.type === "modbus_write") {
        fields.append(
          field("功能码", select({
            options: FC_WRITE.map((fc) => ({ value: String(fc), label: fcName(fc) })),
            value: String(step.function_code || 6),
            testId: `control-step-fc-${prefix}-${i}`,
            ariaLabel: "写功能码",
            onChange: (value) => {
              step.function_code = Number(value);
            },
          })),
          field("地址", input({
            value: String(step.address === undefined ? 0 : step.address),
            type: "number",
            min: 0,
            max: 65535,
            mono: true,
            testId: `control-step-address-${prefix}-${i}`,
            onInput: (value) => {
              step.address = toNumberOr(value, NaN);
            },
          })),
          field("值表达式", input({
            value: step.value_expr || "",
            mono: true,
            testId: `control-step-value-${prefix}-${i}`,
            onInput: (value) => {
              step.value_expr = value;
            },
          }), { hint: "如 params.target_state / true / 123" }),
          field("超时 ms", input({
            value: String(step.timeout_ms === undefined ? 1000 : step.timeout_ms),
            type: "number",
            min: 0,
            step: 100,
            mono: true,
            testId: `control-step-timeout-${prefix}-${i}`,
            onInput: (value) => {
              step.timeout_ms = toNumberOr(value, NaN);
            },
          })),
        );
      } else if (step.type === "delay") {
        fields.append(
          field("延时 ms", input({
            value: String(step.delay_ms === undefined ? 100 : step.delay_ms),
            type: "number",
            min: 0,
            step: 50,
            mono: true,
            testId: `control-step-delay-${prefix}-${i}`,
            onInput: (value) => {
              step.delay_ms = toNumberOr(value, NaN);
            },
          })),
        );
      } else if (step.type === "read_back") {
        fields.append(
          field("功能码", select({
            options: FC_READ.map((fc) => ({ value: String(fc), label: fcName(fc) })),
            value: String(step.function_code || 3),
            testId: `control-step-fc-${prefix}-${i}`,
            ariaLabel: "读回功能码",
            onChange: (value) => {
              step.function_code = Number(value);
            },
          })),
          field("地址", input({
            value: String(step.address === undefined ? 0 : step.address),
            type: "number",
            min: 0,
            max: 65535,
            mono: true,
            testId: `control-step-address-${prefix}-${i}`,
            onInput: (value) => {
              step.address = toNumberOr(value, NaN);
            },
          })),
          field("数据类型", select({
            options: DATA_TYPES.map((type) => ({ value: type, label: type })),
            value: step.data_type || "uint16",
            testId: `control-step-datatype-${prefix}-${i}`,
            ariaLabel: "读回数据类型",
            onChange: (value) => {
              step.data_type = value;
            },
          })),
          field("数量", input({
            value: String(step.quantity === undefined ? 1 : step.quantity),
            type: "number",
            min: 1,
            max: 125,
            mono: true,
            testId: `control-step-quantity-${prefix}-${i}`,
            onInput: (value) => {
              step.quantity = toNumberOr(value, NaN);
            },
          })),
          field("期望表达式", input({
            value: step.expected_expr || "",
            mono: true,
            testId: `control-step-expected-${prefix}-${i}`,
            onInput: (value) => {
              step.expected_expr = value;
            },
          })),
          field("超时 ms", input({
            value: String(step.timeout_ms === undefined ? 1000 : step.timeout_ms),
            type: "number",
            min: 0,
            step: 100,
            mono: true,
            testId: `control-step-timeout-${prefix}-${i}`,
            onInput: (value) => {
              step.timeout_ms = toNumberOr(value, NaN);
            },
          })),
        );
      } else {
        fields.append(
          field("检查测点", select({
            options: [{ value: "", label: "选择测点…" }, ...pointOptions],
            value: step.point || "",
            testId: `control-step-point-${prefix}-${i}`,
            ariaLabel: "检查测点",
            onChange: (value) => {
              step.point = value;
            },
          })),
          field("算子", select({
            options: ["eq", "ne", "gt", "gte", "lt", "lte"].map((op) => ({ value: op, label: op })),
            value: step.op || "eq",
            testId: `control-step-op-${prefix}-${i}`,
            ariaLabel: "检查算子",
            onChange: (value) => {
              step.op = value;
            },
          })),
          field("目标值", input({
            value: literalText(step.value),
            testId: `control-step-check-value-${prefix}-${i}`,
            onInput: (value) => {
              step.value = parseLiteral(value);
            },
          })),
        );
      }
      return fields;
    }

    function renderSteps(container, rows, prefix) {
      container.replaceChildren();
      if (!rows.length) {
        container.append(el("div", { class: "el-caption el-muted" }, prefix === "cleanup" ? "无清理步骤。" : "暂无执行步骤。"));
      }
      rows.forEach((step, i) => {
        const head = el(
          "div",
          { class: "el-hstack el-wrap el-template-step-head" },
          badge(`#${i + 1}`, "neutral", { mono: true }),
          labeled("步骤 ID", input({
            value: step.id || "",
            mono: true,
            testId: `control-step-id-${prefix}-${i}`,
            onInput: (value) => {
              step.id = value;
            },
          })),
          labeled("类型", select({
            options: STEP_TYPES.map((type) => ({ value: type, label: STEP_TYPE_LABELS[type] })),
            value: step.type || "modbus_write",
            testId: `control-step-type-${prefix}-${i}`,
            ariaLabel: "步骤类型",
            onChange: (value) => {
              const next = stepDefault(value, pointOptions[0] ? pointOptions[0].value : "");
              const preservedId = step.id || nextStepId(prefix);
              Object.keys(step).forEach((key) => {
                if (key !== "id") delete step[key];
              });
              Object.assign(step, next, { id: preservedId });
              renderSteps(container, rows, prefix);
            },
          })),
          spacer(),
          iconButton("arrow-up", "上移步骤", () => {
            if (i <= 0) return;
            const temp = rows[i - 1];
            rows[i - 1] = rows[i];
            rows[i] = temp;
            renderSteps(container, rows, prefix);
          }, { size: "sm", disabled: state.readonly || i === 0, testId: `control-step-up-${prefix}-${i}` }),
          iconButton("arrow-down", "下移步骤", () => {
            if (i >= rows.length - 1) return;
            const temp = rows[i + 1];
            rows[i + 1] = rows[i];
            rows[i] = temp;
            renderSteps(container, rows, prefix);
          }, { size: "sm", disabled: state.readonly || i === rows.length - 1, testId: `control-step-down-${prefix}-${i}` }),
          iconButton("trash", "删除步骤", () => {
            rows.splice(i, 1);
            renderSteps(container, rows, prefix);
          }, { size: "sm", disabled: state.readonly, testId: `control-step-remove-${prefix}-${i}` }),
        );
        const row = el(
          "div",
          {
            class: "el-template-step-row",
            style: {
              display: "flex",
              flexDirection: "column",
              gap: "6px",
              padding: "6px",
              border: "1px solid var(--godesk-divider)",
              borderRadius: "6px",
            },
          },
          head,
          stepFields(step, prefix, i),
        );
        container.append(row);
      });
    }

    renderParams();
    renderPreconditions();
    renderSteps(stepsBox, draft.steps, "steps");
    renderSteps(cleanupBox, draft.cleanup_steps, "cleanup");

    const content = el(
      "div",
      { class: "el-vstack el-template-control-editor" },
      formGrid(
        field("控制模板名称", nameInput, { required: true }),
        field("控制模板 ID", idInput, { required: true }),
      ),
      field("描述", descriptionInput),
      section("参数定义", [paramsBox, button("添加参数", {
        variant: "secondary",
        size: "sm",
        icon: "plus",
        testId: "control-param-add",
        disabled: state.readonly,
        onClick: () => {
          draft.params.push({ name: "param_" + (draft.params.length + 1), type: "uint16", required: false });
          renderParams();
        },
      })], { testId: "control-editor-params" }),
      section("前置条件", [preBox, button("添加前置条件", {
        variant: "secondary",
        size: "sm",
        icon: "plus",
        testId: "control-pre-add",
        disabled: state.readonly,
        onClick: () => {
          draft.preconditions.push({ point: pointOptions[0] ? pointOptions[0].value : "", op: "eq", value: true, require_good_quality: true });
          renderPreconditions();
        },
      })], { testId: "control-editor-preconditions" }),
      section("执行步骤", [stepsBox, button("添加步骤", {
        variant: "secondary",
        size: "sm",
        icon: "plus",
        testId: "control-step-add",
        disabled: state.readonly,
        onClick: () => {
          const step = stepDefault("modbus_write", pointOptions[0] ? pointOptions[0].value : "");
          step.id = nextStepId("step");
          draft.steps.push(step);
          renderSteps(stepsBox, draft.steps, "steps");
        },
      })], { description: "支持 modbus_write / delay / read_back / check_point，可上移、下移、删除。", testId: "control-editor-steps" }),
      section("清理步骤（失败时执行）", [cleanupBox, button("添加清理步骤", {
        variant: "secondary",
        size: "sm",
        icon: "plus",
        testId: "control-cleanup-add",
        disabled: state.readonly,
        onClick: () => {
          const step = stepDefault("modbus_write", pointOptions[0] ? pointOptions[0].value : "");
          step.id = nextStepId("cleanup_step");
          draft.cleanup_steps.push(step);
          renderSteps(cleanupBox, draft.cleanup_steps, "cleanup");
        },
      })], { testId: "control-editor-cleanup" }),
      errorEl,
    );

    const saveBtn = button("保存控制模板", {
      variant: "primary",
      icon: "save",
      testId: "control-form-save",
      onClick: async () => {
        const next = deepClone(draft);
        next.id = String(idInput.value || "").trim();
        next.name = String(nameInput.value || "").trim();
        next.description = String(descriptionInput.value || "");
        const message = validateControl(t, next, index, pointOptions);
        if (message) {
          errorEl.textContent = message;
          errorEl.hidden = false;
          return;
        }
        setBusy(saveBtn, true);
        if (index >= 0) t.control_templates[index] = next;
        else t.control_templates.push(next);
        state.validation = null;
        const ok = await persistImmediate();
        if (saveBtn.isConnected) setBusy(saveBtn, false);
        if (!destroyed && ok) {
          modal.close();
          renderTabPanel();
          toast(index >= 0 ? "控制模板已更新到草稿" : "控制模板已添加到草稿", { tone: "success" });
        }
      },
    });
    modal = openViewModal({
      title: index >= 0 ? "编辑控制模板" : "新增控制模板",
      description: "结构化编辑参数、前置条件、执行步骤与清理步骤；保存写入模板草稿。",
      content,
      width: 940,
      testId: "template-control-modal",
      initialFocus: nameInput,
      actions: [button("取消", { variant: "secondary", onClick: () => modal.close() }), saveBtn],
    });
  }

  function validateControl(template, control, index, pointOptions) {
    const list = template.control_templates || [];
    if (!ID_PATTERN.test(control.id)) return "控制模板 ID 需小写字母开头，2–64 位。";
    if (list.some((item, i) => i !== index && item.id === control.id)) return "控制模板 ID 重复：" + control.id;
    if (!control.name) return "控制模板名称不能为空。";
    const names = new Set();
    for (const param of control.params || []) {
      const name = String(param.name || "").trim();
      if (!name) return "控制参数必须包含 name。";
      if (names.has(name)) return "控制参数名重复：" + name;
      names.add(name);
      if (param.min !== undefined && param.max !== undefined && Number(param.min) > Number(param.max)) {
        return `参数 ${name} 的 min 不得大于 max。`;
      }
    }
    const pointIds = new Set(pointOptions.map((item) => item.value));
    for (const precondition of control.preconditions || []) {
      if (!precondition.point || !pointIds.has(precondition.point)) return "前置条件测点不存在：" + (precondition.point || "未选择");
      if (!["eq", "ne", "gt", "gte", "lt", "lte"].includes(precondition.op)) return "前置条件算子非法：" + precondition.op;
    }
    const stepIds = new Set();
    const allSteps = [...(control.steps || []), ...(control.cleanup_steps || [])];
    for (const step of allSteps) {
      if (!step.id) return "步骤必须包含 id。";
      if (stepIds.has(step.id)) return "步骤 ID 重复：" + step.id;
      stepIds.add(step.id);
      if (!STEP_TYPES.includes(step.type)) return "未知步骤类型：" + step.type;
      if (step.type === "modbus_write") {
        if (!FC_WRITE.includes(Number(step.function_code))) return `写步骤 ${step.id} 功能码必须为 05/06/0F/10。`;
        if (!Number.isInteger(Number(step.address)) || Number(step.address) < 0 || Number(step.address) > 65535) {
          return `写步骤 ${step.id} 地址必须在 0–65535。`;
        }
      } else if (step.type === "read_back") {
        if (!FC_READ.includes(Number(step.function_code))) return `读回步骤 ${step.id} 功能码必须为 01–04。`;
        if (step.data_type && !DATA_TYPES.includes(step.data_type)) return `读回步骤 ${step.id} 数据类型非法。`;
      } else if (step.type === "delay") {
        if (!Number.isFinite(Number(step.delay_ms)) || Number(step.delay_ms) < 0) return `延时步骤 ${step.id} 的 delay_ms 必须 ≥ 0。`;
      } else if (step.type === "check_point") {
        if (!step.point || !pointIds.has(step.point)) return `检查步骤 ${step.id} 的测点不存在。`;
      }
    }
    return "";
  }

  async function deleteControl(index) {
    if (!canEdit()) return;
    const t = state.working;
    const control = (t.control_templates || [])[index];
    if (!control) return;
    const yes = await confirmDialog({
      title: "删除控制模板",
      message: `确认删除控制模板 “${control.name || control.id}”（${control.id}）？若设备实例或规则绑定该控制模板，发布校验将失败。`,
      confirmLabel: "删除",
      danger: true,
      testId: "template-control-delete-confirm",
      confirmTestId: "template-control-delete-confirm-ok",
    });
    if (!yes || destroyed) return;
    t.control_templates.splice(index, 1);
    state.validation = null;
    const ok = await persistImmediate();
    if (destroyed) return;
    renderTabPanel();
    if (ok) toast("控制模板已删除并写入草稿", { tone: "success" });
  }

  /* ------------------------------ 规则与脚本 ------------------------------ */

  function renderRulesSection(t) {
    const rules = Array.isArray(t.rules) ? t.rules : [];
    const root = el("div", { class: "el-vstack", testId: "template-rules" });
    const ruleTable = table({
      columns: [
        {
          key: "name",
          label: "规则",
          render: (rule) =>
            el(
              "div",
              { class: "el-vstack", style: { gap: "1px" } },
              el("span", { class: "el-truncate", title: rule.name || rule.id }, rule.name || rule.id || "—"),
              el("span", { class: "el-mono el-caption el-muted" }, rule.id || "—"),
            ),
        },
        { key: "type", label: "类型", render: (rule) => badge(RULE_TYPE_LABELS[rule.type] || rule.type || "—", rule.type === "trigger_control" ? "warning" : "info") },
        { key: "when", label: "条件", mono: true, render: (rule) => el("span", { class: "el-mono el-caption" }, conditionText(rule.when)) },
        {
          key: "target",
          label: "目标",
          mono: true,
          render: (rule) => rule.target_task_id || rule.target_point_id || rule.control_template_id || "—",
        },
        {
          key: "enabled",
          label: "启用",
          align: "center",
          render: (rule) =>
            toggle(Boolean(rule.enabled), (checked) => {
              if (!canEdit()) return;
              rule.enabled = checked;
              invalidateValidation();
              void persistImmediate();
            }, {
              disabled: state.readonly,
              ariaLabel: `启用规则 ${rule.id}`,
              testId: `template-rule-enabled-${rule.id}`,
            }),
        },
        {
          key: "actions",
          label: "操作",
          render: (rule, index) =>
            el(
              "span",
              { class: "el-hstack el-gap-4" },
              iconButton("edit", "编辑规则", () => openRuleModal(index), {
                size: "sm",
                disabled: state.readonly,
                testId: `template-rule-edit-${rule.id}`,
              }),
              iconButton("trash", "删除规则", () => void deleteRule(index), {
                size: "sm",
                disabled: state.readonly,
                testId: `template-rule-delete-${rule.id}`,
              }),
            ),
        },
      ],
      rows: rules,
      rowKey: (rule) => rule.id,
      rowTestId: (rule) => `template-rule-row-${rule.id}`,
      dense: true,
      ariaLabel: "模板内规则",
      empty: "尚未定义模板规则",
      testId: "template-rule-table",
    });
    root.append(
      section("模板规则", [ruleTable], {
        description: "模板级 conditional_task / event_task / 虚拟点赋值 / 联动控制规则；启用状态写入草稿。",
        actions: [
          button("新增规则", {
            variant: "secondary",
            size: "sm",
            icon: "plus",
            testId: "template-rule-add",
            disabled: state.readonly,
            onClick: () => openRuleModal(-1),
          }),
        ],
        testId: "template-rule-section",
      }),
    );
    return root;
  }

  function renderScriptsSection(t) {
    const scripts = Array.isArray(t.scripts) ? t.scripts : [];
    const body = el("div", { class: "el-vstack", style: { gap: "8px" }, testId: "template-script-list" });
    if (!scripts.length) {
      body.append(el("div", { class: "el-caption el-muted" }, "模板未定义 Lua 脚本。脚本可在全局规则编排中引用模板测点。"));
    }
    for (const script of scripts) {
      const trigger = script.trigger || {};
      const limit = script.limits || {};
      body.append(
        section(
          `${script.name || script.id} · ${script.id}`,
          [
            el(
              "div",
              { class: "el-hstack el-wrap" },
              badge(script.enabled === false ? "已停用" : "启用", script.enabled === false ? "disabled" : "success"),
              badge(`触发 ${trigger.mode || "—"}`, "info", { mono: true }),
              trigger.mode === "on_point_change" && Array.isArray(trigger.points)
                ? el("span", { class: "el-caption el-muted el-mono" }, trigger.points.join(", "))
                : null,
              limit.timeout_ms !== undefined ? badge(`超时 ${limit.timeout_ms}ms`, "neutral") : null,
              limit.queue !== undefined ? badge(`队列 ${limit.queue}`, "neutral") : null,
            ),
            codeBlock(script.code || "", {
              title: `${script.id || "script"}.lua`,
              copyable: true,
              maxHeight: 280,
              testId: `template-script-code-${script.id}`,
            }),
          ],
          { testId: `template-script-card-${script.id}`, className: "el-template-script" },
        ),
      );
    }
    return section("Lua 脚本预览", body, {
      description: "脚本以 JetBrains Mono 等宽字体只读预览；沙箱限额与全局脚本一致。",
      testId: "template-scripts",
    });
  }

  function renderScriptTab() {
    const t = state.working;
    const root = el("div", { class: "el-vstack el-template-script-tab", testId: "template-script" });
    root.append(renderRulesSection(t), renderScriptsSection(t));

    const jsonSection = section(
      "模板 JSON 预览",
      [
        jsonBlock(stripRuntime(t), {
          title: `${t.id}@${t.version}.json`,
          copyable: true,
          maxHeight: 360,
          testId: "template-json",
        }),
      ],
      { description: "当前完整模板对象（含本地未发布编辑）；复制或下载后可用于导入。", testId: "template-json-section" },
    );
    root.append(jsonSection);

    const validationSlot = el("div", { testId: "template-script-validation-result" });
    validationSlot.append(validationResultNode(state.validation));
    root.append(
      section(
        "模板静态校验与导出",
        [validationSlot],
        {
          description: "校验与导出使用当前模板对象；导入入口位于左侧模板库工具栏。",
          actions: [
            button("静态校验", {
              variant: "secondary",
              size: "sm",
              icon: "shield",
              testId: "template-script-validate",
              onClick: (event) => void runValidation(event.currentTarget),
            }),
            button("导出 JSON", {
              variant: "secondary",
              size: "sm",
              icon: "download",
              testId: "template-script-export",
              onClick: () => exportTemplate(),
            }),
            button("导入 JSON", {
              variant: "secondary",
              size: "sm",
              icon: "upload",
              testId: "template-script-import",
              disabled: state.readonly,
              onClick: () => openImportTemplate(),
            }),
          ],
          testId: "template-script-validate-section",
        },
      ),
    );
    return root;
  }

  function openRuleModal(index) {
    if (!canEdit()) return;
    const t = state.working;
    if (!Array.isArray(t.rules)) t.rules = [];
    const rules = t.rules;
    const editing = index >= 0 && rules[index]
      ? deepClone(rules[index])
      : {
          id: newId("rule_custom_", new Set(rules.map((item) => item.id))),
          name: "新建模板规则",
          type: "conditional_task",
          enabled: true,
          when: { op: "eq", point: "", value: true },
          target_task_id: (t.tasks && t.tasks[0] && t.tasks[0].id) || "",
          last_triggered_at: null,
          trigger_count: 0,
        };
    const when = editing.when && typeof editing.when === "object" ? editing.when : { op: "eq" };
    editing.when = when;
    const errorEl = el("div", { class: "el-field-error", role: "alert", hidden: true, testId: "rule-form-error" });
    let modal;
    const idInput = input({
      value: editing.id || "",
      mono: true,
      testId: "rule-form-id",
      onInput: (value) => {
        editing.id = value;
        errorEl.hidden = true;
      },
    });
    const nameInput = input({
      value: editing.name || "",
      testId: "rule-form-name",
      onInput: (value) => {
        editing.name = value;
      },
    });
    const typeSelect = select({
      options: RULE_TYPES.map((type) => ({ value: type, label: `${type} · ${RULE_TYPE_LABELS[type]}` })),
      value: editing.type || "conditional_task",
      testId: "rule-form-type",
      ariaLabel: "规则类型",
      onChange: (value) => {
        editing.type = value;
        renderTargetField();
      },
    });
    const enabledBox = checkbox("启用规则", editing.enabled !== false, (checked) => {
      editing.enabled = checked;
    }, { testId: "rule-form-enabled" });
    const opSelect = select({
      options: CONDITION_OPS.map((op) => ({ value: op, label: op })),
      value: when.op || "eq",
      testId: "rule-form-op",
      ariaLabel: "条件算子",
      onChange: (value) => {
        when.op = value;
      },
    });
    const pointField = select({
      options: [{ value: "", label: "选择条件测点…" }, ...pointIdOptions(t)],
      value: when.point || "",
      testId: "rule-form-point",
      ariaLabel: "条件测点",
      onChange: (value) => {
        when.point = value;
      },
    });
    const valueInput = input({
      value: literalText(when.value),
      testId: "rule-form-value",
      onInput: (value) => {
        when.value = parseLiteral(value);
      },
    });
    const targetWrap = el("div", { class: "el-template-rule-target" });
    function renderTargetField() {
      targetWrap.replaceChildren();
      if (editing.type === "conditional_task" || editing.type === "event_task") {
        targetWrap.append(
          field("目标任务", select({
            options: (t.tasks || []).map((task) => ({ value: task.id, label: `${task.id} · ${task.name || ""}` })),
            value: editing.target_task_id || "",
            testId: "rule-form-target-task",
            ariaLabel: "目标任务",
            onChange: (value) => {
              editing.target_task_id = value;
            },
          }), { required: true }),
        );
      } else if (editing.type === "set_virtual_point") {
        targetWrap.append(
          field("目标虚拟点", select({
            options: (t.virtual_points || []).map((point) => ({ value: point.id, label: `${point.id} · ${point.name || ""}` })),
            value: editing.target_point_id || "",
            testId: "rule-form-target-point",
            ariaLabel: "目标虚拟点",
            onChange: (value) => {
              editing.target_point_id = value;
            },
          }), { required: true }),
        );
      } else {
        targetWrap.append(
          field("目标控制模板", select({
            options: (t.control_templates || []).map((control) => ({ value: control.id, label: `${control.id} · ${control.name || ""}` })),
            value: editing.control_template_id || "",
            testId: "rule-form-target-control",
            ariaLabel: "目标控制模板",
            onChange: (value) => {
              editing.control_template_id = value;
            },
          }), { required: true }),
        );
      }
    }
    renderTargetField();

    const form = el(
      "div",
      { class: "el-vstack" },
      formGrid(
        field("规则名称", nameInput, { required: true }),
        field("规则 ID", idInput, { required: true }),
        field("规则类型", typeSelect),
        field("条件算子", opSelect),
        field("条件测点", pointField),
        field("条件值", valueInput, { hint: "布尔/数值/字符串按字面解析；rising_edge 等算子的值可留空。" }),
      ),
      targetWrap,
      enabledBox,
      errorEl,
    );
    const saveBtn = button("保存规则", {
      variant: "primary",
      icon: "save",
      testId: "rule-form-save",
      onClick: async () => {
        const next = deepClone(editing);
        next.id = String(idInput.value || "").trim();
        next.name = String(nameInput.value || "").trim();
        next.type = String(typeSelect.value || "conditional_task");
        next.enabled = Boolean(enabledBox.input.checked);
        const nextWhen = { op: String(opSelect.value || "eq") };
        if (pointField.value) nextWhen.point = pointField.value;
        if (valueInput.value.trim() !== "") nextWhen.value = parseLiteral(valueInput.value);
        next.when = nextWhen;
        const message = validateRule(t, next, index);
        if (message) {
          errorEl.textContent = message;
          errorEl.hidden = false;
          return;
        }
        setBusy(saveBtn, true);
        if (index >= 0) rules[index] = next;
        else rules.push(next);
        state.validation = null;
        const ok = await persistImmediate();
        if (saveBtn.isConnected) setBusy(saveBtn, false);
        if (!destroyed && ok) {
          modal.close();
          renderTabPanel();
          toast(index >= 0 ? "规则已更新到草稿" : "规则已添加到草稿", { tone: "success" });
        }
      },
    });
    modal = openViewModal({
      title: index >= 0 ? "编辑模板规则" : "新增模板规则",
      description: "规则条件支持 eq/ne/gt/gte/lt/lte/changed/rising_edge/falling_edge/quality_is。",
      content: form,
      width: 700,
      testId: "template-rule-modal",
      initialFocus: nameInput,
      actions: [button("取消", { variant: "secondary", onClick: () => modal.close() }), saveBtn],
    });
  }

  function validateRule(t, rule, index) {
    const rules = t.rules || [];
    if (!ID_PATTERN.test(rule.id)) return "规则 ID 需小写字母开头，2–64 位。";
    if (rules.some((item, i) => i !== index && item.id === rule.id)) return "规则 ID 重复：" + rule.id;
    if (!rule.name) return "规则名称不能为空。";
    if (!RULE_TYPES.includes(rule.type)) return "规则类型非法。";
    if (!CONDITION_OPS.includes(rule.when && rule.when.op)) return "条件算子非法。";
    if (!rule.when || !rule.when.point) return "请选择条件测点。";
    if (rule.type === "conditional_task" || rule.type === "event_task") {
      if (!rule.target_task_id) return "请选择目标任务。";
      if (!(t.tasks || []).some((task) => task.id === rule.target_task_id)) return "目标任务不存在。";
    } else if (rule.type === "set_virtual_point") {
      if (!rule.target_point_id) return "请选择目标虚拟点。";
      if (!(t.virtual_points || []).some((point) => point.id === rule.target_point_id)) return "目标虚拟点不存在。";
    } else if (rule.type === "trigger_control") {
      if (!rule.control_template_id) return "请选择目标控制模板。";
      if (!(t.control_templates || []).some((control) => control.id === rule.control_template_id)) return "目标控制模板不存在。";
    }
    return "";
  }

  async function deleteRule(index) {
    if (!canEdit()) return;
    const t = state.working;
    const rule = (t.rules || [])[index];
    if (!rule) return;
    const yes = await confirmDialog({
      title: "删除模板规则",
      message: `确认删除规则 “${rule.name || rule.id}”（${rule.id}）？`,
      confirmLabel: "删除",
      danger: true,
      testId: "template-rule-delete-confirm",
      confirmTestId: "template-rule-delete-confirm-ok",
    });
    if (!yes || destroyed) return;
    t.rules.splice(index, 1);
    state.validation = null;
    const ok = await persistImmediate();
    if (destroyed) return;
    renderTabPanel();
    if (ok) toast("规则已删除并写入草稿", { tone: "success" });
  }

  /* ------------------------------ 新建 / 导入 / 复制 ------------------------------ */

  function openNewTemplate() {
    if (state.readonly) {
      toast("核心服务离线，暂不可新建模板", { tone: "danger" });
      return;
    }
    let modal;
    const errorEl = el("div", { class: "el-field-error", role: "alert", hidden: true, testId: "template-new-error" });
    const ids = new Set(state.templates.map((item) => item.id));
    const idInput = input({
      value: newId("tpl_custom_", ids),
      mono: true,
      testId: "template-new-id",
      onInput: () => {
        errorEl.hidden = true;
      },
    });
    const versionInput = input({ value: "1.0.0", mono: true, testId: "template-new-version" });
    const nameInput = input({ value: "新建设备模板", testId: "template-new-name" });
    const descriptionInput = textarea({ value: "", rows: 3, testId: "template-new-description" });
    const form = el(
      "div",
      { class: "el-vstack" },
      formGrid(
        field("模板 ID", idInput, { required: true, hint: "小写字母开头，2–64 位；可含数字、下划线、连字符。" }),
        field("初始版本", versionInput, { required: true, hint: "x.y.z，例如 1.0.0。" }),
      ),
      field("模板名称", nameInput, { required: true }),
      field("描述", descriptionInput),
      errorEl,
    );
    const saveBtn = button("创建模板", {
      variant: "primary",
      icon: "plus",
      testId: "template-new-confirm",
      onClick: async () => {
        const id = String(idInput.value || "").trim();
        const version = String(versionInput.value || "").trim();
        const name = String(nameInput.value || "").trim();
        if (!ID_PATTERN.test(id)) {
          errorEl.textContent = "模板 ID 需小写字母开头，2–64 位，可含数字、下划线、连字符。";
          errorEl.hidden = false;
          return;
        }
        if (!VERSION_PATTERN.test(version)) {
          errorEl.textContent = "版本必须为 x.y.z。";
          errorEl.hidden = false;
          return;
        }
        if (state.templates.some((item) => item.id === id && item.version === version)) {
          errorEl.textContent = "该 (id, version) 已存在，请使用复制升版。";
          errorEl.hidden = false;
          return;
        }
        if (!name) {
          errorEl.textContent = "模板名称不能为空。";
          errorEl.hidden = false;
          return;
        }
        setBusy(saveBtn, true);
        try {
          const result = await dataClient.templates.createTemplate({
            id,
            version,
            name,
            description: String(descriptionInput.value || ""),
            tasks: [],
            points: [],
            virtual_points: [],
            control_templates: [],
            rules: [],
            scripts: [],
          });
          if (destroyed) return;
          modal.close();
          toast(`模板 ${result.id}@${result.version} 已创建到草稿`, { tone: "success" });
          await reloadTemplatesAndSelect(result.id, result.version, { user: true });
          if (state.bp === "sm") twoPane.dataset.pane = "main";
        } catch (error) {
          if (!destroyed) {
            errorEl.textContent = error && error.message ? error.message : "创建模板失败";
            errorEl.hidden = false;
          }
        } finally {
          if (saveBtn.isConnected) setBusy(saveBtn, false);
        }
      },
    });
    modal = openViewModal({
      title: "新建设备模板",
      description: "新模板写入草稿，不会直接生效；创建后可继续添加任务与测点。",
      content: form,
      width: 600,
      testId: "template-new-modal",
      initialFocus: idInput,
      actions: [button("取消", { variant: "secondary", onClick: () => modal.close() }), saveBtn],
    });
  }

  function openImportTemplate() {
    if (state.readonly) {
      toast("核心服务离线，暂不可导入模板", { tone: "danger" });
      return;
    }
    let modal;
    const errorEl = el("div", { class: "el-field-error", role: "alert", hidden: true, testId: "template-import-error" });
    const textArea = textarea({
      value: "",
      rows: 12,
      mono: true,
      placeholder: '{ "id": "tpl_custom_1", "version": "1.0.0", "name": "…", "tasks": [], "points": [] }',
      testId: "template-import-json",
    });
    const fileInput = el("input", {
      type: "file",
      accept: ".json,application/json",
      class: "el-input",
      testId: "template-import-file",
      "aria-label": "选择模板 JSON 文件",
    });
    fileInput.addEventListener("change", () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      readFileText(file)
        .then((text) => {
          textArea.value = text;
          errorEl.hidden = true;
        })
        .catch((error) => {
          errorEl.textContent = error && error.message ? error.message : "读取文件失败";
          errorEl.hidden = false;
        });
    });
    const form = el(
      "div",
      { class: "el-vstack" },
      el("div", { class: "el-caption el-muted" }, "支持单个模板对象、{ template: … } 包装或数组（取首项）；导入写入草稿，不直接生效。"),
      field("从文件载入（可选）", fileInput),
      field("模板 JSON", textArea, { required: true }),
      errorEl,
    );
    const saveBtn = button("导入草稿", {
      variant: "primary",
      icon: "upload",
      testId: "template-import-confirm",
      onClick: async () => {
        const text = String(textArea.value || "").trim();
        if (!text) {
          errorEl.textContent = "请粘贴或载入模板 JSON。";
          errorEl.hidden = false;
          return;
        }
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch (error) {
          errorEl.textContent = "JSON 解析失败：" + (error && error.message ? error.message : error);
          errorEl.hidden = false;
          return;
        }
        setBusy(saveBtn, true);
        try {
          const result = await dataClient.templates.importTemplate(text);
          if (destroyed) return;
          const record = await dataClient.templates.getTemplate(result.id, result.version);
          const extra = parsed && parsed.template ? parsed.template : Array.isArray(parsed) ? parsed[0] : parsed;
          if (extra && Array.isArray(extra.params) && extra.params.length) {
            const merged = stripRuntime(record);
            merged.params = deepClone(extra.params);
            await dataClient.config.updateDraft(templatePath(merged), merged);
          }
          modal.close();
          toast(`模板 ${result.id}@${result.version} 已导入草稿`, { tone: "success" });
          await reloadTemplatesAndSelect(result.id, result.version, { user: true });
          if (state.bp === "sm") twoPane.dataset.pane = "main";
        } catch (error) {
          if (!destroyed) {
            errorEl.textContent = error && error.message ? error.message : "导入模板失败";
            errorEl.hidden = false;
          }
        } finally {
          if (saveBtn.isConnected) setBusy(saveBtn, false);
        }
      },
    });
    modal = openViewModal({
      title: "导入设备模板 JSON",
      description: "导入内容先进入草稿；校验与发布闭环由全局草稿抽屉完成。",
      content: form,
      width: 720,
      testId: "template-import-modal",
      initialFocus: textArea,
      actions: [button("取消", { variant: "secondary", onClick: () => modal.close() }), saveBtn],
    });
  }

  function openDuplicateTemplate() {
    if (!state.working || !canEdit()) {
      if (!state.working) toast("请先选择模板", { tone: "info" });
      return;
    }
    const t = state.working;
    let modal;
    const errorEl = el("div", { class: "el-field-error", role: "alert", hidden: true, testId: "template-duplicate-error" });
    const versionInput = input({
      value: bumpMinor(t.version),
      mono: true,
      testId: "template-duplicate-version",
      onInput: () => {
        errorEl.hidden = true;
      },
    });
    const existingVersions = state.templates.filter((item) => item.id === t.id).map((item) => item.version);
    const form = el(
      "div",
      { class: "el-vstack" },
      el(
        "div",
        { class: "el-hstack el-wrap" },
        badge(`${t.id}@${t.version}`, "neutral", { mono: true }),
        sizedIcon("arrow-right", 14),
        badge(`v${bumpMinor(t.version)}`, "accent", { mono: true }),
      ),
      el("div", { class: "el-caption el-muted" }, "复制当前模板全部内容（任务、测点、虚拟点、控制、规则、脚本、参数定义）为新版本快照，并自动选中新版本。已有版本：" + (existingVersions.join(", ") || "—")),
      field("新版本号", versionInput, { required: true, hint: "x.y.z；默认递增次版本号。" }),
      errorEl,
    );
    const saveBtn = button("复制并选中", {
      variant: "primary",
      icon: "copy",
      testId: "template-duplicate-confirm",
      onClick: async () => {
        const nextVersion = String(versionInput.value || "").trim();
        if (!VERSION_PATTERN.test(nextVersion)) {
          errorEl.textContent = "版本必须为 x.y.z。";
          errorEl.hidden = false;
          return;
        }
        if (state.templates.some((item) => item.id === t.id && item.version === nextVersion)) {
          errorEl.textContent = "该版本已存在：" + nextVersion;
          errorEl.hidden = false;
          return;
        }
        setBusy(saveBtn, true);
        try {
          await flushSaveNow();
          const result = await dataClient.templates.duplicateTemplate(t.id, t.version, nextVersion);
          if (destroyed) return;
          modal.close();
          toast(`已复制为 ${result.id}@${result.version}（草稿）`, { tone: "success" });
          await reloadTemplatesAndSelect(result.id, result.version, { user: true });
          if (state.bp === "sm") twoPane.dataset.pane = "main";
        } catch (error) {
          if (!destroyed) {
            errorEl.textContent = error && error.message ? error.message : "复制模板失败";
            errorEl.hidden = false;
          }
        } finally {
          if (saveBtn.isConnected) setBusy(saveBtn, false);
        }
      },
    });
    modal = openViewModal({
      title: "复制模板为新版本",
      description: "版本快照创建后出现在左侧版本列表并自动选中。",
      content: form,
      width: 560,
      testId: "template-duplicate-modal",
      initialFocus: versionInput,
      actions: [button("取消", { variant: "secondary", onClick: () => modal.close() }), saveBtn],
    });
  }

  /* ------------------------------ 模态与刷新 ------------------------------ */

  function openViewModal(options) {
    let handle = null;
    handle = openModal({
      ...options,
      onClose: (value) => {
        if (handle) openModals.delete(handle);
        if (typeof options.onClose === "function") options.onClose(value);
      },
    });
    if (handle) openModals.add(handle);
    return handle;
  }

  async function manualRefresh(btn) {
    if (destroyed) return;
    setBusy(btn, true);
    try {
      await flushSaveNow();
      const list = await dataClient.templates.listTemplates();
      if (destroyed) return;
      state.templates = orderedTemplates(list);
      renderList({ preserveScroll: true });
      try {
        state.draftStatus = await dataClient.config.getStatus();
        updateDraftBadge();
      } catch (error) {
        console.warn("[templates] 读取草稿状态失败：" + (error && error.message ? error.message : error));
      }
      if (state.selectedKey) {
        const { id, version } = splitKey(state.selectedKey);
        await loadTemplate(id, version, { updateQuery: false });
      } else if (state.templates.length) {
        const record = pickInitialRecord(routeQuery.id, routeQuery.version);
        if (record) await loadTemplate(record.id, record.version, { updateQuery: false });
      } else {
        renderEditorEmpty();
      }
      if (!destroyed) toast("模板库已刷新", { tone: "success" });
    } catch (error) {
      if (!destroyed) handleError(error, "刷新模板库");
    } finally {
      if (btn && btn.isConnected) setBusy(btn, false);
    }
  }

  function scheduleRefresh() {
    if (destroyed || refreshTimer) return;
    const wait = Math.max(0, 260 - (Date.now() - lastRefreshAt));
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      lastRefreshAt = Date.now();
      void refreshFromDraft();
    }, wait);
  }

  async function refreshFromDraft() {
    if (destroyed) return;
    try {
      const list = await dataClient.templates.listTemplates();
      if (destroyed) return;
      const nextTemplates = orderedTemplates(list);
      if (!sameJSON(nextTemplates, state.templates)) {
        state.templates = nextTemplates;
        renderList({ preserveScroll: true });
      } else {
        updateActionAvailability();
        updateCountBadge();
      }
    } catch (error) {
      console.warn("[templates] 刷新模板列表失败：" + (error && error.message ? error.message : error));
    }
    try {
      state.draftStatus = await dataClient.config.getStatus();
      if (!destroyed) updateDraftBadge();
    } catch (error) {
      console.warn("[templates] 刷新草稿状态失败：" + (error && error.message ? error.message : error));
    }
    if (destroyed || !state.selectedKey || !state.working || saveTimer || state.saving > 0) return;
    if (Date.now() - lastLocalSaveAt < 700) return;
    const capturedKey = state.selectedKey;
    const { id, version } = splitKey(capturedKey);
    try {
      const raw = await dataClient.templates.getTemplate(id, version);
      if (destroyed || state.selectedKey !== capturedKey || saveTimer || state.saving > 0) return;
      if (Date.now() - lastLocalSaveAt < 700) return;
      const fresh = stripRuntime(raw);
      if (sameJSON(fresh, state.working)) return;
      state.working = fresh;
      state.refs = {
        device_count: Number(raw.device_count) || 0,
        device_ids: Array.isArray(raw.device_ids) ? raw.device_ids.slice() : [],
      };
      state.validation = null;
      renderEditor({ preserveScroll: true });
      syncListSelection();
    } catch (error) {
      if (error && error.code === "NOT_FOUND") {
        state.working = null;
        state.selectedKey = null;
        if (state.templates.length) {
          const record = state.templates[0];
          await selectTemplate(record.id, record.version, { updateQuery: false });
        } else {
          renderList();
          renderEditorEmpty();
        }
      } else {
        console.warn("[templates] 刷新当前模板失败：" + (error && error.message ? error.message : error));
      }
    }
  }

  /* ------------------------------ 启动与生命周期 ------------------------------ */

  async function boot() {
    const results = await Promise.allSettled([
      dataClient.templates.listTemplates(),
      dataClient.system.getHealth(),
      dataClient.config.getStatus(),
    ]);
    if (destroyed) return;
    const [templateResult, healthResult, statusResult] = results;
    if (healthResult.status === "fulfilled") applyHealthFlags(healthResult.value);
    else {
      state.readonly = false;
      state.storageDegraded = false;
      console.warn("[templates] 读取健康状态失败：" + (healthResult.reason && healthResult.reason.message ? healthResult.reason.message : healthResult.reason));
    }
    if (statusResult.status === "fulfilled") state.draftStatus = statusResult.value;
    updateActionAvailability();

    if (templateResult.status === "rejected") {
      state.templates = [];
      state.booted = true;
      renderList();
      renderEditorError(templateResult.reason, () => {
        listEl.replaceChildren(loadingState("正在加载模板库…"));
        editorEl.replaceChildren(loadingState("正在加载设备模板…"));
        void boot();
      });
      return;
    }

    state.templates = orderedTemplates(templateResult.value);
    renderList();
    const record = pickInitialRecord(routeQuery.id, routeQuery.version);
    if (record) {
      const reveal = Boolean(routeQuery.id) && state.bp === "sm";
      await loadTemplate(record.id, record.version, {
        initial: true,
        tab: initialTab,
        reveal,
        updateQuery: Boolean(routeQuery.id || routeQuery.tab),
      });
    } else {
      renderEditorEmpty();
    }
    if (destroyed) return;
    state.booted = true;
    updateActionAvailability();
  }

  function onLayoutChange(bp) {
    if (destroyed) return;
    if (bp === "sm" && prevBp !== "sm") twoPane.dataset.pane = "aside";
    prevBp = bp;
    state.bp = bp;
  }

  function onHealthEvent(payload) {
    if (destroyed || !state.booted) return;
    const changed = applyHealthFlags(payload);
    if (!changed) return;
    renderList({ preserveScroll: true });
    if (state.working) renderEditor({ preserveScroll: true });
  }

  function onDraftEvent() {
    if (destroyed || !state.booted) return;
    scheduleRefresh();
  }

  unsubs.push(dataClient.on("draft", onDraftEvent));
  unsubs.push(dataClient.on("health", onHealthEvent));
  layoutUnsub = typeof ctx.onLayout === "function" ? ctx.onLayout(onLayoutChange) : () => {};
  prevBp = state.bp;

  void boot().catch((error) => {
    if (destroyed) return;
    console.warn("[templates] 初始化失败：" + (error && error.message ? error.message : error));
    state.booted = true;
    renderEditorError(error, () => {
      listEl.replaceChildren(loadingState("正在加载模板库…"));
      editorEl.replaceChildren(loadingState("正在加载设备模板…"));
      void boot();
    });
  });

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (saveTimer) clearTimeout(saveTimer);
      if (hexTimer) clearTimeout(hexTimer);
      if (refreshTimer) clearTimeout(refreshTimer);
      saveTimer = null;
      hexTimer = null;
      refreshTimer = null;
      for (const id of Array.from(rafIds)) {
        try {
          cancelAnimationFrame(id);
        } catch {
          /* 忽略 */
        }
      }
      rafIds.clear();
      for (const unsubscribe of unsubs.splice(0)) {
        try {
          unsubscribe();
        } catch {
          /* 忽略取消订阅异常 */
        }
      }
      try {
        layoutUnsub();
      } catch {
        /* 忽略布局取消订阅异常 */
      }
      for (const handle of Array.from(openModals)) {
        try {
          handle.close("view-destroy");
        } catch {
          /* 忽略关闭异常 */
        }
      }
      openModals.clear();
    },
    async beforeLeave() {
      try {
        await flushSaveNow();
      } catch (error) {
        console.warn("[templates] 离开视图前保存草稿失败：" + (error && error.message ? error.message : error));
      }
      return true;
    },
    focusSearch() {
      if (!searchField || !searchField.input) return false;
      if (state.bp === "sm") twoPane.dataset.pane = "aside";
      searchField.input.focus();
      return true;
    },
  };
}
