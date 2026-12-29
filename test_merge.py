"""Create local PDF fixtures and exercise the merge engine and prompts."""

from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from pypdf import PdfReader, PdfWriter
from pypdf.annotations import Link
from pypdf.generic import (
    ArrayObject, DecodedStreamObject, DictionaryObject, NameObject, NumberObject, TextStringObject,
)

from pdf_pages import PageChoice, PdfProblem, has_signature, open_pdf, parse_pages, write_pdf


def make_sample(path, labels, *, features=False, encrypted=False, signature_marker=False):
    """Build selectable page labels using the standard PDF Helvetica font."""
    writer = PdfWriter()
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    fonts = DictionaryObject({NameObject("/F1"): font})
    for label in labels:
        page = writer.add_blank_page(width=612, height=792)
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): fonts,
        })
        contents = DecodedStreamObject()
        contents.set_data(f"BT /F1 32 Tf 72 700 Td ({label}) Tj ET".encode("ascii"))
        page.replace_contents(contents)

    if features:
        writer.add_outline_item(title=f"Bookmark {labels[-1]}", page_number=len(labels) - 1)
        writer.add_annotation(0, Link(rect=(70, 695, 160, 735), url="https://example.com/"))
        if len(labels) > 1:
            writer.add_annotation(0, Link(rect=(70, 650, 160, 680), target_page_index=1))
        # A small AcroForm fixture. The same field name is used in both files.
        field = writer.add_annotation(0, DictionaryObject({
            NameObject("/Type"): NameObject("/Annot"),
            NameObject("/Subtype"): NameObject("/Widget"),
            NameObject("/FT"): NameObject("/Tx"),
            NameObject("/T"): TextStringObject("name"),
            NameObject("/V"): TextStringObject(labels[0]),
            NameObject("/Rect"): ArrayObject([NumberObject(x) for x in (70, 600, 200, 630)]),
        }))
        writer.root_object[NameObject("/AcroForm")] = DictionaryObject({
            NameObject("/Fields"): ArrayObject([field.indirect_reference]),
            NameObject("/DA"): TextStringObject("/F1 12 Tf 0 g"),
            NameObject("/DR"): DictionaryObject({NameObject("/Font"): fonts}),
        })
        writer.update_page_form_field_values(writer.pages[0], {"name": labels[0]}, auto_regenerate=False)
    if signature_marker:
        # A marker for the warning test. This fixture contains no digital signature.
        writer.root_object[NameObject("/Perms")] = DictionaryObject({
            NameObject("/DocMDP"): DictionaryObject(),
        })
    if encrypted:
        writer.encrypt("fixture-password")
    writer.write(path)


class MergeTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(TemporaryDirectory())
        self.folder = Path(folder)
        self.a = self.folder / "first.pdf"
        self.b = self.folder / "second.pdf"
        self.output = self.folder / "merged.pdf"
        make_sample(self.a, ["A1", "A2"], features=True)
        make_sample(self.b, ["B1"], features=True)

    def test_merge_preserves_text_order_navigation_and_forms(self):
        originals = self.a.read_bytes(), self.b.read_bytes()
        report = write_pdf([PageChoice(self.a, 1), PageChoice(self.a, 2), PageChoice(self.b, 1)], self.output)
        reader = PdfReader(self.output)
        self.assertEqual([page.extract_text() for page in reader.pages], ["A1", "A2", "B1"])
        self.assertEqual(report, [])
        self.assertEqual([reader.get_destination_page_number(item) for item in reader.outline], [1, 2])
        fields = reader.get_fields()
        self.assertEqual(fields["source_1.name"]["/V"], "A1")
        self.assertEqual(fields["source_2.name"]["/V"], "B1")
        self.assertEqual((self.a.read_bytes(), self.b.read_bytes()), originals)

    def test_report_for_omitted_link_and_bookmark_targets(self):
        report = write_pdf([PageChoice(self.a, 1)], self.output)
        self.assertTrue(any("bookmark" in message and "omitted" in message for message in report))
        self.assertTrue(any("link" in message and "omitted" in message for message in report))

    def test_engine_supports_repeat_and_independent_rotations(self):
        write_pdf([PageChoice(self.a, 1, 90), PageChoice(self.a, 1, 180)], self.output)
        reader = PdfReader(self.output)
        self.assertEqual([page.rotation for page in reader.pages], [90, 180])

    def test_refuses_existing_output(self):
        for output in (self.a, self.b):
            original = output.read_bytes()
            with self.assertRaisesRegex(PdfProblem, "already exists"):
                write_pdf([PageChoice(self.a, 1)], output)
            self.assertEqual(output.read_bytes(), original)

    def test_missing_damaged_and_password_protected_files(self):
        with self.assertRaisesRegex(PdfProblem, "File not found"):
            open_pdf(self.folder / "missing.pdf")
        self.output.write_bytes(b"not a PDF")
        with self.assertRaisesRegex(PdfProblem, "Damaged or unreadable"):
            open_pdf(self.output)
        make_sample(self.output, ["Locked"], encrypted=True)
        with self.assertRaisesRegex(PdfProblem, "Password-protected"):
            open_pdf(self.output)

    def test_detects_certification_marker(self):
        make_sample(self.output, ["Test marker"], signature_marker=True)
        self.assertTrue(has_signature(open_pdf(self.output)))
        self.assertFalse(has_signature(open_pdf(self.a)))

    def test_friendly_page_selections(self):
        for selection, expected in {
            "1-3, 7, 5": [1, 2, 3, 7, 5], "end": [7], "5 - end": [5, 6, 7],
            "odd": [1, 3, 5, 7], "even": [2, 4, 6], "reverse": [7, 6, 5, 4, 3, 2, 1],
            "1, 1": [1, 1], "": [1, 2, 3, 4, 5, 6, 7],
        }.items():
            with self.subTest(selection=selection):
                self.assertEqual(parse_pages(selection, 7), expected)
        for selection in ("0", "8", "3-1", "1,", "banana"):
            with self.subTest(selection=selection), self.assertRaises(PdfProblem):
                parse_pages(selection, 7)
        with self.assertRaisesRegex(PdfProblem, "no pages"):
            parse_pages("even", 1)

    def test_preview_can_cancel_or_save(self):
        main = Path(__file__).with_name("main.py")
        for answer in ("n", "y"):
            with self.subTest(answer=answer):
                run = subprocess.run(
                    [sys.executable, "-X", "utf8", str(main)],
                    input=f'{self.a}\nreverse\n{self.b}\n\n\n{self.output}\n{answer}\n',
                    capture_output=True, encoding="utf-8", check=True, timeout=10,
                )
                self.assertIn(f"1. {self.a.resolve()} — page 2", run.stdout)
                self.assertEqual(self.output.exists(), answer == "y")
        reader = PdfReader(self.output)
        self.assertEqual([page.extract_text() for page in reader.pages], ["A2", "A1", "B1"])


if __name__ == "__main__":
    unittest.main()
