"""Recuperação do que não foi salvo: conflito com outra sessão (412) e sessão
expirada (401). Usa a conta descartável de browser_security.py."""
import json

from playwright.sync_api import expect

REBASE_CASES = """async () => {
  const {rebase} = await import('/js/estado.js');
  const a = {Descrição: 'A', Valor: '1'}, b = {Descrição: 'B', Valor: '2'};
  const c = {Descrição: 'C', Valor: '3'}, d = {Descrição: 'D', Valor: '4'};
  return [
    rebase({M: [a, b]}, {M: [a, c]}, {M: [a, b, d]}),   // exclui B e inclui C sobre a versão que tem D
    rebase({M: [a, a]}, {M: [a]}, {M: [a, a, d]}),       // remove só uma das cópias
    rebase({}, {Metas: [c]}, {}),                        // seção nova
    rebase({M: [a]}, {M: [{Valor: '1', Descrição: 'A'}]}, {M: [a]}),  // mesma ordem ou não, nada muda
    rebase({M: [a]}, {M: [c, d]}, {M: [c, d]}),          // a mesma edição nas duas sessões entra uma vez
    rebase({M: [a]}, {M: [c]}, {M: [d]}),                // edições diferentes: ficam as duas
    rebase({M: [a]}, {M: [a, c]}, {M: [a, c]}),          // inclusões iguais e independentes: ficam as duas
  ];
}"""


def check_recovery(tab, origin):
    tab.set_viewport_size({'width': 1366, 'height': 900})
    a, b, c, d = ({'Descrição': x, 'Valor': v} for x, v in zip('ABCD', '1234'))
    assert tab.evaluate(REBASE_CASES) == [
        {'M': [a, d, c]}, {'M': [a, d]}, {'Metas': [c]}, {'M': [a]},
        {'M': [c, d]}, {'M': [d, c]}, {'M': [a, c, c]},
    ]

    def api(method, data=None):
        headers = {'Origin': origin}
        if data is not None:
            version = tab.request.get(origin + '/api/data').headers['etag']
            headers.update({'Content-Type': 'application/json', 'If-Match': version})
        response = tab.request.fetch(origin + '/api/data', method=method, headers=headers,
                                     data=None if data is None else json.dumps(data))
        assert response.ok, response.status
        return response.json()

    def add(description):
        tab.locator('#entry [name="Descrição"]').fill(description)
        tab.locator('#entry [name="Categoria"]').fill('Compras')
        tab.locator('#entry [name="Data"]').fill('2026-12-15')
        tab.locator('#entry [name="Valor"]').fill('5')
        tab.get_by_role('button', name='Adicionar', exact=True).click()

    def descriptions():
        return [x['Descrição'] for x in api('GET').get('Movimentações', [])]

    tab.locator('[data-page="Movimentações"]').click()

    # Outra sessão salva antes: a tela avisa, mantém o que foi digitado e reaplica.
    current = api('GET')
    current.setdefault('Movimentações', []).append(
        {'Descrição': 'Da outra sessão', 'Tipo': 'Despesa', 'Categoria': 'Compras', 'Data': '2026-12-14', 'Valor': '7'})
    api('PUT', current)
    add('Desta aba')
    expect(tab.locator('#save-status')).to_contain_text('outra sessão')
    tab.get_by_role('button', name='Resolver conflito').click()
    tab.get_by_role('button', name='Reaplicar minhas alterações').click()
    expect(tab.locator('#save-status')).to_have_text('Alterações salvas.')
    assert {'Da outra sessão', 'Desta aba'} <= set(descriptions())

    # Sessão encerrada no servidor: entrar de novo reenvia o lançamento digitado.
    assert tab.request.post(origin + '/api/logout', headers={'Origin': origin}).ok
    add('Depois de expirar')
    expect(tab.locator('#save-status')).to_contain_text('sessão expirou')
    tab.get_by_role('button', name='Entrar e reenviar').click()
    expect(tab.locator('#modal [name="email"]')).to_have_value('test@example.test')
    tab.locator('#modal [name="password"]').fill('new-fictional-password')
    tab.locator('#modal').get_by_role('button', name='Entrar e reenviar').click()
    expect(tab.locator('#save-status')).to_have_text('Alterações salvas.')
    assert 'Depois de expirar' in descriptions()

    # O servidor grava, mas a resposta se perde: reenviar não duplica o lançamento.
    def lose_response(route):
        if route.request.method != 'PUT':
            return route.continue_()
        route.fetch()
        route.abort()
    tab.route('**/api/data', lose_response)
    add('Resposta perdida')
    expect(tab.locator('#save-status')).to_contain_text('Sem conexão')
    tab.unroute('**/api/data')
    tab.get_by_role('button', name='Tentar salvar novamente').click()
    expect(tab.locator('#save-status')).to_have_text('Alterações salvas.')
    assert descriptions().count('Resposta perdida') == 1

    # Um 10.0 gravado vira 10 no navegador; isso não conta como alteração pendente.
    current = api('GET')
    current['Movimentações'][0]['Valor'] = 10.0
    api('PUT', current)
    tab.reload()
    expect(tab.locator('#app')).to_be_visible()
    assert not tab.evaluate("async () => (await import('/js/api.js')).hasUnsaved()")

    # Perto dos 2 MB a tela avisa; acima disso explica por que não salvou.
    def fill(size):
        filler = {'Tipo': 'Despesa', 'Categoria': 'x' * 400, 'Data': '2020-01-01', 'Valor': 1}
        record = dict(filler, Descrição='y' * 400)
        count = size // (len(json.dumps(record, ensure_ascii=False, separators=(',', ':')).encode()) + 1)
        tab.evaluate("""async ([record, count]) => {
          const {state} = await import('/js/estado.js'), {save} = await import('/js/api.js');
          state.db = {Movimentações: Array(count).fill(record)};
          save();
        }""", [record, count])
    before = api('GET')
    fill(1_900_000)
    expect(tab.locator('#save-status')).to_contain_text('perto do limite')
    fill(2_100_000)
    expect(tab.locator('#save-status')).to_contain_text('passaram do limite')
    api('PUT', before)
    tab.once('dialog', lambda dialog: dialog.accept())  # aviso de alteração não salva
    tab.reload()
    expect(tab.locator('#app')).to_be_visible()
    print('Recuperação: conflito 412, sessão expirada 401, resposta perdida e limite de 2 MB passaram.')
