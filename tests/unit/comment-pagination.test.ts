// @vitest-environment jsdom
import { describe,it,expect,vi } from 'vitest';
import { fetchCommentPage } from '../../src/bili/comments';
import type { BiliClient } from '../../src/bili/client';
import { CommentPanel } from '../../src/content/comment-panel';
import { defaultSettings } from '../../src/bg/storage';
import type { CommentItem } from '../../src/bili/types';
const item = (id: number) => ({ rpid:id,content:{ message:`comment ${id}` },member:{ uname:'User' } }) as CommentItem;
const tick = () => new Promise((resolve) => setTimeout(resolve,0));
describe('comment pages', () => {
  it('passes opaque next_offset through without parsing it',async () => {
    const getSigned = vi.fn(async (_path: string, _params: Record<string,string | number>) => ({ replies:[item(1)],cursor:{ is_end:false,pagination_reply:{ next_offset:'opaque+cursor' } } }));
    const client = { getSigned } as unknown as BiliClient;
    const first = await fetchCommentPage(client,42); expect(first.end).toBe(false); expect(first.cursor).toEqual({ offset:'opaque+cursor' });
    await fetchCommentPage(client,42,3,first.cursor); expect(getSigned.mock.calls[1]?.[1]).toMatchObject({ pagination_str:JSON.stringify({ offset:'opaque+cursor' }) });
  });
  it('distinguishes a request failure from an empty final page',async () => {
    await expect(fetchCommentPage({ getSigned:async () => null } as unknown as BiliClient,42)).rejects.toThrow();
    expect((await fetchCommentPage({ getSigned:async () => ({ replies:null,cursor:{ is_end:true } }) } as unknown as BiliClient,42)).end).toBe(true);
  });
  it('keeps the native-comment toggle reachable and restores native comments on unmount',async () => {
    document.body.innerHTML = '<div id="commentapp"></div><div id="anchor"></div>';
    const panel = new CommentPanel({ root:document,aid:42,settings:defaultSettings(),fetchComments:async () => [item(1)],send:async () => ({ ok:true,data:{ verdicts:[] } }) });
    const native = document.getElementById('commentapp')!;
    panel.mount(native); await tick();
    expect(native.previousElementSibling?.classList.contains('ab-comments')).toBe(true);
    const toggle = document.querySelector<HTMLButtonElement>('.ab-comments-toggle')!; toggle.click();
    expect(document.querySelector('.ab-comments')?.classList.contains('ab-native-visible')).toBe(true); expect((document.querySelector('.ab-comments') as HTMLElement).style.display).not.toBe('none');
    toggle.click(); expect(document.querySelector('.ab-comments')?.classList.contains('ab-native-visible')).toBe(false);
    panel.unmount(); expect(document.getElementById('commentapp')?.style.display).toBe('');
  });
  it('appends only new rows and ends when the backend repeats an entire page',async () => {
    document.body.innerHTML = '<div id="anchor"></div>';
    const fetchPage = vi.fn().mockResolvedValueOnce({ items:[item(1)],cursor:{ offset:'first' },end:false }).mockResolvedValueOnce({ items:[item(1),item(2)],cursor:{ offset:'same' },end:false }).mockResolvedValueOnce({ items:[item(1),item(2)],cursor:{ offset:'same' },end:false });
    const panel = new CommentPanel({ root:document,aid:42,settings:defaultSettings(),fetchPage,send:async () => ({ ok:true,data:{ verdicts:[] } }) });
    panel.mount(document.getElementById('anchor')!); await tick(); await panel.loadMore(); await panel.loadMore();
    expect(document.querySelectorAll('[data-ab-rpid]')).toHaveLength(2); expect(document.querySelector<HTMLButtonElement>('.ab-comments-more')?.disabled).toBe(true); expect(fetchPage.mock.calls[1]?.[2]).toEqual({ offset:'first' });
  });
  it('allows retry after a failed fetch',async () => {
    document.body.innerHTML = '<div id="anchor"></div>';
    const fetchPage = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ items:[item(3)],end:true });
    const panel = new CommentPanel({ root:document,aid:42,settings:defaultSettings(),fetchPage,send:async () => ({ ok:true,data:{ verdicts:[] } }) });
    panel.mount(document.getElementById('anchor')!); await tick(); expect(document.querySelector<HTMLButtonElement>('.ab-comments-more')?.disabled).toBe(false);
    await panel.loadMore(); expect(document.querySelectorAll('[data-ab-rpid]')).toHaveLength(1);
  });
  it('does not apply a late model response after the user pauses filtering',async () => {
    document.body.innerHTML = '<div id="anchor"></div>';
    let finish: (value: unknown) => void = () => {};
    const send = () => new Promise((resolve) => { finish = resolve; });
    const panel = new CommentPanel({ root:document,aid:42,settings:defaultSettings(),fetchComments:async () => [item(9)],send });
    panel.mount(document.getElementById('anchor')!); await tick(); panel.setEnabled(false);
    finish({ ok:true,data:{ verdicts:[{ itemId:'9',action:'fold',reason:'late',reasonCode:'incitement',confidence:0.99,revocable:true }] } });
    await tick(); expect(document.querySelector('[data-ab-prefix="ab-notice"]')).toBeNull(); expect((document.querySelector('[data-ab-rpid="9"]') as HTMLElement).style.display).not.toBe('none');
  });

});
