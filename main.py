import os, secrets, hashlib, hmac, json
from pathlib import Path
from urllib.parse import urlsplit
from datetime import datetime, timedelta, timezone
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from dotenv import load_dotenv

from database import initialize_database, make_engine

load_dotenv()
production = os.getenv('APP_ENV', 'development').strip().lower() == 'production'
configured_origin = os.getenv('APP_ORIGIN', '').strip().rstrip('/')
secure = os.getenv('COOKIE_SECURE', 'false').lower() == 'true'
registration_enabled = not production

if production:
    parsed_origin = urlsplit(configured_origin)
    if (
        parsed_origin.scheme != 'https'
        or not parsed_origin.hostname
        or parsed_origin.username is not None
        or parsed_origin.path
        or parsed_origin.query
        or parsed_origin.fragment
        or not secure
    ):
        raise RuntimeError('Produção exige APP_ORIGIN em HTTPS e COOKIE_SECURE=true.')

engine = make_engine(os.getenv('DATABASE_URL'))
if production and engine.dialect.name != 'postgresql':
    raise RuntimeError('Produção exige DATABASE_URL com PostgreSQL.')
initialize_database(engine)
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


class Credentials(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=6, max_length=128)


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def password_hash(p, s):
    return hashlib.scrypt(p.encode(), salt=bytes.fromhex(s), n=16384, r=8, p=1).hex()


def user(request):
    token = request.cookies.get('fb_session', '')
    with engine.connect() as c:
        row = c.execute(
            text('SELECT email FROM sessions WHERE token=:t AND expires>:n'),
            {'t': digest(token), 'n': datetime.now(timezone.utc).isoformat()},
        ).first()
    if not row:
        raise HTTPException(401, 'Faça login')
    return row[0]


@app.middleware('http')
async def guard(request, call_next):
    if request.method in ('POST', 'PUT', 'DELETE'):
        origin = request.headers.get('origin')
        allowed = configured_origin or str(request.base_url).rstrip('/')
        if origin != allowed:
            return Response(status_code=403)
        try:
            size = int(request.headers.get('content-length', '0'))
        except ValueError:
            return Response(status_code=400)
        if size < 0:
            return Response(status_code=400)
        if size > 2000000:
            return Response(status_code=413)
    response = await call_next(request)
    response.headers['Cache-Control'] = 'no-store'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['X-Frame-Options'] = 'DENY'
    response.headers['Referrer-Policy'] = 'no-referrer'
    return response


@app.get('/api/health')
def health():
    try:
        with engine.connect() as connection:
            connection.execute(text('SELECT 1'))
    except SQLAlchemyError:
        return Response(status_code=503)
    return {'ok': True}


@app.get('/api/config')
def public_config():
    return {'registration_enabled': registration_enabled}


def create_account(a: Credentials):
    email = a.email.strip().lower()
    if '@' not in email:
        raise HTTPException(422, 'E-mail inválido')
    salt = secrets.token_hex(16)
    try:
        with engine.begin() as c:
            c.execute(
                text('INSERT INTO accounts(email,password) VALUES(:e,:p)'),
                {'e': email, 'p': salt + ':' + password_hash(a.password, salt)},
            )
    except IntegrityError:
        raise HTTPException(409, 'Conta já cadastrada')
    return {'ok': True}


@app.post('/api/register')
def register(a: Credentials):
    if not registration_enabled:
        raise HTTPException(403, 'Cadastro público desativado')
    return create_account(a)


@app.post('/api/login')
def login(a: Credentials, response: Response):
    email = a.email.strip().lower()
    with engine.begin() as c:
        row = c.execute(
            text('SELECT password FROM accounts WHERE email=:e'), {'e': email}
        ).first()
        salt, expected = row[0].split(':') if row else ('00' * 16, '00' * 64)
        if (
            not hmac.compare_digest(password_hash(a.password, salt), expected)
            or not row
        ):
            raise HTTPException(401, 'Credenciais inválidas')
        token = secrets.token_urlsafe(32)
        c.execute(
            text('DELETE FROM sessions WHERE expires<=:n'),
            {'n': datetime.now(timezone.utc).isoformat()},
        )
        c.execute(
            text('INSERT INTO sessions VALUES(:t,:e,:x)'),
            {
                't': digest(token),
                'e': email,
                'x': (datetime.now(timezone.utc) + timedelta(hours=12)).isoformat(),
            },
        )
    response.set_cookie(
        'fb_session',
        token,
        httponly=True,
        secure=secure,
        samesite='strict',
        max_age=43200,
    )
    return {'ok': True}


@app.post('/api/logout')
def logout(request: Request, response: Response):
    with engine.begin() as c:
        c.execute(
            text('DELETE FROM sessions WHERE token=:t'),
            {'t': digest(request.cookies.get('fb_session', ''))},
        )
    response.delete_cookie('fb_session')
    return {'ok': True}


@app.get('/api/data')
def get_data(request: Request, response: Response):
    email = user(request)
    with engine.connect() as c:
        stored = c.execute(
            text('SELECT data FROM accounts WHERE email=:e'), {'e': email}
        ).scalar_one()
    response.headers['ETag'] = f'"{digest(stored)}"'
    return json.loads(stored)


@app.put('/api/data')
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
        'Contas fixas': {'Descrição', 'Vencimento', 'Valor', 'Status', 'Pagamento'},
        'Dívidas': {'Credor', 'Vencimento', 'Valor', 'Status', 'Pagamento'},
        'Metas': {'Objetivo', 'Valor alvo', 'Valor guardado'},
        'Investimentos': {'Ativo', 'Valor aplicado', 'Valor atual'},
    }
    from decimal import Decimal, InvalidOperation
    from datetime import date

    try:
        for k, rows in data.items():
            if k not in fields or not isinstance(rows, list) or len(rows) > 10000:
                raise ValueError()
            for r in rows:
                if (
                    not isinstance(r, dict)
                    or not set(r) <= fields[k]
                    or not (fields[k] - {'Pagamento', 'Status'}) <= set(r)
                ):
                    raise ValueError()
                for f, v in r.items():
                    if not isinstance(v, (str, int, float)) or len(str(v)) > 500:
                        raise ValueError()
                    if f.startswith('Valor'):
                        n = Decimal(str(v))
                        if not n.is_finite() or n < 0 or n > 100000000000:
                            raise ValueError()
                    if f in ('Data', 'Vencimento', 'Pagamento'):
                        date.fromisoformat(v)
                    if f == 'Status' and v not in ('Pago', 'Pendente'):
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
    with engine.begin() as c:
        current = c.execute(
            text('SELECT data FROM accounts WHERE email=:email'), {'email': email}
        ).scalar_one()
        expected = request.headers.get('if-match')
        if expected is not None and expected != f'"{digest(current)}"':
            raise HTTPException(412, 'O dashboard foi atualizado em outra sess?o')
        result = c.execute(
            text(
                'UPDATE accounts SET data=:data '
                'WHERE email=:email AND data=:current'
            ),
            {'data': serialized, 'email': email, 'current': current},
        )
        if result.rowcount != 1:
            raise HTTPException(412, 'O dashboard foi atualizado em outra sess?o')
    response.headers['ETag'] = f'"{digest(serialized)}"'
    return {'ok': True}


app.mount(
    '/',
    StaticFiles(directory=Path(__file__).parent / 'static', html=True),
    name='static',
)
