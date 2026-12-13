# 中国法律数据集接入映射

本轮固定 [lttxzmj/chinese-law-dataset](https://github.com/lttxzmj/chinese-law-dataset/tree/f48860eb19ffa7e40b5a9f914e1aebaa094cd676) 提交 `f48860eb19ffa7e40b5a9f914e1aebaa094cd676`。读取了 README、LICENSE、法规索引、民法典、刑法和指导案例 1 号。GitHub 返回的完整树有 2,241 个文件，仅 README 和 LICENSE 不属于 JSON。六份文件均已比对该提交的 Git blob，并登记 SHA-256。汇编、整理与结构化部分按该仓库声明以 CC0 1.0 发布。

| 上游字段 | 项目已有字段 | 必要增补 | 转换规则 | 验证方式 |
| --- | --- | --- | --- | --- |
| 索引 slug/title/articleCount/sectionCount | record.fields.title | 固定提交、文件定位、索引声明 | 仅打开 laws/slug.json，比较正文 id、标题和两个数组的条数 | 数量或标题不同、文件缺失均列失败 |
| sections 的 id/title/level/path/order | 原件资产 | 保留完整章节数组 | 层级按原值保存，刑法可从第 1 级跳到第 3 级 | 原件读回与跨级样本 |
| articles 的 id/order/path | fragment.ordinal、fragment_id | external_id、来源次序和路径、JSON Pointer | 按 order 排序，Pointer 始终指向 JSON 内实际数组位置 | 重复 ID 拒收，排序与指针分开校验 |
| displayNumber/articleNumber | fragment.article | main_number、sub_number、reported_article_number | 解析实际显示标签；17001 显示为「第十七条之一」 | 比对实际样本的标签、17 和 1 |
| text | body_sha256、fragment.text_sha256、start/end | article_sha256、派生视图内正文范围 | 视图逐条由标签、一个空格和原始 text 生成；所有范围以 Unicode 字符计 | 从 Pointer 取 text 对照视图范围和 SHA-256 |
| commit、laws 文件与原始字节 | source.sha256、record.version_id | repository、source_path、source_format、view_kind | 原始 JSON 以内容寻址保存，本地版本绑定提交、文件路径、文件哈希和视图规范 | 同外部 ID 的新版本及旧引文回读 |
| status、日期、机关、officialId、source.*Path、outputPath | legal_status、verification_status | reported_ 来源声明 | 保留来源原值，缺值未知。本地法效保持 unknown，路径仅作上游元数据 | 旧刑法第 165 条仍报 effective，原件匹配不会提升法效 |
| guiding-1.json 的 gist/facts/result/reasoning/relatedLaws/sourceUrl | 案例快照 | 无法规记录 | 此次只读取结构及样本，保留 CC0 与来源 | 仅法规索引项可导入 |

索引共 1,513 项，声明 56,182 条。两份 JSON 实数为民法典 1,260 条、136 个章节，刑法 505 条、54 个章节。样本来源自称使用官方文档，仓库中没有这些文件，也没有同步脚本。快照清单位于工作树的 `.local/legal-kb/upstream/f48860eb19ffa7e40b5a9f914e1aebaa094cd676/snapshot.json`。

## 离线维护命令

从工作树根目录执行，选择自己的法库目录。下面的样本目录已登记两部法规，重复执行只核对同一版本。导入子命令不会切换现有检索代际。

```powershell
$env:PYTHONPATH='harness/legacy/src'
& .local/ci-py/Scripts/python.exe -m cn_contract.library import-law-json --library-root .local/legal-kb/json-sample-library --snapshot .local/legal-kb/upstream/f48860eb19ffa7e40b5a9f914e1aebaa094cd676 --slug civil-code --slug criminal-law
```

## 官方网页对读

三份官方网页的原始响应在 `.local/legal-kb/official`。检查脚本从官方页的法条段落及下一条边界开始，定位源字节，分别与 ZIP 内 Markdown 和 JSON 原件逐字比较。代码只剥离正文前后的排版空白，保留内部字词、标点和换行。清单逐项记录文件 SHA-256、条文标签、片段哈希、可用正文范围、官方页 URL、定位及查取时间。

| 条文 | 本地范围 | 逐字比较 |
| --- | --- | --- |
| 民法典第 577 条、681 条 | ZIP、固定 JSON，各两项 | 两种本地来源的正文都与最高法发布页一致 |
| 公司法第 2 条 | ZIP 的 2023 年修订文本 | 正文与市场监管总局发布页一致 |
| 婚姻家庭编解释（一）第 1 条 | ZIP | 本地“虐待”两旁使用 ASCII 引号，最高法页面使用中文弯引号 |

这些结果仅说明指定网页快照与本地条文的对应部分。法效、是否有后续修正、行为时点及个案结论仍需核实。运行时清单为 `harness/bridge/law_verified_sources.json`，可用 `harness/scripts/verify_law_sources.py` 对留存原件复算。

## 已核验的法规关系

同一清单的 `relations` 保存本轮核实的四种关系。每项记录目标法名称、涉及条号、关系文书、施行日及核验范围。`articles` 为空表示关系涉及整部目标法律。`source_articles` 列出可直接读取关系的来源条号，修正案按项编号，此字段为空。全量 ZIP 未收录合同法全文，读取民法典第1260条可核对其废止出处。每段证据都能按 XPath 和 UTF-8 字节起止位置回到指定的官方快照，并复算段落哈希。

| 关系 | 目标 | 公布文本位置与范围 |
| --- | --- | --- |
| 修正 | 刑法第165条 | 修正案（十二）第一项修改该条并增加第二款，第八项载明2024年3月1日起施行。[最高检公布文本](https://www.spp.gov.cn/spp/fl/202312/t20231229_638873.shtml) |
| 废止 | 合同法 | 民法典第1260条列明合同法同时废止，施行日为2021年1月1日。历史事实另核时间效力。[最高法公布的民法典](https://www.court.gov.cn/zixun/xiangqing/233181.html) |
| 解释 | 民法典第1042、1079、1091条 | 婚姻家庭编解释（一）第一条解释三条中的“虐待”，第九十一条载明施行日。[最高法公布文本](https://www.court.gov.cn/fabu/xiangqing/282071.html) |
| 过渡 | 民法典 | 时间效力规定第一条分三款处理施行后、施行前和跨施行日持续的法律事实。后两款保留特别规定的例外，第二十八条载明施行日。[最高法公布文本](https://www.court.gov.cn/zixun/xiangqing/282051.html) |

独立核验记录保存在 `.local/legal-kb/upstream/official-relation-check.json`。本轮核对了十段原始公布文本。这四项关系均需结合行为时间、事实及当时有效的其他规定判断个案适用。
