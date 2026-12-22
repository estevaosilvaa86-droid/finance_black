// Peças visuais comuns: modal, avisos, confirmação, mensagens e animação.
import {$} from './util.js';

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

// Reinicia uma animação CSS baseada em classe no elemento.
export function replay(element, className, duration) {
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
  clearTimeout(element._motion);
  element._motion = setTimeout(() => element.classList.remove(className), duration);
}

let modalTimer, modalReturnFocus = null;
// Mostra o modal; a animação de entrada só toca quando ele estava fechado, não
// a cada troca de conteúdo (como nas etapas de Segurança e dados).
export function showModal() {
  const m = $('modal');
  clearTimeout(modalTimer);
  m.classList.remove('is-closing');
  if (m.hidden) {
    replay(m, 'is-opening', 500);
    if (!m.contains(document.activeElement)) modalReturnFocus = document.activeElement;
  }
  m.hidden = false;
}

export function closeModal() {
  const m = $('modal');
  if (!m || m.hidden) return;
  const finish = () => {
    m.hidden = true;
    m.classList.remove('is-closing');
    m.innerHTML = '';
  };
  // Devolve o foco a quem abriu o modal, se ele ainda existir na tela.
  const back = modalReturnFocus;
  modalReturnFocus = null;
  if (back?.isConnected && !$('app').hidden) back.focus({preventScroll: true});
  clearTimeout(modalTimer);
  if (reducedMotion.matches) return finish();
  m.classList.add('is-closing');
  modalTimer = setTimeout(finish, 170);
}

// Cartão de modal com título, corpo e botão Fechar. A mensagem fica numa região
// anunciada pelo leitor de tela.
export function modalCard(kicker, title, body, extraClass = '') {
  $('modal').innerHTML = `<div class="modal-card ${extraClass}"><div class="modal-head"><div><small>${kicker}</small><h3 id="modal-title">${title}</h3></div></div>${body}<p class="security-message" id="modal-message" role="alert" aria-live="polite"></p><button type="button" class="modal-close" data-modal-close>Fechar</button></div>`;
  delete $('modal').dataset.mod;
  showModal();
}

// Mensagem do cartão de acesso. kind: '' (informativa), 'success' ou 'error'.
export function authMessage(text, kind = '') {
  const box = $('message');
  box.classList.toggle('success', kind === 'success');
  box.classList.toggle('is-error', kind === 'error');
  box.textContent = text;
  if (kind === 'error' && !reducedMotion.matches) replay(box, 'shake', 400);
}

// Aviso discreto no canto da tela. kind: '' (informativo), 'success' ou 'error'.
// A classe final é montada aqui ("is-success", "is-error").
export function toast(text, kind = '', duration = 4200) {
  const item = document.createElement('div');
  item.className = 'toast' + (kind ? ' is-' + kind : '');
  item.textContent = text;
  $('toasts').append(item);
  setTimeout(() => {
    if (reducedMotion.matches) return item.remove();
    item.classList.add('is-leaving');
    setTimeout(() => item.remove(), 260);
  }, duration);
}

// Faixa de estado do salvamento, logo abaixo do cabeçalho. `action` mostra um
// botão com texto e ação próprios (tentar de novo, entrar, resolver conflito).
export function showSaveStatus(message, {failed = false, saving = false, action = null} = {}) {
  $('save-status').textContent = message;
  $('save-status').classList.toggle('is-error', failed);
  $('save-status').classList.toggle('is-saving', saving);
  const button = $('retry-save');
  button.hidden = !action;
  if (action) {
    button.textContent = action.label;
    button.onclick = action.run;
  }
}

// Confirmação no padrão visual do produto, no lugar do confirm() do navegador.
// Resolve true só quando a pessoa escolhe a ação; Esc e Cancelar resolvem false.
export function askConfirm({title, text, confirm = 'Confirmar', danger = false}) {
  const dialog = $('confirm');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = confirm;
  $('confirm-ok').classList.toggle('is-danger', danger);
  const opener = document.activeElement;
  dialog.returnValue = '';
  dialog.showModal();
  (danger ? $('confirm-cancel') : $('confirm-ok')).focus();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      if (opener?.isConnected) opener.focus({preventScroll: true});
      resolve(dialog.returnValue === 'confirm');
    }, {once: true});
  });
}

// Desativa os botões do formulário e marca o de envio como ocupado enquanto
// `task` roda; devolve o resultado da tarefa.
export async function busy(form, task) {
  const buttons = [...form.querySelectorAll('button')];
  const submit = form.querySelector('button:not([type=button])');
  buttons.forEach(b => b.disabled = true);
  submit?.classList.add('is-busy');
  submit?.setAttribute('aria-busy', 'true');
  try {
    return await task();
  } finally {
    buttons.forEach(b => b.disabled = false);
    submit?.classList.remove('is-busy');
    submit?.removeAttribute('aria-busy');
  }
}

export function bindInterface() {
  $('confirm').addEventListener('click', e => {
    if (e.target === $('confirm')) $('confirm').close('cancel');
  });
  // Mantém o Tab dentro do modal aberto.
  $('modal').addEventListener('keydown', e => {
    if (e.key !== 'Tab') return;
    const focusable = [...$('modal').querySelectorAll('button:not(:disabled),input:not(:disabled),select,a[href],[tabindex]:not([tabindex="-1"])')]
      .filter(el => el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
}
