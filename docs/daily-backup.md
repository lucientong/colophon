# 馆主 Mac 每日加密备份

使用 Node.js 22.19+、已完成 OAuth 登录的项目版本 cf 和馆主专用加密卷。任务只执行 D1 查询与 R2 读取。自动备份不会更改云端数据。

## 本机配置

保留与线上迁移匹配的 `scripts/backup.mjs`、`scripts/daily-backup.mjs`、`migrations/` 和 `src/server/webp.ts` 及其相对位置。把配置、密钥和备份放在该运行目录和 Git 仓库之外。请为每个数据库使用独立目录。外部 `config.json` 建议权限 0600，按实际情况替换全部示例值。

```json
{
  "accountId": "00000000000000000000000000000000",
  "databaseId": "00000000-0000-4000-8000-000000000000",
  "bucket": "example-private-photos",
  "root": "/Volumes/Backup/Colophon",
  "keyFile": "/Users/owner/.config/colophon/backup.key",
  "cf": "/Users/owner/Tools/colophon/node_modules/.bin/cf"
}
```

`root` 是权限 0700 的私有目录。密钥为该目录以外的 32 字节独立文件，权限 0600，不能是链接。只在首次创建时运行 [keygen](backup.md)。单独离线保管密钥和对应版本的脚本与迁移。勿将 API Token、密钥内容写入配置或日志。

```sh
node --experimental-strip-types scripts/daily-backup.mjs /absolute/path/config.json
node --experimental-strip-types scripts/daily-backup.mjs /absolute/path/config.json --force
```

可由同一用户的 launchd 每小时串行调用第一条命令。按本机自然日判断，当日已有完成目录则输出 `skipped`，无需联网。第二条可强制追加新快照。成功时输出目录名 `YYYY-MM-DD-xxxxxxxxxxxx`，可作为[隔离恢复](backup.md)的输入目录。任务不会覆盖、轮转或删除历史快照，需定期检查空间与最新成功日期。机器整天离线时不会回补缺失日期。

## 校验与故障处理

- 逐表按 rowid 分页读取七张业务表，含待整理草稿及私密数据。保留行的先后顺序，不保留 rowid 空洞。两次读取之间仅下载被藏品或格位引用的原图与缩略图。空馆可备份。
- 两遍数据和七张表、三个公开视图的计数必须一致。按同版本迁移校验，执行加密、隔离恢复及比对后才将密文目录原子改名发布。两遍读取无法提供跨服务事务保证，迁移前仍请暂停编辑另做[离线备份](backup.md)。单次数据 SQL 上限 64 MiB。
- 失败返回非零状态，只显示阶段。先检查目录和密钥权限、磁盘空间、OAuth 会话、网络与迁移版本。复核时发生变更会取消本次发布，等待下次补跑。缺图时检查源数据，勿修改已有密文。工作目录 `.staging-*` 含明文，正常成功或失败均自动清理。断电或强制终止后须先确认无任务运行再清理残留。
- 合成数据测试使用模拟命令行，无需真实凭据。运行 `node --experimental-strip-types --test tests/db/backup.test.mjs tests/db/daily-backup.test.mjs`。
