const name = key => globalThis.PDFLib.PDFName.of(key);

const defaultLayout = {size:12, lineSpacing:1.35, paragraphSpacing:7, margin:45};
const bounds = {
  size:[8,36], lineSpacing:[1,3], paragraphSpacing:[0,48], margin:[18,144],
};

function settings(options) {
  const output = {...defaultLayout};
  for (const [key,[min,max]] of Object.entries(bounds)) {
    if (options[key] == null) continue;
    const value = Number(options[key]);
    if (!Number.isFinite(value) || value < min || value > max)
      throw Error("Enter "+key+" between "+min+" and "+max+".");
    output[key]=value;
  }
  return output;
}

function wrapParagraph(text,maxWidth,measure){
  const lines=[];
  let line="";
  for(const word of text.split(/\s+/u)){
    if(!word)continue;
    if(measure(word)>maxWidth)
      throw Error("A word is wider than the text area. Try a smaller font or margin.");
    const next=line ? line+" "+word : word;
    if(line && measure(next)>maxWidth){lines.push(line);line=word;}
    else line=next;
  }
  if(line)lines.push(line);
  return lines;
}

// PDF text runs have positions and line-end hints. Rebuild paragraphs only
// for readable horizontal text, using larger vertical gaps as breaks.
export async function extractReflowText(pdfjsPage, ops) {
  if (!pdfjsPage) throw Error("Open a PDF and select a text page.");
  if (pdfjsPage.rotate) throw Error("Restore the page to its upright orientation before reflowing its text.");
  if (pdfjsPage.getAnnotations && (await pdfjsPage.getAnnotations()).length)
    throw Error("Reflow supports plain text pages without annotations or links.");
  if (ops && pdfjsPage.getOperatorList) {
    const actions = (await pdfjsPage.getOperatorList()).fnArray;
    const drawing = new Set([
      ops.paintImageMaskXObject, ops.paintImageMaskXObjectGroup, ops.paintImageXObject,
      ops.paintInlineImageXObject, ops.paintInlineImageXObjectGroup,
      ops.paintImageXObjectRepeat, ops.paintImageMaskXObjectRepeat,
      ops.paintSolidColorImageMask, ops.paintFormXObjectBegin,
      ops.constructPath, ops.stroke, ops.fill, ops.eoFill, ops.fillStroke, ops.shadingFill,
    ].filter(value=>value!==undefined));
    if(actions.some(op=>drawing.has(op)))
      throw Error("This page includes graphics. Reflow supports plain text pages.");
  }

  const {items} = await pdfjsPage.getTextContent();
  const paragraphs=[];
  let paragraph=[], previous, currentBaseline, currentLineStart, paragraphStart;
  const flush=()=>{
    if(paragraph.length)paragraphs.push(paragraph.join("").replace(/\s+/g," ").trim());
    paragraph=[];
    paragraphStart=undefined;
  };
  for(const item of items){
    if(typeof item.str!=="string" || !item.str.trim())continue;
    if(item.dir==="ttb" || item.dir==="rtl" || !Array.isArray(item.transform))
      throw Error("Reflow currently supports horizontal left-to-right text.");
    const [a,b,c,d,x,y]=item.transform;
    if(Math.abs(b)>.01 || Math.abs(c)>.01 || a<0 || d<0)
      throw Error("Reflow requires upright horizontal text.");
    const size=Math.max(1,Math.abs(item.height||d||a));
    const leading=previous && Math.max(size,previous.size);
    const newLine=previous && Math.abs(y-currentBaseline)>leading*.45;
    if(newLine && (y>currentBaseline+leading || currentBaseline-y>leading*1.7 ||
                  (paragraph.length && x>paragraphStart+size*1.5 && x>currentLineStart+size*1.5)))flush();
    if(paragraphStart===undefined)paragraphStart=x;
    if(!previous || newLine){
      currentBaseline=y;
      currentLineStart=x;
    }
    const gap=previous && x-previous.end;
    if(paragraph.length && (newLine || gap>size*.16))paragraph.push(" ");
    paragraph.push(item.str);
    previous={size,end:x+(item.width||0)};
  }
  flush();
  const text=paragraphs.filter(Boolean).join("\n\n");
  if(!text)throw Error("This page has no selectable text. Run OCR first.");
  return text;
}

export async function reflowPage(bytes, pageIndex, text, options={}) {
  const {PDFDocument, StandardFonts} = globalThis.PDFLib;
  const layout=settings(options);
  const document=await PDFDocument.load(bytes,{updateMetadata:false});
  if(!Number.isInteger(pageIndex)||pageIndex<0||pageIndex>=document.getPageCount())
    throw Error("Select a page to reflow.");
  const page=document.getPage(pageIndex);
  if(page.getRotation().angle!==0 || page.node.Annots()?.size())
    throw Error("Reflow requires an upright page without annotations or links.");
  const userUnit=page.node.get(name("UserUnit"));
  if(userUnit && userUnit.asNumber?.()!==1)
    throw Error("Reflow requires a page with standard PDF units.");
  const {x,y,width,height}=page.getCropBox();
  const horizontal=width-2*layout.margin;
  const vertical=height-2*layout.margin;
  if(horizontal<5*layout.size || vertical<2*layout.size)
    throw Error("The page is too small for these margins and font size.");
  const input=text.trim();
  if(!input)throw Error("Enter text to reflow.");
  if(input.length>60000)throw Error("Reflow can handle up to 60,000 characters at once.");
  const font=await document.embedFont(StandardFonts.Helvetica);
  const measure=value=>{
    try{return font.widthOfTextAtSize(value,layout.size);}
    catch{throw Error("Some characters cannot be represented in this reflow font. Try English or other Latin-script text.");}
  };
  const paragraphs=input.split(/(?:\r?\n)[\t ]*(?:\r?\n)+/).map(p=>wrapParagraph(p,horizontal,measure));
  const lineHeight=layout.size*layout.lineSpacing;
  const room=(cursor,floor)=>Math.max(0,Math.floor((cursor-floor)/lineHeight)+1);
  const perPage=room(height-layout.margin-layout.size,layout.margin);
  if(perPage<1)throw Error("Decrease the page margins or text size.");

  // Keep the original page dictionary so existing references, e.g. outlines,
  // continue to point at the first reflowed page.
  page.node.set(name("Contents"),document.context.obj([]));
  let target=page, targetX=x, targetY=y, cursor=y+height-layout.margin-layout.size, offset=0;
  const nextPage=()=>{
    if (offset>=250) throw Error("Reflow would add too many pages. Use a shorter text or smaller spacing.");
    target=document.insertPage(pageIndex+(++offset),[width,height]);
    targetX=targetY=0;
    cursor=height-layout.margin-layout.size;
  };
  for(const lines of paragraphs){
    let start=0;
    while(start<lines.length){
      const available=room(cursor,targetY+layout.margin);
      const remaining=lines.length-start;
      if(!available || (available===1 && remaining>1 && perPage>1)){
        nextPage();
        continue;
      }
      let take=Math.min(available,remaining);
      // Avoid a single trailing line on a fresh page when the paragraph can
      // instead leave at least two lines on each side of the page break.
      if(remaining-take===1 && take>2)take--;
      for(const line of lines.slice(start,start+take)){
        target.drawText(line,{font, size:layout.size,x:targetX+layout.margin,y:cursor});
        cursor-=lineHeight;
      }
      start+=take;
    }
    cursor-=layout.paragraphSpacing;
  }
  return document.save({useObjectStreams:true, updateFieldAppearances:false});
}

export async function compressPdf(bytes) {
  const {PDFDocument, PDFRawStream, decodePDFRawStream} = globalThis.PDFLib;
  const pdf=await PDFDocument.load(bytes,{updateMetadata:false});
  for(const [ref,object] of pdf.context.enumerateIndirectObjects()){
    if(!(object instanceof PDFRawStream) || object.dict.get(name("DecodeParms")) ||
       object.dict.get(name("Type"))?.toString()==="/Metadata")continue;
    const filter=object.dict.get(name("Filter"))?.toString();
    if(filter && filter!=="/FlateDecode")continue;
    let content;
    try{content=filter ? decodePDFRawStream(object).decode() : object.getContents();}
    catch{continue;}
    const packed=pdf.context.flateStream(content);
    if(packed.getContentsSize()+24>=object.getContentsSize())continue;
    for(const [key,value] of object.dict.entries()){
      if(key!==name("Length") && key!==name("Filter"))packed.dict.set(key,value);
    }
    pdf.context.assign(ref,packed);
  }
  const candidate=await pdf.save({useObjectStreams:true,updateFieldAppearances:false});
  const result=candidate.length<bytes.length ? candidate : bytes.slice();
  return {bytes:result, originalSize:bytes.length, compressedSize:result.length};
}
