# Supabase — 需要 Dave 操作的部分

> 关联：[`06-roadmap.md`](./06-roadmap.md) 的 **W-3**、**S-3**
> 代码已经写完并测过（374 个测试）。这里只剩下**开账号 + 点界面**的部分。

---

## 状态：项目已经建好了

| | |
|---|---|
| 项目 | `kiwi-finance`（Free 档，`us-east-1`，ACTIVE_HEALTHY）|
| Project URL | `https://grzotzlpfmkxhlmxqwqc.supabase.co` |
| 建表 | 已完成，两个 migration：`kiwi_initial_schema`、`owns_ledger_search_path` |
| 安全扫描 | 只剩 `waitlist` 和 `ai_usage` 两条 **INFO** —— 「开了 RLS 但没有 policy」，这是**故意的**（只有 service role 读） |

下面的「步骤」留着，是因为换项目或重建时还要照着走一遍。

### 真实数据库上修掉的两个问题（已同步回仓库）

1. **索引建不上去**。`date_trunc('month', at)` 里 `at` 是 `timestamptz`,这个重载是 `STABLE`（结果取决于会话时区）,Postgres 不允许非 immutable 的表达式进索引,直接报错。改成 `date_trunc('month', at at time zone 'UTC')`:先转成普通 `timestamp` 就命中 `IMMUTABLE` 的重载了 —— 而且 UTC 本来就是预算守卫统计月份用的时区,索引和查询这才对得上。

2. **`owns_ledger` 没有锁 `search_path`**（Supabase 安全扫描报的）。不锁的话,函数里的 `ledger` 和 `auth.uid()` 会按**调用方**的 `search_path` 解析 —— 能自己设 `search_path` 的人就可以把 `ledger` 指向自己造的表,让这个判断恒为真。这是整个数据隔离的**唯一**判据,所以已加上 `set search_path = public, auth`。

两条都加了回归测试（`packages/store/test/rls.test.ts`）—— 这台机器上没有 Postgres,只能静态守着。

### 还需要你点的

| | 在哪里 |
|---|---|
| **Email OTP（magic link）** | Authentication → Providers → Email |
| **Apple 登录** | Authentication → Providers → Apple（要 Apple 开发者账号里的 Service ID / Key）|
| **取 anon key 和 JWT Secret** | Settings → API。**别贴进聊天框** —— 直接填到 Railway 的 Variables 里 |

---

---

## 为什么必须有它

现在 API 和 MCP 的每一个接口都要求带 token，并且只返回**调用者自己的数据**。
隔离逻辑已经有 24 个测试在守着（`apps/api/test/isolation.test.ts`），但那些测试用的是
**本地开发 token**（`local:<user-id>`）—— 它只在非生产环境可用，上线必须换成真的。

没有 Supabase 项目，就没有真实账号；没有真实账号，就上不了 TestFlight 给别人测。

---

## 步骤

### 1. 建项目（5 分钟）

1. <https://supabase.com> 注册，新建 project
2. **区域选美国**（与 API/MCP 的部署区域一致，见 W-5），减少往返延迟
3. 记下 **Project URL** 和 **anon key**（Settings → API）

### 2. 建表并开启 RLS（2 分钟）

SQL Editor → 粘贴 [`packages/store/postgres/schema.sql`](../packages/store/postgres/schema.sql) → Run。

这个文件已经包含：

- 12 张表（与本地 SQLite 结构一致）
- **每一张表** `enable` **且** `force` row level security
  （只 enable 不 force 的话，表的属主角色仍然可以绕过 —— 而服务端查询恰好跑在那个角色上）
- 所有权只认 `ledger.owner_id`，子表通过 `owns_ledger()` 这一个函数判断
- **没有任何 delete 策略** —— 本产品不硬删数据

`packages/store/test/rls.test.ts` 会在新增表却忘了写策略时让构建失败。

### 3. 打开两种登录方式（5 分钟）

Authentication → Providers：

- **Email**：打开 "Email OTP"（六位数验证码）。代码走的是验证码而不是密码。
- **Apple**：打开 Apple provider，填 Services ID 与 key —— **这一步需要 Apple Developer 账号（W-1）**。
  iOS 上只要提供了第三方登录，Apple 就强制要求同时提供 Sign in with Apple，所以这不是可选项。

### 4. 填环境变量

```bash
cp .env.example .env
```

| 变量 | 从哪来 |
|---|---|
| `SUPABASE_URL` | Settings → API → Project URL |
| `SUPABASE_JWT_SECRET` | Settings → API → JWT Secret（**仅限老项目**；新项目用非对称密钥，留空即可，公钥会自动从 URL 拉取）|
| `VITE_SUPABASE_URL` | 同 Project URL |
| `VITE_SUPABASE_ANON_KEY` | Settings → API → anon public key |

`anon key` 可以公开 —— 它本身不授予任何权限，所有权限都由上面那套 RLS 决定。

### 5. 验证

```bash
pnpm dev        # 日志里会打印 auth 模式
```

- 没配 Supabase → `auth: LOCAL development tokens ("local:<user-id>") — not for production`
- 配好了 → `auth: Supabase JWTs, ...`，网页会先显示登录页

---

## 已经做完的部分（不用你管）

| | 状态 |
|---|---|
| Token 校验（HS256 与 JWKS 两种项目都支持） | ✅ 15 个测试 |
| 算法从配置读取，**绝不从 token 自己的 header 读** | ✅ 有 `alg: none` 的对抗测试 |
| 会话保持与自动续期（并发只续一次） | ✅ 11 个测试 |
| 每个接口按用户收敛查询 | ✅ 24 个隔离测试 |
| 别人的数据一律返回 **404 而不是 403** | ✅ 403 等于确认这个 id 真实存在 |
| Postgres 建表 + RLS 策略 | ✅ 41 个静态检查 |
| 网页登录页（验证码） | ✅ 配好 Supabase 才显示 |

## 还差什么

- **iOS 的 Sign in with Apple 按钮** —— 需要 `expo-apple-authentication`，而装它之前得先有 Apple 账号。token 交换那一半（`signInWithApple`）已经写好并测过了。
- **用真实 Postgres 跑一遍 RLS** —— 现在的 41 个检查是静态读 SQL，证明不了策略在活库上的行为。建好项目后值得补一个集成测试。
- **账号删除**（FR-ACC-03）—— 上架硬性要求，尚未开始。
