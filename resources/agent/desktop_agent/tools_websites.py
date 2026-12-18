"""
Websites & Search Tools for Yuna.
"""
import webbrowser
from urllib.parse import quote
from typing import Dict, Any
from desktop_agent.registry import register

@register("openWebsite")
def open_website(args: Dict[str, Any]) -> Dict[str, Any]:
    url = args.get("url") or args.get("name") or "google.com"
    if not url.startswith("http://") and not url.startswith("https://"):
        url = "https://" + url
    webbrowser.open(url)
    return {"result": f"Opened website: {url}", "url": url}

@register("openUrl")
def open_url(args: Dict[str, Any]) -> Dict[str, Any]:
    return open_website(args)

@register("searchWeb")
def search_web(args: Dict[str, Any]) -> Dict[str, Any]:
    query = args.get("query") or ""
    url = f"https://www.google.com/search?q={quote(query)}"
    webbrowser.open(url)
    return {"result": f"Searched web for: {query}", "query": query, "url": url}

@register("searchYouTube")
def search_youtube(args: Dict[str, Any]) -> Dict[str, Any]:
    query = args.get("query") or ""
    url = f"https://www.youtube.com/results?search_query={quote(query)}"
    webbrowser.open(url)
    return {"result": f"Searched YouTube for: {query}", "query": query, "url": url}

@register("searchGoogle")
def search_google(args: Dict[str, Any]) -> Dict[str, Any]:
    return search_web(args)

@register("searchGitHub")
def search_github(args: Dict[str, Any]) -> Dict[str, Any]:
    query = args.get("query") or ""
    url = f"https://github.com/search?q={quote(query)}"
    webbrowser.open(url)
    return {"result": f"Searched GitHub for: {query}", "query": query, "url": url}
