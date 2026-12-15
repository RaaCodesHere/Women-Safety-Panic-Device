const ROLE_STORAGE_KEY = "panic-device-role";
const ESCALATION_DELAY_MS = 60_000;
const FIREBASE_VERSION = "10.12.2";

const roleNames = {
  contact1: "Contact 1",
  contact2: "Contact 2",
  police: "Police",
  controlCenter: "Control Center"
};

const elements = {
  alertCountdown: document.querySelector("#alert-countdown"),
  alertHeadline: document.querySelector("#alert-headline"),
  alertLabel: document.querySelector("#alert-label"),
  alertLocation: document.querySelector("#alert-location"),
  alertName: document.querySelector("#alert-name"),
  alertPanel: document.querySelector("#alert-panel"),
  alertTime: document.querySelector("#alert-time"),
  acknowledgementMetric: document.querySelector("#acknowledgement-metric"),
  cannotButton: document.querySelector("#cannot-button"),
  changeRole: document.querySelector("#change-role"),
  comingButton: document.querySelector("#coming-button"),
  connectionStatus: document.querySelector("#connection-status"),
  dispatchButton: document.querySelector("#dispatch-button"),
  dispatchPanel: document.querySelector("#dispatch-panel"),
  dispatchStatus: document.querySelector("#dispatch-status"),
  enableSound: document.querySelector("#enable-sound"),
  resetAlert: document.querySelector("#reset-alert"),
  responseActions: document.querySelector("#response-actions"),
  responsePrompt: document.querySelector("#response-prompt"),
  responseStatus: document.querySelector("#response-status"),
  rolePicker: document.querySelector("#role-picker"),
  roleScreen: document.querySelector("#role-screen"),
  roleTitle: document.querySelector("#role-title"),
  screenMessage: document.querySelector("#screen-message"),
  setupMessage: document.querySelector("#setup-message"),
  setupNotice: document.querySelector("#setup-notice"),
  stageBadge: document.querySelector("#stage-badge"),
  soundStatus: document.querySelector("#sound-status"),
  timelineAlertTime: document.querySelector("#timeline-alert-time"),
  timelineResponse1Item: document.querySelector("#timeline-response1-item"),
  timelineResponse1Status: document.querySelector("#timeline-response1-status"),
  timelineResponse1Time: document.querySelector("#timeline-response1-time"),
  timelineResponse2Item: document.querySelector("#timeline-response2-item"),
  timelineResponse2Status: document.querySelector("#timeline-response2-status"),
  timelineResponse2Time: document.querySelector("#timeline-response2-time"),
  timelineStage2Item: document.querySelector("#timeline-stage2-item"),
  timelineStage2Status: document.querySelector("#timeline-stage2-status"),
  timelineStage2Time: document.querySelector("#timeline-stage2-time"),
  waitingCopy: document.querySelector("#waiting-copy"),
  waitingPanel: document.querySelector("#waiting-panel"),
  waitingTitle: document.querySelector("#waiting-title")
};

const homeLink = document.querySelector("#home-link");

let database = null;
let currentRole = null;
let alertData = null;
let previousActiveAlert = null;
let databaseListenerStarted = false;
let fallbackAlertTimeKey = "";
let fallbackAlertStartedAt = 0;
let observedEventTimes = {};
let dispatchInProgress = false;
const pendingStage2Timestamps = new Set();
const archivedAlertKeys = new Set();
const archivePromises = new Map();

class LoopingAlarm {
  constructor() {
    this.context = null;
    this.carrier = null;
    this.siren = null;
    this.volume = null;
    this.generation = 0;
    this.requested = false;
  }

  async start() {
    this.requested = true;
    const generation = ++this.generation;

    try {
      if (!this.context) {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) {
          throw new Error("Web Audio is not supported by this browser.");
        }
        this.context = new AudioContextClass();
      }

      await this.context.resume();
      if (!this.requested || generation !== this.generation) {
        return false;
      }

      if (this.carrier) {
        return true;
      }

      const depth = this.context.createGain();
      this.carrier = this.context.createOscillator();
      this.siren = this.context.createOscillator();
      this.volume = this.context.createGain();

      this.carrier.type = "sawtooth";
      this.carrier.frequency.value = 720;
      this.siren.frequency.value = 0.75;
      depth.gain.value = 270;
      this.volume.gain.value = 0.08;

      this.siren.connect(depth);
      depth.connect(this.carrier.frequency);
      this.carrier.connect(this.volume);
      this.volume.connect(this.context.destination);
      this.carrier.start();
      this.siren.start();
      return true;
    } catch (error) {
      console.error("Could not start the alert sound:", error);
      return false;
    }
  }

  stop() {
    this.requested = false;
    ++this.generation;
    if (!this.context || !this.carrier || !this.siren || !this.volume) {
      return;
    }

    const stopAt = this.context.currentTime + 0.12;
    this.volume.gain.cancelScheduledValues(this.context.currentTime);
    this.volume.gain.setTargetAtTime(0, this.context.currentTime, 0.025);
    this.carrier.stop(stopAt);
    this.siren.stop(stopAt);
    this.carrier = null;
    this.siren = null;
    this.volume = null;
  }

  get isPlaying() {
    return this.requested && this.carrier !== null;
  }
}

const alarm = new LoopingAlarm();

function isRole(value) {
  return Object.prototype.hasOwnProperty.call(roleNames, value);
}

function readSavedRole() {
  try {
    const savedRole = localStorage.getItem(ROLE_STORAGE_KEY);
    return isRole(savedRole) ? savedRole : null;
  } catch (error) {
    console.error("Could not read the saved role:", error);
    return null;
  }
}

function saveRole(role) {
  try {
    localStorage.setItem(ROLE_STORAGE_KEY, role);
    return true;
  } catch (error) {
    console.error("Could not save the selected role:", error);
    showScreenMessage("This browser could not save your role selection.");
    return false;
  }
}

function showScreenMessage(message) {
  elements.screenMessage.textContent = message;
}

function showSetupError(message) {
  elements.setupMessage.textContent = message;
  elements.setupNotice.hidden = false;
  setConnectionStatus("Firebase configuration needed", "error");
}

function setConnectionStatus(message, state) {
  elements.connectionStatus.textContent = message;
  elements.connectionStatus.classList.toggle("is-connected", state === "connected");
  elements.connectionStatus.classList.toggle("is-error", state === "error");
}

function routeToRole(role, updateHash = true) {
  if (!isRole(role)) {
    return;
  }

  currentRole = role;
  saveRole(role);
  if (updateHash && window.location.hash !== `#${role}`) {
    window.location.hash = role;
  }

  elements.rolePicker.hidden = true;
  elements.roleScreen.hidden = false;
  elements.changeRole.hidden = false;
  elements.roleTitle.textContent = roleNames[role];
  elements.waitingTitle.textContent =
    role === "contact1" || role === "contact2"
      ? "Waiting for alerts"
      : "Monitoring for escalations";
  elements.waitingCopy.textContent = waitingCopyForRole(role);

  renderAlert();
  maybeStartListener();
}

function waitingCopyForRole(role) {
  if (role === "contact1" || role === "contact2") {
    return "This panel is connected and ready to receive an alert.";
  }
  return "This panel will show an alert when stage 2 is activated.";
}

function clearRole() {
  try {
    localStorage.removeItem(ROLE_STORAGE_KEY);
  } catch (error) {
    console.error("Could not clear the saved role:", error);
  }

  currentRole = null;
  alarm.stop();
  document.body.classList.remove("alert-active");
  elements.roleScreen.hidden = true;
  elements.rolePicker.hidden = false;
  elements.changeRole.hidden = true;
  elements.alertPanel.hidden = true;
  elements.screenMessage.textContent = "";
  if (window.location.hash) {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
}

function isContactRole() {
  return currentRole === "contact1" || currentRole === "contact2";
}

function hasActiveAlert() {
  return Number(alertData?.active) === 1;
}

function canSeeAlert() {
  return hasActiveAlert();
}

function responseFieldForRole() {
  return currentRole === "contact2" ? "response2" : "response1";
}

function responseForCurrentRole() {
  if (!isContactRole() || !alertData) {
    return "none";
  }
  return alertData[responseFieldForRole()] || "none";
}

function isValidTimestamp(value) {
  return typeof value === "string" && value.length > 0 &&
    Number.isFinite(Date.parse(value));
}

function alertIdentity(alert) {
  return JSON.stringify([
    alert?.time || "",
    alert?.name || "",
    alert?.location || ""
  ]);
}

function formatAlertTime(value) {
  if (typeof value !== "string" || value.length === 0) {
    return "Not provided";
  }

  const parsed = Date.parse(value);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toLocaleString();
  }
  return value;
}

function setTimelineTime(element, value, emptyText = "—") {
  if (typeof value !== "string" || value.length === 0) {
    element.textContent = emptyText;
    element.removeAttribute("datetime");
    return;
  }

  element.textContent = formatAlertTime(value);
  if (isValidTimestamp(value)) {
    element.dateTime = new Date(value).toISOString();
  } else {
    element.removeAttribute("datetime");
  }
}

function coordinatesFromLocation(value) {
  if (typeof value !== "string") {
    return null;
  }

  const match = value.trim().match(
    /^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/
  );
  if (!match) {
    return null;
  }

  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }
  return { latitude, longitude };
}

function renderLocation(value) {
  const location = typeof value === "string" ? value.trim() : "";
  elements.alertLocation.replaceChildren();
  if (!location) {
    elements.alertLocation.textContent = "Not provided";
    return;
  }

  const coordinates = coordinatesFromLocation(location);
  if (!coordinates) {
    elements.alertLocation.textContent = location;
    return;
  }

  const link = document.createElement("a");
  link.href = `https://www.google.com/maps?q=${coordinates.latitude},${coordinates.longitude}`;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = `${coordinates.latitude}, ${coordinates.longitude} (open map)`;
  elements.alertLocation.append(link);
}

function alertStartTime() {
  const alertTime = typeof alertData?.time === "string" ? alertData.time : "";
  const parsedTime = Date.parse(alertTime);
  if (Number.isFinite(parsedTime)) {
    return parsedTime;
  }

  const key = `${alertTime}|${alertData?.name || ""}|${alertData?.location || ""}`;
  if (key !== fallbackAlertTimeKey) {
    fallbackAlertTimeKey = key;
    fallbackAlertStartedAt = Date.now();
  }
  return fallbackAlertStartedAt;
}

function updateTimelineResponse(item, statusElement, timeElement, value, timeValue) {
  const response = value || "none";
  const hasResponse = response !== "none";
  item.classList.toggle("is-complete", hasResponse);
  statusElement.textContent =
    response === "coming"
      ? "Coming"
      : response === "cannot"
        ? "Cannot help"
        : "Awaiting response";
  setTimelineTime(timeElement, hasResponse ? timeValue : "", "—");
}

function renderTimeline() {
  const stage2 = Number(alertData?.stage) === 2;
  elements.stageBadge.textContent = stage2 ? "Stage 2" : "Stage 1";
  elements.stageBadge.className = stage2
    ? "stage-badge stage2"
    : "stage-badge stage1";

  setTimelineTime(elements.timelineAlertTime, alertData?.time, "Time unavailable");
  updateTimelineResponse(
    elements.timelineResponse1Item,
    elements.timelineResponse1Status,
    elements.timelineResponse1Time,
    alertData?.response1,
    alertData?.response1At
  );
  updateTimelineResponse(
    elements.timelineResponse2Item,
    elements.timelineResponse2Status,
    elements.timelineResponse2Time,
    alertData?.response2,
    alertData?.response2At
  );

  elements.timelineStage2Item.classList.toggle("is-escalated", stage2);
  elements.timelineStage2Status.textContent = stage2 ? "Escalated" : "Pending";
  setTimelineTime(
    elements.timelineStage2Time,
    stage2 ? alertData?.stage2At : "",
    "—"
  );

  const acknowledgementTimes = [
    alertData?.response1 === "coming" ? alertData.response1At : null,
    alertData?.response2 === "coming" ? alertData.response2At : null
  ]
    .filter(isValidTimestamp)
    .map((value) => Date.parse(value));

  if (acknowledgementTimes.length === 0) {
    elements.acknowledgementMetric.textContent =
      "Help not acknowledged yet.";
    return;
  }

  const firstAcknowledgement = Math.min(...acknowledgementTimes);
  const responseSeconds = Math.max(
    0,
    Math.round((firstAcknowledgement - alertStartTime()) / 1000)
  );
  elements.acknowledgementMetric.textContent =
    `Help acknowledged in ${responseSeconds} seconds.`;
}

function renderDispatchControls(stage2) {
  const canDispatch = !isContactRole() && stage2;
  elements.dispatchPanel.hidden = !canDispatch;
  if (!canDispatch) {
    elements.dispatchStatus.textContent = "";
    return;
  }

  const dispatched = Number(alertData?.dispatched) === 1;
  elements.dispatchButton.disabled = dispatched || dispatchInProgress;
  elements.dispatchStatus.textContent = dispatched
    ? "Police dispatch has been recorded."
    : "";
}

function renderCountdown() {
  if (!hasActiveAlert() || !isContactRole()) {
    elements.alertCountdown.textContent = "";
    return;
  }

  if (Number(alertData.stage) === 2) {
    elements.alertCountdown.textContent = "Police escalation is active.";
    return;
  }

  if (alertData.response1 === "coming" || alertData.response2 === "coming") {
    elements.alertCountdown.textContent =
      "A contact is coming; police escalation is stopped.";
    return;
  }

  const elapsedMs = Math.max(0, Date.now() - alertStartTime());
  const secondsRemaining = Math.max(
    0,
    Math.ceil((ESCALATION_DELAY_MS - elapsedMs) / 1000)
  );
  elements.alertCountdown.textContent =
    `Escalating to police in ${secondsRemaining}s`;
}

function updateSoundControls(visible, alreadyResponded) {
  const stage2 = Number(alertData?.stage) === 2;
  const shouldPlay = visible &&
    (isContactRole() ? !alreadyResponded : stage2);
  if (!shouldPlay) {
    alarm.stop();
    elements.enableSound.hidden = true;
    elements.soundStatus.textContent = !visible
      ? "Alarm sound is stopped."
      : isContactRole()
        ? "Your response has been recorded; the alarm is stopped."
        : "Siren activates at Stage 2.";
    return;
  }

  if (alarm.isPlaying) {
    elements.enableSound.hidden = true;
    elements.soundStatus.textContent = "Alarm sound is on while this alert is active.";
    return;
  }

  elements.enableSound.hidden = false;
  elements.soundStatus.textContent =
    "Tap Enable alarm sound if your browser blocks automatic playback.";
  alarm.start().then((started) => {
    if (!canSeeAlert() || (isContactRole() && responseForCurrentRole() !== "none")) {
      alarm.stop();
      return;
    }
    if (started) {
      elements.enableSound.hidden = true;
      elements.soundStatus.textContent = "Alarm sound is on while this alert is active.";
    }
  });
}

function renderAlert() {
  if (!currentRole) {
    document.body.classList.remove("alert-active");
    elements.alertPanel.hidden = true;
    elements.waitingPanel.hidden = true;
    return;
  }

  const visible = canSeeAlert();
  const active = hasActiveAlert();
  const stage2 = Number(alertData?.stage) === 2;
  document.body.classList.toggle(
    "alert-active",
    visible && (isContactRole() || stage2)
  );
  elements.alertPanel.hidden = !visible;
  elements.waitingPanel.hidden = visible;
  elements.waitingTitle.textContent = active
    ? "Monitoring for police escalation"
    : currentRole === "contact1" || currentRole === "contact2"
      ? "Waiting for alerts"
      : "Monitoring for escalations";
  elements.waitingCopy.textContent =
    currentRole === "contact1" || currentRole === "contact2"
      ? "This panel is connected and ready to receive an alert."
      : "This panel will show an alert when stage 2 is activated.";

  if (!visible) {
    alarm.stop();
    elements.enableSound.hidden = true;
    elements.responseActions.hidden = true;
    elements.dispatchPanel.hidden = true;
    renderCountdown();
    if (!active) {
      fallbackAlertTimeKey = "";
    }
    return;
  }

  elements.alertLabel.textContent = stage2
    ? "Stage 2 escalation"
    : isContactRole()
      ? "Active alert"
      : "Stage 1 · contacts notified";
  elements.alertHeadline.textContent = stage2
    ? "Police assistance requested"
    : isContactRole()
      ? "Help needed"
      : "Contact response window open";
  elements.alertName.textContent =
    typeof alertData.name === "string" && alertData.name.trim()
      ? alertData.name
      : "Not provided";
  elements.alertTime.textContent = formatAlertTime(alertData.time);
  renderLocation(alertData.location);
  renderCountdown();
  renderTimeline();
  renderDispatchControls(stage2);

  elements.responseActions.hidden = !isContactRole();
  if (isContactRole()) {
    const response = responseForCurrentRole();
    const answered = response !== "none";
    elements.comingButton.disabled = answered;
    elements.cannotButton.disabled = answered;
    elements.responsePrompt.textContent = answered
      ? "Your response"
      : "Can you help?";
    elements.responseStatus.textContent =
      response === "coming"
        ? "You replied: I am coming."
        : response === "cannot"
          ? "You replied: Cannot help."
          : "";
    updateSoundControls(true, answered);
  } else {
    updateSoundControls(true, false);
  }
}

function ensureStage2Timestamp(identity, timestamp) {
  if (!database || pendingStage2Timestamps.has(identity)) {
    return;
  }

  pendingStage2Timestamps.add(identity);
  const stage2TimeRef = window.firebaseDatabase.ref(database, "alert/stage2At");
  window.firebaseDatabase
    .runTransaction(
      stage2TimeRef,
      (currentValue) => isValidTimestamp(currentValue) ? currentValue : timestamp,
      { applyLocally: false }
    )
    .then(({ snapshot }) => {
      if (!isValidTimestamp(snapshot.val())) {
        throw new Error("Firebase did not save the stage 2 timestamp.");
      }
    })
    .catch((error) => {
      console.error("Could not save the stage 2 timestamp:", error);
      showScreenMessage("Stage 2 is active, but its timestamp could not be saved.");
    })
    .finally(() => {
      pendingStage2Timestamps.delete(identity);
    });
}

function applyAlertSnapshot(nextAlert) {
  const active = Number(nextAlert.active) === 1;
  const wasActive = Number(previousActiveAlert?.active) === 1;
  const sameAlert = wasActive &&
    alertIdentity(previousActiveAlert) === alertIdentity(nextAlert);

  if (!active) {
    const finishedAlert = wasActive ? { ...previousActiveAlert } : null;
    alertData = nextAlert;
    previousActiveAlert = null;
    observedEventTimes = {};
    fallbackAlertTimeKey = "";
    if (finishedAlert) {
      archiveFinishedAlert(finishedAlert);
    }
    return;
  }

  if (!sameAlert) {
    observedEventTimes = {};
  }

  const observedNow = new Date().toISOString();
  const response1Changed = !sameAlert ||
    previousActiveAlert.response1 !== nextAlert.response1;
  const response2Changed = !sameAlert ||
    previousActiveAlert.response2 !== nextAlert.response2;
  if (
    nextAlert.response1 &&
    nextAlert.response1 !== "none" &&
    !isValidTimestamp(nextAlert.response1At) &&
    (response1Changed || !observedEventTimes.response1At)
  ) {
    observedEventTimes.response1At = observedNow;
  }
  if (
    nextAlert.response2 &&
    nextAlert.response2 !== "none" &&
    !isValidTimestamp(nextAlert.response2At) &&
    (response2Changed || !observedEventTimes.response2At)
  ) {
    observedEventTimes.response2At = observedNow;
  }

  const stage2 = Number(nextAlert.stage) === 2;
  const stage2Changed = !sameAlert ||
    Number(previousActiveAlert.stage) !== 2;
  if (
    stage2 &&
    !isValidTimestamp(nextAlert.stage2At) &&
    (stage2Changed || !observedEventTimes.stage2At)
  ) {
    observedEventTimes.stage2At = observedNow;
  }

  alertData = {
    ...nextAlert,
    response1At: isValidTimestamp(nextAlert.response1At)
      ? nextAlert.response1At
      : observedEventTimes.response1At || "",
    response2At: isValidTimestamp(nextAlert.response2At)
      ? nextAlert.response2At
      : observedEventTimes.response2At || "",
    stage2At: isValidTimestamp(nextAlert.stage2At)
      ? nextAlert.stage2At
      : observedEventTimes.stage2At || ""
  };
  previousActiveAlert = { ...alertData };

  if (stage2 && !isValidTimestamp(nextAlert.stage2At)) {
    ensureStage2Timestamp(
      alertIdentity(nextAlert),
      observedEventTimes.stage2At
    );
  }
}

async function saveFinishedAlert(alert, archiveKey) {
  const historyRef = window.firebaseDatabase.ref(database, "history");
  const newHistoryEntryRef = window.firebaseDatabase.push(historyRef);
  const historyEntry = {
    ...alert,
    active: 0,
    archiveKey,
    finishedAt: new Date().toISOString()
  };

  const transaction = await window.firebaseDatabase.runTransaction(
    historyRef,
    (currentHistory) => {
      const entries =
        currentHistory && typeof currentHistory === "object"
          ? currentHistory
          : {};
      if (
        Object.values(entries).some(
          (entry) => entry && entry.archiveKey === archiveKey
        )
      ) {
        return;
      }
      return { ...entries, [newHistoryEntryRef.key]: historyEntry };
    },
    { applyLocally: false }
  );

  const savedEntries = transaction.snapshot.val() || {};
  if (
    !Object.values(savedEntries).some(
      (entry) => entry && entry.archiveKey === archiveKey
    )
  ) {
    throw new Error("Finished alert was not committed to /history.");
  }
}

function archiveFinishedAlert(alert) {
  if (!database || Number(alert?.active) !== 1) {
    return Promise.resolve(false);
  }

  const archiveKey = alertIdentity(alert);
  if (archivedAlertKeys.has(archiveKey)) {
    return Promise.resolve(true);
  }
  if (archivePromises.has(archiveKey)) {
    return archivePromises.get(archiveKey);
  }

  const operation = saveFinishedAlert(alert, archiveKey)
    .then(() => {
      archivedAlertKeys.add(archiveKey);
      return true;
    })
    .catch((error) => {
      console.error("Could not archive finished alert:", error);
      showScreenMessage("The finished alert could not be saved to /history.");
      return false;
    })
    .finally(() => {
      archivePromises.delete(archiveKey);
    });
  archivePromises.set(archiveKey, operation);
  return operation;
}

async function submitResponse(response) {
  if (!database || !isContactRole() || !hasActiveAlert()) {
    showScreenMessage("The alert is not available for a response right now.");
    return;
  }

  const field = responseFieldForRole();
  const buttons = [elements.comingButton, elements.cannotButton];
  buttons.forEach((button) => {
    button.disabled = true;
  });
  elements.responseStatus.textContent = "Sending your response…";

  try {
    await window.firebaseDatabase.update(window.firebaseDatabase.ref(database, "alert"), {
      [field]: response,
      [`${field}At`]: new Date().toISOString()
    });
    alarm.stop();
    elements.responseStatus.textContent =
      response === "coming" ? "You replied: I am coming." : "You replied: Cannot help.";
    showScreenMessage("Your response was sent.");
  } catch (error) {
    console.error("Could not send the contact response:", error);
    elements.responseStatus.textContent = "Could not send your response. Please try again.";
    buttons.forEach((button) => {
      button.disabled = false;
    });
  }
}

async function resetAlert() {
  if (!database) {
    showScreenMessage("Connect Firebase before resetting the alert.");
    return;
  }
  if (!window.confirm("Reset the alert and clear both contact responses?")) {
    return;
  }

  elements.resetAlert.disabled = true;
  showScreenMessage("Resetting alert…");
  const alertToArchive =
    Number(previousActiveAlert?.active) === 1
      ? { ...previousActiveAlert }
      : null;
  try {
    await window.firebaseDatabase.update(window.firebaseDatabase.ref(database, "alert"), {
      active: 0,
      stage: 1,
      dispatched: 0,
      response1: "none",
      response2: "none",
      response1At: null,
      response2At: null,
      stage2At: null
    });
    alarm.stop();
    const archived = alertToArchive
      ? await archiveFinishedAlert(alertToArchive)
      : true;
    showScreenMessage(
      archived
        ? "Alert reset."
        : "Alert reset, but history archiving failed."
    );
  } catch (error) {
    console.error("Could not reset the alert:", error);
    showScreenMessage("Could not reset the alert. Check the Firebase connection.");
  } finally {
    elements.resetAlert.disabled = false;
  }
}

async function dispatchPolice() {
  if (!database || isContactRole() || !hasActiveAlert() ||
      Number(alertData.stage) !== 2) {
    showScreenMessage("Police dispatch is available during a Stage 2 alert.");
    return;
  }
  if (Number(alertData.dispatched) === 1 || dispatchInProgress) {
    return;
  }

  dispatchInProgress = true;
  renderDispatchControls(true);
  elements.dispatchStatus.textContent = "Recording dispatch…";
  try {
    await window.firebaseDatabase.update(window.firebaseDatabase.ref(database, "alert"), {
      dispatched: 1
    });
    showScreenMessage("Police dispatch recorded.");
  } catch (error) {
    console.error("Could not record police dispatch:", error);
    showScreenMessage("Could not record dispatch. Check the Firebase connection.");
  } finally {
    dispatchInProgress = false;
    renderAlert();
  }
}

function maybeStartListener() {
  if (!database || databaseListenerStarted) {
    return;
  }

  databaseListenerStarted = true;
  setConnectionStatus("Listening for alerts", "connected");
  window.firebaseDatabase.onValue(
    window.firebaseDatabase.ref(database, "alert"),
    (snapshot) => {
      applyAlertSnapshot(snapshot.val() || {});
      renderAlert();
      setConnectionStatus("Live", "connected");
    },
    (error) => {
      console.error("Realtime Database listener failed:", error);
      setConnectionStatus("Database connection error", "error");
      showScreenMessage("Could not read live alert data. Check the database URL and rules.");
    }
  );
}

function hasFirebaseConfig(config) {
  return Boolean(
    config &&
      typeof config.apiKey === "string" &&
      config.apiKey &&
      typeof config.databaseURL === "string" &&
      config.databaseURL.startsWith("https://") &&
      typeof config.projectId === "string" &&
      config.projectId
  );
}

async function initializeFirebase() {
  try {
    const [configModule, appSdk, databaseSdk] = await Promise.all([
      import("./firebase-config.js"),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-database.js`)
    ]);

    if (!hasFirebaseConfig(configModule.firebaseConfig)) {
      throw new Error("The Firebase config is incomplete. Fill in firebase-config.js.");
    }

    const app = appSdk.initializeApp(configModule.firebaseConfig);
    database = databaseSdk.getDatabase(app);
    window.firebaseDatabase = databaseSdk;
    maybeStartListener();
    elements.setupNotice.hidden = true;
    setConnectionStatus("Listening for alerts", "connected");
  } catch (error) {
    console.error("Firebase could not be initialized:", error);
    showSetupError(
      "Copy firebase-config.example.js to firebase-config.js, fill in your Firebase web app settings, then reload this page."
    );
    setConnectionStatus("Firebase setup needed", "error");
  }
}

function initialRole() {
  const hashRole = window.location.hash.slice(1);
  if (isRole(hashRole)) {
    saveRole(hashRole);
    return hashRole;
  }
  return readSavedRole();
}

document.querySelectorAll("[data-role]").forEach((button) => {
  button.addEventListener("click", () => {
    const role = button.dataset.role;
    if (isRole(role)) {
      routeToRole(role);
    }
  });
});

elements.changeRole.addEventListener("click", clearRole);
homeLink.addEventListener("click", (event) => {
  event.preventDefault();
  clearRole();
});
elements.comingButton.addEventListener("click", () => submitResponse("coming"));
elements.cannotButton.addEventListener("click", () => submitResponse("cannot"));
elements.resetAlert.addEventListener("click", resetAlert);
elements.dispatchButton.addEventListener("click", dispatchPolice);
elements.enableSound.addEventListener("click", async () => {
  const started = await alarm.start();
  if (started) {
    elements.enableSound.hidden = true;
    elements.soundStatus.textContent = "Alarm sound is on while this alert is active.";
  } else {
    elements.soundStatus.textContent =
      "Sound could not start. Check your browser audio settings and try again.";
  }
});

window.addEventListener("hashchange", () => {
  const role = window.location.hash.slice(1);
  if (isRole(role)) {
    routeToRole(role, false);
  }
});

window.setInterval(renderCountdown, 1000);
const savedRole = initialRole();
if (savedRole) {
  routeToRole(savedRole, false);
}
initializeFirebase();
