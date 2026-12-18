"""
Yuna Desktop Control Agent Tool Registry.
Registers tool functions and dispatches execution requests.
"""
from typing import Callable, Dict, Any, List, Optional
import inspect

class ToolError(Exception):
    pass

class ToolRegistry:
    def __init__(self):
        self._tools: Dict[str, Callable] = {}
        self._schemas: Dict[str, Dict[str, Any]] = {}

    def register(self, name: str, schema: Optional[Dict[str, Any]] = None):
        def decorator(func: Callable):
            self._tools[name] = func
            self._schemas[name] = schema or {
                "name": name,
                "description": (func.__doc__ or "").strip(),
            }
            return func
        return decorator

    def list_tools(self) -> List[str]:
        return sorted(list(self._tools.keys()))

    def get_tool_names(self) -> List[str]:
        return sorted(list(self._tools.keys()))

    def execute(self, tool_name: str, args: Dict[str, Any]) -> Dict[str, Any]:
        if tool_name not in self._tools:
            # Try converting camelCase to snake_case or vice versa if needed
            matched = None
            for key in self._tools:
                if key.lower() == tool_name.lower():
                    matched = key
                    break
            if not matched:
                raise ToolError(f"Unknown tool '{tool_name}'. Available tools: {len(self._tools)}")
            tool_name = matched

        func = self._tools[tool_name]
        try:
            # Handle functions expecting `args` dict or kwargs
            sig = inspect.signature(func)
            if len(sig.parameters) == 1 and "args" in sig.parameters:
                res = func(args)
            else:
                res = func(**args)
            return {"ok": True, "result": res, "error": None, "tool": tool_name}
        except Exception as e:
            return {"ok": False, "result": None, "error": str(e), "tool": tool_name}

registry = ToolRegistry()
register = registry.register
