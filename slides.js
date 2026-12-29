// Dars taqdimoti: matnli tahrir, to‘liq ekranda ko‘rsatish va PowerPoint (.pptx) yaratish.
(function(){
'use strict';
const lines=v=>(Array.isArray(v)?v:String(v||'').split('\n')).map(x=>String(x).trim()).filter(Boolean);

// AI ishlamasa yoki eski darslarda slaydlar dars matnining o‘zidan tuziladi.
function fromLesson(l){
  const short=x=>x.length>220?x.slice(0,217).trimEnd()+'…':x;
  const chunk=(title,items,note)=>{const out=[];for(let i=0;i<items.length;i+=5)out.push({title:i?title+' (davomi)':title,bullets:items.slice(i,i+5).map(short),note:i?'':note||''});return out};
  return [
    ...chunk('Dars maqsadi',lines(l.goals)),
    ...chunk('Dars yakunida siz',lines(l.outcomes)),
    ...chunk('Dars rejasi',(l.stages||[]).map(s=>s[0]+(s[1]?' — '+s[1]+' daqiqa':''))),
    ...chunk('Faoliyat va topshiriqlar',lines(l.activities)),
    ...chunk('Qanday baholanadi?',[...lines(l.assessment),...lines(l.criteria)])
  ];
}
function toText(slides){return slides.map(s=>[s.title,...s.bullets.map(b=>'- '+b),...(s.note?['Izoh: '+s.note]:[])].join('\n')).join('\n\n')}
function fromText(text){
  return String(text||'').split(/\n\s*\n/).map(block=>{
    const rows=lines(block);if(!rows.length)return null;
    const s={title:rows[0].replace(/^#+\s*/,''),bullets:[],note:''};
    for(const r of rows.slice(1)){
      if(/^izoh\s*:/i.test(r))s.note=(s.note+' '+r.replace(/^izoh\s*:\s*/i,'')).trim();
      else s.bullets.push(r.replace(/^[-•*]\s+/,''));
    }
    return s;
  }).filter(Boolean);
}
const deck=(l,slides)=>[{cover:true,title:l.topic||'Dars',bullets:[[l.subject,l.grade,l.duration].filter(Boolean).join(' · ')],note:''},...slides];

// ---------- To‘liq ekranda ko‘rsatish ----------
function show(l,slides){
  const all=deck(l,slides);let i=0;
  const box=document.createElement('div');box.className='show';box.tabIndex=-1;box.setAttribute('role','dialog');box.setAttribute('aria-label','Taqdimot');
  box.innerHTML='<div class="show-slide"></div><div class="show-bar"><button data-a="prev">← Oldingi</button><span></span><button data-a="next">Keyingi →</button><button data-a="close">Yopish (Esc)</button></div>';
  const stage=box.firstChild,count=box.querySelector('span');
  function draw(){
    const s=all[i];stage.className='show-slide'+(s.cover?' cover':'');stage.textContent='';
    const h=document.createElement('h2');h.textContent=s.title;stage.appendChild(h);
    const ul=document.createElement('ul');for(const b of s.bullets){const li=document.createElement('li');li.textContent=b;ul.appendChild(li)}
    stage.appendChild(ul);stage.scrollTop=0;count.textContent=(i+1)+' / '+all.length;
  }
  const move=d=>{i=Math.min(all.length-1,Math.max(0,i+d));draw()};
  function close(){document.removeEventListener('keydown',key,true);document.removeEventListener('fullscreenchange',full);box.remove();if(document.fullscreenElement)document.exitFullscreen().catch(()=>{})}
  function key(e){
    if(['ArrowRight','ArrowDown','PageDown',' ','Enter'].includes(e.key))move(1);
    else if(['ArrowLeft','ArrowUp','PageUp','Backspace'].includes(e.key))move(-1);
    else if(e.key==='Home')move(-all.length);else if(e.key==='End')move(all.length);
    else if(e.key==='Escape')close();else return;
    e.preventDefault();
  }
  function full(){if(!document.fullscreenElement)close()}
  box.onclick=e=>{const a=e.target.dataset&&e.target.dataset.a;if(a==='close')close();else move(a==='prev'?-1:1)};
  document.body.appendChild(box);document.addEventListener('keydown',key,true);draw();box.focus();
  if(box.requestFullscreen)box.requestFullscreen().then(()=>document.addEventListener('fullscreenchange',full)).catch(()=>{});
}

// ---------- PPTX (siqilmagan ZIP + minimal OOXML) ----------
const crcTable=Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xEDB88320^(n>>>1):n>>>1;return n>>>0});
function crc32(a){let c=0xFFFFFFFF;for(const b of a)c=crcTable[(c^b)&255]^(c>>>8);return(c^0xFFFFFFFF)>>>0}
function zip(files){
  const enc=new TextEncoder(),parts=[],dir=[];let offset=0;
  const head=(size,fields)=>{const v=new DataView(new ArrayBuffer(size));let p=0;for(const[n,val]of fields){if(n===2)v.setUint16(p,val,true);else v.setUint32(p,val,true);p+=n}return new Uint8Array(v.buffer)};
  for(const[name,text]of files){
    const n=enc.encode(name),d=enc.encode(text),crc=crc32(d);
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
function box(id,name,x,y,w,h,paragraphs,anchor,ph){
  return '<p:sp><p:nvSpPr><p:cNvPr id="'+id+'" name="'+name+'"/><p:cNvSpPr/><p:nvPr>'+(ph||'')+'</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="'+x+'" y="'+y+'"/><a:ext cx="'+w+'" cy="'+h+'"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square" anchor="'+(anchor||'t')+'"><a:normAutofit/></a:bodyPr><a:lstStyle/>'+paragraphs+'</p:txBody></p:sp>';
}
function slideXml(s){
  const chars=s.bullets.join('').length,size=chars>520?1800:chars>340?2000:2400;
  const shapes=s.cover
    ? box(2,'Title',838200,1600000,10515600,2300000,'<a:p><a:pPr algn="ctr"/>'+run(s.title,4400,'FFFFFF',true)+'</a:p>','b','<p:ph type="title"/>')
      +box(3,'Subtitle',838200,4150000,10515600,900000,'<a:p><a:pPr algn="ctr"/>'+run(s.bullets[0]||'',2400,'DCE9E0')+'</a:p>','t')
    : box(2,'Title',700000,380000,10800000,1050000,'<a:p>'+run(s.title,s.title.length>60?2800:3400,'245C4B',true)+'</a:p>','b','<p:ph type="title"/>')
      +box(3,'Content',700000,1700000,10800000,4650000,(s.bullets.length?s.bullets:['']).map(b=>'<a:p><a:pPr marL="342900" indent="-342900"><a:spcBef><a:spcPts val="1200"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="•"/></a:pPr>'+run(b,size,'17251F')+'</a:p>').join(''),'t');
  return DECL+'<p:sld '+NS+'><p:cSld><p:bg><p:bgPr>'+fill(s.cover?'245C4B':'FFFFFF')+'<a:effectLst/></p:bgPr></p:bg><p:spTree>'+GROUP+shapes+'</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';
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
function pptx(l,slides){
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
    part('ppt/slides/slide'+n+'.xml','presentationml.slide',slideXml(s));
    files.push(['ppt/slides/_rels/slide'+n+'.xml.rels',rels(r)]);
  });
  files.unshift(['[Content_Types].xml',DECL+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+over.join('')+'</Types>'],['_rels/.rels',rels([['rId1','officeDocument','ppt/presentation.xml']])]);
  return zip(files);
}
const api={fromLesson,toText,fromText,show,pptx};
if(typeof module!=='undefined')module.exports=api;else window.DarsSlides=api;
})();
