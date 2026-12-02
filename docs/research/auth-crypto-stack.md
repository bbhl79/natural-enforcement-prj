# Research：JWT 与加密库在 NestJS 12 与供应链门禁下的选型调研

- **对应票**：#142（`Research-JWT与加密库在NestJS12与供应链门禁下的选型调研`），父地图 #141（`Map-用户管理与认证体系SPEC制定`），阻塞 #144
- **调研时点**：2026-12-02
- **调研分支**：`research/auth-crypto-stack`
- **项目基座约束**（取自 `pnpm-workspace.yaml`、`apps/api/package.json`、`apps/web/vite.config.ts`）：
  - 运行时与框架：Node 26 LTS（`node:26.13.1-slim`）、NestJS `12.6.0`（ESM-only，`"type": "module"`）、Express `5.3.0`、TypeScript `6.0.3`、Prisma `7.10.1`、ioredis `6.0.0`、Vite `8.3.8`（`preview.proxy` 同源转发）。
  - 供应链门禁：`pnpm-workspace.yaml` catalog 精确 pin、`minimumReleaseAge: 1440`（24 小时冷却期，`minimumReleaseAgeStrict: true`）、尽量**零新增 `allowBuilds`** 原生编译脚本。
- **调研方法**：全部结论核实自一手权威来源（官方文档、RFC 规范、GitHub 源码仓库、npm registry 元数据、OWASP 指南），每条关键结论附来源链接。

---

## 选型结论总览

| 领域 | 推荐方案 | 供应链影响（catalog / allowBuilds） | 核心理由 |
| --- | --- | --- | --- |
| **JWT 签发与校验** | **`jose@6.2.19`**（保守备选 `6.2.18`） | 新增 **1 个**纯 ESM 依赖、**0 传递依赖**、**0 `allowBuilds`** | 原生 ESM-only，直接调用 Web Crypto / `node:crypto`；原生支持 `HS256` 与 `EdDSA`（`jsonwebtoken` 不支持 `EdDSA` 且拖入 10+ 传递依赖） |
| **密码哈希基线** | **`node:crypto` `scrypt`**（`N=2^17, r=8, p=1, maxmem=256MiB`，PHC 格式）<br>*补充备选：Node 26 原生 `crypto.argon2('argon2id')`* | **0 新增依赖**、**0 `allowBuilds`** | 满足 OWASP 最低基线；必须显式覆写默认 32 MiB `maxmem`、使用异步 `promisify(scrypt)` + 并发限流防 libuv 线程池枯竭与 OOM。Node 26（自 v24.7.0 起）亦内置 `crypto.argon2`，供 #144 终审二选一 |
| **TOTP（RFC 6238）** | **纯 `node:crypto` 实现**（备选 `@oslojs/otp@1.1.0`） | **0 新增依赖**、**0 `allowBuilds`** | RFC 6238 核心仅 ~60–80 行 TS，易用 Appendix B 测试向量 100% 覆盖；参数锁定 `SHA1 / 6位 / 30s / ±1步`；基于 `ioredis` 原子记录已用时间步防重放；密钥用 `AES-256-GCM` + `AAD=userId` 加密落库 |
| **Cookie 读写与代理** | **Express 5 原生 `res.cookie` / `res.clearCookie`**（`@Res({ passthrough: true })`）+ **轻量 `req.headers.cookie` 解析函数** | **0 新增依赖**、**0 `allowBuilds`** | 无需 `cookie-parser`；不设 `Domain`（Host-only）、`Path=/auth` 与 `API_CONTRACT_ENDPOINTS` 同源代理零重写对齐；**`Secure` 必须按 HTTPS 开关**（避免 e2e 容器 `http://web:4173` 静默丢弃 Cookie） |

---

## 一、JWT 签发与校验库对比：`jose` vs `@nestjs/jwt`（含 `jsonwebtoken`）

### 1.1 客观维度对比

| 对比维度 | `jose`（`panva/jose`） | `@nestjs/jwt` + `jsonwebtoken`（`auth0/node-jsonwebtoken`） |
| --- | --- | --- |
| **当前可 pin 稳定版本** | **`6.2.19`**（发布于 2026-11-30，距 2026-12-02 已超 48h，满足 `minimumReleaseAge: 1440`）；保守备选 `6.2.18`（发布于 2026-11-18） | `@nestjs/jwt@12.0.5`（peer `@nestjs/common@^11 \|\| ^12`），依赖 `jsonwebtoken@^9.0.2` |
| **模块格式（ESM-only）** | 原生 ESM-only（`"type": "module"` + 条件 `exports` 映射），与 NestJS 12 及本仓库 `"type": "module"` 无缝匹配 | `jsonwebtoken@9.x` 为传统 CJS 包；在 ESM 项目下依赖 Node CJS 互操作 |
| **传递依赖数量** | **0 个**（`dependencies` 为空，底层仅用标准 Web Crypto API / `node:crypto`） | **10+ 个**（`jsonwebtoken` 依赖 `jws`、`jwa`、`ecdsa-sig-formatter`、`safe-buffer`、`buffer-equal-constant-time`、`lodash.includes`/`isboolean`/`isinteger`/`isnumber`/`isplainobject`/`isstring`/`once`、`ms`、`semver` 等） |
| **TypeScript 类型支持** | 内置一等 TypeScript 类型声明，无需额外 `@types/*` | 需额外维护 `@types/jsonwebtoken`（版本漂移面增加） |
| **install 脚本 / `allowBuilds`** | **无** install/postinstall 脚本，零 `allowBuilds` | 无原生编译脚本，但传递依赖树显著更深，供应链审查面扩大 |
| **HS256 / EdDSA 算法支持** | 完整支持 **`HS256`** 与 **`EdDSA`（Ed25519 / Ed448）**（同时支持 RS256/ES256/JWK/JWKS/JWE） | 支持 HS256/RS256/ES256，但 **`auth0/node-jsonwebtoken` 不支持 `EdDSA`（Ed25519/Ed448）**（底层 `node-jws`/`jwa` 缺失 Edwards 曲线支持，社区议题 #987 长期未支持） |
| **NestJS 12 集成复杂度** | 极低：手写一个 ~50 行 `@Injectable() JwtTokenService` 封装 `SignJWT` / `jwtVerify`，直接注入 Guard/AuthService；无模块注册样板，测试易 mock | 低：提供 `JwtModule.registerAsync()`，但本质只是对 `jsonwebtoken` 的薄封装，在自定义多密钥/算法校验时仍需二次封装 |

### 1.2 选型结论与集成要点

- **结论**：选用 **`jose`**，在 `pnpm-workspace.yaml` catalog 中精确 pin **`jose: "6.2.19"`**（新增依赖后执行 `./devenv/devenv supply-chain` 复核发布时间与零脚本）。**不引入** `@nestjs/jwt` 与 `jsonwebtoken`。
- **关键安全约束**：
  1. **算法显式白名单**：调用 `jwtVerify(token, key, { algorithms: ['HS256'], issuer, audience })`（或 `['EdDSA']`），防止算法混淆攻击；`HS256` 密钥长度不少于 256 bit（32 字节），经 `TextEncoder` 转为 `Uint8Array` 或 `KeyObject`。
  2. **EdDSA 预留升级路径**：若 #144 决定采用非对称签名（便于多服务/网关验签或密钥轮换），`jose` 直接通过 `importPKCS8` / `importSPKI`（或 `importJWK`）支持 `Ed25519`，无需更换底层库。

**一手来源**：
- `panva/jose` 仓库与 `package.json`（零依赖、`"type": "module"`、`exports`）：https://github.com/panva/jose/blob/main/package.json
- `panva/jose` Releases（v6.2.18 / v6.2.19 发布记录）：https://github.com/panva/jose/releases
- `jose` npm 包页：https://www.npmjs.com/package/jose
- `@nestjs/jwt` 仓库与 `package.json`：https://github.com/nestjs/jwt
- `auth0/node-jsonwebtoken` `package.json`（传递依赖列表）：https://github.com/auth0/node-jsonwebtoken/blob/master/package.json
- `auth0/node-jsonwebtoken` EdDSA 缺失议题：https://github.com/auth0/node-jsonwebtoken/issues/987

---

## 二、Node 26 内置 `node:crypto` `scrypt` 密码哈希基线

### 2.1 参数基线与 `maxmem` 核心陷阱

根据 **OWASP Password Storage Cheat Sheet** 与 **Node.js `node:crypto` 官方文档**：

1. **安全参数基线（OWASP 最低要求）**：
   - `N`（`cost`，CPU/内存代价因子，必须为 2 的幂）：**`2^17 = 131072`**（OWASP 当前明确建议 `scrypt` 最低 `N = 2^17, r = 8, p = 1`）。
   - `r`（`blockSize`，块大小）：**`8`**（1024 字节）。
   - `p`（`parallelization`，并行度）：**`1`**。
   - **理论内存占用**：约 `128 * N * r = 128 * 131072 * 8 = 128 MiB` / 单次并发调用。
2. **`maxmem` 必须显式配置（否则运行时报错）**：
   - Node.js `crypto.scrypt` 文档明确规定：`maxmem` 默认值仅为 **`32 * 1024 * 1024`（32 MiB）**，当约 `128 * N * r > maxmem` 时**直接抛出错误**。
   - 当采用 `N = 2^17, r = 8`（128 MiB）时，必须显式传入 `maxmem: 256 * 1024 * 1024`（256 MiB，取 `2 * 128 * N * r` 为 OpenSSL 内部缓冲区预留余量）。
3. **盐长度与派生密钥长度**：
   - **盐（salt）**：每次哈希通过 `crypto.randomBytes(16)` 生成 **16 字节（128 bit）**密码学安全随机盐，严禁复用。
   - **输出长度（`keylen`）**：**32 字节（256 bit）**（或 64 字节，32 字节已满足 256-bit 抗碰撞/暴力强度）。
4. **恒定时间比对（`crypto.timingSafeEqual`）**：
   - 校验时先检查派生 `Buffer` 与存储 `Buffer` 的 `byteLength` 是否严格相等（长度不等时 `timingSafeEqual` 会抛 `RangeError`），再调用 `crypto.timingSafeEqual(derivedKey, storedKey)`。
   - `timingSafeEqual` 为同步纯内存操作、不占用 libuv 线程池；针对“账号不存在”分支应执行一次同参数的虚拟哈希（dummy scrypt），消除响应时间差异导致的账号枚举侧信道。

### 2.2 存储编码格式（PHC String Format）

推荐遵循 **C2SP PHC String Format**（原 `P-H-C/phc-string-format`，现迁至 `C2SP/C2SP/phc-strings.md`）编码为单字段自描述字符串存入 PostgreSQL：

```text
$scrypt$ln=17,r=8,p=1$<base64_no_pad(salt)>$<base64_no_pad(derivedKey)>
```

- `ln=17` 表示 $\log_2(N)=17$（即 $N=2^{17}$），`r=8,p=1` 显式落库。
- **工程收益**：未来若调整参数（如提升 `ln` 或切换为 `$argon2id$...`），只需在用户登录校验通过后比对当前前缀参数并透明重哈希（rehash-on-login），无需全表停机迁移。

### 2.3 异步化与容器内存/事件循环防阻塞

1. **严禁使用 `crypto.scryptSync`**：在线请求中必须使用 `util.promisify(crypto.scrypt)` 异步调用，避免阻塞 Node.js 主事件循环。
2. **libuv 线程池与容器 OOM 防护**：
   - Node.js 文档明确警示：`crypto.scrypt()` 运行在 **libuv 线程池**（默认 `UV_THREADPOOL_SIZE=4`），与文件 I/O、DNS 等共享线程。
   - 若 4 个线程并发执行 `N=2^17, r=8`（单次 128 MiB），瞬时堆外内存将达 **512 MiB**。在容器内存受限（如 512 MiB–1 GiB）场景下，存在 OOMKilled 风险，且突发登录请求可能饿死线程池。
   - **防护策略**：
     - 在密码哈希服务层引入**并发信号量**（如单实例同时允许 2–4 个在途哈希任务，超出排队或返回 `429/503`），将单容器峰值哈希内存封顶在可控范围（例如 2 并发 × 128 MiB = 256 MiB）；
     - 配合 `ioredis` 登录接口速率限制（IP + 账号双维度）阻断暴力并发；
     - 容器编排按需显式设置 `UV_THREADPOOL_SIZE`（避免默认 4 线程被哈希占满导致 DNS/FS 抖动）。

### 2.4 重要补充发现：Node 26 原生 `crypto.argon2`（供 #144 决策参考）

Node.js 自 **`v24.7.0`** 起已在 `node:crypto` 内置 **`crypto.argon2(algorithm, parameters, callback)`** 与 **`crypto.argon2Sync`**（支持 `'argon2id'`，零第三方依赖、零 `allowBuilds`）。本项目运行于 Node 26 LTS（`26.13.1`）：
- `scrypt` 与原生 `crypto.argon2('argon2id')` 均满足**零新增依赖**要求；
- OWASP 将 **Argon2id** 列为第一顺位（`scrypt` 为第二顺位），且其列出的 Argon2id 最低基线内存配置（`19 MiB / 2 passes / 1 thread` 或 `46 MiB / 1 pass / 1 thread`）低于本文选用的 scrypt 基线（`128 MiB`），在低内存容器下并发余量更大；
- 注意：Node 原生 `crypto.argon2` 与 `crypto.scrypt` 一样只返回原始 `Buffer`，同样需自行按 PHC 字符串格式（`$argon2id$v=19$m=...,t=...,p=...$<salt>$<hash>`）序列化落库。建议在 #144 访谈中最终拍板采用 `scrypt` 还是原生 `argon2id`。

**一手来源**：
- Node.js `node:crypto` 官方文档（`crypto.scrypt`、`maxmem`、`timingSafeEqual`、`libuv` 线程池警告、`crypto.argon2` Added in v24.7.0）：https://nodejs.org/api/crypto.html
- OWASP Password Storage Cheat Sheet（`scrypt` 与 `Argon2id` 参数基线）：https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
- C2SP PHC String Format 规范：https://github.com/C2SP/C2SP/blob/main/phc-strings.md

---

## 三、TOTP（RFC 6238）双因素认证实现方案

### 3.1 实现方案对比：纯 `node:crypto` vs 轻依赖零脚本库

| 方案 | 传递依赖 | install 脚本 | ESM 兼容 | 优势与局限 |
| --- | --- | --- | --- | --- |
| **纯 `node:crypto` 实现（推荐）** | **0** | 无 | 原生 ESM | RFC 6238 + RFC 4226 核心仅约 60–80 行 TypeScript（`crypto.createHmac('sha1', secret)` + 8 字节大端时间步计数器 + 动态截断 + RFC 4648 Base32 编解码 + `otpauth://` URI 拼接）；零供应链风险，可直接用 RFC 6238 Appendix B 测试向量做 100% 单元测试 |
| **`@oslojs/otp@1.1.0`**（备选） | **0** | 无 | 原生 ESM | `oslo-project/otp` 出品，零依赖、发布于 2024 年中（远超冷却期）；但不含 Base32 编解码（需另引 `@oslojs/encoding` 或手写 Base32） |
| **`otpauth@9.6.0`**（备选） | **1**（`@noble/hashes`） | 无 | ESM + CJS | `hectorm/otpauth` 功能最全（含 Base32 与 `otpauth://` URI 解析/生成）；但引入外部哈希库 `@noble/hashes`，与 Node 原生 `node:crypto` 重复 |

- **结论**：**推荐采用纯 `node:crypto` 实现**，保持零新增依赖与完全可控的审计边界；核心函数须在单元测试中覆盖 RFC 6238 Appendix B 官方测试向量与 Base32 边界用例。

### 3.2 主流认证器兼容参数（Google / Microsoft / 微信类认证器）

依据 **RFC 6238**、**RFC 4226** 与 **Google Authenticator Key URI Format** 规范：

| 参数 | 推荐取值 | 兼容性说明 |
| --- | --- | --- |
| **算法（`algorithm`）** | **`SHA1`** | Google Authenticator Key URI 规范明确指出部分旧版客户端曾忽略 `SHA256`/`SHA512` 参数而固定按 `SHA1` 计算；`SHA1` 在 HMAC 构造下不受碰撞攻击影响，是 Google/Microsoft/微信及国内主流认证器的最大公约数 |
| **位数（`digits`）** | **`6`** | 全部主流认证器默认且普遍支持 6 位动态码 |
| **步长（`period`）** | **`30` 秒** | RFC 6238 默认 `X = 30`，`T0 = 0` |
| **密钥长度与编码** | **20 字节（160 bit）** CSPRNG 随机密钥，**RFC 4648 Base32（无 `=` 填充）**编码 | RFC 4226 §4 规定密钥最小 128 bit、推荐 160 bit；无填充 Base32 避免部分扫码客户端解析 `=` 失败 |
| **URI 格式** | `otpauth://totp/<Issuer>:<Account>?secret=<BASE32>&issuer=<Issuer>&algorithm=SHA1&digits=6&period=30` | `Issuer` 与 `Account` 做 URL 编码，双写路径前缀与 `issuer` 参数以兼容各端展示 |

### 3.3 时钟偏移窗口、防重放与密钥加密落库

1. **时钟偏移窗口**：允许 **`±1` 个时间步**（校验 `step - 1, step, step + 1`，总计 90 秒容忍窗口），比对 6 位验证码使用 `crypto.timingSafeEqual`。
2. **防重放（RFC 6238 §5.2 强制规范）**：
   - RFC 6238 §5.2 明确要求：*"The verifier MUST NOT accept the second attempt of the OTP after the successful validation has been issued for the first OTP"*（同一时间步验证码一旦通过，严禁在剩余窗口内再次被接受）。
   - **落地做法**：利用本项目已有的 `ioredis 6`，校验命中时间步 `matchedStep` 时执行原子写入：
     - 键：`totp:used:<userId>:<matchedStep>`，命令：`SET key 1 NX EX 90`（TTL ≥ 90 秒覆盖完整 `±1` 窗口）；若返回 `null`（已存在），立即拒绝该次登录；
     - 进阶加固：同时在用户 TOTP 记录维护单调递增的 `lastVerifiedStep`，拒绝任何 `matchedStep <= lastVerifiedStep` 的回退重放。
3. **密钥加密落库（禁止明文入库）**：
   - TOTP 校验必须由服务端还原原始共享密钥参与 HMAC，不能做单向哈希，因此落库前必须进行**认证加密（AEAD）**。
   - 使用 `node:crypto` 原生 **`aes-256-gcm`**：
     - 密钥：32 字节主加密密钥（`TOTP_ENC_KEY`，通过环境变量/密钥管理注入，不进代码库），记录版本号前缀（如 `v1`）以支持密钥轮换；
     - IV：每次加密生成唯一 **12 字节（96 bit）** `crypto.randomBytes(12)`，严禁复用 IV；
     - AAD（附加认证数据）：绑定 `userId`（`cipher.setAAD(Buffer.from(userId, 'utf8'))`），防止数据库层跨用户替换密文；
     - 存储格式：`v1:<iv_b64url>:<authTag_b64url>:<ciphertext_b64url>`。

**一手来源**：
- RFC 6238（TOTP 规范，含 §5.2 防重放与 Appendix B 测试向量）：https://datatracker.ietf.org/doc/html/rfc6238
- RFC 4226（HOTP 规范，含密钥长度建议与动态截断）：https://datatracker.ietf.org/doc/html/rfc4226
- Google Authenticator Key URI Format 官方 Wiki：https://github.com/google/google-authenticator/wiki/Key-Uri-Format
- `oslo-project/otp`（`@oslojs/otp`）：https://github.com/oslo-project/otp / https://www.npmjs.com/package/@oslojs/otp
- `hectorm/otpauth`（`otpauth`）：https://github.com/hectorm/otpauth
- Node.js `node:crypto` AES-GCM 文档：https://nodejs.org/api/crypto.html#class-cipheriv

---

## 四、Cookie 解析与安全属性（Express 5 / NestJS 12 + Vite 8 Preview Proxy）

### 4.1 Express 5 / NestJS 12 读写 `HttpOnly; SameSite=Lax; Path=/auth` 最简零风险方案

本项目 `pnpm-lock.yaml` 核实：`@nestjs/platform-express@12.6.0` 已引入 **`express@5.3.0`**（以及传递依赖 `cookie@0.7.2`）。

1. **写入与清除 Cookie（零新增依赖）**：
   - 在 NestJS 12 Controller 中使用 **`@Res({ passthrough: true }) res: Response`**（保留 NestJS 响应生命周期，确保 `apps/api/src/bootstrap.ts` 中注册的全局 `StandardSchemaSerializerInterceptor` 仍正常序列化响应体）：
     ```ts
     res.cookie('refresh_token', token, {
       httpOnly: true,
       sameSite: 'lax',
       path: '/auth',
       secure: config.cookieSecure, // 见 4.2：HTTPS 为 true，容器 HTTP e2e 为 false
       maxAge: refreshTtlMs,
     })
     ```
   - 登出清除时调用 `res.clearCookie('refresh_token', { httpOnly: true, sameSite: 'lax', path: '/auth', secure: config.cookieSecure })`。
   - **Express 5 行为注意**：Express 5 中 `res.clearCookie` 会自动忽略 `maxAge`/`expires` 选项，但 **`path`、`sameSite`、`httpOnly`、`secure`（及若有 `domain`）必须与设置时完全一致**，否则浏览器不会删除该 Cookie。
2. **读取 Cookie（推荐不引入 `cookie-parser`）**：
   - 本项目仅需从 `req.headers.cookie` 读取单一固定名称的 Refresh Token Cookie（Token 本身是随机不透明令牌或已签名 JWT，不需要 Express 的 Cookie 签名机制 `cookie-signature`）。
   - **推荐方案（零新增依赖）**：编写一个 ~15 行的 RFC 6265 解析辅助函数（按 `;` 分割、按首个 `=` 切分键值、安全 `decodeURIComponent`）并封装为 NestJS 参数装饰器（如 `@RefreshCookie()`），直接读取 `req.headers.cookie`。
   - **为何不默认引入 `cookie-parser`**：`cookie-parser` 会新增 1 个直接依赖 + 2 个 CJS 传递依赖（`cookie`、`cookie-signature`）以及 `@types/cookie-parser`，而我们既不需要 `req.signedCookies`，也不需要全局中间件对所有非 `/auth` 路由解析 Cookie。

### 4.2 Vite 8 Preview Proxy 对 `Set-Cookie` 的透传行为与本仓库关键约束

核查本仓库 `apps/web/vite.config.ts` 与 Vite 官方 `server.proxy` / `preview.proxy` 文档：
- Vite 8 的 `server.proxy` 与 `preview.proxy` 底层均基于 `http-proxy`（`http-proxy-3`），**默认原样透传**上游 `api:3000` 返回的 `Set-Cookie` 响应头，并将浏览器随同源请求携带的 `Cookie` 请求头原样转发给上游。
- 结合本仓库无 bind 架构（`devenv web` 起 Vite 8 preview 在 `4173` 端口，`allowedHosts: ['web', 'localhost']`，`apiProxy` 自动由 `@ne/contracts` 的 `API_CONTRACT_ENDPOINTS` 生成），要保证浏览器与 Playwright e2e 零问题工作，必须遵守以下 **3 条不变量**：
  1. **严禁显式设置 `Domain` 属性（保持 Host-only Cookie）**：不传 `domain` 选项时，浏览器将 Cookie 绑定到当前主机名（宿主机浏览器为 `localhost`，e2e 容器内浏览器为 `web`），无需在 `vite.config.ts` 配置 `cookieDomainRewrite`。注意按 RFC 6265 §8.5，Cookie 不提供端口隔离（端口不参与匹配，例如同主机 `localhost:3000` 在 `Path=/auth` 匹配时也可能收到该 Cookie）。
  2. **`Path=/auth` 与同源代理路由零重写对齐**：`apps/web/vite.config.ts` 直接以 `endpoint.path` 作为代理键转发至 `apiOrigin`（不做路径前缀剥离）。只要登录、刷新、登出契约路径统一在 `/auth/*` 下（例如 `/auth/login`、`/auth/refresh`、`/auth/logout`），`Path=/auth` 在代理前后完全一致，浏览器仅向 `/auth/*` 发送 Refresh Cookie，避免向其他业务接口暴露。
  3. **`Secure` 属性必须按部署协议可配置（本仓库 e2e 关键坑点）**：
     - 生产 HTTPS 环境**必须**启用 `Secure`（`COOKIE_SECURE=true`）；
     - 但在本仓库容器内 e2e 环境中，Playwright 通过内网 HTTP 地址 **`http://web:4173`** 访问（非 HTTPS 且非 `localhost` 豁免域）。若后端硬编码 `secure: true`，Chromium 会**静默丢弃**上游返回的 `Set-Cookie`，导致刷新令牌链路在 e2e 中必败；
     - 因此后端应通过配置项 `COOKIE_SECURE` 控制（生产强制 `true`，本地/e2e HTTP 栈显式设 `false`），而非在 `vite.config.ts` 中写 `proxyRes` 剥离 `Secure` 的临时 hack。

**一手来源**：
- Express 5 API 参考（`res.cookie` 与 `res.clearCookie`，含 Express 5 忽略 `maxAge`/`expires` 说明）：https://expressjs.com/en/5x/api.html#res.cookie
- NestJS 官方文档 Cookies（`@Res({ passthrough: true })`）：https://docs.nestjs.com/techniques/cookies
- Vite 官方文档 `server.proxy` / `preview.proxy`（基于 `http-proxy`）：https://vite.dev/config/server-options.html#server-proxy / https://vite.dev/config/preview-options.html#preview-proxy
- `expressjs/cookie-parser` `package.json`：https://github.com/expressjs/cookie-parser/blob/master/package.json
- 本仓库代理实现：`apps/web/vite.config.ts`

---

## 来源总表

1. `panva/jose` `package.json`：https://github.com/panva/jose/blob/main/package.json
2. `panva/jose` Releases：https://github.com/panva/jose/releases
3. `jose` npm 包元数据：https://www.npmjs.com/package/jose
4. `@nestjs/jwt` 仓库：https://github.com/nestjs/jwt
5. `auth0/node-jsonwebtoken` `package.json`：https://github.com/auth0/node-jsonwebtoken/blob/master/package.json
6. `auth0/node-jsonwebtoken` EdDSA 缺失议题（#987）：https://github.com/auth0/node-jsonwebtoken/issues/987
7. Node.js `node:crypto` 官方文档（`scrypt` / `maxmem` / `timingSafeEqual` / `argon2` / `Cipheriv`）：https://nodejs.org/api/crypto.html
8. OWASP Password Storage Cheat Sheet：https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
9. C2SP PHC String Format 规范：https://github.com/C2SP/C2SP/blob/main/phc-strings.md
10. RFC 6238（TOTP: Time-Based One-Time Password Algorithm）：https://datatracker.ietf.org/doc/html/rfc6238
11. RFC 4226（HOTP: An HMAC-Based One-Time Password Algorithm）：https://datatracker.ietf.org/doc/html/rfc4226
12. Google Authenticator Key URI Format Wiki：https://github.com/google/google-authenticator/wiki/Key-Uri-Format
13. `oslo-project/otp`（`@oslojs/otp`）：https://github.com/oslo-project/otp
14. `hectorm/otpauth`（`otpauth`）：https://github.com/hectorm/otpauth
15. Express 5 API 参考（`res.cookie` / `res.clearCookie`）：https://expressjs.com/en/5x/api.html#res.cookie
16. NestJS 官方文档（Cookies）：https://docs.nestjs.com/techniques/cookies
17. Vite 官方文档（`server.proxy` / `preview.proxy`）：https://vite.dev/config/server-options.html#server-proxy
18. `expressjs/cookie-parser` `package.json`：https://github.com/expressjs/cookie-parser/blob/master/package.json
