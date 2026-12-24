const launchedFullscreen = matchMedia("(display-mode: fullscreen)").matches &&
  new URL(location.href).searchParams.get("app") === "1";
const installed = launchedFullscreen || matchMedia("(display-mode: standalone)").matches ||
  (navigator.vendor === "Apple Computer, Inc." && navigator.standalone === true);

if (installed) {
  document.getElementById("install-screen").hidden = true;
  document.getElementById("app-header").hidden = false;
  document.getElementById("app-main").hidden = false;
  import("./app.js").catch(error => {
    document.getElementById("status").textContent = "Could not open the reader. " + error.message;
  });
} else {
  let installPrompt;
  const installButton = document.getElementById("install");
  const installHelp = document.getElementById("install-help");

  function setInstallHelp(visible) {
    installHelp.hidden = !visible;
    installButton.setAttribute("aria-expanded", String(visible));
  }

  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    installPrompt = event;
    setInstallHelp(false);
  });

  installButton.onclick = async () => {
    if (!installPrompt) {
      setInstallHelp(installHelp.hidden);
      return;
    }
    const prompt = installPrompt;
    installPrompt = null;
    installButton.disabled = true;
    try {
      await prompt.prompt();
    } catch {
      setInstallHelp(true);
    } finally {
      installButton.disabled = false;
    }
  };

  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    document.getElementById("install-success").hidden = false;
    setInstallHelp(false);
  });
}

navigator.serviceWorker?.register("./sw.js").catch(error => {
  if (installed) document.getElementById("status").textContent = "Offline setup failed. " + error.message;
});
