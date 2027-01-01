// Private Supabase photo sync. No service-role key, no public bucket, no deletion.
// Uses the owner's Supabase Auth session stored for this GitHub Pages origin.
const BASE='https://huxnfwmxfrsvgxurgpkn.supabase.co';
const KEY='sb_publishable_iCh1OvLTSrTzp1xbj7jSUg_2-lSut_w';
const SESSION='sb-huxnfwmxfrsvgxurgpkn-auth-token';
let lastNetworkFailure='';
async function request(path,method='GET',body=null,token=null,type='application/json',blob=false,extra={}){
 return new Promise((resolve,reject)=>{
  const x=new XMLHttpRequest();x.open(method,BASE+path,true);x.timeout=30000;
  x.responseType=blob?'blob':'text';x.setRequestHeader('apikey',KEY);
  if(token)x.setRequestHeader('Authorization','Bearer '+token);
  if(body!==null)x.setRequestHeader('Content-Type',type);
  Object.keys(extra).forEach(k=>x.setRequestHeader(k,extra[k]));
  x.onload=()=>{if(x.status>=200&&x.status<300){try{resolve(blob?x.response:JSON.parse(x.responseText||'null'))}catch(e){reject(e)}}else{let msg='HTTP '+x.status;try{const j=JSON.parse(x.responseText);msg+=' '+(j.message||j.msg||j.error_description||'')}catch(e){}const err=new Error(msg);err.status=x.status;reject(err)}};
  const fail=()=>{lastNetworkFailure=path.split('?')[0];reject(new Error('Сетевая ошибка или тайм-аут'))};x.onerror=fail;x.ontimeout=fail;x.onabort=fail;
  x.send(body);
 });
}
let sessionPromise=null;
async function session(){
 if(sessionPromise)return sessionPromise;
 sessionPromise=(async()=>{let s;try{s=JSON.parse(localStorage.getItem(SESSION)||'null')}catch(e){}
 if(!s||!s.refresh_token)return null;
 if(s.access_token&&s.expires_at>Date.now()/1000+90)return s;
 try{const n=await request('/auth/v1/token?grant_type=refresh_token','POST',JSON.stringify({refresh_token:s.refresh_token}));if(!n.access_token||!n.refresh_token)throw Error('Неполный ответ авторизации');n.expires_at=n.expires_at||Math.floor(Date.now()/1000)+n.expires_in;localStorage.setItem(SESSION,JSON.stringify(n));return n}
 catch(e){if(e.status===400||e.status===401)return null;throw e}
 })();try{return await sessionPromise}finally{sessionPromise=null}
}
function objectPath(name){return '/storage/v1/object/frame-photos/'+name.split('/').map(encodeURIComponent).join('/')}
const client={auth:{async getUser(){try{const s=await session();return {data:{user:s?{id:s.user&&s.user.id}:null},error:null}}catch(error){return {data:{user:null},error}}},async signInWithPassword({email,password}){try{const n=await request('/auth/v1/token?grant_type=password','POST',JSON.stringify({email,password}));if(!n.access_token||!n.refresh_token)throw Error('Неполный ответ авторизации');n.expires_at=n.expires_at||Math.floor(Date.now()/1000)+n.expires_in;localStorage.setItem(SESSION,JSON.stringify(n));return {error:null}}catch(error){return {error}}}},storage:{from(){return {async list(prefix,options){try{const s=await session();if(!s)throw Error('Требуется вход в облако');return {data:await request('/storage/v1/object/list/frame-photos','POST',JSON.stringify({...options,prefix}),s.access_token),error:null}}catch(error){return {error}}},async download(name){try{const s=await session();if(!s)throw Error('Требуется вход в облако');return {data:await request('/storage/v1/object/authenticated/frame-photos/'+name.split('/').map(encodeURIComponent).join('/'),'GET',null,s.access_token,'application/json',true),error:null}}catch(error){return {error}}},async upload(name,body,options){try{const s=await session();if(!s)throw Error('Требуется вход в облако');return {data:await request(objectPath(name),'POST',body,s.access_token,options.contentType,false,{'x-upsert':'false'}),error:null}}catch(error){return {error}}}}}}};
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
