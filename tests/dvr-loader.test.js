const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../scripts/dvr-ui.js'), 'utf8');
function setup() {
    const scripts=[], timers=new Map(); let id=0;
    const context=vm.createContext({window:{},hlsResourceUrl:'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/scripts/hls.min.js',
        setTimeout:fn=>{timers.set(++id,fn);return id;},clearTimeout:key=>timers.delete(key),
        document:{createElement:()=>({remove(){this.removed=true;}}),head:{appendChild:s=>scripts.push(s)}}});
    vm.runInContext(source.slice(source.indexOf('let hlsLoadPromise ='),source.indexOf('// Format seconds to HH:MM:SS for display')),context);
    return {context,scripts,timers};
}
test('DVR shares one packaged script load and removes its timer and script on success',async()=>{
    const s=setup(),a=s.context.loadHlsJs(),b=s.context.loadHlsJs();
    assert.equal(a,b);assert.equal(s.scripts.length,1);
    assert.equal(s.scripts[0].src,s.context.hlsResourceUrl);
    s.context.window.Hls=function Hls(){};
    s.scripts[0].onload();
    assert.equal(await a,s.context.window.Hls);
    assert.equal(s.timers.size,0);assert.equal(s.scripts[0].removed,true);
});
test('failed or timed-out DVR library loads reject all waiters and permit retry',async()=>{
    for(const mode of ['error','timeout','missing-export']){
        const s=setup(),a=s.context.loadHlsJs(),b=s.context.loadHlsJs();
        const rejected=Promise.all([assert.rejects(a,/Failed to load/),assert.rejects(b,/Failed to load/)]);
        if(mode==='error')s.scripts[0].onerror();
        else if(mode==='timeout')s.timers.values().next().value();
        else s.scripts[0].onload();
        await rejected;assert.equal(s.timers.size,0);
        const retry=s.context.loadHlsJs();assert.equal(s.scripts.length,2);
        s.context.window.Hls={};s.scripts[1].onload();await retry;
    }
});
test('missing resource configuration never falls back to a remote CDN',async()=>{
    const s=setup();s.context.hlsResourceUrl=null;
    await assert.rejects(s.context.loadHlsJs(),/not available yet/);
    assert.equal(s.scripts.length,0);assert.equal(s.timers.size,0);
});
