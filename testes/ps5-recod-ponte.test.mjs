// A página com a ponte do PS5 1.2 (ps5-nativo.js): pedir a recodificação na placa, ler os quadros dela e
// voltar ao Chrome quando ela sai. Os quadros são do NVENC de verdade (testes/dados/recod-720p.h264,
// 12 quadros do teste da ponte: sala3d-ps5 --teste-recod, H.265 1080p → H.264 720p). npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// o bastante do navegador para a fonte sem a cópia local e o painel
globalThis.MediaStream ??= class { getTracks() { return []; } getAudioTracks() { return []; } };
globalThis.localStorage ??= { getItem: () => null, setItem() {} };
const { Ps5Nativo, Ps5Fonte, nalsDe } = await import('../public/js/ps5-nativo.js');

const CAB = 8;
const pacote = (tipo, dados, marcas = 0) => {
  const u = new Uint8Array(CAB + dados.length);
  u[0] = tipo;
  u[1] = marcas;
  u.set(dados, CAB);
  return u.buffer;
};

// os quadros do arquivo (um por quadro: cada um começa numa fatia com first_mb 0 ou no SPS)
function quadrosDe(buf) {
  const q = [];
  let ini = 0;
  for (let i = 0; i + 4 < buf.length; i++) {
    if (buf[i] || buf[i + 1] || buf[i + 2] !== 1) continue;
    const t = buf[i + 3] & 0x1f;
    const comeco = i > 0 && buf[i - 1] === 0 ? i - 1 : i;
    if ((t === 7 || ((t === 1 || t === 5) && (buf[i + 4] & 0x80))) && comeco > ini) {
      const antes = buf.subarray(ini, comeco);
      if (nalsDe(antes).some((n) => [1, 5].includes(n[0] & 0x1f))) { q.push(antes); ini = comeco; }
    }
  }
  q.push(buf.subarray(ini));
  return q;
}

function montar() {
  const trocas = [];
  const eventos = [];
  const si = globalThis.setInterval;
  globalThis.setInterval = () => 0; // a vigia do controle (a cada 500 ms) seguraria o teste aberto
  let p;
  try {
    p = new Ps5Nativo({ onEvento: (t, d) => eventos.push({ t, d }), trocarFonte: (k) => trocas.push(k), toast() {} });
  } finally {
    globalThis.setInterval = si;
  }
  const enviados = [];
  p.ws = { readyState: 1, send: (m) => enviados.push(JSON.parse(m)) };
  p.render = () => {};
  p.fonte = new Ps5Fonte({ pedirChave() {}, soRepasse: true, hevc: true });
  p.fonte.kbps = 20000;
  p.key = 'tela-ps5';
  return { p, enviados, trocas, eventos };
}

test('ponte 1.2: a recodificação liga com o tamanho pedido, troca de tamanho e para sem ninguém', async () => {
  const { p, enviados } = montar();
  p.texto(JSON.stringify({ tipo: 'oi', versao: '1.2.0', recod: true }));
  const r = p.fonte.recod;
  assert.ok(r?.ehRecod && r.disponivel);
  r.pedirAltura('ana', 720);
  assert.deepEqual(enviados.at(-1), { tipo: 'recod', altura: 720, kbps: 6000 });
  r.banda.mudar(9000);
  assert.deepEqual(enviados.at(-1), { tipo: 'recod-banda', kbps: 9000 });
  r.banda.mudar(50000);
  assert.equal(r.banda.atual, 10000); // o teto do 720p
  r.pedirAltura('bia', 1080); // a placa vai no maior pedido
  assert.deepEqual(enviados.at(-1), { tipo: 'recod', altura: 1080, kbps: 10000 });
  assert.equal(r.banda.max, 20000); // a banda da sessão do PS5
  r.soltarAltura('bia');
  assert.equal(enviados.at(-1).altura, 720);
  r.soltarAltura('ana');
  assert.equal(r.altura, 720); // ainda não: espera RECOD_SOLTAR_MS
  clearTimeout(r.soltar);
});

test('ponte antiga (sem recod no oi): nada de fonte recodificada', () => {
  const { p } = montar();
  p.texto(JSON.stringify({ tipo: 'oi', versao: '1.1.0' }));
  assert.equal(p.fonte.recod, undefined);
});

test('os quadros do NVENC viram configuração H.264 e quadros para o turbo (o 1º é chave)', () => {
  const { p } = montar();
  p.texto(JSON.stringify({ tipo: 'oi', versao: '1.2.0', recod: true }));
  const r = p.fonte.recod;
  const recebidos = [];
  r.assinar((m) => recebidos.push(m));
  const arq = readFileSync(new URL('./dados/recod-720p.h264', import.meta.url));
  const quadros = quadrosDe(new Uint8Array(arq));
  assert.equal(quadros.length, 12);
  for (const q of quadros) p.binario(pacote(4, q));
  const cfg = recebidos.find((m) => m.cfg)?.cfg;
  assert.ok(cfg, 'configuração');
  assert.match(cfg.codec, /^avc1\.64/); // High
  assert.equal(cfg.w, 1280);
  assert.equal(cfg.h, 720);
  const q = recebidos.filter((m) => m.quadro);
  assert.equal(q.length, quadros.length);
  assert.equal(q[0].chave, true);
  assert.ok(q.slice(1).every((m) => !m.chave));
  // a original (a tela da sala) não recebe nada disso
  assert.equal(p.fonte.conta.quadros, 0);
});

test('recod-saiu com erro: indisponível e as sessões da tela recomeçam (no Chrome)', () => {
  const { p, trocas } = montar();
  p.texto(JSON.stringify({ tipo: 'oi', versao: '1.2.0', recod: true }));
  p.fonte.recod.pedirAltura('ana', 720);
  p.texto(JSON.stringify({ tipo: 'recod-saiu', erro: 'sem-nvdec' }));
  assert.equal(p.fonte.recod.disponivel, false);
  assert.deepEqual(trocas, ['tela-ps5']);
});
