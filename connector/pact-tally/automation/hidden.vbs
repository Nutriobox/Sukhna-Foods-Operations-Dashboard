' Runs a .bat or .js without a window. Waits for a .js, so that Task Scheduler sees when it ends.
Dim a, sh, cmd, i
Set a = WScript.Arguments
If a.Count = 0 Then WScript.Quit 1
Set sh = CreateObject("WScript.Shell")
If LCase(Right(a(0), 3)) = ".js" Then
  cmd = "node """ & a(0) & """"
  For i = 1 To a.Count - 1
    cmd = cmd & " " & a(i)
  Next
  WScript.Quit sh.Run(cmd, 0, True)
End If
sh.Run """" & a(0) & """", 0, False
