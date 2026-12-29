"""Exercise both split modes with automatically generated PDFs."""

from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from pypdf import PdfReader

from pdf_pages import PdfProblem, publish_new_pdf
from split_pdf import plan_split, write_split
from test_merge import make_sample


class SplitTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(TemporaryDirectory()))
        self.source = self.folder / "source.pdf"
        make_sample(self.source, ["A1", "A2", "A3", "A4"], features=True)
        self.original = self.source.read_bytes()

    def run_split(self, mode, *, selection=None, answer="y"):
        main = Path(__file__).with_name("main.py")
        inputs = [str(self.source), mode]
        if selection is not None:
            inputs.append(selection)
        inputs.extend([str(self.folder), "part", answer, ""])
        run = subprocess.run(
            [sys.executable, "-X", "utf8", str(main), "split"],
            input="\n".join(inputs), capture_output=True, encoding="utf-8", timeout=15,
        )
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        return run.stdout

    def output_pages(self):
        return {
            path.name: [page.extract_text() for page in PdfReader(path).pages]
            for path in sorted(self.folder.glob("part-*.pdf"))
        }

    def test_groups_use_shared_selectors_and_keep_order(self):
        preview = self.run_split("1", selection="1-2; end, 3")
        self.assertIn("part-01.pdf — source page(s) 1, 2", preview)
        self.assertIn("part-02.pdf — source page(s) 4, 3", preview)
        self.assertLess(preview.index("Split preview"), preview.index("Saved "))
        self.assertIn("targets an omitted page", preview)
        self.assertEqual(self.output_pages(), {"part-01.pdf": ["A1", "A2"], "part-02.pdf": ["A4", "A3"]})
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_one_file_per_page(self):
        self.run_split("2")
        self.assertEqual(self.output_pages(), {f"part-0{i}.pdf": [f"A{i}"] for i in range(1, 5)})

    def test_cancel_saves_no_files(self):
        preview = self.run_split("2", answer="")
        self.assertIn("part-04.pdf — source page(s) 4", preview)
        self.assertIn("Cancelled. Nothing saved.", preview)
        self.assertEqual(list(self.folder.iterdir()), [self.source])

    def test_invalid_group_can_be_corrected(self):
        preview = self.run_split("1", selection="1-2;;3\n1-2;3-4")
        self.assertIn("Enter a selection for every file", preview)
        self.assertEqual(self.output_pages(), {"part-01.pdf": ["A1", "A2"], "part-02.pdf": ["A3", "A4"]})

    def test_existing_output_is_detected_before_writing(self):
        existing = self.folder / "part-02.pdf"
        existing.write_bytes(b"existing file")
        with self.assertRaisesRegex(PdfProblem, "already exists"):
            plan_split(self.source, [[1], [2]], self.folder, "part")
        self.assertEqual(existing.read_bytes(), b"existing file")
        self.assertFalse((self.folder / "part-01.pdf").exists())

    def test_failure_while_staging_does_not_publish_any_parts(self):
        outputs = plan_split(self.source, [[1], [5]], self.folder, "part")
        with self.assertRaisesRegex(PdfProblem, "out of range"):
            write_split(outputs)
        self.assertEqual(list(self.folder.iterdir()), [self.source])

    def test_late_collision_rolls_back_only_this_batch(self):
        outputs = plan_split(self.source, [[1], [2]], self.folder, "part")
        existing = self.folder / "part-02.pdf"

        def publish_with_collision(staged, output):
            if output == existing:
                output.write_bytes(b"another process's file")
            publish_new_pdf(staged, output)

        with patch("split_pdf.publish_new_pdf", side_effect=publish_with_collision):
            with self.assertRaisesRegex(PdfProblem, "already exists"):
                write_split(outputs)
        self.assertEqual(existing.read_bytes(), b"another process's file")
        self.assertEqual(set(self.folder.iterdir()), {self.source, existing})


if __name__ == "__main__":
    unittest.main()
