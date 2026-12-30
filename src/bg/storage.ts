import { STORAGE_KEYS, ANTI_TRIGGER_WATCH_SECONDS, DEFAULT_JUDGE_LEVEL } from '../shared/constants';
import type { Settings, SettingsPatch, UserProfile, LlmConfig } from '../shared/types';
import type { ProfileFeedback, ProfileOverrides } from '../profile/feedback';
import { applyProfileFeedback, recordProfileOverride } from '../profile/feedback';

/**
 * chrome.storage.local 的 Promise 包装。
 *
 * 只用 local 不用 sync：sync 会把数据同步到 Google 账号，
 * 与「画像只存在本机」的隐私承诺冲突。
 */

/** callback 风格的 chrome.storage API 包成 Promise。 */
function promisify<T>(fn: (cb: (v: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => fn((value) => {
    if (chrome.runtime?.lastError) reject(new Error('本机存储读写失败，请检查浏览器存储空间。'));
    else resolve(value);
  }));
}

/**
 * 读一个键。读不到（undefined）或存的是 null 时返回 fallback。
 * null 也必须回落——存 null 等于「没有有效值」，不能当配置用。
 */
export async function getJson<T>(key: string, fallback: T): Promise<T> {
  const res = await promisify<Record<string, unknown>>((cb) =>
    chrome.storage.local.get([key], cb),
  );
  const v = res[key];
  return v === undefined || v === null ? fallback : (v as T);
}

/** 写一个键。 */
export async function setJson(key: string, value: unknown): Promise<void> {
  await promisify<boolean>((cb) => chrome.storage.local.set({ [key]: value }, () => cb(true)));
}

/** 删一个键。 */
export async function removeKey(key: string): Promise<void> {
  await promisify<boolean>((cb) => chrome.storage.local.remove([key], () => cb(true)));
}

/**
 * 默认设置。
 *
 * 初始是「茧房模式」：只观察不干预，先让用户看到自己在被推荐什么。
 * enabledPages.unknown 默认关——认不出的页面不乱动。
 */
export function defaultSettings(): Settings {
  return {
    mode: 'cocoon',
    enabledPages: { search: true, video: true, feed: true, unknown: false },
    masterEnabled: true,
    collectHistory: true,
    confidenceThreshold: 0.7,
    antiTriggerSeconds: ANTI_TRIGGER_WATCH_SECONDS,
    judgeLevel: DEFAULT_JUDGE_LEVEL,
  };
}

/**
 * 读设置。存量可能只有部分字段（老版本、用户手改过），
 * 所以必须和默认值合并，而不是直接返回存量。
 */
export async function getSettings(): Promise<Settings> {
  const saved = await getJson<Partial<Settings>>(STORAGE_KEYS.settings, {});
  const base = defaultSettings();
  return {
    ...base,
    ...saved,
    // enabledPages 是浅合并：存了 {search:false} 不能把 video/feed 也丢了
    enabledPages: { ...base.enabledPages, ...(saved.enabledPages ?? {}) },
  };
}

/**
 * 存设置（补丁语义）。返回合并后的完整设置。
 *
 * 参数类型是 `SettingsPatch` 而不是 `Partial<Settings>`：
 * 后者会让 `enabledPages` 变成「要么不给、要么给全」，而我们要的是
 * 只关一个页面、其它页面不受影响（浅合并）。
 */
let settingsQueue: Promise<unknown> = Promise.resolve();
export function saveSettings(patch: SettingsPatch): Promise<Settings> {
  const operation = settingsQueue.then(async () => {
    if (patch.mode !== undefined && !['cocoon', 'anti'].includes(patch.mode)) throw new Error('模式无效');
    if (patch.judgeLevel !== undefined && !['all', 'coarse', 'keyword'].includes(patch.judgeLevel)) throw new Error('判定档位无效');
    if (patch.confidenceThreshold !== undefined && (!Number.isFinite(patch.confidenceThreshold) || patch.confidenceThreshold < 0 || patch.confidenceThreshold > 1)) throw new Error('置信阈值必须在 0 到 1 之间');
    if (patch.antiTriggerSeconds !== undefined && (!Number.isInteger(patch.antiTriggerSeconds) || patch.antiTriggerSeconds < 5 || patch.antiTriggerSeconds > 3600)) throw new Error('推荐等待时间必须为 5–3600 秒的整数');
    for (const value of [patch.masterEnabled, patch.collectHistory, ...Object.values(patch.enabledPages ?? {})]) {
      if (value !== undefined && typeof value !== 'boolean') throw new Error('开关设置必须为布尔值');
    }
    const current = await getSettings();
    const next = { ...current, ...patch, enabledPages: { ...current.enabledPages, ...(patch.enabledPages ?? {}) } };
    await setJson(STORAGE_KEYS.settings, next);
    return next;
  });
  settingsQueue = operation.catch(() => {});
  return operation;
}

/** 读画像。没有画像时返回 null（区别于「画像存在但为空」）。 */
export async function getProfile(): Promise<UserProfile | null> {
  return getJson<UserProfile | null>(STORAGE_KEYS.profile, null);
}

/** 存画像。 */
export async function saveProfile(p: UserProfile): Promise<void> {
  await setJson(STORAGE_KEYS.profile, p);
}

/**
 * 画像及显式纠正共享一个短事务队列。LLM 调用必须留在队列外，
 * 只把最终的读取、合并和提交放进来，避免多个页面互相覆盖用户选择。
 * 拒绝的存储操作不应卡住后续的用户反馈。
 */
let profileWriteQueue: Promise<unknown> = Promise.resolve();
export function withProfileWrite<T>(write: () => Promise<T>): Promise<T> {
  const operation = profileWriteQueue.then(write);
  profileWriteQueue = operation.catch(() => {});
  return operation;
}

/** 一次用户反馈同时保存当前画像与持久纠正，且在同一事务内读取最新值。 */
export function applyStoredProfileFeedback(feedback: ProfileFeedback, requireProfile = false): Promise<UserProfile | null> {
  return withProfileWrite(async () => {
    const current = await getProfile();
    if (requireProfile && !current) return null;
    const next = current ? applyProfileFeedback(current, feedback) : null;
    const overrides = recordProfileOverride(await getProfileOverrides(), feedback);
    const update: Record<string, unknown> = { [STORAGE_KEYS.profileOverrides]: overrides };
    if (next) update[STORAGE_KEYS.profile] = next;
    await promisify<boolean>((cb) => chrome.storage.local.set(update, () => cb(true)));
    return next;
  });
}

/**
 * 清画像。watchLog 一起清——它是画像的原料，
 * 留着会让「清空画像」后又被旧样本重新归纳出同样的结论。
 *
 * 手动纠正也一起清：用户点「清空画像」就是要把这些都抹掉。
 */
export async function clearProfile(): Promise<void> {
  const keys = [STORAGE_KEYS.profile, STORAGE_KEYS.watchLog, STORAGE_KEYS.profileOverrides, STORAGE_KEYS.profileRefreshAt, STORAGE_KEYS.collectReport, STORAGE_KEYS.wordlistCache, STORAGE_KEYS.verdictCache];
  await promisify<boolean>((cb) => chrome.storage.local.remove(keys, () => cb(true)));
}
/** Clear declared usage data, retaining the user's settings and model credentials. */
export async function clearUsageData(): Promise<void> {
  const keys = Object.values(STORAGE_KEYS).filter((key) => key !== STORAGE_KEYS.settings && key !== STORAGE_KEYS.llmConfig);
  await promisify<boolean>((cb) => chrome.storage.local.remove(keys, () => cb(true)));
}

/**
 * 读用户手动纠正过的画像项。
 *
 * 没有 → 空清单（不是 null）：没纠正过是正常状态。
 */
export async function getProfileOverrides(): Promise<ProfileOverrides> {
  const raw = await getJson<Partial<ProfileOverrides>>(STORAGE_KEYS.profileOverrides, {});
  return {
    removedDislikes: Array.isArray(raw.removedDislikes)
      ? raw.removedDislikes.filter((t): t is string => typeof t === 'string')
      : [],
    addedInterests: Array.isArray(raw.addedInterests)
      ? raw.addedInterests.filter((t): t is string => typeof t === 'string')
      : [],
  };
}

/** 存用户手动纠正过的画像项。 */
export async function saveProfileOverrides(o: ProfileOverrides): Promise<void> {
  await setJson(STORAGE_KEYS.profileOverrides, o);
}

/** 读 LLM 配置（含 API Key）。调用方负责脱敏后再发给 popup。 */
export async function getLlmConfig(): Promise<LlmConfig | null> {
  return getJson<LlmConfig | null>(STORAGE_KEYS.llmConfig, null);
}

/** 存 LLM 配置。 */
export async function saveLlmConfig(c: LlmConfig): Promise<void> {
  await setJson(STORAGE_KEYS.llmConfig, c);
}

/** 读白名单（用户撤销过的条目 id）。 */
export async function getWhitelist(): Promise<string[]> {
  return getJson<string[]>(STORAGE_KEYS.whitelist, []);
}

/**
 * 记一条「最近一次失败」。
 *
 * **为什么要有这个**：判定链路里的失败全都被静默降级了
 * （LLM 挂了 → 空词表 → 全部放行），从用户视角看就是「插件没反应」。
 * 把原因记下来、在配置面板里显示出来，用户才知道该去改什么
 * （换模型？调大 token？换个 base_url？）。
 */
export async function setLastError(message: string): Promise<void> {
  try {
    await setJson(STORAGE_KEYS.lastError, {
      message,
      at: new Date().toISOString(),
    });
  } catch {
    // 记失败本身绝不能把流程搞崩（也别在没有 chrome 的环境里抛）
  }
}

/** 读最近一次失败。没有则返回 null。 */
export async function getLastError(): Promise<{ message: string; at: string } | null> {
  return getJson<{ message: string; at: string } | null>(STORAGE_KEYS.lastError, null);
}

/** 清掉最近一次失败（成功了就没什么好提示的了）。 */
export async function clearLastError(): Promise<void> {
  try {
    await removeKey(STORAGE_KEYS.lastError);
  } catch {
    // 同上：清失败提示不该把流程搞崩
  }
}

/** Serialize list changes so two revoke clicks cannot overwrite each other. */
let whitelistQueue: Promise<void> = Promise.resolve();
function mutateWhitelist(change: (items: string[]) => string[]): Promise<void> {
  const operation = whitelistQueue.then(async () => setJson(STORAGE_KEYS.whitelist, change(await getWhitelist())));
  whitelistQueue = operation.catch(() => {});
  return operation;
}
export async function addToWhitelist(id: string): Promise<void> {
  await mutateWhitelist((items) => [...new Set([...items, id])]);
}
export async function removeFromWhitelist(id: string): Promise<void> {
  await mutateWhitelist((items) => items.filter((item) => item !== id));
}
