import type { ContentItem, Verdict, Settings, ItemKind } from '../shared/types';
import type { CommentItem } from '../bili/types';
import type { CommentCursor, CommentPage } from '../bili/comments';
import type { VideoContext } from '../pipeline/types';
import { videoSubject } from '../pipeline/subject';
import { MSG } from '../shared/messages';
import { CSS_PREFIX, injectStyles } from '../actions/fold';

/**
 * 自有评论区。
 *
 * ## 为什么必须自己渲染
 *
 * B 站现在的评论 DOM 是这样的：
 *   #commentapp > <bili-comments>            ← open shadow root（可访问）
 *                  └─ <div> 的 closed shadow  ← 评论在这里，**closed = 读不到**
 *
 * closed shadow root 连页面主世界的脚本都进不去，content script 更进不去。
 * 所以「从 DOM 抽评论 + 在 DOM 上折叠」这条路在今天的 B 站视频页是**走不通的**。
 *
 * 结论：视频页的评论走 **API 取 + 自己渲染**。
 * 好处是我们完全掌控 DOM，折叠/标识/撤销想怎么做怎么做；
 * 代价是失去 B 站原生的楼中楼、点赞、表情等交互——所以做成可切换的：
 * 面板顶部有「显示 B 站原生评论」开关。
 *
 * 搜索页 / 推荐流不受影响——那里的卡片是普通 DOM，DOM 适配器照常工作。
 */

export interface CommentPanelOptions {
  /** 页面根，注入点用 */
  root: ParentNode;
  /** 视频 aid（评论接口的 oid） */
  aid: number;
  /** 从页面上下文取评论（已走 B 站 API + 登录态） */
  fetchComments?: (oid: number, mode: 3 | 2, parent?: number) => Promise<CommentItem[]>;
  fetchPage?: (oid: number, mode: 3 | 2, cursor?: CommentCursor) => Promise<CommentPage>;
  /** 向 service worker 请求判定 */
  send: (msg: unknown) => Promise<unknown>;
  /** 当前设置 */
  settings: Settings;
  /** 撤销回调 */
  onRevoke?: (id: string) => void;
  /**
   * 「我喜欢这类」：撤销屏蔽的同时更新画像。
   *
   * 带上评论正文与类型，后台才能把命中的「不喜欢」标签去掉。
   */
  onUpdateProfile?: (info: {
    itemId: string;
    matchedTag?: string;
    text?: string;
    kind?: ItemKind;
  }) => void;
  /** 视频标题，作为判定语境 */
  videoTitle?: string;
  /**
   * 视频上下文（bvid/标题/简介/官方 AI 总结）。
   *
   * **必须带上**：后台要用它生成动态词表，没有词表就没有粗筛，
   * 粗筛不命中就不会调 LLM 精判 —— 评论会全部原样放行。
   */
  video?: VideoContext | null;
}

const PAGE_SIZE = 20;

export class CommentPanel {
  private container: HTMLElement | null = null;
  private list: HTMLElement | null = null;
  private moreBtn: HTMLButtonElement | null = null;
  private statusEl: HTMLElement | null = null;
  private countEl: HTMLElement | null = null;
  private cursor: CommentCursor | undefined;
  private rendered = new Set<string>();
  private generation = 0;
  private nativeDisplay = '';
  private done = false;
  private loading = false;
  /** 已判定过的评论 id，避免重复判定 */
  private judged = new Set<string>();
  /** 评论 id → 正文。撤销时要把正文带给后台（用来派生兴趣标签）。 */
  private readonly itemTexts = new Map<string, string>();
  /** 被折叠的评论（总开关关掉时一把恢复） */
  private folded: Array<{ row: HTMLElement; notice: HTMLElement }> = [];
  /** 加了标识标签的评论 */
  private marked: HTMLElement[] = [];
  /** 总开关关掉后不再判定 */
  private enabled = true;

  constructor(private readonly opts: CommentPanelOptions) {}

  /** 把面板挂到 anchor 之后。 */
  mount(anchor: Element): void {
    if (this.container) return;
    this.generation++; this.done = false; this.loading = false; this.cursor = undefined; this.rendered.clear(); this.judged.clear();
    const doc = this.ownerDoc();
    this.enabled = this.opts.settings.masterEnabled;
    injectStyles(doc);

    const box = doc.createElement('section');
    box.className = `${CSS_PREFIX}-comments`;
    box.setAttribute('data-ab-prefix', `${CSS_PREFIX}-comments`);

    const head = doc.createElement('header');
    head.className = `${CSS_PREFIX}-comments-head`;

    const title = doc.createElement('span');
    title.className = `${CSS_PREFIX}-comments-title`;
    title.textContent = '评论';
    head.appendChild(title);

    this.countEl = doc.createElement('span');
    this.countEl.className = `${CSS_PREFIX}-comments-count`;
    head.appendChild(this.countEl);

    const toggle = doc.createElement('button');
    toggle.type = 'button';
    toggle.className = `${CSS_PREFIX}-comments-toggle`;
    toggle.textContent = '显示 B 站原生评论';
    toggle.addEventListener('click', () => {
      const native = doc.getElementById('commentapp');
      if (native) {
        const hidden = native.style.display === 'none';
        native.style.display = hidden ? this.nativeDisplay : 'none';
        toggle.textContent = hidden ? '隐藏 B 站原生评论' : '显示 B 站原生评论';
        box.classList.toggle(`${CSS_PREFIX}-native-visible`, hidden);
        toggle.setAttribute('aria-pressed', String(hidden));
      }
    });
    head.appendChild(toggle);

    box.appendChild(head);

    this.list = doc.createElement('div');
    this.list.className = `${CSS_PREFIX}-comments-list`;
    box.appendChild(this.list);

    this.statusEl = doc.createElement('div');
    this.statusEl.className = `${CSS_PREFIX}-comments-status`;
    this.statusEl.setAttribute('role', 'status');
    this.statusEl.setAttribute('aria-live', 'polite');
    box.appendChild(this.statusEl);

    this.moreBtn = doc.createElement('button');
    this.moreBtn.type = 'button';
    this.moreBtn.className = `${CSS_PREFIX}-comments-more`;
    this.moreBtn.textContent = '加载更多评论';
    this.moreBtn.addEventListener('click', () => void this.loadMore());
    box.appendChild(this.moreBtn);

    anchor.parentNode?.insertBefore(box, anchor.id === 'commentapp' ? anchor : anchor.nextSibling);
    this.container = box;

    // 原生评论区先藏起来
    const native = doc.getElementById('commentapp');
    if (native) { this.nativeDisplay = native.style.display; native.style.display = 'none'; }

    void this.loadMore();
  }

  unmount(): void {
    this.generation++;
    const native = this.ownerDoc().getElementById('commentapp');
    if (native) native.style.display = this.nativeDisplay;
    this.container?.remove();
    this.container = null;
  }

  /**
   * 总开关：关掉就停手，并把已经屏蔽/标识的内容**全部恢复**。
   *
   * 「一键恢复所有屏蔽」是设计里的硬要求——
   * 用户关掉插件时，页面上不该还留着被折掉的卡片。
   *
   * 恢复**不写白名单**：总开关是「暂停干预」，不是「放过这条」，
   * 下次开回来还会重新判定。
   */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.restoreAll();
  }

  private ownerDoc(): Document {
    return (this.opts.root as Document).ownerDocument ?? (this.opts.root as Document);
  }

  /** 加载下一页评论。对外公开，方便「加载更多」按钮与测试调用。 */
  async loadMore(): Promise<void> {
    if (this.loading || this.done) return;
    this.loading = true;
    const generation = this.generation;
    let end = false;
    if (this.moreBtn) {
      this.moreBtn.disabled = true;
      this.moreBtn.textContent = '加载中…';
    }
    this.setStatus('正在加载评论…');

    let items: CommentItem[] = [];
    try {
      if (this.opts.fetchPage) {
        const page = await this.opts.fetchPage(this.opts.aid, 3, this.cursor);
        if (generation !== this.generation) return;
        items = page.items; this.cursor = page.cursor; end = page.end;
      } else {
        items = await this.opts.fetchComments?.(this.opts.aid, 3) ?? [];
      }
      if (generation !== this.generation) return;
      items = items.filter((item) => {
        const id = String(item.rpid);
        if (this.rendered.has(id)) return false;
        this.rendered.add(id); return true;
      });
    } catch {
      if (generation !== this.generation) return;
      this.setStatus('评论加载失败，请检查登录状态或稍后点击重试。', 'err');
      this.loading = false;
      if (this.moreBtn) { this.moreBtn.disabled = false; this.moreBtn.textContent = '重试加载'; }
      return;
    }

    if (items.length === 0) {
      this.setStatus(
        this.judged.size
          ? '没有更多评论了'
          : '没有加载到评论。可能需要先登录 B 站，或触发了风控。',
      );
      this.finish();
      return;
    }

    for (const c of items) {
      this.list?.appendChild(this.renderComment(c));
    }
    this.setStatus('');

    // 批量送去判定
    void this.judge(items);

    if (end) { this.finish(); return; }
    this.loading = false;
    if (this.moreBtn) {
      this.moreBtn.disabled = false;
      this.moreBtn.textContent = '加载更多评论';
    }
  }

  private finish(): void {
    this.done = true;
    this.loading = false;
    if (this.moreBtn) {
      this.moreBtn.disabled = true;
      this.moreBtn.textContent = '没有更多了';
    }
  }

  private setStatus(text: string, kind: 'info' | 'err' = 'info'): void {
    if (!this.statusEl) return;
    this.statusEl.textContent = text;
    this.statusEl.className = `${CSS_PREFIX}-comments-status status-${kind}`;
  }

  private renderComment(c: CommentItem): HTMLElement {
    const doc = this.ownerDoc();
    const row = doc.createElement('div');
    row.className = `${CSS_PREFIX}-comment`;
    row.setAttribute('data-ab-rpid', String(c.rpid));
    row.setAttribute('data-ab-prefix', `${CSS_PREFIX}-comment`);

    const meta = doc.createElement('div');
    meta.className = `${CSS_PREFIX}-comment-meta`;

    const author = doc.createElement('span');
    author.className = `${CSS_PREFIX}-comment-author`;
    author.textContent = c.member?.uname ?? '用户';
    meta.appendChild(author);

    if (typeof c.like === 'number') {
      const like = doc.createElement('span');
      like.className = `${CSS_PREFIX}-comment-like`;
      like.textContent = `♥ ${c.like}`;
      meta.appendChild(like);
    }
    row.appendChild(meta);

    const text = doc.createElement('div');
    text.className = `${CSS_PREFIX}-comment-text`;
    text.textContent = c.content?.message ?? '';
    row.appendChild(text);

    return row;
  }

  /** 把这批评论送去判定，然后按判定结果改 DOM。 */
  private async judge(items: CommentItem[]): Promise<void> {
    if (!this.enabled) return;
    const generation = this.generation;
    const fresh = items.filter((c) => !this.judged.has(String(c.rpid)));
    if (fresh.length === 0) return;
    for (const c of fresh) this.judged.add(String(c.rpid));

    const contentItems: ContentItem[] = fresh.map((c) => ({
      kind: 'comment' as const,
      id: String(c.rpid),
      text: c.content?.message ?? '',
      author: c.member?.uname ?? '',
      meta: { like: c.like, rcount: c.rcount },
      context: {
        page: 'video' as const,
        videoTitle: this.opts.videoTitle,
      },
    }));

    // 记下正文：撤销时要把它带给后台（派生兴趣标签用）
    for (const it of contentItems) this.itemTexts.set(it.id, it.text);

    let verdicts: Verdict[] = [];
    try {
      const videoCtx = this.opts.video ?? null;
      // 评论区样本：让词表能写出**评论里真的会出现的字面表达**。
      // 没有样本时模型只能凭空描述行为（「刷屏」「接龙」），
      // 那种词做子串匹配永远打不中 —— 粗筛就废了，评论看着判过其实没判。
      const samples = fresh
        .map((c) => (c.content?.message ?? '').trim())
        .filter((t) => t.length > 0)
        .slice(0, 10)
        .map((t) => t.slice(0, 60));
      const payload = {
        items: contentItems,
        mode: this.opts.settings.mode,
        // 必须带语境：后台靠它生成动态词表，没词表就没有粗筛，
        // 粗筛不命中就不会调 LLM 精判，评论会全部原样放行。
        subject: videoCtx ? videoSubject({ ...videoCtx, samples }) : null,
      };
      console.info(
        `[anti-bubble] 发送判定请求：${contentItems.length} 条，` +
          `mode=${this.opts.settings.mode}，` +
          `语境=${
            videoCtx
              ? `视频(${JSON.stringify({ bvid: videoCtx.bvid, aid: videoCtx.aid, hasDesc: !!videoCtx.description, hasSum: !!videoCtx.summary })})`
              : 'null'
          }`,
      );
      const resp = (await this.opts.send({
        type: MSG.JUDGE_ITEMS,
        id: `ab-cmt-${Date.now().toString(36)}`,
        payload,
      })) as { ok?: boolean; data?: { verdicts?: Verdict[] }; error?: string };
      console.info(
        `[anti-bubble] 判定请求返回 ok=${resp?.ok} 判定数=${resp?.data?.verdicts?.length ?? 0}` +
          (resp?.error ? ` err=${resp.error}` : ''),
      );
      if (resp?.ok) verdicts = resp.data?.verdicts ?? [];
    } catch (e) {
      console.warn('[anti-bubble] 判定请求异常：', e);
      return;
    }

    if (!this.enabled || generation !== this.generation) return;
    for (const v of verdicts) {
      const row = this.list?.querySelector(
        `[data-ab-rpid="${v.itemId}"]`,
      ) as HTMLElement | null;
      if (!row) continue;
      if (v.action === 'fold' || v.action === 'hide') {
        this.applyFold(row, v);
      } else if (v.action === 'mark') {
        this.applyMark(row, v);
      }
    }
    this.updateCount();
  }

  private applyFold(row: HTMLElement, v: Verdict): void {
    const doc = this.ownerDoc();
    row.style.display = 'none';

    const notice = doc.createElement('div');
    notice.className = `${CSS_PREFIX}-notice`;
    notice.setAttribute('data-ab-prefix', `${CSS_PREFIX}-notice`);
    notice.setAttribute('data-item-id', v.itemId);

    const reason = doc.createElement('span');
    reason.className = `${CSS_PREFIX}-notice-reason`;
    reason.textContent = `已屏蔽（${v.reason || '未说明原因'}）`;
    notice.appendChild(reason);

    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = `${CSS_PREFIX}-revoke`;
    btn.setAttribute('data-ab-prefix', `${CSS_PREFIX}-revoke`);
    btn.textContent = '仍要显示';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      row.style.display = '';
      notice.remove();
      this.folded = this.folded.filter((f) => f.notice !== notice);
      this.opts.onRevoke?.(v.itemId);
      this.updateCount();
    });
    notice.appendChild(btn);

    // 「我喜欢这类」：只在「画像判定」时出现（要有 matchedTag）
    if (v.matchedTag && this.opts.onUpdateProfile) {
      const like = doc.createElement('button');
      like.type = 'button';
      like.className = `${CSS_PREFIX}-like`;
      like.setAttribute('data-ab-prefix', `${CSS_PREFIX}-like`);
      like.textContent = '我喜欢这类';
      like.title = `撤销屏蔽，并把「${v.matchedTag}」从画像里去掉`;
      like.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        row.style.display = '';
        notice.remove();
        this.folded = this.folded.filter((f) => f.notice !== notice);
        this.opts.onUpdateProfile?.({
          itemId: v.itemId,
          matchedTag: v.matchedTag,
          text: this.itemTexts.get(v.itemId),
          kind: 'comment',
        });
        this.updateCount();
      });
      notice.appendChild(like);
    }

    row.parentNode?.insertBefore(notice, row);
    // 记下来，总开关关掉时能一把全撤回来
    this.folded.push({ row, notice });
  }

  /**
   * 恢复所有被折叠/标识的内容。
   *
   * 总开关关掉时调用：这是「暂停干预」，不是「放过这条」——
   * 所以**不写白名单**，下次开回来还会重新判定。
   */
  restoreAll(): void {
    for (const f of this.folded) {
      f.row.style.display = '';
      f.notice.remove();
    }
    this.folded = [];
    for (const m of this.marked) m.remove();
    this.marked = [];
    this.updateCount();
  }

  private applyMark(row: HTMLElement, v: Verdict): void {
    const doc = this.ownerDoc();
    if (row.querySelector(`[data-ab-prefix="${CSS_PREFIX}-mark"]`)) return;
    const mark = doc.createElement('span');
    mark.className = `${CSS_PREFIX}-mark`;
    mark.setAttribute('data-ab-prefix', `${CSS_PREFIX}-mark`);
    mark.setAttribute('role', 'button');
    mark.setAttribute('tabindex', '0');
    mark.setAttribute('title', '点此取消标识');
    mark.textContent = v.reason || '立场相反';

    // 标识也要能撤：点一下去掉标签 + 写白名单（之后不再重复标识）。
    const revoke = (e: Event): void => {
      e.preventDefault();
      e.stopPropagation();
      mark.remove();
      this.opts.onRevoke?.(v.itemId);
      this.updateCount();
    };
    mark.addEventListener('click', revoke);
    mark.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key === 'Enter' || ke.key === ' ') revoke(e);
    });

    row.querySelector(`.${CSS_PREFIX}-comment-text`)?.appendChild(mark);
    this.marked.push(mark);
  }

  private updateCount(): void {
    if (!this.countEl) return;
    const folded = this.list?.querySelectorAll(
      `[data-ab-prefix="${CSS_PREFIX}-notice"]`,
    ).length ?? 0;
    const marked = this.list?.querySelectorAll(
      `[data-ab-prefix="${CSS_PREFIX}-mark"]`,
    ).length ?? 0;
    const parts: string[] = [];
    if (folded) parts.push(`已屏蔽 ${folded}`);
    if (marked) parts.push(`已标识 ${marked}`);
    this.countEl.textContent = parts.length ? `（${parts.join('，')}）` : '';
  }
}
