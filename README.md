# EdgeLink Workbench

EdgeLink 工业边缘采集网关的配置、监控、诊断与数据转发可视化工作台（GoDesk 插件）。

## 第一阶段原型状态

当前为 **第一阶段（P1）前端原型**：9 个路由全部可运行，其中运行概览、设备管理、设备模板、通信诊断提供完整交互，规则编排、数据管理、数据转发、从站映射、系统设置提供信息架构与基础交互。全部数据来自浏览器内的 **Mock 适配器**，不依赖真实 EdgeLink Core 后端；Mock 数据形状不构成服务端接口契约。

已实现：全局壳层与响应式断点、九路由、五模拟场景（normal / comm_faults / core_offline / storage_degraded / empty）、配置草稿的校验 / Diff / 发布 / 版本回滚 / 409 冲突合并、明暗主题与本地字体。

## 本地预览

```bash
# 在仓库根目录
python3 -m http.server 8080 --directory web
# 打开 http://127.0.0.1:8080/index.html#/overview
```

需要通过 HTTP 访问（不要用 `file://`）。可加 `?adapter=http` 切换预留的 HTTP 适配器骨架，但目前尚无真实后端。

### 使用 Extension Host

```bash
../Extension-Host/bin/ext run . --data-dir ./ext-data
../Extension-Host/bin/ext validate . && ../Extension-Host/bin/ext validate --strict .
```

默认监听 `http://127.0.0.1:5001`，管理页为 `/host/`。

## 测试

```bash
node tests/static-check.cjs          # 静态资源/ESM/安全 DOM/无外链
node tests/e2e.cjs                   # 126 项端到端验收（A–J）
node tests/verify-core.cjs           # 四个核心视图 132 项补充验收
node tests/final-shots.cjs           # 9 路由 × 明/暗最终截图回归（18 项）
node tests/scenario-matrix.cjs       # 5 场景 × 9 路由加载矩阵（45 项）
node tests/polish-shots.cjs          # UI 精修补充截图：960 devices / 390 overview / core_offline / empty
node tests/polish-tables.cjs         # 表格截断、数值对齐、诊断降噪定向验收（30 项）
node tests/polish-overview-checks.cjs # 概览 KPI、冻结态、危险按钮、日志着色定向验收
node tests/polish-shell-shots.cjs    # 壳层响应式与 960/390 顶栏截图
```

独立审计与回归脚本：`tests/_independent-verify.cjs`（84 项）、`tests/_audit-functional.cjs`（38 项）、`tests/_fix-verify.cjs`（16 项）、`tests/_audit-merge-ui.cjs`（409 三方合并）。

测试依赖本机 Playwright 与 Chromium，解析逻辑见 `tests/pw.cjs`：它会优先选择与已安装 Chromium revision 匹配的 Playwright，无匹配组合时给出包含候选路径与 revision 的明确错误。若需要指定浏览器（例如 Playwright 期望的 revision 未安装，但本机已有可用的 headless shell），设置环境变量：

```bash
PW_CHROMIUM_EXECUTABLE=/home/user/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell \
  node tests/final-shots.cjs
```

所有测试脚本统一通过 `tests/pw.cjs` 的 `launchChromium(playwright, opts)` 启动，`PW_CHROMIUM_EXECUTABLE` 会自动作为 `executablePath` 传入。截图输出到 `tests/screenshots/`，报告输出到 `tests/reports/`（均不纳入版本控制）。

## 文档

- [UI/UX 设计规范与第一阶段规划](docs/ui-design-spec.md)
- [第一阶段工程实现契约](docs/p1-engineering-contract.md)
- [第一阶段实现报告](docs/p1-implementation-report.md)

## 目录

```text
manifest.json        插件清单（web + lua 入口）
lua/init.lua         第一阶段 Lua 占位入口（健康检查）
web/                 前端：壳层、视图、服务层、样式、本地字体
tests/               静态检查、E2E、核心视图验收
docs/                设计与实现文档
```

## License

MIT
