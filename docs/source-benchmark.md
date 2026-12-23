# M4 书目源评测

2026-12-23 在开发机以五个公开 ISBN 逐条请求 Open Library，全部超时。**没有可计算命中率的有效响应。** 扫码、馆内查重和手填应独立可用。只在馆主明确点击并知悉 ISBN 将发往 Open Library 后尝试查询。上线前在目标网络复测，确认实际响应和对应版本，尤其注意简繁版本及套装。

## 来源筛选

| 来源 | 约束及判断 |
| --- | --- |
| [Open Library Books API](https://openlibrary.org/dev/docs/api/books) | 可免密钥查单本。按[使用指南](https://openlibrary.org/developers/api)，仅供低频人工查询，匿名上限每秒一次，常规频繁使用须另行提供应用名与联系信息。避免批量抓取，勿将馆主邮箱用作联系方式。[许可说明](https://openlibrary.org/developers/licensing)中 Internet Archive 不主张新增权利，第三方素材仍需独立判断。只取书名、作者、出版社、出版年，标来源，舍弃书影、简介、链接及原始响应。 |
| [Google Books](https://developers.google.com/books/docs/v1/using#auth) | 公开请求也需要 API key 或 OAuth 标识，本轮无凭据，未调用。 |
| [openBD](https://openbd.jp/terms/) | 限图书推广、介绍用途，限制任意修改，需配合更新及撤下。私人可编辑编目不宜默认使用，未调用。 |

## 复测

从仓库根目录运行 `node --experimental-strip-types scripts/source-benchmark.mjs --check` 可离线检查所有样本。下表 5 个 ISBN 均通过 ISBN-13 前缀与校验位检查。

联网复测时手动运行 `node --experimental-strip-types scripts/source-benchmark.mjs`。脚本只读取固定样本，逐条调用同一 HTTPS 端点，每次最多 5 秒，间隔至少 1.1 秒，禁止重定向和重试，403 或 429 后终止。无需环境变量、馆藏库或密钥，不接入 CI。

| 样本 | ISBN-13 | 结果 | 耗时（毫秒） |
| --- | --- | --- | ---: |
| 大陆《三体》 | 9787536692930 | TimeoutError | 5001 |
| 台湾《三體》 | 9789862626146 | TimeoutError | 5002 |
| 香港《香港史新編》增訂版、全二冊 | 9789620438851 | TimeoutError | 5002 |
| 日文 ONE PIECE 第 1 卷 | 9784088725093 | TimeoutError | 5001 |
| 英文 Slow Reading（官方示例） | 9780980200447 | TimeoutError | 5001 |

记录地区、ISBN、状态和耗时。只有返回键与查询一致、返回的 ISBN 非空且全部校验通过并等价、书名非空才记为 hit。人工核对输出的四项书目信息，另记错误及缺项。missing 为无条目，ambiguous 为无法确定版本，untitled 为无书名。命中率以这四类有效响应为分母；网络异常与 HTTP 错误单列。每区仅一例，不能外推整体覆盖率。
