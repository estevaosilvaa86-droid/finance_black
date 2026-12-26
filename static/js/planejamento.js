// Contas que transformam os lançamentos em decisões: quanto dá para gastar, o
// que vence, onde cortar e como quitar dívidas. Sem acesso ao DOM.
import {balanceAt, ledger, openBills, rows, totals} from './estado.js';
import {addMonths, cents, daysUntil, fold, monthEnd, shiftMonth, sumReais, today} from './util.js';

const isExpenseIn = month => x => x.Tipo === 'Despesa' && x.Data.startsWith(month);
export const billName = x => x.Descrição || x.Credor || x.Cartão;

// ---- Orçamentos ---------------------------------------------------------------

// Gasto do mês por categoria, em centavos. A chave ignora acento e maiúsculas.
export function spentByCategory(month, entries = ledger()) {
  const spent = new Map();
  for (const x of entries.filter(isExpenseIn(month))) {
    const key = fold(x.Categoria), item = spent.get(key) || {name: x.Categoria, value: 0};
    item.value += cents(x.Valor);
    spent.set(key, item);
  }
  return spent;
}

export function budgetUsage(month) {
  const spent = spentByCategory(month);
  return rows('Orçamentos').map(b => {
    const used = (spent.get(fold(b.Categoria))?.value || 0) / 100, limit = Number(b['Valor limite']);
    const pct = limit > 0 ? Math.floor(used / limit * 100) : 0; // para baixo: 99,6% não vira 100%
    return {name: b.Categoria, used, limit, pct, level: used > limit ? 'over' : pct >= 80 ? 'warn' : ''};
  });
}

// Meses com despesas entre os 3 anteriores: a base das médias.
const pastMonths = month => [1, 2, 3].map(n => shiftMonth(month, -n)).filter(m => totals(m)[1] > 0);

export function averageExpense(month) {
  const months = pastMonths(month);
  return months.length ? sumReais(months, m => totals(m)[1]) / months.length : 0;
}

function averageByCategory(month) {
  const months = pastMonths(month), sums = new Map(), entries = ledger().filter(x => x._module === 'Movimentações');
  for (const m of months) {
    for (const [key, {name, value}] of spentByCategory(m, entries)) {
      const item = sums.get(key) || {name, value: 0};
      item.value += value / months.length;
      sums.set(key, item);
    }
  }
  return sums;
}

// Limites sugeridos pela média recente, arredondados para a dezena de cima.
export function suggestedBudgets(month) {
  const existing = new Set(rows('Orçamentos').map(x => fold(x.Categoria)));
  return [...averageByCategory(month)].filter(([key, item]) => key && item.value > 0 && !existing.has(key))
    .sort((a, b) => b[1].value - a[1].value).slice(0, 6)
    .map(([, item]) => ({name: item.name, limit: Math.ceil(item.value / 1000) * 10}));
}

// ---- Metas ----------------------------------------------------------------------

// Quanto guardar por mês para a meta chegar ao alvo no prazo.
export function goalMonthly(goal, day = today()) {
  const missing = cents(goal['Valor alvo']) - cents(goal['Valor guardado']);
  if (!goal.Prazo || goal.Prazo < day || missing <= 0) return 0;
  const [y1, m1] = day.split('-').map(Number), [y2, m2] = goal.Prazo.split('-').map(Number);
  return Math.ceil(missing / Math.max(1, (y2 - y1) * 12 + (m2 - m1))) / 100;
}

export const hasReserveGoal = () => rows('Metas').some(x => fold(x.Objetivo).includes('reserva'));

// ---- Livre para gastar ------------------------------------------------------------

const billsUntil = month => sumReais(openBills().filter(x => String(x.Vencimento ?? '') <= monthEnd(month)), x => x.Valor);

// Renda do mês menos o que já saiu, o que ainda vence e o combinado para as
// metas. Antes de a renda entrar, usa a do mês anterior como estimativa. Nunca
// passa do saldo que sobra depois das contas. Meses encerrados devolvem null.
export function spendingGuide(month, day = today()) {
  const current = day.slice(0, 7);
  if (month < current) return null;
  const [received, spent] = totals(month);
  const previous = received ? 0 : totals(shiftMonth(month, -1))[0];
  const income = received || previous, estimated = !received && previous > 0;
  const bills = billsUntil(month), goals = sumReais(rows('Metas'), goal => goalMonthly(goal, day));
  const flow = cents(income) - cents(spent) - cents(bills) - cents(goals);
  const cap = cents(balanceAt(ledger(), month)) - cents(bills);
  const limited = !estimated && cap < flow;
  const free = limited ? cap : flow;
  const days = month === current ? daysUntil(monthEnd(month), day) + 1 : null;
  return {income, estimated, spent, bills, goals, limited, days, free: free / 100,
    perDay: days && free > 0 ? Math.floor(free / days) / 100 : 0};
}

// ---- Regra 50/30/20 ----------------------------------------------------------------

export const GROUPS = {
  Necessidades: {share: 50, about: 'Moradia, mercado, saúde, transporte e contas'},
  Desejos: {share: 30, about: 'Lazer, compras, assinaturas e o que dá para adiar'},
  Futuro: {share: 20, about: 'Poupar, investir e quitar dívidas'},
};
const NEEDS = ['alimentacao', 'moradia', 'transporte', 'saude', 'educacao', 'servicos', 'contas fixas', 'mercado', 'impostos'];
const FUTURE = ['dividas', 'investimentos', 'poupanca', 'reserva', 'reserva de emergencia'];

// O grupo escolhido no orçamento da categoria vale mais que o padrão.
export function groupOf(category) {
  const key = fold(category);
  const chosen = rows('Orçamentos').find(x => x.Grupo && fold(x.Categoria) === key)?.Grupo;
  return chosen || (NEEDS.includes(key) ? 'Necessidades' : FUTURE.includes(key) ? 'Futuro' : 'Desejos');
}

// O que sobra da renda conta em "Futuro": ainda pode ser guardado.
export function distribution(month) {
  const [income, expense] = totals(month);
  const used = {Necessidades: 0, Desejos: 0, Futuro: Math.max(0, cents(income) - cents(expense))};
  for (const {name, value} of spentByCategory(month).values()) used[groupOf(name)] += value;
  return Object.entries(GROUPS).map(([name, {share, about}]) => ({
    name, share, about, used: used[name] / 100, target: Math.round(cents(income) * share / 100) / 100,
    pct: income > 0 ? Math.round(used[name] / cents(income) * 100) : 0,
  }));
}

// ---- Custos que se repetem --------------------------------------------------------

// Contas fixas marcadas como recorrentes e despesas que aparecem uma vez por mês,
// com valor parecido, em pelo menos 3 dos últimos 4 meses.
export function recurringCosts(month) {
  const found = new Map(), since = shiftMonth(month, -1);
  for (const x of rows('Contas fixas')) {
    const key = fold(x.Descrição), due = String(x.Vencimento ?? '');
    if (x.Recorrente !== 'Sim' || due.slice(0, 7) < since || found.get(key)?.due > due) continue;
    found.set(key, {name: x.Descrição, value: Number(x.Valor), due, source: 'Conta fixa'});
  }
  const from = shiftMonth(month, -3), groups = new Map();
  for (const x of rows('Movimentações')) {
    const key = fold(x.Descrição), m = String(x.Data ?? '').slice(0, 7);
    if (x.Tipo !== 'Despesa' || m < from || m > month || found.has(key)) continue;
    groups.set(key, [...(groups.get(key) || []), x]);
  }
  for (const [key, list] of groups) {
    const months = new Set(list.map(x => x.Data.slice(0, 7))), values = list.map(x => Number(x.Valor));
    if (months.size < 3 || months.size !== list.length || Math.max(...values) > Math.min(...values) * 1.2) continue;
    const last = list.reduce((a, b) => a.Data > b.Data ? a : b);
    found.set(key, {name: last.Descrição, value: Number(last.Valor), due: last.Data, source: 'Detectado nos lançamentos'});
  }
  return [...found.values()].sort((a, b) => b.value - a.value);
}

// ---- Calendário e saldo previsto -----------------------------------------------------

const asEvent = x => ({...x, name: billName(x), Tipo: 'Despesa', Categoria: x._module, open: true});

// Contas em aberto que venceram antes do mês.
export const lateBills = month => openBills().filter(x => String(x.Vencimento ?? '') < `${month}-01`).map(asEvent);

// Tudo que acontece no mês, realizado ou em aberto, agrupado por dia.
export function eventsByDay(month) {
  const events = new Map();
  const add = (date, event) => events.set(date, [...(events.get(date) || []), event]);
  for (const x of ledger().filter(x => x.Data.startsWith(month))) add(x.Data, {...x, name: x.Descrição, open: false});
  for (const x of openBills()) {
    const due = String(x.Vencimento ?? '');
    if (due.startsWith(month)) add(due, asEvent(x));
  }
  return new Map([...events].sort(([a], [b]) => a.localeCompare(b)));
}

// Saldo ao fim de cada dia do mês, supondo que as contas em aberto sejam pagas
// no vencimento e as atrasadas, hoje.
export function forecast(month, day = today()) {
  const entries = ledger(), first = `${month}-01`, change = new Map();
  const move = (date, value) => change.set(date, (change.get(date) || 0) + value);
  let balance = cents(balanceAt(entries, shiftMonth(month, -1)));
  for (const x of entries.filter(x => x.Data.startsWith(month))) move(x.Data, (x.Tipo === 'Receita' ? 1 : -1) * cents(x.Valor));
  for (const x of openBills()) {
    const due = String(x.Vencimento ?? ''), date = due < day ? day : due;
    if (date < first) balance -= cents(x.Valor);
    else move(date, -cents(x.Valor));
  }
  return Array.from({length: Number(monthEnd(month).slice(8))}, (_, i) => {
    const date = `${month}-${String(i + 1).padStart(2, '0')}`;
    balance += change.get(date) || 0;
    return {date, value: balance / 100};
  });
}

// ---- Dívidas ------------------------------------------------------------------------

// Dívidas em aberto somadas por credor (em centavos), com a maior taxa informada.
export function openDebts() {
  const debts = new Map();
  for (const x of openBills().filter(x => x._module === 'Dívidas')) {
    const key = fold(x.Credor), item = debts.get(key) || {name: x.Credor, left: 0, rate: 0};
    item.left += cents(x.Valor);
    item.rate = Math.max(item.rate, Number(x['Juros ao mês']) || 0);
    debts.set(key, item);
  }
  return [...debts.values()].filter(x => x.left > 0);
}

// 10% da dívida mais os juros do mês, arredondado para cima de 50 em 50 reais.
export const suggestedPayment = debts =>
  Math.ceil(debts.reduce((sum, x) => sum + x.left * (.1 + x.rate / 100), 0) / 5000) * 50;

// strategy: 'avalanche' (maior juro primeiro) ou 'snowball' (menor dívida primeiro).
// Devolve null se o pagamento não quita tudo em 50 anos.
export function simulateDebts(debts, payment, strategy) {
  const queue = debts.map(x => ({...x})).sort((a, b) =>
    strategy === 'snowball' ? a.left - b.left : b.rate - a.rate || a.left - b.left);
  const paid = [];
  let interest = 0;
  for (let month = 1; month <= 600; month++) {
    let available = cents(payment);
    for (const debt of queue) {
      const added = Math.round(debt.left * debt.rate / 100);
      debt.left += added;
      interest += added;
    }
    for (const debt of queue) {
      const part = Math.min(available, debt.left);
      if (!part) continue;
      debt.left -= part;
      available -= part;
      if (!debt.left) paid.push({name: debt.name, rate: debt.rate, month});
    }
    if (paid.length === queue.length) return {months: month, interest: interest / 100, paid};
  }
  return null;
}

// ---- Orientação -----------------------------------------------------------------------

export function setupSteps() {
  const moves = rows('Movimentações');
  return [
    {done: rows('Salário').length > 0 || moves.some(x => x.Tipo === 'Receita'), title: 'Registre sua renda',
      detail: 'Salário, extras ou o que você já tem na conta.', page: 'Salário', label: 'Adicionar renda'},
    {done: ['Contas fixas', 'Cartões', 'Dívidas'].some(p => rows(p).length > 0), title: 'Cadastre as contas do mês',
      detail: 'Aluguel, luz, internet e faturas, com o vencimento.', page: 'Contas fixas', label: 'Adicionar conta'},
    {done: moves.some(x => x.Tipo === 'Despesa'), title: 'Anote seus gastos',
      detail: 'Um por um ou importando o extrato do banco.', page: 'Movimentações', label: 'Lançar gastos'},
    {done: rows('Orçamentos').length > 0, title: 'Defina limites por categoria',
      detail: 'O painel avisa quando você chega a 80%.', page: 'Orçamentos', label: 'Criar limite'},
    {done: rows('Metas').length > 0, title: 'Crie uma meta',
      detail: 'Comece pela reserva de emergência.', page: 'Metas', label: 'Criar meta'},
  ];
}

function billActions(month, day) {
  const actions = [], bills = openBills();
  const overdue = bills.filter(x => x.Vencimento < day);
  const soon = bills.filter(x => x.Vencimento >= day && daysUntil(x.Vencimento, day) <= 3);
  const negative = forecast(month, day).find(x => x.date >= day && x.value < 0);
  if (overdue.length) actions.push({tone: 'bad', title: overdue.length === 1 ? `Pague ${billName(overdue[0])}, que está em atraso` : `Pague ${overdue.length} contas em atraso`,
    detail: 'Atraso costuma gerar multa e juros. Total:', value: sumReais(overdue, x => x.Valor), page: 'Calendário', label: 'Ver contas'});
  if (negative) actions.push({tone: 'bad', title: `O saldo pode ficar negativo no dia ${Number(negative.date.slice(8))}`,
    detail: 'Adie um gasto ou renegocie um vencimento. Saldo previsto:', value: negative.value, page: 'Calendário', label: 'Ver previsão'});
  if (soon.length) actions.push({tone: 'warn', title: soon.length === 1 ? `${billName(soon[0])} vence em até 3 dias` : `${soon.length} contas vencem em até 3 dias`,
    detail: 'Separe o dinheiro agora. Total:', value: sumReais(soon, x => x.Valor), page: 'Calendário', label: 'Ver contas'});
  return actions;
}

function spendingActions(month) {
  const actions = budgetUsage(month).filter(x => x.level).sort((a, b) => b.pct - a.pct).slice(0, 2).map(b => b.level === 'over'
    ? {tone: 'bad', title: `${b.name} passou do limite`, detail: 'Segure essa categoria até o mês virar. Excesso:', value: (cents(b.used) - cents(b.limit)) / 100, page: 'Orçamentos', label: 'Ver limites'}
    : {tone: 'warn', title: `${b.name} está em ${b.pct}% do limite`, detail: 'Ainda dá para gastar', value: (cents(b.limit) - cents(b.used)) / 100, page: 'Orçamentos', label: 'Ver limites'});
  const average = averageByCategory(month), limited = new Set(rows('Orçamentos').map(x => fold(x.Categoria)));
  const moves = ledger().filter(x => x._module === 'Movimentações');
  for (const [key, {name, value}] of spentByCategory(month, moves)) {
    const usual = average.get(key)?.value;
    if (usual && !limited.has(key) && value > usual * 1.3 && value - usual >= 5000) {
      actions.push({tone: 'warn', title: `Gasto com ${name} acima do seu normal`, detail: 'Diferença para a média de 3 meses:', value: Math.round(value - usual) / 100, page: 'Orçamentos', label: 'Definir limite'});
    }
  }
  return actions;
}

// Até 4 avisos do mês atual, do mais urgente ao menos urgente. `value` é dinheiro
// e fica separado do texto para poder ser ocultado.
export function nextActions(month, day = today()) {
  if (month !== day.slice(0, 7)) return [];
  const actions = [...billActions(month, day), ...spendingActions(month)];
  if (openDebts().some(x => x.rate > 0)) actions.push({tone: 'info', title: 'Monte um plano para quitar as dívidas',
    detail: 'Compare duas estratégias e veja o mês do último pagamento.', page: 'Quitar dívidas', label: 'Simular'});
  if (averageExpense(month) > 0 && !hasReserveGoal()) actions.push({tone: 'info', title: 'Comece uma reserva de emergência',
    detail: 'O recomendado é ter 6 meses de gastos guardados.', page: 'Metas', label: 'Criar reserva'});
  return actions.slice(0, 4);
}

// "março de 2027", contando `count` meses a partir de `day`.
export function monthName(day, count = 0) {
  const [y, m] = addMonths(day, count).split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('pt-BR', {month: 'long', year: 'numeric'});
}
