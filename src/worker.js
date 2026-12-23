// Site da 7A Produtora: serve os arquivos de public/ e encaixa nas páginas o conteúdo editado no /admin.
// O conteúdo editável (agenda, textos e formação dos artistas) fica no KV CONTEUDO, chave "conteudo".
// Sem nada salvo no KV, o site mostra o que está em public/ (gerado por ferramentas/gera_artistas.py).
// O sistema de gestão (/admin/, arquivo public/admin/index.html) fica em src/gestao.js, com os dados no D1 DB.

import { CASTING, fichaKitDoSite, gestao, pedidoDoSite, propostaPublica, showsPublicos } from "./gestao.js";
import { agenteAutorizado, motivoAgente, rotasAgente } from "./agente.js";
import { reciboPublico } from "./documentos.js";
import { prepararBanco } from "./banco.js";
import { ehStaging } from "./staging.js";

const CHAVE = "conteudo";
const SESSAO_DIAS = 7;
const MAX_TENTATIVAS = 10;

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

export default {
  async fetch(req, env, ctx) {
    // ambiente de teste: nenhuma página entra no Google e toda resposta diz que é staging
    if (ehStaging(env)) {
      const r = await site(req, env, ctx);
      const h = new Headers(r.headers);
      h.set("x-robots-tag", "noindex, nofollow");
      h.set("x-ambiente", "staging");
      return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
    }
    return site(req, env, ctx);
  },
};

async function site(req, env, ctx) {
  const url = new URL(req.url);
  const p = url.pathname;

  if (p.startsWith("/api/")) {
    try {
      return await api(req, env, url, ctx);
    } catch (e) {
      return json({ erro: "Algo deu errado no servidor. Tente de novo." }, 500);
    }
  }

  // a Gestão virou a página principal do /admin; o endereço antigo continua valendo (o navegador mantém o #seção)
  if (p === "/admin/gestao" || p === "/admin/gestao.html") return Response.redirect(new URL("/admin/" + url.search, req.url).toString(), 301);

  // recibo e proposta: a página é fixa e busca os dados pelo token do endereço
  const fixa = p.match(/^\/(proposta|recibo)\/[a-f0-9]{24}$/);
  if (fixa) {
    const r = await env.ASSETS.fetch(new Request(new URL("/" + fixa[1], req.url)));
    const h = new Headers(r.headers);
    h.set("x-robots-tag", "noindex");
    h.set("cache-control", "no-cache");
    return new Response(r.body, { status: r.status, headers: h });
  }

  const resp = await env.ASSETS.fetch(req);
  const tipo = resp.headers.get("content-type") || "";
  if (!tipo.includes("text/html") || p.startsWith("/admin")) return comCache(resp, p);

  // conteúdo do /admin (KV) e shows da gestão (D1) são buscados ao mesmo tempo, não um depois do outro
  const [salvo, doSistema] = await Promise.all([lerConteudo(env), showsPublicos(env, hojeSP()).catch(() => [])]);
  // antes do primeiro salvar no /admin vale o conteúdo padrão (dados/padrao.json)
  let conteudo = { ...(salvo || (await conteudoPadrao(env, req))) };
  // shows confirmados no sistema de gestão entram na agenda do site junto com os da aba Agenda
  if (doSistema.length) conteudo.agenda = [...(conteudo.agenda || []), ...doSistema];
  const slug = p === "/" || p === "/index.html" || p === "/index" ? "" : p.replace(/^\//, "").replace(/\.html$/, "");
  const r = slug ? reescreverArtista(resp, conteudo, slug) : reescreverInicio(resp, conteudo);
  const h = new Headers(r.headers);
  h.set("cache-control", "no-cache");
  return new Response(r.body, { status: r.status, headers: h });
}

/* ---------------- cache dos arquivos ---------------- */

// fotos, logos, vídeos e fontes ficam guardados no navegador por 1 dia (antes o navegador conferia cada um a cada visita);
// trocar uma imagem com o mesmo nome aparece para quem já visitou em até 1 dia
const ESTATICO = /\.(jpe?g|png|webp|gif|svg|ico|mp4|mp3|webm|woff2?|ttf|css|js)$/i;
export function comCache(resp, p) {
  if (resp.status !== 200 || p.startsWith("/admin") || !ESTATICO.test(p)) return resp;
  const h = new Headers(resp.headers);
  h.set("cache-control", "public, max-age=86400, stale-while-revalidate=604800");
  return new Response(resp.body, { status: resp.status, headers: h });
}

/* ---------------- conteúdo ---------------- */

async function lerConteudo(env) {
  const salvo = await env.CONTEUDO.get(CHAVE, "json");
  // troca única pedida em 28/10/2026: a Ossos deixou de ser "punk rock autoral" também no texto salvo pelo /admin
  const ossos = salvo?.artistas?.["ossos-do-banquete"];
  if (ossos?.resumo?.some((p) => /punk rock autoral/i.test(p))) {
    ossos.resumo = ossos.resumo.map((p) => p.replace(/punk rock autoral/gi, "rock clássico e autoral"));
    await env.CONTEUDO.put(CHAVE, JSON.stringify(salvo));
  }
  // troca única pedida em 04/12/2026: o DJ Ivan Lennon passou a tocar também House & Deep, inclusive no texto salvo pelo /admin
  const ivan = salvo?.artistas?.["dj-ivan-lennon"];
  if (ivan?.resumo?.length && !ivan.resumo.some((p) => /house & deep/i.test(p))) {
    const antes = "sucessos do pop e do pop rock, DJ Ivan Lennon";
    if (ivan.resumo.some((p) => p.includes(antes))) {
      ivan.resumo = ivan.resumo.map((p) => p.replace(antes, "sucessos do pop e do pop rock, além de sets de House & Deep, DJ Ivan Lennon"));
      await env.CONTEUDO.put(CHAVE, JSON.stringify(salvo));
    }
  }
  return salvo || null;
}

async function conteudoPadrao(env, req) {
  const r = await env.ASSETS.fetch(new Request(new URL("/dados/padrao.json", req.url)));
  return r.ok ? r.json() : { agenda: [], artistas: {} };
}

function hojeSP() {
  // data de hoje no fuso de Betim (America/Sao_Paulo), no formato AAAA-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
}

function proximas(agenda, slug) {
  const hoje = hojeSP();
  return (agenda || [])
    .filter((d) => d && d.data && d.data >= hoje && (!slug || d.artista === slug))
    .sort((a, b) => (a.data + (a.hora || "")).localeCompare(b.data + (b.hora || "")));
}

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function linkSeguro(u) {
  try {
    const x = new URL(u);
    return x.protocol === "https:" || x.protocol === "http:" ? x.href : "";
  } catch {
    return "";
  }
}

function itemAgenda(d, conteudo, mostrarArtista) {
  const [a, m, dia] = d.data.split("-").map(Number);
  const semana = DIAS[new Date(Date.UTC(a, m - 1, dia)).getUTCDay()];
  const art = conteudo.artistas?.[d.artista];
  const nome = art ? art.nome : d.artista_texto || "";
  const ingresso = linkSeguro(d.link);
  const quem = mostrarArtista && nome
    ? art
      ? `<a class="quem" href="${esc(d.artista)}.html">${esc(nome)}</a>`
      : `<span class="quem">${esc(nome)}</span>`
    : "";
  const onde = [d.local, d.cidade].filter(Boolean).map(esc).join(", ");
  const carta = mostrarArtista ? miniCarta(d.artista, nome) : "";
  // artista de fora do casting: carta simples, selo "Convidado 7A" e, sem ingresso, "Pedir data" pelo WhatsApp da 7A (nunca o do artista)
  const convidado = mostrarArtista && nome && !CASTING[d.artista];
  const pedir = convidado && !ingresso
    ? `<a class="ingresso" href="https://wa.me/5531992233295?text=${encodeURIComponent(`Olá, 7A! Quero ${nome} no meu evento.`)}" target="_blank" rel="noopener">Pedir data</a>`
    : "";
  return `<li class="data-show${carta ? " com-carta" : ""}">
        ${carta}
        <p class="quando"><span class="dia">${String(dia).padStart(2, "0")}</span><span class="mes">${MESES[m - 1]}</span></p>
        <div class="o-que">${quem}${convidado ? '<span class="selo-convidado">Convidado 7A</span>' : ""}${d.evento ? `<span class="evento">${esc(d.evento)}</span>` : ""}<span class="onde">${onde}</span><span class="hora">${esc(semana)}${d.hora ? ", " + esc(d.hora) : ""}</span></div>
        ${ingresso ? `<a class="ingresso" href="${esc(ingresso)}" target="_blank" rel="noopener">Ingressos</a>` : pedir}
      </li>`;
}

// miniatura da carta do casting: foto na carta toda (5:7), filete ouro e o índice 7A com naipe nos dois cantos, como baralho
// fotos com o canto de cima claro: ali o índice 7A fica em preto para ser lido
const TOPO_CLARO = new Set(["ordem-mor", "aenima", "dj-ivan-lennon"]);

function miniCarta(slug, nome) {
  const k = CASTING[slug];
  const arte = k
    ? `<img src="${esc(k.foto)}" alt="" loading="lazy" style="object-position:${esc(k.foco)}">`
    : `<span class="inicial">${esc((nome || "7A").trim().charAt(0))}</span>`;
  const tag = k ? "a" : "span";
  const extra = k ? ` href="${esc(slug)}.html" tabindex="-1"` : "";
  // o índice 7A nos cantos e o filete ouro são do casting; o convidado ganha só a carta simples com a inicial
  if (!k) return `<span class="mini-carta convidado" aria-hidden="true"><span class="arte">${arte}</span></span>`;
  return `<${tag} class="mini-carta${TOPO_CLARO.has(slug) ? " clara" : ""}"${extra} aria-hidden="true"><span class="arte">${arte}</span><span class="ind">7A<i></i></span><span class="ind inf">7A<i></i></span></${tag}>`;
}

function reescreverInicio(resp, conteudo) {
  const lista = proximas(conteudo.agenda);
  const html = lista.map((d) => itemAgenda(d, conteudo, true)).join("\n");
  let rw = new HTMLRewriter();
  if (lista.length) {
    rw = rw
      .on('[data-campo="agenda"]', { element: (el) => { el.setInnerContent(html, { html: true }); el.removeAttribute("hidden"); } })
      .on('[data-bloco="agenda-vazia"]', { element: (el) => el.setAttribute("hidden", "") });
  }
  return rw.transform(resp);
}

function reescreverArtista(resp, conteudo, slug) {
  const a = conteudo.artistas?.[slug];
  if (!a) return resp;
  const lista = proximas(conteudo.agenda, slug);
  const form = (a.formacao || []).filter((f) => f && f.nome);
  const resumo = (a.resumo || []).filter(Boolean);
  const dest = (a.destaques || []).filter(Boolean);
  const ideal = a.ideal ? a.ideal.charAt(0).toLowerCase() + a.ideal.slice(1) : "";

  const visivel = (on) => ({ element: (el) => (on ? el.removeAttribute("hidden") : el.setAttribute("hidden", "")) });
  const texto = (t) => ({ element: (el) => el.setInnerContent(t) });
  const html = (h) => ({ element: (el) => el.setInnerContent(h, { html: true }) });

  let rw = new HTMLRewriter();
  if (a.chamada) rw = rw.on('[data-campo="chamada"]', texto(a.chamada));
  if (resumo.length) rw = rw.on('[data-campo="resumo"]', html(resumo.map((p) => `<p>${esc(p)}</p>`).join("\n")));
  if (dest.length) rw = rw.on('[data-campo="destaques"]', html(dest.map((d) => `<li data-revela>${esc(d)}</li>`).join("\n")));
  if (ideal) rw = rw.on('[data-campo="ideal"]', texto(`Ideal para ${ideal.replace(/\.$/, "")}.`));
  rw = rw
    .on('[data-campo="formacao"]', html(form.map((f) => `<li data-revela><span class="quem">${esc(f.nome)}</span><span class="faz">${esc(f.funcao || "")}</span></li>`).join("\n")))
    .on('[data-bloco="formacao"]', visivel(form.length > 0))
    .on('[data-campo="agenda"]', html(lista.map((d) => itemAgenda(d, conteudo, false)).join("\n")))
    .on('[data-bloco="agenda"]', visivel(lista.length > 0));
  const midia = a.midia || [];
  if (midia.length) {
    rw = rw
      .on('[data-campo="midia-extra"]', {
        element: (el) => {
          const reserva = el.getAttribute("data-reserva") || "";
          el.setInnerContent(midia.map((m) => itemMidia(m, reserva)).join("\n"), { html: true });
          el.removeAttribute("hidden");
        },
      })
      .on('[data-bloco="midia-vazia"]', { element: (el) => el.setAttribute("hidden", "") });
  }
  return rw.transform(resp);
}

/* ---------------- vídeos e músicas por link ---------------- */

// de onde é o link: YouTube, Spotify, Instagram ou outro
function origem(u) {
  const h = new URL(u).hostname.replace(/^www\./, "");
  if (h === "youtu.be" || h.endsWith("youtube.com")) return "youtube";
  if (h.endsWith("spotify.com")) return "spotify";
  if (h.endsWith("instagram.com")) return "instagram";
  return "outro";
}

function idYoutube(u) {
  const x = new URL(u);
  if (x.hostname === "youtu.be") return x.pathname.slice(1);
  return x.searchParams.get("v") || (x.pathname.match(/\/(?:shorts|embed|live)\/([\w-]+)/) || [])[1] || "";
}

// ao salvar, busca título e capa de cada link novo (YouTube e Spotify têm oEmbed público)
async function completarMidia(c) {
  const tarefas = [];
  for (const a of Object.values(c.artistas)) {
    for (const m of a.midia || []) {
      if (m.capa && m.titulo) continue;
      const tipo = origem(m.url);
      const oembed = tipo === "youtube" ? "https://www.youtube.com/oembed?format=json&url=" : tipo === "spotify" ? "https://open.spotify.com/oembed?url=" : "";
      if (!oembed) continue;
      tarefas.push(
        fetch(oembed + encodeURIComponent(m.url))
          .then((r) => (r.ok ? r.json() : null))
          .then((o) => {
            if (!o) return;
            if (!m.titulo && o.title) m.titulo = String(o.title).slice(0, 120);
            if (!m.capa && o.thumbnail_url) m.capa = linkSeguro(o.thumbnail_url);
          })
          .catch(() => {})
      );
    }
  }
  await Promise.all(tarefas);
}

const NOMES = { youtube: "YouTube", spotify: "Spotify", instagram: "Instagram", outro: "Link" };

function itemMidia(m, reserva) {
  const tipo = origem(m.url);
  let capa = m.capa;
  if (!capa && tipo === "youtube") capa = `https://i.ytimg.com/vi/${idYoutube(m.url)}/hqdefault.jpg`;
  capa = capa || reserva;
  const acao = tipo === "spotify" ? "Ouvir no Spotify" : `Ver no ${NOMES[tipo]}`;
  const titulo = m.titulo || (tipo === "spotify" ? "Música" : "Vídeo");
  if (tipo === "youtube") {
    // toca aqui na página (o script da página troca a capa pelo player), com tela cheia e link para o YouTube
    return `<figure class="faixa-video" data-revela>
          <div class="tela" data-tela><button type="button" class="capa-link" data-yt="${esc(idYoutube(m.url))}" aria-label="Tocar ${esc(titulo)} aqui no site"><img src="${esc(capa)}" alt="" loading="lazy" onerror="this.onerror=null;this.src='${esc(reserva)}'"><span class="play" aria-hidden="true"></span></button></div>
          <figcaption><span class="titulo">${esc(titulo)}</span><span class="rotulo">YouTube</span><span class="acoes"><button type="button" class="link" data-ampliar>Tela cheia</button><a class="link" href="${esc(m.url)}" target="_blank" rel="noopener">Abrir no YouTube</a></span></figcaption>
        </figure>`;
  }
  if (tipo === "spotify") {
    return `<figure class="faixa-spotify" data-revela>
          <a class="capa-link" href="${esc(m.url)}" target="_blank" rel="noopener" aria-label="${esc(acao)}: ${esc(titulo)}"><img src="${esc(capa)}" alt="" loading="lazy" onerror="this.onerror=null;this.src='${esc(reserva)}'"><span class="play" aria-hidden="true"></span></a>
          <figcaption><span class="titulo">${esc(titulo)}</span><span class="rotulo">Spotify</span><a class="link" href="${esc(m.url)}" target="_blank" rel="noopener">${esc(acao)}</a></figcaption>
        </figure>`;
  }
  return `<figure class="faixa-video" data-revela>
          <div class="tela"><a class="capa-link" href="${esc(m.url)}" target="_blank" rel="noopener" aria-label="${esc(acao)}: ${esc(titulo)}"><img src="${esc(capa)}" alt="" loading="lazy" onerror="this.onerror=null;this.src='${esc(reserva)}'"><span class="play" aria-hidden="true"></span></a></div>
          <figcaption><span class="titulo">${esc(titulo)}</span><span class="rotulo">${esc(NOMES[tipo])}</span><a class="link" href="${esc(m.url)}" target="_blank" rel="noopener">${esc(acao)}</a></figcaption>
        </figure>`;
}

/* ---------------- api ---------------- */

async function api(req, env, url, ctx) {
  const rota = url.pathname.replace(/^\/api\//, "");
  const metodo = req.method;
  // além do cookie SameSite=Strict: pedido que muda dados vindo de outro site é recusado
  const origem = req.headers.get("origin");
  if (metodo !== "GET" && metodo !== "HEAD" && origem && origem !== url.origin) return json({ erro: "Pedido de outro site recusado." }, 403);

  if (rota === "conteudo" && metodo === "GET") {
    return json((await lerConteudo(env)) || (await conteudoPadrao(env, req)));
  }
  if (rota === "entrar" && metodo === "POST") return entrar(req, env);
  if (rota === "pedido" && metodo === "POST") return pedidoDoSite(req, env, ctx);
  if (rota === "kit-ficha" && metodo === "POST") return fichaKitDoSite(req, env, ctx);
  if (rota.startsWith("proposta/") && metodo === "GET") return propostaPublica(req, env, rota.slice("proposta/".length));
  if (rota.startsWith("recibo/") && metodo === "GET") {
    await prepararBanco(env);
    return reciboPublico(env, rota.slice("recibo/".length));
  }
  if (rota === "sair" && metodo === "POST") {
    const t = token(req);
    if (t) await env.CONTEUDO.delete("sessao:" + t);
    return json({ ok: true }, 200, { "set-cookie": cookie("", 0) });
  }

  // o agente comercial entra com o token dele (cabeçalho Authorization), não com a senha do painel
  const agente = agenteAutorizado(req, env);
  if (rota.startsWith("agente/")) {
    if (!agente) return json({ erro: "Token do agente inválido." }, 401);
    return rotasAgente(req, env, rota.slice("agente/".length));
  }
  if (!agente && !(await logado(req, env))) return json({ erro: "Entre com a senha para continuar." }, 401);
  if (agente) {
    if (!rota.startsWith("gestao/")) return json({ erro: "Esta rota não está liberada para o agente." }, 403);
    const corpo = metodo === "POST" || metodo === "PUT" ? await req.clone().json().catch(() => ({})) : null;
    const motivo = await motivoAgente(env, metodo, rota.slice("gestao/".length), corpo);
    if (motivo) return typeof motivo === "string" ? json({ erro: motivo }, 403) : json(motivo.libera ? { erro: motivo.erro, codigo: motivo.codigo, libera: motivo.libera } : { erro: motivo.erro, codigo: motivo.codigo }, motivo.status);
  }

  if (rota === "sessao" && metodo === "GET") return json({ ok: true });
  if (rota.startsWith("gestao/")) return gestao(req, env, rota.slice("gestao/".length), agente ? "agente" : "equipe");
  if (rota === "conteudo" && metodo === "PUT") {
    const novo = await req.json();
    const limpo = validar(novo);
    if (limpo.erro) return json(limpo, 400);
    await completarMidia(limpo);
    limpo.atualizado = new Date().toISOString();
    await env.CONTEUDO.put(CHAVE, JSON.stringify(limpo));
    return json({ ok: true, atualizado: limpo.atualizado });
  }
  if (rota === "senha" && metodo === "POST") {
    const { atual, nova } = await req.json();
    if (!(await senhaConfere(env, atual))) return json({ erro: "A senha atual não confere." }, 400);
    if (!nova || nova.length < 10) return json({ erro: "A senha nova precisa de pelo menos 10 caracteres." }, 400);
    const sal = hex(crypto.getRandomValues(new Uint8Array(16)));
    await env.CONTEUDO.put("senha", JSON.stringify({ sal, hash: await sha(sal + nova) }));
    return json({ ok: true });
  }
  return json({ erro: "Rota não encontrada." }, 404);
}

function validar(c) {
  if (!c || typeof c !== "object") return { erro: "Conteúdo inválido." };
  const txt = (s, n = 400) => String(s ?? "").trim().slice(0, n);
  const agenda = (Array.isArray(c.agenda) ? c.agenda : []).slice(0, 300).map((d) => ({
    data: /^\d{4}-\d{2}-\d{2}$/.test(d?.data || "") ? d.data : "",
    hora: /^\d{2}:\d{2}$/.test(d?.hora || "") ? d.hora : "",
    artista: txt(d?.artista, 60),
    artista_texto: txt(d?.artista_texto, 120),
    evento: txt(d?.evento, 160),
    local: txt(d?.local, 160),
    cidade: txt(d?.cidade, 80),
    link: linkSeguro(txt(d?.link, 500)),
  }));
  if (agenda.some((d) => !d.data)) return { erro: "Toda data da agenda precisa de dia, mês e ano." };
  const artistas = {};
  for (const [slug, a] of Object.entries(c.artistas || {})) {
    if (!/^[a-z0-9-]{1,60}$/.test(slug)) continue;
    artistas[slug] = {
      nome: txt(a?.nome, 80),
      chamada: txt(a?.chamada, 400),
      resumo: (a?.resumo || []).map((p) => txt(p, 2000)).filter(Boolean).slice(0, 12),
      destaques: (a?.destaques || []).map((p) => txt(p, 160)).filter(Boolean).slice(0, 12),
      ideal: txt(a?.ideal, 200),
      formacao: (a?.formacao || []).map((f) => ({ nome: txt(f?.nome, 80), funcao: txt(f?.funcao, 80) })).filter((f) => f.nome).slice(0, 20),
      midia: (a?.midia || []).map((m) => ({ url: linkSeguro(txt(m?.url, 500)), titulo: txt(m?.titulo, 120), capa: linkSeguro(txt(m?.capa, 500)) })).filter((m) => m.url).slice(0, 20),
    };
  }
  return { agenda, artistas };
}

/* ---------------- senha e sessão ---------------- */

async function sha(s) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
}
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

async function senhaConfere(env, senha) {
  if (!senha) return false;
  const trocada = await env.CONTEUDO.get("senha", "json");
  const sal = trocada ? trocada.sal : env.ADMIN_SAL;
  const alvo = trocada ? trocada.hash : env.ADMIN_HASH;
  const h = await sha(sal + senha);
  // comparação em tempo constante
  if (h.length !== alvo.length) return false;
  let d = 0;
  for (let i = 0; i < h.length; i++) d |= h.charCodeAt(i) ^ alvo.charCodeAt(i);
  return d === 0;
}

async function entrar(req, env) {
  const ip = req.headers.get("cf-connecting-ip") || "local";
  const chave = "tentativas:" + ip;
  const n = Number((await env.CONTEUDO.get(chave)) || 0);
  if (n >= MAX_TENTATIVAS) return json({ erro: "Muitas tentativas. Espere 15 minutos e tente de novo." }, 429);
  const { senha } = await req.json().catch(() => ({}));
  if (!(await senhaConfere(env, senha))) {
    await env.CONTEUDO.put(chave, String(n + 1), { expirationTtl: 900 });
    return json({ erro: "Senha incorreta." }, 401);
  }
  const t = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.CONTEUDO.put("sessao:" + t, "1", { expirationTtl: SESSAO_DIAS * 86400 });
  return json({ ok: true }, 200, { "set-cookie": cookie(t, SESSAO_DIAS * 86400) });
}

function token(req) {
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)sessao7a=([a-f0-9]{64})/);
  return m ? m[1] : "";
}

async function logado(req, env) {
  const t = token(req);
  return t ? (await env.CONTEUDO.get("sessao:" + t)) === "1" : false;
}

function cookie(v, idade) {
  return `sessao7a=${v}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${idade}`;
}

function json(dados, status = 200, extra = {}) {
  return new Response(JSON.stringify(dados), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
}
