import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const load = () => require('../scripts/start-desktop.cjs');
const launcherSource = readFileSync(new URL('../scripts/start-desktop.cjs', import.meta.url), 'utf8');

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'atb source launch '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (name, body) => {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), typeof body === 'string' ? body : JSON.stringify(body));
  };
  for (const folder of ['', 'modules/assistant/']) {
    put(folder + 'package.json', { dependencies: folder ? { '@deepseek-ai/dsh-sdk-client': '0.2.2-rc.5' } : { electron: '45.2.3' } });
    put(folder + 'package-lock.json', { packages: { ['node_modules/' + (folder ? '@deepseek-ai/dsh-sdk-client' : 'electron')]: { version: folder ? '0.2.2-rc.5' : '45.2.3' } } });
  }
  put('desktop/native-launch.cjs', '');
  const calls = [];
  function run(command, args, options) {
    calls.push({ command, args, cwd: options.cwd, env: options.env });
    if (args.includes('ci')) {
      const folder = options.cwd === root ? '' : 'modules/assistant/';
      const lock = JSON.parse(readFileSync(path.join(options.cwd, 'package-lock.json')));
      for (const [name, entry] of Object.entries(lock.packages)) put(folder + name + '/package.json', entry);
    } else if (args.some(arg => arg.endsWith(path.join('electron', 'install.js')))) {
      put('node_modules/electron/dist/electron.exe', 'fixture executable');
      put('node_modules/electron/dist/version', '45.2.3');
      put('node_modules/electron/path.txt', 'electron.exe');
    }
    return { status: 0 };
  }
  return { root, put, calls, run, platform: 'win32', arch: 'x64', nodeVersion: '22.15.0', log() {} };
}

function trackingCheckout(t, files = {}) {
  const context = fixture(t);
  const scratch = mkdtempSync(path.join(tmpdir(), 'atb source upstream '));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const remote = path.join(scratch, 'remote.git');
  const publisher = path.join(scratch, 'publisher');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(scratch, 'gitconfig'), GIT_TERMINAL_PROMPT: '0' };
  const git = (cwd, ...args) => {
    const result = spawnSync('git', ['-c', 'user.name=ATB Test', '-c', 'user.email=atb@example.invalid', ...args], { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    return result.stdout.trim();
  };
  git(scratch, 'init', '--bare', '--initial-branch=published', remote);
  git(context.root, 'init', '--initial-branch=local');
  context.put('.gitignore', 'node_modules/\nlocal-data/\n');
  context.put('scripts/start-desktop.cjs', launcherSource);
  for (const [name, body] of Object.entries(files)) context.put(name, body);
  git(context.root, 'add', '.');
  git(context.root, 'commit', '-m', 'Initial source');
  git(context.root, 'remote', 'add', 'source', remote);
  git(context.root, 'push', '--set-upstream', 'source', 'HEAD:refs/heads/published');
  git(scratch, 'clone', '--quiet', remote, publisher);
  const publish = (filename, content, { force = false } = {}) => {
    const destination = path.join(publisher, filename);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, content);
    git(publisher, 'add', ...(force ? ['-f'] : []), '--', filename);
    git(publisher, 'commit', '-m', 'Update upstream source');
    git(publisher, 'push', '--quiet');
    return git(publisher, 'rev-parse', 'HEAD');
  };
  const logs = [];
  const run = (command, args, options) => command === 'git' ? spawnSync(command, args, options) : context.run(command, args, options);
  return { ...context, env, git, publish, run, logs, log: message => logs.push(message) };
}

test('source startup fetches its configured upstream and runs the updated launcher with the original arguments', t => {
  const context = trackingCheckout(t);
  const { root, git, publish } = context;
  load().prepareDesktop({ ...context, platform: process.platform, arch: process.arch, nodeVersion: process.versions.node });
  publish('desktop/native-launch.cjs', "console.log('updated desktop', ...process.argv.slice(2), process.env.ATB_SOURCE_UPDATE_REEXEC);\n");
  const expected = publish('scripts/start-desktop.cjs', launcherSource + "\nconsole.log('updated launcher');\n");
  const result = spawnSync(process.execPath, ['scripts/start-desktop.cjs', '--isolated'], { cwd: root, env: context.env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  assert.equal(git(root, 'rev-parse', 'HEAD'), expected);
  assert.match(result.stdout, /updated desktop --isolated undefined/);
  assert.match(result.stdout, /updated launcher/);
  assert.equal((result.stdout.match(/Checking for source updates/g) || []).length, 1);
});

test('the Windows service shortcut updates source before opening the workbench and preserves local edits', { skip: process.platform !== 'win32' }, t => {
  const shortcut = readFileSync(new URL('../Start-ATB-Service.cmd', import.meta.url), 'utf8');
  const { root, git, publish, put, env } = trackingCheckout(t, {
    'Start-ATB-Service.cmd': shortcut,
    'server/index.js': "console.log('original service');\n",
  });
  const server = "console.log('updated service', ...process.argv.slice(2), Boolean(process.env.ATB_DATA_DIR));\n";
  publish('server/index.js', server);
  const expected = publish('Start-ATB-Service.cmd', '@rem Updated shortcut\n' + shortcut);
  const launch = () => {
    const result = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'Start-ATB-Service.cmd'], { cwd: root, env, encoding: 'utf8', timeout: 20000 });
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    return result.stdout;
  };
  assert.match(launch(), /updated service --open-workbench true/);
  assert.equal(git(root, 'rev-parse', 'HEAD'), expected);
  const newer = publish('server/index.js', "console.log('newer service');\n");
  put('local-work.txt', 'untracked fixture\n');
  const output = launch();
  assert.match(output, /Local changes/);
  assert.match(output, /updated service --open-workbench true/);
  assert.equal(git(root, 'rev-parse', '@{upstream}'), newer);
  assert.equal(git(root, 'rev-parse', 'HEAD'), expected);
  assert.equal(readFileSync(path.join(root, 'local-work.txt'), 'utf8'), 'untracked fixture\n');
});

test('source startup preserves local edits and still starts with the current checkout', t => {
  const context = trackingCheckout(t);
  const { root, git, publish, put, logs, calls } = context;
  const before = git(root, 'rev-parse', 'HEAD');
  const upstream = publish('desktop/native-launch.cjs', 'upstream launcher\n');
  put('desktop/native-launch.cjs', 'local launcher\n');
  put('local-work.txt', 'untracked fixture\n');
  load().startDesktop(context);
  assert.equal(git(root, 'rev-parse', 'HEAD'), before);
  assert.equal(git(root, 'rev-parse', '@{upstream}'), upstream);
  assert.equal(readFileSync(path.join(root, 'desktop/native-launch.cjs'), 'utf8'), 'local launcher\n');
  assert.equal(readFileSync(path.join(root, 'local-work.txt'), 'utf8'), 'untracked fixture\n');
  assert.match(logs.join('\n'), /Local changes/);
  assert.ok(calls.at(-1).args[0].endsWith('native-launch.cjs'));
});

test('source startup falls back when diverged or when fetch fails', t => {
  const context = trackingCheckout(t);
  const { root, git, publish, put, logs, calls } = context;
  publish('desktop/native-launch.cjs', 'upstream launcher\n');
  put('local-work.txt', 'local commit\n');
  git(root, 'add', 'local-work.txt');
  git(root, 'commit', '-m', 'Keep local changes');
  const before = git(root, 'rev-parse', 'HEAD');
  load().startDesktop(context);
  assert.match(logs.join('\n'), /have diverged/);
  assert.ok(calls.at(-1).args[0].endsWith('native-launch.cjs'));
  git(root, 'remote', 'set-url', 'source', path.join(root, 'missing-remote.git'));
  logs.length = 0;
  calls.length = 0;
  load().startDesktop(context);
  assert.equal(git(root, 'rev-parse', 'HEAD'), before);
  assert.match(logs.join('\n'), /Could not fetch source updates/);
  assert.ok(calls.at(-1).args[0].endsWith('native-launch.cjs'));
});

test('source startup never replaces ignored local data when upstream starts tracking the same file', t => {
  const context = trackingCheckout(t);
  const { root, git, publish, put, logs, calls } = context;
  const before = git(root, 'rev-parse', 'HEAD');
  publish('local-data/settings.txt', 'public default\n', { force: true });
  put('local-data/settings.txt', 'private fixture\n');
  load().startDesktop(context);
  assert.equal(git(root, 'rev-parse', 'HEAD'), before);
  assert.equal(readFileSync(path.join(root, 'local-data/settings.txt'), 'utf8'), 'private fixture\n');
  assert.match(logs.join('\n'), /Could not fast-forward/);
  assert.ok(calls.at(-1).args[0].endsWith('native-launch.cjs'));
});

test('fresh source checkout prepares both locked installations and Electron before starting DSH', t => {
  const context = fixture(t);
  load().startDesktop({ ...context, args: ['--isolated'] });
  assert.equal(context.calls.filter(call => call.args.includes('ci')).length, 2);
  assert.deepEqual(context.calls.filter(call => call.args.includes('ci')).map(call => call.cwd), [context.root, path.join(context.root, 'modules/assistant')]);
  assert.ok(context.calls.some(call => call.args.some(arg => arg.endsWith(path.join('electron', 'install.js')))));
  const last = context.calls.at(-1);
  assert.deepEqual(last.args, [path.join(context.root, 'desktop/native-launch.cjs'), '--isolated']);
  assert.equal(last.env.ATB_NATIVE_ASSISTANT, '1');
  assert.equal(context.calls.some(call => call.args.some(arg => /\.exe$/.test(arg))), false, 'no fallback to an old packaged program');
});

test('repeat launch reuses dependencies and an assistant lock change reinstalls only that module', t => {
  const context = fixture(t);
  const { prepareDesktop } = load();
  prepareDesktop(context);
  context.calls.length = 0;
  prepareDesktop(context);
  assert.equal(context.calls.length, 0);
  const file = path.join(context.root, 'modules/assistant/package-lock.json');
  const lock = JSON.parse(readFileSync(file)); lock.fixtureRevision = 2;
  context.put('modules/assistant/package-lock.json', lock);
  prepareDesktop(context);
  assert.equal(context.calls.length, 1);
  assert.equal(context.calls[0].cwd, path.join(context.root, 'modules/assistant'));
});

test('missing dependency and missing Electron are repaired despite a matching setup stamp', t => {
  const context = fixture(t);
  const { prepareDesktop } = load();
  prepareDesktop(context); context.calls.length = 0;
  rmSync(path.join(context.root, 'modules/assistant/node_modules/@deepseek-ai/dsh-sdk-client'), { recursive: true });
  rmSync(path.join(context.root, 'node_modules/electron/path.txt'));
  prepareDesktop(context);
  assert.equal(context.calls.filter(call => call.args.includes('ci')).length, 1);
  assert.equal(context.calls.filter(call => call.args.some(arg => arg.endsWith(path.join('electron', 'install.js')))).length, 1);
});

test('a failed install never launches or marks setup complete, and next launch can retry', t => {
  const context = fixture(t);
  const run = context.run;
  assert.throws(() => load().startDesktop({ ...context, run: () => ({ status: 1 }), args: [] }), /npm|install|安装/i);
  assert.equal(existsSync(path.join(context.root, 'node_modules/.atb-source-lock')), false);
  load().startDesktop({ ...context, run, args: [] });
  assert.ok(context.calls.at(-1).args[0].endsWith('native-launch.cjs'));
});

test('setup-only never opens an account and missing assistant source never falls back to ATB', t => {
  const context = fixture(t);
  load().startDesktop({ ...context, args: ['--setup-only'] });
  assert.equal(context.calls.some(call => call.args.some(arg => arg.endsWith('native-launch.cjs'))), false);
  rmSync(path.join(context.root, 'modules/assistant'), { recursive: true });
  context.calls.length = 0;
  assert.throws(() => load().startDesktop({ ...context, args: [] }), /assistant|助手|source|源码/i);
  assert.equal(context.calls.length, 0);
});

test('old Node and unknown options fail before installing or opening a profile', t => {
  const context = fixture(t);
  assert.throws(() => load().startDesktop({ ...context, nodeVersion: '20.19.0', args: [] }), /22/);
  assert.throws(() => load().startDesktop({ ...context, args: ['--unknown'] }), /Usage|参数/);
  assert.equal(context.calls.length, 0);
});

test('an installer exit code cannot hide an incomplete Electron runtime', t => {
  const context = fixture(t);
  const run = (command, args, options) => args.some(arg => arg.endsWith(path.join('electron', 'install.js')))
    ? { status: 0 } : context.run(command, args, options);
  assert.throws(() => load().startDesktop({ ...context, run, args: [] }), /Electron.*incomplete|Electron.*完整/);
  assert.equal(context.calls.some(call => call.args.some(arg => arg.endsWith('native-launch.cjs'))), false);
});


test('Electron network failure retries another source without reinstalling completed dependencies', t => {
  const context = fixture(t);
  load().prepareDesktop(context);
  rmSync(path.join(context.root, 'node_modules/electron/dist'), { recursive: true });
  rmSync(path.join(context.root, 'node_modules/electron/path.txt'));
  context.calls.length = 0;
  const downloads = [];
  const run = (command, args, options) => {
    if (args.some(arg => arg.endsWith(path.join('electron', 'install.js')))) {
      downloads.push(options);
      if (downloads.length === 1) return { status: 1 }; // user's fetch failed
    }
    return context.run(command, args, options);
  };
  load().startDesktop({ ...context, env: {}, run, args: [] });
  assert.equal(downloads.length, 2);
  assert.equal(downloads[0].env.ELECTRON_MIRROR, 'https://npmmirror.com/mirrors/electron/');
  assert.equal(downloads[0].env.ELECTRON_CUSTOM_DIR, '{{ version }}');
  assert.equal(downloads[1].env.ELECTRON_MIRROR, undefined, 'fallback is official GitHub');
  assert.ok(downloads.every(item => item.timeout > 0 && item.timeout <= 300000));
  assert.equal(context.calls.filter(call => call.args.includes('ci')).length, 0);
  assert.ok(context.calls.at(-1).args[0].endsWith('native-launch.cjs'));
});

test('failed Electron sources stop before desktop and remain retryable next launch', t => {
  const context = fixture(t), attempts = [];
  const run = (command, args, options) => {
    if (args.some(arg => arg.endsWith(path.join('electron', 'install.js')))) {
      attempts.push(options);
      return { error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }), status: null };
    }
    return context.run(command, args, options);
  };
  assert.throws(() => load().startDesktop({ ...context, env: {}, run, args: [] }), /Electron.*download|Electron.*下载/i);
  assert.equal(attempts.length, 2);
  assert.equal(context.calls.some(call => call.args.some(arg => arg.endsWith('native-launch.cjs'))), false);
  context.calls.length = 0;
  load().startDesktop({ ...context, env: {}, args: [] });
  assert.equal(context.calls.filter(call => call.args.includes('ci')).length, 0);
  assert.ok(context.calls.at(-1).args[0].endsWith('native-launch.cjs'));
});

test('custom Electron mirrors are retained and remote checksum overrides never replace package hashes', t => {
  const context = fixture(t), attempts = [];
  const env = { npm_config_electron_mirror: 'https://example.invalid/electron/', ELECTRON_CUSTOM_DIR: 'custom', electron_use_remote_checksums: '1', npm_config_electron_use_remote_checksums: '1' };
  const run = (command, args, options) => {
    if (args.some(arg => arg.endsWith(path.join('electron', 'install.js')))) {
      attempts.push(options.env);
      if (attempts.length === 1) return { status: 1 };
    }
    return context.run(command, args, options);
  };
  load().startDesktop({ ...context, env, run, args: [] });
  assert.equal(attempts.length, 2);
  for (const item of attempts) {
    assert.equal(item.npm_config_electron_mirror, env.npm_config_electron_mirror);
    assert.equal(item.ELECTRON_MIRROR, undefined);
    assert.equal(item.ELECTRON_CUSTOM_DIR, 'custom');
    assert.equal(item.electron_use_remote_checksums, undefined);
    assert.equal(item.npm_config_electron_use_remote_checksums, undefined);
  }
  assert.equal(env.electron_use_remote_checksums, '1', 'caller environment is not mutated');
});

test('Windows npm setup never passes an argument array with shell true', t => {
  const context = fixture(t), optionsSeen = [];
  const run = (command, args, options) => {
    optionsSeen.push({ command, args, shell: options.shell });
    return context.run(command, args, options);
  };
  load().prepareDesktop({ ...context, run });
  assert.ok(optionsSeen.every(call => !(call.shell && call.args.length)), 'avoids Node DEP0190');
});
