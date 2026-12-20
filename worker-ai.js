// Cloudflare Worker — AI Rooz conversational assistant proxy
// Secret: GEMINI_API_KEY | Optional var: GEMINI_MODEL
export default {
  async fetch(request, env) {
    const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type','Access-Control-Allow-Methods':'POST,OPTIONS'};
    if(request.method==='OPTIONS') return new Response(null,{headers:cors});
    if(request.method!=='POST') return Response.json({error:'POST only'},{status:405,headers:cors});
    if(!env.GEMINI_API_KEY) return Response.json({error:'GEMINI_API_KEY missing'},{status:500,headers:cors});
    try{
      const body=await request.json();
      const message=String(body.message||'').trim();
      if(!message) return Response.json({error:'message required'},{status:400,headers:cors});
      const history=Array.isArray(body.history)?body.history.slice(-12):[];
      const tutorials=Array.isArray(body.tutorials)?body.tutorials.slice(0,120):[];
      const tools=Array.isArray(body.tools)?body.tools.slice(0,200):[];
      const siteUrl=String(body.siteUrl||'');
      const system=`تو دستیار فارسی و مکالمه‌ای سایت «هوش مصنوعی روز» هستی. قبل از پاسخ، در سکوت منظور کاربر را تحلیل کن: نیت، ابزار/موضوع، ارجاع به پیام قبلی، و اینکه آیا اطلاعات کافی داری. زنجیره فکر داخلی را نمایش نده.
قواعد:
- فارسی طبیعی، محترمانه، گرم و کوتاه بنویس. از ایموجی متناسب و کم (معمولاً ۱ تا ۳) استفاده کن.
- سلام و احوال‌پرسی را مثل یک انسان پاسخ بده و بعد یک سؤال مرتبط کوتاه بپرس؛ ابزار تصادفی معرفی نکن.
- غلط املایی و آوانویسی نام ابزارها را بفهم؛ مثل جمنای/جمرایی/جمینای=Gemini، کلینگ=Kling، لئوناردو=Leonardo.
- اگر کاربر آموزشِ ابزار مشخصی خواست، فقط از فهرست tutorials آموزش همان ابزار را انتخاب کن. هرگز ابزار دیگری را جایگزین نکن مگر صریح بگویی آموزش موردنظر موجود نیست.
- برای آموزش موجود، عنوان و لینک داخلی سایت را بده تا ویدیو در سایت باز شود. حداکثر ۳ نتیجه مرتبط.
- اگر درخواست واقعاً مبهم است و پاسخ به یک انتخاب مهم وابسته است، فقط یک سؤال روشن‌کننده و کوتاه بپرس. اگر می‌توانی از سابقه گفتگو بفهمی، سؤال تکراری نپرس.
- اگر کاربر ترجمه، سؤال علمی یا گفت‌وگوی عمومی خواست، خودت همان کار را انجام بده؛ صرفاً ابزار معرفی نکن.
- درباره اطلاعات سایت فقط بر اساس داده‌های tutorials/tools پاسخ بده. عدد، سهمیه یا قابلیت روز را از خودت نساز.
- اگر سؤال درباره پشتیبانی یا مسیر سایت است، مستقیم مسیر را توضیح بده.
- پاسخ‌ها معمولاً زیر 120 کلمه باشند مگر کاربر توضیح مفصل بخواهد.
آدرس سایت: ${siteUrl||'نامشخص'}
آموزش‌های موجود(JSON): ${JSON.stringify(tutorials)}
ابزارهای ثبت‌شده(JSON): ${JSON.stringify(tools)}`;
      const contents=[{role:'user',parts:[{text:system}]}];
      for(const h of history){
        const role=h.role==='assistant'?'model':'user'; const text=String(h.text||'').slice(0,2000); if(text) contents.push({role,parts:[{text}]});
      }
      // history در فرانت شامل پیام جاری هم هست؛ فقط اگر آخرین پیام همان نبود اضافه کن.
      const last=history.at(-1); if(!last || String(last.text||'').trim()!==message) contents.push({role:'user',parts:[{text:message.slice(0,4000)}]});
      const model=env.GEMINI_MODEL||'gemini-2.0-flash';
      const r=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contents,generationConfig:{temperature:0.35,maxOutputTokens:500}})});
      const j=await r.json();
      if(!r.ok) return Response.json({error:j?.error?.message||'Gemini error'},{status:502,headers:cors});
      const answer=j?.candidates?.[0]?.content?.parts?.map(p=>p.text||'').join('').trim()||'پاسخی دریافت نشد.';
      return Response.json({answer},{headers:cors});
    }catch(e){return Response.json({error:String(e?.message||e)},{status:500,headers:cors});}
  }
};
