// Optional Windows UI test. Start the web server, then pass its URL to Node.
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const url = new URL(process.argv[2]);
assert.ok(["127.0.0.1","vishalge-org.github.io"].includes(url.hostname));
const folder = await mkdtemp(path.join(tmpdir(), "pdf-browser-"));
const downloads = path.join(folder, "downloads");
await mkdir(downloads);
const edge = process.env.EDGE_BINARY || path.join(process.env["ProgramFiles(x86)"],
  "Microsoft", "Edge", "Application", "msedge.exe");
const child = spawn(edge, ["--headless", "--disable-gpu", "--no-first-run",
  "--remote-debugging-port=0", "--user-data-dir=" + folder, url.href],
  {windowsHide:true, stdio:"ignore"});
let socket;
async function until(read) {
  for (let i=0; i<150; i++) {
    try { const value = await read(); if (value) return value; } catch {}
    await sleep(100);
  }
  throw Error("Timed out waiting for " + read.toString());
}
try {
  const port = await until(async () => (await readFile(path.join(folder,"DevToolsActivePort"),"utf8")).split(/\s/)[0]);
  const page = await until(async () => (await (await fetch("http://127.0.0.1:"+port+"/json")).json())
    .find(p => p.url === url.href));
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve,reject) => { socket.onopen=resolve; socket.onerror=reject; });
  let seq=0;
  const pending=new Map();
  socket.onmessage = ({data}) => {
    const reply=JSON.parse(data);
    if (pending.has(reply.id)) { pending.get(reply.id)(reply); pending.delete(reply.id); }
  };
  async function command(method,params={}) {
    const id=++seq;
    const result=new Promise(resolve => pending.set(id,resolve));
    socket.send(JSON.stringify({id,method,params}));
    const reply=await result;
    assert.ok(!reply.error,JSON.stringify(reply.error));
    return reply.result;
  }
  async function evaluate(expression) {
    const reply=await command("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});
    assert.ok(!reply.exceptionDetails,JSON.stringify(reply.exceptionDetails));
    return reply.result.value;
  }


  await command("Network.enable");
  const requests=[];
  const previousMessage=socket.onmessage;
  socket.onmessage = event => {
    const message=JSON.parse(event.data);
    if(message.method==="Network.requestWillBeSent" && /^https?:/.test(message.params.request.url))
      requests.push(message.params.request);
    previousMessage(event);
  };

  const click=id=>evaluate("document.getElementById("+JSON.stringify(id)+").click()");
  const set=(id,value)=>evaluate(`document.getElementById(${JSON.stringify(id)}).value=${JSON.stringify(value)}`);
  const pick=async(id,file)=>{
    const {root}=await command("DOM.getDocument");
    const {nodeId}=await command("DOM.querySelector",{nodeId:root.nodeId,selector:"#"+id});
    await command("DOM.setFileInputFiles",{nodeId,files:[file]});
  };
  const sample=name=>fileURLToPath(new URL("./samples/"+name,import.meta.url));
  const opened=name=>until(()=>evaluate("document.querySelector('#filename').textContent==="+JSON.stringify(name)+" && !document.querySelector('#pages button').disabled"));
  const review=()=>until(()=>evaluate("!document.querySelector('#review').hidden && document.querySelector('#save').hasAttribute('href')"))
    .catch(async error=>{throw Error(error.message+" | "+await evaluate("document.querySelector('#status').textContent"));});
  const pdfInfo=()=>evaluate(`(async()=>{const data=new Uint8Array(await (await fetch(document.querySelector("#save").href)).arrayBuffer());
    const task=foldroomTools.loadPdf(data);try{const pdf=await task.promise;const strings=[];
    for(let n=1;n<=pdf.numPages;n++) strings.push((await (await pdf.getPage(n)).getTextContent()).items.map(i=>i.str).join(" "));
    const page=await pdf.getPage(1);return {count:pdf.numPages,strings, width:page.getViewport({scale:1}).width, fields:(await page.getAnnotations()).map(a=>a.fieldName),attachments:await pdf.getAttachments(), title:(await pdf.getMetadata()).info.Title};}finally{await task.destroy();}})()`);
  const {zipParts}=await import("./docs/page-tools.mjs");
  const {archiveEntries}=await import("./docs/office.mjs");
  const encoder=new TextEncoder(), decoder=new TextDecoder();
  const {writeFile}=await import("node:fs/promises");
  async function zipFile(name,parts){
    const file=path.join(folder,name);
    const blob=zipParts(Object.entries(parts).map(([filename,data])=>({filename,bytes:typeof data==="string"?encoder.encode(data):data})));
    await writeFile(file,new Uint8Array(await blob.arrayBuffer()));return file;
  }
  const word=await zipFile("practice.docx",{"word/document.xml":"<w:document xmlns:w='http://schemas.openxmlformats.org/wordprocessingml/2006/main'><w:p><w:r><w:t>Local Word conversion</w:t></w:r></w:p></w:document>"});
  const relation="http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const sheet=await zipFile("practice.xlsx",{"xl/workbook.xml":"<workbook xmlns:r='"+relation+"'><sheet name='Grades' r:id='one'/></workbook>",
    "xl/_rels/workbook.xml.rels":"<Relationships><Relationship Id='one' Target='worksheets/sheet1.xml'/></Relationships>",
    "xl/worksheets/sheet1.xml":"<worksheet><row><c t='inlineStr'><is><t>Local spreadsheet</t></is></c><c><v>98</v></c></row></worksheet>"});
  const slide=await zipFile("practice.pptx",{"ppt/presentation.xml":"<p:presentation xmlns:p='http://schemas.openxmlformats.org/presentationml/2006/main' xmlns:r='"+relation+"'><p:sldId r:id='one'/></p:presentation>",
    "ppt/_rels/presentation.xml.rels":"<Relationships><Relationship Id='one' Target='slides/slide1.xml'/></Relationships>",
    "ppt/slides/slide1.xml":"<p:sld xmlns:p='http://schemas.openxmlformats.org/presentationml/2006/main'><a:p xmlns:a='http://schemas.openxmlformats.org/drawingml/2006/main'><a:t>Local presentation</a:t></a:p></p:sld>"});
  await until(()=>evaluate("!!document.querySelector('#importOffice')"));
  for(const [file,expected] of [[word,"Local Word conversion"],[sheet,"Local spreadsheet"],[slide,"Local presentation"]]){
    await pick("officeSource",file);await click("importOffice");await review();
    assert.match((await pdfInfo()).strings[0],new RegExp(expected));
    await click("back");
  }
  const packed=await zipFile("practice.zip",{"nested/demo.pdf":new Uint8Array(await readFile(sample("typo.pdf")))});
  await pick("file",packed);await opened("demo.pdf");
  await command("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:downloads});
  await click("exportWord");await review();
  const wordName=await evaluate("document.querySelector('#save').download");
  assert.match(wordName,/\.docx$/);
  await click("save");
  const savedWord=await until(()=>readFile(path.join(downloads,wordName)));
  assert.match(decoder.decode(await archiveEntries(savedWord).get("word/document.xml")()),/Skills: Pyhton and SQL/);
  await click("back");await opened("demo.pdf");
  await click("runMine");
  await until(()=>evaluate("document.querySelector('#textReport').value.includes('Pyhton')"));
  await click("runInspect");
  await until(()=>evaluate("document.querySelector('#textReport').value.includes('Pages: 1')"));
  for(const id of ["runResize","runCrop","runExtract","runStamp","runField"]){
    if(id==="runField")await set("fieldName","Student");
    if(id==="runResize")await set("pageWidth","500");
    if(id==="runCrop")await set("crop-0","32");
    await click(id);await review();
    const result=await pdfInfo();assert.equal(result.count,1);
    if(id==="runResize")assert.equal(result.width,500);
    if(id==="runCrop")assert.equal(result.width,580);
    if(id==="runField")assert.ok(result.fields.includes("Student"));
    await click("back");await opened("demo.pdf");
  }
  const {PDFDocument,StandardFonts}=(await import("./docs/vendor/pdf-lib.min.js")).default;
  const secret=await PDFDocument.create();
  secret.setTitle("Confidential metadata fixture");
  const secretPage=secret.addPage([612,792]);
  secretPage.drawText("MASK THIS FIXTURE",{x:95,y:695,size:20,font:await secret.embedFont(StandardFonts.Helvetica)});
  await secret.attach(encoder.encode("Confidential attachment fixture"),"private.txt");
  const privatePath=path.join(folder,"redaction-fixture.pdf");
  await writeFile(privatePath,await secret.save());
  await pick("file",privatePath);await opened("redaction-fixture.pdf");
  await set("redact-0","10");await set("redact-1","6");await set("redact-2","65");await set("redact-3","18");
  await click("runRedact");await review();
  const sanitized=await pdfInfo();
  assert.equal(sanitized.strings[0],"");
  assert.equal(sanitized.attachments,null);
  assert.equal(sanitized.title,undefined);
  assert.ok(await evaluate(`(()=>{const c=document.querySelector("canvas"), p=c.getContext("2d").getImageData(Math.floor(c.width*.3),Math.floor(c.height*.12),1,1).data;return p.slice(0,3).every(v=>v<12);})()`));
  const redacted=await evaluate("fetch(document.querySelector('#save').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
  const outputName=await evaluate("document.querySelector('#save').download");
  await click("save");
  assert.deepEqual(await until(()=>readFile(path.join(downloads,outputName))),Buffer.from(redacted));
  await click("autosave");await click("continueEditing");await opened("redaction-fixture-redacted.pdf");
  await until(()=>evaluate("!document.querySelector('#restoreDraft').disabled"));
  await click("undo");await opened("redaction-fixture.pdf");
  await click("redo");await opened("redaction-fixture-redacted.pdf");
  await command("Page.reload");
  await until(()=>evaluate("document.querySelector('#restoreDraft') && !document.querySelector('#restoreDraft').disabled"));
  await click("restoreDraft");await opened("redaction-fixture-redacted.pdf");
  await click("clearDraft");await until(()=>evaluate("document.querySelector('#restoreDraft').disabled"));
  assert.ok(requests.every(r=>r.method==="GET" && new URL(r.url).origin===url.origin),JSON.stringify(requests));
  await command("Browser.close");
  console.log("Passed Office previews (DOCX, XLSX, PPTX), Word download, ZIP open, crop/resize/extract, stamps, forms, search/metadata, irreversible redaction and exact download, recovery, undo/redo, and GET-only network.");
} finally {
  socket?.close();
  if (child.exitCode === null) child.kill();
  await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:250});
}

