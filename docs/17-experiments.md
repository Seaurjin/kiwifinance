# 17. A/B 实验：两个想不出答案的问题

> 代码：`packages/experiments/`、`apps/api/src/server.ts`
> 开关：`KIWI_EXPERIMENTS`（**默认不填 = 全部关闭**）

---

## 1. 为什么要有这个

有两个问题，坐在屋里是想不出来的，公开的经验数据互相矛盾：

1. **14 天试用是对的吗？** 还是 7 天转化更好 —— 因为短到还记得住。
2. **什么时候问用户要试用？** 用完免费额度时问（他正好想多记一笔），还是第一次记账成功后立刻问（产品刚刚第一次奏效）？

两种说法都讲得通，不可能都对。唯一能判的仪器是产品自己。

---

## 2. 四条硬规矩

| 规矩 | 怎么保证 |
|---|---|
| **默认全关** | `KIWI_EXPERIMENTS` 不填时，每个账号都在 control 臂 —— 就是写这个功能之前产品的样子。一个「默认状态会改变产品」的实验框架不是框架，是第二个没人 review 过的产品 |
| **分组是算出来的，不是存出来的** | `variantFor()` 是 `(实验 id, 用户 id)` 的纯函数。没有分组表、没有首次读取时写库、两台设备不会分到两个臂、删号时没有多余的行要清 |
| **变体只改「我们要什么」，绝不改「别人已经有什么」** | 试用天数只在**试用开始那一刻**读一次，然后存成一个日期。明天把实验打开，不会缩短今天正在跑的试用；关掉也不会延长。有两条测试专门盯这件事 |
| **有些东西任何变体都不许碰** | `NEVER_VARIED`：价格、已付费方案的内容、导出、备份、删号、以及**付费墙能不能关掉**。A/B 测价格 = 同一个方案两个用户付了不同的钱；A/B 测出口 = 一个记账 App 应得的那种名声（P-3） |

> 付费墙在**每一个**臂里都是可关闭的。一个有免费层的 App 弹一个关不掉的框，既会被 App Review 打回，也是我们不愿意发的东西。所以 `dismissible` 是一个**字段**而不是一种缺省 —— 这样测试能对每一个变体（包括以后新加的）断言它。

---

## 3. 两个实验

| id | 问题 | control | 第二臂 | 判在哪一步 |
|---|---|---|---|---|
| `trial_length` | 7 天比 14 天转化更好，还是只是结束得更早？ | `fourteen`（14 天，也是 App Store 优惠里写的） | `seven`（7 天） | 开试用 → 付费 |
| `paywall` | 第一次记账后就问，是提高了开试用率，还是只是把卸载提前了？ | `soft`（额度用完时问，7 天后再提醒） | `firm`（第一次记账后问，2 天后再提醒） | 首次记账 → 开试用 |

每个实验按**它能影响的那一步**来判。两个都拿同一对步骤去算，等于在一个它根本动不了的环节上给它记分。

---

## 4. 怎么开

```bash
# Railway → 服务 → Variables
KIWI_EXPERIMENTS=trial_length
# 或者两个一起
KIWI_EXPERIMENTS=trial_length,paywall
# 关掉（这三个和不填等价）
KIWI_EXPERIMENTS=        # 或 off 或 none
```

写错名字（比如 `trial-length`）**不会报错也不会跑任何东西** —— 所以启动日志里会打一条
`KIWI_EXPERIMENTS names "trial-length", which is not an experiment. Ignoring it.`
否则的结果是：你设了个变量、没看见报错、然后花两星期把一个平的结果当成答案读。

---

## 5. 怎么读结果

```bash
curl -H "Authorization: Bearer $KIWI_ADMIN_TOKEN" \
  https://<你的域名>/api/admin/funnel | jq .experiments
```

返回里每个实验带一条 `verdict`，是**算出来的**，不是看报表那天自己写的：

- `Not running. Everyone is on the control.` —— 开关没开
- `Too early. seven has 37 of 200. Do not read the rates yet.` —— **还不能看**
- `No usable difference (1.8 points). Keep the control and stop the test.`
- `seven leads by 7.3 points. Ship it and stop the test.`

**每臂 200 个账号**是在实验开始之前就写死在代码里的（`minimumPerVariant`）。写在前面的全部意义就是：否则你会每天早上刷一次，然后在你希望的那个数字领先的那一天停手。在这个量级上，**5 个百分点以内的差别根本看不见**，把它当真就是围着噪音重组产品。

报表里**没有任何标识符**。分臂必须在有用户 id 的地方做（臂是 id 的函数），所以 `funnelMembers()` 是唯一一个返回 id 的漏斗查询 —— 它和其余的一样锁在 admin token 后面，出来的东西只有计数。有一条测试断言报表正文里不含用户 id。

---

## 6. 这一轮被自己的测试逮到的一个真问题

**两个实验原本是完全反相关的** —— 每一个被分到 `seven` 的人都被分到了 `soft`，重合度 0。

原因：FNV-1a 的乘数是奇数，所以在模 2 意义下整个循环塌缩成一个奇偶校验 —— 摘要的最低位就是所有输入字节最低位的异或。两个实验的 id 前缀（`trial_length:` 和 `paywall:`）奇偶性不同，于是**每一个用户都被分进相反的臂**。

这不是「分得不够均匀」，是**两个实验在测同一件事**，而且结果会被当成真的读。修法是在 FNV-1a 后面接一个 murmur3 的 finaliser（雪崩步骤），把高位混下来，让 `% 2` 依赖整个摘要。

那条测试（`splits the two experiments independently, so they do not measure one thing`）是先写的，它第一次跑就失败了。
