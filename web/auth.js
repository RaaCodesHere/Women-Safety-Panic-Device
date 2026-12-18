const FIREBASE_VERSION = "10.12.2";
const APP_ROLES = ["user", "contact", "controlcenter", "admin"];
const ROLE_PAGES = {
  user: "user.html",
  contact: "contact.html",
  controlcenter: "control.html",
  admin: "admin.html"
};

let firebaseServicesPromise;

export function firebaseErrorMessage(error, operation) {
  const code = typeof error?.code === "string" ? error.code : "";
  const normalizedCode = code.toLowerCase();
  const errorMessage = error instanceof Error ? error.message.trim() : "";
  let explanation = errorMessage || "Check the Firebase connection and try again.";

  if (
    normalizedCode.includes("permission_denied") ||
    normalizedCode.includes("permission-denied")
  ) {
    explanation =
      "Firebase denied this request. Confirm you are signed in, the database URL is correct, and the published Realtime Database rules allow this operation.";
  } else if (normalizedCode.includes("unauthorized-domain")) {
    explanation =
      "This website's domain is not authorized. Add it under Firebase Authentication settings.";
  } else if (
    normalizedCode.includes("network") ||
    normalizedCode.includes("unavailable") ||
    normalizedCode.includes("disconnected") ||
    normalizedCode.includes("timeout")
  ) {
    explanation = "Firebase could not be reached. Check the internet connection and database URL.";
  }

  return `${operation}: ${explanation}${code ? ` (Firebase code: ${code})` : ""}`;
}

export async function getFirebaseServices() {
  if (!firebaseServicesPromise) {
    firebaseServicesPromise = (async () => {
      const [configModule, appSdk, authSdk, databaseSdk] = await Promise.all([
        import("./firebase-config.js"),
        import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-app.js`),
        import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-auth.js`),
        import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-database.js`)
      ]);
      const config = configModule.firebaseConfig;
      if (
        !config ||
        typeof config.apiKey !== "string" ||
        !config.apiKey ||
        typeof config.databaseURL !== "string" ||
        !config.databaseURL.startsWith("https://") ||
        typeof config.projectId !== "string" ||
        !config.projectId
      ) {
        throw new Error("The Firebase config is incomplete. Fill in firebase-config.js.");
      }

      const existingApp = appSdk.getApps().find((app) => app.name === "[DEFAULT]");
      const app = existingApp || appSdk.initializeApp(config);
      return {
        auth: authSdk.getAuth(app),
        authSdk,
        database: databaseSdk.getDatabase(app),
        databaseSdk
      };
    })();
  }
  return firebaseServicesPromise;
}

export function waitForAuthState(services) {
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    unsubscribe = services.authSdk.onAuthStateChanged(
      services.auth,
      (user) => {
        unsubscribe();
        resolve(user);
      },
      (error) => {
        unsubscribe();
        reject(error);
      }
    );
  });
}

export async function readUserProfile(services, user) {
  const snapshot = await services.databaseSdk.get(
    services.databaseSdk.ref(services.database, `users/${user.uid}`)
  );
  return snapshot.exists() ? snapshot.val() : null;
}

export async function getRequiredProfile(services) {
  const user = await waitForAuthState(services);
  if (!user) {
    window.location.replace("./login.html");
    return null;
  }

  const profile = await readUserProfile(services, user);
  if (!profile) {
    window.location.replace("./register.html?error=profile");
    return null;
  }
  if (!APP_ROLES.includes(profile.role)) {
    window.location.replace("./login.html?error=role");
    return null;
  }
  return { ...profile, uid: user.uid };
}

export function redirectToRolePage(role) {
  const page = ROLE_PAGES[role];
  if (!page) {
    throw new Error(`Unsupported account role: ${role}`);
  }
  window.location.replace(`./${page}`);
}

function showFormMessage(element, message) {
  element.textContent = message;
  element.hidden = !message;
}

function setFormBusy(form, busy) {
  const submitButton = form.querySelector('[type="submit"]');
  submitButton.disabled = busy;
}

function bindAuthForm() {
  const loginForm = document.querySelector("#login-form");
  const registerForm = document.querySelector("#register-form");
  const form = loginForm || registerForm;
  if (!form) {
    return;
  }

  const messageElement = document.querySelector("#form-message");
  const params = new URLSearchParams(window.location.search);
  if (params.get("error") === "profile") {
    showFormMessage(
      messageElement,
      "Your account has no user profile yet. Complete registration to continue."
    );
  } else if (params.get("error") === "role") {
    showFormMessage(messageElement, "Your account has an unsupported role. Contact an administrator.");
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    showFormMessage(messageElement, "");
    setFormBusy(form, true);

    try {
      const services = await getFirebaseServices();
      const email = form.elements.email.value.trim();
      const password = form.elements.password.value;

      if (loginForm) {
        const credential = await services.authSdk.signInWithEmailAndPassword(
          services.auth,
          email,
          password
        );
        const profile = await readUserProfile(services, credential.user);
        if (!profile || !APP_ROLES.includes(profile.role)) {
          throw new Error(
            "This account does not have a valid user profile. Contact an administrator."
          );
        }
        redirectToRolePage(profile.role);
        return;
      } else {
        const activeUser = services.auth.currentUser;
        const user =
          activeUser && activeUser.email === email
            ? activeUser
            : (
                await services.authSdk.createUserWithEmailAndPassword(
                  services.auth,
                  email,
                  password
                )
              ).user;
        const profile = {
          name: form.elements.name.value.trim(),
          email: (user.email || email).trim().toLowerCase(),
          phone: form.elements.phone.value.trim(),
          role: form.elements.role.value,
          deviceId: "",
          contact1Uid: "",
          contact2Uid: ""
        };
        await services.databaseSdk.set(
          services.databaseSdk.ref(services.database, `users/${user.uid}`),
          profile
        );
        redirectToRolePage(profile.role);
        return;
      }
    } catch (error) {
      console.error("Authentication request failed:", error);
      const message =
        error.code === "auth/invalid-credential"
          ? "Email or password is incorrect."
          : error.code === "auth/email-already-in-use"
            ? "An account already exists for this email."
            : error.code === "auth/weak-password"
              ? "Choose a password with at least 6 characters."
              : firebaseErrorMessage(error, "Authentication failed");
      showFormMessage(messageElement, message);
    } finally {
      setFormBusy(form, false);
    }
  });
}

async function initializeRolePage() {
  const pageRole = document.body.dataset.rolePage;
  if (!pageRole) {
    return;
  }

  try {
    const services = await getFirebaseServices();
    const profile = await getRequiredProfile(services);
    if (!profile) {
      return;
    }
    if (profile.role !== pageRole) {
      redirectToRolePage(profile.role);
      return;
    }

    const name = document.querySelector("#profile-name");
    const deviceId = document.querySelector("#profile-device-id");
    if (name) {
      name.textContent = profile.name || "Not provided";
    }
    if (deviceId) {
      deviceId.textContent = profile.deviceId || "Not provided";
    }
  } catch (error) {
    console.error("Could not load the account page:", error);
    const message = document.querySelector("#page-message");
    if (message) {
      message.textContent = firebaseErrorMessage(error, "Could not load your account");
    }
  }
}

async function initializeRoleRouter() {
  if (!document.body.hasAttribute("data-role-router")) {
    return;
  }

  try {
    const services = await getFirebaseServices();
    const profile = await getRequiredProfile(services);
    if (profile) {
      redirectToRolePage(profile.role);
    }
  } catch (error) {
    console.error("Could not route the signed-in user:", error);
    const message = document.querySelector("#page-message");
    if (message) {
      message.textContent = firebaseErrorMessage(error, "Could not load your account");
    }
  }
}

async function bindSignOut() {
  const signOutButton = document.querySelector("#sign-out");
  if (!signOutButton) {
    return;
  }

  signOutButton.addEventListener("click", async () => {
    signOutButton.disabled = true;
    try {
      const services = await getFirebaseServices();
      await services.authSdk.signOut(services.auth);
      window.location.replace("./login.html");
    } catch (error) {
      console.error("Could not sign out:", error);
      const message = document.querySelector("#screen-message, #page-message");
      if (message) {
        message.textContent = firebaseErrorMessage(error, "Could not sign out");
      }
      signOutButton.disabled = false;
    }
  });
}

bindAuthForm();
bindSignOut();
initializeRolePage();
initializeRoleRouter();
