"""Capability-aware AI gateway router with caching, request budgets, circuit breakers, and strict privacy gates."""

from __future__ import annotations

import sys
import hashlib
import json
import os
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Literal
from urllib.parse import urlparse

ModelRole = Literal["fast_filter", "semantic_director", "vision_multimodal", "independent_eval"]


@dataclass(frozen=True)
class ModelCapabilityProfile:
    model_id: str
    supports_vision: bool
    supports_multi_image: bool
    supports_native_video_understanding: bool
    supports_response_format: bool
    role: ModelRole
    recommended_max_tokens: int
    timeout_seconds: float
    platforms_note: str


# Grounded in live FreeLLMAPI /v1/models inspection + synthetic qualification benchmarks.
MODEL_CAPABILITIES: dict[str, ModelCapabilityProfile] = {
    "qwen3.8-27b": ModelCapabilityProfile(
        model_id="qwen3.8-27b",
        supports_vision=True,
        supports_multi_image=True,
        supports_native_video_understanding=False,
        supports_response_format=False,
        role="fast_filter",
        recommended_max_tokens=1536,
        timeout_seconds=18.0,
        platforms_note="groq / multi-upstream; fast filtering & vision; prompt-enforced JSON",
    ),
    "gemini-3.1-flash-lite": ModelCapabilityProfile(
        model_id="gemini-3.1-flash-lite",
        supports_vision=True,
        supports_multi_image=True,
        supports_native_video_understanding=False,
        supports_response_format=True,
        role="fast_filter",
        recommended_max_tokens=2048,
        timeout_seconds=22.0,
        platforms_note="google / multi-upstream; fast multimodal + structured JSON",
    ),
    "gpt-oss-120b": ModelCapabilityProfile(
        model_id="gpt-oss-120b",
        supports_vision=False,
        supports_multi_image=False,
        supports_native_video_understanding=False,
        supports_response_format=True,
        role="semantic_director",
        recommended_max_tokens=2048,
        timeout_seconds=20.0,
        platforms_note="groq / cloudflare / multi-upstream; text-only semantic reasoning",
    ),
    "nemotron-3.5-lightning-30b-a3b": ModelCapabilityProfile(
        model_id="nemotron-3.5-lightning-30b-a3b",
        supports_vision=False,
        supports_multi_image=False,
        supports_native_video_understanding=False,
        supports_response_format=True,
        role="independent_eval",
        recommended_max_tokens=2048,
        timeout_seconds=26.0,
        platforms_note="nvidia NIM; reasoning-heavy text evaluation; subject to key rate limits",
    ),
    "gemini-3-flash-preview": ModelCapabilityProfile(
        model_id="gemini-3-flash-preview",
        supports_vision=True,
        supports_multi_image=True,
        supports_native_video_understanding=False,
        supports_response_format=False,
        role="vision_multimodal",
        recommended_max_tokens=2048,
        timeout_seconds=26.0,
        platforms_note="google / puter; vision capable; avoid response_format on long schemas (format_ignored risk)",
    ),
    "gemini-3.6-flash": ModelCapabilityProfile(
        model_id="gemini-3.6-flash",
        supports_vision=True,
        supports_multi_image=True,
        supports_native_video_understanding=False,
        supports_response_format=False,
        role="vision_multimodal",
        recommended_max_tokens=2048,
        timeout_seconds=28.0,
        platforms_note="google / puter; higher latency / free-tier 429 risk",
    ),
    "gemini-3.5-flash": ModelCapabilityProfile(
        model_id="gemini-3.5-flash",
        supports_vision=True,
        supports_multi_image=True,
        supports_native_video_understanding=False,
        supports_response_format=False,
        role="vision_multimodal",
        recommended_max_tokens=2048,
        timeout_seconds=28.0,
        platforms_note="google / puter; high latency / frequent free-tier quota pause",
    ),
    "nemotron-3-nano-omni-30b-a3b-reasoning": ModelCapabilityProfile(
        model_id="nemotron-3-nano-omni-30b-a3b-reasoning",
        supports_vision=True,
        supports_multi_image=False,
        supports_native_video_understanding=False,
        supports_response_format=True,
        role="vision_multimodal",
        recommended_max_tokens=2048,
        timeout_seconds=26.0,
        platforms_note="nvidia / waterfall / kenari; :free alias observed; multi-image slow/timeout",
    ),
}

DEFAULT_MODEL_BY_ROLE: dict[ModelRole, str] = {
    "fast_filter": "qwen3.8-27b",
    "semantic_director": "auto",
    "vision_multimodal": "qwen3.8-27b",  # max 3 images/req via Groq; 4/4 single-image + 3/3 3-frame temporal in <0.9s
    "independent_eval": "nemotron-3.5-lightning-30b-a3b",
}


def is_external_gateway_url(url: str) -> bool:
    """Return True if endpoint transfers data externally (including local FreeLLMAPI gateway port 31415)."""
    try:
        parsed = urlparse(url)
        host = (parsed.hostname or "").lower()
        if host not in ("127.0.0.1", "localhost", "::1"):
            return True
        if parsed.port != 31415 and os.environ.get("OSC_OPENAI_LOCAL_ONLY", "").strip() == "1":
            return False
        # FreeLLMAPI on 127.0.0.1:31415 routes to external cloud providers (Google, Groq, NVIDIA NIM, etc.)
        return True
    except Exception:
        return True


def extract_json_object(text: str) -> dict[str, Any]:
    """Safely extract a JSON object from raw model output (stripping markdown fences if present)."""
    cleaned = (text or "").strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start == -1 or end <= start:
            raise
        parsed = json.loads(cleaned[start : end + 1])
    if not isinstance(parsed, dict):
        raise ValueError("Model response was not a JSON object")
    return parsed


@dataclass
class CircuitBreakerState:
    consecutive_failures: int = 0
    open_until_epoch: float = 0.0
    last_error: str = ""


class GatewayRouterState:
    """In-process TTL cache, bounded request budget, and per-model circuit breaker."""

    def __init__(self, cache_ttl_s: float = 600.0, failure_threshold: int = 3, cooldown_s: float = 120.0) -> None:
        self._lock = threading.Lock()
        self._cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._breakers: dict[str, CircuitBreakerState] = {}
        self._session_calls = 0
        self.cache_ttl_s = cache_ttl_s
        self.failure_threshold = failure_threshold
        self.cooldown_s = cooldown_s

    def reset(self) -> None:
        with self._lock:
            self._cache.clear()
            self._breakers.clear()
            self._session_calls = 0

    def get_budget_remaining(self) -> int:
        max_budget = max(1, int(os.environ.get("OSC_AI_SESSION_BUDGET", "60") or 60))
        with self._lock:
            return max(0, max_budget - self._session_calls)

    def get_circuit_status(self, model_id: str) -> Literal["closed", "open"]:
        now = time.time()
        with self._lock:
            st = self._breakers.get(model_id)
            if st and st.open_until_epoch > now:
                return "open"
            return "closed"

    def record_success(self, model_id: str) -> None:
        with self._lock:
            self._breakers[model_id] = CircuitBreakerState()

    def record_failure(self, model_id: str, reason: str, *, immediate_open: bool = False) -> str:
        now = time.time()
        with self._lock:
            st = self._breakers.setdefault(model_id, CircuitBreakerState())
            st.consecutive_failures += 1
            st.last_error = reason[:200]
            if immediate_open or st.consecutive_failures >= self.failure_threshold:
                st.open_until_epoch = now + self.cooldown_s
                return "open"
            return "closed"

    def cache_get(self, key: str) -> dict[str, Any] | None:
        now = time.time()
        with self._lock:
            hit = self._cache.get(key)
            if not hit:
                return None
            exp, val = hit
            if exp < now:
                self._cache.pop(key, None)
                return None
            return dict(val)

    def cache_set(self, key: str, value: dict[str, Any]) -> None:
        with self._lock:
            if len(self._cache) >= 256:
                oldest = min(self._cache.items(), key=lambda kv: kv[1][0])[0]
                self._cache.pop(oldest, None)
            self._cache[key] = (time.time() + self.cache_ttl_s, dict(value))

    def consume_budget(self) -> bool:
        max_budget = max(1, int(os.environ.get("OSC_AI_SESSION_BUDGET", "60") or 60))
        with self._lock:
            if self._session_calls >= max_budget:
                return False
            self._session_calls += 1
            return True


ROUTER_STATE = GatewayRouterState()


def select_model_for_role(role: ModelRole, requested_model: str | None = None) -> str:
    """Resolve explicit model or capability-appropriate default without calling all models."""
    if requested_model and requested_model.strip():
        return requested_model.strip()
    env_override = os.environ.get("OSC_OPENAI_MODEL", "").strip()
    if env_override:
        return env_override
    return DEFAULT_MODEL_BY_ROLE[role]


def call_openai_compatible_routed(
    *,
    messages: list[dict[str, Any]],
    role: ModelRole = "semantic_director",
    requested_model: str | None = None,
    base_url: str | None = None,
    api_key: str | None = None,
    allow_external_transfer: bool = False,
    timeout_s: float | None = None,
    max_retries: int = 1,
    require_vision: bool = False,
    router_state: GatewayRouterState | None = None,
) -> dict[str, Any]:
    """Execute a bounded, cached, circuit-broken OpenAI-compatible request with full model provenance."""
    state = router_state or ROUTER_STATE
    resolved_url = (base_url or os.environ.get("OSC_OPENAI_BASE_URL", "http://127.0.0.1:31415/v1")).strip()
    model_id = select_model_for_role(role, requested_model)

    if is_external_gateway_url(resolved_url) and not allow_external_transfer:
        return {
            "ok": False,
            "requestedModel": model_id,
            "reportedModel": None,
            "circuitState": state.get_circuit_status(model_id),
            "cacheHit": False,
            "attemptsMade": 0,
            "error": "external_transfer_not_authorized",
        }

    cap = MODEL_CAPABILITIES.get(model_id)
    if require_vision and cap is not None and not cap.supports_vision:
        return {
            "ok": False,
            "requestedModel": model_id,
            "reportedModel": None,
            "circuitState": state.get_circuit_status(model_id),
            "cacheHit": False,
            "attemptsMade": 0,
            "error": f"model_lacks_vision_capability:{model_id}",
        }

    if state.get_circuit_status(model_id) == "open":
        return {
            "ok": False,
            "requestedModel": model_id,
            "reportedModel": None,
            "circuitState": "open",
            "cacheHit": False,
            "attemptsMade": 0,
            "error": f"circuit_open:{model_id}",
        }

    cache_payload = json.dumps({"url": resolved_url, "model": model_id, "messages": messages}, sort_keys=True)
    cache_key = hashlib.sha256(cache_payload.encode("utf-8")).hexdigest()
    cached = state.cache_get(cache_key)
    if cached is not None:
        cached["cacheHit"] = True
        return cached

    resolved_key = api_key if api_key is not None else os.environ.get("OSC_OPENAI_API_KEY", "").strip()
    eff_timeout = float(timeout_s or (cap.timeout_seconds if cap else 22.0))
    max_tokens = cap.recommended_max_tokens if cap else 1536
    use_rf = bool(cap.supports_response_format) if cap else False

    body: dict[str, Any] = {
        "model": model_id,
        "temperature": 0.15,
        "max_tokens": max_tokens,
        "messages": messages,
    }
    if use_rf:
        body["response_format"] = {"type": "json_object"}
    if model_id.startswith("gemini-3") and not require_vision:
        body["reasoning_effort"] = "low"

    endpoint = resolved_url.rstrip("/") + "/chat/completions"
    headers = {"Content-Type": "application/json"}
    if resolved_key:
        headers["Authorization"] = f"Bearer {resolved_key}"

    started = time.monotonic()
    deadline = started + eff_timeout
    attempts = 0
    last_err = ""
    bounded_retries = max(0, min(2, int(max_retries)))

    for attempt in range(bounded_retries + 1):
        if not state.consume_budget():
            return {
                "ok": False,
                "requestedModel": model_id,
                "reportedModel": None,
                "circuitState": state.get_circuit_status(model_id),
                "cacheHit": False,
                "attemptsMade": attempts,
                "error": "request_budget_exhausted",
            }
        attempts += 1
        req = urllib.request.Request(endpoint, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            last_err = "TimeoutError"
            break
        try:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({})) if urlparse(endpoint).hostname in ("127.0.0.1", "localhost", "::1") else urllib.request.build_opener()
            with opener.open(req, timeout=remaining) as response:
                payload = json.loads(response.read(2 * 1024 * 1024).decode("utf-8"))
            content = ((payload.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
            parsed = extract_json_object(content)
            state.record_success(model_id)
            route = payload.get("_routed_via")
            upstream = route.get("platform") if isinstance(route, dict) else (route or payload.get("provider"))
            out = {
                "ok": True,
                "requestedModel": model_id,
                "reportedModel": payload.get("model"),
                "reportedProvider": upstream if isinstance(upstream, str) else None,
                "elapsedMs": round((time.monotonic() - started) * 1000),
                "circuitState": "closed",
                "cacheHit": False,
                "attemptsMade": attempts,
                "parsed": parsed,
                "usage": payload.get("usage"),
            }
            print("OSC_AI_STAGE " + json.dumps({k: out.get(k) for k in ("ok", "requestedModel", "reportedModel", "reportedProvider", "elapsedMs", "attemptsMade")}), file=sys.stderr)
            state.cache_set(cache_key, out)
            return out
        except TimeoutError:
            last_err = "TimeoutError"
            c_state = state.record_failure(model_id, last_err)
            if c_state == "open":
                break
        except urllib.error.HTTPError as exc:
            last_err = f"HTTPError_{exc.code}"
            # Do not retry auth or client 400 errors; open circuit on 429 rate-limit pauses
            if exc.code in (401, 403, 404):
                state.record_failure(model_id, last_err, immediate_open=True)
                break
            if exc.code == 429:
                state.record_failure(model_id, last_err, immediate_open=True)
                break
            c_state = state.record_failure(model_id, last_err)
            if c_state == "open":
                break
        except Exception as exc:
            last_err = f"{type(exc).__name__}"
            c_state = state.record_failure(model_id, last_err)
            if c_state == "open":
                break

        if attempt < bounded_retries:
            time.sleep(min(1.0, 0.35 * (attempt + 1)))

    return {
        "ok": False,
        "requestedModel": model_id,
        "reportedModel": None,
        "circuitState": state.get_circuit_status(model_id),
        "cacheHit": False,
        "attemptsMade": attempts,
        "error": last_err or "provider_call_failed",
    }
