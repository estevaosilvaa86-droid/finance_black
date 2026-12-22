"""Cria uma conta pelo terminal: `python create_account.py EMAIL`. Funciona mesmo
com o cadastro público fechado; a senha é pedida sem aparecer na tela."""
import argparse
from getpass import getpass

from fastapi import HTTPException
from pydantic import ValidationError


def main():
    parser = argparse.ArgumentParser(description='Cria uma conta no banco configurado.')
    parser.add_argument('email')
    args = parser.parse_args()
    password = getpass('Senha da conta: ')
    if len(password) < 15:
        parser.error('Use pelo menos 15 caracteres.')
    if password != getpass('Confirme a senha: '):
        parser.error('As senhas precisam ser iguais.')

    from app.auth import Credentials, create_account

    try:
        create_account(Credentials(email=args.email, password=password), private=True)
    except ValidationError:
        parser.error('Confira o formato do e-mail e o tamanho da senha.')
    except HTTPException as error:
        parser.exit(1, f'{error.detail}\n')
    print('Conta criada.')


if __name__ == '__main__':
    main()
