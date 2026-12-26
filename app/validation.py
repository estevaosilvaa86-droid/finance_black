"""Confere o JSON do painel antes de gravar.

As mensagens dizem a seção, a posição do registro e o campo, mas nunca
repetem o valor enviado: ele pode ser um dado financeiro ou um texto enorme.
Nomes de seção ou de campo desconhecidos também não são repetidos.
"""
from datetime import date
from decimal import Decimal, InvalidOperation

FIELDS = {
    'Salário': {'Descrição', 'Data', 'Valor'},
    'Movimentações': {'Descrição', 'Tipo', 'Categoria', 'Data', 'Valor', 'Status'},
    'Cartões': {'Cartão', 'Descrição', 'Vencimento', 'Valor', 'Status', 'Pagamento'},
    'Contas fixas': {'Descrição', 'Vencimento', 'Valor', 'Status', 'Pagamento', 'Recorrente'},
    'Dívidas': {'Credor', 'Vencimento', 'Valor', 'Status', 'Pagamento', 'Juros ao mês'},
    'Metas': {'Objetivo', 'Valor alvo', 'Valor guardado', 'Prazo'},
    'Investimentos': {'Ativo', 'Valor aplicado', 'Valor atual'},
    'Orçamentos': {'Categoria', 'Valor limite', 'Grupo'},
}
# Campos que registros antigos podem não ter.
OPTIONAL_FIELDS = {'Pagamento', 'Status', 'Recorrente', 'Prazo', 'Juros ao mês', 'Grupo'}
DATE_FIELDS = {'Data', 'Vencimento', 'Pagamento', 'Prazo'}
CHOICES = {'Status': ('Pago', 'Pendente'), 'Recorrente': ('Sim', 'Não'), 'Tipo': ('Receita', 'Despesa'),
           'Grupo': ('Necessidades', 'Desejos', 'Futuro')}
MAX_RECORDS = 10000
MAX_TEXT = 500
MAX_AMOUNT = Decimal(100_000_000_000)
MAX_RATE = Decimal(100)  # % ao mês
CENT = Decimal('0.01')


class InvalidDashboard(ValueError):
    """Dado recusado; a mensagem pode ser mostrada a quem enviou."""


def validate_dashboard(data):
    for section, records in data.items():
        if section not in FIELDS:
            raise InvalidDashboard('Seção desconhecida.')
        if not isinstance(records, list):
            raise InvalidDashboard(f'{section}: formato inválido.')
        if len(records) > MAX_RECORDS:
            raise InvalidDashboard(f'{section}: limite de {MAX_RECORDS} registros.')
        for position, record in enumerate(records, 1):
            where = f'{section}, registro {position}'
            if not isinstance(record, dict):
                raise InvalidDashboard(f'{where}: formato inválido.')
            if not set(record) <= FIELDS[section]:
                raise InvalidDashboard(f'{where}: campo não permitido.')
            missing = sorted(FIELDS[section] - OPTIONAL_FIELDS - set(record))
            if missing:
                raise InvalidDashboard(f'{where}: falta o campo {missing[0]}.')
            for field, value in record.items():
                problem = field_problem(field, value)
                if problem:
                    raise InvalidDashboard(f'{where}, campo {field}: {problem}')


def field_problem(field, value):
    """Devolve o motivo da recusa de um campo, ou None se ele é válido."""
    # type() e não isinstance(): bool é subclasse de int e não é valor aceito.
    if type(value) not in (str, int, float):
        return 'tipo inválido.'
    if len(str(value)) > MAX_TEXT:
        return f'use até {MAX_TEXT} caracteres.'
    if field.startswith('Valor'):
        return number_problem(value, MAX_AMOUNT, 'informe um valor entre 0 e 100 bilhões.')
    if field == 'Juros ao mês':
        return number_problem(value, MAX_RATE, 'informe uma taxa entre 0 e 100.')
    if field in DATE_FIELDS:
        try:
            date.fromisoformat(value)
        except (TypeError, ValueError):
            return 'use uma data no formato AAAA-MM-DD.'
    if field in CHOICES and value not in CHOICES[field]:
        return 'use ' + ' ou '.join(CHOICES[field]) + '.'
    return None


def number_problem(value, maximum, out_of_range):
    try:
        number = Decimal(str(value))
    except InvalidOperation:
        return 'informe um número.'
    if not number.is_finite() or number < 0 or number > maximum:
        return out_of_range
    if number != number.quantize(CENT):
        return 'use no máximo 2 casas decimais.'
    return None
