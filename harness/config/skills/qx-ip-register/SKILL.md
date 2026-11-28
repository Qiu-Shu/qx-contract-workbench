---
name: qx-ip-register
description: 按资产和法域核对知识产权登记、角色、权属变更、许可、阶段和期限，形成可回读的资产复核台账，按具体核查日列出官方状态证据或查询缺口。
---

# 知识产权登记与权属链核对

用 get_case 核案件，read_case_material 回读证书、受理通知、协议、往来函件、开发记录及查询回执。每项资产分别记标识或编号、法域、权利类别、材料日期、核查截至日。内部项目名不直接作为登记号。同一标志在不同地域或不同权利类型下分开整理。

- 逐项区分实际开发者、作者/发明人、申请人、代理人、证载权利人、许可双方、受让人和提出权利主张者。主张存在不等于主张成立。将委托创作、职务归属、转让合同、生效与登记或对抗条件分别找到依据；证据无从对应时指出需查的登记号、补充协议或变更链。
- 内部交底、递交、官方受理、实质审查、授权、登记、续展、终止逐步记录。证书缺失说明本批资料的缺口，不能推出从未登记。不得以受理单或费用预算证明授权、续展或权利仍然有效。
- 证载期限、申请日、核准日、内部预计、费用日和法定期间分别列出。明确标记冲突的日期及来源，实际判断先核法域、权利类型、起算事件及当时适用版本。有必要时用 qx-authority-check 核官方法源及过渡规则。历史证书只支持其记载时点。
- 判断实时状态须有一次真正对应此资产、法域和核查日的官方查询。记下登记号、实际查阅时间、官方原始链接或回执、对应状态原句和适用范围。题目或材料给统一核查日时，所有适用资产沿用该日期，并在各自 current_status 的 source_entries 引含日期的完整原文。不得使用机器当天。法域待核时只写“先确认法域，再按资产标识查主管登记机关”，不指定某国机构或写入无关专利期限。无查询授权、入口不可用或未取得该记录时明确“截至本次核查，当前状态待核”，并列下一步的主管机关登记、变更、续展或缴费事项。只使用获准检索的公开标识。

调用 `mcp__qx_legal__save_source_bound_register`，domain="ip"。entries 每条为 `{field,citation:{path,sha256,chunk,quote}}`，取本案回读的实际 path、sha256、ordinal 及逐字原句。field 可选 asset_type、jurisdiction、developer、inventor、applicant、claimant、registered_holder、agent、licensor、licensee、license_scope、transfer、status、filing_date、certificate_term、internal_estimate、official_status、fees、date_context。官方网页未成为本案文件时，将真实链接、查阅日和摘录作为外部资料在分析中标明，不编本地引用。

用下述 specialty_review 按资产列本次 entries 的零起始索引，工具自动归集；指定材料范围时才另传 source_groups。统一核查日可在多个资产下共享，另一资产的证书不能复用于本项。同次传 `specialty_review=[{subject_entry,checks:[{key,source_entries,counter_entries,assessment}]}]`，key 选 roles、territory、chain、stage、term、current_status。source_entries 引本组依据，counter_entries 引本组相反或限制材料，可为空。assessment 写出带主体、时点和范围的分析、缺口和待核动作。没有可引用的依据时留待核。不得用分类名或检索不到代替状态依据。

用 read_case_note 分页回读本次 id，通过 `export_case(case_id,note_ids=[本次id],audience="internal",filename="知识产权登记复核稿.docx")` 生成内部 Word。交付实际文件链接和 user_summary，列明各资产的证载历史、仍待核的状态与查询计划。保存台账不会提交登记、续展或缴费。
