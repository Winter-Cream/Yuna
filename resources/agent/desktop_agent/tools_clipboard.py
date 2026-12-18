"""
Clipboard Tools for Yuna.
"""
from typing import Dict, Any
from desktop_agent.registry import register, ToolError

@register("getClipboard")
def get_clipboard(args: Dict[str, Any]) -> Dict[str, Any]:
    """Read text from the active OS clipboard."""
    try:
        import win32clipboard
        win32clipboard.OpenClipboard()
        try:
            text = win32clipboard.GetClipboardData(win32clipboard.CF_UNICODETEXT)
        finally:
            win32clipboard.CloseClipboard()
        return {"result": "Clipboard read.", "text": text, "length": len(text)}
    except Exception:
        # Fallback to tkinter or subprocess
        import subprocess
        res = subprocess.run(["powershell", "-Command", "Get-Clipboard"], capture_output=True, text=True)
        text = res.stdout.strip()
        return {"result": "Clipboard read via PowerShell.", "text": text, "length": len(text)}

@register("clearClipboard")
def clear_clipboard(args: Dict[str, Any]) -> Dict[str, Any]:
    """Clear clipboard contents."""
    import subprocess
    subprocess.run(["powershell", "-Command", "Set-Clipboard -Value $null"])
    return {"result": "Clipboard cleared."}

@register("copySelected")
def copy_selected(args: Dict[str, Any]) -> Dict[str, Any]:
    """Send Ctrl+C to copy selected text and return clipboard content."""
    import time, ctypes, subprocess
    # Send Ctrl+C via powershell or ctypes
    subprocess.run(["powershell", "-Command", "$wsh = New-Object -ComObject WScript.Shell; $wsh.SendKeys('^c')"])
    time.sleep(0.3)
    return get_clipboard({})

@register("pasteClipboard")
def paste_clipboard(args: Dict[str, Any]) -> Dict[str, Any]:
    """Send Ctrl+V to paste clipboard contents into the active window."""
    import time, subprocess
    text = args.get("text")
    if text:
        subprocess.run(["powershell", "-Command", f"Set-Clipboard -Value '{text}'"])
        time.sleep(0.1)
    subprocess.run(["powershell", "-Command", "$wsh = New-Object -ComObject WScript.Shell; $wsh.SendKeys('^v')"])
    return {"result": "Pasted clipboard to active window."}
