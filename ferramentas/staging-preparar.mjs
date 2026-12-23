// Prepara o ambiente de teste (staging) da Gestão na sua máquina: cria .dev.vars.staging com
// um token novo para o agente (AGENTE_TOKEN) e uma senha nova para o /admin do staging.
// Nada disso vale em produção. Uso: npm run staging:preparar   (depois: npm run staging)
import { createHash, randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

const arquivo = new URL("../.dev.vars.staging", import.meta.url);
if (existsSync(arquivo) && !process.argv.includes("--novo")) {
  console.log(".dev.vars.staging já existe. Para gerar token e senha novos: npm run staging:preparar -- --novo");
  process.exit(0);
}
const token = randomBytes(32).toString("hex");
const senha = "staging-" + randomBytes(6).toString("hex");
const sal = randomBytes(16).toString("hex");
const hash = createHash("sha256").update(sal + senha).digest("hex");
writeFileSync(
  arquivo,
  `# Ambiente de teste (staging). Não use estes valores em produção. Este arquivo não vai para o Git.\nAGENTE_TOKEN=${token}\nADMIN_SAL=${sal}\nADMIN_HASH=${hash}\n`
);
console.log("Pronto. Guarde estes dados (só valem no staging local):");
console.log("  Senha do /admin:  " + senha);
console.log("  Token do agente:  " + token);
console.log("Agora rode: npm run staging   e abra http://localhost:8787/admin/");
