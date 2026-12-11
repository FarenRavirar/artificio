import { configDefaults, defineConfig } from "vitest/config";

// dist/ recebe *.test.js de builds antigos. O vitest 3 excluía dist por default;
// o 4 não exclui mais, então sem esta linha o `test` roda teste stale do dist.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "**/dist/**"],
  },
});
