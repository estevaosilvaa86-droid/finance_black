// Funções pequenas sem estado: formatação, datas, texto seguro e ícones.

export const $ = id => document.getElementById(id);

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
  Mais: 'M3 6h18M3 12h18M3 18h18',
  green: 'M5 19L19 5M6 5h13v13', red: 'M5 5l14 14M6 19h13V6'
};
export const icon = key => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key] || paths.Salário}"/></svg>`;

// Baixa um Blob como arquivo, sem abrir nova aba.
export function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
