"""Planejamento: contas de planejamento.js com data fixa e uso real das telas
novas. Usa a conta descartável de browser_security.py."""
import json

from playwright.sync_api import expect

# Cada caso troca o estado da tela, calcula e devolve; nada é salvo.
CALCULATIONS = """async () => {
  const {state} = await import('/js/estado.js'), p = await import('/js/planejamento.js');
  const original = state.db, day = '2026-12-10', month = '2026-12', result = {};
  const move = (Descrição, Tipo, Categoria, Data, Valor) => ({Descrição, Tipo, Categoria, Data, Valor});
  const bill = (Descrição, Vencimento, Valor, extra) => ({Descrição, Vencimento, Valor, Status: 'Pendente', ...extra});
  const free = db => { state.db = db; const g = p.spendingGuide(month, day); return [g.free, g.perDay, g.estimated, g.limited]; };
  const income = [{Descrição: 'S', Data: '2026-12-05', Valor: '3000'}];
  // 3000 - 500 - 280 (100 atrasada + 180 no mês; janeiro fica fora) - 100 da meta = 2120, em 22 dias
  result.free = free({Salário: income, Movimentações: [move('M', 'Despesa', 'Lazer', '2026-12-06', '500')],
    'Contas fixas': [bill('A', '2026-11-20', '100'), bill('B', '2026-12-31', '180'), bill('C', '2027-01-02', '999')],
    Metas: [{Objetivo: 'V', 'Valor alvo': '300', 'Valor guardado': '0', Prazo: '2027-03-01'}]});
  result.estimated = free({Salário: [{...income[0], Data: '2026-11-05'}]});
  result.limited = free({Salário: income, Movimentações: [move('Antes', 'Despesa', 'Lazer', '2026-11-06', '2900')]});
  result.negative = free({Salário: income, 'Contas fixas': [bill('A', '2026-12-20', '3500')]});
  result.past = p.spendingGuide('2026-11', day);

  state.db = {Salário: income, Movimentações: [move('M', 'Despesa', 'Moradia', '2026-12-06', '1500'), move('C', 'Despesa', 'Cursos', '2026-12-07', '300')],
    Orçamentos: [{Categoria: 'cursos', 'Valor limite': '300', Grupo: 'Futuro'}]};
  result.groups = p.distribution(month).map(x => [x.name, x.used, x.target, x.pct]);

  const monthly = (name, value, months) => months.map(m => move(name, 'Despesa', 'Assinaturas', `2026-${m}-08`, value));
  state.db = {'Contas fixas': [bill('Luz', '2026-12-10', '90', {Recorrente: 'Sim'}), bill('Luz', '2027-01-10', '95', {Recorrente: 'Sim'}), bill('IPVA', '2026-12-10', '900')],
    Movimentações: [...monthly('Streaming', '55.90', ['10', '11', '12']), ...monthly('Duas vezes', '10', ['11', '12']), ...monthly('Café', '8', ['10', '11', '12', '12'])]};
  result.recurring = p.recurringCosts(month).map(x => [x.name, x.value]);

  state.db = {Salário: [{Descrição: 'S', Data: '2026-11-05', Valor: '1000'}], Movimentações: [move('M', 'Receita', 'Outros', '2026-12-25', '50')],
    'Contas fixas': [bill('Atrasada', '2026-11-20', '200'), bill('B', '2026-12-20', '900')]};
  const line = p.forecast(month, day);
  result.forecast = [9, 10, 19, 20, 25, 31].map(d => line[d - 1].value);
  result.nextMonth = p.forecast('2027-01', day)[0].value;
  result.late = p.lateBills(month).map(x => x.name);
  result.alerts = p.nextActions(month, day).map(x => x.tone);

  const debts = [{name: 'Menor', left: 10000, rate: 1}, {name: 'Cara', left: 50000, rate: 10}];
  const run = (payment, strategy) => p.simulateDebts(debts, payment, strategy);
  result.first = [run(200, 'avalanche').paid[0].name, run(200, 'snowball').paid[0].name];
  result.cheaper = run(200, 'avalanche').interest < run(200, 'snowball').interest;
  result.oneMonth = [run(651, 'avalanche').months, run(651, 'avalanche').interest];
  result.never = run(40, 'avalanche');

  state.db = {Movimentações: ['10', '11'].flatMap(m => [move('M', 'Despesa', 'Mercado', `2026-${m}-02`, '301'), move('L', 'Despesa', 'Lazer', `2026-${m}-02`, '50')]),
    Orçamentos: [{Categoria: 'lazer', 'Valor limite': '100'}]};
  result.suggested = p.suggestedBudgets(month);
  state.db = original;
  return result;
}"""

EXPECTED = {
    'free': [2120, 96.36, False, False], 'estimated': [3000, 136.36, True, False],
    'limited': [100, 4.54, False, True], 'negative': [-500, 0, False, False], 'past': None,
    'groups': [['Necessidades', 1500, 1500, 50], ['Desejos', 0, 900, 0], ['Futuro', 1500, 600, 50]],
    'recurring': [['Luz', 95], ['Streaming', 55.9]],
    'forecast': [1000, 800, 800, -100, -50, -50], 'nextMonth': -50, 'late': ['Atrasada'], 'alerts': ['bad', 'bad'],
    'first': ['Cara', 'Menor'], 'cheaper': True, 'oneMonth': [1, 51], 'never': None,
    'suggested': [{'name': 'Mercado', 'limit': 310}],
}


def check_planning(tab, origin):
    tab.set_viewport_size({'width': 1366, 'height': 900})
    result = tab.evaluate(CALCULATIONS)
    for name, value in EXPECTED.items():
        assert result[name] == value, (name, result[name], value)

    def saved():
        expect(tab.locator('#save-status')).to_have_text('Alterações salvas.')

    def stored(section):
        return tab.request.get(origin + '/api/data').json().get(section, [])

    def replace(data):
        version = tab.request.get(origin + '/api/data').headers['etag']
        assert tab.request.put(origin + '/api/data', data=json.dumps(data),
                               headers={'Origin': origin, 'Content-Type': 'application/json', 'If-Match': version}).ok
        tab.reload()
        expect(tab.locator('#app')).to_be_visible()

    # Dados próprios: esta parte roda sozinha ou depois das outras.
    before = tab.request.get(origin + '/api/data').json()
    replace({
        'Movimentações': [{'Descrição': 'Loja', 'Tipo': 'Despesa', 'Categoria': 'Compras', 'Data': '2026-12-02', 'Valor': '20'}],
        'Metas': [{'Objetivo': 'Reserva', 'Valor alvo': '1000', 'Valor guardado': '350'}],
    })
    tab.locator('#month').fill('2026-12')
    tab.locator('#month').dispatch_event('change')

    # Lançamento rápido: categoria pelo atalho, Enter salva e a descrição é opcional.
    tab.locator('#new-entry').click()
    tab.locator('#quick-form [name="Valor"]').fill('33.40')
    tab.locator('[data-chip="Compras"]').click()
    tab.locator('#quick-form [name="Data"]').fill('2026-12-10')
    tab.locator('#quick-form [name="Descrição"]').press('Enter')
    expect(tab.locator('#modal')).to_be_hidden()
    saved()
    assert stored('Movimentações')[-1] == {
        'Descrição': 'Compras', 'Tipo': 'Despesa', 'Categoria': 'Compras', 'Data': '2026-12-10', 'Valor': '33.40'}
    tab.locator('#new-entry').click()
    tab.locator('#quick-form [data-type="Receita"]').click()
    tab.locator('#quick-form [name="Valor"]').fill('10')
    tab.locator('#quick-form [name="Categoria"]').fill('<b>extra</b>')
    tab.get_by_role('button', name='Salvar e lançar outro').click()
    expect(tab.locator('#quick-form [name="Valor"]')).to_have_value('')
    saved()
    assert stored('Movimentações')[-1]['Tipo'] == 'Receita'
    expect(tab.locator('#modal .chip b')).to_have_count(0)
    tab.keyboard.press('Escape')

    # Calendário: escolher o dia filtra a agenda e escolher de novo volta ao mês.
    tab.locator('[data-page="Calendário"]').click()
    day = tab.locator('[data-day="2026-12-10"]')
    day.click()
    expect(tab.locator('.agenda h3')).to_contain_text('10 de dezembro')
    expect(tab.locator('.agenda')).to_contain_text('33,40')
    expect(day).to_be_focused()
    day.click()
    expect(tab.locator('.agenda h3')).to_have_text('Agenda do mês')
    tab.locator('#next-month').click()
    expect(tab.locator('#month')).to_have_value('2027-01')
    tab.locator('#previous-month').click()
    tab.locator('#privacy').click()
    expect(tab.locator('.days .amount').first).to_have_css('filter', 'blur(7px)')
    tab.locator('#privacy').click()

    # Aporte soma ao que já estava guardado.
    tab.locator('[data-page="Metas"]').click()
    tab.locator('[data-deposit="0"]').click()
    tab.locator('#deposit-form [name="Valor"]').fill('50.10')
    tab.locator('#deposit-form button').click()
    expect(tab.locator('#modal')).to_be_hidden()
    saved()
    assert stored('Metas')[0]['Valor guardado'] == '400.10'

    # Dívida com juros entra na simulação; um pagamento baixo demais avisa.
    tab.locator('[data-page="Dívidas"]').click()
    for field, value in {'Credor': 'Financeira', 'Vencimento': '2027-01-10', 'Valor': '1000', 'Juros ao mês': '10'}.items():
        tab.locator(f'#entry [name="{field}"]').fill(value)
    tab.locator('#entry button').first.click()
    saved()
    assert stored('Dívidas')[-1]['Juros ao mês'] == '10'
    tab.locator('[data-page="Quitar dívidas"]').click()
    expect(tab.locator('.strategy')).to_have_count(2)
    tab.locator('#debt-form input').fill('20')
    tab.get_by_role('button', name='Calcular').click()
    expect(tab.locator('.alert')).to_contain_text('não quita')

    # Limites sugeridos viram orçamentos só quando a pessoa pede.
    tab.evaluate("""async () => {
      const {state} = await import('/js/estado.js');
      state.db.Movimentações.push({Descrição: 'Ônibus', Tipo: 'Despesa', Categoria: 'Transporte', Data: '2026-11-03', Valor: '45'});
    }""")
    tab.locator('[data-page="Plano do mês"]').click()
    tab.locator('#apply-budgets').click()
    expect(tab.locator('.toast').last).to_contain_text('criado')
    saved()
    assert {'Categoria': 'Transporte', 'Valor limite': '50.00'} in stored('Orçamentos')

    # Conta nova: guia com o primeiro passo em destaque, no celular.
    tab.set_viewport_size({'width': 390, 'height': 844})
    tab.evaluate("""async () => {
      const {state} = await import('/js/estado.js'), {navigate} = await import('/js/telas.js');
      state.db = {};
      navigate('Visão geral');
    }""")
    expect(tab.locator('.steps li')).to_have_count(5)
    tab.locator('.steps .current button').click()
    expect(tab.locator('#entry [name="Descrição"]')).to_be_focused()
    tab.locator('#quick-add').click()
    expect(tab.locator('#quick-form')).to_be_visible()
    assert tab.evaluate('document.documentElement.scrollWidth <= innerWidth')
    tab.keyboard.press('Escape')

    # Devolve os dados como estavam para os testes seguintes.
    tab.once('dialog', lambda dialog: dialog.accept())  # aviso de alteração não salva
    replace(before)
    print('Planejamento: livre para gastar, 50/30/20, recorrentes, previsão, dívidas, lançamento rápido, '
          'calendário, aporte, limites sugeridos e guia passaram.')
