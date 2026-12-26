# Finance DevCore

Painel de finanças pessoais que mostra quanto dá para gastar por dia, o que vence e o que precisa de atenção. Reúne saldo, contas, cartões, metas e investimentos em um só lugar. Foi feito com foco em segurança: verificação em duas etapas, sessões que expiram, histórico de ações e dados separados por conta.

![Painel com saldo, livre para gastar e próximas ações](docs/finance-painel.png)

| Login | Calendário | Celular |
|---|---|---|
| <img src="docs/finance-login.png" width="360" alt="Tela de login"> | <img src="docs/finance-calendario.png" width="360" alt="Calendário com vencimentos e saldo previsto"> | <img src="docs/finance-celular.png" width="180" alt="Painel no celular"> |

> Os valores das imagens são fictícios.

## Funcionalidades

- **Primeiros passos:** um guia de 5 passos leva a conta nova da primeira renda à primeira meta.
- **Livre para gastar:** renda menos gastos, contas a vencer e metas, com o valor por dia até o fim do mês.
- **O que fazer agora:** avisos de contas em atraso, limites estourados e risco de saldo negativo, cada um com a ação ao lado.
- **Calendário:** entradas e vencimentos por dia, com o saldo previsto até o fim do mês.
- **Plano do mês:** divisão 50/30/20, limites sugeridos pela sua média e custos que se repetem.
- **Quitar dívidas:** compara as estratégias avalanche e bola de neve, com juros e data do último pagamento.
- **Lançamento rápido:** registra um gasto em poucos toques, a partir de qualquer página.
- **Visão geral:** saldo, receitas e despesas do mês, evolução em 6 meses e gastos por categoria.
- **Saúde financeira:** saldo previsto, taxa de poupança, patrimônio líquido e duração da reserva de emergência.
- **Lançamentos:** salário, movimentações, cartões com parcelas, contas fixas recorrentes e dívidas, com busca e filtros.
- **Planejamento:** orçamento por categoria, metas com prazo e aportes, e rendimento dos investimentos.
- **Resumo anual:** totais mês a mês e exportação em CSV para planilhas.
- **No celular:** navegação por barra inferior e instalação na tela inicial como aplicativo.
- **Importação de extrato:** arquivos OFX ou CSV do banco, lidos só no navegador e sem repetir lançamentos.
- **Alterações protegidas:** se a sessão expira ou outra aba salva antes, o que você digitou pode ser reenviado sem apagar o que a outra aba gravou.
- **Privacidade (LGPD):** exportar os próprios dados, excluir a conta e esconder os valores na tela.

## Segurança

- Senhas com Argon2 e consulta a senhas vazadas, sem enviar a senha.
- Verificação em duas etapas (TOTP) com códigos de recuperação.
- Limite de tentativas, sessão que expira por inatividade e histórico sem valores financeiros.
- Política de conteúdo (CSP), conferência de origem e limite de tamanho em todas as requisições.

Detalhes e limitações em [docs/AUDITORIA_SEGURANCA.md](docs/AUDITORIA_SEGURANCA.md).

## Arquitetura

```mermaid
flowchart LR
    N["Navegador<br>static/ (HTML, CSS, JS)"] -->|JSON + cookie de sessão| P["Proteção das requisições<br>app/security.py"]
    P --> R["Rotas<br>auth, data, account"]
    R --> C["Regras comuns<br>core, validation, mfa"]
    C --> B[("PostgreSQL em produção<br>SQLite na sua máquina")]
    R --> B
```

O mesmo servidor entrega o site e a API. Os lançamentos de cada conta ficam em um único JSON, com limite de 2 MB por conta.

| Parte | Tecnologias |
|---|---|
| Back-end | Python 3.13, FastAPI, SQLAlchemy 2 |
| Banco | PostgreSQL em produção, SQLite local |
| Front-end | HTML, CSS e JavaScript em módulos nativos, sem framework nem etapa de build |
| Testes | unittest e Playwright |

## Pastas

```text
main.py              Ponto de entrada: monta o app
create_account.py    Cria uma conta pelo terminal
app/                 Back-end: rotas, regras, segurança e banco
static/              Site: página, estilos, fonte e módulos em js/
scripts/             Backup, migração e busca por segredos
sql/                 Usuário do banco com permissões mínimas
tests/               Testes da API, do navegador e do backup
docs/                Documentação e imagens
.github/workflows/   Testes automáticos no GitHub
render.original.yaml Configuração da hospedagem no Render
```

O que cada arquivo faz está explicado em [docs/CODIGO.md](docs/CODIGO.md).

## Como rodar

Você precisa do Python 3.13.

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate    Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
python -m uvicorn main:app --reload
```

Abra http://localhost:8000 e crie uma conta. Os dados ficam em `finance.db`, na sua máquina.

## Como testar

```bash
pip install -r requirements-test.txt
python -m unittest tests.test_security tests.test_validation
python tests/browser_security.py
```

O segundo teste abre o Microsoft Edge. Para usar o Chrome, defina `TEST_BROWSER=chrome`. Os testes usam bancos descartáveis e dados fictícios.

## Como publicar

O passo a passo está em [docs/ENTREGA.md](docs/ENTREGA.md). A configuração de produção do Render fica em `render.original.yaml` e usa a branch `main`.

## Licença

Código sob a [licença MIT](LICENSE). A fonte Manrope tem [licença própria](static/manrope-OFL.txt).

---
Projeto de estudo de [Estevão Silva](https://github.com/estevaosilvaa86-droid), estudante de Análise e Desenvolvimento de Sistemas.
