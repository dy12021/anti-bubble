import { beforeEach,describe,it,expect,vi } from 'vitest';
import { handleMessage } from '../../src/bg/router';
import { MSG } from '../../src/shared/messages';
import { STORAGE_KEYS } from '../../src/shared/constants';
import { saveSettings,getSettings,addToWhitelist,getWhitelist } from '../../src/bg/storage';
import { applyProfileFeedback } from '../../src/profile/feedback';
import type { UserProfile } from '../../src/shared/types';
const complete = vi.fn(async () => 'ok');
const createClient = vi.fn((_config: unknown) => ({ complete }));
vi.mock('../../src/bg/llm/client', () => ({ createLlmClient:(config: unknown) => createClient(config) }));
let store: Record<string,unknown>;
beforeEach(() => {
  store = {}; complete.mockClear(); createClient.mockClear();
  vi.stubGlobal('chrome',{ runtime:{},storage:{ local:{
    get:(keys: string[],callback: (value: Record<string,unknown>) => void) => callback(Object.fromEntries(keys.filter((key) => key in store).map((key) => [key,structuredClone(store[key])]))),
    set:(data: Record<string,unknown>,callback: () => void) => { Object.assign(store,structuredClone(data)); callback(); },
    remove:(keys: string[],callback: () => void) => { keys.forEach((key) => delete store[key]); callback(); },
  } } });
});
const profile: UserProfile = { interests:[{ tag:'科学',weight:0.2 }],dislikes:['游戏'],topics:['游戏'],stanceHints:{},sampleCount:10,updatedAt:'2026-10-20T00:00:00Z' };
describe('console data operations', () => {
  it('clears all declared usage keys, keeping model config and preferences',async () => {
    for (const key of Object.values(STORAGE_KEYS)) store[key] = { marker:key };
    const reply = await handleMessage({ type:MSG.CLEAR_USAGE_DATA,id:'clear' });
    expect(reply.ok).toBe(true); expect(Object.keys(store).sort()).toEqual(['llmConfig','settings']);
  });
  it('clears profile inputs and caches together while retaining whitelist and logs',async () => {
    for (const key of Object.values(STORAGE_KEYS)) store[key] = { marker:key };
    delete store['llmConfig'];
    expect((await handleMessage({ type:MSG.CLEAR_PROFILE,id:'clear-profile' })).ok).toBe(true);
    for (const key of ['profile','watchLog','profileOverrides','collectReport','profileRefreshAt','wordlistCache','verdictCache']) expect(store[key]).toBeUndefined();
    expect(store['whitelist']).toBeDefined(); expect(store['blockedLog']).toBeDefined();
  });
  it('persists explicit correction without adding a phantom content whitelist entry',async () => {
    store['profile'] = profile;
    expect((await handleMessage({ type:MSG.CORRECT_PROFILE,id:'correct',payload:{ removeDislike:'游戏' } })).ok).toBe(true);
    expect((store['profile'] as UserProfile).dislikes).toEqual([]); expect(store['profileOverrides']).toEqual({ removedDislikes:['游戏'],addedInterests:[] }); expect(store['whitelist']).toBeUndefined();
  });
  it('removes one whitelist entry without deleting the others',async () => {
    store['whitelist'] = ['a','b']; await handleMessage({ type:MSG.REMOVE_WHITELIST,id:'remove',payload:{ itemId:'a' } }); expect(store['whitelist']).toEqual(['b']);
  });
  it('merges concurrent settings updates and page flags',async () => {
    await Promise.all([saveSettings({ mode:'anti' }),saveSettings({ enabledPages:{ search:false } }),saveSettings({ collectHistory:false })]);
    const settings = await getSettings(); expect(settings.mode).toBe('anti'); expect(settings.enabledPages.search).toBe(false); expect(settings.enabledPages.video).toBe(true); expect(settings.collectHistory).toBe(false);
  });
  it('preserves concurrent whitelist additions',async () => { await Promise.all(['a','b','a','c'].map(addToWhitelist)); expect(await getWhitelist()).toEqual(['a','b','c']); });
  it('rejects invalid settings rather than silently saving them',async () => { await expect(saveSettings({ confidenceThreshold:NaN })).rejects.toThrow(); await expect(saveSettings({ antiTriggerSeconds:0 })).rejects.toThrow(); });
  it('tests the draft model with a saved key, keeping stored values intact',async () => {
    store['llmConfig'] = { provider:'openai',baseUrl:'https://example.com/v1',model:'saved',apiKey:'unit-key',timeoutMs:5000,maxTokens:8192 };
    const reply = await handleMessage({ type:MSG.TEST_LLM,id:'test',payload:{ config:{ provider:'openai',baseUrl:'https://example.com/v1',model:'draft',apiKey:'',maxTokens:8192,timeoutMs:5000 } } });
    expect(reply.ok).toBe(true); expect(complete).toHaveBeenCalled(); expect((store['llmConfig'] as { model:string }).model).toBe('saved');
  });
  it('never calls a model through background features in keyword mode',async () => {
    store['settings'] = { judgeLevel:'keyword' };
    store['llmConfig'] = { provider:'openai',baseUrl:'https://example.com/v1',model:'saved',apiKey:'unit-key',timeoutMs:5000,maxTokens:8192 };
    await handleMessage({ type:MSG.REFRESH_PROFILE,id:'refresh' });
    await handleMessage({ type:MSG.SYNC_PROFILE_SAMPLES,id:'samples',payload:{ samples:[{ id:'x',title:'sample' }] } });
    await handleMessage({ type:MSG.GET_WORDLIST,id:'words',payload:{ subject:{ kind:'list',list:{ title:'a',samples:[] } } } });
    await handleMessage({ type:MSG.GET_RECOMMENDATIONS,id:'recommend',payload:{ candidates:[{ bvid:'x',title:'sample' }] } });
    expect(complete).not.toHaveBeenCalled(); expect(store['watchLog']).toBeUndefined();
  });
  it('profile feedback does not mutate the original interest weights', () => {
    const original = structuredClone(profile); applyProfileFeedback(original,{ kind:'video',text:'科学' }); expect(original.interests[0]?.weight).toBe(0.2);
  });
});
