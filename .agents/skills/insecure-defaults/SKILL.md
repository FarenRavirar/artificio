---
name: insecure-defaults
description: "Revisa código e configuração em busca de defaults inseguros: credencial hardcoded, fallback de secret, auth fraca e opções perigosas ligadas por padrão. Use ao revisar config de deploy, env, middleware de auth ou qualquer ponto em que um valor ausente cai num default."
---

# insecure-defaults

Checklist local para revisão. Origem da ideia: plugin `insecure-defaults` de
https://github.com/trailofbits/skills (CC-BY-SA-4.0, SHA c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5).
Texto escrito neste repo, não copiado da fonte. Atribuição em `.agents/skills/ATRIBUICAO-TRAILOFBITS.md`.

## O que checar

1. **Credencial hardcoded:** senha, token, chave ou connection string literal em código, config ou fixture que vai ao repo.
2. **Fallback de secret:** `process.env.X || 'valor'` ou `?? 'valor'` onde X é segredo. Ausência do segredo deve falhar, não cair num default.
3. **Auth fraca:** comparação não constante de token, JWT sem checagem de algoritmo/expiração, cookie sem `Secure`/`HttpOnly`/`SameSite` quando deveria ter, bypass de auth em ambiente de dev que pode vazar.
4. **Defaults perigosos:** CORS `*` com credenciais, debug ligado, `verify: false` em TLS, bind em `0.0.0.0` sem necessidade, permissão ampla por padrão (`chmod 777`, role admin por padrão).
5. **Ausência de valor tratada como permissão:** campo não informado que libera acesso em vez de negar.

## Como registrar o achado

Citar arquivo e linha, o default encontrado e o comportamento se o valor faltar. Corrigir na causa: falhar na inicialização (fail closed) em vez de trocar o default por outro default.
