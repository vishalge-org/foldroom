import {officeText,textPdf,makeWord} from "./office.mjs";
import {redactCopy} from "./redact.mjs";
const {PDFDocument,StandardFonts,rgb}=globalThis.PDFLib;

export function installAdvanced(api,root){
  const el=api.el;
  const append=(parent,tag,text)=>{
    const node=document.createElement(tag);
    if(text)node.textContent=text;
    parent.append(node);return node;
  };
  const section=(heading,description)=>{
    const node=append(root,"details");
    node.className="extra-tool";
    append(node,"summary",heading);
    append(node,"p",description);
    return node;
  };
  function field(where,label,id,type="text",value=""){
    const node=append(append(where,"label",label),"input");
    node.id=id;node.type=type;node.value=value;
    if(type==="number")node.step="any";
    return node;
  }
  function button(section,id,text,action){
    const node=append(section,"button",text);
    node.id=id;node.type="button";node.onclick=api.run(action);
  }
  async function working(action){
    const ctx=await api.getPageContext(), data=await api.editedBytes();
    const task=api.loadPdf(data);
    try{return await action(await task.promise,ctx,data);}
    finally{await task.destroy();}
  }
  const stem=ctx=>ctx.fileName.replace(/\.[^.]+$/,"");
  const values=inputs=>inputs.map(input=>input.value.trim()?Number(input.value):NaN);
  async function pageText(doc,query=""){
    const pages=[];
    for(let i=1;i<=doc.numPages;i++){
      const data=await (await doc.getPage(i)).getTextContent();
      let line="", lines=[];
      for(const item of data.items){
        if(typeof item.str!=="string")continue;
        if(item.str)line+=(line?" ":"")+item.str;
        if(item.hasEOL&&line){lines.push(line);line="";}
      }
      if(line)lines.push(line);
      if(query)lines=lines.filter(line=>line.toLowerCase().includes(query.toLowerCase()));
      pages.push(lines);
    }
    return pages;
  }

  const redaction=section("True redaction","Mark an area, then inspect the entire preview. The copy contains fresh page images only; selectable text, forms, links, hidden objects and original metadata are removed. Check all pages for visible repeats.");
  const coordinates=append(redaction,"div");coordinates.className="pair";
  const edges=["Left","Top","Right","Bottom"].map((title,i)=>field(coordinates,title+" (%)","redact-"+i,"number",["10","10","55","25"][i]));
  const mask=el("redactBox"), canvas=el("canvas"), paper=el("paper");
  let anchor, armed=false;
  function drawMask(){
    const [l,t,r,b]=values(edges);
    if(!redaction.open||!el("review").hidden||el("paper").hidden||![l,t,r,b].every(v=>v>=0&&v<=100)||l>=r||t>=b){
      mask.hidden=true;return;
    }
    Object.assign(mask.style,{left:l+"%",top:t+"%",width:r-l+"%",height:b-t+"%"});mask.hidden=false;
  }
  function position(e){
    const b=canvas.getBoundingClientRect(),clip=x=>Math.max(0,Math.min(100,x));
    return [clip((e.clientX-b.left)*100/b.width),clip((e.clientY-b.top)*100/b.height)];
  }
  redaction.ontoggle=()=>{if(!redaction.open){armed=false;anchor=null;paper.classList.remove("mask-armed");}drawMask();};
  for(const input of edges)input.oninput=drawMask;
  button(redaction,"drawRedaction","Draw area on page",async()=>{
    await api.getPageContext();armed=true;paper.classList.add("mask-armed");api.status("Drag a rectangle over the content to remove.");
  });
  paper.addEventListener("pointerdown",event=>{
    if(!armed||!redaction.open||event.button!==0)return;
    event.preventDefault();event.stopImmediatePropagation();
    anchor=position(event);paper.setPointerCapture(event.pointerId);
  },true);
  paper.addEventListener("pointermove",event=>{
    if(!anchor)return;
    const [x,y]=position(event),[a,b]=anchor;
    [Math.min(a,x),Math.min(b,y),Math.max(a,x),Math.max(b,y)].forEach((v,i)=>edges[i].value=v.toFixed(3));
    drawMask();
  },true);
  paper.addEventListener("pointerup",()=>{if(anchor){anchor=null;armed=false;paper.classList.remove("mask-armed");}});
  paper.addEventListener("pointercancel",()=>{anchor=null;armed=false;paper.classList.remove("mask-armed");});
  const syncMask=new MutationObserver(drawMask);syncMask.observe(el("review"),{attributes:true,attributeFilter:["hidden"]});
  button(redaction,"runRedact","Preview redacted copy",async()=>{
    const outcome=await working(async(doc,ctx)=>({ctx,bytes:await redactCopy(doc,ctx.index,values(edges),
      (page,total)=>api.status("Rendering sanitized page "+page+" of "+total+"…"))}));
    await api.openToolPreview(outcome.bytes,{title:"Redacted image-only copy",startPage:outcome.ctx.index,filename:stem(outcome.ctx)+"-redacted.pdf",
      details:["Page "+(outcome.ctx.index+1)+" has a pixel mask. Original PDF objects were discarded.","Review every page for visible copies of the sensitive material."]});
  });

  const office=section("Office conversion","Import editable text, cached spreadsheet values, or slide text. Images, formulas, animation, tables, and exact Office formatting do not carry over.");
  const source=field(office,"DOCX, XLSX, or PPTX","officeSource","file");
  source.accept=".docx,.xlsx,.pptx";
  button(office,"importOffice","Preview Office to PDF",async()=>{
    const file=source.files[0];
    if(!file || file.size>50*1024*1024)throw Error("Choose a DOCX, XLSX, or PPTX up to 50 MiB.");
    const ext=file.name.split(".").at(-1).toLowerCase();
    const text=await officeText(new Uint8Array(await file.arrayBuffer()),ext);
    const converted=await textPdf(text);
    await api.openToolPreview(converted.bytes,{title:"Office text preview",filename:file.name.replace(/\.[^.]+$/,".pdf"),startPage:0,
      details:["Text-based conversion. Review rows, paragraph breaks and pagination.",...(converted.substitutions?[converted.substitutions+" unsupported character(s) were replaced with '?'."]:[])]});
  });
  button(office,"exportWord","Preview PDF to Word",async()=>{
    const {ctx,text}=await working(async(doc,ctx)=>({ctx,text:await pageText(doc)}));
    if(!text.some(lines=>lines.length))throw Error("No selectable text. Run OCR before Word export.");
    const preview=await textPdf(text);
    await api.openToolPreview(preview.bytes,{title:"Word content preview",filename:stem(ctx)+".docx",startPage:0,
      details:["This preview shows the exported text. Word will paginate it using its own layout."],
      exportFile:{extension:".docx",blob:makeWord(text)}});
  });

  const geometry=section("Crop, resize & extract","Changes apply to the selected page. Crop hides material outside the page boundary; use redaction to remove it.");
  const dims=append(geometry,"div");dims.className="pair";
  const width=field(dims,"Width (pt)","pageWidth","number","612"),height=field(dims,"Height (pt)","pageHeight","number","792");
  const crop=append(geometry,"div");crop.className="pair";
  const margins=["Left","Top","Right","Bottom"].map((title,i)=>field(crop,title+" margin (pt)","crop-"+i,"number","0"));
  async function changePdf(title,edit){
    const ctx=await api.getPageContext();
    const doc=await PDFDocument.load(await api.editedBytes(),{updateMetadata:false});
    const page=doc.getPage(ctx.index);
    await edit(doc,page,ctx);
    await api.openToolPreview(await doc.save(),{title,startPage:ctx.index});
  }
  button(geometry,"runResize","Preview resize",()=>changePdf("Resized page",(doc,page)=>{
    const [w,h]=values([width,height]);
    if(![w,h].every(v=>v>=36&&v<=14400)||page.getRotation().angle)throw Error("Enter dimensions from 36 to 14,400 pt and rotate the page upright.");
    const size=page.getSize();page.scale(w/size.width,h/size.height);
  }));
  button(geometry,"runCrop","Preview crop",()=>changePdf("Cropped page",(doc,page)=>{
    const [l,t,r,b]=values(margins), box=page.getCropBox();
    if(![l,t,r,b].every(v=>v>=0)||l+r>=box.width||t+b>=box.height||page.getRotation().angle)
      throw Error("Leave a visible area and rotate the page upright before cropping.");
    page.setCropBox(box.x+l,box.y+b,box.width-l-r,box.height-t-b);
  }));
  button(geometry,"runExtract","Preview extracted page",async()=>{
    const ctx=await api.getPageContext(), source=await PDFDocument.load(await api.editedBytes()), output=await PDFDocument.create();
    output.addPage((await output.copyPages(source,[ctx.index]))[0]);
    await api.openToolPreview(await output.save(),{title:"Extracted page",startPage:0,filename:stem(ctx)+"-page-"+(ctx.index+1)+".pdf"});
  });

  const marks=section("Page marks & form fields","Add page numbers, a header, footer, or watermark. Create a fillable text field on the selected page.");
  const kind=append(append(marks,"label","Mark type"),"select");
  kind.id="stampMode";
  for(const [id,label] of [["number","Page numbers"],["header","Header"],["footer","Footer"],["watermark","Watermark"]])kind.add(new Option(label,id));
  const stamp=field(marks,"Mark text","stampText");
  button(marks,"runStamp","Preview page marks",()=>changePdf("Page marks",(async doc=>{
    const font=await doc.embedFont(StandardFonts.Helvetica);
    if(kind.value!=="number"&&!stamp.value.trim())throw Error("Enter text for this mark.");
    for(const [i,p] of doc.getPages().entries()){
      if(p.getRotation().angle)throw Error("Rotate pages upright before adding marks.");
      const box=p.getCropBox(), text=kind.value==="number"?String(i+1):stamp.value.trim();
      const size=Math.min(kind.value==="watermark"?26:11,(box.width-36)/font.widthOfTextAtSize(text,1));
      if(!(size>=4))throw Error("The mark is too long for a page.");
      const y=kind.value==="header"?box.height-25:kind.value==="watermark"?box.height/2:14;
      p.drawText(text,{x:box.x+18,y:box.y+y,font,size,opacity:kind.value==="watermark"?.28:1,color:rgb(.24,.2,.32)});
    }
  })));
  const name=field(marks,"Field name","fieldName"),value=field(marks,"Initial value","fieldValue");
  const fieldPosition=append(marks,"div");fieldPosition.className="pair";
  const placement=["Left","Top","Width","Height"].map((label,i)=>field(fieldPosition,label+" (pt)","field-"+i,"number",["36","72","180","25"][i]));
  button(marks,"runField","Preview fillable field",()=>changePdf("Fillable text field",async(doc,page)=>{
    const fieldName=name.value.trim();
    const [x,y,w,h]=values(placement), box=page.getCropBox();
    if(!fieldName||doc.getForm().getFieldMaybe(fieldName))throw Error("Enter a unique field name.");
    if(![x,y].every(v=>v>=0)||!(w>0&&h>0&&x+w<box.width&&y+h<box.height)||page.getRotation().angle)
      throw Error("Place the field fully inside an upright page.");
    const input=doc.getForm().createTextField(fieldName);
    input.setText(value.value);input.addToPage(page,{x:box.x+x,y:box.y+box.height-y-h,width:w,height:h});
  }));

  const extract=section("Find text & inspect","Search selectable text across pages and review basic document metadata.");
  const query=field(extract,"Search phrase (optional)","findPhrase");
  const report=append(extract,"textarea");report.rows=7;report.readOnly=true;report.id="textReport";report.setAttribute("aria-label","Text report");
  button(extract,"runMine","Find or extract text",async()=>{report.value=await working(async(doc)=>
    (await pageText(doc,query.value.trim())).map((lines,i)=>lines.length?"Page "+(i+1)+"\n"+lines.join("\n"):"").filter(Boolean).join("\n\n"));});
  button(extract,"runInspect","Inspect metadata",async()=>{report.value=await working(async(doc,ctx,data)=>{
    const {info}=await doc.getMetadata();
    return ["Pages: "+doc.numPages,"Bytes: "+data.length,...Object.entries(info).filter(([,v])=>typeof v==="string"&&v).map(([k,v])=>k+": "+v)].join("\n");
  });});
  button(extract,"saveText","Download report",async()=>{
    if(!report.value)throw Error("Generate a report first.");
    const link=document.createElement("a"),href=URL.createObjectURL(new Blob([report.value],{type:"text/plain"}));
    link.href=href;link.download="Foldroom-report.txt";link.click();setTimeout(()=>URL.revokeObjectURL(href),1000);
  });
}
