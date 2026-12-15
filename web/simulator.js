const FIREBASE_VERSION = "10.12.2";
const ESCALATION_DELAY_MS = 60_000;

const elements = {
  actionStatus: document.querySelector("#action-status"),
  cancelButton: document.querySelector("#cancel-alert"),
  connectionStatus: document.querySelector("#connection-status"),
  countdown: document.querySelector("#simulator-countdown"),
  details: document.querySelector("#simulator-details"),
  longPressButton: document.querySelector("#long-press"),
  name: document.querySelector("#simulator-name"),
  location: document.querySelector("#simulator-location"),
  setupMessage: document.querySelector("#setup-message"),
  setupNotice: document.querySelector("#setup-notice"),
  simulatorState: document.querySelector("#simulator-state"),
  tripleTapButton: document.querySelector("#triple-tap")
};

let firebaseDatabase = null;
let database = null;
let currentAlert = null;
let activeAlertKey = "";
let alertStartedAt = 0;
let countdownTimer = null;
let operationInProgress = false;
let escalationInProgress = false;

function setConnectionStatus(message, state) {
  elements.connectionStatus.textContent = message;
  elements.connectionStatus.classList.toggle("is-connected", state === "connected");
  elements.connectionStatus.classList.toggle("is-error", state === "error");
}

function setButtonsDisabled(disabled) {
  elements.longPressButton.disabled = disabled;
  elements.tripleTapButton.disabled = disabled;
  elements.cancelButton.disabled = disabled;
}

function alertKey(alert) {
  return JSON.stringify([
    alert.time || "",
    alert.name || "",
    alert.location || ""
  ]);
}

function isComingResponse(alert) {
  return alert.response1 === "coming" || alert.response2 === "coming";
}

function stopCountdown() {
  if (countdownTimer !== null) {
    window.clearInterval(countdownTimer);
    countdownTimer = null;
  }
  elements.countdown.textContent = "";
}

function updateSimulatorStatus() {
  if (!currentAlert || Number(currentAlert.active) !== 1) {
    elements.simulatorState.textContent = "Waiting for an alert";
    elements.details.textContent = "No active alert is currently stored at /alert.";
    stopCountdown();
    activeAlertKey = "";
    return;
  }

  if (Number(currentAlert.stage) === 2) {
    elements.simulatorState.textContent = "Stage 2 is active";
    elements.details.textContent = "Police and Control Center panels should show the escalation.";
    stopCountdown();
    return;
  }

  if (Number(currentAlert.cancel) === 1) {
    elements.simulatorState.textContent = "Cancellation requested";
    elements.details.textContent = "The simulator is clearing the active alert.";
    stopCountdown();
    return;
  }

  if (isComingResponse(currentAlert)) {
    elements.simulatorState.textContent = "A contact is coming";
    elements.details.textContent = "The ESP32 stops waiting when either contact replies coming.";
    stopCountdown();
    return;
  }

  elements.simulatorState.textContent = "Stage 1 alert is active";
  elements.details.textContent =
    `Waiting for a coming response. Contact 1: ${currentAlert.response1 || "none"}; ` +
    `Contact 2: ${currentAlert.response2 || "none"}.`;

  const key = alertKey(currentAlert);
  if (key !== activeAlertKey) {
    activeAlertKey = key;
    const recordedTime = Date.parse(currentAlert.time || "");
    alertStartedAt = Number.isFinite(recordedTime) ? recordedTime : Date.now();
  }

  if (countdownTimer === null) {
    countdownTimer = window.setInterval(updateCountdown, 1000);
  }
  updateCountdown();
}

function updateCountdown() {
  if (!currentAlert || Number(currentAlert.active) !== 1 ||
      Number(currentAlert.stage) !== 1 || isComingResponse(currentAlert) ||
      Number(currentAlert.cancel) === 1) {
    stopCountdown();
    return;
  }

  const elapsed = Math.max(0, Date.now() - alertStartedAt);
  const remaining = Math.max(0, Math.ceil((ESCALATION_DELAY_MS - elapsed) / 1000));
  elements.countdown.textContent = `Stage 2 in ${remaining}s if nobody is coming.`;
  if (remaining === 0) {
    escalateAfterTimeout();
  }
}

async function escalateAfterTimeout() {
  if (escalationInProgress || !database ||
      !currentAlert || Number(currentAlert.active) !== 1 ||
      Number(currentAlert.stage) !== 1 || isComingResponse(currentAlert) ||
      Number(currentAlert.cancel) === 1) {
    return;
  }

  escalationInProgress = true;
  elements.actionStatus.textContent = "No coming response; escalating to Stage 2…";
  try {
    await firebaseDatabase.update(firebaseDatabase.ref(database, "alert"), {
      stage: 2
    });
    elements.actionStatus.textContent = "60-second timeout wrote stage: 2.";
  } catch (error) {
    console.error("Simulator could not escalate the alert:", error);
    elements.actionStatus.textContent = "Could not write Stage 2. Check Firebase access.";
    escalationInProgress = false;
  }
}

function onAlertSnapshot(snapshot) {
  currentAlert = snapshot.val() || {};
  updateSimulatorStatus();
}

async function simulateLongPress() {
  if (!database || operationInProgress) {
    return;
  }
  if (Number(currentAlert?.active) === 1 &&
      !window.confirm("Start a new simulated alert and replace the active one?")) {
    return;
  }

  const payload = {
    active: 1,
    stage: 1,
    name: elements.name.value.trim(),
    time: new Date().toISOString(),
    location: elements.location.value.trim(),
    cancel: 0,
    response1: "none",
    response2: "none"
  };

  operationInProgress = true;
  setButtonsDisabled(true);
  elements.actionStatus.textContent = "Writing a new Stage 1 alert…";
  try {
    await firebaseDatabase.set(firebaseDatabase.ref(database, "alert"), payload);
    escalationInProgress = false;
    elements.actionStatus.textContent = "Long Press simulated: Stage 1 alert sent.";
  } catch (error) {
    console.error("Simulator could not send the alert:", error);
    elements.actionStatus.textContent = "Could not send alert. Check Firebase access.";
  } finally {
    operationInProgress = false;
    setButtonsDisabled(false);
  }
}

async function simulateTripleTap() {
  if (!database || operationInProgress) {
    return;
  }
  if (Number(currentAlert?.active) !== 1 ||
      Number(currentAlert?.stage) !== 1) {
    elements.actionStatus.textContent =
      "Triple Tap is available while an active Stage 1 alert is waiting.";
    return;
  }

  operationInProgress = true;
  setButtonsDisabled(true);
  elements.actionStatus.textContent = "Writing Stage 2 escalation…";
  try {
    await firebaseDatabase.update(firebaseDatabase.ref(database, "alert"), {
      stage: 2
    });
    elements.actionStatus.textContent = "Triple Tap simulated: stage set to 2.";
  } catch (error) {
    console.error("Simulator could not escalate the alert:", error);
    elements.actionStatus.textContent = "Could not write Stage 2. Check Firebase access.";
  } finally {
    operationInProgress = false;
    setButtonsDisabled(false);
  }
}

async function simulateCancel() {
  if (!database || operationInProgress) {
    return;
  }
  if (Number(currentAlert?.active) !== 1) {
    elements.actionStatus.textContent = "There is no active alert to cancel.";
    return;
  }

  operationInProgress = true;
  setButtonsDisabled(true);
  elements.actionStatus.textContent = "Setting cancel to 1…";
  try {
    const alertRef = firebaseDatabase.ref(database, "alert");
    await firebaseDatabase.update(alertRef, { cancel: 1 });
    await firebaseDatabase.update(alertRef, { active: 0 });
    elements.actionStatus.textContent =
      "Cancel simulated: cancel is 1 and the alert is inactive.";
  } catch (error) {
    console.error("Simulator could not cancel the alert:", error);
    elements.actionStatus.textContent = "Could not cancel alert. Check Firebase access.";
  } finally {
    operationInProgress = false;
    setButtonsDisabled(false);
  }
}

async function initializeFirebase() {
  try {
    const [configModule, appSdk, databaseSdk] = await Promise.all([
      import("./firebase-config.js"),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-database.js`)
    ]);

    const config = configModule.firebaseConfig;
    if (
      !config ||
      !config.apiKey ||
      !config.projectId ||
      typeof config.databaseURL !== "string" ||
      !config.databaseURL.startsWith("https://")
    ) {
      throw new Error("Firebase config is incomplete.");
    }

    const app = appSdk.initializeApp(config);
    database = databaseSdk.getDatabase(app);
    firebaseDatabase = databaseSdk;
    setButtonsDisabled(false);
    setConnectionStatus("Listening to /alert", "connected");
    firebaseDatabase.onValue(
      firebaseDatabase.ref(database, "alert"),
      onAlertSnapshot,
      (error) => {
        console.error("Simulator listener failed:", error);
        setConnectionStatus("Database connection error", "error");
        elements.actionStatus.textContent =
          "Could not listen to /alert. Check the database URL and rules.";
      }
    );
  } catch (error) {
    console.error("Simulator Firebase setup failed:", error);
    elements.setupMessage.textContent =
      "Copy firebase-config.example.js to firebase-config.js, fill in your Firebase web app settings, then reload this page.";
    elements.setupNotice.hidden = false;
    setConnectionStatus("Firebase setup needed", "error");
  }
}

elements.longPressButton.addEventListener("click", simulateLongPress);
elements.tripleTapButton.addEventListener("click", simulateTripleTap);
elements.cancelButton.addEventListener("click", simulateCancel);
initializeFirebase();
