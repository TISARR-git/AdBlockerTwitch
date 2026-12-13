const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../scripts/twitch-interceptor.js'), 'utf8');
const fn = source.slice(source.indexOf('function createAdRecoveryController('), source.indexOf('const adRecovery ='));
function setup() {
    const context = vm.createContext({});
    vm.runInContext(fn, context);
    const s = {time:0, reloads:0, events:[], snapshot:{channel:'example',route:'/example',enabled:true,live:true,state:'Idle',position:0,readyState:0,paused:true,dvr:false}};
    s.controller = context.createAdRecoveryController({now:()=>s.time,getSnapshot:()=>s.snapshot,reload:()=>s.reloads++,report:e=>s.events.push(e)});
    return s;
}
test('recovery is armed by a matching blocked ad and has a bounded retry budget across repeated gaps', () => {
    const s = setup();
    s.time = 20000; s.controller.tick(); assert.equal(s.reloads, 0);
    s.controller.noteGap('another'); s.controller.tick(); assert.equal(s.reloads, 0);
    s.controller.noteGap('example');
    s.time = 34999; s.controller.tick(); assert.equal(s.reloads, 0);
    for (const time of [35000,65000,125000,185000,300000]) {
        s.time = time; s.controller.noteGap('example'); s.controller.tick();
    }
    assert.equal(s.reloads, 4);
    assert.equal(s.events.filter(e=>e==='ad-recovery-retries-exhausted').length, 1);
});
test('disabling, navigation, and leaving live cancel pending recovery', () => {
    for (const patch of [{enabled:false},{route:'/other'},{channel:'other'},{live:false}]) {
        const s = setup(); s.controller.noteGap('example');
        Object.assign(s.snapshot, patch); s.time = 20000; s.controller.tick();
        assert.equal(s.reloads, 0);
        Object.assign(s.snapshot, {enabled:true,route:'/example',channel:'example',live:true});
        s.time = 60000; s.controller.tick(); assert.equal(s.reloads, 0);
    }
});

test('temporary player disappearance during recreation preserves the retry budget and backoff', () => {
    const s = setup(); s.controller.noteGap('example');
    s.time=15000; s.controller.tick(); assert.equal(s.reloads,1);
    const snapshot=s.snapshot; s.snapshot=null;
    s.time=16000; s.controller.tick();
    s.snapshot=snapshot; s.controller.noteGap('example');
    s.time=31000; s.controller.tick(); assert.equal(s.reloads,1);
    s.time=45000; s.controller.tick(); assert.equal(s.reloads,2);
    assert.equal(s.events[1], 'ad-recovery-retry-2');
});

test('new gap after transient content or channel changes cannot reset the existing channel budget', () => {
    for (const patch of [{live:false},{channel:'temporary'},{route:'/temporary'},{enabled:false}]) {
        const s=setup(); s.controller.noteGap('example');
        s.time=15000; s.controller.tick();
        Object.assign(s.snapshot,patch); s.controller.tick();
        Object.assign(s.snapshot,{live:true,channel:'example',route:'/example',enabled:true});
        s.controller.noteGap('example');
        s.time=45000; s.controller.tick();
        assert.equal(s.events[1], 'ad-recovery-retry-2');
        s.time=105000; s.controller.tick();
        s.time=165000; s.controller.tick();
        Object.assign(s.snapshot,patch); s.controller.tick();
        Object.assign(s.snapshot,{live:true,channel:'example',route:'/example',enabled:true});
        s.controller.noteGap('example'); s.time=300000; s.controller.tick();
        assert.equal(s.reloads,4);
    }
});
test('paused buffered playback, seeking and DVR are never restarted', () => {
    for (const patch of [{readyState:4,paused:true},{dvr:true},{seeking:true},{state:'Playing'}]) {
        const s = setup(); s.controller.noteGap('example');
        Object.assign(s.snapshot, patch); s.time=20000; s.controller.tick();
        assert.equal(s.reloads, 0);
    }
});
test('actual advancing decoded playback clears recovery and permits a later ad budget', () => {
    const s = setup(); s.controller.noteGap('example');
    Object.assign(s.snapshot,{readyState:4,position:2,paused:false,state:'Playing'});
    s.controller.tick(); assert.deepEqual(s.events, ['ad-recovery-playing']);
    Object.assign(s.snapshot,{readyState:0,paused:true,state:'Idle'});
    s.time=30000; s.controller.tick(); assert.equal(s.reloads,0);
    s.controller.noteGap('example'); s.time=45000; s.controller.tick(); assert.equal(s.reloads,1);
});

test('buffering repair leaves seeking, DVR, paused, disabled and non-live playback untouched', () => {
    const task = source.slice(source.indexOf('function doTwitchPlayerTask('), source.indexOf('function monitorPlayerBuffering('));
    for (const mode of ['seeking', 'dvr', 'paused', 'disabled', 'vod', 'live']) {
        for (const reload of [false, true]) {
            const calls = [];
            const video = {seeking:mode === 'seeking', paused:mode === 'paused'};
            const player = {
                isPaused:()=>false, core:{paused:false}, getHTMLVideoElement:()=>video,
                pause:()=>calls.push('pause'), play:()=>calls.push('play')
            };
            const state = {props:{content:{type:mode === 'vod' ? 'vod' : 'live'}}, setSrc:()=>calls.push('reload')};
            const context = vm.createContext({
                AdBlockEnabled:mode !== 'disabled',
                document:{querySelector:()=>mode === 'dvr' ? {} : null},
                getPlayerAndState:()=>({player, state}), playerBufferState:{},
                lastTwitchPlayerReloadTime:0, postTwitchWorkerMessage:()=>{},
            });
            vm.runInContext(task, context);
            context.doTwitchPlayerTask(!reload, reload);
            assert.deepEqual(calls, mode === 'live' && reload ? ['reload', 'play'] : [], mode);
        }
    }
});

test('healLivePlaybackGap auto-jumps disjoint MSE buffer gaps and stalled live buffers without manual DVR LIVE click', () => {
    const fnHeal = source.slice(source.indexOf('let lastLiveGapHealTime = 0;'), source.indexOf('function hookFetch('));
    let currentTime = 40.0;
    let playCalled = false;
    // Simulate disjoint MSE TimeRanges: Range 0 = [0, 40.0], Range 1 = [55.0, 67.0]
    const buffered = {
        length: 2,
        start: (i) => (i === 0 ? 0 : 55.0),
        end: (i) => (i === 0 ? 40.0 : 67.0)
    };
    const video = {
        get currentTime() { return currentTime; },
        set currentTime(val) { currentTime = val; },
        seeking: false,
        ended: false,
        paused: false,
        readyState: 2,
        buffered,
        play: () => { playCalled = true; return Promise.resolve(); }
    };
    const player = {
        isPaused: () => false,
        core: { paused: false },
        getState: () => 'Buffering',
        getHTMLVideoElement: () => video
    };
    const state = { props: { content: { type: 'live' } } };
    const context = vm.createContext({
        AdBlockEnabled: true,
        document: { querySelector: () => null },
        getPlayerAndState: () => ({ player, state }),
        Date
    });
    vm.runInContext(fnHeal, context);

    const healed = context.healLivePlaybackGap(player, state, false);
    assert.equal(healed, true, 'Must auto-heal disjoint MSE buffer gap');
    assert.ok(currentTime >= 55.0, `currentTime (${currentTime}) must jump across the [40.0..55.0] gap into Range 1 [55.0..67.0]`);
});
