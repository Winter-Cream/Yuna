"""
Application & Window Management Tools for Yuna.
"""
import os
import subprocess
from typing import Dict, Any
from desktop_agent.registry import register, ToolError

APP_COMMANDS = {
    "notepad": "notepad",
    "calc": "calc",
    "calculator": "calc",
    "chrome": "chrome",
    "google chrome": "chrome",
    "brave": "brave",
    "brave browser": "brave",
    "edge": "msedge",
    "microsoft edge": "msedge",
    "cmd": "cmd",
    "command prompt": "cmd",
    "powershell": "powershell",
    "explorer": "explorer",
    "file explorer": "explorer",
    "taskmgr": "taskmgr",
    "task manager": "taskmgr",
    "paint": "mspaint",
    "settings": "ms-settings:",
    "code": "code",
    "vscode": "code",
    "visual studio code": "code",
    "spotify": "spotify",
    "discord": "discord",
    "steam": "steam"
}

@register("openApplication")
def open_application(args: Dict[str, Any]) -> Dict[str, Any]:
    name = (args.get("name") or args.get("app") or "").lower().strip()
    cmd = APP_COMMANDS.get(name, name)
    try:
        subprocess.Popen(f'start "" "{cmd}"', shell=True)
        return {"result": f"Opened application: {name}", "app": name}
    except Exception as e:
        raise ToolError(f"Could not open application '{name}': {str(e)}")

@register("closeApplication")
def close_application(args: Dict[str, Any]) -> Dict[str, Any]:
    name = (args.get("name") or args.get("app") or "").lower().strip()
    if not name.endswith(".exe"):
        name = f"{name}.exe"
    subprocess.run(["taskkill", "/f", "/im", name], capture_output=True)
    return {"result": f"Closed application: {name}"}

@register("minimizeWindow")
def minimize_window(args: Dict[str, Any]) -> Dict[str, Any]:
    subprocess.run(["powershell", "-Command", "$wsh = New-Object -ComObject WScript.Shell; $wsh.SendKeys('% n')"])
    return {"result": "Minimized window."}

@register("maximizeWindow")
def maximize_window(args: Dict[str, Any]) -> Dict[str, Any]:
    subprocess.run(["powershell", "-Command", "$wsh = New-Object -ComObject WScript.Shell; $wsh.SendKeys('% x')"])
    return {"result": "Maximized window."}

@register("closeWindow")
def close_window(args: Dict[str, Any]) -> Dict[str, Any]:
    subprocess.run(["powershell", "-Command", "$wsh = New-Object -ComObject WScript.Shell; $wsh.SendKeys('%{F4}')"])
    return {"result": "Closed active window."}

@register("switchApplication")
def switch_application(args: Dict[str, Any]) -> Dict[str, Any]:
    subprocess.run(["powershell", "-Command", "$wsh = New-Object -ComObject WScript.Shell; $wsh.SendKeys('%{TAB}')"])
    return {"result": "Cycled to next active window."}
