#include <Arduino.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <freertos/task.h>
#include <cstring>
#include <time.h>

#include "config.h"

namespace {

constexpr uint8_t BUTTON_PIN = 4;
constexpr uint8_t MOTOR_PIN = 18;

constexpr uint32_t DEBOUNCE_MS = 30;
constexpr uint32_t LONG_PRESS_MS = 2000;
constexpr uint32_t QUICK_TAP_MAX_MS = 500;
constexpr uint32_t QUICK_TAP_WINDOW_MS = 2000;
constexpr uint32_t WAIT_FOR_RESPONSE_MS = 60000;
constexpr uint32_t POLL_INTERVAL_MS = 2000;
constexpr uint32_t WIFI_RETRY_INTERVAL_MS = 10000;
constexpr uint32_t WIFI_DOWN_VIBRATION_DELAY_MS = 5000;
constexpr uint32_t REQUEST_RETRY_INTERVAL_MS = 5000;
constexpr uint32_t HTTP_TIMEOUT_MS = 2000;
constexpr uint32_t VIBRATION_GAP_MS = 250;
constexpr uint32_t ALERT_PULSE_MS = 180;
constexpr size_t REQUEST_PATH_SIZE = 64;
constexpr size_t REQUEST_PAYLOAD_SIZE = 512;
constexpr size_t RESPONSE_VALUE_SIZE = 128;

enum class AlertState : uint8_t {
  IDLE,
  ALERT_SENT,
  WAITING,
  STAGE2,
  DONE
};

enum class RequestKind : uint8_t {
  SendAlert,
  ReadCancel,
  ReadResponse1,
  ReadResponse2,
  ReadStage2Cancel,
  WriteStage2,
  DeactivateAlert
};

struct RequestMessage {
  RequestKind kind;
  bool isPut;
  char path[REQUEST_PATH_SIZE];
  char payload[REQUEST_PAYLOAD_SIZE];
};

struct RequestResult {
  RequestKind kind;
  bool success;
  char value[RESPONSE_VALUE_SIZE];
};

enum class PollPhase : uint8_t {
  IDLE,
  CANCEL,
  RESPONSE1,
  RESPONSE2
};

AlertState alertState = AlertState::IDLE;
PollPhase pollPhase = PollPhase::IDLE;

QueueHandle_t requestQueue = nullptr;
QueueHandle_t resultQueue = nullptr;
bool requestInFlight = false;

bool lastRawButtonState = HIGH;
bool stableButtonState = HIGH;
bool longPressHandled = false;
uint32_t lastDebounceAt = 0;
uint32_t buttonPressedAt = 0;
uint8_t quickTapCount = 0;
uint32_t quickTapWindowStartedAt = 0;
bool escalationRequested = false;

uint32_t waitingStartedAt = 0;
uint32_t nextPollAt = 0;
uint32_t nextRequestAt = 0;
bool stage2CancelChecked = false;

uint32_t lastWiFiAttemptAt = 0;
uint32_t wifiDownStartedAt = 0;
bool wifiOutageActive = false;
bool wifiOutageVibrationSent = false;
bool clockSyncConfigured = false;

bool elapsed(uint32_t now, uint32_t since, uint32_t interval) {
  return static_cast<uint32_t>(now - since) >= interval;
}

bool timeReached(uint32_t now, uint32_t deadline) {
  return static_cast<int32_t>(now - deadline) >= 0;
}

class VibrationSequencer {
 public:
  void begin() {
    pinMode(MOTOR_PIN, OUTPUT);
    digitalWrite(MOTOR_PIN, LOW);
  }

  void start(uint8_t count, uint32_t pulseMs) {
    if (count == 0 || pulseMs == 0) {
      stop();
      return;
    }

    remainingPulses = count;
    pulseDurationMs = pulseMs;
    inGap = false;
    active = true;
    phaseStartedAt = millis();
    digitalWrite(MOTOR_PIN, HIGH);
  }

  void stop() {
    active = false;
    inGap = false;
    remainingPulses = 0;
    digitalWrite(MOTOR_PIN, LOW);
  }

  void update(uint32_t now) {
    if (!active) {
      return;
    }

    if (!inGap && elapsed(now, phaseStartedAt, pulseDurationMs)) {
      digitalWrite(MOTOR_PIN, LOW);
      --remainingPulses;
      if (remainingPulses == 0) {
        active = false;
        return;
      }

      inGap = true;
      phaseStartedAt = now;
      return;
    }

    if (inGap && elapsed(now, phaseStartedAt, VIBRATION_GAP_MS)) {
      digitalWrite(MOTOR_PIN, HIGH);
      inGap = false;
      phaseStartedAt = now;
    }
  }

 private:
  bool active = false;
  bool inGap = false;
  uint8_t remainingPulses = 0;
  uint32_t pulseDurationMs = 0;
  uint32_t phaseStartedAt = 0;
};

VibrationSequencer vibration;

void vibrate(uint8_t count, uint32_t pulseMs) {
  vibration.start(count, pulseMs);
}

String databaseUrl(const String& path) {
  String base = FIREBASE_DATABASE_URL;
  base.trim();
  while (base.endsWith("/")) {
    base.remove(base.length() - 1);
  }
  return base + path;
}

String jsonEscape(const String& value) {
  String escaped;
  escaped.reserve(value.length() + 8);

  for (size_t i = 0; i < value.length(); ++i) {
    const char character = value[i];
    if (character == '"' || character == '\\') {
      escaped += '\\';
      escaped += character;
    } else if (character == '\n') {
      escaped += "\\n";
    } else if (character == '\r') {
      escaped += "\\r";
    } else if (character == '\t') {
      escaped += "\\t";
    } else {
      escaped += character;
    }
  }
  return escaped;
}

String stripJsonQuotes(String value) {
  value.trim();
  if (value.length() >= 2 && value[0] == '"' &&
      value[value.length() - 1] == '"') {
    value = value.substring(1, value.length() - 1);
    value.replace("\\\"", "\"");
    value.replace("\\\\", "\\");
  }
  return value;
}

bool firebaseRequest(const String& path, bool isPut, const String& payload,
                     String& responseBody) {
  if (WiFi.status() != WL_CONNECTED) {
    return false;
  }

  WiFiClientSecure client;
  // Suitable only for a classroom prototype; production should verify a CA.
  client.setInsecure();

  HTTPClient http;
  if (!http.begin(client, databaseUrl(path))) {
    Serial.println("Firebase request could not be started.");
    return false;
  }

  http.setTimeout(HTTP_TIMEOUT_MS);
  if (isPut) {
    http.addHeader("Content-Type", "application/json");
  }

  const int statusCode = isPut ? http.PUT(payload) : http.GET();
  if (statusCode < 200 || statusCode >= 300) {
    Serial.printf("Firebase request failed (HTTP %d).\n", statusCode);
    http.end();
    return false;
  }

  responseBody = http.getString();
  http.end();
  return true;
}

void firebaseWorkerTask(void*) {
  RequestMessage request;
  for (;;) {
    if (xQueueReceive(requestQueue, &request, portMAX_DELAY) != pdTRUE) {
      continue;
    }

    RequestResult result{};
    result.kind = request.kind;
    String responseBody;
    result.success = firebaseRequest(
        String(request.path), request.isPut, String(request.payload),
        responseBody);

    if (result.success && !request.isPut) {
      const String value = stripJsonQuotes(responseBody);
      if (value == "null") {
        Serial.printf("Firebase field at %s was null.\n", request.path);
        result.success = false;
      } else if (value.length() >= sizeof(result.value)) {
        Serial.printf("Firebase field at %s was too long.\n", request.path);
        result.success = false;
      } else {
        value.toCharArray(result.value, sizeof(result.value));
      }
    }

    xQueueSend(resultQueue, &result, portMAX_DELAY);
  }
}

bool submitRequest(RequestKind kind, bool isPut, const String& path,
                   const String& payload = "") {
  if (requestQueue == nullptr || requestInFlight) {
    return false;
  }

  if (path.length() >= REQUEST_PATH_SIZE ||
      payload.length() >= REQUEST_PAYLOAD_SIZE) {
    Serial.println("Firebase request exceeded its configured buffer.");
    return false;
  }

  RequestMessage request{};
  request.kind = kind;
  request.isPut = isPut;
  path.toCharArray(request.path, sizeof(request.path));
  payload.toCharArray(request.payload, sizeof(request.payload));

  if (xQueueSend(requestQueue, &request, 0) != pdTRUE) {
    return false;
  }

  requestInFlight = true;
  return true;
}

String alertTime() {
  const time_t currentTime = time(nullptr);
  if (currentTime >= 1700000000) {
    struct tm utcTime;
    gmtime_r(&currentTime, &utcTime);
    char formattedTime[25];
    strftime(formattedTime, sizeof(formattedTime), "%Y-%m-%dT%H:%M:%SZ",
             &utcTime);
    return String(formattedTime);
  }

  return String("uptime_ms:") + String(millis());
}

String alertPayload() {
  String payload = "{\"active\":1,\"stage\":1,\"name\":\"";
  payload += jsonEscape(String(ALERT_NAME));
  payload += "\",\"time\":\"";
  payload += jsonEscape(alertTime());
  payload += "\",\"location\":\"";
  payload += jsonEscape(String(ALERT_LOCATION));
  payload += "\",\"cancel\":0,\"response1\":\"none\",";
  payload += "\"response2\":\"none\"}";
  return payload;
}

void setState(AlertState nextState) {
  alertState = nextState;
}

void startAlert() {
  Serial.println("Long press detected; sending alert.");
  setState(AlertState::ALERT_SENT);
  nextRequestAt = millis();
  quickTapCount = 0;
  escalationRequested = false;
  pollPhase = PollPhase::IDLE;
}

void finishAsCancelled() {
  Serial.println("Cancellation received from the app.");
  setState(AlertState::DONE);
  vibration.stop();
  pollPhase = PollPhase::IDLE;

  if (!submitRequest(RequestKind::DeactivateAlert, true,
                     "/alert/active.json", "0")) {
    Serial.println("Could not queue /alert/active reset after cancellation.");
  }
}

void startStage2() {
  Serial.println("Escalating alert to stage 2.");
  setState(AlertState::STAGE2);
  nextRequestAt = millis();
  nextPollAt = millis();
  stage2CancelChecked = false;
  pollPhase = PollPhase::IDLE;
}

void beginWaitingPoll() {
  if (submitRequest(RequestKind::ReadCancel, false, "/alert/cancel.json")) {
    pollPhase = PollPhase::CANCEL;
  } else {
    nextPollAt = millis() + POLL_INTERVAL_MS;
  }
}

void readNextWaitingField(PollPhase phase) {
  RequestKind kind;
  const char* field;
  if (phase == PollPhase::RESPONSE1) {
    kind = RequestKind::ReadResponse1;
    field = "response1";
  } else {
    kind = RequestKind::ReadResponse2;
    field = "response2";
  }

  if (submitRequest(kind, false, String("/alert/") + field + ".json")) {
    pollPhase = phase;
  } else {
    pollPhase = PollPhase::IDLE;
    nextPollAt = millis() + POLL_INTERVAL_MS;
  }
}

void handleRequestResult(const RequestResult& result) {
  requestInFlight = false;

  switch (result.kind) {
    case RequestKind::SendAlert:
      if (alertState != AlertState::ALERT_SENT) {
        break;
      }
      if (result.success) {
        Serial.println("Alert sent to Firebase.");
        setState(AlertState::WAITING);
        waitingStartedAt = millis();
        nextPollAt = waitingStartedAt;
        pollPhase = PollPhase::IDLE;
        vibrate(1, ALERT_PULSE_MS);
      } else {
        nextRequestAt = millis() + REQUEST_RETRY_INTERVAL_MS;
      }
      break;

    case RequestKind::ReadCancel:
      if (alertState != AlertState::WAITING ||
          pollPhase != PollPhase::CANCEL) {
        break;
      }
      if (result.success && strcmp(result.value, "1") == 0) {
        finishAsCancelled();
      } else {
        readNextWaitingField(PollPhase::RESPONSE1);
      }
      break;

    case RequestKind::ReadStage2Cancel:
      if (alertState != AlertState::STAGE2) {
        break;
      }
      if (result.success && strcmp(result.value, "1") == 0) {
        finishAsCancelled();
      } else if (result.success) {
        stage2CancelChecked = true;
      }
      break;

    case RequestKind::ReadResponse1:
      if (alertState != AlertState::WAITING ||
          pollPhase != PollPhase::RESPONSE1) {
        break;
      }
      if (result.success && strcmp(result.value, "coming") == 0) {
        Serial.println("A contact is coming.");
        setState(AlertState::DONE);
        pollPhase = PollPhase::IDLE;
        vibrate(2, ALERT_PULSE_MS);
      } else {
        readNextWaitingField(PollPhase::RESPONSE2);
      }
      break;

    case RequestKind::ReadResponse2:
      if (alertState != AlertState::WAITING ||
          pollPhase != PollPhase::RESPONSE2) {
        break;
      }
      if (result.success && strcmp(result.value, "coming") == 0) {
        Serial.println("A contact is coming.");
        setState(AlertState::DONE);
        pollPhase = PollPhase::IDLE;
        vibrate(2, ALERT_PULSE_MS);
      } else {
        pollPhase = PollPhase::IDLE;
      }
      break;

    case RequestKind::WriteStage2:
      if (alertState != AlertState::STAGE2) {
        break;
      }
      if (result.success) {
        Serial.println("Stage 2 sent to Firebase.");
        setState(AlertState::DONE);
        vibrate(3, ALERT_PULSE_MS);
      } else {
        stage2CancelChecked = false;
        nextPollAt = millis() + POLL_INTERVAL_MS;
        nextRequestAt = millis() + REQUEST_RETRY_INTERVAL_MS;
      }
      break;

    case RequestKind::DeactivateAlert:
      if (!result.success) {
        Serial.println("Could not clear /alert/active after cancellation.");
      }
      break;
  }
}

void processRequestResults() {
  if (resultQueue == nullptr) {
    return;
  }

  RequestResult result;
  while (xQueueReceive(resultQueue, &result, 0) == pdTRUE) {
    handleRequestResult(result);
  }
}

void handleStage2(uint32_t now) {
  if (WiFi.status() != WL_CONNECTED || requestInFlight) {
    return;
  }

  if (!stage2CancelChecked && timeReached(now, nextPollAt)) {
    nextPollAt = now + POLL_INTERVAL_MS;
    if (submitRequest(RequestKind::ReadStage2Cancel, false,
                      "/alert/cancel.json")) {
      pollPhase = PollPhase::CANCEL;
    }
    return;
  }

  if (stage2CancelChecked && timeReached(now, nextRequestAt)) {
    submitRequest(RequestKind::WriteStage2, true, "/alert/stage.json", "2");
    nextRequestAt = now + REQUEST_RETRY_INTERVAL_MS;
  }
}

void registerQuickTap(uint32_t now) {
  if (quickTapCount == 0 ||
      elapsed(now, quickTapWindowStartedAt, QUICK_TAP_WINDOW_MS)) {
    quickTapCount = 1;
    quickTapWindowStartedAt = now;
  } else {
    ++quickTapCount;
  }

  if (quickTapCount >= 3) {
    quickTapCount = 0;
    escalationRequested = true;
  }
}

void updateButton(uint32_t now) {
  const bool rawButtonState = digitalRead(BUTTON_PIN);
  if (rawButtonState != lastRawButtonState) {
    lastRawButtonState = rawButtonState;
    lastDebounceAt = now;
  }

  if (elapsed(now, lastDebounceAt, DEBOUNCE_MS) &&
      rawButtonState != stableButtonState) {
    stableButtonState = rawButtonState;
    if (stableButtonState == LOW) {
      buttonPressedAt = now;
      longPressHandled = false;
    } else if (!longPressHandled && alertState == AlertState::WAITING &&
               static_cast<uint32_t>(now - buttonPressedAt) <
                   QUICK_TAP_MAX_MS) {
      registerQuickTap(now);
    }
  }

  if (stableButtonState == LOW && !longPressHandled &&
      (alertState == AlertState::IDLE || alertState == AlertState::DONE) &&
      elapsed(now, buttonPressedAt, LONG_PRESS_MS)) {
    longPressHandled = true;
    startAlert();
  }
}

void serviceWiFi(uint32_t now) {
  if (WiFi.status() == WL_CONNECTED) {
    wifiOutageActive = false;
    wifiOutageVibrationSent = false;
    if (!clockSyncConfigured) {
      configTime(0, 0, "pool.ntp.org", "time.google.com");
      clockSyncConfigured = true;
    }
    return;
  }

  if (!wifiOutageActive) {
    wifiOutageActive = true;
    wifiDownStartedAt = now;
    wifiOutageVibrationSent = false;
  }

  if (!wifiOutageVibrationSent &&
      elapsed(now, wifiDownStartedAt, WIFI_DOWN_VIBRATION_DELAY_MS)) {
    vibrate(1, 1000);
    wifiOutageVibrationSent = true;
  }

  if (elapsed(now, lastWiFiAttemptAt, WIFI_RETRY_INTERVAL_MS)) {
    Serial.println("Wi-Fi disconnected; retrying.");
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    lastWiFiAttemptAt = now;
  }
}

void updateAlertState(uint32_t now) {
  switch (alertState) {
    case AlertState::IDLE:
    case AlertState::DONE:
      break;

    case AlertState::ALERT_SENT:
      if (WiFi.status() == WL_CONNECTED && !requestInFlight &&
          timeReached(now, nextRequestAt)) {
        submitRequest(RequestKind::SendAlert, true, "/alert.json",
                      alertPayload());
        nextRequestAt = now + REQUEST_RETRY_INTERVAL_MS;
      }
      break;

    case AlertState::WAITING:
      if (escalationRequested) {
        startStage2();
        break;
      }

      if (WiFi.status() == WL_CONNECTED && !requestInFlight &&
          pollPhase == PollPhase::IDLE && timeReached(now, nextPollAt)) {
        nextPollAt = now + POLL_INTERVAL_MS;
        beginWaitingPoll();
      }

      if (alertState == AlertState::WAITING &&
          elapsed(millis(), waitingStartedAt, WAIT_FOR_RESPONSE_MS)) {
        startStage2();
      }
      break;

    case AlertState::STAGE2:
      handleStage2(now);
      break;
  }
}

}  // namespace

void setup() {
  Serial.begin(115200);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  vibration.begin();

  requestQueue = xQueueCreate(1, sizeof(RequestMessage));
  resultQueue = xQueueCreate(1, sizeof(RequestResult));
  if (requestQueue == nullptr || resultQueue == nullptr ||
      xTaskCreate(firebaseWorkerTask, "FirebaseWorker", 8192, nullptr, 1,
                  nullptr) != pdPASS) {
    Serial.println("Could not start the Firebase request worker.");
    return;
  }

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  lastWiFiAttemptAt = millis();

  Serial.println("Panic device ready. Hold the button for 2 seconds to alert.");
}

void loop() {
  processRequestResults();

  const uint32_t now = millis();
  vibration.update(now);
  serviceWiFi(now);
  updateButton(now);
  updateAlertState(now);
  vibration.update(millis());
}
