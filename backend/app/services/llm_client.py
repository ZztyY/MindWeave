from __future__ import annotations

import base64
import hashlib
import json
import math
import time
from typing import Any, Dict, List, Optional, Tuple

import httpx
from sqlalchemy.orm import Session

from ..config import settings
from ..models import AppSettingORM

DEFAULT_MODEL_SETTINGS: Dict[str, Any] = {
    "chatLlm": {
        "provider": "DeepSeek",
        "baseUrl": "https://api.deepseek.com/v1",
        "apiKey": "",
        "model": "deepseek-reasoner",
        "temperature": 0.4,
        "enabled": True,
        "lastTestStatus": "idle",
        "lastLatencyMs": None,
    },
    "extractLlm": {
        "provider": "DeepSeek",
        "baseUrl": "https://api.deepseek.com/v1",
        "apiKey": "",
        "model": "deepseek-chat",
        "temperature": 0.1,
        "enabled": True,
        "lastTestStatus": "idle",
        "lastLatencyMs": None,
    },
    "embedding": {
        "provider": "通义千问 DashScope",
        "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "apiKey": "",
        "model": "text-embedding-v3",
        "dimensions": settings.embedding_dimensions,
        "enabled": True,
        "lastTestStatus": "idle",
        "lastLatencyMs": None,
    },
    "multimodal": {
        "provider": "Google Gemini",
        "baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai/",
        "apiKey": "",
        "model": "gemini-2.5-flash",
        "temperature": 0.2,
        "enabled": False,
        "lastTestStatus": "idle",
        "lastLatencyMs": None,
    },
    "allowMcpStructuredBypass": True,
    "autoConflictCheck": True,
}


def get_model_settings(db: Session) -> Dict[str, Any]:
    row = db.get(AppSettingORM, "model_settings")
    if row and isinstance(row.value, dict):
        merged = {**DEFAULT_MODEL_SETTINGS, **row.value}
        return merged
    return DEFAULT_MODEL_SETTINGS.copy()


def save_model_settings(db: Session, payload: Dict[str, Any]) -> Dict[str, Any]:
    row = db.get(AppSettingORM, "model_settings")
    if row:
        row.value = payload
    else:
        db.add(AppSettingORM(key="model_settings", value=payload))
    db.commit()
    return payload


def _has_real_key(slot: Dict[str, Any]) -> bool:
    base = (slot.get("baseUrl") or "").strip()
    model = (slot.get("model") or "").strip()
    if not (base and model):
        return False
    # Allow local Ollama / local OpenAI-compatible servers without a real API key
    if _is_local_url(base):
        return True
    key = (slot.get("apiKey") or "").strip()
    if not key or key.startswith("sk-demo-"):
        return False
    return True


def _is_local_url(url: str) -> bool:
    low = (url or "").lower().strip()
    # Plain http:// (non-TLS) endpoints and localhost/LAN/private domains are intranet/self-hosted
    if low.startswith("http://"):
        return True
    return any(
        h in low
        for h in (
            "://localhost",
            "://127.0.0.1",
            "://0.0.0.0",
            "://host.docker.internal",
            "://192.168.",
            "://10.",
            "://172.16.",
            ".local",
            ".internal",
            ".corp",
        )
    )


def _build_endpoint_url(base_url: str, path_suffix: str) -> str:
    base = (base_url or "").strip().rstrip("/")
    suffix = path_suffix.lstrip("/")
    if base.endswith("/" + suffix):
        return base
    return f"{base}/{suffix}"


async def _post_with_smart_proxy(
    url: str,
    headers: Dict[str, str],
    json_body: Dict[str, Any],
    timeout: float = 30.0,
    bypass_proxy: bool = False,
) -> httpx.Response:
    """
    Smart HTTP POST:
    - Direct connection (trust_env=False) for plain http://, LAN/localhost, or explicit bypass_proxy.
    - Otherwise tries system proxy first; if proxy returns 502/503/504 (typical when Clash/proxy
      cannot resolve a corporate intranet HTTPS domain), automatically retries direct!
    """
    prefer_direct = bypass_proxy or _is_local_url(url)
    if prefer_direct:
        async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
            return await client.post(url, headers=headers, json=json_body)

    try:
        async with httpx.AsyncClient(timeout=timeout, trust_env=True) as client:
            resp = await client.post(url, headers=headers, json=json_body)
            if resp.status_code in (502, 503, 504):
                async with httpx.AsyncClient(timeout=timeout, trust_env=False) as direct:
                    return await direct.post(url, headers=headers, json=json_body)
            return resp
    except (httpx.ProxyError, httpx.ConnectError):
        async with httpx.AsyncClient(timeout=timeout, trust_env=False) as direct:
            return await direct.post(url, headers=headers, json=json_body)


def local_fallback_embedding(text: str, dims: int = 1024) -> List[float]:
    """
    Deterministic character-ngram hash embedding for out-of-the-box local similarity
    before the user configures a cloud Embedding API key.
    """
    vec = [0.0] * dims
    cleaned = (text or "").lower().strip()
    if not cleaned:
        return vec
    # Combine unigrams, bigrams, and trigrams so Chinese and English both match well
    tokens: List[str] = []
    for n in (2, 3):
        for i in range(max(0, len(cleaned) - n + 1)):
            seg = cleaned[i : i + n].strip()
            if len(seg) >= 2:
                tokens.append(seg)
    if not tokens:
        tokens = [cleaned]
    for tok in tokens[:800]:
        digest = hashlib.blake2b(tok.encode("utf-8"), digest_size=8).digest()
        idx = int.from_bytes(digest[:4], "little") % dims
        sign = 1.0 if (digest[4] & 1) == 0 else -1.0
        vec[idx] += sign
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [round(v / norm, 6) for v in vec]


def cosine_similarity(a: Optional[List[float]], b: Optional[List[float]]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return dot / (na * nb)


async def embed_text(db: Session, text: str) -> List[float]:
    cfg = get_model_settings(db).get("embedding", {})
    dims = int(cfg.get("dimensions") or settings.embedding_dimensions)
    if _has_real_key(cfg) and cfg.get("enabled", True):
        url = _build_endpoint_url(cfg["baseUrl"], "/embeddings")
        headers = {
            "Authorization": f"Bearer {(cfg.get('apiKey') or 'ollama').strip()}",
            "Content-Type": "application/json",
        }
        body: Dict[str, Any] = {"model": cfg["model"].strip(), "input": text[:8000]}
        if dims and "text-embedding-3" in cfg["model"]:
            body["dimensions"] = dims
        try:
            resp = await _post_with_smart_proxy(
                url,
                headers=headers,
                json_body=body,
                timeout=25.0,
                bypass_proxy=bool(cfg.get("bypassProxy", False)),
            )
            resp.raise_for_status()
            data = resp.json()
            emb = data["data"][0]["embedding"]
            if isinstance(emb, list) and len(emb) > 0:
                return [float(x) for x in emb]
        except Exception:
            pass
    return local_fallback_embedding(text, dims=dims)


async def call_chat_llm(
    db: Session,
    slot_name: str,
    messages: List[Dict[str, Any]],
    json_mode: bool = False,
) -> Optional[str]:
    all_cfg = get_model_settings(db)
    slot = all_cfg.get(slot_name, {})
    if not _has_real_key(slot) or not slot.get("enabled", True):
        # Fallback to chatLlm if extractLlm is unconfigured
        if slot_name == "extractLlm":
            slot = all_cfg.get("chatLlm", {})
        if not _has_real_key(slot) or not slot.get("enabled", True):
            return None

    url = _build_endpoint_url(slot["baseUrl"], "/chat/completions")
    headers = {
        "Authorization": f"Bearer {(slot.get('apiKey') or 'ollama').strip()}",
        "Content-Type": "application/json",
    }
    body: Dict[str, Any] = {
        "model": slot["model"].strip(),
        "messages": messages,
    }
    model_low = slot["model"].lower()
    if not any(r in model_low for r in ("reasoner", "o1", "o3", "o4")):
        body["temperature"] = float(slot.get("temperature") or 0.3)
    if json_mode and "reasoner" not in model_low:
        body["response_format"] = {"type": "json_object"}

    try:
        resp = await _post_with_smart_proxy(
            url,
            headers=headers,
            json_body=body,
            timeout=60.0,
            bypass_proxy=bool(slot.get("bypassProxy", False)),
        )
        resp.raise_for_status()
        data = resp.json()
        return data["choices"][0]["message"]["content"]
    except Exception:
        return None


async def describe_image_with_multimodal(
    db: Session, image_bytes: bytes, mime_type: str, filename: str
) -> str:
    all_cfg = get_model_settings(db)
    slot = all_cfg.get("multimodal", {})
    if not (_has_real_key(slot) and slot.get("enabled", False)):
        return (
            f"已上传图片文件《{filename}》（{len(image_bytes) // 1024} KB）。\n"
            f"提示：当前未启用多模态视觉模型 API Key，请前往「模型配置 → 多模态扩展模型」填入兼容 API Key 后，即可自动执行书页 OCR 与架构图语义解析。"
        )
    b64 = base64.b64encode(image_bytes).decode("ascii")
    messages = [
        {
            "role": "user",
            "content": [
                {
                    "type": "text",
                    "text": "请提取这张图片（可能是书页划线、思维导图或架构图）中的所有核心文字、金句与结构化知识要点，用清晰中文 Markdown 输出。",
                },
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:{mime_type};base64,{b64}"},
                },
            ],
        }
    ]
    res = await call_chat_llm(db, "multimodal", messages, json_mode=False)
    return res or f"多模态解析未能返回内容，已保留图片元数据：《{filename}》。"


async def test_model_connection(
    slot_name: str, slot_cfg: Dict[str, Any]
) -> Tuple[bool, int, str]:
    t0 = time.perf_counter()
    if not _has_real_key(slot_cfg):
        elapsed = int((time.perf_counter() - t0) * 1000) + 12
        return (
            False,
            elapsed,
            "请先填入有效的 API Key、Base URL 与模型名称（本地 Ollama 可免填 Key）",
        )

    suffix = "/embeddings" if slot_name == "embedding" else "/chat/completions"
    target_url = _build_endpoint_url(slot_cfg["baseUrl"], suffix)
    model_id = (slot_cfg.get("model") or "").strip()
    api_key = (slot_cfg.get("apiKey") or "ollama").strip()
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    try:
        if slot_name == "embedding":
            body: Dict[str, Any] = {
                "model": model_id,
                "input": "MindWeave connectivity test",
            }
        else:
            body = {
                "model": model_id,
                "messages": [{"role": "user", "content": "Hi, reply OK."}],
            }
        resp = await _post_with_smart_proxy(
            target_url,
            headers=headers,
            json_body=body,
            timeout=25.0,
            bypass_proxy=bool(slot_cfg.get("bypassProxy", False)),
        )
        elapsed = int((time.perf_counter() - t0) * 1000)
        if resp.status_code < 300:
            print(f"[ModelTest] OK slot={slot_name} url={target_url} model={model_id} ({elapsed}ms)")
            return True, elapsed, f"连通成功（HTTP {resp.status_code} · {elapsed}ms · {target_url}）"
        err_body = resp.text[:300].replace("\n", " ")
        print(f"[ModelTest] FAIL slot={slot_name} url={target_url} model={model_id} HTTP {resp.status_code}: {err_body}")
        return (
            False,
            elapsed,
            f"HTTP {resp.status_code}（请求地址：{target_url}，模型：{model_id}）：{err_body}",
        )
    except Exception as exc:
        elapsed = int((time.perf_counter() - t0) * 1000)
        print(f"[ModelTest] EXC slot={slot_name} url={target_url} model={model_id}: {type(exc).__name__}: {exc}")
        return (
            False,
            elapsed,
            f"网络/连接异常（{type(exc).__name__}，请求地址：{target_url}）：{exc}",
        )


def extract_json_object(raw: str) -> Optional[Dict[str, Any]]:
    """Safely extract JSON object from LLM response (handles ```json fences)."""
    if not raw:
        return None
    cleaned = raw.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.split("\n", 1)[-1]
        if cleaned.endswith("```"):
            cleaned = cleaned[:-3]
        cleaned = cleaned.strip()
    try:
        obj = json.loads(cleaned)
        return obj if isinstance(obj, dict) else None
    except Exception:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start != -1 and end > start:
            try:
                obj = json.loads(cleaned[start : end + 1])
                return obj if isinstance(obj, dict) else None
            except Exception:
                return None
    return None
