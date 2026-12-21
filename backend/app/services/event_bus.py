from __future__ import annotations

import asyncio
import json
from datetime import datetime
from typing import Any, Dict, Set


class GraphEventBus:
    """In-memory pub/sub event bus powering GET /api/v1/events (SSE) for real-time UI sync."""

    def __init__(self) -> None:
        self._subscribers: Set[asyncio.Queue] = set()
        self._version: int = 1

    @property
    def version(self) -> int:
        return self._version

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=32)
        self._subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        self._subscribers.discard(q)

    def publish(
        self,
        action: str,
        summary: str = "",
        source: str = "system",
        node_id: str | None = None,
    ) -> Dict[str, Any]:
        self._version += 1
        event = {
            "type": "graph_changed",
            "version": self._version,
            "action": action,
            "source": source,
            "summary": summary,
            "nodeId": node_id,
            "timestamp": datetime.utcnow().isoformat() + "Z",
        }
        payload = json.dumps(event, ensure_ascii=False)
        dead: list[asyncio.Queue] = []
        for q in list(self._subscribers):
            try:
                if q.full():
                    try:
                        q.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                q.put_nowait(payload)
            except Exception:
                dead.append(q)
        for q in dead:
            self._subscribers.discard(q)
        return event


event_bus = GraphEventBus()
