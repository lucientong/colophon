# 预览环境

本项目用 [Cloudflare CLI 和 Vite 插件](https://developers.cloudflare.com/cf/projects/) 将 Hono 与静态站点打成同一份 Worker 构建产物。常规 `npm run dev` 和 `npm run build` 只使用本地前端流程。静态构建使用显式 `web` 模式。请勿直接运行裸 `cf build`、`cf deploy` 或复用旧产物。以下命令只针对本地和预览环境，不包含生产配置及自动发布流程。

## 本地验收

从项目根目录运行。依赖锁包含 cf，所有命令使用项目版本。无需登录、真实数据或本地密钥。

```sh
npm ci --ignore-scripts
npm run lint
npm test
npm run build
npm run cf:migrate
npm run test:worker
npm run cf:dev
```

- `cf:migrate` 始终带 `--local`，只更新 `.cloudflare/state/` 的模拟 D1。初次应应用全部迁移，重跑应无新项。另见[迁移测试](../tests/db/README.md)。
- `test:worker` 先构建 `cf-local`，再以 Vite 预览启动本地 Worker，模拟浏览器直接导航。普通前台路径返回 SPA，健康检查返回 200，未知 API 返回 JSON 404，管理页面和接口在无身份时返回 403。
- `cf:dev` 启动本机开发服务，DB 和 PHOTOS 都使用本地模拟。ASSETS 绑定仅含前端构建资源。API 和管理页路径优先交给 Worker 校验，避免静态回退越权。

## 手动部署隔离预览

仅在预览环境获准启用后执行。先在 Cloudflare 控制台核对目标账号与 Worker 名称 `colophon-preview`，准备独立的空 D1 和私有桶 `colophon-preview-photos`。确认没有生产绑定、公开桶地址或历史路由。脚本只校验 ID 格式，无法判断云资源归属。

设置 `PREVIEW_ACCOUNT_ID`、`PREVIEW_D1_ID` 和 `PREVIEW_SECRETS_FILE`。最后一项必须是当前工作树之外的 JSON 文件绝对路径，仅本人可读，且只含[访问控制文档](access.md)的五个字符串字段，即 `ADMIN_ORIGIN`、`ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`、`OWNER_EMAIL` 和 `CSRF_SECRET`。这些值由部署命令通过 Secret 绑定上传，禁止放入代码、前端变量、截图或日志。账户及数据库 ID 会写入本地构建元数据，不得分享或提交 `.cloudflare/` 目录。

默认不启用 `workers.dev`。只有 `cf-preview` 模式且 `PREVIEW_ENABLE_WORKERS_DEV` 恰好为 `1` 时才允许启用。若本次需要该入口，先核对目标账号和下文的管理路径保护，再在构建与部署所用的同一终端执行 `export PREVIEW_ENABLE_WORKERS_DEV=1`。此时 `ADMIN_ORIGIN` 必须为 `https://colophon-preview.<账号子域名>.workers.dev`，中间仅允许一个 1 至 63 字符的小写字母、数字或短横线标签，首尾不能是短横线。禁止端口、路径或额外别名。脚本只能验证格式，必须自行核对账号与子域名的对应关系。

```sh
npm run cf:preview
```

此步仅构建并校验参数。检查 `.cloudflare/output/v1/` 中的目标与绑定，确保 `workersDev` 与本次选择一致、`previewUrls` 始终为 `false`。再次核对数据库 ID 后，手动执行以下远端写操作，首次迁移前确认库为空，后续变更先备份。禁止加载测试夹具以外的馆藏。

```sh
CLOUDFLARE_ACCOUNT_ID="$PREVIEW_ACCOUNT_ID" npx --no-install cf d1 migrations apply "$PREVIEW_D1_ID"
CLOUDFLARE_ACCOUNT_ID="$PREVIEW_ACCOUNT_ID" npx --no-install cf deploy --mode cf-preview --no-provision --secrets-file "$PREVIEW_SECRETS_FILE"
```

部署后执行 `unset PREVIEW_ENABLE_WORKERS_DEV`，避免后续误用。取消本地变量不会关闭已上线入口。需要关闭时清除变量后重新构建并部署，核对线上状态。始终禁用版本 URL 和额外预览别名。

1. 没有自有域名时，可将单一获准的 [workers.dev 地址](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)作为预览主机。用该主机的完整 HTTPS 来源设置 `ADMIN_ORIGIN`。先为这一主机配置并核对 [Access 管理路径](access.md#启用前)和应用受众，确认按路径保护可用后，再单独启用该地址。若只能配置整站登录，保持入口关闭。
2. 以后切换到自有域名时，先核对新主机的 Worker 路由和管理路径保护。关闭默认地址，更新 `ADMIN_ORIGIN` 并核对 `ACCESS_AUD`，再启用新主机。确认旧地址已失效。
3. 每次部署后复核 D1、R2 绑定和入口状态。构建配置可能重新关闭默认地址，恢复前须再次确认上述条件。用以下两组请求检查访问边界。

- 未登录窗口直接打开 `/`，应看到公开书房。请求未定义的 `/api/public/*` 应得到 JSON 404，两者均不应跳转到登录页。
- 仅 `/admin`、`/api/admin` 及其子路径要求馆主验证。分别检查根路径、尾斜线与多级路径，验证非馆主拒绝、馆主登录与退出。未通过验证的请求在 Access 层可跳转登录或被拒绝，直达应用时应返回 403。

## 回退

异常时先在 Access 禁止访问并关闭所有预览入口，暂停写入。记录失败版本，按[官方回退流程](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)从控制台选择前一个兼容版本。初次部署无旧版本时保持关闭。应用回退不会恢复 D1 和 R2 数据，若架构不兼容则先在独立资源恢复一致快照，核对迁移、对象清单和权限后再接入。
