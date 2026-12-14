/** A temporary, keyboard-accessible workspace opened from the header. */
export function openDialog(title, { onClose } = {}) {
  const previousFocus = document.activeElement;
  const dialog = document.createElement('dialog');
  dialog.className = 'draft-dialog';
  dialog.setAttribute('aria-label', title);
  const heading = document.createElement('h2');
  heading.textContent = title;
  const content = document.createElement('div');
  const error = document.createElement('p');
  error.className = 'dialog-error';
  error.setAttribute('role', 'alert');
  const actions = document.createElement('div');
  actions.className = 'dialog-actions';
  const closeButton = makeButton('닫기', () => dialog.close());
  actions.append(closeButton);
  dialog.append(heading, content, error, actions);
  dialog.addEventListener('close', () => {
    dialog.remove();
    const target = previousFocus?.isConnected ? previousFocus : document.getElementById('nextStep');
    if (target && !target.closest('[inert]')) {
      const menu = target.closest('details');
      (menu && !menu.open ? menu.querySelector('summary') : target).focus();
    }
    onClose?.();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  closeButton.focus();
  return { dialog, content, error, actions, close: () => dialog.close() };
}

export function makeButton(label, handler, className = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.className = className;
  let busy = false;
  button.addEventListener('click', async () => {
    if (busy || button.disabled) return;
    busy = true;
    const hadFocus = document.activeElement === button;
    const dialog = button.closest('dialog');
    const errorEl = dialog?.querySelector('.dialog-error');
    if (errorEl) errorEl.textContent = '';
    let disabledByWrapper = false;
    try {
      const pending = handler();
      if (pending && typeof pending.then === 'function') {
        if (!button.disabled) {
          button.disabled = true;
          disabledByWrapper = true;
        }
        await pending;
      }
    } catch (error) {
      const target = dialog?.querySelector('.dialog-error');
      if (target?.isConnected) target.textContent = error?.message || '작업을 완료하지 못했습니다.';
      else throw error;
    } finally {
      busy = false;
      if (disabledByWrapper && button.isConnected) {
        button.disabled = false;
        if (hadFocus && document.activeElement === document.body) button.focus();
      }
    }
  });
  return button;
}

export function paragraph(text, className = '') {
  const element = document.createElement('p');
  element.textContent = text;
  element.className = className;
  return element;
}

export function checkbox(label, checked = false) {
  const row = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  row.append(input, document.createTextNode(label));
  return { row, input };
}
