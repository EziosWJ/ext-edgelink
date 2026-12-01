/**
 * web/services/data-client.js — 视图层唯一数据源门面（第一阶段）。
 *
 * - 适配器选择：`location.search` 中 `adapter=http` 时使用 http-adapter，
 *   否则使用 mock-adapter；选择发生在模块初始化时，但不会发起任何网络请求。
 * - 所有 domain 方法统一返回 Promise，失败统一抛出 WorkbenchError
 *   （保留 code / message / details / status）。
 * - `dataClient.on(event, handler)` 返回取消订阅函数；事件：tick / frame /
 *   scenario / draft / health / control。
 * - domain 对象与顶层对象均 Object.freeze，只读。
 */

import { createMockAdapter, SCENARIOS, SCENARIO_IDS } from "./mock-adapter.js";
import { createHttpAdapter } from "./http-adapter.js";

// 便于壳层与设置页直接复用场景描述，避免再依赖 mock 内部模块。
export { SCENARIOS, SCENARIO_IDS };

/* -------------------------------------------------------------------------- */
/* 统一错误                                                                    */
/* -------------------------------------------------------------------------- */

export class WorkbenchError extends Error {
  /**
   * @param {{code?:string,message?:string,details?:*,status?:number,cause?:*}|string} options
   */
  constructor(options = {}) {
    const config = typeof options === "string" ? { message: options } : options || {};
    super(config.message || "工作台请求失败");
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

function normalizeError(error) {
  if (error instanceof WorkbenchError) return error;
  if (error && typeof error === "object") {
    return new WorkbenchError({
      code: typeof error.code === "string" && error.code ? error.code : "INTERNAL_ERROR",
      message: error.message ? String(error.message) : String(error),
      details: error.details === undefined ? null : error.details,
      status: typeof error.status === "number" ? error.status : 500,
      cause: error,
    });
  }
  return new WorkbenchError({ message: String(error) });
}

function wrapAsync(fn) {
  return async function wrapped(...args) {
    try {
      return await fn(...args);
    } catch (error) {
      throw normalizeError(error);
    }
  };
}

function wrapSync(fn) {
  return function wrapped(...args) {
    try {
      return fn(...args);
    } catch (error) {
      throw normalizeError(error);
    }
  };
}

/* -------------------------------------------------------------------------- */
/* 适配器选择                                                                  */
/* -------------------------------------------------------------------------- */

// GoDesk and Extension Host serve the page at /extensions/<id>/web/, where the
// real Core adapter is the default. A raw static dev server (the existing mock
// test suites) defaults to the mock; ?adapter=http forces the real adapter and
// ?adapter=mock / ?mock=1 forces the mock anywhere.
function readAdapterKind() {
  try {
    if (typeof location === "undefined") return "http";
    const params = new URLSearchParams(location.search || "");
    const value = String(params.get("adapter") || "").toLowerCase();
    if (value === "mock" || params.get("mock") === "1") return "mock";
    if (value === "http") return "http";
    const path = String(location.pathname || "");
    return /\/extensions\/[^/]+\/web(\/|$)/.test(path) ? "http" : "mock";
  } catch {
    return "http";
  }
}

export const ADAPTER_KIND = readAdapterKind();

const adapter =
  ADAPTER_KIND === "http"
    ? createHttpAdapter({ WorkbenchError })
    : createMockAdapter({ WorkbenchError });

/* -------------------------------------------------------------------------- */
/* Domain 方法清单（契约 §4.2；diagnostics.subscribeFrames 供 UI 设计稿使用）     */
/* -------------------------------------------------------------------------- */

const DOMAIN_METHODS = {
  system: [
    "getHealth",
    "getMetrics",
    "getSettings",
    "updateSettings",
    "controlService",
    "setScenario",
    "getScenario",
    "simulateBaselineConflict",
    "getLogTail",
  ],
  config: [
    "getActive",
    "getDraft",
    "getStatus",
    "saveDraft",
    "updateDraft",
    "discardDraft",
    "validateDraft",
    "diffDraft",
    "publishDraft",
    "listRevisions",
    "getRevision",
    "rollbackRevision",
    "exportBundle",
    "importBundle",
    "resolveConflict",
    "simulateBaselineConflict",
  ],
  devices: [
    "getTopologySnapshot",
    "getChannelDetail",
    "getDeviceDetail",
    "getDevicePoints",
    "triggerProbe",
    "executeControl",
    "getControlStatus",
  ],
  templates: [
    "listTemplates",
    "getTemplate",
    "createTemplate",
    "duplicateTemplate",
    "importTemplate",
    "saveTemplate",
    "validateTemplate",
    "decodePreview",
  ],
  diagnostics: [
    "listFrames",
    "getChannelStats",
    "clearFrames",
    "sendManualTx",
    "startCapture",
    "stopCapture",
    "getCaptureStatus",
    "subscribeFrames",
  ],
  data: [
    "getSnapshot",
    "queryHistory",
    "listFaults",
    "listControlAudits",
    "getControlAudit",
    "getStorageQuota",
  ],
  forwarding: [
    "listTargets",
    "getTarget",
    "reconnect",
    "clearQueue",
    "getQueueSamples",
    "updateTarget",
  ],
  slave: ["getConfig", "updateConfig", "validateMappings", "loadValidationDemo"],
  rules: ["listRules", "updateRule", "listScripts"],
};

function notImplemented(name) {
  return async function unimplemented() {
    throw new WorkbenchError({
      code: "NOT_IMPLEMENTED",
      message: `当前适配器未实现 ${name}`,
      details: { method: name },
      status: 501,
    });
  };
}

const domains = {};

for (const domainName of Object.keys(DOMAIN_METHODS)) {
  const methods = DOMAIN_METHODS[domainName];
  const source = adapter[domainName] || {};
  const domain = {};
  for (const method of methods) {
    const fn = source[method];
    if (typeof fn !== "function") {
      domain[method] = notImplemented(domainName + "." + method);
      continue;
    }
    if (method === "subscribeFrames") {
      domain[method] = wrapSync(fn.bind(source));
    } else {
      domain[method] = wrapAsync(fn.bind(source));
    }
  }
  domains[domainName] = Object.freeze(domain);
}

/* -------------------------------------------------------------------------- */
/* 事件门面                                                                    */
/* -------------------------------------------------------------------------- */

const safeHandlers = new Map();

function on(event, handler) {
  if (typeof handler !== "function") return () => {};
  if (!adapter || typeof adapter.on !== "function") return () => {};
  const key = String(event);
  if (!safeHandlers.has(key)) safeHandlers.set(key, new WeakMap());
  const handlerMap = safeHandlers.get(key);
  const safeHandler = function safeHandler(payload) {
    try {
      handler(payload);
    } catch (error) {
      if (typeof console !== "undefined" && console.warn) {
        console.warn("[data-client] 事件处理失败：" + (error && error.message ? error.message : error));
      }
    }
  };
  handlerMap.set(handler, safeHandler);
  try {
    const unsubscribe = adapter.on(event, safeHandler);
    if (typeof unsubscribe === "function") return unsubscribe;
    return () => off(event, handler);
  } catch (error) {
    handlerMap.delete(handler);
    if (typeof console !== "undefined" && console.warn) {
      console.warn("[data-client] 事件订阅失败：" + (error && error.message ? error.message : error));
    }
    return () => {};
  }
}

function off(event, handler) {
  if (!adapter || typeof adapter.off !== "function") return;
  const key = String(event);
  const handlerMap = safeHandlers.get(key);
  const safeHandler = handlerMap ? handlerMap.get(handler) : null;
  try {
    adapter.off(event, safeHandler || handler);
  } catch {
    // 适配器没有 off 时忽略。
  }
  if (handlerMap) handlerMap.delete(handler);
}

/* -------------------------------------------------------------------------- */
/* 单例                                                                        */
/* -------------------------------------------------------------------------- */

export const dataClient = Object.freeze({
  system: domains.system,
  config: domains.config,
  devices: domains.devices,
  templates: domains.templates,
  diagnostics: domains.diagnostics,
  data: domains.data,
  forwarding: domains.forwarding,
  slave: domains.slave,
  rules: domains.rules,
  on,
  off,
  adapterKind: ADAPTER_KIND,
  scenarios: Object.freeze(SCENARIOS.map((item) => Object.freeze({ ...item }))),
});

export default dataClient;
