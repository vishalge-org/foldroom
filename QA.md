# Foldroom QA

Run on Windows with Python 3.14, Edge headless, and the installed LibreOffice converter. The full Python suite passed all 44 tests. The expanded Edge audit passed with the bundled practice files.

| Area | Browser and backend checks |
|---|---|
| File and page controls | PDF picker, page selector, split ZIP import, archive member selection, zoom, and invalid or encrypted files. |
| Main edit flow | Word click, correction, preview navigation, back, named downloads compared with preview bytes, apply, undo, and redo. |
| Image | Local image picker, move gesture, resize handle, preview, apply and undo; Python tests also check JPEG, alpha, target page geometry and bounds. |
| Pages | Reorder, rotate, crop, extract, delete, merge, both split modes, ZIP download, and custom page dimensions. |
| Content | Paragraph style/wrapping and overflow, OCR on a scan, compression, metadata inspector, text search and text download, form field creation, and all four page-mark styles. |
| Privacy and export | Redaction preview, removal of underlying source objects in the redacted export, Word text export, DOCX import, and opt-in recovery, restore and deletion. Separate sample conversions verified XLSX and PPTX. |

## Findings corrected

- The UI could briefly show an old page as ready and leave stale controls while the next page loaded. It now clears those controls and shows “Opening page…” until the new page is ready.
- A report with no results could be downloaded as if it contained extracted text. Text download now checks for actual matching content.

## Scope of the result

These are representative functional tests, not an exhaustive claim about every PDF producer, browser, operating system, or accessibility device. See the deployment guide for known limits around scanned pages, complex layouts, fonts, Office fidelity, redaction and compression. Repeat this audit before publishing future changes.
