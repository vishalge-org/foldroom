"use strict";
// One opt-in recovery copy. IndexedDB stores PDF blobs without base64 overhead.
export const drafts = (() => {
  function open() {
    return new Promise((resolve,reject) => {
      const req=indexedDB.open("foldroom-browser-recovery",1);
      req.onupgradeneeded=()=>req.result.createObjectStore("draft");
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
  }
  async function access(mode,action) {
    const db=await open();
    try {
      return await new Promise((resolve,reject)=>{
        const tx=db.transaction("draft",mode), req=action(tx.objectStore("draft"));
        tx.oncomplete=()=>resolve(req.result);
        tx.onabort=()=>reject(tx.error);
        tx.onerror=()=>reject(tx.error);
      });
    } finally { db.close(); }
  }
  return {
    read:()=>access("readonly",s=>s.get("current")),
    write:value=>access("readwrite",s=>s.put(value,"current")),
    clear:()=>access("readwrite",s=>s.delete("current"))
  };
})();
