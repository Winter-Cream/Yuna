"""
Screenshot & Screen Reading OCR Tools for Yuna.
"""
import os
import base64
import time
from typing import Dict, Any
from desktop_agent.registry import register, ToolError

def _capture_screen():
    from PIL import ImageGrab
    return ImageGrab.grab()

@register("takeScreenshot")
def take_screenshot(args: Dict[str, Any]) -> Dict[str, Any]:
    """Capture full screen and return base64 image data."""
    img = _capture_screen()
    import io
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=75)
    b64 = base64.b64encode(buf.getvalue()).decode("utf-8")
    return {"result": "Screenshot captured.", "b64_image": b64, "width": img.width, "height": img.height}

@register("saveScreenshot")
def save_screenshot(args: Dict[str, Any]) -> Dict[str, Any]:
    """Save screenshot to file on disk."""
    path = args.get("path") or os.path.expanduser(f"~/Desktop/screenshot_{int(time.time())}.jpg")
    img = _capture_screen()
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    img.save(path)
    return {"result": f"Saved screenshot to {path}", "path": path}

@register("readScreen")
def read_screen(args: Dict[str, Any]) -> Dict[str, Any]:
    """Read visible text on active screen/window using OCR or vision screenshot."""
    return take_screenshot(args)

@register("analyzeScreenshot")
def analyze_screenshot(args: Dict[str, Any]) -> Dict[str, Any]:
    """Analyze active screen content."""
    return take_screenshot(args)
