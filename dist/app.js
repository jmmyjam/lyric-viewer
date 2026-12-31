'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const STORE = { client: 'lg.client', token: 'lg.token', text: 'lg.text', mode: 'lg.mode' };
  const REDIRECT = location.origin + location.pathname;
  const POLL = 6000;
  const read = (key, fallback = null) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
  const remove = (key) => { try { localStorage.removeItem(key); } catch {} };
  const safeJSON = (val) => { try { return JSON.parse(val); } catch { return null; } };
  let clientId = read(STORE.client, window.SPOTIFY_CLIENT_ID || '');
  let token = safeJSON(read(STORE.token));
  let playback = null, track = null, lineEls = [], lyricLines = [], lyricText = '', activeLine = -1;
  let mode = read(STORE.mode, 'sync') === 'all' ? 'all' : 'sync';
  let size = Math.max(0.75, Math.min(1.45, Number(read(STORE.text, '1')) || 1));
  let isDemo = true, lyricKind = 'synced', pollTimer, generation = 0, refreshing = null, polling = false;
  let toastTimer, currentCover = '', currentLyricsKey = '', lyricsAbort = null, lyricsRetryAt = 0;
  const lyricCache = new Map();
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const demo = [
    {ms:0,text:'Past the quiet windows'}, {ms:7000,text:'Underneath a violet sky'},
    {ms:14000,text:'Every mile a little closer'}, {ms:21000,text:'To the places on my mind'},
    {ms:30000,text:'Let the night carry us home'}, {ms:36000,text:'With the city lights below'},
    {ms:43000,text:'Every moment moving slowly'}, {ms:50000,text:'Where the open road will go'},
    {ms:60000,text:'Let the night carry us home'}
  ];

  $('redirectUri').textContent = REDIRECT;
  $('clientId').value = clientId;
  function notify(msg) {
    $('toast').textContent = msg;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').hidden = true, 2800);
  }
  function connection(text, state = '') {
    $('connectionText').textContent = text;
    $('connection').className = 'connection' + (state ? ' ' + state : '');
  }
  function setupError(msg) {
    $('authError').textContent = msg || '';
    $('authError').hidden = !msg;
  }
  function showSetup(msg = '') {
    const opening = $('setup').hidden;
    $('setup').hidden = false;
    $('dashboard').inert = true;
    $('closeSetup').hidden = !(token || !$('settings').hidden);
    $('disconnect').hidden = !token;
    $('preview').hidden = !$('closeSetup').hidden;
    $('setupTitle').textContent = token ? 'Settings' : 'Connect your music';
    $('setupIntro').hidden = !!msg;
    $('setupIntro').textContent = token ? 'Your Spotify account is linked. Reconnect to switch accounts or use a different app.' : 'Link your Spotify account once, and lyrics will follow whatever you play.';
    $('connect').querySelector('span').textContent = token ? 'Reconnect Spotify' : 'Connect Spotify';
    // Polling can call this again while the dialog is open; don't wipe or unfocus what's being typed.
    if (opening) {
      $('clientId').value = clientId;
      $('setupCard').focus();
    }
    setupError(msg);
  }
  function hideSetup() {
    const closing = !$('setup').hidden;
    $('setup').hidden = true;
    $('dashboard').inert = false;
    $('focus').hidden = false;
    $('settings').hidden = false;
    if (closing) $('settings').focus({ focusVisible: false });
  }
  function formatTime(ms) {
    const seconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  }
  function randomString(length) {
    const values = new Uint8Array(length);
    crypto.getRandomValues(values);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
    return Array.from(values, n => alphabet[n % alphabet.length]).join('');
  }
  async function challenge(verifier) {
    const bytes = new TextEncoder().encode(verifier);
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function authorize() {
    setupError('');
    const value = $('clientId').value.trim();
    if (!/^[a-zA-Z0-9_-]{16,128}$/.test(value)) return setupError('Paste the Client ID from your Spotify developer app.');
    if (!window.isSecureContext || !crypto.subtle) return setupError('Spotify requires an HTTPS website (or a loopback address for testing).');
    $('connect').disabled = true;
    try {
      const verifier = randomString(64);
      const state = randomString(48);
      const codeChallenge = await challenge(verifier);
      clientId = value;
      write(STORE.client, clientId);
      sessionStorage.setItem('lg.oauth', JSON.stringify({ verifier, state, clientId, redirect: REDIRECT }));
      const params = new URLSearchParams({
        client_id: clientId, response_type: 'code', redirect_uri: REDIRECT,
        scope: 'user-read-currently-playing', code_challenge_method: 'S256',
        code_challenge: codeChallenge, state
      });
      location.assign('https://accounts.spotify.com/authorize?' + params);
    } catch (error) {
      setupError('Could not start the sign-in flow. Check that browser storage is enabled.');
      $('connect').disabled = false;
    }
  }
  async function tokenRequest(params) {
    const response = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) throw new Error(data.error_description || data.error || 'Spotify authentication request failed.');
    return data;
  }
  function persistToken(data, priorRefresh = '') {
    token = {
      access_token: data.access_token, refresh_token: data.refresh_token || priorRefresh,
      expires_at: Date.now() + Math.max(0, Number(data.expires_in) || 3600) * 1000,
      client_id: clientId
    };
    write(STORE.token, JSON.stringify(token));
  }
  async function processCallback() {
    const params = new URLSearchParams(location.search);
    if (!params.has('code') && !params.has('error')) return false;
    const saved = safeJSON(sessionStorage.getItem('lg.oauth'));
    sessionStorage.removeItem('lg.oauth');
    history.replaceState({}, '', REDIRECT);
    if (params.get('error')) throw new Error('Spotify connection was not approved.');
    if (!saved || !saved.verifier || params.get('state') !== saved.state || saved.redirect !== REDIRECT) {
      throw new Error('The sign-in session expired. Please connect Spotify again.');
    }
    clientId = saved.clientId;
    const data = await tokenRequest({ client_id: clientId, grant_type: 'authorization_code', code: params.get('code'), redirect_uri: REDIRECT, code_verifier: saved.verifier });
    write(STORE.client, clientId);
    persistToken(data);
    return true;
  }
  async function accessToken(force = false) {
    if (!token || !token.access_token || token.client_id !== clientId) throw new Error('Connect your Spotify account to continue.');
    if (!force && Date.now() < token.expires_at - 60000) return token.access_token;
    if (!token.refresh_token) throw new Error('Your Spotify session expired. Please reconnect.');
    if (!refreshing) {
      refreshing = (async () => {
        const previous = token.refresh_token;
        const data = await tokenRequest({ grant_type: 'refresh_token', refresh_token: previous, client_id: clientId });
        persistToken(data, previous);
        return token.access_token;
      })().finally(() => { refreshing = null; });
    }
    return refreshing;
  }
  async function spotifyNow(force = false) {
    const t = await accessToken(force);
    return fetch('https://api.spotify.com/v1/me/player/currently-playing?additional_types=episode', {
      headers: { Authorization: 'Bearer ' + t }
    });
  }
  function clearLive() {
    clearTimeout(pollTimer);
    generation++;
    if (lyricsAbort) lyricsAbort.abort();
    lyricsAbort = null;
    currentLyricsKey = '';
    lyricsRetryAt = 0;
  }
  function statusMessage(title, description) {
    $('lyricsViewport').hidden = true;
    $('lyricsMessage').hidden = false;
    $('lyricsMessage').replaceChildren();
    const strong = document.createElement('strong'); strong.textContent = title;
    const line = document.createElement('div'); line.textContent = description;
    $('lyricsMessage').append(strong, line);
    $('lyricsNote').hidden = true;
  }
  function setBackdrop(image) {
    if (!image) return $('backdrop').replaceChildren();
    const next = new Image();
    next.alt = '';
    next.src = image;
    $('backdrop').append(next);
    // Older covers stay underneath until the new one has faded in, so the screen never flashes dark.
    setTimeout(() => { while (next.previousSibling) next.previousSibling.remove(); }, 1400);
  }
  function setTrack(data) {
    track = data;
    $('trackInfo').hidden = !data;
    $('trackTitle').textContent = data?.name || '';
    $('trackArtist').textContent = data?.artists || '';
    const image = data && data.cover || '';
    const imageEl = $('albumImage');
    if (image !== currentCover) {
      currentCover = image;
      imageEl.hidden = true;
      $('coverFallback').hidden = false;
      if (image) {
        imageEl.onload = () => { if (currentCover === image) { imageEl.hidden = false; $('coverFallback').hidden = true; setBackdrop(image); } };
        imageEl.onerror = () => { imageEl.hidden = true; $('coverFallback').hidden = false; setBackdrop(''); };
        imageEl.src = image;
        imageEl.alt = 'Album cover for ' + data.name;
      } else { imageEl.removeAttribute('src'); setBackdrop(''); }
    }
    const link = $('spotifyLink');
    link.hidden = !data?.url || isDemo;
    if (data?.url && /^https:\/\/open\.spotify\.com\//.test(data.url)) link.href = data.url;
    else { link.removeAttribute('href'); link.hidden = true; }
  }
  function parseLrc(lrc) {
    if (typeof lrc !== 'string') return [];
    const lines = [];
    const offset = Number(lrc.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] || 0);
    for (const row of lrc.split(/\r?\n/)) {
      const times = [...row.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
      if (!times.length) continue;
      const text = row.replace(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g, '').trim();
      if (!text) continue;
      for (const m of times) {
        const ms = (+m[1] * 60 + +m[2]) * 1000 + Number((m[3] || '').padEnd(3, '0')) - offset;
        lines.push({ms: Math.max(0,ms), text});
      }
    }
    return lines.sort((a,b) => a.ms-b.ms);
  }
  function setMode(value, persist = true) {
    mode = value === 'all' ? 'all' : 'sync';
    if (persist) write(STORE.mode, mode);
    const syncing = mode === 'sync' && lyricKind === 'synced';
    $('lyricsViewport').classList.toggle('all', !syncing);
    $('syncMode').classList.toggle('selected', syncing);
    $('syncMode').setAttribute('aria-pressed', String(syncing));
    $('allMode').classList.toggle('selected', !syncing);
    $('allMode').setAttribute('aria-pressed', String(!syncing));
    $('syncMode').disabled = lyricKind !== 'synced';
    activeLine = -2;
    if (syncing) updateActive(true);
    else $('lyricsViewport').scrollTop = 0;
  }
  function setLyrics(lines, plain = '') {
    lyricLines = lines || [];
    lyricText = plain || '';
    lyricKind = lyricLines.length ? 'synced' : 'plain';
    const displayed = lyricLines.length ? lyricLines : lyricText.split(/\r?\n/).filter(s => s.trim()).map(text => ({text}));
    $('lyricsList').replaceChildren();
    lineEls = displayed.map(({text}) => {
      const p = document.createElement('p');
      p.className = 'lyric-line';
      p.textContent = text;
      $('lyricsList').append(p);
      return p;
    });
    $('lyricsMessage').hidden = !!displayed.length;
    $('lyricsViewport').hidden = !displayed.length;
    if (!displayed.length) statusMessage('No lyrics available', 'Lyrics for this track could not be found.');
    $('lyricsNote').textContent = 'These lyrics have no timing';
    $('lyricsNote').hidden = !displayed.length || lyricKind === 'synced';
    setMode(mode, false);
  }
  function progressNow() {
    if (!playback) return 0;
    if (isDemo) return (playback.progress + performance.now() - playback.received) % playback.duration;
    return Math.min(Math.max(0, playback.duration), Math.max(0, playback.progress + (playback.isPlaying ? performance.now() - playback.received : 0)));
  }
  function updateActive(force = false) {
    if (mode !== 'sync' || lyricKind !== 'synced' || !lyricLines.length) return;
    const now = progressNow();
    let low = 0, high = lyricLines.length - 1, idx = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (lyricLines[mid].ms <= now) { idx = mid; low = mid + 1; } else high = mid - 1;
    }
    if (activeLine === idx && !force) return;
    activeLine = idx;
    lineEls.forEach((line, i) => {
      line.classList.toggle('past', i < idx);
      line.classList.toggle('current', i === idx);
      line.classList.toggle('next', i === idx + 1);
    });
    const line = lineEls[Math.max(0, idx)];
    const view = $('lyricsViewport');
    if (line && !view.hidden) {
      const target = line.offsetTop - view.clientHeight * .40 + line.offsetHeight * .5;
      view.scrollTo({top: Math.max(0,target), behavior: reducedMotion || force ? 'auto' : 'smooth'});
    }
  }
  function updateProgress() {
    const pos = progressNow();
    const total = playback?.duration || 0;
    $('elapsed').textContent = formatTime(pos);
    $('duration').textContent = formatTime(total);
    $('progressFill').style.width = (total > 0 ? Math.min(100, pos / total * 100) : 0) + '%';
    updateActive();
  }
  function updateSize() {
    const focus = $('app').classList.contains('focus-mode');
    const base = focus ? 'clamp(2rem,4.8vw,5rem)' : 'clamp(1.75rem,3.3vw,3.75rem)';
    $('app').style.setProperty('--lyric-size', 'calc(' + base + ' * ' + size + ')');
    write(STORE.text, String(size));
    $('smaller').disabled = size <= .75;
    $('larger').disabled = size >= 1.45;
    requestAnimationFrame(() => updateActive(true));
  }
  function startDemo() {
    clearLive();
    isDemo = true;
    playback = {progress: 32000, received:performance.now(), duration:68000, isPlaying:true};
    setTrack({name:'Midnight drive', artists:'Sample song', cover:'demo-cover.svg', url:''});
    setLyrics(demo);
    connection('Demo');
    updateProgress();
  }
  function setIdle(title = 'Nothing playing', description = 'Play a song on the account you connected.') {
    if (lyricsAbort) lyricsAbort.abort();
    currentLyricsKey = ''; lyricsRetryAt = 0; lyricLines = []; lineEls = [];
    playback = null;
    setTrack(null);
    statusMessage(title, description);
    updateProgress();
  }
  const norm = (str) => (str || '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  async function loadLyrics(data, key, signal) {
    if (lyricCache.has(key)) return lyricCache.get(key);
    const headers = {'X-User-Agent':'lyric-viewer v1.0 (' + location.origin + ')'};
    const q = new URLSearchParams({track_name:data.name,artist_name:data.artistNames[0],album_name:data.album,duration:String(Math.round(data.duration/1000))});
    let res = await fetch('https://lrclib.net/api/get?' + q, {headers, signal});
    let record = null;
    if (res.ok) record = await res.json();
    else if (res.status === 404) {
      const search = new URLSearchParams({track_name:data.name,artist_name:data.artistNames[0]});
      res = await fetch('https://lrclib.net/api/search?' + search, {headers, signal});
      if (res.ok) {
        const records = await res.json();
        if (Array.isArray(records)) {
          const matched = records.filter(r => norm(r.trackName) === norm(data.name) &&
            (norm(r.artistName) === norm(data.artistNames[0]) || norm(r.artistName) === norm(data.artists)) &&
            Math.abs(Number(r.duration) - data.duration/1000) <= 5);
          matched.sort((a,b) => Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics) || Math.abs(a.duration-data.duration/1000)-Math.abs(b.duration-data.duration/1000));
          record = matched[0] || null;
        }
      } else if (res.status !== 404) throw new Error('Lyrics search is unavailable (' + res.status + ').');
    } else throw new Error('Lyrics service is unavailable (' + res.status + ').');
    const result = record ? { lines:parseLrc(record.syncedLyrics), plain:record.plainLyrics || '', instrumental:!!record.instrumental } : null;
    lyricCache.set(key,result);
    if (lyricCache.size > 80) lyricCache.delete(lyricCache.keys().next().value);
    return result;
  }
  async function fetchTrackLyrics(data,key) {
    lyricsRetryAt = 0;
    if (lyricsAbort) lyricsAbort.abort();
    const ctrl = new AbortController();
    lyricsAbort = ctrl;
    const timeout = setTimeout(() => ctrl.abort(), 15000);
    lyricLines = []; lineEls = [];
    statusMessage('Finding lyrics…', 'Looking for a match for this song.');
    try {
      const result = await loadLyrics(data,key,ctrl.signal);
      if (currentLyricsKey !== key || isDemo || lyricsAbort !== ctrl) return;
      if (!result) {
        statusMessage('Lyrics not found', 'This track is not in the lyrics database. The next song will be checked automatically.');
      } else if (result.instrumental) {
        statusMessage('Instrumental track', 'There are no lyrics for this song.');
      } else setLyrics(result.lines,result.plain);
    } catch (err) {
      if (currentLyricsKey === key && !isDemo && lyricsAbort === ctrl) {
        lyricsRetryAt = Date.now() + 60000;
        statusMessage('Lyrics temporarily unavailable', 'The lyrics service could not be reached. We’ll try again in about a minute.');
      }
    } finally { clearTimeout(timeout); }
  }
  async function poll(id) {
    if (id !== generation || isDemo || polling) return;
    polling = true;
    let delay = POLL;
    try {
      let response = await spotifyNow();
      if (response.status === 401) response = await spotifyNow(true);
      if (id !== generation) return;
      if (response.status === 429) {
        delay = Math.max(15000, (Number(response.headers.get('Retry-After')) || 30) * 1000);
        connection('Waiting to reconnect','warn');
        return;
      }
      if (response.status === 401 || response.status === 403) {
        connection('Authorization required','warn');
        showSetup('Spotify denied access. Confirm your app owner has Premium, your user is allowed, and the Web API is selected. Reconnect to grant read-only access.');
        delay = 30000;
        return;
      }
      if (response.status === 204) {
        setIdle();
        connection('Connected','online');
        delay = 10000;
        return;
      }
      if (!response.ok) throw new Error('Spotify returned ' + response.status);
      const data = await response.json();
      if (id !== generation) return;
      const item = data?.item;
      if (!item || item.type !== 'track') {
        setIdle('Waiting for music', 'Podcasts, advertisements and unsupported items do not have lyrics here.');
        connection('Connected','online');
        delay = 10000;
        return;
      }
      playback = {progress:Number(data.progress_ms) || 0, received:performance.now(), duration:Number(item.duration_ms) || 0, isPlaying:!!data.is_playing};
      const names = (item.artists || []).map(a => a.name).filter(Boolean);
      const nextTrack = {name:item.name || 'Unknown track',artists:names.join(', ') || 'Unknown artist',artistNames:names,album:item.album?.name || '',duration:playback.duration,cover:item.album?.images?.[0]?.url || '',url:item.external_urls?.spotify || '',key:item.id || item.uri || [item.name,names.join(','),item.duration_ms].join('|')};
      setTrack(nextTrack);
      connection(data.is_playing ? 'Playing' : 'Paused','online');
      if (currentLyricsKey !== nextTrack.key || (lyricsRetryAt && Date.now() >= lyricsRetryAt)) {
        currentLyricsKey = nextTrack.key;
        fetchTrackLyrics(nextTrack,nextTrack.key);
      }
      updateProgress();
    } catch (error) {
      if (id !== generation) return;
      connection('Connection interrupted','warn');
      delay = 12000;
      if (!token?.refresh_token || /invalid_grant|expired|reconnect/i.test(error.message)) showSetup('Your Spotify session needs to be reconnected.');
      else if (!track) statusMessage('Could not reach your music', 'Checking the connection again shortly.');
    } finally {
      polling = false;
      if (id === generation && !isDemo) pollTimer = setTimeout(() => poll(id), document.hidden ? Math.max(delay, 20000) : delay);
    }
  }
  function startLive() {
    clearLive();
    isDemo = false;
    setIdle('Ready for music', 'Start playing a song and its lyrics will appear here.');
    hideSetup();
    connection('Connecting…');
    poll(generation);
  }
  $('connect').addEventListener('click',authorize);
  $('clientId').addEventListener('keydown',e => { if (e.key === 'Enter') authorize(); });
  $('copyRedirect').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(REDIRECT); notify('Redirect URI copied'); }
    catch { const range = document.createRange(); range.selectNodeContents($('redirectUri')); const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);notify('URL selected — copy it manually'); }
  });
  $('preview').addEventListener('click',()=>{ startDemo(); hideSetup(); });
  $('settings').addEventListener('click',()=>showSetup());
  $('closeSetup').addEventListener('click',hideSetup);
  $('setup').addEventListener('keydown',e => { if (e.key === 'Escape' && !$('closeSetup').hidden) hideSetup(); });
  $('disconnect').addEventListener('click',() => {
    remove(STORE.token); token=null; clearLive(); startDemo(); showSetup(); notify('Spotify disconnected');
  });
  $('focus').addEventListener('click',() => {
    $('app').classList.toggle('focus-mode');
    $('focus').setAttribute('aria-pressed',String($('app').classList.contains('focus-mode')));
    updateSize();
  });
  $('syncMode').addEventListener('click',()=>setMode('sync'));
  $('allMode').addEventListener('click',()=>setMode('all'));
  $('smaller').addEventListener('click',()=>{size=Math.max(.75,Math.round((size-.1)*100)/100);updateSize();});
  $('larger').addEventListener('click',()=>{size=Math.min(1.45,Math.round((size+.1)*100)/100);updateSize();});
  window.addEventListener('resize',()=>updateActive(true));
  document.addEventListener('visibilitychange',()=> {
    if (!document.hidden && !isDemo && !polling) { clearTimeout(pollTimer); poll(generation); }
  });
  setInterval(updateProgress,250);
  updateSize();
  startDemo();
  (async () => {
    try { await processCallback(); }
    catch(error) { showSetup(error.message || 'Could not connect to Spotify.'); return; }
    if (token?.access_token && clientId && token.client_id === clientId) startLive();
    else showSetup();
  })();
})();
