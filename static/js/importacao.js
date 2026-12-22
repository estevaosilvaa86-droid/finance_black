// Importação do extrato bancário (OFX ou CSV), lido só no navegador.
import {save} from './api.js';
import {canonicalCategory, rows, state} from './estado.js';
import {askConfirm, toast} from './interface.js';
import {render} from './telas.js';
import {addMonths, cents, fold, plural} from './util.js';

const CATEGORY_RULES = [
  ['Salário', /salario|folha|pagto sal|proventos/],
  ['Assinaturas', /netflix|spotify|prime video|amazon prime|youtube|icloud|disney|hbo|deezer|google one/],
  ['Alimentação', /mercado|supermerc|padaria|restaurante|ifood|lanchonete|acougue|hortifruti|atacad|assai|carrefour|pao de acucar|rappi/],
  ['Transporte', /uber|\b99\b|posto|combust|ipiranga|shell|estacion|pedagio|sem parar|metro|onibus|bilhete/],
  ['Moradia', /aluguel|condominio|energia|enel|cemig|copel|light|sabesp|agua|internet|vivo|claro|\btim\b|\boi\b|comgas/],
  ['Saúde', /farmacia|drogaria|droga raia|drogasil|hospital|clinica|laboratorio|unimed|amil|odonto/],
  ['Educação', /escola|faculdade|curso|udemy|alura|livraria/],
  ['Lazer', /cinema|ingresso|show|teatro|viagem|hotel|airbnb|steam|playstation/],
  ['Transferências', /\bpix\b|\bted\b|\bdoc\b|transf/],
];
const guessCategory = desc => (CATEGORY_RULES.find(([, rule]) => rule.test(fold(desc))) || ['Outros'])[0];
const MAX_FILE = 2 * 1024 * 1024;
const MAX_ROWS = 5000;

// "1.234,56", "-1234.56" ou "R$ 10,00" viram número.
export function parseAmount(text) {
  let s = String(text).replace(/[^\d,.\-+]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

// Data ISO, ou '' se não for uma data do calendário: uma única data inválida
// faria o servidor recusar todas as gravações seguintes.
export function parseDate(text) {
  const s = String(text).trim();
  let iso = '', m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})/);
  if (m) iso = `${m[1]}-${m[2]}-${m[3]}`;
  else if ((m = s.match(/^(\d{2})\/(\d{2})\/(\d{4}|\d{2})(?!\d)/))) iso = `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2]}-${m[1]}`;
  return iso && addMonths(iso, 0) === iso ? iso : '';
}

function parseOFX(text) {
  return [...text.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|<\/BANKTRANLIST>)/gi)].map(([, block]) => {
    const tag = name => (block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, 'i')) || [])[1]?.trim() || '';
    return {date: parseDate(tag('DTPOSTED')), desc: tag('MEMO') || tag('NAME'), amount: parseAmount(tag('TRNAMT').replace(',', '.'))};
  });
}

// Aceita ; ou , como separador e cabeçalho opcional (Data, Descrição, Valor).
function parseCSV(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return [];
  const sep = (lines[0].match(/;/g) || []).length >= (lines[0].match(/,/g) || []).length ? ';' : ',';
  const split = line => [...line.matchAll(new RegExp(`("([^"]|"")*"|[^${sep}]*)(${sep}|$)`, 'g'))]
    .slice(0, -1).map(m => m[1].replace(/^"|"$/g, '').replace(/""/g, '"').trim());
  const head = split(lines[0]).map(fold);
  const find = re => head.findIndex(h => re.test(h));
  let col = {date: find(/^data|date/), desc: find(/descri|histor|lancamento|estabelec|memo|title|titulo/), amount: find(/^valor|amount|quantia/)};
  const hasHeader = col.date >= 0 && col.amount >= 0;
  if (!hasHeader) col = {date: 0, desc: 1, amount: 2};
  return lines.slice(hasHeader ? 1 : 0).map(split).map(cells => ({
    date: parseDate(cells[col.date] ?? ''), desc: cells[col.desc] ?? '', amount: parseAmount(cells[col.amount] ?? '')
  }));
}

export async function importStatement(file) {
  if (file.size > MAX_FILE) return toast('Arquivo grande demais. Use um extrato de até 2 MB.', 'error');
  const bytes = await file.arrayBuffer();
  let text;
  try {
    text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes); // bancos brasileiros costumam usar este formato
  }
  const valued = (/<OFX>|<STMTTRN>/i.test(text) ? parseOFX(text) : parseCSV(text))
    .filter(t => Number.isFinite(t.amount) && t.amount !== 0);
  const dated = valued.filter(t => t.date), undated = valued.length - dated.length;
  const parsed = dated.slice(0, MAX_ROWS);
  if (!parsed.length) return toast('Nenhum lançamento reconhecido. Confira se o arquivo é um extrato OFX ou CSV.', 'error');
  // Mesmo dia, valor e descrição = lançamento que já existe.
  const key = x => `${x.Data}|${cents(x.Valor)}|${fold(x.Descrição)}`;
  const known = new Set(rows('Movimentações').map(key));
  const fresh = [];
  for (const t of parsed) {
    const record = {Descrição: (t.desc || 'Lançamento importado').slice(0, 500), Tipo: t.amount < 0 ? 'Despesa' : 'Receita',
      Categoria: canonicalCategory(guessCategory(t.desc)), Data: t.date, Valor: Math.round(Math.abs(t.amount) * 100) / 100};
    if (known.has(key(record))) continue;
    known.add(key(record));
    fresh.push(record);
  }
  const skipped = parsed.length - fresh.length;
  if (!fresh.length) return toast(`Todos os ${parsed.length} lançamentos deste extrato já estavam cadastrados.`);
  const income = fresh.filter(x => x.Tipo === 'Receita').length, expense = fresh.length - income;
  if (!await askConfirm({
    title: 'Importar extrato',
    text: `${fresh.length} ${plural(fresh.length, 'lançamento novo', 'lançamentos novos')}: ${income} ${plural(income, 'receita', 'receitas')} e ${expense} ${plural(expense, 'despesa', 'despesas')}.${skipped ? ` ${skipped} já ${plural(skipped, 'existia e será ignorado', 'existiam e serão ignorados')}.` : ''}${undated ? ` ${undated} ${plural(undated, 'linha', 'linhas')} sem data válida (dia/mês/ano) ${plural(undated, 'ficará', 'ficarão')} de fora.` : ''} As categorias são sugeridas e podem ser editadas depois.`,
    confirm: 'Importar'
  })) return;
  state.db['Movimentações'] = [...rows('Movimentações'), ...fresh];
  save();
  render();
  toast(`${fresh.length} ${plural(fresh.length, 'lançamento importado', 'lançamentos importados')}.`, 'success');
}
