// Private Supabase photo sync. No service-role key, no public bucket, no deletion.
// Uses the owner's Supabase Auth session stored for this GitHub Pages origin.
await new Promise((resolve,reject)=>{
  if(window.supabase && window.supabase.createClient){resolve();return}
  const script=document.createElement('script');
  script.src=new URL('./vendor/supabase-2.49.4.js',import.meta.url).href;
  script.onload=()=>window.supabase && window.supabase.createClient ? resolve() : reject(new Error('Local Supabase library unavailable'));
  script.onerror=()=>reject(new Error('Local Supabase library load failed'));
  document.head.appendChild(script);
});
const {createClient}=window.supabase;
// Record endpoint only, never credentials or query parameters.
let lastNetworkFailure='';
// Use XHR for Auth requests on legacy WebKit; preserve normal HTTP errors.
async function diagnosticFetch(input,init){
 const url=new URL(typeof input==='string'?input:input.url||String(input));
 try{
  if(!url.pathname.startsWith('/auth/v1/'))return await fetch(input,init);
  const req=new Request(input,init);
  const body=/^(GET|HEAD)$/i.test(req.method)?null:await req.arrayBuffer();
  return await new Promise((resolve,reject)=>{
   const xhr=new XMLHttpRequest();
   xhr.open(req.method,req.url,true);
   xhr.responseType='arraybuffer';
   xhr.timeout=30000;
   req.headers.forEach((value,key)=>xhr.setRequestHeader(key,value));
   xhr.onload=()=>{
    try{
     const headers=new Headers();
     xhr.getAllResponseHeaders().trim().split(/\r?\n/).forEach(line=>{
      const i=line.indexOf(':');if(i>0)headers.append(line.slice(0,i).trim(),line.slice(i+1).trim());
     });
     if(!xhr.status){reject(new Error('XHR network status 0'));return}
     resolve(new Response([204,205,304].includes(xhr.status)?null:xhr.response,{status:xhr.status,statusText:xhr.statusText,headers}));
    }catch(e){reject(e)}
   };
   xhr.onerror=()=>reject(new Error('XHR network error'));
   xhr.ontimeout=()=>reject(new Error('XHR timeout'));
   xhr.onabort=()=>reject(new Error('XHR aborted'));
   if(req.signal){if(req.signal.aborted){reject(new Error('XHR aborted'));return}req.signal.addEventListener('abort',()=>xhr.abort(),{once:true})}
   xhr.send(body);
  });
 }catch(e){lastNetworkFailure=url.pathname+' — '+(e.message||e);throw e}
}
const client=createClient('https://huxnfwmxfrsvgxurgpkn.supabase.co','sb_publishable_iCh1OvLTSrTzp1xbj7jSUg_2-lSut_w',{global:{fetch:diagnosticFetch},auth:{persistSession:true,autoRefreshToken:false,detectSessionInUrl:false}});
const DB_NAME='ramka_personal_photos', STORE='images';
function database(){return new Promise((resolve,reject)=>{const req=indexedDB.open(DB_NAME,1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains(STORE))req.result.createObjectStore(STORE,{keyPath:'id',autoIncrement:true})};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})}
function readAll(db){return new Promise((resolve,reject)=>{const req=db.transaction(STORE,'readonly').objectStore(STORE).getAll();req.onsuccess=()=>resolve(req.result||[]);req.onerror=()=>reject(req.error)})}
function add(db,record){return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).add(record);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)})}
let busy=false;
export async function syncFramePhotos(){
 if(busy)return {status:'busy'};busy=true;let db;let stage='Авторизация';lastNetworkFailure='';
 try{
  const {data:{user},error:authError}=await Promise.race([client.auth.getUser(),new Promise((_,reject)=>setTimeout(()=>reject(new Error('Тайм-аут авторизации 45 секунд')),45000))]);
  if(authError){if(authError.name==='AuthSessionMissingError'||authError.status===401)return {status:'login-required'};throw authError}if(!user)return {status:'login-required'};
  stage='Локальная база';db=await database();
  const existing=await readAll(db);
  const known=new Set(existing.map(x=>x.remoteKey).filter(Boolean));
  stage='Список фото в облаке';const data=[];for(let offset=0;;offset+=100){const page=await client.storage.from('frame-photos').list('',{limit:100,offset,sortBy:{column:'name',order:'asc'}});if(page.error)throw page.error;data.push(...(page.data||[]));if(!page.data||page.data.length<100)break;}
  stage='Загрузка фото';let added=0,failed=0;
  for(const item of (data||[])){
   if(!item.name||item.name.startsWith('.')||known.has(item.name))continue;
   if(!/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(item.name))continue;
   const {data:blob,error:downloadError}=await client.storage.from('frame-photos').download(item.name);
   if(downloadError||!blob){failed++;continue}
   try{await add(db,{blob,name:'remote_'+item.name,originalSize:blob.size,added:Date.now(),remoteKey:item.name});known.add(item.name);added++}catch(e){failed++}
  }
  if(added&&typeof window.ramkaReloadPhotos==='function')window.ramkaReloadPhotos();
  return {status:'ok',added,failed,remoteCount:(data||[]).length,localCount:existing.length+added};
 }catch(e){return {status:'error',message:stage+': '+String(e&&e.message||e)+(lastNetworkFailure?' ('+lastNetworkFailure+')':'')}}finally{if(db)db.close();busy=false}
}
export function startFramePhotoSync(){syncFramePhotos();setInterval(()=>{if(!document.hidden&&navigator.onLine)syncFramePhotos()},10*60*1000)}

export async function loginFrame(email,password){const {error}=await client.auth.signInWithPassword({email,password});if(error)throw error;return syncFramePhotos()}

export async function backupFramePhotos(){
 const {data:{user},error}=await client.auth.getUser();if(error||!user)throw Error('Требуется вход в облако');
 const db=await database();try{
 const rows=await readAll(db);if(!rows.length)throw Error('Нет фотографий');
 const manifest=[];let done=0;
 for(const row of rows){
 if(!row.blob||!row.blob.size)throw Error('Пустое фото '+row.id);
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await row.blob.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
 const path='backup/'+hash+'.bin';
 window.ramkaBackupStatus='Архив: '+done+'/'+rows.length;
 let lastError;
 for(let attempt=0;attempt<3;attempt++){
 try{const result=await client.storage.from('frame-photos').upload(path,await row.blob.arrayBuffer(),{contentType:'application/octet-stream',upsert:false});
 if(!result.error||/already exists|duplicate/i.test(result.error.message)){lastError=null;break}
 lastError=result.error;
 }catch(e){lastError=e}
 await new Promise(r=>setTimeout(r,1500*(attempt+1)));
 }
 if(lastError)throw Error('Фото '+(done+1)+'/'+rows.length+' ('+row.blob.size+' байт): '+lastError.message);
 manifest.push({path,name:row.name,type:row.blob.type,size:row.blob.size,added:row.added,originalSize:row.originalSize,remoteKey:row.remoteKey});
 done++;window.ramkaBackupStatus='Архив: '+done+'/'+rows.length;
 }
 const name='backup/manifest-'+Date.now()+'.json';
 const result=await client.storage.from('frame-photos').upload(name,new TextEncoder().encode(JSON.stringify({version:1,photos:manifest})),{contentType:'application/json',upsert:false});
 if(result.error)throw result.error;
 const check=await client.storage.from('frame-photos').download(name);if(check.error)throw check.error;
 if(JSON.parse(await check.data.text()).photos.length!==rows.length)throw Error('Проверка архива не пройдена');
 return rows.length;
 }finally{db.close()}
}
