import { MSG } from '../shared/messages';
import type { BlockedEntry } from '../bg/router';
import { call } from '../ui/rpc';
import { el, escapeHtml, fmtTime, status, busy, bindConfirm } from '../ui/dom';
const ACTION: Record<string,string> = { fold:'折叠',hide:'隐藏',mark:'标识',pass:'放行',recommend:'推荐' };
export function initRecords(onCount: (blocked: number,allowed: number) => void, onProfileChange: () => Promise<void>) {
  let records: BlockedEntry[] = []; let allowed = new Set<string>(); let visible = 20;
  const render = () => {
    const query = el<HTMLInputElement>('recordQuery').value.trim().toLocaleLowerCase();
    const action = el<HTMLSelectElement>('recordAction').value;
    let source = records;
    if (action === 'allowed') {
      const seen = new Set<string>();
      source = records.filter((record) => { if (!allowed.has(record.itemId) || seen.has(record.itemId)) return false; seen.add(record.itemId); return true; });
      source = [...source,...[...allowed].filter((id) => !seen.has(id)).map((itemId) => ({ itemId,excerpt:itemId,action:'pass',reason:'已手动放行',reasonCode:'none',at:'' }))];
    }
    const filtered = source.filter((record) => (action === 'all' || action === 'allowed' || record.action === action) && `${record.excerpt} ${record.reason} ${record.itemId}`.toLocaleLowerCase().includes(query));
    el('recordMeta').textContent = action === 'allowed' ? `${allowed.size} 条手动放行 · 匹配 ${filtered.length} 条` : `${records.length} 条保留记录 · 匹配 ${filtered.length} 条`;
    el('moreRecords').hidden = filtered.length <= visible;
    const box = el('blockedBox');
    if (!filtered.length) { box.innerHTML = `<div class="empty"><div class="empty-symbol" aria-hidden="true">☰</div>${query || action !== 'all' ? '没有匹配的记录。' : '信息流很安静。<br>发生折叠、隐藏或标识后，理由会出现在这里。'}</div>`; return; }
    box.innerHTML = filtered.slice(0,visible).map((record) => {
      const isAllowed = allowed.has(record.itemId);
      return `<article class="log-item"><div class="log-head"><span class="badge badge-${escapeHtml(record.action)}">${escapeHtml(ACTION[record.action] ?? '干预')}</span>${isAllowed ? '<span class="badge allowed-badge">已放行</span>' : ''}<time>${fmtTime(record.at)}</time></div><p class="log-excerpt">${escapeHtml(record.excerpt || record.itemId)}</p><p class="log-reason">${escapeHtml(record.reason)}</p><div class="log-actions"><button class="text-btn" data-item="${escapeHtml(record.itemId)}" data-action="${isAllowed ? 'unallow' : 'allow'}">${isAllowed ? '取消放行' : '放行这条'}</button>${!isAllowed && record.matchedTag ? `<button class="text-btn" data-item="${escapeHtml(record.itemId)}" data-action="correct">放行并纠正偏好</button>` : ''}</div></article>`;
    }).join('');
    box.querySelectorAll<HTMLButtonElement>('[data-item]').forEach((button) => button.addEventListener('click', () => {
      void busy(button,async () => {
        const itemId = button.dataset['item']!;
        const unallow = button.dataset['action'] === 'unallow';
        const record = records.find((entry) => entry.itemId === itemId);
        const reply = await call(unallow ? MSG.REMOVE_WHITELIST : MSG.REVOKE,{ itemId,updateProfile:button.dataset['action'] === 'correct',matchedTag:record?.matchedTag,text:record?.excerpt,kind:record?.kind });
        if (!reply.ok) { status('recordStatus',reply.error ?? '操作失败','err'); return; }
        if (unallow) allowed.delete(itemId); else allowed.add(itemId);
        onCount(records.length,allowed.size); render();
        status('recordStatus',`${unallow ? '已取消放行' : '已加入放行名单'}，刷新 B 站页面后生效。`,'ok');
        if (button.dataset['action'] === 'correct') await onProfileChange();
      });
    }));
  };
  const load = async () => {
    const [log,whitelist] = await Promise.all([call<BlockedEntry[]>(MSG.GET_BLOCKED_LOG),call<string[]>(MSG.GET_WHITELIST)]);
    if (!log.ok || !whitelist.ok) { status('recordStatus',log.error ?? whitelist.error ?? '读取失败','err'); el('blockedBox').textContent = '记录暂时不可用，请点击刷新重试。'; return; }
    records = log.data ?? []; allowed = new Set(whitelist.data ?? []);
    onCount(records.length,allowed.size); render();
  };
  for (const [id,event] of [['recordQuery','input'],['recordAction','change']]) el(id!).addEventListener(event!, () => { visible = 20; render(); });
  el('moreRecords').addEventListener('click', () => { visible += 20; render(); });
  el('reloadRecords').addEventListener('click', () => { void load(); });
  bindConfirm('clearRecords',async () => {
    const reply = await call(MSG.CLEAR_BLOCKED_LOG);
    status('recordStatus',reply.ok ? '干预记录已清空，放行名单保留。' : reply.error ?? '清空失败',reply.ok ? 'ok' : 'err');
    if (reply.ok) await load();
  });
  return { load };
}
