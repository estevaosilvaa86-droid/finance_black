// Conversa com o servidor sobre os lançamentos: carregar, salvar em fila e
// recuperar o que não foi salvo quando a sessão expira (401) ou quando outra
// sessão gravou antes (412).
import {rebase, state} from './estado.js';
import {askConfirm, closeModal, modalCard, showSaveStatus, toast} from './interface.js';
import {openRelogin} from './seguranca.js';
import {render} from './telas.js';
import {$, download} from './util.js';

let queue = Promise.resolve();
let pending = 0;
const WARN_BYTES = 1_800_000; // o servidor recusa acima de 2.000.000

// Há algo que o servidor ainda não confirmou (em envio ou recusado)?
export const hasUnsaved = () => pending > 0 || JSON.stringify(state.db) !== state.saved.json;
export const whenSaved = () => queue;

// Lê a versão atual do servidor sem mexer na tela. Levanta erro com .status.
export async function fetchData() {
  const r = await fetch('/api/data');
  if (!r.ok) throw Object.assign(Error('Não foi possível carregar os dados.'), {status: r.status});
  return {data: await r.json(), version: r.headers.get('ETag')};
}

export function accept({data, version}) {
  state.db = data;
  // Texto gerado aqui, não o do servidor: 10.0 viraria 10 e pareceria alteração.
  state.saved = {json: JSON.stringify(data), version};
}

async function failure(r) {
  const error = Error('Não foi possível salvar as alterações.');
  error.status = r.status;
  if (r.status === 401) error.message = 'Sua sessão expirou. Suas alterações continuam nesta aba: entre de novo para enviá-las.';
  if (r.status === 412) error.message = 'Esta conta foi alterada em outra sessão. Suas alterações continuam nesta aba.';
  if (r.status === 413) error.message = 'Os dados passaram do limite de 2 MB por conta. Exporte e exclua lançamentos antigos para continuar salvando.';
  if (r.status === 422) {
    const detail = await r.json().then(body => body.detail, () => '');
    error.message = 'Não foi possível salvar: ' + (typeof detail === 'string' && detail ? detail : 'há dados inválidos.');
  }
  return error;
}

function actionFor(error) {
  if (error.status === 401) return {label: 'Entrar e reenviar', run: openRelogin};
  if (error.status === 412) return {label: 'Resolver conflito', run: openConflict};
  if (!error.status || error.status >= 500) return {label: 'Tentar salvar novamente', run: save};
  return null;
}

export function save() {
  const snapshot = JSON.stringify(state.db);
  pending++;
  showSaveStatus('Salvando alterações…', {saving: true});
  queue = queue.catch(() => {}).then(async () => {
    const r = await fetch('/api/data', {
      method: 'PUT',
      headers: {'Content-Type': 'application/json', 'If-Match': state.saved.version},
      body: snapshot
    });
    let version = r.headers.get('ETag');
    if (r.status === 412) {
      // A resposta de um envio anterior pode ter se perdido: se o servidor já tem
      // exatamente este conteúdo, não há conflito e reaplicar duplicaria registros.
      const current = await fetchData();
      if (JSON.stringify(current.data) !== snapshot) throw await failure(r);
      version = current.version;
    } else if (!r.ok) throw await failure(r);
    state.saved = {json: snapshot, version};
    const nearLimit = new Blob([snapshot]).size > WARN_BYTES;
    if (pending === 1) showSaveStatus('Alterações salvas.' + (nearLimit ? ' A conta está perto do limite de 2 MB: exporte e exclua lançamentos antigos.' : ''));
  }).catch(error => {
    if (error instanceof TypeError) error.message = 'Sem conexão com o servidor. Suas alterações continuam nesta aba.';
    if (pending === 1) {
      showSaveStatus(error.message, {failed: true, action: actionFor(error)});
      // Quem salvou com a página rolada não vê a faixa do topo.
      toast(error.message, 'error');
    }
    throw error;
  }).finally(() => {
    pending--;
  });
  queue.catch(() => {});
}

// Conflito: oferece reaplicar as alterações desta aba sobre a versão nova,
// baixá-las num arquivo ou descartá-las. Nada é sobrescrito sem escolha.
export function openConflict() {
  modalCard('CONFLITO', 'Alterações em outra sessão', `<p class="muted">Enquanto você editava, esta conta foi salva em outro lugar (outra aba, outro aparelho). Suas alterações não foram perdidas: você pode reaplicá-las sobre a versão atual. Se o mesmo registro foi editado de formas diferentes, as duas versões ficam na lista.</p>
    <div class="security-actions">
      <button type="button" class="auth-primary" data-conflict="rebase">Reaplicar minhas alterações</button>
      <button type="button" data-conflict="download">Baixar minhas alterações (JSON)</button>
      <button type="button" class="danger" data-conflict="discard">Descartar minhas alterações</button>
    </div>`);
  $('modal').querySelector('[data-conflict]').focus();
}

async function resolveConflict(choice) {
  if (choice === 'download') {
    download(new Blob([JSON.stringify(state.db, null, 2)], {type: 'application/json'}), 'finance-devcore-alteracoes-nao-salvas.json');
    $('modal-message').textContent = 'Arquivo baixado. Ele contém seus dados financeiros: guarde em local seguro.';
    return;
  }
  if (choice === 'discard' && !await askConfirm({
    title: 'Descartar alterações', text: 'As alterações desta aba que não foram salvas serão perdidas.', confirm: 'Descartar', danger: true
  })) return;
  let theirs;
  try {
    theirs = await fetchData();
  } catch (error) {
    $('modal-message').textContent = error.status === 401
      ? 'Sua sessão expirou. Feche esta janela e use "Entrar e reenviar".'
      : 'Não foi possível buscar a versão atual. Tente novamente.';
    return;
  }
  const mine = state.db, base = JSON.parse(state.saved.json);
  accept(theirs);
  state.editingIndex = null;
  if (choice === 'rebase') state.db = rebase(base, mine, theirs.data);
  closeModal();
  render();
  if (choice === 'rebase') save();
  else showSaveStatus('Versão atual carregada.');
  toast(choice === 'rebase' ? 'Alterações reaplicadas sobre a versão atual.' : 'Alterações descartadas.');
}

export function bindApi() {
  $('modal').addEventListener('click', e => {
    const button = e.target.closest('[data-conflict]');
    if (button) resolveConflict(button.dataset.conflict);
  });
  // Avisa antes de fechar a aba com alterações ainda não confirmadas.
  addEventListener('beforeunload', e => {
    if (hasUnsaved()) e.preventDefault();
  });
}
