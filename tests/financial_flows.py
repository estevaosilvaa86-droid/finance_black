"""End-to-end checks for the disposable account from browser_security.py."""
from playwright.sync_api import expect


def check_finances(tab, origin):
    tab.set_default_timeout(7000)
    tab.set_viewport_size({'width': 1366, 'height': 900})
    tab.locator('#month').fill('2026-12')
    tab.locator('#month').dispatch_event('change')

    def page(name):
        target = tab.locator(f'[data-page="{name}"]')
        if not target.is_visible():
            tab.locator('#more').click()
        target.click()
        expect(tab.locator('#title')).to_have_text(name)

    def saved():
        expect(tab.locator('#save-status')).to_have_text('Alterações salvas.')

    def add(name, values):
        page(name)
        for field, value in values.items():
            control = tab.locator(f'#entry [name="{field}"]')
            if field in ('Tipo', 'Status'):
                control.select_option(value)
            else:
                control.fill(value)
        tab.locator('#entry button').first.click()
        saved()

    tab.locator('[data-delete="0"]').click()
    expect(tab.locator('#confirm')).to_contain_text('Excluir registro')
    tab.locator('#confirm-ok').click()
    saved()
    expect(tab.locator('[data-record]')).to_have_count(0)
    page('Visão geral')
    tab.locator('#new-entry').click()
    expect(tab.locator('#entry input').first).to_be_focused()
    add('Salário', {'Descrição':'Anterior', 'Data':'2026-11-01', 'Valor':'500'})
    add('Salário', {'Descrição':'Mensal', 'Data':'2026-12-01', 'Valor':'2500'})
    add('Movimentações', {'Descrição':'Mercado', 'Categoria':'Compras', 'Tipo':'Despesa',
                         'Data':'2026-12-02', 'Valor':'125.75'})
    add('Metas', {'Objetivo':'Reserva', 'Valor alvo':'1000', 'Valor guardado':'350'})
    add('Investimentos', {'Ativo':'Fundo', 'Valor aplicado':'230', 'Valor atual':'240'})
    for module, fields in [('Dívidas', {'Credor':'Banco'}), ('Cartões', {'Cartão':'A', 'Descrição':'Loja'}),
                           ('Contas fixas', {'Descrição':'Luz'})]:
        add(module, dict(fields, Vencimento='2026-12-03', Valor='100', Status='Pendente'))
        tab.locator('[data-details="0"]').click()
        tab.locator('[data-modal-status="Pago"]').click()
        saved()
        tab.keyboard.press('Escape')
        expect(tab.locator('[data-status="0"]')).to_have_value('Pago')
        tab.locator('[data-status="0"]').select_option('Pendente')
        saved()

    page('Visão geral')
    for metric, amount in zip(tab.locator('.overview strong').all(), ['2.874,25','2.500,00','125,75'], strict=True):
        expect(metric).to_contain_text(amount)
    expect(tab.locator('.trend circle')).to_have_count(6)
    expect(tab.locator('.goals')).to_contain_text('35%')
    expect(tab.locator('.recent tbody tr')).to_have_count(2)
    tab.locator('#privacy').click()
    expect(tab.locator('.overview strong').first).to_have_css('filter', 'blur(7px)')
    tab.locator('#privacy').click()
    page('Resumo anual')
    expect(tab.locator('tbody tr')).to_have_count(12)
    expect(tab.locator('tbody tr').last).to_contain_text('2.374,25')
    stored = tab.request.get(origin+'/api/data').json()
    assert len(stored) == 7
    tab.reload()
    expect(tab.locator('#app')).to_be_visible()
    assert tab.request.get(origin+'/api/data').json() == stored
    for width in [320, 390, 768, 1024, 1440]:
        tab.set_viewport_size({'width':width, 'height':844})
        for name in ['Visão geral', *stored, 'Resumo anual']:
            page(name)
            assert tab.evaluate('document.documentElement.scrollWidth <= innerWidth'), (name, width)
    check_interface(tab, origin, stored)
    print('Financial checks passed: seven modules, totals, status, privacy, reload, 45 layouts, '
          'confirmation dialog, modal focus and import guard.')


def check_interface(tab, origin, stored):
    """Diálogo de confirmação, foco do modal e proteção da importação."""
    tab.set_viewport_size({'width': 1366, 'height': 900})
    tab.locator('[data-page="Movimentações"]').click()
    before = tab.locator('[data-record]').count()
    tab.locator('[data-delete="0"]').click()
    expect(tab.locator('#confirm')).to_have_attribute('open', '')
    tab.keyboard.press('Escape')
    expect(tab.locator('#confirm')).not_to_have_attribute('open', '')
    expect(tab.locator('[data-record]')).to_have_count(before)

    tab.locator('[data-page="Contas fixas"]').click()
    opener = tab.locator('[data-details="0"]')
    opener.click()
    expect(tab.locator('#modal')).to_be_visible()
    tab.keyboard.press('Escape')
    expect(tab.locator('#modal')).to_be_hidden()
    expect(opener).to_be_focused()

    # Importar só vale para conta vazia: com lançamentos, avisa e não altera nada.
    tab.evaluate("localStorage.setItem('finance-black-v1', JSON.stringify({Metas:[{Objetivo:'Antiga','Valor alvo':1,'Valor guardado':0}]}))")
    tab.get_by_role('button', name='Importar dados antigos').click()
    expect(tab.locator('.toast').last).to_contain_text('sem lançamentos')
    assert tab.request.get(origin + '/api/data').json() == stored
    tab.evaluate("localStorage.removeItem('finance-black-v1')")
