"""Interactive, local PDF merge, split, and reorder commands."""

import argparse
from pathlib import Path
import sys

from pypdf.errors import PyPdfError

from pdf_pages import (
    PageChoice, PdfProblem, has_signature, open_pdf, parse_page_order, parse_pages, write_pdf,
)
from split_pdf import parse_groups, plan_split, write_split


def ask_path(prompt: str) -> Path | None:
    # Windows can paste paths surrounded by double quotes.
    value = input(prompt).strip().strip('"')
    return Path(value).expanduser() if value else None


def ask_source() -> tuple[Path, int] | None:
    while (path := ask_path("\nSource PDF: ")) is not None:
        try:
            reader = open_pdf(path)
        except PdfProblem as error:
            print(error)
            continue
        if has_signature(reader):
            print(f"Warning: {path.name} appears digitally signed.")
        return path.resolve(), len(reader.pages)
    return None


def confirm(prompt: str) -> bool:
    print("Editing a digitally signed PDF can invalidate its signature.")
    if input(prompt).strip().lower() in {"y", "yes"}:
        return True
    print("Cancelled. Nothing saved.")
    return False


def show_report(warnings: list[str]) -> None:
    if warnings:
        for warning in warnings:
            print(f"Warning: {warning}")
    else:
        print("Link, bookmark and form checks found no losses in the features checked.")


def merge() -> None:
    print("Merge PDF pages locally")
    print("Enter source PDFs in the order you want them. Blank finishes the list.")
    choices = []
    while (source := ask_source()) is not None:
        path, total = source
        print(f"Pages: {total}. Examples: 1-3, 7, 5 | 2-end | odd | even | reverse")
        while True:
            selection = input("Which pages? [Enter for all]: ")
            try:
                pages = parse_pages(selection, total)
            except PdfProblem as error:
                print(error)
                continue
            choices.extend(PageChoice(path, page) for page in pages)
            break

    if not choices:
        print("No pages selected. Nothing saved.")
        return

    preview_and_save(choices)


def preview_and_save(choices: list[PageChoice]) -> None:
    """Show the source page at each new position before writing the PDF."""
    output = ask_path("Output PDF (enter a new filename): ")
    if output is None:
        print("Cancelled. Nothing saved.")
        return
    if output.suffix.lower() != ".pdf":
        raise PdfProblem("The output filename must end in .pdf.")
    print("\nFinal page order")
    for index, choice in enumerate(choices, 1):
        print(f"  {index}. {choice.file} — page {choice.page}")
    print(f"Save to: {output.absolute()}")
    if confirm("Save this PDF? [y/N]: "):
        warnings = write_pdf(choices, output)
        print(f"Saved {len(choices)} page(s) to {output.absolute()}.")
        show_report(warnings)


def ask_split_groups(total: int) -> list[list[int]]:
    print(f"Pages: {total}")
    while True:
        mode = input("Split mode [1 = page ranges, 2 = one file per page]: ").strip()
        if mode == "2":
            return [[page] for page in range(1, total + 1)]
        if mode == "1":
            break
        print("Enter 1 or 2.")

    while True:
        selection = input("Enter one selection per file, separated by semicolons (e.g. 1-2; 3-end): ")
        try:
            return parse_groups(selection, total)
        except PdfProblem as error:
            print(error)


def split() -> None:
    print("Split a PDF locally")
    source = ask_source()
    if source is None:
        print("Cancelled. Nothing saved.")
        return
    path, total = source
    groups = ask_split_groups(total)

    while True:
        folder = ask_path("Output folder (enter . for current folder, or leave blank to cancel): ")
        if folder is None:
            print("Cancelled. Nothing saved.")
            return
        prefix = input("Output filename prefix (e.g. chapter): ").strip()
        try:
            outputs = plan_split(path, groups, folder.absolute(), prefix)
            break
        except PdfProblem as error:
            print(error)

    print(f"\nSplit preview for {path}")
    for output, choices in outputs.items():
        pages = ", ".join(str(choice.page) for choice in choices)
        print(f"  {output} — source page(s) {pages}")
    if confirm(f"Save these {len(outputs)} PDF(s)? [y/N]: "):
        for output, warnings in write_split(outputs).items():
            print(f"Saved {output}.")
            show_report(warnings)


def reorder() -> None:
    print("Reorder pages in a PDF locally")
    source = ask_source()
    if source is None:
        print("Cancelled. Nothing saved.")
        return
    path, total = source
    print(f"Pages: {total}. Include each page once. Use reverse to flip the entire order.")
    while True:
        selection = input("New page order (e.g. 2, 1, 3-end): ")
        try:
            pages = parse_page_order(selection, total)
        except PdfProblem as error:
            print(error)
            continue
        preview_and_save([PageChoice(path, page) for page in pages])
        return


def main() -> int:
    from placement import place_image
    from words import replace_word
    from web_editor import serve

    commands = {"merge": merge, "split": split, "reorder": reorder, "web": serve,
                "image": lambda: place_image(ask_source, ask_path, confirm, show_report),
                "replace": lambda: replace_word(ask_source, ask_path, confirm, show_report)}
    parser = argparse.ArgumentParser(description="Merge, split, or reorder PDF pages locally.")
    parser.add_argument("command", nargs="?", default="merge", choices=commands)
    arguments = parser.parse_args()
    try:
        commands[arguments.command]()
        return 0
    except (EOFError, KeyboardInterrupt):
        print("\nCancelled.")
        return 0
    except (PdfProblem, OSError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    except (PyPdfError, ValueError, KeyError, TypeError, RecursionError) as error:
        print(f"A PDF is damaged or has a structure this tool cannot read: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
