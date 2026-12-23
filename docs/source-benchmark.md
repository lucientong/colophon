# M6.1 条码数据源评测

从仓库根目录运行离线自检。省略参数与 `--check` 效果相同。自检用内存构造响应，验证固定样本的校验位、ISBN 等价码、UPC 补零、版本冲突、载体不符、空结果、错误响应、超时与按源停查。通过自检只能说明判定逻辑符合预期。

```sh
node --experimental-strip-types scripts/source-benchmark.mjs --check
```

在待评估的网络中手动复测时使用下列命令。请单次串行运行，避免与同一出口的其他查询并发。记录日期、Node 版本和网络环境类别，保留标准输出以便复核。

```sh
node --experimental-strip-types scripts/source-benchmark.mjs --online
```

脚本先自检，再向 Open Library 和 MusicBrainz 发送下表的固定公开条码，最多分别 5 次、3 次。每次请求最多 5 秒，同源上一次结束后至少等待 1.1 秒。禁止重定向和重试，HTTP 401、403、429 或 503 后停止该源剩余请求。User-Agent 标明应用、版本与公开项目主页。脚本不读取馆藏、凭据或环境配置，不输出原始响应、封面、简介或错误正文。此评测独立于应用，未接入扫码流程或持续集成。

## M6.1 首轮实测

2026-12-23 在开发机使用 Node v22.23.2 串行运行。8 个公开条码中，只有一条收到可核对的资料。维持馆内查重优先，暂不选定默认外部来源。网络超时和服务端错误均应允许稍后再查。

| 来源 | 发出请求 | 实测结果 |
| --- | ---: | --- |
| Open Library | 5 | 五本书按下表顺序分别在 5001、5003、5002、5001、5001 毫秒超时。独立 IPv4 连接检查在 6 秒内未能建立 TCP 连接，无法判断书目覆盖。 |
| MusicBrainz | 3 | 日本样本在 3176 毫秒返回唯一同码结果。欧洲样本在 5003 毫秒超时。多地区样本在 188 毫秒返回 HTTP 503，停止查询。 |
| Google Books | 0 | 未配置查询身份，只验证离线解析。 |

人工核对日本样本的[发行记录](https://musicbrainz.org/release/473a3b32-58e4-4fe5-91dd-473ce25f0f49)，标题、艺人、日本、1999 年和双黑胶与预期相符。仅凭这些字段仍需核实具体压制版。唯一有效响应无法代表不同市场的覆盖率。在目标网络分区扩样后，再评估多源接入与限额。不得把开发机超时当作线上服务结论。

## 样本与历史记录

图书两源共用 M4 的五条 ISBN。下表数据来自 **2026-12-23 开发机的 Open Library 历史测试**。五次均超时，有效响应为零，无法计算命中率。

| 样本 | ISBN-13 | M4 结果 | 毫秒 |
| --- | --- | --- | ---: |
| 大陆《三体》 | 9787536692930 | TimeoutError | 5001 |
| 台湾《三體》 | 9789862626146 | TimeoutError | 5002 |
| 香港《香港史新編》增訂版、全二冊 | 9789620438851 | TimeoutError | 5002 |
| 日文 ONE PIECE 第 1 卷 | 9784088725093 | TimeoutError | 5001 |
| 英文 Slow Reading（官方示例） | 9780980200447 | TimeoutError | 5001 |

唱片选自 MusicBrainz 公开发行条目。表内版本供人工核对，不用标题反查或补齐结果。

| 样本与出处 | 条码 | 参考发行 |
| --- | --- | --- |
| [宇多田ヒカル · First Love](https://musicbrainz.org/release-group/c60fcd45-9420-30aa-98e5-2bffb894021a) | 4988006160590 | 日本 1999，双黑胶，TOJT-24141-2 |
| [The Beatles · Abbey Road](https://musicbrainz.org/release/7a2075a2-ab80-4225-b20d-63b6b9c6a20d) | 602577915123 | 欧洲 2019，12 英寸黑胶 |
| [Daft Punk · Random Access Memories](https://musicbrainz.org/release/4867ceba-ffe7-40c0-a093-45be6c03c655) | 888837168618 | 多地区 2013，双 12 英寸黑胶 |

## 数据源与限制

- [Open Library Books API](https://openlibrary.org/dev/docs/api/books) 按 ISBN 请求单本书。遵循[低频使用指南](https://openlibrary.org/developers/api)，按匿名上限每秒一次控制。使用第三方素材前另核对[许可说明](https://openlibrary.org/developers/licensing)。
- [Google Books](https://developers.google.com/books/docs/v1/using#auth) 公开卷查询也要求 API key 或 OAuth。脚本只离线验证 `q=isbn:…` 对应的卷列表解析。在线模式逐例列出 `unavailable / identification_required`，不发匿名请求，暂时没有可以和 Open Library 比较的实测覆盖率。
- [MusicBrainz Release Search](https://musicbrainz.org/doc/MusicBrainz_API/Search#Release) 按原始 `barcode` 查询发行版，取第一页最多五条。遵循[限流和应用标识要求](https://musicbrainz.org/doc/MusicBrainz_API/Rate_Limiting)，每个出口 IP 每秒最多一次。
- [openBD](https://openbd.jp/terms/) 有用途、修改、更新与撤下限制，沿用 M4 决定，不纳入本次复测。

## 读报告

每个来源输出一行 JSON。逐例记录地区、查询码、状态、耗时 `ms`（不含间隔，未发送为 `null`）。有效响应记录总条数 `count` 和候选 `rows`，包含码是否相符、标题、作者或艺人、出版社或厂牌、日期。唱片另列载体、国家及发行 ID。空串和空数组代表缺项。

| 状态 | 判定 |
| --- | --- |
| exact | 仅一条，标题非空且同码。书目需有 ISBN，所有返回的 ISBN 均通过校验且等价，Open Library 的响应键也须匹配。唱片允许 UPC-A 与补零 EAN-13 等价，且需明确列出黑胶载体。 |
| candidate | 单条，但缺标题、缺码、码冲突或无法确认黑胶载体。 |
| multiple | 总条数大于一，包括同码多版和未展示的后续页。即使首条同码也须人工核对。 |
| missing | 来源明确返回空结果。 |
| timeout | 请求或读取响应超时。 |
| unavailable | 网络异常、非 200、响应格式错误、缺少标识或因该源停查而跳过。 |

`exactRate` 为 exact 数除以前四类总数 `validResponses`，分母为零时返回 `null`。另看 `totals` 中的超时与不可用数量。逐项核对简繁版本、套装、出版年和唱片压制版，单独记录错版与缺项。样本很少，且唱片特意选择已有公开条目的版本，结果不能外推到馆藏覆盖率。扫码、馆内查重与手填应始终独立可用。
