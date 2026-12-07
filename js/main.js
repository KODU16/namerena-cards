import {createChaosPool,ensureChaosSkills} from './chaos.js';
import {TOY} from './platform.js';
import {toyProfile,submitVictory,toyRanks} from './toy.js';
// 入口：加载数据 / 引擎 / 天梯，串起首页 → 开局 → 备战 → 战斗 → 奖励 → 结算。
import { loadEngine, makeCard, hydrateCard, buildLine, applyTactics, applyRunBuff, runMultiplier, engineWasm, iconFor } from './engine.js';
import { Duel, DuelView } from './duel.js';
import * as G from './game.js';
import * as Tracking from './player-data.js';
import * as Saves from './saves.js';
import * as UI from './ui.js';
import { el, cardEl, renderBattleShell, sleep, statLine } from './ui.js';
import { skillMeta, effectiveSkillLevel } from './skills.js';
import { workshopAccount, workshopNameValid } from './workshop.js';
import { HEROES } from './heroes.js';
import {ArenaView} from './arena.js';
import {CoopView} from './coop.js';
import { installFortune } from './fortune.js';
import { installDailyWife } from './daily-wife.js';
import {isTacticEnabled,shownSkillLevel} from './rare-skills.js';

const LOG = [];
function logEvent(kind, data) {
  try {
    LOG.push({ t: new Date().toISOString(), kind, data });
    if (LOG.length > 3000) LOG.shift();
  } catch { /* ignore */ }
}
window.__ncLog = LOG;

function downloadLog() {
  const text = LOG.map((e) => '[' + e.t + '] ' + e.kind + ' ' + JSON.stringify(e.data)).join('\n');
  const blob = new Blob([text || '(empty)'], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'namerena-log-' + Date.now() + '.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}

const state = G.createState();
let current = 'home';
let duelView = null;
// 暂停会话按遭遇保存，回到同一敌人时保留召唤物和完整机制状态。
const escapedDuels = new Map();
let fieldPreview = null;
let arenaView = null;
let forgeSel = null;
let draft = null;

const root = document.getElementById('screen');
const overlay = document.getElementById('overlay');
const toastEl = document.getElementById('toast');

function toast(msg, ms = 1900) {
  toastEl.textContent = msg;
  toastEl.classList.add('is-on');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toastEl.classList.remove('is-on'), ms);
}

function nav(screen, render) {
  current = screen;
  document.body.dataset.screen = screen;
  render();
  paintTopbar();
  // 地图与备战可预饮药水；奖励、首页和联机不展示此快捷入口。
  const dock = document.getElementById('potion-dock');
  if (['map','prep','battle'].includes(screen)) {
    UI.renderPotionDock(state,usePotion);
    const nextDock=document.getElementById('potion-dock');
    nextDock?.classList.toggle('potion-dock--field',screen!=='battle');
    // 场外内联放在内容区顶部，避免固定药水栏遮挡备战标题。
    if(nextDock){if(screen==='battle')UI.mountUtility(nextDock);else root.querySelector('section')?.prepend(nextDock);}
  }
  else if (dock) dock.style.display = 'none';
  UI.renderScoreBadge(state, screen === 'map' || screen === 'battle');
}

function sheet(...kids) {
  overlay.replaceChildren(el('div', { class: 'sheet' }, ...kids));
  overlay.classList.remove('hidden');
}

// 同一窗口包含左侧立绘和右侧交易区，商人标题固定在立绘上方。
function shopSheet(kind, ...kids) {
  sheet(...kids);
  const panel = overlay.querySelector('.sheet');
  const weapon = kind === 'weapon';
  const curse = kind === 'curse';
  // 构造商人沿用包含左侧立绘的商店窗口。
  const construct = kind === 'construct';
  const title = weapon ? '武器商人' : curse ? '诅咒商人' : construct ? '构造商人' : '商人';
  if (weapon) panel.classList.add('sheet--merchant');
  overlay.replaceChildren(el('div', { class: 'shop-stage' + (weapon ? ' shop-stage--weapon' : ''), role: 'dialog', 'aria-label': title },
    el('aside', { class: 'shop-stage__character' }, el('h2', {}, title),
      el('img', { class: 'shop-stage__portrait', src: construct ? 'assets/characters/construct-merchant.webp' : weapon ? 'assets/characters/weapon-merchant.webp' : curse ? 'assets/characters/curse-merchant.webp' : 'assets/characters/merchant.webp',
        alt: title + '立绘', width: 800, height: 800, decoding: 'async' })), panel));
}

function closeSheet() {
  fieldPreview?.dispose();fieldPreview=null;
  overlay.classList.add('hidden');
  overlay.replaceChildren();
}

// 右键只拦截，不允许它触发弹窗关闭或地图拖动。
for (const type of ['contextmenu', 'auxclick', 'pointerdown', 'mousedown', 'mouseup']) {
  document.addEventListener(type, (e) => {
    if (type !== 'contextmenu' && e.button !== 2) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}
overlay.addEventListener('click', (e) => { if (e.button === 0 && e.target === overlay) closeSheet(); });

// ————————————————————— 页头

function paintTopbar() {
  const slot = document.getElementById('topbar-slot');
  if (!slot) return;
  slot.replaceChildren(UI.topbar(current==='arena'?{...state,run:null}:state, {
    screen: current,
    onHome: () => { if (!duelView) home(); },
    onHelp: help,
    onCodex: codex,
    onLog: downloadLog,
  }));
}

function codex() {
  sheet(UI.codexSheet(state));
  document.querySelector('.sheet')?.classList.add('sheet--full');
}

function help() {
  sheet(
    el('h2', {}, '玩法'),
    el('ul', { class: 'help-list' },
      el('li', {}, el('b', {}, '名字即卡牌。'), ' 卡面上的八围、技能与头像全部由 tswn_core 从名字算出；同名同战队永远得到同一张卡。'),
      el('li', {}, el('b', {}, '开局。'), TOY ? ' 角色名和战队名均使用 Bilibili 用户名，不提供重抽。' : ' 你只决定战队名（不能含 !）；自身名字随机，属性、技能和熟练度都是抽出来的。'),
      el('li', {}, el('b', {}, '稀有技能。'), ' 开局净化／幻术改为另一项等熟练度随机技能。幻术仅能从商店金卡或武器获得，有效熟练度最高 5，幻术战术禁用。'),
      el('li', {}, el('b', {}, '未存档皇冠。'), ' 同一位置第二次读档后皇冠永久消失；保留皇冠通关为金色胜利。'),
      el('li', {}, el('b', {}, '每回合。'), ' 从技能组里抽 3 张技能卡和一份能量；主动技点选打出，能量不足的牌会变灰。普通攻击 0 能量、永远可用。'),
      el('li', {}, el('b', {}, '被动自动。'), ' 反击、反弹、护身符不占手牌，满足条件时自行发动；蓄盾则在每回合开始时按熟练度自动累积。'),
      // 能力规则与战术熟练度加成分开说明，避免误解蓝色加号。
      el('li', {}, el('b', {}, '能力卡。'), ' 仅从补给和商店获得，持有即永久生效，可在物品栏销毁。完全相同效果只保留高值；能力只降低 MP 消耗或独立增强技能数值，不改变熟练度。受强化的手牌技能名会显示为蓝色粗体并带 +。'),
      el('li', {}, el('b', {}, '行动节奏。'), ' 每打出一次，对手会立刻应手一次；你也可以点「结束回合」提前收手。双方每回合的行动次数相同。'),
      el('li', {}, el('b', {}, '对手。'), ' 开战前从天梯 1A 抓取：取最底下第一个正分成员作为第一位对手，之后沿排名向上。'),
      el('li', {}, el('b', {}, '地图。'), ' 每层是一张随机有向图：只能往前走，所有路都汇聚到该层名次最高的天梯选手；赢下终点进入下一层，共 10 层。'),
    ),
    el('p', { class: 'muted small' }, `引擎 tswn_core ${state.core || '0.7.0'} / wasm ${state.wasm || '0.5.6'} · 战斗规则为本作实现的回合制，八围与技能来自引擎构建结果。`),
    el('button', { class: 'primary', type: 'button', onclick: closeSheet }, '知道了'),
  );
}

// ————————————————————— 首页 / 开局

// 首页标题：抽一句 tswn 的「随机 Say」（接口 no-store、允许跨域）
const SAY_URL = 'https://shenjack.top:10007/api/say/random';

function cleanSay(raw) {
  return String(raw || '')
    // QQ 表情三种写法 + 全角括号，统一去掉
    .replace(/[[［]表情[:：]\d+[\]］]/g, '')
    .replace(/[[［]face[:：]\d+[\]］]/gi, '')
    .replace(/[[［]CQ:face,id=\d+[\]］]/gi, '')
    .replace(/[[［]图片[\]］]/g, '[图]')
    .replace(/\s+/g, ' ')
    .trim();
}

// 一分钟只抽一次：缓存最近一次 Say，过期才重新请求
const SAY_TTL = 60 * 1000;
let sayCache = { text: '', at: 0 };
let sayFetching = false;

function applySay(node, text) {
  if (!node) return;
  if (text.length > 34) text = text.slice(0, 34) + '…';
  node.textContent = text;
  node.classList.toggle('home__title--say', text.length > 14);
}

// 地图副标题也用一句 Say（复用同一个缓存，1 分钟内不重复请求）
async function loadSayInto(node) {
  if (TOY) return;
  if (!node) return;
  if (sayCache.text) node.textContent = sayCache.text;
  if (sayCache.text && Date.now() - sayCache.at < SAY_TTL) return;
  if (sayFetching) return;
  sayFetching = true;
  try {
    const res = await fetch(SAY_URL, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const text = cleanSay(data?.say);
    if (!text) return;
    sayCache = { text, at: Date.now() };
    node.textContent = text;
  } catch { /* 失败就保留现有文案 */ }
  finally { sayFetching = false; }
}

async function loadSayTitle() {
  if (TOY) return;
  const node = document.getElementById('home-title');
  if (!node) return;                      // 不在首页就不抽
  if (sayCache.text && Date.now() - sayCache.at < SAY_TTL) {
    applySay(node, sayCache.text);        // 一分钟内复用
    return;
  }
  if (sayFetching) return;
  sayFetching = true;
  try {
    const res = await fetch(SAY_URL, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (!data || data.ok === false) return;
    const text = cleanSay(data.say);
    if (!text) return;
    sayCache = { text, at: Date.now() };
    applySay(node, text);
  } catch { /* 抽不到就保留当前标题 */ }
  finally { sayFetching = false; }
}

// 首页停留期间每分钟自动换一句（每 10 秒检查一次是否过期）
setInterval(() => { loadSayTitle(); }, 10 * 1000);

// ————————————————————— 存档槽位（每账号 10 个，优先存服务器）

function runSummary(st) {
  const run = st?.run;
  if (!run || run.status !== 'active') return '';
  const team = (st.collection || []).filter((c) => (run.teamIds || []).includes(c.id)).map((c) => c.name).join('/');
  return `第 ${run.layer || 1} 层 · ${run.index || 0} 战 · ${team || '无队伍'}`;
}

async function openSaves() {
  const paint = async () => {
    const info = await Saves.list();
    const slots = [];
    const bySlot = new Map((info.slots || []).map((s) => [s.slot, s]));
    for (let i = 1; i <= (info.maxSlots || 10); i++) slots.push({ slot: i, entry: bySlot.get(i) || null });
    const hasRun = state.run && state.run.status === 'active';
    const body = el('div', { class: 'save-list' },
      el('p', { class: 'muted small' }, (info.source === 'server'
        ? (info.loggedIn ? '存档保存在账号里，换设备也能读。' : '未登录：临时存在本机浏览器。')
        : '本机存档（服务器存档未启用）。') + ' 每账号最多 ' + (info.maxSlots || 10) + ' 个。'),
      el('div', { class: 'muted small' }, hasRun ? '当前：' + runSummary(state) : '当前没有进行中的局'),
      ...slots.map(({ slot, entry }) => el('div', { class: 'save-row' + (entry ? '' : ' is-empty') },
        el('span', { class: 'save-slot' }, '槽位 ' + slot),
        el('div', { class: 'save-info' },
          el('b', {}, entry ? entry.summary || '（无描述）' : '空'),
          entry ? el('small', {}, new Date(entry.updated_at).toLocaleString()) : null),
        el('div', { class: 'save-ops' },
          entry ? el('button', { class: 'ghost', type: 'button', onclick: async () => {
            const got = await Saves.load(slot);
            if (!got || !G.restoreSnapshot(state, got.payload)) return toast('读档失败', 2000);
            closeSheet();
            toast('已读取槽位 ' + slot, 2000);
            if (state.run?.status === 'active') mapScreen(); else if(TOY&&state.run?.status==='won')endScreen();else home();
          } }, '读取') : null,
          hasRun ? el('button', { class: 'ghost', type: 'button', onclick: async () => {
            const res = await Saves.save(slot, G.snapshot(state), runSummary(state));
            if (res.source === 'error') return toast(res.message || '存档失败', 2200);
            toast('已存入槽位 ' + slot + (res.source === 'server' ? '（账号）' : '（本机）'), 2000);
            paint();
          } }, '存档') : null,
          entry && !TOY ? el('button', { class: 'ghost', type: 'button', onclick: async () => {
            const got = await Saves.load(slot);
            if (!got) return toast('读档失败', 2000);
            const stamp = new Date().toISOString().slice(0, 10);
            Saves.downloadText(`namerena-slot-${slot}-${stamp}.txt`,
              Saves.encodeFile(got.payload, got.summary || ''));
            toast('已下载槽位 ' + slot + ' 的存档文件', 2000);
          } }, '下载') : null,
          entry ? el('button', { class: 'ghost ghost--del', type: 'button', onclick: async () => {
            await Saves.remove(slot);
            paint();
          } }, '删除')
            : !TOY && el('button', { class: 'ghost', type: 'button', onclick: () => {
              const pick = document.createElement('input');
              pick.type = 'file';
              pick.accept = '.txt,text/plain';
              pick.onchange = async () => {
                const file = pick.files && pick.files[0];
                if (!file) return;
                try {
                  const got = Saves.decodeFile(await file.text());
                  const res = await Saves.save(slot, got.payload, got.summary || ('导入 ' + file.name));
                  if (res.source === 'error') return toast(res.message || '导入失败', 2200);
                  toast('已导入到槽位 ' + slot, 2000);
                  paint();
                } catch (err) {
                  toast('导入失败：' + (err && err.message ? err.message : '文件无法识别'), 2600);
                }
              };
              pick.click();
            } }, '导入 txt')))));
    sheet(el('div', {}, el('h2', {}, '存档'), body,
      el('div', { class: 'result__actions' }, el('button', { class: 'primary', type: 'button', onclick: closeSheet }, '关闭'))));
  };
  await paint();
}
// 大逃杀返回首页只停止轮询，服务器中的参赛状态保留，可从大厅重连。
// 合作模式复用多人界面生命周期，不覆盖单人存档。
function coopScreen() {
  if (TOY) return home();
  arenaView?.dispose();
  nav('arena',()=>{arenaView=new CoopView(root,{onHome:home});arenaView.open();});
}

function arenaScreen() {
  if (TOY) return home();
  arenaView?.dispose();
  nav('arena',()=>{arenaView=new ArenaView(root,{onHome:home});arenaView.open();});
}

function home() {
  arenaView?.dispose();arenaView=null;
  // 放弃或结束战斗后及时释放持久会话。
  duelView?.duel.dispose();
  duelView = null;
  nav('home', () => UI.renderHome(root, state, {
    versions: { wasm: state.wasm || '0.5.6', core: state.core || '0.7.0' },
    onArena: arenaScreen,
    onCoop: coopScreen,
    onRanks: ranksScreen,
    onChaos:()=>{draft=null;newRunSetup('chaos');},
    onStats: statsScreen,
    onNewRun:()=>{newRunMode='standard';draft=null;newRunSetup();},
    onSaves: openSaves,
    onContinue: () => (state.run?.selectedId ? prep() : mapScreen()),
    onForge: forgeScreen,
    onHeroes: heroesScreen,
  }));
  // 每次回到首页都换一句随机 Say
  loadSayTitle();
}

function safeCard(name, clan) {
  try { return makeCard(name, clan); } catch (e) { console.error(e); return null; }
}

// 排行榜仅在玩家打开时读取，不轮询；由平台绑定 Bilibili 身份。
async function ranksScreen() {
  const body=el('div',{},'正在读取排行榜…');
  sheet(el('h2',{},'通关天梯总分榜'),body,el('button',{class:'ghost',onclick:closeSheet},'关闭'));
  try{
    const [list,my]=await toyRanks();
    const rows=Array.isArray(list)?list:(list?.list||[]);
    body.replaceChildren(el('p',{},my?.rank?'我的排名：'+my.rank+' · '+my.score+' 分':'尚无上榜记录'),
      el('p',{class:'muted small'},'仅完整通关后上传最终天梯总分；保留历史最高成绩。'),
      rows.length?el('ol',{},rows.map(row=>el('li',{},'#'+row.rank+' '+row.nickname+' · '+row.score+' 分'))):el('p',{},'暂无记录'));
  }catch(error){body.replaceChildren(el('p',{},error.message),el('button',{class:'secondary',onclick:ranksScreen},'重试'));}
}

function endScreen() {
  nav('end',()=>UI.renderEnd(root,state,{onNewRun:()=>{draft=null;newRunSetup();},onHome:home,onRanks:ranksScreen}));
  if(!TOY||state.run?.status!=='won')return;
  const run=state.run,notice=el('p',{'aria-live':'polite'},'正在上传通关总分…');
  const upload=async()=>{
    notice.replaceChildren('正在上传通关总分…');
    try{await submitVictory(run,()=>G.persist(state));notice.replaceChildren('通关总分已上传：'+run.score+' 分');}
    catch(error){notice.replaceChildren(el('span',{},error.message+' '),el('button',{class:'secondary',onclick:upload},'重试上传'));}
  };
  root.querySelector('.end').append(notice);upload();
}

function teamSizeOf(lane) { return Number(String(lane)[0]) || 1; }

function syncDraft() {
  if (!draft) return;
  const size = teamSizeOf(draft.lane);
  draft.names = draft.names || [];
  while (draft.names.length < size) draft.names.push(G.randomName());
  draft.names.length = size;
  const played = 0; // 新一局从 2 倍开始，随后按已走过的节点衰减。
  if(draft.mode==='chaos')draft.chaosPool||=createChaosPool(draft.seed);
  draft.cards = draft.names.map((n) => {
    const card = n ? safeCard(n, draft.clan || '无名') : null;
    if(!card)return null;const ready=G.withRunBuff(G.replaceStarterRareSkills(card),played);
    if(draft.mode==='chaos'){ready.skillTraining={};ready.skillList=ensureChaosSkills({run:{mode:'chaos',seed:draft.seed,chaosPool:draft.chaosPool,forged:[]}},ready,ready.skillList);ready.chaosMode=true;}
    return ready;
  }).filter(Boolean);
}

let newRunMode='standard';
let toyIdentity=null;
async function newRunSetup(mode=null) {
  if(typeof mode==='string')newRunMode=mode;
  // 先确认平台身份，失败时提供重试，不回退到随机开局。
  if(TOY&&!toyIdentity){
    nav('newrun',()=>root.replaceChildren(el('section',{class:'setup'},el('h1',{},'正在读取 Bilibili 用户名…'))));
    try{toyIdentity=await toyProfile();if(current!=='newrun')return;}
    catch(error){if(current==='newrun')root.replaceChildren(el('section',{class:'setup'},el('h1',{},'暂时无法开始挑战'),el('p',{},error.message),el('button',{class:'primary',onclick:()=>newRunSetup()},'重试'),el('button',{class:'ghost',onclick:home},'返回首页')));return;}
  }
  if (!draft) draft = { mode:newRunMode,seed:Date.now()>>>0, clan: '青', lane: '1A', difficulty: 0, nodeCount: 40, names: [], rerolls: 3 };
  if(TOY){draft.clan=toyIdentity.nickname;draft.names=Array(teamSizeOf(draft.lane)).fill(toyIdentity.nickname);draft.rerolls=0;}
  syncDraft();
  nav('newrun', () => UI.renderNewRun(root, state, {
    draft,
    cardBonus: (card) => G.cardBonus(state, card),
    onHome: () => { draft = null; home(); },
    onChangeLane: (lane) => {
      draft.lane = lane;
      syncDraft();
      newRunSetup();
    },
    onChangeDifficulty: (difficulty) => {
      draft.difficulty = Math.max(0, Math.min(20, Number(difficulty) || 0));
      newRunSetup();
    },
    onChangeNodeCount: (nodeCount) => {
      draft.nodeCount = Math.max(20, Math.min(80, Math.round((Number(nodeCount) || 40) / 10) * 10));
      newRunSetup();
    },
    onChangeClan: (clan) => {
      if (TOY) return;
      const raw = String(clan || '').trim().slice(0, 18);
      // 「!」在 tswn 里是测试标记（@!），玩家不能用它当战队名
      const clean = raw.replace(/[!！]/g, '');
      if (clean !== raw) toast('战队名不能包含 !（那是引擎的测试标记）');
      draft.clan = clean;
      syncDraft();
      newRunSetup();
    },
    onRerollRow: (i) => {
      if(TOY)return;
      if (draft.rerolls <= 0) return;
      draft.rerolls -= 1;
      draft.names[i] = G.randomName();
      syncDraft();
      newRunSetup();
    },
    onRemoveName: (i) => {
      if(TOY)return;
      draft.names[i] = '';
      syncDraft();
      newRunSetup();
    },
    onRefillName: (i) => {
      if(TOY)return;
      draft.names[i] = G.randomName();
      syncDraft();
      newRunSetup();
    },
    onRerollAll: () => {
      if(TOY)return;
      if (draft.rerolls <= 0) return;
      draft.rerolls -= 1;
      draft.names = draft.names.map(() => G.randomName());
      syncDraft();
      newRunSetup();
    },
    onStart: async () => {
      if (!draft.cards || draft.cards.length < teamSizeOf(draft.lane)) return toast('还有空位，先填满名字');
      await G.startRun(state, {
        mode:draft.mode||'standard',
        seed:draft.seed??(Date.now()>>>0),
        lane: draft.lane || '1A',
        difficulty: draft.difficulty || 0,
        nodeCount: draft.nodeCount || 40,
        clan: draft.clan || '无名',
        ladder: state.ladder,
        starters: draft.cards,
      });
      draft = null;
      mapScreen();
      toast('新的一局：先选一条路');
      Tracking.startRun(state);
    },
  }));
}

// 上一局快照只读展示，不依赖仍可能被新局改写的 run/collection。
function statsScreen(mode = state.run?.status === 'active' ? 'current' : 'last') {
  const current = state.run?.status === 'active' ? { active:true, won:false, difficulty:state.run.difficulty || 0, nodeCount:state.run.nodeCount || 40, wins:state.run.wins || 0, journey:state.run.journey || [], relics:state.relics || [], collection:state.collection || [], streak:state.winStreak || 0 } : null;
  nav('stats', () => UI.renderRunStats(root, state, { mode, current, onHome:home, onCurrent:() => statsScreen('current'), onLast:() => statsScreen('last') }));
}
// ————————————————————— 备战

function prep() {
  nav('prep', () => UI.renderPrep(root, state, {
    tacticsByIds: (s, ids) => G.tacticsByIds(s, ids),
    bonusOf: (card) => G.cardBonus(state, card),
    cardBonus: (card) => G.cardBonus(state, card),
    ownedTacticObjects: (s) => G.ownedTacticObjects(s),
    forgeSelected: forgeSel,
    onPickSkillCard: (uid) => { forgeSel = forgeSel === uid ? null : uid; prep(); },
    onBack: () => {
      state.run.selectedId = null;
      G.persist(state);
      mapScreen();
    },
    onEquipWeapon: (weaponId, charId) => {
      const card = state.collection.find((c) => c.id === charId), before = UI.cardValueSnapshot(card);
      const w = G.equipWeapon(state, weaponId, charId);
      if (w) toast('已装备 ' + w.name, 1500);
      prep();
      requestAnimationFrame(() => UI.showCardChanges(charId, before, UI.cardValueSnapshot(card)));
    },
    onUnequip: (charId) => {
      const card = state.collection.find((c) => c.id === charId), before = UI.cardValueSnapshot(card);
      const w = G.unequipWeapon(state, charId);
      if (w) toast('已卸下 ' + w, 1500);
      prep();
      requestAnimationFrame(() => UI.showCardChanges(charId, before, UI.cardValueSnapshot(card)));
    },
    onToggleTeam: (id) => {
      const result = G.toggleTeamMember(state, id);
      if (!result.ok) toast(result.reason);
      prep();
    },
    onForgeHover: (id, ev) => {
      if (!forgeSel) return;
      const card = (state.run.skillCards || []).find((s) => s.uid === forgeSel);
      if (card?.kind === 'attribute') {
        return UI.showCursorTip('属性锻造必定成功：' + G.attributeForgeSummary(card), ev.clientX, ev.clientY, 'green');
      }
      const p = G.forgeChance(state, id, card);
      const tone = p <= 0 ? 'red' : p < 0.33 ? 'red' : p <= 0.66 ? 'yellow' : 'green';
      UI.showCursorTip(p > 0 ? '锻造成功率 ' + Math.round(p * 100) + '%' : '已到上限，不能再锻', ev.clientX, ev.clientY, tone);
    },
    onForgeLeave: () => UI.hideTip(),
    onPickChampion: (id) => {
      if (forgeSel) {
        const res = G.forgeSkill(state, forgeSel, id);
        forgeSel = null;
        UI.hideTip();
        toast(res.chance <= 0
          ? '已达上限，不能再锻'
          : res.ok
            ? res.attribute ? `属性锻造完成：${G.attributeForgeSummary({ kind: 'attribute', attrs: res.attrs })}` : `锻造成功（${Math.round(res.chance * 100)}%）`
            : `锻造失败（成功率 ${Math.round(res.chance * 100)}%）`);
        prep();
        return;
      }
      state.run.championId = id;
      G.persist(state);
      prep();
    },
    onToggleTactic: (id) => {
      const ids = state.run.tacticIds;
      const i = ids.indexOf(id);
      if (i >= 0) ids.splice(i, 1);
      else if (ids.length < 2) ids.push(id);
      else return toast('最多挂 2 张战术卡');
      G.persist(state); prep();
    },
    onFight: fight,
  }));
}

// ————————————————————— 战斗

async function fight() {
  const run = state.run;
  const opp = G.currentOpponent(state);
  const team = (run.teamIds || []).map((id) => state.collection.find((c) => c.id === id)).filter(Boolean);
  // 对手缺失属于节点数据异常，不能误报为玩家队伍不满。
  if (!team.length) return toast('请选择出战角色');
  if (!opp?.cards?.length) {
    const node = G.currentNode(state);
    logEvent('fight.blocked', { reason: 'missing_opponent', nodeId: node?.id, kind: node?.kind });
    return toast('当前节点没有可用的对手，请返回地图重试');
  }
  const tactics = G.tacticsByIds(state, run.tacticIds);
  const mult = runMultiplier(run.index);
  // 每场都换种子：同一关重试、同一队伍再打，对手的行动序列也不会固定
  G.rollBattleSeed(run);
  G.persist(state);
  logEvent('fight.seed', { seed: G.battleSeed(run), index: run.index, lane: run.lane });
  // 已落在角色基础值上的保底/锻造不再重复乘算；开战前修复旧换装丢失的技能。
  const lines = team.map((c) => {
    const ready = G.prepareBattleCard(state, c);
    const prepared = applyTactics(ready.runMult ? ready : applyRunBuff(ready, mult), tactics);
    return buildLine(G.applyRelicBattleBonuses(prepared, state.relics || []));
  });
  const oppLines = (opp.cards || []).map((c) => buildLine(c));
  const input = [...lines, '', ...oppLines, `seed:${G.battleSeed(run)}@!`].join('\n');
  const wasm = engineWasm();
  let initial;
  try {
    // 仅查询开局身份与队伍，不自动跑完整场战斗。
    const probe = new wasm.BattleSession(input, { include_icons: false, max_rounds: 20000 });
    try { initial = { initial_states: probe.initial_states() }; }
    finally { probe.free(); }
  } catch (e) {
    console.error(e);
    return toast(`这场对局无法开始：${e.message || e}`);
  }
  const names = new Set(team.map((c) => c.name));
  // 玩家永远是输入里的第一组（input_team_index === 0）；不能拿 initial_states[0] 猜，
  // 引擎可能把 team1 排在前面，猜错就会把「对面赢」当成自己赢。
  const me = initial.initial_states.find((s) => s.input_team_index === 0 && s.owner_id == null)
    || initial.initial_states.find((s) => s.input_team_index === 0)
    || initial.initial_states.find((s) => names.has(s.id_name))
    || initial.initial_states[0];
  logEvent('fight.initial', { playerTeam: me?.team_index, states: initial.initial_states.map((s) => ({ id: s.id, name: s.id_name, team: s.team_index, hp: s.max_hp, skills: s.skills })) });
  logEvent('fight.initial', {
    playerTeam: me?.team_index,
    teamNames: team.map((c) => c.name),
    states: initial.initial_states.map((s) => ({ id: s.id, name: s.id_name, team: s.team_index, hp: s.max_hp, skills: s.skills })),
  });
  // 战斗蓝字以天然属性 + 永久锻造为基线，实际值已包含武器、保底与战术。
  const battleTeam = team.map((c) => ({ ...c, battleBase: G.curseBaseStats(c) }));
  // 遗物只在创建本场战斗时注入，引擎直接管理一回合状态及到期清除。
  if(run.mode==='chaos'){run.chaosBattleActive=true;G.persist(state);}
  const encounterKey=run.seed+':'+run.layer+':'+run.selectedId;
  const savedDuel=escapedDuels.get(encounterKey);
  const sameTeam=savedDuel&&!savedDuel.disposed&&team.every(c=>run.fieldStates?.[c.id])
    &&savedDuel.team.map(c=>c.id).join('|')===team.map(c=>c.id).join('|')
    &&savedDuel.input.split('\nseed:')[0]===input.split('\nseed:')[0]
    &&JSON.stringify(savedDuel.relics)===JSON.stringify(state.relics||[]);
  if(savedDuel&&!sameTeam)savedDuel.dispose();
  const duel = sameTeam ? savedDuel : new Duel({ wasm, iconFor }, { chaosRun:run.mode==='chaos'?run:null,input, playerTeam: me.team_index, champion: team[0], team: battleTeam, enemies: opp.cards, abilities: state.abilities, relics: state.relics || [] });
  duel.configureSession = session => restoreFieldResources(session,run.selectedId,team,true);
  if(sameTeam){
    // 暂停期间服用的药水直接同步回原会话；属性预饮随恢复后的当前行动生效。
    for(const card of team){
      const actor=duel.session.current_states().find(s=>s.id===fieldActor(duel.session,team,card)?.id);
      for(const id of run.preBattlePotions?.[card.id]||[])duel.session.use_potion(actor.id,potionCode(id));
    }
    // 原会话保留完整状态；地图上的生命/能量回复通过资源同步接口写回。
    syncFieldResources(duel,team);
    duel.frames=[];duel.initialStates=duel.session.current_states();duel.replay=null;duel.needsAdvance=true;
  }
  if(sameTeam)consumeFieldResources(team);
  escapedDuels.delete(encounterKey);
  nav('battle', () => {
    renderBattleShell(root, state, null, {
      onSpeed: (x) => {
        if (duelView) {
          if (x === 'manual') duelView.manual = true;
          else { duelView.manual = false; duelView.speed = x; }
        }
        document.querySelectorAll('.speed').forEach((b) => b.classList.toggle('is-active', b.dataset.speed === String(x)));
      },
      onSkip: () => { if (duelView) duelView.skip = true; },
      onEscape: escapeBattle,
    });
    duelView = new DuelView(root, duel, {
      seed: G.battleSeed(run),
      // A14 覆盖常规开场满血；篝火休息在该难度下仅提高到 90%。
      startHpPct: run.difficulty >= 14 ? (run.restBuff ? .9 : .75) : (run.restBuff ? 1.25 : 0),
      onFinish: ({ won, replay }) => finishDuel(won, replay),
    });
  });
  if (run.restBuff) { run.restBuff = false; G.persist(state); }
  duelView.start();
  UI.renderPotionDock(state, usePotion);
}
function potionCode(id) {
  const meta = G.potionById(id);
  return meta ? meta.field + 1 : 0;
}

// 原始身份与角色卡一一对应，地图回复和逃跑存档共用引擎快照。
// 同名卡按输入槽位映射本体，不用显示名字查找，避免服药或逃跑串到队友。
const fieldActor = (session,team,card) => session.initial_states().filter(s=>s.input_team_index===0&&s.owner_id==null)[team.findIndex(c=>c.id===card.id)];
const fieldRow = (session,team,card,rows) => rows.find(row=>row[3]===0&&row[1].root_owner===fieldActor(session,team,card)?.id);
function restoreFieldResources(session,nodeId,team,consume){
  const run=state.run;
  const rows=JSON.parse(session.encounter_snapshot());
  for(let i=0;i<rows.length;i++){
    const card=team.find(c=>fieldActor(session,team,c)?.id===rows[i][1].root_owner);
    const previous=rows[i][3]===0 ? run.fieldStates?.[card?.id] : (run.encounters?.[nodeId]||[]).find(row=>row[0]===rows[i][0]&&row[3]===rows[i][3]&&row[1].root_owner===rows[i][1].root_owner);
    if(previous)rows[i]=[rows[i][0],previous[1],previous[2],rows[i][3]];
  }
  if(run.encounters?.[nodeId]?.length||Object.keys(run.fieldStates||{}).length)session.restore_encounter(JSON.stringify(rows));
  if(consume){
    for(const card of team){
      const actor=session.current_states().find(s=>s.id===fieldActor(session,team,card)?.id);
      if(!actor?.alive)continue;
      for(const id of run.preBattlePotions?.[card.id]||[])session.use_potion(actor.id,potionCode(id));
    }
    consumeFieldResources(team);
    G.persist(state);
  }
}
// 只消费实际出战者的状态；替补角色的 debuff 和预饮药水必须继续保留。
function consumeFieldResources(team){
  G.consumeFieldResources(state,team);
}
function syncFieldResources(duel,team){
  const packet=[];
  for(const card of team){
    const saved=state.run.fieldStates?.[card.id];
    const actor=duel.session.current_states().find(s=>s.id===fieldActor(duel.session,team,card)?.id);
    if(saved&&actor?.alive)packet.push(actor.id,saved[1].hp,saved[1].magic_point);
  }
  if(packet.length)duel.session.set_field_resources(new Int32Array(packet));
}
function useFieldPotion(id){
  const run=state.run,item=run.potions?.find(p=>p.id===id&&p.n>0),meta=G.potionById(id);
  if(!item||!meta)return;
  const team=(run.teamIds||[]).map(id=>state.collection.find(c=>c.id===id)).filter(Boolean);
  if(!team.length)return toast('请先选择出战角色');
  // 使用完整构建和难度起始体力，预览与真正开战采用相同的资源基线。
  const tactics=G.tacticsByIds(state,run.tacticIds);
  const lines=team.map(card=>buildLine(G.applyRelicBattleBonuses(applyTactics(G.prepareBattleCard(state,card),tactics),state.relics||[])));
  const input=[...lines,'',buildLine(makeCard('药水预览','青')),'seed:'+G.battleSeed(run)+'@!'].join('\n');
  const probe=new (engineWasm().BattleSession)(input,{include_icons:false});
  const playerTeam=probe.initial_states().find(s=>s.input_team_index===0).team_index;probe.free();
  const duel=new Duel({wasm:engineWasm(),iconFor},{input,playerTeam,champion:team[0],team,abilities:state.abilities,relics:state.relics||[]});
  duel.startHpPct=run.difficulty>=14?(run.restBuff?.9:.75):(run.restBuff?1.25:0);
  duel.configureSession=session=>restoreFieldResources(session,null,team,false);
  const session=duel.simulate(true);
  fieldPreview?.dispose();fieldPreview=duel;
  const choose=card=>{
    const live=run.potions?.find(p=>p.id===id&&p.n>0);
    if(!live)return;
    const actor=session.current_states().find(s=>s.id===fieldActor(session,team,card)?.id);
    if(!actor?.alive||actor.hp<=0)return toast('倒下的角色不能服药');
    if(id==='hp'||id==='mp'){
      session.use_potion(actor.id,potionCode(id));
      const row=fieldRow(session,team,card,JSON.parse(session.encounter_snapshot()));
      run.fieldStates||={};run.fieldStates[card.id]=row;
    }else{
      run.preBattlePotions||={};(run.preBattlePotions[card.id]||=[]).push(id);
    }
    live.n--;G.persist(state);
    const after=session.current_states().find(s=>s.id===actor.id);
    duel.dispose();closeSheet();UI.renderPotionDock(state,usePotion);
    toast(card.name+'：'+(id==='hp'?'HP '+after.hp+'/'+after.max_hp:id==='mp'?'MP '+after.magic_point+'/100':'已预饮，开战首回合生效'),3000);
  };
  // 弹窗关闭也释放临时会话，正式战斗与它完全独立。
  sheet(el('h2',{},'使用'+meta.name),...team.map(card=>{
    const actor=session.current_states().find(s=>s.id===fieldActor(session,team,card)?.id);
    return el('button',{class:'secondary',type:'button',disabled:!actor?.alive,onclick:()=>choose(card)},card.name+' · HP '+actor?.hp+'/'+actor?.max_hp+' · MP '+actor?.magic_point);
  }),el('button',{class:'ghost',type:'button',onclick:()=>{duel.dispose();closeSheet();}},'取消'));
}
function escapeBattle(){
  const view=duelView,run=state.run;
  if(!view||view.done||!view.interactive||!view.waitingState)return toast('请在自己的行动回合逃跑');
  const actor=view.duel.session.current_states().find(s=>s.id===view.waitingState.id);
  const enemies=view.duel.session.current_states().filter(s=>s.input_team_index!==0&&s.alive);
  const allies=view.duel.session.current_states().filter(s=>s.input_team_index===0);
  const chance=G.escapeChance(allies,enemies);
  // 按原始阵营比较存活本体的智敏外显值；连续尝试消耗独立随机结果。
  view.interactive=false;
  if(view.rng()>=chance){
    view.potionUsed=false;view.pendingPotion=0;view.clearWaiting();view.handEl.replaceChildren();
    view.duel.queue(actor.id,256,0,0);
    toast('逃跑失败（成功率 '+Math.round(chance*100)+'%），进入敌方回合');
    view.step();return;
  }
  const snapshot=JSON.parse(view.duel.session.escape());
  run.encounters||={};
  run.encounters[run.selectedId]=snapshot.filter(row=>row[3]!==0);
  run.fieldStates||={};
  for(const card of view.duel.team){
    const row=fieldRow(view.duel.session,view.duel.team,card,snapshot);
    if(row)run.fieldStates[card.id]=row;
  }
  escapedDuels.set(run.seed+':'+run.layer+':'+run.selectedId,view.duel);
  view.done=true;view.clearWaiting();clearTimeout(view.berserkTimer);
  duelView=null;run.selectedId=null;run.chaosBattleActive=false;G.persist(state);
  toast('逃跑成功，双方血量保留，MP 已恢复默认值',3000);mapScreen();
}

function usePotion(id) {
  const run = state.run;
  if(!run)return;
  if(current==='map'||current==='prep')return useFieldPotion(id);
  if (!duelView || duelView.done || !duelView.interactive || !duelView.waitingState) return;
  const item = (run.potions || []).find((p) => p.id === id && p.n > 0);
  if (!item) return;
  if (duelView.potionUsed) return toast('这回合已经喝过药水了');
  item.n -= 1;
  // 回复直接写入真实会话；逃跑前喝下的药水也不会丢失或重复结算。
  duelView.duel.session.use_potion(duelView.waitingState.id,potionCode(id));
  // 界面同步同一药效，实际数值已写入引擎，不再随出牌重复提交。
  const metaNow = G.potionById(id);
  if (metaNow) duelView.previewPotion(metaNow, duelView.waitingState);
  duelView.potionUsed = true;
  G.persist(state);
  UI.renderPotionDock(state, usePotion);
  const meta = G.potionById(id);
  toast(G.potionDescription(meta), 3600);
}

function showSettleBar(won) {
  let bar = document.getElementById('settle-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'settle-bar';
    bar.className = 'settle-bar';
    UI.mountUtility(bar);
  }
  bar.replaceChildren(el('button', { class: 'primary', type: 'button', onclick: () => { bar.remove(); afterBattle(won); } }, '结算'));
}

async function finishDuel(won, replay) {
  G.recordBattleResult(state, won, replay.rounds_advanced);
  const me = replay.final_states.find((s) => s.team_index === duelView.duel.playerTeam);
  const foe = replay.final_states.find((s) => s.team_index !== duelView.duel.playerTeam);
  await sleep(500);
  sheet(
    el('div', { class: `result ${won ? 'result--win' : 'result--lose'}` },
      el('div', { class: 'result__kicker' }, won ? 'VICTORY' : 'DEFEAT'),
      el('h2', {}, won ? '击倒对手' : '你被击倒'),
      el('p', { class: 'muted' }, won
        ? `共 ${replay.frames.length} 帧 · 你剩余 ${Math.max(0, Math.round(me?.hp ?? 0))} 体力`
        : `共 ${replay.frames.length} 帧 · 对手剩余 ${Math.max(0, Math.round(foe?.hp ?? 0))} 体力`),
    ),
    el('div', { class: 'result__actions' },
      el('button', { class: 'secondary', type: 'button', onclick: () => { closeSheet(); showSettleBar(won); } }, '浏览战斗数据'),
      el('button', { class: 'primary', type: 'button', onclick: () => { closeSheet(); afterBattle(won); } }, won ? '直接结算' : '看看结果'),
    ),
  );
}
function afterBattle(won) {
  // 正常胜负结算结束当前遭遇，不把上一战的场外资源带入下一节点。
  delete state.run.encounters?.[state.run.selectedId];
  consumeFieldResources(duelView?.duel.team||[]);
  if(state.run?.mode==='chaos'){state.run.chaosBattleActive=false;G.persist(state);}
  duelView = null;
  if (!won) {
    const dropped = G.dropForged(state);
    const lostScore = G.loseScore(state);
    const run = state.run;
    const weaponRng = G.mulberry32((run.seed ^ Math.imul(run.index || 0, 2654435761) ^ (run.downed || []).length) >>> 0);
    const weaponResult = G.settleDefeatWeapons(state, run.teamIds || [], weaponRng);
    // 这一场出战的人全部倒下，本局不能再上
    run.downed = [...new Set([...(run.downed || []), ...(run.teamIds || [])])];
    run.teamIds = [];
    G.persist(state);
    const usable = state.collection.filter((c) => !run.downed.includes(c.id));
    if (usable.length >= (run.teamSize || 1)) {
      const weaponNotice = weaponResult.recovered.length || weaponResult.lost.length
        ? '武器回收 ' + weaponResult.recovered.length + ' 件、损失 ' + weaponResult.lost.length + ' 件，' : '';
      toast((dropped ? '战败：掉落 ' + dropped + ' 项锻造，' : '战败：') + weaponNotice + '扣 ' + lostScore + ' 分，换人重试', 2600);
      return prep();
    }
    G.advanceRun(state, false);
    Tracking.finishRun(state, false);
    return endScreen();
  }
  // 赢下这个节点：位置推进过去
  const node = G.clearNode(state);
  if (node && (node.kind === 'ladder' || node.kind === 'end')&&!node.payload?.trial) {
    const gain = G.addScore(state, node.payload?.score);
    if (gain) toast('天梯 +' + gain + ' 分', 1800);
  }
  if (node) {
    const dropRng = G.mulberry32((state.run.seed ^ (state.run.index * 7919)) >>> 0);
    const dropped = G.maybeDropWeapon(state, node, dropRng);
    if (dropped) toast('掉落武器「' + dropped.name + '」×'+dropped.quantity+'，已放进物品栏', 2400);
  }
  if (node && node.kind === 'end') {
    const finished = G.advanceLayer(state);
    if (finished) {
      Tracking.finishRun(state, true);
      return endScreen();
    }
    toast(`第 ${state.run.layer - 1} 层通过，进入第 ${state.run.layer} 层`, 2600);
    return mapScreen();
  }
  // 天梯节点的 Elo 分数已在 clearNode 后即时入账，三选一不再重复提供分数。
  const isLadderFight = (node?.kind === 'ladder' || node?.kind === 'end')&&!node?.payload?.trial;
  let offers = G.rollRewards(state, (state.run.seed + state.run.index * 7919) >>> 0, node?.kind === 'elite', node?.kind === 'filler' || node?.kind === 'elite', false, false, !isLadderFight);
  if (state.run.difficulty >= 15) offers = offers.slice(0, 2);
  nav('reward', () => UI.renderReward(root, state, offers, {
    onPickOffer: (o) => { G.applyReward(state, o); mapScreen(); },
  }));
}

// ————————————————————— 地图

function openInventory() {
  // 角色页内完成切换及换装，由面板保留当前交互并播放属性浮字。
  sheet(UI.inventorySheet(state, {
    cardBonus: (card) => G.cardBonus(state, card),
    onChaosTransfer:(from,id,to)=>G.transferChaosSkill(state,from,id,to),
    onDestroy: (kind, id, label) => {
      const ok = G.destroyItem(state, kind, id);
      toast(ok ? '已销毁 ' + (label || '') : '不能销毁（出战中的角色/无效对象）', 1800);
      return ok;
    },
    onEquipWeapon: (weaponId, charId) => {
      const w = G.equipWeapon(state, weaponId, charId);
      toast(w ? '已装备 ' + w.name : '装备失败', 1600);
      return w;
    },
    onUnequip: (charId) => {
      const w = G.unequipWeapon(state, charId);
      toast(w ? '已卸下 ' + w : '没有武器', 1600);
      return w;
    },
    onToggleTeam: (charId, replaceId) => {
      const result = G.toggleTeamMember(state, charId, replaceId);
      if (!result.ok) toast(result.reason);
      return result;
    },
  }));
  document.querySelector('.sheet')?.classList.add('sheet--full');
}

// 篝火锻造：先选角色，再选技能
const FORGE_STATS = [['hp', '体力'], ['atk', '攻'], ['def', '防'], ['spd', '速'], ['agi', '敏'], ['mag', '魔'], ['res', '抗'], ['wis', '智']];

function forgeAtCamp() {
  const pick = (charId) => {
    const card = state.collection.find((c) => c.id === charId);
    sheet(el('div', {}, el('h2', {}, '锻造 ' + (card?.name || '')), el('div', { class: 'inv__grid' }, FORGE_STATS.map(([key, label]) => el('button', {
      class: 'ghost inv__item',
      type: 'button',
      onclick: () => {
        const res = G.campForgeStat(state, charId, key);
        closeSheet();
        toast(res ? label + ' ' + res.from + ' → ' + res.to + '（×1.1 基础值）' : '锻造失败', 2400);
        mapScreen();
      },
    }, el('b', {}, label), el('small', {}, '基础 ' + (card?.stats?.[key] ?? '?'))))), el('h2', {}, '或者锻造一个技能'),
      el('div', { class: 'inv__grid' }, (card?.skillList || []).map((s) => el('button', {
        class: 'ghost inv__item',
        type: 'button',
        disabled: !!card.lostSkills?.[s.id]||(!s.chaos&&s.id==='sklshadow'&&shownSkillLevel(s)>=5), title: card.lostSkills?.[s.id] ? '本体技能已交换；武器贡献仍可发动，不能训练恢复本体' : !s.chaos&&s.id==='sklshadow'&&shownSkillLevel(s)>=5?'幻术有效熟练度已达到 5':undefined,
        onclick: () => {
          const res = G.campForge(state, charId, s.id);
          closeSheet();
          toast(res ? (skillMetaName(s.id) + ' 锻造完成：熟练度 ' + shownSkillLevel(res) + '，消耗 ×' + res.mpMul.toFixed(2)) : '锻造失败', 2400);
          mapScreen();
        },
      }, el('b', {}, skillMetaName(s.id)), el('small', {}, '熟练度 ' + shownSkillLevel(s) + (s.forge ? (' · 已锻 ' + s.forge + ' 次') : ''))))),
    ));
  };
  sheet(el('div', {}, el('h2', {}, '选一个角色锻造'),
    el('div', { class: 'inv__grid' }, state.collection.map((card) => el('button', {
      class: 'ghost inv__item',
      type: 'button',
      onclick: () => pick(card.id),
    }, el('b', {}, card.name + '@' + card.clan), el('small', {}, (card.skillList || []).length + ' 个技能'))))));
}

function skillMetaName(id) { return state.run?.mode==='chaos'?(state.run.chaosPool?.[id]?.name||skillMeta(id).name):skillMeta(id).name; }

function mapScreen() {
  G.refreshRunBuff(state);
  const run = state.run;
  if (!run?.graph) return endScreen();
  nav('map', () => UI.renderMap(root, state, {
    onHome: home,
    say: sayCache.text,
    onInventory: openInventory,
    onPick: (nodeId) => {
      const node = state.run.graph.byId.get(nodeId);
      if (node?.kind === 'cpu') {
        G.enterCamp(state, nodeId);
        const cpu = node.payload;
        const openCpu = () => {
          // Toy 测号使用系统前缀，不能通过电脑节点自由起名。
          const prefixInput = TOY ? el('span', {class:'muted'}, '随机前缀：' + G.randomName()) : el('input', { id: 'cpu-prefix', placeholder: '输入前缀，例如 123', maxlength: '8', autocomplete: 'off' });
          if (TOY) prefixInput.value = prefixInput.textContent.slice(5);
          const out = el('div', { class: 'cpu-result' });
          const showResult = (res) => out.replaceChildren(
            el('div', { class: 'muted small' }, '扫描 ' + res.scanned + ' 个名字'),
            // 测号页显示原始属性和绿色倍率，入库卡保存增强后的永久基础增量。
            UI.charRowEl(res.multiplier ? {...res.card,stats:res.baseStats,scanMult:res.multiplier} : res.card),
            el('div', { class: 'muted small' }, '已加入角色库：' + res.name + '（八围 ' + G.eightSum(res.card) + '）'));
          const scanButton = el('button', { class: 'primary', type: 'button', disabled: !!node.cpuScanUsed }, node.cpuScanUsed ? '已测号' : '测号（仅一次）');
          // 按钮立即锁定；实际次数由节点持久状态校验，不能靠重新打开弹窗绕过。
          scanButton.addEventListener('click', () => {
            if (scanButton.disabled || node.cpuScanUsed) return;
            const prefix = prefixInput.value.trim();
            if (!prefix || /\s/.test(prefix)) { toast('前缀不能为空，也不能带空格', 1600); return; }
            scanButton.disabled = true;
            prefixInput.disabled = true;
            scanButton.textContent = '已测号';
            const startAt = 1000 + Math.floor(Math.random() * 9000);
            out.replaceChildren(el('div', { class: 'muted' }, '正在测号…'));
            setTimeout(() => {
              const scan = G.scanCpuNode(state, nodeId, prefix, startAt);
              if (!scan.ok) { out.replaceChildren(el('div', { class: 'muted' }, '本台电脑的测号机会已使用。')); return; }
              showResult(scan.result);
              toast('测号完成：' + scan.result.name, 2000);
            }, 30);
          });
          if (node.cpuScanResult) showResult(node.cpuScanResult);
          else if (node.cpuScanUsed) out.textContent = '本台电脑的测号机会已使用。';
          prefixInput.disabled = !!node.cpuScanUsed;
          const sheetNode = el('div', {},
            el('h2', {}, 'CPU：' + cpu.name + '-' + cpu.speed),
            el('p', { class: 'muted small' }, '每台电脑只能测号一次，刷新或重进不会重置。'),
            el('div', { class: 'cpu-form' }, prefixInput, scanButton), out,
            el('div', { class: 'result__actions' }, el('button', { class: 'ghost', type: 'button', onclick: () => { closeSheet(); mapScreen(); } }, '离开')));
          sheet(sheetNode);
        };
        openCpu();
        return;
      }
      if (node?.kind === 'weaponMerchant') {
        if (!G.enterCamp(state, nodeId)) return;
        mapScreen();
        const openMerchant = (tab = 'buy') => {
          shopSheet('weapon', UI.weaponMerchantSheet(state, { tab, stock: G.merchantStock(state),
            onTab: openMerchant,
            onBuy: (id) => {
              toast(G.buyMerchantWeapon(state, id) ? '武器已放入物品栏' : '购买失败：分数不足或已售出');
              UI.renderScoreBadge(state, true); openMerchant(tab);
            },
            onReforge: (id) => {
              const result = G.reforgeWeapon(state, id);
              toast(result ? '「' + result.oldName + '」重铸为「' + result.name + '」，消耗 ' + result.cost + ' 分' : '重铸失败：分数不足');
              UI.renderScoreBadge(state, true); openMerchant(tab);
            },
            onSell: (id) => {
              const result = G.sellWeapon(state, id);
              toast(result ? '售出「' + result.name + '」，获得 ' + result.points + ' 分' : '这把武器已不在物品栏');
              UI.renderScoreBadge(state, true); openMerchant(tab);
            },
            onUnequip: (id) => { G.unequipWeapon(state, id); openMerchant(tab); },
            onLeave: () => { closeSheet(); mapScreen(); },
          }));
        };
        openMerchant();
        return;
      }
      // 构造仅操作出战队伍，双人组可选择本次强化的当前角色。
      if (node?.kind === 'constructMerchant') {
        if (!G.enterCamp(state, nodeId)) return;
        mapScreen();
        shopSheet('construct', UI.constructMerchantSheet(state, {
          onConstruct: (id, amount) => {
            const result = G.constructCharacter(state, id, amount);
            if (result.ok) { UI.renderScoreBadge(state, true); paintTopbar(); }
            return result;
          },
          onLeave: () => { closeSheet(); mapScreen(); },
        }));
        return;
      }
      if (node?.kind === 'curseMerchant') {
        if (!G.enterCamp(state, nodeId)) return;
        mapScreen();
        // 技能交易以选定的当前角色报价，属性交易始终扣除整个角色库。
        const openCurse = (charId = state.run.championId || state.run.teamIds?.[0] || state.collection[0]?.id) => {
          if (!state.collection.some((c) => c.id === charId)) charId = state.collection[0]?.id;
          shopSheet('curse', UI.curseMerchantSheet(state, { charId, stock: G.curseStock(state, charId), canBuy: (offer) => G.canBuyCurse(state, offer),
            onChange: openCurse,
            onBuy: (id) => {
              const offer = G.buyCurseItem(state, charId, id);
              toast(offer ? '交换成功：获得' + G.rewardSummary(offer).label : '无法交换：代价已不满足或物品已售出');
              openCurse(charId);
            },
            onLeave: () => { closeSheet(); mapScreen(); },
          }));
        };
        openCurse();
        return;
      }
      if (node?.kind === 'shop') {
        const openShop = () => {
          const items = G.shopStock(state);
          const body = el('div', { class: 'inv__grid' }, items.map((it) => it.sold
            // 普通商店的已购位置也永久留空，不能让重新打开窗口看起来像刷新了库存。
            ? el('div', { class: 'inv__item shop-item merchant-empty-slot', 'aria-label': '已售出的空栏位' })
            : el('div', { class: 'inv__item shop-item shop-item--' + it.rarity },
            UI.qualityBadge(it.rarity),
            it.kind === 'ability' ? UI.abilityIcon(it.ability) : it.kind === 'relic' ? UI.relicPreview(it.relic) : null,
            el('b', {}, it.kind === 'skill' ? (it.skill.kind === 'attribute' ? '属性锻造卡 ' + it.skill.name : '技能卡 ' + (it.skill.chaos?.name||skillMeta(it.skill.id).name))
              : it.kind === 'card' ? '角色 ' + it.card.name + '@' + it.card.clan
                : it.kind === 'ability' ? '能力卡 ' + it.ability.name
                : it.kind === 'relic' ? G.rewardSummary(it).label
                : it.kind === 'weapon' ? '武器 ⚔ ' + it.weapon.name
                  : it.kind === 'potion' ? '药水 ' + (G.potionById(it.potion.id) || {}).name
                    : '战术 ' + (it.tactic?.name || '')),
            el('p', { class: 'muted small' }, G.rewardSummary(it).detail),
            el('small', {}, it.price + ' 分'),
            el('button', {
              class: 'ghost', type: 'button', disabled: (state.run.score || 0) < it.price,
              onclick: () => {
                if (G.buyShopItem(state, it)) { toast('购买成功：' + it.price + ' 分', 1600); UI.renderScoreBadge(state, true); openShop(); }
                else toast('分数不够', 1400);
              },
            }, '购买'))));
          shopSheet('general', el('div', {}, el('p', { class: 'muted' }, '当前分数 ' + Math.round(state.run.score || 0)), body,
            el('div', { class: 'result__actions' }, el('button', { class: 'primary', type: 'button', onclick: () => { closeSheet(); mapScreen(); } }, '离开'))));
        };
        if (!G.enterCamp(state, nodeId)) return;
        mapScreen();
        openShop();
        return;
      }
      if (node?.kind === 'camp') {
        sheet(el('div', { class: 'result result--win' },
          el('div', { class: 'result__kicker' }, 'CAMP'),
          el('h2', {}, '篝火'),
          el('p', { class: 'muted' }, '坐下来做点什么？')),
          el('div', { class: 'result__actions' },
            el('button', { class: 'primary', type: 'button', onclick: () => {
              closeSheet();
              G.enterCamp(state, nodeId);
              const trained = G.campRest(state, state.run.teamIds?.[0]);
              toast('休息好了：下一场以 125% 体力开场' + (trained?.skillId ? `；${trained.charName} 的${skillMeta(trained.skillId).name}熟练度 +10` : ''), 3000);
              mapScreen();
            } }, '休息'),
            el('button', { class: 'secondary', type: 'button', onclick: () => {
              closeSheet();
              G.enterCamp(state, nodeId);
              forgeAtCamp();
            } }, '锻造'),
          ),
        );
        return;
      }
      if (node?.kind === 'event' || node?.kind === 'chest') {
        const res = G.enterEvent(state, nodeId);
        if (!res) return;
        // 补给显示实际物品回执，宝箱同时显示独立到账的分数。
        const chest = node.kind === 'chest';
        // 先刷新已通关位置和分数，关闭遮罩也能直接沿新路线前进。
        mapScreen();
        sheet(
          el('div', { class: 'result result--win' },
            el('div', { class: 'result__kicker' }, chest ? 'TREASURE' : 'SUPPLIES'),
            el('h2', {}, chest ? '宝箱已打开' : '获得补给'),
            chest ? UI.chestOpeningArt() : null,
            UI.rewardReceipt(res.reward),
            chest ? UI.rewardReceipt({ kind: 'score', points: res.points }) : null,
          ),
          el('div', { class: 'result__actions' },
            el('button', { class: 'primary', type: 'button', onclick: closeSheet }, '继续前进'),
          ),
        );
        return;
      }
      if (!G.selectNode(state, nodeId)) return;
      prep();
    },
  }));
  loadSayInto(document.getElementById('map-say'));
}
// ————————————————————— 工坊

// 每次进入与生成时都重新确认会话，不把可编辑的队伍文本当成授权。
let forgeAccount = { allowed: false, teams: [] };
let forgeRequest = 0;
async function forgeScreen() {
  if (TOY) return home();
  const requestId = ++forgeRequest;
  forgeAccount = { allowed: false, teams: [] };
  const render = (loading = false) => UI.renderForge(root, state, {
    account: forgeAccount, loading, onHome: home, onForgeBuild: buildForgeCard, onRetry: forgeScreen,
  });
  nav('forge', () => render(true));
  const account = await workshopAccount();
  if (current !== 'forge' || requestId !== forgeRequest) return;
  forgeAccount = account;
  render();
}

async function buildForgeCard(event) {
  if (TOY) return;
  const nameEl = document.getElementById('forge-name');
  const clanEl = document.getElementById('forge-clan');
  const box = document.getElementById('forge-result');
  if (!forgeAccount.allowed || !nameEl || !clanEl || !box) return;
  const name = nameEl.value.trim(), clan = clanEl.value;
  if (!workshopNameValid(name)) return toast('请输入不含 @队伍、换行或覆盖指令的角色名字');
  const button = event?.currentTarget;
  if (button) button.disabled = true;
  try {
    const account = await workshopAccount();
    if (current !== 'forge' || !box.isConnected) return;
    if (!account.allowed || !account.teams.includes(clan)) {
      await forgeScreen(); return toast('请登录拥有该队伍的主站账号');
    }
    forgeAccount = account;
    // 只使用会话确认的队伍，不能通过手动修改选项生成其它队伍的角色。
    const card = makeCard(name, account.teams.find((team) => team === clan));
    box.replaceChildren(UI.charRowEl(card),
      el('div', { class: 'forge__meta' },
        el('div', { class: 'muted' }, statLine(card)),
        el('div', { class: 'skills-full' }, (card.skillList || []).map((s) =>
          el('span', { class: 'skill-tag cat-' + s.cat, title: skillMeta(s.id).desc }, skillMeta(s.id).name + ' ' + shownSkillLevel(s)))),
        el('button', { class: 'primary', type: 'button', onclick: async (addEvent) => {
          const addButton = addEvent.currentTarget; addButton.disabled = true;
          try {
            const latest = await workshopAccount();
            if (current !== 'forge' || !box.isConnected) return;
            if (!latest.allowed || !latest.teams.includes(card.clan)) {
              await forgeScreen(); return toast('账号已变化，请重新确认所属队伍');
            }
            const ok = G.addCustomCard(state, card);
            toast(ok ? '已加入卡组' : '卡组里已经有它了');
          } finally { if (addButton.isConnected) addButton.disabled = false; }
        } }, '加入卡组')));
  } catch (e) {
    if (box.isConnected) box.replaceChildren(el('p', { class: 'error' }, '这个名字没能成型：' + (e.message || e)));
  } finally { if (button?.isConnected) button.disabled = false; }
}

// 英雄区按配置名单现算卡牌，不增加初始启动时的图片请求。
function heroesScreen() {
  const heroes = HEROES.map((hero) => ({ ...hero,
    cards: (hero.members || [hero]).map((member) => makeCard(member.name, member.clan)),
  }));
  nav('heroes', () => UI.renderHeroes(root, heroes, { onHome: home }));
}

// ————————————————————— 启动

async function boot() {
  document.getElementById('app').classList.add('is-loading');
  Tracking.init(state);
  try {
    // 卡池已改为按名字现算，不再下载 cards.json；天梯快照也改成按需下载
    const tacticsRes = await fetch('data/tactics.json', { cache: 'no-cache' }).then((r) => r.json());
    // 幻术战术不再进入开局、库存、奖励或已有战术展示。
    state.tacticsPool = tacticsRes.tactics.filter(isTacticEnabled);
    const v = await loadEngine();
    state.wasm = v.wasm; state.core = v.core;
    G.loadSave(state);
    state.ladder = TOY ? await G.loadLadder() : null;
    state.ladderSource = TOY ? 'snapshot' : 'live';
    // 通关后刷新仍可查看上传结果或重试失败的分数提交。
    if(TOY&&state.run?.status==='won')endScreen();else home();
    if(new URLSearchParams(location.hash.slice(1)).has('coop'))coopScreen();
    else if(new URLSearchParams(location.hash.slice(1)).has('arena'))arenaScreen();
    loadSayTitle();
  } catch (e) {
    console.error(e);
    root.replaceChildren(el('div', { class: 'boot-error' },
      el('h1', {}, '加载失败'),
      el('p', {}, String(e && e.message || e)),
      el('p', { class: 'muted' }, '页面需要通过 http(s) 打开（GitHub Pages 或本地静态服务器）。直接双击 file:// 会因浏览器限制读不到 wasm。'),
    ));
  } finally {
    document.getElementById('app').classList.remove('is-loading');
    window.__namerenaBooted = true;
  }
}

document.addEventListener('keydown', (e) => {
  // 每日抽取模态窗口打开时，数字键和 Escape 不操作下方的战斗或商店。
if (document.getElementById('fortune-dialog')?.open || document.getElementById('daily-wife-dialog')?.open) return;
  if (e.key === 'Escape') return closeSheet();
  if (current !== 'battle' || !duelView?.interactive) return;
  const n = Number(e.key);
  if (n >= 1 && n <= 4) {
    const buttons = [...document.querySelectorAll('#battle-hand .hcard')].filter((b) => !b.disabled);
    const target = buttons[n - 1];
    if (target) target.click();
  }
});

window.__nc = { state, get duel() { return duelView?.duel; }, get view() { return duelView; }, G, engineWasm, buildLine, applyTactics, drawHand: (s, r, n, e) => import('./duel.js').then((m) => m.drawHand(s, r, n, e)) };

if (!TOY) { installFortune(); installDailyWife(); }
boot();
