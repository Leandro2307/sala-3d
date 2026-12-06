// Sala 3D — servidor de sinalização (WebRTC), estado da sala, telão sincronizado e parkour.
const express = require('express');
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Server } = require('socket.io');
const compression = require('compression');
const { paginaInicial, paginaLeve, moduloVersionado, listaOffline, servidorDeBolso, PREFIXO_THREE, THREE_DIR, PREFIXO_SIO, SIO_DIR } = require('./pagina.js');
const { execFile } = require('child_process');
const crypto = require('crypto');
const QRCode = require('qrcode');
const banco = require('./banco');
const { FilaLan } = require('./fila-lan.js');
const { criarSavesLan } = require('./saves-lan.js');
const { ligarFutebol } = require('./futebol-servidor.js');
const { ligarQuadras } = require('./quadras-servidor.js');
const { ligarPingue } = require('./pingue-servidor.js');
const { ligarQueimada } = require('./queimada-servidor.js');
const { ligarSinuca } = require('./sinuca-servidor.js');
const { ligarGolfe } = require('./golfe-servidor.js');
const { ligarCartas } = require('./cartas-servidor.js');
const { ligarPoker } = require('./poker-servidor.js');
const { ligarGincana } = require('./gincana-servidor.js');
const { ligarFantasmas } = require('./fantasmas-servidor.js');
const { ligarKart } = require('./kart-servidor.js');
const { ligarPinta } = require('./pinta-servidor.js');
const { ligarCeu } = require('./ceu-servidor.js');
const { ligarBatalha } = require('./batalha-servidor.js');
const { ligarMusica } = require('./musica-servidor.js');
const { MAPAS_SALA, MAPA_PADRAO } = require('./mapa-servidor.js');
const Voz = require('./voz-servidor.js'); // a rota antiga da voz dos gritos (hoje são mp3 gravados)
// a planta do escritório é a mesma do navegador (public/js/escritorio.js); carrega em main()
let ESCRITORIO = null;

const PORT = Number(process.env.PORT) || 3000;
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 3443;
const USE_HTTPS = process.argv.includes('--https') || process.env.HTTPS === '1';
const SHARE_SLOTS = 4;
const MAX_CHAT = 60;
const MAX_PHOTO = 60_000; // data URL da foto do rosto (128x128 jpeg dá ~12 kB)
// metros: folga sobre o alcance real (que cresce com o tamanho de quem apanha, como um robô de
// carro), só para barrar absurdo
const PUNCH_RANGE = 5.5;
// tapa: alcance (com folga para o atraso da posição; cobre o outro lado da mesa de cartas) e o
// intervalo mínimo entre dois tapas da mesma pessoa
const TAPA_ALCANCE = 4.2;
const TAPA_INTERVALO = 550;
// armas da camiseta 22 (public/js/armas-dados.js, lido no main()): cadência, alcance e chumbos
// de cada uma. O servidor aceita 15% de folga na cadência (a rede não entrega no compasso exato).
let ARMAS = { pistola: { cadencia: 0.3, alcance: 70, chumbos: 1 } };
const armaDe = (u) => (Object.hasOwn(ARMAS, u.arma) ? ARMAS[u.arma] : ARMAS.pistola);
const SHIRTS = ['none', 'lula', 'bolsonaro'];
let PERSONAGENS = ['padrao']; // ids do catálogo (public/js/personagens.js), lido no main()
const VOLTA_MIN = 6; // segundos: abaixo disso é atravessar a pista, não dar a volta
const VOLTA_MAX = 600;
// Versão deste servidor (no Render, o commit do deploy), que vai no "join". A página que reconecta
// e encontra outra versão recarrega, em vez de seguir com o código velho falando com o servidor novo.
// O commit e não a hora da partida: o plano grátis dorme e acorda sem nada ter mudado.
const VERSAO = process.env.RENDER_GIT_COMMIT?.slice(0, 12) || Date.now().toString(36);

// Navegador compartilhado (neko, ver neko/docker-compose.yml). Só existe se BROWSER_URL estiver
// definido — o "npm run navegador" faz isso. A senha é a de participante, não a de admin: quem
// tem o link da sala já pode entrar no navegador mesmo.
const BROWSER = (() => {
  const url = String(process.env.BROWSER_URL || '').replace(/\/+$/, '');
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocolo');
  } catch {
    console.warn(`  BROWSER_URL inválido (${url}): navegador compartilhado desligado.`);
    return null;
  }
  return { url, password: String(process.env.BROWSER_PASSWORD || '') };
})();
// mesmo nome do container_name em neko/docker-compose.yml
const BROWSER_CONTAINER = process.env.BROWSER_CONTAINER || 'sala3d-navegador';

// Atalhos do navegador compartilhado. A lista é fixa aqui de propósito: o cliente só manda o
// id, então ninguém consegue fazer o navegador da sala abrir um endereço qualquer.
const BROWSER_SITES = [
  { id: 'youtube', label: 'YouTube', url: 'https://www.youtube.com/' },
  { id: 'twitch', label: 'Twitch', url: 'https://www.twitch.tv/' },
  { id: 'kick', label: 'Kick', url: 'https://kick.com/' },
  { id: 'pluto', label: 'Pluto TV', url: 'https://pluto.tv/br' },
  { id: 'google', label: 'Google', url: 'https://www.google.com/' },
];

// O Firefox do neko roda com --no-remote (não aceita "abra este link" por linha de comando),
// então o atalho faz o que uma pessoa faria: Ctrl+L, digita o endereço, Enter. O endereço vai
// como argumento ($1), nunca colado dentro do script.
const XDOTOOL_OPEN = [
  'export DISPLAY="${DISPLAY:-:99.0}"',
  "w=$(xdotool search --onlyvisible --name 'Mozilla Firefox$' | head -1)",
  '[ -n "$w" ] || exit 3',
  'xdotool windowactivate --sync "$w" 2>/dev/null',
  'xdotool key --clearmodifiers ctrl+l',
  'sleep 0.2',
  'xdotool type --delay 8 "$1"',
  'xdotool key Return',
].join('; ');

// Navegador numa VPS (neko/vps): lá não dá para rodar docker exec daqui, então quem digita o
// endereço é o abrir.py da VPS, em BROWSER_URL/sala3d/abrir, protegido pelo token.
const BROWSER_OPEN_TOKEN = String(process.env.BROWSER_OPEN_TOKEN || '');

function openInBrowser(url, done) {
  if (BROWSER_OPEN_TOKEN) {
    fetch(`${BROWSER.url}/sala3d/abrir`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${BROWSER_OPEN_TOKEN}` },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(15000),
    }).then((r) => done(r.ok ? null : new Error(`HTTP ${r.status}`)), done);
    return;
  }
  execFile('docker', ['exec', '-u', 'neko', BROWSER_CONTAINER, 'sh', '-c', XDOTOOL_OPEN, 'sh', url],
    { timeout: 15000, windowsHide: true },
    (err) => done(err));
}

// Plataformas aceitas no telão. O cliente converte o link; aqui só se confere o formato,
// para ninguém conseguir enfiar um iframe arbitrário na tela dos outros.
const VIDEO_EXT = /\.(mp4|m4v|webm|ogv|ogg|mov|mkv|m3u8|mpd)$/i;
function urlOk(value, { hosts = null, max = 2000, ext = null } = {}) {
  if (typeof value !== 'string' || value.length > max) return false;
  let u;
  try { u = new URL(value); } catch { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (ext && !ext.test(u.pathname)) return false;
  return !hosts || hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
}
const MEDIA_IDS = {
  youtube: (id) => /^[\w-]{11}$/.test(id),
  twitch: (id) => /^[a-z0-9_]{2,25}$/.test(id), // canal ao vivo
  'twitch-vod': (id) => /^\d{5,14}$/.test(id),
  'twitch-clip': (id) => /^[\w-]{3,100}$/.test(id),
  kick: (id) => /^[\w-]{2,40}$/.test(id),
  vimeo: (id) => /^\d{1,12}(\/[0-9a-f]{6,20})?$/.test(id),
  dailymotion: (id) => /^[a-z0-9]{5,12}$/i.test(id),
  facebook: (id) => urlOk(id, { hosts: ['facebook.com', 'fb.watch'], max: 300 }),
  // link direto: sem a extensão, qualquer um faria o navegador dos outros abrir URLs arbitrárias
  video: (id) => urlOk(id, { ext: VIDEO_EXT }),
  browser: (id) => !!BROWSER && id === 'shared', // só existe um, e só se estiver configurado
};

// STUN público + TURN. Sem TURN, amigos em redes diferentes (CGNAT da fibra, 4G, Brave) ficam
// com a tela preta e sem voz: a conexão direta não fecha. O TURN principal é o da Cloudflare
// (1 TB/mês grátis), com CF_TURN_KEY_ID e CF_TURN_TOKEN no ambiente: o servidor gera uma
// credencial temporária, então quem pega a senha do /config não gasta a cota para sempre.
// Sem as variáveis (ou com a Cloudflare fora do ar) fica a conta grátis da Metered do dono
// da sala (20 GB/mês); TURN_URL/TURN_USER/TURN_PASS trocam por outra.
const METERED = 'global.relay.metered.ca';
const TURN = {
  urls: (process.env.TURN_URL || `turn:${METERED}:80,turn:${METERED}:80?transport=tcp,turn:${METERED}:443,turns:${METERED}:443?transport=tcp`).split(','),
  username: process.env.TURN_USER || 'e78fbefbb1d65a8ea146708b',
  credential: process.env.TURN_PASS || 'syadTyT5gu9HJnrT',
};
const STUN = { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] };
const iceReserva = [STUN, TURN];

// A credencial da Cloudflare vale 48 h e é trocada a cada hora: quem entra sempre leva uma
// com pelo menos 47 h pela frente (a página renova antes disso). O /config também é o health
// check do Render, por isso o cache: senão seria uma chamada à Cloudflare a cada poucos segundos.
const CF_TURN = process.env.CF_TURN_KEY_ID && process.env.CF_TURN_TOKEN
  ? { id: process.env.CF_TURN_KEY_ID, token: process.env.CF_TURN_TOKEN }
  : null;
const CF_VALIDADE = 48 * 3600;
let cfIce = null; // { servers, em }
let cfBuscando = null;
let cfFalhou = 0; // última falha: espera 1 min antes de tentar de novo
async function buscarCfIce() {
  const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${CF_TURN.id}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${CF_TURN.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl: CF_VALIDADE }),
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const { iceServers: lista } = await r.json();
  // a porta 53 é barrada pelos navegadores: só faria o ICE esperar o tempo esgotar
  const servers = (Array.isArray(lista) ? lista : [lista])
    .map((s) => ({ ...s, urls: [].concat(s.urls).filter((u) => !/:53(\?|$)/.test(u)) }))
    .filter((s) => s.urls.length);
  if (!servers.some((s) => s.username)) throw new Error('resposta sem TURN');
  return servers;
}
async function iceServers() {
  if (!CF_TURN) return iceReserva;
  if ((!cfIce || Date.now() - cfIce.em > 3600_000) && Date.now() - cfFalhou > 60_000) {
    cfBuscando ||= buscarCfIce()
      .then((servers) => { cfIce = { servers, em: Date.now() }; })
      .catch((err) => {
        cfFalhou = Date.now();
        console.warn('[turn] Cloudflare:', err.message);
      })
      .finally(() => { cfBuscando = null; });
    await cfBuscando;
  }
  // a Cloudflare falhou: a credencial anterior ainda vale enquanto não passar das 48 h
  if (cfIce && Date.now() - cfIce.em < (CF_VALIDADE - 3600) * 1000) return [STUN, ...cfIce.servers];
  return iceReserva;
}

const app = express();
// Sem isto o navegador baixa tudo cru: só o three.js são 662 kB, e o cabeçalho
// JSON dos modelos 3D comprime a mais de 5x.
app.use(compression());
// Modo ao vivo (só rodando no seu PC, nunca no Render): quando um arquivo de public/ muda, quem
// está com a sala aberta no localhost recebe o nome dele por /dev-recarregar e a página se
// atualiza sozinha (CSS troca na hora; o resto recarrega e volta para a sala). O "boot" muda
// quando o servidor reinicia (npm run dev = node --watch): aí a página também recarrega.
if (!(process.env.RENDER || process.env.NODE_ENV === 'production')) {
  const boot = Date.now().toString(36);
  const ouvintesDev = new Set();
  let pendente = null;
  try {
    // no Windows o fs.watch avisa até quando um arquivo só é lido: confere se o conteúdo mudou
    const assinaturas = new Map();
    fs.watch(path.join(__dirname, 'public'), { recursive: true }, (_ev, nome) => {
      if (!nome || /(^|[\\/])\.|~$|\.tmp$/.test(nome)) return;
      let assinatura;
      try {
        const st = fs.statSync(path.join(__dirname, 'public', nome));
        if (!st.isFile()) return;
        assinatura = `${st.size}:${st.mtimeMs}`;
      } catch {
        return;
      }
      const antes = assinaturas.get(nome);
      assinaturas.set(nome, assinatura);
      if (antes === undefined) {
        // primeira notícia deste arquivo: só conta se ele mudou há pouco (não é uma leitura)
        if (Date.now() - Number(assinatura.split(':')[1]) > 3000) return;
      } else if (antes === assinatura) return;
      clearTimeout(pendente);
      pendente = setTimeout(() => {
        const msg = `data: ${String(nome).replace(/\\/g, '/')}\n\n`;
        for (const res of ouvintesDev) { res.write(msg); res.flush?.(); }
      }, 250);
    });
  } catch (err) {
    console.warn('[ao vivo] não deu para vigiar public/', err.message);
  }
  app.get('/dev-recarregar', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
    res.flushHeaders?.();
    res.write(`event: boot\ndata: ${boot}\n\n`);
    res.flush?.();
    ouvintesDev.add(res);
    req.on('close', () => ouvintesDev.delete(res));
  });
}

// a página inicial vai montada (ver pagina.js): com a lista de scripts para baixar de uma vez
// LIMPEZA: quando muda, cada navegador (celular ou PC) recebe uma vez o Clear-Site-Data e apaga o
// cache HTTP e o do service worker (configurações e nome no localStorage ficam). O cookie marca
// quem já limpou, para não limpar a cada visita.
const LIMPEZA = '3';
// Modo TV: o navegador de Smart TV (Samsung/Tizen, LG/webOS, Android/Google TV, Fire TV, Roku,
// Philips, Hisense/VIDAA, Sony BRAVIA...) abre o mesmo endereço e cai na página leve da TV
// (public/tv.html): sem o mundo 3D, só o telão, o modo jogo e o QR do aluguel. ?tv=1 força, ?tv=0 não.
// "4K SMART TV PH" (Android 14, 2026-11-23) vem com espaço: qualquer "TV" solto depois de Android também vale.
const UA_TV = /smart[-_ ]?tv|android[^)]*\btv\b|tizen|web0s|webos|netcast|hbbtv|bravia|googletv|google tv|android tv|androidtv|\baft[a-z]{1,4}\b|crkey|chromecast|roku|vidaa|hisense|philipstv|nettv|tv bro|large screen|\bdtv\b|; ?tv[;)]|appletv|viera|aquos|opera tv|tvos/i;
const ehTV = (req) => req.query.tv === '1' || (req.query.tv !== '0' && UA_TV.test(req.headers['user-agent'] || ''));
const mandarTV = (res) => res.type('html').send(paginaLeve('tv.html', '/js/tv.js'));
app.get('/tv', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  mandarTV(res);
});
// Modo jogo do PC (public/jogar.html): a tela da sala principal com o mesmo modo jogo da sala, sem o mundo
// 3D. Em teste ao lado da sala, que continua a principal (2026-11-23).
app.get('/jogar', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('html').send(paginaLeve('jogar.html', '/js/jogar.js'));
});
// Página da busca do Google (2026-12-04): texto sobre jogar GTA 6 online com o botão para o /jogar
app.get('/jogar-gta-6-online', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'jogar-gta-6-online.html'));
});
// Painel do dono no celular (public/painel.html, pedido de 2026-12-04): a lan house e a Empresa (com o PC da casa
// a distância) em pé, como app instalado (PWA), sem o mundo 3D
app.get('/painel', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('html').send(paginaLeve('painel.html', '/js/painel.js'));
});
// Teste do navegador do PS4 (public/ps4/, pedido de 2026-12-06): o PS4 não roda a sala nem a /tv (sem WebRTC);
// a página mede o que ele aceita e manda para cá. Os últimos resultados ficam na memória, em /ps4/resultados.
const resultadosPs4 = [];
app.get('/ps4', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'ps4', 'index.html'));
});
app.get('/ps4/ping', (_req, res) => res.set('Cache-Control', 'no-store').type('text').send('ok'));
app.post('/ps4/resultado', express.json({ limit: '64kb' }), (req, res) => {
  const r = req.body && typeof req.body === 'object' ? req.body : {};
  // a mesma visita manda duas vezes (antes e depois dos botões): a segunda troca a primeira
  const i = resultadosPs4.findIndex((x) => x.quando === r.quando && x.ua === r.ua);
  if (i >= 0) resultadosPs4.splice(i, 1);
  resultadosPs4.unshift(r);
  resultadosPs4.length = Math.min(resultadosPs4.length, 30);
  // no Render a memória some a cada deploy: o resultado inteiro fica também no log
  console.log('[ps4] resultado', r.fim ? '(final)' : '(parcial)', JSON.stringify(r).slice(0, 8000));
  res.json({ ok: true });
});
app.get('/ps4/resultados', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(resultadosPs4);
});
app.get(['/', '/index.html'], (req, res) => {
  res.set('Cache-Control', 'no-cache');
  if (/playstation/i.test(req.headers['user-agent'] || '') && req.query.tv !== '1') return res.redirect('/ps4');
  if (ehTV(req)) return mandarTV(res);
  if (!new RegExp(`(?:^|;\\s*)sala3d-limpo=${LIMPEZA}(?:;|$)`).test(req.headers.cookie || '')) {
    res.set('Clear-Site-Data', '"cache"');
    res.cookie('sala3d-limpo', LIMPEZA, { maxAge: 365 * 86400_000, sameSite: 'lax', secure: req.secure || req.get('x-forwarded-proto') === 'https' });
  }
  res.type('html').send(paginaInicial());
});
// nossos módulos em produção, com os imports versionados (ver pagina.js): pedido com a
// impressão certa fica um ano no cache; sem ela, o navegador confere a cada visita
app.get('/js/:arquivo', (req, res, next) => {
  const m = moduloVersionado(req.path);
  if (!m) return next();
  res.set('Cache-Control', req.query.v === m.hash ? 'public, max-age=31536000, immutable' : 'no-cache');
  res.type('application/javascript').send(m.codigo);
});
// Modo offline (public/js/offline.js): a lista do que baixar e os módulos dos jogos de cartas do
// servidor, que no offline rodam dentro do navegador (o "servidor de bolso", ver pagina.js)
app.get('/offline-lista', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.json(listaOffline(MAPAS_SALA));
});
app.get('/offline/:nome.js', (req, res, next) => {
  let codigo;
  try {
    codigo = servidorDeBolso(req.params.nome);
  } catch (err) {
    return next(err);
  }
  if (!codigo) return next();
  res.set('Cache-Control', 'no-cache');
  res.type('application/javascript').send(codigo);
});
app.use(express.static(path.join(__dirname, 'public'), {
  // modelos 3D e miniaturas quase nunca mudam: um dia sem nem perguntar ao servidor
  setHeaders: (res, arq) => {
    if (/[\\/](models|img)[\\/]/.test(arq)) res.setHeader('Cache-Control', 'public, max-age=86400');
  },
}));
// three.js com a versão no endereço: pode ficar um ano no cache (versão nova = endereço novo)
app.use(PREFIXO_THREE, express.static(THREE_DIR, { immutable: true, maxAge: '365d' }));
app.use('/vendor/three', express.static(THREE_DIR)); // endereço sem versão (scripts/miniaturas.js)
// O cliente do socket.io também, e a página aponta para ele (ver pagina.js). O /socket.io/socket.io.js
// do próprio socket.io continua no ar para as abas e caches de antes, mas ele pergunta "mudou?" a cada visita.
app.use(PREFIXO_SIO, express.static(SIO_DIR, { immutable: true, maxAge: '365d' }));
// players de HLS (.m3u8) e DASH (.mpd): só são baixados quando alguém cola um link desses
// o leitor de texto (tesseract.js) da página do PC da casa: lê a data dos saves na imagem do PS5 (saves-ps5.js)
app.use('/vendor/tesseract', express.static(path.join(__dirname, 'node_modules', 'tesseract.js', 'dist'), { maxAge: '7d' }));
app.use('/vendor/tesseract-core', express.static(path.join(__dirname, 'node_modules', 'tesseract.js-core'), { maxAge: '7d' }));
app.use('/vendor/hls', express.static(path.join(__dirname, 'node_modules', 'hls.js', 'dist')));
app.use('/vendor/dash', express.static(path.join(__dirname, 'node_modules', 'dashjs', 'dist', 'modern', 'esm')));
// detector de rosto da webcam (public/js/rosto.js): só baixa quando alguém liga a câmera
app.use('/vendor/mediapipe', express.static(path.join(__dirname, 'node_modules', '@mediapipe', 'tasks-vision'), { maxAge: '1d' }));
// A extensão de controle para baixar (guia de instalação da sala). O .zip é montado aqui mesmo a
// partir da pasta extensao/, uma vez só. Os arquivos ficam na raiz do .zip: o "Extrair tudo" do
// Windows já cria a pasta "sala3d-extensao" com o manifest.json dentro — com uma pasta a mais lá
// dentro, o Chrome reclamaria que não acha o manifesto.
let extensaoZip = null;
// a versão que vai no .zip: a sala avisa quem está com uma extensão mais velha (ver /config)
const VERSAO_EXTENSAO = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'extensao', 'manifest.json'), 'utf8')).version || null;
  } catch {
    return null;
  }
})();
app.get('/sala3d-extensao.zip', (_req, res) => {
  try {
    extensaoZip ??= zipDaPasta(path.join(__dirname, 'extensao'));
  } catch (err) {
    console.warn('[extensão] não deu para montar o .zip', err);
    return res.status(500).send('Não deu para montar a extensão.');
  }
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="sala3d-extensao.zip"' });
  res.send(extensaoZip);
});

// cliente antigo pedindo o mp3 dos gritos que o servidor sintetizava (hoje: public/audio/cartas)
app.get('/ct-voz/:id.mp3', (req, res) => Voz.servir(req, res));

// Antes de entrar: a sala tem senha? Com a senha certa (ou um passe ainda válido) devolve o passe
// que o "join" do socket exige. É POST para a senha não ficar no log de endereços.
// Diz também o mapa da sala (sempre, com ou sem senha: é só a paisagem): a página monta o mapa
// antes de entrar e, sabendo qual é, não precisa entrar, ver que era outro e recarregar.
app.post('/sala-acesso', express.json({ limit: '2kb' }), async (req, res) => {
  const b = obj(req.body);
  const id = idDaSala(b.sala);
  // sala que ainda não existia e ninguém chegou a entrar: some como as que esvaziam
  if (!rooms.has(id)) setTimeout(() => { if (rooms.get(id)?.users.size === 0) rooms.delete(id); }, 30 * 60 * 1000);
  const sala = getRoom(id);
  await carregarSala(sala);
  const responder = (r) => res.json({ ...r, mapa: sala.config?.mapa || MAPA_PADRAO, lan: !!sala.config?.lanhouse?.ligada });
  if (!sala.entradaHash) return responder({ ok: true, protegida: false });
  if (b.passe && passeValido(sala, b.passe)) return responder({ ok: true, protegida: true, passe: passeDa(sala) });
  if (!b.senha) return responder({ ok: false, protegida: true });
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (bloqueado(ip)) return responder({ ok: false, protegida: true, erro: 'Muitas tentativas. Espere alguns minutos.' });
  if (typeof b.senha !== 'string' || b.senha.length > 100 || !confereSenha(b.senha, sala.entradaHash)) {
    podeTentar(ip);
    return responder({ ok: false, protegida: true, erro: 'Senha da sala errada.' });
  }
  responder({ ok: true, protegida: true, passe: passeDa(sala) });
});

// Lista lateral de salas (salas.js): quantas pessoas há em cada sala que a pessoa já visitou.
// Os nomes de quem está dentro só vão para salas abertas ou para quem tem o passe da sala.
// Só consulta o que já está na memória: sala que ninguém abriu desde o reinício tem 0 pessoas.
app.post('/salas-status', express.json({ limit: '8kb' }), (req, res) => {
  const b = obj(req.body);
  const passes = obj(b.passes);
  const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).slice(0, 30).map(idDaSala))];
  res.json({
    salas: ids.map((id) => {
      const room = rooms.get(id);
      if (!room?.config) return { id, pessoas: 0 };
      const pode = passeValido(room, passes[id]);
      return {
        id,
        pessoas: visiveis(room).length,
        temSenha: !!room.entradaHash,
        empresa: room.config.empresa || '',
        nomes: pode ? visiveis(room).slice(0, 8).map((u) => ({ nome: u.name, cor: u.color })) : [],
      };
    }),
  });
});

// ---------------------------------------------------------------- relatórios do modo jogo
// A página (jogo-diag.js) manda o relatório da sessão a cada minuto e ao terminar, dos dois lados
// (quem compartilha e quem joga): fica no MySQL (ou em dados/relatorios/ sem ele) para não precisar
// baixar e mandar. Ler: GET /relatorios-jogo (lista) e /relatorios-jogo/<id>, com a chave
// RELATORIOS_CHAVE (header x-chave ou ?chave=). Sem a chave no ambiente, só do próprio PC.
const ID_RELATORIO = /^[a-z0-9-]{8,40}$/i;
const envioRelatorio = new Map(); // ip → [vezes no último minuto]
const texto40 = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').slice(0, 40) || null : null);

// A sonda do modo jogo (jogo-diag.js, SONDA_MS): só a ida e volta até aqui, sem nada no corpo
app.get('/ping-jogo', (req, res) => res.set('Cache-Control', 'no-store').status(204).end());

app.post('/relatorio-jogo', express.json({ limit: '12mb' }), async (req, res) => {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const agora = Date.now();
  const vezes = (envioRelatorio.get(ip) || []).filter((t) => agora - t < 60_000);
  if (vezes.length >= 12) return res.status(429).end();
  vezes.push(agora);
  envioRelatorio.set(ip, vezes);
  if (envioRelatorio.size > 5000) envioRelatorio.clear();
  const b = obj(req.body);
  const r = obj(b.relatorio);
  if (!ID_RELATORIO.test(String(b.id ?? '')) || !['compartilha', 'joga'].includes(r.lado) || !Array.isArray(r.amostras)) return res.status(400).end();
  // O relógio de cada aparelho tem a sua diferença (em 2026-11-18 o PC do lorrel estava ~52 s atrás do de
  // quem compartilhava): a hora do servidor ao receber, para casar os dois relatórios. A página manda a dela
  // (relogio) e também guarda a diferença medida com ida e volta (relatorio.relogio, jogo-diag.js).
  const relogio = Number(b.relogio);
  if (Number.isFinite(relogio) && relogio > 0) r.relogioServidor = { recebido: new Date(agora).toISOString(), defasagemMs: agora - relogio };
  try {
    const json = JSON.stringify(r);
    await banco.guardarRelatorio({
      id: String(b.id).toLowerCase(),
      lado: r.lado,
      sala: texto40(b.sala),
      nome: texto40(b.nome),
      inicio: texto40(r.inicio),
      resumo: { ...obj(r.resumo), fim: texto40(r.fim), amostras: r.amostras.length, quemJoga: Array.isArray(r.quemJoga) ? r.quemJoga.map((q) => texto40(q?.nome)) : [] },
      tamanho: json.length,
      dados: require('zlib').gzipSync(json),
    });
    res.json({ ok: true, agora: Date.now() });
  } catch (err) {
    console.warn('[relatorio-jogo]', err.code || err.message);
    res.status(500).end();
  }
});

function podeLerRelatorios(req) {
  const chave = process.env.RELATORIOS_CHAVE;
  if (!chave) {
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    return local && !req.headers['x-forwarded-for'] && !req.headers['cf-connecting-ip'];
  }
  const dada = Buffer.from(String(req.headers['x-chave'] || req.query.chave || ''));
  const certa = Buffer.from(chave);
  return dada.length === certa.length && crypto.timingSafeEqual(dada, certa);
}

app.get('/relatorios-jogo', async (req, res) => {
  if (!podeLerRelatorios(req)) return res.status(403).end();
  try {
    res.json(await banco.listarRelatorios(Math.min(200, Math.max(1, Number(req.query.n) || 50))));
  } catch (err) {
    res.status(500).json({ erro: err.code || err.message });
  }
});

app.get('/relatorios-jogo/:id', async (req, res) => {
  if (!podeLerRelatorios(req)) return res.status(403).end();
  if (!ID_RELATORIO.test(req.params.id)) return res.status(400).end();
  try {
    const gz = await banco.lerRelatorio(req.params.id.toLowerCase());
    if (!gz) return res.status(404).end();
    res.type('application/json').send(require('zlib').gunzipSync(gz));
  } catch (err) {
    res.status(500).json({ erro: err.code || err.message });
  }
});

app.get('/config', async (_req, res) => res.json({
  iceServers: await iceServers(),
  shareSlots: SHARE_SLOTS,
  extensao: VERSAO_EXTENSAO,
  browser: BROWSER && { ...BROWSER, sites: BROWSER_SITES.map(({ id, label, url }) => ({ id, label, host: new URL(url).hostname })) },
}));

// ---------------------------------------------------------------- estado das salas
const rooms = new Map();

// presença (status) de cada pessoa; PARADO = não está trabalhando (os gestores são avisados)
const STATUS = ['disponivel', 'ocupado', 'reuniao', 'pausa', 'almoco', 'ausente'];
const PARADO = ['pausa', 'almoco', 'ausente'];
const NOMES_STATUS = { disponivel: 'Disponível', ocupado: 'Ocupado', reuniao: 'Em reunião', pausa: 'Em pausa', almoco: 'No almoço', ausente: 'Ausente' };

// ---------------------------------------------------------------- salas ao vivo (saguão)
// No jeito do Discord: o saguão e a coluna de salas mostram, em tempo real, todas as salas com
// gente agora e quem está em cada uma. Vai por Server-Sent Events (/ao-vivo): uma conexão que o
// servidor mantém aberta e onde empurra a lista nova sempre que alguém entra, sai ou muda a sala.
// Sala que o dono tirou da lista não aparece; sala com senha mostra só quantas pessoas, sem nomes.
const ouvintesLobby = new Set();
// quem conta como pessoa na sala: sem os ocultos (o "Visitante" do /jogar antes do login, a imagem de fundo dele)
const visiveis = (room) => [...room.users.values()].filter((u) => !u.oculto);
// o compression() segura o que é escrito até juntar bastante: flush() manda na hora
const mandar = (res, txt) => { res.write(txt); res.flush?.(); };
function salasAoVivo() {
  const lista = [];
  for (const room of rooms.values()) {
    if (!room.config || !visiveis(room).length || room.config.listada === false) continue;
    const fechada = !!room.entradaHash;
    lista.push({
      id: room.id,
      empresa: room.config.empresa || '',
      modulo: room.config.departamentos?.length && room.config.modulo === 'escritorio' ? 'escritorio' : 'lazer',
      pessoas: visiveis(room).length,
      temSenha: fechada,
      nomes: fechada ? [] : visiveis(room).slice(0, 12).map((u) => ({ nome: u.name, cor: u.color, status: u.inativo ? 'inativo' : u.status })),
    });
  }
  lista.sort((a, b) => b.pessoas - a.pessoas || a.id.localeCompare(b.id));
  return { salas: lista, pessoas: lista.reduce((s, x) => s + x.pessoas, 0) };
}
let timerLobby = null;
function lobbyMudou() {
  if (timerLobby || !ouvintesLobby.size) return;
  timerLobby = setTimeout(() => {
    timerLobby = null;
    const dados = `data: ${JSON.stringify(salasAoVivo())}\n\n`;
    for (const res of ouvintesLobby) mandar(res, dados);
  }, 400);
}
app.get('/ao-vivo', (req, res) => {
  if (ouvintesLobby.size >= 2000) return res.status(503).end();
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders?.();
  mandar(res, `retry: 4000\ndata: ${JSON.stringify(salasAoVivo())}\n\n`);
  ouvintesLobby.add(res);
  // comentário a cada 25 s: proxies (Render, Caddy) não derrubam a conexão parada
  const vivo = setInterval(() => mandar(res, ': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(vivo);
    ouvintesLobby.delete(res);
  });
});


// Os placares vivem fora da sala de propósito: a sala é apagada 30 min depois de
// esvaziar, e junto iam embora os recordes. Assim eles duram enquanto o processo viver.
// (No plano grátis do Render o serviço reinicia quando fica ocioso, e aí zeram.)
const boards = new Map(); // roomId -> { parkour: [], fights: [] }

function getBoards(id) {
  let b = boards.get(id);
  if (b && !b.voltas) b.voltas = []; // sala criada antes da pista existir
  if (!b) {
    b = { parkour: [], fights: [], voltas: [] };
    boards.set(id, b);
  }
  return b;
}

// ------------------------------------------------------------------ moedas
// Carteira por nome (minúsculo), guardada pelo banco.js (MySQL, ou dados/moedas.json sem ele).
// Quem chega pela primeira vez ganha MOEDAS_INICIAIS. A memória é o cache: lê do banco ao entrar
// e grava a cada mudança.
const MOEDAS_INICIAIS = 100;
const carteiras = new Map();
const chaveNome = (nome) => String(nome).trim().toLowerCase();
async function carregarCarteira(nome) {
  const k = chaveNome(nome);
  if (!carteiras.has(k)) {
    let saldo = MOEDAS_INICIAIS;
    try {
      saldo = await banco.lerSaldo(k, MOEDAS_INICIAIS);
    } catch (err) {
      console.warn('[banco] lendo moedas', err.code || err.message);
    }
    if (!carteiras.has(k)) carteiras.set(k, saldo); // outra conexão pode ter chegado antes
  }
  return carteiras.get(k);
}
const saldoDe = (nome) => carteiras.get(chaveNome(nome)) ?? MOEDAS_INICIAIS;
function mudarSaldo(nome, delta) {
  const novo = Math.max(0, saldoDe(nome) + Math.round(delta));
  carteiras.set(chaveNome(nome), novo);
  banco.guardarSaldo(chaveNome(nome), novo);
  return novo;
}
// o /pix do dono (ver o 'chat') não passa disto: cabe no INT do sala3d_moedas
const PIX_MAX = 1_000_000_000;
const fmtMoedas = (n) => n.toLocaleString('pt-BR');

// ------------------------------------------------------------------ salas das empresas
// Cada sala pode ter um dono (senha) que escolhe o modo — Lazer (o cinema) ou Escritório, com os
// departamentos que a empresa tem —, quais jogos aparecem, o nome da empresa e o placar de metas
// do Comercial. Guardado pelo banco.js.
const MODULOS = ['lazer', 'escritorio'];
const JOGOS_SALA = ['parkour', 'ringue', 'corrida', 'futebol', 'volei', 'basquete', 'boliche', 'surf', 'matamata', 'batalha', 'xadrez', 'dama', 'velha', 'dados', 'poderes', 'armas',
  // o parque (public/js/parque-dados.js)
  'pingue', 'queimada', 'sinuca', 'golfe', 'truco', 'uno', 'vinteum', 'cacheta', 'poker', 'gincana', 'fantasmas', 'kart', 'pinta',
  'tapa', // tapa nos amigos, no mapa todo (e na mesa de cartas)
  'tiro', // tiro de brincadeira na mesa de cartas
  'criador']; // criador por voz (public/js/criador.js)
const configPadrao = () => ({
  modulo: 'lazer',
  mapa: MAPA_PADRAO, // o mapa em volta do prédio (public/js/mapas-dados.js)
  mapaV: 2, // 2: já passou pela troca do padrão para o Vice (ver carregarSala)
  departamentos: [],
  jogos: Object.fromEntries(JOGOS_SALA.map((j) => [j, true])),
  empresa: '',
  placar: { titulo: 'Metas do mês', itens: [] },
  aviso: '', // comunicado da empresa: faixa no topo para todo mundo
  privacidade: true, // escritório: voz só dentro da mesma sala de departamento
  listada: true, // aparece na lista de salas ao vivo do saguão
  logo: '', // logo da empresa (data URL)
  paginas: {}, // página fixa por tela: { "ti:4": "https://..." } (ver chaveDaTela em escritorio.js)
  lanhouse: { ligada: false, abre: 8, fecha: 24, testeMin: 2 }, // aluguel por hora (lanhouse.js): horas de Brasília; testeMin: o teste grátis (0 desliga)
});

// lan house: ligada ou não, de que hora a que hora dá para reservar e quantos minutos tem o teste grátis
// (0 a TESTE_MAX_MIN; 0 desliga: ninguém joga de graça), que o dono muda no modal da lan house
const TESTE_MAX_MIN = 30;
function limparLanhouse(raw, base) {
  const l = obj(raw);
  const b = base || configPadrao().lanhouse;
  const hora = (v, min, max, padrao) => (Number.isInteger(v) && v >= min && v <= max ? v : padrao);
  const abre = hora(l.abre, 0, 23, b.abre);
  const fecha = hora(l.fecha, 1, 24, b.fecha);
  const testeMin = hora(l.testeMin, 0, TESTE_MAX_MIN, Number.isInteger(b.testeMin) ? b.testeMin : 2);
  return { ligada: typeof l.ligada === 'boolean' ? l.ligada : !!b.ligada, abre, fecha: fecha > abre ? fecha : Math.min(24, abre + 1), testeMin };
}
// os minutos do teste grátis desta sala (salas antigas, sem o campo: os 2 de sempre)
const testeMinDe = (room) => (Number.isInteger(room.config?.lanhouse?.testeMin) ? room.config.lanhouse.testeMin : 2);

// Páginas fixas: só endereço http(s), em chave de tela válida, até 24 telas
function limparPaginas(raw) {
  const saida = {};
  for (const [chave, valor] of Object.entries(obj(raw)).slice(0, 24)) {
    if (!/^[a-z]{2,20}:\d{1,2}$/.test(chave)) continue;
    try {
      const u = new URL(cleanText(valor, 500));
      if (u.protocol === 'https:' || u.protocol === 'http:') saida[chave] = u.href;
    } catch { /* não é endereço */ }
  }
  return saida;
}

// o que vier do cliente (ou do banco) passa por aqui antes de valer
function limparConfig(raw, base = configPadrao()) {
  const c = obj(raw);
  const jogos = obj(c.jogos);
  const placar = obj(c.placar);
  // ambiente antigo (um setor só, na frente do cinema) vira o escritório com aquele setor
  const antigo = ['ti', 'comercial', 'reuniao'].includes(c.modulo);
  const limpar = ESCRITORIO?.limparDepartamentos ?? (() => []);
  return {
    modulo: antigo ? 'escritorio' : MODULOS.includes(c.modulo) ? c.modulo : base.modulo,
    mapa: MAPAS_SALA.includes(c.mapa) ? c.mapa : MAPAS_SALA.includes(base.mapa) ? base.mapa : MAPA_PADRAO,
    mapaV: 2,
    departamentos: antigo ? [c.modulo] : c.departamentos === undefined ? base.departamentos : limpar(c.departamentos),
    jogos: Object.fromEntries(JOGOS_SALA.map((j) => [j, typeof jogos[j] === 'boolean' ? jogos[j] : base.jogos[j]])),
    empresa: typeof c.empresa === 'string' ? cleanText(c.empresa, 40) : base.empresa,
    aviso: typeof c.aviso === 'string' ? cleanText(c.aviso, 200) : base.aviso ?? '',
    privacidade: typeof c.privacidade === 'boolean' ? c.privacidade : base.privacidade ?? true,
    listada: typeof c.listada === 'boolean' ? c.listada : base.listada ?? true,
    // logo da empresa (data URL de imagem já reduzida no navegador); '' tira
    logo: c.logo === '' ? '' : typeof c.logo === 'string' ? cleanLogo(c.logo) ?? base.logo ?? '' : base.logo ?? '',
    paginas: c.paginas === undefined ? base.paginas ?? {} : limparPaginas(c.paginas),
    lanhouse: c.lanhouse === undefined ? limparLanhouse(base.lanhouse) : limparLanhouse(c.lanhouse, base.lanhouse),
    placar: c.placar === undefined ? base.placar : {
      titulo: cleanText(placar.titulo, 40) || 'Metas do mês',
      itens: (Array.isArray(placar.itens) ? placar.itens : []).slice(0, 12).map((it) => ({
        nome: cleanText(obj(it).nome, 24),
        valor: Math.max(0, Math.min(1e12, Number(obj(it).valor) || 0)),
        meta: Math.max(0, Math.min(1e12, Number(obj(it).meta) || 0)),
      })).filter((it) => it.nome),
    },
  };
}

// lê a configuração uma vez por sala (várias pessoas entrando juntas esperam a mesma leitura)
function carregarSala(room) {
  room.carregando ??= banco.lerSala(room.id).then((s) => {
    // O padrão era o tropical e toda sala gravou o mapa junto: as gravadas antes da troca (sem
    // mapaV) com o tropical passam para o Vice. Quem escolher o tropical de novo grava com mapaV.
    const salvo = s?.config || {};
    room.config = limparConfig(salvo.mapaV !== 2 && salvo.mapa === 'tropical' ? { ...salvo, mapa: 'vice' } : salvo);
    room.senhaHash = s?.senhaHash || null;
    room.entradaHash = s?.config?.entradaHash || null; // vem junto da config, mas não vai para ninguém
    room.gestorHash = s?.config?.gestorHash || null; // senha de gestor (alertas da equipe), idem
    room.catalogoPc = Array.isArray(s?.config?.catalogoPc) ? s.config.catalogoPc : []; // jogos do PC da casa (lan house), idem
    room.lanWebhook = limparWebhook(s?.config?.lanWebhook); // webhook do teste grátis (só o dono vê), idem
    room.lanPrecoHora = Number.isInteger(s?.config?.lanPrecoHora) ? s.config.lanPrecoHora : null; // caixa: centavos da hora, idem
    room.lanCaixaFora = Array.isArray(s?.config?.lanCaixaFora) ? s.config.lanCaixaFora.filter((c) => typeof c === 'string') : []; // caixa: contas que não se cobra (a do dono, a de teste), idem
    // os saves do combo do GTA 6 (saves-lan.js; só o dono vê), idem
    room.savesGta = s?.config?.savesGta && typeof s.config.savesGta === 'object' ? s.config.savesGta : null;
    ajustarTelas(room); // cada departamento do escritório tem as suas telas
  }).catch((err) => {
    console.warn('[banco] lendo sala', room.id, err.code || err.message);
    room.config = configPadrao();
    room.senhaHash = null;
    room.entradaHash = null;
    room.gestorHash = null;
    room.carregando = null; // tenta ler de novo na próxima entrada
  });
  return room.carregando;
}

// O webhook do teste grátis (config do dono no modal da lan house): fica fora da config, que vai para todo mundo
// na sala, porque o endereço costuma levar a chave da ferramenta que recebe. Guardado junto, como a senha de entrada.
const limparWebhook = (v) => {
  const t = String(v ?? '').trim();
  return /^https?:\/\/[^\s]{4,490}$/i.test(t) ? t : '';
};
// o nome do Instagram que veio no link da campanha (?ig=… , origem-ig.js): texto curto, sem o {{nome}} não trocado
const limparIg = (v) => {
  const t = cleanText(v, 80).replace(/\s+/g, ' ').trim();
  return t && !/[{}]/.test(t) ? t : null;
};
const SITE_URL = (process.env.SITE_URL || 'https://sala-3d.onrender.com').replace(/\/+$/, '');
const igGuardado = new Map(); // conta -> ig já gravado no banco (não grava de novo a cada entrada)
function guardarIg(user) {
  if (!user?.conta || !user.ig || igGuardado.get(user.conta) === user.ig) return;
  igGuardado.set(user.conta, user.ig);
  banco.salvarInstagram(user.conta, user.ig).catch((err) => {
    igGuardado.delete(user.conta);
    console.warn('[lan] guardando o Instagram', err.code || err.message);
  });
}
// o Instagram de uma conta: o da conexão dela, senão o guardado
async function igDaConta(room, conta) {
  const u = [...room.users.values()].find((x) => x.conta === conta && x.ig);
  if (u) return u.ig;
  if (igGuardado.has(conta)) return igGuardado.get(conta);
  return (await banco.lerInstagrams([conta]).catch(() => ({})))[conta] || null;
}
// Avisa a ferramenta de mensagens (webhook do dono): o teste começou ou acabou. POST com JSON; falhou, só registra.
async function webhookLan(room, dados) {
  const url = room.lanWebhook;
  if (!url) return { ok: false, erro: 'Sem webhook.' };
  const corpo = { ...dados, sala: room.id, linkAluguel: `${SITE_URL}/lan?sala=${encodeURIComponent(room.id)}`, enviadoEm: new Date().toISOString() };
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(8000) });
    console.log(`[lan] ${room.id}: webhook ${dados.evento} de ${dados.conta}${dados.instagram ? ` (ig ${dados.instagram})` : ''}: ${res.status}`);
    return { ok: res.ok, status: res.status };
  } catch (err) {
    console.warn(`[lan] ${room.id}: webhook ${dados.evento}`, err.name === 'TimeoutError' ? 'sem resposta em 8 s' : err.message);
    return { ok: false, erro: err.name === 'TimeoutError' ? 'O endereço não respondeu em 8 s.' : err.message };
  }
}
const dataHoraBr = (ms) => new Date(ms).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
async function webhookTesteLan(room, evento, conta, m, inicio, fim) {
  if (!room.lanWebhook) return;
  const instagram = await igDaConta(room, conta);
  const jaPagou = evento === 'teste_acabou' ? await lan.jaPagou(conta).catch(() => null) : undefined;
  // acabou o teste e ela já está jogando na hora alugada (pagou durante o teste)
  const alugando = evento === 'teste_acabou' ? lan.MAQUINAS.some((x) => vezLan(room, x)?.conta === conta) : undefined;
  await webhookLan(room, { evento, conta, instagram, maquina: m === 'ps5' ? 'PS5' : 'PC', inicio: new Date(inicio).toISOString(), fim: new Date(fim).toISOString(), inicioBr: dataHoraBr(inicio), fimBr: dataHoraBr(fim), minutos: Math.round((fim - inicio) / 60_000), jaPagou, alugando });
}

const salaPublica = (room) => ({ ...room.config, temDono: !!room.senhaHash, temSenha: !!room.entradaHash, temGestor: !!room.gestorHash });
// a senha de entrada viaja dentro do JSON da config (sem mudar a tabela); a pública não a leva
const guardarSala = (room) => banco.salvarSala(room.id, { ...room.config, lanWebhook: room.lanWebhook || undefined, lanPrecoHora: room.lanPrecoHora || undefined, lanCaixaFora: room.lanCaixaFora?.length ? room.lanCaixaFora : undefined, savesGta: room.savesGta || undefined, entradaHash: room.entradaHash || undefined, gestorHash: room.gestorHash || undefined, catalogoPc: room.catalogoPc?.length ? room.catalogoPc : undefined }, room.senhaHash);
const idDaSala = (raw) => cleanText(raw, 40).toLowerCase().replace(/[^a-z0-9-_]/g, '') || 'principal';

// Senha de entrada (opcional). Quem acerta recebe um "passe" — o HMAC da sala com a senha atual —
// que o navegador guarda: recarregar a página ou reconectar não pede a senha de novo. Trocar a
// senha invalida os passes antigos (quem está dentro recebe o novo na hora).
const SEGREDO_PASSE = process.env.PASSE_SECRET || crypto.randomBytes(32).toString('hex');
const passeDa = (room) => crypto.createHmac('sha256', SEGREDO_PASSE).update(`${room.id}|${room.entradaHash}`).digest('hex').slice(0, 32);
function passeValido(room, passe) {
  if (!room.entradaHash) return true;
  const certo = Buffer.from(passeDa(room));
  const veio = Buffer.from(String(passe || ''));
  return veio.length === certo.length && crypto.timingSafeEqual(veio, certo);
}
const jogoLigado = (room, jogo) => room?.config?.jogos?.[jogo] !== false;

// senha do dono: scrypt com sal, nunca a senha em si
function hashSenha(senha) {
  const sal = crypto.randomBytes(16);
  return `scrypt$${sal.toString('hex')}$${crypto.scryptSync(senha, sal, 32).toString('hex')}`;
}
function confereSenha(senha, hash) {
  const [tipo, sal, h] = String(hash || '').split('$');
  if (tipo !== 'scrypt' || !sal || !h) return false;
  const esperado = Buffer.from(h, 'hex');
  const veio = crypto.scryptSync(senha, Buffer.from(sal, 'hex'), esperado.length);
  return crypto.timingSafeEqual(esperado, veio);
}
// Passe de dono e de gestor: quem acerta a senha guarda isto no navegador e não digita de novo ao
// voltar. A chave é o hash da senha (que nunca sai daqui): continua valendo depois de um reinício do
// servidor, mesmo sem PASSE_SECRET, e trocar a senha invalida os passes antigos.
const passeDoPapel = (room, papel) => {
  const hash = papel === 'dono' ? room.senhaHash : room.gestorHash;
  return hash ? crypto.createHmac('sha256', hash).update(`${papel}|${room.id}`).digest('hex') : null;
};
function passeDoPapelValido(room, papel, passe) {
  const certo = Buffer.from(passeDoPapel(room, papel) || '');
  const veio = Buffer.from(typeof passe === 'string' ? passe : '');
  return certo.length > 0 && veio.length === certo.length && crypto.timingSafeEqual(veio, certo);
}
// tentativas de senha por endereço: 6 a cada 5 minutos
const tentativas = new Map();
const bloqueado = (ip) => (tentativas.get(ip) || []).filter((t) => Date.now() - t < 5 * 60_000).length >= 6;
function podeTentar(ip) {
  const agora = Date.now();
  const lista = (tentativas.get(ip) || []).filter((t) => agora - t < 5 * 60_000);
  lista.push(agora);
  tentativas.set(ip, lista);
  return lista.length <= 6;
}

// ------------------------------------------------------------------ lan house (lanhouse.js)
// Na sala com a lan house ligada, quem tem o horário pago da hora é o único que mexe nas telas com
// controle liberado. A vez muda sozinha na virada da hora (ver vigiarLan).
const lan = require('./lanhouse')({
  banco, hashSenha, confereSenha, podeTentar, bloqueado,
  configDaSala: async (id) => {
    const r = rooms.get(id);
    if (r?.config) return r.config;
    const s = await banco.lerSala(id).catch(() => null);
    return limparConfig(s?.config || {});
  },
  // o catálogo guardado (fica mesmo com o PC da casa desligado) com os ícones de quando ele está na sala
  jogosDaSala: async (id) => {
    const r = rooms.get(id);
    const lista = r?.config ? r.catalogoPc : (await banco.lerSala(id).catch(() => null))?.config?.catalogoPc;
    const icones = new Map();
    for (const h of r?.hubs?.values() || []) for (const j of h) if (j.icone) icones.set(j.id, j.icone);
    return (Array.isArray(lista) ? lista : []).map((j) => ({ ...j, icone: icones.get(j.id) || null }));
  },
  aoMudar: (id) => { const r = rooms.get(id); if (r) avisarLan(r, true); },
  // a fila da vez (fila-lan.js): com a máquina livre e gente na fila, só o 1º aluga a hora de agora
  filaBloqueia: (id, maquina, conta) => { const r = rooms.get(id); return r ? filaDe(r).bloqueia(maquina, conta) : null; },
});
lan.rotas(app);
app.get('/lan', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'lan.html')));

// ------------------------------------------------------------------ TV ligada na conta pelo QR
// A TV (public/tv.html) pede um código ('tv-codigo') e mostra o QR de /lan?tv=CÓDIGO. No celular a
// pessoa entra na conta e a página /lan manda o token dela aqui: a TV recebe e entra com essa conta
// (como o login da Netflix na TV). O QR some na vez de quem está na TV: no horário pago ninguém
// troca a conta dela; fora dele, quem escanear assume a TV.
const tvCodigos = new Map(); // código -> { socket, ip, ua, dados: () => ({ room, user }) }
const LETRAS_TV = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem 0/O e 1/I
function novoCodigoTV() {
  let c;
  do c = Array.from(crypto.randomBytes(8), (b) => LETRAS_TV[b % LETRAS_TV.length]).join('');
  while (tvCodigos.has(c));
  return c;
}
const codigoTV = (c) => String(c ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
// "Colocar na TV" no celular (na-tv.js): as 4 primeiras letras do código bastam para quem está na mesma
// rede da TV (o IP público igual; no IPv6, o mesmo /64). De fora, só o código inteiro.
function redeDe(ip) {
  const s = String(ip || '').split(',')[0].trim().replace(/^::ffff:/i, '').toLowerCase();
  if (!s.includes(':')) return s;
  const [a, b = ''] = s.split('::');
  const ini = a ? a.split(':') : [];
  const fim = b ? b.split(':') : [];
  const meio = s.includes('::') ? Array(Math.max(0, 8 - ini.length - fim.length)).fill('0') : [];
  return [...ini, ...meio, ...fim].slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':');
}
function acharTV(codigo, req) {
  if (codigo.length !== 4) return tvCodigos.get(codigo);
  const rede = redeDe(req.headers['x-forwarded-for'] || req.socket.remoteAddress);
  const achadas = [...tvCodigos].filter(([c, t]) => c.startsWith(codigo) && t.socket.connected && redeDe(t.ip) === rede);
  return achadas.length === 1 ? achadas[0][1] : null;
}
const MARCAS_TV = [[/web0s|webos|netcast/i, 'TV LG'], [/tizen|samsung/i, 'TV Samsung'], [/philips|smart tv ph\b/i, 'TV Philips'], [/bravia|sony/i, 'TV Sony'],
  [/roku/i, 'TV Roku'], [/vidaa|hisense/i, 'TV Hisense'], [/\baft[a-z]/i, 'Fire TV'], [/crkey|chromecast|google ?tv/i, 'Google TV']];
const nomeDaTV = (ua) => MARCAS_TV.find(([re]) => re.test(ua || ''))?.[1] || 'TV';
// as TVs abertas agora na conta de quem pergunta (o nome de cada uma)
app.post('/lan/tvs', express.json({ limit: '2kb' }), (req, res) => {
  const conta = lan.contaDoToken(req.body?.token);
  if (!conta) return res.json({ ok: false, erro: 'login' });
  const tvs = [...tvCodigos.values()]
    .filter((t) => t.socket.connected && t.dados().user?.conta === conta)
    .map((t) => nomeDaTV(t.ua));
  res.json({ ok: true, tvs });
});
app.get('/tv/qr.svg', async (req, res) => {
  const codigo = codigoTV(req.query.c);
  if (codigo.length !== 8) return res.status(400).end();
  const base = `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`;
  try {
    const svg = await QRCode.toString(`${base}/lan?tv=${codigo}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0b1020', light: '#ffffff' } });
    res.set('Cache-Control', 'no-store').type('image/svg+xml').send(svg);
  } catch {
    res.status(500).end();
  }
});
app.post('/lan/tv', express.json({ limit: '2kb' }), async (req, res) => {
  const conta = await lan.contaValida(req.body?.token);
  if (!conta) return res.json({ ok: false, erro: 'login' });
  const codigo = codigoTV(req.body?.codigo);
  const tv = acharTV(codigo, req);
  if (!tv?.socket.connected) {
    return res.json({ ok: false, erro: codigo.length === 4
      ? 'Não achei essa TV na sua rede. Confira as letras e se o celular está no Wi-Fi da TV, ou digite o código inteiro.'
      : 'A TV não está mais esperando. Escaneie o código que está na tela dela agora.' });
  }
  const { room, user } = tv.dados();
  // na vez de outra pessoa (PC ou PS5), a TV continua com ela
  if (room && user?.conta && user.conta !== conta && room.config?.lanhouse?.ligada) {
    for (const m of lan.MAQUINAS) {
      if (vezLan(room, m)?.conta === user.conta) return res.json({ ok: false, erro: `A TV está no horário de ${user.conta}. Espere acabar.` });
    }
  }
  tv.socket.emit('tv-conta', { nome: conta, token: req.body.token });
  console.log(`[tv] TV ligada na conta ${conta}`);
  res.json({ ok: true, conta });
});

// o que cada um na sala sabe: se está ligada e, em cada máquina (PC, PS5), de quem é a vez, até
// quando e os ids dessa pessoa na sala
// A vez numa máquina. O PC começa a ser preparado 1 min antes (abrir o jogo leva quase isso: o God
// of War levou uns 50 s): com ele livre agora e alguém na hora seguinte, a vez já é dessa pessoa
// (preparando: o jogo abre e só ela mexe), e o tempo dela não se perde esperando o jogo abrir.
const ANTECIPA_PC_MS = 60_000;
function vezLan(room, m) {
  const a = lan.jogadorAgora(room.id, m);
  if ((a && !a.aberta) || m !== 'pc') return a;
  // o liberado "até alguém novo" (a.aberta) também dá lugar à hora paga que vai começar
  const prox = lan.jogadorAgora(room.id, m, Date.now() + ANTECIPA_PC_MS);
  return prox && !prox.aberta ? { ...prox, preparando: true } : a;
}
// A fila da vez de cada máquina (fila-lan.js), na memória da sala
const filaDe = (room) => (room.filaLan ??= new FilaLan(lan.MAQUINAS));
const idsDaConta = (room, conta) => [...room.users.values()].filter((u) => u.conta === conta).map((u) => u.id);
// os saves do combo do GTA 6 no PS5 (saves-lan.js): na virada da vez, o PC da casa salva e carrega sozinho
const savesLan = criarSavesLan({ lan, vezLan, idsDaConta, guardarSala: (room) => guardarSala(room), webhookLan: (room, dados) => webhookLan(room, dados) });
// Com gente na fila e a máquina livre, só estas contas jogam: o 1º da fila (o chamado) e quem já estava no
// teste grátis de 2 min nesta máquina antes de a fila existir. null: sem fila, vale a regra de sempre.
function contasDaFila(room, m, agora = Date.now()) {
  const primeiro = filaDe(room).lista(m)[0]?.conta;
  if (!primeiro) return null;
  const t = testeNaMaquina(room, m, agora);
  return t && t.conta !== primeiro ? [primeiro, t.conta] : [primeiro];
}
// O teste grátis correndo nesta máquina ({ conta, fim }), com quem testa ainda na sala: enquanto dura, a máquina
// é só dessa pessoa (pedido de 2026-11-27: duas pessoas no teste mexiam no mesmo PS5 ao mesmo tempo); quem
// chega assiste e entra na fila. Saiu da sala, a máquina fica livre antes do fim.
function testeNaMaquina(room, m, agora = Date.now()) {
  const t = room.lanTesteMaq?.[m];
  if (!t || t.fim <= agora) return null;
  return [...room.users.values()].some((u) => u.conta === t.conta) ? t : null;
}
// Quanto tempo cada conta teve a vez e quanto jogou de verdade (pedido de 2026-12-03: "Rodrigo13111 6 h total, 4:30
// jogadas realmente"). A cada 30 s: quem está com a vez de cada máquina (pago, liberado, banco, até alguém novo ou
// teste grátis) ganha os segundos em "vez"; se a página dessa conta avisou 'lan-jogando' nesse meio-tempo (imagem
// chegando, página aberta), também em "jogou". Vai para o banco (sala3d_tempo) a cada minuto, somado por dia.
const TEMPO_PASSO_MS = 30_000;
const jogandoLan = new Map(); // `${sala}|${conta}` → último 'lan-jogando'
const tempoPendente = new Map(); // `${sala}|${conta}|${dia}|${maquina}` → { sala, conta, dia, maquina, vez, jogou, ultimo }
let tempoUltimo = 0;
const diaBr = (ms) => new Date(ms - 3 * 3600_000).toISOString().slice(0, 10); // Brasília (UTC−3)
function contarTempoLan(agora = Date.now()) {
  const seg = tempoUltimo ? Math.min(agora - tempoUltimo, 2 * TEMPO_PASSO_MS) / 1000 : 0;
  tempoUltimo = agora;
  if (!seg) return;
  for (const room of rooms.values()) {
    if (!room.config?.lanhouse?.ligada) continue;
    for (const m of lan.MAQUINAS) {
      const conta = lan.jogadorAgora(room.id, m, agora)?.conta || testeNaMaquina(room, m, agora)?.conta;
      if (!conta) continue;
      const jogou = agora - (jogandoLan.get(`${room.id}|${conta}`) || 0) < TEMPO_PASSO_MS + 10_000;
      const dia = diaBr(agora);
      const k = `${room.id}|${conta}|${dia}|${m}`;
      const t = tempoPendente.get(k) || { sala: room.id, conta, dia, maquina: m, vez: 0, jogou: 0, ultimo: 0 };
      t.vez += seg;
      if (jogou) t.jogou += seg;
      t.ultimo = agora;
      tempoPendente.set(k, t);
    }
  }
  for (const [k, t] of jogandoLan) if (agora - t > 10 * 60_000) jogandoLan.delete(k);
}
async function gravarTempoLan() {
  if (!tempoPendente.size) return;
  const lista = [...tempoPendente.values()];
  tempoPendente.clear();
  try {
    await banco.somarTempo(lista);
  } catch (err) {
    console.warn('[lan] tempo', err.code || err.message);
    // volta para a próxima vez (somando ao que chegou nesse meio-tempo)
    for (const t of lista) {
      const k = `${t.sala}|${t.conta}|${t.dia}|${t.maquina}`;
      const v = tempoPendente.get(k);
      if (v) Object.assign(v, { vez: v.vez + t.vez, jogou: v.jogou + t.jogou, ultimo: Math.max(v.ultimo, t.ultimo) });
      else tempoPendente.set(k, t);
    }
  }
}
// O caixa da lan house (pedido de 2026-12-04): por conta, o tempo com a vez que não foi pago pela Stripe nem saiu do
// banco de horas (o liberado pelo dono) vira horas inteiras × o preço da hora; menos o que o dono marcou que recebeu
// por fora, dá o que falta. O que a conta pagou pela Stripe aparece à parte, contado uma vez por checkout.
const PRECO_HORA_PADRAO = 1000; // centavos
const precoHoraDe = (room) => (Number.isInteger(room.lanPrecoHora) && room.lanPrecoHora > 0 ? room.lanPrecoHora : PRECO_HORA_PADRAO);
async function caixaLan(room) {
  const sala = room.id;
  const [linhas, pagos, recebidos] = await Promise.all([banco.lerTempo(sala), lan.pagosPorConta(sala, diaBr), banco.lerRecebidos(sala)]);
  for (const t of tempoPendente.values()) if (t.sala === sala) linhas.push({ ...t });
  // vez por conta/dia/máquina, menos o pago no mesmo dia e máquina
  const k = (c, d, m) => `${c}|${d}|${m}`;
  const vez = new Map();
  for (const l of linhas) vez.set(k(l.conta, l.dia, l.maquina), (vez.get(k(l.conta, l.dia, l.maquina)) || 0) + l.vez);
  const pago = new Map();
  for (const p of pagos.pagoSeg) pago.set(k(p.conta, p.dia, p.maquina), (pago.get(k(p.conta, p.dia, p.maquina)) || 0) + p.seg);
  const preco = precoHoraDe(room);
  const por = new Map();
  const de = (conta) => por.get(conta) || por.set(conta, { conta, vezSeg: 0, livreSeg: 0, ultimo: 0, recebido: 0, recebidos: [], stripe: 0, pagamentos: 0 }).get(conta);
  for (const [chave, s] of vez) {
    const [conta, dia] = chave.split('|');
    const c = de(conta);
    c.vezSeg += s;
    c.livreSeg += Math.max(0, s - (pago.get(chave) || 0));
    if (dia > (c.ultimoDia || '')) c.ultimoDia = dia;
  }
  for (const r of recebidos) {
    const c = de(r.conta);
    c.recebido += r.centavos;
    c.recebidos.push(r);
  }
  for (const [conta, s] of Object.entries(pagos.stripePorConta)) Object.assign(de(conta), { stripe: s.centavos, pagamentos: s.pagamentos });
  const fora = new Set(room.lanCaixaFora || []);
  const contas = [...por.values()].map((c) => {
    const naoCobra = fora.has(c.conta);
    const horas = Math.floor(c.livreSeg / 3600);
    const devido = naoCobra ? 0 : horas * preco;
    c.recebidos.sort((a, b) => b.quando - a.quando);
    return { ...c, vezSeg: Math.round(c.vezSeg), livreSeg: Math.round(c.livreSeg), horas, devido, falta: devido - c.recebido, naoCobra };
  }).filter((c) => c.horas || c.recebido || c.stripe)
    .sort((a, b) => a.naoCobra - b.naoCobra || b.falta - a.falta || b.devido - a.devido || b.stripe - a.stripe);
  const soma = (f) => contas.reduce((s, c) => s + c[f], 0);
  const cobradas = contas.filter((c) => !c.naoCobra);
  return { preco, contas, totais: { devido: soma('devido'), recebido: soma('recebido'), falta: contas.reduce((s, c) => s + Math.max(0, c.falta), 0), stripe: soma('stripe'), horas: cobradas.reduce((s, c) => s + c.horas, 0) }, semValor: pagos.semValor };
}

// o ranking para o painel do dono: por conta, o total de sempre, dos últimos 7 dias e de hoje (o que ainda não foi
// para o banco entra junto)
async function tempoLan(sala, agora = Date.now()) {
  const linhas = await banco.lerTempo(sala);
  for (const t of tempoPendente.values()) if (t.sala === sala) linhas.push({ ...t });
  const hoje = diaBr(agora), semana = diaBr(agora - 6 * 86400_000);
  const por = new Map();
  for (const l of linhas) {
    const c = por.get(l.conta) || { conta: l.conta, vez: 0, jogou: 0, vez7: 0, jogou7: 0, vezHoje: 0, jogouHoje: 0, ps5: 0, pc: 0, dias: new Set(), ultimo: 0 };
    c.vez += l.vez; c.jogou += l.jogou;
    if (l.dia >= semana) { c.vez7 += l.vez; c.jogou7 += l.jogou; }
    if (l.dia === hoje) { c.vezHoje += l.vez; c.jogouHoje += l.jogou; }
    c[l.maquina === 'ps5' ? 'ps5' : 'pc'] += l.vez;
    c.dias.add(l.dia);
    c.ultimo = Math.max(c.ultimo, l.ultimo);
    por.set(l.conta, c);
  }
  const desde = linhas.reduce((a, l) => (!a || l.dia < a ? l.dia : a), null);
  return { desde, contas: [...por.values()].map((c) => ({ ...c, dias: c.dias.size })).sort((a, b) => b.jogou - a.jogou || b.vez - a.vez) };
}
function estadoLan(room) {
  if (!room.config?.lanhouse?.ligada) return { ligada: false };
  const e = { ligada: true };
  // a fila: as contas em ordem (com os ids de cada uma na sala), o chamado e até quando, e quem pode jogar com
  // a máquina livre (livres: ids; null sem fila)
  e.fila = {};
  for (const m of lan.MAQUINAS) {
    const f = filaDe(room).estado(m);
    const contas = contasDaFila(room, m);
    e.fila[m] = { lista: f.lista.map((conta) => ({ conta, ids: idsDaConta(room, conta) })), chamada: f.chamada, livres: contas ? contas.flatMap((c) => idsDaConta(room, c)) : null };
  }
  for (const m of lan.MAQUINAS) {
    const atual = vezLan(room, m);
    const ids = atual ? [...room.users.values()].filter((u) => u.conta === atual.conta).map((u) => u.id) : [];
    // aberta: liberado até alguém novo entrar (sem fim)
    // semDublagem: quem alugou desmarcou a dublagem (o PC da casa manda só o som do jogo para ela)
    e[m] = { conta: atual?.conta ?? null, inicio: atual?.inicio ?? null, fim: atual?.fim ?? null, preparando: !!atual?.preparando, aberta: !!atual?.aberta, semDublagem: !!atual?.semDublagem, ids };
    // máquina sem aluguel com alguém no teste grátis: quem é e até quando (a barra mostra "Teste - João")
    const tm = testeNaMaquina(room, m);
    if (!atual && tm) e[m].teste = { conta: tm.conta, fim: tm.fim, ids: idsDaConta(room, tm.conta) };
  }
  // teste grátis (máquina sem ninguém alugado): quem está com os 2 min correndo (id -> fim) e quem já
  // usou o seu (pela conta ou pelo IP) e não joga mais de graça
  e.teste = {};
  e.semTeste = [];
  e.testeMin = testeMinDe(room);
  for (const u of room.users.values()) {
    // TV sem conta: não joga de graça (o teste é por conta); quem compartilha também a barra. Teste
    // desligado pelo dono: ninguém tem (a página abre o aluguel direto)
    if (!u.conta || !e.testeMin) {
      e.semTeste.push(u.id);
      continue;
    }
    const t = lan.teste(room.id, u.conta, u.marcas);
    if (t.fim) e.teste[u.id] = t.fim;
    else if (t.acabou) e.semTeste.push(u.id);
  }
  // a hora do servidor: a página conta quanto falta para o fim da vez pelo relógio daqui, não o dela
  e.agora = Date.now();
  return e;
}
// o que marca quem já usou o teste grátis (lanhouse.js teste): o IP, o número guardado no navegador e, no
// computador, o resumo da máquina (public/js/marca-aparelho.js)
function marcasDe(ip, marca) {
  const ok = (v) => typeof v === 'string' && /^[a-z0-9]{6,40}$/.test(v);
  const faixa = faixaDoIp(ip);
  return [ip ? `ip:${ip}` : null, ok(marca?.ap) ? `ap:${marca.ap}` : null, ok(marca?.pc) ? `pc:${marca.pc}` : null,
    ok(marca?.cel) && faixa ? `cel:${marca.cel}@${faixa}` : null].filter(Boolean);
}
// a faixa do IP (o celular troca de IP dentro dela na mesma operadora): IPv4 /24, IPv6 /48
function faixaDoIp(ip) {
  const v4 = String(ip || '').replace(/^::ffff:/i, '');
  if (/^d+.d+.d+.d+$/.test(v4)) return v4.split('.').slice(0, 3).join('.');
  const g = String(ip || '').toLowerCase().split(':');
  return g.length >= 4 && g.slice(0, 3).every((x) => /^[0-9a-f]{1,4}$/.test(x)) ? g.slice(0, 3).join(':') : null;
}
// a máquina de uma tela compartilhada: a do PS5 direto é o PS5, o resto é o PC
const maquinaDaTela = (sh) => (sh?.superficie === 'ps5' || sh?.titulo === 'PS5' ? 'ps5' : 'pc');
let ioLan = null;
function avisarLan(room, forcar = false) {
  if (!ioLan) return;
  const e = estadoLan(room);
  const chave = JSON.stringify({ ...e, agora: 0 });
  if (!forcar && chave === room.lanChave) return;
  room.lanChave = chave;
  ioLan.to(room.id).emit('lan', e);
}
// Lan house no PC: na virada da vez, o PC da casa (o hub, ver 'hub-jogos') abre o jogo que a pessoa
// escolheu ao reservar; acabou a vez e ninguém reservou a seguinte, fecha o que tinha aberto. Sem o
// hub na sala, tenta de novo a cada 5 s (vigiarLan).
// O mesmo com o PS5: na vez de alguém, o PC da casa liga o PS5 direto e põe na sala; acabou a vez, ele
// continua na sala (só sai se o dono tirar). O PC entra na sala na vez mesmo sem jogo escolhido.
async function vigiarJogoLan(room) {
  if (!ioLan || !room.config?.lanhouse?.ligada) return;
  room.lanMaquinas ??= {};
  let hubs = null;
  for (const m of lan.MAQUINAS) {
    const a = vezLan(room, m);
    const chave = a ? `${a.conta}|${m === 'pc' ? a.jogo || '' : ''}` : null;
    const st = (room.lanMaquinas[m] ??= { chave: undefined, aberto: false, hubs: [] });
    // a vez continua, mas o PC da casa que recebeu o pedido não está mais na sala (a página dele
    // recarregou: é outra conexão): repete o pedido para a página nova, que não o conhece
    if (chave === st.chave && !(a && st.aberto)) continue;
    hubs ??= (await ioLan.in(room.id).fetchSockets()).filter((s) => s.data.tela && s.data.hub);
    if (!hubs.length) return;
    if (chave === st.chave && hubs.some((s) => st.hubs.includes(s.id))) continue;
    // O PS5 fica na tela quando a vez acaba (pedido de 2026-11-26): quem estiver na sala continua vendo, e o
    // próximo (teste grátis ou aluguel) já entra jogando. Só o PC fecha o jogo que abriu para a vez.
    const acao = a ? 'abrir' : st.aberto && m !== 'ps5' ? 'fechar' : null;
    st.chave = chave;
    st.hubs = hubs.map((s) => s.id);
    if (!acao) continue;
    st.aberto = acao === 'abrir';
    // a resposta (abriu ou não) vai para quem alugou, se estiver na sala
    const quem = a ? [...room.users.values()].find((u) => u.conta === a.conta) : null;
    for (const s of hubs) {
      s.data.telaDe = quem?.id || null;
      s.emit('hub-pedido', { maquina: m, lan: true, acao, id: m === 'pc' ? a?.jogo || '' : '', de: a ? `${a.conta} (lan house)` : 'Lan house' });
    }
    const nome = m === 'pc' ? 'PC' : 'PS5';
    console.log(`[lan] ${room.id}: ${acao === 'abrir' ? `${nome} na sala para ${a.conta}${a.jogo && m === 'pc' ? ` (${a.jogoNome || a.jogo})` : ''}` : `${nome} sai da sala (acabou a vez)`}`);
  }
}

// pode mexer nas telas desta pessoa? (dono da tela sempre pode; fora da lan house, todo mundo; na
// lan house, com a máquina sem ninguém alugado na hora, quem ainda tem o teste grátis: os 2 min
// correndo ou ainda não começados)
// O dono da sala (quem entrou com a senha de dono, a empresa) joga sempre, sem aluguel (pedido do usuário, 2026-12-04).
function podeJogarLan(room, user, donoDaTela, tela) {
  if (!room.config?.lanhouse?.ligada || user === donoDaTela || user.donoSala) return true;
  const m = maquinaDaTela(tela);
  const atual = vezLan(room, m);
  if (atual) return !!user.conta && user.conta === atual.conta;
  const tm = testeNaMaquina(room, m);
  if (tm) return !!user.conta && user.conta === tm.conta;
  const fila = contasDaFila(room, m);
  if (fila && !fila.includes(user.conta)) return false;
  if (!testeMinDe(room)) return false; // teste grátis desligado pelo dono
  return !!user.conta && !lan.teste(room.id, user.conta, user.marcas).acabou;
}
// lan house: a pessoa entrou na sala (ou na conta): o tempo que o dono liberou para ela começa a contar agora
function comecarLiberadasDe(room, conta) {
  if (!conta || !room.config?.lanhouse?.ligada) return;
  lan.comecarLiberadas(room.id, conta).catch((err) => console.warn('[lan] começando o liberado', err.message));
}
// Só jogar de verdade começa o teste: entrar no modo jogo ('modo'), o "ainda estou aqui" ('vivo', a cada
// 0,5 s) e o controle todo solto não. Quem joga também segura os comandos enquanto o diagnóstico e o
// tutorial estão abertos (jogar.js e main.js seguraNoPreparo): os 2 min começam depois deles.
function contaNoTesteLan(ev) {
  if (!ev || ev.t === 'modo' || ev.t === 'vivo') return false;
  if (ev.t === 'pad') return !!(ev.b || ev.tp || ev.m || ['lx', 'ly', 'rx', 'ry', 'lt', 'rt'].some((k) => ev[k]));
  return true;
}
// o primeiro comando ao jogo numa máquina livre começa os 2 min do teste grátis desta pessoa; no
// fim, a sala fica sabendo (a tela de quem joga deixa de aceitar e abre o aluguel para ela)
function comecarTesteLan(room, user, tela) {
  if (user.donoSala) return; // o dono joga sem aluguel: não gasta teste grátis nem pega a máquina
  const m = maquinaDaTela(tela);
  if (!room.config?.lanhouse?.ligada || vezLan(room, m)) return;
  if (testeNaMaquina(room, m)) return; // outra pessoa já está no teste desta máquina (a própria já começou)
  const fila = contasDaFila(room, m);
  if (fila && !fila.includes(user.conta)) return;
  const fim = lan.comecarTeste(room.id, user.conta, user.marcas, testeMinDe(room) * 60_000);
  if (!fim) return;
  const inicio = Date.now();
  const conta = user.conta;
  (room.lanTesteMaq ??= {})[m] = { conta, fim };
  filaDe(room).comecouTeste(m, conta, fim);
  avisarLan(room, true);
  guardarIg(user);
  webhookTesteLan(room, 'teste_comecou', conta, m, inicio, fim).catch(() => {});
  // acabou: a sala fica sabendo e a fila anda já (o 1º é chamado sem esperar a volta de 5 s); o webhook avisa a
  // ferramenta de mensagens (o dono manda a promoção para o Instagram de quem testou)
  setTimeout(() => {
    vigiarFilaLan(room);
    avisarLan(room, true);
    webhookTesteLan(room, 'teste_acabou', conta, m, inicio, fim).catch(() => {});
  }, fim - Date.now() + 300).unref?.();
}

// A fila andando (a cada 5 s, e quando alguém entra ou sai): a máquina ficou livre, o 1º é chamado e tem 2 min
// para começar (teste grátis ou aluguel); não começou, passa para o seguinte. O liberado "até alguém novo" de
// outra pessoa acaba quando há fila (é o "alguém novo").
function vigiarFilaLan(room) {
  if (!ioLan || !room.config?.lanhouse?.ligada || !room.filaLan) return;
  const fila = room.filaLan;
  const presentes = new Set([...room.users.values()].map((u) => u.conta).filter(Boolean));
  let mudou = false;
  for (const m of lan.MAQUINAS) {
    if (!fila.lista(m).length && !fila.chamada(m)) continue;
    const vez = vezLan(room, m);
    const primeiro = fila.lista(m)[0]?.conta;
    if (vez?.aberta && primeiro && vez.conta !== primeiro && presentes.has(primeiro)) {
      lan.encerrar({ sala: room.id, maquina: m }).then((r) => {
        if (!r.ok) return;
        if (room.lanMaquinas?.[m]) room.lanMaquinas[m].aberto = false; // a máquina fica na sala para o chamado
        ioLan.to(room.id).emit('lan-novo', { nome: primeiro, id: null, maquinas: [m] });
        vigiarFilaLan(room);
        avisarLan(room, true);
      }).catch((err) => console.warn('[lan] fila: encerrando o liberado', err.message));
      continue;
    }
    for (const ev of fila.passo(m, { vez: vez?.conta ?? null, testando: testeNaMaquina(room, m), presentes })) {
      mudou = true;
      console.log(`[lan] ${room.id} ${m}: fila, ${ev.tipo} ${ev.conta}`);
      if (ev.tipo !== 'chamada' && ev.tipo !== 'passou') continue;
      for (const id of idsDaConta(room, ev.conta)) ioLan.to(id).emit('lan-fila-vez', { maquina: m, tipo: ev.tipo, ate: ev.ate ?? null });
    }
  }
  if (mudou) avisarLan(room, true);
}

// Prêmios. Cada um tem um intervalo mínimo por pessoa, para ninguém "farmar" repetindo.
const PREMIOS = {
  parkour: { qtd: 50, intervalo: 90_000, motivo: 'parkour completo' },
  volta: { qtd: 30, intervalo: 40_000, motivo: 'volta na pista' },
};
// vitória numa mesa: contra gente, ou contra o computador por nível (fácil, médio, difícil)
const PREMIO_JOGO = {
  xadrez: { gente: 100, bot: [20, 50, 100] },
  dama: { gente: 60, bot: [15, 40, 80] },
  velha: { gente: 40, bot: [5, 15, 40] },
};
const ultimoPremio = new Map(); // "nome:tipo" -> quando

// Mesa de dados: dois d6, aposta contra a banca. Pagamento = quanto ganha por moeda apostada.
const PAGA_SOMA = { 2: 30, 3: 15, 4: 10, 5: 7, 6: 6, 7: 4, 8: 6, 9: 7, 10: 10, 11: 15, 12: 30 };
const APOSTAS = {
  baixo: { paga: 1, ganha: (a, b) => a + b <= 6 },
  alto: { paga: 1, ganha: (a, b) => a + b >= 8 },
  sete: { paga: 4, ganha: (a, b) => a + b === 7 },
  dupla: { paga: 4, ganha: (a, b) => a === b },
  soma: { paga: (v) => PAGA_SOMA[v], ganha: (a, b, v) => a + b === v },
};
const APOSTA_MAX = 10_000;

function getRoom(id) {
  let room = rooms.get(id);
  if (!room) {
    room = {
      id,
      users: new Map(),
      slots: new Array(SHARE_SLOTS).fill(null), // chave do compartilhamento em cada tela
      main: 'media', // 'media' (o player do telão) ou a chave do compartilhamento fixado nele
      media: { provider: null, id: null, playing: false, time: 0, updatedAt: Date.now(), by: null },
      chat: [],
      jogos: novosJogos(),
      seq: 0, // último número dado a quem entrou: o "n" que identifica a pessoa no lote de posições
      mudou: new Map(), // n -> pessoa que mandou posição desde o último lote
      legado: 0, // abas de antes do lote, na sala "<id>:legado"
    };
    rooms.set(id, room);
  }
  return room;
}

// Xadrez de bruxo, dama gigante e jogo da velha 2. O servidor guarda só os lances e quem senta em cada lado
// (0 = brancas/claras, que começam). Quem confere as regras é o cliente — aqui só se garante que
// cada um joga na sua vez e no lado em que está sentado. 'bot' = computador, jogado pelo botDono.
const JOGOS = ['xadrez', 'dama', 'velha'];
const LANCE_RE = { xadrez: /^[a-h][1-8][a-h][1-8][qrbn]?$/, dama: /^[a-h][1-8]([-x][a-h][1-8]){1,12}$/, velha: /^[a-i][1-9]$/ };
const COR = ['w', 'b'];
// As mesmas regras do cliente (módulos ES em public/js): com elas o servidor recusa lance
// ilegal e sabe quem ganhou, para pagar as moedas. Carrega em segundo plano.
let REGRAS = null;
Promise.all(JOGOS.map((j) => import(`./public/js/${j}.js`)))
  .then((ms) => { REGRAS = Object.fromEntries(JOGOS.map((j, i) => [j, ms[i]])); })
  .catch((err) => console.warn('  Regras dos jogos não carregaram (lances sem conferência):', err.message));
const MAX_LANCES = 600;
function novosJogos() {
  // desde: em que lance cada lado sentou (só vale moeda quem jogou a partida inteira)
  return Object.fromEntries(JOGOS.map((j) => [j, { lances: [], lugares: [null, null], botDono: null, st: null, fim: null, desde: [0, 0], nivel: 1, nivelMin: 1 }]));
}
const jogoPublico = (j) => ({ lances: j.lances, lugares: j.lugares, botDono: j.botDono });
// tira a pessoa das mesas (saiu da sala); devolve as mesas que mudaram
function levantarDeTudo(room, id) {
  const mudou = [];
  for (const [nome, j] of Object.entries(room.jogos)) {
    let m = false;
    j.lugares = j.lugares.map((l) => {
      if (l === id || (l === 'bot' && j.botDono === id)) { m = true; return null; }
      return l;
    });
    if (!j.lugares.includes('bot')) j.botDono = null;
    if (m) mudou.push(nome);
  }
  return mudou;
}

// Evento de mouse/teclado vindo de quem controla: só os campos esperados, com limites.
function eventoDeControle(raw) {
  const e = obj(raw);
  const ev = eventoSemMarca(e);
  // modo jogo: cada evento vem marcado (o ajudante 1.4+ manda como jogo mesmo sem o "modo")
  if (ev && e.jogo === true && ['mouse', 'wheel', 'tecla'].includes(ev.t)) ev.jogo = true;
  // menu do jogo pelo celular: o mouse vai ao ponto x, y (o dedo) em vez de andar pelo delta
  if (ev?.t === 'mouse' && e.abs === true) ev.abs = true;
  return ev;
}

function eventoSemMarca(e) {
  const n =(v, a, b) => Math.min(b, Math.max(a, Number(v) || 0));
  const mod = n(e.mod, 0, 15) | 0;
  if (e.t === 'mouse' && ['down', 'up', 'move'].includes(e.a)) {
    const ev = { t: 'mouse', a: e.a, x: e.x === undefined && e.dx !== undefined ? 0.5 : n(e.x, 0, 1), y: e.y === undefined && e.dy !== undefined ? 0.5 : n(e.y, 0, 1), b: ['left', 'right', 'middle', 'x1', 'x2'].includes(e.b) ? e.b : 'left', n: n(e.n, 1, 3) | 0, arrastando: !!e.arrastando, mod };
    // modo jogo: movimento relativo (delta), sem posição — é o que gira a câmera num jogo
    if (e.a === 'move' && (e.dx !== undefined || e.dy !== undefined)) {
      ev.dx = n(e.dx, -4000, 4000);
      ev.dy = n(e.dy, -4000, 4000);
    }
    return ev;
  }
  // liga/desliga o modo jogo no ajudante nativo; rapido: quem joga pediu menos atraso (720p fixo)
  if (e.t === 'modo') {
    // vibra / ds: quem joga tem como sentir o tremor / tem um DualSense (controle.js, eventoDeControle)
    const m = { t: 'modo', jogo: !!e.jogo, rapido: !!e.rapido };
    if (typeof e.vibra === 'boolean') m.vibra = e.vibra;
    if (typeof e.ds === 'boolean') m.ds = e.ds;
    if ([432, 576, 720].includes(e.alt)) m.alt = e.alt; // a TV que não dá conta de mais linhas
    return m;
  }
  if (e.t === 'vivo') return { t: 'vivo' }; // modo jogo: quem joga ainda está aí (sem ele o ajudante solta as teclas)
  // controle virtual (PS5 pelo chiaki-ng): o estado inteiro do controle (ver pad-virtual.js)
  if (e.t === 'pad') {
    const r = (v, a) => Math.round(n(v, a, 1) * 1000) / 1000;
    // b: bits 0-16 do mapa padrão e 17 o clique do touchpad; tp: os dois dedos no touchpad do
    // DualSense, [x0, y0, x1, y1] de 0 a 1 (-1: sem dedo), só de quem tem um (ps5-touchpad.js)
    const pad = { t: 'pad', b: n(e.b, 0, 0x3ffff) | 0, lx: r(e.lx, -1), ly: r(e.ly, -1), rx: r(e.rx, -1), ry: r(e.ry, -1), lt: r(e.lt, 0), rt: r(e.rt, 0) };
    if (Array.isArray(e.tp) && e.tp.length === 4) pad.tp = e.tp.map((v) => r(v, -1));
    // m: o movimento do controle (movimento.js) — giroscópio em rad/s (±30), acelerômetro em g (±5),
    // orientação (quaternion); só o PS5 direto usa
    if (Array.isArray(e.m) && e.m.length === 10) {
      const lim = [30, 30, 30, 5, 5, 5, 1, 1, 1, 1];
      pad.m = e.m.map((v, i) => Math.round(n(v, -lim[i], lim[i]) * 10000) / 10000);
    }
    return pad;
  }
  if (e.t === 'wheel') return { t: 'wheel', x: n(e.x, 0, 1), y: n(e.y, 0, 1), dx: n(e.dx, -3000, 3000), dy: n(e.dy, -3000, 3000), mod };
  if (e.t === 'tecla' && (e.a === 'down' || e.a === 'up')) {
    // sem trim: a tecla de espaço é ' '. ag: veio do AltGr e dá um caractere (@, €...): do outro
    // lado vai como texto, e não como Ctrl+Alt+tecla
    const ev = { t: 'tecla', a: e.a, key: String(e.key ?? '').replace(/[\u0000-\u001f]/g, '').slice(0, 24), code: cleanText(e.code, 24), kc: n(e.kc, 0, 255) | 0, mod };
    if (e.ag === true) ev.ag = true;
    return ev;
  }
  if (e.t === 'texto') return { t: 'texto', s: String(e.s ?? '').slice(0, 2000) };
  // resposta de quem controla a um aviso do site (alert, confirm, prompt, "sair do site?")
  if (e.t === 'dialogo') return { t: 'dialogo', aceitar: !!e.aceitar, texto: String(e.texto ?? '').slice(0, 2000) };
  // barra de navegação da aba: voltar, avançar, recarregar ou abrir um endereço (só http/https)
  if (e.t === 'nav') {
    if (['voltar', 'avancar', 'recarregar'].includes(e.a)) return { t: 'nav', a: e.a };
    const url = enderecoWeb(e.url);
    return e.a === 'abrir' && url ? { t: 'nav', a: 'abrir', url } : null;
  }
  return null;
}

// O caminho de volta do controle: o que o site da tela controlada responde e só quem controla deve
// ver — um aviso do site esperando resposta (ou a notícia de que ele fechou), ou o texto do Ctrl+C.
const TIPOS_DE_AVISO = ['alert', 'confirm', 'prompt', 'beforeunload'];
function voltaDoControle(raw) {
  const e = obj(raw);
  if (e.t === 'copia') {
    const s = String(e.s ?? '').slice(0, 20_000);
    return s ? { t: 'copia', s } : null;
  }
  if (e.t === 'dialogo') {
    if (e.fechou) return { t: 'dialogo', fechou: true };
    if (!TIPOS_DE_AVISO.includes(e.tipo)) return null;
    const site = /^[a-z0-9.-]{1,100}$/i.test(String(e.site ?? '')) ? String(e.site).toLowerCase() : null;
    return { t: 'dialogo', tipo: e.tipo, msg: String(e.msg ?? '').slice(0, 500), padrao: String(e.padrao ?? '').slice(0, 200), site };
  }
  // o programa compartilhado está como administrador: o controle de quem mexeu não chega nele
  if (e.t === 'admin') return { t: 'admin', titulo: String(e.titulo ?? '').replace(/[\u0000-\u001f]/g, '').slice(0, 120) };
  // o controle virtual do PS5 não abriu no PC de quem compartilha (falta o driver ViGEmBus)
  if (e.t === 'pad-erro') return { t: 'pad-erro', erro: String(e.erro ?? '').replace(/[\u0000-\u001f]/g, '').slice(0, 80) };
  // o jogo do PS5 vibrou o controle virtual: motor grande (g) e pequeno (p), de 0 a 1
  if (e.t === 'tremor') {
    const f = (v) => Math.round(Math.min(1, Math.max(0, Number(v) || 0)) * 100) / 100;
    return { t: 'tremor', g: f(e.g), p: f(e.p), ...(e.h === true ? { h: true } : {}) };
  }
  // o jogo do PS5 mudou os gatilhos adaptativos: 11 bytes por gatilho (modo + parâmetros), como o
  // DualSense recebe (ver ps5-touchpad.js); e: L2, d: R2
  if (e.t === 'gatilhos') {
    const bytes = (v) => (Array.isArray(v) ? v.slice(0, 11).map((n) => Math.min(255, Math.max(0, Number(n) | 0))) : [0x05]);
    return { t: 'gatilhos', e: bytes(e.e), d: bytes(e.d) };
  }
  // modo jogo: como a tela está saindo do PC de quem compartilha (o relatório de quem joga)
  if (e.t === 'jogo-envio') {
    const num = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
    const txt = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').slice(0, 60) : null);
    return {
      t: 'jogo-envio', quando: num(e.quando), captura: num(e.captura), enviado: num(e.enviado), codificado: num(e.codificado),
      altura: num(e.altura), kbps: num(e.kbps), limite: txt(e.limite), motivo: txt(e.motivo), codificador: txt(e.codificador),
      placa: typeof e.placa === 'boolean' ? e.placa : null, imagemBaixa: typeof e.imagemBaixa === 'boolean' ? e.imagemBaixa : null,
      codMs: num(e.codMs), filaMs: num(e.filaMs),
      // modo turbo: a banda do codificador, os quadros pulados e os quadros-chave de lá
      turbo: e.turbo && typeof e.turbo === 'object'
        ? Object.fromEntries(['bandaKbps', 'pulados', 'puladosFila', 'trocasDeBanda', 'filaLaMs', 'chaves', 'chaveKB', 'chavesIgnoradas'].map((k) => [k, num(e.turbo[k])]))
        : null,
      // PS5 direto: os qps que o PS5 manda e, com o Lossless no PC de lá, os qps da câmera do OBS
      ps5: e.ps5 && typeof e.ps5 === 'object' ? { manda: num(e.ps5.manda), lossless: num(e.ps5.lossless), danos: num(e.ps5.danos) } : null,
      // a sonda e o ping do roteador de lá (culpa.js: de quem é a culpa)
      sonda: e.sonda && typeof e.sonda === 'object' ? Object.fromEntries(['n', 'p50', 'max', 'base', 'picos', 'falhas'].map((k) => [k, num(e.sonda[k])])) : null,
      roteador: e.roteador && typeof e.roteador === 'object' ? Object.fromEntries(['n', 'p50', 'max', 'falhas'].map((k) => [k, num(e.roteador[k])])) : null,
    };
  }
  // modo jogo: o jogo mostrou o cursor (menu) ou escondeu — quem joga troca o jeito de mexer o mouse
  if (e.t === 'cursor') return { t: 'cursor', livre: !!e.livre };
  return null;
}

// ZIP mínimo (deflate), só o que o "Extrair tudo" do Windows e o Chrome precisam.
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipDaPasta(raiz) {
  const zlib = require('zlib');
  const arquivos = [];
  const andar = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) andar(p);
      else arquivos.push(p);
    }
  };
  andar(raiz);
  const agora = new Date();
  const hora = (agora.getHours() << 11) | (agora.getMinutes() << 5) | (agora.getSeconds() >> 1);
  const dia = ((agora.getFullYear() - 1980) << 9) | ((agora.getMonth() + 1) << 5) | agora.getDate();
  const locais = [];
  const centrais = [];
  let pos = 0;
  for (const arq of arquivos.sort()) {
    const nome = Buffer.from(path.relative(raiz, arq).split(path.sep).join('/'), 'utf8');
    const dados = fs.readFileSync(arq);
    const comp = zlib.deflateRawSync(dados, { level: 9 });
    const crc = crc32(dados);
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0);
    loc.writeUInt16LE(20, 4); // versão para extrair
    loc.writeUInt16LE(0x0800, 6); // nomes em UTF-8
    loc.writeUInt16LE(8, 8); // deflate
    loc.writeUInt16LE(hora, 10);
    loc.writeUInt16LE(dia, 12);
    loc.writeUInt32LE(crc, 14);
    loc.writeUInt32LE(comp.length, 18);
    loc.writeUInt32LE(dados.length, 22);
    loc.writeUInt16LE(nome.length, 26);
    loc.writeUInt16LE(0, 28);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4); // feito com
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(hora, 12);
    cen.writeUInt16LE(dia, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(comp.length, 20);
    cen.writeUInt32LE(dados.length, 24);
    cen.writeUInt16LE(nome.length, 28);
    cen.writeUInt32LE(pos, 42); // onde começa o cabeçalho local
    locais.push(loc, nome, comp);
    centrais.push(cen, nome);
    pos += loc.length + nome.length + comp.length;
  }
  const central = Buffer.concat(centrais);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0);
  fim.writeUInt16LE(arquivos.length, 8);
  fim.writeUInt16LE(arquivos.length, 10);
  fim.writeUInt32LE(central.length, 12);
  fim.writeUInt32LE(pos, 16);
  return Buffer.concat([...locais, central, fim]);
}

function enderecoWeb(raw) {
  try {
    const u = new URL(String(raw ?? '').slice(0, 2000));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

function darMoedas(io, room, user, qtd, motivo) {
  if (!qtd) return;
  user.moedas = mudarSaldo(user.name, qtd);
  io.to(room.id).emit('moedas', { id: user.id, moedas: user.moedas, delta: qtd, motivo });
}

// prêmio com intervalo mínimo (parkour, volta)
function premiar(io, room, user, tipo) {
  const p = PREMIOS[tipo];
  const k = `${chaveNome(user.name)}:${tipo}`;
  const agora = Date.now();
  if (agora - (ultimoPremio.get(k) || 0) < p.intervalo) return;
  ultimoPremio.set(k, agora);
  darMoedas(io, room, user, p.qtd, p.motivo);
}

// Fim de partida: paga quem venceu (contra outra pessoa ou contra o computador). Jogar contra
// si mesmo, ou sentar no meio da partida, não vale.
function premiarJogo(io, room, mesa, j) {
  const v = j.fim?.vencedor;
  if (!v) return;
  const lado = COR.indexOf(v);
  const ganhador = room.users.get(j.lugares[lado]);
  const perdedor = j.lugares[1 - lado];
  if (!ganhador || !perdedor || perdedor === ganhador.id) return;
  if (j.desde[0] > 1 || j.desde[1] > 1) return;
  const tabela = PREMIO_JOGO[mesa];
  const qtd = perdedor === 'bot' ? tabela.bot[j.nivelMin] : tabela.gente;
  darMoedas(io, room, ganhador, qtd, `vitória ${mesa === 'velha' ? 'no jogo da velha 2' : mesa === 'dama' ? 'na dama' : 'no xadrez'}${perdedor === 'bot' ? ' contra o computador' : ''}`);
}

function publicUser(u) {
  return {
    id: u.id, n: u.n, name: u.name, color: u.color, mic: u.mic, cam: u.cam,
    shares: [...u.shares.values()],
    posto: u.posto,
    status: u.status, inativo: u.inativo, gestor: u.gestor, donoSala: !!u.donoSala, desde: u.statusDesde,
    p: u.p, r: u.r, a: u.a, photo: u.photo, shirt: u.shirt, char: u.char, arma: u.arma, health: u.health, ko: u.ko, moedas: u.moedas,
    criador: u.criador || null,
    oculto: !!u.oculto,
    aparelho: u.aparelho || null,
  };
}

// logo da empresa: o mesmo filtro da foto, com mais espaço (o navegador reduz para 512 px)
const MAX_LOGO = 160_000;
const cleanLogo = (value) => cleanPhoto(value, MAX_LOGO);

// Aceita só data URL de imagem, com tamanho limitado.
function cleanPhoto(value, max = MAX_PHOTO) {
  if (typeof value !== 'string') return null;
  if (value.length > max) return null;
  const tipos = ['data:image/jpeg;base64,', 'data:image/png;base64,', 'data:image/webp;base64,'];
  const prefixo = tipos.find((t) => value.startsWith(t));
  if (!prefixo) return null;
  const corpo = value.slice(prefixo.length);
  if (!corpo || !/^[A-Za-z0-9+/=]+$/.test(corpo)) return null;
  return value;
}

function dist(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

// Número vindo do cliente. Só converte valor simples: o Number() de uma lista aninhada mil vezes
// desce recursivo (toString/join) até estourar a pilha, e isso dentro de um handler derruba o
// processo — a sala inteira cai por um pacote de 40 KB.
const simples = (x) => x === null || typeof x !== 'object';
const num = (x) => (simples(x) ? Number(x) || 0 : 0);
// ponto [x, y, z] vindo do cliente: três números finitos, senão null
const ponto = (v) => (Array.isArray(v) && v.length === 3 && v.every((n) => simples(n) && Number.isFinite(Number(n))) ? v.map(Number) : null);
// O mesmo vale para todo handler (Number, String, template): pacote com lista ou objeto aninhado
// fundo demais é descartado na entrada (ver socket.use). Nenhuma mensagem do app passa de uns 5
// níveis; binário (Buffer) não é percorrido.
const fundoDemais = (v, n = 0) => {
  if (simples(v) || ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return false;
  if (n > 32) return true;
  for (const k in v) if (fundoDemais(v[k], n + 1)) return true;
  return false;
};

// Quantas vezes cada evento pode chegar de uma conexão numa janela [vezes, ms]: acima disso o
// pacote some (ver socket.use). São os que vão para a sala toda e que ninguém manda em rajada —
// sem isto, um laço no console enchia o chat ou fazia todo mundo redesenhar o boneco sem parar.
// Posição, controle e os lances dos jogos ficam de fora: têm ritmo próprio.
const RITMO = {
  chat: [6, 3000],
  photo: [3, 10_000],
  emote: [6, 1000],
  mic: [8, 1000],
  cam: [8, 1000],
  shirt: [8, 1000],
  arma: [8, 1000],
  color: [8, 1000],
  char: [8, 1000],
  status: [8, 1000],
  punch: [10, 1000],
};
function ritmoDoSocket() {
  const janelas = new Map();
  return (evento) => {
    const lim = RITMO[evento];
    if (!lim) return true;
    const agora = Date.now();
    let j = janelas.get(evento);
    if (!j || agora - j.ini > lim[1]) janelas.set(evento, (j = { ini: agora, n: 0 }));
    return ++j.n <= lim[0];
  };
}

function mediaSnapshot(room) {
  return { ...room.media, serverNow: Date.now() };
}

function mediaCurrentTime(m) {
  return m.playing ? m.time + (Date.now() - m.updatedAt) / 1000 : m.time;
}

// Payload de cliente pode ser qualquer coisa: null passa pelo "= {}" e derrubaria o processo.
const obj = (v) => (v && typeof v === 'object' ? v : {});

function cleanText(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);
}

// Uma pessoa pode compartilhar várias abas/janelas ao mesmo tempo, cada uma numa tela. A chave
// ("<id da pessoa>~<n>") é o que vai para o telão; o streamId liga a chave ao vídeo no WebRTC.
const donoDaChave = (key) => String(key).split('~')[0];

function shareExists(room, key) {
  return !!room.users.get(donoDaChave(key))?.shares.has(key);
}

// libera uma tela (key) ou todas as da pessoa; devolve as chaves liberadas
function freeShares(room, user, key = null) {
  const keys = key == null ? [...user.shares.keys()] : user.shares.has(key) ? [key] : [];
  for (const k of keys) {
    const sh = user.shares.get(k);
    if (sh.slot != null && room.slots[sh.slot] === k) room.slots[sh.slot] = null;
    user.shares.delete(k);
    if (room.main === k) room.main = 'media';
  }
  return keys;
}

// Com as 4 telas ocupadas, mais um compartilhamento vai direto para o telão, sem tela
// própria (slot null) — assim o telão mostra uma página e cada tela outra. Só um por sala.
function semTela(room) {
  for (const u of room.users.values()) for (const sh of u.shares.values()) if (sh.slot == null) return { user: u, share: sh };
  return null;
}

// As telas da sala: no Lazer, as 4 da parede do cinema; no escritório, as de parede de cada
// departamento, na ordem das salas, e depois os 3 monitores de cada posto de trabalho (a mesma
// planta que o navegador desenha). parede: quantas são de parede — as dos postos são só do dono.
function layoutTelas(cfg) {
  if (cfg?.modulo === 'escritorio' && cfg.departamentos?.length && ESCRITORIO) {
    const p = ESCRITORIO.planta(cfg.departamentos);
    return {
      total: p.totalTelas,
      parede: p.telasParede,
      salaDa: (i) => ESCRITORIO.comTelas(p).find((s) => i >= s.primeiraTela && i < s.primeiraTela + s.telas)?.id ?? null,
      faixa: (id) => ESCRITORIO.faixaDeTelas(p, id),
      temSala: (id) => ESCRITORIO.comTelas(p).some((s) => s.id === id),
      postoDa: (i) => ESCRITORIO.postoDaTela(p, i)?.id ?? null,
      faixaPosto: (id) => ESCRITORIO.faixaDoPosto(p, id),
      chaveDa: (i) => ESCRITORIO.chaveDaTela(p, i),
    };
  }
  return {
    total: SHARE_SLOTS, parede: SHARE_SLOTS, salaDa: () => null, faixa: () => [0, SHARE_SLOTS], temSala: () => false,
    postoDa: () => null, faixaPosto: () => null, chaveDa: (i) => `cinema:${i + 1}`,
  };
}

const salaDoPosto = (id) => String(id).split('-')[0];

function donoDoPosto(room, id) {
  for (const u of room.users.values()) if (u.posto === id) return u;
  return null;
}

// Sentou num posto livre: fica com ele. Vão para os 3 monitores as telas que estavam no posto
// antigo, nas telas de parede da sala do posto ou só no telão (nessa ordem, enquanto couber).
// Devolve os compartilhamentos que mudaram de tela, de quem forem.
function pegarPosto(room, user, id) {
  const layout = layoutTelas(room.config);
  const antigo = user.posto ? layout.faixaPosto(user.posto) : null;
  const naFaixa = (slot, f) => slot != null && !!f && slot >= f[0] && slot < f[1];
  const sala = salaDoPosto(id);
  const ordem = (sh) => (naFaixa(sh.slot, antigo) ? 0 : sh.slot != null ? 1 : 2);
  const levar = [...user.shares.values()]
    .filter((sh) => sh.slot == null || naFaixa(sh.slot, antigo) || layout.salaDa(sh.slot) === sala)
    .sort((a, b) => ordem(a) - ordem(b));
  user.posto = id;
  const faixa = layout.faixaPosto(id);
  const mudaram = [];
  for (const sh of levar) {
    const livre = telaLivre(room, faixa);
    if (livre === -1) break;
    if (sh.slot != null && room.slots[sh.slot] === sh.key) room.slots[sh.slot] = null;
    sh.slot = livre;
    room.slots[livre] = sh.key;
    mudaram.push({ user, share: sh });
  }
  // o que sobrou no posto antigo (não coube) volta para uma tela de parede ou para o telão
  for (const sh of user.shares.values()) {
    if (!naFaixa(sh.slot, antigo)) continue;
    room.slots[sh.slot] = null;
    const livre = telaLivre(room, [0, layout.parede]);
    sh.slot = livre === -1 ? null : livre;
    if (livre !== -1) room.slots[livre] = sh.key;
    mudaram.push({ user, share: sh });
  }
  for (let t = encaixarSemTela(room); t; t = encaixarSemTela(room)) mudaram.push(t);
  return mudaram;
}

// primeira tela livre entre [a, b). Tela com página fixa não conta como livre: o compartilhamento
// só vai para ela se a pessoa escolher aquela tela.
function telaLivre(room, [a, b]) {
  const paginas = room.config?.paginas;
  const chaveDa = paginas && Object.keys(paginas).length ? layoutTelas(room.config).chaveDa : null;
  for (let i = a; i < b; i++) if (room.slots[i] === null && !(chaveDa && paginas[chaveDa(i)])) return i;
  return -1;
}

// Mudou o modo ou os departamentos: refaz as telas. Cada compartilhamento tenta ficar no mesmo
// departamento, senão vai para qualquer tela livre, senão para o telão. Devolve as chaves que
// mudaram de tela (para avisar todo mundo).
function ajustarTelas(room, antes = layoutTelas(null)) {
  const depois = layoutTelas(room.config);
  // posto que deixou de existir (tirou o departamento, voltou para o Lazer): fica sem posto
  for (const u of room.users.values()) if (u.posto && !depois.faixaPosto(u.posto)) u.posto = null;
  const telas = [];
  for (const u of room.users.values()) {
    for (const sh of u.shares.values()) {
      if (sh.slot == null) continue;
      const posto = antes.postoDa(sh.slot);
      // tela de um posto: continua no posto (se ainda é dele); senão, na sala do posto
      telas.push({ sh, era: sh.slot, posto: posto && u.posto === posto ? posto : null, sala: posto ? salaDoPosto(posto) : antes.salaDa(sh.slot) });
    }
  }
  telas.sort((a, b) => a.era - b.era);
  room.slots = new Array(depois.total).fill(null);
  const mudaram = [];
  for (const t of telas) {
    let slot = t.posto ? telaLivre(room, depois.faixaPosto(t.posto)) : -1;
    if (slot === -1 && depois.temSala(t.sala)) slot = telaLivre(room, depois.faixa(t.sala));
    if (slot === -1) slot = telaLivre(room, [0, depois.parede]);
    t.sh.slot = slot === -1 ? null : slot;
    if (slot !== -1) room.slots[slot] = t.sh.key;
    if (t.sh.slot !== t.era) mudaram.push(t.sh.key);
  }
  // quem estava só no telão ganha uma tela, se sobrou
  for (let t = encaixarSemTela(room); t; t = encaixarSemTela(room)) mudaram.push(t.share.key);
  return mudaram;
}

// liberou uma tela: o compartilhamento que estava só no telão ganha ela
function encaixarSemTela(room) {
  const t = semTela(room);
  const livre = t ? telaLivre(room, [0, layoutTelas(room.config).parede]) : -1;
  if (!t || livre === -1) return null;
  t.share.slot = livre;
  room.slots[livre] = t.share.key;
  return t;
}

function attachSockets(io) {
  const futebolDoSocket = ligarFutebol(io, rooms, jogoLigado); // futebol de carro (futebol-servidor.js)
  const quadrasDoSocket = ligarQuadras(io, rooms, jogoLigado); // vôlei, basquete e boliche (quadras-servidor.js)
  const ceu = ligarCeu(io, rooms, jogoLigado, getBoards); // surf e mata-mata (ceu-servidor.js)
  const batalha = ligarBatalha(io, rooms, jogoLigado); // mata-mata em times (batalha-servidor.js)
  // os jogos do parque: dão moedas a quem vence
  const moedasDoJogo = (room, user, qtd, motivo) => darMoedas(io, room, user, qtd, motivo);
  const pingueDoSocket = ligarPingue(io, rooms, jogoLigado, moedasDoJogo); // pingue-pongue (pingue-servidor.js)
  const queimadaDoSocket = ligarQueimada(io, rooms, jogoLigado, moedasDoJogo); // queimada (queimada-servidor.js)
  const sinucaDoSocket = ligarSinuca(io, rooms, jogoLigado, moedasDoJogo); // sinuca (sinuca-servidor.js)
  const golfeDoSocket = ligarGolfe(io, rooms, jogoLigado, moedasDoJogo); // minigolfe (golfe-servidor.js)
  const cartasDoSocket = ligarCartas(io, rooms, jogoLigado, moedasDoJogo); // truco e uno (cartas-servidor.js)
  const pokerDoSocket = ligarPoker(io, rooms, jogoLigado, moedasDoJogo); // poker valendo as moedas (poker-servidor.js)
  const gincanaDoSocket = ligarGincana(io, rooms, jogoLigado, moedasDoJogo); // gincana no céu (gincana-servidor.js)
  const fantasmasDoSocket = ligarFantasmas(io, rooms, jogoLigado, moedasDoJogo); // caça-fantasmas (fantasmas-servidor.js)
  const kartDoSocket = ligarKart(io, rooms, jogoLigado, moedasDoJogo); // kart (kart-servidor.js)
  const pintaDoSocket = ligarPinta(io, rooms, jogoLigado, moedasDoJogo); // pinta-território (pinta-servidor.js)
  // o telão a serviço da música da sala ("música no telão"): sem autor (by), para ninguém receber o
  // aviso "fulano colocou um vídeo" a cada faixa que entra
  const telaoDaMusica = {
    carregar(room, id, time, playing) {
      Object.assign(room.media, { provider: 'youtube', id, playing, time: Math.max(0, time), updatedAt: Date.now(), by: null });
      room.main = 'media';
      io.to(room.id).emit('main', { source: 'media', by: null });
      io.to(room.id).emit('media', { ...mediaSnapshot(room), action: 'load' });
    },
    tocar(room, playing, time) {
      Object.assign(room.media, { playing, time: Math.max(0, time), updatedAt: Date.now() });
      io.to(room.id).emit('media', { ...mediaSnapshot(room), action: playing ? 'play' : 'pause' });
    },
    parar(room) {
      Object.assign(room.media, { provider: null, id: null, playing: false, time: 0, updatedAt: Date.now() });
      io.to(room.id).emit('media', { ...mediaSnapshot(room), action: 'stop' });
    },
    agora: (room) => ({ tempo: mediaCurrentTime(room.media), tocando: !!room.media.playing }),
  };
  const musicaDoSocket = ligarMusica(io, telaoDaMusica); // a fila de música da sala (musica-servidor.js)
  // alerta para os gestores que estão na sala (menos a própria pessoa)
  function avisarGestores(room, user, tipo, texto) {
    for (const u of room.users.values()) {
      if (u.gestor && u.id !== user.id) io.to(u.id).emit('alerta-gestor', { tipo, texto, id: user.id, nome: user.name, cor: user.color });
    }
  }

  // Posições em lote: a cada 30 ms, uma mensagem por sala com quem se mexeu desde a última,
  // 'states' = [n, x, y, z, r, a, s, n, ...], codificada uma vez só. Antes cada 'state' virava uma
  // mensagem para cada um dos outros: com 50 pessoas andando eram ~32 mil por segundo, e cada uma
  // é uma tarefa no navegador de quem recebe. Volátil: numa rede ruim o lote cai em vez de
  // enfileirar posição velha, e quem está parado repete a sua a cada 1 s (é o que cura um lote
  // perdido). Uns 30 ms e não 66: as pessoas mandam a 15 Hz, e com 66 cada boneco chegaria em
  // degraus de 66 e 133 ms. E 30, não 33: no Windows (npm run publico) o relógio anda de 15,6 em
  // 15,6 ms, e um intervalo de 33 vira 47.
  setInterval(() => {
    for (const room of rooms.values()) {
      if (!room.mudou.size) continue;
      // sozinho na sala, ou só abas de antes do lote: ninguém para receber
      if (room.users.size < 2 || room.legado >= room.users.size) {
        room.mudou.clear();
        continue;
      }
      const lote = [];
      let quem = null;
      for (const u of room.mudou.values()) {
        lote.push(u.n, u.p[0], u.p[1], u.p[2], u.r, u.a, u.s);
        quem = u;
      }
      // um só se mexeu: ele não precisa da própria posição. As abas antigas recebem 'state'.
      const fora = room.mudou.size === 1 ? [quem.id] : [];
      fora.push(`${room.id}:painel`); // o painel do dono no celular não desenha os bonecos
      if (room.legado) fora.push(`${room.id}:legado`);
      room.mudou.clear();
      io.to(room.id).except(fora).volatile.emit('states', lote);
    }
  }, 30);

  io.on('connection', (socket) => {
    socket.setMaxListeners(30); // cada jogo (quadras, parque...) escuta o próprio 'disconnect'
    let room = null;
    let user = null;
    // sem chamar o next o pacote some, sem chegar a nenhum handler (ver fundoDemais e RITMO)
    const noRitmo = ritmoDoSocket();
    socket.use((pacote, next) => {
      if (!fundoDemais(pacote) && noRitmo(pacote[0])) next();
    });

    futebolDoSocket(socket, () => ({ room, user }));
    quadrasDoSocket(socket, () => ({ room, user }));
    ceu.porSocket(socket, () => ({ room, user }));
    batalha.porSocket(socket, () => ({ room, user }));
    pingueDoSocket(socket, () => ({ room, user }));
    queimadaDoSocket(socket, () => ({ room, user }));
    sinucaDoSocket(socket, () => ({ room, user }));
    golfeDoSocket(socket, () => ({ room, user }));
    cartasDoSocket(socket, () => ({ room, user }));
    pokerDoSocket(socket, () => ({ room, user }));
    gincanaDoSocket(socket, () => ({ room, user }));
    fantasmasDoSocket(socket, () => ({ room, user }));
    kartDoSocket(socket, () => ({ room, user }));
    pintaDoSocket(socket, () => ({ room, user }));
    musicaDoSocket(socket, () => ({ room, user }));

    let entrando = false;
    let dono = false; // esta conexão provou ser o dono da sala (senha)
    socket.on('join', async (data, ack) => {
      if (room || entrando) return;
      entrando = true;
      const roomId = idDaSala(data?.room);
      // todo mundo entra com a conta (nome e senha, ver lanhouse.js); o nome na sala é o dela, do
      // jeito que a pessoa escreveu (só muda maiúscula/minúscula)
      const contaLan = data?.lan ? await lan.contaValida(data.lan) : null;
      // a TV (public/tv.html) entra sem conta para mostrar o telão e o QR do aluguel; só joga depois
      // que alguém a liga na conta pelo celular (ver 'tv-codigo' e /lan/tv)
      // o /jogar também entra sem conta enquanto a pessoa faz o login ("Visitante"): o teste da conexão com o PC do
      // jogo já roda nesse tempo. Não joga nada (podeJogarLan pede a conta); o 'lan-entrar' o transforma na conta
      // o painel do dono no celular (public/painel.html, pedido de 2026-12-04): entra sem conta, oculto como o
      // Visitante, já como dono (o passe de dono que o app guardou ou a senha de dono), sem a senha de entrada da
      // sala e sem receber as posições dos bonecos (não desenha o mundo)
      const painel = !contaLan && data?.painel === true;
      const visita = !contaLan && (data?.visita === true || painel);
      const tvSemConta = !contaLan && data?.tv === true && !visita;
      // a imagem do PS5 atrás do login do /jogar (tv.js ?fundo=1) é a TV sem conta, mas não é ninguém: oculta
      const fundoDoLogin = tvSemConta && data?.fundo === true;
      if (!contaLan && !tvSemConta && !visita) {
        entrando = false;
        return ack?.({ erro: 'conta' });
      }
      const escrito = cleanText(data?.name, 20).replace(/\s+/g, ' ').trim();
      const nome = tvSemConta ? 'TV' : painel ? 'Painel do dono' : visita ? 'Visitante' : escrito.toLowerCase() === contaLan ? escrito : contaLan;
      // configuração da sala e carteira vêm do banco: espera antes de entrar
      const sala = getRoom(roomId);
      await Promise.all([carregarSala(sala), contaLan ? carregarCarteira(nome) : null]);
      if (!socket.connected) return;
      if (painel) {
        const erro = (e, extra = {}) => {
          entrando = false;
          ack?.({ erro: e, ...extra });
        };
        if (!sala.senhaHash) return erro('sem-dono');
        if (data.donoPasse !== undefined) {
          // o passe guardado não gasta tentativa (como no 'sala-entrar'); vencido: a senha de dono mudou
          if (!passeDoPapelValido(sala, 'dono', data.donoPasse)) return erro('vencido');
        } else {
          if (!podeTentar(ipDe())) return erro('dono', { texto: 'Muitas tentativas. Espere alguns minutos.' });
          if (!senhaValida(data.donoSenha) || !confereSenha(data.donoSenha, sala.senhaHash)) return erro('dono', { texto: 'Senha de dono errada.' });
        }
        dono = true;
      } else if (!passeValido(sala, data?.passe)) {
        // sala com senha: só entra com o passe (ver /sala-acesso)
        entrando = false;
        return ack?.({ erro: 'senha' });
      }
      room = sala;
      user = {
        id: socket.id,
        n: ++room.seq, // curto e nunca repetido na sala: é ele que vai no lote de posições
        name: nome,
        color: /^#[0-9a-f]{6}$/i.test(data?.color) ? data.color : '#7c9cff',
        mic: !!data?.mic,
        cam: cleanText(data?.cam, 80) || null, // id do stream da webcam (vai no rosto do boneco)
        shares: new Map(), // chave -> { key, slot, streamId }
        shareSeq: 0,
        photo: cleanPhoto(data?.photo),
        shirt: SHIRTS.includes(data?.shirt) ? data.shirt : 'none',
        char: PERSONAGENS.includes(data?.char) ? data.char : 'padrao',
        arma: Object.hasOwn(ARMAS, data?.arma ?? '') ? data.arma : 'pistola',
        health: 1,
        ko: false,
        ultimoDado: 0,
        posto: null, // posto de trabalho do escritório ("ti-3"), se sentou num
        status: STATUS.includes(data?.status) ? data.status : 'disponivel', // presença escolhida
        inativo: false, // sem mexer em nada há um tempo (o navegador avisa)
        statusDesde: Date.now(),
        gestor: false, // provou a senha de gestor (ou de dono): recebe os alertas da equipe
        donoSala: dono, // provou a senha de dono: joga no modo jogo sem aluguel (podeJogarLan)
        ultimoChamado: 0,
        conta: contaLan, // a conta com que entrou (lanhouse.js): é ela que joga no horário reservado (null: TV sem conta)
        tv: data?.tv === true && !visita, // a página da TV ou o celular como controle dela (public/tv.html)
        visita, // o /jogar antes do login (vira a conta no 'lan-entrar')
        // conectado (recebe a imagem, faz o teste da conexão), mas fora do boneco, da lista, das contas e dos avisos
        // de entrada: o "Visitante" até o login e a imagem de fundo do login (pedido de 2026-11-27)
        oculto: visita || fundoDoLogin,
        ip: ipDe(),
        // o teste grátis da lan house é um por conta, um por IP e um por aparelho (public/js/marca-aparelho.js): em
        // 2026-12-01 a mesma pessoa testou com duas contas no mesmo PC, trocando de IP pela VPN do Opera
        marcas: marcasDe(ipDe(), data?.marca),
        ig: limparIg(data?.ig), // o nome do Instagram do link da campanha (origem-ig.js)
        p: [0, 0, -4], r: Math.PI, a: 0, s: 0,
      };
      user.moedas = saldoDe(user.name);
      room.users.set(socket.id, user);
      socket.join(roomId);
      if (painel) socket.join(`${roomId}:painel`);
      // aba aberta antes do lote de posições (join sem proto): não entende o 'states' e continua
      // recebendo um 'state' por posição. Só existe para a passagem de versão.
      if (!data?.proto) {
        user.legado = true;
        room.legado++;
        socket.join(`${roomId}:legado`);
      }

      ack?.({
        selfId: socket.id,
        room: roomId,
        users: [...room.users.values()].filter((u) => u.id !== socket.id).map(publicUser),
        media: mediaSnapshot(room),
        main: room.main,
        chat: room.chat,
        leaderboard: getBoards(roomId).parkour,
        fights: getBoards(roomId).fights,
        voltas: getBoards(roomId).voltas,
        jogos: Object.fromEntries(Object.entries(room.jogos).map(([k, j]) => [k, jogoPublico(j)])),
        moedas: user.moedas,
        sala: salaPublica(room),
        passe: room.entradaHash ? passeDa(room) : null,
        versao: VERSAO,
        lan: estadoLan(room),
        donoPasse: painel ? passeDoPapel(room, 'dono') : undefined, // o painel do dono guarda e volta sem a senha
      });
      socket.to(roomId).emit('user-joined', publicUser(user));
      if (user.conta) avisarLan(room);
      guardarIg(user);
      comecarLiberadasDe(room, user.conta);
      verNovoLan();
      if (!user.oculto) avisarGestores(room, user, 'entrou', `${user.name} entrou no sistema`);
      lobbyMudou();
    });

    // ---------------------------------------------------------- lan house
    // A página guarda o token da conta (login em /lan) e manda aqui ao entrar: daí em diante o
    // servidor sabe de quem é esta conexão, e ela joga quando for o horário dela.
    socket.on('lan-entrar', async (msg, ack) => {
      const r = resposta(ack);
      if (!room) return r({ ok: false });
      const conta = msg?.token ? await lan.contaValida(msg.token) : null;
      if (!room) return r({ ok: false });
      if (msg?.token && !conta) return r({ ok: false, erro: 'login' });
      if (user.conta === conta) return r({ ok: true, conta, lan: estadoLan(room), nome: user.name });
      user.conta = conta;
      // o "Visitante" do /jogar fez o login: ganha o nome da conta, a carteira e o aviso de entrada, sem refazer as
      // conexões (o teste da conexão que começou no login continua)
      if (user.visita && conta) {
        user.visita = false;
        user.oculto = false; // agora aparece, já com o nome da conta (user-update com oculto: false)
        const escrito = cleanText(msg?.nome, 20).replace(/\s+/g, ' ').trim();
        user.name = escrito.toLowerCase() === conta ? escrito : conta;
        await carregarCarteira(user.name);
        if (!room) return r({ ok: false });
        user.moedas = saldoDe(user.name);
        io.to(room.id).emit('user-update', { id: user.id, name: user.name, oculto: false });
        avisarGestores(room, user, 'entrou', `${user.name} entrou no sistema`);
        lobbyMudou();
      }
      avisarLan(room);
      guardarIg(user);
      comecarLiberadasDe(room, conta);
      verNovoLan();
      r({ ok: true, conta, lan: estadoLan(room), nome: user.name });
    });

    // Lan house: entrou alguém que ainda tem o teste grátis: o liberado "até alguém novo entrar" acaba e a
    // máquina fica livre para ela testar (lanhouse.js chegouNovo). Espera uns segundos para não contar o PC
    // da casa (marca '/tela liberar' logo ao entrar) nem o dono (o passe dele vai sozinho ao entrar).
    function verNovoLan() {
      setTimeout(async () => {
        if (!room?.config?.lanhouse?.ligada || !testeMinDe(room) || !user?.conta || !socket.connected || dono || socket.data.tela || user.shares.size) return;
        try {
          const paradas = await lan.chegouNovo(room.id, user.conta, user.marcas);
          if (!paradas.length) return;
          // a máquina continua na sala para a pessoa nova testar (o vigiarJogoLan não tira o PS5 nem fecha o jogo)
          for (const m of paradas) if (room.lanMaquinas?.[m]) room.lanMaquinas[m].aberto = false;
          // o aviso antes do estado novo: a página de quem jogava ainda sabe que a vez era "até alguém novo"
          io.to(room.id).emit('lan-novo', { nome: user.name, id: user.id, maquinas: paradas });
          avisarLan(room, true);
        } catch (err) {
          console.warn('[lan] chegou alguém novo', err.message);
        }
      }, 5000).unref?.();
    }

    // TV: o código do QR (ver /lan/tv). Um por conexão; some quando a TV sai.
    let meuCodigoTV = null;
    socket.on('tv-codigo', (_msg, ack) => {
      const r = resposta(ack);
      if (!user?.tv) return r({ ok: false });
      if (!meuCodigoTV) {
        meuCodigoTV = novoCodigoTV();
        tvCodigos.set(meuCodigoTV, { socket, ip: ipDe(), ua: String(socket.handshake.headers['user-agent'] || ''), dados: () => ({ room, user }) });
        socket.on('disconnect', () => tvCodigos.delete(meuCodigoTV));
      }
      r({ ok: true, codigo: meuCodigoTV });
    });

    // TV: o celular da mesma conta virou o controle (tv.js ligarToque) — a TV dessa conta entra (ou sai)
    // do modo jogo sozinha
    socket.on('tv-modo', (msg) => {
      if (!room || !user?.tv || !user.conta) return;
      for (const u of room.users.values()) {
        if (u !== user && u.tv && u.conta === user.conta) io.to(u.id).emit('tv-modo', { ligar: !!obj(msg).ligar });
      }
    });

    // O caminho de volta: a TV diz ao celular-controle da mesma conta em que tela está jogando (null: fora do
    // jogo). Os botões dele vão para essa tela, mesmo que o telão da sala já seja outro.
    socket.on('tv-tela', (msg) => {
      if (!room || !user?.tv || !user.conta) return;
      const tela = typeof obj(msg).tela === 'string' ? obj(msg).tela.slice(0, 80) : null;
      for (const u of room.users.values()) {
        if (u !== user && u.tv && u.conta === user.conta) io.to(u.id).emit('tv-tela', { tela });
      }
    });

    // lan house: os comandos ao jogo vão direto (WebRTC), sem passar por aqui. Quem compartilha a
    // tela avisa o primeiro comando de quem joga de graça, e os 2 min dessa pessoa começam.
    socket.on('lan-teste', (msg) => {
      const { id, key } = obj(msg);
      const tela = user?.shares.get(key);
      const quem = room?.users.get(id);
      if (!tela?.controle || !quem || quem === user) return;
      comecarTesteLan(room, quem, tela);
    });

    // lan house: a página de quem joga avisa a cada 30 s que a imagem está chegando e a página está aberta
    // (jogo-diag.js jogandoAgora); o contarTempoLan soma isso como "jogou de verdade" de quem está com a vez
    socket.on('lan-jogando', () => {
      if (room && user?.conta) jogandoLan.set(`${room.id}|${user.conta}`, Date.now());
    });

    // lan house: entrar ou sair da fila da vez de uma máquina (fila-lan.js)
    socket.on('lan-fila', (msg, ack) => {
      const r = resposta(ack);
      const { maquina, entrar } = obj(msg);
      if (!room?.config?.lanhouse?.ligada || !user?.conta) return r({ ok: false, erro: 'Entre com a sua conta para entrar na fila.' });
      if (!lan.MAQUINAS.includes(maquina)) return r({ ok: false });
      const fila = filaDe(room);
      if (!entrar) fila.sair(maquina, user.conta);
      else if (vezLan(room, maquina)?.conta === user.conta) return r({ ok: false, erro: 'A vez já é sua.' });
      else fila.entrar(maquina, user.conta);
      vigiarFilaLan(room);
      avisarLan(room, true);
      r({ ok: true, posicao: fila.posicao(maquina, user.conta) });
    });

    // ---------------------------------------------------------- dono da sala
    // Sala sem dono: quem chegar primeiro e criar a senha vira o dono. Com dono: só com a senha.
    const ipDe = () => String(socket.handshake.headers['x-forwarded-for'] || socket.handshake.address || '').split(',')[0].trim();
    const resposta = (ack) => (typeof ack === 'function' ? ack : () => {});
    const senhaValida = (s) => typeof s === 'string' && s.length >= 6 && s.length <= 100;

    socket.on('sala-dono', async (msg, ack) => {
      const r = resposta(ack);
      if (!room) return r({ ok: false, erro: 'Entre na sala primeiro.' });
      if (room.senhaHash) return r({ ok: false, erro: 'Esta sala já tem dono.' });
      const { senha } = obj(msg);
      if (!senhaValida(senha)) return r({ ok: false, erro: 'A senha precisa ter pelo menos 6 caracteres.' });
      room.senhaHash = hashSenha(senha);
      try {
        await guardarSala(room);
      } catch (err) {
        room.senhaHash = null;
        console.warn('[banco] salvando dono', err.code || err.message);
        return r({ ok: false, erro: 'Não deu para guardar a senha agora. Tente de novo.' });
      }
      virarDono(true);
      virarGestor();
      r({ ok: true, passe: passeDoPapel(room, 'dono') });
      io.to(room.id).emit('sala', salaPublica(room));
    });

    socket.on('sala-entrar', (msg, ack) => {
      const r = resposta(ack);
      if (!room?.senhaHash) return r({ ok: false, erro: 'Esta sala ainda não tem dono.' });
      const { senha, passe } = obj(msg);
      // o passe guardado não gasta tentativa: vai sozinho a cada entrada e não dá para adivinhar
      if (passe !== undefined) {
        if (!passeDoPapelValido(room, 'dono', passe)) return r({ ok: false, vencido: true });
      } else {
        if (!podeTentar(ipDe())) return r({ ok: false, erro: 'Muitas tentativas. Espere alguns minutos.' });
        if (!senhaValida(senha) || !confereSenha(senha, room.senhaHash)) return r({ ok: false, erro: 'Senha errada.' });
      }
      virarDono(true);
      virarGestor();
      r({ ok: true, passe: passeDoPapel(room, 'dono') });
    });
    // "Sair do modo empresa neste aparelho": deixa de ser dono e gestor (o navegador apaga os passes)
    socket.on('sala-sair', (_msg, ack) => {
      const r = resposta(ack);
      if (!user) return r({ ok: false });
      virarDono(false);
      if (user.gestor) {
        user.gestor = false;
        io.to(room.id).emit('user-update', { id: user.id, gestor: false });
      }
      r({ ok: true });
    });

    // Gestores: quem tem a senha de gestor (ou é o dono) recebe os alertas da equipe — quem ficou
    // ausente, inativo, em pausa, voltou, entrou ou saiu do sistema.
    // dono da sala nesta conexão; a pessoa na sala também (todos sabem: quem joga sem aluguel)
    function virarDono(on) {
      dono = on;
      if (!user || !!user.donoSala === on) return;
      user.donoSala = on;
      io.to(room.id).emit('user-update', { id: user.id, donoSala: on });
    }
    function virarGestor() {
      if (!user || user.gestor) return;
      user.gestor = true;
      io.to(room.id).emit('user-update', { id: user.id, gestor: true });
    }
    socket.on('sala-gestor', (msg, ack) => {
      const r = resposta(ack);
      if (!room?.gestorHash) return r({ ok: false, erro: 'O dono ainda não criou a senha de gestor.' });
      const { senha, passe } = obj(msg);
      if (passe !== undefined) {
        if (!passeDoPapelValido(room, 'gestor', passe)) return r({ ok: false, vencido: true });
      } else {
        if (!podeTentar(ipDe())) return r({ ok: false, erro: 'Muitas tentativas. Espere alguns minutos.' });
        if (typeof senha !== 'string' || senha.length > 100 || !confereSenha(senha, room.gestorHash)) return r({ ok: false, erro: 'Senha de gestor errada.' });
      }
      virarGestor();
      r({ ok: true, passe: passeDoPapel(room, 'gestor') });
    });
    socket.on('sala-gestor-senha', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala muda isso.' });
      const { senha } = obj(msg);
      if (senha && (typeof senha !== 'string' || senha.length < 4 || senha.length > 100)) {
        return r({ ok: false, erro: 'A senha de gestor precisa ter pelo menos 4 caracteres.' });
      }
      const antes = room.gestorHash;
      room.gestorHash = senha ? hashSenha(senha) : null;
      try {
        await guardarSala(room);
      } catch (err) {
        room.gestorHash = antes;
        console.warn('[banco] senha de gestor', err.code || err.message);
        return r({ ok: false, erro: 'Não deu para guardar agora. Tente de novo.' });
      }
      r({ ok: true });
      // outro mapa: os jogos que dependem de onde as coisas ficam começam do zero (todo mundo recarrega)
      if (antes.mapa !== room.config.mapa) {
        for (const k of ['pingue', 'quadras', 'queimada', 'sinuca', 'golfe', 'cartas', 'poker', 'kart', 'pinta']) delete room[k];
      }
      io.to(room.id).emit('sala', { ...salaPublica(room), por: user.name });
      lobbyMudou();
    });

    // presença: status escolhido (disponível, ocupado...) e se está inativo (sem mexer em nada)
    // como a pessoa joga (pedido de 2026-12-01: a faixa "Vez de…" da sala mostra PC / celular bom ou fraco, com
    // ou sem controle). Quem manda: o /jogar (jogar.js mandarAparelho) e a sala (main.js mandarAparelho)
    socket.on('aparelho', (msg) => {
      if (!user) return;
      const m = obj(msg);
      const ap = {
        tipo: m.tipo === 'celular' ? 'celular' : 'pc',
        controle: m.controle === true,
        fraco: typeof m.fraco === 'boolean' ? m.fraco : null,
        pagina: m.pagina === 'jogar' ? 'jogar' : 'sala',
      };
      if (JSON.stringify(ap) === JSON.stringify(user.aparelho || null)) return;
      user.aparelho = ap;
      io.to(room.id).emit('user-update', { id: user.id, aparelho: ap });
    });

    socket.on('status', (msg) => {
      if (!user) return;
      const m = obj(msg);
      const status = STATUS.includes(m.status) ? m.status : user.status;
      const inativo = typeof m.inativo === 'boolean' ? m.inativo : user.inativo;
      if (status === user.status && inativo === user.inativo) return;
      const parado = (u) => u.inativo || PARADO.includes(u.status);
      const antes = parado(user);
      user.status = status;
      user.inativo = inativo;
      user.statusDesde = Date.now();
      io.to(room.id).emit('user-update', { id: user.id, status, inativo, desde: user.statusDesde });
      const agora = parado(user);
      lobbyMudou();
      if (agora) avisarGestores(room, user, 'parado', `${user.name} ${inativo ? 'está inativo (sem mexer há 10 min)' : `ficou "${NOMES_STATUS[status]}"`}`);
      else if (antes) avisarGestores(room, user, 'voltou', `${user.name} voltou a trabalhar`);
    });

    // chamar alguém (o "toque no ombro"): o outro recebe um aviso com "Ir até"
    socket.on('chamar', (para) => {
      if (!user || !room.users.has(para) || para === user.id) return;
      const agora = Date.now();
      if (agora - user.ultimoChamado < 4000) return;
      user.ultimoChamado = agora;
      io.to(para).emit('chamado', { id: user.id, nome: user.name, cor: user.color });
    });

    // lan house: o dono libera horas de graça para uma conta, a partir de agora (lanhouse.js liberar)
    socket.on('lan-liberar', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala libera horário.' });
      if (!room.config?.lanhouse?.ligada) return r({ ok: false, erro: 'Ligue a lan house primeiro.' });
      const { conta, maquina, horas, minutos, jogo, ateNovo } = obj(msg);
      try {
        const res = await lan.liberar({ sala: room.id, conta, maquina, horas, minutos, jogo, ateNovo: ateNovo === true });
        // já está na sala: começa agora
        if (res.ok && [...room.users.values()].some((u) => u.conta === res.conta)) res.comecou = (await lan.comecarLiberadas(room.id, res.conta)).length > 0;
        r(res);
      } catch (err) {
        console.warn('[lan] liberar', err.message);
        r({ ok: false, erro: 'Não deu para liberar agora. Tente de novo.' });
      }
    });

    // lan house: o dono marca um horário de graça num dia e hora para uma conta (lanhouse.js marcar) e desmarca
    socket.on('lan-marcar', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala marca horário.' });
      if (!room.config?.lanhouse?.ligada) return r({ ok: false, erro: 'Ligue a lan house primeiro.' });
      const { conta, maquina, dia, hora, horas, jogo } = obj(msg);
      try {
        const res = await lan.marcar({ sala: room.id, conta, maquina, dia, hora, horas, jogo });
        if (res.ok) avisarLan(room, true);
        r(res);
      } catch (err) {
        console.warn('[lan] marcar', err.message);
        r({ ok: false, erro: 'Não deu para marcar agora. Tente de novo.' });
      }
    });
    // lan house: o dono monta um pacote com desconto (o mesmo horário vários dias) e recebe o link do pagamento
    // para mandar à pessoa (lanhouse.js pacote); e cancela o que ainda não foi pago
    socket.on('lan-pacote', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala monta pacote.' });
      if (!room.config?.lanhouse?.ligada) return r({ ok: false, erro: 'Ligue a lan house primeiro.' });
      const { conta, maquina, dia, hora, horasDia, dias, jogo } = obj(msg);
      const h = socket.handshake.headers;
      const host = String(h['x-forwarded-host'] || h.host || '').split(',')[0].trim();
      const proto = String(h['x-forwarded-proto'] || (socket.handshake.secure ? 'https' : 'http')).split(',')[0].trim();
      const origem = /^https?:\/\/[^/\s]+$/.test(String(h.origin || '')) ? String(h.origin) : `${proto}://${host}`;
      try {
        const res = await lan.pacote({ sala: room.id, conta, maquina, dia, hora, horasDia, dias, jogo, origem });
        if (res.ok) avisarLan(room, true);
        r(res);
      } catch (err) {
        console.warn('[lan] pacote', err.message);
        r({ ok: false, erro: 'Não deu para montar o pacote agora. Tente de novo.' });
      }
    });
    socket.on('lan-pacote-cancelar', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala cancela pacote.' });
      try {
        const res = await lan.cancelarPacote(room.id, obj(msg).id);
        if (res.ok) avisarLan(room, true);
        r(res);
      } catch (err) {
        console.warn('[lan] cancelar pacote', err.message);
        r({ ok: false, erro: 'Não deu agora. Tente de novo.' });
      }
    });
    // lan house: o dono põe ou tira horas do banco de horas de uma conta (lanhouse.js darHoras)
    // os campos de conta do painel da lan house: as 10 contas do banco que começam com o que o dono digitou
    socket.on('lan-contas-buscar', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false });
      const prefixo = String(obj(msg).prefixo ?? '').trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 20);
      if (!prefixo) return r({ ok: true, contas: [] });
      try {
        r({ ok: true, contas: await banco.buscarContas(prefixo, 10) });
      } catch (err) {
        console.warn('[lan] buscando contas', err.message);
        r({ ok: false });
      }
    });
    socket.on('lan-horas', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala mexe no banco de horas.' });
      const { conta, horas } = obj(msg);
      try {
        r(await lan.darHoras({ sala: room.id, conta, horas }));
      } catch (err) {
        console.warn('[lan] banco de horas', err.message);
        r({ ok: false, erro: 'Não deu agora. Tente de novo.' });
      }
    });
    // passar um horário da agenda para outra conta (lanhouse.js transferir)
    socket.on('lan-transferir', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala transfere horário.' });
      const { maquina, conta, inicio, fim, para } = obj(msg);
      try {
        const res = await lan.transferir({ sala: room.id, maquina, conta, inicio, fim, para });
        if (res.ok) {
          avisarLan(room, true);
          // a outra pessoa já na sala: o liberado/a vez dela começa sem esperar a volta de 5 s
          comecarLiberadasDe(room, res.para);
        }
        r(res);
      } catch (err) {
        console.warn('[lan] transferir', err.message);
        r({ ok: false, erro: 'Não deu agora. Tente de novo.' });
      }
    });
    socket.on('lan-desmarcar', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala desmarca horário.' });
      try {
        const res = await lan.desmarcar(room.id, obj(msg).ids);
        if (res.ok) avisarLan(room, true);
        r(res);
      } catch (err) {
        console.warn('[lan] desmarcar', err.message);
        r({ ok: false, erro: 'Não deu agora. Tente de novo.' });
      }
    });

    // lan house: o dono encerra a vez de agora numa máquina (lanhouse.js encerrar); em até 5 s o PC
    // da casa tira da sala o que a vez tinha posto (vigiarJogoLan)
    socket.on('lan-encerrar', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala encerra a vez.' });
      if (!room.config?.lanhouse?.ligada) return r({ ok: false, erro: 'A lan house está desligada.' });
      try {
        r(await lan.encerrar({ sala: room.id, maquina: obj(msg).maquina }));
      } catch (err) {
        console.warn('[lan] encerrar', err.message);
        r({ ok: false, erro: 'Não deu para encerrar agora. Tente de novo.' });
      }
    });

    // ---------------------------------------------------------- modal da lan house (só o dono)
    // liga/desliga, horário e minutos do teste grátis: vale na hora, sem o "Salvar para todos" da Empresa
    socket.on('lan-config', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala muda a lan house.' });
      const antes = room.config;
      room.config = { ...antes, lanhouse: limparLanhouse(msg, antes.lanhouse) };
      try {
        await guardarSala(room);
      } catch (err) {
        room.config = antes;
        console.warn('[banco] salvando a lan house', err.code || err.message);
        return r({ ok: false, erro: 'Não deu para guardar agora. Tente de novo.' });
      }
      r({ ok: true, lanhouse: room.config.lanhouse });
      io.to(room.id).emit('sala', { ...salaPublica(room), por: user.name });
      avisarLan(room, true);
      lobbyMudou();
    });
    // o que o modal mostra além do estado de todos ('lan'): agenda, pagando, liberados esperando, testes, preços
    // e as contas na sala agora (para o "Liberar")
    socket.on('lan-painel', async (_msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala vê isso.' });
      try {
        const p = await lan.painel(room.id);
        if (!room) return r({ ok: false });
        const naSala = [...new Set([...room.users.values()].filter((u) => u.conta && !u.oculto && !u.tv).map((u) => u.conta))].sort();
        // o Instagram de quem testou (veio pelo link da campanha)
        const igs = await banco.lerInstagrams(p.testes.map((t) => t.conta)).catch(() => ({}));
        for (const u of room?.users.values() || []) if (u.conta && u.ig) igs[u.conta] = u.ig;
        const testes = p.testes.map((t) => ({ ...t, instagram: igs[t.conta] || null }));
        const tempo = room ? await tempoLan(room.id).catch(() => null) : null;
        r({ ok: true, ...p, testes, naSala, tempo, testeMax: TESTE_MAX_MIN, webhook: room?.lanWebhook || '' });
      } catch (err) {
        console.warn('[lan] painel', err.message);
        r({ ok: false, erro: 'Não deu para carregar agora.' });
      }
    });
    // o caixa (caixaLan): ver, marcar o que recebeu por fora de uma conta, apagar um recebido, mudar o preço da hora
    socket.on('lan-caixa', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala vê isso.' });
      const m = obj(msg);
      const sala = room.id;
      try {
        if (m.acao === 'recebi') {
          const conta = cleanText(m.conta, 20).trim();
          const centavos = Math.round(Number(m.reais) * 100);
          if (!conta) return r({ ok: false, erro: 'Escolha a conta.' });
          if (!Number.isFinite(centavos) || !centavos || Math.abs(centavos) > 10_000_000) return r({ ok: false, erro: 'Valor inválido.' });
          await banco.salvarRecebido({ id: crypto.randomBytes(12).toString('hex'), sala, conta, centavos, nota: cleanText(m.nota || '', 80).trim() || null, quando: Date.now() });
          console.log(`[lan] ${sala}: recebido de ${conta} R$ ${(centavos / 100).toFixed(2)}`);
        } else if (m.acao === 'apagar') {
          await banco.apagarRecebido(sala, String(m.id || ''));
        } else if (m.acao === 'preco') {
          const centavos = Math.round(Number(m.reais) * 100);
          if (!Number.isFinite(centavos) || centavos < 100 || centavos > 100_000) return r({ ok: false, erro: 'Preço da hora entre R$ 1 e R$ 1.000.' });
          const antes = room.lanPrecoHora;
          room.lanPrecoHora = centavos;
          try {
            await guardarSala(room);
          } catch (err) {
            room.lanPrecoHora = antes;
            throw err;
          }
        } else if (m.acao === 'fora') {
          // não cobrar desta conta (a do dono, a de teste) ou voltar a cobrar
          const conta = cleanText(m.conta, 20).trim();
          if (!conta) return r({ ok: false });
          const antes = room.lanCaixaFora || [];
          room.lanCaixaFora = m.fora ? [...new Set([...antes, conta])].slice(-200) : antes.filter((c) => c !== conta);
          try {
            await guardarSala(room);
          } catch (err) {
            room.lanCaixaFora = antes;
            throw err;
          }
        } else if (m.acao === 'atualizar') lan.esquecerCaixa();
        if (!room) return r({ ok: false });
        r({ ok: true, ...(await caixaLan(room)) });
      } catch (err) {
        console.warn('[lan] caixa', err.code || err.message);
        r({ ok: false, erro: 'Não deu agora. Tente de novo.' });
      }
    });
    // o histórico de reservas (lan.historico): dias = 7, 30, 90 ou 0 (tudo)
    socket.on('lan-historico', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala vê isso.' });
      const d = Number(obj(msg).dias);
      const dias = [0, 7, 30, 90].includes(d) ? d : 30;
      try {
        const h = await lan.historico(room.id, dias);
        r({ ok: true, ...h });
      } catch (err) {
        console.warn('[lan] histórico', err.code || err.message);
        r({ ok: false, erro: 'Não deu para ler o histórico agora.' });
      }
    });
    // os saves do combo do GTA 6 (saves-lan.js): o painel, mudar uma coisa, e mandar salvar/carregar já
    socket.on('lan-saves', (_msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala vê isso.' });
      r({ ok: true, ...savesLan.painel(room) });
    });
    socket.on('lan-saves-guardar', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala muda isso.' });
      const antes = room.savesGta;
      const res = savesLan.guardar(room, obj(msg));
      if (!res.ok) return r(res);
      try {
        await guardarSala(room);
      } catch (err) {
        room.savesGta = antes;
        console.warn('[banco] salvando os saves', err.code || err.message);
        return r({ ok: false, erro: 'Não deu para guardar agora. Tente de novo.' });
      }
      r({ ok: true, ...savesLan.painel(room) });
    });
    socket.on('lan-saves-parar', async (_msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala faz isso.' });
      await savesLan.parar(io, room);
      r({ ok: true, ...savesLan.painel(room) });
    });
    socket.on('lan-saves-rodar', (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala faz isso.' });
      const res = savesLan.rodarJa(room, obj(msg));
      r(res.ok ? { ok: true, ...savesLan.painel(room) } : res);
      if (res.ok) savesLan.vigiar(io, room).catch(() => {});
    });
    // tirar alguém da fila de uma máquina
    socket.on('lan-fila-tirar', (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala mexe na fila.' });
      const { maquina, conta } = obj(msg);
      if (!lan.MAQUINAS.includes(maquina) || typeof conta !== 'string') return r({ ok: false });
      const saiu = filaDe(room).sair(maquina, conta);
      vigiarFilaLan(room);
      avisarLan(room, true);
      r(saiu ? { ok: true } : { ok: false, erro: 'Essa conta não está mais na fila.' });
    });
    // desfazer um tempo liberado que ainda não começou
    socket.on('lan-cancelar', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala desfaz isso.' });
      try {
        r(await lan.cancelarEsperando(room.id, obj(msg).id));
      } catch (err) {
        console.warn('[lan] cancelar liberado', err.message);
        r({ ok: false, erro: 'Não deu agora. Tente de novo.' });
      }
    });
    // dar outro teste grátis a uma conta (ela já usou o seu)
    // o webhook do teste grátis (modal da lan house, Ajustes): guardar ({ url }, '' tira) ou mandar um de exemplo
    socket.on('lan-webhook', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala muda o webhook.' });
      const m = obj(msg);
      if (m.testar) {
        if (!room.lanWebhook) return r({ ok: false, erro: 'Salve um endereço primeiro.' });
        const agora = Date.now();
        return r(await webhookLan(room, { evento: 'teste_acabou', exemplo: true, conta: 'exemplo', instagram: 'Nome do Instagram', maquina: 'PS5', inicio: new Date(agora - 120_000).toISOString(), fim: new Date(agora).toISOString(), inicioBr: dataHoraBr(agora - 120_000), fimBr: dataHoraBr(agora), minutos: 2, jaPagou: false, alugando: false }));
      }
      const url = limparWebhook(m.url);
      if (String(m.url ?? '').trim() && !url) return r({ ok: false, erro: 'Endereço inválido: comece com https://' });
      const antes = room.lanWebhook;
      room.lanWebhook = url;
      try {
        await guardarSala(room);
      } catch (err) {
        room.lanWebhook = antes;
        console.warn('[banco] salvando o webhook', err.code || err.message);
        return r({ ok: false, erro: 'Não deu para guardar agora. Tente de novo.' });
      }
      r({ ok: true, webhook: url });
    });
    socket.on('lan-novo-teste', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala dá outro teste.' });
      try {
        const res = await lan.novoTeste(room.id, obj(msg).conta);
        if (res.ok) {
          for (const m of lan.MAQUINAS) if (room.lanTesteMaq?.[m]?.conta === res.conta) delete room.lanTesteMaq[m];
          avisarLan(room, true);
        }
        r(res);
      } catch (err) {
        console.warn('[lan] outro teste', err.message);
        r({ ok: false, erro: 'Não deu agora. Tente de novo.' });
      }
    });

    socket.on('sala-config', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala muda isso.' });
      const antes = room.config;
      room.config = limparConfig(msg, antes);
      try {
        await guardarSala(room);
      } catch (err) {
        room.config = antes;
        console.warn('[banco] salvando sala', err.code || err.message);
        return r({ ok: false, erro: 'Não deu para guardar agora. Tente de novo.' });
      }
      r({ ok: true });
      io.to(room.id).emit('sala', { ...salaPublica(room), por: user.name });
      avisarLan(room);
      lobbyMudou();
      // outro modo ou outros departamentos, outras telas: quem mudou de tela fica sabendo
      const postos = new Map([...room.users.values()].map((u) => [u.id, u.posto]));
      const mudaram = ajustarTelas(room, layoutTelas(antes));
      for (const u of room.users.values()) if (u.posto !== postos.get(u.id)) io.to(room.id).emit('posto', { id: u.id, posto: u.posto });
      for (const key of mudaram) {
        const dono = room.users.get(donoDaChave(key));
        const sh = dono?.shares.get(key);
        if (sh) io.to(room.id).emit('share-update', { id: dono.id, ...sh });
      }
    });

    // Comercial: alguém fechou uma venda e toca o sino para todo mundo (no máximo a cada 8 s)
    socket.on('sino', () => {
      if (!user || room.config?.modulo !== 'escritorio' || !room.config.departamentos?.includes('comercial')) return;
      const agora = Date.now();
      if (agora - (room.ultimoSino || 0) < 8000) return;
      room.ultimoSino = agora;
      io.to(room.id).emit('sino', { nome: user.name, cor: user.color });
    });

    socket.on('sala-senha', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala muda isso.' });
      const { nova } = obj(msg);
      if (!senhaValida(nova)) return r({ ok: false, erro: 'A senha precisa ter pelo menos 6 caracteres.' });
      const antes = room.senhaHash;
      room.senhaHash = hashSenha(nova);
      try {
        await guardarSala(room);
      } catch (err) {
        room.senhaHash = antes;
        console.warn('[banco] trocando senha', err.code || err.message);
        return r({ ok: false, erro: 'Não deu para guardar agora. Tente de novo.' });
      }
      r({ ok: true, passe: passeDoPapel(room, 'dono') });
    });

    // senha de entrada: o dono põe, troca ou tira (vazia = sala aberta)
    socket.on('sala-entrada', async (msg, ack) => {
      const r = resposta(ack);
      if (!room || !dono) return r({ ok: false, erro: 'Só o dono da sala muda isso.' });
      const { senha } = obj(msg);
      if (senha && (typeof senha !== 'string' || senha.length < 4 || senha.length > 100)) {
        return r({ ok: false, erro: 'A senha da sala precisa ter pelo menos 4 caracteres.' });
      }
      const antes = room.entradaHash;
      room.entradaHash = senha ? hashSenha(senha) : null;
      try {
        await guardarSala(room);
      } catch (err) {
        room.entradaHash = antes;
        console.warn('[banco] senha de entrada', err.code || err.message);
        return r({ ok: false, erro: 'Não deu para guardar agora. Tente de novo.' });
      }
      r({ ok: true });
      // quem já está dentro continua podendo voltar (recarregar, reconectar) sem digitar nada
      io.to(room.id).emit('passe', room.entradaHash ? passeDa(room) : null);
      io.to(room.id).emit('sala', { ...salaPublica(room), por: user.name });
      lobbyMudou();
    });

    // Posição: só guarda e marca quem se mexeu; quem repassa é o lote (ver attachSockets). O soco e o
    // tiro conferem a distância com o user.p, e quem entra recebe a posição pelo publicUser.
    socket.on('state', (s) => {
      const p = ponto(s?.p);
      if (!user || !p) return;
      user.p = p;
      user.r = num(s.r);
      user.a = num(s.a);
      user.s = s.s ? 1 : 0;
      room.mudou.set(user.n, user);
      // abas de antes do lote: uma mensagem por posição, como era
      if (room.legado) socket.to(`${room.id}:legado`).volatile.emit('state', { id: user.id, p, r: user.r, a: user.a, s: user.s });
    });

    socket.on('signal', (msg) => {
      const { to, data } = obj(msg);
      if (!user || !room.users.has(to)) return;
      io.to(to).emit('signal', { from: user.id, data });
    });

    socket.on('mic', (on) => {
      if (!user) return;
      user.mic = !!on;
      io.to(room.id).emit('user-update', { id: user.id, mic: user.mic });
    });

    // webcam ligada (id do stream, para os outros acharem o vídeo no WebRTC) ou desligada (null)
    socket.on('cam', (streamId) => {
      if (!user) return;
      const cam = cleanText(streamId, 80) || null;
      if (cam === user.cam) return;
      user.cam = cam;
      io.to(room.id).emit('user-update', { id: user.id, cam });
    });

    // Cada chamada é mais uma aba/janela (ou um arquivo) numa tela livre. No escritório, numa tela
    // da sala onde a pessoa está (sala = id do departamento), se tiver alguma livre.
    socket.on('share-start', (msg, ack) => {
      const { streamId, sala, tela, superficie } = obj(msg);
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!user) return;
      const sid = cleanText(streamId, 80);
      if (!sid) return reply({ ok: false, error: 'Compartilhamento inválido.' });
      const layout = layoutTelas(room.config);
      // a pessoa escolheu a tela (de parede, ou um monitor do próprio posto pelo +): se ainda está
      // livre, é ela
      const meuPosto = user.posto ? layout.faixaPosto(user.posto) : null;
      const podeEssa = Number.isInteger(tela) && tela >= 0 && (tela < layout.parede || (!!meuPosto && tela >= meuPosto[0] && tela < meuPosto[1]));
      const escolhida = podeEssa && !room.slots[tela] ? tela : -1;
      if (Number.isInteger(tela) && escolhida === -1) return reply({ ok: false, error: 'Essa tela acabou de ser ocupada. Escolha outra.' });
      // na sala do próprio posto: nos monitores dele; senão numa tela de parede da sala
      const noPosto = escolhida === -1 && user.posto && sala === salaDoPosto(user.posto) ? telaLivre(room, layout.faixaPosto(user.posto)) : -1;
      const naSala = escolhida === -1 && noPosto === -1 && typeof sala === 'string' && layout.temSala(sala) ? telaLivre(room, layout.faixa(sala)) : -1;
      let slot = escolhida !== -1 ? escolhida : noPosto !== -1 ? noPosto : naSala !== -1 ? naSala : telaLivre(room, [0, layout.parede]);
      if (slot === -1) {
        if (semTela(room)) return reply({ ok: false, error: 'Todas as telas e o telão já estão ocupados.' });
        slot = null; // vai direto para o telão
      }
      const key = `${user.id}~${++user.shareSeq}`;
      // site/titulo: em que página a aba compartilhada está (só o domínio, nunca o endereço inteiro)
      // superficie: aba, janela ou tela inteira — o vídeo que chega aos outros não diz (só o de quem
      // captura), e é por ela que eles sabem se dá para usar o modo jogo
      const share = { key, slot, streamId: sid, controle: false, site: null, titulo: null, superficie: ['browser', 'window', 'monitor', 'ps5'].includes(superficie) ? superficie : null };
      if (slot != null) room.slots[slot] = key;
      user.shares.set(key, share);
      // Telão vazio? Fixa a tela compartilhada nele automaticamente.
      if (slot == null || (room.main === 'media' && !room.media.id)) room.main = key;
      io.to(room.id).emit('share-update', { id: user.id, ...share });
      io.to(room.id).emit('main', { source: room.main, by: null });
      reply({ ok: true, slot, key });
    });

    // Sentou na cadeira de um posto de trabalho do escritório: se está livre, fica sendo dele.
    socket.on('posto', (msg, ack) => {
      const r = resposta(ack);
      if (!user) return r({ ok: false });
      const id = typeof msg?.id === 'string' ? msg.id : '';
      if (!layoutTelas(room.config).faixaPosto(id)) return r({ ok: false, erro: 'Esse posto não existe mais.' });
      if (user.posto === id) return r({ ok: true });
      const outro = donoDoPosto(room, id);
      if (outro) return r({ ok: false, dono: outro.name });
      const mudaram = pegarPosto(room, user, id);
      io.to(room.id).emit('posto', { id: user.id, posto: id });
      for (const t of mudaram) io.to(room.id).emit('share-update', { id: t.user.id, ...t.share });
      r({ ok: true });
    });

    // sem chave: para todas as telas da pessoa
    socket.on('share-stop', (key) => {
      if (!user) return;
      const keys = freeShares(room, user, typeof key === 'string' ? key : null);
      for (const k of keys) io.to(room.id).emit('share-update', { id: user.id, key: k, gone: true });
      if (!keys.length) return;
      const t = encaixarSemTela(room);
      if (t) io.to(room.id).emit('share-update', { id: t.user.id, ...t.share });
      io.to(room.id).emit('main', { source: room.main, by: null });
    });

    // Controle remoto de aba (precisa da extensão do lado de quem compartilha). Só repassa para
    // telas em que o dono ligou "Permitir controle", e só eventos de mouse/teclado bem formados.
    socket.on('controle-permitir', (msg) => {
      const sh = user?.shares.get(msg?.key);
      if (!sh) return;
      sh.controle = !!msg.on;
      io.to(room.id).emit('share-update', { id: user.id, ...sh });
    });

    // A aba compartilhada mudou de página: mostra o site na barra de navegação de quem controla.
    // Só o domínio vai para a sala — o endereço completo pode ter código de login, token etc.
    socket.on('share-info', (msg) => {
      const sh = user?.shares.get(obj(msg).key);
      if (!sh) return;
      const site = /^[a-z0-9.-]{1,100}$/i.test(String(msg.site ?? '')) ? String(msg.site).toLowerCase() : null;
      const titulo = cleanText(msg.titulo, 120) || null;
      if (site === sh.site && titulo === sh.titulo) return;
      Object.assign(sh, { site, titulo });
      io.to(room.id).emit('share-update', { id: user.id, ...sh });
    });

    let ctrlJanela = 0;
    let ctrlConta = 0;
    socket.on('controle', (msg) => {
      if (!user || typeof msg?.key !== 'string') return;
      const dono = room.users.get(donoDaChave(msg.key));
      if (!dono?.shares.get(msg.key)?.controle) return;
      if (!podeJogarLan(room, user, dono, dono.shares.get(msg.key))) return;
      const agora = Date.now();
      if (agora - ctrlJanela > 1000) { ctrlJanela = agora; ctrlConta = 0; }
      // Mais de 120 eventos por segundo é abuso. Movimento e roda caem primeiro (o próximo corrige
      // o que caiu); clique, soltura e tecla só acima de 240 — antes, uma soltura perdida no meio
      // de uma rajada de movimentos deixava botão ou Ctrl preso do outro lado.
      const repete = msg.ev?.t === 'wheel' || (msg.ev?.t === 'mouse' && msg.ev?.a === 'move');
      if (++ctrlConta > (repete ? 120 : 240)) return;
      const ev = eventoDeControle(msg.ev);
      if (!ev) return;
      if (contaNoTesteLan(ev) && user !== dono) comecarTesteLan(room, user, dono.shares.get(msg.key));
      // quem mexeu em cada tela, e quando: só essa pessoa recebe a volta do controle (controle-volta)
      user.controlou ??= new Map();
      user.controlou.set(msg.key, agora);
      if (user.controlou.size > 20) user.controlou.delete(user.controlou.keys().next().value);
      io.to(dono.id).emit('controle', { key: msg.key, ev, de: user.name, deId: user.id });
    });

    // A volta do controle (ver voltaDoControle): só o dono da tela manda, e só para quem mexeu
    // nela nos últimos minutos — ninguém recebe um texto na área de transferência sem ter pedido.
    let voltaJanela = 0;
    let voltaConta = 0;
    let tremorConta = 0;
    socket.on('controle-volta', (msg) => {
      const m = obj(msg);
      if (!user || typeof m.key !== 'string' || !user.shares.has(m.key) || typeof m.para !== 'string') return;
      const para = room.users.get(m.para);
      const agora = Date.now();
      if (!para || para === user || !(agora - (para.controlou?.get(m.key) ?? 0) < 10 * 60_000)) return;
      // a vibração do PS5 tem a conta dela (até 25 por segundo, ver TREMOR_MS no main.js)
      const tremor = ['tremor', 'gatilhos'].includes(obj(m.ev).t);
      if (agora - voltaJanela > 1000) { voltaJanela = agora; voltaConta = 0; tremorConta = 0; }
      if (tremor ? ++tremorConta > 30 : ++voltaConta > 10) return;
      const ev = voltaDoControle(m.ev);
      if (ev) io.to(para.id).emit('controle-volta', { key: m.key, ev, de: user.name });
    });

    socket.on('main', (source) => {
      if (!user || typeof source !== 'string') return;
      if (source !== 'media' && !shareExists(room, source)) return;
      room.main = source;
      io.to(room.id).emit('main', { source, by: user.name });
    });

    socket.on('media', (raw) => {
      const msg = obj(raw);
      if (!user) return;
      const m = room.media;
      const now = Date.now();
      const current = mediaCurrentTime(m);
      // o clipe não toca no player deste navegador: só importa para a música no telão (pula a faixa)
      if (msg.action === 'erro') {
        if (m.provider === 'youtube') musicaDoSocket.doTelao.erro(room, m.id);
        return;
      }
      const daMusica = m.provider === 'youtube' ? m.id : null; // o que tocava antes desta ação
      switch (msg.action) {
        case 'load': {
          const provider = String(msg.provider || '');
          const id = typeof msg.id === 'string' ? msg.id.trim() : '';
          if (!Object.hasOwn(MEDIA_IDS, provider) || !MEDIA_IDS[provider](id)) return;
          const t = Number(msg.time);
          Object.assign(m, { provider, id, playing: true, time: Number.isFinite(t) && t > 0 ? t : 0 });
          room.main = 'media';
          // sem autor: quem avisa "fulano colocou um vídeo" é o evento 'media' logo abaixo (evita aviso duplo)
          io.to(room.id).emit('main', { source: 'media', by: null });
          break;
        }
        case 'play':
        case 'pause': {
          if (!m.id) return;
          const t = Number(msg.time);
          Object.assign(m, { playing: msg.action === 'play', time: Number.isFinite(t) && t >= 0 ? t : current });
          break;
        }
        case 'seek': {
          const t = Number(msg.time);
          if (!m.id || !Number.isFinite(t)) return;
          m.time = Math.max(0, t);
          break;
        }
        case 'ended': {
          // todos avisam o fim; só o primeiro conta (os outros chegam com o vídeo já parado)
          if (!(m.playing && current > 3)) return;
          Object.assign(m, { playing: false, time: current, updatedAt: now });
          io.to(room.id).emit('media', { ...mediaSnapshot(room), action: 'ended' });
          // música no telão: entra a próxima da fila (que carrega no telão)
          if (daMusica) musicaDoSocket.doTelao.acabou(room, daMusica);
          return;
        }
        case 'stop': Object.assign(m, { provider: null, id: null, playing: false, time: 0 }); break;
        default: return;
      }
      m.updatedAt = now;
      m.by = user.name;
      io.to(room.id).emit('media', { ...mediaSnapshot(room), action: msg.action });
      // a música no telão acompanha o player dele, ou sai quando alguém põe outra coisa ali
      if (msg.action === 'load' || msg.action === 'stop') musicaDoSocket.doTelao.trocou(room);
      else musicaDoSocket.doTelao.mexeu(room);
    });

    // /pix: o dono da sala põe, tira ou acerta as moedas de quem está na sala. Não vai para o chat:
    // a resposta (ou o erro) chega só para quem mandou, num 'chat-aviso'.
    //   /pix adicionar 10000 lokao1600 · /pix remover 500 kazu · /pix ajustar 10000 lokao1600
    function pix(texto) {
      const aviso = (t) => socket.emit('chat-aviso', { text: t, t: Date.now() });
      if (!dono) return aviso('Só o dono da sala pode usar o /pix.');
      const m = /^\/pix\s+(\S+)\s+(\d[\d.]*)\s+(.+)$/i.exec(texto);
      const acao = m?.[1].toLowerCase();
      if (!['adicionar', 'remover', 'ajustar'].includes(acao)) {
        return aviso('Use: /pix adicionar|remover|ajustar valor nome — ex.: /pix ajustar 10000 lokao1600');
      }
      const valor = Number(m[2].replace(/\./g, '')); // 10.000 = 10000
      if (!Number.isSafeInteger(valor) || valor > PIX_MAX) return aviso(`Valor demais: o máximo é ${fmtMoedas(PIX_MAX)}.`);
      if (!valor && acao !== 'ajustar') return aviso('O valor precisa ser maior que zero.');
      const nome = m[3].trim();
      const pessoas = [...room.users.values()];
      // a carteira é do nome: quem estiver com ele em duas abas recebe nas duas
      const alvos = pessoas.filter((u) => chaveNome(u.name) === chaveNome(nome));
      if (!alvos.length) {
        const parecidos = [...new Set(pessoas.map((u) => u.name).filter((n) => chaveNome(n).includes(chaveNome(nome))))];
        return aviso(`Ninguém chamado "${nome}" na sala.${parecidos.length ? ` Quis dizer ${parecidos.slice(0, 3).join(', ')}?` : ''}`);
      }
      const quem = alvos[0].name;
      const antes = saldoDe(quem);
      const alvo = acao === 'ajustar' ? valor : Math.min(PIX_MAX, antes + (acao === 'adicionar' ? valor : -valor));
      const depois = mudarSaldo(quem, alvo - antes);
      const delta = depois - antes;
      for (const u of alvos) {
        u.moedas = depois;
        if (delta) io.to(room.id).emit('moedas', { id: u.id, moedas: depois, delta, motivo: 'pix do dono da sala', pix: true });
      }
      aviso(acao === 'ajustar'
        ? `Pix: ${quem} agora tem ${fmtMoedas(depois)} moedas (tinha ${fmtMoedas(antes)}).`
        : `Pix: ${delta >= 0 ? '+' : '−'}${fmtMoedas(Math.abs(delta))} moedas ${delta >= 0 ? 'para' : 'de'} ${quem} (agora tem ${fmtMoedas(depois)}).`);
    }

    socket.on('chat', (text) => {
      if (!user) return;
      const clean = cleanText(text, 400);
      if (!clean) return;
      if (/^\/pix(\s|$)/i.test(clean)) return pix(clean);
      if (/^\/tela(\s|$)/i.test(clean)) return; // o /tela é comando (ver 'tela-pedir'): não vai para o chat
      const msg = { id: user.id, name: user.name, color: user.color, text: clean, t: Date.now() };
      room.chat.push(msg);
      if (room.chat.length > MAX_CHAT) room.chat.shift();
      io.to(room.id).emit('chat', msg);
    });

    // ------------------------------------------------------------ /tela
    // Um PC que fica na sala (o PC de casa do dono) é marcado uma vez, nele mesmo, com "/tela liberar".
    // O dono da sala (provou a senha de dono) manda "/tela <nick>" de qualquer outro aparelho e esse
    // PC compartilha a tela inteira com áudio e libera o controle (o ajudante do Windows aperta o
    // seletor do Chrome lá). PC não marcado nunca recebe o pedido; quem não é dono não consegue pedir.
    socket.on('tela-atender', (on, ack) => {
      if (!user) return;
      socket.data.tela = !!on;
      if (!on && socket.data.hub) {
        socket.data.hub = null;
        io.to(room.id).emit('hub-mudou');
      }
      if (typeof ack === 'function') ack({ ok: true });
    });
    socket.on('tela-pedir', async (msg, ack) => {
      const r = typeof ack === 'function' ? ack : () => {};
      if (!user) return r({ ok: false, erro: 'fora' });
      if (!dono) return r({ ok: false, erro: 'dono' });
      const nick = cleanText(obj(msg).nick, 20).toLowerCase();
      if (!nick) return r({ ok: false, erro: 'nick' });
      const alvos = (await io.in(room.id).fetchSockets()).filter((s) => s.id !== socket.id
        && room.users.get(s.id)?.name.toLowerCase() === nick);
      if (!alvos.length) return r({ ok: false, erro: 'ninguem' });
      const liberados = alvos.filter((s) => s.data.tela);
      if (!liberados.length) return r({ ok: false, erro: 'nao-liberado' });
      const acao = obj(msg).acao === 'parar' ? 'parar' : 'compartilhar';
      for (const s of liberados) {
        s.data.telaDe = socket.id; // a resposta (deu ou não deu) volta só para quem pediu
        s.emit('tela-pedido', { acao, de: user.name });
      }
      r({ ok: true, pcs: liberados.length });
    });
    socket.on('tela-resposta', (msg) => {
      if (!user || !socket.data.telaDe) return;
      const m = obj(msg);
      io.to(socket.data.telaDe).emit('tela-resposta', { de: user.name, ok: !!m.ok, texto: cleanText(m.texto, 300), jogo: !!m.jogo });
    });

    // ------------------------------------------------------------ jogos do PC (o hub)
    // O PC liberado para o /tela que tem a pasta "Jogos da Sala 3D" manda o catálogo (nome, ícone, capa
    // e o número na Steam de cada atalho; nunca o caminho). O dono da sala vê o catálogo (/jogos) e
    // escolhe: o PC fecha o jogo de antes, abre o escolhido e compartilha pelo OBS com o controle
    // liberado. As respostas voltam pelo 'tela-resposta' (com jogo: true).
    const imagem = (s, max) => (typeof s === 'string' && s.length <= max && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(s) ? s : null);
    // o PC da casa terminou de trocar o save do GTA 6 (public/js/saves-ps5.js)
    socket.on('saves-passo', (msg) => {
      if (!room || !socket.data.tela || !socket.data.hub) return;
      savesLan.passo(room, obj(msg));
    });
    socket.on('saves-feito', (msg) => {
      if (!room || !socket.data.tela || !socket.data.hub) return;
      savesLan.feito(io, room, obj(msg)).catch((err) => console.warn('[saves] feito', err.message));
    });
    socket.on('hub-jogos', (msg) => {
      if (!user || !socket.data.tela) return;
      const m = obj(msg);
      const jogos = (Array.isArray(m.jogos) ? m.jogos : []).slice(0, 80).map((j) => {
        const o = obj(j);
        return {
          id: cleanText(o.id, 120),
          nome: cleanText(o.nome, 60),
          icone: imagem(o.icone, 30_000),
          capa: imagem(o.capa, 80_000),
          steam: /^\d{1,10}$/.test(String(o.steam ?? '')) ? String(o.steam) : null,
        };
      }).filter((j) => j.id && j.nome);
      socket.data.hub = { jogos, atual: cleanText(m.atual, 120) || null };
      io.to(room.id).emit('hub-mudou');
      // lan house: o catálogo fica guardado (sem as imagens) para escolher o jogo ao alugar o PC
      (room.hubs ??= new Map()).set(socket.id, jogos);
      const catalogo = jogos.map((j) => ({ id: j.id, nome: j.nome, steam: j.steam }));
      if (jogos.length && JSON.stringify(catalogo) !== JSON.stringify(room.catalogoPc)) {
        room.catalogoPc = catalogo;
        guardarSala(room).catch((err) => console.warn('[banco] catálogo do PC', err.code || err.message));
      }
    });
    socket.on('hub-lista', async (_, ack) => {
      if (typeof ack !== 'function') return;
      if (!user) return ack({ ok: false, erro: 'fora' });
      if (!dono) return ack({ ok: false, erro: 'dono' });
      const hubs = (await io.in(room.id).fetchSockets())
        .filter((s) => s.data.tela && s.data.hub && room.users.has(s.id))
        .map((s) => ({ nick: room.users.get(s.id).name, eu: s.id === socket.id, ...s.data.hub }));
      ack({ ok: true, hubs });
    });
    socket.on('hub-jogo', async (msg, ack) => {
      const r = typeof ack === 'function' ? ack : () => {};
      if (!user) return r({ ok: false, erro: 'fora' });
      if (!dono) return r({ ok: false, erro: 'dono' });
      const m = obj(msg);
      const nick = cleanText(m.nick, 20).toLowerCase();
      const acao = m.acao === 'fechar' ? 'fechar' : 'abrir';
      const id = cleanText(m.id, 120);
      if (!nick || (acao === 'abrir' && !id)) return r({ ok: false, erro: 'pedido' });
      const hubs = (await io.in(room.id).fetchSockets()).filter((s) => s.data.tela && s.data.hub
        && room.users.get(s.id)?.name.toLowerCase() === nick);
      if (!hubs.length) return r({ ok: false, erro: 'ninguem' });
      for (const s of hubs) {
        s.data.telaDe = socket.id;
        s.emit('hub-pedido', { acao, id, de: user.name });
      }
      r({ ok: true });
    });

    // ------------------------------------------------------------ PC da casa a distância
    // O dono, de qualquer outro aparelho (painel Empresa → "PC da casa a distância"), põe no ar ou tira
    // a Tela 1, o PC direto ou o PS5 direto do PC liberado para o /tela (o que fica na casa). Lista: os
    // PCs liberados nesta sala. As respostas voltam pelo 'tela-resposta' (jogo: true).
    socket.on('hub-pcs', async (_, ack) => {
      if (typeof ack !== 'function') return;
      if (!user) return ack({ ok: false, erro: 'fora' });
      if (!dono) return ack({ ok: false, erro: 'dono' });
      const pcs = (await io.in(room.id).fetchSockets())
        .filter((s) => s.data.tela && room.users.has(s.id))
        .map((s) => ({ nick: room.users.get(s.id).name, eu: s.id === socket.id }));
      ack({ ok: true, pcs });
    });
    socket.on('hub-remoto', async (msg, ack) => {
      const r = typeof ack === 'function' ? ack : () => {};
      if (!user) return r({ ok: false, erro: 'fora' });
      if (!dono) return r({ ok: false, erro: 'dono' });
      const m = obj(msg);
      const maquina = ['tela', 'tela2', 'pc', 'ps5'].includes(m.maquina) ? m.maquina : null;
      const acao = m.acao === 'parar' ? 'parar' : 'ligar';
      const nick = cleanText(m.nick, 20).toLowerCase();
      if (!maquina || !nick) return r({ ok: false, erro: 'pedido' });
      const alvos = (await io.in(room.id).fetchSockets()).filter((s) => s.data.tela
        && room.users.get(s.id)?.name.toLowerCase() === nick);
      if (!alvos.length) return r({ ok: false, erro: 'ninguem' });
      for (const s of alvos) {
        s.data.telaDe = socket.id;
        s.emit('hub-remoto', { maquina, acao, de: user.name });
      }
      r({ ok: true });
    });
    // O "Agora" do PS5 direto (repouso, volume, dublagem, PS/Create/Options travados, Lossless para todos)
    // de longe: o dono pede o estado (sem acao) ou uma ação; o PC liberado faz e devolve o estado novo.
    socket.on('hub-ps5', async (msg, ack) => {
      const r = typeof ack === 'function' ? ack : () => {};
      if (!user) return r({ ok: false, erro: 'fora' });
      if (!dono) return r({ ok: false, erro: 'dono' });
      const m = obj(msg);
      const nick = cleanText(m.nick, 20).toLowerCase();
      const acao = typeof m.acao === 'string' && /^[a-z-]{1,20}$/.test(m.acao) ? m.acao : null;
      const valor = Number.isFinite(Number(m.valor)) ? Number(m.valor) : null;
      if (!nick) return r({ ok: false, erro: 'pedido' });
      const alvo = (await io.in(room.id).fetchSockets()).find((s) => s.data.tela
        && room.users.get(s.id)?.name.toLowerCase() === nick);
      if (!alvo) return r({ ok: false, erro: 'ninguem' });
      try {
        const [resp] = await io.to(alvo.id).timeout(acao === 'ls-todos' ? 60_000 : 10_000)
          .emitWithAck('hub-ps5', { acao, valor, de: user.name });
        r({ ok: true, ...obj(resp) });
      } catch {
        r({ ok: false, erro: 'sem-resposta' });
      }
    });

    // ------------------------------------------------------------ foto do rosto
    socket.on('photo', (dataUrl) => {
      if (!user) return;
      user.photo = cleanPhoto(dataUrl);
      io.to(room.id).emit('user-update', { id: user.id, photo: user.photo });
    });

    socket.on('shirt', (kind) => {
      if (!user) return;
      user.shirt = SHIRTS.includes(kind) ? kind : 'none';
      io.to(room.id).emit('user-update', { id: user.id, shirt: user.shirt });
    });

    socket.on('arma', (tipo) => {
      if (!user || typeof tipo !== 'string' || !Object.hasOwn(ARMAS, tipo)) return;
      user.arma = tipo;
      io.to(room.id).emit('user-update', { id: user.id, arma: tipo });
    });

    socket.on('color', (cor) => {
      if (!user || !/^#[0-9a-f]{6}$/i.test(cor)) return;
      user.color = cor;
      io.to(room.id).emit('user-update', { id: user.id, color: cor });
    });

    socket.on('char', (kind) => {
      if (!user) return;
      user.char = PERSONAGENS.includes(kind) ? kind : 'padrao';
      io.to(room.id).emit('user-update', { id: user.id, char: user.char });
    });

    // ------------------------------------------------------------ ringue
    socket.on('punch', () => {
      if (!user || !jogoLigado(room, 'ringue')) return;
      socket.to(room.id).emit('punch', { id: user.id });
    });

    socket.on('hit', (msg) => {
      const { to, dir } = obj(msg);
      if (!user || !jogoLigado(room, 'ringue')) return;
      const alvo = room.users.get(to);
      if (!alvo || alvo.id === user.id) return;
      // confere a distância no servidor: impede socar alguém do outro lado da sala
      if (dist(user.p, alvo.p) > PUNCH_RANGE) return;
      if (!batalha.podeAcertar(room, user, alvo)) return; // mesmo time, ou espectador
      const d = Array.isArray(dir) ? dir.slice(0, 2).map(Number) : [0, 0];
      if (!d.every(Number.isFinite)) return;
      io.to(to).emit('hit', { from: user.id, fromName: user.name, dir: d });
    });

    // ------------------------------------------------------------ tapa
    // Tapa de mão aberta nos amigos (como no BOMBANANA): não tira vida, só empurra, sacode e estala.
    // Vale no mapa todo e na mesa de cartas. Sem alvo (to vazio) é o tapa no vento: os outros só veem
    // o braço. O servidor confere o alcance e o intervalo; o resto vai para a sala toda.
    socket.on('tapa', (msg) => {
      const { to } = obj(msg);
      if (!user || !jogoLigado(room, 'tapa')) return;
      const agora = Date.now();
      if (agora - (user.ultimoTapa || 0) < TAPA_INTERVALO) return;
      const alvo = typeof to === 'string' ? room.users.get(to) : null;
      if (alvo && (alvo.id === user.id || dist(user.p, alvo.p) > TAPA_ALCANCE)) return;
      user.ultimoTapa = agora;
      if (!alvo) {
        socket.to(room.id).emit('tapa', { de: user.id });
        return;
      }
      const dx = alvo.p[0] - user.p[0];
      const dz = alvo.p[2] - user.p[2];
      const d = Math.hypot(dx, dz) || 1;
      io.to(room.id).emit('tapa', { de: user.id, deNome: user.name, para: alvo.id, dir: [dx / d, dz / d] });
    });

    // Tiro: só quem está com a camiseta 22 — ou no mata-mata (sozinho ou em times), com a arma que
    // pegou do chão. O servidor confere a camiseta (ou a arena), a cadência, que o tiro saiu de
    // perto de quem atirou e o alcance; o traçante vai para todo mundo ver.
    socket.on('tiro', (msg) => {
      const { to, dir, de, ate, mais, n } = obj(msg);
      if (!user || batalha.semTiro(room, user)) return;
      const naArena = ceu.armaNaArena(room, user) || batalha.armaNaArena(room, user);
      if (!naArena && (user.shirt !== 'bolsonaro' || !jogoLigado(room, 'armas'))) return;
      const idArma = naArena || user.arma;
      const arma = naArena ? ARMAS[naArena] : armaDe(user);
      const agora = Date.now();
      if (agora - (user.ultimoTiro || 0) < arma.cadencia * 1000 * 0.85) return;
      user.ultimoTiro = agora;
      const a = ponto(de);
      const b = ponto(ate);
      const alcance = arma.alcance + 5;
      if (!a || !b || dist(a, user.p) > 6 || dist(a, b) > alcance) return;
      // os outros chumbos da escopeta, só para desenhar
      const extras = (Array.isArray(mais) ? mais : []).slice(0, arma.chumbos - 1).map(ponto).filter((p) => p && dist(a, p) <= alcance);
      socket.to(room.id).emit('tiro', { id: user.id, de: a, ate: b, mais: extras, arma: idArma });
      const alvo = room.users.get(to);
      if (!alvo || alvo.id === user.id || dist(user.p, alvo.p) > alcance) return;
      if (!batalha.podeAcertar(room, user, alvo)) return;
      const d = Array.isArray(dir) ? dir.slice(0, 2).map(Number) : [0, 0];
      if (!d.every(Number.isFinite)) return;
      const chumbos = Math.max(1, Math.min(arma.chumbos, Math.floor(Number(n)) || 1));
      io.to(to).emit('hit', { from: user.id, fromName: user.name, dir: d, arma: idArma, n: chumbos });
    });

    // ------------------------------------------------------------ criador por voz
    // A frase de cada um vai para a sala; cada navegador monta a mesma arma (criador-dados.js) e
    // simula as coisas criadas. Do tiro só vai de onde saiu e as direções. O dano quem conta é o
    // navegador de quem atirou: aqui confere o alcance, o teto por acerto e o total por segundo.
    socket.on('criador-arma', (texto) => {
      if (!user || !jogoLigado(room, 'criador')) return;
      user.criador = typeof texto === 'string' && texto.trim() ? texto.trim().slice(0, 200) : null;
      socket.to(room.id).emit('criador-arma', { id: user.id, texto: user.criador });
    });

    socket.on('criador-tiro', (msg) => {
      const { o, d, os } = obj(msg);
      if (!user || !user.criador || !jogoLigado(room, 'criador')) return;
      const agora = Date.now();
      if (agora - (user.ultimoCriadorTiro || 0) < 50) return; // até 20 por segundo
      user.ultimoCriadorTiro = agora;
      const a = ponto(o);
      if (!a || dist(a, user.p) > 8) return;
      const dirs = (Array.isArray(d) ? d.slice(0, 30) : []).map(ponto).filter(Boolean);
      if (!dirs.length) return;
      // a chuva cai do céu em volta de onde se mirou: cada coisa tem a sua origem, lá em cima
      const origens = Array.isArray(os) ? os.slice(0, dirs.length).map(ponto) : null;
      if (origens && (origens.length !== dirs.length || origens.some((p) => !p || dist(p, user.p) > 90))) return;
      socket.to(room.id).emit('criador-tiro', origens ? { id: user.id, o: a, d: dirs, os: origens } : { id: user.id, o: a, d: dirs });
    });

    socket.on('criador-acerto', (msg) => {
      const { to, dano, dir } = obj(msg);
      if (!user || !user.criador || !jogoLigado(room, 'criador')) return;
      const alvo = typeof to === 'string' ? room.users.get(to) : null;
      if (!alvo || alvo.id === user.id || dist(user.p, alvo.p) > 160) return;
      if (!batalha.podeAcertar(room, user, alvo)) return;
      const v = Math.max(1, Math.min(60, Math.round(num(dano))));
      const agora = Date.now();
      if (agora - (user.criadorJanela || 0) > 1000) {
        user.criadorJanela = agora;
        user.criadorSoma = 0;
      }
      user.criadorSoma += v;
      if (user.criadorSoma > 250) return;
      const dd = Array.isArray(dir) ? dir.slice(0, 2).map(num) : [0, 0];
      io.to(to).emit('hit', { from: user.id, fromName: user.name, dir: dd, arma: 'criador', dano: v });
    });

    socket.on('health', (v) => {
      if (!user) return;
      const h = Number(v);
      if (!Number.isFinite(h)) return;
      user.health = Math.max(0, Math.min(1, h));
      socket.to(room.id).volatile.emit('user-update', { id: user.id, health: user.health });
    });

    socket.on('ko', (msg) => {
      const { by, arma } = obj(msg);
      if (!user) return;
      user.ko = true;
      user.health = 0;
      const autor = by && by !== user.id ? room.users.get(by) : null;
      if (autor) {
        const placar = getBoards(room.id).fights;
        let linha = placar.find((e) => e.name === autor.name);
        if (!linha) {
          linha = { name: autor.name, color: autor.color, kos: 0, levou: 0 };
          placar.push(linha);
        }
        linha.kos += 1;
        linha.color = autor.color;
        const vitima = placar.find((e) => e.name === user.name);
        if (vitima) vitima.levou += 1;
        else placar.push({ name: user.name, color: user.color, kos: 0, levou: 1 });
        placar.sort((a, b) => b.kos - a.kos || a.levou - b.levou);
        placar.length = Math.min(placar.length, 10);
      }
      ceu.nocaute(room, user, autor, arma); // no mata-mata conta o abate
      batalha.nocaute(room, user, autor, arma); // em times, também, e quem caiu fica de espectador
      io.to(room.id).emit('ko', {
        id: user.id,
        name: user.name,
        // nas arenas o placar de abates é delas (sem aviso para a sala inteira); em times quem caiu
        // na rodada só levanta na próxima
        arena: !!(room.matamata?.jogadores.has(user.id) || room.batalha?.jogadores.has(user.id)),
        fica: room.batalha?.jogadores.get(user.id)?.vivo === false,
        by: autor ? autor.name : null,
        byColor: autor ? autor.color : null,
        fights: getBoards(room.id).fights,
      });
    });

    socket.on('revive', () => {
      if (!user) return;
      user.ko = false;
      user.health = 1;
      io.to(room.id).emit('user-update', { id: user.id, ko: false, health: 1 });
    });

    socket.on('volta', (tempo) => {
      if (!user || !jogoLigado(room, 'corrida')) return;
      const t = Number(tempo);
      if (!Number.isFinite(t) || t < VOLTA_MIN || t > VOLTA_MAX) return;
      const placar = getBoards(room.id).voltas;
      const existente = placar.find((e) => e.name === user.name);
      let recorde = true;
      if (existente) {
        if (existente.time <= t) recorde = false;
        else Object.assign(existente, { time: t, color: user.color });
      } else {
        placar.push({ name: user.name, color: user.color, time: t });
      }
      placar.sort((a, b) => a.time - b.time);
      placar.length = Math.min(placar.length, 10);
      io.to(room.id).emit('volta', { name: user.name, color: user.color, time: t, recorde, voltas: placar });
      premiar(io, room, user, 'volta');
    });

    socket.on('parkour-finish', (time) => {
      if (!user || !jogoLigado(room, 'parkour')) return;
      const t = Number(time);
      if (!Number.isFinite(t) || t < 8 || t > 3600) return;
      premiar(io, room, user, 'parkour');
      const board = getBoards(room.id).parkour;
      const existing = board.find((e) => e.name === user.name);
      if (existing && existing.time <= t) {
        io.to(room.id).emit('parkour-finish', { name: user.name, color: user.color, time: t, record: false, leaderboard: board });
        return;
      }
      if (existing) Object.assign(existing, { time: t, color: user.color });
      else board.push({ name: user.name, color: user.color, time: t });
      board.sort((a, b) => a.time - b.time);
      board.length = Math.min(board.length, 10);
      io.to(room.id).emit('parkour-finish', { name: user.name, color: user.color, time: t, record: true, leaderboard: board });
    });

    // atalho: abre um dos sites da lista no navegador compartilhado
    socket.on('browser-open', (siteId, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!user || !BROWSER) return reply({ ok: false, error: 'Navegador compartilhado desligado.' });
      const site = BROWSER_SITES.find((s) => s.id === siteId);
      if (!site) return reply({ ok: false, error: 'Atalho desconhecido.' });
      // um clique por segundo na sala: dois atalhos ao mesmo tempo digitariam um por cima do outro
      const now = Date.now();
      if (now - (room.browserOpenAt || 0) < 1000) return reply({ ok: false, error: 'Calma, um atalho de cada vez.' });
      room.browserOpenAt = now;
      openInBrowser(site.url, (err) => {
        if (err) {
          console.warn('[navegador] atalho falhou:', err.message);
          return reply({ ok: false, error: 'Não consegui abrir: o navegador compartilhado está ligado?' });
        }
        reply({ ok: true });
        io.to(room.id).emit('browser-opened', { site: site.label, by: user.name });
      });
    });

    const mandarJogo = (mesa) => io.to(room.id).emit('jogo', { mesa, ...jogoPublico(room.jogos[mesa]) });
    // mesa de jogo desligada pelo dono da sala não aceita nada
    const mesaDe = (msg) => (user && JOGOS.includes(msg?.mesa) && jogoLigado(room, msg.mesa) ? room.jogos[msg.mesa] : null);

    socket.on('jogo-sentar', (msg, ack) => {
      const j = mesaDe(msg);
      const lado = Number(msg?.lado);
      if (!j || (lado !== 0 && lado !== 1)) return ack?.({ erro: 'Mesa inválida' });
      if (j.lugares[lado] && j.lugares[lado] !== user.id) return ack?.({ erro: 'Esse lado já tem dono' });
      if (j.lugares[lado] !== user.id) j.desde[lado] = j.lances.length;
      j.lugares[lado] = user.id;
      ack?.({ ok: true });
      mandarJogo(msg.mesa);
    });

    socket.on('jogo-levantar', (msg) => {
      const j = mesaDe(msg);
      const lado = Number(msg?.lado);
      if (!j || (lado !== 0 && lado !== 1)) return;
      const l = j.lugares[lado];
      if (l !== user.id && !(l === 'bot' && j.botDono === user.id)) return;
      j.lugares[lado] = null;
      if (!j.lugares.includes('bot')) j.botDono = null;
      mandarJogo(msg.mesa);
    });

    socket.on('jogo-bot', (msg, ack) => {
      const j = mesaDe(msg);
      const lado = Number(msg?.lado);
      if (!j || (lado !== 0 && lado !== 1)) return ack?.({ erro: 'Mesa inválida' });
      if (j.lugares[1 - lado] !== user.id) return ack?.({ erro: 'Sente do outro lado primeiro' });
      if (j.lugares[lado]) return ack?.({ erro: 'Esse lado já tem dono' });
      j.lugares[lado] = 'bot';
      j.botDono = user.id;
      j.desde[lado] = j.lances.length;
      j.nivel = [0, 1, 2].includes(msg.nivel) ? msg.nivel : 1;
      j.nivelMin = j.nivel;
      ack?.({ ok: true });
      mandarJogo(msg.mesa);
    });

    // trocou o nível do computador no meio da partida: vale o mais fácil que ele jogou
    socket.on('jogo-nivel', (msg) => {
      const j = mesaDe(msg);
      if (!j || j.botDono !== user.id || ![0, 1, 2].includes(msg.nivel)) return;
      j.nivel = msg.nivel;
      j.nivelMin = j.lances.length ? Math.min(j.nivelMin, msg.nivel) : msg.nivel;
    });

    socket.on('jogo-lance', (msg) => {
      const j = mesaDe(msg);
      if (!j || j.fim) return;
      const lance = String(msg.lance || '');
      if (!LANCE_RE[msg.mesa].test(lance) || Number(msg.n) !== j.lances.length || j.lances.length >= MAX_LANCES) return;
      const quem = j.lugares[j.lances.length % 2];
      if (quem !== user.id && !(quem === 'bot' && j.botDono === user.id)) return;
      const R = REGRAS?.[msg.mesa];
      if (R) {
        if (!j.st) {
          // lances guardados antes das regras carregarem: refaz; se algum não fecha, para nele
          let st = R.novo();
          for (const l of j.lances) {
            const m0 = R.deTexto(st, l);
            if (!m0) break;
            st = R.aplicar(st, m0);
          }
          j.st = st;
        }
        const m = R.deTexto(j.st, lance);
        if (!m) return; // lance ilegal
        j.st = R.aplicar(j.st, m);
      }
      j.lances.push(lance);
      mandarJogo(msg.mesa);
      const sit = R?.situacao(j.st);
      if (sit?.fim) {
        j.fim = sit;
        premiarJogo(io, room, msg.mesa, j);
      }
    });

    // partida nova: quem está sentado, ou qualquer um se só o computador (ou ninguém) está na mesa
    socket.on('jogo-novo', (msg) => {
      const j = mesaDe(msg);
      if (!j) return;
      const gente = j.lugares.filter((l) => l && l !== 'bot');
      if (gente.length && !gente.includes(user.id)) return;
      j.lances = [];
      j.st = null;
      j.fim = null;
      j.desde = [0, 0];
      j.nivelMin = j.nivel;
      mandarJogo(msg.mesa);
    });

    // Mesa de dados: o servidor rola (crypto), cobra e paga. Todo mundo vê os dados rolando.
    socket.on('dados-rolar', (msg, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!user) return;
      if (!jogoLigado(room, 'dados')) return reply({ ok: false, erro: 'A mesa de dados está desligada nesta sala.' });
      const agora = Date.now();
      if (agora - user.ultimoDado < 2500) return reply({ erro: 'Espere os dados pararem.' });
      const tipo = String(msg?.tipo || '');
      const regra = APOSTAS[tipo];
      const qtd = Math.floor(Number(msg?.qtd) || 0);
      const valor = Math.floor(Number(msg?.valor) || 0);
      if (qtd < 0 || qtd > APOSTA_MAX) return reply({ erro: 'Aposta inválida.' });
      if (qtd > 0 && !regra) return reply({ erro: 'Escolha em que apostar.' });
      if (tipo === 'soma' && !PAGA_SOMA[valor]) return reply({ erro: 'Escolha uma soma de 2 a 12.' });
      user.moedas = saldoDe(user.name);
      if (qtd > user.moedas) return reply({ erro: `Você só tem ${user.moedas} moedas.` });
      user.ultimoDado = agora;
      const a = crypto.randomInt(1, 7);
      const b = crypto.randomInt(1, 7);
      let delta = 0;
      let ganhou = false;
      if (qtd > 0) {
        ganhou = regra.ganha(a, b, valor);
        const paga = typeof regra.paga === 'function' ? regra.paga(valor) : regra.paga;
        delta = ganhou ? qtd * paga : -qtd;
        user.moedas = mudarSaldo(user.name, delta);
      }
      reply({ ok: true });
      io.to(room.id).emit('dados', {
        id: user.id, nome: user.name, cor: user.color, a, b,
        aposta: qtd > 0 ? { tipo, valor, qtd } : null, ganhou, delta, moedas: user.moedas,
      });
    });

    socket.on('emote', (kind) => {
      if (!user) return;
      socket.to(room.id).emit('emote', { id: user.id, kind: cleanText(kind, 12) });
    });

    socket.on('disconnect', () => {
      room?.hubs?.delete(socket.id); // os ícones dos jogos desse PC (lan house)
      if (!room || !user) return;
      const hadSlot = freeShares(room, user).length > 0;
      room.users.delete(user.id);
      room.mudou.delete(user.n);
      if (user.legado) room.legado--;
      io.to(room.id).emit('user-left', { id: user.id });
      if (user.conta) avisarLan(room); // saiu no meio do teste grátis: a máquina fica livre já (testeNaMaquina)
      if (socket.data.hub) io.to(room.id).emit('hub-mudou'); // o PC de jogos saiu
      if (!user.oculto) avisarGestores(room, user, 'saiu', `${user.name} saiu do sistema`);
      lobbyMudou();
      for (const mesa of levantarDeTudo(room, user.id)) io.to(room.id).emit('jogo', { mesa, ...jogoPublico(room.jogos[mesa]) });
      if (hadSlot) {
        const t = encaixarSemTela(room);
        if (t) io.to(room.id).emit('share-update', { id: t.user.id, ...t.share });
        io.to(room.id).emit('main', { source: room.main, by: null });
      }
      if (room.users.size === 0) {
        // Sala vazia: guarda só o placar e o vídeo por um tempo; limpa se ninguém voltar.
        setTimeout(() => { if (rooms.get(room.id)?.users.size === 0) rooms.delete(room.id); }, 30 * 60 * 1000);
      }
    });
  });
}

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

async function loadCert() {
  const dir = path.join(__dirname, 'certs');
  const keyFile = path.join(dir, 'key.pem');
  const certFile = path.join(dir, 'cert.pem');
  if (fs.existsSync(keyFile) && fs.existsSync(certFile)) {
    return { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) };
  }
  const selfsigned = require('selfsigned');
  const altNames = [{ type: 2, value: 'localhost' }, ...lanAddresses().map((ip) => ({ type: 7, ip }))];
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'sala-3d.local' }], {
    keySize: 2048,
    algorithm: 'sha256',
    notAfterDate: new Date(Date.now() + 825 * 24 * 3600 * 1000),
    extensions: [{ name: 'subjectAltName', altNames }],
  });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(keyFile, pems.private);
  fs.writeFileSync(certFile, pems.cert);
  return { key: pems.private, cert: pems.cert };
}

async function main() {
  ESCRITORIO = await import('./public/js/escritorio.js');
  PERSONAGENS = (await import('./public/js/personagens.js')).IDS_PERSONAGENS;
  ARMAS = (await import('./public/js/armas-dados.js')).ARMAS;
  // o banco antes de abrir a porta: quem entrar já encontra a sala e as moedas no lugar
  await banco.iniciar();
  // A página sempre conecta no próprio endereço (window.io()), então só a mesma origem entra:
  // outro site não abre socket na sala com o navegador de quem o visita. SALA_ORIGENS (separadas
  // por vírgula) libera mais alguma, se um dia precisar.
  const extras = String(process.env.SALA_ORIGENS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const io = new Server({
    maxHttpBufferSize: 1e6,
    allowRequest(req, cb) {
      const origem = req.headers.origin;
      if (!origem || extras.includes(origem)) return cb(null, true); // sem Origin: não é navegador de outro site
      let host = '';
      try { host = new URL(origem).host; } catch { /* Origin inválido */ }
      const daqui = [req.headers.host, req.headers['x-forwarded-host']].filter(Boolean).map((h) => String(h).split(',')[0].trim());
      cb(null, daqui.includes(host));
    },
  });
  attachSockets(io);
  // lan house: as reservas na memória, e a vez de jogar conferida a cada 5 s (vira na hora certa)
  await lan.iniciar();
  ioLan = io;
  setInterval(() => {
    for (const room of rooms.values()) {
      if (!room.users.size) continue;
      vigiarFilaLan(room);
      avisarLan(room);
      vigiarJogoLan(room).catch((err) => console.warn('[lan] jogo', err.message));
      savesLan.vigiar(io, room).catch((err) => console.warn('[saves]', err.message));
      // o liberado de quem está na sala esperando a máquina ficar livre
      for (const conta of new Set([...room.users.values()].map((u) => u.conta).filter(Boolean))) comecarLiberadasDe(room, conta);
    }
  }, 5000).unref();
  // o tempo de cada conta com a vez e jogando (contarTempoLan): conta a cada 30 s, grava a cada minuto
  setInterval(() => contarTempoLan(), TEMPO_PASSO_MS).unref();
  setInterval(() => gravarTempoLan(), 60_000).unref();

  const httpServer = http.createServer(app);
  io.attach(httpServer);
  // No deploy o Render manda SIGTERM: fecha os sockets (as abas reconectam no servidor novo) e
  // espera o banco gravar o que estava pendente antes de sair.
  let saindo = false;
  const sair = async (sinal) => {
    if (saindo) return;
    saindo = true;
    console.log(`\n  ${sinal}: encerrando a sala...`);
    setTimeout(() => process.exit(0), 5000).unref();
    io.close();
    contarTempoLan();
    await gravarTempoLan().catch(() => {});
    await banco.encerrar().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', () => sair('SIGTERM'));
  process.on('SIGINT', () => sair('SIGINT'));
  httpServer.listen(PORT, () => {
    console.log('\n  Sala 3D rodando!');
    console.log(`  → Você:          http://localhost:${PORT}`);
    console.log('  → Amigos (internet): rode "npm run tunnel" e mande o link https://...trycloudflare.com');
  });

  if (USE_HTTPS) {
    const httpsServer = https.createServer(await loadCert(), app);
    io.attach(httpsServer);
    httpsServer.listen(HTTPS_PORT, () => {
      console.log('  → Amigos na mesma rede (aceite o aviso de certificado):');
      for (const ip of lanAddresses()) console.log(`       https://${ip}:${HTTPS_PORT}`);
      console.log('');
    });
  }
}

// Um erro solto num jogo (um await sem try, um timer) não pode derrubar a sala de todo mundo:
// registra e segue. Erro na subida (main) continua derrubando — sem banco ou porta não há sala.
process.on('unhandledRejection', (err) => console.error('[erro solto] promessa', err));
process.on('uncaughtException', (err) => {
  console.error('[erro solto]', err);
  if (err?.code === 'EADDRINUSE') process.exit(1); // porta ocupada: sem ela não adianta seguir
});

main().catch((err) => {
  console.error('  Não deu para subir a sala:', err);
  process.exit(1);
});
