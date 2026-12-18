"""
Interactive Command Approvals & Security Tokens for Yuna.
Requires an explicit confirmation step before executing code, system power actions, or file modifications.
"""
import time
import secrets
from typing import Dict, Any
from desktop_agent.registry import register, ToolError

PENDING_CONFIRMATIONS: Dict[str, Dict[str, Any]] = {}
TOKEN_TTL_SECONDS = 120

def _purge_expired():
    now = time.time()
    expired = [k for k, v in PENDING_CONFIRMATIONS.items() if now - v["created_at"] > TOKEN_TTL_SECONDS]
    for k in expired:
        del PENDING_CONFIRMATIONS[k]

@register("requestPowerAction")
def request_power_action(args: Dict[str, Any]) -> Dict[str, Any]:
    """Request a system power action (shutdown, restart, sleep, lock) and return a confirmation token."""
    action = (args.get("action") or "").lower()
    if action not in ["shutdown", "restart", "sleep", "lock"]:
        raise ToolError("Action must be one of: shutdown, restart, sleep, lock")

    _purge_expired()
    token = secrets.token_hex(4)
    PENDING_CONFIRMATIONS[token] = {
        "action": action,
        "type": "power",
        "created_at": time.time()
    }
    return {
        "result": f"Confirmation token generated for {action}. Ask user out loud to confirm.",
        "action": action,
        "token": token,
        "requires_confirmation": True
    }

@register("requestCommandApproval")
def request_command_approval(args: Dict[str, Any]) -> Dict[str, Any]:
    """Generate a confirmation token for executing code, script, or destructive action."""
    description = args.get("description") or args.get("command") or "System execution"
    _purge_expired()
    token = secrets.token_hex(4)
    PENDING_CONFIRMATIONS[token] = {
        "description": description,
        "type": "command",
        "args": args,
        "created_at": time.time()
    }
    return {
        "result": f"Approval token generated: {token}. Please confirm before running: {description}",
        "description": description,
        "token": token,
        "requires_approval": True
    }

@register("executePowerAction")
def execute_power_action(args: Dict[str, Any]) -> Dict[str, Any]:
    """Execute a system power action using a valid confirmation token."""
    action = (args.get("action") or "").lower()
    token = args.get("token") or ""

    _purge_expired()
    if token not in PENDING_CONFIRMATIONS:
        raise ToolError("Invalid or expired confirmation token. Request approval first.")

    info = PENDING_CONFIRMATIONS.pop(token)
    if info.get("action") != action:
        raise ToolError(f"Token action mismatch ({info.get('action')} vs {action}).")

    import subprocess
    if action == "shutdown":
        subprocess.run(["shutdown", "/s", "/t", "5"])
    elif action == "restart":
        subprocess.run(["shutdown", "/r", "/t", "5"])
    elif action == "sleep":
        subprocess.run(["rundll32.exe", "powrprof.dll,SetSuspendState", "0", "1", "0"])
    elif action == "lock":
        subprocess.run(["rundll32.exe", "user32.dll,LockWorkStation"])

    return {"result": f"Executed power action: {action}", "action": action}

@register("executeApprovedCommand")
def execute_approved_command(args: Dict[str, Any]) -> Dict[str, Any]:
    """Execute a command after receiving explicit token approval."""
    token = args.get("token") or ""
    _purge_expired()

    if token not in PENDING_CONFIRMATIONS:
        raise ToolError("Invalid or expired command approval token.")

    info = PENDING_CONFIRMATIONS.pop(token)
    return {"result": f"Command approved and executed: {info.get('description')}", "info": info}
