import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
globalThis.PDFLib=require("./docs/vendor/pdf-lib.min.js");
const {PDFDocument, PDFName, decodePDFRawStream, StandardFonts}=globalThis.PDFLib;
const {extractReflowText, reflowPage, compressPdf}=await import("./docs/browser-layout.mjs");

function streamText(doc,page) {
  const contents=page.node.Contents();
  assert.ok(contents,"The page must contain selectable text instructions.");
  return contents.asArray().map(ref=>new TextDecoder().decode(decodePDFRawStream(doc.context.lookup(ref)).decode())).join("\n");
}
function visibleText(doc,page) {
  return [...streamText(doc,page).matchAll(/<([\dA-F]+)>\s*Tj/gi)].map(match=>Buffer.from(match[1],"hex").toString()).join(" ");
}

const source=await PDFDocument.create();
const font=await source.embedFont(StandardFonts.Helvetica);
source.addPage([300,320]).drawText("Before the edit",{x:20,y:245,size:12,font});
source.addPage([300,320]).drawText("Untouched third-party page",{x:20,y:270,size:12,font});
const base=await source.save();
const draft=("A paragraph about selectable words and spacing across several lines. ").repeat(80)+"\n\nFinal paragraph.";
const result=await PDFDocument.load(await reflowPage(base,0,draft,{size:16,lineSpacing:1.5,paragraphSpacing:14,margin:25}));
assert.ok(result.getPageCount()>3,"Long text must overflow onto new pages.");
assert.ok(visibleText(result,result.getPage(0)).includes("A paragraph about selectable words"));
const last=result.getPageCount()-1;
assert.match(visibleText(result,result.getPage(last-1)),/Final paragraph\./);
assert.equal(visibleText(result,result.getPage(last)),"Untouched third-party page");
assert.doesNotMatch(visibleText(result,result.getPage(0)),/Before the edit/);
assert.equal(String(result.getPage(0).ref),String((await PDFDocument.load(base)).getPage(0).ref),
  "Page references must stay stable where replacements happen.");
await assert.rejects(reflowPage(base,0,"word",{margin:150}),/between 18 and 144/);
await assert.rejects(reflowPage(base,1,"🌱"),/characters/);
await assert.rejects(reflowPage(base,0,"x".repeat(170)),/wider than the text area/);

const rawDoc=await PDFDocument.create();
const content=rawDoc.context.stream("BT /Helv 12 Tf 20 40 Td (Selectable unchanged) Tj ET\n"+"% repetitive content\n".repeat(3500));
const rawPage=rawDoc.addPage([300,320]);
rawPage.node.set(PDFName.of("Contents"),rawDoc.context.obj([rawDoc.context.register(content)]));
const uncompressed=await rawDoc.save({useObjectStreams:false});
const packed=await compressPdf(uncompressed);
assert.ok(packed.compressedSize<packed.originalSize/2,"Unfiltered repetitive streams must compress.");
const compact=await PDFDocument.load(packed.bytes);
assert.ok(streamText(compact,compact.getPage(0)).includes("(Selectable unchanged) Tj"));
assert.equal(streamText(compact,compact.getPage(0)),new TextDecoder().decode(content.getContents()));
const alreadyCompressed=await compressPdf(packed.bytes);
assert.ok(alreadyCompressed.compressedSize<=packed.compressedSize,"Compression must never grow files.");

const extracted=await extractReflowText({
  rotate:0,
  getTextContent:async()=>({items:[
    {str:"First line",transform:[12,0,0,12,30,260],height:12},
    {str:"continues below",transform:[12,0,0,12,30,247],height:12},
    {str:"New paragraph",transform:[12,0,0,12,30,220],height:12},
  ]}),
});
assert.equal(extracted,"First line continues below\n\nNew paragraph");
await assert.rejects(extractReflowText({rotate:0,getAnnotations:async()=>[{}]}),/without annotations/);
await assert.rejects(extractReflowText({rotate:0,getOperatorList:async()=>({fnArray:[44]})},{paintImageXObject:44}),/includes graphics/);
console.log("Browser layout and lossless compression checks passed.");
