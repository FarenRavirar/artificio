# Atribuição — trailofbits/skills

Fonte: https://github.com/trailofbits/skills
Commit (SHA) pinado: c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5
Licença do repositório: CC-BY-SA-4.0 (Attribution-ShareAlike 4.0 International)

Skills copiadas a partir desse SHA para `.agents/skills/`:

- differential-review
- sharp-edges
- variant-analysis
- audit-context-building
- semgrep

O material copiado segue a mesma licença CC-BY-SA-4.0 (atribuição e compartilhamento pela mesma licença). Os arquivos de cada skill mantêm o conteúdo original; a versão aplicada é a do SHA acima e fica registrada em `skills-lock.json`.

Skill excluída da cópia: `supply-chain-risk-auditor` (scripts fazem rede e leem token via `gh auth token`).

Skill local sem cópia: `insecure-defaults/SKILL.md` foi escrito neste repo a partir da descrição do plugin `plugins/insecure-defaults` da mesma fonte (CC-BY-SA-4.0). Não copia texto da fonte; a atribuição vale para a ideia e o escopo de checagem.

Skill de outra fonte (não é da trailofbits): `karpathy-guidelines`, de https://github.com/forrestchang/andrej-karpathy-skills @ 2c606141936f1eeef17fa3043a72095b4765b9c2. Essa URL hoje redireciona para https://github.com/multica-ai/andrej-karpathy-skills; o `skills-lock.json` registra a segunda (`multica-ai/andrej-karpathy-skills`), que é o dono que o CLI gravou.

- Uso do semgrep: o repo usa `--metrics=off` em todo comando semgrep (o `run-scans.sh` monta todos com `METRICS_OFF`, linha 551). Texto copiado da trailofbits não foi editado.
