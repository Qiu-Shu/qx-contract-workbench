"""Persist attributed professional assessments alongside their case-scoped evidence."""
import re
from source_bound_inputs import RegisterSpecialty


# The labels identify questions to examine. Missing entries only describe this review.
CHECKS = {
    'corporate': {
        'roster': '名册、任职、出席和回避资格',
        'authority': '事项权限、章程及适用规则',
        'notice': '召集、通知与程序',
        'vote': '逐议题表态、票数及门槛',
        'signature': '签署身份、授权和签署记录',
        'effect': '决议形成、生效条件与后续归档',
    },
    'compliance': {
        'obligation': '规范依据、版本及义务性质',
        'scope': '适用主体、事项和责任分工',
        'deadline': '截至日、各项期限和日期口径',
        'decision': '业务决定与拟议措施',
        'submission': '提交、送达与收件证据',
        'implementation': '执行证据与自报情况',
        'acceptance': '验收、复查与后续动作',
    },
    'ip': {
        'roles': '开发者、申请人、登记权利人及权利主张者',
        'territory': '资产类别、法域及标识',
        'chain': '取得、许可、转让与权属链',
        'stage': '内部提交、受理、登记与授权记录',
        'term': '证载期限、内部预计与适用规则',
        'current_status': '指定核查日的官方状态与后续查询',
    },
}


def register_reviews(reviews):
    if not isinstance(reviews, list) or not 1 <= len(reviews) <= 20:
        raise ValueError('specialty_review应提供1至20项主题。')
    return [RegisterSpecialty.model_validate(raw) for raw in reviews]


def review_groups(reviews):
    # Each check already identifies its own subject and source references.
    groups = []
    for review in reviews:
        refs = [review.subject_entry]
        for check in review.checks:
            refs.extend(check.source_entries)
            refs.extend(check.counter_entries)
        groups.append({'subject_entry': review.subject_entry, 'entries': list(dict.fromkeys(refs))})
    return groups


def status_dates(text):
    pattern = (r'(?:截至|截止|核查日|查询日|参考日|基准日|核查日期|查询日期)'
               r'(?:本次|统一|核查|查询|评估|之日|日期|日|为|至|时间|[\s：:（(])*'
               r'(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?!\d)')
    return {f'{int(y):04}-{int(m):02}-{int(d):02}' for y, m, d in re.findall(pattern, text)}


_GOVERNANCE_RECORD = r'(?:会议|审议|决定|决议|表决|签署|签字)'
_MISSING_RECORD = r'(?:未见|未附|未收录|未提供|未移交|未归档|未记载|没有记载|缺少|缺失)'
_RECORD_GAP = re.compile(_MISSING_RECORD + r'[^。，；\n]{0,24}' + _GOVERNANCE_RECORD + '|'
                         + _GOVERNANCE_RECORD + r'[^。，；\n]{0,16}' + _MISSING_RECORD)
_NEGATIVE_OUTCOME = re.compile(
    r'(?:尚未|并未|没有|未)(?:开会|召开|审议|作出|作成|形成|表决|通过|签署|生效)'
    r'|(?:决定|决议|表决|签署)[^。，；\n]{0,12}(?:不存在|没有发生|不成立)'
    r'|不存在(?:有效的?)?[^。，；\n]{0,12}(?:决定|决议|表决|签署)|谈不上生效')
_ARCHIVE_STATUS = re.compile(r'未(?:入卷|附卷|随附|随件|提供|附|收录|归档|移交)|不在卷')
_DOCUMENT_NAMES = re.compile(r'移交清单|回执|收件联|签署页|签字页|正本|原件|表决票|会议记录|审议结论|签署材料')


def negative_outcomes(text):
    for clause in re.split(r'[。，；,;：:\n]', text):
        for outcome in _NEGATIVE_OUTCOME.finditer(clause):
            # “不能断言未形成决议” describes an evidence limit, not a negative finding.
            if not re.search(r'是否|不能|无法|不足以|不宜|不得|未能|难以|未见', clause[:outcome.start()]):
                yield outcome.group()


def corporate_review_issues(location, rows, refs, assessment):
    quotes = [rows[i]['quote'] for i in refs]
    for clause in re.split(r'[。，；,;：:（）()\n]', assessment):
        clause = clause.strip(' “”“「」')
        if not clause or re.search(r'是否|如果|假如|若|不能推定|不得推定', clause):
            continue
        names = set(_DOCUMENT_NAMES.findall(clause))
        if not names:
            continue
        if _ARCHIVE_STATUS.search(clause) and not any(clause in quote for quote in quotes):
            yield (f'{location} 中“{clause}”断定了文件归档状况。本项须引用直接说明该文件缺项的原句，'
                   '且按其范围逐字表述；若原文没有说明，列为调档或核实事项。'
                   '已载明的签署、票数和章程条件应按材料作出判断，另列尚需查核的事项。')
        if not re.search(r'现有|已附|所附|随附|载有|记载|列有|有回执|能证明|可证明|见于', clause):
            continue
        for name in sorted(names):
            if not any(name in quote for quote in quotes):
                candidates = [i for i, row in enumerate(rows) if name in row['quote']]
                if candidates:
                    yield (f'{location} 中“{clause}”提到{name}，当前引用未载该文件；'
                           f'相关摘录索引 {candidates}。请核对主题并引用真正支持本判断的摘录。')
    gaps = [i for i, quote in zip(refs, quotes) if _RECORD_GAP.search(quote)]
    if not gaps:
        return
    supported = {finding for quote in quotes for finding in negative_outcomes(quote)}
    unsupported = [finding for finding in negative_outcomes(assessment) if finding not in supported]
    if unsupported:
        yield (f'{location} 的摘录 {gaps} 记载了档案缺项。请限定在材料范围内：'
               f'当前依据不能支持“{unsupported[0]}”这一实际结果。明确本批能证明的表态、'
               '提请或签署，有权机关是否另行审议、形成决定及何时生效须查相应档案。'
               '若材料明载实际结果，请在本核对项补引该原文并说明其范围。')


def review_register(domain, rows, grouping, reviews):
    groups = {group['subject_entry']: group['entries'] for group in grouping['groups']}
    if len(groups) != len(grouping['groups']):
        raise ValueError('各专项分组须有不同的主题摘录。')
    unassigned = set(grouping['unassigned_entries'])
    supplied = {}
    corporate_issues = []
    for review in reviews:
        subject = review.subject_entry
        if subject not in groups or subject in supplied:
            raise ValueError('专项主题须在source_groups中存在并且只评估一次。')
        supplied[subject] = {}
        for check in review.checks:
            key = check.key
            refs = check.source_entries + check.counter_entries
            location = f'subject_entry={subject} 的核对项 {key}'
            if key not in CHECKS[domain]:
                raise ValueError(f'{location} 未识别，本领域可用key为 {", ".join(CHECKS[domain])}。')
            if key in supplied[subject] or not check.assessment.strip():
                raise ValueError(f'{location} 须只出现一次，并提供非空分析。')
            if len(refs) != len(set(refs)):
                raise ValueError(f'{location} 的依据索引重复，检查source_entries及counter_entries：{refs}。')
            invalid = sorted(i for i in set(refs) if not 0 <= i < len(rows))
            if invalid:
                raise ValueError(f'{location} 引用了不存在的摘录 {invalid}；本批索引范围为0至{len(rows) - 1}。')
            foreign = sorted(set(refs) - set(groups[subject]) - unassigned)
            if foreign:
                raise ValueError(f'{location} 引用的摘录 {foreign} 只列在其他组。请核对来源，确实共用才在'
                                 f'source_groups 中把该摘录加入 subject_entry={subject} 的 entries；否则改正分析引用。')
            if domain == 'corporate':
                corporate_issues.extend(corporate_review_issues(location, rows, refs, check.assessment))
            if domain == 'ip' and key == 'current_status':
                claimed = status_dates(check.assessment)
                supported = set().union(*(status_dates(rows[i]['quote']) for i in refs))
                if claimed - supported:
                    missing = '、'.join(sorted(claimed - supported))
                    clues = [f'索引{i}：{", ".join(sorted(dates))}' for i, row in enumerate(rows)
                             if (dates := status_dates(row['quote']))]
                    raise ValueError(f'{location} 的核查日 {missing} 没有对应的核查日引文。'
                                     f'本批可核对的日期有 {clues}。请引用适用的原文并使用材料指定日期；'
                                     '未指定时说明核查日待核，不能用机器日期补写。')
            supplied[subject][key] = check
    if corporate_issues:
        raise ValueError('\n'.join(corporate_issues))

    lines = ['专项核对（承办人复核稿）', '以下分析是本轮对所列来源的解释。原文匹配和问题分类均不认证法律效力。']
    output, cited = [], {}
    for subject in groups:
        label = rows[subject]['quote']
        title = label if len(label) <= 140 else label[:140] + '…'
        lines.extend(['', f'主题摘录{subject + 1}｜{title}'])
        results = []
        additional = set()
        for key, question in CHECKS[domain].items():
            check = supplied.get(subject, {}).get(key)
            result = {'key': key, 'source_entries': [], 'counter_entries': [], 'assessment': '', 'verified': False}
            if check:
                result.update(check.model_dump())
                lines.append(f'{question}｜分析待复核：{check.assessment.strip()}')
                for caption, indices in [('依据', check.source_entries), ('相反或限制性材料', check.counter_entries)]:
                    if indices:
                        lines.append(caption + '：' + '、'.join(f'摘录{i + 1}' for i in indices))
                        cited.update(dict.fromkeys(indices))
                        additional.update(unassigned.intersection(indices))
            else:
                lines.append(f'{question}｜待核，本轮未单列该项分析。')
            results.append(result)
        if additional:
            lines.append('本组专项另行明确引用的未分组摘录：' + '、'.join(str(i + 1) for i in sorted(additional))
                         + '。与主题的关联仍需结合原文复核。')
        output.append({'subject_entry': subject, 'checks': results, 'additional_entries': sorted(additional)})

    lines.extend(['', '本轮分析引用的材料（完整上下文见同一底稿）'])
    for i in cited:
        ref = rows[i]['citation']
        # Show exactly the referenced words; full contextual excerpts remain in the same saved note.
        lines.append(f'摘录{i + 1}｜{ref["path"]}，片段{ref["chunk"]}：{rows[i]["quote"]}')
    return output, '\n'.join(lines)
