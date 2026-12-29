"""Edit one whole word in a simple PDF text run."""

from dataclasses import dataclass
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from pypdf._codecs.core_font_metrics import CORE_FONT_METRICS
from pypdf.generic import ArrayObject, ByteStringObject, FloatObject, NameObject
from pdf_pages import PageChoice, PdfProblem, open_pdf, publish_new_pdf, write_pdf


@dataclass(frozen=True)
class Match:
    index: int
    start: int
    line: str
    font: str
    size: float


def find_matches(page, word=None):
    """Accept text blocks with one show operation and an explicit standard font."""
    content = page.get_contents()
    if content is None:
        return []
    resources = page.get("/Resources")
    fonts = resources.get_object().get("/Font", {}) if resources else {}
    if hasattr(fonts, "get_object"):
        fonts = fonts.get_object()
    token = re.escape(word) if word is not None else r"[A-Za-z]{1,80}"
    pattern = re.compile(r"(?<!\w)" + token + r"(?!\w)")
    matches = []
    block = None
    marked = 0
    for index, (args, op) in enumerate(content.operations):
        if op in (b"BMC", b"BDC"):
            marked += 1
        elif op == b"EMC":
            marked -= 1
        if op == b"BT":
            block = []
            font = None
            shown = 0
        elif block is not None:
            if op == b"ET":
                if shown == 1:
                    matches.extend(block)
                block = None
            elif op in (b"gs", b"q", b"Q"):
                font = None
            elif op == b"Tf":
                ref = fonts.get(args[0])
                font = ref.get_object() if ref else None
                size = float(args[1])
            elif op in (b"Tj", b"TJ", b"'", b'"'):
                shown += 1
                if not font or marked or size <= 0 or op not in (b"Tj", b"TJ"):
                    continue
                base = str(font.get("/BaseFont", "")).lstrip("/")
                if (base not in CORE_FONT_METRICS or not base.startswith(("Helvetica", "Courier", "Times-"))
                        or base.startswith("CourierNew")
                        or font.get("/Subtype") != "/Type1"
                        or any(key in font for key in ("/Widths", "/FontDescriptor", "/ToUnicode"))
                        or font.get("/Encoding") not in (None, "/WinAnsiEncoding", "/MacRomanEncoding", "/StandardEncoding")):
                    continue
                strings = args if op == b"Tj" else args[0]
                if len(strings) != 1 or not hasattr(strings[0], "original_bytes"):
                    continue
                raw = strings[0].original_bytes
                if not raw.isascii() or any(byte < 32 for byte in raw):
                    continue
                line = raw.decode("ascii")
                block.extend(Match(index, m.start(), line, base, size) for m in pattern.finditer(line))
    return matches


def apply_word(writer, number, match, old, new):
    page = writer.pages[number - 1]
    if match not in find_matches(page, old):
        raise PdfProblem("The selected text changed. Open the source again.")
    content = page.get_contents()
    ops = content.operations
    widths = CORE_FONT_METRICS[match.font].character_widths
    difference = sum(widths[c] for c in old) - sum(widths[c] for c in new)
    if difference < 0:
        raise PdfProblem("The replacement is wider than the original word at this font size.")
    if len(old) != len(new) and any(op in (b"Tc", b'"') for _, op in ops):
        raise PdfProblem("Custom character spacing prevents a reliable fit for this word.")
    before = match.line[:match.start]
    after = match.line[match.start + len(old):]
    # A negative TJ adjustment advances by the unused width, in thousandths
    # of a font unit. The existing font, size and line matrix stay in effect.
    parts = ArrayObject([ByteStringObject((before + new).encode("ascii"))])
    if difference:
        parts.append(FloatObject(-difference))
    if after:
        parts.append(ByteStringObject(after.encode("ascii")))
    ops[match.index] = ([parts], b"TJ") if difference else (
        [ByteStringObject((before + new + after).encode("ascii"))], b"Tj")
    content.operations = ops
    # Detach this page's stream in case another page references the original.
    page[NameObject("/Contents")] = writer._add_object(content)


def replace_word(ask_source, ask_path, confirm, show_report):
    source = ask_source()
    if not source:
        return
    path, total = source
    value = input(f"Page number (1-{total}): ").strip()
    if not value.isascii() or not value.isdigit() or not 1 <= int(value) <= total:
        raise PdfProblem("Enter a valid page number.")
    number = int(value)
    old = input("Word to find (case-sensitive): ").strip()
    new = input("Replacement word: ").strip()
    if not all(re.fullmatch(r"[A-Za-z]+", word) for word in (old, new)):
        raise PdfProblem("Enter one word using English letters in each field.")
    matches = find_matches(open_pdf(path).pages[number - 1], old)
    if not matches:
        raise PdfProblem("No editable whole-word match on this page. Scans, embedded fonts and complex text runs are unsupported.")
    for i, hit in enumerate(matches, 1):
        end = hit.start + len(old)
        print(f"{i}. {hit.line[:hit.start]}[{old}]{hit.line[end:]}")
    choice = input("Occurrence number: ").strip() if len(matches) > 1 else "1"
    if not choice.isascii() or not choice.isdigit() or not 1 <= int(choice) <= len(matches):
        raise PdfProblem("Enter one of the listed occurrence numbers.")
    match = matches[int(choice) - 1]
    output = ask_path("New output PDF: ")
    if not output:
        return
    if output.suffix.lower() != ".pdf" or output.exists() or output.is_symlink():
        raise PdfProblem("Choose an unused filename ending in .pdf.")
    with TemporaryDirectory(dir=output.parent) as folder:
        preview = Path(folder).absolute() / "preview.pdf"
        plan = [PageChoice(path, i) for i in range(1, total + 1)]
        warnings = write_pdf(plan, preview, edit_pages=lambda w: apply_word(w, number, match, old, new))
        print(f"Page {number}: {old} -> {new} ({match.font}, existing size {match.size:g}).")
        print(f"Open the preview, then close it before continuing:\n{preview}")
        show_report(warnings)
        if confirm(f"Save the preview to {output}? [y/N]: "):
            publish_new_pdf(preview, output)
            print(f"Saved {output.absolute()}.")
