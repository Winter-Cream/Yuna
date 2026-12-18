"""
Coding Assistance & Project Tools for Yuna.
"""
import os
from typing import Dict, Any
from desktop_agent.registry import register, ToolError

@register("createPythonFile")
def create_python_file(args: Dict[str, Any]) -> Dict[str, Any]:
    path = args.get("path") or args.get("filepath")
    filename = args.get("filename")
    code = args.get("code") or args.get("content") or ""

    if not path and filename:
        path = os.path.expanduser(f"~/Desktop/{filename}")
    if not path:
        raise ToolError("Parameter 'path' or 'filename' is required.")

    if not path.endswith(".py"):
        path += ".py"

    if os.path.exists(path) and not args.get("overwrite", False):
        raise ToolError(f"File already exists: {path}. Set overwrite=true only when replacing it is intended.")

    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(code)

    return {"result": f"Created Python file: {path}", "path": path}

@register("writeCodeFile")
def write_code_file(args: Dict[str, Any]) -> Dict[str, Any]:
    path = args.get("path") or args.get("filepath")
    code = args.get("code") or args.get("content") or ""
    if not path:
        raise ToolError("Parameter 'path' is required.")

    if os.path.exists(path) and not args.get("overwrite", False):
        raise ToolError(f"File already exists: {path}. Set overwrite=true only when replacing it is intended.")

    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(code)

    return {"result": f"Wrote code file: {path}", "path": path}

@register("createProjectFolder")
def create_project_folder(args: Dict[str, Any]) -> Dict[str, Any]:
    name = args.get("name") or "yuna_project"
    root = os.path.expanduser(f"~/Desktop/{name}")
    subfolders = args.get("subfolders") or ["src", "tests", "docs"]

    os.makedirs(root, exist_ok=True)
    for sf in subfolders:
        os.makedirs(os.path.join(root, sf), exist_ok=True)

    return {"result": f"Created project folder: {root}", "path": root, "subfolders": subfolders}
