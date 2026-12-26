# 匹配封面

书籍、黑胶和 CD 可在「扫码 → 核对后添加」或已有藏品的「管理图片 → 封面」展开「匹配封面」。已有封面时不提供覆盖操作。无条码的线索照片仍走原有流程。

1. **先看自己的收藏。** 自动列出同码、同介质且有图片的藏品。点击某件才读取其封面。只复制封面图和系统生成的来源，不复制私人备注或公开授权。有图的藏品也可能只有侧脊或实拍。
2. **按需联网。** 点击「联网查找开放封面」才提交规范化商品码与介质。服务端向 [Wikidata](https://www.wikidata.org/wiki/Wikidata:SPARQL_query_service) 查版本，用文件名向 [Wikimedia Commons](https://www.mediawiki.org/wiki/API:Imageinfo) 查图片与许可。书名、笔记、私人图片、位置及购买信息均不会发给外站。
3. **看图核对后确认。** 请核对版本、图面和使用权限。扫码时选中的图片仅在当前表单内存中，切换介质或改码会取消选用。保存收藏成功后才上传封面。图片未确认时请到「管理图片」核对，无需重复添加收藏。已有收藏在「管理图片」确认后直接保存。
4. **单独决定是否公开。** 新图片一律私密，公开藏品也一样。现有上传流程将原图重新编码为长边不超过 1000 像素的 WebP，另存缩略图。来源记录在私密图片说明里，与手填说明一起保存。外站来源可回到文件页，同码复制保留原来源。手动替换图片会清除自动来源。无需数据库迁移。

## 匹配条件与局限

- 书籍比对 ISBN-10 或 ISBN-13，唱片比对 UPC-A 或 EAN-13 并要求介质相符。仅采纳唯一匹配的图像。Wikidata 的条目图片也可能是内页或实物图，无法保证就是封面。
- 仅接收 [Commons 元数据](https://www.mediawiki.org/wiki/Extension:CommonsMetadata) 标明 CC0 或公有领域、无需署名、无附加限制的 JPEG 或 PNG。限指定 Wikimedia 图域与文件路径，禁止重定向，校验 MIME 与文件签名，下载上限 3 MiB。许可信息不全或多结果时不自动选图。请以[文件页说明](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia)为准。
- 商业发行的唱片与新书未必有可复用的开放封面。未命中时可点「原站核对」或自行上传已获许可的实拍。点击原站链接将直接访问相应站点。未把 [Open Library](https://openlibrary.org/dev/docs/api/covers)、[Google Books](https://developers.google.com/books/terms)、Discogs、[Cover Art Archive](https://musicbrainz.org/doc/Cover_Art_Archive) 的检索结果当作自动转载授权。

## 验收

服务端测试见 `tests/cover-lookup.test.ts`，移动端交互和私密上传见 `tests/browser/cover-lookup.test.mjs`。下图为 390 像素宽的合成测试页面，封面和来源均为模拟数据。

![手机端匹配封面核对](previews/cover-lookup-390.png)
