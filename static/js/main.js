// Ponto de entrada do navegador: liga os eventos e decide a primeira tela.
// Os outros módulos só definem funções; nada roda antes deste arquivo.
import {accept, bindApi, fetchData} from './api.js';
import {state} from './estado.js';
import {bindImport} from './importacao.js';
import {authMessage, bindInterface} from './interface.js';
import {bindSecurity, loadPublicConfig, showRecovery} from './seguranca.js';
import {bindScreens, render} from './telas.js';
import {$} from './util.js';

// Carrega os dados e o e-mail da conta; sem sessão válida, fica no login.
async function enterApp() {
  try {
    const [data, account] = await Promise.all([
      fetchData(),
      fetch('/api/account').then(r => r.ok ? r.json() : null).catch(() => null),
    ]);
    accept(data);
    state.email = account?.email || '';
    $('login').hidden = true;
    $('app').hidden = false;
    render();
  } catch (error) {
    if (error.status !== 401) authMessage('Servidor indisponível. Tente novamente em instantes.', 'error');
  }
}

const now = new Date();
$('month').value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
bindInterface();
bindApi();
bindScreens();
bindImport();
bindSecurity(enterApp);
loadPublicConfig();

if (location.hash.startsWith('#reset=')) {
  const token = location.hash.slice(7);
  // Tira o token da barra de endereço e do histórico antes de qualquer outra coisa.
  history.replaceState(null, '', location.pathname);
  if (/^[A-Za-z0-9_-]{43}$/.test(token)) showRecovery(token);
  else {
    showRecovery();
    authMessage('Link inválido. Solicite outro.', 'error');
  }
  document.body.classList.remove('booting');
} else enterApp().finally(() => document.body.classList.remove('booting'));
