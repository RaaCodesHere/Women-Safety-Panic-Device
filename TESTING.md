# Device and panel testing

Use the ESP32, the simulator at `web/simulator.html`, and the Contact 1 panel
to exercise the alert flow. For simulator tests, configure Firebase in
`web/firebase-config.js` and run the web folder through a local HTTP server.
The simulator does not produce physical vibration.

| Test | Steps | Expected result |
| --- | --- | --- |
| Single press | With no active alert, press and release the device button before 2 seconds. | No alert is written; the device stays idle and does not vibrate. |
| “I am coming” | Trigger a Stage 1 alert, then select **I am coming** on a Contact 1 or Contact 2 panel. | The matching response becomes `"coming"`, the contact panel stops its alarm, and the device gives two vibration pulses and stops waiting. |
| No response for 60 s | Trigger an alert and leave both responses as `"none"` for 60 seconds. | The device changes `stage` to `2`, Police and Control Center show Stage 2, and the device gives three vibration pulses. |
| 3 quick presses | During an active Stage 1 wait, press and release the device button three times quickly (each press under 500 ms, within a 2-second window). | The device changes `stage` to `2`; Police and Control Center show the escalation and the device gives three vibration pulses. |
| Accidental press | While idle, briefly bump or tap the button for less than 2 seconds. | No alert is sent. A long press of 2 seconds is required to trigger. |
| Cancel | Trigger an alert, then select **Cancel** in the simulator or set `/alert/cancel` to `1` in the Realtime Database. | The device stops waiting and sets `/alert/active` to `0`. The finished alert is recorded under `/history`. |

For panel-only checks without hardware, use **Long Press** to create a Stage 1
alert, **Triple Tap** to set `stage` to `2`, and **Cancel** to set `cancel` to
`1` and clear `active`. Leaving the simulator's Stage 1 alert unanswered also
simulates the 60-second escalation timeout.

These Firebase test-mode rules permit unauthenticated access to `/alert` and
`/history`. Use only test data and reset the alert after testing.
