(() => {
  const modal = document.getElementById("modrinth-modal");
  const form = modal?.querySelector("[data-modrinth-form]");
  const progress = document.getElementById("progress-modal");
  if (!modal || !form || !progress) return;

  const openButton = document.querySelector("[data-modrinth-open]");
  const versionInput = form.querySelector('input[name="version_number"]');
  const errorBox = form.querySelector("[data-modrinth-error]");
  let source = null;

  const setDialogState = (open) => {
    if (open) document.body.classList.add("dialog-open");
    else if (!progress.open) document.body.classList.remove("dialog-open");
  };

  const openModal = () => {
    errorBox.hidden = true;
    errorBox.textContent = "";
    if (typeof modal.showModal === "function") {
      if (!modal.open) modal.showModal();
    } else modal.setAttribute("open", "");
    setDialogState(true);
    window.setTimeout(() => versionInput?.focus(), 30);
  };

  progress.addEventListener("cancel", (event) => event.preventDefault());

  const closeModal = () => {
    if (typeof modal.close === "function") {
      if (modal.open) modal.close();
    } else modal.removeAttribute("open");
    setDialogState(false);
  };

  openButton?.addEventListener("click", openModal);
  for (const button of modal.querySelectorAll("[data-modrinth-close]")) {
    button.addEventListener("click", closeModal);
  }
  modal.addEventListener("click", (event) => {
    if (event.target === modal) closeModal();
  });
  modal.addEventListener("close", () => setDialogState(false));

  const progressParts = () => ({
    body: progress.querySelector(".progress-body"),
    spinner: progress.querySelector(".progress-spinner"),
    check: progress.querySelector("#progress-check"),
    title: progress.querySelector("#progress-title"),
    kicker: progress.querySelector("#progress-kicker"),
    message: progress.querySelector("#progress-message"),
    steps: progress.querySelector("#progress-steps"),
    meter: progress.querySelector("#progress-meter"),
    meterFill: progress.querySelector("#progress-meter-fill"),
    error: progress.querySelector("#progress-error"),
    foot: progress.querySelector("#progress-foot"),
    continue: progress.querySelector("#progress-continue"),
  });

  const showProgress = () => {
    const ui = progressParts();
    ui.body?.classList.remove("is-done", "is-error");
    if (ui.spinner) ui.spinner.style.display = "";
    if (ui.check) ui.check.hidden = true;
    if (ui.title) ui.title.textContent = "Publishing to Modrinth";
    if (ui.kicker) ui.kicker.textContent = "Working";
    if (ui.message) ui.message.textContent = "Building the pack and uploading it. Keep this tab open.";
    if (ui.steps) ui.steps.replaceChildren();
    if (ui.meter) ui.meter.hidden = true;
    if (ui.meterFill) ui.meterFill.style.width = "0%";
    if (ui.error) { ui.error.hidden = true; ui.error.textContent = ""; }
    if (ui.foot) ui.foot.hidden = true;
    if (ui.continue) ui.continue.hidden = true;
    progress.setAttribute("aria-busy", "true");
    if (typeof progress.showModal === "function") {
      if (!progress.open) progress.showModal();
    } else progress.setAttribute("open", "");
    document.body.classList.add("dialog-open");
  };

  const addStep = (text) => {
    const steps = progress.querySelector("#progress-steps");
    if (!steps || !text) return;
    const last = steps.lastElementChild;
    if (last?.textContent === text) return;
    const item = document.createElement("li");
    item.textContent = text;
    item.classList.add("is-do", "is-log");
    steps.appendChild(item);
    while (steps.children.length > 30) steps.firstElementChild.remove();
    steps.scrollTop = steps.scrollHeight;
  };

  const finish = (message, url) => {
    const ui = progressParts();
    ui.body?.classList.remove("is-error");
    ui.body?.classList.add("is-done");
    if (ui.spinner) ui.spinner.style.display = "none";
    if (ui.check) ui.check.hidden = false;
    if (ui.kicker) ui.kicker.textContent = "Published";
    if (ui.title) ui.title.textContent = "Modrinth is updated";
    if (ui.message) ui.message.textContent = message || "The new version is live. Players will see it the next time they open the instance.";
    if (ui.meter) {
      ui.meter.hidden = false;
      if (ui.meterFill) ui.meterFill.style.width = "100%";
    }
    if (ui.error) { ui.error.hidden = true; ui.error.textContent = ""; }
    if (ui.foot) ui.foot.hidden = false;
    if (ui.continue) {
      ui.continue.hidden = false;
      ui.continue.href = url || location.href;
      ui.continue.textContent = "Open on Modrinth";
    }
    progress.setAttribute("aria-busy", "false");
  };

  const fail = (message) => {
    const ui = progressParts();
    ui.body?.classList.remove("is-done");
    ui.body?.classList.add("is-error");
    if (ui.spinner) ui.spinner.style.display = "none";
    if (ui.check) ui.check.hidden = true;
    if (ui.kicker) ui.kicker.textContent = "Failed";
    if (ui.title) ui.title.textContent = "Could not publish";
    if (ui.message) ui.message.textContent = "Nothing was published. Fix the problem and try again.";
    if (ui.error) {
      ui.error.hidden = false;
      ui.error.textContent = message || "The publish did not complete.";
    }
    if (ui.foot) ui.foot.hidden = false;
    if (ui.continue) {
      ui.continue.hidden = false;
      ui.continue.href = `${location.pathname}#modrinth`;
      ui.continue.textContent = "Back to the instance";
    }
    progress.setAttribute("aria-busy", "false");
  };

  const listen = (op) => {
    source?.close();
    source = new EventSource(`/api/progress/${op}`);
    source.addEventListener("progress", (event) => {
      let data = null;
      try { data = JSON.parse(event.data); } catch { return; }
      if (!data) return;
      if (data.percent != null) {
        const meter = progress.querySelector("#progress-meter");
        const fill = progress.querySelector("#progress-meter-fill");
        if (meter) meter.hidden = false;
        if (fill) fill.style.width = `${Math.max(0, Math.min(100, Number(data.percent) || 0))}%`;
      }
      if (data.message) addStep(data.message);
      if (data.stage === "done") {
        source?.close();
        source = null;
        finish(data.message, data.url);
      }
      if (data.stage === "error") {
        source?.close();
        source = null;
        fail(data.message);
      }
    });
    source.addEventListener("error", () => {
      // The publish keeps running server-side. Reconnect is automatic, and
      // the endpoint replays past events, so only surface a hint here.
      addStep("Connection interrupted. Reconnecting…");
    });
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const op = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    form.querySelector('input[name="progress_op"]').value = op;
    closeModal();
    showProgress();
    listen(op);

    try {
      const response = await fetch(form.action, {
        method: "POST",
        headers: { "X-Requested-With": "fetch", accept: "application/json" },
        body: new URLSearchParams(new FormData(form)),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.ok) {
        source?.close();
        source = null;
        fail(data?.error || `The server returned ${response.status}.`);
      }
    } catch (err) {
      source?.close();
      source = null;
      fail(err.message || "The request could not reach the server.");
    }
  });
})();
