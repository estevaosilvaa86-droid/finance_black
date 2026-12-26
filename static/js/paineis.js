// HTML dos painéis: visão geral, calendário, plano do mês e quitação de dívidas.
// Só monta o texto das telas; os cliques são tratados em telas.js.
import {balanceAt, ledger, openBills, payable, rows, state, totals} from './estado.js';
import {balanceChart, breakdown, flowChart, forecastChart} from './graficos.js';
import {
  averageExpense, budgetUsage, distribution, eventsByDay, forecast, goalMonthly, hasReserveGoal, lateBills, monthName, nextActions,
  openDebts, recurringCosts, setupSteps, simulateDebts, spendingGuide, spentByCategory, suggestedBudgets, suggestedPayment,
} from './planejamento.js';
import {
  $, avatar, cents, dateBR, daysUntil, esc, icon, money, monthEnd, percent, plural, shiftMonth, sumReais, today,
} from './util.js';

export function metric(label, value, color, note = '', iconKey = color) {
  return `<div class="metric"><small>${icon(iconKey)}${label}</small><strong class="${color}" data-value="${Number(value) || 0}">${money(value)}</strong>${note}</div>`;
}

function stat(label, value, note, tone = '') {
  return `<div class="stat"><small>${label}</small><strong class="amount ${tone}">${value}</strong><span>${note}</span></div>`;
}

const dayLabel = iso => new Date(`${iso}T12:00`).toLocaleDateString('pt-BR', {weekday: 'long', day: 'numeric', month: 'long'});

// ---- Primeiros passos e orientação ---------------------------------------------

// Vale só neste navegador e não guarda dado financeiro. Se o navegador bloquear
// o armazenamento, o guia continua aparecendo.
const GUIDE_KEY = 'finance-guia-dispensado';
function guideDismissed() {
  try { return localStorage.getItem(GUIDE_KEY) === '1'; } catch { return false; }
}
export function dismissGuide() {
  try { localStorage.setItem(GUIDE_KEY, '1'); } catch { return false; }
  return true;
}

function setupPanel() {
  const steps = setupSteps(), done = steps.filter(x => x.done).length;
  if (done === steps.length || guideDismissed()) return '';
  const current = steps.findIndex(x => !x.done);
  return `<section class="panel setup" aria-labelledby="setup-title">
    <div class="panel-head"><div><h3 id="setup-title">Organize seu dinheiro em 5 passos</h3>
      <p class="muted">${done} de ${steps.length} concluídos</p></div>
      <button type="button" class="link" id="dismiss-guide">Dispensar</button></div>
    <ol class="steps">${steps.map((step, i) => `<li class="${step.done ? 'done' : i === current ? 'current' : ''}">
      <span class="step-mark" aria-hidden="true">${step.done ? '✓' : i + 1}</span>
      <div><strong>${step.title}${step.done ? '<span class="sr-only"> (concluído)</span>' : ''}</strong><small>${step.detail}</small></div>
      ${step.done ? '' : `<button type="button" data-go="${step.page}" data-new class="${i === current ? 'primary' : ''}">${step.label}</button>`}
    </li>`).join('')}</ol></section>`;
}

function actionsPanel(month) {
  if (month !== today().slice(0, 7)) return '';
  const actions = nextActions(month);
  return `<section class="panel actions"><h3>O que fazer agora</h3>
    ${actions.length ? `<ul class="action-list">${actions.map(x => `<li class="${x.tone}">
      <span class="action-mark" aria-hidden="true">${x.tone === 'info' ? 'i' : '!'}</span>
      <div><strong>${esc(x.title)}</strong><small>${x.detail}${x.value === undefined ? '' : ` <b class="amount">${money(x.value)}</b>`}</small></div>
      <button type="button" data-go="${x.page}">${x.label}</button></li>`).join('')}</ul>`
    : '<p class="muted">Nada urgente: contas em dia e gastos dentro do limite.</p>'}</section>`;
}

function guideLines(guide) {
  const line = (label, value, sign = '−') => `<li><span>${label}</span><b class="amount">${sign} ${money(value)}</b></li>`;
  return `<ul class="sum-list">
    ${line(guide.estimated ? 'Renda estimada pelo mês anterior' : 'Renda do mês', guide.income, '+')}
    ${line('Já gasto', guide.spent)}
    ${line('Contas a pagar até o fim do mês', guide.bills)}
    ${line('Parcela mensal das metas', guide.goals)}
    <li class="total"><span>Livre para gastar</span><b class="amount ${guide.free < 0 ? 'red' : ''}">${money(guide.free)}</b></li>
  </ul>${guide.limited ? '<p class="muted">O valor foi limitado ao saldo que sobra depois das contas.</p>' : ''}`;
}

function guidePanel(month) {
  const guide = spendingGuide(month);
  if (!guide) return '';
  if (!guide.income) {
    return `<section class="panel guide"><h3>Livre para gastar</h3>
      <p class="muted">Registre sua renda para saber quanto dá para gastar por dia sem apertar o fim do mês.</p>
      <button type="button" data-go="Salário" data-new>Adicionar renda</button></section>`;
  }
  const headline = guide.free < 0
    ? `<p class="guide-value red"><b class="amount">${money(-guide.free)}</b> <span>faltando no mês</span></p>`
    : guide.days
      ? `<p class="guide-value"><b class="amount">${money(guide.perDay)}</b> <span>por dia, até o dia ${monthEnd(month).slice(8)}</span></p>`
      : `<p class="guide-value"><b class="amount">${money(guide.free)}</b> <span>no mês</span></p>`;
  return `<section class="panel guide"><h3>Livre para gastar</h3>${headline}${guideLines(guide)}</section>`;
}

// ---- Painéis do início --------------------------------------------------------

export function portfolioCards() {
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

export function budgetPanel(month, compact) {
  const budgets = budgetUsage(month);
  if (!budgets.length) {
    return compact ? `<section class="panel budgets"><h3>Orçamento do mês</h3><p class="muted">Defina limites de gasto por categoria e acompanhe aqui quanto ainda pode gastar.</p><button data-go="Orçamentos" data-new>Criar orçamento</button></section>` : '';
  }
  const items = budgets.map(({name, used, limit, pct, level}) => {
    const note = used > limit ? `Excedido em ${money((cents(used) - cents(limit)) / 100)}` : `Restam ${money((cents(limit) - cents(used)) / 100)}`;
    return `<div class="category budget ${level}"><div><span>${esc(name)}</span> <strong>${pct}%</strong></div>
      <div class="track"><div class="fill ${level}" style="width:${Math.min(100, pct)}%"></div></div>
      <small class="amount">${money(used)} de ${money(limit)} · ${note}</small></div>`;
  }).join('');
  return compact
    ? `<section class="panel budgets"><h3>Orçamento do mês</h3>${items}<button data-go="Orçamentos">Gerenciar orçamentos</button></section>`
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
  const avgExpense = averageExpense(month);
  const reserve = avgExpense > 0 ? Math.max(0, balance + invested) / avgExpense : null;
  const reserveTone = reserve === null ? '' : reserve >= 6 ? 'green' : reserve >= 3 ? 'pending' : 'red';
  return `<section class="panel health" aria-labelledby="health-title">
    <h3 id="health-title">Saúde financeira</h3>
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
    <h3>Próximos vencimentos</h3>
    ${overdue.length ? `<p class="alert">${overdue.length} ${plural(overdue.length, 'conta', 'contas')} em atraso, somando <b class="amount">${money(sumReais(overdue, x => x.Valor))}</b>.</p>` : ''}
    ${bills.slice(0, 5).map(x => `<button class="item" data-details="${x._index}" data-module="${esc(x._module)}">
      ${avatar(x._module)}<span>${esc(x.n)}<small class="${x.Vencimento < day ? 'red' : x.Vencimento === day ? 'pending' : ''}">${dateBR(x.Vencimento)} · ${when(x)}</small></span>
      <strong class="amount">${money(x.Valor)}</strong></button>`).join('') || '<p class="muted">Nenhuma conta ou dívida pendente.</p>'}
    <button data-go="Calendário">Abrir calendário</button>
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
        <td><span class="with-avatar">${avatar(x.Categoria, income)}${details ? `<button class="link" data-details="${x._index}" data-module="${esc(x._module)}">${esc(x.Descrição)}</button>` : `<span>${esc(x.Descrição)}</span>`}</span></td>
        <td>${esc(x.Categoria)}</td><td>${dateBR(x.Data)}</td>
        <td class="${income ? 'green' : ''}">${income ? '+' : '−'} ${money(x.Valor)}</td>
      </tr>`;
    }).join('')}</tbody></table></div>`;
}

// Com prazo, mostra quanto guardar por mês para chegar lá.
function goalPace(goal) {
  if (!goal.Prazo || cents(goal['Valor guardado']) >= cents(goal['Valor alvo'])) return '';
  if (goal.Prazo < today()) return ` · <span class="red">Prazo encerrado em ${dateBR(goal.Prazo)}</span>`;
  return ` · Guarde ${money(goalMonthly(goal))}/mês até ${dateBR(goal.Prazo)}`;
}

export function goalProgress(goal) {
  const saved = Number(goal['Valor guardado']), target = Number(goal['Valor alvo']);
  const pct = target > 0 ? Math.floor(saved / target * 100) : 0;
  const remaining = target <= 0 ? 'Defina um valor alvo' : saved >= target ? 'Meta atingida' : 'Faltam ' + money((cents(target) - cents(saved)) / 100);
  return `<div class="category"><div><span>${esc(goal.Objetivo)}</span> <strong>${pct}%</strong></div>
    <div class="track"><div class="fill ${pct >= 100 ? 'done' : ''}" style="width:${Math.min(100, pct)}%"></div></div>
    <small class="amount">${money(saved)} de ${money(target)} · ${remaining}${goalPace(goal)}</small></div>`;
}

// Atalho para criar a reserva de emergência com 6 meses do gasto médio.
export const reserveTarget = month => Math.ceil(averageExpense(month) * 6 / 100) * 100;
export function reserveSuggestion(month) {
  if (!averageExpense(month) || hasReserveGoal()) return '';
  return `<section class="panel callout"><div><h3>Comece pela reserva de emergência</h3>
    <p class="muted">Seis meses do seu gasto médio somam <b class="amount">${money(reserveTarget(month))}</b>. Esse dinheiro cobre imprevistos sem recorrer a empréstimo.</p></div>
    <button type="button" id="create-reserve">Criar esta meta</button></section>`;
}

function quickActions() {
  const actions = [['Nova despesa', 'red', 'data-quick="Despesa"'], ['Nova receita', 'green', 'data-quick="Receita"'],
    ['Pagar conta', 'Contas fixas', 'data-go="Calendário"'], ['Plano do mês', 'Plano do mês', 'data-go="Plano do mês"']];
  return `<div class="quick-actions">${actions.map(([label, key, target]) =>
    `<button type="button" ${target}>${icon(key)}<span>${label}</span></button>`).join('')}</div>`;
}

export function dashboard() {
  const m = $('month').value,
    [r, d] = totals(m),
    all = ledger(),
    balance = balanceAt(all, m),
    year = m.slice(0, 4),
    months = Array.from({length: 12}, (_, i) => totals(year + '-' + String(i + 1).padStart(2, '0'))),
    cats = [...spentByCategory(m, all).values()].map(x => [x.name, x.value / 100]);
  const recent = all.filter(x => x.Data.startsWith(m)).sort((a, b) => b.Data.localeCompare(a.Data)).slice(0, 6);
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
  const guidance = guidePanel(m) + actionsPanel(m), setup = setupPanel();
  // Conta recém-criada: só o guia e os atalhos, sem uma página de painéis vazios.
  const isNew = setup && !setupSteps().some(x => x.done);
  return `${setup}
  <div class="cards overview">
    ${metric('Saldo disponível', balance, 'accent', change(balance, balanceAt(all, previous)))}
    ${metric('Receitas do mês', r, 'green', change(r, pr))}
    ${metric('Despesas do mês', d, 'red', change(d, pd, false))}
  </div>
  ${quickActions()}
  ${isNew ? '' : `${guidance ? `<div class="dashgrid even">${guidance}</div>` : ''}
  <div class="dashgrid even">
    ${deadlinesPanel(today())}
    ${budgetPanel(m, true)}
  </div>
  <div class="dashgrid">
    <section class="panel">
      <h3>Últimos lançamentos</h3>${recentTable(recent)}
      <button data-go="Movimentações">Ver movimentações</button>
    </section>
    <div class="panel"><h3>Despesas por categoria</h3>${breakdown(cats, d)}</div>
  </div>
  ${healthPanel(m, all, r, d)}
  <div class="dashgrid">
    <div class="panel"><h3>Saldo nos últimos 6 meses</h3>${balanceChart(all, m)}</div>
    <section class="panel goals"><h3>Metas financeiras${saved ? ` <span class="amount">${money(saved)} guardados</span>` : ''}</h3>
      ${rows('Metas').map(goalProgress).join('') || '<p class="muted">Comece cadastrando uma meta.</p>'}
      <button data-go="Metas">Gerenciar metas</button>
    </section>
  </div>
  <div class="panel"><h3>Fluxo financeiro de ${year}</h3><div class="legend"><span><i class="income"></i>Receitas</span><span><i class="expense"></i>Despesas</span></div>${flowChart(months)}</div>`}
`;
}

// ---- Calendário ------------------------------------------------------------------

const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const isIncome = x => x.Tipo === 'Receita';

function agendaItem(x) {
  const income = isIncome(x), overdue = x.open && x.Vencimento < today();
  const note = x.open ? (overdue ? 'Em atraso' : 'A pagar') : income ? 'Recebido' : 'Pago';
  const content = `${avatar(x.Categoria, income)}<span>${esc(x.name)}<small class="${overdue ? 'red' : x.open ? 'pending' : ''}">${esc(x.Categoria)} · ${note}</small></span>
    <strong class="amount ${income ? 'green' : ''}">${income ? '+' : '−'} ${money(x.Valor)}</strong>`;
  return payable.includes(x._module)
    ? `<button class="item" data-details="${x._index}" data-module="${esc(x._module)}">${content}</button>`
    : `<div class="item">${content}</div>`;
}

function dayCell(date, list) {
  const net = list.reduce((sum, x) => sum + (isIncome(x) ? 1 : -1) * cents(x.Valor), 0) / 100;
  const marks = Object.entries({income: list.some(isIncome), expense: list.some(x => !x.open && !isIncome(x)), open: list.some(x => x.open)})
    .filter(([, present]) => present).map(([name]) => `<i class="${name}"></i>`).join('');
  const label = `${dayLabel(date)}: ${list.length ? `${list.length} ${plural(list.length, 'item', 'itens')}` : 'nada registrado'}${list.some(x => x.open) ? ', com conta a pagar' : ''}`;
  return `<button type="button" data-day="${date}" class="${date === today() ? 'is-today' : ''}" aria-pressed="${date === state.calendarDay}" aria-label="${label}">
    <span>${Number(date.slice(8))}</span>${marks && `<em>${marks}</em>`}
    ${list.length ? `<small class="amount ${net > 0 ? 'green' : ''}">${net > 0 ? '+' : net < 0 ? '−' : ''}${Math.abs(net).toLocaleString('pt-BR', {maximumFractionDigits: 0})}</small>` : ''}</button>`;
}

export function calendarPage() {
  const month = $('month').value, events = eventsByDay(month), selected = state.calendarDay;
  const series = forecast(month), last = series.at(-1).value, isCurrent = month === today().slice(0, 7);
  // No mês atual interessa o que ainda vem, não os dias que já passaram.
  const lowest = series.filter(x => !isCurrent || x.date >= today()).reduce((a, b) => b.value < a.value ? b : a);
  const late = isCurrent ? lateBills(month) : [];
  const open = [...late, ...[...events.values()].flat().filter(x => x.open)];
  const agenda = selected ? [[selected, events.get(selected) || []]] : [...events];
  return `<div class="cards">
    ${metric('A pagar até o fim do mês', sumReais(open, x => x.Valor), 'pending', `<small>${open.length} ${plural(open.length, 'conta em aberto', 'contas em aberto')}</small>`, 'Contas fixas')}
    ${metric(`Menor saldo, no dia ${Number(lowest.date.slice(8))}`, lowest.value, lowest.value < 0 ? 'red' : 'green', `<small>${lowest.value < 0 ? 'Adie gastos ou renegocie um vencimento' : 'O saldo não fica negativo'}</small>`)}
    ${metric('Saldo no último dia', last, last < 0 ? 'red' : 'accent', '<small>Com as contas em aberto pagas</small>', 'Salário')}
  </div>
  <div class="dashgrid">
    <section class="panel"><h3>Calendário do mês</h3>
      <div class="calendar"><div class="weekdays" aria-hidden="true">${WEEKDAYS.map(x => `<span>${x}</span>`).join('')}</div>
      <div class="days" style="--first:${new Date(`${month}-01T12:00`).getDay() + 1}">${series.map(({date}) => dayCell(date, events.get(date) || [])).join('')}</div></div>
      <div class="legend"><span><i class="income"></i>Entrada</span><span><i class="expense"></i>Saída paga</span><span><i class="open"></i>A pagar</span></div>
    </section>
    <section class="panel agenda"><div class="panel-head"><h3>${selected ? dayLabel(selected) : 'Agenda do mês'}</h3>
      ${selected ? '<button type="button" class="link" data-day="">Ver o mês todo</button>' : ''}</div>
      <div class="agenda-list">${late.length && !selected ? `<h4 class="red">Em atraso de meses anteriores</h4>${late.map(agendaItem).join('')}` : ''}${agenda.map(([date, list]) => `${selected ? '' : `<h4>${dayLabel(date)}</h4>`}${list.map(agendaItem).join('') || '<p class="muted">Nada registrado neste dia.</p>'}`).join('') || (late.length ? '' : '<p class="muted">Nenhum lançamento ou conta neste mês.</p>')}</div>
    </section>
  </div>
  <section class="panel"><h3>Saldo dia a dia</h3>${forecastChart(series, today())}
    <p class="muted">A previsão paga cada conta em aberto no vencimento. Rendas futuras só entram depois de registradas.</p></section>`;
}

// ---- Plano do mês -------------------------------------------------------------------

function distributionPanel(month) {
  const income = totals(month)[0];
  const body = income ? `<div class="groups">${distribution(month).map(x => {
    const off = x.name === 'Futuro' ? x.pct < x.share : x.pct > x.share;
    return `<div class="group"><div class="group-head"><strong>${x.name}</strong><span class="${off ? 'red' : 'green'}">${x.pct}% <small>de ${x.share}%</small></span></div>
      <div class="track target" style="--target:${x.share}%"><div class="fill ${off ? 'over' : 'done'}" style="width:${Math.min(100, x.pct)}%"></div></div>
      <small><b class="amount">${money(x.used)}</b> · referência <b class="amount">${money(x.target)}</b></small><p class="muted">${x.about}</p></div>`;
  }).join('')}</div>
    <p class="muted">"Futuro" inclui a renda que ainda não foi gasta. Para mudar o grupo de uma categoria, edite o orçamento dela.</p>`
    : '<p class="muted">Registre a renda deste mês para ver a divisão.</p>';
  return `<section class="panel"><h3>Para onde vai sua renda (50/30/20)</h3>${body}</section>`;
}

function recurringPanel(month) {
  const list = recurringCosts(month), total = sumReais(list, x => x.value);
  const income = totals(month)[0] || totals(shiftMonth(month, -1))[0];
  return `<section class="panel recurring"><h3>Custos que se repetem todo mês</h3>
    ${list.length ? `<p class="guide-value"><b class="amount">${money(total)}</b> <span>por mês${income ? `, ${percent(total / income, 0)} da renda` : ''}</span></p>
      <p class="muted">Em um ano, <b class="amount">${money(cents(total) * 12 / 100)}</b>. Cancele o que você não usa.</p>
      ${list.map(x => `<div class="item"><span>${esc(x.name)}<small>${x.source}</small></span><strong class="amount">${money(x.value)}</strong></div>`).join('')}`
    : '<p class="muted">Marque uma conta fixa como recorrente. Gastos iguais em 3 meses também aparecem aqui sozinhos.</p>'}
    <button data-go="Contas fixas">Ver contas fixas</button></section>`;
}

function suggestionsPanel(month) {
  const list = suggestedBudgets(month);
  if (!list.length) return budgetPanel(month, true);
  return `<section class="panel suggestions"><h3>Limites sugeridos</h3>
    <p class="muted">Calculados pela sua média dos últimos meses, em categorias que ainda não têm limite.</p>
    ${list.map(x => `<div class="item">${avatar(x.name)}<span>${esc(x.name)}</span><strong class="amount">${money(x.limit)}</strong></div>`).join('')}
    <button type="button" id="apply-budgets">Criar ${list.length} ${plural(list.length, 'limite', 'limites')}</button></section>`;
}

export function planPage() {
  const month = $('month').value, guide = guidePanel(month);
  const pair = (a, b) => `<div class="dashgrid even">${a}${b}</div>`;
  return guide
    ? pair(guide, suggestionsPanel(month)) + distributionPanel(month) + recurringPanel(month)
    : distributionPanel(month) + pair(recurringPanel(month), suggestionsPanel(month));
}

// ---- Quitar dívidas -------------------------------------------------------------------

function strategyCard(title, about, result, best) {
  return `<section class="panel strategy"><div class="panel-head"><h3>${title}</h3>${best ? '<span class="tag">Menos juros</span>' : ''}</div>
    <p class="muted">${about}</p>
    <p class="guide-value"><b>${result.months} ${plural(result.months, 'mês', 'meses')}</b> <span>até ${monthName(today(), result.months - 1)}</span></p>
    <p class="muted">Juros no período: <b class="amount">${money(result.interest)}</b></p>
    <ol class="payoff">${result.paid.map(x => `<li><span>${esc(x.name)}${x.rate ? `<small>${x.rate.toLocaleString('pt-BR')}% ao mês</small>` : ''}</span><strong>${monthName(today(), x.month - 1)}</strong></li>`).join('')}</ol></section>`;
}

export function debtPage() {
  const debts = openDebts();
  if (!debts.length) {
    return `<section class="panel"><h3>Nenhuma dívida em aberto</h3><p class="muted">Se você tem empréstimo, financiamento ou fatura atrasada, cadastre o valor e os juros para montar um plano.</p>
      <button data-go="Dívidas" data-new>Cadastrar dívida</button></section>`;
  }
  const payment = Number(state.debtPayment) || suggestedPayment(debts);
  const avalanche = simulateDebts(debts, payment, 'avalanche'), snowball = simulateDebts(debts, payment, 'snowball');
  const missingRate = debts.filter(x => !x.rate).length;
  const total = debts.reduce((sum, x) => sum + x.left, 0) / 100;
  const result = avalanche && snowball
    ? `<div class="dashgrid even">
      ${strategyCard('Avalanche', 'Paga primeiro a dívida com o maior juro.', avalanche, avalanche.interest < snowball.interest)}
      ${strategyCard('Bola de neve', 'Paga primeiro a menor dívida, para ver resultado logo.', snowball, false)}
    </div>`
    : '<section class="panel"><p class="alert">Esse valor não quita as dívidas: os juros crescem mais rápido que os pagamentos. Aumente o valor ou negocie uma taxa menor.</p></section>';
  return `<section class="panel debt-setup"><h3>Quanto você pode pagar por mês?</h3>
      <p class="muted">Você deve <b class="amount">${money(total)}</b> a ${debts.length} ${plural(debts.length, 'credor', 'credores')}.</p>
      <form id="debt-form"><label>Pagamento mensal (R$)<input class="amount" name="payment" type="number" inputmode="decimal" min="1" max="100000000000" step="0.01" required value="${payment}"></label><button class="primary">Calcular</button></form>
      ${missingRate ? `<p class="muted">${missingRate} ${plural(missingRate, 'dívida está', 'dívidas estão')} sem juros informados. Edite em Dívidas para um cálculo mais fiel.</p>` : ''}
    </section>${result}
    <p class="muted">Simulação: soma as dívidas por credor, aplica os juros todo mês e usa o pagamento inteiro em ordem. Confira parcelas mínimas, multas e contratos com cada credor.</p>`;
}
