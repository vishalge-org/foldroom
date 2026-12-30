import {drafts} from "./browser-drafts.mjs";
import * as pdfjs from "./vendor/pdf.mjs";
import {splitGroups, zipParts} from "./page-tools.mjs";
import {editableRuns, geometry, correctionParts, applyCorrections} from "./text-edit.mjs";
pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf.worker.mjs", import.meta.url).href;
const {PDFDocument, StandardFonts, degrees, rgb} = globalThis.PDFLib;
const el = id => document.getElementById(id);
const maximum = 50 * 1024 * 1024;
let source, parsed, base, baseTask, reviewTask, pages = [], filename, index = 0, draft, review, download;
let selectedWord, wordTargets=[];
let workingDirty=false, reviewIndex=0, reviewBytes, splitOutputs, zipUrl, imageDrag, suppressImageClick=false;
const displayCount=()=>review?.numPages ?? pages.length;
const saveOptions={updateFieldAppearances:false};
let artifact, history=[], future=[], recovery=Promise.resolve();
let pending = false, renderId = 0, renderTask, activeViewport;
const worker = pdfjs.PDFWorker.create({});
const sourceOptions = bytes => ({worker, data: bytes.slice(), isEvalSupported:false, useWasm:false, disableFontFace:false});
const current = () => pages[index];
function changed(){
  return !!base && (workingDirty || pages.length!==base.numPages || pages.some((p,i)=>p.source!==i || p.rotation || p.items.length || p.corrections.size));
}
const status = message => { el("status").textContent = message; };
const fit = (value, min, max) => Math.min(max, Math.max(min, value));
const safeName = name => name.replace(/\.pdf$/i,"").replace(/[<>:"/\\|?*]/g,"-") + "-edited.pdf";
const labels = () => {
  const count = displayCount();
  el("count").textContent = count ? `${count} page${count === 1 ? "" : "s"}` : "";
  el("pageLabel").textContent = count ? `Page ${index+1} of ${count}` : "No PDF open";
  el("jumpLabel").hidden = count < 2;
  el("jump").max = count;
  el("jump").value = count ? index+1 : "";
  el("jump").disabled = pending;
  el("undo").disabled=pending||!history.length||!!review;
  el("redo").disabled=pending||!future.length||!!review;
  el("mode").textContent = review ? "Edited preview" : "Working view";
  el("review").hidden = !review;
  el("preview").hidden = !!review;
  el("preview").disabled = pending || !changed();
  el("tools").hidden = !!review;
  for (const id of ["textTool","image","rotate","mergeFiles","split"]) el(id).disabled = pending || !count;
  for(const id of ["image","mergeFiles"])el(id).parentNode.classList.toggle("disabled",el(id).disabled);
  el("remove").disabled = pending || count < 2;
  for (const id of ["prev","earlier"]) el(id).disabled = pending || index <= 0;
  for (const id of ["next","later"]) el(id).disabled = pending || index >= count-1;
  el("pages").replaceChildren(...Array.from({length:count},(_,i) => {
    const button = document.createElement("button");
    button.textContent = `Page ${i+1}`;
    button.disabled = pending;
    if (i === index) button.setAttribute("aria-current","page");
    button.onclick = () => navigate(i);
    return button;
  }));
};
function leaveWord() {
  selectedWord = undefined;
  el("wordForm").hidden = true;
}
function paintWords() {
  const layer = el("words");
  layer.replaceChildren();
  if (!activeViewport || !current() || review || draft) return;
  for (const target of wordTargets) {
    const button = document.createElement("button");
    const correction = current().corrections.get(target.key);
    const visible = correction?.newWord || target.old;
    button.className = "word";
    button.dataset.word = visible;
    button.setAttribute("aria-label","Correct "+visible);
    button.setAttribute("aria-pressed",String(selectedWord?.key===target.key));
    button.style.left = 100*target.x/activeViewport.width+"%";
    button.style.top = 100*target.y/activeViewport.height+"%";
    button.style.width = 100*target.w/activeViewport.width+"%";
    button.style.height = 100*target.h/activeViewport.height+"%";
    button.onclick = event => {
      event.stopPropagation();
      if (pending) return;
      selectedWord=target;
      el("replacementWord").value=visible;
      el("wordForm").hidden=false;
      paintWords();
      el("replacementWord").select();
    };
    layer.append(button);
  }
}
async function locateWords(page, view, plan) {
  plan.runs ??= editableRuns(parsed.getPage(plan.source));
  if(!plan.runs.length)return [];
  const content=await page.getTextContent({disableNormalization:true});
  const byText=new Map();
  for(const item of content.items){
    if(typeof item.str!=="string")continue;
    if(!byText.has(item.str))byText.set(item.str,[]);
    byText.get(item.str).push(item);
  }
  const runCounts=new Map();
  for(const run of plan.runs)runCounts.set(run.line,(runCounts.get(run.line)||0)+1);
  const targets=[];
  for(const run of plan.runs){
    const items=byText.get(run.line);
    let item, direct=false;
    if(items?.length && items.length===runCounts.get(run.line)){
      item=items.shift();
      runCounts.set(run.line,runCounts.get(run.line)-1);
    }else if(run.position && runCounts.get(run.line)===1){
      // PDF.js can join adjacent runs into one item. Only use the run's
      // own drawing coordinates when a unique visible item corroborates it.
      const fragment=run.line.trim();
      if(fragment.length<3)continue;
      const expression=new RegExp("(?<![A-Za-z0-9_])"+fragment.replace(/[.*+?^\${}()|[\]\\]/g,"\\$&")+"(?![A-Za-z0-9_])");
      const matching=content.items.filter(candidate=>candidate.str && expression.test(candidate.str));
      if(matching.length!==1)continue;
      item=matching[0];
      direct=true;
    }
    if(!item||content.styles[item.fontName]?.vertical || !item.width)continue;
    const {advance}=await geometry(run), total=advance(0,run.line.length);
    if(!total)continue;
    const [a,b,c,d,e,f]=pdfjs.Util.transform(view.transform,direct ? run.position.matrix : item.transform);
    const axis=Math.hypot(a,b), glyph=Math.hypot(c,d);
    if(!axis||!glyph)continue;
    if(direct){
      const origin=pdfjs.Util.transform(view.transform,item.transform);
      const distance=Math.abs((e-origin[4])*b/axis-(f-origin[5])*a/axis);
      if(distance>Math.max(3,Math.hypot(origin[2],origin[3])*.35))continue;
    }
    const style=content.styles[item.fontName]||{};
    const ascent=style.ascent??.8, descent=style.descent??-.2;
    const {position}=run;
    for(const match of run.line.matchAll(/(?<![A-Za-z0-9_])[A-Za-z]{1,80}(?![A-Za-z0-9_])/g)){
      const old=match[0], at=match.index, key=[run.stream,run.start,at].join(":");
      const offset=advance(0,at)-(run.gaps.get(0)||0)-(at ? (run.gaps.get(at)||0) : 0);
      const wordAdvance=advance(at,at+old.length);
      const wordStart=direct ? (offset*position.size/1000+at*position.tracking+
        (run.spec.size===1?(run.line.slice(0,at).match(/ /g)||[]).length*position.wordGap:0))*position.scale
        : (advance(0,at)-(at?(run.gaps.get(at)||0):0))/total*item.width*view.scale;
      const length=direct ? (wordAdvance*position.size/1000+(old.length-1)*position.tracking)*position.scale
        : wordAdvance/total*item.width*view.scale;
      const corners=[];
      for(const distance of [wordStart,wordStart+length])for(const ratio of [ascent,descent]){
        if(direct){
          const vertical=ratio*position.size+position.rise;
          corners.push([e+a*distance+c*vertical,f+b*distance+d*vertical]);
        }else corners.push([e+a*distance/axis+c*ratio,f+b*distance/axis+d*ratio]);
      }
      const xs=corners.map(point=>point[0]),ys=corners.map(point=>point[1]);
      const x=Math.max(0,Math.min(...xs)), y=Math.max(0,Math.min(...ys));
      const w=Math.min(view.width,Math.max(...xs))-x,h=Math.min(view.height,Math.max(...ys))-y;
      if(w>0&&h>0)targets.push({old,at,key,run,x,y,w,h});
    }
  }
  return targets;
}
el("cancelWord").onclick=()=>{leaveWord();paintWords();};
el("wordForm").onsubmit=event=>{
  event.preventDefault();
  run(async()=>{
    const target=selectedWord;
    if(!target)return;
    const newWord=el("replacementWord").value.trim();
    if(!/^[A-Za-z]{1,80}$/.test(newWord))throw Error("Enter one word using English letters.");
    await correctionParts(target.run,target.at,target.old,newWord);
    if(newWord===target.old)current().corrections.delete(target.key);
    else current().corrections.set(target.key,{...target,newWord});
    leaveWord();
    paintWords();
    if(!changed()){status("Correction removed. There are no changes to save.");return;}
    await openPreview();
  })();
};
function clearDraft() {
  if (draft?.url) URL.revokeObjectURL(draft.url);
  draft = undefined;
  el("editor").hidden = true;
  el("paper").classList.remove("positioning");
  paintWords();
}
function clearReview() {
  artifact=undefined;
  if(review)index=reviewIndex;
  if(zipUrl)URL.revokeObjectURL(zipUrl);
  zipUrl=undefined;
  el("saveZip").removeAttribute("href");
  el("saveZip").hidden=el("splitPartLabel").hidden=true;
  splitOutputs=reviewBytes=undefined;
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
      box.classList.add("image-mark");
      box.title="Drag image to move";
      box.addEventListener("pointerdown", event=>startImageDrag(event,item,false));
      box.style.width = (100 * item.size / activeViewport.width) + "%";
      const image = new Image();
      image.src = item.url;
      image.alt = "";
      image.draggable = false;
      const handle=document.createElement("button");
      handle.type="button";
      handle.className="resize-handle";
      handle.setAttribute("aria-label","Resize image");
      handle.ariaDescription="Drag or use left and right arrow keys";
      handle.addEventListener("pointerdown",event=>startImageDrag(event,item,true));
      handle.addEventListener("keydown",event=>{
        if(!["ArrowLeft","ArrowRight"].includes(event.key))return;
        event.preventDefault();
        const position=Array.from(marks.querySelectorAll(".resize-handle")).indexOf(handle);
        resizeImage(item,item.size+(event.key==="ArrowRight"?5:-5));
        paintMarks();
        marks.querySelectorAll(".resize-handle")[position]?.focus({preventScroll:true});
      });
      box.append(image,handle);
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
        labels();
      };
      row.append(name,button);
      el("items").append(row);
    }
  }
}
async function draw() {
  labels();
  leaveWord();
  el("words").replaceChildren();
  if (!displayCount()) return;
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
  if (id === renderId) {
    wordTargets=review ? [] : await locateWords(page,view,current());
    el("wordHint").textContent=wordTargets.length ? "Click an underlined word to correct it." : "No supported text runs on this page.";
    paintMarks();
    paintWords();
  }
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
async function loadWorking(bytes,name,dirty=false){
  if (!bytes.length || bytes.length > maximum) throw new Error("Choose a PDF up to 50 MiB.");
  const task = pdfjs.getDocument(sourceOptions(bytes));
  let document, copy;
  try {
    document = await task.promise;
    if (!document.numPages || document.numPages > 2000) throw new Error("Choose a document with 1 to 2,000 pages.");
    copy = await PDFDocument.load(bytes,{updateMetadata:false});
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
  parsed = copy;
  base = document;
  workingDirty=dirty;
  filename = name;
  el("filename").textContent = filename;
  el("outname").value = safeName(filename);
  pages = Array.from({length:base.numPages}, (_,source) => ({source,rotation:0,items:[],corrections:new Map()}));
  index = 0;
  status(dirty?"Working on the reviewed copy. Your original files stay unchanged.":"Original file stays unchanged. Edits may invalidate digital signatures.");
  await draw();
}
const open=run(async(bytes,name)=>{await loadWorking(bytes,name);history=[];future=[];});
function recoveryButtons(record){el("restoreDraft").disabled=el("clearDraft").disabled=!record;}
function scheduleRecovery(fn){recovery=recovery.then(fn).catch(()=>status("Browser recovery storage is unavailable."));return recovery;}
function snapshot(){return source?{bytes:source,name:filename,page:index,dirty:workingDirty}:null;}
function keepRecovery(){
  if(!el("autosave").checked || !workingDirty)return;
  const record=snapshot();
  if(record)scheduleRecovery(async()=>{await drafts.write(record);recoveryButtons(record);});
}
try{el("autosave").checked=localStorage.getItem("foldroom-browser-autosave")==="true";}catch{}
scheduleRecovery(async()=>recoveryButtons(await drafts.read()));
el("autosave").onchange=()=>{
  try{localStorage.setItem("foldroom-browser-autosave",String(el("autosave").checked));}catch{}
  if(el("autosave").checked)keepRecovery();else el("clearDraft").click();
};
el("clearDraft").onclick=()=>scheduleRecovery(async()=>{await drafts.clear();recoveryButtons(null);status("Recovery copy deleted.");});
el("restoreDraft").onclick=run(async()=>{
  const copy=await drafts.read(); if(!copy)return;
  await loadWorking(copy.bytes,copy.name,true);history=[];future=[];
  index=fit(copy.page,0,pages.length-1);await draw();status("Recovered the last applied working copy.");
});
function travel(from,to){return run(async()=>{
  const copy=from.at(-1);if(!copy)return;
  const previous=snapshot();
  await loadWorking(copy.bytes,copy.name,copy.dirty);
  from.pop();if(previous)to.push(previous);
  index=fit(copy.page,0,pages.length-1);await draw();keepRecovery();
});}
el("undo").onclick=()=>travel(history,future)();el("redo").onclick=()=>travel(future,history)();
el("file").onchange = async () => {
  const file = el("file").files[0];
  el("file").value = "";
  if (!file) return;
  if (file.size > maximum) return status("Choose a PDF up to 50 MiB.");
  try {
    if(file.name.toLowerCase().endsWith(".zip")){
      const {archiveEntries}=await import("./office.mjs");
      const entries=archiveEntries(new Uint8Array(await file.arrayBuffer()));
      const names=[...entries.keys()].filter(name=>name.toLowerCase().endsWith(".pdf"));
      if(!names.length)throw Error("No PDF entries in this ZIP.");
      const list=el("archiveList");
      list.replaceChildren(...names.map(name=>new Option(name,name)));
      el("archiveEntry").hidden=false;
      list.onchange=async()=>{try{const name=list.value;await open(await entries.get(name)(),name.split(/[\\/]/).at(-1));}catch(error){status(error.message);}};
      await list.onchange();
    }else{
      el("archiveEntry").hidden=true;el("archiveList").onchange=null;
      await open(new Uint8Array(await file.arrayBuffer()),file.name);
    }
  }
  catch(error) { status(error.message); }
};
el("sample").onclick = async () => {
  try {
    const response = await fetch("./sample.pdf");
    if (!response.ok) throw Error("Could not open the sample.");
    await open(new Uint8Array(await response.arrayBuffer()),"Workshop.pdf");
  } catch(error) { status(error.message); }
};
const navigate = run(async i => { clearDraft(); index = fit(i,0,displayCount()-1); await draw(); });
el("prev").onclick = () => navigate(index-1);
el("next").onclick = () => navigate(index+1);
el("jump").addEventListener("change",()=>{
  const number=Number(el("jump").value);
  if(Number.isInteger(number)&&number>=1&&number<=displayCount())navigate(number-1);
  else { el("jump").value=index+1;status("Enter a page number between 1 and "+displayCount()+"."); }
});
el("jump").addEventListener("keydown",event=>{if(event.key==="Enter")el("jump").blur();});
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
  leaveWord();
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
  paintWords();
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
function syncImageDraft(item){
  if(item!==draft)return;
  el("left").value=+(100*item.x).toFixed(2);
  el("top").value=+(100*item.y).toFixed(2);
  el("size").value=+item.size.toFixed(2);
}
function resizeImage(item,width){
  const maximum=Math.min(activeViewport.width*(1-item.x),activeViewport.height*(1-item.y)/item.ratio);
  item.size=fit(width,Math.min(4,maximum),maximum);
  syncImageDraft(item);
}
function startImageDrag(event,item,resize){
  if(pending || review || event.button!==0)return;
  event.preventDefault();
  event.stopPropagation();
  suppressImageClick=false;
  const bounds=el("canvas").getBoundingClientRect();
  if(!bounds.width || !bounds.height)return;
  imageDrag={pointer:event.pointerId,item,resize,x:event.clientX,y:event.clientY,
    left:item.x,top:item.y,size:item.size,bounds};
  el("paper").setPointerCapture(event.pointerId);
}
el("paper").addEventListener("pointermove",event=>{
  const drag=imageDrag;
  if(!drag || drag.pointer!==event.pointerId)return;
  if(Math.hypot(event.clientX-drag.x,event.clientY-drag.y)>2)suppressImageClick=true;
  const dx=(event.clientX-drag.x)/drag.bounds.width;
  const dy=(event.clientY-drag.y)/drag.bounds.height;
  if(drag.resize)resizeImage(drag.item,drag.size+dx*activeViewport.width);
  else{
    drag.item.x=fit(drag.left+dx,0,Math.max(0,1-drag.item.size/activeViewport.width));
    drag.item.y=fit(drag.top+dy,0,Math.max(0,1-drag.item.size*drag.item.ratio/activeViewport.height));
    syncImageDraft(drag.item);
  }
  paintMarks();
});
el("paper").addEventListener("lostpointercapture",()=>{imageDrag=undefined;});
const eventFromImage=e=>!!e.target.closest(".image-mark");
el("paper").onclick = e => {
  if(suppressImageClick){suppressImageClick=false;return;}
  if (!draft || review || eventFromImage(e)) return;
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
    if (plan.corrections.size) await applyCorrections(page,plan.corrections);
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
  return document.save(saveOptions);
}
function downloadName() {
  const value=el("outname").value.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g,"-").replace(/\.+$/,"");
  const ext=artifact?.extension||".pdf";
  return (value||safeName(filename||"converted")).replace(/\.(pdf|docx)$/i,"")+ext;
}
el("outname").oninput=()=>{if(review)el("save").download=downloadName();};
function reviewedFile(bytes,name) {
  if (download) URL.revokeObjectURL(download);
  reviewBytes=bytes;
  if(name)el("outname").value=name;
  download=URL.createObjectURL(artifact?.blob||new Blob([bytes],{type:"application/pdf"}));
  el("save").href=download;
  el("save").download=downloadName();
  el("save").textContent=artifact?"Save Word copy":"Save PDF copy";
}
function showDetails(details){
  el("reviewChanges").replaceChildren(...details.map(text=>{
    const item=document.createElement("li");item.textContent=text;return item;
  }));
}
async function openToolPreview(data,{title="Edited preview",details=[],filename,startPage=index,parts,exportFile}={}){
  if(draft)throw Error("Place or cancel the current addition before previewing.");
  if(review)throw Error("Return to editing before opening a new preview.");
  const task=pdfjs.getDocument(sourceOptions(data));
  let renderedPdf;
  try{renderedPdf=await task.promise;}catch(error){await task.destroy();throw error;}
  reviewIndex=index;
  reviewTask=task;
  review=renderedPdf;
  index=fit(startPage,0,review.numPages-1);
  try{await draw();}
  catch(error){await clearReview();await draw();throw error;}
  artifact=exportFile;
  reviewedFile(data,filename);
  showDetails(details);
  el("continueEditing").hidden=!!artifact;
  if(parts){
    splitOutputs=parts;
    el("splitPart").replaceChildren(...parts.map(({filename},i)=>{
      const option=document.createElement("option");option.value=String(i);option.textContent=filename;return option;
    }));
    el("splitPartLabel").hidden=false;
    zipUrl=URL.createObjectURL(zipParts(parts));
    el("saveZip").href=zipUrl;
    el("saveZip").download=baseStem()+"-split.zip";
    el("saveZip").hidden=false;
  }
  status(title+". This is the file you will download. Your original PDF stays unchanged.");
  el("save").focus();
}
async function openPreview() {
  if (draft) throw Error("Place or cancel the current addition before previewing.");
  if (!changed()) throw Error("Make a change before previewing a copy.");
  status("Preparing edited copy…");
  const data = await editedBytes();
  const items=[];
  for(const [position,page] of pages.entries()){
    for(const {old,newWord} of page.corrections.values())items.push(`Page ${position+1}: ${old} → ${newWord}`);
    if(page.items.length)items.push(`Page ${position+1}: ${page.items.length} addition(s)`);
  }
  if(pages.length!==base.numPages)items.push(`${base.numPages-pages.length} page(s) removed`);
  if(pages.some((p,i)=>p.source!==i))items.push("Page order changed");
  if(pages.some(p=>p.rotation))items.push("Page rotation changed");
  await openToolPreview(data,{details:items});
}
const baseStem=()=>safeName(filename).replace(/-edited\.pdf$/i,"");
el("continueEditing").onclick=run(async()=>{
  if(!reviewBytes)return;
  const name=downloadName(), bytes=reviewBytes, previous=snapshot();
  await loadWorking(bytes,name,true);
  if(previous){history.push(previous);if(history.length>5)history.shift();}
  future=[];keepRecovery();
});
el("splitPart").onchange=run(async()=>{
  const part=splitOutputs?.[Number(el("splitPart").value)];
  if(!part)return;
  const task=pdfjs.getDocument(sourceOptions(part.bytes));
  let document;
  try{document=await task.promise;}catch(error){await task.destroy();throw error;}
  await reviewTask.destroy();
  reviewTask=task;
  review=document;
  index=0;
  await draw();
  reviewedFile(part.bytes,part.filename);
  status(`${part.filename}: ${document.numPages} page(s) ready to save.`);
});
el("mergeFiles").onchange=run(async()=>{
  const files=Array.from(el("mergeFiles").files);
  el("mergeFiles").value="";
  if(!files.length)return;
  if(draft)throw Error("Place or cancel the current addition before merging.");
  status("Merging selected PDFs on this device…");
  const output=await PDFDocument.load(await editedBytes(),{updateMetadata:false});
  let bytes=source.length;
  for(const file of files){
    bytes+=file.size;
    if(bytes>maximum)throw Error("Source PDFs may total up to 50 MiB per merge.");
    let incoming;
    try{incoming=await PDFDocument.load(await file.arrayBuffer(),{updateMetadata:false});}
    catch{throw Error("Could not merge "+file.name+". Choose an unencrypted PDF.");}
    if(output.getPageCount()+incoming.getPageCount()>2000)throw Error("Merged PDFs may contain up to 2,000 pages.");
    for(const page of await output.copyPages(incoming,incoming.getPageIndices()))output.addPage(page);
  }
  await openToolPreview(await output.save(saveOptions),{
    title:"Merged PDF preview", details:[`Merged ${files.length+1} PDF files into ${output.getPageCount()} pages.`,
      "Review copied pages for forms and interactive features."],filename:baseStem()+"-merged.pdf",startPage:0});
});
el("splitMode").onchange=()=>{el("splitRangeLabel").hidden=el("splitMode").value==="each";};
el("split").onclick=run(async()=>{
  if(draft)throw Error("Place or cancel the current addition before splitting.");
  const groups=splitGroups(el("splitRanges").value,pages.length,el("splitMode").value==="each");
  status("Building split PDFs on this device…");
  const original=await PDFDocument.load(await editedBytes(),{updateMetadata:false});
  const parts=[];
  let size=0;
  for(const [i,group] of groups.entries()){
    const piece=await PDFDocument.create();
    for(const page of await piece.copyPages(original,group))piece.addPage(page);
    const bytes=await piece.save(saveOptions);
    size+=bytes.length;
    if(size>180*1024*1024)throw Error("These split copies exceed 180 MiB. Use fewer page ranges.");
    parts.push({filename:`${baseStem()}-part-${String(i+1).padStart(3,"0")}.pdf`,bytes});
  }
  await openToolPreview(parts[0].bytes,{title:"Split PDF preview",
    details:[`${parts.length} PDF file(s) ready. Preview a split output or download the complete ZIP.`],
    filename:parts[0].filename,startPage:0,parts});
});
el("preview").onclick = run(openPreview);
el("back").onclick = run(async () => {
  await clearReview();
  await draw();
  if(!base){el("paper").hidden=true;el("empty").hidden=false;}
  status("Back in the working view.");
});
labels();
globalThis.foldroomTools={el,status,run,editedBytes,openToolPreview,
  loadPdf:bytes=>pdfjs.getDocument(sourceOptions(bytes)),
  getPageContext:async()=>{
    if(!current()||review)throw Error("Open a PDF in the working view first.");
    return {index,count:pages.length,fileName:filename,
      page:await base.getPage(current().source+1),viewport:activeViewport};
  }
};
window.dispatchEvent(new CustomEvent("foldroomtools",{detail:globalThis.foldroomTools}));
