# Métis Teams app package

The package is a calling bot. It joins the Teams call Métis is recording, tells the room,
captures no audio, and leaves when recording stops. It asks for one RSC permission,
`Calls.JoinGroupCalls.Chat` (Application). It does not ask for media, chat read, or an
in-meeting notification permission.

Developer links in the manifest are filled from `VALID_DOMAIN`
(`https://<domain>/`, `/privacy`, `/terms`). No address is stored in this folder.

## O-3 Azure Bot

Create a single-tenant Azure Bot that uses the app registration from the Teams join plan.
Display name `Métis` (use `Metis` if the portal rejects the accent). Upload `color.png`.
Set the messaging endpoint to `https://<worker host>/api/messages` and, on the Teams channel
calling tab, enable calling with webhook `https://<worker host>/v1/presence/callback`.
Do not turn on media.

## O-6 Teams app package

Build the zip below. In Teams admin center, upload it as a new app and allow it for the
pilot users. Copy the catalog id (Graph `appCatalogs/teamsApps` filtered by `externalId`)
into the worker variable named in the plan. If the admin center asks, grant the RSC consent
on the app's Permissions page.

## Build

Regenerate the icons from `build/icon.png` (same bytes every run):

```sh
node teams-app/build-icons.mjs
```

Fill the template and write `teams-app/dist/metis-teams-app.zip` (git-ignored). The script
checks the app id is a GUID, the version is three numbers, the domain is a hostname, and
no placeholder remains. It does not print the app id.

```sh
PRESENCE_APP_ID=<guid> VERSION=<x.y.z> VALID_DOMAIN=<host> node teams-app/package.mjs
```

Use a fictitious id when trying the script. Do not commit the zip or a real id.
