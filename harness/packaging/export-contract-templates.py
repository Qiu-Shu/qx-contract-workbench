"""Export the product's clean contract blanks and Chinese instructions for Word/WPS."""
import argparse
import hashlib
import json
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


TEMPLATES = Path(__file__).resolve().parents[1] / "config" / "templates" / "contracts"

GUIDE = """庭序律师 AI　合同样板使用说明

先按承办主体、服务成果和当事人约定选择底稿。财务调查、法律意见和收购事实核查分别有对应样板。

在庭序中出稿
在带有内置样板的版本中，打开案件、关联材料，然后说明要办的事。例如“投资方要进资料室看项目，请按双方已谈妥的条件，给我一份能发给对方签回的文本”。庭序会按本案资料选稿，遇到影响文种或条款的关键信息缺口时会追问。打开返回的 Word 核对各方约定及签署栏。

在现有 0.2.22 中使用随包文件
解压压缩包，将选中的 DOCX 放入或上传到当前案件工作区。对庭序说“把这份文件作为自定义 Word 模板，先列出全部填写字段，再按我确认的值另存为新的 Word 文件”。不同案件分别建立工作区。旧版允许输入空白字符串，出稿后请逐项核对。

用 Word 或 WPS 手工填写
打开选中的 DOCX，先另存副本，再将每处 {{ 字段名 }} 连同括号替换为本案内容。相同字段填写同一值。完成后查找 {{ 和 }}，检查正文、表格、签署栏和分页。

定稿前
核实主体身份、授权、费用基数及节点、交付条件、附件、争议解决和签署日期。逐条核对已谈妥的约定，备齐约定的附件。纸面签署前，请用实际打印设置检查签字盖章空间。

如何选择
"""


PRACTICE_GUIDE = """庭序律师 AI　律师出稿样板

选用前核对文种、出具主体和办理阶段。目录中的说明列明每份样板的用途和定稿前须核实的事项。

带内置律师文书目录的版本：在当前案件里说明要做的事，例如“卷里这位目击者愿意到庭，请按现有资料替我备好交法院的材料”。从答复打开 Word，核对事实、请求、证据、签署与收件对象。

已有 0.2.22 或支持自定义模板的版本：解压后将一份 DOCX 放进当前案件工作区，请庭序检查这份自定义模板的字段，按确认的信息另存 Word。旧版接受空白文字，请逐项核对。

使用 Word 或 WPS：另存副本，替换包括花括号在内的字段；相同字段保持一致。检查全文、表格、附件及签署位置。清单如需加行可在副本中继续编辑。正式递交前由承办律师核对当地、当时的格式、程序、举证和签署要求。机构要求使用专用表单的，请按说明转入正式表单。

样板目录
"""


def export(target, include_practice=False):
    collections = [("合同", TEMPLATES)]
    if include_practice:
        collections.append(("律师文书", TEMPLATES.parent / "practice"))
    entries = {}
    descriptions = []
    for category, directory in collections:
        catalog = json.loads((directory / "catalog.json").read_text(encoding="utf-8"))
        for item in catalog["templates"]:
            content = (directory / item["asset"]).read_bytes()
            if hashlib.sha256(content).hexdigest() != item["source"]["sha256"]:
                raise ValueError(f"底稿与目录版本不同，请核对 {item['name']}")
            archive_name = item["name"] + ".docx"
            if include_practice:
                archive_name = category + "/" + archive_name
            if archive_name in entries:
                raise ValueError(f"目录中的样板名称重复：{archive_name}")
            entries[archive_name] = content
            descriptions.append(f"{item['name']}\n{item['purpose']}\n经办人复核要点　{item['notice']}")
    guide = (PRACTICE_GUIDE if include_practice else GUIDE) + "\n\n".join(descriptions) + "\n"
    target.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=target.parent, delete=False) as temp:
        temporary = Path(temp.name)
    try:
        with ZipFile(temporary, "w") as package:
            for name, data in [("使用说明.txt", guide.replace("\n", "\r\n").encode("utf-8-sig")), *entries.items()]:
                package.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--all", action="store_true", help="同时导出合同和律师文书")
    args = parser.parse_args()
    export(args.output, include_practice=args.all)
