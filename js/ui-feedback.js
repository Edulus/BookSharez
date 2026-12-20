// ---------------------------------------------------------------------------
// Non-blocking toast notifications + accessible confirm/prompt modal helpers.
// Replaces native browser alert(), confirm(), and prompt() dialogs so mobile
// flows stay smooth and styled consistently with BookSharez.
// ---------------------------------------------------------------------------

function _ensureToastContainer() {
  let el = document.getElementById("toastContainer");
  if (el) return el;
  el = document.createElement("div");
  el.id = "toastContainer";
  el.className = "toast-container";
  el.setAttribute("aria-live", "polite");
  el.setAttribute("aria-atomic", "true");
  document.body.appendChild(el);
  return el;
}

export function showToast(message, type = "info", durationMs = 3500) {
  const container = _ensureToastContainer();
  const toast = document.createElement("div");
  toast.className = `ui-toast ui-toast-${type}`;
  toast.setAttribute("role", type === "error" ? "alert" : "status");
  toast.textContent = String(message ?? "");
  container.appendChild(toast);

  // Trigger transition on the next frame.
  requestAnimationFrame(() => toast.classList.add("is-visible"));

  const remove = () => {
    toast.classList.remove("is-visible");
    setTimeout(() => toast.remove(), 220);
  };
  toast.addEventListener("click", remove);
  if (durationMs > 0) setTimeout(remove, durationMs);
  return toast;
}

let _activeResolver = null;

function _ensureDialogModal() {
  let modal = document.getElementById("uiDialogModal");
  if (modal) return modal;

  modal = document.createElement("div");
  modal.id = "uiDialogModal";
  modal.className = "modal ui-dialog-modal";
  modal.style.display = "none";
  modal.innerHTML = `
    <div class="modal-content ui-dialog-content" role="dialog" aria-modal="true" aria-labelledby="uiDialogTitle">
      <div class="modal-header">
        <h3 id="uiDialogTitle"></h3>
        <button type="button" class="ui-dialog-close" aria-label="Close">&times;</button>
      </div>
      <div class="ui-dialog-body">
        <p id="uiDialogMessage" class="ui-dialog-message"></p>
        <input id="uiDialogInput" class="ui-dialog-input" style="display:none;" />
        <div class="ui-dialog-actions">
          <button type="button" id="uiDialogCancelBtn" class="btn btn-secondary ui-dialog-cancel"></button>
          <button type="button" id="uiDialogConfirmBtn" class="btn btn-primary"></button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  modal.addEventListener("click", (e) => {
    if (e.target === modal) _closeDialog(null);
  });
  modal.querySelector(".ui-dialog-close").addEventListener("click", () => _closeDialog(null));
  modal.querySelector("#uiDialogCancelBtn").addEventListener("click", () => _closeDialog(null));

  return modal;
}

function _closeDialog(result) {
  const modal = document.getElementById("uiDialogModal");
  if (modal) modal.style.display = "none";
  const resolve = _activeResolver;
  _activeResolver = null;
  document.removeEventListener("keydown", _handleKeydown);
  if (resolve) resolve(result);
}

function _handleKeydown(e) {
  if (e.key === "Escape") {
    e.preventDefault();
    _closeDialog(null);
  }
}

export function confirmAction(message, opts = {}) {
  const {
    title = "Please confirm",
    confirmText = "Confirm",
    cancelText = "Cancel",
    danger = false,
  } = opts;

  if (_activeResolver) _closeDialog(null);
  const modal = _ensureDialogModal();
  const titleEl = modal.querySelector("#uiDialogTitle");
  const msgEl = modal.querySelector("#uiDialogMessage");
  const inputEl = modal.querySelector("#uiDialogInput");
  const cancelBtn = modal.querySelector("#uiDialogCancelBtn");
  const confirmBtn = modal.querySelector("#uiDialogConfirmBtn");

  titleEl.textContent = title;
  msgEl.textContent = message;
  inputEl.style.display = "none";
  cancelBtn.textContent = cancelText;
  confirmBtn.textContent = confirmText;
  confirmBtn.className = danger ? "btn btn-danger" : "btn btn-primary";

  modal.style.display = "block";
  document.addEventListener("keydown", _handleKeydown);

  return new Promise((resolve) => {
    _activeResolver = (val) => resolve(val === true);
    confirmBtn.onclick = () => _closeDialog(true);
    confirmBtn.focus();
  });
}

export function promptValue(message, defaultValue = "", opts = {}) {
  const {
    title = "Enter value",
    confirmText = "Save",
    cancelText = "Cancel",
    inputType = "text",
    inputMode = "text",
    step,
  } = opts;

  if (_activeResolver) _closeDialog(null);
  const modal = _ensureDialogModal();
  const titleEl = modal.querySelector("#uiDialogTitle");
  const msgEl = modal.querySelector("#uiDialogMessage");
  const inputEl = modal.querySelector("#uiDialogInput");
  const cancelBtn = modal.querySelector("#uiDialogCancelBtn");
  const confirmBtn = modal.querySelector("#uiDialogConfirmBtn");

  titleEl.textContent = title;
  msgEl.textContent = message;
  inputEl.type = inputType;
  inputEl.setAttribute("inputmode", inputMode);
  if (step != null) inputEl.setAttribute("step", String(step));
  else inputEl.removeAttribute("step");
  inputEl.value = String(defaultValue ?? "");
  inputEl.style.display = "block";
  cancelBtn.textContent = cancelText;
  confirmBtn.textContent = confirmText;
  confirmBtn.className = "btn btn-primary";

  modal.style.display = "block";
  document.addEventListener("keydown", _handleKeydown);

  return new Promise((resolve) => {
    _activeResolver = (val) => resolve(typeof val === "string" ? val : null);
    const submit = () => _closeDialog(inputEl.value);
    confirmBtn.onclick = submit;
    inputEl.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    };
    inputEl.focus();
    inputEl.select();
  });
}
