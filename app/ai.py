"""Same-origin writing assistant. Only text messages cross the trust boundary."""

import asyncio
import logging
import math
from typing import Literal

import httpx
import openai
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy.exc import SQLAlchemyError

from app.ai_limits import finish, reserve
from app.authors import WriteAuthor, WriteSession, deny_request
from app.config import AI_MAX_MESSAGES, Settings

router = APIRouter()
# SDK debug output includes request bodies and upstream exception details.
logging.getLogger("openai._base_client").setLevel(logging.WARNING)


class Message(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["system", "user", "assistant"]
    content: str = Field(min_length=1)


class Prompt(BaseModel):
    model_config = ConfigDict(extra="forbid")
    messages: list[Message] = Field(min_length=1, max_length=AI_MAX_MESSAGES)


def usage_cost(settings, usage):
    """Round up using an operator-supplied ceiling for every billed token."""
    if not settings.ai_usd_per_million_tokens or not usage:
        return None
    counts = usage.prompt_tokens, usage.completion_tokens, usage.total_tokens
    if not all(type(n) is int and n > 0 for n in counts) or sum(counts[:2]) != counts[2]:
        return None
    if usage.total_tokens > 10**12:
        return None
    return math.ceil(usage.total_tokens * settings.ai_usd_per_million_tokens)


async def complete(settings: Settings, messages, transport=None):
    options = {}
    if settings.ai_base_url.host == "api.deepseek.com":
        options["extra_body"] = {"thinking": {"type": "disabled"}}
    if settings.ai_stream and settings.ai_usd_per_million_tokens:
        options["stream_options"] = {"include_usage": True}
    async with httpx.AsyncClient(follow_redirects=False, trust_env=False, transport=transport) as http:
        client = openai.AsyncOpenAI(
            api_key=settings.ai_api_key.get_secret_value() or "local",
            base_url=str(settings.ai_base_url), http_client=http,
            max_retries=0, timeout=settings.ai_timeout_seconds,
        )
        response = await client.chat.completions.create(
            messages=messages, model=settings.ai_model, max_tokens=settings.ai_max_output_tokens,
            stream=settings.ai_stream, **options,
        )
        if settings.ai_stream:
            parts = []
            reason = usage = None
            async with response:
                async for chunk in response:
                    # Only the final chunk can settle a reservation. Some
                    # compatible servers report partial running totals.
                    usage = chunk.usage
                    if chunk.choices:
                        choice = chunk.choices[0]
                        parts.append(choice.delta.content or "")
                        reason = choice.finish_reason or reason
            content = "".join(parts)
        else:
            choice = response.choices[0]
            content, reason, usage = choice.message.content, choice.finish_reason, response.usage
        if reason == "length" or (usage and usage.completion_tokens and
                                  usage.completion_tokens > settings.ai_max_output_tokens):
            raise HTTPException(422, "length")
        if reason != "stop" or not content or not content.strip():
            raise HTTPException(502, "unavailable")
        return content, usage_cost(settings, usage)


async def wait_for_disconnect(request):
    while (await request.receive())["type"] != "http.disconnect":
        continue


async def until_disconnect(disconnect, settings, messages):
    upstream = asyncio.create_task(complete(settings, messages))
    try:
        async with asyncio.timeout(settings.ai_timeout_seconds):
            done, _ = await asyncio.wait((disconnect, upstream), return_when=asyncio.FIRST_COMPLETED)
            if disconnect in done:
                raise HTTPException(499, "cancelled")
            return upstream.result()
    finally:
        upstream.cancel()
        await asyncio.gather(upstream, return_exceptions=True)


@router.post("/ai/generate")
async def generate(request: Request, session: WriteSession, identity: WriteAuthor):
    if identity is None:
        deny_request(request, 403, "Session required", "missing_session")
    session_id = identity.session_id
    await asyncio.to_thread(session.close)
    state = request.app.state
    settings = state.security_settings
    try:
        prompt = Prompt.model_validate_json(await request.body())
    except ValidationError:
        raise HTTPException(422, "invalid") from None
    if sum(len(m.content.encode()) for m in prompt.messages) > settings.ai_max_input_bytes:
        raise HTTPException(413, "overflow")
    host = request.client.host if request.client else "unknown"
    cost = None
    disconnect = asyncio.create_task(wait_for_disconnect(request))
    try:
        reservation = await asyncio.to_thread(reserve, state, session_id, host)
        try:
            if disconnect.done():
                cost = 0  # No upstream task has been started.
                raise HTTPException(499, "cancelled")
            content, cost = await until_disconnect(disconnect, settings, prompt.model_dump()["messages"])
            return {"content": content}
        finally:
            await asyncio.to_thread(finish, state.engine, reservation, cost)
    except HTTPException:
        raise
    except (TimeoutError, openai.APITimeoutError):
        raise HTTPException(504, "timeout") from None
    except openai.APIStatusError as exc:
        code = {401: "credentials", 403: "credentials", 402: "funds", 429: "rate"}.get(
            exc.status_code, "unavailable")
        raise HTTPException(429 if code == "rate" else 503, code) from None
    except SQLAlchemyError:
        raise HTTPException(503, "unavailable") from None
    except Exception:
        # Never reflect provider bodies, SDK errors or malformed completions.
        raise HTTPException(502, "unavailable") from None
    finally:
        disconnect.cancel()
        await asyncio.gather(disconnect, return_exceptions=True)
