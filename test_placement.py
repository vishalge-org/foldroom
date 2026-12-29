"""Generate image and PDF fixtures, then exercise the interactive command."""

from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from PIL import Image
from pypdf import PdfReader, PdfWriter
from pypdf.generic import NameObject, NumberObject, RectangleObject

from placement import position
from test_merge import make_sample


class PlacementTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(TemporaryDirectory()))
        self.source = self.folder / "source.pdf"
        self.output = self.folder / "placed.pdf"
        make_sample(self.source, ["A1", "A2"], features=True)

    def place(self, extension, *, answer="y", width="100"):
        path = self.folder / ("picture." + extension)
        pixels = Image.new("RGBA", (40, 20), (40, 80, 180, 120))
        if extension == "jpg":
            pixels = pixels.convert("RGB")
        pixels.save(path)
        prompts = [self.source, path, 2, 72, 180, width, self.output, answer, ""]
        return subprocess.run(
            [sys.executable, "-X", "utf8", str(Path(__file__).with_name("main.py")), "image"],
            input="\n".join(map(str, prompts)), capture_output=True, encoding="utf-8", timeout=15,
        )

    def test_png_and_jpg_on_selected_page(self):
        original = self.source.read_bytes()
        for extension in ("png", "jpg"):
            with self.subTest(extension=extension):
                result = self.place(extension)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("Preview page 2: 100 by 50 points", result.stdout)
                reader = PdfReader(self.output)
                self.assertEqual([p.extract_text().strip() for p in reader.pages], ["A1", "A2"])
                self.assertFalse(reader.pages[0]["/Resources"].get("/XObject"))
                images = reader.pages[1]["/Resources"]["/XObject"]
                picture = next(iter(images.values())).get_object()
                self.assertEqual("/SMask" in picture, extension == "png")
                self.assertEqual(self.source.read_bytes(), original)
                self.output.unlink()

    def test_cancel_and_invalid_bounds(self):
        result = self.place("png", answer="n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Cancelled", result.stdout)
        self.assertFalse(self.output.exists())
        result = self.place("png", width="10000")
        self.assertIn("fit completely", result.stderr)
        self.assertFalse(self.output.exists())

    def test_rotated_crop_with_scaled_page_units(self):
        page = PdfWriter().add_blank_page(width=300, height=500)
        page.cropbox = RectangleObject([10, 20, 210, 420])
        page[NameObject("/UserUnit")] = NumberObject(2)
        for rotation, expected in {
            0: (40, 0, 0, 20, 20, 380), 90: (0, 40, -20, 0, 50, 30),
            180: (-40, 0, 0, -20, 200, 60), 270: (0, -40, 20, 0, 170, 410),
        }.items():
            page.rotation = rotation
            self.assertEqual(position(page, 20, 40, 80, 0.5), expected)
