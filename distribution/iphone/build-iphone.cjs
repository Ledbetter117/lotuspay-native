// EAS emits a JSON array for a single-platform build, including when it was canceled.
const { spawnSync } = require('node:child_process');
const config = require('./app.json').expo;
const profile = process.argv[2];
if (!['personal', 'preview'].includes(profile)) throw new Error('Choose personal or preview.');
const projectId = config.extra?.eas?.projectId;
if (!projectId) throw new Error('Run the Windows launcher to link this LotusPay project first.');

const result = spawnSync(process.env.ComSpec || 'cmd.exe', [
    '/d', '/c', 'npx.cmd --yes eas-cli@28.2.0 build --platform ios --profile ' + profile + ' --wait --non-interactive --json',
], {
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'inherit'],
    maxBuffer: 8 * 1024 * 1024,
    env: {
        ...process.env,
        EAS_NO_VCS: '1',
        EAS_BUILD_SKIP_LOCKFILE_CHECK: '1',
        EXPO_NO_TELEMETRY: '1',
        EAS_PROJECT_ROOT: process.env.EAS_PROJECT_ROOT || __dirname,
    },
});
function finish() {
    if (result.error) throw result.error;
    if (!result.stdout?.trim()) throw new Error('Expo returned no build record. Check the failed step above.');
    let builds;
    try { builds = JSON.parse(result.stdout); } catch { throw new Error('Expo returned an unreadable build record. Check your build dashboard.'); }
    if (!Array.isArray(builds) || builds.length !== 1) throw new Error('Expected exactly one Expo build.');
    const [build] = builds;
    if (!build || build.app?.id !== projectId || build.buildProfile !== profile || build.platform !== 'IOS' ||
        build.app.slug !== config.slug || !build.app.ownerAccount?.name || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(build.id)) {
        throw new Error('Expo returned a different project, platform, or build profile.');
    }
    const owner = encodeURIComponent(build.app.ownerAccount.name);
    const page = 'https://expo.dev/accounts/' + owner + '/projects/' + encodeURIComponent(config.slug) + '/builds/' + build.id;
    console.log('Exact build and logs: ' + page);
    if (result.status !== 0 || build.status !== 'FINISHED') throw new Error('Expo build status: ' + build.status);
    if (!build.artifacts?.buildArtifactsUrl) throw new Error('The required build evidence download is missing.');
    if (profile === 'preview') {
        if (!build.artifacts.applicationArchiveUrl && !build.artifacts.buildUrl) throw new Error('The signed app download is missing.');
        console.log('Open that build on the registered iPhone and tap Install.');
    } else {
        console.log('On Windows, open Build artifacts and extract LotusPay-personal.zip to get LotusPay-for-signing.ipa. Follow docs/WINDOWS-IPHONE.md to install it.');
    }
}
try { finish(); } catch (err) { console.error(err.message); process.exitCode = 1; }
