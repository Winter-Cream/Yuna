"""
PC Control & Hardware Tools (Volume, Brightness) for Yuna.
"""
import subprocess
import ctypes
import math
from typing import Dict, Any
from desktop_agent.registry import register, ToolError

@register("volumeUp")
def volume_up(args: Dict[str, Any]) -> Dict[str, Any]:
    subprocess.run(["powershell", "-Command", "$wsh = New-Object -ComObject WScript.Shell; 1..5 | % { $wsh.SendKeys([char]175) }"])
    return {"result": "Volume increased."}

@register("volumeDown")
def volume_down(args: Dict[str, Any]) -> Dict[str, Any]:
    subprocess.run(["powershell", "-Command", "$wsh = New-Object -ComObject WScript.Shell; 1..5 | % { $wsh.SendKeys([char]174) }"])
    return {"result": "Volume decreased."}

@register("setVolume")
def set_volume(args: Dict[str, Any]) -> Dict[str, Any]:
    try:
        percent = float(args.get("percent", args.get("value", args.get("level", 50))))
    except (TypeError, ValueError):
        raise ToolError("Volume must be a number from 0 to 100.")
    if not math.isfinite(percent) or not 0 <= percent <= 100:
        raise ToolError("Volume must be a number from 0 to 100.")
    channel = round(percent * 0xFFFF / 100)
    packed = channel | (channel << 16)
    winmm = ctypes.WinDLL("winmm.dll")
    winmm.waveOutSetVolume.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    winmm.waveOutSetVolume.restype = ctypes.c_uint
    status = winmm.waveOutSetVolume(None, packed)
    if status:
        raise ToolError(f"Windows could not set system volume (audio error {status}).")
    return {"result": f"System volume set to {round(percent)}%."}

@register("muteToggle")
def mute_toggle(args: Dict[str, Any]) -> Dict[str, Any]:
    subprocess.run(["powershell", "-Command", "$wsh = New-Object -ComObject WScript.Shell; $wsh.SendKeys([char]173)"])
    return {"result": "Mute toggled."}

@register("brightnessUp")
def brightness_up(args: Dict[str, Any]) -> Dict[str, Any]:
    try:
        amount = float(args.get("amount", 10))
    except (TypeError, ValueError):
        raise ToolError("Brightness step must be a number from 1 to 100.")
    if not math.isfinite(amount):
        raise ToolError("Brightness step must be a number from 1 to 100.")
    step = max(1, min(100, round(amount)))
    command = "$m=Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightness; if (!$m) { throw 'No brightness-capable display found.' }; $v=[Math]::Min(100,$m[0].CurrentBrightness+" + str(step) + "); (Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods | Select-Object -First 1).WmiSetBrightness(1,$v)"
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", command], check=True, timeout=10)
    return {"result": f"Brightness increased by {step}%."}

@register("brightnessDown")
def brightness_down(args: Dict[str, Any]) -> Dict[str, Any]:
    try:
        amount = float(args.get("amount", 10))
    except (TypeError, ValueError):
        raise ToolError("Brightness step must be a number from 1 to 100.")
    if not math.isfinite(amount):
        raise ToolError("Brightness step must be a number from 1 to 100.")
    step = max(1, min(100, round(amount)))
    command = "$m=Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightness; if (!$m) { throw 'No brightness-capable display found.' }; $v=[Math]::Max(0,$m[0].CurrentBrightness-" + str(step) + "); (Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods | Select-Object -First 1).WmiSetBrightness(1,$v)"
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", command], check=True, timeout=10)
    return {"result": f"Brightness decreased by {step}%."}

@register("setBrightness")
def set_brightness(args: Dict[str, Any]) -> Dict[str, Any]:
    try:
        level = float(args.get("percent", args.get("value", args.get("level", 50))))
    except (TypeError, ValueError):
        raise ToolError("Brightness must be a number from 0 to 100.")
    if not math.isfinite(level) or not 0 <= level <= 100:
        raise ToolError("Brightness must be a number from 0 to 100.")
    level = round(level)
    command = "(Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods | Select-Object -First 1).WmiSetBrightness(1," + str(level) + ")"
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", command], check=True, timeout=10)
    return {"result": f"Brightness set to {level}%."}
