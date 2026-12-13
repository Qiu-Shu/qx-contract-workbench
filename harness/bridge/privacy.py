"""Local upload redaction. Only the generated UTF-8 text may leave the vault.

Extraction reuses reader.py and the existing cn_contract local OCR runtime.
See privacy_sources.md for sources, scope and deliberate limitations.
"""
import argparse
from contextlib import closing, contextmanager
import csv
import hashlib
import hmac
from itertools import chain, pairwise
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
import unicodedata
from uuid import UUID, uuid4

import reader
from store import MaterialStore, SUPPORTED, io_path

_EXPORT_FORMAT = {'.docx': 'docx', '.doc': 'docx', '.pdf': 'pdf'}

WARNINGS = [
    '上传的是脱敏文字副本，版式、图片、批注、修订记录、嵌入对象及其他未提取内容不随副本上传；原件另存本机。',
    '本机规则可能漏掉姓名、组织、地址或间接识别信息；可补充自定义敏感词并核对副本，不能保证完全匿名。',
    '金额和日期默认保留；OCR 文字仍需核对数字、日期及否定词。',
]
ERRORS = {
    'INVALID_INPUT': '脱敏参数无效，未生成可上传副本。',
    'VAULT_BOUNDARY': '私有原件目录必须位于模型工作区之外，未生成可上传副本。',
    'UNSUPPORTED_FORMAT': '此格式无法生成脱敏文字副本，未上传原件。',
    'NO_READABLE_TEXT': '未识别到可读文字，未生成可上传副本；请检查材料或换用清晰文件。',
    'RESOURCE_LIMIT': '当前可用内存不足以完成脱敏，未生成可上传副本。',
    'SOURCE_CHANGED': '处理时源文件发生变化，未生成可上传副本，请保存完成后重试。',
    'PARSE_FAILED': '本机解析或脱敏未完成，未生成可上传副本；原件不会自动上传。',
    'EXPORT_FAILED': '无法生成复核副本，请保留复核内容并重试。',
    'DOCUMENT_EXISTS': '此文档标识已使用，请重新上传以生成独立副本。',
}


class PrivacyError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def _reject_links(path):
    for current in (path, *path.parents):
        if current.exists() or current.is_symlink():
            info = current.lstat()
            if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
                raise PrivacyError('INVALID_INPUT')


def _private_child(root, *parts):
    target = root.joinpath(*parts)
    _reject_links(target)
    if not target.resolve().is_relative_to(root):
        raise PrivacyError('VAULT_BOUNDARY')
    return target


def _copy_original(source, destination):
    before = source.stat()
    digest = hashlib.sha256()
    with source.open('rb') as incoming, destination.open('xb') as output:
        while block := incoming.read(1024 * 1024):
            digest.update(block)
            output.write(block)
    after = source.stat()
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise PrivacyError('SOURCE_CHANGED')
    return digest.hexdigest()


def _extract(document_dir, original):
    store = MaterialStore(document_dir)
    store.register(original)
    page = 1
    while True:
        result = reader.parse(store, original, start_page=page, page_count=20)
        if result['status'] not in {'ready', 'partial'}:
            raise PrivacyError('NO_READABLE_TEXT')
        following = result.get('next_page')
        if following is None:
            break
        if following <= page:
            raise PrivacyError('PARSE_FAILED')
        page = following
    with store.db() as db:
        count = db.execute('SELECT COALESCE(SUM(length(text)),0) FROM chunks').fetchone()[0]
        if count * 8 > reader.available_memory() // 4:
            raise PrivacyError('RESOURCE_LIMIT')
        chunks = db.execute('SELECT location,text FROM chunks ORDER BY ordinal')
        pieces = []
        plain = original.suffix in {'.txt', '.md', '.csv', '.tsv', '.json'}
        for location, value in chunks:
            # Preserve identifiers split at reader's 4,000-character chunk boundary.
            continuation = plain or not location.endswith(':chars:0-' + str(len(value)))
            pieces.append(('' if continuation or not pieces else '\n') + value)
    text = unicodedata.normalize('NFC', ''.join(pieces))
    if not any(character.isalnum() for character in text) or '\x00' in text:
        raise PrivacyError('NO_READABLE_TEXT')
    return text


# A numbered paragraph begins a new clause, including when a dictionary name shares its letters.
_OCR_NEWLINE = r'\r?\n[ \t]{0,4}(?![一二三四五六七八九十百零〇两]+[ \t]*[、.．)）])'
_OCR_GAP = r'[ \t]{0,4}(?:'+_OCR_NEWLINE+r')?'
_HAN = r'[\u3400-\u9fff]'
_NEXT_FIELD = r'[\u3400-\u9fff][\u3400-\u9fff/／（）()]{0,31}\s*[:：]'
_NEXT_COLUMN = re.compile(r'[ \t]+' + _NEXT_FIELD)
_FORM_SPACE = r'[\s_＿﹍﹎﹏─━‐‑‒–—―\-]'
# Wrapped values are valid; a blank line or table cell followed by another label has no value.
_FIELD_VALUE_START = rf'\s*[:：](?!{_FORM_SPACE}+{_NEXT_FIELD})\s*(?=\S)'
_EMPTY_FORM_VALUE = re.compile(rf'{_FORM_SPACE}*(?:{_NEXT_FIELD}{_FORM_SPACE}*)?')
_FORM_PROMPT = re.compile(r'(?:(?:请(?:填写|输入)|待(?:填写|填|补充|提供)|未(?:填写|提供))'
                          r'(?:真实|详细|完整)?(?:姓名|地址|联系方式|单位名称|产品名称)?|以下无正文)')
_NAME_JOIN = r'(?:[ \t]{1,4}(?!'+_NEXT_FIELD+r')|(?='+_HAN+r'))'
_INLINE_PERSON = _HAN+r'(?:'+_NAME_JOIN+_HAN+r'){1,3}'
# Unknown line-wrapped names only join a final single character, never a following word/field.
_BROKEN_PERSON = _HAN+r'(?:'+_NAME_JOIN+_HAN+r'){1,2}[ \t]{0,4}'+_OCR_NEWLINE+r'(?!'+_NEXT_FIELD+r')'+_HAN
_PERSON_VALUE = r'(?:'+_BROKEN_PERSON+'|'+_INLINE_PERSON+r'|[\u3400-\u9fff·]{2,8})'
_PERSON_LABEL = (r'(?:(?:对方|对手|付款方|收款方)?(?:户名|账户名|联系人(?:及联系方式)?)|'
                 r'姓名|法定代表人|授权代表|负责人|经办人|签署人|签字人|签约人|委托人|受托人|'
                 r'证人(?:姓名)?|(?:证据)?提供人|提交人|接收人|签收人|持有人|持卡人|持证人|'
                 r'(?:委托诉讼|诉讼|委托|法定)?代理人|收件人|收款人|付款人|原告|被告|申请人|被申请人|甲方|乙方)'
                 r'(?:[（(]自然人[）)])?')
_LABEL_NAMES = re.compile(_PERSON_LABEL +
    r'[ \t]*[:：](?![ \t]*'+_NEXT_FIELD+r')[ \t]*(?:\r?\n[ \t]*(?!'+_NEXT_FIELD+r'))?(?P<value>'+_PERSON_VALUE+r')(?=$|[\s，。；:：、,;.（(])')
_TITLE_NAMES = re.compile(r'(?<![\u3400-\u9fff])(?P<value>'+_BROKEN_PERSON+'|'+_INLINE_PERSON+r')(?:先生|女士)')
# A surname alone is not evidence: these candidates also require an explicit receipt/transfer clause.
_CONTEXT_SURNAME = '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦许何吕施张孔曹严华金魏陶姜谢邹喻柏水窦章云苏潘葛范彭鲁韦马苗方俞任袁柳鲍史唐费薛雷贺倪汤滕殷罗毕郝安常乐于傅齐康伍余顾孟黄萧尹姚邵汪毛戴宋茅熊纪舒董梁杜阮蓝闵季贾江颜郭盛林钟徐邱骆高夏蔡田樊胡霍虞万柯卢莫房裘解应丁邓洪石崔龚程陆荣翁荀羊甄曲封芮储靳段巫焦巴侯谷车全秋宫宁仇栾甘厉戎祖武符刘景詹龙叶黎白蒲鄂赖卓谭劳申冉桑桂牛温庄柴阎连习艾鱼容向古易廖曾欧尚聂简饶曾游权盖巩关查岳缪燕荆隋文包池左谌司韶郁桑沙宗牛龚'
_CONTEXT_PERSON = '['+_CONTEXT_SURNAME+r'][\u3400-\u9fff]{1,3}'
_CONTEXT_NAMES = [
    re.compile(r'(?<![\u3400-\u9fffA-Za-z0-9])(?P<value>'+_CONTEXT_PERSON+r')(?=已签收(?:材料|文件|通知|文书|快递|包裹|附件|合同|[，。；,;]))'),
    re.compile(r'(?<![\u3400-\u9fffA-Za-z0-9])(?P<value>'+_CONTEXT_PERSON+r')(?=将[^。；;\n\r]{1,80}?转交给)'),
    re.compile(r'转交给[ \t]*(?P<value>'+_CONTEXT_PERSON+r')(?=$|[\s，。；:：、,;.（(])'),
]
_ADDRESS_LABEL = r'(?:住所地?|(?:家庭|现)?住址|(?:联系|送达|通讯|通信|邮寄|收件|家庭|户籍)?地址|户籍地|居住地)'
_ADDRESSES = re.compile(
    _ADDRESS_LABEL + _FIELD_VALUE_START +
    rf'(?P<value>(?:(?!{_NEXT_COLUMN.pattern})[^\n\r，,。；;]){{3,120}})')
_STREET = re.compile(r'[\u3400-\u9fff]{2,30}(?:省|市|区|县)[\u3400-\u9fff0-9]{2,40}'
                     r'(?:路|街|巷|弄)[0-9一二三四五六七八九十百\-]{1,10}号(?:[0-9A-Za-z一二三四五六七八九十栋幢单元室楼层\-]{0,20})')
_ORGANIZATIONS = re.compile(
    r'[\u3400-\u9fffA-Za-z0-9（）()·]{2,80}?'
    r'(?:银行(?:股份有限公司|有限责任公司)?[\u3400-\u9fff]{1,20}(?:支行|分行)|'
    +'|'.join(_OCR_GAP.join(word) for word in ('有限责任公司','股份有限公司','有限公司','合伙企业',
                   '律师事务所','会计师事务所','研究院','研究所','医院','学校','银行'))+r')')
_NUMBER_LABEL = (r'(?:银行卡(?:号)?|卡号|(?:银行|对方|对手|收款方?|付款方?)(?:账号|账户)|账户号码|账号|'
                 r'(?:居民)?身份证(?:号码|号)?|公民身份号码|证件号码?|统一社会信用代码|护照(?:号码|号)?)')
_BUSINESS_REFERENCE = re.compile(r'(?:交易流水号|银行流水号|合同编号|运单号|订单号)[ \t]*:[ \t]*$')
_PHONE_LABEL = r'(?:联系电话|固定电话|电话|手机(?:号码|号)?|座机|传真|联系方式)'
_LABELED_PHONE = re.compile(_PHONE_LABEL + r'[ \t]*:?[ \t]*(?P<value>(?:\+?86[ \-]?)?'
                            r'(?:0\d{9,11}|1[3-9]\d(?:[ \-]|\r?\n)?\d{4}(?:[ \-]|\r?\n)?\d{4}))(?!\d)')
_LABELED_NUMBERS = re.compile(r'(?P<label>' + _NUMBER_LABEL + ')' +
    r'\s*[:：]?\s*(?P<value>[A-Za-z0-9][A-Za-z0-9 \-]{5,35}[A-Za-z0-9])')
# One code point per original character, so review and restoration retain the exact OCR spelling.
_IDENTIFIER_VIEW = {n: n - 0xfee0 for n in range(0xff01, 0xff5f)}
_IDENTIFIER_VIEW.update(str.maketrans({c: ' ' for c in '\u00a0\u2007\u200b\u202f\u3000'}))
_PATTERNS = [
    ('邮箱', re.compile(r'(?<![\w.+\-])(?:[\u3400-\u9fff]*(?:邮箱|邮件)(?=[A-Za-z0-9]))?'
                      r'(?P<value>[-\w.+]+@[\w\-]+(?:\.[\w\-]+)*\.(?:[a-zA-Z]{2,63}(?=[\u3400-\u9fff])|[\w\-]+))')),
    ('身份证', re.compile(r'(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)')),
    ('电话', re.compile(r'(?<!\d)(?:\+?86[ \-]?)?1[3-9]\d(?:[ \-]?\d){8}(?!\d)')),
    ('电话', re.compile(r'(?<!\d)(?:\+?86[ \-]?)?(?:0\d{2,3}[ \-]|\(0\d{2,3}\)[ \-]?)\d{7,8}(?:[ \-]\d{1,6})?(?!\d)')),
    ('组织代码', re.compile(r'(?<![A-Za-z0-9])[159Y][1239]\d{6}[0-9A-HJ-NPQRTUWXY]{10}(?![A-Za-z0-9])')),
]

# Only explicit naming contexts establish a brand/product identity. Quotation
# marks alone, and generic technical/organization categories, are not identities.
_GENERIC_VALUES = {'四轮驱动产品体系', '合同', '协议', '技术服务', '服务', '学校', '机构', '企业', '公司', '产品', '开户银行',
                   '品牌', '模型', '系统', '平台', '相关资料', '知名', '自有', '自主', '旗下',
                   '甲方', '乙方', '丙方', '丁方', '双方', '本公司', '该公司', '本合同', '本协议',
                   '本项目', '采购方', '供应方', '买方', '卖方', '委托方', '受托方'}
_GENERIC_ORG = re.compile(
    r'(?:(?:中小|中小学|普通|公办|公立|民办|私立|职业|高等|义务教育|特殊教育|各类|农村|乡村|城市|教育|医疗|金融|商业))*'
    r'(?:学校|中小学|高校|大学|小学|中学|医院|银行|研究院|研究所|机构|公司|企业|单位|律师事务所)')
_GENERIC_ORG_PREFIX = re.compile(
    r'^(?:(?:本合同|本协议|本项目|本公司|该公司|甲方|乙方|合同|企业|公司|我们|主要|累计|现已|已经|已|目前|'
    r'服务|覆盖|面向|提供|对接|合作|约定|涉及|支持|包括|本次|按|应|须|需|将|共计|共|全国|全市|全省|为|向|和|与|及)|'
    r'[0-9一二三四五六七八九十百千万两]+|超过|近|约|余|多|所|家|个)+')
_GENERIC_PRODUCT = re.compile(
    r'(?:(?:AI|人工智能|数字人|通用|智能|测评|心理|训练|教育|教学|学习|语言|大语言|文本|知识|问答|'
    r'行为|认知|情绪|能力|个人|成长|个性化|综合|青少年|学生|技术|信息|数字|自主|自有|基础|管理|数据|服务|原有|现有|既有|相关|产品))*'
    r'(?:引擎|大模型|模型|平台|系统|产品|工具|方案|体系|服务|机器人)', re.I)
_NAMING_LABEL = r'(?:品牌(?:名称|名)?|产品(?:名称|名|体系|系列)|平台名称|系统名称|模型名称|自有模型|(?:以下)?简称|以下简称)'
_NAME_BODY = r'[^\n\r，,。；;：:“”"「」《》（）()]{2,80}'
_NAMED_LABELLED = re.compile(_NAMING_LABEL + _FIELD_VALUE_START + r'[“"「《]?(?P<value>' + _NAME_BODY + r')')
_NAMED_QUOTED = re.compile(_NAMING_LABEL + r'\s*(?:为|是|名为|叫做)?\s*[“"「《](?P<value>' + _NAME_BODY + r')[”"」》]')
_NAMED_AFTER_QUOTE = re.compile(r'[“"「《](?P<value>' + _NAME_BODY + r')[”"」》]\s*'
                                r'(?:品牌|产品(?:体系|系列)?|(?:学习|语言|教育|AI)?大模型|训练体系|测评体系)')
_NAMED_BARE = re.compile(r'(?P<value>[\u3400-\u9fffA-Za-z0-9·._\-]{2,60}?)(?P<suffix>品牌|产品体系|训练体系|测评体系|大模型)'
                         r'(?=$|[\s，,。；;、（）()]|及|和|与|已)')
_ENTITY_PREFIX = re.compile(r'^(?:(?:甲方|乙方|本公司|该公司|公司|其|产品包括|包括|但不限于|不限于|保证|承诺|确保|基于|依托|采用|使用|以及|或|和|与|自主研发|自主开发|自主|自研|研发|开发|推出|打造|保护|维持|旗下|拥有|的))+')
_FILING_NUMBER = re.compile(r'(?:备案编号|备案号|备案编码|备案标识)\s*[:：]?\s*'
                            r'(?P<value>[\u3400-\u9fffA-Za-z0-9][\u3400-\u9fffA-Za-z0-9_\-/]{3,100})')
_COMPETITION = re.compile(r'[《“"](?P<value>[^》”"\n\r]{2,100}(?:大赛|比赛|赛事|竞赛|挑战赛|锦标赛|联赛))[》”"]')
_BARE_COMPETITION = re.compile(r'(?:参加|参与|承办|主办|举办|开展|及|、|：|:)'
    r'(?P<value>[\u3400-\u9fffA-Za-z0-9]{2,60}?(?:大赛|比赛|竞赛|挑战赛|锦标赛|联赛))'
    r'(?=$|[\s，,。；;、（）()]|等|四大板块|四项)')
_GENERIC_COMPETITION = re.compile(
    r'(?:(?:全国|全市|全省|国家级|省级|市级|国际|校园|学校|校内|校际|青少年|中小学|学生|儿童|成人|中学生|小学生|大学生|'
    r'机器人|编程|数学|英语|科学|科技|人工智能|AI|体育|篮球|足球|作文|创新|创业|知识|白名单))*'
    r'(?:大赛|比赛|赛事|竞赛|挑战赛|锦标赛|联赛)', re.I)
_QUALIFICATIONS = re.compile(
    r'(?:国家(?:级)?|省级|市级)?(?:高新技术企业|专精特新(?:小巨人|中小)?企业|科技型中小企业|创新型中小企业|'
    r'瞪羚企业|独角兽企业|企业技术中心|工程技术研究中心)|教育部白名单(?:赛事|项目)?')
_COVERAGE_NUMBER = r'(?:全国|全省|全市)?(?:超过|逾|超|近|约)?[0-9一二三四五六七八九十百千万两,，]+(?:余|多|以上|\+)?(?:所|家|个)'
_COVERAGE_ORG = r'(?:中小学校|中小学|高等学校|公办学校|民办学校|学校|医院|教育机构|医疗机构|机构|企业|单位)'
_COVERAGE = re.compile(r'(?:累计(?:已)?|已累计|现已|目前已|已|先后)(?:服务|覆盖|接入|合作)\s*'
                       r'(?P<value>' + _COVERAGE_NUMBER + _COVERAGE_ORG + r')')
_COVERAGE_LABEL = re.compile(r'(?:累计服务|已服务|覆盖|合作)(?:学校|医院|机构)(?:数量|数|规模)\s*[:：]\s*'
                             r'(?P<value>' + _COVERAGE_NUMBER + r'(?:' + _COVERAGE_ORG + r')?)')
_COVERAGE_POSTFIX = re.compile(r'(?:累计|现已|已|先后)?(?:服务|覆盖|接入|合作)' + _COVERAGE_ORG +
                               r'\s*(?P<value>' + _COVERAGE_NUMBER + r')')
_COVERAGE_REGIONS = re.compile(r'(?:已|现已|累计)?覆盖\s*(?P<value>' + _COVERAGE_NUMBER +
                               r'(?:省区市|省市区|省市|省份|省|自治区|城市|地市|地区))')
_ASSOCIATION_APPOINTMENT = re.compile(
    r'(?P<value>(?:中国|全国|[\u3400-\u9fff]{2,8}(?:省|市|区))[^\n\r，,。；;]{2,50}?'
    r'(?:协会|学会|联合会)[^\n\r，,。；;]{0,65}?(?:实施运营单位|实施单位|运营单位|授权单位|指定单位|会员单位))')
_HONORS = re.compile(r'(?:曾获(?:得)?|获得|获评|荣获|被授予|入选)\s*[“"《]?'
                     r'(?P<value>(?:(?!\d\s*[万亿]?元)[^\n\r，,。；;“”"《》]){2,70}?'
                     r'(?:一等奖|二等奖|三等奖|特等奖|金奖|银奖|铜奖|荣誉称号|优秀企业|示范企业))')
_DEEP_KINDS = {'资质头衔', '机构覆盖规模', '荣誉'}

# Only an explicit project declaration establishes a repository identity. Other
# owner/repository pairs in a plan are commonly public dependencies or sources.
_REPO_LABEL = r'(?:本项目|项目|代码|源码)?仓库(?:地址)?'
_DECLARED_REPO = re.compile(
    r'(?:^|(?<=[。；;，,]))[ \t]*(?:[-+*>][ \t]+)?(?:\*\*)?'
    r'(?:' + _REPO_LABEL + r'(?:\*\*)?[ \t]*[:：](?:\*\*)?[ \t]*(?:\[[^\]\r\n]*\]\([ \t]*)?'
    r'|\[' + _REPO_LABEL + r'\]\([ \t]*|项目[ \t]+(?=`))'
    r'[`<]?(?:https?://[A-Za-z0-9.-]+(?::[0-9]+)?/)?(?P<repo>[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*)', re.M)


def _repo_pattern(name):
    # Accept a clone suffix or sentence punctuation, but not a longer slug.
    return (r'(?<![A-Za-z0-9_.-])' + re.escape(name)
            + r'(?=(?i:\.git)?(?:$|[^A-Za-z0-9_.-]|\.(?![A-Za-z0-9_.-])))')


def _project_metadata_lines(text):
    """Skip fenced examples and reference sections when establishing project ownership."""
    fence = ''
    reference_level = 0
    for line in text.splitlines():
        stripped = line.strip()
        if fence:
            if stripped.startswith(fence) and not stripped.strip(fence[0]):
                fence = ''
            continue
        marker = re.match(r'`{3,}|~{3,}', stripped)
        if marker:
            fence = marker.group()
            continue
        heading = re.match(r'(#{1,6})[ \t]+(.+)', stripped)
        if heading:
            level = len(heading[1])
            if not reference_level or level <= reference_level:
                reference = re.search(r'第三方|参考(?:依赖|资料|链接|项目|文献)|(?:外部|公共|开源)依赖|示例|举例'
                                      r'|^(?:参考|依赖(?:清单)?|References|Dependencies)\s*#*$', heading[2], re.I)
                reference_level = level if reference else 0
        if not reference_level:
            yield line


def _declared_repositories(text):
    if not ('仓库' in text or '项目' in text):
        return set()
    return {re.sub(r'\.git$', '', match['repo'].rstrip('.'), flags=re.I)
            for line in _project_metadata_lines(text) for match in _DECLARED_REPO.finditer(line)}


def _name_boundaries(name, pattern):
    if re.match('[A-Za-z0-9]', name):
        pattern = r'(?<![A-Za-z0-9])' + pattern
    if re.search('[A-Za-z0-9]$', name):
        pattern += r'(?![A-Za-z0-9])'
    return pattern


def _literal_pattern(value, kind):
    if kind == '仓库':
        return _repo_pattern(value)
    if kind == '专名':
        return _name_boundaries(value, re.escape(value))
    return re.escape(value)


def _generic_organization(value):
    stripped = _GENERIC_ORG_PREFIX.sub('', value)
    quantified_category = re.search(r'[0-9一二三四五六七八九十百千万两]+(?:余|多)?(?:所|家|个)'
                                     + _GENERIC_ORG.pattern + r'$', value)
    categories = re.split(r'以及|和|与|及|或', value)
    # Only a list made entirely of generic categories is generic; keep named organizations private.
    coordinated = len(categories) > 1 and all(_generic_organization(part) for part in categories)
    return value in _GENERIC_VALUES or bool(_GENERIC_ORG.fullmatch(stripped) or quantified_category or coordinated)


def _specific_name(value):
    return (len(value) >= 2 and value not in _GENERIC_VALUES
            and not _generic_organization(value) and not _GENERIC_PRODUCT.fullmatch(value)
            and not re.fullmatch(r'[\d\s.\-/]+', value))


_PERSON_NON_NAMES = set('陈述 说明 申请 请求 费用 金额 日期 通知 材料 文件 资料 合同 协议 证明 证据 报告 收据 回执 订单 快递 包裹 法院 原告 被告 双方 客户 员工 股东 收款人 付款人 签收人 经办人 联系人 申请人 被申请人 委托方 受托方 工作人员 向东 平安'.split())


def _person_name(value):
    value=re.sub(r'\s+','',value)
    return (_specific_name(value) and value not in _PERSON_NON_NAMES and not value.startswith('许多')
            and not re.search(r'经理|主管|主任|律师|法官|人员|先生|女士|总$',value)
            and not re.fullmatch(r'周[一二三四五六日天末]',value))


def _product_identity(value, known=()):
    value = _ENTITY_PREFIX.sub('', value)
    if not _specific_name(value) or re.search(r'(?:重新|再次|继续)(?:训练|微调)(?:大模型)?$', value):
        return None
    # Keep the generic suffix in the sentence, so the full name and a named
    # module share one reversible identity instead of inventing several objects.
    if value.endswith('大模型') and _specific_name(value[:-3]):
        value = value[:-3]
    # Prefer established names over a regex's longer grammatical phrase.
    for identity in sorted(known, key=len, reverse=True):
        if value.endswith(identity):
            return identity
    if re.search(r'不得|不应|不使用|并非|必须|不能|禁止|应当|本项目|该系统', value) or value.startswith(('将', '就')):
        return None
    return value


_PROJECT_FIELD = re.compile(r'[ \t>]*(?:[-+*][ \t]+)?(?:\*\*)?(适用产品|产品名称|(?:本)?项目(?:名称|名|代号))'
                            r'(?:\*\*)?[ \t]*[:：](?:\*\*)?[ \t]*(.{1,160})')
_PROJECT_NAME_VALUE = re.compile(r'[\u3400-\u9fffA-Za-z0-9][\u3400-\u9fffA-Za-z0-9 ._+-]{0,46}[\u3400-\u9fffA-Za-z0-9]')


def _project_spelling(name):
    parts = re.split(r'[ \t]+|(?<=[A-Za-z0-9])(?=[\u3400-\u9fff])|(?<=[\u3400-\u9fff])(?=[A-Za-z0-9])', name)
    return _name_boundaries(name, r'[ \t]*'.join(map(re.escape, parts)))


def _plan_project_names(text, repos, fields):
    scopes = []
    names = set()
    for field in fields.values():
        scopes.append(field[2].split('；')[0].split(';')[0])
        # A simple name/code field stands on its own, but "适用产品" can be an entire description.
        if field[1] == '适用产品':
            continue
        value = field[2].strip().rstrip('。；;').strip().strip('*`"“”「」《》').strip()
        if (_PROJECT_NAME_VALUE.fullmatch(value)
                and _specific_name(value) and value not in {'待定', '待填写', '待补充', '待确认', '暂无', '未命名'}):
            names.add(value)
    heading = re.match(r'\s*#[ \t]+(?P<name>[\u3400-\u9fffA-Za-z0-9. \t-]{2,48}?)'
                       r'(?P<subtitle>[:：][^\r\n]{0,160}(?:计划|方案|Implementation Plan)[^\r\n]{0,48})'
                       r'(?=\r?$)', text, re.M | re.I)
    if not heading:
        return names
    name = heading['name'].strip()
    body = text[heading.end():]
    if scopes:
        # A product scope can confirm the base name separately from its edition.
        base = re.sub(r'(?:个人[\u3400-\u9fff]{0,6}|企业|专业|桌面|社区|标准)版$', '', name)
        if any(base.replace(' ', '') in scope.replace(' ', '') for scope in scopes):
            name = base
    if not _specific_name(re.sub(r'[ \t]', '', name)):
        return names
    spelling = _project_spelling(name)
    # A self-reference alone could just be the subject of someone else's plan.
    distinct = (re.search('[A-Za-z]', name) and re.search(_HAN, name)) or re.search('[a-z][A-Z]', name)
    reference = r'《' + spelling + r'(?:[_-][^《》\r\n]{1,120}\.md|' + re.escape(heading['subtitle']) + r')》'
    if (repos and distinct and re.search(reference, body)) or any(re.search(spelling, scope) for scope in scopes):
        names.add(name)
    return names


def _profile_quantity(text, start):
    clause = re.split(r'[。；;\n]', text[max(0, start-200):start])[-1]
    return not re.search(r'本合同|本协议|本项目|本次|本期|约定|交付|履行|验收|应当|必须|计划', clause)


def _labelled_numbers(text):
    identifiers = text.translate(_IDENTIFIER_VIEW)
    for match in _LABELED_PHONE.finditer(identifiers):
        yield text[match.start('value'):match.end('value')], '电话'
    for match in _LABELED_NUMBERS.finditer(identifiers):
        if re.fullmatch(r'(?:19|20)\d\d-\d{1,2}-\d{1,2}', match['value']):
            continue
        label = match['label']
        kind = ('身份证' if '身份' in label else '证件号' if '证件' in label else
                '组织代码' if '信用代码' in label else '护照' if '护照' in label else '银行账号')
        yield text[match.start('value'):match.end('value')], kind


def _candidates(text, custom_terms, privacy_mode='standard', *, markdown=False):
    found = {}
    references = set()
    # Blank paired delimiters in the matching view; group offsets still index the source.
    field_text = text
    if markdown:
        field_text = _MD_INLINE.sub(
            lambda m: ' ' * len(m['mark']) + m['body'] + ' ' * len(m['mark']), text)
        # A cell delimiter ends an inline field just like a semicolon. Keep offsets intact.
        field_text = ''.join(re.sub(r'(?<!\\)\|', '；', line) if table else line
                             for line, table in _markdown_lines(field_text))

    def original_field(match, value):
        start = match.start('value') + match['value'].index(value)
        return text[start:start + len(value)]

    def add(value, kind):
        value = value.strip()
        if value and (kind == '自定义' or not (_EMPTY_FORM_VALUE.fullmatch(value) or _FORM_PROMPT.fullmatch(value))):
            found.setdefault(value, kind)

    for term in custom_terms:
        add(unicodedata.normalize('NFC', term), '自定义')
    repos = _declared_repositories(text)
    for repo in sorted(repos):
        add(repo, '仓库')
    identifiers = text.translate(_IDENTIFIER_VIEW)
    for kind, pattern in _PATTERNS:
        for match in pattern.finditer(identifiers):
            start, end = match.span(match.lastgroup or 0)
            # Restrict only the phone heuristic. An actual contact elsewhere,
            # an existing mapping or a custom term still masks every occurrence.
            if (kind == '电话' and re.fullmatch(r'1[3-9]\d{9}', identifiers[start:end])
                    and _BUSINESS_REFERENCE.search(identifiers, max(0, start-24), start)):
                references.add(text[start:end])
                continue
            add(text[start:end], kind)
    for value, kind in _labelled_numbers(text):
        add(value, kind)
    for match in _ORGANIZATIONS.finditer(text):
        value = re.sub(r'^(?:本合同由|甲方|乙方|原告|被告|申请人|被申请人|与|和|向|由|及)+', '', match.group())
        if value.count('\n')<=1 and not _generic_organization(re.sub(r'\s+','',value)):
            add(value, '组织')
    for value in _labelled_names(text):
        add(value, '姓名')
    for match in _TITLE_NAMES.finditer(text):
        if _field_name(match['value']):
            add(match['value'], '姓名')
    for pattern in _CONTEXT_NAMES:
        for match in pattern.finditer(text):
            value=match['value']
            if _person_name(value):
                add(value,'姓名')
    project_fields = {line: field for line in _project_metadata_lines(text) if (field := _PROJECT_FIELD.match(line))} \
        if '项目' in text or '产品' in text else {}
    for name in _plan_project_names(text, repos, project_fields):
        add(name, '专名')
    for pattern in (_NAMED_LABELLED, _NAMED_QUOTED, _NAMED_AFTER_QUOTE):
        for match in pattern.finditer(field_text):
            if markdown and pattern is _NAMED_LABELLED and match.group().startswith('产品名称'):
                start = text.rfind('\n', 0, match.start()) + 1
                end = text.find('\n', match.start())
                line = text[start:end if end >= 0 else None].rstrip('\r')
                if _PROJECT_FIELD.match(line) and line not in project_fields:
                    continue
            value = match['value'].strip()
            identity = _product_identity(value)
            if identity:
                add(original_field(match, identity), '专名')
    for match in sorted(_NAMED_BARE.finditer(text), key=lambda match: len(match['value'])):
        value = _ENTITY_PREFIX.sub('', match['value'])
        value = value if match['suffix'] == '品牌' else value + match['suffix']
        identity = _product_identity(value, [name for name, kind in found.items() if kind == '专名'])
        if identity:
            add(identity, '专名')
    for match in _FILING_NUMBER.finditer(text):
        if re.search(r'\d', match['value']):
            add(match['value'], '备案编号')
    for pattern in (_COMPETITION, _BARE_COMPETITION):
        for match in pattern.finditer(text):
            if not _GENERIC_COMPETITION.fullmatch(match['value']):
                add(match['value'], '赛事')
    if privacy_mode == 'deep':
        for match in _QUALIFICATIONS.finditer(text):
            add(match.group(), '资质头衔')
        for match in _ASSOCIATION_APPOINTMENT.finditer(text):
            add(match['value'], '资质头衔')
        for pattern in (_COVERAGE, _COVERAGE_LABEL, _COVERAGE_POSTFIX, _COVERAGE_REGIONS):
            for match in pattern.finditer(text):
                if _profile_quantity(text, match.start()):
                    add(match['value'], '机构覆盖规模')
        for match in _HONORS.finditer(text):
            # A leading award year/date is still a date, not a name to conceal.
            value = re.sub(r'^\d{4}年(?:\d{1,2}月(?:\d{1,2}日)?)?(?:度)?\s*', '', match['value'])
            if not re.search(r'\d{4}[-/年]\d{1,2}', value):
                add(value, '荣誉')
    for match in _ADDRESSES.finditer(field_text):
        value = match['value'].strip()
        add(original_field(match, value), '地址')
    for match in _STREET.finditer(text):
        add(match.group(), '地址')
    # Unlabelled long numbers: Luhn filters obvious dates/amounts; labeled account
    # numbers above deliberately need no checksum so OCR errors are still masked.
    for match in re.finditer(r'(?<!\d)[3-6]\d{15,18}(?!\d)', identifiers):
        if re.match(r'\s*(?:元|万元|亿元)', text[match.end():]):
            continue
        digits = [int(c) for c in match.group()]
        total = sum((n * 2 - 9 if n * 2 > 9 else n * 2) if i % 2 else n
                    for i, n in enumerate(reversed(digits)))
        if total % 10 == 0:
            add(text[match.start():match.end()], '银行账号')
    return found, references


_MD_ORG_LABEL = r'(?:机构|公司|单位)名称'
_MD_FIELD_LABEL = re.compile('|'.join((_PERSON_LABEL, _NUMBER_LABEL, _PHONE_LABEL, _ADDRESS_LABEL, _NAMING_LABEL, _MD_ORG_LABEL)))
_MD_NON_NAMES = {'待填', '待填写', '未填写', '请填写', '待补充', '待提供', '未提供', '待确认', '不详',
                 '尚未确定', '未确定', '待确定', '拒绝出庭', '未出庭', '已出庭', '未到庭', '已到庭',
                 '请输入', '请填写姓名', '请输入姓名', '电话', '手机', '邮箱', '地址', '备注'}
_MD_INLINE = re.compile(r'(?P<mark>\*{1,3}|__|`{1,3})(?P<body>[^*_`\n]+?)(?P=mark)')
_MD_DIVIDER = re.compile(r'\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*')


def _field_name(value):
    compact = re.sub(r'\s+', '', value)
    return (_specific_name(compact) and compact not in _MD_NON_NAMES
            and not _MD_FIELD_LABEL.fullmatch(compact) and not _FORM_PROMPT.fullmatch(compact)
            and not compact.endswith(('先生', '女士')))


def _labelled_names(text):
    for match in _LABEL_NAMES.finditer(text):
        value = re.sub(r'(先生|女士)$', '', match['value']).rstrip()
        if value.count('\n') > 1 or not _field_name(value):
            continue
        yield value
        end = match.end()
        while text.startswith('、', end):
            following = re.match(r'、[ \t]*(' + _CONTEXT_PERSON + r')(?=$|[\s，。；、,;])', text[end:end+20])
            if not following or not _person_name(following[1]):
                break
            yield following[1]
            end += following.end()


def _markdown_lines(text):
    lines = text.splitlines(keepends=True)
    table = False
    for index, line in enumerate(lines):
        table = '|' in line and (table or line.strip().startswith('|') or line.strip().endswith('|') or
                                 (index + 1 < len(lines) and bool(_MD_DIVIDER.fullmatch(lines[index + 1]))))
        yield line, table


_AMOUNT_COLUMNS = {label + unit for label in ('金额', '单价', '总价', '付款金额', '合同金额',
                   '交易金额', '收入金额', '支出金额', '余额', '账户余额', '借方发生额', '贷方发生额')
                   for unit in ('', '（元）', '(元)')}
_TABLE_COLUMNS = _AMOUNT_COLUMNS | set('序号 编号 工号 性别 年龄 出生日期 日期 邮箱 电子邮箱 部门 行业 职务 职位 备注 '
                                      '类型 类别 数量 比例 状态 证件类型'.split())


def _field_rows(lines, delimiter):
    if delimiter == ',':
        reader = csv.reader(lines)
        start = 0
        # The upload worker has already checked and loaded this document. A single
        # quoted note may be larger than the CSV module's default 128 KiB limit.
        limit = csv.field_size_limit()
        try:
            csv.field_size_limit(max(limit, sum(map(len, lines))))
            for row in reader:
                yield row, ''.join(lines[start:reader.line_num])
                start = reader.line_num
        finally:
            csv.field_size_limit(limit)
    else:
        for line in lines:
            yield line.split('\t') if delimiter else None, line


def _table_fields(text, delimiter, amount_spans):
    # Keep offsets in the original text. CSV records can include quoted commas and newlines.
    lines = text.splitlines(keepends=True)
    headers = []
    offset = 0
    rows = chain(_field_rows(lines, delimiter), [(None, '')])
    for index, ((row, line), (following, _)) in enumerate(pairwise(rows)):
        start, offset = offset, offset + len(line)
        if not delimiter:
            plain = _MD_INLINE.sub(r'\g<body>', line)
            if plain != line and (':' in plain or '：' in plain):
                yield plain, line, ''
            if '|' not in plain:
                headers = []
                continue
            if _MD_DIVIDER.fullmatch(plain):
                continue
            row = re.split(r'(?<!\\)\|', plain.strip().removeprefix('|').removesuffix('|'))
            heading = index + 1 < len(lines) and '|' in lines[index + 1] and _MD_DIVIDER.fullmatch(lines[index + 1])
        elif len(row) < 2:
            headers = []
            continue
        cells = [cell.strip() for cell in row]
        labels = [cell.rstrip(':：').strip() for cell in cells]
        if delimiter:
            # Adjacent column names distinguish headers from alternating label/value pairs.
            known = [label in _TABLE_COLUMNS or _MD_FIELD_LABEL.fullmatch(label) for label in labels]
            heading = any(a and b for a, b in zip(known, known[1:]))
            # With custom columns the only familiar header may be 姓名. Check the
            # cell directly below it before treating its neighbour as a name.
            if not heading and following and len(following) == len(labels):
                heading = any(re.fullmatch(_PERSON_LABEL, label)
                              and re.fullmatch(_CONTEXT_PERSON, cell.strip())
                              and _person_name(cell.strip()) and _field_name(cell.strip())
                              for label, cell in zip(labels, following))
        if heading:
            headers = labels
            continue
        for label, value in zip(labels[::2], cells[1::2]):
            if _MD_FIELD_LABEL.fullmatch(label):
                yield label + '：' + value, line, label
        if len(cells) == len(headers):
            cursor = 0
            for label, value in zip(headers, cells):
                position = line.find(value, cursor)
                if position >= 0:
                    cursor = position + len(value)
                    if label in _AMOUNT_COLUMNS and value.isdecimal():
                        amount_spans.add((start + position, start + cursor))
                if _MD_FIELD_LABEL.fullmatch(label):
                    yield label + '：' + value, line, label


_JSON_FIELD = re.compile(r'("(?:[^"\\]|\\.)*")\s*:\s*("(?:[^"\\]|\\.)*"|\d+)')


def _json_fields(text, amount_spans):
    # Keep duplicate keys, whitespace and the exact escape sequences for restoration.
    for match in _JSON_FIELD.finditer(text):
        key, raw = match.groups()
        quoted = raw.startswith('"')
        try:
            label = json.loads(key).strip()
            literal = raw[1:-1] if quoted else raw
            if label in _AMOUNT_COLUMNS and literal.isdecimal():
                amount_spans.add((match.start(2) + quoted, match.end(2) - quoted))
            if _MD_FIELD_LABEL.fullmatch(label):
                value = json.loads(raw) if quoted else raw
                yield label + '：' + value, literal, label
        except json.JSONDecodeError:
            continue


def _redact(text, custom_terms, mapping_path, privacy_mode='standard', *, markdown=False, delimiter=None, json_file=False):
    # Office readers use tabs to delimit cells. An inline field must stop at its cell edge.
    scan = text.replace('\t', '；') if delimiter == '\t' else text
    candidates, references = _candidates(scan, custom_terms, privacy_mode, markdown=markdown)
    if delimiter == '\t':
        # Some OCR streams separate individual name characters with tabs.
        for value in _labelled_names(text):
            if re.fullmatch(_HAN + r'(?:\t' + _HAN + r'){1,3}', value):
                candidates.setdefault(value, '姓名')
    amount_spans = set()
    if markdown or delimiter or json_file:
        fields = _json_fields(text, amount_spans) if json_file else _table_fields(text, delimiter, amount_spans)

        def add_field(line, value, kind):
            if value in line:
                candidates.setdefault(value, kind)
            elif json_file and '\\' in line:
                candidates.setdefault(line, kind)

        for field, line, label in fields:
            if label and not re.fullmatch(_PERSON_LABEL + '|' + _NUMBER_LABEL + '|' + _PHONE_LABEL, label):
                value = field.partition('：')[2].strip()
                if (value not in _MD_NON_NAMES and not _EMPTY_FORM_VALUE.fullmatch(value)
                        and not _MD_FIELD_LABEL.fullmatch(value) and _specific_name(value)):
                    kind = '地址' if re.fullmatch(_ADDRESS_LABEL, label) else (
                        '组织' if re.fullmatch(_MD_ORG_LABEL, label) else '专名')
                    add_field(line, value, kind)
            for value, kind in _labelled_numbers(field):
                add_field(line, value, kind)
            for value in _labelled_names(field):
                add_field(line, value, '姓名')
    with closing(sqlite3.connect(io_path(mapping_path), timeout=60)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        db.execute('CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL)')
        db.execute('CREATE TABLE IF NOT EXISTS replacements(original TEXT PRIMARY KEY,kind TEXT NOT NULL,token TEXT UNIQUE NOT NULL)')
        prefix_row = db.execute("SELECT value FROM metadata WHERE key='prefix'").fetchone()
        prefix = prefix_row[0] if prefix_row else uuid4().hex[:12]
        if '【脱敏-' + prefix + '-' in text:
            # Existing placeholders in a source would make local restoration ambiguous.
            raise PrivacyError('INVALID_INPUT')
        db.execute("INSERT OR IGNORE INTO metadata VALUES('prefix',?)", (prefix,))
        rows = db.execute('SELECT original,kind,token FROM replacements').fetchall()
        mapping = {original: token for original, _, token in rows}
        kinds = {original: kind for original, kind, _ in rows}
        if references:
            # Formatting must not expose a known contact as a business reference.
            phones = {re.sub(r'\D', '', value.translate(_IDENTIFIER_VIEW))[-11:]
                      for value, kind in (kinds | candidates).items() if kind == '电话'}
            for number in references:
                if number.translate(_IDENTIFIER_VIEW) in phones:
                    candidates.setdefault(number, '电话')
        # Formatting variants get separate reversible tokens; only an established identity supplies their letters.
        for original,kind in (kinds | candidates).items():
            if kind == '地址' and (boundary := _NEXT_COLUMN.search(original)):
                address = original[:boundary.start()].strip()
                if address in text and address and not (_EMPTY_FORM_VALUE.fullmatch(address) or _FORM_PROMPT.fullmatch(address)):
                    candidates.setdefault(address, kind)
            if kind == '仓库':
                for match in re.finditer(_repo_pattern(original), text, re.I | re.ASCII):
                    candidates.setdefault(match.group(), kind)
                continue
            if (kind == '专名' and _PROJECT_NAME_VALUE.fullmatch(original)
                    and re.search('[A-Za-z0-9]', original) and re.search(_HAN, original)
                    and _product_identity(original) == original):
                for match in re.finditer(_project_spelling(original), text):
                    candidates.setdefault(match.group(), kind)
                continue
            compact=re.sub(r'\s+','',original)
            if kind not in {'姓名','组织'} or not 2<=len(compact)<=(4 if kind=='姓名' else 80):
                continue
            if not (_field_name(compact) if kind=='姓名' else not _generic_organization(compact)):
                continue
            variant=re.compile(_OCR_GAP.join(re.escape(character) for character in compact))
            for match in variant.finditer(text):
                if match.group().count('\n')<=1:
                    candidates.setdefault(match.group(),kind)
        for original, kind in candidates.items():
            if original not in mapping:
                token = '【脱敏-' + prefix + '-' + kind + '-' + str(len(mapping) + 1) + '】'
                db.execute('INSERT INTO replacements VALUES(?,?,?)', (original, kind, token))
                mapping[original] = token
                kinds[original] = kind
        def active(original):
            if original in candidates:
                return True
            kind = kinds[original]
            # Keep the dictionary for restoration/token stability, but never let
            # old generic errors, removed custom terms or a deep run change this
            # upload's mode. Confirmed names still carry across case documents.
            if kind in _DEEP_KINDS or kind == '自定义' or _EMPTY_FORM_VALUE.fullmatch(original) or _FORM_PROMPT.fullmatch(original):
                return False
            if kind == '地址' and _NEXT_COLUMN.search(original):
                return False
            if markdown and kind in {'地址', '专名'} and original.strip('*_`') != original:
                return False
            if kind == '组织':
                return not _generic_organization(re.sub(r'\s+','',original))
            if kind == '专名':
                known = [name for name, category in candidates.items() if category == '专名' and name != original]
                return _product_identity(original, known) == original
            if kind == '姓名':
                return _field_name(original)
            return True
        relevant = [original for original in mapping if original in text and active(original)]
        if not relevant:
            return text, 0
        custom = {unicodedata.normalize('NFC', term.strip()) for term in custom_terms}
        pattern = re.compile('|'.join(
            _literal_pattern(value, '自定义' if value in custom else candidates.get(value, kinds[value]))
            for value in sorted(relevant, key=lambda value: (-len(value), value))))
        count = 0
        def replace(match):
            nonlocal count
            original = match.group()
            # The same count can describe a company profile and a contractual
            # obligation. A global dictionary must not erase the latter.
            if (original not in custom and candidates.get(original, kinds[original]) == '机构覆盖规模'
                    and not _profile_quantity(text, match.start())):
                return original
            if original not in custom and candidates.get(original, kinds[original]) in {'身份证', '证件号', '电话', '银行账号'}:
                before = text[max(0, match.start()-16):match.start()]
                after = text[match.end():]
                if markdown:
                    before = re.sub(r'[*_`]', '', before)
                    after = after.lstrip(' *_`\t')
                if (match.span() in amount_spans or re.match(r'\s*(?:元|万元|亿元)', after)
                        or re.search(r'(?:金额|余额|价款|人民币|RMB|CNY|[￥¥])\s*[:：]?\s*$', before)):
                    return original
            count += 1
            return mapping[original]
        return pattern.sub(replace, text), count


def prepare_upload(source_path, vault_dir, document_id=None, custom_terms=None, context_id=None, workspace_dir=None,
                   privacy_mode='standard', review=False, owner_scope=None):
    """Return only safe-copy metadata. Original, mapping and index stay private.

    The caller must keep the vault and upload staging outside every model-accessible
    directory, and copy ONLY safe_path to its attachment store after status=ready.
    A context_id is an explicit per-case/batch boundary, never an automatic history.
    """
    safe_path = None
    try:
        if not isinstance(source_path, str) or not isinstance(vault_dir, str):
            raise PrivacyError('INVALID_INPUT')
        if privacy_mode not in ('standard', 'deep') or not isinstance(review, bool):
            raise PrivacyError('INVALID_INPUT')
        source, vault = Path(source_path), Path(vault_dir)
        if not source.is_absolute() or not vault.is_absolute():
            raise PrivacyError('INVALID_INPUT')
        _reject_links(source)
        _reject_links(vault)
        source, vault = source.resolve(), vault.resolve()
        workspace = Path(workspace_dir).resolve() if workspace_dir else Path(__file__).resolve().parents[1] / 'workspace'
        if vault.is_relative_to(workspace) or workspace.is_relative_to(vault):
            raise PrivacyError('VAULT_BOUNDARY')
        if not source.is_file():
            raise PrivacyError('INVALID_INPUT')
        if source.suffix.lower() not in SUPPORTED:
            raise PrivacyError('UNSUPPORTED_FORMAT')
        if custom_terms is None:
            custom_terms = []
        if not isinstance(custom_terms, list) or any(not isinstance(term, str) or not term.strip() for term in custom_terms):
            raise PrivacyError('INVALID_INPUT')
        if context_id is not None and (not isinstance(context_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', context_id)):
            raise PrivacyError('INVALID_INPUT')
        identifier = str(UUID(document_id)) if document_id is not None else str(uuid4())
        vault.mkdir(parents=True, exist_ok=True)
        documents = _private_child(vault, 'documents')
        documents.mkdir(exist_ok=True)
        document_dir = _private_child(vault, 'documents', identifier)
        try:
            document_dir.mkdir()
        except FileExistsError:
            raise PrivacyError('DOCUMENT_EXISTS') from None
        original = document_dir / ('original' + source.suffix.lower())
        digest = _copy_original(source, original)
        manifest = {
            'document_id': identifier, 'original_path': str(source), 'sha256': digest,
            'context_hash': hashlib.sha256(context_id.encode()).hexdigest() if context_id else None,
            'privacy_mode': privacy_mode,
            'owner_scope': owner_scope,
        }
        manifest_path = document_dir / 'manifest.json'
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False), encoding='utf-8')
        text = _extract(document_dir, original)
        mapping_path = document_dir / 'mapping.sqlite'
        if context_id:
            contexts = _private_child(vault, 'contexts')
            contexts.mkdir(exist_ok=True)
            context_dir = _private_child(vault, 'contexts', hashlib.sha256(context_id.encode()).hexdigest())
            context_dir.mkdir(exist_ok=True)
            mapping_path = _private_child(vault, 'contexts', context_dir.name, 'mapping.sqlite')
        markdown = original.suffix == '.md'
        json_file = original.suffix == '.json'
        delimiter = ',' if original.suffix == '.csv' else '\t' if '\t' in text and not (markdown or json_file) else None
        safe, count = _redact(text, custom_terms, mapping_path, privacy_mode, markdown=markdown, delimiter=delimiter,
                              json_file=json_file)
        safe_dir = _private_child(vault, 'safe')
        safe_dir.mkdir(exist_ok=True)
        # The output name never incorporates a source name, case name or supplied id.
        display_name = ('深度脱敏文字-' if privacy_mode == 'deep' else '脱敏文字-') + uuid4().hex[:16] + '.txt'
        safe_path = _private_child(vault, 'safe', display_name)
        with safe_path.open('x', encoding='utf-8', newline='\n') as output:
            output.write(safe)
        manifest.update(safe_file=safe_path.relative_to(vault).as_posix(),
                        mapping_file=mapping_path.relative_to(vault).as_posix(), replacement_count=count)
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False), encoding='utf-8')
        warnings = list(WARNINGS)
        if privacy_mode == 'deep':
            warnings.append('深度脱敏另隐去资质头衔、机构覆盖规模与荣誉等间接标识；副本不能用于判断这些业务事实，请回看本机原件。')
        result = {'status': 'ready', 'safe_path': str(safe_path), 'display_name': display_name,
                  'privacy_mode': privacy_mode, 'replacement_count': count, 'warnings': warnings}
        if review:
            with closing(sqlite3.connect(io_path(mapping_path))) as db:
                replacements = [{'original': value, 'token': token} for value, token in
                                db.execute('SELECT original,token FROM replacements') if token in safe]
            preview = {'document_id': identifier, 'review_token': uuid4().hex,
                       'original_text': text, 'safe_text': safe, 'display_name': display_name,
                       'privacy_mode': privacy_mode, 'replacement_count': count,
                       'replacements': replacements, 'warnings': warnings}
            if original.suffix in _EXPORT_FORMAT:
                preview['export_format'] = _EXPORT_FORMAT[original.suffix]
            review_path = document_dir / 'review.json'
            review_path.write_text(json.dumps(preview, ensure_ascii=False), encoding='utf-8')
            result['review_path'] = str(review_path)
        return result
    except Exception as error:
        if safe_path is not None and safe_path.exists():
            safe_path.unlink(missing_ok=True)
        code = error.code if isinstance(error, PrivacyError) else 'PARSE_FAILED'
        return {'status': 'failed', 'error_code': code, 'error': ERRORS[code], 'warnings': []}


def _export_review(vault, document, preview, text, export_format, revision):
    manifest = json.loads(_private_child(document, 'manifest.json').read_text(encoding='utf-8'))
    suffix = Path(manifest['original_path']).suffix.lower()
    if export_format not in ('docx', 'pdf') or _EXPORT_FORMAT.get(suffix) != export_format:
        raise PrivacyError('INVALID_INPUT')
    source = _private_child(document, 'original' + suffix)
    with source.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != manifest['sha256']:
            raise PrivacyError('SOURCE_CHANGED')
    exports = _private_child(vault, 'exports')
    exports.mkdir(exist_ok=True)
    name = f'已复核脱敏-{revision}.{export_format}'
    target = _private_child(exports, name)
    target.touch(exist_ok=False)
    try:
        if export_format == 'docx':
            from privacy_word_export import write_reviewed_word as write_document
        else:
            from privacy_pdf_export import write_reviewed_pdf as write_document
        layout = write_document(source, preview['original_text'], text, target)
        if layout not in ('layout', 'reflow') or not target.stat().st_size:
            raise PrivacyError('EXPORT_FAILED')
        return {'status': 'ready', 'safe_path': str(target), 'display_name': name,
                'privacy_mode': preview['privacy_mode'], 'revision': revision, 'layout': layout}
    except Exception:
        target.unlink(missing_ok=True)
        raise PrivacyError('EXPORT_FAILED') from None


def finalize_review(vault_dir, document_id, review_token, text, manual_replacements=None, workspace_dir=None,
                    export_format=None):
    """Store a new immutable reviewed copy; never rewrite the original or auto copy."""
    try:
        vault = Path(vault_dir)
        _reject_links(vault)
        vault = vault.resolve()
        workspace = Path(workspace_dir).resolve() if workspace_dir else Path(__file__).resolve().parents[1] / 'workspace'
        if vault.is_relative_to(workspace) or workspace.is_relative_to(vault):
            raise PrivacyError('VAULT_BOUNDARY')
        identifier = str(UUID(document_id))
        document = _private_child(vault, 'documents', identifier)
        review_path = _private_child(vault, 'documents', identifier, 'review.json')
        preview = json.loads(review_path.read_text(encoding='utf-8'))
        if not isinstance(review_token, str) or not hmac.compare_digest(review_token, preview['review_token']):
            raise PrivacyError('INVALID_INPUT')
        if not isinstance(text, str) or not text.strip() or '\x00' in text:
            raise PrivacyError('INVALID_INPUT')
        manual = manual_replacements if manual_replacements is not None else []
        if not isinstance(manual, list) or any(not isinstance(item, dict) or
                set(item) != {'original', 'token'} or not all(isinstance(v, str) and v for v in item.values())
                for item in manual):
            raise PrivacyError('INVALID_INPUT')
        revision = uuid4().hex
        if export_format is not None:
            return _export_review(vault, document, preview, text, export_format, revision)
        name = '已复核脱敏文字-' + revision[:16] + '.txt'
        safe = _private_child(vault, 'safe', name)
        record = {'document_id': identifier, 'revision': revision, 'safe_file': 'safe/' + name,
                  'sha256': hashlib.sha256(text.encode('utf-8')).hexdigest(),
                  'manual_replacements': manual, 'privacy_mode': preview['privacy_mode']}
        with safe.open('x', encoding='utf-8', newline='\n') as stream:
            stream.write(text)
        try:
            with Path(io_path(document / ('reviewed-' + revision + '.json'))).open('x', encoding='utf-8') as stream:
                json.dump(record, stream, ensure_ascii=False)
        except Exception:
            safe.unlink(missing_ok=True)
            raise
        return {'status': 'ready', 'safe_path': str(safe), 'display_name': name,
                'privacy_mode': preview['privacy_mode'], 'revision': revision}
    except Exception as error:
        code = error.code if isinstance(error, PrivacyError) else 'INVALID_INPUT'
        return {'status': 'failed', 'error_code': code, 'error': ERRORS[code], 'warnings': []}


@contextmanager
def _quiet_libraries():
    # Native OCR/PDF libraries may write to file descriptors, not Python streams.
    sys.stdout.flush()
    sys.stderr.flush()
    saved = [os.dup(1), os.dup(2)]
    try:
        with open(os.devnull, 'w') as sink:
            os.dup2(sink.fileno(), 1)
            os.dup2(sink.fileno(), 2)
            yield
    finally:
        try:
            sys.stdout.flush()
            sys.stderr.flush()
        finally:
            for target, descriptor in zip((1, 2), saved):
                os.dup2(descriptor, target)
                os.close(descriptor)


def main():
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    try:
        if len(sys.argv) > 1:
            parser = argparse.ArgumentParser(description='生成本机脱敏文字副本')
            parser.add_argument('--source', required=True)
            parser.add_argument('--vault', required=True)
            parser.add_argument('--workspace')
            parser.add_argument('--context-id')
            parser.add_argument('--privacy-mode', choices=('standard', 'deep'), default='standard')
            parser.add_argument('--term', action='append', default=[])
            arguments = parser.parse_args()
            payload = {'source_path': arguments.source, 'vault_dir': arguments.vault,
                       'workspace_dir': arguments.workspace, 'context_id': arguments.context_id,
                       'custom_terms': arguments.term, 'privacy_mode': arguments.privacy_mode}
        else:
            payload = json.load(sys.stdin)
        with _quiet_libraries():
            action = payload.pop('action', 'prepare')
            if action in {'realname-preview', 'realname-export'}:
                from realname_export import realname
                result = realname(action, **payload)
            elif action in {'prepare', 'confirm'}:
                result = finalize_review(**payload) if action == 'confirm' else prepare_upload(**payload)
            else:
                raise PrivacyError('INVALID_INPUT')
    except Exception:
        result = {'status': 'failed', 'error_code': 'INVALID_INPUT', 'error': ERRORS['INVALID_INPUT'], 'warnings': []}
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result['status'] == 'ready' else 1


if __name__ == '__main__':
    raise SystemExit(main())
