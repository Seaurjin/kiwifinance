# 16. Railway 变量设置指引（照着做）

部署本身在 [`08-deploy.md`](./08-deploy.md)。这一份只管**一件事**：三月做完之后，Railway 上还有哪些变量要填、怎么填、不填会怎样。

照顺序做，每一步都有一条验证命令。**没填的那些不会让服务挂掉** —— 对应的功能会自己关掉并如实说明，这是设计，不是将就。

---

## 0a. 你现在的实际状态（2026-12-21 读的）

`kiwi-finance` 项目 → `production` 环境 → **`app`** 服务（只有这一个）。

**已经设好的（跟 Kiwi 有关的那些）：**

`AI_MONTHLY_BUDGET_USD`、`AI_USER_DAILY_CALLS`、`KIWI_DB`、`KIWI_DEFAULT_CURRENCY`、`KIWI_WITH_MCP`、`NODE_ENV`、`R2_RETENTION_DAYS`、`SERVICE`、`SUPABASE_URL`

**还空着的，按该填的顺序：**

| 变量 | 不填会怎样 | 在这份文档的第几节 |
|---|---|---|
| `KIWI_SITE_URL` | 邮件里每条链接都指向一个还没指过来的域名 | §1 |
| `EMAIL_API_KEY` + `EMAIL_FROM` | 一封信都不发（会如实说明，不假装） | §2 |
| `KIWI_ADMIN_TOKEN` | 漏斗路由 503，你看不到转化数据 | §3 |
| `STRIPE_WEBHOOK_SECRET` + `STRIPE_LINK_*`×4 + `STRIPE_PRICE_*`×4 | 网页卖不了东西；webhook **拒绝所有调用者** | §4 |
| `REVENUECAT_WEBHOOK_SECRET` | iPhone 内购的回调拒绝所有调用者 | §5 |
| `KIWI_EXPERIMENTS` | 所有账号都在 control 臂 —— **这是正确的默认值**，先别填 | [`17-experiments.md`](./17-experiments.md) |

**另外注意：R2 的四个凭据一个都没设**（`R2_ACCOUNT_ID`、`R2_BUCKET`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`）—— 只设了 `R2_RETENTION_DAYS=30`，而保留天数在没有存储桶的时候管不着任何东西。

这**不是 bug**：NFR-S-04 要的就是「不上传也能识别」是**默认**而不是一个选项，所以小票图片默认哪儿都不存。但这也意味着：

- 小票原图不留 —— 识别完就没了，用户想回看原图是看不到的
- `pnpm r2:retention` 和 `scripts/restore.ts` 没有桶可操作
- **异地备份没有落点** —— 备份路由能跑，但 `VACUUM INTO` 出来的快照只待在 Railway 的卷上。卷没了就都没了

要开的话四个一起填，缺一个等于没填。

**一个好消息：** 服务**起得来**。只设了 `SUPABASE_URL` 没设 `SUPABASE_JWT_SECRET` 是可以的 —— 那是给 HS256 老项目用的，新项目走 JWKS，有 URL 就够。`createVerifier()` 只在**两个都没有**且 `NODE_ENV=production` 时才在启动时抛错（故意的：生产绝不能静默回落到本地开发 token）。

---

## 0. 先确认你在跟哪个服务说话

Railway → `kiwi-finance` 项目 → `app` 服务 → **Variables** 标签页。

所有变量都加在这一个服务上。改完之后 Railway 会**自动重启**服务，不需要重新部署。

> 变量名在 `.railway/railway.ts` 里用 `preserve()` 声明过 —— 意思是「这个名字归这个文件管，值留在 Railway 里，永远不写进代码、也不会被 plan 打印出来」。所以你在 Railway 上填的值，不会因为下一次 `railway config apply` 被覆盖。

---

## 1. `KIWI_SITE_URL` —— 最先填，因为别的都依赖它

**是什么：** 邮件里那些链接指向哪里。退订链接、邀请链接都靠它。

**填什么：** 落地页现在在线的地址，**不带结尾的斜杠**。域名还没买就填 Cloudflare Pages 给的那个：

```
KIWI_SITE_URL=https://kiwi-web-a12.pages.dev
```

**不填会怎样：** 默认回落到 `https://kiwi.finance` —— 一个还没指过来的域名。邮件照发，里面每条链接都是死的。

**先填它的原因**：它决定邮件里链接的样子，而**邮件一旦发出去就改不了了**。一封躺在别人收件箱里的信，比任何一次部署都活得久。

---

## 2. 邮件：`EMAIL_API_KEY` + `EMAIL_FROM`

**推荐 Resend 免费档**：每月 3,000 封、每天 100 封、一个自定义域名、**不要信用卡**。`@kiwi/email` 里的 `httpSender` 就是照着它的 API 形状写的，所以除了这两个变量什么都不用改。

> 真正零成本的那个选择（Cloudflare Email Routing + Worker）现在不成立了：它默认只能**收**，要发得走 MailChannels，而 MailChannels 2024 年起对 Workers 不再免费。

**顺序（这一步的真正工作量在第 2 步，不在注册）：**

1. 注册 Resend，建一个 API Key
2. **在 Resend 里验证发信域名** —— 加几条 DNS 记录。不验证的话**所有发信都会被拒**，这一步才是真的要花时间的地方
3. 填两个变量：

```
EMAIL_API_KEY=re_xxxxxxxxxxxx
EMAIL_FROM=Kiwi <hello@你验证过的域名>
```

`EMAIL_FROM` 要**一字不差**地写成邮件头的样子，包括尖括号。

**只填一个会怎样：** **直接拒绝，不猜。** 服务会说「`EMAIL_API_KEY` 设了但 `EMAIL_FROM` 没设」然后什么都不发。猜一个 From 出来的后果是「供应商收下了、永远没送到」—— 那比压根没发更糟，因为没人会发现。

**两个都不填会怎样：** 什么都不发，并如实说明。**报名还是报名，删号还是删号** —— 发信从不影响用户在做的事。

`EMAIL_ENDPOINT` 只有在用 Resend 以外的供应商时才要填（Postmark / SendGrid / Loops 的 JSON 形状都差不多）。

---

## 3. `KIWI_ADMIN_TOKEN` —— 看转化漏斗用

**填什么：** 一串足够长的随机值。自己生成：

```bash
openssl rand -hex 32
```

**为什么是单独一个密钥**，不复用 `KIWI_BACKUP_TOKEN`：备份那个密钥能**读走整个数据库**。一个只是想看转化率的人，不该为此需要那个权力。

**不填会怎样：** `GET /api/admin/funnel` **关着**（503），不是开着。

**验证：**

```bash
curl -H "authorization: Bearer $KIWI_ADMIN_TOKEN" https://<你的域名>/api/admin/funnel
# 期望：一份 JSON，funnel 四行，里面没有任何 user id / 邮箱 / ledger id

curl https://<你的域名>/api/admin/funnel
# 期望：401 —— 不带 token 就该被拒
```

---

## 4. 网页付款：9 个变量

**先在 Stripe test mode 全跑一遍。** test 和 live 是两套完全不同的 link 和 price，换环境变量就是全部的迁移工作，代码一行不动。

### 4.1 在 Stripe 后台建 4 个 Payment Link

价格必须和 `packages/pricing/src/plans.ts` **完全一致**，否则 iPhone 和网页会对同一个档位报不同的价。

| # | 产品名 | 价格 | 周期 |
|---|---|---|---|
| 1 | Kiwi Plus (monthly) | USD 7.99 | 每 1 个月 |
| 2 | Kiwi Plus (yearly) | USD 59.99 | 每 1 年 |
| 3 | Kiwi Pro (monthly) | USD 14.99 | 每 1 个月 |
| 4 | Kiwi Pro (yearly) | USD 119.99 | 每 1 年 |

每个 link 的设置：

- **类型：订阅（recurring）**，不是一次性付款
- **币种：USD**，只此一种 —— 多币种定价需要价格表按币种分开，代码还没做
- **免费试用：关掉。** 14 天试用是**服务端发放和计时的**（`startTrialOnce`、`TRIAL_DAYS`），Stripe 那边再开一个就是两个互相打架的试用时钟。代码能正确识别 `status: 'trialing'`，但今天应该关着
- **允许调整数量：关。** 一个账号一份订阅
- **收集地址：只在税务需要时开。** 代码里没有任何地方读地址，隐私政策也写了不持有地址 —— 开了那句话就成了假话
- **metadata：不需要。** 千万**不要**想办法把用户 id 塞进 metadata，它是通过 `client_reference_id` 传的，API 自己会拼
- **成功 / 取消跳转：不用配。** Stripe 自带的确认页就行。真想配就指向 `<站点>/`。**档位是 webhook 给的，永远不是跳转给的** —— 靠跳转发档位，等于谁会打这个 URL 谁就有 Pro

账号 id 是 API 自己拼上去的：`GET /api/billing/checkout?plan=plus&cadence=yearly` 返回的就是配置好的 link 加上 `?client_reference_id=<账号 id>`。Stripe 那边不用配任何东西。

### 4.2 配 webhook

**地址：** `POST https://<你的 API 域名>/api/billing/stripe`

**只勾这三个事件：**

- `checkout.session.completed`
- `customer.subscription.updated`
- `customer.subscription.deleted`

其余的会被确认然后丢掉（答 200，免得 Stripe 一直重投），勾了只是白费流量。

> 这个端点在「订阅事件先到、但还没见过对应的结账」时会答 **409**。这是故意的 —— Stripe 不保证事件顺序，非 2xx 会按退避重试，下一次重试时结账事件就落了。**不是要去追的错误。**

### 4.3 填 9 个变量

```
STRIPE_WEBHOOK_SECRET=whsec_...        # webhook 端点页面上的签名密钥
STRIPE_LINK_PLUS_MONTHLY=https://buy.stripe.com/...   # link 1
STRIPE_LINK_PLUS_YEARLY=https://buy.stripe.com/...    # link 2
STRIPE_LINK_PRO_MONTHLY=https://buy.stripe.com/...    # link 3
STRIPE_LINK_PRO_YEARLY=https://buy.stripe.com/...     # link 4
STRIPE_PRICE_PLUS_MONTHLY=price_...    # link 1 背后的 price id，不是 prod_...
STRIPE_PRICE_PLUS_YEARLY=price_...     # link 2
STRIPE_PRICE_PRO_MONTHLY=price_...     # link 3
STRIPE_PRICE_PRO_YEARLY=price_...      # link 4
```

**link 和 price 分开**是故意的：link 可以重建而 price 不变，price 也可以在 link 背后被换掉。

link 变量**不以 `https://` 开头就会被忽略** —— 一个打错的变量应该是「这个档位网页上买不了」，而不是「把人送到一个 404」。

**不填会怎样：**

- `STRIPE_WEBHOOK_SECRET` 没填 → webhook **拒绝所有人**（503）。开放的计费 webhook 等于谁找到谁就有 Pro
- 某个 link 没填 → 那个档位网页上买不了，App 会被明确告知（503 + `available` 列表），而不是显示一个点了 404 的按钮
- 某个 price 没填 → 那个价格回来的时候认不出档位。代码**不会**因此把付费用户降级 —— 认不出的 price 意味着后台跑在部署前面，凭这个悄悄降级是错得最离谱的那种错法

**验证：**

```bash
# 没签名就该被拒
curl -X POST https://<域名>/api/billing/stripe -d '{}' -H 'content-type: application/json'
# 期望：401 bad_signature（密钥配了），或 503 billing_not_configured（没配）

# 拿一个结账链接（要带用户 token）
curl -H "authorization: Bearer <用户 token>" \
  "https://<域名>/api/billing/checkout?plan=plus&cadence=yearly"
# 期望：{"url":"https://buy.stripe.com/...?client_reference_id=..."}
```

然后在 test mode 真买一次，看 `GET /api/account` 的 `plan` 有没有变成 `plus`。

---

## 5. 还在等别的东西的变量

| 变量 | 等什么 | 不填的后果 |
|---|---|---|
| `GEMINI_API_KEY` | 你定模型（DeepSeek / Qwen intl / Gemini） | 走确定性解析器，85.7% 那个基线。92% 的闸门量不了 |
| `REVENUECAT_WEBHOOK_SECRET` | RevenueCat 账号 | iOS 购买判不了档位，那条 webhook 拒绝所有人 |
| `R2_*`（4 个） | Cloudflare R2 桶和 API Token | 收据图**不存**（这本来就是默认），每晚备份不跑 |
| `KIWI_BACKUP_TOKEN` | 你生成一个 | `/api/admin/backup` 关着，夜间备份跑不了 |
| `SUPABASE_URL` / `SUPABASE_JWT_SECRET` | Supabase 项目（见 [`07`](./07-supabase-setup.md)） | **生产环境会在启动时直接报错** —— 这一条是唯一一个会让服务起不来的，故意的：生产绝不能静默回落到本地开发 token |

---

## 6. 全部填完之后的一次性检查

```bash
curl https://<域名>/health
# 期望：{"ok":true,"today":"...","release":"<commit sha>"}

curl -H "authorization: Bearer $KIWI_ADMIN_TOKEN" https://<域名>/api/admin/funnel | head -40
# 期望：四行漏斗，里面没有任何标识符
```

落地页上真填一次邮箱报名，看确认信有没有到、信里的退订链接点开是不是那一页、点一下是不是真的退掉了。**那条链接是整套邮件里唯一一条「必须能用」的** —— 在 Kiwi 要卖的大多数市场里，它还是法律要求。

---

**相关**：[`08-deploy.md`](./08-deploy.md)(第一次部署)、[`13-web-checkout.md`](./13-web-checkout.md)(网页付款为什么这么设计)、[`14-funnel.md`](./14-funnel.md)(漏斗)、[`12-legal.md`](./12-legal.md)(法律页还缺的三个空)
