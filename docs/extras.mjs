import {installAdvanced} from "./advanced.mjs";
import {OPS} from "./vendor/pdf.mjs";
import {reflowPage,extractReflowText,compressPdf} from "./browser-layout.mjs";
const {PDFDocument}=globalThis.PDFLib;
function install(api) {
  const root=document.getElementById("extra-tools");
  if(!root || root.dataset.ready)return;
  root.dataset.ready="true";
  const element=(tag,text)=>Object.assign(document.createElement(tag),text===undefined?{}:{textContent:text});
  const section=(title,description)=>{
    const details=element("details"), head=element("summary",title);
    details.className="extra-tool";
    details.append(head,element("p",description));
    root.append(details);
    return details;
  };
  const control=(where,title,{name,value,min,max,step}={})=>{
    const label=element("label",title), input=element(name||"input");
    if(name!=="textarea"){
      input.type="number";
      Object.assign(input,{value,min,max,step});
    }
    label.append(input);
    where.append(label);
    return input;
  };
  const button=(where,id,title,action)=>{
    const node=element("button",title);node.id=id;node.type="button";
    node.onclick=api.run(async()=>{if(!await api.getPageContext())throw Error("Open a PDF first."); await action();});
    where.append(node);
  };
  // Render the current edited bytes, so subsequent tools include earlier edits.
  async function withWorkingPage(action) {
    const context=await api.getPageContext();
    const bytes=await api.editedBytes();
    const task=api.loadPdf(bytes);
    try{
      const page=await (await task.promise).getPage(context.index+1);
      return await action(bytes,page,context);
    }finally{await task.destroy();}
  }

  installAdvanced(api,root);
  const flow=section("Spacing & paragraph reflow","Rebuild the selected text-only page. Changes to spacing can carry text onto a new page. Review layout before saving.");
  const text=control(flow,"Paragraph text",{name:"textarea"});
  text.rows=6;
  text.id="reflowText";
  const settings=element("div");settings.className="pair extra-settings";flow.append(settings);
  const size=control(settings,"Font size (pt)",{value:12,min:8,max:36,step:1});
  const margin=control(settings,"Margin (pt)",{value:45,min:18,max:144,step:1});
  const line=control(settings,"Line spacing",{value:1.35,min:1,max:3,step:0.05});
  const gap=control(settings,"Paragraph gap (pt)",{value:7,min:0,max:48,step:1});
  let loadedPage;
  button(flow,"loadParagraph","Load page text",async()=>{
    await withWorkingPage(async(bytes,page,ctx)=>{
      const contents=await extractReflowText(page,OPS);
      if(!contents.trim())throw Error("This page does not contain selectable paragraph text.");
      text.value=contents;
      loadedPage=[ctx.fileName,ctx.index];
      api.status("Review the extracted paragraphs before reflowing.");
    });
  });
  button(flow,"runReflow","Preview reflow",async()=>{
    const ctx=await api.getPageContext();
    if(!loadedPage || loadedPage[0]!==ctx.fileName || loadedPage[1]!==ctx.index)
      throw Error("Load the selected page’s text first.");
    if(![size,margin,line,gap].every(input=>input.value!==""&&input.checkValidity()))
      throw Error("Enter valid spacing and size values.");
    if(!text.value.trim())throw Error("Enter paragraph text before reflowing.");
    const bytes=await api.editedBytes();
    const rebuilt=await reflowPage(bytes,ctx.index,text.value,{size:+size.value,margin:+margin.value,lineSpacing:+line.value,paragraphSpacing:+gap.value});
    await api.openToolPreview(rebuilt,{title:"Paragraph reflow",details:["Page "+(ctx.index+1)+" was rebuilt using the chosen spacing."],startPage:ctx.index});
  });

  const ocr=section("OCR · recognize text","Add an English searchable text layer to a scanned page. The first use loads the OCR engine and language data from this site.");
  button(ocr,"runOcr","Preview searchable copy",async()=>{
    const {recognizePage,addSearchableText}=await import("./browser-ocr.mjs");
    const outcome=await withWorkingPage(async(bytes,page,ctx)=>{
      const contents=await page.getTextContent();
      if(contents.items.some(item=>item.str?.trim()))throw Error("This page already has selectable text. Choose an image-only page.");
      const result=await recognizePage(page,{onProgress:(stage,progress)=>{
        api.status(stage+(Number.isFinite(progress)?" · "+Math.round(progress*100)+"%":""));
      }});
      if(!result.words.length)throw Error("OCR did not find readable words on this page.");
      const doc=await PDFDocument.load(bytes,{updateMetadata:false});
      await addSearchableText(doc,doc.getPage(ctx.index),page.getViewport({scale:1}),result);
      return {bytes:await doc.save({updateFieldAppearances:false}),page:ctx.index,count:result.words.length,text:result.text};
    });
    await api.openToolPreview(outcome.bytes,{title:"Searchable OCR copy",startPage:outcome.page,
      details:[outcome.count+" words recognized. Check the recognized text before relying on it.",outcome.text.slice(0,1000)]});
  });

  const compression=section("Compress PDF","Try a smaller PDF while keeping text selectable. The preview reports actual savings.");
  button(compression,"runCompression","Preview compression",async()=>{
    const ctx=await api.getPageContext();
    const result=await compressPdf(await api.editedBytes());
    const kb=value=>new Intl.NumberFormat(undefined,{maximumFractionDigits:1}).format(value/1024)+" KiB";
    await api.openToolPreview(result.bytes,{title:"Compression preview",startPage:ctx.index,
      details:[kb(result.originalSize)+" to "+kb(result.compressedSize)+
        (result.compressedSize>=result.originalSize ? ". No size reduction found." : ".")]});
  });
}
if(globalThis.foldroomTools)install(globalThis.foldroomTools);
else window.addEventListener("foldroomtools",event=>install(event.detail),{once:true});
