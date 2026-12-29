"""Place a local image on a copied PDF page."""

from math import isfinite
from pathlib import Path
from tempfile import TemporaryDirectory

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject, NumberObject

from pdf_pages import PageChoice, PdfProblem, publish_new_pdf, write_pdf


def page_geometry(page):
    box = page.cropbox
    width, height = float(box.width), float(box.height)
    if page.rotation % 180:
        width, height = height, width
    return width * page.user_unit, height * page.user_unit


def overlay(path):
    # Keep image dependencies out of the merge, split, and reorder commands.
    from PIL import Image, ImageOps

    try:
        with Image.open(path, formats=("JPEG", "PNG")) as source:
            pixels = ImageOps.exif_transpose(source).convert("RGBA")
    except (OSError, Image.DecompressionBombError) as error:
        raise PdfProblem(f"Cannot read this PNG or JPG: {path}. {error}") from error

    # An image XObject paints into a unit square. A separate grayscale mask
    # stores the opacity of each pixel, including translucent signature edges.
    layer = PdfWriter()
    page = layer.add_blank_page(width=1, height=1)

    def image_stream(channel, space):
        stream = DecodedStreamObject()
        stream.set_data(channel.tobytes())
        stream = stream.flate_encode()
        for key, value in {"/Type": "/XObject", "/Subtype": "/Image", "/ColorSpace": space}.items():
            stream[NameObject(key)] = NameObject(value)
        for key, value in {"/Width": pixels.width, "/Height": pixels.height, "/BitsPerComponent": 8}.items():
            stream[NameObject(key)] = NumberObject(value)
        return stream

    picture = image_stream(pixels.convert("RGB"), "/DeviceRGB")
    alpha = pixels.getchannel("A")
    if alpha.getextrema()[0] < 255:
        picture[NameObject("/SMask")] = layer._add_object(image_stream(alpha, "/DeviceGray"))
    page["/Resources"][NameObject("/XObject")] = DictionaryObject({
        NameObject("/Picture"): layer._add_object(picture),
    })
    content = DecodedStreamObject()
    content.set_data(b"q /Picture Do Q")
    page.replace_contents(content)
    return page, pixels.height / pixels.width


def position(page, left, top, width, ratio):
    height = width * ratio
    visible_width, visible_height = page_geometry(page)
    if (not all(isfinite(n) for n in (left, top, width, height))
            or min(left, top) < 0 or width <= 0
            or left + width > visible_width or top + height > visible_height):
        raise PdfProblem("The image must fit completely inside the visible page.")
    # Convert physical points to the page's native units, then compensate for
    # PDF display rotation without rotating existing text or annotations.
    x, y, w, h = (n / page.user_unit for n in (left, top, width, height))
    l, b, r, t = map(float, page.cropbox)
    return {
        0: (w, 0, 0, h, l+x, t-y-h),
        90: (0, w, -h, 0, l+y+h, b+x),
        180: (-w, 0, 0, -h, r-x, b+y+h),
        270: (0, -w, h, 0, r-y-h, t-x),
    }[page.rotation % 360]


def place_image(ask_source, ask_path, confirm, show_report):
    from pdf_pages import open_pdf

    print("Place a PNG or JPG, including an image of your own signature.")
    source = ask_source()
    if source is None:
        return
    path, total = source
    image_path = ask_path("Image file: ")
    if not image_path:
        return
    layer, ratio = overlay(image_path)
    try:
        number = int(input(f"Target page (1-{total}): "))
        if not 1 <= number <= total:
            raise PdfProblem("Page number is outside this PDF.")
        page = open_pdf(path).pages[number - 1]
        w, h = page_geometry(page)
        print(f"Visible page: {w:g} by {h:g} points (72 points = 1 inch).")
        left = float(input("Distance from left edge in points: "))
        top = float(input("Distance from top edge in points: "))
        width = float(input("Image width in points: "))
    except ValueError as error:
        raise PdfProblem("Enter a whole page number and numeric distances.") from error
    matrix = position(page, left, top, width, ratio)
    output = ask_path("New output PDF: ")
    if not output:
        return
    if output.suffix.lower() != ".pdf" or output.exists() or output.is_symlink():
        raise PdfProblem("Choose an unused filename ending in .pdf.")

    def add_image(writer):
        writer.pages[number - 1].merge_transformed_page(layer, matrix)

    with TemporaryDirectory(dir=output.parent) as folder:
        preview = Path(folder).absolute() / "preview.pdf"
        plan = [PageChoice(path, i) for i in range(1, total + 1)]
        warnings = write_pdf(plan, preview, edit_pages=add_image)
        print(f"Preview page {number}: {width:g} by {width*ratio:g} points at ({left:g}, {top:g}).")
        print(f"Open this local preview in your PDF reader, then close it before continuing:\n{preview}")
        show_report(warnings)
        if confirm(f"Save the preview to {output}? [y/N]: "):
            publish_new_pdf(preview, output)
            print(f"Saved {output.absolute()}.")
