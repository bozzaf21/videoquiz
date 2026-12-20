import { DEFAULT_SETTINGS, type ExtensionSettings } from './types';

export function normalizeServerUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export async function getSettings(): Promise<ExtensionSettings> {
  if (!chrome?.storage?.local) {
    return { ...DEFAULT_SETTINGS };
  }
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  return {
    serverUrl: normalizeServerUrl((stored.serverUrl as string) || DEFAULT_SETTINGS.serverUrl),
    token: (stored.token as string) || '',
    username: (stored.username as string) || '',
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_SETTINGS.enabled,
    ytDualSubs:
      typeof stored.ytDualSubs === 'boolean' ? stored.ytDualSubs : DEFAULT_SETTINGS.ytDualSubs,
    disabledDomains: Array.isArray(stored.disabledDomains)
      ? (stored.disabledDomains as string[])
      : [],
    sourceLang: stored.sourceLang === 'vi' ? 'vi' : 'en',
    targetLang: stored.targetLang === 'en' ? 'en' : 'vi',
  };
}

export async function patchSettings(partial: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const clean: Partial<ExtensionSettings> = { ...partial };
  if (typeof clean.serverUrl === 'string') {
    clean.serverUrl = normalizeServerUrl(clean.serverUrl);
  }
  await chrome.storage.local.set(clean);
  return getSettings();
}
