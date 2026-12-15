"""Register local public-law reads on the existing qx_knowledge MCP server."""
from typing import Annotated, Literal

from pydantic import Field

from legal_library_adapter import LAW_READ_MAX_CHARS, configured_root, search_laws, read_law_range

# Expose the backend bounds to clients while retaining its actionable locator-preserving error on invalid ranges.
ReadOffset = Annotated[int, Field(json_schema_extra={'minimum': 0})]
ReadLimit = Annotated[int, Field(json_schema_extra={'minimum': 1, 'maximum': LAW_READ_MAX_CHARS})]


def install_law_tools(mcp, errors, workspace):
    @mcp.tool()
    @errors
    def search_law(query: str, limit: int = 4, cursor: str = '', conduct_date: str = '',
                   query_date: str = '', region: str = '', procedure_stage: str = '') -> dict:
        """检索公开法库的候选。输入本题相关的法律名称和单个条号，或使用关键词。行为日、查询日、地域和程序阶段分别按问题或已读材料填写，未知留空。不得把查询日用作未知行为日。多个行为日分别检索并按返回的定位读回，日期用 YYYY-MM-DD。候选没有读取收据，多版本须核对。"""
        return search_laws(configured_root(workspace()), query, limit=limit, cursor=cursor or None,
                           conduct_date=conduct_date, query_date=query_date, region=region,
                           procedure_stage=procedure_stage)

    @mcp.tool()
    @errors
    def read_law(generation_id: str, record_id: str, fragment_id: str | None = None,
                 offset: ReadOffset = 0, limit: ReadLimit = LAW_READ_MAX_CHARS, conduct_date: str = '', query_date: str = '',
                 region: str = '', procedure_stage: str = '', bind_context: bool = False, continue_document: bool = False) -> dict:
        """按 locator 核对原件、ID、范围和哈希。按候选的完整 locator 读目标条文。limit 可省略，范围为 1–1200 个字符；越界时保留 fragment_id、日期和其余参数，仅修正或省略 limit。行为日、查询日、地域和程序阶段随已知值自动绑定到 LAW 编号。多个行为日期按 citation_context 分别引用各自的编号。按 coverage.next 续读；标有 coverage_path 时，下一位置在 receipt.coverage.next，标题在 receipt.native_ref.title。若旧条文有 related_reads，逐个传入其 locator 读取修正条款及施行条款。仅返回关联标题或读取失败时，将相应原文列为待核。短原文可复制 citation_line；多段原文从 citation_lines 逐行选引，保留原标点。或独占一行写「逐字原句」加 excerpt_request；只附原文时在文末【原文摘录】下逐行复制标记。"""
        return read_law_range(configured_root(workspace()), generation_id, record_id, fragment_id, offset, limit,
                              conduct_date=conduct_date, query_date=query_date, region=region, procedure_stage=procedure_stage,
                              bind_context=bind_context, continue_document=continue_document)

    @mcp.tool()
    @errors
    def search_precedent(query: str, collection: Literal['guiding_cases', 'gazette_cases'], limit: int = 8,
                         cursor: str = '') -> dict:
        """按案例名称、指导案例编号或关键词检索公开案例。guiding_cases 表示指导性案例，gazette_cases 表示公报案例。选择候选后将完整 locator 传给 read_precedent 读取裁判原文。"""
        from precedent_adapter import search_precedents
        return search_precedents(configured_root(workspace()), query, collection, limit=limit, cursor=cursor or None)

    @mcp.tool()
    @errors
    def read_precedent(generation_id: str, record_id: str, version_id: str, start: int = 0,
                       limit: int = 1800) -> dict:
        """按公开案例候选的 locator 读回该版本原句、原始来源与 CASE 回执。按 coverage.next 续读。引用时写明案例类别、案名和实际读到的内容；引用法律条文请使用 read_law 的独立回执。"""
        from precedent_adapter import read_precedent_range
        return read_precedent_range(configured_root(workspace()), generation_id, record_id, version_id,
                                    start=start, limit=limit)

