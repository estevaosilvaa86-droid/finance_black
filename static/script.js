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
const modules = {
  'Visão geral': null,
  'Salário': ['Descrição', 'Data', 'Valor'],
  'Movimentações': ['Descrição', 'Tipo', 'Categoria', 'Data', 'Valor'],
  'Cartões': ['Cartão', 'Descrição', 'Vencimento', 'Valor', 'Status'],
  'Contas fixas': ['Descrição', 'Vencimento', 'Valor', 'Status'],
  'Dívidas': ['Credor', 'Vencimento', 'Valor', 'Status'],
  'Metas': ['Objetivo', 'Valor alvo', 'Valor guardado'],
  'Investimentos': ['Ativo', 'Valor aplicado', 'Valor atual'],
  'Resumo anual': null
};
let db = {},
  page = 'Visão geral';
const now = new Date();
$('month').value = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
const rows = p => Array.isArray(db[p]) ? db[p] : [];
let queue = Promise.resolve();
let dashboardVersion;
let pendingSaves = 0;
let editingIndex = null;
let searchTerm = '';
let recordFilter = '';

const sections = {
  'Painel': ['Visão geral', 'Resumo anual'],
  'Operações': ['Salário', 'Movimentações', 'Cartões', 'Contas fixas', 'Dívidas'],
  'Planejamento': ['Metas', 'Investimentos']
};

function showSaveStatus(message, failed = false, retry = false) {
  $('save-status').textContent = message;
  $('save-status').classList.toggle('is-error', failed);
  $('retry-save').hidden = !retry;
}
const save = () => {
  const snapshot = JSON.stringify(db);
  pendingSaves++;
  showSaveStatus('Salvando alterações…');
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
    Data: x.Data,
    Valor: x.Valor,
    _module: 'Salário',
    _index: i
  })), ...rows('Movimentações').map((x, i) => ({
    ...x,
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
    Data: x.Pagamento || x.Vencimento,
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
  save();
  render();
}

function closeModal() {
  const m = $('modal');
  if (m) {
    m.hidden = true;
    m.innerHTML = '';
  }
}

function openModal(mod, idx) {
  const x = rows(mod)[idx];
  if (!x) return;
  const cur = status(mod, x),
    title = x.Descrição || x.Credor || x.Cartão || mod,
    dt = x.Data || x.Vencimento || '';
  $('modal').innerHTML = `<div class="modal-card"><div class="modal-head"><div><small>${esc(mod.toUpperCase())}</small><h3 id="modal-title">${esc(title)}</h3></div><span class="status ${cur==='Pago'?'paid':'pending'}">${esc(cur)}</span></div><div class="modal-details">${x.Cartão&&x.Descrição?`<div class="modal-row"><span>Cartão</span><strong>${esc(x.Cartão)}</strong></div>`:''}${x.Categoria?`<div class="modal-row"><span>Categoria</span><strong>${esc(x.Categoria)}</strong></div>`:''}${x.Tipo?`<div class="modal-row"><span>Tipo</span><strong>${esc(x.Tipo)}</strong></div>`:''}${dt?`<div class="modal-row"><span>${x.Vencimento?'Vencimento':'Data'}</span><strong>${esc(dt)}</strong></div>`:''}${x.Pagamento?`<div class="modal-row"><span>Pagamento</span><strong>${esc(x.Pagamento)}</strong></div>`:''}<div class="modal-row"><span>Valor</span><strong class="amount">${money(x.Valor)}</strong></div></div><div class="status-switch"><button type="button" data-modal-status="Pendente" class="${cur==='Pendente'?'active pending':''}">Pendente</button><button type="button" data-modal-status="Pago" class="${cur==='Pago'?'active paid':''}">Pago</button></div><button type="button" class="modal-close" data-modal-close>Fechar</button></div>`;
  $('modal').dataset.mod = mod;
  $('modal').dataset.idx = String(idx);
  $('modal').hidden = false;
}

function totals(month) {
  let r = 0,
    d = 0;
  ledger().filter(x => x.Data.startsWith(month)).forEach(x => {
    if (x.Tipo === 'Receita') r += Number(x.Valor);
    else d += Number(x.Valor)
  });
  return [r, d]
}

function salaryMonth(month) {
  return rows('Salário').filter(x => x.Data.startsWith(month)).reduce((a, x) => a + Number(x.Valor), 0)
}

function metric(label, value, color) {
  return `<div class="metric"><small>${label}</small><strong class="${color}">${money(value)}</strong></div>`
}

function annual() {
  let year = $('month').value.slice(0, 4),
    data = Array.from({
      length: 12
    }, (_, i) => {
      let [r, d] = totals(year + '-' + String(i + 1).padStart(2, '0'));
      return [new Date(2000, i, 1).toLocaleString('pt-BR', {
        month: 'short'
      }), r, d]
    });
  return `<div class="panel"><h3>Desempenho anual • ${year}</h3><div class="scroll"><table><thead><tr><th>Mês</th><th>Receitas</th><th>Despesas</th><th>Resultado</th></tr></thead><tbody>${data.map(([m,r,d])=>`<tr><td>${m}</td><td class="green">${money(r)}</td><td class="red">${money(d)}</td><td>${money(r-d)}</td></tr>`).join('')}</tbody></table></div></div>`
}

function navigate(nextPage) {
  if (nextPage !== page) {
    editingIndex = null;
    searchTerm = '';
    recordFilter = '';
    page = nextPage;
  }
  render();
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

  const inputs = fields.map(field => {
    const value = field === 'Status' && entry ? status(page, entry) : entry?.[field] ?? '';
    const choices = field === 'Tipo' ? ['Receita', 'Despesa'] : field === 'Status' ? ['Pendente', 'Pago'] : null;
    if (choices) {
      return `<label>${field}<select name="${field}">${choices.map(choice => `<option ${choice === value ? 'selected' : ''}>${choice}</option>`).join('')}</select></label>`;
    }
    const attributes = field.includes('Valor') ? 'type="number" min="0" step="0.01"' :
      field === 'Data' || field === 'Vencimento' ? 'type="date"' : 'type="text" maxlength="500"';
    return `<label>${field}<input required name="${field}" ${attributes} value="${esc(value)}"></label>`;
  });

  const tableRows = entries.map((record, index) => {
    const cells = fields.map(field => {
      if (field === 'Status') {
        const current = status(page, record);
        return `<td><select aria-label="Status do registro" class="status ${current === 'Pago' ? 'paid' : 'pending'}" data-status="${index}">
          ${options.map(value => `<option ${current === value ? 'selected' : ''}>${value}</option>`).join('')}
        </select></td>`;
      }
      return `<td>${field.includes('Valor') ? money(record[field]) : esc(record[field])}</td>`;
    });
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
      ${filter}
    </div>
    <div class="scroll">
      <table><thead><tr>${fields.map(field => `<th>${field}</th>`).join('')}<th>Ações</th></tr></thead>
      <tbody>${tableRows.join('')}</tbody></table>
    </div>
    <p class="muted record-count" id="record-count" role="status"></p>
  </div>`;
}

function filterRecords() {
  const normalize = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const query = normalize(searchTerm.trim());
  const entries = rows(page);
  let visible = 0;
  document.querySelectorAll('[data-record]').forEach(element => {
    const entry = entries[Number(element.dataset.record)];
    const matches = Object.values(entry).some(value => normalize(value).includes(query));
    const selectedValue = modules[page].includes('Status') ? status(page, entry) : entry.Tipo;
    element.hidden = !matches || (recordFilter !== '' && recordFilter !== selectedValue);
    if (!element.hidden) visible++;
  });
  $('record-count').textContent = !entries.length ? 'Nenhum registro cadastrado.' :
    !visible ? 'Nenhum registro encontrado.' : `${visible} de ${entries.length} registros`;
}

function render() {
  document.title = 'Finance Dev Core - ' + page;
  $('new-entry').hidden = page !== 'Visão geral';
  $('title').textContent = page;
  $('nav').innerHTML = Object.entries(sections).map(([section, pages]) => `<div class="nav-group">
    <span class="nav-section">${section}</span>
    ${pages.map(item => `<button type="button" class="${item === page ? 'active' : ''}" data-page="${item}"${item === page ? ' aria-current="page"' : ''}>
      <span>${item}</span>
    </button>`).join('')}
  </div>`).join('');
  let html;
  if (page === 'Visão geral') {
    html = dashboard();
  } else if (page === 'Resumo anual') {
    html = annual()
  } else {
    let fields = modules[page];
    const m = $('month').value,
      salMonth = page === 'Salário' ? salaryMonth(m) : 0,
      salAll = page === 'Salário' ? rows('Salário').reduce((s, x) => s + Number(x.Valor), 0) : 0,
      hint = page === 'Salário' ? 'Registre os valores recebidos do seu salário. Eles entram automaticamente nas receitas e no saldo.' : page === 'Movimentações' ? 'Registre entradas e saídas já realizadas para atualizar o saldo e o resultado mensal.' : payable.includes(page) ? 'Clique no item ou altere o status na tabela. Apenas registros pagos entram no saldo. Não duplique pagamentos em Movimentações.' : '';
    const salary = page === 'Salário' ? `<div class="cards">${metric('Salário no mês', salMonth, 'green')}${metric('Total de salários', salAll, 'accent')}</div>` : '';
    html = salary + renderRecords(fields, hint);
  }
  $('content').innerHTML = html;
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
  if ($('cancel-edit')) $('cancel-edit').onclick = () => {
    editingIndex = null;
    render();
    $('entry').elements[0].focus();
  };

  form.onsubmit = event => {
    event.preventDefault();
    const previous = rows(page)[editingIndex];
    const record = {...previous, ...Object.fromEntries(new FormData(form))};
    if (payable.includes(page)) {
      if (record.Status === 'Pago') record.Pagamento ??= new Date().toLocaleDateString('sv-SE');
      else delete record.Pagamento;
    }
    if (previous) db[page][editingIndex] = record;
    else db[page] = [...rows(page), record];
    editingIndex = null;
    save();
    render();
    $('entry').elements[0].focus();
  };
}
$('nav').onclick = e => {
  let b = e.target.closest('[data-page]');
  if (b) {
    navigate(b.dataset.page);
    $('nav').querySelector('[aria-current="page"]').focus();
  }
};
$('content').onclick = e => {
  if (e.target.closest('[data-go]')) {
    navigate(e.target.closest('[data-go]').dataset.go);
    $('entry')?.elements[0].focus();
    return;
  }
  if (e.target.dataset.details !== undefined) {
    openModal(e.target.dataset.module || page, Number(e.target.dataset.details));
    $('modal').querySelector('[data-modal-close]').focus();
    return;
  }
  if (e.target.dataset.edit !== undefined) {
    editingIndex = Number(e.target.dataset.edit);
    render();
    $('entry').elements[0].focus();
    return;
  }
  if (e.target.dataset.delete !== undefined && confirm('Excluir este registro?')) {
    const deletedIndex = Number(e.target.dataset.delete);
    db[page].splice(deletedIndex, 1);
    if (editingIndex === deletedIndex) editingIndex = null;
    else if (editingIndex !== null && deletedIndex < editingIndex) editingIndex--;
    save();
    render();
    return;
  }
  if (!e.target.closest('button,select,input,a')) {
    const row = e.target.closest('[data-open-mod]');
    if (row) openModal(row.dataset.openMod, Number(row.dataset.openIdx));
  }
};
$('month').onchange = render;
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
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('modal').hidden) closeModal();
});
$('new-entry').onclick = () => {
  navigate('Movimentações');
  $('entry').elements[0].focus();
};
let hidden = false;

function salarySummary(month) {
  const monthEnd = `${month}-31`;
  const monthStart = `${month}-01`;
  const salary = salaryMonth(month);
  let previousBalance = 0;
  let paidBills = 0;

  for (const entry of ledger()) {
    if (entry._module === 'Salário' && entry.Data < monthStart) {
      previousBalance += Number(entry.Valor);
    }
    if (entry._module === 'Contas fixas') {
      if (entry.Data < monthStart) previousBalance -= Number(entry.Valor);
      else if (entry.Data <= monthEnd) paidBills += Number(entry.Valor);
    }
  }

  const remaining = previousBalance + salary - paidBills;
  return `<section class="panel" aria-labelledby="salary-summary-title">
    <h3 id="salary-summary-title">Salário e contas fixas</h3>
    <div class="cards">
      ${metric('Saldo do mês anterior', previousBalance, previousBalance >= 0 ? 'green' : 'red')}
      ${metric('Salário no mês', salary, 'accent')}
      ${metric('Descontado no mês', paidBills, 'red')}
      ${metric('Saldo de salário', remaining, remaining >= 0 ? 'green' : 'red')}
    </div>
    <p class="muted">O saldo anterior passa para o mês seguinte. As contas fixas entram no desconto pela data do pagamento.</p>
    <button data-go="Salário">Salário</button>
    <button type="button" data-go="Contas fixas">Ver contas fixas</button>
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
  return `<div class="trend">
    <svg viewBox="0 0 600 180" role="img" aria-label="Saldo mensal" aria-hidden="${hidden}">
      <path d="M0 45H600M0 90H600M0 135H600" stroke="#1F1F26"/>
      <polyline points="${points.join(' ')}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/>
      ${points.map(([x,y],i) => `<circle cx="${x}" cy="${y}" r="${i===5?4:2}" fill="currentColor"><title>${series[i].label}: ${money(values[i])}</title></circle>`).join('')}
    </svg>
    <div>${series.map(({label}) => `<span>${label}</span>`).join('')}</div>
  </div>`;
}

function balanceAt(entries, month) {
  return entries.filter(x => x.Data.slice(0, 7) <= month)
    .reduce((sum, x) => sum + (x.Tipo === 'Receita' ? 1 : -1) * Number(x.Valor), 0);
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
        <td class="${income?'green':''}">${income?'+':'−'} ${money(x.Valor)}</td>
      </tr>`;
    }).join('')}</tbody></table></div>`;
}

function dashboard() {
  const m = $('month').value,
    [r, d] = totals(m),
    all = ledger(),
    balance = balanceAt(all, m),
    g = rows('Metas').reduce((a, x) => a + Number(x['Valor guardado']), 0),
    year = m.slice(0, 4),
    months = Array.from({
      length: 12
    }, (_, i) => totals(year + '-' + String(i + 1).padStart(2, '0'))),
    max = Math.max(1, ...months.flat()),
    cats = Object.create(null);
  all.filter(x => x.Tipo === 'Despesa' && x.Data.startsWith(m)).forEach(x => cats[x.Categoria] = (cats[x.Categoria] || 0) + Number(x.Valor));
  const recent = all.filter(x => x.Data.startsWith(m)).sort((a, b) => b.Data.localeCompare(a.Data)).slice(0, 5),
    today = new Date().toLocaleDateString('sv-SE'),
    due = payable.flatMap(p => rows(p).map((x, i) => ({
      ...x,
      _module: p,
      _index: i,
      n: x.Descrição || x.Credor || x.Cartão
    })).filter(x => status(p, x) !== 'Pago')).sort((a, b) => a.Vencimento.localeCompare(b.Vencimento)).slice(0, 5);
  return `<div class="cards overview">
    ${metric('Saldo disponível',balance,'green')}
    ${metric('Receitas do mês',r,'')}
    ${metric('Despesas do mês',d,'')}
  </div>
  <div class="dashgrid">
    <div class="panel"><h3>Saldo nos últimos 6 meses</h3>${balanceChart(all,m)}</div>
    <div class="panel"><h3>Despesas por categoria</h3>${Object.entries(cats).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`<div class="category"><div>${esc(k)} <strong class="amount">${money(v)}</strong></div><div class="track"><div class="fill" style="width:${d?v/d*100:0}%"></div></div></div>`).join('')||'<p class="muted">Nenhuma despesa neste mês.</p>'}</div>
  </div>
  <section class="panel">
    <h3>Últimos lançamentos</h3>
    ${recentTable(recent)}
    <button data-go="Movimentações">Ver movimentações</button>
  </section>
  <div class="cards">
    ${metric('Resultado do mês',r-d,r>=d?'green':'red')}
    ${metric('Guardado em metas',g,'accent')}
  </div>
  ${salarySummary(m)}
  <div class="panel"><h3>Fluxo financeiro · ${year}</h3><div class="legend"><span class="green">● Receitas</span> <span class="red">● Despesas</span></div><div class="chart">${months.map(([a,b],i)=>`<div class="monthbar"><div class="pair"><div class="income" style="height:${a/max*100}%" title="Receitas: ${money(a)}"></div><div class="expense" style="height:${b/max*100}%" title="Despesas: ${money(b)}"></div></div><small>${['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'][i]}</small></div>`).join('')}</div></div>
  <div class="dashgrid secondary">
    <div class="panel"><h3>Próximos vencimentos</h3>${due.map(x=>`<div class="item clickable" data-open-mod="${esc(x._module)}" data-open-idx="${x._index}"><div>${esc(x.n)}<small class="${x.Vencimento<today?'red':''}">${esc(x.Vencimento)} ${x.Vencimento<today?'· Atrasado':''}</small></div><strong class="amount">${money(x.Valor)}</strong></div>`).join('')||'<p class="muted">Nenhuma conta ou dívida pendente.</p>'}<button data-go="Contas fixas">Ver contas</button></div><div class="panel goals"><h3>Metas financeiras</h3>${rows('Metas').map(x=>{let a=Number(x['Valor guardado']),b=Number(x['Valor alvo']),pct=b>0?Math.round(a/b*100):0;return `<div class="category"><div>${esc(x.Objetivo)} <strong>${pct}%</strong></div><div class="track"><div class="fill" style="width:${Math.min(100,pct)}%"></div></div><small class="amount">${money(a)} / ${money(b)}</small></div>`}).join('')||'<p class="muted">Comece cadastrando uma meta.</p>'}<button data-go="Metas">Gerenciar metas</button></div></div>`
}
$('privacy').onclick = () => {
  hidden = !hidden;
  $('privacy').textContent = hidden ? 'Mostrar valores' : 'Ocultar valores';
  $('privacy').setAttribute('aria-pressed', String(hidden));
  render()
};
function setRegistration(creating) {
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
  password.minLength = creating ? 15 : 6;
  password.autocomplete = creating ? 'new-password' : 'current-password';
  password.value = '';
  if (password.type === 'text') $('toggle-password').click();
  $('message').textContent = '';
  form.elements.email.focus();
}
$('register').onclick = () => setRegistration($('auth-submit').value === 'login');
fetch('/api/config')
  .then(response => response.ok ? response.json() : null)
  .then(config => { $('register').hidden = config?.registration_enabled !== true; })
  .catch(() => {});

start();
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
    $('message').textContent = 'Servidor indisponível';
  }
}
$('loginform').onsubmit = async e => {
  e.preventDefault();
  const a = Object.fromEntries(new FormData(e.target));
  try {
    const creating = $('auth-submit').value === 'register';
    $('register').disabled = $('auth-submit').disabled = true;
    const r = await fetch('/api/' + (creating ? 'register' : 'login'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(a)
    });
    if (r.status === 401) throw Error('E-mail ou senha incorretos.');
    if (r.status === 422 && creating) throw Error('Confira o e-mail e use uma senha forte com pelo menos 15 caracteres.');
    if (r.status === 403 && creating) throw Error('O cadastro público está desativado.');
    if (r.status === 429) throw Error('Muitas tentativas. Aguarde e tente novamente.');
    if (!r.ok) throw Error('Não foi possível acessar. Verifique os dados e tente novamente.');
    if (creating) {
      setRegistration(false);
      $('message').textContent = 'Solicitação recebida. Digite a senha para entrar. Se o e-mail já estava cadastrado, a senha anterior continua válida.';
      $('auth-password').focus();
      return;
    }
    e.target.reset();
    $('message').textContent = '';
    await start();
  } catch (err) {
    $('message').textContent = err.message;
  } finally {
    $('register').disabled = $('auth-submit').disabled = false;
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
    alert('Existem alterações não salvas. Confira a mensagem do dashboard antes de sair.');
    button.disabled = false;
    $('app').inert = false;
    button.textContent = 'Sair da conta';
    return;
  }
  try {
    const response = await fetch('/api/logout', {method: 'POST'});
    if (!response.ok) throw Error();
    closeModal();
    db = {};
    dashboardVersion = undefined;
    editingIndex = null;
    searchTerm = '';
    recordFilter = '';
    page = 'Visão geral';
    hidden = false;
    $('privacy').textContent = 'Ocultar valores';
    $('privacy').setAttribute('aria-pressed', 'false');
    document.body.classList.remove('private');
    $('content').replaceChildren();
    $('app').hidden = true;
    document.title = 'Finance Dev Core - Entrar';
    $('login').hidden = false;
    $('loginform').reset();
    showSaveStatus('');
    $('message').textContent = 'Sessão encerrada.';
    $('loginform').elements.email.focus();
  } catch {
    showSaveStatus('Não foi possível sair. Tente novamente.', true);
  } finally {
    button.disabled = false;
    $('app').inert = false;
    button.textContent = 'Sair da conta';
  }
};
$('import').onclick = async () => {
  if (Object.keys(db).length || !confirm('Importar dados locais antigos para esta conta vazia?')) return;
  try {
    db = JSON.parse(localStorage.getItem('finance-black-v1') || '{}');
    save();
    await queue;
    render();
    alert('Importação concluída.');
  } catch {
    alert('Importação não concluída.');
  }
};

$('toggle-password').onclick = () => {
  const p = $('auth-password'),
    show = p.type === 'password';
  p.type = show ? 'text' : 'password';
  $('toggle-password').textContent = show ? 'Ocultar senha' : 'Mostrar senha';
  $('toggle-password').setAttribute('aria-pressed', String(show));
};
