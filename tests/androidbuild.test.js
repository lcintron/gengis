'use strict';
// scripts/android-build.js (make apk): which JDK it builds with, how it reads `adb devices`, and when the emulator
// counts as failed; scripts/android-prepare.js: the versionCode each version gets, GenGIS's own plugins registered in
// MainActivity, and scripts/release.js never tagging a version that has none.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = process.env.GENGIS_ROOT || path.join(__dirname, '..');
const { chooseJdk, gradleRunsOn, parseDevices, cmdQuote, javaHomePaths, emulatorStopped, emulatorFailure } = require(path.join(ROOT, 'scripts', 'android-build.js'));
const { versionCode, registerPlugins, PLUGINS } = require(path.join(ROOT, 'scripts', 'android-prepare.js'));

const jdks = (...list) => list.map(([dir, version]) => ({ dir, version }));

test('the build takes JAVA_HOME when it is 21 or newer and the project\'s Gradle runs on it', () => {
  const found = jdks(['/jdk17', 17], ['/studio', 21], ['/jdk25', 25], ['/jdk23', 23]);
  assert.equal(chooseJdk(found, '/jdk23', '8.14.3'), '/jdk23');
  assert.equal(chooseJdk(found, '/jdk25', null), '/studio', 'no wrapper known: 21 rather than a newer JAVA_HOME');
  assert.equal(chooseJdk(found, '/jdk23', null), '/studio');
  assert.equal(chooseJdk(jdks(['/jdk21', 21], ['/studio', 21]), '/jdk21', null), '/jdk21', 'a JAVA_HOME of 21 still wins');
  assert.equal(chooseJdk(jdks(['/jdk17', 17], ['/jdk25', 25]), '/jdk25', null), '/jdk25', 'the only one 21+ is used');
  assert.equal(chooseJdk(found, '/jdk25', '8.14.3'), '/studio', 'Gradle 8.14 does not run on Java 25');
  assert.equal(chooseJdk(found, '/jdk25', '9.1.0'), '/jdk25');
  assert.equal(chooseJdk(found, '/jdk17', '8.14.3'), '/studio', 'a JAVA_HOME below 21 is passed over');
});

test('without a usable JAVA_HOME the build prefers exactly 21, then the lowest above it', () => {
  assert.equal(chooseJdk(jdks(['/jdk25', 25], ['/studio', 21], ['/jdk23', 23]), undefined, '8.14.3'), '/studio');
  assert.equal(chooseJdk(jdks(['/jdk25', 25], ['/jdk23', 23], ['/jdk17', 17]), '', '8.14.3'), '/jdk23');
  assert.equal(chooseJdk(jdks(['/jdk26', 26]), undefined, '8.14.3'), '/jdk26', 'the only one, even if too new');
  assert.equal(chooseJdk(jdks(['/jdk17', 17], ['/none', 0]), '/jdk17', null), null);
});

test('which Gradle runs on which Java', () => {
  assert.ok(gradleRunsOn('8.14.3', 24));
  assert.ok(!gradleRunsOn('8.13', 24));
  assert.ok(gradleRunsOn('8.10', 23));
  assert.ok(!gradleRunsOn('8.9', 23));
  assert.ok(!gradleRunsOn('9.4.0', 30), 'a Java newer than the table is not known to work');
});

test('`adb devices` is read as serials and states', () => {
  const text = 'List of devices attached\r\nR58M12345\tdevice\r\nemulator-5554\toffline\r\nZY22\tunauthorized\r\n\r\n';
  assert.deepEqual(parseDevices(text), [
    { serial: 'R58M12345', state: 'device' }, { serial: 'emulator-5554', state: 'offline' }, { serial: 'ZY22', state: 'unauthorized' }]);
  assert.deepEqual(parseDevices('* daemon started successfully\nList of devices attached\n'), []);
  assert.deepEqual(parseDevices(null), []);
});

test('on macOS the JDKs java_home knows are read from its output, whichever way it was asked', () => {
  const list = 'Matching Java Virtual Machines (3):\n'
    + '    25.0.1 (arm64) "Homebrew" - "OpenJDK 25.0.1" /opt/homebrew/Cellar/openjdk/25.0.1/libexec/openjdk.jdk/Contents/Home\n'
    + '    21.0.5 (arm64) "Eclipse Adoptium" - "OpenJDK 21.0.5" /Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home\n'
    + '    1.8.0_412, x86_64:\t"Java SE 8"\t/Library/Java/JavaVirtualMachines/jdk1.8.0_412.jdk/Contents/Home\n';
  assert.deepEqual(javaHomePaths(list), ['/opt/homebrew/Cellar/openjdk/25.0.1/libexec/openjdk.jdk/Contents/Home',
    '/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home', '/Library/Java/JavaVirtualMachines/jdk1.8.0_412.jdk/Contents/Home']);
  assert.deepEqual(javaHomePaths('/Users/me/Library/Java/JavaVirtualMachines/jdk-21 one/Contents/Home\n'),
    ['/Users/me/Library/Java/JavaVirtualMachines/jdk-21 one/Contents/Home'], '`-v 21`: the path alone, spaces in it kept');
  assert.deepEqual(javaHomePaths('Unable to find any JVMs matching version "21".'), [], 'an error message holds none');
  assert.deepEqual(javaHomePaths(null), []);
});

test('an emulator that stops before Android starts says so at once, with what it exited with', () => {
  assert.match(emulatorStopped('Pixel_7', { code: 1, signal: null }), /^the emulator \(Pixel_7\) stopped before Android finished starting \(exit 1\)\./);
  assert.match(emulatorStopped('Pixel_7', { code: null, signal: 'SIGKILL' }), /\(killed by SIGKILL\)/);
  assert.match(emulatorStopped('Pixel_7', { error: new Error('spawn ENOENT') }), /\(spawn ENOENT\)/);
  assert.match(emulatorStopped('Pixel_7', { code: 1 }), /Device Manager/, 'and where to look');
});

test('a launcher that exits cleanly is no failure: only a code, a signal or a spawn error is', () => {
  assert.equal(emulatorFailure(0, null, null), null, 'exit 0: it may have handed the emulator over, so the wait goes on');
  assert.equal(emulatorFailure(null, null, null), null);
  assert.deepEqual(emulatorFailure(1, null, null), { code: 1 });
  assert.deepEqual(emulatorFailure(null, 'SIGKILL', null), { signal: 'SIGKILL' });
  const e = new Error('spawn ENOENT');
  assert.deepEqual(emulatorFailure(null, null, e), { error: e });
  assert.match(emulatorStopped('Pixel_7', emulatorFailure(2, null, null)), /\(exit 2\)/, 'and it is what the message is made of');
  assert.match(emulatorStopped('Pixel_7', emulatorFailure(null, 'SIGTERM', null)), /\(killed by SIGTERM\)/);
});

test('every Android versionCode grows with the version, and a pre-release comes before its release', () => {
  assert.equal(versionCode('0.19.0-Beta.0'), 1900030);
  assert.equal(versionCode('0.19.0-Beta.1'), 1900031);
  assert.equal(versionCode('0.19.0'), 1900099);
  assert.equal(versionCode('0.19.1'), 1900199);
  const order = ['0.19.0-alpha.0', '0.19.0-Beta.0', '0.19.0-Beta.1', '0.19.0-rc.0', '0.19.0-rc.1', '0.19.0', '0.19.1', '0.20.0-Beta.0', '1.0.0'].map(versionCode);
  assert.deepEqual(order.slice().sort((a, b) => a - b), order, 'in order, and never two the same');
  assert.ok(versionCode('0.19.0') > 18003, 'above the codes of the releases up to 0.18.3 (Play refuses one that is not)');
  assert.equal(versionCode('0.19.0-rc'), 1900060, 'a label without a number');
  assert.equal(versionCode('0.19.0-BETA.2'), 1900032, 'however the label is written');
  assert.equal(versionCode('0.19.0-Beta.2+sha.5'), 1900032, 'build metadata orders nothing');
  assert.equal(versionCode('0.19.0+sha.5'), 1900099);
});

test('an Android versionCode that could not keep its order is refused, never quietly wrong (android-prepare exits)', () => {
  // the label changed part way through a cycle used to go backwards (Beta.3 -> 1900003, then rc.0 -> 1900000)
  assert.ok(versionCode('0.19.0-rc.0') > versionCode('0.19.0-Beta.3'), 'a later label still counts up');
  assert.throws(() => versionCode('0.19'), /not MAJOR\.MINOR\.PATCH/, 'a version of two numbers (it used to give NaN)');
  assert.throws(() => versionCode('0.19.0.1'), /not MAJOR\.MINOR\.PATCH/);
  assert.throws(() => versionCode(''), /not MAJOR\.MINOR\.PATCH/);
  assert.throws(() => versionCode('0.19.0-Beta.30'), /goes up to 29/, 'past its band: it would reach the next label');
  assert.throws(() => versionCode('0.19.0-preview.1'), /must be one of alpha, beta, rc/, 'a label this does not know how to order');
  for (const k of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
    assert.throws(() => versionCode('0.19.0-' + k + '.1'), /must be one of alpha, beta, rc/, 'a label every object has is no band: ' + k);
  }
  assert.throws(() => versionCode('0.19.0-Beta.1.2'), /a label and a number/);
  assert.throws(() => versionCode('0.19.1000'), /up to 999/);
  assert.throws(() => versionCode('0.1000.0'), /up to 999/, 'a number that would run into the one above it');
  assert.throws(() => versionCode('21.0.0'), /major versions stop at 20/, 'Play takes no code above 2100000000');
  assert.ok(versionCode('20.999.999') < 2100000000);
  // and the script stops rather than writing that code into build.gradle
  const prep = fs.readFileSync(path.join(ROOT, 'scripts', 'android-prepare.js'), 'utf8');
  assert.match(prep, /try \{ code = versionCode\(pkg\.version\); \} catch \(e\) \{ fail\(e\.message\); \}/);
});

test('every version a release can lead to has an Android versionCode: the release script checks before it tags', () => {
  const { nextVersion } = require(path.join(ROOT, 'scripts', 'release.js'));
  // the version the workflow's own flows lead to, from a release and from a pre-release of each label
  const from = ['0.18.3', '0.19.0-Beta.0', '0.19.0-rc.2', '0.19.0-alpha.9'];
  for (const cur of from) {
    for (const kind of ['patch', 'minor', 'major', 'prerelease']) {
      for (const pre of [null, 'Beta', 'rc', 'alpha', 'rc.1']) {
        const next = nextVersion(cur, kind, pre);
        assert.doesNotThrow(() => versionCode(next), `${cur} + ${kind} ${pre || '(no label)'} -> ${next}`);
      }
    }
  }
  assert.equal(nextVersion('0.18.3', 'prerelease', 'rc.1'), '0.18.4-rc.1', 'a label with its number in it keeps it (it used to become rc.1.0)');
  assert.equal(nextVersion('0.18.3', 'prerelease', 'rc'), '0.18.4-rc.0');
  assert.equal(nextVersion('0.18.3', 'prerelease', null), '0.18.4-Beta.0');
  assert.equal(nextVersion('0.18.4-rc.1', 'prerelease', null), '0.18.4-rc.2', 'the next one counts up');
  assert.equal(nextVersion('0.18.4-rc.2', 'patch', null), '0.18.4', 'and the release it leads to');
  // a label while on a pre-release of another one starts that label's own number, rather than being ignored
  assert.equal(nextVersion('0.19.1-Beta.0', 'prerelease', 'rc'), '0.19.1-rc.0');
  assert.equal(nextVersion('0.19.1-Beta.0', 'prerelease', 'Beta'), '0.19.1-Beta.1', 'the same label still counts up');
  assert.equal(nextVersion('0.19.1-Beta.0', 'prerelease', 'BETA'), '0.19.1-Beta.1', 'however it is written');
  assert.equal(nextVersion('0.19.1-Beta.0', 'prerelease', 'Beta.5'), '0.19.1-Beta.5', 'a number asked for by name');
  assert.ok(versionCode(nextVersion('0.19.1-Beta.0', 'prerelease', 'rc')) > versionCode('0.19.1-Beta.0'));
});

// scripts/release.js in a copy of its own (a fixed package.json and the files it rewrites), so that what the repo's
// version happens to be — a release or a pre-release — changes nothing here.
function fakeRepo(version) {
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gengis-release-'));
  fs.mkdirSync(path.join(dir, 'scripts')); fs.mkdirSync(path.join(dir, 'js'));
  for (const f of ['scripts/release.js', 'scripts/android-prepare.js']) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'gengis', version }, null, 2));
  fs.writeFileSync(path.join(dir, 'js', 'util.js'), `MB.APP = { name: 'GenGIS', version: '${version}' };\n`);
  fs.writeFileSync(path.join(dir, 'sw.js'), `const VERSION = 'gengis-${version}'; // app version\n`);
  fs.writeFileSync(path.join(dir, 'index.html'), `<div class="ver">Version ${version}</div>\n`);
  const env = { ...process.env };
  delete env.GITHUB_OUTPUT; // (never append to the step's own output file)
  const run = (...a) => {
    const o = { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
    try { return { status: 0, out: require('child_process').execFileSync(process.execPath, [path.join(dir, 'scripts', 'release.js'), ...a], o) }; }
    catch (e) { return { status: e.status, out: (e.stdout || '') + (e.stderr || '') }; }
  };
  return { dir, run, clean: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('a release of a version the Android app could not be built from stops before anything is written', () => {
  const repo = fakeRepo('0.19.0');
  try {
    const bad = repo.run('prerelease', '--pre=preview', '--dry');
    assert.equal(bad.status, 1, 'a dry run fails too, so the workflow never reaches the tag');
    assert.match(bad.out, /Not a version the Android app can be built from/);
    assert.match(bad.out, /must be one of alpha, beta, rc/);
    assert.ok(!/updated package\.json/.test(bad.out), 'and no file was even considered');
    const ok = repo.run('prerelease', '--pre=rc', '--dry');
    assert.equal(ok.status, 0);
    assert.match(ok.out, /0\.19\.0 -> 0\.19\.1-rc\.0/);
    assert.match(ok.out, /Dry run: nothing written, committed or tagged\./);
    assert.equal(JSON.parse(fs.readFileSync(path.join(repo.dir, 'package.json'), 'utf8')).version, '0.19.0', 'a dry run writes nothing');
  } finally { repo.clean(); }
});

test('a release whose Android versionCode would not grow is refused (a label that goes backwards, a number dropped)', () => {
  const repo = fakeRepo('0.19.0-Beta.3');
  try {
    // 0.19.0-Beta.3 is 1900033; these all come out at or below it
    for (const args of [['patch', '--pre=Beta'], ['patch', '--pre=alpha'], ['prerelease', '--pre=alpha']]) {
      const r = repo.run(...args, '--dry');
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.out, /The Android versionCode would not grow: 0\.19\.0-Beta\.3 is 1900033/, args.join(' '));
      assert.match(r.out, /Choose another bump, or a pre-release label that comes after this one/);
    }
    // the ways on from a Beta: the next Beta, an rc, or the release itself
    for (const [args, want] of [[['prerelease'], '0.19.0-Beta.4'], [['prerelease', '--pre=rc'], '0.19.0-rc.0'], [['patch'], '0.19.0'], [['minor'], '0.20.0']]) {
      const r = repo.run(...args, '--dry');
      assert.equal(r.status, 0, args.join(' ') + ': ' + r.out);
      assert.ok(r.out.startsWith('0.19.0-Beta.3 -> ' + want), args.join(' ') + ' -> ' + want + ', got: ' + r.out.split('\n')[0]);
    }
  } finally { repo.clean(); }
});

/* ---------------------------------------------------------------- GenGIS's own plugins in MainActivity */

// Capacitor's own template, as `npx cap add android` writes it.
const TEMPLATE = `package com.luiscintron.gengis;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {}
`;

test('the Android step registers both of GenGIS\'s plugins in the template, and runs twice with the same result', () => {
  assert.deepEqual(PLUGINS, ['CloudPlugin', 'TakPlugin'], 'the plugins in android-src/');
  const once = registerPlugins(TEMPLATE, PLUGINS);
  assert.match(once, /import android\.os\.Bundle;/, 'onCreate needs it');
  assert.match(once, /public void onCreate\(Bundle savedInstanceState\) \{/);
  for (const p of PLUGINS) assert.ok(once.includes(`registerPlugin(${p}.class);`), p + ' is registered');
  assert.ok(once.indexOf('registerPlugin(CloudPlugin.class);') < once.indexOf('super.onCreate'),
    'the plugins are registered before the bridge starts');
  assert.equal(registerPlugins(once, PLUGINS), once, 'running it again changes nothing');
  assert.equal(registerPlugins(registerPlugins(once, PLUGINS), PLUGINS), once);
  for (const p of PLUGINS) {
    assert.equal((once.match(new RegExp('registerPlugin\\(' + p + '\\.class\\)', 'g')) || []).length, 1, p + ' once only');
    assert.ok(fs.existsSync(path.join(ROOT, 'android-src', p + '.java')), 'android-src/' + p + '.java is there to copy');
  }
});

test('a plugin added later is registered beside the ones a project already has, without the template', () => {
  // the project an earlier release's script left behind: CloudPlugin registered, TakPlugin not yet
  const before = `package com.luiscintron.gengis;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CloudPlugin.class); // GenGIS's own (android-src/CloudPlugin.java): before the bridge starts
        super.onCreate(savedInstanceState);
    }
}
`;
  const after = registerPlugins(before, PLUGINS);
  assert.ok(after.includes('registerPlugin(CloudPlugin.class); // GenGIS'), 'the line that was there is left as it is');
  assert.match(after, /\n        registerPlugin\(TakPlugin\.class\);\n        super\.onCreate/, 'and the new one goes beside it');
  assert.equal((after.match(/import android\.os\.Bundle;/g) || []).length, 1, 'the import is not written twice');
  assert.equal(registerPlugins(after, PLUGINS), after, 'and again changes nothing');
  // a MainActivity this script cannot read answers null, so the step stops rather than leaving a plugin out
  assert.equal(registerPlugins('public class MainActivity extends BridgeActivity { void x() {} }', PLUGINS), null);
  const prep = fs.readFileSync(path.join(ROOT, 'scripts', 'android-prepare.js'), 'utf8');
  assert.match(prep, /if \(after == null\) fail\(/);
  assert.match(prep, /for \(const p of PLUGINS\) if \(!activity\.includes\(`registerPlugin\(\$\{p\}\.class\)`\)\) fail\(/,
    'and it checks the file it wrote');
});

test('the Android plugins are Java the workflow builds, and no part of the web app', () => {
  const { webFiles } = require(path.join(ROOT, 'scripts', 'build-web.js'));
  const web = new Set(webFiles());
  for (const p of PLUGINS) assert.ok(!web.has('android-src/' + p + '.java'), p + ' is not served to a browser');
  // the plugin is built on a pull request that touches it (.github/workflows/android.yml)
  const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'android.yml'), 'utf8');
  assert.match(yml, /- 'android-src\/\*\*'/);
  assert.match(yml, /java-version: 21/, 'the JDK the plugins are compiled with');
});

test('the Android project is not published with the site', () => {
  for (const wf of ['.github/workflows/pages.yml', '.github/workflows/release.yml']) {
    const yml = fs.readFileSync(path.join(ROOT, wf), 'utf8');
    const rsync = /rsync[\s\S]*?\.\/ site\//.exec(yml);
    assert.ok(rsync, wf + ': the rsync that assembles the site');
    assert.match(rsync[0], /--exclude 'android-src'/, wf);
    assert.match(rsync[0], /--exclude 'capacitor\.config\.json'/, wf);
  }
});

// The jobs of a workflow as text, keyed by name (a job starts at two spaces of indent under jobs:)
function workflowJobs(file) {
  const yml = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const body = yml.slice(yml.indexOf('\njobs:') + 1);
  const jobs = {};
  let name = null;
  for (const line of body.split('\n')) {
    const start = /^ {2}([\w-]+):\s*$/.exec(line);
    if (start) { name = start[1]; jobs[name] = ''; } else if (name) jobs[name] += line + '\n';
  }
  return jobs;
}

test('the release builds the Android app from the tag, the same way the Android workflow does', () => {
  const android = workflowJobs('.github/workflows/release.yml').android;
  assert.ok(android, 'release.yml has an android job');
  assert.match(android, /needs: version/);
  assert.match(android, /if: needs\.version\.outputs\.released == 'true'/);
  assert.match(android, /ref: \$\{\{ needs\.version\.outputs\.tag \}\}/, 'built from the release tag, like the installers');
  // the steps that make the APK are android.yml's
  const onDemand = workflowJobs('.github/workflows/android.yml').build;
  for (const step of ['node scripts/build-web.js', 'npx cap add android', 'npx cap sync android', 'node scripts/android-prepare.js',
    './gradlew --no-daemon assembleDebug', './gradlew --no-daemon bundleRelease assembleRelease']) {
    assert.ok(onDemand.includes(step), 'android.yml runs ' + step);
    assert.ok(android.includes(step), 'release.yml runs ' + step);
  }
  assert.match(android, /SIGNED: \$\{\{ secrets\.ANDROID_KEYSTORE_BASE64 != '' \}\}/);
  assert.match(android, /if: env\.SIGNED == 'true'/, 'the release build only when the upload key is set');
  assert.match(android, /permissions:\n {6}contents: read/, 'it only builds: the Release is published by the publish job');
  assert.match(android, /trap 'rm -f "\$RUNNER_TEMP\/upload\.jks"' EXIT/, 'the keystore is removed again');
});

test('the release names the Android assets after the version, the signed APK in place of the debug one', () => {
  const collect = /\n      - name: Collect artifacts\n([\s\S]*?)\n      - uses:/.exec(workflowJobs('.github/workflows/release.yml').android);
  assert.ok(collect, 'the android job collects its artifacts');
  const step = collect[1];
  assert.match(step, /VERSION: \$\{\{ needs\.version\.outputs\.version \}\}/, 'the version reaches the shell as an env var');
  assert.ok(!/\$\{\{/.test(step.split('run: |')[1]), 'nothing is interpolated into the script itself');
  assert.match(step, /out\/GenGIS-\$VERSION-android\.apk/);
  assert.match(step, /out\/GenGIS-\$VERSION-android\.aab/);
  assert.match(step, /out\/GenGIS-\$VERSION-android-debug\.apk/);
  // the debug APK is the else branch: a signed build ships the release APK instead
  assert.match(step, /if \[ -f android\/app\/build\/outputs\/apk\/release\/app-release\.apk \][\s\S]*?else\s+cp android\/app\/build\/outputs\/apk\/debug\/app-debug\.apk "out\/GenGIS-\$VERSION-android-debug\.apk"/);
});

test('a failed Android build does not hold back the Release, and nothing is published without a release', () => {
  const jobs = workflowJobs('.github/workflows/release.yml');
  assert.match(jobs.publish, /needs: \[version, build, android\]/);
  // the note about the Android download: only when a debug APK was really attached, and named after that file
  const note = /\n      - name: Android release note\n([\s\S]*?)\n      - uses:/.exec(jobs.publish);
  assert.ok(note, 'the step that writes the note');
  assert.match(note[1], /id: apknote/);
  assert.match(note[1], /ls installers\/GenGIS-\*-android-debug\.apk/, 'it looks at what was downloaded');
  assert.match(note[1], /basename "\$apk"/, 'the name in the note is the attached file\'s own');
  assert.ok(jobs.publish.indexOf('path: installers') < jobs.publish.indexOf('- name: Android release note'),
    'it runs after the download, so the glob sees the files');
  // the heredoc is opened outside the if: a body is always written, so a re-run overwrites it rather than
  // letting the generated notes be appended to the body the last run left behind
  assert.match(note[1], /echo 'body<<APKNOTE_EOF'\n {12}if \[ -n "\$apk" \]; then/);
  assert.match(note[1], /\n {12}else\n {14}echo '<!-- release notes -->'\n {12}fi/, 'an invisible placeholder when there is no note');
  assert.match(note[1], /\*\*Android:\*\*[\s\S]*?\n {12}else/, 'the note itself only in the debug-APK branch');
  assert.ok(!/\*\*Android:\*\*/.test(jobs.publish.replace(note[1], '')), 'the note lives in that step, not in the release body');
  assert.match(jobs.publish, /generate_release_notes: true\n {10}body: \$\{\{ steps\.apknote\.outputs\.body \}\}/);
  assert.ok(!/append_body/.test(jobs.publish), 'no append_body: a re-run would add the note a second time');
  // !cancelled() rather than always(): an android failure still publishes, a cancelled run does not
  assert.match(jobs.publish, /if: \$\{\{ !cancelled\(\) && needs\.version\.outputs\.released == 'true' && needs\.build\.result == 'success' \}\}/);
  assert.ok(!/always\(\)/.test(jobs.publish), 'a cancelled run must not publish a Release');
  // deploy-pages asks publish's own result: without that, a failed android skips the deploy through publish
  assert.match(jobs['deploy-pages'], /needs: \[version, publish\]/);
  assert.match(jobs['deploy-pages'], /if: \$\{\{ !cancelled\(\) && needs\.publish\.result == 'success' \}\}/);
  assert.ok(!/always\(\)/.test(jobs['deploy-pages']), 'a cancelled run must not deploy the site');
});

test('arguments for cmd.exe are quoted when they need it', () => {
  assert.equal(cmdQuote('assembleDebug'), 'assembleDebug');
  assert.equal(cmdQuote('C:\\Program Files\\x\\gradlew.bat'), '"C:\\Program Files\\x\\gradlew.bat"');
  assert.equal(cmdQuote("C:\\it's & more\\"), '"C:\\it\'s & more\\\\"');
});

/* ---------------------------------------------------------------- what the two packages carry */

// The files electron-builder takes by package.json's build.files, whose patterns are all of two kinds: a file, and
// everything under a folder.
function desktopFiles() {
  const { build } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const all = [];
  const walk = dir => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      if (e.isDirectory()) walk(dir + '/' + e.name); else all.push(dir + '/' + e.name);
    }
  };
  for (const p of build.files) {
    if (p.endsWith('/**')) walk(p.slice(0, -3)); else { assert.ok(!/[*{!]/.test(p), 'a pattern this reads: ' + p); all.push(p); }
  }
  return all;
}

// The libraries parts of the map code are adapted from: both licenses ask that their text, whole, goes with the code.
const ADAPTED = {
  leaflet: { sha1: '1b44d37275ae8f58211358cc8fab21fc6965e5db', holder: /Copyright \(c\) 2010-2023, Volodymyr Agafonkin/, name: 'Leaflet',
    files: ['js/mapkit/class.js', 'js/mapkit/geo.js', 'js/mapkit/model.js', 'js/mapkit/control.js', 'js/mapkit/html.js',
      'js/mapkit/draw.js', 'js/edit/core.js', 'js/tiles.js', 'js/scale.js', 'css/app.css'] },
  geoman: { sha1: '72c64f07f74efabf24510100228b1e9226aec0fc', holder: /Copyright \(c\) 2017 Sumit Kumar/, name: 'Leaflet-Geoman',
    files: ['js/mapkit/html.js', 'js/edit/core.js', 'js/edit/text.js'] }
};

test('both packages carry everything the app loads, and no library it does not', () => {
  const { webFiles } = require(path.join(ROOT, 'scripts', 'build-web.js'));
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const shell = /const SHELL = \[([\s\S]*?)\n\];/.exec(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'))[1];
  const loaded = [...html.matchAll(/<script src="([^"]+)">/g), ...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g),
    ...shell.matchAll(/'\.\/([^']+)'/g)].map(m => m[1]);
  assert.ok(loaded.includes('vendor/maplibre/maplibre-gl-csp.js') && loaded.includes('vendor/maplibre/maplibre-gl-csp-worker.js'),
    'the map engine and its worker are among what the app loads');
  for (const [name, files] of [['desktop', desktopFiles()], ['Android', webFiles()]]) {
    const has = new Set(files);
    for (const f of loaded) assert.ok(has.has(f), 'the ' + name + ' package carries ' + f);
    const libraries = [...new Set(files.filter(f => f.startsWith('vendor/')).map(f => f.split('/')[1]))].sort();
    assert.deepEqual(libraries, ['html-to-image', 'maplibre', 'polygon-clipping'], 'the libraries in the ' + name + ' package');
    // each library's own license travels with it
    for (const l of libraries) assert.ok(files.some(f => f.startsWith('vendor/' + l + '/LICENSE')), l + "'s license is in the " + name + ' package');
    // and so do those of the libraries the map code is adapted from
    for (const l of Object.keys(ADAPTED)) assert.ok(has.has('js/mapkit/LICENSE-' + l), l + "'s license is in the " + name + ' package');
  }
});

test('the code adapted from Leaflet and Leaflet-Geoman names them, and their licenses are whole', () => {
  const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  for (const [l, { sha1, holder, name, files }] of Object.entries(ADAPTED)) {
    const file = 'js/mapkit/LICENSE-' + l, text = fs.readFileSync(path.join(ROOT, file));
    assert.match(String(text), holder);
    assert.equal(crypto.createHash('sha1').update(text).digest('hex'), sha1, file + ' is the text as it was published');
    for (const f of files) assert.ok(read(f).includes(file), f + ' names the license of what it holds');
    for (const f of ['README.md', 'index.html']) assert.match(read(f), new RegExp('adapted from[^\\n]*' + name + '\\b(?!-)'), f + ' names ' + name);
  }
});
