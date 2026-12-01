"""One shared VLM adapter, several analysis threads: per-run state must not leak between them."""

from __future__ import annotations

import threading
from pathlib import Path

from app.models.vlm_vision import OpenAiCompatibleVlmVisionModel
from app.storage.quarantine import QuarantineStore


def test_inventory_and_progress_callback_are_per_thread(tmp_path: Path) -> None:
    adapter = OpenAiCompatibleVlmVisionModel(
        model_id="vlm", chat_model_id="m", base_url="https://example.test/v1", api_key="k",
        quarantine=QuarantineStore(tmp_path / "q"), cache_root=tmp_path / "c",
    )
    adapter._last_inventory = {"case": "A"}
    adapter.progress_callback = print
    seen: dict[str, object] = {}

    def other() -> None:
        seen["inventory"] = adapter._last_inventory
        seen["callback"] = adapter.progress_callback
        adapter._last_inventory = {"case": "B"}

    t = threading.Thread(target=other)
    t.start()
    t.join()
    assert seen == {"inventory": {}, "callback": None}
    assert adapter._last_inventory == {"case": "A"}
    assert adapter.progress_callback is print
