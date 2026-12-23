// Ambiente de teste (staging) da Gestão: mesmo código do site, banco e KV próprios, dados fictícios e nada sai daqui.
// Liga com a variável AMBIENTE = "staging" (wrangler.jsonc, env.staging). Em produção esta variável não existe.
// Os dados de exemplo entram sozinhos no primeiro pedido, uma vez só (marca "staging_semeado" na config).

import { agora, hojeSP, somarDias } from "./banco.js";

export const ehStaging = (env) => env?.AMBIENTE === "staging";

// telefones 9 0000-000x: formato válido, mas fora de uso; e-mails no domínio .invalid, que não entrega para ninguém
export const CONTRATANTES_EXEMPLO = [
  {
    nome: "Casa Exemplo Alfa (fictícia)",
    tipo: "casa",
    contato: "Contato Alfa",
    telefone: "(31) 90000-0001",
    telefone_norm: "5531900000001",
    email: "alfa@exemplo.invalid",
    etapa: "contatar",
    proxima_acao: "Primeira abordagem (exemplo)",
    perfil: "autoral",
    nota: "Contratante fictício do ambiente de teste. Nunca recebeu mensagem.",
  },
  {
    nome: "Bar Exemplo Beta (fictício)",
    tipo: "casa",
    contato: "Contato Beta",
    telefone: "(31) 90000-0002",
    telefone_norm: "5531900000002",
    email: "beta@exemplo.invalid",
    etapa: "negociando",
    proxima_acao: "Retomar a conversa sobre data (exemplo)",
    perfil: "classicos",
    nota: "Contratante fictício do ambiente de teste. Recebeu mensagem ontem: a regra dos 3 dias bloqueia outra agora.",
  },
];

// artistas de exemplo e pisos em centavos (iguais a PISOS de src/agente.js)
export const ARTISTAS_EXEMPLO = [
  { slug: "ordem-mor", nome: "Ordem Mor", piso: 120000 },
  { slug: "athos-tibaes", nome: "Athos Tibães", piso: 30000 },
  { slug: "ossos-do-banquete", nome: "Ossos do Banquete", piso: 150000 },
];

export async function semearStaging(env) {
  if (!ehStaging(env)) return false;
  const marca = await env.DB.prepare("SELECT valor FROM config WHERE chave = 'staging_semeado'").first();
  if (marca) return false;
  const t = agora();
  const hoje = hojeSP();
  const ids = [];
  for (const c of CONTRATANTES_EXEMPLO) {
    const linha = await env.DB.prepare(
      `INSERT INTO contratantes (nome, tipo, contato, telefone, telefone_norm, email, perfil, etapa, proxima_acao, proxima_data, origem, obs, criado, atualizado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', 'Dado fictício (staging)', ?, ?) RETURNING id`
    ).bind(c.nome, c.tipo, c.contato, c.telefone, c.telefone_norm, c.email, c.perfil, c.etapa, c.proxima_acao, somarDias(hoje, 1), t, t).first();
    ids.push(linha.id);
    await env.DB.prepare("INSERT INTO notas (contratante_id, texto, criado) VALUES (?, ?, ?)").bind(linha.id, c.nota, t).run();
  }
  const ontem = new Date(Date.now() - 86400e3).toISOString();
  await env.DB.batch([
    // mensagem já registrada como enviada (pela equipe, fictícia) para o Beta, ontem
    env.DB.prepare(
      "INSERT INTO mensagens (chave, contratante_id, tipo, telefone, texto, situacao, simulada, criado, atualizado) VALUES (?, ?, 'abordagem', ?, ?, 'enviada', 0, ?, ?)"
    ).bind(crypto.randomUUID(), ids[1], CONTRATANTES_EXEMPLO[1].telefone_norm, "Olá! Mensagem fictícia do ambiente de teste.", ontem, ontem),
    // um show em consulta nos próximos 60 dias, no piso da Ossos do Banquete
    env.DB.prepare("INSERT INTO shows (data, artista, contratante_id, status, cache, criado, atualizado) VALUES (?, 'ossos-do-banquete', ?, 'consulta', 150000, ?, ?)")
      .bind(somarDias(hoje, 20), ids[1], t, t),
    env.DB.prepare("INSERT INTO config (chave, valor) VALUES ('staging_semeado', ?) ON CONFLICT(chave) DO NOTHING").bind(t),
  ]);
  return true;
}
