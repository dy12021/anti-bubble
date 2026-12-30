import type { Verdict } from '../shared/types';
import { extractBvid } from '../adapters/search';

/** 注入样式的标识前缀。用它做属性选择器，避免与站点自身样式冲突。 */
export const CSS_PREFIX = 'ab';

const STYLE_ID = `${CSS_PREFIX}-styles`;

/** 注入一次样式。重复调用不会重复插入。 */
export function injectStyles(root: ParentNode): void {
  const doc = ownerDoc(root);
  if (doc.querySelector(`[data-ab-prefix="${STYLE_ID}"]`)) return;
  const style = doc.createElement('style');
  style.setAttribute('data-ab-prefix', STYLE_ID);
  style.textContent = `
.${CSS_PREFIX}-notice {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  padding: 6px 10px; margin: 2px 0;
  font-size: 12px; line-height: 1.6;
  color: #61666d;
  background: rgba(0,0,0,.04);
  border-left: 3px solid #3265b1;
  border-radius: 2px;
}
.${CSS_PREFIX}-notice-reason { flex: 1 1 auto; min-width: 0; }
.${CSS_PREFIX}-revoke {
  cursor: pointer; border: 0; background: transparent;
  color: #3265b1; font-size: 12px; padding: 0 2px;
  margin-left: auto; flex: 0 0 auto;
}
.${CSS_PREFIX}-revoke:hover { text-decoration: underline; }
.${CSS_PREFIX}-like {
  cursor: pointer; border: 0; background: transparent;
  color: #00a1d6; font-size: 12px; padding: 0 2px;
  flex: 0 0 auto;
}
.${CSS_PREFIX}-like:hover { text-decoration: underline; }
.${CSS_PREFIX}-mark {
  display: inline-block; margin-left: 6px;
  padding: 0 5px; font-size: 11px; line-height: 1.6;
  color: #fff; background: #3265b1; border-radius: 3px;
  cursor: pointer; user-select: none;
}
.${CSS_PREFIX}-mark:hover { background: #28508c; }
.${CSS_PREFIX}-recommend {
  margin: 18px 0; padding: 18px 20px;
  border: 1px solid #cedbec; border-radius: 12px;
  background: #f2f6fc;
}
.${CSS_PREFIX}-recommend-title { font-size: 13px; font-weight: 600; margin-bottom: 8px; }
.${CSS_PREFIX}-recommend-item { display: flex; flex-direction: column; gap: 4px; margin: 12px 0; padding-top: 12px; border-top: 1px solid #dfe7f2; font-size: 13px; }
.${CSS_PREFIX}-recommend-reason { color: #61666d; font-size: 12px; }
.${CSS_PREFIX}-recommend-empty { color: #9499a0; font-size: 12px; border-style: solid; }

/* --- 自有评论区 --- */
.${CSS_PREFIX}-comments {
  margin: 20px 0; padding: 18px 20px;
  border: 1px solid #dce3ed; border-radius: 12px; background: #fff;
}
.${CSS_PREFIX}-comments-head {
  display: flex; align-items: center; gap: 10px;
  margin-bottom: 10px;
}
.${CSS_PREFIX}-comments-title { font-size: 15px; font-weight: 600; color: #1f2329; }
.${CSS_PREFIX}-comments-count { font-size: 12px; color: #9499a0; }
.${CSS_PREFIX}-comments-toggle {
  margin-left: auto; cursor: pointer;
  border: 1px solid #e3e5e7; border-radius: 5px;
  background: #fff; color: #61666d;
  font-size: 11px; padding: 2px 8px;
}
.${CSS_PREFIX}-comments-toggle:hover { border-color: #c9ccd0; }
.${CSS_PREFIX}-comments-list { display: flex; flex-direction: column; }
.${CSS_PREFIX}-comment { padding: 14px 0; border-bottom: 1px solid #edf0f4; }
.${CSS_PREFIX}-comment-meta {
  display: flex; align-items: baseline; gap: 10px;
  font-size: 12px; color: #9499a0;
}
.${CSS_PREFIX}-comment-author { color: #61666d; font-weight: 500; }
.${CSS_PREFIX}-comment-text {
  margin-top: 2px; font-size: 14px; line-height: 1.6; color: #1f2329;
  word-break: break-word;
}
.${CSS_PREFIX}-comments-status { padding: 10px 0; font-size: 12px; color: #9499a0; }
.${CSS_PREFIX}-comments-status.status-err { color: #d63b3b; }
.${CSS_PREFIX}-comments-more {
  display: block; width: 100%; margin-top: 12px;
  padding: 8px; cursor: pointer;
  border: 1px solid #e3e5e7; border-radius: 6px;
  background: #fff; color: #61666d; font-size: 13px;
}
.${CSS_PREFIX}-comments-more:hover:not(:disabled) { border-color: #c9ccd0; }
.${CSS_PREFIX}-comments-more:disabled { color: #c9ccd0; cursor: default; }
`;
  style.textContent += `
.ab-comments.ab-native-visible > :not(.ab-comments-head) { display: none !important; }
.ab-comments-toggle,.ab-comments-more,.ab-revoke,.ab-like { min-height: 28px; font-family: inherit; }
.ab-comments button:focus-visible,.ab-notice button:focus-visible,.ab-mark:focus-visible,.ab-recommend a:focus-visible { outline: 2px solid #3265b1; outline-offset: 3px; }
.ab-recommend-item a { color: #285d9e; text-decoration: none; line-height: 1.7; font-weight: 500; }
.ab-recommend-item a:hover { text-decoration: underline; }
.ab-recommend-author { color: #788499; font-size: 11px; }
.ab-recommend-reason { line-height: 1.8; }
.ab-notice { background: #edf2f9; border-radius: 7px; color: #445a76; }
@media (max-width: 600px) { .ab-comments { padding: 14px; } .ab-comments-head { flex-wrap: wrap; } }
`;
  const host = doc.head ?? doc.documentElement;
  host?.appendChild(style);
}

/**
 * 拿到 root 所属的 Document。
 *
 * root 可能是 document，也可能是某个元素（父节点）——
 * 元素上是没有 createElement 的，所以统一走 ownerDocument。
 */
export function ownerDoc(root: ParentNode): Document {
  return (root as Document).ownerDocument ?? (root as Document);
}

/**
 * itemId 只会是 rpid（纯数字）或 bvid（BV + 字母数字），
 * 两者都能安全地拼进属性选择器。这里再挡一道，
 * 免得将来有人把 LLM 返回的任意字符串塞进选择器里。
 */
const SAFE_ITEM_ID = /^[A-Za-z0-9_-]+$/;

/**
 * 找到要干预的那个 DOM 节点。找不到返回 null。
 *
 * 两种形态：
 * - 评论：`.reply-item[data-rpid="123"]`
 * - 视频卡片：链接里带 `/video/BVxxx` 的 `.bili-video-card`
 *
 * 视频卡片本身没有 id 属性，只能靠链接里的 bvid 反查。
 * 这样不用往站点 DOM 上加自定义属性（不改站点原有结构）。
 */
export function resolveTarget(root: ParentNode, itemId: string): Element | null {
  if (!SAFE_ITEM_ID.test(itemId)) return null;

  const doc = ownerDoc(root);
  const byRpid = doc.querySelector(`[data-rpid="${itemId}"]`);
  if (byRpid) return byRpid;

  const links = doc.querySelectorAll<HTMLAnchorElement>('a[href*="/video/"]');
  for (const link of links) {
    if (extractBvid(link.getAttribute('href') ?? '') === itemId) {
      return link.closest('.bili-video-card') ?? link;
    }
  }
  return null;
}

/**
 * 折叠的结果。
 *
 * 返回「怎么撤销」而不是一个布尔值——
 * 总开关关掉时要把**所有**折叠过的内容一把恢复，
 * 控制器得留着这个把手才能做（`restore()` 只恢复显示，不写白名单：
 * 总开关是「暂停干预」，不是「放过这条」）。
 */
export interface FoldHandle {
  /** 恢复这条内容的显示（不动白名单）。 */
  restore(): void;
}

/**
 * 折叠一条内容，并插入「理由 + 仍要显示」。
 *
 * **就地替换，不在旁边插一条**：把卡片藏掉、再把说明插到它旁边，
 * 说明就变成了网格里的**另一个单元**——整排卡片会被挤歪、错位。
 * 所以这里改成：卡片留在原来的位置，把它的内容换成「理由 + 仍要显示」。
 *
 * 点「仍要显示」→ 恢复原来的内容 + 调用 onRevoke（上层写白名单）。
 *
 * ## 第二个按钮：「我喜欢这类」
 *
 * 折叠的来源是**画像里的「不喜欢」**时（verdict.matchedTag 有值），
 * 再给一个「我喜欢这类」：撤销的同时把画像改了——
 * 把那个「不喜欢」标签去掉、把这条的题材加进「感兴趣」。
 *
 * 为什么单独一个按钮而不是撤销的自动后果：撤销只说明「这一条放过」，
 * 改画像是「以后这类都放过」，两件事的代价不一样，不该捆在一起。
 */
export function applyFold(
  root: ParentNode,
  itemId: string,
  verdict: Verdict,
  onRevoke: (id: string) => void,
  onUpdateProfile?: (id: string) => void,
): FoldHandle | null {
  const doc = ownerDoc(root);
  const target = resolveTarget(doc, itemId);
  if (!target) return null;

  injectStyles(doc);

  const el = target as HTMLElement;

  // 已经插过说明就不重复
  if (doc.querySelector(`[data-ab-prefix="${CSS_PREFIX}-notice"][data-item-id="${itemId}"]`)) {
    return null;
  }

  // 把原内容收起来（记住原样，撤销时要还原）
  const hidden: HTMLElement[] = [];
  for (const child of Array.from(el.children)) {
    if (child.getAttribute('data-ab-prefix') === `${CSS_PREFIX}-notice`) continue;
    hidden.push(child as HTMLElement);
    (child as HTMLElement).style.display = 'none';
  }

  const notice = doc.createElement('div');
  notice.className = `${CSS_PREFIX}-notice`;
  notice.setAttribute('data-ab-prefix', `${CSS_PREFIX}-notice`);
  notice.setAttribute('data-item-id', itemId);

  const reason = doc.createElement('span');
  reason.className = `${CSS_PREFIX}-notice-reason`;
  reason.textContent = `已屏蔽（${verdict.reason || '未说明原因'}）`;

  const restore = (): void => {
    for (const c of hidden) c.style.display = '';
    notice.remove();
  };

  const btn = doc.createElement('button');
  btn.className = `${CSS_PREFIX}-revoke`;
  btn.setAttribute('data-ab-prefix', `${CSS_PREFIX}-revoke`);
  btn.textContent = '仍要显示';
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    restore();
    onRevoke(itemId);
  });

  notice.appendChild(reason);
  notice.appendChild(btn);

  // 只有「画像判定」才给「我喜欢这类」：别的折叠（LLM 判的引战）
  // 撤销就够了，改画像没有依据。
  if (verdict.matchedTag && onUpdateProfile) {
    const like = doc.createElement('button');
    like.className = `${CSS_PREFIX}-like`;
    like.setAttribute('data-ab-prefix', `${CSS_PREFIX}-like`);
    like.textContent = '我喜欢这类';
    like.title = `撤销屏蔽，并把「${verdict.matchedTag}」从画像里去掉`;
    like.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      restore();
      onUpdateProfile(itemId);
    });
    notice.appendChild(like);
  }

  el.appendChild(notice);
  return { restore };
}
