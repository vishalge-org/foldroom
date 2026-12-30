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
  const set=(id,value,event="input")=>evaluate(`(()=>{const node=document.getElementById(${JSON.stringify(id)});node.value=${JSON.stringify(value)};node.dispatchEvent(new Event(${JSON.stringify(event)}));})()`);
  const pick=async(id,...names)=>{
    const {root}=await command("DOM.getDocument");
    const {nodeId}=await command("DOM.querySelector",{nodeId:root.nodeId,selector:"#"+id});
    await command("DOM.setFileInputFiles",{nodeId,files:names.map(name=>fileURLToPath(new URL(name,import.meta.url)))});
  };
  const ready=async()=>until(()=>evaluate("!!window.foldroomTools && !!document.querySelector('#pages button') && !document.querySelector('#pages button').disabled"));
  const opened=name=>until(()=>evaluate("document.querySelector('#filename').textContent===" + JSON.stringify(name) + " && !document.querySelector('#pages button').disabled"));
  const review=()=>until(()=>evaluate("!document.querySelector('#review').hidden && !!document.querySelector('#save').getAttribute('href')"))
    .catch(async error=>{throw Error(error.message+" | "+await evaluate("document.querySelector('#status').textContent"));});
  const pdfInfo=()=>evaluate(`(async()=>{const data=new Uint8Array(await (await fetch(document.querySelector("#save").href)).arrayBuffer());
    const task=foldroomTools.loadPdf(data);try{const pdf=await task.promise;const strings=[];
    for(let n=1;n<=pdf.numPages;n++) strings.push((await (await pdf.getPage(n)).getTextContent()).items.map(i=>i.str).join(" "));
    return {count:pdf.numPages,strings};}finally{await task.destroy();}})()`);
  await until(()=>evaluate("!!document.querySelector('#runOcr')"));
  await pick("file","./samples/typo.pdf");
  await ready();
  await pick("mergeFiles","./samples/page-selection.pdf");
  await review();
  assert.equal((await pdfInfo()).count,3);
  await click("continueEditing");await opened("typo-merged.pdf");
  await set("splitMode","each","change");
  await click("split");
  await until(()=>evaluate("!document.querySelector('#splitPartLabel').hidden && document.querySelector('#splitPart').options.length===3"))
    .catch(async error=>{ throw Error(error.message+" | "+await evaluate("JSON.stringify([document.querySelector('#status').textContent,document.querySelector('#pageLabel').textContent,document.querySelector('#splitMode').value,document.querySelector('#splitPart').options.length])")); });
  await set("splitPart","1","change");
  await until(()=>evaluate("document.querySelector('#status').textContent.includes('part-002.pdf')"));
  const part=await pdfInfo();
  assert.equal(part.count,1);
  assert.match(part.strings[0],/First Pyhton/);
  await command("Browser.setDownloadBehavior",{behavior:"allow",downloadPath:downloads});
  const zipName=await evaluate("document.querySelector('#saveZip').download");
  await click("saveZip");
  const zip=await until(()=>readFile(path.join(downloads,zipName)));
  assert.equal(zip.readUInt32LE(0),0x04034b50);
  assert.equal(zip.readUInt16LE(zip.length-12),3);
  await click("back");await ready();
  await pick("file","./samples/typo.pdf");await opened("typo.pdf");
  await click("loadParagraph");
  await until(()=>evaluate("document.querySelector('#extra-tools textarea').value.includes('Pyhton')"));
  await evaluate(`(()=>{const t=document.querySelector('#extra-tools textarea');t.value="Foldroom browser paragraph formatting on a selectable PDF. ".repeat(300);})()`);
  await click("runReflow");await review();
  const flow=await pdfInfo();
  assert.ok(flow.count>1 && flow.strings[0].includes("Foldroom browser paragraph"));
  await click("back");await ready();
  await click("runCompression");await review();
  assert.equal((await pdfInfo()).strings[0],"Skills: Pyhton and SQL");
  await click("back");await ready();
  await pick("file","./samples/scan.pdf");await opened("scan.pdf");
  await click("runOcr");await review();
  const words=(await pdfInfo()).strings[0];
  assert.match(words,/Pyhton/i);
  assert.ok(requests.every(r=>r.method==="GET" && new URL(r.url).origin===url.origin),JSON.stringify(requests));
  await command("Browser.close");
  console.log("Passed live browser tools: merge, split ZIP and part previews, reflow overflow, selectable compressed PDF, English OCR, and no document uploads.");
} finally {
  socket?.close();
  if (child.exitCode === null) child.kill();
  await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:250});
}
