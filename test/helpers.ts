import { readFileSync } from "node:fs";
import { Evidence } from "../src/domain/types.js";

export const fixture = (name: string): Evidence =>
  Evidence.parse(JSON.parse(readFileSync(new URL(`../fixtures/demo/${name}.json`, import.meta.url), "utf8")));
