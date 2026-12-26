// Acesso e conta: login, cadastro, recuperação de senha, saída, novo login
// quando a sessão expira e o painel "Segurança e dados" (2FA, exportação e
// exclusão da conta, conforme a LGPD).
import {hasUnsaved, save, whenSaved} from './api.js';
import {resetState, state} from './estado.js';
import {askConfirm, authMessage, busy, closeModal, modalCard, showSaveStatus, toast} from './interface.js';
import {$, download, esc} from './util.js';

let recoveryAvailable = false; // "Esqueci minha senha" só com envio de e-mail configurado
let resetToken = '';
let security = {};

const networkError = error => error instanceof TypeError ? 'Verifique a conexão e tente novamente.' : error.message;

async function postJSON(path, body) {
  return fetch('/api/' + path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
}

// ---- Tela de acesso ----------------------------------------------------------

function showMfaField(show) {
  const field = $('mfa-field'), input = field.querySelector('input');
  field.hidden = !show;
  input.disabled = !show;
  if (show) input.focus();
  else input.value = '';
}

function setRegistration(creating) {
  showMfaField(false);
  const form = $('loginform');
  const password = $('auth-password');
  const title = creating ? 'Criar conta' : 'Entrar';
  document.title = 'Finance DevCore - ' + title;
  $('auth-title').textContent = title;
  $('auth-help').textContent = creating
    ? 'Use um novo e-mail e uma senha de 15 a 128 caracteres. A conta começa sem lançamentos.'
    : 'Acesse sua conta para continuar.';
  $('register').textContent = creating ? 'Voltar ao login' : 'Criar conta';
  $('auth-submit').textContent = creating ? 'Confirmar cadastro' : 'Entrar';
  $('auth-submit').value = creating ? 'register' : 'login';
  form.action = '/api/' + $('auth-submit').value;
  $('recovery').hidden = creating || !recoveryAvailable;
  authMessage('');
  password.minLength = creating ? 15 : 6;
  password.autocomplete = creating ? 'new-password' : 'current-password';
  password.value = '';
  if (password.type === 'text') $('toggle-password').click();
  form.elements.email.focus();
}

export function showRecovery(token = '') {
  const recoveryForm = $('recover-form');
  resetToken = token;
  const resetting = Boolean(token);
  $('access').hidden = true;
  recoveryForm.hidden = false;
  recoveryForm.reset();
  recoveryForm.action = resetting ? '/api/reset-password' : '/api/forgot-password';
  $('recover-address').hidden = recoveryForm.elements.address.disabled = resetting;
  $('new-secret').hidden = $('new-secret').disabled = !resetting;
  $('auth-title').textContent = resetting ? 'Crie uma nova senha' : 'Recuperar acesso';
  document.title = 'Finance DevCore - ' + $('auth-title').textContent;
  $('auth-help').textContent = resetting
    ? 'Use de 15 a 128 caracteres. Ao salvar, todas as sessões da conta serão encerradas.'
    : 'Informe o e-mail da sua conta para receber um link válido por 15 minutos.';
  $('recover-submit').textContent = resetting ? 'Salvar nova senha' : 'Enviar link';
  authMessage('');
  recoveryForm.elements.address.value = $('loginform').elements.email.value;
  $('auth-password').value = '';
  (resetting ? recoveryForm.elements.replacement : recoveryForm.elements.address).focus();
}

function returnToLogin() {
  resetToken = '';
  $('recover-form').reset();
  $('recover-form').hidden = true;
  $('access').hidden = false;
  setRegistration(false);
}

async function submitRecovery(event) {
  event.preventDefault();
  const recoveryForm = $('recover-form');
  const {address, replacement, repeat} = recoveryForm.elements;
  const resetting = Boolean(resetToken);
  if (resetting && replacement.value !== repeat.value) {
    authMessage('As senhas precisam ser iguais.', 'error');
    repeat.focus();
    return;
  }
  const payload = resetting ? {token: resetToken, password: replacement.value} : {email: address.value.trim()};
  authMessage('');
  await busy(recoveryForm, async () => {
    try {
      const result = await postJSON(resetting ? 'reset-password' : 'forgot-password', payload);
      if (result.status === 429) throw Error('Muitas tentativas. Aguarde 15 minutos antes de tentar novamente.');
      if (result.status === 400) {
        showRecovery();
        throw Error('O link expirou ou já foi usado. Solicite outro.');
      }
      if (result.status === 422) throw Error(resetting ? 'Escolha outra senha forte de 15 a 128 caracteres.' : 'Confira o endereço de e-mail.');
      if (!result.ok) throw Error('Serviço indisponível. Tente novamente mais tarde ou contate o administrador.');
      if (!resetting) $('loginform').elements.email.value = payload.email;
      returnToLogin();
      authMessage(resetting ? 'Senha atualizada. Entre com sua nova senha.'
        : 'Se houver uma conta com esse e-mail, você receberá um link válido por 15 minutos. Confira também o spam.', 'success');
    } catch (error) {
      authMessage(networkError(error), 'error');
    }
  });
}

// Mensagem para cada resposta de login/cadastro. Devolve null quando deu certo.
function accessError(r, creating, mfaAsked) {
  if (r.status === 401 && !creating && r.headers.get('X-MFA-Required')) {
    return mfaAsked ? 'Código de verificação inválido ou já usado.' : 'Digite o código do aplicativo autenticador ou um código de recuperação.';
  }
  if (r.status === 401) return 'E-mail ou senha incorretos.';
  if (r.status === 422 && creating) return 'Confira o e-mail e use uma senha forte com pelo menos 15 caracteres.';
  if (r.status === 403 && creating) return 'O cadastro público está desativado.';
  if (r.status === 429) return 'Muitas tentativas. Aguarde e tente novamente.';
  if (!r.ok) return 'Não foi possível acessar. Verifique os dados e tente novamente.';
  return null;
}

async function submitAccess(e, enterApp) {
  e.preventDefault();
  const form = e.target, creating = $('auth-submit').value === 'register';
  const body = Object.fromEntries(new FormData(form));
  await busy(form.closest('#access'), async () => {
    try {
      const r = await postJSON(creating ? 'register' : 'login', body);
      if (r.status === 401 && r.headers.get('X-MFA-Required')) {
        const asked = !$('mfa-field').hidden;
        showMfaField(true);
        throw Error(accessError(r, creating, asked));
      }
      const problem = accessError(r, creating, false);
      if (problem) throw Error(problem);
      if (creating) {
        setRegistration(false);
        authMessage('Solicitação recebida. Digite a senha para entrar. Se o e-mail já estava cadastrado, a senha anterior continua válida.');
        $('auth-password').focus();
        return;
      }
      form.reset();
      showMfaField(false);
      authMessage('');
      await enterApp();
    } catch (err) {
      authMessage(networkError(err), 'error');
    }
  });
}

// ---- Sessão expirada: entrar de novo sem perder o que foi digitado ---------

export function openRelogin() {
  modalCard('SESSÃO', 'Entre novamente', `<p class="muted">Sua sessão expirou, mas as alterações desta aba foram mantidas. Entre de novo para enviá-las.</p>
    <form class="security-form" data-relogin>
      <label>E-mail<input name="email" type="email" autocomplete="email" value="${esc(state.email)}" ${state.email ? 'readonly' : ''} required></label>
      <label>Senha<input name="password" type="password" autocomplete="current-password" minlength="6" maxlength="128" required></label>
      <label data-relogin-code hidden>Código de verificação<input name="code" autocomplete="one-time-code" maxlength="20" placeholder="6 dígitos ou código de recuperação" disabled required></label>
      <button class="auth-primary">Entrar e reenviar</button>
    </form>`);
  $('modal').querySelector(state.email ? '[name="password"]' : '[name="email"]').focus();
}

async function submitRelogin(form) {
  const message = $('modal-message');
  await busy(form, async () => {
    try {
      const r = await postJSON('login', Object.fromEntries(new FormData(form)));
      if (r.status === 401 && r.headers.get('X-MFA-Required')) {
        const field = form.querySelector('[data-relogin-code]');
        const asked = !field.hidden;
        field.hidden = field.querySelector('input').disabled = false;
        field.querySelector('input').focus();
        throw Error(accessError(r, false, asked));
      }
      const problem = accessError(r, false, false);
      if (problem) throw Error(problem);
      // A mesma aba não pode mandar as alterações de uma conta para outra.
      const account = await fetch('/api/account').then(res => res.ok ? res.json() : null);
      if (!account || !state.email || account.email !== state.email) {
        await fetch('/api/logout', {method: 'POST'});
        throw Error('Entre com a mesma conta em que as alterações foram feitas.');
      }
      closeModal();
      toast('Sessão renovada. Reenviando suas alterações…');
      save();
    } catch (error) {
      message.textContent = networkError(error);
    }
  });
}

// ---- Saída ------------------------------------------------------------------

export function leaveApp(text) {
  closeModal();
  resetState();
  $('privacy').querySelector('span').textContent = 'Ocultar valores';
  $('privacy').setAttribute('aria-pressed', 'false');
  document.body.classList.remove('private');
  $('content').replaceChildren();
  $('app').hidden = true;
  document.title = 'Finance DevCore - Entrar';
  $('login').hidden = false;
  $('loginform').reset();
  showMfaField(false);
  showSaveStatus('');
  authMessage(text);
  $('loginform').elements.email.focus();
}

async function logout() {
  const button = $('logout');
  const restore = () => {
    button.disabled = false;
    $('app').inert = false;
    button.textContent = 'Sair da conta';
  };
  button.disabled = true;
  $('app').inert = true;
  button.textContent = 'Saindo…';
  try {
    await whenSaved();
  } catch {
    // a falha já aparece na faixa de salvamento
  }
  if (hasUnsaved()) {
    toast('Existem alterações não salvas. Resolva pelo aviso no topo do painel antes de sair.', 'error');
    return restore();
  }
  try {
    const response = await fetch('/api/logout', {method: 'POST'});
    if (!response.ok) throw Error();
    leaveApp('Sessão encerrada.');
  } catch {
    showSaveStatus('Não foi possível sair. Tente novamente.', {failed: true});
  } finally {
    restore();
  }
}

// ---- Segurança e dados: 2FA, exportação e exclusão (LGPD) ------------------

async function securityRequest(path, body) {
  const r = await postJSON(path, body);
  if (r.ok) return r.json();
  if (r.status === 403) throw Error('Senha incorreta.');
  if (r.status === 401 && r.headers.get('X-MFA-Required')) throw Error('Código de verificação inválido ou já usado.');
  if (r.status === 401) throw Error('Sua sessão expirou. Entre novamente.');
  if (r.status === 409) throw Error('A senha ou o estado da conta mudou em outra sessão. Abra esta tela de novo.');
  if (r.status === 422) throw Error('Código de verificação inválido.');
  if (r.status === 429) throw Error('Muitas tentativas. Aguarde e tente novamente.');
  if (r.status === 503) throw Error('Serviço temporariamente indisponível.');
  throw Error('Não foi possível concluir. Tente novamente.');
}

const securityCard = body => modalCard('CONTA', 'Segurança e dados', body, 'security-card');
const securityFail = error => $('modal-message').textContent = networkError(error);
const codeInput = (label = 'Código de verificação') =>
  `<label>${label}<input name="code" autocomplete="one-time-code" maxlength="20" required placeholder="6 dígitos ou código de recuperação"></label>`;
const passwordInput = '<label>Senha atual<input name="password" type="password" autocomplete="current-password" minlength="6" maxlength="128" required></label>';

async function openSecurity() {
  const button = $('account-security');
  button.setAttribute('aria-busy', 'true');
  try {
    const r = await fetch('/api/account');
    if (r.status === 401) return showSaveStatus('Sua sessão expirou por inatividade.', {failed: true, action: {label: 'Entrar novamente', run: openRelogin}});
    if (!r.ok) throw Error();
    security = await r.json();
  } catch {
    return showSaveStatus('Não foi possível abrir as configurações da conta.', {failed: true});
  } finally {
    button.removeAttribute('aria-busy');
  }
  const mfaAction = !security.mfa_available && !security.mfa_enabled
    ? '<p class="muted">A verificação em duas etapas ainda não foi configurada neste servidor.</p>'
    : `<button type="button" data-security="${security.mfa_enabled ? 'mfa-disable' : 'mfa-setup'}">${security.mfa_enabled ? 'Desativar' : 'Ativar'} verificação em duas etapas</button>`;
  securityCard(`<div class="modal-details">
      <div class="modal-row"><span>E-mail</span><strong>${esc(security.email)}</strong></div>
      <div class="modal-row"><span>Verificação em duas etapas</span><strong class="${security.mfa_enabled ? 'green' : 'pending'}">${security.mfa_enabled ? 'Ativa' : 'Desativada'}</strong></div>
    </div>
    <div class="security-actions">
      ${mfaAction}
      <button type="button" data-security="export">Exportar meus dados</button>
      <button type="button" class="danger" data-security="delete">Excluir minha conta</button>
    </div>`);
  $('modal').querySelector('[data-security]')?.focus();
}

function securityForm(action, intro, fields, submit, danger = false) {
  securityCard(`<p class="muted">${intro}</p><form class="security-form" data-security-form="${action}">${fields}<button class="${danger ? 'danger' : 'auth-primary'}">${submit}</button><button type="button" data-security="back">Voltar</button></form>`);
  $('modal').querySelector('input').focus();
}

async function exportData() {
  try {
    const r = await fetch('/api/export');
    if (!r.ok) throw Error(r.status === 401 ? 'Sua sessão expirou. Entre novamente.' : 'Não foi possível exportar os dados.');
    download(await r.blob(), 'finance-devcore-meus-dados.json');
    $('modal-message').textContent = 'Arquivo gerado. Guarde-o em local seguro: ele contém seus dados financeiros.';
  } catch (error) {
    securityFail(error);
  }
}

async function submitSecurity(form) {
  const action = form.dataset.securityForm, values = Object.fromEntries(new FormData(form));
  await busy(form, async () => {
    try {
      if (action === 'mfa-setup') {
        const setup = await securityRequest('mfa/setup', values);
        securityCard(`<p class="muted">Escaneie o QR code no aplicativo autenticador e digite o código de 6 dígitos que aparecer.</p>
          <div class="qr" role="img" aria-label="QR code para o aplicativo autenticador">${setup.qr}</div>
          <p class="muted">Sem câmera? Digite esta chave no aplicativo:</p><code class="secret-key">${esc(setup.secret)}</code>
          <form class="security-form" data-security-form="mfa-enable"><label>Código de 6 dígitos<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="\\d{6}" maxlength="6" required></label><button class="auth-primary">Ativar</button><button type="button" data-security="back">Cancelar</button></form>`);
        $('modal').querySelector('input').focus();
        return;
      }
      if (action === 'mfa-enable') {
        const {recovery_codes} = await securityRequest('mfa/enable', values);
        securityCard(`<p><strong>Verificação em duas etapas ativada.</strong></p>
          <p class="muted">Guarde estes códigos de recuperação em local seguro. Cada um funciona uma única vez, se você perder o celular. Eles não serão mostrados de novo.</p>
          <ul class="recovery-codes">${recovery_codes.map(code => `<li><code>${esc(code)}</code></li>`).join('')}</ul>
          <div class="security-actions"><button type="button" data-security="back">Já guardei os códigos</button></div>`);
        $('modal').querySelector('[data-security="back"]').focus();
        return;
      }
      if (action === 'mfa-disable') {
        await securityRequest('mfa/disable', values);
        await openSecurity();
        $('modal-message').textContent = 'Verificação em duas etapas desativada.';
        return;
      }
      if (action === 'delete') {
        if (!await askConfirm({
          title: 'Excluir conta definitivamente',
          text: 'Sua conta, todos os lançamentos e o histórico serão apagados. Essa ação não pode ser desfeita.',
          confirm: 'Excluir conta',
          danger: true
        })) return;
        await securityRequest('account/delete', values);
        leaveApp('Conta excluída. Seus dados foram apagados.');
      }
    } catch (error) {
      securityFail(error);
    }
  });
}

export function bindSecurity(enterApp) {
  $('register').addEventListener('click', () => setRegistration($('auth-submit').value === 'login'));
  $('recovery').addEventListener('click', () => showRecovery());
  $('back-login').addEventListener('click', returnToLogin);
  $('recover-form').addEventListener('submit', submitRecovery);
  $('loginform').addEventListener('submit', e => submitAccess(e, enterApp));
  $('logout').addEventListener('click', logout);
  $('account-security').addEventListener('click', openSecurity);
  $('toggle-password').addEventListener('click', () => {
    const p = $('auth-password'), show = p.type === 'password';
    p.type = show ? 'text' : 'password';
    $('toggle-password').setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
    $('toggle-password').setAttribute('aria-pressed', String(show));
  });
  for (const type of ['keydown', 'keyup']) {
    $('auth-password').addEventListener(type, e => $('caps-hint').hidden = !e.getModifierState?.('CapsLock'));
  }
  $('auth-password').addEventListener('blur', () => $('caps-hint').hidden = true);
  $('modal').addEventListener('click', e => {
    const button = e.target.closest('[data-security]');
    if (!button) return;
    const action = button.dataset.security;
    if (action === 'back') openSecurity();
    if (action === 'export') exportData();
    if (action === 'mfa-setup') securityForm('mfa-setup', 'Confirme sua senha para gerar o QR code do aplicativo autenticador (Google Authenticator, Microsoft Authenticator, 1Password e similares).', passwordInput, 'Continuar');
    if (action === 'mfa-disable') securityForm('mfa-disable', 'Confirme sua senha e um código para desativar a verificação em duas etapas.', passwordInput + codeInput(), 'Desativar');
    if (action === 'delete') securityForm('delete', 'A exclusão apaga definitivamente sua conta, todos os lançamentos e o histórico. Não é possível desfazer. Se quiser guardar uma cópia, exporte seus dados antes.', passwordInput + (security.mfa_enabled ? codeInput() : ''), 'Excluir conta definitivamente', true);
  });
  $('modal').addEventListener('submit', e => {
    const form = e.target;
    if (form.matches('[data-security-form]')) {
      e.preventDefault();
      submitSecurity(form);
    } else if (form.matches('[data-relogin]')) {
      e.preventDefault();
      submitRelogin(form);
    }
  });
}

// O cadastro e o "Esqueci minha senha" só aparecem se o servidor permitir.
export function loadPublicConfig() {
  fetch('/api/config')
    .then(response => response.ok ? response.json() : null)
    .then(config => {
      $('register').hidden = config?.registration_enabled !== true;
      recoveryAvailable = config?.password_recovery === true;
      $('recovery').hidden = !recoveryAvailable || $('auth-submit').value === 'register';
    })
    .catch(() => {});
}
