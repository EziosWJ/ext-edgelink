# EdgeLink 管理工作台（ext-edgelink）UI/UX 设计规范与第一阶段规划

- 文档状态：第一阶段设计评审基线
- 目标仓库：`EziosWJ/ext-edgelink`
- 插件定位：EdgeLink 工业边缘采集网关的可视化配置与运维工作台（Extension Host / GoDesk Lua + Web 插件模式）
- 关联规范：
  - `EdgeLink/docs/overall-design-spec.md`、`EdgeLink/docs/contracts/*.md`
  - `Extension-Host/docs/frontend-design.md`、`Extension-Host/docs/host-reference.md`
  - `goDesk/frontend/docs/ui-design/*.md`、`goDesk/frontend/src/styles/theme.css`
  - `ext-caddy-manage/docs/design.md`、`ext-container-manage/web/*`

> **重要边界声明**：当前 EdgeLink 核心采集服务尚在开发中。第一阶段前端全部通过**统一数据访问层 + Mock 适配器**独立开发与验证，不实现真实串口/网络采集及设备控制逻辑，**不自行冻结服务端 REST API 或 Lua BFF 契约**。文中出现的数据结构均为前端视图模型（ViewModel）与演示数据契约，后续对接真实后端时仅替换数据适配器实现。

---

## 1. 产品定位与设计原则

### 1.1 核心定位

`ext-edgelink` 面向工业现场调试工程师与运维人员（约 8 路 RS485 + 若干网络通道、10–20 路并发通信、约 64 台设备与 1,000–2,000 测点规模），在 GoDesk 桌面窗口或 Extension Host 独立标签页内提供紧凑、可靠、高信息密度的工业采集配置与诊断工作台。

### 1.2 设计原则

1. **高信息密度与工业可读性，拒绝“大留白后台模板”**：
   - 采用紧致的间距、1px 发丝边框、平铺式工作区与表格主导的信息呈现，减少无意义卡片嵌套和巨型 Banner。
   - 所有数值、时间戳、十六进制报文、寄存器地址、吞吐计数强制启用等宽字体（`JetBrains Mono Variable`）与 `tabular-nums` 等宽数字对齐。
2. **严谨的工业语义双通道表达**：
   - 任何设备健康状态（`online` / `degraded` / `offline` / `probing`）、测点质量（`good` / `init` / `bad_comm` / `invalid` / `stale` / `paused`）、控制状态（`accepted` / `running` / `succeeded` / `failed` / `unknown_timeout` / `rejected`）均同时使用**语义色 + 图标/徽章形状 + 中文明确文本**表达，不单独依赖颜色。
   - **关键工业安全语义显性化**：测点异常/暂停时始终保留并展示 `最后有效值 (LastGoodValue)` 与 `最后有效时间`，绝不以 `0` 替代；控制超时（`unknown_timeout`）明确警示“可能已送达设备，禁止自动重试”。
3. **草稿/运行态严格分离**：
   - 配置编辑默认写入工作草稿（Draft），不干扰正在采集的运行态快照（Active Revision），通过统一的「校验 → 变更差异 → 发布 → 回滚」闭环生效。
4. **GoDesk / Extension Host 原生一致性**：
   - 继承 `--godesk-*` 设计令牌与明/暗/强调色同步机制，遵循同一插件包在 GoDesk `iframe` 与独立 `ext` 宿主下一致运行的规范。
5. **全本地化静态资产与零重型运行时**：
   - 采用原生 ES Modules + 原生 DOM + CSS（与 `ext-container-manage` / `ext-caddy-manage` 保持一致），零外部 CDN、零打包构建阻塞、零重型前端框架依赖。

---

## 2. 视觉系统与技术规范

### 2.1 设计令牌（继承 `--godesk-*`）

前端样式表统一声明 `--godesk-*` 基础令牌与 `el-`（EdgeLink）语义派生变量，严格对齐 `goDesk/frontend/src/styles/theme.css`：

| 角色 | 浅色 (`light`) | 深色 (`dark`) | 用途 |
| --- | --- | --- | --- |
| `--godesk-canvas` | `#F3F3F3` | `#1C1C1C` | 壳层外框底色 |
| `--godesk-surface` | `#FFFFFF` | `#202020` | 主工作区、表格、属性检查器底面 |
| `--godesk-subtle` | `#F9F9F9` | `#272727` | 顶部服务状态栏、次级工具栏、表头 |
| `--godesk-panel` | `#F6F6F6` | `#2C2C2C` | 左侧 Mica 导航栏、通道树侧栏底面 |
| `--godesk-raised` | `#FCFCFC` | `#323232` | 菜单、抽屉、弹出浮层、模态对话框 |
| `--godesk-fg` | `#242424` | `#F5F5F5` | 主前景文本 |
| `--godesk-muted` | `#595959` | `#C0C0C0` | 辅助信息、寄存器偏移、时间戳 |
| `--godesk-divider` | `rgb(0 0 0 / 7%)` | `rgb(255 255 255 / 8%)` | 1px 区域分割线 |
| `--godesk-border` | `#00000026` | `#FFFFFF26` | 输入框、按钮、控件边界 |
| `--godesk-success` | `#186344` | `#88D6AF` | 在线、`good`、发布成功、执行成功 |
| `--godesk-warning` | `#784800` | `#F6CC86` | `degraded`、`stale`、`unknown_timeout`、草稿未发布 |
| `--godesk-danger` | `#A3293D` | `#FF9BAA` | `offline`、`bad_comm`、`invalid`、校验阻断、磁盘满 |
| `--godesk-info` | `#285984` | `#9FC5EA` | `probing`、`init`、调试信息 |
| `--godesk-disabled` | `#747474` | `#959595` | `paused`、已禁用实体 |

- **强调色同步**：支持 GoDesk 5 套预设（`blue` 系统蓝默认、`iris`、`teal`、`amber`、`rose`）。
- **零闪烁与同源同步**：`web/index.html` `<head>` 内联首帧脚本读取 `window.parent.document.documentElement.dataset`（同源 GoDesk 宿主）或 `localStorage`（`godesk-theme` / `godesk-accent`）及 `prefers-color-scheme`，并通过 `MutationObserver` 实时响应宿主切换。
- **高对比与减动效**：支持 `@media (forced-colors: active)` 回退至系统实色；支持 `@media (prefers-reduced-motion: reduce)` 关闭过渡动画。

### 2.2 排版、密度与本地资产

- **本地字体随包分发**：从 `ext-container-manage/web/fonts/` 同源复用并本地打包 `Figtree Variable`、`Noto Sans SC Variable`、`JetBrains Mono Variable`（`.woff2` + `fonts.css` + `licenses/`），离线工控内网完全可用。
- **字号与行高（工业高密度微调）**：
  - 状态栏/标签/辅助文字：`12px / 16px`
  - 导航/紧凑表头/控件：`13px / 18px`（`font-weight: 500`）
  - 正文/表格主单元：`14px / 20px`
  - 面板分组标题：`15px–16px / 22px`
  - 关键读数（概览指标）：`24px–28px / 32px`（`tabular-nums`）
- **交互控件密度**：
  - 工具栏按钮与输入框：`30px–32px` 紧凑高度；标准操作按钮 `34px–36px`；粗指针触控环境（`@media (pointer: coarse)`）自动扩展至 `44px`。
  - 表格紧凑行高：`32px`（通信诊断报文流、测点监控表）；标准列表行 `36px–40px`。
- **图标系统**：全部采用内联 SVG（Lucide 风格，14px/16px/18px），无第三方图标字体或网络请求。

---

## 3. 全局壳层、导航与响应式规则

### 3.1 全局三区框架

```text
+-----------------------------------------------------------------------------------+
| [☰] EdgeLink  | ● 服务: 运行中 (v0.1-mock) | 节点: gw-edge-01 | Rev #12 | RSS 34MB |
|               | [草稿: 3 项未发布 | 校验 | 差异发布 | 历史]  [场景: 正常▾] [◐ 主题] |
+---------------+-------------------------------------------------------------------+
| 监控与资产     | [视图级紧凑工具栏：标题 / 搜索筛选 / 主操作]                         |
|  ▌运行概览     +-------------------------------------------------------------------+
|   设备管理  6  |                                                                   |
|   设备模板  4  |                     主工作区 (el-main / el-view)                   |
| 逻辑与数据     |        （概览多维面板 / 设备三栏 / 模板编辑器 / 诊断报文流等）         |
|   规则编排     |                                                                   |
|   数据管理     |                                                                   |
| 北向与南向     |                                                                   |
|   数据转发  2  |                                                                   |
|   从站映射     |                                                                   |
| 运维与系统     |                                                                   |
|   通信诊断     |                                                                   |
|   系统设置     |                                                                   |
+---------------+-------------------------------------------------------------------+
```

#### (1) 统一顶部服务状态栏（`42px` 高，`--godesk-subtle`）
顶部常驻一行式工业态势与全局配置控制条，分为左、右两区，窄容器自动精简次要数字并保留核心状态与操作：
- **左侧服务与运行时态势**（可点击跳转对应诊断/设置）：
  - Narrow 抽屉按钮（`< 600px` 显示）
  - EdgeLink 核心服务状态胶囊：`● 运行中` / `▲ 降级运行` / `✕ 服务离线` / `○ 已停止`（附版本号与运行时间悬浮提示）
  - 当前节点与激活版本：`gw-edge-01 · Rev #12`
  - 关键资源速览（宽屏显示）：`RSS 34.2 MB` · `队列积压 0` · `未恢复告警 2`（点击直达故障或概览）
- **右侧全局配置生命周期与工作台控制**：
  - **草稿状态胶囊**：
    - 同步态：`配置已同步 (Rev #12)`（灰色/绿色微标）
    - 变更态：`草稿未发布 (N 项变更)`（琥珀色高亮，点击直接展开「发布与差异抽屉」）
    - 快捷操作：`校验`、`发布`、`历史/回滚`
  - **工作台状态模拟器（第一阶段原型专属，可折叠标注）**：快速切换 `正常运行` / `核心离线` / `通信异常风暴` / `存储满盘降级` / `空数据初始化`，用于验收第 6 项要求。
  - **外观切换按钮**：在 `跟随系统` / `浅色` / `深色` 间切换（同源嵌入 GoDesk 时同步显示宿主状态）。

#### (2) 左侧功能导航（`200px` 宽，`--godesk-mica-bg`）
采用 GoDesk NavigationView 样式：**仅左侧导航当前激活项保留 `3px` 圆角强调色竖条**，其余表格行/卡片禁止使用左侧竖条伪元素。

| 分组 | 导航项 | 路由 | 第一阶段深度 | 角标语义 |
| --- | --- | --- | --- | --- |
| 监控与资产 | 运行概览 | `#/overview` | **完整交互原型** | — |
| 监控与资产 | 设备管理 | `#/devices` | **完整交互原型（三栏）** | 离线/异常设备数（告警色） |
| 监控与资产 | 设备模板 | `#/templates` | **完整交互原型** | 模板数 |
| 逻辑与数据 | 规则编排 | `#/rules` | IA + 基础交互原型 | 启用规则数 |
| 逻辑与数据 | 数据管理 | `#/data` | IA + 基础交互原型 | 未恢复故障数 |
| 北向与南向 | 数据转发 | `#/forwarding` | IA + 基础交互原型 | 积压/故障目标提示 |
| 北向与南向 | 从站映射 | `#/slave` | IA + 基础交互原型 | 监听端口状态 |
| 运维与系统 | 通信诊断 | `#/diagnostics` | **完整交互原型** | 抓包中/异常帧提示 |
| 运维与系统 | 系统设置 | `#/settings` | IA + 基础交互原型 | — |

#### (3) 全局异常与降级横幅（位于主工作区顶部，按优先级折叠）
- **核心离线横幅（Danger）**：无法连接 EdgeLink 核心服务 API（展示离线原因与「重试连接 / 仅查看本地草稿 / 跳转服务管理」）。
- **草稿基线冲突横幅（Warning, 409）**：当前草稿基于旧版本编辑，运行态已变更至新版本（提供「查看差异并合并 / 丢弃本地草稿刷新」）。
- **存储降级横幅（Danger/Warning）**：磁盘剩余空间不足或历史写入降级（`storage_degraded = true`），提示“已暂停普通历史落盘；若审计不可写将拒绝下发控制”。

### 3.2 容器断点与窗口缩放适配

基于 `#app { container: app / inline-size; }`：

| 容器宽度 | 壳层行为 | 设备管理三栏行为 | 通用表格/详情行为 |
| --- | --- | --- | --- |
| `< 600px` | 左侧导航收起为滑出抽屉；顶部状态栏仅留状态灯+主操作，次要指标折叠 | 顺序钻取视图：`通道/设备列表` ↔ `设备工作区` ↔ `属性详情`，带显式「返回」并恢复焦点 | 隐藏次要列，容器内局部横向滚动 |
| `600px – 959px` | 左侧导航可常驻或一键折叠（节省横向空间） | **双栏**（左：通道设备树 `220px`；中：工作区）；右侧属性详情改为滑出非模态检查器抽屉 | 2 列指标网格，表单单列/双列自适应 |
| `>= 960px` | 左侧导航常驻 `200px` + 顶部状态栏完整展示 | `< 1160px` 时可切换展开右侧检查器；`>= 1160px` 默认开启**三栏并列**（树 `232px` + 主工作区 `1fr` + 属性检查器 `300px`–`340px`） | 完整表格列、并排表单、多栏概览 |

- **320px 回流与 200% 文本缩放**：所有工具栏允许 `flex-wrap` 或次级动作收进「更多」菜单；所有表格包裹在 `overflow-x: auto` 局部容器内，绝不撑破整体窗口宽度。

---

## 4. 全局配置草稿、校验、发布与版本回滚设计

遵循 `EdgeLink/docs/contracts/api.md` §2.4 与 `config-model.md` §5 的工作流（前端独立状态下由 Mock Store 完整模拟）：

### 4.1 交互闭环流程

```text
[编辑通道 / 设备 / 模板 / 规则 / 转发 / 从站]
        │  (自动写入 Draft，标记 changedPaths)
        ▼
[顶部状态栏显示: 草稿未发布 · N 项变更]
        │
        ├──► [1. 静态校验 (Validate)]
        │       └─ 返回错误列表(含路径/EntityID)与警告列表
        │       └─ 点击任意错误项，直接跳转并聚焦对应实体字段
        │
        ├──► [2. 变更差异计划 (Diff)]
        │       └─ 按模块列出: 受影响通道(需局部热重启)、未受影响通道(继续采集)、
        │          模板版本变更、转发目标与从站映射变更
        │
        ├──► [3. 统一发布 (Publish)]
        │       └─ 模拟检查在途控制(提示若通道存在在途控制最多等待 3s 排空)
        │       └─ 输入发布备注 (comment) → 确认发布
        │       └─ 生成递增 Revision (#13)，展示局部热更新应用摘要
        │       └─ 若模拟发布失败，自动保留上一运行版本并标红失败原因
        │
        └──► [4. 版本历史与回滚 (Revisions & Rollback)]
                └─ 列出历史 Revision (#12 active, #11 superseded, #10 failed...)
                └─ 支持查看历史 JSON 快照 / 与当前版本 Diff
                └─ 回滚确认弹窗明确告知：
                   “回滚将生成新版本 #14 恢复目标配置，历史采集数据与已执行的物理设备动作不会被回滚。”
```

### 4.2 差异与校验抽屉（Publish & Revisions Drawer）
通过顶部状态栏的「草稿/发布」按钮从右侧滑出（宽度 `min(560px, 100%)`），包含三个 Tab：
1. **变更与校验**：结构化显示 `Errors (阻断发布)`、`Warnings` 与受影响通道热更新影响面。
2. **Diff 对比**：按实体分组的增删改摘要 + 可展开的字段级 JSON Diff。
3. **版本历史**：时间线版本列表、状态标签（`active` / `superseded` / `failed`）、备注与「查看 / 回滚到此版本」操作。

---

## 5. 页面信息架构与功能规划

### 5.1 第一阶段重点实施模块（完整交互）

#### 模块 A：运行概览 (`#/overview`)
面向“3 秒掌握网关运行健康度与瓶颈”的高密度工业态势面板，避免大面积空白卡片：
1. **顶部核心指标带（6 格等宽紧凑 KPI 条）**：
   - 采集通道在线：`在线 / 总数`（如 `3 / 4`，含串口与网络分布）
   - 设备健康分布：`在线` / `降级` / `离线` / `禁用`
   - 实时测点质量：`good` / `bad_comm` / `invalid` / `stale` / `paused` 占比条
   - 通信事务统计：吞吐（`tx/s`）、平均耗时（`ms`）、超时 & CRC 错数
   - 转发与积压：各目标正常数、续传队列积压总条数/容量占比
   - 网关资源预算：核心 RSS（vs `50MB` 目标线）、SQLite 占用（vs `256MB` 历史 / `64MB` 队列配额）、磁盘剩余
2. **中区左：通信通道与总线负载矩阵（表格 + 迷你响应条）**：
   - 展示每条通道（`ch_rs485_1`, `ch_tcp_plc1` 等）的传输模式（`RTU` / `TCP` / `RTU over TCP` / `RTU over UDP`）、端口/主机、调度状态（空闲/采集中/重连退避）、设备数、成功率%、P95 耗时、最近错误，点击行直接跳转「设备管理」对应通道或「通信诊断」过滤该通道。
3. **中区右：通信吞吐与耗时趋势图（原生轻量 SVG 折线/面积图）**：
   - 参照 GoDesk 系统监控 SVG 图表规范：支持悬停十字准星与精确数值浮标，切换查看 `总事务/s`、`超时与错误`、`平均响应耗时(ms)`。
4. **下区左：未恢复故障与告警流**：
   - 显示未解决的 `channel` / `device` / `storage` / `forward` 故障事件（严重度徽章、持续时间、原因摘要），提供「诊断详情」快捷链接。
5. **下区右：近期控制审计与转发队列状态**：
   - 最近 5 条控制执行记录（含 `unknown_timeout` 高亮警示）+ 各转发目标积压条数进度条。
6. **空状态 / 离线状态**：
   - 空配置时显示紧凑引导卡片：「新建通信通道」/「导入设备模板或配置包」。
   - 核心离线时保留最后已知静态拓扑或切换至离线提示状态View。

---

#### 模块 B：设备管理 (`#/devices`) — 核心三栏布局
严格满足设计要求 3：**通信通道树（左） + 业务工作区（中） + 属性详情检查器（右）**。

1. **左栏：通信通道与设备树（`236px` 宽，`--godesk-panel`）**
   - 顶部快捷过滤框（按通道/设备名称、ID、从站地址过滤）+ 质量/在线快速筛选点（`全部` / `异常`）+ `+ 新建` 下拉（新建通道 / 新建设备实例）。
   - 树形结构：
     - **一级节点（通信通道）**：协议模式标签（`RTU` / `TCP` / `R/TCP` / `R/UDP`）、链路状态圆点、总线信息（如 `/dev/ttyS1 · 9600`）、在线设备计数（`2/3`）。
     - **二级节点（设备实例）**：从站地址徽章（`#1`, `#2`）、设备名称、健康状态图标（`online` / `degraded` / `offline` / `probing` / `disabled`）、异常测点红点角标。
   - 选中「通道」时，中区显示通道概况与下属设备列表；选中「设备」时，中区显示该设备的实时测点监控与任务调度。

2. **中栏：业务工作区（`1fr`，`--godesk-surface`）**
   - **当选中「通道」时**：
     - 通道工具栏：通道名称、模式、串口/网络摘要、启停开关（写入草稿）、`+ 添加设备`、`前往报文诊断`。
     - 下属设备实例总览表（列：状态、从站 ID、设备名/ID、绑定模板及版本、周期任务数、连续失败数、最后成功时间、成功率、快捷操作）。
   - **当选中「设备」时**：
     - 设备头部摘要条：设备名、`dev_id`、`通道 / Slave ID`、绑定模板 `tpl_xxx @ v1.0.0`、健康状态、连续失败数，以及快捷动作：`人工单次探测`（Mock）、`下发控制`、`编辑设备草稿`。
     - 工作区内部轻量 Tab 切换：
       - **Tab 1：实时测点与虚拟点（高频运维主视图）**：
         - 工具栏：搜索测点、按任务过滤、按质量过滤（`全部` / `异常` / `good` / `paused`）、**地址进制/PLC 编号切换**（`0-based 偏移` ↔ `PLC 编号如 40001`）、刷新/冻结视图开关。
         - 高密度测点表：测点名称 & ID、所属任务（周期/条件/事件）、寄存器地址与类型（如 `FC03 · 0 / uint16 / ABCD`）、**当前工程值 + 单位**（64 位整型显示 `value_str` 精度标记）、原始值（`Raw`）、**质量状态徽章**、采集时间、**最后有效值 & 最后有效时间**（非 `good` 状态时高亮提示保留值）。
         - 点击任意测点行，右侧检查器立即切换至该测点详情（不丢失中区滚动与筛选状态）。
       - **Tab 2：采集任务与实例覆盖**：
         - 列出模板派生的各采集任务（`periodic` / `conditional` / `event`）、功能码、起始地址与数量、启用状态、当前覆盖周期（`overrides.task_intervals_ms`）、最后耗时与状态，支持在草稿中调整单设备实例覆盖参数。
       - **Tab 3：控制执行入口**：
         - 列出设备绑定模板下的所有控制模板（如「继电器分闸」），前置条件实时检查状态（绿色满足 / 红色阻塞如 `pt_voltage_a 质量非 good`），可填参数表单与「提交控制」模拟（演示 `accepted -> running -> succeeded / failed / unknown_timeout` 状态推进与步骤明细）。

3. **右栏：非模态属性详情检查器（`310px–340px` 宽，`--godesk-surface` + 左 1px 分割线）**
   - 跟随左栏或中栏当前选中的对象（**通道** / **设备实例** / **测点**）无缝切换，支持折叠收起（窄屏自动切为滑出面板或独立详情视图）：
   - **通道属性态**：展示传输参数（串口波特率/校验位 或 TCP/UDP 主机端口）、时序预算（`inter_tx_gap_ms`、`read_timeout_ms`、`read_retries`、`offline_fail_threshold`、`offline_probe_interval_ms`、`reconnect_backoff`），支持在草稿态直接编辑保存与校验。
   - **设备属性态**：展示设备 ID、所属通道、`slave_id (1–247)`、绑定模板版本（含升级版本检查入口）、参数覆盖、健康状态机当前状态与故障说明。
   - **测点属性态**：展示解码链可视化（原始寄存器字节 → 字序 `ABCD/CDAB/BADC/DCBA` → `scale/offset/formula` → `eng_value` → 越界范围）、历史策略（`none`/`deadband`/`on_change`/`periodic`）、`stale_after_ms`、`LastGoodValue` 完整时间戳及 64 位原始字符串。

---

#### 模块 C：设备模板编辑 (`#/templates`)
采用「左侧模板与版本列表（`248px`） + 右侧多页签结构化编辑器」双栏布局（`< 600px` 顺序切换）：

1. **左侧模板库列表**：
   - 搜索、导入模板 JSON、新建模板、复制为新版本（如 `1.0.0 → 1.1.0`）。
   - 显示模板名、`tpl_id`、版本号（不可变快照提示：已被已发布设备引用时提示建议升版而非破坏性原地修改）、引用设备数。
2. **右侧模板编辑工作区（6 个紧凑 Sub-Tab）**：
   - **1. 概览与参数**：模板 ID、名称、版本、描述、实例化可覆盖参数定义（如 `rated_current`）。
   - **2. 采集任务块（Tasks）**：增删改任务（`task_id`、模式 `periodic`/`conditional`/`event`、周期 ms、功能码 `01/02/03/04`、起始地址 `0–65535`、寄存器数量 `1–125 / 2000`、优先级），**内置寄存器地址区间可视化条**（直观显示每个 Task 覆盖的寄存器范围及是否越界/重叠）。
   - **3. 物理测点（Points）**：
     - 高密度可编辑表格 + 侧向/展开抽屉编辑：关联 `task_id`、偏移地址（自动校验必须落在所属 Task `[start_address, start_address + quantity)` 内）、`data_type`（10 种类型）、`byte_order`（4 种）、`bit_offset`（仅 `bool`）、`scale`/`offset`/`formula`、`min_valid`/`max_valid`、`stale_after_ms`、`history.policy`。
     - 提供「寄存器解码测试器」小工具：输入模拟十六进制字节（如 `08 9D`），实时预览按当前 `data_type + byte_order + scale` 解码后的原始值与工程值。
   - **4. 虚拟测点（Virtual Points）**：
     - 配置 `vpt_id`、`source`（`expression` / `lua`）、表达式、依赖列表 `depends_on`，实时执行前端环路检测（拓扑排序提示依赖环）。
   - **5. 控制模板（Control Templates）**：
     - 定义参数（名称、类型、必填、min/max）、前置条件（`point` + `op` + `value` + `require_good_quality`）、多步骤序列编排（`modbus_write` / `delay` / `read_back` / `check_point`）以及失败清理步骤 `cleanup_steps`。
   - **6. 模板规则与脚本 / JSON 预览**：
     - 查看/编辑模板内 `conditional_task` 等基础规则及 Lua 脚本片段预览；提供「导出模板 JSON」与「模板静态校验」。

---

#### 模块 D：通信诊断 (`#/diagnostics`)
按工业报文抓包工具（Wireshark / Modbus Poll 风格）设计的高密度专业诊断视图：

1. **顶部诊断控制与过滤条**：
   - **实时报文流控制**：`暂停 / 继续订阅`（模拟 SSE 流）、`自动滚屏`、`清空缓冲`、`环形缓冲容量 (2000 帧)`。
   - **多维过滤**：通道下拉、设备下拉、方向（`全部 / TX / RX`）、结果状态（`全部 / 正常 ok / 超时 timeout / CRC 错 crc_err / 异常帧 exception / IO 错 io_err`）、关键字/功能码过滤。
   - **按需磁盘抓包开关**：设置 `最大时长 (≤ 300s)` 与 `文件上限 (≤ 10MB)`，倒计时与已抓取大小进度条，支持「导出当前过滤报文」。
2. **主区左/上：实时原始报文流水表（紧凑 30px 等宽行）**：
   - 列：`序号 #seq`、`时间戳 (精确到 ms)`、`方向 (TX▶ / ◀RX)`、`通道 & 模式`、`设备 (Slave)`、`关联任务/来源 (poll / control / manual)`、`功能码`、`十六进制原始帧 (Hex)`、`耗时 (ms)`、`结果徽章`。
   - 异常行（`timeout` / `crc_err` / `exception`）语义底色高亮；慢速或超时帧一目了然。
3. **主区右/下：双功能可切换辅助面板**：
   - **报文深度译码检查器（选中任意报文行时显示）**：
     - 按协议模式自动拆解字节：如 MBAP 头（`TxID`, `ProtoID`, `Length`, `UnitID`）或 RTU 帧（`SlaveID`, `FC`, `PDU Payload`, `CRC16 校验状态`），翻译功能码与 Modbus 异常码含义（如 `0x02 Illegal Data Address`）。
   - **通道诊断统计条**：
     - 各通道总请求数、成功率、超时数、CRC 错数、异常响应数、最小/平均/P95 响应耗时。
   - **手动报文发送器（Manual TX Composer）**：
     - 选择通道（自动推导传输模式）、输入从站地址（严格校验 `1–247`，显式拦截 `0` 广播写）、选择功能码（`01/02/03/04/05/06/0F/10`）、起始地址（支持 0-based / PLC 号互转）、数量/写入 Hex 数据。
     - **写功能码安全护栏**：选择 `05/06/0F/10` 时出现警示提示“手动写报文将直接通过通道调度器发送至物理设备、强制记录审计且不自动重试（NoRetry）”，需二次确认后发送，并将结果与完整 TX/RX 帧实时插入报文流。

---

### 5.2 第一阶段信息架构与基础交互原型模块（覆盖完整工作台闭环）

以下 5 个页面在第一阶段完成完整的信息架构、路由可达、Mock 数据展示、状态表达与基础交互原型（筛选、查看详情、表单草稿占位与跳转联动），为第二阶段深化留好结构：

#### 模块 E：规则编排 (`#/rules`)
- **信息架构**：顶部切换「基础 JSON 规则」与「内置 Lua 脚本」双页签，支持区分「模板级派生规则」与「全局跨设备联动规则」。
- **基础交互原型**：
  - 规则列表：展示规则 ID、动作类型（`conditional_task` 条件采集 / `event_task` 边沿触发 / `set_virtual_point` 衍生虚拟点 / `trigger_control` 联动控制）、条件摘要 AST、冷却间隔 `cooldown_ms`、启用态与最近触发时间。
  - 规则详情侧栏：可视化展示嵌套条件表达式树（`and`/`or`/`not` + `eq`/`gt`/`changed`/`rising_edge`/`quality_is`）与目标动作。
  - Lua 脚本列表：展示脚本 ID、触发器（`on_point_change` / `on_interval` / `on_control`）、沙箱安全限制（超时 `200ms`、栈深 `64`、队列 `32`、限流 `10/s`，明确标注内存为 Go 堆软约束非硬隔离）、代码预览（JetBrains Mono）及触发/丢弃计数。

#### 模块 F：数据管理 (`#/data`)
- **信息架构**：4 个紧凑页签——`实时测点快照` / `历史数据查询` / `故障事件记录` / `控制审计日志`，顶部附 SQLite 配额进度条（历史占用 / 256MB、掉电窗口提示、磁盘状态）。
- **基础交互原型**：
  - `实时测点快照`：全局跨设备扁平表格，支持按质量状态过滤、搜索及 64 位 `value_str` 展示。
  - `历史数据查询`：选择设备 + 测点 + 时间范围查询 Mock 历史记录，含简易 SVG 历史曲线与表格游标翻页。
  - `故障事件记录`：按 `entity_type` / `unresolved_only` 过滤，展示发生时间、恢复时间与持续时长。
  - `控制审计日志`：展示 `exec_id`、来源（`api`/`mqtt`/`modbus_slave`/`rule`/`lua`）、参数、最终状态、分步明细弹窗（含每步 TX/RX Hex、清理步骤错误 `cleanup_error`）。

#### 模块 G：数据转发 (`#/forwarding`)
- **信息架构**：左/上为转发目标列表（支持 `MQTT`、`HTTP/HTTPS`、`TCP 自定义`、`UDP 自定义`），右/下为目标详情与独立续传队列监控。
- **基础交互原型**：
  - 目标卡片/行：协议图标、连接状态、发送策略（`periodic` / `on_change`）、ACK 语义标签（如 MQTT QoS 1 可靠 `PUBACK` vs QoS 0 尽力而为）、当前积压条数与字节配额（`queue.max_items` / `max_bytes`）。
  - 详情视图：连接参数（密码/Token 脱敏显示 `***`）、绑定测点列表、格式映射与转换脚本、模拟「重连/清空队列/查看积压样例」交互。

#### 模块 H：从站映射 (`#/slave`)
- **信息架构**：顶部全局 Modbus TCP Server 开关与监听参数条（监听地址 `0.0.0.0:5020`、Unit ID、状态寄存器基址 `9000` + 网络隔离安全提示），下方为「地址空间映射表」与「寄存器布局冲突检视」。
- **基础交互原型**：
  - 映射表：按寄存器类型（`coil` / `discrete` / `holding` / `input`）筛选，展示起始地址与占用区间、数据类型与字序、访问权限（`ro` / `wo` / `rw`）、源测点或控制绑定目标（`control_binding`）、关联状态寄存器地址（`0=Idle, 1=Running, 2=Succeeded, 3=Failed, 4=UnknownTimeout`）及质量映射寄存器说明。
  - 基础校验演示：高亮提示地址区间重叠或写映射未绑定 `control_template_id` 的配置错误。

#### 模块 I：系统设置 (`#/settings`)
- **信息架构**：左侧二级锚点导航（继承 GoDesk 设置风格）+ 右侧紧凑设置面板：
  1. **服务与宿主状态**：EdgeLink 核心守护状态（`运行中/已停止`）、启动/停止/重启模拟操作、日志尾部预览、API 监听边界说明（默认 `127.0.0.1:8080` 本地访问）。
  2. **节点与存储配额**：`node_id`、`history_retention_days`、`history_max_mb`、`forward_queue_max_mb`、`diag_ring_capacity`（写入草稿）。
  3. **配置导入导出与版本回滚**：一键导出 JSON（含「脱敏敏感字段 `redact_secrets`」复选框）、导入 JSON 至草稿预览、跳转完整版本历史回滚。
  4. **工作台外观与诊断模拟**：主题（`跟随系统` / `浅色` / `深色`）、强调色（5 套 GoDesk 预设）以及第一阶段 Mock 场景模拟器开关。

---

## 6. 统一数据访问层与状态模拟架构

### 6.1 模块分层设计（不冻结服务端契约）

```text
web/
├── index.html                  # 零闪烁主题脚本 + 本地字体与样式引入
├── icon.svg                    # 插件图标（Extension Host / GoDesk 清单用）
├── style.css                   # GoDesk Token + 工业紧凑组件样式（el-* 前缀）
├── app.js                      # 壳层（顶部状态栏、左侧 Mica 导航、全局横幅、Hash 路由）
├── theme.js                    # GoDesk 同源主题与强调色同步
├── format.js                   # 工业数据格式化（字节、耗时、Hex、0-based/PLC 地址、64 位数值）
├── components.js               # 通用安全 DOM 原语、表格、状态徽章、抽屉、弹窗、SVG 图表
├── services/
│   ├── data-client.js          # 统一异步数据访问门面（View 层唯一数据源）
│   ├── mock-adapter.js         # 第一阶段 Mock 适配器（含草稿/校验/Diff/发布/回滚引擎与实时流模拟）
│   ├── mock-seed.js            # 贴近真实工业现场的种子数据（RS485/TCP、电表/变频器/温湿度、故障/控制）
│   └── http-adapter.js         # [预留] 后续对接 Lua BFF / EdgeLink REST API 的适配器骨架
├── views/
│   ├── overview.js             # [P1 完整] 运行概览
│   ├── devices.js              # [P1 完整] 设备管理（三栏：通道树 + 工作区 + 属性检查器）
│   ├── templates.js            # [P1 完整] 设备模板编辑
│   ├── diagnostics.js          # [P1 完整] 通信诊断（实时报文流 + 译码 + 手动 TX）
│   ├── rules.js                # [P1 原型] 规则编排
│   ├── data.js                 # [P1 原型] 数据管理
│   ├── forwarding.js           # [P1 原型] 数据转发
│   ├── slave.js                # [P1 原型] 从站映射
│   └── settings.js             # [P1 原型] 系统设置
└── fonts/                      # 本地化 Figtree / Noto Sans SC / JetBrains Mono + licenses
```

### 6.2 `DataClient` 抽象接口设计

所有视图仅调用 `dataClient.<domain>.<method>(...)`，统一返回 Promise，失败统一抛出标准化 `WorkbenchError({ code, message, details, status })`：

- `dataClient.system`: `getHealth()`, `getMetrics()`, `controlService(action)`, `getSettings()`, `setScenario(scenario)`
- `dataClient.config`: `getActive()`, `getDraft()`, `saveDraft(payload)`, `discardDraft()`, `validateDraft()`, `diffDraft()`, `publishDraft(comment)`, `listRevisions()`, `rollbackRevision(rev)`, `exportBundle(redact)`, `importBundle(json)`
- `dataClient.devices`: `getTopologySnapshot()`, `getChannelDetail(id)`, `getDeviceDetail(id)`, `getDevicePoints(id, filter)`, `triggerProbe(deviceId)`, `executeControl(req)`, `getControlStatus(execId)`
- `dataClient.templates`: `listTemplates()`, `getTemplate(id, version)`, `decodePreview(bytesHex, rule)`
- `dataClient.diagnostics`: `listFrames(filter)`, `subscribeFrames(filter, onFrame)`, `sendManualTx(req)`, `startCapture(opts)`, `stopCapture()`, `getChannelStats()`
- `dataClient.rules` / `dataClient.data` / `dataClient.forwarding` / `dataClient.slave`: 对应模块的查询与草稿编辑读写方法。

### 6.3 第一阶段必须覆盖的 5 种工作台状态（需求 6）

通过顶部状态栏的「模拟场景」切换器即可零配置验证以下全部边界状态：
1. **`normal`（正常运行）**：4 条通道（2 条 RS485 RTU + 1 条 Modbus TCP + 1 条 RTU over TCP）、6 台设备（5 台在线 + 1 台常规示例）、120+ 测点实时跳动、定时生成模拟 TX/RX 报文流。
2. **`comm_faults`（部分通信异常）**：模拟 1 台设备连续超时进入 `offline` 并触发 `5s` 降频探测、同总线另一台设备正常采集（验证隔离性）、某条件采集任务暂停显示 `paused` + 保留 `LastGoodValue`、出现 `invalid` 越界与 CRC 错帧、控制审计出现 `unknown_timeout`。
3. **`core_offline`（核心服务离线）**：模拟 EdgeLink 后端 `127.0.0.1:8080` 不可达，顶部状态栏与主工作区呈现离线告警横幅、实时刷新暂停提示与重试引导。
4. **`storage_degraded`（存储告警/降级）**：模拟磁盘剩余 `< 20MB` 导致 `storage_degraded = true`，历史写入暂停，控制下发按钮提示并模拟返回 `503 STORAGE_UNAVAILABLE`。
5. **`empty`（空数据初始态）**：模拟全新部署网关（0 通道、0 设备、0 模板、0 报文），验证全系统各页面的空状态引导与快捷新建入口。

---

## 7. 第一阶段开发实施与验收清单

待本设计方案评审确认后，按以下顺序实施第一阶段代码：

1. **工程骨架与静态资源本地化**：建立 `manifest.json`（草案占位，遵循 Extension-Host 规范）、`web/fonts/` 本地字体拷贝与许可证保留、`web/icon.svg`、`web/index.html`、`web/theme.js`、`web/style.css`。
2. **统一数据访问层与 Mock 引擎**：实现 `services/mock-seed.js`、`services/mock-adapter.js`、`services/data-client.js`，完成草稿/校验/Diff/发布/回滚状态机及 5 种模拟场景切换。
3. **公共组件与全局壳层**：实现 `format.js`、`components.js`、`app.js`（统一顶部服务状态栏、左侧 Mica 导航、全局横幅、Publish/Revisions 抽屉、Hash 路由与窄容器适配）。
4. **第一阶段四大核心视图**：依次实现 `views/overview.js`、`views/devices.js`（严格三栏）、`views/templates.js`、`views/diagnostics.js`。
5. **其余五大模块 IA 与基础交互原型**：实现 `views/rules.js`、`views/data.js`、`views/forwarding.js`、`views/slave.js`、`views/settings.js`。
6. **多维度自测与浏览器实测**：
   - 验证本地静态预览与 Extension Host 路径解析兼容性；
   - 验证明/暗主题切换、5 套强调色、1440×900 / 960×720 / 640×720 / 360×780 响应式断点、三栏折叠回流；
   - 验证 `normal` / `comm_faults` / `core_offline` / `storage_degraded` / `empty` 五态交互与控制台零报错。
