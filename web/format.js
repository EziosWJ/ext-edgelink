/**
 * web/format.js — EdgeLink 工作台纯函数格式化 / 解析层
 *
 * 契约见 docs/p1-engineering-contract.md §5：本文件的全部命名导出必须保持稳定。
 * 本模块零依赖、无 DOM 访问、无副作用，可同时在浏览器 ESM 与 Node 中直接使用。
 * 所有输出均为字符串或纯数据，由调用方通过 textContent 写入 DOM。
 *
 * 设计要点：
 * - 大整数字符串（> 2^53）在格式化时按字符串分组，绝不先转 Number 丢精度；
 * - int64 / uint64 解码使用 BigInt，默认 scale=1 / offset=0 时工程值保持 BigInt；
 * - formula 使用自写递归下降求值器，不执行任何动态代码；
 * - 所有导出对非法输入返回 null、空串、"—" 或 { ok:false }，不抛未捕获异常。
 */

const DASH = '—';
const MASK = '***';
const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

const HEX_BYTE_TABLE = (() => {
  const table = new Array(256);
  for (let i = 0; i < 256; i += 1) {
    table[i] = i.toString(16).padStart(2, '0').toUpperCase();
  }
  return table;
})();

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function clampDigits(digits, fallback) {
  const n = Number(digits);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(10, Math.max(0, Math.trunc(n)));
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 仅对纯数字串插入千分位，不改变任何数字本身。 */
function groupDigits(digits) {
  return String(digits).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 带符号整数串分组：保留精确数字，剥离多余前导零。 */
function groupSignedInteger(text) {
  let t = String(text).trim();
  let sign = '';
  if (t.startsWith('-')) {
    sign = '-';
    t = t.slice(1);
  } else if (t.startsWith('+')) {
    t = t.slice(1);
  }
  t = t.replace(/^0+(?=\d)/, '');
  if (t === '') t = '0';
  if (/^0+$/.test(t)) sign = '';
  return sign + groupDigits(t);
}

/** 十进制文本分组（保留有效小数，去掉无意义尾零），指数形式原样返回。 */
function groupDecimalText(text) {
  const raw = String(text);
  if (/[eE]/.test(raw)) return raw;
  let t = raw;
  let sign = '';
  if (t.startsWith('-')) {
    sign = '-';
    t = t.slice(1);
  } else if (t.startsWith('+')) {
    t = t.slice(1);
  }
  const dot = t.indexOf('.');
  let intPart = dot >= 0 ? t.slice(0, dot) : t;
  let fracPart = dot >= 0 ? t.slice(dot + 1) : '';
  if (intPart === '') intPart = '0';
  intPart = intPart.replace(/^0+(?=\d)/, '');
  fracPart = fracPart.replace(/0+$/, '');
  let out = groupDigits(intPart);
  if (fracPart !== '') out += `.${fracPart}`;
  return sign + out;
}

function toFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof value === 'string') {
    const t = value.trim();
    if (t === '') return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** 0..65535 的整数偏移；非法返回 null。 */
function toOffsetInteger(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 && value <= 65535 ? value : null;
  }
  if (typeof value === 'bigint') {
    return value >= 0n && value <= 65535n ? Number(value) : null;
  }
  if (typeof value === 'string') {
    const t = value.trim();
    if (!/^\d+$/.test(t)) return null;
    const n = Number(t);
    return Number.isSafeInteger(n) && n <= 65535 ? n : null;
  }
  return null;
}

function toDate(value) {
  if (value === null || value === undefined || value === '') return null;
  let d;
  if (value instanceof Date) {
    d = value;
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    d = new Date(value);
  } else if (typeof value === 'bigint') {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    d = new Date(n);
  } else if (typeof value === 'string') {
    const t = value.trim();
    if (t === '') return null;
    d = new Date(t);
    if (Number.isNaN(d.getTime())) {
      const n = Number(t);
      if (!Number.isFinite(n)) return null;
      d = new Date(n);
    }
  } else {
    return null;
  }
  return Number.isNaN(d.getTime()) ? null : d;
}

// ---------------------------------------------------------------------------
// 数值 / 单位格式化
// ---------------------------------------------------------------------------

/** 千分位 + 固定小数位；NaN/非法 → "—"。大整数字符串按原样分组。 */
export function fmtNumber(value, digits = 0) {
  const d = clampDigits(digits, 0);
  if (typeof value === 'bigint') {
    const grouped = groupSignedInteger(value.toString());
    return d > 0 ? `${grouped}.${'0'.repeat(d)}` : grouped;
  }
  if (typeof value === 'string') {
    const t = value.trim();
    if (t === '') return DASH;
    if (/^[+-]?\d+$/.test(t)) {
      const grouped = groupSignedInteger(t);
      return d > 0 ? `${grouped}.${'0'.repeat(d)}` : grouped;
    }
    const n = Number(t);
    if (!Number.isFinite(n)) return DASH;
    return fmtNumber(n, d);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return DASH;
  const fixed = value.toFixed(d);
  if (/[eE]/.test(fixed)) return fixed;
  const negative = fixed.startsWith('-') && Number(fixed) !== 0;
  const body = negative ? fixed.slice(1) : fixed;
  const dot = body.indexOf('.');
  const intPart = dot >= 0 ? body.slice(0, dot) : body;
  const fracPart = dot >= 0 ? body.slice(dot + 1) : '';
  const grouped = groupDigits(intPart);
  return `${negative ? '-' : ''}${grouped}${fracPart !== '' ? `.${fracPart}` : ''}`;
}

/** 整数千分位；超大整数字符串原样精确分组。 */
export function fmtInt(value) {
  if (typeof value === 'bigint') return groupSignedInteger(value.toString());
  if (typeof value === 'string') {
    const t = value.trim();
    if (t === '') return DASH;
    if (/^[+-]?\d+$/.test(t)) return groupSignedInteger(t);
    const n = Number(t);
    if (!Number.isFinite(n)) return DASH;
    return fmtInt(n);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return DASH;
  const rounded = Math.round(value);
  if (!Number.isFinite(rounded)) return DASH;
  const negative = rounded < 0;
  return `${negative ? '-' : ''}${groupDigits(String(Math.abs(rounded)))}`;
}

/** 固定小数位，不做千分位分组；大整数字符串保持精确文本。 */
export function fmtFloat(value, digits = 2) {
  const d = clampDigits(digits, 2);
  const zeros = d > 0 ? `.${'0'.repeat(d)}` : '';
  if (typeof value === 'bigint') return `${value.toString()}${zeros}`;
  if (typeof value === 'string') {
    const t = value.trim();
    if (t === '') return DASH;
    if (/^[+-]?\d+$/.test(t)) {
      const normalized = t.startsWith('+') ? t.slice(1) : t;
      return `${normalized}${zeros}`;
    }
    const n = Number(t);
    if (!Number.isFinite(n)) return DASH;
    return fmtFloat(n, d);
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return DASH;
  const fixed = value.toFixed(d);
  if (/^-0(?:\.0+)?$/.test(fixed)) return fixed.slice(1);
  return fixed;
}

/** number / boolean / string / null → 展示文本。字符串保持原样，避免二次解释。 */
export function fmtValue(value) {
  if (value === null || value === undefined) return DASH;
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'bigint') return fmtInt(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return DASH;
    if (Number.isInteger(value)) return fmtInt(value);
    return groupDecimalText(String(Number(value.toPrecision(12))));
  }
  if (typeof value === 'string') {
    return value.trim() === '' ? DASH : value;
  }
  return String(value);
}

/** 64 位值优先使用精确的 value_str，避免任何数值化。 */
export function fmtValueStr(value, valueStr) {
  if (typeof valueStr === 'string' && valueStr !== '') return valueStr;
  if (typeof valueStr === 'bigint') return fmtValue(valueStr);
  if (typeof valueStr === 'number' && Number.isFinite(valueStr)) return fmtValue(valueStr);
  return fmtValue(value);
}

/** 1024 进制字节数，例如 "34.2 MB"；B 级不显示小数。 */
export function fmtBytes(bytes) {
  const n = toFiniteNumber(bytes);
  if (n === null || n < 0) return DASH;
  if (n === 0) return '0 B';
  let i = 0;
  let v = n;
  while (v >= 1024 && i < BYTE_UNITS.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${BYTE_UNITS[i]}`;
}

/** 百分比文本，入参已是百分数值（98.6 → "98.6%"）。 */
export function fmtPercent(value, digits = 1) {
  const n = toFiniteNumber(value);
  if (n === null) return DASH;
  const d = clampDigits(digits, 1);
  const fixed = n.toFixed(d);
  if (/^-0(?:\.0+)?$/.test(fixed)) return `${fixed.slice(1)}%`;
  return `${fixed}%`;
}

/** 延迟：< 1000ms 用毫秒，否则用秒（保留 1 位小数）。 */
export function fmtLatency(ms) {
  const n = toFiniteNumber(ms);
  if (n === null || n < 0) return DASH;
  if (n < 1000) return `${Math.round(n)} ms`;
  return `${(n / 1000).toFixed(1)} s`;
}

/** 持续时间："3s" / "2m 14s" / "1h 04m"；入参为毫秒。 */
export function fmtDuration(ms) {
  const n = toFiniteNumber(ms);
  if (n === null || n < 0) return DASH;
  const total = Math.floor(n / 1000);
  if (total < 60) return `${total}s`;
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days}d ${pad2(hours)}h`;
  if (hours > 0) return `${hours}h ${pad2(minutes)}m`;
  return `${minutes}m ${pad2(seconds)}s`;
}

/** 运行时长："3d 4h 12m"；入参为秒。 */
export function fmtUptime(seconds) {
  const n = toFiniteNumber(seconds);
  if (n === null || n < 0) return DASH;
  const total = Math.floor(n);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${secs}s`;
}

/** 本地时间 "22:10:05.421"；withMs=false 时省略毫秒。 */
export function fmtTime(ts, withMs = true) {
  const d = toDate(ts);
  if (!d) return DASH;
  const base = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  if (!withMs) return base;
  return `${base}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

/** 本地日期时间 "2026-11-30 22:10:05"。 */
export function fmtDateTime(ts) {
  const d = toDate(ts);
  if (!d) return DASH;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** 相对时间："3 秒前" / "2 分钟前"；基于 Date.now()（展示函数，允许读时钟）。 */
export function fmtRelative(ts) {
  const d = toDate(ts);
  if (!d) return DASH;
  const diff = Date.now() - d.getTime();
  if (!Number.isFinite(diff) || diff < 1000) return '刚刚';
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return `${seconds} 秒前`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  return `${Math.floor(months / 12)} 年前`;
}

// ---------------------------------------------------------------------------
// Hex / 字节工具
// ---------------------------------------------------------------------------

function bytesToHex(bytes) {
  const parts = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) parts[i] = HEX_BYTE_TABLE[bytes[i]];
  return parts.join(' ');
}

function utf8Encode(text) {
  if (typeof TextEncoder !== 'undefined') {
    try {
      return new TextEncoder().encode(text);
    } catch {
      // 回退到手工编码
    }
  }
  const out = [];
  for (const ch of String(text)) {
    const cp = ch.codePointAt(0);
    if (cp <= 0x7f) {
      out.push(cp);
    } else if (cp <= 0x7ff) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp <= 0xffff) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return Uint8Array.from(out);
}

function decodeUtf8(bytes) {
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch {
      // 回退到 Latin-1
    }
  }
  let s = '';
  for (let i = 0; i < bytes.length; i += 1) s += String.fromCharCode(bytes[i]);
  return s;
}

/**
 * 任意可接受的字节输入 → Uint8Array；非法返回 null。
 * 支持 Uint8Array / ArrayBuffer / TypedArray / number[] / Hex 字符串。
 */
function coerceBytes(input) {
  try {
    if (input === null || input === undefined) return null;
    if (input instanceof Uint8Array) return input;
    if (typeof ArrayBuffer !== 'undefined' && input instanceof ArrayBuffer) {
      return new Uint8Array(input.slice(0));
    }
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength));
    }
    if (Array.isArray(input)) {
      if (!input.every((b) => typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 255)) {
        return null;
      }
      return Uint8Array.from(input);
    }
    if (typeof input === 'string') return parseHex(input);
    return null;
  } catch {
    return null;
  }
}

/** 字节 / 数组 / Hex 文本 → "01 03 00 00 00 0A"（大写、单空格分隔）。 */
export function fmtHex(input) {
  try {
    if (input === null || input === undefined) return '';
    if (typeof input === 'string') {
      const bytes = parseHex(input);
      if (bytes) return bytesToHex(bytes);
      const stripped = input.replace(/0x/gi, '');
      if (/^[0-9a-fA-F\s,;:_-]*$/.test(stripped)) return '';
      return bytesToHex(utf8Encode(input));
    }
    const bytes = coerceBytes(input);
    return bytes ? bytesToHex(bytes) : '';
  } catch {
    return '';
  }
}

/** Hex 文本 → Uint8Array；兼容空格/换行/逗号/冒号/0x 前缀；非法返回 null。 */
export function parseHex(text) {
  try {
    if (text === null || text === undefined) return null;
    if (text instanceof Uint8Array) return text.slice();
    if (typeof ArrayBuffer !== 'undefined' && text instanceof ArrayBuffer) {
      return new Uint8Array(text.slice(0));
    }
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(text)) {
      return new Uint8Array(text.buffer.slice(text.byteOffset, text.byteOffset + text.byteLength));
    }
    if (Array.isArray(text)) {
      if (!text.every((b) => typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 255)) {
        return null;
      }
      return Uint8Array.from(text);
    }
    if (typeof text !== 'string') return null;
    let s = text.trim();
    if (s === '') return null;
    s = s.replace(/0x/gi, '').replace(/[\s,;:_-]+/g, '');
    if (s === '' || !/^[0-9a-fA-F]+$/.test(s)) return null;
    if (s.length % 2 !== 0) return null;
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i += 1) {
      out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  } catch {
    return null;
  }
}

/** CRC-16/MODBUS（反射多项式 0xA001，初值 0xFFFF）；非法输入返回 null。 */
export function crc16Modbus(input) {
  try {
    const bytes = coerceBytes(input);
    if (!bytes) return null;
    let crc = 0xffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc ^= bytes[i];
      for (let bit = 0; bit < 8; bit += 1) {
        crc = (crc & 1) ? ((crc >>> 1) ^ 0xa001) : (crc >>> 1);
      }
    }
    return crc & 0xffff;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 功能码 / 异常码 / 状态标签
// ---------------------------------------------------------------------------

const FC_NAMES = {
  0x01: '读线圈',
  0x02: '读离散输入',
  0x03: '读保持寄存器',
  0x04: '读输入寄存器',
  0x05: '写单线圈',
  0x06: '写单寄存器',
  0x0f: '写多线圈',
  0x10: '写多寄存器',
};

function toCodeNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value) & 0xff;
  if (typeof value === 'bigint') return Number(value & 0xffn);
  if (typeof value === 'string') {
    const t = value.trim();
    if (/^0x[0-9a-f]+$/i.test(t)) return parseInt(t, 16) & 0xff;
    if (/^\d+$/.test(t)) return Number(t) & 0xff;
  }
  return null;
}

function hex2(value) {
  return (value & 0xff).toString(16).padStart(2, '0').toUpperCase();
}

/** 功能码标签："03 读保持寄存器"；异常功能码（|0x80）给出基础功能名。 */
export function fcName(fc) {
  const n = toCodeNumber(fc);
  if (n === null) return DASH;
  if (n & 0x80) {
    const base = n & 0x7f;
    const baseName = FC_NAMES[base] || '未知功能码';
    return `${hex2(n)} 异常响应 · ${baseName}`;
  }
  const name = FC_NAMES[n];
  return name ? `${hex2(n)} ${name}` : `${hex2(n)} 未知功能码`;
}

const EXCEPTION_NAMES = {
  0x01: 'Illegal Function · 非法功能码',
  0x02: 'Illegal Data Address · 非法数据地址',
  0x03: 'Illegal Data Value · 非法数据值',
  0x04: 'Server Device Failure · 从站设备故障',
  0x05: 'Acknowledge · 已确认（处理中）',
  0x06: 'Server Device Busy · 从站设备忙',
  0x08: 'Memory Parity Error · 存储奇偶校验错误',
  0x0a: 'Gateway Path Unavailable · 网关路径不可用',
  0x0b: 'Gateway Target Device Failed to Respond · 网关目标设备无响应',
};

/** Modbus 异常码标签："02 Illegal Data Address · 非法数据地址"。 */
export function exceptionName(code) {
  const n = toCodeNumber(code);
  if (n === null) return DASH;
  const text = EXCEPTION_NAMES[n] || 'Unknown Exception · 未知异常码';
  return `${hex2(n)} ${text}`;
}

const MODE_LABELS = {
  rtu: { full: 'RTU', short: 'RTU' },
  tcp: { full: 'TCP', short: 'TCP' },
  rtu_over_tcp: { full: 'RTU over TCP', short: 'R.TCP' },
  rtu_over_udp: { full: 'RTU over UDP', short: 'R.UDP' },
};

function normalizeModbusMode(mode) {
  if (typeof mode !== 'string') return null;
  const key = mode.trim().toLowerCase();
  if (key === 'rtu' || key === 'tcp' || key === 'rtu_over_tcp' || key === 'rtu_over_udp') {
    return key;
  }
  if (key === 'rtu-over-tcp' || key === 'rtu_tcp' || key === 'rtutcp' || key === 'tcp_rtu') {
    return 'rtu_over_tcp';
  }
  if (key === 'rtu-over-udp' || key === 'rtu_udp' || key === 'rtuudp' || key === 'udp_rtu' || key === 'udp') {
    return 'rtu_over_udp';
  }
  if (key === 'mbap' || key === 'modbus_tcp' || key === 'modbus-tcp') return 'tcp';
  return null;
}

/** 传输模式全称：RTU / TCP / RTU over TCP / RTU over UDP。 */
export function modeLabel(mode) {
  const key = normalizeModbusMode(mode);
  if (key) return MODE_LABELS[key].full;
  return mode === null || mode === undefined || mode === '' ? DASH : String(mode);
}

/** 传输模式缩写：RTU / TCP / R.TCP / R.UDP。 */
export function modeShortLabel(mode) {
  const key = normalizeModbusMode(mode);
  if (key) return MODE_LABELS[key].short;
  return mode === null || mode === undefined || mode === '' ? DASH : String(mode);
}

/** 报文方向："TX ▶" / "◀ RX"。 */
export function directionLabel(dir) {
  const key = typeof dir === 'string' ? dir.trim().toLowerCase() : '';
  if (key === 'tx') return 'TX ▶';
  if (key === 'rx') return '◀ RX';
  return DASH;
}

const RESULT_LABELS = {
  ok: '成功',
  timeout: '超时',
  crc_err: 'CRC 错误',
  exception: '异常响应',
  io_err: 'IO 错误',
};

export function resultLabel(result) {
  return RESULT_LABELS[result] || DASH;
}

const REGISTER_TYPE_LABELS = {
  coil: '线圈',
  discrete: '离散输入',
  holding: '保持寄存器',
  input: '输入寄存器',
};

export function registerTypeLabel(type) {
  return REGISTER_TYPE_LABELS[type] || DASH;
}

const ACCESS_LABELS = {
  ro: '只读',
  wo: '只写',
  rw: '读写',
};

export function accessLabel(access) {
  return ACCESS_LABELS[access] || DASH;
}

const TASK_MODE_LABELS = {
  periodic: '周期采集',
  conditional: '条件采集',
  event: '事件触发',
};

export function taskModeLabel(mode) {
  return TASK_MODE_LABELS[mode] || DASH;
}

const QUALITY_LABELS = {
  good: '良好',
  init: '初始化',
  bad_comm: '通信中断',
  invalid: '无效',
  stale: '过期',
  paused: '暂停',
};

export function qualityLabel(q) {
  return QUALITY_LABELS[q] || DASH;
}

const HEALTH_LABELS = {
  online: '在线',
  degraded: '降级',
  offline: '离线',
  probing: '探测中',
  disabled: '停用',
  ok: '正常',
  stopped: '已停止',
};

export function healthLabel(h) {
  return HEALTH_LABELS[h] || DASH;
}

const CONTROL_STATUS_LABELS = {
  accepted: '已受理',
  running: '执行中',
  succeeded: '成功',
  failed: '失败',
  unknown_timeout: '结果未知（超时）',
  rejected: '已拒绝',
};

export function controlStatusLabel(s) {
  return CONTROL_STATUS_LABELS[s] || DASH;
}

const SEVERITY_LABELS = {
  info: '提示',
  warn: '警告',
  error: '错误',
  critical: '严重',
};

export function severityLabel(s) {
  return SEVERITY_LABELS[s] || DASH;
}

// ---------------------------------------------------------------------------
// Modbus 帧解析（RTU / TCP MBAP / RTU over TCP / RTU over UDP）
// ---------------------------------------------------------------------------

const READ_FCS = new Set([0x01, 0x02, 0x03, 0x04]);

function u16(bytes, offset) {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function createDecodedFrame(mode) {
  return {
    ok: false,
    mode,
    kind: 'request',
    slaveId: null,
    functionCode: null,
    fcLabel: '',
    startAddress: null,
    quantity: null,
    byteCount: null,
    mbap: null,
    pduHex: '',
    payloadHex: '',
    crc: null,
    exception: null,
    error: '',
  };
}

function decodeReadPdu(fc, payload, out) {
  const maxQuantity = (fc === 0x01 || fc === 0x02) ? 2000 : 125;
  const countMatches = payload.length >= 1 && payload.length === payload[0] + 1;
  // 4 字节载荷既可能是读请求（地址+数量），也可能是 byteCount=3 的响应；
  // 用数量是否落在协议上限内做保守判别。
  if (countMatches && payload.length === 4) {
    const quantity = u16(payload, 2);
    if (quantity >= 1 && quantity <= maxQuantity) {
      out.kind = 'request';
      out.startAddress = u16(payload, 0);
      out.quantity = quantity;
      return;
    }
    out.kind = 'response';
    out.byteCount = payload[0];
    return;
  }
  if (countMatches) {
    out.kind = 'response';
    out.byteCount = payload[0];
    return;
  }
  if (payload.length >= 4) {
    out.kind = 'request';
    out.startAddress = u16(payload, 0);
    out.quantity = u16(payload, 2);
    return;
  }
  out.error = '读功能码数据长度不足';
}

function decodeModbusPdu(pdu, out) {
  if (!pdu || pdu.length < 1) {
    out.error = '帧长度不足';
    return;
  }
  const fc = pdu[0];
  const payload = pdu.subarray(1);
  out.functionCode = fc;
  out.fcLabel = fcName(fc);
  out.payloadHex = bytesToHex(payload);

  // 异常响应：FC | 0x80，PDU 载荷首字节为异常码。
  if (fc & 0x80) {
    out.kind = 'exception';
    if (payload.length >= 1) {
      const code = payload[0];
      out.exception = { code, label: exceptionName(code) };
    } else {
      out.error = '异常响应缺少异常码';
    }
    return;
  }

  if (READ_FCS.has(fc)) {
    decodeReadPdu(fc, payload, out);
    return;
  }

  if (fc === 0x05 || fc === 0x06) {
    if (payload.length < 4) {
      out.error = '写单寄存器数据长度不足';
      return;
    }
    out.kind = 'request';
    out.startAddress = u16(payload, 0);
    out.quantity = 1;
    return;
  }

  if (fc === 0x0f || fc === 0x10) {
    if (payload.length === 4) {
      // 写多请求的响应回显：起始地址 + 数量。
      out.kind = 'response';
      out.startAddress = u16(payload, 0);
      out.quantity = u16(payload, 2);
      return;
    }
    if (payload.length >= 5) {
      out.kind = 'request';
      out.startAddress = u16(payload, 0);
      out.quantity = u16(payload, 2);
      out.byteCount = payload[4];
      if (payload.length !== 5 + out.byteCount) out.error = '字节数与帧长度不一致';
      return;
    }
    out.error = '写多寄存器数据长度不足';
    return;
  }

  // 未知功能码：尽力呈现通用字段，不阻断展示。
  if (payload.length >= 4) {
    out.startAddress = u16(payload, 0);
    out.quantity = u16(payload, 2);
  }
}

function inferFrameMode(bytes) {
  if (bytes.length >= 8) {
    const protocolId = u16(bytes, 2);
    const length = u16(bytes, 4);
    if (protocolId === 0 && length >= 2 && length <= 254 && bytes.length >= 6 + length) {
      return 'tcp';
    }
  }
  return 'rtu';
}

function parseTcpAdu(bytes, out) {
  if (bytes.length < 8) {
    out.error = '帧长度不足';
    return out;
  }
  const transactionId = u16(bytes, 0);
  const protocolId = u16(bytes, 2);
  const length = u16(bytes, 4);
  const unitId = bytes[6];
  out.slaveId = unitId;
  out.mbap = { transactionId, protocolId, length, unitId };
  // TCP ADU 无 CRC16。
  out.crc = null;
  if (protocolId !== 0) {
    out.error = 'MBAP 协议标识非法';
    return out;
  }
  if (length < 2 || length > 254) {
    out.error = 'MBAP 长度非法';
    return out;
  }
  const total = 6 + length;
  if (bytes.length < total) {
    out.error = '帧长度不足';
    return out;
  }
  const pdu = bytes.subarray(7, total);
  out.pduHex = bytesToHex(pdu);
  out.payloadHex = pdu.length > 1 ? bytesToHex(pdu.subarray(1)) : '';
  decodeModbusPdu(pdu, out);
  out.ok = out.error === '';
  return out;
}

function parseRtuAdu(bytes, out) {
  if (bytes.length < 4) {
    out.error = '帧长度不足';
    return out;
  }
  const n = bytes.length;
  // RTU 帧尾：CRC16 低字节在前。
  const received = bytes[n - 2] | (bytes[n - 1] << 8);
  let computed = 0xffff;
  for (let i = 0; i < n - 2; i += 1) {
    computed ^= bytes[i];
    for (let bit = 0; bit < 8; bit += 1) {
      computed = (computed & 1) ? ((computed >>> 1) ^ 0xa001) : (computed >>> 1);
    }
  }
  computed &= 0xffff;
  out.slaveId = bytes[0];
  out.crc = { present: true, computed, received, ok: computed === received };
  const pdu = bytes.subarray(1, n - 2);
  out.pduHex = bytesToHex(pdu);
  out.payloadHex = pdu.length > 1 ? bytesToHex(pdu.subarray(1)) : '';
  decodeModbusPdu(pdu, out);
  if (!out.crc.ok) out.error = 'CRC 校验失败';
  out.ok = out.error === '';
  return out;
}

/**
 * 解析一条 Modbus ADU。
 * @param {string|Uint8Array|number[]} bytesOrHex 帧字节或 Hex 文本
 * @param {"rtu"|"tcp"|"rtu_over_tcp"|"rtu_over_udp"} [mode] 通道传输模式
 * @returns {object} 契约 §5 定义的 DecodedFrame
 */
export function parseModbusFrame(bytesOrHex, mode) {
  const normalized = normalizeModbusMode(mode);
  try {
    const bytes = coerceBytes(bytesOrHex);
    const out = createDecodedFrame(normalized || 'rtu');
    if (!bytes) {
      out.error = 'Hex 解析失败';
      return out;
    }
    if (bytes.length === 0) {
      out.error = '帧长度不足';
      return out;
    }
    const resolved = normalized || inferFrameMode(bytes);
    out.mode = resolved;
    if (resolved === 'tcp') return parseTcpAdu(bytes, out);
    return parseRtuAdu(bytes, out);
  } catch {
    const fallback = createDecodedFrame(normalized || 'rtu');
    fallback.error = '帧解析失败';
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// 地址换算（0-based offset ↔ 常见 PLC 编号）
// ---------------------------------------------------------------------------

const REGISTER_TYPES = new Set(['coil', 'discrete', 'holding', 'input']);
const PLC_BASE = {
  holding: 40001,
  input: 30001,
  coil: 1,
  discrete: 10001,
};

function normalizeRegisterType(type) {
  if (type === null || type === undefined || type === '') return 'holding';
  if (typeof type !== 'string') return null;
  const key = type.trim().toLowerCase();
  return REGISTER_TYPES.has(key) ? key : null;
}

/**
 * 0-based 偏移 → 展示地址。
 * mode="offset" 原样输出；mode="plc" 使用 40001/30001/00001/10001 编号。
 * 偏移越界（<0 或 >65535）返回 null。
 */
export function formatAddress(offset, mode = 'offset', registerType = 'holding') {
  const value = toOffsetInteger(offset);
  const type = normalizeRegisterType(registerType);
  if (value === null || type === null) return null;
  const modeKey = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
  if (modeKey === 'plc' || modeKey === 'plc5' || modeKey === 'plc_numbering' || modeKey === 'plc-numbering') {
    const base = PLC_BASE[type];
    const address = base + value;
    if (type === 'coil' || type === 'discrete') return String(address).padStart(5, '0');
    return String(address);
  }
  return String(value);
}

/**
 * PLC 编号或纯偏移 → 0-based 偏移；非法/越界返回 null。
 * 编号区间与该寄存器类型的基址相关（区间彼此重叠，由 registerType 消歧）。
 */
export function parseAddress(text, registerType = 'holding') {
  try {
    const type = normalizeRegisterType(registerType);
    if (type === null) return null;
    if (typeof text === 'number') {
      return Number.isInteger(text) && text >= 0 && text <= 65535 ? text : null;
    }
    if (typeof text === 'bigint') {
      return text >= 0n && text <= 65535n ? Number(text) : null;
    }
    if (typeof text !== 'string') return null;
    let t = text.trim().replace(/[\s_]+/g, '');
    if (t === '') return null;
    if (/^0x[0-9a-f]+$/i.test(t)) {
      const n = parseInt(t.slice(2), 16);
      return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : null;
    }
    if (t.startsWith('-')) return null;
    if (t.startsWith('+')) t = t.slice(1);
    if (!/^\d+$/.test(t) || t.length > 6) return null;
    const n = Number(t);
    if (!Number.isSafeInteger(n)) return null;
    const base = PLC_BASE[type];
    if (n >= base && n <= base + 65535) return n - base;
    if (n >= 0 && n <= 65535) return n;
    return null;
  } catch {
    return null;
  }
}

/** 地址区间标签："0 – 9" / "40001 – 40010"；非法返回 "—"。 */
export function addressRangeLabel(start, quantity, mode = 'offset', registerType = 'holding') {
  const begin = toOffsetInteger(start);
  const count = toOffsetInteger(quantity);
  if (begin === null || count === null || count <= 0 || begin + count - 1 > 65535) return DASH;
  const first = formatAddress(begin, mode, registerType);
  const last = formatAddress(begin + count - 1, mode, registerType);
  if (first === null || last === null) return DASH;
  return `${first} – ${last}`;
}

// ---------------------------------------------------------------------------
// 测点解码（10 种数据类型 × 4 种字序）
// ---------------------------------------------------------------------------

// 每种字序把“线上的字节序列”重排为规范大端 A B C D ...。
const BYTE_ORDER_PERMS = {
  ABCD: {
    16: [0, 1],
    32: [0, 1, 2, 3],
    64: [0, 1, 2, 3, 4, 5, 6, 7],
  },
  CDAB: {
    16: [0, 1],
    32: [2, 3, 0, 1],
    64: [6, 7, 4, 5, 2, 3, 0, 1],
  },
  BADC: {
    16: [1, 0],
    32: [1, 0, 3, 2],
    64: [1, 0, 3, 2, 5, 4, 7, 6],
  },
  DCBA: {
    16: [1, 0],
    32: [3, 2, 1, 0],
    64: [7, 6, 5, 4, 3, 2, 1, 0],
  },
};

const DATA_TYPE_META = {
  bool: { size: 2, is64: false },
  int16: { size: 2, is64: false },
  uint16: { size: 2, is64: false },
  int32: { size: 4, is64: false },
  uint32: { size: 4, is64: false },
  float32: { size: 4, is64: false },
  int64: { size: 8, is64: true },
  uint64: { size: 8, is64: true },
  float64: { size: 8, is64: false },
  string: { size: 0, is64: false, string: true },
};

function normalizeByteOrder(order) {
  if (order === null || order === undefined || order === '') return 'ABCD';
  if (typeof order !== 'string') return null;
  const key = order.trim().toUpperCase();
  return BYTE_ORDER_PERMS[key] ? key : null;
}

function permuteBytes(bytes, order, byteLength) {
  const width = byteLength === 2 ? 16 : (byteLength === 4 ? 32 : 64);
  const perm = BYTE_ORDER_PERMS[order][width];
  const out = new Uint8Array(byteLength);
  for (let i = 0; i < byteLength; i += 1) out[i] = bytes[perm[i]];
  return out;
}

/** 浮点清洗展示：去掉 IEEE-754 噪声，保留有意义数字。 */
function cleanFloatString(value, precision) {
  if (!Number.isFinite(value)) return String(value);
  const rounded = Number(value.toPrecision(precision));
  return formatEngNumber(rounded);
}

/** 工程值文本：10 位小数内清洗尾零，极大/极小值退回指数表示。 */
function formatEngNumber(value) {
  if (!Number.isFinite(value)) return '';
  if (Number.isInteger(value)) return String(value);
  const abs = Math.abs(value);
  if (abs !== 0 && (abs < 1e-6 || abs >= 1e21)) {
    return String(Number(value.toPrecision(12)));
  }
  let s = value.toFixed(10);
  s = s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  if (s === '-0') s = '0';
  return s;
}

function parseRangeBound(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return value;
  if (typeof value === 'string') {
    const t = value.trim();
    if (t === '') return null;
    if (/^[+-]?\d+$/.test(t)) {
      try {
        return BigInt(t);
      } catch {
        return null;
      }
    }
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function compareNumeric(value, bound) {
  if (typeof value === 'bigint' && typeof bound === 'bigint') {
    return value < bound ? -1 : (value > bound ? 1 : 0);
  }
  if (typeof value === 'bigint' && typeof bound === 'number' && Number.isSafeInteger(bound)) {
    return value < BigInt(bound) ? -1 : (value > BigInt(bound) ? 1 : 0);
  }
  if (typeof value === 'number' && typeof bound === 'bigint') {
    if (Number.isSafeInteger(value)) {
      const b = BigInt(value);
      return b < bound ? -1 : (b > bound ? 1 : 0);
    }
    return value < Number(bound) ? -1 : (value > Number(bound) ? 1 : 0);
  }
  if (typeof value !== 'number' || typeof bound !== 'number') return null;
  if (!Number.isFinite(value) || !Number.isFinite(bound)) return null;
  return value < bound ? -1 : (value > bound ? 1 : 0);
}

function checkOutOfRange(value, minValid, maxValid) {
  if (typeof value !== 'number' && typeof value !== 'bigint') return false;
  const min = parseRangeBound(minValid);
  const max = parseRangeBound(maxValid);
  if (min !== null) {
    const cmp = compareNumeric(value, min);
    if (cmp !== null && cmp < 0) return true;
  }
  if (max !== null) {
    const cmp = compareNumeric(value, max);
    if (cmp !== null && cmp > 0) return true;
  }
  return false;
}

// ---- 公式递归下降求值（零动态代码执行） ----

function tokenizeFormula(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      const match = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(i));
      if (!match) return null;
      const num = Number(match[0]);
      if (!Number.isFinite(num)) return null;
      tokens.push({ t: 'num', v: num });
      i += match[0].length;
      continue;
    }
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
      const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
      if (!match) return null;
      tokens.push({ t: 'ident', v: match[0].toLowerCase() });
      i += match[0].length;
      continue;
    }
    if ('+-*/(),'.includes(ch)) {
      tokens.push({ t: 'op', v: ch });
      i += 1;
      continue;
    }
    return null;
  }
  return tokens;
}

function applyFormulaFunction(name, args) {
  switch (name) {
    case 'abs':
      if (args.length !== 1) throw new Error('abs');
      return Math.abs(args[0]);
    case 'min':
      if (args.length === 0) throw new Error('min');
      return Math.min(...args);
    case 'max':
      if (args.length === 0) throw new Error('max');
      return Math.max(...args);
    case 'round': {
      if (args.length < 1 || args.length > 2) throw new Error('round');
      const digits = args.length > 1 ? Math.max(0, Math.min(10, Math.trunc(args[1]))) : 0;
      const factor = 10 ** digits;
      return Math.round(args[0] * factor) / factor;
    }
    case 'clamp': {
      if (args.length !== 3) throw new Error('clamp');
      const lo = Math.min(args[1], args[2]);
      const hi = Math.max(args[1], args[2]);
      return Math.min(hi, Math.max(lo, args[0]));
    }
    default:
      throw new Error('unknown');
  }
}

function parseFormulaPrimary(state) {
  state.depth += 1;
  if (state.depth > 64) throw new Error('depth');
  const token = state.tokens[state.pos];
  if (!token) throw new Error('eof');
  let value;
  if (token.t === 'num') {
    state.pos += 1;
    value = token.v;
  } else if (token.t === 'ident') {
    state.pos += 1;
    if (token.v === 'x') {
      value = state.x;
    } else if (token.v === 'pi') {
      value = Math.PI;
    } else if (token.v === 'e') {
      value = Math.E;
    } else {
      const open = state.tokens[state.pos];
      if (!open || open.t !== 'op' || open.v !== '(') throw new Error('call');
      state.pos += 1;
      const args = [];
      const closing = state.tokens[state.pos];
      if (closing && closing.t === 'op' && closing.v === ')') {
        state.pos += 1;
      } else {
        while (true) {
          args.push(parseFormulaExpr(state));
          const sep = state.tokens[state.pos];
          if (sep && sep.t === 'op' && sep.v === ',') {
            state.pos += 1;
            continue;
          }
          if (sep && sep.t === 'op' && sep.v === ')') {
            state.pos += 1;
            break;
          }
          throw new Error('args');
        }
      }
      value = applyFormulaFunction(token.v, args);
    }
  } else if (token.t === 'op' && token.v === '(') {
    state.pos += 1;
    value = parseFormulaExpr(state);
    const closing = state.tokens[state.pos];
    if (!closing || closing.t !== 'op' || closing.v !== ')') throw new Error('paren');
    state.pos += 1;
  } else {
    throw new Error('unexpected');
  }
  state.depth -= 1;
  return value;
}

function parseFormulaUnary(state) {
  const token = state.tokens[state.pos];
  if (token && token.t === 'op' && (token.v === '+' || token.v === '-')) {
    state.pos += 1;
    const value = parseFormulaUnary(state);
    return token.v === '-' ? -value : value;
  }
  return parseFormulaPrimary(state);
}

function parseFormulaTerm(state) {
  let value = parseFormulaUnary(state);
  while (state.pos < state.tokens.length) {
    const token = state.tokens[state.pos];
    if (!token || token.t !== 'op' || (token.v !== '*' && token.v !== '/')) break;
    state.pos += 1;
    const right = parseFormulaUnary(state);
    if (token.v === '/' && right === 0) throw new Error('div0');
    value = token.v === '*' ? value * right : value / right;
  }
  return value;
}

function parseFormulaExpr(state) {
  let value = parseFormulaTerm(state);
  while (state.pos < state.tokens.length) {
    const token = state.tokens[state.pos];
    if (!token || token.t !== 'op' || (token.v !== '+' && token.v !== '-')) break;
    state.pos += 1;
    const right = parseFormulaTerm(state);
    value = token.v === '+' ? value + right : value - right;
  }
  return value;
}

function evaluateFormula(expression, x) {
  try {
    if (typeof expression !== 'string') return { ok: false, error: '公式语法错误' };
    const tokens = tokenizeFormula(expression);
    if (!tokens || tokens.length === 0) return { ok: false, error: '公式语法错误' };
    if (tokens.length > 512) return { ok: false, error: '公式过于复杂' };
    const state = { tokens, pos: 0, depth: 0, x };
    const value = parseFormulaExpr(state);
    if (state.pos !== tokens.length) return { ok: false, error: '公式语法错误' };
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, error: '公式求值失败' };
    }
    return { ok: true, value };
  } catch {
    return { ok: false, error: '公式语法错误' };
  }
}

function applyTransform(raw, options, exactInt) {
  let scaleValue = options.scale;
  let offsetValue = options.offset;
  if (scaleValue === undefined || scaleValue === null || scaleValue === '') scaleValue = 1;
  if (offsetValue === undefined || offsetValue === null || offsetValue === '') offsetValue = 0;
  const scale = Number(scaleValue);
  const offset = Number(offsetValue);
  if (!Number.isFinite(scale) || !Number.isFinite(offset)) {
    return { ok: false, error: '缩放参数非法' };
  }
  const formula = typeof options.formula === 'string' ? options.formula.trim() : '';
  const isBig = typeof raw === 'bigint';
  let value;

  if (exactInt && isBig && formula === '') {
    // 64 位整型 + 默认/整数缩放：全程 BigInt，不经过 float64。
    if (Number.isSafeInteger(scale) && Number.isSafeInteger(offset)) {
      value = raw * BigInt(scale) + BigInt(offset);
    } else {
      const numeric = Number(raw) * scale + offset;
      if (!Number.isFinite(numeric)) return { ok: false, error: '工程值计算失败' };
      value = numeric;
    }
  } else {
    const x = isBig ? Number(raw) : raw;
    let numeric = x * scale + offset;
    if (!Number.isFinite(numeric)) return { ok: false, error: '工程值计算失败' };
    if (formula !== '') {
      const evaluated = evaluateFormula(formula, numeric);
      if (!evaluated.ok) return evaluated;
      numeric = evaluated.value;
    }
    value = numeric;
  }

  const engStr = typeof value === 'bigint' ? value.toString() : formatEngNumber(value);
  return {
    ok: true,
    value,
    str: engStr,
    outOfRange: checkOutOfRange(value, options.minValid, options.maxValid),
  };
}

/**
 * 解码单个测点的寄存器数据。
 * @param {object} options { hex|bytes, dataType, byteOrder, scale, offset,
 *                           bitOffset, formula, minValid, maxValid, unit }
 * @returns {{ok:boolean,bytes:Uint8Array,rawValue:*,rawStr:string,
 *            engValue:*,engStr:string,error:string,is64Bit:boolean,outOfRange:boolean}}
 */
export function decodeRegisterData(options) {
  const result = {
    ok: false,
    bytes: new Uint8Array(0),
    rawValue: null,
    rawStr: '',
    engValue: null,
    engStr: '',
    error: '',
    is64Bit: false,
    outOfRange: false,
  };
  try {
    if (!options || typeof options !== 'object') {
      result.error = '参数缺失';
      return result;
    }
    const dataType = typeof options.dataType === 'string'
      ? options.dataType.trim().toLowerCase()
      : '';
    const meta = DATA_TYPE_META[dataType];
    if (!meta) {
      result.error = '未知数据类型';
      return result;
    }
    result.is64Bit = !!meta.is64;

    const source = options.hex !== undefined && options.hex !== null
      ? options.hex
      : options.bytes;
    const bytes = coerceBytes(source);
    if (!bytes) {
      result.error = 'Hex 解析失败';
      return result;
    }
    result.bytes = bytes.slice();

    // 字符串：按 UTF-8 解码，清除尾部的 \0 与空白；字序枚举不适用于字符串。
    // 可选 string_swap_bytes 交换每个 16 位寄存器内的两个字节（config-model §2.3）。
    if (meta.string) {
      let stringBytes = bytes;
      const swapBytes = options.stringSwapBytes === true || options.string_swap_bytes === true;
      if (swapBytes && bytes.length > 1) {
        stringBytes = new Uint8Array(bytes.length);
        for (let i = 0; i < bytes.length; i += 2) {
          stringBytes[i] = i + 1 < bytes.length ? bytes[i + 1] : bytes[i];
          if (i + 1 < bytes.length) stringBytes[i + 1] = bytes[i];
        }
      }
      const text = decodeUtf8(stringBytes).replace(/[\u0000\s]+$/, '');
      result.rawValue = text;
      result.rawStr = text;
      result.engValue = text;
      result.engStr = text;
      result.ok = true;
      return result;
    }

    const order = normalizeByteOrder(options.byteOrder);
    if (!order) {
      result.error = '未知字节序';
      return result;
    }

    // bool：线圈/离散输入至少 1 字节；寄存器配合 bit_offset（0–15）。
    if (dataType === 'bool') {
      if (bytes.length < 1) {
        result.error = '寄存器数据不足';
        return result;
      }
      const hasBitOffset = options.bitOffset !== null &&
        options.bitOffset !== undefined && options.bitOffset !== '';
      let bit;
      if (hasBitOffset) {
        const bitOffset = Number(options.bitOffset);
        if (!Number.isInteger(bitOffset) || bitOffset < 0 || bitOffset > 15) {
          result.error = '位偏移非法';
          return result;
        }
        if (bytes.length >= 2) {
          const word = u16(permuteBytes(bytes, order, 2), 0);
          bit = (word >> bitOffset) & 1;
        } else if (bitOffset <= 7) {
          bit = (bytes[0] >> bitOffset) & 1;
        } else {
          result.error = '位偏移非法';
          return result;
        }
      } else if (bytes.length >= 2) {
        bit = u16(permuteBytes(bytes, order, 2), 0) !== 0 ? 1 : 0;
      } else {
        bit = bytes[0] !== 0 ? 1 : 0;
      }
      result.rawValue = bit;
      result.rawStr = String(bit);
      const transformed = applyTransform(bit, options, false);
      if (!transformed.ok) {
        result.error = transformed.error;
        return result;
      }
      result.engValue = transformed.value;
      result.engStr = transformed.str;
      result.outOfRange = transformed.outOfRange;
      result.ok = true;
      return result;
    }

    const needed = meta.size;
    if (bytes.length < needed) {
      result.error = `寄存器数据不足（需要 ${needed} 字节）`;
      return result;
    }
    const canonical = permuteBytes(bytes, order, needed);
    const view = new DataView(canonical.buffer, canonical.byteOffset, canonical.byteLength);
    let rawValue;
    let rawStr;

    switch (dataType) {
      case 'int16':
        rawValue = view.getInt16(0, false);
        rawStr = String(rawValue);
        break;
      case 'uint16':
        rawValue = view.getUint16(0, false);
        rawStr = String(rawValue);
        break;
      case 'int32':
        rawValue = view.getInt32(0, false);
        rawStr = String(rawValue);
        break;
      case 'uint32':
        rawValue = view.getUint32(0, false);
        rawStr = String(rawValue);
        break;
      case 'float32':
        rawValue = view.getFloat32(0, false);
        rawStr = cleanFloatString(rawValue, 7);
        break;
      case 'float64':
        rawValue = view.getFloat64(0, false);
        rawStr = cleanFloatString(rawValue, 15);
        break;
      case 'int64': {
        let big = 0n;
        for (let i = 0; i < 8; i += 1) big = (big << 8n) | BigInt(canonical[i]);
        if (big >= 0x8000000000000000n) big -= 0x10000000000000000n;
        rawValue = big;
        rawStr = big.toString();
        break;
      }
      case 'uint64': {
        let big = 0n;
        for (let i = 0; i < 8; i += 1) big = (big << 8n) | BigInt(canonical[i]);
        rawValue = big;
        rawStr = big.toString();
        break;
      }
      default:
        result.error = '未知数据类型';
        return result;
    }

    result.rawValue = rawValue;
    result.rawStr = rawStr;
    const transformed = applyTransform(rawValue, options, dataType === 'int64' || dataType === 'uint64');
    if (!transformed.ok) {
      result.error = transformed.error;
      return result;
    }
    result.engValue = transformed.value;
    result.engStr = transformed.str;
    result.outOfRange = transformed.outOfRange;
    result.ok = true;
    return result;
  } catch {
    result.ok = false;
    result.error = result.error || '解码失败';
    return result;
  }
}

// ---------------------------------------------------------------------------
// 虚拟点依赖拓扑排序
// ---------------------------------------------------------------------------

/**
 * Kahn 拓扑排序并检出依赖环。
 * nodes: [{ id, depends_on: [id...] }]
 * 返回 { order: string[], cycle: string[] }；环中节点按原始顺序列出。
 */
export function topoSortVirtualPoints(nodes) {
  try {
    if (!Array.isArray(nodes)) return { order: [], cycle: [] };
    const list = [];
    const index = new Map();
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      const rawId = node.id;
      const id = typeof rawId === 'string' ? rawId : (rawId === null || rawId === undefined ? '' : String(rawId));
      if (id === '' || index.has(id)) continue;
      const depsRaw = Array.isArray(node.depends_on)
        ? node.depends_on
        : (Array.isArray(node.dependsOn) ? node.dependsOn : []);
      const deps = [];
      const seenDeps = new Set();
      for (const dep of depsRaw) {
        const depId = typeof dep === 'string'
          ? dep
          : (dep === null || dep === undefined ? '' : String(dep));
        if (depId === '') continue;
        if (seenDeps.has(depId)) continue;
        seenDeps.add(depId);
        deps.push(depId);
      }
      index.set(id, list.length);
      list.push({ id, deps });
    }

    const size = list.length;
    const adjacency = Array.from({ length: size }, () => []);
    const indegree = new Array(size).fill(0);
    for (let i = 0; i < size; i += 1) {
      for (const depId of list[i].deps) {
        const depIndex = index.get(depId);
        if (depIndex === undefined) continue; // 外部测点依赖不参与本图
        adjacency[depIndex].push(i);
        indegree[i] += 1;
      }
    }

    const queue = [];
    for (let i = 0; i < size; i += 1) {
      if (indegree[i] === 0) queue.push(i);
    }
    const order = [];
    const sorted = new Array(size).fill(false);
    let head = 0;
    while (head < queue.length) {
      const current = queue[head];
      head += 1;
      sorted[current] = true;
      order.push(list[current].id);
      for (const next of adjacency[current]) {
        indegree[next] -= 1;
        if (indegree[next] === 0) queue.push(next);
      }
    }

    // 未排序节点包含环本身与“依赖环的下游”；仅报告真正处于环上的节点。
    const state = new Uint8Array(size); // 0=未访问 1=栈中 2=完成
    const stack = [];
    const inCycle = new Set();
    const visit = (start) => {
      state[start] = 1;
      stack.push(start);
      for (const next of adjacency[start]) {
        if (sorted[next]) continue;
        if (state[next] === 0) {
          visit(next);
        } else if (state[next] === 1) {
          const pos = stack.lastIndexOf(next);
          if (pos >= 0) {
            for (let k = pos; k < stack.length; k += 1) inCycle.add(list[stack[k]].id);
          }
        }
      }
      stack.pop();
      state[start] = 2;
    };
    for (let i = 0; i < size; i += 1) {
      if (!sorted[i] && state[i] === 0) visit(i);
    }
    const cycle = list.filter((item) => inCycle.has(item.id)).map((item) => item.id);
    return { order, cycle };
  } catch {
    return { order: [], cycle: [] };
  }
}

// ---------------------------------------------------------------------------
// 其他工具
// ---------------------------------------------------------------------------

/** 敏感值脱敏：空值保持空串，其余固定返回 "***"。 */
export function maskSecret(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' && value === '') return '';
  return MASK;
}

/** 深拷贝：优先 structuredClone；不可用时递归回退（支持 Date/Map/Set/BigInt/循环）。 */
export function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // 回退到手工克隆
    }
  }
  try {
    return cloneFallback(value, new WeakMap());
  } catch {
    return value;
  }
}

function cloneFallback(value, seen) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof RegExp) return new RegExp(value.source, value.flags);
  if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) return value.slice(0);
  if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(value)) {
    if (typeof value.slice === 'function') return value.slice();
    return new Uint8Array(value.buffer.slice(0));
  }
  if (value instanceof Map) {
    const out = new Map();
    seen.set(value, out);
    for (const [k, v] of value) out.set(cloneFallback(k, seen), cloneFallback(v, seen));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set();
    seen.set(value, out);
    for (const item of value) out.add(cloneFallback(item, seen));
    return out;
  }
  if (Array.isArray(value)) {
    const out = [];
    seen.set(value, out);
    for (const item of value) out.push(cloneFallback(item, seen));
    return out;
  }
  const out = {};
  seen.set(value, out);
  for (const key of Object.keys(value)) out[key] = cloneFallback(value[key], seen);
  return out;
}

/** 结构化 JSON 相等（键顺序无关，支持 BigInt / Date / 循环引用）。 */
export function sameJSON(a, b) {
  try {
    return deepEqual(a, b, new WeakMap());
  } catch {
    return false;
  }
}

function pairVisited(seen, a, b) {
  let set = seen.get(a);
  if (!set) {
    set = new WeakSet();
    seen.set(a, set);
  }
  if (set.has(b)) return true;
  set.add(b);
  return false;
}

function deepEqual(a, b, seen) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) {
    return true;
  }
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (typeof a !== 'object') return false;
  // 先登记对象对，避免循环数组/对象造成无限递归。
  if (pairVisited(seen, a, b)) return true;
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (a instanceof RegExp || b instanceof RegExp) {
    return a instanceof RegExp && b instanceof RegExp &&
      a.source === b.source && a.flags === b.flags;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i], seen)) return false;
    }
    return true;
  }
  if (typeof ArrayBuffer !== 'undefined' && (ArrayBuffer.isView(a) || ArrayBuffer.isView(b))) {
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b)) return false;
    if (a.constructor !== b.constructor || a.byteLength !== b.byteLength) return false;
    const va = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const vb = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    for (let i = 0; i < va.length; i += 1) {
      if (va[i] !== vb[i]) return false;
    }
    return true;
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) return false;
    for (const [key, value] of a) {
      if (!b.has(key) || !deepEqual(value, b.get(key), seen)) return false;
    }
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
    for (const item of a) {
      if (!b.has(item)) return false;
    }
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!deepEqual(a[key], b[key], seen)) return false;
  }
  return true;
}
