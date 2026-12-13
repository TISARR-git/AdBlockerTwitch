const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../scripts/twitch-interceptor.js'), 'utf8');

function boot(settings = {adBlockEnabled: true, vodUnlockEnabled: true}, nativeFetch = async () => new Response('native media')) {
    const blobs = new Map();
    const pageMessages = [];
    const workerMessages = [];
    const revoked = [];
    const nativeRequests = [];
    const pageListeners = [];
    class TestURL extends URL {
        static createObjectURL(blob) {
            const id = `blob:https://www.twitch.tv/generated-${blobs.size}`;
            blobs.set(id, blob.parts.join(''));
            return id;
        }
        static revokeObjectURL(url) {revoked.push(url);}
    }
    class TestWorker {
        constructor(url, options) {this.url = url; this.options = options; this.listeners = {};}
        addEventListener(type, cb) {(this.listeners[type] ||= []).push(cb);}
        postMessage(message) {pageMessages.push(message);}
        terminate() {this.terminated = true;}
    }
    const window = {Worker:TestWorker, location:{href:'https://www.twitch.tv/example'},
        fetch: async () => new Response('{}'), addEventListener:(type, cb) => pageListeners.push([type, cb]),
        postMessage: message => pageMessages.push(message)};
    vm.runInNewContext(source, {window, URL:TestURL, Blob:class {constructor(parts) {this.parts = parts;}},
        setTimeout:()=>0, clearTimeout() {}, console:{log() {},error() {},info() {}}});
    for (const [type, cb] of pageListeners) if (type === 'message') cb({source:window,data:{type:'TWITCH_ADBLOCK_SETTINGS',settings}});
    const instance = new window.Worker('blob:https://www.twitch.tv/original');
    const workerSource = blobs.get(instance.url);
    assert.ok(workerSource, 'constructor must create worker bootstrap source');
    const workerListeners = [];
    const worker = {URL, Response, AbortController, setTimeout, clearTimeout,
        console:{log() {},warn() {},error() {}},
        fetch:async (url, options) => {nativeRequests.push(url); return nativeFetch(url, options);},
        postMessage: message => workerMessages.push(message),
        addEventListener:(type, cb) => workerListeners.push([type, cb]),
        XMLHttpRequest:class {
            open() {} overrideMimeType() {}
            send() {this.responseText = 'self.originalAppStarted = true;';}
        }
    };
    worker.self = worker;
    vm.runInNewContext(workerSource, worker);
    return {worker, workerMessages, workerListeners, instance, pageMessages, nativeRequests, revoked};
}

test('full generated worker starts original app and acknowledges bootstrap', () => {
    const {worker,workerMessages} = boot();
    assert.equal(worker.originalAppStarted, true);
    assert.equal(workerMessages.some(m=>m.event==='worker-ready'), true);
});

test('workers created after disabling blocking inherit settings and pass cached URLs through', async () => {
    const {worker,nativeRequests} = boot({adBlockEnabled:false, vodUnlockEnabled:false});
    assert.equal(worker.AdBlockEnabled, false);
    assert.equal(worker.VodUnlockEnabled, false);
    worker.AdSegmentCache.set('https://example.invalid/ad.ts', Date.now());
    await worker.fetch('https://example.invalid/ad.ts');
    assert.deepEqual(nativeRequests, ['https://example.invalid/ad.ts']);
});
test('existing worker handles setting updates without replacing the player worker', async () => {
    const {worker,workerListeners,nativeRequests} = boot();
    worker.AdSegmentCache.set('https://example.invalid/ad.ts', Date.now());
    const adRes = await worker.fetch('https://example.invalid/ad.ts');
    assert.equal(adRes.status, 200, 'Must return 200 OK neutral segment');
    assert.equal(nativeRequests.length, 0);
    for (const [type,cb] of workerListeners) if(type==='message')cb({data:{key:'UpdateSettings',value:{adBlockEnabled:false}}});
    await worker.fetch('https://example.invalid/ad.ts');
    assert.equal(nativeRequests.length, 1);
});

test('generated worker obtains a public backup when account playback is advertising', async () => {
    const master = media => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,FRAME-RATE=60,CODECS="avc1.4D401F,mp4a.40.2"\n' + media;
    const main = 'https://media.example.invalid/main.m3u8';
    const ad = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10\n#EXTINF:2,stitched-ad\nhttps://media.example.invalid/ad.ts';
    const clean = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:2,live\nhttps://media.example.invalid/live.ts';
    const tokenRequests = [];
    const {worker} = boot(undefined, async (url, options) => {
        if (url.includes('gql.twitch.tv')) {
            tokenRequests.push(options);
            return new Response(JSON.stringify({data:{streamPlaybackAccessToken:{value:options.headers.Authorization?'account':'public',signature:'fixture'}}}));
        }
        if (url.includes('usher.')) {
            const token = new URL(url).searchParams.get('token');
            return new Response(master(token === 'public' ? 'https://media.example.invalid/public.m3u8' : token === 'account' ? 'https://media.example.invalid/account.m3u8' : main));
        }
        return new Response(url.includes('/public.') ? clean : ad);
    });
    worker.AuthorizationHeader = 'OAuth fixture';
    await worker.fetch('https://usher.ttvnw.net/api/channel/hls/example.m3u8');
    const output = await (await worker.fetch(main)).text();
    assert.match(output, /live\.ts/);
    assert.equal(tokenRequests.length, 1);
    const anonReq = tokenRequests.find(r => r.credentials === 'omit');
    assert.ok(anonReq);
    assert.equal(anonReq.headers.Authorization, undefined);
    assert.equal(worker.AuthorizationHeader, 'OAuth fixture');
    assert.equal(await (await worker.fetch(main)).text(), output, 'generated worker must preserve the boundary across cached backup polls');
});

for (const cleanBackup of [true, false]) {
    test('full worker midroll lifecycle with ' + (cleanBackup ? 'clean backup' : 'advertising backups'), async () => {
        const main='https://media.example.invalid/main.m3u8';
        const backup='https://media.example.invalid/backup.m3u8';
        const adSegment='https://media.example.invalid/ad.ts';
        const master=url=>'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,FRAME-RATE=30,CODECS="avc1.4D401F,mp4a.40.2"\n'+url;
        const live=segment=>'#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:2,live\n'+segment;
        const advertising='#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:101\n#EXT-X-DATERANGE:ID="midroll-1",CLASS="twitch-stitched-ad",START-DATE="2026-09-14T17:00:00Z"\n#EXTINF:2,stitched-ad\n'+adSegment;
        let inAd=false;
        let backupAvailable=cleanBackup;
        const s=boot(undefined,async (url,options)=>{
            if(url==='https://gql.twitch.tv/gql') {
                const body=JSON.parse(options.body);
                assert.equal(body.variables.login,'example');
                assert.equal(body.variables.platform,'web');
                assert.ok(body.query.includes('streamPlaybackAccessToken'));
                return new Response(JSON.stringify({data:{streamPlaybackAccessToken:{value:'backup-token',signature:'backup-signature'}}}));
            }
            if(url.includes('usher.ttvnw.net')) return new Response(master(new URL(url).searchParams.get('token')==='backup-token'?backup:main));
            if(url===main)return new Response(inAd?advertising:live('main.ts'));
            if(url===backup)return new Response(backupAvailable?live('backup.ts'):advertising);
            if(url===adSegment)throw new Error('advertisement reached native fetch');
            return new Response('test media');
        });
        await s.worker.fetch('https://usher.ttvnw.net/api/v2/channel/hls/example.m3u8');
        assert.ok((await (await s.worker.fetch(main)).text()).includes('main.ts'));
        inAd=true;
        const blocked=await (await s.worker.fetch(main)).text();
        if(cleanBackup) {
            assert.ok(blocked.includes('https://media.example.invalid/backup.ts'));
            assert.ok(!blocked.includes(adSegment));
            assert.ok(s.workerMessages.some(m=>m.event==='backup-active'));
            await s.worker.fetch('https://media.example.invalid/backup.ts');
            backupAvailable=false;
            const rejectedBackup=await (await s.worker.fetch(main)).text();
            assert.ok(!rejectedBackup.includes('#EXT-X-GAP'), 'Must not insert EXT-X-GAP');
            assert.equal(s.worker.StreamInfos.example.ActiveBackupPlayerType,null,
                'a backup that turns advertising must no longer remain the active decoder source');
            assert.ok(rejectedBackup.includes('#EXT-X-DISCONTINUITY'));
        } else {
            assert.ok(!blocked.includes('#EXT-X-GAP'), 'Must not insert EXT-X-GAP');
            const adRes = await s.worker.fetch(adSegment);
            assert.equal(adRes.status, 200, 'Must return 200 OK neutral segment');
        }
        inAd=false;
        const resumed=await (await s.worker.fetch(main)).text();
        assert.ok(resumed.includes('main.ts'));
        assert.ok(!resumed.includes(adSegment));
        assert.ok(!s.nativeRequests.includes(adSegment));
        assert.ok(s.workerMessages.some(m=>m.event==='playlist-clean'));
    });
}

test('full worker blocks a cue-out-only break without marking following cue-in live media', async () => {
    const ad='https://media.example.invalid/cue-ad.ts';
    const live='https://media.example.invalid/cue-live.ts';
    const playlist='#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-CUE-OUT:2\n#EXTINF:2,\n'+ad+'\n#EXT-X-CUE-IN\n#EXTINF:2,\n'+live;
    const s=boot(undefined,async()=>new Response(playlist));
    const result=await (await s.worker.fetch('https://media.example.invalid/cue.m3u8')).text();
    assert.ok(!result.includes('#EXT-X-CUE-OUT'));
    const adRes = await s.worker.fetch(ad);
    assert.equal(adRes.status, 200, 'Must return 200 OK neutral segment');
    await s.worker.fetch(live);
    assert.ok(!s.nativeRequests.includes(ad));
    assert.ok(s.nativeRequests.includes(live));
});
