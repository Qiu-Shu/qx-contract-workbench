"""Word content blocks available to the judge dossier tool and its callers."""
from typing import Annotated, Literal

from pydantic import Field, model_validator
from source_bound_inputs import Input


class DossierText(Input):
    type: Literal['h1', 'h2', 'body', 'tip', 'caption']
    text: str


class DossierItem(Input):
    type: Literal['item']
    num: str = ''
    head: str = ''
    text: str = ''


class DossierTable(Input):
    type: Literal['table']
    headers: list[str]
    widths: list[float]
    rows: list[list[str]]
    font: float = 9.5
    center_cols: list[int] = Field(default_factory=lambda: [0])
    row_height: float | None = None


class DossierPageBreak(Input):
    type: Literal['pagebreak']


DossierBlock = Annotated[DossierText | DossierItem | DossierTable | DossierPageBreak,
                         Field(discriminator='type')]


class JudgeDossier(Input):
    title: str = Field(min_length=1, pattern=r'\S', description='文档的实际标题')
    subtitle: str = ''
    blocks: list[DossierBlock] = Field(min_length=1, description='庭审正文及附表。完整提纲附检索台账和结论一页纸。')

    @model_validator(mode='after')
    def require_draft_text(self):
        # The Word title and section headings alone cannot stand in for the hearing notes.
        title = self.title.strip()
        paragraphs = []
        for block in self.blocks:
            if isinstance(block, DossierText) and block.type in ('body', 'tip'):
                paragraphs.append(block.text.strip())
            elif isinstance(block, DossierItem):
                paragraphs.extend((block.head.strip(), block.text.strip()))
        if not any(text and text != title for text in paragraphs):
            raise ValueError('请在 body、tip 或 item 中写入本案正文。正文只有标题时无法生成工作稿；资料不足可写待核事项。')
        return self
