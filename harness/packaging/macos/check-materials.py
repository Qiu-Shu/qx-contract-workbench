"""Run with the bundled interpreter. Pass a packaged workbench directory to exercise it."""
import asyncio
import hashlib
import json
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image, ImageDraw, ImageFont
from docx import Document
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

HARNESS = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(HARNESS / 'tests'))
from document_complexity_fixture import native_pdf


async def main(payload):
    with TemporaryDirectory() as temp:
        work = Path(temp).resolve() / '合成 资料'
        work.mkdir()
        phrase = '验收合格后十日内付款'
        originals = {'合同示例.pdf': ('SYNTHETIC-NATIVE-2026', native_pdf())}
        with Image.new('RGB', (1050, 190), 'white') as image:
            font = ImageFont.truetype('/System/Library/Fonts/STHeiti Medium.ttc', 54)
            ImageDraw.Draw(image).text((40, 55), phrase, font=font, fill='black')
            image.save(work / '扫描附件.png')
        originals['扫描附件.png'] = (phrase, (work / '扫描附件.png').read_bytes())
        for name, (_, data) in originals.items():
            (work / name).write_bytes(data)

        params = StdioServerParameters(command=sys.executable,
            args=[str(payload / 'bridge/server.py'), '--workspace', str(work)],
            env={'QX_LEGACY_ROOT': str(payload / 'legacy'), 'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONIOENCODING': 'utf-8'})
        async with stdio_client(params) as streams, ClientSession(*streams) as session:
            await session.initialize()

            async def call(tool, **arguments):
                response = await session.call_tool(tool, arguments, read_timeout_seconds=120)
                if response.is_error:
                    raise RuntimeError(f'{tool} failed: {response.content}')
                return response.structured_content or json.loads(response.content[0].text)

            for name, (expected, raw) in originals.items():
                imported = await call('import_material', path=name)
                assert imported['sha256'] == hashlib.sha256(raw).hexdigest()
                await call('parse_material', path=name)
                read = await call('read_material', path=name)
                assert expected in ''.join(chunk['text'] for chunk in read['chunks']), (name, read)
                assert (work / name).read_bytes() == raw

            drafts = await asyncio.gather(*(call('write_word_draft', filename='意见.docx', title='虚构意见', content=value)
                                           for value in ('草稿甲', '草稿乙')))
            assert drafts[0]['path'] != drafts[1]['path']
            for draft, paragraph in zip(drafts, ('草稿甲', '草稿乙')):
                assert Document(draft['path']).paragraphs[-1].text == paragraph
    print('通过：中文图片 OCR、PDF 原文、原件不变、两份同名 Word 草稿回读。')


if __name__ == '__main__':
    asyncio.run(main(Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HARNESS))
