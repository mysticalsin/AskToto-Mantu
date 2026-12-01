# Teams presence

Cloudflare Worker that joins a Teams meeting for a signed-in member of that chat. It installs the
Teams app into the meeting chat, posts the memo "Métis is recording this call.", joins muted using
service-hosted media, and leaves. It does not capture meeting audio.

Routes: `POST /v1/presence/join`, `POST /v1/presence/leave`, `POST /v1/presence/callback`,
`POST /api/messages`, `GET /v1/presence/health`.

## Owner setup

Follow steps O-2 through O-9 in the Teams join plan, section 4. This package does not deploy
itself, does not create an Entra app, and does not call a live tenant. The owner fills the
`<set by owner>` vars in `wrangler.jsonc` locally (do not commit the real values), sets the secret
with `wrangler secret put PRESENCE_CLIENT_SECRET`, and deploys from a reviewed commit. The messaging
endpoint is `https://<worker host>/api/messages`. The calling webhook is
`https://<worker host>/v1/presence/callback`.

After the bot leaves, it removes its chat install. Set `PRESENCE_UNINSTALL` to `off` to keep the
install. `PRESENCE_UNINSTALL` is not listed in `wrangler.jsonc`; anything other than `off` uninstalls.

## Turn it off

Set `PRESENCE_ENABLED` to any value other than `on`. Joins then return 503 with state `disabled`
and make no outbound call. A call already in progress is left on the next callback or alarm.
`GET /v1/presence/health` stays available and reports `enabled: false`.
