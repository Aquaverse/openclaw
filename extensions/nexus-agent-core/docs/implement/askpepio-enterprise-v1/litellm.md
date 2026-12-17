# LiteLLM · 企业身份、用量与模型 Gateway

[开发规划](README.md) · [三工程调用关系](summary.md) · [账号服务](askpepio-service.md) · [AskPepio App](askpepio-app.md) · [LiteLLM](litellm.md)

[一期复用与改造](#phase1) · [公钥核验与部署](#deploy) · [后续 Gateway 评审](#gateway)

<a id="phase1"></a>

管理 API 具体调用以 [双后端接口契约](summary.md#api) 为准，下文原生路径表示服务内部复用能力。

## L1 · 复用清单

以 `../litellm` 的 `feat/nexus` 为唯一源码基线。已复核 Andrew 的 `4872cdf9c84`，该提交调整全局许可判断，`proxy_server.py` 用该判断初始化 premium_user。组织路由仍读取此值并校验调用身份。无需再安排修改许可判断的开发任务。全局变化也会影响其他功能，需在部署镜像上验证实际接口和角色限制，不能以提交说明代替运行结果。

**2026-12-17 联调记录**。Andrew 反馈配置 `LITELLM_LICENSE="local-dev"` 后已成功创建组织。当前源码 `litellm/proxy/auth/litellm_license.py` 的 is_premium() 直接返回 True，未发现针对该字符串的特殊授权逻辑。保留此项作为已报告的测试环境条件，不将其列为必要配置。已确认使用 PROXY_ADMIN 用户自己的 Token。

原生 POST /organization/new 有两层独立检查。organization_endpoints.py 的路由依赖检查 premium_user，未通过返回 403。new_organization 另检查调用者 PROXY_ADMIN，角色不符时返回 401。后者不应触发自动续期。验收分别记录镜像提交、调用主体、实际角色、路由、状态码及返回的组织 ID，禁止记录密钥。隔离环境下分别验证代理管理员可创建、仅 org_admin 不可创建、受限平台管理员通过拟新增的授权入口可创建且不能管理平台管理员。

下列路径相对 `litellm/proxy/`。优先复用对应业务实现，新增接口仅补齐未覆盖的契约，先与 Andrew 对齐在研变更。

| 源码                                                                                | 复用范围与差距                                                                                                                 |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| management_endpoints/organization_endpoints.py、team_endpoints.py                   | 组织创建、查询、更新、成员角色、Team 与成员。验证 organization/member_add 和 member_update 的实际角色约束                      |
| management_endpoints/key_management_endpoints.py、schema.prisma                     | Key 创建、查询、阻断、恢复，校验实际返回的组织、Team 和所有者。避免仅靠 metadata 授权                                          |
| auth/jwt.py、proxy_server.py                                                        | 复用签名验证和标准身份上下文。不能假设现有 UI 登录令牌支持服务间委托或透明续期                                                 |
| analytics_endpoints/cost_attribution_endpoints.py、spend_tracking/cost_attribution/ | 已有 management 类型和目标 scope 检查、generation、attempt、receipt、summary。先验证聚合粒度，缺少的成员及实例维度由本工程补齐 |
| credential_endpoints/byok/                                                          | 后续 Gateway 评审再复用凭据状态与 Team 范围，区分供应商凭据和员工 Virtual Key                                                  |
| guardrails/guardrail_hooks/local_presidio/、仓库根 custom_presidio.py               | 后续 Gateway 评审再复用实际检测、替换和恢复，补企业策略快照及安全统计，禁止每个请求改全局环境变量                              |

## L2 · 管理令牌与最小权限

**三类凭据独立。** 产品会话只访问账号服务，管理 Access Token 只调用白名单管理接口，设备 Virtual Key 只推理和查询本人模型。禁止将管理令牌、Master Key 和供应商密钥返回浏览器或 App。

| 主体           | LiteLLM 映射与权限上限                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 首位平台管理员 | 通过隔离的 Master Key 通道调用，验证 root、近期再认证、记录审计后由独立受控进程使用 Master Key。无透传任意 URL 的代理                                                                 |
| 普通平台管理员 | 独立 admin subject，按平台职责授予 org.create、org.update、team.manage、org_admin.assign 和平台供应商配置。禁止管理代理管理员、修改信任或读取全局 Key。不能直接发放无限制 PROXY_ADMIN |
| 企业管理员     | 独立管理主体绑定目标组织 ORG_ADMIN 和允许的员工和用量权限。禁止任命平台或企业管理员、访问其他组织、读取原始 Key 或覆盖平台策略                                                        |
| 开通与同步作业 | 按企业持久授权的服务主体，只能开通已准入成员、读取模板白名单字段、管理本企业绑定、撤销实例。后台不能缓存某位管理员登录令牌代跑                                                        |

管理主体与同邮箱推理用户分别使用 `admin/<uuid>` 和成员 UUID。组织成员关系在 LiteLLM 真实落库。若某原生角色权限过宽，只开放受限入口，以服务端角色、当前组织成员关系、目标资源真实归属和允许操作的交集授权。管理令牌不能换取原生全局管理 Key，不能用于其他通用路由。

### 交换及自动续期（拟新增）

按 [两种登录场景及个人令牌交换](summary.md#exchange) 实现。每位非超级管理员在 LiteLLM 有独立的真实用户记录，按发行者和管理员 ID 映射。控制台浏览器经 Nginx HTTPS 登录账号服务，由账号服务经固定内网 HTTP 地址提交独立签名的客户端断言和个人身份断言，交换对应管理员的短期令牌。仅自动开通作业使用 client_credentials。停用、退出和授权变更应同步撤销，管理令牌缓存按管理员会话、企业和权限隔离。

按[双端部署清单](summary.md#deployment)加载两个客户端各自的公钥及 kid 白名单。LiteLLM 只验签，不持有 AskPepio 的私钥。仅用随机不透明管理 Token 及摘要存储，第一版无需另外创建管理令牌签名密钥。使用固定逻辑受众，不依赖请求 Host、内网 IP 或外部域名推导 aud。配合实现分用途验证、重放拒绝、会话撤销和受限入口。账号服务常规进程、定时同步进程和前端均不注入 LITELLM_MASTER_KEY。

## L3 · 建组织、建成员和发 Key

| 触发点           | 执行顺序和完成判定                                                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 平台创建企业     | 账号事务写 pending 与同步作业 → /organization/new → /organization/info 核对 → 保存远端 ID → active。新建请求还没有远端 ID，限平台 org.create。使用本地 org_id 作外部幂等标识                           |
| 设管理员和 Team  | /user/new 关闭自动发 Key → /organization/member_add 或 member_update。可选 /team/new 指定远端组织，再 /team/member_add。移除、停用同步撤权                                                             |
| 员工首次验证     | 校验组织映射，按 member_id 查询或创建普通用户，加入组织及所选 Team。Key 直接指定 organization_id，无业务 Team 时省略 team_id                                                                           |
| Key 绑定         | 延用 service/keys.py 先加密保存候选 Key 和摘要，再 /key/generate 显式传 user_id、organization_id 和适用的 team_id。经 /key/info 回读所有者、组织链、模型和禁用状态后才交付。禁止按邮箱复用其他组织用户 |
| 重登、调组、停用 | 重登核对并复用有效绑定。调组复核权限，旧绑定无权再用后才发新凭据。停用调用 /key/block 并使鉴权缓存失效。恢复仅解除本流程造成的禁用，保留风控封禁                                                       |

Key 别名建议 `askpepio/<org短码>/<member短码>/<instance短码>/<版本>`，管理员在授权范围内查看关联邮箱。已核对 /user/new 对邮箱查重，新增受管用户仅传唯一 ID 并由控制台按授权映射展示邮箱。不能创建同名后用第一条搜索结果绑定。

各写入带稳定业务操作 ID。原生接口缺少幂等或外部 ID 查找时，在 LiteLLM 增加持久化映射与唯一约束，提供按操作 ID 查结果。账号作业按 pending → active 或 failed 重试，响应丢失先核对同一目标，发现冲突转人工，禁止按名字猜测或重复创建。远程调用不长时间占用账号库事务。

### 全局 `LiteLLM_UserTable` 按 Org 隔离与增量 Schema 范围（零原表破坏）

- **不改 `LiteLLM_UserTable` 表主键实现按企业隔离用户**：`LiteLLM_UserTable` 为全局单主键表，且 `internal_user_endpoints.py:new_user` 对 `user_email` 做全局忽略大小写唯一查重。由 `askpepio-service` 为每个 `(org_id, 邮箱)` 生成独立 UUID `member_id` 作为 `LiteLLM_UserTable.user_id` 并置 `user_email = NULL`，使同一邮箱在不同企业对应完全独立的成员总额度、实例 Key 集合、封禁与计费主体；管理员使用 `admin/<uuid>`（`auto_create_key = false`, `user_email = NULL`）与员工推理身份分离。
- **不直接套用现有 `auth/enterprise_iam`**：当前分支 `enterprise_iam` 仅支持对称 `HS256` 验签与进程内 `workspace_id` 内存锁状态，未对接 `LiteLLM_OrganizationTable` 与双 RS256 公钥文件，需独立建设 `/management/v1/askpepio/*` 模块。
- **删/换 Key 不丢历史 Token 用量**：LiteLLM `/key/delete` 仅将活跃行归档至 `LiteLLM_DeletedVerificationToken`，不级联删除 `LiteLLM_SpendLogs` 或日报聚合表；用量聚合直接基于 `SpendLogs` 已固化的 `organization_id`、`user_id` 与持久化 `(org_id, member_id, instance_id, key_id)` 历史映射统计，严禁 `INNER JOIN LiteLLM_VerificationToken` 活跃表导致已删或轮换 Key 历史用量漏算。
- **无损增量 Prisma 迁移（1 索引 + 4 张独立旁路小表，推理入口零改动）**：
  1. `LiteLLM_SpendLogs` 新增复合索引 `@@index([organization_id, startTime])`（配合已有 `@@index([api_key, startTime])`）；
  2. `AskPepio_AdminGrant`：管理员 `(issuer, subject) -> admin/<uuid>` 唯一映射、普通平台管理员受限 `scopes` 白名单与企业自动开通开关；
  3. `AskPepio_MgmtSession`：300s 管理令牌 SHA-256 摘要与 `sid` 撤销状态（60s 一次性 `jti` 防重放走 Redis `SET NX EX 70`）；
  4. `AskPepio_InstanceKeyBinding`：持久化 `(org_id, member_id, instance_id, key_id)` 历史与当前版本映射、绑定版本及封禁原因（区分普通退出暂停与强退永久停用）；
  5. `AskPepio_Operation`：按 `(caller, org_id, action, operation_id)` 唯一的外部幂等操作状态与无密结果摘要表。

## L4 · 一期数据复用与缺口

Andrew 已确认成功创建组织使用 PROXY_ADMIN 本人的 Token。此用例可作为原生接口正向基线。超级管理员专用 Master Key 通道不变，其他平台管理员通过个人 Token Exchange 获得 org.create 等受限能力。复用底层组织创建操作，不能把所有人映射成 PROXY_ADMIN。对原生接口与拟新增受限接口分别验收。

| 能力                     | 现有代码                                                                                                                                      | 一期最小工作                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 企业、Team、管理员和员工 | L1、L3 原生接口                                                                                                                               | 验证 ID 和角色映射，补个人令牌交换与动作授权。先验证可复用路由，只为缺口增加受限入口                              |
| 企业按日 Token           | organization_endpoints.py 的 GET /organization/daily/activity 读取 litellm_dailyorganizationspend，按组织权限筛选，支持日期、模型、Key 和分页 | 用于日汇总对账。验证无 Team 且指定 organization_id 的 Key 是否进入该表，不假设日报等于滚动 24 小时                |
| 成员及小时统计           | spend_tracking/spend_management_endpoints.py 的 /spend/logs/v2 和 schema.prisma 的 LiteLLM_SpendLogs 有请求明细及时间、组织、Key 等字段       | 在 LiteLLM 内部按时间窗与可信归属聚合，优先复用匹配粒度的已有统计能力。禁止将请求正文、响应或全量日志拉回账号服务 |
| 实例归属                 | SpendLogs.api_key 与 DailyUserSpend.api_key                                                                                                   | 按已登记的 Key 摘要映射实例，保留历史版本，不采信自报设备 ID                                                      |
| 强退                     | /key/block 和 /key/unblock                                                                                                                    | 封禁目标设备 Key 并核验缓存失效。只允许解除普通退出造成的暂停，强退后轮换                                         |
| 心跳、在线和任务         | LiteLLM 请求不能代表机器在线或用户任务                                                                                                        | 由 OpenClaw 上报给账号服务，不要求 LiteLLM 增加设备管理逻辑                                                       |

按[设备 Key 契约](summary.md#device-usage)复用现有推理认证。受限管理接口持久化 (org_id, member_id, instance_id, key_id) 映射，无需新增推理请求头。

- 本分支 `litellm/proxy/schema.prisma` 的 SpendLogs.api_key 记录 Key 摘要，DailyUserSpend 按 user_id、日期、api_key 等维度聚合。用 /spend/logs/v2 验证明细和小时分桶，日报按 Key 聚合后对账。/spend/keys 仅供核对，不能代替时间窗统计或直接开放给企业管理员。
- open-sol 的模型权限按设备应用。预算、RPM、TPM 需要按成员共享，逐项验证 user_id 限制是否覆盖当前路由和 Team 模式。未覆盖的项目需补共享限制再开放多设备，不能给每把 Key 各一份完整额度。
- 每次上游尝试沿用已核验的组织、成员与实例，保留 request_id 和 attempt_id。以实际记账明细汇总 Token 和费用，逻辑请求按 request_id 去重。按日核对成员总量等于各实例加未归属量。不能按设备名、IP 或心跳时间猜测归属。

**先做最小验证**。同一成员两台设备使用不同 Key，一台在两个小时桶调用，另一台强退。核对原生日报、真实明细与 [usage 契约](summary.md#api)，验证旧设备不能再直连，另一台仍可用。第一阶段保留现有 open-sol 直接权益与组织模型上限，不上线企业策略编辑。BYOK 与 Presidio 新开发见 [后续评审](litellm.md#gateway)。

## L5 · 构建和交付

新仓库新增独立多阶段构建及 Compose，按 pyproject.toml、uv.lock 和 maturin 构建 Rust 扩展及 Python 包，验证 Prisma 客户端、数据库迁移、local_presidio_config.yaml 和 custom_presidio.py 加载。镜像标记提交 SHA，禁止继续以旧预构建 LiteLLM 应用镜像提供业务代码。先在隔离 PostgreSQL 演练迁移和恢复，保留原有密钥材料和数据，单实例切换准备维护窗口及前版镜像。

**交付证明**：记录镜像 SHA、组织增改查、跨企业 403/404、令牌过期并发只换一次、非授权路由被拒、绑定幂等、模板封禁不传递、双设备强退、滚动时间窗和实例用量对账结果。联调不使用生产员工数据。

<a id="deploy"></a>

## L6 · 验签配置与部署

收到[账号服务交接的两个公钥](askpepio-service.md#keys)后，在公钥目录执行以下命令，逐项比对环境、kid 和指纹。不要把私钥传到 LiteLLM。

```bash
for kid in console-v1 provision-v1; do
  openssl pkey -pubin -in "$kid.pem" -outform DER | openssl dgst -sha256
done
```

保留已有 DATABASE_URL、LITELLM_MASTER_KEY、LITELLM_SALT_KEY、模型路由和现行部署许可配置。许可设置不承担身份认证。以下均为**拟新增**，其中模板 ID 使用现有已核对的 open-sol 标识，不能填 Key 明文。UI 会话时长与管理令牌时长独立。

```dotenv
ASKPEPIO_TOKEN_EXCHANGE_ENABLED=true
ASKPEPIO_TRUSTED_ISSUER=https://accounts.pepio.ai
ASKPEPIO_TOKEN_AUDIENCE=litellm-askpepio-token
ASKPEPIO_REVOKE_AUDIENCE=litellm-askpepio-revoke
ASKPEPIO_CONSOLE_CLIENT_ID=askpepio-console
ASKPEPIO_PROVISION_CLIENT_ID=askpepio-provision
ASKPEPIO_CONSOLE_KIDS=console-v1
ASKPEPIO_PROVISION_KIDS=provision-v1
ASKPEPIO_PUBLIC_KEY_DIR=/run/askpepio/public
ASKPEPIO_JWT_ALGORITHM=RS256
ASKPEPIO_ASSERTION_TTL_SECONDS=60
ASKPEPIO_ACCESS_TOKEN_TTL_SECONDS=300
ASKPEPIO_CLOCK_SKEW_SECONDS=10
ASKPEPIO_TEMPLATE_KEY_ID=<open-sol-key-id>
```

- 启动时从两个逗号分隔的 kid 白名单加载对应的 `<kid>.pem`，建立固定的 (client_id, kid) → 公钥映射。拒绝重复、未知、跨客户端 kid 或不合规文件名，禁止按请求头动态拼路径、下载 jku 或信任内嵌公钥。
- 固定管理受众为 `litellm-askpepio-management`，个人断言受众为 `litellm-askpepio-exchange`。客户端断言 aud 为 ASKPEPIO_TOKEN_AUDIENCE，撤销断言 aud 为 ASKPEPIO_REVOKE_AUDIENCE。分别匹配账号服务的 LITELLM_MGMT_TOKEN_AUDIENCE 和 LITELLM_MGMT_REVOKE_AUDIENCE，禁止跨用途使用。时间使用 UTC 秒，时钟同步，时差容忍不延长允许签发的最大寿命。
- 配置启用并不授予任何个人权限。先由超级管理员通过隔离入口登记平台管理员真实账号及能力，再由平台管理员建立企业、企业管理员和受限开通授权。对未登记主体拒绝交换。平台操作不允许伪造 PROXY_ADMIN。
- LiteLLM 持久化主体映射、管理员授权、撤销状态及短令牌摘要。一次性 jti 必须在全部副本间原子判重并覆盖到过期加时差容忍，不能仅靠单 worker 内存。生产日志及反向代理不记录 JWT 表单、Authorization、验证码、Key 或响应体。

### Docker Compose

以下为独立的 compose.auth.yaml 合并片段，保留原有镜像、数据库、网络和日志配置。

LiteLLM 主机只安装收到的公钥，宿主目录 /etc/askpepio/public 由运维只写、容器可读。示例服务名 litellm 和基础文件 compose.yaml 需与 Andrew 最终部署文件对齐。独立的 askpepio-auth.env 放本节变量。

```yaml
services:
  litellm:
    env_file:
      - ./askpepio-auth.env
    volumes:
      - /etc/askpepio/public:/run/askpepio/public:ro
```

在两端代码和迁移交付后，先在隔离联调环境运行。先部署 LiteLLM，再部署账号服务。避免打印展开后的 Compose 配置。

```bash
# LiteLLM 主机，基础文件已指定新源码构建的镜像
docker compose -f compose.yaml -f compose.auth.yaml config -q
docker compose -f compose.yaml -f compose.auth.yaml up -d litellm
docker compose -f compose.yaml -f compose.auth.yaml exec -T litellm sh -ec \
  'test -r /run/askpepio/public/console-v1.pem && test -r /run/askpepio/public/provision-v1.pem'
```

<a id="gateway"></a>

## L7 · Gateway 页面技术设计（待 Andrew 评审）

后续页面沿用一期[个人身份交换协议](summary.md#exchange)和[双端部署清单](summary.md#deployment)。模型和策略写入需独立授权，不能复用 usage.read 或员工自动开通令牌。

本文保留原型 gatewayTabs、gateway、modelManager 的后续实现，不纳入一期交付。Gateway 指 LiteLLM 推理总网关。现有模型、用量和脱敏链路照常运行。

### L7.1 · 页面范围

| 子页                     | 功能                                                                                                                                            | 约束                                                                                                                   |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Gateway → 脱敏与请求记录 | 按原型提供用户决定、强制附件、强制全部，规则和企业词库、脱敏测试、按时间/员工/机器/模型筛选请求，查看策略快照、命中类型、掩码、次数、耗时及用量 | 测试只走检测引擎，不调用模型。请求详情保留当时版本，默认不展示原文、映射明文和密钥                                     |
| Gateway → 模型管理       | 供应商、协议、服务地址和凭据引用，添加模型、默认模型、启停、授权范围、共享每日次数和今日使用                                                    | 企业可选平台批准的供应商与模型并缩小权限。平台管理地址及密钥引用。先切换默认模型才能禁用原默认。每日按北京时间零点重置 |

### L7.2 · 工程职责和拟定接口

- askpepio-service 负责控制台及权限代理，使用管理员个人短期令牌。接口前缀 /v1/admin/organizations/{org}/gateway。GET、PUT /policy 管理策略和词库，POST /test 对合成文本和附件试跑，GET /requests 和 /requests/{id} 查询脱敏结果。仅提供必要掩码摘要，按时间、员工、设备、模型分页筛选。
- GET /providers 和 /models 查询允许的供应商及模型。平台管理员审批供应商协议、地址和密钥引用，企业管理员选择模型、设置范围、默认及共享限额。写入请求携带期望版本和幂等键，越权拒绝，版本冲突返回 409 并重新读取。
- LiteLLM 负责模型目录、策略执行及记录，优先复用 credential_endpoints/byok、spend_tracking/cost_attribution、local_presidio 和 custom_presidio.py。先实测现有 API 的组织粒度，再定新增接口。策略版本、命中规则、耗时和重试关联由真实执行路径生成。
- OpenClaw 只传递当前设备 Key、请求关联 ID、内容来源及可选脱敏意愿。模型策略更新后按现有凭据接口同步目录，强制策略在 LiteLLM 生效。历史邮件和工具结果缺失来源时不得降低强制保护。

### L7.3 · 执行与计量

- 初始仍读取最新 open-sol 模板的模型、预算、RPM、TPM 等直接权益，忽略模板封禁状态、不复制身份和用量。用专属只读投影提供模板字段，企业管理员不能读取共用 Key。已有代码拒绝继承 Team 或共享预算的模板，继续明确拒绝不明继承。最终模型取平台许可、企业、Team、成员授权交集，数值上限取最严，空交集拒绝，切勿把空列表解释为全模型。所有变更对新请求生效，旧 Key 同样受约束。
- 每个企业模型的共享日次数按北京时间日期、组织和模型原子预占，成功结算一次，未发出释放，流式已产生用量按实际结算。内部重试保留同一逻辑请求 ID，切换模型重查权限和预算，分别记录 attempt 和真实成本。按 Key 所有者计费，忽略正文 user 和伪造组织头。
- 企业模型、规则、供应商引用在 LiteLLM 有唯一生效版本。控制台 PUT 带版本并原子发布，失败保留旧版本。供应商仅用批准的网络地址和凭据引用，测试连接禁止向非批准地址转发凭据。用户自选不得降低强制策略。正文、工具输入、历史邮件、附件、重试和备用模型都需覆盖。来源不明按更严格范围处理，未经验证的敏感格式、强制检测异常或必要脱敏失败时阻断并告警。
- 请求记录关联 org、member、instance、agent、audit_context、generation、attempt、策略版本、实际模型、用量、耗时和脱敏计数。普通日志不写原文或替换映射。原件与实际发送内容的受控加密留存属于独立审计交付，未达相应验收的敏感路径保持关闭。发现漏脱敏外发立即暂停受影响路径并保全记录、上报。
- 二期持久化前置注意：现有 `credential_endpoints/byok/state_machine.py` 与 `spend_tracking/cost_attribution/ledger.py` 为进程内内存状态，且 `guardrail_hooks/local_presidio/config.py` 读取进程环境变量/静态 YAML；开放二期企业级 BYOK 与多租户动态脱敏前，须先接入 PostgreSQL/Redis 持久化并按 `organization_id` 隔离不可变策略版本快照。

### L7.4 · 与 Andrew 确认后再拆单

| 要确认的能力                                          | 交付验证                                                    |
| ----------------------------------------------------- | ----------------------------------------------------------- |
| BYOK 是否支持企业直接归属、现有供应商接口可授哪些权限 | 同一供应商跨企业无法互读凭据或私有模型，密钥不返前端        |
| 企业模型范围与模板、既有 Key 如何动态取交集           | 改策略后旧 Key 的新请求受限，默认模型切换不会产生空列表放行 |
| 共享每日次数、流式中断与回退如何结算                  | 最后一份额度并发不超发，重试可核对，备用模型也受限          |
| Presidio 按组织选择版本、附件识别与试跑入口           | 测试不发往供应商，强制脱敏失败或敏感格式未验收时阻断        |
| 请求与替换记录来源、存储和可见范围                    | 可追溯实际模型、各次尝试及当时规则，普通日志不含敏感原文    |

待确认后先做只读查询及测试，再开放版本化策略发布。上线前验证策略回滚、隔离和脱敏，保留原策略至新版成功发布。
