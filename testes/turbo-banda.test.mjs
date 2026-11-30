// Modo turbo: a banda que se ajusta sozinha e o SPS sem espera para reordenar (turbo.js): npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bandaInicial, decidirBanda, descricaoSemReordenar, entregaDe, decidirAltura, decidirTeto, TurboEnvio } from '../public/js/turbo.js';

const deHex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
// avcC com um SPS e um PPS
function avcC(sps, pps = deHex('68ee3c80')) {
  return Uint8Array.from([1, sps[1], sps[2], sps[3], 0xff, 0xe1, sps.length >> 8, sps.length & 0xff, ...sps, 1, pps.length >> 8, pps.length & 0xff, ...pps]);
}
const spsDe = (d) => d.subarray(8, 8 + ((d[6] << 8) | d[7]));

// O bastante de um leitor de SPS para conferir a VUI depois da reescrita
function lerVui(nal) {
  const r = [];
  for (let i = 0; i < nal.length; i++) {
    if (i >= 2 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0 && r.length >= 2 && r.at(-1) === 0 && r.at(-2) === 0) continue;
    r.push(nal[i]);
  }
  let p = 0;
  const u = (n) => { let v = 0; for (let i = 0; i < n; i++) { v = v * 2 + ((r[p >> 3] >> (7 - (p & 7))) & 1); p++; } return v; };
  const ue = () => { let z = 0; while (u(1) === 0) z++; return z ? 2 ** z - 1 + u(z) : 0; };
  u(8);
  const perfil = u(8);
  u(16);
  ue();
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(perfil)) { if (ue() === 3) u(1); ue(); ue(); u(1); u(1); }
  ue();
  const poc = ue();
  if (poc === 0) ue();
  const refs = ue();
  u(1); ue(); ue();
  if (!u(1)) u(1);
  u(1);
  if (u(1)) { ue(); ue(); ue(); ue(); }
  if (!u(1)) return null;
  const v = {};
  if (u(1) && u(8) === 255) { u(16); u(16); }
  if (u(1)) u(1);
  if ((v.sinal = u(1))) { v.formato = u(3); u(1); if (u(1)) { v.primarias = u(8); u(16); } }
  if (u(1)) { ue(); ue(); }
  if ((v.tempo = u(1))) { v.unidades = u(32); v.escala = u(32); u(1); }
  if (u(1) || u(1)) throw new Error('hrd no teste');
  u(1);
  v.restricao = u(1);
  if (v.restricao) { u(1); ue(); ue(); ue(); ue(); v.reordenar = ue(); v.buffer = ue(); }
  v.refs = refs;
  return v;
}

test('SPS sem VUI (codificador D3D12 do Chrome): ganha a VUI com reordenar 0', () => {
  // medido no Chrome 157 (RTX 3060 Ti) com o D3D12VideoEncodeAccelerator: a placa segurava 5 quadros
  for (const hex of ['6764001fac16dc0a00b720', '6742001f8b6e05005b90']) {
    const d = avcC(deHex(hex));
    assert.equal(lerVui(spsDe(d)), null);
    const nova = descricaoSemReordenar(d);
    assert.ok(nova, hex);
    const v = lerVui(spsDe(nova));
    assert.equal(v.restricao, 1);
    assert.equal(v.reordenar, 0);
    assert.equal(v.buffer, Math.max(1, v.refs));
    // o PPS e o resto continuam iguais
    assert.deepEqual([...nova.subarray(8 + spsDe(nova).length)], [...d.subarray(8 + spsDe(d).length)]);
  }
});

test('SPS que já diz reordenar 0 (Media Foundation, OpenH264): fica como está', () => {
  for (const hex of ['67640020ac2b402802dd808800001f40000ea60078e155', '67640c20ac18d00a00b74d40434041e1108d40']) {
    assert.equal(descricaoSemReordenar(avcC(deHex(hex))), null, hex);
  }
});

test('SPS com VUI mas sem a restrição: a restrição entra no fim e o resto da VUI fica', () => {
  // o SPS do OpenH264 (cores BT.709) sem a bitstream_restriction: monta os bits na mão
  const bits = [];
  const u = (n, v) => { for (let i = n - 1; i >= 0; i--) bits.push(Math.floor(v / 2 ** i) % 2); };
  const ue = (v) => { const x = v + 1; const n = Math.floor(Math.log2(x)) + 1; u(n - 1, 0); u(n, x); };
  u(8, 0x67); u(8, 100); u(8, 0); u(8, 31); ue(0); // NAL, High, restrições, nível 3.1, id
  ue(1); ue(0); ue(0); u(1, 0); u(1, 0); // croma 4:2:0, 8 bits, sem matriz
  ue(4); ue(2); ue(1); u(1, 0); // frame_num, poc 2, 1 referência, sem lacunas
  ue(79); ue(44); u(1, 1); u(1, 1); u(1, 0); // 1280×720, só quadros, direct 8x8, sem corte
  u(1, 1); // VUI
  u(1, 0); u(1, 0); u(1, 1); u(3, 5); u(1, 0); u(1, 1); u(8, 1); u(8, 1); u(8, 1); // sinal de vídeo com cores
  u(1, 0); u(1, 1); u(32, 1000); u(32, 120000); u(1, 0); // croma; tempo
  u(1, 0); u(1, 0); u(1, 0); u(1, 0); // hrd nal, vcl, pic_struct, SEM restrição
  bits.push(1);
  while (bits.length % 8) bits.push(0);
  const sps = new Uint8Array(bits.length / 8);
  bits.forEach((b, i) => { if (b) sps[i >> 3] |= 0x80 >> (i & 7); });
  const antes = lerVui(sps);
  assert.equal(antes.restricao, 0);
  const nova = descricaoSemReordenar(avcC(sps));
  assert.ok(nova);
  const v = lerVui(spsDe(nova));
  assert.equal(v.restricao, 1);
  assert.equal(v.reordenar, 0);
  assert.equal(v.primarias, 1);
  assert.equal(v.escala, 120000);
});

test('banda inicial: a mesma casa vai na máxima; pela internet, 80% da estimativa; sem ela, a desconhecida', () => {
  assert.equal(bandaInicial({ max: 20000, min: 2000, rede: { lan: true, saidaKbps: 5000 } }), 20000);
  assert.equal(bandaInicial({ max: 20000, min: 2000, rede: { saidaKbps: 7000 } }), 5600);
  assert.equal(bandaInicial({ max: 20000, min: 2000, rede: { saidaKbps: 1000 } }), 2000);
  assert.equal(bandaInicial({ max: 20000, min: 2000, rede: null, desconhecida: 8000 }), 8000);
  // o codificador conta em bps (kbps: false); a estimativa vem sempre em kbps
  assert.equal(bandaInicial({ max: 10_000_000, min: 2_500_000, rede: { saidaKbps: 6000 }, kbps: false }), 4_800_000);
  assert.equal(bandaInicial({ max: 6_000_000, min: 1_500_000, rede: null, kbps: false }), 4_800_000);
});

test('decidirBanda: a fila alta leva para perto do que chegou lá; sem apertos, sobe aos poucos', () => {
  // PC direto a 12 Mbps com o caminho levando ~6 (o lorrel, 2026-11-18): em 1 s cai para perto de 5,4
  const a = { altas: 2, baixas: 0, rxs: [5800, 6000, 5600] };
  const n1 = decidirBanda({ atual: 12000, min: 2000, max: 20000, fila: 120, a });
  assert.equal(n1, 6000); // nunca mais que a metade de uma vez
  assert.equal(a.altas, 0);
  a.altas = 2;
  const n2 = decidirBanda({ atual: n1, min: 2000, max: 20000, fila: 120, a });
  assert.equal(n2, 5100); // 85% (a fila ainda alta), abaixo de 90% do que chegou (5400)
  // fila muito alta: 30% de uma vez
  const b = { altas: 2, baixas: 0 };
  assert.equal(decidirBanda({ atual: 10000, min: 2000, max: 20000, fila: 300, a: b }), 7000);
  // o piso segura
  const c = { altas: 2, baixas: 0, rxs: [500] };
  assert.equal(decidirBanda({ atual: 2500, min: 2000, max: 20000, fila: 80, a: c }), 2000);
  // fila baixa por 2 s: sobe 15% (longe da máxima) ou 10% (perto dela), até a máxima
  assert.equal(decidirBanda({ atual: 4000, min: 2000, max: 20000, fila: 10, a: { altas: 0, baixas: 4 } }), 4600);
  assert.equal(decidirBanda({ atual: 15000, min: 2000, max: 20000, fila: 10, a: { altas: 0, baixas: 4 } }), 16500);
  assert.equal(decidirBanda({ atual: 19500, min: 2000, max: 20000, fila: 10, a: { altas: 0, baixas: 4 } }), 20000);
  // nada a fazer: fica (e uma máxima menor puxa para baixo na hora: a ponte foi para 720p)
  assert.equal(decidirBanda({ atual: 8000, min: 2000, max: 20000, fila: 27, a: { altas: 1, baixas: 2 } }), 8000);
  assert.equal(decidirBanda({ atual: 16000, min: 2000, max: 12000, fila: 27, a: { altas: 0, baixas: 0 } }), 12000);
  // o codificador conta em bps: o rx (kbps) vai com rxEscala 1000
  const d = { altas: 2, baixas: 0, rxs: [3000] };
  assert.equal(decidirBanda({ atual: 6_000_000, min: 1_500_000, max: 6_000_000, fila: 60, a: d, rxEscala: 1000 }), 3_000_000);
});

test('entregaDe: o que chegou ÷ o que saiu; sem conta que sirva, null', () => {
  assert.equal(entregaDe([{ rx: 1800, tx: 2000 }, { rx: 2000, tx: 2000 }]), 0.95);
  assert.equal(entregaDe([]), null);
  assert.equal(entregaDe(null), null);
  assert.equal(entregaDe([{ rx: 50, tx: 100 }]), null); // tela parada: quase nada saiu
});

test('decidirBanda: fila alta com a rede levando tudo é tranco do Wi-Fi e não desce', () => {
  const a = { altas: 2, baixas: 0, rxs: [1800] };
  assert.equal(decidirBanda({ atual: 2_500_000, min: 2_500_000, max: 10_000_000, fila: 150, a, rxEscala: 1000, entrega: 0.97 }), 2_500_000);
  assert.equal(a.altas, 0);
  assert.equal(a.trancos, 1);
  // chegando bem menos do que sai: desce como antes
  const b = { altas: 2, baixas: 0, rxs: [4000] };
  assert.equal(decidirBanda({ atual: 8_000_000, min: 2_500_000, max: 10_000_000, fila: 80, a: b, rxEscala: 1000, entrega: 0.55 }), 4_000_000);
});

// TurboEnvio.ajustarBanda de ponta a ponta com uma rede de mentira: a cada aviso (500 ms) quem joga
// manda a fila e o que chegou; o codificador manda a banda que tem
// fracao: o que o codificador entrega do bitrate pedido (a NVIDIA na taxa constante: ~0,65)
let ultimaSim = null;
function simular({ cap, trancoCada = 0, avisos = 120, inicio = 2_500_000, limite = Infinity, fracao = 1 }) {
  const real = performance.now;
  let agora = 1000;
  performance.now = () => agora;
  try {
    const envio = new TurboEnvio({ tela: null, onMudou: null });
    const s = { banda: inicio, cfg: { h: 1080 }, config: { bitrate: inicio }, enc: { state: 'configured', configure(c) { this.c = c; } },
      ajuste: { altas: 0, baixas: 0, mudou: 0, ultima: null, tx: 0, trancos: 0, pulFila: 0 } };
    let atraso = 0; // kbit esperando no caminho
    for (let i = 0; i < avisos; i++) {
      agora += 500;
      // com a fila daqui cheia (limite, kbit) os quadros são pulados: sai só o que o caminho leva
      const cheia = atraso >= limite;
      const mandou = cheia ? cap : (s.config.bitrate / 1000) * fracao; // kbps
      if (cheia) s.ajuste.pulFila += 5;
      s.ajuste.tx += (mandou * 500) / 8; // bytes
      const tranco = trancoCada && i % trancoCada === trancoCada - 1;
      // no tranco o Wi-Fi para 200 ms e entrega tudo depois (o que não chegou vai no aviso seguinte)
      const levou = tranco ? Math.min(cap, mandou) * 0.6 : Math.min(cap, mandou + atraso / 0.5);
      atraso = Math.min(limite, Math.max(0, atraso + (mandou - levou) * 0.5));
      const fila = tranco ? 200 : (atraso / cap) * 1000 + 10;
      envio.ajustarBanda(s, { p90: 20 + fila, base: 20, rx: Math.round(levou) });
      ultimaSim = { mandou, s };
    }
    return s.banda;
  } finally {
    performance.now = real;
  }
}

test('ajustarBanda: Wi-Fi que tranca a cada 2 s mas leva 9,6 Mbps — a banda sobe para perto disso e não passa muito', () => {
  // como o lokao → lokao16001 em 2026-11-19 13:18 (antes ficava no piso, 2,5 Mbps)
  const b = simular({ cap: 9600, trancoCada: 4 });
  assert.ok(b >= 8_000_000 && b <= 12_000_000, `banda ${b}`);
  // com folga no caminho, chega na máxima
  assert.equal(simular({ cap: 30000, trancoCada: 4, avisos: 200 }), 20_000_000);
});

test('ajustarBanda: o codificador entrega só 65% do pedido — o pedido sobe e o que sai chega na banda (rodrigo, 2026-11-30)', () => {
  // antes: banda em 20 Mbps e a rede recebendo 13
  const b = simular({ cap: 30000, avisos: 200, inicio: 15_500_000, fracao: 0.65 });
  assert.equal(b, 20_000_000);
  const { mandou, s } = ultimaSim;
  assert.ok(mandou >= 17_500 && mandou <= 20_500, `saiu ${mandou} kbps`);
  assert.ok(s.saida >= 0.7 && s.saida <= 0.8, `saida ${s.saida}`);
  assert.ok(s.config.bitrate <= Math.round(20_000_000 / 0.7), `pedido ${s.config.bitrate}`);
  // caminho de 8 Mbps com o codificador entregando 65%: o que sai fica perto do caminho, não acima
  simular({ cap: 8000, avisos: 120, inicio: 6_000_000, fracao: 0.65 });
  assert.ok(ultimaSim.mandou <= 9_600, `saiu ${ultimaSim.mandou} kbps num caminho de 8 Mbps`);
  // codificador que entrega o pedido: nada muda
  simular({ cap: 30000, avisos: 200, inicio: 15_500_000 });
  assert.equal(ultimaSim.s.saida, 1);
  assert.equal(ultimaSim.s.config.bitrate, 20_000_000);
});

test('ajustarBanda: o caminho leva só 4 Mbps — a banda desce para perto dele', () => {
  const b = simular({ cap: 4000, inicio: 10_000_000, avisos: 40 });
  assert.ok(b <= 5_000_000 && b >= 2_500_000, `banda ${b}`); // passa um pouco ao subir e volta
});

test('ajustarBanda: a fila daqui sempre cheia (quadros pulados) baixa a banda mesmo com a entrega em dia', () => {
  // o teto de 20 Mbps num caminho que leva 8 (2026-11-19 19:14): a fila de 166 KB enche e fica cheia
  const b = simular({ cap: 8000, inicio: 20_000_000, avisos: 60, limite: 1300 });
  assert.ok(b <= 10_000_000, `banda ${b}`);
});

test('decidirAltura: no piso sem a rede levar desce um degrau; no teto com folga volta, devagar', () => {
  const base = { teto: 1080, min: 2_500_000, max: 20_000_000, fila: 300, tranco: false };
  const a = {};
  // 1º corte no piso: ainda não
  assert.equal(decidirAltura({ ...base, h: 1080, banda: 2_500_000, cortou: true, a, agora: 10_000 }), null);
  // 2º: 720p
  assert.equal(decidirAltura({ ...base, h: 1080, banda: 2_500_000, cortou: true, a, agora: 11_000 }), 720);
  // logo depois não troca de novo (espera), mesmo no piso do 720p
  const m720 = { ...base, min: 1_500_000, max: 6_000_000 };
  assert.equal(decidirAltura({ ...m720, h: 720, banda: 1_500_000, cortou: true, a, agora: 12_000 }), null);
  assert.equal(decidirAltura({ ...m720, h: 720, banda: 1_500_000, cortou: true, a, agora: 16_500 }), 540);
  // 540p é o último degrau
  const m540 = { ...base, min: 800_000, max: 3_500_000 };
  for (let i = 0; i < 4; i++) assert.equal(decidirAltura({ ...m540, h: 540, banda: 800_000, cortou: true, a, agora: 30_000 + i * 500 }), null);
  // a rede melhorou: 8 s no teto do 540p com a fila baixa → 720p
  let r = null;
  for (let i = 0; i < 16 && r == null; i++) r = decidirAltura({ ...m540, h: 540, banda: 3_500_000, cortou: false, fila: 10, a, agora: 40_000 + i * 500 });
  assert.equal(r, 720);
  // um tranco do Wi-Fi no meio não zera a conta para subir; fila alta de verdade zera
  const b = { noTeto: 10 };
  decidirAltura({ ...m720, h: 720, banda: 6_000_000, cortou: false, fila: 200, tranco: true, a: b, agora: 0 });
  assert.equal(b.noTeto, 10);
  decidirAltura({ ...m720, h: 720, banda: 6_000_000, cortou: false, fila: 200, tranco: false, a: b, agora: 0 });
  assert.equal(b.noTeto, 0);
  // nunca passa do pedido
  const c = { noTeto: 40 };
  assert.equal(decidirAltura({ ...m720, teto: 720, h: 720, banda: 6_000_000, cortou: false, fila: 10, a: c, agora: 0 }), null);
});

test('decidirBanda: no arranque sobe 30% a cada 2 avisos com a fila baixa; o primeiro corte acaba o arranque', () => {
  const a = { altas: 0, baixas: 2, arranque: true };
  assert.equal(decidirBanda({ atual: 4_800_000, min: 2_500_000, max: 20_000_000, fila: 10, a, rxEscala: 1000 }), 6_240_000);
  let b = 4_800_000;
  let avisos = 0;
  while (b < 20_000_000 && avisos < 40) { a.baixas += 1; avisos++; b = decidirBanda({ atual: b, min: 2_500_000, max: 20_000_000, fila: 10, a, rxEscala: 1000 }); }
  assert.equal(b, 20_000_000);
  assert.ok(avisos <= 12, `levou ${avisos} avisos`); // ~6 s (aviso a cada 0,5 s)
  const c = { altas: 2, baixas: 0, arranque: true };
  decidirBanda({ atual: 10_000_000, min: 2_500_000, max: 20_000_000, fila: 80, a: c, rxEscala: 1000 });
  assert.equal(c.arranque, false);
  c.baixas = 2;
  assert.equal(decidirBanda({ atual: 8_500_000, min: 2_500_000, max: 20_000_000, fila: 10, a: c, rxEscala: 1000 }), 8_500_000);
});

test('decidirBanda: um corte na graça do começo não acaba o arranque', () => {
  const a = { altas: 2, baixas: 0, arranque: true, graca: true };
  const n = decidirBanda({ atual: 4_900_000, min: 2_500_000, max: 20_000_000, fila: 200, a, rxEscala: 1000 });
  assert.ok(n < 4_900_000);
  assert.equal(a.arranque, true);
  a.graca = false;
  a.baixas = 2;
  assert.equal(decidirBanda({ atual: n, min: 2_500_000, max: 20_000_000, fila: 10, a, rxEscala: 1000 }), Math.round(n * 1.3));
});

test('decidirBanda: quadro pulado desce um degrau já, com chão no que a rede leva, e lembra o teto', () => {
  const a = { altas: 0, baixas: 3, rxs: [8000, 9000], arranque: true };
  const n1 = decidirBanda({ atual: 14_000_000, min: 2_500_000, max: 20_000_000, fila: 40, a, rxEscala: 1000, entrega: 1, pulou: true, agora: 1000 });
  assert.equal(n1, 12_320_000); // 88%
  assert.equal(a.arranque, false);
  // o chão: 60% do que chega (9 Mbps), e não o piso de 2,5
  assert.equal(decidirBanda({ atual: 6_000_000, min: 2_500_000, max: 20_000_000, fila: 40, a: { altas: 0, baixas: 0, rxs: [9000] }, rxEscala: 1000, entrega: 1, pulou: true, agora: 1000 }), 5_400_000);
  // subindo de volta: não passa de 95% de onde perdeu quadros por 20 s…
  const b = { altas: 0, baixas: 4, rxs: [14000], teto: a.teto };
  assert.equal(decidirBanda({ atual: 12_800_000, min: 2_500_000, max: 20_000_000, fila: 10, a: b, rxEscala: 1000, pulou: false, agora: 5000 }), 13_300_000);
  // …depois pode
  assert.equal(decidirBanda({ atual: 12_800_000, min: 2_500_000, max: 20_000_000, fila: 10, a: { altas: 0, baixas: 4, rxs: [14000], teto: a.teto }, rxEscala: 1000, pulou: false, agora: 30_000 }), 14_080_000);
});

test('decidirBanda: não sobe muito além do que está chegando lá (2026-11-23: 20 Mbps com a rede em 9)', () => {
  assert.equal(decidirBanda({ atual: 13_000_000, min: 2_500_000, max: 20_000_000, fila: 10, a: { altas: 0, baixas: 4, rxs: [11000] }, rxEscala: 1000, agora: 1 }), 14_300_000);
  assert.equal(decidirBanda({ atual: 14_000_000, min: 2_500_000, max: 20_000_000, fila: 10, a: { altas: 0, baixas: 4, rxs: [9000] }, rxEscala: 1000, agora: 1 }), 14_000_000);
});

test('voltarAoRepasse: só por caminho direto, com a rede calma, e respeitando a espera de quem já caiu', async () => {
  const novo = (rede) => {
    const e = new TurboEnvio({ tela: () => ({ ps5: { cfg: { h: 1080 }, kbps: 10000 } }), onMudou: null, rede: async () => rede });
    const ligou = [];
    e.ligar = (...x) => ligou.push(x);
    const s = { id: 'x', key: 'k', canal: {}, recodificado: true, recodPorFalha: false, altTeto: 1080, kbpsFonte: 10000, pedido: { ligar: 'k', altura: 1080 }, ajuste: { rxs: [7000] }, vendoRepasseEm: -1e9 };
    e.sessoes.set('x', s);
    return { e, s, ligou };
  };
  const direto = { local: 'srflx/udp wifi', remoto: 'srflx/udp', relay: null };
  let { e, s, ligou } = novo(direto);
  for (let i = 0; i < 3; i++) await e.voltarAoRepasse(s, 10, false);
  assert.equal(ligou.length, 0); // ainda não está calmo há tempo bastante
  await e.voltarAoRepasse(s, 10, false);
  assert.equal(ligou.length, 1);
  assert.equal(ligou[0][2].recodificar, undefined);
  ({ e, s, ligou } = novo({ ...direto, relay: 'udp' }));
  for (let i = 0; i < 6; i++) await e.voltarAoRepasse(s, 10, false);
  assert.equal(ligou.length, 0); // pelo TURN, não
  ({ e, s, ligou } = novo(direto));
  for (let i = 0; i < 6; i++) await e.voltarAoRepasse(s, 10, i % 3 === 0);
  assert.equal(ligou.length, 0); // pulando quadros, não
  ({ e, s, ligou } = novo(direto));
  s.recodPorFalha = true;
  e.memoria.set('x', { semRepasseEm: Date.now(), quedasRepasse: 1 });
  for (let i = 0; i < 40; i++) await e.voltarAoRepasse(s, 10, false);
  assert.equal(ligou.length, 0); // caiu há pouco
  assert.equal(e.esperaRepasse({ quedasRepasse: 1 }), 30_000);
  assert.equal(e.esperaRepasse({ quedasRepasse: 3 }), 120_000);
  assert.equal(e.esperaRepasse({ quedasRepasse: 9 }), 900_000);
});

test('vigiarRepasse: o começo e um soluço não derrubam o PS5 repassado; a falta de banda que dura, sim', () => {
  const real = performance.now;
  let agora = 100_000;
  performance.now = () => agora;
  try {
    const novo = (idade) => {
      const e = new TurboEnvio({ tela: () => null, onMudou: null });
      const ligou = [];
      e.ligar = (...x) => ligou.push(x);
      return { e, ligou, s: { id: 'x', canal: {}, key: 'k', inicioEm: agora - idade, ajuste: { rxs: [5000] }, pulosFila: [], ps5: { kbps: 10000 } } };
    };
    // 11:38: aos 8 s, 10 pulados e a fila em 561 ms — a conexão ainda se acertando
    let { e, s, ligou } = novo(8000);
    for (let i = 0; i < 10; i++) s.pulosFila.push(agora - 100 * i);
    e.vigiarRepasse(s, 561);
    assert.equal(ligou.length, 0);
    // quase nada passando, mesmo no começo
    for (let i = 0; i < 40; i++) s.pulosFila.push(agora - 40 * i);
    e.vigiarRepasse(s, 561);
    assert.equal(ligou.length, 1);
    // um soluço no meio do jogo: 10 pulados num segundo só
    ({ e, s, ligou } = novo(40_000));
    for (let i = 0; i < 10; i++) s.pulosFila.push(agora - 30 * i);
    e.vigiarRepasse(s, 336);
    assert.equal(ligou.length, 0);
    // pulos em 3 dos últimos 4 s
    s.pulosFila.push(agora - 1500, agora - 2500);
    e.vigiarRepasse(s, 336);
    assert.equal(ligou.length, 1);
    assert.equal(ligou[0][2].porFalha, true);
    assert.equal(e.memoria.get('x').quedasRepasse, 1);
  } finally {
    performance.now = real;
  }
});

test('tetoBanda: recodificando o PS5, não passa de perto do que ele manda', () => {
  const e = new TurboEnvio({ tela: () => null, onMudou: null });
  assert.equal(e.tetoBanda({ recodificado: true, kbpsFonte: 10000 }, 1080), 8_000_000);
  assert.equal(e.tetoBanda({ recodificado: true, kbpsFonte: 3000 }, 1080), 4_000_000);
  assert.equal(e.tetoBanda({ recodificado: false, kbpsFonte: null }, 1080), 20_000_000);
  assert.equal(e.tetoBanda({ recodificado: true, kbpsFonte: 10000 }, 720), 6_000_000);
});

// ------------------------------------------------------------ o teto do teste que sobe (decidirTeto)
// 2026-11-30, ArTucunaré: o teste pegou ~20 s de rede ruim e deixou o teto em 1,6 Mbps; o jogo inteiro foi nisso
// com o caminho a 40 ms e sem perda. Simula a banda e o teto juntos num caminho que leva `leva` kbps.
function sessao({ teto, leva, avisos, max = 6_000_000 }) {
  const a = { altas: 0, baixas: 0, mudou: 0 };
  let banda = teto * 800;
  let t = teto;
  const subidas = [];
  for (let i = 0; i < avisos; i++) {
    const agora = i * 500;
    const sai = banda / 1000;
    const fila = sai > leva ? 80 : 8;
    a.rxs = [Math.min(sai, leva)];
    a.altas = fila > 30 ? a.altas + 1 : 0;
    a.baixas = fila < 24 ? a.baixas + 1 : a.baixas;
    const novo = decidirTeto({ teto: t, banda, max, fila, a, agora });
    if (novo !== t) subidas.push([agora, t, novo]);
    t = novo;
    banda = decidirBanda({ atual: banda, min: 1_000_000, max: Math.min(max, t * 1000), fila, a, rxEscala: 1000, agora });
  }
  return { teto: t, banda, subidas };
}

test('teto: com a rede folgada, o teto baixo do teste sobe até a banda da altura em uns 2 min', () => {
  const r = sessao({ teto: 1637, leva: 30_000, avisos: 240 });
  assert.equal(r.teto, 6000, JSON.stringify(r.subidas));
  assert.ok(r.banda >= 5_000_000, String(r.banda));
});

test('teto: numa rede que leva só 2 Mbps, ele tenta, volta e espera mais a cada vez', () => {
  const r = sessao({ teto: 1637, leva: 2000, avisos: 600 });
  assert.ok(r.teto <= 2200, String(r.teto));
  assert.ok(r.banda <= 2_300_000, String(r.banda));
  const voltas = r.subidas.filter(([, de, para]) => para < de);
  assert.ok(voltas.length >= 1 && voltas.length <= 5, JSON.stringify(r.subidas));
});

test('teto: fila alta ou quadro pulado zera a conta; sem teto não faz nada', () => {
  const a = {};
  for (let i = 0; i < 19; i++) decidirTeto({ teto: 2000, banda: 2_000_000, max: 6_000_000, fila: 5, a, agora: i * 500 });
  assert.equal(decidirTeto({ teto: 2000, banda: 2_000_000, max: 6_000_000, fila: 5, pulou: true, a, agora: 10_000 }), 2000);
  assert.equal(a.folgaTeto, 0);
  assert.equal(decidirTeto({ teto: null, banda: 2_000_000, max: 6_000_000, fila: 5, a, agora: 0 }), null);
  // a banda longe do teto: a rede não mostrou que leva mais
  const b = {};
  for (let i = 0; i < 40; i++) assert.equal(decidirTeto({ teto: 2000, banda: 1_000_000, max: 6_000_000, fila: 5, a: b, agora: i * 500 }), 2000);
});

test('vigiarRepasse: chegando bem menos do que o PS5 manda, troca em ~1 s mesmo com a entrega "em dia"', () => {
  // 2026-11-30 11:14, ArTucunaré: PS5 a ~10 Mbps, o caminho levando ~4 por 4 s, a entrega em 0,95–1,4
  const real = performance.now;
  let agora = 100_000;
  performance.now = () => agora;
  try {
    const novo = (rxs, ps5Kbps = 10000) => {
      const e = new TurboEnvio({ tela: () => null, onMudou: null });
      const ligou = [];
      const ev = [];
      e.ligar = (...x) => ligou.push(x);
      e.onEvento = (id, texto, dados) => ev.push({ texto, dados });
      return { e, ligou, ev, s: { id: 'x', canal: {}, key: 'k', inicioEm: agora - 40_000, ajuste: { rxs, entrega: 1.1 }, pulosFila: [], ps5: { kbps: 20000, taxa: () => ({ media: ps5Kbps, pico: ps5Kbps * 1.3 }) } } };
    };
    let { e, s, ligou, ev } = novo([10000, 4000, 4000, 3600]);
    e.vigiarRepasse(s, 591);
    assert.equal(ligou.length, 0); // um aviso só
    agora += 500;
    e.vigiarRepasse(s, 533);
    assert.equal(ligou.length, 1);
    assert.equal(ligou[0][2].bandaInicialKbps, 3400); // o que chegou no aperto, e não os 10 de antes
    assert.match(ev[0].dados.porque, /menos do que o PS5/);
    // um tranco do Wi-Fi: parou e mandou tudo junto (um aviso com muito)
    ({ e, s, ligou } = novo([10000, 1500, 13000, 2000]));
    for (let i = 0; i < 4; i++) { e.vigiarRepasse(s, 300); agora += 500; }
    assert.equal(ligou.length, 0);
    // a fila baixa: o PS5 só passou a mandar menos (a cena parou)
    ({ e, s, ligou } = novo([3000, 3000, 3000]));
    for (let i = 0; i < 4; i++) { e.vigiarRepasse(s, 20); agora += 500; }
    assert.equal(ligou.length, 0);
    // o PS5 quase sem mandar nada: a conta não serve
    ({ e, s, ligou } = novo([500, 500, 500], 1500));
    for (let i = 0; i < 4; i++) { e.vigiarRepasse(s, 300); agora += 500; }
    assert.equal(ligou.length, 0);
  } finally {
    performance.now = real;
  }
});

test('bandaDaFonte: PS5 em H.265 codificado aqui em H.264 vai até a banda da altura só com o teste dizendo o caminho', () => {
  const envio = new TurboEnvio({ tela: null, onMudou: null });
  const base = { recodificado: true, kbpsFonte: 20000, fonteHevc: true, cfg: { codec: 'avc1.640033', h: 1080 } };
  assert.equal(envio.tetoBanda({ ...base, pedido: { livre: true } }, 1080), 20_000_000); // teste sem limite (rodrigo)
  assert.equal(envio.tetoBanda({ ...base, tetoKbps: 18000, pedido: {} }, 1080), 18_000_000); // o teto do teste ainda manda
  assert.equal(envio.tetoBanda({ ...base, pedido: {} }, 1080), 16_000_000); // sem teste: 80% do PS5, como antes
  assert.equal(envio.tetoBanda({ ...base, cfg: { codec: 'hvc1.1.6.L123.B0', h: 1080 }, pedido: { livre: true } }, 1080), 16_000_000); // H.265 aqui: como antes
});
