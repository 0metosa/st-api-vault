// TauriTavern's "Save Model Only" snapshots are separate from full connection profiles.
// Read their references only. Never feed these settings to the extension key scanner.
import { maskKey, proxyHash, urlIdentity } from './vault.js';

const PREFIX = 'tt-model:';
const text = value => typeof value === 'string' ? value.trim() : '';
// TauriTavern 2.5.1 modelTargetSupportsReverseProxy, including provider aliases.
// Older versions could leave an unrelated proxy selected on a custom endpoint.
const PROXY_APIS = new Set(['openai', 'claude', 'makersuite', 'vertexai', 'deepseek', 'moonshot', 'zai', 'xai']);
const aliases = new Map([['google', 'makersuite'], ['gemini', 'makersuite'], ['vertex-ai', 'vertexai'],
    ['vertex ai', 'vertexai'], ['z.ai', 'zai'], ['glm', 'zai']]);
export function targetSource(target) {
    const api = text(target.api).toLowerCase();
    return aliases.get(api) || api;
}

export function modelTargets(settings) {
    const list = settings?.connectionManager?.modelTargets;
    return Array.isArray(list) ? list : [];
}

export const isModelProfile = p => p.importRefs?.some(ref => ref.startsWith(PREFIX));

export function savedTarget(settings, p) {
    if (!isModelProfile(p)) return null;
    return modelTargets(settings).find(t => t?.kind === 'tauritavern.modelTarget' && p.importRefs.includes(PREFIX + t.id));
}

export function modelUsesSecret(settings, key, id) {
    return modelTargets(settings).some(t => t?.secretRef?.key === key && t.secretRef.id === id);
}

function httpUrl(value) {
    const url = text(value);
    if (!/^https?:\/\/\S+$/i.test(url)) return '';
    try {
        const parsed = new URL(url);
        return parsed.hostname && !parsed.username && !parsed.password ? url : '';
    } catch { return ''; }
}

/** Build one manual scan row per saved target, even for shared or masked credentials. */
export function scanModelTargets(targets, secrets, proxies, canView, readFailed) {
    const bySecret = new Map(secrets.map(s => [JSON.stringify([s.key, s.id]), s]));
    const byName = new Map(proxies.map(p => [p.name, p]));
    const rows = new Map();
    for (const t of targets) {
        if (t?.kind !== 'tauritavern.modelTarget' || !text(t.id) || !text(t.model)) continue;
        const ref = PREFIX + text(t.id);
        if (rows.has(ref)) continue;
        const name = text(t.name) || text(t.model);
        const api = targetSource(t);
        const item = {
            ref, source: '仅保存模型', name, realName: name, model: text(t.model), provider: api, apiMode: t.mode, apiSource: api,
            url: '', key: '', keyHint: '', stRef: null, proxyRef: null, extRefs: [],
        };
        rows.set(ref, item);
        if (!api || !['cc', 'tc'].includes(t.mode) || (t.schemaVersion != null && t.schemaVersion !== 1)) {
            item.blocked = '格式不支持';
            continue;
        }
        const preset = t.mode === 'cc' && PROXY_APIS.has(api) && text(t.proxy);
        if (preset && preset !== 'None') {
            const pr = byName.get(preset);
            if (!pr || !httpUrl(pr.url)) {
                item.blocked = '代理不可用';
                continue;
            }
            // The preset owns its password. Never send the provider secret to this URL.
            item.url = pr.url;
            item.key = pr.password || '';
            item.proxyRef = { name: pr.name, hash: proxyHash(pr.url, pr.password) };
            continue;
        }
        // Some providers store a region/endpoint selector in api-url, not a URL.
        const savedUrl = httpUrl(t['api-url']);
        const key = text(t.secretRef?.key);
        const id = text(t.secretRef?.id);
        const secret = key && id && bySecret.get(JSON.stringify([key, id]));
        const custom = api === 'custom' || api.startsWith('custom_');
        if (secret) item.secretSource = key + ':' + id;
        item.url = savedUrl || (secret && key !== 'api_key_custom' ? httpUrl(secret.url) : '');
        if (!t.secretRef && savedUrl) {
            // Local endpoints can work without a key. Offer these only by explicit selection.
            item.urlOnly = true;
        } else if (!secret) {
            item.blocked = !t.secretRef ? '未关联密钥' : readFailed ? '密钥读取失败' : '未找到密钥';
        } else if (custom !== (key === 'api_key_custom')) {
            item.blocked = '密钥来源不符';
        } else if (custom && !savedUrl) {
            item.blocked = '缺少有效地址';
        } else {
            item.stRef = { key, id };
            item.label = secret.label;
            const masked = secret.value.includes('*');
            item.key = canView && !masked ? secret.value : '';
            item.keyHint = masked ? secret.value : maskKey(secret.value);
        }
    }
    return [...rows.values()];
}

// A saved target owns its own row. Do not absorb a sibling just because its key matches.
export function findModelProfile(profiles, item) {
    return profiles.find(p => {
        const own = p.importRefs.includes(item.ref);
        if (!own && isModelProfile(p)) return false;
        // Older scans called unlabeled credentials "OpenAI" etc. Upgrade only automatic
        // names with the exact same route and secret. Preserve manually named profiles.
        const legacy = !own && p.nameAuto && item.stRef && !p.proxyRef && !p.stMissing;
        if (p.model !== item.model && !(legacy && !p.model)) return false;
        if (!own && !legacy && p.name !== item.name) return false;
        if (urlIdentity(p.url) !== urlIdentity(item.url)) return false;
        if (item.stRef) return p.stRef?.key === item.stRef.key && p.stRef.id === item.stRef.id;
        if (item.proxyRef) return p.proxyRef?.name === item.proxyRef.name;
        return !p.key && !p.stRef && !p.proxyRef && (p.importRefs.includes(item.ref) || p.name === item.name);
    });
}
