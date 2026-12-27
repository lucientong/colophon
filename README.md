# Colophon 藏印

个人实体藏品云书房，用于手机查重、版本管理、亲签归档和选择性展示。

馆主可在 `/admin` 登记书籍、记录签名人、切换收藏状态及管理同版复本。访客在 `/` 默认进入书房。空架展示藏书票，公开 1 至 5 本时可在桌上左右滑动选书，超过 5 本时可从胡桃木书墙上选书。点按主书或书脊查看版本。切换到目录会保留当前选书和筛选条件，浏览器仅记住视图偏好。管理页需通过 Cloudflare Access 验证，未配置时保持关闭。

[协作与提交规范](CONTRIBUTING.md) · [手机预览](docs/previews/empty-mobile.png) · [馆主访问与测试](docs/access.md)

## 展示书籍

访客无需登录即可浏览[公开书架](docs/previews/public-mobile.png)，按书目搜索，或只看馆主授权展示的亲签。新书默认私密。馆主可先核对[公开预览](docs/previews/publish-mobile.png)，单独决定是否展示签名人，也能将公开书籍转回私密。详见[发布与撤回验收](docs/access.md#公开一本书)。

## 唱片和积木

选择「添加收藏」→「唱片」，可在黑胶与 [CD](docs/previews/cd-390.png) 间切换。搜专辑名可[对照不同介质](docs/previews/mixed-catalog-390.png)，在管理端可按介质筛选。切换介质后请核对条码和发行版。

选择「拼装模型 / 积木」→「乐高 / 积木」，可记录品牌、主题系列、套装编号和颗粒数，按条码或套装编号查重。积木与塑料模型共用拼装进度和堆积统计。公开前可预览[套装铭牌](docs/previews/blocks-390.png)，进度与工艺仅自己可见。

## 手机查重

在馆主端打开[连续扫码](docs/scan-lookup.md)，默认查重后自动联网查资料，可选只查收藏。书籍可切换整份书目，已上传的[照片可改作封面、书脊或扉页](docs/previews/book-photo-roles.png)。支持盲盒图鉴、重复款计数、唱片艺人名称偏好、Discogs 发行版与盘号核对，以及日版 LP 商品文字补全。

启用 Gemini 后，扫描页和手动登记页提供「没条码？输线索/拍照查」。可只查型号或简短描述，也可确认后附一张压缩图。存为私密封面需要独立勾选。

在我的书房输入 ISBN、书名、别名、作者或签名人。等价的 ISBN-10 和 ISBN-13 会一起列在最前，其他版本另列。每一本复本单独计数，点“标为已拥有”后核对版本并保存即可更新原记录。见[手机查重示例（虚构数据）](docs/previews/search-mobile.png)。

查重使用当前会话内的私密索引，搜索词不会传给服务器。保存或删除后自动重新读取。断网或加载失败时无法判断是否已收藏，恢复连接后请核对结果。

## 本地运行

请使用 Node.js 22.19 以上的 22.x LTS 版本和 npm，在 worktree 根目录运行。无需云端凭证，开发与测试仅使用虚构数据。

```sh
npm ci --ignore-scripts
npm run cf:migrate
npm run cf:dev
```

根据终端输出打开本地地址。本地 Worker 使用模拟 D1，不访问线上数据。普通 `npm run dev` 与 `npm run preview` 未连接 D1，公开书目接口会返回 503。各模式同源提供 `GET /api/health`，正常返回 `{"status":"ok"}`。未知 API 返回 JSON 404，管理页面和接口返回 403。

## 整理与保存

馆主在添加或编辑时可用顿号或逗号分隔标签。点击目录中任一标签就能查看对应清单，也可用「全部标签」多选，按「任一标签」扩大范围，或按「同时包含」取交集。可与书籍、作者搜索、地区和收藏状态组合。[手机示例](docs/previews/tags-390.png)

[扫码批次、暂存和重试](docs/scan-batches.md) · [匹配封面](docs/cover-lookup.md) · [私密购入记录和导出](docs/owner-data.md) · [Mac 每日备份](docs/daily-backup.md)

手机浏览器可将书房添加至主屏幕。离线仅显示重连提示，不能浏览馆藏、查询或排队写入。书房的 Service Worker 仅缓存印章图标。

## 本地试迁预览

在仓库根目录用 [20 条虚构记录](tests/fixtures/import/records.json) 和 [列映射](tests/fixtures/import/map.json) 试跑。默认只读，报告写到标准输出。加 `--rehearse` 才在仓库外创建专用 SQLite 文件，所有藏品均为私密。工具不连接 D1 或 R2，不修改输入文件。

```sh
SAMPLE=tests/fixtures/import
node --experimental-strip-types scripts/import-preview.mjs "$SAMPLE/records.json" "$SAMPLE/map.json"

WORK=$(mktemp -d)
for pass in 1 2; do
  node --experimental-strip-types scripts/import-preview.mjs "$SAMPLE/records.json" "$SAMPLE/map.json" \
    --rehearse "$WORK/catalog.preview.sqlite"
done
```

首次演练应见 `inserted: 20`，第二次应为 0，`duplicates` 列出 20 条。样例有 20 条缺图和 1 个未映射字段。演练仅写入新的 `*.preview.sqlite` 绝对路径或同版本工具创建、结构匹配的专用库。已有普通库、链接和带日志文件的库会被拒绝。演练库含明文，保存在独立临时目录，用完核对路径后清理。不要用业务库演练，未经确认不得导入真实馆藏。

### 调整输入和映射

两个文件都用 UTF-8 JSON。记录文件是非空对象数组，每行代表一件实物。按导出格式复制映射文件并修改以下内容。

- `source` 是同一数据源共用的稳定名称。`fields` 从目标字段映射到记录中的顶层列名。必填 `old_id`、`title`、`media_type`。`media` 可将旧类别翻译成 `book`、`vinyl`、`game`、`figure`、`model_kit`、`gacha` 或 `other`。
- 可选文本字段包括 `original_title`、`creator`、`publisher_or_label`、`region`、`language`、`identifier_value`、`edition_note`、`shelf_location`、`notes`。条码用字符串保留前导零。`release_year` 为 1 至 9999 的整数。导入演练的 `status` 仅接受 `owned`（默认）、`preorder` 或 `wishlist`，借出、转售和赠出需在[馆主端](docs/access.md#借出与曾拥有)登记。`metadata` 为对应类别的[属性对象](src/shared/media.ts)，拼装进度和工艺只用于已入库模型。
- `images` 是相对于记录文件所在目录的路径数组。仅检查非空普通文件是否存在，不读取图片内容。未列照片、缺失文件、链接、网址和越界路径均计入 `missingImages`。`filesFound` 只统计找到的引用次数，`imagesImported` 始终为 0。不会上传、复制或创建图片记录。
- `source_ref` 根据来源和旧 ID 的二元数组计算 SHA-256 摘要。旧 ID 使用非空字符串或安全整数，去掉两端空白，整数 1 与字符串 "1" 视为同一 ID。条码相同、旧 ID 不同的复本独立保留。

### 核对报告

记录和图片序号从 1 开始。`mapping` 列出配置，`absentColumns` 提醒整批都没出现的来源列，`unmappedFields` 列出未写入的字段名。缺图和映射警告不阻止演练。先核查这些警告，尤其是拼写错误。报告不含藏品值和路径，列名仍可能敏感。

`candidates` 是候选新增数，`inserted` 是实际写入数。按来源和旧 ID 比对批内记录，演练时也比对专用库。相同内容记入 `duplicates` 并跳过。规范化后的映射内容或图片路径列表有变化记入 `conflicts`。`invalid` 标出每条记录首个非法字段。冲突或非法记录会阻止整批写入并返回退出码 2，输入格式、配置或目标库错误返回 1。修正映射后请使用新的演练目录重新核对。

## 验证与构建

```sh
bash scripts/test-workflow.sh
bash scripts/check-workflow.sh
npm run lint
npm test
npm run build
BROWSER_CHANNEL=chrome npm run test:browser
npm run preview
```

提交规范检查默认比较当前分支与 `origin/master`。构建会先执行 `npm run typecheck`，再将前端输出至 `dist/`。Hono 入口为 `src/server/app.ts`，生产环境需要额外配置服务端路由。

浏览器检查使用已安装的 Chrome，从 `dist/` 加载本机页面并拦截请求返回虚构数据。已安装与 Playwright 匹配的 Chromium 时也可直接执行 `npm run test:browser`。

[双环境发布与回退手册](docs/release-runbook.md) · [Cloudflare 本地验收与部署命令](docs/preview.md) · [离线备份与隔离恢复](docs/backup.md)
