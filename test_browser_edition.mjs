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

  const {PDFDocument, PDFName} = await import("./docs/vendor/pdf-lib.min.js").then(module=>module.default);
  await command("Network.enable");
  const requests=[];
  const previousMessage=socket.onmessage;
  socket.onmessage = event => {
    const message=JSON.parse(event.data);
    if(message.method==="Network.requestWillBeSent" && /^https?:/.test(message.params.request.url))
      requests.push(message.params.request);
    previousMessage(event);
  };
  const click = id => evaluate("document.getElementById("+JSON.stringify(id)+").click()");
  const set = (id,value) => evaluate(`(()=>{const node=document.getElementById(${JSON.stringify(id)});node.value=${JSON.stringify(value)};node.dispatchEvent(new Event("input"));})()`);
  const choose = async (id, name) => {
    const {root}=await command("DOM.getDocument");
    const {nodeId}=await command("DOM.querySelector",{nodeId:root.nodeId,selector:"#"+id});
    await command("DOM.setFileInputFiles",{nodeId,files:[fileURLToPath(new URL(name,import.meta.url))]});
  };
  const previewReady=()=>until(()=>evaluate("!document.querySelector('#review').hidden && !!document.querySelector('#save').href && document.querySelector('#status').textContent.includes('file you will download')"))
    .catch(async error=>{throw Error(error.message+" | "+await evaluate("JSON.stringify([document.querySelector('#status').textContent,document.querySelector('#replacementWord').value,document.querySelector('#wordForm').hidden])"));});
  const ready = count => until(()=>evaluate(`document.querySelector("#pages").children.length===${count} && !document.querySelector("#pages button").disabled`)).catch(async error=>{throw Error(error.message+" | "+await evaluate("document.querySelector('#status').textContent")+" | "+requests.map(r=>r.url).join(", "));});
  await until(()=>evaluate("!!window.PDFLib && document.querySelector('#preview').disabled"));
  await click("sample");
  await ready(1);
  assert.ok(await evaluate("document.querySelector('#preview').disabled && document.querySelector('#review').hidden"));
  const beforeOffline=requests.length;
  globalThis.PDFLib = await import("./docs/vendor/pdf-lib.min.js").then(module=>module.default);
  const {editableRuns}=await import("./docs/text-edit.mjs");
  await command("Network.emulateNetworkConditions",{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  const target=await until(()=>evaluate(`(()=>{const b=document.querySelector('[data-word="Pyhton"]');
    if(!b)return null;b.scrollIntoView({block:"center"});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`));
  await evaluate(`(()=>{const c=document.querySelector("canvas"),b=document.querySelector('[data-word="Pyhton"]'),p=c.getBoundingClientRect(),r=b.getBoundingClientRect();window.before=c.getContext("2d").getImageData(0,0,c.width,c.height);window.bounds=[(r.left-p.left)*c.width/p.width,(r.top-p.top)*c.height/p.height,(r.right-p.left)*c.width/p.width,(r.bottom-p.top)*c.height/p.height];})()`);
  await command("Input.dispatchMouseEvent",{type:"mousePressed",...target,button:"left",clickCount:1});
  await command("Input.dispatchMouseEvent",{type:"mouseReleased",...target,button:"left",clickCount:1});
  await until(()=>evaluate("document.activeElement.id==='replacementWord'"));
  await command("Input.insertText",{text:"Python"});
  await click("correctWord");
  await previewReady();
  assert.ok(await evaluate(`(()=>{const c=document.querySelector("canvas"),a=c.getContext("2d").getImageData(0,0,c.width,c.height);
    const old=window.before.data,[l,t,r,b]=window.bounds;let changes=0;
    for(let i=0;i<old.length;i+=4){if(old[i]!==a.data[i]||old[i+1]!==a.data[i+1]||old[i+2]!==a.data[i+2]){
      const x=(i/4)%c.width,y=Math.floor(i/4/c.width);
      if(x<l-5||x>r+5||y<t-5||y>b+5)return false;changes++;
    }}return changes>0;})()`),"Pixels should only change around Pyhton");
  await set("outname","Proof-copy");
  const corrected=await evaluate("fetch(document.querySelector('#save').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
  const textPage=(await PDFDocument.load(Uint8Array.from(corrected))).getPage(0);
  const line=editableRuns(textPage).find(r=>r.line==="Skills: Python and SQL");
  assert.equal(line?.font,"Helvetica");
  await command("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:downloads});
  await click("save");
  assert.deepEqual(await until(()=>readFile(path.join(downloads,"Proof-copy.pdf"))),Buffer.from(corrected));
  await click("back");
  await ready(1);
  await evaluate("document.querySelector('[data-word=Python]').click()");
  await set("replacementWord","Programming");
  await click("correctWord");
  await until(()=>evaluate("document.querySelector('#status').textContent.includes('too wide')"));
  await set("replacementWord","Go");
  await click("correctWord");
  await until(()=>evaluate("!document.querySelector('#review').hidden && document.querySelector('#status').textContent.includes('file you will download')"));
  assert.ok(await evaluate(`(()=>{const canvas=document.querySelector("canvas"),after=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
    const before=window.before.data,[l,,r,]=window.bounds;let changed=false;
    for(let i=0;i<before.length;i+=4)if(before[i]!==after[i]||before[i+1]!==after[i+1]||before[i+2]!==after[i+2]){
      const x=(i/4)%canvas.width;if(x<l-5||x>r+5)return false;changed=true;
    }return changed;})()`),"Shorter replacement must leave later text in position");
  await click("back");
  await ready(1);
  await choose("file","./samples/page-selection.pdf");
  await ready(2);
  await click("next");
  await until(()=>evaluate("document.querySelector('#pageLabel').textContent==='Page 2 of 2' && !document.querySelector('#earlier').disabled"));
  await click("earlier");
  await until(()=>evaluate("document.querySelector('#pageLabel').textContent==='Page 1 of 2' && !document.querySelector('#preview').disabled"));
  await click("rotate");
  await until(()=>evaluate("!document.querySelector('#preview').disabled"));
  await click("textTool");
  await set("text","Browser audit");
  await click("place");
  await until(()=>evaluate("document.querySelector('#items').children.length===1 && !document.querySelector('#preview').disabled"));
  await choose("image","./samples/placement.png");
  await until(()=>evaluate("!document.querySelector('#editor').hidden && !document.querySelector('#preview').disabled"));
  const art=await evaluate(`(()=>{const b=document.querySelector(".image-mark");b.scrollIntoView({block:"center"});return +document.querySelector("#left").value;})()`);
  async function drag(selector,dx,dy){
    const point=await evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});el.scrollIntoView({block:"center"});const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    await command("Input.dispatchMouseEvent",{type:"mousePressed",...point,button:"left",clickCount:1});
    await command("Input.dispatchMouseEvent",{type:"mouseMoved",x:point.x+dx,y:point.y+dy,button:"left",buttons:1});
    await command("Input.dispatchMouseEvent",{type:"mouseReleased",x:point.x+dx,y:point.y+dy,button:"left",clickCount:1});
  }
  await drag(".image-mark",22,20);
  assert.ok(await evaluate("+document.querySelector('#left').value")>art);
  const previousWidth=await evaluate("+document.querySelector('#size').value");
  await drag(".resize-handle",26,10);
  assert.ok(await evaluate("+document.querySelector('#size').value")>previousWidth);
  await set("top","45");
  await click("place");
  await until(()=>evaluate("document.querySelector('#items').children.length===2 && !document.querySelector('#preview').disabled"));
  await click("preview");
  await until(()=>evaluate("!document.querySelector('#review').hidden && !!document.querySelector('#save').href"));
  const rendered = await evaluate("fetch(document.querySelector('#save').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
  await command("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:downloads});
  await click("save");
  const saved=await until(()=>readFile(path.join(downloads,"page-selection-edited.pdf")));
  assert.deepEqual(saved,Buffer.from(rendered));
  const edited=await PDFDocument.load(saved);
  assert.equal(edited.getPageCount(),2);
  assert.equal(edited.getPage(0).getRotation().angle,90);
  assert.equal(edited.getPage(1).getRotation().angle,0);
  assert.equal(edited.getPage(0).node.Resources().lookup(PDFName.of("XObject")).keys().length,1);
  await click("back");
  await until(()=>evaluate("document.querySelector('#review').hidden && !document.querySelector('#preview').disabled"));
  await click("remove");
  await ready(1);
  await click("preview");
  await until(()=>evaluate("!document.querySelector('#review').hidden && !!document.querySelector('#save').href"));
  const deleted=await evaluate("fetch(document.querySelector('#save').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
  assert.equal((await PDFDocument.load(Uint8Array.from(deleted))).getPageCount(),1);

  {
    const input=process.argv[3]||fileURLToPath(new URL("./samples/embedded-font.pdf",import.meta.url));
    const {root}=await command("DOM.getDocument");
    const {nodeId}=await command("DOM.querySelector",{nodeId:root.nodeId,selector:"#file"});
    await command("DOM.setFileInputFiles",{nodeId,files:[path.resolve(input)]});
    const selectedPage=Number(process.argv[4]||1);
    await until(()=>evaluate("document.querySelector('#filename').textContent === "+JSON.stringify(path.basename(input))+" && document.querySelector('#jump').max >= "+selectedPage+" && !document.querySelector('#pages button').disabled"));
    await evaluate(`(()=>{const jump=document.querySelector("#jump");jump.value=${selectedPage};jump.dispatchEvent(new Event("change"));})()`);
    await until(()=>evaluate(`document.querySelector('#jump').value === "${selectedPage}" && !document.querySelector('#pages button').disabled`));
    const expectedWord=process.argv[5];
    if(expectedWord)assert.ok(await evaluate("!![...document.querySelectorAll('.word')].find(b=>b.dataset.word==="+JSON.stringify(expectedWord)+")"),"Requested word must be editable");
    const pair=await until(()=>evaluate(`(()=>{const b=document.querySelector('[data-word="FUNDAMENTALS"]') || document.querySelector('[data-word="Pyhton"]') || [...document.querySelectorAll(".word")].find(b=>{const w=b.dataset.word;return w.length>=6&&w.at(-1)!==w.at(-2);});
      if(!b)return null;const w=b.dataset.word;b.click();return [w,w==="Pyhton"?"Python":w==="FUNDAMENTALS"?"FUNDAMNETALS":w.slice(0,-2)+w.at(-1)+w.at(-2)];})()`));
    await set("replacementWord",pair[1]);await click("correctWord");
    await until(()=>evaluate("!document.querySelector('#review').hidden && document.querySelector('#status').textContent.includes('file you will download')"));
    const file="Renamed-source-copy.pdf";
    await set("outname",file);
    await click("save");
    const bytes=await until(()=>readFile(path.join(downloads,file)));
    const output=await PDFDocument.load(bytes);
    assert.ok(editableRuns(output.getPage(selectedPage-1)).some(run=>run.line.includes(pair[1])));
    const original=await PDFDocument.load(await readFile(input));
    assert.equal(output.getPageCount(),original.getPageCount());
    console.log("Passed: opened, corrected embedded text, and downloaded the edited PDF offline with all pages intact.");
  }
  assert.deepEqual(requests.slice(beforeOffline),[]);
  await command("Browser.close");
  console.log("Passed: corrected Pyhton, kept pixels outside the word fixed, opened a local PDF offline, reordered and rotated pages, added text and an image, previewed, saved identical bytes, and deleted a page. No HTTP requests after opening the sample.");
} finally {
  socket?.close();
  if (child.exitCode === null) child.kill();
  await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:250});
}
