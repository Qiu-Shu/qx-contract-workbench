---
name: qx-corporate-records
description: 为董事会、股东会或书面决定逐项核对人员资格、议题权限、程序、票数、签署与生效条件，形成可回读的治理档案和内部复核稿。仅摘录会议原文时使用 qx-source-registers。
---

# 公司治理档案

复用当前会话的主体、公司类型、事项时点和案号。用 get_case 核对本案，回读 read_case_material 的名册、有效章程、议案、通知、投票和签字材料。每条依据抄录实际 path、sha256、ordinal（传作 chunk）及完整原句。哪些机关有权、如何表决和何时生效取决于具体事项、当时的规则和章程版本。需要现行法或历史法时按 qx-authority-check 回看官方原文，记下版本、适用时点和条款。仅给内部材料时说明可核到哪一步。

逐议题检查以下问题。两个议题的投票、签名、授权不得混用。

- 名册说明任职，签到说明出席。另核代理、职务、表决权、回避、签署人和签署依据；列席股东不能凭签到计入董事票。保留时间、分母和门槛的来源。
- 对照公司类型、适用章程、事项性质、章程指定的有权机关和具体授权。区分拟讨论、已提交、已审议与作出决定。“赞成”“反对”“弃权”分别按议题照录，沉默或没签字不折算票数。
- 分开写会议程序、表决结果、形成条件、生效条件和执行授权。原文同时给了门槛与相应记名票数，可比较并写明结果；比对其他条件后再判断其余环节。材料未附签字页时写需调取哪一页，不推定实际未签。不得新增负责人、时间或授权。
- 材料只证明发起、送交或收件时，写清谁向哪个机关提出了什么。接收机关是否另行审议、作出决定及何时生效，须查该机关的记录。只有直接材料明确记载否决、未表决或未签署，才按原文写明实际结果及范围；归档、聊天答复及 Word 采用相同口径。
- 判断表决和签署的同一项分析应同时引用该议题的门槛条文、实际票数及必要的签署记载。材料足以与章程所列条件逐一比对时，直接写明满足哪条条件，再另列准确生效日期、原件真伪或其他程序的复核事项。引用某份回执、正本或移交情况时，把该份记载的索引列入这一判断。若要写某项文件未入卷或未随附，逐字引用直接说明该缺项的原句；仅因希望查验原件，不能倒推原件没有随附。

向 `mcp__qx_legal__save_source_bound_register` 传 `domain="corporate"`。entries 每条为 `{field,citation:{path,sha256,chunk,quote}}`。field 可选 agenda、entity、roster、charter、mandate、participants、notice、meeting、votes、decision、signature、effectiveness。按议题列 specialty_review 即可，工具会根据每项判断的原文索引自动分组。确需指定材料范围时才另传 source_groups，每组 {subject_entry,entries} 含主题本身，使用本次 entries 的零起始索引。

同次传 `specialty_review=[{subject_entry,checks:[{key,source_entries,counter_entries,assessment}]}]`。source_entries 列出判断据以作出的原文索引，counter_entries 列出相反或限制材料索引，可为空。名册等共用来源可在多个议题中直接引用尚未分组的摘录；若某条已分到其他议题，须先核实确属共用，再把它加入本组 entries。key 从 roster、authority、notice、vote、signature、effect 选。assessment 用案件中的人名、事项、依据写明能支持的结论及待核动作。没有依据的问题留待核。对缺项只说明本次核对范围与需调取的记录。未入案的网页可在分析中给出真实原文、链接和查阅日，并清楚区分案内事实与法律研究；不能伪造本地引用。

主要成果是可编辑的**内部治理复核稿**。仅需内部复核稿时，保存台账不传 document_type 或 filename。保存成功后用 read_case_note 分页回读本次 id，用 `export_case(case_id,note_ids=[本次id],audience="internal",filename="公司治理复核稿.docx")` 导出，交付 user_summary 和这份含逐议题分析的实际文件链接。用户另要来源纪要时，同次可传 document_type="minutes"，文件名明确写“来源纪要”；交付时分别注明两份用途。若明确委托拟股东会担保议案，才使用 proposal 骨架。区分已作决定、供审议草案与内部分析，保留既有档案。
