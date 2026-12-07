// Thin wrappers over chrome.storage.local. After the extension is reloaded, content
// scripts left in open tabs lose their extension context; these then fail quietly.

export async function loadJson<T>(key: string): Promise<T | undefined> {
  try {
    const result = await chrome.storage.local.get(key);
    return result[key] as T | undefined;
  } catch (err) {
    console.warn('[UG Play-Along] storage read failed', err);
    return undefined;
  }
}

export async function saveJson(key: string, value: unknown): Promise<void> {
  try {
    await chrome.storage.local.set({ [key]: value });
  } catch (err) {
    console.warn('[UG Play-Along] storage write failed', err);
  }
}

/** Keys in chrome.storage.local that start with `prefix` (e.g. every sync map of a tab). */
export async function listKeys(prefix: string): Promise<string[]> {
  try {
    const local = chrome.storage.local as chrome.storage.StorageArea & { getKeys?: () => Promise<string[]> };
    const keys = local.getKeys ? await local.getKeys() : Object.keys(await local.get(null));
    return keys.filter((k) => k.startsWith(prefix)).sort();
  } catch (err) {
    console.warn('[UG Play-Along] storage key listing failed', err);
    return [];
  }
}

export async function removeKeys(...keys: string[]): Promise<void> {
  try {
    await chrome.storage.local.remove(keys);
  } catch (err) {
    console.warn('[UG Play-Along] storage remove failed', err);
  }
}
