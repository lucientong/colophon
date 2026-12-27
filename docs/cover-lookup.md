# 匹配封面与拍照校正

书籍、黑胶和 CD 有有效条码时，可在「扫码 → 核对后添加」或已有藏品的「管理图片 → 封面」展开「匹配封面 · 拍照校正」。已有封面时不提供覆盖操作。

## 实拍或选图

1. 点「拍照或选图 · 四角校正」，选择自己有权使用的图片。支持 JPEG、PNG、WebP，以及设备能解码的 HEIC、HEIF，文件上限 24 MiB。拍照入口取决于系统的文件选择器。
2. 拖动四个圆点，对齐书封四角。也可以让圆点获得焦点后用方向键微调，按住 Shift 加大步长。若四角交叉或选区过小，请重置后再试。图片已裁好时直接预览即可。
3. 点「预览校正结果」查看裁剪和透视校正后的封面。需要时可旋转 90° 或返回修改。程序用对边中较长的一条估计宽和高，倾斜过大或书面弯曲时可能失真，建议尽量正对封面拍摄。
4. 确认后选用私密封面。照片在本机处理，不发给外部查图服务。扫码新增时，先在当前表单保留选图，保存收藏成功后才上传。切换介质或改码会取消选用。已有收藏在「管理图片」确认后直接上传。上传结果不明时请先核对「管理图片」，避免重复添加。

## 按需查找

- **同码收藏。** 自动列出同码、同介质且有图的其他藏品。点击后只读取其封面。复制保留系统生成的来源，不复制私人备注或公开授权。有图的藏品也可能只有侧脊或实拍。
- **查同版书封。** 仅点击按钮后，服务端把规范化 ISBN 发给 [Open Library Books API](https://openlibrary.org/dev/docs/api/books)。返回的 ISBN-10、ISBN-13 须至少有一项，且全部与所查版本一致。仅接受指定域名和路径中的正整数封面 ID。浏览器按 [Covers API 指引](https://openlibrary.org/dev/docs/api/covers) 直接加载原站缩图，不传页面来源。使用 `?default=false` 排除默认空图，另过滤短边不足 64 像素的图片。缩图只用于核对，应用不代理、不导入。书目仍可能标错，请对照实物。
- **外站核对与查图。** [Google Books 封面链接](https://developers.google.com/books/docs/static-links)使用 ISBN 直达原站，是否可看由原站决定。点击「按 ISBN 查图」或「按书名和作者查图」会把对应字段和「封面」一词交给 Google 搜索。图片结果可能来自其他版本。检索结果不代表拥有转载许可。此流程无需新增密钥。
- **联网查找开放封面。** 仅点击按钮后，服务端把规范化商品码与介质发给 [Wikidata](https://www.wikidata.org/wiki/Wikidata:SPARQL_query_service)，用文件名向 [Wikimedia Commons](https://www.mediawiki.org/wiki/API:Imageinfo) 查图片与许可。书籍比对 ISBN，唱片比对 UPC-A 或 EAN-13 并要求介质相符。只采纳唯一匹配图片，仍需核对是否为封面。商业发行物通常难以找到可复用的开放封面。
- **开放图片限制。** 仅接收 [Commons 元数据](https://www.mediawiki.org/wiki/Extension:CommonsMetadata) 标明 CC0 或公有领域、无需署名、无附加限制的 JPEG 或 PNG。限指定 Wikimedia 图域与文件路径，禁止重定向，校验 MIME 与文件签名，下载上限 3 MiB。许可请以[文件页说明](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia)为准。

## 保存与公开

选用的封面经现有流程重新编码为长边不超过 1000 像素的 WebP，并另存缩略图。新图片一律私密，公开藏品也一样。来源与手填说明一起保存在私密图片说明中，手动替换图片会清除自动来源。公开前须另行授权。无需数据库迁移。

## 验收

`tests/cover-lookup.test.ts` 验证版本、图片地址和许可限制，`tests/cover-transform.test.ts` 验证透视变换的四角映射。移动端交互与私密上传见 `tests/browser/cover-lookup.test.mjs` 和 `tests/browser/cover-crop.test.mjs`，使用模拟来源及合成图片。
