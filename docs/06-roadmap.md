# Kiwi Finance — Sprint 1 工作板

> 立项日 2026-12-19 · 发布目标 **2027-03-30**（Web + iOS）
> 这份文档是**执行看板**：决策在上半部分（编号 R-n，已定即不再讨论），任务在下半部分（编号 S-n），
> 需要 Dave 本人出面的事项全部集中在 §4，带成本。
>
> 需求真源仍然是 [`PRD.md`](./PRD.md)。本文只记录「做什么、什么时候做、谁挡着」。

---

## 1. 目标

| | 目标 | 说明 |
|---|---|---|
| **发布** | 2027-03-30，Web + iOS 同时 | 距今约 14 周 |
| **收入（基准）** | 6 月 **$4,000–5,000 MRR** | 按 Plus $59.99/年、Pro $119.99/年折算，约需 800–1,000 名付费用户 |
| **收入（冲刺）** | 6 月 **$10,000 MRR** | 需要付费转化显著高于 PRD 假设的 3% |

---

## 2. 已定决策（R-n）

| # | 决策 | 关联 PRD 待决项 |
|---|---|---|
| **R-1** | 发布范围只含 **Free / Plus / Pro 三档订阅**。银行聚合、家庭共享、Android、邮件转发入账、中国版**一律推到 6 月之后** | 关闭 D-8（邮件解析，推迟）|
| **R-2** | **单本位币，可切换**。不做双本位币并存视图 | **关闭 D-2** |
| **R-3** | MCP **只读能力进 Plus**；**写入 MCP 与个人 API 进 Pro** | **关闭 D-3** |
| **R-4** | iOS 构建走 **Expo EAS 云构建**，不本地出包 | 确认 D-1 选 Expo |
| **R-5** | 海外模型 **只用 Gemini**，经 ModelRouter 调用，失败时回落到**确定性 stub**（不接 OpenAI 做容灾） | **关闭 D-5**；同时改变了现有路由表里的 OpenAI fallback |
| **R-6** | 产品名**暂定沿用 "Kiwi Finance"**，但改名必须是**一处配置改完**的操作（见 [`packages/brand/README.md`](../packages/brand/README.md)）| 缓解 D-7（商标仍需 Dave 去查）|
| **R-8** | 部署栈：**Railway**（API + MCP 同一个服务）+ **Cloudflare Pages**（两个静态站，免费）+ **Cloudflare R2**（收据图，30 天自动删除）。数据库暂不从 Supabase 搬到 Railway Postgres —— 理由见 [`08-deploy.md`](./08-deploy.md) | — |
| **R-9** | **验证前一切走免费档/最低档**，有付费用户再升。模型按量但有**硬上限**（$10/月 + 单用户每天 50 次），超了退回确定性解析器而不是报错 | — |
| **R-7** | 工程纪律：分支 `claude/kiwi-finance-research-plan-9tnwgk`；**一步一提交**；`pnpm test` 与 `pnpm typecheck` 必须绿；密钥一律走环境变量并登记在 `.env.example`；**不开 PR、不合 main** | — |

### 仍然悬而未决

| # | 议题 | 何时必须定 |
|---|---|---|
| **D-4** | 免费档额度（30 次识别 + 3 报表是否合适）| 内测拿到数据后，上架前 |
| **D-6** | 两段式提取对照实验（可能让提取成本降一个量级）| S-5 评测跑通后再评估 |
| **D-7** | "Kiwi" 商标与 App Store 重名 | **越早越好** —— 见 §4 |

---

## 3. Sprint 1 任务（S-n）

| # | 任务 | 状态 | 卡在谁 |
|---|---|---|---|
| **S-1** | 本文档：工作板 | ✅ 完成 | — |
| **S-2** | 单一产品名配置（显示名 / Bundle ID 前缀 / URL scheme / 网页标题 / MCP 服务名）+ 防硬编码测试 + 改名文档 | ✅ 完成 | — |
| **S-3** | 账号与数据隔离（FR-ACC-01/02）：Supabase Auth（magic link + Sign in with Apple）、全表 RLS、API 与 MCP 校验 token 并按用户收敛查询、SQLite 保持本地优先（步骤见 [`07-supabase-setup.md`](./07-supabase-setup.md)）| ✅ 代码完成 | ⏸ 建 Supabase 项目需 Dave |
| **S-4** | Gemini 提取接入 ModelRouter：服务端持密钥、图片端点承接 Share Extension outbox、模型零工具权限、严格 schema、stub 兜底 | ✅ 代码完成 | ⏸ Gemini API Key 需 Dave |
| **S-5** | 评测框架：逐字段准确率、20 条合成样本、30+ 条注入用例，CI 在准确率 < 92% 或任一注入被突破时失败（`pnpm eval`）| ✅ 框架完成 | ⏸ 真实准确率跑分需 Key |
| **S-6** | Expo config plugin（Share Extension / Widget / App Intents）+ `eas.json` 构建档位 | ✅ 代码完成（prebuild 已跑通并逐项核对生成的工程）| ⏸ 首次构建需 Expo + Apple 账号 |
| **S-7** | 部署配置：**Railway IaC**（api / mcp / web / landing 四服务，US West）、Sentry 与 PostHog 走环境变量（步骤见 [`08-deploy.md`](./08-deploy.md)）| ✅ 配置完成 | ⏸ 需 `railway config apply` |
| **S-9** | **收据图存 Cloudflare R2**：签名链接读取、30 天桶级自动删除（NFR-S-04）、交易详情可看原件（FR-CAP-09）| ✅ 代码完成 | ⏸ R2 Key 需 Dave |
| **S-10** | **降本到 Lean**：API+MCP 合成一个服务、静态站上 Pages、Supabase 免费档 + 每日保活、全部免费档 | ✅ 完成 | ⏸ 需 apply |
| **S-11** | **模型花费硬上限**：月度预算 + 单用户每日次数，超了退回解析器（不报错），花费记表重启不清零 | ✅ 完成 | — |
| **S-8** | 落地页 + 等候名单（含推荐码） | ✅ 完成并跑通（本地 SQLite；Postgres 建表与 RLS 已就绪）| ⏸ 域名需 Dave |

> 状态口径：**✅ 代码完成** = 已写、已测、已提交，但**未在真实账号或密钥下跑过**。
> Sprint 1 的边界就是「不开账号、不花钱、不碰真实密钥」，所以「卡在谁」那一列里的每一条都停在同一处 —— §4。
> 每完成一步就回来改这张表。

### Sprint 1 结果

| | |
|---|---|
| 提交 | 13 次（一步一提交；含 Railway + R2 + 降本三轮追加）|
| 测试 | **467 个通过**（Sprint 1 开始时 273）|
| typecheck | 干净（根 + web + landing + mobile 四处）|
| 新增包 | `@kiwi/brand`、`@kiwi/auth`、`@kiwi/eval`、`@kiwi/telemetry`、`@kiwi/storage` |
| 成本 | **首年约 $60**（Lean 配置），升级路径有文档 |
| 新增应用 | `@kiwi/landing` |
| 实跑验证过的 | 改名演练（整套测试在另一个产品名下照样绿）· 带鉴权的网页端 · `expo prebuild` 生成的 Xcode 工程逐 target 核对 · 等候名单端到端 · 生产环境缺鉴权时启动即失败 · 静态服务器（含目录穿越）· Railway IaC 文件对着真实 SDK 类型检查通过 |
| **没跑过的** | Swift 编译（无 macOS）· `docker build`（无 daemon）· `railway config plan`（无账号）· R2 签名（无 Key）· 真实模型准确率（无 Key）· 活库上的 RLS（无 Postgres）|

写测试的过程里抓到 4 个真 bug（都已修并加了回归测试）：分类名与问题主题同名会把报表过滤空、部分账本的报表里收入显示 0、确定性解析器会把注入文本里的数字当成金额、`<script>` 标签会随商家名进入账本。

---

## 3b. 一月「地基与等候名单」（按商业计划）

闸门 **Jan 31**:800 人等候名单 + **第一个 TestFlight 构建能装上**。

| | 做了什么 | 文档 |
|---|---|---|
| **等候名单 + 邀请码** | 早已就绪(S-8);这一轮加了「从哪个页面注册的」,二月要靠它判断哪类页面值得继续写 | — |
| **Sign in with Apple** | 原生表单 + nonce,会话存 Keychain,邮箱验证码兜底 | [`10-testflight.md`](./10-testflight.md) |
| **每日备份** | `VACUUM INTO` 快照 → gzip → R2,GitHub Actions 定时,**恢复脚本真的跑过** | [`09-backup-and-restore.md`](./09-backup-and-restore.md) |
| **SEO 地基** | robots、sitemap、canonical、结构化数据,外加 4 个细分页面(静态 HTML,不靠 JS) | — |

**模型先不接**:按 Dave 的决定,现在只用确定性解析器,不上模型 key(DeepSeek vs Qwen intl 发布前再定)。所以 `capture accuracy ≥ 92%` 这条留在**二月**。

**没验证的**:Swift 没编译、真机没跑过、EAS 没构建过、Railway 和 Pages 都没部署过 —— 这台机器上没有这些账号的凭据。

---

## 4. 等 Dave 的事项

按**阻塞程度**排序。前三项不解决，3 月 30 日发布不成立。

| # | 事项 | 为什么卡 | 成本 | 状态 |
|---|---|---|---|---|
| **W-1** | **Apple Developer Program** | TestFlight、上架、Sign in with Apple 都要它 | $99/年 | ✅ **Dave 已有** |
| **W-9** | **Railway**（API + MCP + 两个静态站） | 后端必须公网可达且 HTTPS，否则 TestFlight 装到别人手机上就是死的 | 按用量，四个小服务约 **$10–20/月** | ✅ **Dave 已有** |
| **W-10** | **Cloudflare R2**（收据图） | 不配就不存图，详情页没有原件可看（FR-CAP-09）| 存储 $0.015/GB/月，**出流量免费**；1 万张收据约 **$0.3/月** | ✅ **Dave 已有** |
| **W-2** | **Gemini API Key** | 产品核心价值「截图即记账」现在还没被真实验证过 | 按量。单用户年成本约 **$5**；跑一轮评测 **不到 $1** | ⬜ 待开 |
| **W-3** | **Supabase 项目** | 账号体系、RLS 都落在它上面 | Free 档可完成全部开发；上线建议 **Pro $25/月** | ✅ **已建**（`kiwi-finance`，us-east-1）；**Apple provider 还没配** |
| **W-4** | **Expo EAS** | 云构建 iOS 包（R-4） | 有免费档（构建排队）；付费档价格**上线前需核实** | ⬜ 待开 |
| **W-6** | **域名** | 落地页、等候名单、邮件发件域 | 约 **$10–15/年** | ⬜ 待开 |
| **W-7** | **商标与重名核查**（D-7）| 改名成本随时间指数上升。S-2 已把改名做成一处配置，但上架后再改是另一回事 | 自查免费 | ⬜ 待办 |
| **W-8** | Sentry / PostHog | 错误与行为监控 | 两家**免费档对这个体量都够用** | ⬜ 待开 |

### 两套配置的成本

| | **Lean（现在）** | **Launch（有付费用户后）** |
|---|---|---|
| Railway | **$5/月**（Hobby，含 $5 用量；开 Serverless 休眠） | 约 $15/月（拆成两个服务） |
| Cloudflare Pages | **免费** | 免费 |
| Cloudflare R2 | 约 **$0.3/月** | 随用量 |
| Supabase | **免费**（需每日保活） | **$25/月**（Pro） |
| Gemini | 按量，**硬上限 $10/月** | 按真实用量 |
| Expo EAS | **免费档** | 视排队时间决定 |
| Sentry / PostHog | **免费档** | 免费档通常仍够 |
| 域名 | **不要**（用 `*.pages.dev` / `*.up.railway.app`） | $10–15/年 |
| Apple | 已付 | 已付 |
| **月成本** | **约 $5**（不含模型用量） | 约 $40–55 |
| **首年** | **约 $60** | 约 $500+ |

**什么时候从 Lean 升到 Launch**：① 有付费用户（唯一真正的触发条件）② Supabase 被暂停过（保活没兜住）③ Railway 连续两个月超 $5 ④ 要公开发布（那时才需要自有域名）。

升级不是重写：拆 MCP 是配置文件里加一个 `service(...)`，Supabase 升 Pro 是点一下。

**三样已经有了**（Apple、Railway、R2）。Lean 配置下真正还要开的只剩 **Gemini Key**（可选，没有就走解析器）和 **Supabase 免费项目**；EAS 走免费档，域名先不买。

> ⚠️ 价格均为 2026-12 的估算，**签约前请逐项核实**。EAS 的档位价格我没有可靠来源，标注为待核实而不是写个数字进来。

---

## 5. 已知的到期风险

| 风险 | 时间点 | 处理 |
|---|---|---|
| **Gemini 3.7 Flash 的 $0.75/$3.75 是促销价，2026-12-31 之后恢复 $1.50/$7.50**（见 [`04-model-strategy.md`](./04-model-strategy.md)）| **12 天后** | 单位经济必须按**正价**重算；不要拿促销价去做定价决策 |
| Swift 原生层从未编译 | S-6 首次 EAS 构建时暴露 | 预留修编译错误的时间，不要排在发布前一周 |
| 提取准确率未验证（PRD 决策门要求 ≥92%）| W-2 拿到 Key 当天就能知道 | 如果达不到 92%，D-6 的两段式方案要提前启动 |

---

## 6. Sprint 1 之后（尚未排期）

- 三档订阅与付费墙（FR-BIZ-01/02/03）、RevenueCat 接入
- Narrator 叙述生成（守卫已就绪，缺模型调用）
- MCP OAuth 2.1 + 动态注册（FR-OPN-04）
- 截图提取的端到端闭环（S-4 已留图片端点，需真实模型验证）
- 账号删除（FR-ACC-03，上架硬性要求）
