# Test an ordinary JSON webhook with FastAPI

To discover what a real service sends, use [Start capture in the Webhooks inspector](../../docs/plugins.md#memory-scheduling-and-webhooks). This example demonstrates forwarding after you know the sender’s format.

In the Webhooks inspector, create a route named `deploy`, set a signing secret, choose event `deployment_status`, and project the field `state`. Pick a workspace, instruction and session destination, then save. Use the same secret for the relay. From the repository root, in Bash or Zsh:

```sh
read -rs ROAM_TEST_SECRET
export ROAM_TEST_SECRET
uv run apps/pig-roam/examples/webhooks/fastapi_relay.py
```

Paste the secret at the hidden prompt and press Enter. If the inspector shows a listener port other than 8644, set `PIG_ROAM_WEBHOOK_PORT` before launching the relay.

In a second terminal, simulate the external sender:

```sh
curl -i http://127.0.0.1:8000/events \
  -H 'Content-Type: application/json' \
  --data-binary '{"state":"success"}'
```

Expect **202** and a receipt. Repeat the command to get **200** and the same receipt. Change the state to `"failed"` for a distinct delivery. Choose **Refresh history** in Webhooks to check the execution result and open its session. Posting the same unsigned JSON directly to `http://127.0.0.1:8644/webhooks/deploy` returns **404**.

The simulator sends plain JSON. The relay signs those exact bytes for Roam. It accepts local test traffic only. For a hosted sender, authenticate the inbound request using a mechanism that service supports before forwarding it. Stop the relay with Ctrl-C.
