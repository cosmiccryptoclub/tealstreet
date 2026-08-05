Add-Type @"
using System;
using System.Runtime.InteropServices;

public class WinAPI
{
    [DllImport("user32.dll")]
    public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);
}
"@

$exe = "$env:LOCALAPPDATA\Programs\TealstreetV3\TealstreetV3.exe"
$procName = "TealstreetV3"

$proc = Get-Process -Name $procName -ErrorAction SilentlyContinue | Select-Object -First 1

if (-not $proc)
{
    $proc = Start-Process $exe -PassThru

    do {
        Start-Sleep -Milliseconds 200
        $proc.Refresh()
    } until ($proc.MainWindowHandle -ne 0)
}
else
{
    $proc.Refresh()
}

$hwnd = $proc.MainWindowHandle

if ($hwnd -ne 0)
{
    # Restore only if minimized
    if ([WinAPI]::IsIconic($hwnd))
    {
        [WinAPI]::ShowWindowAsync($hwnd, 9) | Out-Null
    }

    [WinAPI]::SetForegroundWindow($hwnd) | Out-Null
}
