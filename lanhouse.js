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
// Pacote (pedido de 2026-12-01: dois clientes querem alugar o PS5 para zerar o GTA 6): o dono monta no modal da lan
// house o mesmo horário por vários dias seguidos para uma conta, com desconto sobre a hora da agenda, e manda o link
// do pagamento (cartão parcelado ou Pix). As horas ficam seguras enquanto o link vale (o máximo da Stripe é 24 h).
const PACOTE_DESCONTO = 0.2;
const PACOTE_ESPERA = 24 * HORA - 5 * 60_000;
const PACOTE_MAX_DIAS = 31;
const PACOTE_MAX_HORAS_DIA = 12;
// combo que a própria pessoa monta: no mínimo isso de horas (o que leva para zerar o GTA 6). Menos que isso virava a
// hora avulsa com desconto (1 h por R$ 8,00 em vez de R$ 10,00). O dono, no modal, monta de qualquer tamanho.
const PACOTE_MIN_HORAS = 60;
const PACOTE_BUSCA_DIAS = 30; // dia tomado no meio do pacote é pulado: procura até tantos dias a mais
const JOGO_PS5 = 'GTA 6'; // o PS5 da casa é o do GTA 6 (pedido de 2026-12-01): o combo dele leva o nome do jogo
// Banco de horas (pedido de 2026-12-03: "o João comprou 5 horas, joga 1 h hoje, 2 h daqui a dois dias…"): a pessoa compra
// horas soltas no /lan (Stripe, o preço da hora da agenda) ou o dono põe à mão no modal da lan house, e ela gasta quando
// quiser escolhendo horas cheias na agenda. Cada hora marcada assim vira uma reserva paga (sessão BANCO), igual às
// outras; desmarcada até BANCO_DESMARCA_MS antes, volta ao saldo. As horas não vencem e servem no PC e no PS5.
const BANCO = 'banco';
const BANCO_DESMARCA_MS = 2 * HORA;
const BANCO_MAX_COMPRA = 100;
// O funil do /jogar (banco.marcarFunil, painel do dono): abriu a página, entrou com o nome, a imagem chegou, o teste
// grátis começou e acabou, abriu o aluguel, abriu o pagamento e pagou
const ETAPAS_FUNIL = ['abriu', 'entrou', 'imagem', 'teste', 'fim-teste', 'aluguel', 'pagamento', 'pagou'];
const FUNIL_POR_MIN = 30;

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
  // A chave publicável (pk_live_…): com ela, o pagamento abre dentro da própria página (Checkout embutido da Stripe)
  // em vez de numa aba nova. Pedido de 2026-12-03: de 19 pessoas que abriram o pagamento pelo /jogar, só 3 pagaram; a
  // aba nova (no celular, muitas vezes dentro do navegador do Instagram) tirava a pessoa do jogo.
  const PUBLICA = /^pk_(live|test)_[A-Za-z0-9]{10,200}$/.test(process.env.STRIPE_PUBLICA || '') ? process.env.STRIPE_PUBLICA : '';
  const PRODUTO = process.env.STRIPE_PRODUTO || PRODUTO_PADRAO;
  const PRODUTO_AGORA = process.env.STRIPE_PRODUTO_AGORA || PRODUTO_AGORA_PADRAO;
  const SEGREDO = process.env.LAN_SEGREDO || process.env.PASSE_SECRET
    || (CHAVE ? crypto.createHash('sha256').update(`sala3d-lan|${CHAVE}`).digest('hex') : crypto.randomBytes(32).toString('hex'));

  const reservas = new Map(); // id -> reserva (só as de ontem para a frente ficam na memória)
  // "sala|c:conta", "sala|ip:1.2.3.4", "sala|ap:<número do navegador>" ou "sala|pc:<resumo do PC>" -> { conta, fim }
  const testes = new Map();
  let preco = null; // { id, valor (centavos), moeda }
  const linksPacote = new Map(); // sessão da Stripe -> url do pagamento do pacote (só na memória: some ao reiniciar)
  // banco de horas: id -> { id, sala, conta, delta, motivo, status ('ok' | 'pendente' | 'cancelada'), sessao, criada }
  const movs = new Map();
  const funilPorIp = new Map(); // ip -> { minuto, n } (POST /lan/funil)

  // As capas dos jogos do PC no aluguel (pedido de 2026-12-03: metade estava sem imagem). Dois casos:
  // - instalado fora da Steam (Epic, Rockstar): o PC não manda o número da Steam; os conhecidos vêm pelo nome;
  // - jogo novo na Steam (BOMBANANA!): a capa 600x900 do endereço antigo dá 404 (a Steam pôs as novas num caminho com
  //   hash); aí vale o header_image da loja (appdetails), guardado por 1 dia.
  // capa: a url a usar (null: a página tenta a 600x900 de sempre e, sem ela, mostra o nome).
  const STEAM_POR_NOME = { 'god of war': '1593500', 'red dead redemption 2': '1174180', 'rocket league': '252950', 'grand theft auto v': '271590', 'gta v': '271590' };
  const capasSteam = new Map(); // id -> { capa, ate }
  const normal = (n) => String(n || '').toLowerCase().replace(/[®™]/g, '').trim();
  async function capaSteam(id) {
    const c = capasSteam.get(id);
    if (c && c.ate > Date.now()) return c.capa;
    let capa = null;
    try {
      const alta = `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/library_600x900.jpg`;
      const r = await fetch(alta, { method: 'HEAD', signal: AbortSignal.timeout(4000) });
      if (r.ok) capa = alta;
      else {
        const j = await fetch(`https://store.steampowered.com/api/appdetails?appids=${id}&filters=basic`, { signal: AbortSignal.timeout(5000) }).then((x) => x.json());
        capa = j?.[id]?.data?.header_image || null;
      }
    } catch { /* sem resposta: tenta de novo daqui a 10 min */ capasSteam.set(id, { capa: null, ate: Date.now() + 10 * 60_000 }); return null; }
    capasSteam.set(id, { capa, ate: Date.now() + 86400_000 });
    return capa;
  }
  async function comCapas(jogos) {
    return Promise.all((jogos || []).map(async (j) => {
      const steam = j.steam || STEAM_POR_NOME[normal(j.nome)] || null;
      const capa = steam && /^\d{1,10}$/.test(String(steam)) ? await capaSteam(String(steam)) : null;
      return { ...j, steam, capa };
    }));
  }

  // quantas contas jogaram hoje (Brasília) nesta sala: o teste grátis ou uma vez paga que já começou
  function jogaramHoje(sala, agora = Date.now()) {
    const hoje = diaDe(agora);
    const contas = new Set();
    for (const [k, t] of testes) if (k.startsWith(`${sala}|c:`) && diaDe(t.fim) === hoje) contas.add(t.conta);
    for (const r of reservas.values()) if (r.sala === sala && r.status === 'paga' && diaDe(r.inicio) === hoje && r.inicio <= agora) contas.add(r.conta);
    return contas.size;
  }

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
  // marcas: ["ip:1.2.3.4", "ap:…", "pc:…"] (server.js marcasDe; só o IP, em texto, também vale)
  const marcasDe = (m) => (Array.isArray(m) ? m : m ? [`ip:${m}`] : []).filter((x) => typeof x === 'string' && /^(ip|ap|pc|cel):./.test(x));
  // { fim } com o teste correndo; { acabou: true } já usado (por esta conta, ou por outra do mesmo IP ou do mesmo
  // aparelho: { outra: 'ip' | 'ap' | 'pc' | 'cel' }); {} nunca usou
  function teste(sala, conta, marcas, agora = Date.now()) {
    const c = conta ? testes.get(`${sala}|c:${conta}`) : null;
    if (c) return c.fim > agora ? { fim: c.fim } : { acabou: true };
    for (const m of marcasDe(marcas)) {
      const t = testes.get(`${sala}|${m}`);
      if (t && t.conta !== conta) return { acabou: true, outra: m.split(':')[0], ip: m.startsWith('ip:') };
    }
    return {};
  }
  // começa o teste (primeiro comando ao jogo): o fim, ou null se já tinha começado ou acabado
  // ms: quanto dura (o dono escolhe no modal da lan house, config.lanhouse.testeMin); 0: teste desligado
  function comecarTeste(sala, conta, marcas, ms = TESTE_MS) {
    if (!conta || !(ms > 0)) return null;
    const t = teste(sala, conta, marcas);
    if (t.fim || t.acabou) return null;
    const fim = Date.now() + ms;
    for (const chave of [`${sala}|c:${conta}`, ...marcasDe(marcas).map((m) => `${sala}|${m}`)]) {
      testes.set(chave, { conta, fim });
      banco.salvarTeste({ chave, conta, fim }).catch((err) => console.warn('[lan] guardando teste', err.code || err.message));
    }
    console.log(`[lan] ${sala}: teste grátis de ${conta} (${marcasDe(marcas).join(' ')})`);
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
    // comprou horas para o banco de horas: já pagou
    if ([...movs.values()].some((m) => m.conta === conta && m.motivo === 'compra' && m.status === 'ok')) return true;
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
    // servidor viu (nunca antes do de verdade), e não passa do último Pix possível deste checkout
    // (o checkout do pacote vale quase 24 h, o da agenda 31 min).
    else if (s.status === 'complete') {
      const fimCheckout = s.expires_at ? s.expires_at * 1000 : 0;
      for (const r of pendentes) {
        if (r.pixAte) continue;
        r.pixAte = Math.min(agora + PIX_MS, (fimCheckout || r.criada + ESPERA_CHECKOUT) + PIX_MS) + FOLGA_PIX;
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
    // o embutido não tem url: volta com o client_secret, para montar o mesmo checkout (o mesmo QR) de novo
    const segredo = s.ui_mode === 'embedded' ? s.client_secret || null : null;
    if (s.status !== 'open' || (!s.url && !segredo) || !pi || typeof pi !== 'object' || pi.status !== 'requires_action') return null;
    const ate = (pi.next_action?.pix_display_qr_code?.expires_at || 0) * 1000;
    return ate > agora ? { url: s.url || null, clientSecret: segredo, ate } : null;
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

  // ---------------------------------------------------------- banco de horas (ver BANCO)
  const saldoHoras = (sala, conta) => {
    let s = 0;
    for (const m of movs.values()) if (m.sala === sala && m.conta === conta && m.status === 'ok') s += m.delta;
    return s;
  };
  // cliente do combo do GTA 6: comprou o combo ou o dono pôs as 60 h de uma vez (saves-lan.js)
  const comprouCombo = (sala, conta) => {
    for (const m of movs.values()) if (m.sala === sala && m.conta === conta && m.status === 'ok' && (m.motivo === 'compra' || m.motivo === 'dono') && m.delta >= PACOTE_MIN_HORAS) return true;
    return false;
  };
  // cria o movimento na memória já (o saldo muda na hora, antes de qualquer await: dois pedidos juntos não gastam a
  // mesma hora) e devolve para guardar
  const novoMov = (dados) => {
    const m = { id: crypto.randomBytes(12).toString('hex'), status: 'ok', sessao: null, criada: Date.now(), ...dados };
    movs.set(m.id, m);
    return m;
  };
  async function guardarMov(m) {
    try {
      await banco.salvarHoras?.(m);
    } catch (err) {
      console.warn('[lan] guardando banco de horas', err.code || err.message);
    }
  }

  // O dono põe (horas > 0) ou tira (horas < 0) horas do banco de uma conta (modal da lan house)
  async function darHoras({ sala, conta, horas }) {
    const nome = limparNome(conta);
    if (!nomeValido(nome)) return { ok: false, erro: 'Nome de conta inválido.' };
    const n = Math.trunc(Number(horas));
    if (!n || Math.abs(n) > 1000) return { ok: false, erro: 'Escolha quantas horas.' };
    const c = await banco.lerConta(nome).catch(() => null);
    if (!c) return { ok: false, erro: `Não existe a conta "${nome}". Ela precisa entrar uma vez (no /jogar basta o nome).` };
    const saldo = saldoHoras(sala, nome);
    if (saldo + n < 0) return { ok: false, erro: saldo ? `${nome} tem só ${saldo} h no banco.` : `${nome} não tem horas no banco.` };
    const m = novoMov({ sala, conta: nome, delta: n, motivo: n > 0 ? 'dono' : 'dono-tirou' });
    await guardarMov(m);
    console.log(`[lan] ${sala}: banco de horas de ${nome} ${n > 0 ? '+' : ''}${n} h pelo dono (saldo ${saldoHoras(sala, nome)} h)`);
    return { ok: true, conta: nome, horas: n, saldo: saldoHoras(sala, nome) };
  }

  // pergunta à Stripe como está a compra de horas e acerta o movimento: paga vale (mesmo depois de cancelada por tempo:
  // não segura horário nenhum, então o Pix pago tarde ainda entra); vencida cancela
  async function conferirCompra(m, agora = Date.now()) {
    const s = await stripe('GET', `checkout/sessions/${encodeURIComponent(m.sessao)}`);
    if (s.payment_status === 'paid' || s.payment_status === 'no_payment_required') {
      if (m.status !== 'ok') {
        m.status = 'ok';
        pagouCache.delete(m.conta);
        await guardarMov(m);
        console.log(`[lan] ${m.sala}: ${m.conta} comprou ${m.delta} h para o banco de horas (saldo ${saldoHoras(m.sala, m.conta)} h)`);
      }
    } else if (m.status === 'pendente') {
      // Pix gerado e não pago: espera até ele vencer (o prazo conta de quando o servidor viu)
      if (s.status === 'complete' && !m.pixAte) m.pixAte = agora + PIX_MS + FOLGA_PIX;
      const fim = s.status === 'expired' ? agora : s.status === 'complete' ? m.pixAte : (s.expires_at ? s.expires_at * 1000 : m.criada + ESPERA_CHECKOUT) + FOLGA_PIX;
      if (fim <= agora) {
        m.status = 'cancelada';
        await guardarMov(m);
      }
    }
    return m;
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
      // as compras de horas esperando o pagamento e as canceladas há pouco (um Pix pago no limite ainda pode cair)
      for (const m of [...movs.values()].filter((x) => x.motivo === 'compra' && x.sessao && (x.status === 'pendente' || (x.status === 'cancelada' && x.criada > agora - 2 * HORA)))) {
        try {
          await conferirCompra(m, agora);
        } catch (err) {
          console.warn('[lan] conferindo compra de horas', m.sessao.slice(0, 20), err.message);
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
    try {
      for (const m of (await banco.lerHoras?.()) || []) movs.set(m.id, m);
    } catch (err) {
      console.warn('[lan] lendo o banco de horas', err.code || err.message);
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

    // A vitrine da entrada do /jogar (pedido de 2026-12-03): o que a pessoa que chega do anúncio precisa saber antes
    // de digitar o nome — o teste grátis, o preço, se o PS5 está livre e quantos jogaram hoje. Sem login: não diz quem
    // está jogando, só até quando.
    app.get('/lan/vitrine', async (req, res) => {
      const sala = idDaSala(req.query?.sala);
      let cfg = null;
      try { cfg = (await configDaSala(sala))?.lanhouse; } catch { /* sem config: como desligada */ }
      if (!cfg?.ligada) return res.json({ ok: true, ligada: false });
      const agora = Date.now();
      let pAgora = null;
      let pHora = null;
      try { pAgora = CHAVE ? await lerPreco(PRODUTO_AGORA) : null; } catch { /* sem preço: a entrada não mostra */ }
      try { pHora = CHAVE ? await lerPreco(PRODUTO) : null; } catch { /* idem */ }
      const maquinas = {};
      for (const m of Object.keys(MAQUINAS)) {
        const j = jogadorAgora(sala, m, agora);
        maquinas[m] = j ? { ocupada: true, ate: j.aberta ? null : j.fim } : { ocupada: false };
      }
      res.json({
        ok: true, ligada: true, agora,
        testeMin: Number.isInteger(cfg.testeMin) ? cfg.testeMin : 2,
        precoAgora: pAgora ? { valor: pAgora.valor, moeda: pAgora.moeda } : null,
        precoHora: pHora ? { valor: pHora.valor, moeda: pHora.moeda } : null, // a hora da agenda (R$ 10 em 2026-12-03)
        promo: pAgora && PROMO_CENTAVOS < pAgora.valor ? PROMO_CENTAVOS : null,
        jogaramHoje: jogaramHoje(sala, agora),
        maquinas, jogoPs5: JOGO_PS5,
      });
    });

    // O funil do /jogar: cada etapa uma vez por aparelho e por dia (banco.marcarFunil). marca: o número sorteado do
    // navegador (marca-aparelho.js). No máximo FUNIL_POR_MIN por IP a cada minuto.
    app.post('/lan/funil', json, (req, res) => {
      const b = req.body || {};
      const etapa = String(b.etapa ?? '');
      const marca = String(b.marca ?? '');
      if (!ETAPAS_FUNIL.includes(etapa) || !/^[a-z0-9]{8,40}$/.test(marca) || !banco.marcarFunil) return res.json({ ok: false });
      const ip = ipDe(req);
      const minuto = Math.floor(Date.now() / 60_000);
      const c = funilPorIp.get(ip);
      if (c?.minuto === minuto && c.n >= FUNIL_POR_MIN) return res.json({ ok: false });
      funilPorIp.set(ip, { minuto, n: c?.minuto === minuto ? c.n + 1 : 1 });
      if (funilPorIp.size > 5000) funilPorIp.clear();
      banco.marcarFunil({ dia: diaDe(Date.now()), marca, etapa, conta: contaDoToken(b.token) })
        .catch((err) => console.warn('[lan] funil', err.code || err.message));
      res.json({ ok: true });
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
      // banco de horas: o saldo da conta nesta sala (só para mostrar: usar confere o login de verdade)
      const bancoHoras = conta ? { saldo: saldoHoras(sala, conta), desmarcaH: BANCO_DESMARCA_MS / HORA, maxCompra: BANCO_MAX_COMPRA } : { saldo: 0, desmarcaH: BANCO_DESMARCA_MS / HORA, maxCompra: BANCO_MAX_COMPRA };
      res.json({ ok: true, ligada: true, sala, maquina, maquinas: MAQUINAS, dia, hoje, ultimo, horas, maxHoras: MAX_HORAS, jogarAgora, pedirWhats, bancoHoras, horaSugerida: sugerida, preco: p && { valor: p.valor, moeda: p.moeda, nome: p.nome }, pacote: { desconto: PACOTE_DESCONTO, maxDias: PACOTE_MAX_DIAS, maxHorasDia: PACOTE_MAX_HORAS_DIA, minHoras: PACOTE_MIN_HORAS, abre: cfg.abre, fecha: cfg.fecha }, pagar: !!CHAVE, publica: PUBLICA || null, agora: jogadorAgora(sala, maquina) });
    });

    // os jogos do PC da casa, para escolher ao alugar o PC
    app.post('/lan/jogos', json, async (req, res) => {
      const jogos = await jogosDaSala(idDaSala(req.body?.sala)).catch(() => []);
      res.json({ ok: true, jogos: await comCapas(jogos) });
    });

    // as minhas reservas daqui para a frente
    app.post('/lan/minhas', json, async (req, res) => {
      const conta = await contaValida(req.body?.token);
      if (!conta) return res.json({ ok: false, erro: 'login' });
      const agora = Date.now();
      const lista = [...reservas.values()]
        .filter((r) => r.conta === conta && r.inicio + HORA > agora && (segura(r, agora) || r.status === 'devolver'))
        .sort((a, b) => a.inicio - b.inicio)
        .map((r) => ({
          sala: r.sala, maquina: MAQUINAS[maquinaDe(r.maquina)], jogo: r.jogoNome || null, inicio: r.inicio, dia: diaDe(r.inicio), hora: horaDe(r.inicio), status: r.status, fimCedo: r.fimCedo || null,
          // do banco de horas: o id para desmarcar, e se ainda dá (até BANCO_DESMARCA_MS antes)
          ...(r.sessao === BANCO ? { banco: true, id: r.id, desmarca: r.status === 'paga' && !r.agoraHoras && r.inicio - agora >= BANCO_DESMARCA_MS } : {}),
        }));
      // o saldo do banco de horas na sala da página e a compra dele esperando o pagamento
      const sala = req.body?.sala != null ? idDaSala(req.body.sala) : null;
      const comprando = sala ? [...movs.values()].filter((m) => m.sala === sala && m.conta === conta && m.motivo === 'compra' && m.status === 'pendente').reduce((s, m) => s + m.delta, 0) : 0;
      let p = null;
      try { p = sala && CHAVE ? await lerPreco() : null; } catch { /* mostra sem o preço */ }
      const bancoHoras = sala ? { saldo: saldoHoras(sala, conta), comprando, desmarcaH: BANCO_DESMARCA_MS / HORA, maxCompra: BANCO_MAX_COMPRA, pagar: !!CHAVE, preco: p && { valor: p.valor, moeda: p.moeda },
        combo: p ? { horas: PACOTE_MIN_HORAS, desconto: PACOTE_DESCONTO, unidade: Math.round(p.valor * (1 - PACOTE_DESCONTO)), moeda: p.moeda } : null } : null;
      res.json({ ok: true, conta, lista, bancoHoras });
    });

    // Banco de horas: marcar horas cheias da agenda com o saldo, sem pagar (ver BANCO). As mesmas regras do
    // /lan/reservar (horário de aluguel, até DIAS_A_FRENTE dias, a fila da vez na hora de agora).
    app.post('/lan/usar-horas', json, async (req, res) => {
      const b = req.body || {};
      const conta = await contaValida(b.token);
      if (!conta) return res.json({ ok: false, erro: 'login' });
      // conta sem senha (entrou só com o nome): qualquer um que digitasse o nome gastaria as horas dela
      if (lerToken(b.token)?.semSenha) return res.json({ ok: false, erro: 'senha' });
      const sala = idDaSala(b.sala);
      const maquina = maquinaDe(b.maquina);
      const cfg = (await configDaSala(sala)).lanhouse;
      if (!cfg?.ligada) return res.json({ ok: false, erro: 'Esta sala não está alugando horários.' });
      let jogo = null;
      if (maquina === 'pc') {
        const jogos = await jogosDaSala(sala);
        jogo = jogos.find((j) => j.id === String(b.jogo ?? '')) || null;
        if (jogos.length && !jogo) return res.json({ ok: false, erro: 'Escolha o jogo que você vai jogar.' });
      }
      // daqui até criar as reservas e o movimento não há await: ninguém pega a hora nem gasta o saldo no meio
      const agora = Date.now();
      // "Jogar agora" com o saldo (b.agora, b.horas; pedido de 2026-12-03): igual ao pago (planoAgora), começa no
      // minuto seguinte e gasta n horas do banco. As horas seguradas passam de n (a 1ª começa no meio), o saldo não
      const nAgora = b.agora === true ? Math.floor(Number(b.horas)) : 0;
      if (b.agora === true && !(nAgora >= 1 && nAgora <= MAX_HORAS)) return res.json({ ok: false, erro: 'Escolha quantas horas.' });
      const plano = nAgora ? planoAgora(sala, maquina, conta, cfg, nAgora, agora) : null;
      if (plano?.erro) return res.json({ ok: false, erro: plano.erro });
      const inicios = plano ? plano.slots : [...new Set(Array.isArray(b.inicios) ? b.inicios : [])].map(Number).sort((a, c) => a - c);
      if (!inicios.length) return res.json({ ok: false, erro: 'Escolha pelo menos um horário.' });
      if (inicios.length > MAX_HORAS + 1) return res.json({ ok: false, erro: 'Horários demais de uma vez.' });
      if (plano || inicios.includes(Math.floor(agora / HORA) * HORA)) {
        const primeiro = filaBloqueia?.(sala, maquina, conta);
        if (primeiro) return res.json({ ok: false, erro: `${primeiro} é o 1º da fila do ${MAQUINAS[maquina]} e tem a preferência agora. Entre na fila no /jogar para ser chamado, ou escolha um horário mais à frente.` });
      }
      for (const inicio of inicios) {
        const h = horaDe(inicio);
        const valido = Number.isInteger(inicio) && inicio % HORA === 0 && h >= cfg.abre && h < cfg.fecha
          && inicio + HORA > agora && inicio < agora + (DIAS_A_FRENTE + 1) * 86400_000;
        if (!valido) return res.json({ ok: false, erro: 'Um dos horários não está disponível.' });
        const tem = daHora(sala, maquina, inicio, agora);
        const quando = `as ${h}h do dia ${diaDe(inicio).split('-').reverse().join('/')}`;
        if (tem?.conta === conta && tem.status === 'pendente') return res.json({ ok: false, erro: `Você tem um pagamento aberto para ${quando}. Pague por ele ou espere ele vencer (até 30 min) para usar as horas do banco.` });
        if (tem) return res.json({ ok: false, erro: `${quando[0].toUpperCase()}${quando.slice(1)} acabaram de ser reservadas. Escolha outro horário.` });
      }
      const n = plano ? nAgora : inicios.length;
      const saldo = saldoHoras(sala, conta);
      if (saldo < n) return res.json({ ok: false, erro: saldo ? `Você tem ${saldo} hora${saldo > 1 ? 's' : ''} no banco e escolheu ${n}.` : 'Você não tem horas no banco de horas.' });
      const dublagem = maquina === 'ps5' && b.dublagem === false ? 0 : null;
      const lista = inicios.map((inicio) => ({
        id: crypto.randomBytes(12).toString('hex'), sala, maquina, conta, inicio, status: 'paga', sessao: BANCO, expira: inicio + HORA, criada: agora,
        jogo: jogo?.id || null, jogoNome: jogo?.nome || null, dublagem,
        ...(plano ? { agoraHoras: nAgora } : {}),
      }));
      // jogar agora: a última hora acaba no meio (a mesma hora e minuto, n horas depois)
      if (plano && plano.fim < inicios.at(-1) + HORA) Object.assign(lista.at(-1), { fimCedo: plano.fim, expira: plano.fim });
      for (const r of lista) reservas.set(r.id, r);
      const m = novoMov({ sala, conta, delta: -n, motivo: 'usou' });
      for (const r of lista) await guardar(r);
      await guardarMov(m);
      if (plano) await acertarFimAgora(lista, agora);
      aoMudar?.(sala);
      if (plano) console.log(`[lan] ${sala} ${MAQUINAS[maquina]} (${conta}): jogar agora com ${n} h do banco de horas, saldo ${saldoHoras(sala, conta)} h`);
      else console.log(`[lan] ${sala} ${MAQUINAS[maquina]} (${conta}): ${n} h do banco de horas (${inicios.map((i) => `${diaDe(i)} ${horaDe(i)}h`).join(', ')}), saldo ${saldoHoras(sala, conta)} h`);
      res.json({ ok: true, horas: lista.map((r) => ({ maquina: MAQUINAS[maquina], jogo: r.jogoNome, dia: diaDe(r.inicio), hora: horaDe(r.inicio) })), saldo: saldoHoras(sala, conta), ...(plano ? { agora: { inicio: plano.inicio, fim: plano.fim, horas: nAgora } } : {}) });
    });

    // Banco de horas: desmarcar uma hora marcada com o saldo (até BANCO_DESMARCA_MS antes): ela volta ao saldo
    app.post('/lan/desmarcar-horas', json, async (req, res) => {
      const b = req.body || {};
      const conta = await contaValida(b.token);
      if (!conta) return res.json({ ok: false, erro: 'login' });
      const r = reservas.get(String(b.id ?? ''));
      if (!r || r.conta !== conta || r.sessao !== BANCO || r.status !== 'paga') return res.json({ ok: false, erro: 'Esse horário já foi desmarcado ou não existe mais.' });
      const agora = Date.now();
      if (r.agoraHoras) return res.json({ ok: false, erro: 'O "Jogar agora" já começou e não dá para desmarcar.' });
      if (r.inicio - agora < BANCO_DESMARCA_MS) return res.json({ ok: false, erro: `Só dá para desmarcar até ${BANCO_DESMARCA_MS / HORA} horas antes. Essa hora já fica com você.` });
      r.expira = 0;
      const m = novoMov({ sala: r.sala, conta, delta: 1, motivo: 'desmarcou' });
      await mudarStatus([r], 'cancelada');
      await guardarMov(m);
      console.log(`[lan] ${r.sala} ${MAQUINAS[maquinaDe(r.maquina)]} (${conta}): desmarcou ${diaDe(r.inicio)} ${horaDe(r.inicio)}h, volta ao banco (saldo ${saldoHoras(r.sala, conta)} h)`);
      res.json({ ok: true, saldo: saldoHoras(r.sala, conta) });
    });

    // Banco de horas: comprar horas soltas (sem escolher horário), pelo preço da hora da agenda
    app.post('/lan/comprar-horas', json, async (req, res) => {
      const b = req.body || {};
      const conta = await contaValida(b.token);
      if (!conta) return res.json({ ok: false, erro: 'login' });
      if (!CHAVE) return res.json({ ok: false, erro: 'O pagamento ainda não foi configurado nesta sala.' });
      const sala = idDaSala(b.sala);
      const cfg = (await configDaSala(sala)).lanhouse;
      if (!cfg?.ligada) return res.json({ ok: false, erro: 'Esta sala não está alugando horários.' });
      // combo (pedido de 2026-12-03): as PACOTE_MIN_HORAS (60 h) com PACOTE_DESCONTO vão para o banco de horas, e a
      // pessoa marca na agenda quando e quantas horas quiser (antes o combo prendia o mesmo horário vários dias seguidos)
      const combo = b.combo === true;
      const n = combo ? PACOTE_MIN_HORAS : Math.floor(Number(b.horas));
      if (!(n >= 1 && n <= BANCO_MAX_COMPRA)) return res.json({ ok: false, erro: `Escolha de 1 a ${BANCO_MAX_COMPRA} horas.` });
      try {
        const p = await lerPreco();
        const agora = Date.now();
        const volta = `${origemDe(req)}/lan?sala=${encodeURIComponent(sala)}`;
        const unidade = Math.round(p.valor * (1 - PACOTE_DESCONTO));
        const itens = combo ? {
          'line_items[0][price_data][currency]': p.moeda,
          'line_items[0][price_data][unit_amount]': String(unidade),
          'line_items[0][price_data][product_data][name]': `Combo para zerar o ${JOGO_PS5}: ${n} horas no banco de horas (${Math.round(PACOTE_DESCONTO * 100)}% off)`,
          'line_items[0][quantity]': String(n),
          'metadata[combo]': 'sim',
        } : { 'line_items[0][price]': p.id, 'line_items[0][quantity]': String(n) };
        const corpo = {
          mode: 'payment',
          ...itens,
          success_url: `${volta}&pago={CHECKOUT_SESSION_ID}`,
          cancel_url: `${volta}&cancelado=1&horas=1`,
          expires_at: String(Math.floor((agora + ESPERA_CHECKOUT) / 1000)),
          'payment_method_options[pix][expires_after_seconds]': String(PIX_MS / 1000),
          client_reference_id: conta,
          'metadata[sala]': sala,
          'metadata[conta]': conta,
          'metadata[banco_de_horas]': String(n),
          'payment_intent_data[description]': `${combo ? 'Combo (banco de horas)' : 'Banco de horas'} — sala ${sala} — ${conta} — ${n} hora${n > 1 ? 's' : ''}`,
        };
        let s;
        if (combo) {
          // o combo dá para parcelar no cartão (como o pacote); conta da Stripe que não deixa: sem parcelar
          try {
            s = await stripe('POST', 'checkout/sessions', { ...corpo, 'payment_method_options[card][installments][enabled]': 'true' });
          } catch (err) {
            if (!/install/i.test(err.message)) throw err;
            s = await stripe('POST', 'checkout/sessions', corpo);
          }
        } else s = await stripe('POST', 'checkout/sessions', corpo);
        const m = novoMov({ sala, conta, delta: n, motivo: 'compra', status: 'pendente', sessao: s.id });
        await guardarMov(m);
        res.json({ ok: true, url: s.url });
      } catch (err) {
        console.warn('[lan] compra de horas', err.message);
        res.json({ ok: false, erro: 'Não deu para abrir o pagamento agora. Tente de novo.' });
      }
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
          if (mesmas) return res.json({ ok: true, url: pix.url, ...(pix.clientSecret ? { clientSecret: pix.clientSecret, publica: PUBLICA } : {}), pixAberto: true });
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
        // embutido: o pagamento abre dentro da página (lan.html mostrarCheckout); a volta fica na mesma janela
        const embutido = !!PUBLICA && b.embutido === true;
        const volta = `${origem}/lan?sala=${encodeURIComponent(sala)}${embutido && b.embed === true ? '&embed=1' : ''}`;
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
          ...(embutido
            ? { ui_mode: 'embedded', return_url: `${volta}&pago={CHECKOUT_SESSION_ID}` }
            : { success_url: `${volta}&pago={CHECKOUT_SESSION_ID}`, cancel_url: `${volta}&cancelado=1` }),
          expires_at: String(Math.floor((agora + ESPERA_CHECKOUT) / 1000)),
          'payment_method_options[pix][expires_after_seconds]': String(PIX_MS / 1000),
          client_reference_id: conta,
          'metadata[sala]': sala,
          'metadata[maquina]': MAQUINAS[maquina],
          'metadata[conta]': conta,
          'metadata[horarios]': quando.slice(0, 450),
          ...(embutido ? { 'metadata[embutido]': 'sim' } : {}),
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
        res.json(embutido ? { ok: true, clientSecret: s.client_secret, publica: PUBLICA } : { ok: true, url: s.url });
      } catch (err) {
        for (const r of lista) reservas.delete(r.id);
        console.warn('[lan] checkout', err.message);
        res.json({ ok: false, erro: 'Não deu para abrir o pagamento agora. Tente de novo.' });
      }
    });

    // pacote com desconto montado pela própria pessoa: o mesmo horário vários dias seguidos (pacote, cliente)
    // previa: os dias que entram (os tomados pulam e entra um a mais no fim) e o preço, sem segurar nada (vale sem login)
    app.post('/lan/pacote', json, async (req, res) => {
      const b = req.body || {};
      const sala = idDaSala(b.sala);
      const maquina = maquinaDe(b.maquina);
      const cfg = (await configDaSala(sala)).lanhouse;
      if (!cfg?.ligada) return res.json({ ok: false, erro: 'Esta sala não está alugando horários.' });
      if (b.previa === true) {
        const r = await pacote({ sala, maquina, conta: contaDoToken(b.token), dia: b.dia, hora: b.hora, horasDia: b.horasDia, dias: b.dias, cliente: true, cfg, previa: true }).catch(() => null);
        return res.json(r || { ok: false, erro: 'Não deu para conferir os dias agora.' });
      }
      const conta = await contaValida(b.token);
      if (!conta) return res.json({ ok: false, erro: 'login' });
      // PC: o jogo que abre sozinho (precisa escolher um, se o PC da casa tem a lista)
      let jogo = '';
      if (maquina === 'pc') {
        const jogos = await jogosDaSala(sala);
        jogo = jogos.find((j) => j.id === String(b.jogo ?? ''))?.id || '';
        if (jogos.length && !jogo) return res.json({ ok: false, erro: 'Escolha o jogo que você vai jogar.' });
      }
      try {
        const r = await pacote({ sala, maquina, conta, dia: b.dia, hora: b.hora, horasDia: b.horasDia, dias: b.dias, jogo, origem: origemDe(req), cliente: true, cfg, dublagem: b.dublagem === false ? false : null });
        res.json(r.ok ? { ok: true, url: r.url, horas: r.horas, valor: r.valor } : r);
      } catch (err) {
        console.warn('[lan] pacote do cliente', err.message);
        res.json({ ok: false, erro: 'Não deu para abrir o pagamento agora. Tente de novo.' });
      }
    });

    // voltou do checkout: confere com a Stripe na hora
    app.post('/lan/confirmar', json, async (req, res) => {
      const sessao = String(req.body?.sessao ?? '');
      if (!/^cs_(live|test)_[A-Za-z0-9]{10,200}$/.test(sessao)) return res.json({ ok: false });
      try {
        // compra para o banco de horas: o saldo novo
        const compra = [...movs.values()].find((m) => m.sessao === sessao && m.motivo === 'compra');
        if (compra) {
          await conferirCompra(compra);
          const status = compra.status === 'ok' ? 'paga' : compra.status;
          return res.json({ ok: true, compra: true, status, horas: compra.delta, saldo: saldoHoras(compra.sala, compra.conta), pixAte: status === 'pendente' ? compra.pixAte || null : null });
        }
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
  // Uma de cada vez por conta: o join, o login e a volta de 5 s do servidor chamam juntos, e duas rodando ao
  // mesmo tempo (os awaits do banco no meio) davam o tempo em dobro: a segunda via a vez que a primeira acabou
  // de criar e esticava no fim dela (o usuário liberou 3 h e o rodrigo13111 ficou com 6 h, 2026-12-03).
  const comecandoLiberadas = new Map();
  function comecarLiberadas(sala, conta, agora) {
    const chave = `${sala}|${limparNome(conta)}`;
    const p = (comecandoLiberadas.get(chave) || Promise.resolve())
      .catch(() => {})
      .then(() => comecarLiberadasJa(sala, conta, agora ?? Date.now()));
    comecandoLiberadas.set(chave, p);
    p.finally(() => { if (comecandoLiberadas.get(chave) === p) comecandoLiberadas.delete(chave); }).catch(() => {});
    return p;
  }
  async function comecarLiberadasJa(sala, conta, agora) {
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
        // de outra pessoa ainda pagando (checkout ou Pix aberto): o liberado pelo dono passa na frente e a
        // hora dela é solta; se ela pagar depois, vira "devolver" (tardeDemais), como pagar tarde demais
        if (tem && tem.conta !== nome && tem.status === 'pendente') {
          await mudarStatus([tem], 'cancelada');
          continue;
        }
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
      .map((r) => ({ maquina: maquinaDe(r.maquina), conta: r.conta, inicio: Math.max(r.inicio, r.sessao === 'cortesia' ? r.criada || 0 : 0), fim: r.fimCedo || r.inicio + HORA, liberado: r.sessao === 'cortesia' || r.sessao === MARCADA, marcada: r.sessao === MARCADA, pacote: !!r.pacote, banco: r.sessao === BANCO, ids: r.sessao === MARCADA ? [r.id] : undefined, jogoNome: r.jogoNome || null }))
      .sort((a, b) => a.maquina.localeCompare(b.maquina) || a.inicio - b.inicio);
    const agenda = [];
    for (const h of horas) {
      const u = agenda.at(-1);
      if (u && u.maquina === h.maquina && u.conta === h.conta && u.fim === h.inicio && u.liberado === h.liberado && u.marcada === h.marcada && u.pacote === h.pacote && u.banco === h.banco) {
        u.fim = h.fim;
        if (h.ids) u.ids.push(...h.ids);
      } else agenda.push({ ...h, ids: h.ids && [...h.ids] });
    }
    agenda.sort((a, b) => a.inicio - b.inicio);
    // o pacote esperando o pagamento sai à parte (em "pacotes"): são dezenas de horas
    const pagando = daSala.filter((r) => r.status === 'pendente' && r.expira > agora && !r.pacote)
      .map((r) => ({ maquina: maquinaDe(r.maquina), conta: r.conta, inicio: r.inicio }));
    // os pacotes esperando o pagamento ou com horas pagas ainda por vir: uma linha cada
    const porPacote = new Map();
    for (const r of daSala) {
      if (!r.pacote) continue;
      const esperando = r.status === 'pendente' && r.expira > agora;
      const vindo = r.status === 'paga' && r.inicio + HORA > agora;
      if (!esperando && !vindo) continue;
      const g = porPacote.get(r.pacote) || { id: r.pacote, conta: r.conta, maquina: maquinaDe(r.maquina), jogoNome: r.jogoNome || null, status: 'paga', inicio: r.inicio, fim: r.inicio + HORA, horas: 0, ate: 0, url: null };
      g.horas++;
      g.inicio = Math.min(g.inicio, r.inicio);
      g.fim = Math.max(g.fim, r.inicio + HORA);
      if (esperando) Object.assign(g, { status: 'pendente', ate: Math.max(g.ate, r.expira), url: linksPacote.get(r.sessao) || g.url });
      porPacote.set(r.pacote, g);
    }
    const pacotes = [...porPacote.values()].sort((a, b) => a.inicio - b.inicio);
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
    const funil = await resumoFunil(agora);
    const recuperar = await paraRecuperar(sala, agora, whatsapp);
    // banco de horas: quem tem saldo (o maior primeiro) e os últimos movimentos da sala
    const doBanco = [...movs.values()].filter((m) => m.sala === sala);
    const saldos = [...new Set(doBanco.map((m) => m.conta))]
      .map((conta) => ({ conta, horas: saldoHoras(sala, conta), comprando: doBanco.filter((m) => m.conta === conta && m.motivo === 'compra' && m.status === 'pendente').reduce((s, m) => s + m.delta, 0) }))
      .filter((s) => s.horas || s.comprando)
      .sort((a, b) => b.horas - a.horas || a.conta.localeCompare(b.conta));
    const movimentos = doBanco.filter((m) => m.status === 'ok').sort((a, b) => b.criada - a.criada).slice(0, 15)
      .map((m) => ({ conta: m.conta, delta: m.delta, motivo: m.motivo, quando: m.criada }));
    // pagamentos de hoje (pedido de 2026-12-04: o "pagaram hoje" do funil não via as compras do banco de horas):
    // cada checkout pago da Stripe conta uma vez, aluguel/pacote/jogar agora e compra de horas, pelo dia em que abriu
    const hoje = diaDe(agora);
    const sessoesPagas = new Set();
    for (const r of reservas.values()) {
      if (r.sala === sala && r.sessao?.startsWith('cs_') && ['paga', 'usada', 'devolver'].includes(r.status) && diaDe(r.criada || r.inicio) === hoje) sessoesPagas.add(r.sessao);
    }
    const comprasHoje = doBanco.filter((m) => m.motivo === 'compra' && m.status === 'ok' && diaDe(m.criada) === hoje);
    const pagosHoje = { alugueis: sessoesPagas.size, horas: comprasHoje.length, horasCompradas: comprasHoje.reduce((s, m) => s + m.delta, 0), total: sessoesPagas.size + comprasHoje.length };
    return { pagosHoje, bancoHoras: { saldos, movimentos, desmarcaH: BANCO_DESMARCA_MS / HORA }, agenda, pagando, pacotes, pacoteDesconto: PACOTE_DESCONTO, esperando, testes: testesRecentes, whatsapp, funil, recuperar, precos: { hora: await valor(PRODUTO), agora: await valor(PRODUTO_AGORA) }, stripe: !!CHAVE };
  }

  // ---------------------------------------------------------- caixa (pedido de 2026-12-04)
  // "a cada hora jogada completa contasse um total, ex.: rodrigo 13111 tem 5 horas então 50 reais. Tem o pessoal que
  // paga por fora, que eu vou liberando, e o pessoal da Stripe, que dá para saber e contar uma vez só."
  // Daqui saem, por conta: os segundos de vez já pagos (aluguel/pacote/jogar agora pela Stripe e as horas do banco,
  // por dia e máquina, para descontar do tempo com a vez) e o que ela pagou pela Stripe (cada checkout uma vez, o
  // valor que a Stripe cobrou). O resto (o tempo liberado pelo dono) é o que se cobra por fora (server.js caixaLan).
  // sessão da Stripe → { pago, centavos }: só o que a Stripe diz que foi pago (2026-12-05: o caixa somava R$ 649,80
  // porque contava o valor de checkouts cancelados sem pagamento), menos o que já foi devolvido. Guarda o pago e o
  // vencido (não mudam mais); o aberto pergunta de novo.
  const valorSessao = new Map();
  async function centavosDe(sessao) {
    if (valorSessao.has(sessao)) return valorSessao.get(sessao);
    if (!CHAVE) return null;
    try {
      const s = await stripe('GET', `checkout/sessions/${encodeURIComponent(sessao)}?expand[]=payment_intent.latest_charge`);
      const pago = s.payment_status === 'paid';
      const devolvido = Number(s.payment_intent?.latest_charge?.amount_refunded) || 0;
      const v = { pago, centavos: pago ? Math.max(0, (Number(s.amount_total) || 0) - devolvido) : 0 };
      if (pago || s.status === 'expired') valorSessao.set(sessao, v);
      return v;
    } catch (err) {
      console.warn('[lan] valor da sessão', sessao.slice(0, 20), err.message);
      return null;
    }
  }
  let caixaCache = null;
  async function pagosPorConta(sala, diaBr) {
    const agora = Date.now();
    if (caixaCache && caixaCache.sala === sala && caixaCache.ate > agora) return caixaCache.dados;
    const todas = await banco.lerReservas(0);
    const pagoSeg = []; // { conta, dia, maquina, seg }
    const sessoes = new Map(); // sessão → { conta, segs: [...] }
    for (const r of todas) {
      if (r.sala !== sala) continue;
      const daStripe = String(r.sessao || '').startsWith('cs_');
      if (!daStripe && r.sessao !== BANCO) continue;
      // paga/usada; cancelada com fim cedo (o jogar agora que acabou) ou com expira 0 (o dono encerrou a vez paga).
      // Da Stripe, só vale se ela confirmar o pagamento (abaixo)
      const valeu = ['paga', 'usada'].includes(r.status) || (r.status === 'cancelada' && (r.fimCedo || r.expira === 0));
      if (!valeu) continue;
      const ini = Math.max(r.inicio, daStripe ? r.criada || 0 : 0);
      const fim = Math.min(r.fimCedo || r.inicio + HORA, agora);
      const seg = fim > ini ? { conta: r.conta, dia: diaBr(ini), maquina: maquinaDe(r.maquina), seg: (fim - ini) / 1000 } : null;
      if (!daStripe) {
        if (seg) pagoSeg.push(seg);
        continue;
      }
      const x = sessoes.get(r.sessao) || { conta: r.conta, segs: [] };
      if (seg) x.segs.push(seg);
      sessoes.set(r.sessao, x);
    }
    for (const m of movs.values()) if (m.sala === sala && m.motivo === 'compra' && m.status === 'ok' && m.sessao) sessoes.set(m.sessao, { conta: m.conta, segs: [] });
    const stripePorConta = {};
    let semValor = 0;
    const lista = [...sessoes];
    for (let i = 0; i < lista.length; i += 5) {
      const parte = lista.slice(i, i + 5);
      const valores = await Promise.all(parte.map(([s]) => centavosDe(s)));
      parte.forEach(([, x], j) => {
        const v = valores[j];
        if (v == null) semValor++; // sem resposta da Stripe: o tempo conta como pago (não cobra a mais)
        else if (!v.pago) return;
        pagoSeg.push(...x.segs);
        const c = stripePorConta[x.conta] || (stripePorConta[x.conta] = { centavos: 0, pagamentos: 0 });
        c.centavos += v?.centavos || 0;
        c.pagamentos++;
      });
    }
    const dados = { pagoSeg, stripePorConta, semValor };
    caixaCache = { sala, ate: agora + 60_000, dados };
    return dados;
  }
  const esquecerCaixa = () => { caixaCache = null; };

  // ---------------------------------------------------------- histórico de reservas (pedido de 2026-12-05)
  // Todas as reservas da sala desde "dias" atrás (0 = desde sempre), lidas do banco: horas seguidas da mesma conta,
  // máquina, tipo e situação viram uma linha. Tipo: pago (Stripe), pacote, banco de horas, liberado, marcado, até
  // alguém novo. Situação: jogou, agora, vem, encerrado (o dono encerrou), esperando entrar, pagando, não pagou,
  // cancelado, devolver (pagou tarde demais). O que a Stripe cobrou vai na 1ª linha de cada checkout.
  async function historico(sala, dias = 30, agora = Date.now()) {
    const desde = dias ? agora - dias * 86400_000 : 0;
    const todas = (await banco.lerReservas(desde)).filter((r) => r.sala === sala);
    // o valor de cada checkout (guardado depois da 1ª vez; sem a chave da Stripe fica null)
    const sessoes = [...new Set(todas.map((r) => r.sessao).filter((s) => String(s || '').startsWith('cs_')))];
    const valores = new Map();
    for (let i = 0; i < sessoes.length; i += 5) {
      const parte = sessoes.slice(i, i + 5);
      const v = await Promise.all(parte.map((s) => centavosDe(s).catch(() => null)));
      parte.forEach((s, j) => valores.set(s, v[j]));
    }
    const itens = [];
    for (const r of todas) {
      const sessao = String(r.sessao || '');
      const stripe = sessao.startsWith('cs_') || !r.sessao;
      // o liberado com tempo guarda a duração no "expira" e, quando a pessoa entra, vira as horas 'cortesia' pagas:
      // o envelope já usado não aparece (as horas dele aparecem)
      const envelope = r.sessao === 'cortesia' && r.expira > 0 && r.expira < 1e12 && r.status !== 'paga';
      if (envelope && r.status === 'usada') continue;
      const tipo = r.sessao === ATE_NOVO ? 'ateNovo' : r.sessao === MARCADA ? 'marcado' : r.sessao === BANCO ? 'banco'
        : r.sessao === 'cortesia' ? 'liberado' : r.pacote ? 'pacote' : 'pago';
      const v = stripe ? valores.get(sessao) : null;
      const fimHora = r.fimCedo || r.inicio + HORA;
      let situacao;
      if (envelope) situacao = r.status === 'aguardando' ? 'esperando' : 'cancelado';
      else if (r.sessao === ATE_NOVO) situacao = { aguardando: 'esperando', aberta: 'agora', usada: 'jogou' }[r.status] || 'cancelado';
      else if (r.status === 'devolver') situacao = 'devolver';
      else if (r.status === 'pendente') situacao = r.expira > agora ? 'pagando' : 'naoPagou';
      else if (r.status === 'aguardando') situacao = 'esperando';
      else if (r.status === 'cancelada') {
        // da Stripe: vale o que ela diz; sem resposta, o fim cedo e o encerrado pelo dono (expira 0) foram pagos
        // expira 0: encerrado (o dono ou a fila) ou, no marcado e no banco de horas, desmarcado
        const pago = stripe ? (v ? v.pago : !!(r.fimCedo || r.expira === 0)) : !!(r.fimCedo || r.expira === 0);
        if (!pago) situacao = stripe ? 'naoPagou' : 'cancelado';
        else if (r.expira === 0) situacao = 'encerrado';
        else situacao = 'jogou';
      } else situacao = r.inicio > agora ? 'vem' : fimHora > agora ? 'agora' : 'jogou'; // paga, usada, aberta
      // o liberado no meio da hora e o "jogar agora" começam quando foram criados (a reserva guarda a hora cheia)
      const inicio = r.sessao === ATE_NOVO || envelope ? r.inicio : Math.max(r.inicio, (r.sessao === 'cortesia' || (stripe && r.fimCedo)) ? Math.min(r.criada || 0, fimHora) : 0);
      const fim = r.sessao === ATE_NOVO || envelope ? null : fimHora;
      itens.push({ maquina: maquinaDe(r.maquina), conta: r.conta, tipo, situacao, inicio, fim, sessao: stripe ? sessao : '', pacote: r.pacote || '', jogoNome: r.jogoNome || null, criada: r.criada || null, minutos: envelope ? Math.round(r.expira / 60_000) : null });
    }
    itens.sort((a, b) => a.maquina.localeCompare(b.maquina) || a.conta.localeCompare(b.conta) || a.inicio - b.inicio);
    const linhas = [];
    for (const h of itens) {
      const u = linhas.at(-1);
      const igual = u && u.maquina === h.maquina && u.conta === h.conta && u.tipo === h.tipo && u.situacao === h.situacao && u.sessao === h.sessao;
      // o pacote que não foi pago (dezenas de horas em dias seguidos) fica numa linha só
      const pacoteSolto = igual && h.pacote && u.pacote === h.pacote && ['naoPagou', 'pagando', 'cancelado'].includes(h.situacao);
      if (igual && u.fim && h.fim && (u.fim === h.inicio || pacoteSolto)) {
        u.fim = h.fim;
        u.horas++;
        if (pacoteSolto) u.dias = true;
      } else linhas.push({ ...h, horas: 1 });
    }
    // o que não foi pago entra na hora em que a pessoa tentou (a hora escolhida pode ser bem depois)
    const quando = (l) => (['naoPagou', 'pagando'].includes(l.situacao) && l.criada ? Math.min(l.criada, l.inicio) : l.inicio);
    for (const l of linhas) l.quando = quando(l);
    linhas.sort((a, b) => b.quando - a.quando);
    await medirJogado(sala, linhas, desde, agora);
    // o valor do checkout na linha mais antiga dele (um pacote vira várias linhas)
    const vistas = new Set();
    for (const l of [...linhas].reverse()) {
      const v = l.sessao && valores.get(l.sessao);
      if (v?.pago && !vistas.has(l.sessao)) {
        l.centavos = v.centavos;
        vistas.add(l.sessao);
      }
      delete l.sessao;
      delete l.pacote;
    }
    return { linhas, dias, semStripe: !CHAVE };
  }

  // Quem jogou de verdade dentro de cada linha do histórico (pedido de 2026-12-05: "você consegue ver no relatório
  // quem realmente jogou, então dá para ter a certeza"). Os relatórios de quem joga (jogo-diag.js: uma amostra com
  // imagem a cada 2 s, enviado a cada minuto) dizem de quando a quando a conta jogou; a parte deles dentro da vez é o
  // jogado (jogouMs). Com isso: o encerrado/desmarcado sem nada jogado vira "desmarcado" (marcado, banco de horas) ou
  // "encerrado sem jogar"; a hora que passou sem ninguém jogar vira "não jogou". Os relatórios ficam 60 dias no
  // banco: antes disso (ou sem banco) a linha fica como estava (sem jogouMs).
  const TETO_ANTIGO = 900; // antes das partes o relatório guardava só as últimas 900 amostras: conta tudo como jogado
  async function medirJogado(sala, linhas, desde, agora) {
    if (!banco.lerSessoesJoga) return;
    let sessoes;
    try {
      sessoes = await banco.lerSessoesJoga(sala, Math.max(0, desde - 86400_000));
    } catch (err) {
      console.warn('[lan] histórico: relatórios', err.code || err.message);
      return;
    }
    if (!sessoes.length) return;
    const desdeRel = Math.min(...sessoes.map((s) => s.a)); // antes do relatório mais velho não dá para saber
    // o nome do relatório ("Rodrigo13111 (jogar)") vira a conta; sem os espaços também vale
    const norm = (n) => String(n || '').toLowerCase().replace(/\s*\((jogar|tv)\)\s*$/, '').replace(/\s+/g, ' ').trim();
    const porConta = new Map();
    for (const s of sessoes) {
      const b = Math.min(s.b, agora);
      const a = Math.min(s.a - 60_000, b); // o 1º envio já leva o 1º minuto
      const fator = s.amostras === TETO_ANTIGO ? 1 : Math.min(1, (s.amostras * 2000) / Math.max(1, b - a));
      for (const k of new Set([norm(s.nome), norm(s.nome).replace(/ /g, '')])) {
        (porConta.get(k) || porConta.set(k, []).get(k)).push({ a, b, fator });
      }
    }
    for (const l of linhas) {
      if (!['jogou', 'agora', 'encerrado'].includes(l.situacao)) continue;
      const ini = l.inicio;
      // cortado antes de começar: ninguém jogou
      if (l.situacao === 'encerrado' && ini >= agora) {
        l.situacao = l.tipo === 'marcado' || l.tipo === 'banco' ? 'desmarcado' : 'encerradoSemJogar';
        continue;
      }
      // o "até alguém novo" não guarda o fim: até 12 h depois, ou até a próxima vez da mesma conta na máquina
      let fim = l.fim;
      if (!fim) {
        const prox = linhas.filter((x) => x !== l && x.conta === l.conta && x.maquina === l.maquina && x.inicio > ini).map((x) => x.inicio);
        fim = Math.min(ini + 12 * HORA, agora, ...prox);
      }
      fim = Math.min(fim, agora);
      if (fim <= ini || ini < desdeRel - HORA) continue;
      const lista = porConta.get(l.conta) || porConta.get(l.conta.replace(/ /g, '')) || [];
      let ms = 0;
      for (const s of lista) {
        const a = Math.max(ini, s.a), b = Math.min(fim, s.b);
        if (b > a) ms += (b - a) * s.fator;
      }
      l.jogouMs = Math.round(Math.min(ms, fim - ini));
      if (l.jogouMs < 60_000) {
        if (l.situacao === 'encerrado') l.situacao = l.tipo === 'marcado' || l.tipo === 'banco' ? 'desmarcado' : 'encerradoSemJogar';
        else if (l.situacao === 'jogou') l.situacao = 'naoJogou';
      }
    }
  }

  // O funil para o dono: aparelhos distintos em cada etapa hoje e nos últimos 7 dias ({ etapas, hoje: {etapa: n},
  // semana: {etapa: n} }). Lido do banco no máximo a cada minuto (o painel é montado a cada mudança da sala).
  let funilCache = null;
  async function resumoFunil(agora = Date.now()) {
    if (!banco.lerFunil) return null;
    if (funilCache && funilCache.ate > agora) return funilCache.dados;
    const hoje = diaDe(agora);
    let linhas = [];
    try { linhas = await banco.lerFunil(diaDe(agora - 6 * 86400_000)); } catch (err) {
      console.warn('[lan] lendo o funil', err.code || err.message);
      return funilCache?.dados || null;
    }
    const conta = (filtro) => Object.fromEntries(ETAPAS_FUNIL.map((e) => [e, new Set(linhas.filter((l) => l.etapa === e && filtro(l)).map((l) => l.marca)).size]));
    const dados = { etapas: ETAPAS_FUNIL, hoje: conta((l) => l.dia === hoje), semana: conta(() => true) };
    funilCache = { ate: agora + 60_000, dados };
    return dados;
  }

  // Quem abriu o pagamento nos últimos 3 dias e nunca pagou: para o dono chamar no WhatsApp (o número, se a pessoa
  // deixou). O mais recente primeiro, no máximo 15.
  async function paraRecuperar(sala, agora, whatsapp = []) {
    const porConta = new Map();
    for (const r of reservas.values()) {
      if (r.sala !== sala || !r.sessao?.startsWith('cs_') || r.pacote || !(r.criada > agora - 3 * 86400_000)) continue;
      const v = porConta.get(r.conta) || { conta: r.conta, quando: 0, maquina: maquinaDe(r.maquina), pagou: false, esperando: false };
      if (r.status === 'paga' || r.status === 'usada') v.pagou = true;
      if (r.status === 'pendente' && r.expira > agora) v.esperando = true;
      if (r.criada > v.quando) Object.assign(v, { quando: r.criada, maquina: maquinaDe(r.maquina) });
      porConta.set(r.conta, v);
    }
    const nums = new Map(whatsapp.map((w) => [w.conta, w.numero]));
    const lista = [];
    for (const v of [...porConta.values()].sort((a, b) => b.quando - a.quando)) {
      if (v.pagou || v.esperando || lista.length >= 15) continue;
      if (await jaPagou(v.conta, agora)) continue;
      lista.push({ conta: v.conta, quando: v.quando, maquina: v.maquina, numero: nums.get(v.conta) || null });
    }
    return lista;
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

  // O dono passa um horário da agenda para outra conta (pedido de 2026-12-04: "transferir para outra pessoa"): as horas
  // pagas dessa conta nessa máquina que caem em [inicio, fim) (um bloco da agenda) ficam com a outra, do jeito que
  // estão (paga, liberada, marcada, pacote ou banco). Valendo agora, a vez troca na próxima volta (5 s). A outra conta
  // precisa existir (a pessoa entrou uma vez), para um nome digitado errado não levar o horário.
  async function transferir({ sala, maquina, conta, inicio, fim, para }) {
    const m = maquinaDe(maquina);
    const de = limparNome(conta), nome = limparNome(para);
    if (!nomeValido(nome)) return { ok: false, erro: 'Escreva o nome da conta para quem vai o horário.' };
    if (nome === de) return { ok: false, erro: `O horário já é de ${de}.` };
    if (!(await banco.lerConta(nome))) return { ok: false, erro: `Não existe a conta "${nome}". A pessoa precisa ter entrado uma vez (no /jogar basta o nome).` };
    const a = Number(inicio), b = Number(fim);
    const lista = [...reservas.values()].filter((r) => r.sala === sala && maquinaDe(r.maquina) === m && r.conta === de && r.status === 'paga'
      && r.inicio < b && (r.fimCedo || r.inicio + HORA) > a);
    if (!lista.length) return { ok: false, erro: 'Esse horário mudou ou não existe mais. Abra a agenda de novo.' };
    for (const r of lista) {
      r.conta = nome;
      await guardar(r);
    }
    console.log(`[lan] ${sala} ${MAQUINAS[m]}: ${lista.length} hora(s) de ${de} passadas para ${nome}`);
    aoMudar?.(sala);
    return { ok: true, de, para: nome, maquina: MAQUINAS[m], horas: lista.length };
  }

  // O dono monta um pacote (PACOTE_*): "horasDia" horas a partir de "hora", "dias" dias seguidos a partir de "dia", para
  // uma conta, com PACOTE_DESCONTO sobre a hora da agenda. As horas ficam pendentes (seguras para os outros) enquanto o
  // link vale; o dono manda o link e a pessoa paga no cartão (parcelado, se a conta da Stripe deixa) ou no Pix. Pago,
  // as horas viram pagas como as da agenda (conferirSessao). Pode passar dos DIAS_A_FRENTE e do horário de aluguel.
  // cliente: a própria pessoa monta na página de aluguel (/lan/pacote): só dentro do horário de aluguel (cfg), o link
  // vale o tempo de um checkout normal (ela paga na hora), a fila da vez vale como no /lan/reservar e um checkout
  // dela que ainda segura alguma dessas horas é fechado antes (como no /lan/reservar).
  // previa: só o plano (os dias que entram, os pulados e o preço), sem segurar nada nem falar com o checkout — a página
  // de aluguel mostra antes de a pessoa pagar (vale sem login). O dia com alguma hora já tomada (de qualquer pessoa, ou
  // pagando agora) é pulado e entra um dia a mais no fim: o pacote tem sempre "dias" dias com as horas inteiras.
  // 12 h a partir das 18h vão das 18h às 6h do dia seguinte (as horas seguem o relógio, passando da meia-noite).
  async function pacote({ sala, maquina, conta, dia, hora, horasDia, dias, jogo: jogoId, origem, cliente = false, cfg = null, dublagem = null, previa = false }, agora = Date.now()) {
    if (!CHAVE && !previa) return { ok: false, erro: 'O pagamento não está configurado: falta a chave da Stripe (STRIPE_KEY) no servidor.' };
    const nome = conta ? limparNome(conta) : null;
    if (!previa && !nomeValido(nome)) return { ok: false, erro: 'Nome de conta inválido.' };
    const h = Math.floor(Number(hora));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dia || '')) || !(h >= 0 && h <= 23)) return { ok: false, erro: 'Escolha o dia e a hora do começo.' };
    const n = Math.min(PACOTE_MAX_HORAS_DIA, Math.max(1, Math.floor(Number(horasDia)) || 1));
    const d = Math.min(PACOTE_MAX_DIAS, Math.max(1, Math.floor(Number(dias)) || 1));
    const inicio = inicioDaHora(String(dia), h);
    if (inicio + HORA <= agora) return { ok: false, erro: 'Esse horário já passou: comece numa hora que ainda não acabou.' };
    if (inicio > agora + DIAS_A_FRENTE * 86400_000) return { ok: false, erro: `O pacote começa em até ${DIAS_A_FRENTE} dias.` };
    if (!previa) {
      const c = await banco.lerConta(nome).catch(() => null);
      if (!c) return { ok: false, erro: `Não existe a conta "${nome}". Ela precisa entrar uma vez (no /jogar basta o nome).` };
    }
    const m = maquinaDe(maquina);
    let jogo = null;
    if (m === 'pc' && jogoId) {
      jogo = (await jogosDaSala(sala).catch(() => [])).find((j) => j.id === String(jogoId)) || null;
      if (!jogo) return { ok: false, erro: 'Esse jogo não está na lista do PC da casa.' };
    }
    const horasDoDia = (base) => Array.from({ length: n }, (_, j) => base + j * HORA);
    if (cliente) {
      if (n * d < PACOTE_MIN_HORAS) return { ok: false, erro: `O combo é de no mínimo ${PACOTE_MIN_HORAS} horas (${n} h por dia × ${d} dia${d > 1 ? 's' : ''} = ${n * d} h). Para menos, alugue as horas avulsas.` };
      const fora = horasDoDia(inicio).find((s) => horaDe(s) < cfg.abre || horaDe(s) >= cfg.fecha);
      if (fora !== undefined) return { ok: false, erro: `A sala aluga das ${cfg.abre}h às ${cfg.fecha}h: ${n} hora${n > 1 ? 's' : ''} a partir das ${h}h passa do horário.` };
    }
    // o checkout que a própria pessoa abandonou (cliente) não conta como tomado: é fechado abaixo
    const livre = (s) => {
      const r = daHora(sala, m, s, agora);
      return !r || (cliente && nome && r.conta === nome && r.status === 'pendente');
    };
    const planejar = () => {
      const ok = [];
      const pulados = [];
      for (let i = 0; ok.length < d && i < d + PACOTE_BUSCA_DIAS; i++) {
        const base = inicio + i * 86400_000;
        (horasDoDia(base).every(livre) ? ok : pulados).push(base);
      }
      return { ok, pulados };
    };
    let plano = planejar();
    const dm = (ms) => diaDe(ms).split('-').reverse().slice(0, 2).join('/');
    if (plano.ok.length < d) return { ok: false, erro: `Não há ${d} dias com ${n} h livres a partir das ${h}h nas próximas semanas: escolha outra hora ou menos horas por dia.` };
    let slots = plano.ok.flatMap(horasDoDia);
    let p = null;
    try {
      p = CHAVE ? await lerPreco(PRODUTO) : null;
    } catch (err) {
      console.warn('[lan] pacote: preço', err.message);
      if (!previa) return { ok: false, erro: 'Não deu para ler o preço da hora na Stripe agora. Tente de novo.' };
    }
    if (previa) {
      const un = p ? Math.round(p.valor * (1 - PACOTE_DESCONTO)) : null;
      return { ok: true, previa: true, horas: slots.length, inicio: slots[0], fim: slots.at(-1) + HORA, primeiro: diaDe(plano.ok[0]), ultimo: diaDe(plano.ok.at(-1)), pulados: plano.pulados.map(diaDe), valor: p && un * slots.length, cheio: p && p.valor * slots.length, unidade: un, moeda: p?.moeda || null };
    }
    if (cliente) {
      if (slots.includes(Math.floor(agora / HORA) * HORA)) {
        const primeiro = filaBloqueia?.(sala, m, nome);
        if (primeiro) return { ok: false, erro: `${primeiro} é o 1º da fila do ${MAQUINAS[m]} e tem a preferência agora. Comece o pacote numa hora mais à frente.` };
      }
      // checkout dela de antes (voltou sem pagar) com alguma dessas horas: fecha e solta (o Pix gerado não)
      const minhas = slots.map((s) => daHora(sala, m, s, agora)).filter((r) => r && r.conta === nome && r.status === 'pendente');
      for (const sessao of new Set(minhas.map((r) => r.sessao).filter(Boolean))) {
        const pix = await pixAberto(sessao).catch(() => null);
        if (pix) return { ok: false, erro: `Você já gerou um Pix para uma dessas horas. Pague por ele no app do banco ou espere ele vencer (uns ${Math.max(1, Math.ceil((pix.ate - Date.now()) / 60_000))} min).` };
        try {
          await stripe('POST', `checkout/sessions/${encodeURIComponent(sessao)}/expire`, {});
        } catch {
          const l = await conferirSessao(sessao).catch(() => null);
          if (!l || l.some((r) => r.status === 'pendente')) return { ok: false, erro: 'O pagamento anterior dessas horas ainda está aberto. Tente de novo em 1 minuto.' };
        }
        await mudarStatus([...reservas.values()].filter((r) => r.sessao === sessao && r.status === 'pendente'), 'cancelada');
        linksPacote.delete(sessao);
      }
      // alguém pegou uma hora enquanto isso: planeja de novo
      plano = planejar();
      if (plano.ok.length < d) return { ok: false, erro: 'Uma das horas acabou de ser reservada. Tente de novo.' };
      slots = plano.ok.flatMap(horasDoDia);
    }
    if (!p) return { ok: false, erro: 'Não deu para ler o preço da hora na Stripe agora. Tente de novo.' };
    const unidade = Math.round(p.valor * (1 - PACOTE_DESCONTO));
    const nomeJogo = jogo?.nome || (m === 'ps5' ? JOGO_PS5 : null);
    const id = crypto.randomBytes(8).toString('hex');
    const espera = cliente ? ESPERA_CHECKOUT : PACOTE_ESPERA;
    const lista = slots.map((s) => ({
      id: crypto.randomBytes(12).toString('hex'), sala, maquina: m, conta: nome, inicio: s, status: 'pendente', sessao: null, expira: agora + espera, criada: agora,
      jogo: jogo?.id || null, jogoNome: nomeJogo, dublagem: m === 'ps5' && dublagem === false ? 0 : null, pacote: id,
    }));
    for (const r of lista) reservas.set(r.id, r);
    const fim = slots.at(-1) + HORA;
    const quando = `${n} h por dia, das ${h}h às ${(h + n) % 24}h, de ${dm(plano.ok[0])} a ${dm(plano.ok.at(-1))}${plano.pulados.length ? ` (sem ${plano.pulados.map(dm).join(', ')})` : ''}`;
    const pct = Math.round(PACOTE_DESCONTO * 100);
    const volta = `${origem}/lan?sala=${encodeURIComponent(sala)}`;
    const corpo = {
      mode: 'payment',
      'line_items[0][price_data][currency]': p.moeda,
      'line_items[0][price_data][unit_amount]': String(unidade),
      'line_items[0][price_data][product_data][name]': `${m === 'ps5' ? `Combo para zerar o ${JOGO_PS5} (PS5)` : `Combo ${MAQUINAS[m]}${jogo ? ` (${jogo.nome})` : ''}`}: ${slots.length} horas com ${pct}% de desconto`.slice(0, 250),
      'line_items[0][price_data][product_data][description]': quando.slice(0, 250),
      'line_items[0][quantity]': String(slots.length),
      success_url: `${volta}&pago={CHECKOUT_SESSION_ID}`,
      cancel_url: `${volta}&cancelado=1`,
      expires_at: String(Math.floor((agora + espera) / 1000)),
      'payment_method_options[pix][expires_after_seconds]': String(PIX_MS / 1000),
      client_reference_id: nome,
      'metadata[sala]': sala,
      'metadata[maquina]': MAQUINAS[m],
      'metadata[conta]': nome,
      'metadata[pacote]': `${slots.length} h (${quando}), ${pct}% de desconto`.slice(0, 450),
      ...(nomeJogo ? { 'metadata[jogo]': nomeJogo } : {}),
      ...(m === 'ps5' && cliente ? { 'metadata[dublagem]': dublagem === false ? 'não' : 'sim' } : {}),
      'payment_intent_data[description]': `Combo ${MAQUINAS[m]}${nomeJogo ? ` (${nomeJogo})` : ''} — sala ${sala} — ${nome} — ${quando}`.slice(0, 900),
    };
    let s;
    let parcelado = true;
    try {
      // parcelar no cartão (Brasil): a Stripe mostra as parcelas que o cartão aceita. Conta que não deixa: sem parcelar
      try {
        s = await stripe('POST', 'checkout/sessions', { ...corpo, 'payment_method_options[card][installments][enabled]': 'true' });
      } catch (err) {
        if (!/install/i.test(err.message)) throw err;
        console.warn('[lan] pacote sem parcelar:', err.message);
        parcelado = false;
        s = await stripe('POST', 'checkout/sessions', corpo);
      }
    } catch (err) {
      for (const r of lista) reservas.delete(r.id);
      console.warn('[lan] pacote: checkout', err.message);
      return { ok: false, erro: 'Não deu para gerar o link de pagamento agora. Tente de novo.' };
    }
    for (const r of lista) {
      r.sessao = s.id;
      r.expira = s.expires_at * 1000;
      await guardar(r);
    }
    linksPacote.set(s.id, s.url);
    aoMudar?.(sala);
    console.log(`[lan] ${sala} ${MAQUINAS[m]} (${nome}): pacote de ${slots.length} h (${quando})${cliente ? ' montado por ela' : ''}, esperando o pagamento`);
    return { ok: true, id, url: s.url, ate: s.expires_at * 1000, conta: nome, maquina: MAQUINAS[m], jogoNome: nomeJogo, inicio: slots[0], fim, pulados: plano.pulados.map(diaDe), ultimoDia: plano.ok.at(-1), horas: slots.length, horasDia: n, dias: d, hora: h, valor: unidade * slots.length, cheio: p.valor * slots.length, unidade, moeda: p.moeda, desconto: PACOTE_DESCONTO, parcelado };
  }

  // o dono cancela um pacote que ainda espera o pagamento: fecha o link na Stripe e solta as horas
  async function cancelarPacote(sala, id) {
    const lista = [...reservas.values()].filter((r) => r.sala === sala && r.pacote === String(id || '') && r.status === 'pendente');
    if (!lista.length) return { ok: false, erro: 'Esse pacote já foi pago, cancelado ou não existe mais.' };
    for (const sessao of new Set(lista.map((r) => r.sessao).filter(Boolean))) {
      // Pix gerado: fechar o checkout cancelaria o Pix que a pessoa pode estar pagando (ver /lan/reservar)
      if (await pixAberto(sessao).catch(() => null)) return { ok: false, erro: 'A pessoa gerou um Pix desse pacote agora. Espere uns minutos (o Pix vence em 10 min) e tente de novo.' };
      try {
        await stripe('POST', `checkout/sessions/${encodeURIComponent(sessao)}/expire`, {});
      } catch {
        // não fechou: pode ter sido pago agora
        const l = await conferirSessao(sessao).catch(() => null);
        if (!l) return { ok: false, erro: 'Não deu para falar com a Stripe agora. Tente de novo em 1 minuto.' };
        if (l.some((r) => r.status === 'paga')) return { ok: false, erro: 'Esse pacote acabou de ser pago: as horas ficaram com a pessoa.' };
      }
      linksPacote.delete(sessao);
    }
    await mudarStatus(lista.filter((r) => r.status === 'pendente'), 'cancelada');
    return { ok: true, conta: lista[0].conta, maquina: MAQUINAS[maquinaDe(lista[0].maquina)] };
  }

  // o dono dá outro teste grátis a uma conta: some a marca da conta e as do IP e do aparelho de onde ela testou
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
  async function chegouNovo(sala, conta, marcas) {
    const nome = limparNome(conta);
    if (!nome) return [];
    const t = teste(sala, nome, marcas);
    if (t.fim || t.acabou) return [];
    const paradas = [...reservas.values()].filter((r) => r.status === 'aberta' && r.sala === sala && r.conta !== nome);
    if (!paradas.length) return [];
    for (const r of paradas) console.log(`[lan] ${sala} ${MAQUINAS[maquinaDe(r.maquina)]}: ${nome} chegou para testar, acaba o liberado de ${r.conta}`);
    await mudarStatus(paradas, 'usada');
    return paradas.map((r) => maquinaDe(r.maquina));
  }

  return { iniciar, rotas, conferirPendentes, contaDoToken, contaValida, jogadorAgora, liberar, comecarLiberadas, encerrar, chegouNovo, teste, comecarTeste, painel, cancelarEsperando, jaPagou, marcar, desmarcar, transferir, pacote, cancelarPacote, novoTeste, darHoras, saldoHoras, comprouCombo, pagosPorConta, esquecerCaixa, historico, TESTE_MS, MAQUINAS: Object.keys(MAQUINAS) };
};
