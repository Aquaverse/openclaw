# AskPepio 三工程关系与接口调用

[开发规划](README.md) · [三工程调用关系](summary.md) · [账号服务](askpepio-service.md) · [AskPepio App](askpepio-app.md) · [LiteLLM](litellm.md)

**用户用邮箱证明身份，用所选企业确定工作空间。** 同一邮箱可以被多个企业允许登录，每次登录只进入一个企业。控制台以企业为边界管理员工、设备和模型请求。日常推理继续由本机 OpenClaw Gateway 直连 LiteLLM。

| 阅读入口                | 内容                                          |
| ----------------------- | --------------------------------------------- |
| [部署边界](#deployment) | Nginx、内网 HTTP、凭据和传输风险              |
| [身份与权限](#identity) | 企业、管理员、成员、设备和个人 Key 的对应关系 |
| [管理员交换](#exchange) | 签名、短期令牌、无感续期和退出                |
| [接口清单](#api)        | 控制台与自动开通的授权范围、用量和撤销        |
| [调用示例](#examples)   | 创建企业、加入成员及注册个人 Key              |

## 三条调用路径

```text
管理员浏览器 → accounts.pepio.ai/admin → 账号服务 → 个人管理令牌（仅超级管理员使用隔离 Master Key 通道） → LiteLLM 管理接口
员工 App / 本机网页 → 账号服务 → 选择企业 → 邮箱验证码 → 工作空间会话和凭据
本机 OpenClaw Gateway → 当前成员在本安装实例的 Virtual Key → LiteLLM → 模型
                           实例心跳和任务摘要 → 账号服务
```

控制台中的 **Gateway** 专指 LiteLLM。它控制发给模型的请求，不提供远程连接本机 Gateway、执行命令或读取员工聊天的入口。三个工程只通过接口协作，账号服务仅写 PostgreSQL 的 `askpepio` schema，禁止跨库直接修改 LiteLLM 表。

<a id="deployment"></a>

## 网络、凭据与部署边界

**交付状态**。本页是两端待实现的配置合同。基线 askpepio-service 06b1202、LiteLLM feat/nexus 4872cdf9c84。现有镜像不能靠添加这些变量启用交换。联调前由双方确认环境变量、公网入口、内网 IP、端口、kid 和权限表。192.168.1.100:4000 为示例，部署时替换成账号服务容器可达的 LiteLLM 内网地址。

### 网络路径

```text
浏览器 / App ── HTTPS ──► Nginx ──► askpepio-service
员工本机 Gateway ── HTTPS ──► Nginx ──► LiteLLM 推理入口
askpepio-service ── HTTP ──► 192.168.1.100:4000（LiteLLM 内网监听）
```

一期 HTTPS 证书由 Nginx 管理。服务间按现有部署直接走内网 HTTP，无需为内网 IP 申请证书，无需 mTLS、客户端证书或客户端 CA。用于 JWT 的两对 RSA 密钥仍需独立部署。公网入口与内网管理地址独立，后端地址不要下发给 App，不要更改 App 使用的公网 /v1 地址。

**传输风险**。JWT 只能验证断言的签名和身份。内网 HTTP 不验证对端服务器身份，也不保护响应、Bearer Token、业务请求或员工 Virtual Key 的机密性与完整性。一次性 jti 无法防止已泄露的 Bearer Token 在到期前被使用。此方案借用 OAuth 消息格式，明文链路不满足 [RFC 6749 第 3.2 节](https://www.rfc-editor.org/rfc/rfc6749.html#section-3.2) 和 [RFC 6750 第 5 节](https://www.rfc-editor.org/rfc/rfc6750.html#section-5) 的 TLS 要求。上线评审需明确接受该风险。跨主机建议加密隧道保护数据，若要求符合 OAuth 传输规范则改用内网 HTTPS，无需开放公网。

- LiteLLM 仅在所需内网接口监听，防火墙按来源和端口放行账号服务及现有受信 Nginx。公网反代禁止转发 /management/v1/askpepio/，核查所有公网别名和路径改写。保留现有受控推理及管理员入口。超级管理员的 Master Key 仅由隔离入口持有，避免通过明文跨主机发送，优先将该入口与 LiteLLM 同机部署并通过回环调用。
- 账号服务固定目标地址，禁止跟随重定向、使用客户端传入的 URL 或根据 Host、X-Forwarded-Host 决定认证目标。不要抓取或记录明文流量。访问控制和短期令牌仅降低风险，不提供链路加密。
- 管理员断言 iss 取 PUBLIC_BASE_URL，LiteLLM 与 ASKPEPIO_TRUSTED_ISSUER 做精确字符串比较，按预置公钥验签，不访问该域名。客户端断言的 iss 和 sub 均为 client_id。更换内网地址只调整 LITELLM_BASE_URL 和网络放行规则。

| 材料                 | askpepio-service                                       | LiteLLM / Andrew                                                        |
| -------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------- |
| HTTPS 证书及对应私钥 | 各自 HTTPS 入口独立管理，调用方校验证书                | 由 LiteLLM 的 HTTPS 入口管理，可用已有反向代理                          |
| console-v1 密钥对    | 私钥签控制台服务断言、管理员身份断言及会话撤销断言     | 只装公钥，限定对应 client_id、用途及受众                                |
| provision-v1 密钥对  | 私钥只用于员工自动开通                                 | 只装公钥，仅可走 client_credentials                                     |
| 短期管理 Token       | 只存在后端内存，约 5 分钟                              | 生成高熵随机不透明令牌，保存摘要及授权上下文，无需另配令牌 JWT 签名私钥 |
| Master Key           | 只在隔离的超级管理员执行入口提供，常规进程切换后不持有 | 保留原值，普通平台管理员与企业管理员不得获得                            |
| 员工 Key 加密密钥    | 保持 VIRTUAL_KEY_ENCRYPTION_KEY。安装 UUID 仅作标识    | 不得用于服务验签。LiteLLM 自身 SALT_KEY 不共享                          |

两套服务密钥按环境分别生成，无需给每位管理员、企业或设备申请证书。控制台两个 JWT 使用同一客户端私钥、不同 typ、iss、aud 和 jti，按用途独立验证。开通密钥不能签管理员断言。同一进程能读两把私钥时仅有逻辑隔离，独立 worker 部署时各自只挂载需要的私钥。

[账号服务密钥生成与配置](askpepio-service.md#keys) · [LiteLLM 验签配置](litellm.md#deploy) · [部署顺序与联合验收](README.md#checks)

<a id="identity"></a>

## 权限矩阵与身份契约

| 能力                                     | 首位平台管理员       | 其他平台管理员 | 企业管理员   | 员工       |
| ---------------------------------------- | -------------------- | -------------- | ------------ | ---------- |
| 管理平台管理员、执行 Master Key 特权操作 | 允许                 | 禁止           | 禁止         | 禁止       |
| 创建企业、可选 Team、任免企业管理员      | 允许                 | 允许           | 禁止         | 禁止       |
| 管理员工准入及实例                       | 需显式企业管理员身份 | 同左           | 仅获授权企业 | 禁止       |
| 查看本企业两页                           | 需企业授权           | 同左           | 允许         | 禁止       |
| 邮箱登录客户端                           | 均需独立员工准入     | 同左           | 同左         | 仅有效成员 |

管理员可管理多家企业，一个企业可设多名管理员。平台运维查看同步健康与失败原因，不默认获得客户请求记录。企业必须先创建，员工和企业管理员必须归属企业，业务 Team 可空。单纯授予控制台权限不发推理 Key。

### 身份契约

| 标识                                                    | 唯一含义                                                                               |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| user_id                                                 | 账号服务内部全局邮箱主体。仅用于身份匹配，不作为跨企业资源查询条件                     |
| org_id / litellm_org_id                                 | 本地企业及远端组织的不可变映射，企业改名不改变映射                                     |
| member_id = 对外 ap_user_id = LiteLLM user_id           | 同一企业成员跨设备共用一个用户和总额度，按实例分别发 Key（LiteLLM 侧置空 `user_email`，零表主键破坏实现全局 `LiteLLM_UserTable` 按企业隔离用户） |
| device_id                                               | 每个本机用户、每套安装环境一个随机 UUID。跨账号复用，不能用来登录                      |
| instance_id / agent_id                                  | 服务端按企业、成员、安装分配实例，实例下默认一个 main Agent。管理端仅展示本企业实例 ID |
| session_id / audit_context_id / request_id / attempt_id | 分别用于撤销登录、关联业务上下文、标识一次逻辑推理及一次真实上游尝试，不能互作授权凭据 |

例：同一邮箱在甲、乙都有准入。第一次选甲得到 M1/K1，选乙得到 M2/K2，返回甲恢复 M1/K1 和甲的对话。旧企业未清退时仍可能允许进入甲，选择器只能明确归属，无法证明离职。必须由甲禁用成员或撤销准入。不同机构不得互查对方成员身份，不自动转移历史或合并账单。

以下为两个后端的调用约定。AskPepio 已有客户端 Access Token、Refresh Token 和验证码不进入 LiteLLM。下文 /management/v1/askpepio 下的路由都是**待开发契约**，不能直接在当前部署调用。与其他文档存在实现选项时，以本页为推荐方案。

## 1. 现网与差距

现有 `askpepio-service/service/keys.py` 的 provision 用 httpx 访问 LITELLM_BASE_URL（管理根地址，不带 /v1），管理请求携带 Bearer LITELLM_MASTER_KEY。首次按 /user/info、/user/new、模板 /key/info、/key/generate、绑定 /key/info 执行。已激活绑定直接解密复用，available_models 另用个人 Key 调 GET /v1/models。`service/admin.py` 只写本地组织，现有 Key 未显式传 organization_id。

新分支的三个约束决定采用受限服务接口。

- `litellm/proxy/management_endpoints/organization_endpoints.py` 的 new_organization 显式要求 PROXY_ADMIN。[Andrew 已用 PROXY_ADMIN 个人 Token 创建组织成功](litellm.md)，需区分功能可用和个人受限令牌获权。原生接口因角色不足返回的 401 不属于 token_expired。不能给账号服务通用全局管理员身份。
- `litellm/proxy/management_endpoints/internal_user_endpoints.py` 的 /user/new 对 user_id 和 user_email 分别查重，邮箱忽略大小写。所有新增受管主体按稳定 ID 建立，省略 user_email，不把真实邮箱当跨组织唯一键。显示邮箱通过受限映射查询，旧绑定不改 ID。
- `litellm/types/proxy/management_endpoints/key_requests.py` 支持 organization_id、team_id 和 key_type。**直接指定所属组织，业务 Team 可空**。不默认创建隐藏 Team。management 类型本身不能代表某位管理员或自动续期。

## 2. 两种登录场景

| 场景             | 登录入口和凭据                                                      | LiteLLM 用谁的身份                                                                              |
| ---------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 员工使用 App     | 邮箱验证码、产品 Access Token 和 Refresh Token 继续由 AskPepio 管理 | 首次开通由企业受限服务主体执行，按企业模型策略建立成员及 Virtual Key。日常推理由个人 Key 认证   |
| 管理员使用控制台 | 管理员只登录 askpepio-service，本流程不经过 App                     | 超级管理员走隔离的 Master Key 通道。其他平台及企业管理员使用各自真实 LiteLLM 账号的短期管理令牌 |

员工的基础登录与 Key 交付已有实现，企业准入和策略同步仍需开发。企业管理员离线时员工也能开通。自动作业与人工操作采用不同 client_id、独立 RSA 密钥对和权限集合，不能互换。下文重点是第二种场景。

### 2.1 为每位管理员建立真实账号

1. 部署时 LiteLLM 登记可信的账号服务签名公钥、发行者、受众及每个 client_id 的允许用途。超级管理员经隔离入口使用 Master Key 建立信任和管理平台管理员，记录真实操作人，不将 Master Key 注入常规后端。只允许固定动作，禁止任意请求转发。
2. 创建普通平台管理员时由超级管理员发起，创建企业管理员时由已获权的平台管理员以本人管理令牌发起。账号服务先分配不可变 admin_id 并标为 pending，再调用第 4 节对应 PUT。LiteLLM 在同一受控操作中创建真实用户、写入身份映射并绑定权限。沿用 /user/new 业务逻辑，示例如下。

```json
{
  "user_id": "admin/71c9f819-a52c-435a-a249-e201a35fb792",
  "user_role": "internal_user",
  "auto_create_key": false
}
```

3. 平台管理员在 LiteLLM 持有受限平台管理授权。企业管理员通过 /organization/member_add 的业务操作授予目标组织 org_admin，授权多家企业时只增加组织关系。使用独立的授权字段限制可执行动作，禁止通用代理管理员权限。管理账号不设置 LiteLLM 本地密码，关闭这类账号的原生密码登录、密码重置、邀请和自行发 Key 路径。同一人兼员工时，另建推理成员，避免混用权限。
4. 账号服务持久化 admin_id、litellm_user_id（唯一）、同步状态和企业授权，LiteLLM 唯一映射 (issuer, subject) → 本地 user_id。双方以 ID 关联，邮箱仅供展示，不按邮箱自动认领原有高权限账号。确认远端用户、授权与企业匹配后才激活。失败按操作 ID 补偿，禁止首次换令牌时自动建管理员。
5. 控制台若用密码登录，账号服务只保存自身密码的 Argon2id 哈希。哈希无法用于代登录。不保存 LiteLLM 用户密码、可逆密码副本或每人一把长期管理 Key。

<a id="exchange"></a>

## 3. 管理员个人令牌交换与无感续期

当前分支 `litellm/proxy/proxy_server.py` 的 /v2/login 接收用户名密码并生成 UI 会话，/v3/login/exchange 依赖配置 control_plane_url 的 worker 和一次性 code。两者都不作为本方案的代登录协议。UI 时长由 LITELLM_UI_SESSION_DURATION 控制，源码默认 24h，实际部署值需另查。以下 5 分钟只针对拟新增的管理令牌。

### 3.1 首次访问 LiteLLM 时按需交换

浏览器和 App 经 Nginx HTTPS 访问外部入口。askpepio-service 通过固定内网 IP 和 HTTP 直连 LiteLLM，不经公网反代，不使用 mTLS。内网明文是本部署与标准 OAuth TLS 要求的差异，见[传输风险](summary.md#deployment)。接口格式参考 [RFC 7523](https://www.rfc-editor.org/rfc/rfc7523.html) 的 JWT 客户端认证及 [RFC 8693](https://www.rfc-editor.org/rfc/rfc8693.html) 的个人身份交换。[双方部署边界](summary.md#deployment)列出了配置与密钥交接入口。下方域名和时间为示例，生产使用实际地址、当前 UTC 时间及新的随机 jti。

| 签名对象                | JOSE typ      | iss / sub                        | aud                       | 签名密钥     |
| ----------------------- | ------------- | -------------------------------- | ------------------------- | ------------ |
| 控制台 client_assertion | ap-client+jwt | 都是 askpepio-console            | litellm-askpepio-token    | console-v1   |
| 管理员 subject_token    | ap-admin+jwt  | 可信账号服务 URL / 当前 admin_id | litellm-askpepio-exchange | console-v1   |
| 开通 client_assertion   | ap-client+jwt | 都是 askpepio-provision          | litellm-askpepio-token    | provision-v1 |
| 退出 client_assertion   | ap-revoke+jwt | 都是 askpepio-console            | litellm-askpepio-revoke   | console-v1   |

所有 JWT 使用 RS256，受保护头必须包含 alg、kid 和对应 typ。服务端按接口与参数位置先确定允许的用途，严格匹配各字段。两个签名的 jti 必须独立，最长 60 秒。缓存仅保存下游返回的短期 Token，不缓存或重用一次性断言。

控制台服务断言示例。aud 是双方约定的固定逻辑标识。只有管理员 subject_token 的 iss 使用 https://accounts.pepio.ai，LiteLLM 使用本地公钥验证，不回调该地址。

```json
{
  "iss": "askpepio-console",
  "sub": "askpepio-console",
  "aud": "litellm-askpepio-token",
  "iat": 1800000000,
  "exp": 1800000060,
  "jti": "console-request-01"
}
```

管理员身份断言示例。AskPepio 认证模块在验证管理员当前会话、目标组织及操作之后，签发一次性身份断言。浏览器不得提供待签名的任意 admin_id、角色或目标权限。签名模块只能从可信管理员会话生成主体。LiteLLM 信任该发行者对身份的证明，权限由 LiteLLM 自己复核。

```json
{
  "iss": "https://accounts.pepio.ai",
  "sub": "71c9f819-a52c-435a-a249-e201a35fb792",
  "aud": "litellm-askpepio-exchange",
  "client_id": "askpepio-console",
  "sid": "session-reference",
  "org_id": "org-a",
  "scope": "usage.read",
  "iat": 1800000000,
  "exp": 1800000060,
  "jti": "unique-once"
}
```

sid 是非秘密会话引用。控制台的两份断言用同一个控制台 kid，必须分别签名。仅发往交换接口，不转交 AskPepio 原始会话令牌。平台级操作使用明确的平台范围，企业操作一次只选一个组织。以下表单按字段分行示意，实际按 URL 表单编码。

```http
POST /management/v1/askpepio/token
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
client_id=askpepio-console
client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer
client_assertion=<signed-console-assertion>
subject_token_type=urn:ietf:params:oauth:token-type:jwt
subject_token=<signed-admin-assertion>
audience=litellm-askpepio-management
scope=usage.read
```

LiteLLM 先用登记公钥验证 client_assertion，再单独验证 subject_token。要求前者 iss、sub 与表单 client_id 及后者 client_id 一致，后者 iss 匹配可信发行者。分别校验用途、签名、aud、时间、一次性 jti，核对表单与签名中的 scope 及实际目标组织。按 (iss, sub) 查真实用户，确认账号有效、组织关系和操作均获准。找不到映射或已停用直接拒绝。禁止凭断言授予 root。返回值示意如下。

```json
{
  "access_token": "<opaque-management-token>",
  "issued_token_type": "urn:ietf:params:oauth:token-type:access_token",
  "token_type": "Bearer",
  "expires_in": 300,
  "scope": "usage.read"
}
```

LiteLLM 存令牌摘要，关联实际 user_id、client_id、sid、组织、范围和到期时间。受限接口还原当前个人身份并检查资源归属和实时权限。审计记录个人 user_id 和代理服务 client_id，禁止通过 X-User-ID 等请求头覆盖身份。

### 3.2 过期时无感重取

- 每次管理请求先检查 AskPepio 会话及授权。按环境、client_id、admin_id、sid、企业、scope 和授权版本隔离内存缓存，切换企业必须使用目标范围。剩余不足 30 秒或缓存丢失时按需重新签发断言并交换，同一缓存键只允许一次并发换取。无需后台定时给所有管理员续期。
- 例如管理员 09:00 查询用量，令牌 09:05 到期。09:12 再查询时，只要 AskPepio 会话有效，服务端重新签署断言并取得该管理员的新令牌。无需重新输入密码，浏览器收不到 LiteLLM 令牌。服务重启后流程相同。
- 明确 401 token_expired 时清缓存，重新授权并换取一次。只读请求和有幂等键的写入最多重放一次。403、未映射、已撤权禁止重试或升级权限。下游异常返回可重试的服务错误，不把管理员误登出。
- 退出时删除对应缓存并调用会话撤销接口。禁用账号或调整角色时同步撤权，LiteLLM 每次复核有效角色。撤销未送达时禁止重新交换并重试撤销，短令牌到期限制残余窗口。账号服务会话已过期时不得代为续期。
- 无人值守的成员开通使用同一 token 地址的独立 client_credentials 分支，仅允许已登记的开通服务签名身份、指定组织及 member.provision、key.provision 等动作。禁止提交管理员 subject 或获得管理控制台权限。

### 3.3 不同身份对应的操作

| 触发动作                 | 签名身份与范围                                                                                                                            | 交换后的请求                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 普通平台管理员创建新企业 | 控制台双断言，个人断言绑定 admin_id、sid、scope=org.create、target_type=platform、target_org_id=拟创建的 UUID。此时不要求已有组织成员关系 | PUT /organizations/{org_id}，仅限该目标和新建操作，不可覆盖现有组织    |
| 平台管理员任命企业管理员 | 换本人 org_admin.assign 令牌，签入已建 org_id，检查平台权限                                                                               | PUT /organizations/{org_id}/admins/{admin_id}                          |
| 企业管理员查询用量       | 控制台双断言，签入当前 org_id 和 usage.read，检查该企业 org_admin 身份                                                                    | GET /organizations/{org_id}/usage，切企业重换，不能读取其他企业        |
| 企业管理员禁用员工       | 同一管理员另换 member.manage 令牌                                                                                                         | PATCH /organizations/{org_id}/members/{member_id}/status，校验成员归属 |
| 员工首次开通             | 仅开通服务断言，按单次操作申请 member.provision、key.provision 或重登用的 key.inspect                                                     | 先 PUT 成员，再 PUT 个人 Key，禁止使用管理员会话                       |
| 超级管理员管理平台管理员 | 隔离入口验证 root 本人并审计，使用 Master Key，不交换个人令牌                                                                             | PUT /platform-admins/{admin_id}                                        |

平台新建操作缓存键必须包含 target_type 和 target_org_id。管理操作的白名单取当前主体授权、客户端权限与请求范围的交集。JWT 不能自行指定全局角色。LiteLLM 生成的令牌记录实际用户和限定目标，业务请求只发送 Bearer 短令牌，不再发送前两份 JWT。

### 3.4 员工自动开通和控制台退出

开通服务 JWT 除通用字段外必须签入 org_id、member_id、scope。LiteLLM 检查该组织已登记服务授权，表单 scope 与 JWT 完全相同，后续 URL 的组织及成员与令牌一致。缓存包含成员和动作。禁止向此分支传 subject_token。开通令牌仅用于对应成员操作，允许重登时按 key.inspect 获取本人目录和绑定状态，不能调用管理员用量或组织管理路由。

```http
POST /management/v1/askpepio/token
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials
client_id=askpepio-provision
client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer
client_assertion=<signed-provision-assertion>
scope=member.provision
```

退出时账号服务先本地失效会话，再签一份 ap-revoke+jwt，用独立 jti，附加 admin_id、sid 和 action=session.revoke。LiteLLM 从已验签字段取得撤销目标，校验主体、发行者和 sid 的绑定，撤销该会话在所有组织的管理令牌，阻止已签发但未使用的断言再次换取。此路径不依赖即将撤销的令牌。重复提交使用新断言，按相同 sid 幂等返回 204。

```http
POST /management/v1/askpepio/sessions/revoke
Content-Type: application/x-www-form-urlencoded

client_id=askpepio-console
client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer
client_assertion=<signed-revoke-assertion>
```

**失败处理**。交换接口对无效客户端返回 401 invalid_client，错误或重放的个人断言返回 400 invalid_grant，申请越权范围返回 400 invalid_scope。管理业务接口只对明确的 401 token_expired 自动重换一次，其他 401、403、撤销或组织不匹配不可通过重试提权。平台管理员及企业管理员的原始会话、员工的产品 Refresh Token 均不交给 LiteLLM。

<a id="api"></a>

## 4. 双方接口清单

以下路径统一加 `/management/v1/askpepio`。除换令牌、会话撤销和超级管理员隔离通道外均使用 Authorization Bearer 管理令牌。写入携带 Idempotency-Key 和 X-Request-ID，读写均限定调用主体。右列是 LiteLLM 内部复用的原生能力，不能将受限令牌直接用于通用后台。抽出原生接口共享的业务操作，由入口分别鉴权，禁止伪造 PROXY_ADMIN 角色或内部调用 Master Key。

| 账号服务请求                                                                | 权限与输出                                                             | LiteLLM 内部复用                                                                                 |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| PUT /platform-admins/{admin_id}                                             | root 独占，登记或停用平台操作主体                                      | 创建真实用户及独立管理身份映射，不签发个人 Key                                                   |
| PUT /organizations/{org_id}                                                 | org.create 或 org.update，返回 organization_id、状态及版本             | /organization/new、/organization/update、/organization/info                                      |
| PUT /organizations/{org_id}/teams/{team_id}                                 | team.manage，返回远端 team_id                                          | /team/new、/team/update，验证组织一致                                                            |
| PUT /organizations/{org_id}/admins/{admin_id}                               | org_admin.assign，加入或撤销管理授权                                   | /user/new 关闭自动发 Key，/organization/member_add、member_update、member_delete，角色 org_admin |
| PUT /organizations/{org_id}/members/{member_id}                             | member.provision，建立或核对普通成员                                   | /user/info、/user/new、/organization/member_add，角色 internal_user，有 Team 再 /team/member_add |
| PUT /organizations/{org_id}/members/{member_id}/instances/{instance_id}/key        | key.provision，仅同组织受限开通主体，返回摘要和有效模型                       | 读取指定模板、/key/generate、/key/info、模型目录                                                 |
| PATCH /organizations/{org_id}/members/{member_id}/instances/{instance_id}/key/status | 本企业管理员或开通主体 key.status，暂停（普通退出）、恢复或永久停用（强退）实例 Key | 核对预期 key_id 与绑定版本，调 /key/block、/key/unblock 并确认鉴权缓存失效                       |
| PATCH /organizations/{org_id}/members/{member_id}/status                           | member.manage，禁用或恢复成员                                                 | 批量 /key/block、/key/unblock（含旧 legacy 共享 Key）和缓存失效，恢复不得解除其他风控封禁        |
| GET /organizations/{org_id}/members/{member_id}/instances/{instance_id}/key | key.inspect，返回归属、启用状态和目录，不返回明文                      | 按持久绑定查 /key/info 和当前模型权益                                                            |
| GET /organizations/{org_id}/usage                                           | usage.read，仅当前企业个人管理令牌                                     | 调用现有按范围授权的用量聚合逻辑                                                                 |
| POST /sessions/revoke                                                       | 控制台专用撤销断言，仅可撤销本发行者的指定 sid，不要求原管理令牌仍有效 | 撤销对应令牌和阻止该 sid 后续交换                                                                |
| GET /operations/{operation_id}                                              | 仅原调用范围，返回 pending、succeeded 或 failed                        | 用于超时对账，响应不含秘密                                                                       |

内部 /user/new 使用 `auto_create_key=false`，全局用户角色保持普通，组织管理员权限只在组织成员关系授予。若管理员本人也是员工，分别使用 admin/<id> 和 member_id。企业同步流程如下。

```text
平台操作主体 → PUT /organizations/{org_id} → 持久化远端 ID
             → 可选 PUT .../teams/{team_id}
             → PUT .../admins/{admin_id}
企业管理员   → 添加邮箱或后缀，仅保存准入规则，不发邮件、不预建 LiteLLM 用户
存量迁移     → 按平台指定组织核对已有 LiteLLM 身份和 Key，禁止按新用户重复开通
首次验证成功 → 企业开通主体 PUT .../members/{member_id}
             → PUT .../members/{member_id}/instances/{instance_id}/key → 核验并交付设备 Key
```

### 4.1 两页所需的用量与撤销契约

以下是一期双方需要对齐的逻辑接口。若原生接口的权限和返回粒度完全满足，直接适配，不强求新增同名路由。模型管理与脱敏写操作见 [Gateway 待评审方案](litellm.md#gateway)。

- `GET /organizations/{org_id}/usage` 使用个人 usage.read 令牌，提交 from、to、bucket（2h、24h 或整个窗口）、group_by（member、instance 或组织）、cursor。上限 30 天，同一查询固定截止时间。LiteLLM 端按已授权组织过滤，按已记录的请求开始时间分桶，以计量记录唯一 request_id 去重、合计 total_tokens。按调用时 `LiteLLM_SpendLogs` 已固化的 `organization_id`、`user_id` 与持久化 `(org_id, member_id, instance_id, key_id)` 历史映射聚合（不使用请求正文 user，也不做 `INNER JOIN LiteLLM_VerificationToken` 活跃表过滤——LiteLLM `/key/delete` 仅移出活跃表并归档至 `LiteLLM_DeletedVerificationToken`，删除或轮换 Virtual Key 绝不减少历史 Token 用量）。关联不到组织的旧数据保留待核对，不能暴露给任意企业。
- 结果只含聚合、数据覆盖、下一页及统计截止点。实例分组中无可靠映射返回 null，高层聚合不可重复加入下层数据。普通未分桶的活跃数按完整时段去重，避免把各桶相加。可用实例 ID 集合在账号服务与任务活动合并。访问旧快照时复查组织权限。

```json
{
  "as_of": "2026-12-17T04:00:00Z",
  "coverage": "partial",
  "rows": [
    { "member_id": "m1", "instance_id": "i1", "total_tokens": 100, "calls": 2 },
    { "member_id": "m1", "instance_id": null, "total_tokens": 30, "calls": 1 }
  ],
  "next_cursor": null
}
```

<a id="device-usage"></a>

### 同一成员两台设备如何分别计量

**在线与任务。** 登录验证邮箱和企业后绑定安装 UUID，之后 Access Token 确认会话，UUID 校验安装。账号服务按已绑定的实例记录心跳和任务。设备名与 IP 可变，不能充当主键。管理员 Token Exchange 与员工上报互相独立。

**推荐方案。** 一个企业成员对应一个 LiteLLM user_id，每个安装实例独有一把有效 Virtual Key。普通推理只发标准 Authorization Bearer。原拟议的 `X-AskPepio-Inference-Session` 用于在共享 Key 下区分会话和单独撤销。改按实例发 Key 后取消该请求头及相应登记服务。产品 Access Token、UUID 和管理员令牌均不发给模型。

| 成员 | 安装  | LiteLLM 用户 | Key | 示例用量 |
| ---- | ----- | ------------ | --- | -------: |
| A    | Mac 1 | A            | K1  |      100 |
| A    | Mac 2 | A            | K2  |       60 |
| B    | Mac 1 | B            | K3  |       40 |

A 的两台设备共 160 Token。若另有旧共享 Key 消耗 20，则 A 合计 180，其中 20 单列未归属。轮换后保留新旧 Key 摘要与实例的历史映射。统计反映凭据归属，复制凭据到其他机器仍会记到原实例。

1. 验证邮箱和企业后，账号服务按成员和安装 UUID 解析实例。登录可带 `cached_key_id`，仅用于减少明文交付。服务端从绑定读取期望摘要并核验 LiteLLM 的所有者、状态和权限。
2. 命中时返回 `key_action=reuse`、key_id、实例、产品会话和模型目录。客户端核对安全缓存后安装。未命中或缓存丢失时返回 `key_action=install` 和服务端已绑定的 Key。只有新实例、明确轮换或已确认旧 Key 失效且允许重发时才创建。旧客户端始终下发其可用的完整响应，不能把未绑定设备的旧协议当成新实例。
3. 普通退出停止 Gateway、撤销产品会话并封禁该实例 Key。仅在确认封禁后允许保留安全缓存。重新验证后仅解除由普通退出造成的封禁。强退时永久停用旧 Key，下次允许登录时轮换。风控或管理员禁用期间禁止换 Key 绕过。
4. 拟新增 `PATCH /organizations/{org_id}/members/{member_id}/instances/{instance_id}/key/status`。按操作分别校验本企业管理权限或受限开通主体的 key.status 权限，传 operation_id、预期 key_id、绑定版本、目标状态和原因。执行前核对当前会话及绑定，拒绝迟到的旧退出作业。仅在 LiteLLM 确认状态和鉴权缓存失效后显示完成。
5. 设备共用成员级预算、RPM 和 TPM。按 Key 单独复制整份额度会放大权益，必须先验证成员级限制在并发、多设备、轮换时均有效。详见[LiteLLM 验证](litellm.md)。

<a id="examples"></a>

## 5. 组织、个人和 Key 示例

以下为调用顺序，org-a、member-a 代指正式 UUID。组织与成员使用不同管理令牌，权限与表中一致。

```http
PUT /management/v1/askpepio/organizations/org-a
Authorization: Bearer <platform-org-create-token>
Idempotency-Key: op-org-a

{"organization_alias":"甲公司","models":["model-a","model-b"]}

200
{"organization_id":"org-a","status":"active","version":1}
```

```http
PUT /management/v1/askpepio/organizations/org-a/members/member-a
Authorization: Bearer <org-a-member-token>
Idempotency-Key: op-member-a

{"team_id":null}

200
{"organization_id":"org-a","user_id":"member-a","role":"internal_user","team_id":null}
```

```http
PUT /management/v1/askpepio/organizations/org-a/members/member-a/instances/instance-a/key
Authorization: Bearer <org-a-key-token>
Idempotency-Key: op-key-a-instance-a

{"key":"<candidate-secret>","key_id":"<sha256>","template_ref":"open-sol"}

200
{"organization_id":"org-a","user_id":"member-a","instance_id":"instance-a","team_id":null,"key_id":"<sha256>","active":true,"models":["model-a"],"model_configurations":{"model-a":{"max_input_tokens":256000}}}
```

- 继续由账号服务生成高熵随机候选 Key，先用 VIRTUAL_KEY_ENCRYPTION_KEY 加密落库并登记摘要，再经内网 HTTP 交 LiteLLM 注册，此段候选 Key 对链路监听者可见。仅开通时传一次候选明文，重试复用同一候选。禁记请求体、Authorization、候选 Key、断言及响应秘密。LiteLLM 不需提供明文取回接口。
- LiteLLM 由服务端映射 open-sol 到批准的模板 ID，读取最新直接权益，与组织、可选 Team、成员限制取交集，不接受调用者任意指定可复制的 Key。禁用状态、已用额度和凭据不复制。交集为空拒绝。内部 /key/generate 显式设置 key、user_id、organization_id、可选 team_id、唯一别名和受限推理路由。验证 /v1/models 可访问及所有管理路由被拒。
- 回读并校验摘要、成员、实例、企业、Team、启用状态和模型。账号服务只在全部匹配后置 active，按登录缓存协商结果交付设备 Key 和目录。控制台不提供 Key 查看按钮。
- 同一幂等键按调用方、组织和操作绑定请求摘要，相同请求返回同一结果，不同内容返回 409。网络超时先查 operation_id（取原 Idempotency-Key）再决定是否重放。数据库唯一约束保证同成员同一实例同一时刻只有一个有效绑定。401 token_expired 重新交换后仅重放一次，403 不提权，429 遵循 Retry-After，远端异常保持 pending 并告警。

## 6. 两个工程的最小联调范围

账号服务新增独立管理客户端及令牌缓存，将 service/keys.py 的 Master Key 调用替换为上述契约。LiteLLM 先交付 token、组织、管理员、成员、Key 和状态查询，提供可核验的 OpenAPI 与错误码。对同一邮箱分别开通甲乙两个成员，验证两个不同 Key、跨企业操作拒绝、无 Team 也能查到组织归属、管理令牌过期自动恢复、超时重放不多发 Key、停用后原 Key 被拒。首轮可用隔离的两个后端完成，不依赖网页或 App 改造。

**管理员独立验收**：以两名管理员分别操作同一企业，核对 LiteLLM 用户表有两个账号且审计记录为两个人。让令牌到期并重启账号服务，原有效控制台会话仍可操作。复测同一管理员切换企业、旧断言重放、退出后旧令牌、撤销一项授权及自动开通身份访问后台，均应按范围拒绝。无需启动 App。
