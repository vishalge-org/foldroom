"""Check new export files themselves, including the redaction pixel payload."""
import base64
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET
from zipfile import ZipFile

import pymupdf as fitz
from local_exports import office_binary, office_import, WORD
from pdf_pages import PdfProblem
from studio import run_tool
from test_merge import make_sample


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.source = self.root / "source.pdf"
        make_sample(self.source, ["Public XXXSECRETXXX tail", "Another page"])

    def test_redaction_rebuilds_from_masked_pixels(self):
        with fitz.open(self.source) as original:
            area = original[0].search_for("XXXSECRETXXX")[0]
            original.set_metadata({"title":"XXXSECRETXXX"})
            original.embfile_add("secret.txt", b"XXXSECRETXXX")
            original.saveIncr()
        before = self.source.read_bytes()
        result = run_tool(self.source,{"tool":"redact","phrase":"XXXSECRETXXX"},b"",self.root)
        data = result["data"]
        self.assertNotIn(b"XXXSECRETXXX",data)
        with fitz.open(stream=data) as output:
            self.assertEqual(len(output),2)
            self.assertEqual(output.embfile_count(),0)
            self.assertFalse(output.metadata["title"])
            for page in output:
                self.assertEqual(page.get_text(),"")
                self.assertEqual(len(page.get_images()),1)
            pix = output[0].get_pixmap()
            self.assertEqual(pix.pixel(int((area.x0+area.x1)/2),int((area.y0+area.y1)/2)),(0,0,0))
        self.assertEqual(self.source.read_bytes(),before)

    def test_rectangular_redaction_and_invalid_rectangle(self):
        params = dict(tool="redact",left=.1,top=.1,right=.4,bottom=.25)
        result = run_tool(self.source,params,b"",self.root)
        with fitz.open(stream=result["data"]) as output:
            self.assertEqual(output[0].get_pixmap().pixel(100,100),(0,0,0))
        with self.assertRaises(PdfProblem):
            run_tool(self.source,dict(params,right=.01),b"",self.root)

    def test_docx_download_matches_preview(self):
        result = run_tool(self.source,{"tool":"docx"},b"",self.root)
        with ZipFile(BytesIO(base64.b64decode(result["docx"]))) as document:
            xml = ET.fromstring(document.read("word/document.xml"))
            text = [e.text for e in xml.findall(".//{"+WORD+"}t")]
        self.assertEqual(text,[p for page in result["paragraphs"] for p in page["paragraphs"]])
        self.assertEqual(text,["Public XXXSECRETXXX tail","Another page"])

    def test_office_import_invokes_local_converter_and_blocks_external_links(self):
        def package(external=False):
            stream = BytesIO()
            with ZipFile(stream,"w") as z:
                z.writestr("word/document.xml","<doc/>")
                if external:
                    z.writestr("word/_rels/document.xml.rels",'<Relationships><Relationship TargetMode="External"/></Relationships>')
            return stream.getvalue()
        with self.assertRaisesRegex(PdfProblem,"external"):
            office_import(package(True),"docx",self.root)
        def convert(command,**kwargs):
            self.assertIn("--headless",command)
            self.assertTrue(any(arg.startswith("-env:UserInstallation=file:") for arg in command))
            (self.root/"office.pdf").write_bytes(self.source.read_bytes())
            return type("Result", (), {"returncode":0})()
        with patch.dict("os.environ", {"FOLDROOM_SOFFICE":"local-soffice"}), patch("local_exports.subprocess.run", side_effect=convert):
            self.assertEqual(office_import(package(),"docx",self.root),self.source.read_bytes())

    @unittest.skipUnless(office_binary(), "local LibreOffice is not installed")
    def test_real_docx_roundtrip_through_libreoffice(self):
        exported = run_tool(self.source, {"tool":"docx"}, b"", self.root)
        data = office_import(base64.b64decode(exported["docx"]), "docx", self.root)
        with fitz.open(stream=data) as pdf:
            self.assertEqual(len(pdf), 2)
            self.assertIn("Public XXXSECRETXXX tail", pdf[0].get_text())
            self.assertIn("Another page", pdf[1].get_text())

    def test_reflow_keeps_short_paragraph_together(self):
        with fitz.open() as doc:
            doc.new_page(width=180, height=116).insert_text((14,20), "Before")
            self.source = self.root / "compact.pdf"
            doc.save(self.source)
        params = dict(tool="reflow", text="aaa bbb ccc ddd eee fff ggg hhh iii jjj kkk lll mmm nnn ooo ppp\n\nSECOND paragraph continues below",
                      margin=14,fontSize=12,leading=1.5,gap=10)
        result = run_tool(self.source, params, b"", self.root)
        with fitz.open(stream=result["data"]) as pdf:
            self.assertEqual(len(pdf), 2)
            self.assertNotIn("SECOND", pdf[0].get_text())
            self.assertIn("SECOND", pdf[1].get_text())
