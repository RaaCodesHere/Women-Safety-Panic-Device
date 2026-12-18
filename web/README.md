# Safety Alert Center

A plain HTML, CSS, and JavaScript realtime dashboard for the panic-device
Firebase Realtime Database. It uses the modular Firebase JavaScript SDK from
Google's CDN; no framework or build step is required.

## Configure Firebase

1. Register a Firebase web app in the project used by the device.
2. Copy `firebase-config.example.js` to `firebase-config.js` and fill in the
   web app configuration, including `databaseURL`.
3. Enable **Authentication > Sign-in method > Email/Password**.
4. Publish `../firebase/database.rules.json` in **Realtime Database > Rules**.
5. `firebase-config.js` is ignored by Git; do not commit project-specific
   configuration.

## Run locally

Start a static server from this folder:

```powershell
python -m http.server 8000
```

Open `http://localhost:8000/register.html` to create a `user` or `contact`
account. A user can register a device and add two contacts by email from
`user.html`. Contacts must already have an account with the `contact` role.
`contact.html` monitors only linked users' devices; `control.html` monitors
active alerts across all devices. Promote trusted accounts to `controlcenter`
or `admin` by changing their role in **Realtime Database > Data > users**.

The simulator requires a signed-in `user` with a registered device. Open
`http://localhost:8000/simulator.html`, confirm the device ID, and use **Long
Press**, **Triple Tap**, and **Cancel** to exercise the alert flow. An
unanswered Stage 1 alert escalates after 60 seconds. The simulator does not
produce physical vibration.

## Phase B data and behavior

- Profiles are stored at `/users/{uid}`. Devices belong at
  `/devices/{deviceId}` and active alerts at
  `/alerts/{deviceId}/current`.
- Contacts find protected users through
  `/contactLinks/{contactUid}/{userUid}` and respond through their assigned
  `response1` or `response2` field.
- Control Center shows active alerts with the device owner's name and phone.
- Finished alerts are archived under `/history/{deviceId}/{pushId}`.
- Roles are `user`, `contact`, `controlcenter`, and `admin`; registration only
  offers `user` and `contact`.

The simulator and browser dashboards use the Phase B paths. The ESP32 firmware
still uses its earlier path until the separate firmware phase; do not expect
the hardware to work with these rules yet.

Some browsers block sound until a user gesture. If the alarm cannot start
automatically, press **Enable alarm sound** on the active alert page.

## Hosting

The app is static and can be served over HTTPS. The Firebase web configuration
is visible in the browser in any hosting option; Firebase Security Rules, not
config secrecy, must protect database access.

### Firebase Hosting

1. Copy `web/firebase-config.example.js` to `web/firebase-config.js` and fill
   in the Firebase web app values.
2. Install and sign in to the Firebase CLI if needed:

   ```powershell
   npm install -g firebase-tools
   firebase login
   ```

3. Deploy from the project root:

   ```powershell
   firebase deploy --only hosting --project YOUR_PROJECT_ID
   ```

The root `firebase.json` publishes only the `web/` directory.

### GitHub Pages

The repository includes `.github/workflows/deploy-pages.yml`. It builds the
site from `web/` and creates the ignored `firebase-config.js` during the
workflow.

1. Push the project to GitHub. The workflow runs on pushes to `main`.
2. Under **Settings > Secrets and variables > Actions**, add the Firebase web
   app values as repository secrets: `FIREBASE_API_KEY`,
   `FIREBASE_AUTH_DOMAIN`, `FIREBASE_DATABASE_URL`, `FIREBASE_PROJECT_ID`,
   `FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`, and
   `FIREBASE_APP_ID`.
3. Under **Settings > Pages**, choose **GitHub Actions** as the source.
4. Push a change under `web/` or run **Deploy web app to GitHub Pages** from
   the **Actions** tab, then open the Pages URL in the deployment summary.

## Troubleshooting device registration and simulator

- If registering a device shows `permission-denied`, publish the current
  `firebase/database.rules.json` from **Realtime Database > Rules**. The rule
  for `devices/$deviceId` allows signed-in users to check an unclaimed device
  ID; claimed device records remain restricted to their owner and trusted
  roles.
- Confirm the account is signed in with the `user` role, the project in
  `firebase-config.js` is the same project where rules were published, and the
  device ID uses only letters, numbers, hyphens, or underscores.
- If the simulator cannot connect, confirm the registered device ID appears
  on the user dashboard and that the current account owns it. Error messages
  include Firebase's error code and distinguish rule denials, unauthorized
  domains, and connectivity problems.
