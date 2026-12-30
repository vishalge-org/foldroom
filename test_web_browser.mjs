// Optional Windows UI test. Start the web server, then pass its URL to Node.
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const url = new URL(process.argv[2]);
assert.equal(url.hostname, "127.0.0.1");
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
  for (let i=0; i<100; i++) {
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
  await until(()=>evaluate("document.querySelector('[data-word=Pyhton]') !== null"));
  const {root}=await command("DOM.getDocument");
  const {nodeId}=await command("DOM.querySelector",{nodeId:root.nodeId,selector:"#file"});
  const source=fileURLToPath(new URL("./samples/page-selection.pdf",import.meta.url));
  await command("DOM.setFileInputFiles",{nodeId,files:[source]});
  await until(()=>evaluate("document.querySelector('#page').options.length === 2"));
  await evaluate("const menu=document.querySelector('#page'); menu.value='2'; menu.dispatchEvent(new Event('change'))");
  const point=await until(()=>evaluate(`(()=>{const b=document.querySelector('[data-word="Pyhton"][data-occurrence="1"]');
    if(!b || !document.querySelector('#paper').naturalWidth)return null;
    const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`));
  await command("Input.dispatchMouseEvent",{type:"mousePressed",...point,button:"left",clickCount:1});
  await command("Input.dispatchMouseEvent",{type:"mouseReleased",...point,button:"left",clickCount:1});
  assert.equal(await evaluate("document.activeElement.id"),"replacement");
  await command("Input.insertText",{text:"Python"});
  await evaluate("document.querySelector('#preview').click()");
  await until(()=>evaluate("document.querySelector('#reviewChanges').textContent.includes('Pyhton to Python')"));
  await evaluate("document.querySelector('#outname').value='Verified desktop copy';document.querySelector('#outname').dispatchEvent(new Event('input'));");
  const href=await until(()=>evaluate("!document.querySelector('#save').hidden && document.querySelector('#save').href"));
  await command("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:downloads});
  await evaluate("document.querySelector('#save').click()");
  const saved=await until(()=>readFile(path.join(downloads,"Verified desktop copy.pdf")));
  const bytes=await evaluate("fetch("+JSON.stringify(href)+").then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
  assert.deepEqual(saved,Buffer.from(bytes));
  await evaluate("document.querySelector('#back').click()");
  assert.equal(await evaluate("document.querySelector('#save').hidden"),true);
  await evaluate("document.querySelector('[data-tool=place]').click()");
  const imageInput=await command("DOM.querySelector",{nodeId:root.nodeId,selector:"#art"});
  await command("DOM.setFileInputFiles",{nodeId:imageInput.nodeId,files:[fileURLToPath(new URL("./samples/placement.png",import.meta.url))]});
  await until(()=>evaluate("!document.querySelector('#placement').hidden"));
  for(const [selector,dx,dy] of [["#placement",30,40],["#grip",25,0]]){
    const pt=await evaluate("(()=>{const b=document.querySelector("+JSON.stringify(selector)+");b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
    await command("Input.dispatchMouseEvent",{type:"mousePressed",...pt,button:"left",clickCount:1});
    await command("Input.dispatchMouseEvent",{type:"mouseMoved",x:pt.x+dx,y:pt.y+dy,button:"left",buttons:1});
    await command("Input.dispatchMouseEvent",{type:"mouseReleased",x:pt.x+dx,y:pt.y+dy,button:"left",clickCount:1});
  }
  const geometry=await evaluate("['left','top','width'].map(k=>+document.getElementById(k).value)");
  assert.ok(geometry[0]>0 && geometry[2]>204,JSON.stringify(geometry));
  await evaluate("document.querySelector('#controls .primary').click()");
  await until(()=>evaluate("!document.querySelector('#save').hidden"));
  await evaluate("document.querySelector('#outname').value='my-copy.pdf';document.querySelector('#outname').dispatchEvent(new Event('input'));document.querySelector('#apply').click()");
  await until(()=>evaluate("document.querySelector('#filename').textContent==='my-copy.pdf' && !document.querySelector('#page').disabled"));
  await evaluate("document.querySelector('#undo').click()");
  await until(()=>evaluate("document.querySelector('#filename').textContent==='page-selection.pdf'"));
  await until(()=>evaluate("!document.querySelector('#page').disabled"));
  await evaluate("document.querySelector('#autosave').click()");
  await until(()=>evaluate("!document.querySelector('#restoreDraft').disabled"));
  await command("Page.reload");
  await until(()=>evaluate("document.querySelector('#restoreDraft') && !document.querySelector('#restoreDraft').disabled"));
  await evaluate("document.querySelector('#restoreDraft').click()");
  await until(()=>evaluate("document.querySelector('#filename').textContent==='page-selection.pdf' && !document.querySelector('#page').disabled"));
  await evaluate("document.querySelector('#autosave').click()");
  await until(()=>evaluate("document.querySelector('#restoreDraft').disabled"));
  await evaluate("document.querySelector('[data-tool=redact]').click()");
  await evaluate("document.querySelector('#phrase').value='Pyhton';document.querySelector('#controls .primary').click()");
  await until(()=>evaluate("!document.querySelector('#save').hidden && document.querySelector('#status').textContent.includes('Removed visible content')"));
  await evaluate("document.querySelector('[data-tool=office]').click()");
  await evaluate("Array.from(document.querySelectorAll('#controls button')).find(b=>b.textContent==='Preview Word export').click()");
  await until(()=>evaluate("!document.querySelector('#save').hidden && document.querySelector('#save').download.endsWith('.docx')"));
  const click = id => evaluate("document.getElementById("+JSON.stringify(id)+").click()");
  const tool = name => evaluate("document.querySelector('[data-tool="+name+"]').click()");
  const set = (id,value,event="input") => evaluate(`(()=>{const node=document.getElementById(${JSON.stringify(id)});node.value=${JSON.stringify(value)};node.dispatchEvent(new Event(${JSON.stringify(event)}));})()`);
  const displayed = () => evaluate("!document.querySelector('#save').hidden");
  const prepare = async () => {
    await evaluate("document.querySelector('#controls .primary').click()");
    await until(displayed);
  };
  const pick = async (id,filename) => {
    const {root}=await command("DOM.getDocument");
    const match=await command("DOM.querySelector",{nodeId:root.nodeId,selector:"#"+id});
    await command("DOM.setFileInputFiles",{nodeId:match.nodeId,files:[filename]});
  };
  const download = async name => {
    await set("outname",name); await click("save");
    return until(()=>readFile(path.join(downloads,name)));
  };
  await download("review.docx");
  await pick("officeFile",path.join(downloads,"review.docx"));
  await prepare();
  assert.ok(await evaluate("document.querySelector('#status').textContent.includes('converted layout')"));
  await click("back");
  await tool("pages");
  for(const op of ["reorder","rotate","crop","extract","delete","merge","split"]){
    await set("op",op,"change");
    if(op==="merge")await pick("second",source);
    if(op==="crop")await set("left","18");
    await prepare();
    assert.ok(await evaluate("document.querySelector('#view').textContent.includes('Preview') || document.querySelector('#view').textContent.includes('preview')"));
    if(op==="split"){
      await set("split","each","change");
      await prepare();
      await download("parts.zip");
    }
    await click("back");
  }
  await pick("file",path.join(downloads,"parts.zip"));
  await until(()=>evaluate("document.querySelector('#archive').options.length===2 && document.querySelector('#filename').textContent==='part-001.pdf' && document.querySelector('#view').textContent.includes('Original')"));
  await set("archive","part-002.pdf","change");
  await until(()=>evaluate("document.querySelector('#filename').textContent==='part-002.pdf' && document.querySelector('#view').textContent.includes('Original')"));
  await pick("file",fileURLToPath(new URL("./samples/typo.pdf",import.meta.url)));
  await until(()=>evaluate("document.querySelector('#filename').textContent==='typo.pdf' && document.querySelector('#view').textContent.includes('Original')"));
  await tool("resize"); await set("width","500"); await prepare(); await click("back");
  await tool("compress"); await set("target","1"); await prepare(); await click("back");
  await tool("field"); await set("value","Alice"); await prepare(); await click("back");
  await tool("stamp");
  for(const style of ["header","footer","watermark","number"]){
    await set("style",style,"change");
    if(style!=="number")await set("stampText","Audit copy");
    await prepare(); await click("back");
  }
  await tool("inspect");
  await until(()=>evaluate("document.querySelector('#report')?.textContent.includes('Document metadata')"));
  await tool("mine");
  await set("query","Pyhton");
  await evaluate("document.querySelector('#controls .primary').click()");
  await until(()=>evaluate("document.querySelector('#report')?.textContent.includes('Pyhton')"));
  await evaluate("Array.from(document.querySelectorAll('#controls button')).find(b=>b.textContent==='Download text').click()");
  assert.match((await until(()=>readFile(path.join(downloads,"typo.txt"),"utf8"))),/Pyhton/);
  await tool("reflow");
  await until(()=>evaluate("document.querySelector('#body').value.includes('Pyhton')"));
  await set("body",("Editable paragraph text across pages. ").repeat(250));
  await prepare();
  await until(()=>evaluate("document.querySelector('#previewPage').options.length>1"));
  await set("previewPage","2","change");
  await until(()=>evaluate("document.querySelector('#view').textContent==='Preview · Page 2'"));
  await click("apply");
  await until(()=>evaluate("!document.querySelector('#redo').disabled || !document.querySelector('#undo').disabled"));
  await click("undo");
  await until(()=>evaluate("!document.querySelector('#redo').disabled"));
  await click("redo");
  await until(()=>evaluate("document.querySelector('#page').options.length>1"));
  await pick("file",fileURLToPath(new URL("./samples/scan.pdf",import.meta.url)));
  await until(()=>evaluate("document.querySelector('#filename').textContent==='scan.pdf' && document.querySelector('#view').textContent.includes('Original')"));
  await tool("ocr"); await prepare();
  await set("zoom","1.5","change");
  assert.equal(await evaluate("document.querySelector('#sheet').style.getPropertyValue('--zoom')"),"150%");
  await command("Browser.close");
  console.log("Passed: full inspector and toolbar audit, PDF and ZIP downloads, Office round-trip, and draft recovery.");
} finally {
  socket?.close();
  if (child.exitCode === null) child.kill();
  await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:250});
}


