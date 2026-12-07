// 每日图片抽取独立于游戏状态；同一浏览器本地日期只保留一份结果。
import {el} from './ui.js';
import {secureRandomIndex} from './fortune.js';
const KEY='namerena-cards-daily-wife-v1';
let poolPromise;
export function dayKey(date=new Date()) {
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}
export function dailyChoice(entries,storage,day=dayKey(),random=secureRandomIndex) {
  let saved;
  try {saved=JSON.parse(storage?.getItem(KEY)||'null');} catch {}
  const previous=saved?.day===day&&entries.find(entry=>entry.id===saved.id);
  if(previous)return previous;
  const selected=entries[random(entries.length)];
  try {storage?.setItem(KEY,JSON.stringify({day,id:selected.id}));} catch {}
  return selected;
}
async function loadEntries() {
  if(!poolPromise)poolPromise=fetch('data/daily-wife.json').then(async response=>{
    if(!response.ok)throw Error('名单加载失败，请重试');
    const data=await response.json();
    if(!Array.isArray(data.entries)||!data.entries.length||data.entries.some(e=>!e.id||!e.name||!/^assets\/(?:daily-wife|heroes)\/[a-z0-9-]+\.webp$/.test(e.image)||typeof e.review!=='string'))throw Error('名单数据无效');
    return data.entries;
  }).catch(error=>{poolPromise=null;throw error;});
  return poolPromise;
}
export function installDailyWife() {
  if(document.getElementById('daily-wife-launch'))return;
  const fortune=document.getElementById('fortune-launch');
  const dock=el('div',{class:'daily-extras', 'aria-label':'每日抽取'});
  fortune?.replaceWith(dock);if(fortune)dock.append(fortune);else document.body.append(dock);
  const launch=el('button',{id:'daily-wife-launch',class:'daily-wife-launch',type:'button','aria-haspopup':'dialog'},'♡ 每日老婆');
  const title=el('h2',{id:'daily-wife-title'},'每日老婆');
  const review=el('p',{class:'daily-wife__review'});
  const image=el('img',{class:'daily-wife__image',alt:'',hidden:true});
  const status=el('p',{class:'daily-wife__status',role:'status','aria-live':'polite'});
  const source=el('a',{class:'daily-wife__source',target:'_blank',rel:'noopener noreferrer'},'图片与评价出处');
  const close=el('button',{type:'button',class:'ghost daily-wife__close','aria-label':'关闭每日老婆'},'×');
  const retry=el('button',{type:'button',class:'primary',hidden:true},'重新加载');
  const dialog=el('dialog',{id:'daily-wife-dialog',class:'daily-wife','aria-labelledby':'daily-wife-title'},
    el('section',{class:'daily-wife__paper'},close,title,review,image,status,retry,source));
  let revision=0,selected=null;
  async function show() {
    const ticket=++revision;status.textContent='正在抽取今日图片…';retry.hidden=true;image.hidden=true;review.textContent='';
    try {
      const entries=await loadEntries();if(ticket!==revision||!dialog.open)return;
      let storage;try {storage=localStorage;} catch {}
      selected=dailyChoice(entries,storage);
      title.textContent='你今天的老婆是'+selected.name;
      review.textContent=selected.review;review.hidden=!selected.review;
      source.hidden=!selected.source;source.href=selected.source||'#';
      // 图片载入失败可以重试同一张，不会改变当天抽取结果。
      image.onload=()=>{if(ticket===revision&&dialog.open){image.hidden=false;status.textContent='';}};
      image.onerror=()=>{if(ticket===revision&&dialog.open){status.textContent='图片加载失败，请重试';retry.hidden=false;}};
      image.alt=selected.name;image.src=selected.image;
    } catch(error) {if(ticket===revision&&dialog.open){status.textContent=error.message;retry.hidden=false;}}
  }
  launch.addEventListener('click',()=>{dialog.showModal();void show();});
  close.addEventListener('click',()=>dialog.close());
  retry.addEventListener('click',()=>void show());
  dialog.addEventListener('close',()=>{revision++;});
  dock.append(launch);document.body.append(dialog);
}
