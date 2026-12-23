// Ambiente de teste (staging) da Gestão: dados fictícios e as travas do agente comercial.
// 403 = fica com a equipe (aprovar, enviar por e-mail, fechar casa, publicar show).
// 422 = fora da regra (intervalo de 3 dias, cadastro "Teste", cachê abaixo do piso).
import { env, SELF } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BASE, cliente, clienteAgente, entrar } from "./ajuda.js";
import { hojeSP, migrar, somarDias } from "../src/banco.js";
import { ARTISTAS_EXEMPLO, CONTRATANTES_EXEMPLO, semearStaging } from "../src/staging.js";
import { enviarAviso, enviarAvisoEmail } from "../src/aviso.js";
import { nomeDeTeste } from "../src/agente.js";

const staging = () => ({ ...env, AMBIENTE: "staging" });
let api, agente, alfa, beta;

beforeAll(async () => {
  await migrar(env);
  // em produção (sem AMBIENTE) nada é semeado
  expect(await semearStaging(env)).toBe(false);
  expect(await semearStaging(staging())).toBe(true);
  // segunda vez não duplica
  expect(await semearStaging(staging())).toBe(false);
  api = cliente(await entrar());
  agente = clienteAgente();
  const { results } = await env.DB.prepare("SELECT id, nome FROM contratantes WHERE obs = 'Dado fictício (staging)' ORDER BY id").all();
  [alfa, beta] = results;
});

afterEach(() => vi.restoreAllMocks());

const show = (dados = {}) => agente("gestao/shows", "POST", { data: somarDias(hojeSP(), 30), contratante_id: alfa.id, ...dados });

describe("dados fictícios do staging", () => {
  it("2 contratantes fictícios, sem dado real", async () => {
    expect([alfa.nome, beta.nome]).toEqual(CONTRATANTES_EXEMPLO.map((c) => c.nome));
    for (const c of CONTRATANTES_EXEMPLO) {
      expect(c.email.endsWith(".invalid")).toBe(true);
      expect(c.telefone_norm.startsWith("55319000000")).toBe(true);
    }
  });
  it("artistas de exemplo com os pisos pedidos", () => {
    expect(ARTISTAS_EXEMPLO.map((a) => [a.nome, a.piso])).toEqual([["Ordem Mor", 120000], ["Athos Tibães", 30000], ["Ossos do Banquete", 150000]]);
  });
});

describe("autenticação Bearer", () => {
  it("sem token ou com token errado: 401", async () => {
    expect((await clienteAgente(null)("agente/painel")).status).toBe(401);
    expect((await clienteAgente("x".repeat(40))("agente/painel")).status).toBe(401);
    expect((await clienteAgente(null)(`gestao/contratantes/${alfa.id}`)).status).toBe(401);
  });
});

describe("rotas do agente", () => {
  it("GET /api/agente/painel: funil por etapa, shows dos próximos 60 dias e limite do dia", async () => {
    const r = await agente("agente/painel");
    expect(r.status).toBe(200);
    expect(r.etapas.contatar).toBeGreaterThanOrEqual(1);
    expect(r.etapas.negociando).toBeGreaterThanOrEqual(1);
    expect(r.shows_60_dias.some((s) => s.artista === "ossos-do-banquete" && s.contratante_id === beta.id)).toBe(true);
    expect(r.abordagens.limite).toBeGreaterThan(0);
    expect(r.abordagens.hoje).toBeTypeOf("number");
  });
  it("GET contratantes/:id e contratantes/:id/notas", async () => {
    const f = await agente(`gestao/contratantes/${alfa.id}`);
    expect(f.status).toBe(200);
    expect(f.contratante.nome).toBe(alfa.nome);
    const notas = await agente(`gestao/contratantes/${alfa.id}/notas`);
    expect(notas.status).toBe(200);
    expect(notas.length).toBeGreaterThanOrEqual(1);
  });
  it("POST mensagens/previa devolve texto e regra, sem registrar nada", async () => {
    const antes = (await env.DB.prepare("SELECT COUNT(*) n FROM mensagens").first()).n;
    const r = await agente("gestao/mensagens/previa", "POST", { contratante_id: beta.id, texto: "Olá, {{primeiro_nome}}!" });
    expect(r.status).toBe(200);
    expect(r.texto).toBe("Olá, Contato!");
    expect(r.regra.ok).toBe(false);
    expect(r.regra.codigo).toBe("intervalo");
    expect((await env.DB.prepare("SELECT COUNT(*) n FROM mensagens").first()).n).toBe(antes);
  });
  it("POST mensagens/rascunho só põe na fila da equipe; nada é enviado", async () => {
    const r = await agente("gestao/mensagens/rascunho", "POST", { contratante_id: alfa.id, texto: "Olá! Mensagem fictícia de teste do agente." });
    expect(r.status).toBe(200);
    expect(r.mensagem.situacao).toBe("rascunho");
    const fila = await agente("gestao/fila");
    expect(fila.rascunhos.some((m) => m.id === r.mensagem.id)).toBe(true);
    expect(fila.enviadas.some((m) => m.id === r.mensagem.id)).toBe(false);
    // o agente não abre nem confirma o envio
    expect((await agente(`gestao/mensagens/${r.mensagem.id}/abrir`, "POST", {})).status).toBe(403);
    expect((await agente(`gestao/mensagens/${r.mensagem.id}/confirmar`, "POST", { enviou: true })).status).toBe(403);
  });
  it("POST agente/contratantes/:id/acao exige proxima_acao e proxima_data", async () => {
    expect((await agente(`agente/contratantes/${alfa.id}/acao`, "POST", { proxima_data: somarDias(hojeSP(), 2) })).status).toBe(400);
    expect((await agente(`agente/contratantes/${alfa.id}/acao`, "POST", { proxima_acao: "Ligar" })).status).toBe(400);
    const ok = await agente(`agente/contratantes/${alfa.id}/acao`, "POST", { proxima_acao: "Cobrar resposta", proxima_data: somarDias(hojeSP(), 3), etapa: "contatado" });
    expect(ok.status).toBe(200);
    expect(ok.proxima_acao).toBe("Cobrar resposta");
  });
});

describe("travas 403 (fica com a equipe)", () => {
  let showId, token;
  beforeAll(async () => {
    const s = await show({ artista: "ordem-mor", cache: 120000 });
    showId = s.id;
    const p = await agente(`gestao/shows/${showId}/proposta`, "PUT", { formato: "Show completo", condicoes: "Exemplo" });
    token = p.token;
  });
  it("PUT shows/:id/proposta cria proposta aguardando aprovação, com token", async () => {
    const p = await agente(`gestao/shows/${showId}/proposta`);
    expect(p.situacao).toBe("aguardando_aprovacao");
    expect(token).toMatch(/^[a-f0-9]{24}$/);
  });
  it("aprovar proposta: 403", async () => {
    expect((await agente(`gestao/shows/${showId}/proposta/aprovar`, "POST", {})).status).toBe(403);
  });
  it("enviar proposta por e-mail: 403", async () => {
    expect((await agente(`gestao/shows/${showId}/proposta/email`, "POST", { para: "alfa@exemplo.invalid" })).status).toBe(403);
  });
  it("marcar casa como fechada: 403, por qualquer caminho", async () => {
    expect((await agente(`agente/contratantes/${beta.id}/acao`, "POST", { etapa: "fechado", proxima_acao: "x", proxima_data: somarDias(hojeSP(), 1) })).status).toBe(403);
    expect((await agente(`gestao/contratantes/${beta.id}/etapa`, "POST", { etapa: "fechado" })).status).toBe(403);
    expect((await agente(`gestao/contratantes/${beta.id}`, "PUT", { nome: beta.nome, etapa: "fechado" })).status).toBe(403);
  });
  it("publicar show: 403 (publicar ou confirmar)", async () => {
    expect((await show({ artista: "ordem-mor", cache: 130000, publicar: 1 })).status).toBe(403);
    expect((await show({ artista: "ordem-mor", cache: 130000, status: "confirmado" })).status).toBe(403);
  });
  it("GET /proposta/:token só abre depois que a equipe aprova", async () => {
    expect((await SELF.fetch(`${BASE}/api/proposta/${token}`)).status).toBe(404);
    const aprovada = await api(`gestao/shows/${showId}/proposta/aprovar`, "POST", {});
    expect(aprovada.situacao).toBe("aprovada");
    expect((await SELF.fetch(`${BASE}/api/proposta/${token}`)).status).toBe(200);
    expect((await SELF.fetch(`${BASE}/proposta/${token}`)).status).toBe(200);
  });
});

describe("regras 422", () => {
  it("intervalo mínimo de 3 dias entre mensagens à mesma casa", async () => {
    // o Beta recebeu mensagem ontem (dado de exemplo)
    const r = await agente("gestao/mensagens/rascunho", "POST", { contratante_id: beta.id, texto: "Oi de novo!" });
    expect(r.status).toBe(422);
    expect(r.codigo).toBe("intervalo");
    expect(r.libera).toBe(somarDias(hojeSP(Date.now() - 86400e3), 3));
    // o Alfa já tem um rascunho de hoje na fila: outro também é 422
    const casa = await api("gestao/contratantes", "POST", { nome: "Casa Exemplo Gama (fictícia)", contato: "Gama", telefone: "(31) 90000-0003", tipo: "casa" });
    expect((await agente("gestao/mensagens/rascunho", "POST", { contratante_id: casa.id, texto: "Primeira." })).status).toBe(200);
    expect((await agente("gestao/mensagens/rascunho", "POST", { contratante_id: casa.id, texto: "Segunda." })).status).toBe(422);
  });
  it('cadastro com nome "Teste" fica fora do funil', async () => {
    for (const nome of ["Teste", "teste", "Casa Teste", "TESTE 2"]) {
      const r = await agente("gestao/contratantes", "POST", { nome, telefone: "", tipo: "casa" });
      expect(r.status, nome).toBe(422);
      expect(r.codigo).toBe("teste");
    }
    expect((await agente(`gestao/contratantes/${alfa.id}`, "PUT", { nome: "Teste", telefone: CONTRATANTES_EXEMPLO[0].telefone })).status).toBe(422);
    // palavras parecidas não contam
    expect(nomeDeTeste("Bar do Testemunho")).toBe(false);
    expect(nomeDeTeste("Casa Exemplo Delta")).toBe(false);
  });
  it("cachê em centavos abaixo do piso do artista", async () => {
    for (const a of ARTISTAS_EXEMPLO) {
      const abaixo = await show({ artista: a.slug, cache: a.piso - 1 });
      expect(abaixo.status, a.nome).toBe(422);
      expect(abaixo.codigo).toBe("piso");
      const noPiso = await show({ artista: a.slug, cache: a.piso });
      expect(noPiso.id, a.nome).toBeTypeOf("number");
      expect(noPiso.cache).toBe(a.piso);
    }
  });
});

describe("no staging nada sai", () => {
  it("aviso no WhatsApp e por e-mail não chamam a internet", async () => {
    const espiao = vi.spyOn(globalThis, "fetch");
    const e = { ...staging(), RESEND_API_KEY: "re_teste" };
    expect((await enviarAvisoEmail(e, { assunto: "x", texto: "y" })).ok).toBe(false);
    expect((await enviarAviso(e, "oi", { aviso_tel: "5531900000001", aviso_chave: "abcd" })).ok).toBe(false);
    expect(espiao).not.toHaveBeenCalled();
  });
});
