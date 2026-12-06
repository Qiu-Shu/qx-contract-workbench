"""Original PDFium crop at a genuine tall-page parser boundary."""
import base64
import io
import json
from pathlib import Path
import tempfile
import unittest

from material_scan import row_preview, tall_page_rows


def fixture(directory):
    import pypdfium2
    from PIL import Image, ImageDraw
    target = directory / 'synthetic-row.pdf'
    image = Image.new('RGB', (300, 3200), 'white')
    ImageDraw.Draw(image).rectangle((60, 2700, 210, 2716), fill='red')
    image.save(target, 'PDF', resolution=72)
    image.close()
    # Find the painted rectangle in each genuine rendered strip, in place of OCR.
    def detect(strip, number, **kwargs):
        channel = strip.getchannel('G')
        box = channel.point(lambda x: 255 if x < 90 else 0).getbbox()
        if not box:
            return [], []
        l,t,r,b = box
        points = [[l,t],[r,t],[r,b],[l,b]]
        return [{'page':number,'value':'Synthetic row','location':'page:1:ocr-row:1:layout:'+json.dumps({'boxes':[points], 'flags':[]})}], []
    doc = pypdfium2.PdfDocument(target)
    try:
        page = doc[0]
        try:
            rows,_ = tall_page_rows(page, 1, extract=detect)
        finally:
            page.close()
    finally:
        doc.close()
    assert len(rows)==1
    return target, rows[0]['location']+':chars:0-13'


class RowPreviewTest(unittest.TestCase):
    def test_ordinary_upright_pdf_uses_reader_render_size_and_fails_closed_on_rotation(self):
        try:
            from PIL import Image, ImageDraw
            import pypdfium2
        except ImportError:
            self.skipTest('bundled PDF renderer is unavailable')
        with tempfile.TemporaryDirectory() as work:
            path = Path(work)/'ordinary.pdf'
            with Image.new('RGB',(200,300),'white') as image:
                ImageDraw.Draw(image).rectangle((20,120,140,130),fill='blue')
                image.save(path,'PDF',resolution=72)
            data = {'image_size':[400,600],'boxes':[[[40,240],[280,240],[280,260],[40,260]]]}
            def locate():
                return row_preview(path,'page:1:ocr-row:6:layout:'+json.dumps(data)+':chars:0-4',1)
            response = locate()
            with Image.open(io.BytesIO(base64.b64decode(response['data']))) as crop:
                red,green,blue = crop.convert('RGB').getpixel((crop.width//2,crop.height//2))
            self.assertGreater(blue,180)
            self.assertLess(max(red,green),80)
            data['rotation_degrees']=90
            self.assertIsNone(locate())
            del data['rotation_degrees']
            data['image_size']=[200,300]
            self.assertIsNone(locate())

    def test_real_pixel_and_pdf_coordinates_survive_crop(self):
        try:
            from PIL import Image
            import pypdfium2
        except ImportError:
            self.skipTest('bundled PDF renderer is unavailable')
        with tempfile.TemporaryDirectory() as work:
            target, location = fixture(Path(work))
            response = row_preview(target, location, 1)
            self.assertEqual((response['mime'], response['page'], response['row']), ('image/png',1,1))
            crop=Image.open(io.BytesIO(base64.b64decode(response['data'])))
            red, green, blue = crop.convert('RGB').getpixel((crop.width//2,crop.height//2))
            self.assertGreater(red,180)
            self.assertLess(max(green,blue),80)
            self.assertLess(crop.height,150)
            self.assertIsNone(row_preview(target, location, 2))
            self.assertIsNone(row_preview(target, 'page:1:native:0:chars:0-1', 1))
            prefix,raw = location.split(':layout:')
            payload = json.loads(raw.rsplit(':chars:',1)[0])
            payload['pdf_boxes'][0][1][0] += 40
            self.assertIsNone(row_preview(target, prefix+':layout:'+json.dumps(payload)+':chars:0-13',1))


if __name__ == '__main__':
    unittest.main()

