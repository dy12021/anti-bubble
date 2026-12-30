import { MSG } from '../shared/messages';
import type { CollectReport, UserProfile } from '../shared/types';
import { call } from '../ui/rpc';
import { el, escapeHtml, fmtTime, status, busy, bindConfirm } from '../ui/dom';
import type { ProfileOverrides } from '../profile/feedback';
export function initProfile(onCount: (count: number) => void) {
  const renderProfile = (profile: UserProfile | null) => {
    onCount(profile?.sampleCount ?? 0);
    if (!profile) { el('profileBox').innerHTML = '<div class="empty"><div class="empty-symbol" aria-hidden="true">◎</div>偏好会慢慢清晰。<br>先浏览几个 B 站视频，再归纳你的画像。<br>仅关键词模式不需要画像。</div>'; return; }
    el('profileBox').innerHTML = `<p class="profile-meta">${profile.sampleCount} 条样本 · ${fmtTime(profile.updatedAt)} 更新</p><div class="profile-group"><div class="tags-label">感兴趣的</div><div class="tags">${profile.interests.length ? profile.interests.map((item) => `<span class="tag">${escapeHtml(item.tag)}<i>${Math.round(item.weight * 100)}%</i></span>`).join('') : '<span class="hint">还没有兴趣标签</span>'}</div></div>${profile.dislikes.length ? `<div class="profile-group"><div class="tags-label">不喜欢的 · 可手动纠正</div><div class="tags">${profile.dislikes.map((tag) => `<span class="tag tag-dislike">${escapeHtml(tag)}<button data-remove-dislike="${escapeHtml(tag)}" aria-label="移除不喜欢标签：${escapeHtml(tag)}" title="不再按这个标签屏蔽">×</button></span>`).join('')}</div></div>` : ''}${Object.keys(profile.stanceHints).length ? `<div class="profile-group"><div class="tags-label">观点倾向 · 由样本推测</div><div class="tags">${Object.entries(profile.stanceHints).map(([key,value]) => `<span class="tag">${escapeHtml(key)}：${escapeHtml(value)}</span>`).join('')}</div></div>` : ''}`;
    el('profileBox').querySelectorAll<HTMLButtonElement>('[data-remove-dislike]').forEach((button) => button.addEventListener('click', () => {
      void busy(button,async () => {
        const reply = await call(MSG.CORRECT_PROFILE,{ removeDislike:button.dataset['removeDislike'] });
        status('profileStatus',reply.ok ? '已移除标签，之后自动归纳会保留这项纠正。' : reply.error ?? '纠正失败',reply.ok ? 'ok' : 'err');
        if (reply.ok) await load();
      });
    }));
  };
  const renderOverrides = (overrides: ProfileOverrides | undefined) => {
    const removed = overrides?.removedDislikes ?? []; const added = overrides?.addedInterests ?? [];
    el('profileOverrides').innerHTML = removed.length || added.length ? `<p class="override-note">你的明确选择，自动归纳不会覆盖</p><div class="tags">${removed.map((tag) => `<span class="tag">已取消不喜欢：${escapeHtml(tag)}</span>`).join('')}${added.map((tag) => `<span class="tag">感兴趣：${escapeHtml(tag)}</span>`).join('')}</div>` : '';
  };
  const renderReport = (report: CollectReport | null | undefined) => {
    if (!report) { el('collectReport').innerHTML = '<p class="hint">尚无采集报告。启用历史采集后，打开已登录的 B 站页面可开始收集样本。</p>'; return; }
    const labels = { history:'观看历史',favorite:'收藏夹',like:'点赞',following:'关注',submission:'我的投稿' };
    el('collectReport').innerHTML = `<p class="hint">${report.loggedIn ? '已登录 B 站' : '采集时未登录 B 站，部分来源不可用'} · ${fmtTime(report.at)}</p><div class="source-list">${Object.entries(labels).map(([key,label]) => `<div class="source-row"><span>${label}</span><span class="source-result">${report.errors[key] ? '未获取' : `${report.counts[key] ?? 0} 条`}</span></div>${report.errors[key] ? `<p class="source-error">${escapeHtml(report.errors[key]!)}</p>` : ''}`).join('')}</div>`;
  };
  const load = async () => {
    const [profile,overrides,report] = await Promise.all([call<UserProfile | null>(MSG.GET_PROFILE),call<ProfileOverrides>(MSG.GET_PROFILE_OVERRIDES),call<CollectReport | null>(MSG.GET_COLLECT_REPORT)]);
    if (!profile.ok) { el('profileBox').textContent = profile.error ?? '画像读取失败'; status('profileStatus',profile.error ?? '画像读取失败','err'); return; }
    renderProfile(profile.data ?? null);
    if (overrides.ok) renderOverrides(overrides.data); else status('profileStatus',overrides.error ?? '手动纠正读取失败','err');
    if (report.ok) renderReport(report.data); else el('collectReport').textContent = report.error ?? '采集报告读取失败';
  };
  el('refreshProfile').addEventListener('click', () => { void busy(el<HTMLButtonElement>('refreshProfile'),async () => {
    status('profileStatus','正在重新归纳，可能需要几十秒…');
    const reply = await call<UserProfile>(MSG.REFRESH_PROFILE);
    status('profileStatus',reply.ok ? '画像已更新' : reply.error ?? '归纳失败',reply.ok ? 'ok' : 'err');
    if (reply.ok) await load();
  }); });
  bindConfirm('clearProfile',async () => {
    const reply = await call(MSG.CLEAR_PROFILE);
    status('profileStatus',reply.ok ? '画像、原始样本和相关缓存已清空' : reply.error ?? '清空失败',reply.ok ? 'ok' : 'err');
    if (reply.ok) await load();
  },'确认清空画像与样本');
  el('reloadProfile').addEventListener('click', () => { void load(); });
  return { load };
}
