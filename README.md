# Fleet Watch
A student-style truck tracking project: role logins, SQLite database, live map, GPS and cab photos from a phone, unauthorised-movement and panic alerts.

## Run
Needs Node.js 22.13 or newer. No npm packages to install.

    npm start

Two logins (`control`, `driver1`) are printed on first run. Open http://localhost:3000.
Use a normal window for `control` and a private window for `driver1`.

## Phone as tracker
Browsers only allow GPS and camera on `localhost` or HTTPS. To use a phone, deploy behind HTTPS.

## How it works
Driver phone -> Node server -> SQLite -> control room page (refreshes every 4 s).

## Full dashboard
Sign in as `control` and open `/dashboard` for shifts, deliveries, routes, weather, safety alerts, reports and more. It uses simulated trucks, saves to the database, and is separate from the live GPS data.

## Limitations
Learning project, not for real emergencies. Sessions reset on restart, no HTTPS built in, one sample truck, and it cannot track a truck while the driver's page is closed. A real deployment needs a hardware tracker.

## Privacy
Location and photos are personal information (POPIA). Tell drivers and get proper advice before real use.
## Live road information
Route: OSRM (map data © OpenStreetMap contributors). Weather: Open-Meteo.
Traffic: TomTom (set the TOMTOM_KEY environment variable before npm start).