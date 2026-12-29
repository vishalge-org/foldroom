# Foldroom local deployment

Requires Windows with Python 3.11 or newer and a current browser. Install and launch from the extracted folder.

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe main.py web
```

Alternatively, run `.\start-windows.ps1` from PowerShell. Open the loopback address printed in the terminal. Ctrl+C stops the server. Internet access is needed to install dependencies. PDF processing and English OCR run offline afterward. This is a single-user loopback app.

## Workflows

- Open apy -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe main.py PDF or ZIP containing PDFs. Choose a PDF from the archive list and use the same tools as for a directly opened file. Archives and individual inputs have a 32 MiB limit. Opening another entry starts a separate working copy.
- For an image or your own signature, drop a PNG or JPEG on the paper or choose it in the inspector. Drag the image and its bottom-right corner, or enter position and width in points. Click **Preview placement**. A signature image is a visible mark. Editing a signed PDF may invalidate the digital signature.
- Set the output filename and download the preview, or apply it as the next working copy. Undo and redo hold up to ten prior working copies while the browser stays open. Enable **Local autosave** to store the current applied working copy and page in this browser. **Restore draft** is explicit; **Forget draft** and disabling autosave delete the recovery copy. Pending previews and undo history are session-only. Use the same browser profile and localhost port (51150 by default) to recover a draft. Clear any original recovery copies after sensitive work.
- Organize pages with reorder, append, extract, delete, rotate and split. Split exports a ZIP of PDFs. Crop changes the visible page; hidden material remains in the file. Resize scales the existing page and may change its proportions if you set a different aspect ratio.
- **Redact content** masks a rectangle or matching text on the selected page. The preview is built from newly rendered page images. Original text, attachments, metadata, links, forms and annotation objects are discarded from the output. Review every page for visible repeats and confirm the export before sharing. Use **Recognize text** afterward if you need a selectable layer on a sanitized page.
- **Office conversion** exports a text-based DOCX with a paragraph preview and page breaks. It does not preserve images, tables, or original formatting. Importing DOCX, XLSX, and PPTX requires a local LibreOffice installation ([MPL 2.0](https://www.libreoffice.org/licenses/)). Install LibreOffice before using import, or set `FOLDROOM_SOFFICE` to the absolute path to its executable. Import uses a temporary headless profile, rejects external relationships, macros, embedded objects and encrypted documents, and previews the resulting PDF. Always review the converted layout.
- Paragraph layout rebuilds selected text-only pages. It provides typeface, size, alignment, colour, margins, line spacing and paragraph gaps. Overflow creates more pages. The default page-break option keeps short paragraphs together when possible and avoids isolated first or last lines. Complex layout, grids, illustrations and mixed styles require review and may be rejected. The word-correction tool is limited to simple runs in standard fonts.
- English OCR creates selectable text on the current image-only page. Review names, numbers and punctuation before relying on OCR. Text extraction searches for matching lines throughout the current PDF and can download a text report.
- Compression tries the target while retaining selectable text. Image quality may decrease. The preview reports the actual size and whether the target was reached.
- Page marks, named fillable text fields and metadata inspection are available in the inspector. Metadata inspection reports existing properties.

## Try it

The default workshop page has **Pyhton** and an area for image placement. Use `samples/placement.png` for a placement test, `samples/page-selection.pdf` for text reflow or page operations, and `samples/scan.pdf` for OCR. Search the resulting OCR copy for “page text.” Check that pages outside the edit still open and select their text.

## Verification and licenses

Run `.\.venv\Scripts\python.exe -m unittest -v` for PDF output and loopback tests. For optional Windows UI automation with Edge and Node.js 24, start the server and run `node test_web_browser.mjs <printed-url>`.

PyMuPDF is offered under AGPL or a commercial license. Review its redistribution terms before distributing or hosting a derivative. The bundled English Tesseract model uses Apache-2.0; its license is in `tessdata/LICENSE`. See README.md for existing dependencies.

The release is scoped to local use. Certificate signing, AI commands, arbitrary-layout reflow and production internet hosting remain outside this release. If the default port is in use by a previous Foldroom instance, stop that instance first. An alternate `FOLDROOM_PORT` is possible, but browsers store its recovery drafts separately.
