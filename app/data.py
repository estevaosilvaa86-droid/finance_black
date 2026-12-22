"""Rotas dos lançamentos. Todos os dados de uma conta ficam num único JSON
na coluna accounts.data; a gravação usa ETag/If-Match para que duas sessões
não sobrescrevam uma à outra."""
import json
from collections import Counter
from datetime import date
from decimal import Decimal, InvalidOperation

from fastapi import APIRouter, HTTPException, Request, Response
from sqlalchemy import text

from app import config
from app.core import audit, digest, user

router = APIRouter()
CENT = Decimal('0.01')
# Campos que registros antigos podem não ter.
OPTIONAL_FIELDS = {'Pagamento', 'Status', 'Recorrente', 'Prazo'}


@router.get('/api/data')
def get_data(request: Request, response: Response):
    email = user(request)
    with config.engine.connect() as c:
        stored = c.execute(
            text('SELECT data FROM accounts WHERE email=:e'), {'e': email}
        ).scalar_one()
    response.headers['ETag'] = f'"{digest(stored)}"'
    return json.loads(stored)


@router.put('/api/data')
def put_data(data: dict, request: Request, response: Response):
    email = user(request)
    fields = {
        'Salário': {'Descrição', 'Data', 'Valor'},
        'Movimentações': {'Descrição', 'Tipo', 'Categoria', 'Data', 'Valor', 'Status'},
        'Cartões': {
            'Cartão',
            'Descrição',
            'Vencimento',
            'Valor',
            'Status',
            'Pagamento',
        },
        'Contas fixas': {'Descrição', 'Vencimento', 'Valor', 'Status', 'Pagamento', 'Recorrente'},
        'Dívidas': {'Credor', 'Vencimento', 'Valor', 'Status', 'Pagamento'},
        'Metas': {'Objetivo', 'Valor alvo', 'Valor guardado', 'Prazo'},
        'Investimentos': {'Ativo', 'Valor aplicado', 'Valor atual'},
        'Orçamentos': {'Categoria', 'Valor limite'},
    }

    try:
        for k, rows in data.items():
            if k not in fields or not isinstance(rows, list) or len(rows) > 10000:
                raise ValueError()
            for r in rows:
                if (
                    not isinstance(r, dict)
                    or not set(r) <= fields[k]
                    or not (fields[k] - OPTIONAL_FIELDS) <= set(r)
                ):
                    raise ValueError()
                for f, v in r.items():
                    if type(v) not in (str, int, float) or len(str(v)) > 500:
                        raise ValueError()
                    if f.startswith('Valor'):
                        n = Decimal(str(v))
                        if not n.is_finite() or n < 0 or n > 100000000000:
                            raise ValueError()
                        # Dinheiro tem no máximo 2 casas: recusa frações de centavo.
                        if n != n.quantize(CENT):
                            raise ValueError()
                    if f in ('Data', 'Vencimento', 'Pagamento', 'Prazo'):
                        date.fromisoformat(v)
                    if f == 'Status' and v not in ('Pago', 'Pendente'):
                        raise ValueError()
                    if f == 'Recorrente' and v not in ('Sim', 'Não'):
                        raise ValueError()
                    if f == 'Tipo' and v not in ('Receita', 'Despesa'):
                        raise ValueError()
    except (ValueError, TypeError, InvalidOperation):
        raise HTTPException(422, 'Dados inválidos')
    try:
        serialized = json.dumps(data, ensure_ascii=False, allow_nan=False)
        serialized.encode('utf-8')
    except (ValueError, UnicodeError):
        raise HTTPException(422, 'Dados inválidos')
    expected = request.headers.get('if-match')
    if expected is None:
        raise HTTPException(428, 'Atualize o dashboard antes de salvar.')
    with config.engine.begin() as c:
        current = c.execute(
            text('SELECT data FROM accounts WHERE email=:email'), {'email': email}
        ).scalar_one()
        if expected != f'"{digest(current)}"':
            raise HTTPException(412, 'O dashboard foi atualizado em outra sessão')
        result = c.execute(
            text(
                'UPDATE accounts SET data=:data '
                'WHERE email=:email AND data=:current'
            ),
            {'data': serialized, 'email': email, 'current': current},
        )
        if result.rowcount != 1:
            raise HTTPException(412, 'O dashboard foi atualizado em outra sessão')
        changes = summarize_changes(current, data)
        if changes:
            audit(c, email, 'dados_alterados', changes)
    response.headers['ETag'] = f'"{digest(serialized)}"'
    return {'ok': True}


def summarize_changes(before, after):
    """Conta registros incluídos, alterados e excluídos por seção, sem valores."""
    try:
        before = json.loads(before)
    except ValueError:
        before = {}
    if not isinstance(before, dict):
        before = {}
    summary = {}
    for section in sorted(set(before) | set(after)):
        def count(rows):
            rows = rows if isinstance(rows, list) else []
            return Counter(json.dumps(r, sort_keys=True, ensure_ascii=False) for r in rows)
        old, new = count(before.get(section)), count(after.get(section))
        removed, added = sum((old - new).values()), sum((new - old).values())
        changed = min(removed, added)
        if added or removed:
            summary[section] = {
                'incluidos': added - changed, 'alterados': changed, 'excluidos': removed - changed,
            }
    return summary
