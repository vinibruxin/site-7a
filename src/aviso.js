// Aviso no WhatsApp da equipe quando chega pedido pelo site.
// Usa o CallMeBot (grátis, uso pessoal): só manda texto para o próprio número que ativou a chave.
// Ativação: salvar o contato do CallMeBot, mandar "I allow callmebot to send me messages" e colar
// a chave recebida em Ajustes. Telefone e chave ficam na tabela config (aviso_tel, aviso_chave).

import { agora, auditoria, json, lerConfig, txt } from "./banco.js";
import { formatarTelefone, normalizarTelefone } from "./telefone.js";
import { ehStaging } from "./staging.js";

const NADA_SAI = "Ambiente de teste: nenhum aviso sai daqui.";

const API = "https://api.callmebot.com/whatsapp.php";
const UP = "INSERT INTO config (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor";

// a chave do CallMeBot não sai do servidor; o painel só sabe se o aviso está ligado
export function semChave(c) {
  const { aviso_chave, ...resto } = c;
  return { ...resto, aviso_ativo: !!(c.aviso_tel && aviso_chave) };
}

// o que o painel pode ver: nunca a chave
export function estadoAviso(config) {
  return { telefone: config.aviso_tel ? formatarTelefone(config.aviso_tel) : "", ativo: !!(config.aviso_tel && config.aviso_chave), ultimo: config.aviso_ultimo || "" };
}

// { ok: true } ou { ok: false, erro }; não lança erro, para nunca derrubar o pedido do site
export async function enviarAviso(env, texto, config) {
  if (ehStaging(env)) return { ok: false, erro: NADA_SAI };
  const c = config || (await lerConfig(env));
  if (!c.aviso_tel || !c.aviso_chave) return { ok: false, erro: "Aviso desligado: falta o telefone ou a chave." };
  const link = `${API}?phone=%2B${c.aviso_tel}&apikey=${encodeURIComponent(c.aviso_chave)}&text=${encodeURIComponent(texto)}`;
  let ok = false, erro = "";
  try {
    const r = await fetch(link, { signal: AbortSignal.timeout(15000) });
    const corpo = (await r.text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    ok = r.ok && !/error|invalid|not (been )?activated|wrong/i.test(corpo);
    if (!ok) erro = `O CallMeBot recusou (${r.status}): ${corpo.slice(0, 200) || "sem resposta"}`;
  } catch (e) {
    erro = "Não consegui falar com o CallMeBot agora.";
  }
  const marca = `${agora()} ${ok ? "ok" : "falhou"}`;
  await env.DB.prepare(UP).bind("aviso_ultimo", marca).run().catch(() => {});
  return ok ? { ok: true } : { ok: false, erro };
}

// texto do aviso de pedido novo, com o link direto para a ficha no /admin
export function textoPedido(origem, id, p) {
  return [
    "♦️ *Pedido novo pelo site da 7A*",
    "",
    p.nome ? `Quem: ${p.nome}` : "",
    p.telefone ? `WhatsApp: ${p.telefone}${p.telNorm ? ` (https://wa.me/${p.telNorm})` : ""}` : "",
    `Artista: ${p.artista}`,
    `Evento: ${p.evento}`,
    p.data ? `Data: ${p.data.split("-").reverse().join("/")}` : "",
    p.horario ? `Horário: ${p.horario}` : "",
    p.cidade ? `Cidade: ${p.cidade}` : "",
    p.local ? `Local: ${p.local}` : "",
    p.convidados ? `Convidados: ${p.convidados}` : "",
    "",
    `Abrir na Gestão: ${origem}/admin/#contratante/${id}`,
  ].filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== "")).join("\n");
}

// rotas da equipe: GET aviso, PUT aviso, POST aviso/teste
export async function rotasAviso(req, env, partes, corpo) {
  const metodo = req.method;
  if (partes.length === 1 && metodo === "GET") return json(estadoAviso(await lerConfig(env)));
  if (partes.length === 1 && metodo === "PUT") {
    if (corpo?.desligar) {
      await env.DB.batch([env.DB.prepare(UP).bind("aviso_tel", ""), env.DB.prepare(UP).bind("aviso_chave", ""), auditoria(env, req, "desligou o aviso no WhatsApp", "config", null)]);
      return json(estadoAviso(await lerConfig(env)));
    }
    const tel = normalizarTelefone(txt(corpo?.telefone, 40));
    if (!tel.ok || !tel.numero) return json({ erro: tel.erro || "Informe o WhatsApp que vai receber os avisos.", campo: "telefone" }, 400);
    const atual = await lerConfig(env);
    const chave = txt(corpo?.chave, 60) || atual.aviso_chave;
    if (!/^[A-Za-z0-9_-]{4,60}$/.test(chave || "")) return json({ erro: "Cole a chave (apikey) que o CallMeBot mandou no seu WhatsApp.", campo: "chave" }, 400);
    await env.DB.batch([
      env.DB.prepare(UP).bind("aviso_tel", tel.numero),
      env.DB.prepare(UP).bind("aviso_chave", chave),
      auditoria(env, req, "ligou o aviso no WhatsApp", "config", null, formatarTelefone(tel.numero)),
    ]);
    return json(estadoAviso(await lerConfig(env)));
  }
  if (partes[1] === "teste" && metodo === "POST") {
    const r = await enviarAviso(env, "♦️ *7A Produtora*\n\nTeste do aviso de pedido novo. Se chegou, está tudo certo: cada pedido feito no site vai cair aqui.");
    return r.ok ? json({ ok: true }) : json({ erro: r.erro }, 502);
  }
  return json({ erro: "Rota não encontrada." }, 404);
}

/* ---------------- aviso por e-mail (Resend) ---------------- */

// cópia por e-mail de cada pedido do site e de cada ficha do Kit de Estrada, para a caixa da 7A
export const EMAIL_EQUIPE = "contato@7aprodutora.com.br";
const REMETENTE_AVISO = "Site 7A <propostas@7aprodutora.com.br>";

// { ok: true } ou { ok: false, erro }; não lança erro, para nunca derrubar o pedido do site
export async function enviarAvisoEmail(env, { assunto, texto, responderPara }) {
  if (ehStaging(env)) return { ok: false, erro: NADA_SAI };
  if (!env.RESEND_API_KEY) return { ok: false, erro: "Aviso por e-mail desligado: falta a chave do Resend na Cloudflare." };
  const e = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const corpo = String(texto || "").replace(/\*/g, "");
  const html = `<div style="background:#0A0A0A;padding:28px 20px;font-family:Montserrat,Arial,sans-serif;color:#F2EFEA">
  <div style="max-width:560px;margin:0 auto">
    <p style="font:400 22px/1 Impact,'Arial Narrow',sans-serif;text-transform:uppercase;margin:0 0 24px">7A Produtora</p>
    <p style="font-size:15px;line-height:1.6;margin:0;white-space:pre-line">${e(corpo)}</p>
  </div></div>`;
  const msg = { from: REMETENTE_AVISO, to: [EMAIL_EQUIPE], subject: assunto, html, text: corpo };
  if (responderPara && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(responderPara)) msg.reply_to = responderPara;
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" },
      body: JSON.stringify(msg),
      signal: AbortSignal.timeout(15000),
    });
    if (r.ok) return { ok: true };
    const d = await r.json().catch(() => ({}));
    return { ok: false, erro: "O Resend recusou o aviso: " + (d.message || r.status) };
  } catch {
    return { ok: false, erro: "Não consegui falar com o Resend agora." };
  }
}
