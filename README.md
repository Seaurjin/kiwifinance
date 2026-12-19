# Kiwi Finance

AI 原生的个人财务数据层。

> **一句话定位**：记录极简到只需截个图；分析强到可以用一句话生成任何报表；数据随时可以交给你自己的 AI。

## 三条不可违背的原则

1. **数字永远不来自模型** —— LLM 只输出「查询规格」，计算由确定性引擎完成，每个数字可点击溯源
2. **多币种是地基，不是功能** —— 第一行 schema 就带原币种 + 汇率 + 本位币
3. **用户的数据属于用户** —— MCP 连接、全量导出、Skill 导出三条通道永远开放

## 当前状态

**确定性内核 + 前后端 + MCP Server + Planner + 账号隔离 + 评测 + 部署配置已就位**（467 个测试，typecheck 干净）。

> 运行成本按「验证前」配置压到了**每月约 $5**，升级路径有文档：[`docs/08-deploy.md`](docs/08-deploy.md)。

详细步骤见 **[`docs/05-how-to-run.md`](docs/05-how-to-run.md)**。

```bash
pnpm install
pnpm dev        # API on :8787，内存账本，已填充演示数据
pnpm dev:web    # Web on :5173
pnpm dev:landing # 落地页 on :5174
pnpm dev:ios    # iOS —— 需要装有 Xcode 的 Mac
pnpm dev:mcp    # MCP Server on :8788/mcp
```

| 任务 | 状态 |
|---|---|
| Report Spec JSON Schema + 校验器 | ✅ `@kiwi/report-spec` |
| 指标引擎 + 黄金数据集 | ✅ `@kiwi/metrics`（逐个手算核对） |
| 多币种数据模型定稿 | ✅ `@kiwi/core` + `@kiwi/ledger` + `@kiwi/store` |
| ModelRouter 契约 | ✅ `@kiwi/model-router`（中国合规路由在构造期强制） |
| Narrator 事实约束守卫 | ✅ 把 FR-ANA-06 变成可执行的门 |
| 后端 API | ✅ `@kiwi/api`（SQLite 持久化、报表、捕获、导出） |
| Web 前端 | ✅ `@kiwi/web`（已运行并截图验证） |
| iOS 前端 | ⚠️ `@kiwi/mobile` 源码完成且类型检查通过，**未实机运行**（需 Mac） |
| 8 / 8 个标准报表 | ✅ 全部可用 |
| 指标库 | ✅ 20 个（原计划 12 个） |
| **MCP Server** | ✅ `@kiwi/mcp`，7 个工具，真实协议联调通过 |
| Skill 导出 | ✅ 报表 → agentskills.io 规范的三文件包 |
| **自然语言报表** | ✅ `@kiwi/planner`（一句话 → Report Spec → 引擎算数；中英文；无 Key 可跑） |
| **账号与数据隔离** | ✅ `@kiwi/auth`（token 校验 + 会话续期 + 每接口按用户收敛；Postgres RLS schema 就绪）⏸ 需 Supabase 项目 |
| **一处改名** | ✅ `@kiwi/brand`（改 `brand.json` 一个文件 + 跑测试即完成改名）|
| **Gemini 提取** | ✅ `@kiwi/model-router`（零工具权限、严格 schema、图片端点、stub 兜底）⏸ 需 API Key |
| **评测与注入对抗** | ✅ `@kiwi/eval`（20 条收据 + 32 条注入，`pnpm eval`）⏸ 92% 那道门需 Key |
| **iOS 原生 target 自动生成** | ✅ Expo config plugin（prebuild 已跑通）⏸ 首次构建需 Mac/EAS |
| **部署配置** | ✅ **Railway IaC**（API+MCP 一个服务，US West）+ **Cloudflare Pages**（静态站，免费）；`@kiwi/telemetry` 无 SDK，财务数据不出进程 ⏸ 需 `railway config apply` |
| **模型花费上限** | ✅ 月度预算 + 单用户每日次数，超了退回解析器而不是报错 |
| **收据图存储** | ✅ `@kiwi/storage` → **Cloudflare R2**（签名链接、30 天桶级自动删除）⏸ 需 R2 Key |
| **落地页 + 等候名单** | ✅ `@kiwi/landing`（推荐码，端到端跑通）⏸ 需域名 |
| MCP OAuth 2.1 + 动态注册 | ⬜ 需要部署授权服务器（当前为作用域 bearer token） |
| 500+ **真实**收据评测集 | ⬜ 需要真实票据素材（当前是 20 条合成样本）|
| AI 提取准确率 ≥ 92% 验证 | ⬜ 需要 API Key |
| iOS 原生扩展（Share Extension / App Intents / Widget） | ⚠️ Swift 源码 + Xcode 接入步骤已完成，**未编译**（需 Mac）|

代码说明见 [`packages/README.md`](packages/README.md) 与 [`apps/README.md`](apps/README.md)。

## 文档

| 文档 | 内容 |
|---|---|
| **[`docs/08-deploy.md`](docs/08-deploy.md)** | 部署：API/MCP 上 Fly（美国区）、Web 上静态托管、监控与「财务数据不出进程」的规则 |
| **[`docs/07-supabase-setup.md`](docs/07-supabase-setup.md)** | 账号体系要 Dave 做的那几步：建项目、跑 RLS schema、打开两种登录 |
| **[`docs/06-roadmap.md`](docs/06-roadmap.md)** | **Sprint 1 工作板** —— 已定决策（R-n）、任务与状态（S-n）、等 Dave 的账号与成本（W-n）|
| **[`docs/05-how-to-run.md`](docs/05-how-to-run.md)** | **如何运行与测试** —— 网页版 5 分钟跑起来、测试、MCP 联调、iOS 真机与 TestFlight、常见问题 |
| **[`docs/PRD.md`](docs/PRD.md)** | **产品需求文档 —— 需求的唯一真源。**编号化的功能/非功能需求、验收标准、发布计划、待决策项 |
| [`docs/00-project-prompt.md`](docs/00-project-prompt.md) | 可直接粘贴给任何 AI 的项目上下文 prompt（自包含） |
| [`docs/01-market-research.md`](docs/01-market-research.md) | 市场与竞品调研：咔皮记账拆解、海外/中国/华人东南亚三个市场、定位支柱、风险清单 |
| [`docs/02-product-and-dev-plan.md`](docs/02-product-and-dev-plan.md) | 功能范围、技术栈、单位经济、四阶段开发计划与决策门、定价 |
| [`docs/03-ai-native-architecture.md`](docs/03-ai-native-architecture.md) | **技术骨架**：捕获层、多币种账本内核、指标引擎、Report Spec、Skill 化、MCP Server、成本分层 |
| [`docs/04-model-strategy.md`](docs/04-model-strategy.md) | **模型选型双轨**：海外（Gemini / OpenAI）与中国（国产已备案模型）两套组合、价格表、合规约束、ModelRouter 抽象层 |

## 架构一览

```
packages/                                    apps/
  core          金额 · 币种 · 汇率 · 周期      api      Fastify REST
  ledger        实体 · 不变量 · schema         web      React + Vite
                                             landing  落地页 + 等候名单
  store         SQLite 持久化                  mobile   Expo（iOS 优先）
  metrics       指标引擎 —— 唯一产数字的地方        mcp      远程 MCP Server
  report-spec   Spec 契约 · 执行器 · 守卫
  planner       一句话 → Report Spec
  auth          谁在问 · 会话 · 作用域
  brand         产品名（唯一来源）
  storage       收据原件 · R2
  telemetry     错误与事件（财务数据不出进程）
  model-router  任务契约 · 双轨路由
  client        API 客户端 + 展示层（两端共用）
```

前后端都不算数：向 API 要一份**事实集**，渲染拿到的 block。每个数字自带单位、币种、口径和背后交易的 id —— 点一下就能展开。

核心机制是 **text-to-spec, not text-to-answer**：模型产出查询规格，引擎产出数字。

## 市场优先级

1. **海外英文市场**（美/加/英/澳）— iOS 优先，多币种从第一天可用
2. **中国大陆** — Phase 4
3. **华人 / 跨境人群** — 首发市场内最容易口碑引爆的种子人群

## 文档关系

- **`PRD.md` 是需求真源** —— 要改需求，改这里，条目都有编号（如 `FR-CAP-03`、`D-1`）
- `01`–`04` 是**依据文档**，记录调研过程与设计推导，供追溯为什么这么定
- `00-project-prompt.md` 是**给 AI 的上下文**，产品决策变更时同步更新

## 下一步

见 **[`docs/06-roadmap.md`](docs/06-roadmap.md)**：Sprint 1 的 8 步已全部完成，Apple、Railway、R2 三样你已经有了。Lean 配置下还要开的只剩 **Gemini Key**（可选）和 **Supabase 免费项目**（§4，首年约 $60）。
