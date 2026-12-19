# Media catalog

Keep track of the movies, TV shows, video games, books, comics and vinyl records you own.
Scan barcodes with your phone's camera, or search by title, and covers and details fill in by themselves.
Each item gets a **Did you know?** section with facts from Wikipedia and Wikidata: where it was filmed, budget and box office, awards, what it's based on, sequels, and a behind-the-scenes paragraph.
Everything is free to run.

## What's in here

| File | What it does |
|---|---|
| `index.html`, `styles.css` | The page and its look |
| `app.js` | The catalog: adding, browsing, editing, backup |
| `sources.js` | Looks things up in the free databases |
| `scan.js` | Camera, barcode reading, and reading cover text |
| `sync.js`, `helper/worker.js` | Optional sync between your devices |
| `backup/` | The earlier version made inside Claude, and the items saved in it |

## Setup

### 1. Turn on the website (GitHub Pages)
1. In this repository on github.com, open **Settings → Pages**.
2. Under **Branch**, choose `main` and `/ (root)`, then **Save**.
3. After about a minute, your address appears at the top of that page, like `https://yourname.github.io/media-catalog/`.
4. Open it on your phone in Chrome. Then use the **⋮** menu → **Add to Home screen** (or **Install app**) so it opens like an app.

### 2. Get your free keys (about 5 minutes each)
Books and vinyl work without any key (vinyl uses MusicBrainz and the Cover Art Archive). Paste each key into the app's **Settings** (gear icon).

| Key | For | Where |
|---|---|---|
| TMDB | Movies and TV: posters, cast, ratings | themoviedb.org → sign up → Settings → API → request a key (choose "Developer", personal use) |
| OMDb | IMDb and Rotten Tomatoes ratings | omdbapi.com → API Key → Free (1,000 lookups a day) |
| RAWG | Video games: art, developer, scores | rawg.io/apidocs → Get API key |
| Discogs (optional) | Vinyl: lowest price for sale, collector stats | discogs.com → sign up → Settings → Developers → Generate new token |
| Comic Vine | Comics | comicvine.gamespot.com/api → sign in → get key (needs the helper in step 3) |

### 3. Optional: the helper (sync between devices, and better barcode lookups)
Without it, your catalog is saved on each device separately; use **Settings → Copy backup / Import** to move it.

1. Make a free account at **dash.cloudflare.com**.
2. **Storage & Databases → KV → Create** a namespace named `catalog`.
3. **Workers & Pages → Create → Worker**. Name it `catalog-helper`, **Deploy**, then **Edit code**. Replace everything with the contents of `helper/worker.js` and **Deploy**.
4. In the Worker: **Settings → Bindings → Add → KV namespace**. Variable name `CATALOG`, namespace `catalog`.
5. **Settings → Variables and Secrets → Add**: type **Secret**, name `SYNC_TOKEN`, value: a password you make up.
6. For prices: add two more secrets the same way, `EBAY_CLIENT_ID` (eBay "App ID") and `EBAY_CLIENT_SECRET` (eBay "Cert ID"). See "eBay prices" below.
7. In the app's Settings, enter the Worker's address (shown on its page, like `https://catalog-helper.yourname.workers.dev`) and the password. Do this on each device; your keys sync automatically after that.

### 4. eBay prices (free, needs the helper)
1. Register at developer.ebay.com (approval can take up to a business day).
2. Go to **Application Keysets**, name the app `media-catalog`, and **Create a keyset** under **Production**.
3. eBay asks about **Marketplace account deletion notifications**. Choose the exemption: this app doesn't store eBay user data.
4. Copy the **App ID (Client ID)** and **Cert ID (Client Secret)** into the helper's secrets (step 3.6).
5. In the app: Settings → **Test keys**, then **Update all prices**.

Prices are typical current asking prices from eBay listings (not sold prices), with the low–high range and number of listings.

## Changing the app
Edit any file on github.com (open the file → pencil icon → **Commit changes**). The website updates about a minute later. If you don't see the change, close and reopen the app.

## Limits worth knowing
- Barcode lookups for movies and games use UPCitemdb's free tier, about 100 a day. Books (ISBNs) have no daily limit.
- Game art comes from RAWG and is usually a screenshot, not the box art. Use **Edit → Use my own photo** for a box picture.
- Prices are current eBay asking prices (with the helper set up), not completed sales. Manuals are links to archive.org searches.
- IMDb's own trivia isn't available for free, so the app links to it. Did you know? facts come from Wikipedia and Wikidata, and are fuller for well-known titles.
- Cover-text reading works best on large, plain titles in good light. Stylized logos are hard; use the barcode or search instead.

## Phone apps (App Store and Google Play)

The same app is wrapped with [Capacitor](https://capacitorjs.com) into an iPhone app (`ios/`) and an Android app (`android/`).
GitHub builds both in the cloud (the **Actions** tab), so you don't need a Mac or Android Studio.
Without the secrets below, the builds still run and only check that everything compiles.

When you change the web files, the apps pick up the change on their next build. To build on your own computer instead: `npm install`, then `npm run sync`, then open `ios/App/App.xcodeproj` in Xcode or the `android` folder in Android Studio. (Needs Node 24 or newer.)

App ID on both stores: `io.github.ngrubbs17.mediacatalog`.

### iPhone (App Store)
1. Join the **Apple Developer Program** at developer.apple.com/programs ($99 a year). Note your **Team ID** (Membership details).
2. In **App Store Connect → Apps → +**, make a new iOS app named Media Catalog with the bundle ID `io.github.ngrubbs17.mediacatalog` (register it under Certificates, IDs & Profiles → Identifiers first if it isn't offered).
3. **App Store Connect → Users and Access → Integrations → App Store Connect API → +**, role **Admin**. Download the `.p8` key (you can only download it once) and note the **Key ID** and **Issuer ID**.
4. In this repository: **Settings → Secrets and variables → Actions → New repository secret**, add:
   - `APPLE_TEAM_ID`: your Team ID
   - `ASC_KEY_ID`: the Key ID
   - `ASC_ISSUER_ID`: the Issuer ID
   - `ASC_KEY_P8`: the whole text of the `.p8` file
5. **Actions → iPhone app → Run workflow**. About 15 minutes later the build appears in App Store Connect under **TestFlight**; install it on your phone with the TestFlight app.
6. To publish: fill in the App Store listing (screenshots, description, privacy policy link, age rating), pick the build, and **Submit for Review**.

### Android (Google Play)
1. Make a **Google Play Console** account at play.google.com/console ($25 once).
2. Make an upload key on any computer with Java: `keytool -genkeypair -v -keystore upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000`. Keep this file and its password safe.
3. Add repository secrets: `ANDROID_KEYSTORE_BASE64` (the output of `base64 -w0 upload.jks`, or `base64 -i upload.jks` on a Mac), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`upload`), `ANDROID_KEY_PASSWORD`.
4. **Actions → Android app → Run workflow**, then download the `media-catalog-android` file from the finished run. It holds the `.aab` for Play and a test `.apk` you can install on a phone directly.
5. In Play Console, create the app, upload the `.aab` under **Testing → Internal testing**, fill in the store listing and data safety form, then promote to **Production**. New personal accounts must run a closed test with 12 testers for 14 days before going to production.

### Before you submit
- Both stores want a **privacy policy** link. The app keeps everything on your device (and in your own Cloudflare helper if you set one up); a short page saying so is enough.
- Your API keys are typed into Settings by each user, so the store version starts empty: someone who downloads it would need their own TMDB/RAWG keys, or you'd need to add a shared key through the helper.
