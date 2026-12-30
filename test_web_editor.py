"""Test the real loopback routes and the PDF behind the save link."""
import base64
from http.server import ThreadingHTTPServer
from io import BytesIO
import json
from threading import Thread
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zipfile import ZipFile

from PIL import Image, ImageChops
from pypdf import PdfReader
from web_editor import Handler, SAMPLE, render
from test_merge import make_sample


class WebEditorTests(unittest.TestCase):
    def setUp(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.url = f"http://127.0.0.1:{server.server_port}"

    def post(self, new):
        body = json.dumps({"old": "Pyhton", "new": new}).encode()
        request = Request(self.url + "/preview", data=body, headers={"Content-Type": "application/json"})
        with urlopen(request, timeout=10) as response:
            return json.load(response)

    def test_preview_download_and_click_target(self):
        source = SAMPLE.read_bytes()
        with urlopen(self.url + "/page", timeout=10) as response:
            original = json.load(response)
        box = next(b for b in original["targets"] if b["word"] == "Pyhton")
        corrected = self.post("Python")
        pdf = base64.b64decode(corrected["pdf"])
        self.assertEqual(PdfReader(BytesIO(pdf)).pages[0].extract_text(), "Skills: Python and SQL")
        self.assertEqual(render(pdf)["image"], corrected["image"])
        before, after = [Image.open(BytesIO(base64.b64decode(page["image"])))
                         for page in (original, corrected)]
        left, top, right, bottom = ImageChops.difference(before, after).getbbox()
        self.assertGreaterEqual(left, box["x"] * before.width - 2)
        self.assertLessEqual(right, (box["x"] + box["w"]) * before.width + 2)
        self.assertGreaterEqual(top, box["y"] * before.height - 2)
        self.assertLessEqual(bottom, (box["y"] + box["h"]) * before.height + 2)
        self.assertEqual(SAMPLE.read_bytes(), source)

    def test_identical_replacement_is_not_exported(self):
        with self.assertRaises(HTTPError) as error:
            self.post("Pyhton")
        self.assertEqual(error.exception.code, 400)
        with error.exception as response:
            self.assertIn("different word", json.load(response)["error"])

    def test_wider_word_cannot_be_saved(self):
        with self.assertRaises(HTTPError) as error:
            self.post("Programming")
        self.assertEqual(error.exception.code, 400)
        self.assertIn("wider", json.load(error.exception)["error"])
        error.exception.close()

    def file_request(self, path, route, **params):
        request = Request(self.url + route, data=path.read_bytes(), headers={
            "Content-Type": "application/pdf", "X-Edit": json.dumps(params)})
        with urlopen(request, timeout=10) as response:
            return json.load(response)

    def test_personal_pdf_corrects_selected_occurrence_on_selected_page(self):
        with TemporaryDirectory() as folder:
            source = Path(folder) / "personal.pdf"
            make_sample(source, ["First Pyhton", "Pyhton and Pyhton"], features=True)
            original = source.read_bytes()
            page = self.file_request(source, "/page", page=2)
            self.assertEqual((page["total"], page["page"]), (2, 2))
            words = [t for t in page["targets"] if t["word"] == "Pyhton"]
            self.assertEqual([t["occurrence"] for t in words], [0, 1])
            self.assertGreater(words[1]["x"], words[0]["x"])
            revised = self.file_request(source, "/preview", page=2, occurrence=1, old="Pyhton", new="Python")
            reader = PdfReader(BytesIO(base64.b64decode(revised["pdf"])))
            self.assertEqual([p.extract_text() for p in reader.pages], ["First Pyhton", "Pyhton and Python"])
            self.assertEqual(source.read_bytes(), original)
            self.assertEqual(revised["warnings"], [])

    def test_unreadable_file_and_invalid_page(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "document.pdf"
            path.write_bytes(b"damaged")
            for case in ("damaged", "encrypted", "bad page"):
                with self.subTest(case=case):
                    if case != "damaged":
                        make_sample(path, ["sample"], encrypted=case == "encrypted")
                    with self.assertRaises(HTTPError) as error:
                        self.file_request(path, "/page", page=2)
                    self.assertEqual(error.exception.code, 400)
                    with error.exception as response:
                        self.assertTrue(json.load(response)["error"])

    def test_only_editor_routes_are_served(self):
        with urlopen(self.url + "/", timeout=10) as response:
            self.assertIn(b"Apply &amp; preview", response.read())
        with self.assertRaises(HTTPError) as error:
            urlopen(self.url + "/samples/typo.pdf", timeout=10)
        self.assertEqual(error.exception.code, 404)
        error.exception.close()

    def test_zip_entry_can_be_opened_without_extracting_paths(self):
        data = BytesIO()
        with ZipFile(data, "w") as archive:
            archive.writestr("folder/lesson.pdf", SAMPLE.read_bytes())
            archive.writestr("notes.txt", "Example")
        encoded = base64.b64encode(data.getvalue()).decode()
        def tool(name, **options):
            body = json.dumps(dict(tool=name, source=encoded, **options)).encode()
            request = Request(self.url + "/tool", data=body, headers={"Content-Type": "application/json"})
            with urlopen(request, timeout=10) as response:
                return json.load(response)
        self.assertEqual(tool("ziplist")["names"], ["folder/lesson.pdf"])
        self.assertEqual(base64.b64decode(tool("zipopen", index=0)["pdf"]), SAMPLE.read_bytes())
