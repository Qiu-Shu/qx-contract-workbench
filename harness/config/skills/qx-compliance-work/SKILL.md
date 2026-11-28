---
name: qx-compliance-work
description: 核对制度版本和适用主体，将义务、征求意见、整改、报送、验收逐项追踪，交付附依据与条件分析的合规复核稿。仅抄录原文用 qx-source-registers。
---

# 合规工作与整改跟踪

用 get_case 取得本案上下文，用 read_case_material 回读正式通知、草案、业务决定、执行记录、提交凭证和验收材料。保留各自生效时间、范围、发出主体、状态动词和限定语。谈法律义务时用 qx-authority-check 核对原始法源及适用范围；制度提出者、内部建议和正式发布机关的要求分别表述。日期提示不授予对外报送、改制度或设置提醒的权限。

为每项要求、每个不同主体分别写：谁受哪一版本约束，具体行动、适用条件、是否强制、材料载明的负责人和日期，已取得哪些证据，还需要查什么。明确区分以下状态。

- 意见征集可自愿，征求意见稿拟扩大范围不能当作已生效；反馈截止、整改截止、观察日、报送和验收分别对应各自事项。
- 有决定、已制作、已发送、收件回执、受理、执行自报、独立验收各有所据。自报完成与待验收可以同时成立；回执缺失时先查投递和回执。保留不反馈、无需报送等有明确范围的原文。
- 分别给出当前状态与下一步核查。责任人、业务决定、约束性时限、制裁或新义务须有明确依据。拟议措施标为建议，制度修订先列原条款及拟改理由，不扩写业务授权。

用 `mcp__qx_legal__save_source_bound_register` 保存，domain="compliance"。entries 每条为 `{field,citation:{path,sha256,chunk,quote}}`，path、sha256、chunk（ordinal）和逐字 quote 来自本案回读。field 包括 obligation、responsible_party、scope、feedback_deadline、report_deadline、deadline、decision、submission、implementation、acceptance、evidence_status。用下述 specialty_review 给各事项列依据，工具会自动归集。只在需要限定材料范围时另传 source_groups。

有明确参考日和具体日期时同次传 `tracking={as_of,as_of_entry,deadlines:[{entry,date,year_basis}]}`。日期格式 YYYY-MM-DD，as_of_entry 须指向含完整年月日的原文。year_basis 用 explicit；若原文仅有月日且有理由按同年比较，用 same_as_reference_assumption 并显著保留假设。分别报告每个日期的自然日差及对应来源，用工具核算。没有足够依据时保留日期原话，不能补出年份、法定起算日或逾期结论。

同次传 `specialty_review=[{subject_entry,checks:[{key,source_entries,counter_entries,assessment}]}]`。每个 key 对应一个具体判断，选 obligation、scope、deadline、decision、submission、implementation、acceptance。source_entries 取本组依据索引，counter_entries 取本事项的相反或限制材料索引。日期及共用依据可由多个事项分别引用。evidence_status 是 entries 的 field；核对收件、投递时用 submission，独立验收用 acceptance。assessment 写明事实来源、已知状态、冲突、条件与下一步。仅在本批未见材料时写待核；问题缺乏依据可省略，由工具在底稿中列待核。

用 read_case_note 分页回读本次 id，以 `export_case(case_id,note_ids=[本次id],audience="internal",filename="合规跟踪复核稿.docx")` 导出本次内部稿。交付实际链接和 user_summary，准确保留收到回执与已发送、待验收与自报完成之间的区别。
