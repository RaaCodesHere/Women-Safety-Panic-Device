import {
  firebaseErrorMessage,
  getFirebaseServices,
  getRequiredProfile,
  redirectToRolePage
} from "./auth.js";

const elements = {
  alertList: document.querySelector("#alert-list"),
  connectionStatus: document.querySelector("#connection-status"),
  enableSound: document.querySelector("#enable-sound"),
  roleScreen: document.querySelector("#role-screen"),
  roleTitle: document.querySelector("#role-title"),
  screenMessage: document.querySelector("#screen-message"),
  setupMessage: document.querySelector("#setup-message"),
  setupNotice: document.querySelector("#setup-notice"),
  signOut: document.querySelector("#sign-out"),
  soundStatus: document.querySelector("#sound-status"),
  waitingCopy: document.querySelector("#waiting-copy"),
  waitingPanel: document.querySelector("#waiting-panel"),
  waitingTitle: document.querySelector("#waiting-title")
};

let services = null;
let profile = null;
let database = null;
let monitorRole = "";
let metadataCache = new Map();
let alertSubscriptions = new Map();
let monitoredDevices = new Map();
let currentAlerts = new Map();
let previousAlerts = new Map();
let alertStartedAt = new Map();
let countdownTimer = null;
let controlCenterUpdate = 0;
let contactLinksUpdate = 0;
const archivePromises = new Map();

class LoopingAlarm {
  constructor() {
    this.context = null;
    this.carrier = null;
    this.siren = null;
    this.volume = null;
    this.requested = false;
  }

  async start() {
    this.requested = true;
    try {
      if (!this.context) {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) {
          throw new Error("Web Audio is not supported by this browser.");
        }
        this.context = new AudioContextClass();
      }
      await this.context.resume();
      if (!this.requested || this.carrier) {
        return Boolean(this.carrier);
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

function setConnectionStatus(message, state) {
  elements.connectionStatus.textContent = message;
  elements.connectionStatus.classList.toggle("is-connected", state === "connected");
  elements.connectionStatus.classList.toggle("is-error", state === "error");
}

function setScreenMessage(message, isError = false) {
  elements.screenMessage.textContent = message;
  elements.screenMessage.classList.toggle("is-error", isError);
}

function isActiveAlert(alert) {
  return Number(alert?.active) === 1;
}

function alertIdentity(alert) {
  return JSON.stringify([
    alert?.time || "",
    alert?.name || "",
    alert?.location || ""
  ]);
}

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) {
    element.className = className;
  }
  if (text !== undefined) {
    element.textContent = text;
  }
  return element;
}

function formatTime(value) {
  if (typeof value !== "string" || !value) {
    return "Not provided";
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString() : value;
}

function responseLabel(value) {
  if (value === "coming") {
    return "Coming";
  }
  if (value === "cannot") {
    return "Cannot help";
  }
  return "Awaiting response";
}

function targetResponseField(target) {
  if (target.contactSlot === "contact1Uid") {
    return "response1";
  }
  if (target.contactSlot === "contact2Uid") {
    return "response2";
  }
  return "";
}

function appendAlertDetails(card, deviceId, alert, target) {
  const ownerName = target.owner.name || "Unnamed user";
  card.append(makeElement("h2", "", ownerName));

  const details = makeElement("dl", "alert-card-details");
  const fields = [
    ["Phone", target.owner.phone || "Not provided"],
    ["Device", deviceId],
    ["Stage", Number(alert.stage) === 2 ? "Stage 2" : "Stage 1"],
    ["Time", formatTime(alert.time)],
    ["Location", alert.location || "Not provided"]
  ];
  for (const [label, value] of fields) {
    const row = makeElement("div", "alert-card-detail");
    row.append(makeElement("dt", "", label), makeElement("dd", "", value));
    details.append(row);
  }
  card.append(details);

  const responses = makeElement("p", "alert-card-responses",
    `Contact 1: ${responseLabel(alert.response1)} · Contact 2: ${responseLabel(alert.response2)}`);
  card.append(responses);
}

function appendActionButtons(card, deviceId, alert, target) {
  const actions = makeElement("div", "alert-card-actions");
  if (monitorRole === "contact") {
    const field = targetResponseField(target);
    const response = field ? alert[field] || "none" : "none";
    if (field && response === "none") {
      for (const [value, label] of [["coming", "I am coming"], ["cannot", "Cannot help"]]) {
        const button = makeElement(
          "button",
          `button ${value === "coming" ? "button-coming" : "button-cannot"}`,
          label
        );
        button.type = "button";
        button.addEventListener("click", () => submitResponse(deviceId, field, value, button));
        actions.append(button);
      }
    } else {
      actions.append(makeElement(
        "p",
        "alert-card-status",
        field ? `Your response: ${responseLabel(response)}.` : "You are not assigned to a response slot."
      ));
    }
  }

  if (monitorRole === "controlcenter" && Number(alert.stage) === 2) {
    if (Number(alert.dispatched) === 1) {
      actions.append(makeElement("p", "alert-card-status", "Police dispatch has been recorded."));
    } else {
      const dispatchButton = makeElement("button", "button button-dispatch", "Record dispatch");
      dispatchButton.type = "button";
      dispatchButton.addEventListener("click", () => dispatchPolice(deviceId, dispatchButton));
      actions.append(dispatchButton);
    }
  }

  if (monitorRole === "controlcenter") {
    const resetButton = makeElement("button", "button button-reset", "Reset alert");
    resetButton.type = "button";
    resetButton.addEventListener("click", () => resetAlert(deviceId, resetButton));
    actions.append(resetButton);
  }
  if (actions.childElementCount > 0) {
    card.append(actions);
  }
}

function updateSound() {
  const activeAlerts = Array.from(currentAlerts.entries())
    .filter(([, alert]) => isActiveAlert(alert));
  const shouldPlay = activeAlerts.some(([deviceId, alert]) => {
    if (monitorRole === "contact") {
      const target = monitoredDevices.get(deviceId);
      const field = target ? targetResponseField(target) : "";
      return Boolean(field) && (alert[field] || "none") === "none";
    }
    return Number(alert.stage) === 2;
  });

  if (!shouldPlay) {
    alarm.stop();
    elements.enableSound.hidden = true;
    elements.soundStatus.textContent = "Alarm sound is stopped.";
    document.body.classList.remove("alert-active");
    return;
  }
  document.body.classList.add("alert-active");
  if (alarm.isPlaying) {
    elements.enableSound.hidden = true;
    elements.soundStatus.textContent = "Alarm sound is on while an alert needs attention.";
    return;
  }
  elements.enableSound.hidden = false;
  elements.soundStatus.textContent = "Tap Enable alarm sound if your browser blocks automatic playback.";
  alarm.start().then((started) => {
    if (!started) {
      elements.enableSound.hidden = false;
      return;
    }
    elements.enableSound.hidden = true;
    elements.soundStatus.textContent = "Alarm sound is on while an alert needs attention.";
  });
}

function renderAlerts() {
  const entries = Array.from(currentAlerts.entries())
    .filter(([, alert]) => isActiveAlert(alert))
    .sort(([left], [right]) => left.localeCompare(right));
  elements.alertList.replaceChildren();
  elements.waitingPanel.hidden = entries.length > 0;
  if (entries.length === 0) {
    elements.waitingTitle.textContent = "Waiting for alerts";
    elements.waitingCopy.textContent = monitorRole === "contact"
      ? "No active alerts are available for the users linked to your account."
      : "No active alerts are currently available.";
  }

  for (const [deviceId, alert] of entries) {
    const target = monitoredDevices.get(deviceId);
    if (!target) {
      continue;
    }
    const card = makeElement(
      "article",
      `alert-card ${Number(alert.stage) === 2 ? "alert-card-stage2" : "alert-card-stage1"}`
    );
    appendAlertDetails(card, deviceId, alert, target);
    appendActionButtons(card, deviceId, alert, target);
    const countdown = makeElement("p", "alert-card-countdown");
    countdown.dataset.deviceId = deviceId;
    card.append(countdown);
    elements.alertList.append(card);
  }
  updateCountdowns();
  updateSound();
}

function updateCountdowns() {
  for (const element of elements.alertList.querySelectorAll(".alert-card-countdown")) {
    const alert = currentAlerts.get(element.dataset.deviceId);
    if (!isActiveAlert(alert)) {
      element.textContent = "";
    } else if (Number(alert.stage) === 2) {
      element.textContent = "Stage 2 escalation is active.";
    } else if (alert.response1 === "coming" || alert.response2 === "coming") {
      element.textContent = "A contact is coming; escalation is stopped.";
    } else {
      const timestamp = Date.parse(alert.time || "");
      const start = Number.isFinite(timestamp)
        ? timestamp
        : alertStartedAt.get(element.dataset.deviceId) || Date.now();
      const remaining = Math.max(0, Math.ceil((60_000 - (Date.now() - start)) / 1000));
      element.textContent = `Stage 2 in ${remaining}s if nobody is coming.`;
    }
  }
}

async function submitResponse(deviceId, field, value, button) {
  const alert = currentAlerts.get(deviceId);
  if (!isActiveAlert(alert)) {
    setScreenMessage("The alert is no longer active.", true);
    return;
  }
  button.disabled = true;
  setScreenMessage("Sending your response…");
  try {
    await services.databaseSdk.update(
      services.databaseSdk.ref(database, `alerts/${deviceId}/current`),
      {
        [field]: value,
        [`${field}At`]: new Date().toISOString()
      }
    );
    setScreenMessage("Your response was sent.");
  } catch (error) {
    console.error("Could not send the contact response:", error);
    setScreenMessage(
      firebaseErrorMessage(error, "Could not send your response"),
      true
    );
    button.disabled = false;
  }
}

async function dispatchPolice(deviceId, button) {
  button.disabled = true;
  try {
    await services.databaseSdk.update(
      services.databaseSdk.ref(database, `alerts/${deviceId}/current`),
      { dispatched: 1 }
    );
    setScreenMessage("Police dispatch recorded.");
  } catch (error) {
    console.error("Could not record police dispatch:", error);
    setScreenMessage(firebaseErrorMessage(error, "Could not record dispatch"), true);
    button.disabled = false;
  }
}

async function archiveFinishedAlert(deviceId, alert) {
  if (!isActiveAlert(alert)) {
    return;
  }
  const archiveKey = JSON.stringify([deviceId, alertIdentity(alert)]);
  if (archivePromises.has(archiveKey)) {
    return archivePromises.get(archiveKey);
  }
  const operation = (async () => {
    const historyRef = services.databaseSdk.ref(database, `history/${deviceId}`);
    const newEntryRef = services.databaseSdk.push(historyRef);
    const historyEntry = {
      ...alert,
      active: 0,
      archiveKey,
      finishedAt: new Date().toISOString()
    };
    const transaction = await services.databaseSdk.runTransaction(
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
    const savedEntries = transaction.snapshot.val() || {};
    if (!Object.values(savedEntries).some((entry) => entry?.archiveKey === archiveKey)) {
      throw new Error("Finished alert was not committed to its device history.");
    }
  })().catch((error) => {
    console.error("Could not archive finished alert:", error);
    setScreenMessage(
      firebaseErrorMessage(error, "Could not save the finished alert to device history"),
      true
    );
    throw error;
  }).finally(() => {
    archivePromises.delete(archiveKey);
  });
  archivePromises.set(archiveKey, operation);
  return operation;
}

async function resetAlert(deviceId, button) {
  const alert = currentAlerts.get(deviceId);
  if (!isActiveAlert(alert)) {
    return;
  }
  if (!window.confirm("Reset this alert and clear both contact responses?")) {
    return;
  }
  button.disabled = true;
  setScreenMessage("Resetting alert…");
  try {
    await archiveFinishedAlert(deviceId, alert);
    await services.databaseSdk.update(
      services.databaseSdk.ref(database, `alerts/${deviceId}/current`),
      {
        active: 0,
        stage: 1,
        dispatched: 0,
        response1: "none",
        response2: "none",
        response1At: null,
        response2At: null,
        stage2At: null
      }
    );
    setScreenMessage("Alert reset.");
  } catch (error) {
    console.error("Could not reset the alert:", error);
    setScreenMessage(firebaseErrorMessage(error, "Could not reset the alert"), true);
    button.disabled = false;
  }
}

function handleAlertSnapshot(deviceId, nextAlert) {
  const previous = previousAlerts.get(deviceId);
  if (isActiveAlert(previous) && !isActiveAlert(nextAlert)) {
    archiveFinishedAlert(deviceId, previous).catch(() => {});
  }
  if (isActiveAlert(nextAlert) &&
      (!isActiveAlert(previous) || alertIdentity(previous) !== alertIdentity(nextAlert))) {
    const recordedTime = Date.parse(nextAlert.time || "");
    alertStartedAt.set(deviceId, Number.isFinite(recordedTime) ? recordedTime : Date.now());
  }
  currentAlerts.set(deviceId, nextAlert || {});
  previousAlerts.set(deviceId, nextAlert || {});
  renderAlerts();
}

function syncDeviceSubscriptions(targets) {
  for (const [deviceId, unsubscribe] of alertSubscriptions) {
    if (!targets.has(deviceId)) {
      unsubscribe();
      alertSubscriptions.delete(deviceId);
      currentAlerts.delete(deviceId);
      previousAlerts.delete(deviceId);
      alertStartedAt.delete(deviceId);
    }
  }
  monitoredDevices = targets;
  for (const deviceId of targets.keys()) {
    if (alertSubscriptions.has(deviceId)) {
      continue;
    }
    const alertRef = services.databaseSdk.ref(database, `alerts/${deviceId}/current`);
    const unsubscribe = services.databaseSdk.onValue(
      alertRef,
      (snapshot) => handleAlertSnapshot(deviceId, snapshot.val() || {}),
      (error) => {
        console.error(`Alert listener failed for device ${deviceId}:`, error);
        setScreenMessage(`Could not read alerts for device ${deviceId}.`, true);
      }
    );
    alertSubscriptions.set(deviceId, unsubscribe);
  }
  renderAlerts();
}

async function loadTargetForUser(userUid) {
  const profileSnapshot = await services.databaseSdk.get(
    services.databaseSdk.ref(database, `users/${userUid}`)
  );
  if (!profileSnapshot.exists()) {
    return null;
  }
  const owner = profileSnapshot.val();
  if (typeof owner.deviceId !== "string" || !owner.deviceId) {
    return null;
  }
  return {
    owner,
    ownerUid: userUid,
    contactSlot: "",
    deviceId: owner.deviceId
  };
}

async function loadDeviceTarget(deviceId) {
  if (!metadataCache.has(deviceId)) {
    const request = (async () => {
      const unavailableOwner = {
        owner: { name: "Owner profile unavailable", phone: "Not provided" },
        ownerUid: "",
        contactSlot: "",
        deviceId
      };
      const deviceSnapshot = await services.databaseSdk.get(
        services.databaseSdk.ref(database, `devices/${deviceId}`)
      );
      if (!deviceSnapshot.exists()) {
        return unavailableOwner;
      }
      const device = deviceSnapshot.val();
      const ownerSnapshot = await services.databaseSdk.get(
        services.databaseSdk.ref(database, `users/${device.ownerUid}`)
      );
      if (!ownerSnapshot.exists()) {
        return unavailableOwner;
      }
      return {
        owner: ownerSnapshot.val(),
        ownerUid: device.ownerUid,
        contactSlot: "",
        deviceId
      };
    })();
    metadataCache.set(deviceId, request.catch((error) => {
      metadataCache.delete(deviceId);
      throw error;
    }));
  }
  return metadataCache.get(deviceId);
}

function listenToContactLinks() {
  const linksRef = services.databaseSdk.ref(database, `contactLinks/${profile.uid}`);
  services.databaseSdk.onValue(
    linksRef,
    async (snapshot) => {
      const updateId = ++contactLinksUpdate;
      try {
        const links = snapshot.val() || {};
        const entries = Object.entries(links).filter(([, linked]) => linked === true);
        const loaded = await Promise.all(entries.map(async ([userUid]) => {
          const target = await loadTargetForUser(userUid);
          if (target) {
            target.contactSlot = target.owner.contact1Uid === profile.uid
              ? "contact1Uid"
              : target.owner.contact2Uid === profile.uid
                ? "contact2Uid"
                : "";
          }
          return target;
        }));
        if (updateId !== contactLinksUpdate) {
          return;
        }
        const targets = new Map();
        for (const target of loaded) {
          if (target?.contactSlot) {
            targets.set(target.deviceId, target);
          }
        }
        syncDeviceSubscriptions(targets);
        setConnectionStatus("Live", "connected");
      } catch (error) {
        console.error("Could not load linked protected users:", error);
        setConnectionStatus("Database connection error", "error");
        setScreenMessage(
          firebaseErrorMessage(error, "Could not load your protected users"),
          true
        );
      }
    },
    (error) => {
      console.error("Could not read linked protected users:", error);
      setConnectionStatus("Database connection error", "error");
      setScreenMessage(
        firebaseErrorMessage(error, "Could not load your protected users"),
        true
      );
    }
  );
}

function listenToControlCenterAlerts() {
  services.databaseSdk.onValue(
    services.databaseSdk.ref(database, "alerts"),
    async (snapshot) => {
      const updateId = ++controlCenterUpdate;
      try {
        const alerts = snapshot.val() || {};
        const loaded = await Promise.all(Object.keys(alerts).map((deviceId) =>
          loadDeviceTarget(deviceId)
        ));
        if (updateId !== controlCenterUpdate) {
          return;
        }
        const targets = new Map();
        for (const target of loaded) {
          if (target) {
            targets.set(target.deviceId, target);
          }
        }
        syncDeviceSubscriptions(targets);
        setConnectionStatus("Live", "connected");
      } catch (error) {
        console.error("Could not load active-alert metadata:", error);
        setConnectionStatus("Database connection error", "error");
        setScreenMessage("Could not load device or user details for active alerts.", true);
      }
    },
    (error) => {
      console.error("Could not read alerts for the Control Center:", error);
      setConnectionStatus("Database connection error", "error");
      setScreenMessage(
        firebaseErrorMessage(error, "Could not read active alerts"),
        true
      );
    }
  );
}

async function initialize() {
  try {
    services = await getFirebaseServices();
    database = services.database;
    profile = await getRequiredProfile(services);
    if (!profile) {
      return;
    }
    monitorRole = document.body.dataset.monitorRole;
    const expectedRole = monitorRole === "contact" ? "contact" : "controlcenter";
    if (profile.role !== expectedRole) {
      redirectToRolePage(profile.role);
      return;
    }
    elements.roleScreen.hidden = false;
    elements.signOut.hidden = false;
    elements.roleTitle.textContent = monitorRole === "contact"
      ? "Contact Monitor"
      : "Control Center";
    elements.waitingCopy.textContent = monitorRole === "contact"
      ? "Loading the users linked to your contact account…"
      : "Listening for alerts from all registered devices…";
    setConnectionStatus("Listening for alerts", "connected");
    if (monitorRole === "contact") {
      listenToContactLinks();
    } else {
      listenToControlCenterAlerts();
    }
    countdownTimer = window.setInterval(updateCountdowns, 1000);
  } catch (error) {
    console.error("The monitor could not be initialized:", error);
    elements.setupMessage.textContent =
      firebaseErrorMessage(error, "Could not load the monitor");
    elements.setupNotice.hidden = false;
    setConnectionStatus("Monitor setup error", "error");
  }
}

elements.enableSound.addEventListener("click", async () => {
  const started = await alarm.start();
  if (started) {
    elements.enableSound.hidden = true;
    elements.soundStatus.textContent = "Alarm sound is on while an alert needs attention.";
  } else {
    elements.soundStatus.textContent = "Sound could not start. Check browser audio settings and try again.";
  }
});

initialize();
