"""Regras de validação do painel, sem banco nem servidor."""
import unittest

from app.validation import InvalidDashboard, validate_dashboard

GOAL = {'Objetivo': 'Reserva', 'Valor alvo': '1000', 'Valor guardado': '0'}


class ValidationTests(unittest.TestCase):
    def rejects(self, data, message):
        with self.assertRaises(InvalidDashboard) as caught:
            validate_dashboard(data)
        self.assertEqual(str(caught.exception), message)

    def test_accepts_valid_and_legacy_records(self):
        validate_dashboard({})
        validate_dashboard({'Metas': [GOAL, dict(GOAL, Prazo='2027-06-30')]})
        validate_dashboard({'Contas fixas': [{'Descrição': 'Luz', 'Vencimento': '2026-12-10', 'Valor': 90}]})
        validate_dashboard({'Movimentações': [{
            'Descrição': 'Café', 'Tipo': 'Despesa', 'Categoria': 'Compras',
            'Data': '2026-12-11', 'Valor': 10.5, 'Status': 'Pago',
        }]})
        validate_dashboard({
            'Orçamentos': [{'Categoria': 'Lazer', 'Valor limite': '200'},
                           {'Categoria': 'Cursos', 'Valor limite': '90', 'Grupo': 'Futuro'}],
            'Dívidas': [{'Credor': 'Banco', 'Vencimento': '2026-12-10', 'Valor': '90', 'Juros ao mês': '6.5'}],
        })

    def test_messages_name_section_record_and_field(self):
        self.rejects({'Metas': [GOAL, dict(GOAL, **{'Valor alvo': '10.001'})]},
                     'Metas, registro 2, campo Valor alvo: use no máximo 2 casas decimais.')
        self.rejects({'Metas': [dict(GOAL, Prazo='30/06/2027')]},
                     'Metas, registro 1, campo Prazo: use uma data no formato AAAA-MM-DD.')
        self.rejects({'Contas fixas': [{'Descrição': 'Luz', 'Vencimento': '2026-12-10', 'Valor': '1',
                                        'Recorrente': 'Talvez'}]},
                     'Contas fixas, registro 1, campo Recorrente: use Sim ou Não.')
        self.rejects({'Orçamentos': [{'Categoria': 'X'}]}, 'Orçamentos, registro 1: falta o campo Valor limite.')
        self.rejects({'Metas': [dict(GOAL, **{'Valor alvo': True})]},
                     'Metas, registro 1, campo Valor alvo: tipo inválido.')
        self.rejects({'Metas': [dict(GOAL, **{'Valor alvo': '-1'})]},
                     'Metas, registro 1, campo Valor alvo: informe um valor entre 0 e 100 bilhões.')
        self.rejects({'Orçamentos': [{'Categoria': 'X', 'Valor limite': '1', 'Grupo': 'Luxo'}]},
                     'Orçamentos, registro 1, campo Grupo: use Necessidades ou Desejos ou Futuro.')
        for rate, message in [('100.01', 'informe uma taxa entre 0 e 100.'), ('NaN', 'informe uma taxa entre 0 e 100.'),
                              ('1.234', 'use no máximo 2 casas decimais.'), ('', 'informe um número.')]:
            self.rejects({'Dívidas': [{'Credor': 'B', 'Vencimento': '2026-12-10', 'Valor': '1', 'Juros ao mês': rate}]},
                         f'Dívidas, registro 1, campo Juros ao mês: {message}')
        self.rejects({'Metas': {}}, 'Metas: formato inválido.')

    def test_messages_never_echo_what_was_sent(self):
        secret = 'texto-enviado-pela-pessoa'
        cases = [
            {secret: []},
            {'Metas': [dict(GOAL, **{secret: 'x'})]},
            {'Metas': [dict(GOAL, **{'Valor alvo': secret})]},
            {'Metas': [dict(GOAL, Objetivo=secret * 40)]},
        ]
        for data in cases:
            with self.assertRaises(InvalidDashboard) as caught:
                validate_dashboard(data)
            self.assertNotIn(secret, str(caught.exception))


if __name__ == '__main__':
    unittest.main()
