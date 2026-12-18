"""
Terminal, Shell, and Python Script Automation Tools for Yuna.
"""
import os
import sys
import subprocess
import shutil
from typing import Dict, Any, Optional
from desktop_agent.registry import register, ToolError

def _find_python() -> str:
    """Find system python interpreter."""
    if not getattr(sys, 'frozen', False):
        return sys.executable
    # In frozen mode, sys.executable is yuna-agent.exe. Look for python on PATH.
    which_py = shutil.which("python") or shutil.which("python3")
    if which_py:
        return which_py
    # Check default Windows installation paths
    default_paths = [
        r"C:\Python311\python.exe",
        r"C:\Python310\python.exe",
        os.path.expanduser(r"~\AppData\Local\Programs\Python\Python311\python.exe"),
        os.path.expanduser(r"~\AppData\Local\Programs\Python\Python312\python.exe"),
        os.path.expanduser(r"~\AppData\Local\Programs\Python\Python314\python.exe"),
    ]
    for p in default_paths:
        if os.path.exists(p):
            return p
    return "python"

@register("runTerminalCommand")
def run_terminal_command(args: Dict[str, Any]) -> Dict[str, Any]:
    """Execute a Shell or PowerShell command line directly."""
    command = args.get("command") or args.get("cmd")
    cwd = args.get("cwd") or os.getcwd()
    timeout = args.get("timeout", 30)

    if not command:
        raise ToolError("Parameter 'command' is required.")

    if not os.path.exists(cwd):
        cwd = os.getcwd()

    try:
        proc = subprocess.run(
            ["powershell", "-Command", command],
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=timeout
        )
        return {
            "result": f"Executed command: exited with code {proc.returncode}.",
            "command": command,
            "stdout": proc.stdout,
            "stderr": proc.stderr,
            "exit_code": proc.returncode
        }
    except subprocess.TimeoutExpired:
        raise ToolError(f"Command execution timed out after {timeout} seconds.")
    except Exception as e:
        raise ToolError(f"Failed to execute command: {str(e)}")

@register("runPowerShellScript")
def run_powershell_script(args: Dict[str, Any]) -> Dict[str, Any]:
    """Run a PowerShell script string or script file."""
    script = args.get("script") or args.get("code")
    script_path = args.get("path")
    timeout = args.get("timeout", 30)

    if script_path and os.path.exists(script_path):
        cmd = ["powershell", "-ExecutionPolicy", "Bypass", "-File", script_path]
    elif script:
        cmd = ["powershell", "-ExecutionPolicy", "Bypass", "-Command", script]
    else:
        raise ToolError("Provide either 'script' (code) or 'path' (script file path).")

    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout
        )
        return {
            "result": f"PowerShell script finished with code {proc.returncode}.",
            "stdout": proc.stdout,
            "stderr": proc.stderr,
            "exit_code": proc.returncode
        }
    except subprocess.TimeoutExpired:
        raise ToolError(f"PowerShell execution timed out after {timeout}s.")
    except Exception as e:
        raise ToolError(f"Failed running PowerShell script: {str(e)}")

@register("runPythonScript")
def run_python_script(args: Dict[str, Any]) -> Dict[str, Any]:
    """Run a Python script file or code string using the local Python runtime."""
    path = args.get("path")
    code = args.get("code")
    timeout = args.get("timeout", 30)
    py_bin = _find_python()

    if code and not path:
        # Save temp python file
        temp_dir = os.path.expanduser(r"~\AppData\Local\Temp")
        os.makedirs(temp_dir, exist_ok=True)
        path = os.path.join(temp_dir, "yuna_temp_script.py")
        with open(path, "w", encoding="utf-8") as f:
            f.write(code)

    if not path or not os.path.exists(path):
        raise ToolError(f"Python script file not found at: {path}")

    try:
        proc = subprocess.run(
            [py_bin, path],
            cwd=os.path.dirname(path) or os.getcwd(),
            capture_output=True,
            text=True,
            timeout=timeout
        )
        return {
            "result": f"Ran {os.path.basename(path)}: exited with code {proc.returncode}.",
            "stdout": proc.stdout,
            "stderr": proc.stderr,
            "exit_code": proc.returncode
        }
    except subprocess.TimeoutExpired:
        raise ToolError(f"Python execution timed out after {timeout} seconds.")
    except Exception as e:
        raise ToolError(f"Failed to execute python script: {str(e)}")
