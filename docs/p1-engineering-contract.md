# EdgeLink 工作台第一阶段工程实现契约（内部构建契约）

- 文档性质：第一阶段前端原型的**实现契约**，供并行开发与自动化验收使用。
- 适用范围：`web/` 下的原生 ES Modules 原型、`services/` Mock 数据层、`tests/` 自测脚本。
- 重要边界：本文中的 ViewModel、Mock Store 与 `DataClient` 方法均为**前端演示契约**，**不是** EdgeLink 服务端 REST/Lua BFF 契约。后续对接真实后端时只替换适配器实现，不改视图层调用方式。
- 上位依据：`docs/ui-design-spec.md`、`../EdgeLink/docs/overall-design-spec.md` 与 `../EdgeLink/docs/contracts/*.md`。

---

## 1. 目录与模块职责

```text
manifest.json               插件清单（de.jianwang.edgelink）
lua/init.lua                最小 Lua 占位入口（无采集/控制逻辑）
web/
  index.html                零闪烁首帧脚本、本地字体、样式与入口
  icon.svg                  插件图标（内联矢量）
  theme.js                  GoDesk 同源主题/强调色实时同步
  style.css                 全部设计令牌、壳层、通用组件与视图样式（el-*）
  format.js                 纯函数格式化、Modbus CRC/译码、地址转换
  components.js             安全 DOM 原语、徽章、表格、模态、抽屉、SVG 图表
  app.js                    壳层：顶部状态栏、导航、横幅、路由、全局草稿抽屉
  services/
    data-client.js          DataClient 门面 + WorkbenchError + 事件总线
    mock-adapter.js         第一阶段 Mock 适配器（状态机/实时流/五场景）
    mock-seed.js            工业现场种子数据与场景构造
    http-adapter.js         [预留] REST/SSE 适配器骨架
  views/
    overview.js devices.js templates.js diagnostics.js
    rules.js data.js forwarding.js slave.js settings.js
fonts/                      从 ext-container-manage 同源复制的本地字体与许可证
tests/
  static-check.cjs          静态资源/语法/外链检查
  e2e.cjs                   Playwright 端到端与多视口/多主题/多场景验收
```

所有文件随包分发，**禁止**任何 CDN、远程字体、远程图片、远程脚本或网络请求（Mock 阶段）。

---

## 2. 通用工程约定

1. **原生 ES Modules**：全部使用 `import`/`export`，无打包步骤、无 TypeScript、无 JSX。浏览器从 `web/index.html` 直接加载。
2. **DOM 安全**：所有来自数据或用户的字符串必须经 `textContent`/`createTextNode` 写入。禁止 `innerHTML`、`outerHTML`、`insertAdjacentHTML`、`document.write`、字符串拼 HTML。`el()` 显式忽略 `html` 属性。
3. **内联 SVG 图标**：统一走 `components.icon(name, size)`，不得引入图标字体或外链。
4. **格式化**：数值、时间戳、Hex、地址、64 位值、状态标签统一走 `format.js`，视图不得自造不一致格式。
5. **主题**：颜色只允许来自 `--godesk-*` / `--el-*` 变量或 `currentColor`。禁止硬编码十六进制颜色（图标 SVG 内的品牌色除外）。
6. **类名前缀**：全部 CSS 类使用 `el-` 前缀。新增视图私有类也必须是 `el-<view>-...`，并在完成时报告给 CSS 收口。
7. **状态双通道**：健康/质量/控制/报文结果必须同时有语义色 + 图标/形状 + 中文文本（通过 `healthBadge`/`qualityBadge`/`controlBadge`/`resultBadge`）。
8. **禁止左侧竖条**：`3px` 圆角强调色左侧竖条**只允许**出现在左侧主导航 `.el-nav-item.is-active::before`。卡片、表格行、标签页、检查器一律禁止 `border-left`、`box-shadow: inset ... left` 或 `::before` 竖条模拟。
9. **可访问性**：原生按钮/输入/表格优先；图标按钮必须有 `aria-label`；焦点环 `2px solid var(--godesk-focus)` + `2px` 偏移；状态不单靠颜色；模态内焦点约束、Escape 关闭并归还焦点。
10. **减少动效/强制色**：`@media (prefers-reduced-motion: reduce)` 关闭动画；`@media (forced-colors: active)` 使用系统色并保留焦点/选中。
11. **视口与容器**：`#app { container: app / inline-size; }`；视图只按 `#app` 内联宽度响应，不直接依赖 `window.innerWidth`。
12. **无控制台报错**：不得有未捕获异常、未处理 Promise、404 资源、缺失模块。静默失败只允许用于 `localStorage` 不可用等显式场景。
13. **注释**：复杂机制（Mock 状态机、Modbus 译码、布局回流）使用简洁中文注释说明“为什么”，不复述代码。

---

## 3. 壳层、路由与视图契约

### 3.1 路由表

| `route.name` | hash | 视图标题 | 视图模块 |
| --- | --- | --- | --- |
| `overview` | `#/overview` | 运行概览 | `views/overview.js` |
| `devices` | `#/devices` | 设备管理 | `views/devices.js` |
| `templates` | `#/templates` | 设备模板 | `views/templates.js` |
| `rules` | `#/rules` | 规则编排 | `views/rules.js` |
| `data` | `#/data` | 数据管理 | `views/data.js` |
| `forwarding` | `#/forwarding` | 数据转发 | `views/forwarding.js` |
| `slave` | `#/slave` | 从站映射 | `views/slave.js` |
| `diagnostics` | `#/diagnostics` | 通信诊断 | `views/diagnostics.js` |
| `settings` | `#/settings` | 系统设置 | `views/settings.js` |

- 未知路由重定向 `#/overview`。
- 路由 query 使用 `URLSearchParams` 解析为普通对象（字符串值）。
- 深链：
  - `#/devices?channel=ch_rs485_1&device=dev_meter_01&tab=points&addr=plc&quality=all&q=`
  - `#/diagnostics?channel=ch_rs485_1&result=timeout`
  - `#/data?tab=history&device=dev_meter_01&point=pt_voltage_a`
  - `#/templates?id=tpl_power_meter&tab=points`
  - `#/rules?tab=scripts`
- 视图内部选中切换不触发重挂载：调用 `ctx.setQuery(patch)`，仅 `history.replaceState` 更新 URL。

### 3.2 视图模块签名

```js
export function mount(root, ctx, route) {
  // root: #view 容器（HTMLElement）
  // ctx: 见 3.3
  // route: { name, query, raw }
  // 返回句柄
  return { destroy() {}, beforeLeave() {}, focusSearch() {} };
}
```

- `mount` 同步创建 DOM；异步数据加载期间先渲染 `loadingState()` 骨架。
- `destroy()` 必须清理全部定时器、事件监听、`dataClient.on` 订阅、`ResizeObserver`。
- `beforeLeave()` 仅用于有未保存输入的视图（本阶段无强拦截，可省略）。
- 视图根节点：`<div class="el-view" data-view="<name>">`，首行是 `.el-view-toolbar`，其中 `<h1 class="el-view-title" data-testid="view-title">中文标题</h1>`。

### 3.3 `ctx` 接口

```js
{
  dataClient,                     // DataClient 实例（见 §4）
  route,                          // { name, query, raw }
  navigate(hash, { replace } = {}), // 写入 location.hash；跨视图
  setQuery(patch, { replace = true } = {}), // 仅更新当前 hash 的 query，不重挂载
  toast(message, opts),           // components.toast
  confirm(options),               // components.confirmDialog → Promise<boolean>
  openDraftDrawer(tab),           // tab: 'issues' | 'diff' | 'history'
  refreshShell(),                 // 刷新顶部状态栏/导航角标/全局横幅
  getBreakpoint(),                // 'sm' | 'md' | 'lg' | 'xl'（按 #app 宽度）
  onLayout(handler),              // handler(bp)；返回取消订阅函数
  setScenario(id),                // 切换 Mock 场景
}
```

断点定义（`#app` 内联宽度）：`sm < 600`、`md 600–959`、`lg 960–1159`、`xl >= 1160`。

### 3.4 壳层 DOM 与必备 testid

```text
#app.el-app
  header.el-topbar
    .el-topbar-left
      button.el-nav-toggle[data-testid=nav-toggle]
      .el-brand (icon + “EdgeLink” + “边缘采集工作台”)
      button.el-service-pill[data-testid=service-pill]        ● 运行中 · v0.1-mock
      .el-runtime-meta[data-testid=runtime-meta]              gw-edge-01 · Rev #12
      .el-metrics[data-testid=metrics-summary]                RSS / 队列 / 告警
    .el-topbar-right
      select.el-scenario-select[data-testid=scenario-select]
      button.el-draft-pill[data-testid=draft-pill]
      .el-topbar-actions (校验 / 发布 / 历史)                  [data-testid=topbar-validate|topbar-publish|topbar-history]
      button[data-testid=theme-button]
      button[data-testid=topbar-more] (窄容器收纳)
  .el-shell
    nav.el-nav[data-testid=nav] (分组 + 9 项；每项 data-testid=nav-<name>)
    main.el-main
      .el-banners[data-testid=banners]
      section#view (挂载视图)
  (全局抽屉 / 模态 / toast host 挂 body)
```

- 顶部状态栏高度 `42px`；`< 600px` 隐藏 brand 副标题、runtime-meta、metrics 与顶部动作按钮（收进 `topbar-more` 菜单），保留状态灯、草稿胶囊、场景选择与主题按钮。
- `< 960px` 导航转为左侧滑出抽屉（scrim + Escape + 焦点归还）；`>= 960px` 常驻 `200px`。
- 导航角标：设备=异常设备数（danger）、模板=模板数、规则=启用规则数、数据=未恢复故障数（danger）、转发=异常目标提示（warning dot）、诊断=抓包中/异常帧提示、从站=监听状态。
- 草稿胶囊状态：同步 `配置已同步 · Rev #N`（neutral/success）；脏 `草稿未发布 · N 项变更`（warning，点击开抽屉）；冲突 `草稿冲突 · 需合并`（danger）。
- 全局横幅（按优先级）：核心离线（danger，`banner-core-offline`）、409 冲突（warning，`banner-conflict`）、存储降级（danger/warning，`banner-storage`）。横幅含明确动作按钮。

### 3.5 全局草稿抽屉（app.js 实现）

- 右侧滑出，宽 `min(560px, 100%)`，`data-testid=draft-drawer`，三个 Tab：
  - `issues`（变更与校验）：校验按钮、错误/警告列表、受影响通道热更新影响面、丢弃草稿。
  - `diff`（Diff 对比）：按实体分组的变更摘要与字段级前后值。
  - `history`（版本历史）：版本时间线（active/superseded/failed）、查看快照、回滚、发布备注历史；底部提供 **“模拟外部发布（409）”** 原型按钮（`drawer-conflict-simulate`）。
- 必备 testid：`drawer-close`、`drawer-tab-issues|diff|history`、`drawer-validate`、`drawer-publish`、`drawer-discard`、`publish-comment`、`publish-confirm`、`revision-row`、`revision-rollback`、`rollback-confirm`、`drawer-merge-conflict`、`drawer-discard-conflict`。
- 发布：点击后打开确认模态，输入备注（可空）→ 确认；成功后 Revision 递增、草稿转同步、抽屉显示应用摘要。
- 回滚确认文案必须包含：“回滚将生成新版本 #N 恢复目标配置，历史采集数据与已执行的物理设备动作不会被回滚。”
- 409 冲突：`drawer-conflict-simulate` 使 active Revision 前进而草稿 base 落后；横幅出现；发布返回 409；合并（保留本地变更并 rebase）或丢弃（草稿刷新到 active）后横幅消失。

---

## 4. DataClient 契约

### 4.1 门面与错误

```js
import { dataClient, WorkbenchError } from "./services/data-client.js";
dataClient.on(event, handler); // → unsubscribe
```

- 适配器选择：URL `?adapter=http` 时使用 `http-adapter.js` 骨架，否则默认 `mock-adapter.js`。
- 所有方法返回 `Promise`；失败抛出：

```js
new WorkbenchError({
  code: "REVISION_CONFLICT",
  message: "草稿基于旧版本编辑",
  details: [...],
  status: 409,
})
```

- 事件：`tick`（约 1s）、`frame`（新报文）、`scenario`、`draft`、`health`、`control`。`dataClient.on` 返回取消订阅函数。
- Mock 方法延迟 10–60ms，模拟异步；`core_offline` 下变更类请求抛 `CORE_OFFLINE`(503)，读取返回最后已知快照。

### 4.2 域方法清单

```text
system.getHealth() -> HealthView
system.getMetrics() -> MetricsView
system.getSettings() -> SettingsView
system.updateSettings(patch) -> { ok }            // 写入草稿 system 字段
system.controlService(action) -> { status }       // start|stop|restart|retry
system.setScenario(id) -> { scenario }
system.getScenario() -> string
system.simulateBaselineConflict() -> { active_revision }
system.getLogTail(lines) -> [{ ts, level, message }]

config.getActive() -> ConfigBundle
config.getDraft() -> ConfigBundle
config.getStatus() -> DraftStatus
config.saveDraft(edits) -> DraftStatus            // edits: [{ path, value }]；path 为点分路径
config.updateDraft(path, value) -> DraftStatus
config.discardDraft() -> DraftStatus
config.validateDraft() -> ValidationResult
config.diffDraft() -> DiffResult
config.publishDraft(comment) -> PublishResult
config.listRevisions() -> { active_revision, items: RevisionSummary[] }
config.getRevision(revision) -> RevisionDetail
config.rollbackRevision(revision) -> PublishResult
config.exportBundle(redact = true) -> { json, redacted }
config.importBundle(textOrObject) -> { summary } // 导入到草稿，不直接生效
config.resolveConflict(mode) -> DraftStatus      // 'merge' | 'discard'

devices.getTopologySnapshot() -> TopologySnapshot
devices.getChannelDetail(channelId) -> ChannelView
devices.getDeviceDetail(deviceId) -> DeviceView
devices.getDevicePoints(deviceId, filter) -> PointView[]
devices.triggerProbe(deviceId) -> { accepted, health }
devices.executeControl({ deviceId, controlTemplateId, params }) -> ControlView
devices.getControlStatus(execId) -> ControlView

templates.listTemplates() -> TemplateSummary[]
templates.getTemplate(id, version) -> TemplateView
templates.createTemplate(payload) -> { id, version }
templates.duplicateTemplate(id, version, nextVersion) -> { id, version }
templates.importTemplate(text) -> { id, version }
templates.saveTemplate(template) -> DraftStatus    // 写回草稿 templates 路径
templates.validateTemplate(template) -> ValidationResult
templates.decodePreview(hex, rule) -> DecodePreview

diagnostics.listFrames(filter) -> FrameView[]
diagnostics.sendManualTx(req) -> { tx: FrameView, rx: FrameView, noRetry: true }
diagnostics.startCapture({ maxDurationSec, maxSizeMb }) -> CaptureStatus
diagnostics.stopCapture() -> CaptureStatus
diagnostics.getCaptureStatus() -> CaptureStatus
diagnostics.getChannelStats() -> ChannelStats[]
diagnostics.clearFrames() -> { cleared }

rules.listRules(filter) -> RuleView[]
rules.updateRule(id, patch) -> DraftStatus
rules.listScripts(filter) -> ScriptView[]

data.getSnapshot(filter) -> PointView[]
data.queryHistory({ deviceId, pointId, startMs, endMs, limit, cursor }) -> HistoryResult
data.listFaults(filter) -> FaultView[]
data.listControlAudits(filter) -> ControlView[]
data.getControlAudit(execId) -> ControlView
data.getStorageQuota() -> StorageQuota

forwarding.listTargets() -> ForwardTargetView[]
forwarding.getTarget(id) -> ForwardTargetView
forwarding.reconnect(id) -> { status }
forwarding.clearQueue(id) -> { queue }
forwarding.getQueueSamples(id) -> QueueSample[]
forwarding.updateTarget(id, patch) -> DraftStatus

slave.getConfig() -> SlaveView
slave.updateConfig(patch) -> DraftStatus
slave.validateMappings(mappings) -> ValidationResult
slave.loadValidationDemo() -> DraftStatus          // 向草稿注入一组重叠/未绑定映射，供演示
```

### 4.3 关键 ViewModel 形状

时间为 Unix ms 数值；ISO 仅用于 `exported_at`。

```js
HealthView = {
  status: "ok"|"degraded"|"offline"|"stopped",
  version: "0.1.0-mock", node_id: "gw-edge-01", active_revision: 12,
  uptime_sec, rss_mb, queue_depth, unresolved_faults,
  storage_degraded: bool, history_degraded: bool,
  disk_free_mb, disk_total_mb, api_addr: "127.0.0.1:8080",
}

MetricsView = {
  tx_per_sec, avg_latency_ms, timeouts_total, crc_errors_total,
  rss_mb, sqlite_mb, disk_free_mb, disk_total_mb,
  queue_backlog, queue_bytes, unresolved_faults,
  point_quality_counts: { good, init, bad_comm, invalid, stale, paused },
  device_health_counts: { online, degraded, offline, probing, disabled },
  channel_online: { online, total, serial, network },
  forward_ok: { ok, total }, forward_backlog,
  trend: [{ ts, tx_per_sec, errors, avg_latency_ms }], // 最近 60 点
}

PointView = {
  key: "dev_meter_01.pt_voltage_a",
  device_id, device_name, point_id, name,
  task_id, task_name, task_mode: "periodic"|"conditional"|"event",
  address: 0, data_type: "uint16", byte_order: "ABCD", bit_offset: null,
  scale: 0.1, offset: 0, formula: "", unit: "V",
  min_valid, max_valid, stale_after_ms, history: { policy, deadband?, min_interval_ms? },
  raw, raw_str, value, value_str, quality: "good"|"init"|"bad_comm"|"invalid"|"stale"|"paused",
  sampled_at, last_good_value, last_good_str, last_good_at,
  is_64bit: bool, is_virtual: bool, depends_on: [], expression: "",
}

DeviceSummary = {
  id, name, channel_id, channel_name, slave_id, template_id, template_version,
  health: "online"|"degraded"|"offline"|"probing"|"disabled",
  fail_count, point_count, bad_point_count, success_rate, last_success_at, last_error,
}

ChannelView = {
  id, name, enabled, mode: "rtu"|"tcp"|"rtu_over_tcp"|"rtu_over_udp",
  serial, network, timing,
  status: "idle"|"polling"|"backoff"|"disabled",
  status_detail, device_count, online_count, success_rate, p95_ms, last_error,
  stats: { total, ok, timeout, crc_err, exception, io_err, min_ms, avg_ms, p95_ms },
  devices: [DeviceSummary],
}

DeviceView = {
  id, name, enabled, channel_id, channel_name, channel_mode, slave_id,
  template_id, template_version, health, fail_count, last_success_at,
  success_rate, last_error, overrides: { task_intervals_ms: {}, params: {} },
  points: [PointView],
  tasks: [{
    id, name, mode, function_code, start_address, quantity,
    interval_ms, effective_interval_ms, enabled, priority,
    last_duration_ms, last_status: "ok"|"timeout"|"paused"|"idle", last_run_at,
  }],
  controls: [{
    id, name, description,
    params: [{ name, type, required, min?, max?, default? }],
    preconditions: [{ point, point_name, op, value, require_good_quality,
                      satisfied, actual, quality }],
    steps: [{ id, type: "modbus_write"|"delay"|"read_back"|"check_point", summary }],
    cleanup_steps: [],
  }],
}

FrameView = {
  seq, ts, direction: "tx"|"rx",
  channel_id, channel_name, mode,
  device_id, device_name, slave_id,
  source: "poll"|"control"|"manual"|"probe",
  fc: 3, hex: "01 03 00 00 00 18 45 C0",
  duration_ms, result: "ok"|"timeout"|"crc_err"|"exception"|"io_err",
  error_msg,
}

FaultView = {
  id, ts_ms, entity_type: "channel"|"device"|"task"|"storage"|"forward",
  entity_id, entity_name, event_type, severity: "info"|"warn"|"error"|"critical",
  message, resolved_at,
}

ControlView = {
  exec_id, idempotency_key, source: "api"|"mqtt:fwd_cloud_mqtt"|"modbus_slave"|"rule:..."|"lua:...",
  device_id, device_name, control_template_id, control_name,
  params, status: "accepted"|"running"|"succeeded"|"failed"|"unknown_timeout"|"rejected",
  error_code, error_message,
  steps: [{ step_id, type, status, started_at, finished_at, raw_tx_hex, raw_rx_hex, error }],
  cleanup_error, created_at, finished_at,
}

ForwardTargetView = {
  id, name, enabled, type: "mqtt"|"http"|"tcp_custom"|"udp_custom",
  status: "connected"|"reconnecting"|"error"|"disabled",
  trigger: { mode: "periodic"|"on_change", interval_ms },
  points: [], format, transform_script_id,
  ack: { label: "QoS 1 · PUBACK", reliable: true, detail },
  queue: { depth, bytes, max_items, max_bytes, sent_total, failed_total, evicted_total },
  last_error, last_sent_at, connection: {...}, samples: [{ ts, msg_id, bytes, preview, status }],
}

SlaveView = {
  enabled, listen_addr, unit_id, status_base_address, quality_base_address,
  mappings: [{
    id, register_type: "coil"|"discrete"|"holding"|"input", address,
    reg_count, data_type, byte_order, access: "ro"|"wo"|"rw",
    source_point, scale, offset, control_binding, status_register, quality_register,
  }],
  conflicts: [{ a, b, range, message }],
}

StorageQuota = {
  history_used_mb, history_max_mb, queue_used_mb, queue_max_mb,
  disk_free_mb, disk_total_mb, retention_days, history_degraded,
  sqlite_mb, wal_window_ms: 1000, tables: [{ name, rows, mb }],
}

DraftStatus = {
  dirty, changed_count, changed_paths, base_revision, active_revision,
  conflict, updated_at, last_validated_at,
}

ValidationResult = {
  valid, errors: [{ code, path, message, entity_id? }],
  warnings: [{ code, path, message, entity_id? }], checked_at,
}

DiffResult = {
  changed_paths,
  groups: [{ module, entity_id, entity_name, change: "added"|"removed"|"modified",
             fields: [{ path, label, before, after }] }],
  channels_affected: [{ id, name, reason }],
  channels_unaffected: [{ id, name }],
  summary: { added, removed, modified, hot_restart_channels },
}

PublishResult = {
  revision, status: "active", comment, published_at,
  apply_summary: { restarted_channels: [], updated_entities: [], skipped: [] },
}
```

`ConfigBundle` 与 `contracts/config-model.md` §3 一致（`schema_version`、`revision`、`system`、`channels`、`templates`、`devices`、`rules`、`scripts`、`forward_targets`、`modbus_slave`）。草稿同样携带 `base_revision` 之外的完整配置；`revision` 字段在草稿中表示 base revision。

### 4.4 场景矩阵（`mock-seed.js`）

| 场景 | 关键状态 |
| --- | --- |
| `normal` | 4 通道（RTU×2 + TCP + RTU over TCP）、6 设备（5 online + 1 degraded）、4 模板、约 148 物理测点 + 虚拟点、120+ 实时值跳动、报文流持续生成；2 条未恢复故障；转发 3/4 正常，MES TCP 重连中积压 2300；控制审计含 1 条 `unknown_timeout` |
| `comm_faults` | `dev_meter_02` 连续超时进入 `offline` 并 5s 探测；同通道 `dev_meter_01` 正常；`dev_temp_01` 条件任务暂停，测点 `paused` 且保留 `LastGoodValue`；`dev_meter_01.pt_voltage_b` 越界 `invalid`；出现 CRC 错/超时/异常响应帧；控制审计最新一条 `unknown_timeout`；未恢复故障 4 条 |
| `core_offline` | health `offline`，核心 API 不可达；顶部离线横幅；所有变更请求抛 `CORE_OFFLINE`；实时刷新暂停，保留最后静态拓扑与测点；重试按钮可用但演示仍失败 |
| `storage_degraded` | `storage_degraded=true`、磁盘剩余 12MB、历史写入暂停；存储横幅；控制/写报文返回 `503 STORAGE_UNAVAILABLE`；历史配额接近上限 |
| `empty` | 0 通道、0 设备、0 模板、0 规则、0 脚本、0 转发目标、从站关闭、0 报文、0 故障；各页面显示空状态与快捷新建入口 |

- 种子数据必须覆盖全部 10 种 `data_type`、4 种 `byte_order`、4 种寄存器类型、3 种任务模式、4 种历史策略、4 种转发协议与全部控制状态。
- 至少存在一个 `uint64` 测点（`pt_energy_total`），`value_str` 为精确十进制字符串，界面显示 64 位保护标记；不得经 float 转换。
- 报文 Hex 必须能被 `format.parseModbusFrame()` 正确解析（CRC 有效的帧 CRC 必须真实有效）。

---

## 5. `format.js` 导出契约

纯函数模块，无 DOM 依赖（`document` 仅可用于下载辅助的可选函数）。所有导出：

```js
// 数值/单位
fmtNumber(value, digits = 0)          // 千分位、NaN → "—"
fmtInt(value)                         // 整数千分位；字符串大整数原样分组
fmtFloat(value, digits = 2)
fmtValue(value)                       // number/boolean/string/null → 展示文本
fmtValueStr(value, valueStr)          // 64 位优先 valueStr
fmtBytes(bytes)                       // "34.2 MB"（1024 进制，1 位小数）
fmtPercent(value, digits = 1)         // "98.6%"
fmtLatency(ms)                        // "12 ms" / "1.2 s"
fmtDuration(ms)                       // "3s" / "2m 14s" / "1h 04m"
fmtUptime(seconds)                    // "3d 4h 12m"
fmtTime(ts, withMs = true)            // "22:10:05.421"
fmtDateTime(ts)                       // "2026-11-30 22:10:05"
fmtRelative(ts)                       // "3 秒前" / "2 分钟前"

// Hex / Modbus
fmtHex(bytesOrArrayOrString)          // "01 03 00 00 00 0A"（大写、空格）
parseHex(text)                        // Uint8Array | null（非法返回 null）
crc16Modbus(bytes)                    // number
parseModbusFrame(bytesOrHex, mode)    // DecodedFrame（见下）
fcName(fc)                            // "03 读保持寄存器"
exceptionName(code)                   // "02 Illegal Data Address · 非法数据地址"
modeLabel(mode)                       // RTU / TCP / R.TCP / R.UDP
modeShortLabel(mode)
directionLabel(dir)                   // "TX ▶" / "◀ RX"
resultLabel(result)
registerTypeLabel(type)
accessLabel(access)
taskModeLabel(mode)
qualityLabel(q)
healthLabel(h)
controlStatusLabel(s)
severityLabel(s)

// 地址
formatAddress(offset, mode = "offset", registerType = "holding") // "0" / "40001"
parseAddress(text, registerType = "holding")                     // → offset | null
addressRangeLabel(start, quantity, mode, registerType)

// 解码
decodeRegisterData({ hex, dataType, byteOrder, scale = 1, offset = 0,
                     bitOffset = null, formula = "", minValid, maxValid, unit }) ->
  { ok, bytes, rawValue, rawStr, engValue, engStr, error, is64Bit, outOfRange }

// 依赖图
topoSortVirtualPoints(nodes)          // nodes: [{ id, depends_on }] → { order, cycle: [] }

// 其他
maskSecret(value)                     // "" → ""，否则 "***"
deepClone(value)                      // structuredClone 优先
sameJSON(a, b)
```

`DecodedFrame` 形状：

```js
{
  ok: true,
  mode: "rtu"|"tcp"|"rtu_over_tcp"|"rtu_over_udp",
  kind: "request"|"response"|"exception",
  slaveId, functionCode, fcLabel,
  startAddress, quantity, byteCount,
  mbap: { transactionId, protocolId, length, unitId } | null,
  pduHex, payloadHex,
  crc: { present, computed, received, ok } | null,
  exception: { code, label } | null,
  error: "" | "帧长度不足" | ...,
}
```

---

## 6. `components.js` 导出契约

安全 DOM 原语；所有字符串参数一律 `textContent`。必须实现下列导出（签名可带默认值，但语义不得偏离）：

```js
el(tag, attrs = {}, ...children)      // attrs: class/text/title/role/id/type/value/
                                      // disabled/checked/selected/min/max/step/name/href/
                                      // ariaLabel/ariaPressed/ariaExpanded/ariaLive/
                                      // data{}/on{}/props{}/style{}；忽略 html
icon(name, size = 16)                 // 内联 SVG，Lucide 风格；ICON_NAMES 导出
button(label, opts = {})              // variant primary|secondary|ghost|danger,
                                      // icon, iconOnly, size sm, disabled, onClick,
                                      // title, ariaLabel, testId, pressed
iconButton(name, label, onClick, opts = {})
setBusy(button, busy)

badge(text, tone = "neutral", opts = {}) // success|warning|danger|info|neutral|disabled|accent
dot(tone)
healthBadge(health)
qualityBadge(quality)
controlBadge(status)
resultBadge(result)
severityBadge(severity)
directionBadge(direction)
serviceBadge(status)

tabs(items, activeId, onChange, opts = {}) // items: {id,label,badge?,icon?,testId?}
toolbar(...children)
toolbarGroup(label?, ...children)
spacer()
searchInput({ value, placeholder, onInput, testId })
segmented(options, value, onChange, opts = {}) // options: {value,label,icon?,title?}
select(opts)                          // { options, value, onChange, testId, ... }
input(opts)                           // { value,type,onInput,onChange,min,max,step,mono,... }
textarea(opts)
field(label, control, opts = {})      // { hint, error, required, htmlFor, testId }
formGrid(...children)
checkbox(label, checked, onChange, opts = {})
toggle(checked, onChange, opts = {})  // role=switch
kvList(pairs, opts = {})              // [{ label, value, mono?, tone?, title? }]
section(title, children, opts = {})   // { actions, description, testId, className }
table(opts)                           // 见下
statTile(opts)                        // { label,value,unit,sub,tone,icon,bar,testId }
progressBar(opts)                     // { value,max,tone,label,showValue,testId }
rangeBar(opts)                        // { start,quantity,max,marks,height,testId }
emptyState(opts)                      // { icon,title,description,actions,testId }
loadingState(text = "加载中…")
errorState(error, onRetry)
toast(message, opts = {})             // { tone,title,duration,action,testId }
openModal(opts)                       // { title,description,content,actions,width,tone,
                                      //   testId,initialFocus,closeOnScrim } → {close}
confirmDialog(opts)                   // Promise<boolean>
slideOver(opts)                       // → { element, close, setContent }
menuButton(opts)                      // { label,icon,items,testId,variant,size,align }
trendChart(opts)                      // → { element, update(data), destroy() }
sparkline(values, opts = {})
codeBlock(text, opts = {})            // { title, copyable, maxHeight }
jsonBlock(value, opts = {})
hexBlock(hex, opts = {})
astTree(node, opts = {})
helpTip(text, label)
banner(opts)                          // { tone,title,message,actions,testId,icon }
copyText(text)                        // Promise<boolean>；成功 toast
```

### 6.1 `table(opts)` 细节

```js
{
  columns: [{
    key, label, width, align, mono, className,
    render(row, index) -> string|Node, title(row) -> string,
  }],
  rows,
  rowKey(row) -> string,
  selectedKey,
  onRowClick(row, index),
  dense: bool,
  stickyHeader: bool,
  empty: string|Node,
  ariaLabel,
  testId,
  rowTestId(row) -> string,
  rowClass(row) -> string,
}
```

- 返回 `div.el-table-wrap[role=region][tabindex=0] > table.el-table`；窄屏局部横向滚动。
- 可点击行：`tabindex=0`、`Enter`/`Space` 触发；`aria-selected`。
- 字符串单元格走 `textContent`；数字列右对齐并加 `tabular-nums`。

### 6.2 `trendChart(opts)` 细节

```js
{
  series: [{ id, label, color?, values: number[] }],
  labels: string[],
  height: 170,
  yFormat: fn,
  xFormat: fn,
  ariaLabel,
  testId,
}
```

- 原生 SVG（viewBox 自适应），至少 1 条面积渐变 + 折线；悬停显示竖向准星、数据点与浮标（时间 + 各系列精确值）；支持键盘左右键移动游标。
- `update(data)` 重绘；`element` 为容器；`destroy()` 移除监听。

### 6.3 `slideOver` 与全局抽屉

- `slideOver` 用于视图内非模态检查器/详情（设备属性、报文译码等），默认右侧，带 scrim 可选；`Escape` 关闭并归还焦点。
- 全局草稿抽屉由 `app.js` 使用同一视觉类 `.el-drawer` 构建，但逻辑独立。

---

## 7. CSS 设计系统契约

### 7.1 令牌

- `style.css` 必须完整声明 `goDesk/frontend/src/styles/theme.css` 的浅/深令牌、5 套强调色（`blue`/`iris`/`teal`/`amber`/`rose`）与 `forced-colors` 回退，并派生 `--el-*` 语义变量（密度、状态底、图表色、层级）。
- 字体族固定 `--godesk-font-ui` / `--godesk-font-mono`；所有数值/时间/Hex/地址使用等宽字体与 `font-variant-numeric: tabular-nums`。
- 字号：12/16、13/18（500）、14/20、15–16/22、24–28/32（KPI）。使用 rem（16px 根字号）。
- 控件高度：紧凑 30–32px、标准 34–36px；`@media (pointer: coarse)` 提升至 44px。表格紧凑行 32px、标准 36–40px。
- 圆角：控件 6px、浮层 8px、模态 10–12px。1px 发丝边框 `--godesk-divider` / `--godesk-border`。
- 禁止大面积渐变、彩色卡片底、巨型 Banner、过多嵌套卡片。

### 7.2 必备类名

壳层：`.el-app`、`.el-topbar`、`.el-topbar-left/right`、`.el-brand`、`.el-service-pill`、`.el-runtime-meta`、`.el-metrics`、`.el-scenario-select`、`.el-draft-pill`、`.el-topbar-actions`、`.el-nav-toggle`、`.el-shell`、`.el-nav`、`.el-nav-group`、`.el-nav-title`、`.el-nav-item`、`.el-nav-item.is-active`（唯一允许的 3px 竖条）、`.el-nav-badge`、`.el-main`、`.el-banners`、`.el-banner`、`.el-view`、`.el-view-toolbar`、`.el-view-title`、`.el-content`。

通用：`.el-btn`（`--primary`/`--secondary`/`--ghost`/`--danger`/`--sm`/`--icon`）、`.el-input`、`.el-select`、`.el-textarea`、`.el-check`、`.el-toggle`、`.el-segmented`、`.el-seg`、`.el-badge`（tone 修饰）、`.el-dot`、`.el-chip`、`.el-mono`、`.el-num`、`.el-muted`、`.el-divider`、`.el-hstack`、`.el-vstack`、`.el-wrap`、`.el-spacer`、`.el-truncate`、`.el-scroll-x`、`.el-sr-only`、`.el-icon`。

布局：`.el-panel`、`.el-panel-head`、`.el-panel-title`、`.el-panel-body`、`.el-section`、`.el-grid-2`、`.el-grid-3`、`.el-split`、`.el-kpi-strip`、`.el-kpi`、`.el-kpi-label`、`.el-kpi-value`、`.el-kpi-sub`、`.el-kpi-bar`、`.el-toolbar`、`.el-toolbar-group`、`.el-search`、`.el-tabs`、`.el-tab`、`.el-tab.is-active`（下划线强调）、`.el-table-wrap`、`.el-table`、`.el-table--dense`、`.el-table--sticky`、`.el-kv`、`.el-kv-row`、`.el-field`、`.el-field-label`、`.el-field-hint`、`.el-field-error`、`.el-form-grid`、`.el-progress`、`.el-range`、`.el-empty`、`.el-state`、`.el-spinner`、`.el-code`、`.el-json`、`.el-hex`、`.el-chart`、`.el-chart-tooltip`、`.el-chart-legend`、`.el-ast`、`.el-ast-node`。

浮层：`.el-drawer`、`.el-drawer-scrim`、`.el-drawer-panel`、`.el-drawer-head`、`.el-drawer-tabs`、`.el-drawer-body`、`.el-drawer-foot`、`.el-modal`（native dialog）、`.el-modal-panel`、`.el-modal-head/body/foot`、`.el-menu`、`.el-menu-item`、`.el-toasts`、`.el-toast`。

视图布局骨架（基础样式必须实现，视图复用）：
`.el-three`（三栏 grid）、`.el-pane-tree`、`.el-pane-main`、`.el-pane-inspector`、`.el-device-back`（窄屏返回）、`.el-two-pane`、`.el-pane-aside`、`.el-diag-layout`、`.el-diag-main`、`.el-diag-side`、`.el-settings-layout`、`.el-settings-nav`、`.el-settings-content`、`.el-dashboard-grid`、`.el-dashboard-span-2`、`.el-device-tree`、`.el-tree-search`、`.el-tree-group`、`.el-tree-channel`、`.el-tree-device`、`.el-inspector-head`、`.el-inspector-body`、`.el-tabpanel`、`.el-toolbar-row`。

视图专用（由视图实现时追加，CSS 收口补齐）：
`.el-tree-*`、`.el-device-*`、`.el-template-*`、`.el-diag-*`、`.el-frame-*`、`.el-rule-*`、`.el-data-*`、`.el-forward-*`、`.el-slave-*`、`.el-settings-*`。

### 7.3 容器断点行为

| `#app` 宽度 | 壳层 | 设备管理 | 通用 |
| --- | --- | --- | --- |
| `< 600px` | 导航抽屉；顶部精简；工具栏 flex-wrap/更多菜单 | 顺序钻取：树 ↔ 工作区，检查器全屏浮层，显式「返回」 | 单列；表格局部横向滚动；隐藏次要列 |
| `600–959px` | 导航抽屉（可常驻切换） | 双栏 220px + 1fr；检查器滑出 | 2 列指标；表单单列 |
| `960–1159px` | 导航常驻 200px | 双栏；检查器可切换 | 完整表格/并排表单 |
| `>= 1160px` | 导航常驻 | 三栏 232px + 1fr + 300–340px | 多栏概览 |

- 320px 回流：任何工具栏不得撑破容器；表格由 `.el-table-wrap` 横向滚动；文本可换行。
- 200% 文本缩放：使用 rem 字号，允许换行与增高，不裁切关键动作。
- `@container app (max-width: 599px)` 等容器查询驱动视图内部重排；JS 仅辅助设置 `data-pane`/抽屉开合。

### 7.4 视觉纪律

- 页面背景 `--godesk-canvas`，主工作区 `--godesk-surface`，工具栏 `--godesk-subtle`，侧栏 `--godesk-panel`，浮层 `--godesk-raised`。
- 表格/面板避免圆角过大；使用 1px 边框与紧凑内边距（8/12px）。
- 选中行用整项 `--godesk-selected` 底色，不得用左侧竖条。
- 强调色只用于主按钮、激活导航、选中、焦点、关键曲线；语义色只用于状态。
- KPI 数值 24–28px 等宽；单位/说明 12px muted。
- 空状态紧凑：图标 + 标题 + 一句说明 + 最多两个动作，不占满整屏。

---

## 8. 各视图必须覆盖的交互与 testid

> 所有视图都必须处理 `normal` / `comm_faults` / `core_offline` / `storage_degraded` / `empty` 五种数据形态；空态、离线和降级不得抛错或白屏。

### 8.1 `overview`
- 6 格 KPI（通道、设备健康、测点质量、通信事务、转发积压、资源预算），`data-testid="kpi-strip"`。
- 通道负载矩阵表 `channel-load-table`，行可跳转设备/诊断。
- SVG 趋势图 `trend-chart`，3 个指标切换，悬停准星与精确值。
- 未恢复故障流 `fault-list`；控制审计 `control-audit-list`（`unknown_timeout` 高亮）；转发队列 `forward-queue-list`。
- `empty` 显示引导卡片 `overview-empty`。

### 8.2 `devices`（严格三栏）
- 左树 `device-tree`：搜索/全部·异常筛选/新建菜单；通道节点 `tree-channel-<id>`；设备节点 `tree-device-<id>`；状态、从站徽章、异常红点。
- 中区 `device-workspace`：通道视图含设备表 `channel-device-table`、启停（写草稿）、添加设备、前往诊断；设备视图含头部 `device-header`、探测 `probe-button`、Tabs `device-tab-points|tasks|control`。
- 测点表 `point-table`：搜索、任务/质量过滤 `quality-filter`、地址制式切换 `addr-mode`（0-based ↔ PLC，首点 `pt_voltage_a` 为 `40001`）、冻结；行 `point-row-<key>`；显示值/单位、Raw、质量、采集时间、LastGoodValue/At（非 good 高亮）、64 位标记。
- 任务表 `task-table`：覆盖周期编辑写草稿。
- 控制面：前置条件实时满足/阻塞、参数表单、`control-submit`，状态推进与步骤明细 `control-exec-status`。
- 右检查器 `point-inspector`：通道属性（`inspector-read-timeout` 可编辑写草稿）、设备属性、测点解码链与 LastGood；`unknown_timeout` 时不自动重试警示。窄屏 `inspector-close`/`back-to-tree`。
- 选中状态切换不得丢失中区滚动/筛选。

### 8.3 `templates`
- 左列表 `template-list`、`template-item-<id>`；搜索、导入、新建、复制升版、参考设备数。
- 右 6 Tab `template-tab-overview|tasks|points|virtual|control|script`。
- 任务寄存器区间条 `task-range-bar`（重叠/越界提示）。
- 测点编辑表 `point-editor-table`；Hex 解码测试器 `hex-tester-input`/`hex-tester-preview`（输入 `08 9D`、uint16/ABCD/scale 0.1 → `220.5`），展示 4 种字序结果。
- 虚拟点 `vpoint-table` + 依赖环检测 `vpoint-cycle-status`（拓扑排序）。
- 控制模板：参数、前置条件、步骤、清理步骤。
- JSON 预览/导出/导入 `template-json`、`template-validate`、`template-export`。

### 8.4 `diagnostics`
- 控制条：暂停 `diag-pause`、自动滚屏 `diag-autoscroll`、清空 `diag-clear`、过滤 `diag-channel-filter`/`diag-result-filter`、环形容量提示。
- 报文表 `frame-table`：seq、时间、TX/RX、通道/模式、设备(Slave)、来源、FC、Hex、耗时、结果；异常行语义底色。
- 选中帧译码 `frame-decoder`（MBAP / RTU / CRC / FC / 异常码）。
- 通道统计 `diag-stats`。
- 手动发送 `manual-tx-form`：通道→模式自动、`manual-slave` 严格 1–247 并拦截 0、`manual-fc`、地址、数量/数据；写功能码显示 `manual-write-warning` 与 `NoRetry` 审计警示，二次确认 `manual-confirm` 后发送；结果帧插入流。
- 抓包 `capture-toggle`/`capture-progress`：≤300s、≤10MB、倒计时、导出过滤报文。
- `empty`/`core_offline` 下显示对应状态。

### 8.5 `rules`
- Tab `rule-tab-json|scripts`；列表 `rule-list`/`rule-row`、脚本 `script-list`；详情 `rule-detail` 含 AST 可视化 `rule-ast` 与动作；Lua 沙箱限额（200ms/64/32/10/s + 内存软约束说明）与触发/丢弃计数；启用开关写草稿；筛选/搜索。

### 8.6 `data`
- 4 Tab `data-tab-snapshot|history|faults|audit`；SQLite 配额条 `storage-quota`。
- 实时快照 `snapshot-table`（质量过滤、搜索、64 位 `value_str`）。
- 历史查询 `history-form` + SVG 曲线 `history-chart` + 游标表格。
- 故障 `fault-table`（entity_type/unresolved 过滤）。
- 审计 `audit-table` + 详情 `audit-detail`（步骤 TX/RX、`cleanup_error`）。

### 8.7 `forwarding`
- 目标列表 `forward-list`、`forward-row-<id>`；协议图标、状态、触发、ACK 语义、积压条。
- 详情 `forward-detail`：连接参数（密码/Token 脱敏 `***`）、绑定测点、格式、重连 `forward-reconnect`、清空队列 `forward-clear`、积压样例。

### 8.8 `slave`
- 总开关 `slave-enable`、监听配置 `slave-config`、安全提示（5020 / 网络隔离）。
- 四区映射表 `slave-mapping-table` + 类型筛选 `slave-type-filter`；区间、权限、源测点/控制绑定/状态寄存器（0–4 含义）与质量寄存器。
- 重叠/未绑定校验高亮 `slave-overlap-alert`；`slave-demo-validation` 向草稿注入演示错误。

### 8.9 `settings`
- 左锚点 `settings-nav`；右侧区块：服务与宿主（`service-start|stop|restart`、日志尾部、API 边界）、节点与存储配额（写草稿）、配置导入导出（`export-config`、`export-redact`、`import-config`/`import-json`、版本回滚入口）、外观与 Mock（主题、5 强调色 `accent-<id>`、场景切换）。
- 服务启停模拟更新顶部状态胶囊。

---

## 9. 自测与验收契约

1. **静态检查** `node tests/static-check.cjs`：
   - 所有 `.js` 以 ES Module 解析通过（`node --check` + `--input-type=module` 或等价）；
   - `index.html` 引用的相对资源全部存在；
   - 全仓库无 `http://`/`https://` 外链资源（文档与注释除外；SVG `xmlns` 除外）；
   - 无 `innerHTML`/`insertAdjacentHTML`/`document.write`；
   - 字体与许可证存在；manifest 解析成功。
2. **插件校验**：`../Extension-Host/bin/ext validate .` 与 `--strict` 均退出码 0。
3. **Playwright e2e** `NODE_PATH=<playwright> node tests/e2e.cjs`：
   - 内建零依赖静态服务器（仅 `http`/`fs`），不依赖外部 CDN；
   - 控制台 `error`、`pageerror`、失败请求（4xx/5xx 本地资源）均为 0；
   - 视口 `1440×900`、`960×720`、`640×720`、`360×780`，浅/深主题；
   - 9 路由可达且标题正确；设备三栏联动；模板 Hex 解码 `220.5`；诊断 `slave_id=0` 拦截与写功能码二次确认；草稿→校验→Diff→发布→回滚闭环（Revision 12→13→14）；409 冲突合并；5 场景切换与空/离线/降级状态；
   - 320px 宽度 + 200% 根字号下无页面级横向滚动；
   - 截图输出至 `tests/screenshots/`（不进入插件包亦可）。
4. **人工视觉复核**：截图检查信息密度、边框、等宽数字、导航竖条唯一性、无空白巨卡。

---

## 10. 完成定义（DoD）

- 上述文件全部实现，无占位 `TODO`（`http-adapter.js` 骨架中的“预留”注释除外）。
- 9 个路由与 5 个场景在 4 个视口、明暗主题下零控制台错误。
- 草稿/校验/Diff/发布/回滚、409 合并、手动写报文护栏、从站重叠校验等交互真实可操作。
- 无 CDN、无构建步骤、无第三方运行时依赖；本地字体与许可证随包。
- `ext validate` 与 `--strict` 通过；Playwright 验收通过；截图证据留存。
