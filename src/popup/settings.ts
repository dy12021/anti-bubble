import { MSG } from '../shared/messages';
import type { Settings, SettingsPatch, JudgeLevel } from '../shared/types';
import { call } from '../ui/rpc';
import { el, status, busy } from '../ui/dom';
import { collectLlm, fillLlm, type ConfigView } from '../ui/llm-form';
const LEVEL_HINT: Record<JudgeLevel,string> = {
  all: '逐条交给模型理解语境，每条都产生调用。适合优先考虑语义判断的场景。',
  coarse: '按语境生成关键词，命中的内容再交给模型判定。兼顾调用成本与语境。',
  keyword: '仅用本地内置词库过滤，不调用 LLM。不能理解复杂语境，反向推荐和画像归纳停用。',
};
function radios(selector: string): void {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(selector));
  buttons.forEach((button,index) => button.addEventListener('keydown',(event) => {
    let next: number;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % buttons.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    else return;
    event.preventDefault(); buttons[next]!.focus(); buttons[next]!.click();
  }));
}
export function initSettings(onSettings: (settings: Settings) => void, onConfig: (ready: boolean) => void) {
  let current: Settings | null = null;
  const paint = (settings: Settings) => {
    current = settings;
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
      const active = button.dataset['mode'] === settings.mode;
      button.setAttribute('aria-checked',String(active)); button.tabIndex = active ? 0 : -1;
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-level]')) {
      const active = button.dataset['level'] === settings.judgeLevel;
      button.setAttribute('aria-checked',String(active)); button.tabIndex = active ? 0 : -1;
    }
    el('levelHint').textContent = LEVEL_HINT[settings.judgeLevel];
    el<HTMLInputElement>('masterEnabled').checked = settings.masterEnabled;
    el<HTMLInputElement>('collectHistory').checked = settings.collectHistory;
    document.querySelectorAll<HTMLInputElement>('[data-page]').forEach((input) => { input.checked = settings.enabledPages[input.dataset['page'] as keyof Settings['enabledPages']] !== false; });
    el<HTMLInputElement>('antiTriggerSeconds').value = String(settings.antiTriggerSeconds ?? 60);
    el<HTMLInputElement>('confidenceThreshold').value = String(settings.confidenceThreshold);
    el('thresholdValue').textContent = `${Math.round(settings.confidenceThreshold * 100)}%`;
    onSettings(settings);
  };
  const patch = async (change: SettingsPatch): Promise<boolean> => {
    const reply = await call<Settings>(MSG.SET_SETTINGS,{ settings:change });
    if (!reply.ok || !reply.data) { if (current) paint(current); status('appStatus',reply.error ?? '设置保存失败，请重试。','err'); return false; }
    paint(reply.data); status('appStatus',change.masterEnabled !== undefined ? `插件已${change.masterEnabled ? '启用' : '暂停'}，总开关即时生效。` : '偏好已保存，刷新 B 站页面后使用新策略。','ok'); return true;
  };
  radios('[data-mode]'); radios('[data-level]');
  for (const [selector,key] of [['[data-mode]','mode'],['[data-level]','judgeLevel']] as const) {
    document.querySelectorAll<HTMLButtonElement>(selector).forEach((button) => button.addEventListener('click', () => {
      const buttons = document.querySelectorAll<HTMLButtonElement>(selector);
      buttons.forEach((item) => { item.disabled = true; });
      void patch({ [key]:button.dataset[key === 'mode' ? 'mode' : 'level'] }).finally(() => buttons.forEach((item) => { item.disabled = false; }));
    }));
  }
  for (const id of ['masterEnabled','collectHistory'] as const) el(id).addEventListener('change', () => {
    const input = el<HTMLInputElement>(id); input.disabled = true;
    void patch({ [id]:input.checked }).finally(() => { input.disabled = false; });
  });
  document.querySelectorAll<HTMLInputElement>('[data-page]').forEach((input) => input.addEventListener('change', () => {
    input.disabled = true;
    void patch({ enabledPages:{ [input.dataset['page']!]:input.checked } }).finally(() => { input.disabled = false; });
  }));
  el('antiTriggerSeconds').addEventListener('change', () => {
    const input = el<HTMLInputElement>('antiTriggerSeconds'); const value = Number(input.value);
    if (!Number.isInteger(value) || value < 5 || value > 3600) { status('appStatus','等待时间请输入 5–3600 秒的整数。','err'); if (current) input.value = String(current.antiTriggerSeconds ?? 60); return; }
    input.disabled = true; void patch({ antiTriggerSeconds:value }).finally(() => { input.disabled = false; });
  });
  el('confidenceThreshold').addEventListener('input', () => { el('thresholdValue').textContent = `${Math.round(Number(el<HTMLInputElement>('confidenceThreshold').value) * 100)}%`; });
  el('confidenceThreshold').addEventListener('change', () => { void patch({ confidenceThreshold:Number(el<HTMLInputElement>('confidenceThreshold').value) }); });
  el('useKeyword').addEventListener('click', () => { void busy(el<HTMLButtonElement>('useKeyword'), async () => { await patch({ judgeLevel:'keyword' }); }); });
  const loadSettings = async () => {
    const reply = await call<Settings>(MSG.GET_SETTINGS);
    if (reply.ok && reply.data) paint(reply.data); else status('appStatus',reply.error ?? '设置读取失败，请重新打开面板。','err');
  };
  const loadLlm = async () => {
    const reply = await call<ConfigView | null>(MSG.GET_LLM_CONFIG);
    if (!reply.ok) { status('llmStatus',reply.error ?? '模型配置读取失败','err'); return; }
    fillLlm(reply.data ?? null); onConfig(!!reply.data?.hasKey);
    el('configBadge').textContent = reply.data?.hasKey ? '已配置' : '待连接';
  };
  el('llmForm').addEventListener('input', () => status('llmStatus','有未保存的模型配置'));
  el('llmForm').addEventListener('submit', (event) => {
    event.preventDefault(); void busy(el<HTMLButtonElement>('saveLlm'),async () => {
      try {
        const config = collectLlm(); status('llmStatus','正在保存…');
        const reply = await call(MSG.SET_LLM_CONFIG,{ config });
        if (!reply.ok) throw new Error(reply.error ?? '保存失败');
        await loadLlm(); status('llmStatus','配置已保存','ok');
      } catch (error) { status('llmStatus',error instanceof Error ? error.message : '保存失败','err'); }
    });
  });
  el('testLlm').addEventListener('click', () => { void busy(el<HTMLButtonElement>('testLlm'),async () => {
    try {
      const config = collectLlm(); status('llmStatus','正在测试当前表单，可能需要几十秒…');
      const reply = await call(MSG.TEST_LLM,{ config });
      if (!reply.ok) throw new Error(reply.error ?? '连通测试失败');
      status('llmStatus','连通正常。未保存的修改请再点击保存配置。','ok');
    } catch (error) { status('llmStatus',error instanceof Error ? error.message : '连通测试失败','err'); }
  }); });
  return { loadSettings,loadLlm,patch };
}
