/* Points the big button at the installer for the visitor's computer. Without this script, or
   when unsure, it stays on the 64-bit Windows installer and every file is listed below. */
(async () => {
  const button = document.getElementById("rel-pick");
  if (!button) return;

  const agent = navigator.userAgent;
  const phone = /Android|iPhone|iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
  if (phone) {
    document.getElementById("rel-lead").textContent =
      "Intalix Studio runs on Windows and Mac. Open this page on your computer to install it.";
    return;
  }

  let id = null;
  const arch = await navigator.userAgentData
    ?.getHighEntropyValues(["architecture"])
    .then((v) => v.architecture)
    .catch(() => null);
  if (/Windows/.test(agent)) id = arch === "arm" ? "win-arm64" : "win-x64";
  // Safari and Firefox do not say which processor a Mac has; most in use are Apple silicon.
  else if (/Macintosh/.test(agent)) id = arch === "x86" ? "mac-x64" : "mac-arm64";

  const file = id && document.querySelector(`[data-file="${id}"]`);
  if (!file) return;
  button.href = file.href;
  button.querySelector("span").textContent = `Download for ${file.dataset.label}`;
  document.getElementById("rel-pick-size").textContent = file.dataset.size;
})();
