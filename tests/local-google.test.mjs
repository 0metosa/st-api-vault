// Run with node --test tests/*.test.mjs. All requests stay in memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { probe, initProbe } from '../src/probe.js';
import { store } from '../src/store.js';
import { st } from '../src/st.js';
import { syncToST, pushProfile, initSync } from '../src/sync.js';
import { makeBackup, readBackup } from '../src/backup.js';

const relay = { name: 'local', url: 'http://127.0.0.1:8080', key: 'fixture-only', syncTarget: '' };
const slot = 'api_key_makersuite';
const status = '/api/backends/chat-completions/status';
const models = { data: [{ id: 'gemini-4-neon' }] };

function setup(t, source = 'makersuite') {
    const ctx = {
        extensionSettings: {}, saveSettingsDebounced() {}, getRequestHeaders: () => ({}),
        chatCompletionSettings: { chat_completion_source: source },
    };
    const old = globalThis.document;
    globalThis.document = { getElementById: id => id === 'main_api' ? { value: 'openai' } : null };
    t.after(() => { if (old === undefined) delete globalThis.document; else globalThis.document = old; });
    store.init(ctx);
    st.init(ctx);
    initProbe(ctx);
    initSync(ctx);
    const calls = [];
    const responder = { value: models };
    t.mock.method(globalThis, 'fetch', async (path, init) => {
        calls.push({ path, body: init.body && JSON.parse(init.body) });
        return Response.json(responder.value);
    });
    return { calls, responder, ctx };
}

test('local Google preset uses ST, preserves the bare proxy URL and never calls the browser loopback', async t => {
    const { calls } = setup(t);
    for (const url of [relay.url, 'http://localhost:8080/', 'http://[::1]:8080']) {
        const r = await probe({ ...relay, url, proxyProtocol: 'makersuite' });
        assert.deepEqual(r.models, ['gemini-4-neon']);
        assert.deepEqual(calls.shift(), { path: status, body: {
            chat_completion_source: 'makersuite', reverse_proxy: url.replace(/\/$/, ''), proxy_password: relay.key,
        } });
        assert.equal(calls.length, 0);
    }
});

test('wrong slot gives instructions before a request or secret write', async t => {
    const { calls } = setup(t);
    const p = store.upsert({ ...relay, syncTarget: slot });
    const write = t.mock.method(st, 'write', () => assert.fail('unexpected secret write'));
    await assert.rejects(probe(p), /Google AI Studio 反向代理/);
    await assert.rejects(syncToST(p), /Google AI Studio 反向代理/);
    await assert.rejects(pushProfile(p, { isNew: true }), /Google AI Studio 反向代理/);
    assert.equal(calls.length, 0);
    assert.equal(write.mock.callCount(), 0);
    assert.equal(p.health.ok, false);
    store.upsert({ id: p.id, syncTarget: '', proxyProtocol: 'makersuite' });
    assert.equal(p.health, null);
    await probe(p);
    assert.equal(p.health.ok, true);
});

test('status errors and empty Google lists fail without a direct retry or OpenAI request', async t => {
    const { calls, responder } = setup(t);
    for (const body of [{ error: true, bypass: true, data: { data: [] } }, { data: [] }]) {
        responder.value = body;
        await assert.rejects(probe({ ...relay, proxyProtocol: 'makersuite' }), /模型列表/);
        assert.equal(calls.length, 1);
        assert.equal(calls.pop().path, status);
    }
});

test('changing the target during a request does not cache a stale result', async t => {
    setup(t);
    const p = store.upsert(relay);
    const pending = probe(p);
    store.upsert({ id: p.id, syncTarget: slot });
    assert.equal((await pending).stale, true);
    assert.equal(p.health, null);
    assert.deepEqual(p.models, []);
});

test('other providers, explicit /v1 and nonlocal hosts keep their original routes', async t => {
    const { calls, ctx } = setup(t);
    for (const [url, syncTarget, expected] of [
        [relay.url, '', 'openai'],
        [relay.url + '/v1', '', 'openai'],
        [relay.url, 'api_key_custom', 'openai'],
        ['https://relay.invalid', '', 'openai'],
        ['https://localhost.invalid', '', 'openai'],
        ['https://127.0.0.1@relay.invalid', '', 'openai'],
        ['https://generativelanguage.googleapis.com', slot, 'makersuite'],
    ]) {
        await probe({ ...relay, url, syncTarget });
        assert.equal(calls.pop().body.chat_completion_source, expected);
    }
    for (const source of ['custom', 'openai']) {
        ctx.chatCompletionSettings.chat_completion_source = source;
        await probe(relay);
        assert.equal(calls.pop().body.chat_completion_source, 'openai');
    }
    assert.equal(calls.length, 0);
});

test('ST connection profiles are resolved by exact preset, independent of current source and port', async t => {
    const { ctx, calls } = setup(t);
    const google = { ...relay, proxyRef: { name: 'G' } };
    const plain = { ...relay, key: 'other-fixture', proxyRef: { name: 'GO' } };
    ctx.extensionSettings.connectionManager = { profiles: [
        { mode: 'cc', api: 'google', proxy: 'G', model: 'g' }, { mode: 'cc', api: 'openai', proxy: 'GO', model: 'o' },
    ] };
    for (const source of ['openai', 'makersuite']) {
        ctx.chatCompletionSettings.chat_completion_source = source;
        await probe(plain);
        await probe(google);
        assert.deepEqual(calls.splice(0).map(x=>[x.body.chat_completion_source,x.body.proxy_password]),
            [['openai',plain.key],['makersuite',google.key]]);
    }
    assert.equal(st.localProxyInfo(google).model,'g');
    assert.equal(st.localProxyInfo(plain).model,'o');
    await assert.rejects(syncToST(store.upsert(plain)), /OpenAI/);
    ctx.chatCompletionSettings.chat_completion_source = 'openai';
    await assert.rejects(syncToST(store.upsert(google)), /Google AI Studio/);
    assert.equal(calls.length,0);
});
test('ambiguous connections never guess a Google protocol or overwrite a chosen model', async t => {
    const { ctx, calls } = setup(t);
    const p = { ...relay, proxyRef: {name:'G'} };
    const profiles = [{mode:'cc',api:'makersuite',proxy:'G',model:'g1'},{mode:'cc',api:'google',proxy:'G',model:'g2'}];
    ctx.extensionSettings.connectionManager = { profiles };
    assert.equal(st.localProxyInfo(p).model,'');
    profiles.push({mode:'cc',api:'openai',proxy:'G',model:'o'});
    assert(!st.localGoogleProxy(p));
    assert(!st.localGoogleProxy({...p,proxyMissing:true}));
    await probe(p);
    assert.equal(calls[0].body.chat_completion_source,'openai');
    assert(st.localGoogleProxy({...p,proxyProtocol:'makersuite'}));
    assert(!st.localGoogleProxy({...p,proxyProtocol:'openai'}));
});
test('explicit Google choice survives backup without changing legacy profiles',async t=>{
    setup(t);
    const p = store.upsert({...relay, proxyProtocol:'makersuite'});
    const {backup} = await makeBackup([p],st);
    assert.equal(readBackup(JSON.stringify(backup))[0].proxyProtocol,'makersuite');
    delete backup.profiles[0].proxyProtocol;
    assert.equal(readBackup(JSON.stringify(backup))[0].proxyProtocol,'');
});
test('a manual Google choice cannot be used for a remote host or a /v1 endpoint',async t=>{
    const {calls}=setup(t);
    for(const url of ['http://localhost.invalid','https://remote.invalid','http://127.0.0.1:8080/v1']){
        await assert.rejects(probe({...relay,url,proxyProtocol:'makersuite'}),/本机根地址/);
    }
    assert.equal(calls.length,0);
});
test('changing protocol during a probe drops the response',async t=>{
    setup(t);
    const p=store.upsert({...relay,proxyProtocol:'makersuite'});
    const pending=probe(p);
    store.upsert({id:p.id,proxyProtocol:'openai'});
    assert.equal((await pending).stale,true);
    assert.equal(p.health,null);
    assert.deepEqual(p.models,[]);
});
