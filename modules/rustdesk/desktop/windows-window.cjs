const path = require('node:path');
const childProcess = require('node:child_process');

const findWindowScript = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class RustDeskWindow {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string className, string title);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string title);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")]
    public static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr window);
}
'@
function Find-RustDeskWindow {
    $window = [RustDeskWindow]::FindWindow('FLUTTER_RUNNER_WIN32_WINDOW', 'RustDesk')
    if ($window -eq [IntPtr]::Zero) { return [IntPtr]::Zero }
    [uint32]$windowProcessId = 0
    [void][RustDeskWindow]::GetWindowThreadProcessId($window, [ref]$windowProcessId)
    $client = Get-Process -Id $windowProcessId -ErrorAction SilentlyContinue
    if (!$client -or $client.ProcessName -notmatch '^rustdesk(?:[-_].+)?$') { return [IntPtr]::Zero }
    return $window
}
`;

const restoreScript = findWindowScript + `
$window = Find-RustDeskWindow
if ($window -eq [IntPtr]::Zero) { exit 3 }
if ([RustDeskWindow]::IsIconic($window)) {
    $showCommand = 9 # SW_RESTORE
} else {
    $showCommand = 5 # SW_SHOW
}
[void][RustDeskWindow]::ShowWindowAsync($window, $showCommand)
$deadline = [DateTime]::UtcNow.AddSeconds(2)
while (![RustDeskWindow]::IsWindowVisible($window) -or [RustDeskWindow]::IsIconic($window)) {
    if ((Find-RustDeskWindow) -ne $window) { exit 3 }
    if ([DateTime]::UtcNow -ge $deadline) { exit 4 }
    Start-Sleep -Milliseconds 50
}
[void][RustDeskWindow]::SetForegroundWindow($window)
`;

// The Windows Flutter runner exposes the service link through MSAA. Invoking
// its default action uses RustDesk's normal service flow and keeps focus and
// pointer position independent of the control's layout.
const enableIncomingScript = findWindowScript + `
Add-Type -AssemblyName Accessibility
Add-Type -ReferencedAssemblies Accessibility -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Accessibility;

public static class RustDeskStartService {
    [DllImport("oleacc.dll")]
    private static extern int AccessibleObjectFromWindow(IntPtr window, uint objectId,
        ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IAccessible accessible);

    public static bool TryInvoke(IntPtr window) {
        const uint clientObject = 0xfffffffc;
        var iid = typeof(IAccessible).GUID;
        IAccessible root;
        int remaining = 500;
        return AccessibleObjectFromWindow(window, clientObject, ref iid, out root) == 0
            && InvokeStartService(root, 0, 0, ref remaining);
    }

    private static bool InvokeStartService(IAccessible node, int childId, int depth, ref int remaining) {
        if (node == null || depth > 18 || --remaining < 0) return false;
        string name = null;
        try { name = node.get_accName(childId); }
        catch (COMException) {}
        if (String.Equals(name, "Start service", StringComparison.OrdinalIgnoreCase)
                || name == "启动服务" || name == "啟動服務") {
            const int unavailableOrHidden = 0x1 | 0x8000 | 0x10000;
            if ((Convert.ToInt32(node.get_accState(childId)) & unavailableOrHidden) != 0) return false;
            node.accDoDefaultAction(childId);
            return true;
        }
        if (childId != 0) return false;
        int childCount = node.accChildCount;
        for (int i = 1; i <= childCount && remaining > 0; ++i) {
            IAccessible child = null;
            try { child = node.get_accChild(i) as IAccessible; }
            catch (COMException) {}
            if (child != null) {
                if (InvokeStartService(child, 0, depth + 1, ref remaining)) return true;
            } else if (InvokeStartService(node, i, depth + 1, ref remaining)) {
                return true;
            }
        }
        return false;
    }
}
'@
$deadline = [DateTime]::UtcNow.AddSeconds(8)
do {
    $window = Find-RustDeskWindow
    if ($window -ne [IntPtr]::Zero -and [RustDeskWindow]::IsWindowVisible($window)) {
        $view = [RustDeskWindow]::FindWindowEx($window, [IntPtr]::Zero, 'FLUTTERVIEW', [NullString]::Value)
        if ($view -ne [IntPtr]::Zero -and [RustDeskStartService]::TryInvoke($view)) { exit 0 }
    }
    Start-Sleep -Milliseconds 200
} while ([DateTime]::UtcNow -lt $deadline)
exit 3
`;

function runWindowScript(script, timeout, failure, signal) {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  if (!/^[a-z]:\\/i.test(systemRoot)) return Promise.reject(failure());
  const powershell = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    childProcess.execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { shell: false, windowsHide: true, timeout, maxBuffer: 4096, signal }, error => {
        if (!error) return resolve(true);
        if (error.code === 3) return resolve(false);
        reject(failure());
      });
  });
}

function restoreWindowsWindow(signal) {
  return runWindowScript(restoreScript, 8000, () => Error('无法恢复 RustDesk 窗口，请从任务栏或托盘打开'), signal);
}

function enableWindowsIncoming(signal) {
  return runWindowScript(enableIncomingScript, 11000, () => Error('无法调用 RustDesk 的启动服务操作'), signal);
}

module.exports = { restoreWindowsWindow, enableWindowsIncoming };
