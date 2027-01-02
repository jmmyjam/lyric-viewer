# Lyric viewer

A read-only web display for the music currently playing on your Spotify account. It shows the album art, song and artist, and lyrics from LRCLIB where available. Timestamped lyrics follow playback; plain lyrics are shown when no timing is available. It doesn't stream audio, modify playback, or connect to the car.

## Deploy on your NAS

1. Create a folder on your NAS containing only this `docker-compose.yaml`:

   ```yaml
   services:
     lyricglass:
       image: ghcr.io/jmmyjam/lyric-viewer:latest
       container_name: lyricglass
       restart: unless-stopped
       ports:
         - "8787:80"
       environment:
         SPOTIFY_CLIENT_ID: ""
   ```

2. Open SSH, enter that folder, and run this. Run it again to update after a new version is published:

   ```sh
   docker compose pull && docker compose up -d
   ```

   Every push to `main` publishes a new image through GitHub Actions. To build from source instead, use the `docker-compose.yaml` in this repository with `docker compose up -d --build`.

3. The container listens on NAS port **8787**. In your reverse proxy (e.g. Nginx Proxy Manager), create a proxy host for a subdomain you own and forward it to the NAS IP on port **8787** using HTTP. Enable a valid HTTPS certificate. Spotify requires HTTPS for a remote redirect URI.
4. Confirm your new HTTPS URL loads from a device outside the NAS network (including the Tesla, if desired). Do not expose port 8787 directly to the internet; use HTTPS and firewall controls. Restrict access to your household or add an existing reverse-proxy authentication policy if desired.

Port 8787 is an assumed available port; if occupied, edit the left-hand side of `8787:80` in `docker-compose.yaml` and update your proxy.

## Connect Spotify

1. On a computer, visit https://developer.spotify.com/dashboard and create a Personal Web API app using your Spotify Premium account.
2. In the app settings, add your site's **exact redirect URI**, shown on the setup screen. For example, if your site is `https://lyrics.example.com/`, register precisely that URL including its trailing slash. Select **Web API** and save.
3. Copy the app's **Client ID** (not the Client Secret) and either paste it in the website's setup form, or put it between the quotes after `SPOTIFY_CLIENT_ID` in `docker-compose.yaml` and run `docker compose up -d` again. The latter pre-fills it on the Tesla so you do not have to type it there. A Client ID set this way is visible to anyone who can open the site.
4. Open the HTTPS website in the Tesla browser while parked, select **Connect Spotify**, and sign in to the same Spotify account used to play music in the car. Start playing a song in the car's normal Spotify app.
5. The site follows the account's current music and displays available lyrics. The Spotify login and refresh token are stored locally in the browser. Each browser is authorized separately. Use Disconnect in the site's settings to clear its saved token.

## Notes

- Use while parked or for passengers; do not read or interact with it while driving.
- You do not need a Spotify client secret: this uses Spotify's Authorization Code with PKCE flow.
- The only requested OAuth scope is `user-read-currently-playing`.
- Not every song has lyrics or synced lyrics on LRCLIB. Spotify's API and LRCLIB have quotas and availability limits. If playback is not reported by Spotify, play music on the same account and check that the app permits that account.
- The website requires an internet connection to Spotify and LRCLIB.
- The site's files are copied into the image, so changes to `dist/` or `nginx.conf` only appear after a new image is published or built.
- To stop it: `docker compose down`.

### Documentation
- Spotify Developer Dashboard: https://developer.spotify.com/dashboard
- Spotify PKCE: https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow
- Spotify Web API current playback: https://developer.spotify.com/documentation/web-api/reference/get-the-users-currently-playing-track
- Spotify redirect URI requirements: https://developer.spotify.com/documentation/web-api/concepts/redirect_uri
- Lyrics provider: https://lrclib.net/docs
