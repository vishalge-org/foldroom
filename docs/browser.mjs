import * as pdfjs from "./vendor/pdf.mjs";
pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf.worker.mjs", import.meta.url).href;
const {PDFDocument, StandardFonts, degrees, rgb} = globalThis.PDFLib;
const el = id => document.getElementById(id);
const maximum = 50 * 1024 * 1024;
let source, base, baseTask, reviewTask, pages = [], filename, index = 0, draft, review, download;
let pending = false, renderId = 0, renderTask, activeViewport;
const worker = pdfjs.PDFWorker.create({});
const sourceOptions = bytes => ({worker, data: bytes.slice(), isEvalSupported:false, useWasm:false, disableFontFace:false});
const current = () => pages[index];
const status = message => { el("status").textContent = message; };
const fit = (value, min, max) => Math.min(max, Math.max(min, value));
const safeName = name => name.replace(/\.pdf$/i,"").replace(/[<>:"/\\|?*]/g,"-") + "-edited.pdf";
const labels = () => {
  const count = pages.length;
  el("count").textContent = count ? `${count} page${count === 1 ? "" : "s"}` : "";
  el("pageLabel").textContent = count ? `Page ${index+1} of ${count}` : "No PDF open";
  el("mode").textContent = review ? "Edited preview" : "Working view";
  el("review").hidden = !review;
  el("preview").hidden = !!review;
  el("tools").hidden = !!review;
  for (const id of ["textTool","image","rotate","preview"]) el(id).disabled = pending || !count;
  el("image").parentNode.classList.toggle("disabled", el("image").disabled);
  el("remove").disabled = pending || count < 2;
  for (const id of ["prev","earlier"]) el(id).disabled = pending || index <= 0;
  for (const id of ["next","later"]) el(id).disabled = pending || index >= count-1;
  el("pages").replaceChildren(...pages.map((page,i) => {
    const button = document.createElement("button");
    button.textContent = `Page ${i+1}`;
    button.disabled = pending;
    if (i === index) button.setAttribute("aria-current","page");
    button.onclick = () => navigate(i);
    return button;
  }));
};
function clearDraft() {
  if (draft?.url) URL.revokeObjectURL(draft.url);
  draft = undefined;
  el("editor").hidden = true;
  el("paper").classList.remove("positioning");
}
function clearReview() {
  if (download) URL.revokeObjectURL(download);
  download = undefined;
  const previous = reviewTask;
  review = reviewTask = undefined;
  el("save").removeAttribute("href");
  return previous?.destroy();
}
function paintMarks() {
  const marks = el("marks");
  marks.replaceChildren();
  el("items").replaceChildren();
  if (!activeViewport || !current() || review) return;
  const scale = el("canvas").getBoundingClientRect().width / activeViewport.width;
  for (const item of [...current().items, ...(draft ? [draft] : [])]) {
    const box = document.createElement("div");
    box.className = item === draft ? "mark draft" : "mark";
    box.style.left = 100 * item.x + "%";
    box.style.top = 100 * item.y + "%";
    if(item.kind === "image") {
      box.style.width = (100 * item.size / activeViewport.width) + "%";
      const image = new Image();
      image.src = item.url;
      image.alt = "";
      box.append(image);
    } else {
      box.style.fontSize = item.size * scale + "px";
      box.textContent = item.text;
    }
    marks.append(box);
    if (item !== draft) {
      const row = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = item.kind === "text" ? item.text : "Image";
      const button = document.createElement("button");
      button.textContent = "Remove";
      button.setAttribute("aria-label", "Remove " + name.textContent);
      button.onclick = () => {
        current().items = current().items.filter(other => other !== item);
        if (item.url) URL.revokeObjectURL(item.url);
        paintMarks();
      };
      row.append(name,button);
      el("items").append(row);
    }
  }
}
async function draw() {
  labels();
  if (!current()) return;
  const id = ++renderId;
  const previous = renderTask;
  previous?.cancel();
  try { await previous?.promise; } catch (error) { if (error.name !== "RenderingCancelledException") throw error; }
  const page = await (review || base).getPage(review ? index+1 : current().source+1);
  if (id !== renderId) return;
  const view = page.getViewport({scale:1, rotation:review ? page.rotate : page.rotate + current().rotation});
  if (!Number.isFinite(view.width) || !Number.isFinite(view.height) || view.width <= 0 || view.height <= 0)
    throw new Error("This PDF page has invalid dimensions.");
  activeViewport = view;
  const scale = Math.min(2, 1600 / Math.max(view.width,view.height));
  const canvas = el("canvas");
  const viewport = page.getViewport({scale, rotation:view.rotation});
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  el("paper").hidden = false;
  el("empty").hidden = true;
  canvas.style.width = Math.round(view.width) + "px";
  renderTask = page.render({canvasContext:canvas.getContext("2d"), viewport});
  try { await renderTask.promise; } catch (error) { if (error.name !== "RenderingCancelledException") throw error; }
  if (id === renderId) paintMarks();
}
function run(method) {
  return async (...args) => {
    if (pending) return;
    pending = true;
    labels();
    try { await method(...args); }
    catch(error) { status(error.message || "This edit could not be completed."); }
    finally { pending = false; labels(); }
  };
}
const open = run(async (bytes,name) => {
  if (!bytes.length || bytes.length > maximum) throw new Error("Choose a PDF up to 50 MiB.");
  const task = pdfjs.getDocument(sourceOptions(bytes));
  let document;
  try {
    document = await task.promise;
    if (!document.numPages || document.numPages > 500) throw new Error("Choose a document with 1–500 pages.");
    await PDFDocument.load(bytes,{updateMetadata:false});
  } catch (error) {
    await task.destroy();
    throw new Error(error.name === "PasswordException" ? "Password-protected PDFs are unsupported." : "Could not open PDF: " + error.message);
  }
  clearDraft();
  await clearReview();
  for (const page of pages) for (const item of page.items) if (item.url) URL.revokeObjectURL(item.url);
  await baseTask?.destroy();
  baseTask = task;
  source = bytes;
  base = document;
  filename = name;
  el("filename").textContent = filename;
  pages = Array.from({length:base.numPages}, (_,source) => ({source,rotation:0,items:[]}));
  index = 0;
  status("Original file stays unchanged. Edits may invalidate digital signatures.");
  await draw();
});
el("file").onchange = async () => {
  const file = el("file").files[0];
  el("file").value = "";
  if (!file) return;
  if (file.size > maximum) return status("Choose a PDF up to 50 MiB.");
  try { await open(new Uint8Array(await file.arrayBuffer()), file.name); }
  catch(error) { status(error.message); }
};
el("sample").onclick = async () => {
  try {
    const response = await fetch("./sample.pdf");
    if (!response.ok) throw Error("Could not open the sample.");
    await open(new Uint8Array(await response.arrayBuffer()),"Workshop.pdf");
  } catch(error) { status(error.message); }
};
const navigate = run(async i => { clearDraft(); index = fit(i,0,pages.length-1); await draw(); });
el("prev").onclick = () => navigate(index-1);
el("next").onclick = () => navigate(index+1);
const changeOrder = run(async difference => {
  clearDraft();
  const target = index + difference;
  [pages[index],pages[target]] = [pages[target],pages[index]];
  index = target;
  await draw();
});
el("earlier").onclick = () => changeOrder(-1);
el("later").onclick = () => changeOrder(1);
el("rotate").onclick = run(async () => {
  if (current().items.length) return status("Remove this page’s additions before rotating it.");
  clearDraft();
  current().rotation = (current().rotation+90)%360;
  await draw();
});
el("remove").onclick = run(async () => {
  clearDraft();
  for (const item of current().items) if(item.url) URL.revokeObjectURL(item.url);
  pages.splice(index,1);
  index = Math.min(index,pages.length-1);
  await draw();
  status("Page removed from this copy.");
});
function begin(item) {
  clearDraft();
  draft = item;
  el("editor").hidden = false;
  el("textLabel").hidden = item.kind !== "text";
  el("text").value = item.text || "";
  el("left").value = +(100*item.x).toFixed(2);
  el("top").value = +(100*item.y).toFixed(2);
  el("sizeLabel").textContent = item.kind === "image" ? "Image width (pt)" : "Text size (pt)";
  el("size").min = 4;
  el("size").max = item.kind === "image" ? activeViewport.width : 96;
  el("size").value = item.size;
  el("paper").classList.add("positioning");
  paintMarks();
}
el("textTool").onclick = () => {
  begin({kind:"text",text:"",x:.1,y:.2,size:18});
  el("text").focus();
};
el("image").onchange = run(async () => {
  const file = el("image").files[0];
  el("image").value = "";
  if (!file) return;
  if (file.size > 15*1024*1024) throw Error("Choose a PNG or JPEG up to 15 MiB.");
  const head = new Uint8Array(await file.slice(0,8).arrayBuffer());
  if (!(head[0]===255 && head[1]===216 || head.join(",")==="137,80,78,71,13,10,26,10"))
    throw Error("Choose a PNG or JPEG image.");
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  const shrink = Math.min(1, 2200 / Math.max(bitmap.width,bitmap.height));
  canvas.width = Math.max(1, Math.round(bitmap.width*shrink));
  canvas.height = Math.max(1, Math.round(bitmap.height*shrink));
  canvas.getContext("2d").drawImage(bitmap,0,0,canvas.width,canvas.height);
  bitmap.close();
  const image = await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
  if (!image) throw Error("Could not prepare the image.");
  begin({kind:"image",x:.1,y:.2,size:+(activeViewport.width*.3).toFixed(1),
    ratio:canvas.height/canvas.width,bytes:new Uint8Array(await image.arrayBuffer()),url:URL.createObjectURL(image)});
});
function updateDraft() {
  if (!draft) return;
  draft.text = el("text").value;
  draft.x = fit((+el("left").value || 0)/100,0,1);
  draft.y = fit((+el("top").value || 0)/100,0,1);
  draft.size = fit(+el("size").value||18,4,+el("size").max);
  paintMarks();
}
for (const id of ["text","left","top","size"]) el(id).oninput = updateDraft;
el("paper").onclick = e => {
  if (!draft || review) return;
  const bounds = el("canvas").getBoundingClientRect();
  el("left").value = (100*(e.clientX-bounds.left)/bounds.width).toFixed(2);
  el("top").value = (100*(e.clientY-bounds.top)/bounds.height).toFixed(2);
  updateDraft();
};
new ResizeObserver(paintMarks).observe(el("canvas"));
el("cancel").onclick = () => { clearDraft(); paintMarks(); };
el("place").onclick = run(async () => {
  updateDraft();
  let width, height;
  if (draft.kind === "text") {
    draft.text = draft.text.trim();
    if (!draft.text) throw Error("Enter text to place.");
    const temporary = await PDFDocument.create();
    const font = await temporary.embedFont(StandardFonts.Helvetica);
    try { width = font.widthOfTextAtSize(draft.text,draft.size); }
    catch { throw Error("This text tool supports the standard Helvetica character set."); }
    height = draft.size*1.1;
  } else {
    width = draft.size;
    height = width*draft.ratio;
  }
  if (draft.x*activeViewport.width+width > activeViewport.width ||
      draft.y*activeViewport.height+height > activeViewport.height)
    throw Error("Move or resize the addition so it fits inside the page.");
  const item = {...draft,view:activeViewport};
  draft.url = undefined;
  clearDraft();
  current().items.push(item);
  paintMarks();
  status("Addition placed. Preview the edited PDF before saving.");
});
async function editedBytes() {
  const document = await PDFDocument.load(source,{updateMetadata:false});
  const originals = document.getPages();
  const originalOrder = pages.every((page,i)=>page.source===i) && pages.length=== originals.length;
  if (!originalOrder) {
    for (let i=originals.length-1;i>=0;i--) document.removePage(i);
    for (const plan of pages) document.addPage(originals[plan.source]);
  }
  let font;
  for (const plan of pages) {
    const page = originals[plan.source];
    if (plan.rotation) page.setRotation(degrees((page.getRotation().angle+plan.rotation)%360));
    for (const item of plan.items) {
      const view = item.view;
      const scale = Math.abs(view.transform[0] || view.transform[1]);
      const startX = item.x*view.width, startY = item.y*view.height;
      const [originX,originY] = view.convertToPdfPoint(startX,startY);
      const [axisX,axisY] = view.convertToPdfPoint(startX+1,startY);
      const rotate = degrees(Math.atan2(axisY-originY,axisX-originX)*180/Math.PI);
      if (item.kind === "text") {
        font ??= await document.embedFont(StandardFonts.Helvetica);
        const [x,y] = view.convertToPdfPoint(startX,startY+item.size*.85);
        page.drawText(item.text,{x,y,rotate,font,size:item.size/scale,color:rgb(.18,.14,.33)});
      } else {
        const [x,y] = view.convertToPdfPoint(startX,startY+item.size*item.ratio);
        page.drawImage(await document.embedPng(item.bytes),{x,y,rotate,width:item.size/scale,height:item.size*item.ratio/scale});
      }
    }
  }
  return document.save({updateFieldAppearances:false});
}
el("preview").onclick = run(async () => {
  if (draft) throw Error("Place or cancel the current addition before previewing.");
  status("Preparing edited copy…");
  const data = await editedBytes();
  reviewTask = pdfjs.getDocument(sourceOptions(data));
  review = await reviewTask.promise;
  download = URL.createObjectURL(new Blob([data],{type:"application/pdf"}));
  el("save").href = download;
  el("save").download = safeName(filename);
  await draw();
  status("This preview is the file you will download.");
});
el("back").onclick = run(async () => {
  await clearReview();
  await draw();
  status("Back in the working view.");
});
labels();
