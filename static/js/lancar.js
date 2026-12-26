// Janelas de lançamento rápido e de aporte em metas.
import {save} from './api.js';
import {canonicalCategory, categoryList, rows, state} from './estado.js';
import {closeModal, modalCard, toast} from './interface.js';
import {render} from './telas.js';
import {$, MAX_AMOUNT, avatar, cents, esc, fold, today} from './util.js';

const amountInput = '<input name="Valor" class="amount" type="number" inputmode="decimal" min="0.01" max="' + MAX_AMOUNT + '" step="0.01" placeholder="0,00" required>';

// As categorias mais usadas nesse tipo de lançamento, completadas com as padrão.
function favoriteCategories(type) {
  const uses = new Map();
  for (const x of rows('Movimentações').filter(x => x.Tipo === type)) uses.set(fold(x.Categoria), (uses.get(fold(x.Categoria)) || 0) + 1);
  const usual = type === 'Receita' ? ['Salário', 'Serviços', 'Transferências', 'Outros'] : ['Alimentação', 'Transporte', 'Moradia', 'Saúde', 'Lazer', 'Compras'];
  const names = categoryList().filter(c => uses.has(fold(c))).sort((a, b) => uses.get(fold(b)) - uses.get(fold(a)));
  return [...new Set([...names, ...usual])].slice(0, 6);
}

function chips(type) {
  return favoriteCategories(type).map(c => `<button type="button" class="chip" data-chip="${esc(c)}" aria-pressed="false">${avatar(c, type === 'Receita')}${esc(c)}</button>`).join('');
}

export function openQuickEntry(type = 'Despesa') {
  modalCard('Lançamento rápido', 'Quanto foi?', `<form id="quick-form" class="quick-form">
    <div class="segmented" role="group" aria-label="Tipo de lançamento">${['Despesa', 'Receita'].map(x => `<button type="button" data-type="${x}" aria-pressed="${x === type}">${x}</button>`).join('')}</div>
    <label class="big-amount"><span>Valor em reais</span>${amountInput}</label>
    <label>Categoria<input name="Categoria" list="quick-categories" autocomplete="off" maxlength="500" pattern=".*\\S.*" title="Escolha ou digite uma categoria." required></label>
    <datalist id="quick-categories">${categoryList().map(c => `<option value="${esc(c)}">`).join('')}</datalist>
    <div class="chips" id="quick-chips">${chips(type)}</div>
    <div class="form-pair"><label>Descrição<input name="Descrição" maxlength="500" placeholder="Opcional" autocomplete="off"></label>
    <label>Data<input name="Data" type="date" max="9999-12-31" value="${today()}" required></label></div>
    <div class="modal-actions"><button type="submit" class="auth-primary">Salvar</button><button type="submit" name="again" value="1">Salvar e lançar outro</button></div>
  </form>`, 'quick-card');
  $('quick-form').dataset.type = type;
  $('quick-form').elements.Valor.focus();
}

export function openDeposit(index) {
  const goal = rows('Metas')[index];
  if (!goal) return;
  modalCard('Guardar dinheiro', esc(goal.Objetivo), `<form id="deposit-form" class="quick-form">
    <label class="big-amount"><span>Quanto você guardou, em reais</span>${amountInput}</label>
    <p class="muted">O valor é somado ao que já está guardado na meta. O saldo do painel não muda.</p>
    <button type="submit" class="auth-primary">Guardar</button></form>`, 'quick-card');
  $('deposit-form').goal = goal;
  $('deposit-form').elements.Valor.focus();
}

function setType(form, type) {
  form.dataset.type = type;
  form.querySelectorAll('[data-type]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.type === type)));
  $('quick-chips').innerHTML = chips(type);
  form.elements.Categoria.value = '';
}

function pickChip(form, chip) {
  form.elements.Categoria.value = chip.dataset.chip;
  form.querySelectorAll('[data-chip]').forEach(b => b.setAttribute('aria-pressed', String(b === chip)));
}

function submitQuick(form, again) {
  const values = Object.fromEntries(new FormData(form)), type = form.dataset.type;
  const category = canonicalCategory(values.Categoria);
  state.db.Movimentações = [...rows('Movimentações'), {
    Descrição: values.Descrição.trim() || category, Tipo: type, Categoria: category, Data: values.Data, Valor: values.Valor,
  }];
  if (!again) closeModal();
  save();
  render();
  toast(`${type} registrada em ${category}.`, 'success');
  if (again) {
    openQuickEntry(type);
    $('quick-form').elements.Data.value = values.Data;
  }
}

function submitDeposit(form) {
  const goal = form.goal, total = cents(goal['Valor guardado']) + cents(form.elements.Valor.value);
  // A lista pode ter sido recarregada (conflito com outra sessão) com a janela aberta.
  if (!rows('Metas').includes(goal)) return closeModal();
  if (total > cents(MAX_AMOUNT)) {
    $('modal-message').textContent = 'O total guardado passa do limite aceito.';
    return;
  }
  goal['Valor guardado'] = (total / 100).toFixed(2);
  closeModal();
  save();
  render();
  toast(total >= cents(goal['Valor alvo']) ? `Meta "${goal.Objetivo}" atingida!` : 'Valor guardado na meta.', 'success');
}

export function bindQuickEntry() {
  document.addEventListener('click', e => {
    const opener = e.target.closest('[data-quick]');
    if (opener) openQuickEntry(opener.dataset.quick);
  });
  $('modal').addEventListener('click', e => {
    const form = e.target.closest('#quick-form');
    if (!form) return;
    const type = e.target.closest('button[data-type]'), chip = e.target.closest('[data-chip]');
    if (type) setType(form, type.dataset.type);
    if (chip) pickChip(form, chip);
  });
  $('modal').addEventListener('submit', e => {
    if (e.target.id !== 'quick-form' && e.target.id !== 'deposit-form') return;
    e.preventDefault();
    if (e.target.id === 'quick-form') submitQuick(e.target, e.submitter?.name === 'again');
    else submitDeposit(e.target);
  });
}
