// node --test tests/model-targets.test.mjs — isolated fixtures, no host/network access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { store } from '../src/store.js';
import { st } from '../src/st.js';
import { proxy } from '../src/proxy.js';
import { scanExtensionSettings } from '../src/scan.js';
import { modelUsesSecret } from '../src/model-targets.js';
import { niceLabel, sourceNames, sourceNamesHtml, searchProfiles } from '../src/vault.js';
import { initSync, collectCandidates, importItems, reconcile, isActiveInST, syncToST, pushProfile } from '../src/sync.js';

const slot = 'api_key_openai';
const apiUrl = 'https://api.openai.com/v1';
const customSlot = 'api_key_custom';
const record = { id: 'one', label: '2026/12/19', value: '*******123', active: true };
const a = { kind: 'tauritavern.modelTarget', schemaVersion: 1, id: 'a', name: '日常对话',
    mode: 'cc', api: 'openai', model: 'demo-chat', proxy: 'None',
    secretRef: { key: slot, id: 'one', labelSnapshot: 'old label' } };
const b = { ...a, id: 'b', name: '文稿校对', model: 'demo-pro' };
const custom = { ...a, api: 'custom', 'api-url': 'https://saved.invalid/v1', secretRef: { key: customSlot, id: 'one' } };
const relay = { name: 'relay', url: 'https://relay.invalid/v1', password: 'fake-relay-token' };
const modelRows = list => list.filter(it => it.model);

function fixture(t, targets = [a], state = { [slot]: [record] }, proxies = []) {
    const connectionManager = { profiles: [], modelTargets: structuredClone(targets) };
    const ctx = { extensionSettings: { connectionManager }, saveSettingsDebounced() {},
        chatCompletionSettings: { custom_url: 'https://unrelated.invalid/v1' } };
    const sources = { state, presets: { list: proxies }, extensions: [] };
    store.init(ctx);
    initSync(ctx);
    t.mock.method(st, 'providerUrl', k => k === customSlot ? ctx.chatCompletionSettings.custom_url : k === slot ? apiUrl : '');
    t.mock.method(st, 'canView', async () => false);
    t.mock.method(st, 'state', async () => state);
    t.mock.method(st, 'proxyInUse', () => false);
    t.mock.method(proxy, 'list', async () => proxies);
    t.mock.method(proxy, 'selectedName', async () => '');
    for (const key of ['find', 'write', 'remove', 'rotate', 'rename']) {
        t.mock.method(st, key, () => assert.fail('Unexpected secret operation: ' + key));
    }
    return { ctx, connectionManager, sources, scan: async () => (await collectCandidates(sources)).items };
}

test('saved names win over provider and stale labels, shared masked key stays selectable per model', async t => {
    const { scan, connectionManager, sources } = fixture(t, [a,b]);
    const before = structuredClone(connectionManager);
    const items = await scan();
    assert.deepEqual(items.map(x => x.name), [a.name, b.name]);
    assert.ok(items.every(x => x.key === '' && x.keyHint === record.value && x.url === apiUrl));
    assert.equal(importItems(items).added, 2);
    const ids = store.profiles.map(p => p.id);
    assert.equal(importItems(await scan()).added, 0);
    assert.deepEqual(store.profiles.map(p => p.id), ids);
    sources.state[slot] = [{ ...record, label: 'new label' }];
    await reconcile(sources);
    assert.deepEqual(store.profiles.map(p => [p.name, p.model]), [[a.name, a.model], [b.name, b.model]]);
    assert.deepEqual(connectionManager, before);
    store.remove(ids[0]);
    const [deleted, other] = await scan();
    assert.ok(deleted.removed && !other.removed && other.existing);
    assert.equal(importItems([deleted]).added, 1);
});

test('an old automatic OpenAI entry can be completed without replacing it or a user name', async t => {
    const { scan, connectionManager } = fixture(t, []);
    importItems(await scan());
    const old = store.profiles[0];
    assert.equal(old.name, 'OpenAI');
    connectionManager.modelTargets.push(a, b);
    const items = await scan();
    assert.ok(items[0].upgrade);
    assert.deepEqual(importItems(items), { added: 1, linked: 1 });
    assert.equal(store.profiles[0], old);
    assert.deepEqual(store.profiles.map(p => p.name), [a.name, b.name]);
    store.upsert({ id: old.id, name: '自定名字', nameAuto: false });
    assert.equal(importItems(await scan()).added, 0);
    assert.equal(old.name, '自定名字');
});

test('a pre-existing manual credential is not renamed', async t => {
    const { scan } = fixture(t);
    const original = store.upsert({ name: '主力', nameAuto: false, url: apiUrl, stRef: a.secretRef });
    assert.equal(importItems(await scan()).added, 1);
    assert.equal(original.name, '主力');
    assert.equal(original.model, '');
});

test('a route or model changed under the same target ID can be saved separately', async t => {
    const { scan, connectionManager } = fixture(t);
    importItems(await scan());
    connectionManager.modelTargets[0].model = 'other';
    const rows = await scan();
    assert.ok(rows[0].changed && !rows[0].existing);
    assert.equal(importItems(rows).added, 1);
    assert.equal(importItems(await scan()).added, 0);
    assert.deepEqual(store.profiles.map(p => p.model), [a.model, 'other']);
});

test('full connection and two custom models sharing one secret retain independent endpoints', async t => {
    const alt = { ...custom, id: 'b', name: b.name, model: b.model, 'api-url': 'https://second.invalid' };
    const { scan, connectionManager } = fixture(t, [custom, alt], { [customSlot]: [record] });
    connectionManager.profiles.push({ 'secret-id': 'one', name: '完整配置', 'api-url': 'https://full.invalid' });
    const rows = await scan();
    assert.equal(importItems(rows).added, 3);
    assert.deepEqual(store.profiles.map(p => p.url), [custom['api-url'], alt['api-url'], 'https://full.invalid']);
    assert.ok((await scan()).every(it => it.existing?.url === it.url));
});

test('missing custom URL, bad references and host-only settings never borrow current credentials', async t => {
    const { scan, ctx } = fixture(t, [
        { ...custom, 'api-url': '' }, { ...b, secretRef: { key: slot, id: 'one' } },
        { ...a, id: 'c', secretRef: null }, { ...a, id: 'd', secretRef: { key: slot, id: 'missing' } },
        null, {}, { ...a, kind: 'other' },
    ], { [customSlot]: [record] });
    const rows = await scan();
    assert.equal(rows.length, 4);
    assert.ok(rows.every(it => it.blocked && !it.key && !it.stRef && !it.url));
    assert.equal(importItems(rows).added, 0);
    assert.deepEqual(scanExtensionSettings(ctx.extensionSettings), []);
});

test('a local URL-only target is selectable without a fabricated key', async t => {
    const { scan } = fixture(t, [{ ...custom, secretRef: undefined }], {});
    const rows = await scan();
    assert.ok(rows[0].urlOnly);
    importItems(rows);
    const [profile] = store.profiles;
    assert.equal(profile.url, custom['api-url']);
    assert.equal(profile.key, '');
    assert.equal(profile.stRef, null);
    assert.equal(importItems(await scan()).added, 0);
});

test('a proxy uses its own password only, stale proxy on a custom source is ignored', async t => {
    const { scan } = fixture(t, [{ ...a, proxy: 'relay' }, { ...b, proxy: 'missing' },
        { ...custom, id: 'c', proxy: 'relay' }], { [slot]: [record], [customSlot]: [record] }, [relay]);
    const [via, missing, direct] = modelRows(await scan());
    assert.deepEqual([via.key, via.url, via.stRef], [relay.password, relay.url, null]);
    assert.ok(missing.blocked && !missing.key);
    assert.equal(direct.url, custom['api-url']);
    assert.equal(direct.stRef.key, customSlot);
    assert.equal(importItems([via, missing, direct]).added, 2);
});

test('manual scan with visible key still isolates siblings and keeps raw values out of labels', async t => {
    const raw = 'test-example-credential';
    const { scan } = fixture(t, [a,b], { [slot]: [{ ...record, value: raw, label: 'other label' }] });
    st.canView.mock.mockImplementation(async () => true);
    const rows = await scan();
    assert.ok(rows.every(it => it.key === raw && !it.keyHint.includes(raw) && it.name !== 'other label'));
    assert.equal(importItems(rows).added, 2);
    assert.equal(importItems(await scan()).added, 0);
});

test('read failures leave names visible, with no selectable secret', async t => {
    fixture(t);
    st.state.mock.mockImplementation(async () => { throw new Error('offline'); });
    const { items, readFailed } = await collectCandidates();
    assert.ok(readFailed && items[0].blocked && items[0].name === a.name);
    assert.equal(importItems(items).added, 0);
});

test('plain ST, masked groups and background scans retain the original behavior', async t => {
    const { sources, scan, connectionManager } = fixture(t, [a],
        { [slot]: [record, { ...record, id: 'two' }] });
    const rows = (await collectCandidates({ ...sources, includeModels: false })).items;
    assert.equal(rows.length, 2);
    assert.ok(rows.every(it => it.choiceGroup === 0 && !it.model));
    delete connectionManager.modelTargets;
    assert.deepEqual(await scan(), rows);
});

test('same active key does not disable another model, switching needs no raw secret', async t => {
    const { scan, sources } = fixture(t, [a,b]);
    st.rotate.mock.mockImplementation(async (key,id) => assert.deepEqual([key,id],[slot,'one']));
    t.mock.method(st, 'usesSecretSlot', () => true);
    t.mock.method(st, 'currentModel', () => a.model);
    t.mock.method(st, 'useSlot', () => '');
    t.mock.method(st, 'applyModel', model => assert.equal(model, b.model));
    importItems(await scan());
    await reconcile(sources);
    assert.ok(isActiveInST(store.profiles[0]));
    assert.ok(!isActiveInST(store.profiles[1]));
    await syncToST(store.profiles[1]);
    assert.equal(st.rotate.mock.callCount(), 1);
    assert.equal(st.applyModel.mock.callCount(), 1);
    assert.equal(st.find.mock.callCount(), 0);
});

test('editing a local name cannot rename a shared secret or delete the old reference', async t => {
    const { scan, ctx } = fixture(t, [a,b], { [slot]: [{ ...record, active: false }] });
    t.mock.method(st, 'currentModel', () => '');
    importItems(await scan());
    const p = store.profiles[0];
    store.upsert({ id: p.id, name: '手动名称' });
    await pushProfile(p);
    assert.equal(st.rename.mock.callCount(), 0);
    t.mock.method(st, 'findSame', async () => null);
    st.write.mock.mockImplementation(async () => 'new-id');
    store.upsert({ id: p.id, key: 'new-fake-value' });
    await pushProfile(p);
    assert.equal(st.remove.mock.callCount(), 0);
    assert.ok(modelUsesSecret(ctx.extensionSettings, slot, 'one'));
    assert.ok(!modelUsesSecret(ctx.extensionSettings, customSlot, 'one'));
    assert.equal(store.profiles[1].stRef.id, 'one');
});

test('text completions and a proxy for a different provider cannot silently switch the current chat', async t => {
    const { scan } = fixture(t, [{ ...a, api: 'claude', proxy: relay.name, secretRef: null },
        { ...b, mode: 'tc', api: 'generic', 'api-url': 'http://localhost:8080', secretRef: null }], {}, [relay]);
    importItems(await scan());
    await assert.rejects(syncToST(store.profiles[0]), /切换来源/);
    await assert.rejects(syncToST(store.profiles[1]), /文本补全/);
});

test('identical IDs from two different providers do not share credentials', async t => {
    const other = { ...record, value: '*******456' };
    const { scan } = fixture(t, [a], { [customSlot]: [other], [slot]: [record] });
    const rows = await scan();
    assert.equal(rows.length, 2);
    assert.equal(rows.find(r => r.model).keyHint, record.value);
    assert.equal(rows.find(r => !r.model).keyHint, other.value);
});

test('two explicit targets with the same model, URL and unmasked value keep both saved names', async t => {
    const { scan } = fixture(t, [a, { ...b, model: a.model }],
        { [slot]: [{ ...record, value: 'fictional-credential' }] });
    st.canView.mock.mockImplementation(async () => true);
    assert.equal(importItems(await scan()).added, 2);
    assert.deepEqual(store.profiles.map(p => p.name), [a.name, b.name]);
    assert.equal(importItems(await scan()).added, 0);
});

test('both names survive import, local edits, reload and live renames without touching notes', async t => {
    const { scan, sources, ctx, connectionManager } = fixture(t, [a], { [slot]: [{ ...record, label: '小林的主力卡' }] });
    const [row] = await scan();
    assert.deepEqual(sourceNames(row), [['密钥备注', '小林的主力卡']]);
    importItems([row]);
    const [p] = store.profiles;
    store.upsert({ id: p.id, name: '我的名称', note: '我的私有备注' });
    store.init(ctx);
    assert.equal(searchProfiles(store.profiles, '我的名称 日常 小林 备注').length, 1);
    connectionManager.modelTargets[0].name = '新保存名';
    sources.state[slot][0].label = '新密钥备注';
    const rows = await scan();
    assert.deepEqual(importItems(rows), { added: 0, linked: 1 });
    assert.deepEqual(importItems(await scan()), { added: 0, linked: 0 });
    assert.equal(searchProfiles(store.profiles, '新保存名 新密钥备注').length, 1);
    assert.equal(searchProfiles(store.profiles, '小林').length, 0);
    sources.state[slot][0].label = '随手写';
    await reconcile(sources);
    assert.equal(searchProfiles(store.profiles, '随手写').length, 1);
    assert.equal(store.profiles[0].name, '我的名称');
    assert.equal(store.profiles[0].note, '我的私有备注');
});

test('auto dates and old snapshots are not used as remarks, dated names survive', async t => {
    for (const name of ['2026/12/19', '2026/12/19 20:12', '12/19/2026 8:12 PM', '2026年12月19日 晚上8:12']) {
        assert.equal(niceLabel(name), '');
    }
    for (const name of ['2026-12 主力卡', '1-2 群', '2026/12/19 备用', '2026-12-19 09:23 写作']) {
        assert.equal(niceLabel(name), name);
    }
    const item = { ...a, secretRef: { ...a.secretRef, labelSnapshot: '旧快照 (example-raw-value)' } };
    const { scan, connectionManager, sources } = fixture(t, [item]);
    const [row] = await scan();
    assert.deepEqual(sourceNames(row), []);
    importItems([row]);
    assert.doesNotMatch(JSON.stringify([row, store.profiles]), /旧快照|example-raw-value/);
    connectionManager.modelTargets = [];
    sources.state[slot][0] = { ...record, label: '2026-12 主力卡' };
    assert.equal((await scan())[0].name, '2026-12 主力卡');
});

test('automatic OpenAI profile receives the latest label when completed', async t => {
    const { scan, connectionManager, sources } = fixture(t, []);
    importItems(await scan());
    connectionManager.modelTargets = [a];
    sources.state[slot][0] = { ...record, label: '主卡' };
    assert.deepEqual(importItems(await scan()), { added: 0, linked: 1 });
    assert.equal(searchProfiles(store.profiles, '日常 主卡').length, 1);
    assert.equal(store.profiles[0].stLabel, '主卡');
});

test('a proxy has a searchable preset and no unrelated credential label', async t => {
    const { scan } = fixture(t, [{ ...a, proxy: relay.name }], { [slot]: [{ ...record, label: '无关标签' }] }, [relay]);
    const [row] = await scan();
    assert.deepEqual(sourceNames(row), [['代理预设', relay.name]]);
    importItems([row]);
    assert.equal(searchProfiles(store.profiles, '日常 relay').length, 1);
    assert.equal(searchProfiles(store.profiles, '无关标签').length, 0);
    assert.equal(searchProfiles(store.profiles, relay.password).length, 0);
    assert.deepEqual(sourceNames({ ...store.profiles[0], proxyMissing: true }), []);
});

test('full connection preserves the existing custom label and offers its saved name too', async t => {
    const { scan, connectionManager } = fixture(t, [], { [slot]: [{ ...record, label: '蓝色卡' }] });
    connectionManager.profiles = [{ 'secret-id': record.id, name: '完整连接' }];
    const [row] = await scan();
    assert.equal(row.name, '蓝色卡');
    assert.deepEqual(sourceNames(row), [['保存名', '完整连接']]);
    importItems([row]);
    assert.equal(searchProfiles(store.profiles, '蓝色 完整').length, 1);
    assert.deepEqual(importItems(await scan()), { added: 0, linked: 0 });
});

test('duplicate, missing, key-shaped and markup labels are handled safely', () => {
    const p = { name: a.name, stRef: a.secretRef, stLabel: a.name, connectionName: a.name };
    assert.deepEqual(sourceNames(p), []);
    assert.deepEqual(sourceNames({ ...p, stMissing: true, stLabel: '已删除' }), []);
    assert.deepEqual(sourceNames({ ...p, key: 'fake-key', stLabel: '备注 (fake-key)' }), []);
    assert.deepEqual(sourceNames({ ...p, stLabel: 'sk-fake-synthetic-123456789' }), []);
    const html = sourceNamesHtml({ ...p, stLabel: '<b>主卡</b> & “A”' });
    assert.match(html, /&lt;b&gt;主卡&lt;\/b&gt; &amp;/);
    assert.doesNotMatch(html, /<b>/);
});
