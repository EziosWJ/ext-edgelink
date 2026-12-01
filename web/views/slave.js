/**
 * web/views/slave.js — 从站映射（Modbus TCP Server）。
 *
 * 信息架构：
 *  - 顶部从站服务配置：全局开关、监听地址、Unit ID、状态/质量寄存器基址与安全提示；
 *  - 映射表：按寄存器类型筛选，点击行查看解码与绑定详情；
 *  - 冲突检视：汇总重叠区间与缺少 control_binding 的写映射，并演示 validateMappings 错误；
 *  - 地址空间：按寄存器类型绘制区间条，保留窗口标出 9000/9100 基址；
 *  - 寄存器语义：状态 0–4 与质量 0–5 图例。
 *
 * 所有修改都写入 DataClient 的配置草稿，发布后生效；核心离线时只读展示最后已知配置。
 * 刷新采用事件合并与局部重建，保留筛选、选中、表单草稿与滚动位置。
 */

import {
  el,
  icon,
  iconButton,
  button,
  badge,
  toggle,
  select,
  input,
  field,
  searchInput,
  section,
  table,
  rangeBar,
  banner,
  emptyState,
  loadingState,
  errorState,
  setBusy,
  kvList,
  slideOver,
  qualityBadge,
} from "../components.js";
import {
  fmtInt,
  registerTypeLabel,
  accessLabel,
  formatAddress,
} from "../format.js";

/* -------------------------------------------------------------------------- */
/* 常量                                                                       */
/* -------------------------------------------------------------------------- */

const REFRESH_DEBOUNCE_MS = 160;
const SEARCH_DEBOUNCE_MS = 120;

const REGISTER_TYPES = ["coil", "discrete", "holding", "input"];

const FC_BY_TYPE = {
  coil: "01",
  discrete: "02",
  holding: "03",
  input: "04",
};

const TYPE_FILTER_OPTIONS = [
  { value: "all", label: "全部类型" },
  { value: "coil", label: "线圈 (01)" },
  { value: "discrete", label: "离散输入 (02)" },
  { value: "holding", label: "保持寄存器 (03)" },
  { value: "input", label: "输入寄存器 (04)" },
];

const STATUS_SEMANTICS = [
  { code: 0, name: "Idle", zh: "空闲", tone: "neutral", detail: "等待控制指令" },
  { code: 1, name: "Running/Accepted", zh: "执行中 / 已受理", tone: "info", detail: "控制步骤正在推进" },
  { code: 2, name: "Succeeded", zh: "成功", tone: "success", detail: "控制执行完成" },
  { code: 3, name: "Failed", zh: "失败", tone: "danger", detail: "控制执行失败，请查看审计" },
  {
    code: 4,
    name: "UnknownTimeout",
    zh: "未知超时 · 可能已送达，禁止自动重试",
    tone: "warning",
    detail: "可能已送达设备，禁止自动重试",
  },
];

const QUALITY_CODES = ["good", "init", "bad_comm", "invalid", "stale", "paused"];

const NOTE_TONE_VAR = {
  danger: "danger",
  warning: "warning",
  info: "info",
  success: "success",
  neutral: "muted",
};

const ACCESS_TONES = {
  ro: "neutral",
  wo: "warning",
  rw: "accent",
};

/* -------------------------------------------------------------------------- */
/* 数据与展示小工具                                                            */
/* -------------------------------------------------------------------------- */

function numOf(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function safeTestId(value, fallback = "item") {
  const text = value === undefined || value === null || value === "" ? fallback : String(value);
  return text.replace(/[^a-zA-Z0-9_-]+/g, "_");
}

function accessOf(mapping) {
  return mapping && ["ro", "wo", "rw"].includes(mapping.access) ? mapping.access : "ro";
}

function isWriteAccess(access) {
  return access === "wo" || access === "rw";
}

function intervalOf(mapping) {
  if (!mapping) return null;
  const start = Number(mapping.address);
  const count = Number(mapping.reg_count === undefined ? 1 : mapping.reg_count);
  if (!Number.isInteger(start) || start < 0 || start > 65535) return null;
  if (!Number.isInteger(count) || count < 1 || start + count > 65536) return null;
  return { start, end: start + count, count };
}

function typeOrder(type) {
  const index = REGISTER_TYPES.indexOf(type);
  return index === -1 ? REGISTER_TYPES.length : index;
}

function mappingCompare(a, b) {
  const byType = typeOrder(a.register_type) - typeOrder(b.register_type);
  if (byType !== 0) return byType;
  const byAddress = numOf(a.address, 0) - numOf(b.address, 0);
  if (byAddress !== 0) return byAddress;
  return String(a.id || "").localeCompare(String(b.id || ""));
}

/**
 * validateMappings 的适配层：视图内部用 null 表示“无质量寄存器”，
 * 但后端校验器只看 `!== undefined`，null 会被 Number(null)=0 误判为地址 0。
 * 传入校验前删除空字段，避免正常的无质量寄存器映射产生虚假重叠。
 */
function mappingsForValidation(mappings) {
  return (Array.isArray(mappings) ? mappings : []).map((mapping) => {
    const copy = { ...mapping };
    if (copy.quality_register === null || copy.quality_register === undefined) {
      delete copy.quality_register;
    }
    if (copy.control_binding && typeof copy.control_binding === "object") {
      const binding = { ...copy.control_binding };
      if (binding.status_register === null || binding.status_register === undefined) {
        delete binding.status_register;
      }
      copy.control_binding = binding;
    }
    return copy;
  });
}

function normalizeConfig(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const list = Array.isArray(source.mappings) ? source.mappings : [];
  const mappings = list
    .filter((mapping) => mapping && typeof mapping === "object")
    .map((mapping, index) => {
      const binding = mapping.control_binding;
      const qualityRegister = Number(mapping.quality_register);
      return {
        ...mapping,
        id: String(mapping.id || "map_" + (index + 1)),
        register_type: typeof mapping.register_type === "string" && mapping.register_type
          ? mapping.register_type
          : "holding",
        address: numOf(mapping.address, 0),
        reg_count: numOf(mapping.reg_count === undefined ? 1 : mapping.reg_count, 1),
        data_type: mapping.data_type ? String(mapping.data_type) : "",
        byte_order: mapping.byte_order ? String(mapping.byte_order) : "",
        access: accessOf(mapping),
        source_point: mapping.source_point ? String(mapping.source_point) : "",
        scale: numOf(mapping.scale, 1),
        offset: numOf(mapping.offset, 0),
        quality_register:
          mapping.quality_register === undefined || mapping.quality_register === null || mapping.quality_register === ""
            ? null
            : Number.isFinite(qualityRegister)
              ? qualityRegister
              : null,
        control_binding:
          binding && typeof binding === "object" ? { ...binding } : null,
      };
    });
  return {
    enabled: source.enabled === true,
    listen_addr:
      typeof source.listen_addr === "string" && source.listen_addr
        ? source.listen_addr
        : "0.0.0.0:5020",
    unit_id: Number.isInteger(Number(source.unit_id)) ? Number(source.unit_id) : 1,
    status_base_address: Number.isInteger(Number(source.status_base_address))
      ? Number(source.status_base_address)
      : 9000,
    quality_base_address: Number.isInteger(Number(source.quality_base_address))
      ? Number(source.quality_base_address)
      : 9100,
    listening: source.listening !== undefined ? Boolean(source.listening) : source.enabled === true,
    mappings: mappings.slice().sort(mappingCompare),
  };
}

/**
 * 本地冲突分析：与 validateMappings 的重叠算法保持一致，用于行高亮与即时汇总。
 * validation 仅用于补充实体级错误标记。
 */
function analyzeMappings(mappings, validation) {
  const list = Array.isArray(mappings) ? mappings : [];
  const byType = new Map();
  for (const mapping of list) {
    const interval = intervalOf(mapping);
    if (!interval) continue;
    const type = mapping.register_type || "unknown";
    if (!byType.has(type)) byType.set(type, []);
    byType.get(type).push({
      id: String(mapping.id),
      start: interval.start,
      end: interval.end,
    });
  }

  const overlaps = [];
  const overlapIds = new Set();
  for (const [type, intervals] of byType.entries()) {
    intervals.sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 0; i < intervals.length; i += 1) {
      for (let j = i + 1; j < intervals.length; j += 1) {
        if (intervals[j].start >= intervals[i].end) break;
        overlapIds.add(intervals[i].id);
        overlapIds.add(intervals[j].id);
        overlaps.push({
          type,
          a: intervals[i].id,
          b: intervals[j].id,
          range:
            "[" + intervals[i].start + ", " + intervals[i].end + ") ∩ [" +
            intervals[j].start + ", " + intervals[j].end + ")",
        });
      }
    }
  }

  const unbound = [];
  const unboundIds = new Set();
  const missingSource = [];
  const missingSourceIds = new Set();
  for (const mapping of list) {
    const id = String(mapping.id);
    const access = accessOf(mapping);
    if (isWriteAccess(access)) {
      const binding = mapping.control_binding;
      if (!binding || !binding.control_template_id) {
        unbound.push(mapping);
        unboundIds.add(id);
      }
    }
    if ((access === "ro" || access === "rw") && !mapping.source_point) {
      missingSource.push(mapping);
      missingSourceIds.add(id);
    }
  }

  const errorIds = new Set();
  const errors = validation && Array.isArray(validation.errors) ? validation.errors : [];
  for (const error of errors) {
    if (error && error.entity_id !== undefined && error.entity_id !== null && error.entity_id !== "") {
      errorIds.add(String(error.entity_id));
    }
  }

  return { overlaps, overlapIds, unbound, unboundIds, missingSource, missingSourceIds, errorIds };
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
  let searchTimer = 0;
  let writeBusy = false;
  let validationWarned = false;
  let refreshError = null;

  let config = null;
  let rawMappings = [];
  let health = null;
  let draftStatus = null;
  let validation = null;
  let scenarioId = null;
  let analysis = analyzeMappings([], null);

  let selectedId = null;
  let typeFilter = "all";
  let searchTerm = "";
  let formDirty = false;

  let ui = null;
  let tableSignature = "";
  let alertSignature = "";
  let detailDrawer = null;
  let detailId = null;
  let detailSignature = "";

  let breakpoint =
    typeof ctx.getBreakpoint === "function" ? ctx.getBreakpoint() || "xl" : "xl";

  const notify = (message, options) => {
    if (typeof ctx.toast !== "function") return;
    try {
      ctx.toast(message, options);
    } catch (error) {
      console.warn("[slave] toast 展示失败：" + (error && error.message ? error.message : error));
    }
  };

  const notifyShell = () => {
    if (typeof ctx.refreshShell !== "function") return;
    try {
      const result = ctx.refreshShell();
      if (result && typeof result.catch === "function") {
        result.catch((error) => console.warn("[slave] 刷新壳层失败：" + (error && error.message ? error.message : error)));
      }
    } catch (error) {
      console.warn("[slave] 刷新壳层失败：" + (error && error.message ? error.message : error));
    }
  };

  const go = (hash) => {
    if (!hash) return;
    if (typeof ctx.navigate !== "function") {
      if (typeof window !== "undefined") window.location.hash = hash;
      return;
    }
    try {
      const result = ctx.navigate(hash);
      if (result && typeof result.catch === "function") {
        result.catch((error) => console.warn("[slave] 导航失败：" + (error && error.message ? error.message : error)));
      }
    } catch (error) {
      console.warn("[slave] 导航失败：" + (error && error.message ? error.message : error));
    }
  };

  const openDraft = () => {
    if (typeof ctx.openDraftDrawer !== "function") return;
    try {
      ctx.openDraftDrawer("issues");
    } catch (error) {
      console.warn("[slave] 打开草稿抽屉失败：" + (error && error.message ? error.message : error));
    }
  };

  /* ----------------------------- 全局状态判断 ----------------------------- */

  function isCoreOffline() {
    return Boolean(health && health.status === "offline") || scenarioId === "core_offline";
  }

  function isStorageDegraded() {
    return Boolean(health && health.storage_degraded) || scenarioId === "storage_degraded";
  }

  function canWrite() {
    return !isCoreOffline() && !writeBusy;
  }

  /* ------------------------------- 工具栏 ------------------------------- */

  const statusHost = el("span", { class: "el-hstack el-gap-4", testId: "slave-status" });
  const metaHost = el(
    "span",
    { class: "el-mono el-muted el-slave-toolbar-meta", testId: "slave-listen-summary" },
    "加载中…",
  );
  const draftHost = el("span", { class: "el-hstack el-gap-4", testId: "slave-draft-status" });

  const refreshBtn = iconButton(
    "refresh",
    "刷新从站映射配置",
    () => {
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = 0;
      }
      void load({ manual: true, force: true });
    },
    { size: "sm", testId: "slave-refresh", className: "el-slave-refresh" },
  );

  const toolbar = el(
    "div",
    { class: "el-view-toolbar el-slave-toolbar" },
    el(
      "div",
      { class: "el-view-heading" },
      el("h1", { class: "el-view-title", testId: "view-title" }, "从站映射"),
      el("span", { class: "el-view-subtitle" }, "Modbus TCP Server · 寄存器地址映射与冲突校验"),
    ),
    el("span", { class: "el-spacer" }),
    el(
      "div",
      { class: "el-hstack el-wrap el-gap-8 el-slave-toolbar-meta" },
      statusHost,
      metaHost,
      draftHost,
    ),
    refreshBtn,
  );

  const content = el("div", { class: "el-content el-slave-content" });
  content.append(loadingState("正在加载从站映射配置…"));

  const view = el(
    "div",
    { class: "el-view el-slave", data: { view: "slave" } },
    toolbar,
    content,
  );
  view.dataset.bp = breakpoint;
  root.append(view);

  /* ------------------------------ 草稿与文案 ------------------------------ */

  function makeServerBadge() {
    if (!config) return badge("加载中…", "neutral", { icon: "clock" });
    const offline = isCoreOffline();
    const enabled = config.enabled === true;
    const text = offline
      ? enabled
        ? "监听中 · 已冻结"
        : "已停用 · 已冻结"
      : enabled
        ? "监听中"
        : "已停用";
    const tone = offline ? "warning" : enabled ? "success" : "disabled";
    return badge(text, tone, {
      icon: enabled ? "radio" : "power",
      dot: !offline && enabled,
      testId: offline ? "slave-core-offline" : undefined,
      title: offline
        ? "核心服务离线：已冻结最后已知从站状态，写操作已禁用；恢复连接后可重新校验并发布草稿。"
        : enabled
          ? "监听 " + config.listen_addr + " · Unit " + config.unit_id
          : "从站已关闭",
    });
  }

  function draftBadge(short) {
    if (formDirty) {
      return badge(short ? "有未保存修改" : "有未保存的监听参数修改", "warning", { icon: "edit" });
    }
    if (draftStatus && draftStatus.dirty) {
      const changed = numOf(draftStatus.changed_count, 0);
      return badge(
        short
          ? "草稿未发布 · " + fmtInt(changed) + " 项"
          : "草稿未发布 · " + fmtInt(changed) + " 项变更 · 发布后生效",
        "warning",
        { icon: "edit" },
      );
    }
    if (draftStatus) {
      return badge(
        short
          ? "已同步 · Rev #" + fmtInt(draftStatus.active_revision)
          : "配置已同步 · Rev #" + fmtInt(draftStatus.active_revision) + " · 无未发布变更",
        "success",
        { icon: "check" },
      );
    }
    return badge("草稿状态加载中", "neutral", { icon: "clock" });
  }

  function renderDraftHint() {
    if (ui && ui.draftHintHost) ui.draftHintHost.replaceChildren(draftBadge(false));
    draftHost.replaceChildren(draftBadge(true));
  }

  function renderToolbar() {
    statusHost.replaceChildren(makeServerBadge());
    if (config) {
      metaHost.textContent =
        config.listen_addr +
        " · Unit " +
        fmtInt(config.unit_id) +
        " · " +
        fmtInt(config.mappings.length) +
        " 条映射";
      metaHost.title =
        "监听 " + config.listen_addr + " · Unit ID " + config.unit_id + " · " + config.mappings.length + " 条映射";
    } else {
      metaHost.textContent = "加载中…";
      metaHost.title = "";
    }
    renderDraftHint();
  }

  function renderConfigStatus() {
    if (!ui) return;
    ui.configStatusHost.replaceChildren(makeServerBadge());
  }

  function renderUnavailableState() {
    statusHost.replaceChildren(badge("数据不可用", "danger", { icon: "x-circle" }));
    metaHost.textContent = "—";
    metaHost.title = "";
    draftHost.replaceChildren();
  }

  /* ------------------------------ 行内提示 ------------------------------ */

  function inlineNote(options) {
    const tone = options.tone || "info";
    const color = "var(--godesk-" + (NOTE_TONE_VAR[tone] || "muted") + ")";
    const root = el("div", {
      class: "el-slave-note el-slave-note--" + tone,
      role: "status",
      testId: options.testId,
      style: {
        display: "flex",
        alignItems: "flex-start",
        gap: "8px",
        padding: "6px 10px",
        border: "1px solid color-mix(in srgb, " + color + " 28%, var(--godesk-divider))",
        borderRadius: "var(--el-radius-overlay)",
        background: "color-mix(in srgb, " + color + " 7%, var(--godesk-surface))",
        color: "var(--godesk-fg)",
        fontSize: "var(--el-text-caption)",
        lineHeight: "var(--el-text-caption-lh)",
      },
    });
    root.append(
      el(
        "span",
        {
          class: "el-slave-note-icon",
          style: { display: "inline-flex", flex: "none", color, paddingBlockStart: "1px" },
          "aria-hidden": "true",
        },
        icon(options.icon || "info", 15),
      ),
    );
    const body = el("div", {
      class: "el-slave-note-body",
      style: { minWidth: "0", flex: "1 1 auto" },
    });
    body.append(
      el("div", { class: "el-slave-note-title", style: { fontWeight: "600" } }, options.message || ""),
    );
    if (options.detail) {
      body.append(el("div", { class: "el-slave-note-detail el-muted" }, options.detail));
    }
    root.append(body);
    return root;
  }

  function renderContextNotes() {
    if (!ui) return;
    const notes = [];
    if (isStorageDegraded()) {
      notes.push(
        inlineNote({
          tone: "warning",
          icon: "hard-drive",
          message: "存储降级：审计写入可能不可用",
          detail: "写映射触发的控制下发可能被拒绝（503 STORAGE_UNAVAILABLE）；只读映射与草稿编辑仍可用。",
          testId: "slave-storage-note",
        }),
      );
    }
    if (!isCoreOffline() && scenarioId === "comm_faults") {
      notes.push(
        inlineNote({
          tone: "info",
          icon: "activity",
          message: "通信异常场景",
          detail: "从站映射保持可用；源测点 bad_comm/stale 时使用最后有效值，并由质量寄存器反映。",
          testId: "slave-comm-note",
        }),
      );
    }
    if (config && !config.enabled && config.mappings.length > 0) {
      notes.push(
        inlineNote({
          tone: "warning",
          icon: "power",
          message: "从站已在草稿中关闭",
          detail: "现有映射不会对外提供；发布后生效。",
          testId: "slave-disabled-note",
        }),
      );
    }
    if (refreshError) {
      notes.push(
        inlineNote({
          tone: "danger",
          icon: "alert-triangle",
          message: "最近一次刷新失败",
          detail:
            (refreshError.message ? String(refreshError.message) : String(refreshError)) +
            "（当前显示最后已知配置）",
          testId: "slave-refresh-error",
        }),
      );
    }
    ui.contextSlot.replaceChildren(...notes);
    ui.contextSlot.hidden = notes.length === 0;
  }

  function renderSecurityNote() {
    if (!ui) return;
    const address = config ? config.listen_addr : "0.0.0.0:5020";
    const enabled = Boolean(config && config.enabled);
    const separator = address.lastIndexOf(":");
    const host = separator > 0 ? address.slice(0, separator) : address;
    const exposed = host === "0.0.0.0" || host === "::" || host === "*" || host === "";
    const exposureText = exposed
      ? enabled
        ? "暴露所有网卡"
        : "启用后将暴露所有网卡"
      : "仅监听指定地址";
    ui.securityHost.replaceChildren(
      inlineNote({
        tone: "warning",
        icon: "shield-alert",
        message:
          "安全提示：Modbus TCP 无认证、无加密，" +
          (enabled ? "当前监听 " : "配置监听地址 ") +
          address +
          " " +
          exposureText,
        detail: "应限制在可信工控内网，并配置防火墙源地址白名单；避免直接暴露到办公网或公网。",
        testId: "slave-security-hint",
      }),
    );
  }

  /* ------------------------------- 数据加载 ------------------------------ */

  function scheduleRefresh() {
    if (destroyed || refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = 0;
      if (!destroyed) void load({ quiet: true });
    }, REFRESH_DEBOUNCE_MS);
  }

  async function load(options = {}) {
    if (destroyed) return;
    if (loading) {
      queued = true;
      return;
    }
    const client = ctx && ctx.dataClient;
    if (!client || !client.slave || !client.config || !client.system) {
      if (!ui) {
        renderUnavailableState();
        content.replaceChildren(
          errorState(new Error("数据服务不可用，请刷新页面重试。"), () => {
            if (!destroyed) void load({ manual: true, force: true });
          }),
        );
      }
      return;
    }

    const manual = options.manual === true;
    loading = true;
    if (manual) setBusy(refreshBtn, true);
    if (!ui) content.replaceChildren(loadingState("正在加载从站映射配置…"));

    try {
      const [nextConfigRaw, nextDraftStatus, nextHealth, nextScenario] = await Promise.all([
        client.slave.getConfig(),
        client.config.getStatus(),
        client.system.getHealth(),
        client.system.getScenario(),
      ]);
      if (destroyed) return;

      const previousScenario = scenarioId;
      const nextScenarioId =
        nextScenario === undefined || nextScenario === null ? null : String(nextScenario);
      const scenarioChanged =
        previousScenario !== null && String(previousScenario) !== String(nextScenarioId);

      config = normalizeConfig(nextConfigRaw);
      rawMappings = Array.isArray(nextConfigRaw && nextConfigRaw.mappings) ? nextConfigRaw.mappings : [];
      draftStatus = nextDraftStatus || null;
      health = nextHealth || null;
      scenarioId = nextScenarioId;

      if (scenarioChanged) {
        validation = null;
        formDirty = false;
        selectedId = null;
        closeDetailDrawer(false);
      }

      refreshError = null;

      // 读取即校验，保证演示注入与外部草稿变更后的错误列表始终与当前映射一致。
      try {
        const result = await client.slave.validateMappings(mappingsForValidation(rawMappings));
        if (destroyed) return;
        validation = result && typeof result === "object" ? result : null;
        validationWarned = false;
      } catch (error) {
        if (!validationWarned) {
          console.warn("[slave] 从站映射校验不可用：" + (error && error.message ? error.message : error));
          validationWarned = true;
        }
        validation = null;
      }
      if (destroyed) return;

      if (!ui) buildUi();
      applyData({ forceFormSync: scenarioChanged });
    } catch (error) {
      if (destroyed) return;
      refreshError = error;
      const message = error && error.message ? error.message : String(error);
      console.warn("[slave] 从站配置加载失败：" + message);
      if (!ui) {
        renderUnavailableState();
        content.replaceChildren(
          errorState(error, () => {
            if (!destroyed) void load({ manual: true, force: true });
          }),
        );
      } else {
        renderContextNotes();
        updateControls();
      }
      if (manual) notify("刷新失败：" + message, { tone: "danger" });
    } finally {
      loading = false;
      if (!destroyed) {
        if (manual) setBusy(refreshBtn, false);
        if (queued) {
          queued = false;
          scheduleRefresh();
        }
      } else {
        queued = false;
      }
    }
  }

  /* ------------------------------ 表单与校验 ----------------------------- */

  function readConfigForm() {
    return {
      listen_addr: ui ? ui.listen.control.value.trim() : "",
      unit_id: ui ? ui.unit.control.value.trim() : "",
      status_base_address: ui ? ui.statusBase.control.value.trim() : "",
      quality_base_address: ui ? ui.qualityBase.control.value.trim() : "",
    };
  }

  function configFieldEntries() {
    return ui ? [ui.listen, ui.unit, ui.statusBase, ui.qualityBase] : [];
  }

  function clearFieldError(entry) {
    if (!entry) return;
    entry.field.classList.remove("is-invalid");
    entry.control.removeAttribute("aria-invalid");
    entry.errorNode.hidden = true;
    entry.errorNode.textContent = "";
  }

  function clearAllFieldErrors() {
    for (const entry of configFieldEntries()) clearFieldError(entry);
  }

  function showFieldError(key, message) {
    const entry = ui ? ui[key] : null;
    if (!entry) return;
    entry.field.classList.add("is-invalid");
    entry.control.setAttribute("aria-invalid", "true");
    entry.errorNode.hidden = false;
    entry.errorNode.textContent = message;
  }

  function showConfigError(message) {
    if (!ui) return;
    ui.configError.hidden = false;
    ui.configError.textContent = message;
  }

  function hideConfigError() {
    if (!ui) return;
    ui.configError.hidden = true;
    ui.configError.textContent = "";
  }

  function findBaseConflict(base, mappings) {
    for (const mapping of mappings) {
      const interval = intervalOf(mapping);
      if (interval && interval.start <= base && base < interval.end) return mapping;
    }
    return null;
  }

  function validateConfigForm(form) {
    const errors = [];
    const listen = String(form.listen_addr || "").trim();
    const match = /^([^\s:]+):(\d{1,5})$/.exec(listen);
    if (!match) {
      errors.push({ key: "listen", message: "监听地址格式应为 host:port，例如 0.0.0.0:5020。" });
    } else {
      const port = Number(match[2]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        errors.push({ key: "listen", message: "监听端口必须在 1–65535 之间。" });
      }
    }

    const unit = Number(form.unit_id);
    if (!Number.isInteger(unit) || unit < 1 || unit > 247) {
      errors.push({ key: "unit", message: "Unit ID 必须为 1–247 的整数（0 广播首版禁用）。" });
    }

    const statusBase = Number(form.status_base_address);
    if (!Number.isInteger(statusBase) || statusBase < 0 || statusBase > 65535) {
      errors.push({ key: "statusBase", message: "状态寄存器基址必须在 0–65535 之间。" });
    } else {
      const conflict = findBaseConflict(statusBase, config ? config.mappings : []);
      if (conflict) {
        errors.push({
          key: "statusBase",
          message: "状态寄存器基址 " + statusBase + " 与映射 " + conflict.id + " 区间重叠。",
        });
      }
    }

    const qualityBase = Number(form.quality_base_address);
    if (!Number.isInteger(qualityBase) || qualityBase < 0 || qualityBase > 65535) {
      errors.push({ key: "qualityBase", message: "质量寄存器基址必须在 0–65535 之间。" });
    } else {
      if (qualityBase === statusBase) {
        errors.push({ key: "qualityBase", message: "状态寄存器基址与质量寄存器基址不能相同。" });
      }
      const conflict = findBaseConflict(qualityBase, config ? config.mappings : []);
      if (conflict) {
        errors.push({
          key: "qualityBase",
          message: "质量寄存器基址 " + qualityBase + " 与映射 " + conflict.id + " 区间重叠。",
        });
      }
    }

    return errors;
  }

  function updateControls() {
    if (!ui) return;
    const editable = canWrite();
    for (const entry of configFieldEntries()) entry.control.disabled = !editable;
    ui.enableToggle.disabled = !editable;
    ui.saveBtn.disabled = !editable || !formDirty;
    ui.resetBtn.disabled = !editable || !formDirty;
    ui.demoBtn.disabled = !editable;

    ui.saveBtn.title = isCoreOffline()
      ? "核心服务离线，写操作已禁用"
      : writeBusy
        ? "正在写入草稿…"
        : "保存监听参数到草稿，发布后生效";
    ui.enableToggle.title = isCoreOffline()
      ? "核心服务离线，写操作已禁用"
      : "启用或关闭 Modbus TCP Server（写入草稿，发布后生效）";
    ui.demoBtn.title = isCoreOffline()
      ? "核心服务离线，无法写入草稿"
      : "向草稿注入一组重叠区间与未绑定控制的写映射";
  }

  function updateFormState() {
    renderDraftHint();
    updateControls();
    renderSecurityNote();
  }

  function syncConfigForm(force) {
    if (!ui || !config) return;
    const shouldSync = force === true || !formDirty;
    if (shouldSync) {
      ui.listen.control.value = config.listen_addr;
      ui.unit.control.value = String(config.unit_id);
      ui.statusBase.control.value = String(config.status_base_address);
      ui.qualityBase.control.value = String(config.quality_base_address);
      formDirty = false;
      clearAllFieldErrors();
      hideConfigError();
    }
    if (ui.configSummary) {
      ui.configSummary.textContent =
        "当前草稿：监听 " +
        config.listen_addr +
        " · Unit " +
        config.unit_id +
        " · 状态基址 " +
        config.status_base_address +
        " · 质量基址 " +
        config.quality_base_address;
    }
    ui.enableToggle.setChecked(config.enabled === true, true);
    renderConfigStatus();
    updateFormState();
  }

  function handleFormInput() {
    if (!ui) return;
    formDirty = true;
    clearAllFieldErrors();
    hideConfigError();
    updateFormState();
    renderToolbar();
  }

  function handleFieldKeydown(event) {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    if (ui && !ui.saveBtn.disabled) void handleSaveConfig();
  }

  function handleResetForm() {
    if (!config) return;
    formDirty = false;
    clearAllFieldErrors();
    hideConfigError();
    syncConfigForm(true);
  }

  /* ------------------------------ 写操作处理 ----------------------------- */

  function handleWriteError(error, action) {
    const message = error && error.message ? error.message : String(error);
    console.warn("[slave] " + action + "：" + message);
    notify(action + "：" + message, {
      tone: error && (error.code === "CORE_OFFLINE" || error.status === 503) ? "warning" : "danger",
    });
    if (error && (error.code === "CORE_OFFLINE" || error.status === 503)) scheduleRefresh();
  }

  async function handleToggle(next) {
    if (destroyed || writeBusy) return;
    const client = ctx && ctx.dataClient;
    if (!client || !client.slave) return;
    if (isCoreOffline()) {
      if (ui && config) ui.enableToggle.setChecked(config.enabled === true, true);
      notify("核心服务离线，写操作已禁用。", { tone: "warning" });
      return;
    }

    writeBusy = true;
    updateControls();
    try {
      const status = await client.slave.updateConfig({ enabled: Boolean(next) });
      if (destroyed) return;
      if (config) {
        config = { ...config, enabled: Boolean(next), listening: Boolean(next) };
      }
      draftStatus = status || draftStatus;
      notify(next ? "从站已写入草稿：启用；发布后生效。" : "从站已写入草稿：关闭；发布后生效。", {
        tone: "success",
      });
      notifyShell();
      if (ui) applyData({ forceFormSync: false });
      await load({ quiet: true, force: true });
    } catch (error) {
      if (destroyed) return;
      if (ui && config) ui.enableToggle.setChecked(config.enabled === true, true);
      handleWriteError(error, "切换从站开关失败");
    } finally {
      if (!destroyed) {
        writeBusy = false;
        updateControls();
      }
    }
  }

  async function handleSaveConfig() {
    if (destroyed || writeBusy || !config) return;
    const client = ctx && ctx.dataClient;
    if (!client || !client.slave) return;

    const form = readConfigForm();
    const errors = validateConfigForm(form);
    clearAllFieldErrors();
    hideConfigError();
    if (errors.length > 0) {
      for (const item of errors) showFieldError(item.key, item.message);
      showConfigError("请修正监听参数后再保存。");
      const first = errors[0];
      const entry = ui ? ui[first.key] : null;
      if (entry && typeof entry.control.focus === "function") {
        try {
          entry.control.focus();
        } catch {
          /* 焦点失败不阻塞表单校验提示 */
        }
      }
      return;
    }

    const patch = {
      listen_addr: String(form.listen_addr).trim(),
      unit_id: Number(form.unit_id),
      status_base_address: Number(form.status_base_address),
      quality_base_address: Number(form.quality_base_address),
    };

    writeBusy = true;
    updateControls();
    try {
      const status = await client.slave.updateConfig(patch);
      if (destroyed) return;
      config = { ...config, ...patch, listening: config.enabled === true };
      draftStatus = status || draftStatus;
      formDirty = false;
      clearAllFieldErrors();
      hideConfigError();
      notify("监听参数已写入草稿；发布后生效。", { tone: "success" });
      notifyShell();
      if (ui) applyData({ forceFormSync: true });
      await load({ quiet: true, force: true });
    } catch (error) {
      if (destroyed) return;
      handleWriteError(error, "保存从站配置失败");
      showConfigError("保存失败：" + (error && error.message ? error.message : String(error)));
    } finally {
      if (!destroyed) {
        writeBusy = false;
        updateControls();
      }
    }
  }

  async function handleDemo() {
    if (destroyed || writeBusy) return;
    const client = ctx && ctx.dataClient;
    if (!client || !client.slave) return;
    if (isCoreOffline()) {
      notify("核心服务离线，无法写入校验演示。", { tone: "warning" });
      return;
    }

    writeBusy = true;
    updateControls();
    if (ui) setBusy(ui.demoBtn, true);
    try {
      const status = await client.slave.loadValidationDemo();
      if (destroyed) return;
      const raw = await client.slave.getConfig();
      if (destroyed) return;
      config = normalizeConfig(raw);
      rawMappings = Array.isArray(raw && raw.mappings) ? raw.mappings : [];
      draftStatus = status || draftStatus;
      const result = await client.slave.validateMappings(mappingsForValidation(rawMappings));
      if (destroyed) return;
      validation = result && typeof result === "object" ? result : null;
      notify("已向草稿注入演示映射：重叠区间与未绑定控制的写映射。", {
        tone: "warning",
        action: { label: "打开草稿抽屉", icon: "external-link", onClick: openDraft },
      });
      notifyShell();
      if (ui) applyData({ forceFormSync: false });
      await load({ quiet: true, force: true });
    } catch (error) {
      if (destroyed) return;
      handleWriteError(error, "注入校验演示失败");
    } finally {
      if (!destroyed) {
        writeBusy = false;
        if (ui) setBusy(ui.demoBtn, false);
        updateControls();
      }
    }
  }

  async function handleRevalidate(event) {
    const btn = event && event.currentTarget;
    if (btn) setBusy(btn, true);
    try {
      const client = ctx && ctx.dataClient;
      if (!client || !client.slave || typeof client.slave.validateMappings !== "function") {
        throw new Error("校验服务不可用");
      }
      const result = await client.slave.validateMappings(
        mappingsForValidation(rawMappings),
      );
      if (destroyed) return;
      validation = result && typeof result === "object" ? result : null;
      const errorCount = validation && Array.isArray(validation.errors) ? validation.errors.length : 0;
      notify(errorCount > 0 ? "校验完成：" + errorCount + " 项错误" : "校验完成：未发现映射错误", {
        tone: errorCount > 0 ? "warning" : "success",
      });
      if (ui) applyData({ forceFormSync: false });
    } catch (error) {
      if (destroyed) return;
      handleWriteError(error, "从站映射校验失败");
    } finally {
      if (!destroyed && btn) setBusy(btn, false);
    }
  }

  /* ------------------------------- 映射表 ------------------------------- */

  function filteredMappings() {
    if (!config) return [];
    const term = searchTerm.trim().toLowerCase();
    return config.mappings
      .filter((mapping) => {
        if (typeFilter !== "all" && mapping.register_type !== typeFilter) return false;
        if (!term) return true;
        const binding = mapping.control_binding || {};
        const haystack = [
          mapping.id,
          mapping.register_type,
          mapping.data_type,
          mapping.byte_order,
          mapping.access,
          mapping.source_point,
          binding.device_id,
          binding.control_template_id,
          binding.param_name,
          mapping.quality_register === null ? "" : mapping.quality_register,
        ]
          .filter((item) => item !== undefined && item !== null)
          .join(" ")
          .toLowerCase();
        return haystack.includes(term);
      })
      .slice()
      .sort(mappingCompare);
  }

  function mappingFlags(mapping) {
    return {
      overlap: analysis.overlapIds.has(mapping.id),
      unbound: analysis.unboundIds.has(mapping.id),
      missingSource: analysis.missingSourceIds.has(mapping.id),
      validationError: analysis.errorIds.has(mapping.id),
    };
  }

  function mappingRowClass(mapping) {
    const flags = mappingFlags(mapping);
    const classes = [];
    if (flags.overlap) classes.push("is-overlap", "el-slave-row--overlap");
    if (flags.unbound) classes.push("is-error", "el-slave-row--unbound");
    if (flags.missingSource) classes.push("is-error", "el-slave-row--missing-source");
    if (flags.validationError) classes.push("is-invalid", "el-slave-row--validation-error");
    return classes.join(" ");
  }

  function paintMappingRows(wrap) {
    if (!wrap || !wrap.tbody || !config) return;
    const rows = wrap.tbody.querySelectorAll("tr[data-row-key]");
    for (const row of rows) {
      const mapping = config.mappings.find((item) => String(item.id) === String(row.dataset.rowKey));
      if (!mapping) continue;
      const flags = mappingFlags(mapping);
      const selected = selectedId !== null && String(selectedId) === String(mapping.id);
      row.classList.toggle("el-table-row--selected", selected);
      row.setAttribute("aria-selected", selected ? "true" : "false");
      if (selected) row.dataset.selected = "true";
      else delete row.dataset.selected;

      const danger = flags.overlap || flags.unbound || flags.missingSource || flags.validationError;
      if (selected) {
        row.style.background = "var(--godesk-selected)";
      } else if (danger) {
        row.style.background = "color-mix(in srgb, var(--godesk-danger) 7%, transparent)";
      } else {
        row.style.removeProperty("background");
      }

      const reasons = [];
      if (flags.overlap) reasons.push("与同类型映射区间重叠");
      if (flags.unbound) reasons.push("写映射缺少 control_binding");
      if (flags.missingSource) reasons.push("只读映射缺少 source_point");
      if (flags.validationError && reasons.length === 0) reasons.push("validateMappings 报告该映射存在错误");
      row.title = reasons.length ? reasons.join("；") : "";
    }
  }

  function applyRowSelection() {
    if (destroyed || !ui) return;
    paintMappingRows(ui.tableHost.firstElementChild);
  }

  function clearFilters() {
    typeFilter = "all";
    searchTerm = "";
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = 0;
    }
    if (ui) {
      ui.typeFilter.value = "all";
      ui.searchWrap.input.value = "";
    }
    renderMappingTable();
  }

  function buildEmptyMappingNode() {
    const actions = [];
    const writable = canWrite();
    if (config && !config.enabled && writable) {
      actions.push({
        label: "启用从站",
        variant: "primary",
        icon: "power",
        testId: "slave-empty-enable",
        onClick: () => void handleToggle(true),
      });
    }
    actions.push({
      label: "注入校验演示",
      variant: "secondary",
      icon: "shield-alert",
      testId: "slave-empty-demo",
      disabled: !writable,
      onClick: () => void handleDemo(),
    });
    return emptyState({
      icon: "server",
      title: config && config.enabled ? "暂无寄存器映射" : "从站已关闭，暂无映射",
      description:
        config && config.enabled
          ? "为测点或控制绑定添加映射后，主站即可读取或写入寄存器。"
          : "启用 Modbus TCP Server 后可添加只读测点映射与控制写映射。",
      actions,
      testId: "slave-empty",
      className: "el-slave-empty",
    });
  }

  function buildFilterEmptyNode() {
    return el(
      "div",
      {
        class: "el-vstack el-gap-8 el-slave-filter-empty",
        testId: "slave-filter-empty",
        style: { alignItems: "center" },
      },
      el("span", { class: "el-muted" }, "当前筛选条件下没有匹配的映射。"),
      button("清除筛选", {
        variant: "secondary",
        size: "sm",
        icon: "x",
        testId: "slave-filter-clear",
        onClick: clearFilters,
      }),
    );
  }

  function mappingTableColumns() {
    return [
      {
        key: "id",
        label: "映射 ID",
        width: 176,
        render: (mapping) => {
          const flags = mappingFlags(mapping);
          const problems = [];
          if (flags.overlap) {
            problems.push({ label: "重叠", icon: "alert-triangle", title: "与同类型映射区间重叠" });
          }
          if (flags.unbound) {
            problems.push({ label: "未绑定", icon: "shield-alert", title: "写映射缺少 control_binding 控制模板绑定" });
          }
          if (!flags.overlap && !flags.unbound && flags.missingSource) {
            problems.push({ label: "缺源测点", icon: "alert-triangle", title: "只读映射缺少 source_point" });
          }
          if (!flags.overlap && !flags.unbound && !flags.missingSource && flags.validationError) {
            problems.push({ label: "校验错误", icon: "x-circle", title: "validateMappings 报告该映射存在错误" });
          }
          const chips = problems.length > 0
            ? [
                badge(problems.map((item) => item.label).join(" / "), "danger", {
                  icon: problems[0].icon,
                  title: problems.map((item) => item.title).join("；"),
                }),
              ]
            : [];
          return el(
            "div",
            { class: "el-vstack el-gap-2 el-slave-id-cell" },
            el("span", { class: "el-mono el-truncate", title: mapping.id, style: { minWidth: "0" } }, mapping.id),
            chips.length > 0 ? el("div", { class: "el-hstack el-wrap el-gap-2" }, ...chips) : null,
          );
        },
      },
      {
        key: "register_type",
        label: "寄存器类型",
        width: 136,
        render: (mapping) => {
          const fc = FC_BY_TYPE[mapping.register_type] || "";
          const label = registerTypeLabel(mapping.register_type);
          // 「保持寄存器 (03)」为主表达；机器可读的 holding / FC 号进 title，避免同格重复三遍。
          return badge(fc ? `${label} (${fc})` : label, "neutral", {
            title: [mapping.register_type || "", fc ? `FC ${fc}` : ""].filter(Boolean).join(" · "),
          });
        },
      },
      {
        key: "address",
        label: "起始地址 / 占用区间",
        width: 158,
        render: (mapping) => {
          const offset = formatAddress(mapping.address, "offset", mapping.register_type) || "—";
          const plc = formatAddress(mapping.address, "plc", mapping.register_type);
          const interval = intervalOf(mapping);
          const endLabel = interval ? interval.end : numOf(mapping.address, 0);
          return el(
            "div",
            { class: "el-vstack el-gap-2" },
            el(
              "span",
              { class: "el-mono", title: "0-based 偏移" + (plc ? " · PLC 编号 " + plc : "") },
              offset + (plc && plc !== offset ? " · PLC " + plc : ""),
            ),
            el(
              "span",
              { class: "el-mono el-muted" },
              "[" + numOf(mapping.address, 0) + ", " + endLabel + ") · " + fmtInt(numOf(mapping.reg_count, 1)) + " reg",
            ),
          );
        },
      },
      {
        key: "data_type",
        label: "数据类型 / 字序",
        width: 136,
        render: (mapping) => {
          const is64 = ["uint64", "int64", "float64"].includes(mapping.data_type);
          return el(
            "div",
            { class: "el-vstack el-gap-2" },
            el(
              "div",
              { class: "el-hstack el-gap-4" },
              badge(mapping.data_type || "—", "neutral", { mono: true }),
              is64
                ? el("span", { class: "el-caption el-muted", title: "64 位整型/浮点，界面显示不经过 float 转换" }, "64 位")
                : null,
            ),
            el("span", { class: "el-mono el-muted" }, mapping.byte_order || "—"),
          );
        },
      },
      {
        key: "access",
        label: "访问权限",
        width: 100,
        render: (mapping) => {
          const access = accessOf(mapping);
          // 主表达保留中文权限徽章；机器值 ro/wo/rw 与说明进 title。
          return badge(accessLabel(access), ACCESS_TONES[access] || "neutral", {
            title: `访问权限 ${access} · ${access === "ro" ? "只读" : access === "wo" ? "只写（写入触发控制）" : "读写"}`,
          });
        },
      },
      {
        key: "binding",
        label: "源测点 / 控制绑定",
        width: 286,
        render: (mapping) => {
          const nodes = [];
          if (mapping.source_point) {
            nodes.push(
              el(
                "div",
                { class: "el-hstack el-gap-4 el-slave-binding-line", style: { minWidth: "0" } },
                el("span", { class: "el-caption el-muted", title: "只读数据来源测点" }, "测点"),
                el(
                  "span",
                  {
                    class: "el-mono el-truncate",
                    title: mapping.source_point,
                    style: { flex: "1 1 auto", minWidth: "0" },
                  },
                  mapping.source_point,
                ),
              ),
            );
          }
          const binding = mapping.control_binding;
          if (binding) {
            const parts = [binding.device_id, binding.control_template_id, binding.param_name].filter(Boolean);
            const complete = Boolean(binding.device_id && binding.control_template_id && binding.param_name);
            nodes.push(
              el(
                "div",
                { class: "el-hstack el-gap-4 el-slave-binding-line", style: { minWidth: "0" } },
                complete
                  ? el(
                      "span",
                      { class: "el-caption el-muted el-hstack el-gap-4", title: "写入触发控制模板执行" },
                      icon("zap", 12),
                      el("span", null, "控制"),
                    )
                  : badge("绑定不完整", "danger", {
                      icon: "shield-alert",
                      title: "control_binding 缺少设备/模板/参数",
                    }),
                el(
                  "span",
                  {
                    class: "el-mono el-truncate",
                    title: parts.length ? parts.join(" · ") : "控制绑定不完整",
                    style: { flex: "1 1 auto", minWidth: "0" },
                  },
                  parts.length ? parts.join(" · ") : "控制绑定不完整",
                ),
              ),
            );
          }
          if (nodes.length === 0) {
            const write = isWriteAccess(accessOf(mapping));
            nodes.push(
              badge(write ? "未绑定控制" : "无源测点", "danger", {
                icon: write ? "shield-alert" : "alert-triangle",
                title: write ? "写映射必须绑定 control_binding" : "只读映射必须提供 source_point",
              }),
            );
          }
          return el("div", { class: "el-vstack el-gap-2 el-slave-binding" }, ...nodes);
        },
      },
      {
        key: "status_register",
        label: "状态寄存器",
        width: 104,
        align: "right",
        render: (mapping) => {
          const binding = mapping.control_binding;
          const register = binding ? binding.status_register : undefined;
          if (register === undefined || register === null || register === "") return null;
          return el(
            "span",
            {
              class: "el-mono",
              title: "控制状态寄存器：0 Idle / 1 Running / 2 Succeeded / 3 Failed / 4 UnknownTimeout",
            },
            String(register),
          );
        },
      },
      {
        key: "quality_register",
        label: "质量寄存器",
        width: 104,
        align: "right",
        render: (mapping) => {
          if (mapping.quality_register === null || mapping.quality_register === undefined) return null;
          return el(
            "span",
            { class: "el-mono", title: "质量映射：0 good / 1 init / 2 bad_comm / 3 invalid / 4 stale / 5 paused" },
            String(mapping.quality_register),
          );
        },
      },
    ];
  }

  function renderMappingTable() {
    if (!ui || !config) return;
    const rows = filteredMappings();
    const total = config.mappings.length;

    let countText =
      total === 0
        ? "共 0 条映射"
        : rows.length === total
          ? "共 " + fmtInt(total) + " 条映射"
          : "显示 " + fmtInt(rows.length) + " / " + fmtInt(total) + " 条映射";
    if (typeFilter !== "all") countText += " · " + registerTypeLabel(typeFilter);
    if (searchTerm.trim()) countText += " · 搜索 “" + searchTerm.trim() + "”";
    ui.mappingCount.textContent = countText;

    const signature = JSON.stringify({
      rows: rows.map((mapping) => {
        const flags = mappingFlags(mapping);
        return [
          mapping.id,
          mapping.register_type,
          mapping.address,
          mapping.reg_count,
          mapping.data_type,
          mapping.byte_order,
          mapping.access,
          mapping.source_point,
          mapping.control_binding,
          mapping.quality_register,
          flags.overlap,
          flags.unbound,
          flags.missingSource,
          flags.validationError,
        ];
      }),
      typeFilter,
      searchTerm,
      writable: canWrite(),
      enabled: config.enabled === true,
    });
    if (signature === tableSignature && ui.tableHost.firstElementChild) return;
    tableSignature = signature;

    const previous = ui.tableHost.firstElementChild;
    const previousScrollLeft = previous ? previous.scrollLeft : 0;
    const previousScrollTop = previous ? previous.scrollTop : 0;

    const wrap = table({
      testId: "slave-mapping-table",
      ariaLabel: "从站寄存器映射表",
      dense: true,
      stickyHeader: true,
      rows,
      rowKey: (mapping) => mapping.id,
      rowTestId: (mapping) => "slave-mapping-row-" + safeTestId(mapping.id),
      rowClass: mappingRowClass,
      selectedKey: selectedId,
      onRowClick: (mapping) => openMappingDetail(mapping),
      empty: total === 0 ? buildEmptyMappingNode() : buildFilterEmptyNode(),
      columns: mappingTableColumns(),
    });

    paintMappingRows(wrap);
    ui.tableHost.replaceChildren(wrap);
    wrap.scrollLeft = previousScrollLeft;
    wrap.scrollTop = previousScrollTop;
  }

  function handleSearchInput(value) {
    searchTerm = typeof value === "string" ? value : "";
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = 0;
      if (!destroyed) renderMappingTable();
    }, SEARCH_DEBOUNCE_MS);
  }

  function handleTypeFilter(value) {
    typeFilter = value || "all";
    renderMappingTable();
  }

  /* ---------------------------- 地址空间与图例 ---------------------------- */

  function rangeTone(mapping) {
    const flags = mappingFlags(mapping);
    if (flags.overlap || flags.unbound || flags.missingSource || flags.validationError) return "danger";
    if (isWriteAccess(accessOf(mapping))) return "warning";
    return "accent";
  }

  function buildRangeGroup(type, mappings) {
    const list = mappings.filter((mapping) => mapping.register_type === type).sort(mappingCompare);
    let maxEnd = 0;
    for (const mapping of list) {
      const interval = intervalOf(mapping);
      if (interval) maxEnd = Math.max(maxEnd, interval.end);
    }
    const max = Math.max(8, maxEnd + 4);
    const group = el("div", {
      class: "el-vstack el-gap-4 el-slave-range-group",
      testId: "slave-range-group-" + safeTestId(type),
    });
    group.append(
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-8" },
        badge(registerTypeLabel(type), "neutral"),
        el("span", { class: "el-mono el-muted" }, "FC" + (FC_BY_TYPE[type] || "—") + " · " + fmtInt(list.length) + " 条"),
        el("span", { class: "el-spacer" }),
        el("span", { class: "el-mono el-muted" }, "0 – " + fmtInt(max)),
      ),
    );

    if (list.length === 0) {
      group.append(
        el(
          "div",
          { class: "el-muted el-slave-range-empty", style: { fontSize: "var(--el-text-caption)" } },
          "无映射",
        ),
      );
      return group;
    }

    for (const mapping of list) {
      const interval = intervalOf(mapping);
      if (!interval) {
        group.append(
          el(
            "div",
            { class: "el-field-error el-slave-range-invalid" },
            mapping.id + "：地址或寄存器数量非法，无法绘制区间。",
          ),
        );
        continue;
      }
      const access = accessOf(mapping);
      const label =
        mapping.id + " · [" + interval.start + ", " + interval.end + ") · " + accessLabel(access);
      const bar = rangeBar({
        start: interval.start,
        quantity: interval.count,
        max,
        tone: rangeTone(mapping),
        label,
        height: 10,
        testId: "slave-range-" + safeTestId(mapping.id),
      });
      group.append(
        el(
          "div",
          {
            class: "el-slave-range-row",
            title:
              mapping.id + " · " + registerTypeLabel(mapping.register_type) + " · 起始 " + interval.start +
              " · 长度 " + interval.count + " · " + accessLabel(access),
          },
          bar,
        ),
      );
    }
    return group;
  }

  function buildReservedWindow(statusBase, qualityBase, mappings) {
    const qualityCount = mappings.filter(
      (mapping) => mapping.quality_register !== null && mapping.quality_register !== undefined,
    ).length;
    const reservedMax = Math.max(1, numOf(statusBase, 0) + 100, numOf(qualityBase, 0) + 100);
    const block = el("div", {
      class: "el-vstack el-gap-4 el-slave-reserved",
      testId: "slave-reserved-window",
    });
    block.append(
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-8" },
        badge("保留窗口", "info", { icon: "map-pin" }),
        el("span", { class: "el-mono el-muted" }, "holding · 放大 " + Math.min(statusBase, qualityBase) + " – " + reservedMax),
      ),
    );
    block.append(
      el(
        "div",
        {
          class: "el-slave-range-row",
          title: "状态寄存器基址 " + statusBase + "；质量寄存器基址 " + qualityBase,
        },
        rangeBar({
          start: statusBase,
          quantity: 1,
          max: reservedMax,
          tone: "info",
          marks: [{ value: qualityBase, tone: "success", title: "质量寄存器基址 " + qualityBase }],
          label: "状态寄存器 " + statusBase + " · [" + statusBase + ", " + (statusBase + 1) + ")",
          height: 10,
          testId: "slave-status-range",
        }),
      ),
    );
    block.append(
      el(
        "div",
        {
          class: "el-slave-range-row",
          title: "质量寄存器从 " + qualityBase + " 起，每个映射一个（0 good … 5 paused）",
        },
        rangeBar({
          start: qualityBase,
          quantity: Math.max(1, qualityCount),
          max: reservedMax,
          tone: "success",
          marks: [{ value: statusBase, tone: "info", title: "状态寄存器基址 " + statusBase }],
          label: "质量寄存器 " + qualityBase + " 起 · " + fmtInt(qualityCount) + " 个映射",
          height: 10,
          testId: "slave-quality-range",
        }),
      ),
    );
    block.append(
      el(
        "div",
        { class: "el-range-axis" },
        el("span", null, String(Math.min(statusBase, qualityBase))),
        el("span", null, String(reservedMax)),
      ),
    );
    block.append(
      el(
        "div",
        { class: "el-muted el-slave-reserved-hint", style: { fontSize: "var(--el-text-caption)" } },
        "保留窗口为放大视图：状态寄存器存放控制命令结果，质量寄存器每映射一个。",
      ),
    );
    return block;
  }

  function buildStatusLegend(statusBase) {
    const root = el("div", {
      class: "el-vstack el-gap-4 el-slave-legend",
      testId: "slave-status-legend",
    });
    root.append(el("h3", { class: "el-panel-title" }, "状态寄存器语义（基址 " + String(statusBase) + "）"));
    root.append(
      el(
        "div",
        { class: "el-muted", style: { fontSize: "var(--el-text-caption)" } },
        "控制写映射执行后，状态寄存器返回 0–4。",
      ),
    );
    for (const item of STATUS_SEMANTICS) {
      root.append(
        el(
          "div",
          {
            class: "el-hstack el-wrap el-gap-4 el-slave-legend-row",
            title: item.detail,
          },
          badge(String(item.code), item.tone, { mono: true }),
          el("span", { class: "el-mono" }, item.name),
          el("span", { class: "el-muted" }, item.zh),
        ),
      );
    }
    return root;
  }

  function buildQualityLegend(qualityBase) {
    const root = el("div", {
      class: "el-vstack el-gap-4 el-slave-legend",
      testId: "slave-quality-legend",
    });
    root.append(el("h3", { class: "el-panel-title" }, "质量寄存器映射（基址 " + String(qualityBase) + "）"));
    root.append(
      el(
        "div",
        { class: "el-muted", style: { fontSize: "var(--el-text-caption)" } },
        "0 good … 5 paused；每个映射对应一个质量寄存器。",
      ),
    );
    QUALITY_CODES.forEach((key, code) => {
      root.append(
        el(
          "div",
          { class: "el-hstack el-wrap el-gap-4 el-slave-legend-row" },
          badge(String(code), "neutral", { mono: true }),
          el("span", { class: "el-mono" }, key),
          qualityBadge(key),
        ),
      );
    });
    return root;
  }

  function renderAddressSpace() {
    if (!ui || !config) return;
    const statusBase = config.status_base_address;
    const qualityBase = config.quality_base_address;
    const mappings = config.mappings;

    const addressChildren = [
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-4", testId: "slave-space-legend" },
        badge("只读映射", "neutral"),
        badge("写映射", "warning", { icon: "zap" }),
        badge("冲突/错误", "danger", { icon: "alert-triangle" }),
        badge("状态寄存器", "info"),
        badge("质量寄存器", "success"),
      ),
    ];
    for (const type of REGISTER_TYPES) {
      addressChildren.push(buildRangeGroup(type, mappings));
    }
    addressChildren.push(buildReservedWindow(statusBase, qualityBase, mappings));
    ui.addressBody.replaceChildren(...addressChildren);

    ui.legendBody.replaceChildren(
      buildStatusLegend(statusBase),
      buildQualityLegend(qualityBase),
    );
  }

  /* ------------------------------- 校验提示 ------------------------------ */

  function issueItem(iconName, text, tone) {
    return el(
      "div",
      {
        class: "el-hstack el-gap-4 el-slave-issue-item",
        style: { alignItems: "flex-start", fontSize: "var(--el-text-caption)", minWidth: "0" },
      },
      el(
        "span",
        {
          style: {
            display: "inline-flex",
            flex: "none",
            color: "var(--godesk-" + (tone || "muted") + ")",
            paddingBlockStart: "1px",
          },
          "aria-hidden": "true",
        },
        icon(iconName, 13),
      ),
      el("span", { style: { minWidth: "0", overflowWrap: "anywhere" } }, text),
    );
  }

  function renderAlert() {
    if (!ui || !config) return;
    const mappings = config.mappings;
    const errors = validation && Array.isArray(validation.errors) ? validation.errors : [];
    const warnings = validation && Array.isArray(validation.warnings) ? validation.warnings : [];
    const localIssues =
      analysis.overlaps.length > 0 ||
      analysis.unbound.length > 0 ||
      analysis.missingSource.length > 0;
    const hasIssues = localIssues || errors.length > 0;

    const signature = JSON.stringify({
      total: mappings.length,
      overlaps: analysis.overlaps.map((item) => [item.type, item.a, item.b, item.range]),
      unbound: analysis.unbound.map((item) => item.id),
      missingSource: analysis.missingSource.map((item) => item.id),
      errors: errors.map((item) => [item.code, item.path, item.entity_id, item.message]),
      warnings: warnings.map((item) => [item.code, item.path, item.entity_id, item.message]),
      enabled: config.enabled === true,
    });
    if (signature === alertSignature && ui.alertHost.firstElementChild) return;
    alertSignature = signature;

    let tone = "success";
    let title = "映射校验通过";
    let summary = "未发现重叠区间；写映射均已绑定控制模板。";

    if (mappings.length === 0) {
      tone = "neutral";
      title = "暂无映射可校验";
      summary = "启用从站并添加映射后，此区域将汇总重叠区间与未绑定写映射。";
    } else if (hasIssues) {
      tone = "danger";
      title = "映射冲突与校验错误";
      const parts = [];
      parts.push(analysis.overlaps.length + " 组区间重叠");
      parts.push(analysis.unbound.length + " 条写映射缺少 control_binding 控制模板绑定");
      if (analysis.missingSource.length > 0) {
        parts.push(analysis.missingSource.length + " 条只读映射缺少 source_point");
      }
      if (errors.length > 0) parts.push("validateMappings 返回 " + errors.length + " 项错误");
      summary = parts.join(" · ");
    } else if (warnings.length > 0) {
      tone = "warning";
      title = "映射校验有警告";
      summary = "validateMappings 返回 " + warnings.length + " 条警告，发布前请确认。";
    }

    const messageNodes = [el("div", { class: "el-slave-alert-summary" }, summary)];

    const issueNodes = [];
    for (const item of analysis.overlaps) {
      issueNodes.push(
        issueItem(
          "alert-triangle",
          "区间重叠：" + item.type + " · " + item.a + " ↔ " + item.b + " · " + item.range,
          "danger",
        ),
      );
    }
    for (const mapping of analysis.unbound) {
      issueNodes.push(
        issueItem(
          "shield-alert",
          "未绑定写映射：" + mapping.id + "（" + accessOf(mapping) + "）缺少 control_binding / control_template_id",
          "danger",
        ),
      );
    }
    for (const mapping of analysis.missingSource) {
      issueNodes.push(
        issueItem(
          "alert-triangle",
          "缺少源测点：" + mapping.id + "（" + accessOf(mapping) + "）需要 source_point",
          "danger",
        ),
      );
    }
    if (issueNodes.length > 0) {
      messageNodes.push(
        el(
          "div",
          {
            class: "el-vstack el-gap-2 el-slave-issue-list",
            style: { maxHeight: "170px", overflowY: "auto" },
          },
          ...issueNodes,
        ),
      );
    }

    if (errors.length > 0) {
      messageNodes.push(
        el(
          "div",
          { class: "el-slave-issue-heading", style: { fontWeight: "600", marginBlockStart: "2px" } },
          "validateMappings 错误（" + errors.length + "）",
        ),
      );
      messageNodes.push(
        el(
          "div",
          {
            class: "el-vstack el-gap-2 el-slave-error-list",
            testId: "slave-validation-errors",
            style: { maxHeight: "190px", overflowY: "auto" },
          },
          ...errors.map((item) =>
            issueItem(
              "x-circle",
              (item.code || "ERROR") + " · " + (item.path || "—") + " — " + (item.message || ""),
              "danger",
            ),
          ),
        ),
      );
    }

    if (warnings.length > 0) {
      messageNodes.push(
        el(
          "div",
          { class: "el-slave-issue-heading", style: { fontWeight: "600", marginBlockStart: "2px" } },
          "validateMappings 警告（" + warnings.length + "）",
        ),
      );
      messageNodes.push(
        el(
          "div",
          { class: "el-vstack el-gap-2 el-slave-warning-list", style: { maxHeight: "120px", overflowY: "auto" } },
          ...warnings.map((item) =>
            issueItem(
              "alert-triangle",
              (item.code || "WARN") + " · " + (item.path || "—") + " — " + (item.message || ""),
              "warning",
            ),
          ),
        ),
      );
    }

    const node = banner({
      tone,
      title,
      message: el("div", { class: "el-vstack el-gap-4" }, ...messageNodes),
      icon: tone === "success" ? "check-circle" : tone === "neutral" ? "info" : "alert-triangle",
      testId: "slave-overlap-alert",
      actions: [
        {
          label: "打开草稿抽屉查看",
          icon: "external-link",
          variant: "ghost",
          testId: "slave-open-draft",
          onClick: openDraft,
        },
        {
          label: "重新校验",
          icon: "refresh",
          variant: "ghost",
          testId: "slave-revalidate",
          onClick: (event) => void handleRevalidate(event),
        },
      ],
    });
    ui.alertHost.replaceChildren(node);
  }

  /* ------------------------------- 映射详情 ------------------------------ */

  function mappingSignature(mapping) {
    const flags = mappingFlags(mapping);
    return JSON.stringify([
      mapping.id,
      mapping.register_type,
      mapping.address,
      mapping.reg_count,
      mapping.data_type,
      mapping.byte_order,
      mapping.access,
      mapping.source_point,
      mapping.control_binding,
      mapping.quality_register,
      mapping.scale,
      mapping.offset,
      flags.overlap,
      flags.unbound,
      flags.missingSource,
      flags.validationError,
    ]);
  }

  function detailConflicts(mapping) {
    const conflicts = [];
    for (const item of analysis.overlaps) {
      if (item.a === mapping.id || item.b === mapping.id) {
        conflicts.push("区间重叠：" + item.a + " ↔ " + item.b + " · " + item.range);
      }
    }
    if (analysis.unboundIds.has(mapping.id)) {
      conflicts.push("写映射缺少 control_binding / control_template_id");
    }
    if (analysis.missingSourceIds.has(mapping.id)) {
      conflicts.push("只读映射缺少 source_point");
    }
    const errors = validation && Array.isArray(validation.errors) ? validation.errors : [];
    for (const error of errors) {
      if (error && String(error.entity_id) === String(mapping.id)) {
        conflicts.push((error.code || "ERROR") + "：" + (error.message || ""));
      }
    }
    return conflicts;
  }

  function buildMappingDetail(mapping) {
    const access = accessOf(mapping);
    const interval = intervalOf(mapping);
    const binding = mapping.control_binding;
    const conflicts = detailConflicts(mapping);
    const offsetAddress = formatAddress(mapping.address, "offset", mapping.register_type) || "—";
    const plcAddress = formatAddress(mapping.address, "plc", mapping.register_type) || "—";
    const intervalText = interval
      ? interval.start + " – " + (interval.end - 1) + " · [" + interval.start + ", " + interval.end + ") · " + fmtInt(interval.count) + " 寄存器"
      : "地址或寄存器数量非法";

    const addressRows = [
      { label: "映射 ID", value: el("span", { class: "el-mono" }, mapping.id) },
      {
        label: "寄存器类型",
        value: registerTypeLabel(mapping.register_type) + " · " + mapping.register_type + " · FC" + (FC_BY_TYPE[mapping.register_type] || "—"),
      },
      { label: "起始地址", value: el("span", { class: "el-mono" }, offsetAddress + " · PLC " + plcAddress) },
      { label: "占用区间", value: el("span", { class: "el-mono" }, intervalText) },
      { label: "数据类型", value: mapping.data_type || "—" },
      { label: "字节序", value: el("span", { class: "el-mono" }, mapping.byte_order || "—") },
      { label: "访问权限", value: accessLabel(access) + " (" + access + ")" },
      {
        label: "线性变换",
        value: el("span", { class: "el-mono" }, "raw × " + mapping.scale + " + " + mapping.offset),
      },
      {
        label: "状态寄存器",
        value:
          binding && binding.status_register !== undefined && binding.status_register !== null
            ? el(
                "span",
                {
                  class: "el-mono",
                  title: "0 Idle / 1 Running / 2 Succeeded / 3 Failed / 4 UnknownTimeout",
                },
                String(binding.status_register),
              )
            : "—",
      },
      {
        label: "质量寄存器",
        value:
          mapping.quality_register === null || mapping.quality_register === undefined
            ? "—"
            : el(
                "span",
                {
                  class: "el-mono",
                  title: "0 good / 1 init / 2 bad_comm / 3 invalid / 4 stale / 5 paused",
                },
                String(mapping.quality_register),
              ),
      },
    ];

    const bindingRows = [
      {
        label: "源测点",
        value: mapping.source_point
          ? el("span", { class: "el-mono" }, mapping.source_point)
          : "—",
      },
      {
        label: "控制设备",
        value: binding && binding.device_id ? el("span", { class: "el-mono" }, String(binding.device_id)) : "—",
      },
      {
        label: "控制模板",
        value:
          binding && binding.control_template_id
            ? el("span", { class: "el-mono" }, String(binding.control_template_id))
            : "—",
      },
      {
        label: "控制参数",
        value: binding && binding.param_name ? el("span", { class: "el-mono" }, String(binding.param_name)) : "—",
      },
    ];

    const children = [
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-4" },
        badge(registerTypeLabel(mapping.register_type), "neutral"),
        badge(accessLabel(access), ACCESS_TONES[access] || "neutral", { mono: true }),
        mapping.quality_register !== null && mapping.quality_register !== undefined
          ? badge("质量 @" + mapping.quality_register, "info", { mono: true })
          : null,
        conflicts.length > 0
          ? badge(conflicts.length + " 项问题", "danger", { icon: "alert-triangle" })
          : badge("未发现问题", "success", { icon: "check-circle" }),
      ),
      el(
        "div",
        { class: "el-vstack el-gap-4" },
        el("h3", { class: "el-panel-title" }, "地址与解码"),
        kvList(addressRows),
      ),
      el(
        "div",
        { class: "el-vstack el-gap-4" },
        el("h3", { class: "el-panel-title" }, "绑定来源"),
        kvList(bindingRows),
      ),
    ];

    if (conflicts.length > 0) {
      children.push(
        el(
          "div",
          { class: "el-vstack el-gap-4 el-slave-detail-conflicts" },
          el("h3", { class: "el-panel-title" }, "校验问题"),
          el(
            "div",
            { class: "el-vstack el-gap-2", style: { fontSize: "var(--el-text-caption)" } },
            ...conflicts.map((text) => issueItem("alert-triangle", text, "danger")),
          ),
        ),
      );
    }

    const jumpActions = [];
    if (mapping.source_point && mapping.source_point.includes(".")) {
      const dot = mapping.source_point.indexOf(".");
      const deviceId = mapping.source_point.slice(0, dot);
      const pointId = mapping.source_point.slice(dot + 1);
      if (deviceId) {
        jumpActions.push(
          button("前往源设备测点", {
            variant: "secondary",
            size: "sm",
            icon: "external-link",
            testId: "slave-detail-source-link",
            onClick: () =>
              go(
                "#/devices?device=" + encodeURIComponent(deviceId) +
                  "&tab=points&q=" + encodeURIComponent(pointId),
              ),
          }),
        );
      }
    }
    if (binding && binding.device_id) {
      jumpActions.push(
        button("前往控制设备", {
          variant: "secondary",
          size: "sm",
          icon: "external-link",
          testId: "slave-detail-control-link",
          onClick: () =>
            go(
              "#/devices?device=" + encodeURIComponent(String(binding.device_id)) +
                "&tab=control",
            ),
        }),
      );
    }
    if (jumpActions.length > 0) {
      children.push(el("div", { class: "el-hstack el-wrap el-gap-8 el-slave-detail-actions" }, ...jumpActions));
    }

    return el("div", { class: "el-vstack el-gap-12 el-slave-detail" }, ...children);
  }

  function openMappingDetail(mapping) {
    if (!mapping || destroyed) return;
    const id = String(mapping.id);
    selectedId = id;
    applyRowSelection();

    // 旧抽屉先关闭；其 onClose 会比较自身 id，不会清掉刚选中的新行。
    if (detailDrawer) {
      const previous = detailDrawer;
      detailDrawer = null;
      try {
        previous.close();
      } catch (error) {
        console.warn("[slave] 关闭旧映射详情失败：" + (error && error.message ? error.message : error));
      }
    }

    detailId = id;
    detailSignature = mappingSignature(mapping);
    const drawer = slideOver({
      title: "映射 " + mapping.id,
      description: "寄存器地址、解码字序与绑定来源",
      content: buildMappingDetail(mapping),
      width: 420,
      scrim: breakpoint === "sm",
      testId: "slave-mapping-detail",
      onClose: () => {
        if (detailId !== null && String(detailId) === id) {
          detailId = null;
          detailSignature = "";
        }
        if (selectedId !== null && String(selectedId) === id) {
          selectedId = null;
          applyRowSelection();
        }
      },
    });
    detailDrawer = drawer;
  }

  function closeDetailDrawer(clearSelection) {
    const drawer = detailDrawer;
    detailDrawer = null;
    detailId = null;
    detailSignature = "";
    if (drawer) {
      try {
        drawer.close();
      } catch (error) {
        console.warn("[slave] 关闭映射详情失败：" + (error && error.message ? error.message : error));
      }
    }
    if (clearSelection !== false) {
      selectedId = null;
      applyRowSelection();
    }
  }

  function refreshDetailDrawer() {
    if (!detailDrawer || detailId === null || !config) return;
    const mapping = config.mappings.find((item) => String(item.id) === String(detailId));
    if (!mapping) {
      closeDetailDrawer(true);
      return;
    }
    const signature = mappingSignature(mapping);
    if (signature === detailSignature) return;
    detailSignature = signature;
    try {
      detailDrawer.setContent(buildMappingDetail(mapping));
    } catch (error) {
      console.warn("[slave] 更新映射详情失败：" + (error && error.message ? error.message : error));
      closeDetailDrawer(true);
    }
  }

  /* -------------------------------- UI 构建 ------------------------------ */

  function makeConfigField(label, control, hint, key) {
    const node = field(label, control, { hint });
    const errorNode = el("div", { class: "el-field-error", role: "alert", hidden: true });
    node.append(errorNode);
    return { key, field: node, control, errorNode };
  }

  function createConfigSection() {
    const configStatusHost = el("span", { class: "el-hstack el-gap-4", testId: "slave-config-state" });
    const enableToggle = toggle(false, (next) => void handleToggle(next), {
      label: "启用从站",
      ariaLabel: "从站全局启用开关",
      testId: "slave-enable",
      title: "启用或关闭 Modbus TCP Server（写入草稿，发布后生效）",
    });
    const draftHintHost = el("span", {
      class: "el-slave-draft-hint",
      testId: "slave-draft-note",
    });

    const listenControl = input({
      value: "",
      testId: "slave-listen-addr",
      mono: true,
      placeholder: "0.0.0.0:5020",
      ariaLabel: "监听地址",
      autocomplete: "off",
      onInput: handleFormInput,
      onKeyDown: handleFieldKeydown,
    });
    const unitControl = input({
      type: "number",
      value: "",
      testId: "slave-unit-id",
      mono: true,
      min: 1,
      max: 247,
      step: 1,
      ariaLabel: "Unit ID",
      onInput: handleFormInput,
      onKeyDown: handleFieldKeydown,
    });
    const statusBaseControl = input({
      type: "number",
      value: "",
      testId: "slave-status-base",
      mono: true,
      min: 0,
      max: 65535,
      step: 1,
      ariaLabel: "状态寄存器基址",
      onInput: handleFormInput,
      onKeyDown: handleFieldKeydown,
    });
    const qualityBaseControl = input({
      type: "number",
      value: "",
      testId: "slave-quality-base",
      mono: true,
      min: 0,
      max: 65535,
      step: 1,
      ariaLabel: "质量寄存器基址",
      onInput: handleFormInput,
      onKeyDown: handleFieldKeydown,
    });

    const listen = makeConfigField(
      "监听地址",
      listenControl,
      "host:port；0.0.0.0 表示监听所有网卡",
      "listen",
    );
    const unit = makeConfigField("Unit ID", unitControl, "1–247；0 为广播（首版禁用）", "unit");
    const statusBase = makeConfigField(
      "状态寄存器基址",
      statusBaseControl,
      "0–65535，控制状态寄存器起始",
      "statusBase",
    );
    const qualityBase = makeConfigField(
      "质量寄存器基址",
      qualityBaseControl,
      "0–65535，质量映射寄存器起始",
      "qualityBase",
    );

    const saveBtn = button("保存到草稿", {
      variant: "primary",
      icon: "save",
      testId: "slave-save-config",
      onClick: () => void handleSaveConfig(),
    });
    const resetBtn = button("还原", {
      variant: "ghost",
      icon: "undo",
      testId: "slave-reset-config",
      onClick: handleResetForm,
    });
    const configError = el("div", {
      class: "el-field-error",
      role: "alert",
      hidden: true,
      testId: "slave-config-error",
    });

    const configSummary = el("div", {
      class: "el-mono el-muted el-slave-config-summary",
      testId: "slave-config-summary",
      style: { fontSize: "var(--el-text-caption)" },
    });

    const securityHost = el("div", { class: "el-slave-security-host" });

    const body = el(
      "div",
      { class: "el-vstack el-gap-12 el-slave-config-body" },
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-12 el-slave-config-row" },
        el("div", { class: "el-hstack el-gap-8" }, enableToggle, configStatusHost),
        el("span", { class: "el-spacer" }),
        draftHintHost,
      ),
      el(
        "div",
        { class: "el-form-grid" },
        listen.field,
        unit.field,
        statusBase.field,
        qualityBase.field,
      ),
      configSummary,
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-8 el-slave-config-actions" },
        saveBtn,
        resetBtn,
        el("span", { class: "el-spacer" }),
        el(
          "span",
          { class: "el-muted el-slave-config-hint", style: { fontSize: "var(--el-text-caption)" } },
          "字段保存后写入草稿，发布后生效。",
        ),
      ),
      configError,
      securityHost,
    );

    const root = section("从站服务配置", body, {
      testId: "slave-config",
      description: "Modbus TCP Server 监听参数、寄存器基址与全局开关",
    });

    return {
      root,
      configStatusHost,
      enableToggle,
      draftHintHost,
      listen,
      unit,
      statusBase,
      qualityBase,
      saveBtn,
      resetBtn,
      configError,
      configSummary,
      securityHost,
    };
  }

  function createMappingSection() {
    const typeFilterControl = select({
      options: TYPE_FILTER_OPTIONS,
      value: typeFilter,
      testId: "slave-type-filter",
      ariaLabel: "按寄存器类型筛选映射",
      title: "按寄存器类型筛选映射",
      onChange: handleTypeFilter,
    });
    const searchWrap = searchInput({
      value: searchTerm,
      placeholder: "搜索 ID / 测点 / 绑定",
      testId: "slave-mapping-search",
      ariaLabel: "搜索映射 ID、源测点或控制绑定",
      onInput: handleSearchInput,
    });
    typeFilterControl.style.width = "150px";
    typeFilterControl.style.maxWidth = "100%";
    searchWrap.style.width = "236px";
    searchWrap.style.maxWidth = "100%";
    const demoBtn = button("注入冲突演示", {
      variant: "secondary",
      size: "sm",
      icon: "shield-alert",
      testId: "slave-demo-validation",
      title: "向草稿注入一组重叠区间与未绑定控制的写映射",
      onClick: () => void handleDemo(),
    });
    const mappingCount = el(
      "span",
      { class: "el-muted el-mono el-slave-mapping-count", testId: "slave-mapping-count" },
      "加载中…",
    );
    const tableHost = el("div", { class: "el-slave-table-host" });

    const body = el(
      "div",
      { class: "el-vstack el-gap-8 el-slave-mapping-body" },
      el(
        "div",
        { class: "el-hstack el-wrap el-gap-8" },
        mappingCount,
        el("span", { class: "el-spacer" }),
      ),
      tableHost,
    );

    const root = section("地址空间映射表", body, {
      testId: "slave-mapping-section",
      description: "按寄存器类型筛选；点击映射行查看地址、字序与绑定详情",
      actions: [typeFilterControl, searchWrap, demoBtn],
    });

    return { root, typeFilter: typeFilterControl, searchWrap, demoBtn, mappingCount, tableHost };
  }

  function createAddressSection() {
    const addressBody = el("div", {
      class: "el-vstack el-gap-8 el-slave-address",
      testId: "slave-address-space",
    });
    const legendBody = el("div", { class: "el-vstack el-gap-12 el-slave-legends" });
    const body = el(
      "div",
      { class: "el-grid-2" },
      addressBody,
      legendBody,
    );
    const root = section("地址空间与寄存器语义", body, {
      testId: "slave-address-section",
      description: "区间条按寄存器类型绘制；状态/质量寄存器为保留窗口",
    });
    return { root, addressBody, legendBody };
  }

  function buildUi() {
    if (ui) return;
    const contextSlot = el("div", {
      class: "el-vstack el-gap-8 el-slave-context",
      testId: "slave-context",
    });
    const alertHost = el("div", { class: "el-slave-alert-host" });
    const configParts = createConfigSection();
    const mappingParts = createMappingSection();
    const addressParts = createAddressSection();

    content.replaceChildren(
      contextSlot,
      configParts.root,
      alertHost,
      mappingParts.root,
      addressParts.root,
    );

    ui = {
      contextSlot,
      alertHost,
      ...configParts,
      ...mappingParts,
      ...addressParts,
    };
    tableSignature = "";
    alertSignature = "";
  }

  function applyData(options = {}) {
    if (!ui || !config) return;
    const scrollTop = content.scrollTop;
    analysis = analyzeMappings(config.mappings, validation);
    renderContextNotes();
    syncConfigForm(options.forceFormSync === true);
    renderToolbar();
    renderAlert();
    renderMappingTable();
    renderAddressSpace();
    refreshDetailDrawer();
    updateControls();
    content.scrollTop = scrollTop;
  }

  /* ------------------------------ 订阅与生命周期 -------------------------- */

  const unsubscribes = [];
  const client = ctx && ctx.dataClient;
  if (client && typeof client.on === "function") {
    try {
      unsubscribes.push(client.on("draft", scheduleRefresh));
      unsubscribes.push(client.on("scenario", scheduleRefresh));
      unsubscribes.push(client.on("health", scheduleRefresh));
    } catch (error) {
      console.warn("[slave] 数据事件订阅失败：" + (error && error.message ? error.message : error));
    }
  }

  let layoutUnsub = null;
  if (typeof ctx.onLayout === "function") {
    layoutUnsub = ctx.onLayout((nextBreakpoint) => {
      if (destroyed) return;
      breakpoint = nextBreakpoint || breakpoint;
      view.dataset.bp = breakpoint;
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
      if (searchTimer) {
        clearTimeout(searchTimer);
        searchTimer = 0;
      }
      if (layoutUnsub) {
        try {
          layoutUnsub();
        } catch (error) {
          console.warn("[slave] 布局订阅清理失败：" + (error && error.message ? error.message : error));
        }
        layoutUnsub = null;
      }
      for (const unsubscribe of unsubscribes) {
        try {
          if (typeof unsubscribe === "function") unsubscribe();
        } catch (error) {
          console.warn("[slave] 数据订阅清理失败：" + (error && error.message ? error.message : error));
        }
      }
      unsubscribes.length = 0;
      if (detailDrawer) closeDetailDrawer(false);
    },
    beforeLeave() {
      return true;
    },
    focusSearch() {
      if (ui && ui.searchWrap && ui.searchWrap.input) {
        try {
          ui.searchWrap.input.focus();
        } catch {
          /* 搜索框聚焦失败不影响导航 */
        }
      }
    },
  };
}
