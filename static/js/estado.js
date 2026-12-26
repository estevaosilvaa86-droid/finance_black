// Estado compartilhado da tela e regras sobre os lançamentos, sem acesso ao DOM.
import {addMonths, cents, fold, sumReais} from './util.js';

// Seções e campos do formulário. null = página sem formulário próprio.
export const modules = {
  'Visão geral': null,
  'Salário': ['Descrição', 'Data', 'Valor'],
  'Movimentações': ['Descrição', 'Tipo', 'Categoria', 'Data', 'Valor'],
  'Cartões': ['Cartão', 'Descrição', 'Vencimento', 'Valor', 'Status'],
  'Contas fixas': ['Descrição', 'Vencimento', 'Valor', 'Recorrente', 'Status'],
  'Dívidas': ['Credor', 'Vencimento', 'Valor', 'Juros ao mês', 'Status'],
  'Metas': ['Objetivo', 'Valor alvo', 'Valor guardado', 'Prazo'],
  'Investimentos': ['Ativo', 'Valor aplicado', 'Valor atual'],
  'Orçamentos': ['Categoria', 'Valor limite', 'Grupo'],
  'Resumo anual': null,
  'Calendário': null,
  'Plano do mês': null,
  'Quitar dívidas': null
};
export const sections = {
  'Painel': ['Visão geral', 'Calendário', 'Resumo anual'],
  'Operações': ['Salário', 'Movimentações', 'Cartões', 'Contas fixas', 'Dívidas'],
  'Planejamento': ['Plano do mês', 'Orçamentos', 'Metas', 'Quitar dívidas', 'Investimentos']
};
export const shortcuts = {'Visão geral': 'Início', 'Movimentações': 'Lançamentos', 'Calendário': 'Calendário'};
export const payable = ['Contas fixas', 'Dívidas', 'Cartões'];
export const OPTIONAL_INPUTS = ['Prazo', 'Juros ao mês', 'Grupo'];
export const DEFAULT_CATEGORIES = ['Alimentação', 'Moradia', 'Transporte', 'Saúde', 'Educação', 'Lazer', 'Compras',
  'Assinaturas', 'Serviços', 'Transferências', 'Salário', 'Outros'];

// Um único objeto porque módulos ES não podem reatribuir variáveis importadas.
export const state = {
  db: {},
  // Última versão confirmada pelo servidor: o JSON e o ETag dele.
  saved: {json: '{}', version: undefined},
  email: '',
  page: 'Visão geral',
  hidden: false, // "Ocultar valores" ativo
  editingIndex: null,
  searchTerm: '',
  recordFilter: '',
  recordPeriod: 'month', // 'month' (mês selecionado) ou 'all'
  calendarDay: '', // dia escolhido no calendário; vazio = mês todo
  debtPayment: '', // pagamento mensal simulado em "Quitar dívidas"
  lastView: null
};

export function resetState() {
  Object.assign(state, {
    db: {}, saved: {json: '{}', version: undefined}, email: '', page: 'Visão geral', hidden: false,
    editingIndex: null, searchTerm: '', recordFilter: '', recordPeriod: 'month',
    calendarDay: '', debtPayment: '', lastView: null
  });
}

export const rows = p => Array.isArray(state.db[p]) ? state.db[p] : [];

export function status(p, x) {
  return x.Status || (p === 'Movimentações' ? 'Pago' : 'Pendente');
}

// Todos os lançamentos realizados num formato só: salários, movimentações e
// contas pagas. É a base de saldos, gráficos e da exportação.
export function ledger() {
  return [...rows('Salário').map((x, i) => ({
    Descrição: x.Descrição, Tipo: 'Receita', Categoria: 'Salário', Data: String(x.Data ?? ''),
    Valor: x.Valor, _module: 'Salário', _index: i
  })), ...rows('Movimentações').map((x, i) => ({
    ...x, Data: String(x.Data ?? ''), _module: 'Movimentações', _index: i
  })), ...payable.flatMap(p => rows(p).map((x, i) => ({...x, _module: p, _index: i}))
    .filter(x => status(p, x) === 'Pago').map(x => ({
      Descrição: x.Descrição || x.Credor || x.Cartão, Tipo: 'Despesa', Categoria: x._module,
      Data: String(x.Pagamento || x.Vencimento || ''), Valor: x.Valor, _module: x._module, _index: x._index
    })))];
}

export function totals(month) {
  let r = 0, d = 0;
  ledger().filter(x => x.Data.startsWith(month)).forEach(x => {
    if (x.Tipo === 'Receita') r += cents(x.Valor);
    else d += cents(x.Valor);
  });
  return [r / 100, d / 100];
}

export const salaryMonth = month =>
  sumReais(rows('Salário').filter(x => String(x.Data ?? '').startsWith(month)), x => x.Valor);

export const balanceAt = (entries, month) => entries.filter(x => x.Data.slice(0, 7) <= month)
  .reduce((sum, x) => sum + (x.Tipo === 'Receita' ? 1 : -1) * cents(x.Valor), 0) / 100;

// Contas, faturas e dívidas ainda não pagas.
export function openBills() {
  return payable.flatMap(p => rows(p).map((x, i) => ({...x, _module: p, _index: i, n: x.Descrição || x.Credor || x.Cartão}))
    .filter(x => status(p, x) !== 'Pago'));
}

// Categorias já usadas primeiro, depois as padrão; sem repetir grafias.
export function categoryList() {
  const seen = new Map();
  for (const c of [...rows('Movimentações').map(x => x.Categoria), ...rows('Orçamentos').map(x => x.Categoria), ...DEFAULT_CATEGORIES]) {
    const key = fold(c);
    if (key && !seen.has(key)) seen.set(key, String(c).trim().replace(/\s+/g, ' '));
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

// "mercado " vira "Mercado"; se a categoria já existe com outra grafia, usa a existente.
export function canonicalCategory(text) {
  const clean = String(text ?? '').trim().replace(/\s+/g, ' ');
  const existing = categoryList().find(c => fold(c) === fold(clean));
  return existing || clean.charAt(0).toLocaleUpperCase('pt-BR') + clean.slice(1);
}

// Divide o valor total em parcelas mensais; os centavos que sobram vão nas primeiras.
export function splitInstallments(record, count) {
  const total = cents(record.Valor), base = Math.floor(total / count), rest = total - base * count;
  return Array.from({length: count}, (_, i) => {
    const part = {...record, Descrição: `${record.Descrição} (${i + 1}/${count})`,
      Vencimento: addMonths(record.Vencimento, i), Valor: ((base + (i < rest ? 1 : 0)) / 100).toFixed(2)};
    if (i > 0) {
      part.Status = 'Pendente';
      delete part.Pagamento;
    }
    return part;
  });
}

// Reaplica o que esta sessão mudou (de `base` para `mine`) sobre a versão que
// outra sessão salvou (`theirs`). Registros são comparados pelo conteúdo:
// os excluídos aqui saem de lá, os incluídos aqui entram lá, e uma edição
// conta como as duas coisas. Nada que só a outra sessão mudou é perdido. Se as
// duas mexeram no mesmo registro, o que ficou igual nas duas entra uma vez só;
// o que ficou diferente aparece nas duas versões, para a pessoa escolher.
export function rebase(base, mine, theirs) {
  const key = record => JSON.stringify(record, Object.keys(record).sort());
  const count = list => {
    const counts = new Map();
    for (const record of Array.isArray(list) ? list : []) counts.set(key(record), (counts.get(key(record)) || 0) + 1);
    return counts;
  };
  const result = structuredClone(theirs);
  for (const section of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    const before = count(base[section]), after = count(mine[section]);
    let list = Array.isArray(result[section]) ? result[section] : [];
    const present = count(list);
    let bothChanged = false;
    for (const [k, n] of before) {
      let removals = n - (after.get(k) || 0);
      list = list.filter(record => !(removals > 0 && key(record) === k && removals--));
      if (removals > 0) bothChanged = true;
    }
    for (const record of Array.isArray(mine[section]) ? mine[section] : []) {
      const k = key(record);
      if ((after.get(k) || 0) > (before.get(k) || 0)) {
        after.set(k, after.get(k) - 1);
        if (bothChanged && (present.get(k) || 0) > (before.get(k) || 0)) present.set(k, present.get(k) - 1);
        else list.push(record);
      }
    }
    if (list.length || section in result) result[section] = list;
  }
  return result;
}
