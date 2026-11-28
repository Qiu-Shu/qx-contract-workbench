---
name: qx-employment-review
description: Use when 律师要审查劳动合同、试用期、调岗调薪、竞业限制、工资明细、解除或劳动争议，结合合同和工资表形成有出处的意见、修改条款或内部 Word。单独的解除条件清单和明示情景算术可使用 qx-employment-checklist。
---

# 劳动用工审查

沿用当前案件、咨询方及目标，逐项回应律师要解决的问题。先用 `get_case`、`read_case_material` 读取本案已关联原件，按返回的下一页读完相关条款、附件、表头及数据行。记录文稿版本、主体、员工及合同编号、履行地、用工阶段与事实发生时间。来源引用带实际 path、sha256、chunk（原文返回的 ordinal）和逐字 quote。引文重复时保留真实 start/end。只缺其中一方的凭证时，继续审查其余已知事项。

## 按实际问题取证与核算

| 问题 | 取证、工具与成果 |
| --- | --- |
| 录用、试用 | 核用工起点、合同期限、是否曾约定试用期、岗位和工资口径。对原条款用 `assess_employment_terms(review_stage="hiring", extract_parameters=true)`。请求改稿时提出具体候选条款，写明需双方确认的条件。程序的试用工资比较使用四项分别绑定的合同工资、同岗最低档工资、适用最低工资与试用工资。材料只覆盖部分口径时列出能核对的部分。 |
| 合同变更 | 用 `assess_employment_terms(review_stage="change")` 对照原约定、拟议稿、双方意见、书面签署及实际履行。分列原约定下继续履行、协商变更等可选处理及各自证据需求。 |
| 工资表 | 对工资表调用 `assess_employment_terms(review_stage="payroll", extract_parameters=true)`。核原表工作表名、列标题及单位、员工和合同编号、期间和行号，再逐行核对应发、代扣、实发及账面差额。备注、版本、合并表头、公式缓存、不同主体或缺值分别处理；不可把文本重写成“原件”交给工具。合同与另一份附件即使同名也须核用人单位、员工编号、合同编号和适用期间；同名异号分行，不能拿一行补另一行。实际支付还须结合流水或签领资料。 |
| 竞业 | 用 `assess_employment_terms(review_stage="noncompete", extract_parameters=true)` 回读限制范围与期限。区分在职及离职后，逐项核实际接触秘密、适用人员、范围、地域、期限、补偿约定与履行。书面约定金额、工资、赔偿主张与已付金额各自列证。未提供凭证保留为未知。讨论解除时分列劳动者请求解除与单位请求解除的条件、时间和各自补偿请求。违约金比较用 `save_employment_review` 的 noncompete_comparison，参数缺失时保留待核。 |
| 解除与争议 | 用 `assess_employment_termination` 分清提出方、拟议或已发生、解除理由、送达、继续履行及适用程序。按每条可能路径分别列条件、抗辩、风险和待补证据；收到手工资、公司开业日、拟离职日均各有原始口径。只有材料明确给出完整算术假设才传 scenario_citations，金额保持为情景。仲裁期间另核起算事件、救济行为、特殊规则和可查法源。 |

## 形成可续办的审查意见

核对《劳动争议解释（一）》第38条时，法条使用“三个月未支付经济补偿”。把是否须连续或能否累计单独列为解释问题，查到适用依据再作判断。经理或当事人的理解保持为其意见。原件记载具体连续月份、账户或查款结果时，照录陈述人、期间和账户，核其他实际付款路径。程序清单及前次答复均不能证明本案已满足解除条件。

1. 将每个问题写为原文及定位、适用规范与时间、对本案有利及不利材料、条件化判断、可采用的具体改稿或行动、尚缺证据。例如竞业已约定补偿时先核约定和履行地规则；主张适用未约定补偿的补充规则时须查明该前提及履行情况。三个月的凭证缺口并不证明因单位原因未付三个月。单位提出解除时另核劳动者关于额外补偿的请求。现行法和地方标准用授权来源核对条款及生效时点，为未核明的当地标准保留核验项。[最高人民法院劳动争议解释（一）第36至39条](https://www.court.gov.cn/zixun/xiangqing/282121.html) · [解释（二）第13至15条](https://www.court.gov.cn/fabu/xiangqing/472691.html)
2. 调用 `mcp__qx_legal__save_employment_review`，按实际阶段选 stage=hiring/change/termination/dispute；已发生争议的竞业核查用 dispute。findings 的每项填写 topic、fact、basis、source、risk、action、pending 和 citations。fact 保持原文陈述归属，法律判断写入带依据及前提的 risk，建议写入 action。解除劳动合同与解除竞业限制分别成项。阶段工具生成的清单或计算记录可以作为对照，进入案件事实的引用仍须来自原件。
3. checked 或引文匹配只表示定位结果。核对工具返回的 warnings、rule_reviews、review_changes 以及保存状态。`read_case_note` 按本次 id 分页核对正文。律师要 Word 时调用 `export_case(case_id, note_ids=[本次所需的意见和计算记录ID], audience="internal")`，交付成功生成的文件和相应记录的 user_summary。保留不同事项的编号及旧版。失败的保存或导出应说明具体缺项，继续交付已完成的部分。
