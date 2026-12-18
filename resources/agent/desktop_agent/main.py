"""
FastAPI Server Entry Point for Yuna Desktop Control Agent.
"""
from fastapi import FastAPI, HTTPException, Body
from pydantic import BaseModel
from typing import Dict, Any, Optional

from desktop_agent.registry import registry, ToolError
import desktop_agent.tools_terminal
import desktop_agent.tools_files
import desktop_agent.tools_rag
import desktop_agent.tools_mcp
import desktop_agent.tools_confirmation
import desktop_agent.tools_clipboard
import desktop_agent.tools_screenshot
import desktop_agent.tools_browser
import desktop_agent.tools_input
import desktop_agent.tools_pc
import desktop_agent.tools_system
import desktop_agent.tools_websites
import desktop_agent.tools_applications
import desktop_agent.tools_coding
import desktop_agent.tools_startup

app = FastAPI(title="Yuna Desktop Control Agent", version="2.0.0")

class ExecutePayload(BaseModel):
    tool: str
    args: Optional[Dict[str, Any]] = {}

@app.get("/health")
def health():
    tool_names = registry.get_tool_names()
    return {
        "status": "ok",
        "name": "Yuna Desktop Control Agent",
        "version": "2.0.0",
        "tools": tool_names,
        "tool_count": len(tool_names)
    }

@app.post("/execute")
def execute(payload: ExecutePayload):
    try:
        return registry.execute(payload.tool, payload.args or {})
    except ToolError as e:
        return {"ok": False, "result": None, "error": str(e), "tool": payload.tool}
    except Exception as e:
        return {"ok": False, "result": None, "error": f"Internal agent error: {str(e)}", "tool": payload.tool}

@app.get("/tools")
def get_tools():
    return {"tools": registry.list_tools()}

@app.post("/mcp")
def mcp_endpoint(payload: Dict[str, Any] = Body(...)):
    method = payload.get("method")
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": payload.get("id"), "result": {"tools": registry.list_tools()}}
    elif method == "tools/call":
        params = payload.get("params", {})
        tool_name = params.get("name")
        args = params.get("arguments", {})
        res = registry.execute(tool_name, args)
        return {"jsonrpc": "2.0", "id": payload.get("id"), "result": res}
    return {"jsonrpc": "2.0", "id": payload.get("id"), "error": {"code": -32601, "message": "Method not found"}}
