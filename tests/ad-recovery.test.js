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

    // Real live media finally advances past 12.0s -> NOW disarm cleanly
    Object.assign(s.snapshot, { readyState: 4, position: 14, paused: false, state: 'Playing', syntheticMedia: false });
    s.time = 17000;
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

    // Live resumes on a reset timeline starting at 1.0s (< 125s baseline) and advances to 3.0s -> disarms cleanly
    Object.assign(s.snapshot, { readyState: 4, position: 1.0, paused: false, state: 'Playing', syntheticMedia: false });
    s.time = 31000;
    s.controller.tick();
    assert.deepEqual(s.events, ['ad-recovery-retry-1'], 'First tick at reset timeline updates baseline without disarming yet');

    s.snapshot.position = 3.0;
    s.time = 33000;
    s.controller.tick();
    assert.deepEqual(s.events, ['ad-recovery-retry-1', 'ad-recovery-playing'], 'Advancing playback on reset timeline must disarm cleanly');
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

test('Hardening Fix 2: healLivePlaybackGap jumps past stale 14s contiguous looped cachedMedia buffer once midroll/neutral media ends', () => {
    const fnHeal = source.slice(source.indexOf('let lastLiveGapHealTime = 0;'), source.indexOf('function hookFetch('));
    let fakeNow = 200000;
    let currentTime = 60.0;
    let ranges = [[48.0, 76.0]]; // 16s ahead of currentTime (14s looped cachedMedia + 2s fresh live)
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
        getHTMLVideoElement: () => video
    };
    const state = { props: { content: { type: 'live' } } };
    const ctx = vm.createContext({
        AdBlockEnabled: true,
        isActivelyStrippingAds: false,
        lastAdStrippingEndedTime: 0,
        isServingNeutralMedia: false,
        lastNeutralMediaEndedTime: 0,
        document: { querySelector: () => null },
        Date: { now: () => fakeNow }
    });
    vm.runInContext(fnHeal, ctx);

    // 1. Normal steady-state live playback (no recent ad) must NEVER jump even with large contiguous buffer
    assert.equal(ctx.healLivePlaybackGap(player, state, false), false, 'Steady-state playback must never jump');
    assert.equal(currentTime, 60.0);

    // 2. While stripping is still active, must NOT jump
    ctx.isActivelyStrippingAds = true;
    ctx.lastAdStrippingEndedTime = fakeNow - 500;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), false, 'Active ad stripping must not jump');
    assert.equal(currentTime, 60.0);

    // 3. Immediately (<1000ms) after stripping ends while neutral media is still active, waits briefly for real live segment
    ctx.isActivelyStrippingAds = false;
    ctx.isServingNeutralMedia = true;
    ctx.lastAdStrippingEndedTime = fakeNow - 200;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), false, 'Should wait briefly (<1000ms) while neutral media is still active');
    assert.equal(currentTime, 60.0);

    // 4. NeutralMediaState(false) fires -> immediately jumps past 14s stale loop to fresh live edge (76 - 2 = 74)
    ctx.isServingNeutralMedia = false;
    ctx.lastNeutralMediaEndedTime = fakeNow;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), true, 'Must jump promptly once NeutralMediaState(false) fires');
    assert.equal(currentTime, 74.0, 'Must land 2.0s behind fresh live edge (74.0), skipping 14s of stale loop');

    // 5. No double-jump within 15s cooldown for normal <=7.5s buffer growth
    fakeNow += 3000;
    ranges = [[48.0, 82.0]];
    currentTime = 75.5;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), false, 'Must not double-jump for normal <=7.5s buffer growth');
    assert.equal(currentTime, 75.5);

    // 5b. One final settle jump IS allowed if live edge burst-appends >7.5s ahead right after the first catch-up, then timers clear
    fakeNow += 2000;
    ranges = [[48.0, 90.0]];
    currentTime = 77.5; // 12.5s behind live edge
    assert.equal(ctx.healLivePlaybackGap(player, state, false), true, 'Must perform single settle jump when live edge bursts >7.5s ahead');
    assert.equal(currentTime, 88.0, 'Settle jump must land 2.0s before live edge (88.0)');
    assert.equal(ctx.lastAdStrippingEndedTime, 0, 'Settle jump must clear lastAdStrippingEndedTime');
    assert.equal(ctx.lastNeutralMediaEndedTime, 0, 'Settle jump must clear lastNeutralMediaEndedTime');
    fakeNow += 2000;
    ranges = [[48.0, 102.0]];
    currentTime = 89.5;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), false, 'No third jump may happen once settle jump cleared ad-end timers');

    // 6. Next midroll (>15s later): IVS backpressure case (stripping ended >= 1000ms ago, neutralActive still true because IVS hasn't fetched live yet)
    fakeNow += 20000;
    ranges = [[100.0, 124.0]];
    currentTime = 110.0;
    ctx.isActivelyStrippingAds = false;
    ctx.isServingNeutralMedia = true;
    ctx.lastAdStrippingEndedTime = fakeNow - 1100;
    ctx.lastNeutralMediaEndedTime = 0;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), true, 'Must break IVS 14s buffer-full backpressure 1s after ad stripping ends');
    assert.equal(currentTime, 122.0, 'Must jump to 122.0 so IVS immediately fetches fresh live segments');

    // 7. Small post-ad buffer (<= 4.0s ahead) must NOT trigger unnecessary seek
    fakeNow += 20000;
    ranges = [[200.0, 213.5]];
    currentTime = 210.0;
    ctx.isServingNeutralMedia = false;
    ctx.lastNeutralMediaEndedTime = fakeNow;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), false, 'Normal <=4.0s buffer must not seek');
    assert.equal(currentTime, 210.0);

    // 8. Disjoint live range after NeutralMediaState(false) (only lastNeutralMediaEndedTime set) jumps immediately and clears timer
    fakeNow += 2000;
    ranges = [[200.0, 214.0], [220.0, 226.0]];
    currentTime = 210.0;
    ctx.lastAdStrippingEndedTime = 0;
    ctx.lastNeutralMediaEndedTime = fakeNow - 100;
    assert.equal(ctx.healLivePlaybackGap(player, state, false), true, 'Disjoint live range after NeutralMediaState(false) must jump');
    assert.ok(currentTime >= 220.0 && currentTime <= 226.0);
    assert.equal(ctx.lastNeutralMediaEndedTime, 0, 'lastNeutralMediaEndedTime must clear after disjoint jump');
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

    // 4. Late normal pause/resume 10s after midroll Jump #1 must NOT hijack playback (settle window expires after 6s)
    fakeNow += 20000;
    ranges = [[48.0, 76.0]];
    currentTime = 60.0;
    video.readyState = 4;
    ctx.lastNeutralMediaEndedTime = fakeNow;
    assert.equal(ctx.healLivePlaybackGap(player, liveState, false), true, 'Midroll 1 Jump #1 fires');
    assert.equal(currentTime, 74.0);
    fakeNow += 10000; // 10s later (> 6s settle window): user paused & resumed -> 8.5s normal buffer
    ranges = [[60.0, 92.5]];
    currentTime = 84.0;
    assert.equal(ctx.healLivePlaybackGap(player, liveState, false), false, 'Must NOT hijack normal playback 10s after midroll recovery');
    assert.equal(currentTime, 84.0);
    assert.equal(ctx.lastNeutralMediaEndedTime, 0, 'Expired settle window must clear stale neutral-end timer');

    // 5. Back-to-back midroll 10s later with 6.0s lag MUST still jump promptly
    fakeNow += 20000;
    ranges = [[100.0, 126.0]];
    currentTime = 110.0;
    ctx.lastNeutralMediaEndedTime = fakeNow;
    assert.equal(ctx.healLivePlaybackGap(player, liveState, false), true);
    fakeNow += 5000;
    ctx.isActivelyStrippingAds = true;
    ctx.healLivePlaybackGap(player, liveState, false);
    fakeNow += 5000;
    ctx.isActivelyStrippingAds = false;
    ctx.lastAdStrippingEndedTime = fakeNow;
    ctx.lastNeutralMediaEndedTime = fakeNow;
    ranges = [[120.0, 146.0]];
    currentTime = 140.0; // 6.0s lag (between 4.0 and 7.5)
    assert.equal(ctx.healLivePlaybackGap(player, liveState, false), true, 'Back-to-back midroll within 15s must still jump at 6.0s lag');
    assert.equal(currentTime, 144.0);

    // 6. Backpressure Jump #1 while neutralActive=true followed by NeutralMediaState(false) with 6.5s lag triggers 5.0s settle jump
    fakeNow += 20000;
    ranges = [[200.0, 224.0]];
    currentTime = 210.0;
    ctx.isServingNeutralMedia = true;
    ctx.lastAdStrippingEndedTime = fakeNow - 1100;
    ctx.lastNeutralMediaEndedTime = 0;
    assert.equal(ctx.healLivePlaybackGap(player, liveState, false), true, 'Backpressure Jump #1 fires while neutralActive=true');
    assert.equal(currentTime, 222.0);
    fakeNow += 2000;
    ctx.isServingNeutralMedia = false;
    ctx.lastNeutralMediaEndedTime = fakeNow;
    ranges = [[200.0, 229.5]];
    currentTime = 223.0; // 6.5s lag (> 5.0s post-neutral settle threshold)
    assert.equal(ctx.healLivePlaybackGap(player, liveState, false), true, 'Post-backpressure settle jump must trigger once real live arrives >5.0s ahead');
    assert.equal(currentTime, 227.5);
    assert.equal(ctx.lastNeutralMediaEndedTime, 0);

    // 7. SPA channel handoff in hookWindowWorker: NeutralMediaState(true, chB) right after chA still arms adRecovery.noteGap('chB')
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
        isActivelyStrippingAds: false, adStrippingChannel: '', lastAdStrippingEndedTime: 0,
        isServingNeutralMedia: false, lastNeutralMediaEndedTime: 0, neutralMediaChannel: '',
        resetPostAdContiguousHealState: () => {},
        cleanResponseHeaders: stubFn, createFallbackMasterPlaylist: stubFn, stripAdSegments: stubFn,
        getStreamUrlForResolution: stubFn, processM3U8: stubFn, fetchBackupPlaylist: stubFn,
        markAdGaps: stubFn, stabilizeSourceBoundary: stubFn, summarizePlaylistTimeline: stubFn,
        recordPlaylistTransition: stubFn, hookWorkerFetch: stubFn, declareOptions: stubFn,
        getAccessToken: stubFn, gqlRequest: stubFn, parseAttributes: stubFn, getWasmWorkerJs: stubFn,
        getServerTimeFromM3u8: stubFn, replaceServerTimeInM3u8: stubFn,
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
