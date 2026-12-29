/* Conservative PDF text-run editing. Unsupported instructions stay untouched. */
const {PDFName, PDFDict, PDFArray, PDFRawStream, PDFDocument, decodePDFRawStream} = globalThis.PDFLib;
const name = key => PDFName.of(key);
const standard = new Set(["Helvetica","Helvetica-Bold","Helvetica-Oblique","Helvetica-BoldOblique",
  "Times-Roman","Times-Bold","Times-Italic","Times-BoldItalic","Courier","Courier-Bold","Courier-Oblique","Courier-BoldOblique"]);
const fonts = new Map();

export async function metrics(font) {
  if (!fonts.has(font)) fonts.set(font, PDFDocument.create().then(doc => doc.embedFont(font)));
  return fonts.get(font);
}

function bytesToString(bytes) {
  let text = "";
  for (let i=0;i<bytes.length;i+=16384) text += String.fromCharCode(...bytes.subarray(i,i+16384));
  return text;
}

function tokenize(text) {
  const lex = /(?:[\x00\t\n\f\r ]+|%[^\r\n]*|\(|<(?!<)[\da-fA-F\x00\t\n\f\r ]*>|<<|>>|[\[\]{}]|\/[^\x00\t\n\f\r ()<>\[\]{}\/%]*|[^\x00\t\n\f\r ()<>\[\]{}\/%]+)/y;
  const tokens=[];
  let i=0;
  while(i<text.length){
    lex.lastIndex=i;
    const part=lex.exec(text)?.[0];
    if (!part) return null;
    const start=i;
    i=lex.lastIndex;
    if(/^[\x00\t\n\f\r %]/.test(part)) continue;
    let value;
    if(part==="("){
      let depth=1;
      value="";
      while(i<text.length && depth){
        let c=text[i++];
        if(c==="\\"){
          c=text[i++];
          if(/[0-7]/.test(c||"")){
            let oct=c;
            while(oct.length<3 && /[0-7]/.test(text[i]||""))oct+=text[i++];
            value+=String.fromCharCode(parseInt(oct,8)&255);
          }else if(c==="\r"||c==="\n"){
            if(c==="\r"&&text[i]==="\n")i++;
          }else if(c!==undefined)value+=({n:"\n",r:"\r",t:"\t",b:"\b",f:"\f"})[c]??c;
        }else if(c==="("){depth++;value+=c;}
        else if(c===")"){if(--depth)value+=c;}
        else value+=c;
      }
      if(depth)return null;
    }else if(part.startsWith("<")&&part!=="<<"){
      let hex=part.slice(1,-1).replace(/\s|\0/g,"");
      if(hex.length%2)hex+="0";
      value=hex.replace(/../g,p=>String.fromCharCode(parseInt(p,16)));
    }
    if(value===undefined && part==="BI") return null;
    tokens.push({part,value,start,end:i});
  }
  return tokens;
}

function getStreams(page) {
  const entry=page.node.Contents();
  if(!entry)return [];
  return entry instanceof PDFArray ? entry.asArray().map(ref=>page.doc.context.lookup(ref)) : [entry];
}
function fontName(page, key) {
  const resources=page.node.Resources();
  const resource=resources?.lookupMaybe(name("Font"),PDFDict)?.lookupMaybe(name(key.slice(1)),PDFDict);
  if(!resource || resource.get(name("Subtype"))?.asString()!=="/Type1")return;
  if(["Widths","FontDescriptor","ToUnicode"].some(k=>resource.has(name(k))))return;
  const encoding=resource.get(name("Encoding"));
  if(encoding && !["/StandardEncoding","/WinAnsiEncoding","/MacRomanEncoding"].includes(encoding.toString()))return;
  const base=resource.get(name("BaseFont"))?.toString().slice(1);
  if(standard.has(base))return base;
}

export function editableRuns(page) {
  try {
    const streams=getStreams(page).map(stream=>stream instanceof PDFRawStream
      ? tokenize(bytesToString(decodePDFRawStream(stream).decode())) : null);
    if(streams.some(tokens=>!tokens || tokens.some(t=>t.value===undefined && ["Tc","BMC","BDC"].includes(t.part))))return [];
    return streams.flatMap((tokens,stream)=>{
      const runs=[];
      let block=null;
      for(let i=0;i<tokens.length;i++){
        const op=tokens[i];
        if(op.value!==undefined)continue;
        if(op.part==="BT")block={shows:0};
        else if(block && op.part==="ET"){
          if(block.shows===1 && block.run)runs.push(block.run);
          block=null;
        }else if(block && op.part==="Tf"){
          block.font=fontName(page,tokens[i-2]?.part||"");
        }else if(block && ["Tj","TJ","'","\""].includes(op.part)){
          block.shows++;
          const offset=op.part==="Tj" ? i-1 : i-3;
          const token=op.part==="Tj" ? tokens[i-1]
            : op.part==="TJ" && tokens[i-3]?.part==="[" && tokens[i-1]?.part==="]" ? tokens[i-2] : null;
          if(block.font && token?.value && /^[\x20-\x7e]+$/.test(token.value)){
            block.run={stream,start:tokens[offset].start,end:op.end,line:token.value,font:block.font};
          }
        }else if(block && ["gs","q","Q"].includes(op.part))block.font=null;
      }
      return runs;
    });
  }catch{return [];}
}

const hex = text => "<"+Array.from(text,c=>c.charCodeAt(0).toString(16).padStart(2,"0")).join("")+">";

export async function applyCorrections(page, corrections) {
  const streams=getStreams(page);
  const runs=editableRuns(page);
  const changes=new Map();
  for(const correction of corrections.values()){
    const {run,at,old,newWord}=correction;
    if(!runs.some(r=>r.stream===run.stream&&r.start===run.start&&r.line===run.line&&r.font===run.font))
      throw Error("The text run is no longer editable.");
    const key=run.stream+":"+run.start;
    if(!changes.has(key))changes.set(key,{run,words:[]});
    changes.get(key).words.push({at,old,newWord});
  }
  const replacements=new Map();
  for(const {run,words} of changes.values()){
    const font=await metrics(run.font);
    let split=[], cursor=0, chunk="";
    for(const {at,old,newWord} of words.sort((a,b)=>a.at-b.at)){
      chunk+=run.line.slice(cursor,at)+newWord;
      const delta=(font.widthOfTextAtSize(old,1)-font.widthOfTextAtSize(newWord,1))*1000;
      if(delta < -0.000001)throw Error("The replacement is too wide for the original space.");
      if(delta>0.000001){
        split.push(hex(chunk), String(-Number(delta.toFixed(6))));
        chunk="";
      }
      cursor=at+old.length;
    }
    chunk+=run.line.slice(cursor);
    if(chunk)split.push(hex(chunk));
    const replacement=split.length===1 ? split[0]+" Tj" : "["+split.join(" ")+"] TJ";
    if(!replacements.has(run.stream))replacements.set(run.stream,[]);
    replacements.get(run.stream).push({...run,replacement});
  }
  // Replace only modified streams, leaving shared originals untouched.
  const original=page.node.Contents();
  const refs=original instanceof PDFArray ? original.asArray() : [page.node.get(name("Contents"))];
  for(const [index,patches] of replacements){
    const bytes=decodePDFRawStream(streams[index]).decode();
    let text=bytesToString(bytes);
    for(const p of patches.sort((a,b)=>b.start-a.start))text=text.slice(0,p.start)+p.replacement+text.slice(p.end);
    const edited=Uint8Array.from(text,c=>c.charCodeAt(0));
    refs[index]=page.doc.context.register(page.doc.context.flateStream(edited));
  }
  page.node.set(name("Contents"),page.doc.context.obj(refs));
}
