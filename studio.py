"""Operations for the local PDF workbench. All output paths belong to one request."""
import base64
from html import escape
from io import BytesIO
from math import isfinite
from pathlib import Path
import re
from threading import Lock
from zipfile import ZipFile, ZIP_DEFLATED

import pymupdf as fitz
from pdf_pages import has_signature, PageChoice, PdfProblem, open_pdf, parse_page_order, parse_pages, write_pdf
from placement import overlay, position
from local_exports import docx_export, redact_visible
from split_pdf import parse_groups

FITZ_LOCK = Lock()
DATA = Path(__file__).with_name("tessdata")


def numeric(params, key, minimum, maximum):
    value = float(params[key])
    if not isfinite(value) or not minimum <= value <= maximum:
        raise PdfProblem(f"{key} must be between {minimum} and {maximum}.")
    return value


def flow_text(page):
    if page.get_image_info() or page.get_drawings() or page.get_links() or list(page.widgets() or []) or list(page.annots() or []):
        raise PdfProblem("Reflow requires text-only pages without artwork, links, forms or annotations.")
    return "\n\n".join(" ".join(b[4].splitlines()).strip() for b in page.get_text("blocks",sort=True) if b[6]==0)


def reflow(page, params, out):
    text = params["text"].strip()
    if not 1 <= len(text) <= 150000:
        raise PdfProblem("Enter 1 to 150,000 characters.")
    margin = numeric(params,"margin",4,400)
    size = numeric(params,"fontSize",5,96)
    leading = numeric(params,"leading",1,4)
    gap = numeric(params,"gap",0,100)
    family = {"sans":"sans-serif","serif":"serif","mono":"monospace"}[params.get("family","sans")]
    align, color = params.get("align","left"), params.get("color","#222222")
    if align not in ("left","center","right","justify") or not re.fullmatch("#[a-fA-F0-9]{6}",color):
        raise PdfProblem("Invalid text style.")
    bounds = fitz.Rect(0,0,page.rect.width,page.rect.height)
    area = bounds + (margin,margin,-margin,-margin)
    if area.width < size*5 or area.height < size*leading*2:
        raise PdfProblem("Reduce the margin or font size.")
    font = fitz.Font({"sans-serif":"helv","serif":"tiro","monospace":"cour"}[family])
    rgb = tuple(int(color[i:i+2],16)/255 for i in (1,3,5))
    step = max(size * leading, size * (font.ascender-font.descender))
    with fitz.open() as doc:
        target = doc.new_page(width=bounds.width,height=bounds.height)
        baseline = margin + size * font.ascender
        for paragraph in re.split(r"\n\s*\n",text):
            lines, words, length = [], [], 0
            space = font.text_length(" ",fontsize=size)
            for word in paragraph.split():
                if any(not font.has_glyph(ord(char),fallback=False) for char in word):
                    raise PdfProblem("The chosen typeface is missing a glyph in this text.")
                wordlen = font.text_length(word,fontsize=size)
                if wordlen > area.width:
                    raise PdfProblem("A word is wider than the text area. Reduce the font size or margins.")
                if words and length + space + wordlen > area.width:
                    lines.append((words,length))
                    words, length = [], 0
                length += (space if words else 0) + wordlen
                words.append(word)
            if words: lines.append((words,length))
            keep = params.get("keep", True)
            last_baseline = bounds.height - margin + size * font.descender
            for n,(words,length) in enumerate(lines):
                remaining = len(lines)-n
                available = 1 + int((last_baseline-baseline)//step)
                fresh_baseline = margin+size*font.ascender
                capacity = 1 + int((last_baseline-fresh_baseline)//step)
                awkward = keep and capacity >= 3 and (
                    (available == 1 and remaining > 1)
                    or (n == 0 and available < remaining <= min(capacity, 3))
                    or (available == 2 and remaining == 3)
                )
                if available < 1 or (awkward and available < capacity):
                    if len(doc)>=500: raise PdfProblem("Reflow exceeds 500 pages.")
                    target=doc.new_page(width=bounds.width,height=bounds.height)
                    baseline=fresh_baseline
                x=margin
                if align=="center": x+=(area.width-length)/2
                if align=="right": x+=area.width-length
                writer=fitz.TextWriter(target.rect)
                if align=="justify" and n<len(lines)-1 and len(words)>1:
                    spacing=space+(area.width-length)/(len(words)-1)
                    for word in words:
                        writer.append((x,baseline),word,font=font,fontsize=size)
                        x+=font.text_length(word,fontsize=size)+spacing
                else:
                    writer.append((x,baseline)," ".join(words),font=font,fontsize=size)
                writer.write_text(target,color=rgb)
                baseline+=step
            baseline+=gap
        doc.save(out,garbage=4,deflate=True)


def ocr_page(page,out):
    if page.get_text().strip():
        raise PdfProblem("This page already has selectable text. Choose an image-only page.")
    if page.get_links() or list(page.widgets() or []) or list(page.annots() or []):
        raise PdfProblem("OCR would flatten interactive content on this page.")
    scale=min(300/72,4400/max(page.rect.width,page.rect.height))
    pix=page.get_pixmap(matrix=fitz.Matrix(scale,scale),colorspace=fitz.csRGB,alpha=False)
    pix.set_dpi(round(72*scale),round(72*scale))
    out.write_bytes(pix.pdfocr_tobytes(tessdata=str(DATA),language="eng"))
    with fitz.open(out) as result:
        if not result[0].get_text().strip():
            raise PdfProblem("OCR found no readable English text on this page.")


def compressed(doc,target):
    best=doc.tobytes(garbage=4,deflate=True,use_objstms=1)
    for dpi,quality in ((180,80),(120,65),(85,45)):
        if len(best)<=target: break
        with fitz.open(stream=best,filetype="pdf") as candidate:
            candidate.rewrite_images(dpi_threshold=dpi+5,dpi_target=dpi,quality=quality)
            data=candidate.tobytes(garbage=4,deflate=True,use_objstms=1)
            if len(data)<len(best): best=data
    return best


def run_tool(path,params,extra,folder):
    reader=open_pdf(path)
    count=len(reader.pages)
    number=int(params.get("page",1))
    if not 1<=number<=count: raise PdfProblem("Choose an existing page.")
    index=number-1
    op=params["tool"]
    plan=[PageChoice(path,i+1) for i in range(count)]
    out=folder/"result.pdf"
    notes=["Editing this digitally signed PDF can invalidate its signature."] if has_signature(reader) else []
    edit=None
    if op=="place":
        layer,ratio=overlay(BytesIO(extra))
        matrix=position(reader.pages[index],float(params["left"]),float(params["top"]),float(params["width"]),ratio)
        def edit(writer):
            writer.pages[index].merge_transformed_page(layer,matrix)
    elif op=="merge":
        other=folder/"second.pdf"
        other.write_bytes(extra)
        plan.extend(PageChoice(other,i+1) for i in range(len(open_pdf(other).pages)))
    elif op in ("reorder","extract","delete"):
        pages=(parse_page_order if op=="reorder" else parse_pages)(params["pages"],count)
        if op=="delete":
            removed=set(pages)
            pages=[i for i in range(1,count+1) if i not in removed]
        plan=[PageChoice(path,i) for i in pages]
        number=1
    elif op=="split":
        groups=[[i] for i in range(1,count+1)] if params["mode"]=="each" else parse_groups(params["pages"],count)
        archive=BytesIO()
        with ZipFile(archive,"w",ZIP_DEFLATED) as zipped:
            for i,group in enumerate(groups,1):
                part=folder/f"part-{i:03d}.pdf"
                notes.extend(write_pdf([PageChoice(path,n) for n in group],part))
                zipped.write(part,part.name)
        return {"archive":base64.b64encode(archive.getvalue()).decode(),"groups":groups,"warnings":notes}
    elif op=="rotate":
        plan[index]=PageChoice(path,number,90)
    elif op=="resize":
        width=numeric(params,"width",36,14400)
        height=numeric(params,"height",36,14400)
        def edit(writer):
            p=writer.pages[index]
            w,h=(height,width) if p.rotation%180 else (width,height)
            p.scale(w/(p.user_unit*float(p.cropbox.width)),h/(p.user_unit*float(p.cropbox.height)))
    else:
        with FITZ_LOCK, fitz.open(path) as doc:
            page=doc[index]
            if op=="docx":
                data, paragraphs = docx_export(doc)
                return {"docx":base64.b64encode(data).decode(),"paragraphs":paragraphs}
            if op=="redact":
                masks=redact_visible(doc,number,params,out)
                notes.append(f"Removed visible content in {masks} area(s) on page {number}. This copy contains only page images. Review every page for other visible copies of sensitive material.")
            if op=="mine":
                query=params.get("query","").strip().casefold()
                results=[]
                for i,p in enumerate(doc,1):
                    lines=[s for s in p.get_text(sort=True).splitlines() if query in s.casefold()]
                    if lines: results.append(f"Page {i}\n"+"\n".join(lines))
                return {"text":"\n\n".join(results)}
            last=int(params.get("last",number))
            if op in ("paragraph","reflow"):
                if not number<=last<=count: raise PdfProblem("Choose a valid last page.")
                text="\n\n".join(flow_text(doc[i]) for i in range(index,last))
                if op=="paragraph": return {"text":text}
            if op in ("reflow","ocr"):
                replacement=folder/"replacement.pdf"
                if op=="ocr": ocr_page(page,replacement)
                else: reflow(page,params,replacement)
                new_count=len(open_pdf(replacement).pages)
                plan[index:(last if op=="reflow" else number)]=[PageChoice(replacement,i+1) for i in range(new_count)]
                notes.append(f"Replacement layout: {new_count} page(s).")
            elif op=="compress":
                target=numeric(params,"target",1,2097152)*1024
                data=compressed(doc,target)
                if len(data)>=path.stat().st_size: data=path.read_bytes()
                out.write_bytes(data)
                notes.append(f"{path.stat().st_size:,} to {len(data):,} bytes. Target "+("met." if len(data)<=target else "not reached."))
            elif op in ("stamp","crop"):
                if op=="crop":
                    if page.rotation:
                        raise PdfProblem("Rotate the page to its unrotated orientation before cropping.")
                    margins=[numeric(params,k,0,14400) for k in ("left","top","right","bottom")]
                    box=page.cropbox
                    box=fitz.Rect(box.x0+margins[0],box.y0+margins[1],box.x1-margins[2],box.y1-margins[3])
                    if box.is_empty:
                        raise PdfProblem("Crop margins must leave a visible page area.")
                    page.set_cropbox(box)
                    notes.append("Crop changes the visible area. Hidden content remains in the PDF.")
                else:
                    style=params["style"]
                    text=params.get("text","").strip()
                    if style not in ("number","header","footer","watermark") or (style!="number" and not text):
                        raise PdfProblem("Enter text for this stamp.")
                    for i,p in enumerate(doc,1):
                        label=str(i) if style=="number" else text
                        margin=min(36,p.rect.width/6,p.rect.height/6)
                        size=min((28 if style=="watermark" else 11),p.rect.width/(max(len(label),1)*.65))
                        y=margin if style=="header" else p.rect.height/2 if style=="watermark" else p.rect.height-margin
                        p.insert_text(fitz.Point(margin,y)*p.derotation_matrix,label,fontsize=size,
                                      rotate=p.rotation,fill_opacity=.27 if style=="watermark" else 1)
                doc.save(out,deflate=True)
            elif op=="field":
                name=params["name"].strip()
                if not name or any(w.field_name==name for p in doc for w in (p.widgets() or [])):
                    raise PdfProblem("Choose a unique field name.")
                x,y,w,h=(float(params[k]) for k in ("left","top","width","height"))
                rect=fitz.Rect(x,y,x+w,y+h)
                if rect.is_empty or not rect in page.rect: raise PdfProblem("Place the field fully inside the page.")
                field=fitz.Widget()
                field.field_type=fitz.PDF_WIDGET_TYPE_TEXT
                field.field_name=name
                field.field_value=params.get("value","")
                field.rect=rect*page.derotation_matrix
                field.border_width=1
                field.border_color=(.3,.4,.4)
                page.add_widget(field)
                doc.save(out,deflate=True)
            elif op=="inspect":
                fields=[w.field_name for w in (page.widgets() or [])]
                return {"text":f"{count} pages · {path.stat().st_size:,} bytes\nPage {number}: {page.rect.width:.1f} × {page.rect.height:.1f} pt\nFields: {', '.join(fields) or 'none'}\n\nDocument metadata\n"+"\n".join(f"{k}: {v}" for k,v in doc.metadata.items() if v)}
            elif op!="redact": raise PdfProblem("Unknown tool.")
    if not out.exists(): notes.extend(write_pdf(plan,out,edit_pages=edit))
    return {"data":out.read_bytes(),"number":number,"warnings":notes}
