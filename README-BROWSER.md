# Browser edition

Open [Foldroom](https://vishalge-org.github.io/foldroom/) in a current browser. Open a PDF, click an underlined word to correct existing text, reorder, delete or rotate pages, and add text or a PNG/JPEG image. Move additions by clicking inside the page or editing the position fields. Select **Preview edits** to render the actual exported PDF, then use **Save PDF copy**.

The application reads files with browser file APIs and produces a Blob download. No document data is sent to GitHub Pages. No browser storage is used. Closing the tab discards the working copy. The site serves PDF.js 6.5.438 (Apache-2.0) and pdf-lib 1.17.1 (MIT) from `docs/vendor/`. The supplied workshop sample is hosted by the site. File selection and downloads require no accounts or back-end service.

Existing word correction supports English-letter words in simple selectable text runs with standard Helvetica, Times, and Courier fonts. The editor rewrites the existing text instruction and preserves its font and size. A narrower word receives spacing compensation so the rest of the line keeps its position. Wider words, embedded/custom-encoded fonts, scans, and complex drawing instructions are unsupported. OCR, reflow, true redaction, and Office conversion are desktop features. See the desktop edition for advanced tools. Editing may invalidate digital signatures. Password-protected files are unsupported. This viewer uses system fonts and cannot render all complex font mappings or image encodings. Review the complete exported document before relying on it.

## Develop and verify

Serve `docs/` using `python -m http.server 8765 --bind 127.0.0.1 --directory docs`. Open its address or run `node test_browser_edition.mjs http://127.0.0.1:8765/` with Edge and Node.js 24 on Windows. This test can also target the published Pages URL. GitHub Pages serves the `main` branch's `/docs` directory.
