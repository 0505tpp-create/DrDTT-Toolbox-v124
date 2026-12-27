// Stable router. The active release changes only after a successful snapshot and explicit approval.
const root=self.registration.scope, prefix='drdtt:'+root+':', meta=prefix+'current';
const url=path=>new URL(path,root).href;
const pointer=url('_active'), manifest=url('version.json');
async function active(){
  const hit=await (await caches.open(meta)).match(pointer);
  return hit?hit.text():null;
}
async function switchTo(name){
  await (await caches.open(meta)).put(pointer,new Response(name));
}
async function checked(path,hash){
  const response=await fetch(url(path)+'?build='+hash,{cache:'no-store',redirect:'error'});
  if(!response.ok)throw Error('Chưa tải được '+path);
  const data=await response.clone().arrayBuffer();
  const value=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),n=>n.toString(16).padStart(2,'0')).join('');
  if(value!==hash)throw Error('GitHub Pages đang triển khai. Hãy thử lại sau.');
  return response;
}
  async function readRelease(base){
    let reason='Không tải được thông tin phiên bản. Hãy kiểm tra mạng hoặc địa chỉ ứng dụng.';
    for(const name of ['version.json?t='+Date.now(),'release.json','version.json']){
      const ctrl=new AbortController(),stop=setTimeout(()=>ctrl.abort(),5500);
      try{
        const res=await fetch(new URL(name,base).href,{cache:'no-store',signal:ctrl.signal,mode:'same-origin'});
        if(!res.ok){
          if(name.startsWith('version'))reason=res.status===404?'Không tìm thấy version.json (404). Hãy kiểm tra thư mục phát hành.':'Không đọc được version.json (HTTP '+res.status+').';
          continue;
        }
        let data;
        try{data=await res.json();}catch{reason='Tệp phiên bản không đúng định dạng JSON.';continue;}
        const v=String(data?.version??'').trim().replace(/^v/i,'');
        if(!/^[1-9]\d{0,5}(\.\d{1,4}){0,2}$/.test(v)||!(/^[a-f0-9]{64}$/).test(data?.files?.['index.html']||'')){
          reason='Tệp phiên bản thiếu số phiên bản hoặc mã kiểm tra index.html.';continue;
        }
        return {...data,version:v};
      }catch(e){if(e.name==='AbortError')reason='Máy chủ phản hồi quá chậm. Hãy thử lại.';}
      finally{clearTimeout(stop);}
    }
    throw Error(reason);
  }
async function stage(expected,progress){
  const spec=await readRelease(root);
  if(!/^\d+(\.\d+){0,2}$/.test(spec.version)||expected&&expected!==spec.version||
      !spec.files?.['index.html'])throw Error('Phiên bản trên máy chủ đã thay đổi. Hãy kiểm tra lại.');
  const name=prefix+spec.version,previous=await active();
  if(previous===name)return name;
  const old=previous&&await caches.open(previous), prev=old&&await old.match(manifest);
  const hashes=prev?(await prev.json()).files:{};
  const target=await caches.open(name);
  const entries=Object.entries(spec.files),count=entries.length;
  let done=0;
  async function next(){
    while(entries.length){
      const [path,hash]=entries.pop();
      if(!url(path).startsWith(root)||!/^[\w./-]+$/.test(path)||path.includes('..')||!/^[a-f0-9]{64}$/.test(hash))throw Error('Tài nguyên không hợp lệ.');
      const cached=old&&hashes[path]===hash&&await old.match(url(path));
      await target.put(url(path),cached||await checked(path,hash));
      progress?.(++done,count);
    }
  }
  const tasks=await Promise.allSettled(Array.from({length:5},next));
  const fail=tasks.find(t=>t.status==='rejected');
  if(fail){await caches.delete(name);throw fail.reason;}
  await target.put(manifest,new Response(JSON.stringify(spec)));
  return name;
}
self.addEventListener('install',e=>e.waitUntil((async()=>{
  if(!await active())await switchTo(await stage());
  // This activates the router only, never an unapproved staged release.
  await self.skipWaiting();
})()));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
let staging=null;
self.addEventListener('message',e=>{
  const port=e.ports[0],msg=e.data;
  if(!port||!e.source?.url.startsWith(root)||!msg?.version)return;
  e.waitUntil((async()=>{
    try{
      if(msg.type==='prepare'){
        if(staging)throw Error('Một cửa sổ khác đang tải bản mới.');
        staging=stage(msg.version,(done,total)=>port.postMessage({done,total}));
        try{await staging;}finally{staging=null;}
      }else if(msg.type==='commit'){
        const name=prefix+msg.version;
        if(staging||await active()!==prefix+msg.from)throw Error('Phiên bản đã thay đổi. Hãy mở lại ứng dụng.');
        const cache=await caches.open(name);
        if(!await cache.match(manifest)||!await cache.match(url('index.html')))throw Error('Chưa tải xong bản mới.');
        await switchTo(name);
        // Retain one prior release for tabs still in use. Never clear other applications.
        const keys=await caches.keys();
        await Promise.all(keys.filter(k=>k.startsWith(prefix)&&![meta,name,prefix+msg.from].includes(k)).map(k=>caches.delete(k))).catch(()=>{});
      }else if(msg.type==='current'){
        port.postMessage({ok:true,current:(await active())?.slice(prefix.length)});return;
      }else return;
      port.postMessage({ok:true});
    }catch(err){port.postMessage({error:err.message});}
  })());
});
self.addEventListener('fetch',event=>{
  const req=event.request;
  if(req.method!=='GET'||!req.url.startsWith(root))return;
  const path=new URL(req.url);path.search='';path.hash='';
  if(path.href===manifest&&event.clientId&&new URL(req.url).searchParams.has('t')&&req.mode!=='same-origin'){
    // v124 requested this URL in the default CORS mode. Keep its manual check working.
    event.respondWith(readRelease(root).then(spec=>new Response(JSON.stringify(spec),{headers:{'Content-Type':'application/json','Cache-Control':'no-store'}})));
    return;
  }
  if(path.href===manifest||path.href===url('release.json')||path.href===url('sw.js'))return;
  const key=path.href===root?url('index.html'):path.href;
  event.respondWith((async()=>{
    const name=await active();
    const hit=name&&await caches.match(key,{cacheName:name});
    return hit||fetch(req);
  })());
});
