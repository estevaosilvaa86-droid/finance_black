// Funções pequenas sem estado: formatação, datas, texto seguro e ícones.

export const $ = id => document.getElementById(id);

export const MAX_AMOUNT = 100000000000; // o mesmo teto que o servidor aceita

export const money = v => Number(v).toLocaleString('pt-BR', {style: 'currency', currency: 'BRL'});

// Todo texto vindo dos dados passa por esc() antes de entrar em innerHTML.
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

// Somas em centavos inteiros: evita o erro de arredondamento do ponto flutuante
// (0,1 + 0,2 ≠ 0,3). Só a conversão final volta para reais.
export const cents = v => Math.round(Number(v) * 100);
export const sumReais = (list, pick) => list.reduce((total, x) => total + cents(pick(x)), 0) / 100;

export const dateBR = value => esc(value).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1');
export const today = () => new Date().toLocaleDateString('sv-SE');
export const percent = (value, digits = 1) => value.toLocaleString('pt-BR', {style: 'percent', maximumFractionDigits: digits});
export const daysUntil = (iso, from) => Math.round((Date.parse(iso) - Date.parse(from)) / 86400000);
export const plural = (n, one, many) => n === 1 ? one : many;

// Compara textos sem acento, maiúsculas nem espaços repetidos.
export const fold = s => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');

// Soma meses a uma data ISO, mantendo o dia (ou o último dia do mês, se não existir).
export function addMonths(iso, n) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const last = new Date(y, m - 1 + n + 1, 0).getDate();
  return new Date(y, m - 1 + n, Math.min(d, last)).toLocaleDateString('sv-SE');
}

export const monthEnd = month => {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).toLocaleDateString('sv-SE');
};
export const shiftMonth = (month, n) => addMonths(`${month}-01`, n).slice(0, 7);

const paths = {
  'Visão geral': 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  'Resumo anual': 'M3 21h18M5 17v-5M12 17V3M19 17V8',
  'Salário': 'M3 7h18v13H3zM3 7l14-4v4M21 12h-6v4h6',
  'Movimentações': 'M3 7h18l-4-4M21 17H3l4 4',
  'Cartões': 'M2 5h20v14H2zM2 10h20M6 15h4',
  'Contas fixas': 'M3 5h18v16H3zM3 10h18M8 3v4M16 3v4M8 15h3',
  'Dívidas': 'M5 3h14v18l-4-2-3 2-3-2-4 2zM9 8h6M9 13h4',
  'Metas': 'M20 12a8 8 0 1 1-8-8M16 12a4 4 0 1 1-4-4M12 12l9-9M21 7V3h-4',
  'Investimentos': 'M3 18l7-7 4 4 7-10M15 5h6v6',
  'Orçamentos': 'M12 3v9h9M21 12a9 9 0 1 1-9-9',
  'Calendário': 'M3 5h18v16H3zM3 10h18M8 3v4M16 3v4M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01',
  'Plano do mês': 'M9 11l3 3L22 4M21 12v8H4V4h11',
  'Quitar dívidas': 'M3 5l7 7 4-4 7 9M21 11v6h-6',
  Novo: 'M12 5v14M5 12h14',
  pending: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  Mais: 'M3 6h18M3 12h18M3 18h18',
  green: 'M5 19L19 5M6 5h13v13', red: 'M5 5l14 14M6 19h13V6'
};
export const icon = key => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key] || paths.Salário}"/></svg>`;

// Ícone por categoria, com a chave no formato de fold().
const categoryPaths = {
  alimentacao: 'M6 3v7a3 3 0 0 0 6 0V3M9 3v18M18 3c-2 1-3 4-3 8h3zM18 11v10',
  moradia: 'M3 11l9-8 9 8M5 9.5V21h14V9.5M10 21v-6h4v6',
  transporte: 'M4 16V11l2-6h12l2 6v5zM4 11h16M7 16v3M17 16v3M7.5 13.5h.01M16.5 13.5h.01',
  saude: 'M12 21C5 16 3 12.5 3 9a4.5 4.5 0 0 1 9-1 4.5 4.5 0 0 1 9 1c0 3.5-2 7-9 12z',
  educacao: 'M2 9l10-5 10 5-10 5zM6 11v5c3 3 9 3 12 0v-5',
  lazer: 'M4 8h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4zM14 8v10',
  compras: 'M5 8h14l1 13H4zM8.5 8V7a3.5 3.5 0 0 1 7 0v1',
  assinaturas: 'M4 12a8 8 0 0 1 14-5l2 2M20 4v5h-5M20 12a8 8 0 0 1-14 5l-2-2M4 20v-5h5',
  servicos: 'M14 6a4 4 0 0 1 5-3l-2.5 3 1.5 1.5L21 5a4 4 0 0 1-5.5 5L7 19l-2-2 9-8.5z',
  transferencias: paths['Movimentações'],
  salario: paths['Salário'],
  cartoes: paths['Cartões'],
  'contas fixas': paths['Contas fixas'],
  dividas: paths['Dívidas'],
};
export const avatar = (category, income = false) => `<span class="avatar ${income ? 'in' : ''}" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><path d="${categoryPaths[fold(category)] || (income ? paths.green : 'M4 12V4h8l9 9-8 8zM8 8h.01')}"/></svg></span>`;

// Baixa um Blob como arquivo, sem abrir nova aba.
export function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
