#!/usr/bin/env node
/* GenGIS - the generated Android project (npx cap add android) made GenGIS's own. Idempotent: run after every
 * `npx cap sync android` (npm run android:sync does).
 * - permissions: location (the locate button), and plain-HTTP requests to receivers on the local network (dump1090,
 *   AIS-catcher), which Android refuses by default
 * - version: versionName from package.json, versionCode derived from it (0.19.0-Beta.1 -> 1900031, 0.19.0 -> 1900099)
 * - release signing from environment variables, when they are set (CI: the upload key from GitHub secrets):
 *   GENGIS_KEYSTORE (path), GENGIS_KEYSTORE_PASSWORD, GENGIS_KEY_ALIAS, GENGIS_KEY_PASSWORD
 * - GenGIS's icons (launcher, round, adaptive) and splash screens instead of Capacitor's
 * - GenGIS's own plugins (android-src/*.java): copied in and registered in MainActivity — cloud sync's sign-in
 *   (CloudPlugin), with the OneDrive sign-in's way back to the app (com.luiscintron.gengis://oauth) and the libraries
 *   it uses (Custom Tabs, Google's sign-in), and the live TAK link (TakPlugin, platform TLS only) */
'use strict';
const fs = require('fs');
const path = require('path');

/* Play's versionCode from a version in package.json: it must grow with every upload, and a pre-release has to come
 * before the release it leads to. Two digits are kept for that, 99 being the release itself and each pre-release
 * label having a band of its own below it, in semver's order (alpha < beta < rc), so that a label changed part way
 * through a cycle still counts up: 0.19.0-alpha.2 -> 1900002, 0.19.0-Beta.0 -> 1900030, 0.19.0-Beta.3 -> 1900033,
 * 0.19.0-rc.1 -> 1900061, 0.19.0 -> 1900099, 0.19.1 -> 1900199. (Versions up to 0.18.3 were numbered 18003: every
 * code here is larger.) Anything this cannot order — another label, a number past its band, a version that is not
 * MAJOR.MINOR.PATCH — throws rather than quietly giving a code that goes backwards. */
const BANDS = { alpha: 0, beta: 30, rc: 60 }; // 90-98 free for a label to come; 99 is the release
const BAND = 30;
const versionCode = version => {
  const v = String(version).trim().split('+')[0];           // build metadata (+sha.5) orders nothing
  const cut = v.indexOf('-'), base = cut < 0 ? v : v.slice(0, cut), pre = cut < 0 ? '' : v.slice(cut + 1);
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(base);
  if (!m) throw new Error('version "' + version + '" is not MAJOR.MINOR.PATCH: no Android versionCode can be made of it');
  const [maj, min, pat] = m.slice(1).map(Number);
  if (maj > 20) throw new Error('version "' + version + '": Play takes no versionCode above 2100000000, so major versions stop at 20');
  if (min > 999 || pat > 999) throw new Error('version "' + version + '": the minor and patch numbers go up to 999');
  let tail = 99;
  if (pre) {
    const p = /^([A-Za-z][0-9A-Za-z-]*)(?:\.(\d+))?$/.exec(pre);
    if (!p) throw new Error('version "' + version + '": a pre-release must be a label and a number, as scripts/release.js writes them (Beta.1)');
    const label = p[1].toLowerCase();
    const band = Object.hasOwn(BANDS, label) ? BANDS[label] : null; // (its own label, never one every object has: "constructor")
    if (band == null) throw new Error('version "' + version + '": the pre-release label must be one of ' + Object.keys(BANDS).join(', ') + ' (add it to BANDS in scripts/android-prepare.js to use another)');
    const n = p[2] == null ? 0 : Number(p[2]);
    if (n >= BAND) throw new Error('version "' + version + '": a pre-release number goes up to ' + (BAND - 1) + ', so that the next label still comes after it');
    tail = band + n;
  }
  return (maj * 1000000 + min * 1000 + pat) * 100 + tail;
};
/* GenGIS's own plugins (android-src/<name>.java), registered in MainActivity before the bridge starts. Idempotent,
 * and able to add one to a project where the others are registered already: the lines that are missing go beside the
 * ones that are there, or onCreate is written around them in Capacitor's empty template. null when the file is
 * neither of those, so the caller can stop rather than leave a plugin unregistered. */
const PLUGINS = ['CloudPlugin', 'TakPlugin'];
const registerPlugins = (s, names) => {
  const missing = names.filter(n => !s.includes(`registerPlugin(${n}.class)`));
  if (!missing.length) return s;
  const last = [...s.matchAll(/^([ \t]*)registerPlugin\([A-Za-z0-9_$]+\.class\);.*$/gm)].pop();
  if (last) { // a project an earlier run wrote onCreate into
    const end = last.index + last[0].length;
    return s.slice(0, end) + missing.map(n => `\n${last[1]}registerPlugin(${n}.class);`).join('') + s.slice(end);
  }
  const empty = /public class MainActivity extends BridgeActivity\s*\{\s*\}/;
  if (!empty.test(s)) return null;
  return s.replace('import com.getcapacitor.BridgeActivity;', 'import android.os.Bundle;\nimport com.getcapacitor.BridgeActivity;')
    .replace(empty, `public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // GenGIS's own (android-src/): before the bridge starts
${missing.map(n => `        registerPlugin(${n}.class);`).join('\n')}
        super.onCreate(savedInstanceState);
    }
}`);
};

module.exports = { versionCode, registerPlugins, PLUGINS };
if (require.main !== module) return; // required by the tests: only the pure part above

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'android', 'app');
const RES = path.join(APP, 'src', 'main', 'res');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const APP_ID = JSON.parse(fs.readFileSync(path.join(ROOT, 'capacitor.config.json'), 'utf8')).appId;

function edit(file, fn) {
  const before = fs.readFileSync(file, 'utf8'), after = fn(before);
  if (after !== before) fs.writeFileSync(file, after);
}
const fail = msg => { console.error('android-prepare: ' + msg); process.exit(1); };
if (!fs.existsSync(APP)) fail('no android/ project: run `npx cap add android` first');

/* ---------- manifest: permissions and plain HTTP ---------- */
edit(path.join(APP, 'src', 'main', 'AndroidManifest.xml'), s => {
  for (const p of ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION']) {
    const line = `<uses-permission android:name="android.permission.${p}" />`;
    if (!s.includes(line)) s = s.replace('</manifest>', `    ${line}\n</manifest>`);
  }
  // (a value a future template sets is replaced, not left in place)
  if (/android:usesCleartextTraffic="[^"]*"/.test(s)) s = s.replace(/android:usesCleartextTraffic="[^"]*"/, 'android:usesCleartextTraffic="true"');
  else s = s.replace('<application', '<application\n        android:usesCleartextTraffic="true"');
  // the OneDrive sign-in comes back to the app's activity (singleTask: the browser tab above it closes)
  if (!s.includes(`android:scheme="${APP_ID}"`)) {
    const act = s.search(/<activity[^>]*android:name="[^"]*\.MainActivity"/);
    const end = act < 0 ? -1 : s.indexOf('</activity>', act);
    if (end < 0) fail('no MainActivity in AndroidManifest.xml');
    s = s.slice(0, end) + `    <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="${APP_ID}" android:host="oauth" />
            </intent-filter>
        ` + s.slice(end);
  }
  // (Android 11+: the browsers that can show a Custom Tab are visible to the app)
  if (!s.includes('android.support.customtabs.action.CustomTabsService')) {
    s = s.replace('</manifest>', `    <queries>
        <intent>
            <action android:name="android.support.customtabs.action.CustomTabsService" />
        </intent>
    </queries>
</manifest>`);
  }
  return s;
});

/* ---------- GenGIS's own plugins: cloud sync's sign-in and the TAK link ---------- */
const javaDir = path.join(APP, 'src', 'main', 'java', ...APP_ID.split('.'));
const mainActivity = path.join(javaDir, 'MainActivity.java');
if (!fs.existsSync(mainActivity)) fail('MainActivity.java not found (a Kotlin template?): update this script');
for (const p of PLUGINS) fs.copyFileSync(path.join(ROOT, 'android-src', p + '.java'), path.join(javaDir, p + '.java'));
edit(mainActivity, s => {
  const after = registerPlugins(s, PLUGINS);
  if (after == null) fail('MainActivity.java is neither the empty template nor a project this wrote: register ' + PLUGINS.join(' and ') + ' by hand in this script');
  return after;
});
const activity = fs.readFileSync(mainActivity, 'utf8');
for (const p of PLUGINS) if (!activity.includes(`registerPlugin(${p}.class)`)) fail('MainActivity.java was not patched as expected: ' + p + ' is not registered');

/* ---------- version and signing ---------- */
const gradle = path.join(APP, 'build.gradle');
if (!fs.existsSync(gradle)) fail('android/app/build.gradle not found (a Kotlin DSL template?): update this script');
let code;
try { code = versionCode(pkg.version); } catch (e) { fail(e.message); } // (a version Play could not be given in order)
edit(gradle, s => {
  s = s.replace(/versionCode\s+\d+/, 'versionCode ' + code).replace(/versionName\s+"[^"]*"/, `versionName "${pkg.version}"`);
  if (!s.includes('signingConfigs')) {
    s = s.replace(/(\n\s*)buildTypes\s*\{/, `$1signingConfigs {
        release {
            def ks = System.getenv("GENGIS_KEYSTORE")
            if (ks) {
                storeFile file(ks)
                storePassword System.getenv("GENGIS_KEYSTORE_PASSWORD")
                keyAlias System.getenv("GENGIS_KEY_ALIAS")
                keyPassword System.getenv("GENGIS_KEY_PASSWORD")
            }
        }
    }$1buildTypes {`);
    // the release build type (the first "release {" after "buildTypes {") signs with it when it is set
    const at = s.indexOf('buildTypes {'), rel = s.indexOf('release {', at);
    if (at < 0 || rel < 0) fail('no buildTypes.release in build.gradle');
    const end = rel + 'release {'.length;
    s = s.slice(0, end) + '\n            if (System.getenv("GENGIS_KEYSTORE")) signingConfig signingConfigs.release' + s.slice(end);
  }
  // cloud sync's sign-in: Custom Tabs (OneDrive in a browser tab) and Google's sign-in (Google Drive)
  if (!s.includes('play-services-auth')) {
    s = s.replace(/\ndependencies\s*\{/, `$&
    implementation "androidx.browser:browser:1.8.0"
    implementation "com.google.android.gms:play-services-auth:21.4.0"`);
  }
  return s;
});
const g = fs.readFileSync(gradle, 'utf8');
if (!/versionCode \d+/.test(g) || !g.includes('signingConfig signingConfigs.release') || !g.includes('play-services-auth')) fail('build.gradle was not patched as expected');

/* ---------- icons and splash ---------- */
const copyTo = (src, name, test) => {
  let n = 0;
  for (const d of fs.readdirSync(RES)) {
    if (!test(d)) continue;
    const f = path.join(RES, d, name);
    if (fs.existsSync(f)) { fs.copyFileSync(path.join(ROOT, src), f); n++; }
  }
  return n;
};
const mip = d => d.startsWith('mipmap');
const icons = copyTo('icons/icon-512.png', 'ic_launcher.png', mip) + copyTo('icons/icon-512.png', 'ic_launcher_round.png', mip) +
  copyTo('icons/icon-512-maskable.png', 'ic_launcher_foreground.png', mip);
const bg = path.join(RES, 'values', 'ic_launcher_background.xml');
if (fs.existsSync(bg)) edit(bg, s => s.replace(/(<color name="ic_launcher_background">)[^<]*(<\/color>)/, '$1#0B1118$2'));
const splash = copyTo('branding/splash/splash-1080x1920.png', 'splash.png', d => d.startsWith('drawable') && !d.includes('land')) +
  copyTo('branding/splash/splash-1920x1080.png', 'splash.png', d => d.startsWith('drawable') && d.includes('land'));
console.log(`android-prepare: version ${pkg.version} (${code}), ${icons} icons, ${splash} splash images, permissions, signing, cloud sign-in and ${PLUGINS.join(' + ')} set`);
