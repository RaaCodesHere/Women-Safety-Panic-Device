# Firebase setup

These steps create the Realtime Database used by the panic device and its web
panels.

## 1. Create a Firebase project

1. Open the [Firebase Console](https://console.firebase.google.com/) and sign
   in with your Google account.
2. Select **Add project** and follow the prompts to create the project. Google
   Analytics is optional for this project.

## 2. Create the Realtime Database

1. In your project, open **Build > Realtime Database**.
2. Select **Create Database**.
3. Choose a database location and continue.
4. Choose **Start in locked mode**. The project includes its own rules in
   `database.rules.json`; you will publish them in the next section.

## 3. Publish the database rules

1. In **Realtime Database**, open the **Rules** tab.
2. Replace the rules shown there with the contents of
   `database.rules.json`.
3. Select **Publish**.

These are test-mode rules: reads and writes are allowed under `/alert` and
`/history` without authentication, and denied elsewhere. Anyone who knows the
database URL can read or change alert and history data, so use them only for
this school project and do not put sensitive information in the database.

## 4. Import the initial alert data

1. Open the **Data** tab in **Realtime Database**.
2. Open the data import menu (the three-dot menu next to the database root)
   and select **Import JSON**.
3. Select this project's `seed.json` file and confirm the import.
4. Verify that the database contains an `alert` node with `active` set to `0`,
   `stage` set to `1`, and both responses set to `"none"`.

The seed file includes the other fields expected by the project, initialized
to empty strings or `0`.

## 5. Find the database URL

Open **Realtime Database** and look near the top of the **Data** tab for the
database URL. Copy that URL into the project's local configuration as needed;
do not commit credentials or other secrets. The URL commonly looks like
`https://<database-name>-default-rtdb.<region>.firebasedatabase.app/` or
`https://<database-name>.firebaseio.com/`.

## 6. Host the web app with Firebase Hosting

1. In the Firebase Console, open **Build > Hosting** and select **Get
   started** if Hosting has not been enabled for this project.
2. From the project root, copy `web/firebase-config.example.js` to
   `web/firebase-config.js` and fill in the web app configuration. This file is
   git-ignored; Firebase Hosting needs it present locally when you deploy.
3. Install the Firebase CLI if needed and sign in:

   ```powershell
   npm install -g firebase-tools
   firebase login
   ```

4. Deploy the site, replacing `YOUR_PROJECT_ID` with the Firebase project ID:

   ```powershell
   firebase deploy --only hosting --project YOUR_PROJECT_ID
   ```

5. Open the Hosting URL printed by the CLI on the phones. The site is served
   from `web/`; deploy again after changing the web files.

The root `firebase.json` already configures `web/` as the Hosting directory.
The client config is part of the public website, so it is visible to visitors;
Firebase Security Rules, not config secrecy, must protect database access.
