// Telas da área logada: navegação, painel inicial, registros de cada seção,
// resumo anual e os eventos de clique e formulário dessas telas.
import {save} from './api.js';
import {countUp} from './graficos.js';
import {importStatement} from './importacao.js';
import {
  OPTIONAL_INPUTS, canonicalCategory, categoryList, ledger, modules, payable,
  rows, salaryMonth, sections, shortcuts, splitInstallments, state, status, totals,
} from './estado.js';
import {askConfirm, closeModal, reducedMotion, replay, showModal, toast} from './interface.js';
import {openDeposit} from './lancar.js';
import {
  budgetPanel, calendarPage, dashboard, debtPage, dismissGuide, goalProgress, metric, planPage, portfolioCards,
  reserveSuggestion, reserveTarget,
} from './paineis.js';
import {GROUPS, groupOf, suggestedBudgets} from './planejamento.js';
import {
  $, MAX_AMOUNT, addMonths, avatar, cents, dateBR, download, esc, fold, icon, money, percent, plural,
  shiftMonth, sumReais, today,
} from './util.js';

const compactScreen = matchMedia('(max-width: 920px)'); // o mesmo corte do CSS

// O que cada página faz, logo abaixo do título.
const ABOUT = {
  'Visão geral': 'Quanto você tem, quanto pode gastar e o que precisa de atenção.',
  'Calendário': 'O que entra e o que vence em cada dia, com o saldo previsto.',
  'Resumo anual': 'Receitas, despesas e resultado de cada mês do ano.',
  'Salário': 'Sua renda fixa. Entra nas receitas e no saldo.',
  'Movimentações': 'Tudo que entrou e saiu fora do salário e das contas.',
  'Cartões': 'Faturas e compras parceladas.',
  'Contas fixas': 'Aluguel, luz, internet e o que mais vence todo mês.',
  'Dívidas': 'Empréstimos, financiamentos e valores em atraso.',
  'Plano do mês': 'Quanto dá para gastar, para onde vai a renda e onde cortar.',
  'Orçamentos': 'Um limite de gasto por categoria, com aviso a partir de 80%.',
  'Metas': 'Objetivos com valor, prazo e quanto guardar por mês.',
  'Quitar dívidas': 'Descubra a ordem de pagamento que sai mais barata e quando termina.',
  'Investimentos': 'Quanto você aplicou e quanto vale hoje.',
};

function focusEntry() {
  if (!$('entry')) return;
  $('entry-box').open = true;
  $('entry').elements[0].focus();
}

function playEntrance() {
  const content = $('content');
  [...content.children].forEach((el, i) => el.style.setProperty('--i', Math.min(i, 9)));
  content.querySelectorAll('tbody tr').forEach((row, i) => row.style.setProperty('--r', Math.min(i, 14)));
  content.querySelectorAll('.split').forEach((row, i) => row.style.setProperty('--s', i));
  if (reducedMotion.matches) return;
  replay(content, 'is-entering', 1800);
  replay($('title'), 'is-entering', 600);
  replay($('crumb'), 'is-entering', 600);
  replay($('nav'), 'is-changing', 600);
  countUp(content.querySelectorAll('.metric strong[data-value]'));
}

// ---- Detalhes de uma conta a pagar (modal) ---------------------------------

function openModal(mod, idx) {
  const x = rows(mod)[idx];
  if (!x) return;
  const cur = status(mod, x),
    title = x.Descrição || x.Credor || x.Cartão || mod,
    dt = x.Data || x.Vencimento || '';
  $('modal').innerHTML = `<div class="modal-card"><div class="modal-head"><div><small>${esc(mod.toUpperCase())}</small><h3 id="modal-title">${esc(title)}</h3></div><span class="status ${cur === 'Pago' ? 'paid' : 'pending'}">${esc(cur)}</span></div><div class="modal-details">${x.Cartão && x.Descrição ? `<div class="modal-row"><span>Cartão</span><strong>${esc(x.Cartão)}</strong></div>` : ''}${x.Categoria ? `<div class="modal-row"><span>Categoria</span><strong>${esc(x.Categoria)}</strong></div>` : ''}${x.Tipo ? `<div class="modal-row"><span>Tipo</span><strong>${esc(x.Tipo)}</strong></div>` : ''}${dt ? `<div class="modal-row"><span>${x.Vencimento ? 'Vencimento' : 'Data'}</span><strong>${dateBR(dt)}</strong></div>` : ''}${x.Pagamento ? `<div class="modal-row"><span>Pagamento</span><strong>${dateBR(x.Pagamento)}</strong></div>` : ''}<div class="modal-row"><span>Valor</span><strong class="amount">${money(x.Valor)}</strong></div></div><div class="status-switch"><button type="button" data-modal-status="Pendente" class="${cur === 'Pendente' ? 'active pending' : ''}">Pendente</button><button type="button" data-modal-status="Pago" class="${cur === 'Pago' ? 'active paid' : ''}">Pago</button></div><button type="button" class="modal-close" data-modal-close>Fechar</button></div>`;
  $('modal').dataset.mod = mod;
  $('modal').dataset.idx = String(idx);
  showModal();
}

// Conta recorrente paga: cria a do mês seguinte, uma única vez.
function rollRecurring(mod, record) {
  if (mod !== 'Contas fixas' || record.Recorrente !== 'Sim' || record.Status !== 'Pago' || !record.Vencimento) return;
  const next = addMonths(record.Vencimento, 1);
  if (rows(mod).some(x => fold(x.Descrição) === fold(record.Descrição) && x.Vencimento === next)) return;
  state.db[mod] = [...rows(mod), {Descrição: record.Descrição, Vencimento: next, Valor: record.Valor, Recorrente: 'Sim', Status: 'Pendente'}];
  toast(`${record.Descrição}: próxima conta criada para ${dateBR(next)}.`, 'success');
}

function setStatus(mod, idx, next) {
  const x = rows(mod)[idx];
  if (!x) return;
  x.Status = next;
  if (payable.includes(mod)) {
    if (next === 'Pago') x.Pagamento ??= today();
    else delete x.Pagamento;
  }
  rollRecurring(mod, x);
  save();
  render();
}

// ---- Resumo anual e exportação ----------------------------------------------

function annual() {
  const year = $('month').value.slice(0, 4),
    data = Array.from({length: 12}, (_, i) => {
      const [r, d] = totals(year + '-' + String(i + 1).padStart(2, '0'));
      return [new Date(2000, i, 1).toLocaleString('pt-BR', {month: 'long'}), r, d];
    });
  const income = sumReais(data, x => x[1]), expense = sumReais(data, x => x[2]);
  const result = (cents(income) - cents(expense)) / 100;
  const rate = (r, d) => r > 0 ? percent((r - d) / r) : '—';
  const line = (label, r, d, tag = 'td') => {
    const net = (cents(r) - cents(d)) / 100;
    const tone = (value, cls) => value ? cls : 'zero';
    return `<tr><${tag}>${label}</${tag}><td class="${tone(r, 'green')}">${money(r)}</td><td class="${tone(d, 'red')}">${money(d)}</td><td class="${tone(net, net > 0 ? 'green' : 'red')}">${money(net)}</td><td>${rate(r, d)}</td></tr>`;
  };
  return `<div class="cards">
    ${metric('Receitas no ano', income, 'green')}
    ${metric('Despesas no ano', expense, 'red')}
    ${metric('Resultado do ano', result, result >= 0 ? 'green' : 'red', `<small class="amount">Taxa de poupança: ${rate(income, expense)}</small>`)}
  </div>
  <div class="panel"><div class="panel-head"><h3>Desempenho anual • ${year}</h3><button type="button" id="export-year">Exportar CSV do ano</button></div>
  <div class="scroll"><table class="annual"><thead><tr><th>Mês</th><th>Receitas</th><th>Despesas</th><th>Resultado</th><th>Poupança</th></tr></thead>
  <tbody>${data.map(([m, r, d]) => line(m, r, d)).join('')}</tbody>
  <tfoot>${line('Total', income, expense, 'th')}</tfoot></table></div>
  <p class="muted">O CSV traz todos os lançamentos realizados no ano (receitas, despesas e contas pagas) e abre no Excel ou no Google Planilhas.</p></div>`;
}

// Texto que começa com = + - @ vira fórmula na planilha; o apóstrofo impede isso.
const csvCell = value => {
  const text = String(value ?? '');
  return `"${(/^[=+\-@\t\r]/.test(text) ? "'" + text : text).replace(/"/g, '""')}"`;
};

function exportYear() {
  const year = $('month').value.slice(0, 4);
  const entries = ledger().filter(x => x.Data.startsWith(year)).sort((a, b) => a.Data.localeCompare(b.Data));
  if (!entries.length) return toast(`Nenhum lançamento em ${year} para exportar.`);
  const amount = x => ((x.Tipo === 'Receita' ? 1 : -1) * cents(x.Valor) / 100).toFixed(2).replace('.', ',');
  const lines = [['Data', 'Descrição', 'Categoria', 'Tipo', 'Valor', 'Origem'].map(csvCell).join(';'),
    ...entries.map(x => [dateBR(x.Data), x.Descrição, x.Categoria, x.Tipo, amount(x), x._module].map(csvCell).join(';'))];
  download(new Blob(['\ufeff' + lines.join('\r\n')], {type: 'text/csv;charset=utf-8'}), `finance-devcore-${year}.csv`);
  toast(`${entries.length} ${plural(entries.length, 'lançamento exportado', 'lançamentos exportados')}.`, 'success');
}

// ---- Registros de cada seção ------------------------------------------------

const dateField = fields => fields.find(field => field === 'Data' || field === 'Vencimento');

// Lançamentos realizados: mais recentes primeiro. Contas a pagar: próximo vencimento primeiro.
function recordOrder(entries, fields) {
  const field = dateField(fields), order = entries.map((_, index) => index);
  if (!field) return order;
  const newestFirst = !payable.includes(state.page);
  return order.sort((a, b) => {
    const byDate = String(entries[a][field] ?? '').localeCompare(String(entries[b][field] ?? ''));
    return (newestFirst ? -byDate : byDate) || (newestFirst ? b - a : a - b);
  });
}

// Mês selecionado; nas contas a pagar, pendências atrasadas continuam visíveis.
function inPeriod(entry) {
  const field = dateField(modules[state.page]);
  if (!field || state.recordPeriod === 'all') return true;
  const day = String(entry[field] ?? ''), month = $('month').value;
  if (day.startsWith(month)) return true;
  return payable.includes(state.page) && status(state.page, entry) !== 'Pago' && day.slice(0, 7) < month;
}

function investmentGain(record) {
  const applied = Number(record['Valor aplicado']), gain = (cents(record['Valor atual']) - cents(applied)) / 100;
  const pct = applied > 0 ? (gain / applied).toLocaleString('pt-BR', {style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero'}) : '—';
  return `<td class="amount ${gain >= 0 ? 'green' : 'red'}">${gain > 0 ? '+' : gain < 0 ? '−' : ''}${money(Math.abs(gain))} · ${pct}</td>`;
}

function valueCell(field, record) {
  if (state.page === 'Movimentações' && field === 'Valor') {
    const income = record.Tipo === 'Receita';
    return `<td class="${income ? 'green' : 'red'}">${income ? '+' : '−'} ${money(record.Valor)}</td>`;
  }
  if (field.includes('Valor')) return `<td>${money(record[field])}</td>`;
  if (['Data', 'Vencimento', 'Prazo'].includes(field)) return `<td>${record[field] ? dateBR(record[field]) : '—'}</td>`;
  if (field === 'Juros ao mês') return `<td>${record[field] ? `${Number(record[field]).toLocaleString('pt-BR')}%` : '—'}</td>`;
  if (field === 'Grupo') return `<td>${record.Grupo || groupOf(record.Categoria)}</td>`;
  if (field === 'Descrição' && state.page === 'Movimentações') {
    return `<td><span class="with-avatar">${avatar(record.Categoria, record.Tipo === 'Receita')}<span>${esc(record.Descrição)}</span></span></td>`;
  }
  return `<td>${esc(record[field])}</td>`;
}

// Campo do formulário de registro, com as mesmas regras que o servidor confere.
function inputFor(field, value) {
  const choices = field === 'Tipo' ? ['Receita', 'Despesa'] : field === 'Status' ? ['Pendente', 'Pago'] : field === 'Recorrente' ? ['Não', 'Sim'] : field === 'Grupo' ? Object.keys(GROUPS) : null;
  if (choices) {
    return `<label>${field}<select name="${field}">${field === 'Grupo' ? '<option value="">Automático</option>' : ''}${choices.map(choice => `<option ${choice === value ? 'selected' : ''}>${choice}</option>`).join('')}</select></label>`;
  }
  const attributes = field.includes('Valor') ? `type="number" min="0" max="${MAX_AMOUNT}" step="0.01" inputmode="decimal"` :
    field === 'Juros ao mês' ? 'type="number" min="0" max="100" step="0.01" inputmode="decimal" placeholder="%"' :
    ['Data', 'Vencimento', 'Prazo'].includes(field) ? 'type="date" max="9999-12-31"' :
      'type="text" maxlength="500" pattern=".*\\S.*" title="Preencha com texto, não só espaços."';
  const list = field === 'Categoria' ? ' list="category-options" autocomplete="off"' : '';
  const optional = OPTIONAL_INPUTS.includes(field);
  return `<label>${field}${optional ? ' <span class="optional">(opcional)</span>' : ''}<input ${optional ? '' : 'required'} name="${field}" ${attributes}${list} value="${esc(value)}"></label>`;
}

function renderRecords(fields, hint) {
  const page = state.page, entries = rows(page);
  const entry = entries[state.editingIndex];
  const filterField = fields.includes('Status') ? 'Status' : fields.includes('Tipo') ? 'Tipo' : '';
  const options = filterField === 'Status' ? ['Pendente', 'Pago'] : ['Receita', 'Despesa'];
  const filter = filterField ? `<label>${filterField}<select id="record-filter">
    <option value="">Todos</option>
    ${options.map(value => `<option ${value === state.recordFilter ? 'selected' : ''}>${value}</option>`).join('')}
  </select></label>` : '';
  const period = dateField(fields) ? `<label>Período<select id="record-period">
    <option value="month" ${state.recordPeriod === 'month' ? 'selected' : ''}>Mês selecionado</option>
    <option value="all" ${state.recordPeriod === 'all' ? 'selected' : ''}>Todos os períodos</option>
  </select></label>` : '';

  const inputs = fields.map(field => inputFor(field, field === 'Status' && entry ? status(page, entry) : entry?.[field] ?? ''));
  if (page === 'Cartões' && !entry) {
    inputs.push('<label>Parcelas<input required name="Parcelas" type="number" min="1" max="48" step="1" value="1"></label>');
  }
  if (fields.includes('Categoria')) {
    inputs.push(`<datalist id="category-options">${categoryList().map(c => `<option value="${esc(c)}">`).join('')}</datalist>`);
  }

  const gainColumn = page === 'Investimentos';
  const tableRows = recordOrder(entries, fields).map(index => {
    const record = entries[index];
    const cells = fields.map(field => {
      if (field === 'Status') {
        const current = status(page, record);
        return `<td><select aria-label="Status do registro" class="status ${current === 'Pago' ? 'paid' : 'pending'}" data-status="${index}">
          ${options.map(value => `<option ${current === value ? 'selected' : ''}>${value}</option>`).join('')}
        </select></td>`;
      }
      if (field === 'Recorrente') return `<td>${record.Recorrente === 'Sim' ? 'Todo mês' : 'Não'}</td>`;
      return valueCell(field, record);
    });
    if (gainColumn) cells.push(investmentGain(record));
    return `<tr data-record="${index}">
      ${cells.join('')}
      <td><div class="record-actions">
        ${payable.includes(page) ? `<button type="button" data-details="${index}">Detalhes</button>` : ''}
        <button type="button" data-edit="${index}">Editar</button>
        <button type="button" class="danger" data-delete="${index}">Excluir</button>
      </div></td>
    </tr>`;
  });

  const open = entry || !entries.length || !compactScreen.matches;
  return `<details class="panel entry-panel" id="entry-box" ${open ? 'open' : ''}>
    <summary><h3>${entry ? 'Editar registro' : 'Novo registro'}</h3></summary>
    <form id="entry">
      ${inputs.join('')}
      <button>${entry ? 'Salvar alterações' : 'Adicionar'}</button>
      ${entry ? '<button type="button" class="button-secondary" id="cancel-edit">Cancelar</button>' : ''}
    </form>
    ${hint ? `<p class="muted">${hint}</p>` : ''}
  </details>
  <div class="panel">
    <h3>Registros</h3>
    <div class="record-filters">
      <label>Buscar registros<input type="search" id="record-search" value="${esc(state.searchTerm)}" placeholder="Buscar nesta seção"></label>
      ${period}
      ${filter}
    </div>
    <div class="scroll">
      <table><thead><tr>${fields.map(field => `<th>${field}</th>`).join('')}${gainColumn ? '<th>Rendimento</th>' : ''}<th>Ações</th></tr></thead>
      <tbody>${tableRows.join('')}</tbody></table>
    </div>
    <div class="record-footer">
      <p class="muted record-count" id="record-count" role="status"></p>
      <p class="record-totals amount" id="record-totals"></p>
    </div>
  </div>`;
}

// Soma dos registros visíveis, para conferir o filtro como num extrato.
function recordTotals(visible) {
  const page = state.page, sum = list => sumReais(list, x => x.Valor);
  if (page === 'Movimentações' || page === 'Salário') {
    const income = sum(visible.filter(x => page === 'Salário' || x.Tipo === 'Receita'));
    const expense = sum(visible.filter(x => page !== 'Salário' && x.Tipo === 'Despesa'));
    if (page === 'Salário') return `<span>Total <b class="green">${money(income)}</b></span>`;
    const net = (cents(income) - cents(expense)) / 100;
    return `<span>Entradas <b class="green">${money(income)}</b></span><span>Saídas <b class="red">${money(expense)}</b></span><span>Saldo <b class="${net >= 0 ? 'green' : 'red'}">${money(net)}</b></span>`;
  }
  if (payable.includes(page)) {
    const paid = sum(visible.filter(x => status(page, x) === 'Pago'));
    const open = sum(visible.filter(x => status(page, x) !== 'Pago'));
    return `<span>Pago <b class="green">${money(paid)}</b></span><span>Em aberto <b class="pending">${money(open)}</b></span>`;
  }
  if (page === 'Investimentos') {
    const applied = sumReais(visible, x => x['Valor aplicado']), current = sumReais(visible, x => x['Valor atual']);
    const gain = (cents(current) - cents(applied)) / 100;
    return `<span>Aplicado <b>${money(applied)}</b></span><span>Atual <b>${money(current)}</b></span><span>Rendimento <b class="${gain >= 0 ? 'green' : 'red'}">${money(gain)}</b></span>`;
  }
  return '';
}

function filterRecords() {
  const page = state.page;
  const normalize = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const query = normalize(state.searchTerm.trim());
  const entries = rows(page);
  const visible = [];
  document.querySelectorAll('[data-record]').forEach(element => {
    const entry = entries[Number(element.dataset.record)];
    const matches = Object.values(entry).some(value => normalize(value).includes(query) || dateBR(value).includes(query));
    const selectedValue = modules[page].includes('Status') ? status(page, entry) : entry.Tipo;
    element.hidden = !matches || !inPeriod(entry) || (state.recordFilter !== '' && state.recordFilter !== selectedValue);
    if (!element.hidden) visible.push(entry);
  });
  $('record-count').textContent = !entries.length ? 'Nenhum registro cadastrado. Use o formulário acima para adicionar o primeiro.' :
    !visible.length ? (state.recordPeriod === 'month' && dateField(modules[page]) && !query && !state.recordFilter ? 'Nenhum registro neste mês. Escolha "Todos os períodos" para ver os demais.' : 'Nenhum registro encontrado.') :
      `${visible.length} de ${entries.length} registros`;
  $('record-totals').innerHTML = visible.length ? recordTotals(visible) : '';
}

const HINTS = {
  'Salário': 'Registre os valores recebidos do seu salário. Eles entram automaticamente nas receitas e no saldo.',
  'Movimentações': 'Registre entradas e saídas já realizadas para atualizar o saldo e o resultado mensal.',
  'Orçamentos': 'Defina um limite mensal por categoria. O gasto do mês selecionado soma as despesas pagas dessa categoria.',
  'Metas': 'Com um prazo, o painel mostra quanto guardar por mês para chegar ao valor alvo.',
  'Investimentos': 'Atualize o valor atual periodicamente (pelo extrato da corretora) para acompanhar o rendimento.',
};
const PAYABLE_HINT = 'Clique no item ou altere o status na tabela. Apenas registros pagos entram no saldo. Não duplique pagamentos em Movimentações.';
const PAYABLE_EXTRA = {
  'Cartões': ' Em compras parceladas, informe o valor total e o número de parcelas: uma fatura é criada por mês.',
  'Contas fixas': ' Contas recorrentes geram a do mês seguinte quando são pagas.',
};

function sectionPage(page) {
  const m = $('month').value;
  const hint = HINTS[page] || (payable.includes(page) ? PAYABLE_HINT + (PAYABLE_EXTRA[page] || '') : '');
  let html = renderRecords(modules[page], hint);
  if (page === 'Salário') html = `<div class="cards">${metric('Salário no mês', salaryMonth(m), 'green')}${metric('Total de salários', sumReais(rows('Salário'), x => x.Valor), 'accent')}</div>` + html;
  if (page === 'Orçamentos' && rows(page).length) html = budgetPanel(m, false) + html;
  if (page === 'Investimentos') html = portfolioCards() + html;
  if (page === 'Movimentações') html = `<section class="panel import-bar"><div><h3>Importar extrato bancário</h3><p class="muted">Arquivo OFX ou CSV do seu banco. O arquivo é lido só neste navegador e lançamentos repetidos são ignorados.</p></div><button type="button" id="import-statement">Escolher arquivo</button><input type="file" id="statement-file" accept=".ofx,.csv,.txt" hidden></section>` + html;
  if (page === 'Metas') html = reserveSuggestion(m) + html;
  if (page === 'Metas' && rows(page).length) {
    html = `<section class="goal-list">${rows(page).map((goal, i) =>
      `<div class="panel">${goalProgress(goal)}<button class="primary" data-deposit="${i}">Guardar</button> <button data-edit="${i}">Atualizar meta</button></div>`).join('')}</section>` + html;
  }
  return html;
}

function submitEntry(form) {
  const page = state.page;
  const previous = rows(page)[state.editingIndex];
  const record = {...previous, ...Object.fromEntries(new FormData(form))};
  const installments = Math.min(48, Math.max(1, parseInt(record.Parcelas, 10) || 1));
  delete record.Parcelas;
  for (const field of OPTIONAL_INPUTS) if (record[field] === '') delete record[field];
  for (const field of modules[page]) if (typeof record[field] === 'string') record[field] = record[field].trim();
  if ('Categoria' in record) record.Categoria = canonicalCategory(record.Categoria);
  if (payable.includes(page)) {
    if (record.Status === 'Pago') record.Pagamento ??= today();
    else delete record.Pagamento;
  }
  if (previous) state.db[page][state.editingIndex] = record;
  else if (installments > 1) {
    state.db[page] = [...rows(page), ...splitInstallments(record, installments)];
    toast(`${installments} parcelas criadas, uma por mês a partir de ${dateBR(record.Vencimento)}.`, 'success');
  } else state.db[page] = [...rows(page), record];
  rollRecurring(page, record);
  state.editingIndex = null;
  save();
  render();
  if ($('entry-box').open) $('entry').elements[0].focus();
}

// Páginas montadas em paineis.js ou aqui; as demais são listas de registros.
const PAGES = {
  'Visão geral': dashboard, 'Resumo anual': annual, 'Calendário': calendarPage, 'Plano do mês': planPage, 'Quitar dívidas': debtPage,
};

// Posição de cada atalho na barra do celular; o botão de novo lançamento fica no meio.
const NAV_ORDER = Object.fromEntries(Object.keys(shortcuts).map((item, i) => [item, i < 2 ? i + 1 : i + 2]));

export function render() {
  const page = state.page;
  document.title = 'Finance DevCore - ' + page;
  $('title').textContent = page;
  $('crumb').textContent = Object.keys(sections).find(section => sections[section].includes(page)) || 'Painel';
  $('about').textContent = ABOUT[page];
  $('nav').innerHTML = Object.entries(sections).map(([section, pages]) => `<div class="nav-group">
    <span class="nav-section">${section}</span>
    ${pages.map(item => `<button type="button" class="${shortcuts[item] ? 'quick' : 'extra'} ${item === page ? 'active' : ''}" style="--o:${NAV_ORDER[item] ?? 0}" data-page="${item}"${item === page ? ' aria-current="page"' : ''}>
      ${icon(item)}<span>${item}</span><b>${shortcuts[item] || item}</b>
    </button>`).join('')}
  </div>`).join('');
  $('nav').classList.remove('expanded');
  $('nav').insertAdjacentHTML('beforeend', `<button type="button" id="quick-add" data-quick="Despesa" aria-label="Novo lançamento">${icon('Novo')}</button>
    <button type="button" id="more" aria-expanded="false" class="${shortcuts[page] ? '' : 'active'}">${icon('Mais')}Mais</button>`);
  const html = PAGES[page] ? PAGES[page]() : sectionPage(page);
  const view = page + '|' + $('month').value;
  const entering = view !== state.lastView;
  state.lastView = view;
  if (!entering) $('content').classList.remove('is-entering');
  $('content').innerHTML = html;
  if (entering) playEntrance();
  // Rótulo de cada célula para a tabela empilhada do celular.
  for (const table of $('content').querySelectorAll('table')) {
    const labels = [...table.querySelectorAll('thead th')].map(th => th.textContent);
    table.querySelectorAll('tbody td, tfoot td').forEach(td => td.dataset.label = labels[td.cellIndex]);
  }
  document.body.classList.toggle('private', state.hidden);
  const form = $('entry');
  if (!form) return;
  filterRecords();
  $('record-search').oninput = event => {
    state.searchTerm = event.target.value;
    filterRecords();
  };
  if ($('record-filter')) $('record-filter').onchange = event => {
    state.recordFilter = event.target.value;
    filterRecords();
  };
  if ($('record-period')) $('record-period').onchange = event => {
    state.recordPeriod = event.target.value;
    filterRecords();
  };
  if ($('cancel-edit')) $('cancel-edit').onclick = () => {
    state.editingIndex = null;
    render();
    $('entry').elements[0].focus();
  };
  form.onsubmit = event => {
    event.preventDefault();
    submitEntry(form);
  };
}

export function navigate(nextPage) {
  if (nextPage !== state.page) {
    Object.assign(state, {editingIndex: null, searchTerm: '', recordFilter: '', recordPeriod: 'month', calendarDay: '', page: nextPage});
  }
  render();
}

function deleteRecord(deletedIndex) {
  const module = state.page, record = rows(module)[deletedIndex];
  if (!record) return;
  const name = record.Descrição || record.Objetivo || record.Ativo || record.Credor || record.Cartão || 'este registro';
  askConfirm({
    title: 'Excluir registro',
    text: `"${name}" será removido de ${module}. Essa ação não pode ser desfeita.`,
    confirm: 'Excluir',
    danger: true
  }).then(ok => {
    // A lista pode ter mudado enquanto o diálogo estava aberto.
    if (!ok || state.page !== module || rows(module)[deletedIndex] !== record) return;
    state.db[module].splice(deletedIndex, 1);
    if (state.editingIndex === deletedIndex) state.editingIndex = null;
    else if (state.editingIndex !== null && deletedIndex < state.editingIndex) state.editingIndex--;
    save();
    render();
  });
}

// Escolher de novo o mesmo dia volta para a agenda do mês todo.
function selectDay(day) {
  const previous = state.calendarDay;
  state.calendarDay = day === previous ? '' : day;
  render();
  $('content').querySelector(`[data-day="${day || previous}"]`)?.focus({preventScroll: true});
}

function applyBudgets() {
  const list = suggestedBudgets($('month').value);
  if (!list.length) return;
  state.db.Orçamentos = [...rows('Orçamentos'), ...list.map(x => ({Categoria: x.name, 'Valor limite': x.limit.toFixed(2)}))];
  save();
  render();
  toast(`${list.length} ${plural(list.length, 'limite criado', 'limites criados')}. Ajuste os valores em Orçamentos.`, 'success');
}

function createReserve() {
  const target = Math.min(reserveTarget($('month').value), MAX_AMOUNT);
  state.db.Metas = [...rows('Metas'), {Objetivo: 'Reserva de emergência', 'Valor alvo': target.toFixed(2), 'Valor guardado': '0'}];
  save();
  render();
  toast('Meta criada. Use "Guardar" sempre que separar dinheiro para ela.', 'success');
}

function hideGuide() {
  if (!dismissGuide()) return toast('Este navegador não permite guardar a preferência.', 'error');
  render();
  $('title').focus({preventScroll: true});
}

export function bindScreens() {
  $('nav').addEventListener('click', e => {
    if (e.target.closest('#more')) {
      $('more').setAttribute('aria-expanded', String($('nav').classList.toggle('expanded')));
      return;
    }
    const b = e.target.closest('[data-page]');
    if (b) {
      navigate(b.dataset.page);
      const active = $('nav').querySelector('[aria-current="page"]');
      (active.offsetWidth ? active : $('more')).focus({preventScroll: true});
      window.scrollTo(0, 0);
    }
  });
  $('content').addEventListener('click', e => {
    const link = e.target.closest('[data-go]');
    if (link) {
      navigate(link.dataset.go);
      window.scrollTo(0, 0);
      if (link.dataset.new !== undefined) focusEntry();
      else $('title').focus({preventScroll: true});
      return;
    }
    const day = e.target.closest('[data-day]');
    if (day) return selectDay(day.dataset.day);
    const detail = e.target.closest('[data-details]');
    if (detail) {
      openModal(detail.dataset.module || state.page, Number(detail.dataset.details));
      $('modal').querySelector('[data-modal-close]').focus();
      return;
    }
    if (e.target.dataset.edit !== undefined) {
      state.editingIndex = Number(e.target.dataset.edit);
      render();
      focusEntry();
      return;
    }
    if (e.target.dataset.delete !== undefined) return deleteRecord(Number(e.target.dataset.delete));
    if (e.target.id === 'import-statement') return $('statement-file').click();
    if (e.target.id === 'export-year') return exportYear();
    if (e.target.dataset.deposit !== undefined) return openDeposit(Number(e.target.dataset.deposit));
    if (e.target.id === 'apply-budgets') return applyBudgets();
    if (e.target.id === 'create-reserve') return createReserve();
    if (e.target.id === 'dismiss-guide') return hideGuide();
    if (!e.target.closest('button,select,input,a')) {
      const row = e.target.closest('[data-open-mod]');
      if (row) openModal(row.dataset.openMod, Number(row.dataset.openIdx));
    }
  });
  $('content').addEventListener('change', e => {
    if (e.target.id === 'statement-file') {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) importStatement(file);
      return;
    }
    if (e.target.dataset.status !== undefined) setStatus(state.page, Number(e.target.dataset.status), e.target.value);
  });
  $('content').addEventListener('submit', e => {
    if (e.target.id !== 'debt-form') return;
    e.preventDefault();
    state.debtPayment = e.target.elements.payment.value;
    render();
    $('debt-form').elements.payment.focus();
  });
  for (const [id, step] of [['previous-month', -1], ['next-month', 1]]) {
    $(id).addEventListener('click', () => {
      $('month').value = shiftMonth($('month').value, step);
      state.calendarDay = '';
      render();
    });
  }
  $('month').addEventListener('change', () => {
    $('month').value ||= today().slice(0, 7); // o botão "Limpar" do calendário deixa o campo vazio
    state.calendarDay = '';
    render();
  });
  $('modal').addEventListener('click', e => {
    if (e.target === $('modal') || e.target.closest('[data-modal-close]')) {
      closeModal();
      return;
    }
    const b = e.target.closest('[data-modal-status]');
    if (!b) return;
    const mod = $('modal').dataset.mod, idx = Number($('modal').dataset.idx);
    setStatus(mod, idx, b.dataset.modalStatus);
    openModal(mod, idx);
  });
  document.addEventListener('keydown', e => {
    if ($('confirm').open) return; // o Esc fecha só o diálogo de confirmação
    if (e.key === 'Escape' && $('nav').classList.contains('expanded')) $('more').click();
    if (e.key === 'Escape' && !$('modal').hidden) closeModal();
  });
  $('privacy').addEventListener('click', () => {
    state.hidden = !state.hidden;
    $('privacy').querySelector('span').textContent = state.hidden ? 'Mostrar valores' : 'Ocultar valores';
    $('privacy').setAttribute('aria-pressed', String(state.hidden));
    render();
  });
}
