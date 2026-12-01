# EdgeLink 工作台 第一阶段实现报告

- 生成时间：2026-12-01
- 工作区：`/home/wangjian/projects/ext-edgelink`
- 分支：`main`（`879bc18 Initial commit`，当前交付内容尚未纳入提交）
- 运行时：Node `v24.16.0`，Playwright `1.65.1`（由 `tests/pw.cjs` 按本机 Chromium revision 解析）
- 文档性质：本报告只记录本次真实执行的命令、退出码与可复现结果；未执行或未覆盖的内容在“已知限制”中单列，不推断为通过。

---

## 1. 交付范围

### 1.1 九个路由

| # | route | hash | 页面标题 | 视图模块 | 交付深度 |
| --- | --- | --- | --- | --- | --- |
| 1 | `overview` | `#/overview` | 运行概览 | `web/views/overview.js` | 完整交互 |
| 2 | `devices` | `#/devices` | 设备管理 | `web/views/devices.js` | 完整交互 |
| 3 | `templates` | `#/templates` | 设备模板 | `web/views/templates.js` | 完整交互 |
| 4 | `diagnostics` | `#/diagnostics` | 通信诊断 | `web/views/diagnostics.js` | 完整交互 |
| 5 | `rules` | `#/rules` | 规则编排 | `web/views/rules.js` | IA + 基础交互原型 |
| 6 | `data` | `#/data` | 数据管理 | `web/views/data.js` | IA + 基础交互原型 |
| 7 | `forwarding` | `#/forwarding` | 数据转发 | `web/views/forwarding.js` | IA + 基础交互原型 |
| 8 | `slave` | `#/slave` | 从站映射 | `web/views/slave.js` | IA + 基础交互原型 |
| 9 | `settings` | `#/settings` | 系统设置 | `web/views/settings.js` | IA + 基础交互原型 |

未知路由回退 `#/overview`；视图内选中切换使用 `ctx.setQuery()`，不重挂载。

### 1.2 四个完整交互视图

- **运行概览**：6 格 KPI、通道负载矩阵、吞吐/耗时趋势、未恢复故障、近期控制审计；tick/health 事件按 1.1s 合并刷新，保留滚动与焦点。
- **设备管理（严格三栏）**：通道/设备树 + 设备工作区（测点/任务/控制 Tab）+ 非模态属性检查器；测点 tick 单元格增量更新；`comm_faults` 下展示离线、`paused` 与 `LastGoodValue`。
- **设备模板**：左侧模板/版本库 + 右侧 6 个页签（概览/任务/测点/虚拟点/控制/脚本）；Hex `08 9D` 在 `uint16 · ABCD · ×0.1` 下预览 `220.5`；虚拟点环检测、区间条。
- **通信诊断**：实时报文流 + 译码、暂停/恢复、通道统计、手动发送（从站地址 0 拦截、FC06 写警示与二次确认）、抓包启停与本地 Blob 导出。

### 1.3 五个 IA 视图

`rules`（JSON 规则 + Lua 脚本列表/详情）、`data`（SQLite 配额、实时快照、历史查询、故障与控制审计）、`forwarding`（目标列表 + 连接/绑定/队列/时序详情）、`slave`（Modbus TCP Server 配置、映射表、冲突检视、地址空间）、`settings`（服务与宿主、节点与存储、导入导出、外观与模拟场景）。均具备真实数据读取、筛选、页签与草稿写入路径。

### 1.4 全局壳层

- 42px 顶部服务状态栏：品牌、服务胶囊、节点/Revision/RSS/队列/告警元信息、模拟场景下拉、配置状态胶囊、校验/发布/历史、主题菜单。
- 200px 左侧分组导航（9 项，含角标）；窄容器下折叠为抽屉。
- 全局横幅：核心离线、存储降级、草稿冲突；按优先级折叠。
- 全局草稿抽屉：校验、Diff、版本历史、发布、回滚、409 冲突合并。
- Hash 路由、挂载令牌防异步竞态、`ResizeObserver` 容器断点（sm/md/lg/xl）。

### 1.5 草稿闭环与五场景

- 草稿闭环：`read_timeout_ms 500 → 750` 产生草稿 → 校验 → Diff（含 `channels` 分组）→ 发布生成 Rev #13 → 回滚生成 Rev #14 → 值恢复 500；另外验证 409 基线冲突（草稿基于 Rev #12、运行态推进到 Rev #13）后的“合并保留本地变更”。
- 五场景：`normal`、`comm_faults`、`core_offline`、`storage_degraded`、`empty`。通过顶部“模拟场景”切换器零配置切换，覆盖离线只读、存储 503、空态引导、故障隔离与 `unknown_timeout` 审计。

---

## 2. 架构

### 2.1 分层

```text
index.html / theme.js          主题首帧脚本 + 本地字体
        │
app.js                         壳层：路由、导航、横幅、草稿抽屉、断点
        │
views/*.js                     9 个视图；只依赖 dataClient 与 ctx
        │
services/data-client.js        唯一数据门面：域方法、Promise、统一 WorkbenchError、事件
        │
        ├── services/mock-adapter.js  ← 第一阶段默认适配器（验收/演示）
        │        └── services/mock-seed.js   config/service/runtime 三段种子
        └── services/http-adapter.js  ← 预留 REST/SSE 骨架（非验收路径）
```

### 2.2 DataClient

`web/services/data-client.js` 是视图层唯一数据源：

- 适配器选择在模块初始化时完成：`location.search` 含 `?adapter=http` 时用 HTTP 适配器，否则用 Mock；导入阶段不发起任何网络请求。
- 域方法统一返回 Promise；失败统一抛出 `WorkbenchError({ code, message, details, status })`。
- 域与顶层对象均 `Object.freeze`；未实现的方法返回 `NOT_IMPLEMENTED`（501），不静默伪造。
- 域清单：`system`、`config`、`devices`、`templates`、`diagnostics`、`data`、`forwarding`、`slave`、`rules`。
- 事件：`tick / frame / scenario / draft / health / control`，`on()` 返回取消订阅函数。
- 配置写路径：`config.updateDraft / validateDraft / diffDraft / publishDraft / listRevisions / rollbackRevision / resolveConflict / importBundle`。

### 2.3 Mock 适配器（明确：不是服务端契约）

`web/services/mock-adapter.js` + `mock-seed.js`：

- 以固定种子 LCG 生成 `config / service / runtime` 三段状态；除“当前时间”外可复现。
- 每秒推进运行态：测点、任务、转发队列、控制步骤、报文帧、抓包与指标。
- 内置草稿引擎：点分路径编辑、全量校验、Diff、发布、回滚、409 基线冲突与合并。
- 所有方法模拟 10–60ms 延迟并返回深拷贝；64 位测点同时提供 `value_str` 精确十进制字符串。
- **边界声明**：Mock 的字段形状、错误码与延迟仅用于第一阶段界面验收和演示，**不构成 EdgeLink Core / Lua BFF 的服务端接口契约**。真实契约需在后续对接时以 `../EdgeLink/docs/contracts/api.md` 为准重新确认。

### 2.4 视图契约

每个 `web/views/*.js` 导出同步 `mount(root, ctx, route)`，返回句柄：

```js
export function mount(root, ctx, route) {
  return { destroy() {}, beforeLeave() {}, focusSearch() {} };
}
```

- 视图根节点为 `.el-view[data-view]`，`.el-view-toolbar` 内包含 `[data-testid="view-title"]`。
- `ctx` 提供：`dataClient`、`route`、`navigate`、`setQuery`、`toast`、`confirm`、`openDraftDrawer`、`refreshShell`、`getBreakpoint`、`onLayout`、`setScenario`。
- `destroy()` 清理定时器、事件监听、`dataClient.on` 订阅、`ResizeObserver`。
- 断点按 `#app` 容器宽度计算：`sm < 600`、`md 600–959`、`lg 960–1159`、`xl >= 1160`。

### 2.5 HTTP 适配器骨架

`web/services/http-adapter.js` 以 `../EdgeLink/docs/contracts/api.md` 为参考，统一挂在 `/api/v1` 下；导入时不发请求，尚未对应契约端点的能力明确抛 `NOT_IMPLEMENTED(501)`，不臆造服务端行为。该路径**未纳入第一阶段验收**。

---

## 3. 文件清单

### 3.1 插件与页面

| 文件 | 行数/规模 | 说明 |
| --- | --- | --- |
| `manifest.json` | 45 行 | 插件清单；id `de.jianwang.edgelink`，版本 0.1.0，`web` + `lua` 双入口 |
| `lua/init.lua` | 27 行 | 第一阶段占位：仅生命周期日志与只读 `/health` |
| `web/index.html` | 86 行 | 首帧零闪烁主题脚本、本地字体与样式、`app.js` |
| `web/theme.js` | 326 行 | GoDesk 同源主题/强调色同步 |
| `web/format.js` | 1775 行 | 数值/字节/地址/Hex/CRC/Modbus 解析/寄存器解码/虚拟点拓扑排序等纯函数 |
| `web/components.js` | 3566 行 | 安全 DOM 原语、表格、徽章、抽屉、弹窗、SVG 趋势图等 |
| `web/app.js` | 3090 行 | 壳层、路由、横幅、草稿抽屉、断点 |
| `web/style.css` | 10134 行 | GoDesk Token + `el-*` 组件样式 |
| `web/icon.svg` | - | 插件图标 |
| `web/fonts/` | 113 个文件 | 本地 Figtree / Noto Sans SC / JetBrains Mono + 许可证 |

### 3.2 服务层

| 文件 | 行数 | 说明 |
| --- | --- | --- |
| `web/services/data-client.js` | 279 | 统一门面与错误归一 |
| `web/services/mock-adapter.js` | 5954 | Mock 领域实现、草稿/发布/冲突/实时流 |
| `web/services/mock-seed.js` | 4146 | 五场景种子数据与构造 |
| `web/services/http-adapter.js` | 468 | 预留 REST/SSE 骨架 |

### 3.3 视图

| 文件 | 行数 | 文件 | 行数 |
| --- | --- | --- | --- |
| `web/views/overview.js` | 1572 | `web/views/rules.js` | 2562 |
| `web/views/devices.js` | 4420 | `web/views/data.js` | 3506 |
| `web/views/templates.js` | 4977 | `web/views/forwarding.js` | 2382 |
| `web/views/diagnostics.js` | 3307 | `web/views/slave.js` | 2651 |
| `web/views/settings.js` | 2678 | | |

### 3.4 测试与文档

- `tests/pw.cjs`（212 行）：Playwright 解析、零依赖静态服务器、诊断采集。
- `tests/static-check.cjs`（268 行）：静态自测。
- `tests/e2e.cjs`（约 1225 行）：A–J 端到端验收，输出 `tests/reports/e2e.json` 与 `tests/screenshots/e2e-*.png`。
- `tests/verify-core.cjs`（约 679 行）：四核心视图补充验收，输出 `tests/reports/core-verify.json`。
- `tests/final-shots.cjs`：9 路由 × 明/暗视觉回归与最终截图（18/18），输出 `tests/reports/final-visual.json`。
- `tests/scenario-matrix.cjs`：5 场景 × 9 路由加载矩阵（45/45），输出 `tests/reports/scenario-matrix.json`。
- `tests/_independent-verify.cjs`、`tests/_audit-functional.cjs`、`tests/_fix-verify.cjs`、`tests/_audit-merge-ui.cjs`：独立审计、对抗功能、修复回归与 409 三方合并回归脚本。
- `tests/reports/`、`tests/screenshots/`：运行产物（`.gitignore` 已排除）。
- `docs/ui-design-spec.md`：UI/UX 设计规范与第一阶段规划。
- `docs/p1-engineering-contract.md`：工程实现契约（路由、DataClient、组件、CSS、验收）。
- `docs/p1-implementation-report.md`：本报告。
- `README.md`：项目简介与快速开始。

---

## 4. 如何本地预览

### 4.1 Python 静态服务器（最简单）

```bash
cd /home/wangjian/projects/ext-edgelink
python3 -m http.server 8080 --directory web
# 打开 http://127.0.0.1:8080/index.html#/overview
```

或：

```bash
cd /home/wangjian/projects/ext-edgelink/web
python3 -m http.server 8080
```

注意：必须通过 HTTP 打开（`file://` 下 ES Module 与字体加载会受浏览器同源策略限制）。切换数据适配器可访问 `.../index.html?adapter=http#/overview`，但 HTTP 适配器目前为骨架，尚无真实后端。

本次已验证：`python3 -m http.server` 返回 `200`，页面资源可正常加载。

### 4.2 Extension Host

```bash
# 方式一：直接运行当前目录（安装、启用并启动）
/home/wangjian/projects/Extension-Host/bin/ext run /home/wangjian/projects/ext-edgelink --data-dir /home/wangjian/projects/ext-edgelink/ext-data

# 方式二：先打包再安装
/home/wangjian/projects/Extension-Host/bin/ext pack /home/wangjian/projects/ext-edgelink -o /home/wangjian/projects/ext-edgelink/dist/de.jianwang.edgelink-0.1.0.zip
/home/wangjian/projects/Extension-Host/bin/ext run /home/wangjian/projects/ext-edgelink/dist/de.jianwang.edgelink-0.1.0.zip

# 校验
/home/wangjian/projects/Extension-Host/bin/ext validate /home/wangjian/projects/ext-edgelink
/home/wangjian/projects/Extension-Host/bin/ext validate --strict /home/wangjian/projects/ext-edgelink
```

`ext serve` / `ext run` 默认监听 `127.0.0.1:5001`，管理页为 `http://127.0.0.1:5001/host/`。`ext dev` 可安装当前项目并在保存后自动更新。

---

## 5. 真实测试结果

所有命令均在 `/home/wangjian/projects/ext-edgelink` 下执行，结果取自本次运行输出。

### 5.1 命令与退出码

| # | 命令 | 退出码 | 摘要 |
| --- | --- | --- | --- |
| 1 | `node tests/static-check.cjs` | **0** | `static-check 通过：10 项检查全部成功。` |
| 2 | `../Extension-Host/bin/ext validate .` | **0** | `OK: manifest, entries and package paths are valid`；files: 435（随测试产物增减） |
| 3 | `../Extension-Host/bin/ext validate --strict .` | **0** | 同上，strict 模式通过；files: 435 |
| 4 | `node tests/e2e.cjs` | **0** | `e2e: 126/126 passed, 0 failed`，耗时约 37s |
| 5 | `node tests/verify-core.cjs` | **0** | `core-verify: 132/132 passed, 0 failed` |
| 6 | `node tests/final-shots.cjs` | **0** | 9 路由 × 明/暗 = 18 次页面加载，18/18 通过；console error 0、pageerror 0、失败请求 0、4xx/5xx 0、外部请求 0、页面级横向溢出 0 |
| 7 | `node tests/scenario-matrix.cjs` | **0** | 5 场景 × 9 路由 = 45 次加载，45/45 通过；横幅状态、标题、零错误、零横向溢出 |
| 8 | `../Extension-Host/bin/ext run . --listen 127.0.0.1:5011` 与 `ext run dist/de.jianwang.edgelink-0.1.0.zip --listen 127.0.0.1:5012`（临时数据目录） | **0** | 目录与 ZIP 两种形态均安装/启用/启动成功；插件页 `HTTP 200` 且标题为 EdgeLink 工作台；Lua `/api/health` 返回 `HTTP 200 {"mock":true,"ok":true,"phase":1}` |

`e2e` 覆盖分组：A 启动、B 九路由、C 设备三栏、D 模板解码、E 诊断护栏、F 草稿闭环、G 409 冲突、H 五场景、I 主题/视口/抽屉/200% 字号、J 静态与计算样式护栏。

说明：`ext validate` 的 `files` 计数会随工作区内生成的截图与测试报告增减，不代表插件必需文件数量。

### 5.2 最终截图

已生成到 `tests/screenshots/`：

- `final-overview.png`、`final-devices.png`、`final-templates.png`、`final-rules.png`、`final-data.png`、`final-forwarding.png`、`final-slave.png`、`final-diagnostics.png`、`final-settings.png`
- 同名额外的深色版本：`final-<route>-dark.png`（共 9 张）

均由仓库内 `tests/final-shots.cjs` 生成，均为 `normal` 场景、`1440×900`、默认 Mock 适配器；浅色为任务要求的 `final-<route>.png`，深色为同脚本生成。抽样查看 `final-overview.png` 与 `final-devices-dark.png`，页面内容与明暗样式正常。

### 5.3 覆盖矩阵

符号：`✓` 本次真实执行并通过；`—` 本次未单独覆盖。

#### 路由 × 视口 × 主题（`normal` 场景）

| 路由 | 1440×900 浅 | 1440×900 深 | 960×720 浅 | 640×720 浅 | 360×780 浅 | 320×780 @200% |
| --- | --- | --- | --- | --- | --- | --- |
| overview | ✓ e2e + final | ✓ final | ✓ | ✓ | ✓ | ✓ |
| devices | ✓ e2e + final | ✓ final | ✓ | ✓ | ✓ | ✓ |
| templates | ✓ e2e + final | ✓ final | ✓ | ✓ | ✓ | ✓ |
| rules | ✓ e2e + final | ✓ final | ✓ | ✓ | ✓ | ✓ |
| data | ✓ e2e + final | ✓ final | ✓ | ✓ | ✓ | ✓ |
| forwarding | ✓ e2e + final | ✓ final | ✓ | ✓ | ✓ | ✓ |
| slave | ✓ e2e + final | ✓ final | ✓ | ✓ | ✓ | ✓ |
| diagnostics | ✓ e2e + final | ✓ final | ✓ | ✓ | ✓ | ✓ |
| settings | ✓ e2e + final | ✓ final | ✓ | ✓ | ✓ | ✓ |

说明：`e2e` 的 `I.viewport.*` 覆盖四个视口 × 九路由；`I.font200.*` 覆盖 320×780 + 200% 根字号 × 九路由；`tests/final-shots.cjs` 覆盖九路由 × 明/暗（18/18），因此九路由深色均有可复跑的仓库内验证。

#### 场景 × 路由

`tests/scenario-matrix.cjs` 已对 **5 场景 × 9 路由 = 45 个组合**逐一加载，验证标题、零 console/pageerror、零失败请求、零外部请求、零页面级横向溢出，并校验全局离线/存储降级横幅只在对应场景出现。深度业务断言在以下代表路由上执行：

| 场景 | 加载矩阵 | 深度断言证据 |
| --- | --- | --- |
| `normal` | 全部 9 个 ✓ | `B.route.*`、`I.viewport.*`、`final-*.png`、草稿闭环 F |
| `empty` | 全部 9 个 ✓ | `H.empty.*`（空态标记可见）、`_audit-functional` empty 逐页 CTA |
| `comm_faults` | 全部 9 个 ✓ | overview、devices、data：故障/角标/`unknown_timeout`/离线与 `paused` |
| `core_offline` | 全部 9 个 ✓ | overview、devices：离线横幅/胶囊/最后已知 KPI/探测禁用/发布失败 |
| `storage_degraded` | 全部 9 个 ✓ | overview、data、devices：存储横幅/配额 245.2/历史暂停/控制 503 |

结论边界：45 个组合的**加载与全局状态**已全部断言；`storage_degraded` 下控制 503 等深度行为只在代表页面触发，未在九路由逐一构造业务操作。

### 5.4 关键技术验收点

- 九路由标题与 `data-testid` 关键元素全部可见。
- 设备 `comm_faults`：`dev_meter_02` 离线、34 个异常测点、`paused` 与 `LastGoodValue` 保留。
- 模板 Hex：`08 9D` → `uint16 · ABCD · Raw 2205 · 工程值 220.5`。
- 诊断手动发送：从站地址 0 被拦截且发送按钮禁用；FC06 显示 NoRetry 写警示；确认后新增 `manual` 帧。
- 草稿闭环：Rev #12 → 发布 #13 → 回滚 #14；`read_timeout` 500 → 750 → 500；409 冲突合并保留草稿。
- 响应式：四视口与 320px + 200% 根字号下页面级横向滚动均为 `0px`；`≥960px` 设备双栏、`640px` 双栏与检查器抽屉不溢出。
- 静态护栏：`web/**/*.js` 无 `innerHTML / outerHTML / insertAdjacentHTML / document.write`；全应用唯一 3px 左侧强调竖条仅用于激活导航。

### 5.5 独立审计与修复回归

在 e2e 基线之外，另执行了独立审计（规范、安全/无障碍、视觉截图、功能对抗四方向），确认 16 项问题（5 major + 11 minor/nit），并完成保守修复。修复后重新执行：

| 命令 | 结果 |
| --- | --- |
| `node tests/_independent-verify.cjs` | 84/84 通过，覆盖 9 路由 × 明暗 × 两视口、草稿闭环、409、五场景、三栏、Hex、手动护栏、320+200% 与静态竖条 |
| `node tests/_audit-functional.cjs` | 38/38 通过；含校验错误阻断/丢弃/409 两分支/前置条件拒绝/503/脱敏导出/导入/抓包/游标/重连/清空/重叠演示/服务启停/empty 交互/5×9 场景扫描 |
| `node tests/_fix-verify.cjs` | 16/16 通过；专测本轮修复（错误跳转、焦点约束、强调色可达、质量列、三方合并、历史 Diff、在途控制提示、指标链接、ARIA、原型污染、配额布局、窄屏裁切） |
| `node tests/_audit-merge-ui.cjs` | 409 合并后外部 `history_retention_days=8` 保留、本地 `read_timeout=750` 保留、`changed_paths` 仅本地一项 |

本轮修复的关键项：

1. **409 合并语义**：`mock-adapter._resolveConflict('merge')` 改为三方合并（旧 active 为 base、草稿为 local、新 active 为 remote），不再把外部已发布字段反向写回；实测合并后发布保留外部字段。
2. **校验错误可定位**：抽屉中的错误/警告项改为按钮，按路径跳转到设备/模板/规则/转发/从站/设置并在视图挂载后滚动聚焦对应字段。
3. **设备测点表可读性**：1440 三栏下默认显示质量、最后有效值列；Raw/采集时间按容器宽度收起；数值 font 实测为 JetBrains Mono + tabular-nums。
4. **窄屏可达性**：360px 与 320px+200% 下 5 个强调色全部可见；顶栏与诊断摘要不再裁切。
5. **焦点与 ARIA**：带 scrim 的 `slideOver`、移动导航抽屉均约束 Tab；Tab 与 tabpanel 建立 `aria-controls`/`aria-labelledby`；导入 JSON 文本框补充可访问名称。
6. **导入安全**：`importBundle`/`saveDraft` 整包分支剔除 `__proto__ / constructor / prototype`，阻止草稿对象原型污染。

---

## 6. 已知限制与风险

1. **数据全部来自 Mock**：第一阶段没有真实 EdgeLink Core 后端；`http-adapter.js` 仅为骨架，未联通任何真实端点，HTTP 适配器路径未验收。Mock 的字段与错误码不是服务端契约。
2. **场景深度不完整**：已由 `tests/scenario-matrix.cjs` 完成 5 场景 × 9 路由的加载矩阵（45/45：标题、横幅、零错误、零页面级横向溢出），但“每个场景 × 每个路由”的深度业务断言仍非全量；例如 `storage_degraded` 的控制 503 只在代表性页面断言，未在全部九路由逐一触发。
3. **深色主题回归已固化**：`tests/final-shots.cjs` 覆盖 9 路由 × 明/暗并输出 `final-*.png`（18/18 通过）；`tests/e2e.cjs` 内置主题块仍只切换 `overview`，两者互补。
4. **Playwright 解析依赖本机环境**：`tests/pw.cjs` 维护了若干硬编码候选路径（npx 缓存、同机其他项目）。换机或 Playwright/Chromium 版本变化时需要调整，测试不具备跨机器可移植性。
5. **截图证据被 `.gitignore` 排除**：`tests/screenshots/`、`tests/reports/` 不入库；协作者需本地重跑才能得到证据。
6. **未做自动化可访问性（a11y）与兼容性审计**：未运行 axe/屏幕阅读器测试，未在 Firefox/WebKit 或真实移动设备上验证；本次仅使用 Chromium。
7. **性能未量化**：高密度表格、报文流与 120+ 测点只在 Mock 数据量下运行，未做真实数据规模下的长时压测与内存/CPU 曲线。
8. **Lua 入口为占位**：`lua/init.lua` 只提供生命周期日志与 `/health`，不包含采集、调度或控制逻辑。本轮已额外执行 `ext run`：插件安装/启用/启动成功，Web 入口 HTTP 200，Lua `/health` HTTP 200；但**未覆盖升级、卸载、重启恢复**等完整生命周期，也没有真实采集/控制逻辑可验证。
9. **未提交**：当前交付文件在 `git status` 中均为未跟踪（`??`），尚未 commit/push；`dist/` 内 ZIP 为历史产物，需重新打包以包含最新文件。

---

## 7. 后续对接建议

1. **先冻结后端契约**：以 EdgeLink Core 的实际 OpenAPI/事件流为准补充 `docs/p1-engineering-contract.md` 的 ViewModel 与错误码，再实现 `http-adapter.js`，避免把 Mock 形状误当契约。
2. **适配器切换与回退**：为 HTTP 适配器增加超时、重试、SSE 断线重连与 Mock 回退开关；在设置页展示当前适配器与连接健康度。
3. **扩展 e2e 主题块**：`tests/final-shots.cjs` 已固化九路由 × 明/暗回归；可进一步把 `tests/e2e.cjs` 的内置主题块从 `overview` 扩展到九路由，减少两套脚本的重复。
4. **深化场景矩阵**：`tests/scenario-matrix.cjs` 已覆盖 5×9 加载、横幅与零错误；后续可为每个组合补充只读禁用、空态 CTA、503/409 等深度业务断言。
5. **完善 Lua BFF**：在 `lua/init.lua` 中实现健康检查、配置代理与 SSE/WebSocket 转发，替代前端直连 Core；随后执行 `ext run`、安装、启停、升级与卸载的端到端验证。
6. **可访问性与兼容性**：引入 axe-core 自动检查，补充键盘遍历与焦点管理测试，并在 Chromium/Firefox/WebKit 上跑同一套 e2e。
7. **性能基线**：在真实或放大的数据集（千级测点、持续报文流）下记录首屏时间、长任务、内存增长与表格滚动帧率。
8. **提交与发布流程**：将 `web/`、`lua/`、`manifest.json`、`tests/`、`docs/`、`README.md` 纳入版本控制；CI 中串行执行 `static-check` → `ext validate --strict` → `e2e` → `verify-core`，并归档报告与截图产物。

---

## 8. UI 精修（P1 UI Polish）

- 规格：`docs/p1-ui-polish-spec.md`（T0 → P0 → P1 → P2）
- 实施方式：T0 由协调者先完成；P0–P2 按 3 个隔离副本并行实现（表格与诊断 / 概览与状态 / 壳层与响应式），合并时按 1→2→3 应用补丁并手工拼接 `style.css` 的三个独立分区；未执行 `git commit`、未打包 `dist/`。
- 约束：未新增依赖/CDN/构建步骤；未修改 Mock 数据形状、`dataClient` 接口与路由；基线 671 个 `data-testid` 全部保留（逐项字符串比对 671/671）。

### 8.1 前置 T0：测试工具可移植性（完成）

- `tests/pw.cjs`：
  - `resolvePlaywright()` 现在只在 `hasInstalledChromium(revision)` 为真时返回候选；全部不匹配时抛出包含「已安装 revision、候选路径、所需 revision、解决命令」的清晰错误，不再返回必然 launch 失败的 fallback。
  - 新增 `launchChromium(playwright, opts)`：优先 `opts.executablePath`，其次环境变量 `PW_CHROMIUM_EXECUTABLE`，否则交给 Playwright 解析。
  - 设置 `PW_CHROMIUM_EXECUTABLE` 时允许使用 revision 不匹配的 Playwright（显式浏览器覆盖），未设置时仍严格匹配。
- 全部 14 个测试脚本（含 `smoke-foundation.cjs`）改用 `launchChromium`；`smoke-foundation.cjs` 删除重复的 Playwright 解析块，复用 `tests/pw.cjs`。
- `README.md` 测试节补充 `PW_CHROMIUM_EXECUTABLE` 用法与失败提示说明。
- 验证：`PW_CHROMIUM_EXECUTABLE=.../chrome-headless-shell node tests/final-shots.cjs` 直接通过（18/18）；空 `PLAYWRIGHT_BROWSERS_PATH` 下 `resolvePlaywright()` 按预期抛出清晰错误。

### 8.2 条目状态

| 条目 | 状态 | 实施要点与验收核对 |
| --- | --- | --- |
| P0-1 表格列截断 | **完成** | `table()` 新增 `priority`（1/2/3）并输出 `th/td[data-priority]`；`.el-table-wrap` 建立 `el-table` 容器查询，<899px 隐藏 p3、<700px 隐藏 p2，p1 永不隐藏；规则 ID/名称合并为双行单元格（名称主文本 + 12px muted mono ID）；设备表收缩列宽、模板 p3、任务 p2、取消 940px 固定表宽。1440 devices 无截断/无表格横向滚动（scrollWidth=clientWidth=678），rules 可见「规则/动作类型/条件摘要/cooldown_ms/启用」，条件摘要省略号 + 完整 `title`；960 页面级溢出 0。隐藏列信息在检查器/规则详情/采集任务页签可见（设备检查器补充「任务 N 项」）。 |
| P0-2 概览中区比例 | **完成** | ≥1160px 中区 `minmax(560px,1.45fr) minmax(360px,1fr)`（实测 560/364）；更窄维持单列。矩阵首列加宽，通道名单行完整，ID/端口/串口参数第二行 12px muted mono；1440 下 4 条种子通道名称与 ID 均未截断。 |
| P0-3 数值列右对齐 | **完成** | data 工程值/Raw/持续时长，diagnostics 序号/耗时，overview 设备/成功率/P95，devices 任务/连续失败/成功率/当前值/Raw，forwarding 当前值，slave 状态/质量寄存器均 `align:"right"`，表头同步 `data-align="end"`；`.el-num` 带 tabular-nums；单位小一号 muted 紧跟数值。DOM 断言 7 组全部通过。 |
| P0-4 最后有效值/时间 | **完成** | `data.js#lastGoodCell` 与 `devices.js` 测点表改为纵向两行同左对齐（值正文 mono + 时间 12px muted mono）；质量 good 且值相等时整格 muted（仍显示）；非 good 保留 warning/danger 色 + 图标，绝不以 0 替代。1440 行高一致；comm_faults 抽查 invalid/init/bad_comm 均正确（如 B 相电压 268.5V invalid 时保留 220.4V 最后有效值）。 |
| P0-5 危险按钮 | **完成** | forwarding「清空队列」、settings「停止服务」改 `el-btn--danger-ghost`；实心 danger 仅确认弹窗最终确认。设置页运行中禁用「启动」、已停止禁用「停止/重启」，均带 `title` 原因；取消 primary。全局排查另将 diagnostics「停止抓包」、templates 控制模板「删除」改为 danger-ghost。首屏最强元素不再是危险按钮，e2e 相关流程通过。 |
| P1-1 概览 KPI | **完成** | 分式改为大字号分子 + 同行小号 muted `/分母` 无空格；说明 `line-clamp:2` + 完整 `title`；6 卡等高（110px），进度条 `margin-top:auto` 贴底（距底 9px）。 |
| P1-2 故障/审计压缩 | **完成** | 行内边距 `8px 12px`，ID/时间/来源 12px mono muted，正文 13px；普通故障 64px、普通审计 56px；unknown_timeout 行保留警示底/图标/完整文案（行高 125px 属“警示文本不截断”的刻意例外）。 |
| P1-3 诊断降噪 | **完成** | ok 行改为 muted 小圆点（保留 `title/aria-label` “成功”），异常行保留徽章 + 语义底色；TX 用 `--godesk-info`、RX 默认前景；Hex 单元格恢复 table-cell 基线、加宽并保留完整帧 title；5 个筛选「全部」标签改为全部通道/设备/方向/结果/功能码（option value 不变）。normal 首屏 92 个 ok 行 0 徽章、2 个异常行均保留徽章。 |
| P1-4 徽章节制 | **完成** | forwarding 左卡仅保留连接状态 1 个语义徽章，协议/策略/ACK 合并为一行 muted；slave 映射表寄存器类型合并为「保持寄存器 (03)」等，holding/FC03/ro 进 title，64 位/测点/控制降级 muted，冲突原因合并；rules 四类动作图标改为 filter/zap/sparkles/play 可区分（tone 不变）。 |
| P1-5 工具栏不换行 | **完成** | devices 搜索 flex:1 + 筛选图标开关 + 新建图标菜单同行，placeholder 缩短且完整可见；templates 新建模板 + 导入/复制升版图标按钮同行。1440/960 左栏头部均单行。 |
| P1-6 表单间距 | **完成** | templates 信息表→模板名称表单 16px；`.el-form-grid` gap 16px、label→input 6px、input→help 4px（实测）。 |
| P1-7 趋势图参考线 | **完成** | 网格线 `color-mix(in srgb, var(--godesk-fg) 8%, transparent)`；左侧 3 个 Y 刻度（min/mid/max，11px mono muted），动态左留白 32–92px；十字准星/浮标仍复用同一 pad。 |
| P2-1 核心离线冻结态 | **完成** | 页面级重复横幅降级为页头小状态：overview「已冻结 + 最后已知时间」并保留 `overview-core-offline`/`overview-storage-degraded`；templates「已冻结·模板只读」保留 `template-offline-notice`；data/rules/slave 的页级离线提示移除，改由页头状态标签承载（`data-offline-notice`、`slave-core-offline` testId 保留在标签上）。devices 保留面板级离线上下文提示（`channel/device/control-core-offline-notice`，非页面级重复横幅）；settings 保留服务卡片内解释文本。全局横幅唯一；`.is-stale` 下 KPI/表格数值 opacity .65、折线/面积 grayscale(1) 且同指标停止实时追加。 |
| P2-2 空状态 | **完成** | empty 场景引导卡片工作区居中、max-width 720px、上下留白 clamp(20,5vh,56)；3 步引导（通道→模板→设备实例）显示完成态与计数，主 CTA 指向第一个未完成步骤；empty testId 全保留。 |
| P2-3 960 顶栏单行 | **完成** | 容器 <1100px 场景下拉视觉隐藏（`scenario-select` DOM/testId 保留）并把场景项加入「更多」菜单；校验/发布/历史仅图标（新增 aria-label，title 保留）。960×720 overview/devices/templates/rules 顶栏均 42px、溢出 0；菜单切换场景实测成功。 |
| P2-4 窄屏概览 | **完成** | <600px KPI `repeat(2,minmax(0,1fr))` 并隐藏次要说明，390×844 实测 KPI 总高 248px（29.4% 屏高 <60%）；场景下拉收进「更多」菜单，品牌/服务胶囊优先。 |
| P2-5 检查器紧凑表单 | **完成** | 检查器容器查询 ≥300px 时 `minmax(0,1fr) 120px`（实测 141/120）；7 个时序字段 label 左/input 右，help 收入 ⓘ tooltip（button 可聚焦，`aria-describedby` 指向 tooltip），校验错误仍常显（toast）。 |
| P2-6 日志级别着色 | **完成** | settings 日志逐行渲染：`[WARN]` warning 色、`[ERROR]` danger 色 + `--el-tint-danger` 底、`[INFO]` 默认；文本格式不变。 |
| O-1..O-4 可选精致度 | **未做（可选）** | 规格标注“时间允许再做，不阻塞交付”；本轮优先保证 P0–P2 全绿与风险可控，未实施 O-1 选中行加粗、O-2 KPI 闪烁、O-3 骨架屏、O-4 品牌副标题移除。 |

### 8.3 修改文件

**测试基础设施（T0）**
- `tests/pw.cjs`：匹配校验、清晰错误、`launchChromium`、`PW_CHROMIUM_EXECUTABLE`。
- `tests/_audit-functional.cjs`、`_audit-merge-ui.cjs`、`_fix-verify.cjs`、`_independent-verify.cjs`、`e2e.cjs`、`final-shots.cjs`、`integration-core.cjs`、`scenario-matrix.cjs`、`smoke-foundation.cjs`、`verify-core.cjs`、`verify-devices.cjs`、`verify-diagnostics.cjs`、`verify-overview.cjs`、`verify-templates.cjs`：统一改用 `launchChromium`。
- `README.md`：测试节补充环境变量；新增 UI 精修脚本说明。

**前端**
- `web/components.js`：`table()` 列 `priority`；`trendChart()` 网格/Y 刻度/动态左留白；`badge()` 支持 `testId`。
- `web/views/overview.js`：P0-2 中区/首列、P1-1 分式与说明、P1-2 行压缩、P2-1 状态标签/is-stale/图表冻结、P2-2 三步空态。
- `web/views/devices.js`：P0-1 列宽/priority、P0-3 测点列对齐、P0-4 测点最后有效值、P1-5 左栏工具栏、P2-5 检查器紧凑表单与 ⓘ tooltip、检查器补充任务计数。
- `web/views/rules.js`：P0-1 规则双行/列重排、P1-4 动作图标、P2-1 页头状态提示（移除页级重复提示）。
- `web/views/data.js`：P0-3 对齐、P0-4 lastGoodCell、P2-1 页头已冻结标签（保留 `data-offline-notice`）。
- `web/views/diagnostics.js`：P1-3 降噪/筛选标签/Hex；P0-5 停止抓包按钮。
- `web/views/forwarding.js`：P0-3 当前值对齐、P0-5 清空队列 ghost、P1-4 左卡徽章节制。
- `web/views/slave.js`：P0-3 寄存器对齐、P1-4 去重、P2-1 页头已冻结（保留 `slave-core-offline`）。
- `web/views/settings.js`：P0-5 服务按钮状态、P2-6 日志着色。
- `web/views/templates.js`：P1-5 左栏图标化、P1-6 间距、P2-1 模板离线标签；P0-5 删除按钮。
- `web/app.js`：P2-3/P2-4 顶栏场景菜单、图标按钮 aria-label。
- `web/style.css`：仅在文件末尾新增 3 个分区（`UI polish — tables` 123 行、`overview & states` 323 行、`shell & responsive` 157 行），未改写既有规则；无 `!important`、无硬编码颜色、无新增非 `el-` 类。

**新增定向回归脚本**
- `tests/polish-shots.cjs`：960 devices、390 overview、core_offline/empty overview，明/暗共 8 张（8/8）。
- `tests/polish-tables.cjs`：表格无截断、priority、双行单元格、诊断降噪、960 溢出（30/30）。
- `tests/polish-overview-checks.cjs`：KPI 等高、矩阵名称/ID、Y 刻度、冻结态、空态三步、服务按钮、日志、danger-ghost（28 项，`POLISH_VERIFY_OK`）。
- `tests/polish-shell-shots.cjs`：960/390 顶栏高度与截图、更多菜单、检查器/表单间距、左卡徽章、forced-colors（退出 0，采集视口顶栏均 42px）。

### 8.4 既有断言修改

**无。** 本轮未修改任何既有测试断言（`e2e`、`verify-core`、`scenario-matrix`、`final-shots` 及其余脚本断言均保持原强度）。T0 仅改变启动方式（`chromium.launch` → `launchChromium`），未改断言。

### 8.5 回归结果

环境：Node v24.16.0；`PW_CHROMIUM_EXECUTABLE=/home/wangjian/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell`。以下为合并后最终代码上的真实运行结果。

| # | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| 1 | `node tests/static-check.cjs` | 0 | 10/10 项全部成功 |
| 2 | `node tests/e2e.cjs` | 0 | 126/126 passed, 0 failed |
| 3 | `node tests/verify-core.cjs` | 0 | 132/132 passed, 0 failed |
| 4 | `node tests/scenario-matrix.cjs` | 0 | 45/45 passed, 0 failed |
| 5 | `node tests/final-shots.cjs` | 0 | 18/18 passed, 0 failed |
| 6 | `node tests/polish-shots.cjs` | 0 | 8/8 passed, 0 failed |
| 7 | `node tests/polish-tables.cjs` | 0 | 30/30 passed, 0 failed |
| 8 | `node tests/polish-overview-checks.cjs` | 0 | 28 PASS，`POLISH_VERIFY_OK` |
| 9 | `node tests/polish-shell-shots.cjs` | 0 | 截图全部生成；960/390 等采集视口顶栏均 42px |
| 10 | `../Extension-Host/bin/ext validate .` | 0 | `OK: manifest, entries and package paths are valid`（files: 630，含测试产物） |

附加静态核验：
- 基线 `data-testid` 字符串 671/671 仍存在（无删除/重命名）。
- 新增 CSS 分区扫描：无 `#hex` / 裸 `rgb()/hsl()`、无 `!important`、无非 `el-` 前缀新增类、无 `::before/::after` 竖条。
- `web/**/*.js` 无 `innerHTML / outerHTML / insertAdjacentHTML / document.write`；无外部 URL。

### 8.6 截图证据

`tests/screenshots/`（均由仓库内脚本生成，未提交）：

- **1440×900 × 明/暗 × 9 路由（18 张）**：`final-<route>.png` / `final-<route>-dark.png`，由 `tests/final-shots.cjs` 生成。
- **规格 §6.3 补充截图（8 张）**：`polish-960-devices[-dark].png`、`polish-390-overview[-dark].png`、`polish-core_offline-overview[-dark].png`、`polish-empty-overview[-dark].png`，由 `tests/polish-shots.cjs` 生成。
- **定向截图（节选）**：`polish-devices.png`、`polish-devices-points.png`、`polish-rules.png`、`polish-data.png`、`polish-diagnostics.png`（明/暗）；`polish-a3-960-templates.png`、`polish-a3-960-rules.png`、`polish-a3-390-overview-more.png`、`polish-a3-devices-inspector.png`、`polish-a3-templates-offline.png`、`polish-a3-forwarding.png`、`polish-a3-slave.png`、`polish-a3-rules-actions.png`、`polish-a3-forced-colors-devices.png`。
- 人工核对结论：1440 devices 最后成功时间完整、rules 四列可见；data 数值右对齐且 last-good 两行同左缘；diagnostics 仅异常行有彩色徽章；overview KPI 等高/矩阵名称完整/故障审计压缩/趋势刻度可见；forwarding 左卡单徽章；slave 映射去重；settings 服务按钮与日志着色正确；960 顶栏 42px 单行；390 KPI 两列且 <60% 屏高；core_offline 仅全局横幅 + 页头冻结标签、图表灰度；empty 三步引导居中。

### 8.7 仍需人工判断的视觉取舍

1. **表格列优先级阈值**：容器 <899px 隐藏 p3、<700px 隐藏 p2。该阈值按当前 9 路由与种子数据实测确定；若后续列内容变长或新增列，需要重新实测。
2. **960 下的表格内部滚动**：devices/rules 在 960 页面无横向溢出，但表格容器内部仍可能横向滚动以保留全部列（符合设计规范“容器内局部滚动”）；1440 的 P0-1 验收已满足。
3. **unknown_timeout 审计行更高**：普通行 56–64px，带 unknown_timeout/错误详情的行 78–125px，以换取警示文案不截断（规格明确要求）。
4. **P2-1 的范围解释**：页面级重复离线横幅（overview/templates/data/rules/slave）已降级为页头小状态标签并保留 testId；devices 的三个面板级离线说明与 settings 服务卡片内解释文本保留为“上下文说明”，不作为页面横幅。若希望 devices 也只保留页头标签，可再收敛（会牺牲面板内禁用原因的就近提示）。
5. **分式 KPI 的语义**：`4 / 4` 现为 `4`（大）+ `/4`（小 muted），分子分母仍可被读屏连续读出；未改为独立 DOM 读法。
6. **趋势图 Y 刻度**：固定 3 档（最小/中值/最大），未加入更多档位或单位后缀；单位仍在图例/指标文案中表达。
7. **设置页离线服务按钮**：沿用原行为允许点击以返回 CORE_OFFLINE 反馈；规格只要求运行中/已停止的互斥禁用。
8. **可选 O-1…O-4 未做**：不影响 P0–P2 验收；如需进一步精致化可单列一轮。
9. **1160–1169px 顶栏换行**：为基线既有问题（<1100 规则覆盖 960 验收；1160 附近由基线样式决定），本轮未扩大范围。
