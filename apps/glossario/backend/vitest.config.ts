import { defineConfig } from "vitest/config";
import { vitestExclude } from "../../../vitest.shared.mjs";

export default defineConfig({
  test: {
    exclude: vitestExclude,
  },
});
