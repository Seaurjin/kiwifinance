# 第一个 TestFlight 构建

> 一月的闸门（Jan 31）:**800 waitlist + first TestFlight build installs**。
> 这份文档只讲「代码已经就绪」之后、**只有你能做**的那些点击。

---

## 代码这边已经做完的

| | 在哪 |
|---|---|
| Sign in with Apple(原生表单 + nonce) | [`apps/mobile/src/apple.ts`](../apps/mobile/src/apple.ts) |
| 邮箱验证码兜底(模拟器上唯一能用的路) | [`apps/mobile/src/components/SignIn.tsx`](../apps/mobile/src/components/SignIn.tsx) |
| 会话存在 **Keychain**,不是普通存储 | [`apps/mobile/src/session.ts`](../apps/mobile/src/session.ts) |
| `com.apple.developer.applesignin` 权限 | `app.config.js` 的 `ios.usesAppleSignIn` |

**已验证**:在这台机器上跑了一次 `expo prebuild`,生成的 `KiwiFinance.entitlements` 里**同时**有 `com.apple.developer.applesignin` 和 App Group,Share Extension 和 Widget 两个 target 也还在。—— 这一条是实测的,不是推断的。

**没验证**:Swift 没编译过,App 没在真机上跑过,EAS 构建没触发过。这台机器上没有 Xcode,也不该有你的 Apple 账号。

---

## nonce:这件事做错了「看起来也能用」

签名流程里最容易悄悄做废的一步:

- 给 **Apple** 的是 `SHA256(随机值)`,Apple 把这个哈希写进它签名的 identity token
- 给 **Supabase** 的是**那个随机值本身**,Supabase 哈希一遍,和 token 里的比对

这就证明了:这个 token 是**此刻、这台设备、这次登录**签出来的。

如果两边传同一个字符串,比对**永远成功** —— 看起来完全正常,实际上等于没有:任何一次别的登录里截获的 identity token 都能通过。所以 `apple.ts` 单独成文件,就是为了让这两个值的区别待在一个一眼能看完的地方。

随机值用的是 `Crypto.getRandomBytes`,不是 `Math.random` —— 能被猜到的 nonce 不叫 nonce。

---

## 你要做的,按顺序

### 1. Apple Developer Console

1. **Identifiers → App IDs**,注册(或找到)`app.kiwi.finance`
2. Capabilities 里勾上:
   - **Sign in with Apple**
   - **App Groups**,加 `group.app.kiwi.finance`
3. Server-to-Server notification endpoint **留空** —— Supabase 目前不支持

### 2. Supabase:Apple provider

Dashboard → Authentication → Providers → Apple:

- 打开它
- **Client IDs** 填 `app.kiwi.finance`(就是上面那个 App ID)

⚠️ **原生登录不需要 `.p8` 密钥、不需要 Services ID、也不需要每 6 个月轮换密钥** —— 那一套是网页 OAuth 流程要的。这是 Supabase 官方文档明确写的,别被那段吓到多做一堆配置。

> 以后如果网页版也要 Apple 登录:那时才需要 Services ID,**而且要把它放在 Client IDs 列表的第一个**。Supabase 用列表里第一个做网页流程,原生流程则接受列表里任意一个。顺序错了的话,原生照常能用、**网页会被 Apple 拒绝**,排查起来很费时间。

### 3. 填 `eas.json` 里的三个占位符

[`apps/mobile/eas.json`](../apps/mobile/eas.json) 里 `base` 和 `preview` 各有:

```
EXPO_PUBLIC_API_URL            → Railway 给的域名
EXPO_PUBLIC_SUPABASE_URL       → https://grzotzlpfmkxhlmxqwqc.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY  → Supabase → Settings → API
```

⚠️ 这三个是**构建期**变量,和网页版一样:构建完才发现填错,只能重新构建。

**所以代码里加了一道保险**:release 构建如果没有 Supabase 配置,App 会**直接显示一句话说明是哪两个变量没设**,而不是悄悄退回开发用 token。退回的话,每个请求都会被生产 API 拒绝(401),测试者看到的是一个什么都加载不出来的 App,而且**完全看不出问题在构建而不在服务器** —— 那是能烧掉一整天的那种 bug。

### 4. Expo / EAS

```bash
npm i -g eas-cli
eas login                      # 需要 Expo 账号(免费)
cd apps/mobile && eas build:configure
eas build --profile preview --platform ios
```

第一次构建时 EAS 会问要不要帮你管证书 —— **让它管**(`Let Expo handle the process`),省掉手工搞 provisioning profile。

### 5. App Store Connect

1. 建 App 记录,Bundle ID 选 `app.kiwi.finance`
2. `eas submit --platform ios --profile production`,或者在 Transporter 里传
3. 把 `eas.json` 里 `submit.production.ios` 的两个占位符换成真的:
   - `ascAppId` —— App Store Connect 里 App 的数字 ID
   - `appleTeamId` —— Membership 页面上的 Team ID
4. TestFlight → Internal Testing → 把自己加进去

---

## 测的时候注意

- **模拟器上没有 Apple 登录按钮**。`isAvailableAsync()` 在模拟器上是 false,这是对的 —— 界面会自动只显示邮箱那条路。要测 Apple 登录必须用真机。
- **Apple 只在第一次登录时给名字和邮箱**,之后永远返回 null。代码里不依赖这两个(账号认的是 token 里那个稳定的用户 id),但如果你想测「第一次」的行为,要在 iPhone 设置 → Apple ID → 使用 Apple ID 登录的 App → 里面停止使用,才能重来一次。
- 取消登录**不算错误**,不会弹任何提示。

---

## 没做的

| | |
|---|---|
| 账号删除(FR-ACC-03) | **App Store 审核必需**,3 月提审前必须做 |
| 推送通知 | 一月闸门不需要 |
| Apple 名字写回用户资料 | 目前不存;要存的话在第一次登录时调 `updateUser` |
