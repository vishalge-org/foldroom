# Local PDF merge, split, and reorder

The page engine takes a list of `(file, page, rotation)` choices. Order in the list becomes order in the new PDF. Page numbers start at 1. Rotation is an extra clockwise turn in degrees and defaults to zero. The merge prompt builds the list, previews it, and asks you to confirm before saving. It works locally and requires a new output filename.

Image placement also uses [Pillow (MIT-CMU)](https://github.com/python-pillow/Pillow/blob/main/LICENSE). The PDF engine uses [pypdf (BSD 3-Clause)](https://github.com/py-pdf/pypdf/blob/main/LICENSE). Python and its standard library are covered by the [Python Software Foundation License](https://docs.python.org/3/license.html).

## Run on Windows

Open PowerShell in this folder and run these commands. The first two create a project-specific Python environment and install the pinned dependency.

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe main.py
```

Enter a PDF path and then its page selection. Press Enter at the page prompt to include the whole file. Enter as many source PDFs as you need, then leave the source path blank. Enter a new output filename, review the page order, and type `y` to save. Press Enter at the confirmation to cancel.

| Selection | What it includes |
| --- | --- |
| `1-3, 7, 5` | Pages 1, 2, 3, 7 and 5, in that order |
| `end` or `2-end` | The last page, or all pages from 2 through the end |
| `odd` or `even` | Pages with odd or even numbers, respectively |
| `reverse` | The entire file, last page first. Use it by itself. |
| `1, 1, 2` | Page 1 twice, followed by page 2 |

## Try the included PDFs

1. Enter `samples\first.pdf` and press Enter at the page prompt.
2. Enter `samples\second.pdf` and press Enter at the page prompt.
3. Press Enter at the next source prompt. Choose `merged.pdf` as the output and review the order. Type `y` to save.
4. Open `merged.pdf` in Edge and Adobe Acrobat Reader if available. Expect three pages labelled `A1`, `A2`, and `B1`. Select and copy each label, and check that none of the labels overlap or are cut off.
5. In a reader that shows PDF bookmarks, select `Bookmark A2` and `Bookmark B1`. They should jump to pages 2 and 3. The label on page `A1` is also a web link to `example.com`. Both inputs have an editable field named `name`. After merging they are separate fields, prefilled with `A1` and `B1`.
6. Try the same merge again with the same output filename. The tool should say the file already exists. You can also try a different output name and press Enter at confirmation to verify that cancellation creates no file.

For the warning test, merge only page `1` of `first.pdf` with `second.pdf` and choose a fresh output name. Expect `A1, B1` and warnings that a link and a bookmark pointed to the omitted page `A2`.

## Split a PDF

```powershell
.\.venv\Scripts\python.exe main.py split
```

1. Enter the path to one source PDF. For this example, use `merged.pdf` from the merge test above.
2. Choose `1` for user-defined selections. Enter `1-2; 3-end` to make two files. Semicolons separate output files. Within each selection, ranges, commas, and the usual page selectors control which pages go into that file and in what order. A source page can appear in more than one file.
3. Enter `.` to use the current folder and `section` as the filename prefix. The preview should show `section-01.pdf` with pages 1 and 2, and `section-02.pdf` with page 3. Press Enter to cancel, or type `y` to save.
4. Open both output files. The first should contain selectable `A1` and `A2`, and the second should contain selectable `B1`. Check that the page content is fully visible. Open the source again and confirm that it still has all three pages.
5. Run the command again, choose `2` for one file per page, and use a new prefix, such as `page`. Expect `page-01.pdf`, `page-02.pdf`, and `page-03.pdf`, with one page each in source order.

Each output PDF has its own bookmark and link destinations. The tool reports when an internal link or bookmark targets a page outside that output file. Split stages and checks all PDFs before giving them their final names. An existing file is never overwritten.

## Reorder pages in a PDF

```powershell
.\.venv\Scripts\python.exe main.py reorder
```

1. Enter `merged.pdf` from the merge test above as the source. It has pages labelled `A1`, `A2`, and `B1`.
2. Enter `3, 1-2` as the new order. You can use the same selectors as merge, as long as each source page appears exactly once. Enter `reverse` to reverse the whole file.
3. Enter `reordered.pdf` as the output. The preview should list source pages `3, 1, 2` in that order. Type `y` to save or press Enter to cancel.
4. Open the new PDF. Expect `B1`, `A1`, and `A2`, with all three labels still selectable and fully visible. The `Bookmark B1` and `Bookmark A2` bookmarks should now jump to pages 1 and 3. The original should still open in its original order.

## Place an image or your own signature

Run `.\.venv\Scripts\python.exe main.py image`. Enter `samples\first.pdf`, then `samples\placement.png`. Choose page 2, left 72, top 180, and width 144. Width and offsets use points (72 per inch). The height is calculated from the image proportions.

Choose a new output filename. While the program waits, open the displayed preview path in a PDF reader. Expect a blue rounded rectangle two inches wide below the selectable A2 label. Page 1 should look the same. Close the preview, then type `y` to save those exact bytes or press Enter to cancel. For a handwritten signature, choose your own PNG or JPG instead. This places a visible image and does not create a digital signature. Transparent PNGs retain their transparency. An opaque background covers underlying content.

## Correct a single word

Run `.\.venv\Scripts\python.exe main.py replace`. Use `samples\typo.pdf`, page `1`, find `Pyhton`, replace it with `Python`, and choose `corrected.pdf`. When several editable occurrences match, the prompt brackets each match in context. Open the temporary preview while the terminal waits. Expect the selectable line “Skills: Python and SQL” in the original font and size. Close the preview and type `y` to save that exact file, or press Enter to cancel.

This command supports English-letter words in simple, selectable text using standard Helvetica, Times, or Courier fonts. The existing font and size stay in effect. A shorter word leaves extra space after it so the following text keeps its position. A wider word is declined. Embedded or custom-encoded fonts, scans, and words split across drawing instructions require different editing techniques.

## Local browser exercise

Install the updated requirements, then run `.\.venv\Scripts\python.exe main.py web`. Open the printed local address. Click **Pyhton** on the sample page (or Tab to **Edit Pyhton** and press Enter), type **Python**, and choose **Preview correction**. **Back to original** lets you compare the pages. **Save corrected PDF** downloads the exact preview as `corrected.pdf`. Press Ctrl+C in the terminal to stop the server.

Use **Open local PDF** to choose a PDF up to 32 MiB. Choose a page, click an outlined word, enter its replacement, and preview. The downloaded copy contains every page and uses the source name followed by `-corrected.pdf`. The browser sends the selected file only to the loopback server, which removes its temporary input and preview after each request. For a practice run, open `samples/page-selection.pdf`, select page 2 and correct the second **Pyhton**. Expect **Pyhton and Python** on page 2 and **First Pyhton** on page 1. Page rendering and word positions come from [pypdfium2 (Apache-2.0 or BSD-3-Clause)](https://github.com/pypdfium2-team/pypdfium2#licensing). The temporary PDF is removed after each preview request. Editing a digitally signed PDF can invalidate its signature.

## Run the automatic tests

The Python suite includes the browser server routes, click-target alignment, and downloadable PDF. For an optional end-to-end Windows test with Edge and Node.js 24 installed, start the web command and run `node test_web_browser.mjs <local-url>` in a second terminal, substituting the printed address.

```powershell
.\.venv\Scripts\python.exe -m unittest -v
```

The tests generate their own PDF fixtures in a temporary folder and remove them afterward. They cover merge, both split modes, and reorder, including selectable text, preview confirmation and cancellation, existing filenames, and cleanup after a failed split.

## What the checks cover

The engine reads the result back before publishing it. It checks URL and internal page links, named bookmarks and their page targets, form widgets on selected pages, and the types and values of common fields. Form field names gain a source prefix such as `source_1` to prevent collisions. This is a structural check. It cannot establish how every PDF reader handles form scripts, XFA forms, or custom link actions.

Editing a digitally signed PDF can invalidate its signature. The tool warns before saving and looks for populated signature fields or certification markers. It does not validate signatures.
`DEPLOY.md` describes the Foldroom workbench, local installation, supported workflows, and current limits.

More documentation: [AI maintainer handoff](README-AI.md) and [interview guide](README-INTERVIEW.md).

## Open in your browser

[Launch Foldroom online](https://vishalge-org.github.io/foldroom/). Open a PDF, correct supported words, merge or split pages, drag in images, reflow plain text, run English OCR, or compress the document, then preview and download the edited copy. The website processes documents in the browser without sending them to a server. See [the browser edition guide](README-BROWSER.md) for supported features and the offline-edit test. The browser edition also supports secure image-only redaction, local text-based Office conversion, form fields, metadata inspection, and opt-in recovery. The desktop edition is optional for richer Office fidelity and offline startup.
