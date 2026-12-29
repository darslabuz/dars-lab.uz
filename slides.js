// Dars taqdimoti: matnli tahrir, to‘liq ekranda ko‘rsatish va PowerPoint (.pptx) yaratish.
(function(){
'use strict';
const lines=v=>(Array.isArray(v)?v:String(v||'').split('\n')).map(x=>String(x).trim()).filter(Boolean);

// AI ishlamasa yoki eski darslarda slaydlar dars matnining o‘zidan tuziladi.
function fromLesson(l){
  const short=x=>x.length>220?x.slice(0,217).trimEnd()+'…':x;
  const chunk=(title,items,note)=>{const out=[];for(let i=0;i<items.length;i+=5)out.push({title:i?title+' (davomi)':title,bullets:items.slice(i,i+5).map(short),note:i?'':note||'',image:''});return out};
  return [
    ...chunk('Dars maqsadi',lines(l.goals)),
    ...chunk('Dars yakunida siz',lines(l.outcomes)),
    ...chunk('Dars rejasi',(l.stages||[]).map(s=>s[0]+(s[1]?' — '+s[1]+' daqiqa':''))),
    ...chunk('Faoliyat va topshiriqlar',lines(l.activities)),
    ...chunk('Qanday baholanadi?',[...lines(l.assessment),...lines(l.criteria)])
  ];
}
function toText(slides){return slides.map(s=>[s.title,...s.bullets.map(b=>'- '+b),...(s.note?['Izoh: '+s.note]:[]),...(s.image?['Rasm: '+s.image]:[])].join('\n')).join('\n\n')}
function fromText(text){
  return String(text||'').split(/\n\s*\n/).map(block=>{
    const rows=lines(block);if(!rows.length)return null;
    const s={title:rows[0].replace(/^#+\s*/,''),bullets:[],note:'',image:''};
    for(const r of rows.slice(1)){
      if(/^izoh\s*:/i.test(r))s.note=(s.note+' '+r.replace(/^izoh\s*:\s*/i,'')).trim();
      else if(/^rasm\s*:/i.test(r))s.image=r.replace(/^rasm\s*:\s*/i,'').trim();
      else s.bullets.push(r.replace(/^[-•*]\s+/,''));
    }
    return s;
  }).filter(Boolean);
}
const deck=(l,slides)=>[{cover:true,title:l.topic||'Dars',bullets:[[l.subject,l.grade,l.duration].filter(Boolean).join(' · ')],note:'',image:l.cover||''},...slides];
// Har bir slayd o‘z rangini oladi: ekranda va PowerPoint’da bir xil.
const ACCENTS=['245C4B','6B4FA0','B5721B','B4533C','1F6F8B'];
const accent=i=>ACCENTS[(i+ACCENTS.length-1)%ACCENTS.length];

// ---------- Rasmlar brauzerda IndexedDB’da saqlanadi (localStorage’ga sig‘maydi) ----------
function store(mode,work){
  return new Promise((ok,fail)=>{
    const open=indexedDB.open('darslab_img',1);
    open.onupgradeneeded=()=>open.result.createObjectStore('img');
    open.onerror=()=>fail(open.error);
    open.onsuccess=()=>{const db=open.result,tx=db.transaction('img',mode),req=work(tx.objectStore('img'));tx.oncomplete=()=>{db.close();ok(req&&req.result)};tx.onerror=tx.onabort=()=>{db.close();fail(tx.error)}};
  });
}
async function images(prompts){const out={};for(const p of new Set(prompts.filter(Boolean))){const v=await store('readonly',o=>o.get(p)).catch(()=>null);if(v)out[p]=v}return out}
const saveImage=(prompt,url)=>store('readwrite',o=>o.put(url,prompt));
const clearImages=()=>store('readwrite',o=>o.clear()).catch(()=>{});
// Model 1024×1024 rasm beradi: xotira va fayl hajmi uchun kichraytiramiz.
function shrink(base64){
  return new Promise((ok,fail)=>{const img=new Image();img.onload=()=>{const c=document.createElement('canvas');c.width=c.height=720;c.getContext('2d').drawImage(img,0,0,720,720);ok(c.toDataURL('image/jpeg',.82))};img.onerror=()=>fail(Error('Rasm o‘qilmadi.'));img.src='data:image/jpeg;base64,'+base64});
}
const prompts=(l,slides)=>[l.cover,...slides.map(s=>s.image)].filter(Boolean);

// ---------- To‘liq ekranda ko‘rsatish ----------
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e}
function render(s,i,total,pics){
  const pic=s.image&&pics[s.image],page=el('div','sl'+(s.cover?' cover':'')+(pic?' has-pic':' no-pic'));
  page.style.setProperty('--a','#'+accent(i));
  const main=el('div','sl-main');
  main.appendChild(el('h2','',s.title));
  if(s.cover)main.appendChild(el('p','sl-meta',s.bullets[0]||''));
  else{const ul=el('ul',s.bullets.length>3?'two':'');s.bullets.forEach((b,n)=>{const li=el('li');li.appendChild(el('i','',String(n+1)));li.appendChild(el('span','',b));ul.appendChild(li)});main.appendChild(ul)}
  page.appendChild(main);
  if(pic){const img=el('img','sl-pic');img.src=pic;img.alt='';page.appendChild(img)}
  if(!s.cover)page.appendChild(el('span','sl-num',i+' / '+(total-1)));
  return page;
}
function show(l,slides,pics){
  const all=deck(l,slides);let i=0;pics=pics||{};
  const box=el('div','show');box.tabIndex=-1;box.setAttribute('role','dialog');box.setAttribute('aria-label','Taqdimot');
  box.innerHTML='<div class="show-slide"></div><div class="show-bar"><button data-a="prev">← Oldingi</button><span></span><button data-a="next">Keyingi →</button><button data-a="close">Yopish (Esc)</button></div>';
  const stage=box.firstChild,count=box.querySelector('.show-bar span');
  // Uzun matn sig‘maguncha shrift kichraytiriladi.
  function fit(page){const main=page.querySelector('.sl-main');let k=1;while(k>.55&&main.scrollHeight>main.clientHeight+1){k-=.05;page.style.setProperty('--k',k)}}
  function draw(){const page=render(all[i],i,all.length,pics);stage.textContent='';stage.appendChild(page);fit(page);count.textContent=(i+1)+' / '+all.length}
  const move=d=>{i=Math.min(all.length-1,Math.max(0,i+d));draw()};
  function close(){document.removeEventListener('keydown',key,true);document.removeEventListener('fullscreenchange',full);window.removeEventListener('resize',draw);box.remove();if(document.fullscreenElement)document.exitFullscreen().catch(()=>{})}
  function key(e){
    if(['ArrowRight','ArrowDown','PageDown',' ','Enter'].includes(e.key))move(1);
    else if(['ArrowLeft','ArrowUp','PageUp','Backspace'].includes(e.key))move(-1);
    else if(e.key==='Home')move(-all.length);else if(e.key==='End')move(all.length);
    else if(e.key==='Escape')close();else return;
    e.preventDefault();
  }
  function full(){if(!document.fullscreenElement)close()}
  box.onclick=e=>{const a=e.target.dataset&&e.target.dataset.a;if(a==='close')close();else move(a==='prev'?-1:1)};
  document.body.appendChild(box);document.addEventListener('keydown',key,true);window.addEventListener('resize',draw);draw();box.focus();
  if(box.requestFullscreen)box.requestFullscreen().then(()=>document.addEventListener('fullscreenchange',full)).catch(()=>{});
}

// ---------- PPTX (siqilmagan ZIP + minimal OOXML) ----------
const crcTable=Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xEDB88320^(n>>>1):n>>>1;return n>>>0});
function crc32(a){let c=0xFFFFFFFF;for(const b of a)c=crcTable[(c^b)&255]^(c>>>8);return(c^0xFFFFFFFF)>>>0}
function zip(files){
  const enc=new TextEncoder(),parts=[],dir=[];let offset=0;
  const head=(size,fields)=>{const v=new DataView(new ArrayBuffer(size));let p=0;for(const[n,val]of fields){if(n===2)v.setUint16(p,val,true);else v.setUint32(p,val,true);p+=n}return new Uint8Array(v.buffer)};
  for(const[name,text]of files){
    const n=enc.encode(name),d=typeof text==='string'?enc.encode(text):text,crc=crc32(d);
    parts.push(head(30,[[4,0x04034b50],[2,20],[2,0x800],[2,0],[2,0],[2,33],[4,crc],[4,d.length],[4,d.length],[2,n.length],[2,0]]),n,d);
    dir.push(head(46,[[4,0x02014b50],[2,20],[2,20],[2,0x800],[2,0],[2,0],[2,33],[4,crc],[4,d.length],[4,d.length],[2,n.length],[2,0],[2,0],[2,0],[2,0],[4,0],[4,offset]]),n);
    offset+=30+n.length+d.length;
  }
  const size=dir.reduce((a,b)=>a+b.length,0);
  return [...parts,...dir,head(22,[[4,0x06054b50],[2,0],[2,0],[2,files.length],[2,files.length],[4,size],[4,offset],[2,0]])];
}
const xml=s=>String(s).replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const DECL='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const NS='xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL='http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const CT='application/vnd.openxmlformats-officedocument.';
const rels=list=>DECL+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+list.map(([id,type,target])=>'<Relationship Id="'+id+'" Type="'+REL+type+'" Target="'+target+'"/>').join('')+'</Relationships>';
const GROUP='<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>';
const fill=c=>'<a:solidFill><a:srgbClr val="'+c+'"/></a:solidFill>';
const run=(text,size,color,bold)=>'<a:r><a:rPr lang="uz-Latn-UZ" sz="'+size+'"'+(bold?' b="1"':'')+' dirty="0">'+fill(color)+'</a:rPr><a:t>'+xml(text)+'</a:t></a:r>';
function shape(id,name,x,y,w,h,paragraphs,opt){
  opt=opt||{};
  const emu=Math.round;
  return '<p:sp><p:nvSpPr><p:cNvPr id="'+id+'" name="'+name+'"/><p:cNvSpPr/><p:nvPr>'+(opt.ph||'')+'</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="'+emu(x)+'" y="'+emu(y)+'"/><a:ext cx="'+emu(w)+'" cy="'+emu(h)+'"/></a:xfrm><a:prstGeom prst="'+(opt.geom||'rect')+'"><a:avLst/></a:prstGeom>'+(opt.fill?fill(opt.fill):'<a:noFill/>')+'</p:spPr><p:txBody><a:bodyPr wrap="square" anchor="'+(opt.anchor||'t')+'"'+(opt.tight?' lIns="0" tIns="0" rIns="0" bIns="0"':' lIns="137160" rIns="137160"')+'><a:normAutofit/></a:bodyPr><a:lstStyle/>'+(paragraphs||'<a:p><a:endParaRPr lang="uz-Latn-UZ"/></a:p>')+'</p:txBody></p:sp>';
}
const para=(text,size,color,bold,align)=>'<a:p>'+(align?'<a:pPr algn="'+align+'"/>':'')+run(text,size,color,bold)+'</a:p>';
function picture(id,rid,x,y,w,h,crop,round){
  return '<p:pic><p:nvPicPr><p:cNvPr id="'+id+'" name="Rasm"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="'+rid+'"/>'+(crop?'<a:srcRect l="'+crop+'" r="'+crop+'"/>':'')+'<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="'+x+'" y="'+y+'"/><a:ext cx="'+w+'" cy="'+h+'"/></a:xfrm><a:prstGeom prst="'+(round?'roundRect':'rect')+'"><a:avLst/></a:prstGeom></p:spPr></p:pic>';
}
function slideXml(s,i,total,hasPic){
  const color=accent(i);let shapes='',id=2;
  const add=(...a)=>{shapes+=shape(id++,...a)};
  if(s.cover){
    add('Aylana',-900000,4900000,2900000,2900000,'',{geom:'ellipse',fill:'2F6B58'});
    const w=hasPic?6000000:10500000;
    add('Title',800000,1300000,w,2600000,para(s.title,s.title.length>50?3600:4600,'FFFFFF',true),{anchor:'b',ph:'<p:ph type="title"/>'});
    add('Chiziq',930000,4130000,1400000,90000,'',{fill:'E6B455'});
    add('Subtitle',800000,4420000,w,900000,para(s.bullets[0]||'',2200,'DCE9E0'));
    // Kvadrat rasm baland katakka sig‘ishi uchun yon tomonlari qirqiladi.
    if(hasPic)shapes+=picture(id++,'rId3',7162000,0,5030000,6858000,13327,false);
    else add('Aylana 2',8900000,700000,2600000,2600000,'',{geom:'ellipse',fill:'2F6B58'});
  }else{
    add('Yon chiziq',0,0,180000,6858000,'',{fill:color});
    add('Title',650000,330000,10900000,1000000,para(s.title,s.title.length>55?2800:3400,color,true),{anchor:'b',ph:'<p:ph type="title"/>'});
    add('Chiziq',780000,1430000,1100000,80000,'',{fill:'E6B455'});
    const list=s.bullets.length?s.bullets:[''],n=list.length,cols=!hasPic&&n>3?2:1,rows=Math.ceil(n/cols);
    const left=650000,top=1750000,width=hasPic?6700000:10900000,gap=170000;
    const cw=(width-gap*(cols-1))/cols,ch=Math.min(1300000,(4600000-gap*(rows-1))/rows);
    const longest=Math.max(...list.map(b=>b.length)),size=longest>150||n>5?1500:longest>90?1700:longest>50?2000:2200;
    list.forEach((b,k)=>{
      const x=left+(k%cols)*(cw+gap),y=top+Math.floor(k/cols)*(ch+gap);
      add('Kartochka '+(k+1),x,y,cw,ch,'',{geom:'roundRect',fill:'FFFFFF'});
      add('Raqam '+(k+1),x+150000,y+(ch-480000)/2,480000,480000,para(String(k+1),1600,'FFFFFF',true,'ctr'),{geom:'ellipse',fill:color,anchor:'ctr',tight:true});
      add('Band '+(k+1),x+720000,y+40000,cw-800000,ch-80000,para(b,size,'17251F'),{anchor:'ctr'});
    });
    if(hasPic)shapes+=picture(id++,'rId3',7700000,1750000,3900000,3900000,0,true);
    add('Slayd raqami',10500000,6300000,1400000,400000,para(i+' / '+(total-1),1200,'7B8980',false,'r'));
  }
  return DECL+'<p:sld '+NS+'><p:cSld><p:bg><p:bgPr>'+fill(s.cover?'1C4A3C':'F4F6F2')+'<a:effectLst/></p:bgPr></p:bg><p:spTree>'+GROUP+shapes+'</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';
}
function notesXml(note){
  const ph=(id,name,attr,body)=>'<p:sp><p:nvSpPr><p:cNvPr id="'+id+'" name="'+name+'"/><p:cNvSpPr/><p:nvPr><p:ph '+attr+'/></p:nvPr></p:nvSpPr><p:spPr/>'+body+'</p:sp>';
  return DECL+'<p:notes '+NS+'><p:cSld><p:spTree>'+GROUP+ph(2,'Slide Image','type="sldImg"','')+ph(3,'Notes','type="body" idx="1"','<p:txBody><a:bodyPr/><a:lstStyle/><a:p>'+run(note,1200,'000000')+'</a:p></p:txBody>')+'</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>';
}
function theme(){
  const clr=(n,v)=>'<a:'+n+'><a:srgbClr val="'+v+'"/></a:'+n+'>';
  const font='<a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/>';
  const solid='<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>',three=x=>x+x+x;
  return DECL+'<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="DARS LAB"><a:themeElements><a:clrScheme name="DARS LAB">'
    +clr('dk1','000000')+clr('lt1','FFFFFF')+clr('dk2','17251F')+clr('lt2','F3F5F2')+clr('accent1','245C4B')+clr('accent2','6C8C73')+clr('accent3','237A59')+clr('accent4','765BB7')+clr('accent5','C98A2B')+clr('accent6','B4533C')+clr('hlink','245C4B')+clr('folHlink','765BB7')
    +'</a:clrScheme><a:fontScheme name="DARS LAB"><a:majorFont>'+font+'</a:majorFont><a:minorFont>'+font+'</a:minorFont></a:fontScheme><a:fmtScheme name="DARS LAB"><a:fillStyleLst>'+three(solid)+'</a:fillStyleLst><a:lnStyleLst>'+three('<a:ln w="9525">'+solid+'</a:ln>')+'</a:lnStyleLst><a:effectStyleLst>'+three('<a:effectStyle><a:effectLst/></a:effectStyle>')+'</a:effectStyleLst><a:bgFillStyleLst>'+three(solid)+'</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>';
}
const CLRMAP='<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
const bytes=url=>Uint8Array.from(atob(url.slice(url.indexOf(',')+1)),c=>c.charCodeAt(0));
function pptx(l,slides,pics){
  pics=pics||{};
  const all=deck(l,slides),over=[],files=[];
  const part=(name,type,text)=>{over.push('<Override PartName="/'+name+'" ContentType="'+CT+type+'+xml"/>');files.push([name,text])};
  part('ppt/presentation.xml','presentationml.presentation.main',DECL+'<p:presentation '+NS+'><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdM"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="rIdN"/></p:notesMasterIdLst><p:sldIdLst>'+all.map((s,i)=>'<p:sldId id="'+(256+i)+'" r:id="rId'+(i+1)+'"/>').join('')+'</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>');
  files.push(['ppt/_rels/presentation.xml.rels',rels([['rIdM','slideMaster','slideMasters/slideMaster1.xml'],['rIdN','notesMaster','notesMasters/notesMaster1.xml'],['rIdT','theme','theme/theme1.xml'],...all.map((s,i)=>['rId'+(i+1),'slide','slides/slide'+(i+1)+'.xml'])])]);
  part('ppt/slideMasters/slideMaster1.xml','presentationml.slideMaster',DECL+'<p:sldMaster '+NS+'><p:cSld><p:spTree>'+GROUP+'</p:spTree></p:cSld>'+CLRMAP+'<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>');
  files.push(['ppt/slideMasters/_rels/slideMaster1.xml.rels',rels([['rId1','slideLayout','../slideLayouts/slideLayout1.xml'],['rId2','theme','../theme/theme1.xml']])]);
  part('ppt/slideLayouts/slideLayout1.xml','presentationml.slideLayout',DECL+'<p:sldLayout '+NS+' type="titleOnly" preserve="1"><p:cSld name="Sarlavha"><p:spTree>'+GROUP+'</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>');
  files.push(['ppt/slideLayouts/_rels/slideLayout1.xml.rels',rels([['rId1','slideMaster','../slideMasters/slideMaster1.xml']])]);
  part('ppt/notesMasters/notesMaster1.xml','presentationml.notesMaster',DECL+'<p:notesMaster '+NS+'><p:cSld><p:spTree>'+GROUP+'</p:spTree></p:cSld>'+CLRMAP+'</p:notesMaster>');
  files.push(['ppt/notesMasters/_rels/notesMaster1.xml.rels',rels([['rId1','theme','../theme/theme2.xml']])]);
  part('ppt/theme/theme1.xml','theme',theme());
  part('ppt/theme/theme2.xml','theme',theme());
  all.forEach((s,i)=>{const n=i+1,r=[['rId1','slideLayout','../slideLayouts/slideLayout1.xml']];
    if(s.note){r.push(['rId2','notesSlide','../notesSlides/notesSlide'+n+'.xml']);
      part('ppt/notesSlides/notesSlide'+n+'.xml','presentationml.notesSlide',notesXml(s.note));
      files.push(['ppt/notesSlides/_rels/notesSlide'+n+'.xml.rels',rels([['rId1','notesMaster','../notesMasters/notesMaster1.xml'],['rId2','slide','../slides/slide'+n+'.xml']])])}
    const pic=s.image&&pics[s.image];
    if(pic){r.push(['rId3','image','../media/image'+n+'.jpeg']);files.push(['ppt/media/image'+n+'.jpeg',bytes(pic)])}
    part('ppt/slides/slide'+n+'.xml','presentationml.slide',slideXml(s,i,all.length,!!pic));
    files.push(['ppt/slides/_rels/slide'+n+'.xml.rels',rels(r)]);
  });
  files.unshift(['[Content_Types].xml',DECL+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/>'+over.join('')+'</Types>'],['_rels/.rels',rels([['rId1','officeDocument','ppt/presentation.xml']])]);
  return zip(files);
}
const api={fromLesson,toText,fromText,show,pptx,images,saveImage,clearImages,shrink,prompts};
if(typeof module!=='undefined')module.exports=api;else window.DarsSlides=api;
})();
