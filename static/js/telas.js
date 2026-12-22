// Telas da área logada: navegação, painel inicial, registros de cada seção,
// resumo anual e os eventos de clique e formulário dessas telas.
import {save} from './api.js';
import {balanceChart, breakdown, countUp, flowChart} from './graficos.js';
import {importStatement} from './importacao.js';
import {
  OPTIONAL_INPUTS, balanceAt, canonicalCategory, categoryList, ledger, modules, openBills, payable,
  rows, salaryMonth, sections, shortcuts, splitInstallments, state, status, totals,
} from './estado.js';
import {askConfirm, closeModal, reducedMotion, replay, showModal, toast} from './interface.js';
import {
  $, addMonths, cents, dateBR, daysUntil, download, esc, fold, icon, money, monthEnd, percent, plural,
  shiftMonth, sumReais, today,
} from './util.js';

const MAX_AMOUNT = 100000000000; // o mesmo teto que o servidor aceita

function metric(label, value, color, note = '', iconKey = color) {
  return `<div class="metric"><small>${icon(iconKey)}${label}</small><strong class="${color}" data-value="${Number(value) || 0}">${money(value)}</strong>${note}</div>`;
}

function stat(label, value, note, tone = '') {
  return `<div class="stat"><small>${label}</small><strong class="amount ${tone}">${value}</strong><span>${note}</span></div>`;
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

// ---- Painéis do início --------------------------------------------------------

function portfolioCards() {
  const list = rows('Investimentos');
  if (!list.length) return '';
  const applied = sumReais(list, x => x['Valor aplicado']), current = sumReais(list, x => x['Valor atual']);
  const gain = (cents(current) - cents(applied)) / 100;
  const note = applied > 0 ? `<small class="amount">${percent(gain / applied, 2)} sobre o valor aplicado</small>` : '';
  return `<div class="cards">
    ${metric('Total aplicado', applied, 'accent', '', 'Salário')}
    ${metric('Valor atual', current, 'Investimentos', '', 'Investimentos')}
    ${metric('Rendimento', gain, gain >= 0 ? 'green' : 'red', note)}
  </div>`;
}

function budgetPanel(month, compact) {
  const budgets = rows('Orçamentos');
  if (!budgets.length) {
    return compact ? `<section class="panel budgets"><h3>${icon('Orçamentos')} Orçamento do mês</h3><p class="muted">Defina limites de gasto por categoria e acompanhe aqui quanto ainda pode gastar.</p><button data-go="Orçamentos">Criar orçamento</button></section>` : '';
  }
  const spent = Object.create(null);
  for (const x of ledger()) {
    if (x.Tipo === 'Despesa' && x.Data.startsWith(month)) spent[fold(x.Categoria)] = (spent[fold(x.Categoria)] || 0) + cents(x.Valor);
  }
  const items = budgets.map(b => {
    const used = (spent[fold(b.Categoria)] || 0) / 100, limit = Number(b['Valor limite']);
    const pct = limit > 0 ? Math.floor(used / limit * 100) : 0; // para baixo: 99,6% não vira 100%
    const level = pct > 100 ? 'over' : pct >= 80 ? 'warn' : '';
    const note = used > limit ? `Excedido em ${money(used - limit)}` : `Restam ${money(limit - used)}`;
    return `<div class="category budget ${level}"><div>${esc(b.Categoria)} <strong>${pct}%</strong></div>
      <div class="track"><div class="fill ${level}" style="width:${Math.min(100, pct)}%"></div></div>
      <small class="amount">${money(used)} de ${money(limit)} · ${note}</small></div>`;
  }).join('');
  return compact
    ? `<section class="panel budgets"><h3>${icon('Orçamentos')} Orçamento do mês</h3>${items}<button data-go="Orçamentos">Gerenciar orçamentos</button></section>`
    : `<section class="panel budgets"><h3>Uso no mês selecionado</h3><div class="goal-list">${items}</div></section>`;
}

// Indicadores que um planejador financeiro olharia primeiro.
function healthPanel(month, entries, income, expense) {
  const balance = balanceAt(entries, month);
  const bills = openBills();
  const dueThisMonth = sumReais(bills.filter(x => String(x.Vencimento ?? '') <= monthEnd(month)), x => x.Valor);
  const projected = (cents(balance) - cents(dueThisMonth)) / 100;
  const result = (cents(income) - cents(expense)) / 100;
  const savings = income > 0 ? result / income : null;
  const invested = sumReais(rows('Investimentos'), x => x['Valor atual']);
  const liabilities = sumReais(bills, x => x.Valor);
  const netWorth = (cents(balance) + cents(invested) - cents(liabilities)) / 100;
  const pastExpenses = [1, 2, 3].map(n => totals(shiftMonth(month, -n))[1]).filter(v => v > 0);
  const avgExpense = pastExpenses.length ? pastExpenses.reduce((a, b) => a + b, 0) / pastExpenses.length : 0;
  const reserve = avgExpense > 0 ? Math.max(0, balance + invested) / avgExpense : null;
  const reserveTone = reserve === null ? '' : reserve >= 6 ? 'green' : reserve >= 3 ? 'pending' : 'red';
  return `<section class="panel health" aria-labelledby="health-title">
    <h3 id="health-title">${icon('Investimentos')} Saúde financeira</h3>
    <div class="stats">
      ${stat('Saldo previsto no fim do mês', money(projected), dueThisMonth ? `Saldo atual menos ${money(dueThisMonth)} a pagar até ${dateBR(monthEnd(month))}` : 'Nenhuma conta pendente até o fim do mês', projected >= 0 ? 'green' : 'red')}
      ${stat('Taxa de poupança', savings === null ? '—' : percent(savings), savings === null ? 'Sem receitas neste mês' : `Resultado de ${money(result)}. O ideal é guardar 20% ou mais`, savings === null ? '' : savings >= .2 ? 'green' : savings >= 0 ? 'pending' : 'red')}
      ${stat('Patrimônio líquido', money(netWorth), `Saldo + ${money(invested)} investidos − ${money(liabilities)} em aberto`, netWorth >= 0 ? 'accent' : 'red')}
      ${stat('Reserva de emergência', reserve === null ? '—' : `${reserve.toLocaleString('pt-BR', {maximumFractionDigits: 1})} meses`, reserve === null ? 'Precisa de despesas nos 3 meses anteriores' : `Cobre o gasto médio de ${money(avgExpense)}/mês. O ideal é 6 meses`, reserveTone)}
    </div>
  </section>`;
}

function deadlinesPanel(day) {
  const bills = openBills().sort((a, b) => String(a.Vencimento ?? '').localeCompare(String(b.Vencimento ?? '')));
  const overdue = bills.filter(x => x.Vencimento < day);
  const when = x => {
    const days = daysUntil(x.Vencimento, day);
    if (days < 0) return `Atrasado há ${-days} ${plural(-days, 'dia', 'dias')}`;
    return days === 0 ? 'Vence hoje' : days === 1 ? 'Vence amanhã' : `Vence em ${days} dias`;
  };
  return `<section class="panel deadlines">
    <h3>${icon('Contas fixas')} Próximos vencimentos</h3>
    ${overdue.length ? `<p class="alert">${overdue.length} ${plural(overdue.length, 'conta', 'contas')} em atraso, somando <b class="amount">${money(sumReais(overdue, x => x.Valor))}</b>.</p>` : ''}
    ${bills.slice(0, 5).map(x => `<button class="item" data-details="${x._index}" data-module="${esc(x._module)}">
      <span>${esc(x.n)}<small class="${x.Vencimento < day ? 'red' : x.Vencimento === day ? 'pending' : ''}">${dateBR(x.Vencimento)} · ${when(x)}</small></span>
      <strong class="amount">${money(x.Valor)}</strong></button>`).join('') || '<p class="muted">Nenhuma conta ou dívida pendente.</p>'}
    <button data-go="Contas fixas">Ver contas</button>
  </section>`;
}

function recentTable(entries) {
  if (!entries.length) return '<p class="muted">Nenhuma movimentação neste mês. Use "Novo lançamento" para registrar a primeira.</p>';
  return `<div class="scroll"><table class="recent">
    <thead><tr><th>Descrição</th><th>Categoria</th><th>Data</th><th>Valor</th></tr></thead>
    <tbody>${entries.map(x => {
      const income = x.Tipo === 'Receita';
      const details = payable.includes(x._module);
      return `<tr ${details ? `class="clickable" data-open-mod="${esc(x._module)}" data-open-idx="${x._index}"` : ''}>
        <td>${details ? `<button class="link" data-details="${x._index}" data-module="${esc(x._module)}">${esc(x.Descrição)}</button>` : esc(x.Descrição)}</td>
        <td>${esc(x.Categoria)}</td><td>${esc(x.Data.split('-').reverse().join('/'))}</td>
        <td class="${income ? 'green' : 'red'}">${income ? '+' : '−'} ${money(x.Valor)}</td>
      </tr>`;
    }).join('')}</tbody></table></div>`;
}

// Com prazo, mostra quanto guardar por mês para chegar lá.
function goalPace(goal, remaining) {
  if (!goal.Prazo || remaining <= 0) return '';
  const day = today();
  if (goal.Prazo < day) return ` · <span class="red">Prazo encerrado em ${dateBR(goal.Prazo)}</span>`;
  const [y1, m1] = day.split('-').map(Number), [y2, m2] = goal.Prazo.split('-').map(Number);
  const monthsLeft = Math.max(1, (y2 - y1) * 12 + (m2 - m1));
  return ` · Guarde ${money(Math.ceil(remaining * 100 / monthsLeft) / 100)}/mês até ${dateBR(goal.Prazo)}`;
}

function goalProgress(goal) {
  const saved = Number(goal['Valor guardado']), target = Number(goal['Valor alvo']);
  const pct = target > 0 ? Math.floor(saved / target * 100) : 0;
  const missing = (cents(target) - cents(saved)) / 100;
  const remaining = target <= 0 ? 'Defina um valor alvo' : saved >= target ? 'Meta atingida' : 'Faltam ' + money(missing);
  return `<div class="category"><div>${esc(goal.Objetivo)} <strong>${pct}%</strong></div>
    <div class="track"><div class="fill ${pct >= 100 ? 'done' : ''}" style="width:${Math.min(100, pct)}%"></div></div>
    <small class="amount">${money(saved)} de ${money(target)} · ${remaining}${goalPace(goal, missing)}</small></div>`;
}

function dashboard() {
  const m = $('month').value,
    [r, d] = totals(m),
    all = ledger(),
    balance = balanceAt(all, m),
    year = m.slice(0, 4),
    months = Array.from({length: 12}, (_, i) => totals(year + '-' + String(i + 1).padStart(2, '0'))),
    cats = Object.create(null);
  all.filter(x => x.Tipo === 'Despesa' && x.Data.startsWith(m)).forEach(x => cats[x.Categoria] = (cats[x.Categoria] || 0) + cents(x.Valor));
  for (const key in cats) cats[key] /= 100;
  const recent = all.filter(x => x.Data.startsWith(m)).sort((a, b) => b.Data.localeCompare(a.Data)).slice(0, 5);
  const previous = shiftMonth(m, -1);
  const [pr, pd] = totals(previous);
  // Para despesas, subir é ruim: a cor da variação segue o efeito no bolso.
  function change(value, before, upIsGood = true) {
    const delta = value - before;
    const difference = before > 0
      ? (delta / before).toLocaleString('pt-BR', {style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero'})
      : (delta > 0 ? '+' : '') + money(delta);
    const tone = !delta ? '' : (delta > 0) === upIsGood ? 'good' : 'bad';
    return `<small class="amount delta ${tone}">${delta > 0 ? '▲ ' : delta < 0 ? '▼ ' : ''}${difference} vs. mês anterior</small>`;
  }
  const saved = sumReais(rows('Metas'), x => x['Valor guardado']);
  return `<div class="cards overview">
    ${metric('Saldo disponível', balance, 'accent', change(balance, balanceAt(all, previous)))}
    ${metric('Receitas do mês', r, 'green', change(r, pr))}
    ${metric('Despesas do mês', d, 'red', change(d, pd, false))}
  </div>
  ${healthPanel(m, all, r, d)}
  <div class="dashgrid even">
    ${deadlinesPanel(today())}
    ${budgetPanel(m, true)}
  </div>
  <div class="dashgrid">
    <div class="panel"><h3>Saldo nos últimos 6 meses</h3>${balanceChart(all, m)}</div>
    <div class="panel"><h3>Despesas por categoria</h3>${breakdown(cats, d)}</div>
  </div>
  <section class="panel">
    <h3>Últimos lançamentos</h3>${recentTable(recent)}
    <button data-go="Movimentações">Ver movimentações</button>
  </section>
  <section class="panel goals"><h3>Metas financeiras${saved ? ` <span class="amount">${money(saved)} guardados</span>` : ''}</h3>
    ${rows('Metas').map(goalProgress).join('') || '<p class="muted">Comece cadastrando uma meta.</p>'}
    <button data-go="Metas">Gerenciar metas</button>
  </section>
  <div class="panel"><h3>Fluxo financeiro · ${year}</h3><div class="legend"><span class="green">● Receitas</span> <span class="red">● Despesas</span></div>${flowChart(months)}</div>
`;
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
  return `<td>${esc(record[field])}</td>`;
}

// Campo do formulário de registro, com as mesmas regras que o servidor confere.
function inputFor(field, value) {
  const choices = field === 'Tipo' ? ['Receita', 'Despesa'] : field === 'Status' ? ['Pendente', 'Pago'] : field === 'Recorrente' ? ['Não', 'Sim'] : null;
  if (choices) {
    return `<label>${field}<select name="${field}">${choices.map(choice => `<option ${choice === value ? 'selected' : ''}>${choice}</option>`).join('')}</select></label>`;
  }
  const attributes = field.includes('Valor') ? `type="number" min="0" max="${MAX_AMOUNT}" step="0.01" inputmode="decimal"` :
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

  return `<div class="panel entry-panel">
    <h3>${entry ? 'Editar registro' : 'Novo registro'}</h3>
    <form id="entry">
      ${inputs.join('')}
      <button>${entry ? 'Salvar alterações' : 'Adicionar'}</button>
      ${entry ? '<button type="button" class="button-secondary" id="cancel-edit">Cancelar</button>' : ''}
    </form>
    ${hint ? `<p class="muted">${hint}</p>` : ''}
  </div>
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
  if (page === 'Metas' && rows(page).length) {
    html = `<section class="goal-list">${rows(page).map((goal, i) =>
      `<div class="panel">${goalProgress(goal)}<button data-edit="${i}">Atualizar meta</button></div>`).join('')}</section>` + html;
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
  $('entry').elements[0].focus();
}

export function render() {
  const page = state.page;
  document.title = 'Finance DevCore - ' + page;
  $('new-entry').hidden = page !== 'Visão geral';
  $('title').textContent = page;
  $('crumb').textContent = Object.keys(sections).find(section => sections[section].includes(page)) || 'Painel';
  $('nav').innerHTML = Object.entries(sections).map(([section, pages]) => `<div class="nav-group">
    <span class="nav-section">${section}</span>
    ${pages.map(item => `<button type="button" class="${shortcuts[item] ? 'quick' : 'extra'} ${item === page ? 'active' : ''}" data-page="${item}"${item === page ? ' aria-current="page"' : ''}>
      ${icon(item)}<span>${item}</span><b>${shortcuts[item] || item}</b>
    </button>`).join('')}
  </div>`).join('');
  $('nav').classList.remove('expanded');
  $('nav').insertAdjacentHTML('beforeend', `<button id="more" aria-expanded="false" class="${shortcuts[page] ? '' : 'active'}">${icon('Mais')}Mais</button>`);
  const html = page === 'Visão geral' ? dashboard() : page === 'Resumo anual' ? annual() : sectionPage(page);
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
    Object.assign(state, {editingIndex: null, searchTerm: '', recordFilter: '', recordPeriod: 'month', page: nextPage});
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
    if (e.target.closest('[data-go]')) {
      navigate(e.target.closest('[data-go]').dataset.go);
      $('entry')?.elements[0].focus();
      return;
    }
    const detail = e.target.closest('[data-details]');
    if (detail) {
      openModal(detail.dataset.module || state.page, Number(detail.dataset.details));
      $('modal').querySelector('[data-modal-close]').focus();
      return;
    }
    if (e.target.dataset.edit !== undefined) {
      state.editingIndex = Number(e.target.dataset.edit);
      render();
      $('entry').elements[0].focus();
      return;
    }
    if (e.target.dataset.delete !== undefined) return deleteRecord(Number(e.target.dataset.delete));
    if (e.target.id === 'import-statement') return $('statement-file').click();
    if (e.target.id === 'export-year') return exportYear();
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
  $('month').addEventListener('change', () => {
    $('month').value ||= today().slice(0, 7); // o botão "Limpar" do calendário deixa o campo vazio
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
  $('new-entry').addEventListener('click', () => {
    navigate('Movimentações');
    $('entry').elements[0].focus();
  });
  $('privacy').addEventListener('click', () => {
    state.hidden = !state.hidden;
    $('privacy').textContent = state.hidden ? 'Mostrar valores' : 'Ocultar valores';
    $('privacy').setAttribute('aria-pressed', String(state.hidden));
    render();
  });
}
