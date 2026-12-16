const monitorRoot = document.querySelector("#monitor-root");

try {
  const response = await fetch("./monitor-content.html");
  if (!response.ok) {
    throw new Error(`Could not load the monitor view (${response.status}).`);
  }
  monitorRoot.innerHTML = await response.text();
  await import("./app.js");
} catch (error) {
  console.error("Could not initialize the monitor page:", error);
  monitorRoot.textContent = "Could not load the monitor. Reload the page and try again.";
}
