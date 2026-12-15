"""Windows regression for portable cold startup and hidden-window recovery."""
import argparse
import ctypes
import hashlib
import json
import re
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import uuid

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--runtime', type=Path, required=True)
parser.add_argument('--makensis', type=Path)
args = parser.parse_args()
source = Path(__file__).resolve().parents[2]
powershell = r'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
csc = r'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
user32 = ctypes.WinDLL('user32', use_last_error=True)
user32.IsWindowVisible.argtypes = [ctypes.c_void_p]
user32.ShowWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
user32.GetClassNameW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
with tempfile.TemporaryDirectory(prefix='ATB-RD-resume-') as temporary:
    root = Path(temporary)
    client = root / 'client'
    shutil.copytree(args.runtime, client)
    title = 'ATB-resume-test-' + uuid.uuid4().hex
    fixture = root / 'fixture.cs'
    fixture.write_text('''using System; using System.IO; using System.Drawing;
using System.Windows.Forms; using System.Runtime.InteropServices;
class Fixture : Form {
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr LoadLibrary(string p);
 [STAThread] static void Main(string[] args) {
  if (args.Length>0 && args[0]=="--tray") { File.AppendAllText("tray-requested.txt", "tray\\n"); return; }
  File.WriteAllText("main-pid.txt", System.Diagnostics.Process.GetCurrentProcess().Id.ToString());
  File.WriteAllLines("main-args.txt", args);
  if (LoadLibrary("librustdesk.dll")==IntPtr.Zero) Environment.Exit(2);
  if (File.Exists("cold-start.txt")) System.Threading.Thread.Sleep(2000);
  Application.Run(new Fixture());
 }
 Fixture() { Text="TITLE"; Size=new Size(260,80); }
 protected override void OnShown(EventArgs e) {
  base.OnShown(e);
  if (!File.Exists("cold-start.txt")) Hide();
  File.WriteAllText("ready.txt", Handle.ToInt64().ToString());
 }
 protected override void OnFormClosing(FormClosingEventArgs e) { e.Cancel=true; Hide(); }
}'''.replace('TITLE', title), encoding='utf-8')
    (client / 'rustdesk.exe').unlink()
    subprocess.run([csc, '/nologo', '/target:winexe', '/platform:x64',
                    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll',
                    '/out:' + str(client / 'rustdesk.exe'), str(fixture)], check=True)
    files = [{'path': name, 'sha256': hashlib.sha256((client / name).read_bytes()).hexdigest()}
             for name in ('rustdesk.exe', 'librustdesk.dll')]
    (root / 'P2P-build.json').write_text(json.dumps({'version': '1.5.3-atb.p2p1', 'files': files}))
    process = subprocess.Popen([str(client / 'rustdesk.exe')], cwd=client)
    try:
        deadline = time.monotonic() + 15
        while not (client / 'ready.txt').exists() and time.monotonic() < deadline:
            assert process.poll() is None, 'Fixture exited before creating its window'
            time.sleep(.05)
        hwnd = int((client / 'ready.txt').read_text())
        window_class = ctypes.create_unicode_buffer(256)
        assert user32.GetClassNameW(hwnd, window_class, 256)
        script = (source / 'atb/Start-ATB-RustDesk.ps1').read_text(encoding='utf-8-sig')
        # A unique fixture window keeps the user's real remote session untouched.
        script = script.replace("'FLUTTER_RUNNER_WIN32_WINDOW', 'RustDesk'",
                                repr(window_class.value) + ', ' + repr(title))
        launcher = root / 'Start-ATB-RustDesk.ps1'
        launcher.write_text(script, encoding='utf-8-sig')
        run = subprocess.run([powershell, '-NoProfile', '-ExecutionPolicy', 'Bypass',
                              '-File', str(launcher)], capture_output=True, text=True, timeout=25)
        assert run.returncode == 0, 'Hidden running client must resume: ' + run.stderr
        assert user32.IsWindowVisible(hwnd), 'Main window was not restored'
        assert process.poll() is None, 'Existing client was terminated'
        assert json.loads(run.stdout)['resumed'], 'Launcher did not reuse the client'
        deadline = time.monotonic() + 3
        while not (client / 'tray-requested.txt').exists() and time.monotonic() < deadline:
            time.sleep(.05)
        assert (client / 'tray-requested.txt').exists(), 'Native tray was not requested'
        print(json.dumps({'case': 'hidden-client-resumes-with-tray', 'passed': True}))
        if args.makensis:
            user32.ShowWindow(hwnd, 0)  # Flutter's close handler hides its native window.
            deadline = time.monotonic() + 3
            while user32.IsWindowVisible(hwnd) and time.monotonic() < deadline:
                time.sleep(.05)
            assert not user32.IsWindowVisible(hwnd)
            exe = root / 'resume.exe'
            nsi = (source / 'atb/windows/one-click.nsi').read_text(encoding='utf-8')
            nsi = re.sub(r'(?m)^\s*MessageBox .*$',
                         lambda _: '\n    FileOpen $8 "' + str(root / 'failure.txt') + '" w\n'
                         '    FileWrite $8 "$INSTDIR|$0|$1"\n    FileClose $8', nsi)
            (root / 'fixture.nsi').write_text(nsi, encoding='utf-8-sig')
            subprocess.run([str(args.makensis), '/V2', '/DOUTPUT_EXE=' + str(exe),
                            '/DPACKAGE_DIR=' + str(root), '/DCLIENT_VERSION=1.5.3-atb.p2p1',
                            '/DCLIENT_ICON=' + str(source / 'flutter/windows/runner/resources/app_icon.ico'),
                            '/DLAUNCHER_SCRIPT=' + str(launcher),
                            str(root / 'fixture.nsi')], check=True)
            before = (client / 'rustdesk.exe').stat().st_mtime_ns
            # NSIS /D= must be last and unquoted, even for paths containing spaces.
            command = '"' + str(exe) + '" /D=' + str(root)
            run = subprocess.run(command, timeout=25)
            deadline = time.monotonic() + 3
            while not user32.IsWindowVisible(hwnd) and time.monotonic() < deadline:
                time.sleep(.05)
            failure = (root / 'failure.txt').read_bytes() if (root / 'failure.txt').exists() else b''
            assert run.returncode == 0 and user32.IsWindowVisible(hwnd), (run.returncode, failure)
            assert process.poll() is None
            assert (client / 'rustdesk.exe').stat().st_mtime_ns == before, 'Running files were rewritten'
            print(json.dumps({'case': 'exe-reopens-without-extracting-over-live-client', 'passed': True}))
        user32.ShowWindow(hwnd, 0)
        run = subprocess.run([powershell, '-NoProfile', '-ExecutionPolicy', 'Bypass',
                              '-File', str(launcher), '-ResumeOnly', '-PackageDirectory', str(root / 'different')],
                             capture_output=True, text=True, timeout=25)
        assert run.returncode != 0 and not user32.IsWindowVisible(hwnd)
        assert process.poll() is None, 'Unrelated client must remain untouched'
        print(json.dumps({'case': 'different-client-is-not-adopted-or-terminated', 'passed': True}))
    finally:
        if process.poll() is None:
            process.terminate()
        process.wait(timeout=10)

    (client / 'cold-start.txt').touch()
    (client / 'ready.txt').unlink()
    (client / 'main-pid.txt').unlink()
    try:
        run = subprocess.run([powershell, '-NoProfile', '-ExecutionPolicy', 'Bypass',
                              '-File', str(launcher)], capture_output=True, text=True, timeout=35)
        assert run.returncode == 0, 'Cold client must start: ' + run.stderr
        assert not json.loads(run.stdout)['resumed'], 'Launcher did not cold start the client'
        assert not (client / 'main-args.txt').read_text().splitlines(), 'Cold startup must use native defaults'
        assert (client / 'ready.txt').exists(), 'Launcher finished before the main window opened'
        assert user32.IsWindowVisible(int((client / 'ready.txt').read_text()))
        print(json.dumps({'case': 'cold-client-uses-native-defaults-and-opens-window', 'passed': True}))
    finally:
        if (client / 'main-pid.txt').exists():
            fixture_pid = (client / 'main-pid.txt').read_text()
            subprocess.run(['taskkill', '/PID', fixture_pid, '/F'], capture_output=True, check=True)
