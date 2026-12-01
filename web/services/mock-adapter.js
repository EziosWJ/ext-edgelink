/**
 * EdgeLink 工作台 Mock 适配器（第一阶段验收/演示路径）。
 *
 * 以 mock-seed.js 的 state（config/service/runtime 三段）为底座：
 * - 每秒推进一次运行态（测点、任务、转发、控制步骤、报文、抓包、指标）；
 * - 内置可重建草稿引擎：点分路径编辑、全量校验、Diff、发布、回滚与 409 冲突；
 * - 所有方法返回 Promise（10–60ms 模拟网络延迟），所有返回值均为深拷贝；
 * - 事件：tick / frame / scenario / draft / health / control，自建 emitter 转发。
 *
 * 该文件不依赖浏览器 API（定时器在 Node 下会 unref），可被 data-client.js 直接导入。
 */

import { SCENARIOS, SCENARIO_IDS, createSeed } from "./mock-seed.js";
import {
  crc16Modbus,
  decodeRegisterData,
  deepClone,
  fmtHex,
  maskSecret,
  sameJSON,
  topoSortVirtualPoints,
} from "../format.js";

export { SCENARIOS, SCENARIO_IDS };

/* -------------------------------------------------------------------------- */
/* 常量与纯工具                                                                */
/* -------------------------------------------------------------------------- */

const ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const VERSION_RE = /^\d+\.\d+\.\d+$/;

const QUALITY_STATES = ["good", "init", "bad_comm", "invalid", "stale", "paused"];
const QUALITY_RANK = { good: 0, init: 1, paused: 2, stale: 3, invalid: 4, bad_comm: 5 };
const BYTE_ORDERS = ["ABCD", "CDAB", "BADC", "DCBA"];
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
const DATA_REGS = {
  bool: 1,
  int16: 1,
  uint16: 1,
  int32: 2,
  uint32: 2,
  int64: 4,
  uint64: 4,
  float32: 2,
  float64: 4,
  string: 1,
};
const REGISTER_TYPES = ["coil", "discrete", "holding", "input"];
const TASK_MODES = ["periodic", "conditional", "event"];
const HISTORY_POLICIES = ["none", "periodic", "on_change", "deadband", "all", "on_event"];
const FORWARD_TYPES = ["mqtt", "http", "tcp_custom", "udp_custom"];
const READ_FCS = new Set([1, 2, 3, 4]);
const WRITE_FCS = new Set([5, 6, 15, 16]);
const CONDITION_OPS = new Set([
  "and",
  "or",
  "not",
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "changed",
  "rising_edge",
  "falling_edge",
  "quality_is",
]);

const SECRET_KEYS = new Set([
  "password",
  "passwd",
  "token",
  "authorization",
  "auth_token",
  "access_token",
  "api_key",
  "apikey",
  "secret",
  "client_secret",
  "bearer",
]);

const FIELD_LABELS = {
  id: "ID",
  name: "名称",
  description: "描述",
  version: "版本",
  enabled: "启用",
  mode: "模式",
  status: "状态",
  interval_ms: "周期",
  effective_interval_ms: "有效周期",
  inter_tx_gap_ms: "帧间隔",
  read_timeout_ms: "读超时",
  write_timeout_ms: "写超时",
  read_retries: "读重试",
  offline_fail_threshold: "离线阈值",
  offline_probe_interval_ms: "离线探测间隔",
  reconnect_backoff_min_ms: "最小重连退避",
  reconnect_backoff_max_ms: "最大重连退避",
  node_id: "节点 ID",
  history_retention_days: "历史保留天数",
  history_max_mb: "历史配额 (MB)",
  forward_queue_max_mb: "转发队列配额 (MB)",
  diag_ring_capacity: "诊断环形缓冲",
  slave_id: "从站地址",
  template_id: "模板 ID",
  template_version: "模板版本",
  channel_id: "通道 ID",
  task_intervals_ms: "任务周期覆盖",
  params: "参数",
  function_code: "功能码",
  start_address: "起始地址",
  quantity: "数量",
  address: "地址",
  data_type: "数据类型",
  byte_order: "字节序",
  bit_offset: "位偏移",
  scale: "缩放",
  offset: "偏移",
  formula: "公式",
  unit: "单位",
  min_valid: "有效下限",
  max_valid: "有效上限",
  stale_after_ms: "过期时间",
  policy: "历史策略",
  deadband: "死区",
  min_interval_ms: "最小写入间隔",
  depends_on: "依赖测点",
  expression: "表达式",
  trigger: "触发",
  points: "测点",
  format: "格式",
  transform_script_id: "转换脚本",
  access: "访问权限",
  source_point: "源测点",
  control_binding: "控制绑定",
  status_register: "状态寄存器",
  quality_register: "质量寄存器",
  register_type: "寄存器类型",
  reg_count: "寄存器数量",
  unit_id: "Unit ID",
  listen_addr: "监听地址",
  status_base_address: "状态寄存器基址",
  quality_base_address: "质量寄存器基址",
  cooldown_ms: "冷却时间",
  target_task_id: "目标任务",
  target_point_id: "目标虚拟点",
  control_template_id: "控制模板",
  target_device_id: "目标设备",
  queue: "队列",
  max_items: "最大条数",
  max_bytes: "最大字节",
  batch_size: "批大小",
  retry_min_ms: "最小重试间隔",
  retry_max_ms: "最大重试间隔",
  max_payload_bytes: "最大载荷",
  headers: "请求头",
  password: "密码",
  authorization: "Authorization",
  token: "Token",
  auth_token: "鉴权 Token",
  url: "URL",
  broker: "Broker",
  client_id: "Client ID",
  topic: "主题",
  qos: "QoS",
  dataType: "数据类型",
  byteOrder: "字节序",
  byte_len: "字符串字节数",
  min: "最小值",
  max: "最大值",
  required: "必填",
  default: "默认值",
  tasks: "任务",
  virtual_points: "虚拟点",
  control_templates: "控制模板",
  rules: "规则",
  scripts: "脚本",
  mappings: "映射",
  when: "条件",
  value: "值",
  source: "来源",
};

function nowMs() {
  return Date.now();
}

function normalizeRevision(value) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  const match = String(value === undefined || value === null ? "" : value).match(/\d+/);
  return match ? Number(match[0]) : NaN;
}

function clone(value) {
  return deepClone(value);
}

/** BigInt 标量转为精确十进制字符串，其余类型原样返回；用于 decodePreview 展示契约。 */
function previewScalar(value) {
  return typeof value === "bigint" ? value.toString() : value;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function createRng(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function hashString(text) {
  let hash = 2166136261;
  const value = String(text);
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function decimalsFromScale(scale) {
  if (!scale || scale >= 1) return 0;
  const text = String(scale);
  if (text.indexOf("e-") >= 0) return Math.min(6, Math.abs(Number(text.split("e-")[1])));
  const dot = text.indexOf(".");
  return dot < 0 ? 0 : text.length - dot - 1;
}

function trimFixed(value, digits) {
  if (!Number.isFinite(value)) return "—";
  let text = value.toFixed(digits);
  if (text.indexOf(".") >= 0) text = text.replace(/0+$/, "").replace(/\.$/, "");
  if (text === "-0") text = "0";
  return text;
}

function roundTo(value, digits) {
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

function worstQuality(qualities) {
  let worst = "good";
  for (const quality of qualities) {
    if ((QUALITY_RANK[quality] || 0) > (QUALITY_RANK[worst] || 0)) worst = quality;
  }
  return worst;
}

function dataTypeRegisters(point) {
  const type = point && point.data_type;
  if (type === "string") {
    const len = Number(point.byte_len) || 2;
    return Math.max(1, Math.ceil(len / 2));
  }
  return DATA_REGS[type] || 1;
}

function is64BitType(type) {
  return type === "int64" || type === "uint64";
}

function normalizeBoolean(value) {
  if (value === true || value === "true" || value === 1 || value === "1" || value === 0xff00) {
    return true;
  }
  if (value === false || value === "false" || value === 0 || value === "0" || value === 0x0000) {
    return false;
  }
  return null;
}

function compareValues(actual, op, expected, quality, requireGood) {
  if (requireGood && quality !== "good") return false;
  if (actual === undefined) return false;
  switch (op) {
    case "eq": {
      if (typeof expected === "boolean" || typeof actual === "boolean") {
        return normalizeBoolean(actual) === normalizeBoolean(expected);
      }
      return String(actual) === String(expected);
    }
    case "ne": {
      if (typeof expected === "boolean" || typeof actual === "boolean") {
        const left = normalizeBoolean(actual);
        const right = normalizeBoolean(expected);
        return left !== null && right !== null && left !== right;
      }
      return String(actual) !== String(expected);
    }
    case "gt":
      return Number(actual) > Number(expected);
    case "gte":
      return Number(actual) >= Number(expected);
    case "lt":
      return Number(actual) < Number(expected);
    case "lte":
      return Number(actual) <= Number(expected);
    default:
      return false;
  }
}

/* -------------------------------------------------------------------------- */
/* 极简表达式求值器（虚拟点表达式；不使用 eval）                                */
/* -------------------------------------------------------------------------- */

function tokenizeExpression(text) {
  const tokens = [];
  let i = 0;
  const source = String(text || "");
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(source[i + 1] || ""))) {
      let j = i + 1;
      while (j < source.length && /[0-9.]/.test(source[j])) j += 1;
      tokens.push({ type: "number", value: Number(source.slice(i, j)) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < source.length && /[A-Za-z0-9_.]/.test(source[j])) j += 1;
      tokens.push({ type: "ident", value: source.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      while (j < source.length && source[j] !== quote) j += 1;
      tokens.push({ type: "string", value: source.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (["&&", "||", "==", "!=", ">=", "<="].includes(two)) {
      tokens.push({ type: "op", value: two });
      i += 2;
      continue;
    }
    if ("+-*/%<>!(),".indexOf(ch) >= 0) {
      tokens.push({ type: "op", value: ch });
      i += 1;
      continue;
    }
    return null;
  }
  return tokens;
}

function evaluateExpression(expression, variables) {
  const tokens = tokenizeExpression(expression);
  if (!tokens || tokens.length === 0) return null;
  let pos = 0;
  const peek = () => tokens[pos];
  const take = () => tokens[pos++];
  const isOp = (value) => {
    const token = peek();
    return token && token.type === "op" && token.value === value;
  };
  const isWord = (value) => {
    const token = peek();
    return token && token.type === "ident" && String(token.value).toLowerCase() === value;
  };
  const truthy = (value) => {
    if (value === null || value === undefined) return false;
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    return String(value) !== "";
  };
  const resolveIdent = (name) => {
    if (variables && Object.prototype.hasOwnProperty.call(variables, name)) {
      return variables[name];
    }
    if (name.indexOf(".") >= 0) {
      const parts = name.split(".");
      const last = parts[parts.length - 1];
      if (variables && Object.prototype.hasOwnProperty.call(variables, last)) return variables[last];
    }
    return null;
  };
  const callFunction = (name, args) => {
    switch (name) {
      case "abs":
        return Math.abs(Number(args[0]));
      case "min":
        return Math.min(...args.map(Number));
      case "max":
        return Math.max(...args.map(Number));
      case "round":
        return args.length > 1
          ? roundTo(Number(args[0]), Number(args[1]))
          : Math.round(Number(args[0]));
      case "floor":
        return Math.floor(Number(args[0]));
      case "ceil":
        return Math.ceil(Number(args[0]));
      case "clamp":
        return Math.min(Number(args[2]), Math.max(Number(args[1]), Number(args[0])));
      default:
        return null;
    }
  };

  const parsePrimary = () => {
    const token = take();
    if (!token) return null;
    if (token.type === "number") return token.value;
    if (token.type === "string") return token.value;
    if (token.type === "ident") {
      const lower = String(token.value).toLowerCase();
      if (lower === "true") return true;
      if (lower === "false") return false;
      if (lower === "nil" || lower === "null") return null;
      if (lower === "not") return !truthy(parseUnary());
      if (isOp("(")) {
        take();
        const args = [];
        if (!isOp(")")) {
          args.push(parseExpression());
          while (isOp(",")) {
            take();
            args.push(parseExpression());
          }
        }
        if (isOp(")")) take();
        return callFunction(lower, args);
      }
      return resolveIdent(token.value);
    }
    if (token.type === "op" && token.value === "(") {
      const value = parseExpression();
      if (isOp(")")) take();
      return value;
    }
    return null;
  };

  const parseUnary = () => {
    if (isOp("!")) {
      take();
      return !truthy(parseUnary());
    }
    if (isOp("-")) {
      take();
      const value = parseUnary();
      return value === null ? null : -Number(value);
    }
    if (isOp("+")) {
      take();
      return parseUnary();
    }
    return parsePrimary();
  };

  const parseMultiplicative = () => {
    let value = parseUnary();
    while (isOp("*") || isOp("/") || isOp("%")) {
      const op = take().value;
      const right = parseUnary();
      if (value === null || right === null) {
        value = null;
        continue;
      }
      if (op === "*") value = Number(value) * Number(right);
      else if (op === "/") value = Number(right) === 0 ? null : Number(value) / Number(right);
      else value = Number(right) === 0 ? null : Number(value) % Number(right);
    }
    return value;
  };

  const parseAdditive = () => {
    let value = parseMultiplicative();
    while (isOp("+") || isOp("-")) {
      const op = take().value;
      const right = parseMultiplicative();
      if (value === null || right === null) {
        value = null;
        continue;
      }
      value = op === "+" ? Number(value) + Number(right) : Number(value) - Number(right);
    }
    return value;
  };

  const parseComparison = () => {
    let value = parseAdditive();
    while (
      isOp(">") ||
      isOp(">=") ||
      isOp("<") ||
      isOp("<=") ||
      isOp("==") ||
      isOp("!=") ||
      isWord("and") ||
      isWord("or")
    ) {
      if (isWord("and") || isWord("or")) break;
      const op = take().value;
      const right = parseAdditive();
      if (op === ">") value = Number(value) > Number(right);
      else if (op === ">=") value = Number(value) >= Number(right);
      else if (op === "<") value = Number(value) < Number(right);
      else if (op === "<=") value = Number(value) <= Number(right);
      else if (op === "==") value = String(value) === String(right);
      else value = String(value) !== String(right);
    }
    return value;
  };

  const parseAnd = () => {
    let value = parseComparison();
    while (isWord("and") || isOp("&&")) {
      take();
      const right = parseComparison();
      value = truthy(value) && truthy(right);
    }
    return value;
  };

  const parseExpression = () => {
    let value = parseAnd();
    while (isWord("or") || isOp("||")) {
      take();
      const right = parseAnd();
      value = truthy(value) || truthy(right);
    }
    return value;
  };

  try {
    const result = parseExpression();
    if (pos !== tokens.length) return null;
    if (typeof result === "number" && !Number.isFinite(result)) return null;
    return result;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* 错误类型（由 data-client 注入统一 WorkbenchError，独立使用时结构兼容）         */
/* -------------------------------------------------------------------------- */

export class MockWorkbenchError extends Error {
  constructor(options = {}) {
    const config = typeof options === "string" ? { message: options } : options || {};
    super(config.message || "Mock 适配器请求失败");
    this.name = "WorkbenchError";
    this.code = config.code || "INTERNAL_ERROR";
    this.details = config.details === undefined ? null : config.details;
    if (config.status !== undefined) this.status = config.status;
    if (config.cause !== undefined) this.cause = config.cause;
  }
}

/* -------------------------------------------------------------------------- */
/* 草稿路径与 Diff 工具                                                        */
/* -------------------------------------------------------------------------- */

function parseDraftPath(rawPath) {
  let path = String(rawPath === undefined || rawPath === null ? "" : rawPath).trim();
  if (path.startsWith("config.")) path = path.slice("config.".length);
  path = path.replace(/\[([^\]]+)\]/g, ".$1");
  const templateMatch = path.match(
    /^templates\.([a-zA-Z0-9_-]+)(?:@(\d+(?:\.\d+){0,2}))?(?:\.(.*))?$/,
  );
  if (templateMatch) {
    const tokens = ["templates"];
    tokens.push(templateMatch[1] + (templateMatch[2] ? "@" + templateMatch[2] : ""));
    if (templateMatch[3]) tokens.push(...templateMatch[3].split(".").filter(Boolean));
    return tokens;
  }
  return path.split(".").filter((token) => token !== "");
}

function entityMatchKey(list) {
  const duplicateIds = new Set();
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const id = item.id === undefined ? "" : String(item.id);
    if (!id) continue;
    if (seen.has(id)) duplicateIds.add(id);
    seen.add(id);
  }
  return function keyOf(item) {
    if (!item || typeof item !== "object") return null;
    const id = item.id === undefined ? "" : String(item.id);
    if (!id) return null;
    if (duplicateIds.has(id) && item.version !== undefined) return id + "@" + item.version;
    return id;
  };
}

function isEntityArray(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => item && typeof item === "object" && !Array.isArray(item))
  );
}

function collectChangedPaths(before, after, path, out) {
  if (before === undefined && after === undefined) return;
  if (before === undefined) {
    out.push(path);
    return;
  }
  if (after === undefined) {
    out.push(path);
    return;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const entityArray = isEntityArray(before) || isEntityArray(after);
    if (entityArray) {
      const keyOf = entityMatchKey(before.length ? before : after);
      const beforeMap = new Map();
      const afterMap = new Map();
      before.forEach((item) => {
        const key = keyOf(item);
        if (key) beforeMap.set(key, item);
      });
      after.forEach((item) => {
        const key = keyOf(item);
        if (key) afterMap.set(key, item);
      });
      const keys = new Set([...beforeMap.keys(), ...afterMap.keys()]);
      for (const key of keys) {
        collectChangedPaths(
          beforeMap.get(key),
          afterMap.get(key),
          path ? path + "." + key : key,
          out,
        );
      }
      return;
    }
    const length = Math.max(before.length, after.length);
    for (let i = 0; i < length; i += 1) {
      collectChangedPaths(before[i], after[i], path + "." + i, out);
    }
    return;
  }
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
      collectChangedPaths(
        before[key],
        after[key],
        path ? path + "." + key : key,
        out,
      );
    }
    return;
  }
  if (JSON.stringify(before) !== JSON.stringify(after)) out.push(path);
}

function collectDiffFields(before, after, path, out, change) {
  if (before === undefined && after === undefined) return;
  if (before === undefined) {
    if (isPlainObject(after)) {
      const keys = Object.keys(after);
      if (keys.length === 0) out.push({ path, before: null, after: clone(after), change: change || "added" });
      for (const key of keys) {
        collectDiffFields(undefined, after[key], path ? path + "." + key : key, out, change);
      }
      return;
    }
    out.push({ path, before: null, after: clone(after), change: change || "added" });
    return;
  }
  if (after === undefined) {
    if (isPlainObject(before)) {
      const keys = Object.keys(before);
      if (keys.length === 0) out.push({ path, before: clone(before), after: null, change: change || "removed" });
      for (const key of keys) {
        collectDiffFields(before[key], undefined, path ? path + "." + key : key, out, change);
      }
      return;
    }
    out.push({ path, before: clone(before), after: null, change: change || "removed" });
    return;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    if (isEntityArray(before) || isEntityArray(after)) {
      const keyOf = entityMatchKey(before.length ? before : after);
      const beforeMap = new Map();
      const afterMap = new Map();
      before.forEach((item) => {
        const key = keyOf(item);
        if (key) beforeMap.set(key, item);
      });
      after.forEach((item) => {
        const key = keyOf(item);
        if (key) afterMap.set(key, item);
      });
      const keys = new Set([...beforeMap.keys(), ...afterMap.keys()]);
      for (const key of keys) {
        collectDiffFields(
          beforeMap.get(key),
          afterMap.get(key),
          path ? path + "." + key : key,
          out,
        );
      }
      return;
    }
    const length = Math.max(before.length, after.length);
    for (let i = 0; i < length; i += 1) {
      collectDiffFields(before[i], after[i], path + "." + i, out);
    }
    return;
  }
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
      collectDiffFields(before[key], after[key], path ? path + "." + key : key, out);
    }
    return;
  }
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    out.push({ path, before: clone(before), after: clone(after), change: change || "modified" });
  }
}

function labelForPath(path) {
  const parts = String(path || "").split(".");
  const last = parts[parts.length - 1];
  return FIELD_LABELS[last] || last || path;
}

/* -------------------------------------------------------------------------- */
/* 深合并 / 敏感字段                                                            */
/* -------------------------------------------------------------------------- */

function deepMerge(target, patch) {
  if (!isPlainObject(patch)) return clone(patch);
  const out = isPlainObject(target) ? target : {};
  for (const key of Object.keys(patch)) {
    const value = patch[key];
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key], value);
    } else {
      out[key] = clone(value);
    }
  }
  return out;
}

function sanitizeSecrets(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeSecrets(item));
  const out = {};
  for (const key of Object.keys(value)) {
    const normalized = String(key).toLowerCase();
    if (SECRET_KEYS.has(normalized)) {
      const raw = value[key];
      out[key] = raw === "" || raw === null || raw === undefined ? "" : maskSecret(raw);
    } else {
      out[key] = sanitizeSecrets(value[key]);
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* 安全合并 / 原型污染防护                                                      */
/* -------------------------------------------------------------------------- */

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** 递归剔除可污染原型的键（来自不可信配置 JSON）。 */
function stripUnsafeKeys(value) {
  if (Array.isArray(value)) return value.map((item) => stripUnsafeKeys(item));
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key)) continue;
    out[key] = stripUnsafeKeys(value[key]);
  }
  return out;
}

/** 去除配置包中的版本元数据，供三方合并比较使用。 */
function stripConfigMeta(bundle) {
  if (!isPlainObject(bundle)) return bundle;
  delete bundle.base_revision;
  delete bundle.revision;
  delete bundle.exported_at;
  return bundle;
}

function mapEntitiesByKey(list, keyOf) {
  const map = new Map();
  for (const item of list) {
    const key = keyOf(item);
    if (key) map.set(key, item);
  }
  return map;
}

/**
 * 三方合并：base 为草稿基线（旧 active），local 为本地草稿，remote 为最新 active。
 * 单边变更直接采用；两侧同时修改的普通对象/实体数组递归合并；真正的冲突保留本地变更
 * （契约 §3.5「合并会保留本地变更并 rebase 到最新版本」）。
 */
function mergeThreeWay(base, local, remote) {
  if (sameJSON(local, remote)) return clone(local);
  const localChanged = !sameJSON(local, base);
  const remoteChanged = !sameJSON(remote, base);
  if (!localChanged) return clone(remote);
  if (!remoteChanged) return clone(local);

  if (isPlainObject(base) && isPlainObject(local) && isPlainObject(remote)) {
    const out = {};
    const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
    for (const key of keys) {
      if (UNSAFE_KEYS.has(key)) continue;
      const merged = mergeThreeWay(base[key], local[key], remote[key]);
      if (merged !== undefined) out[key] = merged;
    }
    return out;
  }

  if (Array.isArray(local) && Array.isArray(remote) && isEntityArray(local) && isEntityArray(remote)) {
    const baseArr = Array.isArray(base) ? base : [];
    const keyOf = entityMatchKey(baseArr.length ? baseArr : local.length ? local : remote);
    const baseMap = mapEntitiesByKey(baseArr, keyOf);
    const localMap = mapEntitiesByKey(local, keyOf);
    const remoteMap = mapEntitiesByKey(remote, keyOf);
    const order = [];
    const seen = new Set();
    for (const item of local) {
      const key = keyOf(item);
      if (key && !seen.has(key)) { seen.add(key); order.push(key); }
    }
    for (const item of remote) {
      const key = keyOf(item);
      if (key && !seen.has(key)) { seen.add(key); order.push(key); }
    }
    const out = [];
    for (const key of order) {
      const b = baseMap.get(key);
      const l = localMap.get(key);
      const r = remoteMap.get(key);
      if (l === undefined) {
        // 本地删除实体：保留删除（若远端也删除则自然消失）。
        continue;
      }
      if (r === undefined) {
        if (sameJSON(l, b)) continue; // 远端删除且本地未改 → 删除。
        out.push(mergeThreeWay(b, l, b)); // 本地有改动，保留本地。
        continue;
      }
      const merged = mergeThreeWay(b, l, r);
      if (merged !== undefined) out.push(merged);
    }
    return out;
  }

  // 两侧都修改且无法结构化合并：保留本地变更。
  return clone(local);
}

/* -------------------------------------------------------------------------- */
/* Mock 适配器                                                                 */
/* -------------------------------------------------------------------------- */

export class MockAdapter {
  constructor(options = {}) {
    this.ErrorClass = options.WorkbenchError || MockWorkbenchError;
    this.listeners = new Map();
    this.rpcCount = 0;
    this.tickCount = 0;
    this.scenario = options.scenario && SCENARIO_IDS.includes(options.scenario)
      ? options.scenario
      : "normal";
    this.state = createSeed(this.scenario);
    this.frameSeq = this._lastFrameSeq();
    this.txIds = new Map();
    this.activeExecIds = new Set();
    this.specialUnknown = new Set();
    this.tickHandle = null;
    this._rng = createRng(hashString("edgelink-tick-" + this.scenario));
    this.controlSeq = 0;
    this._startTicker();
    this._buildDomains();
  }

  /* ------------------------------ 基础设施 ------------------------------ */

  _buildDomains() {
    const run = (fn) => (...args) => this._run(fn, args);
    const wrapDomain = (methods) => {
      const out = {};
      for (const key of Object.keys(methods)) out[key] = run(methods[key]);
      return Object.freeze(out);
    };

    this.system = wrapDomain({
      getHealth: this._getHealth,
      getMetrics: this._getMetrics,
      getSettings: this._getSettings,
      updateSettings: this._updateSettings,
      controlService: this._controlService,
      setScenario: this._setScenario,
      getScenario: this._getScenario,
      simulateBaselineConflict: this._simulateBaselineConflict,
      getLogTail: this._getLogTail,
    });

    this.config = wrapDomain({
      getActive: this._getActive,
      getDraft: this._getDraft,
      getStatus: this._getStatus,
      saveDraft: this._saveDraft,
      updateDraft: this._updateDraft,
      discardDraft: this._discardDraft,
      validateDraft: this._validateDraft,
      diffDraft: this._diffDraft,
      publishDraft: this._publishDraft,
      listRevisions: this._listRevisions,
      getRevision: this._getRevision,
      rollbackRevision: this._rollbackRevision,
      exportBundle: this._exportBundle,
      importBundle: this._importBundle,
      resolveConflict: this._resolveConflict,
      simulateBaselineConflict: this._simulateBaselineConflict,
    });

    this.devices = wrapDomain({
      getTopologySnapshot: this._getTopologySnapshot,
      getChannelDetail: this._getChannelDetail,
      getDeviceDetail: this._getDeviceDetail,
      getDevicePoints: this._getDevicePoints,
      triggerProbe: this._triggerProbe,
      executeControl: this._executeControl,
      getControlStatus: this._getControlStatus,
    });

    this.templates = wrapDomain({
      listTemplates: this._listTemplates,
      getTemplate: this._getTemplate,
      createTemplate: this._createTemplate,
      duplicateTemplate: this._duplicateTemplate,
      importTemplate: this._importTemplate,
      saveTemplate: this._saveTemplate,
      validateTemplate: this._validateTemplate,
      decodePreview: this._decodePreview,
    });

    const diagnosticsMethods = {
      listFrames: this._listFrames,
      getChannelStats: this._getChannelStats,
      clearFrames: this._clearFrames,
      sendManualTx: this._sendManualTx,
      startCapture: this._startCapture,
      stopCapture: this._stopCapture,
      getCaptureStatus: this._getCaptureStatus,
    };
    const diagnostics = {};
    for (const key of Object.keys(diagnosticsMethods)) diagnostics[key] = run(diagnosticsMethods[key]);
    // 订阅不是 Promise：单独挂载，兼容 UI 设计稿中的 subscribeFrames(filter, onFrame)。
    diagnostics.subscribeFrames = (filter, onFrame) => this._subscribeFrames(filter, onFrame);
    this.diagnostics = Object.freeze(diagnostics);

    this.data = wrapDomain({
      getSnapshot: this._getSnapshot,
      queryHistory: this._queryHistory,
      listFaults: this._listFaults,
      listControlAudits: this._listControlAudits,
      getControlAudit: this._getControlAudit,
      getStorageQuota: this._getStorageQuota,
    });

    this.forwarding = wrapDomain({
      listTargets: this._listTargets,
      getTarget: this._getTarget,
      reconnect: this._reconnectTarget,
      clearQueue: this._clearTargetQueue,
      getQueueSamples: this._getQueueSamples,
      updateTarget: this._updateTarget,
    });

    this.slave = wrapDomain({
      getConfig: this._getSlaveConfig,
      updateConfig: this._updateSlaveConfig,
      validateMappings: this._validateMappings,
      loadValidationDemo: this._loadValidationDemo,
    });

    this.rules = wrapDomain({
      listRules: this._listRules,
      updateRule: this._updateRule,
      listScripts: this._listScripts,
    });
  }

  _run(fn, args) {
    const delay = 10 + ((this.rpcCount * 17) % 41);
    this.rpcCount += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          resolve(fn.apply(this, args));
        } catch (error) {
          reject(error);
        }
      }, delay);
    });
  }

  _fail(code, message, details, status) {
    return new this.ErrorClass({
      code,
      message,
      details: details === undefined ? null : details,
      status: status === undefined ? 500 : status,
    });
  }

  _ensureWritable() {
    if (this.scenario === "core_offline" || this.state.service.status === "offline") {
      throw this._fail(
        "CORE_OFFLINE",
        "核心服务离线，配置与实时写操作不可用",
        { scenario: this.scenario },
        503,
      );
    }
  }

  _config() {
    return this.state.config;
  }

  _draft() {
    return this.state.config.draft;
  }

  _active() {
    return this.state.config.active;
  }

  _runtime() {
    return this.state.runtime;
  }

  _lastFrameSeq() {
    const frames = this.state.runtime.frames || [];
    return frames.reduce((max, frame) => Math.max(max, Number(frame.seq) || 0), 0);
  }

  _startTicker() {
    if (this.tickHandle) clearInterval(this.tickHandle);
    this.tickHandle = setInterval(() => this._onTick(), 1000);
    if (this.tickHandle && typeof this.tickHandle.unref === "function") this.tickHandle.unref();
  }

  _restartTicker() {
    this._startTicker();
  }

  dispose() {
    if (this.tickHandle) clearInterval(this.tickHandle);
    this.tickHandle = null;
    this.listeners.clear();
  }

  on(event, handler) {
    if (typeof handler !== "function") return () => {};
    const key = String(event);
    if (!this.listeners.has(key)) this.listeners.set(key, new Set());
    this.listeners.get(key).add(handler);
    return () => this.off(key, handler);
  }

  off(event, handler) {
    const key = String(event);
    const set = this.listeners.get(key);
    if (!set) return;
    set.delete(handler);
    if (set.size === 0) this.listeners.delete(key);
  }

  emit(event, payload) {
    const set = this.listeners.get(String(event));
    if (!set || set.size === 0) return;
    let data;
    try {
      data = clone(payload);
    } catch {
      data = payload;
    }
    for (const handler of Array.from(set)) {
      try {
        handler(data);
      } catch (error) {
        if (typeof console !== "undefined" && console.warn) {
          console.warn("[mock-adapter] 事件处理失败：" + (error && error.message ? error.message : error));
        }
      }
    }
  }

  /* ------------------------------ Tick 驱动 ------------------------------ */

  _onTick() {
    if (this.scenario === "core_offline") return;
    if (this.state.service.status !== "running") return;
    try {
      const now = nowMs();
      this.tickCount += 1;
      this.state.service.uptime_sec += 1;
      this._updatePointRuntime(now);
      this._resolvePendingProbe();
      this._updateTasks(now);
      this._updateForwards(now);
      this._advanceControls(now);
      const frameCount = this._generateTickFrames(now);
      this._updateCapture(now, frameCount);
      this._refreshMetrics(now);
      this._maybeAppendLog(now);
      this.emit("tick", { ts: now, tick: this.tickCount });
      if (this.tickCount % 5 === 0) this.emit("health", this._healthSync());
    } catch (error) {
      if (typeof console !== "undefined" && console.warn) {
        console.warn("[mock-adapter] tick 更新失败：" + (error && error.message ? error.message : error));
      }
    }
  }

  _maybeAppendLog(now) {
    if (this.tickCount % 20 !== 0) return;
    const logs = this.state.runtime.logs;
    logs.push({
      ts: now,
      level: "info",
      message:
        "周期调度正常：tick=" +
        this.tickCount +
        "，tx/s=" +
        (this.state.runtime.metrics ? this.state.runtime.metrics.tx_per_sec : 0) +
        "，未恢复故障=" +
        this.state.runtime.faults.filter((item) => item.resolved_at === null).length,
    });
    if (logs.length > 200) logs.splice(0, logs.length - 200);
  }

  /* ------------------------------ 测点运行态 ------------------------------ */

  _templateForDevice(device, config) {
    const bundle = config || this._active();
    return (
      (bundle.templates || []).find(
        (item) => item.id === device.template_id && item.version === device.template_version,
      ) || null
    );
  }

  _taskRuntime(deviceId, taskId) {
    return this.state.runtime.taskRuntime[deviceId + "." + taskId] || null;
  }

  _qualityOfTask(device, task, entry) {
    const taskState = this._taskRuntime(device.id, task.id);
    if (taskState && taskState.enabled === false && task.mode === "conditional") return "paused";
    if (taskState && taskState.last_status === "paused") return "paused";
    return entry ? entry.quality : "init";
  }

  _updatePointRuntime(now) {
    const runtime = this.state.runtime;
    const config = this._active();
    const templates = new Map(
      (config.templates || []).map((item) => [item.id + "@" + item.version, item]),
    );

    for (const device of config.devices || []) {
      const template = templates.get(device.template_id + "@" + device.template_version);
      if (!template) continue;
      const deviceState = runtime.deviceStatus[device.id] || { health: "probing" };
      const channel = (config.channels || []).find((item) => item.id === device.channel_id);
      const channelEnabled = channel ? channel.enabled !== false : true;
      const taskMap = new Map((template.tasks || []).map((item) => [item.id, item]));

      for (const point of template.points || []) {
        const key = device.id + "." + point.id;
        const entry = runtime.pointRuntime[key] || {
          value: null,
          value_str: "",
          raw: null,
          raw_str: "",
          quality: "init",
          sampled_at: null,
          last_good_value: null,
          last_good_str: "",
          last_good_at: null,
        };
        runtime.pointRuntime[key] = entry;
        const task = taskMap.get(point.task_id) || null;
        const taskState = task ? this._taskRuntime(device.id, task.id) : null;

        let mode = "good";
        if (!device.enabled || deviceState.health === "disabled") mode = "paused";
        else if (!channelEnabled) mode = "bad_comm";
        else if (deviceState.health === "offline") mode = "bad_comm";
        else if (task && task.mode === "event" && entry.quality === "init") mode = "init";
        else if (taskState && taskState.last_status === "paused") mode = "paused";
        else if (task && task.mode === "conditional" && taskState && taskState.enabled === false) {
          mode = "paused";
        }
        if (this.scenario === "comm_faults" && device.id === "dev_meter_02") mode = "bad_comm";

        if (this.scenario === "comm_faults" && device.id === "dev_meter_01" && point.id === "pt_voltage_b") {
          entry.value = 268.5;
          entry.value_str = "268.5";
          entry.raw = 2685;
          entry.raw_str = "2685";
          entry.quality = "invalid";
          entry.sampled_at = now;
          continue;
        }

        if (mode === "good") {
          const snapshot = this._nextGoodSnapshot(key, point, entry, now);
          entry.value = snapshot.value;
          entry.value_str = snapshot.value_str;
          entry.raw = snapshot.raw;
          entry.raw_str = snapshot.raw_str;
          entry.quality = "good";
          entry.sampled_at = now;
          entry.last_good_value = snapshot.value;
          entry.last_good_str = snapshot.value_str;
          entry.last_good_at = now;
        } else if (mode === "init") {
          if (entry.quality === "good") {
            entry.quality = "init";
          }
        } else {
          entry.quality = mode;
          // bad_comm / paused / invalid / stale 永不覆盖 LastGoodValue。
          if (entry.last_good_value === undefined) entry.last_good_value = null;
          if (entry.last_good_str === undefined) entry.last_good_str = "";
        }
      }
    }

    // 虚拟点：依赖任一上游非 good 时质量按最差传播，值仍用当前快照计算。
    for (const device of config.devices || []) {
      const template = templates.get(device.template_id + "@" + device.template_version);
      if (!template || !(template.virtual_points || []).length) continue;
      const nodes = template.virtual_points.map((item) => ({
        id: item.id,
        depends_on: item.depends_on || [],
      }));
      const sorted = topoSortVirtualPoints(nodes);
      const order = sorted.order.length ? sorted.order : template.virtual_points.map((item) => item.id);
      const byId = new Map(template.virtual_points.map((item) => [item.id, item]));
      const virtualPointIds = new Set(template.virtual_points.map((item) => item.id));
      for (const pointId of order) {
        const virtualPoint = byId.get(pointId);
        if (!virtualPoint) continue;
        const deps = (virtualPoint.depends_on || [])
          .map((dep) => runtime.pointRuntime[device.id + "." + dep])
          .filter(Boolean);
        const qualities = deps.map((dep) => dep.quality);
        const values = {};
        deps.forEach((dep, index) => {
          values[(virtualPoint.depends_on || [])[index]] = dep.value;
        });
        const lastGoodValues = {};
        deps.forEach((dep, index) => {
          lastGoodValues[(virtualPoint.depends_on || [])[index]] = dep.last_good_value;
        });
        const current = evaluateExpression(virtualPoint.expression, values);
        const lastGood = evaluateExpression(virtualPoint.expression, lastGoodValues);
        const isBool = virtualPoint.data_type === "bool";
        const quality = deps.length === 0 ? "init" : worstQuality(qualities);
        const sampledTimes = deps
          .map((dep) => dep.sampled_at)
          .filter((value) => typeof value === "number");
        const lastGoodTimes = deps
          .map((dep) => dep.last_good_at)
          .filter((value) => typeof value === "number");
        const value = isBool ? (current === null ? null : !!current) : current;
        const lastGoodValue = isBool ? (lastGood === null ? null : !!lastGood) : lastGood;
        runtime.pointRuntime[device.id + "." + pointId] = {
          value,
          value_str: this._formatVirtual(value, isBool),
          raw: null,
          raw_str: "",
          quality,
          sampled_at: sampledTimes.length ? Math.max(...sampledTimes) : null,
          last_good_value: lastGoodValue,
          last_good_str: this._formatVirtual(lastGoodValue, isBool),
          last_good_at: lastGoodTimes.length ? Math.max(...lastGoodTimes) : null,
        };
        virtualPointIds.delete(pointId);
      }
    }
  }

  _formatVirtual(value, isBool) {
    if (isBool) return value === true ? "true" : value === false ? "false" : "";
    if (value === null || value === undefined) return "";
    if (typeof value === "number") return trimFixed(value, 2);
    return String(value);
  }

  _nextGoodSnapshot(key, point, entry, now) {
    const phase = (hashString(key) % 6283) / 1000;
    const wave = Math.sin(now / 3200 + phase);
    const noise = (this._rng() - 0.5) * 0.5;
    const type = point.data_type;

    if (type === "bool") {
      let flag = normalizeBoolean(entry.value);
      if (flag === null) flag = normalizeBoolean(entry.last_good_value);
      if (flag === null) flag = false;
      const raw = flag ? 1 : 0;
      return { value: flag, value_str: flag ? "true" : "false", raw, raw_str: String(raw) };
    }
    if (type === "string") {
      const text = entry.value !== null && entry.value !== undefined ? String(entry.value) : String(entry.last_good_value || "");
      return { value: text, value_str: text, raw: text, raw_str: text };
    }
    if (is64BitType(type)) {
      let text = entry.value_str;
      if (!/^-?\d+$/.test(String(text || ""))) {
        text = String(entry.last_good_str || "0");
      }
      if (!/^-?\d+$/.test(text)) text = "0";
      try {
        const base = BigInt(text);
        const delta = BigInt(1 + (this.tickCount % 4));
        const next = base + delta;
        const exact = next.toString();
        return { value: Number(next), value_str: exact, raw: Number(next), raw_str: exact };
      } catch {
        return { value: Number(text) || 0, value_str: String(text), raw: Number(text) || 0, raw_str: String(text) };
      }
    }

    const scale = Number(point.scale) || 1;
    const offset = Number(point.offset) || 0;
    const previous = Number(entry.value !== null && entry.value !== undefined ? entry.value : entry.last_good_value) || 0;
    const digits = decimalsFromScale(scale);
    const amplitude = Math.max(Math.abs(previous) * 0.0009, themeAmplitude(scale), 0.002);
    let next = previous + wave * amplitude + noise * amplitude;
    if (Number.isFinite(point.min_valid)) next = Math.max(Number(point.min_valid), next);
    if (Number.isFinite(point.max_valid)) next = Math.min(Number(point.max_valid), next);
    if (type === "float32") next = Math.fround(next);
    else if (scale >= 1 && (type === "int16" || type === "uint16" || type === "int32" || type === "uint32")) {
      next = Math.round(next);
    }
    const raw = Math.round((next - offset) / scale);
    let engineering = roundTo(raw * scale + offset, digits);
    if (type === "float32") engineering = Math.fround(engineering);
    return {
      value: engineering,
      value_str: trimFixed(engineering, digits),
      raw,
      raw_str: String(raw),
    };
  }

  _updateTasks() {
    const now = nowMs();
    const config = this._active();
    const templates = new Map(
      (config.templates || []).map((item) => [item.id + "@" + item.version, item]),
    );
    for (const device of config.devices || []) {
      const template = templates.get(device.template_id + "@" + device.template_version);
      if (!template) continue;
      const status = this.state.runtime.deviceStatus[device.id];
      if (!status || status.health === "offline" || status.health === "disabled") continue;
      for (const task of template.tasks || []) {
        const entry = this.state.runtime.taskRuntime[device.id + "." + task.id];
        if (!entry || !entry.enabled) continue;
        if (task.mode === "event") continue;
        const interval = Number(entry.effective_interval_ms) || Number(task.interval_ms) || 1000;
        const lastRun = Number(entry.last_run_at) || 0;
        if (now - lastRun >= interval) {
          entry.last_run_at = now;
          entry.last_duration_ms = 4 + ((this.tickCount + hashString(task.id)) % 26);
          entry.last_status = "ok";
          entry.last_error = "";
        }
      }
    }
  }

  _updateForwards(now) {
    const config = this._active();
    for (const target of config.forward_targets || []) {
      const state = this.state.runtime.forwards[target.id];
      if (!state) continue;
      if (target.enabled === false) {
        state.status = "disabled";
        continue;
      }
      const queue = state.queue;
      const maxItems = Number(queue.max_items) || Number(target.queue && target.queue.max_items) || 1000;
      const maxBytes = Number(queue.max_bytes) || Number(target.queue && target.queue.max_bytes) || 1048576;
      if (state.status === "connected") {
        const increment = 1 + Math.floor(this._rng() * 4);
        queue.depth = Math.min(maxItems, queue.depth + increment);
        queue.bytes = Math.min(maxBytes, queue.bytes + increment * 128);
        queue.sent_total += 1 + Math.floor(this._rng() * 3);
        state.last_sent_at = now;
        state.last_error = "";
        if (state.connection) {
          state.connection.reconnect_attempts = 0;
          state.connection.next_retry_in_ms = 0;
        }
        this._rotateForwardSamples(target, state, now, "sent");
      } else if (state.status === "reconnecting" || state.status === "error") {
        const increment = 1 + Math.floor(this._rng() * 5);
        queue.depth = Math.min(maxItems, queue.depth + increment);
        queue.bytes = Math.min(maxBytes, queue.bytes + increment * 256);
        queue.failed_total += increment;
        if (state.connection) {
          const attempt = Number(state.connection.reconnect_attempts) || 0;
          state.connection.reconnect_attempts = attempt + 1;
          const nextRetry = Math.min(
            30000,
            (Number(state.connection.next_retry_in_ms) || 1000) * 2,
          );
          state.connection.next_retry_in_ms = nextRetry;
        }
        this._rotateForwardSamples(target, state, now, "queued");
      }
    }
  }

  _rotateForwardSamples(target, state, now, kind) {
    if (!Array.isArray(state.samples)) state.samples = [];
    const template = state.samples[0] || {};
    const msgId =
      "01JCVMOCK" +
      String(now).slice(-8) +
      String(this.tickCount % 1000).padStart(3, "0");
    let preview = template.preview || "";
    if (target.type !== "tcp_custom") {
      preview = JSON.stringify({
        msg_id: msgId,
        node_id: this.state.service.node_id,
        ts_ms: now,
        points: [],
      }).slice(0, 200);
    }
    state.samples.unshift({
      ts: now,
      msg_id: msgId,
      bytes: target.type === "mqtt" ? 512 : target.type === "http" ? 384 : target.type === "tcp_custom" ? 44 : 220,
      preview,
      status: kind === "sent" ? "sent" : "queued",
    });
    state.samples = state.samples.slice(0, 3);
  }

  /* ------------------------------ 指标与健康 ------------------------------ */

  _countQuality() {
    const counts = { good: 0, init: 0, bad_comm: 0, invalid: 0, stale: 0, paused: 0 };
    for (const key of Object.keys(this.state.runtime.pointRuntime)) {
      const quality = this.state.runtime.pointRuntime[key].quality;
      if (counts[quality] === undefined) counts[quality] = 0;
      counts[quality] += 1;
    }
    return counts;
  }

  _countHealth() {
    const counts = { online: 0, degraded: 0, offline: 0, probing: 0, disabled: 0 };
    const draft = this._draft();
    for (const device of draft.devices || []) {
      const status = this.state.runtime.deviceStatus[device.id];
      let health = status ? status.health : "probing";
      if (device.enabled === false) health = "disabled";
      if (counts[health] === undefined) counts[health] = 0;
      counts[health] += 1;
    }
    return counts;
  }

  _deriveStatus() {
    const service = this.state.service;
    if (this.scenario === "core_offline" || service.status === "offline") return "offline";
    if (service.status === "stopped") return "stopped";
    if (!service.core_reachable) return "offline";
    if (this.scenario === "storage_degraded" || this.scenario === "comm_faults") return "degraded";
    if (this.state.runtime.storage && this.state.runtime.storage.history_degraded) return "degraded";
    return "ok";
  }

  _uptimeSeconds() {
    const service = this.state.service;
    const started = Number(service.started_at) || 0;
    const age = started ? Math.floor((nowMs() - started) / 1000) : Number(service.uptime_sec) || 0;
    return Math.max(0, age);
  }

  _healthSync() {
    const service = this.state.service;
    const draft = this._draft();
    const storage = this.state.runtime.storage || {};
    const queueDepth = Object.keys(this.state.runtime.forwards || {}).reduce(
      (sum, id) => sum + (Number(this.state.runtime.forwards[id].queue.depth) || 0),
      0,
    );
    const unresolved = (this.state.runtime.faults || []).filter((item) => item.resolved_at === null).length;
    return {
      status: this._deriveStatus(),
      version: service.version,
      node_id: draft.system && draft.system.node_id ? draft.system.node_id : service.node_id,
      active_revision: this._config().active_revision,
      uptime_sec: service.status === "stopped" ? Number(service.uptime_sec) || 0 : this._uptimeSeconds(),
      rss_mb: roundTo((Number(service.rss_mb) || 0) + Math.sin(this.tickCount / 9) * 0.4, 1),
      queue_depth: queueDepth,
      unresolved_faults: unresolved,
      storage_degraded: this.scenario === "storage_degraded" || !!storage.history_degraded,
      history_degraded: !!storage.history_degraded,
      disk_free_mb: storage.disk_free_mb === undefined ? 0 : storage.disk_free_mb,
      disk_total_mb: storage.disk_total_mb === undefined ? 0 : storage.disk_total_mb,
      api_addr: service.api_addr,
    };
  }

  _getHealth() {
    return this._healthSync();
  }

  _baseMetrics() {
    const draft = this._draft();
    const runtime = this.state.runtime;
    const service = this.state.service;
    const storage = runtime.storage || {};
    const qualityCounts = this._countQuality();
    const healthCounts = this._countHealth();
    const channels = draft.channels || [];
    let channelOnline = 0;
    let serialOnline = 0;
    let networkOnline = 0;
    for (const channel of channels) {
      const status = runtime.channelStatus[channel.id];
      const online = channel.enabled !== false && status && (status.status === "polling" || status.status === "idle");
      if (online) {
        channelOnline += 1;
        if (channel.mode === "rtu") serialOnline += 1;
        else networkOnline += 1;
      }
    }
    let forwardOk = 0;
    let forwardTotal = 0;
    for (const target of draft.forward_targets || []) {
      if (target.enabled === false) continue;
      forwardTotal += 1;
      const state = runtime.forwards[target.id];
      if (state && state.status === "connected") forwardOk += 1;
    }
    const queueBacklog = Object.keys(runtime.forwards || {}).reduce(
      (sum, id) => sum + (Number(runtime.forwards[id].queue.depth) || 0),
      0,
    );
    const queueBytes = Object.keys(runtime.forwards || {}).reduce(
      (sum, id) => sum + (Number(runtime.forwards[id].queue.bytes) || 0),
      0,
    );
    const unresolved = (runtime.faults || []).filter((item) => item.resolved_at === null).length;
    const previous = runtime.metrics || {};
    return {
      tx_per_sec: Number(previous.tx_per_sec) || 0,
      avg_latency_ms: Number(previous.avg_latency_ms) || 0,
      timeouts_total: Number(previous.timeouts_total) || 0,
      crc_errors_total: Number(previous.crc_errors_total) || 0,
      rss_mb: roundTo((Number(service.rss_mb) || 0) + Math.sin(this.tickCount / 9) * 0.4, 1),
      sqlite_mb: storage.sqlite_mb === undefined ? 0 : storage.sqlite_mb,
      disk_free_mb: storage.disk_free_mb === undefined ? 0 : storage.disk_free_mb,
      disk_total_mb: storage.disk_total_mb === undefined ? 0 : storage.disk_total_mb,
      queue_backlog: queueBacklog,
      queue_bytes: queueBytes,
      unresolved_faults: unresolved,
      point_quality_counts: qualityCounts,
      device_health_counts: healthCounts,
      channel_online: {
        online: channelOnline,
        total: channels.length,
        serial: serialOnline,
        network: networkOnline,
      },
      forward_ok: { ok: forwardOk, total: forwardTotal },
      forward_backlog: queueBacklog,
      trend: Array.isArray(previous.trend) ? clone(previous.trend) : [],
    };
  }

  _refreshMetrics(now) {
    const metrics = this._baseMetrics();
    const previous = this.state.runtime.metrics || {};
    const baseTx = Number(previous.tx_per_sec) || 0;
    const baseLatency = Number(previous.avg_latency_ms) || 0;
    const wave = Math.sin(this.tickCount / 5);
    metrics.tx_per_sec = Math.max(
      0,
      roundTo(baseTx * 0.75 + (this.tickCount % 2 === 0 ? 17.9 : 18.6) * (0.85 + 0.15 * wave) + this._rng() * 1.2, 1),
    );
    metrics.avg_latency_ms = Math.max(
      0.8,
      roundTo(baseLatency * 0.6 + 22.5 * (0.92 + 0.08 * wave) + this._rng(), 1),
    );
    if (this.scenario === "empty") {
      metrics.tx_per_sec = 0;
      metrics.avg_latency_ms = 0;
    }
    let errors = Math.max(
      0,
      Math.round(
        (this.scenario === "comm_faults" ? 4.2 : this.scenario === "storage_degraded" ? 1.2 : 0.6) *
          (0.3 + this._rng()),
      ),
    );
    if (this.scenario === "empty") errors = 0;
    metrics.trend.push({
      ts: now,
      tx_per_sec: metrics.tx_per_sec,
      errors,
      avg_latency_ms: metrics.avg_latency_ms,
    });
    if (metrics.trend.length > 60) metrics.trend = metrics.trend.slice(-60);
    this.state.runtime.metrics = metrics;
  }

  _getMetrics() {
    const metrics = this._baseMetrics();
    const previous = this.state.runtime.metrics;
    if (previous) {
      metrics.tx_per_sec = previous.tx_per_sec;
      metrics.avg_latency_ms = previous.avg_latency_ms;
      metrics.timeouts_total = previous.timeouts_total;
      metrics.crc_errors_total = previous.crc_errors_total;
      metrics.trend = clone(previous.trend || []);
    }
    if (this.scenario === "empty") {
      metrics.tx_per_sec = 0;
      metrics.avg_latency_ms = 0;
    }
    return metrics;
  }

  _getSettings() {
    const service = this.state.service;
    const draftSystem = (this._draft().system || {});
    return {
      node_id: draftSystem.node_id === undefined ? service.settings.node_id : draftSystem.node_id,
      history_retention_days:
        draftSystem.history_retention_days === undefined
          ? service.settings.history_retention_days
          : draftSystem.history_retention_days,
      history_max_mb:
        draftSystem.history_max_mb === undefined
          ? service.settings.history_max_mb
          : draftSystem.history_max_mb,
      forward_queue_max_mb:
        draftSystem.forward_queue_max_mb === undefined
          ? service.settings.forward_queue_max_mb
          : draftSystem.forward_queue_max_mb,
      diag_ring_capacity:
        draftSystem.diag_ring_capacity === undefined
          ? service.settings.diag_ring_capacity
          : draftSystem.diag_ring_capacity,
      api_bind: service.settings.api_bind,
      log_level: service.settings.log_level,
      version: service.version,
      api_addr: service.api_addr,
      uptime_sec: this._uptimeSeconds(),
      rss_mb: service.rss_mb,
    };
  }

  _updateSettings(patch) {
    this._ensureWritable();
    if (!isPlainObject(patch)) {
      throw this._fail("INVALID_ARGUMENT", "设置补丁必须为对象", null, 400);
    }
    const allowed = new Set([
      "node_id",
      "history_retention_days",
      "history_max_mb",
      "forward_queue_max_mb",
      "diag_ring_capacity",
      "api_bind",
      "log_level",
    ]);
    const draft = this._draft();
    const nextSystem = clone(draft.system || {});
    for (const key of Object.keys(patch)) {
      if (!allowed.has(key)) {
        throw this._fail("INVALID_ARGUMENT", "未知设置项：" + key, { path: "system." + key }, 400);
      }
      const value = patch[key];
      if (key === "node_id" && !ID_RE.test(String(value))) {
        throw this._fail("INVALID_ARGUMENT", "node_id 格式非法（需匹配 " + ID_RE.source + "）", null, 400);
      }
      if (key === "history_retention_days" && (!Number.isInteger(value) || value < 1 || value > 365)) {
        throw this._fail("INVALID_ARGUMENT", "历史保留天数必须在 1–365 之间", null, 400);
      }
      if (key === "history_max_mb" && (!Number.isFinite(value) || value < 16)) {
        throw this._fail("INVALID_ARGUMENT", "历史配额必须 ≥ 16MB", null, 400);
      }
      if (key === "forward_queue_max_mb" && (!Number.isFinite(value) || value < 8)) {
        throw this._fail("INVALID_ARGUMENT", "转发队列配额必须 ≥ 8MB", null, 400);
      }
      if (key === "diag_ring_capacity" && (!Number.isInteger(value) || value < 100 || value > 100000)) {
        throw this._fail("INVALID_ARGUMENT", "诊断环形缓冲需在 100–100000 之间", null, 400);
      }
      if (key === "api_bind" && (typeof value !== "string" || !/^[^:\s]+:\d{1,5}$/.test(value))) {
        throw this._fail("INVALID_ARGUMENT", "API 监听地址格式应为 host:port", null, 400);
      }
      if (key === "log_level" && !["debug", "info", "warn", "error"].includes(value)) {
        throw this._fail("INVALID_ARGUMENT", "日志级别仅支持 debug/info/warn/error", null, 400);
      }
      nextSystem[key] = value;
      if (key === "api_bind" || key === "log_level") {
        this.state.service.settings[key] = value;
      }
    }
    draft.system = nextSystem;
    this._recomputeStatus();
    this.emit("draft", this._statusSync());
    return { ok: true };
  }

  _controlService(action) {
    this._ensureWritable();
    const normalized = String(action || "").toLowerCase();
    if (!["start", "stop", "restart", "retry"].includes(normalized)) {
      throw this._fail("INVALID_ARGUMENT", "不支持的服务操作：" + action, null, 400);
    }
    const service = this.state.service;
    if (normalized === "stop") {
      service.status = "stopped";
      service.core_reachable = false;
      service.uptime_sec = this._uptimeSeconds();
    } else {
      service.status = "running";
      service.core_reachable = true;
      service.started_at = nowMs();
      service.uptime_sec = 0;
      this._restartTicker();
    }
    const health = this._healthSync();
    this.emit("health", health);
    return { status: service.status };
  }

  _setScenario(id) {
    const next = id && typeof id === "object" ? String(id.id || "") : String(id || "");
    if (!SCENARIO_IDS.includes(next)) {
      throw this._fail("INVALID_ARGUMENT", "未知模拟场景：" + id, { scenarios: SCENARIO_IDS.slice() }, 400);
    }
    this.scenario = next;
    this.state = createSeed(next);
    this.tickCount = 0;
    this.frameSeq = this._lastFrameSeq();
    this.txIds = new Map();
    this.activeExecIds = new Set();
    this.specialUnknown = new Set();
    this.controlSeq = 0;
    this._rng = createRng(hashString("edgelink-tick-" + next));
    this._restartTicker();
    const scenario = SCENARIOS.find((item) => item.id === next) || { id: next, label: next };
    this.emit("scenario", { scenario: next, id: next, label: scenario.label, short: scenario.short });
    this.emit("health", this._healthSync());
    this.emit("draft", this._statusSync());
    return { scenario: next };
  }

  _getScenario() {
    return this.scenario;
  }

  _getLogTail(lines) {
    const count = Number.isFinite(Number(lines)) ? Math.max(1, Math.min(500, Math.trunc(Number(lines)))) : 30;
    return clone((this.state.runtime.logs || []).slice(-count));
  }

  /* ------------------------------ 草稿状态 ------------------------------ */

  _statusSync() {
    const status = this._config().status;
    const activeRevision = this._config().active_revision;
    const baseRevision = this._draft().base_revision === undefined
      ? activeRevision
      : this._draft().base_revision;
    const out = clone(status);
    out.base_revision = baseRevision;
    out.active_revision = activeRevision;
    out.changed_paths = Array.isArray(out.changed_paths) ? out.changed_paths.slice() : [];
    out.changed_count = out.changed_paths.length;
    out.dirty = out.changed_count > 0;
    out.conflict = !!(status.conflict || baseRevision !== activeRevision);
    return out;
  }

  _recomputeStatus() {
    const config = this._config();
    const draft = config.draft;
    const active = config.active;
    const activeRevision = Number(config.active_revision) || 1;
    if (draft.base_revision === undefined) draft.base_revision = activeRevision;
    draft.revision = draft.base_revision;
    const paths = [];
    const draftPayload = clone(draft);
    const activePayload = clone(active);
    delete draftPayload.base_revision;
    delete draftPayload.revision;
    delete draftPayload.exported_at;
    delete activePayload.revision;
    delete activePayload.exported_at;
    collectChangedPaths(activePayload, draftPayload, "", paths);
    const changed = Array.from(new Set(paths.filter(Boolean))).sort();
    const status = config.status;
    status.changed_paths = changed;
    status.changed_count = changed.length;
    status.dirty = changed.length > 0;
    status.base_revision = Number(draft.base_revision) || activeRevision;
    status.active_revision = activeRevision;
    status.conflict = !!(status.conflict || status.base_revision !== activeRevision);
    status.updated_at = nowMs();
  }

  _getActive() {
    return clone(this._active());
  }

  _getDraft() {
    return clone(this._draft());
  }

  _getStatus() {
    return this._statusSync();
  }

  _applyDraftEdit(path, value) {
    const tokens = parseDraftPath(path);
    if (!tokens.length) {
      throw this._fail("INVALID_ARGUMENT", "草稿路径不能为空", { path }, 400);
    }
    const draft = this._draft();
    let current = draft;
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      const last = i === tokens.length - 1;
      if (Array.isArray(current)) {
        let index = -1;
        if (token.includes("@")) {
          const parts = token.split("@");
          index = current.findIndex(
            (item) => item && item.id === parts[0] && String(item.version) === parts[1],
          );
        } else {
          index = current.findIndex((item) => item && String(item.id) === token);
        }
        if (index < 0 && /^\d+$/.test(token)) {
          index = Number(token);
          if (index >= 0 && index < current.length) {
            if (last) current[index] = clone(value);
            else current = current[index];
            continue;
          }
        }
        if (index >= 0 && index < current.length) {
          if (last) {
            if (isPlainObject(value)) {
              const replaced = clone(value);
              if (replaced.id === undefined && !token.includes("@")) replaced.id = token;
              current[index] = replaced;
            } else {
              current[index] = clone(value);
            }
          } else {
            current = current[index];
          }
          continue;
        }
        // 新实体：数组内按 id 追加。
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
        throw this._fail("INVALID_ARGUMENT", "草稿路径穿越到非对象节点", { path }, 400);
      }
      if (last) {
        current[token] = clone(value);
        return;
      }
      if (!isPlainObject(current[token]) && !Array.isArray(current[token])) {
        current[token] = {};
      }
      current = current[token];
    }
  }

  _saveDraft(edits) {
    this._ensureWritable();
    if (Array.isArray(edits)) {
      for (const edit of edits) {
        if (!edit || typeof edit.path !== "string") {
          throw this._fail("INVALID_ARGUMENT", "saveDraft 的 edits 必须包含 path", null, 400);
        }
        this._applyDraftEdit(edit.path, edit.value);
      }
    } else if (isPlainObject(edits) && Array.isArray(edits.edits)) {
      return this._saveDraft(edits.edits);
    } else if (isPlainObject(edits) && typeof edits.path === "string" && "value" in edits) {
      this._applyDraftEdit(edits.path, edits.value);
    } else if (isPlainObject(edits) && (Array.isArray(edits.channels) || Array.isArray(edits.devices))) {
      const draft = this._draft();
      const base = draft.base_revision;
      const payload = stripUnsafeKeys(clone(edits));
      delete payload.base_revision;
      Object.assign(draft, payload);
      draft.base_revision = base;
      draft.revision = base;
    } else {
      throw this._fail("INVALID_ARGUMENT", "saveDraft 参数必须是 edits 数组或配置包对象", null, 400);
    }
    this._recomputeStatus();
    this.emit("draft", this._statusSync());
    return this._statusSync();
  }

  _updateDraft(path, value) {
    this._ensureWritable();
    if (typeof path !== "string" || !path.trim()) {
      throw this._fail("INVALID_ARGUMENT", "updateDraft 需要点分路径", null, 400);
    }
    this._applyDraftEdit(path, value);
    this._recomputeStatus();
    this.emit("draft", this._statusSync());
    return this._statusSync();
  }

  _mutateDraft(mutator) {
    this._ensureWritable();
    const draft = this._draft();
    mutator(draft);
    if (draft.base_revision === undefined) {
      draft.base_revision = this._config().active_revision;
    }
    draft.revision = draft.base_revision;
    this._recomputeStatus();
    this.emit("draft", this._statusSync());
    return this._statusSync();
  }

  _discardDraft() {
    this._ensureWritable();
    const config = this._config();
    const active = config.active;
    const revision = config.active_revision;
    const draft = clone(active);
    draft.base_revision = revision;
    draft.revision = revision;
    config.draft = draft;
    config.status = {
      dirty: false,
      changed_count: 0,
      changed_paths: [],
      base_revision: revision,
      active_revision: revision,
      conflict: false,
      updated_at: nowMs(),
      last_validated_at: nowMs(),
    };
    this.emit("draft", this._statusSync());
    return this._statusSync();
  }

  _validateDraft() {
    const result = this._validateBundle(this._draft());
    this._config().status.last_validated_at = nowMs();
    this.emit("draft", this._statusSync());
    return result;
  }

  _diffDraft() {
    return this._buildDiff();
  }

  _resolveConflict(mode) {
    this._ensureWritable();
    const normalized = String(mode || "").toLowerCase();
    if (!["merge", "discard"].includes(normalized)) {
      throw this._fail("INVALID_ARGUMENT", "resolveConflict 仅支持 merge 或 discard", null, 400);
    }
    const config = this._config();
    if (normalized === "discard") {
      config.status.conflict = false;
      return this._discardDraft();
    }
    const draft = this._draft();
    const baseRevision = draft.base_revision === undefined ? config.active_revision : draft.base_revision;
    const baseEntry = (config.revisions || []).find((item) => Number(item.revision) === Number(baseRevision));
    // 以旧 active 为 base、本地草稿为 local、最新 active 为 remote 做三方合并，
    // 避免把外部已发布字段当成“本地回退”。
    const merged = baseEntry && baseEntry.payload
      ? mergeThreeWay(
        stripConfigMeta(clone(baseEntry.payload)),
        stripConfigMeta(clone(draft)),
        stripConfigMeta(clone(config.active)),
      )
      : stripConfigMeta(clone(draft));
    merged.schema_version = Number(merged.schema_version) || Number(draft.schema_version) || 1;
    merged.base_revision = config.active_revision;
    merged.revision = config.active_revision;
    config.draft = merged;
    config.status.base_revision = config.active_revision;
    config.status.active_revision = config.active_revision;
    config.status.conflict = false;
    this._recomputeStatus();
    this.emit("draft", this._statusSync());
    return this._statusSync();
  }

  _nextRevision() {
    const config = this._config();
    let max = Number(config.active_revision) || 0;
    for (const revision of config.revisions || []) {
      max = Math.max(max, Number(revision.revision) || 0);
    }
    return max + 1;
  }

  _markActiveSuperseded() {
    for (const revision of this._config().revisions || []) {
      if (revision.status === "active") revision.status = "superseded";
    }
  }

  async _publishDraft(comment) {
    this._ensureWritable();
    const status = this._statusSync();
    if (status.conflict || status.base_revision !== status.active_revision) {
      throw this._fail(
        "REVISION_CONFLICT",
        "草稿基于旧版本编辑",
        {
          base_revision: status.base_revision,
          active_revision: status.active_revision,
          hint: "请先合并或丢弃冲突草稿",
        },
        409,
      );
    }
    const validation = this._validateBundle(this._draft());
    if (!validation.valid) {
      throw this._fail(
        "CONFIG_VALIDATION_FAILED",
        "配置校验失败，发现 " + validation.errors.length + " 处错误",
        validation.errors,
        400,
      );
    }
    // 模拟检查在途控制：若存在 accepted/running 控制，最多等待 3s 让其排空再发布。
    const pendingControls = () => (this.state.runtime.controls || []).filter(
      (item) => item.status === "accepted" || item.status === "running",
    );
    let waitedMs = 0;
    const drainDeadline = Date.now() + 3000;
    while (pendingControls().length > 0 && Date.now() < drainDeadline) {
      const pause = Math.min(100, Math.max(0, drainDeadline - Date.now()));
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, pause));
      waitedMs = Math.min(3000, waitedMs + pause);
    }
    const controlsDrained = waitedMs > 0;
    const controlsRemaining = pendingControls().length;
    const now = nowMs();
    const config = this._config();
    const diff = this._buildDiff();
    const revision = this._nextRevision();
    const payload = clone(this._draft());
    delete payload.base_revision;
    payload.revision = revision;
    payload.exported_at = new Date(now).toISOString();
    this._markActiveSuperseded();
    config.revisions.unshift({
      revision,
      schema_version: 1,
      status: "active",
      comment: String(comment || ""),
      created_at: now,
      payload: clone(payload),
    });
    config.active = clone(payload);
    config.active_revision = revision;
    const draft = clone(payload);
    draft.base_revision = revision;
    draft.revision = revision;
    config.draft = draft;
    config.status = {
      dirty: false,
      changed_count: 0,
      changed_paths: [],
      base_revision: revision,
      active_revision: revision,
      conflict: false,
      updated_at: now,
      last_validated_at: now,
    };
    if (config.active.system) {
      this.state.service.settings.node_id = config.active.system.node_id;
      this.state.service.settings.history_retention_days = config.active.system.history_retention_days;
      this.state.service.settings.history_max_mb = config.active.system.history_max_mb;
      this.state.service.settings.forward_queue_max_mb = config.active.system.forward_queue_max_mb;
      this.state.service.settings.diag_ring_capacity = config.active.system.diag_ring_capacity;
    }
    const result = {
      revision,
      status: "active",
      comment: String(comment || ""),
      published_at: now,
      apply_summary: {
        restarted_channels: diff.channels_affected.map((item) => item.id),
        updated_entities: this._diffEntityKeys(diff),
        skipped: [],
        in_flight_controls_drained: controlsDrained,
        in_flight_wait_ms: waitedMs,
        in_flight_controls_remaining: controlsRemaining,
      },
    };
    this.emit("draft", this._statusSync());
    this.emit("health", this._healthSync());
    return result;
  }

  _diffEntityKeys(diff) {
    const keys = [];
    for (const group of diff.groups || []) {
      keys.push(group.module + "." + group.entity_id);
    }
    return Array.from(new Set(keys));
  }

  _listRevisions() {
    const config = this._config();
    const items = (config.revisions || [])
      .slice()
      .sort((a, b) => Number(b.revision) - Number(a.revision))
      .map((revision) => ({
        revision: revision.revision,
        schema_version: revision.schema_version,
        status: revision.status,
        comment: revision.comment,
        created_at: revision.created_at,
        is_active: revision.revision === config.active_revision,
      }));
    return { active_revision: config.active_revision, items };
  }

  _getRevision(revision) {
    const target = normalizeRevision(revision);
    const record = (this._config().revisions || []).find((item) => Number(item.revision) === target);
    if (!record) {
      throw this._fail("NOT_FOUND", "未找到 revision #" + revision, { revision }, 404);
    }
    return {
      revision: record.revision,
      schema_version: record.schema_version,
      status: record.status,
      comment: record.comment,
      created_at: record.created_at,
      published_at: record.created_at,
      payload: clone(record.payload),
    };
  }

  _rollbackRevision(revision) {
    this._ensureWritable();
    const target = normalizeRevision(revision);
    const record = (this._config().revisions || []).find((item) => Number(item.revision) === target);
    if (!record) {
      throw this._fail("NOT_FOUND", "未找到 revision #" + revision, { revision }, 404);
    }
    const now = nowMs();
    const config = this._config();
    const newRevision = this._nextRevision();
    const payload = clone(record.payload);
    payload.revision = newRevision;
    payload.exported_at = new Date(now).toISOString();
    this._markActiveSuperseded();
    const comment = "回滚至 revision #" + target + "（历史采集数据与已执行物理动作不回滚）";
    config.revisions.unshift({
      revision: newRevision,
      schema_version: payload.schema_version || 1,
      status: "active",
      comment,
      created_at: now,
      payload: clone(payload),
    });
    config.active = clone(payload);
    config.active_revision = newRevision;
    const draft = clone(payload);
    draft.base_revision = newRevision;
    draft.revision = newRevision;
    config.draft = draft;
    config.status = {
      dirty: false,
      changed_count: 0,
      changed_paths: [],
      base_revision: newRevision,
      active_revision: newRevision,
      conflict: false,
      updated_at: now,
      last_validated_at: now,
    };
    const result = {
      revision: newRevision,
      status: "active",
      comment,
      published_at: now,
      apply_summary: {
        restarted_channels: (payload.channels || []).map((channel) => channel.id),
        updated_entities: ["config.rollback"],
        skipped: [],
      },
    };
    this.emit("draft", this._statusSync());
    this.emit("health", this._healthSync());
    return result;
  }

  _simulateBaselineConflict() {
    this._ensureWritable();
    const config = this._config();
    const now = nowMs();
    const newRevision = this._nextRevision();
    const payload = clone(config.active);
    const days = Number(payload.system && payload.system.history_retention_days) || 7;
    const nextDays = days >= 30 ? 7 : days + 1;
    payload.system = payload.system || {};
    payload.system.history_retention_days = nextDays;
    payload.revision = newRevision;
    payload.exported_at = new Date(now).toISOString();
    this._markActiveSuperseded();
    config.revisions.unshift({
      revision: newRevision,
      schema_version: 1,
      status: "active",
      comment: "外部系统发布：历史保留天数调整为 " + nextDays + " 天",
      created_at: now,
      payload: clone(payload),
    });
    config.active = clone(payload);
    config.active_revision = newRevision;
    config.status.conflict = true;
    config.status.active_revision = newRevision;
    config.status.updated_at = now;
    this._recomputeStatus();
    this.emit("draft", this._statusSync());
    this.emit("health", this._healthSync());
    return { active_revision: newRevision };
  }

  _exportBundle(redact) {
    const shouldRedact = redact === undefined ? true : !!redact;
    const draft = clone(this._draft());
    delete draft.base_revision;
    draft.revision = draft.revision === undefined ? this._config().active_revision : draft.revision;
    draft.exported_at = new Date(nowMs()).toISOString();
    const bundle = shouldRedact ? sanitizeSecrets(draft) : draft;
    return { json: JSON.stringify(bundle, null, 2), redacted: shouldRedact };
  }

  _importBundle(textOrObject) {
    this._ensureWritable();
    let input = textOrObject;
    if (typeof input === "string") {
      try {
        // reviver 直接丢弃 __proto__/constructor/prototype，阻断原型污染。
        input = JSON.parse(input, (key, value) => (UNSAFE_KEYS.has(key) ? undefined : value));
      } catch (error) {
        throw this._fail("INVALID_ARGUMENT", "配置 JSON 解析失败：" + (error && error.message), null, 400);
      }
    }
    if (!isPlainObject(input)) {
      throw this._fail("INVALID_ARGUMENT", "导入配置必须为 JSON 对象或字符串", null, 400);
    }
    if (isPlainObject(input.payload)) input = input.payload;
    else if (isPlainObject(input.config) && Array.isArray(input.config.channels)) input = input.config;
    const draft = this._draft();
    const base = draft.base_revision;
    const next = stripUnsafeKeys(clone(input));
    delete next.base_revision;
    next.schema_version = Number(next.schema_version) || 1;
    if (!Array.isArray(next.channels)) next.channels = clone(draft.channels || []);
    if (!Array.isArray(next.templates)) next.templates = clone(draft.templates || []);
    if (!Array.isArray(next.devices)) next.devices = clone(draft.devices || []);
    if (!Array.isArray(next.rules)) next.rules = clone(draft.rules || []);
    if (!Array.isArray(next.scripts)) next.scripts = clone(draft.scripts || []);
    if (!Array.isArray(next.forward_targets)) next.forward_targets = clone(draft.forward_targets || []);
    if (!isPlainObject(next.system)) next.system = clone(draft.system || {});
    if (!isPlainObject(next.modbus_slave)) next.modbus_slave = clone(draft.modbus_slave || {});
    next.revision = base;
    Object.assign(draft, next);
    draft.base_revision = base;
    draft.revision = base;
    this._recomputeStatus();
    const validation = this._validateBundle(draft);
    this.emit("draft", this._statusSync());
    return {
      summary: {
        channels: (draft.channels || []).length,
        devices: (draft.devices || []).length,
        templates: (draft.templates || []).length,
        rules: (draft.rules || []).length,
        scripts: (draft.scripts || []).length,
        forward_targets: (draft.forward_targets || []).length,
        modbus_mappings: (draft.modbus_slave && draft.modbus_slave.mappings ? draft.modbus_slave.mappings : []).length,
        valid: validation.valid,
        errors: validation.errors.length,
        warnings: validation.warnings.length,
      },
    };
  }

  /* ------------------------------ Diff ------------------------------ */

  _buildDiff() {
    const active = clone(this._active());
    const draft = clone(this._draft());
    const activeMeta = { revision: active.revision, exported_at: active.exported_at };
    const draftMeta = { revision: draft.revision, exported_at: draft.exported_at };
    delete active.revision;
    delete active.exported_at;
    delete draft.revision;
    delete draft.exported_at;
    delete draft.base_revision;
    const entries = [];
    collectDiffFields(active, draft, "", entries);
    const statusPaths = [];
    collectChangedPaths(active, draft, "", statusPaths);
    const changedPaths = Array.from(new Set(statusPaths.filter(Boolean))).sort();

    const groups = new Map();
    for (const entry of entries) {
      const parts = entry.path.split(".");
      const module = parts[0] || "system";
      let entityId = "system";
      let entityName = "系统设置";
      if (module === "channels" || module === "devices" || module === "templates") {
        entityId = parts[1] || module;
        entityName = this._entityName(module, entityId, draft, active);
      } else if (module === "rules" || module === "scripts" || module === "forward_targets") {
        entityId = parts[1] || module;
        entityName = this._entityName(module, entityId, draft, active);
      } else if (module === "modbus_slave") {
        entityId = parts[1] === "mappings" && parts[2] ? parts[2] : "modbus_slave";
        entityName = parts[1] === "mappings" && parts[2]
          ? "从站映射 " + parts[2]
          : "Modbus 从站";
      } else {
        entityId = "system";
        entityName = "系统设置";
      }
      const key = module + "|" + entityId;
      if (!groups.has(key)) {
        const change = this._groupChange(module, entityId, active, draft);
        groups.set(key, {
          module,
          entity_id: entityId,
          entity_name: entityName,
          change,
          fields: [],
        });
      }
      groups.get(key).fields.push({
        path: entry.path,
        label: labelForPath(entry.path),
        before: entry.before,
        after: entry.after,
      });
    }

    const affected = new Map();
    const affectedAdd = (channel, reason) => {
      if (!channel) return;
      if (!affected.has(channel.id)) affected.set(channel.id, { channel, reasons: new Set() });
      affected.get(channel.id).reasons.add(reason);
    };
    const draftChannelById = new Map((draft.channels || []).map((item) => [item.id, item]));
    const activeChannelById = new Map((active.channels || []).map((item) => [item.id, item]));
    const draftDeviceById = new Map((draft.devices || []).map((item) => [item.id, item]));
    const activeDeviceById = new Map((active.devices || []).map((item) => [item.id, item]));

    for (const entry of entries) {
      const parts = entry.path.split(".");
      const module = parts[0];
      if (module === "channels") {
        const channel = draftChannelById.get(parts[1]) || activeChannelById.get(parts[1]);
        affectedAdd(channel, "通道参数变更");
      } else if (module === "devices") {
        const device = draftDeviceById.get(parts[1]) || activeDeviceById.get(parts[1]);
        if (device) {
          const channel = draftChannelById.get(device.channel_id) || activeChannelById.get(device.channel_id);
          affectedAdd(channel, "设备 " + (device.name || device.id) + " 配置变更");
        }
      } else if (module === "templates") {
        const token = parts[1] || "";
        const templateId = token.split("@")[0];
        for (const device of draft.devices || []) {
          if (device.template_id === templateId) {
            affectedAdd(draftChannelById.get(device.channel_id), "模板 " + templateId + " 更新");
          }
        }
        for (const device of active.devices || []) {
          if (device.template_id === templateId) {
            affectedAdd(activeChannelById.get(device.channel_id), "模板 " + templateId + " 更新");
          }
        }
      }
    }

    const draftChannels = draft.channels || [];
    const channelsAffected = [];
    const channelsUnaffected = [];
    for (const channel of draftChannels) {
      if (affected.has(channel.id)) {
        channelsAffected.push({
          id: channel.id,
          name: channel.name,
          reason: Array.from(affected.get(channel.id).reasons).join("；"),
        });
      } else {
        channelsUnaffected.push({ id: channel.id, name: channel.name });
      }
    }
    for (const [id, info] of affected.entries()) {
      if (!draftChannels.some((channel) => channel.id === id)) {
        channelsAffected.push({ id, name: info.channel.name, reason: Array.from(info.reasons).join("；") });
      }
    }
    const groupList = Array.from(groups.values());
    const summary = {
      added: groupList.filter((group) => group.change === "added").length,
      removed: groupList.filter((group) => group.change === "removed").length,
      modified: groupList.filter((group) => group.change === "modified").length,
      hot_restart_channels: channelsAffected.length,
      hot_restart_channel_ids: channelsAffected.map((item) => item.id),
    };
    return {
      changed_paths: changedPaths,
      groups: groupList,
      channels_affected: channelsAffected,
      channels_unaffected: channelsUnaffected,
      summary,
      active_meta: activeMeta,
      draft_meta: draftMeta,
    };
  }

  _groupChange(module, entityId, active, draft) {
    const inActive = this._entityExists(module, entityId, active);
    const inDraft = this._entityExists(module, entityId, draft);
    if (!inActive && inDraft) return "added";
    if (inActive && !inDraft) return "removed";
    return "modified";
  }

  _entityExists(module, entityId, bundle) {
    if (module === "system" || entityId === "system") return true;
    if (module === "modbus_slave") {
      if (entityId === "modbus_slave") return true;
      return ((bundle.modbus_slave && bundle.modbus_slave.mappings) || []).some(
        (item) => item.id === entityId,
      );
    }
    const list = bundle[module];
    if (!Array.isArray(list)) return false;
    return list.some((item) => {
      if (String(item.id) === String(entityId)) return true;
      return String(item.id) + "@" + String(item.version) === String(entityId);
    });
  }

  _entityName(module, entityId, draft, active) {
    const find = (bundle) => {
      const list = bundle[module];
      if (!Array.isArray(list)) return null;
      return (
        list.find((item) => String(item.id) + "@" + String(item.version) === String(entityId)) ||
        list.find((item) => String(item.id) === String(entityId)) ||
        null
      );
    };
    const item = find(draft) || find(active);
    if (!item) return entityId;
    if (module === "templates" && item.version) return item.name + " @" + item.version;
    return item.name || item.id || entityId;
  }

  /* ------------------------------ 校验引擎 ------------------------------ */

  _validateBundle(bundle) {
    const errors = [];
    const warnings = [];
    const addError = (code, path, message, entityId) =>
      errors.push(entityId ? { code, path, message, entity_id: entityId } : { code, path, message });
    const addWarning = (code, path, message, entityId) =>
      warnings.push(entityId ? { code, path, message, entity_id: entityId } : { code, path, message });

    if (!isPlainObject(bundle)) {
      addError("INVALID_BUNDLE", "", "配置包必须为对象");
      return { valid: false, errors, warnings, checked_at: nowMs() };
    }
    if (Number(bundle.schema_version) !== 1) {
      addError("INVALID_SCHEMA_VERSION", "schema_version", "首版仅支持 schema_version=1");
    }
    const channelList = Array.isArray(bundle.channels) ? bundle.channels : null;
    const templateList = Array.isArray(bundle.templates) ? bundle.templates : null;
    const deviceList = Array.isArray(bundle.devices) ? bundle.devices : null;
    if (!channelList) addError("INVALID_TYPE", "channels", "channels 必须为数组");
    if (!templateList) addError("INVALID_TYPE", "templates", "templates 必须为数组");
    if (!deviceList) addError("INVALID_TYPE", "devices", "devices 必须为数组");
    if (bundle.rules !== undefined && !Array.isArray(bundle.rules)) {
      addError("INVALID_TYPE", "rules", "rules 必须为数组");
    }
    if (bundle.scripts !== undefined && !Array.isArray(bundle.scripts)) {
      addError("INVALID_TYPE", "scripts", "scripts 必须为数组");
    }
    if (bundle.forward_targets !== undefined && !Array.isArray(bundle.forward_targets)) {
      addError("INVALID_TYPE", "forward_targets", "forward_targets 必须为数组");
    }

    const channelIds = new Set();
    for (const channel of channelList || []) {
      const path = "channels." + (channel.id || "?");
      if (!channel || typeof channel !== "object") {
        addError("INVALID_ENTITY", path, "通道必须为对象");
        continue;
      }
      if (!ID_RE.test(String(channel.id || ""))) {
        addError("INVALID_ID", path, "通道 ID 需匹配 " + ID_RE.source, channel.id);
      }
      if (channelIds.has(channel.id)) addError("DUPLICATE_ID", path, "通道 ID 重复", channel.id);
      channelIds.add(channel.id);
      if (!["rtu", "tcp", "rtu_over_tcp", "rtu_over_udp"].includes(channel.mode)) {
        addError("INVALID_MODE", path + ".mode", "未知通道模式");
      }
      if (channel.mode === "rtu") {
        if (!channel.serial) addError("MISSING_SERIAL", path + ".serial", "RTU 通道必须配置 serial");
        if (channel.network) addError("INVALID_NETWORK", path + ".network", "RTU 通道不得配置 network");
        if (channel.serial) {
          if (![7, 8].includes(Number(channel.serial.data_bits))) {
            addError("INVALID_SERIAL", path + ".serial.data_bits", "data_bits 仅允许 7 或 8");
          }
          if (!["N", "E", "O"].includes(String(channel.serial.parity))) {
            addError("INVALID_SERIAL", path + ".serial.parity", "parity 仅允许 N/E/O");
          }
          if (![1, 2].includes(Number(channel.serial.stop_bits))) {
            addError("INVALID_SERIAL", path + ".serial.stop_bits", "stop_bits 仅允许 1 或 2");
          }
        }
      } else {
        if (!channel.network) addError("MISSING_NETWORK", path + ".network", "网络通道必须配置 network");
        if (channel.serial) addError("INVALID_SERIAL", path + ".serial", "网络通道不得配置 serial");
        if (channel.network && (!channel.network.host || !Number(channel.network.port))) {
          addError("INVALID_NETWORK", path + ".network", "host/port 不可为空");
        }
      }
      const timing = channel.timing || {};
      if (!Number.isFinite(Number(timing.inter_tx_gap_ms)) || Number(timing.inter_tx_gap_ms) < 0 || Number(timing.inter_tx_gap_ms) > 10000) {
        addError("INVALID_TIMING", path + ".timing.inter_tx_gap_ms", "inter_tx_gap_ms 需在 0–10000 之间");
      }
      if (!Number.isFinite(Number(timing.read_timeout_ms)) || Number(timing.read_timeout_ms) <= 0) {
        addError("INVALID_TIMING", path + ".timing.read_timeout_ms", "read_timeout_ms 必须为正数");
      }
      if (timing.read_retries !== undefined && (Number(timing.read_retries) < 0 || Number(timing.read_retries) > 5)) {
        addError("INVALID_TIMING", path + ".timing.read_retries", "read_retries 需在 0–5 之间");
      }
    }

    const templateKeys = new Set();
    for (const template of templateList || []) {
      if (!template || typeof template !== "object") {
        addError("INVALID_ENTITY", "templates.?", "模板必须为对象");
        continue;
      }
      const key = String(template.id) + "@" + String(template.version);
      const prefix = "templates." + key;
      if (templateKeys.has(key)) addError("DUPLICATE_TEMPLATE_VERSION", prefix, "模板 (id, version) 重复", template.id);
      templateKeys.add(key);
      this._validateTemplateRecord(template, prefix, addError, addWarning);
    }

    const deviceIds = new Set();
    const slaveByChannel = new Map();
    const templateByKey = new Map(
      (templateList || []).map((item) => [String(item.id) + "@" + String(item.version), item]),
    );
    for (const device of deviceList || []) {
      if (!device || typeof device !== "object") {
        addError("INVALID_ENTITY", "devices.?", "设备必须为对象");
        continue;
      }
      const path = "devices." + (device.id || "?");
      if (!ID_RE.test(String(device.id || ""))) {
        addError("INVALID_ID", path, "设备 ID 需匹配 " + ID_RE.source, device.id);
      }
      if (deviceIds.has(device.id)) addError("DUPLICATE_ID", path, "设备 ID 重复", device.id);
      deviceIds.add(device.id);
      if (!channelIds.has(device.channel_id)) {
        addError("MISSING_REFERENCE", path + ".channel_id", "引用的通道不存在：" + device.channel_id, device.id);
      }
      const slaveId = Number(device.slave_id);
      if (!Number.isInteger(slaveId) || slaveId < 1 || slaveId > 247) {
        addError("SLAVE_ID_RANGE", path + ".slave_id", "slave_id 必须在 1–247 范围内", device.id);
      } else {
        const channelKey = String(device.channel_id);
        if (!slaveByChannel.has(channelKey)) slaveByChannel.set(channelKey, new Map());
        const seen = slaveByChannel.get(channelKey);
        if (seen.has(slaveId)) {
          addError(
            "SLAVE_ID_DUPLICATE",
            path + ".slave_id",
            "同一通道内 slave_id 必须唯一（与 " + seen.get(slaveId) + " 冲突）",
            device.id,
          );
        } else {
          seen.set(slaveId, device.id);
        }
      }
      const templateKey = String(device.template_id) + "@" + String(device.template_version);
      if (!templateKeys.has(templateKey)) {
        addError(
          "MISSING_TEMPLATE",
          path + ".template_version",
          "引用的模板不存在：" + templateKey,
          device.id,
        );
      }
      const overrides = device.overrides || {};
      const boundTemplate = templateByKey.get(String(device.template_id) + "@" + String(device.template_version)) || null;
      if (overrides.task_intervals_ms && typeof overrides.task_intervals_ms === "object") {
        for (const [taskId, interval] of Object.entries(overrides.task_intervals_ms)) {
          if (boundTemplate && !(boundTemplate.tasks || []).some((item) => item.id === taskId)) {
            addError(
              "MISSING_REFERENCE",
              path + ".overrides.task_intervals_ms." + taskId,
              "周期覆盖引用的任务不存在：" + taskId,
              device.id,
            );
          }
          if (!Number.isFinite(Number(interval)) || Number(interval) < 50) {
            addWarning(
              "INVALID_OVERRIDE_INTERVAL",
              path + ".overrides.task_intervals_ms." + taskId,
              "任务周期覆盖建议 ≥ 50ms",
              device.id,
            );
          }
        }
      }
      if (overrides.point_history && typeof overrides.point_history === "object" && boundTemplate) {
        const validPointIds = new Set([
          ...(boundTemplate.points || []).map((item) => item.id),
          ...(boundTemplate.virtual_points || []).map((item) => item.id),
        ]);
        for (const pointId of Object.keys(overrides.point_history)) {
          if (!validPointIds.has(pointId)) {
            addError(
              "MISSING_REFERENCE",
              path + ".overrides.point_history." + pointId,
              "测点历史覆盖引用的测点不存在：" + pointId,
              device.id,
            );
          }
        }
      }
    }

    const pointIndex = this._buildPointIndex(bundle);
    const devicesById = new Map((deviceList || []).map((item) => [item.id, item]));
    const templatesByKey = new Map((templateList || []).map((item) => [String(item.id) + "@" + String(item.version), item]));

    const globalRuleIds = new Set();
    for (const rule of bundle.rules || []) {
      if (!rule || typeof rule !== "object") {
        addError("INVALID_ENTITY", "rules.?", "规则必须为对象");
        continue;
      }
      const path = "rules." + (rule.id || "?");
      if (!ID_RE.test(String(rule.id || ""))) addError("INVALID_ID", path, "规则 ID 格式非法", rule.id);
      if (globalRuleIds.has(rule.id)) addError("DUPLICATE_ID", path, "规则 ID 重复", rule.id);
      globalRuleIds.add(rule.id);
      this._validateRule(rule, { global: true, path }, addError, addWarning, devicesById, pointIndex, templatesByKey);
    }

    const globalScriptIds = new Set();
    for (const script of bundle.scripts || []) {
      if (!script || typeof script !== "object") {
        addError("INVALID_ENTITY", "scripts.?", "脚本必须为对象");
        continue;
      }
      const path = "scripts." + (script.id || "?");
      if (!ID_RE.test(String(script.id || ""))) addError("INVALID_ID", path, "脚本 ID 格式非法", script.id);
      if (globalScriptIds.has(script.id)) addError("DUPLICATE_ID", path, "脚本 ID 重复", script.id);
      globalScriptIds.add(script.id);
      this._validateScript(script, { global: true, path }, addError, addWarning, pointIndex, templatesByKey);
    }

    const targetIds = new Set();
    let targetQueueBytes = 0;
    for (const target of bundle.forward_targets || []) {
      if (!target || typeof target !== "object") {
        addError("INVALID_ENTITY", "forward_targets.?", "转发目标必须为对象");
        continue;
      }
      const path = "forward_targets." + (target.id || "?");
      if (!ID_RE.test(String(target.id || ""))) addError("INVALID_ID", path, "转发目标 ID 格式非法", target.id);
      if (targetIds.has(target.id)) addError("DUPLICATE_ID", path, "转发目标 ID 重复", target.id);
      targetIds.add(target.id);
      if (!FORWARD_TYPES.includes(target.type)) {
        addError("INVALID_FORWARD_TYPE", path + ".type", "未知转发协议类型", target.id);
      }
      const trigger = target.trigger || {};
      if (!["periodic", "on_change"].includes(trigger.mode)) {
        addError("INVALID_TRIGGER", path + ".trigger.mode", "trigger.mode 仅支持 periodic/on_change", target.id);
      }
      if (trigger.mode === "periodic" && (!Number.isFinite(Number(trigger.interval_ms)) || Number(trigger.interval_ms) < 100)) {
        addWarning("INVALID_TRIGGER_INTERVAL", path + ".trigger.interval_ms", "周期转发间隔建议 ≥ 100ms", target.id);
      }
      const refs = [...(target.points || []), ...(trigger.on_change_points || [])];
      for (const ref of refs) {
        if (typeof ref !== "string" || ref.indexOf(".") < 0 || !pointIndex.has(ref)) {
          addError("MISSING_REFERENCE", path + ".points", "引用的测点不存在：" + ref, target.id);
        }
      }
      const queue = target.queue || {};
      if (!Number.isFinite(Number(queue.max_items)) || Number(queue.max_items) <= 0) {
        addError("INVALID_QUEUE", path + ".queue.max_items", "max_items 必须为正数", target.id);
      }
      if (!Number.isFinite(Number(queue.max_bytes)) || Number(queue.max_bytes) <= 0) {
        addError("INVALID_QUEUE", path + ".queue.max_bytes", "max_bytes 必须为正数", target.id);
      } else {
        targetQueueBytes += Number(queue.max_bytes);
      }
    }

    this._validateSlave(bundle.modbus_slave, addError, addWarning, pointIndex, devicesById, templatesByKey);

    const system = bundle.system || {};
    if (!ID_RE.test(String(system.node_id || ""))) {
      addWarning("INVALID_NODE_ID", "system.node_id", "node_id 建议匹配 " + ID_RE.source);
    }
    if (!Number.isFinite(Number(system.history_max_mb)) || Number(system.history_max_mb) < 16) {
      addError("QUOTA_TOO_LOW", "system.history_max_mb", "history_max_mb 必须 ≥ 16");
    }
    if (!Number.isFinite(Number(system.forward_queue_max_mb)) || Number(system.forward_queue_max_mb) < 8) {
      addError("QUOTA_TOO_LOW", "system.forward_queue_max_mb", "forward_queue_max_mb 必须 ≥ 8");
    }
    if (Number.isFinite(Number(system.forward_queue_max_mb)) && targetQueueBytes > Number(system.forward_queue_max_mb) * 1024 * 1024) {
      addWarning(
        "QUEUE_QUOTA_EXCEEDED",
        "forward_targets",
        "所有转发目标 max_bytes 总和超过 forward_queue_max_mb 配额",
      );
    }
    if (!Number.isFinite(Number(system.history_retention_days)) || Number(system.history_retention_days) < 1) {
      addError("INVALID_RETENTION", "system.history_retention_days", "history_retention_days 必须 ≥ 1");
    }
    if (
      system.diag_ring_capacity !== undefined &&
      (!Number.isInteger(Number(system.diag_ring_capacity)) ||
        Number(system.diag_ring_capacity) < 100 ||
        Number(system.diag_ring_capacity) > 100000)
    ) {
      addWarning("INVALID_RING_CAPACITY", "system.diag_ring_capacity", "诊断环形缓冲建议 100–100000");
    }

    return { valid: errors.length === 0, errors, warnings, checked_at: nowMs() };
  }

  _buildPointIndex(bundle) {
    const index = new Map();
    const templates = new Map(
      (bundle.templates || []).map((item) => [String(item.id) + "@" + String(item.version), item]),
    );
    for (const device of bundle.devices || []) {
      const template = templates.get(String(device.template_id) + "@" + String(device.template_version));
      if (!template) continue;
      for (const point of template.points || []) {
        index.set(device.id + "." + point.id, { kind: "physical", device, template, point });
      }
      for (const virtualPoint of template.virtual_points || []) {
        index.set(device.id + "." + virtualPoint.id, { kind: "virtual", device, template, point: virtualPoint });
      }
    }
    return index;
  }

  _validateTemplateRecord(template, prefix, addError, addWarning) {
    if (!ID_RE.test(String(template.id || ""))) {
      addError("INVALID_ID", prefix, "模板 ID 格式非法", template.id);
    }
    if (!VERSION_RE.test(String(template.version || ""))) {
      addError("INVALID_VERSION", prefix + ".version", "模板版本需为 x.y.z", template.id);
    }
    if (!template.name || typeof template.name !== "string") {
      addWarning("MISSING_NAME", prefix + ".name", "模板名称建议非空", template.id);
    }
    const taskIds = new Set();
    const tasks = Array.isArray(template.tasks) ? template.tasks : [];
    if (!Array.isArray(template.tasks)) addError("INVALID_TYPE", prefix + ".tasks", "tasks 必须为数组", template.id);
    for (const task of tasks) {
      const path = prefix + ".tasks." + (task && task.id ? task.id : "?");
      if (!task || typeof task !== "object") {
        addError("INVALID_ENTITY", path, "任务必须为对象", template.id);
        continue;
      }
      if (!ID_RE.test(String(task.id || ""))) addError("INVALID_ID", path, "任务 ID 格式非法", task.id);
      if (taskIds.has(task.id)) addError("DUPLICATE_ID", path, "同一模板内任务 ID 重复", task.id);
      taskIds.add(task.id);
      if (!TASK_MODES.includes(task.mode)) {
        addError("INVALID_TASK_MODE", path + ".mode", "任务模式仅支持 periodic/conditional/event", task.id);
      }
      const interval = Number(task.interval_ms);
      if (task.mode === "event") {
        if (interval !== 0) addWarning("EVENT_INTERVAL", path + ".interval_ms", "事件任务 interval_ms 通常为 0", task.id);
      } else if (!Number.isFinite(interval) || interval < 50) {
        addError("INVALID_INTERVAL", path + ".interval_ms", "非事件任务周期必须 ≥ 50ms", task.id);
      }
      const fc = Number(task.function_code);
      if (![1, 2, 3, 4].includes(fc)) {
        addError("INVALID_FUNCTION_CODE", path + ".function_code", "采集任务功能码必须为 01–04", task.id);
      }
      const start = Number(task.start_address);
      const quantity = Number(task.quantity);
      if (!Number.isInteger(start) || start < 0 || start > 65535) {
        addError("INVALID_ADDRESS", path + ".start_address", "start_address 必须在 0–65535", task.id);
      }
      if (!Number.isInteger(quantity) || quantity <= 0) {
        addError("INVALID_QUANTITY", path + ".quantity", "quantity 必须为正整数", task.id);
      } else if ((fc === 1 || fc === 2) && quantity > 2000) {
        addError("QUANTITY_LIMIT", path + ".quantity", "线圈/离散输入单次读取不得超过 2000", task.id);
      } else if ((fc === 3 || fc === 4) && quantity > 125) {
        addError("QUANTITY_LIMIT", path + ".quantity", "寄存器单次读取不得超过 125", task.id);
      }
      if (Number.isInteger(start) && quantity > 0 && start + quantity > 65536) {
        addError("ADDRESS_RANGE", path, "任务地址区间越过 65536", task.id);
      }
    }

    const pointIds = new Set();
    const virtualIds = new Set();
    for (const virtualPoint of template.virtual_points || []) {
      if (virtualPoint && virtualPoint.id) virtualIds.add(virtualPoint.id);
    }
    for (const point of template.points || []) {
      const path = prefix + ".points." + (point && point.id ? point.id : "?");
      if (!point || typeof point !== "object") {
        addError("INVALID_ENTITY", path, "测点必须为对象", template.id);
        continue;
      }
      if (!ID_RE.test(String(point.id || ""))) addError("INVALID_ID", path, "测点 ID 格式非法", point.id);
      if (pointIds.has(point.id)) addError("DUPLICATE_ID", path, "同一模板内测点 ID 重复", point.id);
      pointIds.add(point.id);
      const task = tasks.find((item) => item.id === point.task_id);
      if (!task) {
        addError("MISSING_REFERENCE", path + ".task_id", "测点引用的任务不存在：" + point.task_id, point.id);
      }
      if (!DATA_TYPES.includes(point.data_type)) {
        addError("INVALID_DATA_TYPE", path + ".data_type", "未知数据类型：" + point.data_type, point.id);
        continue;
      }
      if (!BYTE_ORDERS.includes(point.byte_order)) {
        addError("INVALID_BYTE_ORDER", path + ".byte_order", "未知字节序：" + point.byte_order, point.id);
      }
      const address = Number(point.address);
      if (!Number.isInteger(address) || address < 0 || address > 65535) {
        addError("INVALID_ADDRESS", path + ".address", "测点地址必须在 0–65535", point.id);
      }
      const regs = dataTypeRegisters(point);
      if (Number.isInteger(address) && address + regs > 65536) {
        addError("ADDRESS_RANGE", path + ".address", "测点寄存器区间越过 65536", point.id);
      }
      if (task && Number.isInteger(address)) {
        const taskStart = Number(task.start_address);
        const taskEnd = taskStart + Number(task.quantity);
        if (address < taskStart || address + regs > taskEnd) {
          addError(
            "ADDRESS_OUT_OF_TASK",
            path + ".address",
            "测点地址区间 [" + address + ", " + (address + regs) + ") 不在任务 [" + taskStart + ", " + taskEnd + ") 内",
            point.id,
          );
        }
        if ((Number(task.function_code) === 1 || Number(task.function_code) === 2) && point.data_type !== "bool") {
          addError("FC_INCOMPATIBLE", path + ".data_type", "功能码 01/02 仅允许 bool 测点", point.id);
        }
      }
      if (point.bit_offset !== undefined && point.bit_offset !== null) {
        const bit = Number(point.bit_offset);
        if (!Number.isInteger(bit) || bit < 0 || bit > 15) {
          addError("INVALID_BIT_OFFSET", path + ".bit_offset", "bit_offset 必须在 0–15", point.id);
        }
        if (point.data_type !== "bool") {
          addError("INVALID_BIT_OFFSET", path + ".bit_offset", "只有 bool 测点允许 bit_offset", point.id);
        }
      }
      if (!Number.isFinite(Number(point.scale === undefined ? 1 : point.scale))) {
        addError("INVALID_SCALE", path + ".scale", "scale 必须为数值", point.id);
      }
      if (!Number.isFinite(Number(point.offset === undefined ? 0 : point.offset))) {
        addError("INVALID_OFFSET", path + ".offset", "offset 必须为数值", point.id);
      }
      if (point.min_valid !== undefined && point.min_valid !== null && !Number.isFinite(Number(point.min_valid))) {
        addError("INVALID_RANGE", path + ".min_valid", "min_valid 必须为数值", point.id);
      }
      if (point.max_valid !== undefined && point.max_valid !== null && !Number.isFinite(Number(point.max_valid))) {
        addError("INVALID_RANGE", path + ".max_valid", "max_valid 必须为数值", point.id);
      }
      if (
        point.min_valid !== undefined &&
        point.min_valid !== null &&
        point.max_valid !== undefined &&
        point.max_valid !== null &&
        Number(point.min_valid) > Number(point.max_valid)
      ) {
        addError("INVALID_RANGE", path, "min_valid 不得大于 max_valid", point.id);
      }
      const history = point.history || {};
      if (!HISTORY_POLICIES.includes(history.policy)) {
        addError("INVALID_HISTORY_POLICY", path + ".history.policy", "未知历史策略", point.id);
      }
      if (history.policy === "deadband" && !Number.isFinite(Number(history.deadband))) {
        addWarning("MISSING_DEADBAND", path + ".history.deadband", "deadband 策略建议配置 deadband", point.id);
      }
      if (history.policy === "periodic" && (!Number.isFinite(Number(history.interval_ms)) || Number(history.interval_ms) < 500)) {
        addWarning("INVALID_HISTORY_INTERVAL", path + ".history.interval_ms", "periodic 历史间隔建议 ≥ 500ms", point.id);
      }
    }

    const virtualList = Array.isArray(template.virtual_points) ? template.virtual_points : [];
    for (const virtualPoint of virtualList) {
      const path = prefix + ".virtual_points." + (virtualPoint && virtualPoint.id ? virtualPoint.id : "?");
      if (!virtualPoint || typeof virtualPoint !== "object") {
        addError("INVALID_ENTITY", path, "虚拟点必须为对象", template.id);
        continue;
      }
      if (!ID_RE.test(String(virtualPoint.id || ""))) {
        addError("INVALID_ID", path, "虚拟点 ID 格式非法", virtualPoint.id);
      }
      if (!DATA_TYPES.includes(virtualPoint.data_type)) {
        addError("INVALID_DATA_TYPE", path + ".data_type", "未知数据类型", virtualPoint.id);
      }
      const deps = Array.isArray(virtualPoint.depends_on) ? virtualPoint.depends_on : [];
      for (const dep of deps) {
        if (!pointIds.has(dep) && !virtualIds.has(dep)) {
          addError("MISSING_REFERENCE", path + ".depends_on", "依赖测点不存在：" + dep, virtualPoint.id);
        }
        if (dep === virtualPoint.id) {
          addError("VIRTUAL_POINT_CYCLE", path + ".depends_on", "虚拟点不能依赖自身", virtualPoint.id);
        }
      }
      if (typeof virtualPoint.expression !== "string" || !virtualPoint.expression.trim()) {
        addError("INVALID_EXPRESSION", path + ".expression", "虚拟点表达式不能为空", virtualPoint.id);
      }
    }
    if (virtualList.length) {
      const topo = topoSortVirtualPoints(
        virtualList.map((item) => ({ id: item.id, depends_on: item.depends_on || [] })),
      );
      if (topo.cycle.length) {
        addError(
          "VIRTUAL_POINT_CYCLE",
          prefix + ".virtual_points",
          "虚拟点依赖环：" + topo.cycle.join(" → "),
          template.id,
        );
      }
    }

    const controlIds = new Set();
    for (const control of template.control_templates || []) {
      const path = prefix + ".control_templates." + (control && control.id ? control.id : "?");
      if (!control || typeof control !== "object") {
        addError("INVALID_ENTITY", path, "控制模板必须为对象", template.id);
        continue;
      }
      if (!ID_RE.test(String(control.id || ""))) addError("INVALID_ID", path, "控制模板 ID 格式非法", control.id);
      if (controlIds.has(control.id)) addError("DUPLICATE_ID", path, "控制模板 ID 重复", control.id);
      controlIds.add(control.id);
      const paramNames = new Set();
      for (const param of control.params || []) {
        if (!param || typeof param !== "object" || !param.name) {
          addError("INVALID_PARAM", path + ".params", "控制参数必须包含 name", control.id);
          continue;
        }
        if (paramNames.has(param.name)) {
          addError("DUPLICATE_PARAM", path + ".params." + param.name, "控制参数名重复", control.id);
        }
        paramNames.add(param.name);
        if (param.type && !DATA_TYPES.includes(param.type)) {
          addWarning("INVALID_PARAM_TYPE", path + ".params." + param.name + ".type", "未知参数类型", control.id);
        }
        if (param.min !== undefined && param.max !== undefined && Number(param.min) > Number(param.max)) {
          addError("INVALID_PARAM_RANGE", path + ".params." + param.name, "参数 min 不得大于 max", control.id);
        }
      }
      for (const precondition of control.preconditions || []) {
        if (!precondition || typeof precondition !== "object") {
          addError("INVALID_PRECONDITION", path + ".preconditions", "前置条件必须为对象", control.id);
          continue;
        }
        if (!pointIds.has(precondition.point) && !virtualIds.has(precondition.point)) {
          addError("MISSING_REFERENCE", path + ".preconditions", "前置条件测点不存在：" + precondition.point, control.id);
        }
        if (!["eq", "ne", "gt", "gte", "lt", "lte"].includes(precondition.op)) {
          addError("INVALID_OPERATOR", path + ".preconditions", "未知比较算子：" + precondition.op, control.id);
        }
      }
      const stepIds = new Set();
      const allSteps = [...(control.steps || []), ...(control.cleanup_steps || [])];
      for (const step of allSteps) {
        if (!step || typeof step !== "object") {
          addError("INVALID_STEP", path + ".steps", "步骤必须为对象", control.id);
          continue;
        }
        if (!step.id) addError("INVALID_STEP", path + ".steps", "步骤必须包含 id", control.id);
        if (step.id && stepIds.has(step.id)) addError("DUPLICATE_STEP", path + ".steps." + step.id, "步骤 ID 重复", control.id);
        if (step.id) stepIds.add(step.id);
        if (!["modbus_write", "delay", "read_back", "check_point"].includes(step.type)) {
          addError("INVALID_STEP_TYPE", path + ".steps." + step.id, "未知步骤类型", control.id);
          continue;
        }
        if (step.type === "modbus_write") {
          if (!WRITE_FCS.has(Number(step.function_code))) {
            addError("INVALID_FUNCTION_CODE", path + ".steps." + step.id, "写步骤功能码必须为 05/06/0F/10", control.id);
          }
          if (!Number.isInteger(Number(step.address)) || Number(step.address) < 0 || Number(step.address) > 65535) {
            addError("INVALID_ADDRESS", path + ".steps." + step.id, "写步骤地址非法", control.id);
          }
        } else if (step.type === "read_back") {
          if (!READ_FCS.has(Number(step.function_code))) {
            addError("INVALID_FUNCTION_CODE", path + ".steps." + step.id, "读回步骤功能码必须为 01–04", control.id);
          }
          if (step.data_type && !DATA_TYPES.includes(step.data_type)) {
            addError("INVALID_DATA_TYPE", path + ".steps." + step.id, "读回数据类型非法", control.id);
          }
        } else if (step.type === "delay") {
          if (!Number.isFinite(Number(step.delay_ms)) || Number(step.delay_ms) < 0) {
            addError("INVALID_DELAY", path + ".steps." + step.id, "delay_ms 必须 ≥ 0", control.id);
          }
        } else if (step.type === "check_point") {
          if (!pointIds.has(step.point) && !virtualIds.has(step.point)) {
            addError("MISSING_REFERENCE", path + ".steps." + step.id, "检查点不存在：" + step.point, control.id);
          }
        }
      }
    }

    const templateRuleIds = new Set();
    for (const rule of template.rules || []) {
      const path = prefix + ".rules." + (rule && rule.id ? rule.id : "?");
      if (!rule || typeof rule !== "object") {
        addError("INVALID_ENTITY", path, "规则必须为对象", template.id);
        continue;
      }
      if (!ID_RE.test(String(rule.id || ""))) addError("INVALID_ID", path, "模板规则 ID 格式非法", rule.id);
      if (templateRuleIds.has(rule.id)) addError("DUPLICATE_ID", path, "模板规则 ID 重复", rule.id);
      templateRuleIds.add(rule.id);
      this._validateRule(
        rule,
        {
          global: false,
          path,
          template,
          taskIds,
          pointIds: new Set([...pointIds, ...virtualIds]),
          controlIds,
        },
        addError,
        addWarning,
        new Map(),
        new Map(),
        new Map(),
      );
    }

    for (const script of template.scripts || []) {
      const path = prefix + ".scripts." + (script && script.id ? script.id : "?");
      if (!script || typeof script !== "object") {
        addError("INVALID_ENTITY", path, "脚本必须为对象", template.id);
        continue;
      }
      if (!ID_RE.test(String(script.id || ""))) addError("INVALID_ID", path, "模板脚本 ID 格式非法", script.id);
      this._validateScript(
        script,
        {
          global: false,
          path,
          template,
          taskIds,
          pointIds: new Set([...pointIds, ...virtualIds]),
          controlIds,
        },
        addError,
        addWarning,
        new Map(),
        new Map(),
      );
    }
  }

  _validateCondition(node, ctx, addError) {
    if (!node || typeof node !== "object") {
      addError("INVALID_CONDITION", ctx.path + ".when", "条件必须为对象");
      return;
    }
    const op = node.op;
    if (!CONDITION_OPS.has(op)) {
      addError("INVALID_OPERATOR", ctx.path + ".when", "未知条件算子：" + op);
      return;
    }
    if (op === "and" || op === "or") {
      const children = Array.isArray(node.children) ? node.children : [];
      if (!children.length) {
        addError("INVALID_CONDITION", ctx.path + ".when.children", "and/or 至少需要一个子条件");
      }
      children.forEach((child, index) =>
        this._validateCondition(child, Object.assign({}, ctx, { path: ctx.path + ".when.children." + index }), addError),
      );
      return;
    }
    if (op === "not") {
      const child = Array.isArray(node.children) ? node.children[0] : node.child;
      if (!child) addError("INVALID_CONDITION", ctx.path + ".when", "not 需要一个子条件");
      else this._validateCondition(child, Object.assign({}, ctx, { path: ctx.path + ".when" }), addError);
      return;
    }
    if (op === "changed" || op === "rising_edge" || op === "falling_edge" || op === "quality_is" || ["eq", "ne", "gt", "gte", "lt", "lte"].includes(op)) {
      if (typeof node.point !== "string" || !node.point) {
        addError("INVALID_CONDITION", ctx.path + ".when.point", "条件必须引用测点");
        return;
      }
      if (ctx.global) {
        if (node.point.indexOf(".") < 0 || !ctx.pointIndex.has(node.point)) {
          addError("MISSING_REFERENCE", ctx.path + ".when.point", "全局规则测点必须为 device.point 且已存在：" + node.point);
        }
      } else if (node.point.indexOf(".") >= 0) {
        if (!ctx.pointIndex.has(node.point)) {
          addError("MISSING_REFERENCE", ctx.path + ".when.point", "引用的测点不存在：" + node.point);
        }
      } else if (!ctx.pointIds.has(node.point)) {
        addError("MISSING_REFERENCE", ctx.path + ".when.point", "模板内测点不存在：" + node.point);
      }
      if (op === "quality_is" && !QUALITY_STATES.includes(node.value)) {
        addError("INVALID_QUALITY", ctx.path + ".when.value", "quality_is 的值必须是合法质量状态");
      }
      if (["eq", "ne", "gt", "gte", "lt", "lte"].includes(op) && !("value" in node)) {
        addError("INVALID_CONDITION", ctx.path + ".when.value", "比较条件必须提供 value");
      }
    }
  }

  _validateRule(rule, ctx, addError, addWarning, devicesById, pointIndex, templatesByKey) {
    if (!rule.type || !["conditional_task", "event_task", "set_virtual_point", "trigger_control"].includes(rule.type)) {
      addError("INVALID_RULE_TYPE", ctx.path + ".type", "未知规则动作类型", rule.id);
      return;
    }
    const conditionContext = Object.assign({}, ctx, { pointIndex, devicesById, templatesByKey });
    this._validateCondition(rule.when, conditionContext, addError);
    let template = ctx.template || null;
    let device = null;
    if (ctx.global) {
      if (rule.target_device_id) {
        device = devicesById.get(rule.target_device_id) || null;
        if (!device) {
          addError("MISSING_REFERENCE", ctx.path + ".target_device_id", "目标设备不存在：" + rule.target_device_id, rule.id);
        } else {
          template = templatesByKey.get(String(device.template_id) + "@" + String(device.template_version)) || null;
        }
      } else if (rule.type !== "conditional_task" && rule.type !== "event_task" && rule.type !== "set_virtual_point" && rule.type !== "trigger_control") {
        // 无动作目标；保持宽松
      } else {
        addError("MISSING_REFERENCE", ctx.path + ".target_device_id", "跨设备规则必须指定 target_device_id", rule.id);
      }
    }
    const taskIds = ctx.taskIds || new Set((template ? template.tasks || [] : []).map((item) => item.id));
    const virtualIds = ctx.pointIds
      ? ctx.pointIds
      : new Set((template ? template.virtual_points || [] : []).map((item) => item.id));
    const controlIds = ctx.controlIds || new Set((template ? template.control_templates || [] : []).map((item) => item.id));
    if (rule.type === "conditional_task" || rule.type === "event_task") {
      if (!rule.target_task_id) {
        addError("MISSING_REFERENCE", ctx.path + ".target_task_id", "规则必须指定 target_task_id", rule.id);
      } else if (!taskIds.has(rule.target_task_id)) {
        addError("MISSING_REFERENCE", ctx.path + ".target_task_id", "目标任务不存在：" + rule.target_task_id, rule.id);
      }
    } else if (rule.type === "set_virtual_point") {
      if (!rule.target_point_id) {
        addError("MISSING_REFERENCE", ctx.path + ".target_point_id", "规则必须指定 target_point_id", rule.id);
      } else if (!virtualIds.has(rule.target_point_id)) {
        addError("MISSING_REFERENCE", ctx.path + ".target_point_id", "目标虚拟点不存在：" + rule.target_point_id, rule.id);
      }
    } else if (rule.type === "trigger_control") {
      if (!rule.control_template_id) {
        addError("MISSING_REFERENCE", ctx.path + ".control_template_id", "规则必须指定 control_template_id", rule.id);
      } else if (!controlIds.has(rule.control_template_id)) {
        addError("MISSING_REFERENCE", ctx.path + ".control_template_id", "控制模板不存在：" + rule.control_template_id, rule.id);
      }
      if (rule.cooldown_ms !== undefined && Number(rule.cooldown_ms) < 1000) {
        addWarning("CONTROL_COOLDOWN", ctx.path + ".cooldown_ms", "自动控制冷却建议 ≥ 1000ms", rule.id);
      }
    }
  }

  _validateScript(script, ctx, addError, addWarning, pointIndex, templatesByKey) {
    const trigger = script.trigger || {};
    if (!["on_point_change", "on_interval", "on_control"].includes(trigger.mode)) {
      addError("INVALID_TRIGGER", ctx.path + ".trigger.mode", "未知脚本触发方式", script.id);
    }
    if (trigger.mode === "on_point_change") {
      const points = Array.isArray(trigger.points) ? trigger.points : [];
      if (!points.length) addError("INVALID_TRIGGER", ctx.path + ".trigger.points", "脚本需监听至少一个测点", script.id);
      for (const ref of points) {
        if (ctx.global) {
          if (typeof ref !== "string" || ref.indexOf(".") < 0 || !pointIndex.has(ref)) {
            addError("MISSING_REFERENCE", ctx.path + ".trigger.points", "脚本监听测点不存在：" + ref, script.id);
          }
        } else if (typeof ref === "string" && ref.indexOf(".") < 0) {
          if (!ctx.pointIds.has(ref)) {
            addError("MISSING_REFERENCE", ctx.path + ".trigger.points", "模板内测点不存在：" + ref, script.id);
          }
        } else if (!pointIndex.has(ref)) {
          addError("MISSING_REFERENCE", ctx.path + ".trigger.points", "脚本监听测点不存在：" + ref, script.id);
        }
      }
    } else if (trigger.mode === "on_interval") {
      if (!Number.isFinite(Number(trigger.interval_ms)) || Number(trigger.interval_ms) < 500) {
        addError("INVALID_INTERVAL", ctx.path + ".trigger.interval_ms", "脚本周期不得小于 500ms", script.id);
      }
    } else if (trigger.mode === "on_control") {
      const controlId = trigger.control_template_id;
      if (!controlId) {
        addError("MISSING_REFERENCE", ctx.path + ".trigger.control_template_id", "on_control 脚本需绑定控制模板", script.id);
      } else if (ctx.global) {
        let found = false;
        for (const template of templatesByKey.values()) {
          if ((template.control_templates || []).some((item) => item.id === controlId)) {
            found = true;
            break;
          }
        }
        if (!found) {
          addError("MISSING_REFERENCE", ctx.path + ".trigger.control_template_id", "控制模板不存在：" + controlId, script.id);
        }
      } else if (!ctx.controlIds.has(controlId)) {
        addError("MISSING_REFERENCE", ctx.path + ".trigger.control_template_id", "模板内控制模板不存在：" + controlId, script.id);
      }
    }
    if (typeof script.code !== "string" || !script.code.trim()) {
      addWarning("EMPTY_SCRIPT", ctx.path + ".code", "脚本代码为空", script.id);
    }
  }

  _validateSlave(slave, addError, addWarning, pointIndex, devicesById, templatesByKey) {
    if (slave === undefined) return;
    if (!isPlainObject(slave)) {
      addError("INVALID_TYPE", "modbus_slave", "modbus_slave 必须为对象");
      return;
    }
    const unitId = Number(slave.unit_id);
    if (!Number.isInteger(unitId) || unitId < 1 || unitId > 247) {
      addError("SLAVE_UNIT_RANGE", "modbus_slave.unit_id", "unit_id 必须在 1–247");
    }
    for (const field of ["status_base_address", "quality_base_address"]) {
      if (slave[field] !== undefined) {
        const value = Number(slave[field]);
        if (!Number.isInteger(value) || value < 0 || value > 65535) {
          addError("INVALID_ADDRESS", "modbus_slave." + field, field + " 必须在 0–65535");
        }
      }
    }
    if (slave.enabled !== undefined && typeof slave.enabled !== "boolean") {
      addError("INVALID_TYPE", "modbus_slave.enabled", "enabled 必须为布尔值");
    }
    const mappings = Array.isArray(slave.mappings) ? slave.mappings : [];
    if (!Array.isArray(slave.mappings)) {
      addError("INVALID_TYPE", "modbus_slave.mappings", "mappings 必须为数组");
      return;
    }
    if (!slave.enabled && mappings.length) {
      addWarning("SLAVE_DISABLED_WITH_MAPPINGS", "modbus_slave", "从站已关闭但仍有映射配置");
    }
    this._validateSlaveMappings(mappings, addError, addWarning, pointIndex, devicesById, templatesByKey, "modbus_slave.mappings");
  }

  _validateSlaveMappings(mappings, addError, addWarning, pointIndex, devicesById, templatesByKey, prefix) {
    const intervalByType = new Map();
    const registers = [];
    const ids = new Set();
    for (const mapping of mappings) {
      if (!mapping || typeof mapping !== "object") {
        addError("INVALID_ENTITY", prefix + ".?", "映射必须为对象");
        continue;
      }
      const path = prefix + "." + (mapping.id || "?");
      if (!ID_RE.test(String(mapping.id || ""))) {
        addError("INVALID_ID", path, "映射 ID 格式非法", mapping.id);
      }
      if (ids.has(mapping.id)) addError("DUPLICATE_ID", path, "映射 ID 重复", mapping.id);
      ids.add(mapping.id);
      if (!REGISTER_TYPES.includes(mapping.register_type)) {
        addError("INVALID_REGISTER_TYPE", path + ".register_type", "未知寄存器类型", mapping.id);
      }
      const address = Number(mapping.address);
      const regCount = Number(mapping.reg_count === undefined ? 1 : mapping.reg_count);
      if (!Number.isInteger(address) || address < 0 || address > 65535) {
        addError("INVALID_ADDRESS", path + ".address", "映射地址必须在 0–65535", mapping.id);
      }
      if (!Number.isInteger(regCount) || regCount < 1) {
        addError("INVALID_REG_COUNT", path + ".reg_count", "reg_count 必须为正整数", mapping.id);
      }
      if (Number.isInteger(address) && Number.isInteger(regCount) && regCount > 0) {
        if (address + regCount > 65536) {
          addError("ADDRESS_RANGE", path, "映射区间越过 65536", mapping.id);
        }
        registers.push({ mapping, start: address, end: address + regCount });
        if (!intervalByType.has(mapping.register_type)) intervalByType.set(mapping.register_type, []);
        intervalByType.get(mapping.register_type).push({
          id: mapping.id,
          start: address,
          end: address + regCount,
        });
      }
      if (mapping.data_type && !DATA_TYPES.includes(mapping.data_type)) {
        addError("INVALID_DATA_TYPE", path + ".data_type", "未知数据类型", mapping.id);
      }
      if (mapping.byte_order && !BYTE_ORDERS.includes(mapping.byte_order)) {
        addError("INVALID_BYTE_ORDER", path + ".byte_order", "未知字节序", mapping.id);
      }
      if (mapping.register_type === "coil" || mapping.register_type === "discrete") {
        if (mapping.data_type !== "bool") {
          addError("FC_INCOMPATIBLE", path + ".data_type", "线圈/离散输入映射只允许 bool", mapping.id);
        }
      }
      const access = mapping.access || "ro";
      if (!["ro", "wo", "rw"].includes(access)) {
        addError("INVALID_ACCESS", path + ".access", "access 仅支持 ro/wo/rw", mapping.id);
      }
      if (access === "ro" || access === "rw") {
        if (!mapping.source_point) {
          addError("MISSING_REFERENCE", path + ".source_point", "只读/读写映射必须提供 source_point", mapping.id);
        } else if (!pointIndex.has(mapping.source_point)) {
          addError("MISSING_REFERENCE", path + ".source_point", "源测点不存在：" + mapping.source_point, mapping.id);
        }
      }
      if (access === "wo" || access === "rw") {
        const binding = mapping.control_binding;
        if (!binding) {
          addError("SLAVE_WRITE_BINDING_MISSING", path + ".control_binding", "写映射必须绑定 control_binding", mapping.id);
        } else {
          const device = devicesById.get(binding.device_id);
          if (!device) {
            addError("MISSING_REFERENCE", path + ".control_binding.device_id", "控制绑定设备不存在", mapping.id);
          } else {
            const template = templatesByKey.get(
              String(device.template_id) + "@" + String(device.template_version),
            );
            const control = template
              ? (template.control_templates || []).find((item) => item.id === binding.control_template_id)
              : null;
            if (!control) {
              addError("MISSING_REFERENCE", path + ".control_binding.control_template_id", "控制模板不存在", mapping.id);
            } else if (!(control.params || []).some((item) => item.name === binding.param_name)) {
              addError("MISSING_REFERENCE", path + ".control_binding.param_name", "控制参数不存在：" + binding.param_name, mapping.id);
            }
          }
          if (binding.status_register !== undefined) {
            const reg = Number(binding.status_register);
            if (!Number.isInteger(reg) || reg < 0 || reg > 65535) {
              addError("INVALID_ADDRESS", path + ".control_binding.status_register", "状态寄存器地址非法", mapping.id);
            }
          }
        }
      }
      if (mapping.quality_register !== undefined) {
        const reg = Number(mapping.quality_register);
        if (!Number.isInteger(reg) || reg < 0 || reg > 65535) {
          addError("INVALID_ADDRESS", path + ".quality_register", "质量寄存器地址非法", mapping.id);
        }
      }
    }
    for (const [type, intervals] of intervalByType.entries()) {
      intervals.sort((a, b) => a.start - b.start || a.end - b.end);
      for (let i = 0; i < intervals.length; i += 1) {
        for (let j = i + 1; j < intervals.length; j += 1) {
          if (intervals[j].start >= intervals[i].end) break;
          addError(
            "SLAVE_RANGE_OVERLAP",
            prefix + "." + intervals[j].id,
            "映射区间 [" + intervals[i].start + ", " + intervals[i].end + ") 与 [" + intervals[j].start + ", " + intervals[j].end + ") 重叠（" + type + "）",
            intervals[j].id,
          );
        }
      }
    }
    const statusRegisters = [];
    const qualityRegisters = [];
    for (const mapping of mappings) {
      if (mapping && mapping.control_binding && mapping.control_binding.status_register !== undefined) {
        statusRegisters.push({ id: mapping.id, reg: Number(mapping.control_binding.status_register) });
      }
      if (mapping && mapping.quality_register !== undefined) {
        qualityRegisters.push({ id: mapping.id, reg: Number(mapping.quality_register) });
      }
    }
    for (const reg of [...statusRegisters, ...qualityRegisters]) {
      for (const item of registers) {
        if (item.start <= reg.reg && reg.reg < item.end) {
          addError(
            "SLAVE_RANGE_OVERLAP",
            prefix + "." + item.mapping.id,
            "映射区间与状态/质量寄存器 " + reg.reg + " 重叠",
            item.mapping.id,
          );
        }
      }
    }
  }

  _validateMappings(mappings) {
    const errors = [];
    const warnings = [];
    const addError = (code, path, message, entityId) =>
      errors.push(entityId ? { code, path, message, entity_id: entityId } : { code, path, message });
    const addWarning = (code, path, message, entityId) =>
      warnings.push(entityId ? { code, path, message, entity_id: entityId } : { code, path, message });
    const draft = this._draft();
    const pointIndex = this._buildPointIndex(draft);
    const devicesById = new Map((draft.devices || []).map((item) => [item.id, item]));
    const templatesByKey = new Map(
      (draft.templates || []).map((item) => [String(item.id) + "@" + String(item.version), item]),
    );
    const list = Array.isArray(mappings)
      ? mappings
      : ((draft.modbus_slave && draft.modbus_slave.mappings) || []);
    if (!Array.isArray(list)) {
      addError("INVALID_TYPE", "mappings", "mappings 必须为数组");
    } else {
      this._validateSlaveMappings(list, addError, addWarning, pointIndex, devicesById, templatesByKey, "modbus_slave.mappings");
    }
    return { valid: errors.length === 0, errors, warnings, checked_at: nowMs() };
  }

  /* ------------------------------ 设备与拓扑 ------------------------------ */

  _findChannel(channelId, config) {
    const bundle = config || this._draft();
    return (bundle.channels || []).find((item) => item.id === channelId) || null;
  }

  _findDevice(deviceId, config) {
    const bundle = config || this._draft();
    return (bundle.devices || []).find((item) => item.id === deviceId) || null;
  }

  _findTarget(targetId, config) {
    const bundle = config || this._draft();
    return (bundle.forward_targets || []).find((item) => item.id === targetId) || null;
  }

  _findTemplateRecord(templateId, version, config) {
    const bundle = config || this._draft();
    const list = (bundle.templates || []).filter((item) => item.id === templateId);
    if (!list.length) return null;
    if (version !== undefined && version !== null && version !== "") {
      return list.find((item) => item.version === version) || null;
    }
    const referenced = (bundle.devices || []).find((item) => item.template_id === templateId);
    if (referenced) {
      const found = list.find((item) => item.version === referenced.template_version);
      if (found) return found;
    }
    return list[0];
  }

  _runtimePoint(key) {
    return this.state.runtime.pointRuntime[key] || null;
  }

  _pointView(device, template, point, options = {}) {
    const draft = this._draft();
    const key = device.id + "." + point.id;
    const entry = this._runtimePoint(key) || {
      value: null,
      value_str: "",
      raw: null,
      raw_str: "",
      quality: "init",
      sampled_at: null,
      last_good_value: null,
      last_good_str: "",
      last_good_at: null,
    };
    const task = (template.tasks || []).find((item) => item.id === point.task_id) || null;
    const overrideHistory =
      device.overrides &&
      device.overrides.point_history &&
      device.overrides.point_history[point.id];
    const base = {
      key,
      device_id: device.id,
      device_name: device.name,
      point_id: point.id,
      name: point.name,
      task_id: point.task_id || "",
      task_name: task ? task.name : options.virtual ? "虚拟点" : "",
      task_mode: task ? task.mode : options.virtual ? "event" : "periodic",
      address: options.virtual ? null : point.address,
      data_type: point.data_type,
      byte_order: point.byte_order || "ABCD",
      bit_offset: point.bit_offset === undefined ? null : point.bit_offset,
      scale: point.scale === undefined ? 1 : point.scale,
      offset: point.offset === undefined ? 0 : point.offset,
      formula: point.formula || "",
      unit: point.unit || "",
      min_valid: point.min_valid === undefined ? null : point.min_valid,
      max_valid: point.max_valid === undefined ? null : point.max_valid,
      stale_after_ms: point.stale_after_ms === undefined ? null : point.stale_after_ms,
      history: clone(overrideHistory || point.history || { policy: "none" }),
      raw: entry.raw,
      raw_str: entry.raw_str,
      value: entry.value,
      value_str: entry.value_str,
      quality: entry.quality,
      sampled_at: entry.sampled_at,
      last_good_value: entry.last_good_value,
      last_good_str: entry.last_good_str,
      last_good_at: entry.last_good_at,
      is_64bit: is64BitType(point.data_type),
      is_virtual: !!options.virtual,
      depends_on: options.virtual ? clone(point.depends_on || []) : [],
      expression: options.virtual ? point.expression || "" : "",
    };
    if (options.virtual) {
      base.source = point.source || "expression";
      base.history = clone(point.history || { policy: "none" });
    }
    return base;
  }

  _devicePoints(device, template) {
    const points = [];
    for (const point of template.points || []) points.push(this._pointView(device, template, point, {}));
    for (const point of template.virtual_points || []) {
      points.push(this._pointView(device, template, point, { virtual: true }));
    }
    return points;
  }

  _deviceSummary(device, channel, config) {
    const template = this._findTemplateRecord(device.template_id, device.template_version, config);
    const status = this.state.runtime.deviceStatus[device.id] || null;
    const points = template ? this._devicePoints(device, template) : [];
    // “异常测点”只统计通信异常/无效/过期；paused 与 init 属于未更新状态，
    // 不应让整棵树上的设备都出现红色异常点。
    const bad = points.filter((point) => ["bad_comm", "invalid", "stale"].includes(point.quality)).length;
    let health = status ? status.health : "probing";
    if (device.enabled === false) health = "disabled";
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
      fail_count: status ? status.fail_count : 0,
      point_count: points.length,
      bad_point_count: bad,
      success_rate: status ? status.success_rate : 0,
      last_success_at: status ? status.last_success_at : null,
      last_error: status ? status.last_error || "" : "",
    };
  }

  _channelView(channel, config) {
    const runtime = this.state.runtime.channelStatus[channel.id] || null;
    const devices = (config.devices || []).filter((device) => device.channel_id === channel.id);
    const summaries = devices.map((device) => this._deviceSummary(device, channel, config));
    const online = summaries.filter((item) => item.health !== "offline" && item.health !== "disabled").length;
    let status = runtime ? runtime.status : "idle";
    if (channel.enabled === false) status = "disabled";
    const stats = runtime && runtime.stats
      ? clone(runtime.stats)
      : { total: 0, ok: 0, timeout: 0, crc_err: 0, exception: 0, io_err: 0, min_ms: 0, avg_ms: 0, p95_ms: 0 };
    return {
      id: channel.id,
      name: channel.name,
      enabled: channel.enabled !== false,
      mode: channel.mode,
      serial: clone(channel.serial),
      network: clone(channel.network),
      timing: clone(channel.timing || {}),
      status,
      status_detail: runtime ? runtime.status_detail || "" : "等待运行态",
      device_count: devices.length,
      online_count: online,
      success_rate: runtime ? runtime.success_rate : stats.total ? roundTo((stats.ok / stats.total) * 100, 1) : 0,
      p95_ms: runtime ? runtime.p95_ms : stats.p95_ms,
      last_error: runtime ? runtime.last_error || "" : "",
      stats,
      devices: summaries,
    };
  }

  _getTopologySnapshot() {
    const draft = this._draft();
    const channels = (draft.channels || []).map((channel) => this._channelView(channel, draft));
    const devices = [];
    for (const channel of channels) devices.push(...channel.devices);
    return {
      scenario: this.scenario,
      generated_at: nowMs(),
      revision: this._config().active_revision,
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

  _getChannelDetail(channelId) {
    const draft = this._draft();
    const channel = this._findChannel(channelId, draft);
    if (!channel) {
      throw this._fail("NOT_FOUND", "通道不存在：" + channelId, { channel_id: channelId }, 404);
    }
    return this._channelView(channel, draft);
  }

  _getDeviceDetail(deviceId) {
    const draft = this._draft();
    const device = this._findDevice(deviceId, draft);
    if (!device) {
      throw this._fail("NOT_FOUND", "设备不存在：" + deviceId, { device_id: deviceId }, 404);
    }
    const channel = this._findChannel(device.channel_id, draft);
    const template = this._findTemplateRecord(device.template_id, device.template_version, draft);
    const status = this.state.runtime.deviceStatus[device.id] || null;
    const points = template ? this._devicePoints(device, template) : [];
    const tasks = [];
    if (template) {
      for (const task of template.tasks || []) {
        const runtime = this._taskRuntime(device.id, task.id) || {};
        const override =
          device.overrides &&
          device.overrides.task_intervals_ms &&
          device.overrides.task_intervals_ms[task.id];
        tasks.push({
          id: task.id,
          name: task.name,
          mode: task.mode,
          function_code: task.function_code,
          start_address: task.start_address,
          quantity: task.quantity,
          interval_ms: task.interval_ms,
          effective_interval_ms: override === undefined ? task.interval_ms : override,
          enabled: runtime.enabled === undefined ? task.enabled !== false : !!runtime.enabled,
          priority: task.priority || "normal",
          last_duration_ms: runtime.last_duration_ms || 0,
          last_status: runtime.last_status || "idle",
          last_run_at: runtime.last_run_at === undefined ? null : runtime.last_run_at,
          last_error: runtime.last_error || "",
        });
      }
    }
    const controls = [];
    if (template) {
      for (const control of template.control_templates || []) {
        const preconditions = (control.preconditions || []).map((precondition) => {
          const pointRef = String(precondition.point || "");
          const key = pointRef.indexOf(".") >= 0 ? pointRef : device.id + "." + pointRef;
          const entry = this._runtimePoint(key);
          const pointDef = this._findPointDefinition(template, pointRef);
          const quality = entry ? entry.quality : "init";
          const actual = entry ? entry.value : null;
          const requireGood = precondition.require_good_quality !== false;
          return {
            point: precondition.point,
            point_name: pointDef ? pointDef.name : precondition.point,
            op: precondition.op,
            value: precondition.value,
            require_good_quality: requireGood,
            satisfied: compareValues(actual, precondition.op, precondition.value, quality, requireGood),
            actual,
            quality,
          };
        });
        controls.push({
          id: control.id,
          name: control.name,
          description: control.description || "",
          params: clone(control.params || []),
          preconditions,
          steps: (control.steps || []).map((step) => this._controlStepSummary(step)),
          cleanup_steps: (control.cleanup_steps || []).map((step) => this._controlStepSummary(step)),
        });
      }
    }
    let health = status ? status.health : "probing";
    if (device.enabled === false) health = "disabled";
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
      health,
      fail_count: status ? status.fail_count : 0,
      last_success_at: status ? status.last_success_at : null,
      success_rate: status ? status.success_rate : 0,
      last_error: status ? status.last_error || "" : "",
      overrides: clone(device.overrides || { task_intervals_ms: {}, params: {} }),
      points,
      tasks,
      controls,
    };
  }

  _findPointDefinition(template, pointRef) {
    const id = String(pointRef || "").split(".").pop();
    return (
      (template.points || []).find((item) => item.id === id) ||
      (template.virtual_points || []).find((item) => item.id === id) ||
      null
    );
  }

  _controlStepSummary(step) {
    let summary = "";
    if (step.type === "modbus_write") {
      summary = "写 FC" + String(step.function_code).padStart(2, "0") + " @ " + step.address + " = " + step.value_expr;
    } else if (step.type === "delay") {
      summary = "等待 " + step.delay_ms + "ms";
    } else if (step.type === "read_back") {
      summary =
        "读回 FC" +
        String(step.function_code).padStart(2, "0") +
        " @ " +
        step.address +
        " 期望 " +
        step.expected_expr;
    } else if (step.type === "check_point") {
      summary = "检查 " + step.point + " " + step.op + " " + step.value;
    }
    return Object.assign({}, clone(step), { id: step.id, type: step.type, summary });
  }

  _getDevicePoints(deviceId, filter) {
    const draft = this._draft();
    const device = this._findDevice(deviceId, draft);
    if (!device) {
      throw this._fail("NOT_FOUND", "设备不存在：" + deviceId, { device_id: deviceId }, 404);
    }
    const template = this._findTemplateRecord(device.template_id, device.template_version, draft);
    if (!template) return [];
    let points = this._devicePoints(device, template);
    const normalized = typeof filter === "string" ? { quality: filter } : filter || {};
    if (normalized.include_virtual === false || normalized.virtual === false) {
      points = points.filter((point) => !point.is_virtual);
    }
    if (normalized.only_virtual) points = points.filter((point) => point.is_virtual);
    if (normalized.task_id) points = points.filter((point) => point.task_id === normalized.task_id);
    const quality = normalized.quality;
    if (quality && quality !== "all") {
      if (quality === "abnormal" || quality === "bad") {
        points = points.filter((point) => point.quality !== "good");
      } else {
        points = points.filter((point) => point.quality === quality);
      }
    }
    if (normalized.q) {
      const q = String(normalized.q).toLowerCase();
      points = points.filter(
        (point) =>
          String(point.name).toLowerCase().includes(q) ||
          String(point.point_id).toLowerCase().includes(q) ||
          String(point.key).toLowerCase().includes(q),
      );
    }
    if (Number.isFinite(Number(normalized.limit)) && Number(normalized.limit) > 0) {
      points = points.slice(0, Math.trunc(Number(normalized.limit)));
    }
    return points;
  }

  _triggerProbe(deviceId) {
    this._ensureWritable();
    const device = this._findDevice(deviceId);
    if (!device) {
      throw this._fail("NOT_FOUND", "设备不存在：" + deviceId, { device_id: deviceId }, 404);
    }
    const status = this.state.runtime.deviceStatus[device.id];
    if (device.enabled === false) return { accepted: false, health: "disabled" };
    if (!status) return { accepted: true, health: "probing" };
    if (this.scenario === "comm_faults" && device.id === "dev_meter_02") {
      status.health = "offline";
      status.fail_count += 1;
      status.last_error = "探测超时：设备仍不可达（每 5s 重试）";
      this.emit("health", this._healthSync());
      return { accepted: true, health: status.health };
    }
    status.health = "probing";
    status.last_error = "手动探测中…";
    this.probingDevice = device.id;
    this.emit("health", this._healthSync());
    return { accepted: true, health: status.health };
  }

  _resolvePendingProbe() {
    if (!this.probingDevice) return;
    const status = this.state.runtime.deviceStatus[this.probingDevice];
    if (status && status.health === "probing") {
      if (this.scenario === "comm_faults" && this.probingDevice === "dev_meter_02") {
        status.health = "offline";
        status.last_error = "探测超时：设备仍不可达";
      } else {
        status.health = "online";
        status.fail_count = 0;
        status.last_error = "";
        status.last_success_at = nowMs();
      }
    }
    this.probingDevice = null;
  }

  _getControlStatus(execId) {
    const control = (this.state.runtime.controls || []).find((item) => item.exec_id === execId);
    if (!control) {
      throw this._fail("NOT_FOUND", "控制执行记录不存在：" + execId, { exec_id: execId }, 404);
    }
    return clone(control);
  }

  _executeControl(request) {
    this._ensureWritable();
    if (this.scenario === "storage_degraded") {
      throw this._fail(
        "STORAGE_UNAVAILABLE",
        "磁盘剩余 12MB，控制审计无法落盘，拒绝控制请求",
        { scenario: this.scenario },
        503,
      );
    }
    const req = request || {};
    const deviceId = req.deviceId || req.device_id;
    const controlTemplateId = req.controlTemplateId || req.control_template_id;
    const draft = this._draft();
    const device = this._findDevice(deviceId, draft);
    if (!device) {
      throw this._fail("NOT_FOUND", "设备不存在：" + deviceId, { device_id: deviceId }, 404);
    }
    const template = this._findTemplateRecord(device.template_id, device.template_version, draft);
    if (!template) {
      throw this._fail("NOT_FOUND", "设备模板不存在：" + device.template_id, { device_id: deviceId }, 404);
    }
    const controlTemplate = (template.control_templates || []).find((item) => item.id === controlTemplateId);
    if (!controlTemplate) {
      throw this._fail(
        "NOT_FOUND",
        "控制模板不存在：" + controlTemplateId,
        { device_id: deviceId, control_template_id: controlTemplateId },
        404,
      );
    }
    const idempotencyKey = req.idempotencyKey || req.idempotency_key || "";
    if (idempotencyKey) {
      const existing = (this.state.runtime.controls || []).find(
        (item) => item.idempotency_key === idempotencyKey,
      );
      if (existing) return clone(existing);
    }
    const status = this.state.runtime.deviceStatus[device.id];
    if (device.enabled === false || (status && (status.health === "offline" || status.health === "disabled"))) {
      throw this._fail(
        "DEVICE_OFFLINE",
        "目标设备离线或已停用，无法执行控制",
        { device_id: device.id, health: status ? status.health : "disabled" },
        503,
      );
    }
    for (const activeId of this.activeExecIds) {
      const active = (this.state.runtime.controls || []).find((item) => item.exec_id === activeId);
      if (active && active.device_id === device.id && (active.status === "accepted" || active.status === "running")) {
        throw this._fail(
          "CONTROL_BUSY",
          "目标设备已有在途控制，请稍后再试",
          { device_id: device.id, exec_id: active.exec_id },
          409,
        );
      }
    }

    const paramsResult = this._normalizeControlParams(controlTemplate, req.params || {});
    if (!paramsResult.ok) {
      return this._recordRejectedControl(device, controlTemplate, req, paramsResult.message, "PARAM_INVALID");
    }
    const preconditions = (controlTemplate.preconditions || []).map((precondition) => {
      const pointRef = String(precondition.point || "");
      const key = pointRef.indexOf(".") >= 0 ? pointRef : device.id + "." + pointRef;
      const entry = this._runtimePoint(key);
      const quality = entry ? entry.quality : "init";
      const actual = entry ? entry.value : null;
      const requireGood = precondition.require_good_quality !== false;
      return {
        point: precondition.point,
        quality,
        actual,
        satisfied: compareValues(actual, precondition.op, precondition.value, quality, requireGood),
      };
    });
    const failed = preconditions.find((item) => !item.satisfied);
    if (failed) {
      const message =
        "前置条件不满足：测点 " +
        failed.point +
        " 当前质量 " +
        failed.quality +
        "，实际值 " +
        String(failed.actual);
      return this._recordRejectedControl(device, controlTemplate, req, message, "PRECONDITION_FAILED");
    }

    const now = nowMs();
    const channel = this._findChannel(device.channel_id, draft);
    const execId = this._newExecId();
    const steps = this._buildControlSteps(device, channel, controlTemplate, paramsResult.params);
    const record = {
      exec_id: execId,
      idempotency_key: idempotencyKey,
      source: req.source || "api",
      device_id: device.id,
      device_name: device.name,
      control_template_id: controlTemplate.id,
      control_name: controlTemplate.name,
      params: paramsResult.params,
      status: "accepted",
      error_code: "",
      error_message: "",
      steps,
      cleanup_error: "",
      created_at: now,
      finished_at: null,
    };
    this.state.runtime.controls.unshift(clone(record));
    this.activeExecIds.add(execId);
    if (this.scenario === "comm_faults" && device.id === "dev_meter_01" && controlTemplate.id === "ctrl_trip_relay") {
      this.specialUnknown.add(execId);
    }
    this.emit("control", record);
    return clone(record);
  }

  _normalizeControlParams(controlTemplate, rawParams) {
    const params = {};
    for (const definition of controlTemplate.params || []) {
      const name = definition.name;
      let value = rawParams[name];
      if (value === undefined) value = definition.default;
      if ((value === undefined || value === null) && definition.required) {
        return { ok: false, message: "缺少必填参数：" + name };
      }
      if (value === undefined) value = definition.default;
      if (definition.type === "bool") {
        const boolean = normalizeBoolean(value);
        if (boolean === null) return { ok: false, message: "参数 " + name + " 必须为布尔值" };
        value = boolean;
      } else if (definition.type && definition.type !== "string") {
        const numeric = Number(value);
        if (!Number.isFinite(numeric)) return { ok: false, message: "参数 " + name + " 必须为数值" };
        value = numeric;
      }
      if (definition.min !== undefined && Number(value) < Number(definition.min)) {
        return { ok: false, message: "参数 " + name + " 小于最小值 " + definition.min };
      }
      if (definition.max !== undefined && Number(value) > Number(definition.max)) {
        return { ok: false, message: "参数 " + name + " 大于最大值 " + definition.max };
      }
      params[name] = value;
    }
    return { ok: true, params };
  }

  _recordRejectedControl(device, controlTemplate, req, message, code) {
    const now = nowMs();
    const record = {
      exec_id: this._newExecId(),
      idempotency_key: req.idempotencyKey || req.idempotency_key || "",
      source: req.source || "api",
      device_id: device.id,
      device_name: device.name,
      control_template_id: controlTemplate.id,
      control_name: controlTemplate.name,
      params: clone(req.params || {}),
      status: "rejected",
      error_code: code || "REJECTED",
      error_message: message,
      steps: [],
      cleanup_error: "",
      created_at: now,
      finished_at: now,
    };
    this.state.runtime.controls.unshift(clone(record));
    this.emit("control", record);
    return clone(record);
  }

  _newExecId() {
    this.controlSeq += 1;
    return (
      "exec_" +
      nowMs().toString(36).toUpperCase() +
      String(this.controlSeq).padStart(3, "0")
    );
  }

  _evalParamExpression(expression, params) {
    const text = String(expression === undefined ? "" : expression).trim();
    if (text.startsWith("params.")) {
      const name = text.slice("params.".length);
      return params[name];
    }
    if (text === "true") return true;
    if (text === "false") return false;
    if (text === "null") return null;
    if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
    const quoted = text.match(/^(['"])(.*)\1$/);
    if (quoted) return quoted[2];
    return evaluateExpression(text, params);
  }

  _buildControlSteps(device, channel, controlTemplate, params) {
    return (controlTemplate.steps || []).map((step) => {
      const out = {
        step_id: step.id,
        type: step.type,
        status: "pending",
        started_at: null,
        finished_at: null,
        raw_tx_hex: "",
        raw_rx_hex: "",
        error: "",
      };
      const frames = this._buildStepFrames(device, channel, step, params);
      if (frames) {
        out.raw_tx_hex = frames.tx;
        out.raw_rx_hex = frames.rx;
      }
      return out;
    });
  }

  _buildStepFrames(device, channel, step, params) {
    if (!channel || !device) return null;
    const transactionId = channel.mode === "tcp" ? this._nextTxId(channel.id) : undefined;
    if (step.type === "modbus_write") {
      const fc = Number(step.function_code) || 6;
      const address = Number(step.address) || 0;
      let value = this._evalParamExpression(step.value_expr, params);
      let payload;
      if (fc === 5) {
        const flag = normalizeBoolean(value);
        payload = [Math.floor(address / 256) & 0xff, address & 0xff, flag ? 0xff : 0x00, 0x00];
      } else if (fc === 6) {
        const numeric = Math.round(Number(value));
        payload = [Math.floor(address / 256) & 0xff, address & 0xff, Math.floor(numeric / 256) & 0xff, numeric & 0xff];
      } else {
        payload = [Math.floor(address / 256) & 0xff, address & 0xff, 0x00, 0x01, 0x02, 0x00, 0x01];
      }
      const tx = this._channelHex(channel, fc, payload, device, transactionId);
      const rx = this._channelHex(channel, fc, payload, device, transactionId);
      return { tx, rx };
    }
    if (step.type === "read_back") {
      const fc = Number(step.function_code) || 3;
      const address = Number(step.address) || 0;
      const expected = this._evalParamExpression(step.expected_expr, params);
      const payload = [Math.floor(address / 256) & 0xff, address & 0xff, 0x00, 0x01];
      const tx = this._channelHex(channel, fc, payload, device, transactionId);
      let data;
      if (fc === 1 || fc === 2) {
        const flag = normalizeBoolean(expected);
        data = [1, flag ? 0x01 : 0x00];
      } else {
        const numeric = Math.round(Number(expected)) || 0;
        data = [2, Math.floor(numeric / 256) & 0xff, numeric & 0xff];
      }
      const rx = this._channelHex(channel, fc, data, device, transactionId);
      return { tx, rx };
    }
    return null;
  }

  _advanceControls(now) {
    for (const control of this.state.runtime.controls || []) {
      if (control.status !== "accepted" && control.status !== "running") continue;
      const isSpecial = this.specialUnknown.has(control.exec_id);
      if (isSpecial) {
        if (control.status === "accepted") {
          control.status = "running";
          const first = control.steps[0];
          if (first) {
            first.status = "running";
            first.started_at = now;
          }
        } else {
          let marked = false;
          for (const step of control.steps) {
            if (step.status === "running" || step.status === "pending") {
              step.status = "unknown_timeout";
              step.started_at = step.started_at || now;
              step.finished_at = now;
              step.error = step.error || "写后等待应答超时，结果未知";
              if (!step.raw_rx_hex) step.raw_rx_hex = "";
              marked = true;
              break;
            }
          }
          control.status = "unknown_timeout";
          control.error_code = "UNKNOWN_TIMEOUT";
          control.error_message =
            "modbus_write 已发出但等待应答超时，设备可能已执行动作，禁止自动重试" +
            (marked ? "" : "");
          control.finished_at = now;
          this.activeExecIds.delete(control.exec_id);
          this.specialUnknown.delete(control.exec_id);
          this.emit("control", control);
          continue;
        }
        this.emit("control", control);
        continue;
      }
      if (control.status === "accepted") {
        control.status = "running";
        const first = (control.steps || []).find((step) => step.status === "pending");
        if (first) {
          first.status = "running";
          first.started_at = now;
        }
        this.emit("control", control);
        continue;
      }
      const running = (control.steps || []).find((step) => step.status === "running");
      if (running) {
        running.status = "succeeded";
        running.finished_at = now;
      }
      const next = (control.steps || []).find((step) => step.status === "pending");
      if (next) {
        next.status = "running";
        next.started_at = now;
      } else {
        control.status = "succeeded";
        control.finished_at = now;
        control.error_code = "";
        control.error_message = "";
        this.activeExecIds.delete(control.exec_id);
      }
      this.emit("control", control);
    }
  }

  /* ------------------------------ 报文与抓包 ------------------------------ */

  _nextTxId(channelId) {
    const next = (this.txIds.get(channelId) || 0) + 1;
    this.txIds.set(channelId, next % 0xffff);
    return next;
  }

  _channelHex(channel, functionCode, payload, device, transactionId) {
    const fc = Number(functionCode) & 0xff;
    const bytes = (payload || []).map((byte) => Number(byte) & 0xff);
    if (channel.mode === "tcp") {
      const txId = transactionId === undefined ? this._nextTxId(channel.id) : transactionId;
      const pdu = [fc, ...bytes];
      const length = pdu.length + 1;
      const frame = [
        Math.floor(txId / 256) & 0xff,
        txId & 0xff,
        0x00,
        0x00,
        Math.floor(length / 256) & 0xff,
        length & 0xff,
        Number(device.slave_id) & 0xff,
        ...pdu,
      ];
      return fmtHex(Uint8Array.from(frame));
    }
    const body = [Number(device.slave_id) & 0xff, fc, ...bytes];
    const crc = crc16Modbus(Uint8Array.from(body));
    const value = crc === null ? 0 : crc;
    body.push(value & 0xff, (value >>> 8) & 0xff);
    return fmtHex(Uint8Array.from(body));
  }

  _frameSource(channel, device, slaveId, functionCode, direction, hex, duration, result, errorMsg, source, ts) {
    return {
      seq: 0,
      ts,
      direction,
      channel_id: channel.id,
      channel_name: channel.name,
      mode: channel.mode,
      device_id: device.id,
      device_name: device.name,
      slave_id: slaveId,
      source,
      fc: functionCode,
      hex,
      duration_ms: duration,
      result,
      error_msg: errorMsg || "",
    };
  }

  _addFrame(frame) {
    const runtime = this.state.runtime;
    this.frameSeq += 1;
    frame.seq = this.frameSeq;
    runtime.frames.push(frame);
    const capacity =
      Number(this._draft().system && this._draft().system.diag_ring_capacity) || 2000;
    if (runtime.frames.length > capacity) {
      runtime.frames.splice(0, runtime.frames.length - capacity);
    }
    return frame;
  }

  _recordChannelStats(channelId, deviceId, category, duration) {
    const runtime = this.state.runtime;
    const state = runtime.channelStatus[channelId];
    if (runtime.metrics) {
      if (category === "timeout") runtime.metrics.timeouts_total = (Number(runtime.metrics.timeouts_total) || 0) + 1;
      if (category === "crc_err") runtime.metrics.crc_errors_total = (Number(runtime.metrics.crc_errors_total) || 0) + 1;
    }
    if (state && state.stats) {
      const stats = state.stats;
      stats.total += 1;
      if (category === "ok") stats.ok += 1;
      else if (category === "timeout") stats.timeout += 1;
      else if (category === "crc_err") stats.crc_err += 1;
      else if (category === "exception") stats.exception += 1;
      else stats.io_err += 1;
      if (duration > 0) {
        stats.min_ms = stats.min_ms ? Math.min(stats.min_ms, duration) : duration;
        stats.avg_ms = roundTo(stats.avg_ms * 0.95 + duration * 0.05, 1);
        stats.p95_ms = Math.max(stats.p95_ms, Math.round(duration * 1.4));
      }
      state.success_rate = stats.total ? roundTo((stats.ok / stats.total) * 100, 1) : 0;
      state.p95_ms = stats.p95_ms;
      state.last_poll_at = nowMs();
    }
    const deviceState = runtime.deviceStatus[deviceId];
    if (deviceState) {
      if (category === "ok") {
        deviceState.last_success_at = nowMs();
        if (deviceState.health === "online") {
          deviceState.fail_count = 0;
          deviceState.last_error = "";
        }
      } else {
        deviceState.fail_count += 1;
        deviceState.last_error = category === "timeout" ? "响应超时" : category === "crc_err" ? "CRC 校验失败" : "从站异常响应";
      }
    }
  }

  _pickTickTarget(preferOffline) {
    const config = this._active();
    const templates = new Map(
      (config.templates || []).map((item) => [item.id + "@" + item.version, item]),
    );
    const candidates = [];
    for (const channel of config.channels || []) {
      if (channel.enabled === false) continue;
      for (const device of config.devices || []) {
        if (device.channel_id !== channel.id || device.enabled === false) continue;
        const template = templates.get(device.template_id + "@" + device.template_version);
        if (!template) continue;
        candidates.push({ channel, device, template });
      }
    }
    if (!candidates.length) return null;
    if (preferOffline) {
      const offline = candidates.find((item) => {
        const status = this.state.runtime.deviceStatus[item.device.id];
        return status && status.health === "offline";
      });
      if (offline) return offline;
    }
    const index = (this.tickCount * 7 + this.rngInt(13)) % candidates.length;
    return candidates[index];
  }

  rngInt(max) {
    return Math.floor(this._rng() * Math.max(1, max));
  }

  _tickTaskFor(template) {
    const tasks = (template.tasks || []).filter(
      (task) => task.enabled !== false && READ_FCS.has(Number(task.function_code)),
    );
    if (!tasks.length) return { function_code: 3, start_address: 0, quantity: 2 };
    return tasks[this.rngInt(tasks.length)];
  }

  _buildTickTransaction(target, failureType) {
    if (!target) return null;
    const { channel, device, template } = target;
    const task = this._tickTaskFor(template);
    const fc = Number(task.function_code) || 3;
    const start = Number(task.start_address) || 0;
    const quantity = Math.max(1, Number(task.quantity) || 1);
    const txPayload = [
      Math.floor(start / 256) & 0xff,
      start & 0xff,
      Math.floor(quantity / 256) & 0xff,
      quantity & 0xff,
    ];
    const transactionId = channel.mode === "tcp" ? this._nextTxId(channel.id) : undefined;
    const txHex = this._channelHex(channel, fc, txPayload, device, transactionId);
    const duration =
      channel.mode === "tcp" ? 2 + this.rngInt(16) : 6 + this.rngInt(30);
    const now = nowMs();
    const source = failureType === "timeout" && this.scenario === "comm_faults" ? "probe" : "poll";
    const frames = [];
    if (failureType === "timeout") {
      frames.push(
        this._frameSource(
          channel,
          device,
          device.slave_id,
          fc,
          "tx",
          txHex,
          channel.timing ? channel.timing.read_timeout_ms : 500,
          "timeout",
          "响应超时（read_timeout_ms=" + (channel.timing ? channel.timing.read_timeout_ms : 500) + "ms）",
          source,
          now,
        ),
      );
      return { frames, category: "timeout", duration };
    }
    let rxHex;
    let rxResult = "ok";
    let rxError = "";
    if (failureType === "exception") {
      rxHex = this._channelHex(channel, (fc | 0x80) & 0xff, [0x02], device, transactionId);
      rxResult = "exception";
      rxError = "从站异常响应 0x02 Illegal Data Address";
    } else if (failureType === "crc_err" && channel.mode !== "tcp") {
      const byteCount = fc === 1 || fc === 2 ? Math.ceil(quantity / 8) : quantity * 2;
      const payload = [byteCount];
      for (let i = 0; i < byteCount; i += 1) payload.push(this.rngInt(256));
      const body = [Number(device.slave_id) & 0xff, fc, ...payload];
      const crc = crc16Modbus(Uint8Array.from(body)) || 0;
      body.push(crc & 0xff, (crc >>> 8) & 0xff);
      const corrupt = Uint8Array.from(body);
      corrupt[corrupt.length - 1] ^= 0x5a;
      rxHex = fmtHex(corrupt);
      rxResult = "crc_err";
      rxError = "CRC 校验失败：帧尾校验与重算值不一致";
    } else {
      const byteCount = fc === 1 || fc === 2 ? Math.ceil(Math.min(quantity, 64) / 8) : Math.min(quantity, 32) * 2;
      const payload = [byteCount];
      for (let i = 0; i < byteCount; i += 1) payload.push(this.rngInt(256));
      rxHex = this._channelHex(channel, fc, payload, device, transactionId);
    }
    frames.push(
      this._frameSource(channel, device, device.slave_id, fc, "tx", txHex, 0, "ok", "", source, now),
    );
    frames.push(
      this._frameSource(
        channel,
        device,
        device.slave_id,
        fc,
        "rx",
        rxHex,
        duration,
        rxResult,
        rxError,
        source,
        now + duration,
      ),
    );
    return { frames, category: rxResult, duration };
  }

  _generateTickFrames(now) {
    const config = this._active();
    if (this.scenario === "empty" || !(config.channels || []).length) return 0;
    const commFaults = this.scenario === "comm_faults";
    const desired = commFaults ? 3 + (this.tickCount % 3) : 2 + (this.tickCount % 4);
    let added = 0;
    let attempts = 0;
    let transactionIndex = 0;
    const failureTypes = ["timeout", "crc_err", "exception"];
    while (added < desired && attempts < 8) {
      attempts += 1;
      const remaining = desired - added;
      let failureType = null;
      if (remaining === 1) {
        // 只剩 1 帧时只能构造超时事务（只有 TX，没有 RX），保证每 tick 2–5 帧。
        failureType = "timeout";
      } else if (commFaults && transactionIndex === 0) {
        failureType = failureTypes[this.tickCount % failureTypes.length];
      } else if (!commFaults && this.tickCount % 13 === 0 && transactionIndex === 0) {
        failureType = "crc_err";
      }
      const target = this._pickTickTarget(failureType === "timeout");
      const transaction = this._buildTickTransaction(target, failureType);
      transactionIndex += 1;
      if (!transaction) break;
      for (const frame of transaction.frames) {
        this._addFrame(frame);
        added += 1;
        this.emit("frame", frame);
      }
      this._recordChannelStats(
        transaction.frames[0].channel_id,
        transaction.frames[0].device_id,
        transaction.category,
        transaction.duration,
      );
    }
    if (added === 0 && this.tickCount % 10 === 0) {
      const target = this._pickTickTarget(false);
      const transaction = this._buildTickTransaction(target, null);
      if (transaction) {
        for (const frame of transaction.frames) {
          this._addFrame(frame);
          added += 1;
          this.emit("frame", frame);
        }
      }
    }
    return added;
  }

  _listFrames(filter) {
    const normalized = typeof filter === "string" ? { q: filter } : filter || {};
    let frames = (this.state.runtime.frames || []).slice();
    const channelId = normalized.channel_id || normalized.channelId || normalized.channel;
    const deviceId = normalized.device_id || normalized.deviceId || normalized.device;
    const direction = normalized.direction;
    const result = normalized.result;
    const source = normalized.source;
    const functionCode = normalized.fc || normalized.function_code || normalized.functionCode;
    if (channelId && channelId !== "all") frames = frames.filter((frame) => frame.channel_id === channelId);
    if (deviceId && deviceId !== "all") frames = frames.filter((frame) => frame.device_id === deviceId);
    if (direction && direction !== "all") frames = frames.filter((frame) => frame.direction === direction);
    if (result && result !== "all") frames = frames.filter((frame) => frame.result === result);
    if (source && source !== "all") frames = frames.filter((frame) => frame.source === source);
    if (functionCode !== undefined && functionCode !== null && functionCode !== "" && functionCode !== "all") {
      frames = frames.filter((frame) => Number(frame.fc) === Number(functionCode));
    }
    if (normalized.q) {
      const q = String(normalized.q).toLowerCase();
      frames = frames.filter(
        (frame) =>
          String(frame.hex).toLowerCase().includes(q) ||
          String(frame.device_id).toLowerCase().includes(q) ||
          String(frame.device_name).toLowerCase().includes(q) ||
          String(frame.error_msg).toLowerCase().includes(q),
      );
    }
    if (normalized.seq_gt !== undefined) {
      frames = frames.filter((frame) => Number(frame.seq) > Number(normalized.seq_gt));
    }
    const limit = Number(normalized.limit);
    if (Number.isFinite(limit) && limit > 0 && frames.length > limit) {
      frames = frames.slice(frames.length - Math.trunc(limit));
    }
    return clone(frames);
  }

  _subscribeFrames(filter, onFrame) {
    if (typeof onFrame !== "function") return () => {};
    const normalized = typeof filter === "string" ? { q: filter } : filter || {};
    return this.on("frame", (frame) => {
      if (!frame) return;
      if (
        normalized.channel_id &&
        normalized.channel_id !== "all" &&
        frame.channel_id !== normalized.channel_id
      ) {
        return;
      }
      if (
        normalized.device_id &&
        normalized.device_id !== "all" &&
        frame.device_id !== normalized.device_id
      ) {
        return;
      }
      if (normalized.result && normalized.result !== "all" && frame.result !== normalized.result) {
        return;
      }
      if (normalized.direction && normalized.direction !== "all" && frame.direction !== normalized.direction) {
        return;
      }
      try {
        onFrame(clone(frame));
      } catch (error) {
        if (typeof console !== "undefined" && console.warn) {
          console.warn("[mock-adapter] frame 订阅回调失败：" + (error && error.message ? error.message : error));
        }
      }
    });
  }

  _getChannelStats() {
    const draft = this._draft();
    return (draft.channels || []).map((channel) => {
      const runtime = this.state.runtime.channelStatus[channel.id] || {};
      const devices = (draft.devices || []).filter((device) => device.channel_id === channel.id);
      const online = devices.filter((device) => {
        const status = this.state.runtime.deviceStatus[device.id];
        if (device.enabled === false) return false;
        return !status || (status.health !== "offline" && status.health !== "disabled");
      }).length;
      const stats = runtime.stats
        ? clone(runtime.stats)
        : { total: 0, ok: 0, timeout: 0, crc_err: 0, exception: 0, io_err: 0, min_ms: 0, avg_ms: 0, p95_ms: 0 };
      return Object.assign(
        {
          id: channel.id,
          channel_id: channel.id,
          channel_name: channel.name,
          mode: channel.mode,
          status: channel.enabled === false ? "disabled" : runtime.status || "idle",
          device_count: devices.length,
          online_count: online,
          success_rate: runtime.success_rate === undefined
            ? stats.total
              ? roundTo((stats.ok / stats.total) * 100, 1)
              : 0
            : runtime.success_rate,
        },
        stats,
        { stats },
      );
    });
  }

  _clearFrames() {
    this._ensureWritable();
    const frames = this.state.runtime.frames || [];
    const cleared = frames.length;
    this.state.runtime.frames = [];
    return { cleared };
  }

  _sendManualTx(request) {
    this._ensureWritable();
    const req = request || {};
    const channelId = req.channelId || req.channel_id || req.channel;
    const slaveId = Number(
      req.slaveId === undefined
        ? req.slave_id === undefined
          ? req.unit_id === undefined
            ? req.unitId
            : req.unit_id
          : req.slave_id
        : req.slaveId,
    );
    const functionCode = Number(
      req.functionCode === undefined ? (req.fc === undefined ? req.function_code : req.fc) : req.functionCode,
    );
    const address = Number(
      req.address === undefined ? (req.startAddress === undefined ? req.start_address : req.startAddress) : req.address,
    );
    const quantity = Math.max(
      1,
      Number(
        req.quantity === undefined
          ? req.count === undefined
            ? req.regCount === undefined
              ? 1
              : req.regCount
            : req.count
          : req.quantity,
      ),
    );
    const draft = this._draft();
    const channel = this._findChannel(channelId, draft);
    if (!channel) {
      throw this._fail("NOT_FOUND", "通道不存在：" + channelId, { channel_id: channelId }, 404);
    }
    if (!Number.isFinite(slaveId) || slaveId === 0) {
      throw this._fail(
        "INVALID_ARGUMENT",
        "首版禁止 slave_id=0 广播（合法范围 1–247）",
        { slave_id: req.slave_id !== undefined ? req.slave_id : req.slaveId },
        400,
      );
    }
    if (!Number.isInteger(slaveId) || slaveId < 1 || slaveId > 247) {
      throw this._fail("INVALID_ARGUMENT", "slave_id 必须在 1–247 范围内", { slave_id: slaveId }, 400);
    }
    if (![...READ_FCS, ...WRITE_FCS].includes(functionCode)) {
      throw this._fail(
        "INVALID_ARGUMENT",
        "功能码仅支持 01/02/03/04/05/06/0F/10",
        { function_code: functionCode },
        400,
      );
    }
    if (!Number.isInteger(address) || address < 0 || address > 65535) {
      throw this._fail("INVALID_ARGUMENT", "地址必须在 0–65535", { address }, 400);
    }
    if (READ_FCS.has(functionCode)) {
      const limit = functionCode === 1 || functionCode === 2 ? 2000 : 125;
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > limit) {
        throw this._fail(
          "INVALID_ARGUMENT",
          "读取数量必须在 1–" + limit + " 之间",
          { quantity, function_code: functionCode },
          400,
        );
      }
    }
    const isWrite = WRITE_FCS.has(functionCode);
    if (isWrite && this.scenario === "storage_degraded") {
      throw this._fail(
        "STORAGE_UNAVAILABLE",
        "磁盘剩余 12MB，写报文审计无法落盘，拒绝发送",
        { scenario: this.scenario },
        503,
      );
    }
    const device =
      (draft.devices || []).find(
        (item) => item.channel_id === channel.id && Number(item.slave_id) === slaveId,
      ) || {
        id: "manual_request",
        name: "手动请求",
        slave_id: slaveId,
      };
    const now = nowMs();
    const duration = channel.mode === "tcp" ? 2 + this.rngInt(12) : 5 + this.rngInt(24);
    let txPayload;
    let rxPayload;
    if (functionCode === 1 || functionCode === 2 || functionCode === 3 || functionCode === 4) {
      txPayload = [
        Math.floor(address / 256) & 0xff,
        address & 0xff,
        Math.floor(quantity / 256) & 0xff,
        quantity & 0xff,
      ];
      const byteCount =
        functionCode === 1 || functionCode === 2 ? Math.ceil(quantity / 8) : quantity * 2;
      rxPayload = [byteCount];
      for (let i = 0; i < byteCount; i += 1) rxPayload.push(this.rngInt(256));
    } else if (functionCode === 5) {
      let rawValue = req.value === undefined ? req.data : req.value;
      if (rawValue === undefined && typeof req.dataHex === "string" && req.dataHex.trim()) {
        const hex = req.dataHex.replace(/0x/gi, "").replace(/[\s,;:_-]+/g, "");
        if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) {
          throw this._fail("INVALID_ARGUMENT", "写入数据 Hex 格式非法", { data_hex: req.dataHex }, 400);
        }
        const bytes = [];
        for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
        rawValue = (bytes[0] || 0) === 0xff;
      }
      const flag = normalizeBoolean(rawValue);
      const enabled = flag === null ? true : flag;
      txPayload = [
        Math.floor(address / 256) & 0xff,
        address & 0xff,
        enabled ? 0xff : 0x00,
        0x00,
      ];
      rxPayload = txPayload.slice();
    } else if (functionCode === 6) {
      let rawValue = req.value === undefined ? req.data : req.value;
      if (rawValue === undefined && typeof req.dataHex === "string" && req.dataHex.trim()) {
        const hex = req.dataHex.replace(/0x/gi, "").replace(/[\s,;:_-]+/g, "");
        if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) {
          throw this._fail("INVALID_ARGUMENT", "写入数据 Hex 格式非法", { data_hex: req.dataHex }, 400);
        }
        const bytes = [];
        for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
        rawValue = bytes.length >= 2 ? bytes[0] * 256 + bytes[1] : bytes[0] || 0;
      }
      const numeric = Math.round(Number(rawValue)) || 0;
      txPayload = [
        Math.floor(address / 256) & 0xff,
        address & 0xff,
        Math.floor(numeric / 256) & 0xff,
        numeric & 0xff,
      ];
      rxPayload = txPayload.slice();
    } else {
      const count = Math.max(1, Math.min(123, quantity));
      let dataBytes = [];
      if (typeof req.dataHex === "string" && req.dataHex.trim()) {
        const hex = req.dataHex.replace(/0x/gi, "").replace(/[\s,;:_-]+/g, "");
        if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) {
          throw this._fail("INVALID_ARGUMENT", "写入数据 Hex 格式非法", { data_hex: req.dataHex }, 400);
        }
        for (let i = 0; i < hex.length; i += 2) dataBytes.push(parseInt(hex.slice(i, i + 2), 16));
      }
      if (functionCode === 15) {
        if (!dataBytes.length) dataBytes = Array.from({ length: count }, () => 0xff);
        const byteCount = Math.ceil(count / 8);
        if (dataBytes.length < byteCount) {
          throw this._fail("INVALID_ARGUMENT", "线圈写入数据字节不足", null, 400);
        }
        txPayload = [
          Math.floor(address / 256) & 0xff,
          address & 0xff,
          Math.floor(count / 256) & 0xff,
          count & 0xff,
          byteCount,
          ...dataBytes.slice(0, byteCount),
        ];
        rxPayload = [
          Math.floor(address / 256) & 0xff,
          address & 0xff,
          Math.floor(count / 256) & 0xff,
          count & 0xff,
        ];
      } else {
        if (!dataBytes.length) dataBytes = Array.from({ length: count * 2 }, () => 0);
        if (dataBytes.length < count * 2) {
          throw this._fail("INVALID_ARGUMENT", "寄存器写入数据字节不足", null, 400);
        }
        txPayload = [
          Math.floor(address / 256) & 0xff,
          address & 0xff,
          Math.floor(count / 256) & 0xff,
          count & 0xff,
          count * 2,
          ...dataBytes.slice(0, count * 2),
        ];
        rxPayload = [
          Math.floor(address / 256) & 0xff,
          address & 0xff,
          Math.floor(count / 256) & 0xff,
          count & 0xff,
        ];
      }
    }
    const transactionId = channel.mode === "tcp" ? this._nextTxId(channel.id) : undefined;
    const txHex = this._channelHex(channel, functionCode, txPayload, device, transactionId);
    const rxHex = this._channelHex(channel, functionCode, rxPayload, device, transactionId);
    const source = "manual";
    const txFrame = this._addFrame(
      this._frameSource(
        channel,
        device,
        slaveId,
        functionCode,
        "tx",
        txHex,
        0,
        "ok",
        "",
        source,
        now,
      ),
    );
    const rxFrame = this._addFrame(
      this._frameSource(
        channel,
        device,
        slaveId,
        functionCode,
        "rx",
        rxHex,
        duration,
        "ok",
        "",
        source,
        now + duration,
      ),
    );
    this._recordChannelStats(channel.id, device.id, "ok", duration);
    this.emit("frame", txFrame);
    this.emit("frame", rxFrame);
    return {
      tx: clone(txFrame),
      rx: clone(rxFrame),
      noRetry: true,
      write: isWrite,
      auditWarning: isWrite
        ? "写功能码通过调度器直接发送至物理设备，强制记录审计且不自动重试（NoRetry）"
        : "",
    };
  }

  _getCaptureStatus() {
    return clone(this.state.runtime.capture || {
      active: false,
      status: "idle",
      started_at: null,
      max_duration_sec: 0,
      max_size_mb: 0,
      elapsed_sec: 0,
      bytes: 0,
      frames: 0,
      remaining_sec: 0,
    });
  }

  _startCapture(options) {
    this._ensureWritable();
    const opts = options || {};
    const maxDurationSec = Number(
      opts.maxDurationSec === undefined ? opts.max_duration_sec : opts.maxDurationSec,
    );
    const maxSizeMb = Number(opts.maxSizeMb === undefined ? opts.max_size_mb : opts.maxSizeMb);
    if (
      !Number.isFinite(maxDurationSec) ||
      maxDurationSec <= 0 ||
      maxDurationSec > 300 ||
      !Number.isFinite(maxSizeMb) ||
      maxSizeMb <= 0 ||
      maxSizeMb > 10
    ) {
      throw this._fail(
        "INVALID_ARGUMENT",
        "抓包限制：maxDurationSec 需在 1–300 之间，maxSizeMb 需在 0–10 之间",
        { max_duration_sec: maxDurationSec, max_size_mb: maxSizeMb },
        400,
      );
    }
    const now = nowMs();
    this.state.runtime.capture = {
      active: true,
      status: "capturing",
      started_at: now,
      max_duration_sec: maxDurationSec,
      max_size_mb: maxSizeMb,
      elapsed_sec: 0,
      bytes: 0,
      frames: 0,
      remaining_sec: maxDurationSec,
      stop_reason: "",
    };
    return this._getCaptureStatus();
  }

  _stopCapture() {
    const capture = this.state.runtime.capture;
    if (!capture || !capture.active) return this._getCaptureStatus();
    capture.active = false;
    capture.status = "stopped";
    capture.remaining_sec = 0;
    capture.stop_reason = "manual";
    return this._getCaptureStatus();
  }

  _updateCapture(now, frameCount) {
    const capture = this.state.runtime.capture;
    if (!capture || !capture.active) return;
    capture.elapsed_sec = Number(capture.elapsed_sec) + 1;
    capture.frames = Number(capture.frames) + frameCount;
    capture.bytes =
      Number(capture.bytes) + frameCount * (48 + this.rngInt(64)) + 256 + this.rngInt(768);
    capture.remaining_sec = Math.max(0, Number(capture.max_duration_sec) - capture.elapsed_sec);
    const sizeLimit = Number(capture.max_size_mb) * 1024 * 1024;
    if (capture.elapsed_sec >= Number(capture.max_duration_sec)) {
      capture.active = false;
      capture.status = "completed";
      capture.remaining_sec = 0;
      capture.stop_reason = "duration";
    } else if (capture.bytes >= sizeLimit) {
      capture.active = false;
      capture.status = "completed";
      capture.stop_reason = "size";
      capture.bytes = sizeLimit;
    }
  }

  /* ------------------------------ 数据域 ------------------------------ */

  _getSnapshot(filter) {
    const normalized = typeof filter === "string" ? { q: filter } : filter || {};
    const draft = this._draft();
    let points = [];
    for (const device of draft.devices || []) {
      const template = this._findTemplateRecord(device.template_id, device.template_version, draft);
      if (!template) continue;
      points.push(...this._devicePoints(device, template));
    }
    const deviceId = normalized.device_id || normalized.deviceId || normalized.device;
    if (deviceId && deviceId !== "all") points = points.filter((point) => point.device_id === deviceId);
    const quality = normalized.quality;
    if (quality && quality !== "all") {
      if (quality === "abnormal" || quality === "bad") {
        points = points.filter((point) => point.quality !== "good");
      } else {
        points = points.filter((point) => point.quality === quality);
      }
    }
    if (normalized.q) {
      const q = String(normalized.q).toLowerCase();
      points = points.filter(
        (point) =>
          String(point.name).toLowerCase().includes(q) ||
          String(point.key).toLowerCase().includes(q) ||
          String(point.device_name).toLowerCase().includes(q),
      );
    }
    if (Number.isFinite(Number(normalized.limit)) && Number(normalized.limit) > 0) {
      points = points.slice(0, Math.trunc(Number(normalized.limit)));
    }
    return points;
  }

  _queryHistory(query) {
    const options = query || {};
    const deviceId = options.deviceId || options.device_id;
    const pointId = options.pointId || options.point_id;
    const draft = this._draft();
    const device = this._findDevice(deviceId, draft);
    if (!device) {
      throw this._fail("NOT_FOUND", "设备不存在：" + deviceId, { device_id: deviceId }, 404);
    }
    const template = this._findTemplateRecord(device.template_id, device.template_version, draft);
    if (!template) {
      throw this._fail("NOT_FOUND", "设备模板不存在", { device_id: deviceId }, 404);
    }
    const allPoints = this._devicePoints(device, template);
    const point = allPoints.find((item) => item.point_id === pointId) || null;
    if (!point) {
      throw this._fail("NOT_FOUND", "测点不存在：" + pointId, { device_id: deviceId, point_id: pointId }, 404);
    }
    const now = nowMs();
    const end = Number(options.endMs === undefined ? options.end_ms : options.endMs) || now;
    const start = Number(options.startMs === undefined ? options.start_ms : options.startMs) || end - 3600000;
    const limit = Math.max(1, Math.min(1000, Math.trunc(Number(options.limit) || 100)));
    const policy = (point.history && point.history.policy) || "none";
    if (policy === "none") {
      return {
        point,
        items: [],
        next_cursor: null,
        has_more: false,
        interval_ms: 0,
        range: { start_ms: start, end_ms: end },
      };
    }
    let interval = 30000;
    if (policy === "periodic") interval = Number(point.history.interval_ms) || 60000;
    else if (policy === "deadband") interval = Number(point.history.min_interval_ms) || 5000;
    else if (policy === "all") interval = 5000;
    else if (policy === "on_event") interval = 60000;
    else if (policy === "on_change") interval = 15000;
    interval = Math.max(1000, Math.trunc(interval));
    let cursor = Number(options.cursor);
    let first = start + interval;
    if (Number.isFinite(cursor) && cursor > 0) first = Math.max(first, cursor + 1);
    if (first > end) {
      return {
        point,
        items: [],
        next_cursor: null,
        has_more: false,
        interval_ms: interval,
        range: { start_ms: start, end_ms: end },
      };
    }
    const items = [];
    let ts = first;
    let index = Math.ceil((ts - start) / interval);
    while (ts <= end && items.length < limit) {
      items.push(this._historySample(device, point, ts, index));
      index += 1;
      ts = start + index * interval;
    }
    const hasMore = ts <= end;
    return {
      point,
      items,
      next_cursor: hasMore ? String(items[items.length - 1].ts_ms) : null,
      has_more: hasMore,
      interval_ms: interval,
      range: { start_ms: start, end_ms: end },
    };
  }

  _historySample(device, point, ts, index) {
    const phase = (hashString(device.id + "." + point.point_id) % 6283) / 1000;
    const wave = Math.sin(index / 4 + phase);
    let value;
    let valueStr;
    const type = point.data_type;
    if (type === "bool") {
      value = index % 17 === 0 ? !normalizeBoolean(point.last_good_value) : normalizeBoolean(point.last_good_value);
      value = !!value;
      valueStr = value ? "true" : "false";
    } else if (type === "string") {
      value = point.last_good_value === null || point.last_good_value === undefined ? "" : String(point.last_good_value);
      valueStr = value;
    } else if (is64BitType(type)) {
      let baseText = point.value_str || point.last_good_str || "0";
      if (!/^-?\d+$/.test(String(baseText))) baseText = "0";
      try {
        const base = BigInt(baseText);
        const next = base - BigInt(Math.max(0, Math.floor((point.sampled_at || nowMs()) - ts) / 1000)) + BigInt(index * 3);
        value = Number(next);
        valueStr = next.toString();
      } catch {
        value = Number(baseText) || 0;
        valueStr = String(baseText);
      }
    } else {
      const scale = Number(point.scale) || 1;
      const digits = decimalsFromScale(scale);
      const base = Number(point.value !== null && point.value !== undefined ? point.value : point.last_good_value) || 0;
      const amplitude = Math.max(Math.abs(base) * 0.004, 0.02);
      let numeric = base + wave * amplitude;
      if (Number.isFinite(Number(point.min_valid))) numeric = Math.max(Number(point.min_valid), numeric);
      if (Number.isFinite(Number(point.max_valid))) numeric = Math.min(Number(point.max_valid), numeric);
      numeric = roundTo(numeric, digits);
      if (type === "float32") numeric = Math.fround(numeric);
      value = numeric;
      valueStr = trimStringFixed(numeric, digits);
    }
    return {
      ts,
      ts_ms: ts,
      value,
      value_str: valueStr,
      quality: "good",
      point_key: device.id + "." + point.point_id,
    };
  }

  _listFaults(filter) {
    const normalized = filter || {};
    let faults = (this.state.runtime.faults || []).slice();
    if (normalized.entity_type && normalized.entity_type !== "all") {
      faults = faults.filter((item) => item.entity_type === normalized.entity_type);
    }
    if (normalized.entity_id) faults = faults.filter((item) => item.entity_id === normalized.entity_id);
    if (normalized.severity && normalized.severity !== "all") {
      faults = faults.filter((item) => item.severity === normalized.severity);
    }
    if (normalized.event_type) faults = faults.filter((item) => item.event_type === normalized.event_type);
    if (normalized.unresolved_only === true || normalized.unresolved_only === "true") {
      faults = faults.filter((item) => item.resolved_at === null);
    }
    if (normalized.resolved === false) {
      faults = faults.filter((item) => item.resolved_at === null);
    } else if (normalized.resolved === true) {
      faults = faults.filter((item) => item.resolved_at !== null);
    }
    if (normalized.q) {
      const q = String(normalized.q).toLowerCase();
      faults = faults.filter(
        (item) =>
          String(item.message).toLowerCase().includes(q) ||
          String(item.entity_name).toLowerCase().includes(q) ||
          String(item.entity_id).toLowerCase().includes(q),
      );
    }
    faults.sort((a, b) => Number(b.ts_ms) - Number(a.ts_ms));
    const limit = Number(normalized.limit);
    if (Number.isFinite(limit) && limit > 0) faults = faults.slice(0, Math.trunc(limit));
    return clone(faults);
  }

  _listControlAudits(filter) {
    const normalized = filter || {};
    let controls = (this.state.runtime.controls || []).slice();
    const deviceId = normalized.device_id || normalized.deviceId;
    const status = normalized.status;
    const source = normalized.source;
    if (deviceId && deviceId !== "all") controls = controls.filter((item) => item.device_id === deviceId);
    if (status && status !== "all") controls = controls.filter((item) => item.status === status);
    if (source && source !== "all") controls = controls.filter((item) => String(item.source).includes(source));
    if (normalized.q) {
      const q = String(normalized.q).toLowerCase();
      controls = controls.filter(
        (item) =>
          String(item.exec_id).toLowerCase().includes(q) ||
          String(item.device_name).toLowerCase().includes(q) ||
          String(item.control_name).toLowerCase().includes(q),
      );
    }
    controls.sort((a, b) => Number(b.created_at) - Number(a.created_at));
    const limit = Number(normalized.limit);
    if (Number.isFinite(limit) && limit > 0) controls = controls.slice(0, Math.trunc(limit));
    return clone(controls);
  }

  _getControlAudit(execId) {
    return this._getControlStatus(execId);
  }

  _getStorageQuota() {
    return clone(this.state.runtime.storage || {});
  }

  /* ------------------------------ 模板域 ------------------------------ */

  _templateRefs(templateId, version, bundle) {
    return ((bundle || this._draft()).devices || []).filter(
      (device) => device.template_id === templateId && device.template_version === version,
    );
  }

  _listTemplates() {
    const draft = this._draft();
    return (draft.templates || []).map((template) => {
      const refs = this._templateRefs(template.id, template.version, draft);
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
    });
  }

  _getTemplate(templateId, version) {
    let id = templateId;
    let ver = version;
    if (isPlainObject(templateId)) {
      id = templateId.id;
      ver = templateId.version;
    }
    const template = this._findTemplateRecord(id, ver, this._draft());
    if (!template) {
      throw this._fail("NOT_FOUND", "模板不存在：" + id + (ver ? "@" + ver : ""), { id, version: ver }, 404);
    }
    const refs = this._templateRefs(template.id, template.version, this._draft());
    return Object.assign(clone(template), {
      device_count: refs.length,
      device_ids: refs.map((device) => device.id),
    });
  }

  _generateTemplateId() {
    const existing = new Set((this._draft().templates || []).map((item) => item.id));
    let index = 1;
    while (existing.has("tpl_custom_" + index)) index += 1;
    return "tpl_custom_" + index;
  }

  _normalizeTemplateInput(payload) {
    const input = isPlainObject(payload) ? payload : {};
    const template = {
      id: input.id || this._generateTemplateId(),
      version: input.version || "0.1.0",
      name: input.name || "未命名模板",
      description: input.description || "",
      tasks: Array.isArray(input.tasks) ? clone(input.tasks) : [],
      points: Array.isArray(input.points) ? clone(input.points) : [],
      virtual_points: Array.isArray(input.virtual_points) ? clone(input.virtual_points) : [],
      control_templates: Array.isArray(input.control_templates) ? clone(input.control_templates) : [],
      rules: Array.isArray(input.rules) ? clone(input.rules) : [],
      scripts: Array.isArray(input.scripts) ? clone(input.scripts) : [],
    };
    if (!ID_RE.test(String(template.id))) {
      throw this._fail("INVALID_ARGUMENT", "模板 ID 格式非法：" + template.id, { id: template.id }, 400);
    }
    if (!VERSION_RE.test(String(template.version))) {
      throw this._fail("INVALID_ARGUMENT", "模板版本需为 x.y.z：" + template.version, null, 400);
    }
    return template;
  }

  _createTemplate(payload) {
    this._ensureWritable();
    const template = this._normalizeTemplateInput(payload);
    const exists = (this._draft().templates || []).some(
      (item) => item.id === template.id && item.version === template.version,
    );
    if (exists) {
      throw this._fail(
        "INVALID_ARGUMENT",
        "模板已存在：" + template.id + "@" + template.version,
        { id: template.id, version: template.version },
        400,
      );
    }
    this._mutateDraft((draft) => {
      draft.templates = draft.templates || [];
      draft.templates.push(template);
    });
    return { id: template.id, version: template.version };
  }

  _duplicateTemplate(templateId, version, nextVersion) {
    this._ensureWritable();
    const source = this._findTemplateRecord(templateId, version, this._draft());
    if (!source) {
      throw this._fail("NOT_FOUND", "模板不存在：" + templateId, { id: templateId, version }, 404);
    }
    let targetVersion = nextVersion;
    if (!targetVersion) {
      const parts = String(source.version).split(".").map((item) => Number(item) || 0);
      targetVersion = parts[0] + "." + (parts[1] + 1) + "." + parts[2];
    }
    if (!VERSION_RE.test(String(targetVersion))) {
      throw this._fail("INVALID_ARGUMENT", "目标版本需为 x.y.z：" + targetVersion, null, 400);
    }
    const exists = (this._draft().templates || []).some(
      (item) => item.id === source.id && item.version === targetVersion,
    );
    if (exists) {
      throw this._fail(
        "INVALID_ARGUMENT",
        "模板版本已存在：" + source.id + "@" + targetVersion,
        { id: source.id, version: targetVersion },
        400,
      );
    }
    const copy = clone(source);
    copy.version = targetVersion;
    copy.name = source.name + "（副本）";
    copy.description = source.description ? source.description + " · 复制自 " + source.version : "复制自 " + source.version;
    this._mutateDraft((draft) => {
      draft.templates = draft.templates || [];
      draft.templates.push(copy);
    });
    return { id: copy.id, version: copy.version };
  }

  _importTemplate(text) {
    this._ensureWritable();
    let input = text;
    if (typeof input === "string") {
      try {
        input = JSON.parse(input);
      } catch (error) {
        throw this._fail("INVALID_ARGUMENT", "模板 JSON 解析失败：" + (error && error.message), null, 400);
      }
    }
    if (isPlainObject(input) && isPlainObject(input.template)) input = input.template;
    if (Array.isArray(input)) input = input[0];
    if (!isPlainObject(input)) {
      throw this._fail("INVALID_ARGUMENT", "模板导入内容必须为 JSON 对象", null, 400);
    }
    const template = this._normalizeTemplateInput(input);
    const exists = (this._draft().templates || []).some(
      (item) => item.id === template.id && item.version === template.version,
    );
    if (exists) {
      throw this._fail(
        "INVALID_ARGUMENT",
        "模板已存在：" + template.id + "@" + template.version + "，请先复制升版",
        { id: template.id, version: template.version },
        400,
      );
    }
    this._mutateDraft((draft) => {
      draft.templates = draft.templates || [];
      draft.templates.push(template);
    });
    return { id: template.id, version: template.version };
  }

  _saveTemplate(templateOrId, maybeTemplate) {
    this._ensureWritable();
    let template = templateOrId;
    if (typeof templateOrId === "string" && isPlainObject(maybeTemplate)) {
      template = Object.assign({}, maybeTemplate, { id: maybeTemplate.id || templateOrId });
    }
    if (!isPlainObject(template) || !template.id) {
      throw this._fail("INVALID_ARGUMENT", "saveTemplate 需要完整模板对象", null, 400);
    }
    const normalized = this._normalizeTemplateInput(template);
    this._mutateDraft((draft) => {
      draft.templates = draft.templates || [];
      const index = draft.templates.findIndex(
        (item) => item.id === normalized.id && item.version === normalized.version,
      );
      if (index >= 0) draft.templates[index] = normalized;
      else draft.templates.push(normalized);
    });
    return this._statusSync();
  }

  _validateTemplate(template) {
    let record = template;
    if (typeof template === "string") {
      record = this._findTemplateRecord(template, undefined, this._draft());
    } else if (isPlainObject(template) && template.id && this._findTemplateRecord(template.id, template.version, this._draft())) {
      record = template;
    }
    if (!record || typeof record !== "object") {
      throw this._fail("NOT_FOUND", "待校验模板不存在", null, 404);
    }
    const errors = [];
    const warnings = [];
    const addError = (code, path, message, entityId) =>
      errors.push(entityId ? { code, path, message, entity_id: entityId } : { code, path, message });
    const addWarning = (code, path, message, entityId) =>
      warnings.push(entityId ? { code, path, message, entity_id: entityId } : { code, path, message });
    this._validateTemplateRecord(record, "templates." + (record.id || "?") + "@" + (record.version || "?"), addError, addWarning);
    return { valid: errors.length === 0, errors, warnings, checked_at: nowMs() };
  }

  _decodePreview(hex, rule) {
    const input = rule || {};
    const options = {
      hex,
      dataType: input.dataType || input.data_type || "uint16",
      byteOrder: input.byteOrder || input.byte_order || "ABCD",
      scale: input.scale === undefined ? 1 : input.scale,
      offset: input.offset === undefined ? 0 : input.offset,
      bitOffset: input.bitOffset === undefined ? input.bit_offset : input.bitOffset,
      formula: input.formula || "",
      minValid: input.minValid === undefined ? input.min_valid : input.minValid,
      maxValid: input.maxValid === undefined ? input.max_valid : input.maxValid,
      stringSwapBytes: input.stringSwapBytes === undefined ? input.string_swap_bytes : input.stringSwapBytes,
    };
    const result = decodeRegisterData(options);
    // int64/uint64 的 rawValue/engValue 是 BigInt；decodePreview 是纯展示契约，
    // 归一化为字符串以避免 jsonBlock / JSON.stringify 抛 “Do not know how to serialize a BigInt”。
    const scalar = previewScalar;
    const allOrders = BYTE_ORDERS.map((order) => {
      const decoded = decodeRegisterData(Object.assign({}, options, { byteOrder: order }));
      return {
        byte_order: order,
        ok: decoded.ok,
        raw_value: scalar(decoded.rawValue),
        raw_str: decoded.rawStr,
        value: scalar(decoded.engValue),
        value_str: decoded.engStr,
        error: decoded.error,
        out_of_range: decoded.outOfRange,
      };
    });
    return Object.assign({}, result, {
      rawValue: scalar(result.rawValue),
      engValue: scalar(result.engValue),
      rule: options,
      all_orders: allOrders,
    });
  }

  /* ------------------------------ 转发域 ------------------------------ */

  _ackFor(target) {
    if (target.type === "mqtt") {
      const qos = Number(target.mqtt && target.mqtt.qos);
      if (qos === 0) {
        return {
          label: "QoS 0 · 尽力而为",
          reliable: false,
          detail: "QoS 0 无 PUBACK 确认，不承诺可靠送达。",
        };
      }
      return {
        label: "QoS " + (qos || 1) + " · PUBACK",
        reliable: true,
        detail: "等待 PUBACK 成功后删除队列记录，至少一次投递。",
      };
    }
    if (target.type === "http") {
      return {
        label: "HTTP 2xx · ACK",
        reliable: true,
        detail: "收到 2xx 视为确认；5xx/超时按指数退避重试。",
      };
    }
    if (target.type === "tcp_custom") {
      const ackMode = target.tcp && target.tcp.ack_mode;
      if (ackMode === "match") {
        return {
          label: "TCP ACK match · " + (target.tcp.ack_expect_hex || "匹配应答"),
          reliable: true,
          detail: "超时内读到匹配应答字节才删除队列记录。",
        };
      }
      return {
        label: "TCP 写出即删 · 无应用层确认",
        reliable: false,
        detail: "ack_mode=none，写出即视为完成，不承诺可靠送达。",
      };
    }
    const ackMode = target.udp && target.udp.ack_mode;
    if (ackMode === "match") {
      return {
        label: "UDP ACK match",
        reliable: true,
        detail: "收到匹配对端回包视为确认。",
      };
    }
    return {
      label: "UDP 尽力而为 · 无确认",
      reliable: false,
      detail: "ack_mode=none，UDP 无送达保证。",
    };
  }

  _connectionFor(target, runtimeState) {
    let connection = {};
    if (target.type === "mqtt") {
      const mqtt = target.mqtt || {};
      connection = {
        broker: mqtt.broker,
        client_id: mqtt.client_id,
        username: mqtt.username || "",
        password: maskSecret(mqtt.password),
        password_set: !!mqtt.password,
        topic: mqtt.topic,
        qos: mqtt.qos,
        control_sub_topic: mqtt.control_sub_topic,
        control_ack_topic: mqtt.control_ack_topic,
        keepalive_sec: 60,
        clean_session: false,
        tls: false,
        connected_at: runtimeState && runtimeState.connected_at ? runtimeState.connected_at : null,
        reconnect_attempts: runtimeState && runtimeState.connection ? runtimeState.connection.reconnect_attempts || 0 : 0,
      };
    } else if (target.type === "http") {
      const http = target.http || {};
      const headers = http.headers || {};
      const authHeader =
        headers.Authorization === undefined ? headers.authorization : headers.Authorization;
      connection = {
        url: http.url,
        method: http.method,
        header_names: Object.keys(headers),
        authorization: maskSecret(authHeader),
        authorization_set: !!authHeader,
        timeout_ms: http.timeout_ms,
        last_status_code: 202,
        connected_at: runtimeState && runtimeState.connected_at ? runtimeState.connected_at : null,
        reconnect_attempts: 0,
      };
    } else if (target.type === "tcp_custom") {
      const tcp = target.tcp || {};
      connection = {
        host: tcp.host,
        port: tcp.port,
        connect_timeout_ms: tcp.connect_timeout_ms,
        ack_mode: tcp.ack_mode,
        ack_expect_hex: tcp.ack_expect_hex,
        ack_timeout_ms: tcp.ack_timeout_ms,
        auth_token: maskSecret(tcp.auth_token),
        auth_token_set: !!tcp.auth_token,
        connected_at: runtimeState && runtimeState.connected_at ? runtimeState.connected_at : null,
        reconnect_attempts:
          runtimeState && runtimeState.connection
            ? runtimeState.connection.reconnect_attempts || 0
            : 0,
        next_retry_in_ms:
          runtimeState && runtimeState.connection
            ? runtimeState.connection.next_retry_in_ms || 0
            : 0,
      };
    } else {
      const udp = target.udp || {};
      connection = {
        host: udp.host,
        port: udp.port,
        ack_mode: udp.ack_mode,
        max_datagram_bytes: udp.max_datagram_bytes,
        strict_source: udp.strict_source,
        last_send_at: runtimeState ? runtimeState.last_sent_at || null : null,
      };
    }
    return sanitizeSecrets(connection);
  }

  _forwardView(target) {
    const runtimeState = this.state.runtime.forwards[target.id] || null;
    let status = target.enabled === false ? "disabled" : runtimeState ? runtimeState.status : "reconnecting";
    if (status !== "connected" && status !== "reconnecting" && status !== "error" && status !== "disabled") {
      status = "error";
    }
    const queue = runtimeState && runtimeState.queue
      ? clone(runtimeState.queue)
      : {
          depth: 0,
          bytes: 0,
          max_items: target.queue ? target.queue.max_items : 0,
          max_bytes: target.queue ? target.queue.max_bytes : 0,
          sent_total: 0,
          failed_total: 0,
          evicted_total: 0,
        };
    if (target.queue) {
      queue.max_items = target.queue.max_items;
      queue.max_bytes = target.queue.max_bytes;
    }
    let samples = runtimeState && Array.isArray(runtimeState.samples)
      ? clone(runtimeState.samples)
      : [];
    if (!samples.length && target.enabled !== false) {
      const now = nowMs();
      samples = [0, 1, 2].map((index) => ({
        ts: now - (index + 1) * 5000,
        msg_id: "01JCV7Q2M8T9K3N5P1R7S0X" + (index + 2),
        bytes: target.type === "mqtt" ? 512 : target.type === "http" ? 384 : target.type === "tcp_custom" ? 44 : 220,
        preview: target.type === "tcp_custom" ? "AA 55 01 04 00 64 01 2E" : "{\"msg_id\":\"...\",\"points\":[]}",
        status: status === "connected" ? "sent" : "queued",
      }));
    }
    return {
      id: target.id,
      name: target.name,
      enabled: target.enabled !== false,
      type: target.type,
      status,
      trigger: clone(target.trigger || {}),
      points: clone(target.points || []),
      format: target.format,
      transform_script_id: target.transform_script_id || "",
      ack: this._ackFor(target),
      queue,
      last_error:
        target.enabled === false
          ? "转发目标已停用"
          : runtimeState
            ? runtimeState.last_error || ""
            : "尚无运行态数据",
      last_sent_at: runtimeState && runtimeState.last_sent_at ? runtimeState.last_sent_at : null,
      connection: this._connectionFor(target, runtimeState),
      samples,
    };
  }

  _listTargets() {
    return (this._draft().forward_targets || []).map((target) => this._forwardView(target));
  }

  _getTarget(targetId) {
    const target = this._findTarget(targetId);
    if (!target) {
      throw this._fail("NOT_FOUND", "转发目标不存在：" + targetId, { target_id: targetId }, 404);
    }
    return this._forwardView(target);
  }

  _reconnectTarget(targetId) {
    this._ensureWritable();
    const target = this._findTarget(targetId);
    if (!target) {
      throw this._fail("NOT_FOUND", "转发目标不存在：" + targetId, { target_id: targetId }, 404);
    }
    if (target.enabled === false) return { status: "disabled" };
    const state = this.state.runtime.forwards[target.id];
    if (state) {
      state.status = "connected";
      state.last_error = "";
      state.last_sent_at = nowMs();
      state.connected_at = nowMs();
      if (state.connection) {
        state.connection.connected_at = nowMs();
        state.connection.reconnect_attempts = 0;
        state.connection.next_retry_in_ms = 0;
      }
    }
    this.emit("health", this._healthSync());
    return { status: "connected" };
  }

  _clearTargetQueue(targetId) {
    this._ensureWritable();
    const target = this._findTarget(targetId);
    if (!target) {
      throw this._fail("NOT_FOUND", "转发目标不存在：" + targetId, { target_id: targetId }, 404);
    }
    const state = this.state.runtime.forwards[target.id];
    if (state && state.queue) {
      state.queue.depth = 0;
      state.queue.bytes = 0;
    }
    return { queue: clone(state && state.queue ? state.queue : {}) };
  }

  _getQueueSamples(targetId) {
    const target = this._findTarget(targetId);
    if (!target) {
      throw this._fail("NOT_FOUND", "转发目标不存在：" + targetId, { target_id: targetId }, 404);
    }
    const state = this.state.runtime.forwards[target.id];
    return clone(state && Array.isArray(state.samples) ? state.samples : []);
  }

  _updateTarget(targetId, patch) {
    this._ensureWritable();
    const draft = this._draft();
    const target = this._findTarget(targetId, draft);
    if (!target) {
      throw this._fail("NOT_FOUND", "转发目标不存在：" + targetId, { target_id: targetId }, 404);
    }
    if (!isPlainObject(patch)) {
      throw this._fail("INVALID_ARGUMENT", "转发目标补丁必须为对象", null, 400);
    }
    if (patch.id !== undefined && patch.id !== targetId) {
      throw this._fail("INVALID_ARGUMENT", "不允许修改转发目标 ID", { id: patch.id }, 400);
    }
    this._mutateDraft(() => {
      const copy = Object.assign({}, clone(patch));
      delete copy.id;
      deepMerge(target, copy);
    });
    return this._statusSync();
  }

  /* ------------------------------ 从站域 ------------------------------ */

  _slaveConflicts(mappings) {
    const conflicts = [];
    const groups = new Map();
    for (const mapping of mappings || []) {
      if (!mapping || !REGISTER_TYPES.includes(mapping.register_type)) continue;
      const start = Number(mapping.address);
      const count = Number(mapping.reg_count === undefined ? 1 : mapping.reg_count);
      if (!Number.isFinite(start) || !Number.isFinite(count) || count <= 0) continue;
      if (!groups.has(mapping.register_type)) groups.set(mapping.register_type, []);
      groups.get(mapping.register_type).push({ id: mapping.id, start, end: start + count });
    }
    for (const [type, intervals] of groups.entries()) {
      intervals.sort((a, b) => a.start - b.start || a.end - b.end);
      for (let i = 0; i < intervals.length; i += 1) {
        for (let j = i + 1; j < intervals.length; j += 1) {
          if (intervals[j].start >= intervals[i].end) break;
          conflicts.push({
            a: intervals[i].id,
            b: intervals[j].id,
            range: "[" + intervals[i].start + ", " + intervals[i].end + ") ∩ [" + intervals[j].start + ", " + intervals[j].end + ")",
            message: type + " 映射区间重叠",
          });
        }
      }
    }
    return conflicts;
  }

  _getSlaveConfig() {
    const slave = clone(this._draft().modbus_slave || {
      enabled: false,
      listen_addr: "0.0.0.0:5020",
      unit_id: 1,
      status_base_address: 9000,
      quality_base_address: 9100,
      mappings: [],
    });
    slave.conflicts = this._slaveConflicts(slave.mappings || []);
    slave.listening = !!slave.enabled;
    return slave;
  }

  _updateSlaveConfig(patch) {
    this._ensureWritable();
    if (!isPlainObject(patch)) {
      throw this._fail("INVALID_ARGUMENT", "从站配置补丁必须为对象", null, 400);
    }
    this._mutateDraft((draft) => {
      draft.modbus_slave = deepMerge(draft.modbus_slave || {}, patch);
    });
    return this._statusSync();
  }

  _loadValidationDemo() {
    this._ensureWritable();
    this._mutateDraft((draft) => {
      draft.modbus_slave = draft.modbus_slave || {
        enabled: true,
        listen_addr: "0.0.0.0:5020",
        unit_id: 1,
        status_base_address: 9000,
        quality_base_address: 9100,
        mappings: [],
      };
      const mappings = Array.isArray(draft.modbus_slave.mappings)
        ? draft.modbus_slave.mappings
        : [];
      const filtered = mappings.filter(
        (item) => item.id !== "map_demo_overlap" && item.id !== "map_demo_unbound",
      );
      filtered.push({
        id: "map_demo_overlap",
        register_type: "holding",
        address: 0,
        reg_count: 4,
        data_type: "uint16",
        byte_order: "ABCD",
        access: "ro",
        source_point: "dev_meter_01.pt_voltage_a",
        scale: 10,
        offset: 0,
        quality_register: 9150,
      });
      filtered.push({
        id: "map_demo_unbound",
        register_type: "holding",
        address: 120,
        reg_count: 1,
        data_type: "uint16",
        byte_order: "ABCD",
        access: "wo",
        scale: 1,
        offset: 0,
      });
      draft.modbus_slave.mappings = filtered;
    });
    return this._statusSync();
  }

  /* ------------------------------ 规则域 ------------------------------ */

  _listRules(filter) {
    const normalized = filter || {};
    const draft = this._draft();
    const rules = [];
    for (const rule of draft.rules || []) {
      rules.push(this._ruleView(rule, { scope: "global", scopeLabel: "全局" }));
    }
    for (const template of draft.templates || []) {
      for (const rule of template.rules || []) {
        rules.push(
          this._ruleView(rule, {
            scope: "template",
            scopeLabel: template.name + " @" + template.version,
            template,
          }),
        );
      }
    }
    let result = rules;
    const scope = normalized.scope;
    if (scope && scope !== "all") result = result.filter((item) => item.scope === scope);
    if (normalized.type && normalized.type !== "all") result = result.filter((item) => item.type === normalized.type);
    if (normalized.enabled !== undefined) result = result.filter((item) => item.enabled === !!normalized.enabled);
    if (normalized.q) {
      const q = String(normalized.q).toLowerCase();
      result = result.filter(
        (item) =>
          String(item.id).toLowerCase().includes(q) ||
          String(item.name).toLowerCase().includes(q) ||
          JSON.stringify(item.when || {}).toLowerCase().includes(q),
      );
    }
    return clone(result);
  }

  _ruleView(rule, options) {
    const out = clone(rule);
    out.scope = options.scope || "global";
    out.scope_label = options.scopeLabel || "";
    out.enabled = rule.enabled !== false;
    out.last_triggered_at = rule.last_triggered_at === undefined ? null : rule.last_triggered_at;
    out.trigger_count = rule.trigger_count || 0;
    out.target = this._ruleTargetLabel(rule, options.template);
    if (options.template) {
      out.template_id = options.template.id;
      out.template_version = options.template.version;
      out.template_name = options.template.name;
    }
    return out;
  }

  _ruleTargetLabel(rule, template) {
    if (rule.type === "conditional_task" || rule.type === "event_task") {
      return "目标采集任务 " + (rule.target_task_id || "—");
    }
    if (rule.type === "set_virtual_point") {
      return "写入虚拟点 " + (rule.target_point_id || "—");
    }
    if (rule.type === "trigger_control") {
      return "触发控制 " + (rule.control_template_id || "—");
    }
    return "—";
  }

  _updateRule(ruleId, patch) {
    this._ensureWritable();
    if (!isPlainObject(patch)) {
      throw this._fail("INVALID_ARGUMENT", "规则补丁必须为对象", null, 400);
    }
    let found = null;
    let foundTemplate = null;
    const draft = this._draft();
    const global = (draft.rules || []).find((item) => item.id === ruleId);
    if (global) found = global;
    if (!found) {
      for (const template of draft.templates || []) {
        const candidate = (template.rules || []).find((item) => item.id === ruleId);
        if (candidate) {
          found = candidate;
          foundTemplate = template;
          break;
        }
      }
    }
    if (!found) {
      throw this._fail("NOT_FOUND", "规则不存在：" + ruleId, { rule_id: ruleId }, 404);
    }
    this._mutateDraft(() => {
      const copy = clone(patch);
      delete copy.id;
      deepMerge(found, copy);
    });
    return this._statusSync();
  }

  _listScripts(filter) {
    const normalized = filter || {};
    const draft = this._draft();
    const scripts = [];
    for (const script of draft.scripts || []) {
      scripts.push(this._scriptView(script, { scope: "global", scopeLabel: "全局" }));
    }
    for (const template of draft.templates || []) {
      for (const script of template.scripts || []) {
        scripts.push(
          this._scriptView(script, {
            scope: "template",
            scopeLabel: template.name + " @" + template.version,
            template,
          }),
        );
      }
    }
    let result = scripts;
    if (normalized.scope && normalized.scope !== "all") {
      result = result.filter((item) => item.scope === normalized.scope);
    }
    if (normalized.trigger_mode || normalized.mode || (typeof normalized.trigger === "string" && normalized.trigger)) {
      const mode = normalized.trigger_mode || normalized.mode || normalized.trigger;
      if (mode !== "all") result = result.filter((item) => item.trigger && item.trigger.mode === mode);
    }
    if (normalized.q) {
      const q = String(normalized.q).toLowerCase();
      result = result.filter(
        (item) =>
          String(item.id).toLowerCase().includes(q) ||
          String(item.name).toLowerCase().includes(q),
      );
    }
    return clone(result);
  }

  _scriptView(script, options) {
    const out = clone(script);
    out.scope = options.scope || "global";
    out.scope_label = options.scopeLabel || "";
    out.enabled = script.enabled !== false;
    out.limit_summary = "200ms / 栈 64 / 队列 32 / 10 次每秒";
    if (options.template) {
      out.template_id = options.template.id;
      out.template_version = options.template.version;
      out.template_name = options.template.name;
    }
    return out;
  }
}

/* -------------------------------------------------------------------------- */
/* 工厂                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 创建 Mock 适配器。data-client 会注入统一的 WorkbenchError 构造器。
 * @param {{scenario?: string, WorkbenchError?: Function}} options
 * @returns {MockAdapter}
 */
export function createMockAdapter(options) {
  return new MockAdapter(options || {});
}

function themeAmplitude(scale) {
  if (!Number.isFinite(scale) || scale <= 0) return 0.02;
  return Math.max(scale * 1.5, 0.005);
}

function trimStringFixed(value, digits) {
  if (!Number.isFinite(value)) return "";
  let text = value.toFixed(digits);
  if (text.indexOf(".") >= 0) text = text.replace(/0+$/, "").replace(/\.$/, "");
  if (text === "-0") text = "0";
  return text;
}
