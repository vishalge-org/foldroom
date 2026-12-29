"""Read and write ordered page plans. Page numbers are one-based."""

from collections import Counter
from dataclasses import dataclass
from itertools import groupby
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile

from pypdf import PdfReader, PdfWriter
from pypdf.errors import PyPdfError
from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject


class PdfProblem(Exception):
    """An error we can explain to the user."""


@dataclass(frozen=True)
class PageChoice:
    file: Path
    page: int
    rotation: int = 0  # Extra clockwise degrees, relative to the source page.


def parse_pages(selection: str, total: int) -> list[int]:
    """Expand a page selection in the order the user typed it."""
    selection = selection.strip().lower()
    if selection in {"", "all"}:
        return list(range(1, total + 1))
    if selection == "reverse":
        return list(range(total, 0, -1))

    def page_number(value: str) -> int:
        number = total if value == "end" else int(value)
        if not 1 <= number <= total:
            raise PdfProblem(f"Page {number} is outside this PDF's range of 1–{total}.")
        return number

    pages = []
    for part in selection.split(","):
        part = part.strip()
        if part in {"odd", "even"}:
            pages.extend(range(1 if part == "odd" else 2, total + 1, 2))
            continue
        match = re.fullmatch(r"([0-9]+|end)(?:\s*-\s*([0-9]+|end))?", part)
        if match is None:
            raise PdfProblem(f"Invalid page choice {part!r}. Try 1-3, end, odd, even, or reverse.")
        first, last = match.groups()
        start = page_number(first)
        stop = page_number(last) if last else start
        if stop < start:
            raise PdfProblem("Enter ranges in ascending order, such as 2-end.")
        pages.extend(range(start, stop + 1))
    if not pages:
        raise PdfProblem("That selection contains no pages.")
    return pages


def parse_page_order(selection: str, total: int) -> list[int]:
    """A reorder must use every source page exactly once."""
    if not selection.strip():
        raise PdfProblem("Enter a new page order, such as reverse.")
    pages = parse_pages(selection, total)
    counts = Counter(pages)
    missing = [str(page) for page in range(1, total + 1) if page not in counts]
    repeated = [str(page) for page, count in counts.items() if count > 1]
    if missing or repeated:
        details = []
        if missing:
            details.append(f"Missing pages: {', '.join(missing)}.")
        if repeated:
            details.append(f"Repeated pages: {', '.join(repeated)}.")
        raise PdfProblem("Use each page exactly once. " + " ".join(details))
    return pages


def open_pdf(path: Path) -> PdfReader:
    """Read the source into memory and check that its page tree is readable."""
    try:
        reader = PdfReader(path)
        if reader.is_encrypted:
            raise PdfProblem(f"Password-protected or encrypted PDF: {path}. Use an unlocked copy.")
        if not reader.pages:
            raise PdfProblem(f"This PDF has no pages: {path}")
        return reader
    except FileNotFoundError as error:
        raise PdfProblem(f"File not found: {path}") from error
    except OSError as error:
        raise PdfProblem(f"Could not read {path}: {error.strerror or error}") from error
    except (PyPdfError, ValueError, KeyError, TypeError, RecursionError) as error:
        raise PdfProblem(f"Damaged or unreadable PDF: {path}. {error}") from error


def has_signature(reader: PdfReader) -> bool:
    """Look for certification or a filled signature field without validating it."""
    permissions = reader.root_object.get("/Perms")
    if permissions and "/DocMDP" in permissions.get_object():
        return True
    return any(
        field.get("/FT") == "/Sig" and isinstance(field.get("/V"), DictionaryObject)
        for field in (reader.get_fields() or {}).values()
    )


def _outline_items(items):
    for item in items:
        if isinstance(item, list):
            yield from _outline_items(item)
        else:
            yield item


def _destination_page(reader, destination):
    if isinstance(destination, str):
        named = reader.named_destinations.get(destination)
        return reader.get_destination_page_number(named) if named else None
    if isinstance(destination, ArrayObject) and destination:
        target = destination[0]
        if isinstance(target, IndirectObject):
            return reader.get_page_number(target.get_object())
        if isinstance(target, int) and 0 <= target < len(reader.pages):
            return target
    return None


def _field_name(widget):
    """Join the partial names on a widget and its parent fields."""
    names = []
    visited = set()
    while isinstance(widget, DictionaryObject) and id(widget) not in visited:
        visited.add(id(widget))
        if widget.get("/T"):
            names.append(str(widget["/T"]))
        parent = widget.get("/Parent")
        widget = parent.get_object() if parent is not None else None
    return ".".join(reversed(names))


def _page_features(reader, page, target_at):
    """Record link actions and form widget names on one page."""
    links, widgets = Counter(), Counter()
    annotations = page.get("/Annots")
    for reference in annotations.get_object() if annotations else []:
        annotation = reference.get_object()
        subtype = annotation.get("/Subtype")
        if subtype == "/Widget":
            widgets[_field_name(annotation)] += 1
        elif subtype == "/Link":
            action = annotation.get("/A")
            action = action.get_object() if action else {}
            kind = action.get("/S")
            if kind == "/URI":
                links["URL", str(action.get("/URI"))] += 1
            elif kind == "/GoTo" or "/Dest" in annotation:
                destination = action.get("/D") if kind == "/GoTo" else annotation.get("/Dest")
                number = _destination_page(reader, destination)
                links["page", target_at(number)] += 1
            else:
                links["other action", str(kind)] += 1
    return links, widgets


def _registered_fields(reader):
    # Match PDF field names even when a field has a separate export name (/TM).
    return {
        _field_name(field.indirect_reference.get_object()): field
        for field in (reader.get_fields() or {}).values()
    }


def _audit(readers, choices, result) -> list[str]:
    """Compare source features with the PDF read back from disk."""
    warnings = []
    expected_bookmarks, actual_bookmarks = Counter(), Counter()
    selected = set((choice.file, choice.page - 1) for choice in choices)

    def output_target(number):
        if number is not None and 0 <= number < len(choices):
            choice = choices[number]
            return choice.file, choice.page - 1
        return None

    for path, reader in readers.items():
        for item in _outline_items(reader.outline):
            number = reader.get_destination_page_number(item)
            if (path, number) in selected:
                expected_bookmarks[item.title, (path, number)] += 1
            elif number is not None and number >= 0:
                warnings.append(f'{path.name}: bookmark "{item.title}" targets an omitted page.')
            else:
                warnings.append(f'{path.name}: could not verify the target of bookmark "{item.title}".')
        form = reader.root_object.get("/AcroForm")
        if form and "/XFA" in form.get_object():
            warnings.append(f"{path.name}: this check cannot verify XFA form data.")

    for item in _outline_items(result.outline):
        target = output_target(result.get_destination_page_number(item))
        actual_bookmarks[item.title, target] += 1
    for (title, (path, _)), count in (expected_bookmarks - actual_bookmarks).items():
        warnings.append(f'{path.name}: {count} bookmark(s) titled "{title}" are missing or retargeted.')

    registered = _registered_fields(result)
    source_fields = {path: _registered_fields(reader) for path, reader in readers.items()}
    for index, choice in enumerate(choices):
        source = readers[choice.file]
        expected_links, expected_widgets = _page_features(
            source, source.pages[choice.page - 1], lambda number: (choice.file, number)
        )
        actual_links, actual_widgets = _page_features(result, result.pages[index], output_target)
        for (kind, target), count in (expected_links - actual_links).items():
            reason = "missing or changed"
            if kind == "page" and target[1] is not None and target not in selected:
                reason = "pointed to an omitted page"
            warnings.append(f"Output page {index + 1}: {count} {kind} link(s) {reason}.")
        if any(kind == "other action" for kind, _ in expected_links):
            warnings.append(f"Output page {index + 1}: custom link actions were checked by type only.")
        for name, count in (expected_widgets - actual_widgets).items():
            warnings.append(f"Output page {index + 1}: {count} widget(s) missing for {name!r}.")
        for name in expected_widgets:
            original = source_fields[choice.file].get(name)
            field = registered.get(name)
            if field is None or (original and field.get("/FT") != original.get("/FT")):
                warnings.append(f"Output page {index + 1}: form field {name!r} is missing or changed type.")
            elif original and original.get("/FT") in {"/Tx", "/Btn", "/Ch"}:
                if original.get("/V") != field.get("/V"):
                    warnings.append(f"Output page {index + 1}: form field {name!r} changed value.")
    return warnings


def publish_new_pdf(staged: Path, output: Path) -> None:
    """Publish a staged PDF without replacing an existing path."""
    try:
        # Windows rename fails if the name already exists, even after a race.
        if os.name == "nt":
            staged.rename(output)
        else:
            os.link(staged, output)
    except FileExistsError as error:
        raise PdfProblem(f"The output already exists. Choose a new filename: {output}") from error


def write_pdf(choices: list[PageChoice], output: Path, *, edit_pages=None) -> list[str]:
    """Write the page plan to a new file and return preservation warnings."""
    if not choices:
        raise PdfProblem("Choose at least one page.")
    choices = [PageChoice(item.file.resolve(), item.page, item.rotation) for item in choices]
    output = output.absolute()
    if output.exists() or output.is_symlink():
        raise PdfProblem(f"The output already exists. Choose a new filename: {output}")

    readers = {}
    for choice in choices:
        if choice.file not in readers:
            readers[choice.file] = open_pdf(choice.file)
        if not 1 <= choice.page <= len(readers[choice.file].pages):
            raise PdfProblem(f"Page {choice.page} is out of range for {choice.file}.")
        if choice.rotation % 90:
            raise PdfProblem("Rotation must be a multiple of 90 degrees.")

    warnings = []
    for index, (path, reader) in enumerate(readers.items(), 1):
        if has_signature(reader):
            warnings.append(f"{path.name}: editing a digitally signed PDF can invalidate its signature.")
        # Group source forms so fields from different PDFs can share a local name.
        if reader.get_fields():
            reader.add_form_topname(f"source_{index}")

    writer = PdfWriter()
    offset = 0
    # Copy each consecutive run together so pypdf can remap links within it.
    for path, run in groupby(choices, key=lambda choice: choice.file):
        batch = list(run)
        source = readers[path]
        writer.append(source, pages=[choice.page - 1 for choice in batch])
        for index, choice in enumerate(batch, offset):
            base_rotation = source.pages[choice.page - 1].rotation
            writer.pages[index].rotation = (base_rotation + choice.rotation) % 360
        offset += len(batch)

    if edit_pages is not None:
        edit_pages(writer)

    temporary = None
    try:
        # Write and reopen a temporary file before publishing the final name.
        with NamedTemporaryFile(dir=output.parent, suffix=".tmp", delete=False) as stream:
            temporary = Path(stream.name)
            writer.write(stream)
        result = PdfReader(temporary)
        if len(result.pages) != len(choices):
            raise PdfProblem("The saved PDF has an unexpected page count.")
        warnings.extend(_audit(readers, choices, result))
        publish_new_pdf(temporary, output)
    except OSError as error:
        raise PdfProblem(f"Could not save {output}: {error.strerror or error}") from error
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return warnings
