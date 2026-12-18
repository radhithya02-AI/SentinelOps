# Deploying a public demo

The console goes to Vercel as a static site; the API runs on a Python host. The steps use Render,
whose settings are in [render.yaml](../render.yaml).

**Read this first.** Hosted, the API asks visitors to sign up (it is on whenever `SENTINEL_ALLOWED_HOSTS`
is set, or with `SENTINEL_REQUIRE_LOGIN=true`). Each account has its own SQLite file next to the main
database, so people never see each other's incidents. There is no rate limiting, password reset or email,
and the free disk is wiped on redeploy, accounts included. Visitors can still keep the small server busy
with evaluations. Remediation is simulated, so nothing real can be touched. Do not host it with
`SENTINEL_REASONER=claude`: strangers would spend your money. No secret key is needed: session tokens
are random and stored hashed. The v1 page at the API root has no login, so it stops working when hosted.

## 1. Deploy the backend

1. In Render: **New → Blueprint**, connect this repository and apply `render.yaml`.
2. When asked for `SENTINEL_CORS_ORIGINS`, enter your Vercel URL if you know it. Otherwise enter any
   placeholder and change it in step 3.
3. Wait for the deploy, note the public URL (`https://<name>.onrender.com`) and open
   `<that URL>/health`. It should answer `{"status":"ok","mode":"mock"}`.

On another host: install with `pip install .`, start with
`uvicorn sentinelops.api:create_app --factory --host 0.0.0.0 --port $PORT`, and set
`SENTINEL_ALLOWED_HOSTS` to the public host name (no `https://`). Without it every request gets
HTTP 400. If the host's health checks send a different Host name, add that one too.

## 2. Deploy the console

1. In Vercel: **Add New → Project**, import this repository.
2. Set **Root Directory** to `frontend`. The framework is detected as Vite. Use Node 22 or newer.
3. Add the environment variable `VITE_API_BASE_URL` = the backend URL, with no path.
4. Deploy.

`VITE_` variables are written into the build. **After changing one, redeploy**, or the old value
stays. It is visible to every visitor, so never put a secret in a `VITE_` variable.

## 3. Allow the console's origin, then check

1. On the backend set `SENTINEL_CORS_ORIGINS` to the production URL, for example
   `https://your-project.vercel.app` (comma-separated for more than one), and let it redeploy.
   Vercel's preview URLs change on every deploy and are not covered.
2. Smoke check (PowerShell; replace both URLs):

```powershell
curl.exe -s https://YOUR-API.onrender.com/health
```

```powershell
curl.exe -s -i -H "Origin: https://your-project.vercel.app" https://YOUR-API.onrender.com/health
```

The second must include `access-control-allow-origin` with your Vercel URL.

3. Open the console: it shows **Connected**. Simulate an incident, run triage and approve it.

## Data and cold starts

Render's free plan sleeps after 15 minutes without traffic and takes about a minute to wake; the
console says it is waiting. Its disk is wiped on every sleep, restart and redeploy, so the demo
starts clean each time. To keep data, use a paid plan with a persistent disk and set
`SENTINEL_DB_PATH` to a file on it, such as `/var/data/sentinelops.db`.
