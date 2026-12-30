export async function redactCopy(pdf,index,rect,onProgress=()=>{}){
  const {PDFDocument}=globalThis.PDFLib;
  if(pdf.numPages>120)throw Error("Redaction supports up to 120 pages per copy. Split the PDF first.");
  if(rect.some(v=>!Number.isFinite(v)||v<0||v>100)||rect[2]<=rect[0]||rect[3]<=rect[1])
    throw Error("Mark a rectangle entirely inside the page.");
  const clean=await PDFDocument.create({updateMetadata:false});
  const canvas=document.createElement("canvas");
  for(let i=0;i<pdf.numPages;i++){
    onProgress(i+1,pdf.numPages);
    const original=await pdf.getPage(i+1), view=original.getViewport({scale:1});
    const viewport=original.getViewport({scale:Math.min(2.7,3100/Math.max(view.width,view.height))});
    canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
    const context=canvas.getContext("2d");
    await original.render({canvasContext:context,viewport,annotationMode:0}).promise;
    if(i===index){
      const [l,t,r,b]=rect.map((v,j)=>v/100*(j%2?canvas.height:canvas.width));
      context.fillStyle="#000";
      context.fillRect(Math.floor(l)-2,Math.floor(t)-2,Math.ceil(r-l)+5,Math.ceil(b-t)+5);
    }
    const image=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.94));
    if(!image)throw Error("Could not encode the masked page.");
    const photo=await clean.embedJpg(await image.arrayBuffer());
    clean.addPage([view.width,view.height]).drawImage(photo,{x:0,y:0,width:view.width,height:view.height});
    original.cleanup();
  }
  canvas.width=canvas.height=0;
  return clean.save();
}
