# 离线备份与隔离恢复

在项目根目录用 Node.js 22.19+、仅馆主可访问的本机加密卷操作。脚本不联网，不改变 Cloudflare 资源。只想用虚构数据演练时执行下方测试即可，测试会创建并清理临时目录，覆盖正常恢复、错误密钥、损坏、混用快照和权限异常。

```sh
node --experimental-strip-types --test tests/db/backup.test.mjs
```

## 取同一时间点的数据

仅在获得目标环境授权后执行本节。核实账号、DB 与 PHOTOS 绑定、已应用的迁移和当前代码版本。暂停所有写入、导入、图片清理和迁移，等在途请求完成。保持桶私有。记录时间、提交号、各业务表和三个公开视图的行数及桶对象数，用于对账。不要记录个人信息、对象键或密钥。

在目标 D1 控制台运行以下只读查询。将唯一结果格中的 JSON 原样保存到下方创建的 `$WORK/source/counts.json`，勿使用导出文件计算源端计数。即使空表也必须有对应的零值。pack 会逐项比对，漏表或行数不一致时拒绝归档。

```sql
SELECT json_object(
  'shelf_slots',(SELECT count(*) FROM shelf_slots),
  'items',(SELECT count(*) FROM items),
  'tags',(SELECT count(*) FROM tags),
  'item_tags',(SELECT count(*) FROM item_tags),
  'ingestion_drafts',(SELECT count(*) FROM ingestion_drafts),
  'item_images',(SELECT count(*) FROM item_images),
  'signatures',(SELECT count(*) FROM signatures),
  'public_items',(SELECT count(*) FROM public_items),
  'public_images',(SELECT count(*) FROM public_images),
  'public_signatures',(SELECT count(*) FROM public_signatures)
) AS counts;
```

准备已授权的 [Wrangler D1 导出工具](https://developers.cloudflare.com/d1/cli-commands/#d1-export) 和使用该桶只读凭证的 [AWS CLI](https://developers.cloudflare.com/r2/examples/aws/aws-cli/)。从受信配置加载账号、凭证、库名 D1_NAME、桶名 R2_BUCKET 和桶对应的 HTTPS S3 端点 R2_ENDPOINT。WORK 设为仓库外新建的私有目录。仅下载本应用独占、键名符合当前应用规范的桶，先核对列表中没有绝对路径、点段、反斜杠或大小写冲突。所有命令须成功，失败时丢弃本次明文副本，重取整套快照。

```sh
set -eu
umask 077
mkdir "$WORK/source"
mkdir "$WORK/source/objects"
wrangler d1 export "$D1_NAME" --remote --no-schema \
  --table shelf_slots --table items --table tags --table item_tags \
  --table ingestion_drafts --table item_images --table signatures \
  --output "$WORK/source/catalog.sql"
aws s3 sync "s3://$R2_BUCKET/" "$WORK/source/objects/" \
  --endpoint-url "$R2_ENDPOINT" --region auto --only-show-errors
```

只接受 UTF-8 数据 INSERT 导出，SQL 上限 64 MiB，当前七张业务表，至少一件藏品。排除平台内部表、迁移记录和建表语句。脚本忽略导出中的外键关闭或延迟指令，在完整迁移结构上延迟验证外键。遇到不支持的格式应保留源数据并核对导出工具版本，勿手改导出绕过检查。若有孤立对象，先查清来源，保留原始下载，在独立工作副本排除已确认无引用的文件，勿删除线上对象。

## 加密与恢复

KEY 指向独立保管介质上的新密钥文件，VAULT 指向离线介质上的新备份目录，均用仓库外绝对路径。由馆主另存一份密钥，丢失后无法恢复。迁移前先在与源库同版本的干净工作树备份，记录 `git rev-parse HEAD` 返回的完整 SHA。迁移以后恢复时，将 BACKUP_SHA 设为该值，执行 `git worktree add --detach "$WORK/replay" "$BACKUP_SHA"`，在该独立工作树中运行下方 restore，确保脚本、WebP 校验和迁移都与备份时一致。

首次生成密钥，以后复用时跳过 keygen。不要把密钥与密文一起存放。

```sh
node --experimental-strip-types scripts/backup.mjs keygen "$KEY"
node --experimental-strip-types scripts/backup.mjs pack "$KEY" "$WORK/source" "$VAULT"
node --experimental-strip-types scripts/backup.mjs restore "$KEY" "$VAULT" "$WORK/drill"
```

- 脚本拒绝覆盖已有目标。密钥为 32 字节，权限 0600。SQL、对象和清单分别用 AES-256-GCM 加密，清单包含迁移摘要、SQL 和逐对象 SHA-256、长度及行数。文件数量和大小仍可见。恢复须使用相同版本的代码和迁移，离线保留对应 Git 版本及整套密文目录。
- 原图和缩略图必须同属一个上传目录，书架照片也要逐一匹配。拒绝链接、缺失、多余、重复引用及不符合上传 WebP 格式和尺寸限制的对象。WebP 检查沿用上传规则，未完整解码。源库没有照片内容摘要，无法识别取数前已换成另一张合规图片的情况。
- 恢复目录含明文 catalog.sql、本地 catalog.sqlite 和 objects/。仅在命令成功退出后使用。比对两次输出与停写时记录的各表、公开视图和对象计数，核对私密条目不可见，抽查签名、书架、原图和缩略图。脚本拒绝带有无法在公开视图中生效的授权记录。计数异常或任一校验失败时保留上一份可用备份，维持停写并调查。导出前缺失的数据无法由校验自动补回。
- 验收通过后记录时间、版本、校验结果和耗时，恢复写入。卸载并隔离保管备份及密钥，清理加密工作卷上的明文和中断残留。迁移前和重要变更后重新备份，定期从离线介质复演。真实灾备切换还需另行授权，在新建隔离库与私有桶中验证应用、Access 和访客权限后再切换绑定。演练不触碰现有库或桶。
