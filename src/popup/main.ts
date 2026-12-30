import type { Settings } from '../shared/types';
import { MSG } from '../shared/messages';
import { call } from '../ui/rpc';
import { el, status, bindConfirm, fmtTime } from '../ui/dom';
import { bindTabs } from '../ui/navigation';
import { initSettings } from './settings';
import { initProfile } from './profile';
import { initRecords } from './records';
let settings: Settings | null = null;
let configReady = false;
function renderOverview(): void {
  if (!settings) return;
  const keyword = settings.judgeLevel === 'keyword';
  const ready = settings.masterEnabled && (keyword || configReady);
  el('runningState').textContent = !settings.masterEnabled ? '已暂停' : ready ? '已启用' : '待配置';
  el('modeBadge').textContent = settings.mode === 'anti' ? '拓宽视野' : '专注兴趣';
  el('modeHint').textContent = keyword ? '本地关键词过滤已启用；相反观点推荐需要 LLM。' : settings.mode === 'anti' ? '过滤引战内容，标识相反观点，并在看够时间后寻找其他视角。' : '过滤引战及可能不感兴趣的内容，保留更专注的信息流。';
  el('setupNote').hidden = configReady || keyword;
  el('healthDot').className = `status-dot${ready ? ' ready' : ''}`;
  el('healthTitle').textContent = !settings.masterEnabled ? '干预已暂停' : keyword ? '本地关键词过滤' : configReady ? '智能判定已准备好' : '等待连接模型';
  const pages = Object.entries(settings.enabledPages).filter(([page,on]) => page !== 'unknown' && on).length;
  el('healthDetail').textContent = !settings.masterEnabled ? '页面上的折叠与标识已恢复。' : `${pages} 类页面已启用 · ${keyword ? '仅关键词' : settings.judgeLevel === 'all' ? '逐条模型判定' : '关键词初筛 + 模型判断'}`;
  el<HTMLButtonElement>('refreshProfile').disabled = keyword;
  el('refreshProfile').title = keyword ? '仅关键词模式不归纳画像，请先切换判定档位。' : '';
}
const profile = initProfile((count) => { el('statSamples').textContent = String(count); });
const records = initRecords((blocked,allowed) => { el('statBlocked').textContent = String(blocked); el('statAllowed').textContent = String(allowed); el('blockedCount').textContent = String(blocked); },profile.load);
const config = initSettings((next) => { settings = next; renderOverview(); },(ready) => { configReady = ready; renderOverview(); });
bindTabs((tab) => { if (tab === 'profile') void profile.load(); if (tab === 'records') void records.load(); });
async function loadLastError(): Promise<void> {
  const reply = await call<{ message: string; at: string } | null>(MSG.GET_LAST_ERROR);
  if (!reply.ok) { status('appStatus',reply.error ?? '运行状态读取失败','err'); return; }
  el('errorBlock').hidden = !reply.data?.message;
  el('errorBox').textContent = reply.data ? `${reply.data.message} · ${fmtTime(reply.data.at)}` : '';
}
bindConfirm('clearAll',async () => {
  const reply = await call(MSG.CLEAR_USAGE_DATA);
  status('dataStatus',reply.ok ? '使用数据已清除，模型配置与偏好设置已保留。' : reply.error ?? '清理失败',reply.ok ? 'ok' : 'err');
  if (reply.ok) await Promise.all([profile.load(),records.load(),loadLastError()]);
},'确认清除全部使用数据');
void Promise.all([config.loadSettings(),config.loadLlm(),profile.load(),records.load(),loadLastError()]);
