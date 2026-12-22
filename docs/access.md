# 馆主访问

[书架（虚构样本）](previews/admin-mobile.png)　[登记新书](previews/editor-mobile.png)

## 访问边界

| 路径 | 访客 | 馆主 |
| --- | --- | --- |
| `/`、前台页面及静态资源 | 无需登录 | 同访客 |
| `/api/public` 及子路径 | 无需登录。仅展示已公开的藏品、获授权的图片和亲签档案 | 同访客，不增加私有字段 |
| `/admin`、`/api/admin` 及两者全部子路径 | 要求登录，非馆主拒绝 | 通过 Access 和服务端校验后才可访问 |

访客书架只展示馆主逐册确认的书目。列表和索引取自公开视图。详情只能显示已获授权的签名人。未公开和不存在的书目都返回 JSON 404。NAS 与智能家居分别使用独立的整站白名单，不复用书房的域名路径、Access 应用或受众。

## 公开一本书

1. 用虚构数据登记一本书，填入签名人、私密备注、别名和位置。保存后，匿名打开首页，核实查不到这本书。
2. 馆主打开已保存的书，核对公开预览。请特别检查书名、原名与版次说明里是否含个人信息。先保持签名人未勾选并确认公开。匿名刷新后应能查到书目，亲签筛选结果中没有这本书。
3. 切回私密，并刷新访客书架。原详情地址应返回 404。再次发布时单独勾选签名人，核实详情和亲签筛选。这次授权不会延续到下次发布。
4. 逐项检查 `/api/public/items`、`/api/public/index` 与 `/api/public/items/:id`。即使馆主已登录，公开响应中也不应出现存放位置、私密备注、别名、价格、持有状态、标识码、未授权签名或存储路径。撤回会阻止新的读取，访客已保存的副本无法追回。

本阶段仅支持发布无图片、无复杂签名档案的书籍。图片、题词和故事留待逐项授权功能完成后再开放。所有媒体请求都需要重新核对权限。

## 启用前

在书房主机上用同一个自托管 Access 应用仅保护 `/admin` 和 `/api/admin`，限定单一馆主。两个根路径使用同一 `ACCESS_AUD`。按 [Access 路径匹配规则](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/)检查子路径继承和更具体规则，不能只填带 `/*` 的通配路径而漏掉根路径。不要对整台 Worker、整个站点或全部 API 要求登录。

预览时可使用一个获准的 `workers.dev` 主机。先验证目标主机与 Worker 路由的兼容性，确认 [Workers 的按路径保护方式](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)可用。所有 API 和管理路由都要先经过 Worker 再处理静态回退。按[预览部署流程](preview.md#手动部署隔离预览)启用唯一入口，切换至自有域名时关闭默认地址。始终禁用版本 URL 和额外预览别名。即使请求携带有效令牌，非 `ADMIN_ORIGIN` 主机访问管理路径也应被拒绝。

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
