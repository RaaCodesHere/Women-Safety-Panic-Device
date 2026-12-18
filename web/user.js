import {
  getFirebaseServices,
  firebaseErrorMessage,
  getRequiredProfile,
  readUserProfile,
  redirectToRolePage
} from "./auth.js";

const elements = {
  contact1Current: document.querySelector("#contact1-current"),
  contact2Current: document.querySelector("#contact2-current"),
  contact1Message: document.querySelector("#contact1-message"),
  contact2Message: document.querySelector("#contact2-message"),
  deviceForm: document.querySelector("#device-form"),
  deviceId: document.querySelector("#device-id"),
  deviceMessage: document.querySelector("#device-message"),
  email: document.querySelector("#profile-email"),
  name: document.querySelector("#profile-name"),
  pageMessage: document.querySelector("#page-message"),
  phone: document.querySelector("#profile-phone")
};

let services = null;
let profile = null;

function showMessage(element, message, isError = false) {
  element.textContent = message;
  element.classList.toggle("is-error", isError);
}

function contactElements(slot) {
  return slot === "contact1Uid"
    ? { current: elements.contact1Current, message: elements.contact1Message }
    : { current: elements.contact2Current, message: elements.contact2Message };
}

async function showContact(slot) {
  const { current } = contactElements(slot);
  const contactUid = profile[slot];
  if (!contactUid) {
    current.textContent = "No contact linked.";
    return;
  }

  const contact = await readUserProfile(services, { uid: contactUid });
  if (!contact || contact.role !== "contact") {
    current.textContent = "Linked contact profile unavailable.";
    return;
  }
  current.textContent = `${contact.name || "Unnamed contact"} · ${contact.email || "No email"}`;
  const form = document.querySelector(`#${slot === "contact1Uid" ? "contact1" : "contact2"}-form`);
  form.elements.email.value = contact.email || "";
}

async function saveDevice(event) {
  event.preventDefault();
  showMessage(elements.deviceMessage, "");
  const deviceId = elements.deviceId.value.trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(deviceId)) {
    showMessage(
      elements.deviceMessage,
      "Use 1–64 letters, numbers, hyphens, or underscores for the device ID.",
      true
    );
    return;
  }
  if (profile.deviceId && profile.deviceId !== deviceId) {
    showMessage(
      elements.deviceMessage,
      "A device is already registered. Changing device IDs is not available yet.",
      true
    );
    return;
  }

  const submitButton = elements.deviceForm.querySelector('[type="submit"]');
  submitButton.disabled = true;
  try {
    const databaseSdk = services.databaseSdk;
    const deviceRef = databaseSdk.ref(services.database, `devices/${deviceId}`);
    const existingDevice = await databaseSdk.get(deviceRef);
    if (
      existingDevice.exists() &&
      existingDevice.val().ownerUid !== profile.uid
    ) {
      throw new Error("That device ID is already registered to another user.");
    }

    await databaseSdk.update(databaseSdk.ref(services.database), {
      [`users/${profile.uid}/deviceId`]: deviceId,
      [`devices/${deviceId}/ownerUid`]: profile.uid,
      [`devices/${deviceId}/status`]: "offline"
    });
    profile.deviceId = deviceId;
    elements.deviceId.value = deviceId;
    showMessage(elements.deviceMessage, "Device registered and marked offline.");
  } catch (error) {
    console.error("Could not register the device:", error);
    showMessage(
      elements.deviceMessage,
      firebaseErrorMessage(error, "Could not register the device"),
      true
    );
  } finally {
    submitButton.disabled = false;
  }
}

async function saveContact(slot, email) {
  const { message } = contactElements(slot);
  showMessage(message, "");
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) {
    showMessage(message, "Enter the contact's email address.", true);
    return;
  }

  const databaseSdk = services.databaseSdk;
  const usersQuery = databaseSdk.query(
    databaseSdk.ref(services.database, "users"),
    databaseSdk.orderByChild("email"),
    databaseSdk.equalTo(normalizedEmail),
    databaseSdk.limitToFirst(1)
  );
  const snapshot = await databaseSdk.get(usersQuery);
  const matches = snapshot.val();
  if (!matches) {
    showMessage(message, "No account was found with that email.", true);
    return;
  }

  const [contactUid, contact] = Object.entries(matches)[0];
  if (contact.role !== "contact") {
    showMessage(message, "That email belongs to an account that is not a contact.", true);
    return;
  }
  const otherSlot = slot === "contact1Uid" ? "contact2Uid" : "contact1Uid";
  if (profile[otherSlot] === contactUid) {
    showMessage(message, "Choose a different contact for each slot.", true);
    return;
  }

  const oldContactUid = profile[slot];
  const updates = {
    [`users/${profile.uid}/${slot}`]: contactUid,
    [`contactLinks/${contactUid}/${profile.uid}`]: true
  };
  if (
    oldContactUid &&
    oldContactUid !== contactUid &&
    profile[otherSlot] !== oldContactUid
  ) {
    updates[`contactLinks/${oldContactUid}/${profile.uid}`] = null;
  }

  const submitButton = document
    .querySelector(`#${slot === "contact1Uid" ? "contact1" : "contact2"}-form`)
    .querySelector('[type="submit"]');
  submitButton.disabled = true;
  try {
    await databaseSdk.update(databaseSdk.ref(services.database), updates);
    profile[slot] = contactUid;
    await showContact(slot);
    showMessage(message, "Trusted contact saved.");
  } catch (error) {
    console.error("Could not save the trusted contact:", error);
    showMessage(
      message,
      firebaseErrorMessage(error, "Could not save the trusted contact"),
      true
    );
  } finally {
    submitButton.disabled = false;
  }
}

async function removeContact(slot) {
  const { message } = contactElements(slot);
  showMessage(message, "");
  const oldContactUid = profile[slot];
  if (!oldContactUid) {
    showMessage(message, "There is no contact to remove.", true);
    return;
  }

  try {
    await services.databaseSdk.update(services.databaseSdk.ref(services.database), {
      [`users/${profile.uid}/${slot}`]: null,
      [`contactLinks/${oldContactUid}/${profile.uid}`]:
        profile[slot === "contact1Uid" ? "contact2Uid" : "contact1Uid"] === oldContactUid
          ? true
          : null
    });
    profile[slot] = null;
    await showContact(slot);
    showMessage(message, "Trusted contact removed.");
  } catch (error) {
    console.error("Could not remove the trusted contact:", error);
    showMessage(
      message,
      firebaseErrorMessage(error, "Could not remove the trusted contact"),
      true
    );
  }
}

async function initialize() {
  try {
    services = await getFirebaseServices();
    profile = await getRequiredProfile(services);
    if (!profile) {
      return;
    }
    if (profile.role !== "user") {
      redirectToRolePage(profile.role);
      return;
    }

    elements.name.textContent = profile.name || "Not provided";
    elements.email.textContent = profile.email || "Not provided";
    elements.phone.textContent = profile.phone || "Not provided";
    elements.deviceId.value = profile.deviceId || "";
    await showContact("contact1Uid");
    await showContact("contact2Uid");
  } catch (error) {
    console.error("Could not load the user dashboard:", error);
    showMessage(
      elements.pageMessage,
      firebaseErrorMessage(error, "Could not load your profile"),
      true
    );
  }
}

elements.deviceForm.addEventListener("submit", saveDevice);
document.querySelectorAll("[data-contact-slot]").forEach((form) => {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const slot = form.dataset.contactSlot;
    const submitButton = form.querySelector('[type="submit"]');
    submitButton.disabled = true;
    try {
      await saveContact(slot, form.elements.email.value);
    } catch (error) {
      console.error("Could not search for the contact:", error);
      const { message } = contactElements(slot);
      showMessage(
        message,
        firebaseErrorMessage(error, "Could not search for the contact"),
        true
      );
    } finally {
      submitButton.disabled = false;
    }
  });
});
document.querySelectorAll("[data-remove-contact]").forEach((button) => {
  button.addEventListener("click", () => removeContact(button.dataset.removeContact));
});

initialize();
