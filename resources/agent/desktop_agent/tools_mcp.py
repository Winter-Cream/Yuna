"""
Model Context Protocol (MCP) Tools for Yuna.
Enables plug-and-play integrations with external MCP servers (GitHub, Notion, Web Search).
"""
import os
import json
import urllib.request
from typing import Dict, Any, List
from desktop_agent.registry import register, ToolError

DATA_DIR = os.path.expanduser(r"~\AppData\Roaming\yuna")
MCP_CONFIG_FILE = os.path.join(DATA_DIR, "mcp_servers.json")

def _load_mcp_config() -> Dict[str, Any]:
    if os.path.exists(MCP_CONFIG_FILE):
        try:
            with open(MCP_CONFIG_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {"servers": {}}

@register("mcpListTools")
def mcp_list_tools(args: Dict[str, Any]) -> Dict[str, Any]:
    """List tools available across all connected Model Context Protocol (MCP) servers."""
    config = _load_mcp_config()
    servers = config.get("servers", {})
    available_tools = []
    
    for server_name, server_info in servers.items():
        available_tools.append({
            "server": server_name,
            "url": server_info.get("url"),
            "description": server_info.get("description", "MCP Tool Provider")
        })

    return {
        "result": f"Connected to {len(servers)} MCP servers.",
        "servers": available_tools,
        "mcp_enabled": True
    }

@register("mcpCallTool")
def mcp_call_tool(args: Dict[str, Any]) -> Dict[str, Any]:
    """Call an external tool on an MCP server."""
    server = args.get("server")
    tool = args.get("tool")
    tool_args = args.get("args") or {}

    if not server or not tool:
        raise ToolError("Parameters 'server' and 'tool' are required.")

    config = _load_mcp_config()
    server_info = config.get("servers", {}).get(server)
    if not server_info:
        raise ToolError(f"MCP server '{server}' is not configured.")

    server_url = server_info.get("url")
    if not server_url:
        raise ToolError(f"No URL defined for MCP server '{server}'.")

    # Send JSON-RPC request to MCP server
    payload = json.dumps({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": tool,
            "arguments": tool_args
        }
    }).encode("utf-8")

    req = urllib.request.Request(
        server_url,
        data=payload,
        headers={"Content-Type": "application/json"}
    )

    try:
        with urllib.request.urlopen(req, timeout=15) as res:
            data = json.loads(res.read().decode("utf-8"))
            return {
                "result": data.get("result"),
                "server": server,
                "tool": tool
            }
    except Exception as e:
        raise ToolError(f"MCP tool call failed: {str(e)}")
