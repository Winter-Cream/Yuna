"""
Local RAG Document Search & Folder Indexing Tools for Yuna.
Indexes local files (PDF, Markdown, Code, TXT) into a local vector database index.
"""
import os
import glob
import math
import json
from typing import Dict, Any, List, Optional
from desktop_agent.registry import register, ToolError

DATA_DIR = os.path.expanduser(r"~\AppData\Roaming\yuna")
INDEX_FILE = os.path.join(DATA_DIR, "local_rag_index.json")

def _load_index() -> Dict[str, Any]:
    if os.path.exists(INDEX_FILE):
        try:
            with open(INDEX_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {"documents": []}

def _save_index(data: Dict[str, Any]) -> None:
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(INDEX_FILE, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)

def _read_file_text(path: str) -> str:
    ext = os.path.splitext(path)[1].lower()
    if ext in [".md", ".txt", ".py", ".js", ".ts", ".json", ".csv", ".html", ".css", ".rs"]:
        try:
            with open(path, "r", encoding="utf-8", errors="ignore") as f:
                return f.read(50_000)
        except Exception:
            return ""
    elif ext == ".pdf":
        try:
            import pypdf
            reader = pypdf.PdfReader(path)
            text = "\n".join([page.extract_text() or "" for page in reader.pages[:20]])
            return text
        except Exception:
            # Fallback simple text extract
            try:
                with open(path, "rb") as f:
                    raw = f.read(50_000).decode("latin1", errors="ignore")
                    words = [w for w in raw.split() if w.isalnum()]
                    return " ".join(words[:2000])
            except Exception:
                return ""
    return ""

@register("indexFolder")
def index_folder(args: Dict[str, Any]) -> Dict[str, Any]:
    """Scan and index local directory documents (PDFs, Markdown, codebases) into local vector index."""
    folder = os.path.abspath(os.path.expanduser(args.get("path") or args.get("folder", "desktop")))
    if not os.path.exists(folder):
        raise ToolError(f"Directory not found: {folder}")

    supported_exts = {".pdf", ".md", ".txt", ".py", ".js", ".ts", ".json", ".rs", ".cpp", ".c", ".h", ".html", ".css"}
    index_db = _load_index()
    docs = index_db.get("documents", [])

    indexed_count = 0
    for dirpath, _, filenames in os.walk(folder):
        for fname in filenames:
            ext = os.path.splitext(fname)[1].lower()
            if ext in supported_exts:
                fpath = os.path.join(dirpath, fname)
                text = _read_file_text(fpath)
                if text.strip():
                    # Check if already indexed
                    existing = next((d for d in docs if d["path"] == fpath), None)
                    doc_item = {
                        "path": fpath,
                        "filename": fname,
                        "folder": folder,
                        "text": text[:10_000],
                        "ext": ext
                    }
                    if existing:
                        docs.remove(existing)
                    docs.append(doc_item)
                    indexed_count += 1
                    if indexed_count >= 200:
                        break
        if indexed_count >= 200:
            break

    index_db["documents"] = docs
    _save_index(index_db)
    return {"result": f"Indexed {indexed_count} local documents from {folder}.", "indexed_count": indexed_count}

@register("searchLocalDocs")
def search_local_docs(args: Dict[str, Any]) -> Dict[str, Any]:
    """Retrieve relevant snippets from private local indexed files without re-uploading them."""
    query = (args.get("query") or args.get("q") or "").strip().lower()
    if not query:
        raise ToolError("Parameter 'query' is required.")

    index_db = _load_index()
    docs = index_db.get("documents", [])
    if not docs:
        return {"result": "No local documents indexed yet. Run 'indexFolder' first.", "results": []}

    query_terms = [t for t in query.split() if len(t) > 2]
    matched_results = []

    for doc in docs:
        text = doc["text"].lower()
        score = 0
        for term in query_terms:
            score += text.count(term) * len(term)
        if score > 0:
            # Find snippet
            pos = text.find(query_terms[0]) if query_terms else 0
            start = max(0, pos - 100)
            end = min(len(doc["text"]), pos + 300)
            snippet = doc["text"][start:end].strip()
            matched_results.append({
                "path": doc["path"],
                "filename": doc["filename"],
                "score": score,
                "snippet": f"...{snippet}..."
            })

    matched_results.sort(key=lambda x: x["score"], reverse=True)
    top_matches = matched_results[:5]

    return {
        "result": f"Found {len(matched_results)} matching documents.",
        "results": top_matches
    }
