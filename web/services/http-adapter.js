/**
 * web/services/http-adapter.js — EdgeLink Core REST adapter.
 *
 * The browser never talks to Core directly. It calls this plugin's same-origin
 * Lua proxy at ../api/<path>; the Lua entry forwards to coreApiUrl. This
 * adapter normalizes Core responses into the view contract used by the
 * existing Workbench pages, and drives the live UI with tick/frame/draft
 * polling. Every endpoint that has no Core equivalent fails with
 * NOT_IMPLEMENTED(501) instead of inventing server behaviour.
 */

import { decodeRegisterData } from "../format.js";

const BYTE_ORDERS = ["ABCD", "CDAB", "BADC", "DCBA"];
const DEFAULT_API_ADDR = "127.0.0.1:8080";
const TICK_INTERVAL_MS = 1000;
const FRAME_POLL_INTERVAL_MS = 1200;
const SNAPSHOT_TTL_MS = 800;
const ACTIVE_TTL_MS = 500;
const IGNORED_DIFF_KEYS = new Set(["base_revision", "revision", "exported_at", "updated_at"]);

function defaultBasePath() {
  try {
    if (typeof location === "undefined") return "../api";
    return new URL("../api/", location.href).pathname.replace(/\/$/, "");
  } catch {
    return "../api";
  }
}

function previewScalar(value) {
  return typeof value === "bigint" ? value.toString() : value;
}

/** Error type used when this module is imported directly; data-client injects its own. */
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

/* -------------------------------------------------------------------------- */
/* Small data helpers                                                          */
/* -------------------------------------------------------------------------- */

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function toMs(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return value;
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? null : parsed;
}

function asNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function round1(number) {
  return Math.round(number * 10) / 10;
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.items)) return value.items;
  if (value && Array.isArray(value.plugins)) return value.plugins;
  return [];
}

function stripMeta(value) {
  const copy = clone(value);
  if (!isPlainObject(copy)) return copy;
  delete copy.base_revision;
  delete copy.revision;
  delete copy.exported_at;
  delete copy.updated_at;
  return copy;
}

function entityKey(item) {
  if (!isPlainObject(item)) return null;
  if (item.id === undefined || item.id === null) return null;
  if (item.version !== undefined && item.version !== null) {
    return String(item.id) + "@" + String(item.version);
  }
  return String(item.id);
}

function deepEqual(left, right) {
  if (left === right) return true;
  if (typeof left !== typeof right) return false;
  if (left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => deepEqual(item, right[index]));
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every((key) => deepEqual(left[key], right[key]));
  }
  return false;
}

/** Collects dot paths for every changed leaf; arrays are matched by entity id. */
function collectChanges(before, after, path, output) {
  if (deepEqual(before, after)) return;
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
      if (!path && IGNORED_DIFF_KEYS.has(key)) continue;
      const childPath = path ? path + "." + key : key;
      if (!(key in before) || !(key in after)) {
        output.push(childPath);
        continue;
      }
      collectChanges(before[key], after[key], childPath, output);
    }
    return;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const beforeMap = new Map();
    const afterMap = new Map();
    let keyed = true;
    for (const item of before) {
      const key = entityKey(item);
      if (!key) {
        keyed = false;
        break;
      }
      beforeMap.set(key, item);
    }
    if (keyed) {
      for (const item of after) {
        const key = entityKey(item);
        if (!key) {
          keyed = false;
          break;
        }
        afterMap.set(key, item);
      }
    }
    if (keyed) {
      const keys = new Set([...beforeMap.keys(), ...afterMap.keys()]);
      for (const key of keys) {
        const childPath = path ? path + "." + key : key;
        if (!beforeMap.has(key) || !afterMap.has(key)) {
          output.push(childPath);
          continue;
        }
        collectChanges(beforeMap.get(key), afterMap.get(key), childPath, output);
      }
      return;
    }
  }
  output.push(path || "config");
}

function changedPaths(before, after) {
  const output = [];
  collectChanges(stripMeta(before), stripMeta(after), "", output);
  return Array.from(new Set(output)).sort();
}

function parsePath(path) {
  return String(path || "")
    .split(".")
    .map((token) => token.trim())
    .filter(Boolean);
}

/** Applies one dot-path edit to a bundle, matching array entries by id. */
function applyPathEdit(root, path, value) {
  const tokens = parsePath(path);
  if (!tokens.length) {
    throw new WorkbenchError({ code: "INVALID_ARGUMENT", message: "草稿路径不能为空", status: 400, details: { path } });
  }
  let current = root;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const last = index === tokens.length - 1;
    if (Array.isArray(current)) {
      let position = -1;
      const parts = token.split("@");
      if (parts.length === 2) {
        position = current.findIndex(
          (item) => item && String(item.id) === parts[0] && String(item.version) === parts[1],
        );
      } else {
        position = current.findIndex((item) => item && String(item.id) === token);
        if (position < 0 && /^\d+$/.test(token)) position = Number(token);
      }
      if (position >= 0 && position < current.length) {
        if (last) {
          const replacement = isPlainObject(value) ? clone(value) : value;
          if (isPlainObject(replacement) && replacement.id === undefined && !token.includes("@")) {
            replacement.id = token;
          }
          current[position] = replacement;
        } else {
          current = current[position];
        }
        continue;
      }
      if (last && isPlainObject(value)) {
        const added = clone(value);
        if (added.id === undefined && !token.includes("@")) added.id = token;
        current.push(added);
        return;
      }
      const created = { id: token };
      current.push(created);
      current = created;
      continue;
    }
    if (!isPlainObject(current)) {
      throw new WorkbenchError({
        code: "INVALID_ARGUMENT",
        message: "草稿路径穿越到非对象节点",
        status: 400,
        details: { path },
      });
    }
    if (last) {
      current[token] = isPlainObject(value) ? clone(value) : value;
      return;
    }
    if (!isPlainObject(current[token]) && !Array.isArray(current[token])) current[token] = {};
    current = current[token];
  }
}

function threeWayMerge(base, local, remote) {
  if (deepEqual(local, base)) return clone(remote);
  if (deepEqual(remote, base)) return clone(local);
  if (isPlainObject(base) && isPlainObject(local) && isPlainObject(remote)) {
    const merged = {};
    const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
    for (const key of keys) {
      if (!(key in local)) {
        if (!(key in base)) merged[key] = clone(remote[key]);
        continue;
      }
      if (!(key in remote)) {
        if (!(key in base)) merged[key] = clone(local[key]);
        continue;
      }
      merged[key] = threeWayMerge(base[key], local[key], remote[key]);
    }
    return merged;
  }
  return clone(local);
}

function issueEntityID(path) {
  const tokens = parsePath(path);
  if (tokens.length >= 2 && (tokens[0] === "devices" || tokens[0] === "channels" || tokens[0] === "templates")) {
    return tokens[1];
  }
  return "";
}

function normalizeIssue(issue) {
  const input = issue || {};
  return {
    code: input.code || "INVALID",
    path: input.path || "",
    message: input.message || "",
    entity_id: input.entity_id || issueEntityID(input.path || ""),
  };
}

function hexPairs(hex) {
  const clean = String(hex || "").replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  return (clean.match(/.{1,2}/g) || []).join(" ");
}

function frameFunctionCode(hex, mode) {
  const clean = String(hex || "").replace(/[^0-9a-fA-F]/g, "");
  if (clean.length < 4) return 0;
  const offset = mode === "tcp" ? 14 : 2;
  const value = Number.parseInt(clean.slice(offset, offset + 2), 16);
  return Number.isFinite(value) ? value : 0;
}

function valueText(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function is64BitType(type) {
  return type === "int64" || type === "uint64";
}

/* -------------------------------------------------------------------------- */
/* Adapter                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Creates the EdgeLink Core HTTP adapter.
 * @param {{WorkbenchError?: Function, basePath?: string}} options
 */
export function createHttpAdapter(options = {}) {
  const ErrorClass = options.WorkbenchError || WorkbenchError;
  const basePath = options.basePath || defaultBasePath();
  const listeners = new Map();

  let activeCache = { at: 0, value: null };
  let snapshotCache = { at: 0, promise: null };
  let lastValidatedAt = null;
  let trend = [];
  let recentFrames = [];
  let ticker = null;
  let tickCount = 0;
  let framePollTimer = null;
  let framePollBusy = false;
  let framePrimed = false;
  let lastFrameSeq = 0;
  let capture = null;

  /* ------------------------------ events ------------------------------ */

  function listenerCount(event) {
    const set = listeners.get(String(event));
    return set ? set.size : 0;
  }

  function on(event, handler) {
    if (typeof handler !== "function") return () => {};
    const key = String(event);
    if (!listeners.has(key)) listeners.set(key, new Set());
    listeners.get(key).add(handler);
    if (key === "tick" || key === "health") ensureTicker();
    if (key === "frame") ensureFramePolling();
    return () => off(key, handler);
  }

  function off(event, handler) {
    const set = listeners.get(String(event));
    if (!set) return;
    set.delete(handler);
    if (!set.size) listeners.delete(String(event));
    if (!listenerCount("tick") && !listenerCount("health")) stopTicker();
    if (!listenerCount("frame")) stopFramePolling();
  }

  function emitEvent(event, payload) {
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

  function ensureTicker() {
    if (ticker) return;
    ticker = setInterval(() => {
      tickCount += 1;
      emitEvent("tick", { ts: Date.now(), tick: tickCount });
      if (tickCount % 5 === 0) {
        getHealth()
          .then((health) => emitEvent("health", health))
          .catch(() => {});
      }
    }, TICK_INTERVAL_MS);
  }

  function stopTicker() {
    if (!ticker) return;
    clearInterval(ticker);
    ticker = null;
  }

  /* ------------------------------ HTTP ------------------------------ */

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

  async function fetchAllPages(path, query) {
    const items = [];
    let cursor = "";
    for (let page = 0; page < 10; page += 1) {
      const payload = await request("GET", path, {
        query: Object.assign({}, query || {}, { limit: 1000 }, cursor ? { cursor } : {}),
      });
      items.push(...asArray(payload));
      if (!payload || payload.has_more !== true || !payload.next_cursor) break;
      cursor = payload.next_cursor;
    }
    return items;
  }

  function invalidateCaches() {
    activeCache = { at: 0, value: null };
    snapshotCache = { at: 0, promise: null };
  }

  async function fetchActive(force = false) {
    const now = Date.now();
    if (!force && activeCache.value && now - activeCache.at < ACTIVE_TTL_MS) return activeCache.value;
    const bundle = await request("GET", "/config/active");
    activeCache = { at: now, value: bundle };
    return bundle;
  }

  async function snapshot(force = false) {
    const now = Date.now();
    if (!force && snapshotCache.promise && now - snapshotCache.at < SNAPSHOT_TTL_MS) {
      return snapshotCache.promise;
    }
    snapshotCache.at = now;
    snapshotCache.promise = (async () => {
      const [active, status, metrics, points, health, faults] = await Promise.all([
        fetchActive(force),
        fetchAllPages("/devices/status"),
        request("GET", "/metrics"),
        fetchAllPages("/points"),
        request("GET", "/health"),
        fetchAllPages("/faults", { unresolved_only: true }),
      ]);
      return { active, status, metrics, points, health, faults };
    })();
    snapshotCache.promise.catch(() => {
      snapshotCache = { at: 0, promise: null };
    });
    return snapshotCache.promise;
  }

  function indexBy(items, key) {
    const map = new Map();
    for (const item of items || []) {
      const value = item && item[key];
      if (value !== undefined && value !== null) map.set(String(value), item);
    }
    return map;
  }

  function namesFromBundle(active) {
    const deviceNames = new Map();
    const channelNames = new Map();
    for (const device of (active && active.devices) || []) deviceNames.set(device.id, device.name || device.id);
    for (const channel of (active && active.channels) || []) channelNames.set(channel.id, channel.name || channel.id);
    return { deviceNames, channelNames };
  }

  /* ------------------------------ health/metrics ------------------------------ */

  function offlineHealth(message) {
    return {
      status: "offline",
      version: "",
      node_id: "unknown",
      active_revision: null,
      uptime_sec: 0,
      rss_mb: null,
      queue_depth: null,
      unresolved_faults: null,
      storage_degraded: false,
      history_degraded: false,
      disk_free_mb: null,
      disk_total_mb: null,
      api_addr: DEFAULT_API_ADDR,
      error: message || "EdgeLink Core is unreachable",
    };
  }

  async function getHealth() {
    try {
      const data = await snapshot();
      const core = data.health || {};
      const metrics = data.metrics || {};
      const active = data.active || {};
      return {
        status: core.status === "ok" ? "ok" : "degraded",
        version: core.version || "",
        node_id: (active.system && active.system.node_id) || "edgelink",
        active_revision: core.active_revision === undefined ? null : Number(core.active_revision),
        uptime_sec: asNumber(core.uptime_sec),
        rss_mb: metrics.rss_mb === undefined || metrics.rss_mb === null ? null : Number(metrics.rss_mb),
        queue_depth: asNumber(metrics.forward_backlog),
        unresolved_faults: (data.faults || []).length,
        storage_degraded: !!core.storage_degraded,
        history_degraded: !!metrics.storage_degraded,
        disk_free_mb: metrics.disk_free_mb === undefined || metrics.disk_free_mb === null
          ? null
          : Number(metrics.disk_free_mb),
        disk_total_mb: null,
        api_addr: DEFAULT_API_ADDR,
      };
    } catch (error) {
      // Direct browser calls fail with status 0; the Lua proxy reports a down
      // Core as 502 CORE_OFFLINE (and 503/504 for a busy or timing-out Core).
      const offline = error && (
        error.status === 0
        || error.code === "NETWORK_ERROR"
        || error.code === "CORE_OFFLINE"
        || (error.status >= 502 && error.status <= 504)
      );
      if (offline) return offlineHealth(error.message);
      throw error;
    }
  }

  function deviceHealth(device, status) {
    if (device && device.enabled === false) return "disabled";
    if (!status) return "probing";
    const state = String(status.status || "");
    if (state === "online" || state === "degraded" || state === "offline" || state === "probing") return state;
    if (status.online) return "online";
    return "offline";
  }

  function pointStats(points) {
    const counts = { good: 0, init: 0, bad_comm: 0, invalid: 0, stale: 0, paused: 0 };
    for (const point of points || []) {
      const quality = counts[point.quality] === undefined ? "init" : point.quality;
      counts[quality] += 1;
    }
    return counts;
  }

  function devicePoints(device, template, runtimePoints) {
    if (!device || !template) return [];
    const runtime = new Map();
    for (const point of runtimePoints || []) {
      if (point.device_id === device.id) runtime.set(point.point_id, point);
    }
    const tasks = new Map((template.tasks || []).map((task) => [task.id, task]));
    const build = (definition, virtual) => {
      const entry = runtime.get(definition.id) || {};
      const task = tasks.get(definition.task_id);
      const overrideHistory = device.overrides
        && device.overrides.point_history
        && device.overrides.point_history[definition.id];
      const result = {
        key: device.id + "." + definition.id,
        device_id: device.id,
        device_name: device.name,
        point_id: definition.id,
        name: definition.name,
        task_id: definition.task_id || "",
        task_name: task ? task.name : virtual ? "虚拟点" : "",
        task_mode: task ? task.mode : virtual ? "event" : "periodic",
        address: virtual ? null : definition.address,
        data_type: definition.data_type,
        byte_order: definition.byte_order || "ABCD",
        bit_offset: definition.bit_offset === undefined ? null : definition.bit_offset,
        scale: definition.scale === undefined ? 1 : definition.scale,
        offset: definition.offset === undefined ? 0 : definition.offset,
        formula: definition.formula || "",
        unit: definition.unit || "",
        min_valid: definition.min_valid === undefined ? null : definition.min_valid,
        max_valid: definition.max_valid === undefined ? null : definition.max_valid,
        stale_after_ms: definition.stale_after_ms === undefined ? null : definition.stale_after_ms,
        history: clone(overrideHistory || definition.history || { policy: "none" }),
        raw: entry.raw_value === undefined ? null : entry.raw_value,
        raw_str: entry.raw_value_str !== undefined && entry.raw_value_str !== null
          ? entry.raw_value_str
          : valueText(entry.raw_value),
        value: entry.eng_value === undefined ? null : entry.eng_value,
        value_str: entry.value_str !== undefined && entry.value_str !== null
          ? entry.value_str
          : valueText(entry.eng_value),
        quality: entry.quality || "init",
        sampled_at: toMs(entry.sampled_at),
        last_good_value: entry.last_good_value === undefined ? null : entry.last_good_value,
        last_good_str: entry.last_good_value_str !== undefined && entry.last_good_value_str !== null
          ? entry.last_good_value_str
          : valueText(entry.last_good_value),
        last_good_at: toMs(entry.last_good_at),
        is_64bit: is64BitType(definition.data_type),
        is_virtual: !!virtual,
        depends_on: virtual ? clone(definition.depends_on || []) : [],
        expression: virtual ? definition.expression || "" : "",
      };
      if (virtual) {
        result.source = definition.source || "expression";
        result.history = clone(definition.history || { policy: "none" });
      }
      return result;
    };
    const result = [];
    for (const point of template.points || []) result.push(build(point, false));
    for (const point of template.virtual_points || []) result.push(build(point, true));
    return result;
  }

  function findTemplate(active, device) {
    if (!active || !device) return null;
    const templates = (active.templates || []).filter((item) => item.id === device.template_id);
    if (!templates.length) return null;
    if (device.template_version !== undefined) {
      return templates.find((item) => item.version === device.template_version) || null;
    }
    return templates[0];
  }

  function buildDeviceSummary(active, device, channel, status, points) {
    const deviceRuntime = points.filter((point) => point.device_id === device.id);
    const quality = pointStats(deviceRuntime);
    let health = deviceHealth(device, status);
    const total = deviceRuntime.length;
    const successRate = total ? round1((quality.good / total) * 100) : health === "online" ? 100 : 0;
    return {
      id: device.id,
      name: device.name,
      enabled: device.enabled !== false,
      channel_id: device.channel_id,
      channel_name: channel ? channel.name : "",
      slave_id: device.slave_id,
      template_id: device.template_id,
      template_version: device.template_version,
      health,
      fail_count: status ? asNumber(status.consecutive_failures) : 0,
      point_count: total,
      bad_point_count: quality.bad_comm + quality.invalid + quality.stale,
      success_rate: successRate,
      last_success_at: status ? toMs(status.last_success_at) : null,
      last_error: health === "offline" ? "设备通信中断" : "",
    };
  }

  function buildChannelView(active, channel, statuses, metricsByChannel, points) {
    const channelStatus = statuses.get(channel.id) || null;
    const metrics = metricsByChannel.get(channel.id) || {};
    const devices = (active.devices || []).filter((device) => device.channel_id === channel.id);
    const summaries = devices.map((device) =>
      buildDeviceSummary(active, device, channel, statuses.get(device.id), points));
    const online = summaries.filter((item) => item.health !== "offline" && item.health !== "disabled").length;
    let status = "idle";
    if (channel.enabled === false) status = "disabled";
    else if (metrics.connected === true || (channelStatus && channelStatus.online)) status = "polling";
    else if (channelStatus) status = "backoff";
    const channelPoints = points.filter((point) => point.device_id && devices.some((d) => d.id === point.device_id));
    const quality = pointStats(channelPoints);
    const totalPoints = channelPoints.length;
    const successRate = totalPoints ? round1((quality.good / totalPoints) * 100) : status === "polling" ? 100 : 0;
    const transactions = asNumber(metrics.transactions);
    const stats = {
      total: transactions,
      ok: transactions,
      timeout: asNumber(metrics.timeouts),
      crc_err: asNumber(metrics.crc_errors),
      exception: 0,
      io_err: 0,
      min_ms: 0,
      avg_ms: 0,
      p95_ms: 0,
    };
    return {
      id: channel.id,
      name: channel.name,
      enabled: channel.enabled !== false,
      mode: channel.mode,
      serial: channel.serial || null,
      network: channel.network || null,
      timing: channel.timing || {},
      status,
      status_detail: status === "disabled"
        ? "通道已停用"
        : status === "polling"
          ? "轮询中 · " + online + " 台设备在线"
          : "等待连接 · " + online + " 台设备在线",
      device_count: devices.length,
      online_count: online,
      success_rate: successRate,
      p95_ms: 0,
      last_error: status === "backoff" ? "通道连接中断" : "",
      stats,
      devices: summaries,
    };
  }

  function buildTopology(data) {
    const active = data.active || {};
    const statuses = indexBy(data.status || [], "device_id");
    const channelStatuses = indexBy((data.status || []).filter((item) => item.entity_type === "channel"), "channel_id");
    for (const item of data.status || []) {
      if (item.entity_type === "device" && item.device_id) statuses.set(item.device_id, item);
      if (item.entity_type === "channel" && item.channel_id) channelStatuses.set(item.channel_id, item);
    }
    const metricsByChannel = indexBy((data.metrics && data.metrics.channels) || [], "channel_id");
    const points = data.points || [];
    const channels = (active.channels || []).map((channel) =>
      buildChannelView(active, channel, channelStatuses, metricsByChannel, points));
    const devices = [];
    for (const channel of channels) devices.push(...channel.devices);
    return {
      scenario: "normal",
      generated_at: Date.now(),
      revision: asNumber(active.revision),
      channels,
      devices,
      counts: {
        channels: channels.length,
        devices: devices.length,
        online_devices: devices.filter((item) => item.health === "online").length,
        degraded_devices: devices.filter((item) => item.health === "degraded").length,
        offline_devices: devices.filter((item) => item.health === "offline").length,
        disabled_devices: devices.filter((item) => item.health === "disabled").length,
        points: devices.reduce((sum, item) => sum + item.point_count, 0),
      },
    };
  }

  function buildMetrics(data) {
    const active = data.active || {};
    const core = data.metrics || {};
    const channels = core.channels || [];
    const points = data.points || [];
    const status = data.status || [];
    const quality = pointStats(points);
    const healthCounts = { online: 0, degraded: 0, offline: 0, probing: 0, disabled: 0 };
    const deviceStatuses = indexBy(status.filter((item) => item.entity_type === "device"), "device_id");
    for (const device of active.devices || []) {
      const health = deviceHealth(device, deviceStatuses.get(device.id));
      if (healthCounts[health] === undefined) healthCounts.probing += 1;
      else healthCounts[health] += 1;
    }
    let online = 0;
    let serial = 0;
    let network = 0;
    for (const channel of active.channels || []) {
      const metric = channels.find((item) => item.channel_id === channel.id);
      if (metric && metric.connected) online += 1;
      if (channel.mode === "rtu") serial += 1;
      else network += 1;
    }
    const targets = active.forward_targets || [];
    const enabledTargets = targets.filter((target) => target.enabled !== false);
    let txPerSec = 0;
    let timeouts = 0;
    let crcErrors = 0;
    for (const metric of channels) {
      txPerSec += asNumber(metric.transactions_per_sec);
      timeouts += asNumber(metric.timeouts);
      crcErrors += asNumber(metric.crc_errors);
    }
    const metrics = {
      tx_per_sec: round1(txPerSec),
      avg_latency_ms: averageLatency(),
      timeouts_total: timeouts,
      crc_errors_total: crcErrors,
      rss_mb: core.rss_mb === undefined || core.rss_mb === null ? null : Number(core.rss_mb),
      sqlite_mb: 0,
      disk_free_mb: core.disk_free_mb === undefined || core.disk_free_mb === null ? null : Number(core.disk_free_mb),
      disk_total_mb: null,
      queue_backlog: asNumber(core.forward_backlog),
      queue_bytes: 0,
      unresolved_faults: (data.faults || []).length,
      point_quality_counts: quality,
      device_health_counts: healthCounts,
      channel_online: {
        online,
        total: (active.channels || []).length,
        serial,
        network,
      },
      forward_ok: {
        ok: enabledTargets.length,
        total: targets.length,
      },
      forward_backlog: asNumber(core.forward_backlog),
      trend: [],
    };
    trend.push({
      ts: Date.now(),
      tx_per_sec: metrics.tx_per_sec,
      errors: metrics.timeouts_total + metrics.crc_errors_total,
      avg_latency_ms: metrics.avg_latency_ms,
    });
    if (trend.length > 60) trend = trend.slice(-60);
    metrics.trend = clone(trend);
    return metrics;
  }

  function averageLatency() {
    const successful = recentFrames.filter((frame) => frame.direction === "rx" && frame.result === "ok");
    if (!successful.length) return 0;
    const total = successful.reduce((sum, frame) => sum + asNumber(frame.duration_ms), 0);
    return round1(total / successful.length);
  }

  async function getMetrics() {
    try {
      const data = await snapshot();
      return buildMetrics(data);
    } catch (error) {
      throw error;
    }
  }

  /* ------------------------------ config ------------------------------ */

  async function getActive() {
    return fetchActive();
  }

  async function getDraft() {
    try {
      const view = await request("GET", "/config/draft");
      const config = view && view.config ? view.config : {};
      const base = asNumber(view && view.base_revision);
      return Object.assign({}, config, {
        base_revision: base,
        revision: base,
        updated_at: toMs(view && view.updated_at) || Date.now(),
      });
    } catch (error) {
      if (error && error.status === 404) {
        const active = await getActive();
        const revision = asNumber(active.revision);
        return Object.assign({}, active, {
          base_revision: revision,
          revision,
          updated_at: Date.now(),
        });
      }
      throw error;
    }
  }

  async function getStatus() {
    const [active, draft] = await Promise.all([getActive(), getDraft()]);
    const base = asNumber(draft.base_revision);
    const activeRevision = asNumber(active.revision);
    const paths = changedPaths(active, draft);
    return {
      dirty: paths.length > 0,
      changed_count: paths.length,
      changed_paths: paths,
      base_revision: base,
      active_revision: activeRevision,
      conflict: base !== activeRevision,
      updated_at: draft.updated_at || null,
      last_validated_at: lastValidatedAt,
    };
  }

  async function saveDraft(edits) {
    const active = await getActive();
    let explicitBase;
    let payload;
    if (isPlainObject(edits) && edits.config !== undefined && edits.base_revision !== undefined) {
      explicitBase = Number(edits.base_revision);
      payload = stripMeta(edits.config);
    } else if (isPlainObject(edits) && "_bundle" in edits && edits._bundle !== undefined) {
      explicitBase = edits.base_revision === undefined ? undefined : Number(edits.base_revision);
      payload = stripMeta(edits._bundle);
    } else {
      const draft = await getDraft();
      if (isPlainObject(edits) && edits.base_revision !== undefined) explicitBase = Number(edits.base_revision);
      payload = stripMeta(draft);
      if (Array.isArray(edits)) {
        for (const edit of edits) {
          if (!edit || typeof edit.path !== "string") {
            throw new ErrorClass({ code: "INVALID_ARGUMENT", message: "saveDraft 的 edits 必须包含 path", status: 400 });
          }
          applyPathEdit(payload, edit.path, edit.value);
        }
      } else if (isPlainObject(edits) && Array.isArray(edits.edits)) {
        for (const edit of edits.edits) {
          if (!edit || typeof edit.path !== "string") {
            throw new ErrorClass({ code: "INVALID_ARGUMENT", message: "saveDraft 的 edits 必须包含 path", status: 400 });
          }
          applyPathEdit(payload, edit.path, edit.value);
        }
      } else if (isPlainObject(edits) && typeof edits.path === "string") {
        applyPathEdit(payload, edits.path, edits.value);
      } else if (isPlainObject(edits) && (Array.isArray(edits.channels) || Array.isArray(edits.devices))) {
        payload = Object.assign(payload, stripMeta(edits));
      } else {
        throw new ErrorClass({
          code: "INVALID_ARGUMENT",
          message: "saveDraft 参数必须是 edits 数组或配置包对象",
          status: 400,
        });
      }
    }
    payload.schema_version = asNumber(payload.schema_version, 1);
    const baseRevision = explicitBase === undefined ? asNumber((await getDraft()).base_revision) : explicitBase;
    await request("PUT", "/config/draft", {
      body: { base_revision: baseRevision, config: payload },
    });
    lastValidatedAt = null;
    invalidateCaches();
    const status = await getStatus();
    emitEvent("draft", status);
    return status;
  }

  function updateDraft(path, value) {
    return saveDraft([{ path, value }]);
  }

  async function discardDraft() {
    const active = await getActive();
    const revision = asNumber(active.revision);
    await request("PUT", "/config/draft", {
      body: { base_revision: revision, config: stripMeta(active) },
    });
    lastValidatedAt = null;
    invalidateCaches();
    const status = await getStatus();
    emitEvent("draft", status);
    return status;
  }

  async function validateDraft() {
    const view = await request("POST", "/config/draft/validate", { body: {} });
    lastValidatedAt = Date.now();
    const result = {
      valid: !!(view && view.valid),
      errors: ((view && view.errors) || []).map(normalizeIssue),
      warnings: ((view && view.warnings) || []).map(normalizeIssue),
      checked_at: lastValidatedAt,
    };
    emitEvent("draft", await getStatus().catch(() => null));
    return result;
  }

  function labelForPath(path) {
    const token = parsePath(path).pop() || path;
    const labels = {
      name: "名称",
      enabled: "启用",
      slave_id: "从站地址",
      template_version: "模板版本",
      interval_ms: "采集周期",
      mode: "模式",
      host: "主机",
      port: "端口",
    };
    return labels[token] || token;
  }

  function buildDiffResult(plan, active, draft) {
    const before = stripMeta(active || {});
    const after = stripMeta(draft || {});
    const groups = [];
    const paths = [];
    const pushEntityGroup = (module, entityID, change) => {
      const beforeList = before[module] || [];
      const afterList = after[module] || [];
      const find = (list) => list.find((item) => String(item.id) === String(entityID));
      const beforeItem = find(beforeList);
      const afterItem = find(afterList);
      const entity = afterItem || beforeItem || { id: entityID };
      const fields = [];
      if (change === "modified" && beforeItem && afterItem) {
        const entityPaths = [];
        collectChanges(beforeItem, afterItem, module + "." + entityID, entityPaths);
        for (const path of entityPaths) {
          const leaf = parsePath(path).pop();
          fields.push({
            path,
            label: labelForPath(path),
            before: readPath(beforeItem, entityPaths.length ? path.split(".").slice(2) : []),
            after: readPath(afterItem, entityPaths.length ? path.split(".").slice(2) : []),
          });
        }
      }
      for (const field of fields) paths.push(field.path);
      if (!fields.length) paths.push(module + "." + entityID);
      groups.push({
        module,
        entity_id: entityID,
        entity_name: entity.name || entityID,
        change,
        fields,
      });
    };
    for (const id of (plan && plan.channels && plan.channels.added) || []) pushEntityGroup("channels", id, "added");
    for (const id of (plan && plan.channels && plan.channels.updated) || []) pushEntityGroup("channels", id, "modified");
    for (const id of (plan && plan.channels && plan.channels.removed) || []) pushEntityGroup("channels", id, "removed");
    for (const id of (plan && plan.devices && plan.devices.added) || []) pushEntityGroup("devices", id, "added");
    for (const id of (plan && plan.devices && plan.devices.updated) || []) pushEntityGroup("devices", id, "modified");
    for (const id of (plan && plan.devices && plan.devices.removed) || []) pushEntityGroup("devices", id, "removed");
    for (const id of (plan && plan.forward_targets && plan.forward_targets.added) || []) {
      pushEntityGroup("forward_targets", id, "added");
    }
    for (const id of (plan && plan.forward_targets && plan.forward_targets.updated) || []) {
      pushEntityGroup("forward_targets", id, "modified");
    }
    for (const id of (plan && plan.forward_targets && plan.forward_targets.removed) || []) {
      pushEntityGroup("forward_targets", id, "removed");
    }
    if (plan && plan.rules_changed) {
      groups.push({ module: "rules", entity_id: "", entity_name: "规则", change: "modified", fields: [] });
      paths.push("rules");
    }
    if (plan && plan.scripts_changed) {
      groups.push({ module: "scripts", entity_id: "", entity_name: "脚本", change: "modified", fields: [] });
      paths.push("scripts");
    }
    if (plan && plan.modbus_slave_changed) {
      groups.push({ module: "modbus_slave", entity_id: "", entity_name: "Modbus 从站", change: "modified", fields: [] });
      paths.push("modbus_slave");
    }
    const activeChannels = before.channels || [];
    const channelNames = new Map(activeChannels.map((channel) => [channel.id, channel.name || channel.id]));
    for (const channel of after.channels || []) channelNames.set(channel.id, channel.name || channel.id);
    const affectedIDs = new Set((plan && plan.affected_channels) || []);
    const channelsAffected = Array.from(affectedIDs).map((id) => ({
      id,
      name: channelNames.get(id) || id,
      reason: "配置变更需要重启该通道",
    }));
    const channelsUnaffected = activeChannels
      .filter((channel) => !affectedIDs.has(channel.id))
      .map((channel) => ({ id: channel.id, name: channel.name || channel.id }));
    return {
      changed_paths: Array.from(new Set(paths)).sort(),
      groups,
      channels_affected: channelsAffected,
      channels_unaffected: channelsUnaffected,
      summary: {
        added: groups.filter((group) => group.change === "added").length,
        removed: groups.filter((group) => group.change === "removed").length,
        modified: groups.filter((group) => group.change === "modified").length,
        hot_restart_channels: channelsAffected.length,
        hot_restart_channel_ids: Array.from(affectedIDs),
      },
      active_meta: { revision: asNumber(active && active.revision), exported_at: (active && active.exported_at) || null },
      draft_meta: { revision: asNumber(draft && draft.revision), exported_at: (draft && draft.exported_at) || null },
    };
  }

  function readPath(root, tokens) {
    let current = root;
    for (const token of tokens) {
      if (current === null || current === undefined) return null;
      current = current[token];
    }
    return current === undefined ? null : current;
  }

  async function diffDraft() {
    const [active, draft] = await Promise.all([getActive(), getDraft()]);
    try {
      const plan = await request("POST", "/config/draft/diff", { body: {} });
      return buildDiffResult(plan, active, draft);
    } catch (error) {
      if (error && error.status === 404) {
        return buildDiffResult({}, active, active);
      }
      throw error;
    }
  }

  function entityKeysFromPaths(paths) {
    const keys = new Set();
    for (const path of paths || []) {
      const tokens = parsePath(path);
      if (tokens.length >= 2) keys.add(tokens[0] + "." + tokens[1].split("@")[0]);
      else if (tokens.length === 1) keys.add(tokens[0]);
    }
    return Array.from(keys);
  }

  function normalizePublish(view, previousStatus) {
    return {
      revision: asNumber(view && view.revision),
      status: (view && view.status) || "active",
      comment: (view && view.comment) || "",
      published_at: Date.now(),
      apply_summary: {
        restarted_channels: ((view && view.apply_summary && view.apply_summary.restarted_channels) || []),
        updated_entities: previousStatus ? entityKeysFromPaths(previousStatus.changed_paths) : [],
        skipped: [],
        in_flight_controls_drained: false,
        in_flight_wait_ms: 0,
        in_flight_controls_remaining: 0,
      },
    };
  }

  async function publishDraft(comment) {
    const before = await getStatus().catch(() => null);
    try {
      const view = await request("POST", "/config/publish", { body: { comment: comment || "" } });
      invalidateCaches();
      lastValidatedAt = null;
      const result = normalizePublish(view, before);
      emitEvent("draft", await getStatus().catch(() => null));
      getHealth().then((health) => emitEvent("health", health)).catch(() => {});
      return result;
    } catch (error) {
      if (error && (error.status === 409 || error.code === "REVISION_CONFLICT")) {
        try {
          const status = await getStatus();
          error.details = {
            base_revision: status.base_revision,
            active_revision: status.active_revision,
            hint: "运行版本已变化，请刷新草稿后重新提交",
          };
        } catch {
          // Keep the original server error when status cannot be read.
        }
      }
      throw error;
    }
  }

  async function listRevisions() {
    const [payload, active] = await Promise.all([
      request("GET", "/config/revisions", { query: { limit: 100 } }),
      getActive().catch(() => null),
    ]);
    const items = asArray(payload).map((item) => ({
      revision: asNumber(item.revision),
      schema_version: asNumber(item.schema_version, 1),
      status: item.status || "",
      comment: item.comment || "",
      created_at: toMs(item.created_at),
      is_active: item.status === "active",
    }));
    const activeRevision = active ? asNumber(active.revision) : items.find((item) => item.is_active)?.revision;
    return { active_revision: activeRevision, items };
  }

  async function getRevision(revision) {
    const record = await request("GET", "/config/revisions/" + encodeURIComponent(String(revision)));
    const created = toMs(record.created_at);
    return {
      revision: asNumber(record.revision),
      schema_version: asNumber(record.schema_version, 1),
      status: record.status || "",
      comment: record.comment || "",
      created_at: created,
      published_at: created,
      payload: record.payload || {},
    };
  }

  async function rollbackRevision(revision) {
    const view = await request("POST", "/config/rollback/" + encodeURIComponent(String(revision)), { body: {} });
    invalidateCaches();
    lastValidatedAt = null;
    const result = normalizePublish(view, null);
    result.apply_summary.updated_entities = ["config.rollback"];
    emitEvent("draft", await getStatus().catch(() => null));
    getHealth().then((health) => emitEvent("health", health)).catch(() => {});
    return result;
  }

  async function resolveConflict(mode) {
    const normalized = String(mode || "").toLowerCase();
    if (normalized === "discard") return discardDraft();
    if (normalized !== "merge") {
      throw new ErrorClass({ code: "INVALID_ARGUMENT", message: "resolveConflict 仅支持 merge 或 discard", status: 400 });
    }
    const [status, active, draft] = await Promise.all([getStatus(), getActive(), getDraft()]);
    if (status.base_revision === status.active_revision) return status;
    let basePayload = {};
    try {
      const record = await getRevision(status.base_revision);
      basePayload = stripMeta(record.payload);
    } catch {
      basePayload = {};
    }
    const merged = threeWayMerge(basePayload, stripMeta(draft), stripMeta(active));
    merged.schema_version = asNumber(merged.schema_version, 1);
    await request("PUT", "/config/draft", {
      body: { base_revision: asNumber(active.revision), config: merged },
    });
    invalidateCaches();
    const next = await getStatus();
    emitEvent("draft", next);
    return next;
  }

  /* ------------------------------ devices ------------------------------ */

  async function getTopologySnapshot() {
    return buildTopology(await snapshot());
  }

  async function getChannelDetail(channelId) {
    const data = await snapshot();
    const channel = (data.active.channels || []).find((item) => item.id === channelId);
    if (!channel) {
      throw new ErrorClass({ code: "NOT_FOUND", message: "通道不存在：" + channelId, status: 404, details: { channel_id: channelId } });
    }
    const statuses = indexBy((data.status || []).filter((item) => item.entity_type === "channel"), "channel_id");
    const metricsByChannel = indexBy((data.metrics && data.metrics.channels) || [], "channel_id");
    return buildChannelView(data.active, channel, statuses, metricsByChannel, data.points || []);
  }

  async function getDeviceDetail(deviceId) {
    const data = await snapshot();
    const active = data.active || {};
    const device = (active.devices || []).find((item) => item.id === deviceId);
    if (!device) {
      throw new ErrorClass({ code: "NOT_FOUND", message: "设备不存在：" + deviceId, status: 404, details: { device_id: deviceId } });
    }
    const channel = (active.channels || []).find((item) => item.id === device.channel_id) || null;
    const template = findTemplate(active, device);
    const status = (data.status || []).find((item) => item.entity_type === "device" && item.device_id === deviceId) || null;
    const points = devicePoints(device, template, data.points || []);
    const tasks = [];
    if (template) {
      for (const task of template.tasks || []) {
        const override = device.overrides
          && device.overrides.task_intervals_ms
          && device.overrides.task_intervals_ms[task.id];
        tasks.push({
          id: task.id,
          name: task.name,
          mode: task.mode,
          function_code: task.function_code,
          start_address: task.start_address,
          quantity: task.quantity,
          interval_ms: task.interval_ms,
          effective_interval_ms: override === undefined ? task.interval_ms : override,
          enabled: task.enabled !== false,
          priority: task.priority || "normal",
          last_duration_ms: 0,
          last_status: "idle",
          last_run_at: null,
          last_error: "",
        });
      }
    }
    const controls = [];
    if (template) {
      for (const control of template.control_templates || []) {
        const preconditions = (control.preconditions || []).map((precondition) => {
          const pointID = String(precondition.point || "").split(".").pop();
          const point = points.find((item) => item.point_id === pointID);
          return {
            point: precondition.point,
            point_name: point ? point.name : precondition.point,
            op: precondition.op,
            value: precondition.value,
            require_good_quality: precondition.require_good_quality !== false,
            satisfied: compareValue(point ? point.value : null, precondition.op, precondition.value),
            actual: point ? point.value : null,
            quality: point ? point.quality : "init",
          };
        });
        controls.push({
          id: control.id,
          name: control.name,
          description: control.description || "",
          params: clone(control.params || []),
          show_as_query: control.show_as_query === true,
          preconditions,
          steps: (control.steps || []).map(controlStep),
          cleanup_steps: (control.cleanup_steps || []).map(controlStep),
        });
      }
    }
    const summary = buildDeviceSummary(active, device, channel, status, points);
    return {
      id: device.id,
      name: device.name,
      enabled: device.enabled !== false,
      channel_id: device.channel_id,
      channel_name: channel ? channel.name : "",
      channel_mode: channel ? channel.mode : "",
      slave_id: device.slave_id,
      template_id: device.template_id,
      template_version: device.template_version,
      health: summary.health,
      fail_count: summary.fail_count,
      last_success_at: summary.last_success_at,
      success_rate: summary.success_rate,
      last_error: summary.last_error,
      overrides: clone(device.overrides || { task_intervals_ms: {}, params: {} }),
      points,
      tasks,
      controls,
    };
  }

  function controlStep(step) {
    let summary = "";
    if (step.type === "modbus_write") {
      summary = "写 FC" + String(step.function_code).padStart(2, "0") + " @ " + step.address + " = " + step.value_expr;
    } else if (step.type === "delay") {
      summary = "等待 " + step.delay_ms + "ms";
    } else if (step.type === "modbus_read") {
      summary = "读取 " + step.quantity + " 个寄存器 · FC" + String(step.function_code).padStart(2, "0") + " @ " + step.address;
    } else if (step.type === "read_back") {
      summary = "读回 FC" + String(step.function_code).padStart(2, "0") + " @ " + step.address;
    } else if (step.type === "check_point") {
      summary = "检查 " + step.point + " " + step.op + " " + step.value;
    }
    return Object.assign({}, clone(step), { id: step.id, type: step.type, summary });
  }

  function compareValue(actual, op, expected) {
    const left = Number(actual);
    const right = Number(expected);
    if (!Number.isFinite(left) || !Number.isFinite(right)) return String(actual) === String(expected);
    switch (op) {
      case "eq": return left === right;
      case "ne": return left !== right;
      case "gt": return left > right;
      case "gte": return left >= right;
      case "lt": return left < right;
      case "lte": return left <= right;
      default: return false;
    }
  }

  async function getDevicePoints(deviceId, filter) {
    const data = await snapshot();
    const active = data.active || {};
    const device = (active.devices || []).find((item) => item.id === deviceId);
    if (!device) {
      throw new ErrorClass({ code: "NOT_FOUND", message: "设备不存在：" + deviceId, status: 404, details: { device_id: deviceId } });
    }
    const template = findTemplate(active, device);
    if (!template) return [];
    let points = devicePoints(device, template, data.points || []);
    const normalized = typeof filter === "string" ? { quality: filter } : filter || {};
    if (normalized.include_virtual === false || normalized.virtual === false) {
      points = points.filter((point) => !point.is_virtual);
    }
    if (normalized.only_virtual) points = points.filter((point) => point.is_virtual);
    if (normalized.task_id) points = points.filter((point) => point.task_id === normalized.task_id);
    const quality = normalized.quality;
    if (quality && quality !== "all") {
      if (quality === "abnormal" || quality === "bad") points = points.filter((point) => point.quality !== "good");
      else points = points.filter((point) => point.quality === quality);
    }
    if (normalized.q) {
      const q = String(normalized.q).toLowerCase();
      points = points.filter((point) =>
        String(point.name).toLowerCase().includes(q)
        || String(point.point_id).toLowerCase().includes(q)
        || String(point.key).toLowerCase().includes(q));
    }
    if (Number.isFinite(Number(normalized.limit)) && Number(normalized.limit) > 0) {
      points = points.slice(0, Math.trunc(Number(normalized.limit)));
    }
    return points;
  }

  /* ------------------------------ diagnostics ------------------------------ */

  async function fetchFramesNormalized() {
    const [data, frames] = await Promise.all([
      snapshot(),
      request("GET", "/diagnostics/frames", { query: { limit: 1000 } }),
    ]);
    const active = data.active || {};
    const { deviceNames, channelNames } = namesFromBundle(active);
    const deviceSlave = new Map((active.devices || []).map((device) => [device.id, device.slave_id]));
    const items = asArray(frames).map((frame) => {
      const mode = frame.mode || "";
      const taskID = frame.task_id || "";
      let source = "poll";
      if (taskID.includes("manual")) source = "manual";
      else if (taskID.includes("control")) source = "control";
      else if (taskID.includes("probe")) source = "probe";
      return {
        seq: asNumber(frame.seq),
        ts: toMs(frame.timestamp) || Date.now(),
        direction: frame.direction,
        channel_id: frame.channel_id,
        channel_name: channelNames.get(frame.channel_id) || frame.channel_id,
        mode,
        device_id: frame.device_id,
        device_name: deviceNames.get(frame.device_id) || frame.device_id,
        slave_id: asNumber(deviceSlave.get(frame.device_id)),
        source,
        fc: frameFunctionCode(frame.hex, mode),
        hex: hexPairs(frame.hex),
        duration_ms: asNumber(frame.duration_ms),
        result: frame.result,
        error_msg: frame.error_msg || "",
      };
    });
    items.sort((left, right) => left.seq - right.seq);
    recentFrames = items.slice(-200);
    return items;
  }

  function filterFrames(frames, filter) {
    const normalized = typeof filter === "string" ? { q: filter } : filter || {};
    const channelId = normalized.channel_id || normalized.channelId || normalized.channel;
    const deviceId = normalized.device_id || normalized.deviceId || normalized.device;
    const direction = normalized.direction;
    const result = normalized.result;
    const source = normalized.source;
    const functionCode = normalized.fc || normalized.function_code || normalized.functionCode;
    let output = frames;
    if (channelId && channelId !== "all") output = output.filter((frame) => frame.channel_id === channelId);
    if (deviceId && deviceId !== "all") output = output.filter((frame) => frame.device_id === deviceId);
    if (direction && direction !== "all") output = output.filter((frame) => frame.direction === direction);
    if (result && result !== "all") output = output.filter((frame) => frame.result === result);
    if (source && source !== "all") output = output.filter((frame) => frame.source === source);
    if (functionCode !== undefined && functionCode !== null && functionCode !== "" && functionCode !== "all") {
      output = output.filter((frame) => Number(frame.fc) === Number(functionCode));
    }
    if (normalized.q) {
      const q = String(normalized.q).toLowerCase();
      output = output.filter((frame) =>
        String(frame.hex).toLowerCase().includes(q)
        || String(frame.device_id).toLowerCase().includes(q)
        || String(frame.device_name).toLowerCase().includes(q)
        || String(frame.error_msg).toLowerCase().includes(q));
    }
    if (normalized.seq_gt !== undefined) output = output.filter((frame) => frame.seq > Number(normalized.seq_gt));
    const limit = Number(normalized.limit);
    if (Number.isFinite(limit) && limit > 0 && output.length > limit) output = output.slice(-Math.trunc(limit));
    return output;
  }

  async function listFrames(filter) {
    const frames = await fetchFramesNormalized();
    return filterFrames(frames, filter);
  }

  async function getChannelStats() {
    const data = await snapshot();
    const active = data.active || {};
    const statuses = indexBy((data.status || []).filter((item) => item.entity_type === "channel"), "channel_id");
    const metricsByChannel = indexBy((data.metrics && data.metrics.channels) || [], "channel_id");
    const points = data.points || [];
    return (active.channels || []).map((channel) => {
      const view = buildChannelView(active, channel, statuses, metricsByChannel, points);
      const stats = {
        total: view.stats.total,
        ok: view.stats.ok,
        timeout: view.stats.timeout,
        crc_err: view.stats.crc_err,
        exception: view.stats.exception,
        io_err: view.stats.io_err,
        min_ms: view.stats.min_ms,
        avg_ms: view.stats.avg_ms,
        p95_ms: view.stats.p95_ms,
      };
      return Object.assign(
        {
          id: channel.id,
          channel_id: channel.id,
          channel_name: channel.name,
          mode: channel.mode,
          status: view.status,
          device_count: view.device_count,
          online_count: view.online_count,
          success_rate: view.success_rate,
        },
        stats,
        { stats },
      );
    });
  }

  async function pollFrames() {
    if (framePollBusy || !listenerCount("frame")) return;
    framePollBusy = true;
    try {
      const frames = await fetchFramesNormalized();
      const latest = frames.length ? frames[frames.length - 1].seq : 0;
      if (!framePrimed) {
        framePrimed = true;
        lastFrameSeq = latest;
        return;
      }
      if (latest < lastFrameSeq) {
        // Core restarted and seq reset; prime again without replaying history.
        framePrimed = false;
        lastFrameSeq = latest;
        return;
      }
      const fresh = frames.filter((frame) => frame.seq > lastFrameSeq);
      lastFrameSeq = Math.max(lastFrameSeq, latest);
      for (const frame of fresh) emitEvent("frame", frame);
    } catch {
      // The shell health poll surfaces Core outages; keep polling silently.
    } finally {
      framePollBusy = false;
    }
  }

  function ensureFramePolling() {
    if (framePollTimer) return;
    framePollTimer = setInterval(pollFrames, FRAME_POLL_INTERVAL_MS);
    void pollFrames();
  }

  function stopFramePolling() {
    if (!framePollTimer) return;
    clearInterval(framePollTimer);
    framePollTimer = null;
  }

  function subscribeFrames(filter, onFrame) {
    if (typeof onFrame !== "function") return () => {};
    const normalized = typeof filter === "string" ? { q: filter } : filter || {};
    return on("frame", (frame) => {
      if (!frame) return;
      const matched = filterFrames([frame], normalized);
      if (!matched.length) return;
      try {
        onFrame(clone(frame));
      } catch (error) {
        if (typeof console !== "undefined" && console.warn) {
          console.warn("[http-adapter] frame 回调失败：" + (error && error.message ? error.message : error));
        }
      }
    });
  }

  async function sendManualTx(body) {
    const requestBody = body || {};
    const result = await request("POST", "/diagnostics/manual-tx", {
      body: {
        channel_id: requestBody.channelId || requestBody.channel_id || requestBody.channel,
        device_id: requestBody.deviceId || requestBody.device_id,
        slave_id: requestBody.slaveId === undefined ? requestBody.slave_id : requestBody.slaveId,
        function_code: requestBody.functionCode === undefined ? requestBody.function_code : requestBody.functionCode,
        address: requestBody.address,
        quantity: requestBody.quantity,
        data_hex: requestBody.dataHex || requestBody.data_hex,
      },
    });
    const seq = Date.now();
    const active = await getActive().catch(() => ({}));
    const { deviceNames, channelNames } = namesFromBundle(active);
    const frame = (direction, hex, duration) => ({
      seq: seq + (direction === "rx" ? 1 : 0),
      ts: Date.now(),
      direction,
      channel_id: requestBody.channelId || requestBody.channel_id || requestBody.channel,
      channel_name: channelNames.get(requestBody.channelId || requestBody.channel_id || requestBody.channel) || "",
      mode: "tcp",
      device_id: requestBody.deviceId || requestBody.device_id || "",
      device_name: deviceNames.get(requestBody.deviceId || requestBody.device_id) || "",
      slave_id: asNumber(result.slave_id),
      source: "manual",
      fc: asNumber(result.function_code),
      hex: hexPairs(hex),
      duration_ms: asNumber(duration),
      result: result.exception_code ? "exception" : "ok",
      error_msg: result.exception_code ? "exception " + result.exception_code : "",
    });
    const tx = frame("tx", result.raw_tx_hex, result.duration_ms);
    const rx = frame("rx", result.raw_rx_hex, result.duration_ms);
    emitEvent("frame", tx);
    emitEvent("frame", rx);
    return { tx, rx };
  }

  function normalizeCapture(input, active, status) {
    const started = input && input.started_at ? input.started_at : (active ? capture.started_at : null);
    const now = Date.now();
    const maxDuration = input && input.max_duration_sec ? Number(input.max_duration_sec) : (capture ? capture.max_duration_sec : 300);
    const maxSize = input && input.max_size_mb ? Number(input.max_size_mb) : (capture ? capture.max_size_mb : 10);
    const elapsed = started ? Math.max(0, (now - started) / 1000) : 0;
    return {
      active: !!active,
      status: status || (active ? "capturing" : "idle"),
      started_at: started,
      max_duration_sec: maxDuration,
      max_size_mb: maxSize,
      elapsed_sec: elapsed,
      bytes: capture ? capture.bytes || 0 : 0,
      frames: capture ? capture.frames || 0 : 0,
      remaining_sec: Math.max(0, maxDuration - elapsed),
      stop_reason: capture ? capture.stop_reason || "" : "",
    };
  }

  async function startCapture(options) {
    const opts = options || {};
    const result = await request("POST", "/diagnostics/capture/start", {
      body: {
        max_duration_sec: opts.maxDurationSec === undefined ? opts.max_duration_sec : opts.maxDurationSec,
        max_size_mb: opts.maxSizeMb === undefined ? opts.max_size_mb : opts.maxSizeMb,
      },
    });
    capture = {
      started_at: Date.now(),
      max_duration_sec: opts.maxDurationSec || opts.max_duration_sec || 300,
      max_size_mb: opts.maxSizeMb || opts.max_size_mb || 10,
      bytes: 0,
      frames: 0,
      stop_reason: "",
    };
    return normalizeCapture(result, true, "capturing");
  }

  async function stopCapture() {
    const result = await request("POST", "/diagnostics/capture/stop", { body: {} });
    if (capture) capture.stop_reason = "manual";
    const status = normalizeCapture(result, false, "stopped");
    capture = null;
    return status;
  }

  function getCaptureStatus() {
    return Promise.resolve(normalizeCapture(null, !!capture, capture ? "capturing" : "idle"));
  }

  /* ------------------------------ system/other ------------------------------ */

  async function getSettings() {
    const data = await snapshot();
    const system = (data.active && data.active.system) || {};
    return {
      node_id: system.node_id || "",
      history_retention_days: asNumber(system.history_retention_days),
      history_max_mb: asNumber(system.history_max_mb),
      forward_queue_max_mb: asNumber(system.forward_queue_max_mb),
      diag_ring_capacity: asNumber(system.diag_ring_capacity, 2000),
      api_addr: DEFAULT_API_ADDR,
      version: (data.health && data.health.version) || "",
      service_status: (data.health && data.health.status) || "unknown",
    };
  }

  async function listFaults(filter) {
    const input = filter || {};
    const [fetched, data] = await Promise.all([
      request("GET", "/faults", {
        query: {
          entity_type: input.entity_type,
          entity_id: input.entity_id,
          unresolved_only: input.unresolved_only,
          limit: 1000,
        },
      }),
      snapshot(),
    ]);
    const { deviceNames, channelNames } = namesFromBundle(data.active || {});
    let items = asArray(fetched).map((item) => ({
      id: String(item.id || ""),
      ts_ms: asNumber(item.ts_ms),
      entity_type: item.entity_type,
      entity_id: item.entity_id,
      entity_name: item.entity_type === "device"
        ? deviceNames.get(item.entity_id) || item.entity_id
        : item.entity_type === "channel"
          ? channelNames.get(item.entity_id) || item.entity_id
          : item.entity_id,
      event_type: item.event_type,
      severity: item.severity || "warning",
      message: item.message || "",
      resolved_at: item.resolved_at ? toMs(item.resolved_at) : null,
    }));
    if (input.severity && input.severity !== "all") {
      items = items.filter((item) => item.severity === input.severity);
    }
    if (input.event_type) items = items.filter((item) => item.event_type === input.event_type);
    if (input.resolved === false) items = items.filter((item) => item.resolved_at === null);
    if (input.resolved === true) items = items.filter((item) => item.resolved_at !== null);
    if (input.q) {
      const q = String(input.q).toLowerCase();
      items = items.filter((item) =>
        String(item.message).toLowerCase().includes(q)
        || String(item.entity_name).toLowerCase().includes(q));
    }
    items.sort((left, right) => right.ts_ms - left.ts_ms);
    if (Number(input.limit) > 0) items = items.slice(0, Number(input.limit));
    return items;
  }

  async function listControlAudits(filter) {
    const input = filter || {};
    const [fetched, data] = await Promise.all([
      request("GET", "/controls", {
        query: {
          device_id: input.device_id || input.deviceId,
          control_template_id: input.control_template_id,
          status: input.status,
          limit: input.control_template_id && input.limit === 1 && !input.q ? 1 : 1000,
        },
      }),
      snapshot(),
    ]);
    const { deviceNames } = namesFromBundle(data.active || {});
    let items = asArray(fetched).map((item) => normalizeControlRecord(item, deviceNames));
    if (input.q) {
      const q = String(input.q).toLowerCase();
      items = items.filter((item) =>
        String(item.exec_id).includes(q)
        || String(item.device_name).toLowerCase().includes(q));
    }
    items.sort((left, right) => (right.created_at || 0) - (left.created_at || 0));
    if (Number(input.limit) > 0) items = items.slice(0, Number(input.limit));
    return items;
  }

  async function getStorageQuota() {
    const data = await snapshot();
    const system = (data.active && data.active.system) || {};
    return {
      history_used_mb: 0,
      history_max_mb: asNumber(system.history_max_mb),
      queue_used_mb: 0,
      queue_max_mb: asNumber(system.forward_queue_max_mb),
      sqlite_mb: 0,
      disk_free_mb: (data.metrics && data.metrics.disk_free_mb) || null,
      disk_total_mb: null,
      retention_days: asNumber(system.history_retention_days),
      wal_window_ms: 0,
      history_degraded: !!(data.metrics && data.metrics.storage_degraded),
    };
  }

  function listTemplates() {
    return getActive().then((active) => (active.templates || []).map((template) => {
      const refs = (active.devices || []).filter(
        (device) => device.template_id === template.id && device.template_version === template.version,
      );
      return {
        id: template.id,
        version: template.version,
        key: template.id + "@" + template.version,
        name: template.name,
        description: template.description || "",
        task_count: (template.tasks || []).length,
        point_count: (template.points || []).length,
        virtual_point_count: (template.virtual_points || []).length,
        control_count: (template.control_templates || []).length,
        rule_count: (template.rules || []).length,
        script_count: (template.scripts || []).length,
        device_count: refs.length,
        device_ids: refs.map((device) => device.id),
        referenced: refs.length > 0,
      };
    }));
  }

  function listRules(filter) {
    return getActive().then((active) => {
      let rules = active.rules || [];
      if (filter && filter.enabled === true) rules = rules.filter((rule) => rule.enabled !== false);
      return clone(rules);
    });
  }

  function listScripts() {
    return getActive().then((active) => clone(active.scripts || []));
  }

  function getSlaveConfig() {
    return getActive().then((active) => {
      const slave = active.modbus_slave || {};
      return {
        enabled: !!slave.enabled,
        listening: !!slave.enabled,
        listen_addr: slave.listen_addr || "",
        unit_id: slave.unit_id,
        status_base_address: slave.status_base_address,
        mappings: clone(slave.mappings || []),
      };
    });
  }

  function listTargets() {
    return getActive().then((active) => (active.forward_targets || []).map((target) => ({
      id: target.id,
      name: target.name,
      enabled: target.enabled !== false,
      type: target.type,
      status: target.enabled === false ? "disabled" : "connected",
      trigger: clone(target.trigger || {}),
      points: clone(target.points || []),
      format: target.format,
      transform_script_id: target.transform_script_id || "",
      queue: {
        depth: 0,
        bytes: 0,
        max_items: target.queue ? target.queue.max_items : 0,
        max_bytes: target.queue ? target.queue.max_bytes : 0,
      },
      last_error: "",
      samples: [],
    })));
  }

  function normalizeControlRecord(record, deviceNames) {
    return {
      exec_id: record.exec_id,
      idempotency_key: record.idempotency_key,
      device_id: record.device_id,
      device_name: deviceNames.get(record.device_id) || record.device_id,
      control_template_id: record.control_template_id,
      control_name: record.control_template_id,
      source: record.source,
      status: record.status,
      error_code: record.error_code || "",
      error_message: record.error_message || "",
      params: record.params_json || record.params || {},
      created_at: toMs(record.created_at),
      finished_at: toMs(record.finished_at),
      steps: (record.steps || []).map((step) => {
        const copy = clone(step);
        copy.step_id = step.id || step.step_id;
        copy.started_at = toMs(step.started_at);
        copy.finished_at = toMs(step.finished_at);
        return copy;
      }),
      cleanup_error: record.cleanup_error || "",
    };
  }

  async function controlRecord(record) {
    const active = await getActive().catch(() => ({}));
    return normalizeControlRecord(record, namesFromBundle(active).deviceNames);
  }

  /* ------------------------------ domains ------------------------------ */

  const system = {
    getHealth,
    getMetrics,
    getSettings,
    updateSettings: async (patch) => {
      const edits = Object.keys(patch || {}).map((key) => ({
        path: "system." + key,
        value: patch[key],
      }));
      if (edits.length === 0) return getSettings();
      await saveDraft(edits);
      return getSettings();
    },
    controlService: notImplemented("system.controlService"),
    setScenario: notImplemented("system.setScenario"),
    getScenario: async () => "normal",
    simulateBaselineConflict: notImplemented("system.simulateBaselineConflict"),
    getLogTail: async () => [],
  };

  const configDomain = {
    getActive,
    getDraft,
    getStatus,
    saveDraft,
    updateDraft,
    discardDraft,
    validateDraft,
    diffDraft,
    publishDraft,
    listRevisions,
    getRevision,
    rollbackRevision,
    exportBundle: async (redact) => {
      const shouldRedact = redact === undefined ? true : !!redact;
      const payload = await request("GET", "/config/export", {
        query: { redact_secrets: shouldRedact },
      });
      if (payload && typeof payload.json === "string") return payload;
      return { json: JSON.stringify(payload, null, 2), redacted: shouldRedact };
    },
    importBundle: async (textOrObject) => {
      await request("POST", "/config/import", {
        body: typeof textOrObject === "string" ? { json: textOrObject } : textOrObject,
      });
      invalidateCaches();
      const status = await getStatus();
      emitEvent("draft", status);
      return status;
    },
    resolveConflict,
    simulateBaselineConflict: notImplemented("config.simulateBaselineConflict"),
  };

  const devices = {
    getTopologySnapshot,
    getChannelDetail,
    getDeviceDetail,
    getDevicePoints,
    triggerProbe: notImplemented("devices.triggerProbe"),
    executeControl: async (requestBody) => {
      const record = await request("POST", "/controls/execute", {
        body: {
          device_id: requestBody.deviceId || requestBody.device_id,
          control_template_id: requestBody.controlTemplateId || requestBody.control_template_id,
          params: requestBody.params || {},
          idempotency_key: requestBody.idempotencyKey || requestBody.idempotency_key,
        },
      });
      if (record && record.exec_id && record.status) {
        const full = await request("GET", "/controls/" + encodeURIComponent(String(record.exec_id))).catch(() => record);
        return controlRecord(full);
      }
      return controlRecord({
        device_id: requestBody.deviceId || requestBody.device_id,
        control_template_id: requestBody.controlTemplateId || requestBody.control_template_id,
        params: requestBody.params || {},
        ...record,
      });
    },
    getControlStatus: async (execId) => {
      const record = await request("GET", "/controls/" + encodeURIComponent(String(execId)));
      return controlRecord(record);
    },
  };

  const templates = {
    listTemplates,
    getTemplate: async (templateId, version) => {
      const active = await getActive();
      let id = templateId;
      let ver = version;
      if (isPlainObject(templateId)) {
        id = templateId.id;
        ver = templateId.version;
      }
      const found = (active.templates || []).find(
        (item) => item.id === id && (ver === undefined || ver === null || item.version === ver),
      );
      if (!found) {
        throw new ErrorClass({ code: "NOT_FOUND", message: "模板不存在：" + id, status: 404, details: { id, version: ver } });
      }
      return clone(found);
    },
    createTemplate: notImplemented("templates.createTemplate"),
    duplicateTemplate: notImplemented("templates.duplicateTemplate"),
    importTemplate: notImplemented("templates.importTemplate"),
    saveTemplate: notImplemented("templates.saveTemplate"),
    validateTemplate: notImplemented("templates.validateTemplate"),
    decodePreview: async (hex, rule) => decodePreview(hex, rule),
  };

  const diagnostics = {
    listFrames,
    getChannelStats,
    clearFrames: notImplemented("diagnostics.clearFrames"),
    sendManualTx,
    startCapture,
    stopCapture,
    getCaptureStatus,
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
    listFaults,
    listControlAudits,
    getControlAudit: async (execId) => {
      const record = await request("GET", "/controls/" + encodeURIComponent(String(execId)));
      return controlRecord(record);
    },
    getStorageQuota,
  };

  const forwarding = {
    listTargets,
    getTarget: async (targetId) => {
      const targets = await listTargets();
      const found = targets.find((item) => item.id === targetId);
      if (!found) {
        throw new ErrorClass({ code: "NOT_FOUND", message: "转发目标不存在：" + targetId, status: 404 });
      }
      return found;
    },
    reconnect: notImplemented("forwarding.reconnect"),
    clearQueue: notImplemented("forwarding.clearQueue"),
    getQueueSamples: async () => [],
    updateTarget: notImplemented("forwarding.updateTarget"),
  };

  const slave = {
    getConfig: getSlaveConfig,
    updateConfig: notImplemented("slave.updateConfig"),
    validateMappings: notImplemented("slave.validateMappings"),
    loadValidationDemo: notImplemented("slave.loadValidationDemo"),
  };

  const rules = {
    listRules,
    updateRule: notImplemented("rules.updateRule"),
    listScripts,
  };

  return {
    kind: "http",
    system,
    config: configDomain,
    devices,
    templates,
    diagnostics,
    data,
    forwarding,
    slave,
    rules,
    on,
    off,
    emit: emitEvent,
  };
}

/* -------------------------------------------------------------------------- */
/* Shared helpers                                                             */
/* -------------------------------------------------------------------------- */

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

export default createHttpAdapter;
