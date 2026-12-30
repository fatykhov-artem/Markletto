"""Short PostgreSQL transactions; never hold a connection during inference."""

from datetime import timedelta
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import text


def reserve(state, session_id, host):
    settings = state.security_settings
    allowed, retry = state.rate_limiter.consume_pair("ai", str(session_id), host)
    if not allowed:
        raise HTTPException(429, "rate", headers={"Retry-After": str(retry)})
    amount = int(settings.ai_max_request_usd * 1_000_000)
    limit = int(settings.ai_daily_budget_usd * 1_000_000)
    slot = uuid4()
    with state.engine.begin() as conn:
        # Serialize admission across processes, including across UTC midnight.
        conn.execute(text("SELECT pg_advisory_xact_lock(772301, 9)"))
        now = conn.scalar(text("SELECT clock_timestamp()"))
        day = conn.scalar(text("SELECT timezone('UTC', :now)::date"), {"now": now})
        params = {"now": now, "minute": now - timedelta(minutes=1)}
        conn.execute(text("DELETE FROM ai_slots WHERE started <= :minute AND expires <= :now"), params)
        recent, active = conn.execute(text(
            "SELECT count(*) FILTER (WHERE started > :minute), "
            "count(*) FILTER (WHERE expires > :now) FROM ai_slots"
        ), params).one()
        if recent >= settings.ai_global_requests_per_minute or active >= settings.ai_max_concurrent:
            raise HTTPException(429, "rate")
        if amount:
            reserved = conn.scalar(text(
                "INSERT INTO ai_daily(day, micro_usd) VALUES (:day, :amount) "
                "ON CONFLICT(day) DO UPDATE SET micro_usd = ai_daily.micro_usd + :amount "
                "WHERE ai_daily.micro_usd + :amount <= :limit RETURNING micro_usd"
            ), {"day": day, "amount": amount, "limit": limit})
            if reserved is None:
                raise HTTPException(429, "budget")
        conn.execute(text("INSERT INTO ai_slots VALUES (:id, :now, :expires)"),
                     {"id": slot, "now": now,
                      "expires": now + timedelta(seconds=settings.ai_timeout_seconds + 10)})
    return slot, day, amount


def finish(engine, reservation, cost):
    slot, day, amount = reservation
    with engine.begin() as conn:
        released = conn.scalar(text(
            "UPDATE ai_slots SET expires = started WHERE id = :id AND expires > started RETURNING id"
        ), {"id": slot})
        # Unknown outcome (including cancellation) keeps the entire reservation.
        if released and amount and cost is not None:
            conn.execute(text("UPDATE ai_daily SET micro_usd = micro_usd + :delta WHERE day = :day"),
                         {"delta": cost - amount, "day": day})
