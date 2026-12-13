const CACHE='domino-shell-v11';
const SHELL=['./','./index.html','./play.html','./chat.html','./hub.html','./settings.html','./admin.html','./test.html','./manifest.json','./config.js','./supabase.js','./engine.mjs','./icon-192.png','./icon-512.png','./icon-512-maskable.png'];
self.addEventListener('install',event=>{
 event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL)).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',event=>{
 event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
 const req=event.request,url=new URL(req.url);
 if(req.method!=='GET'||url.origin!==self.location.origin)return;
 if(req.mode==='navigate'){
  event.respondWith(fetch(req).then(res=>{
   const copy=res.clone();caches.open(CACHE).then(cache=>cache.put(req,copy));return res;
  }).catch(async()=>{
   const cache=await caches.open(CACHE);
   return (await cache.match(req))||(await cache.match('./index.html'))||Response.error();
  }));
  return;
 }
 event.respondWith(caches.match(req).then(hit=>hit||fetch(req).then(res=>{
  if(res.ok){const copy=res.clone();caches.open(CACHE).then(cache=>cache.put(req,copy))}
  return res;
 })));
});