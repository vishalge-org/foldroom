/* Local Office packages are data, never HTML, and external relationships are ignored. */
import {zipParts} from "./page-tools.mjs";
const decoder=new TextDecoder();
const encoder=new TextEncoder();
const zipCap=100*1024*1024;

export function archiveEntries(bytes){
  if(bytes.length>50*1024*1024 || bytes.length<22)throw Error("Choose an unencrypted ZIP-based file up to 50 MiB.");
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const u16=i=>view.getUint16(i,true), u32=i=>view.getUint32(i,true);
  let end=bytes.length-22;
  while(end>=Math.max(0,bytes.length-65557) && !(u32(end)===0x06054b50 && end+22+u16(end+20)===bytes.length))end--;
  if(end<Math.max(0,bytes.length-65557)||u16(end+4)||u16(end+6))throw Error("Unsupported ZIP archive.");
  const total=u16(end+10), start=u32(end+16), limit=start+u32(end+12);
  if(total>2000 || limit>end)throw Error("ZIP archive is too large or invalid.");
  let cursor=start;
  const entries=new Map();
  for(let i=0;i<total;i++){
    if(cursor+46>limit||u32(cursor)!==0x02014b50)throw Error("Invalid ZIP directory.");
    const length=u16(cursor+28), extra=u16(cursor+30), comment=u16(cursor+32), local=u32(cursor+42);
    const size=u32(cursor+24), packed=u32(cursor+20), method=u16(cursor+10), flags=u16(cursor+8);
    const next=cursor+46+length+extra+comment;
    if(next>limit||local+30>start||u32(local)!==0x04034b50)throw Error("Invalid ZIP entry.");
    const name=decoder.decode(bytes.subarray(cursor+46,cursor+46+length));
    const data=local+30+u16(local+26)+u16(local+28);
    if(data+packed>start||flags&1||entries.has(name))throw Error("ZIP entry is encrypted, duplicated, or damaged.");
    entries.set(name,async()=>{
      if(size>zipCap)throw Error("ZIP entry exceeds the uncompressed size limit.");
      const chunk=bytes.subarray(data,data+packed);
      if(method===0&&chunk.length===size)return chunk;
      if(method!==8)throw Error("Unsupported ZIP compression.");
      const reader=new Blob([chunk]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      const output=new Uint8Array(size);
      let used=0;
      try{
        for(;;){
          const {value,done}=await reader.read();if(done)break;
          if(used+value.length>size)throw Error("ZIP entry exceeds its declared size.");
          output.set(value,used);used+=value.length;
        }
      }finally{await reader.cancel();}
      if(used!==size)throw Error("Invalid uncompressed ZIP entry.");
      return output;
    });
    cursor=next;
  }
  return entries;
}
function nodes(xml,tag){return Array.from(xml.getElementsByTagNameNS("*",tag));}
function words(node){return nodes(node,"t").map(el=>el.textContent).join("");}
function sortParts(a,b){return a.localeCompare(b,undefined,{numeric:true});}
const clean=text=>text.trim().replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,"");
const xmlEscape=text=>clean(text).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"})[c]);

export async function officeText(bytes,extension){
  const entries=archiveEntries(bytes);
  let loaded=0;
  const read=async name=>{
    const file=entries.get(name);
    if(!file)throw Error("Missing Office package entry: "+name);
    const data=await file();
    loaded+=data.length;
    if(loaded>24*1024*1024)throw Error("Office XML exceeds 24 MiB.");
    const source=decoder.decode(data);
    if(/<!DOCTYPE|<!ENTITY/i.test(source))throw Error("Unsupported Office XML declaration.");
    const xml=new DOMParser().parseFromString(source,"application/xml");
    if(xml.querySelector("parsererror"))throw Error("Could not read Office XML.");
    return xml;
  };
  if([...entries.keys()].some(k=>/vbaProject|activex/i.test(k)))throw Error("Choose a macro-free Office document.");
  if(extension==="docx"){
    const doc=await read("word/document.xml");
    return [nodes(doc,"p").map(words).map(clean).filter(Boolean)];
  }
  if(extension==="pptx"){
    const names=[...entries.keys()].filter(k=>/^ppt\/slides\/slide\d+\.xml$/.test(k)).sort(sortParts);
    const presentation=await read("ppt/presentation.xml"), relationships=await read("ppt/_rels/presentation.xml.rels");
    const targets=new Map(nodes(relationships,"Relationship").filter(e=>e.getAttribute("TargetMode")!=="External")
      .map(e=>[e.getAttribute("Id"),e.getAttribute("Target")?.replace(/^\/?(?:ppt\/)?/,"ppt/")]));
    const order=nodes(presentation,"sldId").map(e=>targets.get(e.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships","id")));
    const pages=[];
    for(const file of order.length?order.filter(path=>names.includes(path)):names){
      pages.push(nodes(await read(file),"p").map(words).map(clean).filter(Boolean));
    }
    return pages;
  }
  if(extension==="xlsx"){
    const workbook=await read("xl/workbook.xml"), relationships=await read("xl/_rels/workbook.xml.rels");
    const targets=new Map(nodes(relationships,"Relationship").filter(e=>e.getAttribute("TargetMode")!=="External")
      .map(e=>[e.getAttribute("Id"),e.getAttribute("Target")?.replace(/^\/?(?:xl\/)?/,"xl/")]));
    const strings=entries.has("xl/sharedStrings.xml")?nodes(await read("xl/sharedStrings.xml"),"si").map(words):[];
    const pages=[];
    for(const sheet of nodes(workbook,"sheet")){
      const file=targets.get(sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships","id"));
      if(!/^xl\/worksheets\/[a-zA-Z0-9_.-]+\.xml$/.test(file||""))continue;
      const rows=nodes(await read(file),"row").map(row=>nodes(row,"c").map(cell=>{
        const raw=nodes(cell,"v")[0]?.textContent || "";
        const type=cell.getAttribute("t");
        return type==="s" ? strings[Number(raw)]??"" : type==="inlineStr" ? words(cell) : raw;
      }).map(clean).join("  |  ")).filter(Boolean);
      pages.push([sheet.getAttribute("name")||"Worksheet",...rows]);
    }
    return pages;
  }
  throw Error("Choose DOCX, XLSX, or PPTX.");
}

export async function textPdf(sections){
  const {PDFDocument,StandardFonts}=globalThis.PDFLib;
  if(!sections.some(part=>part.some(s=>s.trim())))throw Error("No readable text in this Office file.");
  const doc=await PDFDocument.create({updateMetadata:false}), font=await doc.embedFont(StandardFonts.Helvetica);
  let substitutions=0, pages=0;
  for(const part of sections){
    let page,y;
    const next=()=>{if(++pages>300)throw Error("Office conversion exceeds 300 PDF pages.");page=doc.addPage([612,792]);y=742;};
    next();
    for(const paragraph of part){
      const valid=Array.from(paragraph,c=>{try{font.encodeText(c);return c;}catch{substitutions++;return "?";}}).join("");
      let line="";
      const emit=()=>{if(!line)return;if(y<50)next();page.drawText(line,{x:46,y,size:12,font});y-=16;line="";};
      for(const char of valid){
        if(font.widthOfTextAtSize(line+char,12)>515){
          const breakpoint=line.lastIndexOf(" ");
          if(breakpoint>0){const tail=line.slice(breakpoint+1);line=line.slice(0,breakpoint);emit();line=tail;}
          else emit();
        }
        line+=char;
      }
      emit();y-=7;
    }
  }
  return {bytes:await doc.save(),substitutions};
}

export function makeWord(sections){
  const xml=(filename,text)=>({filename,bytes:encoder.encode(text)});
  const body=sections.map((paragraphs,i)=>
    (i?'<w:p><w:r><w:br w:type="page"/></w:r></w:p>':'')+
    paragraphs.map(text=>'<w:p><w:r><w:t xml:space="preserve">'+xmlEscape(text)+'</w:t></w:r></w:p>').join("")).join("");
  return zipParts([
    xml("[Content_Types].xml",'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    xml("_rels/.rels",'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    xml("word/document.xml",'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+body+'</w:body></w:document>')
  ]);
}
