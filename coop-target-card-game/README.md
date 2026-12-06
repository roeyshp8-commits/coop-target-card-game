# Co-op Target Card Game — Prototype

A browser card game for 3–6 players. Each round the team tries to hit an event's
target total with one secret card each.

## Run it on your computer

1. Install Node.js (version 18 or newer) from https://nodejs.org (pick "LTS").
2. Open a terminal in this folder and run:

   ```
   npm install
   npm start
   ```

3. Open http://localhost:3000 in your browser.
4. To test with several players on one computer, open extra windows in
   private/incognito mode (each private window counts as a different player).

## Change the game without touching code

All numbers live in the `data` folder:

| File | What it holds |
|---|---|
| `data/config.json` | Hand contents, 3-player extra card, and for each player count: rounds, failure tokens, special pool size |
| `data/events.json` | The 20 event cards (name, exact/ranged, tolerance, target for 3/4/5/6 players) |
| `data/specials.json` | The special cards (timing window, effect text, number of copies) |

The files are read again when a room is created (config) and when a game starts
(events, specials), so edits apply to the next room/game. The host can also change
the config values in the lobby before starting.

When the server starts, it checks every exact event target and prints a WARNING
if a target cannot be made with the cards in the hand.

## Deploy for free on Render

1. Create a free account at https://github.com and upload this folder as a new
   repository (on the GitHub site: "New repository", then "uploading an existing
   file", and drag in every file and folder **except** `node_modules`).
2. Create a free account at https://render.com and sign in with GitHub.
3. In Render, click **New +** → **Web Service**, and pick your repository.
4. Fill in:
   - **Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free
5. Click **Create Web Service**. Wait until the log says "Server running".
6. Your game is at the address Render shows at the top (like
   `https://your-game.onrender.com`). Share that link with friends.

Note: on Render's free plan the server sleeps when nobody uses it, and the first
visit can take up to a minute to wake it. All games are kept in memory, so a
restart or sleep ends any running games.

## Files

- `server.js` — web server and real-time messages (Express + Socket.IO)
- `game.js` — all game rules
- `public/` — the pages the browser shows (`index.html`, `style.css`, `client.js`)
- `data/` — the editable game data

## Rules decisions for this prototype

- Only **one special card** can be used per round, in any of the three windows.
- When Announce or Call Out shows a player's card, that player can no longer change
  their pick this round.
- If the host disconnects (including a page refresh), the next player to have joined
  becomes host.
