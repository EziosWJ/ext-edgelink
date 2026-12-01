/**
 * web/services/http-adapter.js — 预留的 REST / SSE 适配器骨架。
 *
 * 非第一阶段验收路径，不冻结服务端契约。
 * 仅在 URL 显式携带 `?adapter=http` 时由 data-client 启用；
 * 本模块在导入时不会发起任何网络请求，所有请求都发生在方法调用时。
 *
 * 端点以 ../EdgeLink/docs/contracts/api.md 为参考，统一挂在 /api/v1 下。
 * 尚未对应契约端点的能力明确抛出 NOT_IMPLEMENTED(501)，不臆造服务端行为。
 */

import { decodeRegisterData } from "../format.js";

const DEFAULT_BASE = "/api/v1";
const BYTE_ORDERS = ["ABCD", "CDAB", "BADC", "DCBA"];

/** BigInt 标量转为精确十进制字符串，其余类型原样返回；用于 decodePreview 展示契约。 */
function previewScalar(value) {
  return typeof value === "bigint" ? value.toString() : value;
}

/** 独立使用本模块时的错误类型；data-client 会注入统一 WorkbenchError。 */
export class WorkbenchError extends Error {
  constructor(options = {}) {
    const config = typeof options === "string" ? { message: options } : options || {};
    super(config.message || "HTTP 适配器请求失败");
    this.name = "WorkbenchError";
    this.code = config.code || "INTERNAL_ERROR";
    this.details = config.details === undefined ? null : config.details;
    this.status = config.status === undefined ? 500 : config.status;
    if (config.cause !== undefined) this.cause = config.cause;
    if (typeof Error.captureStackTrace === "function") {
      Error.captureStackTrace(this, WorkbenchError);
    }
  }
}

function appendQuery(path, query) {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const key of Object.keys(query)) {
    const value = query[key];
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      if (value.length) params.set(key, value.join(","));
    } else if (typeof value === "boolean") {
      params.set(key, value ? "true" : "false");
    } else {
      params.set(key, String(value));
    }
  }
  const text = params.toString();
  return text ? path + "?" + text : path;
}

function parseEventData(raw) {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * 创建 HTTP 适配器。
 * @param {{WorkbenchError?: Function, basePath?: string}} options
 */
export function createHttpAdapter(options = {}) {
  const ErrorClass = options.WorkbenchError || WorkbenchError;
  const basePath = options.basePath || DEFAULT_BASE;
  const listeners = new Map();

  function on(event, handler) {
    if (typeof handler !== "function") return () => {};
    const key = String(event);
    if (!listeners.has(key)) listeners.set(key, new Set());
    listeners.get(key).add(handler);
    return () => off(key, handler);
  }

  function off(event, handler) {
    const set = listeners.get(String(event));
    if (!set) return;
    set.delete(handler);
    if (!set.size) listeners.delete(String(event));
  }

  function emit(event, payload) {
    const set = listeners.get(String(event));
    if (!set) return;
    for (const handler of Array.from(set)) {
      try {
        handler(payload);
      } catch (error) {
        if (typeof console !== "undefined" && console.warn) {
          console.warn("[http-adapter] 事件处理失败：" + (error && error.message ? error.message : error));
        }
      }
    }
  }

  async function request(method, path, config = {}) {
    const url = appendQuery(basePath + path, config.query);
    let response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Accept: "application/json",
          ...(config.body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(config.headers || {}),
        },
        body: config.body !== undefined ? JSON.stringify(config.body) : undefined,
        credentials: "same-origin",
      });
    } catch (error) {
      throw new ErrorClass({
        code: "NETWORK_ERROR",
        message: error && error.message ? error.message : "无法连接 EdgeLink 核心服务",
        status: 0,
        cause: error,
      });
    }
    const text = await response.text().catch(() => "");
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = text;
      }
    }
    if (!response.ok) {
      const source = payload && payload.error ? payload.error : payload;
      const errorPayload = source && typeof source === "object" ? source : {};
      throw new ErrorClass({
        code: errorPayload.code || "HTTP_" + response.status,
        message: errorPayload.message || "HTTP " + response.status,
        details: errorPayload.details === undefined ? null : errorPayload.details,
        status: response.status,
      });
    }
    return payload;
  }

  function notImplemented(name) {
    return async function unimplemented() {
      throw new ErrorClass({
        code: "NOT_IMPLEMENTED",
        message: "HTTP 适配器尚未接入端点：" + name,
        details: { method: name, base_path: basePath },
        status: 501,
      });
    };
  }

  function asArray(payload) {
    if (Array.isArray(payload)) return payload;
    if (payload && Array.isArray(payload.items)) return payload.items;
    return [];
  }

  function frameQuery(filter) {
    const input = typeof filter === "string" ? { q: filter } : filter || {};
    return {
      channel_id: input.channel_id || input.channelId || input.channel,
      device_id: input.device_id || input.deviceId || input.device,
      result: input.result && input.result !== "all" ? input.result : undefined,
      direction: input.direction && input.direction !== "all" ? input.direction : undefined,
      source: input.source && input.source !== "all" ? input.source : undefined,
      limit: input.limit,
      q: input.q,
    };
  }

  function subscribeFrames(filter, onFrame) {
    const input = typeof filter === "string" ? { q: filter } : filter || {};
    if (typeof EventSource === "undefined") return () => {};
    const url = appendQuery(basePath + "/diagnostics/frames/stream", frameQuery(input));
    let source;
    try {
      source = new EventSource(url);
    } catch {
      return () => {};
    }
    source.onmessage = (event) => {
      const payload = parseEventData(event && event.data);
      const frames = Array.isArray(payload)
        ? payload
        : payload && Array.isArray(payload.frames)
          ? payload.frames
          : payload && payload.data && !payload.seq
            ? payload.data
            : [payload];
      for (const frame of frames) {
        if (!frame) continue;
        emit("frame", frame);
        if (typeof onFrame === "function") {
          try {
            onFrame(frame);
          } catch (error) {
            if (typeof console !== "undefined" && console.warn) {
              console.warn("[http-adapter] frame 回调失败：" + (error && error.message ? error.message : error));
            }
          }
        }
      }
    };
    // EventSource 自身会按浏览器策略自动重连；错误只影响该订阅，不向控制台输出错误。
    source.onerror = () => {};
    return () => {
      try {
        source.close();
      } catch {
        // ignore
      }
    };
  }

  function decodePreview(hex, rule) {
    const input = rule || {};
    const baseOptions = {
      hex,
      dataType: input.dataType || input.data_type || "uint16",
      byteOrder: input.byteOrder || input.byte_order || "ABCD",
      scale: input.scale === undefined ? 1 : input.scale,
      offset: input.offset === undefined ? 0 : input.offset,
      bitOffset: input.bitOffset === undefined ? input.bit_offset : input.bitOffset,
      formula: input.formula || "",
      minValid: input.minValid === undefined ? input.min_valid : input.minValid,
      maxValid: input.maxValid === undefined ? input.max_valid : input.maxValid,
      stringSwapBytes:
        input.stringSwapBytes === undefined ? input.string_swap_bytes : input.stringSwapBytes,
    };
    const result = decodeRegisterData(baseOptions);
    return Object.assign({}, result, {
      rawValue: previewScalar(result.rawValue),
      engValue: previewScalar(result.engValue),
      rule: baseOptions,
      all_orders: BYTE_ORDERS.map((order) => {
        const decoded = decodeRegisterData(Object.assign({}, baseOptions, { byteOrder: order }));
        return {
          byte_order: order,
          ok: decoded.ok,
          raw_value: previewScalar(decoded.rawValue),
          raw_str: decoded.rawStr,
          value: previewScalar(decoded.engValue),
          value_str: decoded.engStr,
          error: decoded.error,
          out_of_range: decoded.outOfRange,
        };
      }),
    });
  }

  const system = {
    getHealth: () => request("GET", "/health"),
    getMetrics: () => request("GET", "/metrics"),
    getSettings: notImplemented("system.getSettings"),
    updateSettings: notImplemented("system.updateSettings"),
    controlService: notImplemented("system.controlService"),
    setScenario: notImplemented("system.setScenario"),
    getScenario: notImplemented("system.getScenario"),
    simulateBaselineConflict: notImplemented("system.simulateBaselineConflict"),
    getLogTail: notImplemented("system.getLogTail"),
  };

  const config = {
    getActive: () => request("GET", "/config/active"),
    getDraft: () => request("GET", "/config/draft"),
    getStatus: async () => {
      const draft = await request("GET", "/config/draft");
      if (draft && draft.status) return draft.status;
      return {
        dirty: !!(draft && (draft.dirty || draft.changed_count > 0)),
        changed_count: draft && draft.changed_count ? draft.changed_count : 0,
        changed_paths: draft && Array.isArray(draft.changed_paths) ? draft.changed_paths : [],
        base_revision: draft ? draft.base_revision : null,
        active_revision: draft ? draft.active_revision : null,
        conflict: !!(
          draft &&
          (draft.conflict ||
            (draft.base_revision !== undefined &&
              draft.active_revision !== undefined &&
              draft.base_revision !== draft.active_revision))
        ),
        updated_at: draft ? draft.updated_at || null : null,
        last_validated_at: draft ? draft.last_validated_at || null : null,
      };
    },
    saveDraft: (edits) => {
      let body = edits;
      if (Array.isArray(edits)) body = { edits };
      return request("PUT", "/config/draft", { body });
    },
    updateDraft: notImplemented("config.updateDraft"),
    discardDraft: notImplemented("config.discardDraft"),
    validateDraft: () => request("POST", "/config/draft/validate", { body: {} }),
    diffDraft: () => request("POST", "/config/draft/diff", { body: {} }),
    publishDraft: (comment) =>
      request("POST", "/config/publish", { body: { comment: comment || "" } }),
    listRevisions: () => request("GET", "/config/revisions"),
    getRevision: notImplemented("config.getRevision"),
    rollbackRevision: (revision) =>
      request("POST", "/config/rollback/" + encodeURIComponent(String(revision)), {
        body: {},
      }),
    exportBundle: async (redact) => {
      const shouldRedact = redact === undefined ? true : !!redact;
      const payload = await request("GET", "/config/export", {
        query: { redact_secrets: shouldRedact },
      });
      if (payload && typeof payload.json === "string") return payload;
      return { json: JSON.stringify(payload, null, 2), redacted: shouldRedact };
    },
    importBundle: (textOrObject) =>
      request("POST", "/config/import", {
        body: typeof textOrObject === "string" ? { json: textOrObject } : textOrObject,
      }),
    resolveConflict: notImplemented("config.resolveConflict"),
    simulateBaselineConflict: notImplemented("config.simulateBaselineConflict"),
  };

  const devices = {
    getTopologySnapshot: notImplemented("devices.getTopologySnapshot"),
    getChannelDetail: notImplemented("devices.getChannelDetail"),
    getDeviceDetail: notImplemented("devices.getDeviceDetail"),
    getDevicePoints: (deviceId, filter) =>
      request("GET", "/points", {
        query: {
          device_id: deviceId,
          quality: filter && typeof filter === "object" ? filter.quality : filter,
          task_id: filter && typeof filter === "object" ? filter.task_id : undefined,
        },
      }).then(asArray),
    triggerProbe: notImplemented("devices.triggerProbe"),
    executeControl: (requestBody) =>
      request("POST", "/controls/execute", { body: requestBody || {} }),
    getControlStatus: (execId) =>
      request("GET", "/controls/" + encodeURIComponent(String(execId))),
  };

  const templates = {
    listTemplates: notImplemented("templates.listTemplates"),
    getTemplate: notImplemented("templates.getTemplate"),
    createTemplate: notImplemented("templates.createTemplate"),
    duplicateTemplate: notImplemented("templates.duplicateTemplate"),
    importTemplate: notImplemented("templates.importTemplate"),
    saveTemplate: notImplemented("templates.saveTemplate"),
    validateTemplate: notImplemented("templates.validateTemplate"),
    decodePreview: async (hex, rule) => decodePreview(hex, rule),
  };

  const diagnostics = {
    listFrames: (filter) =>
      request("GET", "/diagnostics/frames", { query: frameQuery(filter) }).then(asArray),
    getChannelStats: notImplemented("diagnostics.getChannelStats"),
    clearFrames: notImplemented("diagnostics.clearFrames"),
    sendManualTx: (requestBody) =>
      request("POST", "/diagnostics/manual-tx", { body: requestBody || {} }),
    startCapture: (options) => {
      const opts = options || {};
      const body = {
        max_duration_sec: opts.maxDurationSec === undefined ? opts.max_duration_sec : opts.maxDurationSec,
        max_size_mb: opts.maxSizeMb === undefined ? opts.max_size_mb : opts.maxSizeMb,
      };
      return request("POST", "/diagnostics/capture/start", { body });
    },
    stopCapture: () => request("POST", "/diagnostics/capture/stop", { body: {} }),
    getCaptureStatus: notImplemented("diagnostics.getCaptureStatus"),
    subscribeFrames,
  };

  const data = {
    getSnapshot: (filter) => {
      const input = typeof filter === "string" ? { quality: filter } : filter || {};
      return request("GET", "/points", {
        query: {
          device_id: input.device_id || input.deviceId || input.device,
          quality: input.quality && input.quality !== "all" ? input.quality : undefined,
          task_id: input.task_id,
          q: input.q,
          limit: input.limit,
        },
      }).then(asArray);
    },
    queryHistory: (query) => {
      const input = query || {};
      return request("GET", "/history", {
        query: {
          device_id: input.deviceId || input.device_id,
          point_id: input.pointId || input.point_id,
          start_ms: input.startMs === undefined ? input.start_ms : input.startMs,
          end_ms: input.endMs === undefined ? input.end_ms : input.endMs,
          limit: input.limit,
          cursor: input.cursor,
        },
      });
    },
    listFaults: (filter) => {
      const input = filter || {};
      return request("GET", "/faults", {
        query: {
          entity_type: input.entity_type,
          entity_id: input.entity_id,
          unresolved_only: input.unresolved_only,
          limit: input.limit,
          cursor: input.cursor,
        },
      }).then(asArray);
    },
    listControlAudits: (filter) => {
      const input = filter || {};
      return request("GET", "/controls", {
        query: {
          device_id: input.device_id || input.deviceId,
          status: input.status,
          limit: input.limit,
          cursor: input.cursor,
        },
      }).then(asArray);
    },
    getControlAudit: (execId) =>
      request("GET", "/controls/" + encodeURIComponent(String(execId))),
    getStorageQuota: notImplemented("data.getStorageQuota"),
  };

  const forwarding = {
    listTargets: notImplemented("forwarding.listTargets"),
    getTarget: notImplemented("forwarding.getTarget"),
    reconnect: notImplemented("forwarding.reconnect"),
    clearQueue: notImplemented("forwarding.clearQueue"),
    getQueueSamples: notImplemented("forwarding.getQueueSamples"),
    updateTarget: notImplemented("forwarding.updateTarget"),
  };

  const slave = {
    getConfig: notImplemented("slave.getConfig"),
    updateConfig: notImplemented("slave.updateConfig"),
    validateMappings: notImplemented("slave.validateMappings"),
    loadValidationDemo: notImplemented("slave.loadValidationDemo"),
  };

  const rules = {
    listRules: notImplemented("rules.listRules"),
    updateRule: notImplemented("rules.updateRule"),
    listScripts: notImplemented("rules.listScripts"),
  };

  return {
    kind: "http",
    system,
    config,
    devices,
    templates,
    diagnostics,
    data,
    forwarding,
    slave,
    rules,
    on,
    off,
    emit,
  };
}

export default createHttpAdapter;
