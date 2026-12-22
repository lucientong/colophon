# 馆主访问

[手机预览（虚构会话）](previews/admin-mobile.png)

## 启用前

在同一个 Cloudflare Access 应用中保护指定主机的 `/admin`、`/api/admin` 及全部子路径，只允许馆主。两个路径使用同一应用受众。静态资源回退前，让管理页面和所有 API 路径（含根路径）先经过 Hono。其他入口也不能直接送出管理页或读取生产数据。

| 服务端绑定 | 内容 |
| --- | --- |
| `ADMIN_ORIGIN` | 唯一允许的 HTTPS 来源，如 `https://library.example`，不带路径或结尾斜线 |
| `ACCESS_TEAM_DOMAIN` | 团队主机名，如 `library-test.cloudflareaccess.com`，不带协议或路径 |
| `ACCESS_AUD` | Access 应用的 AUD 标识 |
| `OWNER_EMAIL` | 身份提供方验证的单个馆主邮箱，使用 Secret 绑定 |
| `CSRF_SECRET` | 每个环境独立生成至少 32 字节随机值，编码成 Base64 字符串后作为 Secret 绑定 |
| `ASSETS` | 提供前端构建产物。认证通过后，管理页只请求静态根页面 |

绑定仅在部署环境配置。预览和生产分别使用自己的来源、受众和密钥。仓库、前端构建、日志和截图中不要包含真实配置、令牌或馆藏。

## 会话与写入

- 服务端按 [Access 文档](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) 校验应用令牌、馆主身份和访问来源。身份验证失败统一返回 403，密钥服务不可用时也拒绝访问。获准的管理页缺少可用静态入口时返回 503，未知管理 API 返回 JSON 404。
- `GET /api/admin/session` 返回到期时间 `expiresAt`（Unix 秒）和当前会话的 `csrfToken`。页面在恢复可见时重新检查。令牌不得写入浏览器持久存储、URL 或日志。
- 管理接口写入仅接受同源请求。浏览器提供 `Origin`，调用方将当次会话的令牌放在 `X-CSRF-Token` 请求头。更换会话后先重新获取令牌，写入失败不得自动重放。
- 点击退出并确认后访问 `/cdn-cgi/access/logout`。[该操作会撤销同团队其他应用的会话](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/)。复测时应等待撤销生效，检查返回上一页、重新加载和重新登录。

## 验证与回退

运行 `npm test`。测试使用临时签名密钥与模拟公钥服务，不需要真实授权。部署预览后再验证浏览器登录、账号限制、别名域名、撤回凭证及管理响应的 `Cache-Control: no-store`。异常时先在 Access 阻止访问，保留路由保护并回退应用版本。
