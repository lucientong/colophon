# Colophon 藏印

个人实体藏品云书房，用于手机查重、版本管理、亲签归档和选择性展示。

当前处于 M0 项目初始化阶段。业务应用、数据库和云端部署尚未交付。

[协作与提交规范](CONTRIBUTING.md)

## 本地检查

在开发分支的 worktree 根目录运行。需要 Git 和 Bash，无需云端凭证。

```sh
bash scripts/test-workflow.sh
bash scripts/check-workflow.sh
```

第二条命令默认检查当前分支相对于 `origin/master` 的提交和差异。开发与测试仅使用虚构数据。
