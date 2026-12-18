"""Packaged entry point for Yuna's local desktop-control API."""
import os
import uvicorn


if __name__ == "__main__":
    port = int(os.environ.get("YUNA_AGENT_PORT", "8765"))
    uvicorn.run("desktop_agent.main:app", host="127.0.0.1", port=port, log_level="info")
