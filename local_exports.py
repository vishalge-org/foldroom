"""Local Office conversion and irreversible visual redaction."""
from io import BytesIO
import os
from pathlib import Path
import shutil
import subprocess
from xml.etree import ElementTree as ET
from zipfile import ZipFile, ZIP_DEFLATED

import pymupdf as fitz
from pdf_pages import PdfProblem

WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def docx_export(doc):
    """Export the same paragraphs shown in the conversion preview."""
    root = ET.Element("w:document", {"xmlns:w": WORD})
    body = ET.SubElement(root, "w:body")
    preview = []
    for i, page in enumerate(doc):
        if i:
            marker = ET.SubElement(ET.SubElement(body, "w:p"), "w:r")
            ET.SubElement(marker, "w:br", {"w:type": "page"})
        blocks = [" ".join(b[4].split()) for b in page.get_text("blocks", sort=True) if b[6] == 0 and b[4].strip()]
        preview.append({"page":i+1, "paragraphs":blocks})
        for text in blocks:
            run = ET.SubElement(ET.SubElement(body, "w:p"), "w:r")
            ET.SubElement(run, "w:t").text = text
    if not any(p["paragraphs"] for p in preview):
        raise PdfProblem("No selectable text to export. Run OCR first.")
    out = BytesIO()
    with ZipFile(out, "w", ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        z.writestr("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr("word/document.xml", ET.tostring(root, encoding="utf-8", xml_declaration=True))
    return out.getvalue(), preview


def office_binary():
    binary = os.getenv("FOLDROOM_SOFFICE") or shutil.which("soffice")
    if binary:
        return binary
    for root in (os.getenv("ProgramFiles"), os.getenv("ProgramFiles(x86)")):
        if root:
            for executable in ("soffice.com", "soffice.exe"):
                path = Path(root) / "LibreOffice/program" / executable
                if path.is_file():
                    return str(path)
    return None


def office_import(raw, extension, folder):
    """Convert an OOXML package using a disposable headless Office profile."""
    main = {"docx":"word/document.xml","xlsx":"xl/workbook.xml","pptx":"ppt/presentation.xml"}
    if extension not in main:
        raise PdfProblem("Choose an unencrypted DOCX, XLSX, or PPTX.")
    with ZipFile(BytesIO(raw)) as z:
        entries = z.infolist()
        if sum(e.file_size for e in entries) > 160*1024*1024 or main[extension] not in z.namelist():
            raise PdfProblem("The Office file is invalid or too large after decompression.")
        for entry in entries:
            name = entry.filename.lower()
            if any(part in name for part in ("vbaproject", "/activex/", "/embeddings/", "externallinks/", "connections.xml")):
                raise PdfProblem("Remove macros, connections and embedded objects first.")
            if name.endswith(".rels"):
                for rel in ET.fromstring(z.read(entry)):
                    if rel.get("TargetMode","").lower()=="external":
                        raise PdfProblem("Remove external links from the Office document before importing.")
    binary = office_binary()
    if not binary:
        raise PdfProblem("Install LibreOffice to import Office files. See DEPLOY.md.")
    profile = folder/"office-profile"
    user = profile/"user"
    user.mkdir(parents=True)
    (user/"registrymodifications.xcu").write_text(
        '<oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>',encoding="utf-8")
    source = folder/f"office.{extension}"
    source.write_bytes(raw)
    try:
        result = subprocess.run([binary, "-env:UserInstallation="+profile.resolve().as_uri(),
            "--headless","--norestore","--convert-to","pdf","--outdir",str(folder.resolve()),str(source.resolve())],
            capture_output=True,timeout=75,check=False)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise PdfProblem("LibreOffice could not start or did not finish conversion.") from error
    output = folder/"office.pdf"
    if result.returncode or not output.is_file():
        raise PdfProblem("LibreOffice could not convert this Office file.")
    return output.read_bytes()


def redact_visible(doc, number, params, output):
    """Create fresh image-only pages. The source PDF objects are never copied."""
    target = doc[number-1]
    phrase = params.get("phrase","").strip()
    if phrase:
        rects = [r * target.rotation_matrix for r in target.search_for(phrase)]
        if not rects:
            raise PdfProblem("No matching text on this page. For a scan, mark an area.")
    else:
        values = [float(params[key]) for key in ("left","top","right","bottom")]
        if not all(0 <= v <= 1 for v in values):
            raise PdfProblem("Mark a rectangle inside the page.")
        if values[2] <= values[0] or values[3] <= values[1]:
            raise PdfProblem("Mark a rectangle with positive width and height.")
        l,t,r,b = values
        w,h = target.rect.width,target.rect.height
        rects = [fitz.Rect(l*w,t*h,r*w,b*h)]
    if len(doc)>120:
        raise PdfProblem("Redaction exports support up to 120 pages. Split larger files first.")
    from PIL import Image, ImageDraw
    masks = []
    with fitz.open() as clean:
        for i,page in enumerate(doc,1):
            scale=min(2.5,3500/max(page.rect.width,page.rect.height))
            pix=page.get_pixmap(matrix=fitz.Matrix(scale,scale),colorspace=fitz.csRGB,alpha=False,annots=False)
            img=Image.frombytes("RGB",(pix.width,pix.height),pix.samples)
            if i==number:
                from math import floor, ceil
                draw=ImageDraw.Draw(img)
                for rect in rects:
                    x0,y0,x1,y1=rect
                    draw.rectangle((floor(x0*scale)-2,floor(y0*scale)-2,ceil(x1*scale)+2,ceil(y1*scale)+2),fill="black")
                    masks.append((x0,y0,x1,y1))
            stream=BytesIO()
            img.save(stream,"PNG")
            new=clean.new_page(width=page.rect.width,height=page.rect.height)
            new.insert_image(new.rect,stream=stream.getvalue())
        clean.save(output,garbage=4,deflate=True)
    return len(masks)
