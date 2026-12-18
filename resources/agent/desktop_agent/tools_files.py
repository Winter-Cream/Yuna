"""
File System & Batch Organization Tools for Yuna.
"""
import os
import re
import shutil
import fnmatch
import subprocess
from typing import Dict, Any, List, Optional
from desktop_agent.registry import register, ToolError

FOLDER_ALIASES = {
    "desktop": os.path.expanduser("~/Desktop"),
    "documents": os.path.expanduser("~/Documents"),
    "downloads": os.path.expanduser("~/Downloads"),
    "pictures": os.path.expanduser("~/Pictures"),
    "music": os.path.expanduser("~/Music"),
    "videos": os.path.expanduser("~/Videos"),
}

def _resolve_path(p: str) -> str:
    if not p:
        return os.getcwd()
    lower = p.strip().lower()
    if lower in FOLDER_ALIASES:
        return FOLDER_ALIASES[lower]
    expanded = os.path.expanduser(p)
    return os.path.abspath(expanded)

@register("createFile")
def create_file(args: Dict[str, Any]) -> Dict[str, Any]:
    """Create a file with optional content."""
    path = _resolve_path(args.get("path") or args.get("filepath", ""))
    content = args.get("content") or args.get("code") or ""
    if not path:
        raise ToolError("Parameter 'path' is required.")
    if os.path.exists(path) and not args.get("overwrite", False):
        raise ToolError(f"File already exists: {path}. Set overwrite=true only when replacing it is intended.")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(content)
    return {"result": f"Created file: {path}", "path": path}

@register("readFile")
def read_file(args: Dict[str, Any]) -> Dict[str, Any]:
    """Read the contents of a file."""
    path = _resolve_path(args.get("path") or args.get("filepath", ""))
    max_bytes = args.get("max_bytes", 100_000)
    if not os.path.exists(path):
        raise ToolError(f"File not found: {path}")
    with open(path, "r", encoding="utf-8", errors="ignore") as f:
        content = f.read(max_bytes)
    return {"result": "File content read.", "path": path, "content": content}

@register("renameFile")
def rename_file(args: Dict[str, Any]) -> Dict[str, Any]:
    """Rename or move a file/folder."""
    old_path = _resolve_path(args.get("old_path") or args.get("src", ""))
    new_path = _resolve_path(args.get("new_path") or args.get("dst", ""))
    if not os.path.exists(old_path):
        raise ToolError(f"Source file not found: {old_path}")
    os.makedirs(os.path.dirname(new_path), exist_ok=True)
    os.rename(old_path, new_path)
    return {"result": f"Renamed {old_path} -> {new_path}", "old_path": old_path, "new_path": new_path}

@register("deleteFile")
def delete_file(args: Dict[str, Any]) -> Dict[str, Any]:
    """Safely delete a file or send to recycle bin."""
    path = _resolve_path(args.get("path", ""))
    if not os.path.exists(path):
        raise ToolError(f"File not found: {path}")
    try:
        import send2trash
    except ImportError as exc:
        raise ToolError("Recycle Bin support is unavailable; no file was removed.") from exc
    try:
        send2trash.send2trash(path)
    except Exception as exc:
        raise ToolError(f"Could not move the item to the Recycle Bin; no permanent deletion was attempted: {exc}") from exc
    return {"result": f"Sent to Recycle Bin: {path}", "path": path}

@register("moveFile")
def move_file(args: Dict[str, Any]) -> Dict[str, Any]:
    """Move a file to a target destination."""
    src = _resolve_path(args.get("src") or args.get("source", ""))
    dst = _resolve_path(args.get("dst") or args.get("destination", ""))
    if not os.path.exists(src):
        raise ToolError(f"Source path not found: {src}")
    os.makedirs(os.path.dirname(dst) if not os.path.isdir(dst) else dst, exist_ok=True)
    shutil.move(src, dst)
    return {"result": f"Moved {src} to {dst}", "src": src, "dst": dst}

@register("openFolder")
def open_folder(args: Dict[str, Any]) -> Dict[str, Any]:
    """Open a folder in Windows File Explorer."""
    path = _resolve_path(args.get("path") or args.get("folder", "desktop"))
    if not os.path.exists(path):
        os.makedirs(path, exist_ok=True)
    os.startfile(path)
    return {"result": f"Opened folder in File Explorer: {path}", "path": path}

@register("listFiles")
def list_files(args: Dict[str, Any]) -> Dict[str, Any]:
    """List contents of a directory."""
    path = _resolve_path(args.get("path") or args.get("folder", "desktop"))
    if not os.path.exists(path):
        raise ToolError(f"Directory not found: {path}")
    items = []
    for entry in os.scandir(path):
        items.append({
            "name": entry.name,
            "is_dir": entry.is_dir(),
            "size": entry.stat().st_size if not entry.is_dir() else 0
        })
    return {"result": f"Listed {len(items)} items in {path}", "path": path, "items": items}

@register("searchFiles")
def search_files(args: Dict[str, Any]) -> Dict[str, Any]:
    """Search files recursively by extension or keyword."""
    query = args.get("query") or args.get("pattern") or "*"
    ext = args.get("extension")
    root = _resolve_path(args.get("path") or "desktop")
    matches = []

    for dirpath, dirnames, filenames in os.walk(root):
        for fname in filenames:
            if ext and not fname.endswith(f".{ext.lstrip('.')}"):
                continue
            if query != "*" and query.lower() not in fname.lower():
                continue
            matches.append(os.path.join(dirpath, fname))
            if len(matches) >= 100:
                break
        if len(matches) >= 100:
            break

    return {"result": f"Found {len(matches)} files matching query.", "matches": matches[:100]}

@register("batchRenameFiles")
def batch_rename_files(args: Dict[str, Any]) -> Dict[str, Any]:
    """Batch rename files in a folder based on search/replace string or pattern."""
    folder = _resolve_path(args.get("path") or args.get("folder", "downloads"))
    search_str = args.get("search") or args.get("find", "")
    replace_str = args.get("replace") or args.get("with", "")
    prefix = args.get("prefix", "")
    suffix = args.get("suffix", "")

    if not os.path.exists(folder):
        raise ToolError(f"Folder not found: {folder}")

    renamed = []
    for fname in os.listdir(folder):
        fpath = os.path.join(folder, fname)
        if os.path.isfile(fpath):
            base, ext = os.path.splitext(fname)
            new_base = base
            if search_str:
                new_base = new_base.replace(search_str, replace_str)
            new_name = f"{prefix}{new_base}{suffix}{ext}"
            if new_name != fname:
                new_path = os.path.join(folder, new_name)
                os.rename(fpath, new_path)
                renamed.append({"old": fname, "new": new_name})

    return {"result": f"Batch renamed {len(renamed)} files.", "folder": folder, "renamed": renamed}

@register("organizeFolder")
def organize_folder(args: Dict[str, Any]) -> Dict[str, Any]:
    """Organize messy folder by categorizing files into Images, Documents, Code, Video, Audio, Archives, Installers."""
    folder = _resolve_path(args.get("path") or args.get("folder", "downloads"))
    if not os.path.exists(folder):
        raise ToolError(f"Folder not found: {folder}")

    CATEGORIES = {
        "Images": [".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".bmp", ".ico"],
        "Documents": [".pdf", ".docx", ".doc", ".txt", ".xlsx", ".pptx", ".csv", ".epub"],
        "Code": [".py", ".js", ".ts", ".html", ".css", ".json", ".rs", ".cpp", ".c", ".h", ".java"],
        "Video": [".mp4", ".mkv", ".webm", ".avi", ".mov", ".flv"],
        "Audio": [".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg"],
        "Archives": [".zip", ".rar", ".7z", ".tar", ".gz"],
        "Installers": [".exe", ".msi", ".dmg"],
    }

    moved_count = 0
    for fname in os.listdir(folder):
        fpath = os.path.join(folder, fname)
        if os.path.isfile(fpath):
            ext = os.path.splitext(fname)[1].lower()
            for category, exts in CATEGORIES.items():
                if ext in exts:
                    cat_dir = os.path.join(folder, category)
                    os.makedirs(cat_dir, exist_ok=True)
                    shutil.move(fpath, os.path.join(cat_dir, fname))
                    moved_count += 1
                    break

    return {"result": f"Organized {moved_count} files into categorized folders.", "folder": folder}

@register("convertFileFormat")
def convert_file_format(args: Dict[str, Any]) -> Dict[str, Any]:
    """Convert media or document format (e.g. image png->jpg, webp, pdf->txt)."""
    src = _resolve_path(args.get("src") or args.get("path", ""))
    target_ext = (args.get("target_format") or args.get("to") or "").lstrip(".")
    if not os.path.exists(src):
        raise ToolError(f"Source file not found: {src}")
    if not target_ext:
        raise ToolError("Parameter 'target_format' (e.g. 'jpg', 'png', 'webp', 'txt') is required.")

    base = os.path.splitext(src)[0]
    out_path = f"{base}.{target_ext}"

    # Try PIL for images
    try:
        from PIL import Image
        img = Image.open(src)
        if target_ext.lower() in ["jpg", "jpeg"] and img.mode in ("RGBA", "P"):
            img = img.convert("RGB")
        img.save(out_path)
        return {"result": f"Converted image: {out_path}", "out_path": out_path}
    except Exception:
        pass

    raise ToolError(f"Conversion for format {target_ext} not supported natively for {src}.")
