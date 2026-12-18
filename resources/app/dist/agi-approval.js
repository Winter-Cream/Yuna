(() => {
  const NativeWebSocket = window.WebSocket;
  let socket = null;
  let plan = null;
  let requestId = null;
  let version = null;
  let executionState = "review";
  let progressText = "";
  let auditTrail = [];
  let overlay = null;

  window.WebSocket = new Proxy(NativeWebSocket, {
    construct(target, args) {
      const ws = Reflect.construct(target, args, target);
      socket = ws;
      ws.addEventListener("message", (event) => {
        if (typeof event.data !== "string") return;
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        handleMessage(message);
      });
      return ws;
    },
  });

  const send = (message) => {
    if (socket && socket.readyState === NativeWebSocket.OPEN) socket.send(JSON.stringify(message));
  };
  const safeText = (value) => String(value ?? "");

  function ensureStyles() {
    if (document.getElementById("yuna-agi-style")) return;
    const style = document.createElement("style");
    style.id = "yuna-agi-style";
    style.textContent = `
      #yuna-agi-overlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(3,5,15,.78);backdrop-filter:blur(12px);font:14px/1.5 Inter,system-ui,sans-serif;color:#edf4ff}
      #yuna-agi-dialog{width:min(760px,96vw);max-height:min(88vh,900px);overflow:auto;border:1px solid rgba(120,160,255,.28);border-radius:22px;background:linear-gradient(145deg,#11172a,#090d18);box-shadow:0 28px 100px rgba(0,0,0,.65);padding:24px}
      #yuna-agi-dialog h2{font-size:20px;margin:0 0 7px;color:#fff}#yuna-agi-dialog p{margin:6px 0;color:#bdc8df}
      .yuna-agi-kicker{color:#81d8ff!important;text-transform:uppercase;letter-spacing:.13em;font-size:10px;font-weight:700}
      .yuna-agi-step{margin-top:12px;padding:14px;border:1px solid rgba(255,255,255,.09);border-radius:14px;background:rgba(255,255,255,.035)}
      .yuna-agi-step-head{display:flex;gap:10px;align-items:center;justify-content:space-between}.yuna-agi-risk{font-size:10px;text-transform:uppercase;letter-spacing:.08em;border-radius:99px;padding:3px 8px;background:rgba(56,189,248,.14);color:#9be3ff}.yuna-agi-risk.high{background:rgba(244,63,94,.18);color:#ffb1c0}
      .yuna-agi-step details{margin-top:8px;color:#a9b7d3}.yuna-agi-step pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#080b13;padding:10px;border-radius:8px;max-height:180px;overflow:auto;color:#d4e1fa;font-size:11px}
      .yuna-agi-actions{display:flex;flex-wrap:wrap;gap:9px;margin-top:20px}.yuna-agi-actions button{border:1px solid rgba(255,255,255,.16);border-radius:10px;padding:9px 14px;background:#171f34;color:#edf4ff;font-weight:650;cursor:pointer}.yuna-agi-actions button.primary{background:linear-gradient(90deg,#6366f1,#0891b2);border:0}.yuna-agi-actions button.danger{color:#ffb7c5;border-color:rgba(244,63,94,.4)}.yuna-agi-actions button:disabled{opacity:.45;cursor:not-allowed}
      #yuna-agi-editor{box-sizing:border-box;width:100%;min-height:260px;margin-top:12px;padding:12px;border:1px solid rgba(255,255,255,.16);border-radius:10px;background:#080b13;color:#e5efff;font:12px/1.5 ui-monospace,monospace}
      #yuna-agi-status{margin-top:16px;padding:10px 12px;border-radius:10px;background:rgba(8,145,178,.12);color:#a9ecff;white-space:pre-wrap}
      .yuna-agi-muted{font-size:12px!important;color:#99a7c1!important}
    `;
    document.head.appendChild(style);
  }

  function makeOverlay() {
    ensureStyles();
    overlay?.remove();
    overlay = document.createElement("div");
    overlay.id = "yuna-agi-overlay";
    overlay.innerHTML = '<section id="yuna-agi-dialog" role="dialog" aria-modal="true" aria-labelledby="yuna-agi-title"><div class="yuna-agi-kicker">Yuna · plan review</div><h2 id="yuna-agi-title"></h2><p id="yuna-agi-summary"></p><div id="yuna-agi-body"></div><div id="yuna-agi-status" role="status" aria-live="polite"></div><div class="yuna-agi-actions" id="yuna-agi-actions"></div></section>';
    document.body.appendChild(overlay);
    return overlay;
  }

  function button(label, handler, kind = "") {
    const b = document.createElement("button"); b.type = "button"; b.textContent = label; if (kind) b.className = kind; b.addEventListener("click", handler); return b;
  }
  function setStatus(text) { const el = document.getElementById("yuna-agi-status"); if (el) el.textContent = text; }

  function showPlan() {
    makeOverlay();
    document.getElementById("yuna-agi-title").textContent = plan.steps.length ? (version > 1 ? "Review the revised plan" : "Yuna prepared this plan") : "Yuna needs a little more detail";
    document.getElementById("yuna-agi-summary").textContent = plan.summary;
    const body = document.getElementById("yuna-agi-body"); body.replaceChildren();
    const goal = document.createElement("p"); goal.textContent = "Goal: " + plan.goal; body.appendChild(goal);
    if (plan.steps.length) {
      plan.steps.forEach((step, index) => {
        const card = document.createElement("article"); card.className = "yuna-agi-step";
        const head = document.createElement("div"); head.className = "yuna-agi-step-head";
        const title = document.createElement("strong"); title.textContent = `Step ${index + 1} · ${step.tool}`;
        const risk = document.createElement("span"); risk.className = "yuna-agi-risk" + (step.risk === "high" ? " high" : ""); risk.textContent = step.risk + (step.risk === "high" ? " · extra confirmation" : "");
        head.append(title, risk); card.appendChild(head);
        const target = document.createElement("p"); target.textContent = "Target: " + step.target; card.appendChild(target);
        const outcome = document.createElement("p"); outcome.textContent = "Expected: " + step.intendedResult; card.appendChild(outcome);
        const details = document.createElement("details"); const summary = document.createElement("summary"); summary.textContent = "Show exact parameters"; const pre = document.createElement("pre"); pre.textContent = JSON.stringify(step.args, null, 2); details.append(summary, pre); card.appendChild(details);
        body.appendChild(card);
      });
      const toolNames = plan.steps.map((step) => step.tool);
      const needsNetwork = toolNames.some((name) => /^(openWebsite|searchWeb|searchYouTube|searchGoogle|searchGitHub|browser|desktopBrowser)/i.test(name));
      const readsSensitive = toolNames.some((name) => /^(readFile|getClipboard|copySelected|takeScreenshot|analyzeScreenshot|readScreen|searchFiles|listFiles)/.test(name));
      const permissionTitle = document.createElement("p"); permissionTitle.className = "yuna-agi-kicker"; permissionTitle.textContent = "Permissions and access"; body.appendChild(permissionTitle);
      const permissions = document.createElement("ul"); permissions.className = "yuna-agi-muted";
      const permissionItems = ["Uses Yuna’s existing desktop permissions; no administrator access is requested.", "The goal was sent to Gemini using the API key already configured in Yuna."];
      if (needsNetwork) permissionItems.push("This plan accesses external websites or services.");
      if (readsSensitive) permissionItems.push("This plan may read local files, clipboard content, or screen contents; review the listed targets.");
      permissionItems.forEach((text) => { const item = document.createElement("li"); item.textContent = text; permissions.appendChild(item); });
      body.appendChild(permissions);
    }
    const actions = document.getElementById("yuna-agi-actions"); actions.replaceChildren();
    if (plan.steps.length) {
      actions.appendChild(button("APPROVE PLAN", () => { executionState = "running"; auditTrail.push("Approved plan version " + version + "."); send({ type: "agi_approve", requestId, version }); setStatus("Approved. Yuna is starting the listed steps."); renderControls(); }, "primary"));
      actions.appendChild(button("EDIT PLAN", showEditor));
    }
    actions.appendChild(button("CANCEL", () => { send({ type: "agi_cancel", requestId }); executionState = "cancelled"; setStatus("Cancelled. No plan steps were run."); actions.replaceChildren(button("CLOSE", () => overlay?.remove())); }, "danger"));
    setStatus(version > 1 ? "The edited plan needs your approval. Previous approval does not carry over." : (plan.steps.length ? "No actions have been taken. Review each step before approving." : "No actions have been taken. Ask Yuna with more detail to create a plan."));
  }

  function showEditor() {
    const body = document.getElementById("yuna-agi-body"); body.replaceChildren();
    const hint = document.createElement("p"); hint.textContent = "Edit the plan JSON. Yuna will validate and show the complete revised plan; editing does not approve it."; body.appendChild(hint);
    const editor = document.createElement("textarea"); editor.id = "yuna-agi-editor"; editor.value = JSON.stringify(plan, null, 2); body.appendChild(editor);
    const actions = document.getElementById("yuna-agi-actions"); actions.replaceChildren();
    actions.appendChild(button("REVIEW UPDATED PLAN", () => {
      try { send({ type: "agi_edit", requestId, version, plan: JSON.parse(editor.value) }); setStatus("Checking the edited plan…"); }
      catch { setStatus("That isn’t valid JSON. Fix it before requesting review."); }
    }, "primary"));
    actions.appendChild(button("BACK TO PLAN", showPlan));
    actions.appendChild(button("CANCEL", () => { send({ type: "agi_cancel", requestId }); executionState = "cancelled"; setStatus("Cancelled. No plan steps were run."); actions.replaceChildren(button("CLOSE", () => overlay?.remove())); }, "danger"));
  }

  function renderControls() {
    const actions = document.getElementById("yuna-agi-actions"); if (!actions) return; actions.replaceChildren();
    if (executionState === "running") {
      actions.appendChild(button("PAUSE", () => { executionState = "paused"; send({ type: "agi_pause", requestId }); setStatus("Pause requested. An action already in progress may finish; no later step will start while paused."); renderControls(); }));
      actions.appendChild(button("STOP", () => { executionState = "stopping"; send({ type: "agi_stop", requestId }); setStatus("Stopping after the current action, if one is already running."); renderControls(); }, "danger"));
    } else if (executionState === "paused") {
      actions.appendChild(button("RESUME", () => { executionState = "running"; send({ type: "agi_resume", requestId }); setStatus("Resuming the approved plan."); renderControls(); }, "primary"));
      actions.appendChild(button("STOP", () => { executionState = "stopping"; send({ type: "agi_stop", requestId }); setStatus("Stopping safely."); renderControls(); }, "danger"));
    }
  }

  function confirmHighImpact(message) {
    const step = message.step;
    makeOverlay();
    document.getElementById("yuna-agi-title").textContent = "Confirm this high impact step";
    document.getElementById("yuna-agi-summary").textContent = "This action needs a separate confirmation, even though the plan was approved.";
    const body = document.getElementById("yuna-agi-body"); body.replaceChildren();
    const detail = document.createElement("article"); detail.className = "yuna-agi-step";
    const name = document.createElement("strong"); name.textContent = `Step ${message.index + 1} · ${step.tool}`;
    const target = document.createElement("p"); target.textContent = "Target: " + step.target;
    const outcome = document.createElement("p"); outcome.textContent = "Expected: " + step.intendedResult;
    const warning = document.createElement("p"); warning.className = "yuna-agi-risk high"; warning.textContent = "Review carefully. This action may be destructive or difficult to undo.";
    detail.append(name, target, outcome, warning); body.appendChild(detail);
    const actions = document.getElementById("yuna-agi-actions"); actions.replaceChildren();
    actions.appendChild(button("CONFIRM THIS STEP", () => {
      send({ type: "agi_confirm_step", requestId, index: message.index, confirmed: true });
      executionState = "running";
      document.getElementById("yuna-agi-title").textContent = "Working through the approved plan";
      document.getElementById("yuna-agi-summary").textContent = plan?.summary || "Yuna is carrying out the approved steps.";
      body.replaceChildren();
      const progress = document.createElement("p"); progress.textContent = `Confirmed step ${message.index + 1} of ${message.total}. An in-progress action may finish before Stop takes effect.`; body.appendChild(progress);
      const approvedSteps = document.createElement("ol");
      (plan?.steps || []).forEach((approved, i) => { const item = document.createElement("li"); item.textContent = `${i + 1}. ${approved.tool} — ${approved.target}`; approvedSteps.appendChild(item); });
      body.appendChild(approvedSteps);
      setStatus("Confirmed. Running this step."); renderControls();
    }, "primary"));
    actions.appendChild(button("STOP PLAN", () => { send({ type: "agi_confirm_step", requestId, index: message.index, confirmed: false }); send({ type: "agi_stop", requestId }); executionState = "stopping"; setStatus("Stopping. This step will not run."); }, "danger"));
  }

  function handleMessage(message) {
    if (message.type === "agi_plan") { requestId = message.requestId; version = message.version; plan = message.plan; executionState = "review"; progressText = ""; auditTrail = []; showPlan(); }
    else if (message.type === "agi_confirm_step") confirmHighImpact(message);
    else if (message.type === "agi_progress") {
      progressText = `Step ${message.index + 1} / ${message.total}: ${message.step?.tool || "action"} — ${message.state}${message.error ? " · " + message.error : ""}`;
      if (message.state === "running") auditTrail.push(`Started step ${message.index + 1}: ${message.step?.tool || "action"}.`);
      if (message.state === "completed") auditTrail.push(`Step ${message.index + 1} completed: ${message.step?.tool || "action"}.`);
      if (message.state === "failed") auditTrail.push(`Step ${message.index + 1} failed: ${message.error || "Unknown error"}.`);
      setStatus(progressText + (message.state === "running" ? "\nAn in-progress action may finish before Stop takes effect." : "") + (auditTrail.length ? "\n\nAudit trail\n" + auditTrail.join("\n") : ""));
    }
    else if (message.type === "agi_status") {
      if (message.status === "running") { executionState = "running"; setStatus(`Running approved plan · ${message.total} steps.\n${progressText}`); renderControls(); }
      else if (message.status === "paused") { executionState = "paused"; setStatus("Paused. Yuna will wait until you resume or stop."); renderControls(); }
      else if (message.status === "stopping") { executionState = "stopping"; }
      else { executionState = message.status; setStatus(`${safeText(message.message || message.status)}\nCompleted: ${message.completed || 0} / ${message.total || 0}. Results are based on tool responses; verify important outcomes.\n\nAudit trail\n${auditTrail.join("\n")}`); document.getElementById("yuna-agi-actions")?.replaceChildren(button("CLOSE", () => overlay?.remove())); }
    }
    else if (message.type === "agi_error") {
      const error = safeText(message.error);
      setStatus("Plan error: " + error);
      if (/expired|no longer current|changed/i.test(error)) {
        executionState = "expired";
        document.getElementById("yuna-agi-actions")?.replaceChildren(button("CLOSE", () => overlay?.remove()));
      }
    }
  }
})();
