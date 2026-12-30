import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import httpx
import pytest
from pydantic import ValidationError
from asgi_lifespan import LifespanManager
from test_author_requests import ORIGIN, WRITE_HEADERS, establish_session
from test_drafts_postgres import apps, browser

from app.config import Settings


def settings(**values):
    return Settings(database_url="postgresql+psycopg://localhost/unused", _env_file=None, **values)


def test_ai_defaults_and_server_requirements():
    assert settings().ai_mode == "webllm"
    assert settings(ai_mode="disabled").ai_enabled is False
    with pytest.raises(ValidationError):
        settings(ai_mode="server")
    for url in ("file:///tmp", "https://a:b@example.org", "https://api.deepseek.com"):
        with pytest.raises(ValidationError):
            settings(ai_mode="server", ai_base_url=url, ai_model="m", ai_api_key="test-key")
    assert settings(ai_mode="server", ai_base_url="http://localhost:11434/v1",
                    ai_model="local", ai_free=True).ai_model_name == "local"
    with pytest.raises(ValidationError):
        paid(ai_usd_per_million_tokens=100, ai_max_request_usd="0.01")


def paid(**values):
    return settings(**(dict(ai_mode="server", ai_base_url="https://api.deepseek.com",
                           ai_api_key="test-key", ai_model="deepseek-v4-pro",
                           ai_daily_budget_usd="1", ai_max_request_usd="1") | values))


@pytest.mark.anyio
@pytest.mark.parametrize("stream", [True, False])
async def test_deepseek(stream):
    from app.ai import complete

    def respond(request):
        assert request.headers["authorization"] == "Bearer test-key"
        body = json.loads(request.content)
        assert body["thinking"] == {"type": "disabled"}
        assert body["max_tokens"] == 1024 and body["stream"] is stream
        assert body["model"] == "deepseek-v4-pro"
        message = {"role": "assistant", "reasoning_content": "private", "content": "answer"}
        usage = {"prompt_tokens": 2, "completion_tokens": 7, "total_tokens": 9}
        if stream:
            chunks = [{"choices": [{"delta": message, "finish_reason": "stop"}]},
                      {"choices": [], "usage": usage}]
            return httpx.Response(200, headers={"content-type": "text/event-stream"},
                                  text="".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n")
        return httpx.Response(200, json={"choices": [{"message": message, "finish_reason": "stop"}],
                                         "usage": usage})

    result = await complete(paid(ai_stream=stream, ai_usd_per_million_tokens=2),
                            [{"role": "user", "content": "hi"}], httpx.MockTransport(respond))
    assert result == ("answer", 18)


@pytest.mark.anyio
@pytest.mark.parametrize("mode", ["disabled", "webllm"])
async def test_no_server(mode, monkeypatch):
    from app.main import create_app

    monkeypatch.setenv("MARKLETTO_AI_MODE", mode)
    monkeypatch.setenv("MARKLETTO_DATABASE_URL", "postgresql+psycopg://localhost/unused")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=create_app()), base_url="https://localhost") as client:
        page = (await client.get("/")).text
        assert ('id="ask-ai"' in page) == (mode == "webllm")
        assert ("data-worker-url" in page) == (mode == "webllm")
        assert (await client.post("/ai/generate")).status_code == 404


PROMPT = {"messages": [{"role": "user", "content": "private"}]}


@pytest.fixture
def server(apps, monkeypatch):
    for key, value in dict(MODE="server", MODEL_NAME="Writing model", MODEL="hidden-model",
                           BASE_URL="https://upstream.invalid/v1", API_KEY="test-key",
                           DAILY_BUDGET_USD="1", MAX_REQUEST_USD="1", MAX_INPUT_BYTES="12",
                           REQUESTS_PER_MINUTE="100").items():
        monkeypatch.setenv("MARKLETTO_AI_" + key, value)
    return apps


@pytest.mark.integration
@pytest.mark.anyio
async def test_admission_and_restart(server, monkeypatch):
    calls = []

    async def mock(settings, messages):
        calls.append(1)
        return "answer", None

    monkeypatch.setattr("app.ai.complete", mock)
    async with LifespanManager(server()) as manager, browser(manager) as client:
        html = (await client.get("/")).text
        assert "Writing model" in html
        for secret in ("test-key", "hidden-model", "upstream.invalid", "data-worker-url", 'id="picker"'):
            assert secret not in html
        path = "/ai/generate"
        assert (await client.post(path, headers=WRITE_HEADERS, json=PROMPT)).status_code == 403
        await establish_session(client)
        assert (await client.post(path, json=PROMPT)).status_code == 403
        for key in ("model", "base_url", "max_tokens", "tools"):
            bad = await client.post(path, headers=WRITE_HEADERS, json=PROMPT | {key: "x"})
            assert bad.status_code == 422 and "private" not in bad.text
        long = {"messages": PROMPT["messages"] * 2}
        assert (await client.post(path, headers=WRITE_HEADERS, json=long)).status_code == 413
        results = await asyncio.gather(*(client.post(path, headers=WRITE_HEADERS, json=PROMPT) for _ in range(2)))
        assert sorted(r.status_code for r in results) == [200, 429]
    async with LifespanManager(server()) as manager, browser(manager) as client:
        await establish_session(client)
        assert (await client.post(path, headers=WRITE_HEADERS, json=PROMPT)).json()["detail"] == "budget"
    assert len(calls) == 1


@pytest.mark.anyio
async def test_local_compatible_endpoint():
    from app.ai import complete

    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            requests.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]}')

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as http:
        thread = threading.Thread(target=http.serve_forever)
        thread.start()
        try:
            local = settings(ai_mode="server", ai_base_url=f"http://127.0.0.1:{http.server_port}/v1",
                             ai_model="local", ai_free=True)
            assert await complete(local, PROMPT["messages"]) == ("ok", None)
        finally:
            http.shutdown()
            thread.join()
    assert len(requests) == 1
    path, body = requests[0]
    assert path == "/v1/chat/completions" and "thinking" not in body


@pytest.mark.integration
@pytest.mark.anyio
@pytest.mark.parametrize("status,detail", [(401, "credentials"), (402, "funds"), (429, "rate"),
                                           (503, "unavailable"), (307, "unavailable"),
                                           (200, "length"), (0, "timeout")])
async def test_failures_never_retry_or_refund(server, monkeypatch, status, detail, caplog):
    from app.ai import complete

    calls = []

    async def respond(request):
        calls.append(1)
        if not status:
            await asyncio.Event().wait()
        return httpx.Response(status, headers={"Location": "https://other.invalid"},
                              json={"error": "private test-key", "choices": [
                                  {"message": {"content": "private"}, "finish_reason": "length"}]})

    monkeypatch.setenv("MARKLETTO_AI_TIMEOUT_SECONDS", "1")
    monkeypatch.setattr("app.ai.complete", lambda s, m: complete(s, m, httpx.MockTransport(respond)))
    async with LifespanManager(server()) as manager, browser(manager) as client:
        await establish_session(client)
        result = await client.post("/ai/generate", json=PROMPT, headers=WRITE_HEADERS)
        assert result.json() == {"detail": detail}
        assert "test-key" not in caplog.text and "private" not in caplog.text
        denied = await client.post("/ai/generate", json=PROMPT, headers=WRITE_HEADERS)
        assert denied.json() == {"detail": "budget"}
    assert len(calls) == 1


@pytest.mark.integration
@pytest.mark.anyio
async def test_global_limits_and_settlement(server, monkeypatch):
    started, release = asyncio.Event(), asyncio.Event()

    async def mock(settings, messages):
        started.set()
        await release.wait()
        return "ok", 1

    monkeypatch.setattr("app.ai.complete", mock)
    monkeypatch.setenv("MARKLETTO_AI_MAX_CONCURRENT", "1")
    monkeypatch.setenv("MARKLETTO_AI_GLOBAL_REQUESTS_PER_MINUTE", "2")
    monkeypatch.setenv("MARKLETTO_AI_DAILY_BUDGET_USD", "2")
    async with (LifespanManager(server()) as one, LifespanManager(server()) as two,
                browser(one) as a, browser(two) as b):
        await establish_session(a)
        await establish_session(b)
        path = "/ai/generate"
        first = asyncio.create_task(a.post(path, headers=WRITE_HEADERS, json=PROMPT))
        await asyncio.wait_for(started.wait(), 5)
        try:
            assert (await b.post(path, headers=WRITE_HEADERS, json=PROMPT)).json()["detail"] == "rate"
        finally:
            release.set()
        assert (await first).status_code == 200
        assert (await b.post(path, headers=WRITE_HEADERS, json=PROMPT)).status_code == 200
        assert (await a.post(path, headers=WRITE_HEADERS, json=PROMPT)).json()["detail"] == "rate"


@pytest.mark.anyio
async def test_disconnect_cancels_upstream(monkeypatch):
    from app.ai import until_disconnect
    from fastapi import HTTPException

    closed = asyncio.Event()

    async def mock(*args):
        try:
            await asyncio.Event().wait()
        finally:
            closed.set()

    monkeypatch.setattr("app.ai.complete", mock)
    with pytest.raises(HTTPException) as error:
        await until_disconnect(asyncio.create_task(asyncio.sleep(0)), paid(), PROMPT["messages"])
    assert error.value.status_code == 499 and closed.is_set()


@pytest.mark.anyio
async def test_intermediate_usage_does_not_reduce_reservation():
    from app.ai import complete

    def respond(request):
        chunks = [
            {"choices": [{"delta": {"content": "first"}}],
             "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}},
            {"choices": [{"delta": {"content": " last"}, "finish_reason": "stop"}]},
        ]
        return httpx.Response(200, headers={"content-type": "text/event-stream"},
                              text="".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n")

    result = await complete(paid(ai_stream=True, ai_usd_per_million_tokens=5),
                            PROMPT["messages"], httpx.MockTransport(respond))
    assert result == ("first last", None)


@pytest.mark.anyio
async def test_disconnected_during_admission_never_dispatches(monkeypatch):
    from fastapi import HTTPException
    from app.ai import generate

    calls = []
    admitting = threading.Event()
    disconnected = threading.Event()

    def slow_reserve(*args):
        admitting.set()
        disconnected.wait(timeout=0.25)
        return object()

    async def mock(*args):
        calls.append("dispatch")
        return "answer", None

    class Request:
        client = None
        app = SimpleNamespace(state=SimpleNamespace(security_settings=paid(), engine=None))

        async def body(self):
            return json.dumps(PROMPT).encode()

        async def receive(self):
            await asyncio.to_thread(admitting.wait, 1)
            disconnected.set()
            return {"type": "http.disconnect"}

    monkeypatch.setattr("app.ai.complete", mock)
    monkeypatch.setattr("app.ai.reserve", slow_reserve)
    monkeypatch.setattr("app.ai.finish", lambda engine, reservation, cost: calls.append(cost))
    with pytest.raises(HTTPException) as error:
        await generate(Request(), SimpleNamespace(close=lambda: None), SimpleNamespace(session_id=1))
    assert error.value.status_code == 499
    assert calls == [0]


@pytest.mark.integration
@pytest.mark.anyio
@pytest.mark.parametrize("rotate", ["session", "ip"])
async def test_rate_limit_survives_rotation(server, monkeypatch, rotate):
    async def mock(*args):
        return "ok", 1

    monkeypatch.setattr("app.ai.complete", mock)
    monkeypatch.setenv("MARKLETTO_AI_REQUESTS_PER_MINUTE", "1")
    monkeypatch.setenv("MARKLETTO_AI_DAILY_BUDGET_USD", "2")
    host = "192.0.2.1" if rotate == "ip" else "127.0.0.1"
    async with (LifespanManager(server()) as manager, browser(manager) as a,
                httpx.AsyncClient(base_url=ORIGIN, transport=httpx.ASGITransport(
                    app=manager.app, client=(host, 1234))) as b):
        await establish_session(a)
        if rotate == "session":
            await establish_session(b)
        else:
            b.cookies.update(a.cookies)
        assert (await a.post("/ai/generate", json=PROMPT, headers=WRITE_HEADERS)).status_code == 200
        denied = await b.post("/ai/generate", json=PROMPT, headers=WRITE_HEADERS)
        assert denied.status_code == 429 and "retry-after" in denied.headers
