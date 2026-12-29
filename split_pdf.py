"""Turn one source PDF into several page plans and save them together."""

import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from pdf_pages import PageChoice, PdfProblem, parse_pages, publish_new_pdf, write_pdf


def parse_groups(selection: str, total: int) -> list[list[int]]:
    """Split on semicolons, then use the shared selector for each output."""
    groups = selection.split(";")
    if any(not group.strip() for group in groups):
        raise PdfProblem("Enter a selection for every file, such as 1-2; 3-end.")
    return [parse_pages(group, total) for group in groups]


def plan_split(
    source: Path, groups: list[list[int]], folder: Path, prefix: str,
) -> dict[Path, list[PageChoice]]:
    """Choose readable output names and check for conflicts before preview."""
    if not folder.is_dir():
        raise PdfProblem(f"Choose an existing output folder: {folder}")
    if not prefix or prefix.endswith((".", " ")) or re.search(r'[<>:"/\\|?*\x00-\x1f]', prefix):
        raise PdfProblem("Enter a filename prefix such as chapter, without a path or extension.")

    digits = max(2, len(str(len(groups))))
    outputs = {}
    for index, pages in enumerate(groups, 1):
        output = folder / f"{prefix}-{index:0{digits}d}.pdf"
        if output.exists() or output.is_symlink():
            raise PdfProblem(f"The output already exists. Choose a different prefix: {output}")
        outputs[output] = [PageChoice(source, page) for page in pages]
    return outputs


def write_split(outputs: dict[Path, list[PageChoice]]) -> dict[Path, list[str]]:
    """Build every part first, then publish each under its previewed name."""
    report = {}
    folder = next(iter(outputs)).parent
    with TemporaryDirectory(dir=folder, prefix=".pdf-split-") as staging_folder:
        staging = Path(staging_folder)
        for output, choices in outputs.items():
            report[output] = write_pdf(choices, staging / output.name)

        attempted = {}
        try:
            for output in outputs:
                staged = staging / output.name
                attempted[output] = staged.stat()
                publish_new_pdf(staged, output)
        except BaseException:
            # If publication stops midway, remove only this batch's files.
            # A competing file that caused the failure must be left in place.
            for output, identity in attempted.items():
                try:
                    if os.path.samestat(output.lstat(), identity):
                        output.unlink()
                except FileNotFoundError:
                    pass
            raise
    return report
