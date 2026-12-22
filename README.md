# Colophon 藏印

个人实体藏品云书房，用于手机查重、版本管理、亲签归档和选择性展示。

馆主可在 `/admin` 登记书籍、记录签名人、切换收藏状态及管理同版复本。公开馆藏为空时展示书房插画。管理页需通过 Cloudflare Access 验证，未配置时保持关闭。

[协作与提交规范](CONTRIBUTING.md) · [手机预览](docs/previews/empty-mobile.png) · [馆主访问与测试](docs/access.md)

## 本地运行

请使用 Node.js 22.19 以上的 22.x LTS 版本和 npm，在 worktree 根目录运行。无需云端凭证，开发与测试仅使用虚构数据。

```sh
npm ci --ignore-scripts
npm run dev
```

根据终端输出打开本地地址。开发与预览模式同源提供 `GET /api/health`，正常返回 `{"status":"ok"}`。未知 API 返回 JSON 404，管理页面和接口返回 403。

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
