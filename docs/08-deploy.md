# 部署 —— 需要 Dave 开账号的那几步

> 关联：[`06-roadmap.md`](./06-roadmap.md) 的 **W-5**、**S-7**
> 配置文件已经写好并提交。这里是把它们变成「线上」所需要的账号与命令。

---

## 为什么必须部署

TestFlight 一旦装到别人手机上，`localhost` 和局域网 IP 就都不通了。
**后端必须公网可达且是 HTTPS**，否则 iOS 测试这条路走不通。

---

## 三个东西要上线

| | 跑什么 | 配置文件 | 建议 |
|---|---|---|---|
| **API** | `apps/api` | `fly.api.toml` | Fly.io，**美国区（iad）** |
| **MCP Server** | `apps/mcp` | `fly.mcp.toml` | Fly.io，同区 |
| **Web** | `apps/web` 的静态构建 | `apps/web/vercel.json` | Vercel / Cloudflare Pages（免费档够用）|

API 与 MCP **分成两个 app，共用一个镜像**：别人的 AI 把 MCP 打满时，不应该拖慢用户自己正在用的 App。

选美国区是因为首发市场在那里，Supabase 项目也建在那里 —— 每个请求跨一次太平洋，比代码里任何性能问题都严重。

---

## 命令

```bash
# 一次性
fly auth signup
fly apps create kiwi-api
fly apps create kiwi-mcp
fly volumes create kiwi_data --region iad --size 1 --app kiwi-api
fly volumes create kiwi_data --region iad --size 1 --app kiwi-mcp

# 密钥（不会进 git，也不会进镜像）
fly secrets set --app kiwi-api \
  SUPABASE_URL=... \
  GEMINI_API_KEY=... \
  SENTRY_DSN=... \
  POSTHOG_KEY=...

fly secrets set --app kiwi-mcp SUPABASE_URL=...

# 每次发布
fly deploy --config fly.api.toml --build-arg GIT_COMMIT=$(git rev-parse --short HEAD)
fly deploy --config fly.mcp.toml --build-arg GIT_COMMIT=$(git rev-parse --short HEAD)
```

Web：在 Vercel 导入仓库，Root Directory 设为 `apps/web`，其余按 `vercel.json` 自动走。
环境变量设 `VITE_API_URL`、`VITE_SUPABASE_URL`、`VITE_SUPABASE_ANON_KEY`。

---

## 一个故意的行为

**没有配 Supabase 的生产环境启动会直接失败**，并打印：

```
AuthError: No SUPABASE_URL or SUPABASE_JWT_SECRET is set,
and local development tokens are refused in production.
```

这是设计如此。生产环境绝不能悄悄退回到开发用的 `local:<user-id>` token —— 那等于没有鉴权。
失败发生在**启动时**（部署错误，立刻能发现），而不是第一个请求时（那就是安全事故）。

---

## 监控

两家都是**可选**的：不配就是 no-op，本地开发和测试完全离线。

| | 环境变量 | 不配时 |
|---|---|---|
| Sentry | `SENTRY_DSN` | 错误只打到本地日志 |
| PostHog | `POSTHOG_KEY` | 事件直接丢弃 |

没有用任何 SDK —— 两家都接受普通 HTTPS JSON，直接调用省掉了一个能看到所有错误的第三方依赖。

**一条硬规则：财务数据不出本进程。** 金额、商家、备注、邮箱一律不发。
`@kiwi/telemetry` 里有一个 `redact()`，对所有字段名做一遍过滤 —— 这不是防今天的代码（今天只发计数），
是防一年后有人往 context 里加了 `merchantName` 却没人注意。

---

## 还没做的

| | 说明 |
|---|---|
| **镜像没构建过** | 这个环境没有 Docker daemon。`node --experimental-transform-types apps/api/src/main.ts` 从仓库根目录跑通了（镜像里就是这条命令），但 `docker build` 本身未验证 |
| **CI** | 还没有 GitHub Actions。至少应该跑 `pnpm test`、`pnpm typecheck`、`pnpm eval` |
| **SQLite 还是单机** | `KIWI_DB` 挂在 Fly volume 上。多机或跨区要等 Supabase Postgres 接上（`packages/store/postgres/schema.sql` 已就绪）|
| **自定义域名** | 需要先有域名（W-6）|
