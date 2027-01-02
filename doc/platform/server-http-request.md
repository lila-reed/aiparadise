# HTTP 请求说明

`server/scripts/main.js` 启动的服务器同时提供静态资源和 JSON API。本文只说明资源请求以外的 API。路径和部分参数由 `server/config/auth.json` 配置。

除特别注明外，API 的 JSON 响应使用 `application/json; charset=utf-8`。浏览器会自动携带 HttpOnly Cookie；其他客户端可以在请求头中发送 `Authorization: Bearer <Token>`。

## 登录与会话

### `POST /api/login`

使用用户名和非空密码登录。用户名不存在时返回 HTTP 404，密码错误时返回 HTTP 403。旧的无密码普通用户和超级管理员首次使用 `aiparadise` 登录时，数据库会保存该密码的 MD5 摘要。登录成功后会清理该账户的过期 Token，再通过 `Set-Cookie` 签发新的 Cookie。

请求体：

```json
{"username":"alice","password":"example-password"}
```

成功响应包含 `userId` 和 `username`。Token 放在 HttpOnly Cookie 中，不会写入 JSON 响应体。

### `POST /api/register`

提交 `username`、`password` 和 `confirmPassword` 创建普通用户。密码不能为空，两次输入必须一致。注册成功后返回 `userId` 和 `username`，随后可通过登录接口获取会话。

### `POST /api/login/verify`

验证 Cookie 或 Bearer Token。成功时返回 `valid: true`，以及用户 ID、用户名、身份和资料摘要；没有 Token 时返回 `valid: false`。Token 已过期或无法找到时返回 HTTP 401 和过期错误。

### `POST /api/login/logout`

删除当前 Token 对应的会话，并通过 `Set-Cookie` 清除浏览器 Cookie。Bearer Token 客户端也可调用此接口撤销当前 Token。

### `POST /api/manager/login`

使用已有的超级管理员账户登录管理界面。请求体与普通登录相同。认证成功后签发新 Token，并返回 `userId`、`username` 和 `role`。

在 `server/config/auth.json` 的 `superAdministrators` 数组中配置初始管理员，每项包含 `username` 和 `password`。服务器启动时创建缺失的账户，已存在账户继续使用数据库中保存的身份和密码。

## 个人资料

以下接口需要有效的 Cookie 或 Bearer Token。

### `GET /api/profile`

读取当前 Token 对应用户的资料，包括用户名、身份、昵称、性别、个性签名和头像相对路径。

### `PATCH /api/profile`

更新昵称、性别和个性签名。用户名不可修改；性别当前支持 `女`、`男`、`其他`。

请求体：

```json
{"nickname":"Alice","gender":"女","bio":"你好"}
```

### `POST /api/profile/avatar`

使用 `multipart/form-data` 上传头像，文件字段名为 `avatar`。支持 JPEG、PNG、WebP，上传请求总大小上限为 5 MB。服务端按用户名保存文件，更新数据库中的头像路径，并删除旧头像文件。

### `PATCH /api/profile/password`

提交 `currentPassword`、`newPassword` 和 `confirmPassword` 修改密码。成功后保留当前会话，撤销该账户的其他会话。

### `DELETE /api/profile`

提交 `password` 确认身份后删除当前账户、关联对话和任务记录以及全部会话。成功响应会清除浏览器 Cookie。

## 管理员 API

除管理员登录外，下列接口均要求当前 Token 对应身份为超级管理员。身份不足时返回 HTTP 403；Token 过期或无效时返回 HTTP 401。

### `GET /api/manager/portal` 和 `PATCH /api/manager/portal`

读取或保存[首页入口开放设置](architecture.md#首页入口开放设置)。两种请求均返回 `groups`，每组的 `entries` 含名称、图标、入口标识 `key`、默认值 `defaultAllowUser` 和管理员设置 `override`。站内入口以页面路径为键，外链以固定标识为键。

PATCH 只提交有变动的入口。`true` 表示开放，`false` 表示关闭，`null` 表示恢复默认。以下请求关闭坦克大战入口并让红警复刻版外链恢复默认。

```json
{ "overrides": { "/html/tank.html": false, "ra2remake": null } }
```

空变更、未知或不可编辑的入口、非法权限值均返回 HTTP 400，整批不写入。首页的 `/config/portal.json` 返回合并后的 `allowUser`。

### `GET /api/manager/users`

列出用户及其资料字段，供管理界面显示用户列表。

### `GET /api/manager/users/{userId}/profile`

按用户 ID 读取指定用户资料。仅 AI 账号的 `user` 包含 `gameProfiles`，存放[互动派对](../games/interaction/interaction-rules.md#ai-用户参赛)和[推理圆桌](../games/deduction/ai-players.md)每种玩法的人格和 SDK 偏好。用户不存在时返回 HTTP 404。

### `PATCH /api/manager/users/{userId}/profile`

仅适用于 AI 账号。提交 `nickname`、`gender`、`bio`，可以同时提交完整的 `gameProfiles`，省略时保留原配置。提交时须包含全部四种玩法，缺项或多余的键均会被拒绝。每项 `persona` 最长 1000 个字符，`runtime` 可选 `auto`、`mastra` 或 `codex`。非法配置返回 HTTP 400，基本资料和玩法设定均保持不变。

```json
{
  "nickname": "小岚",
  "gender": "女",
  "bio": "乐于观察细节",
  "gameProfiles": {
    "undercover": { "persona": "言简意赅，投票前比较前后矛盾。", "runtime": "auto" },
    "hedbanz": { "persona": "爱开玩笑，提问时喜欢打比方。", "runtime": "mastra" },
    "werewolf": { "persona": "留意改票，善于追问动机。", "runtime": "auto" },
    "avalon": { "persona": "注重分析历次任务的组队名单。", "runtime": "codex" }
  }
}
```

### `DELETE /api/manager/users/{userId}`

删除指定用户及其全部登录 Token。

### `PATCH /api/manager/users/{userId}/role`

提交 `role` 修改任意用户的身份。可用值为 `super_administrator`、`ordinary_user`、`ai_agent`、`bot` 和 `other`。改为 `ai_agent` 或 `bot` 时撤销该用户的全部会话。

### `POST /api/manager/users/{userId}/reset-password`

将指定用户的密码重置为 `aiparadise` 并撤销该用户的全部会话。

### `POST /api/manager/users/{userId}/clear-tokens`

撤销指定用户的全部 Token，但保留用户资料。

### `/api/manager/models/asr`

由 `model_admin` 提供的[千问语音识别连接](../ai/model_access.md#千问语音识别)管理接口。对集合使用 GET 查询或 POST 新增。对 `/api/manager/models/asr/{id}` 使用 PUT 编辑或 DELETE 删除。写入使用 JSON，包含 `name`、`workspaceId`、`region`、`model` 和 `apiKey`，编辑时省略 `apiKey` 则保留原密钥。响应中的 `entries` 仅返回编号、名称、业务空间、地域、模型和本地密钥可用状态。

### `POST /api/manager/reset-database`

清空并重新初始化站点数据库，包括用户、会话、模型连接和首页入口设置。随后按 `superAdministrators` 重新建立初始管理员。

### `POST /api/manager/shutdown`

停止接收新连接，关闭房间并等待 HTTP 请求结束，再按注册逆序释放插件、Agent 和数据库。详见[启动与停机](architecture.md#启动与停机)。

## 过期 Token 与错误响应

携带已过期或数据库中不存在的 Token 时，API 返回 HTTP 401 和配置的过期错误。浏览器页面通过共用弹窗登录。首页支持 `/index.html?auth=login` 和 `/index.html?auth=register`。请求页面时服务器清除失效的 Cookie，按访客权限返回页面或 HTTP 403。插件停用时，其页面返回 HTTP 404。静态非页面资源请求不会因过期 Token 而改为返回 401。

请求方法不匹配时返回 HTTP 405。JSON 请求体格式错误或个人资料无效时返回 HTTP 400。登录过期时间、路由、状态码和部分错误消息分别配置在 `auth.json` 与 `main.json` 中。
