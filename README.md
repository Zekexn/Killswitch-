# Killswitch online server

Runs accounts, friends, lobbies, QUICK MATCH and the in-match relay. It also serves the game page,
so opening your Render address in a browser plays the game too.

## Deploy on Render (free)
1. Upload all the files in this folder to a new GitHub repository (no folders needed, everything is at the top level).
2. render.com > New > Web Service > pick the repository.
3. Runtime: Node. Build command: `npm install`. Start command: `npm start`. Plan: Free. Create.
4. When it says "Live", open the address (like https://killswitch-xxxx.onrender.com). You should see the game.
5. In the game: MULTIPLAYER > create an account > QUICK MATCH. For the Android app, type the address in
   the SERVER ADDRESS box (without https://, e.g. killswitch-xxxx.onrender.com), or send it to Claude to build into the app.

## Notes
- Free plan sleeps after ~15 min idle; the first connection can take up to a minute.
- Free plan disk is wiped on restart/redeploy, so accounts and friends reset. A free database is the fix.
- Quick match: 1v1 starts when 2 players are searching; free-for-all starts at 8 players or 10 seconds after 2+ are searching.
- `node test.js` runs a local self-test (start the server with PORT=3055 first).
