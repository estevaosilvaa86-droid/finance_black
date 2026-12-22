"""Ponto de entrada: monta o app FastAPI (`uvicorn main:app`).

As rotas ficam em app/auth.py, app/account.py e app/data.py; aqui só entram
a proteção das requisições, o tratamento de erros e os arquivos do site.
"""
from pathlib import Path

from fastapi import FastAPI, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app import account, auth, config, data, mfa
from app.security import PasswordCapacityError, RequestSecurity

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, debug=False)
app.add_middleware(RequestSecurity, origin=config.configured_origin, secure=config.secure)


@app.exception_handler(RequestValidationError)
async def invalid_request(request, error):
    # Resposta genérica: o detalhe do Pydantic repetiria o que foi enviado (inclusive senhas).
    return JSONResponse({'detail': 'Dados inválidos.'}, status_code=422)


@app.exception_handler(PasswordCapacityError)
async def authentication_busy(request, error):
    config.logger.warning('authentication_capacity_reached')
    return JSONResponse({'detail': 'Tente novamente em instantes.'}, status_code=503)


@app.exception_handler(mfa.MfaUnavailable)
async def mfa_unavailable(request, error):
    config.logger.error('mfa_unavailable')
    return JSONResponse({'detail': 'Verificação em duas etapas indisponível.'}, status_code=503)


@app.exception_handler(SQLAlchemyError)
async def database_error(request, error):
    config.logger.error('database_failure type=%s', type(error).__name__)
    return JSONResponse({'detail': 'Serviço temporariamente indisponível.'}, status_code=503)


@app.get('/api/health')
def health():
    try:
        with config.engine.connect() as connection:
            connection.execute(text('SELECT 1'))
    except SQLAlchemyError:
        return Response(status_code=503)
    return {'ok': True}


for module in (auth, data, account):
    app.include_router(module.router)

# Por último: o site estático responde por tudo que não é /api.
app.mount(
    '/',
    StaticFiles(directory=Path(__file__).parent / 'static', html=True),
    name='static',
)
