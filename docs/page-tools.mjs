/* Page operations and a small, standards-compliant stored ZIP writer. */
export function splitGroups(value,count,each=false) {
  if (!Number.isInteger(count) || count < 1) throw Error("Open a PDF first.");
  if (each) return Array.from({length:count},(_,i)=>[i]);
  const groups=value.trim().split(";");
  const result=groups.map(group=>group.split(",").flatMap(part=>{
    const match=part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if(!match)throw Error("Use page numbers or ranges, with semicolons between output PDFs. Example: 1-3; 4, 6");
    const first=Number(match[1]),last=Number(match[2]||match[1]);
    if(first<1 || first>last || last>count)throw Error(`Page ranges must be in ascending order between 1 and ${count}.`);
    return Array.from({length:last-first+1},(_,i)=>first+i-1);
  }));
  if(result.reduce((n,group)=>n+group.length,0)>2000)throw Error("Use at most 2,000 page selections per ZIP.");
  return result;
}
const crcTable=Uint32Array.from({length:256},(_,i)=>{
  for(let bit=0;bit<8;bit++)i=i&1?0xedb88320^(i>>>1):i>>>1;
  return i>>>0;
});
function crc32(data){
  let crc=0xffffffff;
  for(const byte of data)crc=crcTable[(crc^byte)&255]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
}
function header(length){
  const bytes=new Uint8Array(length),view=new DataView(bytes.buffer);
  return {bytes,u16:(offset,value)=>view.setUint16(offset,value,true),u32:(offset,value)=>view.setUint32(offset,value,true)};
}
export function zipParts(parts){
  const files=[],catalog=[];
  let offset=0,tableLength=0;
  for(const {filename,bytes} of parts){
    const label=new TextEncoder().encode(filename),crc=crc32(bytes);
    const local=header(30);
    local.u32(0,0x04034b50);local.u16(4,20);local.u16(6,0x800);local.u16(12,33);
    local.u32(14,crc);local.u32(18,bytes.length);local.u32(22,bytes.length);local.u16(26,label.length);
    const central=header(46);
    central.u32(0,0x02014b50);central.u16(4,20);central.u16(6,20);central.u16(8,0x800);central.u16(14,33);
    central.u32(16,crc);central.u32(20,bytes.length);central.u32(24,bytes.length);central.u16(28,label.length);central.u32(42,offset);
    files.push(local.bytes,label,bytes);
    catalog.push(central.bytes,label);
    offset+=local.bytes.length+label.length+bytes.length;
    tableLength+=central.bytes.length+label.length;
  }
  const end=header(22);
  end.u32(0,0x06054b50);end.u16(8,parts.length);end.u16(10,parts.length);end.u32(12,tableLength);end.u32(16,offset);
  return new Blob([...files,...catalog,end.bytes],{type:"application/zip"});
}
