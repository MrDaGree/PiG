# /// script
# requires-python = ">=3.10"
# dependencies = ["fastapi", "httpx", "uvicorn"]
# ///
"""Local test relay for the PiG Roam deploy webhook. Run with uv run."""

import hashlib
import hmac
import os

import httpx
import uvicorn
from fastapi import FastAPI, HTTPException, Request, Response
from starlette.middleware.trustedhost import TrustedHostMiddleware

app = FastAPI()
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
secret = os.environ["ROAM_TEST_SECRET"].encode()
if not secret:
    raise ValueError("Set ROAM_TEST_SECRET to the signing secret for the deploy route")
port = int(os.getenv("PIG_ROAM_WEBHOOK_PORT", "8644"))
destination = f"http://127.0.0.1:{port}/webhooks/deploy"


@app.post("/events")
async def receive(request: Request) -> Response:
    if not request.client or request.client.host != "127.0.0.1" or "origin" in request.headers:
        raise HTTPException(403, "Use a local server-side client for this test")
    if request.headers.get("content-type", "").partition(";")[0].lower() != "application/json":
        raise HTTPException(415, "Send application/json")

    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 256 * 1024:
            raise HTTPException(413, "Event exceeds 256 KiB")
        body.extend(chunk)

    raw = bytes(body)
    headers = {
        "Content-Type": "application/json",
        "X-GitHub-Event": "deployment_status",
        "X-GitHub-Delivery": hashlib.sha256(raw).hexdigest(),
        "X-Hub-Signature-256": "sha256=" + hmac.new(secret, raw, hashlib.sha256).hexdigest(),
    }
    try:
        async with httpx.AsyncClient(trust_env=False, timeout=10) as client:
            result = await client.post(destination, content=raw, headers=headers)
    except httpx.RequestError as exc:
        raise HTTPException(502, "Could not reach the Roam webhook listener") from exc
    return Response(result.content, status_code=result.status_code, media_type="application/json")


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.getenv("RELAY_PORT", "8000")), proxy_headers=False)
