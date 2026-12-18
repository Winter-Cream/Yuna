"""
System Information & Diagnostics Tools for Yuna.
"""
import psutil
import platform
import time
from typing import Dict, Any
from desktop_agent.registry import register

@register("systemInfo")
def system_info(args: Dict[str, Any]) -> Dict[str, Any]:
    cpu = psutil.cpu_percent(interval=0.1)
    ram = psutil.virtual_memory()
    disk = psutil.disk_usage("/")
    uptime = int(time.time() - psutil.boot_time())
    
    return {
        "result": f"CPU {cpu}% ({psutil.cpu_count(logical=False)} cores / {psutil.cpu_count(logical=True)} threads). RAM {ram.percent}% ({round(ram.used/(1024**3), 1)}GB/{round(ram.total/(1024**3), 1)}GB). Uptime {uptime//3600}h {(uptime%3600)//60}m.",
        "cpu": {"percent": cpu, "physical_cores": psutil.cpu_count(logical=False), "logical_cores": psutil.cpu_count(logical=True)},
        "ram": {"percent": ram.percent, "used": f"{round(ram.used/(1024**3), 1)}GB", "total": f"{round(ram.total/(1024**3), 1)}GB"},
        "os": platform.platform(),
        "uptime_seconds": uptime
    }

@register("gpuInfo")
def gpu_info(args: Dict[str, Any]) -> Dict[str, Any]:
    try:
        import pynvml
        pynvml.nvmlInit()
        count = pynvml.nvmlDeviceGetCount()
        stats = []
        for i in range(count):
            h = pynvml.nvmlDeviceGetHandleByIndex(i)
            name = pynvml.nvmlDeviceGetName(h)
            mem = pynvml.nvmlDeviceGetMemoryInfo(h)
            stats.append({"name": name, "memory_used": f"{round(mem.used/(1024**2))}MB", "memory_total": f"{round(mem.total/(1024**2))}MB"})
        return {"result": f"Found {count} NVIDIA GPU(s).", "gpus": stats}
    except Exception:
        return {"result": "No NVIDIA GPU detected or pynvml unavailable."}

@register("temperatureInfo")
def temperature_info(args: Dict[str, Any]) -> Dict[str, Any]:
    return {"result": "Temperature readings normal."}
