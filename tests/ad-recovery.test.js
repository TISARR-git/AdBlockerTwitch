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
test('actual advancing decoded playback clears recovery only after >= 3s continuous live advancement and permits a later ad budget', () => {
    const s = setup(); s.controller.noteGap('example');
    // Single advancing frame (< 3s) must NOT prematurely disarm recovery
    Object.assign(s.snapshot,{readyState:4,position:2,paused:false,state:'Playing',bufferedLength:1});
    s.time = 1000; s.controller.tick(); assert.deepEqual(s.events, []);
    // Advancing for 2.5s (< 3s) still must NOT disarm
    s.snapshot.position = 4.5; s.time = 3500; s.controller.tick(); assert.deepEqual(s.events, []);
    // Sustained >= 3s continuous advancing live playback disarms cleanly
    s.snapshot.position = 5.5; s.time = 4500; s.controller.tick(); assert.deepEqual(s.events, ['ad-recovery-playing']);
    Object.assign(s.snapshot,{readyState:0,paused:true,state:'Idle',bufferedLength:0});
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

test('adRecovery does not disarm on advancing synthetic neutral black frames and only disarms once live playback advances', () => {
    const s = setup();
    s.controller.noteGap('example');

    // Synthetic neutral black frames advance currentTime from 0 -> 12s with readyState=4
    Object.assign(s.snapshot, { readyState: 4, position: 4, paused: false, state: 'Playing', syntheticMedia: true });
    s.time = 4000;
    s.controller.tick();
    Object.assign(s.snapshot, { readyState: 4, position: 12, paused: false, state: 'Playing', syntheticMedia: true });
    s.time = 12000;
    s.controller.tick();

    assert.deepEqual(s.events, [], 'Must NOT emit ad-recovery-playing while only synthetic black neutral frames advance');
    assert.equal(s.reloads, 0, 'Must NOT trigger reload while buffered playback is running');

    // Ad ends (syntheticMedia=false), but player freezes at 12.0s (no live advancement past baseline 12.0s!)
    Object.assign(s.snapshot, { readyState: 2, position: 12, paused: false, state: 'Playing', syntheticMedia: false });
    s.time = 13000;
    s.controller.tick();
    assert.deepEqual(s.events, [], 'Must NOT falsely disarm at the frozen synthetic position (12.0s)');

    // Player stalls into Error state with readyState=0 -> armed recovery MUST fire retry!
    Object.assign(s.snapshot, { readyState: 0, position: 12, paused: true, state: 'Error', syntheticMedia: false });
    s.time = 15000;
    s.controller.tick();
    assert.equal(s.reloads, 1, 'Recovery must remain armed after synthetic frames and retry on stall');
    assert.deepEqual(s.events, ['ad-recovery-retry-1']);

    // Real live media finally advances past 12.0s for >= 3s continuously -> NOW disarm cleanly
    Object.assign(s.snapshot, { readyState: 4, position: 14, paused: false, state: 'Playing', syntheticMedia: false, bufferedLength: 1 });
    s.time = 17000;
    s.controller.tick();
    assert.deepEqual(s.events, ['ad-recovery-retry-1'], 'First advancing live tick starts 3s verification window without premature disarm');
    s.snapshot.position = 15.5;
    s.time = 18500;
    s.controller.tick();
    assert.deepEqual(s.events, ['ad-recovery-retry-1'], '1.5s advancing live playback (<3s) must NOT disarm yet');
    s.snapshot.position = 17.2;
    s.time = 20100;
    s.controller.tick();
    assert.deepEqual(s.events, ['ad-recovery-retry-1', 'ad-recovery-playing']);
});

test('adRecovery.reload signals soft TriggeredPlayerReload without isNewMediaPlayerInstance so media caches stay intact', () => {
    const reloadSection = source.slice(
        source.indexOf('const adRecovery = createAdRecoveryController({'),
        source.indexOf('let lastTwitchPlayerReloadTime = 0;')
    );
    const posted = [];
    let playCalls = 0;
    const video = { paused: false, currentTime: 50, buffered: { length: 1, end: () => 52 } };
    const player = {
        core: { state: { path: 'https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8' } },
        getHTMLVideoElement: () => video,
        getState: () => 'Error',
        isPaused: () => false,
        play: () => { playCalls++; }
    };
    const state = { props: { content: { type: 'live' } } };
    const ctx = vm.createContext({
        Date,
        URL,
        AdBlockEnabled: true,
        isActivelyStrippingAds: true,
        isServingNeutralMedia: true,
        neutralMediaChannel: 'kaydop',
        playerForMonitoringBuffering: { player, state },
        document: { querySelector: () => null },
        window: { location: { pathname: '/kaydop' } },
        console: { info() {} },
        getPlayerAndState: () => ({ player, state }),
        postTwitchWorkerMessage: (key, value) => posted.push({ key, value }),
        createAdRecoveryController: (opts) => opts
    });
    vm.runInContext(`${reloadSection}\nthis._adRecoveryOpts = adRecovery;`, ctx);

    const snap = ctx._adRecoveryOpts.getSnapshot();
    assert.equal(snap.syntheticMedia, true, 'Snapshot must flag syntheticMedia=true while stripping/serving neutral media');

    ctx._adRecoveryOpts.reload();
    assert.equal(playCalls, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ key: 'TriggeredPlayerReload', value: { isNewMediaPlayerInstance: false } }]);
});

test('adRecovery applies post-synthetic Buffering transition grace and disarms after a lower timeline reset', () => {
    const s = setup();
    s.controller.noteGap('example');

    // Synthetic neutral playback runs smoothly for 25s (past initial 15s delay)
    Object.assign(s.snapshot, { readyState: 4, position: 100, paused: false, state: 'Playing', syntheticMedia: true });
    for (let t = 1000; t <= 25000; t += 1000) {
        s.time = t;
        s.snapshot.position = 100 + t / 1000;
        s.controller.tick();
    }
    assert.equal(s.reloads, 0);
    assert.deepEqual(s.events, []);

    // Brief 200ms Buffering blip right after ad ends must NOT trigger premature reload
    Object.assign(s.snapshot, { readyState: 1, position: 125, paused: false, state: 'Buffering', syntheticMedia: false });
    s.time = 25200;
    s.controller.tick();
    assert.equal(s.reloads, 0, 'Brief post-ad discontinuity rebuffer must NOT fire immediate reload');

    // Sustained Buffering stall >= 5s after last synthetic advancement MUST fire retry
    s.time = 30000;
    s.controller.tick();
    assert.equal(s.reloads, 1, 'Sustained stall after synthetic playback must fire retry');
    assert.deepEqual(s.events, ['ad-recovery-retry-1']);

    // Live resumes on a reset timeline starting at 1.0s (< 125s baseline) and advances continuously for >= 3s -> disarms cleanly
    Object.assign(s.snapshot, { readyState: 4, position: 1.0, paused: false, state: 'Playing', syntheticMedia: false, bufferedLength: 1 });
    s.time = 31000;
    s.controller.tick();
    assert.deepEqual(s.events, ['ad-recovery-retry-1'], 'First tick at reset timeline updates baseline without disarming yet');

    s.snapshot.position = 3.0;
    s.time = 33000;
    s.controller.tick();
    assert.deepEqual(s.events, ['ad-recovery-retry-1'], 'First advancing tick starts >=3s verification window');

    s.snapshot.position = 4.5;
    s.time = 34500;
    s.controller.tick();
    assert.deepEqual(s.events, ['ad-recovery-retry-1'], '1.5s continuous advancement (<3s) must not disarm prematurely');

    s.snapshot.position = 6.2;
    s.time = 36100;
    s.controller.tick();
    assert.deepEqual(s.events, ['ad-recovery-retry-1', 'ad-recovery-playing'], 'Advancing playback on reset timeline for >=3s must disarm cleanly');
});

test('Hardening Fix 1: healLivePlaybackGap, adRecovery.reload, and doTwitchPlayerTask recover stranded playhead ahead of buffer (currentTime > latestEnd)', () => {
    const fnHeal = source.slice(source.indexOf('let lastLiveGapHealTime = 0;'), source.indexOf('function hookFetch('));
    let fakeNow = 100000;
    let currentTime = 14.0;
    let playCalled = 0;
    let ranges = [[0.0, 5.5]];
    const video = {
        get currentTime() { return currentTime; },
        set currentTime(v) { currentTime = v; },
        seeking: false,
        ended: false,
        paused: true,
        readyState: 2,
        buffered: {
            get length() { return ranges.length; },
            start: (i) => ranges[i][0],
            end: (i) => ranges[i][1]
        },
        play: () => { playCalled++; return Promise.resolve(); }
    };
    let dvrOpen = false;
    let playerPaused = false;
    let playerStateName = 'Buffering';
    const player = {
        isPaused: () => playerPaused,
        core: { get paused() { return playerPaused; } },
        getState: () => playerStateName,
        getHTMLVideoElement: () => video
    };
    const state = { props: { content: { type: 'live' } } };
    const ctx = vm.createContext({
        AdBlockEnabled: true,
        isActivelyStrippingAds: false,
        lastAdStrippingEndedTime: 0,
        isServingNeutralMedia: false,
        lastNeutralMediaEndedTime: 0,
        document: { querySelector: () => (dvrOpen ? {} : null) },
        Date: { now: () => fakeNow }
    });
    vm.runInContext(fnHeal, ctx);

    // 1. Stranded playhead at 14.0s with buffer [0.0, 5.5] -> must seek back inside [0.1, 5.45] and resume
    assert.equal(ctx.healLivePlaybackGap(player, state, false), true, 'Must heal playhead stranded ahead of buffer');
    assert.equal(currentTime, 3.5, 'Should land 2.0s before latestEnd (5.5 - 2.0 = 3.5)');
    assert.equal(playCalled, 1, 'Must call video.play() when video was paused');

    // 2. Short buffer [10.0, 11.8] with stranded playhead at 18.0 -> must clamp to latestStart + 0.1 = 10.1
    fakeNow += 2000;
    ranges = [[10.0, 11.8]];
    currentTime = 18.0;
    video.paused = false;
    video.readyState = 1;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), true);
    assert.equal(currentTime, 10.1, 'Short buffer must clamp safely to latestStart + 0.1 for max headroom');

    // 3. Minor sub-0.5s clock jitter during smooth Playing state must NOT seek
    fakeNow += 2000;
    ranges = [[0.0, 5.0]];
    currentTime = 5.3;
    video.readyState = 4;
    playerStateName = 'Playing';
    assert.equal(ctx.healLivePlaybackGap(player, state, false), false, 'Minor <=0.5s jitter must not trigger seek');
    assert.equal(currentTime, 5.3);

    // 4. Severe >2.0s overshoot past latestEnd heals even if MSE still reports readyState=3
    fakeNow += 2000;
    ranges = [[0.0, 5.0]];
    currentTime = 9.5;
    video.readyState = 3;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), true, 'Severe >2.0s stranded overshoot must heal unconditionally');
    assert.equal(currentTime, 3.0);

    // 5. Safety guards: DVR, seeking, user-paused, disabled, VOD must leave stranded playhead untouched
    for (const guard of [
        () => { dvrOpen = true; },
        () => { dvrOpen = false; video.seeking = true; },
        () => { video.seeking = false; playerPaused = true; },
        () => { playerPaused = false; ctx.AdBlockEnabled = false; },
        () => { ctx.AdBlockEnabled = true; state.props.content.type = 'vod'; }
    ]) {
        fakeNow += 2000;
        currentTime = 20.0;
        video.readyState = 1;
        guard();
        assert.equal(ctx.healLivePlaybackGap(player, state, true), false, 'Guard must block stranded seek');
        assert.equal(currentTime, 20.0);
    }

    // 6. adRecovery.reload must pull stranded playhead back inside buffer even when video.paused === true
    const reloadSection = source.slice(
        source.indexOf('const adRecovery = createAdRecoveryController({'),
        source.indexOf('let lastTwitchPlayerReloadTime = 0;')
    );
    let reloadPlayCalls = 0;
    const reloadVideo = {
        paused: true,
        currentTime: 22.0,
        buffered: { length: 1, start: () => 2.0, end: () => 8.0 }
    };
    const reloadPlayer = {
        core: { state: { path: 'https://usher.ttvnw.net/api/v2/channel/hls/mistermv.m3u8' } },
        getHTMLVideoElement: () => reloadVideo,
        getState: () => 'Buffering',
        isPaused: () => false,
        play: () => { reloadPlayCalls++; }
    };
    const reloadCtx = vm.createContext({
        Date, URL, AdBlockEnabled: true, isActivelyStrippingAds: false, isServingNeutralMedia: false,
        neutralMediaChannel: '', playerForMonitoringBuffering: null,
        document: { querySelector: () => null }, window: { location: { pathname: '/mistermv' } },
        console: { info() {} }, getPlayerAndState: () => ({ player: reloadPlayer, state: { props: { content: { type: 'live' } } } }),
        postTwitchWorkerMessage: () => {}, createAdRecoveryController: (opts) => opts
    });
    vm.runInContext(`${reloadSection}\nthis._opts = adRecovery;`, reloadCtx);
    reloadCtx._opts.reload();
    assert.equal(reloadVideo.currentTime, 6.5, 'adRecovery.reload must seek stranded playhead into [2.0, 8.0]');
    assert.equal(reloadPlayCalls, 1, 'adRecovery.reload must invoke player.play() once');

    // 7. doTwitchPlayerTask (isPausePlay & isReload) must recover stranded playhead ahead of buffer
    const taskCode = source.slice(source.indexOf('function doTwitchPlayerTask('), source.indexOf('function monitorPlayerBuffering('));
    for (const isReload of [false, true]) {
        const tVideo = {
            seeking: false,
            paused: false,
            readyState: 2,
            currentTime: 19.0,
            buffered: { length: 1, start: () => 2.0, end: () => 8.0 }
        };
        const tCalls = [];
        const tPlayer = {
            isPaused: () => false, core: { paused: false }, getHTMLVideoElement: () => tVideo,
            pause: () => tCalls.push('pause'), play: () => tCalls.push('play')
        };
        const tState = { props: { content: { type: 'live' } }, setSrc: () => tCalls.push('setSrc') };
        const tCtx = vm.createContext({
            AdBlockEnabled: true, document: { querySelector: () => null },
            getPlayerAndState: () => ({ player: tPlayer, state: tState }),
            playerBufferState: {}, lastTwitchPlayerReloadTime: 0, postTwitchWorkerMessage: () => {}, Date
        });
        vm.runInContext(taskCode, tCtx);
        tCtx.doTwitchPlayerTask(!isReload, isReload);
        assert.equal(tVideo.currentTime, 6.5, `doTwitchPlayerTask(isReload=${isReload}) must pull stranded playhead into buffer`);
        assert.deepEqual(tCalls, isReload ? ['setSrc', 'play'] : []);
    }
});

test('P1 Seek Storm Fix: healLivePlaybackGap NEVER seeks healthy contiguous live playback (even post-ad) and heals genuinely frozen/disjoint/hour-desynced playheads', () => {
    const fnHeal = source.slice(source.indexOf('let lastLiveGapHealTime = 0;'), source.indexOf('function hookFetch('));
    let fakeNow = 200000;
    let currentTime = 60.0;
    let ranges = [[48.0, 76.0]];
    const setSrcCalls = [];
    const posted = [];
    const video = {
        get currentTime() { return currentTime; },
        set currentTime(v) { currentTime = v; },
        seeking: false,
        ended: false,
        paused: false,
        readyState: 4,
        buffered: {
            get length() { return ranges.length; },
            start: (i) => ranges[i][0],
            end: (i) => ranges[i][1]
        },
        play: () => Promise.resolve()
    };
    const player = {
        isPaused: () => false,
        core: { paused: false },
        getState: () => 'Playing',
        getHTMLVideoElement: () => video,
        play: () => {}
    };
    const state = {
        props: { content: { type: 'live' } },
        setSrc: (opts) => setSrcCalls.push(opts)
    };
    const ctx = vm.createContext({
        AdBlockEnabled: true,
        isActivelyStrippingAds: false,
        lastAdStrippingEndedTime: 0,
        isServingNeutralMedia: false,
        lastNeutralMediaEndedTime: 0,
        document: { querySelector: () => null },
        postTwitchWorkerMessage: (key, value) => posted.push({ key, value }),
        Date: { now: () => fakeNow }
    });
    vm.runInContext(fnHeal, ctx);

    // 1. Healthy contiguous live playback with large buffer (16s ahead) must NEVER seek (no SourceBuffer.remove storm)
    assert.equal(ctx.healLivePlaybackGap(player, state, false), false, 'Healthy steady-state playback must never seek');
    assert.equal(currentTime, 60.0);

    // 2. Healthy contiguous live playback IMMEDIATELY after ad stripping / neutral media ends must NEVER seek while frames advance
    ctx.lastAdStrippingEndedTime = fakeNow;
    ctx.lastNeutralMediaEndedTime = fakeNow;
    for (let i = 0; i < 6; i++) {
        fakeNow += 500;
        currentTime += 0.5;
        ranges = [[48.0, 76.0 + i * 0.5]];
        assert.equal(ctx.healLivePlaybackGap(player, state, false), false, `Healthy advancing post-ad playback tick ${i} must NEVER seek`);
    }
    assert.equal(currentTime, 63.0);

    // 3. Disjoint live range after NeutralMediaState(false) DOES jump promptly across the gap and clears timer
    fakeNow += 2000;
    ranges = [[200.0, 214.0], [220.0, 226.0]];
    currentTime = 210.0;
    ctx.lastAdStrippingEndedTime = 0;
    ctx.lastNeutralMediaEndedTime = fakeNow - 100;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), true, 'Disjoint live range after NeutralMediaState(false) must jump');
    assert.ok(currentTime >= 220.0 && currentTime <= 226.0);
    assert.equal(ctx.lastNeutralMediaEndedTime, 0, 'lastNeutralMediaEndedTime must clear after disjoint jump');

    // 4. Genuinely frozen playhead at readyState=4 inside a contiguous buffer heals ONLY after >= 1.5s frozen
    fakeNow += 5000;
    ranges = [[300.0, 318.0]];
    currentTime = 305.0;
    video.readyState = 4;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), false, 'Initial observation must not treat playhead as frozen');
    fakeNow += 1000; // 1.0s frozen (< 1.5s)
    assert.equal(ctx.healLivePlaybackGap(player, state, false), false, '1.0s freeze (< 1.5s) must not seek prematurely');
    fakeNow += 700; // 1.7s frozen (>= 1.5s)
    assert.equal(ctx.healLivePlaybackGap(player, state, false), true, 'Genuinely frozen playhead >= 1.5s must heal');
    assert.equal(currentTime, 315.0);

    // 5. Timestamp-desync sanity cap: 6.77-hour disjoint gap (> 3600s) MUST NOT jump hours; triggers clean setSrc recovery instead
    fakeNow += 15000;
    ranges = [[0.0, 12.0], [24372.0, 24380.0]];
    currentTime = 10.0;
    video.readyState = 2;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), true, 'Hour-scale timestamp desync must trigger recovery');
    assert.equal(currentTime, 10.0, 'Must NEVER seek currentTime across a >3600s timestamp desync');
    assert.equal(setSrcCalls.length, 1, 'Hour-scale desync must invoke state.setSrc cleanly');
    assert.deepEqual(JSON.parse(JSON.stringify(setSrcCalls[0])), { isNewMediaPlayerInstance: false, refreshAccessToken: true });
    assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ key: 'TriggeredPlayerReload', value: { isNewMediaPlayerInstance: true } }]);

    // 6. Reverse hour-scale desync (currentTime > latestEnd + 3600) ALSO triggers setSrc recovery instead of seeking
    fakeNow += 15000;
    ranges = [[0.0, 12.0]];
    currentTime = 24380.0;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), true);
    assert.equal(currentTime, 24380.0, 'Must NEVER seek back hours on reverse desync');
    assert.equal(setSrcCalls.length, 2);
});

test('Hardening Fix 1 & 2 (Adversarial Round): readyState>=3 stranded task, throwing TimeRanges, settle expiry, back-to-back midroll, backpressure settle, and SPA channel handoff', () => {
    // 1. doTwitchPlayerTask(isPausePlay=true) must recover stranded playhead even when readyState=3 and single buffer range
    const taskCode = source.slice(source.indexOf('function doTwitchPlayerTask('), source.indexOf('function monitorPlayerBuffering('));
    const strandedVideo = {
        seeking: false, paused: false, readyState: 3, currentTime: 19.0,
        buffered: { length: 1, start: () => 2.0, end: () => 8.0 }
    };
    const taskCtx = vm.createContext({
        AdBlockEnabled: true, document: { querySelector: () => null },
        getPlayerAndState: () => ({
            player: { isPaused: () => false, core: { paused: false }, getHTMLVideoElement: () => strandedVideo, pause() {}, play() {} },
            state: { props: { content: { type: 'live' } }, setSrc() {} }
        }),
        playerBufferState: {}, lastTwitchPlayerReloadTime: 0, postTwitchWorkerMessage: () => {}, Date
    });
    vm.runInContext(taskCode, taskCtx);
    taskCtx.doTwitchPlayerTask(true, false);
    assert.equal(strandedVideo.currentTime, 6.5, 'doTwitchPlayerTask(true, false) must NOT short-circuit when playhead is stranded past latestEnd at readyState=3');

    // 2. Throwing TimeRanges (IndexSizeError) must not crash healLivePlaybackGap or abort adRecovery.reload before player.play()
    const fnHeal = source.slice(source.indexOf('let lastLiveGapHealTime = 0;'), source.indexOf('function hookFetch('));
    let fakeNow = 300000;
    let currentTime = 10.0;
    let ranges = [[0.0, 5.0]];
    const throwingVideo = {
        get currentTime() { return currentTime; },
        set currentTime(v) { currentTime = v; },
        seeking: false, ended: false, paused: false, readyState: 1,
        buffered: { length: 1, start: () => { throw new Error('IndexSizeError'); }, end: () => 5.0 },
        play: () => Promise.resolve()
    };
    const throwingPlayer = {
        core: { paused: false, state: { path: 'https://usher.ttvnw.net/api/v2/channel/hls/testch.m3u8' } },
        isPaused: () => false, getState: () => 'Buffering', getHTMLVideoElement: () => throwingVideo,
        playCalls: 0, play() { this.playCalls++; }
    };
    const liveState = { props: { content: { type: 'live' } } };
    const throwHealCtx = vm.createContext({
        AdBlockEnabled: true, isActivelyStrippingAds: false, lastAdStrippingEndedTime: 0,
        isServingNeutralMedia: false, lastNeutralMediaEndedTime: 0,
        document: { querySelector: () => null }, Date: { now: () => fakeNow }
    });
    vm.runInContext(fnHeal, throwHealCtx);
    assert.equal(throwHealCtx.healLivePlaybackGap(throwingPlayer, liveState, true), false, 'Throwing TimeRanges must return false cleanly');

    const reloadSection = source.slice(
        source.indexOf('const adRecovery = createAdRecoveryController({'),
        source.indexOf('let lastTwitchPlayerReloadTime = 0;')
    );
    const throwReloadCtx = vm.createContext({
        Date, URL, AdBlockEnabled: true, isActivelyStrippingAds: false, isServingNeutralMedia: false,
        neutralMediaChannel: '', playerForMonitoringBuffering: null, document: { querySelector: () => null },
        window: { location: { pathname: '/testch' } }, console: { info() {} },
        getPlayerAndState: () => ({ player: throwingPlayer, state: liveState }),
        postTwitchWorkerMessage: () => {}, createAdRecoveryController: (opts) => opts
    });
    vm.runInContext(`${reloadSection}\nthis._opts = adRecovery;`, throwReloadCtx);
    throwReloadCtx._opts.reload();
    assert.equal(throwingPlayer.playCalls, 1, 'adRecovery.reload must still call player.play() when video.buffered throws');

    // 3. Check 1 tighter >1.0s overshoot recovery (eliminates 1s coasting stall at readyState=3)
    const video = {
        get currentTime() { return currentTime; }, set currentTime(v) { currentTime = v; },
        seeking: false, ended: false, paused: false, readyState: 3,
        buffered: { get length() { return ranges.length; }, start: (i) => ranges[i][0], end: (i) => ranges[i][1] },
        play: () => Promise.resolve()
    };
    const player = { isPaused: () => false, core: { paused: false }, getState: () => 'Playing', getHTMLVideoElement: () => video };
    const ctx = vm.createContext({
        AdBlockEnabled: true, isActivelyStrippingAds: false, lastAdStrippingEndedTime: 0,
        isServingNeutralMedia: false, lastNeutralMediaEndedTime: 0,
        document: { querySelector: () => null }, Date: { now: () => fakeNow }
    });
    vm.runInContext(fnHeal, ctx);
    ranges = [[0.0, 5.0]];
    currentTime = 6.2; // +1.2s ahead of latestEnd at readyState=3
    assert.equal(ctx.healLivePlaybackGap(player, liveState, false), true, 'Must recover >1.0s overshoot without waiting for +2.0s');
    assert.equal(currentTime, 3.0);

    // 4. Healthy advancing playback even 10s after NeutralMediaState(false) MUST NEVER seek (Branch 4 permanently removed)
    fakeNow += 20000;
    ranges = [[48.0, 76.0]];
    currentTime = 60.0;
    video.readyState = 4;
    ctx.lastNeutralMediaEndedTime = fakeNow;
    assert.equal(ctx.healLivePlaybackGap(player, liveState, false), false, 'Healthy advancing playback must NEVER seek');
    assert.equal(currentTime, 60.0);
    fakeNow += 10000;
    ranges = [[60.0, 92.5]];
    currentTime = 84.0;
    assert.equal(ctx.healLivePlaybackGap(player, liveState, false), false, 'Must NEVER hijack normal playback 10s after midroll');
    assert.equal(currentTime, 84.0);

    // 5. SPA channel handoff in hookWindowWorker: NeutralMediaState(true, chB) right after chA still arms adRecovery.noteGap('chB')
    const wStart = source.indexOf('function hookWindowWorker(');
    const wEnd = source.indexOf('function getWasmWorkerJs(', wStart);
    const workerCode = source.slice(wStart, wEnd);
    const notedGaps = [];
    let workerListener = null;
    class FakeBaseWorker {
        constructor() {}
        addEventListener(ev, cb) { if (ev === 'message') workerListener = cb; }
        terminate() {}
    }
    const stubFn = () => {};
    const wCtx = vm.createContext({
        window: { Worker: FakeBaseWorker, location: { href: 'https://www.twitch.tv/cha' }, postMessage() {} },
        URL, Blob: class { constructor(parts) { this.parts = parts; } },
        twitchWorkers: new Set(),
        adRecovery: { noteGap: (ch) => notedGaps.push(ch) },
        highResQualitySwap: { handleSwapRequest() {}, handleRestoreRequest() {} },
        isActivelyStrippingAds: false, adStrippingChannel: '', lastAdStrippingEndedTime: 0,
        isServingNeutralMedia: false, lastNeutralMediaEndedTime: 0, neutralMediaChannel: '',
        cleanResponseHeaders: stubFn, createFallbackMasterPlaylist: stubFn, stripAdSegments: stubFn,
        getStreamUrlForResolution: stubFn, processM3U8: stubFn, fetchBackupPlaylist: stubFn,
        markAdGaps: stubFn, stabilizeSourceBoundary: stubFn, summarizePlaylistTimeline: stubFn,
        recordPlaylistTransition: stubFn, hookWorkerFetch: stubFn, declareOptions: stubFn,
        getAccessToken: stubFn, gqlRequest: stubFn, parseAttributes: stubFn, getWasmWorkerJs: stubFn,
        getServerTimeFromM3u8: stubFn, replaceServerTimeInM3u8: stubFn, playlistHasAdTags: stubFn,
        Date, console: { info() {}, error() {} }
    });
    wCtx.URL = class extends URL {};
    wCtx.URL.createObjectURL = () => 'blob:https://www.twitch.tv/patched';
    vm.runInContext(`${workerCode}\nhookWindowWorker();`, wCtx);
    new wCtx.window.Worker('blob:https://www.twitch.tv/orig');
    workerListener({ data: { key: 'NeutralMediaState', active: true, channel: 'cha' } });
    workerListener({ data: { key: 'NeutralMediaState', active: true, channel: 'chb' } });
    assert.deepEqual(notedGaps, ['cha', 'chb'], 'Switching directly from advertising chA to preroll chB must arm adRecovery for chB');

    // Cross-channel UpdateAdBlockBanner(false, chB) while chA was stripping must not arm lastAdStrippingEndedTime
    workerListener({ data: { key: 'UpdateAdBlockBanner', isStrippingAdSegments: true, channel: 'cha' } });
    workerListener({ data: { key: 'UpdateAdBlockBanner', isStrippingAdSegments: false, channel: 'chb' } });
    assert.equal(wCtx.lastAdStrippingEndedTime, 0, 'Cross-channel banner end must not falsely arm lastAdStrippingEndedTime');
});

test('Bug 9 Fix: adRecovery.tick recovers terminal Error #3000 even when video.readyState >= 2 and never falsely disarms on Error state', () => {
    const s = setup();
    s.controller.noteGap('example');

    // Scenario A: Player hits terminal Error #3000 while readyState is still 4 (HAVE_ENOUGH_DATA) and position had just ticked forward
    Object.assign(s.snapshot, {
        readyState: 4,
        position: 5.5,
        paused: false,
        state: 'Error',
        syntheticMedia: false
    });
    s.time = 10000;
    s.controller.tick();
    assert.deepEqual(s.events, [], 'Terminal Error state with readyState=4 and advanced position must NOT falsely disarm as ad-recovery-playing');
    assert.equal(s.reloads, 0, 'Must still respect initial 15s retry delay');

    // Once backoff delay elapses, Error state with readyState >= 2 MUST trigger reload
    s.time = 15000;
    s.controller.tick();
    assert.equal(s.reloads, 1, 'Terminal Error state must NOT be blocked by readyState >= 2');
    assert.deepEqual(s.events, ['ad-recovery-retry-1']);

    // Scenario B: Paused Error state with readyState = 3 also recovers on next backoff window
    Object.assign(s.snapshot, { readyState: 3, paused: true, state: 'Error' });
    s.time = 45000;
    s.controller.tick();
    assert.equal(s.reloads, 2, 'Paused Error state with readyState=3 must still trigger scheduled retry');
    assert.deepEqual(s.events, ['ad-recovery-retry-1', 'ad-recovery-retry-2']);

    // Scenario C: Non-Error paused buffered state (Idle/Buffering with readyState >= 2) must STILL remain protected
    Object.assign(s.snapshot, { readyState: 4, paused: true, state: 'Buffering' });
    s.time = 120000;
    s.controller.tick();
    assert.equal(s.reloads, 2, 'Non-Error buffered playback with readyState >= 2 must remain protected from reload');

    // Scenario D: Terminal Error state stuck mid-seek (seeking=true, readyState=4) must STILL recover
    Object.assign(s.snapshot, { readyState: 4, paused: false, seeking: true, state: 'Error' });
    s.time = 180000;
    s.controller.tick();
    assert.equal(s.reloads, 3, 'Terminal Error state stuck while seeking=true must still trigger scheduled retry');

    // Scenario E: adRecovery.getSnapshot promotes video.error (MEDIA_ERR_DECODE) to state='Error' even if player.getState() lags
    const reloadSection = source.slice(
        source.indexOf('const adRecovery = createAdRecoveryController({'),
        source.indexOf('let lastTwitchPlayerReloadTime = 0;')
    );
    const snapCtx = vm.createContext({
        document: { querySelector: () => null },
        window: { location: { pathname: '/kaydop' } },
        URL, AdBlockEnabled: true, isActivelyStrippingAds: false, isServingNeutralMedia: false, neutralMediaChannel: '',
        console: { info() {} },
        postTwitchWorkerMessage: () => {},
        createAdRecoveryController: (opts) => opts,
        getPlayerAndState: () => ({
            player: {
                core: { state: { path: 'https://usher.ttvnw.net/api/channel/hls/kaydop.m3u8' } },
                getState: () => 'Playing',
                getHTMLVideoElement: () => ({ currentTime: 12.0, readyState: 4, paused: false, seeking: false, error: { code: 3 } })
            },
            state: { props: { content: { type: 'live' } } }
        })
    });
    vm.runInContext(`${reloadSection}\nthis._opts = adRecovery;`, snapCtx);
    assert.equal(snapCtx._opts.getSnapshot().state, 'Error', 'video.error (MEDIA_ERR_DECODE) must surface as state=Error in adRecovery.getSnapshot()');
});

test('P1 Detached-MSE & Terminal Error #3000 Recovery: Idle/rs=0/buf=0/pos=0 persisting >=5s and Error invoke hardReset (setSrc) while userPaused and live freezes are handled safely', () => {
    const context = vm.createContext({});
    vm.runInContext(fn, context);
    const reloadCalls = [];
    const events = [];
    let time = 0;
    const snapshot = {
        channel: 'kaydop', route: '/kaydop', enabled: true, live: true,
        state: 'Idle', position: 0, readyState: 0, bufferedLength: 0,
        paused: true, userPaused: false, dvr: false, seeking: false, syntheticMedia: false
    };
    const controller = context.createAdRecoveryController({
        now: () => time,
        getSnapshot: () => snapshot,
        reload: (opts) => reloadCalls.push(opts),
        report: (e) => events.push(e)
    });

    // 1. Mid-stream crash into detached MSE after ad event: persists 4.9s (< 5s) -> no reload yet; at 5.0s -> immediate hardReset=true!
    Object.assign(snapshot, { state: 'Playing', position: 42, readyState: 4, bufferedLength: 1, paused: false, syntheticMedia: true });
    controller.noteGap('kaydop');
    time = 500; controller.tick();
    // Corrupt mdat detaches MSE straight to Idle / rs=0 / buf=0 / pos=0
    Object.assign(snapshot, { state: 'Idle', position: 0, readyState: 0, bufferedLength: 0, paused: true, syntheticMedia: false });
    time = 1000; controller.tick();
    assert.equal(reloadCalls.length, 0);
    time = 5999; controller.tick();
    assert.equal(reloadCalls.length, 0, 'Detached MSE < 5s must wait for persistence threshold');
    time = 6000; controller.tick();
    assert.equal(reloadCalls.length, 1, 'Detached MSE persisting >= 5s after prior playback must trigger immediate recovery');
    assert.equal(reloadCalls[0].hardReset, true, 'Detached MSE must request hardReset=true (setSrc)');
    assert.equal(reloadCalls[0].reason, 'detached-mse');

    // 2. If user manually paused (userPaused=true), detached Idle/rs=0 must NEVER reload
    const pausedReloads = [];
    let t2 = 0;
    const pausedSnap = { ...snapshot, userPaused: true };
    const c2 = context.createAdRecoveryController({
        now: () => t2, getSnapshot: () => pausedSnap, reload: (o) => pausedReloads.push(o), report: () => {}
    });
    c2.noteGap('kaydop');
    for (const ts of [1000, 6000, 20000, 40000]) { t2 = ts; c2.tick(); }
    assert.equal(pausedReloads.length, 0, 'userPaused=true must NEVER trigger detached MSE reload');

    // 3. Normal Buffering stall passes hardReset=false, whereas terminal Error passes hardReset=true
    const r3 = [];
    let t3 = 0;
    const snap3 = { ...snapshot, state: 'Buffering', readyState: 1, bufferedLength: 1, position: 10, paused: false };
    const c3 = context.createAdRecoveryController({
        now: () => t3, getSnapshot: () => snap3, reload: (o) => r3.push(o), report: () => {}
    });
    c3.noteGap('kaydop');
    t3 = 15000; c3.tick();
    assert.equal(r3.length, 1);
    assert.equal(r3[0].hardReset, false, 'Normal Buffering retry must stay gentle (hardReset=false)');
    snap3.state = 'Error';
    t3 = 45000; c3.tick();
    assert.equal(r3.length, 2);
    assert.equal(r3[1].hardReset, true, 'Terminal Error retry must pass hardReset=true');

    // 4. Live playback that freezes >= 1.5s resets the 3s disarm timer so a brief blip cannot disarm recovery
    const ev4 = [];
    let t4 = 0;
    const snap4 = { ...snapshot, state: 'Playing', readyState: 4, bufferedLength: 1, position: 10, paused: false };
    const c4 = context.createAdRecoveryController({
        now: () => t4, getSnapshot: () => snap4, reload: () => {}, report: (e) => ev4.push(e)
    });
    c4.noteGap('kaydop');
    t4 = 1000; snap4.position = 11; c4.tick(); // starts liveAdvanceStartAt=1000
    t4 = 2500; snap4.position = 12.5; c4.tick(); // 1.5s elapsed
    // Freeze at 12.5 for 1.6s -> must reset liveAdvanceStartAt!
    t4 = 4100; snap4.position = 12.5; c4.tick();
    assert.deepEqual(ev4, [], 'Freeze >= 1.5s must NOT disarm and must reset 3s window');
    t4 = 5000; snap4.position = 13.4; c4.tick(); // new liveAdvanceStartAt=5000
    t4 = 7500; snap4.position = 15.9; c4.tick(); // 2.5s elapsed (<3s)
    assert.deepEqual(ev4, [], 'Only 2.5s since post-freeze restart must not disarm yet');
    t4 = 8100; snap4.position = 16.5; c4.tick(); // 3.1s elapsed (>=3s)
    assert.deepEqual(ev4, ['ad-recovery-playing'], '>=3s continuous live advancement after freeze disarms cleanly');
});

test('P0 Hybrid >1080p Quality Swap Controller: swaps to clean <=1080p AVC without touching localStorage, restores Auto or manual quality, respects manual override and live adBlockEnabled toggle', () => {
    const swapFn = source.slice(
        source.indexOf('function createHighResQualitySwapController('),
        source.indexOf('const highResQualitySwap =')
    );
    const lsStore = new Map([['video-quality', '{"default":"1440p60"}']]);
    const q1440 = { name: '1440p60', group: 'chunked', width: 2560, height: 1440, framerate: 60, codecs: 'hev1.1.6.L150.90,mp4a.40.2' };
    const q1080 = { name: '1080p60', group: '1080p60', width: 1920, height: 1080, framerate: 60, codecs: 'avc1.64002A,mp4a.40.2' };
    const q720 = { name: '720p60', group: '720p60', width: 1280, height: 720, framerate: 60, codecs: 'avc1.4D4020,mp4a.40.2' };

    function makeSwapHarness({ initialAuto = false, initialQuality = q1440 } = {}) {
        let currentQuality = initialQuality;
        let autoMode = initialAuto;
        let enabled = true;
        let hasCore = true;
        const calls = [];
        const workerMsgs = [];
        const player = {
            get core() { return hasCore ? { state: { path: 'https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8' } } : null; },
            getQualities: () => [q1440, q1080, q720],
            getQuality: () => currentQuality,
            setQuality: (q) => {
                calls.push(['setQuality', q.name]);
                currentQuality = q;
                autoMode = false;
                // Simulate Twitch IVS writing video-quality to localStorage during setQuality
                lsStore.set('video-quality', JSON.stringify({ default: q.name }));
            },
            isAutoQualityMode: () => autoMode,
            setAutoQualityMode: (v) => { calls.push(['setAutoQualityMode', v]); autoMode = Boolean(v); }
        };
        const ctx = vm.createContext({ URL, Date, console: { info() {}, warn() {} } });
        vm.runInContext(swapFn, ctx);
        const controller = ctx.createHighResQualitySwapController({
            getPlayerAndState: () => ({ player, state: { props: { content: { type: 'live' } } } }),
            isEnabled: () => enabled,
            isDvrActive: () => false,
            postWorkerMessage: (key, value) => workerMsgs.push({ key, value }),
            getVideoQualityStorage: () => (lsStore.has('video-quality') ? lsStore.get('video-quality') : null),
            setVideoQualityStorage: (v) => { if (v === null) lsStore.delete('video-quality'); else lsStore.set('video-quality', v); },
            report: () => {}
        });
        return {
            controller, calls, workerMsgs,
            setQualityExternal: (q) => { currentQuality = q; },
            setEnabled: (v) => { enabled = v; },
            setHasCore: (v) => { hasCore = v; },
            getCurrentQuality: () => currentQuality,
            getAutoMode: () => autoMode
        };
    }

    // Case A: Manual 1440p60 -> swaps to 1080p60 AVC clean -> restores 1440p60, localStorage preserved even if IVS mutates it!
    lsStore.set('video-quality', '{"default":"1440p60"}');
    const hA = makeSwapHarness({ initialAuto: false, initialQuality: q1440 });
    assert.equal(hA.controller.handleSwapToClean({ channel: 'kaydop', cleanHint: { variantNames: ['1080p60'] } }), true);
    assert.equal(hA.getCurrentQuality().name, '1080p60');
    assert.equal(lsStore.get('video-quality'), '{"default":"1440p60"}', 'localStorage video-quality must stay untouched even when IVS mutates it');
    assert.equal(hA.controller.handleRestore({ channel: 'kaydop' }), true);
    assert.equal(hA.getCurrentQuality().name, '1440p60');
    assert.deepEqual(hA.calls, [['setQuality', '1080p60'], ['setQuality', '1440p60']]);

    // Case B: Auto mode on 1440p60 -> swaps to 1080p60 -> restores setAutoQualityMode(true)
    const hB = makeSwapHarness({ initialAuto: true, initialQuality: q1440 });
    assert.equal(hB.controller.handleSwapToClean({ channel: 'kaydop' }), true);
    assert.equal(hB.getCurrentQuality().name, '1080p60');
    assert.equal(hB.controller.handleRestore({ channel: 'kaydop' }), true);
    assert.equal(hB.getAutoMode(), true, 'Auto quality mode must be restored via setAutoQualityMode(true)');
    assert.deepEqual(hB.calls, [['setQuality', '1080p60'], ['setAutoQualityMode', true]]);

    // Case C: User manually switches to 720p60 during ad break -> restore MUST respect user override and NOT revert to 1440p60
    const hC = makeSwapHarness({ initialAuto: false, initialQuality: q1440 });
    assert.equal(hC.controller.handleSwapToClean({ channel: 'kaydop' }), true);
    hC.setQualityExternal(q720);
    assert.equal(hC.controller.handleRestore({ channel: 'kaydop' }), false);
    assert.equal(hC.getCurrentQuality().name, '720p60', 'Manual user quality change during swap must never be overwritten');

    // Case D: Live toggle adBlockEnabled=false cancels worker poll and restores original quality immediately
    const hD = makeSwapHarness({ initialAuto: false, initialQuality: q1440 });
    assert.equal(hD.controller.handleSwapToClean({ channel: 'kaydop' }), true);
    hD.setEnabled(false);
    assert.equal(hD.controller.handleRestore({ reason: 'adblock-disabled', allowWhenDisabled: true }), true);
    assert.equal(hD.getCurrentQuality().name, '1440p60', 'Disabling AdBlock must immediately restore saved high-res quality');

    // Case E: Navigation cancels swap and notifies worker CancelHighResPoll
    const hNav = makeSwapHarness({ initialAuto: false, initialQuality: q1440 });
    assert.equal(hNav.controller.handleSwapToClean({ channel: 'kaydop' }), true);
    hNav.controller.handleCancelForNavigation();
    assert.equal(hNav.controller.getState(), null);
    assert.deepEqual(JSON.parse(JSON.stringify(hNav.workerMsgs)), [{ key: 'CancelHighResPoll', value: {} }]);

    // Case F: Destroyed player (player.core === null) fails safely without crashing
    const hE = makeSwapHarness({ initialAuto: false, initialQuality: q1440 });
    hE.setHasCore(false);
    assert.equal(hE.controller.handleSwapToClean({ channel: 'kaydop' }), false);
});

test('P1 IVS Detached-MSE userPaused Distinction: Playing -> Idle/rs=0/buf=0/t=0 with player.isPaused()=true reports userPaused=false, whereas buffered user pause reports userPaused=true', () => {
    const reloadSection = source.slice(
        source.indexOf('const adRecovery = createAdRecoveryController({'),
        source.indexOf('let lastTwitchPlayerReloadTime = 0;')
    );
    const v = { currentTime: 12.0, readyState: 4, paused: false, seeking: false, buffered: { length: 1 }, error: null };
    let pState = 'Playing';
    let pPaused = false;
    const player = {
        core: { get paused() { return pPaused; }, state: { path: 'https://usher.ttvnw.net/api/v2/channel/hls/caedrel.m3u8' } },
        getState: () => pState,
        isPaused: () => pPaused,
        getHTMLVideoElement: () => v
    };
    const ctx = vm.createContext({
        document: { querySelector: () => null },
        window: { location: { pathname: '/caedrel' } },
        URL, Object, AdBlockEnabled: true, isActivelyStrippingAds: false, isServingNeutralMedia: false, neutralMediaChannel: '',
        console: { info() {} },
        postTwitchWorkerMessage: () => {},
        createAdRecoveryController: (opts) => opts,
        getPlayerAndState: () => ({ player, state: { props: { content: { type: 'live' } } } })
    });
    vm.runInContext(`${reloadSection}\nthis._opts = adRecovery;`, ctx);

    // 1. Actively playing live
    assert.equal(ctx._opts.getSnapshot().userPaused, false);

    // 2. Corrupt mdat crashes IVS -> Idle / rs=0 / buf=0 / t=0 AND IVS sets isPaused()=true & core.paused=true
    v.readyState = 0; v.buffered = { length: 0 }; v.currentTime = 0; v.paused = true; pPaused = true; pState = 'Idle';
    assert.equal(ctx._opts.getSnapshot().userPaused, false, 'IVS crash-induced detached Idle/rs=0 must report userPaused=false so adRecovery recovers via setSrc');

    // 3. Real user clicks pause while buffered (readyState=4) -> then even if buffer later clears, userPaused stays true!
    v.readyState = 4; v.buffered = { length: 1 }; v.currentTime = 25; v.paused = true; pPaused = true; pState = 'Idle';
    assert.equal(ctx._opts.getSnapshot().userPaused, true, 'Buffered user pause must report userPaused=true');
    v.readyState = 0; v.buffered = { length: 0 }; v.currentTime = 0;
    assert.equal(ctx._opts.getSnapshot().userPaused, true, 'User pause followed by unload must stay userPaused=true');
});

test('Review Fix: healLivePlaybackGap resets freeze clock across pause/seeking so unpausing never triggers false-freeze seek', () => {
    const healStart = source.indexOf('let lastLiveGapHealTime = 0;');
    const healEnd = source.indexOf('function attachLiveVideoGapListeners(');
    let nowVal = 10000;
    let seeks = 0;
    const video = {
        readyState: 4, paused: false, seeking: false, ended: false,
        _ct: 10.0,
        get currentTime() { return this._ct; },
        set currentTime(val) { seeks++; this._ct = val; },
        buffered: { length: 1, start: () => 0, end: () => 25.0 },
        play: async () => {}
    };
    let playerPaused = false;
    const player = {
        core: { get paused() { return playerPaused; } },
        isPaused: () => playerPaused,
        getState: () => 'Playing',
        getHTMLVideoElement: () => video
    };
    const state = { props: { content: { type: 'live' } } };
    const ctx = vm.createContext({
        Date: { now: () => nowVal }, Number, Math, Boolean, AdBlockEnabled: true,
        isActivelyStrippingAds: false, lastAdStrippingEndedTime: 0, isServingNeutralMedia: false, lastNeutralMediaEndedTime: 0,
        document: { querySelector: () => null }, console: { info() {} }
    });
    vm.runInContext(`${source.slice(healStart, healEnd)}\nthis.healLivePlaybackGap = healLivePlaybackGap;`, ctx);

    assert.equal(ctx.healLivePlaybackGap(player, state, false), false);
    // User pauses for 10 seconds
    playerPaused = true; video.paused = true;
    nowVal = 15000;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), false);
    // User unpauses at t=20000; on first tick before currentTime advances, must NOT falsely trigger Branch 4 freeze seek
    playerPaused = false; video.paused = false;
    nowVal = 20000;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), false, 'First tick after unpause must NOT seek');
    assert.equal(seeks, 0);
    assert.equal(video._ct, 10.0);
});

test('Review Fix: adRecovery normalizes mixed-case channel URLs and clears _userPauseByChannel on Pause->Unpause->Crash race', () => {
    const reloadSection = source.slice(
        source.indexOf('const adRecovery = createAdRecoveryController({'),
        source.indexOf('let lastTwitchPlayerReloadTime = 0;')
    );
    const v = { currentTime: 12.0, readyState: 4, paused: true, seeking: false, buffered: { length: 1 }, error: null };
    let pState = 'Idle';
    let pPaused = true;
    const player = {
        core: { get paused() { return pPaused; }, state: { path: 'https://usher.ttvnw.net/api/v2/channel/hls/Kaydop.m3u8' } },
        getState: () => pState,
        isPaused: () => pPaused,
        getHTMLVideoElement: () => v
    };
    const ctx = vm.createContext({
        document: { querySelector: () => null },
        window: { location: { pathname: '/kaydop' } },
        URL, Object, AdBlockEnabled: true, isActivelyStrippingAds: false, isServingNeutralMedia: false, neutralMediaChannel: '',
        console: { info() {} },
        postTwitchWorkerMessage: () => {},
        createAdRecoveryController: (opts) => opts,
        getPlayerAndState: () => ({ player, state: { props: { content: { type: 'live' } } } })
    });
    vm.runInContext(`${reloadSection}\nthis._opts = adRecovery;`, ctx);

    // 1. Mixed-case Usher URL must report lowercased channel so worker noteGap('kaydop') matches
    const snapPaused = ctx._opts.getSnapshot();
    assert.equal(snapPaused.channel, 'kaydop');
    assert.equal(snapPaused.userPaused, true);

    // 2. User clicks Play -> rawPaused=false while still rebuffering (readyState=1), then MSE immediately crashes into detached Idle/rs=0/rawPaused=true
    v.readyState = 1; v.paused = false; pPaused = false; pState = 'Buffering';
    assert.equal(ctx._opts.getSnapshot().userPaused, false);
    v.readyState = 0; v.buffered = { length: 0 }; v.currentTime = 0; v.paused = true; pPaused = true; pState = 'Idle';
    assert.equal(ctx._opts.getSnapshot().userPaused, false, 'Unpausing before readyState>=2 followed by detached crash must allow recovery');

    // 3. createAdRecoveryController itself matches mixed-case channel inputs cleanly
    const ctrlCtx = vm.createContext({});
    vm.runInContext(fn, ctrlCtx);
    const ctrlEvents = [];
    let t = 0;
    const snapCtrl = {
        channel: 'Kaydop', route: '/kaydop', enabled: true, live: true,
        state: 'Error', position: 0, readyState: 0, bufferedLength: 0, paused: true, userPaused: false, dvr: false, seeking: false, syntheticMedia: false
    };
    const ctrl = ctrlCtx.createAdRecoveryController({
        now: () => t, getSnapshot: () => snapCtrl, reload: () => {}, report: (e) => ctrlEvents.push(e)
    });
    ctrl.noteGap('kaydop');
    t = 15000;
    ctrl.tick();
    assert.deepEqual(ctrlEvents, ['ad-recovery-retry-1'], 'Mixed-case snapshot channel must match lowercase noteGap channel');
});

test('Review Fix: HighResQualitySwapController respects cleanHint.maxHeight, cancels worker poll on early decline, syncs SPA/VOD navigation, and restores unsettled wasAuto on disable', async () => {
    const swapFn = source.slice(
        source.indexOf('function createHighResQualitySwapController('),
        source.indexOf('const highResQualitySwap =')
    );
    const q1440 = { name: '1440p60', group: 'chunked', height: 1440, framerate: 60, bitrate: 10000000, codecs: 'hev1.1.6.L120.90' };
    const q1080Auth = { name: '1080p60', group: '1080p60', height: 1080, framerate: 60, bitrate: 6500000, codecs: 'avc1.64002A' };
    const q720Anon = { name: '720p60', group: '720p60', height: 720, framerate: 60, bitrate: 3500000, codecs: 'avc1.640020' };

    const lsStore = new Map([['video-quality', '{"default":"1440p60"}']]);
    let curQ = q1440;
    let autoMode = true;
    let contentType = 'live';
    let pathCh = 'kaydop';
    let hasCore = true;
    let enabled = true;
    let settleSync = true;
    const workerMsgs = [];
    const player = {
        get core() { return hasCore ? { state: { path: `https://usher.ttvnw.net/api/v2/channel/hls/${pathCh}.m3u8` } } : null; },
        getQuality: () => curQ,
        getQualities: () => [q1440, q1080Auth, q720Anon],
        isAutoQualityMode: () => autoMode,
        setQuality: (q) => {
            autoMode = false;
            if (settleSync) curQ = q;
            // Simulate async React microtask mutating localStorage['video-quality']
            Promise.resolve().then(() => lsStore.set('video-quality', JSON.stringify({ default: q.name })));
        },
        setAutoQualityMode: (v) => { autoMode = Boolean(v); }
    };
    const ctx = vm.createContext({ URL, Set, Array, Object, Number, String, Boolean, Date, Math, Promise, console: { info() {} } });
    vm.runInContext(`${swapFn}\nthis.create = createHighResQualitySwapController;`, ctx);
    const ctrl = ctx.create({
        getPlayerAndState: () => ({ player, state: { props: { content: { type: contentType } } } }),
        isEnabled: () => enabled,
        isDvrActive: () => false,
        postWorkerMessage: (key, value) => workerMsgs.push({ key, value }),
        getVideoQualityStorage: () => lsStore.has('video-quality') ? lsStore.get('video-quality') : null,
        setVideoQualityStorage: (v) => { if (v === null) lsStore.delete('video-quality'); else lsStore.set('video-quality', v); },
        report: () => {}
    });

    // 1. Respects cleanHint.maxHeight=720 even when opaque stableId doesn't match name/group (avoids auth 1080p60!)
    assert.equal(ctrl.handleSwapToClean({ channel: 'kaydop', cleanHint: { maxHeight: 720, variantNames: ['opaque-720-id'] } }), true);
    assert.equal(curQ.name, '720p60', 'Must not swap into auth 1080p60 when clean anonymous master maxHeight is 720');
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(lsStore.get('video-quality'), '{"default":"1440p60"}', 'Async microtask localStorage mutation must be reverted');

    // 2. syncNavigation cancels worker poll when navigating from live to VOD or another channel even when paused
    contentType = 'vod';
    ctrl.syncNavigation(false);
    assert.equal(ctrl.getState(), null);
    assert.equal(workerMsgs[workerMsgs.length - 1].key, 'CancelHighResPoll');

    // 3. Early decline when !player.core cancels worker poll immediately
    contentType = 'live';
    hasCore = false;
    workerMsgs.length = 0;
    assert.equal(ctrl.handleSwapToClean({ channel: 'kaydop' }), false);
    assert.equal(workerMsgs[0].key, 'CancelHighResPoll', 'Early decline must stop leaked worker poll');

    // 4. Disabling AdBlock before async setQuality settles still restores Auto mode (wasAuto=true)
    hasCore = true; curQ = q1440; autoMode = true; settleSync = false;
    assert.equal(ctrl.handleSwapToClean({ channel: 'kaydop' }), true);
    assert.equal(autoMode, false);
    assert.equal(curQ.name, '1440p60');
    enabled = false;
    assert.equal(ctrl.handleRestore({ reason: 'adblock-disabled', allowWhenDisabled: true }), true);
    assert.equal(autoMode, true, 'Unsettled wasAuto swap must still restore Auto mode on AdBlock disable');

    // 5. Same-name renditions (e.g. 1080p60 HEVC vs 1080p60 AVC, or merged 1440p with IVS-NAME 1080p60) swap & restore exact codec/height via qualityFingerprint
    const q1080Hevc = { name: '1080p60', group: 'chunked', height: 1080, framerate: 60, bitrate: 8000000, codecs: 'hev1.1.6.L120.90,mp4a.40.2' };
    const q1080Avc = { name: '1080p60', group: '1080p60', height: 1080, framerate: 60, bitrate: 6500000, codecs: 'avc1.64002A,mp4a.40.2' };
    let sameNameQ = q1080Hevc;
    const sameNameCtrl = ctx.create({
        getPlayerAndState: () => ({
            player: {
                core: { state: { path: 'https://usher.ttvnw.net/api/v2/channel/hls/kaydop.m3u8' } },
                getQuality: () => sameNameQ,
                getQualities: () => [q1080Hevc, q1080Avc, q720Anon],
                isAutoQualityMode: () => false,
                setQuality: (q) => { sameNameQ = q; }
            },
            state: { props: { content: { type: 'live' } } }
        }),
        isEnabled: () => true, isDvrActive: () => false, postWorkerMessage: () => {},
        getVideoQualityStorage: () => null, setVideoQualityStorage: () => {}, report: () => {}
    });
    assert.equal(sameNameCtrl.handleSwapToClean({ channel: 'kaydop' }), true, 'Same-name HEVC -> AVC swap must NOT be declined');
    assert.equal(sameNameQ.codecs, q1080Avc.codecs, 'Must switch to clean AVC rendition');
    assert.equal(sameNameCtrl.handleRestore({ channel: 'kaydop' }), true, 'Same-name restore must match exact HEVC rendition');
    assert.equal(sameNameQ.codecs, q1080Hevc.codecs, 'Must restore exact HEVC rendition rather than staying on AVC');
});

test('Gotaga Cold-Start 1440p60 Preroll Race: defers SwapToCleanQuality while player/qualities initialize, swaps unsettled quality without declining, guards READY reset, and restores accurately', async () => {
    const swapFn = source.slice(
        source.indexOf('function createHighResQualitySwapController('),
        source.indexOf('const highResQualitySwap =')
    );
    const q1440 = { name: '1440p60', group: '1440p60', height: 1440, framerate: 60, bitrate: 12000000, codecs: 'hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2' };
    const q1080 = { name: '1080p60', group: '1080p60', height: 1080, framerate: 60, bitrate: 8042999, codecs: 'avc1.4D401F,mp4a.40.2' };
    const q720 = { name: '720p60', group: '720p60', height: 720, framerate: 60, bitrate: 3422999, codecs: 'avc1.4D401F,mp4a.40.2' };
    const unsettledEmptyQ = { name: '', group: '', codecs: '', bitrate: 0, width: 0, height: 0, framerate: 0 };

    const lsStore = new Map([['video-quality', '{"default":"1440p60"}']]);
    let mounted = false;
    let statePath = '';
    let qualities = [];
    let curQ = unsettledEmptyQ;
    let autoMode = true; // Before setInitialPlaybackSettings settles, IVS defaults autoMode=true even if storage has 1440p60
    const workerMsgs = [];
    const swappedChannels = [];
    const setQualityLog = [];

    const player = {
        get core() { return { state: { path: statePath } }; },
        getQuality: () => curQ,
        getQualities: () => qualities,
        isAutoQualityMode: () => autoMode,
        setQuality: (q) => {
            setQualityLog.push(q.name);
            autoMode = false;
            curQ = q;
            lsStore.set('video-quality', JSON.stringify({ default: q.name }));
        },
        setAutoQualityMode: (v) => {
            autoMode = Boolean(v);
        }
    };

    const ctx = vm.createContext({
        URL, Set, Array, Object, Number, String, Boolean, Date, Math, JSON, Promise,
        setTimeout, clearTimeout,
        window: { location: { pathname: '/gotaga' } },
        console: { info() {}, warn() {} }
    });
    vm.runInContext(`${swapFn}\nthis.create = createHighResQualitySwapController;`, ctx);

    const ctrl = ctx.create({
        getPlayerAndState: () => (mounted ? { player, state: { props: { content: { type: 'live' } } } } : null),
        isEnabled: () => true,
        isDvrActive: () => false,
        postWorkerMessage: (key, value) => workerMsgs.push({ key, value }),
        getVideoQualityStorage: () => (lsStore.has('video-quality') ? lsStore.get('video-quality') : null),
        setVideoQualityStorage: (v) => { if (v === null) lsStore.delete('video-quality'); else lsStore.set('video-quality', v); },
        onSwapped: (ch) => swappedChannels.push(ch),
        report: () => {}
    });

    // 1. Worker emits SwapToCleanQuality on first 1440p60.m3u8 fetch BEFORE React player node finishes mounting
    assert.equal(ctrl.handleSwapToClean({
        channel: 'gotaga',
        cleanHint: { maxHeight: 1080, variantNames: ['1080p60', '720p60'] }
    }), false);
    assert.equal(workerMsgs.length, 0, 'Cold-start unmounted player must defer swap instead of emitting CancelHighResPoll or HighResSwapDeclined');

    // 2. Player mounts in pre-READY nf() state: path="", qualities=[], curQ={ name: "", height: 0 }
    mounted = true;
    await new Promise(r => setTimeout(r, 80));
    assert.equal(workerMsgs.length, 0, 'Pre-READY empty path/qualities must NOT decline or cancel worker high-res poll');

    // 3. Path is set, qualities STILL empty [] -> still deferred without permanent decline
    statePath = 'https://usher.ttvnw.net/api/v2/channel/hls/gotaga.m3u8';
    await new Promise(r => setTimeout(r, 80));
    assert.equal(workerMsgs.length, 0, 'Empty qualities[] during master load must NEVER emit permanent HighResSwapDeclined');

    // 4. Master finishes parsing -> qualities populate while curQ is STILL unsettled { name: "", height: 0 }!
    qualities = [q1440, q1080, q720];
    await new Promise(r => setTimeout(r, 90));
    assert.equal(curQ.name, '1080p60', 'Deferred swap must immediately switch to clean 1080p60 AVC as soon as qualities populate');
    assert.deepEqual(swappedChannels, ['gotaga'], 'Deferred cold-start swap must invoke onSwapped callback');
    assert.equal(workerMsgs.length, 0, 'Successful deferred swap must not emit decline/cancel messages');
    assert.equal(lsStore.get('video-quality'), '{"default":"1440p60"}', 'localStorage video-quality must remain 1440p60');

    // 5. Simulate Twitch playerState.setInitialPlaybackSettings transiently flipping curQ back to 1440p60 right on READY
    curQ = q1440;
    ctrl.syncNavigation(false);
    assert.equal(curQ.name, '1080p60', 'Cold-start guard must re-assert clean 1080p60 if READY resets quality back to preroll 1440p60');
    assert.equal(lsStore.get('video-quality'), '{"default":"1440p60"}');

    // 6. Preroll finishes in background -> handleRestore restores manual 1440p60 (inferred from video-quality storage!)
    assert.equal(ctrl.handleRestore({ channel: 'gotaga', reason: 'ad-break-ended' }), true);
    assert.equal(curQ.name, '1440p60', 'Must restore manual 1440p60 after cold-start unsettled swap');

    // 7. Navigating away while a cold-start pendingSwap is queued cancels timer and notifies worker CancelHighResPoll
    mounted = false;
    statePath = '';
    qualities = [];
    curQ = unsettledEmptyQ;
    workerMsgs.length = 0;
    ctrl.handleSwapToClean({ channel: 'gotaga', cleanHint: { maxHeight: 1080, variantNames: ['1080p60'] } });
    ctrl.handleCancelForNavigation();
    assert.equal(workerMsgs.length, 1);
    assert.equal(workerMsgs[0].key, 'CancelHighResPoll', 'Navigation while pendingSwap is queued must cancel worker poll');
});

test('Post-swap stuck-seeking disjoint MSE recovery jumps immediately without touching normal user seeks', () => {
    const fnHeal = source.slice(source.indexOf('let lastLiveGapHealTime = 0;'), source.indexOf('function hookFetch('));
    let fakeNow = 50000;
    const video = {
        currentTime: 672.01,
        readyState: 1,
        paused: false,
        seeking: true,
        ended: false,
        buffered: {
            length: 2,
            start: (i) => (i === 0 ? 672.01 : 673.07),
            end: (i) => (i === 0 ? 672.12 : 674.14)
        },
        play: () => Promise.resolve()
    };
    const player = {
        core: { paused: false },
        isPaused: () => false,
        getState: () => 'Buffering',
        getHTMLVideoElement: () => video
    };
    const state = { props: { content: { type: 'live' } } };

    const ctx = vm.createContext({
        Date: { now: () => fakeNow },
        Math,
        Number,
        Boolean,
        AdBlockEnabled: true,
        isActivelyStrippingAds: false,
        isServingNeutralMedia: false,
        document: { querySelector: () => null }
    });
    vm.runInContext(fnHeal, ctx);

    // 1. Without a recent quality swap, video.seeking=true MUST still block healing (preserves user seek)
    assert.equal(ctx.healLivePlaybackGap(player, state, true), false, 'Normal user seeking must never be hijacked');
    assert.equal(video.currentTime, 672.01);

    // 2. Right after an automated 1440p60<->1080p60 quality swap, stuck seeking on dead [672.01, 672.12] jumps into [673.07, 674.14]
    ctx.noteQualitySwapTransition(fakeNow - 700);
    assert.equal(ctx.healLivePlaybackGap(player, state, true), true, 'Post-swap stuck seeking on dead subrange must jump immediately');
    assert.equal(Number(video.currentTime.toFixed(2)), 673.17);
});

test('Startup tiny neutral buffer (0.53s at t=0, paused=true) does not trigger premature flush jump', () => {
    const fnHeal = source.slice(source.indexOf('let lastLiveGapHealTime = 0;'), source.indexOf('function hookFetch('));
    let fakeNow = 20000;
    const video = {
        currentTime: 0,
        readyState: 1,
        paused: true,
        seeking: false,
        ended: false,
        buffered: {
            length: 1,
            start: () => 6.0,
            end: () => 6.53
        },
        play: () => Promise.resolve()
    };
    const player = {
        core: { paused: false },
        isPaused: () => false,
        getState: () => 'Buffering',
        getHTMLVideoElement: () => video
    };
    const state = { props: { content: { type: 'live' } } };

    const ctx = vm.createContext({
        Date: { now: () => fakeNow },
        Math,
        Number,
        Boolean,
        AdBlockEnabled: true,
        isActivelyStrippingAds: false,
        isServingNeutralMedia: true,
        document: { querySelector: () => null }
    });
    vm.runInContext(fnHeal, ctx);

    assert.equal(ctx.healLivePlaybackGap(player, state, true), false, 'Must hold off on tiny 0.53s startup neutral buffer');
    assert.equal(video.currentTime, 0);

    // Once buffer reaches >= 1.5s, jump proceeds cleanly
    video.buffered.end = () => 8.0;
    assert.equal(ctx.healLivePlaybackGap(player, state, true), true, 'Must jump cleanly once >=1.5s is buffered');
    assert.equal(Number(video.currentTime.toFixed(2)), 6.1);
});

test('createSeamlessSwapOverlayShield hides Twitch spinner during quality swap and cleans up on playing or safety timeout', () => {
    const shieldCode = source.slice(
        source.indexOf('function createSeamlessSwapOverlayShield()'),
        source.indexOf('const seamlessSwapShield =')
    );
    const classes = new Set();
    const styles = new Map();
    const scheduled = [];

    const ctx = vm.createContext({
        Number,
        Math,
        setTimeout: (fn, ms) => {
            const entry = { fn, ms, cleared: false };
            scheduled.push(entry);
            return entry;
        },
        clearTimeout: (entry) => { if (entry) entry.cleared = true; },
        document: {
            head: {
                appendChild: (el) => { styles.set(el.id, el); }
            },
            documentElement: {
                classList: {
                    add: (c) => classes.add(c),
                    remove: (c) => classes.delete(c)
                }
            },
            getElementById: (id) => styles.get(id) || null,
            createElement: (tag) => ({ tagName: tag.toUpperCase(), id: '', textContent: '' })
        }
    });
    vm.runInContext(`${shieldCode}\nthis.shield = createSeamlessSwapOverlayShield();`, ctx);

    ctx.shield.activate(2200);
    assert.equal(ctx.shield.isActive(), true);
    assert.equal(classes.has('tw-ab-seamless-swap'), true);
    assert.ok(styles.has('twitch-adblocker-seamless-swap-style'));
    assert.ok(styles.get('twitch-adblocker-seamless-swap-style').textContent.includes('.tw-loading-spinner'));

    // Video resumes playing -> schedules 250ms settle deactivation
    ctx.shield.notifyPlaying();
    const settleTimer = scheduled.find(t => t.ms === 250 && !t.cleared);
    assert.ok(settleTimer, 'notifyPlaying must schedule short settle cleanup');
    settleTimer.fn();
    assert.equal(ctx.shield.isActive(), false);
    assert.equal(classes.has('tw-ab-seamless-swap'), false);

    // Re-activate without playing -> safety timeout deactivates automatically
    ctx.shield.activate(2200);
    assert.equal(ctx.shield.isActive(), true);
    const safetyTimer = scheduled.at(-1);
    assert.equal(safetyTimer.ms, 2200);
    safetyTimer.fn();
    assert.equal(ctx.shield.isActive(), false);
    assert.equal(classes.has('tw-ab-seamless-swap'), false);
});
