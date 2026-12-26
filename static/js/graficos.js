// Gráficos desenhados com SVG e CSS, sem biblioteca externa.
import {balanceAt, state} from './estado.js';
import {esc, money, sumReais} from './util.js';

// Linha do saldo acumulado nos 6 meses até `month`.
export function balanceChart(entries, month) {
  if (!month) return '<p class="muted">Selecione um mês.</p>';
  if (!entries.some(x => x.Data.slice(0, 7) <= month)) return '<p class="muted">Sem lançamentos até este mês.</p>';
  const [year, number] = month.split('-').map(Number);
  const series = Array.from({length: 6}, (_, i) => {
    const date = new Date(year, number - 6 + i, 1);
    const key = date.toLocaleDateString('sv-SE').slice(0, 7);
    const label = date.toLocaleString('pt-BR', {month: 'short'}).replace('.', '');
    return {label, value: balanceAt(entries, key)};
  });
  const values = series.map(point => point.value);
  const min = Math.min(...values);
  const range = Math.max(...values) - min;
  const points = values.map((value, i) => [5 + i * 118, range ? 158 - 136 * (value - min) / range : 90]);
  const summary = series.map(({label}, i) => `${label}: ${money(values[i])}`).join('; ');
  return `<div class="trend">
    <div class="scale amount"><span>Mín. ${money(min)}</span><span>Máx. ${money(min + range)}</span></div>
    <svg viewBox="0 0 600 180" role="img" aria-label="${state.hidden ? 'Saldo mensal (valores ocultos)' : `Saldo mensal. ${summary}`}">
      <path d="M0 45H600M0 90H600M0 135H600" style="stroke:var(--line)"/>
      <polyline pathLength="1" points="${points.join(' ')}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/>
      ${points.map(([x, y], i) => `<circle style="--p:${i}" cx="${x}" cy="${y}" r="${i === 5 ? 5 : 4}" fill="currentColor"><title>${series[i].label}: ${money(values[i])}</title></circle>`).join('')}
    </svg>
    <div>${series.map(({label}) => `<span>${label}</span>`).join('')}</div>
  </div>`;
}

// Anel de despesas por categoria, em pares [nome, valor]; acima de 6 categorias, as menores viram "Outras".
export function breakdown(groups, total) {
  if (!total) return '<p class="muted">Nenhuma despesa neste mês.</p>';
  const colors = ['#a78bfa', '#5fd4ae', '#8ab8ff', '#ff9fb3', '#f2c879', '#7d7891'];
  groups = [...groups].sort((a, b) => b[1] - a[1]);
  if (groups.length > 6) groups.push(['Outras categorias', sumReais(groups.splice(5), item => item[1])]);
  let angle = 0;
  const stops = groups.map(([, value], i) => {
    const start = angle;
    angle += value / total * 360;
    return `${colors[i]} ${start}deg ${angle}deg`;
  });
  return `<div class="ring amount" style="background:conic-gradient(${stops.join(',')})" aria-hidden="true"></div>` +
    groups.map(([label, value], i) => `<div class="split"><span><i style="background:${colors[i]}"></i>${esc(label)} · ${(value / total).toLocaleString('pt-BR', {style: 'percent', maximumFractionDigits: 1})}</span><strong class="amount">${money(value)}</strong></div>`).join('');
}

// Saldo ao fim de cada dia do mês. O trecho depois de `day` é previsão, tracejado.
export function forecastChart(series, day) {
  const values = series.map(point => point.value);
  const max = Math.max(0, ...values), min = Math.min(0, ...values), range = max - min || 1;
  const x = i => 5 + i * 590 / (series.length - 1), y = value => 170 - 160 * (value - min) / range;
  const path = points => points.map(([i, value]) => `${x(i).toFixed(1)},${y(value).toFixed(1)}`).join(' ');
  const points = values.map((value, i) => [i, value]);
  const past = series.filter(point => point.date <= day).length;
  const label = i => Number(series[i].date.slice(8));
  const low = values.indexOf(Math.min(...values));
  return `<div class="trend forecast">
    <div class="scale amount"><span>Mín. ${money(values[low])}</span><span>Máx. ${money(Math.max(...values))}</span></div>
    <svg viewBox="0 0 600 180" preserveAspectRatio="none" role="img" aria-label="${state.hidden ? 'Saldo diário (valores ocultos)' : `Saldo diário. Menor valor: ${money(values[low])}, no dia ${label(low)}. Último dia: ${money(values.at(-1))}`}">
      <path d="M0 ${y(0)}H600" style="stroke:var(--line-strong)" vector-effect="non-scaling-stroke"/>
      ${past ? `<polyline points="${path(points.slice(0, past))}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/>` : ''}
      ${past < series.length ? `<polyline class="future" points="${path(points.slice(Math.max(0, past - 1)))}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/>` : ''}
      ${points.map(([i, value]) => `<rect x="${(x(i) - 10).toFixed(1)}" y="0" width="20" height="180" fill="transparent"><title>Dia ${label(i)}: ${money(value)}</title></rect>`).join('')}
    </svg>
    <div><span>Dia 1</span><span>Dia ${label(Math.floor(series.length / 2))}</span><span>Dia ${series.length}</span></div>
  </div>`;
}

const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

// Barras de receitas e despesas de cada mês do ano. months = [[receita, despesa], ...].
export function flowChart(months) {
  if (!months.flat().some(Boolean)) return '<p class="muted">Nenhum lançamento neste ano.</p>';
  const max = Math.max(1, ...months.flat());
  return `<div class="chart">${months.map(([a, b], i) => `<div class="monthbar" style="--m:${i}"><div class="pair"><div class="income" style="height:${a / max * 100}%" title="Receitas: ${money(a)}"></div><div class="expense" style="height:${b / max * 100}%" title="Despesas: ${money(b)}"></div></div><small>${MONTHS[i]}</small></div>`).join('')}</div>`;
}

// Valores sobem de zero até o número final com desaceleração. O último quadro
// sempre escreve o valor exato formatado, então nada fica arredondado errado.
export function countUp(nodes, duration = 900) {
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
