"""Generate a text PDF and exercise the replace command end to end."""

from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from PIL import Image, ImageChops
from pypdf import PdfReader
from test_merge import make_sample


class WordTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(TemporaryDirectory()))
        self.source = self.folder / "before.pdf"
        self.output = self.folder / "after.pdf"
        make_sample(self.source, ["Skills: Pyhton and SQL", "Pyhton elsewhere"])

    def run_edit(self, old="Pyhton", new="Python", answer="y", occurrence=None):
        inputs = [str(self.source), "1", old, new]
        if occurrence is not None:
            inputs.append(occurrence)
        inputs.extend([str(self.output), answer, ""])
        return subprocess.run(
            [sys.executable, "-X", "utf8", str(Path(__file__).with_name("main.py")), "replace"],
            input="\n".join(inputs), capture_output=True, encoding="utf8", timeout=15,
        )

    def test_text_style_and_original(self):
        original = self.source.read_bytes()
        run = self.run_edit()
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("Open the preview", run.stdout)
        reader = PdfReader(self.output)
        self.assertEqual([p.extract_text() for p in reader.pages], ["Skills: Python and SQL", "Pyhton elsewhere"])
        for path in (self.source, self.output):
            page = PdfReader(path).pages[0]
            self.assertEqual(page["/Resources"]["/Font"]["/F1"]["/BaseFont"], "/Helvetica")
            self.assertIn((["/F1", 32], b"Tf"), page.get_contents().operations)
        self.assertEqual(self.source.read_bytes(), original)

    def test_occurrence_and_word_boundaries(self):
        make_sample(self.source, ["Pyhton Pyhtonics Pyhton"])
        run = self.run_edit(occurrence="2")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(PdfReader(self.output).pages[0].extract_text(), "Pyhton Pyhtonics Python")

    def test_cancel_and_too_wide(self):
        self.assertEqual(self.run_edit(answer="n").returncode, 0)
        self.assertFalse(self.output.exists())
        self.assertIn("wider", self.run_edit(new="Programming").stderr)
        self.assertFalse(self.output.exists())

    @unittest.skipUnless(shutil.which("pdftoppm"), "Poppler renderer unavailable")
    def test_pixels_outside_word_stay_fixed(self):
        for new in ("Python", "Go"):
            run = self.run_edit(new=new)
            self.assertEqual(run.returncode, 0, run.stderr)
            images = []
            for path in (self.source, self.output):
                prefix = self.folder / path.stem
                subprocess.run(["pdftoppm", "-f", "1", "-l", "1", "-singlefile",
                                "-r", "72", "-png", str(path), str(prefix)], check=True, capture_output=True)
                with Image.open(prefix.with_suffix(".png")) as image:
                    images.append(image.convert("RGB"))
            # At 72 dpi the sample's Helvetica word occupies this pixel box.
            bounds = ImageChops.difference(*images).getbbox()
            self.assertIsNotNone(bounds)
            left, top, right, bottom = bounds
            self.assertTrue(164 <= left < right <= 265 and 60 <= top < bottom <= 103, bounds)
            self.output.unlink()
