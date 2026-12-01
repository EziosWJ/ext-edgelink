# 第一阶段 UI 精修规格（P1 UI Polish）

- 文档状态：待实施
- 依据：2026-12-01 前端视觉审查（1440 / 960 / 390 × 9 路由 × 明/暗 + `comm_faults` / `core_offline` / `empty` 场景截图）
- 上位规范：[ui-design-spec.md](ui-design-spec.md)（视觉令牌、密度、语义双通道）、[p1-engineering-contract.md](p1-engineering-contract.md)
- 范围：**仅视觉与布局层**。不新增业务功能，不修改 Mock 数据形状、`dataClient` 接口或路由。

---

## 0. 全局约束（所有任务必须遵守）

1. 只用 `--godesk-*` / `--el-*` 令牌，禁止新增写死颜色；新增类名统一 `el-` 前缀。
2. 保持原生 ES Modules + 原生 DOM + CSS，不引入任何依赖、CDN 或构建步骤。
3. 不得删除或重命名现有 `data-testid`；如需新增元素，可增加新 testId。
4. 左侧强调色竖条仅允许出现在 `.el-nav-item.is-active::before`（规范 §3.1(2)），表格选中行不得使用竖条。
5. 语义双通道（色 + 图标/形状 + 中文）不得被削弱：降噪只针对“正常态”，异常态必须保留徽章。
6. 所有动效遵守 `@media (prefers-reduced-motion: reduce)` 关闭；`forced-colors` 下不得丢失信息。
7. 明/暗两套主题都必须验收。
8. 以下回归必须保持通过：`node tests/static-check.cjs`、`node tests/e2e.cjs`、`node tests/verify-core.cjs`、`node tests/scenario-matrix.cjs`、`node tests/final-shots.cjs`。若断言依赖了被本规格有意修改的文案/结构，同步更新断言并在交付说明中逐条列出。

---

## 1. 前置任务：测试工具可移植性（T0）

**问题**：`tests/pw.cjs` 优先加载的 Playwright（chromium revision 1255）在本机没有对应浏览器，`final-shots.cjs` 等直接报错；本机实际已安装 `chromium-1243` / `chromium_headless_shell-1243`。

**要求**
- `resolvePlaywright()` 只在 `hasInstalledChromium(revision)` 为真时返回候选；全部不匹配时，抛出包含候选路径与所需 revision 的清晰错误，而不是返回一个必然 launch 失败的 fallback。
- 新增环境变量 `PW_CHROMIUM_EXECUTABLE`：设置后，所有测试脚本 `chromium.launch({ executablePath })` 使用它。在 `pw.cjs` 导出 `launchChromium(playwright, opts)` 统一封装，各测试脚本改用该函数。
- README「测试」节补充上述环境变量说明。

**验收**：本机 `node tests/final-shots.cjs` 可直接运行通过（不需要手工改脚本）。

---

## 2. P0 — 明显观感问题

### P0-1 表格列在 1440 下被截断

**现状**
- `#/devices` 中栏设备表最后一列「最后成功时间」只显示 `09:`（右侧检查器挤压）。
- `#/rules` JSON 规则表「条件摘要」被截断，冷却 / 启用 / 最近触发列完全不可见。

**要求**
- 在 `components.js` 的表格列定义中新增可选字段 `priority`（`1` 必显，`2` 次要，`3` 可隐藏），渲染为 `th/td` 上的 `data-priority`。
- 在 `style.css` 中基于已有容器查询为表格容器（`.el-table-wrap` 或其父视图容器）添加规则：容器宽度不足时依次隐藏 `data-priority="3"`、`"2"` 的列。阈值由实现者按实际列宽确定，但须满足下方验收。
- 「ID + 名称」类列合并为两行单元格（主文本 + `12px muted mono` 副文本），减少列数。适用：`#/rules` 规则 ID/名称、`#/devices` 设备名称/ID（已是同格，确认不换行溢出）。
- 被隐藏列的信息必须仍可在右侧详情/检查器中看到。

**验收**
- 1440×900 下：`#/devices` 选中通道时设备表无截断单元格，不出现表格内横向滚动；`#/rules` 至少可见「规则 / 动作类型 / 条件摘要 / 启用」四列，且条件摘要以省略号截断并带 `title` 完整文本。
- 960×720 下不出现页面级横向溢出（已有 scenario-matrix 断言保持通过）。

### P0-2 概览中区比例

**现状**：`#/overview`「通道负载矩阵」与「通信吞吐与耗时趋势」等宽，左表通道名、ID 被截为 `1号 RS485 电表…` / `ch_rs…`，右图大量留白。

**要求**
- 宽屏（容器 ≥ 1160px）中区改为 `grid-template-columns: minmax(560px, 1.45fr) minmax(360px, 1fr)`；更窄时维持现有单列/回流行为。
- 矩阵「通道 / 模式」列：通道名完整显示（单行，超长才省略），ID 与端口作为第二行 `12px muted mono`。

**验收**：1440 下 4 条种子通道名称（如「1号 RS485 电表总线」）与 ID（`ch_rs485_1`）完整可见。

### P0-3 数值列右对齐

**现状**：表格组件已支持 `align: "right"` 并会自动添加 `.el-num`，但各视图多数数值列未声明，导致工程值、Raw、耗时、成功率左对齐。

**要求**：为以下列声明 `align: "right"`（表头同步右对齐），并确认 `.el-num` 带 `font-variant-numeric: tabular-nums`：
- `#/data` 实时快照：工程值、Raw；故障/审计中的持续时长。
- `#/diagnostics` 报文流：序号、耗时。
- `#/overview` 通道矩阵：设备 / 成功率、P95。
- `#/devices` 设备表：任务、连续失败、成功率；测点表：当前值、原始值。
- `#/forwarding` 绑定测点：当前值；`#/slave` 映射表：状态寄存器、质量寄存器。
- 值与单位同格时，单位使用 `muted` 小一号，紧跟数值右侧。

**验收**：上述列在明/暗下数值右缘对齐，小数点位置可比较。

### P0-4 「最后有效值 / 时间」单元格

**现状**：`#/data`（`views/data.js` `lastGoodCell`）值在左上、时间在右下，视觉错位。设备测点表同类单元格也需检查。

**要求**
- 改为纵向两行、同一对齐方式：第一行值（正文字号，mono），第二行时间（`12px muted mono`）。
- 当质量为 `good` 且最后有效值与当前值相同：整格弱化为 `muted`（仍显示，不删除）。
- 当质量非 `good`：保持规范要求的高亮提示（warning 语义色 + 图标），不得以 `0` 替代。

**验收**：1440 下该列每行高度与相邻列一致，无内容掉到第二行右侧。

### P0-5 危险操作与状态矛盾按钮

**现状**
- `views/forwarding.js` 「清空队列」、`views/settings.js` 「停止服务」为实心红 `el-btn--danger`，成为页面最高视觉权重。
- 服务运行中时「启动服务」仍为蓝色可点主按钮；同理停止态下「停止服务」应不可点。

**要求**
- 页面常驻的危险操作改为已有的 `el-btn--danger-ghost`；实心 `el-btn--danger` 只用于确认弹窗内的最终确认按钮。
- 设置页服务操作按当前服务状态启用/禁用：运行中禁用「启动」；已停止禁用「停止」「重启」。禁用按钮带 `title` 说明原因。主按钮（primary）只给当前状态下最合理的那个动作，或全部用默认样式。
- 全局排查其它视图中常驻的实心危险按钮，统一处理并在交付说明中列出。

**验收**：任一页面首屏视觉最强的元素不再是危险按钮；e2e 中涉及这些按钮的流程仍可完成。

---

## 3. P1 — 层级与密度

### P1-1 概览 KPI 卡片

- 分式读数 `4 / 4` 改为：分子正常大字号，`/分母` 作为同一行较小 `muted` 字号，去掉空格（建议 DOM：`<span class="el-metric-value">4</span><span class="el-metric-denom">/4</span>`）。
- 次要说明文本 `line-clamp: 2`，完整内容放 `title`。
- 6 张卡片等高；进度条/分布条固定贴卡片底部（flex column + `margin-top: auto`）。

**验收**：1440 下 6 张卡片高度一致，「网关资源预算」不超过 2 行说明文字。

### P1-2 故障列表与控制审计压缩

- `el-overview-fault-row` / `el-overview-audit-row`：内边距 `8px 12px`；ID、时间、来源统一 `12px mono muted`；正文 `13–14px`。
- 目标：单条约 56–64px（原约 100px）；`unknown_timeout` 高亮行保持醒目且警示文本不被截断。

### P1-3 通信诊断降噪

- 结果列：`ok` 行不显示彩色徽章，改为小号 muted 圆点或留空（保留 `aria-label`/`title` “成功”）；非 ok（`timeout` / `crc_err` / `exception` / `io_err`）保留徽章 + 行语义底色。
- 方向列：TX 与 RX 用不同的弱语义色（例如 TX 使用 `--godesk-info`，RX 使用默认前景），保留箭头与文字。
- Hex 列：修正与同行其它单元格的基线不一致（检查 `line-height` / `vertical-align`）；单元格 `title` 提供完整帧；列宽在宽屏下优先分配给 Hex。
- 顶部 5 个筛选下拉：选中「全部」时显示为「全部通道 / 全部设备 / 全部方向 / 全部结果 / 全部功能码」（已有 `title` 字段，可直接作为 label），或在控件前增加可见前缀标签。

**验收**：`normal` 场景下报文流首屏中，彩色徽章只出现在异常行；5 个筛选器无需悬停即可分辨。

### P1-4 徽章节制

- 原则：每行/每张卡片 **最多 1 个** 语义色徽章（表达状态）；其余属性降级为 `muted` 文本，以 ` · ` 分隔。
- `#/forwarding` 左侧目标卡片：保留连接状态徽章；协议、策略、ACK 语义改为一行 muted 文本。
- `#/slave` 映射表：去除重复信息（「只读」与 `ro`、「保持寄存器」+`03`+`holding` 只保留一种主表达，另一种进 `title`）。
- `#/rules`：动作类型徽章保留，但四种动作类型需在图标上可区分（现全部同一浅蓝底，依靠图标与文字区分即可，不新增颜色）。

### P1-5 工具栏不换行

- `#/devices` 左栏：搜索框 `flex: 1`，「新建」改为图标按钮（带 `aria-label` 与 tooltip）与搜索同一行；placeholder 完整可见（可缩短为「搜索通道 / 设备 / 从站」）。
- `#/templates` 左栏：「新建模板 / 导入 JSON / 复制升版」保持一行，次要动作收入「更多」菜单或改图标按钮。

**验收**：1440 与 960 下两个左栏头部均为单行。

### P1-6 表单间距

- `#/templates` 概览页：信息表与下方「模板名称」表单之间至少 `16px`；全局表单分组统一 `gap: 16px`，字段内 label→input `6px`，input→help `4px`。

### P1-7 趋势图参考线

- `components.js` 图表已有 `el-chart-grid`，在截图中几乎不可见：网格线使用 `color-mix(in srgb, var(--godesk-fg) 8%, transparent)`。
- 左侧增加 3 个 Y 轴刻度（最小 / 中值 / 最大，`11px mono muted`），绘图区左侧相应留白。

---

## 4. P2 — 状态与响应式

### P2-1 核心离线“冻结”态

- 只保留全局离线横幅；`#/overview` 视图内重复的「核心服务离线 · 数据已冻结」横幅改为页头右侧的小型状态标签（例如「已冻结」warning 徽章 + 最后已知时间），其它视图同样处理。
- 离线时数据区根节点加 `.is-stale`：KPI 读数、表格数值 `opacity: .65`；图表折线与面积 `filter: grayscale(1)` 并停止实时追加。
- 不影响已有离线禁用逻辑与 scenario-matrix 的横幅断言（如断言基于视图内横幅 testId，则保留 testId 于新状态标签上）。

### P2-2 空状态

- `#/overview` `empty` 场景：引导卡片在工作区水平居中，最大宽度 `720px`，上下留白适中。
- 内容改为 3 步引导：① 新建通信通道 → ② 导入设备模板 → ③ 添加设备实例；每步显示完成态（基于现有数据计数，全空时全部未完成），主 CTA 指向第一个未完成步骤。

### P2-3 960 顶栏单行

- 容器 `< 1100px`：场景模拟下拉收入右侧「更多」菜单；「校验 / 发布 / 历史」仅显示图标（保留 `aria-label` 与 tooltip）。
- **验收**：960×720 顶栏高度 = 设计值 42px（单行）。

### P2-4 窄屏概览

- 容器 `< 600px`：KPI 网格 `repeat(2, minmax(0, 1fr))`，隐藏次要说明行（保留读数、单位、分布条）。
- 顶栏场景下拉在 `< 600px` 收入菜单，品牌区与服务状态胶囊优先。
- **验收**：390×844 下 6 个 KPI 总高度不超过一屏的 60%。

### P2-5 设备检查器紧凑表单

- `#/devices` 右侧检查器「时序预算」等表单：容器宽度 ≥ 300px 时采用 label 左 / input 右两列网格（`grid-template-columns: minmax(0, 1fr) 120px` 或相近），帮助文本收入字段旁 `ⓘ` 图标的 tooltip（键盘可聚焦，`aria-describedby` 关联）。
- 校验错误文本仍需常显，不得只放 tooltip。

### P2-6 日志级别着色

- `#/settings` 日志尾部：`[WARN]` 使用 warning 文字色，`[ERROR]` 使用 danger 文字色并加淡语义底（使用已有 `--el-tint-*` 令牌）；`[INFO]` 保持默认。

---

## 5. 可选精致度（时间允许再做，不阻塞交付）

- O-1 表格 hover 与选中统一使用强调色 selected 底色，选中行文字加粗（不加竖条）。
- O-2 KPI 数值变化时 150ms 底色闪烁（reduced-motion 关闭）。
- O-3 首帧与场景切换时骨架占位替代空白。
- O-4 品牌区去掉副标题「边缘采集工作台」，只保留 EdgeLink（副标题进 `title`）。

---

## 6. 交付与验收

1. 实施顺序：T0 → P0 → P1 → P2 →（可选）O。每完成一个优先级跑一次全量回归。
2. 交付说明（追加到 `docs/p1-implementation-report.md` 新章节「UI 精修」）必须包含：
   - 每个条目编号的完成状态（完成 / 部分 / 未做 + 原因）；
   - 修改过的测试断言清单及原因；
   - 回归命令与结果（退出码、通过数）。
3. 截图证据：用 `tests/final-shots.cjs` 重新生成明/暗 9 路由截图；另补 960×720 `devices`、390×844 `overview`、`core_offline` 与 `empty` 下的 `overview` 截图（可扩展 `final-shots.cjs` 或新建 `tests/polish-shots.cjs`）。
4. 不提交 git、不打包 `dist/`，除非另行要求。
