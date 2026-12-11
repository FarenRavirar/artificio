// Fonte única dos excludes do vitest para os pacotes do monorepo. Os vitest.config.ts
// importam daqui por caminho relativo, em vez de repetir o mesmo bloco em cada
// pacote (Sonar: duplicação em código novo, limite 3%).
//
// dist/ recebe *.test.js compilados de builds antigos. O vitest 3 excluía dist por
// default; o 4 e o 5 não excluem mais, então sem este item o `test` roda teste stale
// do dist (medido: comments rodou dist/commentBody.test.js com código velho).
import { configDefaults } from "vitest/config";

export const vitestExclude = [...configDefaults.exclude, "**/dist/**"];
