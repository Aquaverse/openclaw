# askpepio-service · 对外账号服务与企业控制台

[开发规划](README.md) · [三工程调用关系](summary.md) · [账号服务](askpepio-service.md) · [AskPepio App](askpepio-app.md) · [LiteLLM](litellm.md)

[企业准入](#admission) · [存量迁移](#sdingme) · [两页交付规格](#console) · [公私钥生成](#keys) · [配置与部署](#deploy)

**一期服务间认证**按[部署清单](summary.md#deployment)和[接口协议](summary.md#api)实现。常规控制台使用 console 私钥签发服务与个人两份 JWT，员工自动开通使用 provision 私钥。对外使用 Nginx HTTPS，后端固定使用 LITELLM_BASE_URL 指定的内网 HTTP 地址，禁用代理继承和自动重定向。PUBLIC_BASE_URL 保持公开 HTTPS 地址，用作管理员断言 iss。前端不接收内部 URL、私钥或 LiteLLM 管理令牌。

当前 `service/api.py` 的发码、验证码消费、浏览器验证、会话续期和凭据读取按全局邮箱或用户处理。`service/admin.py` 提供组织、成员和受管 Agent 的本地 CLI。`service/keys.py` 使用 Master Key 查询模板和创建个人 Key。保留 FastAPI、PostgreSQL、现有发信和加密能力，把权限判断集中到同一套服务，CLI、后台和登录流程不得分别写三套规则。

## A1 · 管理员和控制台

每位非超级管理员在 LiteLLM 同步创建真实用户，platform_admins 或统一管理员主体记录保存唯一 litellm_user_id 和同步状态，企业管理员复用同一主体表。个人身份交换、过期重取和撤销见 [后端交互方案](summary.md#api)。控制台的认证与员工 App 的登录相互独立。

- `/admin` 首次未初始化时显示设置用户名、密码和确认密码，另需运维从部署环境提供一次性初始化凭证。禁止公网首访者直接抢注。事务中锁定单例初始化记录，写入唯一 root 和已初始化标志，提交后关闭初始化入口。删除或禁用最后一个账号也不能自动重开。
- 密码使用 Argon2id，登录限速。管理员使用独立服务端会话和 Secure、HttpOnly、SameSite Cookie，写请求校验 CSRF。新增管理员使用一次性激活链接自行设密，禁用、重置密码或改角色时撤销相关会话和下游授权。root 不可通过普通页面删除或降级，恢复走受控运维流程。
- 组织选择器只返回已授权企业。由会话身份、有效角色和目标对象共同判定权限。对跨组织资源统一返回 404。管理员操作记录操作者、企业、目标 ID、变更字段、时间、结果和关联 ID，不记录密码、验证码、Key 或文件内容。
- 建议 `console/` 构建静态资源，由账号服务同源提供，`service/enterprise/` 承载权限、准入、设备、统计和同步。管理员登录和企业管理放在导航外，一期只注册 `/admin/overview` 和 `/admin/employees`，详情作为子路由。[两页交付规格](askpepio-service.md#console)定义交互和返回字段。[Gateway](litellm.md#gateway) 暂不开放。

| 拟新增接口，前缀 /v1/admin                                                 | 契约                                                   |
| -------------------------------------------------------------------------- | ------------------------------------------------------ |
| POST /bootstrap、/login、/logout，GET /me                                  | 初始化、登录、注销、返回角色与企业范围                 |
| POST /platform-admins，PATCH /platform-admins/{id}                         | 仅 root 创建、停用和重置平台管理员                     |
| GET、POST /organizations，PATCH /organizations/{org}                       | 列出授权企业，平台创建、改名、停用和查看同步状态       |
| POST、PATCH /organizations/{org}/teams、/admins 下的集合或单项             | 平台管理可选业务 Team 和企业管理员，写入前检查企业存在 |
| GET /organizations/{org}/overview、/employees、/employees/{employee}       | 汇总、搜索和详情，按稳定游标分页                       |
| POST /organizations/{org}/admissions/preview、/admissions/import、/domains | 预检、确认批量邮箱、设置域名                           |
| PATCH、DELETE /organizations/{org}/employees/{employee}                    | 更新资料或状态、软移除                                 |
| POST /organizations/{org}/instances/{instance}/logout、/disable、/enable   | 单独撤销会话或修改实例准入                             |

<a id="admission"></a>

## A2 · 准入与登录

1. 域名精确匹配规范化后的 @ 右侧，子域需单独添加。按现有邮箱规范化逻辑处理大小写和空白，域名转 IDNA，不折叠点号或加号。企业管理员直接添加允许登录的域名，如 `sding.me` 或 `@sding.me`，保存为 `sding.me`。多企业可以分别允许同一邮箱登录。
2. 输入按换行、逗号或分号分隔的完整邮箱，先预览有效、重复、无效和已禁用行，再幂等导入有效项。禁用或移除产生显式拒绝，重复导入和域名命中均不能覆盖。显式恢复需重新确认权限。删除域名时预览受影响成员，撤销仅靠该域名获得的资格，精确授权继续有效。
3. 统一判定顺序为企业已启用且同步完成 → 成员没有显式拒绝 → 精确允许或域名匹配。保存名单立即生效，不发邮件、不生成激活链接、不预发 Key。仅当员工主动申请登录时发送验证码。新用户首次验证通过后创建成员，首次成功登录后记录登录时间。保存准入来源，不能把域名准入自动变为永久精确允许。
4. 保留发码间隔、邮箱和 IP 限流以及默认十分钟验证码。按邮箱全局累计，不因切换组织重置。企业发现另有限流。发码时返回企业标识和名称会暴露邮箱与企业的关联，只展示该邮箱当前可加入的企业，不返回其他成员、登录状态或凭据。

桌面端和开发网页版在同一次请求中发码并取得企业列表。以下为多企业示例，标识和票据均为示意值。

```http
POST /v1/auth/code
{"email":"lee@example.com","organization_selection":"login"}

200
{"challenge_id":"challenge-uuid","organizations":[{"org_id":"uuid-a","org_name":"甲公司","name":"甲公司","ticket":"ticket-a"},{"org_id":"uuid-b","org_name":"乙公司","name":"乙公司","ticket":"ticket-b"}]}
```

- 企业模式下零候选拒绝发码。单企业直接绑定挑战，显示名称，无需选择。多企业在验证码页手动选择，不默认选中。提交到 `/v1/auth/login` 或 `/v1/auth/browser/verify` 时一并传 `organization_ticket`。服务端校验票据与本次挑战、企业的绑定，并按挑战邮箱复查准入。切换邮箱需重新发码。
- 新客户端无需调用 `/v1/auth/organizations`。未声明 `organization_selection: "login"` 的旧客户端仍可在多企业时先选择再发码。非企业模式沿用原响应。
- `POST /v1/auth/login` 携带原验证字段及 challenge_id、device_id（安装 UUID）。原子消费验证码，再检查企业及成员，创建或复用成员，按成员开通远端身份，按实例幂等绑定 Key。开通未完成时返回 202 和短时、一次性领取用的随机凭证，查询 `POST /v1/auth/login/result` 须校验领取凭证及原登录绑定的 device_id，UUID 单独无效，成功后即失效。未成功不得签发可用会话。登录完成一次返回原 token、key_action、key_id、按需返回的 virtual_key、模型目录及 org_id、org_name、ap_user_id、instance_id、agent_id，缓存命中规则见[设备 Key 契约](summary.md#device-usage)，禁止响应缓存。
- `/v1/auth/browser/verify` 和 `/v1/auth/browser/refresh` 返回企业和成员身份，不返回推理 Key。正式浏览器只能匹配当前桌面身份。纯开发首次登录由本机服务端使用完整登录契约。
- `/v1/auth/session`、`/v1/auth/refresh`、`/v1/gateway/credentials`、`/v1/audit/contexts` 每次从会话解析成员、企业及实例，重查有效性。沿用现有产品令牌 TTL。身份变化必须重新验证，不支持凭旧 refresh token 换企业。

## A3 · 存储和存量升级

在现有 003 后新增迁移，分开存放扩表、回填、约束收紧。沿用 askpepio schema、创建和更新时间及更新触发器，不改已部署迁移。按现有约定不新增外键，业务事务校验依赖，唯一索引防并发重复，后台核对孤立关系。

| 表或变更                                                          | 关键约束                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| platform_admins、admin_org_roles、admin_sessions、bootstrap_state | 单 root 部分唯一索引，管理员与组织授权唯一，管理员与员工会话分表                                                                                                                                                                                    |
| organizations、teams                                              | 增远端 ID 唯一映射、状态、同步版本，Team 必须属于所选企业                                                                                                                                                                                           |
| admission_domains、admission_emails                               | 企业内按规范化域名或邮箱唯一，允许名单可在 users 创建前存在                                                                                                                                                                                         |
| employees、employee_contacts                                      | 企业内规范化邮箱唯一，employee_id 从添加邮箱到首次登录保持稳定，开通前 member_id 可空。姓名、岗位和首次登录时间归员工档案。联系方式归企业和员工，不可用作认证                                                                                       |
| users、memberships                                                | 保留 users.email 全局唯一和原 (org_id,user_id) 唯一关系，新增全局唯一 member_id（作为 LiteLLM `user_id` 且置空 `user_email`，在全局 `LiteLLM_UserTable` 上实现按企业物理隔离用户）、成员状态和可空 team_id。旧 admin 角色迁移到独立管理员授权并复核 |
| challenges、sessions、key_bindings                                | 挑战绑定企业和用途，会话绑定成员及实例。移除 user_id 单列主键，key_id 全局唯一，按 (org_id, member_id, instance_id) 限制一个当前绑定，含待开通或普通退出暂停的绑定。保留历史版本、密文、状态及封禁原因                                              |
| instances、managed_agents、audit_contexts                         | 有效实例按 (org_id, member_id, device_id) 唯一，记录状态和最后心跳。Agent 绑定实例及成员，审计上下文保留当时组织和成员                                                                                                                              |
| sync_jobs、admin_events、activity_buckets、task_runs              | 同步按业务操作 ID 唯一，按企业及时间索引。运行按成员、实例、run_id 去重，只传状态和时间                                                                                                                                                             |

<a id="sdingme"></a>

### 存量用户一次性归属 · sding.me

1. 平台管理员手动创建目标组织，确认 LiteLLM 组织同步成功，指定该组织的企业管理员。企业管理员只需在“员工与实例 → 允许登录的邮箱 → 邮箱后缀”添加一次 `sding.me`，无需逐个添加邮箱。普通域名规则只决定登录资格，不赋予认领历史数据的权限。
2. 本次迁移由平台明确绑定该目标 org_id 和域名，先只读预览已有验证账号中可迁移、已归属、拒绝和冲突的数量。平台一次确认整个批次，无需逐人确认。仅处理迁移前已存在、精确匹配该域名且未归属、未被禁用的用户。其他企业已归属、多个候选或 Key 归属冲突的记录不覆盖，单列核查。以后任何企业新增同一域名都不能触发历史迁移。
3. 批量建立员工与成员关系，保留原 ap_user_id、设备数据、对话、Nexus、资料库、任务和旧 Key 的历史映射。用历史登录事实标识存量账号，不伪造首次登录时间。逐条核对远端归属后才开放相应凭据。重复执行跳过已完成项，只重试失败项。全程不发员工邮件。
4. 新增同域用户在首次验证时按普通流程开通。验证 `a@sding.me` 命中，`a@sub.sding.me` 和 `a@othersding.me` 不命中。删除后缀时沿用 A2 的准入撤销规则，保留已经归属的历史数据。

**通用迁移约束**。已有单一可信企业且经管理员确认的成员沿用原 users.id 作为 member_id，保留原 Key 归属记录和本地目录，补齐远端归属并验证。不能安全改属的 Key 先阻断旧 Key，再轮换并保留历史映射。无企业或多归属不清的旧账号进入待认领清单，由平台和企业管理员确认唯一历史归属，禁止按首次点击认领。新增企业成员使用新 UUID。旧会话仅在归属唯一且实例可验证时升级，其他要求重新登录。历史不明的用量单列，禁止按当前邮箱反推。

切换前导入经确认的历史准入规则，`EMAIL_ALLOWED_DOMAINS` 只作迁移输入。企业模式中空配置和空名单都不放行。旧 CLI 改调同一业务层，阻断绕过同步的直写。停用先撤本地资格并通知 LiteLLM，远端确认前标记“阻断待确认”，失败重试和告警。重新启用必须等远端确认。

**验收**：覆盖同时首登、同邮箱不同企业、重复导入、移除域名、发码后禁用、旧网页续期、管理员跨租户读写和同步超时。对照 [联合验收表](README.md) 保存匿名化结果。

## A4 · 采集与聚合

- 首次验证成功后根据企业、成员和 device_id 创建或复用 instance_id。按成员核对禁用状态，产品会话绑定实例，刷新令牌继承原绑定。存量会话首次登记后不能更换 UUID。后续心跳与任务上报先认证 Access Token，再校验 device_id 与会话匹配，不匹配返回 403，不采用正文中的成员或组织。机器名和 IP 仅展示，IP 取连接或受信代理链。
- 设备统计以 instance_id 分组。在线时长衡量 Gateway 在线时间，不能推断用户在操作。任务耗时按同一实例同一 run_id 的结束减开始计算，缺终态标记未完成，不能用心跳代替。模型 Token、费用和请求次数只取 LiteLLM 已计量记录。
- [设备 Key](summary.md#device-usage)开通按实例加锁，成员创建单独按成员幂等。当前 service/keys.py 的 ON CONFLICT(user_id)、查询、更新及仅含邮箱的别名需同步修改。缓存摘要不授予权限。超时先对账，禁止直接重发新 Key。
- 存量共享 Key 标记为 legacy，禁止分给首台设备。升级后按已验证实例发独立 Key，兼容期旧调用计入成员未归属量。切换截止时封禁共享 Key，旧客户端提示升级。封禁前不能承诺单设备强退。按历史 key_id 保留归属，轮换不覆盖旧记录。
- 普通退出、会话到期、强退和禁用按对应实例阻断，刷新产品令牌不换 Key。普通退出仅暂停，强退永久停用旧 Key。设备离线且服务端未收到退出请求时，远端 Key 可能仍有效，不能将本机清理视作远端封禁。
- 一个实例同一时刻只采用当前有效会话的心跳，旧会话或重复序号不更新在线时间。最近一次有效心跳和相邻有效区间在同一事务更新，间隔超过 5 分钟不补算。退出和禁用截断时长。按窗口裁剪，保留足够覆盖 30 天趋势的汇总。任务按实际开始时间归桶，终态迟到只更新结果。
- 近七天员工表按企业从员工档案左联设备、时长及任务分组，保证零活动和未登录行存在。LiteLLM 侧按[用量接口](summary.md#api)一次分组取数，用稳定成员及实例 ID 合并。独立返回数据完整性及截止时间。未获权不得用全局 Key 查全库再前端过滤。
- 每次强退生成操作 ID，事务撤销目标端的产品会话和刷新资格，同时登记远端阻断作业。执行结果分为本地已撤销、LiteLLM 已阻断、设备已确认。旧设备只有确认退出的权限，不能靠原令牌恢复授权。失败结果在实例详情展示，重试沿用操作 ID。

<a id="console"></a>

## A5 · 总览、员工与实例交付规格

控制台只向账号服务提交业务请求，不接触 LiteLLM 登录或密钥。涉及 LiteLLM 的管理员操作由后端按[个人身份交换协议](summary.md#exchange)处理。仅查本地员工资料无需交换。配置见[部署清单](summary.md#deployment)。

本页是前后端共同验收依据。对应原型 enterprise-agents-console.html 的 overview、trends、drill、directory、employeeDetail、contacts、instanceTable、instanceDetail。沿用原型布局，删除模拟数据和模拟登录。以下接口均为待实现的账号服务接口，前缀为 `/v1/admin/organizations/{org}`，企业范围由当前管理员授权校验。

### A5.1 · 总览

| 五个可点击指标              | 计算方式                                                        | 点击后展示                               |
| --------------------------- | --------------------------------------------------------------- | ---------------------------------------- |
| 注册 Agent 实例数量         | 截止查询时已注册且未删除的 instance_id 数，含离线、已退出、禁用 | 全部当前实例及近七天用量，保留零活动设备 |
| 过去 24 小时活跃 Agent 数量 | 时间窗内有效活动按 instance_id 去重                             | 活跃实例及对应窗口明细                   |
| 过去 7 天活跃 Agent 数量    | 整个七天窗口重新去重，禁止相加每日活跃数                        | 同上                                     |
| 过去 24 小时 Token 使用量   | LiteLLM 归属于该企业的已记账 Token 总和                         | 按员工、实例展示贡献                     |
| 过去 7 天 Token 使用量      | 同口径，包含窗口内已删除成员历史                                | 同上                                     |

建议将有效活动定义为有可核实的模型调用或实际开始执行的用户任务。单纯心跳只贡献在线时长。原型按活动记录去重，产品验收时确认是否计入仅在线的实例。无法归属实例的模型调用不虚增活跃数，返回统计覆盖提示。

- **使用趋势**可切换 Token 使用量、活跃 Agent、任务执行数、在线分钟。24 小时分 12 个两小时柱，7 天和 30 天分别分 7 和 30 个 24 小时柱。横轴为区间结束时间，点击任一柱查看该区间的员工、实例、在线时长、Token、任务数，支持跳转实例。
- **员工使用统计**每名员工一行，姓名、邮箱、当前 Agent 数、过去七天累计在线时长、Token、任务执行数。点击姓名打开员工详情，返回时恢复企业、趋势和筛选。已删除对象在历史明细中显示占位名称，不允许打开已删除对象。
- **时间与一致性**服务端确定截止时间 T，统一 UTC 半开区间 [T−窗口,T)，展示北京时间。总览、趋势与下钻共用同一 T 和统计版本。不同设备在线时长可累加，同一设备重叠区间只算一次。有效数据为零显示 0，统计未接入、过期或失败显示缺失原因和最后成功时间。
- **对账**组织总量 = 可归属成员汇总 + 未归属成员量。成员总量 = 各实例量 + 未归属实例量。未归属单列，禁止按设备数均分、整笔复制或把历史分给最新登录设备。下钻统计所有页，避免只合计当前页。

| GET 接口            | 输入及返回                                                               |
| ------------------- | ------------------------------------------------------------------------ |
| /overview           | 返回 as_of、snapshot、五项指标、各数据源截至时间、缺失维度、员工统计首页 |
| /overview/trends    | snapshot、metric、window，返回每个桶的起止、值及可下钻标识               |
| /overview/details   | snapshot、指标或桶、cursor，返回窗口汇总及逐实例明细                     |
| /overview/employees | snapshot、cursor，复用同一统计口径分页                                   |

一次批量读取当前页员工及分组数据，不为每个员工分别调用 LiteLLM。快照只用于固定查询时间与归属，服务端复核企业和权限。迟到的任务与用量在下一次刷新可见。按组织、成员、实例和时间建立查询索引。跨企业切换清空旧视图与缓存，丢弃旧请求的迟到响应。

### A5.2 · 员工与实例

员工准入按最新需求覆盖原型的邀请流程。页面只提供添加、编辑、启停和删除，不提供发送或重发入口。员工自行在 App 申请验证码。

默认页上下两张独立表，分别保存搜索、状态、排序和页码，支持重置、升降序和分页。列表返回总数和稳定排序，详情返回后恢复原位置。所有写操作显示成功、待同步或失败，批量操作返回逐项结果。

| 区域       | 展示与操作                                                                                                                                           |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 员工用户   | 姓名、登录邮箱、岗位、启用状态、实例数。搜姓名、邮箱、岗位，筛已启用、已禁用、未登录，按姓名、岗位、实例数排序。添加员工、详情、联系方式、启停、删除 |
| 添加员工   | “允许登录的邮箱”支持单个或批量完整邮箱、邮箱后缀两种方式。保存后不发邮件。精确添加的新人显示未登录，域名不预生成员工。存量账号按迁移批次归属         |
| 员工详情   | 修改姓名、岗位，显示登录及启用状态。展示该员工近七天所有实例累计及其设备表。首次成功登录后显示已登录过，删除最后一台设备不会变回未登录               |
| 联系方式   | 按员工维护多条平台及账号，增改删和重复校验。平台最长 40 字符、账号最长 120 字符。联系方式不改变登录邮箱、不自动同步个人协作关系或触发对外发送        |
| Agent 实例 | 机器名、IP、员工、系统、Agent 版本、运行状态、最后心跳、管理状态。可搜机器名、IP、员工及设备标识，按机器名、员工、IP、最后心跳排序，按两类状态筛选   |
| 运行详情   | 所属员工可点击、设备标识、系统及版本、最后心跳、管理状态、本实例近七天统计。刷新重新计算状态，不伪造心跳。支持强退、启停和删除                       |

建议接口补充如下。员工集合与详情统一按 employee_id 寻址，已开通的员工在服务内映射到 member_id。所有下级对象通过 org_id 和父对象联合查询。

- `GET /employees`、`GET/PATCH/DELETE /employees/{employee}`。联系方式用 `/employees/{employee}/contacts` 集合 GET、POST 和单项 PATCH、DELETE。
- `GET /instances`、`GET/DELETE /instances/{instance}` 和 `POST /instances/{instance}/{logout|disable|enable}`。删除和强退前明确提示目标员工、设备及影响，用户确认后提交。禁用和删除员工提示受影响设备数。
- 管理状态与运行状态分开。已撤销会话显示已退出，未收到心跳显示未知，最后有效心跳距今不超过 5 分钟显示在线，超时离线。禁用状态优先显示员工禁用，其次实例禁用。强退请求和客户端确认分开记录，未确认显示“已撤销，等待设备确认”。

| 操作           | 账号服务及客户端                                                           | LiteLLM                                                        |
| -------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 强退设备 A     | 撤销该实例会话、关联浏览器和续期，客户端停止本地任务并返回登录，可重新验证 | 只撤销 A 的推理授权，保留同成员设备 B                          |
| 禁用实例       | 强退并阻止同一安装重新激活，启用后需重新登录                               | 拒绝该实例新调用                                               |
| 删除实例       | 先撤销，再软删除，保留统计。原会话心跳不能复活，允许重新认证后按新记录注册 | 保留旧实例历史归属                                             |
| 禁用或删除员工 | 在本企业显式拒绝，撤销全部设备及会话。删除后隐藏，域名不能自动恢复         | 阻断本企业该成员所有 Key，含旧共享 Key，保留另一企业身份和用量 |
| 恢复员工       | 复核准入，保留单独禁用的设备，重新验证后才发会话                           | 仅解除本操作产生的封禁                                         |

**能力边界**。强退须核验目标 Key 已被阻断，并验证同成员其他实例仍能调用。失败时展示待确认并重试。禁止恢复已永久停用或另有禁用原因的 Key。

### A5.3 · 验收样例

同一企业员工甲有 A、B 两个实例，乙已添加邮箱但从未登录。A 在两个不同时间桶各运行一次，B 只有心跳。A 的同一 run_id 重发两次。某天 LiteLLM 返回 A 归属 100 Token、甲未归属设备 30 Token。所有活动都在 24 小时内。

- 注册实例 2，按建议口径活跃实例 1，甲有 2 次任务和 130 Token，乙 0 个实例。A 显示 100，B 已完整采集且无调用时显示 0，另列 30 未归属。重复上报不改变统计。
- 强退 A 后 B 仍能调用。退出 A 的旧标签不能读取历史。禁用甲后 B 停止，切换到其他企业看不到甲的实例或数据。重新启用不补跑退出期间的旧任务。
- LiteLLM 统计接口超时，员工管理和实例心跳仍可使用，Token 卡片不显示假零。使用旧共享 Key的旧客户端标明“未支持实例统计”，升级后仅从独立 Key 生效开始计量。

<a id="keys"></a>

## A6 · RSA 密钥生成与公钥交接

由账号服务部署负责人在受控主机、仓库和镜像构建上下文之外执行一次。用一个全新目录，重复执行遇到同名目录立即停止。按环境和轮换批次修改目录与 kid。以下使用 Bash 和 OpenSSL。

```bash
set -euo pipefail
umask 077
keydir="$HOME/askpepio-keys-v1"
mkdir -m 700 "$keydir"
cd "$keydir"
mkdir private public
for kid in console-v1 provision-v1; do
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 \
    -out "private/$kid.pem"
  openssl pkey -in "private/$kid.pem" -check -noout
  openssl pkey -in "private/$kid.pem" -pubout -out "public/$kid.pem"
  openssl pkey -pubin -in "public/$kid.pem" -outform DER | openssl dgst -sha256
done
```

将 **public 下的两个 PEM** 与各自 kid、环境、client_id 交给 Andrew，另用可信渠道核对上一步两条指纹与文件对应关系。私钥不上 Git、不通过聊天或邮件发送、不写入 .env，不随镜像分发。由 LiteLLM 侧按[公钥核验步骤](litellm.md#deploy)复核。

<a id="deploy"></a>

## A7 · 服务配置与部署

现有 `DATABASE_URL`、`PUBLIC_BASE_URL`、`VIRTUAL_KEY_ENCRYPTION_KEY`、邮件和产品会话 TTL 保留。管理根地址不含 /v1。以下除前两项外均为**拟新增**。后端根据根地址拼接固定路径，不能使用用户传入的 Host 构造受众。两端相应用途的逻辑受众须逐字符一致。

```dotenv
PUBLIC_BASE_URL=https://accounts.pepio.ai
LITELLM_BASE_URL=http://192.168.1.100:4000
LITELLM_MGMT_TOKEN_AUDIENCE=litellm-askpepio-token
LITELLM_MGMT_REVOKE_AUDIENCE=litellm-askpepio-revoke
LITELLM_MGMT_AUTH_MODE=jwt_exchange
LITELLM_MGMT_CONSOLE_CLIENT_ID=askpepio-console
LITELLM_MGMT_CONSOLE_KID=console-v1
LITELLM_MGMT_CONSOLE_KEY_FILE=/run/askpepio/private/console-v1.pem
LITELLM_MGMT_PROVISION_CLIENT_ID=askpepio-provision
LITELLM_MGMT_PROVISION_KID=provision-v1
LITELLM_MGMT_PROVISION_KEY_FILE=/run/askpepio/private/provision-v1.pem
LITELLM_MGMT_ASSERTION_TTL_SECONDS=60
LITELLM_MGMT_REFRESH_BEFORE_SECONDS=30
```

交换模式启动时检查 URL、私钥可读性、密钥类型和 kid，出错时明确报告配置项，禁止输出密钥。自动开通改走受限接口后，模板 ID 归 LiteLLM 管理，账号服务只传模板别名 open-sol。现有 service/keys.py 仍依赖 LITELLM_MASTER_KEY 和 LITELLM_TEMPLATE_KEY_ID，**升级前不可直接删除旧配置**。新模式不得在换令牌失败时退回旧模式。

### Docker Compose

以下是账号服务的合并片段，不要用片段替换完整 Compose。示例使用 Linux 只读挂载。账号服务现有 compose.yaml 服务名 accounts，Dockerfile 以 UID 10001 运行。先由运维把私钥复制到该服务专用的宿主目录，确保目录可遍历且仅运行用户可读。若启用用户命名空间映射，按实际映射的 UID 配置。

```bash
# 账号服务主机，使用A6生成的文件。首次安装使用空的目标目录。
sudo install -d -m 0700 -o 10001 /etc/askpepio/private
sudo install -m 0400 -o 10001 "$HOME/askpepio-keys-v1/private/console-v1.pem" /etc/askpepio/private/
sudo install -m 0400 -o 10001 "$HOME/askpepio-keys-v1/private/provision-v1.pem" /etc/askpepio/private/
```

账号服务的 `compose.auth.yaml` 覆盖文件如下，原有 .env、log-init 和日志挂载不变。

```yaml
services:
  accounts:
    volumes:
      - /etc/askpepio/private:/run/askpepio/private:ro
```

在两端代码和迁移交付后，先在隔离联调环境运行。先部署 LiteLLM，再部署账号服务。避免打印展开后的 Compose 配置。

```bash
# 账号服务主机
docker compose -f compose.yaml -f compose.auth.yaml config -q
docker compose -f compose.yaml -f compose.auth.yaml up -d --build accounts
docker compose -f compose.yaml -f compose.auth.yaml exec -T accounts sh -ec \
  'test -r "$LITELLM_MGMT_CONSOLE_KEY_FILE" && test -r "$LITELLM_MGMT_PROVISION_KEY_FILE"'
```

本地直接运行账号服务时继续加载 .env，把两个 KEY_FILE 改为当前用户可读的绝对路径即可。开发、测试、生产分别使用不同的 issuer、URL 和公私钥，不跨环境信任。
