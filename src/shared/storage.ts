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
