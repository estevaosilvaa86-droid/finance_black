// Importações lidas só no navegador: extrato bancário (OFX ou CSV) e dados
// antigos guardados no localStorage pela primeira versão do produto.
import {save, whenSaved} from './api.js';
import {canonicalCategory, modules, rows, state} from './estado.js';
import {askConfirm, toast} from './interface.js';
import {render} from './telas.js';
import {$, cents, fold, plural} from './util.js';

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

export function parseDate(text) {
  const s = String(text).trim();
  let m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{2,4})/);
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2]}-${m[1]}`;
  return '';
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
  const parsed = (/<OFX>|<STMTTRN>/i.test(text) ? parseOFX(text) : parseCSV(text))
    .filter(t => t.date && Number.isFinite(t.amount) && t.amount !== 0).slice(0, MAX_ROWS);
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
    text: `${fresh.length} ${plural(fresh.length, 'lançamento novo', 'lançamentos novos')}: ${income} ${plural(income, 'receita', 'receitas')} e ${expense} ${plural(expense, 'despesa', 'despesas')}.${skipped ? ` ${skipped} já ${plural(skipped, 'existia e será ignorado', 'existiam e serão ignorados')}.` : ''} As categorias são sugeridas e podem ser editadas depois.`,
    confirm: 'Importar'
  })) return;
  state.db['Movimentações'] = [...rows('Movimentações'), ...fresh];
  save();
  render();
  toast(`${fresh.length} ${plural(fresh.length, 'lançamento importado', 'lançamentos importados')}.`, 'success');
}

// Chave gravada no navegador pela versão anterior do produto, antes da marca
// Finance Dev Core. Não aparece na interface: existe só para que quem ainda tem
// dados locais antigos consiga importá-los. Renomear quebraria essa importação.
const LEGACY_STORAGE_KEY = 'finance-black-v1';

// Lê os dados antigos do navegador e só aceita o formato do painel: um objeto
// cujos valores são listas de registros. Qualquer outra coisa é descartada.
function legacyData() {
  let parsed;
  try {
    parsed = JSON.parse(localStorage.getItem(LEGACY_STORAGE_KEY) || 'null');
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const data = Object.fromEntries(Object.entries(parsed)
    .filter(([key, value]) => key in modules && Array.isArray(value) && value.length));
  return Object.keys(data).length ? data : null;
}

async function importLegacy() {
  if (Object.values(state.db).some(list => Array.isArray(list) && list.length)) {
    toast('A importação só está disponível para contas ainda sem lançamentos.');
    return;
  }
  const data = legacyData();
  if (!data) {
    toast('Nenhum dado antigo foi encontrado neste navegador.');
    return;
  }
  const count = Object.values(data).reduce((total, list) => total + list.length, 0);
  if (!await askConfirm({
    title: 'Importar dados antigos',
    text: `Encontramos ${count} ${plural(count, 'registro salvo', 'registros salvos')} neste navegador. Deseja importá-los para esta conta?`,
    confirm: 'Importar'
  })) return;
  const previous = state.db;
  state.db = data;
  save();
  try {
    await whenSaved();
    state.lastView = null;
    render();
    toast(`Importação concluída: ${count} ${plural(count, 'registro', 'registros')}.`, 'success');
  } catch {
    state.db = previous;
    render();
    toast('Importação não concluída. Nenhum dado foi alterado.', 'error');
  }
}

export function bindImport() {
  $('import').addEventListener('click', importLegacy);
}
