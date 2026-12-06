// Modo jogo do PC (/jogar): a sala principal sem o mundo 3D — só a tela do PC ou do PS5 e o mesmo modo jogo
// da sala (os mesmos módulos: controle.js, turbo.js, teclado-pad.js, gamepad-jogo.js, ps5-touchpad.js,
// jogo-opcoes.js, jogo-diag.js). Nasceu dos testes de 2026-11-23: no mesmo notebook, PS5 no Turbo, a página
// leve deu ~44 ms de imagem e a sala ~89 (decodificador a 13 ms por quadro e o liso no teto de 45 ms).
// A sala continua a principal; esta página não muda nada nela.
//
// O que é igual à sala: teclado e mouse (mouse preso, menu automático), controle de videogame, DualSense
// pelo WebHID (gatilhos, vibração, touchpad), modo carro, legenda, mapear teclas, a tecla nos avisos do jogo, modos de imagem,
// Turbo com as mesmas vidas e folgas, som, lan house (vez, contador, teste grátis, aluguel) e o relatório
// ("conta (jogar)" na lista do npm run relatorios). O que fica de fora: 3D, minijogos, webcams, chat, e
// compartilhar a própria tela.
//
// Diferença de propósito: abrir a página só assiste. Mouse e teclado só vão para o jogo com "Modo jogo" ou
// "Controlar" (na sala a pessoa abre a tela de propósito; aqui ela abre com a página).
//
// A receita é a da TV (tv.js), que o usuário achou melhor no PC (2026-11-23): a imagem medida empatava (~47
// ms), e o que sobrava de diferente o relatório não via —
//   - o controle pela Gamepad API, lido a cada 8 ms, com o botão saindo na hora. Pelo WebHID (a sala), o
//     giroscópio do DualSense muda sempre e ocupa o envio de 12 em 12 ms: o botão esperava a vez dele. O
//     DualSense direto (gatilhos, touchpad, giroscópio) fica nas Opções, desligado de fábrica;
//   - sem o realce de nitidez (um shader por quadro na placa integrada) e só H.264. O realce pode ser ligado nas
//     Opções, mas não no modo Turbo da TV (PRESET_TV), em que a página sempre abre;
//   - os canais do Turbo sem prazo de entrega (?canal=prazo volta ao da sala, para comparar).
//
// Quedas: a conexão com o servidor que pisca entra de novo sem recarregar (reentrar; só um deploy recarrega), e a
// tela do jogo que saiu e voltou põe a pessoa no jogo sozinha, ainda em tela cheia (tentarVoltar). Segurar
// Create + Options por 2 s sai do modo jogo, como na TV.
import { RTC } from './rtc.js';
import { precisaOferecer, oferecerAluguel } from './oferta-aluguel.js';
import { Controle } from './controle.js';
import { marcaAparelho } from './marca-aparelho.js';
import { origemIg } from './origem-ig.js';
import { sairDoAppDeDentro } from './navegador-externo.js';
import { TurboRecebe, TTL_MS, vidaDoCanal, LISO_PCT, LISO_MAX } from './turbo.js';
import { TurboAuto, TurboVolta, foraDoModo } from './turbo-auto.js';
import { TesteJoga, MemoriaTeste, codecsDaqui } from './turbo-teste.js';
import { PainelTeste, textoDoResultado } from './turbo-teste-painel.js';
import { DiagJogo, olharImagem, esquecerImagem, aparelhoExtra, medirH265, h265DoAparelho } from './jogo-diag.js';
import { linhaDaCulpa } from './culpa.js';
import { opcoesJogo, LISO_MS, PRESETS, PRESET_TV, PRESET_INICIAL, ORDEM_AUTO, OPCOES_DO_PRESET, autoMostra, htmlPresets, marcarPresets, alturaDoMenu } from './jogo-opcoes.js';
import { LAYOUTS, layoutDoTitulo, ToqueJogo } from './toque-jogo.js';
import { ControleFisico } from './gamepad-jogo.js';
import { PadVirtual } from './pad-virtual.js';
import { TecladoPad } from './teclado-pad.js';
import { MapaTeclasPainel, mapaTeclas, textoModoCarro, visiveis, nomeEntrada } from './mapa-teclas.js';
import { AvisosBotoes } from './avisos-botoes-tela.js';
import { Ps5Touchpad, temTouchpadHid } from './ps5-touchpad.js';
import { AvisoDoSite } from './aviso-site.js';
import { isTouch } from './touch.js';
import { AvisoDadosMoveis, nosDadosMoveis, tipoDeRede } from './aviso-dados-moveis.js';
sairDoAppDeDentro(); // aberto dentro do Instagram/Facebook: oferece o Chrome/Safari antes de tudo

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const params = new URLSearchParams(location.search);
const SALA = 'principal';
const LAN_CHAVE = 'sala3d-lan';
const PASSES_CHAVE = 'sala3d-passes';
const AJUSTES_CHAVE = 'sala3d-jogar';
const VOLTAR_CHAVE = 'sala3d-jogar-voltar';
const VOLTAR_MS = 3 * 60_000;
const QUEDA_MS = 90_000; // a tela do jogo caiu: por este tempo a tela cheia espera por ela
const SAIR_SEGURANDO_MS = 2000; // Create + Options seguidos por isto: sai do modo jogo
const CANAL_CONFIAVEL = params.get('canal') !== 'prazo';
const NOME_MAQ = { pc: 'PC', ps5: 'PS5' };
// os minutos do teste grátis que o dono escolheu (modal da lan house na sala; os 2 de sempre sem o campo)
const minTeste = () => st.lan?.testeMin ?? 2;

const lerJSON = (k, padrao) => {
  try { return JSON.parse(localStorage.getItem(k) || 'null') ?? padrao; } catch { return padrao; }
};
const gravarJSON = (k, v) => {
  try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sem armazenamento */ }
};
const limitar = (v, a, b) => Math.min(b, Math.max(a, Number(v) || 0));
let conta = lerJSON(LAN_CHAVE, null); // { nome, token }: o mesmo da sala e da /lan
let passe = lerJSON(PASSES_CHAVE, {})[SALA] || null;
// nitidez e dualsense são daqui (as opções da sala, guardadas no mesmo navegador, não mudam)
const ajustes = { jogo: 100, voz: 100, nitidez: false, tratamento: false, dualsense: false, ...lerJSON(AJUSTES_CHAVE, {}) };
const ENVIO_PAD_MS = 8;

const st = {
  selfId: null,
  users: new Map(), // id -> { id, name, shares: Map(key -> share), streams: Map(id -> MediaStream), cam, audioEl }
  main: null,
  lan: null,
  alvo: null, // { u, sh }: a tela mostrada (e em que se joga)
  escolhida: null, // a tela escolhida à mão (chave)
  controlando: false, // "Controlar" ligado: mouse e teclado vão à tela mesmo fora do modo jogo
  entrou: false,
  visita: false, // na sala como "Visitante", antes do login (visitar)
  versao: null, // a do servidor na primeira entrada
  semVoz: false, // escritório com salas à prova de som: aqui não há posição, então ninguém é ouvido
  interesse: new Map(),
};
let socket = null;
let rtc = null;
// Smart TV (o mesmo padrão do UA_TV do server.js, que manda a TV da página inicial para o /tv)
const EH_TV = /smart[-_ ]?tv|android[^)]*\btv\b|tizen|web0s|webos|netcast|hbbtv|bravia|googletv|google tv|android tv|androidtv|\baft[a-z]{1,4}\b|crkey|chromecast|roku|vidaa|hisense|philipstv|nettv|tv bro|large screen|\bdtv\b|; ?tv[;)]|appletv|viera|aquos|opera tv|tvos/i.test(navigator.userAgent || '');
// Mali, Adreno, PowerVR, Xclipse (Samsung), Immortalis, Maleoon (Huawei); e PC sem driver de vídeo (Basic Render,
// SwiftShader, llvmpipe), onde o H.265 cai no processador
const PLACA_SEM_HEVC = /Mali|Adreno|PowerVR|Xclipse|Immortalis|Maleoon|Basic Render|SwiftShader|llvmpipe/i;
let fundo = null; // o teste da conexão em segundo plano (diagnosticarFundo): { quem, key, promessa, naEntrada, desde }
const video = $('#focus-video');
const sink = $('#media-sink');

// ------------------------------------------------------------------ avisos
function toast(text, kind = 'info', ms = 4200, color = null, acao = null) {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  const c = color || (kind === 'warn' ? 'var(--warn)' : kind === 'error' ? 'var(--danger)' : null);
  el.innerHTML = `<span class="tdot"${c ? ` style="--c:${c}"` : ''}></span><span></span>`;
  el.lastChild.textContent = text;
  const fechar = () => {
    if (el.classList.contains('out')) return;
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  };
  if (acao) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'secondary small';
    b.style.flex = 'none';
    b.textContent = acao.rotulo;
    b.addEventListener('click', () => { fechar(); acao.fazer(); });
    el.appendChild(b);
    el.style.pointerEvents = 'auto';
  }
  box.appendChild(el);
  while (box.children.length > 4) box.firstElementChild.remove();
  setTimeout(fechar, ms);
  return fechar;
}

// ------------------------------------------------------------------ entrar (conta e senha da sala)
const formEntrada = $('#entrada form');
function erroEntrada(txt) {
  $('#en-erro').hidden = !txt;
  $('#en-erro').textContent = txt || '';
}
// a imagem do PS5 atrás da entrada (a página da TV só com o vídeo): sai junto com a entrada, para não ficar
// recebendo imagem à toa
function fundoDaEntrada(ligar) {
  const f = $('#entrada-fundo');
  // com o teste da conexão rodando por trás, a imagem do fundo fica de fora: ela disputaria a mesma internet
  const url = ligar && !fundo ? '/tv?fundo=1' : 'about:blank';
  if ((f.getAttribute('src') || 'about:blank') !== url) f.src = url;
  f.hidden = !ligar;
  $('#en-aovivo').hidden = url === 'about:blank';
}
function fecharEntrada() {
  $('#entrada').hidden = true;
  fundoDaEntrada(false);
  clearInterval(vitrineTimer);
  vitrineTimer = null;
}

// ------------------------------------------------------------------ a vitrine da entrada (pedido de 2026-12-03)
// Quem chega do anúncio via só "Jogar / Digite o seu nome". Agora a entrada diz o jogo, o teste grátis, o preço depois
// dele, se o PS5 está livre e quantos jogaram hoje (/lan/vitrine), a cada 30 s enquanto ela está aberta.
let vitrineTimer = null;
let vitrineDados = null; // o último /lan/vitrine (o preço do botão grande "Alugar e jogar agora")
const reais = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
async function mostrarVitrine() {
  let v;
  try { v = await fetch(`/lan/vitrine?sala=${encodeURIComponent(SALA)}`).then((r) => r.json()); } catch { return; }
  if (!v?.ok || !v.ligada) return;
  vitrineDados = v;
  if (v.jogoPs5) $('#en-jogo').textContent = v.jogoPs5;
  $('#en-teste').textContent = v.testeMin ? `${v.testeMin} min grátis` : 'Assista ao vivo';
  const preco = $('#en-preco');
  preco.hidden = !v.precoAgora;
  if (v.precoAgora) {
    preco.innerHTML = v.promo && v.testeMin
      ? `Gostou? Logo depois do teste, a 1ª hora sai por <b>${reais(v.promo)}</b>`
      : `A hora sai por <b>${reais((v.precoHora || v.precoAgora).valor)}</b>, no Pix ou no cartão`;
  }
  const ps5 = v.maquinas?.ps5;
  const status = $('#en-status');
  const hoje = v.jogaramHoje >= 3 ? ` · ${v.jogaramHoje} pessoas jogaram hoje` : '';
  status.hidden = !ps5;
  if (ps5) {
    const ate = ps5.ate ? new Date(ps5.ate).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }) : null;
    status.textContent = ps5.ocupada
      ? `● PS5 em uso${ate ? ` até ${ate}` : ''}: entre, assista ao vivo e pegue a fila${hoje}`
      : `● PS5 livre agora: dá para testar já${hoje}`;
    status.className = `en-status ${ps5.ocupada ? 'ocupado' : 'livre'}`;
  }
  if (!$('#en-nome-l').hidden) $('#en-entrar').textContent = v.testeMin && !ps5?.ocupada ? 'Entrar e testar grátis' : 'Entrar';
}

// ------------------------------------------------------------------ o funil (lanhouse.js /lan/funil)
// cada passo uma vez por aparelho e por dia (o servidor ignora o repetido); aqui só não manda duas vezes por página
const funilFeito = new Set();
function funil(etapa) {
  if (funilFeito.has(etapa)) return;
  funilFeito.add(etapa);
  const marca = marcaAparelho()?.ap || null;
  if (!marca) return;
  fetch('/lan/funil', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sala: SALA, etapa, marca, token: conta?.token || null }), keepalive: true }).catch(() => {});
}
// o WhatsApp que a pessoa deixou (na entrada ou no cartão da vez): não pergunta de novo neste navegador
const WHATS_CHAVE = 'sala3d-jogar-whats';
const temWhats = () => { try { return !!localStorage.getItem(WHATS_CHAVE); } catch { return false; } };
const numeroWhats = (txt) => {
  let n = String(txt || '').replace(/\D/g, '');
  if (n.length >= 12 && n.startsWith('55')) n = n.slice(2);
  return /^[1-9]\d{9,10}$/.test(n) ? n : null;
};
async function guardarWhats(numero) {
  if (!conta?.token) return false;
  const r = await post('/lan/whatsapp', { token: conta.token, numero }).catch(() => null);
  if (!r?.ok) return false;
  try { localStorage.setItem(WHATS_CHAVE, '1'); } catch { /* sem armazenamento */ }
  return true;
}
function pedirEntrada({ conta: pedeConta = false, sala = false, erro = '' }) {
  $('#entrada').hidden = false;
  fundoDaEntrada(true);
  $('#en-nome-l').hidden = !pedeConta;
  $('#en-whats-l').hidden = !pedeConta || temWhats();
  $('#en-entrar').textContent = pedeConta ? 'Entrar e testar grátis' : 'Entrar';
  if (!vitrineTimer) {
    mostrarVitrine();
    vitrineTimer = setInterval(mostrarVitrine, 30_000);
  }
  // a senha só aparece quando o nome digitado é de uma conta que tem senha (o servidor responde precisaSenha)
  $('#en-senha-l').hidden = true;
  $('#en-sala-l').hidden = !sala;
  $('#en-texto').textContent = pedeConta
    ? 'Digite um nome para começar. Sem senha e sem cadastro.'
    : 'A sala principal tem senha. Peça a quem te convidou.';
  erroEntrada(erro);
  const campo = formEntrada.elements[pedeConta ? 'nome' : 'sala'];
  campo.focus();
}
async function post(url, corpo) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  return r.json();
}
// true: pode entrar; false: o formulário ficou aberto pedindo o que falta
async function liberarSala(senha) {
  let r;
  try { r = await post('/sala-acesso', { sala: SALA, senha: senha || undefined, passe }); } catch { return true; } // o join confere de novo
  passe = r.ok ? r.passe || null : null;
  guardarPasse();
  if (r.ok) return true;
  pedirEntrada({ conta: !conta, sala: true, erro: r.erro || '' });
  return false;
}
function guardarPasse() {
  const passes = lerJSON(PASSES_CHAVE, {});
  if (passe) passes[SALA] = passe;
  else delete passes[SALA];
  gravarJSON(PASSES_CHAVE, passes);
}
// trocou o nome: a senha era de outro nome, some de novo
formEntrada.elements.nome.addEventListener('input', () => {
  if ($('#en-senha-l').hidden) return;
  $('#en-senha-l').hidden = true;
  formEntrada.elements.senha.value = '';
  erroEntrada('');
});
formEntrada.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = formEntrada.elements;
  const botao = formEntrada.querySelector('button');
  botao.disabled = true;
  erroEntrada('');
  try {
    if (!conta) {
      const nome = f.nome.value.trim().replace(/\s+/g, ' ');
      if (!nome) return erroEntrada('Digite o seu nome.');
      if (f.whats.value.trim() && !numeroWhats(f.whats.value)) return erroEntrada('O WhatsApp precisa do DDD e do número, por exemplo 62 91234-5678. Ou deixe em branco.');
      let r;
      try { r = await post('/lan/conta', { nome, senha: f.senha.value || undefined }); } catch { r = { ok: false, erro: 'Sem conexão. Tente de novo.' }; }
      if (!r.ok) {
        if (r.precisaSenha) {
          const mostrou = $('#en-senha-l').hidden;
          $('#en-senha-l').hidden = false;
          f.senha.focus();
          return erroEntrada(mostrou ? 'Esse nome tem senha. Digite a senha dele.' : r.erro || 'Senha errada.');
        }
        return erroEntrada(r.erro || 'Não deu para entrar.');
      }
      conta = { nome, token: r.token };
      gravarJSON(LAN_CHAVE, conta);
      f.senha.value = '';
      funil('entrou');
      const zap = numeroWhats(f.whats.value);
      if (zap) guardarWhats(zap);
    }
    if (!(await liberarSala(f.sala.value))) return;
    fecharEntrada();
    // já na sala como "Visitante": vira a conta ali mesmo; com o join dele ainda a caminho, a resposta dele faz isso
    if (st.visita) { if (st.entrou) virarConta(); } else if (!rtc) conectar();
    else if (socket?.connected && !st.entrou) entrar();
  } finally {
    botao.disabled = false;
  }
});

async function iniciar() {
  funil('abriu');
  mostrarVitrine();
  setInterval(() => { if ($('#entrada').hidden) mostrarVitrine(); }, 5 * 60_000);
  if (!conta?.token) {
    conta = null;
    pedirEntrada({ conta: true });
    return visitar();
  }
  preparar();
  if (await liberarSala()) conectar();
}

// Enquanto a pessoa digita o nome, a página já entra na sala como "Visitante" (sem jogar nada) para o teste da
// conexão com o PC do jogo rodar nesse tempo (diagnosticarFundo). Sala com senha e sem o passe: espera o login.
async function visitar() {
  preparar();
  let r;
  try { r = await post('/sala-acesso', { sala: SALA, passe }); } catch { return; }
  if (!r?.ok || conta || rtc) return;
  passe = r.passe || passe;
  st.visita = true;
  conectar();
}
// fez o login com a página já na sala como "Visitante": vira a conta sem refazer as conexões (o teste continua)
function virarConta() {
  socket.emit('lan-entrar', { token: conta.token, nome: conta.nome }, (r) => {
    if (r?.ok && r.nome) {
      st.visita = false;
      diagJogo.marcar('entrou na conta sem reconectar', { testando: !!fundo });
      aplicarLan(r.lan);
      return;
    }
    // servidor antigo ou recusou: entra de novo, do jeito de sempre
    st.visita = false;
    socket.disconnect();
    socket.connect();
  });
}

// O /config e a conexão com o servidor já vão saindo enquanto a entrada é conferida (duas idas e voltas a menos)
const pegarConfig = () => fetch('/config').then((r) => r.json());
let config = null;
function preparar() {
  config ||= pegarConfig().catch(() => null);
  socket ||= window.io({ transports: ['websocket', 'polling'], tryAllTransports: true, reconnectionDelay: 1500, reconnectionDelayMax: 10000 });
}

// ?sincronia=1: a imagem volta a esperar o som e o som e o liso do Turbo voltam a ser os da sala (para comparar)
const SINCRONIA = new URLSearchParams(location.search).get('sincronia') === '1';
let conectando = false;
async function conectar() {
  if (conectando) return;
  conectando = true;
  preparar();
  const ice = (await config)?.iceServers;
  rtc = new RTC(socket, {
    iceServers: Array.isArray(ice) && ice.length ? ice : [{ urls: 'stun:stun.l.google.com:19302' }],
    onTrack: receberTrilha,
    onFalha: (id, temTurn) => {
      const u = st.users.get(id);
      if (!u || u.avisoFalha || id !== st.alvo?.u.id) return;
      u.avisoFalha = true;
      toast(temTurn ? `Não deu para conectar com ${u.name}. Recarregue a página.` : `Não deu para conectar com ${u.name}: as redes bloqueiam a conexão direta.`, 'error', 12000);
    },
  });
  rtc.semSincronia = !SINCRONIA; // a imagem não espera o som (rtc.somSolto)
  // Smart TV no /jogar: só H.264, como no /tv (2026-12-04, Samsung/Tizen: o vídeo normal veio em H.265, ela não
  // decodificou e levou 6 s até o PC voltar ao H.264). O mesmo padrão do UA_TV do server.js.
  rtc.semHevc = EH_TV;
  semHevcPelaPlaca(); // placa de celular ou sem placa: também só H.264 (ver lerPlaca)
  rtc.onControle = receberDireto;
  rtc.onMicCaiu = () => {
    mic.ligado = false;
    mic.pronto = false;
    socket.emit('mic', false);
    mostrarMic();
    toast('O microfone foi desligado pelo sistema. Clique em Microfone para ligar de novo.', 'warn', 6000);
  };
  const renovar = () => pegarConfig().then((c) => rtc.trocarIce(c.iceServers)).catch(() => {});
  setInterval(renovar, 6 * 3600_000);
  if (!rtc.temTurn) {
    const semTurn = setInterval(() => { if (rtc.temTurn) clearInterval(semTurn); else renovar(); }, 10_000);
  }
  ligarSocket();
}

function entrar() {
  const visita = !!st.visita && !conta;
  st.visita = visita;
  socket.emit('join', {
    room: SALA, name: visita ? 'Visitante' : conta?.nome, color: '#6ee7c8', mic: false, passe, lan: conta?.token || null, proto: 2,
    marca: marcaAparelho(), // o teste grátis é um por aparelho também (marca-aparelho.js)
    ig: origemIg(), // o nome do Instagram do link da campanha (?ig=…)
    ...(visita ? { visita: true } : {}),
  }, (data) => {
    // o "Visitante" recusado (servidor sem ele): espera o login, sem recarregar
    if (visita && !data?.selfId) {
      st.visita = false;
      if (conta) entrar(); // o login chegou enquanto isso
      return;
    }
    if (data?.erro === 'conta') {
      try { localStorage.removeItem(LAN_CHAVE); } catch { /* sem armazenamento */ }
      return location.reload();
    }
    if (data?.erro === 'senha') {
      passe = null;
      guardarPasse();
      return location.reload();
    }
    if (!data?.selfId) return;
    // o servidor mudou de versão enquanto a conexão estava fora (deploy): o código novo combina com ele
    if (st.versao && data.versao && data.versao !== st.versao) return location.reload();
    st.versao ??= data.versao || null;
    st.entrou = true;
    st.selfId = data.selfId;
    rtc.selfId = data.selfId;
    st.main = data.main;
    $('#reconnecting').hidden = true;
    if (data.passe) {
      passe = data.passe;
      guardarPasse();
    }
    aplicarSala(data.sala);
    for (const u of data.users) addUser(u);
    // as conexões antes do primeiro pedido de imagem (aplicarLan → atualizar): sem elas o pedido não sai
    for (const u of data.users) rtc.getPeer(u.id);
    aplicarLan(data.lan);
    entrarComoDono();
    mandarAparelho(true);
    if (mic.ligado) socket.emit('mic', true); // reconexão com o microfone aberto
    atualizar();
    if (visita) diagJogo.marcar('entrou como visitante (o login ainda na tela)');
    if (visita && conta) virarConta(); // fez o login enquanto o visitante entrava
  });
}

// O dono da sala joga sem aluguel (server.js podeJogarLan): com o passe de dono que a sala guardou neste
// aparelho (main.js, "sala3d-papeis"), o /jogar também entra como dono (pedido do usuário, 2026-12-04)
function entrarComoDono() {
  st.dono = false;
  let passe = null;
  try { passe = JSON.parse(localStorage.getItem('sala3d-papeis') || '{}')?.[SALA]?.dono || null; } catch { /* sem armazenamento */ }
  if (!passe || !socket) return;
  socket.emit('sala-entrar', { passe }, (r) => {
    st.dono = !!r?.ok;
    if (!st.dono) return;
    diagJogo.marcar('entrou como dono da sala (joga sem aluguel)');
    atualizar();
  });
}

// Reconexão: os ids mudaram e as conexões de vídeo eram com os antigos. Entra de novo sem recarregar a página: a
// tela cheia fica e, quando a tela do jogo voltar, a pessoa volta ao jogo (tentarVoltar).
function reentrar() {
  if (jogandoLa) caiuDoJogo();
  for (const u of st.users.values()) u.audioEl?.remove();
  for (const id of [...rtc.peers.keys()]) rtc.removePeer(id);
  st.users.clear();
  st.interesse.clear();
  semDono.clear();
  Object.assign(st, { entrou: false, selfId: null, main: null, controlando: false });
  atualizar();
  entrar();
}

function ligarSocket() {
  const aoConectar = () => {
    diagJogo.marcar('conectou ao servidor', { id: socket.id, transporte: socket.io?.engine?.transport?.name ?? null });
    if (st.entrou) reentrar();
    else entrar();
  };
  socket.on('connect', aoConectar);
  if (socket.connected) aoConectar(); // conectou enquanto a entrada era conferida
  socket.on('disconnect', (motivo) => {
    diagJogo.marcar('caiu a conexão com o servidor', { motivo: String(motivo || '') });
    lembrarJogo();
    if (st.entrou) $('#reconnecting').hidden = false;
  });
  socket.on('user-joined', (u) => {
    addUser(u);
    rtc.getPeer(u.id);
    atualizar();
  });
  socket.on('user-left', ({ id }) => {
    const u = st.users.get(id);
    u?.audioEl?.remove();
    st.users.delete(id);
    st.interesse.delete(id);
    rtc.removePeer(id);
    atualizar();
  });
  socket.on('user-update', (m) => {
    const u = st.users.get(m?.id);
    if (!u) return;
    if ('cam' in m) u.cam = m.cam;
    if (typeof m.name === 'string') u.name = m.name;
    if ('cam' in m) ouvirVoz(u);
  });
  socket.on('share-update', ({ id, key, streamId, gone, controle: pode, titulo, superficie }) => {
    const u = st.users.get(id);
    if (!u || typeof key !== 'string') return;
    if (gone || !pode) avisoSite.esquecer(key);
    if (gone) {
      const sh = u.shares.get(key);
      if (sh) u.streams.delete(sh.streamId);
      u.shares.delete(key);
    } else {
      const sh = u.shares.get(key) || { key };
      Object.assign(sh, { controle: !!pode, titulo: titulo ?? null, superficie: superficie ?? sh.superficie ?? null });
      if (streamId) sh.streamId = streamId;
      u.shares.set(key, sh);
      fisico.jogoDaTela(key, sh.titulo);
    }
    ouvirVoz(u);
    atualizar();
  });
  socket.on('main', ({ source }) => {
    st.main = source;
    atualizar();
  });
  socket.on('lan', aplicarLan);
  // um aviso da lan house só para esta pessoa: o save do GTA 6 salvo ou carregado, faltam 10 min (saves-lan.js)
  socket.on('lan-aviso', (m) => { if (m?.texto) toast(String(m.texto), m.tipo || 'info', 10000); });
  // chegou alguém novo: o liberado "até alguém novo" acabou e a pessoa nova testa
  socket.on('lan-novo', (m) => {
    const maqs = (m?.maquinas || []).map((x) => NOME_MAQ[x]).filter(Boolean).join(' e ');
    if (m?.id === st.selfId) toast(`Pode testar: ${maqs} livre para os seus ${minTeste()} min grátis.`, 'success', 8000);
    else if ((m?.maquinas || []).some((x) => lanEraAberta.has(x))) toast(`${m.nome} chegou para testar: o seu tempo liberado no ${maqs} acabou.`, 'warn', 10000);
  });
  // a fila da vez: chegou a minha vez (tenho 2 min para começar) ou ela passou
  socket.on('lan-fila-vez', ({ maquina: m, tipo } = {}) => {
    if (!NOME_MAQ[m]) return;
    if (tipo === 'passou') return void toast(`Sua vez na fila do ${NOME_MAQ[m]} passou (2 min sem começar). Entre na fila de novo para esperar outra vez.`, 'warn', 10000);
    const teste = !semTeste();
    toast(`Sua vez chegou: o ${NOME_MAQ[m]} é seu. Você tem 2 min para ${teste ? 'começar o teste grátis (é só entrar no Modo jogo) ou alugar' : 'alugar'}.`, 'success', 12000);
    try { navigator.vibrate?.([200, 100, 200]); } catch { /* sem vibrar */ }
    diagJogo.marcar('lan: chamado na fila', { maquina: m });
    if (!teste && $('#lan-modal').hidden) abrirAluguel({ maquina: m, agora: true });
  });
  socket.on('sala', aplicarSala);
  socket.on('passe', (p) => {
    passe = p;
    guardarPasse();
  });
  socket.on('controle-volta', receberVolta);
}

function aplicarSala(s) {
  st.semVoz = s?.modulo === 'escritorio' && s.departamentos?.length > 0 && s.privacidade !== false;
  if (st.semVoz && mic.ligado) alternarMic();
  $('#jg-mic').hidden = st.semVoz;
  $('#jg-vol-voz').parentElement.hidden = st.semVoz;
  volumes();
}

function addUser(u) {
  const antes = st.users.get(u.id);
  const streams = antes?.streams || semDono.get(u.id) || new Map();
  semDono.delete(u.id);
  const novo = { id: u.id, name: u.name, cam: u.cam || null, shares: new Map((u.shares || []).map((sh) => [sh.key, { ...sh }])), streams, audioEl: antes?.audioEl || null };
  st.users.set(u.id, novo);
  ouvirVoz(novo);
}

// ------------------------------------------------------------------ voltar ao jogo depois de uma queda
// (de quem é e qual máquina ficam guardados ao entrar: na queda, a tela já não está na lista)
function lembrarJogo() {
  if (!jogandoLa?.dono) return;
  try { sessionStorage.setItem(VOLTAR_CHAVE, JSON.stringify({ dono: jogandoLa.dono, maquina: jogandoLa.maquina, em: Date.now() })); } catch { /* sem armazenamento */ }
}
function esquecerJogo() {
  queda = null;
  try { sessionStorage.removeItem(VOLTAR_CHAVE); } catch { /* sem armazenamento */ }
}
function voltaAoJogo() {
  try {
    const v = JSON.parse(sessionStorage.getItem(VOLTAR_CHAVE) || 'null');
    return v && Date.now() - v.em < VOLTAR_MS ? v : null;
  } catch {
    return null;
  }
}
addEventListener('pagehide', lembrarJogo);

// A tela do jogo saiu do ar com a página aberta (o PS5 saiu e entrou, a conexão piscou): a tela cheia espera por ela
// e, voltando, o modo jogo liga sozinho. Só com a página na frente e no horário da pessoa. Esc desiste.
let queda = null; // { dono, maquina, em }
let caindo = false;
function caiuDoJogo() {
  lembrarJogo();
  queda = { dono: jogandoLa.dono, maquina: jogandoLa.maquina, em: Date.now() };
  caindo = true;
  try { controle.desligarJogo(); } finally { caindo = false; }
}
function desistirDeVoltar() {
  if (!queda) return;
  queda = null; // o botão "Voltar ao jogo" continua valendo (voltaAoJogo)
  jogoNoPc(false);
  atualizarBarra();
}
function tentarVoltar() {
  if (!queda || jogandoLa) return;
  if (Date.now() - queda.em > QUEDA_MS) return desistirDeVoltar();
  const a = st.alvo;
  if (!a || a.u.name !== queda.dono || maquinaDaTela(a.sh) !== queda.maquina || !jogavel() || !vivo(a.u.streams.get(a.sh.streamId))) return;
  if (document.hidden || !document.hasFocus() || !podeJogarLan(queda.maquina)) return;
  const fora = Math.round((Date.now() - queda.em) / 100) / 10;
  queda = null;
  entrarNoJogo(!!document.fullscreenElement);
  diagJogo.evento('a tela voltou: de volta ao jogo sozinho', { foraS: fora, telaCheia: !!document.fullscreenElement });
}
setInterval(tentarVoltar, 1000);

// A tela deste PC não apaga com o jogo ligado: um controle de videogame não conta como uso para o Windows
let trava = null;
let pedindoTrava = false;
async function acertarTrava() {
  if (!controle.jogo) {
    trava?.release().catch(() => {});
    trava = null;
    return;
  }
  if (trava || pedindoTrava || document.visibilityState !== 'visible' || !navigator.wakeLock) return;
  pedindoTrava = true;
  try {
    const l = await navigator.wakeLock.request('screen');
    l.addEventListener('release', () => { if (trava === l) trava = null; });
    if (controle.jogo) trava = l;
    else l.release().catch(() => {});
  } catch { /* sem trava */ } finally {
    pedindoTrava = false;
  }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') acertarTrava(); });

// ------------------------------------------------------------------ som e voz
const mic = { pronto: false, ligado: false };
// a voz é a trilha de quem não tem vídeo nela (a tela e a webcam têm) e que não é de uma tela
function ouvirVoz(u) {
  const daTela = new Set([...u.shares.values()].map((sh) => sh.streamId));
  let voz = null;
  for (const s of u.streams.values()) {
    if (daTela.has(s.id) || s.id === u.cam || s.getVideoTracks().length) continue;
    if (s.getAudioTracks().some((t) => t.readyState === 'live')) voz = s;
  }
  if (!voz) {
    if (u.audioEl) u.audioEl.srcObject = null;
    return;
  }
  if (!u.audioEl) {
    u.audioEl = document.createElement('audio');
    u.audioEl.autoplay = true;
    sink.appendChild(u.audioEl);
  }
  if (u.audioEl.srcObject !== voz) {
    u.audioEl.srcObject = voz;
    u.audioEl.play().catch(() => {}); // barrado sem gesto: o próximo clique ou tecla toca (tocarTudo)
  }
  volumes();
}
function volumes() {
  video.volume = ajustes.jogo / 100;
  if (travado.audio) travado.audio.volume = ajustes.jogo / 100;
  // o trilho colorido só até o volume; o resto fica branco (style da .jg-vol em jogar.html)
  $('#jg-vol-jogo').style.setProperty('--v', `${ajustes.jogo}%`);
  $('#jg-vol-voz').style.setProperty('--v', `${ajustes.voz}%`);
  for (const u of st.users.values()) {
    if (!u.audioEl) continue;
    u.audioEl.volume = ajustes.voz / 100;
    u.audioEl.muted = st.semVoz || ajustes.voz <= 0;
  }
}
// o navegador só deixa tocar com som depois de um gesto
function tocarTudo() {
  // (o Esc não conta como gesto: tirar o mudo com ele pausaria o vídeo)
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  if (video.muted && video.srcObject) {
    video.muted = false;
    video.play().catch((err) => {
      if (err?.name !== 'NotAllowedError') return;
      video.muted = true;
      video.play().catch(() => {});
    });
  }
  for (const u of st.users.values()) if (u.audioEl?.srcObject && u.audioEl.paused) u.audioEl.play().catch(() => {});
}
for (const ev of ['pointerdown', 'click', 'keydown']) document.addEventListener(ev, tocarTudo, { capture: true, passive: true });

// ------------------------------------------------------------------ ouvir com o celular travado
// Entrar, travar o celular e seguir ouvindo (o jogo e a dublagem): picotava (2026-11-27). Como na sala
// (main.js, "ouvir com o celular travado"):
// 1) um <audio> silencioso em loop com a Media Session: o Android trata a página como "tocando mídia"
//    (controle na tela de bloqueio) e não a congela; destravado no 1º toque, só toca com ela escondida;
// 2) o som da tela sai do <video> (que escondido fica sem quadro e o celular pode pausar) para um
//    <audio> só dele, e a imagem deixa de ser pedida (enviarInteresse) fora do jogo;
// 3) o som do turbo volta para o do WebRTC (turbo.js somEscondidoWebrtc).
const travado = { silencio: null, destravado: false, audio: null, src: null, mudoAntes: false, calado: false };
function audioDoSilencio() {
  if (travado.silencio) return travado.silencio;
  // 10 s de silêncio (WAV 8 kHz, 8 bits): menos de 5 s o Android não trata como mídia
  const n = 8000 * 10;
  const buf = new ArrayBuffer(44 + n);
  const d = new DataView(buf);
  const txt = (o, t) => [...t].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
  txt(0, 'RIFF'); d.setUint32(4, 36 + n, true); txt(8, 'WAVE'); txt(12, 'fmt ');
  d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
  d.setUint32(24, 8000, true); d.setUint32(28, 8000, true); d.setUint16(32, 1, true); d.setUint16(34, 8, true);
  txt(36, 'data'); d.setUint32(40, n, true);
  new Uint8Array(buf, 44).fill(128);
  const a = document.createElement('audio');
  a.loop = true;
  a.src = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  sink.appendChild(a);
  travado.silencio = a;
  return a;
}
// no toque: toca e pausa, para depois o play() em segundo plano não ser barrado (iPhone)
function destravarSilencio() {
  if (!isTouch || travado.destravado || !st.entrou) return;
  travado.destravado = true;
  const a = audioDoSilencio();
  a.play().then(() => { if (!document.hidden) a.pause(); }).catch(() => { travado.destravado = false; });
}
function calarTravado(calar) {
  travado.calado = calar;
  if (travado.audio) travado.audio.muted = calar;
  for (const u of st.users.values()) if (u.audioEl) u.audioEl.muted = calar || st.semVoz || ajustes.voz <= 0;
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = calar ? 'paused' : 'playing';
}
function somDaTelaNoAudio(ligar) {
  const antes = travado.audio;
  if (!ligar || !video.srcObject) {
    if (antes) {
      antes.pause();
      antes.srcObject = null;
      antes.remove();
      travado.audio = null;
      travado.src = null;
      if (ligar) return; // a tela saiu do ar com a página escondida: o <video> fica como está
      video.muted = travado.mudoAntes;
      if (video.srcObject) video.play().catch(() => {});
    }
    return;
  }
  const src = video.srcObject;
  if (antes && travado.src === src) {
    video.muted = true; // tocarTudo/mostrarVideo podem ter religado o som do vídeo
    return;
  }
  if (antes) {
    antes.srcObject = null;
    antes.remove();
  } else travado.mudoAntes = video.muted;
  const trilhas = src.getAudioTracks();
  if (!trilhas.length) {
    travado.audio = null;
    travado.src = null;
    return;
  }
  const a = document.createElement('audio');
  a.srcObject = new MediaStream(trilhas);
  a.volume = ajustes.jogo / 100;
  a.muted = travado.calado || travado.mudoAntes; // o vídeo estava mudo (som ainda barrado): continua
  sink.appendChild(a);
  a.play().catch(() => {});
  video.muted = true;
  travado.audio = a;
  travado.src = src;
}
function paginaEscondida() {
  if (!isTouch) return;
  enviarInteresse();
  if (document.hidden && st.entrou) {
    audioDoSilencio().play().catch(() => {});
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: 'Jogar',
          artist: 'Ouvindo o jogo',
          artwork: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
        });
        navigator.mediaSession.playbackState = travado.calado ? 'paused' : 'playing';
        // o pausar da tela de bloqueio cala o som (sem ele, o Chrome pausaria só o silêncio)
        navigator.mediaSession.setActionHandler('pause', () => calarTravado(true));
        navigator.mediaSession.setActionHandler('play', () => calarTravado(false));
      } catch { /* sem Media Session */ }
    }
    somDaTelaNoAudio(true);
  } else {
    travado.silencio?.pause();
    somDaTelaNoAudio(false);
    if (travado.calado) calarTravado(false);
    volumes();
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none';
  }
}
document.addEventListener('visibilitychange', paginaEscondida);
for (const ev of ['pointerdown', 'touchend']) document.addEventListener(ev, destravarSilencio, { capture: true, passive: true });
// com a página escondida, a tela que trocou (ou voltou) também passa para o <audio>
setInterval(() => { if (isTouch && document.hidden && st.entrou) somDaTelaNoAudio(true); }, 2000);
for (const [id, k] of [['#jg-vol-jogo', 'jogo'], ['#jg-vol-voz', 'voz']]) {
  $(id).value = String(ajustes[k]);
  $(id).addEventListener('input', (e) => {
    ajustes[k] = limitar(e.target.value, 0, 100);
    gravarJSON(AJUSTES_CHAVE, ajustes);
    volumes();
  });
  $(id).addEventListener('change', (e) => e.target.blur());
}
async function alternarMic() {
  if (!rtc || !st.entrou) return;
  if (!mic.pronto) {
    if (!mic.ligado) {
      try {
        await rtc.startMic(null);
        mic.pronto = true;
      } catch {
        return void toast('Microfone bloqueado ou indisponível. Libere no cadeado do endereço e tente de novo.', 'warn', 7000);
      }
    }
  }
  mic.ligado = !mic.ligado && !st.semVoz;
  rtc.setMicEnabled(mic.ligado);
  socket.emit('mic', mic.ligado);
  mostrarMic();
}
function mostrarMic() {
  // o ícone do microfone (cortado quando desligado) e o texto curto; o completo fica no title
  // só o ícone (pedido de 2026-11-27); o texto fica no title e no aria-label
  $('#jg-mic').innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>${mic.ligado ? '' : '<path d="M4 4l16 16"/>'}</svg>`;
  $('#jg-mic').setAttribute('aria-label', mic.ligado ? 'Microfone ligado' : 'Microfone desligado');
  $('#jg-mic').title = mic.ligado ? 'Microfone ligado: clique para desligar' : 'Microfone desligado: clique para falar com a sala';
  $('#jg-mic').classList.toggle('on', mic.ligado);
  $('#jg-mic').setAttribute('aria-pressed', String(mic.ligado));
}
$('#jg-mic').addEventListener('click', (e) => {
  e.currentTarget.blur();
  alternarMic();
});
mostrarMic(); // o ícone desde o começo (o HTML vem vazio)

// ------------------------------------------------------------------ as telas
const acharTela = (key) => {
  const u = typeof key === 'string' ? st.users.get(key.split('~')[0]) : null;
  const sh = u?.shares.get(key);
  return sh ? { u, sh } : null;
};
const maquinaDaTela = (sh) => (sh?.superficie === 'ps5' || sh?.titulo === 'PS5' ? 'ps5' : 'pc');
const ehPs5 = (sh) => !!sh && (sh.superficie === 'ps5' || layoutDoTitulo(sh.titulo) === 'ps5');
const layoutDa = (sh) => (sh?.superficie === 'ps5' ? 'ps5' : layoutDoTitulo(sh?.titulo));
const telasNoAr = () => [...st.users.values()].flatMap((u) => [...u.shares.values()].map((sh) => ({ u, sh })));

// na minha vez, a máquina que aluguei; fora dela, a escolhida à mão, o telão, a primeira com controle
function escolherAlvo() {
  if (jogandoLa) return acharTela(jogandoLa.key);
  const telas = telasNoAr();
  const escolhida = telas.find((t) => t.sh.key === st.escolhida);
  if (escolhida) return escolhida;
  const volta = voltaAoJogo();
  const antes = volta && telas.find((t) => t.u.name === volta.dono && maquinaDaTela(t.sh) === volta.maquina);
  if (antes) return antes;
  for (const m of minhasMaquinas()) {
    const t = telas.find((x) => maquinaDaTela(x.sh) === m && x.sh.controle);
    if (t) return t;
  }
  return telas.find((t) => t.sh.key === st.main) || telas.find((t) => t.sh.controle) || telas[0] || null;
}

const semDono = new Map(); // id -> Map(stream.id -> stream): a imagem que chegou antes da pessoa
function receberTrilha(peerId, stream) {
  const u = st.users.get(peerId);
  if (!u) {
    if (!semDono.has(peerId)) semDono.set(peerId, new Map());
    semDono.get(peerId).set(stream.id, stream);
    return;
  }
  u.streams.set(stream.id, stream);
  ouvirVoz(u);
  mostrarVideo();
}

const vivo = (s) => s && s.getTracks().some((t) => t.readyState === 'live');
function mostrarVideo() {
  const a = st.alvo;
  const stream = a ? a.u.streams.get(a.sh.streamId) : null;
  const ok = vivo(stream);
  if (ok && video.srcObject !== stream) {
    video.srcObject = stream;
    video.play().catch(() => {
      video.muted = true;
      video.play().catch(() => {});
    });
    aplicarBuffer();
  } else if (!ok && video.srcObject) video.srcObject = null;
  $('#jg-vazio').hidden = ok;
  // nada no telão (nem PC nem PS5 na sala): o WhatsApp do dono em destaque, para alugar
  $('#jg-vazio-whats').hidden = ok || !st.entrou || !!a || !!queda;
  if (!ok) mostrarBarra();
  if (ok && st.entrou && !st.visita) funil('imagem');
  if (ok) return void tentarVoltar();
  $('#jg-vazio b').textContent = !st.entrou ? 'Conectando à sala…' : a ? 'Carregando a imagem…' : queda ? 'A tela do jogo saiu do ar' : 'Nada no telão agora';
  $('#jg-vazio span').textContent = !st.entrou ? 'Só um instante.'
    : a ? `${a.u.name} · ${a.sh.titulo || NOME_MAQ[maquinaDaTela(a.sh)]}`
      : queda ? 'Se ela voltar, você volta ao jogo sozinho. Esc desiste.' : 'Quando o PC ou o PS5 entrar na sala, a imagem aparece aqui.';
}

// a imagem que não sobe: pede de novo e depois refaz a conexão com quem compartilha
let esperandoDesde = 0;
let passoEspera = 0;
setInterval(() => {
  const a = st.alvo;
  // atrás do login a imagem nem é pedida, e o teste da conexão para a imagem de propósito: refazer derrubaria o teste
  if (!st.entrou || !a || !$('#entrada').hidden || testeJoga.testando || vivo(a.u.streams.get(a.sh.streamId))) {
    esperandoDesde = 0;
    passoEspera = 0;
    return;
  }
  esperandoDesde ||= Date.now();
  const s = (Date.now() - esperandoDesde) / 1000;
  if (passoEspera === 0 && s > 6) {
    passoEspera = 1;
    enviarInteresse(true);
  } else if (passoEspera === 1 && s > 14) {
    passoEspera = 2;
    rtc.refazer(a.u.id, 'a imagem do /jogar não chegou');
  }
}, 2000);

// só a tela mostrada vem no máximo; as outras telas e as webcams não vêm
function enviarInteresse(forcar = false) {
  if (!rtc || !st.selfId) return;
  for (const u of st.users.values()) {
    if ((!u.shares.size && !u.cam) || !rtc.peers.has(u.id)) continue;
    const mapa = {};
    // atrás do login a imagem nem aparece (o fundo é a página da TV): só depois dele
    // celular travado só ouvindo (fora do jogo): a imagem não vem, o som continua (ver "ouvir com o celular travado")
    const escondida = isTouch && document.hidden && !jogandoLa;
    for (const sh of u.shares.values()) mapa[sh.key] = sh.key === st.alvo?.sh.key && $('#entrada').hidden && !escondida ? 'max' : 'off';
    if (u.cam) mapa.cam = 'off';
    const json = JSON.stringify(mapa);
    if (!forcar && st.interesse.get(u.id) === json) continue;
    st.interesse.set(u.id, json);
    rtc.enviarInteresse(u.id, mapa);
  }
}
let ultimoCompleto = 0;
let interesseDesde = 0; // ao entrar, o canal ainda está abrindo e o 1º pedido se perde: repete mais nos 20 s
setInterval(() => {
  const agora = Date.now();
  if (!st.entrou) return void (interesseDesde = 0);
  interesseDesde ||= agora;
  const completo = agora - ultimoCompleto > (agora - interesseDesde < 20_000 ? 1500 : 8000);
  if (completo) ultimoCompleto = agora;
  enviarInteresse(completo);
}, 1000);

function atualizar() {
  const antes = st.alvo?.sh.key;
  // a tela em que se jogava saiu do ar ou perdeu o controle
  if (jogandoLa && !acharTela(jogandoLa.key)?.sh.controle) {
    caiuDoJogo();
    toast('A tela do jogo saiu do ar ou o controle foi travado. Se voltar, você volta ao jogo sozinho.', 'warn', 6000);
  }
  st.alvo = escolherAlvo();
  if (antes !== st.alvo?.sh.key) {
    st.controlando = false;
    controle.remover(video);
    enviarInteresse(true);
  }
  mostrarVideo();
  atualizarBarra();
  mostrarVezLan();
}

// ------------------------------------------------------------------ a barra
const podeControlar = () => !!st.alvo?.sh.controle;
const jogavel = () => podeControlar() && ['window', 'monitor', 'ps5'].includes(st.alvo.sh.superficie);
function atualizarBarra() {
  const a = st.alvo;
  // o nome da tela não aparece mais (pedido de 2026-11-27): fica o ponto ao vivo e a qualidade
  $('#focus-name').textContent = a ? '' : 'Sala 3D · Jogar';
  const telas = telasNoAr();
  const html = telas.length > 1 ? telas.map((t) => `<button type="button" class="secondary small" data-tela="${esc(t.sh.key)}" aria-pressed="${t.sh.key === a?.sh.key}">${esc(t.sh.titulo || NOME_MAQ[maquinaDaTela(t.sh)])} · ${esc(t.u.name)}</button>`).join('') : '';
  if ($('#jg-telas').innerHTML !== html) $('#jg-telas').innerHTML = html;
  const emJogo = !!controle.jogo;
  document.body.classList.toggle('jg-jogando', emJogo);
  // a superfície do controle só existe jogando ou com "Controlar" ligado
  if (!podeControlar()) st.controlando = false;
  if ((st.controlando || emJogo) && podeControlar()) {
    if (!controle.tem(video)) {
      controle.adicionar(video, a.sh.key);
      controle.focar(video);
    }
  } else if (controle.tem(video)) controle.remover(video);
  if (document.body.classList.toggle('jg-controlando', st.controlando && !emJogo) !== eraControlando || emJogo !== eraJogo) mostrarBarra();
  eraControlando = st.controlando && !emJogo;
  eraJogo = emJogo;
  const ver = !emJogo && soVerLan();
  const cb = $('#focus-ctrl');
  cb.hidden = true; // o "Controlar" saiu da barra (2026-11-27): o Modo jogo faz o mesmo
  cb.textContent = st.controlando ? 'Só assistir' : 'Controlar';
  cb.classList.toggle('on', st.controlando);
  const jb = $('#focus-jogo');
  jb.hidden = !jogavel();
  const cheia = !!document.fullscreenElement;
  jb.textContent = ver ? (cheia ? 'Sair da tela cheia' : 'Tela cheia') : emJogo ? 'Sair do jogo (F8)' : 'Modo jogo';
  jb.classList.toggle('on', emJogo || (ver && cheia));
  // fora do jogo, o botão grande e o cartão da vez já fazem isso: na barra ele só aparece jogando (o F8 continua)
  jb.classList.toggle('jg-dup', !emJogo);
  jb.title = ver ? `Agora é a vez de ${vezDeQuem()}: dá para assistir em tela cheia. F8 entra e sai.` : 'Mouse gira a câmera e WASD anda. F8 liga e desliga.';
  $('#focus-jogo-op-wrap').hidden = jb.hidden || ver;
  if (jb.hidden) $('#jogo-op-pop').hidden = true;
  $('#focus-engasgo').hidden = !emJogo;
  const grande = $('#jg-jogar');
  grande.hidden = jb.hidden || st.controlando || ver; // a vez de outra pessoa: o cartão da vez no lugar dele
  mostrarCardVez(!jb.hidden && !st.controlando && ver && !cheia);
  mostrarBotaoGrande();
  atualizarBotaoTouchpad();
}
// O botão grande no meio da imagem diz o que acontece ao tocar (pedido de 2026-12-03, a UX da tela do jogo): jogar
// grátis, a sua vez, continuar o teste ou alugar, com uma linha de apoio embaixo. "alugar" abre o aluguel no
// "Jogar agora" em vez de tentar o jogo (antes: o aviso "seu teste já foi usado" e o aluguel por trás).
function mostrarBotaoGrande() {
  const grande = $('#jg-jogar');
  const dica = $('#jg-jogar-dica');
  if (grande.hidden) return void (dica.hidden = true);
  const a = st.alvo;
  const m = a ? maquinaDaTela(a.sh) : null;
  const nome = a ? a.sh.titulo || NOME_MAQ[m] : '';
  const v = m ? st.lan?.[m] : null;
  let tit = `Jogar no ${nome}`;
  let sub = '';
  let acao = 'jogar';
  if (voltaAoJogo()) tit = 'Voltar ao jogo';
  else if (m && st.lan) {
    const fimTeste = v?.teste?.ids?.includes(st.selfId) ? v.teste.fim : st.lan.teste?.[st.selfId] || null;
    if (idsDaVez(m).includes(st.selfId)) {
      tit = `Jogar no ${nome}`;
      sub = v?.aberta ? 'Sua vez, até alguém novo chegar' : v?.fim ? `Sua vez: faltam ${falta(v.fim).texto}` : 'Sua vez';
    } else if (fimTeste && fimTeste > Date.now() + lanDif) {
      tit = 'Continuar o teste grátis';
      sub = `Faltam ${falta(fimTeste).texto}`;
    } else if (podeJogarLan(m)) {
      tit = minTeste() ? 'Jogar grátis' : `Jogar no ${nome}`;
      sub = minTeste() ? `${minTeste()} min de teste, sem cadastro` : '';
    } else if (lanLivre(m) && livreNaFila(m) && !testeDeOutro(m)) {
      // o preço da agenda (R$ 10, pedido de 2026-12-03): o toque abre o aluguel com a hora de agora já escolhida
      acao = 'alugar';
      tit = 'Alugar e jogar';
      const p = vitrineDados?.precoHora || vitrineDados?.precoAgora;
      sub = p ? `${reais(p.valor)} a hora, no Pix ou cartão` : 'No Pix ou cartão';
    }
  }
  grande.dataset.acao = acao;
  grande.classList.toggle('alugar', acao === 'alugar');
  $('#jj-tit').textContent = tit;
  $('#jj-sub').textContent = sub;
  $('#jj-sub').hidden = !sub;
  grande.setAttribute('aria-label', sub ? `${tit}. ${sub}` : tit);
  // no teclado, as teclas do controle a um clique (2026-12-03: o painel ficava escondido nas Opções)
  const teclas = acao !== 'alugar' && !$('#jogo-mapear').hidden;
  const txt = acao === 'alugar' ? 'O seu teste grátis já foi usado.' : 'Teclado e mouse ou controle. F8 sai do jogo.';
  if (dica.dataset.txt !== txt + teclas) {
    dica.dataset.txt = txt + teclas;
    dica.textContent = txt;
    if (teclas) dica.insertAdjacentHTML('beforeend', '<button type="button" data-ver-teclas>⌨ Ver as teclas</button>');
  }
  dica.hidden = false;
}
// Como no modo TV: a imagem ocupa a janela toda e a barra some com o mouse parado. Jogando (ou controlando em tela
// cheia) o mouse é do jogo: a barra só volta com ele encostado no topo da janela.
const BARRA_MS = 3500;
let eraControlando = false;
let eraJogo = false;
let barraTimer = 0;
const mouseEhDoJogo = () => !!controle.jogo || (st.controlando && !!document.fullscreenElement);
const barraPresa = () => !$('#jg-vazio').hidden || !$('#jogo-op-pop').hidden || !$('#lan-modal').hidden
  || (st.controlando && !controle.jogo && !document.fullscreenElement)
  || (!document.pointerLockElement && $('.focus-bar').matches(':hover, :has(:focus-visible)')); // com o mouse preso, o :hover fica no do clique
function mostrarBarra(ms = BARRA_MS) {
  document.body.classList.remove('jg-limpo');
  clearTimeout(barraTimer);
  barraTimer = setTimeout(esconderBarra, ms);
}
function esconderBarra() {
  clearTimeout(barraTimer);
  if (barraPresa()) barraTimer = setTimeout(esconderBarra, 1000);
  else document.body.classList.add('jg-limpo');
}
addEventListener('mousemove', (e) => {
  if (document.pointerLockElement) return;
  if (!mouseEhDoJogo()) return mostrarBarra();
  if (e.clientY <= 4) mostrarBarra();
  else if (e.clientY > 120 && !document.body.classList.contains('jg-limpo')) esconderBarra();
}, { capture: true, passive: true });
$('.focus-bar').addEventListener('focusin', () => mostrarBarra());
addEventListener('keydown', (e) => { if (e.code === 'Tab' && !controle.jogo && !st.controlando) mostrarBarra(); });
document.addEventListener('fullscreenchange', () => { atualizarBarra(); mostrarBarra(); }); // o "Tela cheia" de quem só assiste troca o texto
// no celular não há mouse: um toque fora do jogo traz a barra
addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse' && !controle.jogo) mostrarBarra(); }, { capture: true, passive: true });

$('#jg-telas').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tela]');
  if (!b || controle.jogo) return;
  st.escolhida = b.dataset.tela;
  esquecerJogo();
  atualizar();
});
$('#focus-ctrl').addEventListener('click', (e) => {
  e.currentTarget.blur();
  if (!st.controlando && !deixarJogar()) return;
  st.controlando = !st.controlando;
  atualizarBarra();
});
$('#focus-full').addEventListener('click', (e) => {
  e.currentTarget.blur();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else $('#focus').requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
});

// a chegada da imagem, ao lado do nome da tela
setInterval(async () => {
  const a = st.alvo;
  const trilha = video.srcObject?.getVideoTracks?.()[0];
  const r = a && trilha && rtc && !controle.jogo ? await rtc.recebendo(a.u.id, trilha.id).catch(() => null) : null;
  let texto = r ? `${r.altura}p · ${r.fps} qps` : '';
  if (r?.atraso != null) texto += ` · ~${r.atraso} ms`;
  // alguém joga nessa tela e eu só assisto: o 540p a 30 é só meu (ver envioPara no rtc.js)
  if (r && rtc.soAssisto(a.u.id, a.sh?.key)) texto += ' · só para assistir (quem joga recebe em Full HD)';
  if (r?.turn) texto += ` · via TURN${r.turn === 'udp' ? '' : ' (TCP)'}`;
  $('#focus-qualidade').textContent = texto;
  document.body.classList.toggle('jg-selo', !!opcoesJogo.get('selo'));
}, 1000);

// ------------------------------------------------------------------ lan house
let lanDif = 0;
let lanEraMinha = new Set();
let meuTesteLan = null;
let maqTesteLan = null; // a máquina em que eu testei
let pediuAluguelEm = 0;
let tirandoDoJogo = false;
const avisouFim = new Set();
// a voz do aviso de fim (ElevenLabs, public/audio/lan): faltam-10, faltam-5 e faltam-1
function vozFaltam(s) {
  const a = new Audio(`/audio/lan/faltam-${s / 60}.mp3`);
  a.volume = 0.9;
  a.play().catch(() => {});
}
let lanEraAberta = new Set(); // as minhas que eram "até alguém novo" (o fim delas avisa pelo 'lan-novo')
const idsDaVez = (m) => st.lan?.[m]?.ids || [];
const lanLivre = (m) => !st.lan?.[m]?.conta;
const semTeste = () => !!st.lan?.semTeste?.includes(st.selfId);
// ainda tem o teste grátis (a sala dá teste e esta pessoa não usou)
const temTesteGratis = () => !semTeste() && minTeste() > 0;
// A fila da vez (fila-lan.js no servidor): com gente na fila e a máquina livre, só joga quem o servidor pôs em
// livres (o 1º da fila, chamado). filaDe(m): { lista: [{ conta, ids }], chamada: { conta, ate }, livres }
const filaDe = (m) => st.lan?.fila?.[m] || null;
const livreNaFila = (m) => !filaDe(m)?.livres || filaDe(m).livres.includes(st.selfId);
const minhaPosFila = (m) => (filaDe(m)?.lista || []).findIndex((x) => x.ids.includes(st.selfId)); // -1: fora
// outra pessoa no teste grátis desta máquina: até acabar, a máquina é dela (server.js testeNaMaquina)
const testeDeOutro = (m) => { const t = st.lan?.[m]?.teste; return !!t && !t.ids?.includes(st.selfId); };
const podeJogarLan = (m) => !st.lan || st.dono || idsDaVez(m).includes(st.selfId) || (lanLivre(m) && !testeDeOutro(m) && !semTeste() && livreNaFila(m));
function minhasMaquinas() { return Object.keys(NOME_MAQ).filter((m) => idsDaVez(m).includes(st.selfId)); }
// A máquina está alugada para outra pessoa: quem não é da vez só assiste. O "Modo jogo" vira "Tela cheia": a
// imagem na tela toda, sem controle, sem tutorial e sem o teste da conexão (nada disso iria ao jogo). No
// "até alguém novo", quem ainda tem o teste grátis não entra aqui: em segundos a vez é dela (deixarJogar avisa).
function soVerLan(sh = st.alvo?.sh) {
  if (!st.lan || !sh || st.dono) return false;
  const m = maquinaDaTela(sh);
  const v = st.lan[m];
  if (idsDaVez(m).includes(st.selfId)) return false;
  if (!v?.conta) return testeDeOutro(m) || !livreNaFila(m); // no teste de outra pessoa, ou é a vez do 1º da fila
  return !v.aberta || semTeste();
}
// quem está com a máquina: a vez (aluguel, liberado) ou o teste grátis
const contaNaMaquina = (m) => st.lan?.[m]?.conta || st.lan?.[m]?.teste?.conta || null;
const vezDeQuem = () => (st.alvo ? contaNaMaquina(maquinaDaTela(st.alvo.sh)) || 'outra pessoa' : 'outra pessoa');
// Eu assistia a vez de outra pessoa e ela acabou com a máquina livre: sai da tela cheia e abre o aluguel no
// "Jogar agora" (começa no minuto seguinte). Com a página escondida, fica para quando voltar a ela.
let fimVezPendente = null;
async function acabouVezAssistindo(m, conta) {
  if (document.visibilityState !== 'visible') return void (fimVezPendente = { m, conta });
  fimVezPendente = null;
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  const nome = { pc: 'PC', ps5: 'PS5' }[m];
  const temTeste = !st.lan?.semTeste?.includes(st.selfId);
  // com fila, quem não é o 1º continua assistindo (o 1º recebe a chamada: 'lan-fila-vez')
  if (!livreNaFila(m)) {
    const pos = minhaPosFila(m);
    return void toast(`A vez de ${conta || 'quem jogava'} no ${nome} acabou. ${pos >= 0 ? `Você é o ${pos + 1}º da fila.` : `${filaDe(m).lista[0]?.conta || 'Outra pessoa'} é o próximo da fila.`}`, 'info', 8000);
  }
  if (minhaPosFila(m) === 0) return; // a chamada já avisa e abre o aluguel
  toast(`A vez de ${conta || 'quem jogava'} no ${nome} acabou: o ${nome} está livre.${temTeste ? ` Use seus ${minTeste()} min grátis ou alugue para jogar.` : ' Alugue para jogar agora.'}`, 'info', 10000);
  if (!st.lan || !lanLivre(m) || testeDeOutro(m) || !$('#lan-modal').hidden) return; // alguém pegou nesse meio-tempo, ou já está aberto
  abrirAluguel({ maquina: m, agora: true }); // o "Jogar agora" do aluguel: começa no minuto seguinte
}
document.addEventListener('visibilitychange', () => {
  const p = fimVezPendente;
  if (p && document.visibilityState === 'visible' && st.lan && lanLivre(p.m) && !testeDeOutro(p.m)) acabouVezAssistindo(p.m, p.conta);
});
// antes da 1ª tela cheia desta vez: a oferta do próximo horário livre (oferta-aluguel.js)
async function verOuAlugar() {
  const m = maquinaDaTela(st.alvo.sh);
  const v = st.lan?.[m];
  // no teste grátis de outra pessoa, a "vez" é a dela até o fim dos 2 min
  const vez = !v?.conta && v?.teste ? { conta: v.teste.conta, fim: v.teste.fim } : v;
  if (document.fullscreenElement || !precisaOferecer(m, vez)) return telaCheiaSoVer();
  const r = await oferecerAluguel({ sala: SALA, maquina: m, vez });
  diagJogo.marcar('lan: oferta de aluguel ao assistir', { maquina: m, escolheu: r?.alugar ? 'alugar' : r || 'fechou' });
  if (r === 'ver') telaCheiaSoVer();
  else if (r?.alugar) abrirAluguel({ maquina: m, ...r.alugar });
}
function telaCheiaSoVer() {
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
    if (isTouch) screen.orientation?.unlock?.();
    return;
  }
  $('#focus').requestFullscreen({ navigationUI: 'hide' })
    .then(() => (isTouch ? screen.orientation?.lock?.('landscape') : null))
    .catch(() => { /* iPhone: sem tela cheia de elemento; a página deitada já serve */ });
  diagJogo.marcar('lan: assistindo em tela cheia (a vez é de outra pessoa)', { vez: vezDeQuem() });
}
const hora = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
function falta(fim) {
  const s = Math.max(0, Math.round((fim - (Date.now() + lanDif)) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return { s, texto: h ? `${h}h${String(m).padStart(2, '0')}min` : `${m}:${String(s % 60).padStart(2, '0')}` };
}
// o pedaço da fila no texto da vez: " · você é o 2º da fila" ou " · 3 na fila"
function textoFila(m) {
  const f = filaDe(m);
  if (!f?.lista?.length) return '';
  const pos = minhaPosFila(m);
  if (pos === 0 && f.chamada?.conta === f.lista[0].conta && lanLivre(m)) {
    const c = falta(f.chamada.ate);
    return ` · sua vez na fila: comece em ${c.texto}`;
  }
  if (pos >= 0) return pos === 0 ? ' · você é o próximo' : ` · você é o ${pos + 1}º da fila`;
  return ` · ${f.lista.length} na fila`;
}
function textoVez(m) {
  const t = textoVez0(m);
  return { ...t, texto: t.texto + textoFila(m) };
}
function textoVez0(m) {
  const v = st.lan?.[m];
  if (!v?.conta) {
    // alguém no teste grátis desta máquina: quem é (eu ou outra pessoa)
    if (v?.teste) {
      const t = falta(v.teste.fim);
      if (v.teste.ids?.includes(st.selfId)) return { texto: `Teste grátis no ${NOME_MAQ[m]} · faltam ${t.texto}`, minha: true, acabando: t.s <= 30, s: t.s, teste: true };
      return { texto: `Teste - ${v.teste.conta} jogando no ${NOME_MAQ[m]} · faltam ${t.texto}` };
    }
    const fimTeste = !Object.keys(NOME_MAQ).some((k) => st.lan?.[k]?.teste) && st.lan?.teste?.[st.selfId];
    if (fimTeste) {
      const t = falta(fimTeste);
      return { texto: `Teste grátis no ${NOME_MAQ[m]} · faltam ${t.texto}`, minha: true, acabando: t.s <= 30, s: t.s, teste: true };
    }
    const f = filaDe(m);
    if (f?.livres && !f.livres.includes(st.selfId)) return { texto: `${NOME_MAQ[m]}: vez de ${f.chamada?.conta || f.lista[0]?.conta} (1º da fila)` };
    return { texto: semTeste() || !minTeste() ? `${NOME_MAQ[m]} livre agora` : `${NOME_MAQ[m]} livre · ${minTeste()} min grátis`, livre: true };
  }
  const minha = idsDaVez(m).includes(st.selfId);
  // liberado até alguém novo entrar: sem fim
  if (v.aberta) return { texto: `${minha ? 'Sua vez' : `Vez de ${v.conta}`} no ${NOME_MAQ[m]} · até alguém novo chegar`, minha };
  const f = falta(v.fim);
  if (v.preparando && v.inicio) {
    const c = falta(v.inicio);
    if (c.s > 0) return { texto: `${minha ? 'Sua vez' : `Vez de ${v.conta}`} no ${NOME_MAQ[m]} começa em ${c.texto} · preparando`, minha, s: f.s };
  }
  return { texto: `${minha ? 'Sua vez' : `Vez de ${v.conta}`} no ${NOME_MAQ[m]} · faltam ${f.texto}`, minha, acabando: f.s <= 300, s: f.s };
}
// O cartão da vez de outra pessoa (pedido de 2026-12-03): "Fulano está jogando · faltam x", a fila e os
// botões Entrar na fila, Reservar próximo horário e Ver em tela cheia, grandes no meio da imagem
function mostrarCardVez(ligar) {
  const card = $('#jg-vez-card');
  if (ligar === undefined) ligar = card.dataset.ligado === '1'; // o relógio de 1 s: mantém o que a barra decidiu
  card.dataset.ligado = ligar ? '1' : '';
  const sh = st.alvo?.sh;
  const m = ligar && st.lan && sh ? maquinaDaTela(sh) : null;
  card.hidden = !m;
  if (!m) return;
  const v = st.lan[m];
  const f = filaDe(m);
  let quem;
  let acao;
  let rot = 'Faltam';
  let tempo = '';
  if (v?.conta) {
    quem = v.conta;
    acao = `está jogando no ${NOME_MAQ[m]}`;
    if (v.aberta) { rot = 'Joga'; tempo = 'até alguém novo chegar'; }
    else if (v.preparando && v.inicio && falta(v.inicio).s > 0) { acao = `vai jogar no ${NOME_MAQ[m]}`; rot = 'Começa em'; tempo = falta(v.inicio).texto; }
    else tempo = falta(v.fim).texto;
  } else if (v?.teste) {
    quem = v.teste.conta;
    acao = `está no teste grátis do ${NOME_MAQ[m]}`;
    tempo = falta(v.teste.fim).texto;
  } else {
    quem = f?.chamada?.conta || f?.lista?.[0]?.conta || 'Outra pessoa';
    acao = `é o 1º da fila do ${NOME_MAQ[m]}`;
    if (f?.chamada?.ate) { rot = 'Tem para começar'; tempo = falta(f.chamada.ate).texto; }
  }
  $('#vc-maq').textContent = NOME_MAQ[m];
  $('#vc-avatar').textContent = (quem.trim()[0] || '?').toUpperCase();
  $('#vc-nome').textContent = quem;
  $('#vc-acao').textContent = acao;
  $('#vc-tempo-rot').textContent = tempo ? rot : '';
  $('#vc-tempo').textContent = tempo;
  $('.vc-tempo').classList.toggle('longo', tempo.length > 9);
  const pos = minhaPosFila(m);
  const n = f?.lista?.length || 0;
  const fila = $('#vc-fila');
  fila.hidden = pos < 0 && !n;
  // quando a vez de agora acaba (só com fim conhecido): a estimativa de quem é o próximo
  const emQuanto = rot === 'Faltam' && tempo ? ` (em ~${tempo})` : '';
  fila.textContent = pos === 0 ? `Você é o próximo da fila: quando a vez acabar${emQuanto}, você é chamado e tem 2 min para começar.`
    : pos > 0 ? `Você é o ${pos + 1}º da fila.` : n === 1 ? '1 pessoa na fila.' : `${n} pessoas na fila.`;
  $('#vc-dica').hidden = pos >= 0;
  // a fila é para o teste grátis (pedido de 2026-12-03): quem já usou o teste não vê "Entrar na fila", só reservar
  const podeFila = pos >= 0 || temTesteGratis();
  $('#vc-dica').textContent = podeFila && !n
    ? `Entre na fila: quando a vez acabar${emQuanto}, você testa ${minTeste()} min grátis.`
    : podeFila ? 'Entre na fila ou reserve um próximo horário.' : 'Reserve um próximo horário para jogar.';
  $('#vc-whats').hidden = !conta || temWhats();
  const bt = $('#vc-fila-bt');
  bt.hidden = !conta || !podeFila;
  bt.dataset.maquina = m;
  bt.dataset.naFila = pos >= 0 ? '1' : '';
  bt.classList.toggle('na-fila', pos >= 0);
  bt.textContent = pos >= 0 ? 'Sair da fila' : 'Entrar na fila';
}
$('#vc-fila-bt').addEventListener('click', (e) => mexerNaFila(e.currentTarget));
$('#vc-whats').addEventListener('submit', async (e) => {
  e.preventDefault();
  const campo = e.currentTarget.elements.whats;
  const n = numeroWhats(campo.value);
  if (!n) return void toast('Digite o DDD e o número, por exemplo 62 91234-5678.', 'warn', 5000);
  const ok = await guardarWhats(n);
  if (!ok) return void toast('Não deu para guardar agora. Tente de novo.', 'warn', 5000);
  $('#vc-whats').hidden = true;
  toast('Pronto! Quando liberar, a gente te chama no WhatsApp. Entre na fila para ser chamado aqui também.', 'success', 8000);
});
$('#vc-reservar').addEventListener('click', () => {
  const sh = st.alvo?.sh;
  abrirAluguel(sh ? { maquina: maquinaDaTela(sh) } : null);
});
$('#vc-cheia').addEventListener('click', (e) => {
  e.currentTarget.blur();
  alternarJogo();
});
function mostrarVezLan() {
  mostrarBotaoFila();
  mostrarCardVez();
  for (const m of Object.keys(NOME_MAQ)) {
    const el = $(`#lan-vez-${m}`);
    el.hidden = !st.lan;
    if (!st.lan) continue;
    const v = textoVez(m);
    el.textContent = v.texto;
    // com uma tela só no ar, só o status da máquina dela (o do PC olhando o PS5 era ruído)
    el.classList.toggle('outra', !!st.alvo && telasNoAr().length <= 1 && maquinaDaTela(st.alvo.sh) !== m);
    for (const c of ['minha', 'livre', 'acabando']) el.classList.toggle(c, !!v[c]);
    if (!v.minha || v.teste) continue;
    // 10, 5 e 1 min antes do fim: aviso escrito e a voz da lan house (só o menor que já chegou:
    // quem entra com 3 min ouve "cinco minutos", não os dois)
    const lim = [60, 300, 600].find((x) => v.s > 0 && v.s <= x);
    if (lim && !avisouFim.has(`${m}|${st.lan[m].fim}|${lim}`)) {
      for (const x of [60, 300, 600]) if (x >= lim) avisouFim.add(`${m}|${st.lan[m].fim}|${x}`);
      toast(`Falta${lim === 60 ? '' : 'm'} ${lim / 60} min do seu horário no ${NOME_MAQ[m]}. Para continuar, alugue mais.`, 'warn', 8000);
      vozFaltam(lim);
    }
  }
  // por cima da imagem só jogando em tela cheia (fora dela a barra já mostra)
  const foco = $('#lan-vez-foco');
  const sh = st.alvo?.sh;
  const v = st.lan && sh && controle.jogo ? textoVez(maquinaDaTela(sh)) : null;
  foco.hidden = !v?.acabando; // jogando, só no fim da vez: nada por cima da imagem
  if (foco.hidden) return;
  foco.textContent = v.texto;
  foco.classList.toggle('minha', !!v.minha);
  foco.classList.toggle('acabando', !!v.acabando);
}
setInterval(() => { if (st.lan) { mostrarVezLan(); mostrarBotaoGrande(); } }, 1000);

function aplicarLan(e) {
  const assistia = st.alvo && soVerLan() ? maquinaDaTela(st.alvo.sh) : null; // a máquina que eu assistia sem ser a minha vez
  const vezQueAssistia = assistia ? contaNaMaquina(assistia) : null;
  st.lan = e?.ligada ? e : null;
  if (assistia && st.lan && lanLivre(assistia) && !testeDeOutro(assistia)) acabouVezAssistindo(assistia, vezQueAssistia);
  if (typeof e?.agora === 'number') lanDif = e.agora - Date.now();
  const agora = new Set(minhasMaquinas());
  for (const m of agora) {
    if (lanEraMinha.has(m)) continue;
    const v = st.lan[m];
    if (v.aberta) {
      toast(`O ${NOME_MAQ[m]} foi liberado para você até alguém novo chegar para testar. Bom jogo!`, 'success', 8000);
      continue;
    }
    toast(v.preparando ? `Seu horário no ${NOME_MAQ[m]} começa às ${hora(v.inicio)}. Joga até ${hora(v.fim)}.` : `Seu horário no ${NOME_MAQ[m]} começou: você joga até ${hora(v.fim)}. Bom jogo!`, 'success', 8000);
  }
  for (const m of lanEraMinha) if (!agora.has(m) && !lanEraAberta.has(m)) toast(`Seu horário no ${NOME_MAQ[m]} acabou. Para jogar mais, alugue outro horário.`, 'warn', 9000);
  lanEraMinha = agora;
  lanEraAberta = new Set([...agora].filter((m) => st.lan[m]?.aberta));
  const fimTeste = st.lan?.teste?.[st.selfId] || null;
  // a máquina do meu teste: no fim, o aluguel abre nela, no "Jogar agora" (com a 1ª hora mais barata)
  if (fimTeste) maqTesteLan = Object.keys(NOME_MAQ).find((k) => st.lan?.[k]?.teste?.ids?.includes(st.selfId)) || maqTesteLan;
  if (fimTeste && !meuTesteLan) {
    funil('teste');
    toast(`Teste grátis: você tem ${minTeste()} min para jogar. Depois, é só alugar o PC ou o PS5.`, 'info', 7000);
    diagJogo.marcar('lan: teste grátis começou', { faltaS: falta(fimTeste).s, maquina: st.alvo ? maquinaDaTela(st.alvo.sh) : null });
  }
  if (meuTesteLan && !fimTeste && semTeste()) {
    diagJogo.marcar('lan: teste grátis acabou, abrindo o aluguel', { jogando: !!controle.jogo });
    pediuAluguelEm = Date.now();
    funil('fim-teste');
    toast(`Seu teste grátis de ${minTeste()} min acabou. Para continuar jogando, alugue o PC ou o PS5.`, 'warn', 10000);
    tirarDoJogo();
    abrirAluguel(maqTesteLan ? { maquina: maqTesteLan, agora: true } : null);
  }
  meuTesteLan = fimTeste;
  // acabou a vez, ou alguém alugou a máquina que estava livre
  const sh = st.alvo?.sh;
  if (sh && (controle.jogo || st.controlando) && !podeJogarLan(maquinaDaTela(sh))) {
    const m = maquinaDaTela(sh);
    diagJogo.marcar('lan: tirado do jogo', { maquina: m, vez: contaNaMaquina(m), teste: testeDeOutro(m), fila: !livreNaFila(m), semTeste: semTeste() });
    tirarDoJogo();
    if (!lanLivre(m)) toast(`Agora é a vez de ${st.lan[m].conta} no ${NOME_MAQ[m]}. Para jogar, alugue outro horário.`, 'warn', 9000);
    else if (testeDeOutro(m)) toast(`${st.lan[m].teste.conta} começou o teste grátis no ${NOME_MAQ[m]} antes: entre na fila para ser o próximo.`, 'warn', 9000);
  }
  $('#lan-reservar').hidden = !st.lan;
  mostrarBotaoFila();
  atualizar();
}
// O botão da fila, para a máquina da tela que está aberta: aparece para quem não é da vez quando a máquina está
// ocupada ou já tem fila (com ela livre e sem fila, é só jogar)
function mostrarBotaoFila() {
  const bt = $('#lan-fila');
  const sh = st.alvo?.sh;
  const m = sh ? maquinaDaTela(sh) : null;
  const naFila = m ? minhaPosFila(m) >= 0 : false;
  const mostra = !!(st.lan && m && conta && !idsDaVez(m).includes(st.selfId) && (naFila || (temTesteGratis() && (!lanLivre(m) || testeDeOutro(m) || filaDe(m)?.lista?.length))));
  bt.hidden = !mostra;
  if (!mostra) return;
  bt.dataset.maquina = m;
  bt.dataset.naFila = naFila ? '1' : '';
  bt.classList.toggle('na-fila', naFila);
  bt.textContent = naFila ? `Sair da fila (${minhaPosFila(m) + 1}º)` : `Entrar na fila do ${NOME_MAQ[m]}`;
}
$('#lan-fila').addEventListener('click', (e) => mexerNaFila(e.currentTarget));
function mexerNaFila(bt) {
  const m = bt.dataset.maquina;
  if (!m || !socket) return;
  const entrar = !bt.dataset.naFila;
  bt.disabled = true;
  socket.emit('lan-fila', { maquina: m, entrar }, (r) => {
    bt.disabled = false;
    if (!r?.ok) return void toast(r?.erro || 'Não deu para mexer na fila agora. Tente de novo.', 'warn', 6000);
    if (entrar) toast(r.posicao === 0 && lanLivre(m) ? `Você é o 1º da fila do ${NOME_MAQ[m]}: já pode começar.` : `Você entrou na fila do ${NOME_MAQ[m]}: é o ${r.posicao + 1}º. Quando a vez chegar, você é chamado e tem 2 min para começar.`, 'success', 8000);
    else toast(`Você saiu da fila do ${NOME_MAQ[m]}.`, 'info', 5000);
    diagJogo.marcar(entrar ? 'lan: entrou na fila' : 'lan: saiu da fila', { maquina: m, posicao: r.posicao });
  });
}
// o comando que não pode sair: o teste grátis acabou e a máquina continua livre
function barrado(key) {
  if (!st.lan) return false;
  const t = acharTela(key);
  return !!t && !podeJogarLan(maquinaDaTela(t.sh));
}
// De graça: enquanto o diagnóstico (teste da conexão) está na tela, nada vai ao jogo,
// e os 2 min só começam quando terminam ou são pulados (o servidor não conta o 'modo' nem o 'vivo')
function seguraNoPreparo(key, ev) {
  if (!st.lan || st.dono || meuTesteLan || ev?.t === 'modo' || ev?.t === 'vivo') return false;
  if (!testeJoga.testando) return false;
  const t = acharTela(key);
  if (!t) return false;
  const m = maquinaDaTela(t.sh);
  return lanLivre(m) && !idsDaVez(m).includes(st.selfId);
}
function tirarDoJogo() {
  if (tirandoDoJogo) return; // desligar manda comandos (soltar tudo), que voltam aqui
  tirandoDoJogo = true;
  try {
    st.controlando = false;
    esquecerJogo();
    controle.desligarJogo();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    jogoNoPc(false);
    atualizarBarra();
  } finally {
    tirandoDoJogo = false;
  }
}
function pedirAluguel() {
  tirarDoJogo();
  if (!$('#lan-modal').hidden || Date.now() - pediuAluguelEm < 10_000) return;
  pediuAluguelEm = Date.now();
  toast('Você não tem horário agora. Para jogar, alugue o PC ou o PS5.', 'warn', 6000);
  abrirAluguel();
}
// antes de entrar no jogo: é a minha vez (ou a máquina está livre e ainda tenho o teste)?
function deixarJogar() {
  const a = st.alvo;
  if (!a) return false;
  if (podeJogarLan(maquinaDaTela(a.sh))) return true;
  const m = maquinaDaTela(a.sh);
  // liberado "até alguém novo": quem ainda tem o teste espera uns segundos (o servidor tira a vez de lá); quem
  // já usou o teste (por esta conta ou por outra na mesma internet) não conta como pessoa nova
  const v = st.lan?.[m];
  const texto = lanLivre(m) && testeDeOutro(m) ? `${v.teste.conta} está no teste grátis do ${NOME_MAQ[m]}.${minhaPosFila(m) < 0 ? ' Entre na fila para ser o próximo.' : ''}`
    : lanLivre(m) && !livreNaFila(m) ? `Agora é a vez de ${filaDe(m).lista[0]?.conta}, o 1º da fila do ${NOME_MAQ[m]}.${minhaPosFila(m) < 0 ? ' Entre na fila para ser chamado.' : ''}`
    : lanLivre(m) ? `Seu teste grátis já foi usado. Alugue o ${NOME_MAQ[m]} para jogar.`
    : !v.aberta ? `Agora é a vez de ${v.conta} no ${NOME_MAQ[m]}.`
      : semTeste() ? `O teste grátis já foi usado nesta conta ou nesta internet, então o ${NOME_MAQ[m]} continua com ${v.conta}. Para jogar, alugue.`
        : `O ${NOME_MAQ[m]} está com ${v.conta} até alguém novo chegar: em alguns segundos ele fica livre para o seu teste.`;
  toast(texto, 'warn', 8000);
  if (lanLivre(m) && livreNaFila(m) && !testeDeOutro(m)) abrirAluguel();
  return false;
}
// pedido: { maquina, dia, inicio } — a página do aluguel já abre nessa máquina, com essa hora escolhida
function abrirAluguel(pedido = null) {
  funil('aluguel');
  if (document.pointerLockElement) document.exitPointerLock();
  const extra = pedido?.maquina ? `&maquina=${pedido.maquina}${pedido.agora ? '&agora=1' : pedido.dia ? `&dia=${pedido.dia}&hora=${pedido.inicio}` : ''}` : '';
  $('#lan-frame').src = `/lan?sala=${encodeURIComponent(SALA)}&embed=1${extra}`;
  $('#lan-modal').hidden = false;
}
function fecharAluguel() {
  $('#lan-modal').hidden = true;
  $('#lan-frame').src = 'about:blank';
}
$('#lan-reservar').addEventListener('click', abrirAluguel);
$('#lan-modal-fechar').addEventListener('click', fecharAluguel);
$('#lan-modal').addEventListener('click', (e) => { if (e.target === e.currentTarget) fecharAluguel(); });
addEventListener('message', (e) => {
  const fr = $('#lan-frame');
  if (e.origin !== location.origin || e.source !== fr.contentWindow) return;
  // pagou dentro da janela (o Checkout embutido da Stripe, lan.html): a janela fecha sozinha e a vez começa
  if (e.data?.tipo === 'lan-pago') {
    const ate = Number(e.data.agoraAte) || 0;
    toast(ate ? `Pagamento confirmado! Você joga até as ${hora(ate)}. Bom jogo!` : 'Pagamento confirmado! O horário é seu: veja em "Minhas reservas".', 'success', 9000);
    if (ate) setTimeout(() => { if (!$('#lan-modal').hidden) fecharAluguel(); }, 2500);
    return;
  }
  if (e.data?.tipo !== 'lan-altura') return;
  fr.style.height = `${Math.max(120, Number(e.data.altura) || 0)}px`;
});
// entrou em outra conta pela página de aluguel: esta página entra com ela
addEventListener('storage', (e) => {
  if (e.key !== LAN_CHAVE || !st.entrou || controle.jogo) return;
  if (lerJSON(LAN_CHAVE, null)?.token !== conta?.token) location.reload();
});

// ------------------------------------------------------------------ controle (mouse e teclado)
const controle = new Controle({
  emitir: (ev, data, volatil) => {
    if (ev === 'controle' && !tirandoDoJogo && barrado(data.key)) return void pedirAluguel();
    if (ev === 'controle' && seguraNoPreparo(data.key, data.ev)) return;
    if (ev === 'controle' && rtc?.mandarControle(String(data.key).split('~')[0], { c: data })) return;
    return volatil ? socket?.volatile.emit(ev, data) : socket?.emit(ev, data);
  },
  direto: (key) => !!rtc?.canalControle(String(key).split('~')[0]),
  movimento: (key, total) => (barrado(key) ? (pedirAluguel(), true) : seguraNoPreparo(key, { t: 'mouse' }) || !!rtc?.mandarMovimento(String(key).split('~')[0], { m: { key, ...total } })),
  toast,
  onExtensao: () => {},
  minha: () => null,
});
const avisoSite = new AvisoDoSite({ raiz: $('#aviso-site'), controle, responder: (key, ev) => controle.mandar(key, ev) });

// o aviso do relatório só para o dono da sala (o passe de dono que a sala guardou neste aparelho)
const diagJogo = new DiagJogo({ toast, contexto: () => ({ sala: SALA, nome: conta ? `${conta.nome} (jogar)` : null }), verRelatorio: () => false }); // sem aviso de relatório no /jogar: ele vai para o servidor (banco) do mesmo jeito
// o tempo jogado de verdade de cada conta na lan house (server.js contarTempoLan): a cada 30 s, se a imagem está
// chegando e a página está na frente, avisa o servidor
setInterval(() => { if (socket?.connected && diagJogo.jogandoAgora()) socket.emit('lan-jogando'); }, 30_000);
let jogandoLa = null; // { key, video, cursorLivre, ps5 }
const avisos = new Map();
const tremores = { n: 0, como: {}, primeiro: false, desde: 0 };
const gatilhosLog = { n: 0, desde: 0 };

function receberVolta({ key, ev, de } = {}) {
  if (typeof key !== 'string' || !ev) return;
  if (ev.t === 'copia' && typeof ev.s === 'string' && controle.pediuCopia(key)) {
    navigator.clipboard.writeText(ev.s).then(() => toast(`Copiado da tela de ${de || 'alguém'}.`, 'success', 2500), () => {});
  } else if (ev.t === 'dialogo' && (ev.fechou || controle.mexeuEm(key))) avisoSite.receber(key, ev, `Na tela de ${de || 'alguém'}`);
  else if (ev.t === 'admin' && controle.mexeuEm(key) && Date.now() - (avisos.get('admin') || 0) > 30_000) {
    avisos.set('admin', Date.now());
    toast(`O seu controle não chega na tela de ${de || 'quem compartilha'}: ${ev.titulo ? `“${String(ev.titulo).slice(0, 40)}”` : 'o programa'} está aberto como administrador lá. Peça para abrir sem administrador.`, 'warn', 12000);
  }
  if (jogandoLa?.key !== key) return;
  if (ev.t === 'jogo-envio') {
    jogandoLa.ps5 = ev.ps5 || null;
    diagJogo.doOutroLado(ev);
  } else if (ev.t === 'tremor') {
    const como = padVirtual.tremor(ev.g, ev.p, !!ev.h);
    tremores.n++;
    tremores.como[como] = (tremores.como[como] || 0) + 1;
    const agora = performance.now();
    if (!tremores.primeiro) {
      Object.assign(tremores, { primeiro: true, desde: agora });
      diagJogo.evento('tremor do jogo chegou', { g: ev.g, p: ev.p, como, ...padVirtual.comoVibra() });
    } else if (agora - tremores.desde > 60_000) { // um resumo por minuto (era a cada 10 s: o relatório inchava)
      diagJogo.evento('tremores', { n: tremores.n, como: tremores.como });
      Object.assign(tremores, { n: 0, como: {}, desde: agora });
    }
  } else if (ev.t === 'gatilhos') {
    const foi = touchpad.gatilhos(ev.e, ev.d);
    // o 1º e depois um resumo a cada 30 s (o jogo troca os gatilhos várias vezes por segundo)
    const agora = performance.now();
    gatilhosLog.n++;
    if (!gatilhosLog.desde || agora - gatilhosLog.desde > 30_000) {
      diagJogo.evento('gatilhos adaptativos chegaram', { e: ev.e?.[0], d: ev.d?.[0], dualsense: foi, n: gatilhosLog.n });
      Object.assign(gatilhosLog, { n: 0, desde: agora });
    }
  } else if (ev.t === 'cursor') {
    jogandoLa.cursorLivre = !!ev.livre;
    diagJogo.evento(ev.livre ? 'o jogo mostrou o cursor: mouse pela posição (menu)' : 'o jogo escondeu o cursor: mouse preso (câmera)');
    if (opcoesJogo.get('menuAuto')) controle.cursorLivre(key, !!ev.livre);
  } else if (ev.t === 'pad-erro' && Date.now() - (avisos.get('pad') || 0) > 60_000) {
    avisos.set('pad', Date.now());
    toast(`O controle virtual ainda não funciona no PC de ${de || 'quem compartilha'}: ${ev.erro === 'sem-driver' ? 'falta instalar o driver ViGEmBus' : 'falta rodar de novo o instalar.bat do ajudante'} lá.`, 'warn', 12000);
  }
}

// o que chega direto, pelo canal da conexão: só a volta de quem é dono da tela e o ping do controle
const ping = { rtt: null, ida: null, ajudante: null };
function receberDireto(id, m) {
  const u = st.users.get(id);
  if (!u || !m || typeof m !== 'object') return;
  if (m.v && typeof m.v === 'object') {
    if (typeof m.v.key === 'string' && m.v.key.split('~')[0] === id) receberVolta({ ...m.v, de: u.name });
  } else if (typeof m.pe === 'number' && jogandoLa?.key.split('~')[0] === id) {
    const dif = turboRecebe.dif;
    const ida = typeof m.t === 'number' && dif != null ? Math.max(0, Math.round((m.t - dif - m.pe) * 10) / 10) : null;
    Object.assign(ping, { rtt: Math.round((performance.now() - m.pe) * 10) / 10, ida, ajudante: typeof m.aj === 'number' ? m.aj : null, novo: true });
    // o canal é ordenado: esta volta responde também por todos os pings de antes dela
    while (comando.fora.length && comando.fora[0] <= m.pe) comando.fora.shift();
    comando.viu = true;
  }
}

// Comando preso no caminho direto (2026-11-27, cucafado1 e cudeporra: o mesmo PC, 4G, Chrome 156). A imagem chegava
// em dia (~100 ms), mas o caminho direto perdia metade dos pacotes de lá para cá (45 pings da conexão, 21 respostas):
// o canal do controle, que é confiável, esperava cada reenvio e o comando chegava ao PC de 1 a 43 s depois (a ida e
// volta do ping do controle foi de 0,6 a 15, 27 e 43 s). Quando a conexão passou sozinha pelo TURN, o comando voltou
// a 70 ms. Agora: o ping do controle sem volta há COMANDO_PRESO_MS (ou voltando com isso) em COMANDO_AMOSTRAS amostras
// seguidas, no caminho direto, passa a conexão para o TURN — uma vez por sessão de jogo.
const COMANDO_PRESO_MS = 1500;
const COMANDO_AMOSTRAS = 2; // amostras de 2 s
// viu: já voltou algum ping nesta conexão (um PC que não responde não é comando preso)
const comando = { fora: [], pc: null, viu: false, seguidas: 0, turnEm: null };
// os quadros por segundo da última amostra (amostraDoAuto) e quando: o vigia do comando sabe se a imagem também parou
const ultimoQps = { valor: null, em: 0 };
async function vigiarComando(key, dono) {
  if (!comando.viu) return;
  const agora = performance.now();
  const espera = comando.fora.length ? agora - comando.fora[0] : 0;
  const voltou = ping.novo ? ping.rtt : 0;
  ping.novo = false;
  if (Math.max(espera, voltou) < COMANDO_PRESO_MS) {
    comando.seguidas = 0;
    return;
  }
  if (++comando.seguidas < COMANDO_AMOSTRAS) return;
  // Nem a imagem chega (2026-12-05, anjocastiel22: o par direto por IPv6 morreu, os dois lados pararam de receber e o
  // vigia passava para o TURN, que não ligava: foi:false 3 vezes). Não é comando preso, é a conexão que parou:
  // reinicia o ICE já (rtc.reviver), sem gastar a passagem ao TURN.
  if (!document.hidden && ultimoQps.valor != null && ultimoQps.valor < 1 && performance.now() - ultimoQps.em < 3000) {
    comando.seguidas = 0;
    const c = await Promise.resolve(rtc?.caminhoPara(dono)).catch(() => null);
    if (jogandoLa?.key !== key || !rtc?.reviver(dono)) return;
    comando.fora.length = 0;
    diagJogo.evento('a conexão parou (nem imagem nem comando): reiniciando o caminho', { esperaMs: Math.round(espera), caminho: c ? `${c.local} → ${c.remoto}` : null, familia: c?.familia ?? null, relay: !!c?.relay });
    return;
  }
  if (comando.turnEm === key) return;
  const c = await Promise.resolve(rtc?.caminhoPara(dono)).catch(() => null);
  if (!c || c.relay || jogandoLa?.key !== key) return; // já pelo TURN (ou sem conexão): não é o caminho direto
  comando.turnEm = key;
  comando.seguidas = 0;
  const dados = { esperaMs: Math.round(espera), rttMs: ping.rtt, iceRttMs: c.rttMs, caminho: `${c.local} → ${c.remoto}` };
  if (!rtc.usarCaminho(dono, 'turn')) return void diagJogo.evento('comando preso no caminho direto (sem TURN para passar)', dados);
  comando.fora.length = 0;
  diagJogo.evento('comando preso no caminho direto: passando para o TURN', dados);
  const foi = await esperarRota(dono, true);
  diagJogo.evento('comando preso: TURN', { foi });
  if (jogandoLa?.key !== key) return;
  aplicarBuffer();
  if (!foi) rtc.usarCaminho(dono, 'auto'); // não ligou: volta a valer qualquer caminho
}

// ------------------------------------------------------------------ Turbo e modos de imagem (como na sala)
const turboRecebe = new TurboRecebe({
  abrir: (id, vida) => rtc?.abrirTurbo(id, CANAL_CONFIAVEL ? null : vida),
  abrirSom: (id) => rtc?.abrirTurboSom(id, CANAL_CONFIAVEL),
  somDaTela: () => video,
  volume: () => ajustes.jogo / 100,
  onEvento: (texto, dados) => diagJogo.evento(texto, dados),
  onFalhou: (motivo) => {
    diagJogo.evento('modo turbo falhou: vídeo normal de volta', { motivo });
    if (turboRecebe.ultimaFalha) diagJogo.evento('turbo: como estava ao desistir', turboRecebe.ultimaFalha);
    turboVolta.falhou(motivo, !!turboRecebe.ultimaFalha?.fundo); // sem aviso na tela: o vídeo normal entra sozinho e o relatório guarda o motivo
    if (motivo === 'decodificador') decodificadorRecusou();
  },
});
// como na TV: só H.264, os mesmos perfis, e a placa antes de qualquer outra coisa; o PC leva 3–4 s para começar
turboRecebe.semHevc = true;
// os avisos de botão do jogo (△, ✕…) com a tecla do teclado em cima: olham os quadros do turbo
const avisosBotoes = new AvisosBotoes({
  camada: $('#jogo-avisos'),
  video,
  telaTurbo: () => video.parentElement.querySelector('.turbo-tela:not([hidden])'),
  // GTA: o quadro do motor e da gasolina (em cima do minimapa) só aparece dentro do veículo. Ele aparecendo,
  // o modo carro entra (o W acelera); o △ seguinte volta a pé (tecladoPad.soSaiNoTriangulo) e o carro só
  // volta quando o quadro some e aparece de novo (onCarro é na chegada dele, ver avisos-botoes-tela.js).
  querCarro: () => mapaTeclas.carroTroca(),
  noCarro: () => tecladoPad.noCarro(),
  onCarro: () => {
    if (tecladoPad.carro || !mapaTeclas.carroTroca()) return;
    diagJogo.evento('modo carro: o quadro do carro apareceu no jogo');
    tecladoPad.trocarCarro(true);
  },
  // texto do jogo (CELULAR, DORMIR…) no canto de baixo à direita: as dicas e o "a pé" saem da frente
  querCanto: () => !$('#jogo-hud-modo').hidden || textoNoCantoAgora,
  onTexto: (sim) => { textoNoCantoAgora = sim; posHudModo(); },
  // o aviso L + R do GTA ("Arraste o mouse para a esquerda e segure D"): o controle faz sozinho até ele sumir
  onPar: (sim) => {
    tecladoPad.parAutomatico(sim);
    diagJogo.evento(sim ? 'aviso L + R: fazendo sozinho (D + mouse para a esquerda)' : 'aviso L + R saiu: soltou');
  },
});
turboRecebe.espiar = (frame) => avisosBotoes.espiar(frame);
turboRecebe.socorro = true;
turboRecebe.codecsForcados = ['avc1.640033', 'avc1.4d0033', 'avc1.42e033', 'avc1.42001f'];
turboRecebe.aceleracoes = ['prefer-hardware', 'prefer-hardware@2a', 'prefer-hardware@28', 'prefer-hardware@1f', 'no-preference'];
turboRecebe.semImagemMs = 12_000;
turboRecebe.somCurto = !SINCRONIA;
turboRecebe.somEscondidoWebrtc = isTouch; // celular travado: o som do turbo picotava (turbo.js vigiarSom)
turboRecebe.lisoSoluco = !SINCRONIA;
const MODOS = [PRESET_TV, ...PRESETS];
const presetAtual = () => MODOS.find((p) => p.id === opcoesJogo.get('preset')) || null;
// a página sempre abre no Turbo da TV (o padrão do jogo-opcoes.js é o da sala)
opcoesJogo.setVarios({ preset: PRESET_TV.id, ...PRESET_TV.opcoes });
// no Turbo da TV (e no Manual que sai dele) o realce não vale, mesmo guardado ligado
let realceVale = false;
const comRealce = () => !!ajustes.nitidez && realceVale;
const comTratamento = () => !!ajustes.tratamento && realceVale; // a mesma regra do realce
function ligarTurbo() {
  if (!jogandoLa || entrando === jogandoLa) return; // no meio do teste da conexão: entrarNoTurbo liga no fim
  const p = presetAtual();
  turboRecebe.liso = opcoesJogo.get('turboLiso');
  vidaPedida = CANAL_CONFIAVEL ? null : p?.vida ?? TTL_MS;
  turboRecebe.vidaMs = CANAL_CONFIAVEL ? p?.vida ?? TTL_MS : vidaDoCanal(vidaPedida, rttDoDono?.dono === jogandoLa.key.split('~')[0] ? rttDoDono.ms : null);
  turboVolta.ligou();
  turboRecebe.semFundo = turboVolta.fundoNaoVale; // o vídeo normal já saiu pior: não desiste pela fila no fundo
  turboRecebe.h265 = !!p?.h265;
  turboRecebe.lisoPct = p?.lisoPct ?? LISO_PCT;
  turboRecebe.lisoMax = p?.lisoMax ?? LISO_MAX;
  turboRecebe.realce = comRealce();
  turboRecebe.tratamento = comTratamento();
  avisarDeCara();
  turboLigouEm = performance.now();
  aparelho.lentas720.length = 0; // as da placa segurando, do turbo de antes, não contam (vigiarDecodificador)
  turboRecebe.ligar(jogandoLa.key, jogandoLa.video, Math.min(opcoesJogo.get('rapido') ? 720 : 1080, alturaDoAparelho()));
  diagJogo.evento('modo turbo ligado', { nitidez: turboRecebe.realce, tratamento: turboRecebe.tratamento, liso: opcoesJogo.get('turboLiso'), vidaMs: turboRecebe.vidaMs, h265: turboRecebe.h265, lisoPct: turboRecebe.lisoPct, lisoMaxMs: turboRecebe.lisoMax, menosFila: !SINCRONIA, canal: CANAL_CONFIAVEL ? 'confiável' : 'com prazo', processador: turboRecebe.processadorDeCara });
}
let aplicandoPreset = false;
function aplicarPreset(n, porque = 'escolhido') {
  const p = MODOS.find((x) => x.id === n) || null;
  const antes = presetAtual();
  const realceAntes = [comRealce(), comTratamento()].join();
  if (p) realceVale = !p.semRealce;
  aplicandoPreset = true;
  try { opcoesJogo.setVarios({ preset: p ? p.id : 0, ...(p ? p.opcoes : {}) }); } finally { aplicandoPreset = false; }
  turboRecebe.liso = opcoesJogo.get('turboLiso');
  if (!jogandoLa || !p) return;
  diagJogo.evento(`preset ${p.id}: ${p.nome} (${porque})`, { ...p.opcoes, vidaMs: p.vida, lisoPct: p.lisoPct ?? null });
  // só a folga do liso muda (Turbo da TV, liso e rápido, com o mesmo realce): vale já, sem a imagem recomeçar
  if (turboRecebe.ligado && antes && antes.vida === p.vida && OPCOES_DO_PRESET.every((k) => antes.opcoes[k] === p.opcoes[k])
    && realceAntes === [comRealce(), comTratamento()].join() && turboRecebe.mudarLiso(p.lisoPct ?? LISO_PCT, p.lisoMax ?? LISO_MAX)) return;
  aplicarBuffer();
  avisarModo();
  if (p.opcoes.turbo) ligarTurbo();
  else {
    turboVolta.parar();
    turboRecebe.desligar();
  }
}
// ---------------------------------------------------------------- automático e volta do turbo (turbo-auto.js)
let rttDoDono = null; // { dono, ms }: a ida e volta da última amostra, para a vida do canal (vidaDoCanal)
const nomeDoModo = (id) => MODOS.find((p) => p.id === id)?.nome || 'modo atual';
function mostrarAuto() {
  Object.assign(autoMostra, { ligado: turboAuto.ligado, texto: turboAuto.fase === 'fixo' ? `agora: ${nomeDoModo(turboAuto.escolhido)}` : turboAuto.fase ? 'medindo a sua conexão…' : 'escolhe o melhor para você' });
  marcarPresets(document);
}
// Celular fraco (so720): os modos em 1080p ficam apagados e o 720p Turbo rápido com "melhor aqui". Relatórios
// de 2026-12-01: o Lucas (Mali-G57) passou sozinho para o 1080p em vídeo normal e o atraso foi de ~120 para
// 150–295 ms; o sbsjsj escolheu o 1080p Turbo rápido e as travadas foram de 24 para 57 por minuto.
function marcarPesados() {
  const fraco = isTouch && so720();
  document.querySelectorAll('.jogo-presets [data-preset]').forEach((el) => {
    const p = MODOS.find((x) => String(x.id) === el.dataset.preset);
    el.classList.toggle('pesado', fraco && !!p && !p.opcoes.rapido);
    const leve = fraco && p?.id === MODO_720;
    const em = el.querySelector('em.jp-leve');
    if (leve && !em) el.insertAdjacentHTML('beforeend', '<em class="jp-leve">melhor aqui</em>');
    else if (!leve) em?.remove();
  });
}
const turboAuto = new TurboAuto({
  modos: ORDEM_AUTO.jogar,
  aplicar: (id, porque) => aplicarPreset(id, porque),
  onEvento: (texto, dados) => diagJogo.evento(texto, dados),
  onEstado: () => mostrarAuto(),
  onDecidiu: (id) => {
    const quem = jogandoLa && (jogandoLa.dono || jogandoLa.key.split('~')[0]);
    if (quem && memoriaTeste.trocarModo(quem, id)) diagJogo.evento('teste da conexão: a próxima entrada começa no modo do automático', { modo: id });
  },
});
// ------------------------------------------------------------------ aparelho que não dá conta do 1080p
// Testes de 2026-11-27: o Davizinks (Adreno 610) decodificava o 1080p em 26–60 ms por quadro (precisa de
// menos de 16,7) e o automático só media modos em 1080p; o Victor (iPhone com iOS 16) teve o decodificador
// recusando o 1080p, e a cada modo medido o turbo era ligado de novo e caía (3 vezes em 3 min). Agora:
// decodificando devagar ou recusando o 1080p, o aparelho passa para o 720p Turbo rápido e o automático só
// mede ele; a escolha fica guardada neste aparelho por FRACO_DIAS. Recusou também o 720p: o automático para
// (o vídeo normal fica, sem o turbo caindo de novo a cada troca de modo).
const FRACO_CHAVE = 'jogar-aparelho-720';
const FRACO_DIAS = 3;
const FRACO_DEC_MS = 20; // por quadro, em 1080p
const FRACO_AMOSTRAS = 8; // as últimas (16 s): FRACO_LENTAS delas acima do FRACO_DEC_MS
const FRACO_LENTAS = 6;
const MODO_720 = 15;
// Relatórios de 2026-12-01 (teste grátis pelo celular): os Android de 4 GB (Mali-G52/G57, Adreno 5xx/610,
// PowerVR) decodificavam o 1080p em 35–137 ms por quadro e entravam nele — os primeiros 16–30 s a 3–30 qps,
// justo no começo do teste grátis; os Samsung de 8 GB, em ~10 ms. Agora: (1) aparelho assim já começa em
// 720p (fracoDeCara, sem guardar: um que dá conta nunca fica preso); (2) 3 amostras seguidas acima de
// FRACO_JA_MS em 1080p passam já (6 s, e não 16); (3) o 720p ainda acima de FRACO_DEC_MS (Bruno 70–128 ms,
// izaquel 57, nime 32) desce a 540p, onde esses mesmos ficavam em ~10 ms — guardado por FRACO_DIAS.
const FRACO_540_CHAVE = 'jogar-aparelho-540';
const FRACO_JA_MS = 40;
const FRACO_JA_SEGUIDAS = 3;
const aparelho = { ate: 0, ate540: 0, lentas: [], lentas720: [], recusas720: 0 };
try {
  aparelho.ate = Number(localStorage.getItem(FRACO_CHAVE)) || 0;
  aparelho.ate540 = Number(localStorage.getItem(FRACO_540_CHAVE)) || 0;
} catch { /* sem armazenamento */ }
// celular Android de pouca memória ou com a placa de vídeo dos fracos (o mesmo nome que o relatório traz)
function fracoDeCara() {
  if (/iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) || EH_TV) return null;
  const mem = navigator.deviceMemory;
  if (isTouch && mem > 0 && mem <= 4) return { porque: `celular de ${mem} GB`, memoriaGb: mem };
  let gpu = '';
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    gpu = String((ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER)) || '');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { /* sem WebGL */ }
  // PC (ou celular) com o navegador sem a placa: tudo decodifica no processador, o 1080p só piora (ver avisarSemPlaca)
  if (/Basic Render|SwiftShader|llvmpipe/i.test(gpu)) return { porque: 'navegador sem aceleração de vídeo', gpu };
  if (isTouch && /Mali-G(5\d|7[1-7])\b|Adreno\D*(5\d\d|6[01]\d)\b|PowerVR/i.test(gpu)) return { porque: `placa de vídeo ${gpu}`, gpu };
  return null;
}
const deCara = aparelho.ate > Date.now() ? null : fracoDeCara();
const so540 = () => aparelho.ate540 > Date.now();
const so720 = () => !!deCara || so540() || aparelho.ate > Date.now();
// o 720p vem do modo (MODO_720 é o "rapido"); só o 540p corta o tamanho de qualquer modo
const alturaDoAparelho = () => (so540() ? 540 : 1080);
const modoDoAparelho = (m) => (so720() ? MODO_720 : m);
if (so720()) turboAuto.modos = [MODO_720];
// Como a pessoa joga, para a faixa "Vez de…" da sala (server.js 'aparelho'): PC ou celular, o celular bom ou
// fraco (o decodificador: de cara, ou rebaixado a 720p/540p) e com ou sem controle
let aparelhoMandado = '';
function mandarAparelho(deNovo = false) {
  if (!socket?.connected || !st.entrou) return;
  const ap = {
    tipo: isTouch ? 'celular' : 'pc',
    controle: [...(navigator.getGamepads?.() || [])].some(Boolean),
    fraco: isTouch ? so720() : null,
    pagina: 'jogar',
  };
  const k = JSON.stringify(ap);
  if (k === aparelhoMandado && !deNovo) return;
  aparelhoMandado = k;
  socket.emit('aparelho', ap);
}
for (const ev of ['gamepadconnected', 'gamepaddisconnected']) addEventListener(ev, () => mandarAparelho());
let deCaraAvisado = false;
function avisarDeCara() {
  if (deCaraAvisado || !deCara || so540()) return;
  deCaraAvisado = true;
  diagJogo.evento(isTouch ? 'aparelho: celular fraco — começa em 720p Turbo rápido' : 'aparelho: sem aceleração de vídeo — começa em 720p Turbo rápido', deCara);
}
function passarPara540(porque, dados = {}) {
  aparelho.ate540 = Date.now() + FRACO_DIAS * 86_400_000;
  try { localStorage.setItem(FRACO_540_CHAVE, String(aparelho.ate540)); } catch { /* sem armazenamento */ }
  turboAuto.modos = [MODO_720];
  diagJogo.evento('aparelho: o 720p ainda pesa aqui — 540p', { porque, ...dados });
  mandarAparelho();
  avisarModo(); // o vídeo normal também menor
  marcarPesados();
  if (!jogandoLa) return;
  if (opcoesJogo.get('preset') === MODO_720 || !turboAuto.ligado) {
    if (turboRecebe.ligado) ligarTurbo(); // o mesmo modo, só o tamanho pedido menor
  } else {
    aplicarPreset(MODO_720, `aparelho: ${porque}`);
  }
  if (turboAuto.ligado) {
    turboAuto.comecarCom(MODO_720);
    mostrarAuto();
  }
}
function passarPara720(porque, dados = {}) {
  if (!so720()) {
    aparelho.ate = Date.now() + FRACO_DIAS * 86_400_000;
    try { localStorage.setItem(FRACO_CHAVE, String(aparelho.ate)); } catch { /* sem armazenamento */ }
  }
  turboAuto.modos = [MODO_720];
  diagJogo.evento('aparelho: o 1080p pesa demais aqui — 720p Turbo rápido', { porque, ...dados });
  mandarAparelho();
  avisarModo(); // o vídeo normal também menor
  marcarPesados();
  if (!jogandoLa || !turboAuto.ligado) return;
  if (opcoesJogo.get('preset') !== MODO_720) aplicarPreset(MODO_720, `aparelho: ${porque}`);
  turboAuto.comecarCom(MODO_720);
  mostrarAuto();
}
function decodificadorRecusou() {
  const cfg = turboRecebe.ultimaFalha?.cfg || '';
  if (!/×(1080|1088)/.test(cfg)) {
    if (/×(720|736)/.test(cfg) && !so540()) return passarPara540('o decodificador recusou o 720p', { cfg });
    if (++aparelho.recusas720 >= 2 && turboAuto.ativo) {
      turboAuto.parar();
      diagJogo.evento('aparelho: o decodificador recusou também o 720p — o automático para (vídeo normal)', { cfg });
    }
    return;
  }
  passarPara720('o decodificador recusou o 1080p', { cfg });
}
// a cada amostra do turbo em 1080p: o decodificador dá conta?
// lentas: [decMs, …] das últimas amostras num tamanho; muito lento em seguida, ou lento na maioria
function pesaDemais(lentas, decMs) {
  lentas.push(decMs);
  if (lentas.length > FRACO_AMOSTRAS) lentas.shift();
  const ja = lentas.length >= FRACO_JA_SEGUIDAS && lentas.slice(-FRACO_JA_SEGUIDAS).every((ms) => ms > FRACO_JA_MS);
  if (!ja && (lentas.length < FRACO_AMOSTRAS || lentas.filter((ms) => ms > FRACO_DEC_MS).length < FRACO_LENTAS)) return false;
  lentas.length = 0;
  return true;
}
// Relatórios de 2026-12-01 à noite (depois do 29b42fc, 31 vezes que o turbo ligou em Android fraco): a placa
// (Mali-G52/G57) segurava 4–18 quadros e o tempo "decodificando" subia a 50–140 ms; o turbo só passava para o
// processador depois de 1–180 s (mediana 9 s), e a cada religada (outro modo, 540p, volta do turbo) começava
// na placa de novo. No processador esses mesmos decodificam o 720p em 8–20 ms. Então: o processador deu conta
// aqui (PROC_AMOSTRAS amostras em até PROC_BOM_MS) → fica guardado por FRACO_DIAS e o turbo já começa nele
// (turbo.js processadorDeCara); lento nele também (PowerVR: 57–84 ms) → esquece, e a placa volta a ser a 1ª.
// E as amostras do 720p só contam para o 540p no processador ou depois de DEC_GRACA_MS: o arthurfernado foi
// para o 540p aos 9 s, com a placa ainda segurando (52,9 ms), e ficou nele por 3 dias.
const PROC_CHAVE = 'jogar-dec-processador';
const PROC_BOM_MS = 22;
const PROC_RUIM_MS = 30;
const PROC_AMOSTRAS = 5;
const DEC_GRACA_MS = 30_000;
const ANDROID = /Android/i.test(navigator.userAgent);
const proc = { amostras: [], visto: false };
try { turboRecebe.processadorDeCara = ANDROID && Number(localStorage.getItem(PROC_CHAVE)) > Date.now(); } catch { /* sem armazenamento */ }
let turboLigouEm = 0;
function vigiarProcessador(t) {
  if (!ANDROID || t.decAjuste !== 'processador' || t.altura >= 1000) return;
  proc.amostras.push(t.decMs);
  if (proc.amostras.length < PROC_AMOSTRAS) return;
  const m = proc.amostras.splice(0).sort((a, b) => a - b)[PROC_AMOSTRAS >> 1];
  if (m <= PROC_BOM_MS && !proc.visto && !turboRecebe.semProcessador) {
    proc.visto = true;
    try { localStorage.setItem(PROC_CHAVE, String(Date.now() + FRACO_DIAS * 86_400_000)); } catch { /* sem armazenamento */ }
    if (!turboRecebe.processadorDeCara) diagJogo.evento('aparelho: o processador dá conta — o turbo já começa nele', { decMs: m, altura: t.altura });
    turboRecebe.processadorDeCara = true;
  } else if (m > PROC_RUIM_MS && turboRecebe.processadorDeCara) {
    proc.visto = true;
    try { localStorage.removeItem(PROC_CHAVE); } catch { /* sem armazenamento */ }
    turboRecebe.processadorDeCara = false;
    diagJogo.evento('aparelho: o processador também é lento — o turbo volta a começar na placa', { decMs: m, altura: t.altura });
  }
}
function vigiarDecodificador(resumo) {
  const t = resumo?.turbo;
  if (!turboRecebe.ligado || document.hidden || !t || t.decMs == null) return;
  vigiarProcessador(t);
  const dados = { decMs: t.decMs, aceleracao: t.decAjuste || t.aceleracao || null };
  if (t.altura >= 1000) {
    if (!so720() && pesaDemais(aparelho.lentas, t.decMs)) passarPara720(`o decodificador leva mais de ${FRACO_DEC_MS} ms por quadro em 1080p`, dados);
  } else if (t.altura >= 700) {
    const conta = t.decAjuste === 'processador' || performance.now() - turboLigouEm > DEC_GRACA_MS;
    if (conta && !so540() && pesaDemais(aparelho.lentas720, t.decMs)) passarPara540(`o decodificador leva mais de ${FRACO_DEC_MS} ms por quadro em 720p`, dados);
  }
}

const turboVolta = new TurboVolta({
  ligar: () => {
    turboRecebe.depoisDaFalha = { kbps: turboRecebe.ultimaFalha?.bandaKbps || 3000 };
    ligarTurbo();
  },
  pode: () => !!jogandoLa && !!opcoesJogo.get('turbo') && !turboRecebe.ligado && !(rttDoDono?.ms > 250),
  onEvento: (texto, dados) => diagJogo.evento(texto, dados),
});
// a cada amostra (2 s): a ida e volta de agora e o automático
function amostraDoAuto(resumo) {
  if (!jogandoLa || !resumo) return;
  const qps = resumo.fpsFinal ?? resumo.turbo?.qps ?? resumo.naTela;
  if (qps != null) Object.assign(ultimoQps, { valor: qps, em: performance.now() });
  if (resumo.rttMs != null) {
    const dono = jogandoLa.key.split('~')[0];
    rttDoDono = { dono, ms: resumo.rttMs };
    // ligou sem saber a ida e volta, e ela é longa: o canal com a vida curta perde o que precisa ir de novo
    const vida = vidaDoCanal(vidaPedida, resumo.rttMs);
    if (turboRecebe.ligado && !vidaAjustada && vida != null && vida > turboRecebe.vidaMs * 1.5 && resumo.rttMs > 120) {
      vidaAjustada = true;
      diagJogo.evento('turbo: canal com mais tempo para quem está longe', { rttMs: resumo.rttMs, vidaMs: vida });
      ligarTurbo();
    }
  }
  // o turbo que voltou já dura: o próximo ligar não precisa mais começar por baixo
  if (turboRecebe.depoisDaFalha && turboRecebe.ligado && performance.now() - turboVolta.ligouEm > 60_000) turboRecebe.depoisDaFalha = null;
  vigiarDecodificador(resumo);
  turboAuto.amostra(resumo, document.hidden);
  turboVolta.amostra(resumo, document.hidden);
  verCaminho(resumo);
  verLonge(resumo);
  vigiarFilaVideo(resumo);
  conferirPrevisto(resumo);
}
// O navegador trocou de caminho sozinho (2026-11-25: de 8 para 50 ms, duas vezes): guarda os caminhos que havia e, se o
// novo é bem mais lento, procura outro uma vez por jogo.
const vigiaCaminho = { par: null, rtt: [], procurou: false };
function verCaminho(resumo) {
  const par = resumo.conexao?.par;
  const rtt = resumo.rttMs;
  if (!par || rtt == null) return;
  const v = vigiaCaminho;
  if (v.par && v.par !== par) {
    const antes = v.rtt.length ? [...v.rtt].sort((a, b) => a - b)[v.rtt.length >> 1] : null;
    const dono = jogandoLa.key.split('~')[0];
    v.troca = { antes, desde: performance.now() };
    Promise.resolve(rtc?.caminhosDe(dono)).then((caminhos) => diagJogo.evento('os caminhos na hora da troca', { antesMs: antes, caminhos })).catch(() => {});
    v.rtt = [];
  }
  v.par = par;
  v.rtt.push(rtt);
  if (v.rtt.length > 10) v.rtt.shift();
  if (!v.troca || v.procurou || v.troca.antes == null || v.rtt.length < 4) return;
  const agora = [...v.rtt].sort((a, b) => a - b)[v.rtt.length >> 1];
  if (agora > v.troca.antes * 2.5 && agora > v.troca.antes + 25) {
    v.procurou = true;
    diagJogo.evento('o caminho novo é bem mais lento: procurando outro', { antesMs: v.troca.antes, agoraMs: agora });
    rtc?.procurarCaminho(jogandoLa.key.split('~')[0]);
  }
  v.troca = null;
}
// O direto longe no jogo (2026-12-04: Ueue jogou a ~260 ms e o rodrigo, à noite, a 277 ms, os dois pelo direto; em 03/12
// o TURN do rodrigo dava 65 ms). O direto acima de LONGE_MS por ~20 s (10 amostras): experimenta o TURN uma vez por jogo
// e fica nele só se a ida e volta cair com folga; senão volta ao direto.
// O vídeo normal com a fila crescendo sem parar (2026-12-04 21:00, TV Samsung/Tizen no /jogar: o turbo recusou o
// 1080p, o vídeo normal voltou a 1080p e o buffer foi de 450 ms a 11,8 s em 1 min, decodificando a 40–90 ms, 12–23 qps).
// 4 s com a fila acima de FILA_VIDEO_MS: decodificador lento → 720p (o PC manda o vídeo normal com menos linhas,
// avisarModo); já em 720p ou a culpa não é dele → refaz a conexão (zera a fila), até 2 vezes por jogo.
const FILA_VIDEO_MS = 600;
const filaVideo = { ruim: 0, refeitas: 0, em: 0 };
function vigiarFilaVideo(resumo) {
  if (turboRecebe.ligado || document.hidden || !jogandoLa) return void (filaVideo.ruim = 0);
  filaVideo.ruim = (resumo.bufferMs ?? 0) > FILA_VIDEO_MS ? filaVideo.ruim + 1 : 0;
  if (filaVideo.ruim < 2 || performance.now() - filaVideo.em < 10_000) return;
  filaVideo.ruim = 0;
  filaVideo.em = performance.now();
  const dados = { bufferMs: resumo.bufferMs, decMs: resumo.decMs, qps: resumo.naTela, altura: resumo.altura };
  if (!so720() && (resumo.decMs ?? 0) > 14) return passarPara720('a fila do vídeo normal não baixa', dados);
  if (filaVideo.refeitas >= 2) return;
  if (rtc?.refazer(jogandoLa.key.split('~')[0], 'a fila do vídeo normal não baixa')) {
    filaVideo.refeitas++;
    diagJogo.evento('fila do vídeo normal alta: conexão refeita', dados);
  }
}
// 120 desde 2026-12-06: o João vitor jogou 24 min pelo direto a ~135 ms (abaixo dos 150 de antes, sem experimentar);
// pelo TURN o João Paulo foi de 159 a 44 ms. O TURN só fica se ganhar com folga (experimentarTurn).
const LONGE_MS = 120;
const vigiaLonge = { rtt: [], tentou: false };
const mediana = (v) => (v.length ? [...v].sort((a, b) => a - b)[v.length >> 1] : null);
function verLonge(resumo) {
  const v = vigiaLonge;
  const rtt = resumo.rttMs;
  if (v.tentou || rtt == null || document.hidden || testeJoga.testando || !jogandoLa) return;
  if (resumo.conexao?.relay) { v.rtt = []; return; } // já pelo TURN
  v.rtt.push(rtt);
  if (v.rtt.length > 10) v.rtt.shift();
  if (v.rtt.length < 10) return;
  const diretoMs = mediana(v.rtt);
  if (diretoMs <= LONGE_MS) return;
  v.tentou = true;
  experimentarTurn(jogandoLa.key, Math.round(diretoMs)).catch(() => {});
}
async function experimentarTurn(key, diretoMs) {
  const dono = key.split('~')[0];
  if (!rtc?.usarCaminho(dono, 'turn')) return void diagJogo.evento('direto longe: sem TURN para experimentar', { diretoMs });
  diagJogo.evento('direto longe: experimentando o TURN', { diretoMs });
  const foi = await esperarRota(dono, true);
  if (jogandoLa?.key !== key) return;
  if (!foi) {
    rtc.usarCaminho(dono, 'auto');
    return void diagJogo.evento('direto longe: o TURN não ligou', { diretoMs });
  }
  // a ida e volta pelo TURN: a da conexão, já assentada, por ~6 s
  await new Promise((ok) => setTimeout(ok, 2000));
  const rtts = [];
  for (let i = 0; i < 12; i++) {
    const c = await Promise.resolve(rtc?.caminhoPara(dono)).catch(() => null);
    if (jogandoLa?.key !== key) return;
    if (c?.relay && c.rttMs != null) rtts.push(c.rttMs);
    await new Promise((ok) => setTimeout(ok, 500));
  }
  const turnMs = mediana(rtts);
  const fica = turnMs != null && turnMs < diretoMs * 0.75 && turnMs < diretoMs - 40;
  diagJogo.evento(fica ? 'direto longe: o TURN é mais rápido, fica nele' : 'direto longe: o TURN não ganha, volta ao direto', { diretoMs, turnMs: turnMs != null ? Math.round(turnMs) : null });
  if (!fica) {
    rtc.usarCaminho(dono, 'auto');
    await esperarRota(dono, false);
  }
  if (jogandoLa?.key === key) aplicarBuffer();
}
// ---------------------------------------------------------------- o teste da conexão antes do turbo (turbo-teste.js)
const memoriaTeste = new MemoriaTeste();
let pulouTesteEm = 0; // o "pular" do painel: o teste de segundo plano que acabou assim não roda de novo no jogo
const painelTeste = new PainelTeste({ dentro: () => $('#focus'), onPular: () => { pulouTesteEm = Date.now(); memoriaTeste.marcarPulado(fundo?.quem || jogandoLa?.dono || jogandoLa?.key.split('~')[0]); testeJoga.pular(); }, onEvento: (texto, dados) => diagJogo.evento(texto, dados) });
// onde o teste está (para a entrada e o aviso sobre a imagem)
const PCT_ETAPA = { resposta: 8, direto: 25, turn: 55, imagem: 80, fim: 100 };
const diagAgora = { etapa: null, texto: '', pct: null };
let ultimoDiag = null; // o resumo do último teste que terminou ("caminho direto · Turbo da TV")
const testeJoga = new TesteJoga({
  abrir: (id) => rtc?.abrirTeste(id) ?? null,
  caminho: (id) => rtc?.caminhoPara(id) ?? null,
  caminhos: (id) => rtc?.caminhosDe(id) ?? null,
  sonda: (sinal) => rtc?.sondaTurn(sinal) ?? null,
  onProgresso: (p) => {
    if (p.etapa) Object.assign(diagAgora, { etapa: p.etapa, pct: Math.max(diagAgora.pct || 0, PCT_ETAPA[p.etapa] ?? 0) });
    diagAgora.texto = p.texto || '';
    painelTeste.progresso(p);
    mostrarDiagFundo();
  },
  onVivo: (v) => painelTeste.vivo(v),
  onEvento: (texto, dados) => diagJogo.evento(texto, dados),
});
const resumoDoTeste = (r) => `${r.rota === 'turn' ? 'pelo servidor' : 'caminho direto'} · ${MODOS.find((p) => p.id === r.modo)?.nome || 'Turbo'}`;
// o painel grande do teste, só com o jogo ligado
let esperandoFundo = false;
function painelSeTestando() {
  if (!testeJoga.testando || !controle.jogo || painelTeste.el) return;
  painelTeste.mostrar(esperandoFundo ? { titulo: 'Finalizando o diagnóstico da conexão', texto: 'Ele começou enquanto você entrava. Falta pouco.' } : undefined);
  if (diagAgora.etapa) painelTeste.progresso({ etapa: diagAgora.etapa, texto: diagAgora.texto });
}

// ---------------------------------------------------------------- dados móveis (aviso-dados-moveis.js)
// Pedido de 2026-12-01: nos dados móveis (4G/5G) o aviso vermelho aparece antes do diagnóstico; a pessoa troca para
// o Wi-Fi ou segue sem garantia. No jogo, sair do Wi-Fi mostra uma faixa.
const avisoRede = new AvisoDadosMoveis({ onEvento: (texto, dados) => diagJogo.evento(texto, dados), noJogo: () => !!controle.jogo });
// O teste mede a banda até onde ela interessa (2026-12-01: 20–30 s num caminho bom, 50–80 s num ruim, a maior
// parte subindo a 16–26 Mbps): o celular fraco joga em 720p (até 8 Mbps lá) e nos dados móveis não vale gastar a
// franquia; o celular bom não precisa de mais que 12 Mbps na tela pequena.
const TOPO_720 = 8000;
const TOPO_CELULAR = 12_000;
// O teste curto (~4 s, turbo-teste.js planoCurto): pedido de 2026-12-01, "no máximo 5 segundos". O "Testar a conexão"
// das Opções continua com o completo (rampa, confirmação, codecs e TURN).
const TESTE_CURTO = true;
const topoDoTeste = () => (so720() || nosDadosMoveis() ? TOPO_720 : isTouch ? TOPO_CELULAR : null);

// ---------------------------------------------------------------- o teste em segundo plano
// Pedido de 2026-11-27: o diagnóstico roda enquanto a pessoa faz o login (a página entra como "Visitante", ver
// visitar) ou assiste antes de apertar o Modo jogo. Quem entra rápido e aperta o Modo jogo vê "finalizando o
// diagnóstico" (testarConexao espera este); quem demora já encontra o caminho e o modo escolhidos e guardados
// (memoriaTeste, que vale o dia todo neste aparelho). Assistindo a vez de outra pessoa, não roda: o PC do jogo para a
// imagem para quem testa.
const tentouFundo = new Map(); // quem -> { n, em }
async function diagnosticoFundoTalvez() {
  if (fundo || testeJoga.testando || entrando || controle.jogo || !st.entrou || !rtc || document.hidden) return;
  const a = st.alvo;
  if (!a || !jogavel()) return;
  // nos dados móveis: primeiro o aviso; trocou para o Wi-Fi ou seguiu, a próxima volta (1,5 s) testa
  if (avisoRede.precisa()) { avisoRede.pedir(); return; }
  if (avisoRede.aberto) return;
  const naEntrada = !$('#entrada').hidden;
  if (!naEntrada && (soVerLan() || (st.lan && !podeJogarLan(maquinaDaTela(a.sh))))) return;
  const dono = a.u.id;
  const quem = a.u.name;
  const t = tentouFundo.get(quem);
  if (t && (t.n >= 2 || Date.now() - t.em < 60_000)) return;
  const rede = await Promise.resolve(rtc.caminhoPara(dono)).catch(() => null);
  if (!rede || fundo || testeJoga.testando || controle.jogo || st.alvo?.sh.key !== a.sh.key) return;
  const valeu = memoriaTeste.valido(quem, rede) || memoriaTeste.doDia(quem, rede);
  if (valeu) {
    ultimoDiag ||= resumoDoTeste(valeu);
    return;
  }
  if (memoriaTeste.pulouHoje(quem)) return; // pulado hoje: não volta sozinho
  tentouFundo.set(quem, { n: (t?.n || 0) + 1, em: Date.now() });
  diagnosticarFundo(a.sh.key, quem, dono, naEntrada);
}
setInterval(() => { diagnosticoFundoTalvez().catch(() => {}); }, 1500);

function diagnosticarFundo(key, quem, dono, naEntrada) {
  const f = { quem, key, naEntrada, desde: performance.now() };
  fundo = f;
  Object.assign(diagAgora, { etapa: null, texto: 'Começando…', pct: 2 });
  fundoDaEntrada(!$('#entrada').hidden); // a imagem do fundo sai enquanto testa
  mostrarDiagFundo();
  const s = () => Math.round((performance.now() - f.desde) / 100) / 10;
  f.promessa = (async () => {
    let r = null;
    try {
      codecsDoTeste ??= await codecsDaqui(['avc1.640033', 'avc1.4d0033', 'avc1.42e033', 'avc1.42001f'], ['hvc1.1.6.L123.B0']);
      if (rtc?.usarCaminho(dono, 'auto')) await esperarRota(dono, false);
      const rede0 = await Promise.resolve(rtc?.caminhoPara(dono)).catch(() => null);
      diagJogo.marcar('teste da conexão em segundo plano: começou', { naEntrada, quem, rede: tipoDeRede(), topoKbps: topoDoTeste() });
      r = await testeJoga.rodar(key, { codecs: codecsDoTeste, padrao: PRESET_TV.id, rapido: 16, tudo: false, toque: false, topoKbps: topoDoTeste(), curto: TESTE_CURTO });
      if (r.tetoParcialKbps) memoriaTeste.guardarParcial(quem, r.tetoParcialKbps);
      if (r.erro) {
        diagJogo.marcar('teste da conexão em segundo plano: não terminou', { erro: r.erro, s: s() });
        r = null;
      } else {
        memoriaTeste.guardar(quem, r, rede0 || await Promise.resolve(rtc?.caminhoPara(dono)).catch(() => null));
        ultimoDiag = resumoDoTeste(r);
        autoMostra.teste = textoDoResultado(r);
        marcarPresets(document);
        diagJogo.marcar('teste da conexão em segundo plano: pronto', { s: s(), rota: r.rota, modo: r.modo, tetoKbps: r.tetoKbps, codec: r.codec, trocarRota: !!r.trocarRota, nota: r.nota?.nota ?? null });
      }
    } catch (err) {
      console.warn('[teste em segundo plano]', err);
      r = null;
    } finally {
      if (fundo === f) fundo = null;
      fundoDaEntrada(!$('#entrada').hidden);
      mostrarDiagFundo();
    }
    return r;
  })();
}

// o andamento na entrada (embaixo do botão) e por cima da imagem, antes do Modo jogo
function mostrarDiagFundo() {
  const testando = !!fundo && testeJoga.testando;
  const pct = diagAgora.pct != null ? ` · ${diagAgora.pct}%` : '';
  const en = $('#en-diag');
  if (en) {
    const html = testando ? `<span class="en-gira" aria-hidden="true"></span>Preparando a conexão com o PS5 enquanto você entra${pct}`
      : ultimoDiag && st.entrou ? `✓ Conexão pronta (${esc(ultimoDiag)})` : '';
    en.hidden = !html;
    if (en.innerHTML !== html) en.innerHTML = html;
  }
  const sobre = $('#jg-diag');
  if (sobre) {
    const ver = testando && $('#entrada').hidden && !controle.jogo;
    sobre.hidden = !ver;
    if (ver) sobre.innerHTML = `<span class="en-gira" aria-hidden="true"></span>Ajustando a conexão com o PS5: a imagem volta em instantes${pct}`;
  }
}
let codecsDoTeste = null;
// espera (até 10 s) a conexão estar pelo TURN (ou direto)
async function esperarRota(dono, turn) {
  for (let i = 0; i < 40; i++) {
    const c = await Promise.resolve(rtc?.caminhoPara(dono)).catch(() => null);
    if (c && c.relay === turn) return true;
    await new Promise((ok) => setTimeout(ok, 250));
  }
  return false;
}
// Testa (ou usa o teste de há pouco, com a conexão parecida) e prepara o turbo. Devolve o resultado ou null.
async function testarConexao(deNovo) {
  const jl = jogandoLa;
  const dono = jl.key.split('~')[0];
  const quem = jl.dono || dono; // o PC do jogo pelo nome: o id muda a cada entrada
  // o de segundo plano ainda rodando (começou no login): espera ele, com o "finalizando" na tela
  const f = fundo;
  let esperou = false;
  if (!deNovo && f && f.quem === quem) {
    esperou = true;
    esperandoFundo = true;
    diagJogo.evento('teste da conexão: esperando o de segundo plano', { etapa: diagAgora.etapa, rodandoS: Math.round((performance.now() - f.desde) / 1000), naEntrada: f.naEntrada });
    painelSeTestando();
    try { await f.promessa; } finally { esperandoFundo = false; }
    painelTeste.fechar();
    if (jogandoLa !== jl) return null;
    if (Date.now() - pulouTesteEm < 5000) {
      diagJogo.evento('teste da conexão: o de segundo plano foi pulado');
      return null;
    }
  }
  const rede = await Promise.resolve(rtc?.caminhoPara(dono)).catch(() => null);
  if (jogandoLa !== jl) return null;
  // uma vez por dia: o de hoje vale (mesmo com a ida e volta diferente); pulado hoje, entra sem testar
  let r = deNovo ? null : memoriaTeste.valido(quem, rede) || memoriaTeste.doDia(quem, rede);
  if (!r && !deNovo && memoriaTeste.pulouHoje(quem)) {
    diagJogo.evento('teste da conexão: pulado hoje, entrando sem testar');
    return null;
  }
  let rede0 = null;
  if (r) {
    diagJogo.evento(esperou ? 'teste da conexão: vale o de segundo plano' : 'teste da conexão: vale o de hoje', { tetoKbps: r.tetoKbps, codec: r.codec, modo: r.modo });
    ultimoDiag ||= resumoDoTeste(r);
    // quem esperou vê o resultado por 2 s
    if (esperou) painelTeste.resultado(r, MODOS.find((p) => p.id === r.modo)?.nome || 'Turbo');
  } else {
    Object.assign(diagAgora, { etapa: null, texto: 'Começando…', pct: 2 });
    codecsDoTeste ??= await codecsDaqui(['avc1.640033', 'avc1.4d0033', 'avc1.42e033', 'avc1.42001f'], ['hvc1.1.6.L123.B0']);
    if (jogandoLa !== jl) return null;
    if (!deNovo && memoriaTeste.porque) diagJogo.evento('teste da conexão: o de há pouco não vale mais', { porque: memoriaTeste.porque });
    // testar de novo com o TURN escolhido antes: primeiro volta ao direto, para comparar os dois
    if (rtc?.usarCaminho(dono, 'auto')) await esperarRota(dono, false);
    if (jogandoLa !== jl) return null;
    rede0 = await Promise.resolve(rtc?.caminhoPara(dono)).catch(() => null); // o teste vale para este caminho direto
    const rodando = testeJoga.rodar(jl.key, { codecs: codecsDoTeste, padrao: PRESET_TV.id, rapido: 16, tudo: deNovo, toque: false, topoKbps: deNovo ? null : topoDoTeste(), curto: TESTE_CURTO && !deNovo });
    painelSeTestando();
    r = await rodando;
    painelTeste.fechar();
    if (r.tetoParcialKbps) memoriaTeste.guardarParcial(quem, r.tetoParcialKbps);
    if (jogandoLa !== jl || r.erro) return null;
    memoriaTeste.guardar(quem, r, rede0 || await Promise.resolve(rtc?.caminhoPara(dono)).catch(() => null));
    ultimoDiag = resumoDoTeste(r);
    if (jogandoLa !== jl) return null;
    painelTeste.resultado(r, MODOS.find((p) => p.id === r.modo)?.nome || 'Turbo');
  }
  if (r.trocarRota && rtc?.usarCaminho(dono, 'turn')) {
    const foi = await esperarRota(dono, true);
    diagJogo.evento('teste da conexão: passando para o TURN', { foi });
    if (jogandoLa === jl) aplicarBuffer();
    if (!foi && jogandoLa === jl) rtc.usarCaminho(dono, 'auto'); // não ligou: volta a valer qualquer caminho
    if (jogandoLa !== jl) return null;
  }
  autoMostra.teste = textoDoResultado(r);
  marcarPresets(document);
  return r;
}
// O teste previu o atraso e as travadas: um minuto depois, o relatório guarda o que deu de verdade (para ajustar o teste)
let previsto = null;
function conferirPrevisto(resumo) {
  const p = previsto;
  if (!p || !turboRecebe.ligado || document.hidden) return;
  const passou = performance.now() - p.desde;
  if (passou < 8000) return;
  // travadas da fonte (o PS5 perdendo imagem até o PC de lá, inclusive a que aparece na amostra seguinte) não são da conexão
  const fonte = foraDoModo(resumo) === 'fonte' || (p.fonteAntes && resumo.ritmo?.travadas?.length > 0);
  p.fonteAntes = foraDoModo(resumo) === 'fonte';
  if (fonte) p.daFonte = (p.daFonte || 0) + (resumo.ritmo?.travadas?.length || 0);
  p.am.push({ atraso: resumo.atrasoMs, qps: resumo.fpsFinal, travadas: fonte ? 0 : resumo.ritmo?.travadas?.length || 0, tremido: resumo.turbo?.viagemP90 != null ? resumo.turbo.viagemP90 - resumo.turbo.viagemMs : null });
  if (passou < 68_000) return;
  previsto = null;
  const med = (k) => { const v = p.am.map((a) => a[k]).filter((x) => x != null).sort((a, b) => a - b); return v.length ? Math.round(v[v.length >> 1] * 10) / 10 : null; };
  const realMin = Math.round((p.am.reduce((n, a) => n + a.travadas, 0) / (p.am.length / 30)) * 10) / 10;
  // bem pior que o previsto: só anota (o teste não volta sozinho no mesmo dia; "Testar de novo" nas Opções roda)
  if (realMin > Math.max(10, (p.travadasMin || 0) * 3)) diagJogo.evento('teste da conexão: o jogo saiu pior que o previsto', { travadasMin: realMin });
  diagJogo.evento('teste da conexão: previsto x real', { previsto: { atrasoMs: p.atrasoMs, travadasMin: p.travadasMin }, real: { atrasoMs: med('atraso'), qps: med('qps'), tremidoMs: med('tremido'), travadasMin: realMin, travadasDaFonte: p.daFonte || 0 } });
}
// Entrar no turbo: com o Automático, primeiro o teste; sem ele (versão antiga lá, pulado, sem conexão), direto
let entrando = false;
async function entrarNoTurbo(deNovo = false) {
  const jl = jogandoLa;
  if (!jl || entrando === jl) return;
  entrando = jl;
  let r = null;
  try {
    turboRecebe.teste = null;
    // nos dados móveis: o aviso antes de tudo (trocou para o Wi-Fi: o teste de hoje, feito nos dados, não vale mais)
    if (avisoRede.precisa() || avisoRede.aberto) {
      turboRecebe.desligar();
      await avisoRede.pedir();
      if (jogandoLa !== jl) return;
    }
    if (turboAuto.ligado || deNovo) {
      turboVolta.parar();
      turboAuto.parar();
      turboRecebe.desligar();
      r = await testarConexao(deNovo);
    }
  } catch (err) {
    console.warn('[teste]', err);
  } finally {
    if (entrando === jl) entrando = false;
  }
  if (jogandoLa !== jl || !opcoesJogo.get('turbo')) return;
  if (r) turboRecebe.teste = { tratar: !!r.tratar, tetoKbps: r.livre && r.rota !== 'turn' ? null : r.tetoKbps, livre: !!r.livre && r.rota !== 'turn', codec: r.codec, turn: r.rota === 'turn', bom: !!r.confirmou };
  else {
    // sem teste (pulado): o que um teste pulado de hoje chegou a medir já diz quanto o caminho leva
    const parcial = memoriaTeste.parcial(jl.dono || jl.key.split('~')[0]);
    if (parcial) {
      turboRecebe.teste = { tetoKbps: parcial };
      diagJogo.evento('turbo: começando no que o teste pulado mediu', { tetoKbps: parcial });
    }
  }
  previsto = r?.previsto ? { ...r.previsto, desde: performance.now(), am: [], quem: jl.dono || jl.key.split('~')[0] } : null;
  if (r && turboAuto.ligado && opcoesJogo.get('preset') !== modoDoAparelho(r.modo)) aplicarPreset(modoDoAparelho(r.modo), so720() ? 'teste da conexão (aparelho só em 720p)' : 'teste da conexão');
  if (!turboRecebe.ligado) ligarTurbo();
  if (!turboAuto.ligado) return;
  if (r) turboAuto.comecarCom(modoDoAparelho(r.modo));
  else turboAuto.comecar();
}
document.addEventListener('click', (e) => {
  const el = e.target.closest?.('[data-testar]');
  if (!el) return;
  el.blur();
  if (!opcoesJogo.get('turbo')) return void toast('O teste roda com o modo turbo: ligue o Automático ou o Modo turbo.', 'info', 5000);
  if (jogandoLa) return void entrarNoTurbo(true);
  // Fora do modo jogo (as Opções só abrem com o mouse solto): este clique liga o modo jogo e o teste roda na
  // entrada, mesmo pulado hoje. Antes o botão só dizia para ligar o modo jogo, e dentro dele não dava para
  // clicar no botão (pedido do usuário, 2026-11-30: quem pulou o teste queria fazer de novo)
  testarNaEntrada = performance.now();
  $('#jogo-op-pop').hidden = true;
  alternarJogo();
});
// o "Testar a conexão" clicado fora do modo jogo: vale para a entrada que ele mesmo pediu (alguns segundos)
let testarNaEntrada = 0;
const TESTAR_NA_ENTRADA_MS = 15_000;

let vidaPedida = TTL_MS;
let vidaAjustada = false;
function autoDesligado() { // escolheu à mão
  if (!turboAuto.ligado) return;
  turboAuto.desligar();
  mostrarAuto();
}

// a grade completa (720p/1080p) fica no Avançado; o Automático e o Testar a conexão já estão no topo do menu
$('#op-presets-av').insertAdjacentHTML('afterbegin', htmlPresets(PRESET_TV));
$('#op-presets-av').querySelectorAll('.jp-auto, [data-testar]').forEach((el) => el.remove());
$('#op-presets-av .jp-tit').textContent = 'Todos os modos';
mostrarAuto();
marcarPesados();
document.addEventListener('click', (e) => {
  const el = e.target.closest?.('[data-preset]');
  if (!el) return;
  if (el.dataset.preset === 'auto') {
    if (!turboAuto.ligado) {
      const primeiro = turboAuto.modos[0];
      if (opcoesJogo.get('preset') !== primeiro) aplicarPreset(primeiro, 'automático');
      turboAuto.ligar(!!jogandoLa);
    }
    mostrarAuto();
    el.blur();
    return;
  }
  autoDesligado();
  const n = Number(el.dataset.preset) || 0;
  if (n !== (opcoesJogo.get('preset') || 0)) aplicarPreset(n);
  else marcarPresets(document);
  el.blur();
});
opcoesJogo.ouvir((k, v) => {
  if (!aplicandoPreset && OPCOES_DO_PRESET.includes(k)) autoDesligado();
  if (!aplicandoPreset && OPCOES_DO_PRESET.includes(k) && opcoesJogo.get('preset')) {
    aplicandoPreset = true;
    try { opcoesJogo.setVarios({ preset: 0 }); } finally { aplicandoPreset = false; }
    diagJogo.evento('preset: manual (opção mudada à mão)', { [k]: v });
  }
  if (k === 'preset') {
    marcarPresets(document);
    $('#jg-nitidez').checked = comRealce();
    $('#jg-tratamento').checked = comTratamento();
  }
  if (k === 'liso') aplicarBuffer();
  else if (k === 'turboLiso') turboRecebe.liso = v;
  else if (k === 'rapido') {
    avisarModo();
    if (turboRecebe.ligado) ligarTurbo();
  } else if (k === 'turbo' && jogandoLa) {
    if (v) ligarTurbo();
    else {
      turboVolta.parar();
      turboRecebe.desligar();
    }
  } else if (k === 'selo') mostrarSelo();
  else if (k === 'avisos') mostrarLegenda(layoutLegenda);
  else if (k === 'menuAuto' && jogandoLa) controle.cursorLivre(jogandoLa.key, v ? jogandoLa.cursorLivre : false);
  else if (k === 'preencher') document.body.classList.toggle('jogo-preencher', !!v);
  else if (k === 'tela') document.body.dataset.jogoTela = v;
  for (const el of $$('#jogo-op-pop [data-op]')) el.checked = !!opcoesJogo.get(el.dataset.op);
});
document.body.classList.toggle('jogo-preencher', !!opcoesJogo.get('preencher'));
// celular: Tela toda / Com faixas / Sem bordas, no painel do controle de toque (style.css body.toque-jogo[data-jogo-tela])
document.body.dataset.jogoTela = opcoesJogo.get('tela');

function aplicarBuffer() {
  if (!jogandoLa || !video.srcObject) return;
  const liso = opcoesJogo.get('liso');
  diagJogo.evento(liso ? `buffer de ${LISO_MS} ms (imagem mais lisa)` : 'buffer mínimo', rtc?.baixaLatencia(video.srcObject, true, liso ? LISO_MS : 0));
}
function avisarModo() {
  // alt: o aparelho que não dá conta do 1080p (so720/so540) pede o vídeo normal menor também (rtc.linhasPedidas lá),
  // não só o turbo (a TV Samsung de 04/12 caiu do turbo e o vídeo normal veio a 1080p)
  const alt = so540() ? 576 : so720() ? 720 : null;
  if (jogandoLa) controle.mandar(jogandoLa.key, { t: 'modo', jogo: true, rapido: !!opcoesJogo.get('rapido'), vibra: padVirtual.podeVibrar(), ds: !!touchpad.ligado, ...(alt ? { alt } : {}) });
}
addEventListener('gamepadconnected', () => avisarModo());
addEventListener('gamepaddisconnected', () => avisarModo());

// A placa de vídeo, para o relatório: lida com a página à toa, e não no clique do Modo jogo (criar um
// contexto WebGL trava a página). O relatório recebe algo que responde como um contexto.
let nomePlaca = null;
function lerPlaca() {
  const gl = document.createElement('canvas').getContext('webgl');
  if (!gl) return;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  nomePlaca = gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  // Placa de celular (ou nenhuma) no vídeo normal: só H.264, como na TV. 2026-12-05, Matheus num tablet Mali-G57
  // com o navegador em modo computador (UA "X11; Linux x86_64"): assistindo vinha H.264 e ia bem; jogando, o
  // vídeo normal de jogo veio em H.265, o aparelho "decodificava" 60 qps e mostrava tela verde. O recuo do
  // codecSeguroJogo só age quando nada decodifica, e não pegou. Pela placa, não pelo UA (o dele nem diz Android).
  semHevcPelaPlaca();
  medirH265();
  avisarSemPlaca();
}
// O navegador sem a placa de vídeo (2026-12-05, Matheus_yuri: Chrome com o "Microsoft Basic Render Driver" no mesmo
// PC que, noutro navegador, tem uma RX 6600M): jogou a ~7 qps com 490–650 ms de atraso, o turbo recusado em todas as
// acelerações. Nada daqui conserta: só a pessoa ligando a aceleração (ou usando outro navegador). Avisa e repete ao
// entrar no jogo.
const SEM_PLACA = /Basic Render|SwiftShader|llvmpipe/i;
let semPlacaAvisadoEm = 0;
function avisarSemPlaca() {
  if (EH_TV || !SEM_PLACA.test(String(nomePlaca || ''))) return;
  if (jogandoLa) diagJogo.evento('aparelho: navegador sem aceleração de vídeo (aviso mostrado)', { placa: String(nomePlaca).slice(0, 80) });
  if (Date.now() - semPlacaAvisadoEm < 120_000) return;
  semPlacaAvisadoEm = Date.now();
  const chrome = /Chrome|Edg\//.test(navigator.userAgent);
  toast(chrome
    ? 'Seu navegador está sem aceleração de vídeo: a imagem vai travar. Abra as Configurações → Sistema, ligue "Usar aceleração de hardware" e reinicie o navegador (ou atualize o driver da placa de vídeo).'
    : 'Seu navegador está sem aceleração de vídeo: a imagem vai travar. Ligue a aceleração de hardware nas configurações ou use o Chrome.',
  'warn', 25_000);
}
// chamada quando a placa é lida e quando o rtc nasce (o que vier por último decide)
function semHevcPelaPlaca() {
  if (EH_TV || !rtc || rtc.semHevc || !PLACA_SEM_HEVC.test(String(nomePlaca || ''))) return;
  rtc.semHevc = true;
  diagJogo.evento('vídeo normal só em H.264 (placa de celular ou sem placa)', { placa: String(nomePlaca).slice(0, 80) });
}
setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(lerPlaca, { timeout: 5000 }) : lerPlaca()), 1500);
const placaLida = { getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 0 }), getParameter: () => nomePlaca };

function jogoLa(v, key) {
  turboVolta.parar();
  turboAuto.parar();
  // o de segundo plano segue (entrando no jogo, testarConexao espera por ele; saindo, ele termina e fica guardado)
  if (!fundo) testeJoga.pular('saiu do jogo');
  if (jogandoLa) rtc?.usarCaminho(jogandoLa.key.split('~')[0], 'auto'); // o TURN escolhido vale só para o jogo
  comando.turnEm = null;
  Object.assign(vigiaCaminho, { par: null, rtt: [], procurou: false });
  Object.assign(vigiaLonge, { rtt: [], tentou: false });
  Object.assign(filaVideo, { ruim: 0, refeitas: 0, em: performance.now() });
  previsto = null;
  painelTeste.fechar();
  turboRecebe.desligar();
  turboRecebe.depoisDaFalha = null;
  vidaAjustada = false;
  if (jogandoLa) {
    diagJogo.evento('buffer normal de volta', rtc?.baixaLatencia(video.srcObject, false));
    jogandoLa = null;
    diagJogo.parar();
  }
  if (!v) {
    mostrarAuto();
    return void mostrarSelo();
  }
  esquecerJogo();
  // o automático começa no modo que deu certo da última vez nesta página
  if (turboAuto.ligado && opcoesJogo.get('turbo') && opcoesJogo.get('preset') !== modoDoAparelho(turboAuto.inicial)) aplicarPreset(modoDoAparelho(turboAuto.inicial), 'automático');
  const t = acharTela(key);
  jogandoLa = { key, video: v, cursorLivre: false, dono: t?.u.name ?? null, maquina: maquinaDaTela(t?.sh) };
  const op = (k) => opcoesJogo.get(k);
  zerarOlhoTela();
  diagJogo.comecar('joga', {
    gl: placaLida,
    video: v,
    extra: { pagina: 'jogar', receita: 'tv', ...aparelhoExtra(), semHevc: !!rtc?.semHevc, h265: h265DoAparelho(), dualsense: ajustes.dualsense, nitidez: comRealce(), canal: CANAL_CONFIAVEL ? 'confiável' : 'com prazo', janelaDoJogo: t?.sh.titulo ?? null, toque: false, opcoes: { liso: op('liso'), menuAuto: op('menuAuto'), giro: false, rapido: op('rapido'), turbo: op('turbo'), turboLiso: op('turboLiso'), preset: op('preset') } },
  });
  aplicarBuffer();
  mostrarSelo();
  avisarModo();
  avisarSemPlaca();
  const testar = testarNaEntrada && performance.now() - testarNaEntrada < TESTAR_NA_ENTRADA_MS;
  testarNaEntrada = 0;
  if (op('turbo')) entrarNoTurbo(testar);
}

function mostrarSelo(r = null) {
  const el = $('#jogo-selo');
  el.hidden = !(jogandoLa && opcoesJogo.get('selo'));
  if (el.hidden) return;
  if (!r) return void (el.textContent = 'medindo…');
  const q = (v) => (v != null ? Math.round(v) : '–');
  const atraso = r.atrasoMs != null ? `${Math.round(r.atrasoMs)} ms` : '–';
  const mbps = r.kbps != null ? (r.kbps / 1000).toFixed(1) : '–';
  const imagem = r.turbo?.pontaMs != null ? ` (imagem ${Math.round(r.turbo.pontaMs)} ms)` : '';
  const trancos = r.ritmo ? ` · <span class="${r.ritmo.trancos > 2 ? 'ruim' : ''}">${r.ritmo.trancos} trancos</span>` : '';
  const liso = r.turbo?.liso ? ` · liso ${Math.round(r.turbo.liso.alvoMs)} ms` : '';
  const p5 = jogandoLa.ps5;
  const origem = p5 ? `PS5 ${q(p5.manda)}${p5.lossless != null ? ` → Lossless (OBS) ${q(p5.lossless)}` : ''} → aqui ` : '';
  const lsx = Number(opcoesJogo.get('lossless')) || 0;
  const comLs = lsx && r.fpsFinal != null ? ` · com o Lossless ×${lsx} ≈ ${Math.round(r.fpsFinal * lsx)} qps` : '';
  el.innerHTML = `${turboRecebe.ligado ? '<b>turbo</b> · ' : ''}${origem}<span class="${r.fpsFinal != null && r.fpsFinal < 50 ? 'ruim' : ''}">${q(r.fpsFinal)} qps</span>${comLs}${trancos} · ${r.altura ? `${r.altura}p` : ''} · ~${atraso}${imagem}${liso} · ${mbps} Mbps${r.motivo ? ` · <span class="ruim">${esc(r.motivo)}</span>` : ''}
<span class="${r.culpa ? 'ruim' : ''}">${esc(linhaDaCulpa(r.culpa, diagJogo.sessao?.culpas))}</span>`;
}

// "sumiu" só com 2 amostras seguidas (~4 s) sem som: nos relatórios de 04/12 ele disparava no 1º segundo de quase
// toda sessão e voltava no seguinte (o som do turbo ainda ligando), 21 alarmes falsos num dia
let somSumiu = false;
let somNenhum = 0;
function vigiarSom(r) {
  if (!r) return;
  const por = r.turbo?.som?.ativo && r.turbo.som.pps > 0 ? 'turbo' : r.somWebrtc?.pps > 0 ? 'vídeo normal' : 'nenhum';
  r.somPor = por;
  somNenhum = por === 'nenhum' ? somNenhum + 1 : 0;
  if (!somSumiu && somNenhum >= 2) {
    somSumiu = true;
    diagJogo.evento('o som do jogo sumiu (nem turbo nem vídeo normal)', { turbo: r.turbo?.som ?? null, webrtc: r.somWebrtc });
  } else if (somSumiu && por !== 'nenhum') {
    somSumiu = false;
    diagJogo.evento(`o som do jogo voltou (${por})`);
  }
}

// Tela verde, preta ou parada com os quadros chegando, e o codec do vídeo normal mudando: vira evento (uma vez por
// vez que começa), com o que estava ligado. Pedido de 2026-12-05 (Matheus, tablet Mali-G57 com tela verde).
const olhoTela = { verde: 0, preta: 0, parada: 0, avisou: new Set(), codec: null, turboVerde: 0 };
// O turbo com pedaços da tela em verde puro (o decodificador soltando Y/U/V zerados): no Paulo (2026-12-05, Android 10,
// Mali-G57, Samsung Internet) era 25–80% da tela, com o resto do jogo aparecendo — o "tela verde" acima (metade sem
// contraste) não pegava. Grama de jogo não conta (olharImagem só soma o verde com vermelho e azul quase zero).
// Duas amostras seguidas (~4 s): o turbo pede um quadro-chave e, de novo no processador, volta à placa (turbo.js
// telaVerde) e o aparelho fica marcado por FRACO_DIAS para não começar mais no processador.
const VERDE_CHAVE = 'jogar-dec-verde';
try { turboRecebe.semProcessador = ANDROID && Number(localStorage.getItem(VERDE_CHAVE)) > Date.now(); } catch { /* sem armazenamento */ }
function olharTurboVerde(im) {
  const verde = turboRecebe.ligado && im.fonte === 'turbo' && (im.verdePct >= 25 || im.verdeEmbaixoPct >= 50);
  olhoTela.turboVerde = verde ? olhoTela.turboVerde + 1 : 0;
  if (olhoTela.turboVerde < 2) return;
  olhoTela.turboVerde = 0;
  const antes = turboRecebe.semProcessador;
  if (!turboRecebe.telaVerde()) return;
  if (!antes && turboRecebe.semProcessador) {
    turboRecebe.processadorDeCara = false;
    try {
      localStorage.setItem(VERDE_CHAVE, String(Date.now() + FRACO_DIAS * 86_400_000));
      localStorage.removeItem(PROC_CHAVE);
    } catch { /* sem armazenamento */ }
  }
}
function vigiarImagem(r) {
  const im = r?.imagem;
  const codec = String(r?.codec || '').split(';')[0].replace('video/', '') || null;
  if (codec && codec !== olhoTela.codec) {
    if (olhoTela.codec) diagJogo.evento(`vídeo normal: codec ${olhoTela.codec} → ${codec}`, { turbo: !!turboRecebe.ligado, semHevc: !!rtc?.semHevc, decodificador: r.decodificador ?? null, placa: r.placa ?? null });
    olhoTela.codec = codec;
  }
  if (!im || im.vazia || im.erro) return;
  const qps = r.turbo?.qps ?? r.naTela ?? r.decodificado ?? 0;
  const contar = (k, sim, texto) => {
    olhoTela[k] = sim ? olhoTela[k] + 1 : 0;
    if (sim && olhoTela[k] === 2 && !olhoTela.avisou.has(k)) {
      olhoTela.avisou.add(k);
      diagJogo.evento(texto, { ...im, qps, codec, turbo: !!turboRecebe.ligado, preset: r.preset ?? null, decodificador: r.decodificador ?? null, turboDec: r.turbo ? { acel: r.turbo.aceleracao, ajuste: r.turbo.decAjuste, codec: r.turbo.codec } : null });
    }
    if (!sim && olhoTela[k] === 0 && olhoTela.avisou.has(k) && k !== 'parada') {
      olhoTela.avisou.delete(k);
      diagJogo.evento(`${texto}: voltou ao normal`);
    }
  };
  contar('verde', (im.verdePct >= 50 && im.contraste < 25) || im.verdeEmbaixoPct >= 80, 'tela verde');
  olharTurboVerde(im);
  contar('preta', im.pretoPct >= 97 && qps > 10, 'tela preta com quadros chegando (ou o jogo carregando)');
  // a mesma imagem por 3 amostras (~6 s) com quadros "chegando": o que a pessoa vê é travado (um menu parado também
  // fica igual, por isso só a partir de 3 e com o contraste de uma imagem de jogo)
  olhoTela.parada = im.mudou != null && im.mudou < 0.3 && qps > 20 ? olhoTela.parada + 1 : 0;
  if (olhoTela.parada === 3) diagJogo.evento('imagem igual por ~6 s com quadros chegando', { ...im, qps, codec, turbo: !!turboRecebe.ligado });
}
function zerarOlhoTela() {
  olhoTela.verde = olhoTela.preta = olhoTela.parada = 0;
  olhoTela.avisou.clear();
  olhoTela.codec = null;
  esquecerImagem();
}

// a cada 2 s jogando: a mesma amostra da sala (e a cópia para quem compartilha)
async function amostrar() {
  if (!rtc || !jogandoLa || !diagJogo.ativo || entrando === jogandoLa) return; // no teste da conexão a imagem está parada
  try {
    const { key } = jogandoLa;
    const dono = key.split('~')[0];
    // a conexão refeita (outra RTCPeerConnection) perde os pings que estavam no caminho
    const pc = rtc.peers.get(dono)?.pc || null;
    if (pc !== comando.pc) {
      comando.pc = pc;
      comando.fora.length = 0;
      comando.seguidas = 0;
      comando.viu = false;
    }
    vigiarComando(key, dono).catch(() => {});
    const pe = performance.now();
    if (rtc.mandarControle(dono, { p: pe })) {
      comando.fora.push(pe);
      if (comando.fora.length > 60) comando.fora.shift();
    }
    const trilha = video.srcObject?.getVideoTracks()[0];
    if (!trilha) return;
    const extra = { preset: opcoesJogo.get('preset') || 0, turbo: turboRecebe.stats(), controleRttMs: ping.rtt, controleIdaMs: ping.ida, ajudanteMs: ping.ajudante, movimentoCru: controle.movimentoCru, controleFisico: fisico.usado, entrada: entradaDeAgora(), cursorLivre: jogandoLa.cursorLivre };
    const cru = await rtc.diagRecebe(trilha, video.srcObject?.getAudioTracks()[0] || null);
    if (jogandoLa?.key !== key) return;
    // o que está na tela de verdade (cor, preta, parada): só com a página à vista (escondida, o navegador não desenha)
    if (!document.hidden) extra.imagem = olharImagem(turboRecebe.ligado ? (document.querySelector('canvas.turbo-tela:not([hidden])') || video) : video);
    const resumo = diagJogo.amostraRecebe(cru, { desenha: false, teto: null, quadros2s: 0, escondida: document.hidden, foco: 'jogar', pessoas: st.users.size + 1 }, extra);
    vigiarImagem(resumo);
    vigiarSom(resumo);
    amostraDoAuto(resumo);
    mostrarSelo(resumo);
    // no Turbo quem compartilha não precisa da cópia (o relatório vai ao servidor): o canal fica só do controle
    if (!resumo || turboRecebe.ligado) return;
    const { la, ...r } = resumo;
    const n = diagJogo.sessao.amostras.length;
    rtc.mandarControle(dono, { j: { key, r, amb: n <= 4 || n % 15 === 1 ? diagJogo.sessao.ambiente : undefined } });
  } catch (err) {
    console.warn('[jogar] amostra', err);
  }
}
setInterval(amostrar, 2000);

function marcarEngasgo() {
  if (!jogandoLa) return;
  diagJogo.marcarEngasgo(turboRecebe.ligado ? turboRecebe.caixaPreta() : null);
}
$('#focus-engasgo').addEventListener('click', (e) => {
  e.currentTarget.blur();
  marcarEngasgo();
});

// ------------------------------------------------------------------ teclado, controle e DualSense
// o controle virtual com a pressa da TV: botão que mudou sai na hora; analógico, a cada 8 ms
class PadRapido extends PadVirtual {
  mudou() {
    if (this.treino) return void super.mudou();
    if (!this.key) return;
    if (this.estado().b !== this.enviado.b) return void this.enviar();
    if (this.timer) return;
    const falta = this.ultimo + ENVIO_PAD_MS - performance.now();
    if (falta <= 0) this.enviar();
    else this.timer = setTimeout(() => this.enviar(), falta);
  }
}
const padVirtual = new PadRapido({ controle });
// A leitura do ControleFisico é por quadro da tela (13 ms a 75 Hz): aqui, a cada 8 ms, como na TV
let segurandoSair = 0;
setInterval(() => {
  if (!padVirtual.key || touchpad.ativo) return void (segurandoSair = 0);
  const g = fisico.pad();
  if (!g) return void (segurandoSair = 0);
  if (LAYOUTS[layoutDa(st.alvo?.sh)]?.virtual) padVirtual.fisico(g);
  // Create + Options (View + Menu) segurados: sai do modo jogo, para quem joga longe do teclado
  if (!g.buttons[8]?.pressed || !g.buttons[9]?.pressed) return void (segurandoSair = 0);
  segurandoSair ||= performance.now();
  if (performance.now() - segurandoSair < SAIR_SEGURANDO_MS) return;
  segurandoSair = 0;
  sairDoJogo();
}, ENVIO_PAD_MS);
const entradaDeAgora = () => (touchpad.ligado && touchpad.ativo ? 'dualsense' : fisico.pad() ? 'gamepad' : 'teclado');
let layoutLegenda = null;
let noCarro = false;
const tecladoPad = new TecladoPad({
  pad: padVirtual,
  sens: () => opcoesJogo.get('mouseSens'),
  aviso: (texto) => toast(texto, 'info', 5000),
  // o modo vem do △ e do quadro do carro no jogo; o quadro pequeno no canto de baixo à direita mostra qual (posHudModo)
  onCarro: (sim) => {
    if (sim !== noCarro) diagJogo.evento(sim ? 'modo carro: no carro' : 'modo carro: a pé');
    noCarro = sim;
    posHudModo();
  },
});
tecladoPad.soSaiNoTriangulo = true; // o modo carro entra pelo quadro do carro no jogo (avisosBotoes.onCarro)
padVirtual.onErroTremor = (erro) => diagJogo.evento('o controle não aceitou o tremor', { erro, ...padVirtual.comoVibra() });
// Sem tutorial do controle (desde 2026-11-27, pedido do usuário): no teclado e mouse, os avisos de botão do
// jogo já trazem a tecla (avisos-botoes-tela.js); no celular e com controle não precisa.
const mapaPainel = new MapaTeclasPainel({
  raiz: $('#mapa-teclas'),
  onAbriu: () => tecladoPad.soltarTudo(),
  onFechou: () => {
    tecladoPad.soltarTudo();
    if (controle.jogo) toast('Teclas salvas neste navegador. Clique na imagem para voltar a jogar.', 'success', 4000);
  },
});
controle.paraPad = (ev) => {
  if (mapaPainel.aberto) return true;
  return tecladoPad.evento(ev);
};
// controle ligado ou desligado: a legenda e as teclas nos avisos são só para quem joga no teclado
const entradaMudou = () => { if (layoutLegenda) mostrarLegenda(layoutLegenda); };
const touchpad = new Ps5Touchpad({ pad: padVirtual, onMudou: () => { atualizarBotaoTouchpad(); avisarModo(); entradaMudou(); } });
padVirtual.hid = touchpad;
const fisico = new ControleFisico({ controle, pad: padVirtual, toast, onAtivo: (sim) => { $('#toque-jogo').classList.toggle('tj-pad', sim); entradaMudou(); } });
// Celular: o mesmo controle de toque da sala (toque-jogo.js) por cima da imagem no modo jogo
const toqueJogo = new ToqueJogo({
  raiz: $('#toque-jogo'),
  controle,
  pad: padVirtual,
  toast: (texto, tipo, ...resto) => { if (tipo !== 'info') toast(texto, tipo, ...resto); }, // sem os avisos de entrada (pedido do usuário)
  onEngasgo: () => marcarEngasgo(),
  volume: {
    get: () => ajustes.jogo,
    set: (v) => {
      ajustes.jogo = limitar(v, 0, 100);
      $('#jg-vol-jogo').value = String(ajustes.jogo);
      gravarJSON(AJUSTES_CHAVE, ajustes);
      volumes();
    },
  },
  onSair: () => sairDoJogo(),
});
controle.onCursorLivre = (livre) => toqueJogo.cursorDoJogo(livre);
if (isTouch) document.body.classList.add('touch'); // a barra no jeito do celular (style.css body.touch, jogar.html)

// Sem a legenda dos botões no canto (desde 2026-11-27, pedido do usuário): as teclas aparecem em cima dos
// avisos do próprio jogo (avisos-botoes-tela.js). Nem o quadro do modo carro: ele entra sozinho (avisosBotoes.onCarro).
function mostrarLegenda(layout) {
  layoutLegenda = layout;
  // com controle não serve para nada, e menos coisa por cima da imagem é menos trabalho para mostrá-la
  const noTeclado = !!layout && entradaDeAgora() === 'teclado';
  // a tecla em cima dos avisos de botão do jogo: só com os ícones do PS5 e jogando no teclado
  avisosBotoes.ligar(noTeclado && layout === 'ps5' && opcoesJogo.get('avisos'));
  posHudModo();
}

// O quadro "a pé / no carro" (pedido do usuário em 2026-11-28, depois de sair em 27/11): pequeno e fixo no canto
// de baixo à direita da imagem. Antes ficou embaixo da estrela ou da arma do GTA, achadas na imagem
// (avisos-botoes.js hudCanto), mas nem sempre achava (céu claro) e ele ia parar em cima das estrelas: o usuário
// pediu fixo, "para garantir". Em cima dele, as dicas de correr (L3, Shift) e das armas (L1, Tab), com a tecla
// do mapa de quem joga (pedido do usuário em 2026-11-28).
let textoNoCantoAgora = false; // o jogo escreveu no canto (avisosBotoes.onTexto): o quadro some até o texto sair
const DICAS_CANTO = [['b10', 'corre'], ['b4', 'armas'], ['mapa', 'mapa']]; // o M do mapa: pedido do usuário em 2026-11-30
const escHud = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function posHudModo() {
  const el = $('#jogo-hud-modo');
  const t = layoutLegenda === 'ps5' && entradaDeAgora() === 'teclado' && mapaTeclas.carroTroca() ? textoModoCarro(noCarro) : null;
  const a = t && avisosBotoes.areaDaImagem();
  if (!a) return void (el.hidden = true);
  if (textoNoCantoAgora) return void el.classList.add('some');
  el.classList.remove('some');
  const dicas = DICAS_CANTO.map(([id, faz]) => {
    const e = visiveis(id).find((x) => !/^Roda/.test(x));
    return e ? `<span class="hm-dica"><kbd>${escHud(nomeEntrada(e))}</kbd>${faz}</span>` : '';
  }).join('');
  const modo = `<span class="hm-modo${t.noCarro ? ' carro' : ''}"><i>${t.icone}</i>${t.noCarro ? 'CARRO' : 'A PÉ'}${t.troca ? `<kbd>${escHud(t.troca.split(' ou ').pop())}</kbd>` : ''}</span>`;
  const html = dicas + modo;
  if (el.dataset.t !== html) { el.dataset.t = html; el.innerHTML = html; }
  const dir = Math.min(a.x + a.w - 12, innerWidth - 8);
  const base = Math.min(a.y + a.h - 12, innerHeight - 8);
  el.style.cssText = `left:${dir}px;top:${base}px;--t:${Math.max(11, Math.round(a.h * 0.019))}px`;
  el.hidden = false;
}
addEventListener('resize', () => posHudModo());
mapaTeclas.ouvir(() => { if (layoutLegenda) mostrarLegenda(layoutLegenda); });
for (const ev of ['gamepadconnected', 'gamepaddisconnected']) addEventListener(ev, () => { if (layoutLegenda) mostrarLegenda(layoutLegenda); });

function atualizarBotaoTouchpad() {
  const sh = st.alvo?.sh;
  const b = $('#jogo-touchpad');
  b.hidden = !temTouchpadHid() || !(touchpad.ativo || ehPs5(sh));
  b.textContent = ajustes.dualsense ? 'DualSense direto ligado ✓ (clique para desligar)' : 'Usar o DualSense direto (gatilhos e giroscópio; pode atrasar)';
  // o mesmo, à vista na barra: abre a janela do navegador para vincular o DualSense (só no PC, numa tela de PS5)
  const c = $('#jg-controle');
  c.hidden = isTouch || !temTouchpadHid() || !ehPs5(sh);
  c.textContent = ajustes.dualsense ? '🎮 Controle conectado ✓' : '🎮 Conectar controle';
  c.classList.toggle('on', !!ajustes.dualsense);
  $('#jogo-mapear').hidden = !LAYOUTS[layoutDa(sh)]?.virtual;
}

// "Conectar controle" na barra: já conectado, só avisa (desligar continua nas Opções); senão, o mesmo das Opções
$('#jg-controle').addEventListener('click', (e) => {
  e.currentTarget.blur();
  if (ajustes.dualsense) return void toast('O controle já está conectado. Para desligar o DualSense direto, use as Opções.', 'info', 5000);
  $('#jogo-touchpad').click();
});
// O DualSense direto (WebHID: gatilhos adaptativos, touchpad, giroscópio), só para quem ligar nas Opções.
// Depois de aberto assim, no Bluetooth o Chrome não o mostra mais pela Gamepad API até ele desligar.
$('#jogo-touchpad').addEventListener('click', async (e) => {
  e.currentTarget.blur();
  if (ajustes.dualsense) {
    ajustes.dualsense = false;
    gravarJSON(AJUSTES_CHAVE, ajustes);
    touchpad.desligar();
    toast('DualSense direto desligado. Desligue e ligue o controle (segure o botão PS) para ele voltar pelo caminho rápido.', 'info', 10000);
  } else {
    try {
      if (!(await touchpad.pedir())) return;
      ajustes.dualsense = true;
      gravarJSON(AJUSTES_CHAVE, ajustes);
      if (controle.jogo) await touchpad.ligar();
      toast('DualSense direto ligado: gatilhos adaptativos, touchpad e giroscópio.', 'success', 5000);
    } catch (err) {
      toast(`Não deu para ler o DualSense: ${err?.message || err}`, 'warn', 7000);
    }
  }
  avisarModo();
  atualizarBotaoTouchpad();
});

// ------------------------------------------------------------------ ligar e desligar o modo jogo
controle.onJogo = (v, key) => {
  const sh = v ? acharTela(key)?.sh : null;
  if (v) {
    padVirtual.ligar(key);
    fisico.ligar(key, sh?.titulo);
  } else fisico.desligar();
  if (v && isTouch) toqueJogo.mostrar(key, sh?.titulo);
  else toqueJogo.esconder();
  const layout = sh ? layoutDa(sh) : null;
  if (layout === 'ps5' && ajustes.dualsense && !isTouch) touchpad.ligar().then(atualizarBotaoTouchpad);
  else touchpad.desligar();
  // no celular o teclado e a legenda não valem: quem joga é o controle de toque (ou um de verdade)
  const virtual = !isTouch && layout && LAYOUTS[layout]?.virtual ? layout : null;
  if (virtual) {
    padVirtual.acordar();
    tecladoPad.ligar(virtual);
  } else tecladoPad.desligar();
  mostrarLegenda(virtual);
  if (!v) {
    mapaPainel.fechar();
    padVirtual.desligar(); // depois do controle: o último estado é tudo solto
    if (!caindo && document.body.classList.contains('jogo-pc')) jogoNoPc(false); // caindo: a tela cheia espera a volta
  }
  jogoLa(v || null, key);
  // controle.jogo ainda vale aqui ao desligar (onJogo vem antes): a barra se acerta em seguida
  setTimeout(() => {
    atualizar();
    acertarTrava();
    if (!controle.jogo) document.activeElement?.blur?.();
    posHudModo(); // a imagem já no lugar (tela cheia)
  }, 0);
};
controle.onEscondeu = () => {
  toqueJogo.soltarTudo();
  fisico.soltarTudo();
  tecladoPad.soltarTudo();
};

const TECLAS_TRAVADAS = [
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `Key${l}`),
  ...'0123456789'.split('').map((n) => `Digit${n}`),
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
  'Escape', 'Tab', 'Space', 'Enter', 'Backspace', 'CapsLock', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight',
  'AltLeft', 'AltRight', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backquote', 'Minus', 'Equal',
  'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash', 'IntlBackslash', 'IntlRo',
];
async function jogoNoPc(ligar) {
  document.body.classList.toggle('jogo-pc', ligar);
  if (!ligar) {
    navigator.keyboard?.unlock?.();
    if (document.fullscreenElement === $('#focus')) document.exitFullscreen().catch(() => {});
    if (isTouch) screen.orientation?.unlock?.();
    return;
  }
  // celular: tela cheia deitada, sem teclado para travar nem mouse para prender
  if (isTouch) {
    try {
      if (document.fullscreenElement !== $('#focus')) await $('#focus').requestFullscreen?.({ navigationUI: 'hide' });
      await screen.orientation?.lock?.('landscape');
    } catch { /* iPhone: sem tela cheia de elemento nem trava de giro; a página deitada já serve */ }
    return;
  }
  try {
    if (document.fullscreenElement !== $('#focus')) await $('#focus').requestFullscreen({ navigationUI: 'hide' });
    await navigator.keyboard?.lock?.(TECLAS_TRAVADAS);
    diagJogo.evento('tela cheia com o teclado travado', { trava: !!navigator.keyboard?.lock });
  } catch (err) {
    diagJogo.evento('tela cheia ou trava do teclado recusada', { erro: String(err?.message || err) });
  }
  controle.travarPonteiro(); // a tela cheia pode ter soltado o ponteiro
}
document.addEventListener('fullscreenchange', () => {
  document.body.classList.toggle('jogo-pc', !isTouch && !!document.fullscreenElement && !!controle.jogo);
  if (!document.fullscreenElement && queda) desistirDeVoltar(); // saiu da tela cheia esperando: só pelo botão
});

// o clique no "Modo jogo" (a tela cheia e o mouse preso só entram com um)
function alternarJogo() {
  if (controle.jogo) {
    esquecerJogo();
    controle.desligarJogo();
    jogoNoPc(false);
    return;
  }
  if (!jogavel() || !video.srcObject) return void toast('A imagem ainda não chegou.', 'warn');
  if (soVerLan()) return void verOuAlugar();
  if (!deixarJogar()) return;
  entrarNoJogo(true); // sem avisos ao ligar (pedido do usuário em 2026-11-27)
}
// cheia: com a tela cheia e o teclado travado (só com um gesto, ou se a página já está em tela cheia)
function entrarNoJogo(cheia) {
  if (!controle.tem(video)) controle.adicionar(video, st.alvo.sh.key);
  controle.modoJogo(video, true);
  if (cheia) jogoNoPc(true);
}
function sairDoJogo() {
  esquecerJogo();
  controle.desligarJogo();
  jogoNoPc(false);
}
for (const id of ['#focus-jogo', '#jg-jogar']) {
  $(id).addEventListener('click', (e) => {
    e.currentTarget.blur();
    if (e.currentTarget.dataset.acao === 'alugar' && st.alvo && !controle.jogo) {
      // a hora cheia de agora, já escolhida na agenda (a /lan tira se não estiver livre)
      const inicio = Math.floor(Date.now() / 3600_000) * 3600_000;
      const dia = new Date(inicio - 3 * 3600_000).toISOString().slice(0, 10); // Brasília
      return void abrirAluguel({ maquina: maquinaDaTela(st.alvo.sh), dia, inicio });
    }
    alternarJogo();
  });
}

controle.atalho = (e, a) => {
  if (e.code === 'F8' && !$('#focus-jogo').hidden) {
    if (a === 'down' && !e.repeat) alternarJogo();
    return true;
  }
  if (e.code === 'F9' && jogandoLa) {
    if (a === 'down' && !e.repeat) marcarEngasgo();
    return true;
  }
  return false;
};
// Esc duas vezes seguidas (a primeira foi para o jogo, ver controle.js): desliga o modo jogo. Fora do jogo:
// fecha o que estiver aberto e para de controlar
addEventListener('keydown', (e) => {
  if (e.code !== 'Escape') return;
  if (avisoSite.aberto) avisoSite.esc();
  else if (!$('#lan-modal').hidden) fecharAluguel();
  else if (!$('#jogo-op-pop').hidden) $('#jogo-op-pop').hidden = true;
  else if (controle.jogo) sairDoJogo();
  else if (queda) desistirDeVoltar();
  else if (st.controlando) {
    st.controlando = false;
    atualizarBarra();
  }
});

// ------------------------------------------------------------------ as opções
$('#focus-jogo-op').addEventListener('click', (e) => {
  const pop = $('#jogo-op-pop');
  pop.hidden = !pop.hidden;
  e.currentTarget.setAttribute('aria-expanded', String(!pop.hidden));
  e.currentTarget.blur();
  alturaDoMenu(pop);
  for (const el of $$('#jogo-op-pop [data-op]')) el.checked = !!opcoesJogo.get(el.dataset.op);
  atualizarBotaoTouchpad();
});
addEventListener('resize', () => alturaDoMenu($('#jogo-op-pop')));
$('#jogo-op-pop').addEventListener('change', (e) => {
  const k = e.target.dataset.op;
  if (k) opcoesJogo.set(k, e.target.checked);
  e.target.blur();
});
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest?.('#focus-jogo-op-wrap')) $('#jogo-op-pop').hidden = true;
});
const mostrarSens = () => {
  const v = Number(opcoesJogo.get('mouseSens')) || 1;
  $('#jogo-mouse-sens').value = String(v);
  $('#jogo-mouse-sens-n').textContent = `${v.toFixed(1)}×`;
};
$('#jg-nitidez').checked = comRealce();
$('#jg-nitidez').addEventListener('change', (e) => {
  ajustes.nitidez = e.target.checked;
  gravarJSON(AJUSTES_CHAVE, ajustes);
  // o Turbo da TV não tem o realce: ligá-lo passa para o 1080p Turbo liso (o mesmo, com ele)
  if (ajustes.nitidez && presetAtual()?.semRealce) return void aplicarPreset(PRESET_INICIAL);
  if (ajustes.nitidez) realceVale = true;
  if (turboRecebe.ligado) ligarTurbo(); // o realce troca a tela: liga de novo
});
$('#jg-tratamento').checked = comTratamento();
$('#jg-tratamento').addEventListener('change', (e) => {
  ajustes.tratamento = e.target.checked;
  gravarJSON(AJUSTES_CHAVE, ajustes);
  if (ajustes.tratamento && presetAtual()?.semRealce) return void aplicarPreset(PRESET_INICIAL);
  if (ajustes.tratamento) realceVale = true;
  if (!turboRecebe.comTratamento(comTratamento())) ligarTurbo(); // a tela de agora não é WebGL
});
mostrarSens();
$('#jogo-mouse-sens').addEventListener('input', (e) => {
  opcoesJogo.set('mouseSens', limitar(Number(e.target.value) || 1, 0.3, 6));
  mostrarSens();
});
$('#jogo-lossless').value = String(Number(opcoesJogo.get('lossless')) || 0);
$('#jogo-lossless').addEventListener('change', (e) => {
  opcoesJogo.set('lossless', Number(e.target.value) || 0);
  e.target.blur();
});
$('#jg-jogar-dica').addEventListener('click', (e) => {
  if (!e.target.closest('[data-ver-teclas]')) return;
  e.target.blur();
  mapaPainel.abrir(layoutDa(st.alvo?.sh) === 'switch' ? 'switch' : 'ps5');
});
$('#jogo-mapear').addEventListener('click', (e) => {
  e.currentTarget.blur();
  $('#jogo-op-pop').hidden = true;
  mapaPainel.abrir(layoutDa(st.alvo?.sh) === 'switch' ? 'switch' : 'ps5');
});

volumes();
iniciar().catch((err) => {
  console.error('[jogar]', err);
  toast('Não deu para conectar. Recarregue a página.', 'error', 15000);
});
