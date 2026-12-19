# 部署 —— Railway + Cloudflare R2

> 关联：[`06-roadmap.md`](./06-roadmap.md) 的 **W-5**、**W-9**、**S-7**、**S-9**
> 配置文件已写好并提交。这里是把它们变成「线上」所需要的命令。
> 技术栈按你现有的来：**Railway 跑服务，Cloudflare R2 存收据图**。

---

## 为什么必须部署

TestFlight 一旦装到别人手机上，`localhost` 和局域网 IP 就都不通了。
**后端必须公网可达且是 HTTPS**，否则 iOS 测试这条路走不通。

---

## 一个镜像，四个服务

| 服务 | 跑什么 | `SERVICE` |
|---|---|---|
| `api` | 后端 API | `api` |
| `mcp` | MCP Server | `mcp` |
| `web` | 网页 App（静态） | `web` |
| `landing` | 落地页（静态） | `landing` |

四个共用同一个 `Dockerfile`，靠 `SERVICE` 环境变量分流。
它们 import 的是同一批 package，分开构建就是四份安装、四次漂移机会。

**为什么 api 和 mcp 要分开**：别人的 AI 把 MCP 打满时，不该拖慢用户自己正在用的 App。
**为什么静态站也单独**：改一行落地页文案，不应该重新部署 API。

每个服务都有自己的 `watchPatterns`，改哪个重建哪个。

---

## Railway 的配置方式变了

⚠️ **`railway.json` / `railway.toml` 已废弃**：新服务**无法**启用，已有文件 **2027-01-01 后彻底停止读取**。

所以用的是 **Infrastructure as Code**：[`.railway/railway.ts`](../.railway/railway.ts) 一个文件描述整个环境。

```bash
npm i -g @railway/cli     # 或 brew install railway
railway login
railway link              # 关联到你的 project / environment

railway config plan       # 先看它要改什么，只读，安全
railway config apply      # 确认后再执行
```

`plan` 的输出里**密钥是打码的**（显示 `«hidden»`），不会进终端记录。

配置文件里所有密钥都写成 `preserve()` —— 意思是「值留在 Railway 里，不要写进源码」。
所以这个文件可以放心提交，里面没有任何真实密钥。

### 区域

`REGION = 'us-west2'`（US West Metal，加州）。首发市场在北美。
要改成弗吉尼亚就是 `us-east4-eqdc4a`，新加坡是 `asia-southeast1-eqsg3a`。

⚠️ **卷（volume）的区域创建后不能改**，所以这个值要在第一次 apply 前定好。

---

## 密钥

在 Railway 控制台按服务设置，或：

```bash
railway variables --service api --set SUPABASE_URL=... --set GEMINI_API_KEY=...
```

| 变量 | 给谁 | 没有会怎样 |
|---|---|---|
| `SUPABASE_URL` | api, mcp | **生产环境启动直接失败**（见下） |
| `GEMINI_API_KEY` | api | 退回确定性解析器，图片端点返回 503 |
| `R2_*`（四个） | api | 收据图不保存，详情页没有原件可看 |
| `SENTRY_DSN` | 全部 | 错误只打本地日志 |
| `POSTHOG_KEY` | 全部 | 事件丢弃 |
| `VITE_SUPABASE_*` | web | 网页不显示登录页，用开发 token |

`VITE_*` 是**构建期**变量 —— Vite 把它们编进产物，改了必须重新部署才生效。

---

## Cloudflare R2

```bash
# 1. 建桶（控制台或 wrangler）
wrangler r2 bucket create kiwi-receipts

# 2. 建 API Token：权限只给这一个桶的 Object Read & Write
#    记下 Account ID、Access Key ID、Secret Access Key

# 3. 设进 Railway
railway variables --service api \
  --set R2_ACCOUNT_ID=... --set R2_BUCKET=kiwi-receipts \
  --set R2_ACCESS_KEY_ID=... --set R2_SECRET_ACCESS_KEY=...

# 4. 应用 30 天自动删除（NFR-S-04），跑一次就行
pnpm r2:retention
```

端点是推导出来的：`https://<ACCOUNT_ID>.r2.cloudflarestorage.com`，region 填 `auto`。

### 三条规则

- **不配就不存。** 四个变量缺任何一个，收据图就只读不存 —— NFR-S-04 的「识别后不上传」是**默认行为**，不是一个开关。
- **桶里的东西永远不公开。** 读取走**几分钟就过期的签名链接**，而且先验证这条交易是不是调用者自己的。图片字节不经过 API。
- **30 天自动删除是桶上的规则**，不是定时任务。R2 支持 `PutBucketLifecycleConfiguration`，删除由 Cloudflare 负责 —— 包括那些由早已不存在的代码写进去的对象。

**为什么选 R2 而不是 Railway 自己的 bucket**：R2 **出流量不收费**。一张收据写一次，然后几年里偶尔看一眼 —— 正好是出流量计费最疼的那种形状。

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
| **已写好的代码** | 374 个测试围绕它 | token 校验那一层要换 |
| **账单** | 多一家，Pro $25/月 | 少一家，按用量 |
| **延迟** | 跨供应商一跳 | 同机房 |

**结论**：省下的那一家供应商，代价是**重写整套 RLS 策略 + 自己做登录**。
现在隔离是数据库在保证，搬过去就变成应用层在保证 —— 这是安全性的降级，不是等价交换。

值得重新考虑的时机：Supabase 账单变成真实成本时，或者需要和 Railway 服务同机房的时候。

---

## 发布

接上 GitHub 后 Railway 自动部署。
或者用官方 Action（`.railway/` 有改动时在 PR 上出 plan，合并时 apply）—— 文档见 [`railwayapp/config`](https://github.com/railwayapp/config)。

---

## 还没做的

| | 说明 |
|---|---|
| **镜像没构建过** | 这台机器没有 Docker daemon。`node scripts/serve-static.ts` 和 `node apps/api/src/main.ts` 都从仓库根目录跑通了（镜像里就是这两条命令），但 `docker build` 本身未验证 |
| **`railway config plan` 没跑过** | 需要账号。IaC 文件**对着真实的 `railway` SDK 通过了类型检查**，但没在真实 project 上 plan 过 |
| **R2 签名没验过** | Signature V4 错一个字节就是 403，没有别的提示。有了 Key 之后第一件事就是传一张图试试 |
| **CI** | 还没有 GitHub Actions。至少应该跑 `pnpm test`、`pnpm typecheck`、`pnpm eval` |
| **自定义域名** | 需要先有域名（W-6）。`.railway/railway.ts` 里加 `domains: [...]` 即可 |
