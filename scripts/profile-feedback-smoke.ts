/** Isolated Chromium regression for profile-feedback and judgment consistency.
 * Run against an explicitly named separate build; never uses the real browser profile.
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync,readFileSync,mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve,sep } from 'node:path';
const build = resolve(process.argv[2] ?? '');
if (!process.argv[2] || !existsSync(join(build,'manifest.json'))) throw new Error('Provide independent build directory');
const profile=mkdtempSync(join(tmpdir(),'anti-bubble-feedback-smoke-'));
let count=0;
let inductionStarted=false;
let releaseModel:()=>void=()=>{};
const initial={interests:[{tag:'摄影',weight:0.8}],dislikes:['游戏直播','城市漫步','天文学'],topics:['城市漫步'],stanceHints:{},sampleCount:1,updatedAt:'2026-10-20T00:00:00.000Z'};
const server=createServer(async(req,res)=>{
  res.setHeader('Access-Control-Allow-Origin','*'); res.setHeader('Access-Control-Allow-Private-Network','true'); res.setHeader('Access-Control-Allow-Headers','*'); res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
  if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
  const text=await new Promise<string>((done,reject)=>{let s='';req.on('data',(c:Buffer)=>{s+=c.toString();});req.on('end',()=>done(s));req.on('error',reject);});
  try{
    const b=JSON.parse(text) as {messages?:{role:string;content:string}[];system?:string};
    const system=b.system??b.messages?.find(m=>m.role==='system')?.content??'';
    if(!system.includes('用户画像归纳器')){res.writeHead(400);res.end('Unexpected fixture request');return;}
    await new Promise<void>(done=>{releaseModel=done;inductionStarted=true;});
    const content=JSON.stringify({interests:initial.interests,dislikes:initial.dislikes,topics:initial.topics,stanceHints:{}});
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content}}]}));
  }catch{res.writeHead(400);res.end('fixture parse error');}
});
await new Promise<void>((done)=>server.listen(0,'127.0.0.1',done));
const address=server.address();if(!address||typeof address==='string')throw new Error('No fixture port');
const baseUrl='http://127.0.0.1:'+address.port+'/v1';
function delay(ms: number) { return new Promise<void>((done) => setTimeout(done,ms)); }
async function wait<T>(read: () => Promise<T>,label: string,timeout = 12000): Promise<NonNullable<T>> {
  const started = Date.now();
  while (Date.now()-started < timeout) { const value = await read(); if (value) return value as NonNullable<T>; await delay(100); }
  throw new Error(`Timed out: ${label}`);
}
class Cdp {
  private sequence = 0;
  private pending = new Map<number,{ resolve:(value:any) => void;reject:(error:unknown) => void;timer:ReturnType<typeof setTimeout> }>();
  readonly errors: string[] = [];
  private constructor(private ws: WebSocket) {
    ws.addEventListener('message',(event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) { const pending = this.pending.get(message.id); if (!pending) return; clearTimeout(pending.timer); this.pending.delete(message.id); if (message.error) pending.reject(new Error(JSON.stringify(message.error))); else pending.resolve(message.result); }
      if (message.method === 'Runtime.exceptionThrown') this.errors.push(JSON.stringify(message.params.exceptionDetails));
    });
    ws.addEventListener('close',() => { for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('CDP closed')); } this.pending.clear(); });
  }
  static async connect(url: string) {
    const ws = new WebSocket(url);
    await new Promise<void>((done,reject) => { const timer = setTimeout(() => reject(new Error('CDP connection timeout')),10000); ws.addEventListener('open',() => { clearTimeout(timer); done(); },{ once:true }); ws.addEventListener('error',() => { clearTimeout(timer); reject(new Error('CDP connection error')); },{ once:true }); });
    return new Cdp(ws);
  }
  send(method: string,params: Record<string,unknown> = {}): Promise<any> {
    const id = ++this.sequence;
    return new Promise((resolve,reject) => { const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); },12000); this.pending.set(id,{ resolve,reject,timer }); this.ws.send(JSON.stringify({ id,method,params })); });
  }
  async eval(expression: string): Promise<any> {
    const result = await this.send('Runtime.evaluate',{ expression,awaitPromise:true,returnByValue:true,userGesture:true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result?.value;
  }
  close() { this.ws.close(); }
}
function check(value: unknown,label: string): asserts value { if (!value) throw new Error(label); count++; console.log(`OK ${label}`); }
let browser: Cdp | undefined;
const pages: Cdp[] = [];
const candidates = [process.env.UI_SMOKE_BROWSER,join(process.env.ProgramFiles ?? 'C:/Program Files','Google/Chrome/Application/chrome.exe'),join(process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)','Microsoft/Edge/Application/msedge.exe')];
const executable = candidates.find((candidate) => candidate && existsSync(candidate));
if (!executable) throw new Error('Set UI_SMOKE_BROWSER to a Chromium executable');
const child = spawn(executable,[`--user-data-dir=${profile}`,'--remote-debugging-port=0','--enable-unsafe-extension-debugging','--headless=new','--no-first-run','--no-default-browser-check','--disable-gpu','--disable-background-networking','--no-proxy-server','--host-resolver-rules=MAP *.bilibili.com ~NOTFOUND','--window-size=1200,900','about:blank'],{ windowsHide:true,stdio:'ignore' });
try {
  await wait(async () => existsSync(join(profile,'DevToolsActivePort')),'browser startup');
  const [port,path] = readFileSync(join(profile,'DevToolsActivePort'),'utf8').trim().split(/\r?\n/);
  browser = await Cdp.connect(`ws://127.0.0.1:${port}${path}`);
  const { id:extensionId } = await browser.send('Extensions.loadUnpacked',{ path:build });
  check(!!extensionId,'built extension loaded in isolated Chromium');
  const open = async (path: string,width = 420,height = 600) => {
    const { targetId } = await browser!.send('Target.createTarget',{ url:'about:blank' });
    const target = await wait(async () => { const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { id:string;webSocketDebuggerUrl:string }[]; return targets.find((target) => target.id === targetId); },'new page');
    const page = await Cdp.connect(target.webSocketDebuggerUrl); pages.push(page);
    await page.send('Runtime.enable'); await page.send('Page.enable');
    await page.send('Emulation.setDeviceMetricsOverride',{ width,height,deviceScaleFactor:1,mobile:false });
    await page.send('Page.navigate',{ url:`chrome-extension://${extensionId}/${path}` });
    await wait(() => page.eval('document.readyState === "complete" && location.protocol === "chrome-extension:"'),'page load'); return page;
  };
  const click = async (page: Cdp,selector: string) => {
    await page.send('Page.bringToFront');
    const point = await page.eval(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) throw new Error('Missing clickable control'); element.scrollIntoView({block:'center'}); const rect = element.getBoundingClientRect(); if (!rect.width || !rect.height) throw new Error('Control is hidden: '+${JSON.stringify(selector)}); return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}; })()`);
    await page.send('Input.dispatchMouseEvent',{ type:'mousePressed',button:'left',clickCount:1,...point }); await page.send('Input.dispatchMouseEvent',{ type:'mouseReleased',button:'left',clickCount:1,...point });
  };
  const fill = (page: Cdp,id: string,value: string) => page.eval(`(() => { const node = document.getElementById(${JSON.stringify(id)}); node.value = ${JSON.stringify(value)}; node.dispatchEvent(new Event('input',{bubbles:true})); node.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  const text = (page: Cdp,id: string) => page.eval(`document.getElementById(${JSON.stringify(id)}).textContent`);
  const storage = (page: Cdp,keys: string[]) => page.eval(`chrome.storage.local.get(${JSON.stringify(keys)})`);
  const rpc = (page: Cdp,type: string,payload?: unknown) => page.eval(`new Promise(resolve => chrome.runtime.sendMessage({type:${JSON.stringify(type)},id:'smoke',payload:${JSON.stringify(payload ?? null)}},resolve))`);
  const a=await open('src/popup/index.html');const b=await open('src/popup/index.html');
  await wait(()=>a.eval('!!chrome.storage?.local && document.readyState==="complete"'),'first popup');
  await wait(()=>b.eval('!!chrome.storage?.local && document.readyState==="complete"'),'second popup');
  const get=()=>storage(a,['profile','profileOverrides','whitelist','watchLog']);
  const item=(id:string, title='游戏直播：独立游戏制作')=>({kind:'video',id,text:title,author:'fixture',meta:{category:'技术'},context:{page:'feed'}});
  const like=(page:Cdp,id:string,tag:string,title:string)=>rpc(page,'REVOKE',{itemId:id,matchedTag:tag,text:title,kind:'video',updateProfile:true});
  const seed=async(withProfile=true)=>{
    await a.eval('chrome.storage.local.remove(["profile","profileOverrides","whitelist","verdictCache","blockedLog","watchLog","profileRefreshAt","wordlistCache"])');
    await a.eval('chrome.storage.local.set('+JSON.stringify({ ...(withProfile?{profile:initial}:{}),settings:{mode:'cocoon',judgeLevel:'keyword',masterEnabled:true,collectHistory:false},watchLog:[{id:'BVsample1',title:'示例观看',author:'fixture',category:'技术',origin:'history',collectedAt:'2026-10-20T00:00:00.000Z'}] })+')');
  };
  const judge=async (id:string,title?:string)=>{const reply=await rpc(a,'JUDGE_ITEMS',{items:[item(id,title)]});if(!reply?.ok)throw new Error('Judge failed: '+JSON.stringify(reply));return reply.data.verdicts[0]?.action;};
  // Two distinct extension pages share a real service worker and asynchronous Chrome storage.
  for(let n=0;n<4;n++){
    await seed();
    const result=await Promise.all([like(a,'BVfixtureA','游戏直播','独立游戏制作'),like(b,'BVfixtureB','城市漫步','城市建筑摄影')]);
    const state=await get();
    check(result.every(x=>x?.ok)&&state.profile.dislikes.length===1&&state.profile.dislikes[0]==='天文学'
      &&state.profileOverrides.removedDislikes.length===2&&state.profileOverrides.addedInterests.length===2&&state.whitelist.length===2,'both tabs retain both explicit choices: '+(n+1));
  }
  await seed(false);
  await Promise.all([like(a,'BVcoldA','游戏直播','独立游戏制作'),like(b,'BVcoldB','城市漫步','城市建筑摄影')]);
  let state=await get();
  check(!state.profile&&state.profileOverrides.removedDislikes.length===2&&state.whitelist.length===2,'cold-start choices persist');

  // Real popup UI button for a single-item allowance; the historical verdict cache is already populated.
  await seed();check(await judge('BVrestore')==='fold','initial profile folds intended item');
  check(await judge('BVbrother')==='fold','same-category brother folds before a correction');
  await click(a,'[data-tab="records"]');
  const btn='[data-item="BVrestore"]';
  await wait(()=>a.eval('!!document.querySelector('+JSON.stringify(btn+'[data-action="allow"]')+')'),'single allowance control');
  await click(a,btn+'[data-action="allow"]');
  await wait(async()=>((await get()).whitelist??[]).includes('BVrestore'),'plain UI allowance committed');
  check(await judge('BVrestore')==='pass','plain allowance overrides an existing folded cache verdict');
  check(await judge('BVbrother')==='fold'&&(await get()).profile.dislikes.includes('游戏直播')&&!(await get()).profileOverrides,'plain allowance leaves sibling/category intact');
  await wait(()=>a.eval('!!document.querySelector('+JSON.stringify(btn+'[data-action="unallow"]')+')'),'cancel allowance control');
  await click(a,btn+'[data-action="unallow"]');
  await wait(async()=>!((await get()).whitelist??[]).includes('BVrestore'),'UI allowance cancelled');
  check(await judge('BVrestore')==='fold','cancel allowance restores normal judgment');

  // Page B starts real model induction against a held local HTTP response (old sample read).
  await a.eval('chrome.storage.local.set('+JSON.stringify({llmConfig:{provider:'openai',baseUrl,model:'fixture-model',apiKey:'fixture-key',timeoutMs:12000,maxTokens:8192},settings:{mode:'cocoon',judgeLevel:'coarse',masterEnabled:true,collectHistory:false}})+')');
  await click(b,'[data-tab="profile"]');
  await click(b,'#refreshProfile');
  try { await wait(async()=>inductionStarted,'model received old snapshot and is held'); }
  catch(e) { console.log('profileStatus', await text(b,'profileStatus')); console.log('settings', await storage(b,['settings'])); throw e; }
  // Page A uses the actual "allow and correct preference" button while the model is paused.
  await click(a,'#reloadRecords');
  await wait(()=>a.eval('!!document.querySelector('+JSON.stringify(btn+'[data-action="correct"]')+')'),'preference correction control');
  await click(a,btn+'[data-action="correct"]');
  await wait(async()=>!(await get()).profile.dislikes.includes('游戏直播'),'A category correction committed while B held');
  check((await get()).profileOverrides.removedDislikes.includes('游戏直播'),'explicit category correction persisted before B completes');
  const recorded=await rpc(a,'RECORD_WATCH',{item:item('BVsample2','第二个观看样本'),watchSeconds:100});
  check(recorded?.ok&&(await get()).profile.sampleCount===2,'A records a new real watch sample while B held');
  releaseModel();
  await wait(async()=>String(await text(b,'profileStatus')).includes('画像已更新'),'B profile induction finishes');
  state=await get();
  check(state.profile.sampleCount===2&&state.watchLog.length===2,'slow induction preserves latest watch count');
  check(!state.profile.dislikes.includes('游戏直播')&&state.profileOverrides.removedDislikes.includes('游戏直播')&&state.profile.interests.some((x:{tag:string})=>x.tag==='游戏直播'),'slow induction preserves explicit category choice and interest');
  await rpc(a,'SET_SETTINGS',{settings:{judgeLevel:'keyword'}});
  check(await judge('BVrestore')==='pass'&&await judge('BVbrother')==='pass'&&await judge('BVnewbrother')==='pass','corrected item, cached sibling, and new sibling all pass');
  check(await judge('BVother','城市漫步：徒步路线')==='fold','unrelated disliked category remains folded');
  for(const page of pages)check(page.errors.length===0,'real popup has no uncaught runtime exceptions');
  console.log('Profile feedback isolated Chromium: '+count+' checks passed');
} finally {
  releaseModel();
  for (const page of pages) page.close();
  await browser?.send('Browser.close').catch(() => {}); browser?.close();
  child.kill(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()));
  await delay(500);
  const target=resolve(profile);const prefix=resolve(tmpdir())+sep;
  if(target.startsWith(prefix)&&target.slice(prefix.length).startsWith('anti-bubble-feedback-smoke-')){try{rmSync(target,{recursive:true,force:true});}catch{}}
}