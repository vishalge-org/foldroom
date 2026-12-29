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
  const ready = count => until(()=>evaluate(`document.querySelector("#pages").children.length===${count} && !document.querySelector("#preview").disabled`)).catch(async error=>{throw Error(error.message+" | "+await evaluate("document.querySelector('#status').textContent")+" | "+requests.map(r=>r.url).join(", "));});
  await until(()=>evaluate("!!window.PDFLib && document.querySelector('#preview').disabled"));
  await click("sample");
  await ready(1);
  const beforeOffline=requests.length;
  await command("Network.emulateNetworkConditions",{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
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
  assert.deepEqual(requests.slice(beforeOffline),[]);
  await command("Browser.close");
  console.log("Passed: opened a local PDF offline, reordered and rotated pages, added text and an image, previewed, saved identical bytes, and deleted a page. No HTTP requests after opening the sample.");
} finally {
  socket?.close();
  if (child.exitCode === null) child.kill();
  await rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:250});
}
