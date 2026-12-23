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

## 选择公开的签名和照片

七类藏品均默认私密。批量公开只展示基础资料及允许展示的媒介属性。单件首次发布时可选择独立封面和简单的签名人姓名。拼装模型的进度、工艺、堆积数和 JAN 码仅馆主可见。

1. 先在私密状态上传照片、填写签名档案并保存。确认基本资料可见后，重新打开已公开藏品，选择「管理公开内容」。
2. 勾选一份签名档案将同时展示签名人、日期、地点、题词和收藏故事。先核对其中的私人信息。照片须另行勾选，图片说明始终私密。共享亲签照要求全部关联档案都获准展示。
3. 预览后点「确认更新授权」。用另一浏览器检查公开详情、扉页和放大图。取消其中一份档案，确认共享照片的缩略图和高清链接都返回 404，未撤回的档案可正常查看。
4. 「取消全部授权」后仍需预览并确认，基础资料继续公开。整件转回私密则撤销所有授权。再次发布不会恢复旧授权。

馆主通过 `GET /api/admin/items/:id/grants` 读取当前修订号和授权清单，使用同一路径的 PATCH 替换整组选项。版本不一致时应刷新后重新核对。公开端只从受控接口按图片 ID 读取，不暴露原始存储地址。

## 启用前

[藏印书房](https://colophon.dkbirdo.com) 与旧 `workers.dev` 主机沿用同一个自托管 Access 应用、原馆主规则和同一 `ACCESS_AUD`。两边均保护 `/admin`、`/api/admin` 及其全部子路径。按 [Access 路径匹配规则](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/)检查子路径继承和更具体规则，不能只填带 `/*` 的通配路径而漏掉根路径。不要对整台 Worker、整个站点或全部 API 要求登录。

旧主机保留路径保护，但入口保持关闭。所有 API 和管理路由都要先经过 Worker 再处理静态回退。按[预览部署流程](preview.md#手动部署隔离预览)核对唯一入口，禁用版本 URL 和额外预览别名。即使请求携带有效令牌，非 `ADMIN_ORIGIN` 主机访问管理路径也应被拒绝。

| 服务端绑定 | 内容 |
| --- | --- |
| `ADMIN_ORIGIN` | 唯一允许的 HTTPS 来源 `https://colophon.dkbirdo.com`，不带路径或结尾斜线 |
| `ACCESS_TEAM_DOMAIN` | 团队主机名，如 `library-test.cloudflareaccess.com`，不带协议或路径 |
| `ACCESS_AUD` | Access 应用的 AUD 标识 |
| `OWNER_EMAIL` | 身份提供方验证的单个馆主邮箱，使用 Secret 绑定 |
| `CSRF_SECRET` | 每个环境独立生成至少 32 字节随机值，编码成 Base64 字符串后作为 Secret 绑定 |
| `ASSETS` | 提供前端构建产物。认证通过后，管理页只请求静态根页面 |

绑定仅在部署环境配置。预览和生产分别使用自己的来源、受众和密钥。仓库、前端构建、日志和截图中不要包含真实配置、令牌或馆藏。

## 馆主登录与邮件验证码

书房的 Access 应用保留原登录方式，同时提供[邮件一次性验证码（OTP）](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/)。两种方式共用同一条馆主规则，按完整邮箱地址精确匹配 `OWNER_EMAIL`。不要放行整个邮箱域或所有使用 OTP 的用户。

若在 Wi-Fi 下使用原登录方式时回调失败，重新打开 [馆主入口](https://colophon.dkbirdo.com/admin)，在 Access 登录页选邮件验证码，输入同一馆主邮箱，再填入邮件中的验证码。请勿转发验证码或记录登录回调地址。

停用备用登录时，仅在书房 Access 应用的登录方式中取消 OTP，保留原登录方式、馆主规则和受众。不要删除团队级 OTP 或调整其他应用。用无痕窗口确认原方式仍可登录、非馆主仍被拒绝。

## 会话与写入

- 服务端按 [Access 文档](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) 校验应用令牌、馆主身份和访问来源。身份验证失败统一返回 403，密钥服务不可用时也拒绝访问。获准的管理页缺少可用静态入口时返回 503，未知管理 API 返回 JSON 404。
- `GET /api/admin/session` 返回到期时间 `expiresAt`（Unix 秒）和当前会话的 `csrfToken`。页面在恢复可见时重新检查。令牌不得写入浏览器持久存储、URL 或日志。
- 管理接口写入仅接受同源请求。浏览器提供 `Origin`，调用方将当次会话的令牌放在 `X-CSRF-Token` 请求头。更换会话后先重新获取令牌，写入失败不得自动重放。
- 点击退出并确认后访问 `/cdn-cgi/access/logout`。[该操作会撤销同团队其他应用的会话](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/)。复测时应等待撤销生效，检查返回上一页、重新加载和重新登录。

## 验证与回退

运行 `npm test`。测试使用临时签名密钥与模拟公钥服务，不需要真实授权。部署预览后再验证浏览器登录、账号限制、别名域名、撤回凭证及管理响应的 `Cache-Control: no-store`。异常时先在 Access 阻止访问，保留新旧主机的路径保护并按[回退步骤](preview.md#回退)恢复兼容版本。
