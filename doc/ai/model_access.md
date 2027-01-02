# 模型连接与 AI 用户迁移

[服务商目录](../../server/lilanode/server/config/llms.json)只保留连接和请求默认值，角色模板只提供形象与个性。密钥、已注册订阅和 AI 用户的模型顺序由网站数据库管理。迁移保留既有用户、任务、聊天和回放，只将显式开放的网站订阅列为可选项。先添加连接，再分配给 AI 用户。

## 管理员升级步骤

1. 备份现有数据库，部署代码并重启服务。启动时 SQLite 创建模型表，旧聊天、比赛和 AI 用户仍保留。旧对话可以查看，继续发送前需要选择 AI 用户。没有可用连接的 AI 用户无法参赛。
2. 使用管理员账户进入 [AI 设置](../../server/resources/html/ai_settings.html) 的「模型连接」。管理员共同维护站点连接，网站的登录用户通过已分配的 AI 用户使用额度。只在受信任的站点添加连接，远程管理使用 HTTPS。
3. 选择服务商，按优先顺序添加 API Key。成功后只显示服务商、编号和时间。轮换时先添加新密钥，再按编号删除旧密钥。删除最后一把密钥会保留 AI 用户的模型记录，重新添加即可恢复使用。
4. 使用 ChatGPT 订阅且本机已有登录时，在 [codex_accounts.json](../../server/lilanode/server/config/agents/codex_accounts.json) 为指定账号设置 `webEnabled: true` 并重启网站。当前 `personal` 默认填入 `gpt-6.1-terra`。如需另行登记订阅，输入别名并点击「登录并添加」。保持后台页面打开，在新标签页访问 [OpenAI 设备授权](https://auth.openai.com/codex/device)，输入后台显示的一次性验证码并确认。返回后台，等待显示登录成功。每位管理员同时只能发起一个任务，设备码最长有效 15 分钟。其他管理员无法读取验证码。若账号未启用设备授权，请按 [Codex 登录指南](https://developers.openai.com/codex/auth/) 检查账户设置。
5. 使用 xAI 订阅时，直接按下方 [SuperGrok 订阅](#supergrok-订阅) 登录。按量密钥与 ChatGPT 订阅均可跳过。
6. 在「用户」中找到身份为 AI Agent 的账号，点击「编辑资料」。新账号可以先在「AI 列表」里从模板创建。添加、移除模型或调整顺序后自动保存。资料和模型列表分开保存。每个用户最多 64 条，同一组服务商和模型名只能出现一次。Codex 订阅可填 `default` 由 CLI 选择，也可指定账号支持的模型。
7. 打开聊天、实验台或贪吃蛇比赛页面。聊天对象选 AI 用户，实验和比赛还能为各席位选后端。已有页面需刷新以重新读取可选项。ChatGPT 订阅通过 Codex SDK 调用，忽略聊天页的温度、Top P 和最大输出词元。资料页用同账号目录的 `codex login status` 检查 ChatGPT 登录，新增绑定和执行时复核。未登录时不能新增，已有项可保留或移除。

Codex 和 SuperGrok 授权时，点击一次性验证码旁的「复制验证码」，仅在对应的官方授权页粘贴。如果浏览器不允许访问剪贴板，页面会选中验证码，方便手动复制。请勿分享验证码。

## 查询可用模型

在「用户 → 编辑资料 → 模型连接」选择服务商或订阅后，点击「查询模型」。从「快速选择」下拉框选中模型即可填入模型名，也可以直接输入。超过 25 项时可搜索整个目录，每页最多显示 100 项。点击「测试连接」会向当前模型发送一次短请求，点击「查询余额」或「查询额度」只读取账户信息。部分服务商提供「打开控制台」入口。确认后点击「添加模型」才会保存这条绑定。

同一服务商有多把密钥时，可按编号选择本次查询和测试的密钥。切换密钥会清除上一个连接的查询结果，保留输入的模型名。密钥编号不写入用户绑定，运行时仍按添加顺序尝试。

在[模型连接](../../server/resources/html/ai_settings.html#models-panel)找到目标 API Key 或已登录的订阅，点击「查询模型」。可搜索整个列表，每页显示 25 项。点击「复制」后可到「用户 → 编辑资料」粘贴模型名。「填入」只更新当前连接的测试框，需要验证时再点「测试连接」，测试会调用模型。

- 普通 API 仅使用选中的密钥查询。即使属于同一家服务商，不同密钥也可能返回不同列表。CherryIN 等聚合服务还可能列出非聊天模型。
- Codex 使用该账户专属 CLI 的 [model/list](https://developers.openai.com/codex/app-server/) 查询可见模型。CLI 返回的目录可能来自缓存。
- SuperGrok 使用登录账户查询 [Grok Build 模型目录](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-shell/src/remote/model_source/oai.rs)，仅显示本站可绑定的 Grok 模型。xAI API Key 单独查询按量服务的目录。

列表仅供选择参考，模型是否可调用还取决于账户权限和协议支持。查询失败、模型未列出或服务商延迟更新时，仍可手动填写模型名。列表不会写入配置或数据库。聊天、Mastra、Codex SDK 继续读取 AI 用户保存的绑定，不在推理前查询或匹配模型列表。

## 余额与订阅额度

在[模型连接](../../server/resources/html/ai_settings.html#models-panel)找到要检查的密钥编号或已登录的订阅账户，点击「查询余额」或「查询额度」。查询无需填写模型名，不发起推理，不切换连接。结果只在本页显示，刷新页面或重新加载列表后清除。「测试连接」会单独调用模型。

| 连接 | 查询内容 |
|---|---|
| [DeepSeek](https://api-docs.deepseek.com/api/get-user-balance/)、Kimi [中国站](https://platform.kimi.com/docs/api/balance)和[国际站](https://platform.kimi.ai/docs/api/balance)、智谱中国站 | 该密钥所属账户的可用余额，保留原币种。同一账户下的多把密钥可能共享余额。 |
| Z.AI | 现有连接走 Coding Plan，按窗口显示剩余百分比。智谱和 Z.AI 的查询依赖[服务商账务接口](https://github.com/steipete/CodexBar/blob/main/docs/zai.md)，可用性随账户权限和接口版本变化。 |
| OpenAI、Anthropic、Gemini、xAI Grok API、阿里云、CherryIN | 点击「打开控制台」自行核对账单。链接不携带密钥，控制台使用当前浏览器登录的账户。 |
| Codex 订阅 | 在专属登录目录调用 [Codex app-server](https://developers.openai.com/codex/app-server/) 的 `account/rateLimits/read`，显示各窗口剩余比例，另列上游提供的 credits。 |
| SuperGrok 订阅 | 通过已有 OAuth 授权访问 [Grok Build 账务接口](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/extensions/billing.rs) `https://cli-chat-proxy.grok.com/v1/billing?format=credits`，显示当前订阅周期的剩余比例。排除预付积分、额外用量和 API 余额。 |

重置时间使用服务商返回的时间，按浏览器时区显示。缺少重置时间时不推算。若订阅查询失败，请刷新页面复核登录状态，或到服务商用量页查看。查询可能触发已有授权的自动刷新。服务商未开放查询或登录凭据权限不足时，不会尝试其他密钥。

服务商查询方式由 [llms.json](../../server/lilanode/server/config/llms.json) 的可选 `balance` 字段指定。自定义接入和限制见 [lilanode 说明](../../server/lilanode/README.md#余额与订阅额度)。

## SuperGrok 订阅

1. 在[AI 设置](../../server/resources/html/ai_settings.html#models-panel)的「模型连接 → xAI · SuperGrok 订阅」填写便于辨认的别名，点击「登录 SuperGrok」。此入口位于 Codex 订阅下方。上方「服务商 API Key」里的 xAI Grok 仍使用独立的按量 API 余额。
2. 保持管理页打开，在本机或另一台设备访问 [xAI 设备授权页](https://accounts.x.ai/oauth2/device)，核对域名，输入本站显示的一次性验证码并确认账户。远程服务器也用这套流程，无需在服务器上启动浏览器或配置回调端口。不要分享验证码。管理页停止轮询两分钟后，服务器会清理未完成的授权。
3. 返回管理页，等到显示「已授权」。可点击「测试连接」发送一次短请求，**会使用该账户的额度**。默认模型为 `grok-4.7`，可按账户权限填写其他 Grok 模型名。早期教程里的 `grok-build-0.1` 已于 2026 年 11 月 19 日下线，见 [xAI 版本说明](https://docs.grok.com/developers/release-notes)。
4. 到「用户 → 编辑资料 → 模型连接」选择「SuperGrok 订阅 · 别名」，确认模型并添加。若只想用这个账户，仅保留这一条连接。用该 AI 用户发一条短消息，再到 [Grok 用量与账单](https://grok.com/dashboard)核对用量来源。

**额度与顺序**　订阅请求使用 xAI OAuth，直接发往 `api.x.ai`。[Warp 文档](https://docs.warp.dev/agents/inference/grok-subscription/)说明订阅请求也可能显示为 API 类别。符合条件的请求使用订阅周额度，超额后的额外用量、预付额度和自动充值取决于 [xAI 账户设置](https://docs.grok.com/x-subscription/usage-limits)。如需限制支出，授权前先检查额外用量与自动充值设置。站内所有能调用此 AI 用户的人都会使用绑定账户的额度。

排在第一条 SuperGrok 之前的普通 API 仍按顺序尝试。从第一条 SuperGrok 起，只尝试显式绑定且兼容的订阅，即使登录失效或额度用尽也跳过后续所有 API Key。移除这条绑定或删除账户后，原来排在后面的密钥可能重新生效。Codex 搜索需要独立的 ChatGPT 订阅，其他联网搜索服务也各自计费。

**授权维护**　「已授权」表示服务器持有凭据，实际权限和额度由 xAI 判断。服务器在临近到期时刷新并加密保存新令牌。登录失效时点击「重新授权」，确认使用原账户，现有 AI 用户的绑定会保留。「删除」会清除本站凭据和关联绑定，并尝试向 xAI 撤销刷新令牌，不会取消订阅。勿在不同数据库间复制同一授权，恢复旧备份后可能需要重新登录。

**协议依据**　[xAI 的 OpenCode 指南](https://grok.com/news/grok-opencode)与 [Kilo 登录说明](https://kilo.ai/docs/ai-providers/xai)介绍订阅与远程登录。本站参考 [OpenCode 的 xAI 实现](https://github.com/anomalyco/opencode/blob/7e834c706505d5aeae2588d80330aacff92ab349/packages/core/src/plugin/provider/xai.ts)，使用公开设备客户端并以 `lilanode` 标注来源。设备授权、轮换和异常处理也参考了 [BraveBot 技术规范](https://github.com/brave/bravebot/blob/main/docs/specs/xai-sign-in.md)与[实现讨论](https://github.com/brave/bravebot/issues/3142)。这些社区记录不能保证任何特定账户的模型权限或计费结果。

## 千问语音识别

管理员进入[AI 设置](../../server/resources/html/ai_settings.html#asr-panel)的「语音识别」，为每个 API Key 设置连接名称、模型、地域和对应的百炼业务空间 ID。支持北京和新加坡地域的 Qwen-Audio 3.1 / 3.0 ASR Flash。参见[非实时语音识别指南](https://docs.bailian.console.aliyun.com/zh/model-studio/non-realtime-speech-recognition-user-guide)和 [HTTP API 参考](https://docs.bailian.console.aliyun.com/zh/model-studio/qwen-audio-asr-http-api)。

连接由 `model_admin` 插件管理，复用服务器加密密钥库。编辑连接时密钥留空即可沿用原值。登录玩家只能看到可用连接的编号、名称和模型。删除或修改连接会影响正在使用它的对局。保存连接不会发起计费请求。

[lilanode 识别客户端](../../server/lilanode/server/scripts/speech/recognition.ts)通过 `createQwenRecognition(apiKey, { workspaceId, region, model })` 创建，调用 `transcribe(buffer, format, signal)` 将短录音作为 Base64 Data URI 一次提交，返回最终文本。识别失败不自动重试。使用方式见[互动派对](../games/interaction/interaction-rules.md#语音发言和回放)和[推理圆桌](../games/deduction/ai-players.md#语音发言和回放)。

## 默认语音

启用 `model_admin` 后，管理员可在「AI 设置 → 语音合成」为 ElevenLabs 或千问 Qwen-Audio-TTS 添加多条命名连接。API Key 复用模型密钥的加密存储。编辑时留空保留原密钥，更换密钥后所有引用此连接的 AI Agent 都使用新密钥。

在「用户 → 编辑资料 → 默认语音」选择语音连接后自动列出音色。ElevenLabs 按所选账户查询音色，千问列出当前密钥已保存的音色和部分 3.1 Flash 内置音色。也可以手动填写 ID。确认模型和音色，设置语速以及 ElevenLabs 稳定性或千问音调，点击「保存默认语音」。试听会将最多 200 字发给服务商并可能产生费用，保存配置不会发起合成请求。

使用 `qwen-audio-3.1-tts-flash` 时，资料页试听、录音棚合成和游戏发言共用短句处理。对于含 1 至 4 个文字或数字字符的短答（不计标点和空格），服务器通过 `instruction` 提醒模型读完整尾音，降低单字被截断的概率。原文、音色、语速和音调参数保持不变，每次仍只发起一次合成请求。

每个角色仅保存连接编号和语音参数。删除连接或密钥无法解密时，资料页提示失效，保留原配置供重新绑定或清除。系统不会自动切换密钥。远端密钥是否有效、模型和音色是否匹配，以实际请求结果为准。

## 千问音色管理

1. 在[AI 设置](../../server/resources/html/ai_settings.html)的「语音合成」中，找到已保存的千问连接，点击「管理音色」。弹窗先显示本地列表，点击「查询云端音色」可分页查看此密钥下适用于录音棚模型的设计音色、复刻音色和审核状态。
2. 对可用音色点击「保存到本地」，填写 1 至 64 个字符的自定义名称并保存。本站 SQLite 的 `speech_saved_voices` 表按密钥记录和云端音色 ID 保存名称。同一音色可以在不同密钥下分别命名。
3. 在 [AI 录音棚](../../server/resources/html/voice_studio.html)或角色默认语音中选用相同连接，从「已保存的音色」分组选择名称，合成使用原音色 ID。已打开的录音棚或资料页可刷新页面以更新音色列表。

改名和移除仅影响本地列表，云端音色与已保存的角色配置保持不变。修改连接名称会保留列表，更换 API Key 或删除连接会清除旧密钥的本地列表。ElevenLabs 暂不提供本地音色管理。

## AI录音棚

管理员在首页「AI 家园 → AI录音棚」选择已保存的千问连接。录音棚随 `model_admin` 启用，使用北京地域的 [百炼音色设计 API](https://help.aliyun.com/zh/model-studio/voice-design-api-references) 和 `qwen-audio-3.1-tts-flash` 模型。

1. 在「设计音色」中输入 1 到 10 位英文字母或数字作为前缀，用中英文描述声音（最多 500 字）。填写与预览语言一致的台词（15 到 200 字），选择采样率，创建音色并试听或下载 WAV。已有录音时可切换到「复刻音色」。每次创建都会新增云端音色，若提交后超时，先查询云端列表再决定是否重试。
2. 在「合成语音」中使用刚设计的音色、已保存的音色、内置音色或手动输入的 ID。修改台词、语速和音调，生成并下载 MP3。每次最多 200 字。设计和合成都可能产生费用。
3. 在「云端音色」中查询当前账户下此模型的设计音色、复刻音色及审核状态。审核通过后可直接用于合成，也可在[千问音色管理](#千问音色管理)中命名，供其他页面选择。

### 复刻音色

在[录音棚](../../server/resources/html/voice_studio.html)选择千问连接，点击「复刻音色」，填写 1 至 10 位英文字母或数字作为前缀。请仅使用本人或已获授权的录音。按[百炼录音要求](https://help.aliyun.com/zh/model-studio/voice-cloning-user-guide)准备 WAV（16 位）、MP3 或 M4A 文件，采样率至少 16 kHz，最大 10 MB，最长 60 秒。建议使用 10 至 20 秒无背景音乐的单人录音，至少包含 5 秒连续清晰的人声。

- **音频 URL** 填写无需登录即可下载的公网 HTTP(S) 直链。本站将地址交给百炼读取，不代理下载。使用临时签名链接时请确保有效期足够。
- **本地文件** 选择文件后可在浏览器试听。提交时浏览器将音频编码为 Base64 Data URI，由本站在内存中转发，不写入本站文件或数据库。

点击「开始复刻」后，[百炼复刻接口](https://docs.bailian.console.aliyun.com/zh/model-studio/voice-clone-design-http-api)创建云端音色，可能产生费用。成功后录音棚会自动选中返回的 ID，可在「合成语音」中输入台词试听。复刻接口不返回 WAV 预览。若创建结果不确定，先查询云端音色，避免重复创建。

## 连接顺序与使用范围

[服务商目录](../../server/lilanode/server/config/llms.json) 提供名称、端点、协议默认参数和 `default_model`，编辑连接时预填该模型，管理员可以输入其他模型名。[角色模板](../../server/config/ai_user.json) 只提供角色与形象资料。同一模板创建的多个用户可以独立设置连接。

| 使用入口 | 按用户记录顺序保留的连接 |
| --- | --- |
| LLM 聊天 | SuperGrok 走 Chat Completions，ChatGPT 订阅走 Codex。普通 API 依次选 Chat Completions、Responses、Anthropic Messages |
| Mastra Agent | SuperGrok 走 Chat Completions。普通 API 优先 Chat Completions，其次 Anthropic Messages |
| Codex Agent | SuperGrok 和支持 Responses 的普通 API 走本机转发器，ChatGPT 订阅由 CLI 直接使用 |
| [互动派对](../games/interaction/interaction-rules.md#ai-用户参赛)和[推理圆桌](../games/deduction/ai-players.md)的 AI 用户 | 按玩法设置 Mastra、Codex 或自动选择。自动模式按模型记录顺序匹配 SDK，同一记录优先 Mastra，ChatGPT 订阅只用 Codex |

例如，同一 AI 用户依次绑定 DeepSeek 的模型 A、Codex 订阅和 DeepSeek 的模型 B，DeepSeek 有两把密钥。假设两种模型都支持相应协议，Codex 会依次尝试 A 的第一把密钥、A 的第二把密钥、订阅、B 的第一把密钥、B 的第二把密钥。聊天也会按该顺序尝试，跳过未登录的订阅。Mastra 会跳过 ChatGPT 订阅。若将中间一项换成 SuperGrok，三个入口都不会再尝试 B。

- [候选解析](../../server/lilanode/server/scripts/model_access/model_routes.ts) 按模型记录顺序、密钥添加顺序展开。每次聊天生成和 Agent 实际开始执行时重新读取。切换前检查记录是否仍获授权，并在使用前读取密钥。已发出的请求可能继续完成。指定后端时只使用该后端，成功后停止尝试。
- [实验台](../../server/scripts/features/agent_lab/agent_lab.ts) 在失败时沿用原工作区、提交、评测次数和计时。最后一个候选出现暂时性错误时仍受 `modelMaxRetries` 约束。已交卷、已到期或已取消的任务不继续切换。模型完成回复但未交卷的情况沿用比赛规则。可选项只表示配置和协议匹配，额度、模型权限和最终登录状态以实际请求为准。
- [聊天](../../server/scripts/features/llm_chat/llm_chat.ts) 的不同候选共享同一条待回复消息。历史回复保存当时的 AI 名称、服务商和模型。生成失败可以在同一分支重试。

## 数据与权限边界

- [ModelStore](../../server/lilanode/server/scripts/sqlite/model_store.ts) 在 `model_api_keys` 存储 AES-256-GCM 密文，`model_routes` 记录 AI 用户模型顺序，`model_subscriptions` 记录 Codex 订阅 ID 和别名，`model_oauth_subscriptions` 保存 SuperGrok 别名、加密凭据和轮换版本。用户被删除或移出 AI Agent 角色后，关联记录会清理。重置数据库会移除所有连接及密钥记录。
- 默认数据库为 `.bin/aiparadise.sqlite`，主密钥位于同目录的 `aiparadise.sqlite.model-key`。限制服务账号以外的访问，在独立的受保护位置备份主密钥。恢复已有密文时必须使用原主密钥。主密钥丢失时服务器会拒绝打开已有密文。不要把运行目录加入版本管理或作为静态资源发布。
- [Codex 设备登录](../../server/lilanode/server/scripts/agent_tools/codex/device_login.ts) 为每个新 ChatGPT 订阅生成独立的 `.bin/codex_accounts/profile-<UUID>/`。CLI 保管和刷新凭据。网站同时支持管理员登记的设备登录和显式开放的本机订阅。本机订阅未登录或登录失效时，管理员可删除页面条目及关联的 AI 用户模型记录。删除状态保存在本站数据库，服务器配置和 CLI 凭据保留，重新登录后条目会再次显示，模型绑定需重新添加。`allowedUserIds` 仍只控制独立 CLI 选择，网站由管理员分配 AI 用户后供网站用户使用。删除设备登录订阅会同步移除分配记录，并尝试退出专属 CLI 登录。该操作不会取消付费订阅。若退出失败，需在服务器检查该专属目录。重置数据库和恢复备份时需另行管理 CLI 目录。
- 管理接口只有当前有效的 `super_administrator` 可以访问。管理操作的返回值不包含密钥明文、密文或令牌。普通用户无法用请求参数指定服务商、密钥、订阅 ID、CLI 路径或工作目录。

## 接口速查

[管理接口](../../server/scripts/features/model_admin/model_admin.ts) 统一以 `/api/manager/models` 为前缀，[共享路径常量](../../server/resources/scripts/common/model_admin_protocol.js) 供前后端使用。写入请求使用同源 JSON。

| 方法与后缀 | 用途 |
| --- | --- |
| `GET` 根路径 | 获取服务商、订阅、密钥的非敏感元数据 |
| `POST /keys`、`DELETE /keys/:id` | 新增 `{ provider, apiKey }` 或删除一把密钥 |
| `GET /users/:id`、`PUT /users/:id` | 读取或整体替换 `{ routes: [{ provider, model }] }`，空数组可清空 |
| `POST /voice-design/:id` | 按千问连接编号提交 `{ action: "list", pageIndex }` 查询云端音色，页码从 0 开始，当前模型的可用音色带有 `saveToken` |
| `POST /voice-clone/:id` | 仅千问。提交 `{ prefix, audio }`，其中 `audio` 为音频 URL 或 Data URI，返回 `{ voiceId, targetModel }` |
| `GET /speech-voices/:id` | 获取指定连接可选的音色。千问本地项带有 `saved: true` 和 `saveToken` |
| `PUT /speech-voices/:id` | 仅千问。提交 `{ voiceId, name, saveToken }` 保存或改名，`name: null` 移除本地项。密钥更换或服务重启后需重新读取列表 |
| `POST /devices` | Codex 提交 `{ name }`，SuperGrok 提交 `{ provider: "supergrok", name }`，重新授权用 `{ provider: "supergrok", reconnect: "supergrok:<UUID>" }`，返回授权任务 ID |
| `GET /devices/:task`、`DELETE /devices/:task` | 发起人轮询或取消任务，轮询取得成功状态时注册订阅 |
| `DELETE /subscriptions/:id` | 按 ID 移除设备订阅或失效的本机订阅条目，并清理关联模型记录 |

订阅的服务商标识从后台列表选择。删除 SuperGrok 时使用完整的 `supergrok:<UUID>`，删除 Codex 时沿用不含 `codex:` 的 ID。聊天设置使用 `{ aiUserId, prompt, webSearch?, searchEntryId?, searchMaxCalls?, temperature?, topP?, maxOutputTokens? }`。比赛请求格式和测试命令见[统一 Agent 开发参考](codex_sdk_vs_mastra.md)。

## 连接测试和网络搜索

聊天页「对话设置」中的「允许模型联网搜索」默认关闭，按对话保存。开启后，普通 API、SuperGrok 和 Codex 模型可按需请求检索。可以自行选择可用连接，并设置每轮搜索上限（1–16 次）。服务器仅将关键词交给所选搜索服务，将来源和摘录交回模型生成回复。每轮共用搜索次数上限。使用 Codex 搜索时，按当前 AI 用户的绑定顺序选择首个登录有效的 ChatGPT 订阅。搜索可能产生费用，请勿在聊天中提供敏感信息。

「模型连接」按密钥或订阅显示最近测试的时间、模型名和结果。填入模型名，点击「测试连接」。普通 API 和 SuperGrok 使用极短请求，最多输出 8 个 token。Codex 使用已登录的订阅单轮短答，可能消耗订阅额度。测试记录在 .bin/model_probes.json，不记录密钥或原始响应。已有可用的 ChatGPT 订阅时隐藏 Codex 登录表单，仍可添加 SuperGrok 账户。

OpenAI ChatGPT 的连接测试使用 [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) 的 `max_completion_tokens`，由模型决定默认温度。聊天中如果使用仅允许默认温度的模型，如 `gpt-6.3-astra`，请将温度留空。

在「网络搜索」点击「添加连接」，选择服务、填写名称并设置每轮搜索次数（默认 2）。同一服务可保存多条连接。点击「设为默认」预选聊天页的搜索连接。管理员设置的次数作为该连接的默认值。取消默认后仍可手动选择，已保存的对话保留自己的连接和次数。删除已选连接后需重新选择。原有设置在首次修改时转存。Codex 默认缓存，可单独设置返回条数和搜索上下文大小（low、medium、high，旧配置默认 medium）。[上下文大小](https://learn.chatgpt.com/docs/config-file/config-reference)控制检索时可参考的网页内容量，筛选助理仍按每条最多 80 字生成摘要。每条 GLM 连接都有独立的 API Key，加密保存，编辑时留空保留原密钥。测试 Codex 搜索时自动使用「模型连接」中首个已登录的 ChatGPT 订阅及其默认模型。每条连接分别显示上次测试时间和结果。点击测试会使用已保存设置发起一次真实检索，可能产生费用；测试不会切换生效服务。

[智谱网络搜索](https://docs.bigmodel.cn/api-reference/工具-api/网络搜索) 可选基础版、高阶版、搜狗和夸克，可启用意图识别或按时间筛选。搜狗数量按 10 条递增，夸克不支持数量和域名。其他引擎同时限定域名和时间时数量选项失效。
