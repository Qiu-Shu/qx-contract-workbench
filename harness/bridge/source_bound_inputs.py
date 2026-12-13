"""Expose the source-bound tools' existing nested contracts to MCP callers."""
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt


class Input(BaseModel):
    model_config = ConfigDict(extra='forbid')


class MaterialCitation(Input):
    path: str
    quote: str
    sha256: str
    chunk: StrictInt


class Citation(MaterialCitation):
    start: StrictInt | None = None
    end: StrictInt | None = None


class Excerpt(Input):
    section: Literal['parties', 'requests', 'facts', 'sections']
    citation: Citation


class Money(Input):
    citation: Citation
    amount: str


class Calculation(Input):
    minuend: Money
    subtrahends: list[Money]


class Party(Input):
    role: Literal['plaintiff', 'defendant', 'appellant', 'appellee', 'applicant', 'respondent', 'client', 'issuer', 'recipient']
    name: str
    citation: Citation


class LitigationBrief(Input):
    parties: list[Party] | None = None
    claim_kind: Literal['payment', 'return', 'undetermined'] = 'undetermined'
    claim_amount: Money | None = Field(default=None, description='原文金额及其引文；不能在这里放算式索引。')
    calculation_index: StrictInt | None = Field(default=None, description='与claim_amount互斥；本次calculations的0起始索引，直接放在brief中。')


class LitigationIssue(Input):
    claim: Citation
    supporting: list[Citation] = Field(default_factory=list, max_length=10)
    opposing: list[Citation] = Field(default_factory=list, max_length=10)
    legal_basis: list[Citation] = Field(default_factory=list, max_length=10)


class LitigationClaim(Input):
    request: Citation
    issue_indices: list[StrictInt] = Field(default_factory=list, max_length=20)


class ClaimElement(Input):
    key: str
    supporting: list[Citation] = Field(default_factory=list,max_length=10)
    opposing: list[Citation] = Field(default_factory=list,max_length=10)


class ClaimReview(Input):
    claim_index: StrictInt
    basis: Literal['sale_price','private_loan','unjust_enrichment','service_fee']
    elements: list[ClaimElement] = Field(default_factory=list,max_length=5)


class ProcedureItem(Input):
    key: str
    citations: list[Citation] = Field(default_factory=list,max_length=10)


class RemedyReview(Input):
    decision_kind: Literal['civil_judgment','civil_order','labor_final','labor_nonfinal','labor_mixed','unknown']
    actor: Literal['party','worker','employer','unknown']
    classification_citations: list[Citation] = Field(default_factory=list,max_length=10)
    service_citation: Citation | None = None


class ProcedureReview(Input):
    route: Literal['civil_first_instance','labor_arbitration','civil_appeal','labor_award_remedy','jurisdiction_objection']
    items: list[ProcedureItem] = Field(default_factory=list,max_length=7)
    remedy: RemedyReview | None = None


class LegalReview(Input):
    claims: list[ClaimReview] = Field(default_factory=list,max_length=20)
    procedure: ProcedureReview | None = None
    research_note_id: str | None = Field(default=None, description='本案现行 legal_research_issue_memo 的 id。仅用附件时回核引文并保留原笔记索引；允许额外参考法源时可附入内部稿。')
    authority_scope: Literal['case_materials_only', 'reference_guides'] | None = Field(default=None, description='仅依本案附件时用case_materials_only；允许额外参考法源时可用reference_guides。附争点笔记时默认仅用本案材料。')


class SourceGroup(Input):
    subject_entry: StrictInt
    entries: list[StrictInt] = Field(min_length=1, max_length=40)


class RegisterCheck(Input):
    key: str
    source_entries: list[StrictInt] = Field(min_length=1, max_length=40,
        description='本批原文索引。IP 的每项 current_status 须引用载明适用核查日的原文，共用日期也须逐项引用。未指定则写核查日待核，不取系统日期。')
    counter_entries: list[StrictInt] = Field(default_factory=list, max_length=40)
    assessment: str = Field(min_length=1, max_length=800)


class RegisterSpecialty(Input):
    subject_entry: StrictInt
    checks: list[RegisterCheck] = Field(min_length=1, max_length=8)


class RegisterCitation(MaterialCitation):
    case_id: str | None = None


class RegisterEntry(Input):
    field: str
    citation: RegisterCitation


class Deadline(Input):
    entry: StrictInt
    date: str
    year_basis: Literal['explicit', 'same_as_reference_assumption']


class ComplianceTracking(Input):
    as_of: str
    as_of_entry: StrictInt
    deadlines: list[Deadline]
