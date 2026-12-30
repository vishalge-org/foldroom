/** Local English OCR. Page pixels only travel to a same-origin Web Worker. */
const assets = new URL("./vendor/ocr/", import.meta.url);
let scriptPromise;

function loadTesseract() {
  if (globalThis.Tesseract?.createWorker) return Promise.resolve(globalThis.Tesseract);
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = new URL("tesseract.min.js", assets).href;
      script.onload = () => globalThis.Tesseract?.createWorker
        ? resolve(globalThis.Tesseract) : reject(Error("OCR script did not start."));
      script.onerror = () => reject(Error("Could not load the OCR engine from this site."));
      document.head.append(script);
    }).catch(error => { scriptPromise = undefined; throw error; });
  }
  return scriptPromise;
}

/**
 * Render the current PDF.js page at a resolution appropriate for recognition.
 * Returned word boxes use normalized top-left coordinates on the rotated view.
 * Additional rotation, if provided, is an absolute PDF.js viewport angle.
 */
export async function recognizePage(pdfJsPage, { onProgress, rotation = pdfJsPage.rotate } = {}) {
  const original = pdfJsPage.getViewport({ scale: 1, rotation });
  const scale = Math.min(3, 2500 / Math.max(original.width, original.height));
  const viewport = pdfJsPage.getViewport({ scale, rotation });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext("2d");
  let worker;
  try {
    onProgress?.("Preparing page", 0);
    await pdfJsPage.render({ canvas, canvasContext: context, viewport }).promise;
    const { createWorker } = await loadTesseract();
    worker = await createWorker("eng", 1, {
      workerPath: new URL("worker.min.js", assets).href,
      corePath: new URL("tesseract-core-lstm.wasm.js", assets).href,
      langPath: new URL("lang", assets).href,
      workerBlobURL: false,
      gzip: true,
      logger: event => onProgress?.(event.status, event.progress)
    });
    const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
    const words = [];
    for (const block of data.blocks || []) {
      for (const paragraph of block.paragraphs || []) {
        for (const line of paragraph.lines || []) {
          for (const word of line.words || []) {
            const { x0, y0, x1, y1 } = word.bbox;
            const text = word.text.trim();
            if (text && x1 > x0 && y1 > y0) {
              words.push({
                text, x: x0 / viewport.width, y: y0 / viewport.height,
                width: (x1 - x0) / viewport.width, height: (y1 - y0) / viewport.height
              });
            }
          }
        }
      }
    }
    if (!words.length) throw Error("OCR did not find text on this page. Try a clearer scan.");
    return { text: data.text.trim(), words };
  } finally {
    try { await worker?.terminate(); }
    finally { canvas.width = canvas.height = 0; }
  }
}

const fonts = new WeakMap();

function encodeEnglish(font, input) {
  const text = input.replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[‐‑‒–—]/g, "-").replace(/…/g, "...")
    .replace(/[^ -~]/g, "");
  return text ? { text, encoded: font.encodeText(text) } : null;
}

/**
 * Add PDF text with rendering mode 3 (invisible, selectable and searchable).
 * Pass the scale-1 viewport of the same page and rotation used for recognition.
 * This retains the scan itself, allowing a matching preview before download.
 */
export async function addSearchableText(pdfLibDoc, pdfLibPage, viewport, result) {
  const {
    StandardFonts, TextRenderingMode, beginText, endText, setFontAndSize,
    setTextRenderingMode, setTextMatrix, showText, pushGraphicsState, popGraphicsState, PDFName
  } = globalThis.PDFLib;
  if (!fonts.has(pdfLibDoc)) fonts.set(pdfLibDoc, await pdfLibDoc.embedFont(StandardFonts.Helvetica));
  const font = fonts.get(pdfLibDoc);
  const fontKey = pdfLibPage.node.newFontDictionary(PDFName.of("FoldroomOCR"), font.ref);
  const nativeWidth = viewport.width;
  const nativeHeight = viewport.height;
  const point = (x, y) => viewport.convertToPdfPoint(x, y);
  let total = 0;
  for (const word of result.words) {
    const encoded = encodeEnglish(font, word.text);
    if (!encoded) continue;
    const text = encoded.text;
    const x = word.x * nativeWidth;
    const y = word.y * nativeHeight;
    const height = word.height * nativeHeight;
    const baseline = y + height * 0.86;
    const [ax, ay] = point(x, baseline);
    const [bx, by] = point(x + word.width * nativeWidth, baseline);
    const [ux, uy] = point(x, baseline - height);
    const widthAtOnePoint = font.widthOfTextAtSize(text, 1);
    if (!widthAtOnePoint) continue;
    // Scale the local text matrix horizontally to the OCR box and orient it
    // in PDF coordinates, including crop offsets and quarter-turn rotations.
    pdfLibPage.pushOperators(
      pushGraphicsState(), beginText(), setFontAndSize(fontKey, 1),
      setTextRenderingMode(TextRenderingMode.Invisible),
      setTextMatrix((bx - ax) / widthAtOnePoint, (by - ay) / widthAtOnePoint, ux - ax, uy - ay, ax, ay),
      showText(encoded.encoded), endText(), popGraphicsState()
    );
    total++;
  }
  if (!total) throw Error("OCR did not find supported English text on this page.");
  return total;
}
