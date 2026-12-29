"""End-to-end engine checks using real PDF bytes and the bundled OCR model."""
import base64
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

import pymupdf as fitz
from pypdf import PdfReader
from studio import run_tool
from test_merge import make_sample


class StudioTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.source = self.root / "personal.pdf"
        make_sample(self.source, ["First Pyhton line", "Second page text"])
        self.calls = 0

    def tool(self, op, extra=b"", **params):
        self.calls += 1
        folder = self.root / str(self.calls)
        folder.mkdir()
        return run_tool(self.source, dict(tool=op,page=1,**params), extra, folder)

    def test_image_resize_rotate_and_field(self):
        image = Path(__file__).with_name("samples").joinpath("placement.png").read_bytes()
        data = self.tool("place",image,left=30,top=55,width=120)["data"]
        with fitz.open(stream=data) as doc:
            rect = doc[0].get_image_info()[0]["bbox"]
            self.assertEqual(rect,(30,55,150,105))
            self.assertIn("First Pyhton",doc[0].get_text())
        resized = PdfReader(BytesIO(self.tool("resize",width=500,height=800)["data"]))
        self.assertEqual(tuple(resized.pages[0].cropbox), (0,0,500,800))
        self.assertEqual(PdfReader(BytesIO(self.tool("rotate")["data"])).pages[0].rotation,90)
        field = self.tool("field",name="Applicant",value="Jane",left=12,top=40,width=150,height=24)
        self.assertEqual(PdfReader(BytesIO(field["data"])).get_fields()["Applicant"]["/V"],"Jane")

    def test_organize_and_split(self):
        for op,count,args in [("merge",4,{}),("reorder",2,{"pages":"reverse"}),("extract",1,{"pages":"2"}),("delete",1,{"pages":"1"})]:
            pdf=PdfReader(BytesIO(self.tool(op,self.source.read_bytes(),**args)["data"]))
            self.assertEqual(len(pdf.pages),count)
            if op!="merge": self.assertIn("Second page",pdf.pages[0].extract_text())
        for mode in ("each","groups"):
            result=self.tool("split",mode=mode,pages="2; 1")
            with ZipFile(BytesIO(base64.b64decode(result["archive"]))) as archive:
                self.assertEqual(len(archive.namelist()),2)

    def test_reflow_overflows_and_preserves_following_page(self):
        data=self.tool("reflow",text=("Selectable words in a paragraph. "*95)+"ENDMARK",
                       margin=72,fontSize=18,leading=1.5,gap=15)["data"]
        with fitz.open(stream=data) as doc:
            self.assertGreater(len(doc),2)
            self.assertIn("ENDMARK",doc[-2].get_text())
            self.assertIn("Second page text",doc[-1].get_text())
        self.assertIn("Second page",self.tool("paragraph",last=2)["text"])

    def test_mining_inspection_and_compression(self):
        self.assertEqual(self.tool("mine",query="second")["text"],"Page 2\nSecond page text")
        self.assertIn("612.0",self.tool("inspect")["text"])
        data=self.tool("compress",target=1)["data"]
        self.assertLessEqual(len(data),self.source.stat().st_size)
        self.assertIn("Second page",PdfReader(BytesIO(data)).pages[1].extract_text())

    def test_crop_and_page_marks(self):
        data = self.tool("crop", left=20, top=30, right=40, bottom=50)["data"]
        self.assertEqual(tuple(PdfReader(BytesIO(data)).pages[0].cropbox), (20, 50, 572, 762))
        data = self.tool("stamp", style="footer", text="Review copy")["data"]
        self.assertTrue(all("Review copy" in p.extract_text() for p in PdfReader(BytesIO(data)).pages))

    def test_ocr_reads_an_image_only_page(self):
        with fitz.open(self.source) as orig:
            pix=orig[1].get_pixmap(matrix=fitz.Matrix(2,2))
        with fitz.open() as scan:
            page=scan.new_page(width=612,height=792)
            page.insert_image(page.rect,pixmap=pix)
            self.source=self.root/"scan.pdf"
            scan.save(self.source)
        data=self.tool("ocr")["data"]
        with fitz.open(stream=data) as doc:
            self.assertIn("second page text"," ".join(doc[0].get_text().lower().split()))
