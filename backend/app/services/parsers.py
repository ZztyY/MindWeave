from __future__ import annotations

import csv
import io
import json
import os
import re
import tempfile
from dataclasses import dataclass, field
from typing import List, Optional

import httpx
from bs4 import BeautifulSoup
from sqlalchemy.orm import Session

from .llm_client import describe_image_with_multimodal


@dataclass
class ParsedDocument:
    title: str
    text: str
    source_type: str  # article / book / note / spark
    source_label: str
    author: Optional[str] = None
    url: Optional[str] = None
    wiki_links: List[str] = field(default_factory=list)
    chunks: List[str] = field(default_factory=list)


def extract_wiki_links(text: str) -> List[str]:
    return list(dict.fromkeys(re.findall(r"\[\[([^\[\]\n]{1,80})\]\]", text or "")))


def chunk_text(text: str, chunk_size: int = 900, overlap: int = 120) -> List[str]:
    cleaned = re.sub(r"\n{3,}", "\n\n", (text or "").strip())
    if not cleaned:
        return []
    if len(cleaned) <= chunk_size:
        return [cleaned]
    chunks: List[str] = []
    start = 0
    while start < len(cleaned):
        end = min(len(cleaned), start + chunk_size)
        # Prefer breaking on paragraph/sentence boundary
        if end < len(cleaned):
            boundary = max(
                cleaned.rfind("\n\n", start + chunk_size // 2, end),
                cleaned.rfind("。", start + chunk_size // 2, end),
                cleaned.rfind(". ", start + chunk_size // 2, end),
            )
            if boundary > start:
                end = boundary + 1
        piece = cleaned[start:end].strip()
        if piece:
            chunks.append(piece)
        if end >= len(cleaned):
            break
        start = max(end - overlap, start + 1)
    return chunks


async def parse_url(url: str) -> ParsedDocument:
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36"
        )
    }
    title = url.replace("https://", "").replace("http://", "")[:60]
    author = None
    text = ""
    try:
        async with httpx.AsyncClient(
            timeout=15.0, follow_redirects=True, headers=headers
        ) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            soup = BeautifulSoup(resp.text, "html.parser")
            if soup.title and soup.title.string:
                title = soup.title.string.strip()[:120]
            author_meta = soup.find("meta", attrs={"name": "author"})
            if author_meta and author_meta.get("content"):
                author = str(author_meta["content"]).strip()[:80]
            for tag in soup(["script", "style", "nav", "footer", "header", "aside"]):
                tag.decompose()
            main = soup.find("article") or soup.find("main") or soup.body or soup
            lines = [
                p.get_text(" ", strip=True)
                for p in main.find_all(["h1", "h2", "h3", "p", "li", "blockquote"])
            ]
            lines = [ln for ln in lines if len(ln) > 12]
            text = "\n\n".join(lines[:140])
    except Exception as exc:
        text = (
            f"尝试自动抓取网页 `{url}` 时受限（{type(exc).__name__}）。\n"
            f"你可以直接复制文章正文粘贴到对话框中，系统将同样自动完成原子拆解与图谱建连。"
        )

    return ParsedDocument(
        title=title,
        text=text or f"网页链接记录：{url}",
        source_type="article",
        source_label="网页链接抓取",
        author=author,
        url=url,
        wiki_links=extract_wiki_links(text),
        chunks=chunk_text(text),
    )


async def parse_uploaded_file(
    db: Session, filename: str, content_bytes: bytes, content_type: str = ""
) -> ParsedDocument:
    ext = os.path.splitext(filename)[1].lower()
    base_title = os.path.splitext(filename)[0]
    source_type = "note"
    text = ""

    if ext in (".md", ".markdown", ".txt"):
        text = content_bytes.decode("utf-8", errors="ignore")
        h1 = re.search(r"^#\s+(.+)$", text, flags=re.MULTILINE)
        if h1:
            base_title = h1.group(1).strip()[:100]
        source_type = "note"
    elif ext == ".json":
        raw = content_bytes.decode("utf-8", errors="ignore")
        try:
            obj = json.loads(raw)
            text = json.dumps(obj, ensure_ascii=False, indent=2)
        except Exception:
            text = raw
        source_type = "note"
    elif ext == ".csv":
        raw = content_bytes.decode("utf-8", errors="ignore")
        reader = csv.reader(io.StringIO(raw))
        rows = [" | ".join(r) for r in list(reader)[:200]]
        text = "\n".join(rows)
        source_type = "note"
    elif ext == ".pdf":
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(content_bytes))
        pages: List[str] = []
        for idx, page in enumerate(reader.pages[:80]):
            ptxt = (page.extract_text() or "").strip()
            if ptxt:
                pages.append(f"### 第 {idx + 1} 页\n{ptxt}")
        text = "\n\n".join(pages) or f"PDF 文件《{filename}》未能提取到可选中文字（可能是纯扫描件）。"
        source_type = "book" if len(reader.pages) >= 35 else "article"
    elif ext == ".docx":
        from docx import Document

        doc = Document(io.BytesIO(content_bytes))
        paras = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
        text = "\n\n".join(paras)
        source_type = "article"
    elif ext == ".epub":
        import ebooklib
        from ebooklib import epub

        tmp_path = None
        try:
            with tempfile.NamedTemporaryFile(delete=False, suffix=".epub") as tf:
                tf.write(content_bytes)
                tmp_path = tf.name
            book = epub.read_epub(tmp_path)
            chapters: List[str] = []
            for item in book.get_items_of_type(ebooklib.ITEM_DOCUMENT):
                soup = BeautifulSoup(item.get_content(), "html.parser")
                ctext = soup.get_text("\n", strip=True)
                if len(ctext) > 40:
                    chapters.append(ctext)
            text = "\n\n---\n\n".join(chapters[:40])
            source_type = "book"
        finally:
            if tmp_path and os.path.exists(tmp_path):
                os.remove(tmp_path)
    elif ext in (".png", ".jpg", ".jpeg", ".webp"):
        mime = content_type or f"image/{ext.lstrip('.')}"
        text = await describe_image_with_multimodal(db, content_bytes, mime, filename)
        source_type = "note"
    else:
        text = content_bytes.decode("utf-8", errors="ignore")[:12000]

    return ParsedDocument(
        title=base_title,
        text=text.strip(),
        source_type=source_type,
        source_label=f"文件上传 · {filename}",
        wiki_links=extract_wiki_links(text),
        chunks=chunk_text(text),
    )
