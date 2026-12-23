# Colophon 藏印

个人实体藏品云书房，用于手机查重、版本管理、亲签归档和选择性展示。

馆主可在 `/admin` 登记书籍、记录签名人、切换收藏状态及管理同版复本。访客在 `/` 默认进入书房。空架展示藏书票，公开 1 至 5 本时可在桌上左右滑动选书，超过 5 本时可从胡桃木书墙上选书。点按主书或书脊查看版本。切换到目录会保留当前选书和筛选条件，浏览器仅记住视图偏好。管理页需通过 Cloudflare Access 验证，未配置时保持关闭。

[协作与提交规范](CONTRIBUTING.md) · [手机预览](docs/previews/empty-mobile.png) · [馆主访问与测试](docs/access.md)

## 展示书籍

访客无需登录即可浏览[公开书架](docs/previews/public-mobile.png)，按书目搜索，或只看馆主授权展示的亲签。新书默认私密。馆主可先核对[公开预览](docs/previews/publish-mobile.png)，单独决定是否展示签名人，也能将公开书籍转回私密。详见[发布与撤回验收](docs/access.md#公开一本书)。

## 手机查重

在馆主书房输入 ISBN、书名、别名、作者或签名人。等价的 ISBN-10 和 ISBN-13 会一起列在最前，其他版本另列。每一本复本单独计数，点“转入库”后核对版本并保存即可更新原记录。见[手机查重示例（虚构数据）](docs/previews/search-mobile.png)。

查重使用当前会话内的私密索引，搜索词不会传给服务器。保存或删除后自动重新读取。断网或加载失败时无法判断是否已收藏，恢复连接后请核对结果。

## 本地运行

请使用 Node.js 22.19 以上的 22.x LTS 版本和 npm，在 worktree 根目录运行。无需云端凭证，开发与测试仅使用虚构数据。

```sh
npm ci --ignore-scripts
npm run cf:migrate
npm run cf:dev
```

根据终端输出打开本地地址。本地 Worker 使用模拟 D1，不访问线上数据。普通 `npm run dev` 与 `npm run preview` 未连接 D1，公开书目接口会返回 503。各模式同源提供 `GET /api/health`，正常返回 `{"status":"ok"}`。未知 API 返回 JSON 404，管理页面和接口返回 403。

## 验证与构建

```sh
bash scripts/test-workflow.sh
bash scripts/check-workflow.sh
npm run lint
npm test
npm run build
npm run preview
```

提交规范检查默认比较当前分支与 `origin/master`。构建会先执行 `npm run typecheck`，再将前端输出至 `dist/`。Hono 入口为 `src/server/app.ts`，生产环境需要额外配置服务端路由。

[Cloudflare 本地验收、预览部署与回退](docs/preview.md)

[离线备份与隔离恢复](docs/backup.md)
