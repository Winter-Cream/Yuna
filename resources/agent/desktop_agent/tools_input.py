"""Physical Windows mouse and keyboard input tools for desktop automation."""
import ctypes
from ctypes import wintypes
from typing import Any, Dict

from desktop_agent.registry import register, ToolError

user32 = ctypes.WinDLL("user32", use_last_error=True)
ULONG_PTR = ctypes.c_ulonglong if ctypes.sizeof(ctypes.c_void_p) == 8 else ctypes.c_ulong

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004
MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_MIDDLEDOWN = 0x0020
MOUSEEVENTF_MIDDLEUP = 0x0040
MOUSEEVENTF_WHEEL = 0x0800


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD),
                ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", ULONG_PTR)]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                ("time", wintypes.DWORD), ("dwExtraInfo", ULONG_PTR)]


class INPUTUNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT)]


class INPUT(ctypes.Structure):
    _anonymous_ = ("union",)
    _fields_ = [("type", wintypes.DWORD), ("union", INPUTUNION)]


user32.SendInput.argtypes = (wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int)
user32.SendInput.restype = wintypes.UINT
user32.SetCursorPos.argtypes = (ctypes.c_int, ctypes.c_int)
user32.SetCursorPos.restype = wintypes.BOOL
user32.GetSystemMetrics.argtypes = (ctypes.c_int,)
user32.GetSystemMetrics.restype = ctypes.c_int


def _send(*inputs: INPUT) -> None:
    if not inputs:
        return
    array = (INPUT * len(inputs))(*inputs)
    sent = user32.SendInput(len(inputs), array, ctypes.sizeof(INPUT))
    if sent != len(inputs):
        error = ctypes.get_last_error()
        raise ToolError(f"Windows accepted {sent} of {len(inputs)} input events (error {error}).")


def _mouse(flags: int, x: int = 0, y: int = 0, data: int = 0) -> INPUT:
    item = INPUT(type=INPUT_MOUSE)
    item.mi = MOUSEINPUT(x, y, data, flags, 0, 0)
    return item


def _key(vk: int, up: bool = False) -> INPUT:
    item = INPUT(type=INPUT_KEYBOARD)
    item.ki = KEYBDINPUT(vk, 0, KEYEVENTF_KEYUP if up else 0, 0, 0)
    return item


def _position(args: Dict[str, Any]) -> tuple[int, int]:
    try:
        x, y = int(args["x"]), int(args["y"])
    except (KeyError, TypeError, ValueError):
        raise ToolError("Screen coordinates x and y are required. Use a fresh screenshot to choose them.")
    width, height = user32.GetSystemMetrics(0), user32.GetSystemMetrics(1)
    if not (0 <= x < width and 0 <= y < height):
        raise ToolError(f"Coordinates are outside the primary display ({width}x{height}).")
    return x, y


@register("mouseClick")
def mouse_click(args: Dict[str, Any]) -> Dict[str, Any]:
    """Click at screen coordinates using the physical desktop input queue."""
    x, y = _position(args)
    button = str(args.get("button", "left")).lower()
    flags = {"left": (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
             "right": (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
             "middle": (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP)}.get(button)
    if not flags:
        raise ToolError("button must be left, right, or middle.")
    if not user32.SetCursorPos(x, y):
        raise ToolError("Windows could not move the cursor to the requested position.")
    _send(_mouse(flags[0]), _mouse(flags[1]))
    return {"result": f"Mouse {button}-click input sent at ({x}, {y}).", "x": x, "y": y, "button": button}


@register("mouseMove")
def mouse_move(args: Dict[str, Any]) -> Dict[str, Any]:
    """Move the physical cursor to screen coordinates."""
    x, y = _position(args)
    if not user32.SetCursorPos(x, y):
        raise ToolError("Windows could not move the cursor to the requested position.")
    return {"result": f"Cursor moved to ({x}, {y}).", "x": x, "y": y}


@register("mouseDrag")
def mouse_drag(args: Dict[str, Any]) -> Dict[str, Any]:
    """Drag with the left mouse button between two screen points."""
    x1, y1 = _position({"x": args.get("from_x"), "y": args.get("from_y")})
    x2, y2 = _position({"x": args.get("to_x"), "y": args.get("to_y")})
    if not user32.SetCursorPos(x1, y1):
        raise ToolError("Windows could not move the cursor to the drag start.")
    _send(_mouse(MOUSEEVENTF_LEFTDOWN))
    if not user32.SetCursorPos(x2, y2):
        _send(_mouse(MOUSEEVENTF_LEFTUP))
        raise ToolError("Windows could not move the cursor to the drag destination.")
    _send(_mouse(MOUSEEVENTF_LEFTUP))
    return {"result": f"Left-button drag input sent from ({x1}, {y1}) to ({x2}, {y2})."}


@register("keyboardType")
def keyboard_type(args: Dict[str, Any]) -> Dict[str, Any]:
    """Type Unicode text into the currently focused desktop control."""
    value = args.get("text")
    if not isinstance(value, str) or not value:
        raise ToolError("Non-empty text is required.")
    if len(value) > 4000:
        raise ToolError("Text is limited to 4000 characters per action.")
    events = []
    for char in value:
        code = ord(char)
        units = [code] if code <= 0xFFFF else [0xD800 + ((code - 0x10000) >> 10), 0xDC00 + ((code - 0x10000) & 0x3FF)]
        for unit in units:
            down = INPUT(type=INPUT_KEYBOARD)
            down.ki = KEYBDINPUT(0, unit, KEYEVENTF_UNICODE, 0, 0)
            up = INPUT(type=INPUT_KEYBOARD)
            up.ki = KEYBDINPUT(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, 0, 0)
            events.extend((down, up))
    for offset in range(0, len(events), 128):
        _send(*events[offset:offset + 128])
    return {"result": f"Keyboard text input sent ({len(value)} characters).", "characters": len(value)}


KEYS = {"enter": 0x0D, "tab": 0x09, "escape": 0x1B, "esc": 0x1B, "space": 0x20,
        "backspace": 0x08, "delete": 0x2E, "home": 0x24, "end": 0x23,
        "pageup": 0x21, "pagedown": 0x22, "up": 0x26, "down": 0x28,
        "left": 0x25, "right": 0x27, "ctrl": 0x11, "control": 0x11,
        "alt": 0x12, "shift": 0x10, "win": 0x5B}
for letter in "abcdefghijklmnopqrstuvwxyz":
    KEYS[letter] = ord(letter.upper())
for digit in "0123456789":
    KEYS[digit] = ord(digit)
for number in range(1, 25):
    KEYS[f"f{number}"] = 0x70 + number - 1


@register("keyboardPress")
def keyboard_press(args: Dict[str, Any]) -> Dict[str, Any]:
    """Press a key or chord such as enter, ctrl+l, or alt+tab."""
    chord = args.get("keys") or args.get("key")
    if not isinstance(chord, str) or not chord.strip():
        raise ToolError("Provide a key or chord, such as 'enter' or 'ctrl+l'.")
    names = [part.strip().lower() for part in chord.split("+")]
    codes = [KEYS.get(name) for name in names]
    if any(code is None for code in codes):
        raise ToolError("Unsupported key name. Use letters, digits, F1-F24, arrows, enter, tab, escape, or ctrl/alt/shift/win chords.")
    _send(*[_key(code) for code in codes], _key(codes[-1], True), *[_key(code, True) for code in reversed(codes[:-1])])
    return {"result": f"Keyboard key input sent: {chord}.", "keys": chord}


@register("scrollScreen")
def scroll_screen(args: Dict[str, Any]) -> Dict[str, Any]:
    """Scroll the desktop at the current cursor position."""
    direction = str(args.get("direction", "down")).lower()
    if direction not in ("up", "down"):
        raise ToolError("direction must be up or down.")
    try:
        amount = max(1, min(2000, abs(int(args.get("amount", 500)))))
    except (TypeError, ValueError):
        amount = 500
    delta = amount if direction == "up" else -amount
    _send(_mouse(MOUSEEVENTF_WHEEL, data=ctypes.c_ulong(delta).value))
    return {"result": f"Scroll input sent ({direction}, {amount})."}
