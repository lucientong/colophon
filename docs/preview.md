# 预览环境

本项目用 [Cloudflare CLI 和 Vite 插件](https://developers.cloudflare.com/cf/projects/) 将 Hono 与静态站点打成同一份 Worker 构建产物。常规 `npm run dev` 和 `npm run build` 只使用本地前端流程。静态构建使用显式 `web` 模式。请勿直接运行裸 `cf build`、`cf deploy` 或复用旧产物。以下命令只针对本地和预览环境，不包含生产配置。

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

## 自动部署隔离预览

[Deploy preview](../.github/workflows/preview.yml) 仅允许受保护的 `master` 推送和在该分支手动触发。若推送只改动根目录 Markdown、`docs/` 或独立评测脚本 `scripts/source-benchmark.mjs`，则跳过发布。先复用 Application checks，成功后在独立运行器串行发布。PR 只做检查。

- 在 GitHub Environment `colophon-preview` 限定只允许 `master` 分支部署，禁止标签和 PR 引用。只在该环境配置三个 secret，即 `CLOUDFLARE_ACCOUNT_ID`、`PREVIEW_D1_ID` 和 `CLOUDFLARE_API_TOKEN`。令牌仅在上传步骤注入，限定预览账号与发布所需权限，不授予 Access、DNS 或账户管理权限。
- 构建将账号映射为 `PREVIEW_ACCOUNT_ID`，指定 `PREVIEW_KEEP_SECRETS=1`。这要求既有 Worker 已配置五项访问控制密钥和`GOOGLE_BOOKS_API`、`GEMINI_API_KEY` 两个加密密钥，禁止同时传入密钥文件或入口开关。检查产物后执行项目锁定版本的 `cf deploy --prebuilt --no-provision`，以提交 SHA 记录版本。GitHub 无需保存馆主资料和 Access 配置，不上传构建归档，不重建自定义域名，不执行远端迁移。
- 发布前复查远端 `master`。若排队期间有新提交，旧任务会失败。确认新任务已成功，若后续仅改文档或需要重试，在 Actions 中选择 **Deploy preview → Run workflow → master**。迁移拦截、验收与回退见[发布手册](release-runbook.md)。

## 手动部署隔离预览

仅在初始化、轮换密钥或应急时使用。先暂停 Deploy preview 并确认没有在途发布，完成后核对分支和线上版本再恢复自动发布。

[藏印书房](https://colophon-preview.dkbirdo.com) 的自定义域名由 Cloudflare 控制台管理，指向既有 Worker `colophon-preview`。部署前核对目标账号、域名和[管理路径保护](access.md#启用前)。沿用原 D1 与私有 R2 桶，切换域名无需迁移数据、创建资源或开放桶地址。

设置 `PREVIEW_ACCOUNT_ID`、`PREVIEW_D1_ID` 和 `PREVIEW_SECRETS_FILE`。最后一项必须是当前工作树之外的 JSON 文件绝对路径，仅本人可读，必须包含[访问控制文档](access.md)的五个字符串字段，即 `ADMIN_ORIGIN`、`ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`、`OWNER_EMAIL` 和 `CSRF_SECRET`。可额外包含 `GOOGLE_BOOKS_API`、`GEMINI_API_KEY`，启用 Discogs 时还可包含 `DISCOGS_TOKEN`。首次部署时一并提供，若只轮换访问控制密钥，应先核对既有 Worker 的全部查码密钥绑定，发布后再次验证。不得将 API 密钥放入 GitHub 变量。上述文件中的值由部署命令通过 Secret 绑定上传，禁止放入代码、前端变量、截图或日志。账户及数据库 ID 会写入本地构建元数据，不得分享或提交 `.cloudflare/` 目录。

将 `ADMIN_ORIGIN` 设为 `https://colophon-preview.dkbirdo.com`，使用预览专属 Access 应用、馆主策略和受众。构建与部署使用同一终端，先清除旧的入口开关，防止重新启用 `workers.dev`。

```sh
unset PREVIEW_ENABLE_WORKERS_DEV PREVIEW_KEEP_SECRETS
npm run cf:preview
```

此步仅构建并校验参数。检查 `.cloudflare/output/v1/` 中的目标与绑定，确保 `workersDev` 和 `previewUrls` 均为 `false`。仅在有待应用的数据库迁移时执行第一条命令，先核对目标库并备份。第二条命令部署 Worker。禁止加载测试夹具以外的馆藏。

```sh
CLOUDFLARE_ACCOUNT_ID="$PREVIEW_ACCOUNT_ID" npx --no-install cf d1 migrations apply "$PREVIEW_D1_ID"
CLOUDFLARE_ACCOUNT_ID="$PREVIEW_ACCOUNT_ID" npx --no-install cf deploy --mode cf-preview --no-provision --secrets-file "$PREVIEW_SECRETS_FILE"
```

部署后在控制台复核自定义域名、D1 和 R2 绑定。确认旧 `workers.dev` 地址、版本 URL 和额外预览别名均已关闭，直接访问旧地址不能加载书房。用新域名检查以下访问边界。

- 未登录窗口直接打开 `/`，应看到公开书房。请求未定义的 `/api/public/*` 应得到 JSON 404，两者均不应跳转到登录页。
- 仅 `/admin`、`/api/admin` 及其子路径要求馆主验证。分别检查根路径、尾斜线与多级路径，验证非馆主拒绝、馆主登录与退出。未通过验证的请求在 Access 层可跳转登录或被拒绝，直达应用时应返回 403。

## 回退

异常时先在 Access 禁止访问并关闭所有预览入口，暂停写入。记录失败版本，按[官方回退流程](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)从控制台选择前一个兼容版本。恢复入口前重新核对自定义域名、`ADMIN_ORIGIN` 和新旧主机的 Access 规则，仅恢复新域名并复测上述路径。没有兼容版本时保持关闭，勿临时启用 `workers.dev` 或版本 URL。应用回退不会恢复 D1 和 R2 数据，若架构不兼容则先在独立资源恢复一致快照，核对迁移、对象清单和权限后再接入。


### 可选的 Discogs 查版

在现有 Worker 配好 `DISCOGS_TOKEN` 加密密钥后，设置 GitHub 仓库变量 `PREVIEW_DISCOGS` 为 `1` 并重新发布。变量只存开关。手动构建与检查也应传入相同开关。未配置时保留手动查版链接。发布后检查管理端多源查黑胶的服务列表。费用上限与自动充值在 Google 账单管理中单独核对，应用内节流不提供账户级限额。
