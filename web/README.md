# Safety Alert Center

A plain HTML, CSS, and JavaScript realtime dashboard for the ESP32 panic-device
Firebase Realtime Database. It uses the modular Firebase JavaScript SDK from
Google's CDN; no framework or build step is required.

## Configure Firebase

1. In the Firebase Console, register a web app in the same project used by the
   ESP32.
2. Open **Project settings > General > Your apps** and copy the web app
   configuration.
3. Copy `firebase-config.example.js` to `firebase-config.js`.
4. Put your Firebase web app values in `firebase-config.js`, especially the
   `databaseURL`. Use the same Realtime Database URL configured on the ESP32.
5. `firebase-config.js` is ignored by Git. Do not commit project-specific
   configuration or secrets.
6. Confirm the Realtime Database rules allow the web app to read and update
   `/alert` and append entries under `/history`.

The Firebase web API key identifies the project; it is not a substitute for
database security rules. The project's current test-mode rules allow anyone
with the database URL to read and change `/alert` and `/history`, so do not
store sensitive information there.

## Run locally

Browsers do not load JavaScript modules reliably from a `file://` URL. Start a
local static server from this folder, for example:

```powershell
python -m http.server 8000
```

Then open `http://localhost:8000` in a browser. Select Contact 1, Contact 2,
Police, or Control Center. The selected role is saved in `localStorage`; use
**Change role** to choose a different panel on this browser.

Open `http://localhost:8000/simulator.html` to test without an ESP32. Use
**Long Press** to create a Stage 1 alert, **Triple Tap** to escalate it, or
**Cancel** to stop it. An unanswered Stage 1 alert automatically escalates
after 60 seconds.

## Behavior

- Contact panels listen to `/alert` in realtime. When `active` is `1`, the
  screen turns red, an alarm loops, and the alert name, time, location, and
  stage are shown.
- Contact 1 writes to `response1`; Contact 2 writes to `response2`. The
  responses are `"coming"` and `"cannot"`. A successful reply stops that
  panel's alarm.
- Coordinates such as `27.7172, 85.3240` open in Google Maps. Other location
  values are displayed as text.
- The contact countdown starts from the alert's ISO date/time. If the device
  sends its uptime instead because NTP time is unavailable, the dashboard
  estimates from when this page first receives the alert.
- Police and Control Center panels listen to active alerts in realtime. Stage
  1 is marked yellow; Stage 2 is marked red and starts the siren. They show the
  contact response timeline, escalation time, and time to the first
  `"coming"` reply.
- Contact replies include `response1At` or `response2At` timestamps. If
  `stage2At` is missing, the first panel to observe Stage 2 records it in
  `/alert` for the timeline.
- At Stage 2, Police and Control Center can mark dispatch by writing
  `dispatched: 1` to `/alert`.
- When an active alert is reset or otherwise finished, the app archives its
  final observed data under `/history` using a generated entry key. Duplicate
  archive attempts for the same alert are guarded by a database transaction.
- **Reset alert** sets `active` to `0`, `stage` to `1`, and both responses to
  `"none"`.

Some browsers block sound until a user gesture. If the alarm cannot start
automatically, press **Enable alarm sound** on the active alert screen.

## Host for a demo

The app is static and can be served over HTTPS so phones can open it by URL.
The Realtime Database rules in this project allow unauthenticated reads and
writes to `/alert` and `/history`. Anyone who can reach the public site can
also use its Firebase client configuration to access those nodes. Use only
test data for the demo; do not use this setup for real emergencies or
sensitive information.

### Firebase Hosting

1. In the Firebase Console, enable Hosting for the project if it is not
   already enabled.
2. From the project root, copy `web/firebase-config.example.js` to
   `web/firebase-config.js` and fill in the Firebase web app values. Keep the
   local file; it is git-ignored but must be present for deployment.
3. Install and sign in to the Firebase CLI if needed:

   ```powershell
   npm install -g firebase-tools
   firebase login
   ```

4. Deploy from the project root, replacing the placeholder with your Firebase
   project ID:

   ```powershell
   firebase deploy --only hosting --project YOUR_PROJECT_ID
   ```

5. Open the Hosting URL printed by the command on each phone. Repeat the
   deploy command whenever the web app changes.

The root `firebase.json` publishes only the `web/` directory.

### GitHub Pages

The repository includes `.github/workflows/deploy-pages.yml`. It builds the
site from `web/` and creates the ignored `firebase-config.js` during the
workflow, so the config does not need to be committed.

1. Push the project to a GitHub repository. The workflow runs on pushes to
   `main`; if the repository uses another default branch, edit the branch name
   in the workflow.
2. In the repository, open **Settings > Secrets and variables > Actions** and
   add these repository secrets using the matching values from **Firebase
   Console > Project settings > General > Your apps**:
   `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_DATABASE_URL`,
   `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`,
   `FIREBASE_MESSAGING_SENDER_ID`, and `FIREBASE_APP_ID`.
3. Open **Settings > Pages** and set the source to **GitHub Actions**.
4. Push a change under `web/`, or manually start **Deploy web app to GitHub
   Pages** from the repository's **Actions** tab.
5. After the workflow succeeds, open the Pages URL shown in the deployment
   summary. For a project site, it is usually
   `https://OWNER.github.io/REPOSITORY/`.

The Firebase web configuration is included in the delivered JavaScript and
is visible in the browser in either hosting option. GitHub Actions secrets
prevent it from being committed in the source; they do not make a public
Firebase client config secret.
