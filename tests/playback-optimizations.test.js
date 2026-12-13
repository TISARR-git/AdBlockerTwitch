const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../scripts/twitch-interceptor.js'), 'utf8');

// --- Test Suite 1: Buffering Watchdog Optimizations ---
test('Buffering Watchdog: does not trigger when playback position advances even with low buffer', () => {
    const fnMonitor = source.slice(source.indexOf('function monitorPlayerBuffering('), source.indexOf('function hookFetch('));
    const taskCalls = [];
    let currentPosition = 10.0;
    const player = {
        core: { state: { position: currentPosition, bufferedPosition: 10.05, path: 'https://usher.ttvnw.net/live/streamer.m3u8' } },
        getState: () => 'Playing',
        isPaused: () => false,
        getHTMLVideoElement: () => ({ ended: false }),
        getBufferDuration: () => 0.05 // Very low buffer (< 0.1s), but video position advances!
    };
    const state = { props: { content: { type: 'live' } } };
    const context = vm.createContext({
        adRecovery: { tick: () => {} },
        window: { location: { pathname: '/streamer' } },
        playerForMonitoringBuffering: { player, state },
        playerBufferState: { lastFixTime: 0, numSame: 0 },
        isActivelyStrippingAds: false,
        PlayerBufferingMinRepeatDelay: 8000,
        PlayerBufferingPrerollCheckEnabled: false,
        PlayerBufferingPrerollCheckOffset: 5,
        PlayerBufferingDangerZone: 0.1,
        PlayerBufferingSameStateCount: 6,
        PlayerBufferingDoPlayerReload: false,
        PlayerBufferingDelay: 600,
        doTwitchPlayerTask: (...args) => taskCalls.push(args),
        getPlayerAndState: () => ({ player, state }),
        setTimeout: () => {},
        URL,
        Date
    });

    vm.runInContext(fnMonitor, context);

    // Simulate 10 ticks where position advances each tick
    for (let i = 0; i < 10; i++) {
        currentPosition += 0.6;
        player.core.state.position = currentPosition;
        player.core.state.bufferedPosition = currentPosition + 0.05;
        context.monitorPlayerBuffering();
        assert.equal(context.playerBufferState.numSame, 0, `numSame must be 0 on tick ${i}`);
    }

    assert.equal(taskCalls.length, 0, 'doTwitchPlayerTask must never be called while position advances');
});

test('Buffering Watchdog: triggers only when position is frozen for 6 cycles with exhausted buffer', () => {
    const fnMonitor = source.slice(source.indexOf('function monitorPlayerBuffering('), source.indexOf('function hookFetch('));
    const taskCalls = [];
    const fixedPosition = 50.0;
    let bufferDur = 0.05;
    const player = {
        core: { state: { position: fixedPosition, bufferedPosition: 50.05, path: 'https://usher.ttvnw.net/live/streamer.m3u8' } },
        getState: () => 'Playing',
        isPaused: () => false,
        getHTMLVideoElement: () => ({ ended: false }),
        getBufferDuration: () => bufferDur
    };
    const state = { props: { content: { type: 'live' } } };
    const context = vm.createContext({
        adRecovery: { tick: () => {} },
        window: { location: { pathname: '/streamer' } },
        playerForMonitoringBuffering: { player, state },
        playerBufferState: { lastFixTime: 0, numSame: 0 },
        isActivelyStrippingAds: false,
        PlayerBufferingMinRepeatDelay: 8000,
        PlayerBufferingPrerollCheckEnabled: false,
        PlayerBufferingPrerollCheckOffset: 5,
        PlayerBufferingDangerZone: 0.1,
        PlayerBufferingSameStateCount: 6,
        PlayerBufferingDoPlayerReload: false,
        PlayerBufferingDelay: 600,
        doTwitchPlayerTask: (...args) => taskCalls.push(args),
        getPlayerAndState: () => ({ player, state }),
        setTimeout: () => {},
        URL,
        Date
    });

    vm.runInContext(fnMonitor, context);

    // Tick 0: initial position recording
    context.monitorPlayerBuffering();
    assert.equal(taskCalls.length, 0);
    assert.equal(context.playerBufferState.numSame, 0);

    // Ticks 1 to 5: frozen position, buffer <= 0.1s
    for (let tick = 1; tick <= 5; tick++) {
        context.monitorPlayerBuffering();
        assert.equal(taskCalls.length, 0, `Should not trigger at tick ${tick}`);
        assert.equal(context.playerBufferState.numSame, tick);
    }

    // Tick 6: 6th cycle with frozen position and exhausted buffer -> triggers!
    context.monitorPlayerBuffering();
    assert.equal(taskCalls.length, 1, 'Should trigger doTwitchPlayerTask on the 6th cycle');
    assert.deepEqual(taskCalls[0], [true, false]);
    assert.equal(context.playerBufferState.numSame, 0, 'numSame should reset after fix');
});

test('Buffering Watchdog: does not trigger when position is frozen but bufferDuration > 0.1s', () => {
    const fnMonitor = source.slice(source.indexOf('function monitorPlayerBuffering('), source.indexOf('function hookFetch('));
    const taskCalls = [];
    const fixedPosition = 50.0;
    const player = {
        core: { state: { position: fixedPosition, bufferedPosition: 50.8, path: 'https://usher.ttvnw.net/live/streamer.m3u8' } },
        getState: () => 'Playing',
        isPaused: () => false,
        getHTMLVideoElement: () => ({ ended: false }),
        getBufferDuration: () => 0.8 // 0.8s is > PlayerBufferingDangerZone (0.1)
    };
    const state = { props: { content: { type: 'live' } } };
    const context = vm.createContext({
        adRecovery: { tick: () => {} },
        window: { location: { pathname: '/streamer' } },
        playerForMonitoringBuffering: { player, state },
        playerBufferState: { lastFixTime: 0, numSame: 0 },
        isActivelyStrippingAds: false,
        PlayerBufferingMinRepeatDelay: 8000,
        PlayerBufferingPrerollCheckEnabled: false,
        PlayerBufferingPrerollCheckOffset: 5,
        PlayerBufferingDangerZone: 0.1,
        PlayerBufferingSameStateCount: 6,
        PlayerBufferingDoPlayerReload: false,
        PlayerBufferingDelay: 600,
        doTwitchPlayerTask: (...args) => taskCalls.push(args),
        getPlayerAndState: () => ({ player, state }),
        setTimeout: () => {},
        URL,
        Date
    });

    vm.runInContext(fnMonitor, context);

    // Run 10 ticks: position same but buffer is 0.8s > 0.1s
    for (let tick = 0; tick < 10; tick++) {
        context.monitorPlayerBuffering();
        assert.equal(context.playerBufferState.numSame, 0);
    }
    assert.equal(taskCalls.length, 0);
});

test('Buffering Watchdog: resets counter if position unfreezes before reaching 6 cycles', () => {
    const fnMonitor = source.slice(source.indexOf('function monitorPlayerBuffering('), source.indexOf('function hookFetch('));
    const taskCalls = [];
    let pos = 100.0;
    const player = {
        core: { state: { position: pos, bufferedPosition: 100.05, path: 'https://usher.ttvnw.net/live/streamer.m3u8' } },
        getState: () => 'Playing',
        isPaused: () => false,
        getHTMLVideoElement: () => ({ ended: false }),
        getBufferDuration: () => 0.05
    };
    const state = { props: { content: { type: 'live' } } };
    const context = vm.createContext({
        adRecovery: { tick: () => {} },
        window: { location: { pathname: '/streamer' } },
        playerForMonitoringBuffering: { player, state },
        playerBufferState: { lastFixTime: 0, numSame: 0 },
        isActivelyStrippingAds: false,
        PlayerBufferingMinRepeatDelay: 8000,
        PlayerBufferingPrerollCheckEnabled: false,
        PlayerBufferingPrerollCheckOffset: 5,
        PlayerBufferingDangerZone: 0.1,
        PlayerBufferingSameStateCount: 6,
        PlayerBufferingDoPlayerReload: false,
        PlayerBufferingDelay: 600,
        doTwitchPlayerTask: (...args) => taskCalls.push(args),
        getPlayerAndState: () => ({ player, state }),
        setTimeout: () => {},
        URL,
        Date
    });

    vm.runInContext(fnMonitor, context);

    context.monitorPlayerBuffering(); // Tick 0
    // 3 frozen ticks
    for (let i = 1; i <= 3; i++) {
        context.monitorPlayerBuffering();
        assert.equal(context.playerBufferState.numSame, i);
    }
    // Stream unfreezes!
    pos += 0.6;
    player.core.state.position = pos;
    player.core.state.bufferedPosition = pos + 0.05;
    context.monitorPlayerBuffering();

    assert.equal(context.playerBufferState.numSame, 0, 'numSame must immediately reset to 0');
    assert.equal(taskCalls.length, 0);
});

// --- Test Suite 2: PauseResumePlayer Freeze Elimination ---
test('doTwitchPlayerTask: does not pause/play if video is already playing smoothly (readyState >= 3)', () => {
    const task = source.slice(source.indexOf('function doTwitchPlayerTask('), source.indexOf('function monitorPlayerBuffering('));
    const calls = [];
    const video = { seeking: false, paused: false, readyState: 4 };
    const player = {
        isPaused: () => false, core: { paused: false }, getHTMLVideoElement: () => video,
        pause: () => calls.push('pause'), play: () => calls.push('play')
    };
    const state = { props: { content: { type: 'live' } } };
    const context = vm.createContext({
        AdBlockEnabled: true,
        document: { querySelector: () => null },
        getPlayerAndState: () => ({ player, state }),
        playerBufferState: {},
        lastTwitchPlayerReloadTime: 0,
        postTwitchWorkerMessage: () => {}
    });

    vm.runInContext(task, context);
    context.doTwitchPlayerTask(true, false);

    assert.deepEqual(calls, [], 'Must not call pause/play when readyState is 4');

    // Also test readyState = 3
    video.readyState = 3;
    context.doTwitchPlayerTask(true, false);
    assert.deepEqual(calls, [], 'Must not call pause/play when readyState is 3');
});

test('doTwitchPlayerTask: neutralizes pause/play even if video is stalled to eliminate artificial freeze', () => {
    const task = source.slice(source.indexOf('function doTwitchPlayerTask('), source.indexOf('function monitorPlayerBuffering('));
    const calls = [];
    const video = { seeking: false, paused: false, readyState: 2 }; // HAVE_CURRENT_DATA (stalled)
    const player = {
        isPaused: () => false, core: { paused: false }, getHTMLVideoElement: () => video,
        pause: () => calls.push('pause'), play: () => calls.push('play')
    };
    const state = { props: { content: { type: 'live' } } };
    const context = vm.createContext({
        AdBlockEnabled: true,
        document: { querySelector: () => null },
        getPlayerAndState: () => ({ player, state }),
        playerBufferState: {},
        lastTwitchPlayerReloadTime: 0,
        postTwitchWorkerMessage: () => {}
    });

    vm.runInContext(task, context);
    context.doTwitchPlayerTask(true, false);

    assert.deepEqual(calls, [], 'Must NOT call pause/play when isPausePlay is true to eliminate artificial freezes');
});

// --- Test Suite 3: Backup Playlist Anonymous Prioritization ---
test('fetchBackupPlaylist: prioritizes anonymous profiles when AuthorizationHeader is present', async () => {
    const backupStart = source.indexOf('async function fetchBackupPlaylist(');
    const backupEnd = source.indexOf('async function gqlRequest(', backupStart);
    const parseStart = source.indexOf('function parseAttributes(');
    const parseEnd = source.indexOf('function getServerTimeFromM3u8(', parseStart);

    const backupCode = source.slice(backupStart, backupEnd);
    const parseCode = source.slice(parseStart, parseEnd);

    const masterPlaylist = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=8000000, RESOLUTION=1920x1080, FRAME-RATE=60, CODECS="avc1.64002A,mp4a.40.2"',
        'https://media.example.invalid/live-1080p60.m3u8'
    ].join('\n');

    const cleanMedia = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:2',
        '#EXTINF:2.000,live',
        'https://media.example.invalid/clean.ts'
    ].join('\n');

    const profileCalls = [];
    const context = vm.createContext({
        URL,
        AbortController,
        setTimeout,
        clearTimeout,
        Date,
        AuthorizationHeader: 'OAuth test-token-123',
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome'],
        console: { warn() {} },
        getAccessToken: async (channel, playerType, signal, anonymous) => {
            profileCalls.push({ playerType, anonymous });
            return new Response(JSON.stringify({
                data: {
                    streamPlaybackAccessToken: {
                        value: 'token',
                        signature: 'sig'
                    }
                }
            }));
        }
    });

    vm.runInContext(`${parseCode}\n${backupCode}\nthis.fetchBackupPlaylist = fetchBackupPlaylist;`, context);

    const streamInfo = {
        ChannelName: 'testchannel',
        UsherUrl: 'https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8',
        Urls: {
            'https://media.example.invalid/main.m3u8': {
                Resolution: '1920x1080',
                FrameRate: '60',
                Codecs: 'avc1.64002A,mp4a.40.2'
            }
        }
    };

    const fetcher = async (url) => {
        if (url.includes('usher.ttvnw.net')) return new Response(masterPlaylist);
        return new Response(cleanMedia);
    };

    const result = await context.fetchBackupPlaylist(streamInfo, 'https://media.example.invalid/main.m3u8', fetcher);

    assert.ok(result, 'Must return backup');
    assert.equal(result.playerType, 'embed-anonymous');
    assert.equal(profileCalls.length, 1, 'Must succeed on the very first try without iterating authenticated profiles');
    assert.equal(profileCalls[0].anonymous, true, 'First attempted profile must be anonymous: true');
    assert.equal(profileCalls[0].playerType, 'embed');
});

test('fetchBackupPlaylist: prioritizes anonymous profiles even when AuthorizationHeader is absent / unauthenticated', async () => {
    const backupStart = source.indexOf('async function fetchBackupPlaylist(');
    const backupEnd = source.indexOf('async function gqlRequest(', backupStart);
    const parseStart = source.indexOf('function parseAttributes(');
    const parseEnd = source.indexOf('function getServerTimeFromM3u8(', parseStart);

    const backupCode = source.slice(backupStart, backupEnd);
    const parseCode = source.slice(parseStart, parseEnd);

    const masterPlaylist = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=8000000, RESOLUTION=1920x1080, FRAME-RATE=60, CODECS="avc1.64002A,mp4a.40.2"',
        'https://media.example.invalid/live-1080p60.m3u8'
    ].join('\n');

    const cleanMedia = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:2',
        '#EXTINF:2.000,live',
        'https://media.example.invalid/clean.ts'
    ].join('\n');

    const profileCalls = [];
    const context = vm.createContext({
        URL,
        AbortController,
        setTimeout,
        clearTimeout,
        Date,
        AuthorizationHeader: undefined, // Unauthenticated user
        BackupPlayerTypes: ['embed', 'popout', 'thunderdome'],
        console: { warn() {} },
        getAccessToken: async (channel, playerType, signal, anonymous) => {
            profileCalls.push({ playerType, anonymous });
            return new Response(JSON.stringify({
                data: {
                    streamPlaybackAccessToken: {
                        value: 'token',
                        signature: 'sig'
                    }
                }
            }));
        }
    });

    vm.runInContext(`${parseCode}\n${backupCode}\nthis.fetchBackupPlaylist = fetchBackupPlaylist;`, context);

    const streamInfo = {
        ChannelName: 'guestchannel',
        UsherUrl: 'https://usher.ttvnw.net/api/channel/hls/guestchannel.m3u8',
        Urls: {
            'https://media.example.invalid/main.m3u8': {
                Resolution: '1920x1080',
                FrameRate: '60',
                Codecs: 'avc1.64002A,mp4a.40.2'
            }
        }
    };

    const fetcher = async (url) => {
        if (url.includes('usher.ttvnw.net')) return new Response(masterPlaylist);
        return new Response(cleanMedia);
    };

    const result = await context.fetchBackupPlaylist(streamInfo, 'https://media.example.invalid/main.m3u8', fetcher);

    assert.ok(result, 'Must return backup');
    assert.equal(result.playerType, 'embed-anonymous');
    assert.equal(profileCalls.length, 1, 'Must try anonymous first even without AuthorizationHeader');
    assert.equal(profileCalls[0].anonymous, true, 'First attempted profile must be anonymous: true');
    assert.equal(profileCalls[0].playerType, 'embed');
});

test('Buffering Watchdog: triggers when position is frozen for 6 cycles even if bufferedPosition slightly increases from network packets', () => {
    const fnMonitor = source.slice(source.indexOf('function monitorPlayerBuffering('), source.indexOf('function hookFetch('));
    const taskCalls = [];
    const fixedPosition = 50.0;
    let bufferedPos = 50.02;
    let bufferDur = 0.02;
    const player = {
        core: { state: { position: fixedPosition, bufferedPosition: bufferedPos, path: 'https://usher.ttvnw.net/live/streamer.m3u8' } },
        getState: () => 'Playing',
        isPaused: () => false,
        getHTMLVideoElement: () => ({ ended: false }),
        getBufferDuration: () => bufferDur
    };
    const state = { props: { content: { type: 'live' } } };
    const context = vm.createContext({
        adRecovery: { tick: () => {} },
        window: { location: { pathname: '/streamer' } },
        playerForMonitoringBuffering: { player, state },
        playerBufferState: { lastFixTime: 0, numSame: 0 },
        isActivelyStrippingAds: false,
        PlayerBufferingMinRepeatDelay: 8000,
        PlayerBufferingPrerollCheckEnabled: false,
        PlayerBufferingPrerollCheckOffset: 5,
        PlayerBufferingDangerZone: 0.1,
        PlayerBufferingSameStateCount: 6,
        PlayerBufferingDoPlayerReload: false,
        PlayerBufferingDelay: 600,
        doTwitchPlayerTask: (...args) => taskCalls.push(args),
        getPlayerAndState: () => ({ player, state }),
        setTimeout: () => {},
        URL,
        Date
    });

    vm.runInContext(fnMonitor, context);

    // Tick 0: initial
    context.monitorPlayerBuffering();
    assert.equal(taskCalls.length, 0);

    // Ticks 1 to 5: position remains completely frozen at 50.0, but tiny network packets arrive (bufferDuration 0.02 -> 0.04 -> 0.06 -> 0.08 -> 0.09)
    for (let tick = 1; tick <= 5; tick++) {
        bufferedPos += 0.015;
        bufferDur += 0.015;
        player.core.state.bufferedPosition = bufferedPos;
        context.monitorPlayerBuffering();
        assert.equal(context.playerBufferState.numSame, tick, `Should increment numSame at tick ${tick} despite slight buffer growth`);
    }

    // Tick 6: triggers on the 6th cycle!
    context.monitorPlayerBuffering();
    assert.equal(taskCalls.length, 1, 'Should trigger doTwitchPlayerTask on the 6th cycle');
    assert.deepEqual(taskCalls[0], [true, false]);
});

test('Buffering Watchdog: skips getHTMLVideoElement when player.core is null (deleted player instance)', () => {
    const fnMonitor = source.slice(source.indexOf('function monitorPlayerBuffering('), source.indexOf('function hookFetch('));
    let getHtmlVideoCalled = false;
    const deletedPlayer = {
        core: null,
        getHTMLVideoElement: () => {
            getHtmlVideoCalled = true;
            return { ended: false };
        }
    };
    const state = { props: { content: { type: 'live' } } };
    const context = vm.createContext({
        adRecovery: { tick: () => {} },
        window: { location: { pathname: '/streamer' } },
        playerForMonitoringBuffering: { player: deletedPlayer, state },
        playerBufferState: { lastFixTime: 0, numSame: 0 },
        PlayerBufferingDelay: 600,
        getPlayerAndState: () => null,
        setTimeout: () => {},
        URL,
        Date
    });

    vm.runInContext(fnMonitor, context);
    context.monitorPlayerBuffering();

    assert.equal(getHtmlVideoCalled, false, 'Must not invoke getHTMLVideoElement on a deleted player without core');
    assert.equal(context.playerForMonitoringBuffering, null, 'Must clear cached deleted player reference');
});
