# Phase B testing

## Firebase Console setup

1. Enable Email/Password sign-in and publish `firebase/database.rules.json`.
2. Register one `user` account and two `contact` accounts through the web app.
3. In **Realtime Database > Data > users**, change one trusted account's role
   to `controlcenter` for Control Center tests.
4. Start the web app over HTTP and sign in to each account in its role page.

## Manual checklist

| Test | Steps | Expected result |
| --- | --- | --- |
| Profile and device | Sign in as a user, register a device ID, then reload the page. | The profile shows the user's name, email, phone, and device ID; `/devices/{deviceId}` has the user's UID and `status: "offline"`. |
| Add contacts | Enter each contact's email in a separate trusted-contact slot. Try an unknown email and a user-role email too. | Valid contacts are saved and linked under `/contactLinks/{contactUid}/{userUid}`; unknown/non-contact emails show an error. |
| Update/remove contacts | Replace a saved contact, then remove one. | The profile slot changes and the obsolete contact link is deleted. |
| Contact access | Sign in as a linked contact and open `contact.html`. | Only alerts for linked users' registered devices appear. The contact's slot writes to the matching response field. |
| Alert flow | In the simulator, use the registered device ID. Test **Long Press**, **Triple Tap**, and **Cancel**. | Alert data is written to `/alerts/{deviceId}/current`; Stage 1 escalates after 60 seconds without a coming response; cancel clears `active`. |
| Control Center | Sign in as `controlcenter` and trigger alerts from one or more devices. | Every active alert is shown with its owner's name and phone; each can be reset. |
| History | Finish or reset an active alert while a monitor is connected. | The completed alert appears under `/history/{deviceId}/{pushId}`. |
| Permissions | As a contact, try opening an unrelated device alert; as a user, try reading another user's profile. | The unrelated reads and writes are denied. |

The simulator requires authentication and a registered device. The ESP32
firmware still uses its earlier database paths and is not part of Phase B.
