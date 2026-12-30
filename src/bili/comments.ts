import type { BiliClient } from './client';
import type { CommentItem } from './types';
export interface CommentCursor { offset?: string; next?: number }
export interface CommentPage { items: CommentItem[]; cursor?: CommentCursor; end: boolean }
interface ReplyPage {
  replies?: CommentItem[] | null;
  cursor?: { is_end?: boolean; next?: number; pagination_reply?: { next_offset?: string } };
}
/**
 * Load one page rather than repeatedly fetching the initial comments.
 * Treat next_offset as opaque: never parse or modify its contents.
 * Protocol reference: bilibili-api's comment.get_comments_lazy (linked in README).
 */
export async function fetchCommentPage(client: BiliClient, oid: number, mode: 3 | 2 = 3, cursor?: CommentCursor): Promise<CommentPage> {
  const params: Record<string,string | number> = { oid,type:1,mode,ps:20,web_location:'1315875' };
  if (cursor?.offset) params['pagination_str'] = JSON.stringify({ offset:cursor.offset });
  else if (cursor?.next !== undefined) params['next'] = cursor.next;
  else params['pagination_str'] = JSON.stringify({ offset:'' });
  const data = await client.getSigned<ReplyPage>('/x/v2/reply/wbi/main',params);
  if (!data) throw new Error('评论接口暂时不可用，请检查登录状态或稍后重试。');
  const items = data.replies ?? [];
  const offset = data.cursor?.pagination_reply?.next_offset;
  const next = data.cursor?.next;
  const nextCursor = offset ? { offset } : typeof next === 'number' && next > 0 ? { next } : undefined;
  return { items,cursor:nextCursor,end:data.cursor?.is_end === true || !items.length || !nextCursor };
}
