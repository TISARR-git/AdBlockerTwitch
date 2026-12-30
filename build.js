const fs = require('fs');
const path = require('path');

const BUILD_DIR = path.join(__dirname, 'dist');
const CHROME_DIR = path.join(BUILD_DIR, 'chrome');

// Explicit runtime allowlist: source notes and logs must never enter a release.
const RUNTIME_FILES = [
    'manifest.json',
    'icons/icon16.png', 'icons/icon48.png', 'icons/icon128.png',
    'popup/popup.html', 'popup/popup.css', 'popup/popup.js',
    'scripts/background.js', 'scripts/debug-store.js', 'scripts/network-rules.js',
    'scripts/content.js', 'scripts/debug-bridge.js', 'scripts/inject.js',
    'scripts/twitch-interceptor.js',
    'scripts/ad-surfaces.js', 'scripts/dvr-thumbnails.js', 'scripts/dvr-ui.js',
    'scripts/chat-undelete.js', 'scripts/hls.min.js',
    'rules/twitch-ads.json'
];

function copyFolderSync(from, to) {
    if (!fs.existsSync(to)) {
        fs.mkdirSync(to, { recursive: true });
    }
    for (const file of RUNTIME_FILES) {
        const srcPath = path.join(from, file);
        const destPath = path.join(to, file);
        fs.mkdirSync(path.dirname(destPath), {recursive: true});
        fs.copyFileSync(srcPath, destPath);
    }
}

function buildChrome() {
    console.log('Building Chrome extension...');
    copyFolderSync(__dirname, CHROME_DIR);
    console.log('✅ Chrome version ready in dist/chrome.');
}

// Cleanup and compilation
console.log('Cleaning build directory...');
for (const file of RUNTIME_FILES) {
    if (!fs.statSync(path.join(__dirname, file)).isFile()) throw new Error(`Missing runtime file: ${file}`);
}
if (fs.existsSync(BUILD_DIR)) {
    if (fs.lstatSync(BUILD_DIR).isSymbolicLink() || path.dirname(fs.realpathSync(BUILD_DIR)) !== fs.realpathSync(__dirname)) {
        throw new Error('Refusing to clean a build directory linked outside the project');
    }
    fs.rmSync(BUILD_DIR, { recursive: true, force: true });
}

buildChrome();

console.log('🚀 Build successful. Extension ready for Chrome/Chromium!');
