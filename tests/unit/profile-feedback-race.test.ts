// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleMessage } from '../../src/bg/router';
import { ProfileService } from '../../src/bg/profile-service';
import { MSG } from '../../src/shared/messages';
import type { UserProfile } from '../../src/shared/types';

let store: Record<string, unknown>;
let failedWrite = false;
let holdProfileWrite: { entered: () => void; resume: Promise<void> } | null;
function holdNextProfileOnlyWrite() {
  let entered!: () => void; let resume!: () => void;
  const ready = new Promise<void>((r) => { entered = r; });
  const released = new Promise<void>((r) => { resume = r; });
  holdProfileWrite = { entered, resume: released };
  return { ready, resume };
}
const clone = <T>(value: T): T => structuredClone(value);

// Simulate asynchronous, value-copying Chromium storage rather than shared in-memory references.
// Reads capture a snapshot, so read-modify-write races can deterministically lose updates.
beforeEach(() => {
  store = {};
  failedWrite = false;
  holdProfileWrite = null;
  const runtime: { lastError?: { message: string } } = {};
  vi.stubGlobal('chrome', {
    runtime,
    storage: {
      local: {
        get: (keys: string[], cb: (value: Record<string, unknown>) => void) => {
          const snapshot = Object.fromEntries(keys.filter((key) => key in store).map((key) => [key, clone(store[key])]));
          setTimeout(() => cb(snapshot), 0);
        },
        set: (data: Record<string, unknown>, cb: () => void) => {
          const snapshot = clone(data);
          setTimeout(async () => {
            if (holdProfileWrite && 'profile' in snapshot && !('profileOverrides' in snapshot)) {
              const hold = holdProfileWrite;
              holdProfileWrite = null;
              hold.entered();
              await hold.resume;
            }
            if (failedWrite && ('profile' in snapshot || 'profileOverrides' in snapshot)) {
              failedWrite = false;
  holdProfileWrite = null; runtime.lastError = { message: 'synthetic write failure' };
              try { cb(); } finally { delete runtime.lastError; }
              return;
            }
            Object.assign(store, snapshot);
            cb();
          }, 0);
        },
        remove: (keys: string[], cb: () => void) => {
          setTimeout(() => { keys.forEach((key) => delete store[key]); cb(); }, 0);
        },
      },
    },
  });
});

const original: UserProfile = {
  interests: [{ tag: '摄影', weight: 0.8 }],
  dislikes: ['游戏直播', '城市漫步', '天文学'],
  topics: ['城市漫步'],
  stanceHints: {},
  sampleCount: 42,
  updatedAt: '2026-10-20T00:00:00.000Z',
};

function like(itemId: string, matchedTag: string, text: string) {
  return handleMessage({ type: MSG.REVOKE, id: itemId, payload: {
    itemId, matchedTag, text, kind: 'video', updateProfile: true,
  } });
}
function profile() { return store.profile as UserProfile; }
function overrides() { return store.profileOverrides as { removedDislikes: string[]; addedInterests: string[] }; }

describe('跨页面画像反馈的并发一致性', () => {
  it('两个内容上的我喜欢这类，不可丢失其中任何一条', async () => {
    store.profile = clone(original);
    const results = await Promise.all([
      like('BVfixtureA', '游戏直播', '独立游戏制作'),
      like('BVfixtureB', '城市漫步', '城市建筑摄影'),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(store.whitelist).toEqual(['BVfixtureA', 'BVfixtureB']);
    expect(profile().dislikes).toEqual(['天文学']);
    expect(profile().topics).toEqual([]);
    expect(profile().interests.map((x) => x.tag)).toEqual(['摄影', '独立游戏制作', '城市建筑摄影']);
    expect(profile().sampleCount).toBe(42);
    expect(overrides()).toEqual({ removedDislikes: ['游戏直播', '城市漫步'], addedInterests: ['独立游戏制作', '城市建筑摄影'] });
  });

  it('面板纠正与内容上的兴趣反馈同时到达，结果都保留', async () => {
    store.profile = clone(original);
    const replies = await Promise.all([
      handleMessage({ type: MSG.CORRECT_PROFILE, id: 'popup-fix', payload: { removeDislike: '天文学' } }),
      like('BVfixtureC', '城市漫步', '城市建筑摄影'),
    ]);
    expect(replies.every((r) => r.ok)).toBe(true);
    expect(store.whitelist).toEqual(['BVfixtureC']);
    expect(profile().dislikes).toEqual(['游戏直播']);
    expect(overrides().removedDislikes.sort()).toEqual(['城市漫步', '天文学'].sort());
    expect(overrides().addedInterests).toEqual(['城市建筑摄影']);
  });

  it('尚无自动画像时，两条显式纠正也不能互相覆盖', async () => {
    await Promise.all([
      like('BVfixtureD', '游戏直播', '独立游戏制作'),
      like('BVfixtureE', '城市漫步', '城市建筑摄影'),
    ]);
    expect(store.profile).toBeUndefined();
    expect(overrides()).toEqual({ removedDislikes: ['游戏直播', '城市漫步'], addedInterests: ['独立游戏制作', '城市建筑摄影'] });
  });

  it('一次存储失败不阻塞后续反馈，且不会伪报已纠正', async () => {
    store.profile = clone(original);
    failedWrite = true;
    const failed = await like('BVfixtureF', '游戏直播', '独立游戏制作');
    expect(failed.ok).toBe(false);
    const next = await like('BVfixtureG', '城市漫步', '城市建筑摄影');
    expect(next.ok).toBe(true);
    expect(profile().dislikes).toEqual(['游戏直播', '天文学']);
    expect(overrides()).toEqual({ removedDislikes: ['城市漫步'], addedInterests: ['城市建筑摄影'] });
  });
  it('慢速画像归纳与刚刚提交的兴趣反馈不能互相覆盖', async () => {
    store.profile = clone(original);
    const service = new ProfileService({ complete: async () => JSON.stringify({
      interests: original.interests, dislikes: original.dislikes, topics: original.topics, stanceHints: {},
    }) });
    const hold = holdNextProfileOnlyWrite();
    const refresh = service.refresh(undefined, { force: true });
    await hold.ready;
    const corrected = like('BVfixtureH', '游戏直播', '独立游戏制作');
    // Buggy code can commit the correction before the suspended stale write; fixed code
    // releases the short transaction first, then runs the feedback against its result.
    await Promise.race([corrected, new Promise<void>((r) => setTimeout(r, 500))]);
    hold.resume();
    await Promise.all([refresh, corrected]);
    expect(profile().dislikes).not.toContain('游戏直播');
    expect(profile().interests.map((x) => x.tag)).toContain('独立游戏制作');
    expect(overrides().removedDislikes).toEqual(['游戏直播']);
  });

  it('首次规则画像也要包含在自动画像尚不存在时保存的兴趣反馈', async () => {
    await like('BVfixtureI', '游戏直播', '独立游戏制作');
    const service = new ProfileService(null);
    await service.record({ kind:'video', id:'BVsample', text:'示例观看', author:'fixture', meta:{category:'技术'}, context:{page:'feed'} }, 100);
    expect(profile().interests.map((x) => x.tag)).toContain('独立游戏制作');
    expect(profile().sampleCount).toBe(1);
  });

  it('增量观看更新样本数不能把刚刚完成的兴趣反馈写回旧版本', async () => {
    store.profile = clone(original);
    const service = new ProfileService(null);
    const hold = holdNextProfileOnlyWrite();
    const record = service.record({ kind:'video', id:'BVsample', text:'示例观看', author:'fixture', meta:{category:'技术'}, context:{page:'feed'} }, 100);
    await hold.ready;
    const corrected = like('BVfixtureJ', '游戏直播', '独立游戏制作');
    await Promise.race([corrected, new Promise<void>((r) => setTimeout(r, 500))]);
    hold.resume();
    await Promise.all([record, corrected]);
    expect(profile().dislikes).not.toContain('游戏直播');
    expect(profile().interests.map((x) => x.tag)).toContain('独立游戏制作');
    expect(profile().sampleCount).toBe(1);
  });
  it('普通放行仅作用于这项，类别纠正也使已经缓存的同类新判定更新', async () => {
    store.profile = clone(original);
    store.settings = { judgeLevel: 'keyword' };
    const judge = async (id: string) => {
      const result = await handleMessage({type: MSG.JUDGE_ITEMS, id: 'judge-'+id, payload: {
        items: [{ kind: 'video', id, text: '游戏直播：独立游戏制作', author: 'fixture', meta: {}, context: { page: 'feed' } }],
      }});
      expect(result.ok).toBe(true);
      return (result.data as { verdicts: { action: string }[] }).verdicts[0]?.action;
    };
    expect(await judge('BVrestore')).toBe('fold');
    expect(await judge('BVbrother')).toBe('fold');
    expect((await handleMessage({ type: MSG.REVOKE, id: 'plain-allow', payload: { itemId:'BVrestore' } })).ok).toBe(true);
    expect(await judge('BVrestore')).toBe('pass');
    expect(await judge('BVbrother')).toBe('fold');
    expect(overrides()).toBeUndefined();
    expect(profile().dislikes).toContain('游戏直播');
    await handleMessage({type: MSG.REMOVE_WHITELIST, id:'undo-plain', payload:{itemId:'BVrestore'}});
    expect(await judge('BVrestore')).toBe('fold');
    await like('BVrestore','游戏直播','独立游戏制作');
    expect(await judge('BVrestore')).toBe('pass');
    expect(await judge('BVbrother')).toBe('pass');
    expect(await judge('BVnewbrother')).toBe('pass');
    expect(overrides().removedDislikes).toEqual(['游戏直播']);
    expect(store.whitelist).toEqual(['BVrestore']);
  });

  it('归纳模型暂停时完成手动反馈与增量观看，归纳恢复后两者不能丢失', async () => {
    store.profile = clone(original);
    store.watchLog = [{id:'BVsample1', title:'示例1', category:'技术', author:'fixture', origin:'history', collectedAt:'2026-10-20T00:00:00.000Z'}];
    let ready!: () => void; let release!: () => void;
    const entered = new Promise<void>((r) => { ready = r; });
    const gate = new Promise<void>((r) => { release = r; });
    const llm = { complete: async () => {
      ready(); await gate;
      return JSON.stringify({interests:original.interests,dislikes:original.dislikes,topics:original.topics,stanceHints:{}});
    }};
    const service = new ProfileService(llm);
    const refresh = service.refresh(undefined,{force:true});
    await entered;
    await like('BVfixtureK','游戏直播','独立游戏制作');
    await service.record({kind:'video',id:'BVsample2',text:'示例2',author:'fixture',meta:{category:'技术'},context:{page:'feed'}},100);
    release(); await refresh;
    expect(profile().dislikes).not.toContain('游戏直播');
    expect(profile().interests.map((i)=>i.tag)).toContain('独立游戏制作');
    expect(overrides().removedDislikes).toEqual(['游戏直播']);
    expect(profile().sampleCount).toBe(2);
    expect(store.watchLog).toHaveLength(2);
  });

  it('无动态语境的关键词初筛档，也不复用已撤销类别的旧缓存', async () => {
    store.profile = { ...clone(original), updatedAt: new Date().toISOString() };
    store.settings = { judgeLevel: 'coarse' };
    store.llmConfig = { provider:'openai',baseUrl:'http://127.0.0.1:1/v1',model:'fixture',apiKey:'fixture',timeoutMs:1000,maxTokens:8192 };
    const judge = async () => {
      const response = await handleMessage({type:MSG.JUDGE_ITEMS,id:'coarse',payload:{
        items:[{kind:'video',id:'BVcoarse',text:'游戏直播：独立游戏制作',author:'fixture',meta:{},context:{page:'feed'}}],
        subject:null,
      }});
      expect(response.ok).toBe(true);
      return (response.data as {verdicts:{action:string}[]}).verdicts[0]?.action;
    };
    expect(await judge()).toBe('fold');
    await like('BVother','游戏直播','独立游戏制作');
    expect(await judge()).toBe('pass');
  });

});
