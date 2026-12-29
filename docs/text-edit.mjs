/* Conservative PDF text-run editing. Unsupported instructions stay untouched. */
const {PDFName, PDFDict, PDFArray, PDFNumber, PDFRawStream, PDFDocument, decodePDFRawStream} = globalThis.PDFLib;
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
const number = object => object instanceof PDFNumber ? object.asNumber() : undefined;

function unicodeMap(font, size) {
  const stream=font.lookupMaybe(name("ToUnicode"),PDFRawStream);
  if(!stream)return null;
  const text=bytesToString(decodePDFRawStream(stream).decode()).replace(/%[^\r\n]*/g,"");
  const table=new Map();
  function add(code, hex) {
    if(code >= 256**size || hex.length!==4)return;
    const char=String.fromCharCode(parseInt(hex,16));
    if(!/[\ud800-\udfff]/.test(char))table.set(code,char);
  }
  for(const match of text.matchAll(/beginbfchar\b([\s\S]*?)endbfchar/g)){
    for(const row of match[1].matchAll(/<([a-fA-F0-9]+)>\s*<([a-fA-F0-9]+)>/g))
      if(row[1].length===size*2)add(parseInt(row[1],16),row[2]);
  }
  for(const match of text.matchAll(/beginbfrange\b([\s\S]*?)endbfrange/g)){
    for(const row of match[1].matchAll(/<([a-fA-F0-9]+)>\s*<([a-fA-F0-9]+)>\s*(?:<([a-fA-F0-9]+)>|\[([^\]]*)\])/g)){
      const start=parseInt(row[1],16), end=parseInt(row[2],16);
      if(row[1].length!==size*2||row[2].length!==size*2||end-start>65535)continue;
      if(row[3]?.length===4){
        for(let code=start;code<=end;code++)add(code,(parseInt(row[3],16)+code-start).toString(16).padStart(4,"0"));
      }else if(row[4]){
        let code=start;
        for(const value of row[4].matchAll(/<([a-fA-F0-9]+)>/g))if(code<=end)add(code++,value[1]);
      }
    }
  }
  return table.size ? table : null;
}

function fontSpec(page, key) {
  const resources=page.node.Resources();
  const resource=resources?.lookupMaybe(name("Font"),PDFDict)?.lookupMaybe(name(key.slice(1)),PDFDict);
  if(!resource)return;
  const subtype=resource.get(name("Subtype"))?.toString();
  const encoding=resource.get(name("Encoding"))?.toString();
  const base=resource.get(name("BaseFont"))?.toString().slice(1) || "Embedded";
  const named=["/StandardEncoding","/WinAnsiEncoding","/MacRomanEncoding"].includes(encoding);
  if(subtype==="/Type1" && standard.has(base) && (!encoding||named)
      && !["Widths","FontDescriptor","ToUnicode"].some(k=>resource.has(name(k))))
    return {base,size:1,standard:true,decode:code=>code>=32&&code<=126?String.fromCharCode(code):undefined};

  const composite=subtype==="/Type0"&&encoding==="/Identity-H";
  if(!composite && subtype!=="/TrueType" && subtype!=="/Type1")return;
  const size=composite?2:1;
  const table=unicodeMap(resource,size);
  if(!table && !(size===1&&named))return;
  const map=table||new Map(Array.from({length:95},(_,i)=>[i+32,String.fromCharCode(i+32)]));
  const encode=new Map();
  const ambiguous=new Set();
  for(const [code,char] of map){
    if(encode.has(char))ambiguous.add(char);
    encode.set(char,code);
  }
  for(const char of ambiguous)encode.delete(char);
  const widths=new Map();
  let fallback;
  if(composite){
    const cid=resource.lookup(name("DescendantFonts"),PDFArray).lookup(0,PDFDict);
    fallback=number(cid.get(name("DW")))??1000;
    const array=cid.lookupMaybe(name("W"),PDFArray);
    for(let i=0;array&&i<array.size();){
      const first=number(array.lookup(i++)), next=array.lookup(i++);
      if(!Number.isInteger(first))return;
      if(next instanceof PDFArray){
        for(let j=0;j<next.size();j++)widths.set(first+j,number(next.lookup(j)));
      }else{
        const end=number(next), width=number(array.lookup(i++));
        if(!Number.isInteger(end)||end-first>65535||width===undefined)return;
        for(let code=first;code<=end;code++)widths.set(code,width);
      }
    }
  }else{
    const first=number(resource.get(name("FirstChar")));
    const array=resource.lookupMaybe(name("Widths"),PDFArray);
    if(!Number.isInteger(first)||!array)return;
    for(let i=0;i<array.size();i++)widths.set(first+i,number(array.lookup(i)));
  }
  return {base,size,decode:code=>map.get(code),encode:char=>encode.get(char),width:code=>widths.get(code)??fallback};
}

function buildRun(tokens,i,stream,spec,spacing) {
  const op=tokens[i];
  let start=i-1, operands=[tokens[start]];
  if(op.part==="TJ" && tokens[i-1]?.part==="]"){
    start=i-2;
    while(start>=0 && tokens[start].part!=="[" && (tokens[start].value!==undefined || /^[-+]?\d*\.?\d+$/.test(tokens[start].part)))start--;
    if(tokens[start]?.part!=="[")return;
    operands=tokens.slice(start+1,i-1);
  }else if(op.part!=="Tj"||tokens[start]?.value===undefined)return;
  const glyphs=[], gaps=new Map();
  let line="";
  for(const token of operands){
    if(token.value===undefined){
      const pos=glyphs.length;
      gaps.set(pos,(gaps.get(pos)||0)+Number(token.part));
      continue;
    }
    if(token.value.length%spec.size)return;
    for(let k=0;k<token.value.length;k+=spec.size){
      const code=spec.size===1?token.value.charCodeAt(k):(token.value.charCodeAt(k)<<8)|token.value.charCodeAt(k+1);
      const char=spec.decode(code);
      if(!char||char.length!==1||(!spec.standard&&!Number.isFinite(spec.width(code))))return;
      line+=char;
      glyphs.push(code);
    }
  }
  if(line)return {stream,start:tokens[start].start,end:op.end,line,font:spec.base,spec,glyphs,gaps,spacing};
}

const identity = [1,0,0,1,0,0];
function product(a,b) {
  return [a[0]*b[0]+a[2]*b[1], a[1]*b[0]+a[3]*b[1],
    a[0]*b[2]+a[2]*b[3], a[1]*b[2]+a[3]*b[3],
    a[0]*b[4]+a[2]*b[5]+a[4], a[1]*b[4]+a[3]*b[5]+a[5]];
}
function operandsAt(tokens,i,count){
  if(i<count)return null;
  const values=tokens.slice(i-count,i).map(t=>t.value===undefined ? Number(t.part) : NaN);
  return values.every(Number.isFinite) ? values : null;
}

export function editableRuns(page) {
  try {
    const streams=getStreams(page).map(stream=>stream instanceof PDFRawStream
      ? tokenize(bytesToString(decodePDFRawStream(stream).decode())) : null);
    if(streams.some(tokens=>!tokens || tokens.some(t=>t.part==="/ActualText")))return [];
    if(page.node.Resources()?.has(name("Properties")))return [];
    const cache=new Map();
    const spacing=streams.some(tokens=>tokens.some(t=>t.part==="Tc"||t.part==='"'));
    let state={ctm:identity,tracking:0,wordGap:0,scale:1,rise:0,mode:0};
    const stack=[];
    let font, size, tm, lineMatrix, shown=false;
    return streams.flatMap((tokens,stream)=>{
      const runs=[];
      for(let i=0;i<tokens.length;i++){
        const op=tokens[i];
        if(op.value!==undefined)continue;
        if(op.part==="q"){stack.push({...state});font=undefined;}
        else if(op.part==="Q"){state=stack.pop()||state;font=undefined;}
        else if(op.part==="cm"){
          const matrix=operandsAt(tokens,i,6);
          if(matrix)state.ctm=product(state.ctm,matrix);
        }else if(op.part==="BT"){font=undefined;tm=lineMatrix=identity;shown=false;}
        else if(op.part==="ET"){font=undefined;tm=lineMatrix=undefined;}
        else if(op.part==="gs"){font=undefined;tm=undefined;}
        else if(op.part==="Tm"){
          tm=lineMatrix=operandsAt(tokens,i,6);
          shown=false;
        }else if(op.part==="Td"||op.part==="TD"){
          const offset=operandsAt(tokens,i,2);
          tm=lineMatrix=offset&&lineMatrix ? product(lineMatrix,[1,0,0,1,...offset]) : undefined;
          shown=false;
        }else if(op.part==="T*"){tm=lineMatrix=undefined;}
        else if(op.part==="Tc"||op.part==="Tw"||op.part==="Tz"||op.part==="Ts"||op.part==="Tr"){
          const [value]=operandsAt(tokens,i,1)||[];
          if(value!==undefined){
            if(op.part==="Tc")state.tracking=value;
            if(op.part==="Tw")state.wordGap=value;
            if(op.part==="Tz")state.scale=value/100;
            if(op.part==="Ts")state.rise=value;
            if(op.part==="Tr")state.mode=value;
          }
        }else if(op.part==="Tf"){
          const key=tokens[i-2]?.part||"";
          if(!cache.has(key))cache.set(key,fontSpec(page,key));
          font=cache.get(key);
          [size]=operandsAt(tokens,i,1)||[];
        }else if(op.part==="Tj"||op.part==="TJ"||op.part==="'"||op.part==='"'){
          const run=font && [0,1,2].includes(state.mode) && buildRun(tokens,i,stream,font,spacing);
          if(run){
            if(tm && !shown && size>0 && state.scale>0){
              run.position={matrix:product(state.ctm,tm),size,tracking:state.tracking,wordGap:state.wordGap,scale:state.scale,rise:state.rise};
            }
            runs.push(run);
          }
          shown=true;
        }
      }
      return runs;
    });
  }catch{return [];}
}

export async function geometry(run) {
  const widths=run.spec.standard ? await metrics(run.font) : null;
  const unit=code=>widths ? widths.widthOfTextAtSize(String.fromCharCode(code),1)*1000 : run.spec.width(code);
  const advance=(start,end)=>run.glyphs.slice(start,end).reduce((sum,code,i)=>
    sum+unit(code)-(i>0 ? (run.gaps.get(start+i)||0) : 0),0);
  return {unit,advance};
}

export async function correctionParts(run, at, old, newWord) {
  const {unit,advance}=await geometry(run);
  const codes=Array.from(newWord,char=>run.spec.standard ? char.charCodeAt(0) : run.spec.encode(char));
  if(codes.some(code=>code===undefined || !Number.isFinite(unit(code))))
    throw Error("This embedded font does not contain every letter in the replacement.");
  if(run.spacing && codes.length!==old.length)
    throw Error("This text uses custom letter spacing. Choose a replacement with the same number of letters.");
  const same=codes.length===old.length;
  const newAdvance=codes.reduce((sum,code,i)=>sum+unit(code)-(same&&i>0?(run.gaps.get(at+i)||0):0),0);
  const delta=advance(at,at+old.length)-newAdvance;
  if(delta<-.000001)throw Error("This word is too wide for the original space at the same font size.");
  return {codes,same,delta};
}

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
    const split=[];
    let cursor=0, chunk=[];
    const pushGap=gap=>{
      if(!gap)return;
      if(chunk.length){split.push("<"+chunk.map(code=>code.toString(16).padStart(run.spec.size*2,"0")).join("")+">");chunk=[];}
      split.push(String(Number(gap.toFixed(6))));
    };
    const copyTo=end=>{
      while(cursor<end){pushGap(run.gaps.get(cursor));chunk.push(run.glyphs[cursor++]);}
    };
    for(const {at,old,newWord} of words.sort((a,b)=>a.at-b.at)){
      copyTo(at);
      const {codes,same,delta}=await correctionParts(run,at,old,newWord);
      pushGap(run.gaps.get(at));
      for(let i=0;i<codes.length;i++){
        if(same && i)pushGap(run.gaps.get(at+i));
        chunk.push(codes[i]);
      }
      if(delta>0.000001)pushGap(-delta);
      cursor=at+old.length;
    }
    copyTo(run.glyphs.length);
    pushGap(run.gaps.get(cursor));
    if(chunk.length)split.push("<"+chunk.map(code=>code.toString(16).padStart(run.spec.size*2,"0")).join("")+">");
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
