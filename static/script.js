const $ = id => document.getElementById(id),
  money = v => Number(v).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  }),
  esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  } [c]));
// Somas em centavos inteiros: evita o erro de arredondamento do ponto flutuante
// (0,1 + 0,2 ≠ 0,3). Só a conversão final volta para reais.
const cents = v => Math.round(Number(v) * 100),
  sumReais = (list, pick) => list.reduce((total, x) => total + cents(pick(x)), 0) / 100;
const modules = {
  'Visão geral': null,
  'Salário': ['Descrição', 'Data', 'Valor'],
  'Movimentações': ['Descrição', 'Tipo', 'Categoria', 'Data', 'Valor'],
  'Cartões': ['Cartão', 'Descrição', 'Vencimento', 'Valor', 'Status'],
  'Contas fixas': ['Descrição', 'Vencimento', 'Valor', 'Recorrente', 'Status'],
  'Dívidas': ['Credor', 'Vencimento', 'Valor', 'Status'],
  'Metas': ['Objetivo', 'Valor alvo', 'Valor guardado', 'Prazo'],
  'Investimentos': ['Ativo', 'Valor aplicado', 'Valor atual'],
  'Orçamentos': ['Categoria', 'Valor limite'],
  'Resumo anual': null
};
let db = {},
  page = 'Visão geral',
  hidden = false; // "Ocultar valores" ativo
let recoveryAvailable = false; // "Esqueci minha senha" só com envio de e-mail configurado
const now = new Date();
$('month').value = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
const rows = p => Array.isArray(db[p]) ? db[p] : [];
let queue = Promise.resolve();
let dashboardVersion;
let pendingSaves = 0;
let editingIndex = null;
let searchTerm = '';
let recordFilter = '';
let recordPeriod = 'month'; // 'month' (mês selecionado) ou 'all'
const OPTIONAL_INPUTS = ['Prazo'];

const sections = {
  'Painel': ['Visão geral', 'Resumo anual'],
  'Operações': ['Salário', 'Movimentações', 'Cartões', 'Contas fixas', 'Dívidas'],
  'Planejamento': ['Metas', 'Orçamentos', 'Investimentos']
};

function showSaveStatus(message, failed = false, retry = false, saving = false) {
  $('save-status').textContent = message;
  $('save-status').classList.toggle('is-error', failed);
  $('save-status').classList.toggle('is-saving', saving);
  $('retry-save').hidden = !retry;
}
const save = () => {
  const snapshot = JSON.stringify(db);
  pendingSaves++;
  showSaveStatus('Salvando alterações…', false, false, true);

  queue = queue.catch(() => {}).then(async () => {
    const r = await fetch('/api/data', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'If-Match': dashboardVersion
      },
      body: snapshot
    });
    if (r.status === 412) {
      const conflict = Error('O dashboard mudou em outra sessão. Anote suas alterações antes de recarregar a página.');
      conflict.status = 412;
      throw conflict;
    }
    if (r.status === 401) {
      const expired = Error('Sua sessão expirou por inatividade. Recarregue a página e entre novamente; a última alteração não foi salva.');
      expired.status = 401;
      throw expired;
    }
    if (!r.ok) {
      const failure = Error('Não foi possível salvar as alterações.');
      failure.status = r.status;
      throw failure;
    }
    dashboardVersion = r.headers.get('ETag');
    if (pendingSaves === 1) showSaveStatus('Alterações salvas.');
  }).catch(error => {
    if (pendingSaves === 1) {
      const retry = !error.status || error.status >= 500;
      showSaveStatus(error.message, true, retry);
    }
    throw error;
  }).finally(() => {
    pendingSaves--;
  });
  queue.catch(() => {});
};
const payable = ['Contas fixas', 'Dívidas', 'Cartões'];

function status(p, x) {
  return x.Status || (p === 'Movimentações' ? 'Pago' : 'Pendente')
}

function ledger() {
  return [...rows('Salário').map((x, i) => ({
    Descrição: x.Descrição,
    Tipo: 'Receita',
    Categoria: 'Salário',
    Data: String(x.Data ?? ''),
    Valor: x.Valor,
    _module: 'Salário',
    _index: i
  })), ...rows('Movimentações').map((x, i) => ({
    ...x,
    Data: String(x.Data ?? ''),
    _module: 'Movimentações',
    _index: i
  })), ...payable.flatMap(p => rows(p).map((x, i) => ({
    ...x,
    _module: p,
    _index: i
  })).filter(x => status(p, x) === 'Pago').map(x => ({
    Descrição: x.Descrição || x.Credor || x.Cartão,
    Tipo: 'Despesa',
    Categoria: p,
    Data: String(x.Pagamento || x.Vencimento || ''),
    Valor: x.Valor,
    _module: x._module,
    _index: x._index
  })))]
}

function setStatus(mod, idx, next) {
  let x = rows(mod)[idx];
  if (!x) return;
  x.Status = next;
  if (payable.includes(mod)) {
    if (next === 'Pago') x.Pagamento ??= new Date().toLocaleDateString('sv-SE');
    else delete x.Pagamento;
  }
  rollRecurring(mod, x);
  save();
  render();
}

let modalTimer, modalReturnFocus = null;
// Mostra o modal; a animação de entrada só toca quando ele estava fechado, não
// a cada troca de conteúdo (como nas etapas de Segurança e dados).
function showModal() {
  const m = $('modal');
  clearTimeout(modalTimer);
  m.classList.remove('is-closing');
  if (m.hidden) {
    replay(m, 'is-opening', 500);
    if (!m.contains(document.activeElement)) modalReturnFocus = document.activeElement;
  }
  m.hidden = false;
}

function closeModal() {
  const m = $('modal');
  if (!m || m.hidden) return;
  const finish = () => {
    m.hidden = true;
    m.classList.remove('is-closing');
    m.innerHTML = '';
  };
  // Devolve o foco a quem abriu o modal, se ele ainda existir na tela.
  const back = modalReturnFocus;
  modalReturnFocus = null;
  if (back?.isConnected && !$('app').hidden) back.focus({preventScroll: true});
  clearTimeout(modalTimer);
  if (reducedMotion.matches) return finish();
  m.classList.add('is-closing');
  modalTimer = setTimeout(finish, 170);
}

function openModal(mod, idx) {
  const x = rows(mod)[idx];
  if (!x) return;
  const cur = status(mod, x),
    title = x.Descrição || x.Credor || x.Cartão || mod,
    dt = x.Data || x.Vencimento || '';
  $('modal').innerHTML = `<div class="modal-card"><div class="modal-head"><div><small>${esc(mod.toUpperCase())}</small><h3 id="modal-title">${esc(title)}</h3></div><span class="status ${cur==='Pago'?'paid':'pending'}">${esc(cur)}</span></div><div class="modal-details">${x.Cartão&&x.Descrição?`<div class="modal-row"><span>Cartão</span><strong>${esc(x.Cartão)}</strong></div>`:''}${x.Categoria?`<div class="modal-row"><span>Categoria</span><strong>${esc(x.Categoria)}</strong></div>`:''}${x.Tipo?`<div class="modal-row"><span>Tipo</span><strong>${esc(x.Tipo)}</strong></div>`:''}${dt?`<div class="modal-row"><span>${x.Vencimento?'Vencimento':'Data'}</span><strong>${dateBR(dt)}</strong></div>`:''}${x.Pagamento?`<div class="modal-row"><span>Pagamento</span><strong>${dateBR(x.Pagamento)}</strong></div>`:''}<div class="modal-row"><span>Valor</span><strong class="amount">${money(x.Valor)}</strong></div></div><div class="status-switch"><button type="button" data-modal-status="Pendente" class="${cur==='Pendente'?'active pending':''}">Pendente</button><button type="button" data-modal-status="Pago" class="${cur==='Pago'?'active paid':''}">Pago</button></div><button type="button" class="modal-close" data-modal-close>Fechar</button></div>`;
  $('modal').dataset.mod = mod;
  $('modal').dataset.idx = String(idx);
  showModal();
}

function totals(month) {
  let r = 0,
    d = 0;
  ledger().filter(x => x.Data.startsWith(month)).forEach(x => {
    if (x.Tipo === 'Receita') r += cents(x.Valor);
    else d += cents(x.Valor)
  });
  return [r / 100, d / 100]
}

function salaryMonth(month) {
  return sumReais(rows('Salário').filter(x => String(x.Data ?? '').startsWith(month)), x => x.Valor)
}

const dateBR = value => esc(value).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1');
const paths = {
  'Visão geral':'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  'Resumo anual':'M3 21h18M5 17v-5M12 17V3M19 17V8',
  'Salário':'M3 7h18v13H3zM3 7l14-4v4M21 12h-6v4h6',
  'Movimentações':'M3 7h18l-4-4M21 17H3l4 4',
  'Cartões':'M2 5h20v14H2zM2 10h20M6 15h4',
  'Contas fixas':'M3 5h18v16H3zM3 10h18M8 3v4M16 3v4M8 15h3',
  'Dívidas':'M5 3h14v18l-4-2-3 2-3-2-4 2zM9 8h6M9 13h4',
  'Metas':'M20 12a8 8 0 1 1-8-8M16 12a4 4 0 1 1-4-4M12 12l9-9M21 7V3h-4',
  'Investimentos':'M3 18l7-7 4 4 7-10M15 5h6v6',
  'Orçamentos':'M12 3v9h9M21 12a9 9 0 1 1-9-9',
  Mais:'M3 6h18M3 12h18M3 18h18',
  green:'M5 19L19 5M6 5h13v13', red:'M5 5l14 14M6 19h13V6'
};
const icon = key => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key] || paths.Salário}"/></svg>`;
const shortcuts = {'Visão geral':'Início','Movimentações':'Lançamentos','Contas fixas':'Contas','Metas':'Metas'};

function metric(label, value, color, note = '', iconKey = color) {
  return `<div class="metric"><small>${icon(iconKey)}${label}</small><strong class="${color}" data-value="${Number(value) || 0}">${money(value)}</strong>${note}</div>`
}

// ---- Movimento ------------------------------------------------------------
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let lastView = null;

// Reinicia uma animação CSS baseada em classe no elemento.
function replay(element, className, duration) {
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
  clearTimeout(element._motion);
  element._motion = setTimeout(() => element.classList.remove(className), duration);
}

// Valores sobem de zero até o número final com desaceleração. O último quadro
// sempre escreve o valor exato formatado, então nada fica arredondado errado.
function countUp(nodes, duration = 900) {
  const items = [...nodes].map(el => ({el, to: Number(el.dataset.value)})).filter(x => Number.isFinite(x.to) && x.to !== 0);
  if (!items.length) return;
  const start = performance.now();
  const frame = time => {
    const t = Math.min(1, (time - start) / duration), eased = 1 - Math.pow(1 - t, 4);
    for (const {el, to} of items) {
      if (!el.isConnected) continue;
      el.textContent = money(t < 1 ? Math.round(to * eased * 100) / 100 : to);
    }
    if (t < 1) requestAnimationFrame(frame);
  };
  frame(start);
  requestAnimationFrame(frame);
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
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], {type: 'text/csv;charset=utf-8'}));
  link.download = `finance-dev-core-${year}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  toast(`${entries.length} lançamento${entries.length === 1 ? '' : 's'} exportado${entries.length === 1 ? '' : 's'}.`, 'success');
}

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

function navigate(nextPage) {
  if (nextPage !== page) {
    editingIndex = null;
    searchTerm = '';
    recordFilter = '';
    recordPeriod = 'month';
    page = nextPage;
  }
  render();
}

const dateField = fields => fields.find(field => field === 'Data' || field === 'Vencimento');

// Lançamentos realizados: mais recentes primeiro. Contas a pagar: próximo vencimento primeiro.
function recordOrder(entries, fields) {
  const field = dateField(fields), order = entries.map((_, index) => index);
  if (!field) return order;
  const newestFirst = !payable.includes(page);
  return order.sort((a, b) => {
    const byDate = String(entries[a][field] ?? '').localeCompare(String(entries[b][field] ?? ''));
    return (newestFirst ? -byDate : byDate) || (newestFirst ? b - a : a - b);
  });
}

// Mês selecionado; nas contas a pagar, pendências atrasadas continuam visíveis.
function inPeriod(entry) {
  const field = dateField(modules[page]);
  if (!field || recordPeriod === 'all') return true;
  const day = String(entry[field] ?? ''), month = $('month').value;
  if (day.startsWith(month)) return true;
  return payable.includes(page) && status(page, entry) !== 'Pago' && day.slice(0, 7) < month;
}

function investmentGain(record) {
  const applied = Number(record['Valor aplicado']), gain = (cents(record['Valor atual']) - cents(applied)) / 100;
  const pct = applied > 0 ? (gain / applied).toLocaleString('pt-BR', {style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero'}) : '—';
  return `<td class="amount ${gain >= 0 ? 'green' : 'red'}">${gain > 0 ? '+' : gain < 0 ? '−' : ''}${money(Math.abs(gain))} · ${pct}</td>`;
}

function valueCell(field, record) {
  if (page === 'Movimentações' && field === 'Valor') {
    const income = record.Tipo === 'Receita';
    return `<td class="${income ? 'green' : 'red'}">${income ? '+' : '−'} ${money(record.Valor)}</td>`;
  }
  if (field.includes('Valor')) return `<td>${money(record[field])}</td>`;
  if (['Data', 'Vencimento', 'Prazo'].includes(field)) return `<td>${record[field] ? dateBR(record[field]) : '—'}</td>`;
  return `<td>${esc(record[field])}</td>`;
}

function renderRecords(fields, hint) {
  const entries = rows(page);
  const entry = entries[editingIndex];
  const filterField = fields.includes('Status') ? 'Status' : fields.includes('Tipo') ? 'Tipo' : '';
  const options = filterField === 'Status' ? ['Pendente', 'Pago'] : ['Receita', 'Despesa'];
  const filter = filterField ? `<label>${filterField}<select id="record-filter">
    <option value="">Todos</option>
    ${options.map(value => `<option ${value === recordFilter ? 'selected' : ''}>${value}</option>`).join('')}
  </select></label>` : '';
  const period = dateField(fields) ? `<label>Período<select id="record-period">
    <option value="month" ${recordPeriod === 'month' ? 'selected' : ''}>Mês selecionado</option>
    <option value="all" ${recordPeriod === 'all' ? 'selected' : ''}>Todos os períodos</option>
  </select></label>` : '';

  const inputs = fields.map(field => {
    const value = field === 'Status' && entry ? status(page, entry) : entry?.[field] ?? '';
    const choices = field === 'Tipo' ? ['Receita', 'Despesa'] : field === 'Status' ? ['Pendente', 'Pago'] : field === 'Recorrente' ? ['Não', 'Sim'] : null;
    if (choices) {
      return `<label>${field}<select name="${field}">${choices.map(choice => `<option ${choice === value ? 'selected' : ''}>${choice}</option>`).join('')}</select></label>`;
    }
    const attributes = field.includes('Valor') ? 'type="number" min="0" step="0.01" inputmode="decimal"' :
      ['Data', 'Vencimento', 'Prazo'].includes(field) ? 'type="date"' : 'type="text" maxlength="500"';
    const list = field === 'Categoria' ? ' list="category-options" autocomplete="off"' : '';
    const optional = OPTIONAL_INPUTS.includes(field);
    return `<label>${field}${optional ? ' <span class="optional">(opcional)</span>' : ''}<input ${optional ? '' : 'required'} name="${field}" ${attributes}${list} value="${esc(value)}"></label>`;
  });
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
      <label>Buscar registros<input type="search" id="record-search" value="${esc(searchTerm)}" placeholder="Buscar nesta seção"></label>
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
  const sum = list => sumReais(list, x => x.Valor);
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
  const normalize = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const query = normalize(searchTerm.trim());
  const entries = rows(page);
  const visible = [];
  document.querySelectorAll('[data-record]').forEach(element => {
    const entry = entries[Number(element.dataset.record)];
    const matches = Object.values(entry).some(value => normalize(value).includes(query) || dateBR(value).includes(query));
    const selectedValue = modules[page].includes('Status') ? status(page, entry) : entry.Tipo;
    element.hidden = !matches || !inPeriod(entry) || (recordFilter !== '' && recordFilter !== selectedValue);
    if (!element.hidden) visible.push(entry);
  });
  $('record-count').textContent = !entries.length ? 'Nenhum registro cadastrado.' :
    !visible.length ? (recordPeriod === 'month' && dateField(modules[page]) && !query && !recordFilter ? 'Nenhum registro neste mês. Escolha "Todos os períodos" para ver os demais.' : 'Nenhum registro encontrado.') :
    `${visible.length} de ${entries.length} registros`;
  $('record-totals').innerHTML = visible.length ? recordTotals(visible) : '';
}

// ---- Funções financeiras: categorias, recorrência, parcelas, orçamentos e extrato
const fold = s => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');
const DEFAULT_CATEGORIES = ['Alimentação', 'Moradia', 'Transporte', 'Saúde', 'Educação', 'Lazer', 'Compras',
  'Assinaturas', 'Serviços', 'Transferências', 'Salário', 'Outros'];

// Categorias já usadas primeiro, depois as padrão; sem repetir grafias.
function categoryList() {
  const seen = new Map();
  for (const c of [...rows('Movimentações').map(x => x.Categoria), ...rows('Orçamentos').map(x => x.Categoria), ...DEFAULT_CATEGORIES]) {
    const key = fold(c);
    if (key && !seen.has(key)) seen.set(key, String(c).trim().replace(/\s+/g, ' '));
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

// "mercado " vira "Mercado"; se a categoria já existe com outra grafia, usa a existente.
function canonicalCategory(text) {
  const clean = String(text ?? '').trim().replace(/\s+/g, ' ');
  const existing = categoryList().find(c => fold(c) === fold(clean));
  return existing || clean.charAt(0).toLocaleUpperCase('pt-BR') + clean.slice(1);
}

// Soma meses a uma data ISO, mantendo o dia (ou o último dia do mês, se não existir).
function addMonths(iso, n) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const last = new Date(y, m - 1 + n + 1, 0).getDate();
  return new Date(y, m - 1 + n, Math.min(d, last)).toLocaleDateString('sv-SE');
}

// Conta recorrente paga: cria a do mês seguinte, uma única vez.
function rollRecurring(mod, record) {
  if (mod !== 'Contas fixas' || record.Recorrente !== 'Sim' || record.Status !== 'Pago' || !record.Vencimento) return;
  const next = addMonths(record.Vencimento, 1);
  if (rows(mod).some(x => fold(x.Descrição) === fold(record.Descrição) && x.Vencimento === next)) return;
  db[mod] = [...rows(mod), {Descrição: record.Descrição, Vencimento: next, Valor: record.Valor, Recorrente: 'Sim', Status: 'Pendente'}];
  toast(`${record.Descrição}: próxima conta criada para ${dateBR(next)}.`, 'success');
}

// Divide o valor total em parcelas mensais; os centavos que sobram vão nas primeiras.
function splitInstallments(record, count) {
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
    const state = pct > 100 ? 'over' : pct >= 80 ? 'warn' : '';
    const note = used > limit ? `Excedido em ${money(used - limit)}` : `Restam ${money(limit - used)}`;
    return `<div class="category budget ${state}"><div>${esc(b.Categoria)} <strong>${pct}%</strong></div>
      <div class="track"><div class="fill ${state}" style="width:${Math.min(100, pct)}%"></div></div>
      <small class="amount">${money(used)} de ${money(limit)} · ${note}</small></div>`;
  }).join('');
  return compact
    ? `<section class="panel budgets"><h3>${icon('Orçamentos')} Orçamento do mês</h3>${items}<button data-go="Orçamentos">Gerenciar orçamentos</button></section>`
    : `<section class="panel budgets"><h3>Uso no mês selecionado</h3><div class="goal-list">${items}</div></section>`;
}

// ---- Extrato bancário (OFX ou CSV), lido apenas no navegador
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

// "1.234,56", "-1234.56" ou "R$ 10,00" viram número.
function parseAmount(text) {
  let s = String(text).replace(/[^\d,.\-+]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

function parseDate(text) {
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

async function importStatement(file) {
  if (file.size > 2 * 1024 * 1024) return toast('Arquivo grande demais. Use um extrato de até 2 MB.', 'error');
  const bytes = await file.arrayBuffer();
  let text;
  try {
    text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes); // bancos brasileiros costumam usar este formato
  }
  const parsed = (/<OFX>|<STMTTRN>/i.test(text) ? parseOFX(text) : parseCSV(text))
    .filter(t => t.date && Number.isFinite(t.amount) && t.amount !== 0).slice(0, 5000);
  if (!parsed.length) return toast('Nenhum lançamento reconhecido. Confira se o arquivo é um extrato OFX ou CSV.', 'error');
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
  const income = fresh.filter(x => x.Tipo === 'Receita').length;
  if (!await askConfirm({
    title: 'Importar extrato',
    text: `${fresh.length} lançamento${fresh.length === 1 ? '' : 's'} novo${fresh.length === 1 ? '' : 's'}: ${income} receita${income === 1 ? '' : 's'} e ${fresh.length - income} despesa${fresh.length - income === 1 ? '' : 's'}.${skipped ? ` ${skipped} já existia${skipped === 1 ? '' : 'm'} e ${skipped === 1 ? 'será ignorado' : 'serão ignorados'}.` : ''} As categorias são sugeridas e podem ser editadas depois.`,
    confirm: 'Importar'
  })) return;
  db['Movimentações'] = [...rows('Movimentações'), ...fresh];
  save();
  render();
  toast(`${fresh.length} lançamento${fresh.length === 1 ? '' : 's'} importado${fresh.length === 1 ? '' : 's'}.`, 'success');
}

function render() {

  document.title = 'Finance Dev Core - ' + page;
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
  $('nav').insertAdjacentHTML('beforeend', `<button id="more" aria-expanded="false" class="${shortcuts[page]?'':'active'}">${icon('Mais')}Mais</button>`);
  let html;
  if (page === 'Visão geral') {
    html = dashboard();
  } else if (page === 'Resumo anual') {
    html = annual()
  } else {
    let fields = modules[page];
    const m = $('month').value,
      salMonth = page === 'Salário' ? salaryMonth(m) : 0,
      salAll = page === 'Salário' ? sumReais(rows('Salário'), x => x.Valor) : 0,
      hint = page === 'Salário' ? 'Registre os valores recebidos do seu salário. Eles entram automaticamente nas receitas e no saldo.' : page === 'Movimentações' ? 'Registre entradas e saídas já realizadas para atualizar o saldo e o resultado mensal.' : page === 'Orçamentos' ? 'Defina um limite mensal por categoria. O gasto do mês selecionado soma as despesas pagas dessa categoria.' : page === 'Metas' ? 'Com um prazo, o painel mostra quanto guardar por mês para chegar ao valor alvo.' : page === 'Investimentos' ? 'Atualize o valor atual periodicamente (pelo extrato da corretora) para acompanhar o rendimento.' : payable.includes(page) ? 'Clique no item ou altere o status na tabela. Apenas registros pagos entram no saldo. Não duplique pagamentos em Movimentações.' + (page === 'Cartões' ? ' Em compras parceladas, informe o valor total e o número de parcelas: uma fatura é criada por mês.' : page === 'Contas fixas' ? ' Contas recorrentes geram a do mês seguinte quando são pagas.' : '') : '';
    const salary = page === 'Salário' ? `<div class="cards">${metric('Salário no mês', salMonth, 'green')}${metric('Total de salários', salAll, 'accent')}</div>` : '';
    html = salary + renderRecords(fields, hint);
    if (page === 'Orçamentos' && rows(page).length) html = budgetPanel(m, false) + html;
    if (page === 'Investimentos') html = portfolioCards() + html;
    if (page === 'Movimentações') html = `<section class="panel import-bar"><div><h3>Importar extrato bancário</h3><p class="muted">Arquivo OFX ou CSV do seu banco. O arquivo é lido só neste navegador e lançamentos repetidos são ignorados.</p></div><button type="button" id="import-statement">Escolher arquivo</button><input type="file" id="statement-file" accept=".ofx,.csv,.txt" hidden></section>` + html;
    if (page === 'Metas' && rows(page).length) {
      html = `<section class="goal-list">${rows(page).map((goal,i) =>
        `<div class="panel">${goalProgress(goal)}<button data-edit="${i}">Atualizar meta</button></div>`).join('')}</section>` + html;
    }
  }
  const view = page + '|' + $('month').value;
  const entering = view !== lastView;
  lastView = view;
  if (!entering) $('content').classList.remove('is-entering');
  $('content').innerHTML = html;
  if (entering) playEntrance();
  for (const table of $('content').querySelectorAll('table')) {
    const labels = [...table.querySelectorAll('thead th')].map(th => th.textContent);
    table.querySelectorAll('tbody td, tfoot td').forEach(td => td.dataset.label = labels[td.cellIndex]);
  }
  document.body.classList.toggle('private', hidden);
  const form = $('entry');
  if (!form) return;
  filterRecords();
  $('record-search').oninput = event => {
    searchTerm = event.target.value;
    filterRecords();
  };
  if ($('record-filter')) $('record-filter').onchange = event => {
    recordFilter = event.target.value;
    filterRecords();
  };
  if ($('record-period')) $('record-period').onchange = event => {
    recordPeriod = event.target.value;
    filterRecords();
  };
  if ($('cancel-edit')) $('cancel-edit').onclick = () => {
    editingIndex = null;
    render();
    $('entry').elements[0].focus();
  };

  form.onsubmit = event => {
    event.preventDefault();
    const previous = rows(page)[editingIndex];
    const record = {...previous, ...Object.fromEntries(new FormData(form))};
    const installments = Math.min(48, Math.max(1, parseInt(record.Parcelas, 10) || 1));
    delete record.Parcelas;
    for (const field of OPTIONAL_INPUTS) if (record[field] === '') delete record[field];
    if ('Categoria' in record) record.Categoria = canonicalCategory(record.Categoria);
    if (payable.includes(page)) {
      if (record.Status === 'Pago') record.Pagamento ??= new Date().toLocaleDateString('sv-SE');
      else delete record.Pagamento;
    }
    if (previous) db[page][editingIndex] = record;
    else if (installments > 1) {
      db[page] = [...rows(page), ...splitInstallments(record, installments)];
      toast(`${installments} parcelas criadas, uma por mês a partir de ${dateBR(record.Vencimento)}.`, 'success');
    } else db[page] = [...rows(page), record];
    rollRecurring(page, record);
    editingIndex = null;
    save();
    render();
    $('entry').elements[0].focus();
  };
}
$('nav').onclick = e => {
  if (e.target.closest('#more')) {
    $('more').setAttribute('aria-expanded', String($('nav').classList.toggle('expanded')));
    return;
  }
  let b = e.target.closest('[data-page]');
  if (b) {
    navigate(b.dataset.page);
    const active = $('nav').querySelector('[aria-current="page"]');
    (active.offsetWidth ? active : $('more')).focus({preventScroll:true});
    window.scrollTo(0,0);
  }
};
$('content').onclick = e => {
  if (e.target.closest('[data-go]')) {
    navigate(e.target.closest('[data-go]').dataset.go);
    $('entry')?.elements[0].focus();
    return;
  }
  const detail = e.target.closest('[data-details]');
  if (detail) {
    openModal(detail.dataset.module || page, Number(detail.dataset.details));
    $('modal').querySelector('[data-modal-close]').focus();
    return;
  }
  if (e.target.dataset.edit !== undefined) {
    editingIndex = Number(e.target.dataset.edit);
    render();
    $('entry').elements[0].focus();
    return;
  }
  if (e.target.dataset.delete !== undefined) {
    const deletedIndex = Number(e.target.dataset.delete);
    const module = page, record = rows(module)[deletedIndex];
    if (!record) return;
    const name = record.Descrição || record.Objetivo || record.Ativo || record.Credor || record.Cartão || 'este registro';
    askConfirm({
      title: 'Excluir registro',
      text: `"${name}" será removido de ${module}. Essa ação não pode ser desfeita.`,
      confirm: 'Excluir',
      danger: true
    }).then(ok => {
      // A lista pode ter mudado enquanto o diálogo estava aberto.
      if (!ok || page !== module || rows(module)[deletedIndex] !== record) return;
      db[module].splice(deletedIndex, 1);
      if (editingIndex === deletedIndex) editingIndex = null;
      else if (editingIndex !== null && deletedIndex < editingIndex) editingIndex--;
      save();
      render();
    });
    return;
  }
  if (!e.target.closest('button,select,input,a')) {
    const row = e.target.closest('[data-open-mod]');
    if (row) openModal(row.dataset.openMod, Number(row.dataset.openIdx));
  }
};
$('month').onchange = render;
$('content').addEventListener('click', e => {
  if (e.target.id === 'import-statement') $('statement-file').click();
  if (e.target.id === 'export-year') exportYear();
});
$('content').addEventListener('change', e => {
  if (e.target.id !== 'statement-file') return;
  const file = e.target.files[0];
  e.target.value = '';
  if (file) importStatement(file);
});
$('content').onchange = e => {
  if (e.target.dataset.status === undefined) return;
  setStatus(page, Number(e.target.dataset.status), e.target.value);
};
$('modal').onclick = e => {
  if (e.target === $('modal') || e.target.closest('[data-modal-close]')) {
    closeModal();
    return;
  }
  const b = e.target.closest('[data-modal-status]');
  if (!b) return;
  const mod = $('modal').dataset.mod,
    idx = Number($('modal').dataset.idx);
  setStatus(mod, idx, b.dataset.modalStatus);
  openModal(mod, idx);
};
// Mantém o Tab dentro do modal aberto.
$('modal').addEventListener('keydown', e => {
  if (e.key !== 'Tab') return;
  const focusable = [...$('modal').querySelectorAll('button:not(:disabled),input:not(:disabled),select,a[href],[tabindex]:not([tabindex="-1"])')]
    .filter(el => el.offsetParent !== null);
  if (!focusable.length) return;
  const first = focusable[0], last = focusable[focusable.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
});
// Avisa antes de fechar a aba com alterações ainda não gravadas.
addEventListener('beforeunload', e => {
  if (pendingSaves > 0) e.preventDefault();
});
document.addEventListener('keydown', e => {
  if ($('confirm').open) return; // o Esc fecha só o diálogo de confirmação
  if (e.key === 'Escape' && $('nav').classList.contains('expanded')) $('more').click();
  if (e.key === 'Escape' && !$('modal').hidden) closeModal();
});
$('new-entry').onclick = () => {
  navigate('Movimentações');
  $('entry').elements[0].focus();
};

const monthEnd = month => {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).toLocaleDateString('sv-SE');
};
const shiftMonth = (month, n) => addMonths(`${month}-01`, n).slice(0, 7);
const percent = (value, digits = 1) => value.toLocaleString('pt-BR', {style: 'percent', maximumFractionDigits: digits});
const daysUntil = (iso, today) => Math.round((Date.parse(iso) - Date.parse(today)) / 86400000);

// Contas, faturas e dívidas ainda não pagas.
function openBills() {
  return payable.flatMap(p => rows(p).map((x, i) => ({...x, _module: p, _index: i, n: x.Descrição || x.Credor || x.Cartão}))
    .filter(x => status(p, x) !== 'Pago'));
}

function stat(label, value, note, tone = '') {
  return `<div class="stat"><small>${label}</small><strong class="amount ${tone}">${value}</strong><span>${note}</span></div>`;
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

function deadlinesPanel(today) {
  const bills = openBills().sort((a, b) => String(a.Vencimento ?? '').localeCompare(String(b.Vencimento ?? '')));
  const overdue = bills.filter(x => x.Vencimento < today);
  const when = x => {
    const days = daysUntil(x.Vencimento, today);
    if (days < 0) return `Atrasado há ${-days} dia${days === -1 ? '' : 's'}`;
    return days === 0 ? 'Vence hoje' : days === 1 ? 'Vence amanhã' : `Vence em ${days} dias`;
  };
  return `<section class="panel deadlines">
    <h3>${icon('Contas fixas')} Próximos vencimentos</h3>
    ${overdue.length ? `<p class="alert">${overdue.length} conta${overdue.length === 1 ? '' : 's'} em atraso, somando <b class="amount">${money(sumReais(overdue, x => x.Valor))}</b>.</p>` : ''}
    ${bills.slice(0, 5).map(x => `<button class="item" data-details="${x._index}" data-module="${esc(x._module)}">
      <span>${esc(x.n)}<small class="${x.Vencimento < today ? 'red' : x.Vencimento === today ? 'pending' : ''}">${dateBR(x.Vencimento)} · ${when(x)}</small></span>
      <strong class="amount">${money(x.Valor)}</strong></button>`).join('') || '<p class="muted">Nenhuma conta ou dívida pendente.</p>'}
    <button data-go="Contas fixas">Ver contas</button>
  </section>`;
}

function balanceChart(entries, month) {
  if (!month) return '<p class="muted">Selecione um mês.</p>';
  const [year, number] = month.split('-').map(Number);
  const series = Array.from({length: 6}, (_, i) => {
    const date = new Date(year, number - 6 + i, 1);
    const key = date.toLocaleDateString('sv-SE').slice(0, 7);
    const label = date.toLocaleString('pt-BR', {month:'short'}).replace('.', '');
    return {label, value: balanceAt(entries, key)};
  });
  const values = series.map(point => point.value);
  const min = Math.min(...values);
  const range = Math.max(...values) - min;
  const points = values.map((value, i) => [5 + i * 118, range ? 158 - 136 * (value - min) / range : 90]);
  if (!entries.some(x=>x.Data.slice(0,7)<=month)) return '<p class="muted">Sem lançamentos até este mês.</p>';
  return `<div class="trend">
    <div class="scale amount"><span>Mín. ${money(min)}</span><span>Máx. ${money(min+range)}</span></div>
    <svg viewBox="0 0 600 180" role="img" aria-label="Saldo mensal" aria-hidden="${hidden}">
      <path d="M0 45H600M0 90H600M0 135H600" style="stroke:var(--line)"/>
      <polyline pathLength="1" points="${points.join(' ')}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/>
      ${points.map(([x,y],i) => `<circle style="--p:${i}" cx="${x}" cy="${y}" r="${i===5?5:4}" fill="currentColor"><title>${series[i].label}: ${money(values[i])}</title></circle>`).join('')}
    </svg>
    <div>${series.map(({label}) => `<span>${label}</span>`).join('')}</div>
  </div>`;
}

function balanceAt(entries, month) {
  return entries.filter(x => x.Data.slice(0, 7) <= month)
    .reduce((sum, x) => sum + (x.Tipo === 'Receita' ? 1 : -1) * cents(x.Valor), 0) / 100;
}

function recentTable(entries) {
  if (!entries.length) return '<p class="muted">Nenhuma movimentação neste mês.</p>';
  return `<div class="scroll"><table class="recent">
    <thead><tr><th>Descrição</th><th>Categoria</th><th>Data</th><th>Valor</th></tr></thead>
    <tbody>${entries.map(x => {
      const income = x.Tipo === 'Receita';
      const details = payable.includes(x._module);
      return `<tr ${details ? `class="clickable" data-open-mod="${esc(x._module)}" data-open-idx="${x._index}"` : ''}>
        <td>${details ? `<button class="link" data-details="${x._index}" data-module="${esc(x._module)}">${esc(x.Descrição)}</button>` : esc(x.Descrição)}</td>
        <td>${esc(x.Categoria)}</td><td>${esc(x.Data.split('-').reverse().join('/'))}</td>
        <td class="${income?'green':'red'}">${income?'+':'−'} ${money(x.Valor)}</td>
      </tr>`;
    }).join('')}</tbody></table></div>`;
}

function dashboard() {
  const m = $('month').value,
    [r, d] = totals(m),
    all = ledger(),
    balance = balanceAt(all, m),
    year = m.slice(0, 4),
    months = Array.from({length: 12}, (_, i) => totals(year + '-' + String(i + 1).padStart(2, '0'))),
    max = Math.max(1, ...months.flat()),
    cats = Object.create(null);
  all.filter(x => x.Tipo === 'Despesa' && x.Data.startsWith(m)).forEach(x => cats[x.Categoria] = (cats[x.Categoria] || 0) + cents(x.Valor));
  for (const key in cats) cats[key] /= 100;
  const recent = all.filter(x => x.Data.startsWith(m)).sort((a, b) => b.Data.localeCompare(a.Data)).slice(0, 5),
    today = new Date().toLocaleDateString('sv-SE');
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
    ${deadlinesPanel(today)}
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
  <div class="panel"><h3>Fluxo financeiro · ${year}</h3><div class="legend"><span class="green">● Receitas</span> <span class="red">● Despesas</span></div>${months.flat().some(Boolean) ? `<div class="chart">${months.map(([a, b], i) => `<div class="monthbar" style="--m:${i}"><div class="pair"><div class="income" style="height:${a / max * 100}%" title="Receitas: ${money(a)}"></div><div class="expense" style="height:${b / max * 100}%" title="Despesas: ${money(b)}"></div></div><small>${['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'][i]}</small></div>`).join('')}</div>` : '<p class="muted">Nenhum lançamento neste ano.</p>'}</div>
`;
}

// Com prazo, mostra quanto guardar por mês para chegar lá.
function goalPace(goal, remaining) {
  if (!goal.Prazo || remaining <= 0) return '';
  const today = new Date().toLocaleDateString('sv-SE');
  if (goal.Prazo < today) return ` · <span class="red">Prazo encerrado em ${dateBR(goal.Prazo)}</span>`;
  const [y1, m1] = today.split('-').map(Number), [y2, m2] = goal.Prazo.split('-').map(Number);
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

function breakdown(categories,total) {
  if (!total) return '<p class="muted">Nenhuma despesa neste mês.</p>';
  const colors = ['#a78bfa', '#5fd4ae', '#8ab8ff', '#ff9fb3', '#f2c879', '#7d7891'];
  const groups = Object.entries(categories).sort((a,b)=>b[1]-a[1]);
  if (groups.length>6) groups.push(['Outras categorias',sumReais(groups.splice(5), item => item[1])]);
  let angle = 0;
  const stops = groups.map(([,value],i)=>{
    const start = angle;
    angle += value/total*360;
    return `${colors[i]} ${start}deg ${angle}deg`;
  });
  return `<div class="ring amount" style="background:conic-gradient(${stops.join(',')})" aria-hidden="true"></div>` +
    groups.map(([label,value],i)=>`<div class="split"><span><i style="background:${colors[i]}"></i>${esc(label)} · ${(value/total).toLocaleString('pt-BR',{style:'percent',maximumFractionDigits:1})}</span><strong class="amount">${money(value)}</strong></div>`).join('');
}

$('privacy').onclick = () => {
  hidden = !hidden;
  $('privacy').textContent = hidden ? 'Mostrar valores' : 'Ocultar valores';
  $('privacy').setAttribute('aria-pressed', String(hidden));
  render()
};
// Mensagem do cartão de acesso. kind: '' (informativa), 'success' ou 'error'.
function authMessage(text, kind = '') {
  const box = $('message');
  box.classList.toggle('success', kind === 'success');
  box.classList.toggle('is-error', kind === 'error');
  box.textContent = text;
  if (kind === 'error' && !reducedMotion.matches) replay(box, 'shake', 400);

}
// Aviso discreto no canto da tela. kind: '' (informativo), 'success' ou 'error'.
function toast(text, kind = '', duration = 4200) {
  const item = document.createElement('div');
  item.className = 'toast' + (kind ? ' is-' + kind : '');
  item.textContent = text;
  $('toasts').append(item);
  setTimeout(() => {
    if (reducedMotion.matches) return item.remove();
    item.classList.add('is-leaving');
    setTimeout(() => item.remove(), 260);
  }, duration);
}

// Confirmação no padrão visual do produto, no lugar do confirm() do navegador.
// Resolve true só quando a pessoa escolhe a ação; Esc e Cancelar resolvem false.
function askConfirm({title, text, confirm = 'Confirmar', danger = false}) {
  const dialog = $('confirm');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = confirm;
  $('confirm-ok').classList.toggle('is-danger', danger);
  const opener = document.activeElement;
  dialog.returnValue = '';
  dialog.showModal();
  (danger ? $('confirm-cancel') : $('confirm-ok')).focus();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      if (opener?.isConnected) opener.focus({preventScroll: true});
      resolve(dialog.returnValue === 'confirm');
    }, {once: true});
  });
}
$('confirm').addEventListener('click', e => {
  if (e.target === $('confirm')) $('confirm').close('cancel');
});

function showMfaField(show) {


  const field = $('mfa-field'), input = field.querySelector('input');
  field.hidden = !show;
  input.disabled = !show;
  if (show) input.focus();
  else input.value = '';
}
function setRegistration(creating) {
  showMfaField(false);
  const form = $('loginform');
  const password = $('auth-password');
  const title = creating ? 'Criar conta' : 'Entrar';
  document.title = 'Finance Dev Core - ' + title;
  $('auth-title').textContent = title;
  $('auth-help').textContent = creating
    ? 'Use um novo e-mail e uma senha de 15 a 128 caracteres. A conta começa sem lançamentos.'
    : 'Acesse sua conta para continuar.';
  $('register').textContent = creating ? 'Voltar ao login' : 'Criar conta';
  $('auth-submit').textContent = creating ? 'Confirmar cadastro' : 'Entrar';
  $('auth-submit').value = creating ? 'register' : 'login';
  form.action = '/api/' + $('auth-submit').value;
  $('recovery').hidden = creating || !recoveryAvailable;
  authMessage('');
  password.minLength = creating ? 15 : 6;
  password.autocomplete = creating ? 'new-password' : 'current-password';
  password.value = '';
  if (password.type === 'text') $('toggle-password').click();
  form.elements.email.focus();
}
$('register').onclick = () => setRegistration($('auth-submit').value === 'login');
fetch('/api/config')
  .then(response => response.ok ? response.json() : null)
  .then(config => {
    $('register').hidden = config?.registration_enabled !== true;
    recoveryAvailable = config?.password_recovery === true;
    $('recovery').hidden = !recoveryAvailable || $('auth-submit').value === 'register';
  })
  .catch(() => {});

let resetToken = '';
const recoveryForm = $('recover-form');
function showRecovery(token = '') {
  resetToken = token;
  const resetting = Boolean(token);
  $('access').hidden = true;
  recoveryForm.hidden = false;
  recoveryForm.reset();
  recoveryForm.action = resetting ? '/api/reset-password' : '/api/forgot-password';
  $('recover-address').hidden = recoveryForm.elements.address.disabled = resetting;
  $('new-secret').hidden = $('new-secret').disabled = !resetting;
  $('auth-title').textContent = resetting ? 'Crie uma nova senha' : 'Recuperar acesso';
  document.title = 'Finance Dev Core - ' + $('auth-title').textContent;
  $('auth-help').textContent = resetting
    ? 'Use de 15 a 128 caracteres. Ao salvar, todas as sessões da conta serão encerradas.'
    : 'Informe o e-mail da sua conta para receber um link válido por 15 minutos.';
  $('recover-submit').textContent = resetting ? 'Salvar nova senha' : 'Enviar link';
  authMessage('');
  recoveryForm.elements.address.value = $('loginform').elements.email.value;
  $('auth-password').value = '';
  (resetting ? recoveryForm.elements.replacement : recoveryForm.elements.address).focus();
}
function returnToLogin() {
  resetToken = '';
  recoveryForm.reset();
  recoveryForm.hidden = true;
  $('access').hidden = false;
  setRegistration(false);
}
$('recovery').onclick = () => showRecovery();
$('back-login').onclick = returnToLogin;
recoveryForm.onsubmit = async event => {
  event.preventDefault();
  const {address, replacement, repeat} = recoveryForm.elements;
  const resetting = Boolean(resetToken);
  if (resetting && replacement.value !== repeat.value) {
    authMessage('As senhas precisam ser iguais.', 'error');
    repeat.focus();
    return;
  }
  const payload = resetting ? {token:resetToken, password:replacement.value} : {email:address.value.trim()};
  $('recover-submit').disabled = $('back-login').disabled = true;
  $('recover-submit').classList.add('is-busy');
  authMessage('');
  try {
    const result = await fetch(recoveryForm.action, {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)
    });
    if (result.status === 429) throw Error('Muitas tentativas. Aguarde 15 minutos antes de tentar novamente.');
    if (result.status === 400) {
      showRecovery();
      throw Error('O link expirou ou já foi usado. Solicite outro.');
    }
    if (result.status === 422) throw Error(resetting ? 'Escolha outra senha forte de 15 a 128 caracteres.' : 'Confira o endereço de e-mail.');
    if (!result.ok) throw Error('Serviço indisponível. Tente novamente mais tarde ou contate o administrador.');
    if (!resetting) $('loginform').elements.email.value = payload.email;
    returnToLogin();
    authMessage(resetting ? 'Senha atualizada. Entre com sua nova senha.'
      : 'Se houver uma conta com esse e-mail, você receberá um link válido por 15 minutos. Confira também o spam.', 'success');
  } catch (error) {
    authMessage(error instanceof TypeError ? 'Verifique a conexão e tente novamente.' : error.message, 'error');
  } finally {
    $('recover-submit').disabled = $('back-login').disabled = false;
    $('recover-submit').classList.remove('is-busy');
  }
};
if (location.hash.startsWith('#reset=')) {
  const token = location.hash.slice(7);
  history.replaceState(null, '', location.pathname);
  if (/^[A-Za-z0-9_-]{43}$/.test(token)) showRecovery(token);
  else {
    showRecovery();
    authMessage('Link inválido. Solicite outro.', 'error');
  }
  document.body.classList.remove('booting');
} else start().finally(() => document.body.classList.remove('booting'));
async function start() {
  try {
    const r = await fetch('/api/data');
    if (r.status === 401) return;
    if (!r.ok) throw Error();
    db = await r.json();
    dashboardVersion = r.headers.get('ETag');
    $('login').hidden = true;
    $('app').hidden = false;
    render();
  } catch {
    authMessage('Servidor indisponível. Tente novamente em instantes.', 'error');
  }
}
$('loginform').onsubmit = async e => {
  e.preventDefault();
  const a = Object.fromEntries(new FormData(e.target));
  try {
    const creating = $('auth-submit').value === 'register';
    $('register').disabled = $('auth-submit').disabled = true;
    $('auth-submit').classList.add('is-busy');
    $('auth-submit').setAttribute('aria-busy', 'true');
    const r = await fetch('/api/' + (creating ? 'register' : 'login'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(a)
    });
    if (r.status === 401 && !creating && r.headers.get('X-MFA-Required')) {
      const asked = !$('mfa-field').hidden;
      showMfaField(true);
      throw Error(asked ? 'Código de verificação inválido ou já usado.' : 'Digite o código do aplicativo autenticador ou um código de recuperação.');
    }
    if (r.status === 401) throw Error('E-mail ou senha incorretos.');
    if (r.status === 422 && creating) throw Error('Confira o e-mail e use uma senha forte com pelo menos 15 caracteres.');
    if (r.status === 403 && creating) throw Error('O cadastro público está desativado.');
    if (r.status === 429) throw Error('Muitas tentativas. Aguarde e tente novamente.');
    if (!r.ok) throw Error('Não foi possível acessar. Verifique os dados e tente novamente.');
    if (creating) {
      setRegistration(false);
      authMessage('Solicitação recebida. Digite a senha para entrar. Se o e-mail já estava cadastrado, a senha anterior continua válida.');
      $('auth-password').focus();
      return;
    }
    e.target.reset();
    showMfaField(false);
    authMessage('');
    await start();
  } catch (err) {
    authMessage(err instanceof TypeError ? 'Verifique a conexão e tente novamente.' : err.message, 'error');
  } finally {
    $('register').disabled = $('auth-submit').disabled = false;
    $('auth-submit').classList.remove('is-busy');
    $('auth-submit').removeAttribute('aria-busy');
  }
};
$('retry-save').onclick = save;
$('logout').onclick = async () => {
  const button = $('logout');
  button.disabled = true;
  $('app').inert = true;
  button.textContent = 'Saindo…';
  try {
    await queue;
  } catch {
    toast('Existem alterações não salvas. Confira o aviso no topo do painel antes de sair.', 'error');
    button.disabled = false;
    $('app').inert = false;
    button.textContent = 'Sair da conta';
    return;
  }
  try {
    const response = await fetch('/api/logout', {method: 'POST'});
    if (!response.ok) throw Error();
    leaveApp('Sessão encerrada.');
  } catch {
    showSaveStatus('Não foi possível sair. Tente novamente.', true);
  } finally {
    button.disabled = false;
    $('app').inert = false;
    button.textContent = 'Sair da conta';
  }
};
function leaveApp(message) {
  closeModal();
  db = {};
  dashboardVersion = undefined;
  editingIndex = null;
  searchTerm = '';
  recordFilter = '';
  page = 'Visão geral';
  lastView = null;
  hidden = false;

  $('privacy').textContent = 'Ocultar valores';
  $('privacy').setAttribute('aria-pressed', 'false');
  document.body.classList.remove('private');
  $('content').replaceChildren();
  $('app').hidden = true;
  document.title = 'Finance Dev Core - Entrar';
  $('login').hidden = false;
  $('loginform').reset();
  showMfaField(false);
  showSaveStatus('');
  authMessage(message);
  $('loginform').elements.email.focus();
}

// ---- Segurança e dados: 2FA, exportação e exclusão (LGPD) ----------------
let security = {};

function securityCard(body) {
  $('modal').innerHTML = `<div class="modal-card security-card"><div class="modal-head"><div><small>CONTA</small><h3 id="modal-title">Segurança e dados</h3></div></div>${body}<p class="security-message" id="security-message" role="alert" aria-live="polite"></p><button type="button" class="modal-close" data-modal-close>Fechar</button></div>`;
  delete $('modal').dataset.mod;
  showModal();
}

function securityFail(error) {
  $('security-message').textContent = error instanceof TypeError ? 'Verifique a conexão e tente novamente.' : error.message;
}

async function securityRequest(path, body) {
  const r = await fetch('/api/' + path, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body)
  });
  if (r.ok) return r.json();
  if (r.status === 403) throw Error('Senha incorreta.');
  if (r.status === 401 && r.headers.get('X-MFA-Required')) throw Error('Código de verificação inválido ou já usado.');
  if (r.status === 401) throw Error('Sua sessão expirou. Entre novamente.');
  if (r.status === 422) throw Error('Código de verificação inválido.');
  if (r.status === 429) throw Error('Muitas tentativas. Aguarde e tente novamente.');
  if (r.status === 503) throw Error('Serviço temporariamente indisponível.');
  throw Error('Não foi possível concluir. Tente novamente.');
}

const codeInput = (label = 'Código de verificação') =>
  `<label>${label}<input name="code" autocomplete="one-time-code" maxlength="20" required placeholder="6 dígitos ou código de recuperação"></label>`;
const passwordInput = '<label>Senha atual<input name="password" type="password" autocomplete="current-password" minlength="6" maxlength="128" required></label>';

async function openSecurity() {
  try {
    const r = await fetch('/api/account');
    if (r.status === 401) return showSaveStatus('Sua sessão expirou por inatividade. Recarregue a página e entre novamente.', true);
    if (!r.ok) throw Error();
    security = await r.json();
  } catch {
    return showSaveStatus('Não foi possível abrir as configurações da conta.', true);
  }
  const mfaAction = !security.mfa_available && !security.mfa_enabled
    ? '<p class="muted">A verificação em duas etapas ainda não foi configurada neste servidor.</p>'
    : `<button type="button" data-security="${security.mfa_enabled ? 'mfa-disable' : 'mfa-setup'}">${security.mfa_enabled ? 'Desativar' : 'Ativar'} verificação em duas etapas</button>`;
  securityCard(`<div class="modal-details">
      <div class="modal-row"><span>E-mail</span><strong>${esc(security.email)}</strong></div>
      <div class="modal-row"><span>Verificação em duas etapas</span><strong class="${security.mfa_enabled ? 'green' : 'pending'}">${security.mfa_enabled ? 'Ativa' : 'Desativada'}</strong></div>
    </div>
    <div class="security-actions">
      ${mfaAction}
      <button type="button" data-security="export">Exportar meus dados</button>
      <button type="button" class="danger" data-security="delete">Excluir minha conta</button>
    </div>`);
  $('modal').querySelector('[data-security]')?.focus();
}

function securityForm(action, intro, fields, submit, danger = false) {
  securityCard(`<p class="muted">${intro}</p><form class="security-form" data-security-form="${action}">${fields}<button class="${danger ? 'danger' : 'auth-primary'}">${submit}</button><button type="button" data-security="back">Voltar</button></form>`);
  $('modal').querySelector('input').focus();
}

async function exportData() {
  try {
    const r = await fetch('/api/export');
    if (!r.ok) throw Error('Não foi possível exportar os dados.');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await r.blob());
    link.download = 'finance-dev-core-meus-dados.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    $('security-message').textContent = 'Arquivo gerado. Guarde-o em local seguro: ele contém seus dados financeiros.';
  } catch (error) {
    securityFail(error);
  }
}

$('account-security').onclick = openSecurity;
$('modal').addEventListener('click', e => {
  const button = e.target.closest('[data-security]');
  if (!button) return;
  const action = button.dataset.security;
  if (action === 'back') openSecurity();
  if (action === 'export') exportData();
  if (action === 'mfa-setup') securityForm('mfa-setup', 'Confirme sua senha para gerar o QR code do aplicativo autenticador (Google Authenticator, Microsoft Authenticator, 1Password e similares).', passwordInput, 'Continuar');
  if (action === 'mfa-disable') securityForm('mfa-disable', 'Confirme sua senha e um código para desativar a verificação em duas etapas.', passwordInput + codeInput(), 'Desativar');
  if (action === 'delete') securityForm('delete', 'A exclusão apaga definitivamente sua conta, todos os lançamentos e o histórico. Não é possível desfazer. Se quiser guardar uma cópia, exporte seus dados antes.', passwordInput + (security.mfa_enabled ? codeInput() : ''), 'Excluir conta definitivamente', true);
});
$('modal').addEventListener('submit', async e => {
  const form = e.target.closest('[data-security-form]');
  if (!form) return;
  e.preventDefault();
  const action = form.dataset.securityForm, values = Object.fromEntries(new FormData(form));
  for (const b of form.querySelectorAll('button')) b.disabled = true;
  form.querySelector('button:not([type=button])')?.classList.add('is-busy');
  try {
    if (action === 'mfa-setup') {
      const setup = await securityRequest('mfa/setup', values);
      securityCard(`<p class="muted">Escaneie o QR code no aplicativo autenticador e digite o código de 6 dígitos que aparecer.</p>
        <div class="qr" aria-label="QR code para o aplicativo autenticador">${setup.qr}</div>
        <p class="muted">Sem câmera? Digite esta chave no aplicativo:</p><code class="secret-key">${esc(setup.secret)}</code>
        <form class="security-form" data-security-form="mfa-enable"><label>Código de 6 dígitos<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="\\d{6}" maxlength="6" required></label><button class="auth-primary">Ativar</button><button type="button" data-security="back">Cancelar</button></form>`);
      $('modal').querySelector('input').focus();
      return;
    }
    if (action === 'mfa-enable') {
      const {recovery_codes} = await securityRequest('mfa/enable', values);
      securityCard(`<p><strong>Verificação em duas etapas ativada.</strong></p>
        <p class="muted">Guarde estes códigos de recuperação em local seguro. Cada um funciona uma única vez, se você perder o celular. Eles não serão mostrados de novo.</p>
        <ul class="recovery-codes">${recovery_codes.map(code => `<li><code>${esc(code)}</code></li>`).join('')}</ul>
        <div class="security-actions"><button type="button" data-security="back">Já guardei os códigos</button></div>`);
      return;
    }
    if (action === 'mfa-disable') {
      await securityRequest('mfa/disable', values);
      await openSecurity();
      $('security-message').textContent = 'Verificação em duas etapas desativada.';
      return;
    }
    if (action === 'delete') {
      if (!await askConfirm({
        title: 'Excluir conta definitivamente',
        text: 'Sua conta, todos os lançamentos e o histórico serão apagados. Essa ação não pode ser desfeita.',
        confirm: 'Excluir conta',
        danger: true
      })) return;
      await securityRequest('account/delete', values);
      leaveApp('Conta excluída. Seus dados foram apagados.');
    }
  } catch (error) {
    securityFail(error);
  } finally {
    for (const b of form.querySelectorAll('button')) b.disabled = false;
    form.querySelector('.is-busy')?.classList.remove('is-busy');
  }
});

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

$('import').onclick = async () => {
  if (Object.values(db).some(list => Array.isArray(list) && list.length)) {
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
    text: `Encontramos ${count} registro${count === 1 ? '' : 's'} salvos neste navegador. Deseja importá-los para esta conta?`,
    confirm: 'Importar'
  })) return;
  const previous = db;
  db = data;
  save();
  try {
    await queue;
    lastView = null;
    render();
    toast(`Importação concluída: ${count} registro${count === 1 ? '' : 's'}.`, 'success');
  } catch {
    db = previous;
    render();
    toast('Importação não concluída. Nenhum dado foi alterado.', 'error');
  }
};

$('toggle-password').onclick = () => {
  const p = $('auth-password'),
    show = p.type === 'password';
  p.type = show ? 'text' : 'password';
  $('toggle-password').setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
  $('toggle-password').setAttribute('aria-pressed', String(show));
};
