# Home Hub

A family hub web app with a Flask backend. The backend acts as an API gateway: the browser only talks to
this app, and this app forwards requests to the microservices.

| Service | Folder | URL |
|---|---|---|
| Hub (this app) | `Main Program` | `http://localhost:5001` |
| Calendar Microservice | `Calendar Microservice` | `http://localhost:5011` |
| Flight Tracker Microservice | `FlightMicroservice/Flight-Tracker-Microservice` | `http://127.0.0.1:5021` |
| Weather Microservice | `Weather-Microservice` | `http://127.0.0.1:5031` |
| Headlines Microservice | `Headlines-Microservice` | `http://127.0.0.1:5041` |
| Remote View Microservice | `Remote-View-Microservice` | `http://127.0.0.1:5051`, plus MediaMTX for the video |
| Recurring Expenses Microservice | `Recurring_Expenses` | `http://127.0.0.1:5009` |

Requires Python 3.10+. Each service runs in its own terminal.

The home screen is laid out for an iPad on its side (landscape, about 1133×744 to 1366×1024): the date, weather, bills, calendar, cameras, and headlines all fit on one screen without scrolling. The headlines and bills cards show as many items as fit in them, so a short screen like the iPad mini shows the week's bill total without the list.



## Hub setup

```bash
cd "Main Program"
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # then set your home's coordinates, city, and country in .env
python app.py
```

Open `http://localhost:5001`.

## Calendar Microservice setup



```bash
cd "Calendar Microservice"
pip install -r requirements.txt
python app.py
```

The hub uses the `persinaj` calendar (`data/events/persinaj.json`).



## Flight Tracker setup

The Flight Tracker looks up live aircraft from [adsb.lol](https://api.adsb.lol), so it needs an internet
connection. No API key is required.

```bash
cd FlightMicroservice/Flight-Tracker-Microservice
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

The service starts on `http://127.0.0.1:5021`. To check that it's running:

```bash
curl http://127.0.0.1:5021/health
# {"status": "ok"}
```

With the Flight Tracker and the hub both running, the hub exposes:

| Hub route | What it returns |
|---|---|
| `GET /api/flights/overhead` | Airborne flights within 8 nm of the hub along the ground, at any altitude, closest first, with origin and destination. Shown in the home screen banner. |

To try it: `curl http://localhost:5001/api/flights/overhead`

Routes come from the free [adsbdb.com](https://www.adsbdb.com) database, since ADS-B doesn't include them. Airlines reuse flight numbers across legs, so a route is only shown when the aircraft is actually between its two airports; otherwise the banner shows "Route unknown".

adsb.lol allows 500 requests a day from one internet address, and it answers `429` once they're used
up, until the daily window resets. So the hub reuses each answer for 4 minutes
(`OVERHEAD_CACHE_SECONDS`), which keeps it to 360 requests a day however many screens are open.
Restarting the hub clears that cache. If the banner says "Flight tracker unavailable" while the service is
running, check the quota:

```bash
curl -sI https://api.adsb.lol/v2/point/40.7128/-74.0060/8 | grep -i ratelimit
# x-ratelimit-remaining: 0 means it's used up; x-ratelimit-reset is the seconds until it resets
```

If the Flight Tracker isn't running, this route returns `503` with
`{"error": "Flight service is unavailable"}`. If adsb.lol can't be reached or has run out of requests, it
returns `502` with `{"error": "Flight data provider is unavailable"}`.



## Weather Microservice setup

The Weather Microservice uses REST Countries and Geoapify to find the city, and Open-Meteo for the weather, so it needs an internet connection and two API keys. Create `Weather-Microservice/.env` with:

```bash
GEOAPIFY_API_KEY=your-geoapify-key
REST_COUNTRIES_API_KEY=your-rest-countries-key
```

Then start it:

```bash
cd Weather-Microservice
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

The service starts on `http://127.0.0.1:5031`. To check that it's running:

```bash
curl http://127.0.0.1:5031/health
# {"service": "weather-microservice", "status": "ok"}
```

With the Weather Microservice and the hub both running, the hub exposes:

| Hub route | What it returns |
|---|---|
| `GET /api/weather` | Current weather for `HUB_CITY`, `HUB_COUNTRY` in Fahrenheit: `temperature`, today's `high` and `low`, `precipitation` (inches), `precipitation_probability`, and `updated_at`. |

To try it: `curl http://localhost:5001/api/weather`

If the Weather Microservice isn't running, this route returns `503` with `{"error": "Weather service is unavailable"}`. If its API keys are missing, it returns `500` with `{"error": "GEOAPIFY_API_KEY is missing from .env."}`.



## Headlines Microservice setup

The Headlines Microservice reads RSS feeds (BBC, NPR, and others), so it needs an internet connection.
No API key is required.

```bash
cd Headlines-Microservice
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

The service starts on `http://127.0.0.1:5041`. To check that it's running:

```bash
curl http://127.0.0.1:5041/health
# {"service": "headlines-microservice", "status": "ok"}
```

With the Headlines Microservice and the hub both running, the hub exposes:

| Hub route | What it returns |
|---|---|
| `GET /api/headlines` | Up to 15 of the newest headlines (`HEADLINE_LIMIT`) across `HEADLINE_TOPICS` (US news, world news, tech, science), as `{"headlines": [...], "failed": [...]}`. Each headline has `title`, `link`, `summary`, `published`, `source`, and `topic`. `failed` lists topics whose feed couldn't be read. Repeated titles are dropped. |

To try it: `curl http://localhost:5001/api/headlines`

If the Headlines Microservice isn't running, this route returns `503` with
`{"error": "Headlines service is unavailable"}`.

## Remote View Microservice setup

The Remote View Microservice lists cameras and hands out watch links. The video itself comes from
MediaMTX, which runs next to it. Follow `Remote-View-Microservice/README.md` to create its `.venv` and
its `.env` (which sets `API_TOKEN`), then start MediaMTX and the service in two terminals:

```bash
cd Remote-View-Microservice
./run_mediamtx.sh
```

```bash
cd Remote-View-Microservice
source .venv/bin/activate
python app.py
```

The service starts on `http://127.0.0.1:5051`. Copy its `API_TOKEN` into `REMOTE_VIEW_API_TOKEN` in
`Main Program/.env`; the hub sends it with every request. To check that the service is running:

```bash
curl http://127.0.0.1:5051/health
# {"service": "remote-view-microservice", "status": "ok"}
```

With the Remote View Microservice and the hub both running, the hub exposes:

| Hub route | What it returns |
|---|---|
| `GET /api/cameras` | Every camera as `[{"id", "name", "online", "webrtc_url", "hls_url"}]`. |

To try it: `curl http://localhost:5001/api/cameras`

The hub page keeps a player connected to every camera for as long as it is open, even while the
Remote view is closed. MediaMTX keeps an on-demand camera like `test_camera` running while it has a
viewer, so the cameras show "Streaming" a few seconds after the hub loads and "View cameras" opens
straight onto live video. If the Remote View Microservice isn't running, this route returns `503` with
`{"error": "Remote view service is unavailable"}`. If the tokens don't match, it returns `401`.

The browser plays the stream straight from MediaMTX's `webrtc_url`. Because the hub calls the
service at `127.0.0.1`, those links point at `127.0.0.1` too, which only works in a browser on the same
computer. To watch from the iPad, set `STREAM_HOST` in `Remote-View-Microservice/.env` to this
computer's LAN address and restart both MediaMTX and the service.

## Recurring Expenses Microservice setup

The Recurring Expenses Microservice stores bills in `Recurring_Expenses/expenses.sqlite3`, which it
creates on first launch. No API key is required.

```bash
cd Recurring_Expenses
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python recurring_expenses.py
```

The service starts on `http://127.0.0.1:5009`. To check that it's running:

```bash
curl http://127.0.0.1:5009/expenses
# [] until a bill is added
```

With the Recurring Expenses Microservice and the hub both running, the hub exposes:

| Hub route | What it returns |
|---|---|
| `GET /api/expenses` | Every bill, soonest due first, as `[{"id", "name", "amount", "billing_frequency", "next_due_date"}]`. `amount` is a string like `"85.40"`. |
| `POST /api/expenses` | Adds a bill from `{"name", "amount", "frequency", "dueDate"}`, where `frequency` is `weekly`, `monthly`, or `yearly` and `dueDate` is `YYYY-MM-DD`. Returns `201` and the saved bill. |
| `POST /api/expenses/<id>/payments` | Marks the bill paid for `{"dueDate"}`, its current `next_due_date`, and moves it to its next due date. Returns `201` with the updated `expense`. |

To try it: `curl http://localhost:5001/api/expenses`

The home screen's Bills card shows the total due in the next 7 days (overdue bills included) and the
soonest bills. "View bills" opens the Bills view, where you can add a bill or mark one paid. The service
has no undo for a payment, so marking a bill paid asks first. If the service isn't running, these routes
return `503` with `{"error": "Expenses service is unavailable"}`. Invalid fields return `400` with the
service's error message, and paying a date other than the bill's next due date returns `409`.

## Configuration

Settings are read from environment variables. The hub loads them from `Main Program/.env`, which
is ignored by git so your home's location stays private. `.env.example` is the template.

| Variable | Default | Purpose |
|---|---|---|
| `MAIN_PROGRAM_PORT` | `5001` | Port the hub runs on |
| `CALENDAR_SERVICE_PORT` | — | Calendar Microservice port, e.g. `5011` |
| `FLIGHT_SERVICE_PORT` | — | Flight Tracker port, e.g. `5021` |
| `WEATHER_SERVICE_PORT` | — | Weather Microservice port, e.g. `5031` |
| `HEADLINES_SERVICE_PORT` | — | Headlines Microservice port, e.g. `5041` |
| `REMOTE_VIEW_SERVICE_PORT` | — | Remote View Microservice port, e.g. `5051` |
| `EXPENSES_SERVICE_PORT` | — | Recurring Expenses Microservice port, `5009` |
| `CALENDAR_SERVICE_URL` | required | Calendar Microservice address, e.g. `http://127.0.0.1:${CALENDAR_SERVICE_PORT}` |
| `FLIGHT_SERVICE_URL` | required | Flight Tracker address, e.g. `http://127.0.0.1:${FLIGHT_SERVICE_PORT}` |
| `WEATHER_SERVICE_URL` | required | Weather Microservice address, e.g. `http://127.0.0.1:${WEATHER_SERVICE_PORT}` |
| `HEADLINES_SERVICE_URL` | required | Headlines Microservice address, e.g. `http://127.0.0.1:${HEADLINES_SERVICE_PORT}` |
| `REMOTE_VIEW_SERVICE_URL` | required | Remote View Microservice address, e.g. `http://127.0.0.1:${REMOTE_VIEW_SERVICE_PORT}` |
| `EXPENSES_SERVICE_URL` | required | Recurring Expenses Microservice address, e.g. `http://127.0.0.1:${EXPENSES_SERVICE_PORT}` |
| `REMOTE_VIEW_API_TOKEN` | required | Must match `API_TOKEN` in `Remote-View-Microservice/.env` |
| `HUB_LATITUDE` | required | Center of the flight search |
| `HUB_LONGITUDE` | required | Center of the flight search |
| `HUB_CITY` | required | City for the weather, e.g. `New York` |
| `HUB_COUNTRY` | required | Country for the weather, e.g. `United States` |
| `CALENDAR_ID` | `persinaj` | Which calendar the hub reads and writes |

The hub sends requests to each microservice's `*_SERVICE_URL`. In `.env.example` those URLs are built
from the `*_SERVICE_PORT` values with `${...}`, so each port only needs to be set once. Each port has to
match the port set in that microservice's own `app.py` (`recurring_expenses.py` for Recurring Expenses).

The hub's time zone is Eastern (`HUB_TIMEZONE = "America/New_York"` in `app.py`), which handles the
switch between EST and EDT automatically.
