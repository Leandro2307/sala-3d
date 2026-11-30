// Lan house: a sala vira um PC/PS5 alugado por hora. Cada jogador tem uma conta (nome + senha),
// escolhe um horário livre na página /lan, paga pela Stripe e, na hora reservada, só ele consegue
// mexer nas telas com controle liberado (o servidor barra o resto, e o PC que compartilha também —
// ver jogadorAgora no server.js e state.lan no main.js).
//
// Ambiente (no Render: Environment):
//   STRIPE_KEY      chave secreta ou restrita (rk_live_...) com escrita em Checkout Sessions e leitura
//                   em Products/Prices. Sem ela, a página mostra os horários mas não deixa pagar.
//   STRIPE_PRODUTO  o produto da hora (padrão abaixo); o preço é o default_price dele.
//   LAN_SEGREDO     assina o login das contas (sem ele, usa PASSE_SECRET ou deriva da STRIPE_KEY).
//
// Sem webhook: a volta do checkout confirma na hora (/lan/confirmar) e, a cada minuto, o servidor
// pergunta à Stripe pelas reservas que ainda estão esperando o pagamento.
// Formas de pagamento: as ligadas no painel da Stripe (cartão e Pix). O Pix vence em PIX_MS; boleto tem
// que ficar desligado lá, porque a hora é solta quando o prazo do Pix acaba.
const crypto = require('crypto');
const express = require('express');

const PRODUTO_PADRAO = 'prod_Ve7zvIChkAKvic';
// "Jogar agora" (começa no minuto seguinte, sem esperar a hora cheia) tem o seu preço: R$ 15 a hora (2026-11-26)
const PRODUTO_AGORA_PADRAO = 'prod_VhePW44U1zjLbZ';
const HORA = 3600_000;
const FUSO = -3; // horário de Brasília (sem horário de verão desde 2019)
const DIAS_A_FRENTE = 14;
const MAX_HORAS = (DIAS_A_FRENTE + 1) * 24; // só o teto da agenda (não é limite de uma compra)
// Sem limite de horas numa compra (pedido de 2026-11-26; antes eram 8): o teto é só a agenda, que vai até
// DIAS_A_FRENTE dias à frente.
// o que se aluga: cada máquina tem a sua agenda (a tela de PS5 é a do PS5 direto, o resto é PC)
const MAQUINAS = { pc: 'PC', ps5: 'PS5' };
const maquinaDe = (m) => (Object.hasOwn(MAQUINAS, m) ? m : 'pc');
const ESPERA_CHECKOUT = 31 * 60_000; // a Stripe exige pelo menos 30 min até a sessão expirar
const PIX_MS = 10 * 60_000; // validade do código Pix (o padrão da Stripe é 4 h: seguraria a hora à toa)
const FOLGA_PIX = 60_000; // o Pix pago no último segundo ainda chega a tempo
// Fim do teste grátis (2026-11-30): quem nunca pagou paga a 1ª hora do "Jogar agora" por R$ 9,90 até 10 min
// depois do teste acabar (as outras horas no preço normal). Nunca acima do preço normal.
const PROMO_CENTAVOS = 990;
const PROMO_MS = 10 * 60_000;
const VIGIA_MS = 15 * 60_000; // checkout já solto: ainda confere este tempo se caiu um pagamento atrasado
const TOKEN_DIAS = 30;
// Teste grátis: com a máquina sem ninguém alugado, cada pessoa joga 2 min uma vez só. O tempo conta
// do primeiro comando que ela manda ao jogo. Fica marcado na conta e no IP: outra conta criada no
// mesmo lugar não ganha outro teste.
const TESTE_MS = 2 * 60_000;
const ATE_NOVO = 'ate-novo'; // a sessão do liberado "até alguém novo entrar" (ver abertaDe)
const MARCADA = 'marcada'; // a sessão do horário de graça que o dono marca num dia e hora (ver marcar)

// o nome é o da pessoa (com acento e espaço); a conta é ele em minúsculas, então "Ana" e "ana" são a mesma
const limparNome = (n) => String(n ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const nomeValido = (n) => typeof n === 'string' && /^[\p{L}\p{N}._ -]{2,20}$/u.test(n) && n === limparNome(n);
const senhaValida = (s) => typeof s === 'string' && s.length >= 6 && s.length <= 100;

// "2026-11-17" e hora (0–23, Brasília) → ms UTC; e o contrário
const inicioDaHora = (dia, h) => {
  const [y, m, d] = dia.split('-').map(Number);
  return Date.UTC(y, m - 1, d, h - FUSO);
};
const diaDe = (ms) => new Date(ms + FUSO * HORA).toISOString().slice(0, 10);
const horaDe = (ms) => new Date(ms + FUSO * HORA).getUTCHours();

// jogosDaSala(sala): o catálogo do PC da casa ([{ id, nome, steam, icone }], ver 'hub-jogos' no server.js)
module.exports = function criarLanhouse({ banco, hashSenha, confereSenha, podeTentar, bloqueado, configDaSala, jogosDaSala, aoMudar, filaBloqueia }) {
  const CHAVE = process.env.STRIPE_KEY || '';
  const PRODUTO = process.env.STRIPE_PRODUTO || PRODUTO_PADRAO;
  const PRODUTO_AGORA = process.env.STRIPE_PRODUTO_AGORA || PRODUTO_AGORA_PADRAO;
  const SEGREDO = process.env.LAN_SEGREDO || process.env.PASSE_SECRET
    || (CHAVE ? crypto.createHash('sha256').update(`sala3d-lan|${CHAVE}`).digest('hex') : crypto.randomBytes(32).toString('hex'));

  const reservas = new Map(); // id -> reserva (só as de ontem para a frente ficam na memória)
  const testes = new Map(); // "sala|c:conta" ou "sala|ip:1.2.3.4" -> { conta, fim }
  let preco = null; // { id, valor (centavos), moeda }

  // ---------------------------------------------------------- Stripe (sem SDK: só fetch)
  async function stripe(metodo, caminho, corpo) {
    if (!CHAVE) throw new Error('STRIPE_KEY não configurada');
    const r = await fetch(`https://api.stripe.com/v1/${caminho}`, {
      method: metodo,
      headers: {
        Authorization: `Bearer ${CHAVE}`,
        ...(corpo ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: corpo ? new URLSearchParams(corpo).toString() : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j?.error?.message || `Stripe ${r.status}`);
    return j;
  }

  // o preço padrão de um produto da Stripe (o da agenda ou o do "jogar agora"), guardado depois da 1ª vez
  const precos = new Map();
  async function lerPreco(produto = PRODUTO) {
    if (precos.has(produto)) return precos.get(produto);
    const prod = await stripe('GET', `products/${encodeURIComponent(produto)}?expand[]=default_price`);
    const p = prod.default_price;
    if (!p?.id || p.type !== 'one_time') throw new Error('O produto da Stripe precisa de um preço padrão de pagamento único');
    const preco = { id: p.id, valor: p.unit_amount, moeda: p.currency, nome: prod.name };
    precos.set(produto, preco);
    return preco;
  }

  // ---------------------------------------------------------- contas
  // Conta sem senha (o teste grátis do /jogar entra só com o nome): o token leva a marca ":s" no fim e
  // só vale enquanto a conta continuar sem senha (contaValida). A senha é pedida na hora de alugar.
  const assinar = (txt) => crypto.createHmac('sha256', SEGREDO).update(txt).digest('hex').slice(0, 32);
  const tokenDe = (nome, semSenha = false) => {
    const ate = Date.now() + TOKEN_DIAS * 86400_000;
    return semSenha ? `${nome}:${ate}:${assinar(`${nome}:${ate}:s`)}:s` : `${nome}:${ate}:${assinar(`${nome}:${ate}`)}`;
  };
  // { nome, semSenha } se o token vale
  function lerToken(token) {
    if (typeof token !== 'string' || token.length > 120) return null;
    const [nome, ate, assin, marca] = token.split(':');
    if (!nomeValido(nome) || !(Number(ate) > Date.now()) || !assin || (marca !== undefined && marca !== 's')) return null;
    const certa = assinar(marca ? `${nome}:${ate}:${marca}` : `${nome}:${ate}`);
    if (assin.length !== certa.length || !crypto.timingSafeEqual(Buffer.from(assin), Buffer.from(certa))) return null;
    return { nome, semSenha: marca === 's' };
  }
  // o nome da conta, se o token vale (sem olhar o banco: serve para mostrar, não para jogar ou pagar)
  const contaDoToken = (token) => lerToken(token)?.nome || null;
  // o nome da conta, conferindo no banco o token sem senha: a conta que ganhou senha não aceita mais o
  // token de quando entrou só com o nome (outra pessoa podia ter digitado o mesmo nome)
  async function contaValida(token) {
    const t = lerToken(token);
    if (!t) return null;
    if (!t.semSenha) return t.nome;
    const c = await banco.lerConta(t.nome).catch(() => null);
    return c && !c.senhaHash ? t.nome : null;
  }

  // ---------------------------------------------------------- teste grátis
  // { fim } com o teste correndo; { acabou: true } já usado (por esta conta ou por outra do mesmo IP); {} nunca usou
  function teste(sala, conta, ip, agora = Date.now()) {
    const c = conta ? testes.get(`${sala}|c:${conta}`) : null;
    if (c) return c.fim > agora ? { fim: c.fim } : { acabou: true };
    if (ip && testes.has(`${sala}|ip:${ip}`)) return { acabou: true, ip: true };
    return {};
  }
  // começa o teste (primeiro comando ao jogo): o fim, ou null se já tinha começado ou acabado
  // ms: quanto dura (o dono escolhe no modal da lan house, config.lanhouse.testeMin); 0: teste desligado
  function comecarTeste(sala, conta, ip, ms = TESTE_MS) {
    if (!conta || !(ms > 0)) return null;
    const t = teste(sala, conta, ip);
    if (t.fim || t.acabou) return null;
    const fim = Date.now() + ms;
    for (const chave of [`${sala}|c:${conta}`, ...(ip ? [`${sala}|ip:${ip}`] : [])]) {
      testes.set(chave, { conta, fim });
      banco.salvarTeste({ chave, conta, fim }).catch((err) => console.warn('[lan] guardando teste', err.code || err.message));
    }
    console.log(`[lan] ${sala}: teste grátis de ${conta}${ip ? ` (${ip})` : ''}`);
    return fim;
  }

  // A 1ª hora mais barata do fim do teste: { valor, ate } se a conta usou o teste nesta sala, o teste acabou há
  // menos de PROMO_MS (ou ainda corre) e ela nunca pagou nada. precoNormal: o centavo da hora do "Jogar agora".
  async function promoDe(sala, conta, precoNormal, agora = Date.now()) {
    const t = conta ? testes.get(`${sala}|c:${conta}`) : null;
    if (!t || !(agora < t.fim + PROMO_MS) || !(PROMO_CENTAVOS < precoNormal)) return null;
    if (await jaPagou(conta)) return null;
    return { valor: PROMO_CENTAVOS, ate: t.fim + PROMO_MS };
  }
  // a conta já pagou algum aluguel (guardado por 1 min: a agenda pergunta a cada minuto). Sem conseguir ler o
  // banco, conta como paga (sem promoção e sem pedir o WhatsApp)
  const pagouCache = new Map();
  async function jaPagou(conta, agora = Date.now()) {
    const c = pagouCache.get(conta);
    if (c && c.ate > agora) return c.pagou;
    let pagou = true;
    try { pagou = banco.jaPagou ? await banco.jaPagou(conta) : false; } catch { /* fica como paga */ }
    pagouCache.set(conta, { pagou, ate: agora + 60_000 });
    return pagou;
  }

  // ---------------------------------------------------------- reservas
  // a hora está tomada por uma paga ou por alguém que está no checkout agora
  // (o teste curto do dono que já acabou não segura mais nada: antes, depois de um reinício do servidor,
  // ele ficava "pago" o resto da hora e o "Liberar" achava que a hora já era da pessoa)
  const segura = (r, agora = Date.now()) => (r.status === 'paga' && !(r.fimCedo && r.fimCedo <= agora)) || (r.status === 'pendente' && r.expira > agora);
  const daHora = (sala, maquina, inicio, agora = Date.now()) => [...reservas.values()].find((r) => r.sala === sala && maquinaDe(r.maquina) === maquina && r.inicio === inicio && segura(r, agora));

  // quem joga agora nesta máquina da sala: { conta, inicio, fim } (horas pagas seguidas da mesma conta viram uma só)
  // Liberado "até alguém novo entrar" (status 'aberta', sessao ATE_NOVO): sem fim, só vale com a máquina sem
  // hora paga; chegou alguém que ainda tem o teste grátis, acaba (chegouNovo) e a pessoa nova testa.
  const abertaDe = (sala, maquina) => [...reservas.values()].find((r) => r.status === 'aberta' && r.sala === sala && maquinaDe(r.maquina) === maquina);
  function jogadorAgora(sala, maquina = 'pc', agora = Date.now()) {
    const h = Math.floor(agora / HORA) * HORA;
    const r = daHora(sala, maquina, h, agora);
    if (!r || r.status !== 'paga') {
      const a = abertaDe(sala, maquina);
      return a ? { conta: a.conta, inicio: a.inicio, fim: null, aberta: true, jogo: a.jogo || null, jogoNome: a.jogoNome || null } : null;
    }
    // liberação que acaba antes da hora cheia (o liberado pelo dono, ver comecarLiberadas)
    if (r.fimCedo) return agora >= r.fimCedo ? null : { conta: r.conta, inicio: h, fim: r.fimCedo, jogo: r.jogo || null, jogoNome: r.jogoNome || null, semDublagem: Number(r.dublagem) === 0 && r.dublagem !== null };
    let fim = h + HORA;
    for (let p = daHora(sala, maquina, fim, agora); p?.conta === r.conta && p.status === 'paga'; p = daHora(sala, maquina, fim, agora)) {
      // a seguinte dela acaba cedo (o liberado que passou da hora cheia): a vez vai até ali
      if (p.fimCedo) {
        fim = p.fimCedo;
        break;
      }
      fim += HORA;
    }
    // jogo: o que a pessoa escolheu para esta hora (o PC da casa abre sozinho, ver vigiarJogoLan)
    // semDublagem: desmarcou a dublagem ao alugar (só o som do jogo para ela)
    return { conta: r.conta, inicio: h, fim, jogo: r.jogo || null, jogoNome: r.jogoNome || null, semDublagem: Number(r.dublagem) === 0 && r.dublagem !== null };
  }

  // "Jogar agora": a vez começa no minuto seguinte (sempre 1 min a mais) e vai até a mesma hora e minuto, n horas
  // depois (23:32 → 23:33 às 00:33). Usa as horas cheias da agenda: a de agora inteira e a última com o fim no
  // meio (fimCedo, como o liberado pelo dono). O resto da última hora fica livre para outro "jogar agora".
  // A máquina tem que estar livre agora (ou no "até alguém novo", que dá lugar à hora paga).
  const inicioAgora = (agora) => Math.floor(agora / 60_000) * 60_000 + 60_000; // 23:32:40 → 23:33
  // Só entre xx:10 e xx:50 (pedido de 2026-11-27): antes das xx:10 a pessoa aluga a hora de agora, que mal
  // começou; a partir das xx:50, a próxima hora cheia. horaSugerida: a hora cheia que vale nesses casos.
  const minutoDaHora = (agora) => Math.floor((agora % HORA) / 60_000);
  const agoraNaJanela = (agora) => minutoDaHora(agora) >= 10 && minutoDaHora(agora) < 50;
  const horaSugerida = (agora) => (agoraNaJanela(agora) ? null : Math.floor(agora / HORA) * HORA + (minutoDaHora(agora) >= 50 ? HORA : 0));
  function planoAgora(sala, maquina, conta, cfg, n, agora = Date.now()) {
    const atual = jogadorAgora(sala, maquina, agora);
    if (atual && !atual.aberta) return { erro: atual.conta === conta ? 'A vez agora já é sua.' : `O ${MAQUINAS[maquina]} está com ${atual.conta} agora. Escolha um horário na agenda.` };
    if (!agoraNaJanela(agora)) return { erro: minutoDaHora(agora) < 10 ? 'A hora mal começou: alugue a hora de agora na agenda.' : 'Falta pouco para a próxima hora: alugue ela na agenda.' };
    const inicio = inicioAgora(agora);
    const fim = inicio + n * HORA;
    const slots = [];
    for (let s = Math.floor(agora / HORA) * HORA; s < fim; s += HORA) slots.push(s);
    for (const s of slots) {
      const h = horaDe(s);
      if (h < cfg.abre || h >= cfg.fecha) return { bloqueio: s, erro: `A sala aluga das ${cfg.abre}h às ${cfg.fecha}h: ${n} hora${n > 1 ? 's' : ''} a partir de agora passa do horário.` };
      const tem = daHora(sala, maquina, s, agora);
      if (tem && !(tem.conta === conta && tem.status === 'pendente')) return { bloqueio: s, erro: `A hora das ${h}h já é de ${tem.conta === conta ? 'você' : 'outra pessoa'}: dá para jogar agora só até ela.` };
    }
    return { inicio, fim, slots };
  }
  // quantas horas dá para jogar agora (0: não dá) e até quando a máquina está livre (livreAte: o começo da
  // hora que já é de alguém ou em que a sala fecha; null: livre até o fim da agenda). Anda hora por hora uma vez
  // só (sem limite de horas, chamar planoAgora para cada n seria quadrático).
  function maxAgora(sala, maquina, conta, cfg, agora = Date.now()) {
    const dia24 = cfg.abre <= 0 && cfg.fecha >= 24;
    if (!agoraNaJanela(agora)) return { max: 0, livreAte: null, dia24 };
    const atual = jogadorAgora(sala, maquina, agora);
    if (atual && !atual.aberta) return { max: 0, livreAte: null, dia24 };
    const inicio = inicioAgora(agora);
    const teto = agora + DIAS_A_FRENTE * 86400_000;
    let livreAte = null;
    let s = Math.floor(agora / HORA) * HORA;
    for (; s < teto; s += HORA) {
      const h = horaDe(s);
      const tem = daHora(sala, maquina, s, agora);
      if (h < cfg.abre || h >= cfg.fecha || (tem && !(tem.conta === conta && tem.status === 'pendente'))) {
        livreAte = s;
        break;
      }
    }
    return { max: Math.max(0, Math.floor(((livreAte ?? s) - inicio) / HORA)), livreAte, dia24 };
  }

  async function guardar(r) {
    try {
      await banco.salvarReserva(r);
    } catch (err) {
      console.warn('[lan] guardando reserva', err.code || err.message);
    }
  }

  async function mudarStatus(lista, status) {
    for (const r of lista) {
      if (r.status === status) continue;
      r.status = status;
      if (status === 'paga') pagouCache.delete(r.conta); // a promoção do fim do teste acaba aqui
      await guardar(r);
      console.log(`[lan] ${r.sala} ${MAQUINAS[maquinaDe(r.maquina)]} ${diaDe(r.inicio)} ${horaDe(r.inicio)}h (${r.conta}): ${status}`);
    }
    for (const sala of new Set(lista.map((r) => r.sala))) aoMudar?.(sala);
  }

  // Pago tarde demais: a hora já acabou, ou foi solta e outra reserva está com ela. Não entra na agenda;
  // o dono devolve o valor no painel da Stripe.
  const tardeDemais = (r, agora) => r.inicio + HORA <= agora
    || [...reservas.values()].some((o) => o !== r && o.sala === r.sala && maquinaDe(o.maquina) === maquinaDe(r.maquina) && o.inicio === r.inicio && segura(o, agora));

  // pergunta à Stripe como está a sessão e acerta as reservas dela
  async function conferirSessao(sessao) {
    const lista = [...reservas.values()].filter((r) => r.sessao === sessao);
    if (!lista.length) return null;
    const s = await stripe('GET', `checkout/sessions/${encodeURIComponent(sessao)}`);
    const agora = Date.now();
    const pendentes = lista.filter((r) => r.status === 'pendente');
    if (s.payment_status === 'paid' || s.payment_status === 'no_payment_required') {
      // cancelada com expira 0: o dono encerrou a vez (ver encerrar), não volta
      const novas = lista.filter((r) => r.status === 'pendente' || (r.status === 'cancelada' && r.expira));
      // "jogar agora" pago depois da virada da hora: a hora que já passou só sai (o tempo conta do pagamento)
      const passou = novas.filter((r) => r.agoraHoras && r.inicio + HORA <= agora);
      const tarde = novas.filter((r) => !passou.includes(r) && tardeDemais(r, agora));
      await mudarStatus(novas.filter((r) => !tarde.includes(r) && !passou.includes(r)), 'paga');
      await mudarStatus(passou, 'cancelada');
      await mudarStatus(tarde, 'devolver');
      await acertarFimAgora(novas.filter((r) => r.agoraHoras && r.status === 'paga'), agora);
      for (const r of tarde) console.warn(`[lan] DEVOLVER ${r.conta}: pagou ${diaDe(r.inicio)} ${horaDe(r.inicio)}h tarde demais (${sessao.slice(0, 24)})`);
    } else if (s.status === 'expired') await mudarStatus(pendentes, 'cancelada');
    // Pix gerado e ainda não pago: segura a hora só até o código vencer. O prazo conta de quando o
    // servidor viu (nunca antes do de verdade), e não passa do último Pix possível deste checkout.
    else if (s.status === 'complete') {
      for (const r of pendentes) {
        if (r.pixAte) continue;
        r.pixAte = Math.min(agora + PIX_MS, r.criada + ESPERA_CHECKOUT + PIX_MS) + FOLGA_PIX;
        r.expira = r.pixAte;
        await guardar(r);
      }
      const vencidas = pendentes.filter((r) => r.pixAte <= agora);
      if (vencidas.length) await mudarStatus(vencidas, 'cancelada');
    }
    return lista;
  }

  // o checkout ainda aberto com um Pix gerado e dentro da validade: { url, ate } (null: sem Pix ou já vencido)
  async function pixAberto(sessao, agora = Date.now()) {
    const s = await stripe('GET', `checkout/sessions/${encodeURIComponent(sessao)}?expand[]=payment_intent`);
    const pi = s.payment_intent;
    if (s.status !== 'open' || !s.url || !pi || typeof pi !== 'object' || pi.status !== 'requires_action') return null;
    const ate = (pi.next_action?.pix_display_qr_code?.expires_at || 0) * 1000;
    return ate > agora ? { url: s.url, ate } : null;
  }

  // "Jogar agora" pago: as n horas contam do minuto seguinte ao pagamento, até o fim da última hora segurada
  async function acertarFimAgora(lista, agora) {
    if (!lista.length || lista.some((r) => r.fimAcertado)) return;
    const ultima = lista.reduce((a, b) => (b.inicio > a.inicio ? b : a));
    const fim = Math.min(inicioAgora(agora) + ultima.agoraHoras * HORA, ultima.inicio + HORA);
    for (const r of lista) r.fimAcertado = true;
    if (fim < ultima.inicio + HORA) Object.assign(ultima, { fimCedo: fim, expira: fim });
    else delete ultima.fimCedo;
    await guardar(ultima);
    vigiarFimCedo(ultima);
    console.log(`[lan] ${ultima.sala} ${MAQUINAS[maquinaDe(ultima.maquina)]} (${ultima.conta}): jogar agora pago, até ${new Date(fim).toISOString()}`);
  }

  let conferindo = false;
  async function conferirPendentes() {
    if (conferindo || !CHAVE) return;
    conferindo = true;
    try {
      const agora = Date.now();
      // as que esperam o pagamento e as soltas há pouco (um Pix pago no limite ainda pode cair)
      const sessoes = new Set([...reservas.values()]
        .filter((r) => r.sessao?.startsWith('cs_') && (r.status === 'pendente' || (r.status === 'cancelada' && r.expira > agora - VIGIA_MS)))
        .map((r) => r.sessao));
      for (const s of sessoes) {
        try {
          await conferirSessao(s);
        } catch (err) {
          console.warn('[lan] conferindo', s.slice(0, 20), err.message);
        }
      }
      // pendente sem sessão (o checkout nem abriu) ou vencida: libera a hora
      const vencidas = [...reservas.values()].filter((r) => r.status === 'pendente' && (!r.sessao || r.expira < agora - 5 * 60_000) && r.inicio + HORA < agora);
      if (vencidas.length) await mudarStatus(vencidas, 'cancelada');
      // o liberado "até alguém novo" que já corre há um dia: renova o começo (o servidor só lê do banco
      // as reservas dos últimos 2 dias, e a de baixo tira da memória)
      for (const r of reservas.values()) {
        if (r.status !== 'aberta' || r.inicio > agora - 86400_000) continue;
        r.inicio = agora;
        await guardar(r);
      }
      // fora da memória o que já passou faz tempo
      for (const [id, r] of reservas) if (r.inicio < agora - 2 * 86400_000) reservas.delete(id);
    } finally {
      conferindo = false;
    }
  }

  async function iniciar() {
    try {
      for (const r of await banco.lerReservas(Date.now() - 2 * 86400_000)) {
        // teste curto do dono (liberar com minutos): o fim fica no "expira", antes do fim da hora
        if (r.sessao === 'cortesia' && r.status === 'paga' && r.expira > r.inicio && r.expira < r.inicio + HORA) r.fimCedo = r.expira;
        if (!r.fimCedo) delete r.fimCedo; // do banco: null quando a vez vai até o fim da hora
        reservas.set(r.id, r);
        // já acabou enquanto o servidor estava fora: vira cancelada (o timer de liberar não existe mais)
        if (r.fimCedo && r.fimCedo <= Date.now()) {
          r.status = 'cancelada';
          await guardar(r);
        } else if (r.fimCedo) {
          const fimCedo = r.fimCedo;
          setTimeout(() => { if (r.fimCedo === fimCedo) mudarStatus([r], 'cancelada').catch(() => {}); }, fimCedo - Date.now() + 500).unref?.();
        }
      }
    } catch (err) {
      console.warn('[lan] lendo reservas', err.code || err.message);
    }
    try {
      for (const t of await banco.lerTestes()) testes.set(t.chave, { conta: t.conta, fim: t.fim });
    } catch (err) {
      console.warn('[lan] lendo testes', err.code || err.message);
    }
    console.log(`  Lan house:     ${CHAVE ? `Stripe ligada (${PRODUTO})` : 'sem STRIPE_KEY (não dá para pagar)'}, ${reservas.size} reservas`);
    setInterval(() => conferirPendentes().catch(() => {}), 60_000).unref();
    if (CHAVE) lerPreco().catch((err) => console.warn('[lan] preço da Stripe:', err.message));
  }

  // ---------------------------------------------------------- rotas
  const ipDe = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const origemDe = (req) => {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    return `${proto}://${host}`;
  };
  const idDaSala = (raw) => String(raw ?? '').trim().slice(0, 40).toLowerCase().replace(/[^a-z0-9-_]/g, '') || 'principal';
  const json = express.json({ limit: '4kb' });

  function rotas(app) {
    // entrar ou criar a conta: devolve o token que a página guarda. Sem senha (o teste grátis do /jogar):
    // nome novo vira conta sem senha; nome de conta sem senha entra; nome de conta com senha pede a senha.
    // Com senha numa conta que ainda não tinha: essa vira a senha dela.
    app.post('/lan/conta', json, async (req, res) => {
      const b = req.body || {};
      const nome = limparNome(b.nome);
      if (!nomeValido(nome)) return res.json({ ok: false, erro: 'O nome pode ter de 2 a 20 letras, números, espaço, ponto, traço ou _.' });
      const comSenha = typeof b.senha === 'string' && b.senha !== '';
      if (comSenha && !senhaValida(b.senha)) return res.json({ ok: false, erro: 'A senha precisa ter de 6 a 100 caracteres.' });
      // conta só o que falhou (senha errada) e as contas criadas: várias pessoas no mesmo Wi-Fi entram normalmente
      const ip = ipDe(req);
      if (bloqueado(ip)) return res.json({ ok: false, erro: 'Muitas tentativas. Espere alguns minutos.' });
      let criou = false;
      let semSenha = false;
      try {
        const c = await banco.lerConta(nome);
        if (c?.senhaHash) {
          if (!comSenha) return res.json({ ok: false, precisaSenha: true, erro: 'Esse nome já tem senha. Digite a senha (ou use outro nome).' });
          if (!confereSenha(b.senha, c.senhaHash)) {
            podeTentar(ip);
            return res.json({ ok: false, precisaSenha: true, erro: 'Senha errada para esse nome. Se é a sua primeira vez, escolha outro nome.' });
          }
        } else if (c) {
          if (comSenha) await banco.trocarSenhaConta(nome, hashSenha(b.senha));
          else semSenha = true;
        } else {
          if (!podeTentar(ip)) return res.json({ ok: false, erro: 'Muitas contas criadas daqui. Espere alguns minutos.' });
          criou = await banco.criarConta(nome, comSenha ? hashSenha(b.senha) : '');
          if (!criou) return res.json({ ok: false, erro: 'Esse nome acabou de ser usado. Tente de novo.' });
          semSenha = !comSenha;
        }
      } catch (err) {
        console.warn('[lan] conta', err.code || err.message);
        return res.json({ ok: false, erro: 'Não deu para acessar as contas agora. Tente de novo.' });
      }
      return res.json({ ok: true, nome, token: tokenDe(nome, semSenha), criou, semSenha });
    });

    // trocar a senha (precisa da atual) ou criar a primeira (conta que entrou só com o nome)
    app.post('/lan/senha', json, async (req, res) => {
      const b = req.body || {};
      const nome = await contaValida(b.token);
      if (!nome) return res.json({ ok: false, erro: 'login' });
      if (!senhaValida(b.nova)) return res.json({ ok: false, erro: 'A senha nova precisa ter de 6 a 100 caracteres.' });
      if (bloqueado(ipDe(req))) return res.json({ ok: false, erro: 'Muitas tentativas. Espere alguns minutos.' });
      const c = await banco.lerConta(nome).catch(() => null);
      if (!c) return res.json({ ok: false, erro: 'login' });
      if (c.senhaHash && (typeof b.atual !== 'string' || !confereSenha(b.atual, c.senhaHash))) {
        podeTentar(ipDe(req));
        return res.json({ ok: false, erro: 'Senha atual errada.' });
      }
      await banco.trocarSenhaConta(nome, hashSenha(b.nova));
      res.json({ ok: true, token: tokenDe(nome) });
    });

    // WhatsApp para avisos de promoção (opcional, quem testou e não alugou): DDD + número, sem o 55
    app.post('/lan/whatsapp', json, async (req, res) => {
      const nome = await contaValida(req.body?.token);
      if (!nome) return res.json({ ok: false, erro: 'login' });
      let n = String(req.body?.numero ?? '').replace(/\D/g, '');
      if (n.length >= 12 && n.startsWith('55')) n = n.slice(2);
      if (n && !/^[1-9]\d{9,10}$/.test(n)) return res.json({ ok: false, erro: 'Digite o DDD e o número, por exemplo 11 91234-5678.' });
      try {
        await banco.salvarWhatsapp(nome, n);
      } catch (err) {
        console.warn('[lan] whatsapp', err.code || err.message);
        return res.json({ ok: false, erro: 'Não deu para guardar agora. Tente de novo.' });
      }
      res.json({ ok: true, numero: n });
    });

    // os horários de um dia: livre, ocupado, meu (pago), esperando (meu, no checkout) ou passado
    app.post('/lan/horarios', json, async (req, res) => {
      const b = req.body || {};
      const sala = idDaSala(b.sala);
      const conta = contaDoToken(b.token);
      const maquina = maquinaDe(b.maquina);
      const hoje = diaDe(Date.now());
      const dia = /^\d{4}-\d{2}-\d{2}$/.test(b.dia) ? b.dia : hoje;
      const cfg = (await configDaSala(sala)).lanhouse;
      if (!cfg?.ligada) return res.json({ ok: true, ligada: false, sala });
      const agora = Date.now();
      const ultimo = diaDe(agora + DIAS_A_FRENTE * 86400_000);
      const horas = [];
      for (let h = cfg.abre; h < cfg.fecha; h++) {
        const inicio = inicioDaHora(dia, h);
        const r = daHora(sala, maquina, inicio);
        const estado = r ? (r.conta === conta ? (r.status === 'paga' ? 'meu' : 'esperando') : 'ocupado')
          : inicio + HORA <= agora || dia > ultimo ? 'passado' : 'livre';
        horas.push({ inicio, hora: h, estado });
      }
      let p = null;
      try { p = CHAVE ? await lerPreco() : null; } catch { /* mostra sem o preço */ }
      // jogar agora: quantas horas cabem, até quando está livre, e o preço dele (outro produto da Stripe)
      const lim = maxAgora(sala, maquina, conta, cfg, agora);
      let pAgora = null;
      try { pAgora = CHAVE && lim.max ? await lerPreco(PRODUTO_AGORA) : null; } catch { /* mostra sem o preço */ }
      // fora da janela do jogar agora: a hora cheia que vale (a de agora antes das xx:10, a próxima a partir das xx:50)
      const sug = horaSugerida(agora);
      const sugerida = sug != null && !daHora(sala, maquina, sug, agora) && horaDe(sug) >= cfg.abre && horaDe(sug) < cfg.fecha ? sug : null;
      // a 1ª hora mais barata para quem acabou de testar (promoDe)
      const promo = pAgora ? await promoDe(sala, conta, pAgora.valor, agora) : null;
      const jogarAgora = lim.max ? { inicio: inicioAgora(agora), max: lim.max, livreAte: lim.livreAte, dia24: lim.dia24, preco: pAgora && { valor: pAgora.valor, moeda: pAgora.moeda }, promo } : null;
      // testou e nunca pagou: a página oferece deixar o WhatsApp para avisos de promoção (lan.html)
      const pedirWhats = !!conta && testes.has(`${sala}|c:${conta}`) && !(await jaPagou(conta, agora));
      res.json({ ok: true, ligada: true, sala, maquina, maquinas: MAQUINAS, dia, hoje, ultimo, horas, maxHoras: MAX_HORAS, jogarAgora, pedirWhats, horaSugerida: sugerida, preco: p && { valor: p.valor, moeda: p.moeda, nome: p.nome }, pagar: !!CHAVE, agora: jogadorAgora(sala, maquina) });
    });

    // os jogos do PC da casa, para escolher ao alugar o PC
    app.post('/lan/jogos', json, async (req, res) => {
      const jogos = await jogosDaSala(idDaSala(req.body?.sala)).catch(() => []);
      res.json({ ok: true, jogos });
    });

    // as minhas reservas daqui para a frente
    app.post('/lan/minhas', json, async (req, res) => {
      const conta = await contaValida(req.body?.token);
      if (!conta) return res.json({ ok: false, erro: 'login' });
      const agora = Date.now();
      const lista = [...reservas.values()]
        .filter((r) => r.conta === conta && r.inicio + HORA > agora && (segura(r, agora) || r.status === 'devolver'))
        .sort((a, b) => a.inicio - b.inicio)
        .map((r) => ({ sala: r.sala, maquina: MAQUINAS[maquinaDe(r.maquina)], jogo: r.jogoNome || null, inicio: r.inicio, dia: diaDe(r.inicio), hora: horaDe(r.inicio), status: r.status, fimCedo: r.fimCedo || null }));
      res.json({ ok: true, conta, lista });
    });

    // reservar uma ou mais horas (do mesmo dia ou não) e ir pagar
    app.post('/lan/reservar', json, async (req, res) => {
      const b = req.body || {};
      const conta = await contaValida(b.token);
      if (!conta) return res.json({ ok: false, erro: 'login' });
      // Entrou só com o nome (teste grátis): paga assim mesmo, e a senha é pedida depois do pagamento (lan.html
      // confirmar). Antes (até 2026-11-30) a senha vinha antes de pagar: uma tela a mais no meio da compra.
      if (!CHAVE) return res.json({ ok: false, erro: 'O pagamento ainda não foi configurado nesta sala.' });
      const sala = idDaSala(b.sala);
      const maquina = maquinaDe(b.maquina);
      const cfg = (await configDaSala(sala)).lanhouse;
      if (!cfg?.ligada) return res.json({ ok: false, erro: 'Esta sala não está alugando horários.' });
      // PC: o jogo que abre sozinho no horário (precisa escolher um, se o PC da casa tem a lista)
      let jogo = null;
      if (maquina === 'pc') {
        const jogos = await jogosDaSala(sala);
        jogo = jogos.find((j) => j.id === String(b.jogo ?? '')) || null;
        if (jogos.length && !jogo) return res.json({ ok: false, erro: 'Escolha o jogo que você vai jogar.' });
      }
      const agora = Date.now();
      // "Jogar agora" (b.agora, b.horas): começa no minuto seguinte, sem esperar a hora cheia (planoAgora)
      const nAgora = b.agora === true ? Math.floor(Number(b.horas)) : 0;
      if (b.agora === true && !(nAgora >= 1 && nAgora <= MAX_HORAS)) return res.json({ ok: false, erro: 'Escolha quantas horas.' });
      const plano = nAgora ? planoAgora(sala, maquina, conta, cfg, nAgora, agora) : null;
      if (plano?.erro) return res.json({ ok: false, erro: plano.erro });
      const inicios = plano ? plano.slots : [...new Set(Array.isArray(b.inicios) ? b.inicios : [])].map(Number);
      if (!inicios.length) return res.json({ ok: false, erro: 'Escolha pelo menos um horário.' });
      if (!plano && inicios.length > MAX_HORAS) return res.json({ ok: false, erro: 'Horários demais numa compra só.' });
      // a fila da vez (fila-lan.js): com gente na fila, a máquina livre agora é do 1º dela
      if (plano || inicios.includes(Math.floor(agora / HORA) * HORA)) {
        const primeiro = filaBloqueia?.(sala, maquina, conta);
        if (primeiro) return res.json({ ok: false, erro: `${primeiro} é o 1º da fila do ${MAQUINAS[maquina]} e tem a preferência agora. Entre na fila no /jogar para ser chamado, ou escolha um horário mais à frente.` });
      }
      for (const inicio of plano ? [] : inicios) {
        const h = horaDe(inicio);
        const valido = Number.isInteger(inicio) && inicio % HORA === 0 && h >= cfg.abre && h < cfg.fecha
          && inicio + HORA > agora && inicio < agora + (DIAS_A_FRENTE + 1) * 86400_000;
        if (!valido) return res.json({ ok: false, erro: 'Um dos horários não está disponível.' });
        const tem = daHora(sala, maquina, inicio);
        // a própria pessoa no checkout de antes (voltou sem pagar): esse checkout é descartado abaixo
        if (tem && !(tem.conta === conta && tem.status === 'pendente')) return res.json({ ok: false, erro: `As ${h}h do dia ${diaDe(inicio).split('-').reverse().join('/')} acabaram de ser reservadas. Escolha outro horário.` });
      }
      // checkouts antigos desta pessoa com alguma dessas horas: fecha na Stripe (ninguém paga duas
      // vezes) e solta as horas deles
      const velhas = [...reservas.values()].filter((r) => r.conta === conta && r.sala === sala && maquinaDe(r.maquina) === maquina && r.status === 'pendente' && inicios.includes(r.inicio));
      for (const sessao of new Set(velhas.map((r) => r.sessao).filter(Boolean))) {
        // Pix já gerado nesse checkout: não fecha (fechar cancela o Pix que a pessoa pode estar pagando no app
        // do banco). A Stripe deixa o checkout "open" até o Pix cair, então só o pagamento dele diz isso
        // (2026-11-29: o jp gerou o Pix, voltou à sala, clicou de novo e o servidor matou o Pix dele).
        // Mesmas horas: volta para o mesmo checkout (o mesmo QR); outras horas: pede para pagar aquele antes.
        const pix = await pixAberto(sessao).catch(() => null);
        if (pix) {
          const daSessao = [...reservas.values()].filter((r) => r.sessao === sessao && r.status === 'pendente');
          const mesmas = daSessao.length === inicios.length && daSessao.every((r) => inicios.includes(r.inicio) && (r.agoraHoras || 0) === nAgora);
          if (mesmas) return res.json({ ok: true, url: pix.url, pixAberto: true });
          const min = Math.max(1, Math.ceil((pix.ate - Date.now()) / 60_000));
          return res.json({ ok: false, erro: `Você já gerou um Pix para esse horário. Pague por ele no app do banco ou espere ele vencer (uns ${min} min) para escolher outras horas.` });
        }
        try {
          await stripe('POST', `checkout/sessions/${encodeURIComponent(sessao)}/expire`, {});
        } catch (err) {
          // não fechou: já pago, com um Pix em aberto ou já vencido. Só solta se a Stripe confirmar
          const l = await conferirSessao(sessao).catch(() => null);
          if (!l) return res.json({ ok: false, erro: 'Não deu para falar com a Stripe agora. Tente de novo em 1 minuto.' });
          if (l.some((r) => r.status === 'paga')) return res.json({ ok: false, erro: 'Esse horário já foi pago por você. Veja em "Minhas reservas".' });
          const aberta = l.find((r) => r.status === 'pendente');
          if (aberta) {
            const min = Math.max(1, Math.ceil((aberta.expira - Date.now()) / 60_000));
            return res.json({ ok: false, erro: aberta.pixAte
              ? `Você já tem um Pix em aberto para esse horário. Pague por ele ou espere vencer (uns ${min} min) para tentar de novo.`
              : 'O pagamento anterior desse horário ainda está aberto. Tente de novo em 1 minuto.' });
          }
        }
      }
      if (velhas.length) await mudarStatus([...reservas.values()].filter((r) => velhas.some((v) => v.sessao && v.sessao === r.sessao) || velhas.includes(r)), 'cancelada');
      // segura as horas antes de falar com a Stripe: ninguém pega enquanto o checkout abre
      // PS5: a pessoa escolheu ao alugar se quer a dublagem (a voz que lê as legendas, por cima do jogo). Desmarcada,
      // o PC da casa manda para ela só o som do jogo (main.js semDublagemPara). Sem a pergunta (cortesia, teste), vai com ela.
      const dublagem = maquina === 'ps5' && b.dublagem === false ? 0 : null;
      const lista = inicios.map((inicio) => ({
        id: crypto.randomBytes(12).toString('hex'), sala, maquina, conta, inicio, status: 'pendente', sessao: null, expira: agora + ESPERA_CHECKOUT, criada: agora,
        jogo: jogo?.id || null, jogoNome: jogo?.nome || null, dublagem,
        ...(plano ? { agoraHoras: nAgora } : {}),
      }));
      // jogar agora: a última hora acaba no meio (o fim de verdade é acertado no pagamento, acertarFimAgora)
      if (plano && plano.fim < inicios.at(-1) + HORA) lista.at(-1).fimCedo = plano.fim;
      for (const r of lista) reservas.set(r.id, r);
      try {
        const p = await lerPreco(plano ? PRODUTO_AGORA : PRODUTO);
        const origem = origemDe(req);
        const volta = `${origem}/lan?sala=${encodeURIComponent(sala)}`;
        const hm = (ms) => new Date(ms + FUSO * HORA).toISOString().slice(11, 16);
        const quando = plano ? `${diaDe(plano.inicio).split('-').reverse().slice(0, 2).join('/')} ${hm(plano.inicio)}–${hm(plano.fim)} (agora)`
          : inicios.sort((a, c) => a - c).map((i) => `${diaDe(i).split('-').reverse().slice(0, 2).join('/')} ${horaDe(i)}h`).join(', ');
        // jogar agora logo depois do teste: a 1ª hora pelo preço da promoção (promoDe), o resto no normal
        const promo = plano ? await promoDe(sala, conta, p.valor, agora) : null;
        const itens = promo
          ? {
            'line_items[0][price_data][currency]': p.moeda,
            'line_items[0][price_data][product]': PRODUTO_AGORA,
            'line_items[0][price_data][unit_amount]': String(promo.valor),
            'line_items[0][quantity]': '1',
            ...(nAgora > 1 ? { 'line_items[1][price]': p.id, 'line_items[1][quantity]': String(nAgora - 1) } : {}),
            'metadata[promo]': `1ª hora ${(promo.valor / 100).toFixed(2).replace('.', ',')}`,
          }
          : { 'line_items[0][price]': p.id, 'line_items[0][quantity]': String(nAgora || lista.length) };
        const s = await stripe('POST', 'checkout/sessions', {
          mode: 'payment',
          ...itens,
          success_url: `${volta}&pago={CHECKOUT_SESSION_ID}`,
          cancel_url: `${volta}&cancelado=1`,
          expires_at: String(Math.floor((agora + ESPERA_CHECKOUT) / 1000)),
          'payment_method_options[pix][expires_after_seconds]': String(PIX_MS / 1000),
          client_reference_id: conta,
          'metadata[sala]': sala,
          'metadata[maquina]': MAQUINAS[maquina],
          'metadata[conta]': conta,
          'metadata[horarios]': quando.slice(0, 450),
          ...(maquina === 'ps5' ? { 'metadata[dublagem]': dublagem === 0 ? 'não' : 'sim' } : {}),
          ...(jogo ? { 'metadata[jogo]': jogo.nome } : {}),
          'payment_intent_data[description]': `${MAQUINAS[maquina]}${jogo ? ` (${jogo.nome})` : ''} — sala ${sala} — ${conta} — ${quando}`.slice(0, 900),
        });
        for (const r of lista) {
          r.sessao = s.id;
          r.expira = s.expires_at * 1000;
          await guardar(r);
        }
        aoMudar?.(sala);
        res.json({ ok: true, url: s.url });
      } catch (err) {
        for (const r of lista) reservas.delete(r.id);
        console.warn('[lan] checkout', err.message);
        res.json({ ok: false, erro: 'Não deu para abrir o pagamento agora. Tente de novo.' });
      }
    });

    // voltou do checkout: confere com a Stripe na hora
    app.post('/lan/confirmar', json, async (req, res) => {
      const sessao = String(req.body?.sessao ?? '');
      if (!/^cs_(live|test)_[A-Za-z0-9]{10,200}$/.test(sessao)) return res.json({ ok: false });
      try {
        const lista = await conferirSessao(sessao);
        if (!lista) return res.json({ ok: false });
        // algumas horas podem ter ficado e outras não (ver tardeDemais): o que vale é o que a pessoa ganhou
        const status = ['paga', 'devolver', 'pendente'].find((x) => lista.some((r) => r.status === x)) || lista[0].status;
        // jogar agora: até quando (o fim no meio da última hora, ou o fim dela)
        const pagas = lista.filter((r) => r.status === 'paga');
        const ultima = pagas.length ? pagas.reduce((a, c) => (c.inicio > a.inicio ? c : a)) : null;
        const agoraAte = lista.some((r) => r.agoraHoras) && ultima ? ultima.fimCedo || ultima.inicio + HORA : null;
        res.json({ ok: true, status, agoraAte, pixAte: lista.find((r) => r.status === 'pendente')?.pixAte || null, devolver: lista.some((r) => r.status === 'devolver'), horas: lista.filter((r) => r.status === status).map((r) => ({ sala: r.sala, maquina: MAQUINAS[maquinaDe(r.maquina)], jogo: r.jogoNome || null, dia: diaDe(r.inicio), hora: horaDe(r.inicio) })) });
      } catch (err) {
        console.warn('[lan] confirmar', err.message);
        res.json({ ok: false, erro: 'Não deu para falar com a Stripe agora. O pagamento é conferido de novo em 1 minuto.' });
      }
    });
  }

  // a vez curta (fimCedo) vira cancelada quando o fim chega
  function vigiarFimCedo(r) {
    const f = r.fimCedo;
    if (f) setTimeout(() => { if (r.fimCedo === f) mudarStatus([r], 'cancelada').catch(() => {}); }, f - Date.now() + 500).unref?.();
  }

  // O dono libera tempo de graça para uma conta: fica "aguardando" (expira = a duração em ms) e só começa a
  // contar quando a pessoa entra na sala (começarLiberadas, chamado no join). Já estando na sala, começa na hora.
  // Quem compra pela Stripe segue igual (a hora cheia). Espera até 2 dias (o que o servidor lê do banco).
  async function liberar({ sala, maquina, conta, horas, minutos, jogo: jogoId, ateNovo = false }) {
    const nome = limparNome(conta);
    if (!nomeValido(nome)) return { ok: false, erro: 'Nome de conta inválido.' };
    const c = await banco.lerConta(nome).catch(() => null);
    if (!c) return { ok: false, erro: `Não existe a conta "${nome}". Ela precisa entrar uma vez (no /jogar basta o nome).` };
    const m = maquinaDe(maquina);
    let jogo = null;
    if (m === 'pc' && jogoId) {
      jogo = (await jogosDaSala(sala).catch(() => [])).find((j) => j.id === String(jogoId)) || null;
      if (!jogo) return { ok: false, erro: 'Esse jogo não está na lista do PC da casa.' };
    }
    // até alguém novo entrar: espera a pessoa entrar como o liberado com tempo (comecarLiberadas)
    if (ateNovo) {
      const agora = Date.now();
      const ja = [...reservas.values()].find((r) => r.sessao === ATE_NOVO && ['aguardando', 'aberta'].includes(r.status) && r.sala === sala && maquinaDe(r.maquina) === m && r.conta === nome);
      const r = ja || { id: crypto.randomBytes(12).toString('hex'), sala, maquina: m, conta: nome, inicio: agora, status: 'aguardando', sessao: ATE_NOVO, expira: 0, criada: agora };
      if (m === 'pc' && jogo) Object.assign(r, { jogo: jogo.id, jogoNome: jogo.nome });
      reservas.set(r.id, r);
      await guardar(r);
      if (r.status === 'aberta') aoMudar?.(sala);
      console.log(`[lan] ${sala} ${MAQUINAS[m]} (${nome}): liberado até alguém novo entrar${r.status === 'aberta' ? '' : ', esperando entrar'}`);
      return { ok: true, conta: nome, maquina: MAQUINAS[m], ateNovo: true, jogoNome: r.jogoNome || null };
    }
    const min = Math.floor(Number(minutos)) || 0;
    const dur = min > 0 ? Math.min(min, 59) * 60_000 : Math.min(MAX_HORAS, Math.max(1, Math.floor(Number(horas)) || 1)) * HORA;
    const agora = Date.now();
    // liberou de novo antes de ela entrar: soma
    const antes = [...reservas.values()].find((r) => r.status === 'aguardando' && r.sessao !== ATE_NOVO && r.sala === sala && maquinaDe(r.maquina) === m && r.conta === nome);
    const r = antes || { id: crypto.randomBytes(12).toString('hex'), sala, maquina: m, conta: nome, inicio: agora, status: 'aguardando', sessao: 'cortesia', expira: 0, criada: agora };
    r.expira += dur;
    if (m === 'pc' && jogo) Object.assign(r, { jogo: jogo.id, jogoNome: jogo.nome });
    reservas.set(r.id, r);
    await guardar(r);
    console.log(`[lan] ${sala} ${MAQUINAS[m]} (${nome}): ${Math.round(r.expira / 60_000)} min liberados, esperando entrar`);
    return { ok: true, conta: nome, maquina: MAQUINAS[m], minutosTotal: Math.round(r.expira / 60_000), jogoNome: r.jogoNome || null };
  }

  // A pessoa entrou: o tempo liberado para ela começa agora (ou no fim da vez dela que já está correndo). Vira
  // reservas pagas de cortesia nas horas cheias, a última com o fim cedo. Hora de outra pessoa no caminho corta
  // o resto; máquina ocupada por outra pessoa agora: continua esperando. Devolve as máquinas que começaram.
  async function comecarLiberadas(sala, conta, agora = Date.now()) {
    const nome = limparNome(conta);
    const comecou = [];
    for (const r of [...reservas.values()].filter((x) => x.status === 'aguardando' && x.sala === sala && x.conta === nome)) {
      const m = maquinaDe(r.maquina);
      let atual = jogadorAgora(sala, m, agora);
      // até alguém novo: começa já se a máquina está livre ou com outro "até alguém novo" (o novo toma o lugar)
      if (r.sessao === ATE_NOVO) {
        if (atual && !atual.aberta) continue;
        const outra = abertaDe(sala, m);
        if (outra) outra.status = 'usada';
        if (outra) await guardar(outra);
        Object.assign(r, { status: 'aberta', inicio: agora });
        await guardar(r);
        console.log(`[lan] ${sala} ${MAQUINAS[m]} (${nome}): entrou, liberado até alguém novo entrar`);
        comecou.push(MAQUINAS[m]);
        continue;
      }
      // tempo liberado ou comprado passa na frente do "até alguém novo" (de outra pessoa, ele acaba; dela, volta depois)
      if (atual?.aberta) {
        if (atual.conta !== nome) {
          const a = abertaDe(sala, m);
          a.status = 'usada';
          await guardar(a);
        }
        atual = null;
      }
      if (atual && atual.conta !== nome) continue;
      let pos = atual ? atual.fim : agora;
      let resto = r.expira;
      const feitas = [];
      while (resto > 0) {
        const s = Math.floor(pos / HORA) * HORA;
        const fimHora = s + HORA;
        const tem = daHora(sala, m, s, agora);
        if (tem && tem.conta !== nome) break;
        // a hora inteira já é dela (comprada): não gasta o liberado
        if (tem && !tem.fimCedo) { pos = fimHora; continue; }
        const ate = Math.min(pos + resto, fimHora);
        // dela com o fim cedo (a vez que acaba em pos): estica
        const x = tem || { id: crypto.randomBytes(12).toString('hex'), sala, maquina: m, conta: nome, inicio: s, status: 'paga', sessao: 'cortesia', criada: agora, jogo: r.jogo || null, jogoNome: r.jogoNome || null };
        if (ate < fimHora) Object.assign(x, { fimCedo: ate, expira: ate });
        else {
          delete x.fimCedo;
          x.expira = fimHora;
        }
        reservas.set(x.id, x);
        await guardar(x);
        vigiarFimCedo(x);
        resto -= ate - pos;
        pos = ate;
        feitas.push(x);
      }
      if (!feitas.length) continue;
      r.status = 'usada';
      await guardar(r);
      console.log(`[lan] ${sala} ${MAQUINAS[m]} (${nome}): entrou, o liberado começa (até ${new Date(pos).toISOString()})`);
      comecou.push(MAQUINAS[m]);
    }
    if (comecou.length) aoMudar?.(sala);
    return comecou;
  }

  // o dono encerra a vez de agora nesta máquina (a hora atual e as seguidas da mesma conta): a máquina
  // fica livre na hora. Não devolve dinheiro de hora paga pela Stripe (isso é com o dono, no painel dela).
  async function encerrar({ sala, maquina }) {
    const m = maquinaDe(maquina);
    const atual = jogadorAgora(sala, m);
    if (!atual) return { ok: false, erro: `Ninguém está com a vez no ${MAQUINAS[m]} agora.` };
    if (atual.aberta) {
      await mudarStatus([abertaDe(sala, m)], 'usada');
      return { ok: true, conta: atual.conta, maquina: MAQUINAS[m] };
    }
    const lista = [];
    for (let h = atual.inicio; h < atual.fim; h += HORA) {
      const r = daHora(sala, m, h);
      if (r && r.conta === atual.conta && r.status === 'paga') lista.push(r);
    }
    for (const r of lista) r.expira = 0; // marca: conferir o pagamento de novo não devolve a vez
    await mudarStatus(lista, 'cancelada');
    return { ok: true, conta: atual.conta, maquina: MAQUINAS[m] };
  }

  // ---------------------------------------------------------- painel do dono (modal da lan house na sala)
  // A agenda das próximas 48 h (horas seguidas da mesma conta viram uma linha), quem está pagando agora, o
  // tempo liberado esperando a pessoa entrar, os últimos testes grátis e os preços da Stripe.
  async function painel(sala, agora = Date.now()) {
    const daSala = [...reservas.values()].filter((r) => r.sala === sala);
    const horas = daSala
      .filter((r) => r.status === 'paga' && !(r.fimCedo && r.fimCedo <= agora) && r.inicio + HORA > agora && r.inicio < agora + 48 * HORA)
      // o liberado no meio da hora começa quando foi criado (a reserva guarda a hora cheia)
      .map((r) => ({ maquina: maquinaDe(r.maquina), conta: r.conta, inicio: Math.max(r.inicio, r.sessao === 'cortesia' ? r.criada || 0 : 0), fim: r.fimCedo || r.inicio + HORA, liberado: r.sessao === 'cortesia' || r.sessao === MARCADA, marcada: r.sessao === MARCADA, ids: r.sessao === MARCADA ? [r.id] : undefined, jogoNome: r.jogoNome || null }))
      .sort((a, b) => a.maquina.localeCompare(b.maquina) || a.inicio - b.inicio);
    const agenda = [];
    for (const h of horas) {
      const u = agenda.at(-1);
      if (u && u.maquina === h.maquina && u.conta === h.conta && u.fim === h.inicio && u.liberado === h.liberado && u.marcada === h.marcada) {
        u.fim = h.fim;
        if (h.ids) u.ids.push(...h.ids);
      } else agenda.push({ ...h, ids: h.ids && [...h.ids] });
    }
    agenda.sort((a, b) => a.inicio - b.inicio);
    const pagando = daSala.filter((r) => r.status === 'pendente' && r.expira > agora)
      .map((r) => ({ maquina: maquinaDe(r.maquina), conta: r.conta, inicio: r.inicio }));
    const esperando = daSala.filter((r) => r.status === 'aguardando')
      .map((r) => ({ id: r.id, maquina: maquinaDe(r.maquina), conta: r.conta, ateNovo: r.sessao === ATE_NOVO, minutos: r.sessao === ATE_NOVO ? 0 : Math.round(r.expira / 60_000), jogoNome: r.jogoNome || null }));
    const prefixo = `${sala}|c:`;
    const testesRecentes = [...testes.entries()].filter(([k]) => k.startsWith(prefixo))
      .map(([, t]) => ({ conta: t.conta, fim: t.fim, correndo: t.fim > agora }))
      .sort((a, b) => b.fim - a.fim).slice(0, 12);
    const valor = async (produto) => {
      if (!CHAVE) return null;
      try {
        const p = await lerPreco(produto);
        return { valor: p.valor, moeda: p.moeda };
      } catch { return null; }
    };
    const whatsapp = banco.listarWhatsapp ? await banco.listarWhatsapp().catch(() => []) : [];
    return { agenda, pagando, esperando, testes: testesRecentes, whatsapp, precos: { hora: await valor(PRODUTO), agora: await valor(PRODUTO_AGORA) }, stripe: !!CHAVE };
  }

  // o dono desfaz um tempo liberado que ainda não começou (a pessoa não entrou)
  async function cancelarEsperando(sala, id) {
    const r = reservas.get(String(id || ''));
    if (!r || r.sala !== sala || r.status !== 'aguardando') return { ok: false, erro: 'Esse tempo liberado já começou ou não existe mais.' };
    await mudarStatus([r], 'usada');
    return { ok: true, conta: r.conta, maquina: MAQUINAS[maquinaDe(r.maquina)] };
  }

  // O dono marca um horário de graça para uma conta (pedido de 2026-11-30): as horas cheias a partir de "hora" no
  // dia "dia" (Brasília) viram reservas pagas de cortesia (sessão MARCADA), iguais a uma hora paga na agenda: a
  // hora fica travada para os outros e a vez começa sozinha na hora marcada. Vale fora do horário de aluguel.
  async function marcar({ sala, maquina, conta, dia, hora, horas, jogo: jogoId }, agora = Date.now()) {
    const nome = limparNome(conta);
    if (!nomeValido(nome)) return { ok: false, erro: 'Nome de conta inválido.' };
    const h = Math.floor(Number(hora));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dia || '')) || !(h >= 0 && h <= 23)) return { ok: false, erro: 'Escolha o dia e a hora.' };
    const n = Math.min(24, Math.max(1, Math.floor(Number(horas)) || 1));
    const inicio = inicioDaHora(String(dia), h);
    if (inicio + HORA <= agora) return { ok: false, erro: 'Esse horário já passou.' };
    if (inicio > agora + DIAS_A_FRENTE * 86400_000) return { ok: false, erro: `Dá para marcar até ${DIAS_A_FRENTE} dias à frente.` };
    const c = await banco.lerConta(nome).catch(() => null);
    if (!c) return { ok: false, erro: `Não existe a conta "${nome}". Ela precisa entrar uma vez (no /jogar basta o nome).` };
    const m = maquinaDe(maquina);
    let jogo = null;
    if (m === 'pc' && jogoId) {
      jogo = (await jogosDaSala(sala).catch(() => [])).find((j) => j.id === String(jogoId)) || null;
      if (!jogo) return { ok: false, erro: 'Esse jogo não está na lista do PC da casa.' };
    }
    const slots = Array.from({ length: n }, (_, i) => inicio + i * HORA);
    for (const s of slots) {
      const tem = daHora(sala, m, s, agora);
      if (tem) return { ok: false, erro: `As ${horaDe(s)}h do dia ${diaDe(s).split('-').reverse().join('/')} no ${MAQUINAS[m]} já são de ${tem.conta}${tem.status === 'pendente' ? ' (pagando agora)' : ''}.` };
    }
    const lista = slots.map((s) => ({ id: crypto.randomBytes(12).toString('hex'), sala, maquina: m, conta: nome, inicio: s, status: 'paga', sessao: MARCADA, expira: s + HORA, criada: agora, jogo: jogo?.id || null, jogoNome: jogo?.nome || null }));
    for (const r of lista) {
      reservas.set(r.id, r);
      await guardar(r);
    }
    if (inicio <= agora) aoMudar?.(sala);
    console.log(`[lan] ${sala} ${MAQUINAS[m]} (${nome}): ${n} h marcada${n > 1 ? 's' : ''} pelo dono a partir de ${dia} ${h}h`);
    return { ok: true, conta: nome, maquina: MAQUINAS[m], inicio, fim: inicio + n * HORA, horas: n, jogoNome: jogo?.nome || null };
  }

  // o dono desmarca um horário que ele marcou (as horas da linha da agenda); a que já está correndo acaba agora
  async function desmarcar(sala, ids) {
    const lista = (Array.isArray(ids) ? ids : []).map((id) => reservas.get(String(id)))
      .filter((r) => r && r.sala === sala && r.sessao === MARCADA && r.status === 'paga');
    if (!lista.length) return { ok: false, erro: 'Esse horário já foi desmarcado ou não existe mais.' };
    for (const r of lista) r.expira = 0;
    await mudarStatus(lista, 'cancelada');
    aoMudar?.(sala);
    return { ok: true, conta: lista[0].conta, maquina: MAQUINAS[maquinaDe(lista[0].maquina)] };
  }

  // o dono dá outro teste grátis a uma conta: some a marca da conta e a do IP de onde ela testou
  async function novoTeste(sala, conta) {
    const nome = limparNome(conta);
    if (!nomeValido(nome)) return { ok: false, erro: 'Nome de conta inválido.' };
    const chaves = [...testes.entries()].filter(([k, t]) => k.startsWith(`${sala}|`) && t.conta === nome).map(([k]) => k);
    if (!chaves.length) return { ok: false, erro: `${nome} ainda não usou o teste grátis.` };
    for (const k of chaves) testes.delete(k);
    await banco.apagarTestes(chaves);
    console.log(`[lan] ${sala}: outro teste grátis para ${nome}`);
    return { ok: true, conta: nome };
  }

  // Entrou alguém que ainda tem o teste grátis (nunca usou, nem pela conta nem pelo IP): o liberado "até
  // alguém novo entrar" de outra conta acaba nas máquinas desta sala, e a pessoa nova testa. Devolve as
  // máquinas que pararam ('pc', 'ps5').
  async function chegouNovo(sala, conta, ip) {
    const nome = limparNome(conta);
    if (!nome) return [];
    const t = teste(sala, nome, ip);
    if (t.fim || t.acabou) return [];
    const paradas = [...reservas.values()].filter((r) => r.status === 'aberta' && r.sala === sala && r.conta !== nome);
    if (!paradas.length) return [];
    for (const r of paradas) console.log(`[lan] ${sala} ${MAQUINAS[maquinaDe(r.maquina)]}: ${nome} chegou para testar, acaba o liberado de ${r.conta}`);
    await mudarStatus(paradas, 'usada');
    return paradas.map((r) => maquinaDe(r.maquina));
  }

  return { iniciar, rotas, conferirPendentes, contaDoToken, contaValida, jogadorAgora, liberar, comecarLiberadas, encerrar, chegouNovo, teste, comecarTeste, painel, cancelarEsperando, marcar, desmarcar, novoTeste, TESTE_MS, MAQUINAS: Object.keys(MAQUINAS) };
};
