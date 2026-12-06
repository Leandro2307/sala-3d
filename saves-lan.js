// Saves do combo do GTA 6 na lan house (pedido do usuário em 2026-12-03: "tem como a gente controlar esse combo
// do gta 6 automaticamente?"). Cada cliente do combo tem um save no PS5, conhecido pela data e hora que o jogo
// mostra na lista ("03/12/26 07:28"). Na virada da vez do PS5:
//   - quem sai tem save → o PC da casa salva o jogo por cima do save dele (a data nova fica guardada aqui);
//   - quem entra tem save → carrega o dele (cliente novo do combo, ainda sem save: o geral);
//   - quem entra não tem save, mas quem saiu tinha → carrega o save geral ("sempre voltar nele quando não
//     tiver próximo horário alugado").
// Quem aperta os botões e lê a tela é a página do PC da casa (public/js/saves-ps5.js): daqui sai o pedido
// ('saves-trabalho') e volta o resultado ('saves-feito').
//
// Guardado em room.savesGta (vai junto da config no banco, como o webhook, mas não para ninguém nem passa pelo
// limparConfig): { ligado, geral, combo, contas: { conta: { data, nome, em } }, historico }
//   geral: a data do save geral; combo: quem comprou o combo (ou ganhou 60 h do dono) entra sozinho.

const crypto = require('crypto');

const DATA_RE = /^\d{2}\/\d{2}\/\d{2} \d{2}:\d{2}$/;
const AVISO_ANTES_MS = 10 * 60_000; // "faltam 10 min: não comece missão nova"
const TRABALHO_MAX_MS = 6 * 60_000; // sem resposta do PC da casa nisso: desiste e passa ao próximo
const SEM_HUB_MAX_MS = 3 * 60_000; // sem o PC da casa na sala nisso: desiste
const HISTORICO_MAX = 40;

function criarSavesLan({ lan, vezLan, idsDaConta, guardarSala, webhookLan }) {
  const cfg = (room) => {
    const c = room.savesGta || {};
    return { ligado: !!c.ligado, geral: DATA_RE.test(c.geral || '') ? c.geral : null, combo: c.combo !== false, contas: c.contas && typeof c.contas === 'object' ? c.contas : {}, historico: Array.isArray(c.historico) ? c.historico : [] };
  };
  const rt = (room) => (room.savesRt ??= { vez: undefined, fila: [], trabalho: null, avisou: null });

  // o save de uma conta: o registrado, ou (combo ligado) um vazio para quem é do combo
  function saveDe(room, conta, c = cfg(room)) {
    if (!conta) return null;
    const s = c.contas[conta];
    if (s) return { data: DATA_RE.test(s.data || '') ? s.data : null, nome: s.nome || null };
    if (c.combo && lan.comprouCombo?.(room.id, conta)) return { data: null, nome: null, novo: true };
    return null;
  }

  // o que fazer quando a vez do PS5 passa de "sai" para "entra" (contas ou null)
  function montar(room, sai, entra) {
    const c = cfg(room);
    const sSai = saveDe(room, sai, c), sEntra = saveDe(room, entra, c);
    if (!sSai && !sEntra) return null;
    const protegidas = [c.geral, ...Object.entries(c.contas).filter(([k]) => k !== sai).map(([, v]) => v?.data)].filter(Boolean);
    const salvar = sSai ? { conta: sai, data: sSai.data, protegidas } : null;
    let carregar = null;
    // quem chega do combo sem save começa um jogo novo (pedido do dono em 2026-12-06); no fim da vez dele o
    // salvar vai num "Compartimento vazio" e esse vira o save dele
    if (sEntra) carregar = sEntra.data ? { conta: entra, data: sEntra.data, geral: false } : { conta: entra, data: null, novo: true };
    else if (salvar) carregar = { conta: null, data: c.geral, geral: true };
    if (carregar && !carregar.data && !carregar.novo) carregar = null; // sem o save geral marcado no painel
    if (!salvar && !carregar) return null;
    return { id: crypto.randomBytes(6).toString('hex'), sai, entra, salvar, carregar, criado: Date.now() };
  }

  function historico(room, item) {
    const c = room.savesGta || (room.savesGta = {});
    c.historico = [{ em: Date.now(), ...item }, ...(Array.isArray(c.historico) ? c.historico : [])].slice(0, HISTORICO_MAX);
  }

  const aviso = (io, room, conta, texto, tipo = 'info') => {
    if (!conta) return;
    for (const id of idsDaConta(room, conta)) io.to(id).emit('lan-aviso', { texto, tipo });
  };

  async function hubs(io, room) {
    return (await io.in(room.id).fetchSockets()).filter((s) => s.data.tela && s.data.hub);
  }

  // a cada 5 s (server.js): olha a virada da vez, o aviso dos 10 min e a fila de trabalhos
  async function vigiar(io, room) {
    const c = cfg(room);
    const r = rt(room);
    if (!c.ligado || !room.config?.lanhouse?.ligada) { r.vez = undefined; return; }
    const a = vezLan(room, 'ps5');
    const agora = a?.conta ?? null;
    // a 1ª olhada (servidor recém-ligado, ou acabou de ligar no painel) só anota quem está
    if (r.vez === undefined) r.vez = agora;
    else if (agora !== r.vez) {
      const p = montar(room, r.vez, agora);
      console.log(`[saves] ${room.id}: vez do PS5 ${r.vez || '(ninguém)'} → ${agora || '(ninguém)'}${p ? '' : ' (nada a fazer)'}`);
      r.vez = agora;
      if (p) r.fila.push(p);
    }
    // faltam 10 min para quem tem save: avisa para não começar missão nova
    if (a && a.fim && !a.aberta && saveDe(room, a.conta, c)) {
      const chave = `${a.conta}|${a.fim}`;
      if (a.fim - Date.now() <= AVISO_ANTES_MS && r.avisou !== chave) {
        r.avisou = chave;
        aviso(io, room, a.conta, 'Faltam 10 min no PS5. Não comece missão nova: no fim o seu jogo do GTA 6 é salvo sozinho (dentro de uma missão ela é abandonada para salvar).', 'warn');
      }
    }
    await andar(io, room);
  }

  async function andar(io, room) {
    const r = rt(room);
    const t = r.trabalho;
    if (t) {
      if (Date.now() - (t.enviado || t.criado) < TRABALHO_MAX_MS) return;
      console.warn(`[saves] ${room.id}: o PC da casa não respondeu o trabalho ${t.id}`);
      historico(room, { conta: t.sai, erro: 'O PC da casa não respondeu (6 min).' });
      guardarSala(room).catch(() => {});
      r.trabalho = null;
    }
    const p = r.fila[0];
    if (!p) return;
    const hs = await hubs(io, room);
    if (!hs.length) {
      if (Date.now() - p.criado > SEM_HUB_MAX_MS) {
        r.fila.shift();
        historico(room, { conta: p.sai || p.entra, erro: 'O PC da casa não estava na sala para trocar o save.' });
        guardarSala(room).catch(() => {});
      }
      return;
    }
    r.fila.shift();
    r.trabalho = { ...p, enviado: Date.now() };
    const oQue = (q) => (q.novo ? `jogo novo para ${p.entra}` : `carregar ${q.geral ? 'o geral' : p.entra}`);
    historico(room, { conta: p.sai || p.entra, acao: `começou: ${[p.salvar ? `salvar ${p.sai}` : '', p.carregar ? oQue(p.carregar) : ''].filter(Boolean).join(' e ')}` });
    hs[0].emit('saves-trabalho', { id: p.id, sai: p.sai, entra: p.entra, salvar: p.salvar, carregar: p.carregar, teste: !!p.teste });
    console.log(`[saves] ${room.id}: trabalho ${p.id} — salvar ${p.salvar ? `${p.sai} (${p.salvar.data || 'espaço vazio'})` : 'nada'}, carregar ${p.carregar ? (p.carregar.novo ? `jogo novo (${p.entra})` : `${p.carregar.geral ? 'o geral' : p.entra} (${p.carregar.data})`) : 'nada'}`);
    if (p.carregar && p.entra && !p.teste) aviso(io, room, p.entra, p.carregar.novo ? 'Começando o seu jogo do GTA 6 do zero (uns 40 s). No fim da sua vez ele é salvo só para você.' : p.carregar.geral ? 'Preparando o PS5 para você (uns 40 s)…' : 'Carregando o seu save do GTA 6 (uns 40 s). O controle volta sozinho.');
  }

  // o PC da casa terminou: { id, salvo: { data, nome } | null, carregado: { data } | null, erros: [] }
  async function feito(io, room, msg) {
    const r = rt(room);
    const t = r.trabalho;
    if (!t || !msg || msg.id !== t.id) return;
    r.trabalho = null;
    // o tempo de cada passo (o painel mostra o último trabalho, para ver onde demora)
    const passos = Array.isArray(msg.passos) ? msg.passos.slice(0, 80).map((p) => ({ s: Number(p?.s) || 0, t: String(p?.t || '').slice(0, 120) })) : [];
    r.ultimo = { id: t.id, sai: t.sai, entra: t.entra, em: Date.now(), total: Math.round((Date.now() - (t.enviado || t.criado)) / 1000), passos };
    const c = room.savesGta || (room.savesGta = {});
    c.contas = c.contas && typeof c.contas === 'object' ? c.contas : {};
    if (t.teste) {
      const errosT = Array.isArray(msg.erros) ? msg.erros.map((e) => String(e).slice(0, 200)).slice(0, 4) : [];
      historico(room, { conta: t.sai, acao: `teste (${r.ultimo.total} s)`, erro: errosT.join('; ') || undefined });
      guardarSala(room).catch(() => {});
      return andar(io, room);
    }
    const erros = Array.isArray(msg.erros) ? msg.erros.map((e) => String(e).slice(0, 200)).slice(0, 4) : [];
    const salvo = msg.salvo && DATA_RE.test(msg.salvo.data || '') ? { data: msg.salvo.data, nome: String(msg.salvo.nome || '').slice(0, 80) } : null;
    if (t.salvar && salvo) {
      const antes = c.contas[t.sai]?.data || null;
      c.contas[t.sai] = { data: salvo.data, nome: salvo.nome || null, em: Date.now() };
      historico(room, { conta: t.sai, acao: 'salvou', de: antes, para: salvo.data, nome: salvo.nome });
      aviso(io, room, t.sai, `Seu jogo do GTA 6 foi salvo (${salvo.data}). Na próxima vez ele volta daí.`, 'success');
      webhookLan(room, { evento: 'save_gta', conta: t.sai, data: salvo.data, nome: salvo.nome, antes }).catch(() => {});
    } else if (t.salvar) {
      historico(room, { conta: t.sai, acao: 'salvar', erro: erros.find((e) => /salvar/.test(e)) || 'não salvou' });
    }
    if (t.carregar) {
      const ok = !!msg.carregado;
      if (t.carregar.novo) {
        historico(room, { conta: t.entra, acao: 'começou jogo novo', erro: ok ? undefined : erros.find((e) => /novo/.test(e)) || 'não começou o jogo novo' });
        if (t.entra) aviso(io, room, t.entra, ok ? 'Seu jogo novo do GTA 6 começou. Bom jogo!' : 'Não deu para começar o jogo novo sozinho. O dono foi avisado.', ok ? 'success' : 'error');
      } else {
        historico(room, { conta: t.entra, acao: t.carregar.geral ? 'carregou o geral' : 'carregou', para: t.carregar.data, erro: ok ? undefined : erros.find((e) => /carregar/.test(e)) || 'não carregou' });
        if (t.entra) aviso(io, room, t.entra, ok ? (t.carregar.geral ? 'PS5 pronto. Bom jogo!' : `Seu save do GTA 6 (${t.carregar.data}) foi carregado. Bom jogo!`) : 'Não deu para carregar o seu save sozinho. O dono foi avisado.', ok ? 'success' : 'error');
      }
    }
    console.log(`[saves] ${room.id}: trabalho ${t.id} feito — salvo ${salvo?.data || '-'}, carregado ${msg.carregado?.novo ? 'jogo novo' : msg.carregado?.data || '-'}${erros.length ? `, erros: ${erros.join('; ')}` : ''}`);
    try { await guardarSala(room); } catch (err) { console.warn('[saves] guardando', err.code || err.message); }
    await andar(io, room);
  }

  // o passo do trabalho andando (o painel mostra)
  function passo(room, msg) {
    const t = rt(room).trabalho;
    if (t && msg.id === t.id) { t.passo = String(msg.passo || '').slice(0, 160); t.passoEm = Date.now(); }
  }

  // o dono apertou Parar: o PC da casa larga o trabalho (e responde 'saves-feito' com o erro); a fila esvazia
  async function parar(io, room) {
    const r = rt(room);
    r.fila = [];
    for (const s of await hubs(io, room)) s.emit('saves-parar');
    if (r.trabalho) {
      historico(room, { conta: r.trabalho.sai || r.trabalho.entra, acao: 'parado', erro: 'parado pelo dono' });
      r.trabalho = null;
      guardarSala(room).catch(() => {});
    }
  }

  // ---------------------------------------------------------------- o painel do dono
  function painel(room) {
    const c = cfg(room);
    const r = rt(room);
    return {
      ligado: c.ligado, geral: c.geral, combo: c.combo,
      contas: Object.entries(c.contas).map(([conta, v]) => ({ conta, data: v?.data || null, nome: v?.nome || null, em: v?.em || null })).sort((a, b) => a.conta.localeCompare(b.conta)),
      historico: c.historico.slice(0, 15),
      andando: r.trabalho ? { sai: r.trabalho.sai, entra: r.trabalho.entra, novo: !!r.trabalho.carregar?.novo, desde: r.trabalho.enviado, passo: r.trabalho.passo || 'esperando o PC da casa' } : null,
      naFila: r.fila.length,
      ultimo: r.ultimo || null,
    };
  }

  // { ligado?, geral?, combo?, conta?, data?, remover? }: muda uma coisa de cada vez
  function guardar(room, msg) {
    const c = { ...(room.savesGta || {}) };
    c.contas = { ...(c.contas || {}) };
    if (typeof msg.ligado === 'boolean') c.ligado = msg.ligado;
    if (typeof msg.combo === 'boolean') c.combo = msg.combo;
    if ('geral' in msg) {
      if (msg.geral && !DATA_RE.test(msg.geral)) return { ok: false, erro: 'A data do save geral fica assim: 29/11/26 16:09.' };
      c.geral = msg.geral || null;
    }
    if (typeof msg.conta === 'string') {
      const conta = msg.conta.trim().slice(0, 40);
      if (!conta) return { ok: false, erro: 'Falta a conta.' };
      if (msg.remover) delete c.contas[conta];
      else {
        if (msg.data && !DATA_RE.test(msg.data)) return { ok: false, erro: 'A data do save fica assim: 30/11/26 18:43.' };
        c.contas[conta] = { data: msg.data || null, nome: c.contas[conta]?.nome || null, em: Date.now() };
      }
    }
    room.savesGta = c;
    return { ok: true };
  }

  // o dono manda já: { acao: 'carregar', data }, { acao: 'salvar', conta }, { acao: 'novo', conta? } ou { acao: 'trocar', conta, teste }
  // (trocar = o fim da vez de quem tem save sem ninguém depois: salva e carrega o geral num trabalho só;
  // teste = só acha as linhas nas duas listas, sem salvar nem carregar)
  function rodarJa(room, msg) {
    const c = cfg(room);
    if (msg.acao === 'trocar' && typeof msg.conta === 'string') {
      const p = montar(room, msg.conta, null);
      if (!p) return { ok: false, erro: 'Essa conta não tem save (ou falta o geral).' };
      if (!p.salvar.data && msg.teste) return { ok: false, erro: 'Sem a data do save dela não há o que achar no teste.' };
      if (msg.teste) p.teste = true;
      rt(room).fila.push(p);
      return { ok: true };
    }
    if (msg.acao === 'carregar') {
      const data = msg.data || c.geral;
      if (!DATA_RE.test(data || '')) return { ok: false, erro: 'Qual save? Marque o geral primeiro.' };
      rt(room).fila.push({ id: crypto.randomBytes(6).toString('hex'), sai: null, entra: null, salvar: null, carregar: { conta: null, data, geral: data === c.geral }, criado: Date.now() });
      return { ok: true };
    }
    // { acao: 'novo', conta?, teste? }: começa um jogo novo (teste = só chega a "Iniciar um novo jogo", sem o ✕)
    if (msg.acao === 'novo') {
      const conta = typeof msg.conta === 'string' && msg.conta.trim() ? msg.conta.trim().slice(0, 40) : null;
      rt(room).fila.push({ id: crypto.randomBytes(6).toString('hex'), sai: null, entra: conta, salvar: null, carregar: { conta, data: null, novo: true }, teste: !!msg.teste, criado: Date.now() });
      return { ok: true };
    }
    if (msg.acao === 'salvar' && typeof msg.conta === 'string') {
      const s = saveDe(room, msg.conta, c) || { data: null };
      const protegidas = [c.geral, ...Object.entries(c.contas).filter(([k]) => k !== msg.conta).map(([, v]) => v?.data)].filter(Boolean);
      rt(room).fila.push({ id: crypto.randomBytes(6).toString('hex'), sai: msg.conta, entra: null, salvar: { conta: msg.conta, data: s.data, protegidas }, carregar: null, criado: Date.now() });
      return { ok: true };
    }
    return { ok: false, erro: 'Pedido inválido.' };
  }

  return { vigiar, feito, painel, guardar, rodarJa, montar, saveDe, passo, parar };
}

module.exports = { criarSavesLan, DATA_RE };
