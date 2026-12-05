// O turbo do /jogar pode começar já no decodificador do processador (turbo.js processadorDeCara): num Android
// em que a placa segurava quadros e o processador deu conta (relatórios de 2026-12-01). Se o processador
// recusar antes do 1º quadro, volta à placa (largarProcDeCara): npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TurboRecebe } from '../public/js/turbo.js';

const largar = (s) => {
  const eventos = [];
  const ok = TurboRecebe.prototype.largarProcDeCara.call({ onEvento: (t) => eventos.push(t) }, s, new Error('Unsupported configuration'));
  return { ok, eventos };
};

test('começou no processador e ele recusou antes do 1º quadro: volta à placa', () => {
  let fechou = false;
  const s = { procDeCara: true, ajusteDec: 2, saiuDoDec: 0, dec: { state: 'configured', close: () => { fechou = true; } } };
  const { ok, eventos } = largar(s);
  assert.equal(ok, true);
  assert.equal(s.ajusteDec, 0);
  assert.equal(s.procDeCara, false);
  assert.equal(s.dec, null);
  assert.ok(fechou);
  assert.equal(eventos.length, 1);
});

test('já soltou quadros, ou foi para o processador porque a placa segurou: nada muda', () => {
  assert.equal(largar({ procDeCara: true, ajusteDec: 2, saiuDoDec: 3, dec: null }).ok, false);
  assert.equal(largar({ procDeCara: false, ajusteDec: 2, saiuDoDec: 0, dec: null }).ok, false);
  assert.equal(largar({ procDeCara: true, ajusteDec: 0, saiuDoDec: 0, dec: null }).ok, false);
});

// A imagem do turbo verde (teste do Paulo, 2026-12-05: Android 10, Mali-G57, Samsung Internet, só no processador):
// a 1ª vez pede um quadro-chave; de novo logo depois, no processador, volta à placa e não usa mais o processador
const verde = () => {
  const ev = [];
  const s = { dec: { state: 'configured', close() { this.state = 'closed'; } }, ajusteDec: 2, procDeCara: true, conta: { decMs: [9] }, pendentes: new Map([[1, {}]]), cfgAtual: { codec: 'avc1.640020' } };
  const t = { s, ev, chaves: 0, configurou: 0, semProcessador: false, processadorDeCara: true, onEvento: (x) => ev.push(x) };
  t.pedirChave = () => { t.chaves++; };
  t.configurarDec = () => { t.configurou++; s.dec = { state: 'configured' }; };
  return t;
};

test('imagem verde no processador: quadro-chave, e de novo em seguida volta à placa', () => {
  const t = verde();
  assert.equal(TurboRecebe.prototype.telaVerde.call(t), true);
  assert.equal(t.chaves, 1);
  assert.equal(t.s.ajusteDec, 2);
  assert.equal(t.semProcessador, false);
  assert.equal(TurboRecebe.prototype.telaVerde.call(t), true);
  assert.equal(t.s.ajusteDec, 4);
  assert.equal(t.semProcessador, true);
  assert.equal(t.processadorDeCara, false);
  assert.equal(t.configurou, 1);
  assert.equal(t.s.pendentes.size, 0);
});

test('imagem verde na placa: só pede quadro-chave, não muda o decodificador', () => {
  const t = verde();
  t.s.ajusteDec = 0;
  TurboRecebe.prototype.telaVerde.call(t);
  TurboRecebe.prototype.telaVerde.call(t);
  assert.equal(t.chaves, 2);
  assert.equal(t.s.ajusteDec, 0);
  assert.equal(t.semProcessador, false);
  assert.equal(t.configurou, 0);
});

// O socorro pedia no mínimo 1500 kbps; no Paulo chegavam ~920 e o turbo desistia 4× (2026-12-05)
test('socorro do turbo pede abaixo de 1500 kbps quando a rede leva menos', () => {
  assert.equal(TurboRecebe.prototype.bandaDoSocorro.call({}, { rxBons: [922] }), 553);
  assert.equal(TurboRecebe.prototype.bandaDoSocorro.call({}, { rxBons: [300] }), 500);
});
