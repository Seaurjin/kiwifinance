# 部署 —— Railway + Cloudflare R2

> 关联：[`06-roadmap.md`](./06-roadmap.md) 的 **W-5**、**W-9**、**S-7**、**S-9**
> 配置文件已写好并提交。这里是把它们变成「线上」所需要的命令。
> 技术栈按你现有的来：**Railway 跑服务，Cloudflare R2 存收据图**。

---

## 为什么必须部署

TestFlight 一旦装到别人手机上，`localhost` 和局域网 IP 就都不通了。
**后端必须公网可达且是 HTTPS**，否则 iOS 测试这条路走不通。

---

## 两套配置：Lean 和 Launch

| | **Lean（验证前，现在用这套）** | **Launch（有付费用户后）** |
|---|---|---|
| API + MCP | **一个 Railway 服务**（同进程，`/mcp` 挂在 API 上），开 Serverless 休眠 | 拆成两个服务 |
| 网页 + 落地页 | **Cloudflare Pages**（免费） | 不变 |
| 数据库 | Supabase **Free**（需保活） | Supabase Pro |
| 域名 | `*.pages.dev` + `*.up.railway.app` | 自有域名 |
| 监控 | Sentry / PostHog 免费档 | 不变 |
| 模型 | Gemini 按量 + **$10/月硬上限** | 按真实用量调 |
| **月成本** | **约 $5**（Railway Hobby，含 $5 用量） | 约 $35–50 |
| **首年成本** | **约 $60**（Apple 已付） | 约 $500+ |

**什么时候升级**：

1. **有付费用户了** —— 这是唯一真正的触发条件
2. Supabase 免费项目被暂停过一次以上（保活没兜住）
3. Railway 用量连续两个月超 $5
4. 要做公开发布（那时需要自有域名）

升级不是重写：拆 MCP 是 `.railway/railway.ts` 里加一个 `service(...)` 并去掉 `KIWI_WITH_MCP`，Supabase 升 Pro 是点一下。

---

## 第一次部署：顺序不能换

第一次 `apply` 之所以会失败，九成是顺序错了。按这个来。

### 为什么 Supabase 必须排在 Railway 前面

`NODE_ENV=production` 且没配 Supabase 时，API **会拒绝启动**：

```
AuthError: No SUPABASE_URL or SUPABASE_JWT_SECRET is set,
and local development tokens are refused in production.
```

这不是 bug，是 [`packages/auth/src/verify.ts`](../packages/auth/src/verify.ts) 里故意写的：
线上**永远不会**悄悄退回「谁都能进」的开发模式。宁可起不来，也不能起来之后没有鉴权。

代价是：密钥没配好就 `apply`，容器会起不来 → 健康检查一直失败 → 反复重启。
所以 **Supabase 先建，密钥先设，最后才 apply**。

### 步骤

| # | 做什么 | 在哪里 | 卡住的话 |
|---|---|---|---|
| 1 | 建 Supabase 免费项目，拿 `SUPABASE_URL` 和 JWT Secret | Supabase 控制台 | 照 [`07-supabase-setup.md`](./07-supabase-setup.md) |
| 2 | 建 Railway 项目并连 GitHub 仓库 | Railway 控制台 | 分支选 `main` |
| 3 | `npm i -g @railway/cli` → `railway login` → `railway link` | 你的 Mac | `login` 会开浏览器 |
| 4 | **先设密钥**：`SUPABASE_URL`、`SUPABASE_JWT_SECRET` | 控制台 Variables，或 `railway variables --set` | 名字必须一字不差 |
| 5 | `railway config plan` —— **只读**，看它打算建什么 | 你的 Mac | 看到 service `app` + volume `kiwi-data` 才对 |
| 6 | `railway config apply` | 你的 Mac | 这一步开始计费 |
| 7 | 等构建完，验证（见下） | 你的 Mac | 失败看 Deploy Logs |
| 8 | 开 **Serverless** 休眠 | 控制台 → Settings → Deploy | 这个开关不在 IaC 里 |

### 验证

```bash
# 换成 Railway 给的域名
HOST=https://app-production-xxxx.up.railway.app

curl -s $HOST/health
# 期望：{"ok":true,"today":"2026-12-20","release":"<commit sha>"}

curl -s -o /dev/null -w "%{http_code}\n" $HOST/api/ledgers
# 期望：401 —— 没带 token 就该被拒，这说明鉴权真的在
```

`release` 不是 `dev` 就说明 `GIT_COMMIT` 传进去了，Sentry 里的报错能对上代码。

### 这一步**不要**设的东西

- **`GEMINI_API_KEY` 先别设**。不设的话抽取自动走确定性解析器（启动日志会写
  `extraction: deterministic parser`），功能在、花费为零。等准确率门槛（≥92%）过了再设。
- **R2 的四个变量先别设**。不设的话收据图「识别完不上传」（NFR-S-04），
  启动日志写 `receipts: not stored`。

两样都是**少配一个变量就安全降级**，不是少配一个变量就崩。

### 卷的权限

Railway 把卷挂成 **root 所有**。官方文档原话：非 root UID 的镜像
"will have permissions issues when performing operations within an attached volume"。
所以 `Dockerfile` 里**没有** `USER node` —— 这是故意的，进程只往卷里写一个文件。

真碰上了也不会让你猜：启动时会先检查 `KIWI_DB` 的目录能不能写，不能写就直接
报出路径、变量名和解法，而不是 SQLite 那句看不懂的 `unable to open database file`。

---

---

## Lean：一个 Railway 服务

| | |
|---|---|
| 跑什么 | `apps/api`，同时在 `/mcp` 提供 MCP |
| 配置 | [`.railway/railway.ts`](../.railway/railway.ts) |
| 区域 | `us-west2`（US West Metal）|

**为什么合并**：验证前把 API 和 MCP 分成两个服务，是花双倍的钱服务同一批「没有人」。
代价是 MCP 被打满时会影响 App —— 零用户阶段这个代价是零。

**开休眠**：Railway 控制台 → 服务 → Settings → Deploy → **Serverless**。
10 分钟没流量就停，下一个请求唤醒（首个请求会慢一点）。睡着时除了卷以外不计费。

⚠️ **别在 API 里做定时任务** —— Railway 是看**出流量**判断空闲的，自己 ping 自己的服务永远睡不着，$5 就兜不住了。所以 Supabase 保活放在 GitHub Actions。

```bash
npm i -g @railway/cli
railway login && railway link
railway config plan       # 先看它要改什么，只读
railway config apply      # 确认后执行
```

⚠️ **`railway.json` / `railway.toml` 已废弃**：新服务无法启用，已有文件 2027-01-01 后停止读取。所以用的是 Infrastructure as Code。

配置里的密钥全是 `preserve()`（值留在 Railway），**文件可以放心提交**。

---

## Lean：静态站上 Cloudflare Pages

免费，而且你已经在用 Cloudflare。两个站各建一个 Pages 项目：

| | 构建命令 | 输出目录 |
|---|---|---|
| `kiwi-web` | `pnpm install && pnpm build:web` | `apps/web/dist` |
| `kiwi-landing` | `pnpm install && pnpm build:landing` | `apps/landing/dist` |

Root directory 都填仓库根目录（monorepo 要在根上装依赖）。

或者本地推：

```bash
pnpm deploy:web
pnpm deploy:landing
```

SPA 回退和缓存/安全头走 Pages 原生的 `_redirects` / `_headers`（在 `apps/*/public/` 里，构建时自动进 dist）。

**环境变量**在 Pages 项目里设：`VITE_API_URL`（指向 Railway 给的 `*.up.railway.app`）、`VITE_SUPABASE_URL`、`VITE_SUPABASE_ANON_KEY`。
⚠️ `VITE_*` 是**构建期**变量，改了要重新部署才生效。

⚠️ **「直接上传 dist」这条路有个坑**：Pages 项目如果不是从 git 构建的，上面那三个变量就没有地方生效 —— 它们必须在**跑 `pnpm build:web` 的那台机器上**就已经设好，否则打出来的包里根本没有 Supabase 地址,登录界面不会出现,前端会退回开发用的本地 token。验证方法:

```bash
grep -c "supabase.co" apps/web/dist/assets/*.js   # 0 就是没打进去
```

所以要么把 Pages 项目接上 git 构建（推荐,变量在 Pages 里设一次就行）,要么每次本地构建前先 `export` 这三个变量。

---

## Lean：Supabase 免费档 + 保活

免费项目**约 7 天无活动就暂停**，暂停后从外面看就跟宕机一样。

[`.github/workflows/supabase-keep-alive.yml`](../.github/workflows/supabase-keep-alive.yml) 每天 ping 一次。
需要两个仓库 secret：`SUPABASE_URL`、`SUPABASE_ANON_KEY`。

没配就跳过（不会红），配了之后如果 ping 不通会**红给你看** —— 项目可能已经暂停了。

---

## 模型花费的硬上限

```
AI_MONTHLY_BUDGET_USD=10     # 全体用户，每自然月
AI_USER_DAILY_CALLS=50       # 单用户，滚动 24 小时
```

超了**不报错**，而是退回确定性解析器 —— 记账照样能用，只是读得差一点，接口里会明说（`withheld`）。
因为「运营方没预算了」不该变成「你记不了账」。

上限检查发生在**构建路由之前**：超了之后路由表里根本没有模型，没有任何代码路径能花钱。
花费记在 `ai_usage` 表里，**重启不会清零**。

---

## Cloudflare R2（收据图）

```bash
wrangler r2 bucket create kiwi-receipts
# 建 API Token：只给这一个桶的 Object Read & Write
railway variables --service app \
  --set R2_ACCOUNT_ID=... --set R2_BUCKET=kiwi-receipts \
  --set R2_ACCESS_KEY_ID=... --set R2_SECRET_ACCESS_KEY=...
pnpm r2:retention            # 应用 30 天自动删除，跑一次
```

端点推导自账号：`https://<ACCOUNT_ID>.r2.cloudflarestorage.com`，region 填 `auto`。

- **不配就不存**。NFR-S-04 的「识别后不上传」是默认行为
- **桶里永远不公开**，读取走几分钟过期的签名链接，且先验证这条交易是你的
- **30 天删除是桶上的规则**，由 Cloudflare 执行

R2 **出流量免费** —— 一张收据写一次、几年里偶尔看一眼，正好是出流量计费最疼的形状。

---

## 一个故意的行为

**没有配 Supabase 的生产环境启动会直接失败**：

```
AuthError: No SUPABASE_URL or SUPABASE_JWT_SECRET is set,
and local development tokens are refused in production.
```

这是设计如此。生产环境绝不能悄悄退回到开发用的 `local:<user-id>` token —— 那等于没有鉴权。
失败发生在**启动时**（部署错误，立刻能发现），而不是第一个请求时（那就是安全事故）。

---

## 数据库：为什么暂时不动 Supabase

Railway 自己有托管 Postgres，一行 `postgres("postgres")` 就能建。评估过了，**建议暂时不搬**：

| | Supabase（现状） | Railway Postgres |
|---|---|---|
| **行级安全（RLS）** | `auth.uid()` 直接可用，[schema.sql](../packages/store/postgres/schema.sql) 的 12 张表策略全部依赖它 | 没有内置 auth，`auth.uid()` 不存在 —— **所有策略都要重写**，或者把隔离逻辑从数据库挪回应用层 |
| **登录** | magic link + Sign in with Apple 开箱即用 | 要自己实现，或继续用 Supabase 只做 auth（那就是两个供应商） |
| **已写好的代码** | 467 个测试围绕它 | token 校验那一层要换 |
| **账单** | 多一家，Pro $25/月 | 少一家，按用量 |
| **延迟** | 跨供应商一跳 | 同机房 |

**结论**：省下的那一家供应商，代价是**重写整套 RLS 策略 + 自己做登录**。
现在隔离是数据库在保证，搬过去就变成应用层在保证 —— 这是安全性的降级，不是等价交换。

值得重新考虑的时机：Supabase 账单变成真实成本时，或者需要和 Railway 服务同机房的时候。

---

## 发布

接上 GitHub 后 Railway 自动部署（只有匹配 `watchPatterns` 的改动才重建）。
或者用官方 Action（`.railway/` 有改动时在 PR 上出 plan，合并时 apply）—— 文档见 [`railwayapp/config`](https://github.com/railwayapp/config)。

---

## 镜像已经验证过了

`docker build` 在这台机器上跑通，并且**按 Railway 的方式**起了起来：
`NODE_ENV=production` + 一个 root 所有的卷挂在 `/data`。结果：

| 验的什么 | 结果 |
|---|---|
| 构建 | 成功，镜像 506MB（基础镜像约 200MB + 依赖 161MB） |
| 不装 React Native | 镜像里 expo / react-native 包数量 = **0**（过滤前依赖是 462MB，过滤后 161MB）|
| 卷权限 | 以 root 运行，`/data/kiwi.db` 写入成功 |
| `/health` | `{"ok":true,"today":"...","release":"abc1234"}` —— commit 确实传进去了 |
| 未鉴权的 `/api/ledgers` | **401** |
| 未鉴权的 `/mcp` | **401** |
| 生产环境缺 Supabase 密钥 | **拒绝启动**，就是上面说的那个 AuthError |
| 重启后数据还在 | 在，而且不会重复播种（见下）|

### 顺手修掉的两个真会炸的问题

1. **每次重启都多一个 demo 账本**。原来启动时无条件播种 demo 数据；内存库每次从零开始所以看不出来，挂上卷以后，**每重启一次就多一个一模一样的「Personal」账本**，文件一直涨。Serverless 十分钟空闲就睡，重启是家常便饭 —— 这个不修，卷迟早被垃圾填满。
   现在的规则：**生产环境根本不播种**（demo 数据不该出现在真用户的库里），其它环境**只往空库里播种一次**。`KIWI_SEED_DEMO=1` 可以强制开（给 staging 用）。

2. **pnpm 版本没锁**。`package.json` 里没有 `packageManager`，镜像里 corepack 会去下**当天最新的** pnpm —— 实测拉到了 pnpm 12，而 lockfile 是 pnpm 10 写的，并且 pnpm 12 已经不读 `pnpm.onlyBuiltDependencies` 了。**一行代码没改，哪天构建就坏了**。现在锁成 `pnpm@10.28.0`。

> ⚠️ 这里的构建用了一个本机专用的临时 Dockerfile，只为把这台机器的代理证书塞进去（本机 HTTPS 走 MITM 代理，构建容器不信任它）。那个临时文件没有提交，Railway 的构建机是正常公网，不会遇到这个问题。

---

## 还没做的

| | 说明 |
|---|---|
| **`railway config plan` 没跑过** | 需要账号。IaC 文件**对着真实的 `railway` SDK 通过了类型检查**，但没在真实 project 上 plan 过 |
| **R2 签名没验过** | Signature V4 错一个字节就是 403，没有别的提示。有了 Key 之后第一件事就是传一张图试试 |
| **CI** | 只有 Supabase 保活这一个 workflow。还应该跑 `pnpm test`、`pnpm typecheck`、`pnpm eval` |
| **Serverless 休眠没验过** | 那是控制台的开关，不在 IaC 里。开了之后要确认服务真的会睡 —— 任何定时出站请求都会让它永远醒着 |
| **Pages 构建没跑过** | 两个站本地 `pnpm build:*` 都通过了，但 Cloudflare 侧的 monorepo 构建没试过 |
| **自定义域名** | 需要先有域名（W-6）。`.railway/railway.ts` 里加 `domains: [...]` 即可 |
