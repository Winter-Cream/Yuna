"""
Playwright Autonomous Web Browsing Tools for Yuna.
"""
from typing import Dict, Any
from desktop_agent.registry import register, ToolError
from urllib.parse import urlencode

from desktop_agent.tools_input import mouse_click, keyboard_type, keyboard_press, scroll_screen

@register("desktopBrowserOpen")
def desktop_browser_open(args: Dict[str, Any]) -> Dict[str, Any]:
    url = args.get("url") or "https://www.google.com"
    import webbrowser
    webbrowser.open(url)
    return {"result": f"Opened website: {url}", "url": url}

@register("desktopBrowserNavigate")
def desktop_browser_navigate(args: Dict[str, Any]) -> Dict[str, Any]:
    return desktop_browser_open(args)

@register("desktopBrowserSearch")
def desktop_browser_search(args: Dict[str, Any]) -> Dict[str, Any]:
    query = args.get("query") or ""
    url = f"https://www.google.com/search?{urlencode({'q': query})}"
    import webbrowser
    webbrowser.open(url)
    return {"result": f"Searched for '{query}'", "query": query}

@register("desktopBrowserClick")
def desktop_browser_click(args: Dict[str, Any]) -> Dict[str, Any]:
    if "x" not in args or "y" not in args:
        raise ToolError("This is physical desktop control, not DOM automation. Take a screenshot and provide x and y coordinates, or use browserClick for Yuna's embedded browser.")
    return mouse_click(args)

@register("desktopBrowserType")
def desktop_browser_type(args: Dict[str, Any]) -> Dict[str, Any]:
    if args.get("clear"):
        keyboard_press({"keys": "ctrl+a"})
    return keyboard_type(args)

@register("desktopBrowserFillForm")
def desktop_browser_fill_form(args: Dict[str, Any]) -> Dict[str, Any]:
    raise ToolError("Selector-based form filling is not implemented for the external desktop browser. Use a fresh screenshot and the physical mouseClick/keyboardType tools, then verify the result.")

@register("desktopBrowserGoBack")
def desktop_browser_go_back(args: Dict[str, Any]) -> Dict[str, Any]:
    return keyboard_press({"keys": "alt+left"})

@register("desktopBrowserGoForward")
def desktop_browser_go_forward(args: Dict[str, Any]) -> Dict[str, Any]:
    return keyboard_press({"keys": "alt+right"})

@register("desktopBrowserScroll")
def desktop_browser_scroll(args: Dict[str, Any]) -> Dict[str, Any]:
    return scroll_screen(args)

@register("desktopBrowserOpenTab")
def desktop_browser_open_tab(args: Dict[str, Any]) -> Dict[str, Any]:
    keyboard_press({"keys": "ctrl+t"})
    keyboard_press({"keys": "ctrl+l"})
    if args.get("url"):
        keyboard_type({"text": str(args["url"])})
        keyboard_press({"keys": "enter"})
    return {"result": "Entered the URL in the focused browser tab." if args.get("url") else "Focused the browser address bar."}

@register("desktopBrowserCloseTab")
def desktop_browser_close_tab(args: Dict[str, Any]) -> Dict[str, Any]:
    return keyboard_press({"keys": "ctrl+w"})
