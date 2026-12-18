import {
  firebaseErrorMessage,
  getFirebaseServices,
  getRequiredProfile,
  redirectToRolePage
} from "./auth.js";

const ESCALATION_DELAY_MS = 60_000;

const elements = {
  actionStatus: document.querySelector("#action-status"),
  cancelButton: document.querySelector("#cancel-alert"),
  connectionStatus: document.querySelector("#connection-status"),
  countdown: document.querySelector("#simulator-countdown"),
  details: document.querySelector("#simulator-details"),
  deviceId: document.querySelector("#simulator-device-id"),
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
let profile = null;
let currentAlert = null;
let unsubscribeAlert = null;
let connectedDeviceId = "";
let activeAlertKey = "";
let alertStartedAt = 0;
let countdownTimer = null;
let operationInProgress = false;
let escalationInProgress = false;
let deviceConnectionGeneration = 0;

function setConnectionStatus(message, state) {
  elements.connectionStatus.textContent = message;
  elements.connectionStatus.classList.toggle("is-connected", state === "connected");
  elements.connectionStatus.classList.toggle("is-error", state === "error");
}

function setButtonsDisabled(disabled) {
  elements.deviceId.disabled = disabled;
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
    elements.details.textContent =
      `No active alert is currently stored at /alerts/${elements.deviceId.value.trim()}/current.`;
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
  if (escalationInProgress || !database || !connectedDeviceId ||
      !currentAlert || Number(currentAlert.active) !== 1 ||
      Number(currentAlert.stage) !== 1 || isComingResponse(currentAlert) ||
      Number(currentAlert.cancel) === 1) {
    return;
  }

  escalationInProgress = true;
  elements.actionStatus.textContent = "No coming response; escalating to Stage 2…";
  try {
    await firebaseDatabase.update(firebaseDatabase.ref(
      database,
      `alerts/${connectedDeviceId}/current`
    ), {
      stage: 2
    });
    elements.actionStatus.textContent = "60-second timeout wrote stage: 2.";
  } catch (error) {
    console.error("Simulator could not escalate the alert:", error);
    elements.actionStatus.textContent =
      firebaseErrorMessage(error, "Could not write Stage 2");
    escalationInProgress = false;
  }
}

function onAlertSnapshot(snapshot) {
  currentAlert = snapshot.val() || {};
  updateSimulatorStatus();
}

async function archiveFinishedAlert(alert) {
  if (Number(alert?.active) !== 1) {
    return;
  }
  const archiveKey = JSON.stringify([connectedDeviceId, alertKey(alert)]);
  const historyRef = firebaseDatabase.ref(database, `history/${connectedDeviceId}`);
  const newEntryRef = firebaseDatabase.push(historyRef);
  const historyEntry = {
    ...alert,
    active: 0,
    archiveKey,
    finishedAt: new Date().toISOString()
  };
  const transaction = await firebaseDatabase.runTransaction(
    historyRef,
    (currentHistory) => {
      const entries = currentHistory && typeof currentHistory === "object"
        ? currentHistory
        : {};
      if (Object.values(entries).some((entry) => entry?.archiveKey === archiveKey)) {
        return;
      }
      return { ...entries, [newEntryRef.key]: historyEntry };
    },
    { applyLocally: false }
  );
  const entries = transaction.snapshot.val() || {};
  if (!Object.values(entries).some((entry) => entry?.archiveKey === archiveKey)) {
    throw new Error("Finished alert was not committed to device history.");
  }
}

async function simulateLongPress() {
  if (!database || !connectedDeviceId || operationInProgress) {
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
    if (Number(currentAlert?.active) === 1) {
      await archiveFinishedAlert(currentAlert);
    }
    await firebaseDatabase.set(firebaseDatabase.ref(
      database,
      `alerts/${connectedDeviceId}/current`
    ), payload);
    escalationInProgress = false;
    elements.actionStatus.textContent = "Long Press simulated: Stage 1 alert sent.";
  } catch (error) {
    console.error("Simulator could not send the alert:", error);
    elements.actionStatus.textContent =
      firebaseErrorMessage(error, "Could not send the alert");
  } finally {
    operationInProgress = false;
    setButtonsDisabled(false);
  }
}

async function simulateTripleTap() {
  if (!database || !connectedDeviceId || operationInProgress) {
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
    await firebaseDatabase.update(firebaseDatabase.ref(
      database,
      `alerts/${connectedDeviceId}/current`
    ), {
      stage: 2
    });
    elements.actionStatus.textContent = "Triple Tap simulated: stage set to 2.";
  } catch (error) {
    console.error("Simulator could not escalate the alert:", error);
    elements.actionStatus.textContent =
      firebaseErrorMessage(error, "Could not write Stage 2");
  } finally {
    operationInProgress = false;
    setButtonsDisabled(false);
  }
}

async function simulateCancel() {
  if (!database || !connectedDeviceId || operationInProgress) {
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
    await archiveFinishedAlert(currentAlert);
    const alertRef = firebaseDatabase.ref(
      database,
      `alerts/${connectedDeviceId}/current`
    );
    await firebaseDatabase.update(alertRef, { cancel: 1 });
    await firebaseDatabase.update(alertRef, { active: 0 });
    elements.actionStatus.textContent =
      "Cancel simulated: cancel is 1 and the alert is inactive.";
  } catch (error) {
    console.error("Simulator could not cancel the alert:", error);
    elements.actionStatus.textContent =
      firebaseErrorMessage(error, "Could not cancel the alert");
  } finally {
    operationInProgress = false;
    setButtonsDisabled(false);
  }
}

async function initializeFirebase() {
  try {
    const services = await getFirebaseServices();
    profile = await getRequiredProfile(services);
    if (!profile) {
      return;
    }
    if (profile.role !== "user") {
      redirectToRolePage(profile.role);
      return;
    }
    database = services.database;
    firebaseDatabase = services.databaseSdk;
    elements.deviceId.value = profile.deviceId || "";
    setButtonsDisabled(true);
    await connectDevice();
  } catch (error) {
    console.error("Simulator Firebase setup failed:", error);
    elements.setupMessage.textContent =
      firebaseErrorMessage(error, "Could not initialize the simulator");
    elements.setupNotice.hidden = false;
    setConnectionStatus("Simulator setup failed", "error");
  }
}

async function connectDevice() {
  const generation = ++deviceConnectionGeneration;
  const deviceId = elements.deviceId.value.trim();
  setButtonsDisabled(true);
  if (unsubscribeAlert) {
    unsubscribeAlert();
    unsubscribeAlert = null;
  }
  connectedDeviceId = "";
  escalationInProgress = false;
  currentAlert = {};
  updateSimulatorStatus();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(deviceId) || deviceId !== profile.deviceId) {
    setConnectionStatus("Device ID not registered", "error");
    elements.actionStatus.textContent =
      "Enter the device ID registered on your user dashboard.";
    return;
  }

  try {
    const deviceSnapshot = await firebaseDatabase.get(
      firebaseDatabase.ref(database, `devices/${deviceId}`)
    );
    if (generation !== deviceConnectionGeneration) {
      return;
    }
    if (!deviceSnapshot.exists() || deviceSnapshot.val().ownerUid !== profile.uid) {
      setConnectionStatus("Device ownership check failed", "error");
      elements.actionStatus.textContent = "This device is not registered to your account.";
      return;
    }
    if (unsubscribeAlert) {
      unsubscribeAlert();
    }
    connectedDeviceId = deviceId;
    currentAlert = {};
    activeAlertKey = "";
    const alertRef = firebaseDatabase.ref(database, `alerts/${deviceId}/current`);
    setConnectionStatus(`Listening to ${deviceId}`, "connected");
    unsubscribeAlert = firebaseDatabase.onValue(
      alertRef,
      onAlertSnapshot,
      (error) => {
        console.error("Simulator listener failed:", error);
        setConnectionStatus("Database connection error", "error");
        elements.actionStatus.textContent =
          firebaseErrorMessage(error, "Could not listen to this device alert");
      }
    );
    setButtonsDisabled(false);
  } catch (error) {
    connectedDeviceId = "";
    console.error("Simulator could not connect to the device:", error);
    setConnectionStatus("Database connection error", "error");
    elements.actionStatus.textContent =
      firebaseErrorMessage(error, "Could not connect to this device");
  }
}

elements.longPressButton.addEventListener("click", simulateLongPress);
elements.tripleTapButton.addEventListener("click", simulateTripleTap);
elements.cancelButton.addEventListener("click", simulateCancel);
elements.deviceId.addEventListener("change", connectDevice);
initializeFirebase();
