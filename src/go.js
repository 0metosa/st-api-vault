// OpenCode Go add-on for st-api-vault. Never reads saved keys in the fetch hook.
export const GO = 'https://opencode.ai/inference/go/openai/v1';
const paths = ['/inference/go/openai/v1','/inference/go/v1','/zen/go/v1'];
const sessions = new Map();
let context;
export function isGo(value, suffix = '') {
    try {
        const url = new URL(value);
        return url.origin === 'https://opencode.ai' && !url.username && !url.password
            && paths.some(path => url.pathname.replace(/\/+$/, '') === path + suffix);
    } catch { return false; }
}
function session() {
    const chat = context?.chatId ?? context?.getCurrentChatId?.() ?? '';
    if (!sessions.has(chat)) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        sessions.set(chat,'ses_'+Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join(''));
    }
    return sessions.get(chat);
}
const tauri = () => !!window.__TAURI_INTERNALS__ || location.hostname === 'tauri.localhost';
const via = target => tauri() ? '/proxy/'+encodeURIComponent(target) : target;
export function goModels(signal) {
    // This public endpoint cannot validate a credential.
    return fetch(via(GO+'/models'),{signal,credentials:'omit',redirect:'error'});
}
export async function checkGo(key, model, signal) {
    if (!key || !model) throw Error('请先填写 Go 密钥并选择聊天模型');
    const response = await fetch(via(GO+'/chat/completions'),{
        method:'POST',signal,credentials:'omit',redirect:'error',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+key,'x-opencode-session':session(),'User-Agent':'ST-API-Vault/0.2.20'},
        body:JSON.stringify({model:model.replace(/^opencode-go\//,''),max_tokens:128,stream:false,
            messages:[{role:'user',content:'In JavaScript what does 1+1 evaluate to? Reply with the number only.'}]})
    });
    if (!response.ok) throw Error('HTTP '+response.status+' · '+({401:'密钥无效',403:'访问被拒绝',429:'额度或频率受限'}[response.status] || '请检查模型、权限和网络'));
    const data=await response.json().catch(()=>null);
    if (!data?.choices?.[0]?.message) throw Error('未收到聊天响应');
}
export function addSession(raw, id) {
    const text=String(raw || '').trim();
    if (/(?:^|\n)\s*['"]?x-opencode-session['"]?\s*:/i.test(text)) return raw;
    if (text.startsWith('{')) {
        try {
            const obj=JSON.parse(text);
            if (Object.keys(obj).some(k=>k.toLowerCase()==='x-opencode-session')) return raw;
            obj['x-opencode-session']=id;
            return JSON.stringify(obj);
        } catch { return raw; }
    }
    return (text ? text+'\n' : '')+'x-opencode-session: '+id;
}
export function installGo(ctx) {
    context=ctx;
    const original=window.fetch.bind(window);
    window.fetch=async function(input,init) {
        if ((init?.method ?? input?.method ?? 'GET').toUpperCase()!=='POST') return original(input,init);
        const request=input instanceof Request;
        let url, target, proxy;
        try {
            url=new URL(request?input.url:input,location.href);
            proxy=url.origin===location.origin && url.pathname.startsWith('/proxy/');
            target=proxy ? decodeURIComponent(url.pathname.slice(7)) : url.href;
        } catch { return original(input,init); }
        if (isGo(target,'/chat/completions')) {
            const headers=new Headers(init?.headers ?? (request?input.headers:undefined));
            if (!headers.get('x-opencode-session')) headers.set('x-opencode-session',session());
            if (!headers.has('User-Agent')) headers.set('User-Agent','ST-API-Vault/0.2.20');
            if (!proxy && tauri()) {
                const req=new Request(input,init);
                return original(via(target),{method:'POST',headers,signal:req.signal,body:await req.arrayBuffer(),
                    credentials:'omit',redirect:'error'});
            }
            return original(input,{...init,headers});
        }
        if (url.origin===location.origin && url.pathname==='/api/backends/chat-completions/generate') {
            let body;
            try {
                const text=init?.body ?? (request ? await input.clone().text() : '');
                if (typeof text==='string' && text.includes('opencode.ai')) body=JSON.parse(text);
            } catch { /* Leave non-JSON requests unchanged. */ }
            if (body?.chat_completion_source==='custom' && isGo(body.custom_url)) {
                body.custom_include_headers=addSession(body.custom_include_headers,session());
                return original(input,{...init,body:JSON.stringify(body)});
            }
        }
        return original(input,init);
    };
}
