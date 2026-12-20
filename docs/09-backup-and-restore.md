# 备份与恢复

> 关联：商业计划里「永不砍掉」的那一行 —— capture accuracy、account deletion and **backups**、paywall、referral codes、B2B demo。

---

## 为什么这件事没有退路

账本是 **Railway 卷上的一个 SQLite 文件**。没有副本,没有从库。

卷没了 = 数据没了,**提工单也找不回来**。这不是「可用性」问题,是「存在性」问题。所以备份不是运维加分项,是产品能不能收钱的前提。

---

## 怎么跑的

| | |
|---|---|
| 频率 | 每天一次,UTC 03:41 |
| 触发方 | **GitHub Actions**（[`.github/workflows/backup.yml`](../.github/workflows/backup.yml)）|
| 执行方 | `POST /api/admin/backup`,Railway 上的 API |
| 存到哪 | R2,`backups/YYYY/YYYY-MM-DD.db.gz` |
| 保留 | 30 天（`R2_BACKUP_DAYS`,由 R2 生命周期规则执行）|

### 为什么定时器在 GitHub 而不在 API 里

和 Supabase 保活是同一个原因:**Railway 的 Serverless 是看「出流量」判断空闲的**。API 里放一个每晚唤醒自己的定时器,服务就永远睡不着,$5 的套餐会变成按量计费。

定时的那一方必须是「不为空闲付费」的一方。

---

## 三个容易做错、而且做错了看不出来的地方

**1. 用的是快照,不是文件拷贝。**
直接 `cp` 一个正在被写的 SQLite 文件,**有时候好、有时候是坏的**,取决于拷的那一刻谁在写。更麻烦的是:坏的那份和好的那份,不打开根本看不出区别。所以用 `VACUUM INTO`(见 `LedgerStore.snapshotTo`)—— 它在一个读事务里跑完,结果是「某一瞬间的整个数据库」,一致性是结构性保证的,不靠运气。

**2. 明文副本在 `finally` 里删。**
快照是**所有人的账本,没有加密**。上传失败了,那个文件也必须消失 —— 一次失败的备份不能在卷上留下一份裸数据。

**3. 备份路由默认是「关」不是「开」。**
`KIWI_BACKUP_TOKEN` 没设的时候,`POST /api/admin/backup` 返回 **503**,而不是放行。忘记配密钥的部署,不能因此暴露一个「读走整个数据库」的接口。密钥用 `timingSafeEqual` 比,不用 `!==` —— 后者会通过「失败得多快」泄漏匹配了多少前缀。

---

## 恢复

**备份只有能恢复才叫备份。** 所以有脚本,不只有文档:

```bash
# 把某一天的备份取下来,解压,并且真的打开它数一遍
pnpm backup:restore 2026-12-20
# 或者指定对象 key 和输出路径
pnpm backup:restore backups/2026/2026-12-20.db.gz ./check.db
```

脚本会打印「几个账本、几条流水」。**它不碰线上数据** —— 最后一步是人的决定:

1. Railway → 服务 → Settings → 停掉(或副本数调 0),免得恢复过程中还有人在写
2. 把文件作为 `/data/kiwi.db` 传上卷
3. 启动,先看 `/health`,再确认能看到一个你认得的账本

⚠️ **卷上原来那个文件先别删**,直到你确认新的是对的。往一个「只丢了一部分数据」的卷上恢复,可能把剩下的也盖掉。

同一条路径在 `packages/backup/test/backup.test.ts` 里有测试 —— 那个测试不是断言「上传发生了」,而是把上传的字节 gunzip、当数据库打开、把流水读回来逐条比对。其他断言对一个「大小正确但内容损坏」的文件也会通过,只有这一条不会。

---

## 要你做的

| | 在哪里 | 为什么 |
|---|---|---|
| 建 R2 bucket + API Token | Cloudflare | 没有桶就没有地方放;见 [`08-deploy.md`](./08-deploy.md) |
| 跑一次 `pnpm r2:retention` | 你的 Mac | 把「收据 30 天」和「备份 30 天」两条生命周期规则写到桶上 |
| 设 Railway 变量 `KIWI_BACKUP_TOKEN` | Railway | 随便一个长随机串,例如 `openssl rand -hex 32` |
| 设两个 GitHub 仓库密钥 | 仓库 → Settings → Secrets → Actions | `KIWI_API_URL`(Railway 给的域名)和 `KIWI_BACKUP_TOKEN`(**和上面一模一样**)|
| 手动跑一次验证 | Actions → Nightly backup → Run workflow | 不要等到第一个晚上才知道配错了 |

⚠️ `pnpm r2:retention` 一次把**两条**规则都写上去,这不是顺手:R2 的 `PutBucketLifecycleConfiguration` 是**替换**整份配置而不是追加的,只发一条会把另一条删掉 —— 结果就是收据或备份其中之一**永不过期**,而且 R2 会报告成功。

两个密钥都没配之前,workflow 会**通过并说明什么都没做**,不会一直飘红。
