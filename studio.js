"use strict";
const $ = id => document.getElementById(id);
const tools = [
  ["word","Aa","Correct text"],["place","▧","Image & signature"],["pages","▤","Organize pages"],
  ["resize","↔","Resize page"],["reflow","¶","Paragraph layout"],["ocr","⌕","Recognize text"],
  ["compress","⇲","Compress PDF"],["mine","≣","Extract & search"],["field","▭","Form field"],["stamp","✎","Page marks"],["redact","■","Redact content"],["office","⇄","Office conversion"],["inspect","ⓘ","Inspect file"]
];
let file, zip, current, selected, pending, revision=0, active="word", picture, placementURL;
let redaction=null, redactionDrag=null, restoring=false, recoverQueue=Promise.resolve();
let history=[], future=[], drag=null, saveURL;
function status(text=""){ $("status").textContent=text; }
function buttons(){ $("undo").disabled=!history.length; $("redo").disabled=!future.length; }
function bytes64(blob){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result.split(",")[1]);r.onerror=reject;r.readAsDataURL(blob);});}
function from64(encoded,type){const raw=atob(encoded);return new Blob([Uint8Array.from(raw,c=>c.charCodeAt(0))],{type});}
async function fetchJSON(route,options){
  const res=await fetch(route,options);
  const data=await res.json();
  if(!res.ok)throw Error(data.error || "Could not complete this operation.");
  return data;
}
function pageRequest(route,params){
  return fetchJSON(route,{method:"POST",headers:{"Content-Type":"application/pdf","X-Edit":JSON.stringify(params)},body:file});
}
async function toolRequest(params,extra,source=file){
  if(source.size>32*1024*1024 || (extra && extra.size>32*1024*1024))throw Error("Choose files up to 32 MiB.");
  return fetchJSON("/tool",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({...params,source:await bytes64(source),extra:extra?await bytes64(extra):""})});
}
function image(data){$("paper").src="data:image/png;base64,"+data;}
function resetPreview(){
  revision++;
  pending=null;
  if(saveURL){URL.revokeObjectURL(saveURL);saveURL=null;}
  $("save").removeAttribute("href");
  $("review").hidden=$("save").hidden=$("back").hidden=true;
  if(current){image(current.image);$("view").textContent="Original · "+current.total+" page(s)";}
  $("targets").hidden=active!=="word";
  $("placement").hidden=active!=="place"||!picture||!current;
  if(active==="office")$("report")?.remove();
  if(active==="redact")drawMask();
  status();
}
function namedCopy(){
  const name=$("outname").value.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g,"-")||"edited";
  const ext=pending?.extension||".pdf";
  return name.replace(/\.(pdf|zip|docx)$/i,"")+ext;
}
$("outname").oninput=()=>$("save").download=namedCopy();
function showResult(result){
  const archive=!!result.archive;
  pending={blob:from64(result.archive||result.docx||result.pdf,archive?"application/zip":result.docx?"application/vnd.openxmlformats-officedocument.wordprocessingml.document":"application/pdf"),extension:archive?".zip":result.docx?".docx":".pdf",page:result.number||current.page};
  if(result.image)image(result.image);
  if(result.paragraphs) report(result.paragraphs.map(p=>"Page "+p.page+"\n"+p.paragraphs.join("\n\n")).join("\n\n"));
  $("targets").hidden=$("placement").hidden=true;
  $("view").textContent=archive?"Split preview":"Preview · Page "+pending.page;
  $("review").hidden=$("save").hidden=$("back").hidden=false;
  $("reviewChanges").replaceChildren(...(result.changes||[]).map(change=>{
    const item=document.createElement("li");item.textContent=change;return item;
  }));
  $("apply").hidden=archive||!!result.docx;
  $("redactBox").hidden=true;
  $("previewPicker").hidden=archive||!(result.pageCount>1);
  $("previewPage").replaceChildren(...Array.from({length:result.pageCount||1},(_,i)=>new Option(i+1,i+1)));
  $("previewPage").value=pending.page;
  saveURL=URL.createObjectURL(pending.blob);
  $("save").href=saveURL;$("save").download=namedCopy();$("save").textContent=archive?"Save split ZIP":result.docx?"Save Word document":"Save PDF copy";
  const messages=result.groups?result.groups.map((g,i)=>"Part "+(i+1)+" · pages "+g.join(", ")): [];
  status([...messages,...(result.warnings||[])].join("\n") || "This is the file you will download. The original stays unchanged.");
  $("save").focus();
}
async function preview(action){
  resetPreview();const id=revision;status("Preparing preview…");
  try{const result=await action();if(id===revision)showResult(result);}
  catch(e){if(id===revision)status(e.message);}
}
function selectWord(target,b){
  resetPreview();selected=target;
  for(const node of $("targets").children)node.setAttribute("aria-pressed",String(node===b));
  $("hint").textContent="Selected word: "+target.word;$("edit").hidden=false;
  $("replacement").value=target.word;$("replacement").select();
}
async function load(number=1){
  resetPreview();const id=revision;current=selected=null;
  $("edit").hidden=true;$("targets").replaceChildren();$("placement").hidden=true;
  $("paper").removeAttribute("src");$("page").disabled=true;
  $("controls").replaceChildren();$("signature").hidden=true;
  $("view").textContent="Opening page…";status("Opening page…");
  try{
    const data=await pageRequest("/page",{page:number});if(id!==revision)return;
    current=data;image(data.image);$("paper").alt="Page "+number+" of "+file.name;
    $("view").textContent="Original · "+data.total+" page(s)";
    $("page").replaceChildren(...Array.from({length:data.total},(_,i)=>new Option(i+1,i+1)));
    $("page").value=number;$("page").disabled=data.total===1;
    $("signature").hidden=!data.signed;
    for(const t of data.targets){
      const b=document.createElement("button");b.className="target";b.dataset.word=t.word;b.dataset.occurrence=t.occurrence;
      b.setAttribute("aria-label","Edit "+t.word);b.onclick=()=>selectWord(t,b);
      for(const [k,v] of Object.entries({left:t.x,top:t.y,width:t.w,height:t.h}))b.style[k]=v*100+"%";
      $("targets").append(b);
    }
    toolUI();
    if(!restoring)saveDraft();
    restoring=false;
  }catch(e){if(id===revision){status(e.message);$("view").textContent="Page unavailable";}}
}
function showDraft(record){
  $("restoreDraft").disabled=$("clearDraft").disabled=!record;
}
function draftMessage(message){$("draftStatus").textContent=message;}
function enqueueDraft(task){
  recoverQueue=recoverQueue.then(task).catch(e=>draftMessage("Recovery unavailable: "+e.message));
  return recoverQueue;
}
function saveDraft(){
  if(!$("autosave").checked || !current || !file || file.name==="Workshop notes.pdf")return;
  const record={file,name:file.name,page:current.page};
  enqueueDraft(async()=>{await drafts.write(record);showDraft(record);draftMessage("Recovery copy saved on this device.");});
}
$("autosave").onchange=()=>{
  try{localStorage.setItem("foldroom-autosave",String($("autosave").checked));}catch{}
  if($("autosave").checked)saveDraft();
  else $("clearDraft").click();
};
$("clearDraft").onclick=()=>enqueueDraft(async()=>{await drafts.clear();showDraft(null);draftMessage("Recovery copy removed.");});
$("restoreDraft").onclick=()=>enqueueDraft(async()=>{
  const draft=await drafts.read();
  if(draft){history=[];future=[];restoring=true;useFile(new File([draft.file],draft.name,{type:"application/pdf"}),draft.page);}
});
try{$("autosave").checked=localStorage.getItem("foldroom-autosave")==="true";}catch{}
enqueueDraft(async()=>{const draft=await drafts.read();showDraft(draft);if(draft)draftMessage("A recovery copy is available.");});
function useFile(next,number=1){
  file=next;$("filename").textContent=file.name;
  $("outname").value=file.name.replace(/\.pdf$/i,"")+"-corrected.pdf";
  buttons();load(number);
}
async function openZipEntry(){
  const i=$("archive").selectedIndex, id=++revision;
  try{const result=await toolRequest({tool:"zipopen",index:i},null,zip);
    if(id!==revision)return;
    history=[];future=[];useFile(new File([from64(result.pdf,"application/pdf")],$("archive").value.split(/[\\/]/).pop(),{type:"application/pdf"}));
  }catch(e){if(id===revision)status(e.message);}
}
$("archive").onchange=openZipEntry;
$("file").onchange=async()=>{
  const next=$("file").files[0];if(!next)return;
  resetPreview();const id=revision;$("archiveBox").hidden=true;
  if(next.size>32*1024*1024){status("Choose a PDF or ZIP up to 32 MiB.");return;}
  if(next.name.toLowerCase().endsWith(".zip")){
    try{const result=await toolRequest({tool:"ziplist"},null,next);if(id!==revision)return;
      zip=next;$("archive").replaceChildren(...result.names.map(n=>new Option(n,n)));$("archiveBox").hidden=false;await openZipEntry();
    }catch(e){if(id===revision)status(e.message);}
  }else{history=[];future=[];useFile(next);}
};
$("page").onchange=()=>load(Number($("page").value));
$("zoom").onchange=()=>$("sheet").style.setProperty("--zoom",100*Number($("zoom").value)+"%");
$("apply").onclick=()=>{
  if(!pending)return;
  if(pending.blob.size>32*1024*1024){status("Save this preview to disk; it exceeds the working-copy limit.");return;}
  const next=new File([pending.blob],namedCopy(),{type:"application/pdf"}),page=pending.page;
  history.push({file,page:current.page});if(history.length>10)history.shift();future=[];useFile(next,page);
};
function travel(from,to){const prev=from.pop();if(prev){to.push({file,page:current?.page||1});useFile(prev.file,prev.page);}}
$("undo").onclick=()=>travel(history,future);$("redo").onclick=()=>travel(future,history);
$("back").onclick=resetPreview;
$("previewPage").onchange=async()=>{
  const copy=pending, number=Number(val("previewPage"));
  try{
    const result=await fetchJSON("/page",{method:"POST",headers:{"Content-Type":"application/pdf","X-Edit":JSON.stringify({page:number})},body:copy.blob});
    if(pending!==copy || Number(val("previewPage"))!==number)return;
    image(result.image);copy.page=number;$("view").textContent="Preview · Page "+number;
  }catch(e){if(pending===copy)status(e.message);}
};
$("edit").onsubmit=e=>{e.preventDefault();if(selected)preview(()=>pageRequest("/preview",{page:current.page,old:selected.word,occurrence:selected.occurrence,new:$("replacement").value}));};
$("replacement").oninput=resetPreview;
function control(label,id,type="text",value=""){
  const wrap=document.createElement("label");wrap.textContent=label;
  const node=document.createElement(type==="area"?"textarea":Array.isArray(type)?"select":"input");
  node.id=id;
  if(Array.isArray(type))for(const [v,t] of type)node.add(new Option(t,v));
  else if(type!=="area")node.type=type;
  if(type==="number")node.step="any";
  if(value!=="")node.value=value;
  node.oninput=resetPreview;wrap.append(node);$("controls").append(wrap);return node;
}
function action(title,fn,primary=true){
  const b=document.createElement("button");b.textContent=title;if(primary)b.className="primary";
  b.onclick=async()=>{try{await fn();}catch(e){status(e.message);}};$("controls").append(b);return b;
}
function val(id){return $(id).value;}
function call(op,params={},extra=null){return toolRequest({tool:op,page:current.page,...params},extra);}
function viewTool(op,params={},extra=null){return preview(()=>call(op,params,extra));}
function report(text){
  $("report")?.remove();const box=document.createElement("pre");box.id="report";box.className="report";box.dataset.text=text;box.textContent=text||"No matching text.";$("controls").append(box);
}
function toolUI(){
  if(!current)return;
  resetPreview();const id=revision;selected=null;picture=null;redaction=null;
  $("redactBox").hidden=true;$("sheet").classList.toggle("redacting",active==="redact");
  if(placementURL){URL.revokeObjectURL(placementURL);placementURL=null;}
  $("placement").hidden=$("edit").hidden=true;$("controls").replaceChildren();
  $("tooltitle").textContent=tools.find(t=>t[0]===active)[2];
  for(const b of $("nav").children)b.setAttribute("aria-pressed",String(b.dataset.tool===active));
  const hints={word:current.targets.length?"Choose an underlined word on the page.":"No supported text runs on this page.",place:"Choose an image or drop it on the page. Drag its corner to resize.",pages:"Preview the page order before exporting.",resize:"Dimensions in points. 72 points equal one inch.",reflow:"Rebuild this text-only page in a new layout. Overflow creates additional pages.",ocr:"Recognize English text on this scanned page and create a searchable copy.",compress:"Keep text selectable. Image quality may decrease to approach the target.",mine:"Extract selectable text across all pages. Enter a phrase to return matching lines.",field:"Create a named text field on the selected page.",redact:"Draw a rectangle or enter text to mask on this page. The saved copy uses page images and drops text layers, forms and metadata.",office:"Import a local Office file or export selectable PDF text as an editable Word document.",stamp:"Add a header, footer, page number or watermark across the document.",inspect:"Review page dimensions, form fields and document metadata."};
  $("hint").textContent=hints[active];
  const [w,h]=current.dimensions;
  if(active==="place"){
    const pick=control("PNG, JPG or your signature","art","file");pick.accept="image/png,image/jpeg";pick.onchange=()=>chooseArt(pick.files[0]);
    for(const [label,key,value] of [["Left (pt)","left",0],["Top (pt)","top",0],["Width (pt)","width",w/3]]){
      control(label,key,"number",value).oninput=()=>{resetPreview();drawPlacement();};
    }
    action("Preview placement",()=>{if(!picture)throw Error("Choose an image first.");return viewTool("place",{left:val("left"),top:val("top"),width:val("width")},picture);});
  }else if(active==="pages"){
    const options=[["crop","Crop visible page"],["reorder","Reorder or swap"],["merge","Append another PDF"],["extract","Extract pages"],["delete","Delete pages"],["rotate","Rotate page 90°"],["split","Split into files"]];
    const mode=control("Operation","op",options);
    const ranges=control("Page selection","ranges","text","reverse");
    const second=control("Second PDF","second","file");second.accept=".pdf";
    const split=control("Split mode","split",[["groups","Page groups"],["each","One file per page"]]);
    const crop=document.createElement("div");crop.className="pair";$("controls").append(crop);
    for(const k of ["left","top","right","bottom"])crop.append(control(k+" (pt)",k,"number",0).parentNode);
    mode.value="reorder";
    const update=()=>{resetPreview();const op=mode.value;crop.hidden=op!=="crop";
      second.parentNode.hidden=op!=="merge";split.parentNode.hidden=op!=="split";
      ranges.parentNode.hidden=!["reorder","delete","extract","split"].includes(op)||(op==="split"&&split.value==="each");
      ranges.value=op==="reorder"?"reverse":op==="split"&&current.total>1?"1; 2-end":String(current.page);};
    mode.onchange=split.onchange=update;update();
    action("Preview pages",()=>{if(mode.value==="merge"&&!second.files.length)throw Error("Choose a second PDF.");
      return viewTool(mode.value,{pages:ranges.value,mode:split.value,left:val("left"),top:val("top"),right:val("right"),bottom:val("bottom")},second.files[0]);});
  }else if(active==="resize"){
    control("Page width (pt)","width","number",w);control("Page height (pt)","height","number",h);
    action("Preview page size",()=>viewTool("resize",{width:val("width"),height:val("height")}));
  }else if(active==="reflow"){
    const last=control("Through page","last","number",current.page);
    const text=control("Paragraphs · blank line between paragraphs","body","area");
    const fetchParagraphs=async()=>{const rev=revision;text.disabled=true;text.value="";
      try{const r=await call("paragraph",{last:last.value});if(rev===revision){text.value=r.text;text.disabled=false;}}
      catch(e){if(rev===revision)status(e.message);}
    };
    last.onchange=()=>{resetPreview();fetchParagraphs();};fetchParagraphs();
    control("Typeface","family",[["sans","Sans serif"],["serif","Serif"],["mono","Monospace"]]);
    control("Alignment","align",["left","center","right","justify"].map(v=>[v,v]));
    control("Text colour","color","color","#222222");
    for(const [k,label,num] of [["margin","Margin (pt)",48],["fontSize","Font size (pt)",12],["leading","Line spacing multiplier",1.4],["gap","Paragraph gap (pt)",8]])control(label,k,"number",num);
    const keep=control("Keep short paragraphs and avoid single lines across page breaks","keep","checkbox");keep.checked=true;
    action("Preview reflow",()=>viewTool("reflow",{last:last.value,keep:keep.checked,family:val("family"),align:val("align"),color:val("color"),text:text.value,margin:val("margin"),fontSize:val("fontSize"),leading:val("leading"),gap:val("gap")}));
  }else if(active==="ocr"){action("Preview searchable page",()=>viewTool("ocr"));
  }else if(active==="compress"){control("Target size (KiB)","target","number",200);action("Preview compression",()=>viewTool("compress",{target:val("target")}));
  }else if(active==="mine"){
    control("Search phrase · optional","query");action("Extract text",async()=>{const rev=revision;const r=await call("mine",{query:val("query")});if(rev!==revision)return;report(r.text);});
    action("Download text",()=>{const text=$("report")?.dataset.text;if(!text)throw Error("Extract matching text first.");const a=document.createElement("a");a.href="data:text/plain;charset=utf-8,"+encodeURIComponent(text);a.download=file.name.replace(/\.pdf$/i,"")+".txt";a.click();},false);
    $("query").oninput=()=>{$("report")?.remove();resetPreview();};
  }else if(active==="field"){
    control("Field name","fieldName","text","Full name");control("Initial value","value");
    for(const [k,v] of [["left",36],["top",36],["width",180],["height",24]])control(k+" (pt)",k,"number",v);
    action("Preview field",()=>viewTool("field",{name:val("fieldName"),value:val("value"),left:val("left"),top:val("top"),width:val("width"),height:val("height")}));
  }else if(active==="stamp"){
    const style=control("Style","style",[["number","Page numbers"],["header","Header"],["footer","Footer"],["watermark","Watermark"]]);
    const label=control("Text","stampText");
    label.parentNode.hidden=true;style.onchange=()=>{resetPreview();label.parentNode.hidden=style.value==="number";};
    action("Preview page marks",()=>viewTool("stamp",{style:style.value,text:label.value}));
  }else if(active==="redact"){
    control("Exact text on this page (optional)","phrase");
    action("Preview redaction",()=>{
      if(!val("phrase").trim() && !redaction)throw Error("Draw a rectangle on the page or enter text.");
      return viewTool("redact",{...redaction,phrase:val("phrase")});
    });
  }else if(active==="office"){
    const input=control("Import DOCX, XLSX or PPTX","officeFile","file");input.accept=".docx,.xlsx,.pptx";
    action("Preview Office import",()=>{
      const imported=input.files[0];
      if(!imported)throw Error("Choose an Office file.");
      return preview(()=>toolRequest({tool:"officeImport",extension:imported.name.split(".").pop().toLowerCase()},null,imported));
    });
    action("Preview Word export",()=>viewTool("docx"),false);
  }else if(active==="inspect"){
    call("inspect").then(r=>{if(id===revision)report(r.text);}).catch(e=>status(e.message));
  }
}
for(const [key,icon,title] of tools){
  const b=document.createElement("button");b.dataset.tool=key;
  const symbol=document.createElement("span");symbol.className="icon";symbol.ariaHidden="true";symbol.textContent=icon;
  b.append(symbol,document.createTextNode(title));b.onclick=()=>{active=key;toolUI();};$("nav").append(b);
}
function constrain(value,lo,hi){return Math.min(hi,Math.max(lo,value));}
function drawPlacement(){
  if(!picture||!current)return;
  const [w,h]=current.dimensions,img=$("placed"),ratio=img.naturalHeight/img.naturalWidth;
  if(!ratio)return;
  const width=constrain(Number(val("width")),1,Math.min(w,h/ratio));
  const left=constrain(Number(val("left")),0,w-width), top=constrain(Number(val("top")),0,h-width*ratio);
  const box=$("placement").style;
  for(const [key,value] of Object.entries({left,top,width}))$(key).value=Math.floor(value*1000)/1000;
  box.left=100*left/w+"%";box.top=100*top/h+"%";box.width=100*width/w+"%";box.height=100*width*ratio/h+"%";
  $("placement").hidden=false;
}
function chooseArt(blob,at){
  if(!blob)return;
  if(blob.size>32*1024*1024){status("Choose an image up to 32 MiB.");return;}
  resetPreview();picture=blob;
  if(placementURL)URL.revokeObjectURL(placementURL);
  placementURL=URL.createObjectURL(blob);
  $("placed").onload=()=>{if(at){$("left").value=at.x;$("top").value=at.y;}drawPlacement();};
  $("placed").onerror=()=>{picture=null;$("placement").hidden=true;status("Choose a readable PNG or JPG.");};
  $("placed").src=placementURL;
}
function normalPoint(e){
  const r=$("paper").getBoundingClientRect();
  return {x:constrain((e.clientX-r.left)/r.width,0,1),y:constrain((e.clientY-r.top)/r.height,0,1)};
}
function drawMask(){
  const box=$("redactBox");
  box.hidden=active!=="redact"||!redaction||!!pending;
  if(box.hidden)return;
  for(const [k,v] of Object.entries({left:redaction.left,top:redaction.top,width:redaction.right-redaction.left,height:redaction.bottom-redaction.top}))
    box.style[k]=v*100+"%";
}
$("sheet").addEventListener("pointerdown",e=>{
  if(active!=="redact"||!current||e.button!==0)return;
  e.preventDefault();resetPreview();redactionDrag={id:e.pointerId,...normalPoint(e)};
});
function mark(e){
  if(redactionDrag?.id!==e.pointerId)return;
  const a=redactionDrag,b=normalPoint(e);
  redaction={left:Math.min(a.x,b.x),top:Math.min(a.y,b.y),right:Math.max(a.x,b.x),bottom:Math.max(a.y,b.y)};
  drawMask();
}
window.addEventListener("pointermove",mark,true);
window.addEventListener("pointerup",e=>{if(redactionDrag?.id===e.pointerId){mark(e);redactionDrag=null;}},true);
window.addEventListener("pointercancel",()=>{redactionDrag=null;},true);
function point(e){const r=$("sheet").getBoundingClientRect(),[w,h]=current.dimensions;return {x:(e.clientX-r.left)*w/r.width,y:(e.clientY-r.top)*h/r.height};}
$("sheet").ondragover=e=>e.preventDefault();
$("sheet").ondrop=e=>{e.preventDefault();if(!current)return;const at=point(e);active="place";toolUI();chooseArt(e.dataTransfer.files[0],at);};
function dragValues(start, x, y){
  const dx=(x-start.x)*start.scaleX, dy=(y-start.y)*start.scaleY;
  return start.resize ? {width:start.width+dx} : {left:start.left+dx,top:start.top+dy};
}
$("placement").addEventListener("pointerdown",e=>{
  if(!picture || e.button!==0)return;
  e.preventDefault();
  if(pending)resetPreview();
  const page=$("paper").getBoundingClientRect(), [w,h]=current.dimensions;
  if(!page.width || !page.height)return;
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,scaleX:w/page.width,scaleY:h/page.height,
    left:Number(val("left")),top:Number(val("top")),width:Number(val("width")),resize:e.target.closest("#grip")!==null};
});
function movePlacement(e){
  if(!drag || drag.id!==e.pointerId)return;
  for(const [key,value] of Object.entries(dragValues(drag,e.clientX,e.clientY)))$(key).value=value;
  drawPlacement();
}
window.addEventListener("pointermove",movePlacement,true);
window.addEventListener("pointerup",e=>{if(drag?.id===e.pointerId){movePlacement(e);drag=null;}},true);
window.addEventListener("pointercancel",()=>{drag=null;},true);
window.addEventListener("blur",()=>{drag=null;});
$("placement").onkeydown=e=>{const dir={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];if(!dir)return;e.preventDefault();resetPreview();$("left").value=+val("left")+dir[0];$("top").value=+val("top")+dir[1];drawPlacement();};
(async()=>{const id=revision;const res=await fetch("/demo.pdf");if(!res.ok)throw Error("Cannot open the practice file.");const demo=await res.blob();if(id===revision)useFile(new File([demo],"Workshop notes.pdf",{type:"application/pdf"}));})().catch(e=>status(e.message));

