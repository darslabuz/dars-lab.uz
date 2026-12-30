// Haftalik dars rejalashtirgich: sinflar, jadval, hafta/oy ko‘rinishi, darslarni surish va nusxalash,
// bo‘limlar, shablonlar, standartlar, biriktirmalar va chop etish.
// index.html dagi db, persist, esc, toast, go, names, safeUrl global o‘zgaruvchilaridan foydalanadi.
(function(){
'use strict';
const DAYS=['Dushanba','Seshanba','Chorshanba','Payshanba','Juma','Shanba'];
const MONTHS=['yanvar','fevral','mart','aprel','may','iyun','iyul','avgust','sentabr','oktabr','noyabr','dekabr'];
const COLORS=['#6d54ad','#1f7a8c','#c0662b','#2f7d4f','#b4476a','#3b63b8','#8a6d1d','#a8483c'];
const STATUS={'':'Holat belgilanmagan',draft:'Tayyorlanmoqda',ready:'Tayyor',done:'O‘tildi'};
const MAX_FILE=5*1024*1024;
const $=id=>document.getElementById(id);
const uid=()=>crypto.randomUUID();

// ---------- Sana (mahalliy vaqt bo‘yicha) ----------
const iso=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
const date=s=>{const[y,m,d]=s.split('-').map(Number);return new Date(y,m-1,d,12)};
const addDays=(d,n)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()+n,12);
const monday=d=>addDays(d,-((d.getDay()+6)%7));
const human=d=>d.getDate()+'-'+MONTHS[d.getMonth()];
const weekOf=d=>Math.abs(Math.round((monday(d)-date('2024-01-01'))/6048e5))%2;

let view='week',anchor=new Date(),filter='';

// Eski yoki import qilingan ma’lumotlarda yangi bo‘limlar bo‘lmasligi mumkin.
function shape(){
  const list=k=>{if(!Array.isArray(db[k]))db[k]=[]},map=k=>{if(!db[k]||typeof db[k]!=='object'||Array.isArray(db[k]))db[k]={}};
  ['classes','slots','extras','units','templates','standards','plans','lessons'].forEach(list);
  ['cells','holidays','skips'].forEach(map);
  if(!Array.isArray(db.sections)||!db.sections.length)db.sections=['Maqsad','Darsning borishi','Uyga vazifa','Qaydlar'];
  if(db.cycle!==2)db.cycle=1;
}
const cls=id=>db.classes.find(c=>c.id===id);
const color=c=>COLORS.includes(c&&c.color)?c.color:COLORS[0];

// ---------- Jadvaldagi darslar ----------
function dayOccurrences(d,withHoliday){
  const day=iso(d),weekday=(d.getDay()+6)%7+1;
  if(db.holidays[day]&&!withHoliday)return[];
  const regular=db.slots.filter(s=>s.day===weekday&&(db.cycle===1||s.week===weekOf(d)));
  const extra=db.extras.filter(s=>s.date===day);
  return[...regular,...extra].filter(s=>cls(s.classId)&&!db.skips[day+'|'+s.id])
    .map(s=>({key:day+'|'+s.id,date:day,time:s.time||'',classId:s.classId,slot:s.id,extra:!!s.date}))
    .sort((a,b)=>a.time.localeCompare(b.time));
}
// Bitta sinfning berilgan darsdan boshlab ketma-ket darslari; oxirgi to‘ldirilganidan keyin ham joy qoladi.
function sequence(o,spare){
  const out=[];let d=date(o.date),found=false,last=o.date;
  for(const k in db.cells)if(k.slice(0,10)>last)last=k.slice(0,10);
  for(let i=0;i<900;i++,d=addDays(d,1)){
    let day=dayOccurrences(d,iso(d)===o.date);
    for(const x of day){
      if(x.classId!==o.classId)continue;
      if(x.key===o.key)found=true;
      if(found)out.push(x);
    }
    if(found&&iso(d)>last&&out.filter(x=>x.date>last).length>=(spare||1))break;
  }
  return out;
}
const lastFilled=seq=>{for(let i=seq.length-1;i>=0;i--)if(db.cells[seq[i].key])return i;return-1};
// Shu darsdan boshlab hammasini k ta keyingi darsga suradi, bo‘shagan darslar bo‘sh qoladi.
function bump(o,k){
  k=k||1;
  const seq=sequence(o,k+1),n=lastFilled(seq);
  if(n<0)return false;
  if(n+k>=seq.length){toast('Jadvalda surish uchun keyingi dars topilmadi.');return false}
  for(let i=n;i>=0;i--){
    if(db.cells[seq[i].key])db.cells[seq[i+k].key]=db.cells[seq[i].key];else delete db.cells[seq[i+k].key];
  }
  for(let i=0;i<k;i++)delete db.cells[seq[i].key];
  return true;
}
// Keyingi darslarni bitta oldinga tortadi.
function pull(o){
  if(db.cells[o.key]&&!confirm('Bu darsdagi reja o‘chib, keyingilari o‘rniga suriladi. Davom etilsinmi?'))return false;
  const seq=sequence(o),n=lastFilled(seq);
  for(let i=1;i<=Math.max(n,0);i++){
    if(db.cells[seq[i].key])db.cells[seq[i-1].key]=db.cells[seq[i].key];else delete db.cells[seq[i-1].key];
  }
  if(n>0)delete db.cells[seq[n].key];else delete db.cells[o.key];
  return true;
}
const occurrence=key=>dayOccurrences(date(key.slice(0,10)),true).find(o=>o.key===key);
const clone=x=>JSON.parse(JSON.stringify(x));

// ---------- Fayllar (IndexedDB) ----------
function files(mode,work){
  return new Promise((ok,fail)=>{
    const open=indexedDB.open('darslab_files',1);
    open.onupgradeneeded=()=>open.result.createObjectStore('f');
    open.onerror=()=>fail(open.error);
    open.onsuccess=()=>{const h=open.result,tx=h.transaction('f',mode),req=work(tx.objectStore('f'));tx.oncomplete=()=>{h.close();ok(req&&req.result)};tx.onerror=tx.onabort=()=>{h.close();fail(tx.error)}};
  });
}

// ---------- Hafta va oy ko‘rinishi ----------
function card(o){
  const c=cls(o.classId),cell=db.cells[o.key],unit=cell&&db.units.find(u=>u.id===cell.unitId);
  const marks=cell?[(cell.files||[]).length?'📎 '+cell.files.length:'',(cell.links||[]).length?'🔗 '+cell.links.length:'',(cell.standards||[]).length?'◎ '+cell.standards.length:'',cell.lessonId?'✦ AI dars':''].filter(Boolean).join('  '):'';
  const first=cell?db.sections.map(s=>(cell.text||{})[s]).find(Boolean)||'':'';
  return '<button class="pl-card'+(cell?'':' blank')+'" draggable="'+(cell?'true':'false')+'" data-act="open" data-key="'+esc(o.key)+'" style="--c:'+color(c)+'">'
    +'<span class="pl-head"><b>'+esc(c.name)+'</b><i>'+esc(o.time)+(o.extra?' · qo‘shimcha':'')+'</i></span>'
    +(cell?'<span class="pl-title">'+esc(cell.title||'Sarlavhasiz')+'</span>'+(first?'<span class="pl-text">'+esc(first)+'</span>':'')
      +(unit?'<span class="pl-unit">'+esc(unit.name)+'</span>':'')
      +((cell.status||marks)?'<span class="pl-foot">'+(cell.status?'<em class="st-'+esc(cell.status)+'">'+esc(STATUS[cell.status]||'')+'</em>':'')+'<small>'+esc(marks)+'</small></span>':'')
    :'<span class="pl-add">＋ Reja qo‘shish</span>')+'</button>';
}
const shown=d=>dayOccurrences(d).filter(o=>!filter||o.classId===filter);
function weekHtml(){
  const start=monday(anchor),today=iso(new Date());
  return '<div class="pl-week">'+DAYS.map((name,i)=>{
    const d=addDays(start,i),day=iso(d),holiday=db.holidays[day];
    const tasks=db.plans.filter(p=>p.date===day).map(p=>'<div class="pl-task">• '+esc(p.title)+'</div>').join('');
    return '<div class="pl-day'+(day===today?' today':'')+(holiday?' off':'')+'">'
      +'<div class="pl-dayhead"><span><b>'+name+'</b><small>'+human(d)+'</small></span><button title="Kun sozlamalari" aria-label="'+name+' sozlamalari" data-act="day" data-date="'+day+'">⋯</button></div>'
      +(holiday?'<div class="pl-holiday">'+esc(holiday)+'</div>':shown(d).map(card).join('')||'<div class="pl-none">Dars yo‘q</div>')+tasks+'</div>';
  }).join('')+'</div>';
}
function monthHtml(){
  const first=new Date(anchor.getFullYear(),anchor.getMonth(),1,12),start=monday(first),today=iso(new Date());
  let out='<div class="pl-month">'+DAYS.map(d=>'<div class="pl-mname">'+d.slice(0,2)+'</div>').join('');
  for(let w=0;w<6;w++){
    if(w&&addDays(start,w*7).getMonth()!==anchor.getMonth())break;
    for(let i=0;i<6;i++){
      const d=addDays(start,w*7+i),day=iso(d),list=shown(d);
      out+='<button class="pl-mday'+(d.getMonth()!==anchor.getMonth()?' dim':'')+(day===today?' today':'')+'" data-act="goweek" data-date="'+day+'"><b>'+d.getDate()+'</b>'
        +(db.holidays[day]?'<span class="pl-holiday">'+esc(db.holidays[day])+'</span>':list.map(o=>{const cell=db.cells[o.key];return '<span class="pl-chip" style="--c:'+color(cls(o.classId))+'">'+esc(cell?cell.title||'Sarlavhasiz':cls(o.classId).name)+'</span>'}).join(''))+'</button>';
    }
  }
  return out+'</div>';
}
function renderWeek(){
  const box=$('plannerBoard');if(!box)return;
  if(!db.classes.length||!(db.slots.length||db.extras.length)){
    box.innerHTML='<div class="pl-empty"><h3>Dars jadvalingizni tuzing</h3><p>Avval sinf va fanlarni, so‘ng haftalik dars vaqtlarini kiriting. Keyin har bir darsga reja yozasiz.</p><div class="actions"><button class="btn" data-act="goclasses">Sinf va jadval qo‘shish</button><button class="btn secondary" data-act="sample">Namuna jadval bilan boshlash</button></div></div>';
    $('plannerRange').textContent='';return;
  }
  const start=monday(anchor);
  $('plannerRange').textContent=view==='week'?human(start)+' – '+human(addDays(start,5))+', '+addDays(start,5).getFullYear()+(db.cycle===2?' · '+(weekOf(start)+1)+'-hafta':''):MONTHS[anchor.getMonth()]+' '+anchor.getFullYear();
  box.innerHTML=view==='week'?weekHtml():monthHtml();
}
function renderFilter(){
  const s=$('plannerFilter');if(!s)return;
  s.innerHTML='<option value="">Barcha sinflar</option>'+db.classes.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name)+'</option>').join('');
  if(!cls(filter))filter='';s.value=filter;
  document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('on',b.dataset.view===view));
}

// ---------- Sinflar va jadval ----------
function renderClasses(){
  const box=$('classList');if(!box)return;
  box.innerHTML=db.classes.map(c=>{
    const slots=db.slots.filter(s=>s.classId===c.id).sort((a,b)=>(a.week-b.week)||(a.day-b.day)||a.time.localeCompare(b.time));
    return '<div class="pl-class" style="--c:'+color(c)+'"><div class="pl-classhead"><div><b>'+esc(c.name)+'</b><small>'+esc([c.subject,c.grade].filter(Boolean).join(' · '))+'</small></div><button data-act="delclass" data-id="'+esc(c.id)+'">Sinfni o‘chirish</button></div>'
      +'<div class="pl-slots">'+(slots.map(s=>'<span>'+(db.cycle===2?(s.week+1)+'-hafta · ':'')+DAYS[s.day-1]+' '+esc(s.time)+'<button aria-label="Vaqtni o‘chirish" data-act="delslot" data-id="'+esc(s.id)+'">×</button></span>').join('')||'<small>Hali dars vaqti kiritilmagan.</small>')+'</div>'
      +'<div class="pl-inline"><select data-f="day" aria-label="Hafta kuni">'+DAYS.map((d,i)=>'<option value="'+(i+1)+'">'+d+'</option>').join('')+'</select><input type="time" data-f="time" value="08:00" aria-label="Boshlanish vaqti">'
      +(db.cycle===2?'<select data-f="week" aria-label="Hafta"><option value="0">1-hafta</option><option value="1">2-hafta</option></select>':'')+'<button class="btn" data-act="addslot" data-id="'+esc(c.id)+'">Vaqt qo‘shish</button></div></div>';
  }).join('')||'<div class="empty">Hozircha sinf yo‘q.</div>';
  $('cycle').value=db.cycle;
  $('sectionNames').value=db.sections.join('\n');
}

// ---------- Bo‘limlar, shablonlar, standartlar ----------
const classOptions=sel=>db.classes.map(c=>'<option value="'+esc(c.id)+'"'+(c.id===sel?' selected':'')+'>'+esc(c.name)+'</option>').join('');
function renderLibrary(){
  if(!$('unitList'))return;
  const keep=$('unitClass').value;$('unitClass').innerHTML=classOptions(keep);
  $('unitList').innerHTML=db.units.map(u=>{
    const c=cls(u.classId),items=Object.entries(db.cells).filter(([,v])=>v.unitId===u.id).sort();
    return '<div class="item"><div><b>'+esc(u.name)+'</b><small>'+esc(c?c.name:'Sinf o‘chirilgan')+' · '+items.length+' ta dars</small>'
      +(items.length?'<small>'+items.map(([k,v])=>esc(k.slice(0,10)+' — '+(v.title||'Sarlavhasiz'))).join('<br>')+'</small>':'')+'</div><div class="actions"><button data-act="delunit" data-id="'+esc(u.id)+'">O‘chirish</button></div></div>';
  }).join('')||'<div class="empty">Hozircha bo‘lim yo‘q.</div>';
  $('tplFields').innerHTML=db.sections.map(s=>'<div class="field full"><label>'+esc(s)+'</label><textarea data-sec="'+esc(s)+'"></textarea></div>').join('');
  $('tplList').innerHTML=db.templates.map(t=>'<div class="item"><div><b>'+esc(t.name)+'</b><small>'+esc(Object.keys(t.text||{}).join(' · '))+'</small></div><div class="actions"><button data-act="deltpl" data-id="'+esc(t.id)+'">O‘chirish</button></div></div>').join('')||'<div class="empty">Hozircha shablon yo‘q.</div>';
}
function renderStandards(){
  if(!$('stdList'))return;
  const s=$('stdClass'),keep=s.value;s.innerHTML='<option value="">Barcha sinflar</option>'+classOptions(keep);s.value=cls(keep)?keep:'';
  const count={};
  for(const[k,v]of Object.entries(db.cells)){
    const o=occurrence(k);if(s.value&&(!o||o.classId!==s.value))continue;
    for(const code of v.standards||[])count[code]=(count[code]||0)+1;
  }
  const covered=db.standards.filter(x=>count[x.code]).length;
  $('stdSummary').textContent=db.standards.length?db.standards.length+' ta standartdan '+covered+' tasi darslarga biriktirilgan.':'';
  $('stdList').innerHTML=db.standards.map(x=>'<div class="item"><div><b>'+esc(x.code)+'</b><small>'+esc(x.text)+'</small></div><div class="actions"><span class="pill'+(count[x.code]?'':' zero')+'">'+(count[x.code]||0)+' ta dars</span><button data-act="delstd" data-id="'+esc(x.code)+'">O‘chirish</button></div></div>').join('')||'<div class="empty">Standartlar ro‘yxati bo‘sh.</div>';
}
function renderPlanner(){shape();renderFilter();renderWeek();renderClasses();renderLibrary();renderStandards()}

// ---------- Dars oynasi ----------
let editing=null;
function dialog(html){
  const d=$('plDialog'),t=$('toast');
  // Xabar oyna ichida turgan bo‘lsa, qayta chizishda o‘chib ketmasin.
  if(d.contains(t))document.body.appendChild(t);
  d.innerHTML=html;if(!d.open)d.showModal();d.scrollTop=0;return d;
}
const close=()=>{const d=$('plDialog');if(d.open)d.close();editing=null};
function openCell(key){
  const o=occurrence(key);if(!o)return;
  const c=cls(o.classId),stored=db.cells[key];
  editing={o,cell:stored?clone(stored):{title:'',text:{},status:'',unitId:'',lessonId:'',links:[],files:[],standards:[]},added:[]};
  drawCell();
}
function drawCell(){
  const{o,cell}=editing,c=cls(o.classId),d=date(o.date);
  const units=db.units.filter(u=>u.classId===o.classId);
  // Nomi o‘zgartirilgan bo‘limlardagi eski matn ham yo‘qolmasin.
  const sections=[...db.sections,...Object.keys(cell.text||{}).filter(k=>cell.text[k]&&!db.sections.includes(k))];
  dialog('<div class="pl-dhead" style="--c:'+color(c)+'"><div><b>'+esc(c.name)+'</b><small>'+DAYS[(d.getDay()+6)%7]+', '+human(d)+' '+esc(o.time)+'</small></div><button data-act="close" aria-label="Yopish">✕</button></div>'
  +'<div class="pl-dbody">'
  +'<div class="field"><label>Dars mavzusi</label><input id="cTitle" value="'+esc(cell.title)+'"></div>'
  +'<div class="pl-row"><div class="field"><label>Holat</label><select id="cStatus">'+Object.entries(STATUS).map(([v,t])=>'<option value="'+v+'"'+(cell.status===v?' selected':'')+'>'+t+'</option>').join('')+'</select></div>'
  +'<div class="field"><label>Bo‘lim</label><select id="cUnit"><option value="">—</option>'+units.map(u=>'<option value="'+esc(u.id)+'"'+(cell.unitId===u.id?' selected':'')+'>'+esc(u.name)+'</option>').join('')+'</select></div>'
  +'<div class="field"><label>Shablon qo‘llash</label><select id="cTpl" data-act="tpl"><option value="">—</option>'+db.templates.map(t=>'<option value="'+esc(t.id)+'">'+esc(t.name)+'</option>').join('')+'</select></div>'
  +'<div class="field"><label>Saqlangan AI dars</label><select id="cLesson" data-act="lesson"><option value="">—</option>'+db.lessons.map(l=>'<option value="'+esc(l.id)+'"'+(cell.lessonId===l.id?' selected':'')+'>'+esc(l.topic)+'</option>').join('')+'</select></div></div>'
  +'<div class="pl-inline">'+(cell.lessonId&&db.lessons.some(l=>l.id===cell.lessonId)?'<button data-act="openlesson">Dars ishlanmasi va taqdimotni ochish</button>':'<button data-act="ai">✦ AI bilan dars tuzish</button>')+'</div>'
  +sections.map(s=>'<div class="field"><label>'+esc(s)+'</label><textarea data-sec="'+esc(s)+'">'+esc((cell.text||{})[s]||'')+'</textarea></div>').join('')
  +'<h4>Havola va fayllar</h4><div class="pl-att">'
  +(cell.links||[]).map((l,i)=>'<span>'+(safeUrl(l.url)?'<a href="'+esc(l.url)+'" target="_blank" rel="noopener noreferrer">🔗 '+esc(l.title||l.url)+'</a>':esc(l.title))+'<button aria-label="Havolani olib tashlash" data-act="dellink" data-id="'+i+'">×</button></span>').join('')
  +(cell.files||[]).map((f,i)=>'<span><button data-act="getfile" data-id="'+i+'">📎 '+esc(f.name)+'</button><button aria-label="Faylni olib tashlash" data-act="delfile" data-id="'+i+'">×</button></span>').join('')+'</div>'
  +'<div class="pl-inline"><input id="cLinkTitle" placeholder="Havola nomi"><input id="cLinkUrl" placeholder="https://..."><button data-act="addlink">Havola qo‘shish</button><label class="pl-file">Fayl biriktirish<input type="file" id="cFile" data-act="file" hidden></label></div>'
  +(db.standards.length?'<h4>Standartlar</h4><div class="pl-stds">'+db.standards.map(x=>'<label><input type="checkbox" value="'+esc(x.code)+'"'+((cell.standards||[]).includes(x.code)?' checked':'')+'><span><b>'+esc(x.code)+'</b> '+esc(x.text)+'</span></label>').join('')+'</div>':'')
  +'<details><summary>Ko‘chirish, surish, nusxalash</summary><div class="pl-inline"><button data-act="bump">Keyingi darsga surish</button><button data-act="extend">Keyingi darsda davom ettirish</button><button data-act="pull">Keyingilarini shu yerga tortish</button></div>'
  +'<div class="pl-inline"><input type="date" id="cDate" value="'+o.date+'" aria-label="Sana"><select id="cClass" aria-label="Sinf">'+classOptions(o.classId)+'</select><button data-act="move">Ko‘chirish</button><button data-act="copy">Nusxalash</button></div>'
  +'<div class="pl-inline"><button data-act="skip">Shu kungi darsni jadvaldan olib tashlash</button></div></details>'
  +'</div><div class="pl-dfoot"><button class="btn secondary" data-act="erase">Rejani o‘chirish</button><button class="btn" data-act="save">Saqlash</button></div>');
}
function collect(){
  const{cell}=editing;
  cell.title=$('cTitle').value.trim();cell.status=$('cStatus').value;cell.unitId=$('cUnit').value;
  cell.text={};$('plDialog').querySelectorAll('textarea[data-sec]').forEach(t=>{if(t.value.trim())cell.text[t.dataset.sec]=t.value});
  cell.standards=[...$('plDialog').querySelectorAll('.pl-stds input:checked')].map(x=>x.value);
  return cell;
}
const isEmpty=c=>!c.title&&!c.status&&!c.unitId&&!c.lessonId&&!Object.keys(c.text||{}).length&&!(c.links||[]).length&&!(c.files||[]).length&&!(c.standards||[]).length;
// Oynadagi o‘zgarishlarni saqlaydi; surish va ko‘chirishdan oldin ham chaqiriladi.
function commit(){
  const cell=collect(),key=editing.o.key;
  if(isEmpty(cell))delete db.cells[key];else db.cells[key]=cell;
}
const done=msg=>{close();persist();if(msg)toast(msg)};

function fromLesson(l){
  const{cell}=editing;collect();
  cell.lessonId=l?l.id:'';
  if(l){
    if(!cell.title)cell.title=l.topic;
    const values=[l.goals,[(l.stages||[]).map(s=>s[0]+(s[1]?' — '+s[1]+' daqiqa':'')).join('\n'),l.activities].filter(Boolean).join('\n\n')];
    db.sections.slice(0,2).forEach((s,i)=>{if(values[i]&&!cell.text[s])cell.text[s]=values[i]});
  }
  drawCell();
}
function transfer(move){
  const day=$('cDate').value,classId=$('cClass').value;if(!day)return toast('Sanani tanlang.');
  const cell=collect();if(isEmpty(cell))return toast('Avval dars rejasini yozing.');
  const source=editing.o.key,list=dayOccurrences(date(day)).filter(o=>o.classId===classId&&o.key!==source);
  if(!list.length)return toast('Tanlangan kunda bu sinfning darsi yo‘q.');
  const target=list.find(o=>!db.cells[o.key])||list[0];
  if(db.cells[target.key]&&!confirm('Tanlangan darsda reja bor. Ustidan yozilsinmi?'))return;
  const copy=clone(cell);if(classId!==editing.o.classId)copy.unitId='';
  db.cells[target.key]=copy;
  if(move)delete db.cells[source];else db.cells[source]=cell;
  anchor=date(day);done(move?'Dars ko‘chirildi.':'Dars nusxalandi.');
}
function openDay(day){
  const d=date(day);
  dialog('<div class="pl-dhead" style="--c:#6d54ad"><div><b>'+DAYS[(d.getDay()+6)%7]+', '+human(d)+'</b><small>Kun sozlamalari</small></div><button data-act="close" aria-label="Yopish">✕</button></div><div class="pl-dbody">'
    +'<div class="field"><label>Dars bo‘lmaydigan kun (bayram, ta’til)</label><input id="hName" value="'+esc(db.holidays[day]||'')+'" placeholder="Masalan: Navro‘z bayrami"></div>'
    +'<div class="pl-inline"><button data-act="holiday" data-date="'+day+'">Dam olish kuni deb belgilash</button>'+(db.holidays[day]?'<button data-act="unholiday" data-date="'+day+'">Belgini olib tashlash</button>':'')+'</div>'
    +'<h4>Qo‘shimcha dars</h4><div class="pl-inline"><select id="xClass" aria-label="Sinf">'+classOptions()+'</select><input type="time" id="xTime" value="14:00" aria-label="Vaqt"><button data-act="addextra" data-date="'+day+'">Qo‘shish</button></div>'
    +(Object.keys(db.skips).some(k=>k.startsWith(day+'|'))?'<div class="pl-inline"><button data-act="restore" data-date="'+day+'">Olib tashlangan darslarni tiklash</button></div>':'')+'</div>');
}

const weekRows=(start,visible)=>DAYS.map((name,i)=>{
    const d=addDays(start,i),day=iso(d),list=visible(d);
    const body=db.holidays[day]?'<p>'+esc(db.holidays[day])+'</p>':list.map(o=>{
      const c=cls(o.classId),cell=db.cells[o.key];
      return '<div class="l" style="border-color:'+color(c)+'"><b>'+esc(o.time+' · '+c.name)+'</b>'+(cell?' — '+esc(cell.title||'Sarlavhasiz')+Object.entries(cell.text||{}).map(([k,v])=>'<p><i>'+esc(k)+':</i> '+esc(v)+'</p>').join('')+((cell.standards||[]).length?'<p><i>Standartlar:</i> '+esc(cell.standards.join(', '))+'</p>':''):'')+'</div>';
    }).join('')||'<p>Dars yo‘q</p>';
    return '<h2>'+name+', '+human(d)+'</h2>'+body;
  }).join('');
function printWeek(){
  const start=monday(anchor),w=window.open('','_blank');if(!w)return toast('Chop etish oynasi ochilmadi. Brauzer popup ruxsatini tekshiring.');
  const rows=weekRows(start,shown);
  w.document.write('<!doctype html><meta charset="utf-8"><title>Haftalik dars rejasi</title><style>body{font:13px Arial;margin:24px;color:#222}h1{font-size:19px}h2{font-size:14px;border-bottom:1px solid #999;margin:16px 0 8px}.l{border-left:4px solid;padding:2px 10px;margin:8px 0;break-inside:avoid}p{margin:3px 0;white-space:pre-wrap}</style><h1>Haftalik dars rejasi: '+human(start)+' – '+human(addDays(start,5))+'</h1>'+rows+'<script>window.print()<\/script>');
  w.document.close();
}

function sample(){
  const a={id:uid(),name:'8-A · Fizika',subject:'Fizika',grade:'8-sinf',color:COLORS[0]},b={id:uid(),name:'7-B · Matematika',subject:'Matematika',grade:'7-sinf',color:COLORS[1]};
  db.classes.push(a,b);
  [[a,1,'08:30'],[b,1,'10:20'],[b,2,'08:30'],[a,3,'09:25'],[b,4,'11:15'],[a,5,'08:30'],[b,5,'10:20']].forEach(([c,day,time])=>db.slots.push({id:uid(),classId:c.id,day,time,week:0}));
  const unit={id:uid(),classId:a.id,name:'Namuna: Elektr toki'};db.units.push(unit);
  const first=dayOccurrences(monday(new Date()),true).find(o=>o.classId===a.id);
  if(first)db.cells[first.key]={title:'Namuna: Om qonuni',status:'ready',unitId:unit.id,lessonId:'',links:[],files:[],standards:[],text:{[db.sections[0]]:'Tok kuchi, kuchlanish va qarshilik bog‘lanishini tushunish.'}};
  persist();toast('Namuna jadval qo‘shildi. Uni “Sinflar va jadval” bo‘limida o‘chirishingiz mumkin.');
}

// ---------- Amallar ----------
const actions={
  prev(){anchor=view==='week'?addDays(anchor,-7):new Date(anchor.getFullYear(),anchor.getMonth()-1,1,12);renderWeek()},
  next(){anchor=view==='week'?addDays(anchor,7):new Date(anchor.getFullYear(),anchor.getMonth()+1,1,12);renderWeek()},
  today(){anchor=new Date();renderWeek()},
  view(el){view=el.dataset.view;renderFilter();renderWeek()},
  goweek(el){anchor=date(el.dataset.date);view='week';renderFilter();renderWeek()},
  print:printWeek,sample,
  goclasses(){go('classes')},
  open(el){openCell(el.dataset.key)},
  day(el){openDay(el.dataset.date)},
  close,
  save(){commit();done('Saqlandi.')},
  erase(){if(!confirm('Shu darsning rejasi o‘chirilsinmi?'))return;delete db.cells[editing.o.key];done('Reja o‘chirildi.')},
  bump(){commit();if(bump(editing.o))done('Darslar keyingi darsga surildi.');else toast('Surish uchun reja yo‘q.')},
  extend(){
    const cell=collect();if(isEmpty(cell))return toast('Avval dars rejasini yozing.');
    commit();const next=sequence(editing.o,2)[1];if(!next)return toast('Keyingi dars topilmadi.');
    bump(next);db.cells[next.key]=clone(cell);done('Dars keyingi darsga ham yozildi.');
  },
  pull(){commit();if(pull(editing.o))done('Keyingi darslar oldinga tortildi.')},
  move(){transfer(true)},copy(){transfer(false)},
  skip(){
    if(!confirm('Shu kungi dars jadvaldan olib tashlansinmi? Undagi reja keyingi darsga suriladi.'))return;
    commit();if(db.cells[editing.o.key])bump(editing.o);db.skips[editing.o.key]=true;done('Dars olib tashlandi.');
  },
  ai(){
    const c=cls(editing.o.classId),cell=collect(),title=cell.title;commit();close();persist();go('studio');
    $('subject').value=c.subject||'';$('grade').value=c.grade||'';$('topic').value=title;
    toast('Dars tuzib, saqlang. So‘ng haftalik rejadagi darsga biriktiring.');
  },
  openlesson(){const id=editing.cell.lessonId;commit();close();persist();openLesson(id)},
  addlink(){
    const url=$('cLinkUrl').value.trim();if(!safeUrl(url))return toast('Havola http:// yoki https:// bilan boshlanishi kerak.');
    const cell=collect();(cell.links=cell.links||[]).push({title:$('cLinkTitle').value.trim(),url});drawCell();
  },
  dellink(el){collect().links.splice(+el.dataset.id,1);drawCell()},
  delfile(el){collect().files.splice(+el.dataset.id,1);drawCell()},
  async getfile(el){
    const f=editing.cell.files[+el.dataset.id],blob=await files('readonly',s=>s.get(f.id)).catch(()=>null);
    if(!blob)return toast('Fayl bu brauzerda topilmadi.');
    const u=URL.createObjectURL(blob),a=document.createElement('a');a.href=u;a.download=f.name;a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);
  },
  holiday(el){
    const day=el.dataset.date,name=$('hName').value.trim()||'Dam olish kuni';
    const all=dayOccurrences(date(day),true),planned=db.classes.filter(c=>all.some(o=>o.classId===c.id&&db.cells[o.key]));
    if(planned.length&&confirm('Shu kundagi dars rejalari keyingi darslarga surilsinmi?'))
      for(const c of planned){const mine=all.filter(o=>o.classId===c.id);bump(mine[0],mine.length)}
    db.holidays[day]=name;done('Kun belgilandi.');
  },
  unholiday(el){delete db.holidays[el.dataset.date];done('Belgi olib tashlandi.')},
  addextra(el){
    if(!cls($('xClass').value))return;
    db.extras.push({id:uid(),classId:$('xClass').value,date:el.dataset.date,time:$('xTime').value});done('Qo‘shimcha dars qo‘shildi.');
  },
  restore(el){Object.keys(db.skips).forEach(k=>{if(k.startsWith(el.dataset.date+'|'))delete db.skips[k]});done('Darslar tiklandi.')},
  addclass(){
    const name=$('clName').value.trim();if(!name)return toast('Sinf nomini kiriting.');
    db.classes.push({id:uid(),name,subject:$('clSubject').value.trim(),grade:$('clGrade').value.trim(),color:COLORS[db.classes.length%COLORS.length]});
    $('clName').value=$('clSubject').value=$('clGrade').value='';persist();toast('Sinf qo‘shildi. Endi dars vaqtlarini kiriting.');
  },
  addslot(el){
    const box=el.parentElement,val=f=>{const x=box.querySelector('[data-f="'+f+'"]');return x?x.value:''};
    if(!val('time'))return toast('Vaqtni kiriting.');
    db.slots.push({id:uid(),classId:el.dataset.id,day:+val('day'),time:val('time'),week:+val('week')||0});persist();
  },
  delslot(el){
    const id=el.dataset.id,keys=Object.keys(db.cells).filter(k=>k.slice(11)===id);
    if(!confirm(keys.length?'Bu vaqtdagi '+keys.length+' ta dars rejasi ham o‘chadi. Davom etilsinmi?':'Dars vaqti o‘chirilsinmi?'))return;
    keys.forEach(k=>delete db.cells[k]);db.slots=db.slots.filter(s=>s.id!==id);persist();
  },
  delclass(el){
    const id=el.dataset.id;if(!confirm('Sinf, uning jadvali, bo‘limlari va dars rejalari o‘chirilsinmi?'))return;
    const ids=new Set([...db.slots,...db.extras].filter(s=>s.classId===id).map(s=>s.id));
    Object.keys(db.cells).forEach(k=>{if(ids.has(k.slice(11)))delete db.cells[k]});
    ['slots','extras','units'].forEach(k=>db[k]=db[k].filter(x=>x.classId!==id));db.classes=db.classes.filter(c=>c.id!==id);persist();
  },
  sections(){
    const list=[...new Set($('sectionNames').value.split('\n').map(x=>x.trim()).filter(Boolean))].slice(0,10);
    if(!list.length)return toast('Kamida bitta bo‘lim kiriting.');db.sections=list;persist();toast('Dars bo‘limlari saqlandi.');
  },
  addunit(){
    const name=$('unitName').value.trim(),classId=$('unitClass').value;if(!cls(classId))return toast('Avval sinf qo‘shing.');if(!name)return toast('Bo‘lim nomini kiriting.');
    db.units.push({id:uid(),classId,name});$('unitName').value='';persist();
  },
  delunit(el){if(!confirm('Bo‘lim o‘chirilsinmi? Darslar o‘chmaydi.'))return;const id=el.dataset.id;Object.values(db.cells).forEach(c=>{if(c.unitId===id)c.unitId=''});db.units=db.units.filter(u=>u.id!==id);persist()},
  addtpl(){
    const name=$('tplName').value.trim(),text={};$('tplFields').querySelectorAll('textarea').forEach(t=>{if(t.value.trim())text[t.dataset.sec]=t.value});
    if(!name||!Object.keys(text).length)return toast('Shablon nomi va kamida bitta bo‘lim matnini kiriting.');
    db.templates.push({id:uid(),name,text});$('tplName').value='';persist();toast('Shablon saqlandi.');
  },
  deltpl(el){if(!confirm('Shablon o‘chirilsinmi?'))return;db.templates=db.templates.filter(t=>t.id!==el.dataset.id);persist()},
  addstd(){
    let n=0;
    for(const line of $('stdText').value.split('\n')){
      const m=line.trim().match(/^([^\s;|—–]+)\s*[;|—–\-:\t ]\s*(.+)$/);if(!m)continue;
      if(!db.standards.some(x=>x.code===m[1])){db.standards.push({code:m[1].slice(0,40),text:m[2].slice(0,500)});n++}
    }
    if(!n)return toast('Har qatorda: kod — matn.');$('stdText').value='';persist();toast(n+' ta standart qo‘shildi.');
  },
  delstd(el){if(!confirm('Standart o‘chirilsinmi?'))return;const code=el.dataset.id;db.standards=db.standards.filter(x=>x.code!==code);Object.values(db.cells).forEach(c=>{c.standards=(c.standards||[]).filter(x=>x!==code)});persist()}
};
document.addEventListener('click',e=>{
  const el=e.target.closest('[data-act]');
  if(!el||el.tagName==='SELECT'||el.tagName==='INPUT')return;
  const run=actions[el.dataset.act];if(run)run(el);
});
document.addEventListener('change',async e=>{
  const el=e.target;
  if(el.id==='plannerFilter'){filter=el.value;renderWeek()}
  else if(el.id==='cycle'){db.cycle=+el.value;persist()}
  else if(el.id==='stdClass')renderStandards();
  else if(el.id==='cLesson')fromLesson(db.lessons.find(l=>l.id===el.value));
  else if(el.id==='cTpl'){
    const t=db.templates.find(x=>x.id===el.value);if(!t)return;const cell=collect();
    for(const[k,v]of Object.entries(t.text))cell.text[k]=cell.text[k]?cell.text[k]+'\n'+v:v;drawCell();
  }else if(el.id==='cFile'){
    const file=el.files[0];if(!file)return;
    if(file.size>MAX_FILE)return toast('Fayl 5 MB dan oshmasin.');
    const id=uid(),session=editing;
    try{await files('readwrite',s=>s.put(file,id))}catch{return toast('Faylni saqlab bo‘lmadi. Brauzer xotirasi to‘lgan bo‘lishi mumkin.')}
    if(editing!==session)return;const cell=collect();(cell.files=cell.files||[]).push({id,name:file.name});drawCell();
  }
});
// Kartochkani boshqa darsga sudrab o‘tkazish: joylar almashadi.
let dragged=null;
document.addEventListener('dragstart',e=>{const c=e.target.closest&&e.target.closest('.pl-card');if(!c)return;dragged=c.dataset.key;e.dataTransfer.setData('text/plain',dragged)});
document.addEventListener('dragend',()=>{dragged=null});
document.addEventListener('dragover',e=>{if(dragged&&e.target.closest('.pl-card'))e.preventDefault()});
document.addEventListener('drop',e=>{
  const c=e.target.closest&&e.target.closest('.pl-card');if(!c||!dragged)return;e.preventDefault();
  const to=c.dataset.key,from=dragged;dragged=null;if(to===from||!db.cells[from])return;
  const a=db.cells[from],b=db.cells[to];
  if(occurrence(from).classId!==occurrence(to).classId){a.unitId='';if(b)b.unitId=''}
  db.cells[to]=a;if(b)db.cells[from]=b;else delete db.cells[from];
  persist();toast(b?'Darslar joyi almashtirildi.':'Dars ko‘chirildi.');
});

// Modal oyna ochiq bo‘lsa, xabar uning ustida ko‘rinishi kerak.
const baseToast=window.toast;
window.toast=function(msg){const t=$('toast'),d=$('plDialog');(d.open?d:document.body).appendChild(t);baseToast(msg)};
$('plDialog').addEventListener('close',()=>document.body.appendChild($('toast')));
// Boshqa o‘qituvchi rejasini ko‘rsatish: db vaqtincha almashtiriladi (sinxron, shuning uchun xavfsiz).
window.plannerRows=(data,offset)=>{
  const keep=db;db=data||{};
  try{shape();const start=addDays(monday(new Date()),offset*7);return{label:human(start)+' – '+human(addDays(start,5)),html:weekRows(start,d=>dayOccurrences(d))}}
  finally{db=keep}
};
// Ulashilgan bo‘limni sinfning bugundan keyingi bo‘sh darslariga joylaydi.
window.plannerImportUnit=(classId,unit)=>{
  const id=uid();db.units.push({id,classId,name:unit.name});let n=0,d=new Date();
  for(let i=0;i<400&&n<unit.lessons.length;i++,d=addDays(d,1))
    for(const o of dayOccurrences(d)){
      if(o.classId!==classId||db.cells[o.key]||n>=unit.lessons.length)continue;
      const x=unit.lessons[n++];db.cells[o.key]={title:x.title,text:x.text,links:x.links,files:[],standards:[],status:'',unitId:id,lessonId:''};
    }
  persist();return n;
};
window.clearPlannerFiles=()=>files('readwrite',s=>s.clear()).catch(()=>{});
const base=window.renderAll;
window.renderAll=function(){shape();base();renderPlanner()};
renderPlanner();
})();
