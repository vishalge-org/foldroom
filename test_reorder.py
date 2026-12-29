"""Check page reordering with PDF fixtures generated during each test."""

from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from pypdf import PdfReader

from test_merge import make_sample


class ReorderTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(TemporaryDirectory()))
        self.source = self.folder / "source.pdf"
        self.output = self.folder / "reordered.pdf"
        make_sample(self.source, ["A1", "A2", "A3"], features=True)
        self.original = self.source.read_bytes()

    def run_reorder(self, selection, *, answer="y", output=None):
        main = Path(__file__).with_name("main.py")
        inputs = [str(self.source), selection, str(output or self.output), answer, ""]
        return subprocess.run(
            [sys.executable, "-X", "utf8", str(main), "reorder"],
            input="\n".join(inputs), capture_output=True, encoding="utf-8", timeout=15,
        )

    def test_custom_order_preserves_text_links_bookmarks_and_forms(self):
        result = self.run_reorder("3, 1-2")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(f"1. {self.source.resolve()} — page 3", result.stdout)
        self.assertIn("checks found no losses", result.stdout)
        reader = PdfReader(self.output)
        self.assertEqual([page.extract_text() for page in reader.pages], ["A3", "A1", "A2"])
        self.assertEqual(reader.get_destination_page_number(reader.outline[0]), 0)
        links = [ref.get_object() for ref in reader.pages[1]["/Annots"]]
        target = next(link["/Dest"][0].get_object() for link in links if "/Dest" in link)
        self.assertEqual(reader.get_page_number(target), 2)
        self.assertEqual(reader.get_fields()["source_1.name"]["/V"], "A1")
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_missing_repeated_and_out_of_range_pages_can_be_corrected(self):
        result = self.run_reorder("1, 1, 2\n4\nreverse")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Missing pages: 3. Repeated pages: 1.", result.stdout)
        self.assertIn("Page 4 is outside", result.stdout)
        reader = PdfReader(self.output)
        self.assertEqual([page.extract_text() for page in reader.pages], ["A3", "A2", "A1"])

    def test_cancel_saves_no_output(self):
        result = self.run_reorder("reverse", answer="")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Final page order", result.stdout)
        self.assertIn("Cancelled. Nothing saved.", result.stdout)
        self.assertFalse(self.output.exists())

    def test_original_cannot_be_overwritten(self):
        result = self.run_reorder("reverse", output=self.source)
        self.assertEqual(result.returncode, 1)
        self.assertIn("output already exists", result.stderr)
        self.assertEqual(self.source.read_bytes(), self.original)


if __name__ == "__main__":
    unittest.main()
