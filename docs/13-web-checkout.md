# 13. 网页付款与推荐码

代码：`packages/pricing/src/stripe.ts`、`packages/pricing/src/stripe-verify.ts`、`packages/pricing/src/referral.ts`，路由在 `apps/api/src/server.ts`。

---

## 1. 为什么要有网页付款

iPhone 上必须走 Apple。网页上不必，而且：

- 从落地页来的人，**还没装任何东西就能付钱**；
- Android 和桌面用户只有这一条路 —— 而搜索结果带来的人大多在这两种设备上；
- Apple 抽 15–30%，Stripe 抽 2.9% + $0.30。同一个 $59.99 的年费，网页上多留下大约 $7–16。

## 2. 为什么是 Payment Links，不是 Checkout API

**Payment Link 就是一个 URL**，在 Stripe 后台建一次，把 `?client_reference_id=<账号 id>` 拼上去发给人 —— 整个集成就这些。

所以这套实现里：

- **不存 Stripe 的 secret API key**
- **不装 Stripe SDK**
- **这个服务从不主动调用 Stripe**
- 唯一的凭据是 **webhook 签名密钥**

后果值得说清楚：这个密钥万一泄了，攻击者能做的是**伪造一个「已付款」事件**给自己开个档位，**不能退款、不能扣款、不能看客户名单**。用 Checkout API 就得存一把能动钱的 key，换来的是这里根本不需要的每笔定制能力。

## 3. 一笔购买是怎么落到账上的

两个事件，**各自都不够**：

| 事件 | 带账号 id？ | 带价格？ | 带 customer？ |
|---|---|---|---|
| `checkout.session.completed` | ✅ `client_reference_id` | ❌ | ✅ |
| `customer.subscription.*` | ❌ | ✅ | ✅ |

所以：第一个事件记下 **customer → 账号** 这条关系（`billing_customer` 表），第二个事件通过它找人。

**两个事件的到达顺序 Stripe 不保证。** 订阅事件先到时，路由答 **409** 而不是 200 —— Stripe 对非 2xx 会按退避重试，等下一次重试时结账事件已经落了。答 200 就等于确认收到然后把一笔**已经付过的钱**丢掉，这是这里唯一一个会亏钱的失败。

## 4. 签名验证：三件事都得成立

`verifyStripeSignature` 检查三样，少一样就是一个独立的攻击面：

1. **签名对得上** —— 这是「这个 body 来自 Stripe」的全部依据
2. **常数时间比较** —— 否则错得多离谱会从响应时间里漏出去
3. **时间戳是新的** —— 否则三个月前那条真实的「订阅有效」可以**永远重放**

还有一条不在函数里、但同样关键：**必须用收到的原始字节**。`JSON.parse` 再 `JSON.stringify` 一遍，空白就变了，签名必然对不上 —— 结果是每一条真实投递都验证失败，看起来像被攻击。所以 `apps/api/src/server.ts` 换掉了默认的 JSON 解析器，只为这一条路由留下原始 body。

**没配 `STRIPE_WEBHOOK_SECRET` 时，这条路由拒绝所有人。** 默认开放等于谁找到它谁就有 Pro。

## 5. 推荐码

**双方各加 14 天试用，单个账号上限 90 天。**

为什么是试用天数而不是折扣或返现：这是这个产品在有收入之前唯一能诚实送出去的东西 —— 它只花模型预算，不需要券、不需要退款通道，而且万一这套机制是个坏主意，可以直接关掉，不欠任何人钱。

**上限就是全部的防滥用措施**，这是故意的。注册几个账号自己推荐自己并不难，查邮箱也拦不住。所以设计直接假定它会发生，然后把损失**封顶**：90 天是一季 Plus，一个愿意为此建六个账号的人，告诉我们的是他有多想要这个产品，而不是花掉了我们正在收的钱。

几条规则：

- **一个账号一辈子只能用一次**别人的码 —— 这是 `referral_claim` 的主键，不是一个会被忘记的检查
- 不能用自己的码。这是所有人第一个会试的，所以**单独报错**，含糊的错误看起来像 bug
- 推荐人到顶之后，**码还继续工作**，被推荐的人照样拿 14 天 —— 分享的人不该发现自己的链接悄悄失效了
- 和等候名单**共用一个码池**：一个码不能因为走哪条路由而意味着两个不同的东西

## 6. 四个 Payment Link 的确切规格

价格必须和 `packages/pricing/src/plans.ts` 一致，否则 iPhone 和网页会对同一个档位报不同的价。

| # | 产品名 | 价格 | 周期 |
|---|---|---|---|
| 1 | Kiwi Plus (monthly) | USD 7.99 | 每 1 个月 |
| 2 | Kiwi Plus (yearly) | USD 59.99 | 每 1 年 |
| 3 | Kiwi Pro (monthly) | USD 14.99 | 每 1 个月 |
| 4 | Kiwi Pro (yearly) | USD 119.99 | 每 1 年 |

每个 link：**订阅制**、**USD**、**免费试用关掉**（14 天试用是服务端发放和计时的，Stripe 再开一个就是两个打架的时钟）、数量不可调、metadata 不需要、跳转地址不用配。

**账号 id 不用你管** —— `GET /api/billing/checkout` 返回的就是 link 加上 `?client_reference_id=<账号 id>`。

**档位是 webhook 给的，永远不是跳转给的。** 靠跳转发档位，等于谁会打那个 URL 谁就有 Pro。

逐步操作和验证命令在 [`16-railway-variables.md`](./16-railway-variables.md) 第 4 节。

## 7. 等 Dave 的事项

| # | 事项 | 为什么卡 |
|---|---|---|
| 1 | 注册 Stripe（香港账号，Managed Payments） | 没有账号就没有 link、没有 price、没有密钥 |
| 2 | 后台建 4 个 Payment Link（Plus/Pro × 月/年） | 价格和 `packages/pricing/src/plans.ts` 对齐 |
| 3 | 填 `STRIPE_LINK_*` 和 `STRIPE_PRICE_*`（8 个） | 没填的档位网页上就买不了，App 会被告知而不是显示一个 404 的按钮 |
| 4 | 配 webhook 指向 `POST /api/billing/stripe`，填 `STRIPE_WEBHOOK_SECRET` | 不填这条路由拒绝所有人 |

**先在 test mode 跑一遍**：test 的 link 和 price 和 live 的是两套，环境变量换一下就行，代码不用动。

Stripe 后台 webhook 只勾这三个事件就够：`checkout.session.completed`、`customer.subscription.updated`、`customer.subscription.deleted`。其余的会被确认然后丢掉（答 200，免得 Stripe 一直重投），但勾了只是白费流量。

---

**相关**：[`06-roadmap.md`](./06-roadmap.md)(3d 三月)、[`12-legal.md`](./12-legal.md)(条款里关于订阅和退款的措辞)
