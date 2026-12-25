# Apple Music ↔ YouTube Music playlist sync

Connect both accounts under **Settings → Sync services**. Then open
**Playlists → Add playlist**, select **Choose playlists**, choose an existing
playlist on each service, and choose which one to copy from. Different synced
playlists can copy from different services.

The watcher checks enabled syncs hourly and saves a preview. **Check now** on
the playlist's page runs the same check immediately. The page lists the
playlist's tracks, each marked as the same on both, to add, to remove, or
waiting for a decision, and then the last check's changes:

- **Tracks to add and to remove** on the playlist that is copied to. Each
  addition shows the recording that would be used and whether it passed the
  library rules. You can choose a different recording, keep a flagged one
  (**Keep this recording**; this keeps it for every track waiting for that
  recording), or leave the track out (**Never add**). Decisions
  are remembered on later checks.
- **Problem tracks**: tracks that are no longer available, tracks the service
  changed to a different recording, and tracks already in a playlist that are
  against the library rules. **Find a replacement** searches the service;
  **Replace track** adds the chosen recording in the same position and removes
  the old one where the service's API allows it. When the chosen recording is
  already in the playlist, that entry is kept and linked, nothing is added,
  and the old one is removed (YouTube Music) or, when Apple Music is the
  playlist copied to, listed for you to remove by hand. **Stop listing this** keeps a
  problem track as it is and no longer reports it.

To undo **Never add**, **Keep this recording** or **Stop listing this**, open
**Sync options** and turn on the **Forget … remembered decisions** switch, then
save. Those tracks are listed again at the next check. While a sync has
remembered decisions, its page shows how many under the playlist's name, for
example "2 remembered decisions"; selecting that opens **Sync options**.

**Apply** reads both playlists again before writing. If either changed, the
preview must be refreshed. A preview expires after 30 minutes. A check that
fails clears the listed changes; what you decided before is remembered, and the
next check that works lists them again.

The track list on a synced playlist's page shows both playlists as of the last
check: tracks missing from the playlist that is copied to, tracks only on it,
and tracks at a different position. Loading it makes no calls to the music
services.

## Applying changes automatically

Each synced playlist has an **Applying changes** option, under **Sync options**
on its page:

| Option | What the watcher applies | What still waits for you |
| --- | --- | --- |
| Review everything (default) | Nothing | Everything |
| Add verified tracks automatically | Additions with a confident match that pass the library rules | Uncertain matches, flagged recordings, all removals |
| Add and remove automatically | The above, plus removals | Uncertain matches, flagged recordings, and all removals when one check would remove more than a quarter of the playlist (and more than five tracks), or when no track of the playlist matched, or while a track is still to decide |

Nothing is added automatically to a playlist that had tracks at an earlier check
and is empty now. Those changes wait until you apply them. If you did not empty the
playlist, look at it in the music service first: tracks that are still there would
be added twice.

Automatic applying never replaces a playlist track and never writes to the
playlist that is copied from. "Add and remove automatically" is not offered
when Apple Music is copied to, because Apple's API cannot remove playlist
tracks.

Two kinds of recording are shown as passing but are not added by an automatic
run. They wait for you to apply them:

| Recording | Why it waits |
| --- | --- |
| One the built-in checks flagged and the decision model then cleared | Only the model says it follows the rules |
| One the decision model picked itself in place of the first match | Only the model chose it |

## Library rules

The rules say what a recording has to be to belong in your playlists. Set them
under **Settings → Rules → Library rules → Edit**. A recording that
breaks a rule is listed for you to decide on. Nothing is added, replaced or
removed because of a rule alone.

| Part | What it does | Needs the decision model |
| --- | --- | --- |
| Preset | Four presets: **Original releases only** (default), **Studio versions** (compilations allowed), **Original artist** (only covers, karaoke and altered audio flagged), **Anything** | no |
| Flag these recordings | One switch per kind, listed below | no |
| Released between | A first and last year. Judged by the date the service gives | no (the model also judges by the song's original year) |
| Blocked words | Whole words or phrases in the title, artist or album | no |
| Your own rules | Up to 20 rules in plain words, such as "No Christmas songs" | yes |

The kinds of recording, each with its own switch:

| Kind | Examples |
| --- | --- |
| Compilation album | Greatest Hits, Best Of, Essentials, Anthology, NOW, Various Artists. On Apple Music, also any album Apple marks as a compilation |
| Live recording | Live at…, Unplugged, session recordings, live albums. Also "En Vivo", "En Directo", "En Concierto", "Ao Vivo", "Dal Vivo", "En Concert" and "En Direct"; notes in other languages are not read |
| Remix | Remix, Extended Mix, Club Mix, DJ mix albums |
| Cover or karaoke | Karaoke, Tribute, "made famous by" |
| Re-recording | Re-recorded, "Taylor's Version", "2011 Version" |
| Demo or outtake | Demo, alternate take or version, "Take 3", rehearsal |
| Instrumental or a cappella | Instrumental, backing track |
| Alternate arrangement | Acoustic, stripped, piano version |
| Altered audio | Sped up, slowed, nightcore, 8D |
| Clean (censored) version | Off by default. "(Clean)", or a track Apple marks as clean |

Remasters, deluxe reissues, radio edits and single versions are not flagged:
they are the same recording. When a service offers the same recording on its
album and on compilations, the one that follows the rules is chosen, and an
earlier release year breaks remaining ties. If two releases cannot be told
apart, you choose.

The built-in checks read titles, album names and dates, so they can be wrong
in both directions. An original album with "Live" or "Hits" in its name is
flagged; a compilation with a plain name is not. A reissue can carry a later
date than the song. Keep a wrongly flagged recording with **Keep this
recording**, or turn off **Check against the library rules** for one synced
playlist in **Sync options**.

Saving new rules discards pending previews and the decision model's remembered
verdicts, so the next check of each synced playlist judges everything under
the new rules.

**Release data.** Apple Music supplies album and release date for every track.
The YouTube Data API supplies them only for label-delivered tracks (the ones
whose description starts "Provided to YouTube by"). Other videos have a title
and channel only, so the checks have less to work with.

## Search and replacements

| Where | What is searched |
| --- | --- |
| A track to add | Apple Music: the recording's ISRC, then title and artist, then the title without version notes such as "(Live)". YouTube Music: artist and title, ten results |
| A flagged track on Apple Music | Searched during the check. The recording that follows the rules is preselected as **Suggested**; with a decision model, the model picks it |
| A flagged track on YouTube Music | Searched when you select **Find a replacement**, to spare the daily allowance |
| **Search**, on a track to add or a problem track | Any words you type, on the service concerned. With the field empty, a wider search for the track itself. A track whose title is unknown needs words |

On YouTube Music, **Find a replacement** and a search with the field empty make
two searches, and use twice the allowance of a search for words you type.

Results from a typed search join the list; they do not replace it, and the
chosen recording stays chosen. A replacement is made only when you select
**Replace track**.

Search results for replacements are saved. After one track is replaced, the
other problem tracks keep their candidates and do not need a second search.

| Case | What happens |
| --- | --- |
| For a track to add, you choose a recording that is already in the playlist as another track's counterpart | No second copy is added. The two tracks share that entry, and the comparison shows neither as missing |
| The service's playlist read does not list a new replacement yet | Until a read lists the new recording, for at most 10 minutes, it is treated as present, on Apple Music and on YouTube Music, so an automatic sync cannot add it twice. An old track that was removed and is still listed is left out for as long |
| A replacement is in the playlist, but YouTube Music refuses to remove the old track | The message says so. On the playlist copied to, the next check lists the old track for removal. On the playlist copied from, it is not listed again: remove it yourself straight away |
| On the playlist copied from, you replace a track that shares an entry with another track | The share is kept, so an automatic sync does not add the shared recording a second time |
| You type a search for an entry whose recording is unknown, for example a deleted video | The search and its results are kept by the next check |
| An entry was withdrawn | Its own recording is not offered as a replacement |
| A search on Apple Music found nothing | For a track to add, and for the check's own lookup of a flagged track, it is made again after a day. Other search results are kept for a week |
| The library rules changed after the last check | Each synced playlist that has been checked says so until it is checked again: "Rules changed · check again". Saving rules that are identical to the saved ones changes nothing |
| A sync's options changed after the last check | The same, only for options that affect the plan: the mode (**Additions and removals** or **Additions only**), what is applied automatically (**Applying changes**), **Check against the library rules**, and the **Forget … remembered decisions** switch when decisions are remembered. **Download the Apple Music playlist** and pausing hourly checks are not among them. The playlist reads "Options changed · check again". Agents get "The sync options changed since the last check. Call check_sync." (issue kind `options_changed`). A playlist whose last check or apply failed says that instead. On a card and in `list_playlists` a failed or running download is shown first; `get_status` then still lists `rules_changed` or `options_changed`. |
| A track to add is undecided, or the changes are more than 30 minutes old | The status reads "N waiting to apply", for example "5 to decide · 2 waiting to apply". It reads "N ready to apply" only when **Apply** can be pressed |

**YouTube allowance.** Google gives each project 10,000 units a day and one
search costs 100. The app counts what it uses (an estimate: it cannot see
other use of the same project) and Settings shows how many searches are left.
Searching stops 500 units short of the allowance so approved changes can still
be written. Tracks not searched for are listed as such and are searched by the
first check after the allowance resets at midnight Pacific time. Search results
are kept for a week, so a track waiting for a decision does not cost a search
on every hourly check. Set `YOUTUBE_DAILY_QUOTA` if Google raised your allowance.

## Decision model

A language model fills the gaps: it recognises a compilation with an innocent
name, clears an original album the checks flagged, applies the rules you wrote
in your own words, and picks the replacement for a flagged recording. Under
**Settings → Rules**, choose **Set up** next to **Decision model**.

| Field | Notes |
| --- | --- |
| Provider | Presets: OpenRouter, OpenAI, Anthropic, Google Gemini, Groq, Together AI, Mistral, xAI, DeepSeek, Ollama, LM Studio. **Custom endpoint** takes any URL that implements `/chat/completions`. |
| Base URL | Shown for **Custom endpoint**, Ollama and LM Studio; the other presets fill it in. Usually ends in `/v1`. For a model on the Docker host, use the host's address, not `localhost`. |
| API key | Stored in `CONFIG_DIR/bridge/ai.json` (mode 0600). Never returned to the browser. Changing the provider or the base URL discards it. |
| Model | A small, fast model is enough. **List models** fills suggestions from the endpoint. The preset values are starting points; model names change, so check your provider's list. |

**Test connection** sends one known compilation track and reports whether the
model flagged it.

What the model can and cannot do:

- It receives your rules and, per recording, title, artist, album, release
  date and duration. Nothing else leaves the server, and each recording is
  sent once per synced playlist; the verdict is remembered until the rules
  change.
- It can confirm a recording, flag it, or point at another candidate that the
  music service already returned. A candidate it picks must be the same song by
  title and artist, and must also pass the built-in checks. A recording it
  picked itself is never added by an automatic run; it waits for you.
- It cannot clear a blocked word. A recording whose title, artist or album
  contains one stays flagged whatever the model says.
- When it clears a recording the built-in checks flagged for another reason,
  the recording is shown as passing. A synced playlist set to apply changes
  automatically still does not add it; it waits for you.
- It cannot add a recording the service did not return, and it never writes to
  a playlist. Replies that are malformed or below 70% stated confidence are
  ignored, and the built-in checks stand.
- If the endpoint fails, the check continues on the built-in checks alone and
  the preview says so.
- At most 60 recordings are sent per check; a large playlist is covered over
  several hourly checks.

A model's knowledge of releases is not a database. Treat a verdict as a strong
hint, and use **Keep this recording** when you know better.

## Downloads and Navidrome

Turn on **Download the Apple Music playlist** in a synced playlist's **Sync
options** to add its Apple Music playlist to the downloads. The downloader then keeps the files and the playlist's
`.m3u8` current, regenerating it whenever the playlist changes, and is told
immediately when a sync changes that playlist instead of waiting for its next
cycle. A private library playlist is downloaded through the downloader's
cookies; the same Apple account must be signed in there.

To have Navidrome pick up changes at once, point its music folder at the same
directory and set, in `.env`:

```sh
NAVIDROME_URL=http://navidrome:4533
NAVIDROME_USER=your-user
NAVIDROME_PASSWORD=your-password
```

After a cycle that changed a playlist file, the downloader calls Navidrome's
`startScan`. The downloader container must be able to reach that URL (same
Docker network, or the host's address). Navidrome imports `.m3u8` files found
in the music folder when it scans.

## Account setup

Downloader cookies authorize downloads only. They do not authorize playlist edits.
No account credentials are bundled with this project.

### Apple Music

1. Join the Apple Developer Program (a paid membership; a free Apple Developer
   account cannot create the key). Enable MusicKit for an identifier and create
   a MusicKit key: a file named `AuthKey_<Key ID>.p8`, which can be downloaded
   once. Sign a developer token with it. Replace `TEAMID` with the Team ID from your
   membership page and `KEYID` with the Key ID:

   ```bash
   docker compose exec -T webui node -e '
     const { sign } = require("crypto"), [, team, kid] = process.argv
     const part = (data) => Buffer.from(JSON.stringify(data)).toString("base64url")
     const now = Math.floor(Date.now() / 1000)
     const text = part({ alg: "ES256", kid }) + "." + part({ iss: team, iat: now, exp: now + 180 * 86400 })
     const key = require("fs").readFileSync(0)
     console.log(text + "." + sign("sha256", text, { key, dsaEncoding: "ieee-p1363" }).toString("base64url"))
   ' TEAMID KEYID < AuthKey_KEYID.p8
   ```

   It prints a token that is valid for 180 days; Apple allows six months at most. The
   key is only read by this command and is not stored. Apple describes the format under
   <https://developer.apple.com/documentation/applemusicapi/generating-developer-tokens>.
2. Under **Settings → Sync services**, select **Connect** for Apple Music, enter the developer
   token, and continue to Apple's MusicKit authorization. An active Apple Music
   subscription and permission to access the library are required.
3. Renew the developer token and reconnect when it expires. The private signing
   key stays with you; this application never asks for it.

The developer token must be available to MusicKit in the browser by design.
The Music User Token is obtained by MusicKit and sent to the server over the
same origin. Neither token appears in the status API or activity log.

### YouTube Music

1. Create a Google Cloud project and enable **YouTube Data API v3**.
2. Configure the OAuth consent screen. If the app is in testing, add your Google
   account as a test user. Testing refresh tokens can expire after seven days.
3. Create an OAuth **Web application** client. Register this redirect URI,
   substituting the actual origin where you access Gamdl:
   `https://your-gamdl-host/api/bridge/oauth/callback`.
   Google accepts `http://` only for `localhost`. Without a domain and HTTPS,
   forward the port from the computer with the browser, for example
   `ssh -L 3000:localhost:3000 you@nas`, open `http://localhost:3000` there,
   register `http://localhost:3000/api/bridge/oauth/callback` and set
   `WEBUI_BASE_URL=http://localhost:3000`. It is needed only to connect.
4. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `WEBUI_BASE_URL` in the
   server's secure environment settings or local, untracked `.env` file.
   `WEBUI_BASE_URL` must be the same origin used in the browser. After changing
   `.env`, run `docker compose up -d`: it gives the new values to the web UI and
   to the watcher, which needs them too. For native Next.js development,
   put these variables in `webui/.env.local` and also export them when starting
   the watcher, which does not load Next.js dotenv files.
5. Under **Settings → Sync services**, select **Connect** for YouTube Music and
   authorize with Google.

This uses the supported YouTube Data API, not an unofficial YouTube Music API.
It accesses playlists on the linked YouTube channel. YouTube Music's generated
mixes, radio, uploads, subscriptions, and liked-song libraries are outside this
workflow. Some YouTube playlists may not appear in YouTube Music. Use owned,
editable music playlists on the same channel. No Spotify or Soundiiz credentials
are required. Search calls consume YouTube API quota (100 units each; see [Search and replacements](#search-and-replacements)).
When a check reaches the API quota, pause the hourly checks of the synced
playlist or wait for it to reset at midnight Pacific time, then select
**Check now**. Reconnecting the account does not reset it. Requests answered
with a rate limit or a server error are not counted against the estimate.

## Supported changes and limits

| Copy from → copy to | Add tracks | Remove tracks | Replace a track |
| --- | --- | --- | --- |
| Apple Music → YouTube Music | Yes | Yes | In place on YouTube; on Apple the replacement is appended and the old track is removed by hand. When Apple Music is the playlist copied to, it is listed under "Remove these yourself in Apple Music" until you remove it and is no longer a problem to decide. When Apple Music is the playlist copied from, it is no longer listed anywhere: remove it straight away |
| YouTube Music → Apple Music | Yes | Manual: Apple's public API has no playlist-track removal endpoint | As above |

When Apple Music is copied to, choose **Additions only** for uninterrupted
syncing. With **Additions and removals**, the page lists the removals under
"Remove these yourself in Apple Music". **Apply** still adds the tracks to add;
the removals stay listed until you remove those tracks in Apple Music and
select **Check now**. When a check has only such removals, there is nothing to
apply. Each removal row there says why it is listed and where it is: "Replaced by
you · Apple Music playlist, position N" or "No longer on YouTube Music · Apple
Music playlist, position N". Under "Remove from YouTube Music", removals the
app makes, a row shows only the position. The old track of a replacement stays listed with
**Additions only** too, until you remove it.

The sync covers track membership, including repeated tracks. It does not rename
playlists, synchronize artwork or descriptions, or reorder tracks; order
differences are shown in the track list only. New tracks are appended in the
order of the playlist that is copied from. Create both playlists in their
services before syncing them; the one that is copied to can be empty. A playlist cannot take part in two syncs that
conflict; this prevents feedback loops.

Matching: when both tracks carry an ISRC, the ISRCs decide. Otherwise the
title must match (ignoring featured-artist, remaster and video notes) and the
credits must agree: every artist on the shorter credit is on the longer one,
and the first-named artist of the longer credit is among them ("A" matches
"A & B"; "B" alone does not). A duo credited by surnames matches the full
names ("Hall & Oates" and "Daryl Hall & John Oates"). When the credits only
share one name ("Kanye West" and "JAY-Z & Kanye West"), the tracks are the
same only when both durations are known and within 8 seconds. A search result
whose title and credit agree but whose known duration differs by more than 8
seconds is listed for you to choose. Live, remix and cover versions never
match the studio recording. Uncertain results need your choice. A track with
no result can be marked **Never add**.

Artist names are separated at a comma (also "，" and "、"), "&", "+", "·", "×",
";", "feat.", "ft.", "featuring", " / " and " vs. " with a space on each
side, and at "with", "and" and "x" between two names. "AC/DC" is one name.
"x" is a separator only when a name follows it: "Chloe x Halle" is two
artists; "Lil Nas X & Jack Harlow" is "Lil Nas X" and "Jack Harlow". A bracket
in an artist name that repeats the name in another script is ignored:
"BTS (방탄소년단)" is "BTS". "Nirvana (UK)" is not "Nirvana".

Video notes are ignored when titles are compared, in English, Spanish, French,
German and Italian: (Official Video), (Video Oficial), (Clip Officiel),
(Offizielles Video), (Letra), (Lyrics/Testo), and also (Audio Only), (Full
Audio), M/V and [Remastered in 4K]. 【 】, 「 」, （ ） and ［ ］ are read as
brackets: "曲名【Official Video】" is "曲名". (Full Version) and (Full Length)
are not ignored: they can be another edit. (Music Only) and "No Lyrics" are
not ignored: they say the vocals are missing.

Credits in a title:

- "feat.", "ft.", "featuring" and "prod." are always followed by a name. The
  credit is removed: "Song (feat. Guest)" and "Song feat. Guest" are "Song".
  "prod." is removed only inside a bracket: "Song (prod. Guest)" is "Song";
  "Song prod. Guest" is not.
- "(with X)", "(w/ X)" and "w/ X" are removed only when X is confirmed as a
  guest: every name in X is in the artist field of one of the two tracks that
  are compared. "Song (with Guest)" by "Main & Guest" matches "Song" by
  "Main". "Song (with Guest)" by "Main" and "Song" by "Main" do not match,
  because no artist field names Guest; the track is listed for you to decide.
  "Higher (With Arms Wide Open)" does not match "Higher". Two titles that both
  say "(with Guest)" match as written. A guest that both titles name in a
  credit is confirmed too, whatever the artist fields say: "Unholy (with Kim
  Petras)" matches "Unholy (feat. Kim Petras)", and "Song (with Guest)"
  matches "Song w/ Guest". Little Mix, Lil Flip and Take 6 are always read as
  guests: "Song (with Little Mix)" is "Song". Where "w/" is kept, it is read
  as "with": "Stay (w/ Me)" is "Stay (With Me)".
- After "with", a pronoun ("Stay (With Me)"), "Intro", "Outro", "Vocals" and
  similar words, or an arrangement ("with Strings", "with the London Symphony
  Orchestra") are never a credit, whatever the artist fields say.
- "w/o" and "w/out" mean "without" and stay part of the title: "Song w/o You"
  is not "Song".
- A version note in the same bracket as a credit is kept. Everything after a
  dash with a space before it is kept: "Song (feat. Guest - Reimagined)" is
  "Song (Reimagined)", "Song (with Guest - A COLORS SHOW)" does not match
  "Song". Only a pressing stamp or a video note after the dash is dropped:
  "Song (feat. Guest - 2011 Remaster)" is "Song". Without a dash, version
  words at the end of the bracket are kept: "Song (feat. Guest Remix)" is
  "Song (Remix)". The version words include Live (also "En Vivo", "En
  Directo", "En Concierto", "Ao Vivo", "Dal Vivo", "En Concert" and "En
  Direct"), Remix, Edit, Acoustic,
  Unplugged, Stripped, Instrumental, Demo, Version, Ver., Mix, Extended,
  Reprise, Sped Up, Slowed, Reverb, Reimagined, Redux, Flip, VIP, Re-Recorded,
  Bass Boosted, 8D Audio, Interlude, Piano, Alternate, and "Pt.", "Part" or
  "Take" with a number ("Pt. 2", "Part II", "Take 2"). A year, a video
  note, "recording", "tour", a place ("at", "in", "from", "@") or "by" and a
  name can follow them: "Song (feat. Guest Live 1999)", "Song (feat. Guest
  Acoustic at Abbey Road)" and "Song (feat. Guest Remix by Someone)" are not
  "Song".
- A featured artist whose name contains a version word, such as Mix Master
  Mike or Cover Drive, is read as a guest. A guest name that ends in such a
  word, such as (feat. DJ Mix), cannot be told from a version note, so the
  track is listed for you to decide. Little Mix, Lil Flip and Take 6 are
  known names and are read as guests.
- A bracket inside a bracket is read first: "Song (feat. A (Live))" is
  "Song (Live)".

Numbers and signs in a title:

- "Pt." and "Part" with a number are read the same, whether the number is a
  digit, a Roman numeral up to XX or a word from one to ten, and whether it
  stands after a comma, after a dash or in a bracket: "Another Brick in the
  Wall, Pt. 2" is "Another Brick in the Wall (Part II)". The number still
  counts: "Song, Pt. 2" is not "Song" and not "Song, Pt. 1". "Part of Me" and
  "Party" are not changed.
- A sharp or flat sign after a note letter from A to G is part of the title:
  "Nocturne in C# Minor" is "Nocturne in C-sharp Minor" and is not "Nocturne
  in C Minor". "B♭" is "B-flat" and is not "B". A plus sign that ends a word
  is kept as well: "A+" is not "A".

A YouTube title of the form "Song - Sped Up", "Song - Unplugged",
"Song - Reprise" or 'Song - From "Movie"' is read as the song and its version,
with the channel as the artist. The same version words are used as for
comparing titles. A YouTube "Topic" channel title is never split at a dash:
"Blue Monday - 2011 Total Version" on "New Order - Topic" is the song "Blue
Monday - 2011 Total Version" by New Order.

When an automatic run applies nothing because every track to add waits for
you, **Recent changes** on the playlist's page says so once, for example "Nothing applied: 2 to decide, 1
removal waits until they are decided." If the playlist cannot be read again
after part of the changes were applied, the changes are shown as failed with
what is still waiting; select **Check now**.

Unavailable tracks (deleted or private videos, withdrawn Apple tracks) stay in
the snapshot and are listed as problem tracks on the playlist's page. If the
playlist was checked before the track disappeared, its previous title is shown
and it still lines up with its counterpart. If an unavailable track on the
playlist that is copied from cannot be identified, removals are held back for
that check.

A recording you chose for a track is used again if the playlist loses it, also
when a new search does not find it. A match the checks made is made anew then.

Search results are remembered for a week and matches indefinitely, so a repeat
check costs YouTube quota only for tracks it has not seen. A first check of a
long playlist can still exhaust the daily quota (a search costs 100 units of
the default 10,000); check again the next day and it continues.

Writes happen sequentially, additions before removals. A recording that the
service no longer has is left out: its track waits for another recording, the
other tracks are added, and nothing is removed until it is decided. Any other
service failure records the completed counts and stops. There is no distributed
transaction or rollback across the service APIs. Check again after a failure
rather than replaying the old preview. Concurrent edits during the apply
operation cannot be locked at the music provider; avoid editing the playlist that
is copied to while applying.

## Running and storage

Docker Compose starts `playlist-sync` alongside the existing web UI and downloader.
For native development, use Node **26 LTS**, then in `webui/`:

```sh
export CONFIG_DIR=/absolute/path/to/Gamdldocker/config
npm run dev -- --hostname 127.0.0.1
# In a separate terminal with the same CONFIG_DIR and Google environment:
npm run sync:watch
```

When an HTTP proxy is required, export `NODE_USE_ENV_PROXY=1` together with
the provided `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` settings before starting
Node. Configure its trusted CA with `NODE_EXTRA_CA_CERTS` when needed.

The worker only needs to run for scheduled checks. Manual checks and applying
previews work through the web UI without it. The original local-download daemon
is independent of playlist-to-playlist sync.

State, the last 100 results, account tokens, the decision model settings
(`ai.json`), the library rules (`rules.json`), the YouTube request count
(`quota.json`) and each synced playlist's last snapshot and match history
(`pairs/`) are stored under `CONFIG_DIR/bridge/`. Files use mode 0600; the
directory uses 0700. Whether agents may make changes is stored in
`CONFIG_DIR/mcp.json`. Keep backups
private. Disconnecting removes the local credential; revoke app access at the
provider to invalidate the remote authorization too. All existing web UI
authentication and cross-site-write protections apply to the new endpoints.
Set web UI authentication and HTTPS for access beyond loopback.

One check or change runs at a time, under a lock in
`CONFIG_DIR/bridge/.operation-lock`. A lock left behind by a process that
stopped mid-operation is taken over automatically: at once when that process is
gone, otherwise after 10 minutes without a sign of life. If "Another check or
change is still running" persists longer, stop the web UI and watcher, remove
`CONFIG_DIR/bridge/.operation-lock`, and restart. A preview left in `applying`
state by a process that stopped is shown as a failed apply (“Applying these
changes was interrupted before it finished, so some of them may have been made.
Select Check now to see what is left.”); select **Check now**.

The decision model additionally needs the endpoint you configure.

Required network destinations: `accounts.google.com`, `oauth2.googleapis.com`,
`www.googleapis.com`, `api.music.apple.com`, `js-cdn.music.apple.com`, and Apple's
MusicKit authorization destinations under `music.apple.com` and `itunes.apple.com`.

## Validation

`npm test` includes provider-independent sync tests for matching, duplicate
counts, preview-only reads, stale previews, sequential partial failures,
single-use approval, private credential files, locking and taking over an
abandoned lock, plus the
library rules, search limits, suggested replacements, automatic applying and its removal limit, withdrawn
tracks, track replacement, the comparison, and validation of the model's replies.
The decision model has not been run against a live endpoint in these tests. Live
account authorization and real remote writes require your own configured accounts.
