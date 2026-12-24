import test from 'node:test';
import assert from 'node:assert/strict';
import { GO,isGo,installGo,addSession } from '../src/go.js';

test('Go endpoints require HTTPS and exact official host/path',()=>{
    assert(isGo(GO));
    assert(isGo('https://opencode.ai/inference/go/v1/'));
    for(const url of ['http://opencode.ai/inference/go/v1',GO.replace('.ai','.ai.test'),GO+'/other','https://opencode.ai/zen/v1']) assert(!isGo(url));
});
test('merge session into YAML or JSON without replacing existing values',()=>{
    assert.equal(addSession('a: b','s'),'a: b\nx-opencode-session: s');
    assert.equal(addSession('X-Opencode-Session: original','s'),'X-Opencode-Session: original');
    assert.deepEqual(JSON.parse(addSession('{"a":1}','s')),{a:1,'x-opencode-session':'s'});
});
test('fetch passes through unrelated targets, respects explicit headers and separates chats',async()=>{
    const old=globalThis.window,loc=globalThis.location;
    try {
        globalThis.location=new URL('http://tauri.localhost/');
        globalThis.window={fetch:async(url,init)=>({url,init})};
        const ctx={chatId:'a'};
        installGo(ctx);
        const init={method:'POST',body:'{}',headers:{Authorization:'Bearer test'}};
        const fn=window.fetch;
        assert.equal((await fn('https://example.org/chat/completions',init)).init,init);
        const url=GO+'/chat/completions';
        const first=await fn(url,init);
        assert.equal(decodeURIComponent(first.url),'/proxy/'+url);
        const sid=r=>r.init.headers.get('x-opencode-session');
        assert(sid(first));
        assert.equal(first.init.headers.get('Authorization'),'Bearer test');
        assert.equal(sid(await fn(new Request(url,init))),sid(first));
        assert.equal(sid(await fn('/proxy/'+encodeURIComponent(url),{...init,headers:{'x-opencode-session':'existing'}})),'existing');
        const path='/api/backends/chat-completions/generate';
        const body=JSON.stringify({chat_completion_source:'custom',custom_url:GO,custom_include_headers:'a: b'});
        const backend=await fn(path,{...init,body});
        assert.equal(JSON.parse(backend.init.body).custom_include_headers,'a: b\nx-opencode-session: '+sid(first));
        ctx.chatId='b';
        assert.notEqual(sid(await fn(url,init)),sid(first));
    }finally{globalThis.window=old;globalThis.location=loc}
});
