"""MCP stdio bridge; use the existing project Python runtime."""
import argparse
from io import BytesIO
from pathlib import Path
import json
import os
import subprocess
import sys
import sqlite3
from functools import wraps
from typing import Literal

from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from store import MaterialStore, MaterialNotRegistered

DEFAULT_WORKSPACE=Path(__file__).resolve().parents[1]/'workspace'
WordRevisionMode = Literal['original', 'accepted_view']
mcp=MCPServer('qx_materials',instructions=(
    '律师要代拟、提交或准备可编辑工作稿，即使没说文种名，先调用 list_document_templates(task=办事目标)。'
    '用返回的 current_case_id 调 get_case、read_case_material 读本案原件，按角色、程序阶段和请求自动选型，再传 template_id 查看字段。'
    '材料能确定的事实直接采用。只在文种有实质歧义、关键事实缺失或矛盾时问能区分的事实，回答后续办。'
    '信息足够就调用 generate_document_from_template(defer_formalities=true)，落款可待补。'
    '仅要求出稿时，取得成功回执即交付该 Word：按回执的完整 relative_path 链接成品，必要时 present。'
    '定稿前复核事项是留给承办律师的提示，单独的法条检索或研究只在任务确有需要时办理。'
    '纯咨询、审查或修订原稿照相应工具处理。材料仅在当前工作区与案件范围内分批读，PDF 按 next_page 续读。'
),log_level='WARNING')
store=None


def friendly_errors(function):
    @wraps(function)
    def wrapped(*args,**kwargs):
        try:
            result=function(*args,**kwargs)
            # Reader failures are recoverable, but must not appear as successful
            # MCP calls. Keep the original hint and metadata for the next attempt.
            if isinstance(result,dict) and result.get('error'):
                raise ToolError(json.dumps(result,ensure_ascii=False))
            return result
        except ValueError as error:raise ToolError(str(error)) from None
        except (OSError,sqlite3.Error):
            raise ToolError('本机文件或索引操作未完成，请检查磁盘空间、权限和文件是否仍存在。') from None
    return wrapped


@mcp.tool()
@friendly_errors
def list_materials(offset:int=0,limit:int=50)->dict:
    """列出工作区文档和图片，包含尚未导入的上传文件；分页不限制总数量。"""
    return store.list(offset,limit)


@mcp.tool()
@friendly_errors
def import_material(path:str)->dict:
    """注册工作区内材料，保留原路径与摘要。上传图片的 objects/哈希 路径没有扩展名也可直接导入，无需复制/改名或调用Windows工具；随后parse_material。文件改变后重新导入。"""
    return store.register(path)


@mcp.tool()
@friendly_errors
def parse_material(path:str,start_page:int=1,page_count:int=20,force_ocr:bool=False,revision_mode:str='original')->dict:
    """解析已导入材料。PDF、图片及多帧扫描件按next_page逐批读取；failed_pages可用start_page及page_count=1单独重试，其余已提取内容先用。本机OCR保留文字框和置信信息，DOCX表格保留行列与合并范围。修订视图original或accepted_view。"""
    if revision_mode not in {'original','accepted_view'}:raise ValueError('revision_mode 只能为 original 或 accepted_view。')
    try:
        with store.db() as db:store.current(path,db)
    except MaterialNotRegistered:
        store.register(path, if_missing=True)
    request={'workspace':str(store.root),'path':path,'start_page':start_page,'page_count':page_count,
             'force_ocr':force_ocr,'revision_mode':revision_mode}
    try:
        result=subprocess.run([sys.executable,str(Path(__file__).with_name('reader.py'))],
            input=json.dumps(request,ensure_ascii=False),text=True,encoding='utf-8',capture_output=True,
            timeout=600,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),
            env={**os.environ,'PYTHONIOENCODING':'utf-8'})
    except subprocess.TimeoutExpired:
        return {'error':'本批处理超过十分钟，原件保留。PDF请减小page_count继续；其他格式可转PDF逐页处理。'}
    if result.returncode:return {'error':'解析进程未完成，原件保留；可能内存不足或文件损坏。','exit_code':result.returncode}
    try:response=json.loads(result.stdout.strip().splitlines()[-1])
    except (ValueError,IndexError):return {'error':'解析进程返回异常，原件保留。'}
    return response['result'] if response['ok'] else {'error':response['error']}


@mcp.tool()
@friendly_errors
def read_material(path:str,start:int=0,limit:int=6,page:int|None=None,revision_mode:WordRevisionMode|None=None)->dict:
    """分页读取已解析材料的原文片段。PDF可指定page；Word可按revision_mode读取已解析的原始稿或接受修订稿。"""
    return store.read(path,start,limit,page,revision_mode=revision_mode)


@mcp.tool()
@friendly_errors
def search_materials(query:str,path:str|None=None,offset:int=0,limit:int=10)->dict:
    """检索所有已解析内容中的原词/短语（支持中文），返回位置和短摘录；更多结果按next_offset继续。"""
    return store.search(query,path,offset,limit)


def _draft_owner(ctx):
    from business_store import CaseStore
    meta = ctx.request_context.meta if ctx is not None else None
    owner = (meta or {}).get('qxProject')
    if owner is not None:
        cases = CaseStore(store)
        with cases.db() as db:
            cases._case(db, owner)
    return owner


@mcp.tool()
@friendly_errors
def write_word_draft(filename:str,title:str,content:str,*,ctx:Context=None)->dict:
    """把拟好的文字生成工作区drafts目录内的真实Word草稿。不会覆盖原文件；filename须为.docx文件名。"""
    return _write_word_draft(filename,title,content,case_id=_draft_owner(ctx))


def _write_word_draft(filename,title,content,bookmarks=None,*,case_id=None):
    from docx_delivery import _publish
    from case_export_evidence import citation_text
    from word_render import document_from_text
    output = BytesIO()
    document=document_from_text(citation_text(title),citation_text(content))
    if bookmarks:
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        paragraphs=document.paragraphs
        for number,(row,name) in enumerate(bookmarks.items(),1):
            start,end=OxmlElement('w:bookmarkStart'),OxmlElement('w:bookmarkEnd')
            start.set(qn('w:id'),str(number));start.set(qn('w:name'),name);end.set(qn('w:id'),str(number))
            heading=paragraphs[row]
            heading.runs[0]._r.addprevious(start)
            heading._p.append(end)
    document.save(output)
    return {**_publish(store, filename, output.getvalue(), case_id=case_id),
            'status':'draft','notice':'已生成Word草稿，请核对事实、引文与金额。'}


@mcp.tool()
@friendly_errors
def inspect_word_document(path:str,offset:int=0,limit:int=100)->dict:
    """准备修改Word原件前，读取带稳定段落编号的正文与表格。返回source_sha256，用于修订时核对版本；按next_offset继续。"""
    from docx_delivery import inspect_docx
    return inspect_docx(store,path,offset,limit)


@mcp.tool()
@friendly_errors
def write_review_word(path:str,filename:str,edits:list[dict],source_sha256:str,author:str='律师',mode:str='comments',*,ctx:Context=None)->dict:
    """默认生成批注版Word，保留正文：先inspect_word_document定位。edits每项paragraph_id、old、comment（理由）及new（可选建议文本），new默认也只写入批注。仅用户明确要修订正文时传mode=tracked_changes。原件与已有批注保留；检查逐项results，不把失败项称为已应用。"""
    from docx_delivery import write_review_docx
    if not source_sha256:raise ValueError('请先 inspect_word_document 获取原件版本 source_sha256。')
    return write_review_docx(store,path,filename,edits,author,source_sha256,mode,case_id=_draft_owner(ctx))


@mcp.tool()
@friendly_errors
def write_contract_opinion(filename:str, title:str='', sections:list[dict] | None=None, subtitle:str='',
                           note_id:str='', content_sha256:str='', *, ctx:Context=None)->dict:
    """从本案已保存合同意见生成同内容的 HTML 与 Word。只传 filename、笔记 id 对应的 note_id 和保存或回读返回的 content_sha256，不重写正文。改稿先另存并核对新引文。
    独立起草不传笔记编号或摘要，传 title、可选 subtitle 和 sections，文件标为未核草稿。sections 每项 heading、paragraphs 文字列表，可选 table{headers,rows}、subsections、references[{label,url}]。filename 为简单文件基名/.html/.docx，不覆盖原件。"""
    from contract_opinion import write_contract_opinion as generate
    return generate(store, filename, title, subtitle, sections, note_id=note_id, content_sha256=content_sha256,
                    meta=ctx.request_context.meta if ctx is not None else None)


@mcp.tool()
@friendly_errors
def list_document_templates(kind:str='',template_id:str='',query:str='',task:str='')->dict:
    """办案出稿时传 task（律师要办的事），读内置文种目录，对照本案材料自动选型。再传 template_id 获取用途、字段、可留待定稿的 deferrable_fields 和原样板含占位符的 field_layout。依照这份实际段落布局填值，避免重复称谓、机构及固定正文。query 用于按名称检索；kind 可选 practice、contract、complaint、evidence。"""
    from docx_delivery import list_templates
    return list_templates(kind,template_id,query,task)


@mcp.tool()
@friendly_errors
def generate_document_from_template(template_id:str,filename:str,data:dict,author:str='',defer_formalities:bool=False,*,ctx:Context=None)->dict:
    """按已选内置文种和本案事实生成独立 Word。data 用详情的 input_fields，自动起草传 defer_formalities=true，可省略 deferrable_fields 中待签章的项目。金额、当事人、请求等关键事实缺失或矛盾时先追问。repeat_table 支持 document_fields 及明细列表，每行键名取 columns。诉状的 parties、claims、facts 各传非空字符串数组，诉请无需编号。证据目录的 evidence 传对象数组。详见所选模板 field_types。"""
    from docx_delivery import generate_template_document
    meta = ctx.request_context.meta if ctx is not None else None
    case_id = (meta or {}).get('qxProject')
    if case_id is None:
        return generate_template_document(store,template_id,filename,data,author,defer_formalities)

    from business_store import CaseStore
    from verified_delivery import attach_delivery
    cases = CaseStore(store)
    with cases.db() as db:
        cases._case(db, case_id)
    draft_origin_date=(meta or {}).get('qxDraftOriginDate')
    result = generate_template_document(store,template_id,filename,data,author,defer_formalities,case_id=case_id,
                                        draft_origin_date=draft_origin_date,field_record=(meta or {}).get('qxFieldRecord'))
    summary = f"已在本案生成 Word 草稿《{Path(result['path']).name}》。"
    if draft_origin_date:
        summary += f" 案卷载明经办底稿日期为{draft_origin_date}，已记入 Word 文件属性。"
    if result.get('warnings'):
        summary += ' ' + ' '.join(result['warnings'])
    content = (f"{summary}\n文件：{result['relative_path']}\n文件 SHA-256：{result['sha256']}"
               f"\n底稿：{template_id}\n底稿 SHA-256：{result['template_source']['sha256']}")
    note = cases.add_note(case_id,'internal_note',content,source='内置样板出稿')
    link_label = Path(result['path']).name.replace('[',r'\[').replace(']',r'\]')
    link_target = result['relative_path'].replace('%','%25').replace('#','%23')
    return attach_delivery(cases,case_id,{**result,'id':note['id'],'case_id':case_id,'user_summary':summary,
                                         'file_link':f"[{link_label}](<{link_target}>)"})


@mcp.tool()
@friendly_errors
def inspect_custom_word_template(path:str)->dict:
    """读取用户工作区DOCX空白模板的变量名及source_sha256；保留页眉、样式。仅支持{{ 字段名 }}。
    模板固定正文也会保留，应先核对不是其他案件样例；拒绝外链、宏与可执行模板表达式。
    """
    from custom_word_template import inspect_custom_word_template as inspect
    return inspect(store,path)


@mcp.tool()
@friendly_errors
def render_custom_word_template(path:str,filename:str,data:dict,source_sha256:str,*,ctx:Context=None)->dict:
    """用已确认字段另存律所Word模板。先inspect获取版本；只填字符串、数字或布尔值，缺失不猜。
    不覆盖原模板；静态正文不会自动清除，须先核对其中姓名/金额/事实。产物仍是待核草稿。
    """
    from custom_word_template import render_custom_word_template as render
    return render(store,path,filename,data,source_sha256=source_sha256,case_id=_draft_owner(ctx))


def main():
    global store
    parser=argparse.ArgumentParser();parser.add_argument('--workspace',default=str(DEFAULT_WORKSPACE))
    args=parser.parse_args();store=MaterialStore(args.workspace)
    mcp.run(transport='stdio')


if __name__=='__main__':main()
