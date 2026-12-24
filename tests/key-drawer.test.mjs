import test from 'node:test';
import assert from 'node:assert/strict';
import { createProfile, keySelection, migrate, searchProfiles, hashKey } from '../src/vault.js';
import { store } from '../src/store.js';
import { initSync, pushToExtensions, collectCandidates, importItems, reconcile } from '../src/sync.js';
import { st } from '../src/st.js';
import { makeBackup, readBackup, restoreBackup } from '../src/backup.js';
import { keyFields, keyPicker, keyTail, keyRow } from '../src/credentials.js';
const first = 'test-key-1111', second = 'test-key-2222', url = 'https://relay.invalid/v1';
const keyRing = [{ value: first, note: '日常' }, { value: second, note: '备用' }];
function init(settings = {}) {
    const ctx = { extensionSettings: settings, saveSettingsDebounced() {}, chatCompletionSettings: {} };
    store.init(ctx);
    initSync(ctx);
    st.init(ctx);
    return ctx;
}

test('old settings acquire one selected row without losing notes or bindings', () => {
    const v = migrate({ version: 4, profiles: [{ id: 'a', key: first, url, note: '原备注' }], bindings: { fp: { profileId: 'a' } } });
    assert.deepEqual(v.profiles[0].keyRing, [{ value: first, note: '' }]);
    assert.equal(v.profiles[0].keyIndex, 0);
    assert.equal(v.profiles[0].note, '原备注');
    assert.equal(v.bindings.fp.profileId, 'a');
});

test('switches preserve rows and reset probe state while editing a note does not invalidate a model list', () => {
    init();
    const p = store.upsert({ keyRing, url, models: ['m'] });
    assert.equal(p.key, first);
    store.upsert({ id: p.id, note: 'note' });
    assert.deepEqual(p.models, ['m']);
    store.upsert({ id: p.id, ...keySelection(p, 1) });
    assert.deepEqual(p.models, []);
    assert.equal(p.key, second);
    assert.equal(p.keyRing[0].value, first);
    assert.equal(searchProfiles([p], '日常').length, 1);
    assert.equal(searchProfiles([p], first).length, 0);
    assert.throws(() => keySelection(p, 7));
    store.upsert({ id: p.id, ...keySelection(p, 0) });
    assert.equal(p.key, first);
});

test('portable round trip preserves every key, active choice and source, without machine-specific links', async () => {
    init();
    const p = store.upsert({ keyRing, url, keyIndex: 1, apiSource: 'custom', syncTarget: 'api_key_custom', stRef: { key: 'api_key_custom', id: 'local-only' }, syncedHash: hashKey(second) });
    const { backup } = await makeBackup([p], st);
    const raw = JSON.stringify(backup);
    assert.ok(!raw.includes('local-only'));
    const read = readBackup(raw);
    assert.equal(restoreBackup(read, store).duplicates, 1);
    init();
    assert.equal(restoreBackup(read, store).added, 1);
    assert.equal(store.profiles[0].apiSource, 'custom');
    assert.deepEqual(store.profiles[0].keyRing, keyRing);
    assert.equal(store.profiles[0].key, second);
    backup.profiles[0].keyIndex = 0;
    assert.throws(() => readBackup(JSON.stringify(backup)));
    delete backup.profiles[0].keyRing; delete backup.profiles[0].keyIndex;
    assert.equal(readBackup(JSON.stringify(backup))[0].keyRing[0].value, second);
});

test('bound settings follow active key only, including BaiBai, without overwriting manual changes', async () => {
    const pair = () => ({ apiUrl: url, apiKey: first, name: '原名称' });
    const settings = { demo: pair(), edited: pair(), changed: pair(), other: { apiUrl: url, apiKey: 'unrelated' },
        baibai_api_channels: { schemaVersion: 1, revision: 4, channels: [pair()] } };
    init(settings);
    const p = store.upsert({ name: '主配置', url, keyRing });
    await reconcile({ state: {}, presets: { list: [] } });
    settings.edited.apiKey = 'new-other-key';
    settings.changed.apiUrl = 'https://other.invalid';
    store.upsert({ id: p.id, ...keySelection(p, 1) });
    assert.equal(pushToExtensions(p, true), 2);
    assert.equal(settings.demo.apiKey, second);
    assert.equal(settings.demo.name, '原名称');
    assert.equal(settings.edited.apiKey, 'new-other-key');
    assert.equal(settings.changed.apiKey, first);
    assert.equal(settings.other.apiKey, 'unrelated');
    assert.equal(settings.baibai_api_channels.revision, 5);
    assert.equal(settings.baibai_api_channels.channels[0].apiKey, second);
    store.upsert({ id: p.id, ...keySelection(p, 0) });
    assert.equal(pushToExtensions(p, true), 2);
    assert.equal(settings.demo.apiKey, first);
});

test('same URL and key on different presets and a direct custom slot retain their original routes', async t => {
    init({ connectionManager: { profiles: [
        { id:'1', mode:'cc', api:'google', proxy:'Google', model:'gemini-a' },
        { id:'2', mode:'cc', api:'openai', proxy:'OpenAI', model:'other-b' },
        { id:'3', mode:'cc', api:'custom', 'secret-id':'own', name:'直连', 'api-url':url, model:'c' },
    ] } });
    t.mock.method(st, 'canView', async () => true);
    const src = { state: { api_key_custom: [{ id:'own', value:first, active:true }] },
        presets: { list: ['Google', 'OpenAI'].map(name => ({ name, url, password:first })) }, extensions: [] };
    const { items } = await collectCandidates(src);
    assert.equal(importItems(items).added, 3);
    const ps = store.profiles;
    assert.deepEqual(ps.map(p => [p.apiSource, p.syncTarget, p.model]), [['custom', 'api_key_custom', 'c'], ['makersuite', '', 'gemini-a'], ['openai', '', 'other-b']]);
    assert.equal(importItems((await collectCandidates(src)).items).added, 0);
});

test('the compact control never prints the original secret and escapes notes', () => {
    const p = createProfile({ keyRing, apiSource:'makersuite', url });
    p.keyRing[0].note = '<img onerror=bad>';
    const html = keyFields(p), picker = keyPicker(p, false);
    assert.ok(!picker.includes(first) && !picker.includes(second));
    assert.ok(!html.includes('<img') && !picker.includes('<img'));
    assert.match(html, /class="avm-key-layer" hidden/);
    assert.equal(html.match(/type="password"/g).length, 2);
    assert.ok(!html.split('class="avm-key-layer"')[0].includes(first));
});

test('the one-line editor shows only a masked tail and keeps individual controls in order', () => {
    assert.equal(keyTail('short123'), '••••••••');
    assert.equal(keyTail(''), '');
    assert.equal(keyTail('  long-secret-2345  '), '•••• 2345');
    const html = keyRow({ value: 'secret-test-<x&>', note: '项目用量' }, true);
    assert.match(html, /class="avm-key-tail" aria-hidden="true">•••• &lt;x&amp;&gt;<\/span>/);
    const controls = ['name="activeKey"', 'name="keyNote"', 'name="key"', 'data-act="toggle-key"', 'data-act="remove-key"'];
    const positions = controls.map(c => html.indexOf(c));
    assert.ok(positions.every((pos, i) => pos >= 0 && (!i || pos > positions[i - 1])));
});

