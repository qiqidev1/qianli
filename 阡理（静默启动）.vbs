' Qianli silent launcher - starts the local server without a console window,
' then opens the browser. Use this for the desktop shortcut.
Option Explicit
Dim sh, fso, dir
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
sh.Run "cmd /c chcp 65001>nul & node """ & dir & "\start.cjs""", 0, False
