# Subway Rush: World Tour

Created and developed by **Shahid Azam** ([GitHub](https://github.com/shahidazam2020-oss)).

A 3D endless runner for the browser, built with plain JavaScript and [three.js](https://threejs.org). No build step, no install, works offline.

<!-- Add screenshots to docs/ and link them here, e.g. ![Gameplay](docs/gameplay.png) -->

## World Tour

Seven destinations, each with its own palette, building style, landmark, street decor, train livery, weather and music: **Islamabad** (Faisal Mosque, Margalla Hills, flags), **London** (Big Ben, London Eye, Tower Bridge, double-decker buses, rain), **Ankara** (Anitkabir, Atakule), **Riyadh** (Kingdom Centre-style towers, dunes, palms, drifting dust), **Dubai** (Burj Khalifa-style tower, skyline), **Paris** (Eiffel Tower, low Haussmann-style blocks), **Tokyo** (Tokyo Tower, neon signs, night sky, petals). Islamabad is open from the start; the others unlock when your best score reaches 400, 900, 1500, 2300, 3300 and 4500.

## About the developer

The in-game **About** screen shows Shahid Azam's profile and links (GitHub, Portfolio, LinkedIn, ResearchGate, email). Only the details provided by the developer are shown.

## Features

- Three-lane running, jump, roll, fast-drop, ramps onto train roofs
- Speed ramps up the longer you survive; moving trains and barriers
- Power-ups: **Magnet** (pulls coins), **Super sneakers** (higher jumps), **Score x2**
- Three runners, unlocked with coins you collect
- Graphics presets (Low/Medium/High/Ultra: resolution scale and shadow quality)
- Progress saved in the browser: best score, coin wallet, selected runner, sound setting
- Menu, runner select, settings, pause/resume, restart, game-over stats
- Keyboard and touch (swipe) controls, fullscreen, auto-pause when the tab is hidden
- Responsive: desktop, tablet, Android and iPhone, portrait and landscape

## Online multiplayer

2 to 8 players race 1000 m on the same seeded track. Create a private room and share the code or link, join by code, use Quick Match, or play Solo.

**Architecture.** `server/server.js` (Node + `ws`) is authoritative: it runs a 30 Hz simulation of every player against the shared track in `shared/track.js` (lane changes, jump and roll physics, obstacle collisions, coins, penalties, finish order). Clients only send inputs (`L`, `R`, `J`, `D`); scores, positions, crashes and results always come from the server, and any score or position a client sends is ignored. Clients predict their own movement, reconcile to 15 Hz snapshots, and render opponents interpolated about 110 ms in the past. The server validates and size-limits every message, rate-limits each connection, drops dead sockets, and removes abandoned rooms. A dropped player has 30 seconds to rejoin automatically with a session token.

### Run it (local)

```bash
cd server && npm install && npm start     # serves the game AND the WebSocket server
```

Open <http://localhost:3000>, press **Multiplayer**, create a room. Run `npm test` in `server/` for the automated end-to-end test (real WebSocket clients).

### Test with two devices on the same Wi-Fi

1. Start the server as above and find your computer's LAN IP (`ipconfig` on Windows, `ifconfig`/`ip a` on macOS/Linux), e.g. `192.168.1.20`.
2. Allow Node through your firewall if asked.
3. On the second device open `http://192.168.1.20:3000`, press Multiplayer, and join with the room code.

### Play with people anywhere (deployment)

Players on different networks need the server reachable on the internet over `wss://`.

**Server (pick one):**
- **Render:** push the repo to GitHub, then *New > Blueprint* and select it (`render.yaml` is included). Set `ALLOWED_ORIGINS` to your site origin. You get `https://<name>.onrender.com`.
- **Docker host (Fly.io, Railway, etc.):** `Dockerfile` is included; it listens on `$PORT`. Hosts provide TLS, so the server is reachable as `wss://`.
- Environment variables: see `server/.env.example` (`PORT`, `ALLOWED_ORIGINS`, `SERVE_CLIENT`). No secrets are used by the client.

**Client:** either let the server host the game too (open its URL), or publish to GitHub Pages and set your server in `config.js`:

```js
window.SERVER_URL = 'wss://<name>.onrender.com';
```

A page served over `https://` can only use `wss://`; the game shows a clear error otherwise. Players can also paste a server address under *Multiplayer > Server address*.

### Limits

Rooms live in server memory (a restart ends all rooms). Free hosting tiers may sleep, so the first connection can take a while.

## How to play

| Action | Keyboard | Touch |
|---|---|---|
| Change lane | Left/Right or A/D | Swipe left/right |
| Jump | Up, W or Space | Swipe up |
| Roll / fast-drop | Down or S | Swipe down |
| Pause | Esc or P | Pause button |

Red-white barriers: jump. Yellow-black signs: roll. Trains: change lane or ride a grey ramp onto the roof. Bumping a train's side twice in a few seconds ends the run.

## Run locally

ES modules need a server (double-clicking `index.html` won't work):

```bash
python3 -m http.server 8000   # or: npx serve .
```

Open <http://localhost:8000>.

## Deploy to GitHub Pages

1. Push this folder to a GitHub repository (the `.nojekyll` file is already included).
2. Go to **Settings > Pages**, choose **Deploy from a branch**, branch `main`, folder `/ (root)`, then **Save**.
3. After about a minute the game is live at `https://<username>.github.io/<repo>/`.

## Project structure

```
index.html        screens, HUD, import map
css/style.css     all styling and responsive rules
src/main.js       game: world, spawning, physics, input, power-ups, UI wiring, saves
shared/track.js   deterministic seeded track + game rules (client and server)
server/           authoritative multiplayer server (Node + ws) and tests
src/net.js        WebSocket client with auto-resume
config.js         production server address
vendor/three/     three.js (MIT), vendored for offline use
assets/           optional custom player.glb
```

## Customising

- Tuning (speed, gravity, jump height, etc.): `CONFIG` at the top of `src/main.js`.
- Runners: edit the `CHARS` array. Power-ups: the `PU` table.
- Custom 3D character: export a GLB with run/jump/roll clips, save it as `assets/player.glb`, and set `playerModel: 'assets/player.glb'` in `CONFIG`.

## Technologies

HTML5, CSS3, JavaScript (ES modules), three.js, Web Audio API (synthesised sound effects), localStorage.

## Credits and licenses

- Game code: MIT (see `LICENSE`).
- three.js: (c) three.js authors, MIT (`vendor/three/LICENSE`).
- All art, landmarks (simplified low-poly interpretations) and music/sound are generated in code; no third-party assets are used.
- Original game with its own name and characters; not affiliated with any commercial endless-runner franchise.
