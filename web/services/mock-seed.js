/**
 * EdgeLink 工作台 Mock 种子数据与场景构造（第一阶段）。
 *
 * `createSeed(scenario)` 每次调用都返回一份全新的 state 深拷贝，供 `mock-adapter.js`
 * 重建运行状态。state 形状固定为 config / service / runtime 三段：
 *
 * state = {
 *   scenario: "normal" | "comm_faults" | "core_offline" | "storage_degraded" | "empty",
 *   config: {
 *     active: ConfigBundle,             // 当前运行配置，符合 config-model.md §3
 *     draft: ConfigBundle,              // 草稿完整配置 + base_revision（revision 字段表示 base revision）
 *     status: DraftStatus,              // { dirty, changed_count, changed_paths, base_revision,
 *                                       //   active_revision, conflict, updated_at, last_validated_at }
 *     active_revision: number,
 *     revisions: [{ revision, schema_version, status, comment, created_at,
 *                   payload: ConfigBundle }]   // 按 revision 降序（新→旧）
 *   },
 *   service: {
 *     status: "running" | "offline",
 *     core_reachable: boolean,
 *     version, node_id, api_addr, started_at, uptime_sec, rss_mb,
 *     settings: { node_id, history_retention_days, history_max_mb,
 *                 forward_queue_max_mb, diag_ring_capacity, api_bind, log_level }
 *   },
 *   runtime: {
 *     channelStatus: { [channel_id]: { status, status_detail, device_count, online_count,
 *                                      success_rate, p95_ms, last_error,
 *                                      stats: { total, ok, timeout, crc_err, exception,
 *                                               io_err, min_ms, avg_ms, p95_ms } } },
 *     deviceStatus: { [device_id]: { health, fail_count, success_rate,
 *                                    last_success_at, last_error } },
 *     pointRuntime: { "<device_id>.<point_id>": { value, value_str, raw, raw_str,
 *                                                 quality, sampled_at, last_good_value,
 *                                                 last_good_str, last_good_at } },
 *     taskRuntime: { "<device_id>.<task_id>": { enabled, effective_interval_ms,
 *                                               last_status, last_duration_ms,
 *                                               last_run_at, last_error } },
 *     faults: FaultView[]        // 按 ts_ms 降序（新→旧）
 *     controls: ControlView[]    // 按 created_at 降序，覆盖 accepted/running/succeeded/
 *                                // failed/unknown_timeout/rejected
 *     forwards: { [target_id]: { status, last_error, last_sent_at, connection,
 *                                queue: { depth, bytes, max_items, max_bytes,
 *                                         sent_total, failed_total, evicted_total },
 *                                samples: [{ ts, msg_id, bytes, preview, status }] } },
 *     frames: FrameView[]        // 按 ts 升序、seq 递增；正常事务 TX/RX 成对，
 *                                // 超时事务只有 TX（物理上不会有响应）
 *     capture: { active, status, started_at, max_duration_sec, max_size_mb,
 *                elapsed_sec, bytes, frames, remaining_sec },
 *     storage: StorageQuota,
 *     metrics: MetricsView,      // 含最近 60 点 trend
 *     logs: [{ ts, level, message }]  // 约 30 行，旧→新
 *   }
 * }
 *
 * 约定：
 * - 所有时间为 Unix ms；revision payload 的 exported_at 为 ISO 字符串。
 * - 测点值由固定种子 LCG 生成，除“当前时间”外每次加载结果一致、可复现。
 * - 64 位测点同时给出 value/value_str；`value_str` 为精确十进制字符串，绝不经过 float。
 * - runtime 中不含任何 DOM/浏览器对象，可在 Node 与模块测试中直接使用。
 */

import { crc16Modbus, fmtHex } from "../format.js";

/** 模拟场景定义；顺序固定：normal → comm_faults → core_offline → storage_degraded → empty。 */
export const SCENARIOS = [
  {
    id: "normal",
    label: "正常运行",
    short: "正常",
    description: "4 通道 / 6 设备 / 151 个物理测点实时跳动；1 台设备降级、2 条未恢复故障、MES 转发重连中。",
  },
  {
    id: "comm_faults",
    label: "部分通信异常",
    short: "通信异常",
    description: "电表连续超时离线并降频探测；同总线设备正常；条件任务暂停；CRC 错/异常响应/控制结果未知。",
  },
  {
    id: "core_offline",
    label: "核心服务离线",
    short: "核心离线",
    description: "核心 API 不可达，保留最后已知拓扑与测点；变更请求返回 CORE_OFFLINE，实时刷新暂停。",
  },
  {
    id: "storage_degraded",
    label: "存储降级",
    short: "存储降级",
    description: "磁盘剩余 12MB，历史写入暂停；续传队列高积压；写控制返回 503 STORAGE_UNAVAILABLE。",
  },
  {
    id: "empty",
    label: "空配置",
    short: "空配置",
    description: "全新部署：0 通道 / 0 设备 / 0 模板 / 0 规则 / 0 转发目标，从站关闭，无报文与故障。",
  },
];

export const SCENARIO_IDS = SCENARIOS.map((item) => item.id);

export const CHANNEL_IDS = ["ch_rs485_1", "ch_rs485_2", "ch_tcp_plc1", "ch_rtutcp_vfd"];
export const DEVICE_IDS = [
  "dev_meter_01",
  "dev_meter_02",
  "dev_meter_03",
  "dev_temp_01",
  "dev_plc_01",
  "dev_vfd_01",
];
export const TEMPLATE_IDS = ["tpl_power_meter", "tpl_vfd", "tpl_temp_humidity", "tpl_plc_io"];

export const DATA_TYPES = [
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
export const BYTE_ORDERS = ["ABCD", "CDAB", "BADC", "DCBA"];
export const TASK_MODES = ["periodic", "conditional", "event"];
export const HISTORY_POLICIES = ["none", "periodic", "on_change", "deadband", "all", "on_event"];
export const REGISTER_TYPES = ["coil", "discrete", "holding", "input"];
export const FORWARD_TYPES = ["mqtt", "http", "tcp_custom", "udp_custom"];
export const QUALITY_STATES = ["good", "init", "bad_comm", "invalid", "stale", "paused"];

const LCG_SEED_VALUES = 0x2f6e2b1d;
const LCG_SEED_FRAMES = 0x51ed270b;
const LCG_SEED_TREND = 0x1a2b3c4d;

/* 避免在源码中出现外链字面量；这些都只是 Mock 配置数据，不会发起任何网络请求。 */
const SCHEME_TCP = "tcp" + "://";
const SCHEME_HTTP = "http" + "://";

const MS_MINUTE = 60 * 1000;
const MS_HOUR = 60 * MS_MINUTE;

/* -------------------------------------------------------------------------- */
/* 通用工具                                                                    */
/* -------------------------------------------------------------------------- */

function clone(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => clone(item));
  const out = {};
  for (const key of Object.keys(value)) out[key] = clone(value[key]);
  return out;
}

function createRng(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function jitterOf(rng, amplitude) {
  if (!amplitude) return 0;
  return (rng() * 2 - 1) * amplitude;
}

function roundTo(value, digits) {
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

function trimFixed(value, digits) {
  if (!Number.isFinite(value)) return "—";
  let text = value.toFixed(digits);
  if (text.indexOf(".") >= 0) {
    text = text.replace(/0+$/, "").replace(/\.$/, "");
  }
  if (text === "-0") text = "0";
  return text;
}

function decimalsFromScale(scale) {
  if (!scale || scale >= 1) return 0;
  const text = String(scale);
  if (text.indexOf("e-") >= 0) return Math.min(6, Math.abs(Number(text.split("e-")[1])));
  const dot = text.indexOf(".");
  return dot < 0 ? 0 : text.length - dot - 1;
}

function isoAt(ts) {
  return new Date(ts).toISOString();
}

function hist(policy, options = {}) {
  if (policy === "deadband") {
    return {
      policy,
      deadband: options.deadband === undefined ? 0.5 : options.deadband,
      min_interval_ms: options.min_interval_ms === undefined ? 5000 : options.min_interval_ms,
    };
  }
  if (policy === "periodic") {
    return { policy, interval_ms: options.interval_ms === undefined ? 60000 : options.interval_ms };
  }
  if (policy === "on_change") return { policy };
  return { policy };
}

function task(id, name, mode, intervalMs, functionCode, startAddress, quantity, priority, enabled) {
  return {
    id,
    name,
    mode,
    interval_ms: intervalMs,
    function_code: functionCode,
    start_address: startAddress,
    quantity,
    priority: priority || "normal",
    enabled: enabled !== false,
  };
}

function p(id, name, taskId, address, dataType, byteOrder, scale, unit, extra = {}) {
  return Object.assign(
    {
      id,
      name,
      task_id: taskId,
      address,
      data_type: dataType,
      byte_order: byteOrder,
      scale,
      offset: 0,
      unit,
      stale_after_ms: 5000,
      history: hist("none"),
    },
    extra,
  );
}

function pre(pointId, op, value, requireGood) {
  return {
    point: pointId,
    op,
    value,
    require_good_quality: requireGood !== false,
  };
}

function stepWrite(id, functionCode, address, valueExpr, timeoutMs) {
  return {
    id,
    type: "modbus_write",
    function_code: functionCode,
    address,
    value_expr: valueExpr,
    timeout_ms: timeoutMs === undefined ? 1000 : timeoutMs,
  };
}

function stepDelay(id, delayMs) {
  return { id, type: "delay", delay_ms: delayMs };
}

function stepReadBack(id, functionCode, address, dataType, expectedExpr, extra = {}) {
  return Object.assign(
    {
      id,
      type: "read_back",
      function_code: functionCode,
      address,
      data_type: dataType,
      expected_expr: expectedExpr,
      timeout_ms: 1000,
    },
    extra,
  );
}

function stepCheck(id, pointId, op, value) {
  return { id, type: "check_point", point: pointId, op, value };
}

/** 模板内 Lua 脚本的安全限额（首版契约值）。 */
function scriptLimits() {
  return { timeout_ms: 200, call_stack: 64, queue: 32, rate_per_sec: 10 };
}

function scriptCounters(seedValue, dropped, errorCount, lastTriggeredAt) {
  return {
    triggered_total: seedValue,
    dropped_total: dropped,
    error_total: errorCount,
    last_triggered_at: lastTriggeredAt,
  };
}

/* -------------------------------------------------------------------------- */
/* 设备模板                                                                    */
/* -------------------------------------------------------------------------- */

function powerMeterTemplate() {
  const alarmFlag = {
    0: "无告警",
    1: "过压",
    2: "欠压",
    3: "过流",
    4: "过载",
    5: "通讯故障",
  };
  const statusWordMap = {
    0: "运行",
    1: "待机",
    2: "告警",
    3: "故障",
    4: "维护",
  };
  return {
    id: "tpl_power_meter",
    version: "1.0.0",
    name: "通用三相电表模板",
    description: "三相电压电流、功率电能采集与继电器分合闸控制；故障标志可条件触发详情采集。",
    tasks: [
      task("task_vi", "电压电流快采", "periodic", 1000, 3, 0, 24, "high", true),
      task("task_energy", "电能量慢采", "periodic", 5000, 3, 100, 8, "normal", true),
      task("task_status", "状态字与继电器", "periodic", 2000, 3, 200, 4, "normal", true),
      task("task_fault_detail", "故障详情条件采集", "conditional", 1000, 3, 300, 10, "low", false),
      task("task_identity", "铭牌与运行时长", "periodic", 30000, 3, 400, 6, "low", true),
      task("task_alarm_snapshot", "过压告警快照", "event", 0, 3, 310, 4, "normal", true),
    ],
    points: [
      p("pt_voltage_a", "A相电压", "task_vi", 0, "uint16", "ABCD", 0.1, "V", {
        min_valid: 80,
        max_valid: 260,
        history: hist("deadband", { deadband: 0.2, min_interval_ms: 5000 }),
      }),
      p("pt_voltage_b", "B相电压", "task_vi", 1, "uint16", "ABCD", 0.1, "V", {
        min_valid: 80,
        max_valid: 260,
        history: hist("deadband", { deadband: 0.2, min_interval_ms: 5000 }),
      }),
      p("pt_voltage_c", "C相电压", "task_vi", 2, "uint16", "ABCD", 0.1, "V", {
        min_valid: 80,
        max_valid: 260,
        history: hist("deadband", { deadband: 0.2, min_interval_ms: 5000 }),
      }),
      p("pt_current_a", "A相电流", "task_vi", 3, "uint16", "ABCD", 0.01, "A", {
        min_valid: 0,
        max_valid: 100,
        history: hist("deadband", { deadband: 0.05, min_interval_ms: 5000 }),
      }),
      p("pt_current_b", "B相电流", "task_vi", 4, "uint16", "ABCD", 0.01, "A", {
        min_valid: 0,
        max_valid: 100,
        history: hist("deadband", { deadband: 0.05, min_interval_ms: 5000 }),
      }),
      p("pt_current_c", "C相电流", "task_vi", 5, "uint16", "ABCD", 0.01, "A", {
        min_valid: 0,
        max_valid: 100,
        history: hist("deadband", { deadband: 0.05, min_interval_ms: 5000 }),
      }),
      p("pt_power_a", "A相有功功率", "task_vi", 6, "int32", "CDAB", 0.001, "kW", {
        min_valid: -50,
        max_valid: 50,
        history: hist("periodic", { interval_ms: 10000 }),
      }),
      p("pt_power_b", "B相有功功率", "task_vi", 8, "int32", "CDAB", 0.001, "kW", {
        min_valid: -50,
        max_valid: 50,
        history: hist("periodic", { interval_ms: 10000 }),
      }),
      p("pt_power_c", "C相有功功率", "task_vi", 10, "int32", "CDAB", 0.001, "kW", {
        min_valid: -50,
        max_valid: 50,
        history: hist("periodic", { interval_ms: 10000 }),
      }),
      p("pt_power_total", "总有功功率", "task_vi", 12, "int32", "CDAB", 0.001, "kW", {
        min_valid: -150,
        max_valid: 150,
        history: hist("deadband", { deadband: 0.05, min_interval_ms: 5000 }),
      }),
      p("pt_pf", "总功率因数", "task_vi", 14, "int16", "BADC", 0.001, "", {
        min_valid: -1,
        max_valid: 1,
        history: hist("deadband", { deadband: 0.005, min_interval_ms: 5000 }),
      }),
      p("pt_freq", "电网频率", "task_vi", 15, "uint16", "ABCD", 0.01, "Hz", {
        min_valid: 45,
        max_valid: 55,
        history: hist("deadband", { deadband: 0.02, min_interval_ms: 5000 }),
      }),
      p("pt_voltage_ab", "AB线电压", "task_vi", 16, "uint16", "ABCD", 0.1, "V", {
        min_valid: 300,
        max_valid: 450,
        history: hist("deadband", { deadband: 0.5, min_interval_ms: 5000 }),
      }),
      p("pt_voltage_bc", "BC线电压", "task_vi", 17, "uint16", "ABCD", 0.1, "V", {
        min_valid: 300,
        max_valid: 450,
        history: hist("deadband", { deadband: 0.5, min_interval_ms: 5000 }),
      }),
      p("pt_voltage_ca", "CA线电压", "task_vi", 18, "uint16", "ABCD", 0.1, "V", {
        min_valid: 300,
        max_valid: 450,
        history: hist("deadband", { deadband: 0.5, min_interval_ms: 5000 }),
      }),
      p("pt_thd_voltage_a", "A相电压谐波畸变率", "task_vi", 19, "float32", "DCBA", 1, "%", {
        min_valid: 0,
        max_valid: 20,
        history: hist("deadband", { deadband: 0.1, min_interval_ms: 5000 }),
      }),
      p("pt_thd_current_a", "A相电流谐波畸变率", "task_vi", 21, "float32", "BADC", 1, "%", {
        min_valid: 0,
        max_valid: 50,
        history: hist("deadband", { deadband: 0.1, min_interval_ms: 5000 }),
      }),
      p("pt_voltage_phase_angle_a", "A相电压电流夹角", "task_vi", 23, "int16", "ABCD", 0.1, "°", {
        min_valid: -180,
        max_valid: 180,
        history: hist("periodic", { interval_ms: 30000 }),
      }),
      p("pt_energy_total", "正向有功总电能", "task_energy", 100, "uint64", "DCBA", 1, "kWh", {
        min_valid: 0,
        stale_after_ms: 60000,
        history: hist("periodic", { interval_ms: 60000 }),
      }),
      p("pt_energy_reactive", "正向无功总电能", "task_energy", 104, "uint32", "CDAB", 0.1, "kvarh", {
        min_valid: 0,
        stale_after_ms: 60000,
        history: hist("periodic", { interval_ms: 60000 }),
      }),
      p("pt_energy_today", "当日正向电能", "task_energy", 106, "uint16", "ABCD", 0.1, "kWh", {
        min_valid: 0,
        max_valid: 9999,
        stale_after_ms: 60000,
        history: hist("periodic", { interval_ms: 60000 }),
      }),
      p("pt_energy_export", "反向电能", "task_energy", 107, "uint16", "ABCD", 0.1, "kWh", {
        min_valid: 0,
        max_valid: 9999,
        stale_after_ms: 60000,
        history: hist("none"),
      }),
      p("pt_status_word", "电表状态字", "task_status", 200, "uint16", "ABCD", 1, "", {
        enum_map: statusWordMap,
        stale_after_ms: 15000,
        history: hist("on_change"),
      }),
      p("pt_relay_state", "继电器状态", "task_status", 201, "bool", "ABCD", 1, "", {
        bit_offset: 0,
        stale_after_ms: 15000,
        history: hist("on_change"),
      }),
      p("pt_fault_flag", "故障总标志", "task_status", 202, "bool", "ABCD", 1, "", {
        bit_offset: 0,
        stale_after_ms: 15000,
        history: hist("on_change"),
      }),
      p("pt_meter_serial", "电表出厂序列号", "task_identity", 400, "string", "ABCD", 1, "", {
        byte_len: 8,
        string_swap_bytes: false,
        stale_after_ms: 120000,
        history: hist("none"),
      }),
      p("pt_run_hours", "累计运行时长", "task_identity", 404, "uint32", "ABCD", 1, "h", {
        min_valid: 0,
        stale_after_ms: 120000,
        history: hist("periodic", { interval_ms: 60000 }),
      }),
      p("pt_fault_code", "当前故障码", "task_fault_detail", 300, "uint16", "ABCD", 1, "", {
        enum_map: alarmFlag,
        stale_after_ms: 60000,
        history: hist("on_change"),
      }),
      p("pt_fault_count", "累计故障次数", "task_fault_detail", 301, "uint16", "ABCD", 1, "次", {
        min_valid: 0,
        stale_after_ms: 60000,
        history: hist("on_change"),
      }),
      p("pt_last_trip_reason", "最近跳闸原因", "task_alarm_snapshot", 310, "uint16", "ABCD", 1, "", {
        enum_map: alarmFlag,
        stale_after_ms: 300000,
        history: hist("on_change"),
      }),
    ],
    virtual_points: [
      {
        id: "vpt_over_voltage",
        name: "过压告警标志",
        data_type: "bool",
        source: "expression",
        expression: "pt_voltage_a > 250 or pt_voltage_b > 250 or pt_voltage_c > 250",
        depends_on: ["pt_voltage_a", "pt_voltage_b", "pt_voltage_c"],
        history: hist("on_change"),
      },
      {
        id: "vpt_phase_imbalance",
        name: "三相电压不平衡",
        data_type: "bool",
        source: "expression",
        expression: "abs(pt_voltage_a - pt_voltage_b) > 15",
        depends_on: ["pt_voltage_a", "pt_voltage_b"],
        history: hist("on_change"),
      },
      {
        id: "vpt_power_factor_low",
        name: "功率因数偏低",
        data_type: "bool",
        source: "expression",
        expression: "pt_pf < 0.85",
        depends_on: ["pt_pf"],
        history: hist("on_change"),
      },
      {
        id: "vpt_fault_active",
        name: "故障活跃",
        data_type: "bool",
        source: "expression",
        expression: "pt_fault_flag or pt_status_word >= 3",
        depends_on: ["pt_fault_flag", "pt_status_word"],
        history: hist("on_change"),
      },
    ],
    control_templates: [
      {
        id: "ctrl_trip_relay",
        name: "继电器分闸",
        description: "写继电器控制寄存器将目标状态置为 0，延时后读回确认；失败时清理并恢复继电器。",
        params: [
          { name: "target_state", type: "uint16", required: true, min: 0, max: 1, default: 0 },
        ],
        preconditions: [pre("pt_voltage_a", "lt", 450), pre("pt_relay_state", "eq", true)],
        steps: [
          stepWrite("step_write", 6, 201, "params.target_state", 1000),
          stepDelay("step_wait", 300),
          stepReadBack("step_confirm", 3, 201, "bool", "params.target_state", {
            bit_offset: 0,
            quantity: 1,
          }),
        ],
        cleanup_steps: [stepWrite("step_restore_relay", 6, 201, "1", 1000)],
      },
      {
        id: "ctrl_set_relay",
        name: "继电器合闸",
        description: "前置检查电压后写入继电器控制寄存器，并读回确认目标状态。",
        params: [
          { name: "target_state", type: "uint16", required: true, min: 0, max: 1, default: 1 },
        ],
        preconditions: [pre("pt_voltage_a", "lt", 450)],
        steps: [
          stepCheck("step_precheck", "pt_voltage_a", "lt", 450),
          stepWrite("step_write", 6, 201, "params.target_state", 1000),
          stepDelay("step_wait", 200),
          stepReadBack("step_confirm", 3, 201, "bool", "params.target_state", {
            bit_offset: 0,
            quantity: 1,
          }),
        ],
        cleanup_steps: [],
      },
    ],
    rules: [
      {
        id: "rule_fault_detail_poll",
        name: "故障标志为 1 时启用详情采集",
        type: "conditional_task",
        enabled: true,
        when: { op: "eq", point: "pt_fault_flag", value: true },
        target_task_id: "task_fault_detail",
        last_triggered_at: null,
        trigger_count: 0,
      },
      {
        id: "rule_overvoltage_event",
        name: "过压上升沿触发告警快照",
        type: "event_task",
        enabled: true,
        when: { op: "rising_edge", point: "vpt_over_voltage" },
        target_task_id: "task_alarm_snapshot",
        last_triggered_at: null,
        trigger_count: 0,
      },
    ],
    scripts: [
      {
        id: "scr_phase_alarm",
        name: "相序异常告警",
        enabled: true,
        trigger: {
          mode: "on_point_change",
          points: ["pt_voltage_a", "pt_voltage_b", "pt_voltage_c"],
        },
        code: [
          "-- 监测三相电压偏差，超标时点亮虚拟告警点",
          "local va = point.get('pt_voltage_a')",
          "local vb = point.get('pt_voltage_b')",
          "local vc = point.get('pt_voltage_c')",
          "if va == nil or vb == nil or vc == nil then",
          "  return",
          "end",
          "local maxv = math.max(va.value, vb.value, vc.value)",
          "local minv = math.min(va.value, vb.value, vc.value)",
          "if maxv - minv > 20 then",
          "  point.set('vpt_phase_imbalance', true)",
          "  log.warn('三相电压偏差过大', { max = maxv, min = minv })",
          "end",
        ].join("\n"),
        limits: scriptLimits(),
        counters: scriptCounters(26, 0, 0, null),
      },
    ],
  };
}

function vfdTemplate() {
  return {
    id: "tpl_vfd",
    version: "1.2.0",
    name: "通用变频器模板",
    description: "覆盖输出频率/电压/电流、直流母线、功率、能耗与故障字；支持启停控制与过载虚拟点。",
    tasks: [
      task("task_vfd_fast", "变频器快速遥测", "periodic", 500, 3, 0, 24, "high", true),
      task("task_vfd_slow", "变频器铭牌与慢变量", "periodic", 3000, 3, 100, 12, "normal", true),
    ],
    points: [
      p("pt_output_freq", "输出频率", "task_vfd_fast", 0, "uint16", "ABCD", 0.01, "Hz", {
        min_valid: 0,
        max_valid: 60,
        stale_after_ms: 3000,
        history: hist("deadband", { deadband: 0.05, min_interval_ms: 1000 }),
      }),
      p("pt_output_voltage", "输出电压", "task_vfd_fast", 1, "uint16", "ABCD", 0.1, "V", {
        min_valid: 0,
        max_valid: 460,
        stale_after_ms: 3000,
        history: hist("deadband", { deadband: 0.2, min_interval_ms: 1000 }),
      }),
      p("pt_output_current", "输出电流", "task_vfd_fast", 2, "uint16", "ABCD", 0.01, "A", {
        min_valid: 0,
        max_valid: 60,
        stale_after_ms: 3000,
        history: hist("deadband", { deadband: 0.1, min_interval_ms: 1000 }),
      }),
      p("pt_dc_bus_voltage", "直流母线电压", "task_vfd_fast", 3, "uint16", "ABCD", 0.1, "V", {
        min_valid: 0,
        max_valid: 800,
        stale_after_ms: 3000,
        history: hist("deadband", { deadband: 1, min_interval_ms: 1000 }),
      }),
      p("pt_motor_speed", "电机转速", "task_vfd_fast", 4, "uint16", "ABCD", 1, "rpm", {
        min_valid: 0,
        max_valid: 3000,
        stale_after_ms: 3000,
        history: hist("deadband", { deadband: 2, min_interval_ms: 1000 }),
      }),
      p("pt_output_power", "输出功率", "task_vfd_fast", 5, "float32", "CDAB", 1, "kW", {
        min_valid: 0,
        max_valid: 30,
        stale_after_ms: 3000,
        history: hist("periodic", { interval_ms: 10000 }),
      }),
      p("pt_torque", "电机转矩", "task_vfd_fast", 7, "float32", "ABCD", 1, "N·m", {
        min_valid: -100,
        max_valid: 200,
        stale_after_ms: 3000,
        history: hist("deadband", { deadband: 0.2, min_interval_ms: 1000 }),
      }),
      p("pt_igbt_temp", "IGBT 模块温度", "task_vfd_fast", 9, "int16", "BADC", 0.1, "°C", {
        min_valid: -20,
        max_valid: 100,
        stale_after_ms: 3000,
        history: hist("deadband", { deadband: 0.2, min_interval_ms: 1000 }),
      }),
      p("pt_fault_code", "变频器故障码", "task_vfd_fast", 10, "uint16", "ABCD", 1, "", {
        enum_map: {
          0: "无故障",
          1: "过流",
          2: "过压",
          3: "欠压",
          4: "过热",
          5: "通讯故障",
        },
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_warning_code", "变频器告警码", "task_vfd_fast", 11, "uint16", "ABCD", 1, "", {
        enum_map: { 0: "无告警", 1: "风扇告警", 2: "温度预警", 3: "母线低" },
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_run_hours", "累计运行时长", "task_vfd_fast", 12, "uint32", "CDAB", 1, "h", {
        min_valid: 0,
        stale_after_ms: 15000,
        history: hist("periodic", { interval_ms: 60000 }),
      }),
      p("pt_energy_kwh", "累计输出电能", "task_vfd_fast", 14, "float64", "ABCD", 1, "kWh", {
        min_valid: 0,
        stale_after_ms: 15000,
        history: hist("periodic", { interval_ms: 30000 }),
      }),
      p("pt_lifetime_runtime", "全生命周期运行时长", "task_vfd_fast", 18, "int64", "DCBA", 1, "s", {
        min_valid: 0,
        stale_after_ms: 60000,
        history: hist("periodic", { interval_ms: 60000 }),
      }),
      p("pt_bus_capacitor_temp", "母线电容温度", "task_vfd_fast", 22, "int16", "BADC", 0.1, "°C", {
        min_valid: -20,
        max_valid: 95,
        stale_after_ms: 3000,
        history: hist("deadband", { deadband: 0.2, min_interval_ms: 1000 }),
      }),
      p("pt_fan_1_hours", "风扇 1 运行时长", "task_vfd_fast", 23, "uint16", "ABCD", 1, "h", {
        min_valid: 0,
        stale_after_ms: 60000,
        history: hist("periodic", { interval_ms: 60000 }),
      }),
      p("pt_motor_poles", "电机极数", "task_vfd_slow", 100, "uint16", "ABCD", 1, "", {
        min_valid: 1,
        max_valid: 12,
        stale_after_ms: 120000,
        history: hist("none"),
      }),
      p("pt_rated_voltage", "额定电压", "task_vfd_slow", 101, "uint16", "ABCD", 0.1, "V", {
        min_valid: 100,
        max_valid: 500,
        stale_after_ms: 120000,
        history: hist("none"),
      }),
      p("pt_rated_current", "额定电流", "task_vfd_slow", 102, "uint16", "ABCD", 0.01, "A", {
        min_valid: 0,
        max_valid: 100,
        stale_after_ms: 120000,
        history: hist("none"),
      }),
      p("pt_serial_number", "变频器序列号", "task_vfd_slow", 103, "string", "ABCD", 1, "", {
        byte_len: 8,
        string_swap_bytes: false,
        stale_after_ms: 120000,
        history: hist("none"),
      }),
      p("pt_running", "运行中", "task_vfd_slow", 107, "bool", "ABCD", 1, "", {
        bit_offset: 0,
        stale_after_ms: 15000,
        history: hist("on_change"),
      }),
      p("pt_bus_voltage_ripple", "母线电压纹波", "task_vfd_slow", 108, "float32", "ABCD", 0.1, "V", {
        min_valid: 0,
        max_valid: 20,
        stale_after_ms: 15000,
        history: hist("deadband", { deadband: 0.1, min_interval_ms: 1000 }),
      }),
    ],
    virtual_points: [
      {
        id: "vpt_overload",
        name: "过载风险",
        data_type: "bool",
        source: "expression",
        expression: "pt_output_current > 38 or pt_fault_code > 0",
        depends_on: ["pt_output_current", "pt_fault_code"],
        history: hist("on_change"),
      },
    ],
    control_templates: [
      {
        id: "ctrl_start",
        name: "变频器启动",
        description: "故障码为 0 且母线电压正常时启动，写入运行命令并读回确认。",
        params: [
          { name: "accel_time_s", type: "uint16", required: true, min: 1, max: 60, default: 5 },
        ],
        preconditions: [
          pre("pt_fault_code", "eq", 0),
          pre("pt_dc_bus_voltage", "gt", 400),
        ],
        steps: [
          stepWrite("step_write", 6, 200, "1", 1000),
          stepDelay("step_wait", 500),
          stepReadBack("step_confirm", 3, 201, "uint16", "1", { quantity: 1 }),
        ],
        cleanup_steps: [],
      },
      {
        id: "ctrl_stop",
        name: "变频器停止",
        description: "输出电流小于 45A 时写入停止命令，延时后读回确认。",
        params: [
          { name: "decel_time_s", type: "uint16", required: true, min: 1, max: 60, default: 3 },
        ],
        preconditions: [pre("pt_output_current", "lt", 45)],
        steps: [
          stepWrite("step_write", 6, 200, "0", 1000),
          stepDelay("step_wait", 600),
          stepReadBack("step_confirm", 3, 201, "uint16", "0", { quantity: 1 }),
        ],
        cleanup_steps: [],
      },
    ],
    rules: [
      {
        id: "rule_vfd_fault",
        name: "故障码上升沿触发快照",
        type: "event_task",
        enabled: true,
        when: { op: "rising_edge", point: "pt_fault_code" },
        target_task_id: "task_vfd_fast",
        last_triggered_at: null,
        trigger_count: 0,
      },
    ],
    scripts: [],
  };
}

function tempHumidityTemplate() {
  return {
    id: "tpl_temp_humidity",
    version: "1.0.0",
    name: "温湿度变送器模板",
    description: "冷库温湿度、露点、电池电压与信号强度采集；高温告警时条件采集告警详情。",
    tasks: [
      task("task_th_periodic", "温湿度周期采集", "periodic", 2000, 4, 0, 4, "normal", true),
      task("task_th_status", "状态与信号", "periodic", 10000, 3, 100, 4, "low", true),
      task("task_th_alarm", "告警详情条件采集", "conditional", 5000, 4, 200, 4, "low", true),
    ],
    points: [
      p("pt_temperature", "环境温度", "task_th_periodic", 0, "int16", "BADC", 0.1, "°C", {
        min_valid: -40,
        max_valid: 85,
        stale_after_ms: 8000,
        history: hist("deadband", { deadband: 0.2, min_interval_ms: 5000 }),
      }),
      p("pt_humidity", "相对湿度", "task_th_periodic", 1, "uint16", "ABCD", 0.1, "%RH", {
        min_valid: 0,
        max_valid: 100,
        stale_after_ms: 8000,
        history: hist("deadband", { deadband: 1, min_interval_ms: 5000 }),
      }),
      p("pt_dew_point", "露点温度", "task_th_periodic", 2, "int16", "BADC", 0.1, "°C", {
        min_valid: -60,
        max_valid: 60,
        stale_after_ms: 8000,
        history: hist("periodic", { interval_ms: 30000 }),
      }),
      p("pt_battery", "电池电压", "task_th_periodic", 3, "uint16", "ABCD", 0.001, "V", {
        min_valid: 2.5,
        max_valid: 3.8,
        stale_after_ms: 30000,
        history: hist("periodic", { interval_ms: 60000 }),
      }),
      p("pt_signal_rssi", "无线信号强度", "task_th_status", 100, "int16", "BADC", 1, "dBm", {
        min_valid: -120,
        max_valid: 0,
        stale_after_ms: 30000,
        history: hist("periodic", { interval_ms: 30000 }),
      }),
      p("pt_alarm_temp", "高温告警", "task_th_status", 101, "bool", "ABCD", 1, "", {
        bit_offset: 0,
        stale_after_ms: 20000,
        history: hist("on_change"),
      }),
      p("pt_alarm_humidity", "高湿告警", "task_th_status", 101, "bool", "ABCD", 1, "", {
        bit_offset: 1,
        stale_after_ms: 20000,
        history: hist("on_change"),
      }),
      p("pt_device_uptime", "设备运行时长", "task_th_status", 102, "uint32", "ABCD", 1, "s", {
        min_valid: 0,
        stale_after_ms: 60000,
        history: hist("none"),
      }),
      p("pt_alarm_count", "告警累计次数", "task_th_alarm", 200, "uint16", "ABCD", 1, "次", {
        min_valid: 0,
        stale_after_ms: 60000,
        history: hist("on_change"),
      }),
      p("pt_last_alarm_code", "最近告警码", "task_th_alarm", 201, "uint16", "ABCD", 1, "", {
        enum_map: { 0: "无告警", 1: "高温", 2: "低温", 3: "高湿", 4: "低湿" },
        stale_after_ms: 60000,
        history: hist("on_change"),
      }),
    ],
    virtual_points: [
      {
        id: "vpt_heat_index",
        name: "体感温度",
        data_type: "float64",
        source: "expression",
        expression: "pt_temperature + pt_humidity * 0.05",
        depends_on: ["pt_temperature", "pt_humidity"],
        history: hist("deadband", { deadband: 0.2, min_interval_ms: 10000 }),
      },
    ],
    control_templates: [],
    rules: [
      {
        id: "rule_th_alarm_poll",
        name: "高温告警时启用告警详情采集",
        type: "conditional_task",
        enabled: true,
        when: { op: "eq", point: "pt_alarm_temp", value: true },
        target_task_id: "task_th_alarm",
        last_triggered_at: null,
        trigger_count: 0,
      },
    ],
    scripts: [],
  };
}

function plcIoTemplate() {
  const alarmMap = {
    0: "无告警",
    1: "急停按下",
    2: "料位低",
    3: "气压低",
    4: "电机过载",
  };
  return {
    id: "tpl_plc_io",
    version: "2.1.0",
    name: "包装线 PLC IO 模板",
    description: "覆盖线圈、离散输入、保持寄存器与输入寄存器四类地址空间，包含产线启停控制。",
    tasks: [
      task("task_io", "线圈输出", "periodic", 500, 1, 0, 8, "high", true),
      task("task_discrete", "离散输入", "periodic", 500, 2, 0, 8, "high", true),
      task("task_holding_fast", "保持寄存器快采", "periodic", 500, 3, 0, 16, "high", true),
      task("task_input_slow", "模拟量输入", "periodic", 1000, 4, 100, 16, "normal", true),
    ],
    points: [
      p("pt_coil_start", "产线启动线圈", "task_io", 0, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_coil_stop", "产线停止线圈", "task_io", 1, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_coil_reset", "报警复位线圈", "task_io", 2, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_coil_lamp_red", "红色指示灯", "task_io", 3, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_coil_lamp_green", "绿色指示灯", "task_io", 4, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_coil_valve_open", "阀门开线圈", "task_io", 5, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_coil_valve_close", "阀门关线圈", "task_io", 6, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_coil_spare", "备用线圈", "task_io", 7, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("none"),
      }),
      p("pt_input_estop", "急停输入", "task_discrete", 0, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_input_door_closed", "安全门关闭", "task_discrete", 1, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_input_level_high", "高料位输入", "task_discrete", 2, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_input_level_low", "低料位输入", "task_discrete", 3, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_input_motor_ready", "电机就绪", "task_discrete", 4, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_input_air_ok", "气压正常", "task_discrete", 5, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_input_guard_closed", "防护罩关闭", "task_discrete", 6, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("on_change"),
      }),
      p("pt_input_spare", "备用输入", "task_discrete", 7, "bool", "ABCD", 1, "", {
        stale_after_ms: 3000,
        history: hist("none"),
      }),
      p("pt_production_count", "累计产量", "task_holding_fast", 0, "uint32", "CDAB", 1, "件", {
        min_valid: 0,
        stale_after_ms: 5000,
        history: hist("periodic", { interval_ms: 60000 }),
      }),
      p("pt_reject_count", "累计不良数", "task_holding_fast", 2, "uint32", "CDAB", 1, "件", {
        min_valid: 0,
        stale_after_ms: 5000,
        history: hist("on_change"),
      }),
      p("pt_speed_setpoint", "速度设定", "task_holding_fast", 4, "uint16", "ABCD", 0.1, "m/min", {
        min_valid: 0,
        max_valid: 60,
        stale_after_ms: 5000,
        history: hist("deadband", { deadband: 0.2, min_interval_ms: 5000 }),
      }),
      p("pt_line_speed", "产线实际速度", "task_holding_fast", 5, "uint16", "ABCD", 0.1, "m/min", {
        min_valid: 0,
        max_valid: 60,
        stale_after_ms: 5000,
        history: hist("deadband", { deadband: 0.2, min_interval_ms: 5000 }),
      }),
      p("pt_batch_size", "批次大小", "task_holding_fast", 6, "uint16", "ABCD", 1, "件", {
        min_valid: 1,
        max_valid: 2000,
        stale_after_ms: 30000,
        history: hist("on_change"),
      }),
      p("pt_motor_current", "主电机电流", "task_holding_fast", 7, "int32", "ABCD", 0.001, "A", {
        min_valid: 0,
        max_valid: 40,
        stale_after_ms: 5000,
        history: hist("deadband", { deadband: 0.05, min_interval_ms: 5000 }),
      }),
      p("pt_alarm_code", "产线告警码", "task_holding_fast", 9, "uint16", "ABCD", 1, "", {
        enum_map: alarmMap,
        stale_after_ms: 5000,
        history: hist("on_change"),
      }),
      p("pt_valve_position", "阀门开度", "task_holding_fast", 10, "uint16", "ABCD", 0.1, "%", {
        min_valid: 0,
        max_valid: 100,
        stale_after_ms: 5000,
        history: hist("deadband", { deadband: 0.5, min_interval_ms: 5000 }),
      }),
      p("pt_analog_level", "料斗料位", "task_input_slow", 100, "uint16", "ABCD", 0.1, "%", {
        min_valid: 0,
        max_valid: 100,
        stale_after_ms: 8000,
        history: hist("deadband", { deadband: 0.5, min_interval_ms: 5000 }),
      }),
      p("pt_flow_rate", "冷却液流量", "task_input_slow", 101, "uint32", "CDAB", 0.01, "L/min", {
        min_valid: 0,
        max_valid: 80,
        stale_after_ms: 8000,
        history: hist("deadband", { deadband: 0.1, min_interval_ms: 5000 }),
      }),
      p("pt_tank_level", "储罐液位", "task_input_slow", 103, "uint16", "ABCD", 0.1, "%", {
        min_valid: 0,
        max_valid: 100,
        stale_after_ms: 8000,
        history: hist("deadband", { deadband: 0.2, min_interval_ms: 5000 }),
      }),
      p("pt_motor_temp", "电机绕组温度", "task_input_slow", 104, "int16", "BADC", 0.1, "°C", {
        min_valid: -20,
        max_valid: 150,
        stale_after_ms: 8000,
        history: hist("deadband", { deadband: 0.2, min_interval_ms: 5000 }),
      }),
      p("pt_vibration", "泵体振动", "task_input_slow", 105, "int16", "BADC", 0.01, "mm/s", {
        min_valid: 0,
        max_valid: 20,
        stale_after_ms: 8000,
        history: hist("deadband", { deadband: 0.02, min_interval_ms: 5000 }),
      }),
      p("pt_energy_pulse", "电能脉冲累计", "task_input_slow", 106, "uint32", "ABCD", 0.01, "kWh", {
        min_valid: 0,
        stale_after_ms: 15000,
        history: hist("periodic", { interval_ms: 60000 }),
      }),
    ],
    virtual_points: [
      {
        id: "vpt_line_running",
        name: "产线运行中",
        data_type: "bool",
        source: "expression",
        expression: "pt_coil_start and pt_input_motor_ready",
        depends_on: ["pt_coil_start", "pt_input_motor_ready"],
        history: hist("on_change"),
      },
    ],
    control_templates: [
      {
        id: "ctrl_start_line",
        name: "启动包装线",
        description: "急停复位、安全门关闭与气压正常后启动产线，并读回电机就绪信号；失败清理时断开启动线圈。",
        params: [
          { name: "recipe_number", type: "uint16", required: true, min: 1, max: 99, default: 7 },
        ],
        preconditions: [
          pre("pt_input_estop", "eq", false),
          pre("pt_input_door_closed", "eq", true),
        ],
        steps: [
          stepCheck("step_precheck", "pt_input_air_ok", "eq", true),
          stepWrite("step_start", 5, 0, "true", 1000),
          stepDelay("step_wait", 200),
          stepReadBack("step_confirm", 1, 4, "bool", "true", { bit_offset: 0, quantity: 1 }),
        ],
        cleanup_steps: [stepWrite("step_cleanup_stop", 5, 0, "false", 1000)],
      },
    ],
    rules: [],
    scripts: [],
  };
}

/* -------------------------------------------------------------------------- */
/* 设备实例、全局规则、脚本、转发与从站                                        */
/* -------------------------------------------------------------------------- */

function buildChannels() {
  const timing = (patch) =>
    Object.assign(
      {
        inter_tx_gap_ms: 100,
        read_timeout_ms: 500,
        write_timeout_ms: 1000,
        read_retries: 1,
        offline_fail_threshold: 3,
        offline_probe_interval_ms: 5000,
        reconnect_backoff_min_ms: 1000,
        reconnect_backoff_max_ms: 30000,
      },
      patch,
    );
  return [
    {
      id: "ch_rs485_1",
      name: "1号 RS485 电表总线",
      enabled: true,
      mode: "rtu",
      serial: {
        device: "/dev/ttyS1",
        baud_rate: 9600,
        data_bits: 8,
        parity: "N",
        stop_bits: 1,
      },
      network: null,
      timing: timing({ inter_tx_gap_ms: 100 }),
    },
    {
      id: "ch_rs485_2",
      name: "2号 RS485 仪表总线",
      enabled: true,
      mode: "rtu",
      serial: {
        device: "/dev/ttyS2",
        baud_rate: 19200,
        data_bits: 8,
        parity: "E",
        stop_bits: 1,
      },
      network: null,
      timing: timing({ inter_tx_gap_ms: 80, read_timeout_ms: 500 }),
    },
    {
      id: "ch_tcp_plc1",
      name: "包装线 PLC 网关",
      enabled: true,
      mode: "tcp",
      serial: null,
      network: {
        host: "192.168.10.20",
        port: 502,
        connect_timeout_ms: 2000,
        idle_timeout_ms: 60000,
        strict_udp_source: true,
      },
      timing: timing({ inter_tx_gap_ms: 50, read_timeout_ms: 500, read_retries: 1 }),
    },
    {
      id: "ch_rtutcp_vfd",
      name: "变频器串口服务器",
      enabled: true,
      mode: "rtu_over_tcp",
      serial: null,
      network: {
        host: "192.168.10.31",
        port: 4001,
        connect_timeout_ms: 3000,
        idle_timeout_ms: 120000,
        strict_udp_source: false,
      },
      timing: timing({ inter_tx_gap_ms: 100, read_timeout_ms: 500 }),
    },
  ];
}

function buildDevices() {
  return [
    {
      id: "dev_meter_01",
      name: "1号配电柜电表",
      enabled: true,
      channel_id: "ch_rs485_1",
      slave_id: 1,
      template_id: "tpl_power_meter",
      template_version: "1.0.0",
      overrides: {
        task_intervals_ms: { task_vi: 500 },
        point_history: { pt_voltage_a: { policy: "periodic", interval_ms: 10000 } },
        params: { rated_current: 100, wiring: "3P4W" },
      },
    },
    {
      id: "dev_meter_02",
      name: "2号配电柜电表",
      enabled: true,
      channel_id: "ch_rs485_1",
      slave_id: 2,
      template_id: "tpl_power_meter",
      template_version: "1.0.0",
      overrides: {
        task_intervals_ms: { task_vi: 1000 },
        point_history: {},
        params: { rated_current: 250, wiring: "3P4W" },
      },
    },
    {
      id: "dev_meter_03",
      name: "3号动力柜电表",
      enabled: true,
      channel_id: "ch_rs485_2",
      slave_id: 1,
      template_id: "tpl_power_meter",
      template_version: "1.0.0",
      overrides: {
        task_intervals_ms: {},
        point_history: {},
        params: { rated_current: 400, wiring: "3P4W" },
      },
    },
    {
      id: "dev_temp_01",
      name: "冷库温湿度变送器",
      enabled: true,
      channel_id: "ch_rs485_2",
      slave_id: 3,
      template_id: "tpl_temp_humidity",
      template_version: "1.0.0",
      overrides: {
        task_intervals_ms: { task_th_periodic: 1000 },
        point_history: {},
        params: { install_height_m: 2.5 },
      },
    },
    {
      id: "dev_plc_01",
      name: "包装线 PLC",
      enabled: true,
      channel_id: "ch_tcp_plc1",
      slave_id: 1,
      template_id: "tpl_plc_io",
      template_version: "2.1.0",
      overrides: {
        task_intervals_ms: { task_io: 200, task_discrete: 200, task_holding_fast: 300 },
        point_history: {},
        params: { line_id: "PKG-03" },
      },
    },
    {
      id: "dev_vfd_01",
      name: "3号输送变频器",
      enabled: true,
      channel_id: "ch_rtutcp_vfd",
      slave_id: 5,
      template_id: "tpl_vfd",
      template_version: "1.2.0",
      overrides: {
        task_intervals_ms: { task_vfd_fast: 300 },
        point_history: {},
        params: { rated_power_kw: 7.5 },
      },
    },
  ];
}

function buildGlobalRules(now) {
  return [
    {
      id: "rule_plc_estop_vfd_stop",
      name: "急停时联动停止变频器",
      description: "包装线急停且变频器仍有输出电流时，跨设备触发变频器停止控制，冷却 5s 防震荡。",
      type: "trigger_control",
      enabled: true,
      when: {
        op: "and",
        children: [
          { op: "eq", point: "dev_plc_01.pt_input_estop", value: true },
          { op: "gte", point: "dev_vfd_01.pt_output_current", value: 5 },
        ],
      },
      target_device_id: "dev_vfd_01",
      control_template_id: "ctrl_stop",
      params: { decel_time_s: 2 },
      cooldown_ms: 5000,
      last_triggered_at: now - 37 * MS_MINUTE,
      trigger_count: 3,
    },
    {
      id: "rule_estop_overload_vpoint",
      name: "急停且变频器故障时置过载风险",
      description: "跨设备组合条件，写入 dev_vfd_01 的虚拟测点 vpt_overload。",
      type: "set_virtual_point",
      enabled: true,
      when: {
        op: "and",
        children: [
          { op: "eq", point: "dev_plc_01.pt_input_estop", value: true },
          { op: "ne", point: "dev_vfd_01.pt_fault_code", value: 0 },
        ],
      },
      target_device_id: "dev_vfd_01",
      target_point_id: "vpt_overload",
      value: true,
      last_triggered_at: now - 2 * MS_HOUR,
      trigger_count: 1,
    },
    {
      id: "rule_meter_fault_detail",
      name: "电表故障或同总线设备通信异常时启用详情采集",
      description: "嵌套 or 条件：1 号电表故障标志为真，或 2 号电表故障标志质量 bad_comm。",
      type: "conditional_task",
      enabled: true,
      when: {
        op: "or",
        children: [
          { op: "eq", point: "dev_meter_01.pt_fault_flag", value: true },
          { op: "quality_is", point: "dev_meter_02.pt_fault_flag", value: "bad_comm" },
        ],
      },
      target_device_id: "dev_meter_01",
      target_task_id: "task_fault_detail",
      last_triggered_at: now - 9 * MS_MINUTE,
      trigger_count: 12,
    },
    {
      id: "rule_line_speed_high_event",
      name: "产线速度偏高触发寄存器快照",
      description: "线速度达到 30 m/min 且产线告警码非 0 时触发一次保持寄存器快照采集。",
      type: "event_task",
      enabled: true,
      when: {
        op: "and",
        children: [
          { op: "gte", point: "dev_plc_01.pt_line_speed", value: 30 },
          { op: "ne", point: "dev_plc_01.pt_alarm_code", value: 0 },
        ],
      },
      target_device_id: "dev_plc_01",
      target_task_id: "task_holding_fast",
      last_triggered_at: now - 16 * MS_MINUTE,
      trigger_count: 4,
    },
    {
      id: "rule_temp_high_pause",
      name: "高温时暂停告警详情采集（演示）",
      description: "条件任务示例：温度持续高于 30°C 才启用告警详情采集；默认停用。",
      type: "conditional_task",
      enabled: false,
      when: {
        op: "and",
        children: [
          { op: "gt", point: "dev_temp_01.pt_temperature", value: 30 },
          { op: "eq", point: "dev_temp_01.pt_alarm_temp", value: true },
        ],
      },
      target_device_id: "dev_temp_01",
      target_task_id: "task_th_alarm",
      last_triggered_at: null,
      trigger_count: 0,
    },
    {
      id: "rule_vfd_fault_reset",
      name: "故障码下降沿清除过载风险",
      description: "故障码恢复正常时清空虚拟点，演示 falling_edge 与虚拟点写入。",
      type: "set_virtual_point",
      enabled: false,
      when: { op: "falling_edge", point: "dev_vfd_01.pt_fault_code" },
      target_device_id: "dev_vfd_01",
      target_point_id: "vpt_overload",
      value: false,
      last_triggered_at: null,
      trigger_count: 0,
    },
  ];
}

function buildGlobalScripts(now) {
  return [
    {
      id: "scr_overvoltage_trip",
      name: "过压联动分闸",
      description: "监听三台电表的过压虚拟点，确认后调用控制引擎分闸并记录审计。",
      enabled: true,
      trigger: {
        mode: "on_point_change",
        points: [
          "dev_meter_01.vpt_over_voltage",
          "dev_meter_02.vpt_over_voltage",
          "dev_meter_03.vpt_over_voltage",
        ],
      },
      code: [
        "-- 过压上升沿联动分闸（异步提交，不阻塞脚本）",
        "local flag = point.get('dev_meter_01.vpt_over_voltage')",
        "if flag == nil or flag.value ~= true then",
        "  return",
        "end",
        "local seq = (state.get('ov_seq') or 0) + 1",
        "state.set('ov_seq', seq)",
        "local exec_id, err = control.execute('ctrl_trip_relay', { target_state = 0 }, { idempotency_key = 'lua-ov-' .. tostring(seq) })",
        "if err ~= nil then",
        "  log.warn('过压分闸提交失败', { error = err })",
        "else",
        "  log.info('过压分闸已提交', { exec_id = exec_id })",
        "end",
      ].join("\n"),
      limits: scriptLimits(),
      counters: scriptCounters(37, 1, 0, now - 37 * MS_MINUTE),
    },
    {
      id: "scr_scheduled_report",
      name: "定时汇总上报",
      description: "每 5s 汇总产线产量与电表电能，写入转发转换缓存；受 10 次/秒限流保护。",
      enabled: true,
      trigger: { mode: "on_interval", interval_ms: 5000 },
      code: [
        "-- 周期汇总，仅读取并发安全快照",
        "local count = point.get('dev_plc_01.pt_production_count')",
        "local energy = point.get('dev_meter_01.pt_energy_total')",
        "if count ~= nil and energy ~= nil then",
        "  state.set('last_count', count.value)",
        "  state.set('last_energy_str', energy.last_good_value)",
        "  log.info('定时汇总完成', { count = count.value })",
        "end",
      ].join("\n"),
      limits: scriptLimits(),
      counters: scriptCounters(1482, 6, 2, now - 4 * MS_MINUTE),
    },
    {
      id: "scr_control_guard",
      name: "控制编排守卫",
      description: "作为 on_control 编排脚本，检查前置测点质量后提交启动控制，失败时告警。",
      enabled: true,
      trigger: { mode: "on_control", control_template_id: "ctrl_start_line" },
      code: [
        "-- 控制编排：检查安全条件后提交启动",
        "local estop = point.get('dev_plc_01.pt_input_estop')",
        "local door = point.get('dev_plc_01.pt_input_door_closed')",
        "if estop == nil or door == nil then",
        "  log.warn('控制前置测点缺失')",
        "  return",
        "end",
        "if estop.value == true or door.value ~= true then",
        "  log.warn('安全条件不满足，拒绝启动')",
        "  return",
        "end",
        "local exec_id, err = control.execute('ctrl_start_line', { recipe_number = 7 })",
        "if err ~= nil then",
        "  log.warn('启动控制提交失败', { error = err })",
        "end",
      ].join("\n"),
      limits: scriptLimits(),
      counters: scriptCounters(19, 0, 1, now - 52 * MS_MINUTE),
    },
  ];
}

function buildForwardTargets() {
  return [
    {
      id: "fwd_cloud_mqtt",
      name: "云端 MQTT 遥测",
      enabled: true,
      type: "mqtt",
      trigger: {
        mode: "periodic",
        interval_ms: 5000,
        on_change_points: ["dev_meter_01.pt_fault_flag", "dev_meter_01.pt_voltage_a"],
      },
      points: [
        "dev_meter_01.pt_voltage_a",
        "dev_meter_01.pt_current_a",
        "dev_meter_01.pt_power_total",
        "dev_meter_01.pt_energy_total",
        "dev_meter_01.pt_fault_flag",
      ],
      format: "json_default",
      transform_script_id: "",
      mqtt: {
        broker: SCHEME_TCP + "192.168.1.100:1883",
        client_id: "edgelink-gw-01",
        username: "edgelink",
        password: "Mqtt!2026#gw01",
        topic: "edgelink/gw-01/telemetry",
        qos: 1,
        control_sub_topic: "edgelink/gw-01/control/req",
        control_ack_topic: "edgelink/gw-01/control/ack",
      },
      queue: {
        max_items: 50000,
        max_bytes: 25165824,
        batch_size: 50,
        retry_min_ms: 1000,
        retry_max_ms: 60000,
        max_payload_bytes: 65536,
      },
    },
    {
      id: "fwd_cloud_http",
      name: "云端 HTTP 批量上报",
      enabled: true,
      type: "http",
      trigger: {
        mode: "periodic",
        interval_ms: 10000,
        on_change_points: [],
      },
      points: [
        "dev_meter_03.pt_energy_total",
        "dev_meter_03.pt_energy_today",
        "dev_meter_03.pt_status_word",
      ],
      format: "json_default",
      transform_script_id: "",
      http: {
        url: SCHEME_HTTP + "192.168.10.50:8080/api/telemetry",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer mock-token-7f3a9c2d4e",
        },
        timeout_ms: 5000,
        retry_max: 3,
        expect_status: "2xx",
      },
      queue: {
        max_items: 40000,
        max_bytes: 16777216,
        batch_size: 100,
        retry_min_ms: 2000,
        retry_max_ms: 120000,
        max_payload_bytes: 65536,
      },
    },
    {
      id: "fwd_mes_tcp",
      name: "MES TCP 实时推送",
      enabled: true,
      type: "tcp_custom",
      trigger: {
        mode: "on_change",
        interval_ms: 0,
        on_change_points: [
          "dev_plc_01.pt_production_count",
          "dev_plc_01.pt_line_speed",
          "dev_plc_01.pt_alarm_code",
          "dev_plc_01.pt_input_estop",
        ],
      },
      points: [
        "dev_plc_01.pt_production_count",
        "dev_plc_01.pt_line_speed",
        "dev_plc_01.pt_alarm_code",
        "dev_plc_01.pt_input_estop",
      ],
      format: "custom_line_v1",
      transform_script_id: "",
      tcp: {
        host: "192.168.10.60",
        port: 9000,
        connect_timeout_ms: 3000,
        ack_mode: "match",
        ack_expect_hex: "AA 55 06",
        ack_timeout_ms: 2000,
        auth_token: "mes-gw-token-9c1f2a",
        reconnect_min_ms: 1000,
        reconnect_max_ms: 30000,
      },
      queue: {
        max_items: 40000,
        max_bytes: 16777216,
        batch_size: 20,
        retry_min_ms: 1000,
        retry_max_ms: 30000,
        max_payload_bytes: 4096,
      },
    },
    {
      id: "fwd_udp_plc",
      name: "巡检仪 UDP 广播",
      enabled: true,
      type: "udp_custom",
      trigger: {
        mode: "periodic",
        interval_ms: 2000,
        on_change_points: [],
      },
      points: [
        "dev_vfd_01.pt_output_freq",
        "dev_vfd_01.pt_output_current",
        "dev_vfd_01.pt_fault_code",
      ],
      format: "json_default",
      transform_script_id: "",
      udp: {
        host: "192.168.10.70",
        port: 12000,
        ack_mode: "none",
        max_datagram_bytes: 1400,
        strict_source: false,
      },
      queue: {
        max_items: 10000,
        max_bytes: 4194304,
        batch_size: 10,
        retry_min_ms: 500,
        retry_max_ms: 10000,
        max_payload_bytes: 1400,
      },
    },
  ];
}

function buildSlaveConfig() {
  return {
    enabled: true,
    listen_addr: "0.0.0.0:5020",
    unit_id: 1,
    status_base_address: 9000,
    quality_base_address: 9100,
    mappings: [
      {
        id: "map_voltage_a",
        register_type: "holding",
        address: 0,
        reg_count: 1,
        data_type: "uint16",
        byte_order: "ABCD",
        access: "ro",
        source_point: "dev_meter_01.pt_voltage_a",
        scale: 10,
        offset: 0,
        quality_register: 9100,
      },
      {
        id: "map_voltage_b",
        register_type: "holding",
        address: 1,
        reg_count: 1,
        data_type: "uint16",
        byte_order: "ABCD",
        access: "ro",
        source_point: "dev_meter_01.pt_voltage_b",
        scale: 10,
        offset: 0,
        quality_register: 9101,
      },
      {
        id: "map_current_a",
        register_type: "holding",
        address: 2,
        reg_count: 1,
        data_type: "uint16",
        byte_order: "ABCD",
        access: "ro",
        source_point: "dev_meter_01.pt_current_a",
        scale: 100,
        offset: 0,
        quality_register: 9102,
      },
      {
        id: "map_power_total",
        register_type: "holding",
        address: 3,
        reg_count: 2,
        data_type: "int32",
        byte_order: "CDAB",
        access: "ro",
        source_point: "dev_meter_01.pt_power_total",
        scale: 1000,
        offset: 0,
        quality_register: 9103,
      },
      {
        id: "map_energy_total",
        register_type: "holding",
        address: 5,
        reg_count: 4,
        data_type: "uint64",
        byte_order: "DCBA",
        access: "ro",
        source_point: "dev_meter_01.pt_energy_total",
        scale: 1,
        offset: 0,
        quality_register: 9105,
      },
      {
        id: "map_temp",
        register_type: "input",
        address: 0,
        reg_count: 1,
        data_type: "int16",
        byte_order: "BADC",
        access: "ro",
        source_point: "dev_temp_01.pt_temperature",
        scale: 10,
        offset: 0,
        quality_register: 9106,
      },
      {
        id: "map_humidity",
        register_type: "input",
        address: 1,
        reg_count: 1,
        data_type: "uint16",
        byte_order: "ABCD",
        access: "ro",
        source_point: "dev_temp_01.pt_humidity",
        scale: 10,
        offset: 0,
        quality_register: 9107,
      },
      {
        id: "map_plc_run",
        register_type: "coil",
        address: 0,
        reg_count: 1,
        data_type: "bool",
        byte_order: "ABCD",
        access: "ro",
        source_point: "dev_plc_01.pt_coil_start",
        scale: 1,
        offset: 0,
        quality_register: 9108,
      },
      {
        id: "map_plc_estop",
        register_type: "discrete",
        address: 0,
        reg_count: 1,
        data_type: "bool",
        byte_order: "ABCD",
        access: "ro",
        source_point: "dev_plc_01.pt_input_estop",
        scale: 1,
        offset: 0,
        quality_register: 9109,
      },
      {
        id: "map_trip_cmd",
        register_type: "holding",
        address: 100,
        reg_count: 1,
        data_type: "uint16",
        byte_order: "ABCD",
        access: "wo",
        control_binding: {
          device_id: "dev_meter_01",
          control_template_id: "ctrl_trip_relay",
          param_name: "target_state",
          status_register: 9000,
        },
      },
    ],
  };
}

/* -------------------------------------------------------------------------- */
/* 配置包与发布历史                                                            */
/* -------------------------------------------------------------------------- */

function buildSystemConfig() {
  return {
    node_id: "gw-edge-01",
    history_retention_days: 7,
    history_max_mb: 256,
    forward_queue_max_mb: 64,
    diag_ring_capacity: 2000,
  };
}

function buildConfigBundle(revision, now) {
  return {
    schema_version: 1,
    revision,
    exported_at: isoAt(now - 10 * MS_MINUTE),
    system: buildSystemConfig(),
    channels: buildChannels(),
    templates: [powerMeterTemplate(), vfdTemplate(), tempHumidityTemplate(), plcIoTemplate()],
    devices: buildDevices(),
    rules: buildGlobalRules(now),
    scripts: buildGlobalScripts(now),
    forward_targets: buildForwardTargets(),
    modbus_slave: buildSlaveConfig(),
  };
}

function buildEmptyBundle(revision, now) {
  return {
    schema_version: 1,
    revision,
    exported_at: isoAt(now - MS_HOUR),
    system: buildSystemConfig(),
    channels: [],
    templates: [],
    devices: [],
    rules: [],
    scripts: [],
    forward_targets: [],
    modbus_slave: {
      enabled: false,
      listen_addr: "0.0.0.0:5020",
      unit_id: 1,
      status_base_address: 9000,
      quality_base_address: 9100,
      mappings: [],
    },
  };
}

function findChannel(bundle, channelId) {
  return bundle.channels.find((item) => item.id === channelId) || null;
}

function findDevice(bundle, deviceId) {
  return bundle.devices.find((item) => item.id === deviceId) || null;
}

function applyChannelTiming(bundle, channelId, patch) {
  const channel = findChannel(bundle, channelId);
  if (channel) Object.assign(channel.timing, patch);
}

function applyTaskInterval(bundle, deviceId, taskId, intervalMs) {
  const device = findDevice(bundle, deviceId);
  if (!device) return;
  device.overrides = device.overrides || {};
  device.overrides.task_intervals_ms = device.overrides.task_intervals_ms || {};
  device.overrides.task_intervals_ms[taskId] = intervalMs;
}

function buildRevisionHistory(active, now) {
  const rev12 = clone(active);
  rev12.revision = 12;
  rev12.exported_at = active.exported_at;
  const rev12At = now - 2 * MS_HOUR;

  const rev11 = clone(active);
  rev11.revision = 11;
  rev11.exported_at = isoAt(now - 26 * MS_HOUR);
  applyChannelTiming(rev11, "ch_rs485_1", { read_timeout_ms: 800 });
  applyTaskInterval(rev11, "dev_meter_01", "task_vi", 1000);
  const rev11At = now - 26 * MS_HOUR;

  const rev10 = clone(active);
  rev10.revision = 10;
  rev10.exported_at = isoAt(now - 50 * MS_HOUR);
  const plcNet = rev10.channels.find((item) => item.id === "ch_tcp_plc1");
  if (plcNet && plcNet.network) plcNet.network.port = 5020;
  applyChannelTiming(rev10, "ch_tcp_plc1", { read_timeout_ms: 750 });
  const rev10At = now - 50 * MS_HOUR;

  const rev9 = clone(active);
  rev9.revision = 9;
  rev9.exported_at = isoAt(now - 96 * MS_HOUR);
  rev9.system.history_max_mb = 128;
  applyChannelTiming(rev9, "ch_rs485_1", { read_timeout_ms: 1000 });
  applyTaskInterval(rev9, "dev_meter_01", "task_vi", 1000);
  const rev9At = now - 96 * MS_HOUR;

  return [
    {
      revision: 12,
      schema_version: 1,
      status: "active",
      comment: "启用 3 号动力柜电表；1 号总线读超时收敛为 500ms，1 号电表快采周期 500ms。",
      created_at: rev12At,
      payload: rev12,
    },
    {
      revision: 11,
      schema_version: 1,
      status: "superseded",
      comment: "新增 PLC IO 模板 2.1.0 与包装线联动规则；MES 转发队列拆分独立重试。",
      created_at: rev11At,
      payload: rev11,
    },
    {
      revision: 10,
      schema_version: 1,
      status: "failed",
      comment: "发布失败：ch_tcp_plc1 初始化连接被拒绝（192.168.10.20:5020），运行配置已回退。",
      created_at: rev10At,
      payload: rev10,
    },
    {
      revision: 9,
      schema_version: 1,
      status: "superseded",
      comment: "首次导入现场配置包（4 通道 / 6 设备 / 4 转发目标），历史配额设为 128MB。",
      created_at: rev9At,
      payload: rev9,
    },
  ];
}

function buildEmptyRevision(active, now) {
  const payload = clone(active);
  payload.revision = 1;
  return [
    {
      revision: 1,
      schema_version: 1,
      status: "active",
      comment: "全新部署：默认空配置，等待新建通道或导入配置包。",
      created_at: now - MS_HOUR,
      payload,
    },
  ];
}

function buildConfigState(scenario, now) {
  const isEmpty = scenario === "empty";
  const revision = isEmpty ? 1 : 12;
  const active = isEmpty ? buildEmptyBundle(revision, now) : buildConfigBundle(revision, now);
  const draft = clone(active);
  draft.base_revision = revision;
  draft.revision = revision;
  const updatedAt = now - 12 * MS_MINUTE;
  return {
    active,
    draft,
    status: {
      dirty: false,
      changed_count: 0,
      changed_paths: [],
      base_revision: revision,
      active_revision: revision,
      conflict: false,
      updated_at: updatedAt,
      last_validated_at: updatedAt,
    },
    active_revision: revision,
    revisions: isEmpty ? buildEmptyRevision(active, now) : buildRevisionHistory(active, now),
  };
}

/* -------------------------------------------------------------------------- */
/* 服务与运行态                                                                */
/* -------------------------------------------------------------------------- */

function buildService(scenario, now) {
  const settings = {
    node_id: "gw-edge-01",
    history_retention_days: 7,
    history_max_mb: 256,
    forward_queue_max_mb: 64,
    diag_ring_capacity: 2000,
    api_bind: "127.0.0.1:8080",
    log_level: "info",
  };
  const base = {
    status: "running",
    core_reachable: true,
    version: "0.1.0-mock",
    node_id: "gw-edge-01",
    api_addr: "127.0.0.1:8080",
    started_at: now - 357120 * 1000,
    uptime_sec: 357120,
    rss_mb: 38.6,
    settings,
  };
  if (scenario === "comm_faults") {
    base.rss_mb = 41.2;
    base.started_at = now - 189600 * 1000;
    base.uptime_sec = 189600;
    return base;
  }
  if (scenario === "core_offline") {
    base.status = "offline";
    base.core_reachable = false;
    base.rss_mb = 44.5;
    base.started_at = now - 15620 * 1000;
    base.uptime_sec = 15620;
    return base;
  }
  if (scenario === "storage_degraded") {
    base.rss_mb = 47.8;
    base.started_at = now - 268200 * 1000;
    base.uptime_sec = 268200;
    return base;
  }
  if (scenario === "empty") {
    base.rss_mb = 12.4;
    base.started_at = now - 420 * 1000;
    base.uptime_sec = 420;
    base.settings = Object.assign({}, settings, { log_level: "info" });
    return base;
  }
  return base;
}

/**
 * 工程值基准画像。键为 `<template_id>.<point_id>`，避免不同模板中同 ID 测点（如 pt_run_hours）互相污染。
 * base 为工程值基准；jitter 为确定性抖动幅度；digits 为展示小数位；bool/string/big 走特殊分支。
 */
const POINT_PROFILES = {
  "tpl_power_meter.pt_voltage_a": { base: 220.4, jitter: 0.25, digits: 1 },
  "tpl_power_meter.pt_voltage_b": { base: 220.1, jitter: 0.25, digits: 1 },
  "tpl_power_meter.pt_voltage_c": { base: 219.8, jitter: 0.25, digits: 1 },
  "tpl_power_meter.pt_current_a": { base: 42.6, jitter: 0.25, digits: 2 },
  "tpl_power_meter.pt_current_b": { base: 41.9, jitter: 0.25, digits: 2 },
  "tpl_power_meter.pt_current_c": { base: 43.2, jitter: 0.25, digits: 2 },
  "tpl_power_meter.pt_power_a": { base: 9.36, jitter: 0.06, digits: 3 },
  "tpl_power_meter.pt_power_b": { base: 9.21, jitter: 0.06, digits: 3 },
  "tpl_power_meter.pt_power_c": { base: 9.48, jitter: 0.06, digits: 3 },
  "tpl_power_meter.pt_power_total": { base: 28.05, jitter: 0.12, digits: 3 },
  "tpl_power_meter.pt_pf": { base: 0.962, jitter: 0.003, digits: 3 },
  "tpl_power_meter.pt_freq": { base: 50.01, jitter: 0.015, digits: 2 },
  "tpl_power_meter.pt_voltage_ab": { base: 381.5, jitter: 0.3, digits: 1 },
  "tpl_power_meter.pt_voltage_bc": { base: 380.9, jitter: 0.3, digits: 1 },
  "tpl_power_meter.pt_voltage_ca": { base: 381.2, jitter: 0.3, digits: 1 },
  "tpl_power_meter.pt_thd_voltage_a": { base: 2.35, jitter: 0.06, digits: 2 },
  "tpl_power_meter.pt_thd_current_a": { base: 4.12, jitter: 0.08, digits: 2 },
  "tpl_power_meter.pt_voltage_phase_angle_a": { base: 5.2, jitter: 0.1, digits: 1 },
  "tpl_power_meter.pt_energy_total": {
    big: true,
    digits: 0,
    byDevice: {
      dev_meter_01: "12345678901234567890",
      dev_meter_02: "9876543210987654321",
      dev_meter_03: "9007199254740993",
    },
  },
  "tpl_power_meter.pt_energy_reactive": { base: 384210.5, jitter: 12, digits: 1 },
  "tpl_power_meter.pt_energy_today": { base: 126.8, jitter: 0.15, digits: 1 },
  "tpl_power_meter.pt_energy_export": { base: 42.3, jitter: 0.1, digits: 1 },
  "tpl_power_meter.pt_status_word": { base: 0, jitter: 0, digits: 0 },
  "tpl_power_meter.pt_relay_state": { bool: true, base: true },
  "tpl_power_meter.pt_fault_flag": { bool: true, base: false },
  "tpl_power_meter.pt_meter_serial": {
    string: true,
    byDevice: {
      dev_meter_01: "PM2304A1",
      dev_meter_02: "PM2304A2",
      dev_meter_03: "PM2304A3",
    },
  },
  "tpl_power_meter.pt_run_hours": { base: 18724, jitter: 2, digits: 0 },
  "tpl_power_meter.pt_fault_code": { base: 0, jitter: 0, digits: 0 },
  "tpl_power_meter.pt_fault_count": { base: 1, jitter: 0, digits: 0 },
  "tpl_power_meter.pt_last_trip_reason": { base: 0, jitter: 0, digits: 0 },

  "tpl_vfd.pt_output_freq": { base: 32.5, jitter: 0.2, digits: 2 },
  "tpl_vfd.pt_output_voltage": { base: 380.2, jitter: 0.4, digits: 1 },
  "tpl_vfd.pt_output_current": { base: 36.8, jitter: 0.3, digits: 2 },
  "tpl_vfd.pt_dc_bus_voltage": { base: 537.4, jitter: 1.2, digits: 1 },
  "tpl_vfd.pt_motor_speed": { base: 975, jitter: 3, digits: 0 },
  "tpl_vfd.pt_output_power": { base: 18.6, jitter: 0.2, digits: 2 },
  "tpl_vfd.pt_torque": { base: 86.4, jitter: 0.8, digits: 2 },
  "tpl_vfd.pt_igbt_temp": { base: 46.2, jitter: 0.4, digits: 1 },
  "tpl_vfd.pt_fault_code": { base: 0, jitter: 0, digits: 0 },
  "tpl_vfd.pt_warning_code": { base: 0, jitter: 0, digits: 0 },
  "tpl_vfd.pt_run_hours": { base: 12640, jitter: 1, digits: 0 },
  "tpl_vfd.pt_energy_kwh": { base: 98234.62, jitter: 0.2, digits: 2 },
  "tpl_vfd.pt_lifetime_runtime": { base: 48210, jitter: 2, digits: 0 },
  "tpl_vfd.pt_bus_capacitor_temp": { base: 41.5, jitter: 0.3, digits: 1 },
  "tpl_vfd.pt_fan_1_hours": { base: 820, jitter: 1, digits: 0 },
  "tpl_vfd.pt_motor_poles": { base: 4, jitter: 0, digits: 0 },
  "tpl_vfd.pt_rated_voltage": { base: 380, jitter: 0, digits: 0 },
  "tpl_vfd.pt_rated_current": { base: 38.5, jitter: 0, digits: 1 },
  "tpl_vfd.pt_serial_number": { string: true, value: "VFD7K50A" },
  "tpl_vfd.pt_running": { bool: true, base: true },
  "tpl_vfd.pt_bus_voltage_ripple": { base: 2.8, jitter: 0.1, digits: 2 },

  "tpl_temp_humidity.pt_temperature": { base: 23.6, jitter: 0.15, digits: 1 },
  "tpl_temp_humidity.pt_humidity": { base: 52.4, jitter: 0.4, digits: 1 },
  "tpl_temp_humidity.pt_dew_point": { base: 12.8, jitter: 0.1, digits: 1 },
  "tpl_temp_humidity.pt_battery": { base: 3.62, jitter: 0.005, digits: 3 },
  "tpl_temp_humidity.pt_signal_rssi": { base: -67, jitter: 1, digits: 0 },
  "tpl_temp_humidity.pt_alarm_temp": { bool: true, base: false },
  "tpl_temp_humidity.pt_alarm_humidity": { bool: true, base: false },
  "tpl_temp_humidity.pt_device_uptime": { base: 864000, jitter: 60, digits: 0 },
  "tpl_temp_humidity.pt_alarm_count": { base: 2, jitter: 0, digits: 0 },
  "tpl_temp_humidity.pt_last_alarm_code": { base: 1, jitter: 0, digits: 0 },

  "tpl_plc_io.pt_coil_start": { bool: true, base: true },
  "tpl_plc_io.pt_coil_stop": { bool: true, base: false },
  "tpl_plc_io.pt_coil_reset": { bool: true, base: false },
  "tpl_plc_io.pt_coil_lamp_red": { bool: true, base: false },
  "tpl_plc_io.pt_coil_lamp_green": { bool: true, base: true },
  "tpl_plc_io.pt_coil_valve_open": { bool: true, base: true },
  "tpl_plc_io.pt_coil_valve_close": { bool: true, base: false },
  "tpl_plc_io.pt_coil_spare": { bool: true, base: false },
  "tpl_plc_io.pt_input_estop": { bool: true, base: false },
  "tpl_plc_io.pt_input_door_closed": { bool: true, base: true },
  "tpl_plc_io.pt_input_level_high": { bool: true, base: true },
  "tpl_plc_io.pt_input_level_low": { bool: true, base: false },
  "tpl_plc_io.pt_input_motor_ready": { bool: true, base: true },
  "tpl_plc_io.pt_input_air_ok": { bool: true, base: true },
  "tpl_plc_io.pt_input_guard_closed": { bool: true, base: true },
  "tpl_plc_io.pt_input_spare": { bool: true, base: false },
  "tpl_plc_io.pt_production_count": { base: 125430, jitter: 5, digits: 0 },
  "tpl_plc_io.pt_reject_count": { base: 37, jitter: 1, digits: 0 },
  "tpl_plc_io.pt_speed_setpoint": { base: 24.5, jitter: 0.1, digits: 1 },
  "tpl_plc_io.pt_line_speed": { base: 24.2, jitter: 0.1, digits: 1 },
  "tpl_plc_io.pt_batch_size": { base: 500, jitter: 0, digits: 0 },
  "tpl_plc_io.pt_motor_current": { base: 12.4, jitter: 0.1, digits: 3 },
  "tpl_plc_io.pt_alarm_code": { base: 0, jitter: 0, digits: 0 },
  "tpl_plc_io.pt_valve_position": { base: 72.5, jitter: 0.5, digits: 1 },
  "tpl_plc_io.pt_analog_level": { base: 63.2, jitter: 0.4, digits: 1 },
  "tpl_plc_io.pt_flow_rate": { base: 18.45, jitter: 0.1, digits: 2 },
  "tpl_plc_io.pt_tank_level": { base: 54.8, jitter: 0.3, digits: 1 },
  "tpl_plc_io.pt_motor_temp": { base: 58.6, jitter: 0.3, digits: 1 },
  "tpl_plc_io.pt_vibration": { base: 1.24, jitter: 0.05, digits: 2 },
  "tpl_plc_io.pt_energy_pulse": { base: 1523.45, jitter: 0.5, digits: 2 },
};

const DEVICE_VALUE_FACTOR = {
  dev_meter_01: 1,
  dev_meter_02: 1.028,
  dev_meter_03: 0.972,
};

const QUALITY_RANK = { good: 0, init: 1, paused: 2, stale: 3, invalid: 4, bad_comm: 5 };

function taskById(template, taskId) {
  return template.tasks.find((item) => item.id === taskId) || null;
}

function pointProfile(template, point) {
  return (
    POINT_PROFILES[template.id + "." + point.id] || {
      base: 0,
      jitter: 0,
      digits: decimalsFromScale(point.scale),
    }
  );
}

function computePhysicalSnapshot(template, device, point, rng) {
  const profile = pointProfile(template, point);
  if (profile.bool) {
    const flag = !!profile.base;
    return { value: flag, valueStr: flag ? "true" : "false", raw: flag ? 1 : 0, rawStr: flag ? "1" : "0" };
  }
  if (profile.string) {
    const text =
      (profile.byDevice && profile.byDevice[device.id]) || profile.value || point.id;
    return { value: text, valueStr: text, raw: text, rawStr: text };
  }
  const digits = profile.digits === undefined ? decimalsFromScale(point.scale) : profile.digits;
  if (profile.big) {
    const text = (profile.byDevice && profile.byDevice[device.id]) || "9007199254740993";
    return { value: Number(text), valueStr: text, raw: Number(text), rawStr: text };
  }
  const factor = template.id === "tpl_power_meter" ? DEVICE_VALUE_FACTOR[device.id] || 1 : 1;
  const target = profile.base * factor + jitterOf(rng, profile.jitter || 0);
  if (point.data_type === "float32" || point.data_type === "float64") {
    const engineering = point.data_type === "float32" ? Math.fround(target) : target;
    return {
      value: engineering,
      valueStr: trimFixed(engineering, digits),
      raw: engineering,
      rawStr: trimFixed(engineering, digits),
    };
  }
  const scale = point.scale || 1;
  const offset = point.offset || 0;
  const rawNumber = Math.round((target - offset) / scale);
  const engineering = roundTo(rawNumber * scale + offset, digits);
  return {
    value: engineering,
    valueStr: trimFixed(engineering, digits),
    raw: rawNumber,
    rawStr: String(rawNumber),
  };
}

function goodEntry(snapshot, sampledAt) {
  return {
    value: snapshot.value,
    value_str: snapshot.valueStr,
    raw: snapshot.raw,
    raw_str: snapshot.rawStr,
    quality: "good",
    sampled_at: sampledAt,
    last_good_value: snapshot.value,
    last_good_str: snapshot.valueStr,
    last_good_at: sampledAt,
  };
}

function degradedEntry(snapshot, quality, sampledAt) {
  return {
    value: snapshot.value,
    value_str: snapshot.valueStr,
    raw: snapshot.raw,
    raw_str: snapshot.rawStr,
    quality,
    sampled_at: sampledAt,
    last_good_value: snapshot.value,
    last_good_str: snapshot.valueStr,
    last_good_at: sampledAt,
  };
}

function initEntry() {
  return {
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
}

function buildPointRuntime(config, scenario, now) {
  const out = {};
  const rng = createRng(LCG_SEED_VALUES);
  const templateMap = new Map(config.templates.map((item) => [item.id, item]));
  let clockIndex = 0;

  for (const device of config.devices) {
    const template = templateMap.get(device.template_id);
    if (!template) continue;
    for (const point of template.points) {
      const key = device.id + "." + point.id;
      const snapshot = computePhysicalSnapshot(template, device, point, rng);
      const ownerTask = taskById(template, point.task_id);
      const sampledAt = now - (120 + (clockIndex * 37) % 1100);
      clockIndex += 1;

      let entry;
      if (ownerTask && ownerTask.mode === "event") {
        entry = initEntry();
      } else if (ownerTask && ownerTask.mode === "conditional" && ownerTask.id === "task_fault_detail") {
        entry =
          scenario === "comm_faults" && device.id === "dev_meter_01"
            ? goodEntry(snapshot, sampledAt)
            : degradedEntry(snapshot, "paused", now - 240000 - (clockIndex % 5) * 1000);
      } else if (
        ownerTask &&
        ownerTask.mode === "conditional" &&
        ownerTask.id === "task_th_alarm" &&
        scenario === "comm_faults"
      ) {
        entry = degradedEntry(snapshot, "paused", now - 95000);
      } else {
        entry = goodEntry(snapshot, sampledAt);
      }

      if (device.id === "dev_temp_01" && point.id === "pt_alarm_temp") {
        const alarm = scenario !== "comm_faults";
        entry = {
          value: alarm,
          value_str: alarm ? "true" : "false",
          raw: alarm ? 1 : 0,
          raw_str: alarm ? "1" : "0",
          quality: "good",
          sampled_at: now - 1500,
          last_good_value: alarm,
          last_good_str: alarm ? "true" : "false",
          last_good_at: now - 1500,
        };
      }

      if (scenario === "comm_faults") {
        if (device.id === "dev_meter_02") {
          entry = degradedEntry(snapshot, "bad_comm", now - 125000);
        } else if (device.id === "dev_meter_01" && point.id === "pt_voltage_b") {
          entry = {
            value: 268.5,
            value_str: "268.5",
            raw: 2685,
            raw_str: "2685",
            quality: "invalid",
            sampled_at: now - 400,
            last_good_value: 220.4,
            last_good_str: "220.4",
            last_good_at: now - 180000,
          };
        } else if (device.id === "dev_meter_01" && point.id === "pt_fault_flag") {
          entry = {
            value: true,
            value_str: "true",
            raw: 1,
            raw_str: "1",
            quality: "good",
            sampled_at: now - 600,
            last_good_value: true,
            last_good_str: "true",
            last_good_at: now - 600,
          };
        } else if (device.id === "dev_meter_01" && point.id === "pt_status_word") {
          entry = {
            value: 2,
            value_str: "2",
            raw: 2,
            raw_str: "2",
            quality: "good",
            sampled_at: now - 600,
            last_good_value: 2,
            last_good_str: "2",
            last_good_at: now - 600,
          };
        } else if (device.id === "dev_meter_01" && point.id === "pt_fault_code") {
          entry = {
            value: 1,
            value_str: "1",
            raw: 1,
            raw_str: "1",
            quality: "good",
            sampled_at: now - 700,
            last_good_value: 1,
            last_good_str: "1",
            last_good_at: now - 700,
          };
        }
      }

      if (scenario === "core_offline" && entry.quality === "good" && entry.sampled_at !== null) {
        const frozenAt = now - 92000 - (clockIndex % 7) * 1000;
        entry.sampled_at = frozenAt;
        entry.last_good_at = frozenAt;
      }

      out[key] = entry;
    }
  }

  for (const device of config.devices) {
    const template = templateMap.get(device.template_id);
    if (!template) continue;
    for (const virtualPoint of template.virtual_points || []) {
      const key = device.id + "." + virtualPoint.id;
      const deps = (virtualPoint.depends_on || [])
        .map((pointId) => out[device.id + "." + pointId])
        .filter(Boolean);
      out[key] = buildVirtualEntry(device, virtualPoint, deps, now);
    }
  }

  return out;
}

function worstQuality(entries) {
  let worst = "good";
  for (const entry of entries) {
    if ((QUALITY_RANK[entry.quality] || 0) > (QUALITY_RANK[worst] || 0)) worst = entry.quality;
  }
  return worst;
}

function computeVirtualValue(virtualPointId, values) {
  switch (virtualPointId) {
    case "vpt_over_voltage":
      return values.some((value) => typeof value === "number" && value > 250);
    case "vpt_phase_imbalance": {
      const [a, b] = values;
      return (
        typeof a === "number" && typeof b === "number" && Math.abs(a - b) > 15
      );
    }
    case "vpt_power_factor_low":
      return typeof values[0] === "number" && values[0] < 0.85;
    case "vpt_fault_active":
      return (
        values[0] === true ||
        (typeof values[1] === "number" && values[1] >= 3)
      );
    case "vpt_overload":
      return (
        (typeof values[0] === "number" && values[0] > 38) ||
        (typeof values[1] === "number" && values[1] > 0)
      );
    case "vpt_heat_index":
      if (typeof values[0] === "number" && typeof values[1] === "number") {
        return roundTo(values[0] + values[1] * 0.05, 2);
      }
      return null;
    case "vpt_line_running":
      return values[0] === true && values[1] === true;
    default:
      return null;
  }
}

function buildVirtualEntry(device, virtualPoint, deps, now) {
  const isBool = virtualPoint.data_type === "bool";
  const quality = deps.length === 0 ? "init" : worstQuality(deps);
  const currentValues = deps.map((entry) => entry.value);
  const lastGoodValues = deps.map((entry) => entry.last_good_value);
  const current = computeVirtualValue(virtualPoint.id, currentValues);
  const lastGood = computeVirtualValue(virtualPoint.id, lastGoodValues);
  const sampledTimes = deps
    .map((entry) => entry.sampled_at)
    .filter((value) => typeof value === "number");
  const lastGoodTimes = deps
    .map((entry) => entry.last_good_at)
    .filter((value) => typeof value === "number");
  const sampledAt = sampledTimes.length ? Math.max.apply(null, sampledTimes) : null;
  const lastGoodAt = lastGoodTimes.length ? Math.max.apply(null, lastGoodTimes) : null;
  const resolvedQuality = quality === "init" && current === null ? "init" : quality;
  const valueText = isBool
    ? current === true
      ? "true"
      : current === false
        ? "false"
        : ""
    : current === null
      ? ""
      : trimFixed(current, 2);
  const lastGoodText = isBool
    ? lastGood === true
      ? "true"
      : lastGood === false
        ? "false"
        : ""
    : lastGood === null
      ? ""
      : trimFixed(lastGood, 2);
  return {
    value: current,
    value_str: valueText,
    raw: null,
    raw_str: "",
    quality: resolvedQuality,
    sampled_at: sampledAt,
    last_good_value: lastGood,
    last_good_str: lastGoodText,
    last_good_at: lastGoodAt,
  };
}

function buildDeviceStatus(config, scenario, now) {
  const out = {};
  config.devices.forEach((device, index) => {
    let status = {
      health: "online",
      fail_count: 0,
      success_rate: roundTo(99.8 - index * 0.08, 1),
      last_success_at: now - (700 + index * 137),
      last_error: "",
    };
    if (device.id === "dev_plc_01") {
      status = {
        health: "degraded",
        fail_count: 1,
        success_rate: 96.2,
        last_success_at: now - 2200,
        last_error: "Modbus TCP 读超时 1 次（重试后恢复）",
      };
    }
    if (device.id === "dev_meter_01") {
      status.success_rate = 99.4;
      status.last_success_at = now - 520;
    }
    if (device.id === "dev_meter_02") {
      status.success_rate = 99.1;
      status.last_success_at = now - 760;
    }
    if (device.id === "dev_temp_01") {
      status.success_rate = 99.6;
    }
    if (device.id === "dev_vfd_01") {
      status.success_rate = 99.5;
    }
    if (scenario === "comm_faults") {
      if (device.id === "dev_meter_02") {
        status = {
          health: "offline",
          fail_count: 4,
          success_rate: 0,
          last_success_at: now - 125000,
          last_error: "连续 4 次响应超时，进入离线降频探测（每 5s）",
        };
      } else if (device.id === "dev_meter_01") {
        status.success_rate = 97.9;
        status.last_error = "测点 pt_voltage_b 越界（invalid，268.5V > 260V）";
      } else if (device.id === "dev_temp_01") {
        status.success_rate = 99.1;
        status.last_error = "";
      }
    }
    if (scenario === "storage_degraded") {
      status.success_rate = roundTo(status.success_rate - 0.3, 1);
    }
    if (scenario === "core_offline") {
      status.last_success_at = now - 95000 - index * 1300;
    }
    out[device.id] = status;
  });
  return out;
}

const CHANNEL_STATS_NORMAL = {
  ch_rs485_1: {
    total: 86420,
    ok: 85830,
    timeout: 420,
    crc_err: 41,
    exception: 129,
    io_err: 0,
    min_ms: 8,
    avg_ms: 23.4,
    p95_ms: 46,
  },
  ch_rs485_2: {
    total: 44210,
    ok: 44080,
    timeout: 92,
    crc_err: 12,
    exception: 26,
    io_err: 0,
    min_ms: 6,
    avg_ms: 19.8,
    p95_ms: 38,
  },
  ch_tcp_plc1: {
    total: 51230,
    ok: 50600,
    timeout: 430,
    crc_err: 0,
    exception: 200,
    io_err: 0,
    min_ms: 2,
    avg_ms: 9.7,
    p95_ms: 24,
  },
  ch_rtutcp_vfd: {
    total: 38210,
    ok: 37990,
    timeout: 160,
    crc_err: 18,
    exception: 42,
    io_err: 0,
    min_ms: 7,
    avg_ms: 18.3,
    p95_ms: 35,
  },
};

const CHANNEL_STATS_COMM_FAULTS = {
  ch_rs485_1: {
    total: 91230,
    ok: 86100,
    timeout: 4380,
    crc_err: 190,
    exception: 560,
    io_err: 0,
    min_ms: 8,
    avg_ms: 38.2,
    p95_ms: 78,
  },
  ch_rs485_2: {
    total: 45120,
    ok: 44410,
    timeout: 410,
    crc_err: 97,
    exception: 203,
    io_err: 0,
    min_ms: 6,
    avg_ms: 26.5,
    p95_ms: 72,
  },
};

const CHANNEL_STATS_STORAGE = {
  ch_rs485_1: {
    total: 87010,
    ok: 86220,
    timeout: 510,
    crc_err: 55,
    exception: 225,
    io_err: 0,
    min_ms: 8,
    avg_ms: 26.1,
    p95_ms: 52,
  },
};

function channelStatsFor(channelId, scenario) {
  if (scenario === "comm_faults" && CHANNEL_STATS_COMM_FAULTS[channelId]) {
    return clone(CHANNEL_STATS_COMM_FAULTS[channelId]);
  }
  if (scenario === "storage_degraded" && CHANNEL_STATS_STORAGE[channelId]) {
    return clone(CHANNEL_STATS_STORAGE[channelId]);
  }
  return clone(CHANNEL_STATS_NORMAL[channelId]);
}

function buildChannelStatus(config, scenario, deviceStatus, now) {
  const out = {};
  const lastErrorByChannel = {
    ch_rs485_1: "",
    ch_rs485_2: "",
    ch_tcp_plc1: "最近一次读超时（重试后恢复），设备 degraded",
    ch_rtutcp_vfd: "",
  };
  if (scenario === "comm_faults") {
    lastErrorByChannel.ch_rs485_1 = "dev_meter_02 连续超时，离线探测中";
    lastErrorByChannel.ch_rs485_2 = "CRC 校验错误升高（97 次）";
  }
  if (scenario === "storage_degraded") {
    lastErrorByChannel.ch_rs485_1 = "少量重试（历史写入暂停，不影响采集）";
  }
  config.channels.forEach((channel, index) => {
    const stats = channelStatsFor(channel.id, scenario);
    const devices = config.devices.filter((device) => device.channel_id === channel.id);
    const online = devices.filter((device) => {
      const status = deviceStatus[device.id];
      return status && status.health !== "offline" && status.health !== "disabled";
    });
    let statusDetail = "轮询中 · " + online.length + " 台设备在线";
    if (scenario === "comm_faults" && channel.id === "ch_rs485_1") {
      statusDetail = "轮询中 · 1 台在线 / 1 台离线（5s 降频探测）";
    }
    if (scenario === "core_offline") {
      statusDetail = "最后已知状态 · 核心服务离线，实时刷新暂停";
    }
    out[channel.id] = {
      status: "polling",
      status_detail: statusDetail,
      device_count: devices.length,
      online_count: online.length,
      success_rate: roundTo((stats.ok / stats.total) * 100, 1),
      p95_ms: stats.p95_ms,
      last_error: lastErrorByChannel[channel.id] || "",
      stats,
      last_poll_at: now - 400 - index * 90,
    };
  });
  return out;
}

function buildTaskRuntime(config, scenario, now) {
  const out = {};
  const templateMap = new Map(config.templates.map((item) => [item.id, item]));
  config.devices.forEach((device, deviceIndex) => {
    const template = templateMap.get(device.template_id);
    if (!template) return;
    template.tasks.forEach((taskItem, taskIndex) => {
      const override =
        device.overrides &&
        device.overrides.task_intervals_ms &&
        device.overrides.task_intervals_ms[taskItem.id];
      const effectiveInterval =
        override === undefined ? taskItem.interval_ms : override;
      let enabled = taskItem.enabled !== false;
      let lastStatus = "ok";
      let lastRunAt = now - 500 - ((deviceIndex * 233 + taskIndex * 97) % 1600);
      let lastDuration = 5 + ((deviceIndex * 13 + taskIndex * 7) % 28);
      let lastError = "";

      if (taskItem.mode === "conditional") {
        if (!enabled) {
          lastStatus = "paused";
          lastRunAt = now - 240000;
          lastDuration = 0;
        }
      }
      if (taskItem.mode === "event") {
        lastStatus = "idle";
        lastRunAt = null;
        lastDuration = 0;
      }
      if (
        device.id === "dev_meter_01" &&
        taskItem.id === "task_fault_detail" &&
        scenario === "comm_faults"
      ) {
        enabled = true;
        lastStatus = "ok";
        lastRunAt = now - 1300;
        lastDuration = 24;
        lastError = "";
      }
      if (
        device.id === "dev_temp_01" &&
        taskItem.id === "task_th_alarm" &&
        scenario === "comm_faults"
      ) {
        enabled = false;
        lastStatus = "paused";
        lastRunAt = now - 95000;
        lastDuration = 0;
      }
      if (device.id === "dev_meter_02" && scenario === "comm_faults") {
        lastStatus = "timeout";
        lastRunAt = now - 125000;
        lastDuration = 1500;
        lastError = "响应超时（设备离线，普通采集已暂停）";
      }
      if (device.id === "dev_plc_01" && taskItem.id === "task_holding_fast") {
        lastStatus = "timeout";
        lastRunAt = now - 2200;
        lastDuration = 1500;
        lastError = "Modbus TCP 读超时（read_timeout_ms=500，重试后恢复）";
      }
      out[device.id + "." + taskItem.id] = {
        enabled,
        effective_interval_ms: effectiveInterval,
        last_status: lastStatus,
        last_duration_ms: lastDuration,
        last_run_at: lastRunAt,
        last_error: lastError,
      };
    });
  });
  return out;
}

function buildFaults(config, scenario, now) {
  const deviceNames = new Map(config.devices.map((item) => [item.id, item.name]));
  const channelNames = new Map(config.channels.map((item) => [item.id, item.name]));
  const forwardNames = new Map(config.forward_targets.map((item) => [item.id, item.name]));
  const faults = [];

  function add(
    id,
    ts,
    entityType,
    entityId,
    entityName,
    eventType,
    severity,
    message,
    resolvedAt,
  ) {
    faults.push({
      id,
      ts_ms: ts,
      entity_type: entityType,
      entity_id: entityId,
      entity_name: entityName,
      event_type: eventType,
      severity,
      message,
      resolved_at: resolvedAt === undefined ? null : resolvedAt,
    });
  }

  if (scenario === "empty") return faults;

  add(
    "flt_normal_01",
    now - 8 * MS_MINUTE,
    "device",
    "dev_plc_01",
    deviceNames.get("dev_plc_01") || "dev_plc_01",
    "degraded",
    "warn",
    "Modbus TCP 读超时 1 次（重试后恢复），设备健康降级",
    null,
  );
  add(
    "flt_normal_02",
    now - 6 * MS_MINUTE,
    "forward",
    "fwd_mes_tcp",
    forwardNames.get("fwd_mes_tcp") || "fwd_mes_tcp",
    "disconnected",
    "error",
    "MES TCP 连接中断，指数退避重连中，续传积压 2300 条",
    null,
  );
  add(
    "flt_normal_03",
    now - 3 * MS_HOUR,
    "channel",
    "ch_rs485_2",
    channelNames.get("ch_rs485_2") || "ch_rs485_2",
    "crc_error_spike",
    "warn",
    "2 号 RS485 总线 CRC 错误短时升高，已恢复",
    now - 2 * MS_HOUR,
  );
  add(
    "flt_normal_04",
    now - 26 * MS_HOUR,
    "device",
    "dev_vfd_01",
    deviceNames.get("dev_vfd_01") || "dev_vfd_01",
    "recovered",
    "info",
    "变频器串口服务器链路恢复，采集恢复正常",
    now - 25 * MS_HOUR,
  );

  if (scenario === "comm_faults") {
    faults.length = 0;
    add(
      "flt_comm_01",
      now - 125000,
      "device",
      "dev_meter_02",
      deviceNames.get("dev_meter_02") || "dev_meter_02",
      "offline",
      "critical",
      "连续 4 次响应超时，已进入离线降频探测（每 5s 一次）",
      null,
    );
    add(
      "flt_comm_02",
      now - 42000,
      "device",
      "dev_meter_01",
      deviceNames.get("dev_meter_01") || "dev_meter_01",
      "invalid_value",
      "warn",
      "B 相电压越界：pt_voltage_b=268.5V，超出有效范围 80–260V",
      null,
    );
    add(
      "flt_comm_03",
      now - 95000,
      "task",
      "dev_temp_01.task_th_alarm",
      "冷库温湿度变送器 / 告警详情条件采集",
      "paused",
      "info",
      "条件采集任务暂停（高温条件不满足），已保留 LastGoodValue",
      null,
    );
    add(
      "flt_comm_04",
      now - 80000,
      "channel",
      "ch_rs485_1",
      channelNames.get("ch_rs485_1") || "ch_rs485_1",
      "crc_error",
      "warn",
      "CRC 校验错误 3 次 / 从站异常响应 2 次（dev_meter_02 离线期间）",
      null,
    );
    add(
      "flt_comm_05",
      now - 65 * MS_MINUTE,
      "channel",
      "ch_tcp_plc1",
      channelNames.get("ch_tcp_plc1") || "ch_tcp_plc1",
      "recovered",
      "info",
      "包装线 PLC 通信恢复，重试成功",
      now - 64 * MS_MINUTE,
    );
  }

  if (scenario === "storage_degraded") {
    add(
      "flt_storage_01",
      now - 10 * MS_MINUTE,
      "storage",
      "edgelink.db",
      "SQLite 单库存储",
      "disk_full",
      "critical",
      "磁盘剩余 12MB（< 20MB 危急阈值），历史写入已暂停",
      null,
    );
    add(
      "flt_storage_02",
      now - 30 * MS_MINUTE,
      "storage",
      "edgelink.db",
      "SQLite 单库存储",
      "disk_low",
      "warn",
      "磁盘剩余低于 10% 预警阈值，已触发历史裁剪",
      null,
    );
    add(
      "flt_storage_03",
      now - 7 * MS_MINUTE,
      "forward",
      "fwd_cloud_mqtt",
      forwardNames.get("fwd_cloud_mqtt") || "fwd_cloud_mqtt",
      "queue_backlog",
      "warn",
      "续传队列积压 42000 条（配额 50000），接近上限",
      null,
    );
  }

  faults.sort((a, b) => b.ts_ms - a.ts_ms);
  return faults;
}

/* -------------------------------------------------------------------------- */
/* 控制审计、转发、报文、存储、指标与日志                                      */
/* -------------------------------------------------------------------------- */

function highByte(value) {
  return (value >> 8) & 0xff;
}

function lowByte(value) {
  return value & 0xff;
}

function readRequestPayload(startAddress, quantity) {
  return [
    highByte(startAddress),
    lowByte(startAddress),
    highByte(quantity),
    lowByte(quantity),
  ];
}

function buildRtuBytes(slaveId, functionCode, payload) {
  const body = [slaveId & 0xff, functionCode & 0xff];
  for (const byte of payload) body.push(byte & 0xff);
  const crc = crc16Modbus(new Uint8Array(body));
  body.push(crc & 0xff, (crc >>> 8) & 0xff);
  return new Uint8Array(body);
}

function buildTcpBytes(transactionId, unitId, functionCode, payload) {
  const pdu = [functionCode & 0xff];
  for (const byte of payload) pdu.push(byte & 0xff);
  const length = pdu.length + 1;
  const bytes = [
    highByte(transactionId & 0xffff),
    lowByte(transactionId & 0xffff),
    0x00,
    0x00,
    highByte(length),
    lowByte(length),
    unitId & 0xff,
  ];
  for (const byte of pdu) bytes.push(byte);
  return new Uint8Array(bytes);
}

function frameHex(channel, transactionId, slaveId, functionCode, payload) {
  const bytes =
    channel.mode === "tcp"
      ? buildTcpBytes(transactionId, slaveId, functionCode, payload)
      : buildRtuBytes(slaveId, functionCode, payload);
  return fmtHex(bytes);
}

function writeRegisterHexFor(device, channel, address, value, functionCode) {
  const fc = functionCode === undefined ? 6 : functionCode;
  const payload = [highByte(address), lowByte(address), highByte(value), lowByte(value)];
  return {
    tx: frameHex(channel, 1, device.slave_id, fc, payload),
    rx: frameHex(channel, 1, device.slave_id, fc, payload),
  };
}

function readValueHexFor(device, channel, functionCode, address, value) {
  const tx = frameHex(
    channel,
    1,
    device.slave_id,
    functionCode,
    readRequestPayload(address, 1),
  );
  let rx;
  if (functionCode === 1 || functionCode === 2) {
    rx = frameHex(channel, 1, device.slave_id, functionCode, [1, value ? 0x01 : 0x00]);
  } else {
    rx = frameHex(channel, 1, device.slave_id, functionCode, [
      2,
      highByte(Math.round(value)),
      lowByte(Math.round(value)),
    ]);
  }
  return { tx, rx };
}

function controlStep(stepId, type, status, startedAt, finishedAt, rawTx, rawRx, error) {
  return {
    step_id: stepId,
    type,
    status,
    started_at: startedAt,
    finished_at: finishedAt,
    raw_tx_hex: rawTx || "",
    raw_rx_hex: rawRx || "",
    error: error || "",
  };
}

function buildControls(config, scenario, now) {
  if (scenario === "empty") return [];
  const devices = new Map(config.devices.map((item) => [item.id, item]));
  const channels = new Map(config.channels.map((item) => [item.id, item]));
  const templates = new Map(
    config.templates.map((item) => [item.id + "@" + item.version, item]),
  );
  const list = [];

  function controlName(deviceId, controlTemplateId) {
    const device = devices.get(deviceId);
    if (!device) return controlTemplateId;
    const template = templates.get(device.template_id + "@" + device.template_version);
    const control = template
      ? template.control_templates.find((item) => item.id === controlTemplateId)
      : null;
    return control ? control.name : controlTemplateId;
  }

  function channelOf(deviceId) {
    const device = devices.get(deviceId);
    return (device && channels.get(device.channel_id)) || config.channels[0];
  }

  function baseRecord(options) {
    const device = devices.get(options.deviceId);
    return {
      exec_id: options.execId,
      idempotency_key: options.idempotencyKey || "",
      source: options.source,
      device_id: options.deviceId,
      device_name: device ? device.name : options.deviceId,
      control_template_id: options.controlTemplateId,
      control_name: controlName(options.deviceId, options.controlTemplateId),
      params: options.params || {},
      status: options.status,
      error_code: options.errorCode || "",
      error_message: options.errorMessage || "",
      steps: options.steps || [],
      cleanup_error: options.cleanupError || "",
      created_at: options.createdAt,
      finished_at: options.finishedAt === undefined ? null : options.finishedAt,
    };
  }

  const meter = devices.get("dev_meter_01");
  const meterChannel = channelOf("dev_meter_01");
  if (meter && meterChannel) {
    const t0 = now - 9 * MS_MINUTE;
    const write = writeRegisterHexFor(meter, meterChannel, 201, 1);
    const readBack = readValueHexFor(meter, meterChannel, 3, 201, 1);
    list.push(
      baseRecord({
        execId: "exec_01JCV8Q4M2R7K9T3N5P1",
        idempotencyKey: "idem-ctrl-7f3a-0001",
        source: "api",
        deviceId: "dev_meter_01",
        controlTemplateId: "ctrl_set_relay",
        params: { target_state: 1 },
        status: "succeeded",
        steps: [
          controlStep("step_precheck", "check_point", "succeeded", t0 + 20, t0 + 32, "", "", ""),
          controlStep("step_write", "modbus_write", "succeeded", t0 + 40, t0 + 110, write.tx, write.rx, ""),
          controlStep("step_wait", "delay", "succeeded", t0 + 110, t0 + 310, "", "", ""),
          controlStep("step_confirm", "read_back", "succeeded", t0 + 310, t0 + 360, readBack.tx, readBack.rx, ""),
        ],
        createdAt: t0,
        finishedAt: t0 + 380,
      }),
    );
  }

  if (meter && meterChannel) {
    const unknownAt =
      scenario === "comm_faults" ? now - 400 : now - 17 * MS_MINUTE;
    const write = writeRegisterHexFor(meter, meterChannel, 201, 0);
    list.push(
      baseRecord({
        execId: "exec_01JCV8Q5N3S8M1T4P6R2",
        idempotencyKey: "idem-ctrl-7f3a-0002",
        source: "rule:rule_plc_estop_vfd_stop",
        deviceId: "dev_meter_01",
        controlTemplateId: "ctrl_trip_relay",
        params: { target_state: 0 },
        status: "unknown_timeout",
        errorCode: "UNKNOWN_TIMEOUT",
        errorMessage:
          "modbus_write 已发出但等待应答超时（500ms），设备可能已执行动作，禁止自动重试",
        steps: [
          controlStep(
            "step_write",
            "modbus_write",
            "unknown_timeout",
            unknownAt + 30,
            unknownAt + 560,
            write.tx,
            "",
            "写后等待应答超时，结果未知",
          ),
          controlStep("step_wait", "delay", "pending", null, null, "", "", ""),
          controlStep("step_confirm", "read_back", "pending", null, null, "", "", ""),
        ],
        createdAt: unknownAt,
        finishedAt: unknownAt + 600,
      }),
    );
  }

  const vfd = devices.get("dev_vfd_01");
  const vfdChannel = channelOf("dev_vfd_01");
  if (vfd && vfdChannel) {
    const t0 = now - 24 * MS_MINUTE;
    const write = writeRegisterHexFor(vfd, vfdChannel, 200, 1);
    const readBack = readValueHexFor(vfd, vfdChannel, 3, 201, 0);
    list.push(
      baseRecord({
        execId: "exec_01JCV8Q6P4T9N2M5R7S3",
        idempotencyKey: "mqtt-ctrl-4b2c-0007",
        source: "mqtt:fwd_cloud_mqtt",
        deviceId: "dev_vfd_01",
        controlTemplateId: "ctrl_start",
        params: { accel_time_s: 5 },
        status: "failed",
        errorCode: "READBACK_MISMATCH",
        errorMessage: "读回值 0 与期望 1 不一致，控制失败",
        steps: [
          controlStep("step_write", "modbus_write", "succeeded", t0 + 30, t0 + 110, write.tx, write.rx, ""),
          controlStep("step_wait", "delay", "succeeded", t0 + 110, t0 + 610, "", "", ""),
          controlStep("step_confirm", "read_back", "failed", t0 + 610, t0 + 990, readBack.tx, readBack.rx, "读回值不匹配"),
        ],
        cleanupError: "step_cleanup_stop 写回超时（1000ms），清理步骤失败",
        createdAt: t0,
        finishedAt: t0 + 1020,
      }),
    );
  }

  const plc = devices.get("dev_plc_01");
  const plcChannel = channelOf("dev_plc_01");
  if (plc && plcChannel) {
    const t0 = now - 2 * MS_MINUTE - 200;
    const write = writeRegisterHexFor(plc, plcChannel, 0, 0xff00, 5);
    const check = {
      tx: frameHex(plcChannel, 2, plc.slave_id, 1, readRequestPayload(0, 1)),
      rx: frameHex(plcChannel, 2, plc.slave_id, 1, [1, 0x00]),
    };
    list.push(
      baseRecord({
        execId: "exec_01JCV8Q7Q5V1P3N6T8S4",
        idempotencyKey: "",
        source: "rule:rule_plc_estop_vfd_stop",
        deviceId: "dev_plc_01",
        controlTemplateId: "ctrl_start_line",
        params: { recipe_number: 7 },
        status: "running",
        steps: [
          controlStep("step_precheck", "check_point", "succeeded", t0 + 10, t0 + 25, "", "", ""),
          controlStep("step_start", "modbus_write", "succeeded", t0 + 40, t0 + 120, write.tx, write.rx, ""),
          controlStep("step_wait", "delay", "running", t0 + 120, null, "", "", ""),
          controlStep("step_confirm", "read_back", "pending", null, null, check.tx, "", ""),
        ],
        createdAt: t0,
        finishedAt: null,
      }),
    );
  }

  if (meter) {
    list.push(
      baseRecord({
        execId: "exec_01JCV8Q8R6W2Q4P7T9S5",
        idempotencyKey: "modbus-9000-0001",
        source: "modbus_slave",
        deviceId: "dev_meter_01",
        controlTemplateId: "ctrl_set_relay",
        params: { target_state: 1 },
        status: "accepted",
        steps: [
          controlStep("step_precheck", "check_point", "pending", null, null, "", "", ""),
          controlStep("step_write", "modbus_write", "pending", null, null, "", "", ""),
          controlStep("step_wait", "delay", "pending", null, null, "", "", ""),
          controlStep("step_confirm", "read_back", "pending", null, null, "", "", ""),
        ],
        createdAt: now - 900,
        finishedAt: null,
      }),
    );
  }

  if (scenario === "storage_degraded") {
    list.push(
      baseRecord({
        execId: "exec_01JCV8Q9S7X3R5Q8N1T6",
        idempotencyKey: "idem-ctrl-storage-01",
        source: "api",
        deviceId: "dev_meter_01",
        controlTemplateId: "ctrl_trip_relay",
        params: { target_state: 0 },
        status: "rejected",
        errorCode: "STORAGE_UNAVAILABLE",
        errorMessage:
          "磁盘剩余 12MB，控制审计无法落盘，拒绝控制请求并返回 503 STORAGE_UNAVAILABLE",
        steps: [],
        createdAt: now - 200,
        finishedAt: now - 200,
      }),
    );
  }

  list.push(
    baseRecord({
      execId: "exec_01JCV8QA17Y4S6R9P2T7",
      idempotencyKey: "api-ctrl-9a1b-0012",
      source: "api",
      deviceId: "dev_meter_02",
      controlTemplateId: "ctrl_trip_relay",
      params: { target_state: 0 },
      status: "rejected",
      errorCode: "PRECONDITION_FAILED",
      errorMessage: "测点 dev_meter_02.pt_voltage_a 质量 bad_comm，设备离线，拒绝控制",
      steps: [],
      createdAt: now - 6 * MS_MINUTE,
      finishedAt: now - 6 * MS_MINUTE,
    }),
  );

  if (vfd && vfdChannel) {
    const t0 = now - 35 * MS_MINUTE;
    const write = writeRegisterHexFor(vfd, vfdChannel, 200, 0);
    const readBack = readValueHexFor(vfd, vfdChannel, 3, 201, 0);
    list.push(
      baseRecord({
        execId: "exec_01JCV8QB28Z5T7S1Q3P8",
        idempotencyKey: "",
        source: "lua:scr_control_guard",
        deviceId: "dev_vfd_01",
        controlTemplateId: "ctrl_stop",
        params: { decel_time_s: 3 },
        status: "succeeded",
        steps: [
          controlStep("step_write", "modbus_write", "succeeded", t0 + 20, t0 + 90, write.tx, write.rx, ""),
          controlStep("step_wait", "delay", "succeeded", t0 + 90, t0 + 690, "", "", ""),
          controlStep("step_confirm", "read_back", "succeeded", t0 + 690, t0 + 740, readBack.tx, readBack.rx, ""),
        ],
        createdAt: t0,
        finishedAt: t0 + 760,
      }),
    );
  }

  list.sort((a, b) => b.created_at - a.created_at);
  return list;
}

const FORWARD_PROFILE_NORMAL = {
  fwd_cloud_mqtt: {
    status: "connected",
    depth: 920,
    bytes: 471040,
    sent_total: 482013,
    failed_total: 12,
    evicted_total: 0,
    last_sent_at: -3200,
    last_error: "",
  },
  fwd_cloud_http: {
    status: "connected",
    depth: 238,
    bytes: 121856,
    sent_total: 120438,
    failed_total: 3,
    evicted_total: 0,
    last_sent_at: -8200,
    last_error: "",
  },
  fwd_mes_tcp: {
    status: "reconnecting",
    depth: 2300,
    bytes: 1177600,
    sent_total: 98322,
    failed_total: 318,
    evicted_total: 44,
    last_sent_at: -245000,
    last_error: "connect ECONNREFUSED 192.168.10.60:9000（第 12 次重连）",
  },
  fwd_udp_plc: {
    status: "connected",
    depth: 6,
    bytes: 3120,
    sent_total: 304118,
    failed_total: 1024,
    evicted_total: 0,
    last_sent_at: -900,
    last_error: "",
  },
};

const FORWARD_PROFILE_STORAGE = {
  fwd_cloud_mqtt: {
    status: "connected",
    depth: 46000,
    bytes: 23500000,
    sent_total: 1284000,
    failed_total: 82,
    evicted_total: 1200,
    last_sent_at: -3600,
    last_error: "",
  },
  fwd_cloud_http: {
    status: "connected",
    depth: 36000,
    bytes: 15400000,
    sent_total: 402000,
    failed_total: 41,
    evicted_total: 900,
    last_sent_at: -9100,
    last_error: "",
  },
  fwd_mes_tcp: {
    status: "reconnecting",
    depth: 36000,
    bytes: 15200000,
    sent_total: 98322,
    failed_total: 4188,
    evicted_total: 2600,
    last_sent_at: -1245000,
    last_error: "磁盘满导致队列积压，重连退避中（第 21 次）",
  },
  fwd_udp_plc: {
    status: "connected",
    depth: 9000,
    bytes: 3600000,
    sent_total: 304118,
    failed_total: 5096,
    evicted_total: 600,
    last_sent_at: -2200,
    last_error: "",
  },
};

function buildForwardConnection(target, now, profile) {
  if (target.type === "mqtt") {
    return {
      broker: target.mqtt.broker,
      client_id: target.mqtt.client_id,
      topic: target.mqtt.topic,
      qos: target.mqtt.qos,
      username_set: !!target.mqtt.username,
      password_set: !!target.mqtt.password,
      control_sub_topic: target.mqtt.control_sub_topic,
      control_ack_topic: target.mqtt.control_ack_topic,
      keepalive_sec: 60,
      clean_session: false,
      tls: false,
      connected_at: profile.status === "connected" ? now - 2 * MS_HOUR : null,
      reconnect_attempts: 0,
    };
  }
  if (target.type === "http") {
    return {
      url: target.http.url,
      method: target.http.method,
      header_names: Object.keys(target.http.headers || {}),
      authorization_set: !!(
        target.http.headers && target.http.headers.Authorization
      ),
      timeout_ms: target.http.timeout_ms,
      last_status_code: 202,
      connected_at: profile.status === "connected" ? now - 2 * MS_HOUR : null,
      reconnect_attempts: 0,
    };
  }
  if (target.type === "tcp_custom") {
    return {
      host: target.tcp.host,
      port: target.tcp.port,
      connect_timeout_ms: target.tcp.connect_timeout_ms,
      ack_mode: target.tcp.ack_mode,
      ack_expect_hex: target.tcp.ack_expect_hex,
      ack_timeout_ms: target.tcp.ack_timeout_ms,
      auth_token_set: !!target.tcp.auth_token,
      connected_at:
        profile.status === "connected" ? now - 2 * MS_HOUR : null,
      reconnect_attempts: profile.status === "reconnecting" ? 12 : 0,
      next_retry_in_ms: profile.status === "reconnecting" ? 8000 : 0,
    };
  }
  return {
    host: target.udp.host,
    port: target.udp.port,
    ack_mode: target.udp.ack_mode,
    max_datagram_bytes: target.udp.max_datagram_bytes,
    strict_source: target.udp.strict_source,
    last_send_at: now - 900,
  };
}

function buildForwardSamples(target, pointRuntime, now, status) {
  const samplePoints = target.points.slice(0, 3).map((reference) => {
    const parts = reference.split(".");
    const runtime = pointRuntime[reference] || {};
    return {
      device_id: parts[0],
      point_id: parts[1],
      value: runtime.value === undefined ? null : runtime.value,
      value_str: runtime.value_str || "",
      quality: runtime.quality || "init",
      sampled_at: runtime.sampled_at || null,
    };
  });
  const statuses =
    status === "connected"
      ? ["sent", "sent", "queued"]
      : status === "reconnecting"
        ? ["queued", "queued", "failed"]
        : ["failed", "queued", "queued"];
  return statuses.map((sampleStatus, index) => {
    const msgId = "01JCV7Q2M8T9K3N5P1R7S0X" + (index + 2);
    let preview;
    if (target.type === "tcp_custom") {
      preview = "AA 55 01 04 00 64 01 2E 00 00 00 00 (" + (44 + index * 2) + " B)";
    } else {
      preview = JSON.stringify({
        msg_id: msgId,
        node_id: "gw-edge-01",
        ts_ms: now - (index + 1) * 5000,
        points: samplePoints,
      }).slice(0, 200);
    }
    const bytes =
      target.type === "mqtt"
        ? 512
        : target.type === "http"
          ? 384
          : target.type === "tcp_custom"
            ? 44
            : 220;
    return {
      ts: now - (index + 1) * 5000,
      msg_id: msgId,
      bytes,
      preview,
      status: sampleStatus,
    };
  });
}

function buildForwards(config, scenario, pointRuntime, now) {
  const out = {};
  if (scenario === "empty") return out;
  config.forward_targets.forEach((target) => {
    const profile =
      scenario === "storage_degraded"
        ? FORWARD_PROFILE_STORAGE[target.id] || FORWARD_PROFILE_NORMAL[target.id]
        : FORWARD_PROFILE_NORMAL[target.id];
    if (!profile) return;
    const profileCopy = clone(profile);
    out[target.id] = {
      status: profileCopy.status,
      last_error: profileCopy.last_error,
      last_sent_at: profileCopy.last_sent_at
        ? now + profileCopy.last_sent_at
        : null,
      connected_at:
        profileCopy.status === "connected" ? now - 2 * MS_HOUR : null,
      connection: buildForwardConnection(target, now, profileCopy),
      queue: {
        depth: profileCopy.depth,
        bytes: profileCopy.bytes,
        max_items: target.queue.max_items,
        max_bytes: target.queue.max_bytes,
        sent_total: profileCopy.sent_total,
        failed_total: profileCopy.failed_total,
        evicted_total: profileCopy.evicted_total,
      },
      samples: buildForwardSamples(target, pointRuntime, now, profileCopy.status),
    };
  });
  return out;
}

/* -------------------------------------------------------------------------- */
/* 报文诊断帧                                                                  */
/* -------------------------------------------------------------------------- */

function randomBytes(rng, count) {
  const bytes = [];
  for (let index = 0; index < count; index += 1) {
    bytes.push(Math.floor(rng() * 256) & 0xff);
  }
  return bytes;
}

function buildFrameSpecs(scenario) {
  const specs = [];
  const meterReads = [
    { functionCode: 3, startAddress: 0, quantity: 24 },
    { functionCode: 3, startAddress: 100, quantity: 8 },
    { functionCode: 3, startAddress: 200, quantity: 4 },
    { functionCode: 3, startAddress: 400, quantity: 6 },
  ];
  for (let index = 0; index < 12; index += 1) {
    const read = meterReads[index % meterReads.length];
    specs.push({
      channelId: "ch_rs485_1",
      deviceId: index % 2 === 0 ? "dev_meter_01" : "dev_meter_02",
      source: "poll",
      kind: "read",
      functionCode: read.functionCode,
      startAddress: read.startAddress,
      quantity: read.quantity,
    });
  }
  specs[5] = {
    channelId: "ch_rs485_1",
    deviceId: "dev_meter_01",
    source: "control",
    kind: "write",
    functionCode: 6,
    address: 201,
    value: 1,
  };

  const secondBus = [
    { deviceId: "dev_meter_03", functionCode: 3, startAddress: 0, quantity: 24 },
    { deviceId: "dev_temp_01", functionCode: 4, startAddress: 0, quantity: 4 },
    { deviceId: "dev_meter_03", functionCode: 3, startAddress: 100, quantity: 8 },
    { deviceId: "dev_temp_01", functionCode: 3, startAddress: 100, quantity: 4 },
  ];
  for (let index = 0; index < 8; index += 1) {
    const read = secondBus[index % secondBus.length];
    specs.push({
      channelId: "ch_rs485_2",
      deviceId: read.deviceId,
      source: "poll",
      kind: "read",
      functionCode: read.functionCode,
      startAddress: read.startAddress,
      quantity: read.quantity,
    });
  }

  const plcReads = [
    { functionCode: 1, startAddress: 0, quantity: 8 },
    { functionCode: 2, startAddress: 0, quantity: 8 },
    { functionCode: 3, startAddress: 0, quantity: 16 },
    { functionCode: 4, startAddress: 100, quantity: 16 },
  ];
  for (let index = 0; index < 8; index += 1) {
    const read = plcReads[index % plcReads.length];
    specs.push({
      channelId: "ch_tcp_plc1",
      deviceId: "dev_plc_01",
      source: "poll",
      kind: "read",
      functionCode: read.functionCode,
      startAddress: read.startAddress,
      quantity: read.quantity,
    });
  }
  specs[22] = {
    channelId: "ch_tcp_plc1",
    deviceId: "dev_plc_01",
    source: "manual",
    kind: "read",
    functionCode: 3,
    startAddress: 0,
    quantity: 8,
  };

  const vfdReads = [
    { functionCode: 3, startAddress: 0, quantity: 24 },
    { functionCode: 3, startAddress: 100, quantity: 12 },
  ];
  for (let index = 0; index < 12; index += 1) {
    const read = vfdReads[index % vfdReads.length];
    specs.push({
      channelId: "ch_rtutcp_vfd",
      deviceId: "dev_vfd_01",
      source: "poll",
      kind: "read",
      functionCode: read.functionCode,
      startAddress: read.startAddress,
      quantity: read.quantity,
    });
  }
  specs[33] = {
    channelId: "ch_rtutcp_vfd",
    deviceId: "dev_vfd_01",
    source: "control",
    kind: "write",
    functionCode: 6,
    address: 200,
    value: 1,
  };

  if (scenario === "comm_faults") {
    const offlineIndexes = [];
    specs.forEach((spec, index) => {
      if (spec.deviceId === "dev_meter_02") offlineIndexes.push(index);
    });
    offlineIndexes.slice(-2).forEach((index) => {
      specs[index].result = "timeout";
    });
    specs[5].result = "timeout";
    specs[13].result = "crc_err";
    specs[23].result = "exception";
    specs.push({
      channelId: "ch_rs485_1",
      deviceId: "dev_meter_02",
      source: "probe",
      kind: "read",
      functionCode: 3,
      startAddress: 0,
      quantity: 24,
      result: "timeout",
    });
    specs.push({
      channelId: "ch_rs485_1",
      deviceId: "dev_meter_02",
      source: "probe",
      kind: "read",
      functionCode: 3,
      startAddress: 0,
      quantity: 24,
      result: "timeout",
    });
  }
  return specs;
}

function buildFrames(config, scenario, now) {
  if (scenario === "empty" || config.channels.length === 0) return [];
  const frames = [];
  const rng = createRng(LCG_SEED_FRAMES);
  const channelMap = new Map(config.channels.map((item) => [item.id, item]));
  const deviceMap = new Map(config.devices.map((item) => [item.id, item]));
  const txTracker = new Map();
  let sequence = 0;
  let cursor = now - 46000;

  function nextTransactionId(channelId) {
    const next = (txTracker.get(channelId) || 0) + 1;
    txTracker.set(channelId, next % 0xffff);
    return next;
  }

  function pushFrame(direction, ts, channel, device, source, functionCode, hex, duration, result, errorMessage) {
    sequence += 1;
    frames.push({
      seq: sequence,
      ts,
      direction,
      channel_id: channel.id,
      channel_name: channel.name,
      mode: channel.mode,
      device_id: device.id,
      device_name: device.name,
      slave_id: device.slave_id,
      source,
      fc: functionCode,
      hex,
      duration_ms: duration,
      result,
      error_msg: errorMessage || "",
    });
  }

  const specs = buildFrameSpecs(scenario);
  for (const spec of specs) {
    const channel = channelMap.get(spec.channelId);
    const device = deviceMap.get(spec.deviceId);
    if (!channel || !device) continue;
    const transactionId = nextTransactionId(channel.id);
    const gap = spec.source === "manual" ? 700 : 450 + Math.floor(rng() * 900);
    cursor += gap;
    const txTs = cursor;
    const isTimeout = spec.result === "timeout";
    const duration = isTimeout
      ? channel.timing.read_timeout_ms
      : channel.mode === "tcp"
        ? 3 + Math.floor(rng() * 16)
        : 6 + Math.floor(rng() * 30);
    let txHex = "";
    let rxHex = "";
    let txError = "";
    let rxError = "";

    if (spec.kind === "write") {
      const payload = [
        highByte(spec.address),
        lowByte(spec.address),
        highByte(spec.value),
        lowByte(spec.value),
      ];
      txHex = frameHex(channel, transactionId, device.slave_id, spec.functionCode, payload);
      if (!isTimeout) rxHex = txHex;
    } else {
      txHex = frameHex(
        channel,
        transactionId,
        device.slave_id,
        spec.functionCode,
        readRequestPayload(spec.startAddress, spec.quantity),
      );
      if (!isTimeout) {
        if (spec.result === "exception") {
          rxHex = frameHex(
            channel,
            transactionId,
            device.slave_id,
            spec.functionCode | 0x80,
            [0x02],
          );
          rxError = "从站异常响应 0x02 Illegal Data Address · 非法数据地址";
        } else if (spec.result === "crc_err" && channel.mode !== "tcp") {
          const bad = buildRtuBytes(
            device.slave_id,
            spec.functionCode,
            [
              spec.quantity * 2,
              ...randomBytes(rng, spec.quantity * 2),
            ],
          );
          bad[bad.length - 1] = bad[bad.length - 1] ^ 0x5a;
          rxHex = fmtHex(bad);
          rxError = "CRC 校验失败：帧尾校验与重算值不一致";
        } else {
          const byteCount =
            spec.functionCode === 1 || spec.functionCode === 2
              ? Math.ceil(spec.quantity / 8)
              : spec.quantity * 2;
          rxHex = frameHex(
            channel,
            transactionId,
            device.slave_id,
            spec.functionCode,
            [byteCount, ...randomBytes(rng, byteCount)],
          );
        }
      }
    }

    if (isTimeout) {
      txError =
        "响应超时（read_timeout_ms=" +
        channel.timing.read_timeout_ms +
        "ms，read_retries=" +
        channel.timing.read_retries +
        "）";
    }

    pushFrame(
      "tx",
      txTs,
      channel,
      device,
      spec.source,
      spec.functionCode,
      txHex,
      isTimeout ? duration : 0,
      isTimeout ? "timeout" : "ok",
      txError,
    );
    if (rxHex && !isTimeout) {
      pushFrame(
        "rx",
        txTs + duration,
        channel,
        device,
        spec.source,
        spec.functionCode,
        rxHex,
        duration,
        spec.result || "ok",
        rxError,
      );
    }
    cursor = txTs + duration;
  }
  return frames;
}

function buildCapture() {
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
  };
}

function totalForwardMetric(forwards, key) {
  return Object.keys(forwards).reduce(
    (sum, targetId) => sum + (forwards[targetId].queue[key] || 0),
    0,
  );
}

function buildStorage(config, scenario, forwards, now) {
  const queueBytes = totalForwardMetric(forwards, "bytes");
  const queueDepth = totalForwardMetric(forwards, "depth");
  const base = {
    history_used_mb: 86.4,
    history_max_mb: config.system.history_max_mb,
    queue_used_mb: roundTo(queueBytes / (1024 * 1024), 1),
    queue_max_mb: config.system.forward_queue_max_mb,
    disk_free_mb: 18420,
    disk_total_mb: 30400,
    retention_days: config.system.history_retention_days,
    history_degraded: false,
    sqlite_mb: 92.3,
    wal_window_ms: 1000,
    tables: [
      { name: "point_history", rows: 1284000, mb: 78.2 },
      { name: "forward_queue", rows: queueDepth, mb: roundTo(queueBytes / (1024 * 1024), 1) },
      { name: "fault_events", rows: 1842, mb: 0.9 },
      { name: "control_executions", rows: 640, mb: 0.5 },
    ],
  };
  if (scenario === "comm_faults") {
    base.history_used_mb = 88.1;
    base.disk_free_mb = 18390;
    base.sqlite_mb = 94.6;
  }
  if (scenario === "core_offline") {
    base.history_used_mb = 89.6;
    base.disk_free_mb = 18360;
    base.sqlite_mb = 96.1;
  }
  if (scenario === "storage_degraded") {
    base.history_used_mb = 245.2;
    base.queue_used_mb = Math.max(base.queue_used_mb, 55);
    base.disk_free_mb = 12;
    base.disk_total_mb = 30400;
    base.history_degraded = true;
    base.sqlite_mb = 306.8;
    base.tables = [
      { name: "point_history", rows: 3728000, mb: 245.2 },
      { name: "forward_queue", rows: queueDepth, mb: base.queue_used_mb },
      { name: "fault_events", rows: 4820, mb: 2.4 },
      { name: "control_executions", rows: 3910, mb: 2.1 },
    ];
  }
  if (scenario === "empty") {
    base.history_used_mb = 0.1;
    base.queue_used_mb = 0;
    base.disk_free_mb = 29100;
    base.sqlite_mb = 0.3;
    base.tables = [
      { name: "point_history", rows: 0, mb: 0 },
      { name: "forward_queue", rows: 0, mb: 0 },
      { name: "fault_events", rows: 0, mb: 0 },
      { name: "control_executions", rows: 0, mb: 0 },
    ];
  }
  return base;
}

function countQuality(pointRuntime) {
  const counts = { good: 0, init: 0, bad_comm: 0, invalid: 0, stale: 0, paused: 0 };
  for (const key of Object.keys(pointRuntime)) {
    const quality = pointRuntime[key].quality;
    if (counts[quality] === undefined) counts[quality] = 0;
    counts[quality] += 1;
  }
  return counts;
}

function countHealth(deviceStatus) {
  const counts = { online: 0, degraded: 0, offline: 0, probing: 0, disabled: 0 };
  for (const key of Object.keys(deviceStatus)) {
    const health = deviceStatus[key].health;
    if (counts[health] === undefined) counts[health] = 0;
    counts[health] += 1;
  }
  return counts;
}

function buildTrend(scenario, baseTx, baseErrors, baseLatency, now) {
  const points = [];
  if (scenario === "empty") {
    for (let index = 0; index < 60; index += 1) {
      points.push({
        ts: now - (59 - index) * 2000,
        tx_per_sec: 0,
        errors: 0,
        avg_latency_ms: 0,
      });
    }
    return points;
  }
  const rng = createRng(LCG_SEED_TREND);
  for (let index = 0; index < 60; index += 1) {
    const wave = 0.82 + 0.18 * Math.sin(index / 5);
    const tx = Math.max(0, roundTo(baseTx * wave + (rng() * 2 - 1) * 1.2, 1));
    const errors = Math.max(0, Math.round(baseErrors * (0.35 + rng() * 0.9)));
    const latency = Math.max(
      1,
      roundTo(baseLatency * (0.9 + 0.14 * Math.sin(index / 7)) + (rng() * 2 - 1) * 1.5, 1),
    );
    points.push({
      ts: now - (59 - index) * 2000,
      tx_per_sec: tx,
      errors,
      avg_latency_ms: latency,
    });
  }
  return points;
}

function buildMetrics(config, scenario, service, runtime, storage, now) {
  const qualityCounts = countQuality(runtime.pointRuntime);
  const healthCounts = countHealth(runtime.deviceStatus);
  let channelOnline = 0;
  let serialOnline = 0;
  let networkOnline = 0;
  for (const channel of config.channels) {
    const status = runtime.channelStatus[channel.id];
    if (status && (status.status === "polling" || status.status === "idle")) {
      channelOnline += 1;
      if (channel.mode === "rtu") serialOnline += 1;
      else networkOnline += 1;
    }
  }
  let forwardOk = 0;
  let forwardTotal = 0;
  for (const target of config.forward_targets) {
    if (!target.enabled) continue;
    forwardTotal += 1;
    const state = runtime.forwards[target.id];
    if (state && state.status === "connected") forwardOk += 1;
  }
  const forwardBacklog = Object.keys(runtime.forwards).reduce(
    (sum, targetId) => sum + runtime.forwards[targetId].queue.depth,
    0,
  );
  const forwardBytes = Object.keys(runtime.forwards).reduce(
    (sum, targetId) => sum + runtime.forwards[targetId].queue.bytes,
    0,
  );
  const unresolved = runtime.faults.filter((fault) => fault.resolved_at === null).length;

  let txPerSec = 18.4;
  let latency = 22.6;
  let timeouts = 431;
  let crcErrors = 41;
  let trendErrors = 0.6;
  let rss = service.rss_mb;
  if (scenario === "comm_faults") {
    txPerSec = 11.2;
    latency = 46.8;
    timeouts = 812;
    crcErrors = 97;
    trendErrors = 4.2;
  } else if (scenario === "storage_degraded") {
    txPerSec = 17.1;
    latency = 24.2;
    timeouts = 460;
    crcErrors = 44;
    trendErrors = 1.2;
    rss = 47.8;
  } else if (scenario === "core_offline") {
    trendErrors = 0.6;
  } else if (scenario === "empty") {
    txPerSec = 0;
    latency = 0;
    timeouts = 0;
    crcErrors = 0;
    trendErrors = 0;
    rss = service.rss_mb;
  }

  return {
    tx_per_sec: txPerSec,
    avg_latency_ms: latency,
    timeouts_total: timeouts,
    crc_errors_total: crcErrors,
    rss_mb: rss,
    sqlite_mb: storage.sqlite_mb,
    disk_free_mb: storage.disk_free_mb,
    disk_total_mb: storage.disk_total_mb,
    queue_backlog: forwardBacklog,
    queue_bytes: forwardBytes,
    unresolved_faults: unresolved,
    point_quality_counts: qualityCounts,
    device_health_counts: healthCounts,
    channel_online: { online: channelOnline, total: config.channels.length, serial: serialOnline, network: networkOnline },
    forward_ok: { ok: forwardOk, total: forwardTotal },
    forward_backlog: forwardBacklog,
    trend: buildTrend(scenario, txPerSec, trendErrors, latency, now),
  };
}

const BASE_LOG_LINES = [
  ["info", "EdgeLink 核心服务启动完成（version=0.1.0-mock, node=gw-edge-01）"],
  ["info", "SQLite WAL 模式已启用，busy_timeout=5000ms，wal_autocheckpoint=1000"],
  ["info", "加载运行配置 revision=12，schema_version=1"],
  ["info", "通道 ch_rs485_1 已打开 /dev/ttyS1 @9600 8N1"],
  ["info", "通道 ch_rs485_2 已打开 /dev/ttyS2 @19200 8E1"],
  ["info", "通道 ch_tcp_plc1 已连接 192.168.10.20:502"],
  ["info", "通道 ch_rtutcp_vfd 已连接 192.168.10.31:4001"],
  ["info", "设备 dev_meter_01 在线（slave=1）"],
  ["info", "设备 dev_meter_02 在线（slave=2）"],
  ["info", "设备 dev_meter_03 在线（slave=1）"],
  ["info", "设备 dev_temp_01 在线（slave=3）"],
  ["info", "设备 dev_plc_01 在线（slave=1）"],
  ["info", "设备 dev_vfd_01 在线（slave=5）"],
  ["info", "转发目标 fwd_cloud_mqtt 已连接（QoS 1 · PUBACK）"],
  ["info", "转发目标 fwd_cloud_http 已连接（HTTP 2xx ACK）"],
  ["warn", "转发目标 fwd_mes_tcp 连接被拒绝，进入指数退避重连"],
  ["info", "转发目标 fwd_udp_plc 就绪（ack_mode=none，尽力而为）"],
  ["info", "Modbus TCP 从站监听 0.0.0.0:5020（unit=1，状态寄存器 9000）"],
  ["info", "历史写入批次 200 条 / 1000ms 刷盘，掉电窗口约 1–2s"],
  ["info", "规则引擎加载 6 条全局规则（4 启用），模板规则随设备实例化"],
  ["info", "Lua 沙箱加载 3 个脚本（200ms / 64 栈 / 32 队列 / 10 次每秒）"],
  ["warn", "设备 dev_plc_01 单次 TCP 读超时，健康状态 degraded"],
  ["info", "控制执行 ctrl_set_relay 成功（exec_01JCV8Q4M2R7K9T3N5P1）"],
  ["error", "控制执行 ctrl_trip_relay 结果未知（unknown_timeout，禁止自动重试）"],
  ["info", "控制执行 ctrl_start_line 已受理（source=rule:rule_plc_estop_vfd_stop）"],
  ["info", "转发队列检查：fwd_mes_tcp 积压 2300 条，其余目标正常"],
  ["info", "诊断环形缓冲容量 2000 帧，已保留最近 80 帧"],
  ["info", "健康检查：ok，RSS 38.6MB，未恢复故障 2 条"],
];

const SCENARIO_LOG_LINES = {
  normal: [
    ["info", "周期采集调度稳定，平均事务间隔 100ms，通道间并发正常"],
    ["info", "配置草稿与运行版本一致（base_revision=12）"],
  ],
  comm_faults: [
    ["warn", "dev_meter_02 连续 4 次超时，标记 offline，每 5s 降频探测"],
    ["warn", "ch_rs485_1 CRC 校验错误 3 次 / 异常响应 2 次"],
    ["warn", "dev_temp_01 条件任务暂停，测点保留 LastGoodValue"],
    ["error", "dev_meter_01.pt_voltage_b 越界 invalid（268.5V > 260V）"],
  ],
  core_offline: [
    ["error", "核心 API 127.0.0.1:8080 连接失败：ECONNREFUSED"],
    ["warn", "实时刷新暂停，保留最后已知快照（revision=12）"],
  ],
  storage_degraded: [
    ["error", "磁盘剩余 12MB，低于 20MB 危急阈值"],
    ["error", "历史写入已暂停（history_degraded=true），执行历史裁剪"],
    ["warn", "续传队列高积压：fwd_cloud_mqtt 46000 条 / fwd_mes_tcp 36000 条"],
    ["error", "控制请求被拒绝：STORAGE_UNAVAILABLE（503）"],
  ],
  empty: [],
};

const EMPTY_LOG_LINES = [
  ["info", "EdgeLink 核心服务启动完成（version=0.1.0-mock, node=gw-edge-01）"],
  ["info", "加载运行配置 revision=1（空配置）"],
  ["info", "未发现通信通道，等待新建通道或导入配置包"],
  ["info", "未发现设备模板，等待导入模板 JSON"],
  ["info", "Modbus TCP 从站默认关闭（0.0.0.0:5020）"],
  ["info", "诊断环形缓冲为空，尚无报文"],
  ["info", "配置校验：schema_version=1，空配置合法"],
  ["info", "配置草稿 base_revision=1，无未发布变更"],
  ["info", "系统设置默认值：history_retention_days=7, history_max_mb=256"],
  ["info", "转发队列配额 forward_queue_max_mb=64，当前 0 字节"],
  ["info", "诊断环形缓冲容量 2000 帧，当前 0 帧"],
  ["info", "规则引擎已启动，0 条全局规则"],
  ["info", "Lua 沙箱已启动，0 个脚本"],
  ["info", "控制引擎已就绪，等待模板与设备"],
  ["info", "Modbus 从站未启用（enabled=false）"],
  ["info", "历史存储 SQLite 就绪，point_history 0 行"],
  ["info", "故障事件表 0 行，控制审计 0 行"],
  ["info", "转发适配器未配置目标"],
  ["info", "场景模拟器：empty（空配置）"],
  ["info", "健康检查：ok，RSS 12.4MB"],
  ["info", "等待用户在设备管理新建通信通道"],
  ["info", "等待用户在设备模板导入 JSON 模板"],
  ["info", "提示：可在系统设置导入完整配置包"],
  ["info", "API 监听 127.0.0.1:8080（仅本机访问）"],
  ["info", "磁盘检查：剩余 29100MB，未触发存储降级"],
  ["info", "无未恢复故障"],
  ["info", "无在途控制执行"],
  ["info", "无转发积压"],
  ["info", "实时测点快照为空"],
  ["info", "启动自检完成，进入空闲等待状态"],
];

function buildLogs(scenario, now) {
  const lines = scenario === "empty" ? EMPTY_LOG_LINES : BASE_LOG_LINES.concat(SCENARIO_LOG_LINES[scenario] || []);
  const tail = lines.slice(-30);
  return tail.map((item, index) => ({
    ts: now - (tail.length - index) * 37000 - 6000,
    level: item[0],
    message: item[1],
  }));
}

/* -------------------------------------------------------------------------- */
/* 入口                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 构造指定场景的全新 state。
 * @param {string} scenario normal | comm_faults | core_offline | storage_degraded | empty
 * @returns {{scenario: string, config: object, service: object, runtime: object}}
 */
export function createSeed(scenario) {
  const scenarioId = SCENARIO_IDS.indexOf(scenario) >= 0 ? scenario : "normal";
  const now = Date.now();
  const config = buildConfigState(scenarioId, now);
  const service = buildService(scenarioId, now);
  const pointRuntime = buildPointRuntime(config.active, scenarioId, now);
  const deviceStatus = buildDeviceStatus(config.active, scenarioId, now);
  const channelStatus = buildChannelStatus(config.active, scenarioId, deviceStatus, now);
  const taskRuntime = buildTaskRuntime(config.active, scenarioId, now);
  const faults = buildFaults(config.active, scenarioId, now);
  const controls = buildControls(config.active, scenarioId, now);
  const forwards = buildForwards(config.active, scenarioId, pointRuntime, now);
  const frames = buildFrames(config.active, scenarioId, now);
  const capture = buildCapture();
  const storage = buildStorage(config.active, scenarioId, forwards, now);
  const runtime = {
    channelStatus,
    deviceStatus,
    pointRuntime,
    taskRuntime,
    faults,
    controls,
    forwards,
    frames,
    capture,
    storage,
    metrics: null,
    logs: buildLogs(scenarioId, now),
  };
  runtime.metrics = buildMetrics(
    config.active,
    scenarioId,
    service,
    runtime,
    storage,
    now,
  );
  return { scenario: scenarioId, config, service, runtime };
}

