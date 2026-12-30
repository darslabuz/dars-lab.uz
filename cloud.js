// O‘qituvchi akkaunti, qurilmalararo sinxronlash, maktab, material ulashish va direktor ko‘rinishi.
// index.html va planner.js dagi db, K, load, persist, renderAll, esc, toast, API_BASE global qiymatlaridan foydalanadi.
(function(){
'use strict';
const META='darslab_cloud',OWNER='darslab_owner',BACKUP='darslab_mvp_backup';
const $=id=>document.getElementById(id);
const readMeta=()=>{try{return JSON.parse(localStorage.getItem(META))||{}}catch{return{}}};
let meta=readMeta(),school=null,shares=[],changes=0,timer=null,pushing=false,conflict=null,status='';
const save=()=>localStorage.setItem(META,JSON.stringify(meta));
const empty=()=>({lessons:[],plans:[],assessments:[],resources:[],reflections:[]});

async function api(path,method,body){
  let r;
  try{r=await fetch(API_BASE+'/api/t/'+path,{method:method||'GET',headers:Object.assign({'Content-Type':'application/json'},meta.token?{Authorization:'Bearer '+meta.token}:{}),body:body?JSON.stringify(body):undefined})}
  catch{throw Object.assign(Error('Internet aloqasi yo‘q.'),{offline:true})}
  const j=await r.json().catch(()=>({}));
  if(r.ok)return j;
  if(r.status===401&&meta.token&&path!=='login'&&path!=='password'&&path!=='delete'){meta.token='';save();school=null;render();toast('Sessiya tugadi. Qayta kiring. Ma’lumotlaringiz shu qurilmada turibdi.')}
  throw Object.assign(Error(j.error||'Server bilan aloqa bo‘lmadi.'),{status:r.status,body:j});
}

// ---------- Sinxronlash ----------
function setStatus(s){
  status=s;const el=document.querySelector('.top .status');
  if(el)el.textContent=meta.token?'● '+(s||'Sinxronlangan'):'● Mahalliy ish maydoni faol';
  const line=$('syncState');if(line)line.textContent=s||'Sinxronlangan';
}
function apply(data){
  db=data&&Array.isArray(data.lessons)?data:empty();
  localStorage.setItem(K,JSON.stringify(db));
  currentDraft=null;$('lessonEditor').innerHTML='';renderAll();
}
function schedule(){clearTimeout(timer);if(meta.token&&!conflict)timer=setTimeout(push,2000)}
async function push(){
  if(!meta.token||!meta.dirty||conflict)return true;
  if(pushing){schedule();return false}
  pushing=true;const mark=changes;setStatus('Saqlanmoqda…');
  try{
    const j=await api('sync','PUT',{base:meta.version||0,data:db});
    meta.version=j.version;meta.dirty=mark!==changes;save();setStatus('');
    if(meta.dirty)schedule();return true;
  }catch(e){
    if(e.status===409)showConflict(e.body);
    else setStatus(e.offline?'Oflayn: keyinroq saqlanadi':'Saqlanmadi: '+e.message);
    return false;
  }finally{pushing=false}
}
async function pull(){
  if(!meta.token||conflict||pushing)return;
  try{
    const j=await api('sync?since='+(meta.version||0));
    if(j.data){
      if(meta.dirty)return showConflict(j);
      meta.version=j.version;save();apply(j.data);setStatus('');
    }else if(meta.dirty)await push();else setStatus('');
  }catch(e){if(e.offline)setStatus('Oflayn')}
}
function showConflict(server){
  conflict=server;setStatus('Ikki xil nusxa bor');
  ask('Ikki xil nusxa topildi','Boshqa qurilmada ham o‘zgarish qilingan. Qaysi nusxa qolsin? Ikkinchisi almashtiriladi.',[
    ['Akkauntdagini olish',()=>{localStorage.setItem(BACKUP,JSON.stringify(db));meta.version=conflict.version;meta.dirty=false;const data=conflict.data;conflict=null;save();apply(data);render()}],
    ['Bu qurilmadagini yuklash',()=>{meta.version=conflict.version;meta.dirty=true;conflict=null;save();render();push()}]
  ]);
}
// Oddiy tanlov oynasi (planner.js dagi <dialog>).
function ask(title,text,choices){
  const d=$('plDialog');if(d.contains($('toast')))document.body.appendChild($('toast'));
  d.innerHTML='<div class="pl-dhead" style="--c:#6d54ad"><b>'+esc(title)+'</b></div><div class="pl-dbody"><p style="white-space:pre-wrap">'+esc(text)+'</p><div class="pl-inline">'+choices.map((c,i)=>'<button data-choice="'+i+'">'+esc(c[0])+'</button>').join('')+'</div></div>';
  d.querySelectorAll('[data-choice]').forEach(b=>b.onclick=()=>{d.close();choices[b.dataset.choice][1]()});
  if(!d.open)d.showModal();
}

// ---------- Kirish va chiqish ----------
async function signedIn(j,upload){
  const owner=localStorage.getItem(OWNER),login=j.login;
  meta={token:j.token,login,name:j.name,version:0,dirty:false};
  let server;
  try{server=await api('sync?since=0')}catch(e){meta={};toast(e.message);return render()}
  const finish=(data,dirty)=>{
    localStorage.setItem(OWNER,login);meta.version=server.version;meta.dirty=dirty;save();
    if(data!==undefined)apply(data);
    if(dirty)push();else setStatus('');
    refresh();if(j.recovery)showRecovery(j.recovery);else toast('Xush kelibsiz, '+j.name+'!');
  };
  // Boshqa odamning shu qurilmada qolgan ma’lumotlari hech qachon bu akkauntga yuklanmaydi.
  if(owner&&owner!==login)return finish(server.data||empty(),false);
  if(!server.data)return upload||owner===login?finish(undefined,true):(localStorage.setItem(BACKUP,JSON.stringify(db)),finish(empty(),false));
  // Qurilma bo‘sh bo‘lsa, tanlashga hojat yo‘q.
  if(!['lessons','plans','assessments','resources','reflections','classes','templates','standards'].some(k=>(db[k]||[]).length))return finish(server.data,false);
  if(owner===login&&!meta.dirty){
    const same=JSON.stringify(db)===JSON.stringify(server.data);
    if(same)return finish(undefined,false);
  }
  ask('Qaysi ma’lumotlar qolsin?','Akkauntingizda saqlangan ma’lumotlar bor, bu qurilmada ham darslar yoki rejalar bo‘lishi mumkin.',[
    ['Akkauntdagini olish',()=>{localStorage.setItem(BACKUP,JSON.stringify(db));finish(server.data,false)}],
    ['Bu qurilmadagini yuklash',()=>finish(undefined,true)],
    ['Bekor qilish',()=>{api('logout','POST',{}).catch(()=>{});meta={};save();render()}]
  ]);
}
function showRecovery(code){
  ask('Tiklash kodingizni yozib oling','Parolni unutsangiz, faqat shu kod bilan tiklaysiz. U boshqa ko‘rsatilmaydi.\n\n'+code.match(/.{1,4}/g).join('-'),[['Yozib oldim',()=>{}]]);
}
async function wipe(){
  db=empty();currentDraft=null;$('lessonEditor').innerHTML='';
  localStorage.setItem(K,JSON.stringify(db));localStorage.removeItem(BACKUP);localStorage.removeItem(OWNER);
  await Promise.all([window.clearPlannerFiles(),DarsSlides.clearImages()]);renderAll();
}
async function logout(){
  const saved=await push();
  if(!saved&&meta.dirty&&!confirm('Oxirgi o‘zgarishlar akkauntga saqlanmadi. Baribir chiqilsinmi?'))return;
  const remove=confirm('Bu qurilmadagi darslar va rejalar ham o‘chirilsinmi?\n\nUmumiy kompyuterda “OK”ni bosing. Akkauntdagi nusxa saqlanib qoladi.');
  api('logout','POST',{}).catch(()=>{});
  clearTimeout(timer);meta={};conflict=null;school=null;shares=[];save();
  if(remove)await wipe();
  setStatus('');render();toast('Akkauntdan chiqdingiz.');
}

// ---------- Sahifalar ----------
const KIND={lesson:'AI dars',template:'Shablon',unit:'Mavzu bo‘limi'};
function renderAccount(){
  const box=$('accountBox');if(!box)return;
  // Forma to‘ldirilayotganda qayta chizib, yozilgan matnni o‘chirmaymiz.
  const state=meta.token?'in':'out';if(box.dataset.state===state&&state==='out')return;box.dataset.state=state;
  if(!meta.token){
    box.innerHTML='<div class="split"><form class="panel" data-form="login"><h3>Kirish</h3><div class="field"><label>Login</label><input name="login" autocomplete="username" required></div><div class="field"><label>Parol</label><input name="password" type="password" autocomplete="current-password" required></div><button class="btn">Kirish</button>'
      +'<details style="margin-top:14px"><summary>Parolni unutdim</summary><div class="field"><label>Tiklash kodi</label><input name="recovery" autocomplete="off"></div><div class="field"><label>Yangi parol</label><input name="next" type="password" autocomplete="new-password"></div><button class="btn secondary" type="button" data-cloud="recover">Parolni tiklash</button></details></form>'
      +'<form class="panel" data-form="register"><h3>Yangi akkaunt</h3><p class="hint">Faqat taklif bilan. Maktab kodini direktordan, direktor esa administrator kodini oladi. Maktab kodi bilan kirsangiz, direktor haftalik rejangizni ko‘ra oladi.</p><div class="field"><label>Taklif kodi</label><input name="invite" autocomplete="off" required></div><div class="field"><label>Ismingiz</label><input name="name" autocomplete="name" required></div><div class="field"><label>Login (lotin harfi va raqam)</label><input name="login" autocomplete="username" required></div><div class="field"><label>Parol</label><input name="password" type="password" autocomplete="new-password" required></div>'
      +'<label class="pl-check"><input type="checkbox" name="upload" checked> Bu qurilmadagi darslar va rejalarni akkauntga yuklash</label>'
      +'<label class="pl-check"><input type="checkbox" name="agree" required> Ismim va dars materiallarim serverda saqlanishiga roziman. O‘quvchilarning shaxsiy ma’lumotlarini kiritmayman.</label><button class="btn">Akkaunt ochish</button></form></div>';
    return;
  }
  box.innerHTML='<div class="panel"><h3>'+esc(meta.name)+'</h3><p class="hint">Login: '+esc(meta.login)+' · <span id="syncState">'+esc(status||'Sinxronlangan')+'</span></p><div class="pl-inline"><button data-cloud="sync">Hozir sinxronlash</button><button data-cloud="logout">Chiqish</button>'+(localStorage.getItem(BACKUP)?'<button data-cloud="restore">Almashtirilgan nusxani tiklash</button>':'')+'</div><p class="hint">Darslar, rejalar va baholashlar sinxronlanadi. Biriktirilgan fayllar va taqdimot rasmlari faqat shu qurilmada qoladi.</p></div>'
    +'<div class="split" style="margin-top:14px"><form class="panel" data-form="password"><h3>Parolni o‘zgartirish</h3><div class="field"><label>Joriy parol</label><input name="current" type="password" autocomplete="current-password" required></div><div class="field"><label>Yangi parol</label><input name="next" type="password" autocomplete="new-password" required></div><button class="btn">O‘zgartirish</button></form>'
    +'<form class="panel" data-form="delete"><h3>Akkauntni o‘chirish</h3><p class="hint">Serverdagi barcha ma’lumotlaringiz va ulashgan materiallaringiz o‘chadi. Qaytarib bo‘lmaydi.</p><div class="field"><label>Joriy parol</label><input name="current" type="password" autocomplete="current-password" required></div><button class="btn secondary">Akkauntni o‘chirish</button></form></div>';
}
function shareOptions(){
  const opt=(kind,id,label)=>'<option value="'+kind+':'+esc(id)+'">'+KIND[kind]+' — '+esc(label)+'</option>';
  return db.lessons.map(x=>opt('lesson',x.id,x.topic)).join('')+(db.templates||[]).map(x=>opt('template',x.id,x.name)).join('')+(db.units||[]).map(x=>opt('unit',x.id,x.name)).join('');
}
function renderSchool(){
  const box=$('schoolBox');if(!box)return;
  if(!meta.token){box.innerHTML='<div class="pl-empty"><h3>Hamkasblar bilan ishlash uchun akkauntga kiring</h3><p>Maktab yarating yoki taklif kodi bilan qo‘shiling, so‘ng dars va shablonlarni ulashing.</p><button class="btn" data-cloud="goaccount">Akkauntga kirish</button></div>';return}
  if(!school){
    box.innerHTML='<div class="split"><form class="panel" data-form="join"><h3>Maktabga qo‘shilish</h3><p class="hint">Qo‘shilsangiz, maktab direktori haftalik dars rejangizni ko‘ra oladi.</p><div class="field"><label>Taklif kodi</label><input name="code" autocomplete="off" required></div><button class="btn">Qo‘shilish</button></form>'
      +'<form class="panel" data-form="create"><h3>Maktab yaratish</h3><p class="hint">Yaratgan odam direktor bo‘ladi: taklif kodini beradi va o‘qituvchilarning haftalik rejasini ko‘radi.</p><div class="field"><label>Maktab nomi</label><input name="name" required></div><button class="btn">Yaratish</button></form></div>';
    return;
  }
  const director=school.role==='director';
  box.innerHTML='<div class="panel"><h3>'+esc(school.name)+'</h3><p class="hint">'+(director?'Siz direktorsiz.':'Siz o‘qituvchisiz. Direktor haftalik dars rejangizni ko‘ra oladi.')+'</p>'
    +(school.code?'<div class="pl-inline"><span>Taklif kodi: <b class="pl-code">'+esc(school.code)+'</b></span><button data-cloud="newcode">Kodni yangilash</button></div>':'')
    +'<div class="list">'+school.members.map(m=>'<div class="item"><div><b>'+esc(m.name)+(m.me?' (siz)':'')+'</b><small>'+(m.role==='director'?'Direktor':'O‘qituvchi')+(m.login?' · '+esc(m.login):'')+'</small></div><div class="actions">'+(director&&!m.me?'<button data-cloud="view" data-id="'+m.id+'">Haftalik rejasi</button><button data-cloud="remove" data-id="'+m.id+'">Chiqarish</button>':'')+'</div></div>').join('')+'</div>'
    +'<div class="pl-inline"><button data-cloud="leave">Maktabdan chiqish</button></div></div>'
    +'<div class="panel" style="margin-top:14px"><h3>Umumiy materiallar</h3><div class="pl-inline"><select id="shareItem" aria-label="Ulashiladigan material">'+(shareOptions()||'<option value="">Ulashadigan material yo‘q</option>')+'</select><button data-cloud="share">Ulashish</button></div>'
    +'<div class="list">'+(shares.map(s=>'<div class="item"><div><b>'+esc(s.title)+'</b><small>'+esc(KIND[s.kind]||'')+' · '+esc(s.author)+' · '+esc(String(s.at).slice(0,10))+'</small></div><div class="actions">'+(s.mine?'':'<button data-cloud="take" data-id="'+s.id+'">Menga olish</button>')+(s.canDelete?'<button data-cloud="unshare" data-id="'+s.id+'">O‘chirish</button>':'')+'</div></div>').join('')||'<div class="empty">Hozircha ulashilgan material yo‘q.</div>')+'</div></div><div id="teacherView"></div>';
}
const render=()=>{renderAccount();renderSchool();setStatus(status)};
async function refresh(){
  render();if(!meta.token)return;
  try{const me=await api('me');school=me.school;shares=school?(await api('school/shares')).items:[];render()}catch(e){if(!e.offline)toast(e.message)}
}

// ---------- Ulashish ----------
function pack(kind,id){
  if(kind==='lesson'){const l=db.lessons.find(x=>x.id===id);return l&&{title:l.topic,data:l}}
  if(kind==='template'){const t=db.templates.find(x=>x.id===id);return t&&{title:t.name,data:{name:t.name,text:t.text}}}
  const u=db.units.find(x=>x.id===id);if(!u)return null;
  const lessons=Object.entries(db.cells).filter(([,c])=>c.unitId===id).sort(([a],[b])=>a.localeCompare(b)).map(([,c])=>({title:c.title,text:c.text,links:c.links}));
  return{title:u.name,data:{name:u.name,lessons}};
}
// Hamkasbdan kelgan ma’lumotga ishonilmaydi: faqat kerakli maydonlar matn sifatida, yangi id bilan olinadi.
const str=(v,n)=>typeof v==='string'?v.slice(0,n||4000):'';
const arr=(v,n)=>Array.isArray(v)?v.slice(0,n||30):[];
const obj=v=>v&&typeof v==='object'?v:{};
const texts=v=>Object.fromEntries(Object.entries(obj(v)).slice(0,10).map(([k,x])=>[str(k,80),str(x)]).filter(([k])=>k&&k!=='__proto__'));
const links=v=>arr(v,10).map(l=>({title:str(obj(l).title,200),url:str(obj(l).url,1000)})).filter(l=>safeUrl(l.url));
async function take(id){
  const j=await api('school/share?id='+id),d=obj(j.data);
  if(j.kind==='lesson'){
    const l={id:crypto.randomUUID(),created:new Date().toISOString(),status:'saved'};
    for(const k of ['edu','subject','grade','topic','duration','approach','level','needs','goals','activities','assessment','cover'])l[k]=str(d[k]);
    l.outcomes=arr(d.outcomes).map(x=>str(x));l.criteria=arr(d.criteria).map(x=>str(x));
    l.stages=arr(d.stages).map(x=>[str(obj(x)[0],200),Number(obj(x)[1])||0]);
    l.slides=arr(d.slides,15).map(s=>({title:str(obj(s).title,150),bullets:arr(obj(s).bullets,7).map(x=>str(x,300)),note:str(obj(s).note,600),image:str(obj(s).image,300)}));
    db.lessons.unshift(l);persist();toast('Dars “Darslarim”ga qo‘shildi.');
  }else if(j.kind==='template'){
    db.templates.push({id:crypto.randomUUID(),name:str(d.name,120),text:texts(d.text)});persist();toast('Shablon qo‘shildi.');
  }else{
    const unit={name:str(d.name,120),lessons:arr(d.lessons,60).map(c=>({title:str(obj(c).title,200),text:texts(obj(c).text),links:links(obj(c).links)}))};
    if(!db.classes.length)return toast('Avval “Sinflar va jadval”da sinf qo‘shing.');
    ask('Bo‘limni qaysi sinfga qo‘shamiz?','“'+unit.name+'”: '+unit.lessons.length+' ta dars bugundan boshlab bo‘sh darslarga joylanadi.',
      [...db.classes.map(c=>[c.name,()=>{const n=window.plannerImportUnit(c.id,unit);toast(n+' ta dars haftalik rejaga joylandi.')}]),['Bekor qilish',()=>{}]]);
  }
}

let viewing={id:0,offset:0,data:null};
function drawTeacher(){
  const{data,offset}=viewing,box=$('teacherView');if(!box||!data)return;
  let week;
  try{week=window.plannerRows(data.plan,offset)}catch{week={label:'',html:'<p>Bu rejani ko‘rsatib bo‘lmadi.</p>'}}
  box.innerHTML='<div class="panel pl-preview" style="margin-top:14px"><h3>'+esc(data.name)+': haftalik reja</h3><div class="pl-inline"><button data-cloud="weekprev">‹ Oldingi hafta</button><b>'+esc(week.label)+'</b><button data-cloud="weeknext">Keyingi hafta ›</button></div><p class="hint">'+(data.updatedAt?'Oxirgi sinxronlangan: '+esc(new Date(data.updatedAt).toLocaleString('uz')):'O‘qituvchi hali reja saqlamagan.')+'</p>'+week.html+'</div>';
}

// ---------- Amallar ----------
const actions={
  goaccount(){go('account')},
  async sync(){meta.dirty?await push():await pull()},
  logout,
  restore(){
    if(!confirm('Hozirgi ma’lumotlar o‘rniga oldingi nusxa qaytarilsinmi?'))return;
    let data;try{data=JSON.parse(localStorage.getItem(BACKUP))}catch{return toast('Nusxa buzilgan.')}
    localStorage.removeItem(BACKUP);apply(data);persist();delete $('accountBox').dataset.state;renderAccount();toast('Oldingi nusxa tiklandi.');
  },
  async recover(el){
    const f=el.closest('form').elements;if(!f.login.value||!f.recovery.value||!f.next.value)return toast('Login, tiklash kodi va yangi parolni kiriting.');
    await signedIn(await api('recover','POST',{login:f.login.value,recovery:f.recovery.value,password:f.next.value}),false);
  },
  async newcode(){if(!confirm('Eski taklif kodi ishlamay qoladi. Davom etilsinmi?'))return;await api('school/code','POST',{});await refresh()},
  async leave(){if(!confirm('Maktabdan chiqilsinmi? Ulashgan materiallaringiz o‘chadi.'))return;await api('school/leave','POST',{});await refresh()},
  async remove(el){if(!confirm('O‘qituvchi maktabdan chiqarilsinmi?'))return;await api('school/remove','POST',{id:+el.dataset.id});await refresh()},
  async view(el){viewing={id:el.dataset.id,offset:0,data:await api('school/teacher?id='+encodeURIComponent(el.dataset.id))};drawTeacher();$('teacherView').scrollIntoView({behavior:'smooth'})},
  weekprev(){viewing.offset--;drawTeacher()},weeknext(){viewing.offset++;drawTeacher()},
  async share(){
    const v=$('shareItem').value;if(!v)return toast('Ulashadigan material yo‘q.');
    const kind=v.slice(0,v.indexOf(':')),item=pack(kind,v.slice(v.indexOf(':')+1));if(!item)return;
    await api('school/share','POST',{kind,title:item.title||'Nomsiz',data:item.data});await refresh();toast('Hamkasblar bilan ulashildi.');
  },
  take:el=>take(+el.dataset.id),
  async unshare(el){if(!confirm('Material umumiy ro‘yxatdan o‘chirilsinmi?'))return;await api('school/unshare','POST',{id:+el.dataset.id});await refresh()}
};
document.addEventListener('click',async e=>{
  const el=e.target.closest('[data-cloud]');if(!el)return;
  try{await actions[el.dataset.cloud](el)}catch(err){toast(err.message)}
});
document.addEventListener('submit',async e=>{
  const form=e.target.closest('[data-form]');if(!form)return;e.preventDefault();
  const kind=form.dataset.form,f=form.elements,button=form.querySelector('.btn');button.disabled=true;
  try{
    if(kind==='login'){await signedIn(await api('login','POST',{login:f.login.value,password:f.password.value}),false)}
    else if(kind==='register'){await signedIn(await api('register','POST',{name:f.name.value,login:f.login.value,password:f.password.value,invite:f.invite.value}),f.upload.checked)}
    else if(kind==='password'){await api('password','POST',{current:f.current.value,next:f.next.value});form.reset();toast('Parol o‘zgartirildi.')}
    else if(kind==='delete'){
      if(!confirm('Akkaunt va serverdagi barcha ma’lumotlar butunlay o‘chirilsinmi?'))return;
      await api('delete','POST',{current:f.current.value});meta={};school=null;save();localStorage.removeItem(OWNER);setStatus('');render();toast('Akkaunt o‘chirildi. Qurilmadagi ma’lumotlar qoldi.');
    }else{await api(kind==='join'?'school/join':'school/create','POST',kind==='join'?{code:f.code.value}:{name:f.name.value});await refresh()}
  }catch(err){toast(err.message)}finally{button.disabled=false}
});

// Har bir saqlash akkauntga ham yuboriladi.
const basePersist=window.persist;
window.persist=function(){basePersist();if(meta.token){changes++;meta.dirty=true;save();setStatus('Saqlanmoqda…');schedule()}};
const baseClear=window.clearData;
window.clearData=function(){if(meta.token)return toast('Avval “Akkaunt” bo‘limidan chiqing: aks holda akkauntdagi nusxa ham o‘chib ketadi.');baseClear()};
// Boshqa varaqda o‘zgarish bo‘lsa, eski nusxa ustidan yozib yubormaslik uchun qayta o‘qiymiz.
window.addEventListener('storage',e=>{
  if(e.key===K){db=load();currentDraft=null;$('lessonEditor').innerHTML='';renderAll()}
  else if(e.key===META){meta=readMeta();render()}
});
window.addEventListener('online',()=>meta.dirty?push():pull());
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')pull();else if(meta.dirty)push()});
document.querySelectorAll('[data-page="school"],[data-page="account"]').forEach(b=>b.addEventListener('click',refresh));
refresh();pull();
})();
