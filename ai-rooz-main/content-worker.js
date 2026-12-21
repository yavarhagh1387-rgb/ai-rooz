const json = (data, status=200, headers={}) => new Response(JSON.stringify(data), {status, headers:{'Content-Type':'application/json; charset=UTF-8', ...headers}});
const now = () => new Date().toISOString();
const id = (prefix='id') => `${prefix}_${Date.now().toString(36)}_${crypto.randomUUID().slice(0,8)}`;
const text = v => String(v ?? '').trim();

function allowedOrigin(request, env){
  const origin=request.headers.get('Origin')||'';
  const allowed=text(env.ALLOWED_ORIGINS||'https://yavarhagh1387-rgb.github.io').split(',').map(x=>x.trim()).filter(Boolean);
  if(!origin) return allowed[0]||'*';
  if(allowed.includes(origin)) return origin;
  if(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return '';
}
function cors(origin){return {'Access-Control-Allow-Origin':origin||'null','Vary':'Origin','Access-Control-Allow-Headers':'Content-Type, Authorization, X-Ingest-Secret','Access-Control-Allow-Methods':'GET,POST,PATCH,DELETE,OPTIONS'};}
function withCors(res, origin){const h=new Headers(res.headers);Object.entries(cors(origin)).forEach(([k,v])=>h.set(k,v));return new Response(res.body,{status:res.status,headers:h});}
function encodePath(key){return key.split('/').map(encodeURIComponent).join('/');}
function b64u(bytes){let s='';for(const b of bytes)s+=String.fromCharCode(b);return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
function unb64u(s){s=s.replace(/-/g,'+').replace(/_/g,'/');while(s.length%4)s+='=';const raw=atob(s);return Uint8Array.from(raw,c=>c.charCodeAt(0));}
async function hmac(secret, msg){const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);return new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(msg)));}
async function signToken(env){const payload=b64u(new TextEncoder().encode(JSON.stringify({exp:Date.now()+12*60*60*1000,nonce:crypto.randomUUID()})));const sig=b64u(await hmac(env.ADMIN_TOKEN_SECRET||env.ADMIN_PASSWORD,payload));return `${payload}.${sig}`;}
async function verifyToken(request, env){try{const raw=(request.headers.get('Authorization')||'').replace(/^Bearer\s+/i,'');const [p,s]=raw.split('.');if(!p||!s)return false;const expected=b64u(await hmac(env.ADMIN_TOKEN_SECRET||env.ADMIN_PASSWORD,p));if(expected!==s)return false;const data=JSON.parse(new TextDecoder().decode(unb64u(p)));return Number(data.exp)>Date.now();}catch{return false;}}
async function needAdmin(request, env){return await verifyToken(request,env);}
async function parseJson(request){try{return await request.json()}catch{return {}}}
function cleanUrl(v){const s=text(v);if(!s)return '';try{const u=new URL(s);return /^https?:$/.test(u.protocol)?u.toString():''}catch{return ''}}
function rowContent(r){return {...r,published:Boolean(r.published)};}
function rowTool(r){return {...r,published:Boolean(r.published)};}

async function mediaResponse(request, env, key, origin){
  const head=await env.MEDIA.head(key); if(!head)return withCors(new Response('Not found',{status:404}),origin);
  const headers=new Headers(); head.writeHttpMetadata(headers); headers.set('etag',head.httpEtag);headers.set('Accept-Ranges','bytes');headers.set('Cache-Control','public, max-age=31536000, immutable');
  const range=request.headers.get('Range');
  if(range){const m=range.match(/bytes=(\d*)-(\d*)/);if(m){let start=m[1]?Number(m[1]):0;let end=m[2]?Number(m[2]):head.size-1;if(!m[1]&&m[2]){const n=Number(m[2]);start=Math.max(0,head.size-n);end=head.size-1;}start=Math.max(0,start);end=Math.min(head.size-1,end);if(start<=end){const obj=await env.MEDIA.get(key,{range:{offset:start,length:end-start+1}});headers.set('Content-Range',`bytes ${start}-${end}/${head.size}`);headers.set('Content-Length',String(end-start+1));return withCors(new Response(obj.body,{status:206,headers}),origin);}}}
  const obj=await env.MEDIA.get(key);headers.set('Content-Length',String(head.size));return withCors(new Response(obj.body,{headers}),origin);
}

async function telegramSend(env, item){
  const token=text(env.TELEGRAM_BOT_TOKEN), chat=text(env.TELEGRAM_CHAT_ID);if(!token||!chat)throw new Error('Telegram secrets are not configured');
  const markup={inline_keyboard:[[{text:'▶️ مشاهده در سایت',url:item.site_url||'https://yavarhagh1387-rgb.github.io/ai-rooz/'}]]};
  if(item.thumb){const r=await fetch(`https://api.telegram.org/bot${token}/sendPhoto`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:chat,photo:item.thumb,caption:(item.caption||item.title||'').slice(0,1020),reply_markup:markup})});if(r.ok)return true;}
  const r=await fetch(`https://api.telegram.org/bot${token}/sendMessage`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:chat,text:(item.caption||item.title||'').slice(0,3900),reply_markup:markup,disable_web_page_preview:false})});if(!r.ok)throw new Error(`Telegram HTTP ${r.status}`);return true;
}

export default {
  async fetch(request, env){
    const url=new URL(request.url), origin=allowedOrigin(request,env);
    if(request.method==='OPTIONS')return withCors(new Response(null,{status:204}),origin);
    if(request.headers.get('Origin') && !origin)return json({error:'Origin not allowed'},403);
    const done=res=>withCors(res,origin);
    try{
      if(url.pathname==='/health')return done(json({ok:true,service:'AI Rooz Content',d1:Boolean(env.DB),r2:Boolean(env.MEDIA)}));
      if(url.pathname.startsWith('/media/'))return mediaResponse(request,env,decodeURIComponent(url.pathname.slice(7)),origin);

      if(url.pathname==='/api/special' && request.method==='GET'){
        const q=await env.DB.prepare('SELECT * FROM special_content WHERE published=1 ORDER BY created_at DESC').all();return done(json({items:(q.results||[]).map(rowContent)}));
      }
      if(url.pathname==='/api/tools' && request.method==='GET'){
        const q=await env.DB.prepare('SELECT * FROM tools WHERE published=1 ORDER BY COALESCE(rank,9999), updated_at DESC').all();return done(json({items:(q.results||[]).map(rowTool)}));
      }
      if(url.pathname==='/api/feedback' && request.method==='POST'){
        const b=await parseJson(request),message=text(b.message).slice(0,5000);if(message.length<3)return done(json({error:'پیام خیلی کوتاه است'},400));
        const ip=request.headers.get('CF-Connecting-IP')||'unknown', fp=b64u(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ip)))).slice(0,24);
        const recent=await env.DB.prepare("SELECT COUNT(*) c FROM feedback WHERE fingerprint=? AND created_at > datetime('now','-30 seconds')").bind(fp).first();if(Number(recent?.c||0)>0)return done(json({error:'کمی بعد دوباره تلاش کن'},429));
        const rid=id('fb');await env.DB.prepare('INSERT INTO feedback (id,category,name,contact,message,status,created_at,fingerprint) VALUES (?,?,?,?,?,?,?,?)').bind(rid,text(b.category).slice(0,80)||'سایر',text(b.name).slice(0,120),text(b.contact).slice(0,200),message,'new',now(),fp).run();return done(json({ok:true,id:rid},201));
      }
      if(url.pathname==='/api/ingest/telegram' && request.method==='POST'){
        if(!env.INGEST_SECRET || request.headers.get('X-Ingest-Secret')!==env.INGEST_SECRET)return done(json({error:'Unauthorized'},401));
        const b=await parseJson(request), items=Array.isArray(b.items)?b.items.slice(0,100):[];let inserted=0;
        for(const it of items){const key=text(it.item_key||it.videoId||it.id);if(!key)continue;try{await env.DB.prepare('INSERT INTO telegram_queue (id,item_key,title,caption,thumb,site_url,status,created_at) VALUES (?,?,?,?,?,?,?,?)').bind(id('tg'),key,text(it.title).slice(0,500),text(it.caption).slice(0,3900),cleanUrl(it.thumb),cleanUrl(it.site_url),'pending',now()).run();inserted++;}catch(e){if(!String(e).includes('UNIQUE'))throw e;}}
        return done(json({ok:true,inserted}));
      }

      if(url.pathname==='/api/admin/login' && request.method==='POST'){
        const b=await parseJson(request), allowedEmail=text(env.ADMIN_EMAIL||'yavarhagh1387@gmail.com').toLowerCase(), email=text(b.email).toLowerCase();if(email!==allowedEmail || !env.ADMIN_PASSWORD || text(b.password)!==env.ADMIN_PASSWORD)return done(json({error:'ایمیل یا رمز نادرست است'},401));return done(json({ok:true,token:await signToken(env)}));
      }
      if(url.pathname.startsWith('/api/admin/') && !(await needAdmin(request,env)))return done(json({error:'Unauthorized'},401));

      if(url.pathname==='/api/admin/upload' && request.method==='POST'){
        const form=await request.formData(), file=form.get('file');if(!(file instanceof File))return done(json({error:'فایل ارسال نشده'},400));if(file.size>95*1024*1024)return done(json({error:'حداکثر اندازه هر فایل ۹۵ مگابایت است'},413));
        const safe=text(file.name).replace(/[^\p{L}\p{N}._-]+/gu,'-').slice(-120)||'file';const key=`uploads/${new Date().toISOString().slice(0,10)}/${crypto.randomUUID()}-${safe}`;await env.MEDIA.put(key,file.stream(),{httpMetadata:{contentType:file.type||'application/octet-stream'},customMetadata:{originalName:file.name}});const publicUrl=`${url.origin}/media/${encodePath(key)}`;return done(json({ok:true,key,url:publicUrl,size:file.size,type:file.type},201));
      }

      if(url.pathname==='/api/admin/content' && request.method==='GET'){
        const q=await env.DB.prepare('SELECT * FROM special_content ORDER BY created_at DESC').all();return done(json({items:(q.results||[]).map(rowContent)}));
      }
      if(url.pathname==='/api/admin/content' && request.method==='POST'){
        const b=await parseJson(request),title=text(b.title).slice(0,500);if(!title)return done(json({error:'عنوان لازم است'},400));const rid=id('sp');await env.DB.prepare('INSERT INTO special_content (id,kind,title,description,media_url,cover_url,external_url,body,published,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(rid,text(b.kind).slice(0,30)||'video',title,text(b.description).slice(0,5000),cleanUrl(b.media_url),cleanUrl(b.cover_url),cleanUrl(b.external_url),text(b.body).slice(0,30000),b.published?1:0,now(),now()).run();return done(json({ok:true,id:rid},201));
      }
      let m=url.pathname.match(/^\/api\/admin\/content\/([^/]+)$/);if(m&&request.method==='PATCH'){const b=await parseJson(request),current=await env.DB.prepare('SELECT * FROM special_content WHERE id=?').bind(m[1]).first();if(!current)return done(json({error:'Not found'},404));await env.DB.prepare('UPDATE special_content SET kind=?,title=?,description=?,media_url=?,cover_url=?,external_url=?,body=?,published=?,updated_at=? WHERE id=?').bind(text(b.kind??current.kind).slice(0,30),text(b.title??current.title).slice(0,500),text(b.description??current.description).slice(0,5000),cleanUrl(b.media_url??current.media_url),cleanUrl(b.cover_url??current.cover_url),cleanUrl(b.external_url??current.external_url),text(b.body??current.body).slice(0,30000),b.published===undefined?Number(current.published):(b.published?1:0),now(),m[1]).run();return done(json({ok:true}));}
      if(m&&request.method==='DELETE'){await env.DB.prepare('DELETE FROM special_content WHERE id=?').bind(m[1]).run();return done(json({ok:true}));}

      if(url.pathname==='/api/admin/feedback'&&request.method==='GET'){const q=await env.DB.prepare('SELECT id,category,name,contact,message,status,created_at FROM feedback ORDER BY created_at DESC LIMIT 300').all();return done(json({items:q.results||[]}));}
      m=url.pathname.match(/^\/api\/admin\/feedback\/([^/]+)$/);if(m&&request.method==='PATCH'){const b=await parseJson(request),status=['new','read','resolved'].includes(b.status)?b.status:'read';await env.DB.prepare('UPDATE feedback SET status=? WHERE id=?').bind(status,m[1]).run();return done(json({ok:true}));}

      if(url.pathname==='/api/admin/tools'&&request.method==='GET'){const q=await env.DB.prepare('SELECT * FROM tools ORDER BY COALESCE(rank,9999), updated_at DESC').all();return done(json({items:(q.results||[]).map(rowTool)}));}
      if(url.pathname==='/api/admin/tools'&&request.method==='POST'){const b=await parseJson(request),name=text(b.name).slice(0,300),u=cleanUrl(b.url);if(!name||!u)return done(json({error:'نام و لینک معتبر لازم است'},400));const rid=id('tool');await env.DB.prepare('INSERT INTO tools (id,name,category,description,free_plan,url,rank,published,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(rid,name,text(b.category).slice(0,120),text(b.description).slice(0,5000),text(b.free_plan).slice(0,500),u,b.rank?Number(b.rank):null,b.published===false?0:1,now(),now()).run();return done(json({ok:true,id:rid},201));}
      m=url.pathname.match(/^\/api\/admin\/tools\/([^/]+)$/);if(m&&request.method==='DELETE'){await env.DB.prepare('DELETE FROM tools WHERE id=?').bind(m[1]).run();return done(json({ok:true}));}

      if(url.pathname==='/api/admin/telegram'&&request.method==='GET'){const q=await env.DB.prepare('SELECT * FROM telegram_queue ORDER BY created_at DESC LIMIT 200').all();return done(json({items:q.results||[]}));}
      m=url.pathname.match(/^\/api\/admin\/telegram\/([^/]+)\/(approve|reject)$/);if(m&&request.method==='POST'){const item=await env.DB.prepare('SELECT * FROM telegram_queue WHERE id=?').bind(m[1]).first();if(!item)return done(json({error:'Not found'},404));if(m[2]==='reject'){await env.DB.prepare("UPDATE telegram_queue SET status='rejected' WHERE id=?").bind(m[1]).run();return done(json({ok:true}));}if(item.status==='published')return done(json({ok:true,already:true}));await telegramSend(env,item);await env.DB.prepare("UPDATE telegram_queue SET status='published',published_at=? WHERE id=?").bind(now(),m[1]).run();return done(json({ok:true}));}

      return done(json({error:'Not found'},404));
    }catch(e){console.error(e);return done(json({error:'خطای داخلی سرویس',detail:String(e?.message||e)},500));}
  }
};
