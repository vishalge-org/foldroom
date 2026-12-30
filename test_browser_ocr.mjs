// Serve docs/ over HTTP and run: node test_browser_ocr.mjs <url>.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const url = new URL(process.argv[2]);
assert.ok(["127.0.0.1","vishalge-org.github.io"].includes(url.hostname));
const folder = await mkdtemp(path.join(tmpdir(), "pdf-browser-"));
const edge = process.env.EDGE_BINARY || path.join(process.env["ProgramFiles(x86)"],
  "Microsoft", "Edge", "Application", "msedge.exe");
const child = spawn(edge, ["--headless", "--disable-gpu", "--no-first-run",
  "--remote-debugging-port=0", "--user-data-dir=" + folder, url.href],
  {windowsHide:true, stdio:"ignore"});
let socket;
async function until(read) {
  for (let i=0; i<300; i++) {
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
  const receive=socket.onmessage;
  socket.onmessage=event=>{
    const message=JSON.parse(event.data);
    if(message.method==="Network.requestWillBeSent" && /^https?:/.test(message.params.request.url))
      requests.push(message.params.request);
    receive(event);
  };
  await until(()=>evaluate("!!window.PDFLib"));
  const result=await evaluate(`(async()=>{
    const [{recognizePage,addSearchableText}, pdfjs]=await Promise.all([
      import("./browser-ocr.mjs"),import("./vendor/pdf.mjs")
    ]);
    pdfjs.GlobalWorkerOptions.workerSrc=new URL("./vendor/pdf.worker.mjs",location.href).href;
    const image=document.createElement("canvas");
    image.width=1100;image.height=405;
    const drawing=image.getContext("2d");
    drawing.fillStyle="white";drawing.fillRect(0,0,image.width,image.height);
    drawing.fillStyle="black";drawing.font="bold 58px Arial";
    drawing.fillText("FOLDROOM SEARCHABLE SCAN",45,90);
    drawing.font="42px Arial";
    drawing.fillText("English OCR keeps the original scan.",45,190);
    drawing.fillText("Find the key phrase ORCHARD MAP.",45,275);
    const original=await PDFLib.PDFDocument.create();
    const page=original.addPage([550,202.5]);
    const picture=await original.embedPng(image.toDataURL());
    page.drawImage(picture,{x:0,y:0,width:550,height:202.5});
    const originalBytes=await original.save();
    window.foldroomOcrFixture=originalBytes;
    const base=await pdfjs.getDocument({data:originalBytes.slice(),useWasm:false}).promise;
    const sourcePage=await base.getPage(1);
    const viewport=sourcePage.getViewport({scale:1});
    const progress=[];
    const found=await recognizePage(sourcePage,{onProgress:status=>progress.push(status)});
    const output=await PDFLib.PDFDocument.load(originalBytes,{updateMetadata:false});
    const count=await addSearchableText(output,output.getPage(0),viewport,found);
    const changed=await pdfjs.getDocument({data:await output.save(),useWasm:false}).promise;
    const targetPage=await changed.getPage(1);
    const before=(await sourcePage.getTextContent()).items.map(item=>item.str).join(" ");
    const searchable=(await targetPage.getTextContent()).items.map(item=>item.str).join(" ");
    const screenshots=[];
    for(const p of [sourcePage,targetPage]){
      const canvas=document.createElement("canvas");
      canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
      await p.render({canvas,canvasContext:canvas.getContext("2d"),viewport}).promise;
      screenshots.push(canvas.toDataURL());
    }
    return {before,searchable,count,found:found.text,unchanged:screenshots[0]===screenshots[1],progress:progress.length};
  })()`);
  assert.equal(result.before,"");
  assert.match(result.found,/ORCHARD MAP/i);
  assert.match(result.searchable,/ORCHARD\s+MAP/i);
  assert.ok(result.count>10 && result.progress>1);
  assert.equal(result.unchanged,true,"OCR changed the visible scan");
  await until(()=>evaluate("!!document.querySelector('#runOcr')"));
  await evaluate(`(()=>{
    const files=new DataTransfer();
    files.items.add(new File([window.foldroomOcrFixture],"Synthetic scan.pdf",{type:"application/pdf"}));
    const input=document.querySelector("#file");input.files=files.files;
    input.dispatchEvent(new Event("change"));
  })()`);
  await until(()=>evaluate("document.querySelector('#filename').textContent==='Synthetic scan.pdf' && !document.querySelector('#pages button').disabled"));
  await evaluate(`(()=>{const button=document.querySelector("#runOcr");button.closest("details").open=true;button.click();})()`);
  await until(()=>evaluate("!document.querySelector('#review').hidden && document.querySelector('#reviewChanges').textContent.includes('ORCHARD MAP')"))
    .catch(async error=>{throw Error(error.message+" | "+await evaluate("document.querySelector('#status').textContent"));});
  const exported=await evaluate(`(async()=>{
    const pdfjs=await import("./vendor/pdf.mjs");
    const data=new Uint8Array(await (await fetch(document.querySelector("#save").href)).arrayBuffer());
    const verified=await pdfjs.getDocument({data,useWasm:false}).promise;
    return (await (await verified.getPage(1)).getTextContent()).items.map(item=>item.str).join(" ");
  })()`);
  assert.match(exported,/ORCHARD\s+MAP/i);
  for(const request of requests){
    assert.equal(new URL(request.url).origin,url.origin);
    assert.equal(request.method,"GET");
    assert.ok(!request.hasPostData);
  }
  console.log("Passed real English OCR and its UI: image-only PDF gained searchable text, preview pixels stayed identical, and page made only same-origin asset GETs.");
  await command("Browser.close");
}finally{
  socket?.close();
  if(child.exitCode===null)child.kill();
  await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:250});
}
