# Foldroom | AI maintainer handoff

Foldroom is a single-user PDF workbench. The release is a Python app that binds to Windows loopback. A public download site distributes the source and launcher. It never receives users' documents.

## Start, test, and deploy

- Windows with Python 3.11+ and a current browser. Run `py -m venv .venv`, `.\.venv\Scripts\python.exe -m pip install -r requirements.txt`, and `.\.venv\Scripts\python.exe main.py web`. `start-windows.ps1` automates these steps.
- The default origin is `http://127.0.0.1:51150/`. Use `FOLDROOM_PORT` for another port. Browser recovery is origin-specific. Stop an earlier instance before updating.
- Install LibreOffice for DOCX/XLSX/PPTX import, or set `FOLDROOM_SOFFICE` to its executable. Windows discovery checks Program Files. The launcher does not silently install LibreOffice.
- Run `.\.venv\Scripts\python.exe -m unittest -v`. A real DOCX round-trip test skips when LibreOffice is missing. Run `node test_web_browser.mjs http://127.0.0.1:51150/` with Edge, Node 24 and LibreOffice for the complete browser test. The CDP automation launches a temporary profile, uses generated or bundled practice files, and removes profile and downloads at exit.
- GitHub Pages hosts `docs/` as a download page. Publish a versioned GitHub release and attach the source ZIP as `Foldroom.zip`. Do not deploy the Python server publicly for the current privacy requirement. Pages contains no document processing endpoint.

## Stack and repository layout

| Component | Role |
|---|---|
| Python standard library | CLI, HTTP server, archive handling, paths, temporary workspaces, subprocess orchestration, XML and tests. |
| pypdf 7.4.2 (BSD-3-Clause) | Shared page assembly, page selection, source page cloning, link/outline/form checks, and simple text drawing edits. |
| Pillow 12.0.0 (MIT-CMU) | PNG/JPEG import, EXIF orientation, alpha masks, and redaction pixel masks. |
| pypdfium2 5.16.1 (Apache-2.0 or BSD-3-Clause, plus PDFium notices) | True page bitmap rendering and text bounding boxes. |
| PyMuPDF 1.26.7 (AGPL or commercial) | OCR layer generation, text extraction, compression, paragraph layout, PDF form fields, crops, stamps and redaction output. |
| Tesseract English fast model (Apache-2.0) | Bundled in `tessdata/`; English OCR is offline. |
| LibreOffice (MPL 2.0, plus component licenses) | Separate optional local conversion engine. |
| HTML, CSS, JS and IndexedDB | Browser tool panels, geometry, previews, downloads and opt-in one-copy recovery. |

- `main.py` is the entry point. Omitting the command starts merge. Commands include `merge`, `split`, `reorder`, `image`, `replace`, and `web`.
- `pdf_pages.py` provides `PageChoice(file, page, rotation)` and `write_pdf`. The page engine stages output, reopens it, verifies structural features, and publishes only to a new path. The callback applies edits after page assembly. `split_pdf.py` builds split plans and rolls back partially published outputs when possible.
- `placement.py` creates image XObjects; a grayscale soft mask preserves PNG transparency. Coordinates are measured from the visible page's top-left and mapped through crop, user unit and rotation. `words.py` rewrites supported text instructions while preserving font and size. For a smaller word, a text advance keeps following text in place. Wider or unsupported text is rejected.
- `web_editor.py` serves fixed assets and the initial practice PDF, exposes `/page`, `/preview` and `/tool`, and binds to 127.0.0.1. It validates host/origin, request type and size. PDF and Office inputs are processed in temporary per-request directories. PDFium rendering is serialized. The page route derives click targets from renderer character boxes and suppresses unmatched occurrence counts.
- `studio.py` dispatches web tools. Page order, extract, merge, split, delete, rotate, resize and image placement reuse the shared page engine. Document tools use a MuPDF lock. Reflow rewraps selected text-only pages with margins, font metrics, leading, justification, page breaks and short-paragraph protection. OCR uses English data for image-only pages. Compression iterates image resolution and quality, keeping the original bytes if compression grows the file. It reports any missed target. Text search exports page-labelled lines. Form fields, page marks and metadata inspection use MuPDF.
- `local_exports.py` creates text-based DOCX with standard Open XML parts; Word preview shows the exported paragraphs. LibreOffice import validates the container, rejects external relationships, macros and embedded objects, uses a disposable headless profile, disables macro execution, and times out. Redaction rebuilds the entire export from masked page pixels; it copies no original PDF objects. It loses selectable text and interactive content and must still be reviewed for visible material elsewhere.
- `studio.js` keeps the working file in memory, previews server-returned bytes and downloads those exact bytes on demand. Applying an edit starts a new working copy. Session undo and redo store earlier files; revision counters suppress stale responses. ZIPs are browsed by member, without extracting arbitrary paths. `drafts.js` keeps one opt-in IndexedDB recovery copy including page number. Pending previews and undo history are not persisted. `editor.html` and `studio.css` define the tool rail, document canvas and inspector.

## Verification and change risks

The Python suite tests text selection, positions and render comparison, rotation/crops, forms, redaction output, OCR, reflow overflow, Office output, ZIP handling, safety checks, and loopback routes. Browser tests drive uploads, previews, downloads, editing and recovery. See `QA.md` for the current validation record. Test files create synthetic inputs. Do not ship personal PDFs, virtual environments, profiles, secrets, or temporary working files.

Current limits include 32 MiB per uploaded file, English OCR, conservative simple-text correction, reflow limited to text-only pages, text-based Word export, and possible signature invalidation on edits. Crop is a viewport operation. It does not redact. Review licenses before redistribution, particularly PyMuPDF and bundled OCR data. See `DEPLOY.md` for installation and remaining functional boundaries.

