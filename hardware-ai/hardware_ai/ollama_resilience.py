"""Retry and circuit-breaker policy shared by local inference paths."""

import asyncio
from threading import BoundedSemaphore
from time import monotonic

import httpx

from .assistant import ProviderUnavailable

MAX_CONSECUTIVE_FAILURES = 3


class OllamaFailure(ProviderUnavailable):
    def __init__(self, reason, attempts=0):
        super().__init__(reason)
        self.attempts = attempts


class OllamaResilience:
    def __init__(self, *, cooldown=60, clock=monotonic, sleep=asyncio.sleep):
        self.slot = BoundedSemaphore(1)
        self.cooldown, self.clock, self.sleep = cooldown, clock, sleep
        self.failures, self.retry_at, self.backoff_until = 0, 0.0, 0.0

    async def run(self, operation, timeout, *, attempt_timeout=None):
        if not self.slot.acquire(blocking=False):
            raise OllamaFailure("busy")
        try:
            started = self.clock()
            if started < self.retry_at:
                raise OllamaFailure("circuit_open")
            probing = self.failures >= MAX_CONSECUTIVE_FAILURES
            attempts = 0
            reason = "deadline"
            while attempts < (1 if probing else 2):
                remaining = timeout - (self.clock() - started)
                # Preserve the overall deadline and skip a retry with no usable time left.
                delay = max(0.0, self.backoff_until - self.clock())
                if remaining < delay + 0.05:
                    break
                if delay:
                    await self.sleep(delay)
                    remaining = timeout - (self.clock() - started)
                    if remaining < 0.05:
                        break
                attempts += 1
                try:
                    limit = min(remaining, attempt_timeout) if attempt_timeout is not None else remaining
                    value = await asyncio.wait_for(operation(limit, attempts), limit)
                except (ProviderUnavailable, httpx.HTTPError, ValueError, TypeError, KeyError, TimeoutError) as exc:
                    reason = type(exc).__name__
                    self.failures += 1
                    if self.failures >= MAX_CONSECUTIVE_FAILURES:
                        self.retry_at = self.clock() + self.cooldown
                        break
                    if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code < 500 and exc.response.status_code not in {408, 429}:
                        break
                    self.backoff_until = self.clock() + 0.25 * 2 ** (self.failures - 1)
                else:
                    self.failures, self.retry_at, self.backoff_until = 0, 0.0, 0.0
                    return value
            raise OllamaFailure(reason, attempts)
        finally:
            self.slot.release()


class BenchmarkStop:
    """Count failed cases, excluding mocks and requests that never needed inference."""

    def __init__(self):
        self.consecutive = 0

    @property
    def stopped(self):
        return self.consecutive >= MAX_CONSECUTIVE_FAILURES

    def record(self, failed):
        if failed is not None:
            self.consecutive = self.consecutive + 1 if failed else 0
        return self.consecutive >= MAX_CONSECUTIVE_FAILURES
