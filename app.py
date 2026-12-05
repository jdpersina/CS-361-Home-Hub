from flask import Flask, render_template, jsonify, request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from dotenv import load_dotenv
from pathlib import Path
import math
import os
import requests
import time

load_dotenv(Path(__file__).parent / ".env")

app = Flask(__name__)

HUB_TIMEZONE = "America/New_York"
FAMILY = ["Dan", "Liv", "Leo", "Sarah"]
UNDO_SECONDS = 5
MAIN_PROGRAM_PORT = int(os.environ.get("MAIN_PROGRAM_PORT", "5001"))
CALENDAR_SERVICE_URL = os.environ["CALENDAR_SERVICE_URL"]
CALENDAR_ID = os.environ.get("CALENDAR_ID", "persinaj")
EVENTS_URL = f"{CALENDAR_SERVICE_URL}/calendars/{CALENDAR_ID}/events"
FLIGHT_SERVICE_URL = os.environ["FLIGHT_SERVICE_URL"]
HUB_LATITUDE = float(os.environ["HUB_LATITUDE"])
HUB_LONGITUDE = float(os.environ["HUB_LONGITUDE"])
OVERHEAD_LIMIT = 12
# Ground distance from the hub that counts as overhead, at any altitude.
OVERHEAD_RADIUS_NM = 8
# adsb.lol, behind the flight service, allows 500 requests a day from one address. Reusing each
# answer for 4 minutes keeps the hub to 360 a day, however many screens are open.
OVERHEAD_CACHE_SECONDS = 240
EARTH_RADIUS_NM = 3440
# How far off the straight line between its airports a plane can be before
# its looked-up route is assumed to belong to a different leg of that flight number.
ROUTE_DETOUR_NM = 40
ROUTE_SERVICE_URL = "https://api.adsbdb.com/v0/callsign"
WEATHER_SERVICE_URL = os.environ["WEATHER_SERVICE_URL"]
HUB_CITY = os.environ["HUB_CITY"]
HUB_COUNTRY = os.environ["HUB_COUNTRY"]
WEATHER_UNIT = "fahrenheit"
# The weather service makes three outside lookups in a row, each allowed 15 seconds.
WEATHER_TIMEOUT_SECONDS = 30
HEADLINES_SERVICE_URL = os.environ["HEADLINES_SERVICE_URL"]
HEADLINE_TOPICS = ["us_news", "world_news", "tech", "science"]
# Most headlines sent to the home card, which shows as many as fit on screen.
HEADLINE_LIMIT = 15
# The headlines service reads each feed in turn, each allowed 5 seconds.
HEADLINES_TIMEOUT_SECONDS = 5 * len(HEADLINE_TOPICS) + 5
REMOTE_VIEW_SERVICE_URL = os.environ["REMOTE_VIEW_SERVICE_URL"]
REMOTE_VIEW_API_TOKEN = os.environ["REMOTE_VIEW_API_TOKEN"]
EXPENSES_SERVICE_URL = os.environ["EXPENSES_SERVICE_URL"]

# callsign -> route dict, or None when adsbdb doesn't know the callsign
route_cache = {}
# The last /api/flights/overhead answer, failures included, and when it was fetched.
overhead_cache = {"fetched": None, "result": None}

def call_service(name, method, url, timeout=10, **kwargs):
    """
    Send a request to a microservice and return its JSON and status code.
    """
    try:
        response = requests.request(method, url, timeout=timeout, **kwargs)
    except requests.RequestException:
        return {"error": f"{name} service is unavailable"}, 503
    return response.json(), response.status_code


### Services ###

def calendar_service(method, url, **kwargs):
    """
    Send a request to the calendar service and return its JSON and status code.
    """
    return call_service("Calendar", method, url, **kwargs)

def flight_service(path, **kwargs):
    """
    Send a request to the flight service and return its JSON and status code.
    """
    return call_service("Flight", "GET", f"{FLIGHT_SERVICE_URL}{path}", **kwargs)

def weather_service(path, **kwargs):
    """
    Send a request to the weather service and return its JSON and status code.
    """
    return call_service("Weather", "GET", f"{WEATHER_SERVICE_URL}{path}",
                        timeout=WEATHER_TIMEOUT_SECONDS, **kwargs)

def headlines_service(path, **kwargs):
    """
    Send a request to the headlines service and return its JSON and status code.
    """
    return call_service("Headlines", "GET", f"{HEADLINES_SERVICE_URL}{path}",
                        timeout=HEADLINES_TIMEOUT_SECONDS, **kwargs)

def remote_view_service(path, **kwargs):
    """
    Send a request to the remote view service, with its API token, and return its JSON and status code.
    """
    return call_service("Remote view", "GET", f"{REMOTE_VIEW_SERVICE_URL}{path}",
                        headers={"Authorization": f"Bearer {REMOTE_VIEW_API_TOKEN}"}, **kwargs)

def expenses_service(method, path, **kwargs):
    """
    Send a request to the recurring expenses service and return its JSON and status code.
    """
    return call_service("Expenses", method, f"{EXPENSES_SERVICE_URL}{path}", **kwargs)

def airport(info):
    return {
        "code": info.get("iata_code") or info["icao_code"],
        "city": info.get("municipality"),
        "latitude": info["latitude"],
        "longitude": info["longitude"],
    }

def distance_nm(lat1, lon1, lat2, lon2):
    """
    Great-circle distance between two points, in nautical miles.
    """
    lat1, lon1, lat2, lon2 = map(math.radians, (lat1, lon1, lat2, lon2))
    a = (math.sin((lat2 - lat1) / 2) ** 2
         + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2)
    return 2 * EARTH_RADIUS_NM * math.asin(math.sqrt(a))

def ground_distance_nm(aircraft):
    """
    Distance along the ground from the hub to the aircraft, or None without a position.
    """
    if aircraft["latitude"] is None or aircraft["longitude"] is None:
        return None
    return distance_nm(HUB_LATITUDE, HUB_LONGITUDE, aircraft["latitude"], aircraft["longitude"])

def on_route(aircraft, route):
    """
    Whether the aircraft is roughly between the route's airports.
    """
    origin, destination = route["origin"], route["destination"]
    position = (aircraft["latitude"], aircraft["longitude"])
    direct = distance_nm(origin["latitude"], origin["longitude"], destination["latitude"], destination["longitude"])
    via_aircraft = (distance_nm(origin["latitude"], origin["longitude"], *position)
                    + distance_nm(*position, destination["latitude"], destination["longitude"]))
    return via_aircraft - direct <= ROUTE_DETOUR_NM

def public_airport(info):
    return {"code": info["code"], "city": info["city"]}

def flight_route(callsign):
    """
    Look up a flight's origin and destination by callsign
    """
    if callsign in route_cache:
        return route_cache[callsign]
    try:
        response = requests.get(f"{ROUTE_SERVICE_URL}/{callsign}", timeout=5)
    except requests.RequestException:
        return None
    if response.status_code == 404:
        route_cache[callsign] = None
        return None
    if not response.ok:
        return None
    flightroute = response.json()["response"]["flightroute"]
    route = {
        "origin": airport(flightroute["origin"]),
        "destination": airport(flightroute["destination"]),
    }
    route_cache[callsign] = route
    return route

###
### Routes ###
###

@app.get("/")
def index():
    return render_template(
        "index.html",
        hub_timezone=HUB_TIMEZONE,
        family=FAMILY,
        undo_seconds=UNDO_SECONDS,
    )

## Calendar routes ##
@app.get("/api/events")
def list_events():
    events, status = calendar_service("GET", EVENTS_URL)
    if status == 200:
        events.sort(key=lambda e: e["start"])
    return jsonify(events), status

@app.post("/api/events")
def add_event():
    form = request.get_json()
    start = datetime.fromisoformat(f"{form['date']}T{form['startTime']}")
    end = datetime.fromisoformat(f"{form['date']}T{form['endTime']}")
    event, status = calendar_service("POST", EVENTS_URL, json={
        "title": form["title"].strip(),
        "participants": form["participants"],
        "description": form.get("description", "").strip(),
        "start": start.strftime("%Y-%m-%dT%H:%M:%S"),
        "timeZone": HUB_TIMEZONE,
        "durationMinutes": int((end - start).total_seconds() // 60),
        "location": form.get("location", "").strip(),
    })
    return jsonify(event), status

@app.delete("/api/events/<uid>")
def delete_event(uid):
    event, status = calendar_service("DELETE", f"{EVENTS_URL}/{uid}")
    return jsonify(event), status

@app.post("/api/events/<uid>/restore")
def restore_event(uid):
    event, status = calendar_service("POST", f"{EVENTS_URL}/{uid}/restore")
    return jsonify(event), status

## Flight routes ##
@app.get("/api/flights/overhead")
def flights_overhead():
    """
    Airborne flights over the hub at any altitude, closest first, for the home screen banner.
    Asks the flight service at most once every OVERHEAD_CACHE_SECONDS.
    """
    now = time.monotonic()
    fetched = overhead_cache["fetched"]
    if fetched is None or now - fetched >= OVERHEAD_CACHE_SECONDS:
        overhead_cache["result"] = overhead_flights()
        overhead_cache["fetched"] = now
    body, status = overhead_cache["result"]
    return jsonify(body), status

def overhead_flights():
    """
    Look up the flights overhead and return their JSON and status code.
    """
    result, status = flight_service("/aircraft/near", params={
        "lat": HUB_LATITUDE,
        "lon": HUB_LONGITUDE,
        "radius": OVERHEAD_RADIUS_NM,
    })
    if status != 200:
        return result, status

    overhead = []
    for a in result["aircraft"]:
        ground = ground_distance_nm(a)
        if a["callsign"] and not a["on_ground"] and ground is not None:
            overhead.append((ground, a))
    overhead.sort(key=lambda pair: pair[0])
    aircraft = [a for _, a in overhead[:OVERHEAD_LIMIT]]

    with ThreadPoolExecutor(max_workers=6) as pool:
        routes = list(pool.map(flight_route, [a["callsign"] for a in aircraft]))

    flights = []
    for a, route in zip(aircraft, routes):
        known = route is not None and on_route(a, route)
        flights.append({
            "callsign": a["callsign"],
            "aircraft_type": a["aircraft_type"],
            "origin": public_airport(route["origin"]) if known else None,
            "destination": public_airport(route["destination"]) if known else None,
        })
    return {"flights": flights}, 200

## Weather routes ##
@app.get("/api/weather")
def current_weather():
    """
    Current temperature, today's high and low, and precipitation for the hub's city.
    """
    weather, status = weather_service("/api/weather/current", params={
        "city": HUB_CITY,
        "country": HUB_COUNTRY,
        "unit": WEATHER_UNIT,
    })
    return jsonify(weather), status

## Headlines routes ##
@app.get("/api/headlines")
def latest_headlines():
    """
    The newest headlines across HEADLINE_TOPICS, plus any topics whose feed couldn't be read.
    """
    # Feeds repeat stories, and one story can be in two topics, so ask for
    # extra and keep the first copy of each title.
    result, status = headlines_service("/api/headlines", params={
        "topics": ",".join(HEADLINE_TOPICS),
        "limit": HEADLINE_LIMIT * 4,
    })
    if status != 200:
        return jsonify(result), status

    seen = set()
    headlines = []
    for h in result["headlines"]:
        key = h["title"].strip().lower()
        if key and key not in seen:
            seen.add(key)
            headlines.append(h)
    return jsonify({"headlines": headlines[:HEADLINE_LIMIT], "failed": result["failed"]})

## Remote view routes ##
@app.get("/api/cameras")
def list_cameras():
    cameras, status = remote_view_service("/api/cameras")
    return jsonify(cameras), status

## Expenses routes ##
@app.get("/api/expenses")
def list_expenses():
    """
    Every recurring expense, soonest due first.
    """
    expenses, status = expenses_service("GET", "/expenses")
    return jsonify(expenses), status

@app.post("/api/expenses")
def add_expense():
    form = request.get_json()
    expense, status = expenses_service("POST", "/expenses", json={
        "name": form["name"].strip(),
        "amount": form["amount"],
        "billing_frequency": form["frequency"],
        "next_due_date": form["dueDate"],
    })
    return jsonify(expense), status

@app.post("/api/expenses/<int:expense_id>/payments")
def pay_expense(expense_id):
    """
    Record the payment due on dueDate, which moves the expense to its next due date.
    """
    form = request.get_json()
    result, status = expenses_service("POST", f"/expenses/{expense_id}/payments", json={
        "due_date": form["dueDate"],
    })
    return jsonify(result), status

if __name__ == "__main__":
    app.run(debug=True, port=MAIN_PROGRAM_PORT)
