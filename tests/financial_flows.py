"""Fluxos financeiros no navegador, com a conta descartável de browser_security.py."""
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
    expect(tab.locator('#quick-form [name="Valor"]')).to_be_focused()
    tab.keyboard.press('Escape')
    expect(tab.locator('#modal')).to_be_hidden()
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
    expect(tab.locator('.stat span').first).to_have_css('filter', 'blur(7px)')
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
        for name in ['Visão geral', *stored, 'Resumo anual', 'Calendário', 'Plano do mês', 'Quitar dívidas']:
            page(name)
            assert tab.evaluate('document.documentElement.scrollWidth <= innerWidth'), (name, width)
    check_interface(tab)
    check_finance_features(tab)
    print('Finanças: sete seções, totais, status, privacidade, recarga, 60 layouts, '
          'confirmação e foco do modal passaram.')


def check_interface(tab):
    """Mês limpo, diálogo de confirmação e foco do modal."""
    tab.set_viewport_size({'width': 1366, 'height': 900})
    month = tab.locator('#month').input_value()
    tab.locator('[data-page="Visão geral"]').click()
    tab.locator('#month').fill('')
    tab.locator('#month').dispatch_event('change')
    expect(tab.locator('#month')).not_to_have_value('')
    assert 'Invalid' not in tab.locator('#content').inner_text()
    tab.locator('#month').fill(month)
    tab.locator('#month').dispatch_event('change')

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


def check_finance_features(tab):
    """Categorias padronizadas, conta recorrente, parcelas, orçamento e extrato."""
    tab.set_viewport_size({'width': 1366, 'height': 900})

    def go(name):
        tab.locator(f'[data-page="{name}"]').click()
        expect(tab.locator('#title')).to_have_text(name)

    def submit(values):
        for field, value in values.items():
            control = tab.locator(f'#entry [name="{field}"]')
            if control.evaluate('el => el.tagName') == 'SELECT':
                control.select_option(value)
            else:
                control.fill(value)
        tab.locator('#entry button').first.click()
        expect(tab.locator('#save-status')).to_have_text('Alterações salvas.')

    go('Movimentações')
    submit({'Descrição': 'Feira', 'Tipo': 'Despesa', 'Categoria': '  compras ', 'Data': '2026-12-04', 'Valor': '40'})
    expect(tab.locator('tbody tr').last).to_contain_text('Compras')  # "Compras" já existia

    go('Contas fixas')
    before = tab.locator('[data-record]').count()
    submit({'Descrição': 'Aluguel', 'Vencimento': '2026-12-05', 'Valor': '1500', 'Recorrente': 'Sim', 'Status': 'Pago'})
    expect(tab.locator('[data-record]')).to_have_count(before + 2)
    expect(tab.locator('tbody')).to_contain_text('05/01/2027')

    go('Cartões')
    before = tab.locator('[data-record]').count()
    submit({'Cartão': 'B', 'Descrição': 'Notebook', 'Vencimento': '2026-01-31', 'Valor': '1000', 'Parcelas': '3', 'Status': 'Pendente'})
    expect(tab.locator('[data-record]')).to_have_count(before + 3)
    expect(tab.locator('tbody')).to_contain_text('Notebook (3/3)')
    expect(tab.locator('tbody')).to_contain_text('28/02/2026')  # 31/01 + 1 mês = último dia de fevereiro
    expect(tab.locator('tbody')).to_contain_text('R$ 333,34')
    expect(tab.locator('#entry [name="Parcelas"]')).to_have_value('1')

    go('Orçamentos')
    submit({'Categoria': 'compras', 'Valor limite': '150'})
    expect(tab.locator('.budget')).to_contain_text('110%')  # 125,75 + 40 = 165,75 de 150
    expect(tab.locator('.budget')).to_contain_text('Excedido em R$ 15,75')
    go('Visão geral')
    expect(tab.locator('.budgets')).to_contain_text('Compras')

    go('Movimentações')
    before = tab.locator('[data-record]').count()
    csv = 'Data;Histórico;Valor\n03/12/2026;SUPERMERCADO BOM PRECO;-58,90\n05/12/2026;PIX RECEBIDO;1.200,00\n05/12/2026;PIX RECEBIDO;1.200,00\n'
    tab.locator('#statement-file').set_input_files({'name': 'extrato.csv', 'mimeType': 'text/csv', 'buffer': csv.encode('cp1252')})
    expect(tab.locator('#confirm')).to_contain_text('2 lançamentos novos')
    tab.locator('#confirm-ok').click()
    expect(tab.locator('#save-status')).to_have_text('Alterações salvas.')
    expect(tab.locator('[data-record]')).to_have_count(before + 2)
    expect(tab.locator('tbody')).to_contain_text('Alimentação')
    tab.locator('#statement-file').set_input_files({'name': 'extrato.csv', 'mimeType': 'text/csv', 'buffer': csv.encode('cp1252')})
    expect(tab.locator('.toast').last).to_contain_text('já estavam cadastrados')
    ofx = ('<OFX><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261207120000[-3:BRT]'
           '<TRNAMT>-32.50<MEMO>UBER TRIP</STMTTRN></BANKTRANLIST></OFX>')
    tab.locator('#statement-file').set_input_files({'name': 'extrato.ofx', 'mimeType': 'application/x-ofx', 'buffer': ofx.encode()})
    expect(tab.locator('#confirm')).to_contain_text('1 lançamento novo')
    tab.locator('#confirm-ok').click()
    expect(tab.locator('tbody')).to_contain_text('Transporte')
    dates = tab.evaluate("""async () => {
      const {parseDate} = await import('/js/importacao.js');
      return ['31/12/2026', '31/12/26', '20261207120000', '29/02/2028', '12/25/2026', '30/02/2026', '2026-13-01', '01/01/202'].map(parseDate);
    }""")
    assert dates == ['2026-12-31', '2026-12-31', '2026-12-07', '2028-02-29', '', '', '', ''], dates
    csv = 'Data;Descrição;Valor\n12/25/2026;INVALIDA;-10,00\n09/12/2026;VALIDA;-11,00\n'
    tab.locator('#statement-file').set_input_files({'name': 'extrato.csv', 'mimeType': 'text/csv', 'buffer': csv.encode()})
    expect(tab.locator('#confirm-text')).to_contain_text('1 linha sem data válida')
    tab.keyboard.press('Escape')

    print('Regras financeiras: categorias, contas recorrentes, parcelas, orçamentos, CSV e OFX passaram.')
