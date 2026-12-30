"""Serve a local PDF word editor on loopback only."""

from zipfile import BadZipFile, ZipFile
from xml.etree.ElementTree import ParseError
from collections import Counter
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from threading import Lock

from pypdf.errors import PyPdfError
from pypdfium2 import PdfiumError
from pdf_pages import has_signature, PageChoice, PdfProblem, open_pdf, write_pdf
from placement import page_geometry
from studio import run_tool
from local_exports import office_import
from words import apply_word, find_matches

ROOT = Path(__file__).resolve().parent
SAMPLE = ROOT / "samples" / "typo.pdf"
RENDER_LOCK = Lock()  # PDFium calls must not run concurrently.


def encode(data):
    return base64.b64encode(data).decode("ascii")


def render(data, words=None, number=1):
    import pypdfium2 as pdfium

    with RENDER_LOCK, pdfium.PdfDocument(data) as document:
        page = document[number - 1]
        scale = min(1.6, 1800 / max(page.get_size()))
        bitmap = page.render(scale=scale)
        image = bitmap.to_pil()
        stream = BytesIO()
        image.save(stream, format="PNG")
        targets = []
        if words:
            transform = bitmap.get_posconv(page)
            text = page.get_textpage()
            for word, expected in words.items():
                search = text.search(word, match_case=True, match_whole_word=True)
                hits = []
                while (hit := search.get_next()) is not None:
                    hits.append(hit)
                # A word can also occur inside uneditable text. Only map hits
                # when the renderer and page engine agree on the count.
                if len(hits) != expected:
                    continue
                for occurrence, (start, count) in enumerate(hits):
                    corners = []
                    for i in range(start, start + count):
                        l, b, r, t = text.get_charbox(i)
                        corners.extend((transform.to_bitmap(l,b), transform.to_bitmap(r,t)))
                    xs, ys = zip(*corners)
                    left, right = max(0,min(xs)), min(image.width,max(xs))
                    top, bottom = max(0,min(ys)), min(image.height,max(ys))
                    if left < right and top < bottom:
                        targets.append(dict(word=word, occurrence=occurrence,
                                            x=left/image.width, y=top/image.height,
                                            w=(right-left)/image.width, h=(bottom-top)/image.height))
        return dict(image=encode(stream.getvalue()), targets=targets)


def document_request(path, params, editing):
    reader = open_pdf(path)
    total = len(reader.pages)
    number = params.get("page", 1)
    if type(number) is not int or not 1 <= number <= total:
        raise PdfProblem(f"Choose a page from 1 to {total}.")
    page = reader.pages[number - 1]
    if not editing:
        counts = Counter(re.match("[A-Za-z]+", hit.line[hit.start:])[0] for hit in find_matches(page))
        return dict(**render(path.read_bytes(), counts, number), total=total, page=number,
                    signed=has_signature(reader), dimensions=page_geometry(page))

    old, new = params.get("old"), params.get("new")
    if not all(isinstance(s, str) and re.fullmatch("[A-Za-z]{1,80}", s) for s in (old, new)):
        raise PdfProblem("Enter one word using English letters.")
    if old == new:
        raise PdfProblem("Enter a different word before saving a correction.")
    matches = find_matches(page, old)
    occurrence = params.get("occurrence", 0)
    if type(occurrence) is not int or not 0 <= occurrence < len(matches):
        raise PdfProblem("Select an editable word on this page.")
    with TemporaryDirectory(dir=ROOT, prefix=".preview-") as folder:
        output = Path(folder) / "preview.pdf"
        choices = [PageChoice(path, i) for i in range(1, total + 1)]
        warnings = write_pdf(choices, output, edit_pages=lambda w: apply_word(w, number, matches[occurrence], old, new))
        data = output.read_bytes()
    return dict(**render(data, number=number), pdf=encode(data), warnings=warnings, pageCount=total, number=number,
                changes=[f"Page {number}: {old} to {new}"])


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, body, mime):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        self.wfile.write(body)

    def local(self):
        host = f"127.0.0.1:{self.server.server_port}"
        return self.headers.get("Host") == host and self.headers.get("Origin", "http://" + host) == "http://" + host

    def do_GET(self):
        if not self.local():
            return self.send_error(403)
        assets = {"/drafts.js":("drafts.js","text/javascript"), "/studio.css":("studio.css","text/css"), "/studio.js":("studio.js","text/javascript"),
                  "/demo.pdf":("samples/workshop.pdf","application/pdf")}
        if self.path in assets:
            name,mime = assets[self.path]
            return self.reply(200,(ROOT/name).read_bytes(),mime)
        if self.path == "/":
            return self.reply(200, (ROOT / "editor.html").read_bytes(), "text/html; charset=utf-8")
        if self.path == "/page":
            return self.reply(200, json.dumps(document_request(SAMPLE, {}, False)).encode(), "application/json")
        self.send_error(404)

    def do_POST(self):
        if not self.local():
            return self.send_error(403)
        if self.path not in ("/page", "/preview", "/tool"):
            return self.send_error(404)
        kind = self.headers.get_content_type()
        if kind not in ("application/json", "application/pdf"):
            return self.send_error(415)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            limit = 32 * 1024 * 1024 if kind == "application/pdf" else 2048
            if self.path == "/tool":
                limit = 92 * 1024 * 1024
            if not 0 < length <= limit:
                raise PdfProblem("Choose a nonempty PDF up to 32 MiB.")
            body = self.rfile.read(length)
            editing = self.path == "/preview"
            if self.path == "/tool":
                params = json.loads(body)
                raw = base64.b64decode(params.pop("source"), validate=True)
                extra = base64.b64decode(params.pop("extra",""), validate=True)
                if max(len(raw),len(extra)) > 32 * 1024 * 1024:
                    raise PdfProblem("Each input must be at most 32 MiB.")
                if params["tool"] in ("ziplist","zipopen"):
                    with ZipFile(BytesIO(raw)) as archive:
                        entries = [e for e in archive.infolist() if e.filename.lower().endswith(".pdf") and not e.is_dir()]
                        if not entries:
                            raise PdfProblem("No PDFs in this ZIP.")
                        if params["tool"] == "ziplist":
                            result = {"names":[e.filename for e in entries]}
                        else:
                            entry = entries[int(params["index"])]
                            if entry.file_size > 32*1024*1024:
                                raise PdfProblem("Selected PDF exceeds 32 MiB.")
                            result = {"pdf":encode(archive.read(entry))}
                elif params["tool"]=="officeImport":
                    with TemporaryDirectory(dir=ROOT,prefix=".office-") as directory:
                        data=office_import(raw,params["extension"],Path(directory))
                        path=Path(directory)/"office.pdf"
                        result=dict(**render(data),pdf=encode(data),number=1,
                                    pageCount=len(open_pdf(path).pages),warnings=["Review the converted layout before saving."])
                else:
                    with TemporaryDirectory(dir=ROOT,prefix=".edit-") as directory:
                        folder = Path(directory)
                        source = folder/"source.pdf"
                        source.write_bytes(raw)
                        result = run_tool(source,params,extra,folder)
                        if "data" in result:
                            pdf = result.pop("data")
                            result.update(render(pdf,number=result["number"]),pdf=encode(pdf),
                                          pageCount=len(open_pdf(folder / "result.pdf").pages))
            elif kind == "application/pdf":
                params = json.loads(self.headers.get("X-Edit", "{}"))
                # Each request owns its private working copy. No stored upload
                # identifier or user-supplied filesystem path is needed.
                with TemporaryDirectory(dir=ROOT, prefix=".source-") as folder:
                    source = Path(folder) / "input.pdf"
                    source.write_bytes(body)
                    result = document_request(source, params, editing)
            else:
                result = document_request(SAMPLE, json.loads(body), editing)
        except (ParseError, BadZipFile, RuntimeError, IndexError, KeyError, ValueError, TypeError, AttributeError, OSError, PyPdfError, PdfiumError, PdfProblem) as error:
            return self.reply(400, json.dumps({"error": str(error)}).encode(), "application/json")
        self.reply(200, json.dumps(result).encode(), "application/json")


def serve():
    with ThreadingHTTPServer(("127.0.0.1", int(os.getenv("FOLDROOM_PORT","51150"))), Handler) as server:
        print(f"Open http://127.0.0.1:{server.server_port}/ in your browser. Press Ctrl+C to stop.", flush=True)
        server.serve_forever()
