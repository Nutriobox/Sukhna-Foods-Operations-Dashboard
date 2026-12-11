# Sends a file to a Windows printer as RAW data (TSPL for the TSC label printer). Prints "OK <bytes>".
param([Parameter(Mandatory)][string]$Printer, [Parameter(Mandatory)][string]$File)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class RawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] public static extern int StartDocPrinter(IntPtr h, int l, DOCINFO di);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] public static extern bool WritePrinter(IntPtr h, byte[] b, int n, out int w);
  public static int Send(string printer, byte[] data) {
    IntPtr h; if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Exception("printer not found: " + printer);
    try {
      var di = new DOCINFO { pDocName = "FG print", pDataType = "RAW" };
      int job = StartDocPrinter(h, 1, di);
      if (job == 0) throw new Exception("StartDocPrinter failed " + Marshal.GetLastWin32Error());
      StartPagePrinter(h); int w; bool ok = WritePrinter(h, data, data.Length, out w); EndPagePrinter(h); EndDocPrinter(h);
      if (!ok || w != data.Length) throw new Exception("WritePrinter failed " + Marshal.GetLastWin32Error());
      return job;
    } finally { ClosePrinter(h); }
  }
}
"@
$bytes = [System.IO.File]::ReadAllBytes($File)
$job = [RawPrint]::Send($Printer, $bytes)
# 2026-12-11: the TSC dropped off USB ("Unknown USB Device") and Windows only queued the labels, yet
# they were reported printed. A label counts as printed only when the printer takes the job from the
# queue; otherwise the job is removed (so it cannot print twice later) and the reason is given.
$end = (Get-Date).AddSeconds(25)
while ((Get-Date) -lt $end) {
  $j = Get-PrintJob -PrinterName $Printer -ID $job -ErrorAction SilentlyContinue
  if (-not $j) { "OK $($bytes.Length)"; exit 0 }
  if ([string]$j.JobStatus -match 'Error|Offline|PaperOut|UserIntervention') { break }
  Start-Sleep -Milliseconds 700
}
$st = [string]$j.JobStatus
Remove-PrintJob -PrinterName $Printer -ID $job -ErrorAction SilentlyContinue
$usb = Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -match 'Unknown USB Device' -and $_.Status -ne 'OK' }
if ($usb) { "ERR the printer is not connected (Windows shows 'Unknown USB Device'): switch it off, re-plug the USB cable, switch it on"; exit 1 }
"ERR the printer did not take the job in 25 s (status '$st'): is it switched on, connected and loaded with labels or paper?"; exit 1
