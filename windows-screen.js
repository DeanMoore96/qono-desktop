"use strict";

// Windows UI Automation read + SendInput. No SetWindowsHookEx and no
// cross-process SendMessage. The caller writes this to a temp file and passes
// the action as a JSON file so the typed text is not on the command line.
const WINDOWS_SCREEN_SCRIPT = `
param([Parameter(Mandatory = $true)][string]$InputPath)
$ErrorActionPreference = "Stop"

function Emit($obj) {
  $obj | ConvertTo-Json -Compress -Depth 6
  exit 0
}

try {
  $req = Get-Content -Raw -Path $InputPath | ConvertFrom-Json
} catch {
  Emit @{ ok = $false; code = "bad-input"; detail = "Qono could not read that action." }
}

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class QonoWin32 {
  public const int INPUT_MOUSE = 0;
  public const int INPUT_KEYBOARD = 1;
  public const uint KEYEVENTF_KEYUP = 0x0002;
  public const uint KEYEVENTF_UNICODE = 0x0004;
  public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  public const uint MOUSEEVENTF_LEFTUP = 0x0004;
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public INPUTUNION u;
  }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int cb);
  public static void ClickAt(int x, int y) {
    SetCursorPos(x, y);
    INPUT[] inputs = new INPUT[2];
    inputs[0].type = INPUT_MOUSE;
    inputs[0].u.mi.dwFlags = MOUSEEVENTF_LEFTDOWN;
    inputs[1].type = INPUT_MOUSE;
    inputs[1].u.mi.dwFlags = MOUSEEVENTF_LEFTUP;
    SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
  }
  public static uint TypeText(string text) {
    uint sent = 0;
    int size = Marshal.SizeOf(typeof(INPUT));
    foreach (char c in text) {
      INPUT[] inputs = new INPUT[2];
      inputs[0].type = INPUT_KEYBOARD;
      inputs[0].u.ki.wScan = c;
      inputs[0].u.ki.dwFlags = KEYEVENTF_UNICODE;
      inputs[1].type = INPUT_KEYBOARD;
      inputs[1].u.ki.wScan = c;
      inputs[1].u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
      sent += SendInput(2, inputs, size);
    }
    return sent;
  }
}
"@

function Test-SelfHwnd([string]$hwnd) {
  if (-not $req.self) { return $false }
  foreach ($id in @($req.self)) {
    if ("$id" -eq "$hwnd") { return $true }
  }
  return $false
}

function Get-StoredHwnd {
  if (-not $req.store -or -not (Test-Path -LiteralPath $req.store)) { return "" }
  return (Get-Content -Raw -LiteralPath $req.store).Trim()
}

function Save-Hwnd([string]$hwnd) {
  if (-not $req.store) { return }
  $dir = Split-Path -Parent $req.store
  if ($dir) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  Set-Content -LiteralPath $req.store -Value $hwnd -Encoding ascii
}

if ($req.command -eq "remember") {
  $fg = [QonoWin32]::GetForegroundWindow().ToInt64().ToString()
  if (-not (Test-SelfHwnd $fg)) { Save-Hwnd $fg }
  Emit @{ ok = $true; code = "remembered"; detail = "Target noted." }
}

$stored = Get-StoredHwnd
if ($req.command -eq "click-point") {
  $x = [int]$req.x
  $y = [int]$req.y
  [QonoWin32]::ClickAt($x, $y)
  Emit @{ ok = $true; code = "clicked"; detail = "Clicked the spot you selected." }
}

if ($req.command -ne "click-focused" -and $req.command -ne "type") {
  Emit @{ ok = $false; code = "unsupported"; detail = "Qono cannot do that action." }
}

if (-not $stored -or (Test-SelfHwnd $stored)) {
  Emit @{ ok = $false; code = "refused-self"; detail = "Point Qono at another app first. Click that app, then try again." }
}
$hwnd = New-Object IntPtr ([int64]$stored)
$brought = [QonoWin32]::SetForegroundWindow($hwnd)
Start-Sleep -Milliseconds 160
if (-not $brought) {
  Emit @{ ok = $false; code = "foreground-blocked"; detail = "That window did not come forward. If it is running as administrator, Qono cannot control it." }
}

$refused = "(?i)(password|passcode|\\bpin\\b|credit card|user account control|windows security)"
$focused = $null
$title = ""
$password = $false
try {
  Add-Type -AssemblyName UIAutomationClient | Out-Null
  Add-Type -AssemblyName UIAutomationTypes | Out-Null
  $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
  if ($focused) {
    $password = [bool]$focused.Current.IsPassword
    $title = [string]$focused.Current.Name
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $node = $focused
    $steps = 0
    while ($node -and $steps -lt 12) {
      $steps += 1
      if ($node.Current.ControlType -eq [System.Windows.Automation.ControlType]::Window) {
        if ($node.Current.Name) { $title = [string]$node.Current.Name }
        break
      }
      $node = $walker.GetParent($node)
    }
  }
} catch {
  $focused = $null
}

if ($password -or ($title -and [regex]::IsMatch($title, $refused))) {
  Emit @{ ok = $false; code = "refused-surface"; detail = "Qono will not click or type in a password, payment, or system security window." }
}

if ($req.command -eq "click-focused") {
  $invoked = $false
  try {
    if ($focused) {
      $pattern = $focused.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
      if ($pattern) { $pattern.Invoke(); $invoked = $true }
    }
  } catch { $invoked = $false }
  if (-not $invoked -and $focused) {
    $rect = $focused.Current.BoundingRectangle
    if ($rect.Width -ge 2 -and $rect.Height -ge 2) {
      $cx = [int]($rect.X + ($rect.Width / 2))
      $cy = [int]($rect.Y + ($rect.Height / 2))
      [QonoWin32]::ClickAt($cx, $cy)
      $invoked = $true
    }
  }
  if (-not $invoked) {
    Emit @{ ok = $false; code = "no-target"; detail = "Qono could not find a control to click in that app." }
  }
  Emit @{ ok = $true; code = "clicked"; detail = "Clicked the focused control." }
}

if ($req.command -eq "type") {
  $text = [string]$req.text
  if ([string]::IsNullOrWhiteSpace($text)) {
    Emit @{ ok = $false; code = "empty-text"; detail = "Enter the text to type." }
  }
  $sent = [QonoWin32]::TypeText($text)
  if ($sent -lt 1) {
    Emit @{ ok = $false; code = "input-failed"; detail = "That window did not accept typing. If it is running as administrator, Qono cannot type into it." }
  }
  Emit @{ ok = $true; code = "typed"; detail = "Typed into the other app." }
}

Emit @{ ok = $false; code = "unsupported"; detail = "Qono cannot do that action." }
`;

function parseActionResult(stdout) {
  const lines = String(stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith("{")) continue;
    try {
      const data = JSON.parse(lines[i]);
      if (data && typeof data.ok === "boolean" && typeof data.code === "string") return data;
    } catch {
      // Keep scanning. PowerShell sometimes prints a warning before the JSON.
    }
  }
  return null;
}

module.exports = { WINDOWS_SCREEN_SCRIPT, parseActionResult };
