# ESP32 panic device

This PlatformIO project runs on an ESP32 Dev Module and sends alerts to the
Firebase Realtime Database REST API.

## Configure Wi-Fi and Firebase

1. Copy `include/config.example.h` to `include/config.h`.
2. Set `WIFI_SSID`, `WIFI_PASSWORD`, and `FIREBASE_DATABASE_URL` in
   `include/config.h`. Use the database URL from the Firebase Console and
   leave off any `/alert.json` suffix.
3. Set `ALERT_NAME` and `ALERT_LOCATION` to the values this device should send.
4. `include/config.h` is ignored by Git. Do not commit it or share its
   credentials.

## Hardware

- Button: GPIO 4 to GND. The sketch enables the internal pull-up resistor.
- Vibration motor: GPIO 18 through a suitable transistor or motor driver, with
  a flyback diode for a brushed DC motor. Do not power the motor directly from
  the ESP32 GPIO pin. Connect the driver ground to ESP32 ground.

## Build and upload

1. Open the `esp32` folder in VS Code with the PlatformIO extension installed.
2. Build the `esp32dev` environment.
3. Connect the ESP32, select its serial port, and upload the firmware.
4. Open the PlatformIO serial monitor at 115200 baud.

The device sends one short vibration when an alert is accepted by Firebase,
two pulses when a contact responds `"coming"`, and three pulses when stage 2
is sent. If Wi-Fi remains disconnected for five seconds, it gives one long
vibration and retries the connection automatically.

## Alert behavior

- Hold GPIO 4 for two seconds to send a new alert.
- While waiting, the device checks `cancel`, `response1`, and `response2`
  every two seconds.
- A `"coming"` response ends local waiting. If 60 seconds pass without one,
  or three short taps occur within two seconds, the device writes stage 2.
- If the app sets `cancel` to `1`, the device stops the alert and sets
  `active` to `0`. Hold the button for two seconds again to start another alert.
- The `time` field is UTC when NTP time is available; otherwise it contains
  the device uptime in milliseconds.

The state machine and vibration sequencer use `millis()` and do not call
`delay()` in the main loop. Firebase's synchronous `HTTPClient` requests run
in a separate worker task with a two-second timeout, so button handling and
vibration timing continue while the device waits for the server.

The TLS client skips certificate verification for this classroom prototype;
use CA certificate verification before deploying beyond a test setup.
