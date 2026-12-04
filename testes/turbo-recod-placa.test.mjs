// PS5 recodificado na placa pela ponte 1.2 (recod.c) no lugar do codificador do Chrome (turbo.js): npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TurboEnvio } from '../public/js/turbo.js';

// a imagem recodificada da ponte, como Ps5Nativo.ligarRecod monta (sem o WebSocket)
function recodDeMentira({ disponivel = true } = {}) {
  const r = {
    ehRecod: true,
    disponivel,
    pedidas: [],
    soltas: [],
    chaves: 0,
    altura: null,
    banda: { atual: 6000, max: 18000, min: 2500, mudar(n) { this.atual = Math.round(Math.min(this.max, Math.max(this.min, n))); } },
    pedirAltura(id, altura) {
      r.pedidas.push(altura);
      r.altura = altura;
      r.banda.max = altura >= 1000 ? 20000 : altura >= 700 ? 10000 : 6000;
      r.banda.min = altura >= 1000 ? 2500 : altura >= 700 ? 1500 : 800;
      r.banda.atual = Math.min(r.banda.max, Math.max(r.banda.min, r.banda.atual));
    },
    soltarAltura(id) { r.soltas.push(id); },
    pedirChave() { r.chaves++; },
    assinar() { return () => {}; },
  };
  return r;
}

function canalDeMentira() {
  return { readyState: 'open', bufferedAmount: 0, enviados: [], send(m) { this.enviados.push(m); }, addEventListener() {}, removeEventListener() {} };
}

// o PS5 em H.265 (como o PC da casa manda), 1080p a 20 Mbps
function montar({ recod = recodDeMentira(), rede = { local: 'srflx/udp ethernet', remoto: 'srflx/udp', relay: null, rttMs: 30, saidaKbps: 8000 } } = {}) {
  const fonte = { cfg: { h: 1080 }, kbps: 20000, hevc: true, taxa: () => null, pedirChave() {}, assinar() { return () => {}; }, recod };
  const eventos = [];
  const e = new TurboEnvio({ tela: () => ({ controle: true, ps5: fonte, stream: null }), onMudou: null, rede: async () => rede, onEvento: (id, texto, dados) => eventos.push({ texto, dados }) });
  return { e, fonte, recod, eventos };
}

test('quem só decodifica H.264 recebe o PS5 recodificado na placa, e não pelo Chrome', async () => {
  const { e, recod, eventos } = montar();
  const canal = canalDeMentira();
  await e.ligarSessao('x', canal, { ligar: 'k', altura: 1080, versao: 2, codecs: ['avc1.640033'], hevc: false });
  const s = e.sessoes.get('x');
  assert.ok(s, 'sessão ligada');
  assert.equal(s.ps5, recod);
  assert.equal(s.naPlaca, true);
  assert.equal(s.enc, null); // nada de codificador do Chrome
  assert.deepEqual(recod.pedidas, [1080]);
  assert.ok(eventos.some((x) => /recodificado na placa/.test(x.texto)));
  // o relatório diz que foi na placa
  const st = e.stats('x', 'k');
  assert.equal(st.ps5.naPlaca, true);
  assert.equal(st.ps5.repasse, false);
});

test('o teste da conexão estreito: começa no tamanho e na banda que cabem', async () => {
  const { e, recod } = montar();
  await e.ligarSessao('x', canalDeMentira(), { ligar: 'k', altura: 1080, versao: 2, codecs: ['avc1.640033'], hevc: false, teto: 2000 });
  assert.deepEqual(recod.pedidas, [720]); // 1080p precisa de 2,5 Mbps de piso; 720p, de 1,5 (≤ 80% de 2)
  assert.equal(recod.banda.atual, 1600);
  assert.equal(e.sessoes.get('x').altTeto, 1080); // pode subir até o pedido depois
});

test('sem a placa (ponte antiga ou recod-saiu) ou com um perfil pedido de propósito: o caminho de antes', async () => {
  // Node não tem o codificador do Chrome: o caminho de antes responde "navegador" e não liga sessão
  for (const [nome, recod, pedido] of [
    ['indisponível', recodDeMentira({ disponivel: false }), {}],
    ['sem recod', null, {}],
    ['recodificar de propósito (TV baseline)', recodDeMentira(), { recodificar: true }],
  ]) {
    const { e } = montar({ recod });
    const canal = canalDeMentira();
    await e.ligarSessao('x', canal, { ligar: 'k', altura: 1080, versao: 2, codecs: ['avc1.42e01f'], hevc: false, ...pedido });
    assert.equal(e.sessoes.get('x'), undefined, nome);
    assert.match(canal.enviados.at(-1) || '', /navegador/, nome);
  }
});

test('o repasse que não coube (porFalha) vai para a placa', async () => {
  const { e, recod } = montar();
  await e.ligarSessao('x', canalDeMentira(), { ligar: 'k', altura: 1080, versao: 2, hevc: true, recodificar: true, porFalha: true, bandaInicialKbps: 5000 });
  const s = e.sessoes.get('x');
  assert.equal(s?.ps5, recod);
  assert.equal(s.recodPorFalha, true);
  assert.ok(recod.banda.atual <= 5000);
});

test('a rede apertada: a banda desce até o piso e o tamanho desce um degrau na placa', async () => {
  const real = performance.now;
  let agora = 1_000_000;
  performance.now = () => agora;
  try {
    const { e, recod } = montar();
    await e.ligarSessao('x', canalDeMentira(), { ligar: 'k', altura: 1080, versao: 2, hevc: false });
    const s = e.sessoes.get('x');
    s.inicioEm = agora - 60_000;
    // a fila lá em 300 ms e só ~1 Mbps chegando, a cada aviso (500 ms)
    for (let i = 0; i < 80 && recod.pedidas.at(-1) === 1080; i++) {
      agora += 500;
      s.ajuste.tx = 1000 * 500 / 8 * 1.5;
      e.ajustarBanda(s, { p90: 340, base: 40, rx: 1000 });
    }
    assert.equal(recod.pedidas.at(-1), 720, `pedidas ${recod.pedidas}`);
    assert.equal(s.alturaPlaca, 720);
  } finally {
    performance.now = real;
  }
});

test('desligar solta o tamanho pedido à placa (ela para sozinha sem ninguém)', async () => {
  const { e, recod } = montar();
  await e.ligarSessao('x', canalDeMentira(), { ligar: 'k', altura: 720, versao: 2, hevc: false });
  e.desligar('x');
  assert.deepEqual(recod.soltas, ['x']);
});
